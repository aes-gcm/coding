// Small pieces used on several screens. Black and white, as in the terminal; colour is only for what went well or wrong.
import SwiftUI
import UIKit

nonisolated extension Color {
    private static func pair(_ light: UIColor, _ dark: UIColor) -> Color { Color(UIColor { $0.userInterfaceStyle == .dark ? dark : light }) }
    static let paper = pair(.white, .black)
    static let ink = pair(.black, .white)
    static let card = pair(UIColor(white: 0.955, alpha: 1), UIColor(white: 0.085, alpha: 1))
    /// Behind a panel that lies over a conversation.
    static let panel = pair(.white, UIColor(white: 0.10, alpha: 1))
    static let hairline = pair(UIColor(white: 0, alpha: 0.1), UIColor(white: 1, alpha: 0.12))
    static let good = pair(UIColor(red: 0.10, green: 0.50, blue: 0.22, alpha: 1), UIColor(red: 0.30, green: 0.76, blue: 0.42, alpha: 1))
    static let bad = pair(UIColor(red: 0.78, green: 0.16, blue: 0.16, alpha: 1), UIColor(red: 1, green: 0.42, blue: 0.38, alpha: 1))
}

/// The coding mark, from the terminal (src/tui/logo.ts).
struct Mark: View {
    var size: CGFloat
    private static let rows = MARK

    var body: some View {
        Canvas { g, _ in
            for (y, row) in Self.rows.enumerated() {
                for (x, c) in row.enumerated() where c == "#" {
                    g.fill(Path(CGRect(x: CGFloat(x) * size, y: CGFloat(y) * size, width: size, height: size)), with: .foreground)
                }
            }
        }
        .frame(width: size * CGFloat(Self.rows[0].count), height: size * CGFloat(Self.rows.count))
        .accessibilityHidden(true)
    }
}

struct Clock: View {
    let since: Date
    var body: some View {
        TimelineView(.periodic(from: since, by: 1)) { t in
            let s = duration(t.date.timeIntervalSince(since))
            Text(s).monospacedDigit().contentTransition(.numericText()).animation(.smooth(duration: 0.3), value: s)
        }
    }
}

/// A choice that is always in sight: everything side by side, all of the same width, and a knob under what is chosen.
struct Choice<ID: Hashable, Name: View>: View {
    let all: [ID]
    let chosen: ID?
    let choose: (ID) -> Void
    @ViewBuilder let name: (ID, Bool) -> Name
    @Namespace private var place

    var body: some View {
        HStack(spacing: 0) {
            ForEach(all, id: \.self) { id in
                let on = id == chosen
                Button { withAnimation(.snappy(duration: 0.28)) { choose(id) } } label: {
                    name(id, on).lineLimit(1).padding(.horizontal, 10)
                        .frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity)
                        .background { if on { Capsule().fill(Color.ink.opacity(0.13)).matchedGeometryEffect(id: "knob", in: place) } }
                        .contentShape(.capsule)
                }
                .buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .padding(4)
    }
}

/// The one thing to do on a screen.
struct MainButton: ButtonStyle {
    var quiet = false
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration c: Configuration) -> some View {
        c.label
            .font(.body.weight(.semibold))
            .multilineTextAlignment(.center)
            .padding(.horizontal, 20).padding(.vertical, 12)
            .frame(maxWidth: .infinity, minHeight: 50)
            .foregroundStyle(quiet ? Color.ink : .paper)
            .background(quiet ? AnyShapeStyle(Color.ink.opacity(0.09)) : AnyShapeStyle(Color.ink), in: .capsule)
            .opacity(enabled ? 1 : 0.35)
            .scaleEffect(c.isPressed ? 0.98 : 1)
            .animation(.snappy(duration: 0.15), value: c.isPressed)
            .contentShape(.capsule)
    }
}

/// What stands in place of something that cannot be shown.
struct Notice<Actions: View>: View {
    let icon: String?
    let title: String
    var text = ""
    @ViewBuilder var actions: Actions

    var body: some View {
        VStack(spacing: 10) {
            if let icon { Image(systemName: icon).font(.system(size: 32, weight: .regular)).foregroundStyle(.secondary).frame(height: 38) } else { ProgressView().controlSize(.large).frame(height: 38) }
            Text(title).font(.title3.weight(.semibold)).multilineTextAlignment(.center)
            if !text.isEmpty { Text(text).foregroundStyle(.secondary).multilineTextAlignment(.center) }
            actions.padding(.top, 8)
        }
        .frame(maxWidth: 320)
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// Why a computer shows nothing, and what helps.
struct Away: View {
    @Environment(Phone.self) private var phone
    let host: Host

    var body: some View {
        switch host.phase {
        case .off: Notice(icon: "moon.zzz", title: "\(host.name) is off or asleep", text: "It connects by itself as soon as it is awake.") {}
        case .locked:
            Notice(icon: "lock", title: "\(host.name) is locked", text: phone.error.isEmpty ? host.error : phone.error) {
                Button { Task { await phone.unlock() } } label: { if phone.unlocking { ProgressView().tint(.paper) } else { Text("Unlock") } }
                    .buttonStyle(MainButton()).disabled(phone.unlocking).frame(maxWidth: 220)
            }
        case .refused:
            Notice(icon: "personalhotspot.slash", title: "\(host.name) is not linked", text: host.error) {
                Button("Remove it here") { phone.remove(host) }.buttonStyle(MainButton()).frame(maxWidth: 220)
            }
        case .blocked: Notice(icon: "network.slash", title: "This network is not allowed", text: "Turn on your VPN. It connects by itself then.") {}
        case .offline: Notice(icon: "wifi.slash", title: "No internet connection", text: "It connects by itself when the network is back.") {}
        case .connecting, .ready: Notice(icon: nil, title: "Connecting to \(host.name)") {}
        }
    }
}

/// Text that is code: it wraps, so that all of it can be read, and can be copied.
struct Code: View {
    let text: String
    /// Whether there is a button in its corner.
    var copies = true
    var body: some View {
        Text(verbatim: text)
            .font(.system(.footnote, design: .monospaced))
            .lineSpacing(2)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 12).padding(.leading, 14).padding(.trailing, copies ? 42 : 14)
            .background(Color.ink.opacity(0.07), in: .rect(cornerRadius: 14))
            .overlay(alignment: .topTrailing) {
                if copies {
                    Button("Copy", systemImage: "square.on.square") { copy(text) }
                        .labelStyle(.iconOnly).font(.footnote).foregroundStyle(.secondary)
                        .frame(width: 42, height: 42).contentShape(.rect)
                }
            }
    }
}

struct DiffView: View {
    let diff: String
    private var lines: [Substring] { diff.split(separator: "\n", omittingEmptySubsequences: false) }

