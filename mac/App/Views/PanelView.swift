// The panel at the right: the steps of an agent, one of its agents, what changed in the folder, and everything about the session.
import AppKit
import SwiftUI

struct PanelView: View {
    let desk: Desk

    var body: some View {
        Group {
            switch desk.panel {
            case .steps(let first): StepsPanel(desk: desk, first: first).id(first)
            case .agent(let id): AgentPanel(desk: desk, id: id).id(id)
            case .changes: ChangesPanel(desk: desk).id(desk.talk.folder)
            case .session(let part): SessionPanel(desk: desk, part: part)
            case nil: Color.clear
            }
        }
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }
}

/// The head of every panel: a way back when there is one, what it is, and the way out.
private struct Head: View {
    let desk: Desk
    let title: String
    var sub = ""
    var back: (() -> Void)?
    var body: some View {
        HStack(spacing: 8) {
            if let back { Button("Back", systemImage: "chevron.left", action: back).labelStyle(.iconOnly).buttonStyle(.plain).frame(width: 26, height: 26).contentShape(.rect).hovers() }
            VStack(alignment: .leading, spacing: 1) {
                Text(title).font(.headline).lineLimit(1)
                if !sub.isEmpty { Text(sub).font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.head) }
            }
            Spacer(minLength: 0)
            Button("Close the panel", systemImage: "xmark") { desk.panel = nil }.labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(.secondary).frame(width: 26, height: 26).contentShape(.rect).hovers()
        }
        .padding(.horizontal, 16).padding(.vertical, 10)
    }
}

// ---- steps ------------------------------------------------------------------------------------------------------------------------

private struct StepsPanel: View {
    let desk: Desk
    /// The first of the steps: more may come while the panel is open.
    let first: String
    @State private var at: String?
    private var talk: Talk { desk.talk }

    var body: some View {
        let entries = Passage.all(talk.entries).first { $0.id == first || $0.entries.contains { $0.id == first } }?.entries ?? []
        let one = entries.first { $0.id == at } ?? (entries.count == 1 ? entries.first : nil)
        VStack(spacing: 0) {
            if let e = one {
                Head(desk: desk, title: e.item.tool.map { $0.kind == .other ? $0.name : words($0.kind) } ?? StepsLine.thought([e]), back: entries.count > 1 ? { at = nil } : nil)
                StepDetail(entry: e, talk: talk).id(e.id)
            } else if entries.isEmpty { Head(desk: desk, title: "Steps") } else {
                Head(desk: desk, title: "\(entries.count) steps")
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(entries) { e in Button { at = e.id } label: { StepRow(entry: e, last: e.id == entries.last?.id) }.buttonStyle(.plain).hovers(.dim) }
                    }
                    .padding(.horizontal, 18).padding(.vertical, 8)
                }
            }
        }
        .animation(.easeOut(duration: 0.12), value: at)
    }

    private func words(_ k: StepKind) -> String {
        switch k {
        case .command: "Command"
        case .edit: "Edit"
        case .write: "New file"
        case .read: "File"
        case .search, .find, .list: "Search"
        case .web: "Web search"
        case .page: "Web page"
        case .agent: "Agent"
        case .tasks: "Tasks"
        case .plan: "Plan"
        case .question: "Question"
        case .other: "Tool"
        }
    }
}

/// The file of a step, to open it.
struct FileLine: View {
    let path: String, folder: String, kind: StepKind
    init(path: String, in folder: String, kind: StepKind) { (self.path, self.folder, self.kind) = (path, folder, kind) }

    var body: some View {
        let full = path.hasPrefix("/") ? path : path.hasPrefix("~") ? (path as NSString).expandingTildeInPath : inside(folder, path)
        HStack(spacing: 8) {
            Image(systemName: "doc.text").foregroundStyle(.secondary)
            Text(verbatim: full.hasPrefix(folder + "/") ? String(full.dropFirst(folder.count + 1)) : nicePath(full, home: NSHomeDirectory())).lineLimit(1).truncationMode(.head)
            Spacer(minLength: 0)
            Button("Open") { NSWorkspace.shared.open(URL(filePath: full)) }.fontWeight(.semibold).help("Open it in the app that you use for such files")
            Button("Show in Finder", systemImage: "folder") { NSWorkspace.shared.activateFileViewerSelecting([URL(filePath: full)]) }.labelStyle(.iconOnly).help("Show in Finder")
        }
        .font(.subheadline).buttonStyle(.plain).padding(.horizontal, 12).frame(height: 36).background(Color.ink.opacity(0.06), in: .rect(cornerRadius: 10))
        .disabled(!FileManager.default.fileExists(atPath: full))
    }
}

