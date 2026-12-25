package io.github.aes_gcm.coding

import io.github.aes_gcm.coding.core.*
import org.junit.Assert.*
import org.junit.Test
import java.security.GeneralSecurityException
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec

private fun hex(s: String) = ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
private fun key(j: Json) = DhKey(hex(j.string!!))

class NoiseTest {
    @Test fun publishedVectors() {
        val vectors = Json.parse(javaClass.classLoader!!.getResource("noise-vectors.json")!!.readText()).array
        assertEquals(setOf("KK", "IKpsk1"), vectors.map { it["protocol_name"].string!!.split('_')[1] }.toSet())
        for (v in vectors) {
            val pattern = Handshake.Pattern.valueOf(v["protocol_name"].string!!.split('_')[1])
            val (i, r) = key(v["init_static"]) to key(v["resp_static"])
            val psk = if (pattern == Handshake.Pattern.IKpsk1) hex(v["init_psks"].array[0].string!!) else null
            val a = Handshake(pattern, true, hex(v["init_prologue"].string!!), i, r.public, psk, key(v["init_ephemeral"]))
            val b = Handshake(pattern, false, hex(v["resp_prologue"].string!!), r, if (pattern == Handshake.Pattern.KK) i.public else null, psk, key(v["resp_ephemeral"]))
            val m = v["messages"].array.map { hex(it["payload"].string!!) to hex(it["ciphertext"].string!!) }
            assertArrayEquals(m[0].second, a.write(m[0].first))
            assertArrayEquals(m[0].first, b.read(m[0].second))
            assertArrayEquals(m[1].second, b.write(m[1].first))
            assertArrayEquals(m[1].first, a.read(m[1].second))
            val (x, y) = a.finish() to b.finish()
            v["handshake_hash"].string?.let { assertArrayEquals(hex(it), x.binding) }
            assertArrayEquals(x.binding, y.binding)
            assertArrayEquals(i.public, y.remote)
            assertArrayEquals(r.public, x.remote)
            assertTrue(m.size >= 4)
            m.drop(2).forEachIndexed { n, (plain, closed) ->
                val (from, to) = if (n % 2 == 0) x.send to y.receive else y.send to x.receive
                assertArrayEquals(closed, from.encrypt(plain))
                assertArrayEquals(plain, to.decrypt(closed))
            }
        }
    }

    @Test fun wrongKeysPurposesAndBytesAreRefused() {
        val (p, h) = DhKey() to DhKey()
        fun answer(phone: DhKey, rs: ByteArray, prologue: Byte, change: Boolean = false): ByteArray {
            val m = Handshake(Handshake.Pattern.KK, true, byteArrayOf(prologue), phone, rs).write()
            if (change) m[40] = (m[40].toInt() xor 1).toByte()
            return Handshake(Handshake.Pattern.KK, false, byteArrayOf(1), h, p.public).read(m)
        }
        assertEquals(0, answer(p, h.public, 1).size)
        fun refused(f: () -> Unit) = assertThrows(GeneralSecurityException::class.java) { f() }
        refused { answer(DhKey(), h.public, 1) }
        refused { answer(p, DhKey().public, 1) }
        refused { answer(p, h.public, 2) }
        refused { answer(p, h.public, 1, change = true) }
        // A public key made to give a known secret.
        refused { answer(p, ByteArray(32), 1) }
    }

    @Test fun messagesOfAnySizeInOrderOnly() {
        val (p, h) = DhKey() to DhKey()
        val a = Handshake(Handshake.Pattern.KK, true, byteArrayOf(1), p, h.public)
        val b = Handshake(Handshake.Pattern.KK, false, byteArrayOf(1), h, p.public)
        b.read(a.write())
        a.read(b.write())
        val (x, y) = SecureChannel(a.finish()) to SecureChannel(b.finish())
        for (n in listOf(0, 1, 59_999, 60_000, 60_001, 200_000)) {
            val m = randomBytes(n)
            val frames = x.seal(m)
            assertEquals(maxOf(1, (n + 59_999) / 60_000), frames.size)
            var got: ByteArray? = null
            for (f in frames) got = y.open(f)
            assertArrayEquals(m, got)
        }
        val two = x.seal("1".toByteArray()) + x.seal("2".toByteArray())
        assertThrows(GeneralSecurityException::class.java) { y.open(two[1]) }
    }
}

