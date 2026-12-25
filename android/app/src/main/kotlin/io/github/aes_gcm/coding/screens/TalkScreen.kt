// A conversation with an agent on a computer: a new one, a saved chat, or an open session.
package io.github.aes_gcm.coding.screens

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.aes_gcm.coding.R
import io.github.aes_gcm.coding.core.*
import io.github.aes_gcm.coding.ui.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private enum class Panel { Folder, Model, New, Session, SessionModel }

@Composable fun TalkScreen(talk: Talk, back: () -> Unit) {
    val phone = LocalPhone.current
    val h = talk.host
    val ready = h.phase == Host.Phase.Ready
    var panel by remember { mutableStateOf<Panel?>(null) }
    var steps by remember { mutableStateOf<String?>(null) }
    var deleting by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }

    LaunchedEffect(ready, talk.place, talk.summary?.control, h.id) { talk.load() }
    DisposableEffect(talk) { onDispose { if (!phone.onScreen(talk)) talk.leave() } }
    // A panel shows what the computer told: it goes when that is locked.
    LaunchedEffect(h.known) { if (!h.known) { panel = null; steps = null; deleting = false } }

    Column(Modifier.fillMaxSize().background(C.paper)) {
        TopBar(if (h.known) talk.title else h.name, { Subtitle(talk) }, { Back(back) }) {
            if (h.known && ready && !talk.opening) when (talk.place) {
                Talk.Place.New -> RoundButton(R.drawable.ic_more_horiz, "More") { panel = Panel.New }
                is Talk.Place.Chat -> Box {
                    RoundButton(R.drawable.ic_more_horiz, "More") { menu = true }
                    Menu(menu, { menu = false }, listOf(MenuItem("Open on ${h.name}", R.drawable.ic_web_asset) { phone.scope.launch { talk.open() } }, MenuItem("Delete chat", R.drawable.ic_delete, bad = true) { deleting = true }))
                }
                is Talk.Place.Session -> if (talk.state != null && !talk.gone) RoundButton(R.drawable.ic_more_horiz, "Session settings") { panel = Panel.Session }
            }
        }
        val s = talk.summary
        if (!h.known && !(h.phase == Host.Phase.Connecting && !h.slow)) Away(h) else if (s != null && !s.control) Old(talk, s) else Conversation(talk, { steps = it }) { panel = it }
    }
    steps?.let { StepsSheet(talk, it) { steps = null } }
    val close = { panel = null }
    when (panel) {
        null -> Unit
        Panel.Folder -> FolderSheet(talk, close)
        Panel.Model -> ModelsSheet(h.models?.all, talk.startModel?.id, close) { talk.model = it }
        Panel.New -> NewSheet(talk, close)
        Panel.Session -> SessionSheet(talk, close)
        Panel.SessionModel -> {
            var models by remember { mutableStateOf<List<Model>?>(null) }
            LaunchedEffect(Unit) { models = talk.sid?.let { sid -> phone.attempt { h.session(sid, "models") } }?.array?.mapNotNull(Model::read) ?: emptyList() }
            ModelsSheet(models, talk.state?.modelRef, close) { ref -> talk.sid?.let { sid -> phone.scope.launch { if (phone.attempt { h.session(sid, "model", obj("ref" to ref)) } != null) h.chose(model = ref) } } }
        }
    }
    if (deleting) Sure("Delete \"${talk.title}\" for good?", "Delete chat", { deleting = false }) {
        (talk.place as? Talk.Place.Chat)?.let { p -> phone.scope.launch { if (phone.attempt { h.deleteChat(p.id) } != null) phone.path = emptyList() } }
    }
}

