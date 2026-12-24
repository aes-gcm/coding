// A conversation with an agent on a computer: a new one, a saved chat, or an open session.
import SwiftUI

struct TalkScreen: View {
    @Environment(Phone.self) private var phone
    let talk: Talk
    @State var sheet: Sheet?
    @State var deleting = false
    @State var steps: Shown?

    struct Shown: Identifiable { let id: String }
    enum Sheet: String, Identifiable { case folder, model, more, session, sessionModel; var id: String { rawValue } }
    private struct Key: Equatable { let ready: Bool, place: Talk.Place, control: Bool? , host: String }

    private var host: Host { talk.host }
    private var ready: Bool { host.phase == .ready }

    var body: some View {
        Group {
            if !host.known, !(host.phase == .connecting && !host.slow) { Away(host: host) } else if let s = talk.summary, !s.control { old(s) } else { conversation }
        }
        .background(Color.paper)
        .navigationBarTitleDisplayMode(.inline)
        .navigationTitle(host.known ? talk.title : host.name)
        .toolbar { bar }
        .task(id: Key(ready: ready, place: talk.place, control: talk.summary?.control, host: host.id)) { await talk.load() }
        .onDisappear { talk.leave() }
        .sheet(item: $steps) { StepsSheet(talk: talk, first: $0.id) }
        // A panel shows what the computer told: it goes when that is locked.
        .onChange(of: host.known) { _, known in if !known { (sheet, steps) = (nil, nil) } }
        .sheet(item: $sheet) { s in
            switch s {
            case .folder: FolderSheet(talk: talk)
            case .model: CodeModelSheet(models: host.models?.all ?? [], chosen: talk.startModel?.id) { talk.model = $0 }
            case .sessionModel: SessionModelSheet(talk: talk)
            case .more: NewSheet(talk: talk)
            case .session: SessionSheet(talk: talk)
            }
        }
        .confirmationDialog("Delete \"\(talk.title)\" for good?", isPresented: $deleting, titleVisibility: .visible) {
            Button("Delete chat", role: .destructive) {
                guard case .chat(let id) = talk.place else { return }
                Task { if await phone.attempt({ try await host.deleteChat(id) }) != nil { phone.path = [] } }
            }
        }
    }

    // ---- the bar ------------------------------------------------------------------------------------

    @ToolbarContentBuilder private var bar: some ToolbarContent {
        ToolbarItem(placement: .principal) {
            VStack(spacing: 1) {
                Text(host.known ? talk.title : host.name).font(.subheadline.weight(.semibold)).lineLimit(1)
                Group {
                    if talk.isNew, phone.hosts.count > 1, !talk.opening {
                        Menu {
                            ForEach(phone.hosts) { h in Toggle(h.name, isOn: Binding { h === host } set: { _ in talk.move(to: h); phone.choose(h.id) }).disabled(h.phase != .ready) }
                        } label: { HStack(spacing: 3) { Text("on \(host.name)"); Image(systemName: "chevron.down").font(.system(size: 9, weight: .semibold)) }.contentShape(.rect) }
                    } else { subtitle }
                }
                .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                .contentTransition(.opacity).animation(.smooth(duration: 0.3), value: talk.state?.busy).animation(.smooth(duration: 0.3), value: host.status)
            }
            .frame(maxWidth: 220)
        }
        ToolbarItem(placement: .topBarTrailing) {
            if host.known, ready, !talk.opening {
                switch talk.place {
                case .new: Button("More", systemImage: "ellipsis") { sheet = .more }
                case .chat:
                    Menu("More", systemImage: "ellipsis") {
                        Button("Open on \(host.name)", systemImage: "macwindow") { Task { await talk.open() } }
                        Button("Delete chat", systemImage: "trash", role: .destructive) { deleting = true }
                    }
                case .session: if talk.state != nil, !talk.gone { Button("Session settings", systemImage: "ellipsis") { sheet = .session } }
                }
            }
        }
    }