    var body: some View {
        let lines = lines.last == "" ? lines.dropLast() : lines[...]
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(lines.prefix(3000).enumerated()), id: \.offset) { _, l in
                let c: Color? = l.hasPrefix("+") ? .good : l.hasPrefix("-") ? .bad : nil
                Text(verbatim: l.isEmpty ? " " : String(l))
                    .foregroundStyle(l.hasPrefix("@@") ? AnyShapeStyle(.secondary) : AnyShapeStyle(c ?? .ink))
                    .padding(.horizontal, 14).padding(.vertical, 1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(c?.opacity(0.1) ?? .clear)
            }
        }
        .font(.system(.footnote, design: .monospaced))
        .padding(.vertical, 10)
        .background(Color.ink.opacity(0.07), in: .rect(cornerRadius: 14))
        .clipShape(.rect(cornerRadius: 14))
    }
}

/// A button that asks once more before it does what cannot be undone.
struct Sure: View {
    let label: String
    let question: String
    let yes: String
    let action: () -> Void
    @State var asking = false
    var body: some View {
        Button(label, role: .destructive) { asking = true }.foregroundStyle(Color.bad)
            .confirmationDialog(question, isPresented: $asking, titleVisibility: .visible) { Button(yes, role: .destructive, action: action) }
    }
}

struct ToastView: View {
    @Environment(Phone.self) private var phone
    var body: some View {
        ZStack {
            if !phone.toast.isEmpty {
                Text(phone.toast)
                    .font(.subheadline.weight(.medium))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 18).padding(.vertical, 12)
                    .glassEffect(.regular, in: .rect(cornerRadius: 22))
                    .padding(.horizontal, 24).padding(.top, 56)
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .accessibilityAddTraits(.updatesFrequently)
            }
        }
        .animation(.smooth(duration: 0.35), value: phone.toast)
        .allowsHitTesting(false)
    }
}

extension View {
    /// What is said while a panel is open shows above it.
    func toasts() -> some View { overlay(alignment: .top) { ToastView() } }
}

func copy(_ text: String) {
    UIPasteboard.general.string = text
    Phone.shared.say("Copied")
}

/// Pictures the size of a hand, and whole when they are tapped.
struct Pictures: View {
    let images: [UIImage]
    var trailing = false
    @State var shown: Shown?
    struct Shown: Identifiable { let id = UUID(); let image: UIImage }

    var body: some View {
        VStack(alignment: trailing ? .trailing : .leading, spacing: 6) {
            ForEach(Array(images.enumerated()), id: \.offset) { _, i in
                Button { shown = Shown(image: i) } label: {
                    Image(uiImage: i).resizable().scaledToFit().frame(maxWidth: 260, maxHeight: 280).clipShape(.rect(cornerRadius: 16))
                }
                .buttonStyle(.plain).accessibilityLabel("Picture")
            }
        }
        .fullScreenCover(item: $shown) { s in Viewer(image: s.image) }
    }

    private struct Viewer: View {
        let image: UIImage
        @Environment(\.dismiss) private var dismiss
        @State var zoom = 1.0
        @GestureState var pinch = 1.0
        var body: some View {
            GeometryReader { g in
                ScrollView([.horizontal, .vertical]) {
                    Image(uiImage: image).resizable().scaledToFit()
                        .frame(width: g.size.width * max(1, zoom * pinch), height: g.size.height * max(1, zoom * pinch))
                }
                .defaultScrollAnchor(.center)
                .scrollIndicators(.hidden)
                .gesture(MagnifyGesture().updating($pinch) { v, s, _ in s = v.magnification }.onEnded { zoom = min(6, max(1, zoom * $0.magnification)) })
                .onTapGesture(count: 2) { withAnimation(.snappy) { zoom = zoom > 1 ? 1 : 2.5 } }
            }
            .background(.black).ignoresSafeArea()
            .overlay(alignment: .topTrailing) {
                Button("Close", systemImage: "xmark") { dismiss() }.labelStyle(.iconOnly).buttonStyle(.glass).controlSize(.large).padding()
            }
            .environment(\.colorScheme, .dark)
        }
    }
}
