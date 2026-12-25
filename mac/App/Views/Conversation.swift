// A conversation with an agent: a new one, a saved chat, or an open session, of a window or of a terminal. The counterpart on
// the iPhone is TalkScreen; what is in it comes from there (ios/App/Views).
import SwiftUI

extension Desk {
    /// Of the model that is chosen.
    var efforts: [String] {
        if let s = talk.state { return s.efforts }
        return talk.startModel?.efforts ?? []
    }
    var effort: String { talk.state?.effort ?? talk.startEffort }
}

struct Conversation: View {
    @Environment(Center.self) private var center
    @Bindable var desk: Desk
    let talk: Talk
    @State private var width = 760.0
    /// The session cannot be talked to. One that has only just begun cannot either, for a moment.
    @State private var silent = false

    private struct Key: Equatable { let ready: Bool, place: Talk.Place, control: Bool? }
    private var host: Host { center.host }
    private var ready: Bool { host.phase == .ready }

    var body: some View {
        ZStack { if silent, let s = talk.summary, !s.control { old(s) } else { thread } }
            .navigationTitle(talk.title)
            .toolbar(removing: .title)
            .toolbar { bar }
            .task(id: Key(ready: ready, place: talk.place, control: talk.summary?.control)) { await talk.load() }
            .task(id: talk.summary.map { "\($0.id) \($0.control)" }) {
                silent = false
                guard talk.summary?.control == false, (try? await Task.sleep(for: .seconds(4))) != nil else { return }
                silent = true
            }
            .task(id: "\(talk.folder) \(talk.startFolder) \(ready) \(host.about.isEmpty)") { await host.look(into: talk.isNew ? talk.startFolder : talk.folder) }
            .onDisappear { talk.leave() }
            .onExitCommand { desk.helper.escape() }
            .onAppear { desk.helper.focus() }
            // While the session changes nothing can be written, and the field lets go of the keyboard.
            .onChange(of: ready && !talk.opening && (talk.isNew || talk.here)) { _, can in if can, desk.window.map({ $0.firstResponder === $0 }) == true { desk.helper.focus() } }
            // A question brings a field of its own. Whoever is in the middle of a message does not answer it by accident.
            .onChange(of: talk.ask?.id) { _, id in if id == nil || center.draft(talk.draftId).text.isEmpty { desk.helper.focus() } }
    }

    // ---- the bar --------------------------------------------------------------------------------------------------------------

