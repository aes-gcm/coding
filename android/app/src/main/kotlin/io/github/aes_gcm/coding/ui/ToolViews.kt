// What a model did in a chat before its last words: the same quiet line as in a coding session, a panel with every step, and each
// one with what it was given and what came of it. And the widgets it makes.
package io.github.aes_gcm.coding.ui

import android.annotation.SuppressLint
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import io.github.aes_gcm.coding.R
import io.github.aes_gcm.coding.core.Chat
import io.github.aes_gcm.coding.core.Phone
import io.github.aes_gcm.coding.core.Step
import io.github.aes_gcm.coding.core.Widget
import io.github.aes_gcm.coding.core.duration
import io.github.aes_gcm.coding.core.readable
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.LocalContext

/** Steps in a row, or words between them. */
class Deeds(val id: String, val steps: List<Step>, val words: String?) {
    companion object {
        fun all(s: List<Step>): List<Deeds> {
            val out = ArrayList<Deeds>()
            var row: ArrayList<Step>? = null
            for (x in s) if (x.text.isNotEmpty()) { row = null; out += Deeds(x.id, emptyList(), x.text) } else row?.add(x) ?: run { row = arrayListOf(x).also { out += Deeds(x.id, it, null) } }
            return out
        }
    }
}

private fun thought(s: Step) = s.seconds?.takeIf { it >= 1 }?.let { "Thought for ${duration(it)}" } ?: "Thought"

@Composable fun DeedsView(d: Deeds, chat: Chat) {
    val phone = LocalPhone.current
    val tools = phone.chats.tools
    var open by remember { mutableStateOf(false) }
    val going = d.steps.filter { it.going }
    val done = d.steps.filter { !it.going }.mapNotNull { it.call }
    val failed = done.count { it.failed }
    Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp)) {
        AnimatedVisibility(done.isNotEmpty(), enter = fadeIn(smooth()) + expandVertically(smooth()), exit = fadeOut(smooth())) {
            QuietLine({ open = true }) {
                Text(tools.summary(done), Modifier.weight(1f, false), style = T.callout, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (failed > 0) Text(if (done.size == 1) "failed" else "$failed failed", color = C.bad, style = T.footnote)
                Chevron()
            }
        }
        for (s in going) key(s.id) { s.call?.let { c ->
            QuietLine({ open = true }) {
                Text(tools.line(c, true), Modifier.weight(1f, false).shimmer(), style = T.callout, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Clock(s.date, T.footnote)
                Chevron()
            }
        } }
        for (s in d.steps) s.picture?.let { key(it) { Drawn(phone, chat, it) } }
        for (s in d.steps) s.widget?.let { key(s.id) { WidgetView(it) } }
    }
    if (open) DeedsSheet(phone, d.steps) { open = false }
}

/** A picture that was made: whole when it is tapped, and to be kept elsewhere. */
@Composable private fun Drawn(phone: Phone, chat: Chat, name: String) {
    val context = LocalContext.current
    val b = picture(remember(name) { phone.chats.photo(name, chat) })
    if (b == null) Box(Modifier.fillMaxWidth().height(380.dp).background(C.card, RoundedCornerShape(24.dp))) else Held(listOf(
        MenuItem("Save to the photos", R.drawable.ic_download) { phone.savePicture(context, b.asAndroidBitmap()) }, MenuItem("Copy", R.drawable.ic_content_copy) { phone.copyPicture(context, b.asAndroidBitmap()) }, MenuItem("Share", R.drawable.ic_share) { phone.share(context, b.asAndroidBitmap()) },
    ), RoundedCornerShape(24.dp)) { Pictures(listOf(b), large = true) }
}

@Composable private fun DeedsSheet(phone: Phone, steps: List<Step>, onClose: () -> Unit) = Sheet(onClose) { hand ->
    val tools = phone.chats.tools
    val name = { s: Step -> s.call?.let { tools.line(it, s.going) } ?: thought(s) }
    Pages(steps, { it.id }, "${steps.size} steps", name, hand, { s, last, open ->
        Joined(s.call?.let(tools::icon) ?: R.drawable.ic_psychology, s.going, last, open) {
            Text(name(s), Modifier.weight(1f), if (s.call == null) C.secondary else C.ink, style = T.callout, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (s.call?.failed == true) Text("failed", color = C.bad, style = T.footnote)
        }
    }) { s ->
        val c = s.call
        if (c == null) SelectionContainer { Text(s.thought.trim(), style = T.answer) } else {
            readable(c.json).takeIf { it.isNotEmpty() }?.let { Part("What it asked for", it) }
            if (s.going) Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) { Spinner(); Text("Still at it", color = C.secondary) } else if (c.output.isNotEmpty()) Part(if (c.failed) "What went wrong" else "What came back", c.output)
        }
    }
}

// ---- widgets ----------------------------------------------------------------------------------------------------

@Composable private fun WidgetView(w: Widget) {
    var high by rememberSaveable { mutableIntStateOf(160) }
    var whole by remember { mutableStateOf(false) }
    val height by animateDpAsState(high.coerceIn(60, 560).dp, smooth(0.25), label = "height")
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(22.dp)).background(C.card)) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp).height(42.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(w.title, Modifier.weight(1f), style = T.subheadline.semi, maxLines = 1, overflow = TextOverflow.Ellipsis)
            PlainIcon(R.drawable.ic_open_in_full, "Whole screen", size = 18.dp, touch = 42.dp) { whole = true }
        }
        WidgetPage(w.html, Modifier.fillMaxWidth().height(height), high > 560) { high = it }
    }
    if (whole) Dialog({ whole = false }, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Column(Modifier.fillMaxSize().background(C.paper)) {
            TopBar(w.title, left = { RoundButton(R.drawable.ic_close, "Close") { whole = false } })
            WidgetPage(w.html, Modifier.fillMaxSize().navigationBarsPadding(), true) {}
        }
    }
}

