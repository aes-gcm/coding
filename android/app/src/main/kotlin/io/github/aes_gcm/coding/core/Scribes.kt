// Who writes down what the microphone hears. All of them but the first get mono, 16 kHz, 16 bit.
//
//   this phone    Android's own speech recognition, on the phone where it can; it listens by itself
//   ElevenLabs    live, with a key of one's own (as src/voice/elevenlabs.ts does it)
//   OpenAI        or any service with the same request; the whole recording at the end
//   the computer  with its own speech-to-text, key and proxy (/voice there; src/remote/dictation.ts)
package io.github.aes_gcm.coding.core

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

data class VoiceSettings(
    val service: Service = Service.automatic,
    /** As in "ru" or "en-US"; empty: found out. */
    val language: String = "",
    val elevenKey: String = "", val openaiAddress: String = "https://api.openai.com/v1", val openaiKey: String = "", val openaiModel: String = "",
) {
    enum class Service(val title: String, val about: String) {
        automatic("Automatic", "Your computer when it is connected, otherwise this phone"),
        phone("This phone", "Android's own dictation. Free, and without a key"),
        elevenlabs("ElevenLabs", "Very exact, and live. With your key"),
        openai("OpenAI, or one like it", "OpenAI, Groq and others, by address and key"),
        computer("My computer", "With the service that is set up in /voice there"),
    }

    fun json() = obj("service" to service.name, "language" to language, "elevenKey" to elevenKey, "openaiAddress" to openaiAddress, "openaiKey" to openaiKey, "openaiModel" to openaiModel)

    fun scribe(hosts: List<Host>, context: Context?): Scribe {
        val ready = hosts.filter { it.phase == Host.Phase.Ready }
        return when (service) {
            Service.automatic -> if (ready.isEmpty()) PhoneScribe(context, language) else FirstOf(listOf(ComputerScribe(ready), PhoneScribe(context, language)))
            Service.phone -> PhoneScribe(context, language)
            Service.elevenlabs -> if (elevenKey.isEmpty()) throw Failure("The key for ElevenLabs is missing: Settings, Voice.") else ElevenScribe(elevenKey, language)
            Service.openai -> if (openaiAddress.isEmpty()) throw Failure("The address of the speech service is missing: Settings, Voice.") else OpenAIScribe(Provider(address = openaiAddress, key = openaiKey), openaiModel, language)
            Service.computer -> if (ready.isEmpty()) throw Failure(if (hosts.isEmpty()) "No computer is linked. Choose another service in Settings, Voice." else "Your computer is not connected right now. Settings, Voice has other services.") else ComputerScribe(ready)
        }
    }

    companion object {
        fun read(j: Json) = VoiceSettings(Service.entries.find { it.name == j["service"].string } ?: Service.automatic, j["language"].string ?: "", j["elevenKey"].string ?: "", j["openaiAddress"].string ?: "https://api.openai.com/v1", j["openaiKey"].string ?: "", j["openaiModel"].string ?: "")
    }
}

interface Scribe {
    interface On {
        /** Everything said so far. */
        fun text(all: String)
        fun end()
        /** How loud it is, from one that listens by itself. */
        fun level(l: Double)
        /** One that listens by itself is about to begin. */
        fun giveMicrophone()
    }
    /** It listens by itself, and gets no sound from us. */
    val hears: Boolean get() = false
    suspend fun begin(on: On)
    /** Comes also before `begin` is through. */
    fun take(pcm: ByteArray)
    /** The whole text. `all`: the whole recording, for a service that lost some of it. */
    suspend fun finish(all: ByteArray): String
    fun cancel()
}

/** The first one that can. */
class FirstOf(private val all: List<Scribe>) : Scribe {
    private var one: Scribe? = null
    private val early = ArrayList<ByteArray>()
    override val hears: Boolean get() = one?.hears == true

    override suspend fun begin(on: Scribe.On) {
        var first: Exception? = null
        for (s in all) try {
            if (s.hears) on.giveMicrophone()
            s.begin(on)
            one = s
            early.forEach(s::take)
            early.clear()
            return
        } catch (e: Failure) { first = first ?: e } catch (e: java.io.IOException) { first = first ?: e }
        throw first ?: Failure("Nobody can write this down right now.")
    }
    override fun take(pcm: ByteArray) { one?.take(pcm) ?: early.add(pcm) }
    override suspend fun finish(all: ByteArray): String = one?.finish(all) ?: ""
    override fun cancel() = all.forEach { it.cancel() }
}

