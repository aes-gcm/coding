// JSON as a value. What the computer sends may grow new fields and kinds; whatever is not known here is left out instead of
// failing. By hand: JavaScript may cut a text between the two halves of an emoji, and most readers refuse such a half.
package io.github.aes_gcm.coding.core

class Failure(text: String) : Exception(text) {
    val text: String get() = message!!
}

/** What people read when something went wrong. */
val Throwable.words: String get() = message?.takeIf { it.isNotBlank() } ?: "Something went wrong (${javaClass.simpleName})."

sealed interface Json {
    data object Null : Json
    data class Bool(val value: Boolean) : Json
    data class Num(val value: Double) : Json
    data class Str(val value: String) : Json
    data class Arr(val value: List<Json>) : Json
    data class Obj(val value: Map<String, Json>) : Json

    operator fun get(key: String): Json = (this as? Obj)?.value?.get(key) ?: Null

    val string: String? get() = (this as? Str)?.value
    val number: Double? get() = (this as? Num)?.value
    val int: Int? get() = number?.takeIf { it > -2.1e9 && it < 2.1e9 }?.let { Math.round(it).toInt() }
    val long: Long? get() = number?.takeIf { Math.abs(it) < 9e15 }?.let { Math.round(it) }
    val bool: Boolean get() = (this as? Bool)?.value ?: false
    val array: List<Json> get() = (this as? Arr)?.value ?: emptyList()
    val fields: Map<String, Json> get() = (this as? Obj)?.value ?: emptyMap()
    val strings: List<String> get() = array.mapNotNull { it.string }
    val isNull: Boolean get() = this === Null

    fun write(): String = StringBuilder().also { put(it, this) }.toString()

    companion object {
        fun parse(s: String): Json = Reader(s).whole()
        fun orNull(s: String): Json? = try { parse(s) } catch (_: Failure) { null }

        private fun put(o: StringBuilder, j: Json) {
            when (j) {
                Null -> o.append("null")
                is Bool -> o.append(j.value)
                is Num -> if (j.value == Math.rint(j.value) && Math.abs(j.value) < 9e15) o.append(j.value.toLong()) else if (j.value.isNaN() || j.value.isInfinite()) o.append("null") else o.append(j.value)
                is Str -> quote(o, j.value)
                is Arr -> {
                    o.append('[')
                    j.value.forEachIndexed { i, x -> if (i > 0) o.append(','); put(o, x) }
                    o.append(']')
                }
                is Obj -> {
                    o.append('{')
                    var first = true
                    for ((k, v) in j.value) {
                        if (!first) o.append(',')
                        first = false
                        quote(o, k)
                        o.append(':')
                        put(o, v)
                    }
                    o.append('}')
                }
            }
        }

        private fun quote(o: StringBuilder, s: String) {
            o.append('"')
            for ((i, c) in s.withIndex()) when {
                c == '"' -> o.append("\\\"")
                c == '\\' -> o.append("\\\\")
                c == '\n' -> o.append("\\n")
                c == '\r' -> o.append("\\r")
                c == '\t' -> o.append("\\t")
                c < ' ' || c == '\u2028' || c == '\u2029' -> o.append("\\u%04x".format(c.code))
                // Half of an emoji would become a question mark on its way as UTF-8.
                c.isHighSurrogate() && s.getOrNull(i + 1)?.isLowSurrogate() != true || c.isLowSurrogate() && s.getOrNull(i - 1)?.isHighSurrogate() != true -> o.append("\\ufffd")
                else -> o.append(c)
            }
            o.append('"')
        }
    }

    private class Reader(private val s: String) {
        private var i = 0
        private var depth = 0

        fun whole(): Json {
            val j = value()
            blank()
            if (i < s.length) wrong()
            return j
        }

        private fun wrong(): Nothing = throw Failure("This is not JSON (at $i).")
        private fun blank() { while (i < s.length && s[i].let { it == ' ' || it == '\n' || it == '\r' || it == '\t' }) i++ }
        private fun word(w: String, j: Json): Json { if (!s.startsWith(w, i)) wrong(); i += w.length; return j }

