// Models that run on this phone: fetched when the user asks for it, in memory only while they answer.
//
//   <support>/Models/<id>.gguf     a model, whole and checked
//   <support>/Models/<id>.part     the same while it is being fetched, in pieces of 64 MB
//   <support>/Models/<id>.have     which pieces are there
import CryptoKit
import Foundation
import Observation
import UIKit

nonisolated struct LocalModel: Codable, Identifiable, Equatable, Sendable {
    /// The name of its file.
    var id: String
    /// What people read, and what a chat remembers.
    var name: String
    var about: String
    var address: String
    var bytes: Int64
    var sha256: String

    /// Always one certain version of the file. More can be added to an app of one's own: see docs/IPHONE.md.
    static let known: [LocalModel] = [
        .init(id: "gemma-4-e2b", name: "Gemma 4 E2B", about: "By Google. For texts, translations and questions, in many languages.",
              address: "https://huggingface.co/google/gemma-4-E2B-it-qat-q4_0-gguf/resolve/675cff42a74c774d6cb76f76d8eacb49b48c9b93/gemma-4-E2B_q4_0-it.gguf",
              bytes: 3_349_516_256, sha256: "fa401b55b07ee70a54c6dae3903c783a6e65064312529ea57175cb5f8dec6634"),
        .init(id: "gemma-4-e2b-uncensored", name: "Gemma 4 E2B uncensored", about: "The same model without its refusals.",
              address: "https://huggingface.co/huihui-ai/Huihui-gemma-4-E2B-it-qat-q4_0-unquantized-abliterated-GGUF/resolve/e38a3cdcf55879424c971d0961ea70b82870b989/Huihui-gemma-4-E2B-it-qat-q4_0-unquantized-abliterated-Q4_K.gguf",
              bytes: 3_416_118_240, sha256: "6bc1f421ba870b01a2efbb6904a28bda0ae3ccde57b18eb5e9203c3db05effe9"),
    ]

    /// What draws, in three files.
    static let painter = LocalPainter(name: "FLUX.2 klein 4B", about: "By Black Forest Labs. Draws and paints, and makes pictures like photos, with words in them too. About a minute for each.", parts: [
        .init(id: "flux2-klein-4b", name: "", about: "", address: "https://huggingface.co/unsloth/FLUX.2-klein-4B-GGUF/resolve/a09d5bb51ac4000ccd9643d10e9db3ed14200508/flux-2-klein-4b-Q4_0.gguf", bytes: 2_460_394_048, sha256: "d7d4c306c1ad9568a26d33cfd32a35aefdb180ca134e76e40d7acdf04b7e62f5"),
        .init(id: "flux2-klein-4b-words", name: "", about: "", address: "https://huggingface.co/unsloth/Qwen3-4B-GGUF/resolve/22c9fc8a8c7700b76a1789366280a6a5a1ad1120/Qwen3-4B-Q4_K_M.gguf", bytes: 2_497_281_312, sha256: "f6f851777709861056efcdad3af01da38b31223a3ba26e61a4f8bf3a2195813a"),
        .init(id: "flux2-klein-4b-paint", name: "", about: "", address: "https://huggingface.co/Comfy-Org/flux2-klein-4B/resolve/5b3abca5c0dc1ecd4eaf3340868d09063fc1c965/split_files/vae/flux2-vae.safetensors", bytes: 336_211_292, sha256: "868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3"),
    ])

    static func drawer() -> LocalPainter {
        #if DEBUG
        // Tests: three files of four letters, and a picture that Brush.swift makes up in the simulator.
        if let a = ProcessInfo.processInfo.environment["CODING_PAINTER"] { return .init(name: painter.name, about: painter.about, parts: painter.parts.map { .init(id: $0.id, name: "", about: "", address: a, bytes: 4, sha256: "8950abfda7b727630760dd35bcf5c3daa7631aff223a90f7728c0d2521dde10c") }) }
        #endif
        return painter
    }

    static func all() -> [LocalModel] {
        #if DEBUG
        if let f = ProcessInfo.processInfo.environment["CODING_MODELS"], let d = f.data(using: .utf8), let m = try? JSONDecoder().decode([LocalModel].self, from: d) { return m }
        #endif
        let own = Bundle.main.url(forResource: "own-models", withExtension: "json").flatMap { try? Data(contentsOf: $0) }.flatMap { try? JSONDecoder().decode([LocalModel].self, from: $0) } ?? []
        return known + own
    }
}

