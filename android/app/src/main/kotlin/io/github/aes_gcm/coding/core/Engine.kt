// A model that runs on the phone itself, through llama.cpp (android/engine.sh fetches its sources, app/src/main/cpp speaks to it).
// Everything here happens on one thread, one thing after the other: a model in memory cannot do two things at once.
package io.github.aes_gcm.coding.core

import android.content.Context
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.CharBuffer
import java.nio.charset.CodingErrorAction
import java.util.UUID
import java.util.concurrent.Executors

/** Holds an answer that is being written. */
class Reins {
    @Volatile private var stopped = false
    fun stop() { stopped = true }
    /** False: it is over. */
    fun go() = !stopped
}

/** Bytes that become text as soon as whole letters are there: a letter may be spread over several tokens. */
class Letters {
    private var held = ByteArray(0)

    fun take(bytes: ByteArray): String {
        held += bytes
        // At most the last three bytes can be the beginning of a letter.
        for (cut in 0..minOf(3, held.size)) {
            val o = CharBuffer.allocate(held.size + 1)
            val d = Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
            if (d.decode(ByteBuffer.wrap(held, 0, held.size - cut), o, true).isError) continue
            held = held.copyOfRange(held.size - cut, held.size)
            return o.flip().toString()
        }
        return held.decodeToString().also { held = ByteArray(0) }
    }
}

/** How a family of models wants a conversation to be written down. */
class Script(
    private val first: String = "", private val begin: String, private val end: String, val model: String,
    /** In the instructions: that it shall think. */
    private val think: String = "",
    /** Before an answer, with and without thoughts; what ends the thoughts; and what we write when it thinks too long. */
    val thoughts: String, private val noThoughts: String, val thoughtsEnd: String, val enough: String,
    val heat: Float, val best: Int, val share: Float, val again: Float,
    /** Whether we know how it asks for tools. */
    val calls: Boolean = false,
) {
    /** `Marks` holds signs that only we may write; what a person or a model wrote stays plain text, whatever is in it. */
    sealed interface Part { val text: String }
    data class Marks(override val text: String) : Part
    data class Plain(override val text: String) : Part

    private fun turn(who: String, text: String, marks: String = "") = listOf(Marks("$begin$who\n$marks"), Plain(text.trim()), Marks(end))
    val over: String get() = end

    fun head(instructions: String, thinks: Boolean, tools: List<Provider.Offer> = emptyList()): List<Part> {
        val marks = if (thinks) think else ""
        if (tools.isEmpty()) return listOf(Marks(first)) + if (instructions.isEmpty() && marks.isEmpty()) emptyList() else turn("system", instructions, marks)
        return listOf(Marks(first), Marks("${begin}system\n$marks"), Plain(instructions)) + tools.flatMap(Gemma::offer) + Marks(end)
    }

    fun said(t: Provider.Turn): List<Part> {
        if (!t.user && t.rounds.isNotEmpty()) return listOf(Marks("$begin$model\n")) + done(t.rounds) + if (t.text.isEmpty()) emptyList() else listOf(Plain(t.text), Marks(end))
        // It gets words only.
        return turn(if (t.user) "user" else model, (if (t.photos.isEmpty()) "" else "[${if (t.photos.size == 1) "A photo" else "${t.photos.size} photos"} that you cannot see]\n") + t.text)
    }

    /** What it did and what came of it, in one go with what it says next. */
    private fun done(r: List<Provider.Round>) = r.flatMap { x -> (if (x.text.isEmpty()) emptyList() else listOf(Plain(x.text))) + if (calls) x.calls.flatMap(Gemma::call) + x.calls.flatMap(Gemma::result) else emptyList() }
    fun answer(thinks: Boolean): List<Part> = listOf(Marks("$begin$model\n" + if (thinks) thoughts else noThoughts))

    companion object {
        val qwen = Script(begin = "<|im_start|>", end = "<|im_end|>\n", model = "assistant", thoughts = "<think>\n", noThoughts = "<think>\n\n</think>\n\n", thoughtsEnd = "</think>",
            enough = "\n\nThat is enough thinking; now the answer.\n</think>\n\n", heat = 0.7f, best = 20, share = 0.8f, again = 1.05f)
        val gemma = Script("<bos>", "<|turn>", "<turn|>\n", "model", "<|think|>\n", "<|channel>thought\n", "", "<channel|>", "\nThat is enough thinking; now the answer.<channel|>", 1f, 64, 0.95f, 1f, calls = true)
        fun of(architecture: String): Script? = if (architecture.startsWith("gemma4")) gemma else if (architecture.startsWith("qwen")) qwen else null
    }
}

