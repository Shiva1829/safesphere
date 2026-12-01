package com.safesphere.sos

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.CountDownTimer
import android.text.InputType
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.*
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import kotlinx.coroutines.*

/** One screen: log in → arm → big SOS button with a 5 s cancel countdown. Built in code to keep the project tiny. */
class MainActivity : AppCompatActivity() {
    private val scope = MainScope()
    private var countdown: CountDownTimer? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        render()
    }

    override fun onResume() { super.onResume(); render() }
    override fun onDestroy() { scope.cancel(); countdown?.cancel(); super.onDestroy() }

    private fun root(): LinearLayout = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
        setPadding(48, 96, 48, 48)
    }

    private fun render() {
        countdown?.cancel()
        if (Prefs.token(this).isNullOrEmpty()) renderLogin() else renderHome()
    }

    // ── Login ────────────────────────────────────────────────────────────────

    private fun renderLogin() {
        val v = root()
        v.addView(TextView(this).apply { text = "SafeSphere SOS"; textSize = 26f })
        val url = EditText(this).apply { hint = "Backend URL (https://…)"; setText(Prefs.baseUrl(this@MainActivity)) }
        val email = EditText(this).apply { hint = "Email"; inputType = InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS }
        val pass = EditText(this).apply { hint = "Password"; inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD }
        val err = TextView(this).apply { setTextColor(Color.RED) }
        val btn = Button(this).apply { text = "Log in" }
        btn.setOnClickListener {
            btn.isEnabled = false; err.text = ""
            scope.launch {
                try {
                    withContext(Dispatchers.IO) {
                        Api.login(this@MainActivity, url.text.toString().trim(), email.text.toString().trim(), pass.text.toString())
                    }
                    render()
                } catch (e: Exception) {
                    err.text = e.message ?: "Login failed"; btn.isEnabled = true
                }
            }
        }
        listOf(url, email, pass, btn, err).forEach { v.addView(it, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT)) }
        setContentView(v)
    }

    // ── Home ─────────────────────────────────────────────────────────────────

    private fun renderHome() {
        val v = root()
        val active = Prefs.incidentId(this) != null
        val status = TextView(this).apply {
            textSize = 16f; gravity = Gravity.CENTER
            text = if (active) "SOS ACTIVE — location is being shared" else "Ready"
        }
        val sos = Button(this).apply {
            text = if (active) "I'M SAFE — RESOLVE" else "SOS"
            textSize = 36f; setTextColor(Color.WHITE)
            setBackgroundColor(if (active) Color.parseColor("#2e7d32") else Color.parseColor("#d50000"))
        }
        sos.setOnClickListener { if (active) resolve() else startCountdown(sos, status) }
        v.addView(status, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
        v.addView(sos, LinearLayout.LayoutParams(MATCH_PARENT, 600).apply { topMargin = 48 })

        val arm = Button(this).apply {
            text = if (Prefs.armed(this@MainActivity)) "Turn OFF notification SOS button" else "Turn ON notification SOS button (works with app closed)"
        }
        arm.setOnClickListener {
            if (Prefs.armed(this)) SosService.start(this, SosService.ACTION_DISARM) else ensurePermissions { SosService.start(this, SosService.ACTION_ARM) }
            arm.postDelayed({ render() }, 300)
        }
        val out = Button(this).apply { text = "Log out" }
        out.setOnClickListener { SosService.start(this, SosService.ACTION_DISARM); Prefs.logout(this); render() }
        v.addView(arm); v.addView(out)
        v.addView(TextView(this).apply {
            textSize = 12f
            text = "In a life-threatening emergency also call 112 (police) / 108 (ambulance) / 1091 (women helpline). " +
                "SafeSphere alerts your trusted contacts but does not dispatch emergency services."
        })
        setContentView(v)
    }

    private fun startCountdown(sos: Button, status: TextView) {
        ensurePermissions {
            sos.isEnabled = true
            countdown = object : CountDownTimer(5_000, 1_000) {
                override fun onTick(ms: Long) { sos.text = "${ms / 1000 + 1}\nTap to CANCEL"; sos.setOnClickListener { cancel(); render() } }
                override fun onFinish() { SosService.start(this@MainActivity, SosService.ACTION_SOS); status.text = "Sending SOS…"; sos.postDelayed({ render() }, 1500) }
            }.start()
        }
    }

    private fun resolve() {
        SosService.start(this, SosService.ACTION_RESOLVE)
        Toast.makeText(this, "Resolving…", Toast.LENGTH_SHORT).show()
        window.decorView.postDelayed({ render() }, 1500)
    }

    // ── Permissions (location first, then background location, then notifications) ──

    private fun ensurePermissions(onReady: () -> Unit) {
        pendingAction = onReady
        val need = mutableListOf<String>()
        if (!granted(Manifest.permission.ACCESS_FINE_LOCATION)) need += listOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
        if (Build.VERSION.SDK_INT >= 33 && !granted(Manifest.permission.POST_NOTIFICATIONS)) need += Manifest.permission.POST_NOTIFICATIONS
        if (need.isNotEmpty()) { ActivityCompat.requestPermissions(this, need.toTypedArray(), REQ_BASE); return }
        // Background location must be requested separately (Android 10+) — needed for SOS while the app is closed.
        if (Build.VERSION.SDK_INT >= 29 && !granted(Manifest.permission.ACCESS_BACKGROUND_LOCATION)) {
            Toast.makeText(this, "Choose “Allow all the time” so SOS can share location when the app is closed.", Toast.LENGTH_LONG).show()
            ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.ACCESS_BACKGROUND_LOCATION), REQ_BG)
            return
        }
        pendingAction?.invoke(); pendingAction = null
    }

    private var pendingAction: (() -> Unit)? = null
    private fun granted(p: String) = ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_BASE && !granted(Manifest.permission.ACCESS_FINE_LOCATION)) {
            // GPS refused: SOS must still work — the alert goes out without location and the contacts are told so.
            Toast.makeText(this, "Location denied — SOS will be sent WITHOUT your location.", Toast.LENGTH_LONG).show()
            pendingAction?.invoke(); pendingAction = null; return
        }
        if (requestCode == REQ_BASE || requestCode == REQ_BG) {
            if (requestCode == REQ_BG && !granted(Manifest.permission.ACCESS_BACKGROUND_LOCATION)) {
                Toast.makeText(this, "Without “Allow all the time”, tracking may stop when the app is closed.", Toast.LENGTH_LONG).show()
                pendingAction?.invoke(); pendingAction = null; return
            }
            ensurePermissions(pendingAction ?: {})
        }
    }

    companion object { private const val REQ_BASE = 10; private const val REQ_BG = 11 }
}
