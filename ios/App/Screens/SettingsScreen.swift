// Services for the chat, computers, and the devices that may use them.
import SwiftUI

struct SettingsScreen: View {
    @Environment(Phone.self) private var phone

    var body: some View {
        @Bindable var chats = phone.chats
        Form {
            SwiftUI.Section("Chat") {
                NavigationLink(value: Route.providers) { row("Services", "key", chats.providers.isEmpty ? "None yet" : chats.providers.map(\.name).joined(separator: ", ")) }
                NavigationLink(value: Route.tools) { row("Tools", "wrench.and.screwdriver", chats.tools.settings.on ? "On" : "Off") }
                NavigationLink(value: Route.local) { row("Without internet", "iphone", chats.local.summary) }
                NavigationLink {
                    Form { SwiftUI.Section { TextField("Nothing", text: $chats.instructions, axis: .vertical).lineLimit(6 ... 30) } footer: { Text("Sent along with every chat: what the model should know about you, and how it should answer.") } }
                        .scrollDismissesKeyboard(.interactively)
                        .navigationTitle("Instructions").navigationBarTitleDisplayMode(.inline)
                } label: { row("Instructions", "text.quote", chats.instructions.isEmpty ? "None" : "") }
            }
            SwiftUI.Section("Chat and Code") {
                NavigationLink(value: Route.voice) { row("Voice", "mic", chats.voice.service.name) }
            }
            SwiftUI.Section("Code") {
                ForEach(phone.hosts) { h in NavigationLink(value: Route.computer(h.id)) { row(h.name, "desktopcomputer", h.status.text) } }
                NavigationLink(value: Route.link) { row("Add a computer", "plus", "") }
            }
            SwiftUI.Section { NavigationLink(value: Route.keep) { row("Keep my data", "externaldrive", phone.keep.root != nil ? "On" : phone.keep.chosen ? "Folder not found" : "Off") } } footer: { Text(phone.keep.chosen && phone.keep.root == nil ? "The folder \"\(Keep.name)\" cannot be opened. Tap to open it again." : phone.keep.root == nil ? "Off: when you delete the app, everything in it is deleted too." : "On: your data stays on this iPhone when you delete the app.") }
            if !phone.fresh {
                SwiftUI.Section {
                    Button("Lock the computers now") {
                        phone.lock()
                        phone.path = []
                    }
                } footer: { Text("They lock by themselves after 15 minutes without use. Face ID opens them.") }
            }
            SwiftUI.Section { LabeledContent("Version", value: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "") } footer: { Text("Your chats are only on this phone. The Files app shows them under On My iPhone, coding: copy them from there before you remove the app.") }
        }
        .navigationTitle("Settings").navigationBarTitleDisplayMode(.inline)
    }

    private func row(_ name: String, _ icon: String, _ value: String) -> some View {
        LabeledContent { Text(value).lineLimit(1).contentTransition(.opacity) } label: { Label { Text(name) } icon: { Image(systemName: icon).foregroundStyle(Color.ink) } }
    }
}

/// Who writes down what is said, and a place to try it.
struct VoiceScreen: View {
    @Environment(Phone.self) private var phone
    @State var languages: [Locale] = []
    @State var trial = Draft()

    var body: some View {
        @Bindable var chats = phone.chats
        let service = chats.voice.service
        Form {
            SwiftUI.Section {
                ForEach(VoiceSettings.Service.allCases, id: \.self) { s in Button { withAnimation(.smooth(duration: 0.3)) { chats.voice.service = s } } label: { Chosen(title: s.name, sub: s.about, on: service == s) } }
            } header: { Text("Who writes it down") }
            if service == .elevenlabs {
                SwiftUI.Section { KeyField(key: $chats.voice.elevenKey) } header: { Text("ElevenLabs") } footer: { Text("From elevenlabs.io, API keys. It does not work from every country; a VPN helps then.") }
            }
            if service == .openai {
                SwiftUI.Section {
                    TextField("Address", text: $chats.voice.openaiAddress).keyboardType(.URL)
                    KeyField(key: $chats.voice.openaiKey)
                    TextField("Model (the newest, if empty)", text: $chats.voice.openaiModel)
                } header: { Text("Speech service") } footer: { Text("OpenAI, or a service with the same request, such as Groq: https://api.groq.com/openai/v1 with whisper-large-v3.") }
                .textInputAutocapitalization(.never).autocorrectionDisabled()
            }
            if service != .computer {
                SwiftUI.Section {
                    Picker("Language", selection: $chats.voice.language) {
                        Text("Automatic").tag("")
                        ForEach(languages, id: \.identifier) { l in Text(Locale.current.localizedString(forIdentifier: l.identifier) ?? l.identifier).tag(l.identifier(.bcp47)) }
                    }
                } footer: { Text(service == .elevenlabs || service == .openai ? "The service hears by itself which language it is; choosing one makes it surer." : "This iPhone takes the language of your keyboard, unless you choose one.") }
            }
            SwiftUI.Section("Try it") {
                Composer(draft: trial, placeholder: "Tap the microphone and say something", photos: false, hosts: phone.hosts) { _ in true }
                    .listRowInsets(.init()).listRowBackground(Color.clear)
            }
        }
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle("Voice").navigationBarTitleDisplayMode(.inline)
        .task { languages = await PhoneScribe.languages() }
    }
}

