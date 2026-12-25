// Pictures: a model that talks does not draw. It asks for one with a tool, and another model makes it: one of a service that the
// user has added.
package io.github.aes_gcm.coding.core

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Request
import java.time.Duration

enum class Shape(val size: String) { square("1024x1024"), portrait("1024x1536"), landscape("1536x1024") }

private val patient by lazy { Http.keyed.newBuilder().readTimeout(Duration.ofSeconds(300)).build() }

/** Services list everything they have in one row. These names are known for drawing. */
val Provider.painters: List<String> get() = all.filter { m ->
    val n = m.lowercase()
    listOf("image", "flux", "imagen", "banana", "dall-e", "seedream", "ideogram", "recraft", "stable-diffusion", "hunyuan-image", "midjourney").any { it in n } &&
        listOf("video", "upscal", "remove-background", "edit", "kontext", "character", "topaz", "crisp").none { it in n }
}

/** One picture. Most services have OpenAI's request for it; some draw as an answer in a chat. */
suspend fun Provider.draw(prompt: String, shape: Shape, model: String): ByteArray {
    if (format != Provider.Format.openai) throw Failure("$name does not draw. Choose another service: Settings, Tools, Draw with.")
    val plain = obj("model" to model, "prompt" to prompt, "n" to 1)
    val talk = "chat/completions" to obj("model" to model, "modalities" to listOf("image", "text"), "messages" to listOf(obj("role" to "user", "content" to "$prompt\n\nShape: ${shape.name}")))
    val ways = if (url("models").host.endsWith("openrouter.ai")) listOf(talk) else listOf("images/generations" to plain + obj("size" to shape.size), "images/generations" to plain, talk)
    var last: Exception = Failure("$name sent no picture.")
    for ((request, body) in ways) try { return picture(fetch(request(request, body), patient)) } catch (e: Provider.Refused) {
        last = e
        // Only what is said about the form of the request is worth another try: it may cost something.
        if (e.code !in setOf(400, 404, 405, 422)) throw e
    }
    throw last
}

/** Where in an answer the picture is: as it is, as a data address, or somewhere to fetch it from. */
suspend fun picture(j: Json): ByteArray {
    val d = j["data"].array.firstOrNull() ?: Json.Null
    val m = j["choices"].array.firstOrNull()?.get("message") ?: Json.Null
    val i = m["images"].array.firstOrNull() ?: Json.Null
    val s = listOf(d["b64_json"], d["url"], i["image_url"]["url"], i["url"]).firstNotNullOfOrNull { x -> x.string?.ifEmpty { null } }
        ?: throw Failure(m["content"].string?.let { "Instead of a picture came: ${it.take(300)}" } ?: "The service sent no picture.")
    if (s.startsWith("http")) return Http.open.ask(Request.Builder().url(s.toHttpUrlOrNull() ?: throw Failure("The picture could not be read.")).build()) { r -> if (r.code == 200) r.body.bytes() else throw Failure("The picture could not be fetched (${r.code}).") }
    return fromB64(if (s.startsWith("data:")) s.substringAfter(',', "") else s)?.takeIf { it.isNotEmpty() } ?: throw Failure("The picture could not be read.")
}

/** Draws with what the user has chosen. */
suspend fun Chats.draw(prompt: String, shape: Shape): ByteArray {
    val p = tools.settings.painter ?: throw Failure("Nobody is chosen who draws. Tell the user to choose one: Settings, Tools, Draw with.")
    val s = provider(p.source) ?: throw Failure("The service that drew is not there any more. Tell the user to choose another one: Settings, Tools, Draw with.")
    val d = s.draw(prompt, shape, p.model)
    // As a photo: a tenth of the size, and nothing in it but the picture.
    return withContext(Dispatchers.Default) { try { Photo.jpeg(Photo.picture(d, 4096), 92) } catch (_: Failure) { throw Failure("What came is no picture.") } }
}

fun pictureTools(draw: suspend (String, Shape) -> ByteArray): List<Tool> = listOf(
    Tool("make_picture", Kit.pictures, "Have a picture made by an image model, when the user wants something drawn, painted or shown as a photo. Write the prompt yourself, in English and in detail: subject, surroundings, style, light, composition; text that shall be in it in quotes. The picture is shown to the user at once; you do not see it.",
        schema(mapOf("prompt" to text("What is to be seen"), "shape" to choice("square if left out", Shape.entries.map { it.name })), "prompt"), "Drew a picture", "Drawing", "drew a picture", "drew # pictures") { j ->
        ToolResult("The picture is made and shown to the user.", picture = draw(need(j, "prompt"), Shape.entries.find { it.name == j["shape"].string } ?: Shape.square))
    },
)
