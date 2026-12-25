// What the agent waits on the user for: the same prompts the terminal shows. Answers are buttons on the card; anything else is
// written into the message field below it.
package io.github.aes_gcm.coding.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import io.github.aes_gcm.coding.R
import io.github.aes_gcm.coding.core.Ask
import io.github.aes_gcm.coding.core.Json
import io.github.aes_gcm.coding.core.ToolAsk
import io.github.aes_gcm.coding.core.obj
import kotlinx.coroutines.launch

@Composable private fun Card(id: String, content: @Composable ColumnScope.() -> Unit) {
    val hand = LocalHapticFeedback.current
    LaunchedEffect(id) { hand.performHapticFeedback(HapticFeedbackType.Reject) }
    Column(Modifier.padding(12.dp, 8.dp, 12.dp, 0.dp).fillMaxWidth().floating(RoundedCornerShape(28.dp)).padding(16.dp), Arrangement.spacedBy(12.dp), content = content)
}

@Composable private fun Small(text: String, enabled: Boolean = true, onClick: () -> Unit) = Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable(enabled, onClick = onClick).heightIn(min = 40.dp).padding(horizontal = 8.dp), Alignment.Center) { Text(text, color = C.secondary, style = T.subheadline, textAlign = androidx.compose.ui.text.style.TextAlign.Center) }

@Composable fun AskCard(ask: Ask, more: Int, answer: suspend (Json) -> Unit) {
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val say = { v: Json -> if (!busy) { busy = true; scope.launch { try { answer(v) } finally { busy = false } } } }
    Card(ask.id) {
        if (more > 0) Text("1 of ${more + 1}", color = C.secondary, style = T.footnote)
        when (val b = ask.body) {
            is Ask.Permission -> Permission(b, !busy) { say(it) }
            is Ask.Questions -> Questions(b.all, !busy) { say(it) }
            is Ask.Plan -> {
                Text("Go ahead with this plan?", style = T.headline)
                Whole { MarkdownView(b.text) }
                MainButton("Yes, and work autonomously", enabled = !busy) { say(obj("approved" to true, "mode" to "auto")) }
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    MainButton("No", Modifier.weight(1f), quiet = true, enabled = !busy) { say(obj("approved" to false)) }
                    MainButton("Yes, asking first", Modifier.weight(1f), quiet = true, enabled = !busy) { say(obj("approved" to true, "mode" to "ask")) }
                }
            }
        }
    }
}

@Composable private fun Permission(p: Ask.Permission, enabled: Boolean, say: (Json) -> Unit) {
    Text(if (p.tool == "Bash") "Run this command?" else p.diff?.let { if (it.created) "Create this file?" else "Make this edit?" } ?: "Allow ${p.tool}?", style = T.headline)
    val about = listOfNotNull(p.description, p.agent?.let { "Asked by the agent \"$it\"" }).joinToString(". ")
    if (about.isNotEmpty()) Text(about, color = C.secondary, style = T.subheadline)
    Whole {
        p.command?.let { Code(it) }
        p.diff?.let { d ->
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { Text(d.path, Modifier.weight(1f, false), C.secondary, style = T.mono); Changed(d.added, d.removed) }
            DiffView(d.diff)
        }
        p.text?.let {
            Text(p.title, color = C.secondary, style = T.mono)
            Code(it)
        }
    }
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        MainButton("Deny", Modifier.weight(1f), quiet = true, enabled = enabled) { say(obj("action" to "deny")) }
        MainButton("Allow", Modifier.weight(1f), enabled = enabled) { say(obj("action" to "allow")) }
    }
    Small("Always allow ${p.always.replace("`", "")} in this session", enabled) { say(obj("action" to "allow_always")) }
}

/** The part of a card that may be longer than its place. All of it can be scrolled to, and it says when there is more. */
@Composable private fun Whole(content: @Composable ColumnScope.() -> Unit) {
    val at = rememberScrollState()
    val scope = rememberCoroutineScope()
    Column(Modifier.fillMaxWidth().heightIn(max = 300.dp).verticalScroll(at), Arrangement.spacedBy(10.dp), content = content)
    if (at.maxValue - at.value > 8 && at.maxValue != Int.MAX_VALUE) Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable { scope.launch { at.animateScrollTo(at.value + (at.viewportSize * 0.85).toInt()) } }.heightIn(min = 32.dp), Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally), Alignment.CenterVertically) {
        Icon(R.drawable.ic_arrow_downward, 18.dp)
        Text("There is more", style = T.subheadline.semi)
    }
}

@Composable private fun Questions(all: List<Ask.Question>, enabled: Boolean, say: (Json) -> Unit) {
    val picked = remember { mutableStateMapOf<Int, List<String>>() }
    val other = remember { mutableStateMapOf<Int, String>() }
    // One question with one answer needs no second tap.
    val single = all.size == 1 && !all[0].multi
    fun value(i: Int) = ((picked[i] ?: emptyList()) + (other[i] ?: "").trim()).filter { it.isNotEmpty() }.joinToString(", ")
    fun send() = say(obj("answers" to all.indices.associate { all[it].question to value(it) }))
    fun pick(i: Int, label: String) {
        val p = picked[i] ?: emptyList()
        if (all[i].multi) picked[i] = if (label in p) p - label else p + label else {
            picked[i] = listOf(label)
            other[i] = ""
        }
        if (single) send()
    }
    Whole {
        for ((i, q) in all.withIndex()) {
            Text(q.question, Modifier.padding(top = if (i > 0) 8.dp else 0.dp), style = T.headline)
            for (o in q.options) {
                val on = o.label in (picked[i] ?: emptyList())
                Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(C.ink.copy(alpha = if (on) 0.16f else 0.08f)).clickable(enabled) { pick(i, o.label) }.heightIn(min = 48.dp).padding(horizontal = 14.dp, vertical = 11.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                    Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
                        Text(o.label, style = T.body.medium)
                        if (!o.description.isNullOrEmpty()) Text(o.description, color = C.secondary, style = T.subheadline)
                    }
                    if (q.multi || on) Icon(if (on) R.drawable.ic_check_circle_fill else R.drawable.ic_radio_button_unchecked, 24.dp, if (on) C.ink else C.tertiary)
                }
            }
            if (!single) Field(other[i] ?: "", { v ->
                other[i] = v
                if (v.isNotEmpty() && !q.multi) picked[i] = emptyList()
            }, "Something else", Modifier.clip(RoundedCornerShape(16.dp)).background(C.ink.copy(alpha = 0.05f)).heightIn(min = 46.dp).padding(horizontal = 14.dp, vertical = 11.dp))
        }
    }
    if (!single) MainButton("Answer", enabled = enabled && all.indices.all { value(it).isNotEmpty() }) { send() }
    Small("Dismiss", enabled) { say(obj("answers" to null)) }
}

/** Something cannot be undone: the user decides. */
@Composable fun ToolAskCard(ask: ToolAsk) {
    val phone = LocalPhone.current
    Card(ask.id) {
        Text(ask.question, style = T.headline)
        if (ask.detail.isNotEmpty()) Whole { Text(ask.detail, Modifier.fillMaxWidth(), C.secondary, style = T.mono.copy(fontFamily = FontFamily.Monospace)) }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            MainButton("No", Modifier.weight(1f), quiet = true) { ask.answer(false) }
            MainButton(ask.button, Modifier.weight(1f)) { ask.answer(true) }
        }
        Small("Yes, and never ask about such things again") {
            phone.chats.tools.settings = phone.chats.tools.settings.copy(asks = false)
            ask.answer(true)
        }
    }
}
