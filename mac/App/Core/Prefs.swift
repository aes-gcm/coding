// The settings of coding as the engine tells them (src/window/settings.ts). They are changed there, one at a time.
import Foundation

nonisolated struct Prefs: Sendable {
    let j: JSON
    let models: [Model]
    init(_ j: JSON) { (self.j, models) = (j, j["models"].array.compactMap(Model.init)) }

    struct Key: Sendable {
        let shown: String, state: String
        init(_ j: JSON) { (shown, state) = (j["shown"].string ?? "", j["state"].string ?? "none") }
    }
    struct Provider: Identifiable, Sendable {
        let id: String, name: String, format: String, address: String, proxy: String, key: Key
        init(_ j: JSON) { (id, name, format, address, proxy, key) = (j["key"].string ?? "", j["name"].string ?? "", j["format"].string ?? "", j["address"].string ?? "", j["proxy"].string ?? "", Key(j["apiKey"])) }
    }
    struct Group: Identifiable, Sendable {
        struct Entry: Identifiable, Sendable { let id: String, name: String, api: String }
        let id: String, provider: String, models: [Entry]
        init(_ j: JSON) { (id, provider, models) = (j["name"].string ?? "", j["provider"].string ?? "", j["models"].array.map { .init(id: $0["key"].string ?? "", name: $0["name"].string ?? "", api: $0["id"].string ?? "") }) }
    }
    struct Server: Identifiable, Sendable {
        let id: String, line: String, off: Bool
        init(_ j: JSON) { (id, line, off) = (j["name"].string ?? "", j["line"].string ?? "", j["disabled"].bool) }
    }

    var model: String? { j["model"].string }
    var effort: String { j["effort"].string ?? "high" }
    var mode: String { j["mode"].string ?? "auto" }
    var cycle: [String] { j["modeCycle"].strings }
    var thinking: Bool { j["ui"]["showThinking"].isNull || j["ui"]["showThinking"].bool }
    var notices: Bool { j["notifications"].string != "off" }
    var providers: [Provider] { j["providers"].array.map(Provider.init) }
    var groups: [Group] { j["groups"].array.map(Group.init) }
    var servers: [Server] { j["mcp"].array.map(Server.init) }
    var file: String { j["file"].string ?? "" }
    var home: String { j["home"].string ?? "" }
    var voiceKey: String { j["voice"]["key"].string ?? "space" }
    var voiceHeld: Bool { j["voice"]["mode"].string != "toggle" }
    var voiceOn: Bool { j["voice"]["enabled"].bool }
    /// By a path such as "voice.language".
    subscript(path: String) -> JSON { path.split(separator: ".").reduce(j) { $0[String($1)] } }
}

/// How much an agent may do by itself.
nonisolated enum Mode {
    static let all = ["auto", "ask", "edits", "plan"]
    static func name(_ m: String) -> String { ["auto": "Autonomous", "ask": "Ask", "edits": "Edits", "plan": "Plan"][m] ?? m }
    static func about(_ m: String) -> String { ["auto": "Never asks", "ask": "Asks before changes and commands", "edits": "Edits files freely, asks for commands", "plan": "Reads and plans, changes nothing"][m] ?? "" }
    static func icon(_ m: String) -> String { ["auto": "forward", "ask": "hand.raised", "edits": "pencil", "plan": "checklist"][m] ?? "forward" }
}
