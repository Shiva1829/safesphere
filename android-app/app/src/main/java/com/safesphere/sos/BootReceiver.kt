package com.safesphere.sos

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** After a reboot, bring back the "SOS ready" notification if the user had armed it. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED && Prefs.armed(context) && Prefs.token(context) != null) {
            try { SosService.start(context, SosService.ACTION_ARM) } catch (_: Exception) { /* OS may block; user can re-arm */ }
        }
    }
}
