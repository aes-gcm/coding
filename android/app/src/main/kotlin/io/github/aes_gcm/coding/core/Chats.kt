// The conversations of the Chat half. They live on this phone only, one folder each in the files of the app:
//
//   Chats/<id>/chat.json   what was said
//   Chats/<id>/<n>.jpg     the photos in it
package io.github.aes_gcm.coding.core

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import java.util.UUID

private fun callId() = "call_" + UUID.randomUUID().toString().take(12)

/** Something an answer did before its last words: a thought, words in between, or the use of a tool. */
@Stable class Step(val round: Int, val text: String = "", val thought: String = "", call: Provider.Call? = null, seconds: Double? = null) {
    val id: String = UUID.randomUUID().toString()
    var call by mutableStateOf(call)
        internal set
    var widget by mutableStateOf<Widget?>(null)
        internal set
    /** A file in the folder of the chat. */
    var picture by mutableStateOf<String?>(null)
        internal set
    var seconds by mutableStateOf(seconds)
        internal set
    var going by mutableStateOf(false)
        internal set
    val date = System.currentTimeMillis()

    fun keep(): Json = some("round" to round, "text" to text.ifEmpty { null }, "thought" to thought.ifEmpty { null }, "call" to call?.keep(), "seconds" to seconds, "widget" to widget?.let { obj("title" to it.title, "html" to it.html) }, "picture" to picture)

    companion object {
        fun read(j: Json) = Step(j["round"].int ?: 0, j["text"].string ?: "", j["thought"].string ?: "", Provider.Call.read(j["call"]), j["seconds"].number).apply {
            widget = j["widget"]["html"].string?.let { Widget(j["widget"]["title"].string ?: "Widget", it) }
            picture = j["picture"].string
        }
    }
}

@Stable class Message(val user: Boolean, text: String = "", val date: Long = System.currentTimeMillis()) {
    val id: String = UUID.randomUUID().toString()
    var text by mutableStateOf(text)
        internal set
    var thinking by mutableStateOf("")
        internal set
    var steps by mutableStateOf<List<Step>>(emptyList())
        internal set
    /** Only a picture that was asked for without a model that talks. */
    var drawn = false
        internal set
    /** Since when it thinks what it thinks now. */
    var since by mutableStateOf(date)
        internal set
    var photos by mutableStateOf<List<String>>(emptyList())
        internal set
    var model: String? = null
        internal set
    var error by mutableStateOf<String?>(null)
        internal set
    /** How long it thought. */
    var seconds by mutableStateOf<Double?>(null)
        internal set
    /** It is being written. */
    var live by mutableStateOf(false)
        internal set

    /** All of its words, for copying. */
    val words: String get() = (steps.map { it.text } + text).filter { it.isNotEmpty() }.joinToString("\n\n")

    fun keep(): Json = some(
        "user" to user, "text" to text, "date" to date, "thinking" to thinking.ifEmpty { null }, "photos" to photos.ifEmpty { null }, "model" to model, "error" to error, "seconds" to seconds,
        "steps" to steps.ifEmpty { null }?.map { it.keep() }, "drawn" to if (drawn) true else null,
    )

    /** What it did, for the next question. Long results are of little use by then. */
    val rounds: List<Provider.Round> get() = steps.groupBy { it.round }.toSortedMap().values.mapNotNull { s ->
        val calls = s.mapNotNull { it.call }.map(::short)
        if (calls.isEmpty()) null else Provider.Round(s.joinToString("") { it.text }, calls)
    }

    companion object {
        fun read(j: Json) = Message(j["user"].bool, j["text"].string ?: "", j["date"].long ?: 0).apply {
            thinking = j["thinking"].string ?: ""
            photos = j["photos"].strings
            model = j["model"].string
            error = j["error"].string
            seconds = j["seconds"].number
            steps = j["steps"].array.map(Step::read)
            drawn = j["drawn"].bool
        }

        fun short(c: Provider.Call): Provider.Call = if (c.output.isEmpty()) c.copy(output = "Stopped by the user.", failed = true) else if (c.output.length > 3000) c.copy(output = c.output.take(3000) + "\n[the rest was left out]") else c
    }
}