/** How the Gemma family writes tools down. Texts stand between signs of their own, so they can hold anything. */
object Gemma {
    private const val QUOTE = "<|\"|>"
    private fun text(s: String) = listOf(Script.Marks(QUOTE), Script.Plain(s), Script.Marks(QUOTE))
    private fun list(all: List<List<Script.Part>>, open: String, close: String): List<Script.Part> = listOf(Script.Plain(open)) + all.flatMapIndexed { i, x -> if (i == 0) x else listOf(Script.Plain(",")) + x } + Script.Plain(close)
    private fun value(j: Json): List<Script.Part> = when (j) {
        is Json.Str -> text(j.value)
        is Json.Arr -> list(j.value.map(::value), "[", "]")
        is Json.Obj -> list(j.value.toSortedMap().map { (k, v) -> listOf(Script.Plain("$k:")) + value(v) }, "{", "}")
        else -> listOf(Script.Plain(j.write()))
    }
    private fun field(j: Json): List<Script.Part> {
        val all = ArrayList<List<Script.Part>>()
        j["description"].string?.let { all += listOf(Script.Plain("description:")) + text(it) }
        if (j["enum"].array.isNotEmpty()) all += listOf(Script.Plain("enum:")) + value(j["enum"])
        all += listOf(Script.Plain("type:")) + text((j["type"].string ?: "string").uppercase())
        return list(all, "{", "}")
    }

    fun offer(t: Provider.Offer): List<Script.Part> {
        val fields = t.input["properties"].fields.toSortedMap().map { (k, v) -> listOf(Script.Plain("$k:")) + field(v) }
        val inside = ArrayList<List<Script.Part>>()
        if (fields.isNotEmpty()) inside += listOf(Script.Plain("properties:")) + list(fields, "{", "}")
        if (t.input["required"].array.isNotEmpty()) inside += listOf(Script.Plain("required:")) + value(t.input["required"])
        inside += listOf(Script.Plain("type:")) + text("OBJECT")
        return listOf(Script.Marks("<|tool>"), Script.Plain("declaration:${t.name}{description:")) + text(t.about) + Script.Plain(",parameters:") + list(inside, "{", "}") + Script.Plain("}") + Script.Marks("<tool|>")
    }
    fun call(c: Provider.Call): List<Script.Part> = listOf(Script.Marks("<|tool_call>"), Script.Plain("call:${c.name}")) + value(c.json) + Script.Marks("<tool_call|>")
    fun result(c: Provider.Call): List<Script.Part> = listOf(Script.Marks("<|tool_response>"), Script.Plain("response:${c.name}{value:")) + text(c.output) + Script.Plain("}") + Script.Marks("<tool_response|>")

    /**
     * "call:name{key:<|"|>text<|"|>,n:3}" as a name and JSON. Small models leave signs out now and then; what can be understood
     * is.
     */
    fun read(s: String): Pair<String, Json>? {
        val open = s.indexOf('{')
        if (open < 0) return null
        val name = s.take(open).replace("call:", "").trim()
        return if (name.isEmpty()) null else Reader(s.drop(open)).value()?.let { name to it }
    }

    private class Reader(private val s: String) {
        private var i = 0
        private fun blank() { while (i < s.length && s[i].isWhitespace()) i++ }
        private fun quoted(): String? {
            for (q in listOf(QUOTE, "\"")) if (s.startsWith(q, i)) {
                val from = i + q.length
                val end = s.indexOf(q, from)
                // Never closed: everything up to the end of the call.
                if (end < 0) { i = s.length; return s.substring(from).trim('}') }
                i = end + q.length
                return s.substring(from, end)
            }
            return null
        }

