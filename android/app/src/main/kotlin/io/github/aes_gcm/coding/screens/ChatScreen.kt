// A chat with a model.
package io.github.aes_gcm.coding.screens

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.aes_gcm.coding.R
import io.github.aes_gcm.coding.core.*
import io.github.aes_gcm.coding.ui.*
import kotlinx.coroutines.delay

/** Without the maker's name in front: "deepseek/deepseek-v4" says it twice. */
fun shortModel(m: String) = m.trimEnd('/').substringAfterLast('/')

@Composable fun ChatScreen(chat: Chat, back: () -> Unit) {
    val phone = LocalPhone.current
    val chats = phone.chats
    var choosing by remember { mutableStateOf(false) }
    /** The next message is a picture to be made. */
    var drawing by rememberSaveable { mutableStateOf(false) }
    var renaming by remember { mutableStateOf(false) }
    var deleting by remember { mutableStateOf(false) }
    var menu by remember { mutableStateOf(false) }
    val choice = chats.choice(chat)
    val here = choice?.first?.onPhone == true
    val put = { m: Outgoing? -> if (m != null) phone.draft(chat.id).putBack(m) }

    LaunchedEffect(chats.loaded) {
        // Nothing was chosen yet.
        if (chat.messages.isNotEmpty() || !chats.loaded || chats.choice(chat) != null || chats.sources.isEmpty()) return@LaunchedEffect
        delay(500)
        choosing = true
    }
    Column(Modifier.fillMaxSize().background(C.paper)) {
        TopBar(chat.title, left = { Back(back) }) {
            if (chat.messages.isNotEmpty()) Box {
                RoundButton(R.drawable.ic_more_horiz, "More") { menu = true }
                Menu(menu, { menu = false }, listOf(MenuItem("New chat", R.drawable.ic_edit_square) { phone.newChat() }, MenuItem("Rename", R.drawable.ic_edit) { renaming = true }, MenuItem("Delete chat", R.drawable.ic_delete, bad = true) { deleting = true }))
            }
        }
        Thread(chat.sends, dock = {
            AnimatedContent(chat.asks, transitionSpec = { (slideInVertically(smooth(0.4)) { it / 2 } + fadeIn(smooth(0.4))) togetherWith fadeOut(smooth(0.2)) using SizeTransform(false) { _, _ -> smooth(0.4) } }, contentKey = { it?.id }, label = "ask") { a -> if (a != null) ToolAskCard(a) else Box(Modifier.fillMaxWidth()) }
            AnimatedVisibility(chat.queued.isNotEmpty(), enter = fadeIn(smooth()) + expandVertically(smooth()), exit = fadeOut(smooth()) + shrinkVertically(smooth())) {
                Queued(chat.queued.map { m -> m.text to m.images.mapNotNull { bitmap(it.jpeg) } }, "Queued: goes when the answer is done", { chats.sendNow(chat) }) { put(chats.takeBack(chat)) }
            }
            val level = if (here) chats.thinkingHere else chats.thinking
            val tuning = Tuning(choice?.let { shortModel(it.second) } ?: "", level.name, Provider.Thinking.entries.map { it.name to Tuning.name(it.name) }, { e -> Provider.Thinking.valueOf(e).let { if (here) chats.thinkingHere = it else chats.thinking = it } }) { choosing = true }
            val tools = chats.tools
            Composer(
                phone.draft(chat.id), if (drawing) "Describe the picture" else "Message", chat.busy, choice == null && !drawing, !here, phone.hosts, tuning = tuning, tools = tools.settings.on to { tools.settings = tools.settings.copy(on = it) },
                draws = if (tools.settings.painter == null) null else drawing to { drawing = it }, stop = { put(chats.interrupt(chat)) },
            ) { m -> if (drawing) { drawing = false; chats.sendPicture(m, chat) } else chats.send(m, chat) }
        }) {
            if (chat.messages.isEmpty()) entry("mark") {
                Column(Modifier.fillMaxWidth().padding(top = 130.dp), Arrangement.spacedBy(18.dp), Alignment.CenterHorizontally) {
                    Mark(7.dp, C.tertiary)
                    Text("What is on your mind?", color = C.secondary, style = T.title3)
                }
            }
            for (m in chat.messages) entry(m.id) { if (m.user) Mine(m, chat, put) else Answer(m, chat) }
        }
    }
    if (choosing) ModelSheet(chat) { choosing = false }
    if (renaming) Naming(chat.title, { renaming = false }) { chats.rename(chat, it) }
    if (deleting) Sure("Delete this chat for good?", "Delete chat", { deleting = false }) { phone.path = emptyList(); chats.delete(chat) }
}

