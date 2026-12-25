// Models that run on this phone: fetched when the user asks for it, in memory only while they answer.
//
//   Models/<id>.gguf     a model, whole and checked
//   Models/<id>.part     the same while it is being fetched, in pieces of 64 MB
//   Models/<id>.have     which pieces are there
//   Models/<id>.want     it was being fetched: it goes on when the app is there again
package io.github.aes_gcm.coding.core

import android.app.ActivityManager
import android.content.Context
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.buffer
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Request
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.util.concurrent.ConcurrentLinkedQueue

/** `id`: the name of its file. `name`: what people read, and what a chat remembers. */
data class LocalModel(val id: String, val name: String, val about: String, val address: String, val bytes: Long, val sha256: String) {
    companion object {
        /** More of them for an app of one's own: assets/own-models.json, which is not in the repository (docs/ANDROID.md). */
        fun all(context: Context?): List<LocalModel> = known + try {
            Json.parse(context?.assets?.open("own-models.json")?.use { it.readBytes().decodeToString() } ?: "[]").array.mapNotNull { m -> LocalModel(m["id"].string ?: return@mapNotNull null, m["name"].string ?: "", m["about"].string ?: "", m["address"].string ?: "", m["bytes"].long ?: 0, m["sha256"].string ?: "") }
        } catch (_: IOException) { emptyList() } catch (_: Failure) { emptyList() }

        /** Always one certain version of the file, the same ones as in the iPhone app (ios/App/Core/Local.swift). */
        val known = listOf(
            LocalModel("gemma-4-e2b", "Gemma 4 E2B", "By Google. For texts, translations and questions, in many languages.",
                "https://huggingface.co/google/gemma-4-E2B-it-qat-q4_0-gguf/resolve/675cff42a74c774d6cb76f76d8eacb49b48c9b93/gemma-4-E2B_q4_0-it.gguf", 3_349_516_256, "fa401b55b07ee70a54c6dae3903c783a6e65064312529ea57175cb5f8dec6634"),
            LocalModel("gemma-4-e2b-uncensored", "Gemma 4 E2B uncensored", "The same model without its refusals.",
                "https://huggingface.co/huihui-ai/Huihui-gemma-4-E2B-it-qat-q4_0-unquantized-abliterated-GGUF/resolve/e38a3cdcf55879424c971d0961ea70b82870b989/Huihui-gemma-4-E2B-it-qat-q4_0-unquantized-abliterated-Q4_K.gguf", 3_416_118_240, "6bc1f421ba870b01a2efbb6904a28bda0ae3ccde57b18eb5e9203c3db05effe9"),
        )
    }
}

@Stable class LocalModels(private val context: Context?, files: File, private val scope: CoroutineScope, val all: List<LocalModel> = LocalModel.all(context), private val piece: Long = 64L shl 20, private val engine: Engine = Engine()) : OnPhone {
    sealed interface State {
        data object None : State
        data class Loading(val got: Long) : State
        data class Paused(val got: Long) : State
        data object Checking : State
        data object Ready : State
        data class Failed(val why: String) : State
    }

    /** Whether this phone can run one at all. */
    val possible: Boolean get() = Engine.there
    private val folder = File(files, "Models")
    val states = mutableStateMapOf<String, State>()
    /** It is being put into memory. */
    var waking by mutableStateOf(false)
        private set
    private val loading = HashMap<String, Job>()
    private var awake: String? = null
    private var answers by mutableStateOf(0)
    /** The screen shall stay on in the middle of a long answer. */
    val busy: Boolean get() = answers > 0
    private var rest: Job? = null

    init {
        context?.let(Engine::begin)
        for (m in all) states[m.id] = if (file(m, "gguf").exists()) State.Ready else have(m).let { if (it.isEmpty()) State.None else if (it.size == pieces(m)) State.Checking else State.Paused(it.size * piece) }
    }