    @ViewBuilder private var subtitle: some View {
        let s = host.status
        if !s.on { Text(s.text) } else if talk.isNew { Text("on \(host.name)") } else if talk.gone { Text("Closed") } else if talk.state?.asks.isEmpty == false || talk.summary?.asks.isEmpty == false { Text("Waiting for you").fontWeight(.semibold).foregroundStyle(Color.ink) } else if talk.state?.busy ?? talk.summary?.busy == true {
            HStack(spacing: 4) {
                Text("Working")
                if let t = talk.state?.since ?? talk.summary?.since { Clock(since: t) }
            }
        } else { Text(shortPath(talk.folder)) }
    }

    // ---- the conversation -------------------------------------------------------------------------------

    private var conversation: some View {
        Thread(sends: talk.sends, hasOlder: talk.hasOlder, older: { await talk.older($0) }) {
            if talk.isNew, !talk.opening {
                VStack(spacing: 18) {
                    Mark(size: 7).foregroundStyle(.tertiary)
                    Text(ready ? "Opens in a terminal window on \(host.name)" : "\(host.name) is not connected right now").font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
                }
                .frame(maxWidth: .infinity).padding(.top, 130).padding(.horizontal, 30)
            }
            let passages = Passage.all(talk.entries)
            ForEach(passages) { p in
                if p.steps {
                    StepsLine(entries: p.entries, live: p.id == passages.last?.id && talk.state?.busy == true) { steps = Shown(id: p.id) }.transition(.opacity)
                } else if let e = p.entries.first { EntryView(entry: e, talk: talk) }
            }
            if let m = talk.mirror, m.entries.isEmpty, talk.echo == nil { Text("A new chat in \(shortPath(talk.folder))").font(.subheadline).foregroundStyle(.secondary).frame(maxWidth: .infinity).padding(.top, 150) }
            if let e = talk.echo { Bubble(text: e.text, images: e.images.compactMap { UIImage(data: $0.jpeg) }).transition(.opacity) }
            if talk.opening { Opening(name: host.name) }
            if let s = talk.state {
                ForEach(s.agents) { a in
                    HStack(spacing: 10) {
                        ProgressView().controlSize(.small)
                        Text(a.description).font(.subheadline).lineLimit(1)
                        Spacer()
                        if let sid = talk.sid { Button("Stop") { Task { await phone.attempt { try await host.session(sid, "stopAgent", ["id": .string(a.id)]) } } }.font(.subheadline.weight(.semibold)).buttonStyle(.plain) }
                    }
                }
                if !s.todos.isEmpty { Todos(todos: s.todos) }
                // Always there, so that nothing moves when it lights up.
                Going(what: talk.quietly ?? "Thinking").opacity(talk.quietly == nil ? 0 : 1).animation(.smooth(duration: 0.3), value: talk.quietly == nil).accessibilityHidden(talk.quietly == nil)
            }
            if !talk.here { ProgressView().frame(maxWidth: .infinity).padding(.top, 180) }
        } dock: { dock }
    }