@Composable private fun Mine(m: Message, chat: Chat, put: (Outgoing?) -> Unit) {
    val phone = LocalPhone.current
    val images = m.photos.mapNotNull { name -> key(name) { picture(remember(name) { phone.chats.photo(name, chat) }) } }
    Copying(m.text, listOf(MenuItem("Edit", R.drawable.ic_edit) { put(phone.chats.edit(m, chat)) })) { Bubble(m.text, images, it) }
}

@Composable private fun Answer(m: Message, chat: Chat) {
    val phone = LocalPhone.current
    val copy = copier()
    Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp)) {
        for (d in Deeds.all(m.steps)) key(d.id) { if (d.words != null) Copying(d.words) { menu -> Held(menu) { MarkdownView(d.words) } } else DeedsView(d, chat) }
        // From the first moment, whether the model shows its thoughts or not; but not while a tool is at work.
        if (m.thinking.isNotEmpty() || m.live && m.text.isEmpty() && m.steps.none { it.going }) key("thoughts", m.steps.size) {
            ThinkingView(m.thinking, if (m.live && m.text.isEmpty()) m.since else null, m.seconds, if (m.live && phone.local.waking && phone.chats.choice(chat)?.first?.onPhone == true) "Loading the model" else "Thinking")
        }
        if (m.text.isNotEmpty()) Copying(m.text) { menu -> Held(menu) { MarkdownView(flowing(m.text, m.live)) } }
        m.error?.let { Text(it, color = C.bad, style = T.subheadline) }
        AnimatedVisibility(!m.live, enter = fadeIn(smooth(0.35)), exit = fadeOut(smooth(0.1))) {
            Row(Modifier.offset(x = (-11).dp)) {
                if (m.words.isNotEmpty()) PlainIcon(R.drawable.ic_content_copy, "Copy", touch = 42.dp) { copy(m.words) }
                if (m === chat.messages.lastOrNull()) PlainIcon(R.drawable.ic_refresh, "Answer again", touch = 42.dp) { phone.chats.reply(chat) }
            }
        }
    }
}

/** Every model of every service. */
@Composable private fun ModelSheet(chat: Chat, close: () -> Unit) = Sheet(close) { hand ->
    val phone = LocalPhone.current
    val chats = phone.chats
    var query by remember { mutableStateOf("") }
    val name = query.trim()
    val now = chats.choice(chat)
    SheetHead("Model", close = { hand.close() })
    SearchField(query, "Search, or write a model's name", plain = true) { query = it }
    LazyColumn(Modifier.fillMaxSize().navigationBarsPadding()) {
        for (p in chats.sources) {
            val models = p.all.filter { name.isEmpty() || it.contains(name, true) }
            if (models.isEmpty()) continue
            item("service ${p.id}") { ListHead(p.name) }
            items(models, { "${p.id} $it" }) { m -> ListRow({ chats.choose(p, m, chat); hand.close() }) { Chosen(m, on = now?.first?.id == p.id && now.second == m) } }
        }
        // One that the service does not list.
        val open = if (name.isEmpty()) emptyList() else chats.providers.filter { name !in it.all }
        if (open.isNotEmpty()) {
            items(open, { "new ${it.id}" }) { p -> ListRow({ val q = p.with(name); chats.put(q); chats.choose(q, name, chat); hand.close() }) { Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) { Icon(R.drawable.ic_add, 22.dp); Text("Use \"$name\" from ${p.name}") } } }
            item("hint") { Text("For a model that is not in the list: write its name exactly as the service does.", Modifier.padding(20.dp, 6.dp), C.secondary, style = T.footnote) }
        }
        item("services") { ListRow({ hand.close { phone.path = listOf(Route.Settings, Route.Providers) } }) { Text("Manage services", style = T.body.medium) } }
        if (phone.local.possible) item("local") { ListRow({ hand.close { phone.path = listOf(Route.Settings, Route.Local) } }) { Text("Models that work without internet", style = T.body.medium) } }
    }
}
