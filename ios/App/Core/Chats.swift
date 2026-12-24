// The conversations of the Chat half. They live on this phone only, one folder each in the app's documents, which the
// Files app shows: a copy can be made there, also when iOS no longer starts this app because its certificate ended.
//
//   Chats/<id>/chat.json   what was said
//   Chats/<id>/<n>.jpg     the photos in it
import Foundation
import Observation
import UIKit

/// Something an answer did before its last words: a thought, words in between, or the use of a tool.
@Observable final class Step: Identifiable {
    nonisolated struct Kept: Codable, Sendable { var round: Int, text: String?, thought: String?, call: Provider.Call?, seconds: Double?, widget: Widget?, picture: String? }

    let id = UUID()
    let round: Int
    let text: String, thought: String
    fileprivate(set) var call: Provider.Call?
    fileprivate(set) var widget: Widget?
    /// A file in the folder of the chat.
    fileprivate(set) var picture: String?
    fileprivate(set) var seconds: Double?
    fileprivate(set) var going = false
    let date = Date.now

    fileprivate init(_ round: Int, text: String = "", thought: String = "", call: Provider.Call? = nil, seconds: Double? = nil) { (self.round, self.text, self.thought, self.call, self.seconds) = (round, text, thought, call, seconds) }
    fileprivate convenience init(_ k: Kept) {
        self.init(k.round, text: k.text ?? "", thought: k.thought ?? "", call: k.call, seconds: k.seconds)
        widget = k.widget
        picture = k.picture
    }
    fileprivate var kept: Kept { .init(round: round, text: text.isEmpty ? nil : text, thought: thought.isEmpty ? nil : thought, call: call, seconds: seconds, widget: widget, picture: picture) }
}

@Observable final class Message: Identifiable {
    nonisolated struct Kept: Codable, Sendable {
        var user: Bool, text: String, date: Date
        var thinking: String?, photos: [String]?, model: String?, error: String?, seconds: Double?, steps: [Step.Kept]?, drawn: Bool?
    }

    let id = UUID()
    let user: Bool
    let date: Date
    fileprivate(set) var text: String
    fileprivate(set) var thinking = ""
    fileprivate(set) var steps: [Step] = []
    /// Only a picture that was asked for without a model that talks.
    fileprivate(set) var drawn = false
    /// Since when it thinks what it thinks now.
    fileprivate(set) var since: Date
    fileprivate(set) var photos: [String] = []
    fileprivate(set) var model: String?
    fileprivate(set) var error: String?
    /// How long it thought.
    fileprivate(set) var seconds: Double?
    /// It is being written.
    fileprivate(set) var live = false

    init(user: Bool, text: String = "", date: Date = .now) { (self.user, self.text, self.date, since) = (user, text, date, date) }

    fileprivate init(_ k: Kept) {
        (user, text, date, since, thinking, photos, model, error, seconds) = (k.user, k.text, k.date, k.date, k.thinking ?? "", k.photos ?? [], k.model, k.error, k.seconds)
        steps = (k.steps ?? []).map(Step.init)
        drawn = k.drawn ?? false
    }
    fileprivate var kept: Kept { .init(user: user, text: text, date: date, thinking: thinking.isEmpty ? nil : thinking, photos: photos.isEmpty ? nil : photos, model: model, error: error, seconds: seconds, steps: steps.isEmpty ? nil : steps.map(\.kept), drawn: drawn ? true : nil) }

    /// All of its words, for copying.
    var words: String { (steps.map(\.text) + [text]).filter { !$0.isEmpty }.joined(separator: "\n\n") }

    fileprivate static func short(_ c: Provider.Call) -> Provider.Call {
        var c = c
        if c.output.count > 3000 { c.output = c.output.prefix(3000) + "\n[the rest was left out]" }
        if c.output.isEmpty { (c.output, c.failed) = ("Stopped by the user.", true) }
        return c
    }

    /// What it did, for the next question. Long results are of little use by then.
    fileprivate var rounds: [Provider.Round] {
        Dictionary(grouping: steps, by: \.round).sorted { $0.key < $1.key }.compactMap { _, s in
            let calls = s.compactMap(\.call).map(Self.short)
            return calls.isEmpty ? nil : .init(text: s.map(\.text).joined(), calls: calls)
        }
    }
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
    /// A tool wants to do something that cannot be undone.
    fileprivate(set) var asks: ToolAsk?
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

