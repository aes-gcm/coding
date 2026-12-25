// What a model may use in a chat, what it remembers, and the servers that offer more. And the folder that outlives the app.
package io.github.aes_gcm.coding.screens

import android.content.ClipboardManager
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.aes_gcm.coding.R
import io.github.aes_gcm.coding.core.*
import io.github.aes_gcm.coding.ui.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@Composable private fun box(): ToolBox = LocalPhone.current.chats.tools

@Composable fun ToolsScreen(back: () -> Unit) {
    val phone = LocalPhone.current
    val t = box()
    val s = t.settings
    fun to(r: Route) { phone.path = phone.path + r }
    FormScreen("Tools", back) {
        Group(foot = "A model then uses them by itself when they help. Each one makes a question a little longer for the service that answers.") { switch("Use tools", s.on) { t.settings = t.settings.copy(on = it) } }
        if (!s.on) return@FormScreen
        Group(foot = "Android asks you before the first use of the calendar, Health Connect, your place and notifications. What a tool finds goes to the service whose model you chat with. Places come from OpenStreetMap, the weather from Open-Meteo.") {
            for (k in Kit.entries) switch(k.title, t.has(k), k.about, k.icon) { on -> t.settings = t.settings.copy(off = if (on) t.settings.off - k else t.settings.off + k) }
        }
        Group {
            item("Draw with", s.painter?.let { shortModel(it.model) } ?: "Not chosen") { to(Route.Painter) }
            item("Search with", s.search.title) { to(Route.Search) }
            item("What it remembers", if (s.memory.isEmpty()) "Nothing yet" else "${s.memory.size}") { to(Route.Memory) }
            item("Reminders", phone.reminders.list.count { !it.done }.let { if (it == 0) "None" else "$it" }) { to(Route.Reminders) }
            item("MCP servers", if (s.servers.isEmpty()) "None" else "${s.servers.size}") { to(Route.Servers) }
        }
        Group(foot = "Deleting events and reminders, and requests that send something to an address. Everything else it does without asking.") { switch("Ask me before it deletes or sends", s.asks) { t.settings = t.settings.copy(asks = it) } }
    }
}

/** Which model draws. The one that talks asks it by itself. */
@Composable fun PainterScreen(back: () -> Unit) {
    val phone = LocalPhone.current
    val chats = phone.chats
    val t = box()
    var query by remember { mutableStateOf("") }
    var trying by remember { mutableStateOf(false) }
    var said by remember { mutableStateOf("") }
    var made by remember { mutableStateOf<ImageBitmap?>(null) }
    val now = t.settings.painter
    val name = query.trim()
    val services = chats.providers.filter { it.format == Provider.Format.openai }
    fun choose(p: Painter?) { t.settings = t.settings.copy(painter = p); said = ""; made = null }
    FormScreen("Draw with", back) {
        if (services.isEmpty()) Group(foot = "Pictures are drawn by a service that has a model for it, such as OpenAI or OpenRouter.") { item("Add a service") { phone.path = listOf(Route.Settings, Route.Providers) } } else Group { field(query, "Search, or write a model's name", plain = true) { query = it } }
        for (p in services) {
            // The one chosen by its name is in no list.
            val all = (p.painters + listOfNotNull(now?.takeIf { it.source == p.id }?.model)).distinct().filter { name.isEmpty() || it.contains(name, true) }
            if (all.isNotEmpty()) Group(p.name) { for (m in all) pick(m, on = now == Painter(p.id, m)) { choose(Painter(p.id, m)) } }
        }
        if (name.isNotEmpty()) Group(foot = "For a model that is not in the list: write its name exactly as the service does.") { for (p in services) if (name !in p.painters) button("Use \"$name\" from ${p.name}") { choose(Painter(p.id, name)); query = "" } }
        if (now != null) {
            Group(foot = "Draws a lighthouse. The service charges for it as for any picture.") {
                button(if (trying) "Drawing" else "Try it", busy = trying) {
                    trying = true
                    said = ""
                    made = null
                    val began = System.currentTimeMillis()
                    phone.scope.launch {
                        try {
                            made = bitmap(chats.draw("A small white lighthouse on a green cliff at sunset, calm sea, soft light, detailed illustration", Shape.square))
                            said = "It works: ${duration((System.currentTimeMillis() - began) / 1000.0)}."
                        } catch (e: CancellationException) { throw e } catch (e: Exception) { said = said(e) } finally { trying = false }
                    }
                }
                if (said.isNotEmpty()) words(said)
                made?.let { row { Image(it, "Picture", Modifier.fillMaxWidth().padding(12.dp).clip(RoundedCornerShape(12.dp)), contentScale = ContentScale.FillWidth) } }
            }
            Group(foot = "Then no model is asked for pictures any more.") { button("Draw with none") { choose(null) } }
        }
    }
}