/// A key: seen while it is written, and only its end afterwards. Not a password field: iOS would offer to keep it as one.
struct KeyField: View {
    @Binding var key: String
    @State var writing: Bool

    init(key: Binding<String>) {
        _key = key
        _writing = State(initialValue: key.wrappedValue.isEmpty)
    }

    var body: some View {
        if writing { TextField("Key", text: $key).font(.system(.body, design: .monospaced)).keyboardType(.asciiCapable).textInputAutocapitalization(.never).autocorrectionDisabled() } else {
            LabeledContent("Key") {
                Text(verbatim: "…\(key.suffix(4))").font(.system(.body, design: .monospaced))
                Button("Change") { (key, writing) = ("", true) }.buttonStyle(.borderless).fontWeight(.semibold)
            }
        }
    }
}

/// Everything about one computer: its name here, and the devices that may use it.
struct ComputerScreen: View {
    @Environment(Phone.self) private var phone
    let host: Host
    @State var name = ""
    @State var devices: [Device]?
    @State var link: String?

    private var ready: Bool { host.phase == .ready }
    private func refresh() async { if ready { devices = await phone.attempt { try await host.request("devices") }?.array.compactMap(Device.init) } }

    var body: some View {
        Form {
            SwiftUI.Section("Name on this phone") { TextField("Name", text: $name).submitLabel(.done).onSubmit { phone.rename(host, name) } }
            SwiftUI.Section("Devices that can use it") {
                LabeledContent(host.device, value: "This phone")
                ForEach((devices ?? []).filter { !$0.me }) { d in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(d.name)
                            Text("Linked \(ago(d.added)), used \(ago(d.seen))").font(.footnote).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Sure(label: "Remove", question: "Remove \(d.name)? It needs a new code to come back.", yes: "Remove") {
                            Task {
                                await phone.attempt { try await host.request("revoke", ["id": .string(d.id)]) }
                                await refresh()
                            }
                        }
                        .buttonStyle(.borderless)
                    }
                }
                Button("Link another device") { Task { link = await phone.attempt { try await host.request("link") }?["url"].string } }.disabled(!ready)
            }
            SwiftUI.Section {
                Sure(label: "Unlink this phone", question: "Unlink this phone? You will need a new code to come back.", yes: "Unlink") {
                    Task {
                        if ready, let me = devices?.first(where: \.me) { _ = try? await host.request("revoke", ["id": .string(me.id)]) }
                        phone.remove(host)
                    }
                }
            }
        }
        .navigationTitle(host.name).navigationSubtitle(host.status.text).navigationBarTitleDisplayMode(.inline)
        .onAppear { name = host.name }
        .onDisappear { if phone.host(host.id) != nil { phone.rename(host, name) } }
        .task(id: ready) { await refresh() }
        .sheet(isPresented: Binding { link != nil } set: { if !$0 { link = nil } }, onDismiss: { Task { await refresh() } }) {
            NavigationStack {
                VStack(alignment: .leading, spacing: 16) {
                    Text("Send this address to your other device and open it there. It works once, for 10 minutes. Whoever opens it first can control \(host.name), so send it only to yourself.")
                    Text(verbatim: link ?? "").font(.system(.footnote, design: .monospaced)).foregroundStyle(.secondary).padding(14).background(Color.card, in: .rect(cornerRadius: 14))
                    Button("Copy the address") {
                        // Not to the clipboards of other devices, and gone when it is of no use any more.
                        UIPasteboard.general.setItems([["public.utf8-plain-text": link ?? ""]], options: [.localOnly: false, .expirationDate: Date.now.addingTimeInterval(600)])
                        phone.say("Copied")
                    }
                    .buttonStyle(MainButton())
                    Spacer()
                }
                .padding(20)
                .navigationTitle("Link another device").navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", systemImage: "checkmark") { link = nil } } }
            }
            .toasts()
            .presentationDetents([.medium, .large])
        }
    }
}

