// The process behind the windows: `coding --window-engine`, one JSON object per line over its stdin and stdout
// (src/window/main.ts). The coding and the Node.js inside of the app are used, or an installed coding when it is newer.
import Foundation
import Synchronization

nonisolated final class EngineProcess: Sendable {
    enum Event: Sendable {
        case message(JSON)
        /// It is gone; what it said last.
        case ended(String)
    }

    let events: AsyncStream<Event>
    private let out: AsyncStream<Event>.Continuation
    private let process = Process()
    private let input = Pipe()
    private let queue = DispatchQueue(label: "engine")
    private let read = Mutex((rest: Data(), said: Data()))

    init(_ argv: [String]) throws {
        (events, out) = AsyncStream.makeStream()
        let (output, errors) = (Pipe(), Pipe())
        process.executableURL = URL(filePath: argv[0])
        process.arguments = Array(argv.dropFirst()) + ["--window-engine"]
        process.currentDirectoryURL = .homeDirectory
        (process.standardInput, process.standardOutput, process.standardError) = (input, output, errors)
        output.fileHandleForReading.readabilityHandler = { [weak self] h in
            let d = h.availableData
            if d.isEmpty { h.readabilityHandler = nil } else { self?.took(d) }
        }
        errors.fileHandleForReading.readabilityHandler = { [weak self] h in
            let d = h.availableData
            if d.isEmpty { h.readabilityHandler = nil } else { self?.read.withLock { $0.said = Data(($0.said + d).suffix(6000)) } }
        }
        process.terminationHandler = { [weak self] _ in
            // What it said last may still be in the pipe.
            Foundation.Thread.sleep(forTimeInterval: 0.1)
            guard let self else { return }
            out.yield(.ended(words))
            out.finish()
        }
        do { try process.run() } catch { throw Failure("coding could not be started: \(error.localizedDescription)") }
    }

    private func took(_ d: Data) {
        let lines = read.withLock { r -> [Data] in
            r.rest += d
            guard let last = r.rest.lastIndex(of: 0x0a) else { return [] }
            defer { r.rest = Data(r.rest[r.rest.index(after: last)...]) }
            return r.rest[..<last].split(separator: 0x0a).map { Data($0) }
        }
        for l in lines { if let j = try? JSON.parse(l) { out.yield(.message(j)) } }
    }

    private var words: String {
        let said = String(decoding: read.withLock { $0.said }, as: UTF8.self)
        let lines = said.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty && !$0.hasPrefix("at ") && !$0.hasPrefix("Node.js v") }
        return String((lines.last { $0.contains("Error") || $0.hasPrefix("coding: ") } ?? lines.last ?? "").prefix(400))
    }

    func send(_ j: JSON) {
        let d = j.data + [0x0a]
        // A question with pictures is large; the screen does not wait for the pipe.
        queue.async { [input] in try? input.fileHandleForWriting.write(contentsOf: d) }
    }

    /// It ends when nobody talks to it any more. The sessions go on.
    func stop() {
        queue.async { [input, process] in
            try? input.fileHandleForWriting.close()
            DispatchQueue.global().asyncAfter(deadline: .now() + 3) { if process.isRunning { process.terminate() } }
        }
    }

    // ---- which one ------------------------------------------------------------------------------------------------------

    /// "0.10.2" as numbers.
    static func version(_ s: String) -> [Int]? {
        let p = s.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: ".", omittingEmptySubsequences: false).map { Int($0) }
        return p.count == 3 && !p.contains(nil) ? p.compactMap(\.self) : nil
    }

    /// Where install.sh and updates put coding.
    static var installed: URL { ProcessInfo.processInfo.environment["CODING_INSTALL_ROOT"].map { URL(filePath: $0) } ?? .homeDirectory.appending(path: ".local/share/coding") }

    static func argv(own: URL = Bundle.main.resourceURL ?? URL(filePath: "/"), installed root: URL = installed) throws -> [String] {
        #if DEBUG
        // The coding of the repository, for trying things.
        if let s = ProcessInfo.processInfo.environment["CODING_ENGINE"], let a = try? JSON.parse(Data(s.utf8)).strings, !a.isEmpty { return a }
        #endif
        let node = own.appending(path: "node/bin/node").path, mine = own.appending(path: "coding/bin/coding.js").path, theirs = root.appending(path: "bin/coding.js").path
        guard FileManager.default.isExecutableFile(atPath: node), FileManager.default.fileExists(atPath: mine) else { throw Failure("The app is not complete. Copy it from the disk image again.") }
        let has = (try? JSON.parse(Data(contentsOf: own.appending(path: "coding/package.json"))))?["version"].string.flatMap(version) ?? [0, 0, 0]
        if let there = (try? String(contentsOf: root.appending(path: "current"), encoding: .utf8)).flatMap(version), FileManager.default.fileExists(atPath: theirs), has.lexicographicallyPrecedes(there) { return [node, theirs] }
        return [node, mine]
    }
}
