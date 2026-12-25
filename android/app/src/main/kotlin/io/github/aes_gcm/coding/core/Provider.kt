// The Chat half of the app: a service that answers, added by the user with its address and key. Two ways of talking are known,
// and nearly every service speaks one of them: OpenAI's chat completions, and Anthropic's messages.
package io.github.aes_gcm.coding.core

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.flow.flowOn
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.util.UUID

data class Provider(
    val id: String = UUID.randomUUID().toString(), val name: String = "", val format: Format = Format.openai, val address: String = "", val key: String = "",
    /** What it offers, as it said last. */
    val models: List<String> = emptyList(),
    /** Written by hand: not every service lists its models. */
    val own: List<String> = emptyList(),
) {
    enum class Format { openai, anthropic }

    val all: List<String> get() = (own + models).distinct()

    /** The same one when it was there already. */
    fun with(model: String): Provider {
        val m = model.trim()
        return if (m.isEmpty() || m in all) this else copy(own = own + m)
    }

    fun json(): Json = obj("id" to id, "name" to name, "format" to format.name, "address" to address, "key" to key, "models" to models, "own" to own)

    /** The address as it is written in a manual: with or without a slash, or with the name of the request at its end. */
    fun url(request: String): HttpUrl {
        val bad = Failure("This is not an address: $address")
        var a = address.trim()
        for (end in listOf("/", "/chat/completions", "/messages", "/models", "/")) if (a.lowercase() !in setOf("http://", "https://")) a = a.removeSuffix(end)
        if (a.isNotEmpty() && "://" !in a) a = "https://$a"
        val u = a.toHttpUrlOrNull() ?: throw bad
        // For Anthropic's way of talking the version is left out of the address, as its own libraries do it.
        val b = u.newBuilder()
        if (format == Format.anthropic && !Regex("v\\d+\\w*").matches(u.pathSegments.last())) b.addPathSegment("v1")
        return b.addPathSegments(request).build()
    }

    fun request(name: String, body: Json? = null): Request {
        val r = Request.Builder().url(url(name)).header("User-Agent", Http.AGENT)
        val key = key.trim()
        if (key.any { it.code < 32 || it.code > 126 }) throw Failure("The key has signs in it that no key has. Copy it again.")
        if (format == Format.anthropic) r.header("x-api-key", key).header("anthropic-version", "2023-06-01")
        // Services that only sound like Anthropic often want the key here.
        if (key.isNotEmpty() && (format == Format.openai || url(name).host != "api.anthropic.com")) r.header("Authorization", "Bearer $key")
        if (body != null) r.post(body.write().toRequestBody("application/json".toMediaType()))
        return r.build()
    }

    // ---- a request --------------------------------------------------------------------------------

    /** How much a model may think before it answers. */
    enum class Thinking(val tokens: Int) { off(0), low(3000), medium(10000), high(24000) }

    /** Services want to be asked for thoughts in different ways, and refuse what they do not know. The likely one first; what worked is remembered. */
    enum class Way { budget, adaptive, effort, router, toggle, plain, small }

    private val host: String get() = try { url("models").host } catch (_: Failure) { "" }

    fun ways(t: Thinking): List<Way> {
        if (format == Format.anthropic) return if (t == Thinking.off) listOf(Way.plain, Way.small) else if (host == "api.anthropic.com") listOf(Way.adaptive, Way.budget, Way.plain, Way.small) else listOf(Way.budget, Way.adaptive, Way.plain, Way.small)
        if (host.endsWith("openrouter.ai")) return listOf(Way.router, Way.plain)
        if (listOf("deepseek.com", "z.ai", "bigmodel.cn", "moonshot.ai", "moonshot.cn").any(host::endsWith)) return listOf(Way.toggle, Way.plain)
        return listOf(Way.effort, Way.plain)
    }

    /** `rounds`: what an answer did before its last words. */
    class Turn(val user: Boolean, val text: String, val photos: List<ByteArray> = emptyList(), val rounds: List<Round> = emptyList())

    /** Something the model wants done, and what came of it. `input` is JSON, as the model wrote it. */
    data class Call(val id: String, val name: String, val input: String, val output: String = "", val failed: Boolean = false) {
        val json: Json get() = Json.orNull(input) ?: obj()
        fun keep(): Json = obj("id" to id, "name" to name, "input" to input, "output" to output, "failed" to failed)
        companion object { fun read(j: Json): Call? = if (j.isNull) null else Call(j["id"].string ?: "", j["name"].string ?: "", j["input"].string ?: "", j["output"].string ?: "", j["failed"].bool) }
    }

    /**
     * One go of an answer that ended with calls instead of an end.
     * `thinking`, `signature`: what it thought. Some services want both back as long as the answer goes on.
     */
    data class Round(val text: String = "", val calls: List<Call>, val thinking: String = "", val signature: String? = null)

    /** A tool as a service wants to hear of it. */
    data class Offer(val name: String, val about: String, val input: Json)

    fun body(model: String, instructions: String, turns: List<Turn>, thinking: Thinking = Thinking.off, way: Way = Way.plain, tools: List<Offer> = emptyList()): Json {
        val anthropic = format == Format.anthropic
        fun pictures(t: Turn) = t.photos.map { p ->
            if (anthropic) obj("type" to "image", "source" to obj("type" to "base64", "media_type" to "image/jpeg", "data" to p.b64)) else obj("type" to "image_url", "image_url" to obj("url" to "data:image/jpeg;base64,${p.b64}"))
        }
        val messages = turns.flatMapTo(ArrayList()) { t ->
            // Without tools in this request, services refuse to hear of earlier calls: only the words are left then.
            val before = if (tools.isEmpty()) emptyList() else t.rounds.flatMap(::round)
            val said = (if (tools.isEmpty()) t.rounds.map { it.text } + t.text else listOf(t.text)).filter { it.isNotEmpty() }.joinToString("\n\n")
            if (!t.user && said.isEmpty()) return@flatMapTo before
            val content = if (t.photos.isEmpty()) json(said) else json(pictures(t) + if (said.isEmpty()) emptyList() else listOf(obj("type" to "text", "text" to said)))
            before + obj("role" to if (t.user) "user" else "assistant", "content" to content)
        }
        val b = LinkedHashMap<String, Any?>()
        b["model"] = model
        b["stream"] = true
        if (anthropic) {
            b["max_tokens"] = if (way == Way.small) 4096 else 16000 + if (way == Way.budget) thinking.tokens else 0
            if (instructions.isNotEmpty()) b["system"] = instructions
        } else if (instructions.isNotEmpty()) messages.add(0, obj("role" to "system", "content" to instructions))
        b["messages"] = messages
        if (tools.isNotEmpty()) b["tools"] = tools.map { t ->
            if (anthropic) obj("name" to t.name, "description" to t.about, "input_schema" to t.input) else obj("type" to "function", "function" to obj("name" to t.name, "description" to t.about, "parameters" to t.input))
        }
        when (way) {
            Way.budget -> b["thinking"] = obj("type" to "enabled", "budget_tokens" to thinking.tokens)
            Way.adaptive -> {
                // Anthropic sends the thoughts only when they are asked for by name; others do not know that name.
                b["thinking"] = if (host == "api.anthropic.com") obj("type" to "adaptive", "display" to "summarized") else obj("type" to "adaptive")
                b["output_config"] = obj("effort" to thinking.name)
            }
            Way.effort -> b["reasoning_effort"] = if (thinking == Thinking.off) "none" else thinking.name
            Way.router -> b["reasoning"] = if (thinking == Thinking.off) obj("enabled" to false) else obj("effort" to thinking.name)
            Way.toggle -> b["thinking"] = obj("type" to if (thinking == Thinking.off) "disabled" else "enabled")
            Way.plain, Way.small -> Unit
        }
        return json(b)
    }

    private fun round(r: Round): List<Json> {
        if (format == Format.anthropic) {
            val said = ArrayList<Json>()
            r.signature?.let { said += obj("type" to "thinking", "thinking" to r.thinking, "signature" to it) }
            if (r.text.isNotEmpty()) said += obj("type" to "text", "text" to r.text)
            r.calls.mapTo(said) { obj("type" to "tool_use", "id" to it.id, "name" to it.name, "input" to it.json) }
            return listOf(
                obj("role" to "assistant", "content" to said),
                obj("role" to "user", "content" to r.calls.map { obj("type" to "tool_result", "tool_use_id" to it.id, "content" to it.output, "is_error" to it.failed) }),
            )
        }
        val said = some(
            "role" to "assistant", "content" to if (r.text.isEmpty()) Json.Null else r.text,
            "tool_calls" to r.calls.map { obj("id" to it.id, "type" to "function", "function" to obj("name" to it.name, "arguments" to it.input)) }, "reasoning_content" to r.thinking.ifEmpty { null },
        )
        return listOf(said) + r.calls.map { obj("role" to "tool", "tool_call_id" to it.id, "content" to it.output) }
    }

    sealed interface Piece {
        data class Text(val text: String) : Piece
        data class Thought(val text: String) : Piece
        data class Signature(val text: String) : Piece
        /** A part of a call, at its place among the calls of this go. */
        data class Part(val at: Int, val id: String?, val name: String?, val input: String) : Piece
        data object Cut : Piece
    }

    /** Programs on one's own computer often write the thoughts into the answer, between <think> and </think>. */
    class Thoughts {
        private enum class Place { Start, Inside, Outside }
        private var place = Place.Start
        private var held = ""

        fun take(t: String): List<Piece> {
            held += t
            val out = ArrayList<Piece>()
            if (place == Place.Start) {
                val head = held.trimStart()
                if (head.startsWith("<think>")) {
                    place = Place.Inside
                    held = head.drop(7)
                } else if ("<think>".startsWith(head)) return emptyList() else place = Place.Outside
            }
            if (place == Place.Inside) {
                val end = held.indexOf("</think>")
                if (end >= 0) {
                    out += Piece.Thought(held.take(end))
                    held = held.drop(end + 8).trimStart()
                    place = Place.Outside
                } else {
                    // The end of the mark may still be on its way.
                    val keep = (7 downTo 1).firstOrNull { held.endsWith("</think>".take(it)) } ?: 0
                    out += Piece.Thought(held.dropLast(keep))
                    held = held.takeLast(keep)
                }
            }
            if (place == Place.Outside) {
                out += Piece.Text(held)
                held = ""
            }
            return out.filter { it != Piece.Text("") && it != Piece.Thought("") }
        }

        fun end(): List<Piece> {
            val h = held
            held = ""
            return if (h.isEmpty()) emptyList() else listOf(if (place == Place.Inside) Piece.Thought(h) else Piece.Text(h))
        }
    }

    /** The service understood us, and does not do what was asked. */
    class Refused(val code: Int, val text: String) : Exception(text)

    /** The answer, as it is written. */
    fun answer(body: Json): Flow<Piece> = channelFlow {
        Http.keyed.ask(request(if (format == Format.anthropic) "messages" else "chat/completions", body)) { r ->
            check(r)
            val thoughts = Thoughts()
            var said = false
            val lines = r.body.source()
            while (true) {
                val line = lines.readUtf8Line() ?: break
                if (!line.startsWith("data:")) continue
                val j = Json.orNull(line.drop(5)) ?: continue
                for (p in pieces(j)) {
                    said = true
                    if (p is Piece.Text) thoughts.take(p.text).forEach { send(it) } else send(p)
                }
            }
            thoughts.end().forEach { send(it) }
            if (!said) throw Failure("The service gave an empty answer.")
        }
    }.flowOn(Dispatchers.IO)

    /** One answer that comes as a whole. */
    suspend fun fetch(r: Request, client: okhttp3.OkHttpClient = Http.keyed): Json = client.ask(r) {
        check(it)
        val j = Json.orNull(it.body.string()) ?: throw Failure("The answer of the service cannot be read.")
        if (!j["error"].isNull) throw Failure(reason(j) ?: "The service reported an error.")
        j
    }

    /** Ask what it offers. Also shows whether the address and the key are right. */
    suspend fun ask(): List<String> = Http.keyed.ask(request("models")) { r ->
        check(r)
        val j = Json.orNull(r.body.string()) ?: Json.Null
        val ids = (j["data"].array.ifEmpty { j["models"].array }).mapNotNull { (it["id"].string ?: it["name"].string)?.removePrefix("models/") }.distinct()
        ids.ifEmpty { throw Failure("The service did not say which models it has.") }
    }

    companion object {
        /** What is on this phone, among the services. */
        const val PHONE = "this-phone"

        fun read(j: Json): Provider? = Provider(
            j["id"].string ?: return null, j["name"].string ?: "", Format.entries.find { it.name == j["format"].string } ?: Format.openai, j["address"].string ?: "", j["key"].string ?: "", j["models"].strings, j["own"].strings,
        )

        /** Services many people use; anything else is added by its address. */
        val known = listOf(
            Provider("openai", "OpenAI", address = "https://api.openai.com/v1"),
            Provider("anthropic", "Anthropic", Format.anthropic, "https://api.anthropic.com/v1"),
            Provider("google", "Google Gemini", address = "https://generativelanguage.googleapis.com/v1beta/openai"),
            Provider("openrouter", "OpenRouter", address = "https://openrouter.ai/api/v1"),
            Provider("deepseek", "DeepSeek", address = "https://api.deepseek.com"),
            Provider("xai", "xAI", address = "https://api.x.ai/v1"),
        )

        /** One event of an answer. Throws when the service says that something went wrong. */
        fun pieces(j: Json): List<Piece> {
            if (!j["error"].isNull) throw Failure(reason(j) ?: "The service reported an error.")
            val out = ArrayList<Piece>()
            // Anthropic
            val d = j["delta"]
            d["text"].string?.let { out += Piece.Text(it) }
            d["thinking"].string?.let { out += Piece.Thought(it) }
            d["signature"].string?.let { out += Piece.Signature(it) }
            d["partial_json"].string?.let { out += Piece.Part(j["index"].int ?: 0, null, null, it) }
            val b = j["content_block"]
            if (b["type"].string == "tool_use") out += Piece.Part(j["index"].int ?: 0, b["id"].string, b["name"].string, if (b["input"].fields.isEmpty()) "" else b["input"].write())
            if (d["stop_reason"].string == "max_tokens") out += Piece.Cut
            // OpenAI
            j["choices"].array.firstOrNull()?.let { c ->
                val x = c["delta"]
                (x["reasoning_content"].string ?: x["reasoning"].string)?.takeIf { it.isNotEmpty() }?.let { out += Piece.Thought(it) }
                x["content"].string?.takeIf { it.isNotEmpty() }?.let { out += Piece.Text(it) }
                x["tool_calls"].array.forEachIndexed { i, t ->
                    // Most send it in parts with a number; some send all of it at once and without one.
                    val input = t["function"]["arguments"]
                    out += Piece.Part(t["index"].int ?: i, t["id"].string?.ifEmpty { null }, t["function"]["name"].string?.ifEmpty { null }, input.string ?: if (input.isNull) "" else input.write())
                }
                if (c["finish_reason"].string == "length") out += Piece.Cut
            }
            return out
        }

        private fun reason(j: Json): String? = j["error"]["message"].string ?: j["error"].string ?: j["message"].string ?: j["detail"].string

        fun check(r: Response) {
            if (r.code == 200) return
            val said = try { Json.orNull(r.peekBody(20_000).string())?.let(::reason) } catch (_: java.io.IOException) { null }
            val what = when (r.code) {
                401, 403 -> "The key was not accepted."
                404 -> "There is no such address or model."
                429 -> "Too many requests, or no credit left."
                in 300..399 -> "The address sends elsewhere, and the key does not go there. Write the address it should be."
                else -> "The service answered ${r.code}."
            }
            throw Refused(r.code, if (said == null) what else "$what It says: ${said.take(400)}")
        }
    }
}

val Provider.onPhone: Boolean get() = id == Provider.PHONE
