// Providers, their keys and their models: what /provider and the first start of the terminal do.
import SwiftUI

struct ModelsPage: View {
    @Environment(Center.self) private var center
    @State private var adding = false
    @State private var more: Prefs.Provider?
    @State private var renaming: String?
    @State private var name = ""

    var body: some View {
        let h = center.host, s = h.settings
        Form {
            SwiftUI.Section("Providers") {
                ForEach(s.providers) { ProviderRow(p: $0, used: s.groups.filter { $0.provider == $0.id }.map(\.id)) { more = $0 } }
                Button("Add a provider…") { adding = true }
            }
            ForEach(s.groups) { g in
                SwiftUI.Section {
                    ForEach(g.models) { m in
                        HStack {
                            VStack(alignment: .leading, spacing: 1) { Text(m.name); if m.api != m.name { Text(verbatim: m.api).font(.system(size: 11, design: .monospaced)).foregroundStyle(.secondary) } }
                            Spacer()
                            if s.model == "\(g.id)/\(m.id)" { Text("New sessions start with it").font(.system(size: 11)).foregroundStyle(.secondary) } else { Button("Start with it") { h.set("model", .string("\(g.id)/\(m.id)")) }.controlSize(.small) }
                            Button("Remove", systemImage: "minus.circle") { change(g.id, ["remove": [.string(m.id)]]) }.labelStyle(.iconOnly).buttonStyle(.borderless).foregroundStyle(.secondary).help("Remove \(m.name)")
                        }
                    }
                    HStack {
                        if let p = s.providers.first(where: { $0.id == g.provider }) { Button("Add models…") { more = p } }
                        Button("Rename…") { (name, renaming) = (g.id, g.id) }
                        if s.providers.count > 1 { Menu("From \(s.providers.first { $0.id == g.provider }?.name ?? "nobody")") { ForEach(s.providers) { p in Button(p.name) { change(g.id, ["provider": .string(p.id)]) } } }.fixedSize() }
                        Spacer()
                        Sure(label: "Delete the group", question: "Delete \"\(g.id)\" with its \(g.models.count) models?", yes: "Delete") { change(g.id, ["delete": true]) }
                    }
                    .controlSize(.small)
                } header: { Text(g.id) }
            }
            if s.groups.isEmpty, !s.providers.isEmpty { SwiftUI.Section { Note("No models are chosen yet: add some from a provider.") } }
        }
        .sheet(isPresented: $adding) { AddProvider { adding = false } }
        .sheet(item: $more) { p in ChooseModels(key: p.id, name: p.name) { more = nil } }
        .alert("Name of the group", isPresented: Binding { renaming != nil } set: { if !$0 { renaming = nil } }) {
            TextField("Name", text: $name)
            Button("Rename") { if let r = renaming { change(r, ["rename": .string(name)]) } }
            Button("Cancel", role: .cancel) {}
        }
    }
    private func change(_ group: String, _ p: [String: JSON]) { Task { await center.attempt { try await center.host.request("changeGroup", .object(p.merging(["name": .string(group)]) { $1 })) } } }
}

private struct ProviderRow: View {
    @Environment(Center.self) private var center
    let p: Prefs.Provider
    let used: [String]
    let more: (Prefs.Provider) -> Void
    @State private var open = false
    @State private var said = ""

