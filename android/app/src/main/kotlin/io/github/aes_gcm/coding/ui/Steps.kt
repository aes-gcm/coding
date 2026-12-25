// What an agent does between two things it says: thoughts, commands, files. Steps in a row are one quiet line in the
// conversation, which says what they were. A tap opens a panel with all of them, and there each one can be looked into.
package io.github.aes_gcm.coding.ui

import androidx.activity.compose.BackHandler
import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import io.github.aes_gcm.coding.R
import io.github.aes_gcm.coding.core.Detail
import io.github.aes_gcm.coding.core.Entry
import io.github.aes_gcm.coding.core.Item
import io.github.aes_gcm.coding.core.Talk
import io.github.aes_gcm.coding.core.duration

/** One thing on the screen: an entry of its own, or steps in a row. */
class Passage(val id: String, val entries: List<Entry>, val steps: Boolean) {
    companion object {
        fun all(entries: List<Entry>): List<Passage> {
            val out = ArrayList<Passage>()
            var row = ArrayList<Entry>()
            for (e in entries) {
                if (!e.step) { row = ArrayList(); out += Passage(e.id, listOf(e), false) } else {
                    if (row.isEmpty()) { row = arrayListOf(e); out += Passage(e.id, row, true) } else row += e
                }
            }
            return out
        }
    }
}

/** Tools by what they do, and the words for it. */
enum class StepKind(@param:DrawableRes val icon: Int, /** Before what it was done to: "Ran" npm test, and "Running" npm test while it does. */ val done: String? = null, val now: String? = null) {
    Command(R.drawable.ic_terminal, "Ran", "Running"), Edit(R.drawable.ic_edit, "Edited", "Editing"), Write(R.drawable.ic_edit, "Wrote", "Writing"), Read(R.drawable.ic_description, "Read", "Reading"), Search(R.drawable.ic_search, "Searched for", "Searching for"),
    Find(R.drawable.ic_search, "Looked for", "Looking for"), Look(R.drawable.ic_folder, "Looked into", "Looking into"), Web(R.drawable.ic_language, "Searched the web for", "Searching the web for"), Page(R.drawable.ic_language, "Read", "Reading"),
    Agent(R.drawable.ic_group, "Agent:", "Agent at work:"), Tasks(R.drawable.ic_checklist), Plan(R.drawable.ic_checklist), Question(R.drawable.ic_contact_support), Other(R.drawable.ic_handyman);

    /** Several of a kind: "ran a command", "ran 4 commands". */
    fun count(n: Int): String {
        fun say(one: String, many: String) = if (n == 1) one else many.replace("#", "$n")
        return when (this) {
            Command -> say("ran a command", "ran # commands")
            Edit, Write -> say("edited a file", "made # edits")
            Read -> say("read a file", "read # files")
            Search, Find, Look -> say("searched the files", "searched the files # times")
            Web -> say("searched the web", "searched the web # times")
            Page -> say("read a web page", "read # web pages")
            Agent -> say("used an agent", "used agents # times")
            Tasks -> "updated the tasks"
            Plan -> "made a plan"
            Question -> say("asked you a question", "asked you # questions")
            Other -> say("used a tool", "used tools # times")
        }
    }

    companion object {
        private val kinds = listOf(
            "Bash" to Command, "KillShell" to Command, "Write" to Write, "Edit" to Edit, "MultiEdit" to Edit, "NotebookEdit" to Edit, "Read" to Read, "LS" to Look, "Grep" to Search, "Glob" to Find, "WebSearch" to Web, "WebFetch" to Page, "Agent" to Agent, "Sessions" to Agent, "Send" to Agent,
            "TodoWrite" to Tasks, "ExitPlanMode" to Plan, "AskUser" to Question,
        )
        fun of(tool: String): StepKind = if (tool == "Task") Agent else kinds.find { tool.startsWith(it.first) }?.second ?: Other

        /** "Ran 4 commands, read a file", in the order in which they first came. */
        fun summary(tools: List<String>): String {
            val counts = LinkedHashMap<StepKind, Int>()
            for (t in tools) { val k = of(t).let { if (it == Write) Edit else if (it == Find || it == Look) Search else it }; counts[k] = (counts[k] ?: 0) + 1 }
            return counts.entries.joinToString(", ") { it.key.count(it.value) }.capital
        }
    }
}

private val String.capital get() = replaceFirstChar { it.uppercase() }

val Item.Tool.kind: StepKind get() = StepKind.of(name)
val Item.Tool.failed: Boolean get() = status == "error"
/** What it was done to: a command, a file, words to look for. */
val Item.Tool.thing: String? get() = Regex("\\w+\\(([\\s\\S]*)\\)").matchEntire(title)?.groupValues?.get(1)?.trim()?.replace('\n', ' ')?.ifEmpty { null }

