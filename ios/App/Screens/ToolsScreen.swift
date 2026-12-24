// What a model may use in a chat, what it remembers, and the servers that offer more. And the folder that outlives the app.
import SwiftUI
import UniformTypeIdentifiers

struct ToolsScreen: View {
    @Environment(Phone.self) private var phone

    var body: some View {
        @Bindable var tools = phone.chats.tools
        Form {
            SwiftUI.Section { Toggle("Use tools", isOn: $tools.settings.on) } footer: { Text("A model then uses them by itself when they help. Each one makes a question a little longer for the service that answers.") }
            if tools.settings.on {
                SwiftUI.Section {
                    ForEach(Kit.allCases) { k in
                        Toggle(isOn: Binding { tools.has(k) } set: { if $0 { tools.settings.off.remove(k) } else { tools.settings.off.insert(k) } }) {
                            Label {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(k.name)
                                    Text(k.about).font(.subheadline).foregroundStyle(.secondary)
                                }
                            } icon: { Image(systemName: k.icon).foregroundStyle(Color.ink) }
                        }
                    }
                } footer: { Text("iOS asks you before the first use of the calendar, reminders, Health, your place and notifications. What a tool finds goes to the service whose model you chat with.") }
                SwiftUI.Section {
                    NavigationLink { PainterScreen() } label: { LabeledContent("Draw with", value: (tools.settings.painter ?? phone.chats.onlyPainter).map { shortModel($0.model) } ?? "Not chosen") }
                    NavigationLink { SearchScreen() } label: { LabeledContent("Search with", value: tools.settings.search.name) }
                    NavigationLink { MemoryScreen() } label: { LabeledContent("What it remembers", value: tools.settings.memory.isEmpty ? "Nothing yet" : "\(tools.settings.memory.count)") }
                    NavigationLink { ServersScreen() } label: { LabeledContent("MCP servers", value: tools.settings.servers.isEmpty ? "None" : "\(tools.settings.servers.count)") }
                }
                SwiftUI.Section { Toggle("Ask me before it deletes or sends", isOn: $tools.settings.asks) } footer: { Text("Deleting events and reminders, and requests that send something to an address. Everything else it does without asking.") }
            }
        }
        .toggleStyle(SwitchToggleStyle(tint: .good))
        .navigationTitle("Tools").navigationBarTitleDisplayMode(.inline)
    }
}

/// Which model draws. The one that talks asks it by itself.
private struct PainterScreen: View {
    @Environment(Phone.self) private var phone
    @State var query = ""
    @State var trying = false
    @State var said = ""
    @State var picture: UIImage?

    var body: some View {
        let chats = phone.chats, now = chats.tools.settings.painter ?? chats.onlyPainter, name = query.trimmingCharacters(in: .whitespaces)
        Form {
            SwiftUI.Section {
                ForEach(chats.local.painters) { p in row(.init(source: Provider.phone, model: p.name), sub: "Without internet, for free") }
                if chats.local.painters.isEmpty { NavigationLink(value: Route.local) { Text("Download one that draws without internet") } }
            } header: { Text("On this iPhone") }
            ForEach(chats.providers.filter { $0.format == .openai }) { p in
                let all = p.painters.filter { name.isEmpty || $0.localizedCaseInsensitiveContains(name) }
                if !all.isEmpty { SwiftUI.Section(p.name) { ForEach(all, id: \.self) { row(.init(source: p.id, model: $0)) } } }
            }
            if !name.isEmpty {
                SwiftUI.Section { ForEach(chats.providers.filter { $0.format == .openai && !$0.painters.contains(name) }) { p in Button("Use \"\(name)\" from \(p.name)") { choose(.init(source: p.id, model: name)); query = "" } } } footer: { Text("For a model that is not in the list: write its name exactly as the service does.") }
            }
            if let now {
                SwiftUI.Section {
                    Button(trying ? "Drawing" : "Try it") { attempt() }.disabled(trying)
                    if !said.isEmpty { Text(said).font(.subheadline).foregroundStyle(.secondary) }
                    if let picture { Image(uiImage: picture).resizable().scaledToFit().clipShape(.rect(cornerRadius: 12)) }
                } footer: { Text(now.source == Provider.phone ? "Draws a lighthouse." : "Draws a lighthouse. The service charges for it as for any picture.") }
            }
        }
        .searchable(text: $query, prompt: "Search, or write a model's name")
        .textInputAutocapitalization(.never).autocorrectionDisabled()
        .navigationTitle("Draw with").navigationBarTitleDisplayMode(.inline)
    }

