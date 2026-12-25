// coding for the Mac: the agent of the terminal in windows. What works behind them is src/window; what a conversation looks
// like is shared with the iPhone app (ios/App).
import AppKit
import SwiftUI

@main struct CodingApp: App {
    @NSApplicationDelegateAdaptor(Delegate.self) private var delegate
    private let center = Center.shared

    var body: some Scene {
        WindowGroup("coding", id: "main", for: Seat.self) { $seat in
            MainWindow(seat: seat).environment(center)
        } defaultValue: { Seat() }
            .windowToolbarStyle(.unified)
            .defaultSize(width: 1120, height: 780)
            // Neither pictures of windows nor titles of chats are left lying around by macOS.
            .restorationBehavior(.disabled)
            .commands { Menus(center: center) }

        Window("Settings", id: "settings") { SettingsWindow().environment(center) }
            .defaultSize(width: 860, height: 620).windowResizability(.contentMinSize)
            .restorationBehavior(.disabled).commandsRemoved()

        Window("Commands and Keys", id: "help") { HelpWindow().environment(center) }
            .defaultSize(width: 620, height: 720)
            .restorationBehavior(.disabled).commandsRemoved()
    }
}

final class Delegate: NSObject, NSApplicationDelegate {
    private var awake: (any NSObjectProtocol)?

    func applicationWillFinishLaunching(_: Notification) {
        // The engine may be gone when something is written to it.
        signal(SIGPIPE, SIG_IGN)
        // After a crash or a logout macOS would bring back the windows of before: ours are not kept, and then none came at all.
        UserDefaults.standard.register(defaults: ["ApplePersistenceIgnoreState": true, "NSQuitAlwaysKeepsWindows": false])
        Look.apply()
    }

