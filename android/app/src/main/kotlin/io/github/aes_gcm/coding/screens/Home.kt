// The first screen: the chats, or one computer with its open sessions and saved chats. Which of the two, the search and the
// button for something new are at the bottom, where the thumb is.
package io.github.aes_gcm.coding.screens

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyItemScope
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.aes_gcm.coding.R
import io.github.aes_gcm.coding.core.*
import io.github.aes_gcm.coding.ui.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What the bar at the bottom covers. */
@Composable private fun below() = PaddingValues(top = 4.dp, bottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding() + 92.dp)

@Composable fun HomeScreen() {
    val phone = LocalPhone.current
    var query by rememberSaveable(phone.half) { mutableStateOf("") }
    var searching by rememberSaveable(phone.half) { mutableStateOf(false) }
    val words = query.trim()
    BackHandler(searching) { searching = false; query = "" }
    Column(Modifier.fillMaxSize().background(C.paper)) {
        val chat = phone.half == Half.chat
        val one = phone.hosts.size == 1
        val h = phone.here
        TopBar(if (chat) "Chats" else if (h == null) "" else if (one) h.name else "Computers", if (!chat && one && h != null) { { Crossfade(h.status.text, animationSpec = smooth(0.3), label = "status") { Text(it, maxLines = 1) } } } else null, small = false) { RoundButton(R.drawable.ic_settings, "Settings") { phone.path = listOf(Route.Settings) } }
        Box(Modifier.fillMaxSize()) {
            AnimatedContent(phone.half, transitionSpec = { fadeIn(smooth(0.28)) togetherWith fadeOut(smooth(0.28)) }, label = "half") { half -> if (half == Half.chat) ChatList(words) else CodeList(words) }
            Bar(Modifier.align(Alignment.BottomCenter), searching, query, { query = it }) { searching = it; if (!it) query = "" }
        }
    }
}