        private fun value(): Json {
            blank()
            if (i >= s.length || depth > 500) wrong()
            return when (s[i]) {
                '{' -> {
                    val m = LinkedHashMap<String, Json>()
                    depth++
                    i++
                    blank()
                    if (s.getOrNull(i) == '}') i++ else while (true) {
                        blank()
                        if (s.getOrNull(i) != '"') wrong()
                        val k = text()
                        blank()
                        if (s.getOrNull(i++) != ':') wrong()
                        m[k] = value()
                        blank()
                        when (s.getOrNull(i++)) { ',' -> continue; '}' -> break; else -> wrong() }
                    }
                    depth--
                    Obj(m)
                }
                '[' -> {
                    val a = ArrayList<Json>()
                    depth++
                    i++
                    blank()
                    if (s.getOrNull(i) == ']') i++ else while (true) {
                        a.add(value())
                        blank()
                        when (s.getOrNull(i++)) { ',' -> continue; ']' -> break; else -> wrong() }
                    }
                    depth--
                    Arr(a)
                }
                '"' -> Str(text())
                't' -> word("true", Bool(true))
                'f' -> word("false", Bool(false))
                'n' -> word("null", Null)
                else -> {
                    val from = i
                    while (i < s.length && (s[i] in '0'..'9' || s[i] in "+-.eE")) i++
                    if (i == from) wrong()
                    Num(s.substring(from, i).toDoubleOrNull() ?: wrong())
                }
            }
        }

        private fun text(): String {
            val from = ++i
            while (i < s.length && s[i] != '"' && s[i] != '\\') i++
            if (i >= s.length) wrong()
            // Mostly there is nothing to undo.
            if (s[i] == '"') return s.substring(from, i++)
            val o = StringBuilder(s.length.coerceAtMost(i - from + 64)).append(s, from, i)
            while (true) {
                if (i >= s.length) wrong()
                val c = s[i++]
                if (c == '"') break
                if (c != '\\') { o.append(c); continue }
                when (val e = s.getOrNull(i++)) {
                    'n' -> o.append('\n')
                    't' -> o.append('\t')
                    'r' -> o.append('\r')
                    'b' -> o.append('\b')
                    'f' -> o.append('\u000c')
                    '"', '\\', '/' -> o.append(e)
                    'u' -> {
                        if (i + 4 > s.length) wrong()
                        o.append((s.substring(i, i + 4).toIntOrNull(16) ?: wrong()).toChar())
                        i += 4
                    }
                    else -> wrong()
                }
            }
            for (k in o.indices) if (o[k].isSurrogate()) {
                val whole = if (o[k].isHighSurrogate()) k + 1 < o.length && o[k + 1].isLowSurrogate() else k > 0 && o[k - 1].isHighSurrogate()
                if (!whole) o.setCharAt(k, '\ufffd')
            }
            return o.toString()
        }
    }
}

/** A value of Kotlin as JSON: maps, lists, texts, numbers, true and false. */
fun json(v: Any?): Json = when (v) {
    null -> Json.Null
    is Json -> v
    is String -> Json.Str(v)
    is Boolean -> Json.Bool(v)
    is Number -> Json.Num(v.toDouble())
    is Map<*, *> -> Json.Obj(v.entries.associate { (k, x) -> k.toString() to json(x) })
    is Iterable<*> -> Json.Arr(v.map(::json))
    is Array<*> -> Json.Arr(v.map(::json))
    else -> throw IllegalArgumentException("no JSON: ${v.javaClass}")
}

fun obj(vararg p: Pair<String, Any?>): Json = Json.Obj(p.associate { (k, v) -> k to json(v) })
/** Leaves out what is not there. */
fun some(vararg p: Pair<String, Any?>): Json = Json.Obj(p.filter { it.second != null }.associate { (k, v) -> k to json(v) })
operator fun Json.plus(other: Json): Json = Json.Obj(fields + other.fields)
