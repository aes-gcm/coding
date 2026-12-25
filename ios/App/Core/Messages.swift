// What the computer says (src/remote/api.ts, src/control/protocol.ts, src/control/view.ts), as far as it is shown.
import Foundation

nonisolated struct HostInfo: Equatable, Sendable {
    let name: String, version: String
    init(_ j: JSON) { (name, version) = (j["name"].string ?? "Computer", j["version"].string ?? "") }
}

nonisolated enum AskKind: String, Sendable { case permission, question, plan }

nonisolated struct SessionSummary: Identifiable, Equatable, Sendable {
    let id: String
    let title: String, cwd: String
    let busy: Bool
    let since: Date?
    let asks: [AskKind]
    let started: Double
    let chatId: String?
    /// false: it runs an older coding and can only be restarted.
    let control: Bool
    /// In a window of the app for the Mac, and not in a terminal.
    let inWindow: Bool

    init?(_ j: JSON) {
        guard let sid = j["sid"].string else { return nil }
        id = sid
        title = j["title"].string ?? "Session"
        cwd = j["cwd"].string ?? ""
        busy = j["busy"].bool
        since = Date(ms: j["since"])
        asks = j["asks"].strings.compactMap(AskKind.init)
        started = j["started"].number ?? 0
        chatId = j["chatId"].string
        control = j["control"].bool
        inWindow = j["place"].string == "app"
    }
}

nonisolated struct ChatSummary: Identifiable, Equatable, Sendable {
    let id: String
    let title: String, cwd: String
    let updated: Double
    /// The model it was last used with.
    var model: String?

    init(id: String, title: String, cwd: String, updated: Double, model: String? = nil) { (self.id, self.title, self.cwd, self.updated, self.model) = (id, title, cwd, updated, model) }
    init?(_ j: JSON) {
        guard let id = j["id"].string else { return nil }
        self.init(id: id, title: j["title"].string ?? "Chat", cwd: j["cwd"].string ?? "", updated: j["updated"].number ?? 0, model: j["model"].string)
    }
}

nonisolated struct Model: Identifiable, Equatable, Sendable {
    let id: String, group: String, name: String
    /// What only the app for the Mac is told.
    let api: String, provider: String, price: String?, efforts: [String], context: Double, vision: Bool, noKey: Bool
    init?(_ j: JSON) {
        guard let ref = j["ref"].string else { return nil }
        (id, group, name) = (ref, j["group"].string ?? "", j["name"].string ?? ref)
        (api, provider, price, efforts) = (j["id"].string ?? "", j["provider"].string ?? "", j["price"].string, j["efforts"].strings)
        (context, vision, noKey) = (j["context"].number ?? 0, j["vision"].bool, j["noKey"].bool)
    }
}

nonisolated struct Device: Identifiable, Equatable, Sendable {
    let id: String, name: String
    let added: Double, seen: Double
    let me: Bool
    init?(_ j: JSON) {
        guard let id = j["id"].string else { return nil }
        self.id = id
        name = j["name"].string ?? "Device"
        (added, seen) = (j["added"].number ?? 0, j["seen"].number ?? 0)
        me = j["me"].bool
    }
}

nonisolated extension Date {
    init?(ms j: JSON) {
        guard let n = j.number, n > 0 else { return nil }
        self.init(timeIntervalSince1970: n / 1000)
    }
}

// ---- one entry of a conversation ---------------------------------------------------

