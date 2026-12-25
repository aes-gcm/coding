// The whole app's state: linked computers, where the user is, and the way in (linking, finger or face). The counterpart in the
// page is web/src/app.ts.
package io.github.aes_gcm.coding.core

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.OpenableColumns
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.edit
import androidx.core.net.toUri
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File

/** The two halves of the app: a chat with a model, and the computers. */
enum class Half(val title: String) { chat("Chat"), code("Code") }

sealed interface Route {
    /** Another one is another screen. */
    val id: String get() = toString()
    class ChatWith(val chat: Chat) : Route { override val id = "chat ${chat.id}" }
    class TalkWith(val talk: Talk) : Route { override val id = "talk ${talk.id}" }
    data object Home : Route
    data class Computer(val host: String) : Route
    data object Settings : Route
    data object Providers : Route
    data object Voice : Route
    data object Local : Route
    data object Tools : Route
    data object Painter : Route
    data object Search : Route
    data object Memory : Route
    data object Reminders : Route
    data object Servers : Route
    data object Instructions : Route
    data object Keep : Route
    data object Link : Route
}

@Stable class Phone(val context: Context) : Desk {
    override val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    /** The screen that is open, for what Android asks the user itself. */
    var activity: Activity? = null
    private val files = File(context.filesDir, "coding")
    private val seal = PhoneSeal()
    private val signer = PhoneSigner(context) { activity }
    private val settings = context.getSharedPreferences("app", Context.MODE_PRIVATE)

    val permits = Permits(this)
    val reminders = Reminders(context, files)
    val local = LocalModels(context, files, scope)
    /** The folder that stays when the app is deleted, if there is one. */
    val keep = Keep(files, seal, { TreeFolder(context, it.toUri()) }, { TreeFolder.release(context, it.toUri()) })
    val chats: Chats = Chats(files, seal, ToolBox { box -> webTools(context, box) + pictureTools { p, s -> this.draw(p, s) } + phoneTools(this) }, keep, scope, local, ::say)
    private suspend fun draw(p: String, s: Shape) = chats.draw(p, s)

    var hosts by mutableStateOf<List<Host>>(emptyList())
        private set
    private var side by mutableStateOf(Half.entries.find { it.name == settings.getString("half", null) } ?: Half.chat)
    var half: Half
        get() = side
        set(v) {
            if (v == side) return
            side = v
            settings.edit { putString("half", v.name) }
            if (v == Half.code && loaded) scope.launch { unlock(auto = true) }
        }
    private var way by mutableStateOf<List<Route>>(emptyList())
    var path: List<Route>
        get() = way
        set(v) { way = v; tellActive() }
    /** The computer whose sessions and chats are shown. */
    var chosen by mutableStateOf("")
        private set
    var loaded by mutableStateOf(false)
        private set
    var unlocking by mutableStateOf(false)
        private set
    var error by mutableStateOf("")
    var toast by mutableStateOf("")
        private set
    /** Something to start with as soon as it is unlocked: from a shortcut, or another app. */
    var wanted by mutableStateOf<Wanted?>(null)
        private set

    sealed interface Wanted {
        data object Chat : Wanted
        class Session(val talk: Boolean) : Wanted
        class Given(val files: List<Uri>, val text: String) : Wanted
    }

    private var vault: Vault? = null
    private val drafts = HashMap<String, Draft>()
    private var toastTimer: Job? = null
    private var visible = true
    /** Last time the user had the app in front of them with a computer connected; it goes on while the phone sleeps. */
    private var lastSeen = SystemClock.elapsedRealtime()

    /** Nothing is linked yet. */
    val fresh: Boolean get() = hosts.isEmpty()
    val here: Host? get() = host(chosen) ?: hosts.firstOrNull()
    fun host(id: String): Host? = hosts.find { it.id == id }

    override fun say(text: String) {
        toast = text
        toastTimer?.cancel()
        toastTimer = scope.launch {
            delay(maxOf(2200L, text.length * 60L))
            toast = ""
        }
    }

