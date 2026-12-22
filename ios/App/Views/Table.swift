// A table in a conversation. SwiftUI's own Grid measures a cell with one width and draws it with another, so that rows of
// more than one line lie over each other. Here a column gets its width first, and then every row its height.
import SwiftUI

struct TableView: View {
    let rows: [[AttributedString]]
    @State var room: CGFloat = 0

    private var columns: Int { rows.first?.count ?? 0 }

    var body: some View {
        ScrollView(.horizontal) {
            TableLayout(columns: columns, room: room) {
                ForEach(Array(rows.enumerated()), id: \.offset) { r, row in
                    ForEach(Array(row.enumerated()), id: \.offset) { c, cell in
                        Rich(cell)
                            .font(r == 0 ? .footnote.weight(.semibold) : .subheadline)
                            .foregroundStyle(r == 0 ? .secondary : .primary)
                            .multilineTextAlignment(.leading)
                            .padding(.vertical, 9).padding(.leading, c == 0 ? 0 : 9).padding(.trailing, c == columns - 1 ? 0 : 9)
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                            .overlay(alignment: .bottom) { if r < rows.count - 1 { Rectangle().fill(Color.hairline).frame(height: r == 0 ? 1 : 0.5) } }
                    }
                }
            }
        }
        .scrollIndicators(.hidden).scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .scrollClipDisabled()
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { room = $0 }
    }
}

struct TableLayout: Layout {
    let columns: Int
    /// How wide the screen is: a table that nearly fits is made to fit, a wider one is moved sideways.
    let room: CGFloat
    /// A line longer than this is hard to follow in a table.
    private static let widest: CGFloat = 230, narrowest: CGFloat = 60

    struct Sizes { var widths: [CGFloat] = [], heights: [CGFloat] = [] }
    func makeCache(subviews _: Subviews) -> [CGFloat: Sizes] { [:] }
    func updateCache(_ c: inout [CGFloat: Sizes], subviews _: Subviews) { c = [:] }

    static func fit(_ wanted: [CGFloat], room: CGFloat) -> [CGFloat] {
        var w = wanted.map { min($0, widest) }
        let over = w.reduce(0, +) - room
        guard room > 0, over > 0 else { return w }
        // The wide ones give way, as far as that leaves them readable.
        let give = w.map { max(0, $0 - 110) }, all = give.reduce(0, +)
        if all >= over { for i in w.indices { w[i] -= over * give[i] / all } }
        return w
    }

    private func sizes(_ s: Subviews, _ cache: inout [CGFloat: Sizes]) -> Sizes {
        if let c = cache[room] { return c }
        guard columns > 0 else { return Sizes() }
        let ideal = (0 ..< columns).map { c in stride(from: c, to: s.count, by: columns).map { s[$0].sizeThatFits(.unspecified).width }.max() ?? 0 }
        var out = Sizes(widths: Self.fit(ideal.map { max(Self.narrowest, $0.rounded(.up)) }, room: room))
        for r in stride(from: 0, to: s.count, by: columns) {
            out.heights.append((0 ..< min(columns, s.count - r)).map { s[r + $0].sizeThatFits(.init(width: out.widths[$0], height: nil)).height }.max() ?? 0)
        }
        cache[room] = out
        return out
    }

    func sizeThatFits(proposal _: ProposedViewSize, subviews: Subviews, cache: inout [CGFloat: Sizes]) -> CGSize {
        let z = sizes(subviews, &cache)
        return .init(width: z.widths.reduce(0, +), height: z.heights.reduce(0, +))
    }

    func placeSubviews(in b: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache: inout [CGFloat: Sizes]) {
        let z = sizes(subviews, &cache)
        var y = b.minY
        for (r, h) in z.heights.enumerated() {
            var x = b.minX
            for c in 0 ..< columns where r * columns + c < subviews.count {
                subviews[r * columns + c].place(at: .init(x: x, y: y), proposal: .init(width: z.widths[c], height: h))
                x += z.widths[c]
            }
            y += h
        }
    }
}

// ---- text with code in it -------------------------------------------------------------------------------

/// Marks code within a line, to draw something behind it.
nonisolated struct CodeMark: TextAttribute {}

/// Code within a line stands on a small round plate, whole or in parts when the line breaks.
struct Plates: TextRenderer {
    func draw(layout: Text.Layout, in g: inout GraphicsContext) {
        for line in layout {
            var plate: CGRect?
            func put() {
                if let p = plate { g.fill(Path(roundedRect: p.insetBy(dx: -3.5, dy: 0.5), cornerRadius: 5.5, style: .continuous), with: .color(.ink.opacity(0.1))) }
                plate = nil
            }
            for run in line {
                if run[CodeMark.self] != nil {
                    let r = run.typographicBounds.rect
                    plate = plate?.union(r) ?? r
                } else { put() }
            }
            put()
        }
        for line in layout { g.draw(line) }
    }
    var displayPadding: EdgeInsets { .init(top: 2, leading: 4, bottom: 2, trailing: 4) }
}

/// Text as the Markdown reader gives it, with plates behind its code.
struct Rich: View {
    let text: AttributedString
    init(_ t: AttributedString) { text = t }

    private var whole: Text? {
        var parts: [(AttributedString, Bool)] = []
        for r in text.runs {
            let code = r.swiftUI.backgroundColor != nil
            var p = AttributedString(text[r.range])
            if code { p.swiftUI.backgroundColor = nil }
            if let last = parts.last, last.1 == code, !code { parts[parts.count - 1].0 += p } else { parts.append((p, code)) }
        }
        guard parts.contains(where: \.1) else { return nil }
        // A thin space on either side, for the plate.
        return parts.reduce(Text(verbatim: "")) { all, p in p.1 ? Text("\(all)\u{2009}\(Text(p.0).customAttribute(CodeMark()))\u{2009}") : Text("\(all)\(Text(p.0))") }
    }

    var body: some View { if let whole { whole.textRenderer(Plates()) } else { Text(text) } }
}