@Stable class Chat(val id: String = UUID.randomUUID().toString(), title: String = "New chat", updated: Long = System.currentTimeMillis()) {
    var title by mutableStateOf(title)
        internal set
    var updated by mutableStateOf(updated)
        internal set
    var provider by mutableStateOf<String?>(null)
        internal set
    var model by mutableStateOf<String?>(null)
        internal set
    var messages by mutableStateOf<List<Message>>(emptyList())
        internal set
    /** Written while an answer was still coming; they go along when it is done. */
    var queued by mutableStateOf<List<Outgoing>>(emptyList())
        internal set
    /** A tool wants to do something that cannot be undone. */
    var asks by mutableStateOf<ToolAsk?>(null)
        internal set
    /** Goes up with every message: the reader wants to see it. */
    var sends by mutableStateOf(0)
        internal set
    internal var answering: Job? = null

    val busy: Boolean get() = messages.lastOrNull()?.live == true
    fun keep(): Json = some("id" to id, "title" to title, "updated" to updated, "provider" to provider, "model" to model, "messages" to messages.map { it.keep() })

    companion object {
        fun read(j: Json): Chat? = Chat(j["id"].string ?: return null, j["title"].string ?: "Chat", j["updated"].long ?: 0).apply {
            provider = j["provider"].string
            model = j["model"].string
            messages = j["messages"].array.map(Message::read)
        }
    }
}

/** A model that runs on this phone, as far as a chat has to know of it (Local.kt). */
interface OnPhone {
    val names: List<String>
    fun answer(name: String, turns: List<Provider.Turn>, instructions: String, thinking: Provider.Thinking, tools: List<Provider.Offer>): Flow<Provider.Piece>
}

@Stable class Chats(files: File, private val seal: Seal, val tools: ToolBox, val keep: Keep, private val scope: CoroutineScope, private val onPhone: OnPhone? = null, private val say: (String) -> Unit) {
    var all by mutableStateOf<List<Chat>>(emptyList())
        private set
    var loaded by mutableStateOf(false)
        private set
    var providers by mutableStateOf<List<Provider>>(emptyList())
        private set
    /** What a new chat starts with: what was used last. */
    var provider by mutableStateOf<String?>(null)
        private set
    var model by mutableStateOf<String?>(null)
        private set

    private var words by mutableStateOf("")
    var instructions: String
        get() = words
        set(v) { if (v != words) { words = v; saveSettings() } }
    private var level by mutableStateOf(Provider.Thinking.medium)
    var thinking: Provider.Thinking
        get() = level
        set(v) { if (v != level) { level = v; saveSettings() } }
    private var levelHere by mutableStateOf(Provider.Thinking.off)
    /** The same for a model on this phone: thinking takes it long, so it does not unless it is asked to. */
    var thinkingHere: Provider.Thinking
        get() = levelHere
        set(v) { if (v != levelHere) { levelHere = v; saveSettings() } }
    private var speech by mutableStateOf(VoiceSettings())
    var voice: VoiceSettings
        get() = speech
        set(v) { if (v != speech) { speech = v; saveSettings() } }

    /** How each model wants to be asked for its thoughts, as far as that was found out. */
    private var ways: Map<String, Provider.Way> = emptyMap()

    /** Everything that can answer: the services, and what is on this phone. */
    val sources: List<Provider> get() = providers + (onPhone?.names?.takeIf { it.isNotEmpty() }?.let { listOf(Provider(Provider.PHONE, "On this phone", models = it)) } ?: emptyList())

    private val folder = File(files, "Chats")
    private val settings = File(files, "services.sealed")

    /** Asked before a service is used: from Android 17 on the own network needs the permission of the user. */
    var mayReach: suspend (String) -> Boolean = { true }

    init { tools.changed = { if (loaded) saveSettings() } }

