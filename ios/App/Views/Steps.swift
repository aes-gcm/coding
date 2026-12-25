// What an agent does between two things it says: thoughts, commands, files. Steps in a row are one quiet line in the
// conversation, which says what they were. A tap opens a panel with all of them, and there each one can be looked into.
import SwiftUI

/// One thing on the screen: an entry of its own, or steps in a row.
struct Passage: Identifiable {
    let id: String
    var entries: [Entry]
    let steps: Bool

    static func all(_ entries: [Entry]) -> [Passage] {
        var out: [Passage] = []
        for e in entries {
            if e.step, out.last?.steps == true { out[out.count - 1].entries.append(e) } else { out.append(.init(id: e.id, entries: [e], steps: e.step)) }
        }
        return out
    }
}

/// Tools by what they do, and the words for it.
nonisolated enum StepKind {
    case command, edit, write, read, search, find, list, web, page, agent, tasks, plan, question, other

    init(_ tool: String) {
        let kinds: [(String, StepKind)] = [("Bash", .command), ("KillShell", .command), ("Write", .write), ("Edit", .edit), ("MultiEdit", .edit), ("NotebookEdit", .edit), ("Read", .read), ("LS", .list), ("Grep", .search), ("Glob", .find), ("WebSearch", .web), ("WebFetch", .page), ("Agent", .agent), ("Sessions", .agent), ("Send", .agent), ("TodoWrite", .tasks), ("ExitPlanMode", .plan), ("AskUser", .question)]
        self = tool == "Task" ? .agent : kinds.first { tool.hasPrefix($0.0) }?.1 ?? .other
    }

    var icon: String {
        switch self {
        case .command: "terminal"
        case .edit, .write: "pencil"
        case .read: "doc.text"
        case .search, .find: "magnifyingglass"
        case .list: "folder"
        case .web, .page: "globe"
        case .agent: "person.2"
        case .tasks, .plan: "checklist"
        case .question: "questionmark.bubble"
        case .other: "wrench.and.screwdriver"
        }
    }

    /// Before what it was done to: "Ran" npm test, and "Running" npm test while it does.
    var verbs: (done: String, now: String)? {
        switch self {
        case .command: ("Ran", "Running")
        case .edit: ("Edited", "Editing")
        case .write: ("Wrote", "Writing")
        case .read, .page: ("Read", "Reading")
        case .search: ("Searched for", "Searching for")
        case .find: ("Looked for", "Looking for")
        case .list: ("Looked into", "Looking into")
        case .web: ("Searched the web for", "Searching the web for")
        case .agent: ("Agent:", "Agent at work:")
        case .tasks, .plan, .question, .other: nil
        }
    }

    /// Several of a kind: "ran a command", "ran 4 commands".
    func count(_ n: Int) -> String {
        func say(_ one: String, _ many: String) -> String { n == 1 ? one : many.replacingOccurrences(of: "#", with: "\(n)") }
        return switch self {
        case .command: say("ran a command", "ran # commands")
        case .edit, .write: say("edited a file", "made # edits")
        case .read: say("read a file", "read # files")
        case .search, .find, .list: say("searched the files", "searched the files # times")
        case .web: say("searched the web", "searched the web # times")
        case .page: say("read a web page", "read # web pages")
        case .agent: say("used an agent", "used agents # times")
        case .tasks: "updated the tasks"
        case .plan: "made a plan"
        case .question: say("asked you a question", "asked you # questions")
        case .other: say("used a tool", "used tools # times")
        }
    }

    private var group: StepKind { self == .write ? .edit : self == .find || self == .list ? .search : self }

    /// "Ran 4 commands, read a file", in the order in which they first came.
    static func summary(_ tools: [String]) -> String {
        var counts: [(StepKind, Int)] = []
        for k in tools.map({ StepKind($0).group }) { if let i = counts.firstIndex(where: { $0.0 == k }) { counts[i].1 += 1 } else { counts.append((k, 1)) } }
        let s = counts.map { $0.0.count($0.1) }.joined(separator: ", ")
        return s.prefix(1).uppercased() + s.dropFirst()
    }
}

extension Item.Tool {
    var kind: StepKind { StepKind(name) }
    var failed: Bool { status == "error" }
    /// What it was done to: a command, a file, words to look for.
    var object: String? {
        guard let m = title.wholeMatch(of: /\w+\(([\s\S]*)\)/) else { return nil }
        let o = m.1.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "\n", with: " ")
        return o.isEmpty ? nil : o
    }

    /// One line about it.
    func line(now: Bool) -> Text {
        guard let v = kind.verbs else {
            let s = kind == .other ? title : kind.count(1)
            return Text(kind == .other ? s : now && kind == .question ? "Waiting for your answer" : s.prefix(1).uppercased() + s.dropFirst())
        }
        guard let object else { return Text(now ? "Preparing the next step" : kind.count(1).prefix(1).uppercased() + kind.count(1).dropFirst()) }
        return Text("\(now ? v.now : v.done) \(Text(verbatim: object).font(kind == .command ? .system(.footnote, design: .monospaced) : .callout))")
    }
}

