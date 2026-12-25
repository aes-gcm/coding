// One conversation on the screen: a new one that is still being written, a saved chat, or an open session. The first two
// become the last one when their first message is sent, on the same screen and without a gap.
import Foundation
import ImageIO
import Observation
import UniformTypeIdentifiers

nonisolated struct Photo: Identifiable, Equatable, Sendable {
    let id = UUID()
    let jpeg: Data

    /// Made smaller here: the model sees no more, and it sends faster. Nothing but the picture is left: no place, no date.
    init(_ data: Data) throws {
        let options = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 1568] as CFDictionary
        let out = NSMutableData()
        guard let s = CGImageSourceCreateWithData(data as CFData, nil), let i = CGImageSourceCreateThumbnailAtIndex(s, 0, options),
              let d = CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil) else { throw Failure("This picture cannot be read.") }
        CGImageDestinationAddImage(d, i, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
        guard CGImageDestinationFinalize(d) else { throw Failure("This picture cannot be read.") }
        jpeg = out as Data
    }
}

nonisolated struct Outgoing: Equatable, Sendable {
    var text = ""
    var images: [Photo] = []
    var isEmpty: Bool { text.isEmpty && images.isEmpty }
    var json: [String: JSON] {
        ["text": .string(text), "images": .array(images.enumerated().map { ["mediaType": "image/jpeg", "data": .string($1.jpeg.base64EncodedString()), "name": .string("photo-\($0 + 1).jpg")] })]
    }
}

extension Draft {
    static let mostImages = 10

    func add(picture data: Data) async throws {
        guard images.count < Self.mostImages else { throw Failure("Up to \(Self.mostImages) photos fit in one message.") }
        images.append(try await Task.detached { try Photo(data) }.value)
    }

    /// A picture is attached, a text written out.
    func add(file: URL) async throws {
        let scoped = file.startAccessingSecurityScopedResource()
        defer { if scoped { file.stopAccessingSecurityScopedResource() } }
        let data = try await Task.detached { try Data(contentsOf: file, options: .mappedIfSafe) }.value
        if UTType(filenameExtension: file.pathExtension)?.conforms(to: .image) == true { return try await add(picture: data) }
        guard data.count <= 200_000, let t = String(data: data, encoding: .utf8) else { throw Failure("\(file.lastPathComponent) is not a picture or a short text.") }
        // A fence longer than any in the text.
        let longest = t.split { $0 != "`" }.map(\.count).max() ?? 0
        let fence = String(repeating: "`", count: max(3, longest + 1))
        text = joined(text, "\(file.lastPathComponent):\n\(fence)\n\(t.trimmingCharacters(in: .newlines))\n\(fence)\n")
    }
}

@Observable final class Talk: Hashable, Identifiable {
    enum Place: Equatable { case new, chat(String), session(String) }
    private(set) var place: Place
    private(set) var host: Host

    // A new one: where and with what it starts.
    var cwd = ""
    var model = ""
    var name = ""
    /// Empty: as it is set on the computer. One of the computer's words (src/core/types.ts).
    var effort = ""
    static let efforts = ["off", "low", "medium", "high", "xhigh", "max"]
    /// The microphone is on from the start.
    var talkAtOnce = false
    /// Under which name the message for a new one is kept while it is written: every window of a Mac has its own.
    @ObservationIgnored var written = "new"
    /// What else a new one is opened with: a Mac also chooses how much it may do without asking.
    var mode = ""

    /// A saved chat, as it was read.
    private struct Saved { var title: String, cwd: String, start: Int, entries: [Entry] }
    private var saved: Saved?
    /// What the list said about it.
    private var listed: ChatSummary?
    /// The chat of a session, to offer when it turns out to be closed.
    @ObservationIgnored private(set) var chatId: String?
    /// What is shown was not read from the saved chat, and is to be replaced by it.
    @ObservationIgnored private var stale = false