    @ViewBuilder private var dock: some View {
        VStack(spacing: 0) {
            if let a = talk.ask, let s = talk.state {
                AskCard(ask: a, more: s.asks.count - 1) { _ = await talk.answer(a, $0) }.id(a.id)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            if talk.gone {
                VStack(spacing: 10) {
                    Text("This session was closed on the computer.").font(.subheadline).foregroundStyle(.secondary)
                    if talk.savedChat != nil { Button("Show the saved chat") { talk.showSavedChat() }.buttonStyle(MainButton()) }
                }
                .padding(16)
            } else if let a = talk.ask {
                if let w = a.inWords { Composer(draft: phone.draft("ask-\(a.id)"), placeholder: w.placeholder, photos: false, hosts: voices, guarded: true) { await talk.answer(a, w.value($0.text)) }.id(a.id) }
            } else {
                if talk.isNew, !talk.opening { chips }
                if let s = talk.state, !s.queued.isEmpty { Queued(messages: s.queued.map { ($0, []) }, note: "Queued: the agent reads it at its next step") { Task { await talk.sendNow() } } back: { Task { await talk.unqueue() } } }
                Composer(draft: phone.draft(talk.draftId), placeholder: placeholder, busy: talk.state?.busy == true, disabled: !ready || talk.opening || (talk.isNew ? talk.startFolder.isEmpty : !talk.here), hosts: voices, guarded: true, tuning: tuning, talkAtOnce: talk.talkAtOnce) { await talk.send($0) } stop: { Task { await talk.interrupt() } }
            }
        }
        .animation(.smooth(duration: 0.4), value: talk.ask?.id).animation(.smooth(duration: 0.3), value: talk.isNew).animation(.smooth(duration: 0.3), value: talk.state?.queued.count)
    }

    private var tuning: Tuning {
        if let s = talk.state {
            // "Group › Name": the name says enough here.
            return Tuning(model: s.model.components(separatedBy: " › ").last ?? s.model, effort: s.effort, efforts: Tuning.all(s.efforts),
                          setEffort: { e in if let sid = talk.sid { Task { if await phone.attempt({ try await host.session(sid, "effort", ["effort": .string(e)]) }) != nil { host.chose(effort: e) } } } }, pickModel: { sheet = .sessionModel })
        }
        return Tuning(model: talk.startModel?.name ?? "Model", effort: talk.startEffort, efforts: (host.models?.effort == nil ? [("", "Usual effort")] : []) + Tuning.all(Talk.efforts), setEffort: { talk.effort = $0 }, pickModel: { sheet = .model })
    }
    private var voices: [Host] { [host] + phone.hosts.filter { $0 !== host && $0.phase == .ready } }
    private var placeholder: String {
        switch talk.place {
        case .new: "What should it do?"
        case .chat: "Continue on \(host.name)"
        case .session: talk.state?.busy == true ? "Add to what it is doing" : "Message"
        }
    }

    private var chips: some View {
        HStack(spacing: 8) {
            chip("Folder", "folder", folderName(talk.startFolder, home: host.folders?.home), host.folders != nil) { sheet = .folder }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14).padding(.top, 8)
    }

    private func chip(_ label: String, _ icon: String, _ value: String, _ here: Bool, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 7) {
                Image(systemName: icon).foregroundStyle(.secondary)
                Text(value.isEmpty ? label : value).lineLimit(1)
            }
            .font(.subheadline.weight(.medium)).padding(.horizontal, 14).frame(minHeight: 40).contentShape(.capsule)
        }
        .buttonStyle(.plain).glassEffect(.regular.interactive(), in: .capsule).disabled(!here).accessibilityLabel(label).accessibilityValue(value)
    }

    private func old(_ s: SessionSummary) -> some View {
        Notice(icon: "terminal", title: "It runs an older version", text: "Restart the session to use it from here. Its chat and its window stay.") { RestartButton(talk: talk, busy: s.busy) }
    }
}

private struct RestartButton: View {
    let talk: Talk
    let busy: Bool
    @State var going = false
    var body: some View {
        Button(going ? "Restarting" : busy ? "It is working right now" : "Restart it") {
            going = true
            Task {
                await talk.restart()
                going = false
            }
        }
        .buttonStyle(MainButton()).frame(maxWidth: 260).disabled(going || busy || talk.host.phase != .ready)
    }
}

/// A window is being opened: what is going on, and after a while what may be in the way.
private struct Opening: View {
    let name: String
    @State var long = false
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            ProgressView().controlSize(.small)
            VStack(alignment: .leading, spacing: 3) {
                Text("Opening a window on \(name)").font(.subheadline)
                if long { Text("This takes longer than usual. \(name) may be asking for a permission.").font(.footnote).foregroundStyle(.secondary) }
            }
        }
        .task {
            try? await Task.sleep(for: .seconds(9))
            if !Task.isCancelled { withAnimation { long = true } }
        }
    }
}

