// Only in a build for trying things: the app does what a file says and takes pictures of its own windows, so that it can be
// looked at without anybody's mouse, keyboard or screen. `CODING_DRIVER` is a folder: "cmd" goes in, "out" comes back.
#if DEBUG
import AppKit
import SwiftUI

enum Driver {
    static func start() {
        guard let p = ProcessInfo.processInfo.environment["CODING_DRIVER"] else { return }
        let dir = URL(filePath: p), cmd = dir.appending(path: "cmd"), out = dir.appending(path: "out")
        Task {
            while true {
                if let d = try? Data(contentsOf: cmd) {
                    try? FileManager.default.removeItem(at: cmd)
                    var said: [String] = []
                    for c in ((try? JSON.parse(d)) ?? .null).array { said.append(await run(c)) }
                    try? Data(said.joined(separator: "\n").utf8).write(to: out, options: .atomic)
                }
                try? await Task.sleep(for: .milliseconds(40))
            }
        }
    }

    static var window: NSWindow? { NSApp.windows.first { $0.isVisible && $0.sheetParent != nil } ?? NSApp.keyWindow ?? front }
    private static var front: NSWindow? { NSApp.orderedWindows.first { $0.isVisible && $0.canBecomeKey } }

    private static func run(_ c: JSON) async -> String {
        let a = c["a"].string ?? ""
        switch c["do"].string {
        case "desk": return desk(c)
        case "ask": return (try? await Center.shared.host.request(a, c["p"])).map { String(decoding: $0.data, as: UTF8.self) } ?? "failed"
        case "job": do { return try await Center.shared.host.job(a, c["p"]) } catch { return error.localizedDescription }
        case "wait": try? await Task.sleep(for: .milliseconds(c["ms"].int ?? 300))
        case "until":
            for _ in 0 ..< 240 {
                if text().contains(a) { return "ok" }
                try? await Task.sleep(for: .milliseconds(50))
            }
            return "never: \(a)"
        case "type": (window?.firstResponder as? NSTextView)?.insertText(a, replacementRange: .init(location: NSNotFound, length: 0))
        case "key": key(a, up: c["up"].bool, again: c["again"].bool)
        case "menu": return menu(a)
        case "click": click(c["x"].number ?? 0, c["y"].number ?? 0, right: c["right"].bool)
        case "size":
            guard let w = named(c["w0"].string) else { return "no window" }
            w.setContentSize(.init(width: c["w"].number ?? 1100, height: c["h"].number ?? 760))
        case "look": Look.set(a == "dark" ? .dark : a == "light" ? .light : .system)
        case "text": TextSize.shared.set(c["n"].int ?? 0)
        case "chat": if let d = Center.shared.front, let x = Center.shared.host.chats?.first(where: { $0.title.contains(a) }) { d.open(chat: x) }
        case "open": Center.shared.open(folder: a)
        case "page": Center.shared.settings(SettingsPage.allCases.first { "\($0)" == a } ?? .general)
        case "take": Center.shared.front?.take([URL(filePath: a)])
        case "steps": if let d = Center.shared.front, let p = Passage.all(d.talk.entries).last(where: { $0.steps }) { d.panel = .steps(p.id) }
        case "shot": return shot(a, named(c["w0"].string))
        case "windows": return "first=\((NSApp.keyWindow?.firstResponder).map { String(describing: Swift.type(of: $0)) } ?? "") desk=\(Center.shared.active != nil) main=\(NSApp.mainWindow?.windowNumber ?? 0) key=\(NSApp.keyWindow?.windowNumber ?? 0) active=\(NSApp.isActive) hidden=\(NSApp.isHidden) " + NSApp.windows.map { "\($0.isVisible ? "" : "(not visible) ")\($0.windowNumber) \($0.title) \(Int($0.frame.width))x\(Int($0.frame.height))" }.joined(separator: "; ")
        case "say": return "panel=\(String(describing: Center.shared.front?.panel))\n" + text()
        case "menus": return (NSApp.mainMenu?.items ?? []).map { m in "\(m.title): " + (m.submenu.map { s in s.delegate?.menuNeedsUpdate?(s); s.update(); return s.items.map { ($0.isEnabled ? "" : "-") + $0.title }.joined(separator: " | ") } ?? "") }.joined(separator: "\n")
        // Only when nobody is at the Mac: it takes the keyboard.
        case "front":
            guard CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: CGEventType(rawValue: ~0)!) > 300 else { return "somebody is here" }
            NSApp.activate()
            window?.makeKeyAndOrderFront(nil)
        case "quit": NSApp.perform(#selector(NSApplication.terminate), with: nil, afterDelay: 0)
        default: return "?"
        }
        return "ok"
    }