// ---- models on this phone -------------------------------------------------------------------------------

struct LocalScreen: View {
    @Environment(Phone.self) private var phone

    var body: some View {
        let local = phone.chats.local
        Form {
            if phone.keep.chosen, phone.keep.root == nil {
                SwiftUI.Section { NavigationLink(value: Route.keep) { Text("Your models are in the folder \"\(Keep.name)\", which cannot be opened right now. Tap to open it again.").fixedSize(horizontal: false, vertical: true) } }
            }
            ForEach(local.talkers) { m in
                card(m.name, m.about, m.bytes, local.state(m), begun: local.begun(m)) { local.fetch(m) } pause: { local.pause(m) } delete: { local.delete(m) } use: {
                    if let p = phone.chats.provider(Provider.phone) { phone.chats.choose(p, m.name, for: nil) }
                    phone.newChat()
                }
            }
            card(local.painter.name, local.painter.about, local.painter.bytes, local.painterState, begun: local.painter.parts.contains(where: local.begun)) { local.fetchPainter() } pause: { local.pausePainter() } delete: { local.deletePainter() } use: {
                phone.chats.tools.settings.painter = .init(source: Provider.phone, model: local.painter.name)
                phone.path = [.settings, .tools]
            }
            SwiftUI.Section {} footer: { Text("These models run on this iPhone: without internet, for free, and nothing you write leaves it. They know less than large ones and see no photos. The memory is used only while they work. Download them over Wi-Fi; it goes on while the app is closed.").foregroundStyle(.secondary) }
        }
        .foregroundStyle(Color.ink)
        .navigationTitle("Without internet").navigationBarTitleDisplayMode(.inline)
    }

    private func card(_ name: String, _ about: String, _ bytes: Int64, _ state: LocalModels.State, begun: Bool, fetch: @escaping () -> Void, pause: @escaping () -> Void, delete: @escaping () -> Void, use: @escaping () -> Void) -> some View {
        let draws = name == phone.chats.local.painter.name
        let discard = Sure(label: "Discard the download", question: "Discard what has come of \(name)?", yes: "Discard") { withAnimation { delete() } }
        return SwiftUI.Section {
            VStack(alignment: .leading, spacing: 3) {
                Text(name).fontWeight(.semibold)
                Text(about).font(.subheadline).foregroundStyle(.secondary)
            }
            .padding(.vertical, 2)
            switch state {
            case .none: Button("Download, \(LocalModels.size(bytes))", action: fetch)
            case .loading(let got):
                Coming(got: got, all: bytes, runs: true)
                Button("Pause the download", action: pause)
            case .paused(let got):
                Coming(got: got, all: bytes, runs: false)
                Button("Go on with the download", action: fetch)
                discard
            case .checking: HStack(spacing: 10) { ProgressView(); Text("Checking the download").foregroundStyle(.secondary) }
            case .failed(let why):
                Text(why).font(.subheadline).foregroundStyle(Color.bad)
                Button(begun ? "Go on with the download" : "Try again", action: fetch)
                if begun { discard }
            case .ready:
                Button(draws ? "Draw with it" : "Chat with it", action: use)
                Sure(label: "Delete it", question: "Delete \(name)? This frees \(LocalModels.size(bytes)). The chats stay.", yes: "Delete") { withAnimation { delete() } }
            }
        }
        .animation(.smooth(duration: 0.3), value: state == .ready)
    }

    /// How much of a model has come.
    private struct Coming: View {
        let got: Int64, all: Int64, runs: Bool
        @State var stuck = false
        var body: some View {
            VStack(alignment: .leading, spacing: 8) {
                ProgressView(value: Double(min(got, all)), total: Double(all)).animation(.linear(duration: 0.3), value: got)
                Text(got == 0 && runs ? "Connecting" : "\(LocalModels.size(got)) of \(LocalModels.size(all))").font(.subheadline).foregroundStyle(.secondary).monospacedDigit()
                if stuck, runs { Text("Nothing is coming right now. It goes on by itself; if not, try another network, or turn your VPN on or off.").font(.subheadline) }
            }
            .padding(.vertical, 4)
            .animation(.smooth(duration: 0.3), value: stuck)
            .task(id: got) {
                stuck = false
                try? await Task.sleep(for: .seconds(25))
                if !Task.isCancelled { stuck = true }
            }
        }
    }
}

// ---- services ----------------------------------------------------------------------------------------

