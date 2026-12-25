// The field itself: AppKit's text view, as high as its text, up to a dozen lines. Every key goes past the helper first.
import AppKit
import SwiftUI

struct Field: NSViewRepresentable {
    @Binding var text: String
    /// What is being said right now, after what is written.
    let said: String?
    let hint: String
    let helper: Helper
    let draft: Draft
    private static let most = 12

    func makeCoordinator() -> Ear { Ear(self) }

    func makeNSView(context: Context) -> Holder {
        let v = MessageText(usingTextLayoutManager: false)
        v.delegate = context.coordinator
        (v.helper, v.draft) = (helper, draft)
        helper.fields.add(v)
        (v.isRichText, v.allowsUndo, v.drawsBackground, v.importsGraphics) = (false, true, false, false)
        (v.isAutomaticQuoteSubstitutionEnabled, v.isAutomaticDashSubstitutionEnabled, v.isAutomaticTextReplacementEnabled) = (false, false, false)
        v.isContinuousSpellCheckingEnabled = false
        v.textContainerInset = .init(width: 0, height: 2)
        v.textContainer?.lineFragmentPadding = 0
        (v.isVerticallyResizable, v.isHorizontallyResizable, v.autoresizingMask) = (true, false, .width)
        v.textContainer?.widthTracksTextView = true
        v.setAccessibilityLabel("Message")
        let s = Holder()
        s.documentView = v
        (s.drawsBackground, s.hasVerticalScroller, s.borderType, s.autohidesScrollers, s.verticalScrollElasticity) = (false, true, .noBorder, true, .none)
        s.scrollerStyle = .overlay
        return s
    }

    func updateNSView(_ s: Holder, context: Context) {
        context.coordinator.field = self
        guard let v = s.documentView as? MessageText else { return }
        (v.helper, v.draft) = (helper, draft)
        helper.fields.add(v)
        let shell = text.hasPrefix("!"), size = TextSize.points(14)
        let font = shell ? NSFont.monospacedSystemFont(ofSize: size - 1, weight: .regular) : .systemFont(ofSize: size)
        if v.font != font { v.font = font }
        (v.textColor, v.insertionPointColor) = (.labelColor, .labelColor)
        v.typingAttributes = [.font: font, .foregroundColor: NSColor.labelColor]
        (v.isEditable, v.hint) = (said == nil, hint)
        let whole = said.map { joined(text, $0) } ?? text
        if v.string != whole, !v.hasMarkedText() {
            v.string = whole
            v.setSelectedRange(.init(location: (whole as NSString).length, length: 0))
            v.needsDisplay = true
        }
        v.scrollRangeToVisible(v.selectedRange())
    }

    func sizeThatFits(_ p: ProposedViewSize, nsView s: Holder, context _: Context) -> CGSize? {
        guard let v = s.documentView as? MessageText else { return nil }
        // Asked for the least it needs (0), it must not answer with what it has: the window could not be made narrower then.
        let w = min(max(p.width ?? 320, 60), 4000)
        return .init(width: w, height: v.high(for: w, most: Self.most))
    }

    final class Ear: NSObject, NSTextViewDelegate {
        var field: Field
        init(_ f: Field) { field = f }
        func textDidChange(_ n: Notification) {
            guard let v = n.object as? MessageText, field.said == nil else { return }
            if field.text != v.string { field.text = v.string }
            field.helper.changed(v.string, v.selectedRange().location)
        }
    }

    final class Holder: NSScrollView {
        // The conversation scrolls when there is nothing to scroll here.
        override func scrollWheel(with e: NSEvent) { if (documentView?.frame.height ?? 0) > contentView.bounds.height + 1 { super.scrollWheel(with: e) } else { nextResponder?.scrollWheel(with: e) } }
    }
}

final class MessageText: NSTextView {
    weak var helper: Helper?
    weak var draft: Draft?
    var hint = "" { didSet { if hint != oldValue { needsDisplay = true } } }

    func high(for width: CGFloat, most: Int) -> CGFloat {
        guard let font else { return 20 }
        let line = NSLayoutManager().defaultLineHeight(for: font)
        let t = NSTextStorage(string: string.isEmpty ? " " : string, attributes: [.font: font]), l = NSLayoutManager(), c = NSTextContainer(size: .init(width: width, height: .greatestFiniteMagnitude))
        c.lineFragmentPadding = 0
        l.addTextContainer(c)
        t.addLayoutManager(l)
        l.ensureLayout(for: c)
        return (min(max(line, l.usedRect(for: c).height), line * CGFloat(most)) + 4).rounded(.up)
    }