    /// What has no button that could be found without the mouse.
    private static func desk(_ c: JSON) -> String {
        guard let d = Center.shared.front else { return "no window" }
        switch c["a"].string {
        case "panel": d.panel = c["part"].string == "changes" ? .changes : .session(nil)
        case "model": d.choosingModel = true
        case "help": Center.shared.openWindow?(id: "help")
        case "expand": if let e = d.talk.entries.last(where: { $0.item.tool?.kind == .edit }) { d.panel = .steps(e.id) }
        case "back": d.goingBack = .init()
        case "mode": d.set(mode: c["mode"].string ?? "ask")
        case "hide": d.panel = nil
        case "ask": if let a = d.talk.ask { Task { _ = await d.talk.answer(a, c["answer"]) } } else { return "no question" }
        default: return "?"
        }
        return "ok"
    }

    private static func named(_ s: String?) -> NSWindow? { s.map { n in NSApp.windows.first { $0.isVisible && ($0.title.contains(n) || $0.className.contains(n)) } } ?? window }

    /// What the conversation in front says, in words.
    private static func text() -> String {
        let h = Center.shared.host
        guard let d = Center.shared.front else { return "phase=\(h.phase) no window" }
        let t = d.talk, s = t.state
        return (["phase=\(h.phase) fresh=\(h.fresh) sessions=\(h.sessions.count) chats=\(h.chats?.count ?? -1) error=\(h.error) toast=\(Center.shared.toast)", "title=\(t.title) new=\(t.isNew) gone=\(t.gone) busy=\(s?.busy == true) mode=\(d.mode) model=\(s?.modelRef ?? t.startModel?.id ?? "") effort=\(d.effort) asks=\(s?.asks.count ?? 0) queued=\(s?.queued.count ?? 0) items=\(d.helper.items.count) draft=\(Center.shared.draft(t.draftId).text)"] + t.entries.map { e in "[\(e.kind)] \(e.item.text.prefix(200)) \(e.item.tool.map { "\($0.name) \($0.title) \($0.summary ?? "")" } ?? "")" }).joined(separator: "\n")
    }

    private static let keys: [String: (UInt16, String)] = ["return": (36, "\r"), "esc": (53, "\u{1b}"), "tab": (48, "\t"), "up": (126, "\u{F700}"), "down": (125, "\u{F701}"), "space": (49, " "), "r": (15, "r"), "backspace": (51, "\u{7f}"), "i": (34, "i"), "n": (45, "n"), "t": (17, "t"), "y": (16, "y"), "b": (11, "b"), "z": (6, "z"), "f": (3, "f"), ".": (47, "."), ",": (43, ","), "1": (18, "1"), "w": (13, "w"), "/": (44, "/")]
    private static func key(_ a: String, up: Bool, again: Bool) {
        var m: NSEvent.ModifierFlags = []
        let parts = a.split(separator: "+").map(String.init)
        for p in parts.dropLast() { m.insert(["cmd": .command, "shift": .shift, "ctrl": .control, "alt": .option][p] ?? []) }
        guard let w = window, let k = keys[parts.last ?? ""] else { return }
        if let e = NSEvent.keyEvent(with: up ? .keyUp : .keyDown, location: .zero, modifierFlags: m, timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: w.windowNumber, context: nil, characters: k.1, charactersIgnoringModifiers: k.1, isARepeat: again, keyCode: k.0) {
            NSApp.sendEvent(e)
        }
    }

    /// From the top left corner of the window, as in its picture.
    private static func click(_ x: Double, _ y: Double, right: Bool) {
        guard let w = window else { return }
        let p = NSPoint(x: x, y: w.frame.height - y)
        for t in right ? [NSEvent.EventType.rightMouseDown, .rightMouseUp] : [.leftMouseDown, .leftMouseUp] {
            if let e = NSEvent.mouseEvent(with: t, location: p, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: w.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1) { NSApp.postEvent(e, atStart: false) }
        }
    }

    private static func menu(_ title: String) -> String {
        func find(_ m: NSMenu) -> (NSMenu, Int)? {
            m.delegate?.menuNeedsUpdate?(m)
            m.update()
            for (i, x) in m.items.enumerated() {
                if x.title == title { return (m, i) }
                if let s = x.submenu, let f = find(s) { return f }
            }
            return nil
        }
        guard let m = NSApp.mainMenu, let (at, i) = find(m) else { return "no such item" }
        guard at.items[i].isEnabled else { return "off" }
        at.performActionForItem(at: i)
        return "ok"
    }

    /// Pictures of one's own windows need no permission. The function is hidden from Swift since macOS 15, but there.
    private static func shot(_ path: String, _ w: NSWindow?) -> String {
        typealias Take = @convention(c) (CGRect, UInt32, UInt32, UInt32) -> Unmanaged<CGImage>?
        guard let w, let f = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImage") else { return "no window" }
        guard let i = unsafeBitCast(f, to: Take.self)(.null, 1 << 3, UInt32(w.windowNumber), 1)?.takeRetainedValue() else { return "no picture" }
        guard let d = NSBitmapImageRep(cgImage: i).representation(using: .png, properties: [:]) else { return "no png" }
        return (try? d.write(to: URL(filePath: path))) == nil ? "not written" : "\(i.width)x\(i.height)"
    }
}
#endif
