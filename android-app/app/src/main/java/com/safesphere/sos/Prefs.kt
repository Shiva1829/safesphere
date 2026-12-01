package com.safesphere.sos

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

/** Stores the login token and the active incident id, encrypted at rest. */
object Prefs {
    private fun sp(ctx: Context): SharedPreferences {
        val key = MasterKey.Builder(ctx).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build()
        return EncryptedSharedPreferences.create(
            ctx, "safesphere_secure", key,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        )
    }

    fun baseUrl(ctx: Context): String = sp(ctx).getString("base_url", BuildConfig.DEFAULT_API_URL)!!.trimEnd('/')
    fun token(ctx: Context): String? = sp(ctx).getString("token", null)
    fun incidentId(ctx: Context): String? = sp(ctx).getString("incident_id", null)
    fun armed(ctx: Context): Boolean = sp(ctx).getBoolean("armed", false)

    fun saveLogin(ctx: Context, baseUrl: String, token: String) =
        sp(ctx).edit().putString("base_url", baseUrl.trimEnd('/')).putString("token", token).apply()

    fun setIncident(ctx: Context, id: String?) {
        val e = sp(ctx).edit()
        if (id == null) e.remove("incident_id") else e.putString("incident_id", id)
        e.apply()
    }

    fun setArmed(ctx: Context, v: Boolean) = sp(ctx).edit().putBoolean("armed", v).apply()
    fun logout(ctx: Context) = sp(ctx).edit().clear().apply()
}