    /// Sent from here and not in the conversation yet, with the ids of the messages that were there before.
    private var sent: (message: Outgoing, before: Set<String>)?
    /// Sent while the agent was at work. The computer hands back only their words, so the photos are kept here.
    @ObservationIgnored private var waiting: [Outgoing] = []
    private(set) var opening = false
    /// Goes up with every message: the reader wants to see it.
    private(set) var sends = 0
    @ObservationIgnored private var loadingOlder = false

    init(_ host: Host, _ place: Place, listed: ChatSummary? = nil, chatId: String? = nil) { (self.host, self.place, self.listed, self.chatId) = (host, place, listed, chatId) }

    nonisolated static func == (a: Talk, b: Talk) -> Bool { a === b }
    nonisolated func hash(into h: inout Hasher) { h.combine(ObjectIdentifier(self)) }

    var sid: String? { if case .session(let s) = place { s } else { nil } }
    var isNew: Bool { place == .new }
    var draftId: String {
        switch place {
        case .new: written
        case .chat(let id): id
        case .session(let sid): sid
        }
    }

    var summary: SessionSummary? { sid.flatMap { s in host.sessions.first { $0.id == s } } }
    var mirror: SessionMirror? { sid.flatMap { host.mirrors[$0] } }
    var state: SessionState? { mirror?.state }
    var entries: [Entry] { mirror?.entries ?? saved?.entries ?? [] }
    /// There is something to show, even if it is an empty conversation.
    var here: Bool { mirror != nil || saved != nil || isNew }
    var hasOlder: Bool { (mirror?.start ?? saved?.start ?? 0) > 0 }
    /// The session was closed on the computer.
    var gone: Bool { sid != nil && host.phase == .ready && summary == nil }
    var ask: Ask? { host.phase == .ready && !gone ? state?.asks.first : nil }

    var title: String { state?.title ?? summary?.title ?? saved?.title ?? listed?.title ?? (isNew ? "New session" : "Chat") }
    var folder: String { state?.cwd ?? summary?.cwd ?? saved?.cwd ?? listed?.cwd ?? cwd }

    /// The message just sent, until the conversation has it.
    var echo: Outgoing? {
        guard let sent, !sent.message.isEmpty else { return nil }
        let arrived = mirror.map { m in m.entries.contains { $0.item.mine && !sent.before.contains($0.id) } || !m.state.queued.isEmpty } ?? false
        return arrived ? nil : sent.message
    }

    /// What it is doing, when nothing in the conversation shows it.
    var quietly: String? {
        guard let s = state, s.busy, s.asks.isEmpty, !entries.suffix(12).contains(where: \.item.going) else { return nil }
        return switch s.phase {
        case "compacting": "Compacting the conversation"
        case "retrying": "Trying again"
        case "running": "Working"
        default: "Thinking"
        }
    }

    func forget() {
        saved = nil
        sent = nil
        waiting = []
    }

    func move(to h: Host) {
        guard isNew, h !== host else { return }
        host = h
        // The other computer has other folders and models.
        (cwd, model, effort) = ("", "", "")
    }

    // ---- a new one ------------------------------------------------------------------------------

    var startFolder: String { cwd.isEmpty ? host.folders.map { $0.recent.first ?? $0.home } ?? "" : cwd }
    /// Empty: a computer with an older coding, which does not say it.
    var startEffort: String { effort.isEmpty ? host.usualEffort(in: startFolder) ?? "" : effort }
    var startModel: Model? {
        let usual = isNew ? host.usualModel(in: startFolder) : listed?.model
        let ref = model.isEmpty ? usual : model
        return host.models?.all.first { $0.id == ref } ?? (model.isEmpty && isNew ? host.models?.all.first : nil)
    }

    // ---- what is shown -----------------------------------------------------------------------------

