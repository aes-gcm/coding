// Who writes down what the microphone hears. All of them get mono, 16 kHz, 16 bit.
//
//   this iPhone   Apple's dictation, on the phone itself; free, and nothing leaves it
//   ElevenLabs    live, with a key of one's own (as src/voice/elevenlabs.ts does it)
//   OpenAI        or any service with the same request; the whole recording at the end
//   the computer  with its own speech-to-text, key and proxy (/voice there; src/remote/dictation.ts)
import AVFAudio
import Foundation
import Speech
import UIKit

nonisolated struct VoiceSettings: Codable, Equatable, Sendable {
    enum Service: String, Codable, CaseIterable, Sendable {
        case automatic, phone, elevenlabs, openai, computer
        var name: String {
            switch self {
            case .automatic: "Automatic"
            case .phone: "This iPhone"
            case .elevenlabs: "ElevenLabs"
            case .openai: "OpenAI, or one like it"
            case .computer: "My computer"
            }
        }
        var about: String {
            switch self {
            case .automatic: "Your computer when it is connected, otherwise this iPhone"
            case .phone: "Apple's dictation. Free, without a key, and nothing leaves the phone"
            case .elevenlabs: "Very exact, and live. With your key"
            case .openai: "OpenAI, Groq and others, by address and key"
            case .computer: "With the service that is set up in /voice there"
            }
        }
    }

    var service = Service.automatic
    /// As in "ru" or "en-US"; empty: found out.
    var language = ""
    var elevenKey = ""
    var openaiAddress = "https://api.openai.com/v1"
    var openaiKey = ""
    var openaiModel = ""

    @MainActor func scribe(_ hosts: [Host]) throws -> any Scribe {
        let ready = hosts.filter { $0.phase == .ready }
        switch service {
        case .automatic: return ready.isEmpty ? PhoneScribe(language) : FirstOf([ComputerScribe(ready), PhoneScribe(language)])
        case .phone: return PhoneScribe(language)
        case .elevenlabs:
            guard !elevenKey.isEmpty else { throw Failure("The key for ElevenLabs is missing: Settings, Voice.") }
            return ElevenScribe(key: elevenKey, language: language)
        case .openai:
            guard !openaiAddress.isEmpty else { throw Failure("The address of the speech service is missing: Settings, Voice.") }
            return OpenAIScribe(Provider(address: openaiAddress, key: openaiKey), model: openaiModel, language: language)
        case .computer:
            guard !ready.isEmpty else { throw Failure(hosts.isEmpty ? "No computer is linked. Choose another service in Settings, Voice." : "Your computer is not connected right now. Settings, Voice has other services.") }
            return ComputerScribe(ready)
        }
    }
}

protocol Scribe: AnyObject {
    /// - `onText`: everything said so far
    func begin(onText: @escaping (String) -> Void, onEnd: @escaping () -> Void) async throws
    /// Comes also before `begin` is through.
    func take(_ pcm: Data)
    /// The whole text. `all`: the whole recording, for a service that lost some of it.
    func finish(_ all: Data) async throws -> String
    func cancel()
}

/// The first one that can.
final class FirstOf: Scribe {
    private let all: [any Scribe]
    private var one: (any Scribe)?
    private var early: [Data] = []
    init(_ all: [any Scribe]) { self.all = all }

    func begin(onText: @escaping (String) -> Void, onEnd: @escaping () -> Void) async throws {
        var first: (any Error)?
        for s in all {
            do {
                try await s.begin(onText: onText, onEnd: onEnd)
                one = s
                for p in early { s.take(p) }
                early = []
                return
            } catch { first = first ?? error }
        }
        throw first ?? Failure("Nobody can write this down right now.")
    }
    func take(_ pcm: Data) { if let one { one.take(pcm) } else { early.append(pcm) } }
    func finish(_ d: Data) async throws -> String { try await one?.finish(d) ?? "" }
    func cancel() { all.forEach { $0.cancel() } }
}

// ---- this iPhone ------------------------------------------------------------------------------------

