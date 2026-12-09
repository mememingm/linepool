package net.ownline.ownline_app.phone

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ImageFormat
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RectF
import android.graphics.SurfaceTexture
import android.graphics.drawable.GradientDrawable
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.media.ImageReader
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.util.Size
import android.util.TypedValue
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.Surface
import android.view.TextureView
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.MultiFormatReader
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.GlobalHistogramBinarizer
import com.google.zxing.common.HybridBinarizer
import java.util.EnumMap
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs

/**
 * Lightweight, Play-Services-free native QR scanner for NoonPing SIP provisioning.
 * Uses Android Camera2 + pure-Java ZXing (~150 KB after R8) and supports both live camera
 * scanning (with torch toggle) and picking QR screenshots directly from the photo gallery.
 */
class QrScannerActivity : Activity() {
    companion object {
        const val EXTRA_QR_TEXT = "qr_text"
        const val EXTRA_ZH = "zh"
        private const val REQ_CAMERA = 5101
        private const val REQ_GALLERY = 5102
    }

    private var zh = true
    private lateinit var textureView: TextureView
    private lateinit var torchBtn: TextView
    private lateinit var permOverlay: LinearLayout

    private var cameraId: String? = null
    private var hasFlash = false
    private var torchOn = false
    private var previewSize = Size(1280, 720)
    private var cameraDevice: CameraDevice? = null
    private var captureSession: CameraCaptureSession? = null
    private var previewBuilder: CaptureRequest.Builder? = null
    private var imageReader: ImageReader? = null
    private var bgThread: HandlerThread? = null
    private var bgHandler: Handler? = null

    private val delivered = AtomicBoolean(false)
    private val decoding = AtomicBoolean(false)
    private var frameCounter = 0

    private val reader = MultiFormatReader().apply {
        val hints = EnumMap<DecodeHintType, Any>(DecodeHintType::class.java)
        hints[DecodeHintType.POSSIBLE_FORMATS] = listOf(BarcodeFormat.QR_CODE)
        hints[DecodeHintType.TRY_HARDER] = true
        setHints(hints)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        zh = intent?.getBooleanExtra(EXTRA_ZH, true) != false
        buildUi()
    }

