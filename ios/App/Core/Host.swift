// The connection to one computer and what it has told. It connects again by itself, and needs Face ID again only when
// the computer says so. The counterpart in the page is web/src/host.ts.
import Foundation
import Observation

@Observable final class Host: Identifiable {
    enum Phase {
        case connecting
        /// The relay answers; the computer is off or asleep.
        case off
        case locked, ready
        /// No way to the relay: no network, or an address that is not on its list.
        case offline, blocked
        /// The computer no longer knows this phone, or the code was used.
        case refused
    }

    struct Folders { let home: String, recent: [String] }
    struct Models { let all: [Model]; var current: String?, effort: String? }

    let id: String
    var saved: SavedHost
    private(set) var phase = Phase.connecting
    private(set) var error = ""
    private(set) var info: HostInfo?
    private(set) var device = "This phone"
    /// Unlocked, and nothing of it forgotten yet: what follows can be shown, also while it connects again.
    private(set) var known = false
    /// Not connected for longer than a moment.
    private(set) var slow = false
    private(set) var sessions: [SessionSummary] = []
    private(set) var mirrors: [String: SessionMirror] = [:]
    private(set) var chats: [ChatSummary]?
    private(set) var chatsTotal = 0
    /// Deleted from here. An answer that was on its way may still name them.
    private(set) var removed: Set<String> = []
    private(set) var folders: Folders?
    private(set) var models: Models?

    /// Everything it told has just been forgotten.
    @ObservationIgnored var onClear: () -> Void = {}
    @ObservationIgnored var onVoice: ((Int, String, Bool) -> Void)?
    @ObservationIgnored private(set) var binding: Data?
    @ObservationIgnored private let key: Handshake.Key
    @ObservationIgnored private var link: Link?
    @ObservationIgnored private var wire: Wire?
    @ObservationIgnored private var ticket = ""
    @ObservationIgnored private var tries = 0
    @ObservationIgnored private var next = 1
    @ObservationIgnored private var waiting: [Int: CheckedContinuation<JSON, any Error>] = [:]
    @ObservationIgnored private var watched: Set<String> = []
    @ObservationIgnored private var stopped = false
    @ObservationIgnored private var retry: Task<Void, Never>?
    @ObservationIgnored private var slowly: Task<Void, Never>?
    @ObservationIgnored private var pong: Task<Void, Never>?
    @ObservationIgnored private var asking = false
    @ObservationIgnored private var askAgain = false

    private static let page = 40

    init(_ saved: SavedHost, key: Handshake.Key, link: Link? = nil) { (id, self.saved, self.key, self.link) = (saved.id, saved, key, link) }

    var name: String { saved.label ?? info?.name ?? saved.name }

    private func set(_ p: Phase, _ error: String = "") {
        phase = p
        self.error = error
        if p == .ready || p == .locked {
            slowly?.cancel()
            slowly = nil
            slow = false
        } else if !slow, slowly == nil {
            slowly = Task {
                try? await Task.sleep(for: .milliseconds(900))
                guard !Task.isCancelled else { return }
                slowly = nil
                slow = true
            }
        }
    }

    /// Until the connection has got somewhere, or for a while.
    func settled(_ limit: Duration) async {
        let end = ContinuousClock.now + limit
        while phase == .connecting, ContinuousClock.now < end { try? await Task.sleep(for: .milliseconds(40)) }
    }

    // ---- the connection ------------------------------------------------------------------

    func connect() {
        guard !stopped, wire == nil, let host = Data(b64u: saved.id), let hostKey = Data(b64u: saved.key) else { return }
        retry?.cancel()
        let w = Wire(site: saved.site, host: host, hostKey: hostKey, key: key, link: link)
        wire = w
        Task.detached { await w.run() }
        Task {
            for await e in w.events where wire === w { took(e) }
        }
    }

    private func took(_ e: Wire.Event) {
        switch e {
        case .heard:
            pong?.cancel()
            pong = nil
        case .computer(let on):
            hangUp()
            tries = 0
            if !on { set(.off) } else if phase != .ready { set(.connecting) }
        case .established(let b): binding = b
        case .message(let m): message(m)
        case .refused(let why):
            if why == .busy { return drop() }
            stopped = true
            close()
            let words = switch why {
            case .unknownLink: "This code was used already or has run out. Make a new one on the computer: coding remote link"
            case .version: "The computer runs another version of coding. Update both."
            case .unknownDevice: "This phone was removed on the computer."
            default: "The computer refused the connection."
            }
            set(.refused, words)
        case .broken: drop()
        case .closed(let opened): lost(opened)
        }
    }

