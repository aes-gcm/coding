// What a model did in a chat before its last words: the same quiet line as in a coding session, a panel with every step,
// and each one with what it was given and what came of it. And the widgets it makes.
import SwiftUI
import WebKit

/// Steps in a row, or words between them.
struct Deeds: Identifiable {
    let id: UUID
    var steps: [Step]
    let words: String?

    static func all(_ s: [Step]) -> [Deeds] {
        var out: [Deeds] = []
        for x in s {
            if !x.text.isEmpty { out.append(.init(id: x.id, steps: [], words: x.text)) } else if out.last?.words == nil, !out.isEmpty { out[out.count - 1].steps.append(x) } else { out.append(.init(id: x.id, steps: [x], words: nil)) }
        }
        return out
    }
}

struct DeedsView: View {
    @Environment(Phone.self) private var phone
    let deeds: Deeds
    let chat: Chat
    @State var open = false

    var body: some View {
        let tools = phone.chats.tools, going = deeds.steps.filter(\.going), done = deeds.steps.filter { !$0.going }.compactMap(\.call), failed = done.count(where: \.failed)
        VStack(alignment: .leading, spacing: 10) {
            if !done.isEmpty {
                Button { open = true } label: {
                    HStack(spacing: 8) {
                        Text(tools.summary(done)).lineLimit(1).contentTransition(.opacity)
                        if failed > 0 { Text(done.count == 1 ? "failed" : "\(failed) failed").font(.footnote).foregroundStyle(Color.bad).layoutPriority(1) }
                        chevron
                    }
                    .frame(minHeight: 28).contentShape(.rect)
                }
                .transition(.opacity)
            }
            ForEach(going) { s in
                if let c = s.call {
                    Button { open = true } label: {
                        HStack(spacing: 8) {
                            Text(tools.line(c, now: true) + (c.name == "make_picture" ? phone.chats.local.drawn.map { $0 > 0 ? ", \(Int($0 * 100))%" : "" } ?? "" : "")).lineLimit(1).modifier(Shimmer()).contentTransition(.numericText())
                            Clock(since: s.date).font(.footnote).layoutPriority(1)
                            chevron
                        }
                        .frame(minHeight: 28).contentShape(.rect)
                    }
                    .transition(.opacity)
                }
            }
            ForEach(deeds.steps) { s in if let p = s.picture { Drawn(file: phone.chats.photo(p, in: chat)).id(p).transition(.opacity) } }
            ForEach(deeds.steps) { s in if let w = s.widget { WidgetView(widget: w).transition(.opacity) } }
        }
        .buttonStyle(.plain).font(.callout).foregroundStyle(.secondary)
        .frame(maxWidth: .infinity, alignment: .leading)
        .animation(.smooth(duration: 0.3), value: going.count)
        .sheet(isPresented: $open) { DeedsSheet(steps: deeds.steps) }
    }

    private var chevron: some View { Image(systemName: "chevron.right").font(.caption.weight(.semibold)) }
}

/// A picture that was made: whole when it is tapped, and to be kept elsewhere.
private struct Drawn: View {
    let file: URL
    @State var image: UIImage?
    var body: some View {
        ZStack {
            if let image {
                Pictures(images: [image], large: true)
                    .contextMenu {
                        Button("Save to Photos", systemImage: "arrow.down.to.line") { Keepsake.save(image) }
                        Button("Copy", systemImage: "square.on.square") { UIPasteboard.general.image = image; Phone.shared.say("Copied") }
                        ShareLink(item: Image(uiImage: image), preview: SharePreview("Picture", image: Image(uiImage: image)))
                    }
            } else { RoundedRectangle(cornerRadius: 24).fill(Color.card).frame(height: 380) }
        }
        .task { image = UIImage(contentsOfFile: file.path(percentEncoded: false)) }
    }
}

private struct DeedsSheet: View {
    @Environment(Phone.self) private var phone
    @Environment(\.dismiss) private var dismiss
    let steps: [Step]

