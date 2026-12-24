// The first screen: the chats, or one computer with its open sessions and saved chats. Which of the two, the search and
// the button for something new are at the bottom, where the thumb is.
import SwiftUI

struct HomeScreen: View {
    @Environment(Phone.self) private var phone
    @State var query = ""

    private var ready: Bool { phone.half == .chat ? !phone.chats.sources.isEmpty : phone.here?.phase == .ready }

    var body: some View {
        ZStack {
            switch phone.half {
            case .chat: ChatList(query: query.trimmingCharacters(in: .whitespaces)).transition(.opacity)
            case .code: CodeList(query: query.trimmingCharacters(in: .whitespaces)).transition(.opacity)
            }
        }
        .animation(.smooth(duration: 0.28), value: phone.half)
        .scrollEdgeEffectStyle(.hard, for: .top)
        .background(Color.paper)
        .searchable(text: $query, prompt: phone.half == .chat ? "Search chats" : "Search \(phone.here?.name ?? "chats")")
        .searchToolbarBehavior(.minimize)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { Button("Settings", systemImage: "gearshape") { phone.path = [.settings] } }
            ToolbarItem(placement: .bottomBar) {
                // Not the segmented picker of iOS: in a bar it lies on glass of its own, and the two do not fit into each other.
                Choice(all: Half.allCases, chosen: phone.half, choose: { phone.half = $0 }) { h, on in
                    Text(h.rawValue).font(.subheadline.weight(.semibold)).foregroundStyle(on ? .primary : .secondary)
                }
                .frame(width: 168, height: 48).glassEffect(.regular, in: .capsule)
            }
            .sharedBackgroundVisibility(.hidden)
            ToolbarSpacer(.flexible, placement: .bottomBar)
            DefaultToolbarItem(kind: .search, placement: .bottomBar)
            ToolbarSpacer(.fixed, placement: .bottomBar)
            ToolbarItem(placement: .bottomBar) {
                Button(phone.half == .chat ? "New chat" : "New session", systemImage: "square.and.pencil") {
                    if phone.half == .chat { phone.newChat() } else if let h = phone.here { phone.newSession(on: h) }
                }
                .buttonStyle(.glassProminent).disabled(!ready)
            }
        }
        .onChange(of: phone.half) { query = "" }
    }
}

/// A row of either list.
struct Row<End: View>: View {
    let title: String
    var sub = ""
    @ViewBuilder let end: End
    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.body.weight(.medium)).lineLimit(1)
                if !sub.isEmpty { Text(sub).font(.subheadline).foregroundStyle(.secondary).lineLimit(1) }
            }
            Spacer(minLength: 0)
            end
        }
        .frame(minHeight: 46).contentShape(.rect)
    }
}

struct TimeLabel: View {
    let ms: Double
    var body: some View { Text(when(ms)).font(.subheadline).foregroundStyle(.secondary).monospacedDigit() }
}

/// Goes by with its rows. As the header of a section it would stay at the top, and lie on the row under it.
private struct Header: View {
    let name: String
    var body: some View {
        Text(name).font(.subheadline.weight(.semibold)).foregroundStyle(Color.ink.opacity(0.55)).accessibilityAddTraits(.isHeader)
            .listRowSeparator(.hidden).listRowBackground(Color.clear).listRowInsets(.init(top: 18, leading: 20, bottom: 4, trailing: 20))
    }
}

extension View {
    fileprivate func plainRow() -> some View { listRowSeparator(.hidden).listRowBackground(Color.clear).listRowInsets(.init(top: 5, leading: 20, bottom: 5, trailing: 20)) }
}

// ---- chats with a model ------------------------------------------------------------------------

struct ChatList: View {
    @Environment(Phone.self) private var phone
    let query: String
    @State var renaming: Chat?
    @State var deleting: Chat?
    @State var title = ""
    @State var opening = false
    @State var anew = false

    private struct Day: Identifiable { let id: String, chats: [Chat] }
    private var days: [Day] {
        let byId = Dictionary(phone.chats.all.map { ($0.id, $0) }) { $1 }
        return byDay(phone.chats.all.map { ChatSummary(id: $0.id, title: "", cwd: "", updated: $0.updated.timeIntervalSince1970 * 1000) }).map { d in .init(id: d.id, chats: d.chats.compactMap { byId[$0.id] }) }
    }

