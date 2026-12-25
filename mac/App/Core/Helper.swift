// What the message field knows besides letters: / for commands, @ for files, ! for a command of one's own, what was written
// before (arrow up, control-R), Esc, and talking by holding a key. As in the terminal (src/tui/app.ts).
import AppKit
import Observation
import SwiftUI
import UniformTypeIdentifiers

@Observable final class Helper {
    enum Kind { case commands, files, history }
    struct Item: Identifiable, Equatable {
        let id: Int
        let title: String, detail: String
        /// What it puts into the field.
        let text: String
    }

    private(set) var kind = Kind.commands
    private(set) var items: [Item] = []
    var index = 0
    /// Goes up when the conversation shall show its end.
    var toEnd = 0

    var view: MessageText? { fields.allObjects.first { $0.window != nil && $0.draft === draft } }
    @ObservationIgnored let fields = NSHashTable<MessageText>.weakObjects()
    @ObservationIgnored private unowned let desk: Desk
    /// What a field belongs to, by its draft. A question swaps one field for another, and SwiftUI may bring the first one back
    /// without a word: which of them counts is looked up when it matters.
    private struct Place { let draft: Draft, voice: Voice, hosts: [Host], send: () -> Void, stop: () -> Void }
    @ObservationIgnored private var places: [ObjectIdentifier: Place] = [:]
    @ObservationIgnored private var last: Place?
    private var place: Place? { places[ObjectIdentifier(desk.draft)] ?? last }
    private var draft: Draft? { place?.draft }
    private var voice: Voice? { place?.voice }
    private var hosts: [Host] { place?.hosts ?? [] }
    @ObservationIgnored private var asking: Task<Void, Never>?
    /// What was written before, the newest first; where one is in it, and what was in the field.
    @ObservationIgnored private var before: [String] = []
    @ObservationIgnored private var at = -1
    @ObservationIgnored private var kept = ""
    @ObservationIgnored private var escaped = Date.distantPast
    @ObservationIgnored private var spaces = 0
    @ObservationIgnored private var holding = false

    init(_ d: Desk) { desk = d }

    private var host: Host { Phone.shared.host }
    private var folder: String { desk.talk.isNew ? desk.talk.startFolder : desk.talk.folder }

    func attach(draft: Draft, voice: Voice, hosts: [Host], send: @escaping () -> Void, stop: @escaping () -> Void) {
        if places[ObjectIdentifier(draft)] == nil { close(); (at, before) = (-1, []) }
        last = .init(draft: draft, voice: voice, hosts: hosts, send: send, stop: stop)
        places[ObjectIdentifier(draft)] = last
    }
    func detach(_ d: ObjectIdentifier) { places[d] = nil }

    func focus() {
        // A new conversation brings a new field.
        Task {
            for _ in 0 ..< 20 {
                if let v = view, let w = v.window, w.makeFirstResponder(v) { return }
                try? await Task.sleep(for: .milliseconds(30))
            }
        }
    }

    // ---- suggestions ------------------------------------------------------------------------------------------------------------

    func close() {
        asking?.cancel()
        if !items.isEmpty { items = [] }
    }

    private func offer(_ k: Kind, _ new: [Item]) {
        let same = kind == k && items.map(\.title) == new.map(\.title)
        (kind, items) = (k, new)
        if !same { index = 0 }
    }

    /// The word at the cursor.
    private func word(_ text: String, _ cursor: Int) -> (from: Int, text: String) {
        let u = Array(text.utf16.prefix(cursor))
        var i = u.count, quoted = false
        while i > 0 {
            let c = u[i - 1]
            if c == 0x22 { quoted.toggle() }
            if !quoted, c == 0x20 || c == 0x0a || c == 0x09 { break }
            i -= 1
        }
        return (i, String(decoding: u[i...], as: UTF16.self))
    }

