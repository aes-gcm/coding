// A chat with a model.
import SwiftUI

struct ChatScreen: View {
    @Environment(Phone.self) private var phone
    let chat: Chat
    @State var choosing = false
    @State var renaming = false
    @State var deleting = false
    @State var title = ""

    private var chats: Chats { phone.chats }
    private func back(_ m: Outgoing?) { if let m { phone.draft(chat.id).putBack(m) } }

    var body: some View {
        Thread(sends: chat.sends) {
            if chat.messages.isEmpty { Mark(size: 7).foregroundStyle(.tertiary).frame(maxWidth: .infinity).padding(.top, 150) }
            ForEach(chat.messages) { MessageView(message: $0, chat: chat) }
            if !chat.queued.isEmpty {
                Queued(messages: chat.queued.map { ($0.text, $0.images.compactMap { UIImage(data: $0.jpeg) }) }, note: "Queued: goes when the answer is done") { chats.sendNow(chat) } back: { back(chats.takeBack(chat)) }
            }
        } dock: {
            Composer(draft: phone.draft(chat.id), placeholder: "Message", busy: chat.busy, disabled: chats.choice(chat) == nil,
                     // A computer writes down what is said; without one there is the keyboard's own microphone.
                     hosts: phone.hosts) { chats.send($0, to: chat) } stop: { back(chats.interrupt(chat)) }
        }
        .background(Color.paper)
        .navigationBarTitleDisplayMode(.inline)
        .navigationTitle(chat.title)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Button { choosing = true } label: {
                    VStack(spacing: 1) {
                        Text(chat.title).font(.subheadline.weight(.semibold)).lineLimit(1)
                        HStack(spacing: 3) {
                            Text(chats.choice(chat).map { shortModel($0.model) } ?? "Choose a model").lineLimit(1)
                            Image(systemName: "chevron.down").font(.system(size: 9, weight: .semibold))
                        }
                        .font(.caption).foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: 210).contentShape(.rect)
                }
                .buttonStyle(.plain).accessibilityHint("Choose the model")
            }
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
            guard chat.messages.isEmpty, chats.choice(chat) == nil, !chats.providers.isEmpty else { return }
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
                if !message.thinking.isEmpty { ThinkingView(text: message.thinking, since: message.live && message.text.isEmpty ? message.date : nil, seconds: message.seconds) }
                if !message.text.isEmpty { MarkdownView(text: message.text).equatable().copyable(message.text) } else if message.live, message.thinking.isEmpty { Pulse() }
                if let e = message.error { Text(e).font(.subheadline).foregroundStyle(Color.bad) }
                if !message.live {
                    HStack(spacing: 4) {
                        if !message.text.isEmpty { button("Copy", "square.on.square") { copy(message.text) } }
                        if message.id == chat.messages.last?.id { button("Answer again", "arrow.clockwise") { phone.chats.reply(in: chat) } }
                    }
                    .padding(.leading, -10)
                }
            }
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
                ForEach(phone.chats.providers) { p in
                    let models = p.models.filter { query.isEmpty || $0.localizedCaseInsensitiveContains(query) }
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
                SwiftUI.Section {
                    Button("Manage services") {
                        dismiss()
                        phone.path = [.settings, .providers]
                    }
                }
            }
            .searchable(text: $query, prompt: "Search models")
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