    /** Read the services, and what was said before. A chat that cannot be read is left alone. */
    suspend fun load() {
        val s = withContext(Dispatchers.IO) {
            // The Keystore may be busy for a moment. What can never be opened again is put aside, and the chats are there all the same.
            for (i in 0 until 4) {
                if (!settings.exists()) break
                try { if (seal.there) return@withContext Json.parse(seal.open(settings.readBytes()).decodeToString()) } catch (_: Exception) {}
                if (i < 3) delay(300) else settings.renameTo(File(settings.path + ".lost"))
            }
            null
        }
        if (s != null) take(s)
        loaded = true
        takeChats()
    }

    private fun take(s: Json) {
        providers = s["providers"].array.mapNotNull(Provider::read)
        provider = s["provider"].string
        model = s["model"].string
        words = s["instructions"].string ?: ""
        fun level(k: String, or: Provider.Thinking) = Provider.Thinking.entries.find { it.name == s[k].string } ?: or
        level = level("thinking", Provider.Thinking.medium)
        levelHere = level("thinkingHere", Provider.Thinking.off)
        ways = s["ways"].fields.mapNotNull { (k, v) -> Provider.Way.entries.find { it.name == v.string }?.let { k to it } }.toMap()
        speech = VoiceSettings.read(s["voice"])
        tools.take(ToolSettings.read(s["tools"]))
    }

    private fun settingsNow() = some(
        "providers" to providers.map { it.json() }, "provider" to provider, "model" to model, "instructions" to words, "thinking" to level.name, "thinkingHere" to levelHere.name, "ways" to ways.mapValues { it.value.name }, "voice" to speech.json(), "tools" to tools.settings.json(),
    )

    private fun saveSettings() {
        if (!loaded) return
        val d = settingsNow().write().toByteArray()
        try { writeWhole(settings, seal.close(d)) } catch (_: Exception) { return say("The settings could not be saved.") }
        keep.seal("services", d)
    }

    /** The chats in the folder, as far as they are not known. */
    private suspend fun takeChats() {
        val kept = withContext(Dispatchers.IO) {
            (folder.listFiles() ?: emptyArray()).mapNotNull { f ->
                try { Chat.read(Json.parse(File(f, "chat.json").readText()))?.takeIf { it.id == f.name } } catch (_: IOException) { null } catch (_: Failure) { null }
            }
        }
        val have = all.mapTo(HashSet()) { it.id }
        all = (all + kept.filter { it.id !in have }).sortedByDescending { it.updated }
    }

    // ---- services ---------------------------------------------------------------------------------------

    fun provider(id: String?): Provider? = sources.find { it.id == id }

    /** What answers in this chat; in a new one, what was used last. */
    fun choice(c: Chat): Pair<Provider, String>? {
        for ((p, m) in listOf(c.provider to c.model, provider to model)) { val x = provider(p); if (x != null && !m.isNullOrEmpty()) return x to m }
        // With one model there is nothing to choose.
        return sources.singleOrNull()?.let { s -> s.all.singleOrNull()?.let { s to it } }
    }

    fun choose(p: Provider, m: String, c: Chat?) {
        provider = p.id
        model = m
        saveSettings()
        if (c == null) return
        c.provider = p.id
        c.model = m
        if (c.messages.isNotEmpty()) save(c)
    }

    fun put(p: Provider) {
        providers = if (providers.any { it.id == p.id }) providers.map { if (it.id == p.id) p else it } else providers + p
        saveSettings()
    }

    fun remove(p: Provider) {
        providers = providers.filter { it.id != p.id }
        if (provider == p.id) {
            provider = null
            model = null
        }
        saveSettings()
    }

    // ---- chats --------------------------------------------------------------------------------------------

    fun photo(name: String, c: Chat) = File(File(folder, c.id), name)

    private fun save(c: Chat) {
        val d = c.keep().write().toByteArray()
        try { writeWhole(File(File(folder, c.id), "chat.json"), d) } catch (_: IOException) { return say("This chat could not be saved.") }
        keepCopy(c, d)
    }