final class PhoneScribe: Scribe {
    private let language: String
    private let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true)!
    private let (input, into) = AsyncStream.makeStream(of: AnalyzerInput.self)
    private var analyzer: SpeechAnalyzer?
    private var reading: Task<String, any Error>?

    init(_ language: String) { self.language = language }

    /// The languages that Apple's dictation knows.
    static func languages() async -> [Locale] { await DictationTranscriber.supportedLocales.sorted { $0.identifier < $1.identifier } }

    /// The one chosen; otherwise that of the keyboards and of the phone, in this order: one speaks as one writes.
    private func locale() async -> Locale? {
        let wanted = language.isEmpty ? UITextInputMode.activeInputModes.compactMap(\.primaryLanguage).filter { $0 != "emoji" } + Locale.preferredLanguages : [language]
        for w in wanted { if let l = await DictationTranscriber.supportedLocale(equivalentTo: Locale(identifier: w)) { return l } }
        return await DictationTranscriber.supportedLocale(equivalentTo: Locale(identifier: "en-US"))
    }

    func begin(onText: @escaping (String) -> Void, onEnd _: @escaping () -> Void) async throws {
        guard let l = await locale() else { throw Failure("This iPhone cannot write down speech. Choose another service in Settings, Voice.") }
        let t = DictationTranscriber(locale: l, contentHints: [], transcriptionOptions: [.punctuation], reportingOptions: [.volatileResults, .frequentFinalization], attributeOptions: [])
        do {
            if let r = try await AssetInventory.assetInstallationRequest(supporting: [t]) {
                // Mostly it is there already, and this is over at once.
                let word = Task {
                    try await Task.sleep(for: .seconds(1.5))
                    Phone.shared.say("Getting the language for dictation, this takes a moment")
                }
                defer { word.cancel() }
                try await r.downloadAndInstall()
            }
        } catch { throw Failure("The language for dictation could not be loaded. Check the internet connection, or choose another service in Settings, Voice.") }
        let a = SpeechAnalyzer(modules: [t])
        analyzer = a
        reading = Task {
            var done = ""
            for try await r in t.results {
                let all = Self.join(done, String(r.text.characters))
                if r.isFinal { done = all }
                onText(all.trimmingCharacters(in: .whitespaces))
            }
            return done.trimmingCharacters(in: .whitespaces)
        }
        try await a.start(inputSequence: input)
    }

    /// Parts of a speech, with a space between them unless there is one, or a mark follows.
    nonisolated static func join(_ a: String, _ b: String) -> String {
        guard let x = a.last, let y = b.first else { return a + b }
        return x.isWhitespace || y.isWhitespace || y.isPunctuation ? a + b : "\(a) \(b)"
    }

    func take(_ pcm: Data) {
        let n = AVAudioFrameCount(pcm.count / 2)
        guard n > 0, let b = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: n) else { return }
        b.frameLength = n
        pcm.withUnsafeBytes { b.int16ChannelData![0].update(from: $0.bindMemory(to: Int16.self).baseAddress!, count: Int(n)) }
        into.yield(AnalyzerInput(buffer: b))
    }

    func finish(_: Data) async throws -> String {
        into.finish()
        guard let analyzer, let reading else { return "" }
        try await analyzer.finalizeAndFinishThroughEndOfInput()
        return try await reading.value
    }

    func cancel() {
        into.finish()
        reading?.cancel()
        let a = analyzer
        Task { await a?.cancelAndFinishNow() }
    }
}

// ---- the computer -------------------------------------------------------------------------------------

final class ComputerScribe: Scribe {
    /// Sent about five times a second; and how much goes into one message when all of it is sent again.
    private static let piece = 6400, bulk = 1_500_000
    private let hosts: [Host]
    private var host: Host?
    private var id = 0
    private var waiting = Data()
    private var over = false

    /// The one in front of the user first: another one may do it when that cannot.
    init(_ hosts: [Host]) { self.hosts = hosts }

    func begin(onText: @escaping (String) -> Void, onEnd: @escaping () -> Void) async throws {
        try await begin(live: true, onText, onEnd)
        send(all: false)
    }

    private func begin(live: Bool, _ onText: @escaping (String) -> Void, _ onEnd: @escaping () -> Void) async throws {
        var first: (any Error)?
        for h in host.map({ [$0] }) ?? hosts {
            do {
                guard let id = try await h.request("voiceStart", ["live": .bool(live)])["id"].int else { throw Failure("The computer did not answer.") }
                if over { return Self.leave(h, id) }
                (host, self.id) = (h, id)
                h.onVoice = { [weak self] i, text, done in
                    guard let self, i == self.id, !over else { return }
                    onText(text)
                    if done { onEnd() }
                }
                return
            } catch { first = first ?? error }
        }
        throw first ?? Failure("Not connected right now.")
    }