    /// What a model may use, and how (Tools.swift).
    let tools = ToolBox()

    var voice = VoiceSettings() { didSet { if loaded, voice != oldValue { saveSettings() } } }

    private nonisolated struct Settings: Codable { var providers: [Provider] = [], provider: String?, model: String?, instructions: String?, thinking: Provider.Thinking?, thinkingHere: Provider.Thinking?, ways: [String: Provider.Way]?, voice: VoiceSettings?, tools: ToolSettings? }
    /// How each model wants to be asked for its thoughts, as far as that was found out.
    @ObservationIgnored private var ways: [String: Provider.Way] = [:]

    let local: LocalModels
    let keep: Keep
    /// Everything that can answer: the services, and what is on this phone.
    var sources: [Provider] { providers + (local.ready.isEmpty ? [] : [Provider(id: Provider.phone, name: "On this iPhone", models: local.ready.map(\.name))]) }

    @ObservationIgnored private let folder: URL
    /// Keys are not shown in the Files app, nor put into a backup.
    @ObservationIgnored private let settings: URL
    @ObservationIgnored private let say: (String) -> Void
    /// Answers that ended while the phone was locked, and its files closed.
    @ObservationIgnored private var unsaved: Set<Chat> = []

    init(documents: URL, support: URL, keep: Keep, say: @escaping (String) -> Void) {
        folder = documents.appending(path: "Chats", directoryHint: .isDirectory)
        settings = support.appending(path: "providers.json")
        self.say = say
        self.keep = keep
        local = LocalModels(support: support, kept: keep.models)
        tools.draw = { [weak self] in try await self?.draw($0, $1) ?? Data() }
        tools.changed = { [weak self] in if self?.loaded == true { self?.saveSettings() } }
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
            tools.settings = s.tools ?? .init()
        }
        loaded = true
        await take(from: folder)
    }

    /// The chats in a folder, as far as they are not known.
    private func take(from folder: URL) async {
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
            let d = try JSONEncoder().encode(Settings(providers: providers, provider: provider, model: model, instructions: instructions, thinking: thinking, thinkingHere: thinkingHere, ways: ways, voice: voice, tools: tools.settings))
            try d.write(to: settings, options: [.atomic, .completeFileProtection])
            keep.seal("services", d)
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
            let d = try JSONEncoder().encode(c.kept)
            try d.write(to: place(c).appending(path: "chat.json"), options: [.atomic, .completeFileProtection])
            keepCopy(c, d)
            unsaved.remove(c)
        } catch {
            unsaved.insert(c)
            if UIApplication.shared.isProtectedDataAvailable { say("This chat could not be saved.") }
        }
    }

    private func keepCopy(_ c: Chat, _ d: Data) {
        guard keep.chosen else { return }
        keep.write("Chats/\(c.id)/chat.json", d)
        for p in c.messages.flatMap({ $0.photos + $0.steps.compactMap(\.picture) }) { keep.copy(photo(p, in: c), to: "Chats/\(c.id)/\(p)") }
    }

    /// The user has opened a folder that stays when the app is deleted: first everything that is in it comes here, then
    /// everything that is here goes there. Says what came.
    func bringTogether() async -> (chats: Int, services: Int) {
        guard let root = keep.root else { return (0, 0) }
        await keep.settle()
        let had = (all.count, providers.count)
        if let d = keep.unseal("services"), let s = try? JSONDecoder().decode(Settings.self, from: d) {
            if providers.isEmpty, tools.settings == .init() {
                (providers, provider, model) = (s.providers, s.provider, s.model)
                (instructions, thinking, thinkingHere, ways, voice) = (s.instructions ?? "", s.thinking ?? .medium, s.thinkingHere ?? .off, s.ways ?? [:], s.voice ?? .init())
                tools.settings = s.tools ?? .init()
            } else { providers += s.providers.filter { p in !providers.contains { $0.id == p.id } } }
        }
        let theirs = root.appending(path: "Chats", directoryHint: .isDirectory)
        let (mine, known) = (folder, Set(all.map(\.id)))
        await Task.detached {
            let fm = FileManager.default
            try? fm.createDirectory(at: mine, withIntermediateDirectories: true)
            for f in (try? fm.contentsOfDirectory(at: theirs, includingPropertiesForKeys: nil)) ?? [] where !known.contains(f.lastPathComponent) {
                try? fm.copyItem(at: f, to: mine.appending(path: f.lastPathComponent, directoryHint: .isDirectory))
            }
        }.value
        await take(from: folder)
        copyAll()
        local.keep(in: keep.models)
        return (all.count - had.0, providers.count - had.1)
    }

    private func copyAll() {
        saveSettings()
        for c in all { if let d = try? JSONEncoder().encode(c.kept) { keepCopy(c, d) } }
    }

    /// iOS gives the folder again that this app has used before. What is in the app is newer than what is there.
    func folderIsBack() {
        keep.catchUp(copyAll)
        local.keep(in: keep.models, known: true)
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
        keep.remove("Chats/\(c.id)")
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

    /// Only a picture, without a model that talks: what was written is what is drawn.
    func sendPicture(_ m: Outgoing, to c: Chat) -> Bool {
        guard !c.busy else {
            say("Wait until this answer is done, or stop it.")
            return false
        }
        guard add(m, to: c, any: true) else { return false }
        drawPicture(of: m.text, in: c)
        return true
    }

    private func drawPicture(of words: String, in c: Chat) {
        let answer = Message(user: false), input = JSON.object(["prompt": .string(words)])
        answer.drawn = true
        let step = Step(0, call: .init(id: "call_\(UUID().uuidString.prefix(12))", name: "make_picture", input: String(decoding: input.data, as: UTF8.self)))
        (answer.live, step.going, answer.steps) = (true, true, [step])
        c.messages.append(answer)
        c.sends += 1
        c.updated = .now
        all.removeAll { $0 === c }
        all.insert(c, at: 0)
        save(c)
        c.answering = Task {
            await run(step, in: c)
            if Task.isCancelled { return }
            if step.call?.failed == true { answer.error = step.call?.output }
            answer.live = false
            if all.contains(c) { save(c) }
            next(c)
        }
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

    private func add(_ m: Outgoing, to c: Chat, any: Bool = false) -> Bool {
        guard any || choice(c) != nil else {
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
        if c.messages.last?.drawn == true, let last = c.messages.lastIndex(where: \.user) {
            // The same picture once more, and not a talk about it.
            stop(c)
            c.messages.removeSubrange((last + 1)...)
            return drawPicture(of: c.messages[last].text, in: c)
        }
        guard let last = c.messages.lastIndex(where: \.user), let (p, model) = choice(c) else { return say("Choose a model first.") }
        stop(c)
        c.messages.removeSubrange((last + 1)...)
        (c.provider, c.model, c.updated) = (p.id, model, .now)
        c.sends += 1
        all.removeAll { $0 === c }
        all.insert(c, at: 0)
        save(c)
        let turns = Self.turns(c.messages, times: !p.onPhone && !tools.offers.isEmpty, hints: p.onPhone && tools.settings.on && tools.has(.memory)) { photo($0, in: c) }
        let answer = Message(user: false)
        answer.model = model
        answer.live = true
        c.messages.append(answer)
        let level = p.onPhone ? thinkingHere : thinking
        // The time as it was after the last pause, and not as it is now: what the model has read stays the same then.
        var since = Date.distantPast, before = Date.distantPast
        for m in c.messages where m.user {
            if m.date.timeIntervalSince(before) > 1800 { since = m.date }
            before = m.date
        }
        let hereWords = ToolBox.wordsHere(now: since, text: c.messages.filter(\.user).suffix(3).map(\.text).joined(separator: "\n"), memory: tools.has(.memory) ? tools.settings.memory.map(\.text) : [])
        let key = "\(p.id) \(model) \(level == .off)"
        var order = p.onPhone ? [.plain] : p.ways(level)
        if let w = ways[key], order.contains(w) { order = [w] + order.filter { $0 != w } }
        c.answering = Task {
            // What came is shown some 25 times a second, however small the pieces are.
            var text = "", thinking = "", cut = false, shown = ContinuousClock.now
            @MainActor func show() {
                if Task.isCancelled || (text.isEmpty && thinking.isEmpty) { return }
                if !text.isEmpty, answer.text.isEmpty, answer.seconds == nil, !(answer.thinking + thinking).isEmpty { answer.seconds = Date.now.timeIntervalSince(answer.since) }
                if !thinking.isEmpty { answer.thinking += thinking }
                if !text.isEmpty { answer.text += text }
                (text, thinking, shown) = ("", "", .now)
            }
            do {
                var done: [Provider.Round] = [], offers = p.onPhone ? tools.offersHere : tools.offers
                let system = [instructions, offers.isEmpty ? "" : p.onPhone ? hereWords : tools.words].filter { !$0.isEmpty }.joined(separator: "\n\n")
                go: for round in 0 ..< Self.mostRounds {
                    var calls: [Int: Provider.Call] = [:], signature: String?
                    // Asked in every way that is known, first with the tools and then without.
                    var tries = order.map { ($0, true) }
                    if !offers.isEmpty, done.isEmpty, !p.onPhone { tries += order.map { ($0, false) } }
                    for (i, (way, armed)) in tries.enumerated() {
                        do {
                            let now = turns + (done.isEmpty ? [] : [(false, "", [], done)]), given = armed ? offers : []
                            let pieces = if p.onPhone {
                                try local.answer(model, now.filter { !$0.text.isEmpty || !$0.photos.isEmpty || !$0.rounds.isEmpty }.map { .init(user: $0.user, text: $0.text, photos: $0.photos.map { _ in Data() }, rounds: $0.rounds) }, instructions: system, level, tools: given)
                            } else { p.answer(try await Self.body(p, model: model, instructions: armed ? system : instructions, now, level, way, given)) }
                            for try await piece in pieces {
                                switch piece {
                                case .text(let t): text += t
                                case .thinking(let t): thinking += t
                                case .signature(let t): signature = (signature ?? "") + t
                                case .call(let at, let id, let name, let input):
                                    var call = calls[at] ?? .init(id: "", name: "", input: "")
                                    if let id { call.id = id }
                                    if let name { call.name = name }
                                    call.input += input
                                    calls[at] = call
                                case .cut: cut = true
                                }
                                if .now - shown > .milliseconds(40) { show() }
                            }
                            if !p.onPhone, ways[key] != way {
                                ways[key] = way
                                saveSettings()
                            }
                            if !armed { offers = [] }
                            order = [way]
                            break
                        } catch let e as Provider.Refused where [400, 404, 422].contains(e.code) && i < tries.count - 1 {
                            // Not in this way; the next one asks for less.
                            continue
                        }
                    }
                    show()
                    if calls.isEmpty || cut { break }
                    try Task.checkCancellation()
                    let wanted = calls.sorted { $0.key < $1.key }.map { c in
                        var c = c.value
                        if c.id.isEmpty { c.id = "call_\(UUID().uuidString.prefix(12))" }
                        if c.input.isEmpty { c.input = "{}" }
                        return c
                    }
                    let (said, thought) = (answer.text, answer.thinking)
                    if !thought.isEmpty { answer.steps.append(Step(round, thought: thought, seconds: answer.seconds ?? Date.now.timeIntervalSince(answer.since))) }
                    if !said.isEmpty { answer.steps.append(Step(round, text: said)) }
                    (answer.text, answer.thinking, answer.seconds) = ("", "", nil)
                    let steps = wanted.map { Step(round, call: $0) }
                    for s in steps { s.going = true }
                    answer.steps += steps
                    await run(steps, in: c)
                    try Task.checkCancellation()
                    answer.since = .now
                    // The one on this phone gets what it will see of it later too: then it need not read it again.
                    done.append(.init(text: said, calls: steps.compactMap(\.call).map { p.onPhone ? Message.short($0) : $0 }, thinking: thought, signature: signature))
                    if all.contains(c) { save(c) }
                    if round == Self.mostRounds - 1 {
                        answer.error = "It has used tools \(Self.mostRounds) times without coming to an end. Write to it to go on."
                        break go
                    }
                }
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

    private static let mostRounds = 40

    /// All calls of one go at the same time; only what has to be asked for waits for its turn.
    private func run(_ steps: [Step], in c: Chat) async {
        var ask: [(Step, String)] = []
        await withTaskGroup(of: Void.self) { g in
            for s in steps {
                guard let call = s.call else { continue }
                if let q = tools.question(call) { ask.append((s, q)) } else { g.addTask { await self.run(s, in: c) } }
            }
        }
        for (s, q) in ask where !Task.isCancelled {
            guard let call = s.call else { continue }
            let yes = await withTaskCancellationHandler {
                await withCheckedContinuation { k in
                    if Task.isCancelled { return k.resume(returning: false) }
                    c.asks = ToolAsk(question: q, detail: tools.detail(call), button: tools.button(call)) { k.resume(returning: $0) }
                }
            } onCancel: { Task { @MainActor in c.asks?.answer(false) } }
            c.asks = nil
            if yes { await run(s, in: c) } else { end(s, .init(text: "The user said no to this. Do not try it again unless they ask for it.", failed: true)) }
        }
    }

    private func run(_ s: Step, in c: Chat) async {
        guard let call = s.call else { return }
        var r = await tools.run(call)
        if let d = r.picture {
            let name = "\(UUID().uuidString).jpg"
            do {
                try d.write(to: photo(name, in: c), options: [.atomic, .completeFileProtection])
                s.picture = name
            } catch { r = .init(text: "The picture was made, but could not be saved on the phone.", failed: true) }
        }
        end(s, r)
    }

    private func end(_ s: Step, _ r: ToolResult) {
        s.call?.output = r.text
        s.call?.failed = r.failed
        s.widget = r.widget
        s.seconds = Date.now.timeIntervalSince(s.date)
        s.going = false
    }

    typealias Said = (user: Bool, text: String, photos: [URL], rounds: [Provider.Round])

    /// With tools a model has to know what time it is. Every message says when it was sent, if some time has passed since the
    /// one before: that never changes afterwards, and services can go on from what they have read already.
    private static func turns(_ m: [Message], times: Bool, hints: Bool = false, _ photo: (String) -> URL) -> [Said] {
        var last = Date.distantPast
        return m.map { m in
            var text = m.text
            if times, m.user, m.date.timeIntervalSince(last) > 600 {
                text = "[\(ToolBox.moment(m.date))]\n\(text)"
                last = m.date
            }
            // The small one on this phone takes "remember this" for this conversation only, and says that it is done.
            if hints, m.user {
                if m.text.firstMatch(of: /(?i)\bзапомни/) != nil { text += "\n[Это нужно сохранить для следующих чатов: вызови remember.]" } else if m.text.firstMatch(of: /(?i)\bremember( that| this|:)/) != nil { text += "\n[The user wants this kept for later chats: call remember.]" }
            }
            return (m.user, text, m.photos.map(photo), m.rounds)
        }
    }

    @concurrent private nonisolated static func body(_ p: Provider, model: String, instructions: String, _ turns: [Said], _ thinking: Provider.Thinking, _ way: Provider.Way, _ tools: [Provider.Offer]) async throws -> JSON {
        p.body(model: model, instructions: instructions, turns: try turns.filter { !$0.text.isEmpty || !$0.photos.isEmpty || !$0.rounds.isEmpty }.map { t in
            .init(user: t.user, text: t.text, photos: try t.photos.map { try Data(contentsOf: $0) }, rounds: t.rounds)
        }, thinking: thinking, way: way, tools: tools)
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
        for s in last.steps where s.going { end(s, .init(text: "Stopped by the user.", failed: true)) }
        c.asks = nil
        // Stopped before anything was said.
        if last.text.isEmpty, last.thinking.isEmpty, last.steps.isEmpty { c.messages.removeLast() }
        if all.contains(c) { save(c) }
    }

    /// Take back a message and all that came after it, to write it anew.
    func edit(_ m: Message, in c: Chat) -> Outgoing? {
        guard let i = c.messages.firstIndex(where: { $0 === m }) else { return nil }
        stop(c)
        let back = Outgoing(text: m.text, images: m.photos.compactMap { try? Photo(Data(contentsOf: photo($0, in: c))) })
        for gone in c.messages[i...] { for p in gone.photos + gone.steps.compactMap(\.picture) { try? FileManager.default.removeItem(at: photo(p, in: c)) } }
        c.messages.removeSubrange(i...)
        if c.messages.isEmpty { delete(c) } else { save(c) }
        return back
    }

    func find(_ words: String) -> [Chat] {
        let w = words.lowercased().split(separator: " ")
        return all.filter { c in w.allSatisfy { x in c.title.lowercased().contains(x) || c.messages.contains { $0.words.lowercased().contains(x) } } }
    }
}