    var body: some View {
        Group {
            if !phone.chats.loaded { Color.clear } else if phone.keep.remembered, phone.chats.sources.isEmpty, phone.chats.all.isEmpty {
                // The app was here before, and what it knew is still on this phone.
                Notice(icon: "externaldrive", title: "Bring everything back", text: "You had turned on Keep my data: your chats, services, computers and models are in the folder \"\(Keep.name)\" on this iPhone. Tap Open once, and they are here again.") {
                    VStack(spacing: 10) {
                        Button("Open the folder") { if Signature.wants == nil { opening = true } else { phone.path = [.settings, .keep] } }.buttonStyle(MainButton())
                        Button("Begin anew") { withAnimation { phone.keep.forget(); anew = true } }.buttonStyle(MainButton(quiet: true))
                    }
                    .frame(maxWidth: 260)
                }
                .id(anew)
            } else if phone.chats.sources.isEmpty, phone.chats.all.isEmpty {
                VStack(spacing: 0) {
                    Notice(icon: "bubble.left.and.bubble.right", title: "Chat with any model", text: "Add a service with its key: OpenAI, Anthropic, OpenRouter, or any other by its address.") {
                        VStack(spacing: 10) {
                            Button("Add a service") { phone.path = [.settings, .providers] }.buttonStyle(MainButton())
                            Button("Use one without internet") { phone.path = [.settings, .local] }.buttonStyle(MainButton(quiet: true))
                        }
                        .frame(maxWidth: 260)
                    }
                }
            } else if !query.isEmpty {
                let found = phone.chats.find(query)
                if found.isEmpty { Notice(icon: "magnifyingglass", title: "Nothing found") {} } else { List { ForEach(found) { row($0) } }.listStyle(.plain) }
            } else if phone.chats.all.isEmpty {
                Notice(icon: "bubble.left.and.bubble.right", title: "No chats yet") { Button("New chat") { phone.newChat() }.buttonStyle(MainButton()).frame(maxWidth: 220) }
            } else {
                List {
                    ForEach(days) { d in
                        Header(name: d.id)
                        ForEach(d.chats) { row($0) }
                    }
                }
                .listStyle(.plain)
            }
        }
        .navigationTitle("Chats").navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $opening) { FolderPicker(at: phone.keep.place) { u in opening = false; if let u { Task { await phone.keep(in: u) } } }.ignoresSafeArea() }
        .alert("Name of the chat", isPresented: Binding { renaming != nil } set: { if !$0 { renaming = nil } }) {
            TextField("Name", text: $title)
            Button("Save") { if let c = renaming { phone.chats.rename(c, title) } }
            Button("Cancel", role: .cancel) {}
        }
        .confirmationDialog("Delete \"\(deleting?.title ?? "")\" for good?", isPresented: Binding { deleting != nil } set: { if !$0 { deleting = nil } }, titleVisibility: .visible) {
            Button("Delete chat", role: .destructive) { if let c = deleting { withAnimation { phone.chats.delete(c) } } }
        }
    }

    private func row(_ c: Chat) -> some View {
        Button { phone.path = [.chat(c)] } label: {
            Row(title: c.title) { if c.busy { ProgressView().controlSize(.small) } else { TimeLabel(ms: c.updated.timeIntervalSince1970 * 1000) } }
        }
        .buttonStyle(.plain).plainRow()
        .swipeActions { Button("Delete", systemImage: "trash") { deleting = c }.tint(.red) }
        .contextMenu {
            Button("Rename", systemImage: "pencil") { (title, renaming) = (c.title, c) }
            Button("Delete", systemImage: "trash", role: .destructive) { deleting = c }
        }
    }
}

// ---- a computer -----------------------------------------------------------------------------------

struct CodeList: View {
    @Environment(Phone.self) private var phone
    let query: String

    var body: some View {
        if phone.fresh {
            if phone.loaded { LinkView(first: true).navigationTitle("").navigationBarTitleDisplayMode(.inline) } else { Color.clear }
        } else if let h = phone.here {
            let one = phone.hosts.count == 1
            ZStack { Computer(host: h, query: query).id(h.id).transition(.opacity) }
                .safeAreaBar(edge: .top, spacing: 0) { if !one { Computers() } }
                .navigationTitle(one ? h.name : "Computers").navigationSubtitle(one ? h.status.text : "")
                .navigationBarTitleDisplayMode(.inline)
        }
    }
}

/// The computers and what they are doing. A line of its own under the title, as wide as the screen: beside the title a
/// name would be cut off, and the button for the settings would push it out of the middle.
private struct Computers: View {
    @Environment(Phone.self) private var phone

    var body: some View {
        Group {
            if phone.hosts.count > 3 {
                ScrollView(.horizontal) { choice.frame(width: CGFloat(phone.hosts.count) * 128) }.scrollIndicators(.hidden)
            } else { choice }
        }
        .frame(height: 54)
        .background(Color.card, in: .capsule).clipShape(.capsule)
        .frame(maxWidth: 560)
        .padding(.horizontal, 20).padding(.top, 4).padding(.bottom, 8)
    }

    private var choice: some View {
        Choice(all: phone.hosts.map(\.id), chosen: phone.here?.id, choose: { phone.choose($0) }) { id, on in
            if let h = phone.host(id) {
                let s = h.status
                VStack(spacing: 1) {
                    Text(h.name).font(.subheadline.weight(.semibold)).foregroundStyle(on ? .primary : .secondary).minimumScaleFactor(0.85).truncationMode(.middle)
                    Text(s.text).contentTransition(.opacity).font(.caption2.weight(s.needs > 0 ? .bold : .regular)).foregroundStyle(s.needs > 0 ? AnyShapeStyle(Color.paper) : AnyShapeStyle(.secondary))
                        .padding(.horizontal, 6).background { if s.needs > 0 { Capsule().fill(Color.ink) } }
                }
                .animation(.smooth(duration: 0.3), value: s)
            }
        }
    }
}

