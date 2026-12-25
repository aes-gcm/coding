// What all windows share: the engine, the drafts, and what is said at the top of the screen. The shared code calls it Phone.
import AppKit
import Observation
import SwiftUI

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

@Observable final class Center {
    static let shared = Center()
    let host = Host()
    private(set) var desks: [Desk] = []
    /// The one that the menus are about: its window is in front, and not that of the settings.
    var active: Desk?
    private(set) var toast = ""
    /// The page of the settings that is open.
    var page = SettingsPage.general
    @ObservationIgnored private var drafts: [String: Draft] = [:]
    @ObservationIgnored private var toastTimer: Task<Void, Never>?
    /// How SwiftUI opens windows; every window that comes brings it along.
    @ObservationIgnored var openWindow: OpenWindowAction?
    /// Folders that were dropped on the icon before there was a window.
    @ObservationIgnored var wanted: [String] = []

    private init() {
        host.onSessions = { [weak self] in
            guard let self else { return }
            desks.forEach { $0.keepUp() }
            Notices.shared.count(host.sessions.count { !$0.asks.isEmpty })
        }
        host.onAttention = { Notices.shared.tell($0) }
    }

    var microphone: String { host.settings["voice.device"].string ?? "" }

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

    // ---- windows -----------------------------------------------------------------------------------------------------------

    /// The window that was used last.
    var front: Desk? { desks.max { $0.used < $1.used } }

    func add(_ d: Desk) { if !desks.contains(where: { $0 === d }) { desks.append(d) } }
    func remove(_ d: Desk) { desks.removeAll { $0 === d } }

    func shows(_ t: Talk) -> Bool { desks.contains { $0.talk === t } }
    /// The same session in another window.
    func showsElsewhere(_ t: Talk) -> Bool { desks.contains { $0.talk !== t && $0.talk.sid != nil && $0.talk.sid == t.sid } }
    func tellActive() {}
    func look(at image: NSImage) { front?.picture = image }

    /// Settings, at one page.
    func settings(_ p: SettingsPage) {
        page = p
        openWindow?(id: "settings")
    }

    /// In the window that shows it already, or in the one in front.
    func show(session sid: String) {
        NSApp.activate()
        let d = desks.first { $0.talk.sid == sid } ?? front
        guard let d else { return seat(.init(sid: sid)) }
        d.window?.makeKeyAndOrderFront(nil)
        d.open(session: sid)
    }

    func seat(_ s: Seat) { openWindow?(id: "main", value: s) }

    /// A folder from the Finder: a new session in it.
    func open(folder: String) {
        guard let d = front else {
            if openWindow == nil { wanted.append(folder) } else { seat(.init(folder: folder)) }
            return
        }
        d.window?.makeKeyAndOrderFront(nil)
        d.new(in: folder)
    }

    /// Agents that would stop with the app.
    var working: [SessionSummary] { host.sessions.filter { $0.inWindow && ($0.busy || !$0.asks.isEmpty) } }
}

/// What a window shows when it opens. Only ids: SwiftUI hands them around.
nonisolated struct Seat: Codable, Hashable, Sendable {
    var id = UUID()
    var sid: String?
    var chat: String?
    var folder: String?
}
