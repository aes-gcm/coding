// The parts of a text that a model wrote, one under another, as native text.
package io.github.aes_gcm.coding.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.util.fastMap

/** Paragraphs that have not changed are not made again, however long the text under them grows. */
@Composable fun MarkdownView(text: String, modifier: Modifier = Modifier) {
    val parts = remember(text) { Markdown.parts(text) }
    Column(modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp)) { parts.forEachIndexed { i, p -> key(i) { Part(p) } } }
}

@Immutable private class Read(val blocks: List<Block>)
@Composable private fun Part(text: String) = Blocks(remember(text) { Read(Markdown.parse(text)) }.blocks)

@Composable private fun Blocks(all: List<Block>, space: Dp = 12.dp) = Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(space)) { for (b in all) One(b) }

@Composable private fun One(b: Block) {
    when (b) {
        is Block.Text -> RichText(b.text, T.answer)
        is Block.Heading -> RichText(b.text, if (b.level == 1) T.title2 else if (b.level == 2) T.title3.bold else T.headline, Modifier.padding(top = 6.dp))
        is Block.Code -> Code(b.text)
        is Block.Quote -> {
            val line = C.hairline
            Box(Modifier.drawBehind { drawRoundRect(line, size = Size(3.dp.toPx(), size.height), cornerRadius = CornerRadius(1.5.dp.toPx())) }.padding(start = 14.dp)) { CompositionLocalProvider(LocalContentColor provides C.secondary) { Blocks(b.blocks) } }
        }
        is Block.Items -> Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(7.dp)) {
            for (i in b.all) Row(horizontalArrangement = Arrangement.spacedBy(9.dp)) {
                Text(i.number?.let { "$it." } ?: "•", Modifier.widthIn(min = 16.dp).alignByBaseline(), C.secondary, style = (if (i.number == null) T.answer.copy(fontWeight = FontWeight.Black) else T.answer.digits), textAlign = androidx.compose.ui.text.style.TextAlign.End, maxLines = 1)
                Box(Modifier.weight(1f).alignByBaseline()) { Blocks(i.blocks, 7.dp) }
            }
        }
        is Block.Table -> TableView(b.rows)
        Block.Rule -> Box(Modifier.fillMaxWidth().padding(vertical = 4.dp).height(1.dp).background(C.hairline))
    }
}

private const val CODE = "code"

/** Text with code in it: every piece of code stands on a small round plate, whole or in parts when the line breaks. */
@Composable fun RichText(text: Rich, style: TextStyle, modifier: Modifier = Modifier, color: Color = LocalContentColor.current) {
    val phone = LocalPhone.current
    val s = remember(text) { annotated(text) { phone.open(it) } }
    var laid by remember { mutableStateOf<TextLayoutResult?>(null) }
    val plate = C.ink.copy(alpha = 0.1f)
    val codes = remember(s) { s.getStringAnnotations(CODE, 0, s.length) }
    Text(s, if (codes.isEmpty()) modifier else modifier.drawBehind {
        val l = laid ?: return@drawBehind
        for (c in codes) for (line in l.getLineForOffset(c.start.coerceAtMost(l.layoutInput.text.length))..l.getLineForOffset((c.end - 1).coerceIn(0, l.layoutInput.text.length))) {
            val from = maxOf(c.start, l.getLineStart(line))
            val to = minOf(c.end, l.getLineEnd(line, visibleEnd = true))
            if (to <= from) continue
            val (a, z) = l.getBoundingBox(from) to l.getBoundingBox(to - 1)
            val (x1, x2) = minOf(a.left, z.left) to maxOf(a.right, z.right)
            val base = l.getLineBaseline(line)
            val size = l.layoutInput.style.fontSize.toPx()
            drawRoundRect(plate, Offset(x1 - 3.5.dp.toPx(), base - size * 0.98f), Size(x2 - x1 + 7.dp.toPx(), size * 1.3f), CornerRadius(5.5.dp.toPx()))
        }
    }, color, style = style, onTextLayout = { if (codes.isNotEmpty()) laid = it })
}