nonisolated struct Item: Identifiable, Equatable, Sendable {
    enum Kind: String, Sendable { case user, assistant, thinking, tool, notice, compact, server, turn }

    struct Preview: Equatable, Sendable {
        var diff: String?
        var text: String?
        var added = 0, removed = 0
        var path: String?
        init?(_ j: JSON) {
            switch j["kind"].string {
            case "diff": (diff, added, removed, path) = (j["diff"].string ?? "", j["added"].int ?? 0, j["removed"].int ?? 0, j["path"].string)
            case "text": text = j["text"].string ?? ""
            default: return nil
            }
        }
    }

    struct Tool: Equatable, Sendable {
        let name: String, title: String, status: String
        let summary: String?, progress: String?
        let preview: Preview?
        /// What a sub-agent did last.
        let activity: [String]
        var running: Bool { status == "running" || status == "preparing" }

        init(_ j: JSON) {
            (name, title, status) = (j["name"].string ?? "", j["title"].string ?? "", j["status"].string ?? "")
            (summary, progress) = (j["summary"].string, j["progress"].string)
            preview = Preview(j["preview"])
            activity = j["agent"]["activity"].strings
        }
    }

    let id: String
    let kind: Kind
    let date: Date
    var text: String
    var live = false
    /// There is more of it than was sent.
    var more = false
    var ms: Double?
    var source = ""
    var images = 0
    var level = ""
    var interrupted = false
    var error: String?
    var tool: Tool?
    /// The message in the chat, for going back to it.
    var message: String?

    init?(_ j: JSON) {
        guard let id = j["id"].string, let kind = j["k"].string.flatMap(Kind.init) else { return nil }
        self.id = id
        self.kind = kind
        date = Date(ms: j["ts"]) ?? .now
        text = j["text"].string ?? ""
        (live, more, ms) = (j["live"].bool, j["more"].bool, j["ms"].number)
        (source, images, level) = (j["source"].string ?? "", j["images"].int ?? 0, j["level"].string ?? "")
        (interrupted, error) = (j["interrupted"].bool, j["error"].string)
        if kind == .tool { tool = Tool(j) }
        message = j["mid"].string
    }

    /// Written by the user, and not by another session or a program.
    var mine: Bool { kind == .user && (source == "prompt" || source == "queue") }
    var going: Bool { live || tool?.running == true }
}

nonisolated struct Detail: Equatable, Sendable {
    let text: String?, command: String?, diff: String?
    /// What the agent says that it is for.
    let about: String?
    /// The file it was about.
    let file: String?
    let images: [Data]
    init(_ j: JSON) {
        (about, file) = (j["input"]["description"].string, j["input"]["file_path"].string)
        (text, command, diff) = (j["text"].string, j["input"]["command"].string, j["diff"]["diff"].string)
        images = j["images"].array.compactMap { $0["data"].string.flatMap { Data(base64Encoded: $0) } }
    }
}

// ---- what the agent waits for --------------------------------------------------------

nonisolated struct Ask: Identifiable, Equatable, Sendable {
    struct Diff: Equatable, Sendable { let path: String, diff: String, added: Int, removed: Int, created: Bool }
    struct Permission: Equatable, Sendable {
        let tool: String, title: String, always: String
        let command: String?, description: String?, text: String?, agent: String?
        let diff: Diff?
    }
    struct Option: Equatable, Sendable { let label: String, description: String? }
    struct Question: Equatable, Sendable { let question: String, options: [Option], multi: Bool }
    enum Body: Equatable, Sendable { case permission(Permission), questions([Question]), plan(String) }

    let id: String
    let body: Body

    init?(_ j: JSON) {
        guard let id = j["id"].string else { return nil }
        self.id = id
        switch j["kind"].string {
        case "permission":
            let d = j["diff"]
            body = .permission(.init(tool: j["tool"].string ?? "", title: j["title"].string ?? "", always: j["always"].string ?? "", command: j["command"].string, description: j["description"].string, text: j["text"].string, agent: j["agent"].string,
                                     diff: d.isNull ? nil : .init(path: d["path"].string ?? "", diff: d["diff"].string ?? "", added: d["added"].int ?? 0, removed: d["removed"].int ?? 0, created: d["created"].bool)))
        case "question":
            body = .questions(j["questions"].array.map { q in
                .init(question: q["question"].string ?? "", options: q["options"].array.map { .init(label: $0["label"].string ?? "", description: $0["description"].string) }, multi: q["multiSelect"].bool)
            })
        case "plan": body = .plan(j["plan"].string ?? "")
        default: return nil
        }
    }

    /// What the message field means while the agent waits, if it means anything.
    var inWords: (placeholder: String, value: (String) -> JSON)? {
        switch body {
        case .permission: ("Or say what to do instead", { ["action": "deny", "feedback": .string($0)] })
        case .plan: ("Or say what to change", { ["approved": false, "feedback": .string($0)] })
        case .questions(let q): q.count == 1 && !q[0].multi ? ("Or answer in your own words", { ["answers": .object([q[0].question: .string($0)])] }) : nil
        }
    }
}

// ---- the state of a session ------------------------------------------------------------

nonisolated struct Todo: Equatable, Sendable { let content: String, status: String }
nonisolated struct Agent: Identifiable, Equatable, Sendable { let id: String, description: String }