    private fun keepCopy(c: Chat, d: ByteArray) {
        if (!keep.chosen) return
        keep.write("Chats/${c.id}/chat.json", d)
        for (p in c.messages.flatMap { m -> m.photos + m.steps.mapNotNull { it.picture } }) keep.copy(photo(p, c), "Chats/${c.id}/$p")
    }

    class Came(val chats: Int, val services: Int)

    /** The user has opened a folder that stays when the app is deleted: first everything that is in it comes here, then everything that is here goes there. Says what came. */
    suspend fun bringTogether(): Came {
        keep.settle()
        val had = all.size to providers.size
        keep.unseal("services")?.let { Json.orNull(it.decodeToString()) }?.let { s ->
            if (providers.isEmpty() && tools.settings == ToolSettings()) take(s) else providers = providers + s["providers"].array.mapNotNull(Provider::read).filter { p -> providers.none { it.id == p.id } }
        }
        val known = all.mapTo(HashSet()) { it.id }
        withContext(Dispatchers.IO) { keep.fetch("Chats", folder, known) }
        takeChats()
        copyAll()
        return Came(all.size - had.first, providers.size - had.second)
    }

    private fun copyAll() {
        saveSettings()
        for (c in all) keepCopy(c, c.keep().write().toByteArray())
    }

    /** The folder can be reached again. What is in the app is newer than what is there. */
    fun folderIsBack() = keep.catchUp(::copyAll)

    /** The app is left: Android may end it before an answer is done. What is there of it stays. */
    fun went() { for (c in all) if (c.busy) save(c) }

    fun rename(c: Chat, title: String) {
        val t = title.trim()
        if (t.isEmpty() || t == c.title) return
        c.title = t.take(100)
        save(c)
    }

    fun delete(c: Chat) {
        stop(c)
        c.queued = emptyList()
        all = all.filter { it !== c }
        File(folder, c.id).deleteRecursively()
        keep.remove("Chats/${c.id}")
    }

    // ---- talking ---------------------------------------------------------------------------------------------

    /** False: nothing was sent, and the message belongs back into the field. */
    fun send(m: Outgoing, c: Chat): Boolean {
        if (c.busy) {
            c.queued = c.queued + m
            c.sends++
            return true
        }
        if (!add(m, c)) return false
        reply(c)
        return true
    }

    /** Only a picture, without a model that talks: what was written is what is drawn. */
    fun sendPicture(m: Outgoing, c: Chat): Boolean {
        if (c.busy) {
            say("Wait until this answer is done, or stop it.")
            return false
        }
        if (!add(m, c, any = true)) return false
        draw(m.text, c)
        return true
    }

    private fun toTheTop(c: Chat) {
        c.sends++
        c.updated = System.currentTimeMillis()
        all = listOf(c) + all.filter { it !== c }
        save(c)
    }

    private fun draw(words: String, c: Chat) {
        val step = Step(0, call = Provider.Call(callId(), "make_picture", obj("prompt" to words).write())).apply { going = true }
        val answer = Message(false).apply { drawn = true; live = true; steps = listOf(step) }
        c.messages = c.messages + answer
        toTheTop(c)
        c.answering = scope.launch {
            run(step, c)
            ensureActive()
            if (step.call?.failed == true) answer.error = step.call?.output
            answer.live = false
            if (c in all) save(c)
            next(c)
        }
    }

    /** Do not wait for the end of the answer: it ends here, and what was waiting is sent. */
    fun sendNow(c: Chat) {
        stop(c)
        next(c)
    }

    /** Everything that waited, as messages of their own with one answer. */
    private fun next(c: Chat) {
        val waiting = c.queued
        if (waiting.isEmpty()) return
        c.queued = emptyList()
        waiting.forEachIndexed { i, m ->
            if (!add(m, c)) {
                c.queued = waiting.drop(i)
                return
            }
        }
        reply(c)
    }

    /** Stop the answer; what was waiting goes back into the field. */
    fun interrupt(c: Chat): Outgoing? {
        stop(c)
        return takeBack(c)
    }

