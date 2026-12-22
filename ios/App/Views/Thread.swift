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

    @State var atEnd = true
    @State var far = false
    @State var adding = false
    @State var keeper = Keeper()
    @State var position = ScrollPosition(edge: .bottom)

    private nonisolated struct Seen: Equatable { var end: Bool, far: Bool, top: Bool }

    var body: some View {
        ScrollView {
            // Not lazy: an entry whose height is only guessed moves everything under it when it is drawn.
            VStack(alignment: .leading, spacing: 18) { content }
                .background(keeper.view)
                .padding(.horizontal, 18).padding(.top, 12).padding(.bottom, 16)
                .frame(maxWidth: 760).frame(maxWidth: .infinity)
        }
        .scrollPosition($position)
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        // What grows below the reader does not move them.
        .defaultScrollAnchor(atEnd ? .bottom : .top, for: .sizeChanges)
        .defaultScrollAnchor(.top, for: .alignment)
        .scrollDismissesKeyboard(.interactively)
        // The title stays readable, whatever goes by under it.
        .scrollEdgeEffectStyle(.hard, for: .top)
        .onScrollGeometryChange(for: Seen.self) { g in
            let left = g.contentSize.height + g.contentInsets.bottom - g.contentOffset.y - g.containerSize.height
            return Seen(end: left < 40, far: left > 500, top: g.contentOffset.y + g.contentInsets.top < 1200)
        } action: { _, s in
            if s.end { atEnd = true }
            far = s.far
            if s.top, hasOlder, !adding { more() }
        }
        .onScrollPhaseChange { _, phase, c in
            // Only the reader goes up.
            guard phase == .interacting || phase == .decelerating || phase == .idle else { return }
            let g = c.geometry
            let left = g.contentSize.height + g.contentInsets.bottom - g.contentOffset.y - g.containerSize.height
            if phase == .interacting { atEnd = false } else if left < 40 { atEnd = true }
        }
        .onChange(of: sends) { toEnd() }
        .overlay(alignment: .bottomTrailing) {
            ZStack {
                if far, !atEnd {
                    Button("To the end", systemImage: "arrow.down") { toEnd() }
                        .labelStyle(.iconOnly).font(.body.weight(.semibold)).buttonStyle(.glass).buttonBorderShape(.circle).controlSize(.large)
                        .transition(.scale(scale: 0.7).combined(with: .opacity))
                }
            }
            .animation(.snappy(duration: 0.25), value: far && !atEnd)
            .padding(.trailing, 14).padding(.bottom, 8)
        }
        .safeAreaBar(edge: .bottom, spacing: 0) { dock }
    }

    private func toEnd() {
        atEnd = true
        withAnimation(.snappy(duration: 0.35)) { position.scrollTo(edge: .bottom) }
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

/// Older entries come in above what is being read, and that stays where it is, also under a moving finger: the list is
/// moved on by exactly as much as it has grown, before it is drawn. SwiftUI's own anchors do not do this while it moves.
final class Keeper {
    private weak var list: UIScrollView?
    private var watcher: NSKeyValueObservation?
    private var height: CGFloat?

    var view: some View { Finder { [weak self] in self?.found($0) } }

    func hold() { height = list?.contentSize.height }

    private func found(_ l: UIScrollView?) {
        guard l !== list else { return }
        list = l
        watcher = l?.observe(\.contentSize) { [weak self] l, _ in MainActor.assumeIsolated { self?.grown(l) } }
    }

    private func grown(_ l: UIScrollView) {
        guard let had = height, l.contentSize.height > had else { return }
        height = nil
        l.contentOffset.y += l.contentSize.height - had
    }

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
                found(v as? UIScrollView)
            }
        }
    }
}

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
/// happens without one.
struct Queued: View {
    let messages: [(text: String, images: [UIImage])]
    let note: String
    let now: () -> Void
    let back: () -> Void
    var body: some View {
        VStack(alignment: .trailing, spacing: 8) {
            Button(action: now) {
                Label("Interrupt and send now", systemImage: "arrow.up")
                    .font(.footnote.weight(.semibold)).padding(.horizontal, 13).frame(minHeight: 34)
                    .overlay { Capsule().strokeBorder(Color.ink.opacity(0.25)) }.contentShape(.capsule)
            }
            .buttonStyle(.plain)
            ForEach(Array(messages.enumerated()), id: \.offset) { _, m in
                Bubble(text: m.text, images: m.images, dim: true)
                    .contextMenu {
                        Button("Interrupt and send now", systemImage: "arrow.up", action: now)
                        Button("Take it back", systemImage: "arrow.uturn.backward", action: back)
                    }
            }
            Text(note).font(.caption).foregroundStyle(.secondary).padding(.trailing, 6)
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
}

/// Three dots: something is going on, and nothing shows it yet.
struct Pulse: View {
    var body: some View {
        Image(systemName: "ellipsis").font(.title2.weight(.bold)).symbolEffect(.variableColor.iterative.dimInactiveLayers, options: .repeating).foregroundStyle(.secondary).frame(height: 22).accessibilityLabel("Working")
    }
}

/// How a model came to its answer: one line, the rest when it is tapped.
struct ThinkingView: View {
    let text: String
    let since: Date?
    var seconds: Double?
    var whole: (() async -> String?)?
    @State var open = false
    @State var full: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                if !open, since == nil, full == nil, let whole { Task { full = await whole() } }
                withAnimation(.snappy(duration: 0.25)) { open.toggle() }
            } label: {
                HStack(spacing: 5) {
                    if let since { Text("Thinking") ; Clock(since: since) } else { Text(seconds.flatMap { $0 < 1 ? nil : "Thought for \(duration($0))" } ?? "Thought") }
                    Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).rotationEffect(.degrees(open ? 90 : 0))
                }
                .font(.subheadline).foregroundStyle(.secondary).frame(minHeight: 24).contentShape(.rect)
            }
            .buttonStyle(.plain)
            if open {
                Text(verbatim: (full ?? text).trimmingCharacters(in: .whitespacesAndNewlines)).font(.subheadline).lineSpacing(2).foregroundStyle(.secondary)
                    .padding(.leading, 14).overlay(alignment: .leading) { Capsule().fill(Color.hairline).frame(width: 3) }
            }
        }
    }
}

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
    func copyable(_ text: String) -> some View { modifier(Copying(text: text)) }
}