// ---- this phone ------------------------------------------------------------------------------------

/** Android's recognition ends by itself after every pause; it is begun again until the user is done. */
class PhoneScribe(private val context: Context?, private val language: String) : Scribe {
    override val hears get() = true
    private var recognizer: SpeechRecognizer? = null
    private var done = ""
    private var part = ""
    private var ending: CompletableDeferred<Unit>? = null
    private var over = false
    private var empty = 0

    override suspend fun begin(on: Scribe.On) {
        val c = context
        if (c == null || !there(c)) throw Failure("This phone cannot write down speech. Choose another service in Settings, Voice.")
        val r = if (local(c)) SpeechRecognizer.createOnDeviceSpeechRecognizer(c) else SpeechRecognizer.createSpeechRecognizer(c)
        recognizer = r
        val ready = CompletableDeferred<Unit>()
        val ask = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM).putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, c.packageName)
        if (language.isNotEmpty()) ask.putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
        if (Build.VERSION.SDK_INT >= 33) ask.putExtra(RecognizerIntent.EXTRA_ENABLE_FORMATTING, RecognizerIntent.FORMATTING_OPTIMIZE_QUALITY)
        fun best(b: Bundle?) = b?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim() ?: ""
        fun show() = on.text(join(done, part))
        fun next() {
            if (over) return
            val e = ending
            if (e != null) { e.complete(Unit); return }
            r.startListening(ask)
        }
        r.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) { ready.complete(Unit); on.level(0.0) }
            override fun onBeginningOfSpeech() { empty = 0 }
            override fun onRmsChanged(rmsdB: Float) = on.level(((rmsdB + 2) / 12.0).coerceIn(0.0, 1.0))
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onEvent(type: Int, params: Bundle?) {}
            override fun onPartialResults(b: Bundle?) { best(b).takeIf { it.isNotEmpty() }?.let { part = it; show() } }
            override fun onResults(b: Bundle?) {
                done = join(done, best(b).ifEmpty { part })
                part = ""
                show()
                next()
            }
            override fun onError(code: Int) {
                // What was heard before a pause stays.
                done = join(done, part)
                part = ""
                val why = when (code) {
                    SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT, SpeechRecognizer.ERROR_CLIENT -> null
                    SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "Android's dictation needs the internet right now, and it is not there."
                    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "The microphone is not allowed. Allow it for coding in the settings of this phone."
                    SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED, SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> "Android's dictation does not have this language yet. Choose another one, or another service, in Settings, Voice."
                    else -> "Android's dictation did not work ($code). Settings, Voice has other services."
                }
                if (!ready.isCompleted && why != null) ready.completeExceptionally(Failure(why)) else if (why != null || ++empty > 20) { if (ending == null) on.end(); ending?.complete(Unit) } else next()
            }
        })
        r.startListening(ask)
        if (withTimeoutOrNull(8000) { ready.await() } == null) throw Failure("Android's dictation did not answer. Settings, Voice has other services.")
    }

    override fun take(pcm: ByteArray) {}

    override suspend fun finish(all: ByteArray): String {
        val e = CompletableDeferred<Unit>()
        ending = e
        recognizer?.stopListening()
        withTimeoutOrNull(4000) { e.await() }
        val text = join(done, part)
        cancel()
        return text
    }

    override fun cancel() {
        if (over) return
        over = true
        recognizer?.destroy()
        recognizer = null
    }

    companion object {
        fun local(c: Context) = SpeechRecognizer.isOnDeviceRecognitionAvailable(c)
        fun there(c: Context) = local(c) || SpeechRecognizer.isRecognitionAvailable(c)
        val languages = listOf("ar-EG", "bg-BG", "cs-CZ", "da-DK", "de-DE", "el-GR", "en-AU", "en-GB", "en-IN", "en-US", "es-ES", "es-US", "et-EE", "fi-FI", "fr-CA", "fr-FR", "he-IL", "hi-IN", "hr-HR", "hu-HU", "id-ID", "it-IT", "ja-JP", "kk-KZ", "ko-KR", "lt-LT", "lv-LV", "nb-NO", "nl-NL", "pl-PL", "pt-BR", "pt-PT", "ro-RO", "ru-RU", "sk-SK", "sl-SI", "sr-RS", "sv-SE", "th-TH", "tr-TR", "uk-UA", "vi-VN", "zh-CN", "zh-TW")

        /** Parts of a speech, with a space between them unless there is one, or a mark follows. */
        fun join(a: String, b: String): String = if (a.isEmpty() || b.isEmpty() || a.last().isWhitespace() || b.first().isWhitespace() || b.first() in ".,;:!?…)") a + b else "$a $b"
    }
}

