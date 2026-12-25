// The web for a model: searching as the computer does it (src/tools/web.ts), reading pages in a browser that nobody sees and that
// forgets everything, and requests to any address.
package io.github.aes_gcm.coding.core

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.pdf.PdfRenderer
import android.graphics.pdf.PdfRendererPreV
import android.net.http.SslError
import android.os.Build
import android.os.ParcelFileDescriptor
import android.os.ext.SdkExtensions
import android.view.View
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.FormBody
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.File
import java.net.URLDecoder
import kotlin.coroutines.resume

enum class SearchService(val title: String, val about: String) {
    duckduckgo("DuckDuckGo", "Free, without a key"), serper("Serper", "Google's results, with a key from serper.dev"), tavily("Tavily", "With a key from tavily.com"),
    brave("Brave", "With a key from brave.com/search/api"), exa("Exa", "With a key from exa.ai"),
}

data class Found(val title: String, val url: String, val text: String)

object Search {
    /** Reads a page as a real browser would (Browser below); set when the app starts. */
    var source: suspend (String) -> String = { "" }

    private suspend fun ask(url: HttpUrl, headers: Map<String, String>, body: Json?): Json {
        val r = Request.Builder().url(url).header("User-Agent", Http.AGENT)
        try { for ((k, v) in headers) r.header(k, v) } catch (_: IllegalArgumentException) { throw Failure("The key of the search service has signs in it that no key has. Tell the user to copy it again in Settings, Tools, Search with.") }
        if (body != null) r.post(body.write().toRequestBody("application/json".toMediaType()))
        return Http.keyed.ask(r.build()) { a ->
            val j = Json.orNull(a.body.string()) ?: Json.Null
            if (a.code == 200) return@ask j
            val said = j["message"].string ?: j["error"]["message"].string ?: j["detail"]["error"].string ?: j["error"].string ?: ""
            throw Failure(when {
                a.code in setOf(401, 403) -> "The search service did not accept the key. Do not try again; tell the user to look at it in Settings, Tools, Search with. $said"
                a.code in setOf(402, 432, 433) || said.contains("credit", ignoreCase = true) -> "The key of the search service has no credit left. Do not try again; tell the user. $said"
                else -> "The search service answered ${a.code}. $said"
            })
        }
    }

    class Answer(val short: String?, val all: List<Found>)

    suspend fun run(q: String, s: SearchService, key: String): Answer {
        if (s != SearchService.duckduckgo && key.isEmpty()) throw Failure("There is no key for ${s.title}. Tell the user to add one in Settings, Tools, Search with, or to choose DuckDuckGo there.")
        fun list(j: Json, url: String, text: String) = j.array.mapNotNull { r -> r[url].string?.let { Found(r["title"].string ?: it, it, (r[text].string ?: "").take(500)) } }
        return when (s) {
            SearchService.duckduckgo -> Answer(null, duckduckgo(q))
            SearchService.serper -> {
                val j = ask("https://google.serper.dev/search".toHttpUrl(), mapOf("X-API-KEY" to key), obj("q" to q, "num" to 10))
                val box = j["answerBox"]
                val graph = j["knowledgeGraph"]
                Answer(box["answer"].string ?: box["snippet"].string ?: graph["description"].string?.let { "${graph["title"].string ?: ""}: $it" }, list(j["organic"], "link", "snippet"))
            }
            SearchService.tavily -> Answer(null, list(ask("https://api.tavily.com/search".toHttpUrl(), mapOf("Authorization" to "Bearer $key"), obj("query" to q, "max_results" to 10, "search_depth" to "basic"))["results"], "url", "content"))
            SearchService.brave -> Answer(null, list(ask("https://api.search.brave.com/res/v1/web/search".toHttpUrl().newBuilder().addQueryParameter("q", q).addQueryParameter("count", "10").build(), mapOf("X-Subscription-Token" to key, "Accept" to "application/json"), null)["web"]["results"], "url", "description").map { it.copy(text = plain(it.text)) })
            SearchService.exa -> Answer(null, list(ask("https://api.exa.ai/search".toHttpUrl(), mapOf("x-api-key" to key), obj("query" to q, "numResults" to 10, "contents" to obj("text" to obj("maxCharacters" to 400))))["results"], "url", "text"))
        }
    }