/** One line about it. */
fun Item.Tool.line(now: Boolean): AnnotatedString {
    val k = kind
    val verb = if (now) k.now else k.done
    if (verb == null) return AnnotatedString(if (k == StepKind.Other) title else if (now && k == StepKind.Question) "Waiting for your answer" else k.count(1).capital)
    val o = thing ?: return AnnotatedString(if (now) "Preparing the next step" else k.count(1).capital)
    return buildAnnotatedString {
        append("$verb ")
        if (k == StepKind.Command) withStyle(SpanStyle(fontFamily = FontFamily.Monospace, fontSize = 0.82.em)) { append(o) } else append(o)
    }
}

/** For steps that were only thoughts, or something a service did by itself. */
fun thought(e: List<Entry>): String {
    e.find { it.kind == Item.Kind.server }?.let { return it.item.text }
    val s = e.sumOf { it.item.ms ?: 0.0 } / 1000
    return if (s < 1) "Thought" else "Thought for ${duration(s)}"
}

@Composable fun Changed(added: Int, removed: Int) {
    if (added > 0 || removed > 0) Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        if (added > 0) Text("+$added", color = C.good, style = T.footnote.digits, maxLines = 1)
        if (removed > 0) Text("−$removed", color = C.bad, style = T.footnote.digits, maxLines = 1)
    }
}

