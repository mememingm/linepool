package net.ownline.ownline_app

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaMetadataRetriever
import android.media.Ringtone
import android.media.RingtoneManager
import android.media.ToneGenerator
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.provider.Settings
import android.speech.RecognizerIntent
import android.util.Base64
import android.view.KeyEvent
import android.view.WindowManager
import net.ownline.ownline_app.phone.PhoneCallService
import net.ownline.ownline_app.phone.PhoneCoreBridge
import net.ownline.ownline_app.phone.PhoneRuntime
import net.ownline.ownline_app.phone.audio.IncomingRingController
import net.ownline.ownline_app.phone.audio.SoundSettingsStore
import java.lang.ref.WeakReference
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.io.ByteArrayOutputStream
import java.util.Locale

class MainActivity : FlutterActivity() {
    private val noonPing get() = packageName == "com.noonping.app"
    private var phoneBridge: PhoneCoreBridge? = null
    private var pendingBluetooth: MethodChannel.Result? = null
    private val reqBluetooth = 4204

    private var pendingPickImage: MethodChannel.Result? = null
    private var pendingPickAudio: MethodChannel.Result? = null
    private var pendingPickVideo: MethodChannel.Result? = null
    private var pendingSpeechInput: MethodChannel.Result? = null
    private var pendingMicPermission: MethodChannel.Result? = null
    private var pendingScanQr: MethodChannel.Result? = null
    private var pendingPickRingtone: MethodChannel.Result? = null
    private var pendingImportRingtone: MethodChannel.Result? = null
    private var activeRingtone: Ringtone? = null
    private var toneGen: ToneGenerator? = null
    private val reqPickImage = 4201
    private val reqSpeechInput = 4202
    private val reqRecordAudio = 4203
    private val reqScanQr = 4205
    private val reqPickAudio = 4206
    private val reqPickVideo = 4207
    private val reqPickRingtone = 4208
    private val reqImportRingtone = 4209
    // A stable per-phone ID for the launch campaigns' one-per-device limit (survives reinstalling; the server stores
    // only a salted hash of it). See lib/core/api.dart.
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        if (noonPing) {
            PhoneRuntime.context = applicationContext
            phoneBridge = PhoneCoreBridge(
                flutterEngine,
                ::requestCallBluetooth,
                ::pickSystemRingtone,
                ::importCustomRingtone,
            )
        }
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
                    Waiting.code(
                        applicationContext,
                        title = call.argument<String>("title") ?: "",
                        body = call.argument<String>("body") ?: "",
                        code = call.argument<String>("code"),
                        copyLabel = call.argument<String>("copyLabel"),
                    )
                    result.success(null)
                }
                "share" -> {
                    val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, call.argument<String>("text") ?: "")
                    startActivity(Intent.createChooser(send, null))
                    result.success(null)
                }
                "installInvite" -> result.success(readInstallInvite())
                "device" -> result.success("${Build.MANUFACTURER} ${Build.MODEL} · Android ${Build.VERSION.RELEASE}")
                "pickImage" -> {
                    pendingPickImage?.success(null)
                    pendingPickImage = result
                    try {
                        val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                            type = "image/*"
                            addCategory(Intent.CATEGORY_OPENABLE)
                        }
                        @Suppress("DEPRECATION")
                        startActivityForResult(Intent.createChooser(intent, null), reqPickImage)
                    } catch (e: Exception) {
                        pendingPickImage = null
                        result.success(null)
                    }
                }
                "pickAudio" -> {
                    pendingPickAudio?.success(null)
                    pendingPickAudio = result
                    try {
                        val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                            type = "audio/*"
                            putExtra(
                                Intent.EXTRA_MIME_TYPES,
                                arrayOf(
                                    "audio/mpeg", "audio/mp3",
                                    "audio/mp4", "audio/x-m4a", "audio/m4a",
                                    "audio/ogg", "audio/wav", "audio/x-wav", "audio/wave",
                                ),
                            )
                            addCategory(Intent.CATEGORY_OPENABLE)
                        }
                        @Suppress("DEPRECATION")
                        startActivityForResult(Intent.createChooser(intent, null), reqPickAudio)
                    } catch (_: Exception) {
                        pendingPickAudio = null
                        result.success(null)
                    }
                }
                "pickVideo" -> {
                    pendingPickVideo?.success(null)
                    pendingPickVideo = result
                    try {
                        val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                            type = "video/mp4"
                            putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("video/mp4"))
                            addCategory(Intent.CATEGORY_OPENABLE)
                        }
                        @Suppress("DEPRECATION")
                        startActivityForResult(Intent.createChooser(intent, null), reqPickVideo)
                    } catch (_: Exception) {
                        pendingPickVideo = null
                        result.success(null)
                    }
                }
                "speechInput" -> {
                    pendingSpeechInput?.success(null)
                    pendingSpeechInput = result
                    try {
                        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                            putExtra(RecognizerIntent.EXTRA_LANGUAGE, call.argument<String>("locale") ?: Locale.getDefault().toLanguageTag())
                            call.argument<String>("prompt")?.let { putExtra(RecognizerIntent.EXTRA_PROMPT, it) }
                        }
                        @Suppress("DEPRECATION")
                        startActivityForResult(intent, reqSpeechInput)
                    } catch (e: Exception) {
                        pendingSpeechInput = null
                        result.success("__NO_RECOGNIZER__")
                    }
                }
                "askMic" -> {
                    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                        result.success(true)
                    } else {
                        pendingMicPermission?.success(false)
                        pendingMicPermission = result
                        requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), reqRecordAudio)
                    }
                }
                "scanQr" -> {
                    if (!noonPing) {
                        result.success(null)
                    } else {
                        pendingScanQr?.success(null)
                        pendingScanQr = result
                        try {
                            val intent = Intent().setClassName(this, "net.ownline.ownline_app.phone.QrScannerActivity")
                            intent.putExtra("zh", call.argument<Boolean>("zh") != false)
                            @Suppress("DEPRECATION")
                            startActivityForResult(intent, reqScanQr)
                        } catch (_: Exception) {
                            pendingScanQr = null
                            result.success(null)
                        }
                    }
                }
                "voiceRecStart" -> {
                    if (!noonPing || checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                        result.success(false)
                    } else {
                        result.success(invokeVoiceNoteHelper("startRecording", arrayOf(android.content.Context::class.java), arrayOf(applicationContext)) == true)
                    }
                }
                "voiceRecStop" -> {
                    if (!noonPing) {
                        result.success(null)
                    } else {
                        result.success(invokeVoiceNoteHelper("stopRecording", emptyArray(), emptyArray()))
                    }
                }
                "voiceRecCancel" -> {
                    if (noonPing) invokeVoiceNoteHelper("cancelRecording", emptyArray(), emptyArray())
                    result.success(null)
                }
                "voiceRecAmp" -> {
                    val amp = if (noonPing) (invokeVoiceNoteHelper("getAmplitude", emptyArray(), emptyArray()) as? Double) ?: 0.0 else 0.0
                    result.success(amp)
                }
                "voicePlay" -> {
                    val id = call.argument<String>("id") ?: ""
                    val b64 = call.argument<String>("base64") ?: ""
                    val ext = call.argument<String>("ext") ?: "m4a"
                    if (!noonPing || id.isEmpty() || b64.isEmpty()) {
                        result.success(false)
                    } else {
                        val onDone: () -> Unit = {
                            runOnUiThread {
                                try {
                                    flutterEngine.dartExecutor.binaryMessenger.let { m ->
                                        MethodChannel(m, "ownline/native").invokeMethod("voicePlayDone", mapOf("id" to id))
                                    }
                                } catch (_: Exception) {}
                            }
                        }
                        val ok = invokeVoiceNoteHelper(
                            "playBase64",
                            arrayOf(android.content.Context::class.java, String::class.java, String::class.java, String::class.java, Function0::class.java),
                            arrayOf(applicationContext, id, b64, ext, onDone),
                        ) == true
                        result.success(ok)
                    }
                }
                "voiceStop" -> {
                    if (noonPing) invokeVoiceNoteHelper("stopPlayback", emptyArray(), emptyArray())
                    result.success(null)
                }
                "ringStart" -> {
                    try {
                        activeRingtone?.stop()
                        val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
                        val r = RingtoneManager.getRingtone(applicationContext, uri)
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                            r.isLooping = true
                        }
                        r.audioAttributes = AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build()
                        r.play()
                        activeRingtone = r
                    } catch (_: Exception) {}
                    result.success(null)
                }
                "ringStop" -> {
                    try {
                        activeRingtone?.stop()
                        activeRingtone = null
                    } catch (_: Exception) {}
                    result.success(null)
                }
                "dtmfTone" -> {
                    val ch = call.argument<String>("digit") ?: ""
                    val tone = when (ch) {
                        "0" -> ToneGenerator.TONE_DTMF_0
                        "1" -> ToneGenerator.TONE_DTMF_1
                        "2" -> ToneGenerator.TONE_DTMF_2
                        "3" -> ToneGenerator.TONE_DTMF_3
                        "4" -> ToneGenerator.TONE_DTMF_4
                        "5" -> ToneGenerator.TONE_DTMF_5
                        "6" -> ToneGenerator.TONE_DTMF_6
                        "7" -> ToneGenerator.TONE_DTMF_7
                        "8" -> ToneGenerator.TONE_DTMF_8
                        "9" -> ToneGenerator.TONE_DTMF_9
                        "*" -> ToneGenerator.TONE_DTMF_S
                        "#" -> ToneGenerator.TONE_DTMF_P
                        else -> -1
                    }
                    if (tone >= 0) {
                        try {
                            if (toneGen == null) toneGen = ToneGenerator(AudioManager.STREAM_DTMF, 72)
                            toneGen?.startTone(tone, 110)
                        } catch (_: Exception) {}
                    }
                    result.success(null)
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

    @Suppress("DEPRECATION")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == reqPickRingtone) {
            val cb = pendingPickRingtone ?: return
            pendingPickRingtone = null
            if (resultCode != Activity.RESULT_OK) {
                cb.success(null)
                return
            }
            val pickedUri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                data?.getParcelableExtra(RingtoneManager.EXTRA_RINGTONE_PICKED_URI, android.net.Uri::class.java)
            } else {
                @Suppress("DEPRECATION")
                data?.getParcelableExtra(RingtoneManager.EXTRA_RINGTONE_PICKED_URI)
            }
            if (pickedUri == null) {
                cb.success(mapOf("silent" to true))
            } else {
                val title = SoundSettingsStore.resolveRingtoneTitle(applicationContext, pickedUri)
                cb.success(mapOf("uri" to pickedUri.toString(), "title" to title))
            }
            return
        }
        if (requestCode == reqImportRingtone) {
            val cb = pendingImportRingtone ?: return
            pendingImportRingtone = null
            val uri = if (resultCode == Activity.RESULT_OK) data?.data else null
            if (uri == null) {
                cb.success(null)
                return
            }
            Thread {
                val res: Map<String, Any?> = try {
                    SoundSettingsStore.importCustomAudio(applicationContext, uri)
                } catch (err: IllegalArgumentException) {
                    mapOf("error" to (err.message ?: "音频格式不支持"))
                } catch (_: Throwable) {
                    mapOf("error" to "读取自定义铃声失败")
                }
                runOnUiThread {
                    if (!isDestroyed) runCatching { cb.success(res) }
                }
            }.start()
            return
        }
        if (requestCode == reqScanQr) {
            val cb = pendingScanQr ?: return
            pendingScanQr = null
            if (resultCode != Activity.RESULT_OK) {
                cb.success(null)
                return
            }
            cb.success(data?.getStringExtra("qr_text")?.trim()?.takeIf { it.isNotEmpty() })
            return
        }
        if (requestCode == reqSpeechInput) {
            val cb = pendingSpeechInput ?: return
            pendingSpeechInput = null
            if (resultCode != Activity.RESULT_OK) {
                cb.success(null)
                return
            }
            val matches = data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)
            cb.success(matches?.firstOrNull()?.trim())
            return
        }
        if (requestCode == reqPickAudio) {
            val cb = pendingPickAudio ?: return
            pendingPickAudio = null
            val uri = if (resultCode == Activity.RESULT_OK) data?.data else null
            if (uri == null) {
                cb.success(null)
                return
            }
            Thread {
                val res = try {
                    readPickedAudio(uri)
                } catch (_: Throwable) {
                    mapOf("error" to "READ_FAILED")
                }
                runOnUiThread {
                    if (!isDestroyed) runCatching { cb.success(res) }
                }
            }.start()
            return
        }
        if (requestCode == reqPickVideo) {
            val cb = pendingPickVideo ?: return
            pendingPickVideo = null
            val uri = if (resultCode == Activity.RESULT_OK) data?.data else null
            if (uri == null) {
                cb.success(null)
                return
            }
            Thread {
                val res = try {
                    readPickedVideo(uri)
                } catch (_: Throwable) {
                    mapOf("error" to "READ_FAILED")
                }
                runOnUiThread {
                    if (!isDestroyed) runCatching { cb.success(res) }
                }
            }.start()
            return
        }
        if (requestCode != reqPickImage) return
        val cb = pendingPickImage ?: return
        pendingPickImage = null
        val uri = if (resultCode == Activity.RESULT_OK) data?.data else null
        if (uri == null) {
            cb.success(null)
            return
        }
        try {
            var fileName = "photo.jpg"
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    val idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (idx >= 0) fileName = c.getString(idx) ?: fileName
                }
            }
            val raw = contentResolver.openInputStream(uri)?.use { it.readBytes() }
            if (raw == null || raw.isEmpty()) { cb.success(null); return }
            // Downscale large photos to <= 1280px JPEG so carrier MMS delivery stays fast and reliable.
            val bmp = BitmapFactory.decodeByteArray(raw, 0, raw.size)
            val finalBytes: ByteArray
            val contentType: String
            if (bmp != null) {
                val maxSide = 1280
                val scale = minOf(1.0f, maxSide.toFloat() / maxOf(bmp.width, bmp.height).toFloat())
                val scaled = if (scale < 1.0f) {
                    Bitmap.createScaledBitmap(bmp, maxOf(1, (bmp.width * scale).toInt()), maxOf(1, (bmp.height * scale).toInt()), true)
                } else bmp
                val baos = ByteArrayOutputStream()
                scaled.compress(Bitmap.CompressFormat.JPEG, 82, baos)
                finalBytes = baos.toByteArray()
                contentType = "image/jpeg"
                if (scaled !== bmp) scaled.recycle()
                bmp.recycle()
                if (!fileName.endsWith(".jpg", true) && !fileName.endsWith(".jpeg", true)) {
                    fileName = fileName.substringBeforeLast('.') + ".jpg"
                }
            } else {
                finalBytes = raw
                contentType = contentResolver.getType(uri) ?: "image/jpeg"
            }
            if (finalBytes.size > 5 * 1024 * 1024) { cb.success(null); return }
            cb.success(mapOf(
                "fileName" to fileName,
                "contentType" to contentType,
                "base64" to Base64.encodeToString(finalBytes, Base64.NO_WRAP),
                "bytes" to finalBytes.size,
            ))
        } catch (e: Exception) {
            cb.success(null)
        }
    }

    private fun readPickedAudio(uri: android.net.Uri): Map<String, Any>? {
        return try {
            var fileName = "audio.m4a"
            var reportedSize = -1L
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    val nameIdx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (nameIdx >= 0) fileName = c.getString(nameIdx)?.takeIf { it.isNotBlank() } ?: fileName
                    val sizeIdx = c.getColumnIndex(OpenableColumns.SIZE)
                    if (sizeIdx >= 0 && !c.isNull(sizeIdx)) reportedSize = c.getLong(sizeIdx)
                }
            }
            val maxBytes = 5 * 1024 * 1024
            if (reportedSize > maxBytes) {
                return mapOf("error" to "TOO_LARGE")
            }

            val rawMime = (contentResolver.getType(uri) ?: "").substringBefore(';').trim().lowercase(Locale.US)
            if (rawMime.startsWith("video/")) {
                return mapOf("error" to "UNSUPPORTED_TYPE")
            }
            val ext = fileName.substringAfterLast('.', "").lowercase(Locale.US)
            val normalizedMime = when {
                rawMime in setOf("audio/mpeg", "audio/mp3") || ext == "mp3" -> "audio/mpeg"
                rawMime in setOf("audio/mp4", "audio/x-m4a", "audio/m4a", "audio/mp4a-latm") || ext in setOf("m4a", "mp4") -> "audio/mp4"
                rawMime in setOf("audio/ogg", "application/ogg") || ext in setOf("ogg", "oga") -> "audio/ogg"
                rawMime in setOf("audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave") || ext == "wav" -> "audio/wav"
                else -> ""
            }
            if (normalizedMime.isEmpty()) {
                return mapOf("error" to "UNSUPPORTED_TYPE")
            }

            // Stream with a strict 5MB cap so selecting a huge music file never causes OOM.
            val baos = ByteArrayOutputStream()
            val buf = ByteArray(16384)
            var total = 0
            contentResolver.openInputStream(uri)?.use { input ->
                while (true) {
                    val n = input.read(buf)
                    if (n <= 0) break
                    total += n
                    if (total > maxBytes) return mapOf("error" to "TOO_LARGE")
                    baos.write(buf, 0, n)
                }
            } ?: return mapOf("error" to "READ_FAILED")
            val bytes = baos.toByteArray()
            if (bytes.isEmpty()) return mapOf("error" to "READ_FAILED")

            var durationSec = 0
            val mmr = MediaMetadataRetriever()
            try {
                mmr.setDataSource(applicationContext, uri)
                val ms = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
                if (ms > 0L) durationSec = ((ms + 500L) / 1000L).toInt().coerceAtLeast(1)
            } catch (_: Exception) {
            } finally {
                runCatching { mmr.release() }
            }

            mapOf(
                "fileName" to fileName,
                "contentType" to normalizedMime,
                "base64" to Base64.encodeToString(bytes, Base64.NO_WRAP),
                "bytes" to bytes.size,
                "durationSec" to durationSec,
            )
        } catch (_: Throwable) {
            mapOf("error" to "READ_FAILED")
        }
    }

    private fun readPickedVideo(uri: android.net.Uri): Map<String, Any>? {
        return try {
            var fileName = "video.mp4"
            var reportedSize = -1L
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    val nameIdx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (nameIdx >= 0) fileName = c.getString(nameIdx)?.takeIf { it.isNotBlank() } ?: fileName
                    val sizeIdx = c.getColumnIndex(OpenableColumns.SIZE)
                    if (sizeIdx >= 0 && !c.isNull(sizeIdx)) reportedSize = c.getLong(sizeIdx)
                }
            }
            val maxBytes = 5 * 1024 * 1024
            if (reportedSize > maxBytes) {
                return mapOf("error" to "TOO_LARGE")
            }

            val rawMime = (contentResolver.getType(uri) ?: "").substringBefore(';').trim().lowercase(Locale.US)
            val ext = fileName.substringAfterLast('.', "").lowercase(Locale.US)
            val normalizedMime = if (rawMime == "video/mp4" || ext == "mp4") "video/mp4" else ""
            if (normalizedMime.isEmpty()) {
                return mapOf("error" to "UNSUPPORTED_TYPE")
            }

            val baos = ByteArrayOutputStream()
            val buf = ByteArray(16384)
            var total = 0
            contentResolver.openInputStream(uri)?.use { input ->
                while (true) {
                    val n = input.read(buf)
                    if (n <= 0) break
                    total += n
                    if (total > maxBytes) return mapOf("error" to "TOO_LARGE")
                    baos.write(buf, 0, n)
                }
            } ?: return mapOf("error" to "READ_FAILED")
            val bytes = baos.toByteArray()
            if (bytes.isEmpty()) return mapOf("error" to "READ_FAILED")

            var durationSec = 0
            val mmr = MediaMetadataRetriever()
            try {
                mmr.setDataSource(applicationContext, uri)
                val ms = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
                if (ms > 0L) durationSec = ((ms + 500L) / 1000L).toInt().coerceAtLeast(1)
            } catch (_: Exception) {
            } finally {
                runCatching { mmr.release() }
            }

            mapOf(
                "fileName" to fileName,
                "contentType" to normalizedMime,
                "base64" to Base64.encodeToString(bytes, Base64.NO_WRAP),
                "bytes" to bytes.size,
                "durationSec" to durationSec,
            )
        } catch (_: Throwable) {
            mapOf("error" to "READ_FAILED")
        }
    }

    private fun pickSystemRingtone(currentUri: String?, result: MethodChannel.Result) {
        pendingPickRingtone?.success(null)
        pendingPickRingtone = result
        try {
            val existing = currentUri?.takeIf { it.isNotBlank() }?.let { runCatching { android.net.Uri.parse(it) }.getOrNull() }
                ?: RingtoneManager.getActualDefaultRingtoneUri(applicationContext, RingtoneManager.TYPE_RINGTONE)
            val intent = Intent(RingtoneManager.ACTION_RINGTONE_PICKER).apply {
                putExtra(RingtoneManager.EXTRA_RINGTONE_TYPE, RingtoneManager.TYPE_RINGTONE)
                putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_DEFAULT, true)
                putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_SILENT, true)
                putExtra(RingtoneManager.EXTRA_RINGTONE_EXISTING_URI, existing)
                putExtra(RingtoneManager.EXTRA_RINGTONE_TITLE, "选择来电铃声")
            }
            @Suppress("DEPRECATION")
            startActivityForResult(intent, reqPickRingtone)
        } catch (_: Exception) {
            pendingPickRingtone = null
            result.success(null)
        }
    }

    private fun importCustomRingtone(result: MethodChannel.Result) {
        pendingImportRingtone?.success(null)
        pendingImportRingtone = result
        try {
            val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                type = "audio/*"
                addCategory(Intent.CATEGORY_OPENABLE)
            }
            @Suppress("DEPRECATION")
            startActivityForResult(Intent.createChooser(intent, null), reqImportRingtone)
        } catch (_: Exception) {
            pendingImportRingtone = null
            result.success(null)
        }
    }

    private fun requestCallBluetooth(result: MethodChannel.Result) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
            checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED
        ) {
            result.success(true)
        } else if (pendingBluetooth == null) {
            pendingBluetooth = result
            requestPermissions(arrayOf(Manifest.permission.BLUETOOTH_CONNECT), reqBluetooth)
        } else {
            result.success(false)
        }
    }

    override fun onResume() {
        super.onResume()
        if (!noonPing) return
        PhoneRuntime.activeActivity = WeakReference(this)
        syncLockScreenMode()
        PhoneRuntime.core?.ensureRegistered()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (!noonPing) return
        setIntent(intent)
        syncLockScreenMode(intent.getBooleanExtra(PhoneCallService.EXTRA_FROM_INCOMING_CALL, false))
    }

    internal fun syncLockScreenMode(incoming: Boolean = false) {
        runOnUiThread {
            val show = PhoneRuntime.hasLiveCall() || (incoming && PhoneRuntime.lastCall == null)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                setShowWhenLocked(show)
                setTurnScreenOn(show)
            } else {
                @Suppress("DEPRECATION")
                val flags = WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                    WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                if (show) window.addFlags(flags) else window.clearFlags(flags)
            }
        }
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (noonPing && event.action == KeyEvent.ACTION_DOWN &&
            event.keyCode in listOf(KeyEvent.KEYCODE_VOLUME_UP, KeyEvent.KEYCODE_VOLUME_DOWN, KeyEvent.KEYCODE_MUTE) &&
            IncomingRingController.handleVolumeKeyDown(applicationContext)
        ) return true
        return super.dispatchKeyEvent(event)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == reqBluetooth) {
            pendingBluetooth?.success(grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED)
            pendingBluetooth = null
        }
        if (requestCode == reqRecordAudio) {
            val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
            pendingMicPermission?.success(granted)
            pendingMicPermission = null
        }
    }

    private fun invokeVoiceNoteHelper(method: String, paramTypes: Array<Class<*>>, args: Array<Any>): Any? {
        return try {
            val cls = Class.forName("net.ownline.ownline_app.phone.VoiceNoteHelper")
            val instance = cls.getField("INSTANCE").get(null)
            cls.getMethod(method, *paramTypes).invoke(instance, *args)
        } catch (_: Exception) {
            null
        }
    }

    override fun onDestroy() {
        if (noonPing) invokeVoiceNoteHelper("releaseAll", emptyArray(), emptyArray())
        phoneBridge?.detach()
        phoneBridge = null
        pendingBluetooth?.success(false)
        pendingBluetooth = null
        pendingScanQr?.success(null)
        pendingScanQr = null
        pendingPickRingtone?.success(null)
        pendingPickRingtone = null
        pendingImportRingtone?.success(null)
        pendingImportRingtone = null
        pendingPickAudio?.success(null)
        pendingPickAudio = null
        pendingPickVideo?.success(null)
        pendingPickVideo = null
        if (noonPing && PhoneRuntime.activeActivity?.get() === this) PhoneRuntime.activeActivity = null
        try { activeRingtone?.stop() } catch (_: Exception) {}
        try { toneGen?.release() } catch (_: Exception) {}
        activeRingtone = null
        toneGen = null
        super.onDestroy()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (noonPing) syncLockScreenMode(intent?.getBooleanExtra(PhoneCallService.EXTRA_FROM_INCOMING_CALL, false) == true)
        // Android 12+ fades its launch icon out before the app shows. The app's first frame draws the same logo
        // in the same place (ui/splash.dart), so remove the system screen at once instead: no fade, no flicker.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            splashScreen.setOnExitAnimationListener { it.remove() }
        }
    }
}
