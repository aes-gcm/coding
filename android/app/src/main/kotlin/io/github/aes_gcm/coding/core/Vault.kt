// What stays on the phone: its key, the name of the key that a finger opens, and the computers it is linked to. Nothing of a
// chat.
//
//   device   X25519, makes the encrypted connection. It lies in a file that is closed with a key of the Android Keystore.
//            Alone it opens nothing.
//   signer   P-256, in the Android Keystore, in a chip of its own (StrongBox) where the phone has one. It never leaves it, and
//            Android asks for a finger, a face or the code of the phone before every single use (Finger.kt).
package io.github.aes_gcm.coding.core

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException

/** Closes and opens what lies in files. */
interface Seal {
    fun close(plain: ByteArray): ByteArray
    fun open(closed: ByteArray): ByteArray
    /** Whether the key is still there that closed the files from before. */
    val there: Boolean
}

/** The key that asks for its owner. */
interface Signer {
    fun make()
    fun forget()
    /** SPKI, as the computer keeps it. null: there is none, or it is gone since the lock of the screen was turned off. */
    fun public(): ByteArray?
    /** Asks for a finger, a face or the code; then one signature. */
    suspend fun sign(title: String, data: ByteArray): ByteArray
}

/** The user closed the question, or went elsewhere: not an error to show. */
class Cancelled : Exception("cancelled")

fun writeWhole(f: File, d: ByteArray) {
    f.parentFile?.mkdirs()
    val t = File(f.path + ".new")
    t.outputStream().use { it.write(d); it.fd.sync() }
    if (!t.renameTo(f)) { t.delete(); throw IOException("could not be saved: ${f.name}") }
}

class Vault(folder: File, private val seal: Seal, private val signer: Signer) {
    private data class Contents(val device: ByteArray, val credential: String? = null, val hosts: List<SavedHost> = emptyList(), val chosen: String? = null)

    private val file = File(folder, "phone.sealed")
    private var c: Contents

    /** Throws when the file is there and cannot be read: it must not be taken for a new phone. */
    init {
        // Without the key that closed it, nobody can ever read it again: Android has dropped it, or this is another phone.
        if (file.exists() && !seal.there) file.delete()
        if (file.exists()) {
            val j = Json.parse(seal.open(file.readBytes()).decodeToString())
            c = Contents(
                fromB64u(j["device"].string ?: "")?.takeIf { it.size == 32 } ?: throw Failure("The keys of this app cannot be read."), j["credential"].string,
                j["hosts"].array.mapNotNull { h -> SavedHost(h["id"].string ?: return@mapNotNull null, h["key"].string ?: return@mapNotNull null, h["site"].string ?: return@mapNotNull null, h["name"].string ?: "Computer", h["label"].string) }, j["chosen"].string,
            )
        } else {
            c = Contents(randomBytes(32))
            save()
        }
    }

    private fun save() = writeWhole(file, seal.close(some(
        "device" to c.device.b64u, "credential" to c.credential, "chosen" to c.chosen, "hosts" to c.hosts.map { some("id" to it.id, "key" to it.key, "site" to it.site, "name" to it.name, "label" to it.label) },
    ).write().toByteArray()))

    val key: DhKey get() = DhKey(c.device)
    val hosts: List<SavedHost> get() = c.hosts
    val chosen: String? get() = c.chosen

    fun save(hosts: List<SavedHost>) {
        c = c.copy(hosts = hosts)
        // Linked to nothing: whatever comes next is another phone to every computer.
        if (hosts.isEmpty()) {
            signer.forget()
            c = c.copy(device = randomBytes(32), credential = null)
        }
        save()
    }

    fun choose(id: String) {
        c = c.copy(chosen = id)
        try { save() } catch (_: IOException) {}
    }

    /** The public half, as the computer keeps it. */
    class Identity(val credentialId: String, val passkey: String)

    /** `new`: for linking, where another key may be made if there is none. */
    suspend fun identity(new: Boolean = false): Identity = withContext(Dispatchers.IO) {
        var pub = signer.public()
        if (pub == null || c.credential == null) {
            if (!new && c.credential != null) throw Failure("The key of this phone is gone: Android drops it when the screen lock is turned off. Remove the computer here and link it again.")
            signer.make()
            c = c.copy(credential = randomBytes(16).b64u)
            save()
            pub = signer.public()
        }
        Identity(c.credential!!, (pub ?: throw Failure("The key of this phone cannot be read.")).b64u)
    }

    /** A signature for all connections of one site. Android opens the key for one use only, so every site asks for itself. */
    suspend fun sign(title: String, site: String, bindings: List<ByteArray>): Json {
        val a = Assertion(identity().credentialId, site, bindings)
        return a.json(signer.sign(title, a.signed))
    }
}