    private static func leave(_ h: Host, _ id: Int) { Task { try? await h.request("voiceCancel", ["id": .number(Double(id))]) } }

    func take(_ pcm: Data) {
        waiting += pcm
        send(all: false)
    }

    private func send(all: Bool) {
        while let host, id != 0, waiting.count >= (all ? 1 : Self.piece) {
            let part = Data(waiting.prefix(Self.bulk))
            waiting = Data(waiting.dropFirst(part.count))
            let id = id
            Task {
                do { try await host.request("voiceAudio", ["id": .number(Double(id)), "pcm": .string(part.base64EncodedString())]) } catch {
                    // Lost with the connection: the end sends everything once more.
                    if self.id == id { self.id = 0 }
                }
            }
        }
    }

    func finish(_ all: Data) async throws -> String {
        defer { cancel(tell: false) }
        guard let host else { return "" }
        if id != 0 {
            send(all: true)
            // The pieces are on their way before the end is said.
            await Task.yield()
            do { return try await stop(host) } catch {
                // The computer said why: once more would not help. Unless the dictation went with the connection.
                let said = error.localizedDescription
                if id != 0, host.phase == .ready, !["is over", "did not answer", "connection was lost"].contains(where: said.contains) { throw error }
            }
        }
        for _ in 0 ..< 100 where !over && host.phase != .ready && host.known { try? await Task.sleep(for: .milliseconds(200)) }
        if over { return "" }
        (id, waiting) = (0, all)
        try await begin(live: false, { _ in }, {})
        send(all: true)
        await Task.yield()
        return try await stop(host)
    }

    private func stop(_ host: Host) async throws -> String { try await host.request("voiceStop", ["id": .number(Double(id))])["text"].string ?? "" }

    func cancel() { cancel(tell: true) }

    private func cancel(tell: Bool) {
        guard !over else { return }
        over = true
        waiting = Data()
        host?.onVoice = nil
        if tell, let host, id != 0 { Self.leave(host, id) }
    }
}

// ---- services, with a key of one's own ----------------------------------------------------------------------