    private suspend fun duckduckgo(q: String): List<Found> {
        val post = Request.Builder().url("https://html.duckduckgo.com/html/").header("User-Agent", Web.BROWSER).post(FormBody.Builder().add("q", q).add("kl", "wt-wt").build()).build()
        try { Http.open.ask(post) { results(it.body.string()) }.takeIf { it.isNotEmpty() }?.let { return it } } catch (_: java.io.IOException) {}
        // It wants to see a real browser.
        val html = source("https://html.duckduckgo.com/html/".toHttpUrl().newBuilder().addQueryParameter("q", q).addQueryParameter("kl", "wt-wt").build().toString())
        val found = results(html)
        if (found.isEmpty() && (html.contains("anomaly", ignoreCase = true) || html.contains("challenge", ignoreCase = true))) throw Failure("DuckDuckGo wants to see a person instead of a program right now. Try once more later, or tell the user that a key for another service helps: Settings, Tools, Search with.")
        return found
    }

    private val block = Regex("<div[^>]+class=\"[^\"]*\\bresults_links\\b")
    private val link = Regex("<a\\b([^>]*\\bclass=\"result__a\"[^>]*)>([\\s\\S]*?)</a>")
    private val snippet = Regex("class=\"result__snippet\"[^>]*>([\\s\\S]*?)</(?:a|div|td)>")

    /** One block per result; advertisements are left out. */
    fun results(html: String): List<Found> = html.split(block).drop(1).mapNotNull { b ->
        if (Regex("^[^>]*\\bresult--ad\\b").containsMatchIn(b)) return@mapNotNull null
        val a = link.find(b) ?: return@mapNotNull null
        var url = plain(Regex("\\bhref=\"([^\"]+)\"").find(a.groupValues[1])?.groupValues?.get(1) ?: return@mapNotNull null)
        Regex("[?&]uddg=([^&]+)").find(url)?.let { url = try { URLDecoder.decode(it.groupValues[1], "UTF-8") } catch (_: IllegalArgumentException) { url } }
        if (url.startsWith("//")) url = "https:$url"
        if ("duckduckgo.com/y.js" in url) null else Found(plain(a.groupValues[2]), url, snippet.find(b)?.let { plain(it.groupValues[1]) } ?: "")
    }.take(10)

    private val named = mapOf("lt" to "<", "gt" to ">", "quot" to "\"", "apos" to "'", "nbsp" to " ", "mdash" to "—", "ndash" to "–", "hellip" to "…", "middot" to "·", "laquo" to "«", "raquo" to "»", "lsquo" to "‘", "rsquo" to "’", "ldquo" to "“", "rdquo" to "”", "amp" to "&", "copy" to "©", "reg" to "®", "trade" to "™", "deg" to "°", "times" to "×", "euro" to "€")

    fun entities(s: String): String = Regex("&(#x[0-9a-fA-F]+|#\\d+|[a-zA-Z]+);").replace(s) { m ->
        val n = m.groupValues[1]
        val code = if (n.startsWith("#x")) n.drop(2).toIntOrNull(16) else if (n.startsWith("#")) n.drop(1).toIntOrNull() else null
        if (n.startsWith("#")) (if (code != null && code > 0 && Character.isValidCodePoint(code)) String(Character.toChars(code)) else "") else named[n] ?: named[n.lowercase()] ?: m.value
    }

    /** HTML of one line as text. */
    fun plain(s: String): String = entities(s.replace(Regex("<[^>]+>"), "")).trim()
}

object Web {
    /** As on a computer: pages for phones hide half of their text behind buttons. */
    const val BROWSER = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36"