    /// Get it, and keep it up to date for as long as it is on the screen.
    func load() async {
        guard host.phase == .ready else { return }
        switch place {
        case .new: await Phone.shared.attempt { try await host.prepare() }
        case .chat(let id):
            if host.models == nil { Task { try? await host.prepare() } }
            guard saved == nil || stale, let r = await Phone.shared.attempt({ try await host.request("chat", ["id": .string(id)]) }), host.known else { return }
            stale = false
            saved = Saved(title: r["title"].string ?? "Chat", cwd: r["cwd"].string ?? "", start: r["start"].int ?? 0, entries: r["items"].array.compactMap(Item.init).map(Entry.init))
        case .session(let sid):
            guard summary?.control != false else { return }
            // One that has only just started cannot be shown for a moment.
            for _ in 0 ..< 20 where !Task.isCancelled {
                if (try? await host.watch(sid)) != nil { return }
                try? await Task.sleep(for: .milliseconds(400))
            }
        }
    }

    func leave() { if let sid, !Phone.shared.showsElsewhere(self) { host.unwatch(sid) } }

    /// `before`: right before they are put in.
    func older(_ before: () -> Void) async {
        guard !loadingOlder, hasOlder, host.phase == .ready else { return }
        loadingOlder = true
        defer { loadingOlder = false }
        if let sid, let m = mirror {
            let epoch = m.epoch
            guard let r = try? await host.session(sid, "history", ["epoch": .string(epoch), "before": .number(Double(m.start))]), mirror === m, m.epoch == epoch else { return }
            before()
            m.prepend(start: r["start"].int ?? 0, items: r["items"].array.compactMap(Item.init))
        } else if case .chat(let id) = place, let start = saved?.start {
            guard let r = try? await host.request("chat", ["id": .string(id), "before": .number(Double(start))]), saved?.start == start else { return }
            before()
            saved?.entries.insert(contentsOf: r["items"].array.compactMap(Item.init).map(Entry.init), at: 0)
            saved?.start = r["start"].int ?? 0
        }
    }

    func detail(_ id: String) async throws -> Detail {
        if let sid { return Detail(try await host.session(sid, "detail", ["id": .string(id)])) }
        guard case .chat(let chat) = place else { throw Failure("No such entry.") }
        return Detail(try await host.request("chatDetail", ["id": .string(chat), "item": .string(id)]))
    }

    // ---- what is said ---------------------------------------------------------------------------------

    /// False: it did not get there, and belongs back into the field.
    func send(_ m: Outgoing) async -> Bool {
        sent = (m, Set(entries.filter(\.item.mine).map(\.id)))
        sends += 1
        guard let sid else { return await open(m) }
        let key = JSON.string(UUID().uuidString)
        let r = await Phone.shared.attempt { try await host.session(sid, "submit", .object(m.json.merging(["key": key]) { $1 })) }
        let ok = r != nil
        if r?["queued"].bool == true { waiting.append(m) }
        // It shows in the conversation from now on; or it does not at all (a command, for one).
        if ok { try? await Task.sleep(for: .milliseconds(1500)) }
        if sent?.message == m { sent = nil }
        return ok
    }

    /// Open a window on the computer, and go on in its session. An empty message only opens it.
    func open(_ m: Outgoing = .init()) async -> Bool {
        guard !opening else { return false }
        opening = true
        defer { opening = false }
        // How much it may think can be said only to an open session: then the message follows by itself.
        let later = !effort.isEmpty && !m.isEmpty
        var p = later ? [:] : m.json
        switch place {
        case .new:
            p["cwd"] = .string(startFolder)
            if !model.isEmpty { p["model"] = .string(model) }
            let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
            if !n.isEmpty { p["name"] = .string(n) }
            if !mode.isEmpty { p["mode"] = .string(mode) }
        case .chat(let id):
            p["chat"] = .string(id)
            if !model.isEmpty { p["model"] = .string(model) }
        case .session: return false
        }
        guard let r = await Phone.shared.attempt({ try await host.request("open", .object(p), seconds: 90) }), let sid = r["sid"].string else {
            sent = nil
            return false
        }
        host.chose(model: model, effort: effort)
        // With its conversation here already, one turns into the other without a gap.
        try? await host.watch(sid)
        for _ in 0 ..< 60 where host.mirrors[sid] == nil && host.phase == .ready { try? await Task.sleep(for: .milliseconds(50)) }
        // A model without this setting says so; it goes on as it is.
        if !effort.isEmpty { _ = try? await host.session(sid, "effort", ["effort": .string(effort)]) }
        if later {
            let key = JSON.string(UUID().uuidString)
            if await Phone.shared.attempt({ try await host.session(sid, "submit", .object(m.json.merging(["key": key]) { $1 })) }) == nil {
                // The window is open; what was written waits in its field.
                Phone.shared.draft(sid).putBack(m)
                sent = nil
            }
        }
        guard onScreen else {
            host.unwatch(sid)
            return true
        }
        if case .chat(let id) = place { chatId = id }
        place = .session(sid)
        Phone.shared.tellActive()
        Task {
            try? await Task.sleep(for: .milliseconds(1500))
            sent = nil
        }
        return true
    }