@Composable private fun Bar(modifier: Modifier, searching: Boolean, query: String, set: (String) -> Unit, search: (Boolean) -> Unit) {
    val phone = LocalPhone.current
    val chat = phone.half == Half.chat
    val ready = if (chat) phone.chats.sources.isNotEmpty() else phone.here?.phase == Host.Phase.Ready
    Box(modifier.fillMaxWidth().background(Brush.verticalGradient(0f to C.paper.copy(alpha = 0f), 0.45f to C.paper.copy(alpha = 0.88f), 1f to C.paper)).navigationBarsPadding().imePadding().padding(16.dp, 22.dp, 16.dp, 10.dp), Alignment.Center) {
        AnimatedContent(searching, transitionSpec = { fadeIn(smooth(0.25)) togetherWith fadeOut(smooth(0.25)) }, label = "bar") { on ->
            Row(Modifier.widthIn(max = 760.dp).fillMaxWidth().height(50.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
                if (on) {
                    val focus = remember { FocusRequester() }
                    LaunchedEffect(Unit) { focus.requestFocus() }
                    Row(Modifier.weight(1f).height(48.dp).floating(CircleShape).padding(start = 16.dp, end = 4.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
                        Icon(R.drawable.ic_search, 22.dp)
                        Field(query, set, if (chat) "Search chats" else "Search ${phone.here?.name ?: "chats"}", Modifier.weight(1f).focusRequester(focus))
                        if (query.isNotEmpty()) PlainIcon(R.drawable.ic_cancel_fill, "Clear", size = 20.dp, touch = 40.dp) { set("") }
                    }
                    RoundButton(R.drawable.ic_close, "Close the search", size = 48.dp) { search(false) }
                } else {
                    // The words need more room when they are larger.
                    val k = androidx.compose.ui.platform.LocalDensity.current.fontScale.coerceIn(1f, 1.3f)
                    Choice(Half.entries, phone.half, { phone.half = it }, Modifier.size(168.dp * k, 48.dp).floating(CircleShape)) { h, it -> Text(h.title, color = if (it) C.ink else C.secondary, style = T.subheadline.semi, maxLines = 1) }
                    Spacer(Modifier.weight(1f))
                    RoundButton(R.drawable.ic_search, "Search", size = 48.dp) { search(true) }
                    RoundButton(R.drawable.ic_edit_square, if (chat) "New chat" else "New session", filled = true, enabled = ready, size = 48.dp) { if (chat) phone.newChat() else phone.here?.let { phone.newSession(it) } }
                }
            }
        }
    }
}

/** A row of either list. */
@Composable private fun Line(title: String, sub: String = "", modifier: Modifier = Modifier, end: @Composable RowScope.() -> Unit) = Row(modifier.fillMaxWidth().heightIn(min = 46.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
    Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
        Text(title, style = T.body.medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (sub.isNotEmpty()) Text(sub, color = C.secondary, style = T.subheadline, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
    end()
}

@Composable private fun TimeLabel(ms: Double) = Text(whenUsed(ms), color = C.secondary, style = T.subheadline.digits, maxLines = 1)

/** Goes by with its rows. */
private fun LazyListScope.head(name: String) = item("day $name") { Text(name, Modifier.animateItem(null, tween(300), null).widthIn(max = 760.dp).fillMaxWidth().padding(20.dp, 18.dp, 20.dp, 4.dp).semantics { heading() }, C.ink.copy(alpha = 0.55f), style = T.subheadline.semi) }

/** Can be tapped, held, and drawn to the left to delete it. */
@OptIn(ExperimentalFoundationApi::class)
@Composable private fun LazyItemScope.Swiped(menu: List<MenuItem>, delete: (() -> Unit)?, open: () -> Unit, content: @Composable () -> Unit) {
    var held by remember { mutableStateOf(false) }
    val hand = LocalHapticFeedback.current
    val state = rememberSwipeToDismissBoxState()
    // It only asks; the row stays until the answer.
    LaunchedEffect(state.currentValue) { if (state.currentValue == SwipeToDismissBoxValue.EndToStart) { delete?.invoke(); state.reset() } }
    Box(Modifier.animateItem(tween(250), tween(300), tween(150)).widthIn(max = 760.dp).fillMaxWidth()) {
        SwipeToDismissBox(state, { if (state.dismissDirection == SwipeToDismissBoxValue.EndToStart) Box(Modifier.fillMaxSize().background(C.bad).padding(end = 24.dp), Alignment.CenterEnd) { Icon(R.drawable.ic_delete, 24.dp, Color.White) } }, enableDismissFromStartToEnd = false, gesturesEnabled = delete != null) {
            Box(Modifier.background(C.paper).combinedClickable(onLongClick = { hand.performHapticFeedback(HapticFeedbackType.LongPress); held = true }, onClick = open)) { content() }
        }
        Box(Modifier.align(Alignment.BottomEnd).padding(end = 24.dp)) { Menu(held, { held = false }, menu) }
    }
}

// ---- chats with a model ------------------------------------------------------------------------

@Composable private fun ChatList(query: String) {
    val phone = LocalPhone.current
    val chats = phone.chats
    var renaming by remember { mutableStateOf<Chat?>(null) }
    var deleting by remember { mutableStateOf<Chat?>(null) }
    val list = rememberLazyListState()
    val row: @Composable LazyItemScope.(Chat) -> Unit = { c ->
        Swiped(listOf(MenuItem("Rename", R.drawable.ic_edit) { renaming = c }, MenuItem("Delete", R.drawable.ic_delete, bad = true) { deleting = c }), { deleting = c }, { phone.path = listOf(Route.ChatWith(c)) }) {
            Line(c.title, modifier = Modifier.padding(horizontal = 20.dp, vertical = 5.dp)) { if (c.busy) Spinner() else TimeLabel(c.updated.toDouble()) }
        }
    }
    if (!chats.loaded) return
    if (chats.sources.isEmpty() && chats.all.isEmpty()) return Notice(R.drawable.ic_forum, "Chat with any model", "Add a service with its key: OpenAI, Anthropic, OpenRouter, or any other by its address.", Modifier.padding(bottom = 60.dp)) {
        MainButton("Add a service") { phone.path = listOf(Route.Settings, Route.Providers) }
        if (phone.local.possible) MainButton("Use one without internet", quiet = true) { phone.path = listOf(Route.Settings, Route.Local) }
    }
    if (chats.all.isEmpty()) return Notice(R.drawable.ic_forum, "No chats yet", modifier = Modifier.padding(bottom = 60.dp)) { MainButton("New chat") { phone.newChat() } }
    if (query.isNotEmpty()) {
        val found = remember(query, chats.all) { chats.find(query) }
        if (found.isEmpty()) Notice(R.drawable.ic_search, "Nothing found", modifier = Modifier.imePadding()) else LazyColumn(Modifier.fillMaxSize().imePadding(), contentPadding = below(), horizontalAlignment = Alignment.CenterHorizontally) { itemsIndexed(found, { _, c -> c.id }) { _, c -> row(c) } }
    } else LazyColumn(Modifier.fillMaxSize(), list, below(), horizontalAlignment = Alignment.CenterHorizontally) {
        for ((day, all) in byDay(chats.all) { it.updated.toDouble() }) {
            head(day)
            itemsIndexed(all, { _, c -> c.id }) { _, c -> row(c) }
        }
    }
    renaming?.let { c -> Naming(c.title, { renaming = null }) { chats.rename(c, it) } }
    deleting?.let { c -> Sure("Delete \"${c.title}\" for good?", "Delete chat", { deleting = null }) { chats.delete(c) } }
}

@Composable fun Naming(title: String, close: () -> Unit, save: (String) -> Unit) {
    var name by remember { mutableStateOf(title) }
    val focus = remember { FocusRequester() }
    androidx.compose.material3.AlertDialog(
        close, { androidx.compose.material3.TextButton({ save(name); close() }) { Text("Save", color = C.ink, style = T.callout.semi) } }, dismissButton = { androidx.compose.material3.TextButton(close) { Text("Cancel", color = C.ink, style = T.callout.medium) } },
        title = { Text("Name of the chat", style = T.headline) }, text = { Field(name, { name = it }, "Name", Modifier.focusRequester(focus).background(C.ink.copy(alpha = 0.07f), RoundedCornerShape(14.dp)).padding(14.dp, 12.dp), done = { save(name); close() }) }, containerColor = C.panel, shape = RoundedCornerShape(28.dp),
    )
    LaunchedEffect(Unit) { delay(100); focus.requestFocus() }
}

// ---- a computer -----------------------------------------------------------------------------------

@Composable private fun CodeList(query: String) {
    val phone = LocalPhone.current
    val h = phone.here
    if (h == null) { if (phone.loaded) LinkView(true); return }
    Column(Modifier.fillMaxSize()) {
        if (phone.hosts.size > 1) Computers()
        AnimatedContent(h, transitionSpec = { fadeIn(smooth(0.28)) togetherWith fadeOut(smooth(0.28)) }, contentKey = { it.id }, label = "computer") { Computer(it, query) }
    }
}

/** The computers and what they are doing. A line of its own under the title, as wide as the screen. */
@Composable private fun Computers() = Box(Modifier.fillMaxWidth().padding(20.dp, 4.dp, 20.dp, 8.dp), Alignment.Center) {
    val phone = LocalPhone.current
    val k = androidx.compose.ui.platform.LocalDensity.current.fontScale.coerceIn(1f, 1.5f)
    Box(Modifier.widthIn(max = 560.dp).fillMaxWidth().height(54.dp * k).clip(CircleShape).background(C.card).then(if (phone.hosts.size > 3) Modifier.horizontalScroll(rememberScrollState()) else Modifier)) {
        Choice(phone.hosts.map { it.id }, phone.here?.id, phone::choose, if (phone.hosts.size > 3) Modifier.width(128.dp * phone.hosts.size).height(54.dp * k) else Modifier.fillMaxSize()) { id, on ->
            val h = phone.host(id) ?: return@Choice
            val s = h.status
            Text(h.name, color = if (on) C.ink else C.secondary, style = T.subheadline.semi, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
            Crossfade(s, animationSpec = smooth(0.3), label = "status") { x -> Text(x.text, if (x.needs > 0) Modifier.background(C.ink, CircleShape).padding(horizontal = 6.dp) else Modifier, if (x.needs > 0) C.paper else C.secondary, style = if (x.needs > 0) T.caption2.bold else T.caption2, maxLines = 1) }
        }
    }
}

@Composable private fun Computer(h: Host, query: String) {
    val phone = LocalPhone.current
    var found by remember { mutableStateOf<List<ChatSummary>?>(null) }
    var deleting by remember { mutableStateOf<ChatSummary?>(null) }
    val ready = h.phase == Host.Phase.Ready
    // What is asked again when a session opens, closes, or finishes.
    LaunchedEffect(ready, h.sessions.map { Triple(it.id, it.busy, it.title) }) { if (ready) h.refreshChats() }
    LaunchedEffect(ready) { if (ready && h.folders == null) quietly { h.prepare() } }
    LaunchedEffect(query) {
        if (query.isEmpty()) { found = null; return@LaunchedEffect }
        delay(150)
        h.find(query)?.let { found = it }
    }
    fun open(c: ChatSummary) {
        // Asked now, not when the list was made: it may have been opened since.
        val sid = h.sessions.find { it.chatId == c.id }?.id
        phone.path = listOf(Route.TalkWith(Talk(h, sid?.let { Talk.Place.Session(it) } ?: Talk.Place.Chat(c.id), phone, c)))
    }
    val row: @Composable LazyItemScope.(ChatSummary) -> Unit = { c ->
        Swiped(listOf(MenuItem("Delete", R.drawable.ic_delete, bad = true) { deleting = c }), { deleting = c }, { open(c) }) { Line(c.title, shortPath(c.cwd), Modifier.padding(horizontal = 20.dp, vertical = 5.dp)) { TimeLabel(c.updated) } }
    }
    val away = !h.known || h.phase in setOf(Host.Phase.Off, Host.Phase.Locked, Host.Phase.Refused)
    Crossfade(away, animationSpec = smooth(0.3), label = "away") { gone ->
        val f = found
        if (gone) { if (away && (h.phase != Host.Phase.Connecting || h.slow)) Box(Modifier.padding(bottom = 60.dp)) { Away(h) } } else if (query.isNotEmpty() && f != null) {
            val shown = f.filter { it.id !in h.removed }
            if (shown.isEmpty()) Notice(R.drawable.ic_search, "Nothing found", modifier = Modifier.imePadding()) else LazyColumn(Modifier.fillMaxSize().imePadding(), contentPadding = below(), horizontalAlignment = Alignment.CenterHorizontally) { itemsIndexed(shown, { _, c -> c.id }) { _, c -> row(c) } }
        } else {
            // Newest first. Not by what they are doing: a row must not leave from under the finger.
            val open = h.sessions.sortedByDescending { it.started }
            val chats = h.chats?.filter { c -> c.id !in h.removed && open.none { it.chatId == c.id } }
            if (chats?.isEmpty() == true && open.isEmpty()) return@Crossfade Notice(R.drawable.ic_terminal, "Nothing here yet", "Start a session, and a terminal window opens on ${h.name}.", Modifier.padding(bottom = 60.dp))
            LazyColumn(Modifier.fillMaxSize(), contentPadding = below(), horizontalAlignment = Alignment.CenterHorizontally) {
                if (open.isNotEmpty()) {
                    head("Open")
                    itemsIndexed(open, { _, s -> "open ${s.id}" }) { i, s -> OpenSession(h, s, i == 0, i == open.lastIndex) }
                }
                for ((day, all) in byDay(chats ?: emptyList()) { it.updated }) {
                    head(day)
                    itemsIndexed(all, { _, c -> c.id }) { _, c ->
                        row(c)
                        if (c.id == chats?.last()?.id) LaunchedEffect(c.id) { h.moreChats() }
                    }
                }
            }
        }
    }
    deleting?.let { c -> Sure("Delete \"${c.title}\" for good?", "Delete chat", { deleting = null }) { phone.scope.launch { phone.attempt { h.deleteChat(c.id) } } } }
}

@Composable private fun LazyItemScope.OpenSession(h: Host, s: SessionSummary, first: Boolean, last: Boolean) {
    val phone = LocalPhone.current
    val (a, z) = (if (first) 24.dp else 0.dp) to (if (last) 24.dp else 0.dp)
    val shape = RoundedCornerShape(a, a, z, z)
    Column(Modifier.animateItem(tween(250), tween(350), tween(150)).widthIn(max = 760.dp).fillMaxWidth().padding(horizontal = 20.dp).clip(shape).background(C.card).combinedClickable { phone.path = listOf(Route.TalkWith(Talk(h, Talk.Place.Session(s.id), phone, chatId = s.chatId))) }) {
        Line(s.title, shortPath(s.cwd), Modifier.padding(18.dp, if (first) 9.dp else 6.dp, 14.dp, if (last) 9.dp else 6.dp)) {
            val ask = s.asks.firstOrNull()
            if (ask != null) Text(when (ask) { AskKind.permission -> "Approve"; AskKind.question -> "Answer"; AskKind.plan -> "Review" }, Modifier.background(C.ink, CircleShape).padding(horizontal = 11.dp, vertical = 5.dp), C.paper, style = T.footnote.semi, maxLines = 1) else if (s.busy) Row(Modifier.semantics { contentDescription = "Working" }, Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                s.since?.let { Clock(it, T.subheadline, C.secondary) }
                Spinner()
            }
        }
        if (!last) Box(Modifier.fillMaxWidth().padding(start = 18.dp).height(0.5.dp).background(C.hairline))
    }
}
