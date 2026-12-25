// Settings: groups of rows on a ground of their own, and under a group a sentence that says what it means.
package io.github.aes_gcm.coding.ui

import androidx.annotation.DrawableRes
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.aes_gcm.coding.R

@Composable fun FormScreen(title: String, back: () -> Unit, right: @Composable RowScope.() -> Unit = {}, sub: String? = null, content: @Composable ColumnScope.() -> Unit) = Column(Modifier.fillMaxSize().background(C.now.form)) {
    TopBar(title, sub?.let { { Text(it, maxLines = 1) } }, { Back(back) }, small = false, right = right)
    Form(content = content)
}

@Composable fun Form(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) = Box(modifier.fillMaxSize().verticalScroll(rememberScrollState()).imePadding().navigationBarsPadding(), Alignment.TopCenter) {
    Column(Modifier.widthIn(max = 760.dp).padding(18.dp, 8.dp, 18.dp, 32.dp), Arrangement.spacedBy(22.dp), content = content)
}

class Rows { val all = ArrayList<@Composable () -> Unit>(); fun row(f: @Composable () -> Unit) { all += f } }

/** `foot` in red: something went wrong. */
@Composable fun Group(head: String? = null, foot: String? = null, bad: Boolean = false, panel: Boolean = false, content: Rows.() -> Unit) = Column(Modifier.fillMaxWidth()) {
    if (head != null) Text(head, Modifier.padding(18.dp, 0.dp, 18.dp, 8.dp), C.ink.copy(alpha = 0.55f), style = T.subheadline.semi)
    val rows = Rows().apply(content).all
    if (rows.isNotEmpty()) Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(24.dp)).background(if (panel) C.ink.copy(alpha = 0.06f) else C.now.formGroup)) {
        for ((i, r) in rows.withIndex()) {
            if (i > 0) Box(Modifier.fillMaxWidth().padding(horizontal = 18.dp).height(0.5.dp).background(C.hairline))
            r()
        }
    }
    if (!foot.isNullOrEmpty()) Text(foot, Modifier.padding(18.dp, 8.dp, 18.dp, 0.dp), if (bad) C.bad else C.secondary, style = T.footnote)
}

/** One row, whatever is in it. */
@Composable fun RowBox(onClick: (() -> Unit)? = null, enabled: Boolean = true, content: @Composable RowScope.() -> Unit) =
    Row(Modifier.fillMaxWidth().then(if (onClick != null) Modifier.clickable(enabled, role = Role.Button, onClick = onClick) else Modifier).heightIn(min = 52.dp).padding(horizontal = 18.dp, vertical = 10.dp), Arrangement.spacedBy(14.dp), Alignment.CenterVertically, content)

/** Icon, name, value, and an arrow when there is something behind it. */
fun Rows.item(name: String, value: String = "", @DrawableRes icon: Int? = null, enabled: Boolean = true, onClick: (() -> Unit)? = null) = row {
    RowBox(onClick, enabled) {
        if (icon != null) Icon(icon, 24.dp)
        Text(name, if (value.isEmpty()) Modifier.weight(1f) else Modifier, style = T.body)
        if (value.isNotEmpty()) Text(value, Modifier.weight(1f), C.secondary, style = T.body, maxLines = 1, overflow = TextOverflow.Ellipsis, textAlign = androidx.compose.ui.text.style.TextAlign.End)
        if (onClick != null) Chevron(tint = C.tertiary)
    }
}

/** Something to do at once. */
fun Rows.button(text: String, enabled: Boolean = true, bad: Boolean = false, strong: Boolean = false, busy: Boolean = false, onClick: () -> Unit) = row {
    RowBox(onClick, enabled && !busy) {
        Text(text, Modifier.weight(1f), if (!enabled) C.tertiary else if (bad) C.bad else C.ink, style = if (strong) T.body.semi else T.body)
        if (busy) Spinner()
    }
}

