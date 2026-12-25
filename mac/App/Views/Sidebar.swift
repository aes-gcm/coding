// What there is: a new session, the search, the open sessions, and the saved chats by day or by folder. Newest first, and
// never sorted by what sessions are doing: a row must not leave from under the pointer.
import SwiftUI

struct Sidebar: View {
    @Environment(Center.self) private var center
    let desk: Desk
    @State private var query = ""
    @State private var found: [ChatSummary]?
    @AppStorage("byFolder", store: Store.defaults) private var byFolder = false
    @FocusState private var searching: Bool

    private var host: Host { center.host }
    private enum Place: Hashable { case session(String), chat(String) }

    private var chosen: Place? {
        switch desk.talk.place {
        case .new: nil
        case .chat(let id): .chat(id)
        case .session(let sid): .session(sid)
        }
    }

    var body: some View {
        List(selection: Binding { chosen } set: { go($0) }) {
            if query.isEmpty { everything } else if let found {
                if found.isEmpty { Text("Nothing found").font(.subheadline).foregroundStyle(.secondary) }
                ForEach(found.filter { !host.removed.contains($0.id) }) { row($0) }
            }
        }
        .listStyle(.sidebar)
        // The soft edge would lie over the search field when the list is longer than the window.
        .scrollEdgeEffectHidden(true, for: .top)
        .animation(.smooth(duration: 0.3), value: host.sessions.map(\.id))
        .searchable(text: $query, placement: .sidebar, prompt: "Search chats")
        .searchFocused($searching)
        .onChange(of: desk.searches) { searching = true }
        .task(id: query) {
            guard !query.isEmpty else { return found = nil }
            try? await Task.sleep(for: .milliseconds(150))
            if !Task.isCancelled, let r = await host.find(query), !Task.isCancelled { found = r }
        }
        .toolbar {
            ToolbarItem { Button("New Session", systemImage: "square.and.pencil") { desk.new() }.help("New session (⌘N)") }
        }
        .safeAreaBar(edge: .bottom, spacing: 0) { foot }
    }

    private func go(_ p: Place?) {
        switch p {
        case .session(let sid): desk.open(session: sid)
        case .chat(let id): if let c = (found ?? []).first(where: { $0.id == id }) ?? host.chats?.first(where: { $0.id == id }) { desk.open(chat: c) }
        case nil: break
        }
    }

    @ViewBuilder private var everything: some View {
        let open = host.sessions.sorted { $0.started > $1.started }
        let chats = host.chats?.filter { c in !host.removed.contains(c.id) && !open.contains { $0.chatId == c.id } }
        if !open.isEmpty { SwiftUI.Section("Open") { ForEach(open) { session($0) } } }
        if let chats {
            if byFolder {
                // Folders by when something was last done in them.
                ForEach(chats.reduce(into: [String]()) { if !$0.contains($1.cwd) { $0.append($1.cwd) } }, id: \.self) { f in
                    SwiftUI.Section { ForEach(chats.filter { $0.cwd == f }) { row($0, folder: false) } } header: { Text(folderName(f, home: host.home)).help(nicePath(f, home: host.home)).contextMenu { Button("New Session Here") { desk.new(in: f) } } }
                }
            } else { ForEach(byDay(chats)) { d in SwiftUI.Section(d.id) { ForEach(d.chats) { row($0) } } } }
            if chats.isEmpty, open.isEmpty { Text("Your chats will be here, also those of the terminal.").font(.subheadline).lineLimit(3).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true).padding(.vertical, 6) }
        }
    }

    private func session(_ s: SessionSummary) -> some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 5) {
                    Text(s.title).font(.callout.weight(.medium)).foregroundStyle(Color.ink).lineLimit(1)
                    if !s.inWindow { Image(systemName: "terminal").font(.caption2).foregroundStyle(.secondary).help("In a terminal").accessibilityLabel("In a terminal") }
                }
                Text(shortPath(s.cwd)).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer(minLength: 0)
            if let a = s.asks.first {
                Text(a == .permission ? "Approve" : a == .question ? "Answer" : "Review").font(.caption.weight(.semibold)).foregroundStyle(Color.paper).padding(.horizontal, 9).padding(.vertical, 3).background(Color.ink, in: .capsule)
            } else if s.busy {
                HStack(spacing: 6) {
                    if let t = s.since { Clock(since: t).font(.caption).foregroundStyle(.secondary) }
                    ProgressView().controlSize(.mini)
                }
                .accessibilityLabel("Working")
            }
        }
        .padding(.vertical, 3).tag(Place.session(s.id)).accessibilityElement(children: .combine)
        .contextMenu {
            Button("Open in New Window") { center.seat(.init(sid: s.id)) }
            if let c = s.chatId { Button("Rename…") { desk.renaming = .init(id: c, title: s.title) } }
            Button("Show in Finder") { NSWorkspace.shared.selectFile(nil, inFileViewerRootedAtPath: s.cwd) }
            Button("New Session Here") { desk.new(in: s.cwd) }
            Divider()
            Button("Close Session") { if s.busy || !s.inWindow { desk.closing = s } else { desk.close(s) } }
        }
    }

    private func row(_ c: ChatSummary, folder: Bool = true) -> some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 1) {
                Text(c.title).font(.callout).foregroundStyle(Color.ink).lineLimit(1)
                if folder { Text(shortPath(c.cwd)).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
            }
            Spacer(minLength: 0)
            Text(when(c.updated)).font(.caption).foregroundStyle(.secondary).monospacedDigit().layoutPriority(1)
        }
        .padding(.vertical, folder ? 2 : 3).tag(Place.chat(c.id)).accessibilityElement(children: .combine)
        .contextMenu {
            Button("Open in New Window") { center.seat(.init(chat: c.id)) }
            Button("Rename…") { desk.renaming = .init(id: c.id, title: c.title) }
            Button("Show in Finder") { NSWorkspace.shared.selectFile(nil, inFileViewerRootedAtPath: c.cwd) }
            Button("New Session Here") { desk.new(in: c.cwd) }
            Divider()
            Button("Delete…", role: .destructive) { desk.deleting = c }
        }
    }

    private var foot: some View {
        HStack(spacing: 2) {
            Button("Settings", systemImage: "gearshape") { center.openWindow?(id: "settings") }.help("Settings (⌘,)")
            let p = host.phone
            Button("Phone", systemImage: p["on"].bool && p["connected"].bool ? "iphone.radiowaves.left.and.right" : "iphone") { center.settings(.phone) }.help(p["on"].bool ? p["connected"].bool ? "Your phone can use this Mac" : "Phone: not connected right now" : "Use coding from your phone")
            Spacer()
            Menu {
                Picker("Saved chats", selection: $byFolder) {
                    Text("By Day").tag(false)
                    Text("By Folder").tag(true)
                }
                .pickerStyle(.inline)
            } label: { Image(systemName: "line.3.horizontal.decrease") }
                .menuStyle(.button).menuIndicator(.hidden).fixedSize().help("Group the saved chats").accessibilityLabel("Group the saved chats")
        }
        .labelStyle(FootLabel()).buttonStyle(.plain).foregroundStyle(.secondary).padding(.horizontal, 10).padding(.vertical, 7)
    }

    private struct FootLabel: LabelStyle {
        func makeBody(configuration c: Configuration) -> some View { c.icon.font(.system(size: 14)).frame(width: 30, height: 26).contentShape(.rect).hovers() }
    }
}
