// One conversation on the screen: a new one that is still being written, a saved chat, or an open session. The first two
// become the last one when their first message is sent, on the same screen and without a gap.
package io.github.aes_gcm.coding.core

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.UUID

/** What a conversation needs of the rest of the app. */
interface Desk {
    /** Run something the user asked for; a failure is shown. */
    suspend fun <T> attempt(f: suspend () -> T): T?
    fun say(text: String)
    fun draft(id: String): Draft
    fun onScreen(t: Talk): Boolean
    fun tellActive()
    val scope: kotlinx.coroutines.CoroutineScope
}

@Stable class Talk(host: Host, place: Place, private val desk: Desk, /** What the list said about it. */ private val listed: ChatSummary? = null, /** The chat of a session, to offer when it turns out to be closed. */ private var chatId: String? = null) {
    sealed interface Place {
        data object New : Place
        data class Chat(val id: String) : Place
        data class Session(val sid: String) : Place
    }

    /** For the way back: another one is another screen. */
    val id: String = UUID.randomUUID().toString()
    var place by mutableStateOf(place)
        private set
    var host by mutableStateOf(host)
        private set

    // A new one: where and with what it starts.
    var cwd by mutableStateOf("")
    var model by mutableStateOf("")
    var name by mutableStateOf("")
    /** Empty: as it is set on the computer. One of the computer's words (src/core/types.ts). */
    var effort by mutableStateOf("")
    /** The microphone is on from the start. */
    var talkAtOnce = false

    /** A saved chat, as it was read. */
    private data class Saved(val title: String, val cwd: String, val start: Int, val entries: List<Entry>)
    private var saved by mutableStateOf<Saved?>(null)

    /** Sent from here and not in the conversation yet, with the ids of the messages that were there before. */
    private class Sent(val message: Outgoing, val before: Set<String>)
    private var sent by mutableStateOf<Sent?>(null)
    /** Sent while the agent was at work. The computer hands back only their words, so the photos are kept here. */
    private var waiting: List<Outgoing> = emptyList()
    var opening by mutableStateOf(false)
        private set
    /** Goes up with every message: the reader wants to see it. */
    var sends by mutableStateOf(0)
        private set
    private var loadingOlder = false

    val sid: String? get() = (place as? Place.Session)?.sid
    val isNew: Boolean get() = place == Place.New
    val draftId: String get() = when (val p = place) {
        Place.New -> "new"
        is Place.Chat -> p.id
        is Place.Session -> p.sid
    }

    val summary: SessionSummary? get() = sid?.let { s -> host.sessions.find { it.id == s } }
    val mirror: SessionMirror? get() = sid?.let { host.mirrors[it] }
    val state: SessionState? get() = mirror?.state
    val entries: List<Entry> get() = mirror?.entries ?: saved?.entries ?: emptyList()
    /** There is something to show, even if it is an empty conversation. */
    val here: Boolean get() = mirror != null || saved != null || isNew
    val hasOlder: Boolean get() = (mirror?.start ?: saved?.start ?: 0) > 0
    /** The session was closed on the computer. */
    val gone: Boolean get() = sid != null && host.phase == Host.Phase.Ready && summary == null
    val ask: Ask? get() = if (host.phase == Host.Phase.Ready && !gone) state?.asks?.firstOrNull() else null

    val title: String get() = state?.title ?: summary?.title ?: saved?.title ?: listed?.title ?: if (isNew) "New session" else "Chat"
    val folder: String get() = state?.cwd ?: summary?.cwd ?: saved?.cwd ?: listed?.cwd ?: cwd

    /** The message just sent, until the conversation has it. */
    val echo: Outgoing? get() {
        val s = sent?.takeIf { !it.message.isEmpty } ?: return null
        val arrived = mirror?.let { m -> m.state.queued.isNotEmpty() || m.entries.any { it.item.mine && it.id !in s.before } } ?: false
        return if (arrived) null else s.message
    }

    /** What it is doing, when nothing in the conversation shows it. */
    val quietly: String? get() {
        val s = state ?: return null
        if (!s.busy || s.asks.isNotEmpty() || entries.takeLast(12).any { it.item.going }) return null
        return when (s.phase) {
            "compacting" -> "Compacting the conversation"
            "retrying" -> "Trying again"
            "running" -> "Working"
            else -> "Thinking"
        }
    }

