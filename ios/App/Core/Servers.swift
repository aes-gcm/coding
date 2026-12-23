// MCP servers: programs elsewhere that offer tools of their own. Only those that are reached by an address (Streamable
// HTTP): a phone cannot start programs.
import Foundation

nonisolated struct Server: Codable, Equatable, Identifiable, Sendable {
    nonisolated struct Offered: Codable, Equatable, Sendable { var name: String, about: String, input: JSON, destroys: Bool }

    var id = UUID().uuidString
    var name = ""
    var address = ""
    /// Sent with every request, such as Authorization.
    var headers: [String: String] = [:]
    var on = true
    var tools: [Offered] = []

    /// The name a model hears: services allow 64 plain characters.
    func offered(_ tool: String) -> String {
        let latin = name.applyingTransform(.toLatin, reverse: false)?.applyingTransform(.stripDiacritics, reverse: false) ?? name
        return String("\(latin)_\(tool)".map { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") ? $0 : "_" }.prefix(64))
    }

    /// What other programs keep in their settings: {"mcpServers": {"name": {"url": "…", "headers": {…}}}}, or a part of it.
    static func read(_ text: String) throws -> [Server] {
        guard let j = try? JSON.parse(Data(text.utf8)) else { throw Failure("This is not a configuration. It has to be JSON with \"mcpServers\".") }
        let all = j["mcpServers"].object.isEmpty ? j["servers"].object.isEmpty ? j["url"].isNull ? j.object : ["": j] : j["servers"].object : j["mcpServers"].object
        let found = all.sorted { $0.key < $1.key }.compactMap { name, s -> Server? in
            guard let url = s["url"].string ?? s["serverUrl"].string, let host = URL(string: url)?.host() else { return nil }
            return Server(name: name.isEmpty ? host : name, address: url, headers: s["headers"].object.compactMapValues(\.string))
        }
        guard !found.isEmpty else { throw Failure(all.values.contains { !$0["command"].isNull } ? "These servers are programs that run on a computer. Here only servers with an address (\"url\") work." : "There is no server with an address (\"url\") in it.") }
        return found
    }

    // ---- talking to it -------------------------------------------------------------------------------------

    private struct Line { var session: String?, version = "2025-06-18" }

    private func ask(_ method: String, _ params: JSON, _ line: inout Line, answer: Bool = true) async throws -> JSON {
        guard let u = URL(string: address), u.host() != nil else { throw Failure("This is not an address: \(address)") }
        var r = URLRequest(url: u, timeoutInterval: 60)
        r.httpMethod = "POST"
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.setValue("application/json, text/event-stream", forHTTPHeaderField: "Accept")
        if method != "initialize" { r.setValue(line.version, forHTTPHeaderField: "MCP-Protocol-Version") }
        if let s = line.session { r.setValue(s, forHTTPHeaderField: "Mcp-Session-Id") }
        for (k, v) in headers { r.setValue(v, forHTTPHeaderField: k) }
        var m: [String: JSON] = ["jsonrpc": "2.0", "method": .string(method), "params": params]
        if answer { m["id"] = 1 }
        r.httpBody = JSON.object(m).data
        let (bytes, response) = try await Web.session.bytes(for: r)
        let h = response as? HTTPURLResponse, code = h?.statusCode ?? 0
        if let s = h?.value(forHTTPHeaderField: "Mcp-Session-Id") { line.session = s }
        guard (200 ..< 300).contains(code) else {
            throw Failure(code == 401 || code == 403 ? "\(name) wants to know who you are (\(code)). Add its key as a header, usually Authorization: Bearer …" : code == 404 || code == 405 ? "\(name) does not speak this kind of MCP at this address (\(code)). It has to be the address for Streamable HTTP, often with /mcp at its end." : "\(name) answered \(code).")
        }
        guard answer else { return .null }
        func result(_ d: Data) throws -> JSON? {
            guard let j = try? JSON.parse(d) else { return nil }
            for x in j.array.isEmpty ? [j] : j.array where x["id"].int == 1 {
                if let e = x["error"]["message"].string { throw Failure("\(name): \(e)") }
                return x["result"]
            }
            return nil
        }
        // One JSON, or a stream of events of which one is the answer.
        let stream = h?.mimeType == "text/event-stream"
        var all = Data(), text = Data()
        for try await b in bytes {
            guard stream else {
                all.append(b)
                continue
            }
            guard b == 0x0a else {
                if b != 0x0d { all.append(b) }
                continue
            }
            if all.isEmpty {
                if let r = try result(text) { return r }
                text = Data()
            } else if all.starts(with: Data("data:".utf8)) { text += all.dropFirst(5) }
            all.removeAll(keepingCapacity: true)
        }
        if let r = try result(stream ? text : all) { return r }
        throw Failure("\(name) gave no answer.")
    }

    private func greet() async throws -> Line {
        var l = Line()
        let r = try await ask("initialize", ["protocolVersion": .string(l.version), "capabilities": [:], "clientInfo": ["name": "coding", "version": "1"]], &l)
        if let v = r["protocolVersion"].string { l.version = v }
        _ = try await ask("notifications/initialized", [:], &l, answer: false)
        return l
    }

    /// What it offers.
    @concurrent func look() async throws -> [Offered] {
        var l = try await greet(), all: [Offered] = [], next: JSON = .null
        repeat {
            let r = try await ask("tools/list", next.isNull ? [:] : ["cursor": next], &l)
            all += r["tools"].array.compactMap { t in
                t["name"].string.map { .init(name: $0, about: t["description"].string ?? t["title"].string ?? "", input: t["inputSchema"].isNull ? schema([:]) : t["inputSchema"], destroys: t["annotations"]["destructiveHint"].bool && !t["annotations"]["readOnlyHint"].bool) }
            }
            next = r["nextCursor"]
        } while !next.isNull && all.count < 200
        guard !all.isEmpty else { throw Failure("\(name) offers no tools.") }
        return all
    }

    @concurrent func call(_ tool: String, _ input: JSON) async throws -> ToolResult {
        var l = try await greet()
        let r = try await ask("tools/call", ["name": .string(tool), "arguments": input], &l)
        let parts = r["content"].array.map { c in
            switch c["type"].string {
            case "text": c["text"].string ?? ""
            case "resource": c["resource"]["text"].string ?? "[\(c["resource"]["uri"].string ?? "a file")]"
            case "resource_link": "[\(c["name"].string ?? "")](\(c["uri"].string ?? ""))"
            case let t: "[\(t ?? "something") that cannot be shown here]"
            }
        }
        let text = parts.isEmpty && !r["structuredContent"].isNull ? String(decoding: r["structuredContent"].data, as: UTF8.self) : parts.joined(separator: "\n")
        return .init(text: text.isEmpty ? "Done." : text, failed: r["isError"].bool)
    }
}

nonisolated extension JSON: Codable {
    init(from d: any Decoder) throws { self = try JSON.parse(Data(d.singleValueContainer().decode(String.self).utf8)) }
    /// As text: a schema is only passed on.
    func encode(to e: any Encoder) throws {
        var c = e.singleValueContainer()
        try c.encode(String(decoding: data, as: UTF8.self))
    }
}
