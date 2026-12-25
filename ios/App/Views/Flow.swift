// Text that is being written flows instead of jumping: services send it in lumps, some of them whole paragraphs at once.
import SwiftUI

struct Flow<Content: View>: View {
    let text: String
    let live: Bool
    @ViewBuilder let content: (String) -> Content
    @State var shown: String
    @Environment(\.accessibilityReduceMotion) private var still

    init(_ text: String, live: Bool, @ViewBuilder content: @escaping (String) -> Content) {
        (self.text, self.live, self.content) = (text, live, content)
        // What was there before one looked is simply there.
        _shown = State(initialValue: live ? Self.start(text) : text)
    }

    static func start(_ t: String) -> String { t.utf8.count > 400 ? String(t.dropLast(300)) : "" }

    var body: some View {
        content(shown)
            .task(id: text) {
                guard shown != text else { return }
                // Something else than before, or more than one wants to wait for.
                guard !still, text.hasPrefix(shown), text.utf8.count - shown.utf8.count < 6000 else { return shown = text }
                while shown.utf8.count < text.utf8.count {
                    let rest = text[text.utf8.index(text.startIndex, offsetBy: shown.utf8.count)...]
                    // Fast when much is waiting, calm at the end: always about a third of a second behind.
                    shown += rest.prefix(max(2, rest.utf8.count / 24))
                    try? await Task.sleep(for: .milliseconds(text.utf8.count > 30_000 ? 33 : 16))
                    if Task.isCancelled { return }
                }
            }
    }
}

/// A light that goes over words while something is going on.
struct Shimmer: ViewModifier {
    @State var on = false
    @Environment(\.accessibilityReduceMotion) private var still
    func body(content: Content) -> some View {
        content.mask {
            GeometryReader { g in
                let w = g.size.width
                LinearGradient(stops: [.init(color: .black.opacity(0.45), location: 0.3), .init(color: .black, location: 0.5), .init(color: .black.opacity(0.45), location: 0.7)], startPoint: .leading, endPoint: .trailing)
                    .frame(width: w * 3).offset(x: still ? -w : on ? 0 : -2 * w)
            }
        }
        .onAppear { withAnimation(.linear(duration: 1.6).repeatForever(autoreverses: false)) { on = true } }
    }
}

/// How a model comes to its answer. While it thinks: that it does, for how long, and what, in a few lines that move on.
/// Afterwards one line; a tap shows all of it.
struct ThinkingView: View {
    let text: String
    let since: Date?
    var seconds: Double?
    /// What goes on before there is any text.
    var doing = "Thinking"
    var whole: (() async -> String?)?
    @State var open = false
    @State var full: String?
    /// How high all of the text is.
    @State var height: CGFloat = 0
    /// The text is there, also while it folds up.
    @State var there = false

    private var live: Bool { since != nil }
    private static let lines: CGFloat = 92
    /// What of it is to be seen.
    private var room: CGFloat { open ? height : live ? min(height, Self.lines) : 0 }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                if !open, !live, full == nil, let whole { Task { full = await whole() } }
                there = true
                open.toggle()
            } label: { title }
                .buttonStyle(.plain).disabled(text.isEmpty)
            if there || open || (live && !text.isEmpty) {
                // It folds up and down by its height, and what comes after it moves along: nothing is drawn over anything.
                Flow(clean(full ?? text), live: live) { t in
                    Text(verbatim: t).font(.subheadline).lineSpacing(2).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
                }
                .frame(height: room, alignment: open ? .top : .bottom)
                .clipped()
                .mask { LinearGradient(stops: [.init(color: .black.opacity(open || height <= Self.lines ? 1 : 0), location: 0), .init(color: .black, location: 0.4)], startPoint: .top, endPoint: .bottom) }
                .padding(.leading, 14).overlay(alignment: .leading) { Capsule().fill(Color.hairline).frame(width: 3) }
                .padding(.top, room > 0 ? 8 : 0)
                .opacity(room > 0 ? 1 : 0)
                // Gone before the answer shows in its place.
                .animation(.easeOut(duration: 0.15), value: room > 0)
            }
        }
        .animation(.smooth(duration: 0.35), value: room)
        .task(id: live || open) {
            if live || open { return there = true }
            try? await Task.sleep(for: .milliseconds(450))
            if !Task.isCancelled { there = false }
        }
    }

    private func clean(_ t: String) -> String { t.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var title: some View {
        HStack(spacing: 6) {
            if let since {
                HStack(spacing: 6) {
                    Text(doing).fontWeight(.medium).modifier(Shimmer()).contentTransition(.opacity).animation(.smooth, value: doing)
                    Clock(since: since)
                }
                .transition(.opacity.animation(.easeOut(duration: 0.12)))
            } else { Text(seconds.flatMap { $0 < 1 ? nil : "Thought for \(duration($0))" } ?? "Thought").transition(.opacity.animation(.easeIn(duration: 0.2).delay(0.1))) }
            if !text.isEmpty { Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).rotationEffect(.degrees(open ? 90 : 0)) }
        }
        .font(.subheadline).foregroundStyle(.secondary).frame(minHeight: 26).contentShape(.rect)
    }
}

/// Something is going on, and nothing in the conversation shows it yet.
struct Going: View {
    let what: String
    var body: some View { Text(what).font(.subheadline.weight(.medium)).foregroundStyle(.secondary).modifier(Shimmer()).contentTransition(.opacity).animation(.smooth, value: what).frame(minHeight: 26) }
}

#if os(iOS)
extension View {
    /// Puts the keyboard away.
    func hideKeyboard() { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }
}
#endif
