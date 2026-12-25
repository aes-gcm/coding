// This Mac as the windows see it: its sessions and chats, and what can be asked of it. For the shared code it stands where the
// iPhone has the connection to a computer (ios/App/Core/Host.swift); here the other side is a process of our own.
import Foundation
import Observation

/// What a new session in a folder starts with: a project may have settings and commands of its own.
nonisolated struct FolderInfo: Equatable, Sendable {
    let path: String, model: String?, effort: String, mode: String, cycle: [String], git: Bool
    let commands: [Command]
    struct Command: Equatable, Sendable { let name: String, about: String, args: String }
    init(_ j: JSON) {
        (path, model, effort, mode, cycle, git) = (j["cwd"].string ?? "", j["model"].string, j["effort"].string ?? "high", j["mode"].string ?? "auto", j["modeCycle"].strings, j["git"].bool)
        commands = j["commands"].array.map { .init(name: $0["name"].string ?? "", about: $0["description"].string ?? "", args: $0["args"].string ?? "") }
    }
}

@Observable final class Host: Identifiable {
    enum Phase: Equatable { case connecting, ready, failed }
    struct Folders { let home: String, recent: [String] }
    struct Models { let all: [Model]; var current: String?, effort: String? }

    let id = "here"
    private(set) var phase = Phase.connecting
    /// Why it does not start.
    private(set) var error = ""
    private(set) var known = false
    private(set) var name = "this Mac"
    private(set) var version = ""
    private(set) var home = NSHomeDirectory()
    private(set) var sessions: [SessionSummary] = []
    private(set) var mirrors: [String: SessionMirror] = [:]
    private(set) var chats: [ChatSummary]?
    private(set) var chatsTotal = 0
    private(set) var removed: Set<String> = []
    private(set) var folders: Folders?
    private(set) var settings = Prefs(.null)
    private(set) var about: [String: FolderInfo] = [:]
    private(set) var phone: JSON = .null
    /// A newer coding was installed while the app runs.
    private(set) var updated: String?
    /// Why sessions ended that nobody closed.
    private(set) var ended: [String: String] = [:]

    @ObservationIgnored var onVoice: ((Int, String, Bool) -> Void)?
    @ObservationIgnored var onSessions: () -> Void = {}
    @ObservationIgnored var onAttention: (JSON) -> Void = { _ in }
    @ObservationIgnored var onJob: [Int: (JSON) -> Void] = [:]
    @ObservationIgnored private var early: [Int: [JSON]] = [:]
    @ObservationIgnored private var engine: EngineProcess?
    @ObservationIgnored private var next = 1
    @ObservationIgnored private var waiting: [Int: CheckedContinuation<JSON, any Error>] = [:]
    @ObservationIgnored private var watched: Set<String> = []
    @ObservationIgnored private var asking = false
    @ObservationIgnored private var askAgain = false
    @ObservationIgnored private var falls = 0
    @ObservationIgnored private var began = Date.distantPast
    @ObservationIgnored private var over = false

    private static let page = 100

    var models: Models? { settings.models.isEmpty ? nil : Models(all: settings.models, current: settings.model, effort: settings.effort) }
    /// Nothing is set up yet, in the terminal or here.
    var fresh: Bool { known && settings.models.isEmpty }

    // ---- the process -----------------------------------------------------------------------------------------------------

    func start() {
        guard engine == nil, !over else { return }
        do {
            let e = try EngineProcess(EngineProcess.argv())
            (engine, began) = (e, .now)
            Task { for await x in e.events where engine === e { took(x) } }
        } catch { (phase, self.error) = (.failed, error.localizedDescription) }
    }

    /// After it has failed several times in a row, by hand.
    func again() {
        (falls, phase, error) = (0, .connecting, "")
        start()
    }

    func stop() {
        over = true
        engine?.stop()
        engine = nil
    }

