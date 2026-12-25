// Talking instead of typing: this phone's microphone, and somebody who writes down what it hears (Scribes.kt). Everything heard
// is kept until the end, so that nothing said is lost when a connection breaks in between.
package io.github.aes_gcm.coding.core

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.log10
import kotlin.math.sqrt

/** Gives mono, 16 kHz, 16 bit, and how loud each piece is, 0 to 1. */
interface Microphone {
    suspend fun open(onPiece: (ByteArray, Double) -> Unit, onEnd: () -> Unit)
    fun close()
}

class PhoneMicrophone(private val scope: CoroutineScope) : Microphone {
    private var running: Job? = null
    private var closed = false

    @SuppressLint("MissingPermission")
    override suspend fun open(onPiece: (ByteArray, Double) -> Unit, onEnd: () -> Unit) {
        if (closed) return
        val r = withContext(Dispatchers.IO) {
            try {
                val least = AudioRecord.getMinBufferSize(16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
                AudioRecord.Builder().setAudioSource(MediaRecorder.AudioSource.VOICE_RECOGNITION)
                    .setAudioFormat(AudioFormat.Builder().setSampleRate(16000).setChannelMask(AudioFormat.CHANNEL_IN_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
                    .setBufferSizeInBytes(maxOf(least, 32000)).build().also { it.startRecording(); if (it.recordingState != AudioRecord.RECORDSTATE_RECORDING) { it.release(); throw Failure("") } }
            } catch (_: Exception) { throw Failure("The microphone cannot be used right now.") }
        }
        if (closed) return r.release()
        running = scope.launch(Dispatchers.IO) {
            val b = ByteArray(3200)
            var broken = false
            try {
                while (isActive) {
                    val n = r.read(b, 0, b.size)
                    // Another app has taken it away.
                    if (n < 0) { broken = true; break }
                    if (n > 0) { val d = b.copyOf(n); val l = loudness(d); withContext(Dispatchers.Main) { if (!closed) onPiece(d, l) } }
                }
            } finally { r.release() }
            if (broken) withContext(Dispatchers.Main) { if (!closed) onEnd() }
        }
    }

    override fun close() {
        closed = true
        running?.cancel()
    }
}

/** As it is heard: -60 dB is silence. */
fun loudness(pcm: ByteArray): Double {
    val s = ByteBuffer.wrap(pcm).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
    if (!s.hasRemaining()) return 0.0
    var sum = 0.0
    for (i in 0 until s.limit()) { val v = s.get(i) / 32768.0; sum += v * v }
    val rms = sqrt(sum / s.limit())
    return if (rms > 0) ((20 * log10(rms) + 60) / 60).coerceIn(0.0, 1.0) else 0.0
}

/** `onEnd`: it has to end now: the microphone was taken away, or the recording is as long as it may be. */
@Stable class Dictation(private val scribe: Scribe, private val mic: Microphone, private val scope: CoroutineScope, private val onEnd: () -> Unit) {
    enum class State { Starting, Listening, Finishing }
    var state by mutableStateOf(State.Starting)
        private set
    /** Everything said so far. */
    var text by mutableStateOf("")
        private set
    var level by mutableStateOf(0.0)
        private set

    private val heard = ByteArrayOutputStream()
    private var ending: CompletableDeferred<Result<String>>? = null
    private var over = false

    suspend fun start() {
        val on = object : Scribe.On {
            override fun text(all: String) { if (ending == null && !over) text = all }
            override fun end() = onEnd()
            override fun level(l: Double) { if (!over && ending == null) { if (state == State.Starting) state = State.Listening; level = l } }
            // It listens with the microphone itself: two at a time would not hear.
            override fun giveMicrophone() = mic.close()
        }
        try {
            coroutineScope {
                val ready = async { scribe.begin(on) }
                // Both at once: what is said while the other side gets ready is not lost.
                if (!scribe.hears) mic.open(::take) { onEnd() }
                ready.await()
            }
        } catch (e: Throwable) {
            cancel()
            throw e
        }
    }

    private fun take(pcm: ByteArray, l: Double) {
        if (over || ending != null || pcm.isEmpty()) return
        heard.write(pcm)
        if (state == State.Starting) state = State.Listening
        level = l
        scribe.take(pcm)
    }

    /** Stop listening; the whole text. Throws when nothing could be written down; `text` is what was shown. */
    suspend fun finish(): String {
        ending?.let { return it.await().getOrThrow() }
        val e = CompletableDeferred<Result<String>>()
        ending = e
        scope.launch {
            mic.close()
            state = State.Finishing
            e.complete(runCatching { if (over || heard.size() == 0 && !scribe.hears) "" else scribe.finish(heard.toByteArray()) })
            gone()
        }
        return e.await().getOrThrow()
    }

    /** Forget everything said. */
    fun cancel() {
        if (over) return
        gone()
        text = ""
        scribe.cancel()
    }

    private fun gone() {
        over = true
        mic.close()
        heard.reset()
    }
}
