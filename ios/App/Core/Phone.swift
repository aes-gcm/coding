// The whole app's state: linked computers, where the user is, and the way in (linking, Face ID). The counterpart in the
// page is web/src/app.ts.
import LocalAuthentication
import Network
import Observation
import UIKit

/// The two halves of the app: a chat with a model, and the computers.
nonisolated enum Half: String, Codable, CaseIterable { case chat = "Chat", code = "Code" }

enum Route: Hashable {
    case chat(Chat)
    case talk(Talk)
    case providers
    case voice
    case local
    case tools
    case keep
    case settings
    case computer(String)
    case link
}

/// A message that is being written: it stays while the app runs, and is never saved.
@Observable final class Draft {
    var text = ""
    var images: [Photo] = []
    var isEmpty: Bool { images.isEmpty && text.allSatisfy(\.isWhitespace) }

    /// Before what is written already.
    func putBack(_ m: Outgoing) {
        text = [m.text, text].filter { !$0.isEmpty }.joined(separator: "\n")
        images = m.images + images
    }
}

@Observable final class Phone {
    static let shared = Phone()
    let chats: Chats
    /// The folder that stays when the app is deleted, if there is one.
    let keep: Keep
    /// As on the computer (idleMinutes in src/remote/store.ts).
    private static let idle: TimeInterval = 15 * 60

    private(set) var hosts: [Host] = []
    var half = Half.chat {
        didSet {
            UserDefaults.standard.set(half.rawValue, forKey: "half")
            if half == .code, oldValue != .code, loaded { Task { await unlock(auto: true) } }
        }
    }
    var path: [Route] = [] { didSet { tellActive() } }
    /// The computer whose sessions and chats are shown.
    private(set) var chosen = ""
    private(set) var loaded = false
    private(set) var unlocking = false
    var error = ""
    private(set) var toast = ""
    /// Something to start with as soon as it is unlocked: from Siri, the Action button, or another app.
    private(set) var wanted: Wanted?

    enum Wanted { case chat, session(talk: Bool), files([URL]) }

    @ObservationIgnored private var vault: Vault?
    @ObservationIgnored private var drafts: [String: Draft] = [:]
    @ObservationIgnored private var toastTimer: Task<Void, Never>?
    @ObservationIgnored private var visible = true
    /// Last time the user had the app in front of them with a computer connected.
    @ObservationIgnored private var lastSeen = Date.now
    @ObservationIgnored private let network = NWPathMonitor()

    private init() {
        let test = Self.testFolder
        var say: (String) -> Void = { _ in }
        let support = test ?? .applicationSupportDirectory.appending(path: "coding", directoryHint: .isDirectory)
        keep = Keep(support: support, account: test.map(\.lastPathComponent) ?? "folder")
        chats = Chats(documents: test ?? .documentsDirectory, support: support, keep: keep) { say($0) }
        half = UserDefaults.standard.string(forKey: "half").flatMap(Half.init) ?? .chat
        say = { [weak self] in self?.say($0) }
    }

    /// Nothing is linked yet.
    var fresh: Bool { hosts.isEmpty }
    /// Something was unlocked and may be shown. Otherwise there is only the way in.
    var open: Bool { hosts.contains(where: \.known) }
    var here: Host? { host(chosen) ?? hosts.first }
    func host(_ id: String) -> Host? { hosts.first { $0.id == id } }
    func shows(_ t: Talk) -> Bool { path.contains(.talk(t)) }
    /// There is one screen.
    func showsElsewhere(_: Talk) -> Bool { false }

    func say(_ text: String) {
        toast = text
        toastTimer?.cancel()
        toastTimer = Task {
            try? await Task.sleep(for: .seconds(max(2.2, Double(text.count) * 0.06)))
            if !Task.isCancelled { toast = "" }
        }
    }

    /// Run something the user asked for; a failure is shown.
    @discardableResult func attempt<T>(_ f: () async throws -> T) async -> T? {
        do { return try await f() } catch {
            say(error.localizedDescription)
            return nil
        }
    }

    func draft(_ id: String) -> Draft {
        if let d = drafts[id] { return d }
        let d = Draft()
        drafts[id] = d
        return d
    }

