package net.ownline.ownline_app

import android.content.Intent
import android.view.KeyEvent
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

/** Receive-only OwnLine build: VoIP / PJSIP / Telecom runtime is compiled out completely. */
internal class NoonPingPhoneHost {
    fun attach(activity: MainActivity, engine: FlutterEngine, requestBluetooth: (MethodChannel.Result) -> Unit) {}
    fun onCreate(activity: MainActivity, intent: Intent?) {}
    fun onResume(activity: MainActivity) {}
    fun onNewIntent(activity: MainActivity, intent: Intent) {}
    fun syncLockScreenMode(activity: MainActivity, incoming: Boolean = false) {}
    fun handleVolumeKeyDown(activity: MainActivity, event: KeyEvent): Boolean = false
    fun detach(activity: MainActivity) {}
}
