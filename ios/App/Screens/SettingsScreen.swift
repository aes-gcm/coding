// Services for the chat, computers, and the devices that may use them.
import SwiftUI

struct SettingsScreen: View {
    @Environment(Phone.self) private var phone

    var body: some View {
        @Bindable var chats = phone.chats
        Form {
            SwiftUI.Section("Chat") {
                NavigationLink(value: Route.providers) { LabeledContent("Services", value: chats.providers.isEmpty ? "None yet" : chats.providers.map(\.name).joined(separator: ", ")).lineLimit(1) }
                NavigationLink("Instructions") {
                    Form { SwiftUI.Section { TextField("Nothing", text: $chats.instructions, axis: .vertical).lineLimit(6 ... 30) } footer: { Text("Sent along with every chat: what the model should know about you, and how it should answer.") } }
                        .navigationTitle("Instructions").navigationBarTitleDisplayMode(.inline)
                }
            }
            SwiftUI.Section("Code") {
                ForEach(phone.hosts) { h in NavigationLink(value: Route.computer(h.id)) { LabeledContent(h.name, value: h.status.text) } }
                NavigationLink("Add a computer", value: Route.link)
            }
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

// ---- services ----------------------------------------------------------------------------------------

struct ProvidersScreen: View {
    @Environment(Phone.self) private var phone
    @State var editing: Provider?

    var body: some View {
        Form {
            if !phone.chats.providers.isEmpty {
                SwiftUI.Section { ForEach(phone.chats.providers) { p in Button { editing = p } label: { LabeledContent(p.name, value: "\(p.models.count) models").contentShape(.rect) }.foregroundStyle(Color.ink) } }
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
    /// The key is being written; one that is there already is not shown.
    @State var key: Bool

    init(provider: Provider, new: Bool) {
        self.new = new
        _provider = State(initialValue: provider)
        _key = State(initialValue: provider.key.isEmpty)
    }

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
                    // Not a password field: iOS would offer to keep it as one.
                    if key { TextField("Key", text: $provider.key).font(.system(.body, design: .monospaced)).keyboardType(.asciiCapable) } else {
                        LabeledContent("Key") {
                            Text(verbatim: "…\(provider.key.suffix(4))").font(.system(.body, design: .monospaced))
                            Button("Change") { (provider.key, key) = ("", true) }.buttonStyle(.borderless).fontWeight(.semibold)
                        }
                    }
                } footer: { if !error.isEmpty { Text(error).foregroundStyle(Color.bad) } else if !known { Text("Nearly every service speaks like OpenAI. A program on your own network works too, without a key.") } }
                .textInputAutocapitalization(.never).autocorrectionDisabled()
                if !error.isEmpty {
                    SwiftUI.Section { TextField("Name of a model", text: $model).textInputAutocapitalization(.never).autocorrectionDisabled() } footer: { Text("If the service does not list its models, write the name of one.") }
                }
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

    private func save() {
        busy = true
        Task {
            defer { busy = false }
            var p = provider
            do {
                let host = try p.url("models").host() ?? ""
                if p.name.trimmingCharacters(in: .whitespaces).isEmpty { p.name = host }
                let m = model.trimmingCharacters(in: .whitespaces)
                if m.isEmpty { p.models = try await p.ask() } else if !p.models.contains(m) { p.models.insert(m, at: 0) }
                let first = phone.chats.providers.isEmpty
                phone.chats.put(p)
                phone.say("\(p.name): \(p.models.count) \(p.models.count == 1 ? "model" : "models")")
                dismiss()
                // What it was added for.
                if first { phone.newChat() }
            } catch { self.error = error.localizedDescription }
        }
    }
}
