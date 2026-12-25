// The settings: what /config, /provider, /mcp, /voice, /computer and `coding remote` do in the terminal. All of it is written
// into the same files; only how the windows look belongs to the app.
import AppKit
import SwiftUI

enum SettingsPage: String, CaseIterable, Identifiable {
    case general = "General", models = "Models", context = "Context", servers = "MCP servers", search = "Web search", computer = "Computer use", voice = "Voice", phone = "Phone", about = "About"
    var id: String { rawValue }
    var icon: String {
        switch self {
        case .general: "gearshape"
        case .models: "key"
        case .context: "text.line.first.and.arrowtriangle.forward"
        case .servers: "puzzlepiece.extension"
        case .search: "globe"
        case .computer: "macwindow"
        case .voice: "mic"
        case .phone: "iphone"
        case .about: "info.circle"
        }
    }
}

struct SettingsWindow: View {
    @Environment(Center.self) private var center

    var body: some View {
        @Bindable var center = center
        NavigationSplitView {
            List(SettingsPage.allCases, selection: Binding { center.page } set: { if let p = $0 { center.page = p } }) { p in Label(p.rawValue, systemImage: p.icon).tag(p) }
                .listStyle(.sidebar).toolbar(removing: .sidebarToggle).frame(minWidth: 190).navigationSplitViewColumnWidth(min: 200, ideal: 210, max: 280)
        } detail: {
            Group {
                if center.host.phase == .ready {
                    switch center.page {
                    case .general: GeneralPage()
                    case .models: ModelsPage()
                    case .context: ContextPage()
                    case .servers: ServersPage()
                    case .search: SearchPage()
                    case .computer: ComputerPage()
                    case .voice: VoicePage()
                    case .phone: PhonePage()
                    case .about: AboutPage()
                    }
                } else { ProgressView() }
            }
            .formStyle(.grouped).navigationTitle(center.page.rawValue)
        }
        .toggleStyle(SwitchToggleStyle(tint: .good)).tint(.ink)
        .overlay(alignment: .top) { ToastView() }
        .frame(minWidth: 720, minHeight: 460)
    }
}

// ---- pieces ----------------------------------------------------------------------------------------------------------------------

extension Host {
    /// A setting as something that a control can hold.
    func flag(_ path: String) -> Binding<Bool> { Binding { self.settings[path].bool } set: { self.set(path, .bool($0)) } }
    func text(_ path: String, _ usual: String = "") -> Binding<String> { Binding { self.settings[path].string ?? usual } set: { self.set(path, .string($0)) } }
}

/// One line of text that is saved when it is done, and not with every letter.
struct Written: View {
    let name: String, hint: String, value: String
    let save: (String) -> Void
    @State private var text = ""
    @FocusState private var writing: Bool
    init(_ name: String, _ hint: String, value: String, save: @escaping (String) -> Void) { (self.name, self.hint, self.value, self.save) = (name, hint, value, save) }
    var body: some View {
        TextField(name, text: $text, prompt: Text(hint)).focused($writing).onSubmit(done)
            .onChange(of: writing) { if !writing { done() } }
            .onChange(of: value, initial: true) { if !writing { text = value } }
            .onDisappear(perform: done)
    }
    private func done() { if text.trimmingCharacters(in: .whitespaces) != value { save(text.trimmingCharacters(in: .whitespaces)) } }
}

/// A key, or an address with a password: seen while it is written, and only its end afterwards.
struct Secret: View {
    let name: String
    let now: Prefs.Key
    var hint = "Paste it, or $NAME, or file:~/path"
    let save: (String) -> Void
    @State private var text = ""
    @State private var writing = false

    var body: some View {
        if writing || (now.state == "none" && now.shown.isEmpty) {
            HStack {
                TextField(name, text: $text, prompt: Text(hint)).onSubmit(done)
                if !text.isEmpty { Button("Save", action: done) } else if writing { Button("Cancel") { writing = false } }
            }
        } else {
            LabeledContent(name) {
                HStack {
                    Text(verbatim: now.shown.isEmpty ? "From the environment" : now.shown).font(.system(size: 12, design: .monospaced)).foregroundStyle(now.state == "missing" ? AnyShapeStyle(Color.bad) : AnyShapeStyle(.secondary)).help(now.state == "missing" ? "This leads to nothing right now" : "")
                    Button("Change") { (text, writing) = ("", true) }
                    if !now.shown.isEmpty { Button("Remove") { save("") } }
                }
            }
        }
    }
    private func done() {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !t.isEmpty { save(t) }
        (text, writing) = ("", false)
    }
}

