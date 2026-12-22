// What a model writes, as native text. Never a web view: it can hold anything, and none of it may run or load here.
// Foundation reads the Markdown; this puts its parts one under another.
import SwiftUI

nonisolated enum Block: Equatable, Sendable {
    struct Entry: Equatable, Sendable { let number: Int?, blocks: [Block] }
    case text(AttributedString)
    case heading(Int, AttributedString)
    case code(String)
    case quote([Block])
    case list([Entry])
    case table([[AttributedString]])
    case rule
}

nonisolated enum Markdown {
    private final class Node {
        let kind: PresentationIntent.Kind?, id: Int
        var children: [Node] = []
        var text = AttributedString()
        init(_ kind: PresentationIntent.Kind?, _ id: Int) { (self.kind, self.id) = (kind, id) }
    }

    static func parse(_ s: String) -> [Block] {
        var o = AttributedString.MarkdownParsingOptions(allowsExtendedAttributes: false, interpretedSyntax: .full, failurePolicy: .returnPartiallyParsedIfPossible)
        o.appliesSourcePositionAttributes = false
        guard !s.isEmpty, let a = try? AttributedString(markdown: s, options: o) else { return s.isEmpty ? [] : [.text(AttributedString(s))] }
        let root = Node(nil, 0)
        for r in a.runs {
            var at = root
            for c in (r.presentationIntent?.components ?? []).reversed() {
                if let last = at.children.last, last.id == c.identity { at = last } else {
                    let n = Node(c.kind, c.identity)
                    at.children.append(n)
                    at = n
                }
            }
            at.text += styled(a[r.range], r)
        }
        return root.children.flatMap(block)
    }

    /// Cuts a text where whatever came before has surely ended: at a blank line, outside of a code block, before a line that
    /// can belong to no list or quotation above it. So only the last part is read again while a text is being written.
    static func parts(_ s: String) -> [String] {
        var out: [String] = [], from = s.startIndex, at = s.startIndex
        var fence: (mark: UInt8, count: Int)?, blank = false
        let u = s.utf8
        while at < u.endIndex {
            let end = u[at...].firstIndex(of: 0x0a) ?? u.endIndex
            let line = u[at ..< end], text = line.drop { $0 == 0x20 }
            let indent = line.count - text.count
            let mark = text.first ?? 0
            if text.allSatisfy({ $0 == 0x20 || $0 == 0x09 || $0 == 0x0d }) { blank = true } else {
                // Letters and other plain starts, and headings. Digits, -, *, + and > may go on with what was before.
                let starts = indent == 0 && !(0x30 ... 0x39).contains(mark) && ![0x2d, 0x2a, 0x2b, 0x3e, 0x09, 0x3c].contains(mark)
                if fence == nil, blank, starts, from < at {
                    out.append(String(s[from ..< at]))
                    from = at
                }
                blank = false
                let run = text.prefix { $0 == mark }.count
                if let f = fence { if mark == f.mark, run >= f.count, text.dropFirst(run).allSatisfy({ $0 == 0x20 || $0 == 0x0d }) { fence = nil } } else if mark == 0x60 || mark == 0x7e, run >= 3 { fence = (mark, run) }
            }
            at = end < u.endIndex ? u.index(after: end) : end
        }
        if from < s.endIndex { out.append(String(s[from...])) }
        return out
    }

    private static func styled(_ part: AttributedSubstring, _ r: AttributedString.Runs.Run) -> AttributedString {
        var t = AttributedString(String(part.characters))
        let how = r.inlinePresentationIntent ?? []
        if how.contains(.softBreak) { t = " " }
        if how.contains(.lineBreak) { t = "\n" }
        if how.contains(.code) {
            t.swiftUI.font = .system(.callout, design: .monospaced)
            t.swiftUI.backgroundColor = .ink.opacity(0.1)
        } else {
            let kept = how.intersection([.stronglyEmphasized, .emphasized, .strikethrough])
            if !kept.isEmpty { t.inlinePresentationIntent = kept }
        }
        if let i = r.imageURL {
            // Loading it would tell its server that and where this is being read.
            t = AttributedString("[image: \(t.characters.isEmpty ? i.absoluteString : String(t.characters))]")
        }
        if let l = r.link, ["http", "https"].contains(l.scheme?.lowercased()) {
            t.link = l
            t.swiftUI.underlineStyle = .single
        } else if !how.contains(.code) { link(&t) }
        return t
    }

    /// Addresses written without any marks around them.
    private static func link(_ t: inout AttributedString) {
        let s = String(t.characters)
        guard s.contains("://") else { return }
        for m in s.matches(of: /https?:\/\/[^\s<>"'`\])}»]+[^\s<>"'`\])}».,;:!?]/) {
            guard let u = URL(string: String(m.output)), let a = AttributedString.Index(m.range.lowerBound, within: t), let b = AttributedString.Index(m.range.upperBound, within: t) else { continue }
            t[a ..< b].link = u
            t[a ..< b].swiftUI.underlineStyle = .single
        }
    }

    private static func block(_ n: Node) -> [Block] {
        let inner = { (n: Node) -> [Block] in (n.text.characters.isEmpty ? [] : [.text(n.text)]) + n.children.flatMap(block) }
        switch n.kind {
        case .header(let level): return [.heading(level, n.text)]
        case .codeBlock: return [.code(String(n.text.characters).trimmingCharacters(in: .newlines))]
        case .blockQuote: return [.quote(inner(n))]
        case .thematicBreak: return [.rule]
        case .orderedList, .unorderedList:
            let ordered = n.kind == .orderedList
            return [.list(n.children.map { i in
                var number: Int?
                if ordered, case .listItem(let k) = i.kind { number = k }
                return .init(number: number, blocks: inner(i).enumerated().map { $0 == 0 ? task($1) : $1 })
            })]
        case .table(let columns):
            return [.table(n.children.map { row in
                var cells = Array(repeating: AttributedString(), count: columns.count)
                for c in row.children { if case .tableCell(let i) = c.kind, cells.indices.contains(i) { cells[i] = c.text } }
                return cells
            })]
        default: return inner(n)
        }
    }

    /// "[ ] to do" and "[x] done".
    private static func task(_ b: Block) -> Block {
        guard case .text(var t) = b else { return b }
        let head = String(t.characters.prefix(4))
        guard head == "[ ] " || head.lowercased() == "[x] " else { return b }
        t.replaceSubrange(t.startIndex ..< t.characters.index(t.startIndex, offsetBy: 3), with: AttributedString(head == "[ ] " ? "☐" : "☑"))
        return .text(t)
    }
}

struct MarkdownView: View, Equatable {
    let text: String
    nonisolated static func == (a: Self, b: Self) -> Bool { a.text == b.text }
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(Array(Markdown.parts(text).enumerated()), id: \.offset) { Part(text: $1).equatable() }
        }
    }

    private struct Part: View, Equatable {
        let text: String
        nonisolated static func == (a: Self, b: Self) -> Bool { a.text == b.text }
        var body: some View { Blocks(blocks: Markdown.parse(text)) }
    }
}

