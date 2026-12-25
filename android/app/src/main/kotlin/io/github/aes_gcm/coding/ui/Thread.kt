// A conversation on the screen: it stays at the end while new text comes, unless the reader has scrolled up.
package io.github.aes_gcm.coding.ui

import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.aes_gcm.coding.R
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlin.math.exp

/** Moves a conversation as a hand would: it glides after the end while text is written. */
@Stable class Keeper(val list: LazyListState) {
    /** The reader is at the end, and wants to stay there. */
    var atEnd by mutableStateOf(true)
    /** Just opened: its end is where one is, not where one goes. */
    private val born = System.nanoTime()
    val young: Boolean get() = System.nanoTime() - born < 400_000_000

    /** How far below the screen the end is. */
    fun gap(): Float {
        val i = list.layoutInfo
        val last = i.visibleItemsInfo.lastOrNull() ?: return 0f
        return if (last.index < i.totalItemsCount - 1) Float.MAX_VALUE else last.offset + last.size + i.afterContentPadding - i.viewportEndOffset.toFloat()
    }

    suspend fun glide(still: Boolean) {
        var last = 0L
        while (atEnd && !list.isScrollInProgress) {
            val now = withFrameNanos { it }
            val gap = gap()
            if (gap < 0.5f) return
            val high = list.layoutInfo.viewportSize.height
            if (gap == Float.MAX_VALUE) { list.scrollToItem(list.layoutInfo.totalItemsCount - 1, if (still || young) Int.MAX_VALUE / 2 else -(high * 0.6f).toInt()); continue }
            if (still || young) { list.dispatchRawDelta(gap); continue }
            // From far away only the last part of the way is worth seeing.
            if (gap > high) { list.dispatchRawDelta(gap - high * 0.6f); continue }
            // The same way in the same time, however many pictures a second there are.
            val t = if (last == 0L) 0.016 else minOf(0.05, (now - last) / 1e9)
            last = now
            list.dispatchRawDelta(maxOf(1f, gap * (1 - exp(-t * 11)).toFloat()).coerceAtMost(gap))
        }
    }
}

/** `sends`: changes when the reader has written something, and wants to see it. `count`: how many entries there are. */
@Composable fun Thread(sends: Int, hasOlder: Boolean = false, older: suspend () -> Unit = {}, dock: @Composable ColumnScope.() -> Unit, content: LazyListScope.() -> Unit) {
    val list = rememberLazyListState(Int.MAX_VALUE / 2)
    val k = remember(list) { Keeper(list) }
    val still = LocalStill.current
    val density = LocalDensity.current
    val focus = LocalFocusManager.current
    val scope = rememberCoroutineScope()
    val dragged by list.interactionSource.collectIsDraggedAsState()
    var under by remember { mutableIntStateOf(0) }
    val near = with(density) { 40.dp.toPx() }
    val far by remember { derivedStateOf { k.gap() > with(density) { 500.dp.toPx() } } }

    // Only the reader goes up.
    LaunchedEffect(k) { snapshotFlow { dragged to (k.gap() < near) }.collect { (d, n) -> if (d) k.atEnd = false else if (n) k.atEnd = true } }
    LaunchedEffect(k) { while (true) { snapshotFlow { k.atEnd && !list.isScrollInProgress && k.gap() > 0.5f }.first { it }; k.glide(still) } }
    LaunchedEffect(sends) { if (sends > 0) k.atEnd = true }
    // The keyboard, a longer message, a question: the end moves with them, and not after them.
    LaunchedEffect(k) {
        var had = under
        snapshotFlow { under }.collect { now -> if (k.atEnd && !list.isScrollInProgress && k.gap() < list.layoutInfo.viewportSize.height && now > had) list.dispatchRawDelta((now - had).toFloat()); had = now }
    }
    val more by rememberUpdatedState(older)
    val there by rememberUpdatedState(hasOlder)
    LaunchedEffect(k) { while (true) { snapshotFlow { there && !k.young && list.firstVisibleItemIndex < 6 && list.layoutInfo.totalItemsCount > 0 }.first { it }; more(); withFrameNanos {}; withFrameNanos {} } }

    Box(Modifier.fillMaxSize()) {
        Box(Modifier.fillMaxSize().pointerInput(Unit) {
            // A tap anywhere puts the keyboard away, also on something that does something else as well.
            awaitEachGesture {
                val down = awaitFirstDown(false, PointerEventPass.Initial)
                do {
                    val c = awaitPointerEvent(PointerEventPass.Final).changes.firstOrNull { it.id == down.id } ?: return@awaitEachGesture
                    if ((c.position - down.position).getDistance() > viewConfiguration.touchSlop || c.uptimeMillis - down.uptimeMillis > viewConfiguration.longPressTimeoutMillis) return@awaitEachGesture
                } while (c.pressed)
                focus.clearFocus()
            }
        }) {
            LazyColumn(Modifier.fillMaxSize(), list, PaddingValues(top = 12.dp, bottom = with(density) { under.toDp() } + 16.dp), verticalArrangement = Arrangement.spacedBy(18.dp), horizontalAlignment = Alignment.CenterHorizontally, content = content)
        }
        Box(Modifier.fillMaxSize(), Alignment.BottomCenter) {
            Column(Modifier.fillMaxWidth().onSizeChanged { under = it.height }.fadeBehind(44.dp).navigationBarsPadding().imePadding(), horizontalAlignment = Alignment.CenterHorizontally) {
                Box(Modifier.widthIn(max = 760.dp).fillMaxWidth()) {
                    Column(Modifier.fillMaxWidth().pointerInput(Unit) { awaitEachGesture { awaitFirstDown(false).consume() } }, content = dock)
                    androidx.compose.animation.AnimatedVisibility(far && !k.atEnd, Modifier.align(Alignment.TopEnd).padding(end = 14.dp).offsetUp(), fadeIn(smooth()) + scaleIn(smooth(), 0.7f), fadeOut(smooth()) + scaleOut(smooth(), 0.7f)) { RoundButton(R.drawable.ic_arrow_downward, "To the end") { scope.launch { k.atEnd = true } } }
                }
            }
        }
    }
}