    private fun dp(v: Float): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, resources.displayMetrics).toInt()

    private fun pillBg(fill: Int, radiusDp: Float = 24f, strokeColor: Int? = null): GradientDrawable =
        GradientDrawable().apply {
            setColor(fill)
            cornerRadius = dp(radiusDp).toFloat()
            if (strokeColor != null) setStroke(dp(1f), strokeColor)
        }

    private fun buildUi() {
        val root = FrameLayout(this).apply { setBackgroundColor(Color.BLACK) }

        textureView = TextureView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            )
            surfaceTextureListener = object : TextureView.SurfaceTextureListener {
                override fun onSurfaceTextureAvailable(st: SurfaceTexture, w: Int, h: Int) {
                    if (hasCameraPermission()) openCamera() else showPermissionPrompt()
                }
                override fun onSurfaceTextureSizeChanged(st: SurfaceTexture, w: Int, h: Int) {
                    applyPreviewTransform(w, h)
                }
                override fun onSurfaceTextureDestroyed(st: SurfaceTexture): Boolean = true
                override fun onSurfaceTextureUpdated(st: SurfaceTexture) {}
            }
        }
        root.addView(textureView)

        // Viewfinder overlay scrim + bright corner brackets
        root.addView(ScannerOverlayView(this), FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT,
        ))

        // Top bar (Close + Title + Torch)
        val topBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(16f), dp(42f), dp(16f), dp(12f))
        }
        val closeBtn = TextView(this).apply {
            text = "✕"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
            gravity = Gravity.CENTER
            background = pillBg(Color.argb(120, 0, 0, 0), 22f, Color.argb(60, 255, 255, 255))
            setOnClickListener { finish() }
        }
        topBar.addView(closeBtn, LinearLayout.LayoutParams(dp(42f), dp(42f)))

        val title = TextView(this).apply {
            text = if (zh) "扫码导入 SIP 线路" else "Scan SIP QR Code"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
            gravity = Gravity.CENTER
        }
        topBar.addView(title, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))

        torchBtn = TextView(this).apply {
            text = if (zh) "照明" else "Flash"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            gravity = Gravity.CENTER
            setPadding(dp(12f), 0, dp(12f), 0)
            background = pillBg(Color.argb(120, 0, 0, 0), 22f, Color.argb(60, 255, 255, 255))
            visibility = View.INVISIBLE
            setOnClickListener { toggleTorch() }
        }
        topBar.addView(torchBtn, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, dp(40f)))
        root.addView(topBar, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.TOP,
        ))

        // Bottom hint + Gallery button
        val bottomBox = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(dp(24f), dp(16f), dp(24f), dp(46f))
        }
        val hint = TextView(this).apply {
            text = if (zh) "支持 Linphone / PinClode 配网二维码或 NoonPing JSON 码"
            else "Supports Linphone / PinClode provisioning QR or NoonPing JSON QR"
            setTextColor(Color.argb(220, 255, 255, 255))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            gravity = Gravity.CENTER
        }
        bottomBox.addView(hint)

        val galleryBtn = TextView(this).apply {
            text = if (zh) "从相册选择二维码图片" else "Pick QR Image from Gallery"
            setTextColor(Color.BLACK)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            gravity = Gravity.CENTER
            setPadding(dp(22f), dp(12f), dp(22f), dp(12f))
            background = pillBg(Color.WHITE, 24f)
            setOnClickListener { openGallery() }
        }
        val galleryLp = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = dp(18f) }
        bottomBox.addView(galleryBtn, galleryLp)
        root.addView(bottomBox, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.BOTTOM,
        ))

        // Permission fallback overlay (still keeps Gallery button usable!)
        permOverlay = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(32f), dp(32f), dp(32f), dp(32f))
            setBackgroundColor(Color.argb(210, 10, 12, 18))
            visibility = View.GONE
            val msg = TextView(this@QrScannerActivity).apply {
                text = if (zh) "需要相机权限来扫描二维码，也可以直接点下方「从相册选择二维码图片」"
                else "Camera permission is needed to scan QR codes, or pick a QR image from your gallery below."
                setTextColor(Color.WHITE)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
                gravity = Gravity.CENTER
            }
            addView(msg)
            val askBtn = TextView(this@QrScannerActivity).apply {
                text = if (zh) "授予相机权限" else "Grant Camera Permission"
                setTextColor(Color.BLACK)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
                gravity = Gravity.CENTER
                setPadding(dp(20f), dp(11f), dp(20f), dp(11f))
                background = pillBg(Color.WHITE, 22f)
                setOnClickListener { requestPermissions(arrayOf(Manifest.permission.CAMERA), REQ_CAMERA) }
            }
            addView(askBtn, LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply { topMargin = dp(18f) })
        }
        root.addView(permOverlay, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.CENTER,
        ))

        setContentView(root)
    }

    private fun hasCameraPermission(): Boolean =
        checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED

    private fun showPermissionPrompt() {
        permOverlay.visibility = View.VISIBLE
    }

    override fun onResume() {
        super.onResume()
        if (delivered.get() || isFinishing) return
        startBgThread()
        if (!hasCameraPermission()) {
            requestPermissions(arrayOf(Manifest.permission.CAMERA), REQ_CAMERA)
        } else {
            permOverlay.visibility = View.GONE
            if (textureView.isAvailable) openCamera()
        }
    }

    override fun onPause() {
        closeCamera()
        stopBgThread()
        super.onPause()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != REQ_CAMERA) return
        if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
            permOverlay.visibility = View.GONE
            if (textureView.isAvailable) openCamera()
        } else {
            showPermissionPrompt()
        }
    }

    private fun startBgThread() {
        if (bgThread != null) return
        bgThread = HandlerThread("NoonPingQrScanner").also {
            it.start()
            bgHandler = Handler(it.looper)
        }
    }

    private fun stopBgThread() {
        bgThread?.quitSafely()
        runCatching { bgThread?.join(500) }
        bgThread = null
        bgHandler = null
    }

    @SuppressLint("MissingPermission")
    private fun openCamera() {
        if (cameraDevice != null || !hasCameraPermission()) return
        val manager = getSystemService(Context.CAMERA_SERVICE) as CameraManager
        try {
            var chosenId: String? = null
            var chosenChars: CameraCharacteristics? = null
            for (id in manager.cameraIdList) {
                val chars = manager.getCameraCharacteristics(id)
                val facing = chars.get(CameraCharacteristics.LENS_FACING)
                if (facing == CameraCharacteristics.LENS_FACING_BACK) {
                    chosenId = id
                    chosenChars = chars
                    break
                }
            }
            if (chosenId == null && manager.cameraIdList.isNotEmpty()) {
                chosenId = manager.cameraIdList[0]
                chosenChars = manager.getCameraCharacteristics(chosenId)
            }
            if (chosenId == null || chosenChars == null) {
                showPermissionPrompt()
                return
            }
            cameraId = chosenId
            hasFlash = chosenChars.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
            runOnUiThread { torchBtn.visibility = if (hasFlash) View.VISIBLE else View.INVISIBLE }

            val map = chosenChars.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)
            val sizes = map?.getOutputSizes(SurfaceTexture::class.java)?.toList().orEmpty()
            previewSize = chooseOptimalSize(sizes, 1280, 720)
            runOnUiThread { applyPreviewTransform(textureView.width, textureView.height) }

            val yuvSizes = map?.getOutputSizes(ImageFormat.YUV_420_888)?.toList().orEmpty()
            val scanSize = chooseOptimalSize(yuvSizes, 960, 540)

            imageReader?.close()
            imageReader = ImageReader.newInstance(scanSize.width, scanSize.height, ImageFormat.YUV_420_888, 2).apply {
                setOnImageAvailableListener({ ir -> processFrame(ir) }, bgHandler)
            }

            manager.openCamera(chosenId, object : CameraDevice.StateCallback() {
                override fun onOpened(camera: CameraDevice) {
                    cameraDevice = camera
                    startPreviewSession(camera)
                }
                override fun onDisconnected(camera: CameraDevice) {
                    camera.close()
                    if (cameraDevice === camera) cameraDevice = null
                }
                override fun onError(camera: CameraDevice, error: Int) {
                    camera.close()
                    if (cameraDevice === camera) cameraDevice = null
                }
            }, bgHandler)
        } catch (_: Exception) {
            showPermissionPrompt()
        }
    }

    private fun chooseOptimalSize(sizes: List<Size>, targetW: Int, targetH: Int): Size {
        if (sizes.isEmpty()) return Size(targetW, targetH)
        return sizes
            .filter { it.width in 640..1920 && it.height in 480..1200 }
            .minByOrNull { abs(it.width - targetW) + abs(it.height - targetH) }
            ?: sizes.minByOrNull { abs(it.width - targetW) + abs(it.height - targetH) }
            ?: Size(targetW, targetH)
    }

    private fun applyPreviewTransform(viewW: Int, viewH: Int) {
        if (viewW <= 0 || viewH <= 0) return
        // Back camera sensor is landscape (previewSize.width > height); portrait view swaps them.
        val bufferW = previewSize.height.toFloat()
        val bufferH = previewSize.width.toFloat()
        val scale = maxOf(viewW / bufferW, viewH / bufferH)
        val scaledW = bufferW * scale
        val scaledH = bufferH * scale
        val matrix = Matrix()
        matrix.setScale(scaledW / viewW, scaledH / viewH, viewW / 2f, viewH / 2f)
        textureView.setTransform(matrix)
    }

    @Suppress("DEPRECATION")
    private fun startPreviewSession(camera: CameraDevice) {
        val st = textureView.surfaceTexture ?: return
        val readerSurface = imageReader?.surface ?: return
        st.setDefaultBufferSize(previewSize.width, previewSize.height)
        val previewSurface = Surface(st)
        try {
            val builder = camera.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW).apply {
                addTarget(previewSurface)
                addTarget(readerSurface)
                set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE)
                set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON)
                if (torchOn && hasFlash) set(CaptureRequest.FLASH_MODE, CaptureRequest.FLASH_MODE_TORCH)
            }
            previewBuilder = builder
            camera.createCaptureSession(
                listOf(previewSurface, readerSurface),
                object : CameraCaptureSession.StateCallback() {
                    override fun onConfigured(session: CameraCaptureSession) {
                        if (cameraDevice == null) return
                        captureSession = session
                        runCatching { session.setRepeatingRequest(builder.build(), null, bgHandler) }
                    }
                    override fun onConfigureFailed(session: CameraCaptureSession) {}
                },
                bgHandler,
            )
        } catch (_: Exception) {}
    }

    private fun toggleTorch() {
        val session = captureSession ?: return
        val builder = previewBuilder ?: return
        if (!hasFlash) return
        torchOn = !torchOn
        builder.set(
            CaptureRequest.FLASH_MODE,
            if (torchOn) CaptureRequest.FLASH_MODE_TORCH else CaptureRequest.FLASH_MODE_OFF,
        )
        runCatching { session.setRepeatingRequest(builder.build(), null, bgHandler) }
        torchBtn.text = if (torchOn) (if (zh) "关灯" else "On") else (if (zh) "照明" else "Flash")
        torchBtn.background = pillBg(
            if (torchOn) Color.WHITE else Color.argb(120, 0, 0, 0),
            22f,
            Color.argb(80, 255, 255, 255),
        )
        torchBtn.setTextColor(if (torchOn) Color.BLACK else Color.WHITE)
    }

    private fun processFrame(ir: ImageReader) {
        val image = try { ir.acquireLatestImage() } catch (_: Exception) { null } ?: return
        try {
            if (delivered.get() || !decoding.compareAndSet(false, true)) return
            try {
                val width = image.width
                val height = image.height
                val yPlane = image.planes[0]
                val rowStride = yPlane.rowStride
                val buffer = yPlane.buffer
                val yBytes = ByteArray(width * height)
                if (rowStride == width) {
                    buffer.get(yBytes)
                } else {
                    val rowBuf = ByteArray(rowStride)
                    for (row in 0 until height) {
                        val remaining = buffer.remaining()
                        val toRead = minOf(rowStride, remaining)
                        if (toRead <= 0) break
                        buffer.get(rowBuf, 0, toRead)
                        System.arraycopy(rowBuf, 0, yBytes, row * width, minOf(width, toRead))
                    }
                }
                val source = PlanarYUVLuminanceSource(yBytes, width, height, 0, 0, width, height, false)
                frameCounter++
                val text = tryDecode(source, tryInverted = (frameCounter % 2 == 0))
                if (!text.isNullOrBlank()) deliverResult(text)
            } finally {
                decoding.set(false)
            }
        } catch (_: Exception) {
        } finally {
            image.close()
        }
    }

    private fun tryDecode(source: com.google.zxing.LuminanceSource, tryInverted: Boolean): String? {
        val candidates = buildList {
            add(BinaryBitmap(HybridBinarizer(source)))
            if (tryInverted) add(BinaryBitmap(HybridBinarizer(source.invert())))
        }
        for (bmp in candidates) {
            try {
                val res = reader.decodeWithState(bmp)
                if (!res.text.isNullOrBlank()) return res.text.trim()
            } catch (_: Exception) {
            } finally {
                reader.reset()
            }
        }
        return null
    }

    private fun openGallery() {
        try {
            val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                type = "image/*"
                addCategory(Intent.CATEGORY_OPENABLE)
            }
            @Suppress("DEPRECATION")
            startActivityForResult(Intent.createChooser(intent, null), REQ_GALLERY)
        } catch (_: Exception) {}
    }

    @Suppress("DEPRECATION")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQ_GALLERY || resultCode != RESULT_OK) return
        val uri = data?.data ?: return
        val text = decodeQrFromUri(uri)
        if (!text.isNullOrBlank()) {
            deliverResult(text)
        } else {
            Toast.makeText(
                this,
                if (zh) "未在图片中识别到二维码，请换一张清晰截图" else "No QR code found in that image",
                Toast.LENGTH_SHORT,
            ).show()
        }
    }

    private fun decodeQrFromUri(uri: Uri): String? {
        return try {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
            val maxSide = maxOf(bounds.outWidth, bounds.outHeight)
            var sample = 1
            while (maxSide / sample > 1600) sample *= 2
            val opts = BitmapFactory.Options().apply { inSampleSize = sample }
            val bmp = contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opts) }
                ?: return null
            try {
                val w = bmp.width
                val h = bmp.height
                val pixels = IntArray(w * h)
                bmp.getPixels(pixels, 0, w, 0, 0, w, h)
                val source = RGBLuminanceSource(w, h, pixels)
                val attempts = listOf(
                    BinaryBitmap(HybridBinarizer(source)),
                    BinaryBitmap(GlobalHistogramBinarizer(source)),
                    BinaryBitmap(HybridBinarizer(source.invert())),
                )
                for (cand in attempts) {
                    try {
                        val res = reader.decodeWithState(cand)
                        if (!res.text.isNullOrBlank()) return res.text.trim()
                    } catch (_: Exception) {
                    } finally {
                        reader.reset()
                    }
                }
                null
            } finally {
                bmp.recycle()
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun deliverResult(text: String) {
        if (!delivered.compareAndSet(false, true)) return
        runOnUiThread {
            textureView.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
            setResult(RESULT_OK, Intent().putExtra(EXTRA_QR_TEXT, text))
            finish()
        }
    }

    private fun closeCamera() {
        runCatching { captureSession?.close() }
        captureSession = null
        previewBuilder = null
        runCatching { cameraDevice?.close() }
        cameraDevice = null
        runCatching { imageReader?.close() }
        imageReader = null
    }
}

