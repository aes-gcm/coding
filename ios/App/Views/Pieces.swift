// Small pieces used on several screens. Black and white, as in the terminal; colour is only for what went well or wrong.
import SwiftUI
#if os(iOS)
import UIKit
#endif

nonisolated extension Color {
    #if os(macOS)
    private static func pair(_ light: UIColor, _ dark: UIColor) -> Color { Color(nsColor: NSColor(name: nil) { $0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? dark : light }) }
    #else
    private static func pair(_ light: UIColor, _ dark: UIColor) -> Color { Color(UIColor { $0.userInterfaceStyle == .dark ? dark : light }) }
    #endif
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
    #if os(macOS)
    private static let (high, above): (CGFloat, CGFloat) = (36, 7)
    #else
    private static let (high, above): (CGFloat, CGFloat) = (50, 12)
    #endif
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration c: Configuration) -> some View {
        c.label
            .font(.body.weight(.semibold))
            .multilineTextAlignment(.center)
            .padding(.horizontal, 20).padding(.vertical, Self.above)
            .frame(maxWidth: .infinity, minHeight: Self.high)
            .foregroundStyle(quiet ? Color.ink : .paper)
            .background(quiet ? AnyShapeStyle(Color.ink.opacity(0.09)) : AnyShapeStyle(Color.ink), in: .capsule)
            .opacity(enabled ? 1 : 0.35)
            .scaleEffect(c.isPressed ? 0.98 : 1)
            .animation(.snappy(duration: 0.15), value: c.isPressed)
            .contentShape(.capsule)
            .hovers(.dim)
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

#if os(iOS)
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
#endif

/// What shows that something can be pressed, where there is a pointer.
enum Hover { case plate, dim, ink }
#if os(iOS)
extension View {
    func hovers(_: Hover = .plate) -> some View { self }
}
#endif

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
                        .frame(width: 42, height: 42).contentShape(.rect).hovers()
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
    #if os(macOS)
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
    #else
    UIPasteboard.general.string = text
    #endif
    Phone.shared.say("Copied")
}

/// Pictures the size of a hand, or as wide as a message; whole when they are tapped.
struct Pictures: View {
    let images: [UIImage]
    var trailing = false
    /// One that was made, and not one that was sent.
    var large = false
    @State var shown: Shown?
    @Namespace private var place
    struct Shown: Identifiable { let id: Int; let image: UIImage }

    var body: some View {
        VStack(alignment: trailing ? .trailing : .leading, spacing: 6) {
            ForEach(Array(images.enumerated()), id: \.offset) { n, i in
                let round = RoundedRectangle(cornerRadius: large ? 24 : 16)
                Button { shown = Shown(id: n, image: i) } label: {
                    Image(uiImage: i).resizable().scaledToFit()
                        .clipShape(round).overlay { round.strokeBorder(Color.hairline, lineWidth: 0.5) }
                        #if os(iOS)
                        .matchedTransitionSource(id: n, in: place) { $0.clipShape(round) }
                        #endif
                }
                .buttonStyle(.plain).accessibilityLabel("Picture")
                .overlay(alignment: .bottomTrailing) {
                    if large {
                        ShareLink(item: Image(uiImage: i), preview: SharePreview("Picture", image: Image(uiImage: i))) {
                            Image(systemName: "square.and.arrow.up").font(.subheadline.weight(.semibold)).foregroundStyle(.white).frame(width: 40, height: 40).contentShape(.circle)
                        }
                        .buttonStyle(.plain).glassEffect(.regular.interactive(), in: .circle).environment(\.colorScheme, .dark).padding(12).accessibilityLabel("Share the picture")
                    }
                }
                // As wide as the conversation, unless it is so high that it would not fit on the screen.
                .frame(maxWidth: large ? .infinity : 260, maxHeight: large ? 600 : 280, alignment: trailing ? .trailing : .leading)
            }
        }
        #if os(macOS)
        .onChange(of: shown?.id) { if let s = shown { Phone.shared.look(at: s.image); shown = nil } }
        #else
        // It grows out of its place, and goes back there when it is drawn down.
        .fullScreenCover(item: $shown) { s in Viewer(image: s.image).navigationTransition(.zoom(sourceID: s.id, in: place)) }
        #endif
    }
}