// ---- one agent of the agent ---------------------------------------------------------------------------------------------------------

private struct AgentPanel: View {
    @Environment(Center.self) private var center
    let desk: Desk
    let id: String
    @State private var run: JSON = .null

    private var running: Bool { run["status"].string == "running" }

    var body: some View {
        VStack(spacing: 0) {
            Head(desk: desk, title: run["description"].string ?? "Agent", sub: state) { desk.panel = .session(.agents) }
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    DisclosureGroup("What it was told") { Text(verbatim: run["prompt"].string ?? "").frame(maxWidth: .infinity, alignment: .leading).padding(.top, 6) }.foregroundStyle(.secondary)
                    ForEach(Array(lines.enumerated()), id: \.offset) { _, l in line(l) }
                    if running, let sid = desk.talk.sid { Button("Stop it") { Task { await center.attempt { try await center.host.session(sid, "stopAgent", ["id": .string(id)]) } } }.buttonStyle(MainButton(quiet: true)) }
                }
                .font(.callout).padding(.horizontal, 18).padding(.vertical, 8).frame(maxWidth: .infinity, alignment: .leading)
            }
            .defaultScrollAnchor(running ? .bottom : .top)
        }
        .task {
            while !Task.isCancelled {
                if let r = try? await center.host.request("run", ["id": .string(id)]) { run = r }
                if !running { break }
                try? await Task.sleep(for: .seconds(1))
            }
        }
    }

    private var state: String {
        let n = run["toolCalls"].int ?? 0, tools = n == 0 ? "" : ", \(n) \(n == 1 ? "step" : "steps")"
        guard let s = run["started"].number else { return "" }
        let took = duration(((run["finished"].number ?? Date.now.timeIntervalSince1970 * 1000) - s) / 1000)
        return ["running": "Working", "done": "Done after", "error": "Failed after", "cancelled": "Stopped after"][run["status"].string ?? "", default: ""] + " \(took)\(tools)"
    }

    private enum Line { case text(String), tool(String, String?, Bool) }
    /// Its texts come in pieces; a tool and what came of it are one line.
    private var lines: [Line] {
        var out: [Line] = [], at: [String: Int] = [:]
        for e in run["events"].array {
            switch e["t"].string {
            case "text":
                let t = e["text"].string ?? ""
                if case .text(let had) = out.last { out[out.count - 1] = .text(had + t) } else { out.append(.text(t)) }
            case "tool":
                at[e["id"].string ?? ""] = out.count
                out.append(.tool(e["title"].string ?? "", nil, false))
            case "tool_result": if let i = at[e["id"].string ?? ""], case .tool(let t, _, _) = out[i] { out[i] = .tool(t, e["summary"].string, e["isError"].bool) }
            default: break
            }
        }
        if out.isEmpty, let r = run["result"].string { out = [.text(r)] }
        return out
    }

    @ViewBuilder private func line(_ l: Line) -> some View {
        switch l {
        case .text(let t): MarkdownView(text: t).equatable()
        case .tool(let title, let came, let failed):
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: title).font(.system(.footnote, design: .monospaced)).lineLimit(2)
                if let came { Text(verbatim: came).font(.caption).foregroundStyle(failed ? Color.bad : .secondary).lineLimit(2) } else if running { ProgressView().controlSize(.mini) }
            }
            .foregroundStyle(.secondary)
        }
    }
}

// ---- what changed ------------------------------------------------------------------------------------------------------------------------

private struct ChangesPanel: View {
    @Environment(Center.self) private var center
    let desk: Desk
    @State private var files: [JSON]?
    @State private var new: [String] = []
    @State private var error = ""
    @State private var open: Set<String> = []

    private var folder: String { desk.talk.isNew ? desk.talk.startFolder : desk.talk.folder }

