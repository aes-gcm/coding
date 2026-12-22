// The field to write in, with photos and with the voice.
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// Dictation into a draft. A tap on the button begins, another ends; or it is held for as long as one talks. What is
/// said shows at the end of the draft at once, and belongs to it when it has ended.
@Observable final class Voice {
    private(set) var talk: Dictation?
    @ObservationIgnored private var ending: Task<Bool, Never>?
    @ObservationIgnored private var began = Date.distantPast
    @ObservationIgnored private var mine = false
    @ObservationIgnored private var down = false

    var said: String { talk?.text ?? "" }

    func begin(_ all: [Host], into d: Draft) {
        guard talk == nil else { return }
        let hosts = all.filter { $0.phase == .ready }
        guard !hosts.isEmpty else {
            // They write it down, so they have to be unlocked first.
            return _ = Task {
                await Phone.shared.unlock()
                for _ in 0 ..< 30 where !all.contains(where: { $0.phase == .ready }) { try? await Task.sleep(for: .milliseconds(100)) }
                if all.contains(where: { $0.phase == .ready }) { begin(all, into: d) } else { Phone.shared.say("Your computer writes down what you say. It is not connected right now.") }
            }
        }
        #if DEBUG
        let mic: any Microphone = ProcessInfo.processInfo.environment["CODING_SOUND"].map(FileMicrophone.init) ?? PhoneMicrophone()
        #else
        let mic = PhoneMicrophone()
        #endif
        let t = Dictation(hosts, mic: mic) { [weak self] in Task { await self?.end(into: d) } }
        talk = t
        Task {
            do { try await t.start() } catch {
                guard talk === t else { return }
                talk = nil
                Phone.shared.say(error.localizedDescription)
            }
        }
    }

    /// Stop, and put what was said into the draft. False: not all of it could be written down.
    @discardableResult func end(into d: Draft) async -> Bool {
        if let ending { return await ending.value }
        guard let t = talk else { return true }
        let e = Task {
            var said: String, whole = true
            do { said = try await t.finish() } catch {
                (said, whole) = (t.text, false)
                Phone.shared.say(error.localizedDescription)
            }
            guard talk === t else { return false }
            talk = nil
            if !said.isEmpty { d.text = joined(d.text, said) }
            return whole
        }
        ending = e
        defer { ending = nil }
        return await e.value
    }

    func cancel() {
        talk?.cancel()
        talk = nil
    }

    /// The finger comes down on the button …
    func press(_ hosts: [Host], into d: Draft) {
        guard !down else { return }
        down = true
        mine = talk == nil
        began = .now
        if mine { begin(hosts, into: d) }
    }

    /// … and goes: after a tap it goes on, after a hold it is done.
    func release(into d: Draft) {
        guard down else { return }
        down = false
        if !mine || (Date.now.timeIntervalSince(began) > 0.45 && talk?.state == .listening) { Task { await end(into: d) } }
    }
}

struct Composer: View {
    @Environment(Phone.self) private var phone
    @Environment(\.scenePhase) private var scene
    let draft: Draft
    let placeholder: String
    var busy = false
    var disabled = false
    var photos = true
    /// The computers that may write down what is said; none, and there is no microphone.
    var hosts: [Host] = []
    var talkAtOnce = false
    /// Gets the message at once; when it answers false, the message comes back into the field.
    let send: (Outgoing) async -> Bool
    var stop: (() -> Void)?

    @State var voice = Voice()
    @State var picking = false
    @State var picked: [PhotosPickerItem] = []
    @State var camera = false
    @State var files = false
    @State var sending = 0
    @FocusState var focused: Bool

    private var talk: Dictation? { voice.talk }
    private var empty: Bool { draft.isEmpty && talk == nil }