// ---- the computer -------------------------------------------------------------------------------------

/** `hosts`: the one in front of the user first: another one may do it when that cannot. */
class ComputerScribe(private val hosts: List<Host>) : Scribe {
    private var host: Host? = null
    private var id = 0
    private var waiting = ByteArrayOutputStream()
    private var over = false
    private val scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + Dispatchers.Main.immediate)

    override suspend fun begin(on: Scribe.On) {
        begin(true, on)
        send(false)
    }

    private suspend fun begin(live: Boolean, on: Scribe.On?) {
        var first: Failure? = null
        for (h in host?.let(::listOf) ?: hosts) try {
            val i = h.request("voiceStart", obj("live" to live))["id"].int ?: throw Failure("The computer did not answer.")
            if (over) return leave(h, i)
            host = h
            id = i
            h.onVoice = { n, text, done -> if (n == id && !over && on != null) { on.text(text); if (done) on.end() } }
            return
        } catch (e: Failure) { first = first ?: e }
        throw first ?: Failure("Not connected right now.")
    }

    private fun leave(h: Host, id: Int) { scope.launch { quietly { h.request("voiceCancel", obj("id" to id)) } } }

    override fun take(pcm: ByteArray) {
        waiting.write(pcm)
        send(false)
    }

    private fun send(all: Boolean) {
        val h = host ?: return
        while (id != 0 && waiting.size() >= (if (all) 1 else PIECE)) {
            val d = waiting.toByteArray()
            val part = d.copyOf(minOf(d.size, BULK))
            waiting = ByteArrayOutputStream().apply { write(d, part.size, d.size - part.size) }
            val i = id
            // Started at once, so that the pieces go in their order.
            scope.launch {
                // Lost with the connection: the end sends everything once more.
                if (quietly { h.request("voiceAudio", obj("id" to i, "pcm" to part.b64)) } == null && id == i) id = 0
            }
        }
    }

    override suspend fun finish(all: ByteArray): String {
        val h = host ?: return ""
        try {
            if (id != 0) {
                send(true)
                try { return stop(h) } catch (e: Failure) {
                    // The computer said why: once more would not help. Unless the dictation went with the connection.
                    if (id != 0 && h.phase == Host.Phase.Ready && listOf("is over", "did not answer", "connection was lost").none { it in e.text }) throw e
                }
            }
            for (i in 0 until 100) { if (over || h.phase == Host.Phase.Ready || !h.known) break; delay(200) }
            if (over) return ""
            id = 0
            waiting = ByteArrayOutputStream().apply { write(all) }
            begin(false, null)
            send(true)
            return stop(h)
        } finally { cancel(false) }
    }

    private suspend fun stop(h: Host) = h.request("voiceStop", obj("id" to id))["text"].string ?: ""

    override fun cancel() = cancel(true)

    private fun cancel(tell: Boolean) {
        if (over) return
        over = true
        waiting.reset()
        host?.onVoice = null
        host?.let { if (tell && id != 0) leave(it, id) }
    }

    /** Sent about five times a second; and how much goes into one message when all of it is sent again. */
    private companion object { const val PIECE = 6400; const val BULK = 1_500_000 }
}

// ---- services, with a key of one's own ----------------------------------------------------------------------

object Upload {
    /** ElevenLabs sends those it does not serve to another page; following that would only fetch it. */
    val client: OkHttpClient = Http.keyed.newBuilder().apply { interceptors().removeAt(1) }.readTimeout(java.time.Duration.ofSeconds(90)).build()

    fun wav(pcm: ByteArray): ByteArray = ByteBuffer.allocate(44 + pcm.size).order(ByteOrder.LITTLE_ENDIAN).put("RIFF".toByteArray()).putInt(36 + pcm.size).put("WAVEfmt ".toByteArray())
        .putInt(16).putShort(1).putShort(1).putInt(16000).putInt(32000).putShort(2).putShort(16).put("data".toByteArray()).putInt(pcm.size).put(pcm).array()

