package net.ownline.ownline_app

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PersistableBundle
import org.json.JSONArray
import org.json.JSONObject

/**
 * Background delivery without a push service (2026-11-24, option A).
 *
 * After the user copies a number they leave for another app to request a code. For the next few minutes
 * [WaitingService] runs as a foreground service so Android keeps the process (and the Dart poller) alive; the app
 * shows a quiet ongoing notification while it waits. When a code arrives the Dart side calls [Waiting.code], which
 * posts a heads-up notification with the code in its title and a copy action ([CopyCodeReceiver]).
 */
object Waiting {
    const val CH_WAIT = "waiting"
    const val CH_CODE = "codes"
    private const val ID_WAIT = 1
    private var nextCodeId = 100

    // Copies made from a code notification run without a Flutter engine; they wait here until the app drains them.
    private const val NATIVE_PREFS = "ownline_native_events"
    private const val NATIVE_KEY = "pending"
    private const val NATIVE_MAX = 50

    fun open(ctx: Context): PendingIntent = PendingIntent.getActivity(
        ctx, 0,
        Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    private fun statIcon(ctx: Context): Int =
        if (ctx.packageName == "com.noonping.app") R.drawable.ic_stat_noonping else R.drawable.ic_stat_ownline

    fun waitingNotification(ctx: Context, number: String?, title: String?, channelName: String?): Notification {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CH_WAIT,
                channelName ?: ctx.zh("等验证码", "Waiting for codes"),
                NotificationManager.IMPORTANCE_LOW,
            ).apply { setShowBadge(false) }
            ctx.getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
        return builder(ctx, CH_WAIT)
            .setSmallIcon(statIcon(ctx))
            .setContentTitle(title ?: ctx.zh("等验证码中", "Waiting for a code"))
            .apply { if (number != null) setContentText(number) }
            .setContentIntent(open(ctx))
            .setOngoing(true)
            .build()
    }

    fun start(ctx: Context, number: String?, title: String?, channelName: String?) {
        val i = Intent(ctx, WaitingService::class.java)
            .putExtra("number", number)
            .putExtra("title", title)
            .putExtra("channelName", channelName)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(i) else ctx.startService(i)
    }

    fun stop(ctx: Context) {
        ctx.stopService(Intent(ctx, WaitingService::class.java))
    }

