// Services for the chat, computers, and the devices that may use them.
package io.github.aes_gcm.coding.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import io.github.aes_gcm.coding.BuildConfig
import io.github.aes_gcm.coding.R
import io.github.aes_gcm.coding.core.*
import io.github.aes_gcm.coding.ui.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.Locale

@Composable fun SettingsScreen(back: () -> Unit) {
    val phone = LocalPhone.current
    val chats = phone.chats
    val keep = phone.keep
    fun to(r: Route) { phone.path = phone.path + r }
    FormScreen("Settings", back) {
        Group("Chat") {
            item("Services", chats.providers.joinToString(", ") { it.name }.ifEmpty { "None yet" }, R.drawable.ic_key) { to(Route.Providers) }
            item("Tools", if (chats.tools.settings.on) "On" else "Off", R.drawable.ic_handyman) { to(Route.Tools) }
            if (phone.local.possible) item("Without internet", phone.local.summary, R.drawable.ic_smartphone) { to(Route.Local) }
            item("Instructions", if (chats.instructions.isEmpty()) "None" else "", R.drawable.ic_format_quote) { to(Route.Instructions) }
        }
        Group("Chat and Code") { item("Voice", chats.voice.service.title, R.drawable.ic_mic) { to(Route.Voice) } }
        Group("Code") {
            for (h in phone.hosts) item(h.name, h.status.text, R.drawable.ic_desktop_windows) { to(Route.Computer(h.id)) }
            item("Add a computer", icon = R.drawable.ic_add) { to(Route.Link) }
        }
        Group(foot = if (!keep.chosen) "Off: when you delete the app, everything in it is deleted too." else if (keep.root == null) "The folder \"${Keep.NAME}\" cannot be opened. Tap to open it again." else "On: your chats${if (keep.hasPassword) " and services" else ""} stay on this phone when you delete the app.") {
            item("Keep my data", if (keep.root != null) "On" else if (keep.chosen) "Folder not found" else "Off", R.drawable.ic_hard_drive) { to(Route.Keep) }
        }
        if (!phone.fresh) Group(foot = "They lock by themselves after 15 minutes without use. Your finger, your face or the code of this phone opens them.") { button("Lock the computers now") { phone.lock(); phone.path = emptyList() } }
        Group(foot = "Your chats are only on this phone, and no backup of Android has them.") { item("Version", BuildConfig.VERSION_NAME) }
    }
}

@Composable fun InstructionsScreen(back: () -> Unit) {
    val chats = LocalPhone.current.chats
    var text by rememberSaveable { mutableStateOf(chats.instructions) }
    // Not with every letter: it is closed and written into a file each time.
    LaunchedEffect(text) { delay(400); chats.instructions = text }
    DisposableEffect(Unit) { onDispose { chats.instructions = text } }
    FormScreen("Instructions", back) { Group(foot = "Sent along with every chat: what the model should know about you, and how it should answer.") { field(text, "Nothing", lines = 6..30) { text = it } } }
}

