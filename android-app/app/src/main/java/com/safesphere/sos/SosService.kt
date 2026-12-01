package com.safesphere.sos

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.google.android.gms.location.*
import kotlinx.coroutines.*

/**
 * Foreground service = what keeps SOS and live tracking alive when the app/website is closed.
 *
 *  ACTION_ARM    show the persistent "SOS ready" notification with a big SOS button
 *  ACTION_SOS    create the incident (retrying until the network works) and start GPS tracking
 *  ACTION_RESOLVE mark the emergency resolved, stop tracking
 */
class SosService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private lateinit var fused: FusedLocationProviderClient
    private var callback: LocationCallback? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var sosJob: Job? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        fused = LocationServices.getFusedLocationProviderClient(this)
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_SOS -> startSos()
            ACTION_RESOLVE -> resolve()
            ACTION_DISARM -> { stopTracking(); Prefs.setArmed(this, false); stopForegroundCompat(); stopSelf() }
            else -> arm() // ACTION_ARM or system restart
        }
        return START_STICKY
    }

    // ── States ───────────────────────────────────────────────────────────────

    private fun arm() {
        Prefs.setArmed(this, true)
        goForeground(notification("SOS ready", "Tap SOS in this notification in an emergency.", sosButton = true))
    }

    private fun startSos() {
        goForeground(notification("SOS ACTIVE", "Alerting your contacts and sharing your location…", resolveButton = true))
        if (sosJob?.isActive == true) return
        sosJob = scope.launch {
            // 1) Quick GPS fix (max ~4 s) — never delay the alert for it.
            val fix = withTimeoutOrNull(4_000) { currentFix() }
            // 2) Create the incident; keep retrying every 5 s while offline / server waking up.
            // Always ask the server: it is idempotent (returns the already-open SOS if there is one), so a stale
            // stored id from an incident resolved elsewhere can never swallow a new emergency.
            var id: String? = null
            while (id == null && isActive) {
                try {
                    id = Api.createSos(this@SosService, fix?.latitude, fix?.longitude, fix?.accuracy)
                    Prefs.setIncident(this@SosService, id)
                } catch (e: ApiException) {
                    if (e.code == 401) { notifyText("Please log in again", "Session expired — open SafeSphere SOS."); return@launch }
                    delay(5_000)
                } catch (_: Exception) {
                    delay(5_000) // no internet: the failure is retried until connectivity returns
                }
            }
            if (id != null) startTracking(id)
        }
    }

    @SuppressLint("MissingPermission")
    private suspend fun currentFix(): android.location.Location? = suspendCancellableCoroutine { cont ->
        if (!hasLocationPermission()) { cont.resume(null) {}; return@suspendCancellableCoroutine }
        fused.getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, null)
            .addOnSuccessListener { cont.resume(it) {} }
            .addOnFailureListener { cont.resume(null) {} }
    }

    @SuppressLint("MissingPermission")
    private fun startTracking(incidentId: String) {
        if (!hasLocationPermission() || callback != null) return
        wakeLock = (getSystemService(Context.POWER_SERVICE) as PowerManager)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "safesphere:sos").apply { acquire(4 * 60 * 60 * 1000L) }
        val req = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 10_000)
            .setMinUpdateIntervalMillis(5_000).build()
        callback = object : LocationCallback() {
            override fun onLocationResult(result: LocationResult) {
                val l = result.lastLocation ?: return
                scope.launch {
                    try {
                        Api.pushLocation(this@SosService, incidentId, l.latitude, l.longitude, l.accuracy, l.time)
                    } catch (e: ApiException) {
                        // 404 → emergency was resolved elsewhere (website): stop quietly.
                        if (e.code == 404) { Prefs.setIncident(this@SosService, null); finishTracking() }
                    } catch (_: Exception) { /* offline: next fix will retry */ }
                }
            }
        }
        fused.requestLocationUpdates(req, callback!!, mainLooper)
    }

    private fun resolve() {
        scope.launch {
            val id = Prefs.incidentId(this@SosService)
            try { if (id != null) Api.resolve(this@SosService, id) } catch (_: Exception) {}
            Prefs.setIncident(this@SosService, null)
            finishTracking()
        }
    }

    private fun finishTracking() {
        stopTracking()
        if (Prefs.armed(this)) arm() else { stopForegroundCompat(); stopSelf() }
    }

    private fun stopTracking() {
        sosJob?.cancel()
        callback?.let { fused.removeLocationUpdates(it) }
        callback = null
        wakeLock?.let { if (it.isHeld) it.release() }
        wakeLock = null
    }

    override fun onDestroy() { stopTracking(); scope.cancel(); super.onDestroy() }

    // ── Notifications ────────────────────────────────────────────────────────

    private fun hasLocationPermission() =
        ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).createNotificationChannel(
                NotificationChannel(CHANNEL, "SOS", NotificationManager.IMPORTANCE_HIGH))
        }
    }

    private fun actionIntent(action: String, code: Int) = PendingIntent.getService(
        this, code, Intent(this, SosService::class.java).setAction(action),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    private fun notification(title: String, text: String, sosButton: Boolean = false, resolveButton: Boolean = false): Notification {
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val b = NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_dialog_alert)
            .setContentTitle(title).setContentText(text)
            .setContentIntent(open).setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_MAX)
        if (sosButton) b.addAction(0, "🚨 SOS", actionIntent(ACTION_SOS, 1))
        if (resolveButton) b.addAction(0, "I'm safe — resolve", actionIntent(ACTION_RESOLVE, 2))
        return b.build()
    }

    private fun goForeground(n: Notification) {
        if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
        else startForeground(NOTIF_ID, n)
    }

    private fun stopForegroundCompat() = stopForeground(STOP_FOREGROUND_REMOVE)

    private fun notifyText(title: String, text: String) =
        (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).notify(NOTIF_ID + 1, notification(title, text))

    companion object {
        const val ACTION_ARM = "com.safesphere.sos.ARM"
        const val ACTION_SOS = "com.safesphere.sos.SOS"
        const val ACTION_RESOLVE = "com.safesphere.sos.RESOLVE"
        const val ACTION_DISARM = "com.safesphere.sos.DISARM"
        private const val CHANNEL = "safesphere_sos"
        private const val NOTIF_ID = 4711

        fun start(ctx: Context, action: String) =
            ContextCompat.startForegroundService(ctx, Intent(ctx, SosService::class.java).setAction(action))
    }
}