    /** The whole recording in one request; the text of the answer. */
    suspend fun send(pcm: ByteArray, name: String, request: Request.Builder, fields: List<Pair<String, String>>): String {
        val b = MultipartBody.Builder().setType(MultipartBody.FORM)
        for ((k, v) in fields) b.addFormDataPart(k, v)
        b.addFormDataPart("file", "audio.wav", wav(pcm).toRequestBody("audio/wav".toMediaType()))
        return client.ask(request.post(b.build()).build()) { r ->
            val j = Json.orNull(r.body.string()) ?: Json.Null
            if (r.code != 200) throw Provider.Refused(r.code, words(name, r.code, j))
            (j["text"].string ?: "").trim()
        }
    }

    fun words(name: String, code: Int, j: Json): String {
        if (code in 300..399) return "$name is not available from this network. Turn on a VPN, or choose another service in Settings, Voice."
        val said = j["detail"]["message"].string ?: j["detail"].string ?: j["error"]["message"].string ?: j["error"].string ?: j["message"].string
        return "$name ${if (code == 401 || code == 403) "did not accept the key" else "answered $code"}." + (said?.let { " It says: ${it.take(300)}" } ?: "")
    }
}

/** Writes nothing before the end: the service gets the whole recording at once. */
class OpenAIScribe(private val provider: Provider, model: String, language: String) : Scribe {
    // The newest first: not every account has it.
    private val models = if (model.isBlank()) listOf("gpt-transcribe", "gpt-4o-mini-transcribe", "whisper-1") else listOf(model.trim())
    private val language = language.take(2)
    override suspend fun begin(on: Scribe.On) { provider.url("models") }
    override fun take(pcm: ByteArray) {}
    override fun cancel() {}

    override suspend fun finish(all: ByteArray): String {
        val r = provider.request("audio/transcriptions")
        val name = if (r.url.host == "api.openai.com") "OpenAI" else r.url.host
        for ((i, m) in models.withIndex()) {
            val f = listOf("model" to m, "response_format" to "json") + if (language.isEmpty()) emptyList() else listOf((if (m.startsWith("gpt-transcribe")) "languages[]" else "language") to language)
            try { return Upload.send(all, name, r.newBuilder(), f) } catch (e: Provider.Refused) {
                if (e.code !in 400..499 || e.code == 401 || i == models.size - 1 || !e.text.contains("model", ignoreCase = true)) throw e
            }
        }
        return ""
    }
}