    private func row(_ p: Painter, sub: String = "") -> some View {
        Button { choose(p) } label: { Chosen(title: p.model, sub: sub, on: (phone.chats.tools.settings.painter ?? phone.chats.onlyPainter) == p) }
    }
    private func choose(_ p: Painter) { withAnimation(.smooth(duration: 0.3)) { (phone.chats.tools.settings.painter, said, picture) = (p, "", nil) } }

    private func attempt() {
        (trying, said, picture) = (true, "", nil)
        let began = Date.now
        Task {
            defer { trying = false }
            do {
                picture = UIImage(data: try await phone.chats.draw("A small white lighthouse on a green cliff at sunset, calm sea, soft light, detailed illustration", .square))
                said = "It works: \(duration(Date.now.timeIntervalSince(began)))."
            } catch { said = error.localizedDescription }
        }
    }
}

private struct SearchScreen: View {
    @Environment(Phone.self) private var phone
    @State var trying = false
    @State var said = ""

    var body: some View {
        @Bindable var tools = phone.chats.tools
        let s = tools.settings.search
        Form {
            SwiftUI.Section {
                ForEach(SearchService.allCases, id: \.self) { x in Button { withAnimation(.smooth(duration: 0.3)) { (tools.settings.search, said) = (x, "") } } label: { Chosen(title: x.name, sub: x.about, on: s == x) } }
            } footer: { Text("DuckDuckGo costs nothing, but sometimes refuses to answer a program. With a key it always works.").foregroundStyle(.secondary) }
            if s != .duckduckgo { SwiftUI.Section(s.name) { KeyField(key: Binding { tools.settings.keys[s.rawValue] ?? "" } set: { tools.settings.keys[s.rawValue] = $0 }).id(s) } }
            SwiftUI.Section {
                Button(trying ? "Searching" : "Try it") {
                    (trying, said) = (true, "")
                    Task {
                        defer { trying = false }
                        do {
                            let r = try await Search.run("weather on the moon", with: s, key: tools.settings.keys[s.rawValue]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "")
                            said = r.1.isEmpty ? "It answered, but found nothing." : "It works: \(r.1.count) results."
                        } catch { said = error.localizedDescription }
                    }
                }
                .disabled(trying)
            } footer: { Text(said).foregroundStyle(.secondary) }
        }
        .foregroundStyle(Color.ink)
        .navigationTitle("Search with").navigationBarTitleDisplayMode(.inline)
    }
}

private struct MemoryScreen: View {
    @Environment(Phone.self) private var phone
    @State var new = ""

    var body: some View {
        @Bindable var tools = phone.chats.tools
        Form {
            SwiftUI.Section {
                ForEach($tools.settings.memory) { $f in TextField("Something to remember", text: $f.text, axis: .vertical) }
                    .onDelete { tools.settings.memory.remove(atOffsets: $0) }
                TextField("Add something", text: $new, axis: .vertical).onSubmit(add)
                if !new.trimmingCharacters(in: .whitespaces).isEmpty { Button("Add", action: add).fontWeight(.semibold) }
            } footer: { Text("Sent along with every chat that may use the memory. Tell a model to remember something, or write it here. Swipe to delete.") }
            if !tools.settings.memory.isEmpty { SwiftUI.Section { Sure(label: "Forget everything", question: "Forget everything it remembers?", yes: "Forget") { withAnimation { tools.settings.memory = [] } } } }
        }
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle("Memory").navigationBarTitleDisplayMode(.inline)
        .onDisappear(perform: add)
    }

    private func add() {
        let t = new.trimmingCharacters(in: .whitespacesAndNewlines)
        new = ""
        guard !t.isEmpty else { return }
        withAnimation { phone.chats.tools.settings.memory.append(.init(id: String(UUID().uuidString.prefix(4)).lowercased(), text: t, date: .now)) }
    }
}

private struct ServersScreen: View {
    @Environment(Phone.self) private var phone
    @State var editing: Server?
    @State var pasting = false
    @State var config = ""