    var body: some View {
        DisclosureGroup(isExpanded: $open) {
            VStack(alignment: .leading, spacing: 12) {
                Secret(name: "Key", now: p.key) { set("apiKey", $0) }
                Written("Address", "https://api.example.com/v1", value: p.address) { set("address", $0) }
                Picker("Speaks like", selection: Binding { p.format } set: { set("format", $0) }) { ForEach(AddProvider.formats, id: \.0) { Text($0.1).tag($0.0) } }
                Secret(name: "Proxy", now: .init(["shown": .string(p.proxy), "state": .string(p.proxy.isEmpty ? "none" : "set")]), hint: "As for everything else; or an address, or \"direct\"") { set("proxy", $0) }
                HStack {
                    Button("Add models…") { more(p) }
                    Button("Check") {
                        said = "Asking"
                        Task {
                            let r = await center.attempt { try await center.host.request("providerModels", ["key": .string(p.id)]) }
                            said = r.map { $0["error"].string ?? "It works: \($0["listed"].int ?? 0) models" } ?? ""
                        }
                    }
                    Text(verbatim: said).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(2)
                    Spacer()
                    Sure(label: "Remove", question: "Remove \(p.name)?\(used.isEmpty ? "" : " Its models (\(used.joined(separator: ", "))) do not work without it.")", yes: "Remove") { Task { await center.attempt { try await center.host.request("removeProvider", ["key": .string(p.id)]) } } }
                }
                .controlSize(.small)
            }
            .padding(.top, 10).padding(.bottom, 4)
        } label: {
            HStack {
                Text(p.name)
                Spacer()
                Text(p.key.state == "missing" ? "The key is not there" : p.key.state == "none" ? "Without a key" : "").font(.system(size: 11)).foregroundStyle(p.key.state == "missing" ? AnyShapeStyle(Color.bad) : AnyShapeStyle(.secondary))
            }
            .contentShape(.rect).onTapGesture { withAnimation { open.toggle() } }
        }
    }
    private func set(_ k: String, _ v: String) { Task { await center.attempt { try await center.host.request("changeProvider", ["key": .string(p.id), k: .string(v)]) } } }
}

/// Where the models come from: one of the catalog, or any by its address; then its key; then which models.
struct AddProvider: View {
    @Environment(Center.self) private var center
    static let formats = [("chat", "OpenAI, chat completions"), ("responses", "OpenAI, responses"), ("anthropic", "Anthropic, messages")]
    var embedded = false
    let done: () -> Void

    private struct Entry: Identifiable { let id: String, name: String, address: String, variable: String, found: Bool, models: Int, doc: String }
    @State private var all: [Entry]?
    @State private var popular: [String] = []
    @State private var query = ""
    @State private var chosen: Entry?
    @State private var own = false
    @State private var address = ""
    @State private var name = ""
    @State private var format = "chat"
    @State private var key = ""
    @State private var busy = false
    @State private var error = ""
    @State private var added: (key: String, name: String)?
    private enum Line { case address, key }
    @FocusState private var writing: Line?

    var body: some View {
        if let added { ChooseModels(key: added.key, name: added.name, embedded: embedded, done: done) } else {
            VStack(spacing: 0) {
                if chosen != nil || own { form } else { list }
                if chosen != nil || own || !embedded {
                    Divider()
                    HStack {
                        if chosen != nil || own { Button("Back") { (chosen, own, error, key) = (nil, false, "", "") } } else if !embedded { Button("Cancel", action: done).keyboardShortcut(.cancelAction) }
                        Spacer()
                        if busy { ProgressView().controlSize(.small) }
                        if chosen != nil || own { Button("Continue", action: add).keyboardShortcut(.defaultAction).disabled(busy || (needsAddress && address.trimmingCharacters(in: .whitespaces).isEmpty)) }
                    }
                    .padding(14)
                }
            }
            .frame(width: 520).frame(minHeight: embedded ? 200 : 480, maxHeight: 480)
            .task {
                guard let r = await center.attempt({ try await center.host.request("catalog") }) else { return all = [] }
                popular = r["popular"].strings
                all = r["all"].array.map { .init(id: $0["id"].string ?? "", name: $0["name"].string ?? "", address: $0["address"].string ?? "", variable: $0["variable"].string ?? "", found: $0["found"].bool, models: $0["models"].int ?? 0, doc: $0["doc"].string ?? "") }
            }
        }
    }

    private var hits: [Entry] { (all ?? []).filter { query.isEmpty || $0.name.localizedCaseInsensitiveContains(query) || $0.id.localizedCaseInsensitiveContains(query) } }
    private func byAddress() {
        if query.contains("://") { address = query.trimmingCharacters(in: .whitespaces) }
        own = true
    }

    private var needsAddress: Bool { own || chosen?.address.isEmpty == true }

