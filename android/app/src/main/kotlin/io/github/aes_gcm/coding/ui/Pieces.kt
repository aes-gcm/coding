// Small pieces used on several screens.
package io.github.aes_gcm.coding.ui

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.PersistableBundle
import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.scale
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.aes_gcm.coding.R
import io.github.aes_gcm.coding.core.Host
import io.github.aes_gcm.coding.core.duration
import io.github.aes_gcm.coding.core.status
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable fun Icon(@DrawableRes id: Int, size: Dp = 24.dp, tint: Color = LocalContentColor.current, modifier: Modifier = Modifier, label: String? = null) =
    Image(painterResource(id), label, modifier.size(size), colorFilter = ColorFilter.tint(tint))

/** The coding mark, from the terminal (src/tui/logo.ts, design/icons/mark.txt). */
private val MARK = listOf("..########..", ".##########.", "##.#......##", "##..#.....##", "##..#.....##", "##.#..###.##", ".##########.", "..##....##..")

@Composable fun Mark(size: Dp, color: Color = LocalContentColor.current, modifier: Modifier = Modifier) = Canvas(modifier.size(size * MARK[0].length, size * MARK.size)) {
    // On whole points of the screen, so that no fine lines show between the squares.
    val s = kotlin.math.floor(size.toPx()).coerceAtLeast(1f)
    for ((y, row) in MARK.withIndex()) {
        var x = 0
        while (x < row.length) {
            if (row[x] != '#') { x++; continue }
            val from = x
            while (x < row.length && row[x] == '#') x++
            drawRect(color, Offset(from * s, y * s), Size((x - from) * s, s))
        }
    }
}

/** How long something goes on by now. */
@Composable fun Clock(since: Long, style: TextStyle = LocalTextStyle.current, color: Color = LocalContentColor.current) {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(since) { while (true) { now = System.currentTimeMillis(); delay(1000 - (now - since).mod(1000L)) } }
    Text(duration((now - since) / 1000 * 1.0), style = style.digits, color = color, maxLines = 1)
}

/** Where glass would be on an iPhone: a plain surface with a fine line around it and a soft shadow. */
@Composable fun Modifier.floating(shape: Shape, color: Color = C.panel): Modifier = this
    .shadow(if (C.now.dark) 0.dp else 10.dp, shape, ambientColor = Color(0x33000000), spotColor = Color(0x33000000))
    .background(color, shape).border(0.5.dp, C.hairline, shape).clip(shape)

/** What goes by under a bar at the bottom fades away behind it. */
@Composable fun Modifier.fadeBehind(over: Dp): Modifier {
    val paper = C.paper
    return drawBehind {
        val h = over.toPx()
        drawRect(Brush.verticalGradient(0f to paper.copy(alpha = 0f), 0.6f to paper.copy(alpha = 0.86f), 1f to paper, endY = h), size = Size(size.width, h))
        drawRect(paper, Offset(0f, h), Size(size.width, (size.height - h).coerceAtLeast(0f)))
    }
}

/** A choice that is always in sight: everything side by side, all of the same width, and a knob under what is chosen. */
@Composable fun <X> Choice(all: List<X>, chosen: X?, choose: (X) -> Unit, modifier: Modifier = Modifier, name: @Composable ColumnScope.(X, Boolean) -> Unit) {
    val at by animateFloatAsState(all.indexOf(chosen).coerceAtLeast(0).toFloat(), snappy(0.28), label = "knob")
    val knob = C.ink.copy(alpha = 0.13f)
    Layout({
        Box(Modifier.background(knob, CircleShape))
        for (x in all) Column(Modifier.clip(CircleShape).selectable(x == chosen, role = Role.Tab) { choose(x) }.padding(horizontal = 10.dp), Arrangement.Center, Alignment.CenterHorizontally) { name(x, x == chosen) }
    }, modifier.padding(4.dp)) { m, c ->
        val (w, h) = c.maxWidth / all.size to c.maxHeight
        val p = m.map { it.measure(Constraints.fixed(w, h)) }
        layout(c.maxWidth, h) {
            p[0].place((at * w).toInt(), 0)
            for (i in all.indices) p[i + 1].place(i * w, 0)
        }
    }
}