    fun code(ctx: Context, title: String, body: String, code: String?, copyLabel: String?, sub: String? = null,
             account: String? = null, demo: Boolean = false): Map<String, Any?> {
        val nm = ctx.getSystemService(NotificationManager::class.java)
            ?: return mapOf("posted" to false, "outcome" to "unavailable")
        if (Build.VERSION.SDK_INT >= 33 && ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            return mapOf("posted" to false, "outcome" to "permission_denied")
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && !nm.areNotificationsEnabled()) {
            return mapOf("posted" to false, "outcome" to "app_disabled")
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            nm.createNotificationChannel(
                NotificationChannel(CH_CODE, ctx.zh("验证码", "Codes"), NotificationManager.IMPORTANCE_HIGH),
            )
            if (nm.getNotificationChannel(CH_CODE)?.importance == NotificationManager.IMPORTANCE_NONE) {
                return mapOf("posted" to false, "outcome" to "channel_disabled")
            }
        }
        val id = nextCodeId++
        val b = builder(ctx, CH_CODE)
            .setSmallIcon(statIcon(ctx))
            .setContentTitle(title)
            .setContentText(body)
            .apply { if (sub != null) setSubText(sub) }
            .setContentIntent(open(ctx))
            .setAutoCancel(true)
            .setCategory(Notification.CATEGORY_MESSAGE)
            .setPriority(Notification.PRIORITY_HIGH)
            .setDefaults(Notification.DEFAULT_ALL)
        if (code != null) {
            val copy = PendingIntent.getBroadcast(
                ctx, id,
                Intent(ctx, CopyCodeReceiver::class.java).putExtra("code", code).putExtra("id", id)
                    .putExtra("account", account).putExtra("demo", demo),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            @Suppress("DEPRECATION")
            b.addAction(Notification.Action.Builder(null, copyLabel ?: ctx.zh("复制", "Copy"), copy).build())
        }
        return try {
            nm.notify(id, b.build())
            mapOf("posted" to true, "outcome" to "posted")
        } catch (e: Exception) {
            // A channel or permission change between the checks and the post.
            mapOf("posted" to false, "outcome" to "post_failed")
        }
    }

    /** Remembers a successful copy made from the notification; only the action, its time and the account, never the code. */
    fun recordCopy(ctx: Context, account: String?, demo: Boolean) {
        if (account.isNullOrEmpty()) return
        val prefs = ctx.getSharedPreferences(NATIVE_PREFS, Context.MODE_PRIVATE)
        synchronized(this) {
            val events = try {
                JSONArray(prefs.getString(NATIVE_KEY, "[]") ?: "[]")
            } catch (e: Exception) {
                JSONArray()
            }
            while (events.length() >= NATIVE_MAX) events.remove(0)
            events.put(JSONObject().apply {
                put("id", java.util.UUID.randomUUID().toString())
                put("name", "code_copy")
                put("at", System.currentTimeMillis())
                put("account", account)
                put("props", JSONObject().put("kind", "code").put("demo", demo))
            })
            prefs.edit().putString(NATIVE_KEY, events.toString()).commit()
        }
    }

    /** What [recordCopy] kept while no Flutter engine was alive; rows stay until [ackCopies] proves they were saved. */
    fun pendingCopies(ctx: Context): String {
        val prefs = ctx.getSharedPreferences(NATIVE_PREFS, Context.MODE_PRIVATE)
        return synchronized(this) { prefs.getString(NATIVE_KEY, "[]") ?: "[]" }
    }

    /** Drops the rows the app has written to its own analytics queue. */
    fun ackCopies(ctx: Context, ids: List<String>) {
        if (ids.isEmpty()) return
        val prefs = ctx.getSharedPreferences(NATIVE_PREFS, Context.MODE_PRIVATE)
        synchronized(this) {
            val events = try {
                JSONArray(prefs.getString(NATIVE_KEY, "[]") ?: "[]")
            } catch (e: Exception) {
                return
            }
            val done = ids.toHashSet()
            val keep = JSONArray()
            for (i in 0 until events.length()) {
                val event = events.optJSONObject(i) ?: continue
                if (event.optString("id") !in done) keep.put(event)
            }
            prefs.edit().putString(NATIVE_KEY, keep.toString()).commit()
        }
    }

    @Suppress("DEPRECATION")
    private fun builder(ctx: Context, channel: String): Notification.Builder =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(ctx, channel) else Notification.Builder(ctx)

    const val WAIT_ID = ID_WAIT
}

private fun Context.zh(zh: String, en: String): String =
    if (java.util.Locale.getDefault().language == "zh") zh else en

class WaitingService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val n = Waiting.waitingNotification(
            this,
            number = intent?.getStringExtra("number"),
            title = intent?.getStringExtra("title"),
            channelName = intent?.getStringExtra("channelName"),
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(Waiting.WAIT_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            startForeground(Waiting.WAIT_ID, n)
        }
        // If Android kills the process the Dart poller is gone too; don't come back as an empty service.
        return START_NOT_STICKY
    }

    // Android 15 caps dataSync services; if the cap is hit, just stop waiting.
    override fun onTimeout(startId: Int, fgsType: Int) {
        stopSelf()
    }
}

class CopyCodeReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        val code = intent.getStringExtra("code") ?: return
        val clip = ClipData.newPlainText("code", code)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            clip.description.extras = PersistableBundle().apply {
                putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
            }
        }
        try {
            ctx.getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
        } catch (e: Exception) {
            return
        }
        Waiting.recordCopy(ctx.applicationContext, intent.getStringExtra("account"), intent.getBooleanExtra("demo", false))
        ctx.getSystemService(NotificationManager::class.java).cancel(intent.getIntExtra("id", 0))
    }
}