    var body: some View {
        NavigationStack {
            Group {
                if steps.count == 1 { DeedDetail(step: steps[0]) } else {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 0) { ForEach(steps) { s in NavigationLink(value: s.id) { row(s) }.buttonStyle(.plain) } }.padding(.horizontal, 20).padding(.vertical, 10)
                    }
                    .navigationTitle("\(steps.count) steps").navigationBarTitleDisplayMode(.inline)
                }
            }
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } } }
            .navigationDestination(for: UUID.self) { id in
                if let s = steps.first(where: { $0.id == id }) { DeedDetail(step: s).toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Close", systemImage: "xmark") { dismiss() } } } }
            }
        }
        .toasts()
        .presentationBackground(Color.panel).presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
    }

    private func row(_ s: Step) -> some View {
        let last = s.id == steps.last?.id
        return HStack(alignment: .top, spacing: 14) {
            VStack(spacing: 6) {
                ZStack { if s.going { ProgressView().controlSize(.small) } else { Image(systemName: s.call.map(phone.chats.tools.icon) ?? "brain").font(.subheadline).foregroundStyle(.secondary) } }.frame(width: 24, height: 24)
                if !last { Capsule().fill(Color.hairline).frame(width: 2).frame(maxHeight: .infinity) }
            }
            HStack(spacing: 10) {
                Text(s.call.map { phone.chats.tools.line($0, now: s.going) } ?? thought(s)).foregroundStyle(s.call == nil ? .secondary : .primary).lineLimit(2).multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                if s.call?.failed == true { Text("failed").font(.footnote).foregroundStyle(Color.bad) }
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
            }
            .font(.callout).frame(minHeight: 24).padding(.bottom, last ? 4 : 20)
        }
        .contentShape(.rect)
    }
}

private func thought(_ s: Step) -> String { s.seconds.flatMap { $0 < 1 ? nil : "Thought for \(duration($0))" } ?? "Thought" }

private struct DeedDetail: View {
    @Environment(Phone.self) private var phone
    let step: Step

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if let c = step.call {
                    let input = readable(c.json)
                    if !input.isEmpty { part("What it asked for", input) }
                    if step.going { HStack(spacing: 10) { ProgressView(); Text("Still at it").foregroundStyle(.secondary) } } else if !c.output.isEmpty { part(c.failed ? "What went wrong" : "What came back", c.output) }
                } else { Text(verbatim: step.thought.trimmingCharacters(in: .whitespacesAndNewlines)).lineSpacing(3).textSelection(.enabled) }
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 20).padding(.vertical, 12)
        }
        .navigationTitle(step.call.map { phone.chats.tools.line($0, now: step.going) } ?? thought(step)).navigationBarTitleDisplayMode(.inline)
    }

    private func part(_ name: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(name).font(.subheadline).foregroundStyle(.secondary)
                Spacer()
                Button("Copy", systemImage: "square.on.square") { copy(text) }.labelStyle(.iconOnly).font(.subheadline).foregroundStyle(.secondary).buttonStyle(.plain).frame(width: 40, height: 28, alignment: .trailing).contentShape(.rect)
            }
            // A page may be long: all of it at once would take seconds to lay out.
            Code(text: text.count > 12_000 ? text.prefix(12_000) + "\n…" : text, copies: false)
        }
    }
}

/// Something cannot be undone: the user decides.
struct ToolAskCard: View {
    @Environment(Phone.self) private var phone
    let ask: ToolAsk
    @State var high: CGFloat = 0
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(ask.question).font(.headline)
            if !ask.detail.isEmpty { ScrollView { detail.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { high = $0 } }.scrollBounceBehavior(.basedOnSize).frame(height: min(180, high)) }
            HStack(spacing: 10) {
                Button("No") { ask.answer(false) }.buttonStyle(MainButton(quiet: true))
                Button(ask.button) { ask.answer(true) }.buttonStyle(MainButton())
            }
            Button("Yes, and never ask about such things again") {
                phone.chats.tools.settings.asks = false
                ask.answer(true)
            }
            .font(.subheadline).foregroundStyle(.secondary).buttonStyle(.plain).frame(maxWidth: .infinity, minHeight: 34)
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading)
        .glassEffect(.regular, in: .rect(cornerRadius: 28))
        .padding(.horizontal, 12).padding(.top, 8)
        .sensoryFeedback(.warning, trigger: ask.id, condition: { _, _ in true })
    }
    private var detail: some View { Text(verbatim: ask.detail).font(.system(.footnote, design: .monospaced)).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading) }
}

// ---- widgets ----------------------------------------------------------------------------------------------------