private struct Blocks: View {
    let blocks: [Block]
    var spacing: CGFloat = 12
    var body: some View {
        VStack(alignment: .leading, spacing: spacing) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { BlockView(block: $1).equatable() }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A paragraph that has not changed is not made again, however long the text under it grows.
private struct BlockView: View, Equatable {
    let block: Block
    nonisolated static func == (a: Self, b: Self) -> Bool { a.block == b.block }

    var body: some View {
        switch block {
        case .text(let t): Text(t).lineSpacing(3).fixedSize(horizontal: false, vertical: true)
        case .heading(let n, let t): Text(t).font(n == 1 ? .title2.bold() : n == 2 ? .title3.bold() : .headline).fixedSize(horizontal: false, vertical: true).padding(.top, 6)
        case .code(let s): Code(text: s)
        case .quote(let b):
            Blocks(blocks: b).foregroundStyle(.secondary).padding(.leading, 14)
                .overlay(alignment: .leading) { Capsule().fill(Color.hairline).frame(width: 3) }
        case .list(let items):
            VStack(alignment: .leading, spacing: 7) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, i in
                    HStack(alignment: .firstTextBaseline, spacing: 9) {
                        Text(i.number.map { "\($0)." } ?? "•").fontWeight(i.number == nil ? .black : .regular).foregroundStyle(.secondary).monospacedDigit().frame(minWidth: 16, alignment: .trailing)
                        Blocks(blocks: i.blocks, spacing: 7)
                    }
                }
            }
        case .table(let rows):
            ScrollView(.horizontal) {
                Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 20, verticalSpacing: 9) {
                    ForEach(Array(rows.enumerated()), id: \.offset) { r, row in
                        if r > 0 { Divider().gridCellUnsizedAxes(.horizontal) }
                        GridRow {
                            ForEach(Array(row.enumerated()), id: \.offset) { _, c in
                                Text(c).font(r == 0 ? .subheadline.weight(.semibold) : .subheadline).foregroundStyle(r == 0 ? .secondary : .primary).frame(maxWidth: 240, alignment: .leading).fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                }
                .padding(.vertical, 2)
            }
            .scrollIndicators(.hidden).scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        case .rule: Divider()
        }
    }
}