    // ---- start and end ------------------------------------------------------------------------

    func start() async {
        // Like other apps of its kind, it opens with a chat to begin. What was open before is one step back.
        chats.local.start()
        await chats.load()
        let late = keep.root != nil && keep.behind
        if late { chats.folderIsBack() }
        Task { await findFolder() }
        if half == .chat, wanted == nil, path.isEmpty, !chats.sources.isEmpty { path = [.chat(Chat())] }
        while vault == nil {
            do { vault = try Vault(folder: Self.testFolder) } catch {
                // Started before the phone was unlocked for the first time, or while it is being locked.
                try? await Task.sleep(for: .milliseconds(500))
            }
        }
        vault!.saved = { [keep] in keep.seal("computers", $0) }
        takeHosts()
        if late { keepHosts() }
        loaded = true
        network.pathUpdateHandler = { [weak self] p in
            guard p.status == .satisfied else { return }
            Task { @MainActor in self?.wake() }
        }
        network.start(queue: .main)
        Task {
            while true {
                try? await Task.sleep(for: .seconds(20))
                guard visible else { continue }
                lockIfLeft()
                tellActive()
                // The relay answers this without waking up; without an answer the connection is made again.
                hosts.forEach { $0.wake(patience: .seconds(8)) }
            }
        }
        // Face ID only for the computers: a chat does not need them.
        if half == .code { await unlock(auto: true) }
    }

    private func takeHosts() {
        for h in vault?.hosts ?? [] where host(h.id) == nil { add(h) }
        chosen = vault?.chosen ?? ""
        if host(chosen) == nil { chosen = hosts.first?.id ?? "" }
    }

    /// The user has opened a folder of their own. What it holds comes back, and from now on everything is kept there.
    func keep(in folder: URL) async {
        await attempt {
            try keep.open(folder)
            let locked = keep.isLocked("services")
            let came = await chats.bringTogether(), had = hosts.count
            if let vault {
                if let d = keep.unseal("computers") { try? vault.restore(d) }
                takeHosts()
                keepHosts()
            }
            let n = [(came.chats, "chat"), (came.services, "service"), (hosts.count - had, "computer")].filter { $0.0 > 0 }.map { "\($0.0) \($0.1)\($0.0 == 1 ? "" : "s")" }
            say((n.isEmpty ? "Everything is kept there from now on" : "Back again: \(n.joined(separator: ", "))") + (locked ? ". The key of the services from before is gone: add them again." : ""))
        }
    }

    private func keepHosts() { if let vault, keep.root != nil { keep.seal("computers", vault.all) } }

    /// The folder was not there when it was needed. Mostly it comes by itself, and nobody has to know.
    private func findFolder() async {
        guard keep.chosen, keep.root == nil else { return }
        let told = keep.lost != nil
        if await keep.find() {
            chats.folderIsBack()
            keepHosts()
            if told { say("The folder \"\(Keep.name)\" is back") }
        } else if keep.lost != nil, !told, path.last != .keep { say("The folder \"\(Keep.name)\" cannot be opened. Open it again: Settings, Keep my data.") }
    }

    /// From now on everything goes with the app when it is deleted.
    func stopKeeping() async {
        chats.local.leave()
        say(await keep.stop() ? "Off. The folder is deleted, and everything is only in the app." : "Off. If the folder \"\(Keep.name)\" is still there, delete it in the Files app.")
    }

    /// Tests keep their things to themselves.
    private static var testFolder: URL? {
        #if DEBUG
        ProcessInfo.processInfo.environment["CODING_FOLDER"].map { URL(filePath: NSTemporaryDirectory()).appending(path: $0, directoryHint: .isDirectory) }
        #else
        nil
        #endif
    }

    private func wake() { if visible { hosts.forEach { $0.wake() } } }

    @discardableResult private func add(_ saved: SavedHost, link: Link? = nil) -> Host? {
        guard let key = try? vault?.key else { return nil }
        let h = Host(saved, key: key, link: link)
        h.onClear = { [weak self] in self?.forget(h.id) }
        hosts.append(h)
        h.connect()
        return h
    }

