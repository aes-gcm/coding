package io.github.aes_gcm.coding

import io.github.aes_gcm.coding.core.*
import io.github.aes_gcm.coding.screens.CodeReader
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File

/** The app's side against a real relay and a real computer: android/test/chain.mjs starts them, and this. Without it there is nothing to do. */
class ChainTest {
    private class OnDesk : Desk {
        override val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
        val drafts = HashMap<String, Draft>()
        val said = ArrayList<String>()
        override suspend fun <T> attempt(f: suspend () -> T): T? = try { f() } catch (e: Failure) { said += e.text; null }
        override fun say(text: String) { said += text }
        override fun draft(id: String) = drafts.getOrPut(id, ::Draft)
        override fun onScreen(t: Talk) = true
        override fun tellActive() {}
    }

    private suspend fun until(what: String, f: () -> Boolean) {
        for (i in 0 until 600) { if (f()) return; delay(20) }
        fail("waited in vain for: $what")
    }

    @Test fun fromTheCodeToTheAnswer() = temporary { d ->
        val file = File("build/chain.json")
        assumeTrue("started by android/test/chain.mjs", file.exists())
        val c = Json.parse(file.readText())

        // ---- the code, as the camera sees it: 5 points for each square, on a ground that is not quite even
        val rows = c["qr"].strings
        val n = rows.size * 5
        val row = n + 13
        val light = ByteArray(row * n) { i -> val (y, x) = i / row to i % row; (if (x < n && rows[y / 5][x / 5] == '#') 30 + x % 7 else 210 - y % 11).toByte() }
        assertEquals(c["link"].string, CodeReader().read(light, row, n, n))
        assertEquals("light on dark", c["link"].string, CodeReader().read(ByteArray(light.size) { (255 - (light[it].toInt() and 255)).toByte() }, row, n, n))

        // ---- linking
        val link = Link.read(c["link"].string!!)!!
        val signer = PlainSigner()
        val vault = Vault(d, OpenSeal(), signer)
        val saved = SavedHost(link.host.b64u, link.key.b64u, link.site!!, "Computer")
        val h = Host(saved, vault.key, link)
        h.connect()
        h.settled(8000)
        assertEquals(Host.Phase.Locked, h.phase)
        assertEquals("Mac", h.name)
        assertThrows("before the signature it answers nothing", Failure::class.java) { kotlinx.coroutines.runBlocking { h.request("chats") } }
        val me = vault.identity(new = true)
        h.link("Pixel app", me.credentialId, me.passkey, vault.sign("Link", link.site!!, listOf(h.binding!!)))
        until("the computer to take it: ${h.error}") { h.phase == Host.Phase.Ready }
        vault.save(listOf(saved))

        // ---- a session, from its first message on
        val desk = OnDesk()
        val t = Talk(h, Talk.Place.New, desk)
        t.load()
        assertEquals("One", t.startModel?.name)
        t.cwd = c["folder"].string!!
        t.name = "Shop"
        val sending = async { t.send(Outgoing("Please run it")) }
        until("the window") { t.opening }
        assertEquals("Please run it", t.echo?.text)
        assertTrue(desk.said.joinToString(), sending.await())
        until("the question") { t.ask != null }
        val p = t.ask!!.body as Ask.Permission
        assertEquals("mkdir -p made && echo one two", p.command)
        assertTrue(t.answer(t.ask!!, obj("action" to "allow")))
        until("the answer") { t.state?.busy == false && t.entries.any { it.item.text == "Done, all of it 🙂." } }
        assertNull(t.echo)
        val tool = t.entries.first { it.kind == Item.Kind.tool }
        assertEquals("done", tool.item.tool!!.status)
        assertTrue("one two" in t.detail(tool.id).text!!)
        assertEquals(1, h.sessions.size)

        // ---- something is written while it works, and it does not wait
        assertTrue(t.send(Outgoing("slow please")))
        until("the words") { t.entries.last().item.text.contains("word 3") }
        assertTrue(t.send(Outgoing("And this")))
        until("the queue") { t.state?.queued == listOf("And this") }
        t.sendNow()
        until("the second message") { t.state?.busy == false && t.entries.count { it.item.mine } == 3 }
        assertTrue("it was stopped", t.entries.any { it.item.interrupted })

        // ---- dictation: the computer writes it down, and a service with a key of one's own
        val pcm = ByteArray(6400) { (it * 7).toByte() }
        val heard = ArrayList<String>()
        val on = object : Scribe.On { override fun text(all: String) { heard += all }; override fun end() {}; override fun level(l: Double) {}; override fun giveMicrophone() {} }
        ElevenScribe.base = c["speech"].string!!
        for (s in listOf(ComputerScribe(listOf(h)), ElevenScribe(c["speechKey"].string!!, ""))) {
            heard.clear()
            s.take(pcm)
            s.begin(on)
            repeat(8) { s.take(pcm); delay(60) }
            val all = s.finish(ByteArray(0))
            assertTrue("$s: $all", all.startsWith("Make the button a little larger"))
            assertTrue("$s: live", heard.isNotEmpty())
        }
        val wrong = ElevenScribe("wrong", "")
        wrong.begin(on)
        wrong.take(pcm)
        assertThrows("a wrong key is said", Provider.Refused::class.java) { kotlinx.coroutines.runBlocking { wrong.finish(pcm) } }

        // ---- the connection is made again by itself, and the ticket is enough
        val before = h.binding
        h.wake(0)
        until("another connection") { h.phase == Host.Phase.Ready && h.binding != null && !h.binding.contentEquals(before) }
        assertEquals(1, signer.asked)
        assertTrue(h.known && t.entries.isNotEmpty())

        // ---- locked: nothing of it is left, and only the finger opens it
        h.onClear = t::forget
        h.lock()
        assertTrue(!h.known && h.sessions.isEmpty() && h.mirrors.isEmpty() && t.entries.isEmpty())
        until("the lock") { h.phase == Host.Phase.Locked }
        val other = Assertion(me.credentialId, "https://elsewhere.example/x/", listOf(h.binding!!))
        h.unlock(other.json(signer.sign("", other.signed)))
        delay(400)
        assertNotEquals("signed for another site", Host.Phase.Ready, h.phase)
        until("the lock once more") { h.phase == Host.Phase.Locked && h.binding != null }
        h.unlock(vault.sign("Unlock", saved.site, listOf(h.binding!!)))
        until("the way in: ${h.error}") { h.phase == Host.Phase.Ready }
        t.load()
        until("the conversation") { t.entries.count { it.item.mine } == 3 }

        // ---- saved, found, and deleted
        File("build/chain.close").createNewFile()
        until("the end of the session") { t.gone }
        t.showSavedChat()
        t.load()
        assertTrue(t.entries.size > 5)
        h.refreshChats()
        assertEquals(1, h.chats!!.size)
        assertEquals(h.chats, h.find("run it"))
        h.deleteChat(h.chats!![0].id)
        h.refreshChats()
        assertTrue(h.chats!!.isEmpty())

        // ---- a code works once
        val again = Host(saved, DhKey(), link)
        again.connect()
        until("the refusal") { again.phase == Host.Phase.Refused }
        assertTrue("used already" in again.error)
        for (x in listOf(h, again)) x.stop()
    }
}