    fun address(s: String): HttpUrl {
        val t = s.trim()
        return (if ("://" in t) t else "https://$t").toHttpUrlOrNull() ?: throw Failure("This is not a web address: $s")
    }

    /** Something that is no page: text and JSON as they are, the words of a PDF. */
    suspend fun file(u: HttpUrl, cache: File): String = Http.open.ask(Request.Builder().url(u).header("User-Agent", BROWSER).build()) { r ->
        if (r.code >= 400) throw Failure("The address answered ${r.code}.")
        val t = r.body.contentType()
        val type = if (t == null) "" else "${t.type}/${t.subtype}"
        if (r.body.contentLength() > 50_000_000) throw Failure("This file is too large: ${r.body.contentLength()} bytes.")
        val d = r.body.bytes()
        if (type == "application/pdf" || d.size > 4 && d.decodeToString(0, 4) == "%PDF") return@ask pdf(d, cache)
        if (!type.startsWith("text/") && listOf("json", "xml", "javascript").none { it in type }) throw Failure("This is not a page but a file: $type, ${d.size} bytes.")
        d.toString(t?.charset() ?: Charsets.UTF_8)
    }

    /** Android reads the words of a PDF by itself since version 15, and on older ones when its parts were updated. */
    private fun pdf(d: ByteArray, cache: File): String {
        val f = File.createTempFile("page", ".pdf", cache)
        try {
            f.writeBytes(d)
            ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY).use { p ->
                val out = StringBuilder()
                val n: Int
                if (Build.VERSION.SDK_INT >= 35) PdfRenderer(p).use { r -> n = r.pageCount; for (i in 0 until n) r.openPage(i).use { x -> x.textContents.forEach { out.append(it.text).append('\n') } } }
                else if (SdkExtensions.getExtensionVersion(Build.VERSION_CODES.S) >= 13) PdfRendererPreV(p).use { r -> n = r.pageCount; for (i in 0 until n) r.openPage(i).use { x -> x.textContents.forEach { out.append(it.text).append('\n') } } }
                else throw Failure("This is a PDF, and this version of Android cannot read the words of one. Tell the user; do not try again.")
                if (out.isBlank()) throw Failure("This PDF has no text in it, only pictures.")
                return "[PDF, $n pages]\n$out"
            }
        } catch (e: java.io.IOException) { throw Failure("This PDF cannot be read. ${e.words}") } catch (_: SecurityException) { throw Failure("This PDF is closed with a password.") } finally { f.delete() }
    }
}

/** A browser that nobody sees. Every use is a new one, which knows nothing of the others and keeps nothing. */
class Browser private constructor(context: Context, private val light: Boolean) {
    private class NoPage : Exception()
    private var loaded = CompletableDeferred<Unit>()
    private val gone = CompletableDeferred<Unit>()

    @SuppressLint("SetJavaScriptEnabled")
    private val view = WebView(context).apply {
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = light
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.setGeolocationEnabled(false)
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        settings.cacheMode = WebSettings.LOAD_NO_CACHE
        settings.mediaPlaybackRequiresUserGesture = true
        settings.javaScriptCanOpenWindowsAutomatically = false
        settings.userAgentString = Web.BROWSER
        settings.loadsImagesAutomatically = false
        settings.blockNetworkImage = true
        // For counting: nothing at all can be reached.
        settings.blockNetworkLoads = !light
        CookieManager.getInstance().setAcceptThirdPartyCookies(this, false)
        measure(View.MeasureSpec.makeMeasureSpec(1280, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(1600, View.MeasureSpec.EXACTLY))
        layout(0, 0, 1280, 1600)
        setDownloadListener { _, _, _, _, _ -> loaded.completeExceptionally(NoPage()) }
        webViewClient = object : WebViewClient() {
            override fun onPageFinished(v: WebView, url: String) { loaded.complete(Unit) }
            override fun onReceivedError(v: WebView, r: WebResourceRequest, e: WebResourceError) { if (r.isForMainFrame) loaded.completeExceptionally(Failure("The page cannot be reached: ${e.description}")) }
            override fun onReceivedSslError(v: WebView, h: SslErrorHandler, e: SslError) { h.cancel(); loaded.completeExceptionally(Failure("There is no safe connection to this page.")) }
            override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest): Boolean = r.url.scheme !in setOf("https", "http")
            override fun shouldInterceptRequest(v: WebView, r: WebResourceRequest): WebResourceResponse? =
                if (r.url.scheme == "http" && !Http.atHome(r.url.host ?: "")) WebResourceResponse("text/plain", "utf-8", 403, "Only https", emptyMap(), "Only https is possible outside of your own network.".byteInputStream()) else null
            override fun onRenderProcessGone(v: WebView, d: RenderProcessGoneDetail): Boolean { gone.complete(Unit); return true }
        }
    }