    var body: some View {
        @Bindable var tools = phone.chats.tools
        Form {
            if !tools.settings.servers.isEmpty {
                SwiftUI.Section {
                    ForEach($tools.settings.servers) { $s in
                        HStack {
                            Button { editing = s } label: {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(s.name)
                                    Text(s.tools.isEmpty ? "Not connected yet" : "\(s.tools.count) \(s.tools.count == 1 ? "tool" : "tools")").font(.subheadline).foregroundStyle(.secondary)
                                }
                                .frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
                            }
                            .buttonStyle(.plain)
                            Toggle(s.name, isOn: $s.on).labelsHidden()
                        }
                    }
                }
            }
            SwiftUI.Section {
                Button("Add a server") { editing = Server() }
                Button("Paste a configuration") { (config, pasting) = (UIPasteboard.general.hasStrings ? UIPasteboard.general.string ?? "" : "", true) }
            } footer: { Text("Servers that are reached by an address (Streamable HTTP). Their tools are offered to every model in a chat.") }
        }
        .toggleStyle(SwitchToggleStyle(tint: .good))
        .navigationTitle("MCP servers").navigationBarTitleDisplayMode(.inline)
        .sheet(item: $editing) { ServerSheet(server: $0, new: !tools.settings.servers.contains($0)) }
        .sheet(isPresented: $pasting) {
            NavigationStack {
                Form { SwiftUI.Section { TextField("{ \"mcpServers\": { … } }", text: $config, axis: .vertical).font(.system(.footnote, design: .monospaced)).lineLimit(8 ... 24).textInputAutocapitalization(.never).autocorrectionDisabled() } footer: { Text("As Claude, Cursor and others keep it.") } }
                    .navigationTitle("Configuration").navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { pasting = false } }
                        ToolbarItem(placement: .confirmationAction) { Button("Add", systemImage: "checkmark") { take() }.disabled(config.isEmpty) }
                    }
            }
            .toasts()
        }
    }

    private func take() {
        Task {
            await phone.attempt {
                var new = try Server.read(config), silent: [String] = []
                for i in new.indices { do { new[i].tools = try await new[i].look() } catch { silent.append(new[i].name) } }
                phone.chats.tools.settings.servers.removeAll { s in new.contains { $0.name == s.name } }
                phone.chats.tools.settings.servers += new
                pasting = false
                phone.say(silent.isEmpty ? "Added \(new.count)" : "Added, but no answer from \(silent.joined(separator: ", ")). Tap it to see why.")
            }
        }
    }
}

private struct ServerSheet: View {
    @Environment(Phone.self) private var phone
    @Environment(\.dismiss) private var dismiss
    @State var server: Server
    let new: Bool
    @State var headers: [(id: UUID, name: String, value: String)] = []
    @State var busy = false
    @State var error = ""

    var body: some View {
        NavigationStack {
            Form {
                SwiftUI.Section {
                    TextField("Name", text: $server.name)
                    TextField("Address, such as https://example.com/mcp", text: $server.address).keyboardType(.URL)
                } footer: { if !error.isEmpty { Text(error).foregroundStyle(Color.bad) } }
                SwiftUI.Section {
                    ForEach($headers, id: \.id) { $h in
                        VStack(alignment: .leading) {
                            TextField("Name, such as Authorization", text: $h.name).fontWeight(.medium)
                            TextField("Value, such as Bearer …", text: $h.value).font(.system(.subheadline, design: .monospaced))
                        }
                    }
                    .onDelete { headers.remove(atOffsets: $0) }
                    Button("Add a header") { withAnimation { headers.append((UUID(), headers.isEmpty ? "Authorization" : "", headers.isEmpty ? "Bearer " : "")) } }
                } header: { Text("Headers") } footer: { Text("For servers that want a key. They go only to this address.") }
                if !server.tools.isEmpty { SwiftUI.Section("Tools") { ForEach(server.tools, id: \.name) { t in VStack(alignment: .leading, spacing: 2) { Text(t.name).fontWeight(.medium); Text(t.about).font(.subheadline).foregroundStyle(.secondary).lineLimit(3) } } } }
                if !new { SwiftUI.Section { Sure(label: "Remove this server", question: "Remove \(server.name)?", yes: "Remove") { phone.chats.tools.settings.servers.removeAll { $0.id == server.id }; dismiss() } } }
            }
            .textInputAutocapitalization(.never).autocorrectionDisabled().disabled(busy)
            .navigationTitle(server.name.isEmpty ? "New server" : server.name).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { if busy { ProgressView() } else { Button("Save", systemImage: "checkmark", action: save).disabled(server.address.isEmpty) } }
            }
            .onAppear { headers = server.headers.sorted { $0.key < $1.key }.map { (UUID(), $0.key, $0.value) } }
        }
    }

    private func save() {
        (busy, error) = (true, "")
        var s = server
        s.address = s.address.trimmingCharacters(in: .whitespacesAndNewlines)
        if !s.address.contains("://") { s.address = "https://" + s.address }
        if s.name.trimmingCharacters(in: .whitespaces).isEmpty { s.name = URL(string: s.address)?.host() ?? "server" }
        s.headers = Dictionary(headers.map { ($0.name.trimmingCharacters(in: .whitespaces), $0.value.trimmingCharacters(in: .whitespacesAndNewlines)) }.filter { !$0.0.isEmpty && !$0.1.isEmpty }) { $1 }
        Task {
            defer { busy = false }
            do {
                s.tools = try await s.look()
                let box = phone.chats.tools
                if let i = box.settings.servers.firstIndex(where: { $0.id == s.id }) { box.settings.servers[i] = s } else { box.settings.servers.append(s) }
                phone.say("\(s.name): \(s.tools.count) \(s.tools.count == 1 ? "tool" : "tools")")
                dismiss()
            } catch { self.error = error.localizedDescription }
        }
    }
}