/// A model that draws: several files that are only of use together.
nonisolated struct LocalPainter: Equatable, Identifiable, Sendable {
    var id: String { name }
    let name: String
    let about: String
    let parts: [LocalModel]
    var bytes: Int64 { parts.reduce(0) { $0 + $1.bytes } }
}

@Observable final class LocalModels {
    enum State: Equatable { case none, loading(Int64), paused(Int64), checking, ready, failed(String) }

    /// Those one can talk to, …
    let talkers: [LocalModel]
    /// … the one that draws, and all files of both.
    let painter: LocalPainter
    var all: [LocalModel] { talkers + painter.parts }
    private(set) var states: [String: State] = [:]
    /// It is being put into memory.
    private(set) var waking = false

    /// Downloads, and the models as long as the user has no folder of their own for them (Keep.swift).
    @ObservationIgnored private let folder: URL
    @ObservationIgnored private var kept: URL?
    @ObservationIgnored private let piece: Int64
    @ObservationIgnored private let engine = Engine()
    @ObservationIgnored private var awake: String?
    @ObservationIgnored private var answers = 0
    @ObservationIgnored private var rest: Task<Void, Never>?
    @ObservationIgnored private var session: URLSession?
    /// The pieces that were asked for, and how much of each has come. A few come at a time, so that whole ones are there
    /// soon; the others wait, until the app is left and iOS goes on alone.
    @ObservationIgnored private var asked: [String: [Int: Piece]] = [:]
    @ObservationIgnored private var tries: [String: Int] = [:]
    @ObservationIgnored private var away = false
    private struct Piece { let task: URLSessionDownloadTask; var got: Int64 = 0, going = false }
    private static let atOnce = 4
    /// The pieces that are there, as last read from their list.
    @ObservationIgnored private var had: [String: Set<Int>] = [:]

    init(support: URL, all: [LocalModel] = LocalModel.all(), piece: Int64 = 64 << 20, kept: URL? = nil, painter: LocalPainter = LocalModel.drawer()) {
        self.kept = kept
        self.painter = painter
        folder = support.appending(path: "Models", directoryHint: .isDirectory)
        (self.talkers, self.piece) = (all, piece)
        for m in self.all { states[m.id] = FileManager.default.fileExists(atPath: whole(m).path(percentEncoded: false)) ? .ready : have(m).isEmpty ? State.none : have(m).count == pieces(m) ? .checking : .paused(Int64(have(m).count) * piece) }
    }

    var ready: [LocalModel] { talkers.filter { states[$0.id] == .ready } }
    var painters: [LocalPainter] { painter.parts.allSatisfy { states[$0.id] == .ready } ? [painter] : [] }
    /// How far a picture is that is being drawn.
    private(set) var drawn: Double?

    /// Its files as one.
    var painterState: State {
        let all = painter.parts.map { ($0, state($0)) }
        for case (_, .failed(let why)) in all { return .failed(why) }
        let got = all.reduce(Int64(0)) { sum, p in
            switch p.1 {
            case .ready, .checking: sum + p.0.bytes
            case .loading(let n), .paused(let n): sum + n
            default: sum
            }
        }
        if all.contains(where: { if case .loading = $0.1 { true } else { false } }) { return .loading(got) }
        if all.allSatisfy({ $0.1 == .ready }) { return .ready }
        if all.contains(where: { $0.1 == .checking }) { return .checking }
        return got > 0 ? .paused(got) : .none
    }
    func fetchPainter() { painter.parts.forEach(fetch) }
    func pausePainter() { painter.parts.forEach(pause) }
    func deletePainter() { painter.parts.forEach(delete) }

    func state(_ m: LocalModel) -> State { states[m.id] ?? .none }
    /// Whether a part of it was fetched before.
    func begun(_ m: LocalModel) -> Bool { !have(m).isEmpty }
    /// In a few words, for the settings.
    var summary: String {
        if states.values.contains(where: { if case .loading = $0 { true } else { false } }) { return "Downloading" }
        let have = ready.map(\.name) + painters.map(\.name)
        return have.isEmpty ? "No model yet" : have.joined(separator: ", ")
    }

