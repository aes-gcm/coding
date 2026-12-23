// A chat with a model.
import SwiftUI

struct ChatScreen: View {
    @Environment(Phone.self) private var phone
    let chat: Chat
    @State var choosing = false
    /// The next message is a picture to be made.
    @State var drawing = false
    @State var renaming = false
    @State var deleting = false
    @State var title = ""

    private var chats: Chats { phone.chats }
    private var tuning: Tuning {
        Tuning(model: chats.choice(chat).map { shortModel($0.model) } ?? "", effort: (here ? chats.thinkingHere : chats.thinking).rawValue, efforts: Provider.Thinking.allCases.map { ($0.rawValue, $0.name) },
               setEffort: { if let t = Provider.Thinking(rawValue: $0) { if here { chats.thinkingHere = t } else { chats.thinking = t } } }, pickModel: { choosing = true })
    }
    /// The model is on this phone.
    private var here: Bool { chats.choice(chat)?.provider.onPhone == true }
    private func back(_ m: Outgoing?) { if let m { phone.draft(chat.id).putBack(m) } }

    var body: some View {
        Thread(sends: chat.sends) {
            if chat.messages.isEmpty {
                VStack(spacing: 18) {
                    Mark(size: 7).foregroundStyle(.tertiary)
                    Text("What is on your mind?").font(.title3.weight(.semibold)).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity).padding(.top, 130).transition(.opacity)
            }
            ForEach(chat.messages) { MessageView(message: $0, chat: chat).transition(.opacity) }
        } dock: {
            VStack(spacing: 0) {
                if let a = chat.asks { ToolAskCard(ask: a).id(a.id).transition(.move(edge: .bottom).combined(with: .opacity)) }
                if !chat.queued.isEmpty {
                    Queued(messages: chat.queued.map { ($0.text, $0.images.compactMap { UIImage(data: $0.jpeg) }) }, note: "Queued: goes when the answer is done") { chats.sendNow(chat) } back: { back(chats.takeBack(chat)) }
                }
                Composer(draft: phone.draft(chat.id), placeholder: drawing ? "Describe the picture" : "Message", busy: chat.busy, disabled: chats.choice(chat) == nil && !drawing, photos: !here,
                         hosts: phone.hosts, tuning: tuning, tools: Bindable(chats.tools).settings.on,
                         draws: chats.tools.settings.painter == nil && chats.onlyPainter == nil ? nil : $drawing.animation(.smooth(duration: 0.25))) { m in
                    guard drawing else { return chats.send(m, to: chat) }
                    drawing = false
                    return chats.sendPicture(m, to: chat)
                } stop: { back(chats.interrupt(chat)) }
            }
        }
        .animation(.smooth(duration: 0.3), value: chat.messages.count)
        .animation(.smooth(duration: 0.3), value: chat.queued.count)
        .animation(.smooth(duration: 0.3), value: chat.asks?.id)
        .background(Color.paper)
        .navigationBarTitleDisplayMode(.inline)
        .navigationTitle(chat.title)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if chat.messages.isEmpty { EmptyView() } else {
                    Menu("More", systemImage: "ellipsis") {
                        Button("New chat", systemImage: "square.and.pencil") { phone.newChat() }
                        Button("Rename", systemImage: "pencil") { (title, renaming) = (chat.title, true) }
                        Button("Delete chat", systemImage: "trash", role: .destructive) { deleting = true }
                    }
                }
            }
        }
        .sheet(isPresented: $choosing) { ModelSheet(chat: chat) }
        .task {
            // Nothing was chosen yet.
            guard chat.messages.isEmpty, chats.choice(chat) == nil, !chats.sources.isEmpty else { return }
            try? await Task.sleep(for: .milliseconds(600))
            choosing = true
        }
        .alert("Name of the chat", isPresented: $renaming) {
            TextField("Name", text: $title)
            Button("Save") { chats.rename(chat, title) }
            Button("Cancel", role: .cancel) {}
        }
        .confirmationDialog("Delete this chat for good?", isPresented: $deleting, titleVisibility: .visible) {
            Button("Delete chat", role: .destructive) {
                phone.path = []
                chats.delete(chat)
            }
        }
    }
}

/// Without the maker's name in front: "deepseek/deepseek-v4" says it twice.
func shortModel(_ m: String) -> String { m.split(separator: "/").last.map(String.init) ?? m }

private struct MessageView: View {
    @Environment(Phone.self) private var phone
    let message: Message
    let chat: Chat
    @State var images: [UIImage] = []
    @State var selecting = false