/** Who writes down what is said, and a place to try it. */
@Composable fun VoiceScreen(back: () -> Unit) {
    val phone = LocalPhone.current
    val context = LocalContext.current
    val chats = phone.chats
    val v = chats.voice
    val trial = remember { Draft() }
    var choosing by remember { mutableStateOf(false) }
    val local = remember { PhoneScribe.local(context) }
    fun name(l: String) = Locale.forLanguageTag(l).getDisplayName(Locale.getDefault()).replaceFirstChar { it.uppercase() }
    FormScreen("Voice", back) {
        Group("Who writes it down", if (v.service in setOf(VoiceSettings.Service.phone, VoiceSettings.Service.automatic)) (if (!PhoneScribe.there(context)) "There is no dictation on this phone. Choose another service." else if (local) "This phone writes it down by itself: nothing that you say leaves it." else "On this phone Android's dictation may send what you say to its maker to write it down.") else null) {
            for (s in VoiceSettings.Service.entries) pick(s.title, s.about, v.service == s) { chats.voice = v.copy(service = s) }
        }
        if (v.service == VoiceSettings.Service.elevenlabs) Group("ElevenLabs", "From elevenlabs.io, API keys. It does not work from every country; a VPN helps then.") { key(v.elevenKey) { chats.voice = chats.voice.copy(elevenKey = it) } }
        if (v.service == VoiceSettings.Service.openai) Group("Speech service", "OpenAI, or a service with the same request, such as Groq: https://api.groq.com/openai/v1 with whisper-large-v3.") {
            field(v.openaiAddress, "Address", plain = true, kind = KeyboardType.Uri) { chats.voice = chats.voice.copy(openaiAddress = it) }
            key(v.openaiKey) { chats.voice = chats.voice.copy(openaiKey = it) }
            field(v.openaiModel, "Model (the newest, if empty)", plain = true) { chats.voice = chats.voice.copy(openaiModel = it) }
        }
        if (v.service != VoiceSettings.Service.computer) Group(foot = if (v.service == VoiceSettings.Service.elevenlabs || v.service == VoiceSettings.Service.openai) "The service hears by itself which language it is; choosing one makes it surer." else "This phone takes the language it is set to, unless you choose one.") { item("Language", if (v.language.isEmpty()) "Automatic" else name(v.language)) { choosing = true } }
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Group("Try it") {}
            Composer(trial, "Tap the microphone and say something", photos = false, hosts = phone.hosts, sends = false) { true }
        }
    }
    if (choosing) Sheet({ choosing = false }) { hand ->
        SheetHead("Language", close = { hand.close() })
        val all = remember { PhoneScribe.languages.sortedBy(::name) }
        androidx.compose.foundation.lazy.LazyColumn {
            items(all.size + 1) { i -> val l = if (i == 0) "" else all[i - 1]; ListRow({ chats.voice = chats.voice.copy(language = l); hand.close() }) { Chosen(if (l.isEmpty()) "Automatic" else name(l), on = l == v.language) } }
        }
    }
}

/** Everything about one computer: its name here, and the devices that may use it. */
@Composable fun ComputerScreen(h: Host, back: () -> Unit) {
    val phone = LocalPhone.current
    val context = LocalContext.current
    var name by remember { mutableStateOf(h.name) }
    var devices by remember { mutableStateOf<List<Device>?>(null) }
    var link by remember { mutableStateOf<String?>(null) }
    val ready = h.phase == Host.Phase.Ready
    suspend fun refresh() { if (h.phase == Host.Phase.Ready) devices = phone.attempt { h.request("devices") }?.array?.mapNotNull(Device::read) }
    LaunchedEffect(ready) { if (ready) refresh() else devices = null }
    LaunchedEffect(h.known) { if (!h.known) link = null }
    DisposableEffect(Unit) { onDispose { if (phone.host(h.id) != null) phone.rename(h, name) } }
    FormScreen(h.name, back, sub = h.status.text) {
        Group("Name on this phone") { field(name, "Name", done = { phone.rename(h, name) }) { name = it } }
        Group("Devices that can use it") {
            item(h.device, "This phone")
            for (d in devices?.filter { !it.me } ?: emptyList()) row {
                var asking by remember { mutableStateOf(false) }
                RowBox {
                    Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
                        Text(d.name)
                        Text("Linked ${ago(d.added)}, used ${ago(d.seen)}", color = C.secondary, style = T.footnote)
                    }
                    PlainText("Remove", color = C.bad, style = T.body) { asking = true }
                }
                if (asking) Sure("Remove ${d.name}? It needs a new code to come back.", "Remove", { asking = false }) { phone.scope.launch { phone.attempt { h.request("revoke", obj("id" to d.id)) }; refresh() } }
            }
            button("Link another device", ready) { phone.scope.launch { link = phone.attempt { h.request("link") }?.get("url")?.string } }
        }
        Group {
            sure("Unlink this phone", "Unlink this phone? You will need a new code to come back.", "Unlink") {
                phone.scope.launch {
                    devices?.find { it.me }?.takeIf { ready }?.let { me -> quietly { h.request("revoke", obj("id" to me.id)) } }
                    phone.remove(h)
                }
            }
        }
    }
    link?.let { l ->
        Sheet({ link = null; phone.scope.launch { refresh() } }) { hand ->
            SheetHead("Link another device", close = { hand.close() })
            Column(Modifier.padding(20.dp, 8.dp), Arrangement.spacedBy(16.dp)) {
                Text("Send this address to your other device and open it there. It works once, for 10 minutes. Whoever opens it first can control ${h.name}, so send it only to yourself.")
                SelectionContainer { Text(l, Modifier.fillMaxWidth().background(C.ink.copy(alpha = 0.07f), RoundedCornerShape(14.dp)).padding(14.dp), C.secondary, style = T.mono) }
                MainButton("Copy the address") { copy(context, l, secret = true); phone.say("Copied") }
            }
        }
    }
}