    private nonisolated static func file(_ id: String, _ end: String, in folder: URL) -> URL { folder.appending(path: "\(id).\(end)") }
    private func file(_ m: LocalModel, _ end: String) -> URL { Self.file(m.id, end, in: folder) }
    /// The model itself, wherever it is.
    private func whole(_ m: LocalModel) -> URL {
        if let k = kept.map({ Self.file(m.id, "gguf", in: $0) }), FileManager.default.fileExists(atPath: k.path(percentEncoded: false)) { return k }
        return file(m, "gguf")
    }

    /// Into the folder that stays when the app is deleted. On the same disk this takes no time, however large it is.
    private func moveOut(_ m: LocalModel) {
        guard let kept, FileManager.default.fileExists(atPath: file(m, "gguf").path(percentEncoded: false)) else { return }
        let to = Self.file(m.id, "gguf", in: kept)
        try? FileManager.default.createDirectory(at: kept, withIntermediateDirectories: true)
        // Downloaded again while the folder could not be reached: one of them is enough.
        try? FileManager.default.removeItem(at: to)
        try? FileManager.default.moveItem(at: file(m, "gguf"), to: to)
    }

    /// Not kept any more: the models come back into the app.
    func leave() {
        for m in all where state(m) == .ready {
            let inside = file(m, "gguf")
            if whole(m) != inside {
                try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                try? FileManager.default.moveItem(at: whole(m), to: inside)
            }
        }
        kept = nil
        for m in all where state(m) == .ready && !FileManager.default.fileExists(atPath: file(m, "gguf").path(percentEncoded: false)) { states[m.id] = State.none }
    }

    /// The user has chosen such a folder. What is in it already is looked at before it is used, unless it is `known`: the
    /// folder that was used until now, and that iOS did not give for a while.
    func keep(in new: URL?, known: Bool = false) {
        kept = new
        for m in all {
            if state(m) == .ready {
                moveOut(m)
                if !FileManager.default.fileExists(atPath: whole(m).path(percentEncoded: false)) { states[m.id] = State.none }
            }
            guard let new, ![.ready, .checking].contains(state(m)) else { continue }
            let f = Self.file(m.id, "gguf", in: new)
            guard ((try? f.resourceValues(forKeys: [.fileSizeKey]))?.fileSize).map(Int64.init) == m.bytes else { continue }
            // Nothing has to be downloaded that is there.
            drop(m)
            states[m.id] = .checking
            Task {
                var right = known
                if !right { right = await Self.sum(of: f) == m.sha256 }
                if right { for end in ["part", "have"] { try? FileManager.default.removeItem(at: file(m, end)) } }
                states[m.id] = right ? .ready : have(m).isEmpty ? State.none : .paused(Int64(have(m).count) * piece)
            }
        }
    }

    fileprivate nonisolated static func have(_ id: String, in folder: URL) -> Set<Int> { (try? Data(contentsOf: file(id, "have", in: folder))).flatMap { try? JSONDecoder().decode(Set<Int>.self, from: $0) } ?? [] }
    private func have(_ m: LocalModel) -> Set<Int> { Self.have(m.id, in: folder) }
    private func pieces(_ m: LocalModel) -> Int { Int((m.bytes + piece - 1) / piece) }

    // ---- getting one -------------------------------------------------------------------------------------