    @ToolbarContentBuilder private var bar: some ToolbarContent {
        ToolbarItem(placement: .principal) {
            VStack(spacing: 0) {
                Text(talk.title).font(.system(size: 13, weight: .semibold)).lineLimit(1)
                subtitle.font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1).contentTransition(.opacity).animation(.smooth(duration: 0.3), value: talk.state?.busy)
            }
            .frame(maxWidth: 420).accessibilityElement(children: .combine)
        }
        .sharedBackgroundVisibility(.hidden)
        ToolbarItem(placement: .primaryAction) { if !talk.isNew { more } }
        ToolbarItem(placement: .primaryAction) {
            if !talk.isNew { Button("Session", systemImage: "sidebar.right") { desk.panel = desk.panel == nil ? .session(nil) : nil }.help("Everything about this session (⌘I)") }
        }
    }

    @ViewBuilder private var subtitle: some View {
        if talk.isNew { Text(folderName(talk.startFolder, home: host.home)) } else if crashed != nil { Text("Ended unexpectedly") } else if talk.state?.asks.isEmpty == false { Text("Waiting for you").fontWeight(.semibold).foregroundStyle(Color.ink) } else if talk.state?.busy == true {
            HStack(spacing: 4) {
                Text("Working")
                if let t = talk.state?.since { Clock(since: t) }
            }
        } else { Text(talk.summary?.inWindow == false ? "\(shortPath(talk.folder)), in a terminal" : shortPath(talk.folder)) }
    }

    private var more: some View {
        Menu("More", systemImage: "ellipsis") {
            Button("Rename…", systemImage: "pencil") { desk.beginRenaming() }
            Button("Go Back to an Earlier Message…", systemImage: "arrow.uturn.backward") { desk.goingBack = .init() }.disabled(talk.state?.busy == true)
            Button("Go On in a Copy", systemImage: "square.on.square") { desk.fork() }
            Button("Compact the Conversation", systemImage: "arrow.down.right.and.arrow.up.left") { desk.compact() }.disabled(talk.state?.busy == true)
            Button("Export…", systemImage: "square.and.arrow.up") { desk.export() }
            Divider()
            Button("Changes in the Folder", systemImage: "plus.forwardslash.minus") { desk.panel = .changes }
            Button("Show in Finder", systemImage: "folder") { desk.showInFinder() }
            if talk.summary?.inWindow == false { Button("Bring It Here from the Terminal", systemImage: "macwindow") { desk.bringHere() }.disabled(talk.state?.busy == true) } else { Button("Go On in Terminal", systemImage: "terminal") { desk.goOnInTerminal() }.disabled(talk.state?.busy == true) }
            Divider()
            if let s = talk.summary { Button("Close the Session", systemImage: "xmark") { desk.closing = s } }
            if case .chat(let id) = talk.place, let c = host.chats?.first(where: { $0.id == id }) { Button("Delete Chat…", systemImage: "trash", role: .destructive) { desk.deleting = c } }
        }
        .menuIndicator(.hidden)
    }

    // ---- the conversation -------------------------------------------------------------------------------------------------------

    /// Why the session is gone, when nobody closed it.
    private var crashed: String? { talk.gone ? talk.sid.flatMap { host.ended[$0] } : nil }

    private var thread: some View {
        Thread(sends: talk.sends + desk.helper.toEnd, hasOlder: talk.hasOlder, older: { await talk.older($0) }) {
            if talk.isNew, !talk.opening {
                VStack(spacing: 18) {
                    Mark(size: 7).foregroundStyle(.tertiary)
                    Text(ready ? "What should it do in \(talk.startFolder == host.home ? "your home folder" : folderName(talk.startFolder, home: host.home))?" : "One moment").font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
                }
                .frame(maxWidth: .infinity).padding(.top, 150).padding(.horizontal, 30)
            }
            let passages = Passage.all(host.settings.thinking ? talk.entries : talk.entries.filter { $0.kind != .thinking || $0.item.live })
            ForEach(passages) { p in
                if p.steps {
                    StepsLine(entries: p.entries, live: p.id == passages.last?.id && (talk.state?.busy == true || talk.state?.shell == true)) { desk.panel = desk.panel == .steps(p.id) ? nil : .steps(p.id) }.transition(.opacity)
                } else if let e = p.entries.first { EntryView(entry: e, talk: talk) }
            }
            if let m = talk.mirror, m.entries.isEmpty, talk.echo == nil { Text("A new chat in \(shortPath(talk.folder))").font(.subheadline).foregroundStyle(.secondary).frame(maxWidth: .infinity).padding(.top, 150) }
            if let e = talk.echo { Bubble(text: e.text, images: e.images.compactMap { NSImage(data: $0.jpeg) }).transition(.opacity) }
            if talk.opening { Going(what: "Starting") }
            if let s = talk.state {
                ForEach(s.agents) { a in
                    HStack(spacing: 10) {
                        ProgressView().controlSize(.small)
                        Button(a.description) { desk.panel = .agent(a.id) }.buttonStyle(.plain).lineLimit(1).hovers(.ink).help("See what it does")
                        Spacer()
                        if let sid = talk.sid { Button("Stop") { Task { await center.attempt { try await host.session(sid, "stopAgent", ["id": .string(a.id)]) } } }.fontWeight(.semibold).buttonStyle(.plain).hovers(.dim) }
                    }
                    .font(.subheadline)
                }
                if !s.todos.isEmpty { Todos(todos: s.todos) }
                // Always there, so that nothing moves when it lights up.
                Going(what: talk.quietly ?? "Thinking").opacity(talk.quietly == nil ? 0 : 1).animation(.smooth(duration: 0.3), value: talk.quietly == nil).accessibilityHidden(talk.quietly == nil)
            }
            if !talk.here, crashed == nil { ProgressView().controlSize(.small).frame(maxWidth: .infinity).padding(.top, 180) }
        } dock: { dock }
            .textSelection(.enabled)
            // What has no size of its own grows with the rest.
            .font(.body)
    }

    @ViewBuilder private var dock: some View {
        VStack(spacing: 0) {
            if let a = talk.ask, let s = talk.state {
                AskCard(ask: a, more: s.asks.count - 1) { _ = await talk.answer(a, $0) }.id(a.id).transition(.move(edge: .bottom).combined(with: .opacity))
            }
            if let why = crashed {
                VStack(alignment: .leading, spacing: 12) {
                    Text("This session ended unexpectedly").font(.headline)
                    Text(why).font(.system(.footnote, design: .monospaced)).foregroundStyle(.secondary).textSelection(.enabled).lineLimit(6)
                    Button("Go on with the chat") { desk.settle() }.buttonStyle(MainButton())
                }
                .padding(16).frame(maxWidth: .infinity, alignment: .leading).glassEffect(.regular, in: .rect(cornerRadius: 28)).padding(12)
            } else if let a = talk.ask {
                if let w = a.inWords { Composer(draft: center.draft("ask-\(a.id)"), placeholder: w.placeholder, photos: false, hosts: [host], helper: desk.helper) { await talk.answer(a, w.value($0.text)) } stop: { Task { await talk.interrupt() } }.id(a.id) }
            } else {
                if talk.isNew, !talk.opening { folder }
                if let s = talk.state, !s.queued.isEmpty { Queued(messages: s.queued.map { ($0, []) }, note: "Queued: the agent reads it at its next step") { Task { await talk.sendNow() } } back: { Task { await talk.unqueue() } } }
                Composer(draft: center.draft(talk.draftId), placeholder: placeholder, busy: talk.state?.busy == true || talk.state?.shell == true, disabled: !ready || talk.opening || (talk.isNew ? talk.startFolder.isEmpty : !talk.here), hosts: [host], tuning: tuning, helper: desk.helper, chips: AnyView(ModeChip(desk: desk, small: width < 480)), gauge: AnyView(Gauge(desk: desk, small: width < 560))) { await talk.send($0) } stop: { Task { await talk.interrupt() } }
                    .popover(isPresented: $desk.choosingModel, attachmentAnchor: .point(.init(x: 0.2, y: 0.1)), arrowEdge: .top) { ModelPicker(desk: desk) }
            }
        }
        .onGeometryChange(for: Double.self) { $0.size.width } action: { width = $0 }
        .animation(.smooth(duration: 0.4), value: talk.ask?.id).animation(.smooth(duration: 0.3), value: talk.isNew).animation(.smooth(duration: 0.3), value: talk.state?.queued.count)
    }

    private var tuning: Tuning {
        let m = talk.state.map { s in s.model.components(separatedBy: " › ").last ?? s.model } ?? talk.startModel?.name ?? "Model"
        return Tuning(model: m, effort: desk.effort, efforts: Tuning.all(desk.efforts), setEffort: { desk.set(effort: $0) }, pickModel: { desk.choosingModel = true }, brief: width < 400)
    }
    private var placeholder: String { talk.isNew ? "What should it do?" : talk.state?.busy == true ? "Add to what it is doing" : "Message" }

    private var folder: some View {
        HStack(spacing: 8) {
            Menu {
                Button("Choose a Folder…") { desk.chooseFolder() }
                if let r = host.folders?.recent, !r.isEmpty { SwiftUI.Section("Recent") { ForEach(r.prefix(12), id: \.self) { f in Toggle(nicePath(f, home: host.home), isOn: Binding { f == talk.startFolder } set: { _ in desk.new(in: f) }) } } }
            } label: {
                HStack(spacing: 7) {
                    Image(systemName: "folder").foregroundStyle(.secondary)
                    Text(folderName(talk.startFolder, home: host.home)).lineLimit(1)
                    Image(systemName: "chevron.down").font(.system(size: 9, weight: .semibold)).foregroundStyle(.secondary)
                }
                .font(.subheadline.weight(.medium)).padding(.horizontal, 13).frame(minHeight: 32).contentShape(.capsule).hovers(.dim)
            }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).glassEffect(.regular.interactive(), in: .capsule)
            .help(nicePath(talk.startFolder, home: host.home)).accessibilityLabel("Folder").accessibilityValue(nicePath(talk.startFolder, home: host.home))
            Text(nicePath(talk.startFolder, home: host.home)).font(.caption).foregroundStyle(.tertiary).lineLimit(1).truncationMode(.head)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14).padding(.top, 8)
    }

    private func old(_ s: SessionSummary) -> some View {
        Notice(icon: "terminal", title: "It runs an older version", text: "Restart the session to use it from here. Its chat and its window stay.") {
            Button(s.busy ? "It is working right now" : "Restart it") { desk.restart() }.buttonStyle(MainButton()).frame(maxWidth: 260).disabled(s.busy)
        }
    }
}