    private var list: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) { Image(systemName: "magnifyingglass").foregroundStyle(.secondary); TextField("Search providers", text: $query).textFieldStyle(.plain).onSubmit { if let one = hits.first, hits.count == 1 { chosen = one } else if query.contains("://") { byAddress() } } }.padding(.horizontal, 16).frame(height: 42)
            Divider()
            if all != nil {
                List {
                    let found = hits.filter(\.found)
                    if !found.isEmpty { SwiftUI.Section("Their key is in your shell already") { ForEach(found) { row($0) } } }
                    SwiftUI.Section { Button { byAddress() } label: { line("Another one, by its address", "Anything that speaks like OpenAI or Anthropic, also on this Mac: Ollama, LM Studio, vLLM") }.buttonStyle(.plain) }
                    let first = popular.compactMap { id in hits.first { $0.id == id && !$0.found } }
                    if !first.isEmpty { SwiftUI.Section("Used by many") { ForEach(first) { row($0) } } }
                    let rest = hits.filter { !$0.found && !popular.contains($0.id) }
                    if !rest.isEmpty { SwiftUI.Section("All") { ForEach(rest) { row($0) } } }
                }
                .listStyle(.inset).scrollContentBackground(.hidden)
            } else { ProgressView().controlSize(.small).frame(maxWidth: .infinity, maxHeight: .infinity) }
        }
    }
    private func row(_ e: Entry) -> some View { Button { chosen = e } label: { line(e.name, e.found ? "$\(e.variable)" : "\(e.models) models") }.buttonStyle(.plain) }
    private func line(_ a: String, _ b: String) -> some View { HStack { VStack(alignment: .leading, spacing: 1) { Text(a); Text(b).font(.system(size: 11)).foregroundStyle(.secondary) }; Spacer(); Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(.tertiary) }.padding(.vertical, 2).contentShape(.rect) }

    private var form: some View {
        Form {
            SwiftUI.Section(chosen?.name ?? "Another provider") {
                if needsAddress { TextField("Address", text: $address, prompt: Text(own ? "https://api.example.com/v1 or http://localhost:11434/v1" : "The address of its API")).focused($writing, equals: .address) }
                if own {
                    TextField("Name", text: $name, prompt: Text("From the address, if empty"))
                    Picker("Speaks like", selection: $format) { ForEach(Self.formats, id: \.0) { Text($0.1).tag($0.0) } }
                }
                if let c = chosen, c.found { LabeledContent("Key", value: "From $\(c.variable)") } else { TextField("Key", text: $key, prompt: Text(own ? "None for a program on this Mac" : "Paste it here")).focused($writing, equals: .key) }
            } footer: {
                VStack(alignment: .leading, spacing: 6) {
                    if !error.isEmpty { Text(error).foregroundStyle(Color.bad) }
                    Note("Saved in ~/.coding/settings.json, for you only. It goes to this provider and nowhere else. $NAME reads it from your shell instead.")
                }
            }
        }
        .formStyle(.grouped).onSubmit(add)
        .onAppear { writing = needsAddress && address.isEmpty ? .address : .key }
    }

    private func add() {
        guard !busy, !needsAddress || !address.trimmingCharacters(in: .whitespaces).isEmpty else { return }
        (busy, error) = (true, "")
        Task {
            defer { busy = false }
            var p: [String: JSON] = ["apiKey": .string(chosen?.found == true ? "$\(chosen!.variable)" : key)]
            if let c = chosen { p["catalog"] = .string(c.id) } else { (p["name"], p["format"]) = (.string(name), .string(format)) }
            if needsAddress { p["address"] = .string(address) }
            do {
                let r = try await center.host.request("addProvider", .object(p))
                added = (r["key"].string ?? "", chosen?.name ?? (name.isEmpty ? "this provider" : name))
            } catch { self.error = error.localizedDescription }
        }
    }
}

