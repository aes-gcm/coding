// The Noise Protocol Framework (noiseprotocol.org, revision 34) with 25519, AESGCM and SHA256, as in src/remote/noise.ts, and
// checked against the same published vectors. Two patterns:
//
//   KK      every connection of a linked phone: both sides already know each other's key
//   IKpsk1  linking: the phone knows the computer's key and a one-time secret from the code, and sends its own key
package io.github.aes_gcm.coding.core

import org.bouncycastle.math.ec.rfc7748.X25519
import java.nio.ByteBuffer
import java.security.GeneralSecurityException
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

private val random = SecureRandom()
fun randomBytes(n: Int) = ByteArray(n).also(random::nextBytes)

val ByteArray.b64u: String get() = Base64.getUrlEncoder().withoutPadding().encodeToString(this)
val ByteArray.b64: String get() = Base64.getEncoder().encodeToString(this)

/** base64url as the computer reads it: nothing else in it, not even padding. */
fun fromB64u(s: String): ByteArray? {
    if (!s.all { it in '0'..'9' || it in 'A'..'Z' || it in 'a'..'z' || it == '-' || it == '_' } || s.length % 4 == 1) return null
    return try { Base64.getUrlDecoder().decode(s) } catch (_: IllegalArgumentException) { null }
}

fun fromB64(s: String): ByteArray? = try { Base64.getMimeDecoder().decode(s) } catch (_: IllegalArgumentException) { null }

fun sha256(vararg parts: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").run {
    parts.forEach(::update)
    digest()
}

class NoiseError(what: String) : GeneralSecurityException(what)

/** A key for the encrypted connection. */
class DhKey(val private: ByteArray = randomBytes(32)) {
    init { if (private.size != 32) throw NoiseError("bad key") }
    val public: ByteArray = ByteArray(32).also { X25519.scalarMultBase(private, 0, it, 0) }

    fun agree(theirs: ByteArray): ByteArray {
        if (theirs.size != 32) throw NoiseError("bad key")
        val out = ByteArray(32)
        // False: the result of a public key made to give it.
        if (!X25519.calculateAgreement(private, 0, theirs, 0, out, 0)) throw NoiseError("bad key")
        return out
    }
}

/** One direction of a connection: a key and a counter that both sides keep in step. */
class CipherState(key: ByteArray) {
    private val key = SecretKeySpec(key, "AES")
    private var n = 0L

    private fun run(mode: Int, data: ByteArray, ad: ByteArray): ByteArray {
        if (n >= 1L shl 53) throw NoiseError("too many messages")
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(mode, key, GCMParameterSpec(128, ByteBuffer.allocate(12).putInt(0).putLong(n++).array()))
        if (ad.isNotEmpty()) c.updateAAD(ad)
        return c.doFinal(data)
    }

    fun encrypt(plain: ByteArray, ad: ByteArray = ByteArray(0)): ByteArray = run(Cipher.ENCRYPT_MODE, plain, ad)

    /** Throws unless this is exactly the next message of the other side: nothing changed, repeated, or left out. */
    fun decrypt(data: ByteArray, ad: ByteArray = ByteArray(0)): ByteArray {
        if (data.size < 16) throw NoiseError("bad length")
        return run(Cipher.DECRYPT_MODE, data, ad)
    }
}

/** `binding`: unique to this connection and equal on both sides: what the unlock signs, to be worthless on any other. */
class Established(val send: CipherState, val receive: CipherState, val binding: ByteArray, val remote: ByteArray)

/**
 * - `rs`: the other side's key, where the pattern needs it known in advance
 * - `e`: tests only: a fixed ephemeral key
 */
class Handshake(pattern: Pattern, private val initiator: Boolean, prologue: ByteArray, private val s: DhKey, private var rs: ByteArray? = null, psk: ByteArray? = null, private var e: DhKey? = null) {
    enum class Pattern { KK, IKpsk1 }
    private enum class Token { E, S, EE, ES, SE, SS, PSK }

    private val messages = if (pattern == Pattern.KK) listOf(listOf(Token.E, Token.ES, Token.SS), listOf(Token.E, Token.EE, Token.SE))
        else listOf(listOf(Token.E, Token.ES, Token.S, Token.SS, Token.PSK), listOf(Token.E, Token.EE, Token.SE))
    private val psk = if (pattern == Pattern.IKpsk1) psk?.takeIf { it.size == 32 } ?: throw NoiseError("no secret") else null
    private var re: ByteArray? = null
    private var h: ByteArray
    private var ck: ByteArray
    private var cipher: CipherState? = null
    private var step = 0
    private var broken = false

    init {
        val name = "Noise_${pattern.name}_25519_AESGCM_SHA256".toByteArray()
        h = if (name.size <= 32) name.copyOf(32) else sha256(name)
        ck = h
        mixHash(prologue)
        // What both know beforehand: the initiator's key (KK only), then the responder's.
        for (initiators in if (pattern == Pattern.KK) listOf(true, false) else listOf(false)) mixHash((if (initiators == initiator) s.public else rs) ?: throw NoiseError("no key"))
    }