// ---- models on this phone -------------------------------------------------------------------------------

@Composable fun LocalScreen(back: () -> Unit) {
    val phone = LocalPhone.current
    val local = phone.local
    FormScreen("Without internet", back) {
        for (m in local.all) Group {
            val s = local.state(m)
            val discard = { sure("Discard the download", "Discard what has come of ${m.name}?", "Discard") { local.delete(m) } }
            row { RowBox { Column(Modifier.weight(1f), Arrangement.spacedBy(3.dp)) { Text(m.name, style = T.body.semi); Text(m.about, color = C.secondary, style = T.subheadline) } } }
            when (s) {
                LocalModels.State.None -> button("Download, ${LocalModels.size(m.bytes)}") { local.fetch(m) }
                is LocalModels.State.Loading -> { row { Coming(s.got, m.bytes, true) }; button("Pause the download") { local.pause(m) } }
                is LocalModels.State.Paused -> { row { Coming(s.got, m.bytes, false) }; button("Go on with the download") { local.fetch(m) }; discard() }
                LocalModels.State.Checking -> row { RowBox { Spinner(); Text("Checking the download", color = C.secondary) } }
                is LocalModels.State.Failed -> { words(s.why) { C.bad }; button(if (local.begun(m)) "Go on with the download" else "Try again") { local.fetch(m) }; if (local.begun(m)) discard() }
                LocalModels.State.Ready -> {
                    button("Chat with it") { phone.chats.provider(Provider.PHONE)?.let { phone.chats.choose(it, m.name, null) }; phone.newChat() }
                    sure("Delete it", "Delete ${m.name}? This frees ${LocalModels.size(m.bytes)}. The chats stay.", "Delete") { local.delete(m) }
                }
            }
        }
        Text("These models run on this phone: without internet, for free, and nothing you write leaves it. They know less than large ones, see no photos, and need a phone with 8 GB of memory or more. The memory is used only while they work. Download them over Wi-Fi; it goes on while the app is closed.", Modifier.padding(horizontal = 18.dp), C.secondary, style = T.footnote)
    }
}

/** How much of a model has come. */
@Composable private fun Coming(got: Long, all: Long, runs: Boolean) = RowBox {
    var stuck by remember { mutableStateOf(false) }
    LaunchedEffect(got) { stuck = false; delay(25_000); stuck = true }
    Column(Modifier.weight(1f).padding(vertical = 4.dp), Arrangement.spacedBy(8.dp)) {
        LinearProgressIndicator({ (got.toFloat() / all).coerceIn(0f, 1f) }, Modifier.fillMaxWidth(), C.ink, C.ink.copy(alpha = 0.12f), gapSize = 0.dp, drawStopIndicator = {})
        Text(if (got == 0L && runs) "Connecting" else "${LocalModels.size(got)} of ${LocalModels.size(all)}", color = C.secondary, style = T.subheadline.digits)
        if (stuck && runs) Text("Nothing is coming right now. It goes on by itself; if not, try another network, or turn your VPN on or off.", style = T.subheadline)
    }
}

// ---- services ----------------------------------------------------------------------------------------

