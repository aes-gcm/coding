// Keeps the app at work when it is left in the middle of an answer or of a download: without it Android stops both within
// seconds. It is there only as long as there is something to do.
package io.github.aes_gcm.coding

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder

class Work : Service() {
    override fun onBind(i: Intent?): IBinder? = null

    override fun onStartCommand(i: Intent?, flags: Int, id: Int): Int {
        val m = getSystemService(NotificationManager::class.java)
        m.createNotificationChannel(NotificationChannel("work", "While it works", NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) })
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        startForeground(1, Notification.Builder(this, "work").setSmallIcon(R.drawable.icon_small).setContentTitle(i?.getStringExtra("what") ?: "Working").setContentIntent(open).setOngoing(true).build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        // Nothing is left to do; or Android has begun it anew without the app. Only after the line above: a service that was asked to
        // show itself and is stopped before it did ends the whole app.
        if (i == null || i.getStringExtra("what") == null) stopSelf()
        return START_NOT_STICKY
    }

    /** Android allows only some hours a day of it. What was fetched is kept, and goes on when the app is open. */
    override fun onTimeout(startId: Int, type: Int) = stopSelf()
    override fun onDestroy() { last = null }

    companion object {
        private var last: String? = null

        fun set(c: Context, what: String?) {
            if (what == last) return
            // Not allowed from everywhere: then it goes on for as long as Android lets it.
            try { c.startForegroundService(Intent(c, Work::class.java).putExtra("what", what)); last = what } catch (_: IllegalStateException) {}
        }
    }
}