/** A quiet line that can be tapped. */
@Composable fun QuietLine(open: () -> Unit, content: @Composable RowScope.() -> Unit) = CompositionLocalProvider(LocalContentColor provides C.secondary) {
    Row(Modifier.clip(RoundedCornerShape(8.dp)).clickable(onClick = open).heightIn(min = 28.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically, content)
}

/** The line in the conversation. */
@Composable fun StepsLine(entries: List<Entry>, /** The agent is still at it. */ live: Boolean, open: () -> Unit) {
    // What is going on right now has a line of its own, and joins the others when it is done.
    val now = if (live) entries.findLast { it.item.going } else null
    val done = entries.filter { it !== now }
    Column(Modifier.fillMaxWidth()) {
        AnimatedVisibility(done.isNotEmpty(), enter = fadeIn(smooth()) + expandVertically(smooth()), exit = fadeOut(smooth())) { Summary(done, open) }
        if (now != null) key(now.id) {
            val i = now.item
            val t = i.tool
            Box(Modifier.padding(top = if (done.isNotEmpty()) 10.dp else 0.dp)) {
                if (now.kind == Item.Kind.thinking) ThinkingView(i.text, i.date) else if (t != null) Column {
                    QuietLine(open) {
                        Text(t.line(true), Modifier.weight(1f, false).shimmer(), style = T.callout, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Clock(i.date, T.footnote)
                        Chevron()
                    }
                    t.activity.lastOrNull()?.let { Text(it, color = C.secondary, style = T.footnote, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                }
            }
        }
    }
}

@Composable private fun Summary(done: List<Entry>, open: () -> Unit) {
    val tools = done.mapNotNull { it.item.tool }
    val failed = tools.count { it.failed }
    QuietLine(open) {
        Text(if (tools.size == 1) tools[0].line(false) else AnnotatedString(if (tools.isEmpty()) thought(done) else StepKind.summary(tools.map { it.name })), Modifier.weight(1f, false), style = T.callout, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Changed(tools.sumOf { it.preview?.added ?: 0 }, tools.sumOf { it.preview?.removed ?: 0 })
        if (failed > 0) Text(if (tools.size == 1) "failed" else "$failed failed", color = C.bad, style = T.footnote, maxLines = 1)
        Chevron()
    }
}

// ---- the panel ------------------------------------------------------------------------------------------

/** `first`: the first of the steps; more may come while the panel is open. */
@Composable fun StepsSheet(talk: Talk, first: String, onClose: () -> Unit) = Sheet(onClose) { hand ->
    val entries = Passage.all(talk.entries).find { it.id == first }?.entries ?: emptyList()
    val tools = entries.mapNotNull { it.item.tool?.name }
    val words = if (tools.isEmpty()) thought(entries) else StepKind.summary(tools)
    Pages(entries, { it.id }, if (words.length > 30) "${entries.size} steps" else words, { e -> e.item.tool?.name ?: thought(listOf(e)) }, hand, { e, last, open -> StepRow(e, last, open) }) { StepDetail(it, talk) }
}

/** A list, and one of it in full: with one alone there is no list. */
@Composable fun <X : Any> ColumnScope.Pages(all: List<X>, id: (X) -> String, title: String, name: (X) -> String, hand: SheetHand, row: @Composable (X, Boolean, () -> Unit) -> Unit, detail: @Composable (X) -> Unit) {
    var shown by remember { mutableStateOf<String?>(null) }
    val one = if (all.size == 1) id(all[0]) else shown
    BackHandler(all.size > 1 && shown != null) { shown = null }
    AnimatedContent(one, Modifier.weight(1f), { val on = if (targetState != null) 1 else -1; (slideInHorizontally(smooth()) { on * it / 3 } + fadeIn(smooth(0.2))) togetherWith (slideOutHorizontally(smooth()) { -on * it / 3 } + fadeOut(smooth(0.2))) }, label = "pages") { which ->
        val x = all.find { id(it) == which }
        Column(Modifier.fillMaxSize()) {
            if (which != null && x != null) {
                if (all.size == 1) SheetHead(name(x), close = { hand.close() }) else SheetHead(name(x), back = { shown = null }) { RoundButton(R.drawable.ic_close, "Close") { hand.close() } }
                Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).navigationBarsPadding().padding(horizontal = 20.dp, vertical = 12.dp), Arrangement.spacedBy(18.dp)) { detail(x) }
            } else {
                SheetHead(title, close = { hand.close() })
                Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).navigationBarsPadding().padding(horizontal = 20.dp, vertical = 10.dp)) { for ((n, e) in all.withIndex()) key(id(e)) { row(e, n == all.lastIndex) { shown = id(e) } } }
            }
        }
    }
}

/** A step in a list, joined to the next one by a line. */
@Composable fun Joined(@DrawableRes icon: Int, going: Boolean, last: Boolean, open: () -> Unit, content: @Composable RowScope.() -> Unit) = Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable(onClick = open).height(IntrinsicSize.Min), Arrangement.spacedBy(14.dp)) {
    Column(Modifier.fillMaxHeight(), Arrangement.spacedBy(6.dp), Alignment.CenterHorizontally) {
        Box(Modifier.size(24.dp), Alignment.Center) { if (going) Spinner(16.dp) else Icon(icon, 20.dp, C.secondary) }
        if (!last) Box(Modifier.width(2.dp).weight(1f).background(C.hairline, CircleShape))
    }
    Row(Modifier.weight(1f).heightIn(min = 24.dp).padding(bottom = if (last) 4.dp else 20.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
        content()
        Chevron(tint = C.tertiary)
    }
}

@Composable private fun StepRow(e: Entry, last: Boolean, open: () -> Unit) {
    val i = e.item
    val t = i.tool
    Joined(t?.kind?.icon ?: if (i.kind == Item.Kind.thinking) R.drawable.ic_psychology else R.drawable.ic_auto_awesome, i.going, last, open) {
        val command = t?.takeIf { it.kind == StepKind.Command }?.thing
        Text(command?.let { AnnotatedString(it) } ?: t?.line(i.going) ?: AnnotatedString(if (i.kind == Item.Kind.server) i.text else thought(listOf(e))), Modifier.weight(1f), if (t == null) C.secondary else C.ink, style = if (command != null) T.command else T.callout, maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (t != null) {
            t.preview?.takeIf { it.diff != null }?.let { Changed(it.added, it.removed) }
            if (t.failed) Text("failed", color = C.bad, style = T.footnote)
        }
    }
}

/** Everything about one step: what it was, on what, and what came of it. */
@Composable private fun StepDetail(e: Entry, talk: Talk) {
    val phone = LocalPhone.current
    var detail by remember { mutableStateOf<Detail?>(null) }
    var asked by remember { mutableStateOf(false) }
    val i = e.item
    val t = i.tool
    LaunchedEffect(i.going) {
        if (i.going) return@LaunchedEffect
        phone.attempt { talk.detail(e.id) }?.let { detail = it }
        asked = true
    }
    val d = detail
    d?.about?.takeIf { it.isNotEmpty() }?.let { Text(it) }
    if (t == null) SelectionContainer { Text((d?.text ?: i.text).trim(), style = T.answer) } else {
        val command = d?.command ?: if (t.kind == StepKind.Command) t.thing else null
        if (command != null) Part("Command", command) else t.thing?.let { Part(when (t.kind) { StepKind.Search, StepKind.Find, StepKind.Web -> "Looked for"; StepKind.Page -> "Address"; StepKind.Other, StepKind.Agent -> "Input"; else -> "File" }, it) }
        if (t.activity.isNotEmpty() && t.running) Part("Doing", t.activity.joinToString("\n"))
        val diff = d?.diff ?: t.preview?.diff
        val out = d?.text ?: if (t.running) t.progress else t.preview?.text
        if (diff != null) Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) { Text("Changes", color = C.secondary, style = T.subheadline); Changed(t.preview?.added ?: 0, t.preview?.removed ?: 0) }
            DiffView(diff)
        } else if (!out.isNullOrEmpty()) Part(if (t.failed) "What went wrong" else if (t.running) "Output so far" else "Output", out) else if (asked) Text(t.summary ?: "No output", color = C.secondary, style = T.subheadline)
        d?.images?.takeIf { it.isNotEmpty() }?.let { Pictures(remember(it) { it.mapNotNull(::bitmap) }) }
    }
    if (!asked && !i.going) Box(Modifier.fillMaxWidth(), Alignment.Center) { Spinner() }
}

/** Something with a name, and a button to copy it. */
@Composable fun Part(name: String, text: String) = Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
    val copy = copier()
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(name, Modifier.weight(1f), C.secondary, style = T.subheadline)
        PlainIcon(R.drawable.ic_content_copy, "Copy", size = 18.dp, touch = 36.dp) { copy(text) }
    }
    // A page may be long: all of it at once would take seconds to lay out.
    Code(if (text.length > 12_000) text.take(12_000) + "\n…" else text, copies = false)
}