/// The line in the conversation.
struct StepsLine: View {
    let entries: [Entry]
    /// The agent is still at it.
    let live: Bool
    let open: () -> Void

    var body: some View {
        // What is going on right now has a line of its own, and joins the others when it is done.
        let now = live ? entries.last { $0.item.going } : nil
        let done = entries.filter { $0.id != now?.id }
        VStack(alignment: .leading, spacing: 10) {
            if !done.isEmpty { Button(action: open) { summary(done) }.buttonStyle(.plain).hovers(.ink).transition(.opacity) }
            if let now {
                if now.kind == .thinking {
                    ThinkingView(text: now.item.text, since: now.item.date).id(now.id).transition(.opacity.animation(.easeOut(duration: 0.15)))
                } else if let t = now.item.tool {
                    Button(action: open) {
                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 8) {
                                t.line(now: true).lineLimit(1).modifier(Shimmer())
                                Clock(since: now.item.date).font(.footnote).layoutPriority(1)
                                chevron
                            }
                            if let a = t.activity.last { Text(a).font(.footnote).lineLimit(1).contentTransition(.opacity) }
                        }
                        .font(.callout).foregroundStyle(.secondary).frame(minHeight: 28).contentShape(.rect)
                    }
                    .buttonStyle(.plain).hovers(.ink).id(now.id).transition(.opacity.animation(.easeOut(duration: 0.15)))
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .animation(.smooth(duration: 0.3), value: now?.id).animation(.smooth(duration: 0.3), value: done.count)
    }

    private var chevron: some View { Image(systemName: "chevron.right").font(.caption.weight(.semibold)) }

    private func summary(_ done: [Entry]) -> some View {
        let tools = done.compactMap { $0.kind == .tool ? $0.item.tool : nil }
        let failed = tools.count(where: \.failed)
        let (plus, minus) = (tools.reduce(0) { $0 + ($1.preview?.added ?? 0) }, tools.reduce(0) { $0 + ($1.preview?.removed ?? 0) })
        return HStack(spacing: 8) {
            Group {
                if tools.count == 1 { tools[0].line(now: false) } else if tools.isEmpty { Text(StepsLine.thought(done)) } else { Text(StepKind.summary(tools.map(\.name))).contentTransition(.numericText()) }
            }
            .lineLimit(1).truncationMode(.tail)
            Changed(added: plus, removed: minus)
            if failed > 0 { Text(tools.count == 1 ? "failed" : "\(failed) failed").font(.footnote).foregroundStyle(Color.bad).layoutPriority(1) }
            chevron
        }
        .font(.callout).foregroundStyle(.secondary).frame(minHeight: 28).contentShape(.rect)
        .animation(.smooth(duration: 0.3), value: tools.count)
    }

    /// For steps that were only thoughts, or something a service did by itself.
    static func thought(_ e: [Entry]) -> String {
        let s = e.reduce(0.0) { $0 + ($1.item.ms ?? 0) } / 1000
        if let own = e.first(where: { $0.kind == .server }) { return own.item.text }
        return s < 1 ? "Thought" : "Thought for \(duration(s))"
    }
}

struct Changed: View {
    let added: Int, removed: Int
    var body: some View {
        if added > 0 || removed > 0 {
            HStack(spacing: 5) {
                if added > 0 { Text("+\(added)").foregroundStyle(Color.good) }
                if removed > 0 { Text("−\(removed)").foregroundStyle(Color.bad) }
            }
            .font(.footnote).monospacedDigit().layoutPriority(1)
        }
    }
}

// ---- the panel ------------------------------------------------------------------------------------------

#if os(iOS)
struct StepsSheet: View {
    @Environment(\.dismiss) private var dismiss
    let talk: Talk
    /// The first of the steps: more may come while the panel is open.
    let first: String
    private var entries: [Entry] { Passage.all(talk.entries).first { $0.id == first }?.entries ?? [] }

    var body: some View {
        let entries = entries
        NavigationStack {
            Group {
                // One alone needs no list.
                if entries.count == 1, let e = entries.first { StepDetail(entry: e, talk: talk) } else { list(entries) }
            }
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } } }
            .navigationDestination(for: String.self) { id in
                if let e = self.entries.first(where: { $0.id == id }) {
                    StepDetail(entry: e, talk: talk).toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Close", systemImage: "xmark") { dismiss() } } }
                }
            }
        }
        .toasts()
        .presentationBackground(Color.panel)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private func list(_ entries: [Entry]) -> some View {
        let tools = entries.compactMap { $0.kind == .tool ? $0.item.tool?.name : nil }
        let words = tools.isEmpty ? StepsLine.thought(entries) : StepKind.summary(tools)
        return ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(entries) { e in
                    NavigationLink(value: e.id) { StepRow(entry: e, last: e.id == entries.last?.id) }.buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 20).padding(.vertical, 10)
            .animation(.smooth(duration: 0.3), value: entries.count)
        }
        .navigationTitle(words.count > 30 ? "\(entries.count) steps" : words).navigationBarTitleDisplayMode(.inline)
    }
}