// ---- the folder that outlives the app -----------------------------------------------------------------------------

struct KeepScreen: View {
    @Environment(Phone.self) private var phone
    private enum Pick: Identifiable { case new, open(URL?); var id: Bool { if case .new = self { true } else { false } } }
    @State private var pick: Pick?
    /// The folder in which a second one was made by mistake.
    @State private var around: URL?
    @State var busy = false

    var body: some View {
        let keep = phone.keep
        Form {
            if keep.root != nil {
                SwiftUI.Section {
                    VStack(alignment: .leading, spacing: 6) {
                        Label { Text("On").fontWeight(.semibold) } icon: { Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.good) }
                        Text("Your chats, services, computers and models stay on this iPhone when you delete the app. In the Files app they are under On My iPhone, in the folder \"\(keep.shown)\".").foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.vertical, 4)
                } footer: { note("After installing the app again, tap Open the folder. Keys and computers are locked in it: only this iPhone can open them.") }
                SwiftUI.Section { Button("Open another folder") { pick = .open(keep.place?.deletingLastPathComponent()) }.disabled(busy) } footer: { note("Everything moves there. If a folder \"\(Keep.name)\" from before is still there, open it: what is in it comes back.") }
                off("The folder \"\(Keep.name)\" is deleted. Everything stays in the app, and goes together with it when you delete the app.", "Turn off and delete the folder", "Turn it off before you delete the app if nothing shall be left on this iPhone.")
            } else if let id = Signature.wants {
                SwiftUI.Section {
                    VStack(alignment: .leading, spacing: 12) {
                        Text("iOS gives this app no folder").fontWeight(.semibold)
                        Text("Its certificate is for another bundle ID. The button Open does nothing then, and a folder is lost when the app is closed. To change that:").fixedSize(horizontal: false, vertical: true)
                        line(1, "In your signing app, change the bundle ID of coding to the one below, then sign and install it")
                        line(2, "It comes as a second app. Open the folder there: Settings, Keep my data")
                        line(3, "When everything is there, delete this one")
                    }
                    .padding(.vertical, 4)
                    Button { copy(id) } label: { HStack { Text(id).monospaced().lineLimit(1).minimumScaleFactor(0.6); Spacer(); Image(systemName: "doc.on.doc").foregroundStyle(.secondary) } }.accessibilityLabel("Copy the bundle ID \(id)")
                } footer: { note("Only one app on this iPhone can have this bundle ID: another one that has it would be replaced.") }
                if keep.chosen { off("The app forgets the folder. It is still there, with the models in it.", "Turn off", "What is in the app stays in it.") }
            } else if keep.chosen, keep.lost == nil {
                SwiftUI.Section { HStack(spacing: 12) { ProgressView(); Text("Looking for the folder \"\(Keep.name)\"") } }
                open(first: false)
            } else if keep.chosen || keep.remembered {
                SwiftUI.Section {
                    VStack(alignment: .leading, spacing: 12) {
                        Text(keep.chosen ? "iOS does not give the app the folder \"\(Keep.name)\" any more. Open it again, and everything in it is used as before." : "Your data from before is in the folder \"\(Keep.name)\" on this iPhone. Open it, and everything is here again.").fixedSize(horizontal: false, vertical: true)
                        line(1, "Tap the button below")
                        line(2, "If another place comes up, go to On My iPhone and tap \"\(Keep.name)\"")
                        line(3, "Tap Open")
                    }
                    .padding(.vertical, 4)
                    open(first: true)
                } footer: { if let why = keep.lost, !why.isEmpty { note("Why: \(why)") } }
                SwiftUI.Section { Button("Make a new folder") { pick = .new }.disabled(busy) } footer: { note("If the old one is deleted.") }
                if keep.chosen { off("The app forgets the folder. If it is still there, delete it in the Files app.", "Turn off", "What is in the app stays in it.") }
            } else {
                SwiftUI.Section {
                    VStack(alignment: .leading, spacing: 12) {
                        Text("Off: when you delete the app, everything in it is deleted too. Turn it on if you install the app anew from time to time: chats, services with their keys, computers and models then stay in a folder on this iPhone.").fixedSize(horizontal: false, vertical: true)
                        line(1, "Tap the button below")
                        line(2, "Go to On My iPhone: tap the arrow at the top left, until that is the title")
                        line(3, "Tap Save")
                    }
                    .padding(.vertical, 4)
                    Button(busy ? "One moment" : "Turn on and choose the place") { pick = .new }.fontWeight(.semibold).disabled(busy)
                } footer: { note("It makes the folder \"\(Keep.name)\" there. Keys and computers are locked in it: only this iPhone can open them.") }
                SwiftUI.Section { open(first: false) } footer: { note("If \"\(Keep.name)\" is on this iPhone already: open it, and everything in it is used again.") }
            }
        }
        .foregroundStyle(Color.ink)
        .navigationTitle("Keep my data").navigationBarTitleDisplayMode(.inline)
        .sheet(item: $pick) { p in
            switch p {
            case .new: FolderPicker(new: keep.newName) { u in pick = nil; if let u { made(u) } }.ignoresSafeArea()
            case .open(let at): FolderPicker(at: at) { u in pick = nil; if let u { take(u) } }.ignoresSafeArea()
            }
        }
        .alert("This folder is there already", isPresented: Binding { around != nil } set: { if !$0 { around = nil } }, presenting: around) { u in
            Button("Open it") { pick = .open(u) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in Text("You were inside \"\(Keep.name)\". To use it with everything in it, tap Open in the next window.") }
    }