    private func message(_ m: HostMessage) {
        switch m {
        case .locked(let host, let why):
            info = host
            // A break was short enough: the computer still takes the ticket.
            if !ticket.isEmpty {
                let t = ticket
                ticket = ""
                if why == nil { return tell(["t": "resume", "ticket": .string(t)]) }
            }
            clear()
            set(.locked, why.map { ["locked", "idle"].contains($0) ? "" : $0 } ?? "")
        case .ready(let ticket, let host, let device, let sessions):
            self.ticket = ticket
            info = host
            self.device = device
            self.sessions = sessions
            if link != nil, let wire { Task { await wire.linked() } }
            link = nil
            known = true
            set(.ready)
            // What was being watched may have gone on without us.
            for sid in watched { again(sid) }
        case .sessions(let s): if s != sessions { sessions = s }
        case .session(let sid, let change):
            if let mirror = mirrors[sid] {
                if !mirror.apply(change) { again(sid) }
            } else if watched.contains(sid) {
                if let new = SessionMirror(change) { mirrors[sid] = new } else { again(sid) }
            }
        case .gone(let sid):
            watched.remove(sid)
            sessions.removeAll { $0.id == sid }
        case .voice(let id, let text, let done): onVoice?(id, text, done)
        case .answer(let id, let r): waiting.removeValue(forKey: id)?.resume(with: r.mapError { $0 as any Error })
        }
    }

    private func again(_ sid: String) {
        guard watched.contains(sid) else { return }
        Task { _ = try? await request("watch", ["sid": .string(sid)]) }
    }

    private func tell(_ m: JSON) {
        guard let wire else { return }
        // One after another, in the order they are said.
        let before = telling
        telling = Task {
            await before?.value
            await wire.send(m)
        }
    }
    @ObservationIgnored private var telling: Task<Void, Never>?

    /// The encrypted connection is over; the socket may stay.
    private func hangUp() {
        binding = nil
        for w in waiting.values { w.resume(throwing: Failure("The connection was lost.")) }
        waiting = [:]
    }

    private func close() {
        pong?.cancel()
        pong = nil
        hangUp()
        let w = wire
        wire = nil
        Task { await w?.close() }
    }

    private func drop() {
        close()
        lost(true)
    }

    private func lost(_ opened: Bool) {
        close()
        guard !stopped else { return }
        let wait = min(0.5 * pow(2, Double(tries)), 20)
        tries += 1
        retry = Task {
            // The relay does not say why it refuses. The page itself tells an address that is not allowed from no network.
            var why = Phase.connecting
            if !opened {
                var r = URLRequest(url: saved.site.appending(path: "manifest.webmanifest"), cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 10)
                r.httpMethod = "HEAD"
                do { why = ((try await URLSession.shared.data(for: r)).1 as? HTTPURLResponse)?.statusCode == 200 ? .connecting : .blocked } catch { why = .offline }
            }
            guard !Task.isCancelled else { return }
            set(why)
            try? await Task.sleep(for: .seconds(wait))
            if !Task.isCancelled { connect() }
        }
    }

    /// Back on the screen, or on another network: a connection may be dead without saying so.
    func wake(patience: Duration = .milliseconds(2500)) {
        guard !stopped else { return }
        tries = 0
        guard let wire else { return connect() }
        guard pong == nil else { return }
        pong = Task {
            await wire.ping()
            try? await Task.sleep(for: patience)
            if !Task.isCancelled { drop() }
        }
    }

    func stop() {
        stopped = true
        retry?.cancel()
        slowly?.cancel()
        ticket = ""
        clear()
        close()
    }

    /// Nothing of a computer stays in the app while it is locked.
    private func clear() {
        known = false
        mirrors = [:]
        sessions = []
        chats = nil
        chatsTotal = 0
        removed = []
        folders = nil
        models = nil
        onClear()
    }

    /// Forget the unlock, here and now.
    func lock() {
        guard !stopped else { return }
        ticket = ""
        clear()
        phase = .connecting
        close()
        connect()
    }

    // ---- saying something -------------------------------------------------------------------

    func unlock(_ a: Assertion) { tell(["t": "unlock", "assertion": a.json]) }

