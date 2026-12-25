// The way out of the phone, for everything but the sockets to one's computers. Nothing is kept: no cookies, no cache.
package io.github.aes_gcm.coding.core

import io.github.aes_gcm.coding.BuildConfig
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.IOException
import java.net.URI
import java.time.Duration

object Http {
    const val AGENT = "coding-android/" + BuildConfig.VERSION_NAME

    /** Plain http only within the own network, for a model that runs there. */
    private val plainOnlyAtHome = Interceptor { chain ->
        val u = chain.request().url
        if (!u.isHttps && !atHome(u.host)) throw Failure("Only https is possible outside of your own network.").let { IOException(it.text, it) }
        chain.proceed(chain.request())
    }

    fun atHome(host: String): Boolean {
        val h = host.removePrefix("[").removeSuffix("]").lowercase()
        if (h == "localhost" || h.endsWith(".local") || h.endsWith(".lan") || h.endsWith(".internal") || h.endsWith(".home.arpa")) return true
        if (':' in h) return h == "::1" || h.startsWith("fe80:") || Regex("f[cd][0-9a-f]{2}:.*").matches(h)
        val n = h.split('.').map { it.toIntOrNull() }
        // A name without a dot is one of the own network.
        if (n.size == 1) return n[0] == null
        if (n.size != 4 || n.any { it == null || it !in 0..255 }) return false
        val (a, b) = n.map { it!! }
        return a == 10 || a == 127 || a == 172 && b in 16..31 || a == 192 && b == 168 || a == 169 && b == 254 || a == 100 && b in 64..127
    }

    /** Services with a key: an answer that sends us elsewhere is not followed, as the key would go there too. */
    val keyed: OkHttpClient = OkHttpClient.Builder().addInterceptor(plainOnlyAtHome).addInterceptor { chain ->
        val first = chain.request()
        var r = chain.proceed(first)
        var hops = 0
        while (first.method == "GET" && r.code in 301..308 && hops++ < 5) {
            val next = r.header("Location")?.let(r.request.url::resolve) ?: break
            if (next.host != first.url.host || next.scheme != first.url.scheme) break
            r.close()
            r = chain.proceed(first.newBuilder().url(next).build())
        }
        r
    }.followRedirects(false).followSslRedirects(false)
        .connectTimeout(Duration.ofSeconds(20)).readTimeout(Duration.ofSeconds(300)).writeTimeout(Duration.ofSeconds(120)).build()

    /** Pages and open services. */
    val open: OkHttpClient = keyed.newBuilder().apply { interceptors().clear() }.addNetworkInterceptor(plainOnlyAtHome)
        .followRedirects(true).followSslRedirects(true).readTimeout(Duration.ofSeconds(40)).callTimeout(Duration.ofSeconds(120)).build()

    val sockets: OkHttpClient = keyed.newBuilder().readTimeout(Duration.ZERO).build()
}

/** Runs something that waits by itself; `stop` is called at once, from another thread, when nobody wants it any more. */
suspend fun <T> whileWanted(stop: () -> Unit, f: suspend () -> T): T = coroutineScope {
    var done = false
    val ear = launch(start = CoroutineStart.UNDISPATCHED) { try { awaitCancellation() } finally { if (!done) stop() } }
    try { f() } finally {
        done = isActive
        ear.cancel()
    }
}

/** Asks away from the screen. The answer is read inside of `use`, and closed; ends at once when it is not wanted any more. */
suspend fun <T> OkHttpClient.ask(r: Request, use: suspend (Response) -> T): T = withContext(Dispatchers.IO) {
    val call: Call = newCall(r)
    try { whileWanted(call::cancel) { call.execute().use { use(it) } } } catch (e: IOException) {
        currentCoroutineContext().ensureActive()
        throw (e.cause as? Failure) ?: e
    }
}

/** What went wrong on the way, in words that help. */
fun said(e: Throwable): String = when (e) {
    is java.net.UnknownHostException -> if (Net.there()) "The service cannot be reached. Check its address in Settings." else "There is no internet connection."
    is java.net.ConnectException, is java.net.NoRouteToHostException -> "The service cannot be reached. Check its address in Settings."
    is java.net.SocketTimeoutException, is java.io.InterruptedIOException -> "The service did not answer."
    is javax.net.ssl.SSLException -> "There is no safe connection to the service. ${e.words}"
    is IOException -> if (e.message in setOf("unexpected end of stream", "Connection reset", "Software caused connection abort", "Socket closed", "stream was reset: CANCEL")) "The connection was lost." else e.words
    else -> e.words
}

/** Whether there is a network at all; set when the app starts. */
object Net { @Volatile var there: () -> Boolean = { true } }

fun hostOf(address: String): String? = try { URI(address.trim()).host } catch (_: Exception) { null }
