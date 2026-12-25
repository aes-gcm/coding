// What a model writes, read into its parts. By hand and in one place: none of it may run or load here, so nothing is turned into
// HTML, addresses open only to the web, and pictures are not fetched.
package io.github.aes_gcm.coding.ui

import io.github.aes_gcm.coding.core.Search

/** A piece of a line, and how it is to be drawn. */
data class Run(val text: String, val bold: Boolean = false, val italic: Boolean = false, val struck: Boolean = false, val code: Boolean = false, val link: String? = null)
typealias Rich = List<Run>
val Rich.plain: String get() = joinToString("") { it.text }

sealed interface Block {
    data class Text(val text: Rich) : Block
    data class Heading(val level: Int, val text: Rich) : Block
    data class Code(val text: String) : Block
    data class Quote(val blocks: List<Block>) : Block
    data class Items(val all: List<Item>) : Block
    data class Item(val number: Int?, val blocks: List<Block>)
    data class Table(val rows: List<List<Rich>>) : Block
    data object Rule : Block
}

object Markdown {
    fun parse(s: String): List<Block> = blocks(s.replace("\r\n", "\n").replace('\r', '\n').split('\n').map(::untab))

    /** Tabs at the beginning count as up to four spaces. */
    private fun untab(l: String): String {
        if ('\t' !in l) return l
        val o = StringBuilder()
        for ((i, c) in l.withIndex()) if (c == '\t') repeat(4 - o.length % 4) { o.append(' ') } else if (c == ' ') o.append(c) else return o.append(l, i, l.length).toString()
        return o.toString()
    }

    // ---- blocks -----------------------------------------------------------------------------------------

    private val fence = Regex("^ {0,3}(`{3,}|~{3,})(.*)$")
    private val heading = Regex("^ {0,3}(#{1,6})(?:[ \t]+(.*?))??(?:[ \t]+#+)?[ \t]*$")
    private val rule = Regex("^ {0,3}(?:(?:\\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$")
    private val bullet = Regex("^( {0,3})([-*+]|\\d{1,9}[.)])(?: +(.*)|)$")
    private val quote = Regex("^ {0,3}> ?(.*)$")
    private val divider = Regex("^ {0,3}\\|?[ \t]*:?-+:?[ \t]*(?:\\|[ \t]*:?-+:?[ \t]*)*\\|?[ \t]*$")
    private val under = Regex("^ {0,3}(=+|-+)[ \t]*$")
    private fun indent(l: String) = l.length - l.trimStart(' ').length

    private fun blocks(l: List<String>): List<Block> {
        val out = ArrayList<Block>()
        val para = ArrayList<String>()
        fun flush() {
            if (para.isNotEmpty()) inline(para.mapIndexed { i, x -> if (i == para.lastIndex) x.trim() else x.trimStart() }.joinToString("\n")).takeIf { it.isNotEmpty() }?.let { out += Block.Text(it) }
            para.clear()
        }
        var i = 0
        while (i < l.size) {
            val x = l[i]
            if (x.isBlank()) { flush(); i++; continue }
            val f = fence.find(x)?.takeIf { it.groupValues[1][0] == '~' || '`' !in it.groupValues[2] }
            if (f != null) {
                flush()
                val (mark) = f.destructured
                val off = indent(x)
                val code = ArrayList<String>()
                i++
                while (i < l.size) {
                    val y = l[i++]
                    val t = y.trim()
                    if (indent(y) < 4 && t.length >= mark.length && t.all { it == mark[0] }) break
                    code += y.drop(minOf(off, indent(y)))
                }
                out += Block.Code(code.joinToString("\n").trim('\n'))
                continue
            }
            if (para.isEmpty() && indent(x) >= 4) {
                val code = ArrayList<String>()
                while (i < l.size && (indent(l[i]) >= 4 || l[i].isBlank())) code += l[i++].drop(4)
                out += Block.Code(code.joinToString("\n").trim('\n').trimEnd())
                continue
            }
            if (para.isNotEmpty()) under.find(x)?.let { m ->
                val t = inline(para.joinToString("\n") { it.trim() })
                para.clear()
                out += Block.Heading(if (m.groupValues[1][0] == '=') 1 else 2, t)
                i++
                continue
            }
            val h = heading.find(x)
            if (h != null) { flush(); out += Block.Heading(h.groupValues[1].length, inline(h.groupValues[2])); i++; continue }
            if (rule.matches(x)) { flush(); out += Block.Rule; i++; continue }
            if (quote.matches(x)) {
                flush()
                val inner = ArrayList<String>()
                while (i < l.size) {
                    val m = quote.find(l[i])
                    // A line without a mark goes on with the words before it.
                    if (m != null) inner += m.groupValues[1] else if (l[i].isBlank() || inner.last().isBlank() || begins(l[i])) break else inner += l[i]
                    i++
                }
                out += Block.Quote(blocks(inner))
                continue
            }
            val b = bullet.find(x)
            // Within a paragraph only a list that begins with one, so that a year at the beginning of a line is none.
            if (b != null && (para.isEmpty() || b.groupValues[3].isNotEmpty() && b.groupValues[2].let { it.length == 1 || it.dropLast(1) == "1" })) {
                flush()
                val (list, next) = list(l, i)
                out += list
                i = next
                continue
            }
            if ('|' in x && para.isEmpty() && i + 1 < l.size && divider.matches(l[i + 1]) && ('|' in l[i + 1] || cells(x).size == 1) && cells(x).size == cells(l[i + 1]).size) {
                val n = cells(x).size
                val rows = arrayListOf(cells(x))
                i += 2
                while (i < l.size && l[i].isNotBlank() && !begins(l[i])) rows += cells(l[i++])
                out += Block.Table(rows.map { r -> List(n) { inline(r.getOrElse(it) { "" }) } })
                continue
            }
            para += x
            i++
        }
        flush()
        return out
    }