    func applicationDidFinishLaunching(_: Notification) {
        guard ProcessInfo.processInfo.environment["CODING_UNIT_TESTS"] == nil else { return }
        Notices.shared.start()
        // SwiftUI brings a menu up to date when it is opened: a shortcut for something that could not be done a moment ago
        // would stay dead until then.
        NSEvent.addLocalMonitorForEvents(matching: .keyDown) { e in
            if e.modifierFlags.contains(.command) { for m in NSApp.mainMenu?.items.compactMap(\.submenu) ?? [] { m.delegate?.menuNeedsUpdate?(m) } }
            return e
        }
        Center.shared.host.start()
        #if DEBUG
        Driver.start()
        #endif
        Task {
            try? await Task.sleep(for: .seconds(1))
            if Center.shared.desks.isEmpty { Center.shared.seat(.init()) }
        }
        Task {
            // While an agent works, macOS lets us hear of it at once, also when no window is seen.
            while true {
                let busy = !Center.shared.working.isEmpty
                if busy, awake == nil { awake = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep, reason: "An agent works") }
                if !busy, let a = awake { ProcessInfo.processInfo.endActivity(a); awake = nil }
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    /// A click on the icon when every window is closed.
    func applicationShouldHandleReopen(_: NSApplication, hasVisibleWindows: Bool) -> Bool {
        if !hasVisibleWindows, Center.shared.desks.isEmpty { Center.shared.seat(.init()); return false }
        return true
    }

    /// Agents go on when the last window is closed.
    func applicationShouldTerminateAfterLastWindowClosed(_: NSApplication) -> Bool { false }

    /// Folders that were dropped on the icon, or opened with coding in the Finder.
    func application(_: NSApplication, open urls: [URL]) {
        for u in urls where u.isFileURL {
            var dir: ObjCBool = false
            let p = u.path(percentEncoded: false).trimmedSlash
            if FileManager.default.fileExists(atPath: p, isDirectory: &dir) { Center.shared.open(folder: dir.boolValue ? p : (p as NSString).deletingLastPathComponent) }
        }
    }

    func applicationShouldTerminate(_ app: NSApplication) -> NSApplication.TerminateReply {
        let c = Center.shared, n = c.working.count
        var finish = false
        if n > 0 {
            let a = NSAlert()
            a.messageText = n == 1 ? "An agent is still at work" : "\(n) agents are still at work"
            a.informativeText = "\(n == 1 ? "It can finish by itself" : "They can finish by themselves") in the background. What waits for an answer from you waits on: a linked phone can give it, or you, when coding is open again."
            for t in [n == 1 ? "Quit and Let It Finish" : "Quit and Let Them Finish", n == 1 ? "Stop It and Quit" : "Stop Them and Quit", "Cancel"] { a.addButton(withTitle: t) }
            switch a.runModal() {
            case .alertFirstButtonReturn: finish = true
            case .alertSecondButtonReturn: break
            default: return .terminateCancel
            }
        }
        Task {
            _ = try? await c.host.request("quit", ["finish": .bool(finish)], seconds: 8)
            c.host.stop()
            app.reply(toApplicationShouldTerminate: true)
        }
        return .terminateLater
    }
}

/// Light, dark, or as the Mac is.
enum Look: String, CaseIterable {
    case system = "As the Mac", light = "Light", dark = "Dark"
    static var now: Look { Store.defaults.string(forKey: "look").flatMap(Look.init) ?? .system }
    static func set(_ l: Look) {
        Store.defaults.set(l.rawValue, forKey: "look")
        apply()
    }
    static func apply() { NSApp.appearance = now == .system ? nil : NSAppearance(named: now == .dark ? .darkAqua : .aqua) }
}

// ---- menus ---------------------------------------------------------------------------------------------------------------

struct Menus: Commands {
    let center: Center
    @Environment(\.openWindow) private var openWindow

    var body: some Commands {
        // Known before there is a window, and when the last one is closed.
        let _ = center.openWindow = openWindow
        CommandGroup(replacing: .appInfo) { Button("About coding") { center.settings(.about) } }
        CommandGroup(replacing: .appSettings) {
            Button("Settings…") { center.openWindow?(id: "settings") }.keyboardShortcut(",")
            Button("Phone…") { center.settings(.phone) }
        }
        CommandGroup(replacing: .newItem) { MenuPart(part: .new) }
        CommandGroup(after: .newItem) { MenuPart(part: .file) }
        CommandGroup(after: .pasteboard) { MenuPart(part: .copy) }
        CommandGroup(replacing: .textEditing) { MenuPart(part: .find) }
        CommandGroup(after: .sidebar) { MenuPart(part: .view) }
        CommandMenu("Session") { MenuPart(part: .session) }
        CommandGroup(before: .windowList) { MenuPart(part: .windows) }
        CommandGroup(replacing: .help) { Button("Commands and Keys") { center.openWindow?(id: "help") }.keyboardShortcut("/") }
    }
}

/// Views, because only those hear when something changes in the session; the body of Commands does not.
private struct MenuPart: View {
    enum Part { case new, file, copy, find, view, session, windows }
    let part: Part
    private var center: Center { .shared }
    private var desk: Desk? { center.active }
    private var talk: Talk? { desk?.talk }
    private var open: Bool { talk?.sid != nil && talk?.state != nil }
    private var saved: Bool { talk?.chat != nil }
    private var busy: Bool { talk?.state?.busy == true }

    var body: some View {
        switch part {
        case .new:
            Button("New Session") { if let desk { desk.new() } else { center.seat(.init()) } }.keyboardShortcut("n")
            Button("Open Folder…") { if let desk { desk.chooseFolder() } else { center.seat(.init()) } }.keyboardShortcut("o")
            Menu("Recent Folders") { ForEach(center.host.folders?.recent.prefix(12) ?? [], id: \.self) { f in Button(nicePath(f, home: center.host.home)) { if let desk { desk.new(in: f) } else { center.seat(.init(folder: f)) } } } }
            Divider()
            Button("New Window") { center.seat(.init(folder: talk?.folder)) }.keyboardShortcut("n", modifiers: [.command, .option])
            Button("New Tab") { Tabs.new(from: desk) }.keyboardShortcut("t")
        case .file:
            Divider()
            Button("Show in Finder") { desk?.showInFinder() }.disabled(talk == nil || talk?.isNew == true)
            Button("Go On in Terminal") { desk?.goOnInTerminal() }.disabled(talk == nil || talk?.state?.busy == true)
            Button("Export Chat…") { desk?.export() }.keyboardShortcut("s", modifiers: [.command, .shift]).disabled(!saved)
        case .copy:
            Divider()
            Button("Copy Last Answer") { desk?.copyLast() }.keyboardShortcut("c", modifiers: [.command, .shift]).disabled(desk?.lastAnswer == nil)
        case .find: Button("Search Chats") { desk?.searches += 1 }.keyboardShortcut("f").disabled(desk == nil)
        case .view:
            Button(desk?.panel == nil ? "Show Session Panel" : "Hide Panel") { if let desk { desk.panel = desk.panel == nil ? .session(nil) : nil } }.keyboardShortcut("i").disabled(talk == nil || talk?.isNew == true)
            Button("Changes in the Folder") { desk?.panel = .changes }.keyboardShortcut("d", modifiers: [.command, .shift]).disabled(desk == nil)
            Divider()
            Button("Bigger Text") { TextSize.shared.set(TextSize.shared.step + 1) }.keyboardShortcut("+")
            Button("Smaller Text") { TextSize.shared.set(TextSize.shared.step - 1) }.keyboardShortcut("-")
            Button("Usual Text Size") { TextSize.shared.set(0) }.keyboardShortcut("0")
            Divider()
        case .session:
            Button("Stop") { if let desk { Task { await desk.talk.interrupt() } } }.keyboardShortcut(".").disabled(talk?.state?.busy != true && talk?.state?.shell != true)
            Button("Interrupt and Send Now") { if let desk { Task { await desk.talk.sendNow() } } }.keyboardShortcut(.return).disabled(talk?.state?.queued.isEmpty != false)
            Button("Move the Command to the Background") { if let desk, let sid = desk.talk.sid { Task { await center.attempt { try await center.host.session(sid, "background") } } } }.keyboardShortcut("b").disabled(talk?.state?.movable != true)
            Button("Talk") { desk?.helper.toggleVoice() }.keyboardShortcut("d").disabled(desk == nil)
            Divider()
            Button("Allow") { if let desk, let a = desk.talk.ask, case .permission = a.body { Task { _ = await desk.talk.answer(a, ["action": "allow"]) } } }.keyboardShortcut("y").disabled({ if case .permission = talk?.ask?.body { false } else { true } }())
            Divider()
            Button("Change the Model…") { desk?.choosingModel = true }.keyboardShortcut("m", modifiers: [.command, .shift]).disabled(desk == nil)
            Menu("How Much It Thinks") { ForEach(desk?.efforts ?? [], id: \.self) { e in Toggle(Tuning.name(e), isOn: Binding { desk?.effort == e } set: { _ in desk?.set(effort: e) }) } }.disabled(desk?.efforts.isEmpty != false)
            Menu("Permissions") { ForEach(Mode.all, id: \.self) { m in Toggle("\(Mode.name(m)): \(Mode.about(m))", isOn: Binding { desk?.mode == m } set: { _ in desk?.set(mode: m) }) } }.disabled(desk == nil)
            Divider()
            Button("Go Back to an Earlier Message…") { desk?.goingBack = .init() }.keyboardShortcut("z", modifiers: [.command, .option]).disabled(!saved || talk?.state?.busy == true)
            Button("Go On in a Copy") { desk?.fork() }.disabled(!saved)
            Button("Compact the Conversation") { desk?.compact() }.disabled(!saved || talk?.state?.busy == true)
            Button("Rename…") { desk?.beginRenaming() }.keyboardShortcut("r", modifiers: [.command, .shift]).disabled(!saved)
            Divider()
            Button("Restart the Session") { desk?.restart() }.disabled(!open || talk?.state?.busy == true)
            Button("Close the Session") { if let desk, let s = desk.talk.summary { desk.closing = s } }.keyboardShortcut("w", modifiers: [.command, .option]).disabled(!open)
        case .windows:
            ForEach(Array(center.host.sessions.sorted { $0.started > $1.started }.prefix(9).enumerated()), id: \.element.id) { i, s in
                Button(s.title) { center.show(session: s.id) }.keyboardShortcut(KeyEquivalent(Character("\(i + 1)")))
            }
            Divider()
        }
    }
}

enum Tabs {
    /// A window that comes as a tab of this one.
    static func new(from desk: Desk?) {
        guard let w = desk?.window else { return Center.shared.seat(.init()) }
        waiting = w
        Center.shared.seat(.init(folder: desk?.talk.folder))
    }
    private static weak var waiting: NSWindow?
    static func came(_ w: NSWindow) {
        guard let a = waiting, a !== w else { return }
        waiting = nil
        a.addTabbedWindow(w, ordered: .above)
        w.makeKeyAndOrderFront(nil)
    }
}