    var body: some View {
        if message.user {
            Bubble(text: message.text, images: images)
                .contextMenu {
                    if !message.text.isEmpty {
                        Button("Copy", systemImage: "square.on.square") { copy(message.text) }
                        Button("Select text", systemImage: "selection.pin.in.out") { selecting = true }
                    }
                    Button("Edit", systemImage: "pencil") { if let m = phone.chats.edit(message, in: chat) { phone.draft(chat.id).putBack(m) } }
                }
                .task { images = message.photos.compactMap { UIImage(contentsOfFile: phone.chats.photo($0, in: chat).path(percentEncoded: false)) } }
                .sheet(isPresented: $selecting) { SelectText(text: message.text) }
        } else {
            VStack(alignment: .leading, spacing: 10) {
                ForEach(Deeds.all(message.steps)) { d in
                    if let w = d.words { MarkdownView(text: w).equatable().copyable(w) } else { DeedsView(deeds: d, chat: chat) }
                }
                .transition(.opacity)
                // From the first moment, whether the model shows its thoughts or not; but not while a tool is at work.
                if !message.thinking.isEmpty || (message.live && message.text.isEmpty && !message.steps.contains(where: \.going)) {
                    ThinkingView(text: message.thinking, since: message.live && message.text.isEmpty ? message.since : nil, seconds: message.seconds, doing: message.live && phone.chats.local.waking && phone.chats.choice(chat)?.provider.onPhone == true ? "Loading the model" : "Thinking").transition(.opacity)
                }
                if !message.text.isEmpty { Flow(message.text, live: message.live) { MarkdownView(text: $0).equatable() }.copyable(message.text).transition(.opacity.animation(.easeOut(duration: 0.25).delay(message.thinking.isEmpty ? 0 : 0.18))) }
                if let e = message.error { Text(e).font(.subheadline).foregroundStyle(Color.bad) }
                if !message.live {
                    HStack(spacing: 4) {
                        if !message.words.isEmpty { button("Copy", "square.on.square") { copy(message.words) } }
                        if message.id == chat.messages.last?.id { button("Answer again", "arrow.clockwise") { phone.chats.reply(in: chat) } }
                    }
                    .padding(.leading, -10).transition(.opacity)
                }
            }
            .animation(.smooth(duration: 0.35), value: message.live)
            .animation(.smooth(duration: 0.35), value: message.text.isEmpty)
            .animation(.smooth(duration: 0.35), value: message.steps.count)
        }
    }

    private func button(_ label: String, _ icon: String, _ action: @escaping () -> Void) -> some View {
        Button(label, systemImage: icon, action: action).labelStyle(.iconOnly).font(.subheadline).foregroundStyle(.secondary).buttonStyle(.plain).frame(width: 38, height: 34).contentShape(.rect)
    }
}

/// Every model of every service.
struct ModelSheet: View {
    @Environment(Phone.self) private var phone
    @Environment(\.dismiss) private var dismiss
    let chat: Chat
    @State var query = ""

    var body: some View {
        let now = phone.chats.choice(chat)
        NavigationStack {
            List {
                ForEach(phone.chats.sources) { p in
                    let models = p.all.filter { query.isEmpty || $0.localizedCaseInsensitiveContains(query) }
                    if !models.isEmpty {
                        SwiftUI.Section(p.name) {
                            ForEach(models, id: \.self) { m in
                                Button {
                                    phone.chats.choose(p, m, for: chat)
                                    dismiss()
                                } label: { Chosen(title: m, on: now?.provider.id == p.id && now?.model == m) }
                            }
                        }
                    }
                }
                let name = query.trimmingCharacters(in: .whitespaces)
                if !name.isEmpty {
                    // One that the service does not list.
                    SwiftUI.Section {
                        ForEach(phone.chats.providers.filter { !$0.all.contains(name) }) { p in
                            Button {
                                var p = p
                                p.add(name)
                                phone.chats.put(p)
                                phone.chats.choose(p, name, for: chat)
                                dismiss()
                            } label: { Label("Use \"\(name)\" from \(p.name)", systemImage: "plus") }
                        }
                    } footer: { Text("For a model that is not in the list: write its name exactly as the service does.") }
                }
                SwiftUI.Section {
                    Button("Manage services") {
                        dismiss()
                        phone.path = [.settings, .providers]
                    }
                    Button("Models that work without internet") {
                        dismiss()
                        phone.path = [.settings, .local]
                    }
                }
            }
            .searchable(text: $query, prompt: "Search, or write a model's name")
            .textInputAutocapitalization(.never).autocorrectionDisabled()
            .navigationTitle("Model").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } } }
        }
        .toasts()
        .presentationDetents([.medium, .large])
    }
}

/// A line of a list with a check mark at the one chosen.
struct Chosen: View {
    let title: String
    var sub = ""
    let on: Bool
    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).foregroundStyle(Color.ink)
                if !sub.isEmpty { Text(sub).font(.subheadline).foregroundStyle(.secondary) }
            }
            Spacer(minLength: 8)
            if on { Image(systemName: "checkmark").fontWeight(.semibold) }
        }
        .contentShape(.rect).accessibilityElement(children: .combine).accessibilityAddTraits(on ? .isSelected : [])
    }
}