fun Rows.sure(text: String, question: String, yes: String, enabled: Boolean = true, action: () -> Unit) = row {
    var asking by remember { mutableStateOf(false) }
    RowBox({ asking = true }, enabled) { Text(text, Modifier.weight(1f), if (enabled) C.bad else C.tertiary, style = T.body) }
    if (asking) Sure(question, yes, { asking = false }, action)
}

fun Rows.pick(title: String, sub: String = "", on: Boolean, onClick: () -> Unit) = row { RowBox(onClick) { Chosen(title, sub, on, Modifier.weight(1f)) } }

fun Rows.switch(name: String, on: Boolean, about: String = "", @DrawableRes icon: Int? = null, set: (Boolean) -> Unit) = row {
    RowBox({ set(!on) }) {
        if (icon != null) Icon(icon, 24.dp)
        Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
            Text(name, style = T.body)
            if (about.isNotEmpty()) Text(about, color = C.secondary, style = T.subheadline)
        }
        Toggle(on, set)
    }
}

@Composable fun Toggle(on: Boolean, set: (Boolean) -> Unit) = Switch(on, set, colors = SwitchDefaults.colors(Color.White, C.good, C.good, checkedIconColor = C.good, uncheckedThumbColor = Color.White, uncheckedTrackColor = C.ink.copy(alpha = 0.16f), uncheckedBorderColor = Color.Transparent))

/** Plain words in a row. */
fun Rows.words(text: String, color: @Composable () -> Color = { C.secondary }) = row { RowBox { Text(text, Modifier.weight(1f), color(), style = T.subheadline) } }

/** A field without a frame: its words, or what it is for. */
@Composable fun Field(value: String, set: (String) -> Unit, hint: String, modifier: Modifier = Modifier, style: TextStyle = T.body, lines: IntRange = 1..1, plain: Boolean = false, kind: KeyboardType = KeyboardType.Text, done: (() -> Unit)? = null) = BasicTextField(
    value, set, modifier.fillMaxWidth(), textStyle = style.copy(color = LocalContentColor.current), singleLine = lines.last == 1, minLines = lines.first, maxLines = lines.last, cursorBrush = SolidColor(C.ink),
    // Addresses, keys and names of models are written as they are.
    keyboardOptions = KeyboardOptions(if (plain) KeyboardCapitalization.None else KeyboardCapitalization.Sentences, if (plain) false else null, if (plain && kind == KeyboardType.Text) KeyboardType.Ascii else kind, if (lines.last > 1) ImeAction.Default else ImeAction.Done),
    keyboardActions = KeyboardActions { done?.invoke(); defaultKeyboardAction(ImeAction.Done) },
    decorationBox = { inner -> Box { if (value.isEmpty()) Text(hint, color = C.tertiary, style = style, maxLines = if (lines.last == 1) 1 else 3, overflow = TextOverflow.Ellipsis); inner() } },
)

fun Rows.field(value: String, hint: String, plain: Boolean = false, lines: IntRange = 1..1, kind: KeyboardType = KeyboardType.Text, mono: Boolean = false, done: (() -> Unit)? = null, set: (String) -> Unit) = row {
    RowBox { Field(value, set, hint, Modifier.weight(1f), if (mono) T.command else T.body, lines, plain, kind, done) }
}

/** A key: seen while it is written, and only its end afterwards. The keyboard takes it for a password: it learns nothing of it. */
fun Rows.key(key: String, set: (String) -> Unit) = row {
    var writing by remember { mutableStateOf(key.isEmpty()) }
    RowBox {
        if (writing) Field(key, set, "Key", Modifier.weight(1f), T.body.copy(fontFamily = FontFamily.Monospace), plain = true, kind = KeyboardType.Password) else {
            Text("Key", Modifier.weight(1f))
            Text("…${key.takeLast(4)}", color = C.secondary, style = T.body.copy(fontFamily = FontFamily.Monospace))
            PlainText("Change", style = T.body.semi) { set(""); writing = true }
        }
    }
}
