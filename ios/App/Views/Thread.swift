// A conversation on the screen: it stays at the end while new text comes, unless the reader has scrolled up.
import SwiftUI

struct Thread<Content: View, Dock: View>: View {
    /// Changes when the reader has written something, and wants to see it.
    let sends: Int
    var hasOlder = false
    /// Gets something to call right before the older entries are put in.
    var older: (_ before: () -> Void) async -> Void = { _ in }
    @ViewBuilder let content: Content
    @ViewBuilder let dock: Dock

    @State var far = false
    @State var adding = false
    @State var keeper = Keeper()

    private nonisolated struct Seen: Equatable { var far: Bool, top: Bool }

    var body: some View {
        ScrollView {
            // Not lazy: an entry whose height is only guessed moves everything under it when it is drawn.
            VStack(alignment: .leading, spacing: 18) { content }
                .background(keeper.view)
                .padding(.horizontal, 18).padding(.top, 12).padding(.bottom, 16)
                .frame(maxWidth: 760).frame(maxWidth: .infinity)
        }
        #if os(iOS)
        // A tap anywhere puts the keyboard away: under a short conversation too, and on something that does something else as well.
        .contentShape(.rect)
        .simultaneousGesture(TapGesture().onEnded { hideKeyboard() })
        #endif
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(.top, for: .alignment)
        .scrollDismissesKeyboard(.interactively)
        // The title stays readable, whatever goes by under it.
        .scrollEdgeEffectStyle(.hard, for: .top)
        .onScrollGeometryChange(for: Seen.self) { g in
            let left = g.contentSize.height + g.contentInsets.bottom - g.contentOffset.y - g.containerSize.height
            return Seen(far: left > 500, top: g.contentOffset.y + g.contentInsets.top < 1200)
        } action: { _, s in
            far = s.far
            if s.top, hasOlder, !adding { more() }
        }
        // The keyboard, a longer message, a question: the place for the conversation has changed.
        .onScrollGeometryChange(for: [CGFloat].self) { [$0.containerSize.height, $0.contentInsets.bottom, $0.contentInsets.top] } action: { _, _ in keeper.follow() }
        .onScrollPhaseChange { _, phase in keeper.finger(phase == .interacting, resting: phase == .idle) }
        .onChange(of: sends) { keeper.toEnd() }
        .overlay(alignment: .bottomTrailing) {
            ZStack {
                if far, !keeper.atEnd {
                    Button("To the end", systemImage: "arrow.down") { keeper.toEnd() }
                        .labelStyle(.iconOnly).font(.body.weight(.semibold)).buttonStyle(.glass).buttonBorderShape(.circle).controlSize(.large)
                        .transition(.scale(scale: 0.7).combined(with: .opacity))
                }
            }
            .animation(.smooth(duration: 0.3), value: far && !keeper.atEnd)
            .padding(.trailing, 14).padding(.bottom, 8)
        }
        #if os(macOS)
        .safeAreaBar(edge: .bottom, spacing: 0) { dock.frame(maxWidth: 760 + 24).frame(maxWidth: .infinity) }
        #else
        .safeAreaBar(edge: .bottom, spacing: 0) { dock }
        #endif
    }

    private func more() {
        adding = true
        Task {
            await older { keeper.hold() }
            // Not before what came in has been laid out.
            try? await Task.sleep(for: .milliseconds(150))
            adding = false
        }
    }
}

/// Moves a conversation as a hand would: it glides after the end while text is written, and what is being read further up
/// stays where it is when older entries come in above it, also under a moving finger.
@Observable final class Keeper {
    /// The reader is at the end, and wants to stay there.
    private(set) var atEnd = true
    @ObservationIgnored private weak var list: ScrollArea?
    @ObservationIgnored private var watcher: ScrollWatcher?
    @ObservationIgnored private var height: CGFloat?
    @ObservationIgnored private var link: CADisplayLink?
    @ObservationIgnored private var last: CFTimeInterval = 0
    /// Just opened: its end is where one is, not where one goes.
    @ObservationIgnored private var born = Date.now