/** Live over a socket. Should that fail, the whole recording goes in one request at the end. */
class ElevenScribe(key: String, language: String) : Scribe {
    private val key = key.trim()
    private val language = language.take(2)
    private var socket: WebSocket? = null
    private val committed = ArrayList<String>()
    private var partial = ""
    private var commits = 0
    private var early = ByteArray(0)
    private var unsent = ByteArray(0)
    private var broken = false
    private var refused = false
    private var ending = false
    private var opened = false
    private val scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + Dispatchers.Main.immediate)

    private val text get() = (committed + partial).filter { it.isNotEmpty() }.joinToString(" ")
    private fun request(url: HttpUrl) = try { Request.Builder().url(url).header("xi-api-key", key) } catch (_: IllegalArgumentException) { throw Failure("The key for ElevenLabs has signs in it that no key has. Copy it again: Settings, Voice.") }

    override suspend fun begin(on: Scribe.On) {
        socket = Upload.client.newBuilder().readTimeout(java.time.Duration.ZERO).build().newWebSocket(request(live(language)).build(), object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                val j = Json.orNull(text) ?: return
                scope.launch { heard(j); if (!ending) on.text(this@ElevenScribe.text) }
            }
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(1000, null); scope.launch { broken = true } }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) { scope.launch { broken = true } }
        })
        // It does not wait for the socket: a wrong key shows at the end, with words.
        opened = true
        send(early, false)
        early = ByteArray(0)
    }

    private fun heard(j: Json) {
        val said = (j["text"].string ?: "").trim()
        when (val kind = j["message_type"].string ?: "") {
            "session_started", "committed_transcript_with_timestamps" -> Unit
            "partial_transcript" -> if (said.isNotEmpty()) partial = said
            "committed_transcript" -> {
                if (said.isNotEmpty()) committed += said
                partial = ""
                commits++
            }
            // "There is nothing more": no failure when it answers the end.
            "commit_throttled", "insufficient_audio_activity" -> refused = ending
            else -> if (!j["error"].isNull || kind.endsWith("error") || kind in setOf("quota_exceeded", "rate_limited", "invalid_request")) broken = true
        }
    }

    override fun take(pcm: ByteArray) { if (opened) send(pcm, false) else early += pcm }

    private fun send(pcm: ByteArray, commit: Boolean) {
        unsent += pcm
        while (unsent.size >= 6400 || commit && unsent.isNotEmpty()) {
            val part = unsent.copyOf(minOf(8000, unsent.size))
            unsent = unsent.copyOfRange(part.size, unsent.size)
            say(part, false)
        }
        if (commit) say(ByteArray(0), true)
    }

    private fun say(pcm: ByteArray, commit: Boolean) { socket?.send(obj("message_type" to "input_audio_chunk", "audio_base_64" to pcm.b64, "commit" to commit, "sample_rate" to 16000).write()) }

    override suspend fun finish(all: ByteArray): String {
        try {
            ending = true
            val before = commits
            if (!broken) send(ByteArray(0), true)
            for (i in 0 until 120) { if (broken || refused || commits != before) break; delay(50) }
            if (!broken && (refused || commits > before)) return text
            // Not all of it got there.
            val models = listOf("scribe_v3", "scribe_v2")
            for ((i, m) in models.withIndex()) {
                val f = listOf("model_id" to m, "tag_audio_events" to "false", "no_verbatim" to "true") + TERMS.map { "keyterms" to it } + if (language.isEmpty()) emptyList() else listOf("language_code" to language)
                try { return Upload.send(all, "ElevenLabs", request("$base/v1/speech-to-text".toHttpUrl()), f) } catch (e: Provider.Refused) {
                    if (e.code !in 400..499 || e.code == 401 || i == models.size - 1 || !e.text.contains("model", ignoreCase = true)) throw e
                }
            }
            return text
        } finally { cancel() }
    }

    override fun cancel() {
        socket?.close(1000, null)
        socket = null
    }

    companion object {
        /** Tests put a stand-in here. */
        var base = "https://api.elevenlabs.io"

        /** Words to expect. Without them it writes "Cloud Code", and "SSA" for SSH. As in src/voice/terms.ts; it takes 100, of 1000 letters together. */
        val TERMS = listOf(
            "Claude Code", "Codex", "Cursor", "GitHub", "GitHub Actions", "GitLab", "git", "commit", "push", "pull request", "merge", "rebase", "branch", "main", "diff",
            "SSH", "API", "API key", "SDK", "CLI", "MCP", "URL", "JSON", "YAML", "SQL", "HTTP", "HTTPS", "WebSocket", "OAuth", "localhost", "endpoint", "webhook", "frontend", "backend", "middleware",
            "TypeScript", "JavaScript", "Python", "Rust", "Swift", "Node.js", "npm", "React", "Next.js", "useEffect", "Tailwind", "CSS", "HTML",
            "Docker", "Kubernetes", "Linux", "Ubuntu", "macOS", "iOS", "Xcode", "VS Code", "tmux", "Cloudflare", "Vercel", "Supabase", "Postgres", "Redis", "AWS",
            "LLM", "Claude", "Opus", "Sonnet", "GPT", "OpenAI", "Anthropic", "Gemini", "DeepSeek", "Kimi", "Qwen", "GLM", "Llama", "refactor", "deploy", "README",
        )

        fun live(language: String): HttpUrl {
            val u = "$base/v1/speech-to-text/realtime".toHttpUrl().newBuilder()
            // no_verbatim: without "er", "um" and false starts. multilang_mode: a sentence in two languages, each in its own script.
            for ((k, v) in listOf("model_id" to "scribe_v3_live", "audio_format" to "pcm_16000", "commit_strategy" to "manual", "no_verbatim" to "true", if (language.isEmpty()) "multilang_mode" to "true" else "language_code" to language)) u.addQueryParameter(k, v)
            for (t in TERMS) u.addQueryParameter("keyterms", t)
            return u.build()
        }
    }
}
