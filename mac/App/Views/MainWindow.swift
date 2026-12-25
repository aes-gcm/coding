// One window: what there is at the left, the conversation, and a panel at the right when something is looked into.
import AppKit
import SwiftUI
import UniformTypeIdentifiers

struct MainWindow: View {
    @Environment(Center.self) private var center
    @Environment(\.openWindow) private var openWindow
    let seat: Seat
    @State private var desk: Desk?

    var body: some View {
        ZStack { if let desk { DeskView(desk: desk).environment(desk) } else { Color.paper } }
            .frame(minWidth: 620, minHeight: 420)
            .tint(.ink)
            .onAppear {
                center.openWindow = openWindow
                guard desk == nil else { return }
                let d = Desk(seat)
                if seat.folder == nil, seat.sid == nil, seat.chat == nil, !center.wanted.isEmpty { d.talk.cwd = center.wanted.removeFirst() }
                desk = d
                center.add(d)
            }
            .onDisappear { if let desk { center.remove(desk); desk.talk.leave(); if center.active === desk { center.active = nil } } }
    }
}

private struct DeskView: View {
    @Environment(Center.self) private var center
    @Bindable var desk: Desk
    @State private var over = false
    @State private var columns = NavigationSplitViewVisibility.all
    @State private var width = 0.0
    /// The sidebar went away for the panel.
    @State private var gave = false

    var body: some View {
        NavigationSplitView(columnVisibility: $columns) {
            Sidebar(desk: desk).navigationSplitViewColumnWidth(min: 220, ideal: 270, max: 420)
        } detail: {
            detail.inspector(isPresented: Binding { desk.panel != nil } set: { if !$0 { desk.panel = nil } }) {
                PanelView(desk: desk).inspectorColumnWidth(min: 300, ideal: 380, max: 720)
            }
        }
        .onGeometryChange(for: Double.self) { $0.size.width } action: { width = $0 }
        // Three columns need room: the panel takes that of the sidebar, and gives it back.
        .onChange(of: desk.panel != nil && width > 0 && width < 940) { _, tight in
            if tight, columns != .detailOnly { (columns, gave) = (.detailOnly, true) } else if !tight, gave { (columns, gave) = (.all, false) }
        }
        .overlay { if let i = desk.picture { Viewer(image: i) { desk.picture = nil }.transition(.opacity) } }
        .overlay(alignment: .top) { if desk === center.front { ToastView() } }
        .animation(.smooth(duration: 0.22), value: desk.picture)
        .background(WindowFinder { w in
            desk.window = w
            w.isRestorable = false
            w.tabbingMode = .automatic
            w.setFrameAutosaveName("main")
            if w.isMainWindow { center.active = desk }
            Tabs.came(w)
        })
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.didBecomeKeyNotification)) { n in
            guard (n.object as? NSWindow) === desk.window else { return }
            desk.use()
            if let sid = desk.talk.sid { Notices.shared.seen(sid) }
        }
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.didBecomeMainNotification)) { if ($0.object as? NSWindow) === desk.window { center.active = desk } }
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.didResignMainNotification)) { if ($0.object as? NSWindow) === desk.window, center.active === desk { center.active = nil } }
        .onDrop(of: [.fileURL, .image], isTargeted: $over) { drop($0) }
        .sheet(item: $desk.goingBack) { GoBack(desk: desk, start: $0.message) }
        .alert("Name of the chat", isPresented: Binding { desk.renaming != nil } set: { if !$0 { desk.renaming = nil } }) {
            TextField("Name", text: Binding { desk.renaming?.title ?? "" } set: { desk.renaming?.title = $0 })
            Button("Rename") { if let r = desk.renaming { desk.rename(r.title, chat: r.id) } }
            Button("Cancel", role: .cancel) {}
        } message: { Text("Without a name the agent chooses one.") }
        .confirmationDialog("Delete \"\(desk.deleting?.title ?? "")\" for good?", isPresented: Binding { desk.deleting != nil } set: { if !$0 { desk.deleting = nil } }, titleVisibility: .visible) {
            Button("Delete Chat", role: .destructive) { if let c = desk.deleting { desk.delete(c) } }
        } message: { Text("It is deleted for the terminal too. Files that the agent changed stay as they are.") }
        .confirmationDialog(desk.closing?.busy == true ? "Stop the agent and close the session?" : "Close the session?", isPresented: Binding { desk.closing != nil } set: { if !$0 { desk.closing = nil } }, titleVisibility: .visible) {
            Button("Close Session", role: desk.closing?.busy == true ? .destructive : nil) { if let s = desk.closing { desk.close(s) } }
        } message: { Text(desk.closing?.inWindow == false ? "Its terminal window closes. The chat stays saved." : "The chat stays saved. Commands that it runs in the background end.") }
    }

    @ViewBuilder private var detail: some View {
        let host = center.host
        ZStack {
            if host.phase == .failed {
                Notice(icon: "exclamationmark.triangle", title: "coding does not start", text: host.error) { Button("Try again") { host.again() }.buttonStyle(MainButton()).frame(maxWidth: 200) }
            } else if host.fresh { FirstRun(desk: desk) } else { Conversation(desk: desk, talk: desk.talk).id(ObjectIdentifier(desk.talk)) }
            if over {
                RoundedRectangle(cornerRadius: 18).fill(Color.paper.opacity(0.86)).overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(Color.ink.opacity(0.5), style: .init(lineWidth: 2, dash: [7, 5])) }
                    .overlay { Text(desk.talk.isNew ? "Drop a folder to work in it, or files to add them" : "Drop files and pictures to add them to the message").font(.headline).multilineTextAlignment(.center).padding(30) }
                    .padding(14).allowsHitTesting(false).transition(.opacity)
            }
        }
        .animation(.easeOut(duration: 0.15), value: over)
        // The least width of its own would be counted together with that of the sidebar, which lies over it: nothing fits then.
        .frame(minWidth: 0, maxWidth: .infinity).background(Color.paper)
    }

    private func drop(_ all: [NSItemProvider]) -> Bool {
        Task {
            var urls: [URL] = []
            for p in all {
                if p.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) { if let u = await file(p) { urls.append(u) } } else if let d = await data(p) { desk.helper.attach(picture: d) }
            }
            if !urls.isEmpty { desk.take(urls) }
        }
        return true
    }
    private func file(_ p: NSItemProvider) async -> URL? {
        await withCheckedContinuation { c in _ = p.loadObject(ofClass: URL.self) { @Sendable u, _ in c.resume(returning: u.map { URL(filePath: $0.path(percentEncoded: false)) }) } }
    }
    private func data(_ p: NSItemProvider) async -> Data? {
        await withCheckedContinuation { c in p.loadDataRepresentation(forTypeIdentifier: UTType.image.identifier) { @Sendable d, _ in c.resume(returning: d) } }
    }
}