@Composable private fun Subtitle(talk: Talk) {
    val phone = LocalPhone.current
    val h = talk.host
    val s = h.status
    var choosing by remember { mutableStateOf(false) }
    if (!s.on) Text(s.text, maxLines = 1) else if (talk.isNew && phone.hosts.size > 1 && !talk.opening) Box {
        Row(Modifier.clip(RoundedCornerShape(6.dp)).clickable { choosing = true }.padding(horizontal = 4.dp), Arrangement.spacedBy(2.dp), Alignment.CenterVertically) {
            Text("on ${h.name}", maxLines = 1, overflow = TextOverflow.Ellipsis)
            Icon(R.drawable.ic_keyboard_arrow_down, 14.dp)
        }
        Menu(choosing, { choosing = false }, phone.hosts.filter { it.phase == Host.Phase.Ready }.map { x -> MenuItem(x.name, on = x === h) { talk.move(x); phone.choose(x.id) } })
    } else if (talk.isNew) Text("on ${h.name}", maxLines = 1, overflow = TextOverflow.Ellipsis) else if (talk.gone) Text("Closed") else if (talk.state?.asks?.isNotEmpty() == true || talk.summary?.asks?.isNotEmpty() == true) Text("Waiting for you", color = C.ink, style = T.caption.semi) else if (talk.state?.busy ?: (talk.summary?.busy == true)) Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        Text("Working")
        (talk.state?.since ?: talk.summary?.since)?.let { Clock(it) }
    } else Text(shortPath(talk.folder), maxLines = 1, overflow = TextOverflow.Ellipsis)
}

// ---- the conversation -------------------------------------------------------------------------------

@Composable private fun Conversation(talk: Talk, steps: (String) -> Unit, panel: (Panel) -> Unit) {
    val h = talk.host
    val ready = h.phase == Host.Phase.Ready
    val all = talk.entries
    val passages = remember(all) { Passage.all(all) }
    // Not before there is something: a conversation opens at its end.
    if (!talk.here && !talk.gone) return Box(Modifier.fillMaxSize().padding(bottom = 80.dp), Alignment.Center) { Spinner(28.dp) }
    Thread(talk.sends, talk.hasOlder, { talk.older() }, { Dock(talk, panel) }) {
        if (talk.isNew && !talk.opening) entry("mark") {
            Column(Modifier.fillMaxWidth().padding(30.dp, 130.dp, 30.dp, 0.dp), Arrangement.spacedBy(18.dp), Alignment.CenterHorizontally) {
                Mark(7.dp, C.tertiary)
                Text(if (ready) "Opens in a terminal window on ${h.name}" else "${h.name} is not connected right now", color = C.secondary, style = T.subheadline, textAlign = TextAlign.Center)
            }
        }
        for (p in passages) entry(p.id) {
            if (p.steps) StepsLine(p.entries, p === passages.last() && talk.state?.busy == true) { steps(p.id) } else EntryView(p.entries[0], talk)
        }
        if (talk.mirror?.entries?.isEmpty() == true && talk.echo == null) entry("empty") { Text("A new chat in ${shortPath(talk.folder)}", Modifier.fillMaxWidth().padding(top = 150.dp), C.secondary, style = T.subheadline, textAlign = TextAlign.Center) }
        talk.echo?.let { e -> entry("echo") { Bubble(e.text, remember(e) { e.images.mapNotNull { bitmap(it.jpeg) } }) } }
        if (talk.opening) entry("opening") { Opening(h.name) }
        val s = talk.state
        if (s != null) {
            for (a in s.agents) entry("agent ${a.id}") { AgentLine(talk, a) }
            if (s.todos.isNotEmpty()) entry("todos") { Todos(s.todos) }
            // Always there, so that nothing moves when it lights up.
            entry("quietly") {
                val q = talk.quietly
                val seen by animateFloatAsState(if (q == null) 0f else 1f, smooth(0.3), label = "quietly")
                Box(Modifier.alpha(seen).then(if (q == null) Modifier.clearAndSetSemantics {} else Modifier)) { if (q != null || seen > 0) Going(q ?: "Thinking") else Spacer(Modifier.height(26.dp)) }
            }
        }
    }
}