    val ready: List<LocalModel> get() = all.filter { states[it.id] == State.Ready }
    override val names: List<String> get() = if (possible) ready.map { it.name } else emptyList()
    fun state(m: LocalModel): State = states[m.id] ?: State.None
    /** Whether a part of it was fetched before. */
    fun begun(m: LocalModel): Boolean = have(m).isNotEmpty()
    val downloading: Boolean get() = states.values.any { it is State.Loading || it == State.Checking }
    /** In a few words, for the settings. */
    val summary: String get() = if (states.values.any { it is State.Loading }) "Downloading" else ready.joinToString(", ") { it.name }.ifEmpty { "No model yet" }

    private fun file(m: LocalModel, end: String) = File(folder, "${m.id}.$end")
    private fun have(m: LocalModel): Set<Int> = try { Json.parse(file(m, "have").readText()).array.mapNotNull { it.int }.toSet() } catch (_: IOException) { emptySet() } catch (_: Failure) { emptySet() }
    private fun pieces(m: LocalModel) = ((m.bytes + piece - 1) / piece).toInt()

    // ---- getting one -------------------------------------------------------------------------------------

    /** Go on with what was begun before. */
    fun start() {
        for (m in all) if (state(m) == State.Checking) check(m) else if (file(m, "want").exists() && state(m) != State.Ready) fetch(m)
    }

    fun fetch(m: LocalModel) {
        if (state(m) is State.Loading || state(m) == State.Checking || state(m) == State.Ready) return
        try {
            folder.mkdirs()
            val need = m.bytes - have(m).size * piece + 300_000_000
            val free = folder.usableSpace
            if (free < need) throw Failure("There is not enough room on this phone: it needs ${size(need)}, and ${size(maxOf(0, free))} are free.")
            if (!file(m, "part").exists()) {
                file(m, "have").delete()
                file(m, "part").createNewFile()
            }
            file(m, "want").createNewFile()
        } catch (e: Failure) { states[m.id] = State.Failed(e.text); return } catch (_: IOException) { states[m.id] = State.Failed("The model cannot be saved on this phone."); return }
        states[m.id] = State.Loading(have(m).size * piece)
        loading[m.id] = scope.launch {
            try { pull(m) } catch (e: CancellationException) { throw e } catch (e: Exception) {
                file(m, "want").delete()
                states[m.id] = State.Failed(if (e is Failure) e.text else if (Net.there()) "The connection was lost. Go on when it is better." else "There is no internet connection.")
                return@launch
            }
            check(m)
        }
    }

    /** A few pieces at a time, so that whole ones are there soon. */
    private suspend fun pull(m: LocalModel) = coroutineScope {
        val have = have(m).toHashSet()
        val wait = ConcurrentLinkedQueue((0 until pieces(m)).filter { it !in have })
        val coming = HashMap<Int, Long>()
        fun show() { if (state(m) is State.Loading) states[m.id] = State.Loading(minOf(m.bytes, have.size * piece + coming.values.sum())) }
        repeat(4) {
            launch {
                while (true) {
                    val i = wait.poll() ?: break
                    var tries = 0
                    while (true) try {
                        piece(m, i) { got -> scope.launch { coming[i] = got; show() } }
                        have += i
                        coming.remove(i)
                        withContext(Dispatchers.IO) { writeWhole(file(m, "have"), json(have.sorted()).write().toByteArray()) }
                        show()
                        break
                    } catch (e: IOException) { if (++tries > 11) throw e else { coming.remove(i); delay(minOf(20, 2 * tries) * 1000L) } } catch (e: Provider.Refused) { if (++tries > 11 || e.code in 400..428) throw Failure(e.text) else { coming.remove(i); delay(minOf(20, 2 * tries) * 1000L) } }
                }
            }
        }
    }

    private suspend fun piece(m: LocalModel, i: Int, tell: (Long) -> Unit) {
        val from = i * piece
        val to = minOf(m.bytes, from + piece)
        Http.open.newBuilder().callTimeout(java.time.Duration.ZERO).build().ask(Request.Builder().url(m.address).header("User-Agent", Http.AGENT).header("Range", "bytes=$from-${to - 1}").build()) { r ->
            if (r.code != 206) throw Provider.Refused(r.code, if (r.code == 429 || r.code >= 500) "The place it comes from is busy. Go on in a few minutes." else "The download was refused (${r.code}).")
            val source = r.body.source()
            val b = ByteBuffer.allocate(256 * 1024)
            RandomAccessFile(file(m, "part"), "rw").use { f ->
                var at = from
                var told = from
                while (at < to) {
                    currentCoroutineContext().ensureActive()
                    b.clear()
                    if (b.remaining() > to - at) b.limit((to - at).toInt())
                    if (source.read(b) < 0) throw IOException("cut off")
                    b.flip()
                    while (b.hasRemaining()) at += f.channel.write(b, at)
                    if (at - told > 1_000_000) { told = at; tell(at - from) }
                }
                f.channel.force(false)
            }
        }
    }

