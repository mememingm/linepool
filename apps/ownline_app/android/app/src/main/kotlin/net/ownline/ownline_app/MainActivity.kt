package net.ownline.ownline_app

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    // A stable per-phone ID for the launch campaigns' one-per-device limit (survives reinstalling; the server stores
    // only a salted hash of it). See lib/core/api.dart.
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "ownline/device").setMethodCallHandler { call, result ->
            if (call.method == "id") {
                result.success(Settings.Secure.getString(contentResolver, Settings.Secure.ANDROID_ID))
            } else {
                result.notImplemented()
            }
        }
        // Background waiting for a code, the code notification, and the system share sheet (see Waiting.kt).
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "ownline/native").setMethodCallHandler { call, result ->
            when (call.method) {
                "askNotify" -> {
                    if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                        requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 7)
                    }
                    result.success(null)
                }
                "waitStart" -> {
                    try {
                        Waiting.start(applicationContext, call.argument<String>("number"))
                        result.success(true)
                    } catch (e: Exception) {
                        // Starting a foreground service from the background is refused on Android 12+; nothing to do.
                        result.success(false)
                    }
                }
                "waitStop" -> {
                    Waiting.stop(applicationContext)
                    result.success(null)
                }
                "code" -> {
                    Waiting.code(applicationContext, call.argument<String>("title") ?: "", call.argument<String>("body") ?: "", call.argument<String>("code"))
                    result.success(null)
                }
                "share" -> {
                    val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, call.argument<String>("text") ?: "")
                    startActivity(Intent.createChooser(send, null))
                    result.success(null)
                }
                else -> result.notImplemented()
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Android 12+ fades its launch icon out before the app shows. The app's first frame draws the same logo
        // in the same place (ui/splash.dart), so remove the system screen at once instead: no fade, no flicker.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            splashScreen.setOnExitAnimationListener { it.remove() }
        }
    }
}