    var view: some View { Finder { [weak self] in self?.found($0) } }

    func hold() { if !atEnd { height = list?.whole } }

    private func found(_ l: ScrollArea?) {
        guard l !== list else { return }
        list = l
        born = .now
        #if os(macOS)
        watcher = l.map { ScrollWatcher($0, grown: { [weak self] in if let l = self?.list { self?.grown(l) } }, scrolled: { [weak self] in self?.scrolled() }) }
        #else
        watcher = l?.observe(\.contentSize) { [weak self] l, _ in MainActor.assumeIsolated { self?.grown(l) } }
        #endif
    }

    private func grown(_ l: ScrollArea) {
        if let had = height, l.whole > had {
            height = nil
            l.top += l.whole - had
        } else { follow() }
    }

    #if os(macOS)
    /// A wheel has no finger that goes down and up.
    private func scrolled() {
        let now = gap < 40
        if now != atEnd { atEnd = now }
    }
    #endif

    func finger(_ down: Bool, resting: Bool) {
        // Only the reader goes up.
        if down { atEnd = false } else if gap < 40 { atEnd = true }
        if resting { follow() }
    }

    func toEnd() {
        atEnd = true
        follow()
    }

    /// How far below the screen the end is.
    private var gap: CGFloat {
        guard let l = list else { return 0 }
        return max(-l.above, l.whole + l.below - l.bounds.height) - l.top
    }

    func follow() {
        guard atEnd, link == nil, let l = list, abs(gap) > 0.5 else { return }
        if Date.now.timeIntervalSince(born) < 0.4 || l.still { return l.top += gap }
        let d = l.beats(Beat { [weak self] in self?.step($0) }, #selector(Beat.beat))
        d.preferredFrameRateRange = .init(minimum: 60, maximum: 120, preferred: 120)
        d.add(to: .main, forMode: .common)
        (link, last) = (d, CACurrentMediaTime())
    }

    private func step(_ d: CADisplayLink) {
        let now = CACurrentMediaTime()
        defer { last = now }
        guard atEnd, let l = list, !l.held, abs(gap) > 0.5 else {
            d.invalidate()
            link = nil
            return
        }
        // From far away only the last part of the way is worth seeing.
        if gap > l.bounds.height { l.top += gap - l.bounds.height * 0.6 }
        // The same way in the same time, however many pictures a second there are.
        l.top += gap * (1 - exp(-min(0.05, now - last) * 11))
        if abs(gap) < 1 { l.top += gap }
    }

    private final class Beat: NSObject {
        let on: (CADisplayLink) -> Void
        init(_ f: @escaping (CADisplayLink) -> Void) { on = f }
        @objc func beat(_ d: CADisplayLink) { on(d) }
    }

    #if os(macOS)
    private typealias Finder = ScrollFinder
    #else
    private struct Finder: UIViewRepresentable {
        let found: (UIScrollView?) -> Void
        func makeUIView(context: Context) -> Probe { Probe(found) }
        func updateUIView(_: Probe, context: Context) {}

        final class Probe: UIView {
            private let found: (UIScrollView?) -> Void
            init(_ f: @escaping (UIScrollView?) -> Void) {
                found = f
                super.init(frame: .zero)
                isUserInteractionEnabled = false
            }
            required init?(coder: NSCoder) { nil }
            override func didMoveToWindow() {
                var v = superview
                while let u = v, !(u is UIScrollView) { v = u.superview }
                found(window == nil ? nil : v as? UIScrollView)
            }
        }
    }
    #endif
}

#if os(iOS)
typealias ScrollArea = UIScrollView
typealias ScrollWatcher = NSKeyValueObservation

/// What `Keeper` has to know of a list that scrolls. The Mac has its own words for it.
extension UIScrollView {
    var whole: CGFloat { contentSize.height }
    var top: CGFloat { get { contentOffset.y } set { contentOffset.y = newValue } }
    var above: CGFloat { adjustedContentInset.top }
    var below: CGFloat { adjustedContentInset.bottom }
    /// Under a finger, or still running after it.
    var held: Bool { isTracking || isDecelerating }
    /// Nothing shall move by itself.
    var still: Bool { UIAccessibility.isReduceMotionEnabled }
    func beats(_ target: NSObject, _ s: Selector) -> CADisplayLink { CADisplayLink(target: target, selector: s) }
}
#endif

/// What the user wrote.
struct Bubble: View {
    let text: String
    var images: [UIImage] = []
    var dim = false
    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            if !images.isEmpty { Pictures(images: images, trailing: true) }
            if !text.isEmpty {
                Text(verbatim: text)
                    .lineSpacing(2)
                    .padding(.horizontal, 16).padding(.vertical, 11)
                    .background(Color.ink.opacity(0.09), in: .rect(cornerRadius: 22))
                    .opacity(dim ? 0.55 : 1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 44)
    }
}

/// Written while the model was still at work. What a tap does is written on the button, and under the messages what
/// happens without one. It stands above the message field and not in the conversation: there it would move with the text that
/// is being written, and a finger would miss it.
struct Queued: View {
    let messages: [(text: String, images: [UIImage])]
    let note: String
    let now: () -> Void
    let back: () -> Void

