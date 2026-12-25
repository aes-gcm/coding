// One socket to the relay and the encrypted connection inside it. Everything that takes time (keys, decryption, JSON) happens
// here, away from the screen; what comes out are events, in the order they came.
package io.github.aes_gcm.coding.core

import kotlinx.coroutines.channels.Channel
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.security.GeneralSecurityException
import java.util.Timer
import kotlin.concurrent.schedule

enum class Refusal(val word: String) { UnknownDevice("unknown-device"), UnknownLink("unknown-link"), BadHandshake("bad-handshake"), Busy("busy"), Version("version") }

class Wire(site: String, private val host: ByteArray, private val hostKey: ByteArray, private val key: DhKey, private var link: Link?) : WebSocketListener() {
    sealed interface Event {
        /** The relay says whether the computer is connected. */
        class Computer(val on: Boolean) : Event
        class Ready(val binding: ByteArray) : Event
        class Said(val message: HostMessage) : Event
        class Refused(val why: Refusal) : Event
        /** The encrypted connection is not to be trusted any more. */
        data object Broken : Event
        /** The relay answered a ping, or said anything at all. */
        data object Heard : Event
        /** The last one. `opened`: the relay had let us in. */
        class Closed(val opened: Boolean) : Event
    }

    val events = Channel<Event>(Channel.UNLIMITED)
    private val request = Request.Builder().url(site.replaceFirst("http", "ws") + "to/${host.b64u}")
        // The relay takes connections of its own page only.
        .header("Origin", origin(site)).build()
    private var socket: WebSocket? = null
    private var handshake: Handshake? = null
    private var channel: SecureChannel? = null
    private var opened = false
    private var over = false
    private var slow: java.util.TimerTask? = null

    @Synchronized fun open() {
        if (over) return
        socket = Http.sockets.newWebSocket(request, this)
        slow = clock.schedule(20_000) { synchronized(this@Wire) { if (!opened) socket?.cancel() } }
    }

    private fun end() {
        slow?.cancel()
        if (!over) events.trySend(Event.Closed(opened))
        over = true
        handshake = null
        channel = null
        events.close()
    }

    @Synchronized override fun onOpen(webSocket: WebSocket, response: Response) { opened = true; slow?.cancel() }
    @Synchronized override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(1000, null); end() }
    @Synchronized override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = end()
    @Synchronized override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = end()

    @Synchronized override fun onMessage(webSocket: WebSocket, text: String) {
        if (over) return
        events.trySend(Event.Heard)
        val m = Json.orNull(text) ?: return
        if (m["t"].string != "host") return
        // The computer came, went, or came anew: a new handshake in any case.
        handshake = null
        channel = null
        events.trySend(Event.Computer(m["on"].bool))
        if (!m["on"].bool) return
        try {
            val l = link
            val kind = if (l == null) Frame.CONNECT else Frame.LINK
            val id = l?.id ?: Frame.deviceId(key.public)
            val hs = Handshake(if (l == null) Handshake.Pattern.KK else Handshake.Pattern.IKpsk1, true, Frame.prologue(kind, host, id), key, hostKey, l?.psk)
            val first = hs.write()
            handshake = hs
            webSocket.send(Frame.first(kind, id, first).toByteString())
        } catch (_: GeneralSecurityException) { events.trySend(Event.Broken) }
    }

    @Synchronized override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
        if (over) return
        events.trySend(Event.Heard)
        val d = bytes.toByteArray()
        try {
            val c = channel
            val hs = handshake
            if (c != null) {
                c.open(d)?.let { m -> HostMessage.read(Json.parse(m.decodeToString()))?.let { events.trySend(Event.Said(it)) } }
            } else if (d.firstOrNull() == Frame.REFUSE) {
                handshake = null
                val word = d.decodeToString(1)
                events.trySend(Event.Refused(Refusal.entries.find { it.word == word } ?: Refusal.BadHandshake))
            } else if (d.firstOrNull() == Frame.ACCEPT && hs != null) {
                hs.read(d.copyOfRange(1, d.size))
                val new = SecureChannel(hs.finish())
                channel = new
                handshake = null
                events.trySend(Event.Ready(new.binding))
            } else events.trySend(Event.Broken)
        } catch (_: GeneralSecurityException) { events.trySend(Event.Broken) } catch (_: Failure) { events.trySend(Event.Broken) }
    }

    @Synchronized fun send(m: Json) {
        val c = channel
        if (over || c == null) return
        // Errors show at the receiving end.
        for (f in try { c.seal(m.write().toByteArray()) } catch (_: GeneralSecurityException) { return }) socket?.send(f.toByteString())
    }

    /** The code has done its work. When the computer comes anew on this socket, the phone is one it knows. */
    @Synchronized fun linked() { link = null }

    @Synchronized fun ping() { socket?.send("ping") }

    /** No longer wanted: nothing more is said. */
    @Synchronized fun close() {
        over = true
        slow?.cancel()
        handshake = null
        channel = null
        socket?.close(1001, null)
        // One that is dead would never answer the goodbye.
        clock.schedule(3000) { socket?.cancel() }
        events.close()
    }

    private companion object { val clock = Timer("wire", true) }
}