    var body: some View {
        VStack(spacing: 0) {
            if !draft.images.isEmpty { thumbs }
            HStack(alignment: .bottom, spacing: 0) {
                if talk != nil {
                    round("Discard what was said", "xmark") { voice.cancel() }
                } else if photos { adder }
                field
                if !hosts.isEmpty || talk != nil { microphone }
                if busy, empty, let stop {
                    Button(action: stop) { RoundedRectangle(cornerRadius: 3.5).frame(width: 13, height: 13).frame(width: 36, height: 36).background(Color.ink, in: .circle).foregroundStyle(Color.paper) }
                        .accessibilityLabel("Stop").padding(6)
                } else {
                    Button(action: go) { Image(systemName: "arrow.up").font(.body.weight(.bold)).frame(width: 36, height: 36).background(Color.ink.opacity(empty || disabled ? 0.12 : 1), in: .circle).foregroundStyle(empty || disabled ? Color.ink.opacity(0.4) : Color.paper) }
                        .accessibilityLabel("Send").disabled(empty || disabled).keyboardShortcut(.return, modifiers: .command).padding(6)
                }
            }
            .buttonStyle(.plain)
        }
        .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 26))
        .padding(.horizontal, 12).padding(.bottom, 8).padding(.top, 6)
        .sensoryFeedback(.impact(weight: .light), trigger: sending)
        .photosPicker(isPresented: $picking, selection: $picked, maxSelectionCount: max(1, Draft.mostImages - draft.images.count), matching: .images)
        .onChange(of: picked) { _, now in
            guard !now.isEmpty else { return }
            picked = []
            Task { for p in now { await phone.attempt { if let d = try await p.loadTransferable(type: Data.self) { try await draft.add(picture: d) } } } }
        }
        .fullScreenCover(isPresented: $camera) { CameraView { d in Task { await phone.attempt { try await draft.add(picture: d) } } }.ignoresSafeArea() }
        .fileImporter(isPresented: $files, allowedContentTypes: [.image, .text, .sourceCode, .json, .log], allowsMultipleSelection: true) { r in
            guard case .success(let urls) = r else { return }
            Task { for u in urls { await phone.attempt { try await draft.add(file: u) } } }
        }
        .onChange(of: scene) { _, now in if now == .background { Task { await voice.end(into: draft) } } }
        .onDisappear { Task { await voice.end(into: draft) } }
        // Locked: nothing of it is kept.
        .onChange(of: hosts.first?.known) { was, known in if was == true, known == false { voice.cancel() } }
        .task {
            guard talkAtOnce else { return }
            for _ in 0 ..< 50 where disabled { try? await Task.sleep(for: .milliseconds(100)) }
            if !disabled { voice.begin(hosts, into: draft) }
        }
    }

    private var field: some View {
        @Bindable var draft = draft
        let hint = switch talk?.state {
        case nil: placeholder
        case .starting: "One moment"
        case .listening: "Listening"
        case .finishing: "Writing it down"
        }
        return TextField(hint, text: talk == nil ? $draft.text : .constant(joined(draft.text, voice.said)), axis: .vertical)
            .lineLimit(1 ... 7)
            .focused($focused)
            .disabled(talk != nil)
            .padding(.vertical, 13)
            .padding(.leading, photos || talk != nil ? 0 : 18)
            .accessibilityIdentifier("message")
    }

    private var adder: some View {
        Menu {
            Button("Photos", systemImage: "photo.on.rectangle") { picking = true }
            if UIImagePickerController.isSourceTypeAvailable(.camera) { Button("Camera", systemImage: "camera") { camera = true } }
            Button("Files", systemImage: "folder") { files = true }
            if UIPasteboard.general.hasImages {
                Button("Paste the picture", systemImage: "doc.on.clipboard") {
                    guard let d = UIPasteboard.general.image?.jpegData(compressionQuality: 0.95) else { return }
                    Task { await phone.attempt { try await draft.add(picture: d) } }
                }
            }
        } label: { icon("plus") }
            .accessibilityLabel("Add photos").disabled(disabled)
    }

    private func icon(_ name: String) -> some View {
        Image(systemName: name).font(.title3).foregroundStyle(disabled ? .tertiary : .primary).frame(width: 46, height: 48).contentShape(.rect)
    }

    private func round(_ label: String, _ name: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) { icon(name) }.accessibilityLabel(label)
    }

    private var microphone: some View {
        ZStack {
            if let talk, talk.state != .listening { ProgressView() } else {
                Image(systemName: "mic").font(.title3).foregroundStyle(talk != nil ? Color.paper : disabled ? Color.ink.opacity(0.3) : .ink)
                    .background {
                        if let talk {
                            Circle().fill(Color.ink).frame(width: 36, height: 36)
                                .background { Circle().fill(Color.ink.opacity(0.16)).frame(width: 36, height: 36).scaleEffect(1 + talk.level * 0.7).animation(.easeOut(duration: 0.12), value: talk.level) }
                        }
                    }
            }
        }
        .frame(width: 44, height: 48).contentShape(.rect)
        .gesture(DragGesture(minimumDistance: 0).onChanged { _ in if !disabled || talk != nil { voice.press(hosts, into: draft) } }.onEnded { _ in voice.release(into: draft) })
        .accessibilityElement().accessibilityLabel(talk == nil ? "Talk" : "Stop talking").accessibilityAddTraits(.isButton)
        .accessibilityAction { if talk == nil { voice.begin(hosts, into: draft) } else { Task { await voice.end(into: draft) } } }
        .sensoryFeedback(.start, trigger: talk?.state == .listening) { $1 }
    }

    private var thumbs: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(draft.images) { p in
                    Button { draft.images.removeAll { $0.id == p.id } } label: {
                        Image(uiImage: UIImage(data: p.jpeg) ?? UIImage()).resizable().scaledToFill().frame(width: 64, height: 64).clipShape(.rect(cornerRadius: 12))
                            .overlay(alignment: .topTrailing) { Image(systemName: "xmark.circle.fill").symbolRenderingMode(.palette).foregroundStyle(.white, .black.opacity(0.6)).padding(4) }
                    }
                    .buttonStyle(.plain).accessibilityLabel("Remove the photo")
                }
            }
            .padding(.horizontal, 12).padding(.top, 12)
        }
        .scrollIndicators(.hidden)
    }

    private func go() {
        guard !empty, !disabled else { return }
        Task {
            // Sent while talking: that ends first.
            if talk != nil, await !voice.end(into: draft) { return }
            let m = Outgoing(text: draft.text.trimmingCharacters(in: .whitespacesAndNewlines), images: draft.images)
            guard !m.isEmpty else { return }
            (draft.text, draft.images) = ("", [])
            sending += 1
            if await !send(m) { draft.putBack(m) }
        }
    }
}

