// Text that is being written flows instead of jumping: services send it in lumps, some of them whole paragraphs at once.
package io.github.aes_gcm.coding.ui

import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import io.github.aes_gcm.coding.R
import io.github.aes_gcm.coding.core.duration
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What of a text is to be seen by now. */
@Composable fun flowing(text: String, live: Boolean): String {
    // What was there before one looked is simply there.
    var shown by remember { mutableStateOf(if (live) (if (text.length > 400) text.dropLast(300) else "") else text) }
    val still = LocalStill.current
    LaunchedEffect(text) {
        // Something else than before, or more than one wants to wait for.
        if (still || !text.startsWith(shown) || text.length - shown.length > 6000) { shown = text; return@LaunchedEffect }
        while (shown.length < text.length) {
            // Fast when much is waiting, calm at the end: always about a third of a second behind.
            var end = minOf(text.length, shown.length + maxOf(2, (text.length - shown.length) / 24))
            if (end < text.length && text[end - 1].isHighSurrogate()) end++
            shown = text.substring(0, end)
            delay(if (text.length > 30_000) 33 else 16)
        }
    }
    return shown
}

/** A light that goes over words while something is going on. */
@Composable fun Modifier.shimmer(on: Boolean = true): Modifier {
    if (!on || LocalStill.current) return this
    val at by rememberInfiniteTransition(label = "light").animateFloat(-1f, 2f, infiniteRepeatable(tween(1600, easing = LinearEasing), RepeatMode.Restart), label = "light")
    return graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen).drawWithContent {
        drawContent()
        val w = size.width
        drawRect(Brush.horizontalGradient(0f to Color.Black.copy(alpha = 0.45f), 0.5f to Color.Black, 1f to Color.Black.copy(alpha = 0.45f), startX = (at - 0.5f) * w, endX = (at + 0.5f) * w), blendMode = BlendMode.DstIn)
    }
}

@Composable fun Chevron(modifier: Modifier = Modifier, tint: Color = LocalContentColor.current) = Icon(R.drawable.ic_chevron_right, 18.dp, tint, modifier)

/**
 * How a model comes to its answer. While it thinks: that it does, for how long, and what, in a few lines that move on. Afterwards
 * one line; a tap shows all of it.
 */
@Composable fun ThinkingView(text: String, since: Long?, seconds: Double? = null, /** What goes on before there is any text. */ doing: String = "Thinking", whole: (suspend () -> String?)? = null) {
    var open by rememberSaveable { mutableStateOf(false) }
    var full by remember { mutableStateOf<String?>(null) }
    /** How high all of the text is. */
    var high by remember { mutableIntStateOf(0) }
    /** The text is there, also while it folds up. */
    var there by remember { mutableStateOf(false) }
    val live = since != null
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    LaunchedEffect(live || open) { if (live || open) there = true else { delay(450); there = false } }
    val height = with(density) { high.toDp() }
    val want = if (open) height else if (live && text.isNotEmpty()) minOf(height, 92.dp) else 0.dp
    // It folds up and down by its height, and what comes after it moves along.
    val room by animateDpAsState(want, smooth(0.35), label = "fold")
    val seen by animateFloatAsState(if (want > 0.dp) 1f else 0f, tween(150, easing = easeOut), label = "seen")
    Column {
        Row(Modifier.clip(RoundedCornerShape(8.dp)).clickable(enabled = text.isNotEmpty()) {
            if (!open && !live && full == null && whole != null) scope.launch { full = whole() }
            there = true
            open = !open
        }.heightIn(min = 26.dp), Arrangement.spacedBy(4.dp), Alignment.CenterVertically) {
            CompositionLocalProvider(LocalContentColor provides C.secondary, LocalTextStyle provides T.subheadline) {
                if (since != null) {
                    Going(doing, Modifier)
                    Clock(since)
                } else Text(seconds?.takeIf { it >= 1 }?.let { "Thought for ${duration(it)}" } ?: "Thought")
                val turn by animateFloatAsState(if (open) 90f else 0f, smooth(0.35), label = "turn")
                if (text.isNotEmpty()) Chevron(Modifier.rotate(turn))
            }
        }
        if (there || live) {
            val shown = flowing((full ?: text).trim(), live)
            val faded = !open && height > 92.dp
            val line = C.hairline
            Box(Modifier.padding(top = if (want > 0.dp) 8.dp else 0.dp).height(room).alpha(seen).drawWithContent {
                drawContent()
                drawRoundRect(line, size = androidx.compose.ui.geometry.Size(3.dp.toPx(), size.height), cornerRadius = androidx.compose.ui.geometry.CornerRadius(1.5.dp.toPx()))
            }) {
                Box(Modifier.padding(start = 14.dp).fillMaxWidth().fillMaxHeight().clipToBounds().then(if (faded) Modifier.graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen).drawWithContent {
                    drawContent()
                    drawRect(Brush.verticalGradient(0f to Color.Transparent, 0.4f to Color.Black), blendMode = BlendMode.DstIn)
                } else Modifier), if (open) Alignment.TopStart else Alignment.BottomStart) {
                    Text(shown, Modifier.fillMaxWidth().wrapContentHeight(if (open) Alignment.Top else Alignment.Bottom, unbounded = true).onSizeChanged { high = it.height }, C.secondary, style = T.subheadline.copy(lineHeight = androidx.compose.ui.unit.TextUnit(22f, androidx.compose.ui.unit.TextUnitType.Sp)))
                }
            }
        }
    }
}

/** Something is going on, and nothing in the conversation shows it yet. */
@Composable fun Going(what: String, modifier: Modifier = Modifier) = Crossfade(what, modifier.defaultMinSize(minHeight = 26.dp), smooth(0.3), label = "going") { Box(Modifier.heightIn(min = 26.dp), Alignment.CenterStart) { Text(it, Modifier.shimmer(), C.secondary, style = T.subheadline.medium, maxLines = 1) } }
