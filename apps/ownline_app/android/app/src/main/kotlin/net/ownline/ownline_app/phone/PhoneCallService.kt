package net.ownline.ownline_app.phone

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Person
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import net.ownline.ownline_app.phone.audio.AudioRouteHelper
import net.ownline.ownline_app.phone.audio.DialpadFeedbackHelper
import net.ownline.ownline_app.phone.audio.IncomingRingController
import net.ownline.ownline_app.MainActivity
import net.ownline.ownline_app.R

/**
 * Owns the process-wide SIP core and keeps it alive after the Flutter activity
 * is closed. The same service renders the ready, incoming and active call
 * notifications and answers/hangs up directly from notification actions.
 */
class PhoneCallService : Service() {
    companion object {
        private const val TAG = "PhoneCallService"
        const val CHANNEL_INCOMING = "incoming_calls_v3"
        private const val LEGACY_CHANNEL_INCOMING = "incoming_calls"
        private const val LEGACY_CHANNEL_INCOMING_V2 = "incoming_calls_v2"
        private const val CHANNEL_ACTIVE = "ongoing_calls"
        private const val CHANNEL_READY = "sip_ready"
        private const val NOTIFICATION_READY = 1000
        private const val NOTIFICATION_INCOMING = 1001
        private const val NOTIFICATION_ACTIVE = 1002
        private const val KEEP_ALIVE_INTERVAL_MS = 45_000L
        const val EXTRA_FROM_INCOMING_CALL = "from_incoming_call"
        private const val ACTION_START_CORE = "net.ownline.ownline_app.phone.START_CORE"
        private const val ACTION_READY = "net.ownline.ownline_app.phone.READY"
        private const val ACTION_INCOMING = "net.ownline.ownline_app.phone.INCOMING"
        private const val ACTION_ACTIVE = "net.ownline.ownline_app.phone.ACTIVE"
        private const val ACTION_ANSWER = "net.ownline.ownline_app.phone.ANSWER"
        private const val ACTION_HANGUP = "net.ownline.ownline_app.phone.HANGUP"
        private const val EXTRA_CALL_ID = "call_id"
        private const val EXTRA_PEER = "peer"
        private const val EXTRA_OWN_NUMBER = "own_number"
        private const val EXTRA_TRANSFER_SOURCE = "transfer_source"
        private const val EXTRA_TRANSFER_REASON = "transfer_reason"
        private const val EXTRA_PHASE = "phase"
        @Volatile
        private var lastConnectedCallId: String? = null
        @Volatile
        private var hadLiveCallForHaptic: Boolean = false

        fun startCore(context: Context) {
            start(
                context,
                Intent(context, PhoneCallService::class.java).setAction(ACTION_START_CORE),
            )
        }

        fun incoming(
            context: Context,
            callId: String,
            peer: String,
            ownNumber: String = "",
            transferSource: String = "",
            transferReason: String = "",
        ) {
            start(
                context,
                Intent(context, PhoneCallService::class.java)
                    .setAction(ACTION_INCOMING)
                    .putExtra(EXTRA_CALL_ID, callId)
                    .putExtra(EXTRA_PEER, peer)
                    .putExtra(EXTRA_OWN_NUMBER, ownNumber)
                    .putExtra(EXTRA_TRANSFER_SOURCE, transferSource)
                    .putExtra(EXTRA_TRANSFER_REASON, transferReason),
            )
        }

        fun active(context: Context, callId: String, peer: String, ownNumber: String = "", phase: String = "active") {
            start(
                context,
                Intent(context, PhoneCallService::class.java)
                    .setAction(ACTION_ACTIVE)
                    .putExtra(EXTRA_CALL_ID, callId)
                    .putExtra(EXTRA_PEER, peer)
                    .putExtra(EXTRA_OWN_NUMBER, ownNumber)
                    .putExtra(EXTRA_PHASE, phase),
            )
        }

        fun ready(context: Context) {
            start(
                context,
                Intent(context, PhoneCallService::class.java).setAction(ACTION_READY),
            )
        }

        fun openIncoming(context: Context, callId: String) {
            if (PhoneRuntime.core?.isIncoming(callId) != true) return
            runCatching {
                context.startActivity(Intent(context, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                    .putExtra(EXTRA_FROM_INCOMING_CALL, true))
            }
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, PhoneCallService::class.java))
        }