    private var onScreen: Bool { Phone.shared.shows(self) }

    /// Answer what the agent waits for.
    func answer(_ a: Ask, _ value: JSON) async -> Bool {
        guard let sid else { return false }
        return await Phone.shared.attempt { try await host.session(sid, "answer", ["id": .string(a.id), "value": value]) } != nil
    }

    /// Messages that were waiting, as one again, with their photos.
    private func handedBack(_ r: JSON) -> Outgoing? {
        let texts = r["queued"].strings
        defer { waiting = [] }
        guard !texts.isEmpty else { return nil }
        let images = texts.flatMap { t in waiting.first { $0.text == t }?.images ?? [] }
        return Outgoing(text: texts.filter { !$0.isEmpty }.joined(separator: "\n"), images: Array(images.prefix(Draft.mostImages)))
    }

    /// Stop the turn. Messages that were waiting come back into the field.
    func interrupt() async {
        guard let sid, let r = await Phone.shared.attempt({ try await host.session(sid, "interrupt") }) else { return }
        if let m = handedBack(r) { Phone.shared.draft(draftId).putBack(m) }
    }

    /// Take the waiting messages back into the field, and let the agent work on.
    func unqueue() async {
        guard let sid, let r = await Phone.shared.attempt({ try await host.session(sid, "unqueue") }) else { return }
        if let m = handedBack(r) { Phone.shared.draft(draftId).putBack(m) }
    }

    /// Do not wait for the agent's next step: stop it, and go on with the messages that were waiting.
    func sendNow() async {
        guard let sid, state?.queued.isEmpty == false, let r = await Phone.shared.attempt({ try await host.session(sid, "interrupt") }) else { return }
        guard let m = handedBack(r) else { return Phone.shared.say("The agent had just read it, and was stopped. Write something to go on.") }
        // What was running has to end first; otherwise the message would wait again.
        for _ in 0 ..< 200 where state?.busy == true && host.phase == .ready { try? await Task.sleep(for: .milliseconds(50)) }
        if await !send(m) { Phone.shared.draft(draftId).putBack(m) }
    }

    /// The same chat in the same window, on the version of coding that is installed now.
    func restart() async {
        guard let sid, let r = await Phone.shared.attempt({ try await host.request("restart", ["sid": .string(sid)], seconds: 90) }), let new = r["sid"].string else { return }
        place = .session(new)
    }

    /// The saved chat of a session that was closed.
    var savedChat: String? { state?.chatId ?? chatId }
    func showSavedChat() {
        guard let id = savedChat else { return }
        leave()
        place = .chat(id)
    }

    /// The chat goes on in another session: it was opened elsewhere, or anew. What is shown stays until that is there.
    func follow(_ sid: String) {
        hold()
        leave()
        place = .session(sid)
    }

    /// The session is over, and the conversation goes on as a saved chat, in its place.
    func settle() {
        guard let id = savedChat else { return }
        hold()
        leave()
        (place, sent) = (.chat(id), nil)
    }

    private func hold() {
        chatId = savedChat
        if let m = mirror {
            saved = Saved(title: m.state.title, cwd: m.state.cwd, start: 0, entries: m.entries)
            if let id = chatId { listed = ChatSummary(id: id, title: m.state.title, cwd: m.state.cwd, updated: Date.now.timeIntervalSince1970 * 1000, model: m.state.modelRef) }
        }
        stale = true
    }
}