    /** Something of its own, that ends what was before. */
    private fun begins(l: String) = fence.matches(l) || heading.matches(l) || rule.matches(l) || quote.matches(l) || bullet.matches(l)

    private fun list(l: List<String>, from: Int): Pair<Block, Int> {
        fun kind(m: MatchResult) = m.groupValues[2].last().let { if (it.isDigit()) '.' else it }
        val first = bullet.find(l[from])!!
        val items = ArrayList<Block.Item>()
        val start = first.groupValues[2].dropLast(1).toIntOrNull()
        var i = from
        while (i < l.size) {
            val m = bullet.find(l[i]) ?: break
            if (kind(m) != kind(first) || rule.matches(l[i])) break
            // How far in the words begin: what stands as far in belongs to them.
            val lead = m.groupValues[1].length + m.groupValues[2].length
            val gap = l[i].drop(lead).let { r -> if (r.isBlank()) 1 else indent(r).let { if (it > 4) 1 else it } }
            val inner = arrayListOf(l[i].drop(lead + gap))
            i++
            while (i < l.size) {
                val y = l[i]
                if (y.isBlank()) {
                    // Belongs to it only when more of it follows.
                    var k = i
                    while (k < l.size && l[k].isBlank()) k++
                    if (k < l.size && indent(l[k]) >= lead + gap) { while (i < k) { inner += ""; i++ } } else break
                } else if (indent(y) >= lead + gap) { inner += y.drop(lead + gap); i++ } else if (indent(y) > m.groupValues[1].length && bullet.matches(y.trimStart())) {
                    // Models are not exact with their spaces: further in than its own mark, it is a list within it.
                    val off = indent(y)
                    while (i < l.size && (indent(l[i]) >= off && l[i].isNotBlank())) inner += l[i++].drop(off)
                } else if (begins(y) || inner.last().isBlank()) break else { inner += y.trimStart(); i++ }
            }
            val b = blocks(inner)
            items += Block.Item(start?.plus(items.size), b.mapIndexed { n, x -> if (n == 0) task(x) else x })
            var k = i
            while (k < l.size && l[k].isBlank()) k++
            if (k < l.size && k > i && bullet.find(l[k])?.let { kind(it) == kind(first) && !rule.matches(l[k]) } == true) i = k
        }
        return Block.Items(items) to i
    }

    /** "[ ] to do" and "[x] done". */
    private fun task(b: Block): Block {
        val r = (b as? Block.Text)?.text?.firstOrNull() ?: return b
        val mark = when { r.text.startsWith("[ ] ") -> "☐"; r.text.startsWith("[x] ", ignoreCase = true) -> "☑"; else -> return b }
        return Block.Text(listOf(r.copy(text = mark + r.text.drop(3))) + b.text.drop(1))
    }

    private fun cells(l: String): List<String> {
        val out = arrayListOf(StringBuilder())
        val t = l.trim().removePrefix("|")
        var code = false
        var i = 0
        while (i < t.length) {
            val c = t[i]
            if (c == '\\' && t.getOrNull(i + 1) == '|') { out.last().append('|'); i += 2; continue }
            if (c == '`') code = !code
            // Within code too: that is how everybody else reads it, unless it would cut the code.
            if (c == '|' && !(code && t.indexOf('`', i) in 0..<(t.indexOf('|', i + 1).takeIf { it >= 0 } ?: t.length))) out += StringBuilder() else out.last().append(c)
            i++
        }
        if (out.size > 1 && out.last().isBlank()) out.removeAt(out.lastIndex)
        return out.map { it.toString().trim() }
    }

    // ---- within a line --------------------------------------------------------------------------------------