    fun takeBack(c: Chat): Outgoing? {
        val q = c.queued
        if (q.isEmpty()) return null
        c.queued = emptyList()
        return Outgoing(q.map { it.text }.filter { it.isNotEmpty() }.joinToString("\n"), q.flatMap { it.images }.take(Draft.MOST))
    }

    private fun add(m: Outgoing, c: Chat, any: Boolean = false): Boolean {
        if (!any && choice(c) == null) {
            say("Choose a model first.")
            return false
        }
        val new = Message(true, m.text)
        try {
            for (p in m.images) writeWhole(photo("${p.id}.jpg", c), p.jpeg)
            new.photos = m.images.map { "${it.id}.jpg" }
        } catch (_: IOException) {
            say("The photo could not be saved.")
            return false
        }
        if (c.messages.isEmpty()) c.title = title(m.text)
        c.messages = c.messages + new
        return true
    }

    /** Answer the last message of the user, in place of whatever came after it. */
    fun reply(c: Chat) {
        val last = c.messages.indexOfLast { it.user }
        if (last >= 0 && c.messages.last().drawn) {
            // The same picture once more, and not a talk about it.
            stop(c)
            cut(c, last + 1)
            return draw(c.messages[last].text, c)
        }
        val (p, model) = choice(c) ?: return say("Choose a model first.")
        if (last < 0) return
        stop(c)
        cut(c, last + 1)
        c.provider = p.id
        c.model = model
        toTheTop(c)
        val turns = turns(c, !p.onPhone && tools.offers.isNotEmpty(), p.onPhone && tools.settings.on && tools.has(Kit.memory))
        val answer = Message(false).apply { this.model = model; live = true }
        c.messages = c.messages + answer
        c.answering = scope.launch {
            try { write(answer, c, p, model, turns) } catch (e: CancellationException) { throw e } catch (e: Exception) { answer.error = said(e) }
            ensureActive()
            answer.live = false
            if (c in all) save(c)
            next(c)
        }
    }

