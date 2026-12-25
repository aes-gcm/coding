// A message that is being written, with its photos and files: it stays while the app runs, and is never saved.
package io.github.aes_gcm.coding.core

import android.graphics.Bitmap
import android.graphics.ImageDecoder
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.util.UUID
import kotlin.math.max

class Photo(val jpeg: ByteArray) {
    val id: String = UUID.randomUUID().toString()

    companion object {
        /** Made smaller here: the model sees no more, and it sends faster. Nothing but the picture is left: no place, no date. */
        fun read(data: ByteArray): Photo = Photo(jpeg(picture(data, 1568), 85))

        fun picture(data: ByteArray, longest: Int): Bitmap = try {
            ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(data))) { d, info, _ ->
                val k = longest.toDouble() / max(info.size.width, info.size.height)
                if (k < 1) d.setTargetSize(max(1, Math.round(info.size.width * k).toInt()), max(1, Math.round(info.size.height * k).toInt()))
                d.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            }
        } catch (_: java.io.IOException) { throw Failure("This picture cannot be read.") }

        fun jpeg(b: Bitmap, quality: Int): ByteArray {
            // What is clear in a picture would be black otherwise.
            val flat = if (b.hasAlpha()) Bitmap.createBitmap(b.width, b.height, Bitmap.Config.ARGB_8888).also { android.graphics.Canvas(it).apply { drawColor(-1); drawBitmap(b, 0f, 0f, null) } } else b
            return ByteArrayOutputStream().also { if (!flat.compress(Bitmap.CompressFormat.JPEG, quality, it)) throw Failure("This picture cannot be read.") }.toByteArray()
        }
    }
}

class Outgoing(val text: String = "", val images: List<Photo> = emptyList()) {
    val isEmpty: Boolean get() = text.isEmpty() && images.isEmpty()
    val json: Json get() = obj("text" to text, "images" to images.mapIndexed { i, p -> obj("mediaType" to "image/jpeg", "data" to p.jpeg.b64, "name" to "photo-${i + 1}.jpg") })
}

@Stable class Draft {
    val input = TextFieldState()
    var text: String
        get() = input.text.toString()
        set(v) = input.setTextAndPlaceCursorAtEnd(v)
    var images by mutableStateOf<List<Photo>>(emptyList())
    val isEmpty: Boolean get() = images.isEmpty() && input.text.isBlank()

    /** Before what is written already. */
    fun putBack(m: Outgoing) {
        text = listOf(m.text, text).filter { it.isNotEmpty() }.joinToString("\n")
        images = m.images + images
    }

    suspend fun add(picture: ByteArray) {
        if (images.size >= MOST) throw Failure("Up to $MOST photos fit in one message.")
        images = images + withContext(Dispatchers.Default) { Photo.read(picture) }
    }

    /** A picture is attached, a text written out. */
    suspend fun add(name: String, type: String?, data: ByteArray) {
        if (type?.startsWith("image/") == true) return add(data)
        val t = plain(data) ?: throw Failure("$name is not a picture or a short text.")
        text = joined(text, fenced(name, t))
    }

    companion object {
        const val MOST = 10

        /** nil: too long, or no text. */
        fun plain(data: ByteArray): String? {
            if (data.size > 200_000) return null
            return try { Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(data)).toString().takeIf { '\u0000' !in it } } catch (_: java.nio.charset.CharacterCodingException) { null }
        }

        /** In a fence longer than any in the text. */
        fun fenced(name: String, t: String): String {
            val fence = "`".repeat(max(3, (Regex("`+").findAll(t).maxOfOrNull { it.value.length } ?: 0) + 1))
            return "$name:\n$fence\n${t.trim('\n', '\r')}\n$fence\n"
        }
    }
}