#if os(iOS)
/// One picture on the whole screen: two fingers or two taps bring it nearer, one tap hides everything else.
private struct Viewer: View {
    let image: UIImage
    @Environment(\.dismiss) private var dismiss
    @State var bare = false

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            Zoom(image: image) { withAnimation(.smooth(duration: 0.2)) { bare.toggle() } }.ignoresSafeArea()
            VStack {
                HStack(spacing: 10) {
                    button("Close", "xmark") { dismiss() }
                    Spacer()
                    Menu {
                        Button("Copy", systemImage: "square.on.square") {
                            UIPasteboard.general.image = image
                            Phone.shared.say("Copied")
                        }
                    } label: { icon("ellipsis") }.accessibilityLabel("More")
                    button("Save to Photos", "square.and.arrow.down") { Keepsake.save(image) }
                    ShareLink(item: Image(uiImage: image), preview: SharePreview("Picture", image: Image(uiImage: image))) {
                        Text("Share").font(.body.weight(.semibold)).foregroundStyle(.black).padding(.horizontal, 20).frame(height: 46).background(.white, in: .capsule).contentShape(.capsule)
                    }
                }
                Spacer()
            }
            .buttonStyle(.plain).padding(.horizontal, 16).padding(.vertical, 6)
            .opacity(bare ? 0 : 1).allowsHitTesting(!bare)
        }
        .toasts()
        .statusBarHidden(bare)
        .environment(\.colorScheme, .dark)
    }

    private func icon(_ name: String) -> some View { Image(systemName: name).font(.body.weight(.semibold)).foregroundStyle(.white).frame(width: 46, height: 46).contentShape(.circle).glassEffect(.regular.interactive(), in: .circle) }
    private func button(_ label: String, _ name: String, _ action: @escaping () -> Void) -> some View { Button(action: action) { icon(name) }.accessibilityLabel(label) }

    /// iOS moves and brakes a picture best by itself.
    private struct Zoom: UIViewRepresentable {
        let image: UIImage
        let tapped: () -> Void

        func makeUIView(context _: Context) -> Sheet { Sheet(image, tapped) }
        func updateUIView(_ v: Sheet, context _: Context) { v.tapped = tapped }

        final class Sheet: UIScrollView, UIScrollViewDelegate {
            var tapped: () -> Void
            private let picture: UIImageView
            private var had = CGSize.zero

            init(_ i: UIImage, _ t: @escaping () -> Void) {
                (picture, tapped) = (UIImageView(image: i), t)
                super.init(frame: .zero)
                delegate = self
                (minimumZoomScale, maximumZoomScale) = (1, 5)
                (showsVerticalScrollIndicator, showsHorizontalScrollIndicator, contentInsetAdjustmentBehavior) = (false, false, .never)
                picture.contentMode = .scaleAspectFit
                addSubview(picture)
                let two = UITapGestureRecognizer(target: self, action: #selector(near)), one = UITapGestureRecognizer(target: self, action: #selector(tap))
                two.numberOfTapsRequired = 2
                one.require(toFail: two)
                addGestureRecognizer(two)
                addGestureRecognizer(one)
            }
            required init?(coder: NSCoder) { nil }

            override func layoutSubviews() {
                super.layoutSubviews()
                if bounds.size != had, let i = picture.image, bounds.width > 0 {
                    had = bounds.size
                    zoomScale = 1
                    let k = min(bounds.width / i.size.width, bounds.height / i.size.height)
                    picture.frame.size = .init(width: i.size.width * k, height: i.size.height * k)
                    contentSize = picture.frame.size
                }
                // In the middle, as long as it is smaller than the screen.
                picture.frame.origin = .init(x: max(0, (bounds.width - picture.frame.width) / 2), y: max(0, (bounds.height - picture.frame.height) / 2))
            }
            func viewForZooming(in _: UIScrollView) -> UIView? { picture }
            func scrollViewDidZoom(_: UIScrollView) { setNeedsLayout() }
            /// As it lies there it does not scroll: a finger that draws it down closes it.
            override func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool { g === panGestureRecognizer && zoomScale <= 1.01 ? false : super.gestureRecognizerShouldBegin(g) }

            @objc private func tap() { tapped() }
            @objc private func near(_ g: UITapGestureRecognizer) {
                if zoomScale > 1.01 { return setZoomScale(1, animated: true) }
                let p = g.location(in: picture), w = bounds.width / 2.5, h = bounds.height / 2.5
                zoom(to: .init(x: p.x - w / 2, y: p.y - h / 2, width: w, height: h), animated: true)
            }
        }
    }
}

/// Into the photos of the phone, and says whether it is there.
final class Keepsake: NSObject {
    private static let one = Keepsake()
    static func save(_ i: UIImage) { UIImageWriteToSavedPhotosAlbum(i, one, #selector(done), nil) }
    @objc private func done(_: UIImage, error: (any Error)?, context _: UnsafeRawPointer) { Phone.shared.say(error == nil ? "Saved to Photos" : "Not saved. Allow it: Settings of iOS, Apps, coding, Photos.") }
}
#endif
