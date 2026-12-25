package io.github.aes_gcm.coding

import io.github.aes_gcm.coding.ui.Block
import io.github.aes_gcm.coding.ui.Markdown
import io.github.aes_gcm.coding.ui.Run
import io.github.aes_gcm.coding.ui.plain
import org.junit.Assert.*
import org.junit.Test

class MarkdownTest {
    private fun text(b: Block?): String? = when (b) { is Block.Text -> b.text.plain; is Block.Heading -> b.text.plain; is Block.Code -> b.text; else -> null }

    @Test fun parts() {
        val b = Markdown.parse("# Title\n\nOne *two* `three`\nfour\n\n```ts\nlet a = 1;\n\nb\n```\n\n- x\n- y\n  1. z\n\n> said\n\n| A | B |\n|---|---|\n| 1 |  |\n\n---\n\n- [ ] do\n- [x] done")
        assertEquals(8, b.size)
        assertTrue(text(b[0]) == "Title" && text(b[1]) == "One two three four" && b[2] == Block.Code("let a = 1;\n\nb"))
        val l = (b[3] as Block.Items).all
        assertTrue(l.size == 2 && l[0].number == null && text(l[0].blocks[0]) == "x")
        val inner = (l[1].blocks.last() as Block.Items).all
        assertTrue(inner[0].number == 1 && text(inner[0].blocks[0]) == "z")
        assertEquals("said", text((b[4] as Block.Quote).blocks[0]))
        assertEquals(listOf(listOf("A", "B"), listOf("1", "")), (b[5] as Block.Table).rows.map { r -> r.map { it.plain } })
        assertEquals(Block.Rule, b[6])
        assertEquals(listOf("☐ do", "☑ done"), (b[7] as Block.Items).all.map { text(it.blocks[0]) })
    }

    private fun one(s: String) = (Markdown.parse(s).single() as Block.Text).text

    @Test fun withinALine() {
        assertEquals(listOf(Run("a "), Run("b", bold = true), Run(" c "), Run("d", italic = true), Run(" "), Run("e f", bold = true, italic = true), Run(" "), Run("g", struck = true)), one("a **b** c *d* ***e f*** ~~g~~"))
        assertEquals(listOf(Run("Вариант 1.", bold = true), Run(" Через")), one("**Вариант 1.** Через"))
        assertEquals(listOf(Run("a "), Run("b ", bold = true), Run("c", bold = true, italic = true), Run(" d", bold = true)), one("a **b *c* d**"))
        for (s in listOf("snake_case_name", "2 * 3 * 4", "a * b", "~5 and ~6", "5 < 6 & 7 > 2", "[no link]", "[a](b", "!", "a_b", "**", "* * a", "x[0](y", "~~~")) if (s != "~~~" && s != "* * a") assertEquals(s, one(s).plain)
        assertEquals("a*b_c", one("a\\*b\\_c").plain)
        assertEquals("© & <b> é", one("&copy; &amp; &lt;b&gt; &#233;").plain)
        assertEquals("one\ntwo three", one("one  \ntwo\nthree").plain)
        assertEquals(listOf(Run("a`b", code = true), Run(" "), Run("**c**", code = true)), one("``a`b`` `**c**`"))
        assertEquals(listOf(Run("see "), Run("the ", link = "https://a.com/x_(y)"), Run("docs", bold = true, link = "https://a.com/x_(y)")), one("see [the **docs**](https://a.com/x_(y) \"T\")"))
        // Letters right after the marks, as Russian and Chinese texts have them.
        assertEquals("жирный текст", one("**жирный** текст").plain)
    }

    @Test fun blocksOfEveryKind() {
        assertEquals(listOf(Block.Heading(1, listOf(Run("A"))), Block.Heading(2, listOf(Run("B"))), Block.Heading(3, listOf(Run("C")))), Markdown.parse("A\n===\n\nB\n---\n### C ###"))
        assertEquals(listOf(Block.Code("a\n  b")), Markdown.parse("    a\n      b"))
        // Straight after words, without an empty line.
        assertEquals(2, Markdown.parse("Look:\n- a\n- b").size)
        assertEquals(1, Markdown.parse("It was in\n1984. Then").size)
        assertEquals(2, Markdown.parse("Look:\n```\nx\n```").size)
        val loose = (Markdown.parse("3. a\n\n   more\n\n4. b\n   ```\n   c\n   ```").single() as Block.Items).all
        assertTrue(loose.map { it.number } == listOf(3, 4) && loose[0].blocks.size == 2 && loose[1].blocks[1] == Block.Code("c"))
        // Two spaces where three were needed, as many models write.
        val sloppy = (Markdown.parse("1. a\n  - b\n  - c\n2. d").single() as Block.Items).all
        assertTrue(sloppy.size == 2 && (sloppy[0].blocks[1] as Block.Items).all.size == 2)
        assertEquals(2, (Markdown.parse("> a\nb\n>\n> c").single() as Block.Quote).blocks.size)
        val t = Markdown.parse("a | b\n:-- | --:\n`x\\|y` | 2 | 3\n4").single() as Block.Table
        assertEquals(listOf(listOf("a", "b"), listOf("x|y", "2"), listOf("4", "")), t.rows.map { r -> r.map { it.plain } })
        assertEquals("no table", 1, Markdown.parse("a | b\nc | d").size)
    }

