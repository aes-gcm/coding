// One entry of a coding session.
import SwiftUI

struct EntryView: View {
    let entry: Entry
    let talk: Talk

    private func whole() async -> String? {
        let d = await Phone.shared.attempt { try await talk.detail(entry.id) }
        return d?.text
    }

    var body: some View { content(entry.item) }

    @ViewBuilder private func content(_ i: Item) -> some View {
        switch i.kind {
        case .user: UserEntry(item: i, talk: talk)
        case .assistant: MarkdownView(text: i.text).equatable().copyable(i.text)
        case .thinking: thinking(i)
        case .tool: if let t = i.tool { ToolEntry(id: i.id, tool: t, talk: talk) }
        case .notice, .server: Text(i.text).font(.subheadline).foregroundStyle(i.level == "error" ? AnyShapeStyle(Color.bad) : AnyShapeStyle(HierarchicalShapeStyle.secondary))
        case .compact: Rule(text: i.text)
        case .turn: if i.interrupted || i.error != nil || (i.ms ?? 0) > 5000 { TurnEnd(item: i) }
        }
    }

    private func thinking(_ i: Item) -> some View {
        var more: (() async -> String?)?
        if i.more { more = { await whole() } }
        return ThinkingView(text: i.text, since: i.live ? i.date : nil, seconds: i.ms.map { $0 / 1000 }, whole: more)
    }
}

private struct Rule: View {
    let text: String
    var body: some View {
        HStack(spacing: 10) {
            Rectangle().fill(Color.hairline).frame(height: 1)
            Text(text).font(.footnote).foregroundStyle(.secondary).fixedSize()
            Rectangle().fill(Color.hairline).frame(height: 1)
        }
    }
}

private struct TurnEnd: View {
    let item: Item
    var body: some View {
        let how = item.interrupted ? "Stopped after" : item.error != nil ? "Failed after" : "Worked for"
        VStack(alignment: .leading, spacing: 4) {
            Text("\(how) \(duration((item.ms ?? 0) / 1000))").foregroundStyle(.secondary)
            if let e = item.error { Text(e).foregroundStyle(Color.bad) }
        }
        .font(.footnote)
    }
}

private struct UserEntry: View {
    let item: Item
    let talk: Talk
    @State var detail: Detail?
    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            if !item.mine { Text("From another session").font(.footnote).foregroundStyle(.secondary) }
            Bubble(text: detail?.text ?? item.text, images: detail?.images.compactMap(UIImage.init) ?? []).copyable(detail?.text ?? item.text)
            if detail == nil, item.images > 0 || item.more {
                Button(item.images == 0 ? "Show all" : item.images == 1 ? "Show the picture" : "Show \(item.images) pictures") { Task { detail = await Phone.shared.attempt { try await talk.detail(item.id) } } }
                    .font(.subheadline.weight(.semibold)).buttonStyle(.plain).frame(minHeight: 32)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
}

/// One line, whatever the tool does and however it goes: the conversation does not jump while the agent works.
private struct ToolEntry: View {
    let id: String
    let tool: Item.Tool
    let talk: Talk
    @State var open = false
    @State var detail: Detail?

    /// Tools whose names say little to a person.
    private static let names = ["AskUserQuestion": "Question", "ExitPlanMode": "Plan", "TodoWrite": "Tasks"]
    private static let icons: [(String, String)] = [("Bash", "terminal"), ("KillShell", "terminal"), ("Write", "pencil"), ("Edit", "pencil"), ("MultiEdit", "pencil"), ("NotebookEdit", "pencil"), ("Web", "globe"), ("Grep", "magnifyingglass"), ("Glob", "magnifyingglass"), ("Search", "magnifyingglass"), ("Read", "doc.text"), ("LS", "folder"), ("Agent", "person.2"), ("Task", "person.2"), ("Sessions", "person.2"), ("Send", "person.2"), ("TodoWrite", "checklist"), ("ExitPlanMode", "checklist"), ("AskUser", "questionmark.circle")]

    private var parts: (name: String, argument: String?) {
        guard let m = tool.title.wholeMatch(of: /(\w+)\(([\s\S]*)\)/) else { return (Self.names[tool.name] ?? tool.title, nil) }
        return (Self.names[tool.name] ?? String(m.1), String(m.2))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                if !open, !tool.running, detail == nil { Task { detail = await Phone.shared.attempt { try await talk.detail(id) } } }
                withAnimation(.snappy(duration: 0.25)) { open.toggle() }
            } label: { line }
                .buttonStyle(.plain)
            if open { content.transition(.opacity) }
        }
    }

    private var line: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 10) {
                ZStack { if tool.running { ProgressView().controlSize(.small) } else { Image(systemName: Self.icons.first { tool.name.hasPrefix($0.0) }?.1 ?? "wrench.and.screwdriver").font(.footnote).foregroundStyle(.secondary) } }.frame(width: 20)
                Text(parts.name).font(.subheadline.weight(.semibold))
                if let a = parts.argument { Text(verbatim: a.replacingOccurrences(of: "\n", with: " ")).font(.system(.footnote, design: .monospaced)).foregroundStyle(.secondary).lineLimit(1).truncationMode(.tail) }
                Spacer(minLength: 0)
                if tool.status == "error" { Text("Failed").font(.footnote).foregroundStyle(Color.bad) } else if let p = tool.preview, p.diff != nil {
                    HStack(spacing: 5) {
                        if p.added > 0 { Text("+\(p.added)").foregroundStyle(Color.good) }
                        if p.removed > 0 { Text("−\(p.removed)").foregroundStyle(Color.bad) }
                    }
                    .font(.footnote).monospacedDigit()
                }
            }
            if tool.running, !open, let a = tool.activity.last { Text(a).font(.footnote).foregroundStyle(.secondary).lineLimit(1).padding(.leading, 30) }
        }
        .frame(minHeight: 26).contentShape(.rect)
    }

    @ViewBuilder private var content: some View {
        if let c = detail?.command { Code(text: c) }
        if tool.running, !tool.activity.isEmpty { Code(text: tool.activity.joined(separator: "\n")) }
        if let d = detail?.diff { DiffView(diff: d) } else if let t = detail?.text { Code(text: t) } else if tool.running, let p = tool.progress { Code(text: p) } else if let d = tool.preview?.diff { DiffView(diff: d) } else if let t = tool.preview?.text { Code(text: t) } else { Text(tool.summary ?? (tool.running ? "Still running" : "No output")).font(.footnote).foregroundStyle(.secondary) }
        if let i = detail?.images, !i.isEmpty { Pictures(images: i.compactMap(UIImage.init)) }
    }
}