struct WidgetView: View {
    let widget: Widget
    @State var height: CGFloat = 160
    /// Every one is a small browser: only when it comes into sight.
    @State var seen = false
    @State var whole = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(widget.title).font(.subheadline.weight(.semibold)).foregroundStyle(Color.ink).lineLimit(1)
                Spacer()
                Button("Whole screen", systemImage: "arrow.up.left.and.arrow.down.right") { whole = true }.labelStyle(.iconOnly).font(.footnote.weight(.semibold)).frame(width: 40, height: 36, alignment: .trailing).contentShape(.rect)
            }
            .padding(.leading, 16).padding(.trailing, 14).frame(height: 42)
            ZStack { if seen { WidgetPage(html: widget.html, height: $height) } }.frame(height: min(560, max(60, height)))
        }
        .background(Color.card, in: .rect(cornerRadius: 22)).clipShape(.rect(cornerRadius: 22))
        .onScrollVisibilityChange(threshold: 0.01) { if $0 { seen = true } }
        .animation(.smooth(duration: 0.25), value: height)
        .fullScreenCover(isPresented: $whole) {
            NavigationStack {
                WidgetPage(html: widget.html, height: .constant(0), scrolls: true).ignoresSafeArea(edges: .bottom).background(Color.paper)
                    .navigationTitle(widget.title).navigationBarTitleDisplayMode(.inline)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { whole = false } } }
            }
        }
    }
}

/// The page of a widget. It knows nothing of the app, keeps nothing, and loads nothing but well-known libraries.
private struct WidgetPage: UIViewRepresentable {
    let html: String
    @Binding var height: CGFloat
    var scrolls = false

    func makeCoordinator() -> Ear { Ear() }

    func makeUIView(context: Context) -> WKWebView {
        let c = WKWebViewConfiguration()
        c.websiteDataStore = .nonPersistent()
        c.userContentController.add(context.coordinator, name: "height")
        let v = WKWebView(frame: .zero, configuration: c)
        (v.isOpaque, v.backgroundColor, v.scrollView.backgroundColor) = (false, .clear, .clear)
        v.scrollView.isScrollEnabled = scrolls
        v.navigationDelegate = context.coordinator
        v.loadHTMLString(Self.page(html), baseURL: nil)
        return v
    }

    func updateUIView(_ v: WKWebView, context: Context) {
        context.coordinator.tell = { h in
            height = h
            if !scrolls { v.scrollView.isScrollEnabled = h > 560 }
        }
    }
    static func dismantleUIView(_ v: WKWebView, coordinator _: Ear) { v.configuration.userContentController.removeAllScriptMessageHandlers() }

    static func page(_ body: String) -> String {
        """
        <!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com; style-src 'unsafe-inline' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com; font-src data: https://cdn.jsdelivr.net https://cdnjs.cloudflare.com; img-src data: blob:; media-src data: blob:; worker-src blob:">
        <style>
        :root { color-scheme: light dark; --ink: #000; --paper: #fff; --card: #f3f3f3; --accent: #000; }
        @media (prefers-color-scheme: dark) { :root { --ink: #fff; --paper: #000; --card: #161616; --accent: #fff; } }
        * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
        html, body { margin: 0; background: transparent; color: var(--ink); font: 16px/1.4 -apple-system, system-ui, sans-serif; -webkit-text-size-adjust: 100%; }
        body { padding: 2px 16px 16px; overflow-x: hidden; }
        button, input, select, textarea { font: inherit; color: inherit; }
        button { border: 0; border-radius: 12px; padding: 10px 16px; background: color-mix(in srgb, var(--ink) 12%, transparent); }
        input:not([type=range]):not([type=checkbox]):not([type=radio]):not([type=color]), select, textarea { border: 0; border-radius: 12px; padding: 10px 12px; background: color-mix(in srgb, var(--ink) 8%, transparent); max-width: 100%; }
        </style></head><body>\(body)
        <script>(() => { const say = () => webkit.messageHandlers.height.postMessage(Math.ceil(document.body.getBoundingClientRect().height)); new ResizeObserver(say).observe(document.body); addEventListener('load', say); say(); })()</script></body></html>
        """
    }

    final class Ear: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
        var tell: (CGFloat) -> Void = { _ in }
        func userContentController(_: WKUserContentController, didReceive m: WKScriptMessage) { if let h = m.body as? Double { tell(h) } }
        /// It stays where it is: a link opens in Safari, and only when it was tapped.
        func webView(_: WKWebView, decidePolicyFor a: WKNavigationAction) async -> WKNavigationActionPolicy {
            if a.navigationType == .linkActivated, let u = a.request.url, ["https", "http"].contains(u.scheme) { await UIApplication.shared.open(u) }
            return a.navigationType == .other && a.request.url?.absoluteString == "about:blank" ? .allow : .cancel
        }
    }
}