/// How much the agent may do by itself.
private struct ModeChip: View {
    let desk: Desk, small: Bool
    var body: some View {
        Menu {
            ForEach(Mode.all, id: \.self) { m in
                Toggle(isOn: Binding { desk.mode == m } set: { _ in desk.set(mode: m) }) {
                    Text(Mode.name(m))
                    Text(Mode.about(m))
                }
            }
            Divider()
            let usual = Phone.shared.host.settings.mode
            Button(desk.mode == usual ? "New sessions start like this" : "Start new sessions like this") { Phone.shared.host.set("mode", .string(desk.mode)) }.disabled(desk.mode == usual)
        } label: { HStack(spacing: 5) { Image(systemName: Mode.icon(desk.mode)).font(.caption2.weight(.semibold)).foregroundStyle(.secondary); if !small { Text(Mode.name(desk.mode)).fontWeight(.medium) } }.font(.footnote).chipShape() }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
            .help("What it may do without asking (⇧Tab)").accessibilityLabel("Permissions").accessibilityValue(Mode.name(desk.mode))
    }
}

/// How full the context is, and what it has cost.
private struct Gauge: View {
    let desk: Desk, small: Bool
    var body: some View {
        if let s = desk.talk.state, s.used > 0 {
            let part = min(1, s.used / s.limit)
            Button { desk.panel = .session(.context) } label: {
                HStack(spacing: 6) {
                    if let c = s.cost, c > 0, !small { Text(money(c)).fixedSize() }
                    Circle().stroke(Color.ink.opacity(0.14), lineWidth: 2.5).overlay { Circle().trim(from: 0, to: part).stroke(Color.ink.opacity(part > 0.8 ? 1 : 0.55), style: .init(lineWidth: 2.5, lineCap: .round)).rotationEffect(.degrees(-90)) }.frame(width: 13, height: 13)
                }
                .font(.caption).monospacedDigit().foregroundStyle(.secondary).padding(.horizontal, 6).frame(height: 28).contentShape(.rect).hovers()
            }
            .buttonStyle(.plain).help("The context is \(Int((part * 100).rounded())) % full").accessibilityLabel("Context").accessibilityValue("\(Int((part * 100).rounded())) percent full")
        }
    }
}