    @Test fun nothingLoadsAndOnlyWebLinksOpen() {
        fun links(s: String) = one(s).mapNotNull { it.link }
        assertEquals(listOf("https://a.com"), links("[a](https://a.com) [b](javascript:x) [c](file:///etc/passwd) [d](tel:123) [e](intent:x)"))
        assertEquals(listOf("https://a.com/x?y=1", "http://b.com"), links("see https://a.com/x?y=1. And (http://b.com)"))
        assertEquals(emptyList<String>(), links("`https://a.com`"))
        assertEquals("[image: pixel]", text(Markdown.parse("![pixel](https://a.com/p.png)").first()))
        assertEquals("a <b>x</b> <script>y</script>", text(Markdown.parse("a <b>x</b> <script>y</script>").first()))
    }

    @Test fun partsReadAloneGiveTheSame() {
        val texts = listOf(
            "One\n\nTwo\nthree\n\n# Four\n\nFive", "1. a\n\n2. b\n\n   more of b\n\n3. c\n\nAfter\n\n- x\n\n  - y\n\n- z\n\nEnd", "Look:\n\n```sh\na\n\nb\n\n~~~\n\nc\n```\n\nThen\n\n~~~~\n```\n\nd\n~~~\n\ne\n~~~~\n\nEnd",
            "- item\n\n  ```\n  code\n\n  more\n  ```\n\nText\n\n> said\n\n> again\n\nText\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nEnd\n\n---\n\nЖ", "\n\nOne\r\n\r\nTwo", "", "```\na\n```\nText right after", "```a`b```\n\nx", "Look\n\n```sh\n\n\na ``` b\n```", "``` js x\n1\n   ```", "\n", "Unfinished\n\n```\nx\n\ny",
        )
        for (t in texts) {
            assertEquals(t, Markdown.parts(t).joinToString(""))
            assertEquals(t, Markdown.parse(t), Markdown.parts(t).flatMap(Markdown::parse))
        }
        assertTrue(Markdown.parts(texts[0]).size == 4 && Markdown.parts(texts[1]).size == 3 && Markdown.parts(texts[2]).size == 5)
        // While a text is written only its last part changes.
        val long = "Some **bold** text with `code`.\n\n- one\n- two\n\n```\nlet x = 1\n```\n\n".repeat(400)
        assertTrue(Markdown.parts(long).size > 400)
        assertEquals(1200, Markdown.parse(long).size)
    }

    @Test fun unfinishedTextIsShown() {
        assertEquals("let x", text(Markdown.parse("Look:\n\n```swift\nlet x").last()))
        assertEquals("**bold and", text(Markdown.parse("**bold and").first()))
        assertEquals(emptyList<Block>(), Markdown.parse(""))
    }

    /** Nothing that somebody may write brings it to a stop, or takes it long. */
    @Test fun nonsense() {
        val r = java.util.Random(5)
        val bits = listOf("*", "**", "_", "`", "```", "[", "](", ")", "\n", "\n\n", "- ", "> ", "1. ", "|", "---", "    ", "\t", "\\", "<", "&", "~~", "a", "ж ", "#", " ", "https://a.b/c")
        repeat(20_000) {
            val s = (0..r.nextInt(30)).joinToString("") { bits[r.nextInt(bits.size)] }
            Markdown.parse(s)
            assertEquals(s, Markdown.parts(s).joinToString(""))
        }
        for (s in listOf("*a ".repeat(5000), "[".repeat(5000), "`a``".repeat(3000), "> ".repeat(300) + "x", "- ".repeat(300) + "x")) Markdown.parse(s)
    }
}