/// Which model, among those that are set up.
struct ModelChoice: View {
    @Environment(Center.self) private var center
    let name: String
    /// What it is when none is chosen.
    var usual: String?
    let value: String
    let choose: (String) -> Void
    var body: some View {
        let all = center.host.settings.models
        Picker(name, selection: Binding { value } set: { choose($0) }) {
            if let usual { Text(usual).tag("") }
            if !value.isEmpty, !all.contains(where: { $0.id == value }) { Text(value).tag(value) }
            ForEach(all.reduce(into: [String]()) { if $0.last != $1.group, !$0.contains($1.group) { $0.append($1.group) } }, id: \.self) { g in
                SwiftUI.Section(g) { ForEach(all.filter { $0.group == g }) { Text($0.name).tag($0.id) } }
            }
        }
    }
}

struct Note: View {
    let text: String
    init(_ t: String) { text = t }
    var body: some View { Text(text).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading) }
}

/// Something that takes a while: what it says, and how it ended.
@Observable final class Job {
    private(set) var running = false
    private(set) var said = ""
    private(set) var error = ""
    private(set) var done = ""

    func run(_ m: String, _ p: JSON = [:], then: @escaping () -> Void = {}) {
        guard !running else { return }
        (running, said, error, done) = (true, "", "", "")
        Task {
            do {
                done = try await Phone.shared.host.job(m, p) { self.said = String((self.said + $0 + ($0.hasSuffix("\n") ? "" : "\n")).suffix(4000)) }
                running = false
                then()
            } catch { (running, self.error) = (false, error.localizedDescription) }
        }
    }
}

struct JobView: View {
    let job: Job
    var body: some View {
        if job.running {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                ProgressView().controlSize(.small)
                Text(verbatim: job.said.split(separator: "\n").last.map(String.init) ?? "One moment").lineLimit(3).foregroundStyle(.secondary)
            }
        }
        if !job.error.isEmpty { Text(verbatim: job.error).foregroundStyle(Color.bad).textSelection(.enabled) }
        if !job.done.isEmpty { Text(verbatim: job.done).foregroundStyle(.secondary) }
    }
}

// ---- general ----------------------------------------------------------------------------------------------------------------------

private struct GeneralPage: View {
    @Environment(Center.self) private var center
    @State private var look = Look.now