    func changed(_ text: String, _ cursor: Int) {
        if kind == .history, !items.isEmpty { return search(text) }
        if text.hasPrefix("/"), !text.contains(where: \.isWhitespace) {
            asking?.cancel()
            let q = String(text.dropFirst()).lowercased()
            let own = (host.about[folder]?.commands ?? []).map { (name: $0.name, args: $0.args, about: $0.about, also: [String]()) }
            let all = Command.all.map { (name: $0.name, args: $0.args, about: $0.about, also: $0.also) } + own
            let found = all.compactMap { c -> (score: Int, item: (String, String, String))? in
                let names = [c.name] + c.also
                let best = names.map { $0.lowercased().hasPrefix(q) ? 1000 - $0.count : $0.lowercased().contains(q) ? 500 : 0 }.max() ?? 0
                let score = best > 0 ? best : q.count > 1 && c.about.lowercased().contains(q) ? 100 : 0
                return score > 0 || q.isEmpty ? (q.isEmpty ? 1 : score, ("/\(c.name)" + (c.args.isEmpty ? "" : " \(c.args)"), c.about, "/\(c.name)")) : nil
            }
            // In their order while nothing is written; the best first then.
            let sorted = q.isEmpty ? found : found.enumerated().sorted { ($1.element.score, $0.offset) < ($0.element.score, $1.offset) }.map(\.element)
            return offer(.commands, sorted.enumerated().map { .init(id: $0, title: $1.item.0, detail: $1.item.1, text: $1.item.2) })
        }
        let w = word(text, cursor)
        if w.text.hasPrefix("@"), !folder.isEmpty {
            asking?.cancel()
            let q = w.text.dropFirst().replacingOccurrences(of: "\"", with: ""), cwd = folder
            asking = Task {
                guard let r = try? await host.request("files", ["cwd": .string(cwd), "q": .string(q)]), !Task.isCancelled else { return }
                offer(.files, r.strings.enumerated().map { .init(id: $0, title: $1, detail: "", text: $1) })
            }
            return
        }
        close()
    }

    /// Control-R: everything that was written before, to look through.
    private func search(_ q: String) {
        let w = q.lowercased().split(separator: " ")
        let found = before.filter { t in w.allSatisfy { t.lowercased().contains($0) } }.prefix(60)
        offer(.history, found.enumerated().map { .init(id: $0, title: $1.replacingOccurrences(of: "\n", with: " "), detail: "", text: $1) })
    }

    private func remember() async {
        guard before.isEmpty, let r = try? await host.request("history", folder.isEmpty ? [:] : ["cwd": .string(folder)]) else { return }
        before = r.array.compactMap { $0["text"].string }
    }

    /// Take what is chosen. `run`: with Return, a command that needs nothing more is done at once.
    func take(_ i: Int? = nil, run: Bool = true) {
        guard let v = view, items.indices.contains(i ?? index) else { return }
        let item = items[i ?? index]
        switch kind {
        case .commands:
            v.put(item.text + (run ? "" : " "))
            close()
            if run { enter() }
        case .files:
            let w = word(v.string, v.selectedRange().location), folder = item.text.hasSuffix("/")
            let name = item.text.contains(" ") ? "@\"\(item.text)\"" : "@\(item.text)"
            v.put(folder ? String(name.reversed().drop { $0 == "\"" }.reversed()) : name + " ", at: .init(location: w.from, length: v.selectedRange().location - w.from))
            if !folder { close() }
        case .history:
            v.put(item.text)
            close()
        }
        focus()
    }

    // ---- sending ------------------------------------------------------------------------------------------------------------------

