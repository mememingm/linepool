package net.ownline.ownline_app.phone

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.os.Build
import android.util.Base64
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Lightweight native Android audio recorder (MPEG-4 AAC .m4a, audio/mp4) and MediaPlayer
 * for NoonPing MMS_VOICE messages. Zero third-party library bloat; strictly cache-scoped.
 */
internal object VoiceNoteHelper {
    private val lock = Any()
    private var recorder: MediaRecorder? = null
    private var recordFile: File? = null
    private var recordStartedAtMs: Long = 0L

    private var player: MediaPlayer? = null
    private var playingId: String? = null
    private var playFile: File? = null

    fun startRecording(context: Context): Boolean = synchronized(lock) {
        stopPlaybackLocked()
        cancelRecordingLocked()
        var out: File? = null
        var mr: MediaRecorder? = null
        try {
            out = File(context.cacheDir, "noonping_voice_rec_${System.currentTimeMillis()}.m4a")
            @Suppress("DEPRECATION")
            mr = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) MediaRecorder(context) else MediaRecorder()
            mr.setAudioSource(MediaRecorder.AudioSource.MIC)
            mr.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            mr.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            mr.setAudioEncodingBitRate(32_000)
            mr.setAudioSamplingRate(22_050)
            mr.setAudioChannels(1)
            mr.setMaxDuration(60_000)
            mr.setMaxFileSize(4L * 1024L * 1024L)
            mr.setOutputFile(out.absolutePath)
            mr.prepare()
            mr.start()
            recorder = mr
            recordFile = out
            recordStartedAtMs = System.currentTimeMillis()
            true
        } catch (_: Exception) {
            if (recorder == null) {
                runCatching { mr?.release() }
                runCatching { out?.delete() }
            }
            cancelRecordingLocked()
            false
        }
    }

    fun stopRecording(): Map<String, Any>? = synchronized(lock) {
        val mr = recorder ?: return null
        val file = recordFile
        val elapsedMs = (System.currentTimeMillis() - recordStartedAtMs).coerceAtLeast(0L)
        recorder = null
        recordFile = null
        recordStartedAtMs = 0L
        try {
            mr.stop()
        } catch (_: Exception) {
            runCatching { mr.release() }
            runCatching { file?.delete() }
            return null
        }
        runCatching { mr.release() }
        if (file == null || !file.exists()) return null
        return try {
            val bytes = file.readBytes()
            if (bytes.size < 256 || bytes.size > 5 * 1024 * 1024) return null
            val stamp = SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(Date())
            val durationSec = ((elapsedMs + 500L) / 1000L).toInt().coerceIn(1, 60)
            mapOf(
                "fileName" to "voice-$stamp.m4a",
                "contentType" to "audio/mp4",
                "base64" to Base64.encodeToString(bytes, Base64.NO_WRAP),
                "bytes" to bytes.size,
                "durationSec" to durationSec,
            )
        } catch (_: Exception) {
            null
        } finally {
            runCatching { file.delete() }
        }
    }

    fun cancelRecording() = synchronized(lock) {
        cancelRecordingLocked()
    }

    /** Normalized live microphone amplitude in 0.0..1.0 for WeChat-style waveform feedback. */
    fun getAmplitude(): Double = synchronized(lock) {
        val mr = recorder ?: return 0.0
        return try {
            val raw = mr.maxAmplitude.coerceAtLeast(0)
            // MediaRecorder.maxAmplitude ranges 0..32767; gentle power curve makes speech lively.
            val norm = (raw.toDouble() / 16000.0).coerceIn(0.0, 1.0)
            Math.pow(norm, 0.65)
        } catch (_: Exception) {
            0.0
        }
    }

    private fun cancelRecordingLocked() {
        val mr = recorder
        val file = recordFile
        recorder = null
        recordFile = null
        recordStartedAtMs = 0L
        if (mr != null) {
            runCatching { mr.stop() }
            runCatching { mr.release() }
        }
        runCatching { file?.delete() }
    }

    fun playBase64(context: Context, id: String, base64: String, ext: String, onFinished: () -> Unit): Boolean =
        synchronized(lock) {
            stopPlaybackLocked()
            var tmp: File? = null
            var mp: MediaPlayer? = null
            try {
                val data = Base64.decode(base64, Base64.DEFAULT)
                if (data.isEmpty() || data.size > 10 * 1024 * 1024) return false
                val safeExt = ext.lowercase(Locale.US).replace(Regex("[^a-z0-9]"), "").ifEmpty { "m4a" }
                tmp = File(context.cacheDir, "noonping_voice_play_${System.currentTimeMillis()}.$safeExt")
                tmp.writeBytes(data)
                mp = MediaPlayer().apply {
                    setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build(),
                    )
                    setDataSource(tmp.absolutePath)
                    setOnCompletionListener {
                        synchronized(lock) {
                            if (playingId == id) stopPlaybackLocked()
                        }
                        onFinished()
                    }
                    setOnErrorListener { _, _, _ ->
                        synchronized(lock) {
                            if (playingId == id) stopPlaybackLocked()
                        }
                        onFinished()
                        true
                    }
                    prepare()
                    start()
                }
                player = mp
                playingId = id
                playFile = tmp
                true
            } catch (_: Exception) {
                if (player == null) {
                    runCatching { mp?.release() }
                    runCatching { tmp?.delete() }
                }
                stopPlaybackLocked()
                false
            }
        }

    fun stopPlayback() = synchronized(lock) {
        stopPlaybackLocked()
    }

    fun currentPlayingId(): String? = synchronized(lock) {
        if (player?.isPlaying == true) playingId else null
    }

    private fun stopPlaybackLocked() {
        val mp = player
        val file = playFile
        player = null
        playingId = null
        playFile = null
        if (mp != null) {
            runCatching { if (mp.isPlaying) mp.stop() }
            runCatching { mp.release() }
        }
        runCatching { file?.delete() }
    }

    fun releaseAll() = synchronized(lock) {
        cancelRecordingLocked()
        stopPlaybackLocked()
    }
}
