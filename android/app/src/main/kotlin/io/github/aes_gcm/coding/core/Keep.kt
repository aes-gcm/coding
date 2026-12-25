// What shall outlive the app. Android deletes an app together with all of its files and all of its keys. So the user may choose a
// folder of their own, in which the app makes "coding data":
//
//   Chats/<id>/…       a copy of every chat, as in the app
//   services.sealed    services with their keys, tools and memory; closed with a password that the user chose
//
// It is off until the user turns it on, and nothing outlives the app then. Turned off again, the folder is deleted, and everything
// is in the app alone. Without a password only the chats are kept: a key in the Keystore would be gone with the app, and a key beside
// what it closes would be none. Linked computers are not in it: the key that opens them never leaves the Keystore.
package io.github.aes_gcm.coding.core

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import java.security.GeneralSecurityException
import java.util.concurrent.Executors
import javax.crypto.Cipher
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec

/** A place outside of the app. Paths are written with a slash; every call may take a while. */
interface Folder {
    /** As the user knows it. */
    val shown: String
    /** Why it cannot be used; null: it can. */
    fun trouble(): String?
    fun list(path: String): List<String>
    fun read(path: String): ByteArray?
    fun write(path: String, d: ByteArray)
    fun remove(path: String)
}

class PlainFolder(private val root: File) : Folder {
    override val shown: String get() = root.name
    override fun trouble() = if (root.isDirectory) null else "It is not there."
    override fun list(path: String) = File(root, path).list()?.toList() ?: emptyList()
    override fun read(path: String) = File(root, path).takeIf { it.isFile }?.readBytes()
    override fun write(path: String, d: ByteArray) = writeWhole(File(root, path), d)
    override fun remove(path: String) { File(root, path).deleteRecursively() }
}

/** A folder that the user has opened in the panel of Android, and "coding data" in it. */
class TreeFolder(private val context: Context, private val tree: Uri) : Folder {
    private val top = DocumentsContract.getTreeDocumentId(tree)
    private fun uri(id: String) = DocumentsContract.buildDocumentUriUsingTree(tree, id)
    override val shown: String get() = (top.substringAfter(':').ifEmpty { "Internal storage" } + "/" + if (isOurs(top)) "" else Keep.NAME).trimEnd('/')
    /** The folder of ours itself is easily opened instead of the one it is in. */
    private fun isOurs(id: String) = id.substringAfterLast('/').substringAfterLast(':') == Keep.NAME

    private fun children(id: String): Map<String, String> {
        val out = LinkedHashMap<String, String>()
        context.contentResolver.query(DocumentsContract.buildChildDocumentsUriUsingTree(tree, id), arrayOf(Document.COLUMN_DISPLAY_NAME, Document.COLUMN_DOCUMENT_ID), null, null, null)?.use { while (it.moveToNext()) out[it.getString(0)] = it.getString(1) } ?: throw IOException("no answer")
        return out
    }

    private fun find(path: String, make: Boolean = false): String? {
        var at = top
        for (p in (if (isOurs(top)) emptyList() else listOf(Keep.NAME)) + path.split('/').filter { it.isNotEmpty() }) {
            at = children(at)[p] ?: if (make) DocumentsContract.createDocument(context.contentResolver, uri(at), Document.MIME_TYPE_DIR, p)?.let(DocumentsContract::getDocumentId) ?: throw IOException("no folder") else return null
        }
        return at
    }

    /** Whatever the other side throws: it is another program. */
    private fun <T> safely(f: () -> T): T = try { f() } catch (e: IOException) { throw e } catch (e: Exception) { throw IOException(e.words, e) }

    override fun trouble(): String? = try { safely { children(top) }; null } catch (_: IOException) { "It was moved or deleted, or Android does not open it any more." }
    override fun list(path: String) = safely { find(path)?.let { children(it).keys.toList() } ?: emptyList() }
    override fun read(path: String) = safely { find(path)?.let { id -> context.contentResolver.openInputStream(uri(id))?.use { it.readBytes() } } }
    override fun remove(path: String) { safely { find(path)?.let { DocumentsContract.deleteDocument(context.contentResolver, uri(it)) } } }
    override fun write(path: String, d: ByteArray) = safely {
        val name = path.substringAfterLast('/')
        val into = find(path.substringBeforeLast('/', ""), make = true)!!
        val had = children(into)
        had["$name.new"]?.let { DocumentsContract.deleteDocument(context.contentResolver, uri(it)) }
        val new = DocumentsContract.createDocument(context.contentResolver, uri(into), "application/octet-stream", "$name.new") ?: throw IOException("no file")
        context.contentResolver.openOutputStream(new, "w")?.use { it.write(d) } ?: throw IOException("no file")
        had[name]?.let { DocumentsContract.deleteDocument(context.contentResolver, uri(it)) }
        DocumentsContract.renameDocument(context.contentResolver, new, name)
        Unit
    }