    /// Return: a command, a command of the shell, or a message.
    func enter() {
        guard let draft else { return }
        // What is typed next, before the window has drawn itself anew, does not go behind the words that were sent.
        defer { if draft.text.isEmpty { view?.clear() } }
        let t = draft.text.trimmingCharacters(in: .whitespacesAndNewlines)
        (at, kept) = (-1, "")
        if t.hasPrefix("!") {
            let c = t.dropFirst().trimmingCharacters(in: .whitespacesAndNewlines)
            if !c.isEmpty {
                draft.text = ""
                before.insert(t, at: 0)
                desk.shell(c)
            }
            return
        }
        if t.hasPrefix("/"), !t.hasPrefix("//"), let m = t.wholeMatch(of: /\/(\S+)\s*([\s\S]*)/) {
            let name = String(m.1)
            if let c = Command.find(name), host.about[folder]?.commands.contains(where: { $0.name == name }) != true || Command.all.contains(where: { $0.name == name }) {
                draft.text = ""
                return c.run(desk, String(m.2).trimmingCharacters(in: .whitespacesAndNewlines))
            }
            // Its own commands the session knows; a path is just text.
            let known = host.about[folder]?.commands.contains { $0.name == name } == true
            if !known, m.2.isEmpty, !name.contains("/"), name.count < 30 { return Phone.shared.say("There is no command /\(name)") }
        }
        if !t.isEmpty { before.insert(t, at: 0) }
        place?.send()
    }

    /// Words of the user that did not come from the field.
    func say(_ text: String) {
        draft?.text = text
        place?.send()
    }

    /// "@", "/" or "!" from the menu.
    func begin(_ sign: String) {
        guard let v = view else { return }
        focus()
        if sign == "@" { v.type(v.string.isEmpty || v.string.last?.isWhitespace == true ? "@" : " @") } else if v.string.isEmpty { v.type(sign) } else { Phone.shared.say("\(sign) has to be the first thing in the message") }
    }

    // ---- keys -----------------------------------------------------------------------------------------------------------------------

    /// True: it was for us.
    func key(_ e: NSEvent) -> Bool {
        guard let v = view, !v.hasMarkedText() else { return false }
        let mods = e.modifierFlags.intersection([.command, .control, .option, .shift])
        if voiceKey(e, mods) { return true }
        switch e.keyCode {
        case 36, 76: // Return, Enter
            if mods.contains(.shift) || mods.contains(.option) { v.type("\n"); return true }
            guard mods.isEmpty else { return false }
            if !items.isEmpty { take(); return true }
            if v.string.utf16.prefix(v.selectedRange().location).last == 0x5c {
                v.deleteBackward(nil)
                v.type("\n")
            } else if voice?.talk != nil { place?.send() } else { enter() }
            return true
        case 48: // Tab
            if mods == .shift { desk.nextMode(); return true }
            guard mods.isEmpty, !items.isEmpty else { return false }
            take(run: false)
            return true
        case 53: return escape()
        case 125, 126: // down, up
            guard mods.isEmpty else { return false }
            let up = e.keyCode == 126
            if !items.isEmpty {
                index = (index + (up ? items.count - 1 : 1)) % items.count
                return true
            }
            return up ? v.onFirstLine && older() : v.onLastLine && newer()
        case 15 where mods == .control: // R
            Task {
                await remember()
                guard !before.isEmpty else { return Phone.shared.say("Nothing was written yet") }
                kind = .history
                search(v.string)
            }
            return true
        default: return false
        }
    }

    /// Esc: closes the list, then what one says, then stops the agent. Twice: clears the field, or goes back when it is empty.
    @discardableResult func escape() -> Bool {
        if !items.isEmpty { close(); return true }
        if voice?.talk != nil { voice?.cancel(); return true }
        if desk.picture != nil { desk.picture = nil; return true }
        if let s = desk.talk.state, s.busy || s.shell { place?.stop(); escaped = .distantPast; return true }
        defer { escaped = .now }
        guard Date.now.timeIntervalSince(escaped) < 0.6 else { return true }
        if let d = draft, !d.text.isEmpty {
            before.insert(d.text, at: 0)
            d.text = ""
        } else if desk.talk.chat != nil { desk.goingBack = .init() }
        return true
    }