    func start() {
        let c = NotificationCenter.default
        // Before the app is out of sight: what is sent to the GPU after that fails.
        c.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: nil) { _ in Reins.hold(true) }
        c.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil) { _ in Reins.hold(false) }
        for n in [UIApplication.didEnterBackgroundNotification, UIApplication.didReceiveMemoryWarningNotification] {
            c.addObserver(forName: n, object: nil, queue: nil) { [weak self] _ in MainActor.assumeIsolated { self?.sleepIfIdle() } }
        }
        c.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { [weak self] _ in MainActor.assumeIsolated { self?.left(true) } }
        c.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil) { [weak self] _ in MainActor.assumeIsolated { self?.left(false) } }
        goOn()
    }

    private func left(_ now: Bool) {
        away = now
        for m in all { pump(m) }
    }

    /// Go on with what was begun before: iOS downloads also while the app is not running.
    func goOn() {
        for m in all where state(m) == .checking { check(m) }
        guard all.contains(where: { FileManager.default.fileExists(atPath: file($0, "part").path(percentEncoded: false)) }) else { return }
        Task {
            let tasks = await connection().allTasks.compactMap { t in Porter.what(t).map { ($0, t as! URLSessionDownloadTask) } }
            for m in all where asked[m.id] == nil && state(m) != .checking && state(m) != .ready {
                let mine = tasks.filter { $0.0.id == m.id && [.running, .suspended].contains($0.1.state) }
                guard !mine.isEmpty else { continue }
                asked[m.id] = Dictionary(mine.map { ($0.0.piece, Piece(task: $0.1, got: $0.1.countOfBytesReceived, going: $0.1.state == .running)) }) { $1 }
                states[m.id] = asked[m.id]!.values.contains(where: \.going) ? .loading(0) : .paused(0)
                ask(m)
            }
        }
    }

    private func connection() -> URLSession {
        if let session { return session }
        // One per folder: tests have their own.
        let c = URLSessionConfiguration.background(withIdentifier: "io.github.aes-gcm.coding.models.\(folder.deletingLastPathComponent().lastPathComponent)")
        c.sessionSendsLaunchEvents = false
        c.httpMaximumConnectionsPerHost = 4
        c.httpCookieStorage = nil
        let s = URLSession(configuration: c, delegate: Porter(folder: folder, piece: piece) { [weak self] id, news in Task { @MainActor in self?.heard(id, news) } }, delegateQueue: nil)
        session = s
        return s
    }

    func fetch(_ m: LocalModel) {
        switch state(m) { case .loading, .ready, .checking: return; default: break }
        do {
            let fm = FileManager.default
            try fm.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
            var f = folder, v = URLResourceValues()
            v.isExcludedFromBackup = true
            try? f.setResourceValues(v)
            let need = m.bytes - Int64(have(m).count) * piece + 300_000_000
            let free = try folder.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]).volumeAvailableCapacityForImportantUsage ?? .max
            guard free > need else { throw Failure("There is not enough room on this iPhone: it needs \(Self.size(need)), and \(Self.size(max(0, free))) are free.") }
            let part = file(m, "part").path(percentEncoded: false)
            if !fm.fileExists(atPath: part) {
                try? fm.removeItem(at: file(m, "have"))
                guard fm.createFile(atPath: part, contents: nil, attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]) else { throw Failure("The model cannot be saved on this iPhone.") }
            }
        } catch {
            states[m.id] = .failed(error.localizedDescription)
            return
        }
        tries[m.id] = 0
        states[m.id] = .loading(0)
        ask(m)
    }

    /// Ask for every piece that is neither there nor asked for already.
    private func ask(_ m: LocalModel) {
        guard let url = URL(string: m.address) else { return }
        var now = asked[m.id] ?? [:]
        let have = have(m)
        had[m.id] = have
        for i in 0 ..< pieces(m) where !have.contains(i) && now[i] == nil {
            var r = URLRequest(url: url)
            r.setValue("bytes=\(Int64(i) * piece)-\(min(m.bytes, Int64(i + 1) * piece) - 1)", forHTTPHeaderField: "Range")
            let t = connection().downloadTask(with: r)
            t.taskDescription = "\(m.id) \(i)"
            now[i] = Piece(task: t)
        }
        asked[m.id] = now
        pump(m)
        show(m)
    }

    private func pump(_ m: LocalModel) {
        guard case .loading = state(m), let now = asked[m.id] else { return }
        let wait = now.filter { !$0.value.going }.keys.sorted()
        for i in wait.prefix(away ? wait.count : max(0, Self.atOnce - (now.count - wait.count))) {
            asked[m.id]?[i]?.going = true
            now[i]?.task.resume()
        }
    }

    private func show(_ m: LocalModel) {
        let have = had[m.id] ?? []
        let sum = min(m.bytes, Int64(have.count) * piece + (asked[m.id] ?? [:]).filter { !have.contains($0.key) }.values.reduce(0) { $0 + $1.got })
        switch state(m) {
        case .loading: states[m.id] = .loading(sum)
        case .paused: states[m.id] = .paused(sum)
        default: break
        }
    }

    /// Stop for now. What has come is kept, also of the pieces that are not whole.
    func pause(_ m: LocalModel) {
        guard case .loading(let sum) = state(m) else { return }
        states[m.id] = .paused(sum)
        for i in (asked[m.id] ?? [:]).keys where asked[m.id]?[i]?.going == true {
            asked[m.id]?[i]?.task.suspend()
            asked[m.id]?[i]?.going = false
        }
    }

    private func drop(_ m: LocalModel) {
        for p in (asked.removeValue(forKey: m.id) ?? [:]).values { p.task.cancel() }
    }

    func delete(_ m: LocalModel) {
        drop(m)
        try? FileManager.default.removeItem(at: whole(m))
        for end in ["gguf", "part", "have"] { try? FileManager.default.removeItem(at: file(m, end)) }
        states[m.id] = State.none
        if awake == m.id { sleepIfIdle() }
    }

    fileprivate nonisolated enum News: Sendable { case got(Int, Int64), there(Int), failed(Int, String) }

    private func heard(_ id: String, _ n: News) {
        guard let m = all.first(where: { $0.id == id }) else { return }
        switch n {
        case .got(let i, let b):
            asked[id]?[i]?.got = b
            show(m)
        case .there(let i):
            asked[id]?[i] = nil
            tries[id] = 0
            had[id] = have(m)
            if had[id]?.count == pieces(m), state(m) != .checking, state(m) != .ready {
                drop(m)
                check(m)
            } else {
                pump(m)
                show(m)
            }
        case .failed(let i, let why):
            guard asked[id]?[i] != nil else { return }
            asked[id]?[i] = nil
            tries[id, default: 0] += 1
            guard tries[id]! < 12 else {
                drop(m)
                states[id] = .failed(why)
                return
            }
            Task {
                try? await Task.sleep(for: .seconds(min(20, 2 * tries[id]!)))
                if asked[id] != nil { ask(m) }
            }
        }
    }

    /// Whether it is really the file that was meant, byte by byte.
    private func check(_ m: LocalModel) {
        states[m.id] = .checking
        let (part, whole) = (file(m, "part"), file(m, "gguf"))
        Task {
            let right = await Self.sum(of: part) == m.sha256
            do {
                guard right else { throw Failure("The download was damaged. Try it again.") }
                try FileManager.default.moveItem(at: part, to: whole)
                try? FileManager.default.removeItem(at: file(m, "have"))
                moveOut(m)
                states[m.id] = .ready
            } catch {
                for end in ["part", "have"] { try? FileManager.default.removeItem(at: file(m, end)) }
                states[m.id] = .failed(error.localizedDescription)
            }
        }
    }

    @concurrent nonisolated static func sum(of f: URL) async -> String? {
        guard let h = try? FileHandle(forReadingFrom: f) else { return nil }
        defer { try? h.close() }
        var s = SHA256()
        while true {
            let more = autoreleasepool { () -> Bool in
                guard let d = try? h.read(upToCount: 4 << 20), !d.isEmpty else { return false }
                s.update(data: d)
                return true
            }
            if !more { break }
        }
        return s.finalize().map { String(format: "%02x", $0) }.joined()
    }

    /// Hears from iOS how a download goes, on a thread of its own, and puts every piece in its place.
    private nonisolated final class Porter: NSObject, URLSessionDownloadDelegate, Sendable {
        let folder: URL, piece: Int64
        let tell: @Sendable (String, News) -> Void
        init(folder: URL, piece: Int64, _ tell: @escaping @Sendable (String, News) -> Void) { (self.folder, self.piece, self.tell) = (folder, piece, tell) }

        static func what(_ t: URLSessionTask) -> (id: String, piece: Int)? {
            guard let d = t.taskDescription?.split(separator: " "), d.count == 2, let i = Int(d[1]) else { return nil }
            return (String(d[0]), i)
        }

        func urlSession(_: URLSession, downloadTask t: URLSessionDownloadTask, didWriteData n: Int64, totalBytesWritten all: Int64, totalBytesExpectedToWrite _: Int64) {
            // Some of it is enough: this is called for every little bit.
            if all / 1_000_000 != (all - n) / 1_000_000, let w = Self.what(t) { tell(w.id, .got(w.piece, all)) }
        }

        func urlSession(_: URLSession, downloadTask t: URLSessionDownloadTask, didFinishDownloadingTo f: URL) {
            guard let w = Self.what(t) else { return }
            let code = (t.response as? HTTPURLResponse)?.statusCode ?? 0
            guard code == 206 else { return tell(w.id, .failed(w.piece, code == 429 || code >= 500 ? "The place it comes from is busy. Go on in a few minutes." : "The download was refused (\(code)).")) }
            do {
                // iOS takes the file away as soon as this returns.
                let to = try FileHandle(forWritingTo: LocalModels.file(w.id, "part", in: folder)), from = try FileHandle(forReadingFrom: f)
                defer { try? to.close(); try? from.close() }
                try to.seek(toOffset: UInt64(Int64(w.piece) * piece))
                while let d = try from.read(upToCount: 4 << 20), !d.isEmpty { try to.write(contentsOf: d) }
                try to.synchronize()
                try JSONEncoder().encode(LocalModels.have(w.id, in: folder).union([w.piece])).write(to: LocalModels.file(w.id, "have", in: folder), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
                tell(w.id, .there(w.piece))
            } catch { tell(w.id, .failed(w.piece, "The model could not be saved on this iPhone.")) }
        }

        func urlSession(_: URLSession, task t: URLSessionTask, didCompleteWithError error: (any Error)?) {
            guard let w = Self.what(t), let e = error as? NSError, e.code != NSURLErrorCancelled else { return }
            tell(w.id, .failed(w.piece, e.code == NSURLErrorNotConnectedToInternet ? "There is no internet connection." : "The connection was lost. Go on when it is better."))
        }
    }

    // ---- talking to one ------------------------------------------------------------------------------------

    /// How long it may think, in tokens: a phone writes some thirty in a second.
    nonisolated static func thoughts(_ t: Provider.Thinking) -> Int? { [.off: nil, .low: 250, .medium: 750, .high: 2000][t]! }

    func answer(_ name: String, _ turns: [Provider.Turn], instructions: String, _ thinking: Provider.Thinking, tools: [Provider.Offer] = []) throws -> AsyncThrowingStream<Provider.Piece, any Error> {
        guard let m = ready.first(where: { $0.name == name }) else { throw Failure("\(name) is not on this iPhone any more. Choose another model.") }
        let (out, to) = AsyncThrowingStream.makeStream(of: Provider.Piece.self)
        let (reins, file, engine) = (Reins(), whole(m), engine)
        to.onTermination = { if case .cancelled = $0 { reins.stop() } }
        rest?.cancel()
        answers += 1
        // The phone would lock itself in the middle of a long answer.
        UIApplication.shared.isIdleTimerDisabled = true
        waking = awake != m.id
        Task {
            do {
                try await engine.wake(file)
                (awake, waking) = (m.id, false)
                try await engine.answer(turns, instructions: instructions, thoughts: Self.thoughts(thinking), tools: tools, reins) { to.yield($0) }
                to.finish()
            } catch {
                (awake, waking) = (nil, false)
                await engine.sleep()
                to.finish(throwing: error)
            }
            answers -= 1
            guard answers == 0 else { return }
            UIApplication.shared.isIdleTimerDisabled = false
            // The next question often comes soon. After that it gives the memory back.
            rest = Task {
                try? await Task.sleep(for: .seconds(120))
                if !Task.isCancelled { sleepIfIdle() }
            }
        }
        return out
    }

    @ObservationIgnored private let brush = Brush()

    /// A picture. The model that talks makes room for it.
    func draw(_ prompt: String, _ shape: Shape, with name: String) async throws -> Data {
        guard painters.contains(where: { $0.name == name }) else { throw Failure("The model that draws is not on this iPhone any more. Tell the user to choose another one: Settings, Tools, Draw with.") }
        guard drawn == nil else { throw Failure("Another picture is being drawn right now. Draw them one after the other.") }
        guard ProcessInfo.processInfo.physicalMemory > 7_000_000_000 else { throw Failure("This iPhone does not have enough memory to draw.") }
        if answers == 0, awake != nil {
            awake = nil
            await engine.sleep()
        }
        let reins = Reins(), p = painter.parts.map(whole), (w, h) = [.square: (640, 640), .portrait: (512, 768), .landscape: (768, 512)][shape]!
        drawn = 0
        UIApplication.shared.isIdleTimerDisabled = true
        defer {
            drawn = nil
            UIApplication.shared.isIdleTimerDisabled = answers > 0
        }
        return try await withTaskCancellationHandler {
            try await brush.draw(prompt, width: w, height: h, with: .init(model: p[0], words: p[1], paint: p[2]), reins) { d in Task { @MainActor [weak self] in if self?.drawn != nil { self?.drawn = d } } }
        } onCancel: { reins.stop() }
    }

    private func sleepIfIdle() {
        guard answers == 0, awake != nil else { return }
        awake = nil
        Task { await engine.sleep() }
    }

    static func size(_ b: Int64) -> String { b.formatted(.byteCount(style: .file).locale(.init(identifier: "en_US"))) }
}

extension Provider {
    nonisolated static let phone = "this-iphone"
    nonisolated var onPhone: Bool { id == Self.phone }
}
