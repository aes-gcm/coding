// The connection to one computer and what it has told. It connects again by itself, and needs a finger or a face again only
// when the computer says so. The counterpart in the page is web/src/host.ts. Everything here happens on the main thread.
package io.github.aes_gcm.coding.core

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.Request
import java.io.IOException
import kotlin.math.min
import kotlin.math.pow

data class SavedHost(
    /** The computer's address at the relay, and its public key (base64url). */
    val id: String, val key: String,
    /** The relay, with its secret path and a slash at the end. */
    val site: String,
    val name: String,
    /** What the user calls it on this phone. */
    val label: String? = null,
)

@Stable class Host(saved: SavedHost, private val key: DhKey, private var link: Link? = null) {
    enum class Phase {
        Connecting,
        /** The relay answers; the computer is off or asleep. */
        Off,
        Locked, Ready,
        /** No way to the relay: no network, or an address that is not on its list. */
        Offline, Blocked,
        /** The computer no longer knows this phone, or the code was used. */
        Refused,
    }

    class Folders(val home: String, val recent: List<String>)
    data class Models(val all: List<Model>, val current: String?, val effort: String?)

    val id = saved.id
    var saved by mutableStateOf(saved)
    var phase by mutableStateOf(Phase.Connecting)
        private set
    var error by mutableStateOf("")
        private set
    var info by mutableStateOf<HostInfo?>(null)
        private set
    var device by mutableStateOf("This phone")
        private set
    /** Unlocked, and nothing of it forgotten yet: what follows can be shown, also while it connects again. */
    var known by mutableStateOf(false)
        private set
    /** Not connected for longer than a moment. */
    var slow by mutableStateOf(false)
        private set
    var sessions by mutableStateOf<List<SessionSummary>>(emptyList())
        private set
    val mirrors = mutableStateMapOf<String, SessionMirror>()
    var chats by mutableStateOf<List<ChatSummary>?>(null)
        private set
    var chatsTotal by mutableStateOf(0)
        private set
    /** Deleted from here. An answer that was on its way may still name them. */
    var removed by mutableStateOf<Set<String>>(emptySet())
        private set
    var folders by mutableStateOf<Folders?>(null)
        private set
    var models by mutableStateOf<Models?>(null)
        private set

    /** Everything it told has just been forgotten. */
    var onClear: () -> Unit = {}
    var onVoice: ((Int, String, Boolean) -> Unit)? = null
    var binding: ByteArray? = null
        private set

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var wire: Wire? = null
    private var ticket = ""
    private var tries = 0
    private var next = 1
    private val waiting = HashMap<Int, CompletableDeferred<Json>>()
    private val watched = HashSet<String>()
    private var stopped = false
    private var retry: Job? = null
    private var slowly: Job? = null
    private var pong: Job? = null
    private var asking = false
    private var askAgain = false

    val name: String get() = saved.label ?: info?.name ?: saved.name

    private fun set(p: Phase, why: String = "") {
        phase = p
        error = why
        if (p == Phase.Ready || p == Phase.Locked) {
            slowly?.cancel()
            slowly = null
            slow = false
        } else if (!slow && slowly == null) slowly = scope.launch {
            delay(900)
            slowly = null
            slow = true
        }
    }

    /** Until the connection has got somewhere, or for a while. */
    suspend fun settled(limit: Long) { withTimeoutOrNull(limit) { while (phase == Phase.Connecting) delay(40) } }

    // ---- the connection ------------------------------------------------------------------

    fun connect() {
        if (stopped || wire != null) return
        val w = Wire(saved.site, fromB64u(saved.id) ?: return, fromB64u(saved.key) ?: return, key, link)
        retry?.cancel()
        wire = w
        w.open()
        scope.launch { for (e in w.events) if (wire === w) took(e) }
    }

    private fun took(e: Wire.Event) {
        when (e) {
            Wire.Event.Heard -> { pong?.cancel(); pong = null }
            is Wire.Event.Computer -> {
                hangUp()
                tries = 0
                if (!e.on) set(Phase.Off) else if (phase != Phase.Ready) set(Phase.Connecting)
            }
            is Wire.Event.Ready -> binding = e.binding
            is Wire.Event.Said -> message(e.message)
            is Wire.Event.Refused -> {
                if (e.why == Refusal.Busy) return drop()
                stopped = true
                close()
                set(Phase.Refused, when (e.why) {
                    Refusal.UnknownLink -> "This code was used already or has run out. Make a new one on the computer: coding remote link"
                    Refusal.Version -> "The computer runs another version of coding. Update both."
                    Refusal.UnknownDevice -> "This phone was removed on the computer."
                    else -> "The computer refused the connection."
                })
            }
            Wire.Event.Broken -> drop()
            is Wire.Event.Closed -> lost(e.opened)
        }
    }