    fun forget() {
        saved = null
        sent = null
        waiting = emptyList()
    }

    fun move(h: Host) {
        if (!isNew || h === host) return
        host = h
        // The other computer has other folders and models.
        cwd = ""
        model = ""
        effort = ""
    }

    // ---- a new one ------------------------------------------------------------------------------

    val startFolder: String get() = cwd.ifEmpty { host.folders?.let { it.recent.firstOrNull() ?: it.home } ?: "" }
    /** Empty: a computer with an older coding, which does not say it. */
    val startEffort: String get() = effort.ifEmpty { host.models?.effort ?: "" }
    val startModel: Model? get() {
        val all = host.models?.all ?: return null
        val ref = model.ifEmpty { (if (isNew) host.models?.current else listed?.model) ?: "" }
        return all.find { it.id == ref } ?: if (model.isEmpty() && isNew) all.firstOrNull() else null
    }

    // ---- what is shown -----------------------------------------------------------------------------

    /** Get it, and keep it up to date for as long as it is on the screen. */
    suspend fun load() {
        if (host.phase != Host.Phase.Ready) return
        when (val p = place) {
            Place.New -> desk.attempt { host.prepare() }
            is Place.Chat -> {
                if (host.models == null) desk.scope.launch { quietly { host.prepare() } }
                if (saved != null) return
                val r = desk.attempt { host.request("chat", obj("id" to p.id)) } ?: return
                if (host.known) saved = Saved(r["title"].string ?: "Chat", r["cwd"].string ?: "", r["start"].int ?: 0, r["items"].array.mapNotNull(Item::read).map(::Entry))
            }
            is Place.Session -> {
                if (summary?.control == false) return
                // One that has only just started cannot be shown for a moment.
                repeat(20) {
                    if (quietly { host.watch(p.sid) } != null) return
                    delay(400)
                }
            }
        }
    }

    fun leave() { sid?.let(host::unwatch) }

    /** True: something was put in above. */
    suspend fun older(): Boolean {
        if (loadingOlder || !hasOlder || host.phase != Host.Phase.Ready) return false
        loadingOlder = true
        try {
            val m = mirror
            val p = place
            val had = saved
            if (p is Place.Session && m != null) {
                val epoch = m.epoch
                val r = quietly { host.session(p.sid, "history", obj("epoch" to epoch, "before" to m.start)) } ?: return false
                if (mirror !== m || m.epoch != epoch) return false
                m.prepend(r["start"].int ?: 0, r["items"].array.mapNotNull(Item::read))
                return true
            }
            if (p is Place.Chat && had != null) {
                val r = quietly { host.request("chat", obj("id" to p.id, "before" to had.start)) } ?: return false
                val now = saved
                if (now == null || now.start != had.start) return false
                saved = now.copy(start = r["start"].int ?: 0, entries = r["items"].array.mapNotNull(Item::read).map(::Entry) + now.entries)
                return true
            }
            return false
        } finally { loadingOlder = false }
    }

    suspend fun detail(id: String): Detail = when (val p = place) {
        is Place.Session -> Detail(host.session(p.sid, "detail", obj("id" to id)))
        is Place.Chat -> Detail(host.request("chatDetail", obj("id" to p.id, "item" to id)))
        Place.New -> throw Failure("No such entry.")
    }

    // ---- what is said ---------------------------------------------------------------------------------

    private suspend fun submit(sid: String, m: Outgoing): Json? {
        val key = UUID.randomUUID().toString()
        return desk.attempt { host.session(sid, "submit", m.json + obj("key" to key)) }
    }

    /** False: it did not get there, and belongs back into the field. */
    suspend fun send(m: Outgoing): Boolean {
        val mine = Sent(m, entries.filter { it.item.mine }.mapTo(HashSet()) { it.id })
        sent = mine
        sends++
        val sid = sid ?: return open(m)
        val r = submit(sid, m)
        if (r?.get("queued")?.bool == true) waiting = waiting + m
        // It shows in the conversation from now on; or it does not at all (a command, for one).
        desk.scope.launch {
            if (r != null) delay(1500)
            if (sent === mine) sent = null
        }
        return r != null
    }