struct ProvidersScreen: View {
    @Environment(Phone.self) private var phone
    @State var editing: Provider?

    var body: some View {
        Form {
            if !phone.chats.providers.isEmpty {
                SwiftUI.Section { ForEach(phone.chats.providers) { p in Button { editing = p } label: { LabeledContent(p.name, value: "\(p.all.count) \(p.all.count == 1 ? "model" : "models")").contentShape(.rect) }.foregroundStyle(Color.ink) } }
            }
            SwiftUI.Section {
                ForEach(Provider.known.filter { k in !phone.chats.providers.contains { $0.id == k.id } }) { p in Button(p.name) { editing = p } }
                Button("Another one, by its address") { editing = Provider() }
            } header: { Text("Add") } footer: { Text("Keys stay on this phone and go only to the address they belong to.") }
        }
        .navigationTitle("Services").navigationBarTitleDisplayMode(.inline)
        .sheet(item: $editing) { ProviderSheet(provider: $0, new: !phone.chats.providers.contains($0)) }
    }
}

private struct ProviderSheet: View {
    @Environment(Phone.self) private var phone
    @Environment(\.dismiss) private var dismiss
    @State var provider: Provider
    let new: Bool
    @State var busy = false
    @State var error = ""
    @State var model = ""
    private var known: Bool { Provider.known.contains { $0.id == provider.id } }
    private var complete: Bool { !provider.address.trimmingCharacters(in: .whitespaces).isEmpty }

    var body: some View {
        NavigationStack {
            Form {
                SwiftUI.Section {
                    if !known {
                        TextField("Name", text: $provider.name)
                        TextField("Address, such as https://api.example.com/v1", text: $provider.address).keyboardType(.URL).textContentType(.URL)
                        Picker("Speaks", selection: $provider.format) {
                            Text("OpenAI").tag(Provider.Format.openai)
                            Text("Anthropic").tag(Provider.Format.anthropic)
                        }
                    }
                    KeyField(key: $provider.key)
                } footer: { if !error.isEmpty { Text(error).foregroundStyle(Color.bad) } else if !known { Text("Nearly every service speaks like OpenAI. A program on your own network works too, without a key.") } }
                .textInputAutocapitalization(.never).autocorrectionDisabled()
                SwiftUI.Section {
                    ForEach(provider.own ?? [], id: \.self) { m in
                        HStack {
                            Text(verbatim: m)
                            Spacer()
                            Button("Remove", systemImage: "minus.circle") { withAnimation { provider.own?.removeAll { $0 == m } } }.labelStyle(.iconOnly).buttonStyle(.borderless).foregroundStyle(.secondary)
                        }
                    }
                    HStack {
                        TextField("Add a model by its name", text: $model).submitLabel(.done).onSubmit(add)
                        if !model.trimmingCharacters(in: .whitespaces).isEmpty { Button("Add", action: add).buttonStyle(.borderless).fontWeight(.semibold) }
                    }
                    if !provider.models.isEmpty { LabeledContent("From the service", value: "\(provider.models.count)") }
                } header: { Text("Models") } footer: { Text("The service is asked for its models when you save. Write names yourself if it does not list them, or if one is missing.") }
                .textInputAutocapitalization(.never).autocorrectionDisabled()
                if !new { SwiftUI.Section { Sure(label: "Remove this service", question: "Remove \(provider.name)? Its key is deleted; the chats stay.", yes: "Remove") { phone.chats.remove(provider); dismiss() } } }
            }
            .disabled(busy)
            .navigationTitle(provider.name.isEmpty ? "New service" : provider.name).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { if busy { ProgressView() } else { Button("Save", systemImage: "checkmark", action: save).disabled(!complete) } }
            }
        }
    }

    private func add() {
        withAnimation { _ = provider.add(model) }
        model = ""
    }

    private func save() {
        // Written, and "Add" not tapped.
        add()
        busy = true
        Task {
            defer { busy = false }
            var p = provider
            do {
                let host = try p.url("models").host() ?? ""
                if p.name.trimmingCharacters(in: .whitespaces).isEmpty { p.name = host }
                // Without a list the names written by hand have to do.
                do { p.models = try await p.ask() } catch { if p.all.isEmpty { throw error } }
                let first = phone.chats.providers.isEmpty
                phone.chats.put(p)
                phone.say("\(p.name): \(p.all.count) \(p.all.count == 1 ? "model" : "models")")
                dismiss()
                // What it was added for.
                if first { phone.newChat() }
            } catch { self.error = error.localizedDescription }
        }
    }
}