    private fun message(m: HostMessage) {
        when (m) {
            is HostMessage.Locked -> {
                info = m.host
                // A break was short enough: the computer still takes the ticket.
                if (ticket.isNotEmpty()) {
                    val t = ticket
                    ticket = ""
                    if (m.why == null) return tell(obj("t" to "resume", "ticket" to t))
                }
                clear()
                set(Phase.Locked, m.why?.takeIf { it != "locked" && it != "idle" } ?: "")
            }
            is HostMessage.Ready -> {
                ticket = m.ticket
                info = m.host
                device = m.device
                sessions = m.sessions
                if (link != null) wire?.linked()
                link = null
                known = true
                set(Phase.Ready)
                // What was being watched may have gone on without us.
                for (sid in watched.toList()) again(sid)
            }
            is HostMessage.Sessions -> sessions = m.all
            is HostMessage.Session -> {
                val mirror = mirrors[m.sid]
                if (mirror != null) { if (!mirror.apply(m.change)) again(m.sid) } else if (m.sid in watched) {
                    if (m.change is SessionChange.Snapshot) mirrors[m.sid] = SessionMirror(m.change) else again(m.sid)
                }
            }
            is HostMessage.Gone -> {
                watched.remove(m.sid)
                sessions = sessions.filter { it.id != m.sid }
            }
            is HostMessage.Voice -> onVoice?.invoke(m.id, m.text, m.done)
            is HostMessage.Answer -> waiting.remove(m.id)?.let { w -> m.result.fold({ w.complete(it) }, { w.completeExceptionally(it) }) }
        }
    }

    private fun again(sid: String) {
        if (sid in watched) scope.launch { quietly { request("watch", obj("sid" to sid)) } }
    }

    private fun tell(m: Json) { wire?.send(m) }

    /** The encrypted connection is over; the socket may stay. */
    private fun hangUp() {
        binding = null
        val w = waiting.values.toList()
        waiting.clear()
        for (x in w) x.completeExceptionally(Failure("The connection was lost."))
    }

    private fun close() {
        pong?.cancel()
        pong = null
        val w = wire
        wire = null
        hangUp()
        w?.close()
    }

    private fun drop() {
        close()
        lost(true)
    }

    private fun lost(opened: Boolean) {
        close()
        if (stopped) return
        val wait = min(0.5 * 2.0.pow(min(tries, 10)), 20.0)
        tries++
        retry?.cancel()
        retry = scope.launch {
            // The relay does not say why it refuses. The page itself tells an address that is not allowed from no network.
            var why = Phase.Connecting
            if (!opened) why = try {
                withTimeout(10_000) { Http.keyed.ask(Request.Builder().url(saved.site + "manifest.webmanifest").head().header("Cache-Control", "no-cache").build()) { if (it.code == 200) Phase.Connecting else Phase.Blocked } }
            } catch (_: IOException) { Phase.Offline } catch (_: TimeoutCancellationException) { Phase.Offline }
            set(why)
            delay((wait * 1000).toLong())
            // Not as a part of itself: connecting ends whatever waits to do so.
            retry = null
            connect()
        }
    }

    /** Back on the screen, or on another network: a connection may be dead without saying so. */
    fun wake(patience: Long = 2500) {
        if (stopped) return
        tries = 0
        val w = wire ?: return connect()
        if (pong != null) return
        pong = scope.launch {
            w.ping()
            delay(patience)
            pong = null
            drop()
        }
    }

    fun stop() {
        stopped = true
        retry?.cancel()
        slowly?.cancel()
        ticket = ""
        clear()
        close()
        scope.cancel()
    }

    /** Nothing of a computer stays in the app while it is locked. */
    private fun clear() {
        known = false
        mirrors.clear()
        sessions = emptyList()
        chats = null
        chatsTotal = 0
        removed = emptySet()
        folders = null
        models = null
        onClear()
    }

    /** Forget the unlock, here and now. */
    fun lock() {
        if (stopped) return
        ticket = ""
        clear()
        phase = Phase.Connecting
        close()
        connect()
    }

    // ---- saying something -------------------------------------------------------------------