@Composable fun SearchScreen(back: () -> Unit) {
    val phone = LocalPhone.current
    val t = box()
    val s = t.settings.search
    var trying by remember { mutableStateOf(false) }
    var said by remember { mutableStateOf("") }
    FormScreen("Search with", back) {
        Group(foot = "DuckDuckGo costs nothing, but sometimes refuses to answer a program. With a key it always works.") { for (x in SearchService.entries) pick(x.title, x.about, s == x) { t.settings = t.settings.copy(search = x); said = "" } }
        if (s != SearchService.duckduckgo) androidx.compose.runtime.key(s) { Group(s.title) { key(t.settings.keys[s.name] ?: "") { t.settings = t.settings.copy(keys = t.settings.keys + (s.name to it)) } } }
        Group(foot = said) {
            button(if (trying) "Searching" else "Try it", busy = trying) {
                trying = true
                said = ""
                phone.scope.launch {
                    said = try { val r = Search.run("weather on the moon", s, t.settings.keys[s.name]?.trim() ?: ""); if (r.all.isEmpty()) "It answered, but found nothing." else "It works: ${r.all.size} results." } catch (e: CancellationException) { throw e } catch (e: Exception) { said(e) }
                    trying = false
                }
            }
        }
    }
}

@Composable fun MemoryScreen(back: () -> Unit) {
    val t = box()
    var new by remember { mutableStateOf("") }
    fun add() { val w = new.trim(); new = ""; if (w.isNotEmpty()) t.settings = t.settings.copy(memory = t.settings.memory + Fact(ToolBox.shortId(), w, System.currentTimeMillis())) }
    val last by rememberUpdatedState(::add)
    DisposableEffect(Unit) { onDispose { last() } }
    FormScreen("Memory", back) {
        Group(foot = "Sent along with every chat that may use the memory. Tell a model to remember something, or write it here.") {
            for (f in t.settings.memory) row {
                androidx.compose.runtime.key(f.id) {
                    RowBox {
                        Field(f.text, { v -> t.settings = t.settings.copy(memory = t.settings.memory.map { if (it.id == f.id) it.copy(text = v) else it }) }, "Something to remember", Modifier.weight(1f), lines = 1..6)
                        PlainIcon(R.drawable.ic_do_not_disturb_on, "Forget it", size = 22.dp) { t.settings = t.settings.copy(memory = t.settings.memory.filter { it.id != f.id }) }
                    }
                }
            }
            row { RowBox { Field(new, { new = it }, "Add something", Modifier.weight(1f), lines = 1..6); if (new.isNotBlank()) PlainText("Add", style = T.body.semi) { add() } } }
        }
        if (t.settings.memory.isNotEmpty()) Group { sure("Forget everything", "Forget everything it remembers?", "Forget") { t.settings = t.settings.copy(memory = emptyList()) } }
    }
}