        fun value(): Json? {
            blank()
            quoted()?.let { return Json.Str(it) }
            val c = s.getOrNull(i)
            if (c == '{' || c == '[') {
                val close = if (c == '{') '}' else ']'
                val fields = LinkedHashMap<String, Json>()
                val all = ArrayList<Json>()
                i++
                while (true) {
                    blank()
                    val x = s.getOrNull(i)
                    if (x == ',') { i++; continue }
                    if (x == null || x == close) break
                    if (c == '{') {
                        val key = quoted() ?: s.indexOf(':', i).takeIf { it >= 0 }?.let { e -> s.substring(i, e).trim().also { i = e } } ?: return null
                        blank()
                        if (s.getOrNull(i) != ':') return null
                        i++
                        fields[key] = value() ?: return null
                    } else all += value() ?: return null
                }
                i++
                return if (c == '{') Json.Obj(fields) else Json.Arr(all)
            }
            val from = i
            while (i < s.length && s[i] !in ",}]") i++
            if (i == from) return null
            return when (val w = s.substring(from, i).trim()) { "true" -> Json.Bool(true); "false" -> Json.Bool(false); "null" -> Json.Null; else -> w.toDoubleOrNull()?.let(Json::Num) ?: Json.Str(w) }
        }
    }
}

/** llama.cpp, as far as it is needed (app/src/main/cpp/engine.cpp). A handle is 0 when something did not work. */
internal object Native {
    external fun begin(folder: String)
    external fun open(path: String, room: Int, batch: Int, threads: Int): Long
    external fun why(): String
    external fun close(h: Long)
    external fun architecture(h: Long): String
    external fun room(h: Long): Int
    external fun tokens(h: Long, text: ByteArray, marks: Boolean): IntArray
    external fun bytes(h: Long, token: Int, marks: Boolean): ByteArray
    external fun ends(h: Long, token: Int): Boolean
    external fun lasts(h: Long): IntArray
    external fun feed(h: Long, tokens: IntArray, from: Int): Boolean
    external fun clear(h: Long)
    external fun remember(h: Long): ByteArray?
    external fun rewind(h: Long, state: ByteArray, count: Int): Boolean
    external fun sampler(h: Long, again: Float, best: Int, share: Float, heat: Float, seed: Int, never: IntArray): Long
    external fun choose(h: Long, sampler: Long): Int
    external fun drop(sampler: Long)
}

class Engine {
    private val thread = Executors.newSingleThreadExecutor { Thread(null, it, "engine", 8L shl 20).apply { isDaemon = true } }.asCoroutineDispatcher()
    private var file: File? = null
    private var h = 0L
    private var script = Script.qwen
    /** What the model has read and written so far, … */
    private var read = IntArray(0)
    /** … and how it was after the last message of the user. Its memory cannot simply be cut there (part of it is one state that changes with every word), but it can be put back to that place: then only what is new has to be read. */
    private class Mark(val count: Int, val state: ByteArray)
    private var mark: Mark? = null

    /** `room`: how far back it remembers, in tokens. */
    suspend fun wake(f: File, room: Int) = withContext(thread) {
        if (file == f && h != 0L) return@withContext
        end()
        // As many as there are fast cores in most phones: more of them only wait for the slow ones.
        h = Native.open(f.path, room, MOST, (Runtime.getRuntime().availableProcessors() / 2).coerceIn(2, 4))
        if (h == 0L) throw Failure(if (Native.why() == "model") "The model could not be opened. Delete it in Settings and download it again." else "There is not enough free memory for this model right now.")
        script = Script.of(Native.architecture(h)) ?: run { end(); throw Failure("This app does not know how to talk to this model.") }
        file = f
    }

    /** Give the memory back. */
    suspend fun sleep() = withContext(thread) { end() }
    private fun end() {
        if (h != 0L) Native.close(h)
        h = 0
        file = null
        read = IntArray(0)
        mark = null
    }

    private fun tokens(parts: List<Script.Part>): IntArray = parts.fold(IntArray(0)) { a, p -> if (p.text.isEmpty()) a else a + Native.tokens(h, p.text.toByteArray(), p is Script.Marks) }