        fun onCoreEvent(event: Map<String, Any?>) {
            val context = PhoneRuntime.context ?: return
            when (event["type"]) {
                "registration" -> {
                    if (event["state"] == "registered") ready(context)
                }
                "call" -> {
                    val call = event["call"] as? Map<*, *>
                    if (call == null) {
                        IncomingRingController.stopRinging(context)
                        if (hadLiveCallForHaptic) {
                            hadLiveCallForHaptic = false
                            lastConnectedCallId = null
                            DialpadFeedbackHelper.performHaptic(context, "call_ended")
                        }
                        PhoneRuntime.telecomConnection?.markEnded()
                        PhoneRuntime.telecomConnection = null
                        PhoneRuntime.telecomCallId = null
                        PhoneRuntime.core?.resetCallAudioState()
                        if (PhoneAccountStore.loadAll(context).any { it.enabled && it.hasCredential && it.leaseActive }) {
                            ready(context)
                        }
                    } else {
                        val callId = call["id"]?.toString() ?: return
                        val peer = call["peer"]?.toString().orEmpty()
                        val ownNumber = call["own_number"]?.toString().orEmpty()
                        val transferSource = call["transfer_source"]?.toString().orEmpty()
                        val transferReason = call["transfer_reason"]?.toString().orEmpty()
                        when (val phase = call["phase"]?.toString()) {
                            "incoming" -> {
                                // An incoming call has taken the native slot before Telecom delivered the outgoing request.
                                PhoneRuntime.pendingDial = null
                                hadLiveCallForHaptic = true
                                IncomingRingController.startRinging(context, callId)
                                if (PhoneRuntime.telecomCallId != callId) {
                                    PhoneRuntime.telecomCallId = callId
                                    SimHubConnectionService.reportIncoming(context, callId, peer)
                                }
                                incoming(context, callId, peer, ownNumber, transferSource, transferReason)
                            }
                            "dialing", "ringing" -> {
                                hadLiveCallForHaptic = true
                                active(context, callId, peer, ownNumber, phase)
                            }
                            "active" -> {
                                hadLiveCallForHaptic = true
                                IncomingRingController.stopRinging(context)
                                if (lastConnectedCallId != callId) {
                                    lastConnectedCallId = callId
                                    DialpadFeedbackHelper.performHaptic(context, "call_connected")
                                }
                                PhoneRuntime.telecomConnection?.markActive()
                                active(context, callId, peer, ownNumber, "active")
                            }
                        }
                    }
                }
            }
        }

        fun isHardwareSpeakerActive(context: Context): Boolean =
            AudioRouteHelper.currentRoute(context) == AudioRouteHelper.ROUTE_SPEAKER

        fun setSpeaker(context: Context, on: Boolean) {
            AudioRouteHelper.applyRoute(
                context,
                if (on) AudioRouteHelper.ROUTE_SPEAKER else AudioRouteHelper.ROUTE_EARPIECE,
            )
        }