    /// Replaces a part, or everything, as if it was typed: it can be undone, and everybody hears of it.
    func put(_ s: String, at r: NSRange? = nil) {
        let r = r ?? .init(location: 0, length: (string as NSString).length)
        guard shouldChangeText(in: r, replacementString: s) else { return }
        textStorage?.replaceCharacters(in: r, with: NSAttributedString(string: s, attributes: typingAttributes))
        setSelectedRange(.init(location: r.location + (s as NSString).length, length: 0))
        didChangeText()
    }
    func clear() {
        guard !string.isEmpty else { return }
        (string, needsDisplay) = ("", true)
        invalidateIntrinsicContentSize()
    }
    func type(_ s: String) { insertText(s, replacementRange: selectedRange()) }

    private func line(of i: Int) -> CGFloat? {
        guard let l = layoutManager, l.numberOfGlyphs > 0 else { return nil }
        if i >= (string as NSString).length, string.hasSuffix("\n") { return l.extraLineFragmentRect.minY }
        return l.lineFragmentRect(forGlyphAt: min(l.glyphIndexForCharacter(at: i), l.numberOfGlyphs - 1), effectiveRange: nil).minY
    }
    var onFirstLine: Bool { line(of: selectedRange().location).map { $0 < 1 } ?? true }
    var onLastLine: Bool { line(of: selectedRange().location) == line(of: (string as NSString).length) }

    override func draw(_ r: NSRect) {
        super.draw(r)
        guard string.isEmpty, let font else { return }
        (hint as NSString).draw(at: .init(x: 0, y: textContainerInset.height), withAttributes: [.font: NSFont.systemFont(ofSize: font.pointSize), .foregroundColor: NSColor.placeholderTextColor])
    }

    override func keyDown(with e: NSEvent) { if helper?.key(e) != true { super.keyDown(with: e) } }
    override func keyUp(with e: NSEvent) {
        helper?.keyUp(e)
        super.keyUp(with: e)
    }
    override func cancelOperation(_: Any?) { helper?.escape() }
    /// While one talks it cannot be edited, but Esc and Return still mean something.
    override var acceptsFirstResponder: Bool { true }

    override func resignFirstResponder() -> Bool {
        Task { [helper] in
            try? await Task.sleep(for: .milliseconds(150))
            if self.window?.firstResponder !== self { helper?.close() }
        }
        return super.resignFirstResponder()
    }

    // ---- pictures and files --------------------------------------------------------------------------------------------------------

    /// The window takes what is dropped, wherever that is (MainWindow).
    override func updateDragTypeRegistration() { unregisterDraggedTypes() }

    static func pictures(_ p: NSPasteboard) -> (urls: [URL], picture: Data?) {
        let urls = (p.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL]) ?? []
        guard urls.isEmpty, p.string(forType: .string) == nil else { return (urls, nil) }
        return ([], p.data(forType: .png) ?? p.data(forType: .tiff))
    }
    override func paste(_ s: Any?) {
        let (urls, picture) = Self.pictures(.general)
        if !urls.isEmpty { helper?.attach(urls) } else if let picture { helper?.attach(picture: picture) } else { pasteAsPlainText(s) }
    }
    override func validateUserInterfaceItem(_ i: any NSValidatedUserInterfaceItem) -> Bool {
        if i.action == #selector(paste(_:)), isEditable {
            let (urls, picture) = Self.pictures(.general)
            if !urls.isEmpty || picture != nil { return true }
        }
        return super.validateUserInterfaceItem(i)
    }
}

/// The list over the message field: commands, files, or what was written before.
struct Suggestions: View {
    let helper: Helper
    private static let row: CGFloat = 32

    var body: some View {
        ZStack {
            if !helper.items.isEmpty {
                ScrollViewReader { reader in
                    ScrollView {
                        LazyVStack(spacing: 0) {
                            ForEach(helper.items) { i in
                                Button { helper.take(i.id) } label: {
                                    HStack(spacing: 14) {
                                        Text(verbatim: i.title).font(helper.kind == .commands ? .callout.weight(.medium) : .callout).lineLimit(1).truncationMode(helper.kind == .files ? .head : .tail).layoutPriority(1)
                                        Text(verbatim: i.detail).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                                        Spacer(minLength: 0)
                                    }
                                    .padding(.horizontal, 12).frame(height: Self.row)
                                    .background(Color.ink.opacity(i.id == helper.index ? 0.1 : 0), in: .rect(cornerRadius: 10)).contentShape(.rect)
                                }
                                .buttonStyle(.plain).id(i.id).onHover { if $0 { helper.index = i.id } }
                                .accessibilityAddTraits(i.id == helper.index ? .isSelected : [])
                            }
                        }
                        .padding(6)
                    }
                    .frame(height: min(CGFloat(helper.items.count), 8) * Self.row + 12)
                    .onChange(of: helper.index) { _, i in reader.scrollTo(i) }
                }
                .background(Color.panel, in: .rect(cornerRadius: 16)).clipShape(.rect(cornerRadius: 16))
                .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(Color.hairline, lineWidth: 1) }
                .shadow(color: .black.opacity(0.16), radius: 18, y: 6)
                .transition(.opacity)
            }
        }
        .animation(.easeOut(duration: 0.12), value: helper.items.isEmpty)
    }
}
