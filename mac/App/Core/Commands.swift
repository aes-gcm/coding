// The commands of the terminal in the message field (/), with the same names. What opens a list there opens a part of the
// window here. test/window.test.mjs looks whether one is missing.
import AppKit
import SwiftUI

struct Command: Identifiable {
    let name: String, about: String
    var args = "", also: [String] = []
    let run: (Desk, String) -> Void
    var id: String { name }

    static let all: [Command] = [
        .init(name: "model", about: "Switch the model", args: "[name]") { d, a in
            guard !a.isEmpty else { return d.choosingModel = true }
            let m = Phone.shared.host.settings.models, w = a.lowercased()
            if let x = m.first(where: { $0.id.lowercased() == w || $0.name.lowercased() == w || $0.api.lowercased() == w }) ?? m.first(where: { $0.name.lowercased().contains(w) }) { d.set(model: x.id) } else { Phone.shared.say("There is no model \"\(a)\"") }
        },
        .init(name: "effort", about: "How much it thinks: off, low, medium, high, xhigh, max", args: "[level]") { d, a in if a.isEmpty { d.choosingModel = true } else { d.set(effort: a.lowercased()) } },
        .init(name: "mode", about: "How much it may do without asking", args: "[auto|ask|edits|plan]") { d, a in if Mode.all.contains(a) { d.set(mode: a) } else { d.nextMode() } },
        .init(name: "auto", about: "Autonomous: never asks") { d, _ in d.set(mode: "auto") },
        .init(name: "ask", about: "Asks before it changes files or runs commands") { d, _ in d.set(mode: "ask") },
        .init(name: "plan", about: "Reads and plans, changes nothing", args: "[task]") { d, a in
            d.set(mode: "plan")
            if !a.isEmpty { d.helper.say(a) }
        },
        .init(name: "compact", about: "Sum up the conversation to make room", args: "[instructions]") { d, a in d.compact(a) },
        .init(name: "autocompact", about: "What happens when the context is full") { _, _ in Phone.shared.settings(.context) },
        .init(name: "context", about: "What fills the context") { d, _ in d.panel = .session(.context) },
        .init(name: "cost", about: "Tokens, cost and time of this chat", also: ["usage", "tokens"]) { d, _ in d.panel = .session(.cost) },
        .init(name: "status", about: "Model, provider, folder and session") { d, _ in d.panel = .session(.about) },
        .init(name: "resume", about: "Find a saved chat", also: ["chats", "history"]) { d, _ in d.searches += 1 },
        .init(name: "sessions", about: "Open sessions: they are at the left") { d, _ in d.searches += 1 },
        .init(name: "rename", about: "Rename this chat", args: "[name]") { d, a in if let c = d.talk.chat, !a.isEmpty { d.rename(a, chat: c) } else { d.beginRenaming() } },
        .init(name: "new", about: "A new session in this folder", also: ["clear", "reset"]) { d, _ in d.new() },
        .init(name: "fork", about: "Go on in a copy of this chat", also: ["branch"]) { d, _ in d.fork() },
        .init(name: "rewind", about: "Go back to an earlier message, with the files", also: ["undo", "checkpoint"]) { d, _ in d.goingBack = .init() },
        .init(name: "diff", about: "What is not committed yet") { d, _ in d.panel = .changes },
        .init(name: "review", about: "Review uncommitted changes, a branch or a pull request", args: "[branch | PR #]") { d, a in d.task("review", a) },
        .init(name: "init", about: "Write an AGENTS.md for this project") { d, _ in d.task("init") },
        .init(name: "memory", about: "Files with instructions (AGENTS.md)") { d, _ in d.panel = .session(.instructions) },
        .init(name: "agents", about: "Agents that work for this one") { d, _ in d.panel = .session(.agents) },
        .init(name: "bashes", about: "Commands in the background", also: ["shells", "jobs"]) { d, _ in d.panel = .session(.commands) },
        .init(name: "todos", about: "The tasks of the agent") { d, _ in if d.talk.state?.todos.isEmpty != false { Phone.shared.say("There are no tasks") } else { d.helper.toEnd += 1 } },
        .init(name: "mcp", about: "MCP servers of this session") { d, _ in if d.talk.sid == nil { Phone.shared.settings(.servers) } else { d.panel = .session(.servers) } },
        .init(name: "export", about: "Save this chat as a Markdown file") { d, _ in d.export() },
        .init(name: "copy", about: "Copy the last answer") { d, _ in d.copyLast() },
        .init(name: "restart", about: "Start this session again, on the coding that is installed now") { d, _ in d.restart() },
        .init(name: "config", about: "Settings", also: ["settings"]) { _, _ in Phone.shared.settings(.general) },
        .init(name: "provider", about: "Providers, keys and models", also: ["providers", "login", "add-model"]) { _, _ in Phone.shared.settings(.models) },
        .init(name: "voice", about: "Talk instead of writing", args: "[on|off]") { _, a in if ["on", "off"].contains(a) { Phone.shared.host.set("voice.enabled", .bool(a == "on")) } else { Phone.shared.settings(.voice) } },
        .init(name: "computer", about: "Let the agent use the apps of this Mac", also: ["computer-use"]) { _, _ in Phone.shared.settings(.computer) },
        .init(name: "theme", about: "Light, dark, and the size of the text") { _, _ in Phone.shared.settings(.general) },
        .init(name: "doctor", about: "Check the installation") { _, _ in Phone.shared.settings(.about) },
        .init(name: "help", about: "Commands and keys", also: ["?"]) { _, _ in Phone.shared.openWindow?(id: "help") },
        .init(name: "exit", about: "Close this session", also: ["quit", "q"]) { d, _ in if let s = d.talk.summary { d.closing = s } else { d.window?.performClose(nil) } },
    ]

    static func find(_ name: String) -> Command? { all.first { $0.name == name.lowercased() || $0.also.contains(name.lowercased()) } }
}