    private class Node(var run: Run, /** `*`, `_` or `~`, as long as it may still mean something. */ val mark: Char = ' ', var count: Int = 0, val opens: Boolean = false, val closes: Boolean = false)
    private const val SIGNS = "\\`*_{}[]()#+-.!|~<>\"'$%&,/:;=?@^"
    private val auto = Regex("<(https?://[^\\s<>]+)>")
    private val address = Regex("https?://[^\\s<>\"'`\\])}»]+[^\\s<>\"'`\\])}».,;:!?]")

    fun inline(s: String): Rich {
        val n = nodes(s, false)
        emphasize(n)
        val out = ArrayList<Run>()
        for (x in n) {
            val r = if (x.mark != ' ' && x.count > 0) x.run.copy(text = x.mark.toString().repeat(x.count)) else x.run
            if (r.text.isEmpty()) continue
            val last = out.lastOrNull()
            if (last != null && last.copy(text = "") == r.copy(text = "") && !r.code) out[out.lastIndex] = last.copy(text = last.text + r.text) else out += r
        }
        return out.flatMap(::linked)
    }

    /** Addresses written without any marks around them. */
    private fun linked(r: Run): List<Run> {
        if (r.code || r.link != null || "://" !in r.text) return listOf(r)
        val out = ArrayList<Run>()
        var at = 0
        for (m in address.findAll(r.text)) {
            if (m.range.first > at) out += r.copy(text = r.text.substring(at, m.range.first))
            out += r.copy(text = m.value, link = m.value)
            at = m.range.last + 1
        }
        if (at < r.text.length) out += r.copy(text = r.text.substring(at))
        return out
    }

    private fun nodes(s: String, linked: Boolean): ArrayList<Node> {
        val out = ArrayList<Node>()
        val t = StringBuilder()
        fun flush() { if (t.isNotEmpty()) out += Node(Run(Search.entities(t.toString()))); t.clear() }
        var i = 0
        while (i < s.length) {
            val c = s[i]
            when {
                c == '\\' && s.getOrNull(i + 1) == '\n' -> { t.append('\n'); i += 2 }
                c == '\\' && i + 1 < s.length && s[i + 1] in SIGNS -> {
                    flush()
                    out += Node(Run(s[i + 1].toString()))
                    i += 2
                }
                c == '\n' -> {
                    // Two spaces before it: a new line. Otherwise the line goes on.
                    val hard = t.endsWith("  ")
                    while (t.endsWith(" ")) t.setLength(t.length - 1)
                    t.append(if (hard) '\n' else ' ')
                    i++
                }
                c == '`' -> {
                    var k = i
                    while (k < s.length && s[k] == '`') k++
                    val marks = s.substring(i, k)
                    var e = s.indexOf(marks, k)
                    while (e >= 0 && (s.getOrNull(e + marks.length) == '`' || s[e - 1] == '`')) { var q = e; while (q < s.length && s[q] == '`') q++; e = s.indexOf(marks, q) }
                    if (e < 0) { t.append(marks); i = k } else {
                        flush()
                        var code = s.substring(k, e).replace('\n', ' ')
                        if (code.length > 2 && code.first() == ' ' && code.last() == ' ' && code.isNotBlank()) code = code.substring(1, code.length - 1)
                        out += Node(Run(code, code = true))
                        i = e + marks.length
                    }
                }
                c == '<' && auto.matchAt(s, i) != null -> {
                    flush()
                    val m = auto.matchAt(s, i)!!
                    out += Node(Run(m.groupValues[1], link = m.groupValues[1]))
                    i = m.range.last + 1
                }
                c == '!' && s.getOrNull(i + 1) == '[' || c == '[' && !linked -> {
                    val image = c == '!'
                    val l = link(s, if (image) i + 1 else i)
                    if (l == null) { t.append(c); i++ } else {
                        flush()
                        // Loading a picture would tell its server that and where this is being read.
                        if (image) out += Node(Run("[image: ${l.text.ifBlank { l.to }}]")) else {
                            val web = l.to.takeIf { it.startsWith("https://", true) || it.startsWith("http://", true) }
                            val inner = nodes(l.text, true)
                            emphasize(inner)
                            for (x in inner) {
                                x.run = (if (x.mark != ' ') x.run.copy(text = x.mark.toString().repeat(x.count)) else x.run).copy(link = web)
                                out += Node(x.run)
                            }
                        }
                        i = l.end
                    }
                }
                c == '*' || c == '_' || c == '~' -> {
                    var k = i
                    while (k < s.length && s[k] == c) k++
                    val before = s.getOrNull(i - 1) ?: ' '
                    val after = s.getOrNull(k) ?: ' '
                    fun sign(x: Char) = !x.isLetterOrDigit() && !x.isWhitespace()
                    val left = !after.isWhitespace() && (!sign(after) || before.isWhitespace() || sign(before))
                    val right = !before.isWhitespace() && (!sign(before) || after.isWhitespace() || sign(after))
                    if (c == '~' && k - i != 2) t.append(s, i, k) else {
                        flush()
                        out += Node(Run(""), c, k - i, if (c == '_') left && (!right || sign(before)) else left, if (c == '_') right && (!left || sign(after)) else right)
                    }
                    i = k
                }
                else -> { t.append(c); i++ }
            }
        }
        flush()
        return out
    }