private struct Computer: View {
    @Environment(Phone.self) private var phone
    let host: Host
    let query: String
    @State var found: [ChatSummary]?
    @State var deleting: ChatSummary?

    /// What is asked again when a session opens, closes, or finishes.
    private var key: String { "\(host.phase == .ready)" + host.sessions.map { "\($0.id)\($0.busy)\($0.title)" }.joined() }

    var body: some View {
        ZStack {
            if !host.known || [.off, .locked, .refused].contains(host.phase) {
                if host.phase == .connecting, !host.slow { Color.clear } else { Away(host: host) }
            } else if !query.isEmpty, let found {
                let shown = found.filter { !host.removed.contains($0.id) }
                if shown.isEmpty { Notice(icon: "magnifyingglass", title: "Nothing found") {} } else { List { ForEach(shown) { row($0) } }.listStyle(.plain) }
            } else { list }
        }
        .animation(.smooth(duration: 0.3), value: host.known).animation(.smooth(duration: 0.3), value: host.phase)
        .task(id: key) { if host.phase == .ready { await host.refreshChats() } }
        .task(id: host.phase == .ready) { if host.phase == .ready, host.folders == nil { try? await host.prepare() } }
        .task(id: query) {
            guard !query.isEmpty else { return found = nil }
            try? await Task.sleep(for: .milliseconds(150))
            if !Task.isCancelled, let r = await host.find(query), !Task.isCancelled { found = r }
        }
        .confirmationDialog("Delete \"\(deleting?.title ?? "")\" for good?", isPresented: Binding { deleting != nil } set: { if !$0 { deleting = nil } }, titleVisibility: .visible) {
            Button("Delete chat", role: .destructive) { if let c = deleting { Task { await phone.attempt { try await host.deleteChat(c.id) } } } }
        }
    }

    private var list: some View {
        // Newest first. Not by what they are doing: a row must not leave from under the finger.
        let open = host.sessions.sorted { $0.started > $1.started }
        let chats = host.chats?.filter { c in !host.removed.contains(c.id) && !open.contains { $0.chatId == c.id } }
        return List {
            if !open.isEmpty {
                Header(name: "Open")
                ForEach(Array(open.enumerated()), id: \.element.id) { i, s in session(s, first: i == 0, last: i == open.count - 1) }
            }
            if let chats {
                ForEach(byDay(chats)) { d in
                    Header(name: d.id)
                    ForEach(d.chats) { c in row(c).onAppear { if c.id == chats.last?.id { Task { await host.moreChats() } } } }
                }
                if chats.isEmpty, open.isEmpty {
                    Notice(icon: "terminal", title: "Nothing here yet", text: "Start a session, and a terminal window opens on \(host.name).") {}.plainRow()
                }
            }
        }
        .listStyle(.plain)
        .animation(.smooth(duration: 0.35), value: open.map(\.id)).animation(.smooth(duration: 0.3), value: chats == nil)
    }

    private func session(_ s: SessionSummary, first: Bool, last: Bool) -> some View {
        Button { phone.path = [.talk(Talk(host, .session(s.id), chatId: s.chatId))] } label: {
            Row(title: s.title, sub: shortPath(s.cwd)) {
                if let a = s.asks.first {
                    Text(a == .permission ? "Approve" : a == .question ? "Answer" : "Review").font(.footnote.weight(.semibold)).foregroundStyle(Color.paper).padding(.horizontal, 11).padding(.vertical, 5).background(Color.ink, in: .capsule)
                } else if s.busy {
                    HStack(spacing: 8) {
                        if let t = s.since { Clock(since: t).font(.subheadline).foregroundStyle(.secondary) }
                        ProgressView().controlSize(.small)
                    }
                    .accessibilityLabel("Working")
                }
            }
        }
        .buttonStyle(.plain)
        .listRowInsets(.init(top: first ? 9 : 6, leading: 38, bottom: last ? 9 : 6, trailing: 34))
        .listRowSeparator(.hidden)
        .listRowBackground(
            UnevenRoundedRectangle(topLeadingRadius: first ? 24 : 0, bottomLeadingRadius: last ? 24 : 0, bottomTrailingRadius: last ? 24 : 0, topTrailingRadius: first ? 24 : 0).fill(Color.card)
                .overlay(alignment: .bottom) { if !last { Rectangle().fill(Color.hairline).frame(height: 0.5).padding(.leading, 18) } }
                .padding(.horizontal, 20)
        )
    }

    private func row(_ c: ChatSummary) -> some View {
        Button {
            // Asked now, not when the list was made: it may have been opened since.
            let sid = host.sessions.first { $0.chatId == c.id }?.id
            phone.path = [.talk(Talk(host, sid.map { .session($0) } ?? .chat(c.id), listed: c))]
        } label: { Row(title: c.title, sub: shortPath(c.cwd)) { TimeLabel(ms: c.updated) } }
            .buttonStyle(.plain).plainRow()
            .swipeActions { Button("Delete", systemImage: "trash") { deleting = c }.tint(.red) }
            .contextMenu { Button("Delete", systemImage: "trash", role: .destructive) { deleting = c } }
    }
}