func money(_ c: Double) -> String { c < 0.01 ? "<$0.01" : c < 1 ? String(format: "$%.2f", c) : String(format: "$%.2f", c) }
func tokens(_ n: Double) -> String { n >= 1_000_000 ? String(format: "%.1fM", n / 1_000_000) : n >= 1000 ? "\(Int((n / 1000).rounded()))K" : "\(Int(n))" }

struct Todos: View {
    let todos: [Todo]
    @State private var open = false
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

// ---- the model ------------------------------------------------------------------------------------------------------------------

/// Every model of every group, to look through and to choose with the arrow keys.
struct ModelPicker: View {
    @Environment(Center.self) private var center
    let desk: Desk
    @State private var query = ""
    @State private var index = 0
    @FocusState private var writing: Bool

    private var all: [Model] { center.host.settings.models.filter { m in query.isEmpty || [m.name, m.id, m.api, m.provider].contains { $0.localizedCaseInsensitiveContains(query) } } }
    private var now: String? { desk.talk.state?.modelRef ?? desk.talk.startModel?.id }

    var body: some View {
        let shown = all
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("Search models", text: $query).textFieldStyle(.plain).focused($writing).onSubmit { if shown.indices.contains(index) { pick(shown[index]) } }
            }
            .padding(.horizontal, 14).frame(height: 42)
            Divider()
            ScrollViewReader { reader in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 1) {
                        ForEach(Array(shown.enumerated()), id: \.element.id) { i, m in
                            if i == 0 || shown[i - 1].group != m.group { Text(m.group).font(.caption.weight(.semibold)).foregroundStyle(.secondary).padding(.horizontal, 10).padding(.top, i == 0 ? 4 : 12).padding(.bottom, 3) }
                            Button { pick(m) } label: { line(m, on: i == index) }.buttonStyle(.plain).id(i).onHover { if $0 { index = i } }
                        }
                        if shown.isEmpty { Text("Nothing found").foregroundStyle(.secondary).padding(12) }
                    }
                    .padding(8)
                }
                .onChange(of: index) { _, i in reader.scrollTo(i) }
            }
            .frame(height: 320)
            Divider()
            HStack { Button("Providers and models…") { desk.choosingModel = false; center.settings(.models) }.buttonStyle(.plain).foregroundStyle(.secondary).hovers(.ink); Spacer() }.font(.subheadline).padding(.horizontal, 14).frame(height: 38)
        }
        .font(.callout).frame(width: 400).tint(.ink)
        .onAppear { index = shown.firstIndex { $0.id == now } ?? 0; writing = true }
        .onChange(of: query) { index = 0 }
        .onKeyPress(.downArrow) { index = min(index + 1, max(0, shown.count - 1)); return .handled }
        .onKeyPress(.upArrow) { index = max(index - 1, 0); return .handled }
    }

    private func pick(_ m: Model) {
        desk.set(model: m.id)
        desk.choosingModel = false
        desk.helper.focus()
    }

    private func line(_ m: Model, on: Bool) -> some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 1) {
                Text(m.name).fontWeight(.medium).lineLimit(1)
                Text([m.api == m.name ? "" : m.api, m.context > 0 ? "\(tokens(m.context)) context" : "", m.vision ? "" : "text only", m.noKey ? "no key" : ""].filter { !$0.isEmpty }.joined(separator: ", ")).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer(minLength: 6)
            if let p = m.price { Text(p).font(.caption).foregroundStyle(.secondary).monospacedDigit().help("Dollars for a million tokens, in and out") }
            Image(systemName: "checkmark").fontWeight(.semibold).opacity(m.id == now ? 1 : 0)
        }
        .padding(.horizontal, 10).padding(.vertical, 6).background(Color.ink.opacity(on ? 0.1 : 0), in: .rect(cornerRadius: 10)).contentShape(.rect)
        .accessibilityElement(children: .combine).accessibilityAddTraits(m.id == now ? .isSelected : [])
    }
}