#endif

/// A step in the list, joined to the next one by a line.
struct StepRow: View {
    let entry: Entry
    let last: Bool

    var body: some View {
        let i = entry.item, tool = i.tool
        HStack(alignment: .top, spacing: 14) {
            VStack(spacing: 6) {
                ZStack { if i.going { ProgressView().controlSize(.small) } else { Image(systemName: tool?.kind.icon ?? (i.kind == .thinking ? "brain" : "sparkles")).font(.subheadline).foregroundStyle(.secondary) } }.frame(width: 24, height: 24)
                if !last { Capsule().fill(Color.hairline).frame(width: 2).frame(maxHeight: .infinity) }
            }
            HStack(spacing: 10) {
                Group {
                    if let tool { if tool.kind == .command, let o = tool.object { Text(verbatim: o).font(.system(.subheadline, design: .monospaced)) } else { tool.line(now: i.going) } } else { Text(i.kind == .server ? i.text : StepsLine.thought([entry])).foregroundStyle(.secondary) }
                }
                .lineLimit(2).multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                if let tool {
                    if let p = tool.preview, p.diff != nil { Changed(added: p.added, removed: p.removed) }
                    if tool.failed { Text("failed").font(.footnote).foregroundStyle(Color.bad) }
                }
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
            }
            .font(.callout).frame(minHeight: 24).padding(.bottom, last ? 4 : 20)
        }
        .contentShape(.rect)
    }
}

/// Everything about one step: what it was, on what, and what came of it.
struct StepDetail: View {
    let entry: Entry
    let talk: Talk
    @State var detail: Detail?
    @State var asked = false

    var body: some View {
        let i = entry.item, tool = i.tool
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if let d = detail?.about, !d.isEmpty { Text(d).font(.body) }
                #if os(macOS)
                if let tool, let f = detail?.file ?? tool.preview?.path { FileLine(path: f, in: talk.folder, kind: tool.kind) }
                #endif
                if let tool { of(tool) } else { Text(verbatim: (detail?.text ?? i.text).trimmingCharacters(in: .whitespacesAndNewlines)).lineSpacing(3).textSelection(.enabled) }
                if !asked, !i.going { ProgressView().frame(maxWidth: .infinity) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 20).padding(.vertical, 12)
            .animation(.smooth(duration: 0.25), value: asked)
        }
        #if os(iOS)
        .navigationTitle(tool?.name ?? StepsLine.thought([entry])).navigationBarTitleDisplayMode(.inline)
        #endif
        .task(id: i.going) {
            guard !i.going else { return }
            if let d = await Phone.shared.attempt({ try await talk.detail(entry.id) }) { detail = d }
            asked = true
        }
    }

    /// On a Mac the file stands above already, with a button to open it.
    private func named(_ t: Item.Tool) -> Bool {
        #if os(macOS)
        [.read, .edit, .write].contains(t.kind) && (detail?.file ?? t.preview?.path) != nil
        #else
        false
        #endif
    }

    @ViewBuilder private func of(_ t: Item.Tool) -> some View {
        if let c = detail?.command ?? (t.kind == .command ? t.object : nil) { Part(name: "Command", text: c) } else if let o = t.object, !named(t) { Part(name: t.kind == .search || t.kind == .find || t.kind == .web ? "Looked for" : t.kind == .page ? "Address" : t.kind == .other || t.kind == .agent ? "Input" : "File", text: o) }
        if !t.activity.isEmpty, t.running { Part(name: "Doing", text: t.activity.joined(separator: "\n")) }
        if let d = detail?.diff ?? t.preview?.diff {
            VStack(alignment: .leading, spacing: 8) {
                HStack { Text("Changes").font(.subheadline).foregroundStyle(.secondary); Changed(added: t.preview?.added ?? 0, removed: t.preview?.removed ?? 0) }
                DiffView(diff: d)
            }
        } else if let o = detail?.text ?? (t.running ? t.progress : t.preview?.text), !o.isEmpty { Part(name: t.failed ? "What went wrong" : t.running ? "Output so far" : "Output", text: o) } else if asked { Text(t.summary ?? "No output").font(.subheadline).foregroundStyle(.secondary) }
        if let i = detail?.images, !i.isEmpty { Pictures(images: i.compactMap { UIImage(data: $0) }) }
    }

    private struct Part: View {
        let name: String, text: String
        var body: some View {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text(name).font(.subheadline).foregroundStyle(.secondary)
                    Spacer()
                    Button("Copy", systemImage: "square.on.square") { copy(text) }.labelStyle(.iconOnly).font(.subheadline).foregroundStyle(.secondary).buttonStyle(.plain).frame(width: 40, height: 28, alignment: .trailing).contentShape(.rect).hovers(.ink)
                }
                Code(text: text, copies: false)
            }
        }
    }
}