    private suspend fun write(answer: Message, c: Chat, p: Provider, model: String, turns: List<Said>) {
        if (!p.onPhone && !mayReach(p.address)) throw Failure("${p.name} is in your own network, and coding is not allowed to use it. Allow it: Settings of Android, Apps, coding, Permissions, Nearby devices.")
        val level = if (p.onPhone) thinkingHere else thinking
        val key = "${p.id} $model ${level == Provider.Thinking.off}"
        var order = if (p.onPhone) listOf(Provider.Way.plain) else p.ways(level)
        ways[key]?.takeIf { it in order }?.let { w -> order = listOf(w) + order.filter { it != w } }

        // What came is shown some 25 times a second, however small the pieces are.
        val text = StringBuilder()
        val thought = StringBuilder()
        var cut = false
        var shown = System.nanoTime()
        fun show() {
            if (text.isNotEmpty() && answer.text.isEmpty() && answer.seconds == null && (answer.thinking.isNotEmpty() || thought.isNotEmpty())) answer.seconds = (System.currentTimeMillis() - answer.since) / 1000.0
            if (thought.isNotEmpty()) answer.thinking += thought.toString()
            if (text.isNotEmpty()) answer.text += text.toString()
            text.clear()
            thought.clear()
            shown = System.nanoTime()
        }

        val done = ArrayList<Provider.Round>()
        var offers = if (p.onPhone) tools.offersHere else tools.offers
        val extra = if (offers.isEmpty()) "" else if (p.onPhone) tools.wordsHere(c.messages.filter { it.user }.map { it.date to it.text }) else tools.words
        val system = listOf(instructions, extra).filter { it.isNotEmpty() }.joinToString("\n\n")
        try {
            for (round in 0 until MOST_ROUNDS) {
                val calls = java.util.TreeMap<Int, Provider.Call>()
                var signature: String? = null
                // Asked in every way that is known, first with the tools and then without.
                val tries = order.map { it to true } + if (offers.isNotEmpty() && done.isEmpty() && !p.onPhone) order.map { it to false } else emptyList()
                for ((i, t) in tries.withIndex()) {
                    val (way, armed) = t
                    try {
                        val now = turns + if (done.isEmpty()) emptyList() else listOf(Said(false, "", emptyList(), done.toList()))
                        val given = if (armed) offers else emptyList()
                        val asked = withContext(Dispatchers.IO) { now.filter { it.text.isNotEmpty() || it.photos.isNotEmpty() || it.rounds.isNotEmpty() }.map { s -> Provider.Turn(s.user, s.text, s.photos.mapNotNull { f -> if (p.onPhone) ByteArray(0) else if (f.exists()) f.readBytes() else null }, s.rounds) } }
                        val pieces = if (p.onPhone) onPhone!!.answer(model, asked, system, level, given) else p.answer(withContext(Dispatchers.Default) { p.body(model, if (armed) system else instructions, asked, level, way, given) })
                        pieces.collect { piece ->
                            when (piece) {
                                is Provider.Piece.Text -> text.append(piece.text)
                                is Provider.Piece.Thought -> thought.append(piece.text)
                                is Provider.Piece.Signature -> signature = (signature ?: "") + piece.text
                                is Provider.Piece.Part -> {
                                    val had = calls[piece.at] ?: Provider.Call("", "", "")
                                    calls[piece.at] = had.copy(id = piece.id ?: had.id, name = piece.name ?: had.name, input = had.input + piece.input)
                                }
                                Provider.Piece.Cut -> cut = true
                            }
                            if (System.nanoTime() - shown > 40_000_000) show()
                        }
                        if (!p.onPhone && ways[key] != way) {
                            ways = ways + (key to way)
                            saveSettings()
                        }
                        if (!armed) offers = emptyList()
                        order = listOf(way)
                        break
                    } catch (e: Provider.Refused) {
                        // Not in this way; the next one asks for less.
                        if (e.code !in setOf(400, 404, 422) || i == tries.size - 1) throw e
                    }
                }
                show()
                if (calls.isEmpty() || cut) break
                val wanted = calls.values.map { it.copy(id = it.id.ifEmpty(::callId), input = it.input.ifEmpty { "{}" }) }
                val (words, thoughts) = answer.text to answer.thinking
                val steps = wanted.map { Step(round, call = it).apply { going = true } }
                val before = ArrayList<Step>()
                if (thoughts.isNotEmpty()) before += Step(round, thought = thoughts, seconds = answer.seconds ?: ((System.currentTimeMillis() - answer.since) / 1000.0))
                if (words.isNotEmpty()) before += Step(round, text = words)
                answer.steps = answer.steps + before + steps
                answer.text = ""
                answer.thinking = ""
                answer.seconds = null
                run(steps, c)
                answer.since = System.currentTimeMillis()
                // The one on this phone gets what it will see of it later too: then it need not read it again.
                done += Provider.Round(words, steps.mapNotNull { it.call }.map { if (p.onPhone) Message.short(it) else it }, thoughts, signature)
                if (c in all) save(c)
                if (round == MOST_ROUNDS - 1) answer.error = "It has used tools $MOST_ROUNDS times without coming to an end. Write to it to go on."
            }
            if (cut) answer.error = "The answer is longer than ${if (p.onPhone) "this model can write" else "the service allows"}, and ends here."
        } catch (e: CancellationException) { throw e } catch (e: Exception) {
            show()
            throw e
        }
    }

    /** All calls of one go at the same time; only what has to be asked for waits for its turn. */
    private suspend fun run(steps: List<Step>, c: Chat) {
        val ask = ArrayList<Pair<Step, String>>()
        coroutineScope {
            for (s in steps) {
                val q = tools.question(s.call ?: continue)
                if (q != null) ask += s to q else launch { run(s, c) }
            }
        }
        for ((s, q) in ask) {
            val call = s.call ?: continue
            val answer = CompletableDeferred<Boolean>()
            c.asks = ToolAsk(q, tools.detail(call), tools.button(call)) { answer.complete(it) }
            val yes = try { answer.await() } finally { c.asks = null }
            if (yes) run(s, c) else end(s, ToolResult("The user said no to this. Do not try it again unless they ask for it.", failed = true))
        }
    }