    private func took(_ e: EngineProcess.Event) {
        switch e {
        case .message(let j): message(j)
        case .ended(let words):
            engine = nil
            for w in waiting.values { w.resume(throwing: Failure("coding was interrupted. Try again.")) }
            waiting = [:]
            for f in onJob.values { f(["done": true, "error": "It was interrupted."]) }
            onJob = [:]
            guard !over else { return }
            // The windows stay, and so do the sessions: they are processes of their own.
            falls = Date.now.timeIntervalSince(began) > 30 ? 1 : falls + 1
            guard falls < 4 else {
                (phase, error) = (.failed, words.isEmpty ? "It ended again and again." : words)
                return
            }
            phase = .connecting
            Task {
                try? await Task.sleep(for: .milliseconds(300 * falls))
                start()
            }
        }
    }

    private func message(_ j: JSON) {
        switch j["t"].string {
        case "ready":
            let i = HostInfo(j["host"])
            (name, version) = (i.name, i.version)
            home = j["home"].string ?? home
            settings = Prefs(j["settings"])
            sessions = j["sessions"].array.compactMap(SessionSummary.init)
            (known, phase, error) = (true, .ready, "")
            for sid in watched { again(sid) }
            Task {
                await refreshChats()
                folders = (try? await request("folders")).map { Folders(home: $0["home"].string ?? "", recent: $0["recent"].strings) }
                phone = (try? await request("remote")) ?? .null
            }
        case "settings":
            settings = Prefs(j["settings"])
            // What a project adds to them is asked anew.
            about = [:]
        case "remote": phone = j["remote"]
        case "chats": Task { await refreshChats() }
        case "updated": updated = j["version"].string
        case "ended": if let sid = j["sid"].string, let why = j["why"].string { ended[sid] = why }
        case "attention": onAttention(j)
        case "trouble": Phone.shared.say(j["text"].string ?? "")
        case "job":
            guard let id = j["id"].int else { return }
            if let f = onJob[id] { f(j) } else { early[id, default: []].append(j) }
        default:
            guard let m = HostMessage(j) else { return }
            switch m {
            case .sessions(let s):
                if s != sessions { sessions = s }
                onSessions()
            case .session(let sid, let change):
                if let mirror = mirrors[sid] { if !mirror.apply(change) { again(sid) } } else if watched.contains(sid) { if let new = SessionMirror(change) { mirrors[sid] = new } else { again(sid) } }
            case .gone(let sid):
                watched.remove(sid)
                sessions.removeAll { $0.id == sid }
                onSessions()
            case .voice(let id, let text, let done): onVoice?(id, text, done)
            case .answer(let id, let r): waiting.removeValue(forKey: id)?.resume(with: r.mapError { $0 as any Error })
            case .locked, .ready: break
            }
        }
    }

    private func again(_ sid: String) {
        guard watched.contains(sid) else { return }
        Task { _ = try? await request("watch", ["sid": .string(sid)]) }
    }

    // ---- saying something -------------------------------------------------------------------------------------------------

    @discardableResult func request(_ m: String, _ p: JSON = [:], seconds: Double = 60) async throws -> JSON {
        guard phase == .ready, let engine else { throw Failure(phase == .failed ? "coding does not run: \(error)" : "One moment, coding is starting.") }
        let id = next
        next += 1
        let late = Task {
            try await Task.sleep(for: .seconds(seconds))
            waiting.removeValue(forKey: id)?.resume(throwing: Failure("There was no answer."))
        }
        defer { late.cancel() }
        return try await withCheckedThrowingContinuation { c in
            waiting[id] = c
            engine.send(["t": "req", "id": .number(Double(id)), "m": .string(m), "p": p])
        }
    }

    /// A request to one open session. A command of the user's own may take as long as it likes.
    @discardableResult func session(_ sid: String, _ m: String, _ p: JSON = [:]) async throws -> JSON {
        try await request("session", ["sid": .string(sid), "m": .string(m), "p": p], seconds: m == "shell" ? 3600 : 60)
    }