    func link(name: String, credentialId: String, passkey: String, _ a: Assertion) {
        tell(["t": "link", "name": .string(name), "credentialId": .string(credentialId), "passkey": .string(passkey), "assertion": a.json])
    }

    func active(_ visible: Bool, _ sid: String?) {
        guard phase == .ready else { return }
        tell(.object(["t": "active", "visible": .bool(visible)].merging(sid.map { ["sid": .string($0)] } ?? [:]) { $1 }))
    }

    @discardableResult func request(_ m: String, _ p: JSON = [:], seconds: Double = 60) async throws -> JSON {
        guard phase == .ready, wire != nil else { throw Failure(phase == .off ? "\(name) is off or asleep." : "Not connected right now.") }
        let id = next
        next += 1
        let late = Task {
            try await Task.sleep(for: .seconds(seconds))
            waiting.removeValue(forKey: id)?.resume(throwing: Failure("The computer did not answer."))
        }
        defer { late.cancel() }
        return try await withCheckedThrowingContinuation { c in
            waiting[id] = c
            tell(["t": "req", "id": .number(Double(id)), "m": .string(m), "p": p])
        }
    }

    /// A request to one open session.
    @discardableResult func session(_ sid: String, _ m: String, _ p: JSON = [:]) async throws -> JSON {
        try await request("session", ["sid": .string(sid), "m": .string(m), "p": p])
    }

    // ---- sessions ------------------------------------------------------------------------------

    func watch(_ sid: String) async throws {
        if watched.contains(sid), mirrors[sid] != nil { return }
        watched.insert(sid)
        if phase == .ready { try await request("watch", ["sid": .string(sid)]) }
    }

    func unwatch(_ sid: String) {
        guard watched.remove(sid) != nil else { return }
        mirrors[sid]?.trim(to: 60)
        if phase == .ready { Task { try? await request("unwatch", ["sid": .string(sid)]) } }
    }

    // ---- chats -----------------------------------------------------------------------------------

    /// Ask for the newest chats again. What is shown stays until the answer is here.
    func refreshChats() async {
        if asking { return askAgain = true }
        repeat {
            askAgain = false
            asking = true
            let r = try? await request("chats", ["limit": .number(Double(Self.page))])
            asking = false
            if let r, known {
                let total = r["total"].int ?? 0
                let new = refreshed(chats ?? [], r["chats"].array.compactMap(ChatSummary.init), total: total)
                if new != chats { chats = new }
                chatsTotal = total
            }
        } while askAgain && phase == .ready
    }

    func moreChats() async {
        guard !asking, let had = chats, had.count < chatsTotal else { return }
        asking = true
        let r = try? await request("chats", ["limit": .number(Double(Self.page)), "offset": .number(Double(had.count))])
        asking = false
        guard let r, let now = chats else { return }
        let page = r["chats"].array.compactMap(ChatSummary.init)
        // Nothing new although there should be: the list has moved on; the next refresh sets it right.
        chatsTotal = page.isEmpty ? now.count : r["total"].int ?? 0
        chats = extended(now, page)
    }

    func find(_ words: String) async -> [ChatSummary]? {
        (try? await request("chats", ["q": .string(words), "limit": 60]))?["chats"].array.compactMap(ChatSummary.init)
    }

    func deleteChat(_ id: String) async throws {
        try await request("delete", ["chat": .string(id)])
        removed.insert(id)
        if let i = chats?.firstIndex(where: { $0.id == id }) {
            chats?.remove(at: i)
            chatsTotal -= 1
        }
    }

    /// What a new session can be started with; asked ahead, so that the screen for it is complete when it opens.
    func prepare() async throws {
        async let f = request("folders")
        async let m = request("models")
        let (folders, models) = try await (f, m)
        guard known else { return }
        self.folders = Folders(home: folders["home"].string ?? "", recent: folders["recent"].strings)
        self.models = Models(all: models["models"].array.compactMap(Model.init), current: models["current"].string, effort: models["effort"].string)
    }

    func usualModel(in _: String) -> String? { models?.current }
    func usualEffort(in _: String) -> String? { models?.effort }

    /// The computer starts the next session with what was chosen last; the screen for it says so at once.
    func chose(model: String = "", effort: String = "") {
        if !model.isEmpty { models?.current = model }
        if !effort.isEmpty, models?.effort != nil { models?.effort = effort }
    }
}