/** What a model has put on the list: Android has none of its own. */
@Composable fun RemindersScreen(back: () -> Unit) {
    val r = LocalPhone.current.reminders
    LaunchedEffect(Unit) { r.load() }
    FormScreen("Reminders", back) {
        val (done, open) = r.list.sortedBy { it.due ?: Long.MAX_VALUE }.partition { it.done }
        @Composable fun line(x: Reminder) {
            RowBox({ r.put(x.copy(done = !x.done)) }) {
                Icon(if (x.done) R.drawable.ic_check_circle_fill else R.drawable.ic_radio_button_unchecked, 24.dp, if (x.done) C.ink else C.tertiary, label = if (x.done) "Done" else "Open")
                Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
                    Text(x.title, color = if (x.done) C.secondary else C.ink)
                    val about = listOfNotNull(x.due?.let { if (x.day) ToolBox.moment(it).substringBefore(',') else ToolBox.moment(it) }, x.notes.ifEmpty { null }).joinToString("\n")
                    if (about.isNotEmpty()) Text(about, color = C.secondary, style = T.subheadline)
                }
                var asking by remember { mutableStateOf(false) }
                PlainIcon(R.drawable.ic_delete, "Delete", size = 22.dp) { asking = true }
                if (asking) Sure("Delete the reminder \"${x.title}\"?", "Delete", { asking = false }) { r.remove(x.id) }
            }
        }
        if (r.list.isEmpty()) Group(foot = "Tell a model in a chat to remind you of something: it is put on this list, and a notification comes when it is due.") { words("No reminders") } else {
            if (open.isNotEmpty()) Group { for (x in open) row { androidx.compose.runtime.key(x.id) { line(x) } } }
            if (done.isNotEmpty()) Group("Done") { for (x in done) row { androidx.compose.runtime.key(x.id) { line(x) } } }
        }
    }
}

@Composable fun ServersScreen(back: () -> Unit) {
    val phone = LocalPhone.current
    val context = LocalContext.current
    val t = box()
    var editing by remember { mutableStateOf<Server?>(null) }
    var config by remember { mutableStateOf<String?>(null) }
    FormScreen("MCP servers", back) {
        if (t.settings.servers.isNotEmpty()) Group {
            for (s in t.settings.servers) row {
                RowBox({ editing = s }) {
                    Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) { Text(s.name); Text(if (s.tools.isEmpty()) "Not connected yet" else "${s.tools.size} ${if (s.tools.size == 1) "tool" else "tools"}", color = C.secondary, style = T.subheadline) }
                    Toggle(s.on) { on -> t.settings = t.settings.copy(servers = t.settings.servers.map { if (it.id == s.id) it.copy(on = on) else it }) }
                }
            }
        }
        Group(foot = "Servers that are reached by an address (Streamable HTTP). Their tools are offered to every model in a chat.") {
            button("Add a server") { editing = Server() }
            button("Paste a configuration") { config = context.getSystemService(ClipboardManager::class.java).primaryClip?.getItemAt(0)?.text?.toString() ?: "" }
        }
    }
    editing?.let { s -> androidx.compose.runtime.key(s.id) { ServerSheet(s, t.settings.servers.none { it.id == s.id }) { editing = null } } }
    config?.let { c ->
        Sheet({ config = null }, whole = true) { hand ->
            var busy by remember { mutableStateOf(false) }
            SheetHead("Configuration", close = { hand.close() }) {
                if (busy) Spinner(24.dp) else RoundButton(R.drawable.ic_check, "Add", enabled = c.isNotBlank(), filled = true) {
                    busy = true
                    phone.scope.launch {
                        phone.attempt {
                            val silent = ArrayList<String>()
                            val new = Server.configuration(c).map { s -> try { phone.permits.network(s.address); s.copy(tools = s.look()) } catch (e: CancellationException) { throw e } catch (_: Exception) { silent += s.name; s } }
                            t.settings = t.settings.copy(servers = t.settings.servers.filter { s -> new.none { it.name == s.name } } + new)
                            hand.close()
                            phone.say(if (silent.isEmpty()) "Added ${new.size}" else "Added, but no answer from ${silent.joinToString(", ")}. Tap it to see why.")
                        }
                        busy = false
                    }
                }
            }
            Form { Group(foot = "As Claude, Cursor and others keep it.", panel = true) { field(c, "{ \"mcpServers\": { … } }", plain = true, lines = 8..24, mono = true) { config = it } } }
        }
    }
}