    private func note(_ t: String) -> some View { Text(t).foregroundStyle(.secondary) }
    private func line(_ n: Int, _ t: String) -> some View { HStack(alignment: .firstTextBaseline, spacing: 10) { Text("\(n)").fontWeight(.semibold).monospacedDigit(); Text(t).fixedSize(horizontal: false, vertical: true) } }
    private func open(first: Bool) -> some View { Button(first && busy ? "One moment" : "Open the folder") { pick = .open(phone.keep.place) }.fontWeight(first ? .semibold : .regular).disabled(busy) }
    private func off(_ question: String, _ yes: String, _ after: String) -> some View {
        SwiftUI.Section { Sure(label: busy ? "One moment" : "Turn off", question: question, yes: yes) { Task { busy = true; await phone.stopKeeping(); busy = false } } } footer: { note(after) }
    }

    private func made(_ u: URL) {
        guard let old = Keep.around(u) else { return take(u) }
        Keep.discard(u)
        around = old
    }

    private func take(_ u: URL) {
        busy = true
        Task {
            await phone.keep(in: u)
            busy = false
        }
    }
}

/// Files to read. As copies: that works with every signature (Signature.swift).
struct FilePicker: UIViewControllerRepresentable {
    let types: [UTType]
    let done: ([URL]) -> Void
    func makeCoordinator() -> FolderPicker.Ear { .init(done) }
    func makeUIViewController(context: Context) -> UIDocumentPickerViewController {
        let p = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: true)
        p.allowsMultipleSelection = true
        p.delegate = context.coordinator
        return p
    }
    func updateUIViewController(_: UIDocumentPickerViewController, context _: Context) {}
}

/// iOS shows where a new folder shall be, or which one shall be opened; the app may use it from then on.
struct FolderPicker: UIViewControllerRepresentable {
    var new: String?
    var at: URL?
    let done: (URL?) -> Void
    func makeCoordinator() -> Ear { Ear { [done] in done($0.first) } }
    func makeUIViewController(context: Context) -> UIDocumentPickerViewController {
        let p: UIDocumentPickerViewController
        if let new {
            let f = URL.temporaryDirectory.appending(path: new, directoryHint: .isDirectory)
            try? FileManager.default.createDirectory(at: f, withIntermediateDirectories: true)
            p = UIDocumentPickerViewController(forExporting: [f], asCopy: false)
        } else {
            p = UIDocumentPickerViewController(forOpeningContentTypes: [.folder])
            p.directoryURL = at
        }
        p.delegate = context.coordinator
        return p
    }
    func updateUIViewController(_: UIDocumentPickerViewController, context _: Context) {}

    final class Ear: NSObject, UIDocumentPickerDelegate {
        let done: ([URL]) -> Void
        init(_ d: @escaping ([URL]) -> Void) { done = d }
        func documentPicker(_: UIDocumentPickerViewController, didPickDocumentsAt u: [URL]) { done(u) }
        func documentPickerWasCancelled(_: UIDocumentPickerViewController) { done([]) }
    }
}