    private suspend fun js(code: String): Json = suspendCancellableCoroutine { c -> view.evaluateJavascript(code) { r -> if (c.isActive) c.resume(Json.orNull(r ?: "null") ?: Json.Null) } }

    private fun close(broken: Boolean = false) {
        view.stopLoading()
        // A page that never comes to an end holds the process of all pages: it goes with it.
        if (broken) view.webViewRenderProcess?.terminate()
        view.clearCache(true)
        view.destroy()
        WebStorage.getInstance().deleteAllData()
        CookieManager.getInstance().removeAllCookies(null)
    }

    class Page(val title: String, val address: String, val text: String)

    companion object {
        /** Opens a page, waits until its text no longer grows, and asks it something. */
        private suspend fun read(context: Context, u: String, question: String): Json = withContext(Dispatchers.Main) {
            CookieManager.getInstance().setAcceptCookie(false)
            val b = Browser(context, true)
            try {
                b.view.loadUrl(u)
                // Whatever is there by then has to do.
                withTimeoutOrNull(15_000) { b.loaded.await() }
                var had = -1
                for (i in 0 until 10) {
                    val n = b.js("document.body ? document.body.innerText.length : 0").int ?: 0
                    if (n == had && n > 200) break
                    had = n
                    delay(350)
                }
                withTimeoutOrNull(10_000) { b.js(question) } ?: Json.Null
            } finally { b.close() }
        }

        suspend fun source(context: Context, u: String): String = read(context, u, "document.documentElement.outerHTML").string ?: ""

        /** The words of a page, with its headings, lists and links. */
        suspend fun page(context: Context, u: HttpUrl): Page {
            // What it is has to be known before: a browser would only offer to save a file.
            val type = try { Http.open.ask(Request.Builder().url(u).head().header("User-Agent", Web.BROWSER).build()) { if (it.code == 200) it.header("Content-Type") else null } } catch (_: java.io.IOException) { null }
            if (type != null && "html" !in type) return Page("", u.toString(), Web.file(u, context.cacheDir))
            val r = try { read(context, u.toString(), WORDS) } catch (_: NoPage) { return Page("", u.toString(), Web.file(u, context.cacheDir)) }
            val t = r["text"].string ?: ""
            if (t.isEmpty()) throw Failure("The page is empty, or shows nothing without a person in front of it.")
            return Page(r["title"].string ?: "", r["url"].string ?: u.toString(), t)
        }

        private val WORDS = """
            (() => {
              const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'IFRAME', 'SVG', 'CANVAS', 'NAV', 'FOOTER', 'BUTTON', 'TEMPLATE', 'DIALOG', 'SELECT']);
              const block = /^(P|DIV|SECTION|ARTICLE|UL|OL|TABLE|TR|BLOCKQUOTE|HEADER|DL|DT|DD|FIGURE|MAIN|FORM|ASIDE)$/;
              const line = (s) => s.trim().replace(/\s+/g, ' ');
              // Letters as letters: addresses in other scripts are three times as long otherwise.
              const plain = (u) => { try { const d = decodeURI(u); return /[\s()]/.test(d) ? u : d; } catch { return u; } };
              const read = (root) => {
                const out = [];
                const walk = (n) => {
                  if (n.nodeType === 3) return void out.push(n.data.replace(/\s+/g, ' '));
                  if (n.nodeType !== 1 || skip.has(n.tagName.toUpperCase()) || n.getAttribute('aria-hidden') === 'true' || getComputedStyle(n).display === 'none') return;
                  const t = n.tagName;
                  if (/^H[1-6]$/.test(t)) return void out.push('\n\n' + '#'.repeat(+t[1]) + ' ' + line(n.innerText) + '\n\n');
                  if (t === 'BR') return void out.push('\n');
                  if (t === 'PRE') return void out.push('\n```\n' + n.innerText + '\n```\n');
                  if (t === 'IMG') return void (n.alt && out.push('[picture: ' + n.alt + ']'));
                  if (t === 'A' && !n.querySelector('p,div,h1,h2,h3,h4,li')) { const x = line(n.innerText); return void (x && out.push(/^https?:/.test(n.href) && x.length < 200 && n.href.split('#')[0] !== location.href.split('#')[0] ? '[' + x + '](' + plain(n.href) + ')' : x)); }
                  if (t === 'LI') out.push('\n- ');
                  if (t === 'TD' || t === 'TH') out.push(' | ');
                  const b = block.test(t);
                  if (b) out.push('\n');
                  for (const c of n.childNodes) walk(c);
                  if (b) out.push('\n');
                };
                walk(root);
                return out.join('').replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
              };
              const main = document.querySelector('main, article, [role=main]');
              let text = main ? read(main) : '';
              if (text.length < 400 && document.body) text = read(document.body);
              return { title: document.title, url: location.href, text };
            })()
        """.trimIndent()

        /** JavaScript in a page of its own that can reach nothing. */
        suspend fun calculate(context: Context, code: String): String = withContext(Dispatchers.Main) {
            val b = Browser(context, false)
            var stuck = false
            try {
                b.view.loadDataWithBaseURL(null, "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'\">", "text/html", "utf-8", null)
                withTimeoutOrNull(8000) { b.loaded.await() }
                b.view.evaluateJavascript("""
                    (async () => {
                      const code = ${json(code).write()};
                      const out = []; const show = (v) => typeof v === 'string' ? v : v === undefined ? 'undefined' : typeof v === 'function' || typeof v === 'bigint' ? String(v) : JSON.stringify(v, (k, x) => typeof x === 'bigint' ? String(x) : x, 1);
                      console.log = console.info = console.warn = console.error = (...a) => out.push(a.map(show).join(' '));
                      let v;
                      try { try { v = await (0, eval)(code); } catch (e) { if (!(e instanceof SyntaxError)) throw e; const Later = Object.getPrototypeOf(async function () {}).constructor; let f; try { f = new Later('return (' + code + '\n)'); } catch { f = new Later(code); } v = await f(); } } catch (e) { return { error: String(e), out: out.join('\n') }; }
                      if (v !== undefined) out.push(show(v));
                      return { out: out.join('\n') };
                    })().then((r) => { window.__result = r; }, (e) => { window.__result = { error: String(e), out: '' }; }); 0
                """.trimIndent(), null)
                val r = withTimeoutOrNull(15_000) {
                    while (true) {
                        val r = b.js("window.__result || null")
                        if (!r.isNull) return@withTimeoutOrNull r
                        if (b.gone.isCompleted) return@withTimeoutOrNull obj("error" to "It needed too much memory.")
                        delay(40)
                    }
                    @Suppress("UNREACHABLE_CODE") Json.Null
                }
                if (r == null) {
                    stuck = true
                    throw Failure("It did not come to an end within 15 seconds.")
                }
                val out = r["out"].string ?: ""
                r["error"].string?.let { throw Failure(listOf(out, it).filter { x -> x.isNotEmpty() }.joinToString("\n")) }
                out.ifEmpty { "Done, without a result. End with an expression, or use console.log." }
            } finally { b.close(stuck) }
        }
    }
}