    /** Let it read. False: stopped on the way. */
    private fun feed(new: IntArray, reins: Reins): Boolean {
        for (from in new.indices step MOST) {
            if (!reins.go()) return false
            val part = new.copyOfRange(from, minOf(new.size, from + MOST))
            if (!Native.feed(h, part, read.size)) {
                forget()
                throw Failure("The model stopped working. Try again.")
            }
            read += part
        }
        return true
    }

    private fun forget() {
        Native.clear(h)
        read = IntArray(0)
        mark = null
    }

    private fun begins(all: IntArray, with: IntArray, n: Int = with.size): Boolean = all.size >= n && (0 until n).all { all[it] == with[it] }

    /** Make what it has read a beginning of `all`, and as much of it as possible. */
    private fun rewind(all: IntArray) {
        if (begins(all, read)) return
        val m = mark
        if (m != null && begins(all, read, m.count) && Native.rewind(h, m.state, m.count)) read = read.copyOf(m.count) else forget()
    }

    /** `thoughts`: how many tokens it may think before it answers; null for not at all. */
    suspend fun answer(turns: List<Provider.Turn>, instructions: String, thoughts: Int?, offers: List<Provider.Offer>, reins: Reins, out: (Provider.Piece) -> Unit) = withContext(thread) { write(turns, instructions, thoughts, offers, reins, out) }

    private fun write(turns: List<Provider.Turn>, instructions: String, thoughts: Int?, offers: List<Provider.Offer>, reins: Reins, out: (Provider.Piece) -> Unit) {
        if (!reins.go() || h == 0L) return
        // The oldest messages are left out when there is no room for all and an answer; several at once, so that the next answers begin
        // with the same ones and nothing has to be read again.
        val room = Native.room(h) - 1024 - (thoughts ?: 0)
        val tools = if (script.calls) offers else emptyList()
        val first = tokens(script.head(instructions, thoughts != null, tools))
        var said = turns.map { tokens(script.said(it)) }
        while (said.size > 1 && first.size + said.sumOf { it.size } > room) said = said.drop(minOf(8, said.size - 1))
        while (said.size > 1 && !turns[turns.size - said.size].user) said = said.drop(1)
        val all = said.fold(first) { a, x -> a + x }
        if (all.size > room) throw Failure("This is too long for the model on this phone. Send a shorter part of it.")

        rewind(all)
        if (read.size < all.size || read.isEmpty()) {
            if (!feed(all.copyOfRange(read.size, all.size), reins)) return
            mark = Native.remember(h)?.let { Mark(read.size, it) }
        }
        // After a tool it goes on in the middle of its answer.
        val goesOn = turns.lastOrNull()?.let { !it.user && it.rounds.isNotEmpty() && it.text.isEmpty() } ?: false
        if (!feed(tokens(if (goesOn) (if (thoughts != null) listOf(Script.Marks(script.thoughts)) else emptyList()) else script.answer(thoughts != null)), reins)) return

        val sampler = Native.sampler(h, script.again, script.best, script.share, if (tools.isEmpty()) script.heat else minOf(script.heat, 0.5f), (Math.random() * Int.MAX_VALUE).toInt(), IntArray(0))
        fun sign(s: String): Int = tokens(listOf(Script.Marks(s))).firstOrNull() ?: -1
        val end = sign(script.thoughtsEnd)
        val (callBegins, callEnds, resultBegins) = if (tools.isEmpty()) listOf(-1, -1, -1) else listOf(sign("<|tool_call>"), sign("<tool_call|>"), sign("<|tool_response>"))
        // After a tool it may not end without a word: the first one is chosen among those that say something.
        val talks = if (goesOn) Native.sampler(h, 1f, script.best, 0.9f, 0.7f, (Math.random() * Int.MAX_VALUE).toInt(), (Native.lasts(h) + resultBegins + sign(script.over)).filter { it >= 0 }.distinct().toIntArray()) else 0L
        try { speak(thoughts, tools, reins, out, sampler, talks, end, callBegins, callEnds, resultBegins, if ("channel" in script.thoughts) sign("<|channel>") else -1) } finally {
            Native.drop(sampler)
            if (talks != 0L) Native.drop(talks)
        }
    }

