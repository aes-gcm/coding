// The conversations of the Chat half. They live on this phone only, one folder each in the app's documents, which the
// Files app shows: a copy can be made there, also when iOS no longer starts this app because its certificate ended.
//
//   Chats/<id>/chat.json   what was said
//   Chats/<id>/<n>.jpg     the photos in it
import Foundation
import Observation
import UIKit

@Observable final class Message: Identifiable {
    nonisolated struct Kept: Codable, Sendable {
        var user: Bool, text: String, date: Date
        var thinking: String?, photos: [String]?, model: String?, error: String?, seconds: Double?
    }

    let id = UUID()
    let user: Bool
    let date: Date
    fileprivate(set) var text: String
    fileprivate(set) var thinking = ""
    fileprivate(set) var photos: [String] = []
    fileprivate(set) var model: String?
    fileprivate(set) var error: String?
    /// How long it thought.
    fileprivate(set) var seconds: Double?
    /// It is being written.
    fileprivate(set) var live = false

    init(user: Bool, text: String = "", date: Date = .now) { (self.user, self.text, self.date) = (user, text, date) }

    fileprivate init(_ k: Kept) {
        (user, text, date, thinking, photos, model, error, seconds) = (k.user, k.text, k.date, k.thinking ?? "", k.photos ?? [], k.model, k.error, k.seconds)
    }
    fileprivate var kept: Kept { .init(user: user, text: text, date: date, thinking: thinking.isEmpty ? nil : thinking, photos: photos.isEmpty ? nil : photos, model: model, error: error, seconds: seconds) }
}

@Observable final class Chat: Hashable, Identifiable {
    nonisolated struct Kept: Codable, Sendable {
        var id: String, title: String, updated: Date
        var provider: String?, model: String?
        var messages: [Message.Kept]
    }

    let id: String
    fileprivate(set) var title: String
    fileprivate(set) var updated: Date
    fileprivate(set) var provider: String?
    fileprivate(set) var model: String?
    fileprivate(set) var messages: [Message] = []
    /// Written while an answer was still coming; they go along when it is done.
    fileprivate(set) var queued: [Outgoing] = []
    /// Goes up with every message: the reader wants to see it.
    fileprivate(set) var sends = 0
    @ObservationIgnored fileprivate var answering: Task<Void, Never>?

    init() { (id, title, updated) = (UUID().uuidString, "New chat", .now) }
    fileprivate init(_ k: Kept) {
        (id, title, updated, provider, model) = (k.id, k.title, k.updated, k.provider, k.model)
        messages = k.messages.map(Message.init)
    }
    fileprivate var kept: Kept { .init(id: id, title: title, updated: updated, provider: provider, model: model, messages: messages.map(\.kept)) }

    nonisolated static func == (a: Chat, b: Chat) -> Bool { a === b }
    nonisolated func hash(into h: inout Hasher) { h.combine(ObjectIdentifier(self)) }

    var busy: Bool { messages.last?.live == true }
}

@Observable final class Chats {
    private(set) var all: [Chat] = []
    private(set) var loaded = false
    private(set) var providers: [Provider] = []
    /// What a new chat starts with: what was used last.
    private(set) var provider: String?
    private(set) var model: String?
    var instructions = "" { didSet { if loaded, instructions != oldValue { saveSettings() } } }

    var thinking = Provider.Thinking.medium { didSet { if loaded, thinking != oldValue { saveSettings() } } }

    /// The same for a model on this phone: thinking takes it long, so it does not unless it is asked to.
    var thinkingHere = Provider.Thinking.off { didSet { if loaded, thinkingHere != oldValue { saveSettings() } } }

    var voice = VoiceSettings() { didSet { if loaded, voice != oldValue { saveSettings() } } }

    private nonisolated struct Settings: Codable { var providers: [Provider] = [], provider: String?, model: String?, instructions: String?, thinking: Provider.Thinking?, thinkingHere: Provider.Thinking?, ways: [String: Provider.Way]?, voice: VoiceSettings? }
    /// How each model wants to be asked for its thoughts, as far as that was found out.
    @ObservationIgnored private var ways: [String: Provider.Way] = [:]

    let local: LocalModels
    /// Everything that can answer: the services, and what is on this phone.
    var sources: [Provider] { providers + (local.ready.isEmpty ? [] : [Provider(id: Provider.phone, name: "On this iPhone", models: local.ready.map(\.name))]) }