class LinkTest {
    private val code = (byteArrayOf(1) + ByteArray(20) { 7 } + ByteArray(32) { 8 } + ByteArray(16) { 9 }).b64u

    @Test fun readsAddressesAndCodes() {
        val l = Link.read(" https://relay.example.workers.dev/Zx81kQp0secret/#p=$code\n")!!
        assertArrayEquals(ByteArray(20) { 7 }, l.host)
        assertArrayEquals(ByteArray(32) { 8 }, l.key)
        assertArrayEquals(ByteArray(16) { 9 }, l.secret)
        assertEquals("https://relay.example.workers.dev/Zx81kQp0secret/", l.site)
        assertNull(Link.read(code)!!.site)
        for (bad in listOf("", "hello", "https://example.com/", "https://example.com/#p=abc", code.dropLast(4), "2" + code.drop(1))) assertNull(bad, Link.read(bad))
        // Nothing but the encrypted web, except in tests.
        for (site in listOf("http://relay.example.com/x/", "ftp://a.b/", "https://me@relay.example.com/x/", "https://relay.example.com/x")) assertNull(site, Link.read("$site#p=$code")?.site)
    }

    @Test fun originsAsABrowserWritesThem() {
        assertEquals("https://a.example.com", origin("https://a.example.com/x/"))
        assertEquals("https://a.example.com", origin("https://a.example.com:443/x/"))
        assertEquals("http://localhost:8787", origin("http://localhost:8787/x/"))
    }

    @Test fun theUnlockIsAPasskeySignature() {
        val key = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
        val bindings = listOf(randomBytes(32), randomBytes(32))
        val a = Assertion("id", "https://a.example.com/secret/", bindings)
        val j = a.json(Signature.getInstance("SHA256withECDSA").run { initSign(key.private); update(a.signed); sign() })
        val client = fromB64u(j["clientDataJSON"].string!!)!!
        val data = fromB64u(j["authenticatorData"].string!!)!!
        val c = Json.parse(client.decodeToString())
        assertEquals("webauthn.get", c["type"].string)
        assertEquals("https://a.example.com", c["origin"].string)
        assertFalse(c["crossOrigin"].bool)
        assertEquals(sha256("coding-remote unlock".toByteArray(), bindings[0], bindings[1]).b64u, c["challenge"].string)
        assertArrayEquals(sha256("a.example.com".toByteArray()) + byteArrayOf(5, 0, 0, 0, 0), data)
        assertTrue(Signature.getInstance("SHA256withECDSA").run { initVerify(key.public); update(data + sha256(client)); verify(fromB64u(j["signature"].string!!)) })
        assertEquals(bindings.map { it.b64u }, j["bindings"].strings)
    }
}

class JsonTest {
    @Test fun roundTrip() {
        val j = obj("a" to 1, "b" to listOf(true, null, "ж/🙂\n\"\\"), "c" to obj("d" to 1_766_500_000_123))
        assertEquals(j, Json.parse(j.write()))
        assertEquals("1766500000123", json(1_766_500_000_123).write())
        assertTrue(!j["a"].bool && j["b"].array[0].bool && j["b"].array[0].number == null)
        assertEquals(Json.parse(" [1.5e3, -2, true , {} , []] "), json(listOf(1500, -2, true, obj(), emptyList<Any>())))
    }

    @Test fun halfOfAnEmoji() {
        assertEquals("a\ufffd", Json.parse("{\"t\":\"a\\ud83d\"}")["t"].string)
        assertEquals("🙂", Json.parse("{\"t\":\"\\ude42b\",\"u\":\"\\ud83d\\ude42\"}")["u"].string)
        assertEquals("\\ud83d", Json.parse("{\"t\":\"\\\\ud83d\"}")["t"].string)
        assertEquals("\"\\ufffdx\"", json("\ud83dx").write())
        for (bad in listOf("{", "", "[1,]", "{\"a\" 1}", "nul", "1 2", "\"a", "[".repeat(100_000))) assertThrows(bad.take(10), Failure::class.java) { Json.parse(bad) }
    }
}