/** Above its place instead of in it. */
private fun Modifier.offsetUp() = layout { m, c -> val p = m.measure(c); layout(p.width, 0) { p.place(0, -p.height - 8.dp.roundToPx()) } }

/** One thing in a conversation: not wider than one can read, and it fades in when it is new. */
fun LazyListScope.entry(key: Any, content: @Composable () -> Unit) = item(key) { Box(Modifier.animateItem(tween(250, 150, easeOut), null, tween(120)).widthIn(max = 760.dp).fillMaxWidth().padding(horizontal = 18.dp)) { content() } }

/** What the user wrote. */
@Composable fun Bubble(text: String, images: List<ImageBitmap> = emptyList(), menu: List<MenuItem> = emptyList()) = Column(Modifier.fillMaxWidth().padding(start = 44.dp), Arrangement.spacedBy(6.dp), Alignment.End) {
    if (images.isNotEmpty()) Pictures(images, trailing = true)
    if (text.isNotEmpty()) Held(menu) { Text(text, Modifier.background(C.ink.copy(alpha = 0.09f), RoundedCornerShape(22.dp)).padding(horizontal = 16.dp, vertical = 11.dp), style = T.body.copy(lineHeight = T.answer.lineHeight * 0.96f)) }
}

/** A finger that rests on it opens a menu. */
@Composable fun Held(menu: List<MenuItem>, content: @Composable () -> Unit) {
    var open by remember { mutableStateOf(false) }
    val hand = LocalHapticFeedback.current
    Box {
        Box(if (menu.isEmpty()) Modifier else Modifier.combinedClickable(null, null, onLongClickLabel = "More", onLongClick = { hand.performHapticFeedback(HapticFeedbackType.LongPress); open = true }) {}) { content() }
        if (menu.isNotEmpty()) Menu(open, { open = false }, menu)
    }
}

/** What can be done with every text: copy it, or parts of it. */
@Composable fun Copying(text: String, more: List<MenuItem> = emptyList(), content: @Composable (List<MenuItem>) -> Unit) {
    var selecting by remember { mutableStateOf(false) }
    val copy = copier()
    content(if (text.isEmpty()) more else listOf(MenuItem("Copy", R.drawable.ic_content_copy) { copy(text) }, MenuItem("Select text", R.drawable.ic_select_all) { selecting = true }) + more)
    if (selecting) Sheet({ selecting = false }) { hand ->
        SheetHead("Select text", close = { hand.close() })
        SelectionContainer(Modifier.verticalScroll(rememberScrollState()).navigationBarsPadding().padding(20.dp, 8.dp, 20.dp, 40.dp)) { Text(text, style = T.answer) }
    }
}

/**
 * Written while the model was still at work. What a tap does is written on the button, and under the messages what happens
 * without one. It stands above the message field and not in the conversation: there it would move, and a finger would miss it.
 */
@Composable fun Queued(messages: List<Pair<String, List<ImageBitmap>>>, note: String, now: () -> Unit, back: () -> Unit) = Column(Modifier.fillMaxWidth().padding(60.dp, 8.dp, 18.dp, 2.dp), Arrangement.spacedBy(8.dp), Alignment.End) {
    Row(Modifier.floating(CircleShape).clickable(onClick = now).heightIn(min = 38.dp).padding(horizontal = 14.dp), Arrangement.spacedBy(6.dp), Alignment.CenterVertically) {
        Icon(R.drawable.ic_arrow_upward, 16.dp)
        Text("Interrupt and send now", style = T.footnote.semi)
    }
    // Not more than fits above a keyboard.
    if (messages.size > 2) Text("${messages.size - 2} more", Modifier.padding(end = 6.dp), C.secondary, style = T.caption)
    for ((text, images) in messages.takeLast(2)) Held(listOf(MenuItem("Interrupt and send now", R.drawable.ic_arrow_upward, action = now), MenuItem("Take it back", R.drawable.ic_undo, action = back))) {
        Row(Modifier.background(C.card, RoundedCornerShape(21.dp)).padding(horizontal = 16.dp, vertical = 10.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
            images.firstOrNull()?.let { Image(it, null, Modifier.size(28.dp).clip(RoundedCornerShape(7.dp)), contentScale = ContentScale.Crop) }
            Text(text.ifEmpty { if (images.size == 1) "A photo" else "${images.size} photos" }, color = C.secondary, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
    }
    Text(note, Modifier.padding(end = 6.dp), C.secondary, style = T.caption)
}