    private fun mixHash(d: ByteArray) { h = sha256(h, d) }

    private fun mixKey(ikm: ByteArray) {
        val k = hkdf(ck, ikm, 2)
        ck = k[0]
        cipher = CipherState(k[1])
    }

    private fun mixKeyAndHash(ikm: ByteArray) {
        val k = hkdf(ck, ikm, 3)
        ck = k[0]
        mixHash(k[1])
        cipher = CipherState(k[2])
    }

    private fun encryptAndHash(plain: ByteArray): ByteArray = (cipher?.encrypt(plain, h) ?: plain).also(::mixHash)
    private fun decryptAndHash(data: ByteArray): ByteArray = (cipher?.decrypt(data, h) ?: data).also { mixHash(data) }

    private fun dh(mine: DhKey?, theirs: ByteArray?) {
        if (mine == null || theirs == null) throw NoiseError("out of order")
        mixKey(mine.agree(theirs))
    }

    private fun mix(t: Token) = when (t) {
        Token.EE -> dh(e, re)
        Token.SS -> dh(s, rs)
        // The first letter is the initiator's key, the second the responder's.
        Token.ES -> if (initiator) dh(e, rs) else dh(s, re)
        Token.SE -> if (initiator) dh(s, re) else dh(e, rs)
        Token.PSK -> mixKeyAndHash(psk!!)
        Token.E, Token.S -> Unit
    }

    private fun next(write: Boolean): List<Token> {
        if (broken || step >= messages.size || (step % 2 == 0) != (initiator == write)) throw NoiseError("out of order")
        // Until this message is through, a failure ends the handshake.
        broken = true
        return messages[step++]
    }

    fun write(payload: ByteArray = ByteArray(0)): ByteArray {
        var out = ByteArray(0)
        for (t in next(true)) when (t) {
            Token.E -> {
                val k = e ?: DhKey()
                e = k
                out += k.public
                mixHash(k.public)
                if (psk != null) mixKey(k.public)
            }
            Token.S -> out += encryptAndHash(s.public)
            else -> mix(t)
        }
        out += encryptAndHash(payload)
        broken = false
        return out
    }

    fun read(data: ByteArray): ByteArray {
        if (data.size > 65535) throw NoiseError("bad length")
        var at = 0
        fun take(n: Int): ByteArray {
            if (data.size - at < n) throw NoiseError("bad length")
            at += n
            return data.copyOfRange(at - n, at)
        }
        for (t in next(false)) when (t) {
            Token.E -> {
                val pub = take(32)
                re = pub
                mixHash(pub)
                if (psk != null) mixKey(pub)
            }
            Token.S -> rs = decryptAndHash(take(if (cipher == null) 32 else 48))
            else -> mix(t)
        }
        val payload = decryptAndHash(take(data.size - at))
        broken = false
        return payload
    }

    fun finish(): Established {
        val theirs = rs
        if (broken || step != messages.size || theirs == null) throw NoiseError("out of order")
        val k = hkdf(ck, ByteArray(0), 2).map(::CipherState)
        return Established(k[if (initiator) 0 else 1], k[if (initiator) 1 else 0], h, theirs)
    }

    private companion object {
        fun hkdf(ck: ByteArray, ikm: ByteArray, n: Int): List<ByteArray> {
            fun mac(k: ByteArray, d: ByteArray) = Mac.getInstance("HmacSHA256").run { init(SecretKeySpec(k, "HmacSHA256")); doFinal(d) }
            val temp = mac(ck, ikm)
            val out = ArrayList<ByteArray>()
            for (i in 1..n) out += mac(temp, (out.lastOrNull() ?: ByteArray(0)) + i.toByte())
            return out
        }
    }
}

/** JSON messages over an established connection, cut into pieces that fit a Noise message (src/remote/channel.ts). */
class SecureChannel(private val e: Established) {
    private var parts = java.io.ByteArrayOutputStream()
    val binding: ByteArray get() = e.binding

    fun seal(message: ByteArray): List<ByteArray> {
        val frames = ArrayList<ByteArray>()
        var at = 0
        do {
            val end = minOf(at + PIECE, message.size)
            frames += e.send.encrypt(byteArrayOf(if (end == message.size) 1 else 0) + message.copyOfRange(at, end))
            at = end
        } while (at < message.size)
        return frames
    }

    /** A whole message, once its last piece is here. */
    fun open(frame: ByteArray): ByteArray? {
        val p = e.receive.decrypt(frame)
        if (p.isEmpty() || p[0] !in 0..1 || parts.size() + p.size > LIMIT) throw NoiseError("bad length")
        parts.write(p, 1, p.size - 1)
        if (p[0].toInt() != 1) return null
        return parts.toByteArray().also { parts = java.io.ByteArrayOutputStream() }
    }

    private companion object {
        const val PIECE = 60_000
        const val LIMIT = 64 * 1024 * 1024
    }
}