    @ObservationIgnored private let folder: URL
    /// Keys are not shown in the Files app, nor put into a backup.
    @ObservationIgnored private let settings: URL
    @ObservationIgnored private let say: (String) -> Void
    /// Answers that ended while the phone was locked, and its files closed.
    @ObservationIgnored private var unsaved: Set<Chat> = []

    init(documents: URL, support: URL, say: @escaping (String) -> Void) {
        folder = documents.appending(path: "Chats", directoryHint: .isDirectory)
        settings = support.appending(path: "providers.json")
        self.say = say
        local = LocalModels(support: support)
    }

    /// Read the services, and what was said before. A chat that cannot be read is left alone.
    func load() async {
        // Closed while the phone is locked; iOS may start an app then. They must not be taken for missing.
        while FileManager.default.fileExists(atPath: settings.path(percentEncoded: false)), (try? Data(contentsOf: settings)) == nil { try? await Task.sleep(for: .milliseconds(300)) }
        if let d = try? Data(contentsOf: settings), let s = try? JSONDecoder().decode(Settings.self, from: d) {
            (providers, provider, model) = (s.providers, s.provider, s.model)
            instructions = s.instructions ?? ""
            thinking = s.thinking ?? .medium
            thinkingHere = s.thinkingHere ?? .off
            ways = s.ways ?? [:]
            voice = s.voice ?? .init()
        }
        loaded = true
        let folder = folder
        let kept = await Task.detached {
            ((try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []).compactMap { f in
                (try? Data(contentsOf: f.appending(path: "chat.json"))).flatMap { try? JSONDecoder().decode(Chat.Kept.self, from: $0) }.flatMap { $0.id == f.lastPathComponent ? $0 : nil }
            }
        }.value
        let have = Set(all.map(\.id))
        all = (all + kept.filter { !have.contains($0.id) }.map(Chat.init)).sorted { $0.updated > $1.updated }
    }

    // ---- services ---------------------------------------------------------------------------------------

    func provider(_ id: String?) -> Provider? { sources.first { $0.id == id } }

    /// What answers in this chat; in a new one, what was used last.
    func choice(_ c: Chat) -> (provider: Provider, model: String)? {
        for (p, m) in [(c.provider, c.model), (provider, model)] { if let p = provider(p), let m, !m.isEmpty { return (p, m) } }
        // With one model there is nothing to choose.
        return sources.count == 1 && sources[0].all.count == 1 ? (sources[0], sources[0].all[0]) : nil
    }

    func choose(_ p: Provider, _ m: String, for c: Chat?) {
        (provider, model) = (p.id, m)
        saveSettings()
        guard let c else { return }
        (c.provider, c.model) = (p.id, m)
        if !c.messages.isEmpty { save(c) }
    }

    func put(_ p: Provider) {
        if let i = providers.firstIndex(where: { $0.id == p.id }) { providers[i] = p } else { providers.append(p) }
        saveSettings()
    }

    func remove(_ p: Provider) {
        providers.removeAll { $0.id == p.id }
        if provider == p.id { (provider, model) = (nil, nil) }
        saveSettings()
    }

    private func saveSettings() {
        do {
            try FileManager.default.createDirectory(at: settings.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONEncoder().encode(Settings(providers: providers, provider: provider, model: model, instructions: instructions, thinking: thinking, thinkingHere: thinkingHere, ways: ways, voice: voice)).write(to: settings, options: [.atomic, .completeFileProtection])
            var f = settings, v = URLResourceValues()
            v.isExcludedFromBackup = true
            try f.setResourceValues(v)
        } catch { say("The settings could not be saved.") }
    }

    // ---- chats --------------------------------------------------------------------------------------------

    private func place(_ c: Chat) -> URL { folder.appending(path: c.id, directoryHint: .isDirectory) }
    func photo(_ name: String, in c: Chat) -> URL { place(c).appending(path: name) }

    private func save(_ c: Chat) {
        do {
            try FileManager.default.createDirectory(at: place(c), withIntermediateDirectories: true)
            var f = folder, v = URLResourceValues()
            v.isExcludedFromBackup = true
            try? f.setResourceValues(v)
            try JSONEncoder().encode(c.kept).write(to: place(c).appending(path: "chat.json"), options: [.atomic, .completeFileProtection])
            unsaved.remove(c)
        } catch {
            unsaved.insert(c)
            if UIApplication.shared.isProtectedDataAvailable { say("This chat could not be saved.") }
        }
    }

    /// The app is left: iOS may end it before an answer is done. What is there of it stays.
    func went() { for c in all where c.busy { save(c) } }

    /// The phone is open again.
    func saveRest() { for c in unsaved where all.contains(c) { save(c) } }

    func rename(_ c: Chat, _ title: String) {
        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, t != c.title else { return }
        c.title = String(t.prefix(100))
        save(c)
    }

    func delete(_ c: Chat) {
        stop(c)
        c.queued = []
        all.removeAll { $0 === c }
        try? FileManager.default.removeItem(at: place(c))
    }

    nonisolated static func title(of text: String) -> String {
        let line = text.split(whereSeparator: \.isNewline).first.map { $0.trimmingCharacters(in: .whitespaces) } ?? ""
        guard line.count > 60 else { return line.isEmpty ? "Photo" : line }
        let cut = line.prefix(60)
        return (cut.lastIndex(of: " ").map { String(cut[..<$0]) } ?? String(cut)) + "…"
    }

    // ---- talking ---------------------------------------------------------------------------------------------

    /// False: nothing was sent, and the message belongs back into the field.
    func send(_ m: Outgoing, to c: Chat) -> Bool {
        if c.busy {
            c.queued.append(m)
            c.sends += 1
            return true
        }
        guard add(m, to: c) else { return false }
        reply(in: c)
        return true
    }

    /// Do not wait for the end of the answer: it ends here, and what was waiting is sent.
    func sendNow(_ c: Chat) {
        stop(c)
        next(c)
    }

    /// Everything that waited, as messages of their own with one answer.
    private func next(_ c: Chat) {
        guard !c.queued.isEmpty else { return }
        let waiting = c.queued
        c.queued = []
        for (i, m) in waiting.enumerated() where !add(m, to: c) {
            c.queued = Array(waiting[i...])
            return
        }
        reply(in: c)
    }

    /// Stop the answer; what was waiting goes back into the field.
    func interrupt(_ c: Chat) -> Outgoing? {
        stop(c)
        return takeBack(c)
    }

    func takeBack(_ c: Chat) -> Outgoing? {
        guard !c.queued.isEmpty else { return nil }
        defer { c.queued = [] }
        return Outgoing(text: c.queued.map(\.text).filter { !$0.isEmpty }.joined(separator: "\n"), images: Array(c.queued.flatMap(\.images).prefix(Draft.mostImages)))
    }

    private func add(_ m: Outgoing, to c: Chat) -> Bool {
        guard choice(c) != nil else {
            say("Choose a model first.")
            return false
        }
        let new = Message(user: true, text: m.text)
        do {
            try FileManager.default.createDirectory(at: place(c), withIntermediateDirectories: true)
            for p in m.images {
                let name = "\(p.id.uuidString).jpg"
                try p.jpeg.write(to: photo(name, in: c), options: [.atomic, .completeFileProtection])
                new.photos.append(name)
            }
        } catch {
            say("The photo could not be saved.")
            return false
        }
        if c.messages.isEmpty { c.title = Self.title(of: m.text) }
        c.messages.append(new)
        return true
    }

    /// Answer the last message of the user, in place of whatever came after it.
    func reply(in c: Chat) {
        guard let last = c.messages.lastIndex(where: \.user), let (p, model) = choice(c) else { return say("Choose a model first.") }
        stop(c)
        c.messages.removeSubrange((last + 1)...)
        (c.provider, c.model, c.updated) = (p.id, model, .now)
        c.sends += 1
        all.removeAll { $0 === c }
        all.insert(c, at: 0)
        save(c)
        let turns = c.messages.map { (user: $0.user, text: $0.text, photos: $0.photos.map { photo($0, in: c) }) }
        let answer = Message(user: false)
        answer.model = model
        answer.live = true
        c.messages.append(answer)
        let (instructions, level) = (instructions, p.onPhone ? thinkingHere : thinking)
        let key = "\(p.id) \(model) \(level == .off)"
        var order = p.onPhone ? [.plain] : p.ways(level)
        if let w = ways[key], order.contains(w) { order = [w] + order.filter { $0 != w } }
        c.answering = Task {
            let began = Date.now
            // What came is shown some 25 times a second, however small the pieces are.
            var text = "", thinking = "", cut = false, shown = ContinuousClock.now
            @MainActor func show() {
                if Task.isCancelled || (text.isEmpty && thinking.isEmpty) { return }
                if !text.isEmpty, answer.text.isEmpty, answer.seconds == nil, !(answer.thinking + thinking).isEmpty { answer.seconds = Date.now.timeIntervalSince(began) }
                if !thinking.isEmpty { answer.thinking += thinking }
                if !text.isEmpty { answer.text += text }
                (text, thinking, shown) = ("", "", .now)
            }
            do {
                for (i, way) in order.enumerated() {
                    do {
                        let pieces = if p.onPhone {
                            try local.answer(model, turns.filter { !$0.text.isEmpty || !$0.photos.isEmpty }.map { .init(user: $0.user, text: $0.text, photos: $0.photos.map { _ in Data() }) }, instructions: instructions, level)
                        } else { p.answer(try await Self.body(p, model: model, instructions: instructions, turns, level, way)) }
                        for try await piece in pieces {
                            switch piece {
                            case .text(let t): text += t
                            case .thinking(let t): thinking += t
                            case .cut: cut = true
                            }
                            if .now - shown > .milliseconds(40) { show() }
                        }
                        if !p.onPhone, ways[key] != way {
                            ways[key] = way
                            saveSettings()
                        }
                        break
                    } catch let e as Provider.Refused where [400, 422].contains(e.code) && i < order.count - 1 {
                        // Not in this way; the next one asks for less.
                        continue
                    }
                }
                show()
                if cut, !Task.isCancelled { answer.error = "The answer is longer than \(p.onPhone ? "this model can write" : "the service allows"), and ends here." }
            } catch {
                show()
                if !Task.isCancelled { answer.error = (error as? URLError).map(Self.words) ?? error.localizedDescription }
            }
            if Task.isCancelled { return }
            answer.live = false
            if all.contains(c) { save(c) }
            next(c)
        }
    }

    @concurrent private nonisolated static func body(_ p: Provider, model: String, instructions: String, _ turns: [(user: Bool, text: String, photos: [URL])], _ thinking: Provider.Thinking, _ way: Provider.Way) async throws -> JSON {
        p.body(model: model, instructions: instructions, turns: try turns.filter { !$0.text.isEmpty || !$0.photos.isEmpty }.map { t in
            .init(user: t.user, text: t.text, photos: try t.photos.map { try Data(contentsOf: $0) })
        }, thinking: thinking, way: way)
    }

    private static func words(_ e: URLError) -> String {
        switch e.code {
        case .notConnectedToInternet, .dataNotAllowed: "There is no internet connection."
        case .cannotFindHost, .dnsLookupFailed, .cannotConnectToHost: "The service cannot be reached. Check its address in Settings."
        case .timedOut: "The service did not answer."
        case .networkConnectionLost: "The connection was lost."
        default: e.localizedDescription
        }
    }

    func stop(_ c: Chat) {
        c.answering?.cancel()
        c.answering = nil
        guard let last = c.messages.last, last.live else { return }
        last.live = false
        // Stopped before anything was said.
        if last.text.isEmpty, last.thinking.isEmpty { c.messages.removeLast() }
        if all.contains(c) { save(c) }
    }

    /// Take back a message and all that came after it, to write it anew.
    func edit(_ m: Message, in c: Chat) -> Outgoing? {
        guard let i = c.messages.firstIndex(where: { $0 === m }) else { return nil }
        stop(c)
        let back = Outgoing(text: m.text, images: m.photos.compactMap { try? Photo(Data(contentsOf: photo($0, in: c))) })
        for gone in c.messages[i...] { for p in gone.photos { try? FileManager.default.removeItem(at: photo(p, in: c)) } }
        c.messages.removeSubrange(i...)
        if c.messages.isEmpty { delete(c) } else { save(c) }
        return back
    }

    func find(_ words: String) -> [Chat] {
        let w = words.lowercased().split(separator: " ")
        return all.filter { c in w.allSatisfy { x in c.title.lowercased().contains(x) || c.messages.contains { $0.text.lowercased().contains(x) } } }
    }
}
