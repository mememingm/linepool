package net.ownline.ownline_app.phone

import android.content.Context
import android.os.Handler
import android.os.Looper
import net.ownline.ownline_app.MainActivity
import java.lang.ref.WeakReference

internal data class PendingDial(val id: String, val number: String, val accountKey: String)

/** UI, endpoint callbacks and Telecom coordinate here on the Android main thread. */
internal object PhoneRuntime {
    var context: Context? = null
    var bridge: PhoneCoreBridge? = null
    var core: PjsipCore? = null
    var lastAccounts: Map<String, Any?>? = null
    var lastCall: Map<String, Any?>? = null
    var lastAudioRoute: Map<String, Any?>? = null
    var lastAudioRoutes: Map<String, Any?>? = null
    var telecomConnection: SimHubConnection? = null
    var telecomCallId: String? = null
    var activeActivity: WeakReference<MainActivity>? = null
    var pendingDial: PendingDial? = null

    fun hasLiveCall(): Boolean = (lastCall?.get("call") as? Map<*, *>) != null

    fun createCore(): PjsipCore {
        lateinit var created: PjsipCore
        created = PjsipCore { event -> if (core === created) onCoreEvent(event) }
        core = created
        return created
    }

    fun cancelDial(id: String) {
        if (pendingDial?.id == id) pendingDial = null
        core?.hangupRequest(id)
    }

    fun consumeDial(id: String): PendingDial? {
        val dial = pendingDial?.takeIf { it.id == id } ?: return null
        pendingDial = null
        return dial
    }

    fun failDial(id: String) {
        emitAuxEvent(mapOf("type" to "call", "call" to null, "request_id" to id))
    }

    private fun onCoreEvent(event: Map<String, Any?>) {
        when (event["type"]) {
            "accounts" -> lastAccounts = event
            "audioRoute" -> lastAudioRoute = event
            "audioRoutes" -> lastAudioRoutes = event
            "call" -> {
                val call = event["call"] as? Map<*, *>
                val prev = lastCall?.get("call") as? Map<*, *>
                if (call == null && (prev == null || prev["id"] != event["ended_call_id"])) {
                    if (telecomConnection?.matchesEnd(event) == true) {
                        telecomConnection?.markEnded()
                        telecomConnection = null
                        telecomCallId = null
                    }
                    bridge?.emitFromService(event)
                    return
                }
                val staleConnection = telecomConnection?.let { connection ->
                    call != null && !connection.matches(call)
                } == true
                if (staleConnection) {
                    telecomConnection?.markEnded()
                    telecomConnection = null
                    telecomCallId = null
                }
                lastCall = event
                activeActivity?.get()?.syncLockScreenMode()
            }
        }
        PhoneCallService.onCoreEvent(event)
        bridge?.emitFromService(event)
    }

    fun emitAuxEvent(event: Map<String, Any?>) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            bridge?.emitFromService(event)
        } else {
            Handler(Looper.getMainLooper()).post { bridge?.emitFromService(event) }
        }
    }
}