/// Which models of a provider: a list to tick.
struct ChooseModels: View {
    @Environment(Center.self) private var center
    let key: String, name: String
    var embedded = false
    let done: () -> Void
    private struct Entry: Identifiable { let id: String, name: String, about: String, price: String, added: Bool }
    @State private var all: [Entry]?
    @State private var error = ""
    @State private var query = ""
    @State private var ticked: Set<String> = []
    @State private var busy = false

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) { Image(systemName: "magnifyingglass").foregroundStyle(.secondary); TextField("Search the models of \(name), or write a name", text: $query).textFieldStyle(.plain) }.padding(.horizontal, 16).frame(height: 42)
            Divider()
            if let all {
                let hits = all.filter { query.isEmpty || $0.name.localizedCaseInsensitiveContains(query) || $0.id.localizedCaseInsensitiveContains(query) }, q = query.trimmingCharacters(in: .whitespaces)
                List {
                    if !error.isEmpty { Text(verbatim: "The provider could not be asked: \(error)").foregroundStyle(Color.bad).textSelection(.enabled) }
                    ForEach(hits) { row($0) }
                    if !q.isEmpty, !all.contains(where: { $0.id == q }) { row(.init(id: q, name: "Use \"\(q)\"", about: "A name exactly as the provider writes it", price: "", added: false)) } else if hits.isEmpty { Text("It names no models. Write the name of one above.").foregroundStyle(.secondary) }
                }
                .listStyle(.inset).scrollContentBackground(.hidden)
            } else {
                VStack(spacing: 10) { ProgressView().controlSize(.small); Text("Asking \(name) for its models").foregroundStyle(.secondary) }.frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            Divider()
            HStack {
                if !embedded { Button("Cancel", action: done).keyboardShortcut(.cancelAction) }
                Spacer()
                Button(ticked.isEmpty ? "Tick the models you want" : ticked.count == 1 ? "Add 1 Model" : "Add \(ticked.count) Models", action: add).keyboardShortcut(.defaultAction).disabled(ticked.isEmpty || busy)
            }
            .padding(14)
        }
        .frame(width: 520).frame(minHeight: embedded ? 200 : 480, maxHeight: 480)
        .task {
            do {
                let r = try await center.host.request("providerModels", ["key": .string(key)])
                error = r["error"].string ?? ""
                all = r["models"].array.map { m in
                    let n = m["name"].string ?? "", id = m["id"].string ?? ""
                    return .init(id: id, name: n, about: [n == id ? "" : id, m["context"].number.map { "\(tokens($0)) context" } ?? "", m["text"].bool ? "text only" : "", m["note"].string ?? ""].filter { !$0.isEmpty }.joined(separator: ", "), price: m["price"].string ?? "", added: m["added"].bool)
                }
            } catch { (all, self.error) = ([], error.localizedDescription) }
        }
    }

    private func row(_ e: Entry) -> some View {
        let on = ticked.contains(e.id) || e.added
        return Button { if !e.added { if on { ticked.remove(e.id) } else { ticked.insert(e.id) } } } label: {
            HStack(spacing: 10) {
                Image(systemName: on ? "checkmark.circle.fill" : "circle").foregroundStyle(e.added ? .tertiary : on ? .primary : .secondary)
                VStack(alignment: .leading, spacing: 1) { Text(verbatim: e.name); if !e.about.isEmpty { Text(verbatim: e.about).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1) } }
                Spacer()
                Text(e.added ? "There already" : e.price).font(.system(size: 11)).foregroundStyle(.secondary).monospacedDigit()
            }
            .padding(.vertical, 2).contentShape(.rect)
        }
        .buttonStyle(.plain).disabled(e.added).accessibilityAddTraits(on ? .isSelected : [])
    }

    private func add() {
        busy = true
        Task {
            defer { busy = false }
            let ids = (all?.map(\.id).filter(ticked.contains) ?? []) + ticked.filter { t in all?.contains { $0.id == t } != true }
            if await center.attempt({ try await center.host.request("addModels", ["key": .string(key), "ids": .array(ids.map(JSON.string))]) }) != nil { done() }
        }
    }
}

/// Nothing is set up, neither in the terminal nor here.
struct FirstRun: View {
    let desk: Desk
    var body: some View {
        VStack(spacing: 22) {
            Mark(size: 7)
            VStack(spacing: 6) {
                Text("Welcome to coding").font(.title2.weight(.bold))
                Text("An agent that works in the folders of this Mac. Connect a service whose model it uses: with your key, or a program on this Mac.").foregroundStyle(.secondary).multilineTextAlignment(.center)
            }
            .frame(maxWidth: 440)
            AddProvider(embedded: true) { desk.helper.focus() }
                .background(Color.panel, in: .rect(cornerRadius: 18)).clipShape(.rect(cornerRadius: 18)).overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(Color.hairline) }
        }
        .padding(30).frame(maxWidth: .infinity, maxHeight: .infinity).navigationTitle("coding")
    }
}
