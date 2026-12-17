package net.ownline.ownline_app.phone

import android.content.Context
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.EventChannel
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import net.ownline.ownline_app.phone.audio.AudioRouteHelper
import net.ownline.ownline_app.phone.audio.DialpadFeedbackHelper
import net.ownline.ownline_app.phone.audio.IncomingRingController
import net.ownline.ownline_app.phone.audio.SoundSettingsStore

/** Flutter can detach while PhoneCallService continues to own the SIP endpoint. */
internal class PhoneCoreBridge(
    engine: FlutterEngine,
    private val requestBluetooth: (MethodChannel.Result) -> Unit,
    private val pickSystemRingtone: (String?, MethodChannel.Result) -> Unit,
    private val importCustomRingtone: (MethodChannel.Result) -> Unit,
) : MethodChannel.MethodCallHandler, EventChannel.StreamHandler {
    private val methods = MethodChannel(engine.dartExecutor.binaryMessenger, "noonping/phone")
    private val events = EventChannel(engine.dartExecutor.binaryMessenger, "noonping/phone/events")
    private var sink: EventChannel.EventSink? = null

    init {
        methods.setMethodCallHandler(this)
        events.setStreamHandler(this)
    }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        val ctx = PhoneRuntime.context ?: run {
            result.error("PJSIP_UNAVAILABLE", "Phone context unavailable", null)
            return
        }
        try {
            fun required(key: String): String = call.argument<String>(key)?.takeIf { it.isNotBlank() }
                ?: throw IllegalArgumentException("Missing $key")
            val value: Any? = when (call.method) {
                "getAccounts" -> {
                    val reconnect = call.argument<Boolean>("reconnect") == true
                    val stored = PhoneAccountStore.loadAll(ctx)
                    val existing = PhoneRuntime.core
                    if (existing != null) {
                        if (reconnect) {
                            existing.ensureRegistered(fromTimer = false)
                        }
                        existing.accountsPayload()
                    } else if (stored.any { it.enabled && it.hasCredential && it.leaseActive }) {
                        applyAccounts(ctx, stored)
                    } else {
                        stored.filter { it.leaseActive }.map { it.toFlutterMap("unregistered", null) }
                    }
                }
                "syncLeases" -> {
                    val raw = call.argument<Map<String, Number>>("expiries").orEmpty()
                    applyAccounts(ctx, PhoneAccountStore.retainLeases(ctx, raw.mapValues { it.value.toLong() }))
                }
                "upsertAccount" -> {
                    val key = required("account_key")
                    val account = call.arguments as Map<*, *>
                    val stored = PhoneAccountStore.upsert(ctx, listOf(account))
                    applyAccounts(ctx, stored, key.takeIf { call.argument<Boolean>("force_reconnect") == true })
                }
                "upsertAccounts" -> {
                    val rawList = (call.argument<List<*>>("accounts") ?: emptyList<Any>()).filterIsInstance<Map<*, *>>()
                    val stored = PhoneAccountStore.upsert(ctx, rawList)
                    applyAccounts(ctx, stored)
                }
                "setAccountEnabled" -> applyAccounts(ctx, PhoneAccountStore.setEnabled(ctx, required("account_key"),
                    call.argument<Boolean>("enabled") == true))
                "removeAccount" -> applyAccounts(ctx, PhoneAccountStore.remove(ctx, required("account_key")))
                "dial" -> {
                    val pending = PendingDial(required("request_id"), required("number"), required("account_key"))
                    val core = requireCore()
                    check(core.canDial(pending.accountKey)) { "SIP line is unavailable" }
                    check(PhoneRuntime.pendingDial == null) { "Another call is pending" }
                    if (!SimHubConnectionService.place(ctx, pending)) {
                        core.dial(pending.number, pending.accountKey, pending.id)
                    }
                    Unit
                }
                "cancelDial" -> PhoneRuntime.cancelDial(required("request_id"))
                "answer" -> {
                    val callId = required("call_id")
                    val answered = requireCore().answer(callId)
                    if (answered) IncomingRingController.stopRinging(ctx)
                    answered
                }
                "hangup" -> PhoneRuntime.core?.hangup(required("call_id"))
                "setMute" -> requireCore().setMute(call.argument<Boolean>("muted") == true, required("call_id"))
                "setHold" -> requireCore().setHold(call.argument<Boolean>("held") == true, required("call_id"))
                "sendDtmf" -> requireCore().sendDtmf(required("digit"), required("call_id"))
                "setAudioRoute" -> {
                    val id = required("call_id")
                    if (requireCore().hasCall(id)) {
                        val route = AudioRouteHelper.normalizeRoute(required("route"))
                        val device = call.argument<Number>("device_id")?.toInt()
                        if (AudioRouteHelper.applyRoute(ctx, route, device)) {
                            requireCore().setAudioRoute(route)
                            PhoneRuntime.telecomConnection?.setCallAudioRoute(route)
                        }
                    }
                    Unit
                }
                "getAudioRoutes" -> AudioRouteHelper.listAvailableRoutes(ctx)
                "requestBluetooth" -> { requestBluetooth(result); return }
                "dialKeyFeedback" -> DialpadFeedbackHelper.onDialKeyPress(ctx, required("digit"))
                "getSoundSettings" -> SoundSettingsStore.load(ctx).toMap()
                "saveSoundSettings" -> {
                    val raw = call.arguments as? Map<*, *> ?: emptyMap<Any, Any>()
                    SoundSettingsStore.save(ctx, raw).toMap()
                }
                "getSoundEnvironment" -> SoundSettingsStore.readEnvironment(ctx)
                "pickSystemRingtone" -> {
                    pickSystemRingtone(call.argument<String>("current_uri"), result)
                    return
                }
                "importCustomRingtone" -> {
                    importCustomRingtone(result)
                    return
                }
                "deleteCustomRingtone" -> SoundSettingsStore.deleteCustomAudio(ctx)
                "previewRingtone" -> IncomingRingController.startPreview(
                    context = ctx,
                    loop = call.argument<Boolean>("loop") == true,
                    withVibration = call.argument<Boolean>("with_vibration") == true,
                )
                "stopRingtonePreview" -> IncomingRingController.stopPreview(ctx)
                "updatePreviewVolume" -> IncomingRingController.updatePreviewVolume(
                    (call.argument<Number>("volume") ?: 100).toInt(),
                )
                "previewVibration" -> DialpadFeedbackHelper.previewVibrationPattern(ctx, required("pattern"))
                "previewHaptic" -> DialpadFeedbackHelper.previewHapticStrength(ctx, required("strength"))
                "silenceIncomingRing" -> IncomingRingController.silenceCurrentRing(ctx)
                "getBackgroundReadiness" -> BackgroundReadinessHelper.readStatus(ctx)
                "openBackgroundSetting" -> BackgroundReadinessHelper.openSetting(ctx, required("target"))
                else -> { result.notImplemented(); return }
            }
            result.success(if (value is Unit) null else value)
        } catch (error: SipCapacityExceededException) {
            result.error("SIP_CAPACITY_EXCEEDED", error.message, null)
        } catch (_: LinkageError) {
            result.error("PJSIP_UNAVAILABLE", "Native SIP library unavailable on this device", null)
        } catch (error: Exception) {
            android.util.Log.e("PhoneCoreBridge", "method ${call.method} failed", error)
            result.error("PJSIP_ERROR", "Native voice operation failed", null)
        }
    }

    private fun applyAccounts(ctx: Context, accounts: List<StoredSipAccount>, forceKey: String? = null): List<Map<String, Any?>> {
        val enabled = accounts.any { it.enabled && it.hasCredential && it.leaseActive }
        val core = PhoneRuntime.core ?: if (enabled) PhoneRuntime.createCore() else null
        if (!enabled) PhoneRuntime.pendingDial = null
        core?.syncAccounts(accounts, registerNow = enabled, forceKey = forceKey)
        if (enabled) PhoneCallService.startCore(ctx) else PhoneCallService.stop(ctx)
        return core?.accountsPayload() ?: accounts.map { it.toFlutterMap("unregistered", null) }
    }

    private fun requireCore(): PjsipCore = checkNotNull(PhoneRuntime.core)

    override fun onListen(arguments: Any?, events: EventChannel.EventSink?) {
        sink = events
        PhoneRuntime.bridge = this
        listOfNotNull(PhoneRuntime.lastAccounts, PhoneRuntime.lastCall,
            PhoneRuntime.lastAudioRoute, PhoneRuntime.lastAudioRoutes).forEach(::emitFromService)
    }

    override fun onCancel(arguments: Any?) {
        sink = null
        if (PhoneRuntime.bridge === this) PhoneRuntime.bridge = null
    }

    fun detach() {
        onCancel(null)
        methods.setMethodCallHandler(null)
        events.setStreamHandler(null)
    }

    internal fun emitFromService(event: Map<String, Any?>) { sink?.success(event) }
}
