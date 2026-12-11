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
                        result.success(true)
                    } else {
                        result.success(false)
                    }
                }
                "openNotifySettings" -> {
                    try {
                        val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                            Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
                        } else {
                            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, android.net.Uri.parse("package:$packageName"))
                        }
                        startActivity(intent)
                        result.success(true)
                    } catch (e: Exception) {
                        result.success(false)
                    }
                }
                // Once: the system's "let this app run in the background" dialog (see the manifest note).
                "askBackground" -> {
                    val pm = getSystemService(android.os.PowerManager::class.java)
                    if (pm != null && !pm.isIgnoringBatteryOptimizations(packageName)) {
                        try {
                            @android.annotation.SuppressLint("BatteryLife")
                            val ask = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, android.net.Uri.parse("package:$packageName"))
                            startActivity(ask)
                            result.success(true)
                        } catch (e: Exception) {
                            result.success(false)
                        }
                    } else {
                        result.success(false)
                    }
                }
                "waitStart" -> {
                    try {
                        Waiting.start(
                            applicationContext,
                            number = call.argument<String>("number"),
                            title = call.argument<String>("title"),
                            channelName = call.argument<String>("channelName"),
                        )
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
                    result.success(Waiting.code(
                        applicationContext,
                        title = call.argument<String>("title") ?: "",
                        body = call.argument<String>("body") ?: "",
                        sub = call.argument<String>("sub"),
                        code = call.argument<String>("code"),
                        copyLabel = call.argument<String>("copyLabel"),
                        account = call.argument<String>("account"),
                        demo = call.argument<Boolean>("demo") == true,
                    ))
                }
                "drainNativeEvents" -> result.success(Waiting.pendingCopies(applicationContext))
                "ackNativeEvents" -> {
                    Waiting.ackCopies(applicationContext, call.argument<List<String>>("ids") ?: emptyList())
                    result.success(null)
                }
                "share" -> {
                    val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, call.argument<String>("text") ?: "")
                    startActivity(Intent.createChooser(send, null))
                    result.success(null)
                }
                "installInvite" -> result.success(readInstallInvite())
                "device" -> result.success("${Build.MANUFACTURER} ${Build.MODEL} · Android ${Build.VERSION.RELEASE}")
                // For analytics: can a code notification show, and is the app exempt from battery freezing.
                "health" -> {
                    val pm = getSystemService(android.os.PowerManager::class.java)
                    result.success(mapOf(
                        "notify" to (Build.VERSION.SDK_INT < 24 || getSystemService(android.app.NotificationManager::class.java)?.areNotificationsEnabled() != false),
                        "battery" to (pm?.isIgnoringBatteryOptimizations(packageName) == true),
                        "maker" to Build.MANUFACTURER.lowercase(),
                        "model" to Build.MODEL.lowercase(),
                        "sdk" to Build.VERSION.SDK_INT,
                    ))
                }
                else -> result.notImplemented()
            }
        }
    }

    // The invite code the download link (/d/CODE) wrote into this package's APK signing block as field 0x4F4C4956
    // ("invite=CODE"). The v2 signature does not cover unknown fields, so the signature stays valid. Null when absent.
    private fun readInstallInvite(): String? {
        try {
            java.io.RandomAccessFile(applicationInfo.sourceDir, "r").use { f ->
                val len = f.length()
                val tailLen = minOf(len, 65557L).toInt()
                val tail = ByteArray(tailLen)
                f.seek(len - tailLen)
                f.readFully(tail)
                var at = -1
                for (i in tailLen - 22 downTo 0) {
                    if (tail[i] == 0x50.toByte() && tail[i + 1] == 0x4b.toByte() && tail[i + 2] == 0x05.toByte() && tail[i + 3] == 0x06.toByte()) { at = i; break }
                }
                if (at < 0) return null
                val bb = java.nio.ByteBuffer.wrap(tail).order(java.nio.ByteOrder.LITTLE_ENDIAN)
                val cd = bb.getInt(at + 16).toLong() and 0xFFFFFFFFL
                if (cd < 32) return null
                val footer = ByteArray(24)
                f.seek(cd - 24)
                f.readFully(footer)
                if (String(footer, 8, 16, Charsets.ISO_8859_1) != "APK Sig Block 42") return null
                val fb = java.nio.ByteBuffer.wrap(footer).order(java.nio.ByteOrder.LITTLE_ENDIAN)
                val size = fb.getLong(0)
                if (size < 24 || size > cd) return null
                val body = ByteArray((size - 24).toInt())
                f.seek(cd - size - 8 + 8)
                f.readFully(body)
                val b = java.nio.ByteBuffer.wrap(body).order(java.nio.ByteOrder.LITTLE_ENDIAN)
                var p = 0
                while (p + 12 <= body.size) {
                    val n = b.getLong(p)
                    if (n < 4 || p + 8 + n > body.size) return null
                    if (b.getInt(p + 8) == 0x4F4C4956) {
                        val text = String(body, p + 12, (n - 4).toInt(), Charsets.UTF_8)
                        return if (text.startsWith("invite=")) text.substring(7) else null
                    }
                    p += (8 + n).toInt()
                }
            }
        } catch (e: Exception) {
        }
        return null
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