nonisolated struct SessionState: Equatable, Sendable {
    /// As it came: a change names only the parts that are new.
    private var raw: [String: JSON]
    private(set) var title = "", cwd = "", model = "", modelRef = "", effort = "", mode = ""
    private(set) var chatId: String?
    private(set) var efforts: [String] = [], queued: [String] = []
    private(set) var busy = false
    /// What it is doing right now, in a word.
    private(set) var phase = ""
    private(set) var since: Date?
    private(set) var todos: [Todo] = []
    private(set) var asks: [Ask] = []
    private(set) var agents: [Agent] = []
    private(set) var used = 0.0, limit = 1.0
    /// What the app for the Mac shows besides: the cost, commands in the background, whether the running one can go there,
    /// and whether one of the user's own runs.
    private(set) var cost: Double?, shells = 0, movable = false, shell = false

    init(_ j: JSON) {
        raw = j.object
        read()
    }

    mutating func change(_ j: JSON) {
        for (k, v) in j.object { raw[k] = v.isNull ? nil : v }
        read()
    }

    private mutating func read() {
        let j = JSON.object(raw)
        (title, cwd) = (j["title"].string ?? "Session", j["cwd"].string ?? "")
        (model, modelRef) = (j["model"]["title"].string ?? "", j["model"]["ref"].string ?? "")
        (effort, efforts, mode) = (j["effort"].string ?? "", j["efforts"].strings, j["mode"].string ?? "")
        (chatId, queued) = (j["chatId"].string, j["queued"].strings)
        (busy, since) = (j["busy"].bool, Date(ms: j["since"]))
        phase = j["phase"].string ?? ""
        todos = j["todos"].array.map { Todo(content: $0["content"].string ?? "", status: $0["status"].string ?? "") }
        asks = j["asks"].array.compactMap(Ask.init)
        agents = j["agents"].array.compactMap { a in a["id"].string.map { Agent(id: $0, description: a["description"].string ?? "Agent") } }
        (used, limit) = (j["context"]["used"].number ?? 0, max(1, j["context"]["limit"].number ?? 1))
        (cost, shells, movable, shell) = (j["cost"].number, j["shells"].int ?? 0, j["movable"].bool, j["shell"].bool)
    }
}

nonisolated enum SessionChange: Sendable {
    case snapshot(epoch: String, state: SessionState, start: Int, items: [Item])
    case view(epoch: String, put: [Item], deltas: [(id: String, at: Int, text: String)])
    case state(JSON)

    init?(_ m: JSON) {
        switch m["t"].string {
        case "snapshot": self = .snapshot(epoch: m["epoch"].string ?? "", state: SessionState(m["state"]), start: m["start"].int ?? 0, items: m["items"].array.compactMap(Item.init))
        case "view": self = .view(epoch: m["epoch"].string ?? "", put: m["put"].array.compactMap(Item.init), deltas: m["deltas"].array.map { ($0["id"].string ?? "", $0["at"].int ?? -1, $0["text"].string ?? "") })
        case "state": self = .state(m["state"])
        default: return nil
        }
    }
}

nonisolated enum HostMessage: Sendable {
    case locked(HostInfo, why: String?)
    case ready(ticket: String, HostInfo, device: String, [SessionSummary])
    case sessions([SessionSummary])
    case session(String, SessionChange)
    case gone(String)
    /// Everything said so far in a dictation; `done`: it has ended by itself.
    case voice(id: Int, text: String, done: Bool)
    case answer(id: Int, Result<JSON, Failure>)

    init?(_ m: JSON) {
        switch m["t"].string {
        case "locked": self = .locked(HostInfo(m["host"]), why: m["why"].string)
        case "ready": self = .ready(ticket: m["ticket"].string ?? "", HostInfo(m["host"]), device: m["device"]["name"].string ?? "This phone", m["sessions"].array.compactMap(SessionSummary.init))
        case "sessions": self = .sessions(m["sessions"].array.compactMap(SessionSummary.init))
        case "s":
            guard let sid = m["sid"].string, let c = SessionChange(m["m"]) else { return nil }
            self = .session(sid, c)
        case "gone": self = .gone(m["sid"].string ?? "")
        case "voice": self = .voice(id: m["id"].int ?? 0, text: m["text"].string ?? "", done: m["done"].bool)
        case "res": self = .answer(id: m["id"].int ?? 0, m["ok"].bool ? .success(m["r"]) : .failure(Failure(m["error"].string ?? "Something went wrong.")))
        default: return nil
        }
    }
}