    var body: some View {
        VStack(spacing: 0) {
            Head(desk: desk, title: "Changes", sub: nicePath(folder, home: center.host.home))
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 6) {
                    if !error.isEmpty { Text(error).foregroundStyle(.secondary) } else if let files {
                        if files.isEmpty, new.isEmpty { Text("Everything is committed.").foregroundStyle(.secondary) }
                        ForEach(files, id: \.self["path"].string) { f in file(f) }
                        if !new.isEmpty {
                            Text("Not in git yet").font(.caption.weight(.semibold)).foregroundStyle(.secondary).padding(.top, 12)
                            ForEach(new, id: \.self) { p in FileLine(path: p, in: folder, kind: .read) }
                        }
                    } else { ProgressView().controlSize(.small).frame(maxWidth: .infinity) }
                }
                .font(.subheadline).padding(.horizontal, 16).padding(.vertical, 6)
            }
        }
        // Looked at anew when the agent has done something.
        .task(id: desk.talk.state?.busy) {
            do {
                let r = try await center.host.request("diff", ["cwd": .string(folder)])
                (files, new, error) = (r["files"].array, r["untracked"].strings, "")
                if files?.count == 1, let p = files?.first?["path"].string { open = [p] }
            } catch { self.error = error.localizedDescription }
        }
    }

    private func file(_ f: JSON) -> some View {
        let path = f["path"].string ?? "", on = open.contains(path)
        return VStack(alignment: .leading, spacing: 8) {
            Button { withAnimation(.snappy(duration: 0.2)) { if on { open.remove(path) } else { open.insert(path) } } } label: {
                HStack(spacing: 8) {
                    Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(.secondary).rotationEffect(.degrees(on ? 90 : 0))
                    Text(verbatim: path).lineLimit(1).truncationMode(.head)
                    if let s = f["status"].string, s != "changed" { Text(s).font(.caption).foregroundStyle(.secondary) }
                    Spacer(minLength: 0)
                    Changed(added: f["added"].int ?? 0, removed: f["removed"].int ?? 0)
                }
                .padding(.horizontal, 8).frame(height: 30).contentShape(.rect).hovers()
            }
            .buttonStyle(.plain)
            .contextMenu {
                Button("Open") { NSWorkspace.shared.open(URL(filePath: inside(folder, path))) }
                Button("Show in Finder") { NSWorkspace.shared.activateFileViewerSelecting([URL(filePath: inside(folder, path))]) }
            }
            if on { if let d = f["diff"].string, !d.isEmpty { DiffView(diff: d) } else { Text("No text that could be shown").foregroundStyle(.secondary).padding(.leading, 24) } }
        }
    }
}

// ---- the session ------------------------------------------------------------------------------------------------------------------------------

private struct SessionPanel: View {
    @Environment(Center.self) private var center
    let desk: Desk
    let part: Panel.Part?
    @State private var info: JSON = .null
    @State private var files: JSON = .null
    @State private var output: [String: String] = [:]
    @State private var title = ""

    private var talk: Talk { desk.talk }
    private var host: Host { center.host }