    var body: some View {
        let h = center.host, s = h.settings
        Form {
            SwiftUI.Section("New sessions") {
                ModelChoice(name: "Model", value: s.model ?? "") { h.set("model", .string($0)) }
                Picker("How much it thinks", selection: h.text("effort", "high")) { ForEach(Talk.efforts, id: \.self) { Text(Tuning.name($0)).tag($0) } }
                Picker("Permissions", selection: h.text("mode", "auto")) { ForEach(Mode.all, id: \.self) { Text("\(Mode.name($0)): \(Mode.about($0).prefix(1).lowercased() + Mode.about($0).dropFirst())").tag($0) } }
            } footer: { Note("What you chose last in a session is what the next one starts with, here and in the terminal.") }
            SwiftUI.Section("Windows") {
                Picker("Appearance", selection: $look) { ForEach(Look.allCases, id: \.self) { Text($0.rawValue).tag($0) } }.onChange(of: look) { Look.set(look) }
                Stepper("Size of the text: \(TextSize.shared.step == 0 ? "usual" : TextSize.shared.step > 0 ? "\(TextSize.shared.step) larger" : "\(-TextSize.shared.step) smaller")", value: Binding { TextSize.shared.step } set: { TextSize.shared.set($0) }, in: TextSize.steps)
                Toggle("Show what the agent thinks", isOn: h.flag("ui.showThinking"))
                Toggle("Tell me when an agent is done or waits for me", isOn: Binding { s.notices } set: { h.set("notifications", .string($0 ? "auto" : "off")) })
            }
            SwiftUI.Section("Chats") {
                Toggle("Name chats by themselves", isOn: h.flag("titles.enabled"))
                if s["titles.enabled"].bool { ModelChoice(name: "Named by", usual: "Automatic", value: s["titles.model"].string ?? "") { h.set("titles.model", .string($0)) } }
            }
            SwiftUI.Section("Agents") {
                ModelChoice(name: "Model of the agents it starts", usual: "The same as the chat", value: s["subagentModel"].string ?? "") { h.set("subagentModel", .string($0)) }
                Picker("Stop a command after", selection: Binding { s["bash.timeoutMs"].number ?? 120_000 } set: { h.set("bash.timeoutMs", .number($0)) }) {
                    ForEach(Set([30_000, 60_000, 120_000, 300_000, 600_000, s["bash.timeoutMs"].number ?? 120_000]).sorted(), id: \.self) { Text($0 < 60_000 ? "\(Int($0 / 1000)) seconds" : $0 == 60_000 ? "1 minute" : "\(($0 / 60_000).formatted()) minutes").tag($0) }
                }
                Toggle("Sessions can write to each other", isOn: h.flag("messaging.enabled"))
                if s["messaging.enabled"].bool { Toggle("An idle session answers by itself", isOn: h.flag("messaging.autoRespond")) }
            }
            SwiftUI.Section("Network") {
                Secret(name: "Proxy", now: .init(["shown": s["proxy"], "state": .string(s["proxy"].string?.isEmpty == false ? "set" : "none")]), hint: "http://host:8080 or socks5://user:pass@host:1080") { h.set("proxy", .string($0)) }
            } footer: { Note("For everything that coding sends. Without one, HTTPS_PROXY and the like hold. A provider can have its own: Models.") }
            SwiftUI.Section("Terminal") {
                Picker("Colours in the terminal", selection: h.text("ui.theme", "mono")) {
                    Text("Black and white").tag("mono")
                    Text("For a dark terminal").tag("dark")
                    Text("For a light terminal").tag("light")
                }
                Picker("Open terminal windows in", selection: h.text("watch.terminal", "auto")) { ForEach([("auto", "Automatic"), ("terminal", "Terminal"), ("iterm", "iTerm"), ("ghostty", "Ghostty"), ("wezterm", "WezTerm"), ("kitty", "kitty"), ("tmux", "tmux"), ("none", "None")], id: \.0) { Text($0.1).tag($0.0) } }
            }
        }
    }
}

private struct ContextPage: View {
    @Environment(Center.self) private var center
    var body: some View {
        let h = center.host, s = h.settings, limit = s["compact.contextLimit"]
        Form {
            SwiftUI.Section {
                Picker("When the context is full", selection: h.text("compact.mode", "summarize")) {
                    Text("Sum up what was said").tag("summarize")
                    Text("Drop the oldest messages").tag("truncate")
                    Text("Do nothing").tag("off")
                }
                Picker("It is full at", selection: Binding { limit.string ?? "\(Int(limit.number ?? 0))" } set: { h.set("compact.contextLimit", Double($0).map(JSON.number) ?? .string($0)) }) {
                    Text("What the model takes, 400K at most").tag("auto")
                    Text("What the model takes").tag("model")
                    ForEach(Set([128_000, 200_000, 400_000, 800_000] + (limit.number.map { [Int($0)] } ?? [])).sorted(), id: \.self) { Text(tokens(Double($0))).tag("\($0)") }
                }
                if s["compact.mode"].string != "off" { number("Act at", "compact.threshold", 30 ... 98, 5) }
                if s["compact.mode"].string == "truncate" { number("Keep", "compact.keep", 10 ... 90, 10) }
                if s["compact.mode"].string == "summarize" { ModelChoice(name: "Summed up by", usual: "The model of the chat", value: s["compact.model"].string ?? "") { h.set("compact.model", .string($0)) } }
            } footer: { Note("A model reads the whole conversation with every step, so a long one costs more and is remembered worse. /compact sums it up at once. The model of the chat does it for the least: it has read everything already.") }
        }
    }
    private func number(_ name: String, _ path: String, _ range: ClosedRange<Double>, _ step: Double) -> some View {
        let v = center.host.settings[path].number ?? 90
        return Stepper("\(name) \(Int(v)) %", value: Binding { v } set: { center.host.set(path, .number(min(range.upperBound, max(range.lowerBound, $0)))) }, in: range, step: step)
    }
}