private nonisolated enum Upload {
    static let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 90
        c.urlCache = nil
        return URLSession(configuration: c, delegate: Stay(), delegateQueue: nil)
    }()

    /// ElevenLabs sends those it does not serve to another page; following that would only fetch it.
    private final class Stay: NSObject, URLSessionTaskDelegate {
        func urlSession(_: URLSession, task _: URLSessionTask, willPerformHTTPRedirection _: HTTPURLResponse, newRequest _: URLRequest) async -> URLRequest? { nil }
    }

    static func wav(_ pcm: Data) -> Data {
        func le<T: FixedWidthInteger>(_ n: T) -> Data { withUnsafeBytes(of: n.littleEndian) { Data($0) } }
        return Data("RIFF".utf8) + le(UInt32(36 + pcm.count)) + Data("WAVEfmt ".utf8) + le(UInt32(16)) + le(UInt16(1)) + le(UInt16(1)) + le(UInt32(16000)) + le(UInt32(32000)) + le(UInt16(2)) + le(UInt16(16)) + Data("data".utf8) + le(UInt32(pcm.count)) + pcm
    }

    /// The whole recording in one request; the text of the answer.
    @concurrent static func send(_ pcm: Data, to name: String, _ request: URLRequest, fields: [(String, String)]) async throws -> String {
        let edge = "coding-\(UUID().uuidString)"
        var body = Data()
        for (k, v) in fields { body += Data("--\(edge)\r\nContent-Disposition: form-data; name=\"\(k)\"\r\n\r\n\(v)\r\n".utf8) }
        body += Data("--\(edge)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"audio.wav\"\r\nContent-Type: audio/wav\r\n\r\n".utf8) + wav(pcm) + Data("\r\n--\(edge)--\r\n".utf8)
        var r = request
        r.httpMethod = "POST"
        r.setValue("multipart/form-data; boundary=\(edge)", forHTTPHeaderField: "Content-Type")
        r.httpBody = body
        let (d, response) = try await session.data(for: r)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0, j = try? JSON.parse(d)
        guard code == 200 else { throw Provider.Refused(code: code, text: words(name, code, j)) }
        return (j?["text"].string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func words(_ name: String, _ code: Int, _ j: JSON?) -> String {
        let said = j.flatMap { $0["detail"]["message"].string ?? $0["detail"].string ?? $0["error"]["message"].string ?? $0["error"].string ?? $0["message"].string }
        if (300 ..< 400).contains(code) { return "\(name) is not available from this network. Turn on a VPN, or choose another service in Settings, Voice." }
        return "\(name) \(code == 401 || code == 403 ? "did not accept the key" : "answered \(code)").\(said.map { " It says: \($0.prefix(300))" } ?? "")"
    }
}

/// Writes nothing before the end: the service gets the whole recording at once.
final class OpenAIScribe: Scribe {
    private let provider: Provider, models: [String], language: String
    init(_ p: Provider, model: String, language: String) {
        provider = p
        // The newest first: not every account has it.
        models = model.isEmpty ? ["gpt-transcribe", "gpt-4o-mini-transcribe", "whisper-1"] : [model]
        self.language = String(language.prefix(2))
    }
    func begin(onText _: @escaping (String) -> Void, onEnd _: @escaping () -> Void) async throws { _ = try provider.url("models") }
    func take(_: Data) {}
    func cancel() {}

    func finish(_ all: Data) async throws -> String {
        let r = try provider.request("audio/transcriptions"), name = URL(string: provider.address)?.host() == "api.openai.com" ? "OpenAI" : r.url?.host() ?? "The service"
        for (i, m) in models.enumerated() {
            var f = [("model", m), ("response_format", "json")]
            if !language.isEmpty { f.append((m.hasPrefix("gpt-transcribe") ? "languages[]" : "language", language)) }
            do { return try await Upload.send(all, to: name, r, fields: f) } catch let e as Provider.Refused where (400 ..< 500).contains(e.code) && e.code != 401 && i < models.count - 1 && e.text.localizedCaseInsensitiveContains("model") { continue }
        }
        return ""
    }
}

/// Live over a socket. Should that fail, the whole recording goes in one request at the end.
final class ElevenScribe: Scribe {
    private let key: String, language: String
    private var socket: URLSessionWebSocketTask?
    private var committed: [String] = []
    private var partial = ""
    private var commits = 0
    private var early = Data()
    private var unsent = Data()
    private var broken = false, refused = false, ending = false, opened = false

    init(key: String, language: String) { (self.key, self.language) = (key.trimmingCharacters(in: .whitespacesAndNewlines), String(language.prefix(2))) }

    private static var base: URL {
        #if DEBUG
        if let s = ProcessInfo.processInfo.environment["CODING_ELEVEN"], let u = URL(string: s) { return u }
        #endif
        return URL(string: "https://api.elevenlabs.io")!
    }

    /// Words to expect. Without them it writes "Cloud Code", and "SSA" for SSH. As in src/voice/terms.ts; it takes 100, of 1000
    /// letters together.
    nonisolated static let terms = [
        "Claude Code", "Codex", "Cursor", "GitHub", "GitHub Actions", "GitLab", "git", "commit", "push", "pull request", "merge", "rebase", "branch", "main", "diff",
        "SSH", "API", "API key", "SDK", "CLI", "MCP", "URL", "JSON", "YAML", "SQL", "HTTP", "HTTPS", "WebSocket", "OAuth", "localhost", "endpoint", "webhook", "frontend", "backend", "middleware",
        "TypeScript", "JavaScript", "Python", "Rust", "Swift", "Node.js", "npm", "React", "Next.js", "useEffect", "Tailwind", "CSS", "HTML",
        "Docker", "Kubernetes", "Linux", "Ubuntu", "macOS", "iOS", "Xcode", "VS Code", "tmux", "Cloudflare", "Vercel", "Supabase", "Postgres", "Redis", "AWS",
        "LLM", "Claude", "Opus", "Sonnet", "GPT", "OpenAI", "Anthropic", "Gemini", "DeepSeek", "Kimi", "Qwen", "GLM", "Llama", "refactor", "deploy", "README",
    ]

    static func live(_ language: String) -> URL {
        var c = URLComponents(url: base.appending(path: "v1/speech-to-text/realtime"), resolvingAgainstBaseURL: false)!
        c.scheme = c.scheme == "https" ? "wss" : "ws"
        // no_verbatim: without "er", "um" and false starts. multilang_mode: a sentence in two languages, each in its own script.
        c.queryItems = [("model_id", "scribe_v3_live"), ("audio_format", "pcm_16000"), ("commit_strategy", "manual"), ("no_verbatim", "true"), language.isEmpty ? ("multilang_mode", "true") : ("language_code", language)].map { URLQueryItem(name: $0.0, value: $0.1) }
            + terms.map { URLQueryItem(name: "keyterms", value: $0) }
        return c.url!
    }

    private var text: String { (committed + (partial.isEmpty ? [] : [partial])).joined(separator: " ") }

    func begin(onText: @escaping (String) -> Void, onEnd _: @escaping () -> Void) async throws {
        var r = URLRequest(url: Self.live(language))
        r.setValue(key, forHTTPHeaderField: "xi-api-key")
        let s = Upload.session.webSocketTask(with: r)
        socket = s
        s.resume()
        Task {
            while let m = try? await s.receive() {
                guard case .string(let t) = m, let j = try? JSON.parse(Data(t.utf8)) else { continue }
                heard(j)
                if !ending { onText(text) }
            }
            broken = true
        }
        // It does not wait for the socket: a wrong key shows at the end, with words.
        opened = true
        send(early, commit: false)
        early = Data()
    }

    private func heard(_ j: JSON) {
        let said = (j["text"].string ?? "").trimmingCharacters(in: .whitespaces), kind = j["message_type"].string ?? ""
        switch kind {
        case "session_started", "committed_transcript_with_timestamps": break
        case "partial_transcript": if !said.isEmpty { partial = said }
        case "committed_transcript":
            if !said.isEmpty { committed.append(said) }
            partial = ""
            commits += 1
        // "There is nothing more": no failure when it answers the end.
        case "commit_throttled", "insufficient_audio_activity": refused = ending
        default: if !j["error"].isNull || kind.hasSuffix("error") || ["quota_exceeded", "rate_limited", "invalid_request"].contains(kind) { broken = true }
        }
    }

    func take(_ pcm: Data) { if opened { send(pcm, commit: false) } else { early += pcm } }

    private func send(_ pcm: Data, commit: Bool) {
        unsent += pcm
        while unsent.count >= 6400 || (commit && !unsent.isEmpty) {
            let part = Data(unsent.prefix(8000))
            unsent = Data(unsent.dropFirst(part.count))
            say(part, commit: false)
        }
        if commit { say(Data(), commit: true) }
    }

    private func say(_ pcm: Data, commit: Bool) {
        let m: JSON = ["message_type": "input_audio_chunk", "audio_base_64": .string(pcm.base64EncodedString()), "commit": .bool(commit), "sample_rate": 16000]
        socket?.send(.string(String(decoding: m.data, as: UTF8.self))) { _ in }
    }

    func finish(_ all: Data) async throws -> String {
        defer { cancel() }
        ending = true
        let before = commits
        if !broken { send(Data(), commit: true) }
        for _ in 0 ..< 120 where !broken && !refused && commits == before { try? await Task.sleep(for: .milliseconds(50)) }
        if !broken, refused || commits > before { return text }
        // Not all of it got there.
        for (i, m) in ["scribe_v3", "scribe_v2"].enumerated() {
            var r = URLRequest(url: Self.base.appending(path: "v1/speech-to-text"))
            r.setValue(key, forHTTPHeaderField: "xi-api-key")
            do { return try await Upload.send(all, to: "ElevenLabs", r, fields: [("model_id", m), ("tag_audio_events", "false"), ("no_verbatim", "true")] + Self.terms.map { ("keyterms", $0) } + (language.isEmpty ? [] : [("language_code", language)])) } catch let e as Provider.Refused where (400 ..< 500).contains(e.code) && e.code != 401 && i == 0 && e.text.localizedCaseInsensitiveContains("model") { continue }
        }
        return text
    }

    func cancel() {
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
    }
}