        private fun start(context: Context, intent: Intent) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            } catch (error: Exception) {
                Log.e(TAG, "could not start call service", error)
            }
        }
    }

    private lateinit var manager: NotificationManager
    private var audioManager: AudioManager? = null
    private var focusRequest: AudioFocusRequest? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var ringWakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var connectivityManager: ConnectivityManager? = null
    private var lastNetworkHandle: Long? = null
    private var audioDeviceCallback: AudioDeviceCallback? = null
    private var commDeviceListener: Any? = null
    private var screenReceiverRegistered = false
    private val mainHandler = Handler(Looper.getMainLooper())

    private val keepAliveRunnable = object : Runnable {
        override fun run() {
            var accounts = PhoneAccountStore.loadAll(applicationContext)
            if (accounts.any { !it.leaseActive }) {
                accounts = PhoneAccountStore.retainLeases(
                    applicationContext,
                    accounts.filter { it.leaseActive }.associate { it.accountKey to it.leaseExpiresMs },
                )
                PhoneRuntime.core?.syncAccounts(accounts, registerNow = true)
            }
            if (accounts.any { it.enabled && it.hasCredential && it.leaseActive }) {
                PhoneRuntime.core?.ensureRegistered(fromTimer = true, respectScheduledRetry = true)
            } else {
                stopSelf()
                return
            }
            mainHandler.postDelayed(this, KEEP_ALIVE_INTERVAL_MS)
        }
    }

    private val screenOnReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == Intent.ACTION_SCREEN_ON && hasEnabledAccounts()) {
                Log.i(TAG, "screen on, ensuring SIP registration")
                PhoneRuntime.core?.ensureRegistered(fromTimer = true, respectScheduledRetry = true)
            }
        }
    }

    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            val handle = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                network.networkHandle
            } else {
                0L
            }
            val switched = lastNetworkHandle != null && lastNetworkHandle != handle
            lastNetworkHandle = handle
            if (switched) {
                Log.i(TAG, "network switched, refreshing SIP transport & registration")
                PhoneRuntime.core?.onNetworkChanged()
            } else {
                Log.i(TAG, "network available, ensuring SIP registration")
                PhoneRuntime.core?.ensureRegistered()
            }
        }
    }

    private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
        Log.i(TAG, "audio focus changed: $change")
    }

    override fun onCreate() {
        super.onCreate()
        PhoneRuntime.context = applicationContext
        manager = getSystemService(NotificationManager::class.java)
        SimHubConnectionService.ensureRegistered(applicationContext)
        createChannels()
        connectivityManager = getSystemService(ConnectivityManager::class.java)
        runCatching {
            connectivityManager?.registerDefaultNetworkCallback(networkCallback)
        }.onFailure { err ->
            Log.w(TAG, "registerDefaultNetworkCallback failed: ${err.message}")
        }
        runCatching {
            val filter = IntentFilter(Intent.ACTION_SCREEN_ON)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                registerReceiver(screenOnReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
            } else {
                @Suppress("DEPRECATION")
                registerReceiver(screenOnReceiver, filter)
            }
            screenReceiverRegistered = true
        }.onFailure { err ->
            Log.w(TAG, "registerReceiver ACTION_SCREEN_ON failed: ${err.message}")
        }
        mainHandler.postDelayed(keepAliveRunnable, KEEP_ALIVE_INTERVAL_MS)
    }

    private fun hasEnabledAccounts(): Boolean =
        PhoneAccountStore.loadAll(applicationContext).any { it.enabled && it.hasCredential && it.leaseActive }

    private fun ensureCoreBootstrapped() {
        val existingCore = PhoneRuntime.core
        if (existingCore != null) {
            existingCore.ensureRegistered(fromTimer = true, respectScheduledRetry = true)
        } else {
            val stored = PhoneAccountStore.loadAll(applicationContext)
            if (stored.any { it.enabled && it.hasCredential && it.leaseActive }) {
                try {
                    PhoneRuntime.createCore().syncAccounts(stored, registerNow = true)
                } catch (_: LinkageError) {
                    stopSelf()
                }
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        PhoneRuntime.context = applicationContext
        when (intent?.action) {
            null, ACTION_START_CORE -> {
                val hasEnabled = hasEnabledAccounts()
                if (!hasEnabled) {
                    // Must enter foreground before stopSelf() on Android 8+ whenever launched via startForegroundService().
                    showReady()
                    stopSelf()
                    return START_NOT_STICKY
                }
                showCurrentNotification()
                ensureCoreBootstrapped()
                return START_STICKY
            }
            ACTION_READY -> {
                IncomingRingController.stopRinging(applicationContext)
                stopRingWakeLock()
                showCurrentNotification()
                return if (hasEnabledAccounts()) START_STICKY else START_NOT_STICKY
            }
            ACTION_INCOMING -> {
                val callId = intent.getStringExtra(EXTRA_CALL_ID)
                if (callId == null || PhoneRuntime.core?.isIncoming(callId) != true) {
                    showCurrentNotification()
                    return START_STICKY
                }
                val peer = intent.getStringExtra(EXTRA_PEER).orEmpty()
                val ownNumber = intent.getStringExtra(EXTRA_OWN_NUMBER).orEmpty()
                val transferSource = intent.getStringExtra(EXTRA_TRANSFER_SOURCE).orEmpty()
                val transferReason = intent.getStringExtra(EXTRA_TRANSFER_REASON).orEmpty()
                IncomingRingController.startRinging(applicationContext, callId)
                acquireRingWakeLock()
                manager.cancel(NOTIFICATION_READY)
                manager.cancel(NOTIFICATION_ACTIVE)
                showForeground(
                    NOTIFICATION_INCOMING,
                    incomingNotification(callId, peer, ownNumber, transferSource, transferReason),
                )
                return START_STICKY
            }
            ACTION_ACTIVE -> {
                val callId = intent.getStringExtra(EXTRA_CALL_ID)
                if (callId == null || PhoneRuntime.core?.hasCall(callId) != true) {
                    showCurrentNotification()
                    return START_STICKY
                }
                val peer = intent.getStringExtra(EXTRA_PEER).orEmpty()
                val ownNumber = intent.getStringExtra(EXTRA_OWN_NUMBER).orEmpty()
                val phase = intent.getStringExtra(EXTRA_PHASE).orEmpty().ifBlank { "active" }
                IncomingRingController.stopRinging(applicationContext)
                stopRingWakeLock()
                startCallAudio()
                manager.cancel(NOTIFICATION_READY)
                manager.cancel(NOTIFICATION_INCOMING)
                showForeground(NOTIFICATION_ACTIVE, activeNotification(callId, peer, ownNumber, phase))
                return START_STICKY
            }
            ACTION_ANSWER -> {
                val callId = intent.getStringExtra(EXTRA_CALL_ID) ?: return START_STICKY
                if (checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) !=
                    android.content.pm.PackageManager.PERMISSION_GRANTED
                ) {
                    openIncoming(applicationContext, callId)
                } else if (PhoneRuntime.core?.answer(callId) == true) {
                    IncomingRingController.stopRinging(applicationContext)
                    stopRingWakeLock()
                }
                return START_STICKY
            }
            ACTION_HANGUP -> {
                val callId = intent.getStringExtra(EXTRA_CALL_ID) ?: return START_STICKY
                PhoneRuntime.core?.hangup(callId)
                return if (hasEnabledAccounts()) START_STICKY else START_NOT_STICKY
            }
            else -> {
                showReady()
                stopSelf()
                return START_NOT_STICKY
            }
        }
    }

    override fun onDestroy() {
        mainHandler.removeCallbacks(keepAliveRunnable)
        if (screenReceiverRegistered) {
            runCatching { unregisterReceiver(screenOnReceiver) }
            screenReceiverRegistered = false
        }
        runCatching {
            connectivityManager?.unregisterNetworkCallback(networkCallback)
        }
        connectivityManager = null
        IncomingRingController.stopAll(applicationContext)
        DialpadFeedbackHelper.release()
        stopRingWakeLock()
        stopCallAudio()
        val core = PhoneRuntime.core
        PhoneRuntime.core = null
        core?.dispose()
        PhoneRuntime.telecomConnection?.markEnded()
        PhoneRuntime.telecomConnection = null
        PhoneRuntime.telecomCallId = null
        val ended = PhoneRuntime.lastCall?.get("call") as? Map<*, *>
        if (ended != null) PhoneRuntime.emitAuxEvent(mapOf("type" to "call", "call" to null,
            "ended_call_id" to ended["id"], "request_id" to ended["request_id"]))
        PhoneRuntime.lastCall = null
        PhoneRuntime.lastAccounts = null
        PhoneRuntime.activeActivity?.get()?.syncLockScreenMode()
        manager.cancel(NOTIFICATION_READY)
        manager.cancel(NOTIFICATION_INCOMING)
        manager.cancel(NOTIFICATION_ACTIVE)
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun showCurrentNotification() {
        val call = PhoneRuntime.lastCall?.get("call") as? Map<*, *>
        if (call == null) {
            IncomingRingController.stopRinging(applicationContext)
            showReady()
            return
        }
        val callId = call["id"]?.toString()
        val peer = call["peer"]?.toString().orEmpty()
        val ownNumber = call["own_number"]?.toString().orEmpty()
        val transferSource = call["transfer_source"]?.toString().orEmpty()
        val transferReason = call["transfer_reason"]?.toString().orEmpty()
        when (call["phase"]?.toString()) {
            "incoming" -> if (callId != null) {
                manager.cancel(NOTIFICATION_READY)
                manager.cancel(NOTIFICATION_ACTIVE)
                showForeground(
                    NOTIFICATION_INCOMING,
                    incomingNotification(callId, peer, ownNumber, transferSource, transferReason),
                )
            } else {
                IncomingRingController.stopRinging(applicationContext)
                showReady()
            }
            "dialing", "ringing", "active" -> if (callId != null) {
                IncomingRingController.stopRinging(applicationContext)
                manager.cancel(NOTIFICATION_READY)
                manager.cancel(NOTIFICATION_INCOMING)
                val phase = call["phase"]?.toString().orEmpty().ifBlank { "active" }
                showForeground(NOTIFICATION_ACTIVE, activeNotification(callId, peer, ownNumber, phase))
            } else {
                IncomingRingController.stopRinging(applicationContext)
                showReady()
            }
            else -> {
                IncomingRingController.stopRinging(applicationContext)
                showReady()
            }
        }
    }

    private fun showReady() {
        stopCallAudio()
        manager.cancel(NOTIFICATION_INCOMING)
        manager.cancel(NOTIFICATION_ACTIVE)
        showForeground(NOTIFICATION_READY, readyNotification())
    }

    private fun startCallAudio() {
        if (audioManager != null) return
        val audio = getSystemService(AudioManager::class.java)
        audioManager = audio
        audio.mode = AudioManager.MODE_IN_COMMUNICATION
        val core = PhoneRuntime.core
        val desiredRoute = core?.pendingUserAudioRoute()
            ?: core?.currentAudioRoute()?.takeIf { it != AudioRouteHelper.ROUTE_EARPIECE }
            ?: PhoneRuntime.telecomConnection?.currentSystemRoute()?.takeIf { it != AudioRouteHelper.ROUTE_EARPIECE }
            ?: AudioRouteHelper.preferredInitialRoute(applicationContext)
        if (desiredRoute != AudioRouteHelper.ROUTE_EARPIECE) {
            AudioRouteHelper.applyRoute(applicationContext, desiredRoute)
            PhoneRuntime.telecomConnection?.setCallAudioRoute(desiredRoute)
        }
        core?.emitAudioRoutes(AudioRouteHelper.listAvailableRoutes(applicationContext))
        core?.syncHardwareAudioRoute(AudioRouteHelper.currentRoute(applicationContext))
        registerAudioCallbacks(audio)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build(),
                )
                .setOnAudioFocusChangeListener(focusListener)
                .build()
            focusRequest = request
            audio.requestAudioFocus(request)
        } else {
            @Suppress("DEPRECATION")
            audio.requestAudioFocus(
                focusListener,
                AudioManager.STREAM_VOICE_CALL,
                AudioManager.AUDIOFOCUS_GAIN_TRANSIENT,
            )
        }
        val power = getSystemService(PowerManager::class.java)
        wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "NoonPing:call").apply {
            setReferenceCounted(false)
            acquire(10 * 60 * 1000L)
        }
        val wifi = applicationContext.getSystemService(WifiManager::class.java)
        wifiLock = wifi.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "NoonPing:call").apply {
            setReferenceCounted(false)
            acquire()
        }
    }

    private fun stopCallAudio() {
        wakeLock?.let { if (it.isHeld) it.release() }
        wakeLock = null
        wifiLock?.let { if (it.isHeld) it.release() }
        wifiLock = null
        val activeAudio = audioManager
        if (activeAudio != null) {
            unregisterAudioCallbacks(activeAudio)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                focusRequest?.let { activeAudio.abandonAudioFocusRequest(it) }
            } else {
                @Suppress("DEPRECATION")
                activeAudio.abandonAudioFocus(focusListener)
            }
        }
        // Always clear speaker/BT route & restore MODE_NORMAL even if speaker was toggled before startCallAudio().
        runCatching { AudioRouteHelper.clearRoute(applicationContext) }
        runCatching {
            val sysAudio = activeAudio ?: applicationContext.getSystemService(AudioManager::class.java)
            if (sysAudio != null && sysAudio.mode != AudioManager.MODE_NORMAL) {
                sysAudio.mode = AudioManager.MODE_NORMAL
            }
        }
        PhoneRuntime.core?.resetCallAudioState()
        PhoneRuntime.core?.emitAudioRoutes(AudioRouteHelper.listAvailableRoutes(applicationContext))
        focusRequest = null
        audioManager = null
    }

    private fun registerAudioCallbacks(audio: AudioManager) {
        val deviceCb = object : AudioDeviceCallback() {
            override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) {
                refreshAudioRoutesSnapshot()
            }

            override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) {
                refreshAudioRoutesSnapshot()
            }
        }
        audioDeviceCallback = deviceCb
        runCatching { audio.registerAudioDeviceCallback(deviceCb, mainHandler) }
            .onFailure { Log.w(TAG, "registerAudioDeviceCallback failed: ${it.message}") }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val listener = AudioManager.OnCommunicationDeviceChangedListener {
                refreshAudioRoutesSnapshot()
            }
            commDeviceListener = listener
            runCatching { audio.addOnCommunicationDeviceChangedListener(mainExecutor, listener) }
                .onFailure { Log.w(TAG, "addOnCommunicationDeviceChangedListener failed: ${it.message}") }
        }
    }

    private fun unregisterAudioCallbacks(audio: AudioManager) {
        audioDeviceCallback?.let { cb ->
            runCatching { audio.unregisterAudioDeviceCallback(cb) }
        }
        audioDeviceCallback = null
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            (commDeviceListener as? AudioManager.OnCommunicationDeviceChangedListener)?.let { l ->
                runCatching { audio.removeOnCommunicationDeviceChangedListener(l) }
            }
        }
        commDeviceListener = null
    }

    private fun refreshAudioRoutesSnapshot() {
        val core = PhoneRuntime.core ?: return
        core.emitAudioRoutes(AudioRouteHelper.listAvailableRoutes(applicationContext))
        core.syncHardwareAudioRoute(AudioRouteHelper.currentRoute(applicationContext))
    }

    private fun acquireRingWakeLock() {
        if (ringWakeLock?.isHeld == true) return
        val power = getSystemService(PowerManager::class.java) ?: return
        @Suppress("DEPRECATION")
        ringWakeLock = runCatching {
            power.newWakeLock(
                PowerManager.SCREEN_BRIGHT_WAKE_LOCK or
                    PowerManager.ACQUIRE_CAUSES_WAKEUP or
                    PowerManager.ON_AFTER_RELEASE,
                "NoonPing:incoming_ring",
            ).apply {
                setReferenceCounted(false)
                acquire(35_000L)
            }
        }.onFailure { err ->
            Log.w(TAG, "acquireRingWakeLock failed: ${err.message}")
        }.getOrNull()
    }

    private fun stopRingWakeLock() {
        ringWakeLock?.let { wl ->
            runCatching {
                if (wl.isHeld) wl.release()
            }
        }
        ringWakeLock = null
    }

    private fun showForeground(id: Int, notification: Notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val needsMicrophone = id == NOTIFICATION_ACTIVE
            val type = if (needsMicrophone) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL or
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            } else {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL
            }
            try {
                startForeground(id, notification, type)
                return
            } catch (error: Exception) {
                Log.e(TAG, "phoneCall foreground type failed", error)
            }
            if (needsMicrophone) {
                try {
                    startForeground(id, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL)
                    return
                } catch (error: Exception) {
                    Log.e(TAG, "fallback phoneCall foreground type failed", error)
                }
            }
        }
        startForeground(id, notification)
    }

    private fun createChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        runCatching { manager.deleteNotificationChannel(LEGACY_CHANNEL_INCOMING) }
        runCatching { manager.deleteNotificationChannel(LEGACY_CHANNEL_INCOMING_V2) }
        val incoming = NotificationChannel(
            CHANNEL_INCOMING,
            "来电",
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = "SIP 来电"
            // Incoming ringtone & vibration are owned by IncomingRingController so the app
            // supports custom/system ringtones, vibration patterns, and volume-key silencing.
            enableVibration(false)
            setSound(null, null)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            runCatching { setBypassDnd(true) }
        }
        val active = NotificationChannel(
            CHANNEL_ACTIVE,
            "通话中",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "正在进行的 SIP 通话"
        }
        val ready = NotificationChannel(
            CHANNEL_READY,
            "SIP 在线",
            NotificationManager.IMPORTANCE_MIN,
        ).apply {
            description = "保持 SIP 注册和后台接听"
            setShowBadge(false)
        }
        manager.createNotificationChannels(listOf(incoming, active, ready))
    }

    private fun builder(channel: String): Notification.Builder =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, channel)
        } else {
            Notification.Builder(this)
        }

    private fun pendingIntentFlags(): Int =
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE

    private fun openIntent(): PendingIntent =
        PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            pendingIntentFlags(),
        )

    private fun openIncomingIntent(callId: String): PendingIntent =
        PendingIntent.getActivity(
            this,
            10,
            Intent(this, MainActivity::class.java)
                .addFlags(
                    Intent.FLAG_ACTIVITY_NEW_TASK or
                        Intent.FLAG_ACTIVITY_SINGLE_TOP or
                        Intent.FLAG_ACTIVITY_CLEAR_TOP,
                )
                .putExtra(EXTRA_FROM_INCOMING_CALL, true)
                .putExtra(EXTRA_CALL_ID, callId),
            pendingIntentFlags(),
        )

    private fun actionIntent(action: String, requestCode: Int, callId: String): PendingIntent =
        PendingIntent.getService(
            this,
            requestCode,
            Intent(this, PhoneCallService::class.java)
                .setAction(action)
                .putExtra(EXTRA_CALL_ID, callId),
            pendingIntentFlags(),
        )

    private fun callStatIcon(): Int =
        if (packageName == "com.noonping.app") R.drawable.ic_stat_noonping else android.R.drawable.ic_menu_call

    private fun readyNotification(): Notification =
        builder(CHANNEL_READY)
            .setSmallIcon(callStatIcon())
            .setContentTitle("NoonPing 语音已在线")
            .setContentText("保持后台待机，可随时接听来电")
            .setContentIntent(openIntent())
            .setCategory(Notification.CATEGORY_SERVICE)
            .setPriority(Notification.PRIORITY_MIN)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .build()

    private fun incomingNotification(
        callId: String,
        peer: String,
        ownNumber: String,
        transferSource: String,
        transferReason: String = "",
    ): Notification {
        val caller = peer.ifBlank { "未知号码" }
        val isAi = transferSource.equals("ai", ignoreCase = true) ||
            transferSource.startsWith("ai", ignoreCase = true)
        val title = if (isAi) {
            "AI 转人工来电 · $caller"
        } else {
            "来电 · $caller"
        }
        val textParts = mutableListOf<String>()
        if (ownNumber.isNotBlank()) textParts.add("打给本机号码：$ownNumber")
        if (isAi && transferReason.isNotBlank()) textParts.add("转接原因：$transferReason")
        val text = if (textParts.isNotEmpty()) textParts.joinToString(" · ") else "点击接听或拒接"
        val incomingPending = openIncomingIntent(callId)
        val answerPending = actionIntent(ACTION_ANSWER, 1, callId)
        val declinePending = actionIntent(ACTION_HANGUP, 2, callId)
        val builder = builder(CHANNEL_INCOMING)
            .setSmallIcon(callStatIcon())
            .setContentTitle(title)
            .setContentText(text)
            .setContentIntent(incomingPending)
            .setFullScreenIntent(incomingPending, true)
            .setCategory(Notification.CATEGORY_CALL)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setPriority(Notification.PRIORITY_MAX)
            .setOngoing(true)
            .setAutoCancel(false)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val callerPerson = Person.Builder()
                .setName(caller)
                .setImportant(true)
                .build()
            builder.setStyle(
                Notification.CallStyle.forIncomingCall(
                    callerPerson,
                    declinePending,
                    answerPending,
                ),
            )
        } else {
            builder.addAction(
                android.R.drawable.ic_menu_call,
                "接听",
                answerPending,
            )
            builder.addAction(
                android.R.drawable.ic_menu_close_clear_cancel,
                "拒接",
                declinePending,
            )
        }
        return builder.build()
    }

    private fun activeNotification(callId: String, peer: String, ownNumber: String, phase: String = "active"): Notification {
        val caller = peer.ifBlank { "未知号码" }
        val isActive = phase == "active"
        val title = when (phase) {
            "dialing" -> "正在呼叫 · $caller"
            "ringing" -> "对方振铃中 · $caller"
            else -> "通话中 · $caller"
        }
        val text = if (ownNumber.isNotBlank()) "本机号码：$ownNumber" else caller
        val hangupPending = actionIntent(ACTION_HANGUP, 1, callId)
        val builder = builder(CHANNEL_ACTIVE)
            .setSmallIcon(callStatIcon())
            .setContentTitle(title)
            .setContentText(text)
            .setContentIntent(openIntent())
            .setCategory(Notification.CATEGORY_CALL)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setPriority(Notification.PRIORITY_LOW)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val callerPerson = Person.Builder()
                .setName(caller)
                .setImportant(true)
                .build()
            builder.setUsesChronometer(isActive)
            builder.setStyle(Notification.CallStyle.forOngoingCall(callerPerson, hangupPending))
        } else {
            builder.addAction(
                android.R.drawable.ic_menu_close_clear_cancel,
                "挂断",
                hangupPending,
            )
        }
        return builder.build()
    }
}
