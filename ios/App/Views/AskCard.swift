// What the agent waits on the user for: the same prompts the terminal shows. Answers are buttons on the card; anything
// else is written into the message field below it.
import SwiftUI

struct AskCard: View {
    let ask: Ask
    let more: Int
    let answer: (JSON) async -> Void
    @State var busy = false
    @State var height: CGFloat = 0

    private func say(_ v: JSON) {
        busy = true
        Task {
            await answer(v)
            busy = false
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if more > 0 { Text("1 of \(more + 1)").font(.footnote).foregroundStyle(.secondary) }
            switch ask.body {
            case .permission(let p): permission(p)
            case .questions(let q): Questions(questions: q, say: say)
            case .plan(let p): plan(p)
            }
        }
        .disabled(busy)
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassEffect(.regular, in: .rect(cornerRadius: 28))
        .padding(.horizontal, 12).padding(.top, 8)
        .sensoryFeedback(.warning, trigger: ask.id, condition: { _, _ in true })
    }

    @ViewBuilder private func permission(_ p: Ask.Permission) -> some View {
        Text(p.tool == "Bash" ? "Run this command?" : p.diff.map { $0.created ? "Create this file?" : "Make this edit?" } ?? "Allow \(p.tool)?").font(.headline)
        let about = [p.description, p.agent.map { "Asked by the agent \"\($0)\"" }].compactMap { $0 }.joined(separator: ". ")
        if !about.isEmpty { Text(about).font(.subheadline).foregroundStyle(.secondary) }
        Whole {
            if let c = p.command { Code(text: c) }
            if let d = p.diff {
                Text("\(d.path)  \(d.added > 0 ? "+\(d.added) " : "")\(d.removed > 0 ? "−\(d.removed)" : "")").font(.system(.footnote, design: .monospaced)).foregroundStyle(.secondary)
                DiffView(diff: d.diff)
            }
            if let t = p.text {
                Text(p.title).font(.system(.footnote, design: .monospaced)).foregroundStyle(.secondary)
                Code(text: t)
            }
        }
        HStack(spacing: 10) {
            Button("Deny") { say(["action": "deny"]) }.buttonStyle(MainButton(quiet: true))
            Button("Allow") { say(["action": "allow"]) }.buttonStyle(MainButton())
        }
        Button("Always allow \(p.always.replacingOccurrences(of: "`", with: "")) in this session") { say(["action": "allow_always"]) }
            .font(.subheadline).foregroundStyle(.secondary).buttonStyle(.plain).frame(maxWidth: .infinity, minHeight: 34).hovers(.ink)
    }

    @ViewBuilder private func plan(_ p: String) -> some View {
        Text("Go ahead with this plan?").font(.headline)
        Whole { MarkdownView(text: p) }
        Button("Yes, and work autonomously") { say(["approved": true, "mode": "auto"]) }.buttonStyle(MainButton())
        HStack(spacing: 10) {
            Button("No") { say(["approved": false]) }.buttonStyle(MainButton(quiet: true))
            Button("Yes, asking first") { say(["approved": true, "mode": "ask"]) }.buttonStyle(MainButton(quiet: true))
        }
    }
}

/// The part of a card that may be longer than its place. All of it can be scrolled to, and it says when there is more.
private struct Whole<Content: View>: View {
    @ViewBuilder let content: Content
    @State var height: CGFloat = 40
    @State var more = false
    @State var position = ScrollPosition(edge: .top)
    @State var page: CGFloat = 0
    @State var at: CGFloat = 0

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) { content }.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        }
        .scrollPosition($position)
        .scrollBounceBehavior(.basedOnSize)
        .frame(maxHeight: min(height, 300))
        .onScrollGeometryChange(for: [CGFloat].self) { [$0.contentSize.height - $0.contentOffset.y - $0.containerSize.height, $0.containerSize.height, $0.contentOffset.y] } action: { _, g in (more, page, at) = (g[0] > 8, g[1], g[2]) }
        if more {
            Button("There is more", systemImage: "arrow.down") { withAnimation(.snappy) { position.scrollTo(y: at + page * 0.85) } }
                .font(.subheadline.weight(.semibold)).buttonStyle(.plain).frame(maxWidth: .infinity, minHeight: 28)
        }
    }
}

private struct Questions: View {
    let questions: [Ask.Question]
    let say: (JSON) -> Void
    @State var picked: [Int: [String]] = [:]
    @State var other: [Int: String] = [:]

    /// One question with one answer needs no second tap.
    private var single: Bool { questions.count == 1 && !questions[0].multi }
    private func value(_ i: Int) -> String {
        let o = (other[i] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return ((picked[i] ?? []) + (o.isEmpty ? [] : [o])).joined(separator: ", ")
    }
    private func send() { say(["answers": .object(Dictionary(questions.indices.map { (questions[$0].question, .string(value($0))) }) { $1 })]) }

    private func pick(_ i: Int, _ label: String) {
        var p = picked[i] ?? []
        if questions[i].multi { if let at = p.firstIndex(of: label) { p.remove(at: at) } else { p.append(label) } } else {
            p = [label]
            other[i] = ""
        }
        picked[i] = p
        if single { send() }
    }

    var body: some View {
        Whole {
            ForEach(questions.indices, id: \.self) { i in
                let q = questions[i]
                Text(q.question).font(.headline).padding(.top, i > 0 ? 8 : 0)
                ForEach(q.options, id: \.label) { o in
                    let on = picked[i]?.contains(o.label) == true
                    Button { pick(i, o.label) } label: {
                        HStack(spacing: 12) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(o.label).fontWeight(.medium)
                                if let d = o.description, !d.isEmpty { Text(d).font(.subheadline).foregroundStyle(.secondary) }
                            }
                            Spacer(minLength: 0)
                            if q.multi || on { Image(systemName: on ? "checkmark.circle.fill" : "circle").foregroundStyle(on ? .primary : .tertiary) }
                        }
                        .multilineTextAlignment(.leading)
                        .padding(.horizontal, 14).padding(.vertical, 11).frame(maxWidth: .infinity, minHeight: 48)
                        .background(Color.ink.opacity(on ? 0.16 : 0.08), in: .rect(cornerRadius: 16)).contentShape(.rect).hovers(.dim)
                    }
                    .buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
                }
                if !single {
                    TextField("Something else", text: Binding { other[i] ?? "" } set: { v in
                        other[i] = v
                        if !v.isEmpty, !q.multi { picked[i] = [] }
                    })
                    .textFieldStyle(.plain).padding(.horizontal, 14).frame(minHeight: 46).background(Color.ink.opacity(0.05), in: .rect(cornerRadius: 16))
                }
            }
        }
        if !single { Button("Answer", action: send).buttonStyle(MainButton()).disabled(questions.indices.contains { value($0).isEmpty }) }
        Button("Dismiss") { say(["answers": nil]) }.font(.subheadline).foregroundStyle(.secondary).buttonStyle(.plain).frame(maxWidth: .infinity, minHeight: 34).hovers(.ink)
    }
}