    override suspend fun <T> attempt(f: suspend () -> T): T? = try { f() } catch (e: CancellationException) { throw e } catch (e: Exception) {
        say(said(e))
        null
    }

    override fun draft(id: String): Draft = drafts.getOrPut(id, ::Draft)

    // ---- start and end ------------------------------------------------------------------------

    private var started = false
    fun start() {
        if (started) return
        started = true
        val net = context.getSystemService(ConnectivityManager::class.java)
        Net.there = { net.activeNetwork != null }
        Search.source = { Browser.source(context, it) }
        chats.tools.calculate = { Browser.calculate(context, it) }
        chats.mayReach = permits::network
        local.start()
        // Like other apps of its kind, it opens with a chat to begin. What was open before is one step back.
        scope.launch {
            attempt { chats.load() }
            if (half == Half.chat && wanted == null && path.isEmpty() && chats.sources.isNotEmpty()) path = listOf(Route.ChatWith(Chat()))
            reminders.load()
            findFolder()
        }
        scope.launch {
            vault = attempt { withContext(Dispatchers.IO) { Vault(files, seal, signer) } }
            for (h in vault?.hosts ?: emptyList()) add(h)
            chosen = vault?.chosen ?: ""
            if (host(chosen) == null) chosen = hosts.firstOrNull()?.id ?: ""
            loaded = true
            // A finger only for the computers: a chat does not need one.
            if (half == Half.code) unlock(auto = true)
        }
        net.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) { scope.launch { if (visible) hosts.forEach { it.wake() } } }
        })
        scope.launch {
            while (true) {
                delay(20_000)
                if (!visible) continue
                lockIfLeft()
                tellActive()
                // The relay answers this without waking up; without an answer the connection is made again.
                hosts.forEach { it.wake(8000) }
            }
        }
    }

    // ---- the folder that outlives the app -------------------------------------------------------

    /** The user has opened a folder of their own. What it holds comes back, and from now on everything is kept there. */
    suspend fun bringTogether() {
        attempt {
            val c = chats.bringTogether()
            val n = listOf(c.chats to "chat", c.services to "service").filter { it.first > 0 }.joinToString(", ") { (n, w) -> "$n $w${if (n == 1) "" else "s"}" }
            say(if (n.isEmpty()) "Everything is kept there from now on" else "Back again: $n")
        }
    }

    /** The folder was not there when it was needed. Mostly it comes by itself, and nobody has to know. */
    private suspend fun findFolder() {
        keep.look()
        if (!keep.chosen || keep.root != null) return
        val told = keep.lost != null
        if (keep.find()) {
            chats.folderIsBack()
            if (told) say("The folder \"${Keep.NAME}\" is back")
        } else if (keep.lost != null && !told && path.lastOrNull() != Route.Keep) say("The folder \"${Keep.NAME}\" cannot be opened. Open it again: Settings, Keep my data.")
    }

    // ---- computers ----------------------------------------------------------------------------------

    private fun add(saved: SavedHost, link: Link? = null): Host? {
        val h = Host(saved, vault?.key ?: return null, link)
        h.onClear = { forget(h.id) }
        hosts = hosts + h
        h.connect()
        return h
    }

    /** Nothing that a locked computer told stays on a screen that lies under another one either. */
    private fun forget(id: String) { for (r in path) if (r is Route.TalkWith && r.talk.host.id == id) r.talk.forget() }

    fun came() {
        if (visible) return
        visible = true
        val left = lockIfLeft()
        scope.launch { findFolder() }
        if (!left) hosts.forEach { it.wake() }
        // Not in the middle of something else, such as a panel of Android for a folder.
        if (half == Half.code && (path.isEmpty() || path.last() is Route.TalkWith)) scope.launch { unlock(auto = true) }
        tellActive()
    }

    fun went() {
        lockIfLeft()
        chats.went()
        visible = false
        tellActive()
    }

    /** Lock what the computer cannot lock itself: a phone that was away, or cut off, for as long as the computer allows one to be idle. */
    private fun lockIfLeft(): Boolean {
        val now = SystemClock.elapsedRealtime()
        val left = now - lastSeen > IDLE
        if (left) lock()
        if (left || visible && hosts.any { it.phase == Host.Phase.Ready }) lastSeen = now
        return left
    }

    fun lock() = hosts.forEach { it.lock() }

    override fun tellActive() {
        val t = (path.lastOrNull() as? Route.TalkWith)?.talk
        for (h in hosts) h.active(visible, if (t?.host === h) t.sid else null)
    }

    override fun onScreen(t: Talk): Boolean = path.any { it is Route.TalkWith && it.talk === t }

    // ---- the way in ----------------------------------------------------------------------------------

    /** Unlock every computer that is waiting. `auto`: nobody tapped, so a refusal is not shown. */
    suspend fun unlock(auto: Boolean = false) {
        val vault = vault ?: return
        if (unlocking || hosts.isEmpty()) return
        unlocking = true
        error = ""
        try {
            coroutineScope { for (h in hosts) launch { h.settled(2500) } }
            val waiting = hosts.mapNotNull { h -> h.binding?.takeIf { h.phase == Host.Phase.Locked }?.let { h to it } }
            // Android wants the question to come from a screen that is in front.
            if (waiting.isEmpty() || withTimeoutOrNull(3000) { while (activity?.hasWindowFocus() != true) delay(50) } == null) return
            // One question for all computers at one address; the key can be used only once each time.
            for ((site, all) in waiting.groupBy { it.first.saved.site }) {
                val a = vault.sign("Unlock your computers", site, all.map { it.second })
                // Connections made again meanwhile are not covered; the computer tells them apart.
                for ((h, _) in all) h.unlock(a)
            }
        } catch (_: Cancelled) {} catch (e: Failure) { error = e.text } finally { unlocking = false }
    }

    // ---- linking --------------------------------------------------------------------------------------

    /** Link this phone to the computer that made `link`. */
    suspend fun link(link: Link): Boolean {
        error = if (vault == null) "The keys of this app cannot be read right now. Close the app and open it again." else ""
        val vault = vault ?: return false
        val site = link.site ?: hosts.firstOrNull()?.saved?.site
        if (site == null) {
            error = "This code has no address. Copy the whole address instead of the code alone."
            return false
        }
        val id = link.host.b64u
        val before = host(id)
        before?.stop()
        hosts = hosts.filter { it.id != id }
        val h = add(SavedHost(id, link.key.b64u, site, "Computer", before?.saved?.label), link) ?: return false
        fun fail(why: String): Boolean {
            h.stop()
            hosts = hosts.filter { it !== h }
            error = why
            return false
        }
        h.settled(12_000)
        val binding = h.binding
        if (h.phase != Host.Phase.Locked || binding == null) return fail(h.error.ifEmpty {
            when (h.phase) {
                Host.Phase.Off -> "The computer is not connected. Run on it: coding remote on"
                Host.Phase.Blocked -> "This network is not allowed. Turn on your VPN and try again."
                Host.Phase.Offline -> "There is no internet connection."
                else -> "The computer cannot be reached."
            }
        })
        try {
            val me = vault.identity(new = true)
            h.link("${Build.MODEL} app", me.credentialId, me.passkey, vault.sign("Link this phone", site, listOf(binding)))
        } catch (_: Cancelled) {
            // The code was used up by connecting, so it cannot be tried again.
            return fail("It was cancelled. Make a new code on the computer: coding remote link")
        } catch (e: CancellationException) { throw e } catch (e: Exception) { return fail(e.words) }
        withTimeoutOrNull(10_000) { while (h.phase == Host.Phase.Locked && h.error.isEmpty()) delay(100) }
        if (h.phase != Host.Phase.Ready) return fail(h.error.ifEmpty { "The computer did not accept this phone." })
        h.saved = h.saved.copy(name = h.info?.name ?: h.name)
        if (attempt { withContext(Dispatchers.IO) { vault.save(hosts.map { it.saved }) } } == null) return fail("The computer could not be saved on this phone.")
        choose(id)
        half = Half.code
        path = emptyList()
        say("Linked to ${h.name}")
        return true
    }

    /** Show this computer, now and the next time. */
    fun choose(id: String) {
        if (chosen == id || host(id) == null) return
        chosen = id
        scope.launch(Dispatchers.IO) { vault?.choose(id) }
    }

    private fun saveHosts() {
        val all = hosts.map { it.saved }
        scope.launch { attempt { withContext(Dispatchers.IO) { vault?.save(all) } } }
    }

    fun remove(h: Host) {
        h.stop()
        hosts = hosts.filter { it !== h }
        saveHosts()
        if (chosen == h.id) chosen = hosts.firstOrNull()?.id ?: ""
        path = emptyList()
    }

    /** Call a computer something else on this phone. */
    fun rename(h: Host, name: String) {
        val n = name.trim().take(40)
        val label = n.takeIf { it.isNotEmpty() && it != (h.info?.name ?: h.saved.name) }
        if (label == h.saved.label) return
        h.saved = h.saved.copy(label = label)
        saveHosts()
    }

    // ---- coming from elsewhere ---------------------------------------------------------------------------

    fun want(w: Wanted) {
        wanted = w
        // The way in first, and not what was open before.
        if (w is Wanted.Session) {
            half = Half.code
            path = emptyList()
        }
    }

    /** Whether there is something to do it with. */
    val canStart: Boolean get() = when (wanted) {
        null -> false
        is Wanted.Session -> loaded && here?.phase == Host.Phase.Ready
        is Wanted.Given -> loaded && chats.loaded && (half == Half.chat || path.any { it is Route.TalkWith } || here?.phase == Host.Phase.Ready)
        Wanted.Chat -> chats.loaded
    }

    fun takeWanted() {
        val w = wanted ?: return
        when (w) {
            Wanted.Chat -> { wanted = null; newChat() }
            is Wanted.Session -> {
                val h = here?.takeIf { it.phase == Host.Phase.Ready } ?: return
                wanted = null
                newSession(h, w.talk)
            }
            is Wanted.Given -> {
                // Into the conversation in front of the user, or a new one.
                val d = when (val r = path.lastOrNull()) {
                    is Route.TalkWith -> draft(r.talk.draftId)
                    is Route.ChatWith -> draft(r.chat.id)
                    else -> if (half == Half.chat) draft(newChat().id) else draft(newSession(here?.takeIf { it.phase == Host.Phase.Ready } ?: return).draftId)
                }
                wanted = null
                if (w.text.isNotEmpty()) d.text = joined(d.text, w.text)
                scope.launch { for (u in w.files) take(u, d) }
            }
        }
    }

    fun newChat(): Chat {
        half = Half.chat
        return Chat().also { path = listOf(Route.ChatWith(it)) }
    }

    fun newSession(h: Host, talk: Boolean = false): Talk {
        half = Half.code
        return Talk(h, Talk.Place.New, this).also { it.talkAtOnce = talk; path = listOf(Route.TalkWith(it)) }
    }

    /** A file that the user has chosen, here or in another app. */
    suspend fun take(u: Uri, d: Draft) {
        attempt {
            // Only what other apps hand out: an address of a file could be one of this app's own.
            if (u.scheme != "content") throw Failure("This file cannot be read.")
            val r = context.contentResolver
            val (name, data) = withContext(Dispatchers.IO) {
                try {
                    val name = r.query(u, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null } ?: "file"
                    val data = r.openInputStream(u)?.use { s -> s.readNBytes(60_000_000) } ?: throw Failure("$name cannot be read.")
                    name to data
                } catch (e: SecurityException) { throw Failure("This file cannot be read any more. Choose it again.") }
            }
            d.add(name, r.getType(u), data)
        }
    }

    fun open(address: String) {
        // Links in what a model writes open only to the web.
        val u = address.toUri()
        if (u.scheme?.lowercase() in setOf("https", "http")) try { (activity ?: return).startActivity(Intent(Intent.ACTION_VIEW, u)) } catch (_: android.content.ActivityNotFoundException) { say("There is no app that opens this") }
    }

    private companion object {
        /** As on the computer (idleMinutes in src/remote/store.ts). */
        const val IDLE = 15 * 60_000L
    }
}
