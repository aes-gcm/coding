// What the user is told when no window of ours is in front: an agent waits for an answer, or is done. A click opens the
// session. How many wait is also a number on the icon.
import AppKit
import UserNotifications

final class Notices: NSObject, UNUserNotificationCenterDelegate {
    static let shared = Notices()
    /// Nothing is asked of macOS in tests.
    private let quiet = ProcessInfo.processInfo.environment["CODING_QUIET"] != nil || ProcessInfo.processInfo.environment["CODING_UNIT_TESTS"] != nil
    /// Tests look here.
    private(set) var told: [(title: String, text: String, sid: String)] = []
    private lazy var center = UNUserNotificationCenter.current()

    func start() { if !quiet { center.delegate = self } }

    func count(_ n: Int) { NSApp.dockTile.badgeLabel = n > 0 ? "\(n)" : nil }

    static func words(_ a: JSON) -> (title: String, text: String)? {
        let said = (a["text"].string ?? "").replacing(/[*_`#>]+/, with: "").replacing(/\s+/, with: " ").trimmingCharacters(in: .whitespaces)
        let what: String
        switch a["kind"].string {
        case "ask": what = ["permission": "Needs your permission", "question": "Has a question", "plan": "Has a plan to approve"][a["what"].string ?? ""] ?? "Waits for you"
        case "done":
            // A quick answer needs no notification.
            guard (a["ms"].number ?? 0) >= 15000 else { return nil }
            what = "Finished"
        case "failed": what = "Stopped with an error"
        default: return nil
        }
        let title = a["title"].string ?? ""
        return (title.isEmpty || title == "New chat" ? "coding" : title, said.isEmpty ? what : "\(what): \(said.prefix(300))")
    }

    func tell(_ a: JSON) {
        guard Phone.shared.host.settings.notices, let sid = a["sid"].string, let w = Self.words(a) else { return }
        // Somebody looks at it.
        if NSApp.isActive, let d = Phone.shared.front, d.talk.sid == sid, d.window?.isKeyWindow == true { return }
        told.append((w.title, w.text, sid))
        guard !quiet else { return }
        Task {
            guard (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) == true else { return }
            let c = UNMutableNotificationContent()
            (c.title, c.body, c.sound, c.threadIdentifier, c.userInfo) = (w.title, w.text, .default, sid, ["sid": sid])
            // One per session: the newest is the one that matters.
            try? await center.add(.init(identifier: sid, content: c, trigger: nil))
        }
    }

    /// It was looked at.
    func seen(_ sid: String) { if !quiet { center.removeDeliveredNotifications(withIdentifiers: [sid]) } }

    nonisolated func userNotificationCenter(_: UNUserNotificationCenter, didReceive r: UNNotificationResponse) async {
        let sid = r.notification.request.content.userInfo["sid"] as? String
        await MainActor.run { if let sid { Phone.shared.show(session: sid) } }
    }
    nonisolated func userNotificationCenter(_: UNUserNotificationCenter, willPresent _: UNNotification) async -> UNNotificationPresentationOptions { [.banner, .sound] }
}