    /// Nothing that a locked computer told stays on a screen that lies under another one either.
    private func forget(_ id: String) {
        for case .talk(let t) in path where t.host.id == id { t.forget() }
    }

    /// Not after every panel of iOS that lies over the app for a moment: the one of Face ID is one of them, and would come
    /// again whenever it is closed.
    func came() {
        guard !visible else { return }
        visible = true
        let left = lockIfLeft()
        chats.saveRest()
        Task { await findFolder() }
        if !left { wake() }
        if half == .code { Task { await unlock(auto: true) } }
        tellActive()
    }

    func went() {
        lockIfLeft()
        chats.went()
        visible = false
        tellActive()
        // Long enough to look something up in another app without connecting again.
        grace?.end()
        grace = Grace()
    }

    @ObservationIgnored private var grace: Grace?
    private final class Grace {
        private var id = UIBackgroundTaskIdentifier.invalid
        init() {
            id = UIApplication.shared.beginBackgroundTask { MainActor.assumeIsolated { [weak self] in self?.end() } }
            Task {
                try? await Task.sleep(for: .seconds(25))
                end()
            }
        }
        func end() {
            guard id != .invalid else { return }
            UIApplication.shared.endBackgroundTask(id)
            id = .invalid
        }
    }

    /// Lock what the computer cannot lock itself: a phone that was away, or cut off, for as long as the computer allows
    /// one to be idle.
    @discardableResult private func lockIfLeft() -> Bool {
        let left = Date.now.timeIntervalSince(lastSeen) > Self.idle
        if left { lock() }
        if left || (visible && hosts.contains { $0.phase == .ready }) { lastSeen = .now }
        return left
    }

    func lock() { for h in hosts { h.lock() } }

    func tellActive() {
        var sid: (String, String)?
        if case .talk(let t) = path.last, let s = t.sid { sid = (t.host.id, s) }
        for h in hosts { h.active(visible, sid?.0 == h.id ? sid?.1 : nil) }
    }

    // ---- Face ID ----------------------------------------------------------------------------------

    /// Unlock every computer that is waiting, with one look. `auto`: nobody tapped, so a refusal is not shown.
    func unlock(auto: Bool = false) async {
        guard !unlocking, let vault else { return }
        unlocking = true
        error = ""
        defer { unlocking = false }
        await withTaskGroup { g in for h in hosts { g.addTask { await h.settled(.milliseconds(2500)) } } }
        let waiting = hosts.compactMap { h in h.phase == .locked ? h.binding.map { (h, $0) } : nil }
        guard !waiting.isEmpty else { return }
        let sites = Dictionary(grouping: waiting) { $0.0.saved.site }.map { (site: $0, bindings: $1.map(\.1)) }
        do {
            let signed = try await vault.sign(reason: "Unlock your computers", sites)
            // Connections made again meanwhile are not covered; the computer tells them apart.
            for (h, _) in waiting { if let i = sites.firstIndex(where: { $0.site == h.saved.site }) { h.unlock(signed[i]) } }
        } catch { if !Self.cancelled(error) { self.error = error.localizedDescription } }
    }

    /// The user closed the Face ID sheet, or went elsewhere: not an error to show.
    private static func cancelled(_ e: any Error) -> Bool { (e as? LAError)?.isCancel == true }

    // ---- linking --------------------------------------------------------------------------------------