private struct Todos: View {
    let todos: [Todo]
    @State var open = false
    var body: some View {
        let done = todos.count { $0.status == "completed" }
        let now = todos.first { $0.status == "in_progress" } ?? todos.first { $0.status == "pending" }
        VStack(alignment: .leading, spacing: 10) {
            Button { withAnimation(.snappy(duration: 0.25)) { open.toggle() } } label: {
                HStack(spacing: 10) {
                    Text("\(done) of \(todos.count)").fontWeight(.semibold).monospacedDigit()
                    Text(now?.content ?? "All done").foregroundStyle(.secondary).lineLimit(1)
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.down").font(.caption.weight(.semibold)).foregroundStyle(.secondary).rotationEffect(.degrees(open ? 180 : 0))
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            if open {
                ForEach(Array(todos.enumerated()), id: \.offset) { _, t in
                    HStack(alignment: .firstTextBaseline, spacing: 9) {
                        Image(systemName: t.status == "completed" ? "checkmark.circle.fill" : t.status == "in_progress" ? "circle.dotted.circle" : "circle").foregroundStyle(.secondary)
                        Text(t.content).foregroundStyle(t.status == "completed" ? .secondary : .primary)
                    }
                }
            }
        }
        .font(.subheadline).padding(14).background(Color.card, in: .rect(cornerRadius: 18))
    }
}

// ---- panels --------------------------------------------------------------------------------------------

struct CodeModelSheet: View {
    @Environment(\.dismiss) private var dismiss
    let models: [Model]
    let chosen: String?
    let pick: (String) -> Void
    var body: some View {
        NavigationStack {
            ModelList(models: models, chosen: chosen) {
                pick($0)
                dismiss()
            }
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } } }
        }
        .toasts()
        .presentationDetents([.medium, .large])
    }
}

/// Another model for an open session.
private struct SessionModelSheet: View {
    @Environment(Phone.self) private var phone
    @Environment(\.dismiss) private var dismiss
    let talk: Talk
    @State var models: [Model]?
    var body: some View {
        NavigationStack {
            ZStack {
                if let models {
                    ModelList(models: models, chosen: talk.state?.modelRef) { ref in
                        if let sid = talk.sid { Task { if await phone.attempt({ try await talk.host.session(sid, "model", ["ref": .string(ref)]) }) != nil { talk.host.chose(model: ref) } } }
                        dismiss()
                    }
                } else { ProgressView().navigationTitle("Model").navigationBarTitleDisplayMode(.inline) }
            }
            .animation(.smooth(duration: 0.25), value: models == nil)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } } }
        }
        .toasts()
        .presentationDetents([.medium, .large])
        .task { if let sid = talk.sid { models = await phone.attempt { try await talk.host.session(sid, "models") }?.array.compactMap(Model.init) ?? [] } }
    }
}

private struct ModelList: View {
    let models: [Model]
    let chosen: String?
    let pick: (String) -> Void
    @State var query = ""
    var body: some View {
        let shown = models.filter { query.isEmpty || $0.name.localizedCaseInsensitiveContains(query) || $0.id.localizedCaseInsensitiveContains(query) }
        let groups = shown.reduce(into: [String]()) { if $0.last != $1.group, !$0.contains($1.group) { $0.append($1.group) } }
        List {
            ForEach(groups, id: \.self) { g in
                SwiftUI.Section(g) { ForEach(shown.filter { $0.group == g }) { m in Button { pick(m.id) } label: { Chosen(title: m.name, on: m.id == chosen) } } }
            }
        }
        .searchable(text: $query, prompt: "Search models")
        .navigationTitle("Model").navigationBarTitleDisplayMode(.inline)
    }
}

private struct NewSheet: View {
    @Environment(\.dismiss) private var dismiss
    let talk: Talk
    var body: some View {
        @Bindable var talk = talk
        NavigationStack {
            Form {
                SwiftUI.Section("Title") { TextField("Chosen by the agent", text: $talk.name).submitLabel(.done) }
                SwiftUI.Section {
                    Button("Open without a message") {
                        dismiss()
                        Task { await talk.open() }
                    }
                    .disabled(talk.startFolder.isEmpty)
                }
            }
            .navigationTitle("New session").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", systemImage: "checkmark") { dismiss() } } }
        }
        .toasts()
        .presentationDetents([.medium])
    }
}

private struct FolderSheet: View {
    @Environment(Phone.self) private var phone
    @Environment(\.dismiss) private var dismiss
    let talk: Talk
    @State var at: Listing?
    @State var loading = false

    struct Listing { let path: String, parent: String?, folders: [String], drives: [String] }

    private func go(_ path: String) {
        loading = true
        Task {
            if let r = await phone.attempt({ try await talk.host.request("browse", ["path": .string(path)]) }) { at = .init(path: r["path"].string ?? path, parent: r["parent"].string, folders: r["folders"].strings, drives: r["drives"].strings) }
            loading = false
        }
    }
    private func use(_ p: String) {
        talk.cwd = p
        dismiss()
    }