    private suspend fun run(s: Step, c: Chat) {
        var r = tools.run(s.call ?: return)
        r.picture?.let { d ->
            val name = "${UUID.randomUUID()}.jpg"
            try {
                withContext(Dispatchers.IO) { writeWhole(photo(name, c), d) }
                s.picture = name
            } catch (_: IOException) { r = ToolResult("The picture was made, but could not be saved on the phone.", failed = true) }
        }
        end(s, r)
    }

    private fun end(s: Step, r: ToolResult) {
        s.call = s.call?.copy(output = r.text, failed = r.failed)
        s.widget = r.widget
        s.seconds = (System.currentTimeMillis() - s.date) / 1000.0
        s.going = false
    }

    private class Said(val user: Boolean, val text: String, val photos: List<File>, val rounds: List<Provider.Round>)

    /**
     * With tools a model has to know what time it is. Every message says when it was sent, if some time has passed since the
     * one before: that never changes afterwards, and services can go on from what they have read already.
     */
    private fun turns(c: Chat, times: Boolean, hints: Boolean): List<Said> {
        var last = 0L
        return c.messages.map { m ->
            var text = m.text
            if (times && m.user && m.date - last > 600_000) {
                text = "[${ToolBox.moment(m.date)}]\n$text"
                last = m.date
            }
            // The small one on this phone takes "remember this" for this conversation only, and says that it is done.
            if (hints && m.user) {
                if (Regex("(?i)(^|\\W)запомни").containsMatchIn(m.text)) text += "\n[Это нужно сохранить для следующих чатов: вызови remember.]" else if (Regex("(?i)\\bremember( that| this|:)").containsMatchIn(m.text)) text += "\n[The user wants this kept for later chats: call remember.]"
            }
            Said(m.user, text, m.photos.map { photo(it, c) }, m.rounds)
        }
    }

    fun stop(c: Chat) {
        c.answering?.cancel()
        c.answering = null
        val last = c.messages.lastOrNull()?.takeIf { it.live } ?: return
        last.live = false
        for (s in last.steps) if (s.going) end(s, ToolResult("Stopped by the user.", failed = true))
        c.asks = null
        // Stopped before anything was said.
        if (last.text.isEmpty() && last.thinking.isEmpty() && last.steps.isEmpty()) c.messages = c.messages.dropLast(1)
        if (c in all) save(c)
    }

    private fun cut(c: Chat, from: Int) {
        for (gone in c.messages.drop(from)) for (p in gone.photos + gone.steps.mapNotNull { it.picture }) photo(p, c).delete()
        c.messages = c.messages.take(from)
    }

    /** Take back a message and all that came after it, to write it anew. */
    fun edit(m: Message, c: Chat): Outgoing? {
        val i = c.messages.indexOfFirst { it === m }
        if (i < 0) return null
        stop(c)
        val back = Outgoing(m.text, m.photos.mapNotNull { p -> photo(p, c).takeIf { it.exists() }?.let { Photo(it.readBytes()) } })
        cut(c, i)
        if (c.messages.isEmpty()) delete(c) else save(c)
        return back
    }

    fun find(words: String): List<Chat> {
        val w = words.lowercase().split(' ').filter { it.isNotEmpty() }
        return all.filter { c -> w.all { x -> c.title.lowercase().contains(x) || c.messages.any { it.words.lowercase().contains(x) } } }
    }

    companion object {
        private const val MOST_ROUNDS = 40

        fun title(text: String): String {
            val line = text.lineSequence().map { it.trim() }.firstOrNull { it.isNotEmpty() } ?: ""
            if (line.length <= 60) return line.ifEmpty { "Photo" }
            val cut = line.take(60)
            return (if (' ' in cut) cut.substringBeforeLast(' ') else cut) + "…"
        }
    }
}