    /// Link this phone to the computer that made `link`.
    func link(_ link: Link) async -> Bool {
        error = ""
        guard let vault else { return false }
        guard let site = link.site ?? hosts.first?.saved.site else {
            error = "This code has no address. Copy the whole address instead of the code alone."
            return false
        }
        let id = link.host.b64u
        let label = host(id)?.saved.label
        for old in hosts where old.id == id { old.stop() }
        hosts.removeAll { $0.id == id }
        guard let h = add(SavedHost(id: id, key: link.key.b64u, site: site, name: "Computer", label: label), link: link) else { return false }
        func fail(_ why: String) -> Bool {
            h.stop()
            hosts.removeAll { $0 === h }
            error = why
            return false
        }
        await h.settled(.seconds(12))
        guard h.phase == .locked, let binding = h.binding else {
            let why = switch h.phase {
            case .off: "The computer is not connected. Run on it: coding remote on"
            case .blocked: "This network is not allowed. Turn on your VPN and try again."
            case .offline: "There is no internet connection."
            default: "The computer cannot be reached."
            }
            return fail(h.error.isEmpty ? why : h.error)
        }
        do {
            let a = try await vault.sign(reason: "Link this phone", [(site, [binding])])
            let me = try vault.identity()
            h.link(name: "\(UIDevice.current.model) app", credentialId: me.credentialId, passkey: me.passkey, a[0])
        } catch {
            // The code was used up by connecting, so it cannot be tried again.
            return fail(Self.cancelled(error) ? "Face ID was cancelled. Make a new code on the computer: coding remote link" : error.localizedDescription)
        }
        for _ in 0 ..< 100 where h.phase == .locked && h.error.isEmpty { try? await Task.sleep(for: .milliseconds(100)) }
        guard h.phase == .ready else { return fail(h.error.isEmpty ? "The computer did not accept this phone." : h.error) }
        h.saved.name = h.info?.name ?? h.name
        guard await attempt({ try vault.save(hosts: hosts.map(\.saved)) }) != nil else { return fail("The computer could not be saved on this phone.") }
        choose(id)
        path = []
        say("Linked to \(h.name)")
        return true
    }

    /// Show this computer, now and the next time.
    func choose(_ id: String) {
        guard chosen != id, host(id) != nil else { return }
        chosen = id
        vault?.save(chosen: id)
    }

    func remove(_ h: Host) {
        h.stop()
        hosts.removeAll { $0 === h }
        try? vault?.save(hosts: hosts.map(\.saved))
        if chosen == h.id { chosen = hosts.first?.id ?? "" }
        path = []
    }

    /// Call a computer something else on this phone.
    func rename(_ h: Host, _ name: String) {
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(40)
        h.saved.label = n.isEmpty || n == (h.info?.name ?? h.saved.name) ? nil : String(n)
        try? vault?.save(hosts: hosts.map(\.saved))
    }

    // ---- coming from elsewhere ---------------------------------------------------------------------------

    func want(_ w: Wanted) {
        if case .files(let new) = w, case .files(let had) = wanted { wanted = .files(had + new) } else { wanted = w }
        // The way in first.
        if case .session = w, loaded { half = .code }
    }

    /// At once for a chat; for a session, once there is a computer to do it with.
    func takeWanted() {
        guard let w = wanted, loaded else { return }
        if case .files(let files) = w {
            // Into the conversation in front of the user, or a new one.
            let d: Draft
            switch path.last {
            case .talk(let t): d = draft(t.draftId)
            case .chat(let c): d = draft(c.id)
            default:
                if half == .chat { d = draft(newChat().id) } else {
                    guard let h = here, h.phase == .ready else { return }
                    d = draft(newSession(on: h).draftId)
                }
            }
            wanted = nil
            Task { for f in files { await take(f, into: d) } }
        } else if case .session(let talk) = w {
            half = .code
            guard let h = here, h.phase == .ready else { return }
            wanted = nil
            newSession(on: h, talk: talk)
        } else {
            wanted = nil
            newChat()
        }
    }

    @discardableResult func newChat() -> Chat {
        half = .chat
        let c = Chat()
        path = [.chat(c)]
        return c
    }

    @discardableResult func newSession(on h: Host, talk: Bool = false) -> Talk {
        half = .code
        let t = Talk(h, .new)
        t.talkAtOnce = talk
        path = [.talk(t)]
        return t
    }

    /// iOS puts a copy of the file into this app; it goes as soon as it was read.
    private func take(_ file: URL, into d: Draft) async {
        await attempt {
            // Only the copy: a file from elsewhere is its owner's.
            defer { if file.pathComponents.contains("Inbox"), file.path().contains(URL.homeDirectory.lastPathComponent) { try? FileManager.default.removeItem(at: file) } }
            try await d.add(file: file)
        }
    }
}