private class ScannerOverlayView(context: Context) : View(context) {
    private val scrimPaint = Paint().apply { color = Color.argb(145, 0, 0, 0) }
    private val clearPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        xfermode = PorterDuffXfermode(PorterDuff.Mode.CLEAR)
    }
    private val framePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.argb(95, 255, 255, 255)
        style = Paint.Style.STROKE
        strokeWidth = 2f
    }
    private val cornerPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        style = Paint.Style.STROKE
        strokeWidth = 8f
        strokeCap = Paint.Cap.ROUND
    }

    init {
        setLayerType(LAYER_TYPE_SOFTWARE, null)
    }

    override fun onDraw(canvas: Canvas) {
        val w = width.toFloat()
        val h = height.toFloat()
        val box = minOf(w, h) * 0.66f
        val left = (w - box) / 2f
        val top = (h - box) / 2f - h * 0.04f
        val rect = RectF(left, top, left + box, top + box)
        val r = 28f

        canvas.drawRect(0f, 0f, w, h, scrimPaint)
        canvas.drawRoundRect(rect, r, r, clearPaint)
        canvas.drawRoundRect(rect, r, r, framePaint)

        val len = 44f
        val p = Path()
        // Top-left
        p.moveTo(left, top + len); p.lineTo(left, top + r); p.quadTo(left, top, left + r, top); p.lineTo(left + len, top)
        // Top-right
        p.moveTo(rect.right - len, top); p.lineTo(rect.right - r, top); p.quadTo(rect.right, top, rect.right, top + r); p.lineTo(rect.right, top + len)
        // Bottom-left
        p.moveTo(left, rect.bottom - len); p.lineTo(left, rect.bottom - r); p.quadTo(left, rect.bottom, left + r, rect.bottom); p.lineTo(left + len, rect.bottom)
        // Bottom-right
        p.moveTo(rect.right - len, rect.bottom); p.lineTo(rect.right - r, rect.bottom); p.quadTo(rect.right, rect.bottom, rect.right, rect.bottom - r); p.lineTo(rect.right, rect.bottom - len)
        canvas.drawPath(p, cornerPaint)
    }
}
