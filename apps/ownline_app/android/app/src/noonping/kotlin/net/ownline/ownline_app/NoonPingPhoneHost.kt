package net.ownline.ownline_app

import android.content.Intent
import android.os.Build
import android.view.KeyEvent
import android.view.WindowManager
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import net.ownline.ownline_app.phone.PhoneCallService
import net.ownline.ownline_app.phone.PhoneCoreBridge
import net.ownline.ownline_app.phone.PhoneRuntime
import net.ownline.ownline_app.phone.audio.IncomingRingController
import java.lang.ref.WeakReference

/** NoonPing build: wires PJSIP / Telecom VoIP runtime into MainActivity. */
internal class NoonPingPhoneHost {
    private var phoneBridge: PhoneCoreBridge? = null

    fun attach(activity: MainActivity, engine: FlutterEngine, requestBluetooth: (MethodChannel.Result) -> Unit) {
        PhoneRuntime.context = activity.applicationContext
        phoneBridge = PhoneCoreBridge(engine, requestBluetooth)
    }

    fun onCreate(activity: MainActivity, intent: Intent?) {
        syncLockScreenMode(activity, intent?.getBooleanExtra(PhoneCallService.EXTRA_FROM_INCOMING_CALL, false) == true)
    }

    fun onResume(activity: MainActivity) {
        PhoneRuntime.activeActivity = WeakReference(activity)
        syncLockScreenMode(activity)
        PhoneRuntime.core?.ensureRegistered()
    }

    fun onNewIntent(activity: MainActivity, intent: Intent) {
        syncLockScreenMode(activity, intent.getBooleanExtra(PhoneCallService.EXTRA_FROM_INCOMING_CALL, false))
    }

    fun syncLockScreenMode(activity: MainActivity, incoming: Boolean = false) {
        activity.runOnUiThread {
            val show = PhoneRuntime.hasLiveCall() || (incoming && PhoneRuntime.lastCall == null)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                activity.setShowWhenLocked(show)
                activity.setTurnScreenOn(show)
            } else {
                @Suppress("DEPRECATION")
                val flags = WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                    WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                if (show) activity.window.addFlags(flags) else activity.window.clearFlags(flags)
            }
        }
    }

    fun handleVolumeKeyDown(activity: MainActivity, event: KeyEvent): Boolean {
        return event.action == KeyEvent.ACTION_DOWN &&
            event.keyCode in listOf(KeyEvent.KEYCODE_VOLUME_UP, KeyEvent.KEYCODE_VOLUME_DOWN, KeyEvent.KEYCODE_MUTE) &&
            IncomingRingController.handleVolumeKeyDown(activity.applicationContext)
    }

    fun detach(activity: MainActivity) {
        phoneBridge?.detach()
        phoneBridge = null
        if (PhoneRuntime.activeActivity?.get() === activity) PhoneRuntime.activeActivity = null
    }
}