private fun host(j: Json) = j["url"].string?.let { (if ("://" in it) it else "https://$it").toHttpUrlOrNull()?.host ?: it }

fun webTools(context: Context, box: ToolBox): List<Tool> = listOf(
    Tool("web_search", Kit.web, "Search the web. Gives titles, addresses and a few words of each result; open_page reads one of them.", schema(mapOf("query" to text("What to search for")), "query"),
        "Searched the web for", "Searching the web for", "searched the web", "searched the web # times", { it["query"].string }) { j ->
        val s = box.settings
        val r = Search.run(need(j, "query"), s.search, s.keys[s.search.name]?.trim() ?: "")
        if (r.all.isEmpty() && r.short == null) ToolResult("Nothing was found.") else ToolResult((r.short?.let { "Answer: $it" } ?: "") + r.all.withIndex().joinToString("") { (i, f) -> "\n\n${i + 1}. ${f.title}\n${f.url}\n${f.text}" })
    },
    Tool("open_page", Kit.web, "Read a web page, a PDF or a text file as text with its links. Long ones come in parts of 30000 characters: ask for the next part with \"from\".", schema(mapOf("url" to text("The address"), "from" to number("Where to go on, 0 for the beginning")), "url"),
        "Read", "Reading", "read a page", "read # pages", { host(it)?.removePrefix("www.") }) { j ->
        val p = Browser.page(context, Web.address(need(j, "url")))
        val from = maxOf(0, j["from"].int ?: 0)
        val part = p.text.drop(from).take(30_000)
        if (part.isEmpty()) throw Failure("The text ends at ${p.text.length}.")
        val more = p.text.length - from - part.length
        ToolResult("${p.title}\n${p.address}\n\n$part" + if (more > 0) "\n\n[$more more characters: go on with \"from\": ${from + part.length}]" else "")
    },
    Tool("http_request", Kit.web, "Send a request to any address, as curl does, and get the status, the headers and the body. For APIs; open_page is better for pages.",
        schema(mapOf("url" to text("The address"), "method" to text("GET if left out"), "headers" to obj("type" to "object", "description" to "Headers by their names", "additionalProperties" to obj("type" to "string")), "body" to text("The body, as text")), "url"),
        "Sent a request to", "Sending a request to", "sent a request", "sent # requests", ::host, { j ->
            val m = (j["method"].string ?: "GET").uppercase()
            if (m in setOf("GET", "HEAD", "OPTIONS")) null else "Send this $m request to ${host(j) ?: "this address"}?"
        }) { j ->
        val m = (j["method"].string ?: "GET").uppercase()
        val text = j["body"].string ?: if (j["body"].isNull) "" else j["body"].write()
        val heads = j["headers"].fields.mapValues { it.value.string ?: it.value.write() }
        val type = heads.entries.find { it.key.equals("content-type", ignoreCase = true) }?.value?.toMediaTypeOrNull()
        val body = if (text.isNotEmpty() && m !in setOf("GET", "HEAD")) text.toByteArray().toRequestBody(type) else if (m in setOf("POST", "PUT", "PATCH", "PROPPATCH", "REPORT")) ByteArray(0).toRequestBody(null) else null
        val r = try { Request.Builder().url(Web.address(need(j, "url"))).header("User-Agent", Http.AGENT).apply { for ((k, v) in heads) header(k, v) }.method(m, body).build() } catch (e: IllegalArgumentException) { throw Failure("This request is not possible: ${e.words}") }
        Http.open.ask(r) { a ->
            val b = a.body.bytes()
            val said = Draft.run { if (b.contains(0)) null else b.decodeToString() } ?: "[${b.size} bytes that are no text]"
            ToolResult("${a.code}\n${a.headers.map { "${it.first}: ${it.second}" }.sorted().take(30).joinToString("\n")}\n\n${said.take(30_000)}" + if (said.length > 30_000) "\n[${said.length - 30_000} more characters]" else "")
        }
    },
)