    /** Stop for now. The pieces that are whole are kept. */
    fun pause(m: LocalModel) {
        if (state(m) !is State.Loading) return
        loading.remove(m.id)?.cancel()
        file(m, "want").delete()
        states[m.id] = State.Paused(have(m).size * piece)
    }

    fun delete(m: LocalModel) {
        loading.remove(m.id)?.cancel()
        if (awake == m.id) sleepIfIdle()
        for (end in listOf("gguf", "part", "have", "want")) file(m, end).delete()
        states[m.id] = State.None
    }

    /** Whether it is really the file that was meant, byte by byte. */
    private fun check(m: LocalModel) {
        states[m.id] = State.Checking
        scope.launch {
            val why = withContext(Dispatchers.IO) {
                try { if (sum(file(m, "part")) != m.sha256) "The download was damaged. Try it again." else if (!file(m, "part").renameTo(file(m, "gguf"))) "The model cannot be saved on this phone." else null } catch (_: IOException) { "The model cannot be read on this phone." }
            }
            for (end in listOf("part", "have", "want")) file(m, end).delete()
            states[m.id] = if (why == null) State.Ready else State.Failed(why)
        }
    }

    // ---- talking to one ------------------------------------------------------------------------------------

    override fun answer(name: String, turns: List<Provider.Turn>, instructions: String, thinking: Provider.Thinking, tools: List<Provider.Offer>): Flow<Provider.Piece> = channelFlow {
        val m = ready.find { it.name == name } ?: throw Failure("$name is not on this phone any more. Choose another model.")
        val memory = ActivityManager.MemoryInfo().also { context?.getSystemService(ActivityManager::class.java)?.getMemoryInfo(it) }.totalMem
        if (memory in 1..m.bytes + 2_500_000_000) throw Failure("This phone does not have enough memory for this model: it has ${size(memory)}, and the model needs about ${size(m.bytes + 2_500_000_000)}.")
        val reins = Reins()
        rest?.cancel()
        answers++
        try {
            waking = awake != m.id
            engine.wake(file(m, "gguf"), if (memory > 9_000_000_000) 16384 else 8192)
            awake = m.id
            waking = false
            // How long it may think, in tokens: a phone writes some ten in a second.
            val thoughts = when (thinking) { Provider.Thinking.off -> null; Provider.Thinking.low -> 250; Provider.Thinking.medium -> 750; Provider.Thinking.high -> 2000 }
            // What is not wanted any more ends between two tokens, and never within one.
            whileWanted(reins::stop) { engine.answer(turns, instructions, thoughts, tools, reins) { trySend(it) } }
        } catch (e: Failure) {
            awake = null
            engine.sleep()
            throw e
        } finally {
            waking = false
            answers--
            // The next question often comes soon. After that it gives the memory back.
            if (answers == 0) rest = scope.launch {
                delay(120_000)
                sleepIfIdle()
            }
        }
    }.buffer(Channel.UNLIMITED).flowOn(Dispatchers.Main.immediate)

    fun sleepIfIdle() {
        if (answers > 0 || awake == null) return
        awake = null
        scope.launch { engine.sleep() }
    }

    companion object {
        fun size(b: Long): String = if (b >= 1_000_000_000) "%.2f GB".format(java.util.Locale.ENGLISH, b / 1e9) else "${b / 1_000_000} MB"

        fun sum(f: File): String = f.inputStream().use { s ->
            val d = MessageDigest.getInstance("SHA-256")
            val b = ByteArray(1 shl 20)
            while (true) { val n = s.read(b); if (n < 0) break; d.update(b, 0, n) }
            d.digest().joinToString("") { "%02x".format(it) }
        }
    }
}