private struct CameraView: UIViewControllerRepresentable {
    let done: (Data) -> Void
    @Environment(\.dismiss) private var dismiss

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let c = UIImagePickerController()
        c.sourceType = .camera
        c.delegate = context.coordinator
        return c
    }
    func updateUIViewController(_: UIImagePickerController, context _: Context) {}
    func makeCoordinator() -> Taker { Taker(self) }

    final class Taker: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let view: CameraView
        init(_ v: CameraView) { view = v }
        func imagePickerController(_: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            if let i = info[.originalImage] as? UIImage, let d = i.jpegData(compressionQuality: 0.95) { view.done(d) }
            view.dismiss()
        }
        func imagePickerControllerDidCancel(_: UIImagePickerController) { view.dismiss() }
    }
}

#if DEBUG
/// Tests: a file (mono, 16 kHz, 16 bit, without a header) in place of the microphone.
private final class FileMicrophone: Microphone {
    private let path: String
    private var running: Task<Void, Never>?
    init(_ path: String) { self.path = path }
    func open(_ onPiece: @escaping @MainActor (Data, Double) -> Void, onEnd _: @escaping @MainActor () -> Void) async throws {
        let d = try Data(contentsOf: URL(filePath: path))
        running = Task {
            var at = 0
            while !Task.isCancelled {
                if at + 3200 > d.count { at = 0 }
                onPiece(d.subdata(in: at ..< at + 3200), Double.random(in: 0.3 ... 0.9))
                at += 3200
                try? await Task.sleep(for: .milliseconds(100))
            }
        }
    }
    func close() { running?.cancel() }
}
#endif
