// coding for iPhone: a chat with a model of one's own choice, and the coding sessions of one's computers.
import SwiftUI

@main struct CodingApp: App {
    @State var phone = Phone.shared
    @Environment(\.scenePhase) private var scene

    init() { Cover.install() }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(phone)
                .tint(.ink)
                .task { await phone.start() }
                .onOpenURL { if $0.isFileURL { phone.want(.files([$0])) } }
                .onChange(of: scene) { old, now in
                    if now == .active, old != .active { phone.came() }
                    if now == .background { phone.went() }
                }
        }
    }
}

struct RootView: View {
    @Environment(Phone.self) private var phone

    var body: some View {
        @Bindable var phone = phone
        NavigationStack(path: $phone.path) {
            HomeScreen()
                .navigationDestination(for: Route.self) { r in
                    switch r {
                    case .chat(let c): ChatScreen(chat: c)
                    case .talk(let t): TalkScreen(talk: t)
                    case .settings: SettingsScreen()
                    case .providers: ProvidersScreen()
                    case .voice: VoiceScreen()
                    case .local: LocalScreen()
                    case .tools: ToolsScreen()
                    case .keep: KeepScreen()
                    case .computer(let id): if let h = phone.host(id) { ComputerScreen(host: h) }
                    case .link: LinkScreen()
                    }
                }
        }
        .toasts()
        // Asked for from outside: as soon as there is something to do it with.
        .onChange(of: phone.canStart, initial: true) { if phone.canStart { phone.takeWanted() } }
    }
}

extension Phone {
    var canStart: Bool {
        switch wanted {
        case nil: false
        case .session: loaded && here?.phase == .ready
        case .files: loaded && (half == .chat || !path.isEmpty || here?.phase == .ready)
        case .chat: loaded
        }
    }
}

/// iOS keeps a picture of the screen for the list of open apps. It gets the mark instead of what was being read.
private enum Cover {
    private static var view: UIView?

    static func install() {
        let c = NotificationCenter.default
        c.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { _ in MainActor.assumeIsolated { put() } }
        c.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: nil) { _ in MainActor.assumeIsolated { take() } }
    }

    private static func put() {
        guard view == nil, let w = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first else { return }
        let v = UIView(frame: w.bounds)
        v.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        v.backgroundColor = UIColor(Color.paper)
        // As a picture: a view would be drawn too late for iOS.
        let r = ImageRenderer(content: Mark(size: 9).foregroundStyle(.black))
        r.scale = 3
        let mark = UIImageView(image: r.uiImage?.withRenderingMode(.alwaysTemplate))
        mark.tintColor = UIColor(Color.ink)
        mark.center = v.center
        v.addSubview(mark)
        // Above sheets too: they are views of the same window.
        w.addSubview(v)
        view = v
    }

    private static func take() {
        guard let v = view else { return }
        view = nil
        UIView.animate(withDuration: 0.18, animations: { v.alpha = 0 }, completion: { _ in v.removeFromSuperview() })
    }
}