    var body: some View {
        let home = talk.host.folders?.home
        NavigationStack {
            List {
                if let at {
                    SwiftUI.Section {
                        if let p = at.parent { Button("Up", systemImage: "arrow.up") { go(p) } } else { Button("Recent folders", systemImage: "clock") { self.at = nil } }
                        ForEach(at.drives, id: \.self) { d in Button(d, systemImage: "externaldrive") { go(d) } }
                        ForEach(at.folders, id: \.self) { f in Button { go(inside(at.path, f)) } label: { Label(f, systemImage: "folder").foregroundStyle(Color.ink) } }
                        if at.folders.isEmpty { Text("No folders in here").foregroundStyle(.secondary) }
                    } header: { Text(verbatim: nicePath(at.path, home: home)).textCase(nil) }
                } else {
                    Button("Browse all folders", systemImage: "magnifyingglass") { go(talk.startFolder.isEmpty ? home ?? "~" : talk.startFolder) }
                    SwiftUI.Section("Recent") {
                        let all = [talk.startFolder] + (talk.host.folders?.recent ?? []) + [home ?? ""]
                        ForEach(all.reduce(into: [String]()) { if !$1.isEmpty, !$0.contains($1) { $0.append($1) } }, id: \.self) { p in
                            Button { use(p) } label: { Chosen(title: folderName(p, home: home), sub: nicePath(p, home: home), on: p == talk.startFolder) }
                        }
                    }
                }
            }
            .disabled(loading)
            .navigationTitle(at == nil ? "Folder" : "Choose a folder").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } } }
            .safeAreaBar(edge: .bottom) { if let at { Button("Use \(folderName(at.path, home: home))") { use(at.path) }.buttonStyle(MainButton()).padding(.horizontal, 20).padding(.bottom, 8) } }
        }
        .toasts()
        .presentationDetents([.medium, .large])
    }
}

private struct SessionSheet: View {
    @Environment(Phone.self) private var phone
    @Environment(\.dismiss) private var dismiss
    let talk: Talk
    @State var title = ""

    private static let modes = [("auto", "Autonomous", "Never asks"), ("ask", "Ask", "Asks before changes and commands"), ("edits", "Edits", "Edits files freely, asks for commands"), ("plan", "Plan", "Reads and plans, changes nothing")]

    private func ask(_ m: String, _ p: JSON = [:]) { if let sid = talk.sid { Task { await phone.attempt { try await talk.host.session(sid, m, p) } } } }

    var body: some View {
        NavigationStack {
            Form {
                if let s = talk.state {
                    SwiftUI.Section("Title") {
                        TextField("Title", text: $title).submitLabel(.done).onSubmit(rename)
                    }
                    SwiftUI.Section {
                        LabeledContent("Folder") { Text(verbatim: nicePath(s.cwd, home: talk.host.folders?.home)).lineLimit(1).truncationMode(.head) }
                        LabeledContent("Context", value: "\(min(100, Int((s.used / s.limit * 100).rounded())))% of \(Int((s.limit / 1000).rounded()))K")
                    }
                    SwiftUI.Section("Permissions") {
                        ForEach(Self.modes, id: \.0) { m in Button { ask("mode", ["mode": .string(m.0)]) } label: { Chosen(title: m.1, sub: m.2, on: s.mode == m.0) } }
                    }
                    SwiftUI.Section {
                        Button("Compact the conversation") {
                            ask("compact")
                            dismiss()
                        }
                        .disabled(s.busy)
                        Sure(label: "Close it on \(talk.host.name)", question: "Close the window? The chat stays saved.", yes: "Close session") {
                            guard let sid = talk.sid else { return }
                            dismiss()
                            Task { if await phone.attempt({ try await talk.host.request("close", ["sid": .string(sid)]) }) != nil { phone.path = [] } }
                        }
                    }
                }
            }
            .navigationTitle("Session").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", systemImage: "checkmark") { dismiss() } } }
        }
        .toasts()
        .presentationDetents([.medium, .large])
        .onAppear { title = talk.title }
        .onDisappear(perform: rename)
    }

    private func rename() {
        let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
        if !t.isEmpty, let s = talk.state, t != s.title { ask("rename", ["title": .string(t)]) }
    }
}