    /// Something that takes a while: `say` hears what it does. Throws when it fails; gives what it said last.
    func job(_ m: String, _ p: JSON = [:], say: @escaping (String) -> Void = { _ in }) async throws -> String {
        guard let id = try await request(m, p)["job"].int else { return "" }
        return try await withCheckedThrowingContinuation { c in
            var open = true
            let hear: (JSON) -> Void = { [weak self] j in
                guard open else { return }
                if !j["done"].bool { return say(j["text"].string ?? "") }
                open = false
                self?.onJob[id] = nil
                if let e = j["error"].string { c.resume(throwing: Failure(e)) } else { c.resume(returning: j["text"].string ?? "") }
            }
            onJob[id] = hear
            (early.removeValue(forKey: id) ?? []).forEach(hear)
        }
    }

    /// Change one setting, here and for the terminal.
    func set(_ path: String, _ value: JSON) { Task { await Phone.shared.attempt { try await request("set", ["path": .string(path), "value": value]) } } }

    // ---- sessions ------------------------------------------------------------------------------------------------------------

    func watch(_ sid: String) async throws {
        if watched.contains(sid), mirrors[sid] != nil { return }
        watched.insert(sid)
        do { try await request("watch", ["sid": .string(sid)]) } catch {
            watched.remove(sid)
            throw error
        }
        watched.insert(sid)
    }

    func unwatch(_ sid: String) {
        guard watched.remove(sid) != nil else { return }
        mirrors[sid] = nil
        if phase == .ready { Task { try? await request("unwatch", ["sid": .string(sid)]) } }
    }

    /// The session that has a chat now.
    func session(of chat: String) -> SessionSummary? { sessions.first { $0.chatId == chat } }

    // ---- chats -----------------------------------------------------------------------------------------------------------------

    /// All of them, a page at a time: they are on this Mac, and are grouped and searched here.
    func refreshChats() async {
        if asking { return askAgain = true }
        asking = true
        defer { asking = false }
        repeat {
            askAgain = false
            var all: [ChatSummary] = [], total = 0
            repeat {
                guard let r = try? await request("chats", ["limit": .number(Double(Self.page)), "offset": .number(Double(all.count))]) else { return }
                let page = r["chats"].array.compactMap(ChatSummary.init)
                total = r["total"].int ?? 0
                all = extended(all, page)
                if page.isEmpty { break }
            } while all.count < total
            if all != chats { chats = all }
            chatsTotal = all.count
        } while askAgain
    }

    func find(_ words: String) async -> [ChatSummary]? { (try? await request("chats", ["q": .string(words), "limit": 100]))?["chats"].array.compactMap(ChatSummary.init) }

    func deleteChat(_ id: String) async throws {
        try await request("delete", ["chat": .string(id)])
        removed.insert(id)
        chats?.removeAll { $0.id == id }
    }

    func lookAtPhone() async { if let r = try? await request("remote") { phone = r } }

    /// Start the engine anew, on the coding that is installed now. The sessions go on; each can be started again.
    func renew() {
        engine?.stop()
        engine = nil
        for w in waiting.values { w.resume(throwing: Failure("coding was started again.")) }
        (waiting, phase, updated) = ([:], .connecting, nil)
        start()
    }

    // ---- a new session ----------------------------------------------------------------------------------------------------------

    func prepare() async throws {
        let f = try await request("folders")
        folders = Folders(home: f["home"].string ?? "", recent: f["recent"].strings)
    }

    /// What a folder brings along.
    func look(into folder: String) async {
        guard !folder.isEmpty, about[folder] == nil, let j = try? await request("folder", ["cwd": .string(folder)]) else { return }
        about[folder] = FolderInfo(j)
    }

    func usualModel(in folder: String) -> String? { about[folder]?.model ?? settings.model }
    func usualEffort(in folder: String) -> String? { about[folder]?.effort ?? settings.effort }

    /// The settings remember it; this comes before their news.
    func chose(model: String = "", effort: String = "") {}
}
