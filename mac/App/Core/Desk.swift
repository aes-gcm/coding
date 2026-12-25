// One window: the conversation in it, the panel beside it, and what is asked over it.
import AppKit
import Observation
import SwiftUI
import UniformTypeIdentifiers

/// The panel at the right.
enum Panel: Equatable {
    /// The steps that begin with this one.
    case steps(String)
    case agent(String)
    case changes
    case session(Part?)
    enum Part: String { case context, cost, agents, commands, servers, instructions, about }
}

struct GoingBack: Identifiable { let id = UUID(); var message: String? }

@Observable final class Desk: Identifiable {
    let id = UUID()
    private(set) var talk: Talk
    var panel: Panel?
    var picture: NSImage?
    var goingBack: GoingBack?
    var choosingModel = false
    var renaming: Renaming?
    var deleting: ChatSummary?
    var closing: SessionSummary?
    /// Goes up when the search shall be written into.
    var searches = 0
    @ObservationIgnored private(set) var used = Date.now
    @ObservationIgnored weak var window: NSWindow?
    @ObservationIgnored private(set) lazy var helper = Helper(self)

    struct Renaming: Identifiable { let id: String; var title: String }

    private var center: Center { .shared }
    private var host: Host { center.host }

    init(_ s: Seat = .init()) {
        let h = Center.shared.host
        if let sid = s.sid { talk = Talk(h, .session(sid), chatId: h.sessions.first { $0.id == sid }?.chatId) } else if let c = s.chat { talk = Talk(h, .chat(c), listed: h.chats?.first { $0.id == c }) } else { talk = Talk(h, .new) }
        if let f = s.folder { talk.cwd = f }
        talk.written = "new \(id)"
    }

    func use() { used = .now }

    /// What the message field writes into: the answer to a question, while there is one.
    var draft: Draft { center.draft(talk.ask.flatMap { a in a.inWords.map { _ in "ask-\(a.id)" } } ?? talk.draftId) }

    private func show(_ t: Talk) {
        guard t !== talk else { return }
        t.written = "new \(id)"
        talk = t
        (panel, goingBack, choosingModel) = (nil, nil, false)
        use()
    }

    // ---- going somewhere ------------------------------------------------------------------------------------------------------

    /// A new session: in the folder of what is shown now, unless another is named. What was being written for one stays.
    func new(in folder: String? = nil) {
        if talk.isNew {
            if let folder { talk.cwd = folder }
        } else {
            let t = Talk(host, .new)
            t.cwd = folder ?? talk.folder
            show(t)
        }
        helper.focus()
    }

    func open(session sid: String) {
        guard talk.sid != sid else { return }
        show(Talk(host, .session(sid), chatId: host.sessions.first { $0.id == sid }?.chatId))
    }

    func open(chat c: ChatSummary) {
        // One chat, one session: when it is open somewhere, that is what is shown.
        if let s = host.session(of: c.id) { return open(session: s.id) }
        if case .chat(let id) = talk.place, id == c.id { return }
        show(Talk(host, .chat(c.id), listed: c))
    }

    /// The sessions changed. A session that is gone turns into its saved chat, or into the session that has the chat now:
    /// a terminal took it over, or it was started again. One that fell over stays, and says why.
    func keepUp() {
        // A saved chat that is opened somewhere, perhaps in a terminal, is shown from there.
        if case .chat(let id) = talk.place, !talk.opening, let s = host.session(of: id) { return talk.follow(s.id) }
        guard let sid = talk.sid, talk.gone, !talk.opening else { return }
        if let chat = talk.chat, let s = host.session(of: chat) { return talk.follow(s.id) }
        guard host.ended[sid] == nil else { return }
        settle()
    }

    /// The conversation goes on as a saved chat; without a message in it there is nothing saved.
    func settle() {
        if talk.chat != nil, talk.entries.contains(where: \.item.mine) { talk.settle() } else if talk.sid != nil {
            let t = Talk(host, .new)
            t.cwd = talk.folder
            show(t)
        }
    }

    /// What was shown does not exist any more.
    func leave(chat: String) { if talk.chat == chat { let t = Talk(host, .new); t.cwd = talk.folder; show(t) } }

    // ---- what can be done with it ------------------------------------------------------------------------------------------------

    private func ask(_ m: String, _ p: JSON = [:]) async -> JSON? {
        guard let sid = talk.sid else { return nil }
        return await center.attempt { try await host.session(sid, m, p) }
    }

    /// Requests that need an open session: a saved chat is opened first.
    private func session() async -> String? {
        if case .chat = talk.place { _ = await talk.open() }
        return talk.sid
    }

    func set(mode: String) {
        if talk.isNew { talk.mode = mode } else { Task { if await session() != nil { _ = await ask("mode", ["mode": .string(mode)]) } } }
    }
    var mode: String { talk.state?.mode ?? (talk.mode.isEmpty ? host.about[talk.startFolder]?.mode ?? host.settings.mode : talk.mode) }

    func nextMode() {
        let c = host.settings.cycle.isEmpty ? ["auto", "ask", "plan"] : host.settings.cycle
        let m = c[((c.firstIndex(of: mode) ?? -1) + 1) % c.count]
        set(mode: m)
        center.say("\(Mode.name(m)): \(Mode.about(m).prefix(1).lowercased() + Mode.about(m).dropFirst())")
    }

    func set(model: String) {
        guard let sid = talk.sid else { return talk.model = model }
        Task { await center.attempt { try await host.session(sid, "model", ["ref": .string(model)]) } }
    }
    func set(effort: String) {
        guard let sid = talk.sid else { return talk.effort = effort }
        Task { await center.attempt { try await host.session(sid, "effort", ["effort": .string(effort)]) } }
    }

