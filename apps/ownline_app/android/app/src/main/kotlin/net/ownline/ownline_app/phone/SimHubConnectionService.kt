package net.ownline.ownline_app.phone

import android.content.ComponentName
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.telecom.CallAudioState
import android.telecom.Connection
import android.telecom.ConnectionRequest
import android.telecom.ConnectionService
import android.telecom.DisconnectCause
import android.telecom.PhoneAccount
import android.telecom.PhoneAccountHandle
import android.telecom.TelecomManager
import android.util.Log
import net.ownline.ownline_app.phone.audio.IncomingRingController

/**
 * Self-managed ConnectionService. Telecom uses it to treat the SIP call as a
 * real call for audio routing, audio focus, Bluetooth and call state. The app
 * keeps its own notification/UI because self-managed accounts do not use the
 * system dialer UI.
 */
class SimHubConnectionService : ConnectionService() {
    companion object {
        private const val TAG = "SimHubTelecom"
        private const val ACCOUNT_ID = "noonping-phone"
        private const val EXTRA_CALL_ID = "simhub.call_id"
        private const val EXTRA_REQUEST_ID = "noonping.request_id"

        fun accountHandle(context: Context): PhoneAccountHandle =
            PhoneAccountHandle(
                ComponentName(context, SimHubConnectionService::class.java),
                ACCOUNT_ID,
            )

        fun ensureRegistered(context: Context) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            val telecom = context.getSystemService(TelecomManager::class.java) ?: return
            val account = PhoneAccount.builder(accountHandle(context), "NoonPing")
                .setCapabilities(PhoneAccount.CAPABILITY_SELF_MANAGED)
                .setSupportedUriSchemes(listOf("tel"))
                .build()
            try {
                telecom.registerPhoneAccount(account)
            } catch (error: Exception) {
                Log.e(TAG, "registerPhoneAccount failed", error)
            }
        }

        fun reportIncoming(context: Context, callId: String, peer: String) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            val telecom = context.getSystemService(TelecomManager::class.java) ?: return
            val address = Uri.fromParts("tel", peer.ifBlank { "unknown" }, null)
            val extras = Bundle().apply {
                putString(EXTRA_CALL_ID, callId)
                putParcelable(TelecomManager.EXTRA_INCOMING_CALL_ADDRESS, address)
            }
            try {
                telecom.addNewIncomingCall(accountHandle(context), extras)
                Log.i(TAG, "reported incoming call to telecom")
            } catch (error: Exception) {
                Log.e(TAG, "addNewIncomingCall failed", error)
            }
        }

        internal fun place(context: Context, dial: PendingDial): Boolean {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
            val telecom = context.getSystemService(TelecomManager::class.java) ?: return false
            ensureRegistered(context)
            val callExtras = Bundle().apply { putString(EXTRA_REQUEST_ID, dial.id) }
            val extras = Bundle().apply {
                putParcelable(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, accountHandle(context))
                putBundle(TelecomManager.EXTRA_OUTGOING_CALL_EXTRAS, callExtras)
            }
            PhoneRuntime.pendingDial = dial
            return try {
                telecom.placeCall(Uri.fromParts("tel", dial.number, null), extras)
                android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
                    if (PhoneRuntime.consumeDial(dial.id) != null) PhoneRuntime.failDial(dial.id)
                }, 5_000)
                Log.i(TAG, "placed outgoing call through telecom")
                true
            } catch (error: Exception) {
                PhoneRuntime.consumeDial(dial.id)
                Log.w(TAG, "Telecom outgoing request could not start")
                false
            }
        }
    }

    override fun onCreateIncomingConnection(
        connectionManagerPhoneAccount: PhoneAccountHandle?,
        request: ConnectionRequest,
    ): Connection {
        val callId = request.extras?.getString(EXTRA_CALL_ID).orEmpty()
        if (PhoneRuntime.core?.isIncoming(callId) != true || PhoneRuntime.telecomCallId != callId) {
            return Connection.createFailedConnection(DisconnectCause(DisconnectCause.CANCELED))
        }
        val connection = SimHubConnection(callId, request.address, incoming = true)
        PhoneRuntime.telecomConnection = connection
        return connection
    }

    override fun onCreateIncomingConnectionFailed(
        connectionManagerPhoneAccount: PhoneAccountHandle?,
        request: ConnectionRequest,
    ) {
        Log.w(TAG, "incoming Telecom connection failed")
    }

    private fun requestId(request: ConnectionRequest): String? =
        request.extras?.getString(EXTRA_REQUEST_ID)
            ?: request.extras?.getBundle(TelecomManager.EXTRA_OUTGOING_CALL_EXTRAS)?.getString(EXTRA_REQUEST_ID)

    override fun onCreateOutgoingConnection(
        connectionManagerPhoneAccount: PhoneAccountHandle?,
        request: ConnectionRequest,
    ): Connection? {
        val requestId = requestId(request)
        val dial = requestId?.let(PhoneRuntime::consumeDial)
            ?: return Connection.createFailedConnection(DisconnectCause(DisconnectCause.CANCELED))
        val core = PhoneRuntime.core
        if (core?.canDial(dial.accountKey) != true) {
            PhoneRuntime.failDial(dial.id)
            return Connection.createFailedConnection(DisconnectCause(DisconnectCause.ERROR))
        }
        val connection = SimHubConnection(dial.id, request.address, incoming = false)
        PhoneRuntime.telecomConnection = connection
        return try {
            core.dial(dial.number, dial.accountKey, dial.id)
            connection
        } catch (_: Exception) {
            if (PhoneRuntime.telecomConnection === connection) PhoneRuntime.telecomConnection = null
            PhoneRuntime.failDial(dial.id)
            Connection.createFailedConnection(DisconnectCause(DisconnectCause.ERROR))
        }
    }

    override fun onCreateOutgoingConnectionFailed(
        connectionManagerPhoneAccount: PhoneAccountHandle?,
        request: ConnectionRequest,
    ) {
        val id = requestId(request) ?: return
        if (PhoneRuntime.consumeDial(id) != null) PhoneRuntime.failDial(id)
    }

}