@Composable private fun ServerSheet(first: Server, new: Boolean, close: () -> Unit) = Sheet(close, whole = true) { hand ->
    val phone = LocalPhone.current
    val t = box()
    var s by remember { mutableStateOf(first) }
    val headers = remember { mutableStateListOf<Pair<String, String>>().apply { addAll(first.headers.toList()) } }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    fun save() {
        busy = true
        error = ""
        phone.scope.launch {
            try {
                var x = s.copy(address = s.address.trim().let { if ("://" in it) it else "https://$it" }, headers = headers.map { it.first.trim() to it.second.trim() }.filter { it.first.isNotEmpty() && it.second.isNotEmpty() }.toMap())
                if (x.name.isBlank()) x = x.copy(name = hostOf(x.address) ?: "server")
                phone.permits.network(x.address)
                x = x.copy(tools = x.look())
                val all = t.settings.servers
                t.settings = t.settings.copy(servers = if (all.any { it.id == x.id }) all.map { if (it.id == x.id) x else it } else all + x)
                phone.say("${x.name}: ${x.tools.size} ${if (x.tools.size == 1) "tool" else "tools"}")
                hand.close()
            } catch (e: CancellationException) { throw e } catch (e: Exception) { error = said(e) } finally { busy = false }
        }
    }
    SheetHead(s.name.ifBlank { "New server" }, close = { hand.close() }) { if (busy) Spinner(24.dp) else RoundButton(R.drawable.ic_check, "Save", enabled = s.address.isNotBlank(), filled = true) { save() } }
    Form {
        Group(foot = error, bad = true, panel = true) {
            field(s.name, "Name") { s = s.copy(name = it) }
            field(s.address, "Address, such as https://example.com/mcp", plain = true, kind = KeyboardType.Uri) { s = s.copy(address = it) }
        }
        Group("Headers", "For servers that want a key. They go only to this address.", panel = true) {
            headers.forEachIndexed { i, (name, value) ->
                row {
                    RowBox {
                        Column(Modifier.weight(1f), Arrangement.spacedBy(6.dp)) {
                            Field(name, { headers[i] = it to value }, "Name, such as Authorization", plain = true, style = T.body.medium)
                            Field(value, { headers[i] = name to it }, "Value, such as Bearer …", plain = true, style = T.command)
                        }
                        PlainIcon(R.drawable.ic_do_not_disturb_on, "Remove", size = 22.dp) { headers.removeAt(i) }
                    }
                }
            }
            button("Add a header") { headers += if (headers.isEmpty()) "Authorization" to "Bearer " else "" to "" }
        }
        if (s.tools.isNotEmpty()) Group("Tools", panel = true) { for (x in s.tools) row { RowBox { Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) { Text(x.name, style = T.body.medium); if (x.about.isNotEmpty()) Text(x.about, color = C.secondary, style = T.subheadline, maxLines = 3, overflow = TextOverflow.Ellipsis) } } } }
        if (!new) Group(panel = true) { sure("Remove this server", "Remove ${s.name}?", "Remove") { t.settings = t.settings.copy(servers = t.settings.servers.filter { it.id != s.id }); hand.close() } }
    }
}

// ---- the folder that outlives the app -----------------------------------------------------------------------------

/** Where the panel of Android begins: the top of the storage itself cannot be chosen. */
private val DOCUMENTS = android.provider.DocumentsContract.buildDocumentUri("com.android.externalstorage.documents", "primary:Documents")