    func compact(_ words: String = "") {
        Task {
            guard await session() != nil else { return }
            _ = await ask("compact", words.isEmpty ? [:] : ["instructions": .string(words)])
        }
    }

    func fork() {
        Task {
            if case .chat(let id) = talk.place {
                guard let r = await center.attempt({ try await host.request("open", ["chat": .string(id), "fork": true]) }), let sid = r["sid"].string else { return }
                open(session: sid)
            } else if await ask("fork") == nil { return }
            center.say("This is a copy now. The original chat is unchanged.")
        }
    }

    func rename(_ title: String, chat: String) {
        Task {
            if talk.chat == chat, talk.sid != nil { _ = await ask("rename", ["title": .string(title)]) } else { await center.attempt { try await host.request("rename", ["chat": .string(chat), "title": .string(title)]) } }
            await host.refreshChats()
        }
    }
    func beginRenaming() { if let c = talk.chat { renaming = .init(id: c, title: talk.title) } }

    func export() {
        Task {
            let p: JSON?
            if case .chat(let id) = talk.place { p = await center.attempt { try await host.request("export", ["chat": .string(id)]) } } else { p = await ask("export") }
            guard let p, let text = p["text"].string else { return }
            let panel = NSSavePanel()
            panel.nameFieldStringValue = p["name"].string ?? "chat.md"
            panel.directoryURL = URL(filePath: talk.folder)
            panel.allowedContentTypes = [UTType(filenameExtension: "md") ?? .plainText]
            guard panel.runModal() == .OK, let u = panel.url else { return }
            await center.attempt {
                try Data(text.utf8).write(to: u, options: .atomic)
                center.say("Exported to \(u.lastPathComponent)")
            }
        }
    }

    var lastAnswer: String? { talk.entries.last { $0.kind == .assistant && !$0.item.text.isEmpty }?.item.text }
    func copyLast() { if let t = lastAnswer { copy(t) } else { center.say("There is no answer to copy yet") } }

    func showInFinder() { NSWorkspace.shared.selectFile(nil, inFileViewerRootedAtPath: talk.folder) }

    /// The chat goes on in a terminal window, and this window shows it there.
    func goOnInTerminal() {
        let chat = talk.chat, saved = talk.entries.contains(where: \.item.mine)
        Task { await center.attempt { try await host.request("terminal", saved && chat != nil ? ["chat": .string(chat!)] : ["cwd": .string(talk.folder.isEmpty ? talk.startFolder : talk.folder)]) } }
    }

    /// A session of a terminal goes on here.
    func bringHere() {
        guard let sid = talk.sid else { return }
        Task { if let new = await center.attempt({ try await host.request("here", ["sid": .string(sid)], seconds: 90) })?["sid"].string { talk.follow(new) } }
    }

    func restart() {
        guard let sid = talk.sid else { return }
        Task {
            guard let new = await center.attempt({ try await host.request("restart", ["sid": .string(sid)], seconds: 90) })?["sid"].string else { return }
            talk.follow(new)
            center.say("Restarted")
        }
    }

    func close(_ s: SessionSummary) {
        Task {
            await center.attempt { try await host.request("close", ["sid": .string(s.id)]) }
            await host.refreshChats()
        }
    }

    func delete(_ c: ChatSummary) {
        Task {
            guard await center.attempt({ try await host.deleteChat(c.id) }) != nil else { return }
            center.desks.forEach { $0.leave(chat: c.id) }
        }
    }

    /// Words for the agent that stand behind a command.
    func task(_ name: String, _ args: String = "") {
        Task {
            guard let text = await center.attempt({ try await host.request("task", ["cwd": .string(talk.isNew ? talk.startFolder : talk.folder), "name": .string(name), "args": .string(args)]) })?["text"].string else { return }
            if await !talk.send(.init(text: text)) { center.draft(talk.draftId).putBack(.init(text: text)) }
        }
    }

    /// `!command`. A new session opens for it, and a saved chat as well.
    func shell(_ command: String) {
        Task {
            if talk.sid == nil { guard await talk.open() else { return } }
            guard let sid = talk.sid else { return }
            await center.attempt { try await host.session(sid, "shell", ["command": .string(command)]) }
        }
    }

    func chooseFolder() {
        let p = NSOpenPanel()
        (p.canChooseDirectories, p.canChooseFiles, p.canCreateDirectories) = (true, false, true)
        p.prompt = "Open"
        p.message = "The agent works in this folder."
        let now = talk.isNew ? talk.startFolder : talk.folder
        if !now.isEmpty { p.directoryURL = URL(filePath: now) }
        if p.runModal() == .OK, let u = p.url { new(in: u.path(percentEncoded: false).trimmedSlash) }
    }

    /// Dropped into the window: a folder is where to work, a picture is seen, and of a file the agent gets the name.
    func take(_ urls: [URL]) {
        let folders = urls.filter(\.hasDirectoryPath)
        if talk.isNew, urls.count == 1, let f = folders.first { return new(in: f.path(percentEncoded: false).trimmedSlash) }
        helper.attach(urls)
    }
}

extension String {
    /// A path without the slash that URLs put behind folders.
    var trimmedSlash: String { count > 1 && hasSuffix("/") ? String(dropLast()) : self }
}

extension Talk {
    /// The chat behind it, open or saved. A session that has only just begun has none that could be found again.
    var chat: String? {
        if case .chat(let id) = place { return id }
        return isNew ? nil : savedChat ?? summary?.chatId
    }
}