class SimHubConnection(
    callId: String,
    address: Uri?,
    incoming: Boolean,
) : Connection() {
    private val trackedCallId = callId
    private val isIncomingCall = incoming

    init {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            setConnectionProperties(PROPERTY_SELF_MANAGED)
        }
        setConnectionCapabilities(CAPABILITY_MUTE)
        setAudioModeIsVoip(true)
        if (address != null) {
            setAddress(address, TelecomManager.PRESENTATION_ALLOWED)
            setCallerDisplayName(address.schemeSpecificPart, TelecomManager.PRESENTATION_ALLOWED)
        }
        if (incoming) setRinging() else setDialing()
    }

    fun matches(call: Map<*, *>): Boolean =
        (if (isIncomingCall) call["id"] else call["request_id"]) == trackedCallId

    fun matchesEnd(event: Map<String, Any?>): Boolean =
        (if (isIncomingCall) event["ended_call_id"] else event["request_id"]) == trackedCallId

    override fun onAnswer() {
        val context = PhoneRuntime.context ?: return
        if (context.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) !=
            android.content.pm.PackageManager.PERMISSION_GRANTED
        ) {
            PhoneCallService.openIncoming(context, trackedCallId)
        } else if (PhoneRuntime.core?.answer(trackedCallId) == true) {
            IncomingRingController.stopRinging(context)
        }
    }

    override fun onReject() {
        PhoneRuntime.context?.let { IncomingRingController.stopRinging(it) }
        hangup()
        setDisconnected(DisconnectCause(DisconnectCause.REJECTED))
        destroy()
    }

    override fun onDisconnect() {
        PhoneRuntime.context?.let { IncomingRingController.stopRinging(it) }
        hangup()
        setDisconnected(DisconnectCause(DisconnectCause.LOCAL))
        destroy()
    }

    override fun onAbort() {
        PhoneRuntime.context?.let { IncomingRingController.stopRinging(it) }
        hangup()
        setDisconnected(DisconnectCause(DisconnectCause.CANCELED))
        destroy()
    }

    private fun hangup() {
        if (isIncomingCall) PhoneRuntime.core?.hangup(trackedCallId) else PhoneRuntime.cancelDial(trackedCallId)
    }

    fun markActive() {
        PhoneRuntime.context?.let { IncomingRingController.stopRinging(it) }
        if (state != STATE_ACTIVE) setActive()
    }

    fun isSystemSpeakerActive(): Boolean =
        callAudioState?.route == CallAudioState.ROUTE_SPEAKER

    fun currentSystemRoute(): String? = when (callAudioState?.route) {
        CallAudioState.ROUTE_SPEAKER -> "speaker"
        CallAudioState.ROUTE_BLUETOOTH -> "bluetooth"
        CallAudioState.ROUTE_WIRED_HEADSET -> "wired"
        CallAudioState.ROUTE_EARPIECE -> "earpiece"
        else -> null
    }

    override fun onCallAudioStateChanged(state: CallAudioState?) {
        super.onCallAudioStateChanged(state)
        val audioState = state ?: return
        val routeName = when (audioState.route) {
            CallAudioState.ROUTE_SPEAKER -> "speaker"
            CallAudioState.ROUTE_BLUETOOTH -> "bluetooth"
            CallAudioState.ROUTE_WIRED_HEADSET -> "wired"
            else -> "earpiece"
        }
        Log.i("SimHubTelecom", "onCallAudioStateChanged route=$routeName")
        val core = PhoneRuntime.core ?: return
        val pending = core.pendingUserAudioRoute()
        if (pending != null && pending != routeName && routeName == "earpiece") {
            setCallAudioRoute(pending)
            return
        }
        if (pending == routeName) {
            core.clearPendingUserAudioRoute()
        }
        core.syncHardwareAudioRoute(routeName)
        PhoneRuntime.context?.let { ctx ->
            core.emitAudioRoutes(net.ownline.ownline_app.phone.audio.AudioRouteHelper.listAvailableRoutes(ctx))
        }
    }

    fun setSpeaker(on: Boolean) {
        setCallAudioRoute(if (on) "speaker" else "earpiece")
    }

    fun setCallAudioRoute(route: String) {
        val target = when (route.trim().lowercase()) {
            "speaker" -> CallAudioState.ROUTE_SPEAKER
            "bluetooth" -> CallAudioState.ROUTE_BLUETOOTH
            "wired" -> CallAudioState.ROUTE_WIRED_HEADSET
            else -> CallAudioState.ROUTE_EARPIECE
        }
        setAudioRoute(target)
    }

    fun markEnded() {
        PhoneRuntime.context?.let { IncomingRingController.stopRinging(it) }
        if (state == STATE_DISCONNECTED) return
        setDisconnected(DisconnectCause(DisconnectCause.REMOTE))
        destroy()
    }
}