@Composable fun ProvidersScreen(back: () -> Unit) {
    val chats = LocalPhone.current.chats
    var editing by remember { mutableStateOf<Provider?>(null) }
    FormScreen("Services", back) {
        if (chats.providers.isNotEmpty()) Group { for (p in chats.providers) item(p.name, "${p.all.size} ${if (p.all.size == 1) "model" else "models"}") { editing = p } }
        Group("Add", "Keys stay on this phone and go only to the address they belong to.") {
            for (p in Provider.known) if (chats.providers.none { it.id == p.id }) item(p.name) { editing = p }
            item("Another one, by its address") { editing = Provider() }
        }
    }
    editing?.let { p -> androidx.compose.runtime.key(p.id) { ProviderSheet(p, chats.providers.none { it.id == p.id }) { editing = null } } }
}

@Composable private fun ProviderSheet(first: Provider, new: Boolean, close: () -> Unit) = Sheet(close, whole = true) { hand ->
    val phone = LocalPhone.current
    var p by remember { mutableStateOf(first) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    var model by remember { mutableStateOf("") }
    val known = Provider.known.any { it.id == p.id }
    fun add() { p = p.with(model); model = "" }
    fun save() {
        // Written, and "Add" not tapped.
        add()
        busy = true
        error = ""
        phone.scope.launch {
            try {
                val host = p.url("models").host
                var q = if (p.name.isBlank()) p.copy(name = host) else p
                if (!phone.permits.network(q.address)) throw Failure("This address is in your own network, and coding is not allowed to use it. Allow it: Settings of Android, Apps, coding, Permissions, Nearby devices.")
                // Without a list the names written by hand have to do.
                try { q = q.copy(models = q.ask()) } catch (e: Exception) { if (e is kotlinx.coroutines.CancellationException || q.all.isEmpty()) throw e }
                val one = phone.chats.providers.isEmpty()
                phone.chats.put(q)
                phone.say("${q.name}: ${q.all.size} ${if (q.all.size == 1) "model" else "models"}")
                // What it was added for.
                hand.close { if (one) phone.newChat() }
            } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { error = said(e) } finally { busy = false }
        }
    }
    SheetHead(p.name.ifBlank { "New service" }, close = { hand.close() }) { if (busy) Spinner(24.dp) else RoundButton(R.drawable.ic_check, "Save", enabled = p.address.isNotBlank(), filled = true) { save() } }
    Form {
        Group(foot = error.ifEmpty { if (known) null else "Nearly every service speaks like OpenAI. A program on your own network works too, without a key." }, bad = error.isNotEmpty(), panel = true) {
            if (!known) {
                field(p.name, "Name") { p = p.copy(name = it) }
                field(p.address, "Address, such as https://api.example.com/v1", plain = true, kind = KeyboardType.Uri) { p = p.copy(address = it) }
                row {
                    var menu by remember { mutableStateOf(false) }
                    RowBox({ menu = true }) {
                        Text("Speaks", Modifier.weight(1f))
                        androidx.compose.foundation.layout.Box {
                            Text(if (p.format == Provider.Format.openai) "OpenAI" else "Anthropic", color = C.secondary)
                            Menu(menu, { menu = false }, listOf(MenuItem("OpenAI", on = p.format == Provider.Format.openai) { p = p.copy(format = Provider.Format.openai) }, MenuItem("Anthropic", on = p.format == Provider.Format.anthropic) { p = p.copy(format = Provider.Format.anthropic) }))
                        }
                        Icon(R.drawable.ic_keyboard_arrow_down, 18.dp, C.tertiary)
                    }
                }
            }
            key(p.key) { p = p.copy(key = it) }
        }
        Group("Models", "The service is asked for its models when you save. Write names yourself if it does not list them, or if one is missing.", panel = true) {
            for (m in p.own) row { RowBox { Text(m, Modifier.weight(1f)); PlainIcon(R.drawable.ic_do_not_disturb_on, "Remove", size = 22.dp) { p = p.copy(own = p.own - m) } } }
            row {
                RowBox {
                    Field(model, { model = it }, "Add a model by its name", Modifier.weight(1f), plain = true, done = ::add)
                    if (model.isNotBlank()) PlainText("Add", style = T.body.semi) { add() }
                }
            }
            if (p.models.isNotEmpty()) item("From the service", "${p.models.size}")
        }
        if (!new) Group(panel = true) { sure("Remove this service", "Remove ${p.name}? Its key is deleted; the chats stay.", "Remove") { phone.chats.remove(p); hand.close() } }
    }
}
