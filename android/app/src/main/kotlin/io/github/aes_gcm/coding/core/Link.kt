// What the code of `coding remote link` carries, the first frame of a connection, and what the unlock signs. As in
// src/remote/link.ts and src/remote/passkey.ts.
package io.github.aes_gcm.coding.core

import io.github.aes_gcm.coding.BuildConfig
import java.net.URI

/**
 * The computer's address at the relay, its public key, and the secret that works once.
 * `site`: the address of the relay, with its secret path. A code alone does not have it.
 */
class Link private constructor(val host: ByteArray, val key: ByteArray, val secret: ByteArray, val site: String?) {
    /** The handshake secret and the public name of a link's secret. */
    val psk: ByteArray get() = sha256("coding-remote link key".toByteArray(), secret)
    val id: ByteArray get() = sha256("coding-remote link id".toByteArray(), secret).copyOf(16)

    companion object {
        const val VERSION: Byte = 1

        /** Reads a scanned or pasted text: the page's address with #p=…, or the code alone. */
        fun read(text: String): Link? {
            val t = text.trim()
            val code = Regex("[#&]p=([A-Za-z0-9_\\-]+)").find(t)?.groupValues?.get(1) ?: Regex("[A-Za-z0-9_\\-]+").matchEntire(t)?.value ?: return null
            val b = fromB64u(code) ?: return null
            if (b.size != 1 + 20 + 32 + 16 || b[0] != VERSION) return null
            return Link(b.copyOfRange(1, 21), b.copyOfRange(21, 53), b.copyOfRange(53, 69), siteOf(t))
        }

        /** Everything before the #, if it is an address one may talk to. */
        private fun siteOf(text: String): String? {
            val i = text.indexOf('#').takeIf { it > 0 } ?: return null
            val u = try { URI(text.substring(0, i)) } catch (_: Exception) { return null }
            val host = u.host ?: return null
            if (u.userInfo != null || u.query != null || u.path?.endsWith("/") != true) return null
            // Nothing but the encrypted web, except in tests.
            return text.substring(0, i).takeIf { u.scheme == "https" && host.isNotEmpty() || BuildConfig.DEBUG && u.scheme == "http" && host in setOf("localhost", "127.0.0.1", "10.0.2.2") }
        }
    }
}

/** An address as a browser writes its beginning: no port when it is the usual one. */
fun origin(site: String): String {
    val u = URI(site)
    return "${u.scheme}://${u.host}${if (u.port < 0 || u.port == (if (u.scheme == "https") 443 else 80)) "" else ":${u.port}"}"
}

object Frame {
    const val CONNECT: Byte = 1
    const val LINK: Byte = 2
    const val ACCEPT: Byte = 3
    const val REFUSE: Byte = 4

    fun first(kind: Byte, id: ByteArray, message: ByteArray): ByteArray = byteArrayOf(kind, Link.VERSION) + id + message
    /** Ties the handshake to its purpose, the computer and the phone. */
    fun prologue(kind: Byte, host: ByteArray, id: ByteArray): ByteArray = "coding-remote".toByteArray() + byteArrayOf(Link.VERSION, kind) + host + id
    fun deviceId(key: ByteArray): ByteArray = sha256("coding-remote device".toByteArray(), key).copyOf(16)
}

/**
 * Proof that the owner of this phone was here just now, in the form of a passkey's signature (WebAuthn): the computer checks
 * it as it checks that of the page. One signature may open several connections.
 */
class Assertion(private val credentialId: String, site: String, private val bindings: List<ByteArray>) {
    // The computer reads these as they are; every value is plain ASCII without anything to escape.
    private val client = "{\"type\":\"webauthn.get\",\"challenge\":\"${challenge(bindings).b64u}\",\"origin\":\"${origin(site)}\",\"crossOrigin\":false}".toByteArray()
    // The site, "present and verified", and no counter.
    private val data = sha256(URI(site).host.toByteArray()) + byteArrayOf(5, 0, 0, 0, 0)

    /** What the key signs. */
    val signed: ByteArray get() = data + sha256(client)

    fun json(signature: ByteArray): Json = obj(
        "credentialId" to credentialId, "authenticatorData" to data.b64u, "clientDataJSON" to client.b64u, "signature" to signature.b64u, "bindings" to bindings.map { it.b64u },
    )

    companion object {
        fun challenge(bindings: List<ByteArray>): ByteArray = sha256("coding-remote unlock".toByteArray(), *bindings.toTypedArray())
    }
}