    companion object {
        private const val BOTH = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        fun hold(context: Context, u: Uri) = context.contentResolver.takePersistableUriPermission(u, BOTH)
        fun release(context: Context, u: Uri) = try { context.contentResolver.releasePersistableUriPermission(u, BOTH) } catch (_: SecurityException) {}
    }
}

/** What people remember, made into a key; slowly, so that guessing takes long. */
class PasswordKey(val salt: ByteArray, val rounds: Int, private val key: ByteArray) {
    fun close(name: String, d: ByteArray): ByteArray {
        val iv = randomBytes(12)
        val c = Cipher.getInstance("AES/GCM/NoPadding").run { init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv)); updateAAD(name.toByteArray()); doFinal(d) }
        return obj("version" to 1, "salt" to salt.b64u, "rounds" to rounds, "data" to (iv + c).b64u).write().toByteArray()
    }

    /** null: closed with another password. */
    fun open(name: String, closed: ByteArray): ByteArray? = try {
        val d = fromB64u(Json.parse(closed.decodeToString())["data"].string ?: "") ?: ByteArray(0)
        Cipher.getInstance("AES/GCM/NoPadding").run { init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, d, 0, 12)); updateAAD(name.toByteArray()); doFinal(d, 12, d.size - 12) }
    } catch (_: GeneralSecurityException) { null } catch (_: Failure) { null } catch (_: IllegalArgumentException) { null }

    fun json() = obj("salt" to salt.b64u, "rounds" to rounds, "key" to key.b64u)

    companion object {
        const val ROUNDS = 600_000
        fun of(password: String, salt: ByteArray = randomBytes(16), rounds: Int = ROUNDS) = PasswordKey(salt, rounds, SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(PBEKeySpec(password.toCharArray(), salt, rounds, 256)).encoded)
        fun read(j: Json): PasswordKey? = PasswordKey(fromB64u(j["salt"].string ?: return null) ?: return null, j["rounds"].int ?: return null, fromB64u(j["key"].string ?: return null) ?: return null)
    }
}

@Stable class Keep(files: File, private val seal: Seal, private val open: (String) -> Folder, private val release: (String) -> Unit = {}) {
    private val note = File(files, "keep.sealed")
    /** The folder, as long as it can be reached. */
    var root by mutableStateOf<Folder?>(null)
        private set
    /** It was chosen, and cannot be opened: why. */
    var lost by mutableStateOf<String?>(null)
        private set
    private var place by mutableStateOf<String?>(null)
    val chosen: Boolean get() = place != null
    /** With it services are kept too. */
    private var key by mutableStateOf<PasswordKey?>(null)
    val hasPassword: Boolean get() = key != null
    /** Something changed that is not in the folder yet, and what was deleted meanwhile. */
    var behind = false
        private set
    private var owed: List<String> = emptyList()
    /** Writing to the folder: one thing after the other, and never in the way of the screen. */
    private val hand = Executors.newSingleThreadExecutor { Thread(it, "keep").apply { isDaemon = true } }

    init {
        val j = try { if (note.exists() && seal.there) Json.orNull(seal.open(note.readBytes()).decodeToString()) else null } catch (_: Exception) { null } ?: Json.Null
        place = j["place"].string
        key = PasswordKey.read(j["key"])
        behind = j["behind"].bool
        owed = j["owed"].strings
    }

    private fun remember() {
        try { if (place == null) note.delete() else writeWhole(note, seal.close(some("place" to place, "key" to key?.json(), "behind" to behind, "owed" to owed).write().toByteArray())) } catch (_: Exception) {}
    }

    /** Looks for the folder. True: it was not there before, and is now. */
    suspend fun find(): Boolean {
        val p = place ?: return false
        if (root != null) return false
        val f = open(p)
        val why = withContext(Dispatchers.IO) { f.trouble() }
        if (place != p) return false
        lost = why
        if (why == null) root = f
        return why == null
    }

    /** From now on everything is kept there. What is in another one stays there, and is not touched any more. */
    suspend fun use(new: String) {
        val f = open(new)
        withContext(Dispatchers.IO) {
            f.trouble()?.let { throw Failure("This folder cannot be used. $it") }
            f.write("Read me.txt", "The app coding keeps your chats and services here, because you turned on Keep my data. They stay when the app is deleted.\nAfter installing it again: Settings, Keep my data, Open a folder from before.\nTo have nothing left: turn Keep my data off in the app, or delete this folder.\n".toByteArray())
        }
        place?.takeIf { it != new }?.let(release)
        place = new
        root = f
        lost = null
        behind = false
        owed = emptyList()
        remember()
    }