// ---- tools ---------------------------------------------------------------------------------------------------------------------------

private struct ServersPage: View {
    @Environment(Center.self) private var center
    @State private var line = ""
    @State private var name = ""
    @State private var checked: [String: JSON] = [:]
    @State private var checking: Set<String> = []

    var body: some View {
        let h = center.host
        Form {
            if !h.settings.servers.isEmpty {
                SwiftUI.Section {
                    ForEach(h.settings.servers) { s in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(s.id)
                                    Text(verbatim: s.line).font(.system(size: 11, design: .monospaced)).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle).help(s.line)
                                }
                                Spacer()
                                Toggle(s.id, isOn: Binding { !s.off } set: { on in change(s.id, ["disabled": .bool(!on)]) }).labelsHidden()
                            }
                            HStack(spacing: 10) {
                                Button(checking.contains(s.id) ? "Checking" : "Check") { check(s.id) }.disabled(checking.contains(s.id))
                                Sure(label: "Remove", question: "Remove \(s.id)?", yes: "Remove") { change(s.id, ["remove": true]) }
                                if let c = checked[s.id] {
                                    let ok = c["state"].string == "connected"
                                    Text(verbatim: ok ? "It works: \(c["tools"].array.count) tools" : c["error"].string ?? "It does not answer").font(.system(size: 11)).foregroundStyle(ok ? AnyShapeStyle(.secondary) : AnyShapeStyle(Color.bad)).lineLimit(3).help(ok ? c["tools"].strings.joined(separator: ", ") : "")
                                }
                            }
                            .controlSize(.small)
                        }
                        .padding(.vertical, 2)
                    }
                } footer: { Note("Sessions in windows take a change over at once; those in a terminal when they start again. A project can have servers of its own in .mcp.json.") }
            }
            SwiftUI.Section("Add a server") {
                TextField("Command or address", text: $line, prompt: Text("npx -y @modelcontextprotocol/server-github")).onSubmit { Task { await guess() } }.onChange(of: line) { name = "" }
                if !line.trimmingCharacters(in: .whitespaces).isEmpty {
                    TextField("Name", text: $name, prompt: Text("Chosen from the line above"))
                    Button("Add") { Task { await add() } }
                }
            } footer: { Note("A program that is started here, or an address such as https://mcp.example.com/mcp. Keys and headers: write them into settings.json (About, Open settings.json).") }
        }
    }

    private func change(_ name: String, _ p: [String: JSON]) { Task { await center.attempt { try await center.host.request("changeServer", .object(p.merging(["name": .string(name)]) { $1 })) } } }
    private func check(_ n: String) {
        checking.insert(n)
        Task {
            if let r = await center.attempt({ try await center.host.request("checkServer", ["name": .string(n)]) }) { checked[n] = r }
            checking.remove(n)
        }
    }
    private func guess() async { if name.isEmpty, let r = await center.attempt({ try await center.host.request("serverFrom", ["line": .string(line)]) }) { name = r["name"].string ?? "" } }
    private func add() async {
        await guess()
        guard !name.isEmpty, await center.attempt({ try await center.host.request("addServer", ["name": .string(name), "line": .string(line)]) }) != nil else { return }
        let n = name
        (line, name) = ("", "")
        check(n)
    }
}

private struct SearchPage: View {
    @Environment(Center.self) private var center
    @State private var said = ""
    private static let all = [("auto", "Automatic", "The first of the others that has a key, otherwise DuckDuckGo"), ("native", "The model's own", "Where its provider can search; otherwise as Automatic"), ("duckduckgo", "DuckDuckGo", "Free, without a key; sometimes refuses to answer a program"), ("serper", "Serper", "Google's results, with a key from serper.dev"), ("tavily", "Tavily", "With a key from tavily.com"), ("brave", "Brave", "With a key from brave.com/search/api"), ("exa", "Exa", "With a key from exa.ai")]