/** The one thing to do on a screen. */
@Composable fun MainButton(text: String, modifier: Modifier = Modifier, quiet: Boolean = false, enabled: Boolean = true, busy: Boolean = false, onClick: () -> Unit) {
    val touch = remember { MutableInteractionSource() }
    val down by touch.collectIsPressedAsState()
    val k by animateFloatAsState(if (down) 0.98f else 1f, snappy(0.15), label = "press")
    val color = if (quiet) C.ink else C.paper
    Box(
        modifier.scale(k).alpha(if (enabled) 1f else 0.35f).clip(CircleShape).background(if (quiet) C.ink.copy(alpha = 0.09f) else C.ink).clickable(touch, null, enabled && !busy, role = Role.Button, onClick = onClick)
            .fillMaxWidth().heightIn(min = 50.dp).padding(horizontal = 20.dp, vertical = 12.dp), Alignment.Center,
    ) { if (busy) Spinner(20.dp, color) else Text(text, style = T.body.semi, color = color, textAlign = TextAlign.Center) }
}

@Composable fun Spinner(size: Dp = 18.dp, color: Color = C.secondary, modifier: Modifier = Modifier) = CircularProgressIndicator(modifier.size(size), color, strokeWidth = if (size > 24.dp) 3.dp else 2.dp, trackColor = Color.Transparent)

/** A round button in a bar. */
@Composable fun RoundButton(@DrawableRes icon: Int, label: String, modifier: Modifier = Modifier, enabled: Boolean = true, filled: Boolean = false, size: Dp = 44.dp, onClick: () -> Unit) = Box(
    modifier.alpha(if (enabled) 1f else 0.35f).size(size).then(if (filled) Modifier.clip(CircleShape).background(C.ink) else Modifier.floating(CircleShape)).clickable(enabled = enabled, role = Role.Button, onClickLabel = null, onClick = onClick).semantics { contentDescription = label }, Alignment.Center,
) { Icon(icon, 24.dp, if (filled) C.paper else C.ink) }

/** A small button without anything around it. */
@Composable fun PlainIcon(@DrawableRes icon: Int, label: String, modifier: Modifier = Modifier, size: Dp = 20.dp, tint: Color = C.secondary, touch: Dp = 44.dp, enabled: Boolean = true, onClick: () -> Unit) =
    Box(modifier.size(touch).clip(CircleShape).clickable(enabled = enabled, role = Role.Button, onClick = onClick).semantics { contentDescription = label }, Alignment.Center) { Icon(icon, size, tint) }

@Composable fun PlainText(text: String, modifier: Modifier = Modifier, style: TextStyle = T.subheadline, color: Color = C.ink, onClick: () -> Unit) =
    Box(modifier.clip(RoundedCornerShape(10.dp)).clickable(role = Role.Button, onClick = onClick).padding(horizontal = 8.dp, vertical = 6.dp), Alignment.Center) { Text(text, style = style, color = color, textAlign = TextAlign.Center) }

