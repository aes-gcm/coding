// What the shared code (ios/App) calls by its name on the iPhone, for the Mac.
import AppKit
import CoreAudio
import AVFAudio
import SwiftUI

typealias UIImage = NSImage
typealias UIColor = NSColor
/// What the shared views call the state of the whole app.
typealias Phone = Center

extension Image { init(uiImage: NSImage) { self.init(nsImage: uiImage) } }

// ---- lists that scroll ----------------------------------------------------------------------------------------------

typealias ScrollArea = NSScrollView

extension NSScrollView {
    var whole: CGFloat { documentView?.frame.height ?? 0 }
    var top: CGFloat {
        get { contentView.bounds.origin.y }
        set {
            contentView.setBoundsOrigin(.init(x: contentView.bounds.origin.x, y: newValue))
            reflectScrolledClipView(contentView)
        }
    }
    var above: CGFloat { contentInsets.top }
    var below: CGFloat { contentInsets.bottom }
    /// A wheel has no finger; whoever scrolls up has left the end already.
    var held: Bool { false }
    /// Nothing shall move by itself, or nobody could see it: a covered window gets no beats.
    var still: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion || window?.occlusionState.contains(.visible) != true }
    func beats(_ target: NSObject, _ s: Selector) -> CADisplayLink { displayLink(target: target, selector: s) }
}

/// Tells when what is in a list has grown, and when the user has scrolled.
final class ScrollWatcher {
    private var tokens: [any NSObjectProtocol] = []

    init(_ s: NSScrollView, grown: @escaping @MainActor @Sendable () -> Void, scrolled: @escaping @MainActor @Sendable () -> Void) {
        let c = NotificationCenter.default
        s.documentView?.postsFrameChangedNotifications = true
        tokens = [
            c.addObserver(forName: NSView.frameDidChangeNotification, object: s.documentView, queue: nil) { _ in MainActor.assumeIsolated(grown) },
            c.addObserver(forName: NSScrollView.didLiveScrollNotification, object: s, queue: nil) { _ in MainActor.assumeIsolated(scrolled) },
        ]
    }
    isolated deinit { tokens.forEach(NotificationCenter.default.removeObserver) }
}

struct ScrollFinder: NSViewRepresentable {
    let found: (NSScrollView?) -> Void
    init(found: @escaping (NSScrollView?) -> Void) { self.found = found }
    func makeNSView(context _: Context) -> Probe { Probe(found) }
    func updateNSView(_: Probe, context _: Context) {}

    final class Probe: NSView {
        private let found: (NSScrollView?) -> Void
        init(_ f: @escaping (NSScrollView?) -> Void) {
            found = f
            super.init(frame: .zero)
        }
        required init?(coder: NSCoder) { nil }
        override func viewDidMoveToWindow() { found(window == nil ? nil : enclosingScrollView) }
        override func hitTest(_: NSPoint) -> NSView? { nil }
    }
}

// ---- the pointer ----------------------------------------------------------------------------------------------------

private struct Hovering: ViewModifier {
    let how: Hover
    @State private var over = false
    @Environment(\.isEnabled) private var enabled
    func body(content: Content) -> some View {
        let on = over && enabled
        Group {
            switch how {
            case .plate: content.background(Color.ink.opacity(on ? 0.08 : 0), in: .rect(cornerRadius: 8))
            case .dim: content.opacity(on ? 0.78 : 1)
            case .ink: content.brightness(on ? 0 : 0).foregroundStyle(on ? AnyShapeStyle(Color.ink) : AnyShapeStyle(.foreground))
            }
        }
        .onHover { over = $0 }
        .animation(.easeOut(duration: 0.12), value: on)
    }
}

extension View {
    /// Shows that something can be pressed as soon as the pointer is over it.
    func hovers(_ how: Hover = .plate) -> some View { modifier(Hovering(how: how)) }
}

// ---- a message, by a right click ------------------------------------------------------------------------------------

private struct Copying: ViewModifier {
    let text: String
    let message: String?
    @Environment(Desk.self) private var desk: Desk?
    func body(content: Content) -> some View {
        content.contextMenu {
            Button("Copy", systemImage: "square.on.square") { copy(text) }
            if let message, let desk {
                Button("Go Back to Before This Message…", systemImage: "arrow.uturn.backward") { desk.goingBack = .init(message: message) }
            }
        }
    }
}

extension View {
    func copyable(_ text: String, message: String? = nil) -> some View { modifier(Copying(text: text, message: message)) }
}

// ---- microphones ----------------------------------------------------------------------------------------------------

/// The microphones of this Mac by their names, as the settings of coding keep them (voice.device).
nonisolated enum Inputs {
    private static func get<T>(_ id: AudioObjectID, _ s: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal, _ empty: T) -> T? {
        var a = AudioObjectPropertyAddress(mSelector: s, mScope: scope, mElement: kAudioObjectPropertyElementMain), size = UInt32(MemoryLayout<T>.size), v = empty
        return withUnsafeMutablePointer(to: &v) { AudioObjectGetPropertyData(id, &a, 0, nil, &size, $0) } == noErr ? v : nil
    }

    static var all: [(id: AudioDeviceID, name: String)] {
        var a = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDevices, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain), size: UInt32 = 0
        let system = AudioObjectID(kAudioObjectSystemObject)
        guard AudioObjectGetPropertyDataSize(system, &a, 0, nil, &size) == noErr else { return [] }
        var ids = [AudioDeviceID](repeating: 0, count: Int(size) / MemoryLayout<AudioDeviceID>.size)
        guard AudioObjectGetPropertyData(system, &a, 0, nil, &size, &ids) == noErr else { return [] }
        return ids.compactMap { id in
            var b = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyStreams, mScope: kAudioObjectPropertyScopeInput, mElement: kAudioObjectPropertyElementMain), n: UInt32 = 0
            guard AudioObjectGetPropertyDataSize(id, &b, 0, nil, &n) == noErr, n > 0, let name = get(id, kAudioObjectPropertyName, kAudioObjectPropertyScopeGlobal, "" as CFString) else { return nil }
            return (id, name as String)
        }
    }

    /// Before the engine starts. An unknown name, or none: what the system uses.
    @MainActor static func use(_ name: String, for engine: AVAudioEngine) {
        guard !name.isEmpty, var id = all.first(where: { $0.name == name })?.id, let unit = engine.inputNode.audioUnit else { return }
        AudioUnitSetProperty(unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &id, UInt32(MemoryLayout<AudioDeviceID>.size))
    }
}