    /** Open a window on the computer, and go on in its session. An empty message only opens it. */
    suspend fun open(m: Outgoing = Outgoing()): Boolean {
        if (opening) return false
        opening = true
        try {
            // How much it may think can be said only to an open session: then the message follows by itself.
            val later = effort.isNotEmpty() && !m.isEmpty
            var p = if (later) obj() else m.json
            when (val at = place) {
                Place.New -> {
                    p += obj("cwd" to startFolder)
                    if (name.isNotBlank()) p += obj("name" to name.trim())
                }
                is Place.Chat -> p += obj("chat" to at.id)
                is Place.Session -> return false
            }
            if (model.isNotEmpty()) p += obj("model" to model)
            val sid = desk.attempt { host.request("open", p, 90) }?.get("sid")?.string
            if (sid == null) {
                sent = null
                return false
            }
            host.chose(model, effort)
            // With its conversation here already, one turns into the other without a gap.
            quietly { host.watch(sid) }
            for (i in 0 until 60) { if (host.mirrors[sid] != null || host.phase != Host.Phase.Ready) break; delay(50) }
            // A model without this setting says so; it goes on as it is.
            if (effort.isNotEmpty()) quietly { host.session(sid, "effort", obj("effort" to effort)) }
            if (later && submit(sid, m) == null) {
                // The window is open; what was written waits in its field.
                desk.draft(sid).putBack(m)
                sent = null
            }
            if (!desk.onScreen(this)) {
                host.unwatch(sid)
                return true
            }
            (place as? Place.Chat)?.let { chatId = it.id }
            place = Place.Session(sid)
            desk.tellActive()
            val mine = sent
            desk.scope.launch {
                delay(1500)
                if (sent === mine) sent = null
            }
            return true
        } finally { opening = false }
    }

    /** Answer what the agent waits for. */
    suspend fun answer(a: Ask, value: Json): Boolean {
        val sid = sid ?: return false
        return desk.attempt { host.session(sid, "answer", obj("id" to a.id, "value" to value)) } != null
    }

    /** Messages that were waiting, as one again, with their photos. */
    private fun handedBack(r: Json): Outgoing? {
        val texts = r["queued"].strings
        val had = waiting
        waiting = emptyList()
        if (texts.isEmpty()) return null
        return Outgoing(texts.filter { it.isNotEmpty() }.joinToString("\n"), texts.flatMap { t -> had.find { it.text == t }?.images ?: emptyList() }.take(Draft.MOST))
    }

    /** Stop the turn. Messages that were waiting come back into the field. */
    suspend fun interrupt() = back("interrupt")

    /** Take the waiting messages back into the field, and let the agent work on. */
    suspend fun unqueue() = back("unqueue")

    private suspend fun back(how: String) {
        val sid = sid ?: return
        desk.attempt { host.session(sid, how) }?.let(::handedBack)?.let { desk.draft(draftId).putBack(it) }
    }

    /** Do not wait for the agent's next step: stop it, and go on with the messages that were waiting. */
    suspend fun sendNow() {
        val sid = sid ?: return
        if (state?.queued.isNullOrEmpty()) return
        val r = desk.attempt { host.session(sid, "interrupt") } ?: return
        val m = handedBack(r) ?: return desk.say("The agent had just read it, and was stopped. Write something to go on.")
        // What was running has to end first; otherwise the message would wait again.
        for (i in 0 until 200) { if (state?.busy != true || host.phase != Host.Phase.Ready) break; delay(50) }
        if (!send(m)) desk.draft(draftId).putBack(m)
    }

    /** The same chat in the same window, on the version of coding that is installed now. */
    suspend fun restart() {
        val sid = sid ?: return
        desk.attempt { host.request("restart", obj("sid" to sid), 90) }?.get("sid")?.string?.let { place = Place.Session(it) }
    }

    /** The saved chat of a session that was closed. */
    val savedChat: String? get() = state?.chatId ?: chatId
    fun showSavedChat() {
        val id = savedChat ?: return
        leave()
        place = Place.Chat(id)
    }

    companion object { val EFFORTS = listOf("off", "low", "medium", "high", "xhigh", "max") }
}