/** The bar at the top: the title in the middle, whatever stands beside it. */
@Composable fun TopBar(title: String, sub: (@Composable () -> Unit)? = null, left: (@Composable () -> Unit)? = null, small: Boolean = sub != null, right: @Composable RowScope.() -> Unit = {}) =
    Box(Modifier.fillMaxWidth().statusBarsPadding().heightIn(min = 60.dp).padding(horizontal = 12.dp, vertical = 6.dp)) {
        Box(Modifier.align(Alignment.CenterStart)) { left?.invoke() }
        Column(Modifier.align(Alignment.Center).padding(horizontal = 56.dp).semantics { heading() }, horizontalAlignment = Alignment.CenterHorizontally) {
            Text(title, style = if (small) T.subheadline.semi else T.headline, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (sub != null) CompositionLocalProvider(LocalTextStyle provides T.caption, LocalContentColor provides C.secondary) { sub() }
        }
        Row(Modifier.align(Alignment.CenterEnd), Arrangement.spacedBy(8.dp), Alignment.CenterVertically, right)
    }

@Composable fun Back(onClick: () -> Unit) = RoundButton(R.drawable.ic_arrow_back, "Back", onClick = onClick)

/** What stands in place of something that cannot be shown. */
@Composable fun Notice(@DrawableRes icon: Int?, title: String, text: String = "", modifier: Modifier = Modifier, actions: (@Composable ColumnScope.() -> Unit)? = null) = Box(modifier.fillMaxSize(), Alignment.Center) {
    Column(Modifier.widthIn(max = 320.dp).padding(24.dp), Arrangement.spacedBy(10.dp), Alignment.CenterHorizontally) {
        Box(Modifier.height(40.dp), Alignment.Center) { if (icon != null) Icon(icon, 38.dp, C.secondary) else Spinner(32.dp) }
        Text(title, style = T.title3, textAlign = TextAlign.Center)
        if (text.isNotEmpty()) Text(text, color = C.secondary, textAlign = TextAlign.Center)
        if (actions != null) Column(Modifier.padding(top = 8.dp).widthIn(max = 260.dp), Arrangement.spacedBy(10.dp), content = actions)
    }
}

/** Why a computer shows nothing, and what helps. */
@Composable fun Away(host: Host) {
    val phone = LocalPhone.current
    when (host.phase) {
        Host.Phase.Off -> Notice(R.drawable.ic_bedtime, "${host.name} is off or asleep", "It connects by itself as soon as it is awake.")
        Host.Phase.Locked -> Notice(R.drawable.ic_lock, "${host.name} is locked", phone.error.ifEmpty { host.error }) { MainButton("Unlock", busy = phone.unlocking) { phone.scope.launch { phone.unlock() } } }
        Host.Phase.Refused -> Notice(R.drawable.ic_link_off, "${host.name} is not linked", host.error) { MainButton("Remove it here") { phone.remove(host) } }
        Host.Phase.Blocked -> Notice(R.drawable.ic_public_off, "This network is not allowed", "Turn on your VPN. It connects by itself then.")
        Host.Phase.Offline -> Notice(R.drawable.ic_wifi_off, "No internet connection", "It connects by itself when the network is back.")
        Host.Phase.Connecting, Host.Phase.Ready -> Notice(null, "Connecting to ${host.name}")
    }
}

/** Text that is code: it wraps, so that all of it can be read, and can be copied. */
@Composable fun Code(text: String, modifier: Modifier = Modifier, /** Whether there is a button in its corner. */ copies: Boolean = true) {
    val copy = copier()
    Box(modifier.fillMaxWidth().background(C.ink.copy(alpha = 0.07f), RoundedCornerShape(14.dp))) {
        Text(text, Modifier.padding(14.dp, 12.dp, if (copies) 42.dp else 14.dp, 12.dp), C.ink, style = T.mono)
        if (copies) PlainIcon(R.drawable.ic_content_copy, "Copy", Modifier.align(Alignment.TopEnd), 16.dp, touch = 42.dp) { copy(text) }
    }
}

@Composable fun DiffView(diff: String, modifier: Modifier = Modifier) = Column(modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(C.ink.copy(alpha = 0.07f)).padding(vertical = 10.dp)) {
    for (l in diff.removeSuffix("\n").split('\n').take(3000)) {
        val c = if (l.startsWith("+")) C.good else if (l.startsWith("-")) C.bad else null
        Text(l.ifEmpty { " " }, Modifier.fillMaxWidth().background(c?.copy(alpha = 0.1f) ?: Color.Transparent).padding(horizontal = 14.dp, vertical = 1.dp), if (l.startsWith("@@")) C.secondary else c ?: C.ink, style = T.mono)
    }
}

/** Asks once more before something that cannot be undone. */
@Composable fun Sure(question: String, yes: String, onDismiss: () -> Unit, action: () -> Unit) = AlertDialog(
    onDismiss, { TextButton({ onDismiss(); action() }) { Text(yes, style = T.callout.semi, color = C.bad) } }, dismissButton = { TextButton(onDismiss) { Text("Cancel", style = T.callout.medium, color = C.ink) } },
    text = { Text(question, style = T.body, color = C.ink) }, containerColor = C.panel, shape = RoundedCornerShape(28.dp),
)

/** What a tap on "…" or a long press offers. */
class MenuItem(val text: String, @param:DrawableRes val icon: Int? = null, val bad: Boolean = false, val on: Boolean? = null, /** A line above it. */ val apart: Boolean = false, val action: () -> Unit)

@Composable fun Menu(open: Boolean, close: () -> Unit, items: List<MenuItem>, head: String? = null) = DropdownMenu(open, close, shape = RoundedCornerShape(18.dp), containerColor = C.panel, border = androidx.compose.foundation.BorderStroke(0.5.dp, C.hairline), modifier = Modifier.widthIn(min = 200.dp)) {
    for ((n, i) in items.withIndex()) {
        if (i.apart) HorizontalDivider(Modifier.padding(horizontal = 12.dp, vertical = 4.dp), color = C.hairline)
        if (head != null && i.apart && n > 0) Text(head, Modifier.padding(12.dp, 6.dp, 12.dp, 4.dp), C.secondary, style = T.footnote)
        DropdownMenuItem(
            { Text(i.text, style = T.callout, color = if (i.bad) C.bad else C.ink) }, { close(); i.action() },
            leadingIcon = i.icon?.let { { Icon(it, 22.dp, if (i.bad) C.bad else C.ink) } }, trailingIcon = if (i.on == true) { { Icon(R.drawable.ic_check, 20.dp, C.ink) } } else null,
        )
    }
}

@Composable fun ToastView() {
    val phone = LocalPhone.current
    var said by remember { mutableStateOf("") }
    if (phone.toast.isNotEmpty()) said = phone.toast
    Box(Modifier.fillMaxWidth().statusBarsPadding().padding(24.dp, 62.dp, 24.dp, 0.dp), Alignment.TopCenter) {
        AnimatedVisibility(phone.toast.isNotEmpty(), enter = fadeIn(smooth(0.35)) + slideInVertically(smooth(0.35)) { -it }, exit = fadeOut(smooth(0.35)) + slideOutVertically(smooth(0.35)) { -it }) {
            Text(said, Modifier.floating(RoundedCornerShape(22.dp)).padding(horizontal = 18.dp, vertical = 12.dp).semantics { }, style = T.subheadline.medium, textAlign = TextAlign.Center)
        }
    }
}

/** Puts a text into the clipboard, and says so. `secret`: Android does not show it. */
@Composable fun copier(): (String) -> Unit {
    val context = LocalContext.current
    val phone = LocalPhone.current
    return remember { { copy(context, it); phone.say("Copied") } }
}

fun copy(context: Context, text: String, secret: Boolean = false) {
    val d = ClipData.newPlainText("coding", text)
    if (secret) d.description.extras = PersistableBundle().apply { putBoolean(if (Build.VERSION.SDK_INT >= 33) ClipDescription.EXTRA_IS_SENSITIVE else "android.content.extra.IS_SENSITIVE", true) }
    context.getSystemService(ClipboardManager::class.java).setPrimaryClip(d)
}

/** A line of a list with a check mark at the one chosen. */
@Composable fun Chosen(title: String, sub: String = "", on: Boolean, modifier: Modifier = Modifier) = Row(modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
    Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
        Text(title, style = T.body)
        if (sub.isNotEmpty()) Text(sub, style = T.subheadline, color = C.secondary)
    }
    if (on) Icon(R.drawable.ic_check, 22.dp, label = "Chosen")
}