    private class Link(val text: String, val to: String, val end: Int)

    /** [text](address "title"), beginning at `i`. */
    private fun link(s: String, i: Int): Link? {
        var depth = 0
        var k = i
        while (k < s.length) {
            when (s[k]) { '\\' -> k++; '[' -> depth++; ']' -> if (--depth == 0) break }
            k++
        }
        if (k >= s.length || s.getOrNull(k + 1) != '(') return null
        val text = s.substring(i + 1, k)
        k += 2
        while (s.getOrNull(k)?.isWhitespace() == true) k++
        val to: String
        if (s.getOrNull(k) == '<') {
            val e = s.indexOf('>', k).takeIf { it > 0 } ?: return null
            to = s.substring(k + 1, e)
            k = e + 1
        } else {
            val from = k
            var open = 0
            while (k < s.length && !s[k].isWhitespace() && !(s[k] == ')' && open == 0)) { if (s[k] == '(') open++; if (s[k] == ')') open--; k++ }
            to = s.substring(from, k)
        }
        while (s.getOrNull(k)?.isWhitespace() == true) k++
        s.getOrNull(k)?.takeIf { it == '"' || it == '\'' }?.let { q -> k = s.indexOf(q, k + 1).takeIf { it > 0 }?.plus(1) ?: return null }
        while (s.getOrNull(k)?.isWhitespace() == true) k++
        return if (s.getOrNull(k) == ')') Link(text, Search.entities(to), k + 1) else null
    }

    /** Finds which marks belong together, from the inside out. */
    private fun emphasize(n: List<Node>) {
        for ((c, close) in n.withIndex()) {
            if (close.mark == ' ' || !close.closes) continue
            var o = c - 1
            while (o >= 0 && close.count > 0) {
                val open = n[o]
                val odd = (open.closes || close.opens) && (open.count + close.count) % 3 == 0 && !(open.count % 3 == 0 && close.count % 3 == 0)
                if (open.mark != close.mark || !open.opens || open.count == 0 || odd) { o--; continue }
                val two = open.count >= 2 && close.count >= 2
                for (k in o + 1..<c) {
                    val r = n[k].run
                    n[k].run = if (close.mark == '~') r.copy(struck = true) else if (two) r.copy(bold = true) else r.copy(italic = true)
                    // What was not closed in between stays what it is.
                    if (n[k].mark != ' ' && n[k].count > 0 && n[k].opens) { n[k].run = n[k].run.copy(text = n[k].mark.toString().repeat(n[k].count)); n[k].count = 0 }
                }
                open.count -= if (two) 2 else 1
                close.count -= if (two) 2 else 1
            }
        }
        for (x in n) if (x.mark != ' ' && x.count > 0) { x.run = x.run.copy(text = x.mark.toString().repeat(x.count)); x.count = 0 }
    }

    // ---- while it is being written ------------------------------------------------------------------------------

    /**
     * Cuts a text where whatever came before has surely ended: at a blank line, outside of a code block, before a line that can
     * belong to no list or quotation above it. So only the last part is read again while a text is being written.
     */
    fun parts(s: String): List<String> {
        val out = ArrayList<String>()
        var from = 0
        var at = 0
        var mark = ' '
        var count = 0
        var blank = false
        while (at < s.length) {
            val end = s.indexOf('\n', at).let { if (it < 0) s.length else it }
            var a = at
            while (a < end && s[a] == ' ') a++
            if ((a until end).all { s[it] == ' ' || s[it] == '\t' || s[it] == '\r' }) blank = true else {
                val c = s[a]
                // Letters and other plain starts, and headings. Digits, -, *, + and > may go on with what was before.
                if (count == 0 && blank && a == at && c !in '0'..'9' && c !in "-*+>\t<" && from < at) {
                    out += s.substring(from, at)
                    from = at
                }
                blank = false
                var k = a
                while (k < end && s[k] == c) k++
                val run = k - a
                if (count > 0) { if (c == mark && run >= count && (k until end).all { s[it] == ' ' || s[it] == '\r' }) count = 0 } else if (run >= 3 && a - at < 4 && (c == '~' || c == '`' && s.indexOf('`', k).let { it < 0 || it >= end })) { mark = c; count = run }
            }
            at = if (end < s.length) end + 1 else end
        }
        if (from < s.length) out += s.substring(from)
        return out
    }
}