    /** Whether there are services in it that this app cannot open yet. */
    suspend fun locked(): Boolean = withContext(Dispatchers.IO) { root?.let { r -> quietlyIo { r.read("services.sealed") }?.let { key?.open("services", it) == null } } ?: false }

    /** For what is in the folder already. False: it is another one. */
    suspend fun unlock(password: String): Boolean = withContext(Dispatchers.Default) {
        val d = root?.let { r -> quietlyIo { r.read("services.sealed") } } ?: return@withContext false
        val j = Json.orNull(d.decodeToString()) ?: return@withContext false
        val rounds = j["rounds"].int?.takeIf { it in 1..10_000_000 } ?: return@withContext false
        val k = PasswordKey.of(password, fromB64u(j["salt"].string ?: "") ?: return@withContext false, rounds)
        if (k.open("services", d) == null) return@withContext false
        withContext(Dispatchers.Main) { key = k; remember() }
        true
    }

    /** Services are kept from now on, closed with it. */
    suspend fun password(password: String) {
        val k = withContext(Dispatchers.Default) { PasswordKey.of(password) }
        key = k
        remember()
    }

    /** Nothing outlives the app from now on: the folder goes. False: it cannot be reached, and is still there. */
    suspend fun stop(): Boolean {
        settle()
        val r = root
        val p = place
        root = null
        place = null
        lost = null
        key = null
        behind = false
        owed = emptyList()
        remember()
        val gone = r != null && withContext(Dispatchers.IO) { try { r.remove(""); true } catch (_: IOException) { false } }
        p?.let(release)
        return gone
    }

    // ---- while it cannot be reached ----------------------------------------------------------------------

    private fun fallBehind(deleted: String? = null) {
        if (!chosen || behind && deleted == null) return
        behind = true
        if (deleted != null) owed = owed + deleted
        remember()
    }

    /** The folder is there again: `everything` writes what is in the app now. */
    fun catchUp(everything: () -> Unit) {
        if (root == null || !behind) return
        owed.forEach(::remove)
        behind = false
        owed = emptyList()
        everything()
        remember()
    }

    // ---- what is in it -----------------------------------------------------------------------------------

    private fun later(f: (Folder) -> Unit) {
        val r = root ?: return
        hand.execute { try { f(r) } catch (_: IOException) { missed = true } }
    }
    /** Something could not be written: the folder is looked at again when the app comes back. */
    @Volatile private var missed = false

    suspend fun look() {
        if (!missed) return
        missed = false
        root = null
        fallBehind()
        find()
    }

    fun write(path: String, d: ByteArray) { if (root == null) fallBehind() else later { it.write(path, d) } }

    /** Copies what is not there yet. */
    fun copy(from: File, path: String) = later { if (path.substringAfterLast('/') !in it.list(path.substringBeforeLast('/')) && from.exists()) it.write(path, from.readBytes()) }
    fun remove(path: String) { if (root == null) fallBehind(path) else later { it.remove(path) } }

    fun seal(name: String, d: ByteArray) {
        val k = key ?: return
        write("$name.sealed", k.close(name, d))
    }

    /** null: not there, or closed with another password. */
    suspend fun unseal(name: String): ByteArray? = withContext(Dispatchers.IO) { root?.let { r -> quietlyIo { r.read("$name.sealed") }?.let { key?.open(name, it) } } }

    /** Brings the folders within one of them here, except those that are `known`. */
    fun fetch(path: String, into: File, known: Set<String>) {
        val r = root ?: return
        for (n in quietlyIo { r.list(path) } ?: emptyList()) if (n !in known && Regex("[A-Za-z0-9-]+").matches(n)) quietlyIo {
            // The chat itself last: without it the others are nothing.
            for (f in r.list("$path/$n").sortedBy { it == "chat.json" }) if (Regex("[A-Za-z0-9.-]+").matches(f) && !f.endsWith(".new")) r.read("$path/$n/$f")?.let { writeWhole(File(File(into, n), f), it) }
        }
    }

    /** Until everything is written. */
    suspend fun settle() = withContext(hand.asCoroutineDispatcher()) {}

    private fun <T> quietlyIo(f: () -> T): T? = try { f() } catch (_: IOException) { null }

    companion object { const val NAME = "coding data" }
}