    private fun speak(thoughts: Int?, tools: List<Provider.Offer>, reins: Reins, out: (Provider.Piece) -> Unit, sampler: Long, talks: Long, end: Int, callBegins: Int, callEnds: Int, resultBegins: Int, thoughtBegins: Int) {
        var call: ByteArrayOutputStream? = null
        var asked = 0
        var most = thoughts ?: 0
        var skip = ""
        var thinking = thoughts != null
        var count = 0
        var letters = Letters()
        var begun = false
        var held = ""
        while (reins.go()) {
            val t = Native.choose(h, if (talks != 0L && !begun && held.isEmpty() && !thinking && call == null && count < 6) talks else sampler)
            // It thinks now and then without having been asked to.
            if (t == thoughtBegins && !thinking && call == null) {
                if (!feed(intArrayOf(t), reins)) return
                thinking = true
                most = 300
                count = 0
                letters = Letters()
                skip = "thought\n"
                continue
            }
            // It waits for what comes of its calls.
            val over = Native.ends(h, t) || t == resultBegins && asked > 0
            if (t == callBegins && call == null) {
                if (!feed(intArrayOf(t), reins)) return
                call = ByteArrayOutputStream()
                thinking = false
                continue
            }
            val c = call
            if (c != null) {
                if (over || t == callEnds || c.size() > 20_000) {
                    Gemma.read(c.toByteArray().decodeToString())?.let { (name, input) -> out(Provider.Piece.Part(asked++, "call_" + UUID.randomUUID().toString().take(12), name, input.write())) }
                    call = null
                    if (over || c.size() > 20_000) return
                } else c.write(Native.bytes(h, t, true))
                if (!feed(intArrayOf(t), reins)) return
                continue
            }
            if (thinking && (over || count >= most)) {
                if (!feed(tokens(listOf(Script.Marks(script.enough))), reins)) return
                thinking = false
                count = 0
                letters = Letters()
                continue
            }
            if (over) {
                if (held.isNotEmpty()) out(Provider.Piece.Text(held))
                return
            }
            if (count >= LONGEST || read.size >= Native.room(h) - 1) return out(Provider.Piece.Cut)
            if (!feed(intArrayOf(t), reins)) return
            count++
            if (thinking && t == end) {
                thinking = false
                count = 0
                letters = Letters()
                continue
            }
            var s = letters.take(Native.bytes(h, t, false))
            if (thinking) {
                // The name of the channel is no thought.
                while (skip.isNotEmpty() && s.isNotEmpty() && s[0] == skip[0]) { skip = skip.drop(1); s = s.drop(1) }
                if (s.isNotEmpty()) out(Provider.Piece.Thought(s))
                continue
            }
            if (!begun) {
                // Now and then it forgets the sign before a call, and writes "web_search{…" as if it were words.
                held = (held + s).trimStart()
                val names = tools.flatMap { listOf("${it.name}{", "call:${it.name}{") }
                // … or "remember: …", where there is only one thing to say.
                val short = tools.find { held.startsWith("${it.name}:") && it.input["required"].array.size == 1 }
                if (short != null) {
                    call = ByteArrayOutputStream().apply { write("call:${short.name}{${short.input["required"].strings.first()}:<|\"|>${held.drop(short.name.length + 1).trimStart()}".toByteArray()) }
                    held = ""
                    continue
                }
                if (names.any(held::startsWith)) {
                    call = ByteArrayOutputStream().apply { write(held.toByteArray()) }
                    held = ""
                    continue
                }
                if (held.isEmpty() || (names + tools.map { "${it.name}:" }).any { it.startsWith(held) }) continue
                s = held
                held = ""
            }
            if (s.isNotEmpty()) {
                begun = true
                out(Provider.Piece.Text(s))
            }
        }
    }

    companion object {
        private const val MOST = 512
        /** Longer answers of a small model go round in circles. */
        private const val LONGEST = 4096
        /** Built without llama.cpp, or on a phone of another kind: then nothing of it is shown. */
        var there = false
            private set

        fun begin(context: Context) {
            if (there) return
            there = try { System.loadLibrary("engine"); Native.begin(context.applicationInfo.nativeLibraryDir); true } catch (_: UnsatisfiedLinkError) { false }
        }
    }
}