    var body: some View {
        let h = center.host, now = h.settings["webSearch.provider"].string ?? "auto"
        Form {
            SwiftUI.Section("The agent searches the web with") { ForEach(Self.all, id: \.0) { s in Option(title: s.1, about: s.2, on: now == s.0) { h.set("webSearch.provider", .string(s.0)); said = "" } } }
            if let s = Self.all.first(where: { $0.0 == now }), !["auto", "native", "duckduckgo"].contains(now) {
                SwiftUI.Section(s.1) {
                    Secret(name: "Key", now: .init(h.settings["webSearch.keys.\(now)"])) { h.set("webSearch.keys.\(now)", .string($0)) }.id(now)
                    HStack {
                        Button("Check") { Task { said = await center.attempt { try await h.request("checkSearch") }?["text"].string ?? "" } }
                        Text(said).foregroundStyle(.secondary)
                    }
                }
            }
        }
    }
}

/// One of several, with a sentence about it.
struct Option: View {
    let title: String, about: String, on: Bool
    var side = ""
    let choose: () -> Void
    var body: some View {
        Button(action: choose) {
            HStack {
                VStack(alignment: .leading, spacing: 1) { Text(title); if !about.isEmpty { Text(about).font(.system(size: 11)).foregroundStyle(.secondary) } }
                Spacer()
                if !side.isEmpty { Text(side).font(.system(size: 11)).foregroundStyle(.secondary) }
                Image(systemName: "checkmark").fontWeight(.semibold).opacity(on ? 1 : 0)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
    }
}

private struct ComputerPage: View {
    @Environment(Center.self) private var center
    @State private var state: JSON = .null
    @State private var job = Job()

    var body: some View {
        let h = center.host, now = h.settings["computer"].string ?? "off", cua = state["cua"].bool, npx = state["npx"].bool
        Form {
            SwiftUI.Section {
                Option(title: "Off", about: "The agent does not touch other apps", on: now == "off") { choose("off") }
                Option(title: "Cua Driver", about: "Sees the screen and the parts of windows. The best quality", on: now == "cua-driver", side: state.isNull ? "" : cua ? "Installed" : "Not installed") { choose("cua-driver") }.disabled(!cua && now != "cua-driver")
                Option(title: "munim-computer-use", about: "Reads the parts of windows, and looks at the screen only to check. Fewer tokens", on: now == "munim", side: npx || state.isNull ? "" : "Needs Node.js") { choose("munim") }.disabled(!npx && now != "munim")
            } header: { Text("Let the agent use the apps of this Mac") } footer: { Note("It works beside you: your pointer and your keyboard stay yours.") }
            if !state.isNull, !cua {
                SwiftUI.Section("Cua Driver") {
                    Button("Install Cua Driver") { job.run("installComputer") { Task { await look() } } }.disabled(job.running)
                } footer: { Note("Runs the installer of its makers: \(state["install"].string ?? "")") }
            }
            if now != "off" {
                SwiftUI.Section("Permissions") {
                    Button("Ask macOS for the permissions") { job.run("allowComputer", ["id": .string(now)]) }.disabled(job.running)
                } footer: { Note("It needs Accessibility and Screen Recording: System Settings, Privacy & Security.") }
            }
            if job.running || !job.error.isEmpty { SwiftUI.Section { JobView(job: job) } }
        }
        .task { await look() }
    }
    private func look() async { state = (try? await center.host.request("computer")) ?? .null }
    private func choose(_ id: String) { Task { await center.attempt { try await center.host.request("chooseComputer", ["id": .string(id)]) } } }
}

private struct VoicePage: View {
    @Environment(Center.self) private var center
    @State private var words = ""
    @State private var lines: [String] = []
    @State private var checking = false
    @State private var trial = Draft()
    @State private var desk = Desk()

    var body: some View {
        let h = center.host, s = h.settings, held = s.voiceKey == "space" && s.voiceHeld
        Form {
            SwiftUI.Section {
                Picker("Written down by", selection: h.text("voice.provider", "elevenlabs")) {
                    Text("ElevenLabs").tag("elevenlabs")
                    Text("OpenAI").tag("openai")
                }
                Secret(name: "Key", now: .init(s["voice.apiKey"])) { h.set("voice.apiKey", .string($0)) }
                Picker("Language", selection: h.text("voice.language", "auto")) {
                    Text("Found out by itself").tag("auto")
                    let now = s["voice.language"].string ?? "auto"
                    ForEach(Array(Set(["en", "ru", "uk", "de", "es", "fr", "it", "pt", "pl", "tr", "zh", "ja", "ko"] + (now == "auto" ? [] : [now]))).sorted(), id: \.self) { Text(Locale(identifier: "en").localizedString(forLanguageCode: $0) ?? $0).tag($0) }
                }
                Written("Words it should know", "Names of projects, products and people, with commas", value: s["voice.terms"].strings.joined(separator: ", ")) { h.set("voice.terms", .array($0.split(separator: ",").map { .string($0.trimmingCharacters(in: .whitespaces)) })) }
                Toggle("Show the words while you speak", isOn: h.flag("voice.realtime"))
            } footer: { Note("The usual words of programmers are known already. ElevenLabs does not work from every country; a proxy below helps.") }
            SwiftUI.Section("How to talk") {
                Toggle("With a key", isOn: h.flag("voice.enabled"))
                if s.voiceOn {
                    Picker("Key", selection: Binding { held ? "hold" : s.voiceKey == "space" ? "alt+v" : s.voiceKey } set: { k in Task { await center.attempt { try await h.request("set", ["path": "voice.key", "value": .string(k == "hold" ? "space" : k)]); try await h.request("set", ["path": "voice.mode", "value": .string(k == "hold" ? "hold" : "toggle")]) } } }) {
                        Text("Hold Space").tag("hold")
                        ForEach(Array(Set(["alt+v", "ctrl+space", "f5"] + (held || s.voiceKey == "space" ? [] : [s.voiceKey]))).sorted(), id: \.self) { Text("Press \($0.replacing("alt+", with: "⌥").replacing("ctrl+", with: "⌃").replacing("shift+", with: "⇧").capitalized) to begin and to end").tag($0) }
                    }
                }
                Picker("Microphone", selection: h.text("voice.device")) {
                    Text("As the Mac").tag("")
                    let all = Inputs.all.map(\.name), now = center.microphone
                    ForEach(all + (now.isEmpty || all.contains(now) ? [] : [now]), id: \.self) { Text($0).tag($0) }
                }
            } footer: { Note("The microphone in the message field works also without a key: click it, or hold it while you talk. So does ⌘D.") }
            SwiftUI.Section("Proxy, for speech only") {
                Secret(name: "Proxy", now: .init(["shown": s["voice.proxy"], "state": .string(s["voice.proxy"].string?.isEmpty == false ? "set" : "none")]), hint: "As for everything else; or an address, or \"direct\"") { h.set("voice.proxy", .string($0)) }
            }
            SwiftUI.Section("Try it") {
                Composer(draft: trial, placeholder: "Click the microphone and say something", photos: false, hosts: [h], helper: desk.helper) { _ in true }.listRowInsets(.init())
                Button(checking ? "Checking" : "Check the key and the connection") {
                    checking = true
                    Task {
                        lines = await center.attempt { try await h.request("checkVoice") }?["lines"].strings ?? []
                        checking = false
                    }
                }
                .disabled(checking)
                ForEach(lines, id: \.self) { Text(verbatim: $0).font(.system(size: 11, design: .monospaced)).foregroundStyle(.secondary).textSelection(.enabled) }
            }
        }
    }
}

extension SwiftUI.Section where Parent == Text, Content: View, Footer: View {
    init(_ title: String, @ViewBuilder content: () -> Content, @ViewBuilder footer: () -> Footer) { self.init(content: content, header: { Text(title) }, footer: footer) }
}