    fun unlock(assertion: Json) = tell(obj("t" to "unlock", "assertion" to assertion))

    fun link(name: String, credentialId: String, passkey: String, assertion: Json) =
        tell(obj("t" to "link", "name" to name, "credentialId" to credentialId, "passkey" to passkey, "assertion" to assertion))

    fun active(visible: Boolean, sid: String?) { if (phase == Phase.Ready) tell(some("t" to "active", "visible" to visible, "sid" to sid)) }

    suspend fun request(m: String, p: Json = obj(), seconds: Int = 60): Json {
        if (phase != Phase.Ready || wire == null) throw Failure(if (phase == Phase.Off) "$name is off or asleep." else "Not connected right now.")
        val id = next++
        val answer = CompletableDeferred<Json>()
        waiting[id] = answer
        tell(obj("t" to "req", "id" to id, "m" to m, "p" to p))
        try { return withTimeout(seconds * 1000L) { answer.await() } } catch (_: TimeoutCancellationException) { throw Failure("The computer did not answer.") } finally { waiting.remove(id) }
    }

    /** A request to one open session. */
    suspend fun session(sid: String, m: String, p: Json = obj()): Json = request("session", obj("sid" to sid, "m" to m, "p" to p))

    // ---- sessions ------------------------------------------------------------------------------

    suspend fun watch(sid: String) {
        if (sid in watched && mirrors[sid] != null) return
        watched.add(sid)
        if (phase == Phase.Ready) request("watch", obj("sid" to sid))
    }

    fun unwatch(sid: String) {
        if (!watched.remove(sid)) return
        mirrors[sid]?.trim(60)
        if (phase == Phase.Ready) scope.launch { quietly { request("unwatch", obj("sid" to sid)) } }
    }

    // ---- chats -----------------------------------------------------------------------------------

    /** Ask for the newest chats again. What is shown stays until the answer is here. */
    suspend fun refreshChats() {
        if (asking) { askAgain = true; return }
        do {
            askAgain = false
            asking = true
            val r = try { quietly { request("chats", obj("limit" to PAGE)) } } finally { asking = false }
            if (r != null && known) {
                chatsTotal = r["total"].int ?: 0
                chats = refreshed(chats ?: emptyList(), r["chats"].array.mapNotNull(ChatSummary::read), chatsTotal)
            }
        } while (askAgain && phase == Phase.Ready)
    }

    suspend fun moreChats() {
        val had = chats ?: return
        if (asking || had.size >= chatsTotal) return
        asking = true
        val r = try { quietly { request("chats", obj("limit" to PAGE, "offset" to had.size)) } } finally { asking = false }
        val now = chats
        if (r == null || now == null) return
        val page = r["chats"].array.mapNotNull(ChatSummary::read)
        // Nothing new although there should be: the list has moved on; the next refresh sets it right.
        chatsTotal = if (page.isEmpty()) now.size else r["total"].int ?: 0
        chats = extended(now, page)
    }

    suspend fun find(words: String): List<ChatSummary>? = quietly { request("chats", obj("q" to words, "limit" to 60)) }?.get("chats")?.array?.mapNotNull(ChatSummary::read)

    suspend fun deleteChat(id: String) {
        request("delete", obj("chat" to id))
        removed = removed + id
        val had = chats ?: return
        if (had.any { it.id == id }) {
            chats = had.filter { it.id != id }
            chatsTotal--
        }
    }

    /** What a new session can be started with; asked ahead, so that the screen for it is complete when it opens. */
    suspend fun prepare() = coroutineScope {
        val f = async { request("folders") }
        val m = async { request("models") }
        val (folders, models) = f.await() to m.await()
        if (!known) return@coroutineScope
        this@Host.folders = Folders(folders["home"].string ?: "", folders["recent"].strings)
        this@Host.models = Models(models["models"].array.mapNotNull(Model::read), models["current"].string, models["effort"].string)
    }

    /** The computer starts the next session with what was chosen last; the screen for it says so at once. */
    fun chose(model: String = "", effort: String = "") {
        val m = models ?: return
        models = m.copy(current = model.ifEmpty { m.current }, effort = if (effort.isNotEmpty() && m.effort != null) effort else m.effort)
    }

    private companion object { const val PAGE = 40 }
}

/** Something that may fail without anybody having to know. */
suspend fun <T> quietly(f: suspend () -> T): T? = try { f() } catch (_: Failure) { null } catch (_: IOException) { null }
