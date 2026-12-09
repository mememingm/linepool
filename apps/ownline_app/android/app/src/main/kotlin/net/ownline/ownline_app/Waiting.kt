package net.ownline.ownline_app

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
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PersistableBundle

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

    fun code(ctx: Context, title: String, body: String, code: String?, copyLabel: String?) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            nm.createNotificationChannel(
                NotificationChannel(CH_CODE, ctx.zh("验证码", "Codes"), NotificationManager.IMPORTANCE_HIGH),
            )
        }
        val id = nextCodeId++
        val b = builder(ctx, CH_CODE)
            .setSmallIcon(statIcon(ctx))
            .setContentTitle(title)
            .setContentText(body)
            .setContentIntent(open(ctx))
            .setAutoCancel(true)
            .setCategory(Notification.CATEGORY_MESSAGE)
            .setPriority(Notification.PRIORITY_HIGH)
            .setDefaults(Notification.DEFAULT_ALL)
        if (code != null) {
            val copy = PendingIntent.getBroadcast(
                ctx, id,
                Intent(ctx, CopyCodeReceiver::class.java).putExtra("code", code).putExtra("id", id),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            @Suppress("DEPRECATION")
            b.addAction(Notification.Action.Builder(null, copyLabel ?: ctx.zh("复制", "Copy"), copy).build())
        }
        nm.notify(id, b.build())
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
        ctx.getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
        ctx.getSystemService(NotificationManager::class.java).cancel(intent.getIntExtra("id", 0))
    }
}
