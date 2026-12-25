// MCP servers: programs elsewhere that offer tools of their own. Only those that are reached by an address (Streamable HTTP):
// a phone cannot start programs.
package io.github.aes_gcm.coding.core

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.UUID

data class Server(
    val id: String = UUID.randomUUID().toString(), val name: String = "", val address: String = "",
    /** Sent with every request, such as Authorization. */
    val headers: Map<String, String> = emptyMap(),
    val on: Boolean = true, val tools: List<Offered> = emptyList(),
) {
    data class Offered(val name: String, val about: String, val input: Json, val destroys: Boolean)

    fun json(): Json = obj("id" to id, "name" to name, "address" to address, "headers" to headers, "on" to on, "tools" to tools.map { obj("name" to it.name, "about" to it.about, "input" to it.input, "destroys" to it.destroys) })

    /** The name a model hears: services allow 64 plain characters. */
    fun offered(tool: String): String = plainLetters("${name}_$tool").map { if (it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it == '_' || it == '-') it else '_' }.joinToString("").take(64)

    // ---- talking to it -------------------------------------------------------------------------------------

    private class Line { var session: String? = null; var version = "2025-06-18" }

    private suspend fun ask(method: String, params: Json, line: Line, answer: Boolean = true): Json {
        val u = address.trim().toHttpUrlOrNull() ?: throw Failure("This is not an address: $address")
        val m = some("jsonrpc" to "2.0", "method" to method, "params" to params, "id" to if (answer) 1 else null)
        val r = Request.Builder().url(u).post(m.write().toByteArray().toRequestBody("application/json".toMediaType())).header("User-Agent", Http.AGENT).header("Accept", "application/json, text/event-stream")
        if (method != "initialize") r.header("MCP-Protocol-Version", line.version)
        line.session?.let { r.header("Mcp-Session-Id", it) }
        try { for ((k, v) in headers) r.header(k, v) } catch (_: IllegalArgumentException) { throw Failure("A header of $name has signs in it that are not possible there.") }
        return Http.keyed.ask(r.build()) { a ->
            a.header("Mcp-Session-Id")?.let { line.session = it }
            if (a.code !in 200..299) throw Failure(when (a.code) {
                401, 403 -> "$name wants to know who you are (${a.code}). Add its key as a header, usually Authorization: Bearer …"
                404, 405 -> "$name does not speak this kind of MCP at this address (${a.code}). It has to be the address for Streamable HTTP, often with /mcp at its end."
                else -> "$name answered ${a.code}."
            })
            if (!answer) return@ask Json.Null
            fun result(s: String): Json? {
                val j = Json.orNull(s) ?: return null
                for (x in j.array.ifEmpty { listOf(j) }) if (x["id"].int == 1) {
                    x["error"]["message"].string?.let { throw Failure("$name: $it") }
                    return x["result"]
                }
                return null
            }
            // One JSON, or a stream of events of which one is the answer.
            if (a.body.contentType()?.subtype == "event-stream") {
                val text = StringBuilder()
                val lines = a.body.source()
                while (true) {
                    val l = lines.readUtf8Line()
                    if (l.isNullOrEmpty()) {
                        result(text.toString())?.let { return@ask it }
                        text.clear()
                        if (l == null) break
                    } else if (l.startsWith("data:")) text.append(l, 5, l.length)
                }
            } else result(a.body.string())?.let { return@ask it }
            throw Failure("$name gave no answer.")
        }
    }

    private suspend fun greet(): Line {
        val l = Line()
        ask("initialize", obj("protocolVersion" to l.version, "capabilities" to obj(), "clientInfo" to obj("name" to "coding", "version" to "1")), l)["protocolVersion"].string?.let { l.version = it }
        ask("notifications/initialized", obj(), l, answer = false)
        return l
    }

    /** What it offers. */
    suspend fun look(): List<Offered> {
        val l = greet()
        val all = ArrayList<Offered>()
        var next: Json = Json.Null
        do {
            val r = ask("tools/list", if (next.isNull) obj() else obj("cursor" to next), l)
            r["tools"].array.mapNotNullTo(all) { t ->
                t["name"].string?.let { Offered(it, t["description"].string ?: t["title"].string ?: "", if (t["inputSchema"].isNull) schema(emptyMap()) else t["inputSchema"], t["annotations"]["destructiveHint"].bool && !t["annotations"]["readOnlyHint"].bool) }
            }
            next = r["nextCursor"]
        } while (!next.isNull && all.size < 200)
        return all.ifEmpty { throw Failure("$name offers no tools.") }
    }

    suspend fun call(tool: String, input: Json): ToolResult {
        val r = ask("tools/call", obj("name" to tool, "arguments" to input), greet())
        val parts = r["content"].array.map { c ->
            when (val t = c["type"].string) {
                "text" -> c["text"].string ?: ""
                "resource" -> c["resource"]["text"].string ?: "[${c["resource"]["uri"].string ?: "a file"}]"
                "resource_link" -> "[${c["name"].string ?: ""}](${c["uri"].string ?: ""})"
                else -> "[${t ?: "something"} that cannot be shown here]"
            }
        }
        val text = if (parts.isEmpty() && !r["structuredContent"].isNull) r["structuredContent"].write() else parts.joinToString("\n")
        return ToolResult(text.ifEmpty { "Done." }, r["isError"].bool)
    }

    companion object {
        fun read(j: Json): Server? = Server(
            j["id"].string ?: return null, j["name"].string ?: return null, j["address"].string ?: "", j["headers"].fields.mapNotNull { (k, v) -> v.string?.let { k to it } }.toMap(), j["on"].isNull || j["on"].bool,
            j["tools"].array.mapNotNull { t -> t["name"].string?.let { Offered(it, t["about"].string ?: "", t["input"], t["destroys"].bool) } },
        )

        /** What other programs keep in their settings: {"mcpServers": {"name": {"url": "…", "headers": {…}}}}, or a part of it. */
        fun configuration(text: String): List<Server> {
            val j = Json.orNull(text) ?: throw Failure("This is not a configuration. It has to be JSON with \"mcpServers\".")
            val all = j["mcpServers"].fields.ifEmpty { j["servers"].fields }.ifEmpty { if (j["url"].isNull) j.fields else mapOf("" to j) }
            val found = all.toSortedMap().mapNotNull { (name, s) ->
                val url = s["url"].string ?: s["serverUrl"].string ?: return@mapNotNull null
                Server(name = name.ifEmpty { hostOf(url) ?: return@mapNotNull null }, address = url, headers = s["headers"].fields.mapNotNull { (k, v) -> v.string?.let { k to it } }.toMap())
            }
            return found.ifEmpty { throw Failure(if (all.values.any { !it["command"].isNull }) "These servers are programs that run on a computer. Here only servers with an address (\"url\") work." else "There is no server with an address (\"url\") in it.") }
        }
    }
}