    var body: some View {
        VStack(spacing: 0) {
            Head(desk: desk, title: "Session", sub: talk.title)
            ScrollViewReader { reader in
                ScrollView {
                    VStack(alignment: .leading, spacing: 22) {
                        permissions
                        if !info.isNull {
                            context.id(Panel.Part.context)
                            cost.id(Panel.Part.cost)
                            agents.id(Panel.Part.agents)
                            commands.id(Panel.Part.commands)
                            servers.id(Panel.Part.servers)
                        }
                        instructions.id(Panel.Part.instructions)
                        about.id(Panel.Part.about)
                    }
                    .font(.subheadline).padding(.horizontal, 18).padding(.top, 6).padding(.bottom, 30)
                }
                .onChange(of: part, initial: true) { scroll(reader) }
                .onChange(of: info.isNull) { scroll(reader) }
            }
        }
        .task(id: "\(talk.sid ?? "") \(talk.state?.busy == true) \(talk.state?.agents.count ?? 0) \(talk.state?.shells ?? 0) \(talk.state?.modelRef ?? "")") {
            // Servers come up a moment after the session.
            for wait in [0.0, 2, 5] {
                try? await Task.sleep(for: .seconds(wait))
                if Task.isCancelled { return }
                await look()
            }
        }
        .task(id: talk.folder) { if !talk.folder.isEmpty { files = (try? await host.request("instructions", ["cwd": .string(talk.folder)])) ?? .null } }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            // Perhaps a file with instructions was edited meanwhile.
            guard opened, let sid = talk.sid else { return }
            opened = false
            Task { try? await host.session(sid, "reload", ["instructions": true]) }
        }
    }
    @State private var opened = false

    private func scroll(_ r: ScrollViewProxy) { if let part { withAnimation(.smooth(duration: 0.3)) { r.scrollTo(part, anchor: .top) } } }
    private func look() async { info = talk.sid == nil ? .null : (try? await host.session(talk.sid!, "info")) ?? info }
    private func ask(_ m: String, _ p: JSON = [:]) { if let sid = talk.sid { Task { await center.attempt { try await host.session(sid, m, p) }; await look() } } }

    private func section(_ name: String, @ViewBuilder _ content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(name).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            content()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    private func line(_ name: String, _ value: String) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(name).foregroundStyle(.secondary)
            Spacer(minLength: 12)
            Text(verbatim: value).monospacedDigit().multilineTextAlignment(.trailing)
        }
    }
    private func small(_ name: String, _ action: @escaping () -> Void) -> some View { Button(name, action: action).buttonStyle(.plain).fontWeight(.semibold).hovers(.dim) }

    private var permissions: some View {
        section("Permissions") {
            ForEach(Mode.all, id: \.self) { m in
                Button { desk.set(mode: m) } label: {
                    HStack {
                        VStack(alignment: .leading, spacing: 1) { Text(Mode.name(m)); Text(Mode.about(m)).font(.caption).foregroundStyle(.secondary) }
                        Spacer()
                        if desk.mode == m { Image(systemName: "checkmark").fontWeight(.semibold) }
                    }
                    .padding(.horizontal, 8).padding(.vertical, 4).contentShape(.rect).hovers()
                }
                .buttonStyle(.plain).padding(.horizontal, -8).accessibilityAddTraits(desk.mode == m ? .isSelected : [])
            }
        }
    }

    private var context: some View {
        let c = info["context"], n = { (k: String) in c[k].number ?? 0 }, part = min(1, n("used") / max(1, n("limit")))
        return section("Context") {
            HStack { Text("\(Int((part * 100).rounded())) % full").fontWeight(.medium); Spacer(); Text("\(tokens(n("used"))) of \(tokens(n("limit")))").foregroundStyle(.secondary).monospacedDigit() }
            Bar(part: part)
            line("Conversation", tokens(n("messages")))
            line("Instructions and tools", tokens(n("system") + n("tools")))
            if n("mcp") > 0 { line("MCP servers", tokens(n("mcp"))) }
            line(c["mode"].string == "off" ? "Room" : "Until it is made shorter", tokens(max(0, (c["mode"].string == "off" ? n("limit") : n("trigger")) - n("used"))))
            HStack(spacing: 16) {
                small("Compact it now") { desk.compact() }.disabled(talk.state?.busy == true)
                small("When it is full…") { center.settings(.context) }
            }
            .padding(.top, 2)
        }
    }

    private var cost: some View {
        let u = info["usage"], n = { (k: String) in u[k].number ?? 0 }
        return section("Cost") {
            if info["priced"].bool || n("cost") > 0 { line("So far", money(n("cost"))) }
            line("Read", tokens(n("input") + n("cacheWrite")))
            line("Read again, for less", tokens(n("cacheRead")))
            line("Written", tokens(n("output")))
            line("Time at work", duration((info["workMs"].number ?? 0) / 1000))
            let by = info["byModel"].array
            if by.count > 1 { ForEach(Array(by.enumerated()), id: \.offset) { _, b in line((b["model"].string?.split(separator: "/").last.map(String.init) ?? "") + (["side": ", titles", "subagent": ", agents", "compact": ", summaries"][b["kind"].string ?? ""] ?? ""), (b["cost"].number ?? 0) > 0 ? money(b["cost"].number ?? 0) : tokens((b["input"].number ?? 0) + (b["output"].number ?? 0))) } }
            if !info["priced"].bool { Text("The prices of this model are not known.").font(.caption).foregroundStyle(.secondary) }
        }
    }

    @ViewBuilder private var agents: some View {
        let all = info["agents"].array
        section("Agents") {
            if all.isEmpty { Text("None yet. The agent starts others for work that can be done side by side; you can ask it to.").foregroundStyle(.secondary) }
            ForEach(all, id: \.self["id"].string) { a in
                Button { desk.panel = .agent(a["id"].string ?? "") } label: {
                    HStack(spacing: 8) {
                        if a["status"].string == "running" { ProgressView().controlSize(.mini) } else { Image(systemName: a["status"].string == "done" ? "checkmark" : "xmark").font(.caption).foregroundStyle(a["status"].string == "error" ? AnyShapeStyle(Color.bad) : AnyShapeStyle(.secondary)) }
                        Text(a["description"].string ?? "").lineLimit(1)
                        Spacer()
                        Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(.tertiary)
                    }
                    .padding(.horizontal, 8).frame(height: 28).contentShape(.rect).hovers()
                }
                .buttonStyle(.plain).padding(.horizontal, -8)
            }
            let kinds = info["kinds"].array
            if !kinds.isEmpty { Text("It can start: \(kinds.compactMap { $0["name"].string }.joined(separator: ", ")). More in .coding/agents.").font(.caption).foregroundStyle(.secondary) }
        }
    }

    @ViewBuilder private var commands: some View {
        let all = info["shells"].array
        if !all.isEmpty {
            section("Commands in the background") {
                ForEach(all, id: \.self["id"].string) { s in
                    let id = s["id"].string ?? ""
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 8) {
                            if s["running"].bool { ProgressView().controlSize(.mini) }
                            Text(verbatim: s["command"].string ?? "").font(.system(.footnote, design: .monospaced)).lineLimit(2)
                            Spacer(minLength: 4)
                            small(output[id] == nil ? "Output" : "Hide") {
                                if output.removeValue(forKey: id) != nil { return }
                                Task { if let sid = talk.sid, let r = await center.attempt({ try await host.session(sid, "shellOutput", ["id": .string(id)]) }) { output[id] = r["text"].string ?? "" } }
                            }
                            if s["running"].bool { small("Stop") { ask("killShell", ["id": .string(id)]) } }
                        }
                        if let o = output[id] { Code(text: o.isEmpty ? "Nothing yet" : String(o.suffix(6000))) }
                    }
                }
            }
        }
    }

    @ViewBuilder private var servers: some View {
        let all = info["mcp"].array
        if !all.isEmpty {
            section("MCP servers") {
                ForEach(all, id: \.self["name"].string) { m in
                    let state = m["state"].string ?? "", bad = state == "failed" || state == "needs-auth"
                    VStack(alignment: .leading, spacing: 3) {
                        HStack {
                            Text(verbatim: m["name"].string ?? "")
                            Spacer()
                            Text(state == "connected" ? "\(m["tools"].int ?? 0) tools" : state == "needs-auth" ? "wants a key" : state).foregroundStyle(bad ? AnyShapeStyle(Color.bad) : AnyShapeStyle(.secondary))
                        }
                        if let e = m["error"].string { Text(verbatim: e).font(.caption).foregroundStyle(.secondary).lineLimit(4) }
                        if bad {
                            HStack(spacing: 16) {
                                small("Connect again") { ask("mcpReconnect", ["name": m["name"]]) }
                                if let l = m["log"].string, FileManager.default.fileExists(atPath: l) { small("Open its log") { NSWorkspace.shared.open(URL(filePath: l)) } }
                            }
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder private var instructions: some View {
        if !files.isNull {
            section("Instructions") {
                Text("Files that the agent reads at the start of every chat.").font(.caption).foregroundStyle(.secondary)
                ForEach(files["loaded"].strings, id: \.self) { p in file(p, nicePath(p, home: host.home), "") }
                ForEach(files["more"].array.filter { !$0["exists"].bool }, id: \.self["path"].string) { f in file(f["path"].string ?? "", f["label"].string ?? "", "Create") }
            }
        }
    }
    private func file(_ path: String, _ name: String, _ make: String) -> some View {
        Button {
            Task {
                if !make.isEmpty { guard await center.attempt({ try await host.request("createInstructions", ["path": .string(path)]) }) != nil else { return } }
                opened = true
                NSWorkspace.shared.open(URL(filePath: path))
                files = (try? await host.request("instructions", ["cwd": .string(talk.folder)])) ?? files
            }
        } label: {
            HStack { Text(verbatim: name).lineLimit(1).truncationMode(.head); Spacer(); Text(make.isEmpty ? "Edit" : make).foregroundStyle(.secondary) }.padding(.horizontal, 8).frame(height: 28).contentShape(.rect).hovers()
        }
        .buttonStyle(.plain).padding(.horizontal, -8).help(path)
    }

    private var about: some View {
        section("About") {
            line("Folder", nicePath(talk.folder, home: host.home))
            if !info.isNull {
                line("Model", info["model"]["name"].string ?? "")
                line("Provider", info["model"]["provider"].string ?? "")
                if let a = info["model"]["address"].string, !a.isEmpty { line("Address", a) }
                line("Proxy", info["proxy"].string ?? "none")
                line("Messages from you", "\(info["prompts"].int ?? 0)")
                line("Name for other sessions", info["address"].string ?? "")
            }
            if let c = talk.chat { line("Chat", c) }
        }
    }
}

struct Bar: View {
    let part: Double
    var body: some View {
        GeometryReader { g in Capsule().fill(Color.ink.opacity(0.12)).overlay(alignment: .leading) { Capsule().fill(Color.ink).frame(width: max(4, g.size.width * min(1, part))) } }.frame(height: 5).accessibilityHidden(true)
    }
}