    var body: some View {
        VStack(alignment: .trailing, spacing: 8) {
            Button(action: now) {
                Label("Interrupt and send now", systemImage: "arrow.up")
                    .font(.footnote.weight(.semibold)).padding(.horizontal, 14).frame(minHeight: 38).contentShape(.capsule).hovers(.dim)
            }
            .buttonStyle(.plain).glassEffect(.regular.interactive(), in: .capsule)
            // Not more than fits above a keyboard.
            if messages.count > 2 { Text("\(messages.count - 2) more").font(.caption).foregroundStyle(.secondary).padding(.trailing, 6) }
            ForEach(Array(messages.enumerated().suffix(2)), id: \.offset) { _, m in
                HStack(spacing: 8) {
                    if let i = m.images.first { Image(uiImage: i).resizable().scaledToFill().frame(width: 28, height: 28).clipShape(.rect(cornerRadius: 7)) }
                    Text(verbatim: m.text.isEmpty ? m.images.count == 1 ? "A photo" : "\(m.images.count) photos" : m.text).lineLimit(2).foregroundStyle(.secondary)
                }
                .padding(.horizontal, 16).padding(.vertical, 10)
                .background(Color.card, in: .rect(cornerRadius: 21))
                .contextMenu {
                    Button("Interrupt and send now", systemImage: "arrow.up", action: now)
                    Button("Take it back", systemImage: "arrow.uturn.backward", action: back)
                }
            }
            Text(note).font(.caption).foregroundStyle(.secondary).padding(.trailing, 6)
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 60).padding(.trailing, 18).padding(.top, 8)
        .transition(.move(edge: .bottom).combined(with: .opacity))
    }
}

#if os(iOS)
/// A text to select parts of; a finger on a message offers it.
struct SelectText: View {
    let text: String
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            Selectable(text: text).ignoresSafeArea(edges: .bottom)
                .navigationTitle("Select text").navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", systemImage: "checkmark") { dismiss() } } }
        }
    }

    private struct Selectable: UIViewRepresentable {
        let text: String
        func makeUIView(context: Context) -> UITextView {
            let v = UITextView()
            v.isEditable = false
            v.font = .preferredFont(forTextStyle: .body)
            v.textContainerInset = .init(top: 12, left: 14, bottom: 40, right: 14)
            v.text = text
            return v
        }
        func updateUIView(_ v: UITextView, context: Context) {}
    }
}

private struct Copying: ViewModifier {
    let text: String
    /// Only for the Mac, where one can go back to it.
    let message: String?
    @State var selecting = false
    func body(content: Content) -> some View {
        content
            .contextMenu {
                Button("Copy", systemImage: "square.on.square") { copy(text) }
                Button("Select text", systemImage: "selection.pin.in.out") { selecting = true }
            }
            .sheet(isPresented: $selecting) { SelectText(text: text) }
    }
}

extension View {
    func copyable(_ text: String, message: String? = nil) -> some View { modifier(Copying(text: text, message: message)) }
}
#endif
