// The Chat half of the app: a service that answers, added by the user with its address and key. Two ways of talking are
// known, and nearly every service speaks one of them: OpenAI's chat completions, and Anthropic's messages.
import Foundation
import Observation

nonisolated struct Provider: Codable, Identifiable, Equatable, Sendable {
    enum Format: String, Codable, CaseIterable, Sendable { case openai, anthropic }

    var id = UUID().uuidString
    var name = ""
    var format = Format.openai
    var address = ""
    var key = ""
    /// What it offers, as it said last.
    var models: [String] = []
    /// Written by hand: not every service lists its models.
    var own: [String]?
    var all: [String] { (own ?? []) + models.filter { own?.contains($0) != true } }

    /// True when it was not there yet.
    @discardableResult mutating func add(_ model: String) -> Bool {
        let m = model.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !m.isEmpty, !all.contains(m) else { return false }
        own = (own ?? []) + [m]
        return true
    }

    /// Services many people use; anything else is added by its address.
    static let known: [Provider] = [
        .init(id: "openai", name: "OpenAI", address: "https://api.openai.com/v1"),
        .init(id: "anthropic", name: "Anthropic", format: .anthropic, address: "https://api.anthropic.com/v1"),
        .init(id: "google", name: "Google Gemini", address: "https://generativelanguage.googleapis.com/v1beta/openai"),
        .init(id: "openrouter", name: "OpenRouter", address: "https://openrouter.ai/api/v1"),
        .init(id: "deepseek", name: "DeepSeek", address: "https://api.deepseek.com"),
        .init(id: "xai", name: "xAI", address: "https://api.x.ai/v1"),
    ]

    /// The address as it is written in a manual: with or without a slash, or with the name of the request at its end.
    func url(_ request: String) throws -> URL {
        var a = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !["http://", "https://"].contains(a.lowercased()) else { throw Failure("This is not an address: \(address)") }
        for end in ["/", "/chat/completions", "/messages", "/models", "/"] where a.hasSuffix(end) { a.removeLast(end.count) }
        if !a.isEmpty, !a.contains("://") { a = "https://" + a }
        guard let u = URL(string: a), ["https", "http"].contains(u.scheme), u.host() != nil else { throw Failure("This is not an address: \(address)") }
        // For Anthropic's way of talking the version is left out of the address, as its own libraries do it.
        return (format == .anthropic && u.lastPathComponent.wholeMatch(of: /v\d+\w*/) == nil ? u.appending(path: "v1") : u).appending(path: request)
    }

    func request(_ name: String, body: JSON? = nil) throws -> URLRequest {
        var r = URLRequest(url: try url(name), cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 300)
        let key = key.trimmingCharacters(in: .whitespacesAndNewlines)
        if format == .anthropic {
            r.setValue(key, forHTTPHeaderField: "x-api-key")
            r.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version")
        }
        // Services that only sound like Anthropic often want the key here.
        if !key.isEmpty, format == .openai || r.url?.host() != "api.anthropic.com" { r.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization") }
        if let body {
            r.httpMethod = "POST"
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = body.data
        }
        return r
    }

    // ---- a request --------------------------------------------------------------------------------

    /// How much a model may think before it answers.
    enum Thinking: String, Codable, CaseIterable, Sendable {
        case off, low, medium, high
        var name: String { rawValue.capitalized }
        fileprivate var tokens: Int { [.off: 0, .low: 3000, .medium: 10000, .high: 24000][self]! }
    }

    /// Services want to be asked for thoughts in different ways, and refuse what they do not know. The likely one first;
    /// what worked is remembered.
    enum Way: String, Codable, Sendable { case budget, adaptive, effort, router, toggle, plain, small }

    func ways(_ t: Thinking) -> [Way] {
        let host = (try? url("models"))?.host() ?? ""
        if format == .anthropic { return t == .off ? [.plain, .small] : host == "api.anthropic.com" ? [.adaptive, .budget, .plain, .small] : [.budget, .adaptive, .plain, .small] }
        if host.hasSuffix("openrouter.ai") { return [.router, .plain] }
        if ["deepseek.com", "z.ai", "bigmodel.cn", "moonshot.ai", "moonshot.cn"].contains(where: host.hasSuffix) { return [.toggle, .plain] }
        return [.effort, .plain]
    }

    struct Turn: Sendable {
        let user: Bool
        let text: String
        var photos: [Data] = []
        /// What an answer did before its last words.
        var rounds: [Round] = []
    }

    /// Something the model wants done, and what came of it.
    struct Call: Codable, Equatable, Sendable {
        var id: String
        var name: String
        /// JSON, as the model wrote it.
        var input: String
        var output = ""
        var failed = false
        var json: JSON { (try? JSON.parse(Data(input.utf8))) ?? .object([:]) }
    }

    /// One go of an answer that ended with calls instead of an end.
    struct Round: Equatable, Sendable {
        var text = ""
        var calls: [Call]
        /// What it thought, and the signature of it. Some services want both back as long as the answer goes on.
        var thinking = ""
        var signature: String?
    }

    /// A tool as a service wants to hear of it.
    struct Offer: Equatable, Sendable {
        let name: String
        let about: String
        let input: JSON
    }

    func body(model: String, instructions: String, turns: [Turn], thinking: Thinking = .off, way: Way = .plain, tools: [Offer] = []) -> JSON {
        let pictures = { (t: Turn) in
            t.photos.map { p -> JSON in
                format == .anthropic ? ["type": "image", "source": ["type": "base64", "media_type": "image/jpeg", "data": .string(p.base64EncodedString())]]
                    : ["type": "image_url", "image_url": ["url": .string("data:image/jpeg;base64,\(p.base64EncodedString())")]]
            }
        }
        var messages = turns.flatMap { t -> [JSON] in
            // Without tools in this request, services refuse to hear of earlier calls: only the words are left then.
            let rounds = tools.isEmpty ? [] : t.rounds
            let said = (tools.isEmpty ? t.rounds.map(\.text) + [t.text] : [t.text]).filter { !$0.isEmpty }.joined(separator: "\n\n")
            let t = Turn(user: t.user, text: said, photos: t.photos)
            let before = rounds.flatMap(round)
            if !t.user, t.text.isEmpty { return before }
            let content: JSON = t.photos.isEmpty ? .string(t.text) : .array(pictures(t) + (t.text.isEmpty ? [] : [["type": "text", "text": .string(t.text)]]))
            return before + [["role": t.user ? "user" : "assistant", "content": content]]
        }
        var b: [String: JSON] = ["model": .string(model), "stream": true]
        if format == .anthropic {
            b["max_tokens"] = .number(way == .small ? 4096 : Double(16000 + (way == .budget ? thinking.tokens : 0)))
            if !instructions.isEmpty { b["system"] = .string(instructions) }
        } else if !instructions.isEmpty { messages.insert(["role": "system", "content": .string(instructions)], at: 0) }
        b["messages"] = .array(messages)
        if !tools.isEmpty {
            b["tools"] = .array(tools.map { t in
                format == .anthropic ? ["name": .string(t.name), "description": .string(t.about), "input_schema": t.input]
                    : ["type": "function", "function": ["name": .string(t.name), "description": .string(t.about), "parameters": t.input]]
            })
        }
        switch way {
        case .budget: b["thinking"] = ["type": "enabled", "budget_tokens": .number(Double(thinking.tokens))]
        case .adaptive:
            // Anthropic sends the thoughts only when they are asked for by name; others do not know that name.
            b["thinking"] = (try? url("models"))?.host() == "api.anthropic.com" ? ["type": "adaptive", "display": "summarized"] : ["type": "adaptive"]
            b["output_config"] = ["effort": .string(thinking.rawValue)]
        case .effort: b["reasoning_effort"] = .string(thinking == .off ? "none" : thinking.rawValue)
        case .router: b["reasoning"] = thinking == .off ? ["enabled": false] : ["effort": .string(thinking.rawValue)]
        case .toggle: b["thinking"] = ["type": thinking == .off ? "disabled" : "enabled"]
        case .plain, .small: break
        }
        return .object(b)
    }

    private func round(_ r: Round) -> [JSON] {
        if format == .anthropic {
            var said: [JSON] = r.signature.map { [["type": "thinking", "thinking": .string(r.thinking), "signature": .string($0)]] } ?? []
            if !r.text.isEmpty { said.append(["type": "text", "text": .string(r.text)]) }
            said += r.calls.map { ["type": "tool_use", "id": .string($0.id), "name": .string($0.name), "input": $0.json] }
            return [["role": "assistant", "content": .array(said)],
                    ["role": "user", "content": .array(r.calls.map { ["type": "tool_result", "tool_use_id": .string($0.id), "content": .string($0.output), "is_error": .bool($0.failed)] })]]
        }
        var said: [String: JSON] = ["role": "assistant", "content": r.text.isEmpty ? .null : .string(r.text),
                                    "tool_calls": .array(r.calls.map { ["id": .string($0.id), "type": "function", "function": ["name": .string($0.name), "arguments": .string($0.input)]] })]
        if !r.thinking.isEmpty { said["reasoning_content"] = .string(r.thinking) }
        return [.object(said)] + r.calls.map { ["role": "tool", "tool_call_id": .string($0.id), "content": .string($0.output)] }
    }

    /// `call`: a part of a call, at its place among the calls of this go.
    enum Piece: Equatable, Sendable { case text(String), thinking(String), signature(String), call(Int, id: String?, name: String?, input: String), cut }

    /// Programs on one's own computer often write the thoughts into the answer, between <think> and </think>.
    struct Thoughts {
        private enum Place { case start, inside, outside }
        private var place = Place.start
        private var held = ""

        mutating func take(_ t: String) -> [Piece] {
            held += t
            var out: [Piece] = []
            if place == .start {
                let head = held.drop(while: \.isWhitespace)
                if head.hasPrefix("<think>") { (place, held) = (.inside, String(head.dropFirst(7))) } else if "<think>".hasPrefix(head) { return [] } else { place = .outside }
            }
            if place == .inside {
                if let r = held.range(of: "</think>") {
                    out.append(.thinking(String(held[..<r.lowerBound])))
                    (place, held) = (.outside, String(held[r.upperBound...].drop(while: \.isWhitespace)))
                } else {
                    // The end of the mark may still be on its way.
                    let keep = (1 ..< 8).reversed().first { held.hasSuffix("</think>".prefix($0)) } ?? 0
                    out.append(.thinking(String(held.dropLast(keep))))
                    held = String(held.suffix(keep))
                }
            }
            if place == .outside {
                out.append(.text(held))
                held = ""
            }
            return out.filter { $0 != .text("") && $0 != .thinking("") }
        }

        mutating func end() -> [Piece] {
            defer { held = "" }
            return held.isEmpty ? [] : [place == .inside ? .thinking(held) : .text(held)]
        }
    }

    /// The service understood us, and does not do what was asked.
    struct Refused: LocalizedError {
        let code: Int, text: String
        var errorDescription: String? { text }
    }

    /// One event of an answer. Throws when the service says that something went wrong.
    static func pieces(of j: JSON) throws -> [Piece] {
        if !j["error"].isNull { throw Failure(reason(j) ?? "The service reported an error.") }
        var out: [Piece] = []
        // Anthropic
        let d = j["delta"]
        if let t = d["text"].string { out.append(.text(t)) }
        if let t = d["thinking"].string { out.append(.thinking(t)) }
        if let s = d["signature"].string { out.append(.signature(s)) }
        if let t = d["partial_json"].string { out.append(.call(j["index"].int ?? 0, id: nil, name: nil, input: t)) }
        let c = j["content_block"]
        if c["type"].string == "tool_use" { out.append(.call(j["index"].int ?? 0, id: c["id"].string, name: c["name"].string, input: c["input"].object.isEmpty ? "" : String(decoding: c["input"].data, as: UTF8.self))) }
        if d["stop_reason"].string == "max_tokens" { out.append(.cut) }
        // OpenAI
        if let c = j["choices"].array.first {
            let d = c["delta"]
            if let t = d["reasoning_content"].string ?? d["reasoning"].string, !t.isEmpty { out.append(.thinking(t)) }
            if let t = d["content"].string, !t.isEmpty { out.append(.text(t)) }
            for (i, t) in d["tool_calls"].array.enumerated() {
                // Most send it in parts with a number; some send all of it at once and without one.
                let input = t["function"]["arguments"]
                out.append(.call(t["index"].int ?? i, id: t["id"].string.flatMap { $0.isEmpty ? nil : $0 }, name: t["function"]["name"].string.flatMap { $0.isEmpty ? nil : $0 }, input: input.string ?? (input.isNull ? "" : String(decoding: input.data, as: UTF8.self))))
            }
            if c["finish_reason"].string == "length" { out.append(.cut) }
        }
        return out
    }

    private static func reason(_ j: JSON) -> String? { j["error"]["message"].string ?? j["error"].string ?? j["message"].string ?? j["detail"].string }

    private static let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 300
        c.timeoutIntervalForResource = 3600
        c.urlCache = nil
        c.httpCookieStorage = nil
        return URLSession(configuration: c, delegate: NoDetours(), delegateQueue: nil)
    }()

    /// The key goes to the address it was given for, and not to where that may send us.
    private final class NoDetours: NSObject, URLSessionTaskDelegate {
        func urlSession(_: URLSession, task: URLSessionTask, willPerformHTTPRedirection _: HTTPURLResponse, newRequest r: URLRequest) async -> URLRequest? {
            r.url?.host() == task.originalRequest?.url?.host() && r.url?.scheme == task.originalRequest?.url?.scheme ? r : nil
        }
    }

    private static func check(_ r: URLResponse, _ body: () async throws -> Data) async throws {
        guard let code = (r as? HTTPURLResponse)?.statusCode, code != 200 else { return }
        let said = (try? await body()).flatMap { try? JSON.parse($0) }.flatMap(reason)
        let what = switch code {
        case 401, 403: "The key was not accepted."
        case 404: "There is no such address or model."
        case 429: "Too many requests, or no credit left."
        default: "The service answered \(code)."
        }
        throw Refused(code: code, text: said.map { "\(what) It says: \($0.prefix(400))" } ?? what)
    }

    /// The answer, as it is written.
    func answer(_ body: JSON) -> AsyncThrowingStream<Piece, any Error> {
        let (out, to) = AsyncThrowingStream.makeStream(of: Piece.self)
        let t = Task.detached {
            do {
                let r = try request(format == .anthropic ? "messages" : "chat/completions", body: body)
                let (bytes, response) = try await Self.session.bytes(for: r)
                try await Self.check(response) { try await bytes.prefix(20000).reduce(into: Data()) { $0.append($1) } }
                var line = Data(), said = false, thoughts = Thoughts()
                // By hand: Foundation's lines also end at characters that may stand in a text.
                for try await b in bytes {
                    guard b == 0x0a else { line.append(b); continue }
                    defer { line.removeAll(keepingCapacity: true) }
                    guard line.starts(with: Data("data:".utf8)), let j = try? JSON.parse(Data(line.dropFirst(5))) else { continue }
                    for p in try Self.pieces(of: j) {
                        said = true
                        if case .text(let t) = p { for x in thoughts.take(t) { to.yield(x) } } else { to.yield(p) }
                    }
                }
                for x in thoughts.end() { to.yield(x) }
                if !said { throw Failure("The service gave an empty answer.") }
                to.finish()
            } catch { to.finish(throwing: error) }
        }
        to.onTermination = { if case .cancelled = $0 { t.cancel() } }
        return out
    }

    /// One answer that comes as a whole.
    @concurrent func fetch(_ r: URLRequest) async throws -> JSON {
        let (data, response) = try await Self.session.data(for: r)
        try await Self.check(response) { data }
        let j = try JSON.parse(data)
        if !j["error"].isNull { throw Failure(Self.reason(j) ?? "The service reported an error.") }
        return j
    }

    /// Ask what it offers. Also shows whether the address and the key are right.
    @concurrent func ask() async throws -> [String] {
        let (data, response) = try await Self.session.data(for: try request("models"))
        try await Self.check(response) { data }
        let j = try? JSON.parse(data)
        let ids = (j?["data"].array ?? j?["models"].array ?? []).compactMap { $0["id"].string ?? $0["name"].string }.map { $0.hasPrefix("models/") ? String($0.dropFirst(7)) : $0 }
        guard !ids.isEmpty else { throw Failure("The service did not say which models it has.") }
        return ids
    }
}
