package com.safesphere.sos

import android.content.Context
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

class ApiException(val code: Int, message: String) : Exception(message)

/** Minimal client for the SafeSphere backend (same API the website uses). Call from a background thread. */
object Api {
    private fun request(ctx: Context, method: String, path: String, body: JSONObject?, auth: Boolean = true): JSONObject {
        val conn = URL(Prefs.baseUrl(ctx) + path).openConnection() as HttpURLConnection
        try {
            conn.requestMethod = method
            conn.connectTimeout = 10_000
            conn.readTimeout = 15_000
            conn.setRequestProperty("Content-Type", "application/json")
            conn.setRequestProperty("Accept", "application/json")
            if (auth) Prefs.token(ctx)?.let { conn.setRequestProperty("Authorization", "Bearer $it") }
            if (body != null) {
                conn.doOutput = true
                conn.outputStream.use { it.write(body.toString().toByteArray()) }
            }
            val code = conn.responseCode
            val text = (if (code in 200..299) conn.inputStream else conn.errorStream)
                ?.bufferedReader()?.use { it.readText() } ?: "{}"
            val json = try { JSONObject(text) } catch (_: Exception) { JSONObject() }
            if (code !in 200..299) throw ApiException(code, json.optString("message", "HTTP $code"))
            return json
        } finally {
            conn.disconnect()
        }
    }

    fun login(ctx: Context, baseUrl: String, email: String, password: String) {
        Prefs.saveLogin(ctx, baseUrl, "")
        val res = request(ctx, "POST", "/api/auth/login",
            JSONObject().put("email", email).put("password", password), auth = false)
        val token = res.optString("token")
        if (token.isEmpty()) throw ApiException(500, "Login response had no token")
        Prefs.saveLogin(ctx, baseUrl, token)
    }

    /** Creates the emergency. The backend is idempotent: a second call returns the already-active one. */
    fun createSos(ctx: Context, lat: Double?, lng: Double?, accuracy: Float?): String {
        val body = JSONObject().put("incidentType", "sos").put("triggerSource", "android")
        if (lat != null && lng != null) {
            body.put("location", JSONObject().put("lat", lat).put("lng", lng).apply {
                if (accuracy != null) put("accuracy", accuracy.toDouble())
            })
        }
        val res = request(ctx, "POST", "/api/v1/incidents/sos", body)
        return res.getJSONObject("incident").getString("_id")
    }

    fun pushLocation(ctx: Context, incidentId: String, lat: Double, lng: Double, accuracy: Float, timeMs: Long) {
        request(ctx, "POST", "/api/v1/incidents/$incidentId/location",
            JSONObject().put("lat", lat).put("lng", lng).put("accuracy", accuracy.toDouble())
                .put("capturedAt", java.time.Instant.ofEpochMilli(timeMs).toString())
                .put("source", "android"))
    }

    fun resolve(ctx: Context, incidentId: String) {
        request(ctx, "POST", "/api/v1/incidents/$incidentId/resolve", JSONObject())
    }
}