/** One entry of a coding session. */
@Composable private fun EntryView(e: Entry, talk: Talk) {
    val i = e.item
    when (i.kind) {
        Item.Kind.user -> UserEntry(i, talk)
        Item.Kind.assistant -> Copying(i.text) { menu -> Held(menu) { MarkdownView(flowing(i.text, i.live)) } }
        Item.Kind.notice -> Text(i.text, color = if (i.level == "error") C.bad else C.secondary, style = T.subheadline)
        Item.Kind.compact -> Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
            Box(Modifier.weight(1f).height(1.dp).background(C.hairline))
            Text(i.text, color = C.secondary, style = T.footnote)
            Box(Modifier.weight(1f).height(1.dp).background(C.hairline))
        }
        Item.Kind.turn -> if (i.interrupted || i.error != null || (i.ms ?: 0.0) > 5000) Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text("${if (i.interrupted) "Stopped after" else if (i.error != null) "Failed after" else "Worked for"} ${duration((i.ms ?: 0.0) / 1000)}", color = C.secondary, style = T.footnote)
            i.error?.let { Text(it, color = C.bad, style = T.footnote) }
        }
        // Steps have a line of their own (Steps.kt).
        else -> Unit
    }
}

@Composable private fun UserEntry(i: Item, talk: Talk) {
    val phone = LocalPhone.current
    var detail by remember { mutableStateOf<Detail?>(null) }
    val text = detail?.text ?: i.text
    Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(6.dp), Alignment.End) {
        if (!i.mine) Text("From another session", color = C.secondary, style = T.footnote)
        Copying(text) { menu -> Bubble(text, remember(detail) { detail?.images?.mapNotNull(::bitmap) ?: emptyList() }, menu) }
        if (detail == null && (i.images > 0 || i.more)) PlainText(if (i.images == 0) "Show all" else if (i.images == 1) "Show the picture" else "Show ${i.images} pictures", style = T.subheadline.semi) { phone.scope.launch { phone.attempt { talk.detail(i.id) }?.let { detail = it } } }
    }
}

@Composable private fun AgentLine(talk: Talk, a: Agent) {
    val phone = LocalPhone.current
    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
        Spinner()
        Text(a.description, Modifier.weight(1f), style = T.subheadline, maxLines = 1, overflow = TextOverflow.Ellipsis)
        PlainText("Stop", style = T.subheadline.semi) { talk.sid?.let { sid -> phone.scope.launch { phone.attempt { talk.host.session(sid, "stopAgent", obj("id" to a.id)) } } } }
    }
}

/** A window is being opened: what is going on, and after a while what may be in the way. */
@Composable private fun Opening(name: String) {
    var long by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { delay(9000); long = true }
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Spinner(16.dp, modifier = Modifier.padding(top = 2.dp))
        Column(Modifier.animateContentSize(smooth()), Arrangement.spacedBy(3.dp)) {
            Text("Opening a window on $name", style = T.subheadline)
            if (long) Text("This takes longer than usual. $name may be asking for a permission.", color = C.secondary, style = T.footnote)
        }
    }
}

@Composable private fun Todos(all: List<Todo>) {
    var open by remember { mutableStateOf(false) }
    val now = all.find { it.status == "in_progress" } ?: all.find { it.status == "pending" }
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(C.card).clickable { open = !open }.animateContentSize(snappy(0.25)).padding(14.dp), Arrangement.spacedBy(10.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("${all.count { it.status == "completed" }} of ${all.size}", style = T.subheadline.semi.digits)
            Text(now?.content ?: "All done", Modifier.weight(1f), C.secondary, style = T.subheadline, maxLines = 1, overflow = TextOverflow.Ellipsis)
            val turn by animateFloatAsState(if (open) 180f else 0f, snappy(0.25), label = "turn")
            Icon(R.drawable.ic_keyboard_arrow_down, 18.dp, C.secondary, Modifier.rotate(turn))
        }
        if (open) for (t in all) Row(horizontalArrangement = Arrangement.spacedBy(9.dp)) {
            Icon(when (t.status) { "completed" -> R.drawable.ic_check_circle_fill; "in_progress" -> R.drawable.ic_pending; else -> R.drawable.ic_radio_button_unchecked }, 20.dp, C.secondary)
            Text(t.content, color = if (t.status == "completed") C.secondary else C.ink, style = T.subheadline)
        }
    }
}

// ---- under it ----------------------------------------------------------------------------------------