/// The window something is in, once it is in one.
struct WindowFinder: NSViewRepresentable {
    let found: (NSWindow) -> Void
    init(_ f: @escaping (NSWindow) -> Void) { found = f }
    func makeNSView(context _: Context) -> Probe { Probe(found) }
    func updateNSView(_: Probe, context _: Context) {}
    final class Probe: NSView {
        let found: (NSWindow) -> Void
        init(_ f: @escaping (NSWindow) -> Void) { found = f; super.init(frame: .zero) }
        required init?(coder: NSCoder) { nil }
        override func viewDidMoveToWindow() { if let window { found(window) } }
        override func hitTest(_: NSPoint) -> NSView? { nil }
    }
}

/// One picture over the whole window: two fingers bring it nearer, Esc or a click beside it closes it.
private struct Viewer: View {
    let image: NSImage
    let close: () -> Void
    @State private var scale = 1.0
    @GestureState private var pinch = 1.0

    var body: some View {
        ZStack {
            Color.black.opacity(0.92).ignoresSafeArea().onTapGesture(perform: close)
            ScrollView([.horizontal, .vertical]) {
                Image(nsImage: image).resizable().scaledToFit().containerRelativeFrame([.horizontal, .vertical]) { l, _ in max(100, (l - 40) * scale * pinch) }
                    .onTapGesture(count: 2) { withAnimation(.smooth) { scale = scale > 1 ? 1 : 2.5 } }
                    .gesture(MagnifyGesture().updating($pinch) { v, s, _ in s = v.magnification }.onEnded { scale = min(8, max(1, scale * $0.magnification)) })
            }
            .scrollIndicators(.hidden).defaultScrollAnchor(.center)
            .padding(.top, 44)
        }
        .overlay(alignment: .topTrailing) {
            HStack(spacing: 8) {
                Button("Copy", systemImage: "square.on.square") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.writeObjects([image])
                    Phone.shared.say("Copied")
                }
                Button("Save…", systemImage: "square.and.arrow.down", action: save)
                Button("Close", systemImage: "xmark", action: close).keyboardShortcut(.cancelAction)
            }
            .labelStyle(.iconOnly).buttonStyle(.glass).controlSize(.large).padding(12)
        }
        .environment(\.colorScheme, .dark)
    }

    private func save() {
        let p = NSSavePanel()
        p.nameFieldStringValue = "picture.png"
        p.allowedContentTypes = [.png]
        guard p.runModal() == .OK, let u = p.url, let t = image.tiffRepresentation, let d = NSBitmapImageRep(data: t)?.representation(using: .png, properties: [:]) else { return }
        Task { await Phone.shared.attempt { try d.write(to: u, options: .atomic) } }
    }
}