/** What a page may say to the app: how high it is. */
private class Ear(private val tell: (Int) -> Unit) {
    private val main = Handler(Looper.getMainLooper())
    @JavascriptInterface fun height(h: Double) { if (h in 1.0..100_000.0) main.post { tell(h.toInt()) } }
}

/** The page of a widget. It knows nothing of the app, keeps nothing, and loads nothing but well-known libraries. */
@SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
@Composable private fun WidgetPage(html: String, modifier: Modifier, scrolls: Boolean, tell: (Int) -> Unit) {
    val phone = LocalPhone.current
    val dark = C.now.dark
    var again by remember { mutableIntStateOf(0) }
    key(dark, again) {
        AndroidView({ context ->
            WebView(context).apply {
                setBackgroundColor(0)
                settings.javaScriptEnabled = true
                settings.allowFileAccess = false
                settings.allowContentAccess = false
                settings.setGeolocationEnabled(false)
                settings.textZoom = (100 * resources.configuration.fontScale).toInt()
                isVerticalScrollBarEnabled = false
                overScrollMode = WebView.OVER_SCROLL_NEVER
                addJavascriptInterface(Ear(tell), "coding")
                webViewClient = object : WebViewClient() {
                    // It stays where it is: a link opens in the browser, and only when it was tapped.
                    override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest): Boolean { if (r.hasGesture() && r.isForMainFrame) phone.open(r.url.toString()); return true }
                    override fun onRenderProcessGone(v: WebView, d: RenderProcessGoneDetail): Boolean { again++; return true }
                }
                loadDataWithBaseURL(null, page(html, dark), "text/html", "utf-8", null)
            }
        }, modifier, onRelease = { it.destroy() }) { v ->
            // Drawn over by a finger it goes on with the conversation, unless there is something to scroll in it.
            v.setOnTouchListener { _, _ -> v.parent.requestDisallowInterceptTouchEvent(scrolls); false }
        }
    }
}

private fun page(body: String, dark: Boolean) = """
    <!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com; style-src 'unsafe-inline' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com; font-src data: https://cdn.jsdelivr.net https://cdnjs.cloudflare.com; img-src data: blob:; media-src data: blob:; worker-src blob:">
    <style>
    :root { color-scheme: ${if (dark) "dark" else "light"}; --ink: ${if (dark) "#fff" else "#000"}; --paper: ${if (dark) "#000" else "#fff"}; --card: ${if (dark) "#161616" else "#f4f4f4"}; --accent: ${if (dark) "#fff" else "#000"}; }
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    html, body { margin: 0; background: transparent; color: var(--ink); font: 16px/1.4 system-ui, sans-serif; }
    body { padding: 2px 16px 16px; overflow-x: hidden; }
    button, input, select, textarea { font: inherit; color: inherit; }
    button { border: 0; border-radius: 12px; padding: 10px 16px; background: color-mix(in srgb, var(--ink) 12%, transparent); }
    input:not([type=range]):not([type=checkbox]):not([type=radio]):not([type=color]), select, textarea { border: 0; border-radius: 12px; padding: 10px 12px; background: color-mix(in srgb, var(--ink) 8%, transparent); max-width: 100%; }
    </style></head><body>$body
    <script>(() => { const say = () => coding.height(Math.ceil(document.body.getBoundingClientRect().height)); new ResizeObserver(say).observe(document.body); addEventListener('load', say); say(); })()</script></body></html>
""".trimIndent()