    private func older() -> Bool {
        guard let v = view else { return false }
        // What waits for the agent comes back first.
        if v.string.isEmpty, at < 0, desk.talk.state?.queued.isEmpty == false {
            Task { await desk.talk.unqueue() }
            return true
        }
        Task {
            await remember()
            guard at + 1 < before.count else { return }
            if at < 0 { kept = v.string }
            at += 1
            v.put(before[at])
        }
        return true
    }
    private func newer() -> Bool {
        guard at >= 0, let v = view else { return false }
        at -= 1
        v.put(at < 0 ? kept : before[at])
        return true
    }

    // ---- talking ---------------------------------------------------------------------------------------------------------------------

    /// The key of /voice: space is held while one talks, another one is pressed to begin and to end.
    private func voiceKey(_ e: NSEvent, _ mods: NSEvent.ModifierFlags) -> Bool {
        guard host.settings.voiceOn, let voice, let draft, let v = view else { return false }
        let key = host.settings.voiceKey
        if key == "space", host.settings.voiceHeld {
            guard e.keyCode == 49, mods.isEmpty else { spaces = 0; return false }
            if holding { return true }
            guard e.isARepeat else { spaces = 0; return false }
            spaces += 1
            // Held: the spaces that were typed until now go, and it listens.
            if spaces < 3 { return true }
            let at = v.selectedRange().location
            if at > 0, v.string.utf16.prefix(at).last == 0x20 { v.put("", at: .init(location: at - 1, length: 1)) }
            (holding, spaces) = (true, 0)
            voice.begin(hosts, into: draft)
            return true
        }
        guard !e.isARepeat, name(e, mods) == key else { return false }
        toggleVoice()
        return true
    }

    func keyUp(_ e: NSEvent) {
        guard holding, e.keyCode == 49, let draft else { return }
        holding = false
        Task { await voice?.end(into: draft) }
    }

    func toggleVoice() {
        guard let voice, let draft else { return }
        if voice.talk == nil { voice.begin(hosts, into: draft) } else { Task { await voice.end(into: draft) } }
    }

    private func name(_ e: NSEvent, _ m: NSEvent.ModifierFlags) -> String {
        let f = [122: "f1", 120: "f2", 99: "f3", 118: "f4", 96: "f5", 97: "f6", 98: "f7", 100: "f8"][Int(e.keyCode)]
        return (m.contains(.control) ? "ctrl+" : "") + (m.contains(.option) ? "alt+" : "") + (m.contains(.shift) ? "shift+" : "") + (e.keyCode == 49 ? "space" : f ?? (e.charactersIgnoringModifiers ?? "").lowercased())
    }

    // ---- files -------------------------------------------------------------------------------------------------------------------------

    func pickFiles() {
        let p = NSOpenPanel()
        (p.allowsMultipleSelection, p.canChooseDirectories) = (true, true)
        p.prompt = "Add"
        if !folder.isEmpty { p.directoryURL = URL(filePath: folder) }
        if p.runModal() == .OK { attach(p.urls) }
    }

    /// Pictures are seen by the model; of anything else it gets the name, and reads it by itself.
    func attach(_ urls: [URL]) {
        guard let draft else { return }
        var names: [String] = []
        for u in urls {
            if UTType(filenameExtension: u.pathExtension)?.conforms(to: .image) == true, u.pathExtension.lowercased() != "svg" { Task { await Phone.shared.attempt { try await draft.add(file: u) } }; continue }
            var path = u.path(percentEncoded: false).trimmedSlash
            if !folder.isEmpty, path.hasPrefix(folder + "/") { path = String(path.dropFirst(folder.count + 1)) }
            if u.hasDirectoryPath { path += "/" }
            names.append(path.contains(" ") ? "@\"\(path)\"" : "@\(path)")
        }
        if !names.isEmpty { view?.type((view?.string.isEmpty != false || view?.string.last?.isWhitespace == true ? "" : " ") + names.joined(separator: " ") + " ") }
        focus()
    }

    func attach(picture d: Data) { if let draft { Task { await Phone.shared.attempt { try await draft.add(picture: d) } } } }
}