@Composable private fun ColumnScope.Dock(talk: Talk, panel: (Panel) -> Unit) {
    val phone = LocalPhone.current
    val h = talk.host
    val ready = h.phase == Host.Phase.Ready
    val voices = listOf(h) + phone.hosts.filter { it !== h && it.phase == Host.Phase.Ready }
    val a = talk.ask
    val s = talk.state
    AnimatedContent(a, transitionSpec = { (slideInVertically(smooth(0.4)) { it / 2 } + fadeIn(smooth(0.4))) togetherWith fadeOut(smooth(0.2)) using SizeTransform(false) { _, _ -> smooth(0.4) } }, contentKey = { it?.id }, label = "ask") { x -> if (x != null) AskCard(x, maxOf(0, (s?.asks?.size ?: 1) - 1)) { talk.answer(x, it) } else Box(Modifier.fillMaxWidth()) }
    if (talk.gone) Column(Modifier.fillMaxWidth().padding(16.dp), Arrangement.spacedBy(10.dp), Alignment.CenterHorizontally) {
        Text("This session was closed on the computer.", color = C.secondary, style = T.subheadline)
        if (talk.savedChat != null) MainButton("Show the saved chat") { talk.showSavedChat() }
    } else if (a != null) {
        val w = a.inWords
        if (w != null) key(a.id) { Composer(phone.draft("ask-${a.id}"), w.placeholder, photos = false, hosts = voices, guarded = true) { talk.answer(a, w.value(it.text)) } } else Spacer(Modifier.height(8.dp))
    } else {
        if (talk.isNew && !talk.opening) Row(Modifier.fillMaxWidth().padding(14.dp, 8.dp, 14.dp, 0.dp)) {
            val name = folderName(talk.startFolder, h.folders?.home)
            Row(Modifier.floating(CircleShape).clickable(h.folders != null, "Choose the folder") { panel(Panel.Folder) }.heightIn(min = 40.dp).padding(horizontal = 14.dp), Arrangement.spacedBy(7.dp), Alignment.CenterVertically) {
                Icon(R.drawable.ic_folder, 20.dp, C.secondary)
                Text(name.ifEmpty { "Folder" }, Modifier.widthIn(max = 260.dp), style = T.subheadline.medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        val waiting = s?.queued ?: emptyList()
        AnimatedVisibility(waiting.isNotEmpty(), enter = fadeIn(smooth()) + expandVertically(smooth()), exit = fadeOut(smooth()) + shrinkVertically(smooth())) {
            Queued(waiting.map { it to emptyList() }, "Queued: the agent reads it at its next step", { phone.scope.launch { talk.sendNow() } }) { phone.scope.launch { talk.unqueue() } }
        }
        val tuning = if (s != null) Tuning(s.model.substringAfterLast(" › "), s.effort, Tuning.all(s.efforts), { e -> talk.sid?.let { sid -> phone.scope.launch { if (phone.attempt { h.session(sid, "effort", obj("effort" to e)) } != null) h.chose(effort = e) } } }) { panel(Panel.SessionModel) }
            else Tuning(talk.startModel?.name ?: "Model", talk.startEffort, (if (h.models?.effort == null) listOf("" to "Usual effort") else emptyList()) + Tuning.all(Talk.EFFORTS), { talk.effort = it }) { panel(Panel.Model) }
        val hint = when (talk.place) { Talk.Place.New -> "What should it do?"; is Talk.Place.Chat -> "Continue on ${h.name}"; is Talk.Place.Session -> if (s?.busy == true) "Add to what it is doing" else "Message" }
        Composer(phone.draft(talk.draftId), hint, s?.busy == true, !ready || talk.opening || if (talk.isNew) talk.startFolder.isEmpty() else !talk.here, hosts = voices, guarded = true, tuning = tuning, talkAtOnce = talk.talkAtOnce, stop = { phone.scope.launch { talk.interrupt() } }) { talk.send(it) }
    }
}

@Composable private fun Old(talk: Talk, s: SessionSummary) = Notice(R.drawable.ic_terminal, "It runs an older version", "Restart the session to use it from here. Its chat and its window stay.") {
    val phone = LocalPhone.current
    var going by remember { mutableStateOf(false) }
    MainButton(if (going) "Restarting" else if (s.busy) "It is working right now" else "Restart it", enabled = !going && !s.busy && talk.host.phase == Host.Phase.Ready) { going = true; phone.scope.launch { talk.restart(); going = false } }
}

// ---- panels --------------------------------------------------------------------------------------------

/** A row of a list in a panel. */
@Composable fun ListRow(onClick: () -> Unit, enabled: Boolean = true, content: @Composable () -> Unit) = Box(Modifier.fillMaxWidth().clickable(enabled, onClick = onClick).heightIn(min = 50.dp).padding(horizontal = 20.dp, vertical = 10.dp), Alignment.CenterStart) { content() }
@Composable fun ListHead(text: String) = Text(text, Modifier.padding(20.dp, 18.dp, 20.dp, 6.dp), C.ink.copy(alpha = 0.55f), style = T.subheadline.semi)
@Composable fun SearchField(value: String, hint: String, plain: Boolean = false, set: (String) -> Unit) = Row(Modifier.padding(16.dp, 2.dp, 16.dp, 8.dp).fillMaxWidth().background(C.ink.copy(alpha = 0.07f), CircleShape).heightIn(min = 44.dp).padding(horizontal = 14.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
    Icon(R.drawable.ic_search, 20.dp, C.secondary)
    Field(value, set, hint, Modifier.weight(1f), plain = plain)
}

/** null: they are still asked for. */
@Composable private fun ModelsSheet(models: List<Model>?, chosen: String?, close: () -> Unit, pick: (String) -> Unit) = Sheet(close) { hand ->
    var query by remember { mutableStateOf("") }
    SheetHead("Model", close = { hand.close() })
    if (models == null) return@Sheet Box(Modifier.fillMaxWidth().padding(60.dp), Alignment.Center) { Spinner(28.dp) }
    SearchField(query, "Search models") { query = it }
    val groups = models.distinctBy { it.id }.filter { query.isBlank() || it.name.contains(query.trim(), true) || it.id.contains(query.trim(), true) }.groupBy { it.group }
    LazyColumn(Modifier.fillMaxSize().navigationBarsPadding()) {
        for ((g, all) in groups) {
            if (g.isNotEmpty()) item("group $g") { ListHead(g) }
            items(all, { it.id }) { m -> ListRow({ pick(m.id); hand.close() }) { Chosen(m.name, on = m.id == chosen) } }
        }
    }
}

@Composable private fun NewSheet(talk: Talk, close: () -> Unit) = Sheet(close, whole = true) { hand ->
    val phone = LocalPhone.current
    SheetHead("New session") { RoundButton(R.drawable.ic_check, "Done", filled = true) { hand.close() } }
    Form {
        Group("Title", panel = true) { field(talk.name, "Chosen by the agent", done = { hand.close() }) { talk.name = it } }
        Group(panel = true) { button("Open without a message", talk.startFolder.isNotEmpty()) { hand.close { phone.scope.launch { talk.open() } } } }
    }
}

@Composable private fun FolderSheet(talk: Talk, close: () -> Unit) = Sheet(close, whole = true) { hand ->
    val phone = LocalPhone.current
    class Listing(val path: String, val parent: String?, val folders: List<String>, val drives: List<String>)
    var at by remember { mutableStateOf<Listing?>(null) }
    var loading by remember { mutableStateOf(false) }
    val home = talk.host.folders?.home
    fun go(path: String) {
        loading = true
        phone.scope.launch {
            phone.attempt { talk.host.request("browse", obj("path" to path)) }?.let { r -> at = Listing(r["path"].string ?: path, r["parent"].string, r["folders"].strings, r["drives"].strings) }
            loading = false
        }
    }
    fun use(p: String) { talk.cwd = p; hand.close() }
    @Composable fun line(icon: Int, text: String, onClick: () -> Unit) = ListRow(onClick, !loading) { Row(horizontalArrangement = Arrangement.spacedBy(14.dp), verticalAlignment = Alignment.CenterVertically) { Icon(icon, 22.dp, C.secondary); Text(text, maxLines = 1, overflow = TextOverflow.Ellipsis) } }
    val now = at
    SheetHead(if (now == null) "Folder" else "Choose a folder", close = { hand.close() })
    if (now == null) {
        val all = (listOf(talk.startFolder) + (talk.host.folders?.recent ?: emptyList()) + (home ?: "")).filter { it.isNotEmpty() }.distinct()
        LazyColumn(Modifier.fillMaxSize().navigationBarsPadding()) {
            item { line(R.drawable.ic_search, "Browse all folders") { go(talk.startFolder.ifEmpty { home ?: "~" }) } }
            item { ListHead("Recent") }
            items(all, { it }) { p -> ListRow({ use(p) }) { Chosen(folderName(p, home), nicePath(p, home), p == talk.startFolder) } }
        }
    } else {
        androidx.activity.compose.BackHandler { if (now.parent != null) go(now.parent) else at = null }
        Text(nicePath(now.path, home), Modifier.padding(20.dp, 2.dp, 20.dp, 8.dp), C.secondary, style = T.mono, maxLines = 2, overflow = TextOverflow.StartEllipsis)
        LazyColumn(Modifier.weight(1f).fillMaxWidth()) {
            item { if (now.parent != null) line(R.drawable.ic_arrow_upward, "Up") { go(now.parent) } else line(R.drawable.ic_schedule, "Recent folders") { at = null } }
            items(now.drives, { "drive $it" }) { d -> line(R.drawable.ic_hard_drive, d) { go(d) } }
            items(now.folders, { it }) { f -> line(R.drawable.ic_folder, f) { go(inside(now.path, f)) } }
            if (now.folders.isEmpty()) item { Text("No folders in here", Modifier.padding(20.dp, 12.dp), C.secondary) }
        }
        MainButton("Use ${folderName(now.path, home)}", Modifier.navigationBarsPadding().padding(20.dp, 8.dp)) { use(now.path) }
    }
}

private val MODES = listOf(Triple("auto", "Autonomous", "Never asks"), Triple("ask", "Ask", "Asks before changes and commands"), Triple("edits", "Edits", "Edits files freely, asks for commands"), Triple("plan", "Plan", "Reads and plans, changes nothing"))

@Composable private fun SessionSheet(talk: Talk, close: () -> Unit) = Sheet(close) { hand ->
    val phone = LocalPhone.current
    val h = talk.host
    var title by remember { mutableStateOf(talk.title) }
    fun ask(m: String, p: Json = obj()) { talk.sid?.let { sid -> phone.scope.launch { phone.attempt { h.session(sid, m, p) } } } }
    fun rename() { val t = title.trim(); if (t.isNotEmpty() && talk.state?.title?.let { it != t } == true) ask("rename", obj("title" to t)) }
    DisposableEffect(Unit) { onDispose { rename() } }
    SheetHead("Session") { RoundButton(R.drawable.ic_check, "Done", filled = true) { hand.close() } }
    val s = talk.state ?: return@Sheet
    Form {
        Group("Title", panel = true) { field(title, "Title", done = ::rename) { title = it } }
        Group(panel = true) {
            item("Folder", nicePath(s.cwd, h.folders?.home))
            item("Context", "${minOf(100, Math.round(s.used / s.limit * 100))}% of ${Math.round(s.limit / 1000)}K")
        }
        Group("Permissions", panel = true) { for ((id, name, about) in MODES) pick(name, about, s.mode == id) { ask("mode", obj("mode" to id)) } }
        Group(panel = true) {
            button("Compact the conversation", !s.busy) { ask("compact"); hand.close() }
            sure("Close it on ${h.name}", "Close the window? The chat stays saved.", "Close session") {
                val sid = talk.sid
                hand.close()
                if (sid != null) phone.scope.launch { if (phone.attempt { h.request("close", obj("sid" to sid)) } != null) phone.path = emptyList() }
            }
        }
    }
}