@Composable fun KeepScreen(back: () -> Unit) {
    val phone = LocalPhone.current
    val context = LocalContext.current
    val keep = phone.keep
    var busy by remember { mutableStateOf(false) }
    /** What is asked for: a password for a new folder, or the one of a folder from before. */
    var asking by remember { mutableStateOf<Boolean?>(null) }
    fun work(f: suspend () -> Unit) { busy = true; phone.scope.launch { try { f() } finally { busy = false } } }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { u: Uri? ->
        if (u != null) work {
            phone.attempt {
                TreeFolder.hold(context, u)
                keep.use(u.toString())
                if (keep.locked()) asking = true else if (!keep.hasPassword) asking = false else phone.bringTogether()
            }
        }
    }
    val steps = @Composable { all: List<String> -> all.forEachIndexed { i, s -> Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) { Text("${i + 1}", style = T.body.semi.digits); Text(s) } } }
    fun Rows.explain(text: String, vararg all: String) = row { RowBox { Column(Modifier.weight(1f).padding(vertical = 4.dp), Arrangement.spacedBy(12.dp)) { Text(text); steps(all.toList()) } } }
    FormScreen("Keep my data", back) {
        if (keep.root != null) {
            Group(foot = "After installing the app again: Settings, Keep my data, and open the same folder. Computers have to be linked again: their key never leaves the app.") {
                row { RowBox { Icon(R.drawable.ic_check_circle_fill, 24.dp, C.good); Text("On", style = T.body.semi) } }
                words("Your chats${if (keep.hasPassword) " and services" else ""} stay on this phone when you delete the app, in the folder \"${keep.root?.shown}\".")
            }
            Group(foot = if (keep.hasPassword) "Services with their keys, tools and memory are in the folder too, closed with your password. Without it nobody can open them, and nobody can find it out for you." else "Services with their keys, tools and memory are not kept. Choose a password, and they are in the folder too, closed with it.") { button(if (keep.hasPassword) "Change the password" else "Keep the services too", !busy, busy = busy) { asking = false } }
            Group { button("Choose another folder", !busy) { picker.launch(DOCUMENTS) } }
        } else if (keep.chosen) {
            Group(foot = keep.lost?.let { "Why: $it" }) {
                explain("The folder \"${Keep.NAME}\" cannot be opened any more. Open it again, and everything in it is used as before.", "Tap the button below", "Go to the folder in which \"${Keep.NAME}\" is", "Tap Use this folder, then Allow")
                button("Open the folder", !busy, strong = true, busy = busy) { picker.launch(DOCUMENTS) }
            }
        } else {
            Group(foot = "It makes the folder \"${Keep.NAME}\" there. Whoever can read the files of this phone can read the chats in it.") {
                explain("Off: when you delete the app, everything in it is deleted too. Turn it on, and your chats, and services if you like, also stay in a folder of this phone.", "Tap the button below", "Android shows the folder Documents; go to another one if you like", "Tap Use this folder, then Allow")
                button("Turn on and choose the place", !busy, strong = true, busy = busy) { picker.launch(DOCUMENTS) }
            }
            Group(foot = "If \"${Keep.NAME}\" is on this phone already: choose the folder it is in, and everything in it is used again.") { button("Open a folder from before", !busy) { picker.launch(DOCUMENTS) } }
        }
        if (keep.chosen) Group(foot = "Turn it off before you delete the app if nothing shall be left on this phone.") {
            sure("Turn off", if (keep.root == null) "The app forgets the folder. If it is still there, delete it yourself." else "The folder \"${Keep.NAME}\" is deleted. Everything stays in the app, and goes together with it when you delete the app.", if (keep.root == null) "Turn off" else "Turn off and delete the folder", !busy) {
                work { phone.say(if (keep.stop()) "Off. The folder is deleted, and everything is only in the app." else "Off. If the folder \"${Keep.NAME}\" is still there, delete it yourself.") }
            }
        }
    }
    asking?.let { before -> PasswordSheet(before, { asking = null; work { phone.bringTogether() } }) }
}

/** `before`: the one that the folder was closed with. Otherwise a new one is chosen. */
@Composable private fun PasswordSheet(before: Boolean, done: () -> Unit) = Sheet(done, whole = true) { hand ->
    val phone = LocalPhone.current
    val keep = phone.keep
    var one by remember { mutableStateOf("") }
    var two by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    fun go() {
        error = if (!before && one.length < 8) "Take at least 8 letters: it protects your keys." else if (!before && one != two) "The two are not the same." else ""
        if (error.isNotEmpty() || busy) return
        busy = true
        phone.scope.launch {
            if (before) { if (keep.unlock(one)) hand.close() else error = "This is not the password of this folder." } else { keep.password(one); hand.close() }
            busy = false
        }
    }
    SheetHead(if (before) "Your services from before" else "A password for your keys", close = { hand.close() })
    Form {
        Group(foot = error.ifEmpty { if (before) "The services in this folder are closed with the password that you chose then." else "Services with their keys, tools and memory are kept in the folder too, closed with it. Write it down: nobody can find it out for you." }, bad = error.isNotEmpty(), panel = true) {
            field(one, "Password", plain = true, mono = true, kind = KeyboardType.Password, done = { if (before) go() }) { one = it }
            if (!before) field(two, "The same once more", plain = true, mono = true, kind = KeyboardType.Password, done = ::go) { two = it }
        }
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            MainButton(if (before) "Open" else "Keep them", enabled = one.isNotEmpty(), busy = busy) { go() }
            MainButton(if (before) "Go on without them" else "Only the chats", quiet = true, enabled = !busy) { hand.close() }
        }
    }
}