private fun annotated(r: Rich, open: (String) -> Unit): AnnotatedString = buildAnnotatedString {
    for (x in r) {
        val style = SpanStyle(
            fontWeight = if (x.bold) FontWeight.Bold else null, fontStyle = if (x.italic) FontStyle.Italic else null, fontFamily = if (x.code) FontFamily.Monospace else null, fontSize = if (x.code) 0.92.em else androidx.compose.ui.unit.TextUnit.Unspecified,
            textDecoration = if (x.struck) TextDecoration.LineThrough else null,
        )
        // A thin space on either side, for the plate.
        if (x.code) append('\u2009')
        val link = x.link?.let { pushLink(LinkAnnotation.Clickable("link", TextLinkStyles(SpanStyle(textDecoration = TextDecoration.Underline))) { _ -> open(x.link) }) }
        val n = pushStyle(style)
        val from = length
        append(x.text)
        if (x.code) addStringAnnotation(CODE, "", from, length)
        pop(n)
        link?.let { pop(it) }
        if (x.code) append('\u2009')
    }
}

// ---- tables -------------------------------------------------------------------------------------------

/** How wide columns are: a line longer than `widest` is hard to follow, and the wide ones give way as far as `least`. */
fun fit(wanted: List<Float>, room: Float, widest: Float, least: Float): List<Float> {
    val w = wanted.map { minOf(it, widest) }
    val over = w.sum() - room
    if (room <= 0 || over <= 0) return w
    val give = w.map { maxOf(0f, it - least) }
    val all = give.sum()
    // Too much: it is moved sideways instead.
    return if (all >= over) w.mapIndexed { i, x -> x - over * give[i] / all } else w
}

/** On the page without a frame: a small grey head, fine lines, columns as wide as they need; it scrolls sideways over the edge of the screen. */
@Composable private fun TableView(rows: List<List<Rich>>) {
    val columns = rows.firstOrNull()?.size ?: return
    val line = C.hairline
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val room = constraints.maxWidth
        val density = LocalDensity.current
        // Over the edges of the text to those of the screen.
        val over = 18.dp
        Box(Modifier.layout { m, c ->
            val o = over.roundToPx()
            val p = m.measure(c.copy(minWidth = c.maxWidth + 2 * o, maxWidth = c.maxWidth + 2 * o))
            layout(c.maxWidth, p.height) { p.place(-o, 0) }
        }.horizontalScroll(rememberScrollState()).padding(horizontal = over)) {
            Layout({
                rows.forEachIndexed { r, row ->
                    row.forEachIndexed { c, cell ->
                        Box(Modifier.drawBehind { if (r < rows.size - 1) drawRect(line, Offset(0f, size.height - (if (r == 0) 1.dp else 0.5.dp).toPx()), Size(size.width, (if (r == 0) 1.dp else 0.5.dp).toPx())) }.padding(if (c == 0) 0.dp else 9.dp, 9.dp, if (c == columns - 1) 0.dp else 9.dp, 9.dp)) {
                            RichText(cell, if (r == 0) T.footnote.semi else T.subheadline, color = if (r == 0) C.secondary else LocalContentColor.current)
                        }
                    }
                }
            }) { m, _ ->
                val (widest, least, narrowest) = with(density) { Triple(230.dp.toPx(), 110.dp.toPx(), 60.dp.toPx()) }
                val wanted = (0 until columns).map { c -> (c until m.size step columns).maxOf { m[it].maxIntrinsicWidth(Constraints.Infinity) }.toFloat().coerceAtLeast(narrowest) + 1 }
                val w = fit(wanted, room.toFloat(), widest, least).fastMap { it.toInt() }
                val heights = (0 until m.size step columns).map { r -> (0 until columns).maxOf { c -> m[r + c].minIntrinsicHeight(w[c]) } }
                val p = m.mapIndexed { i, x -> x.measure(Constraints.fixed(w[i % columns], heights[i / columns])) }
                layout(w.sum(), heights.sum()) {
                    var y = 0
                    for (r in heights.indices) {
                        var x = 0
                        for (c in 0 until columns) { p[r * columns + c].place(x, y); x += w[c] }
                        y += heights[r]
                    }
                }
            }
        }
    }
}
