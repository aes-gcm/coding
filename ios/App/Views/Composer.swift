// The field to write in, with photos and with the voice.
#if os(iOS)
import PhotosUI
#endif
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

    func begin(_ hosts: [Host], into d: Draft) {
        guard talk == nil else { return }
        #if DEBUG
        let mic: any Microphone = ProcessInfo.processInfo.environment["CODING_SOUND"].map(FileMicrophone.init) ?? PhoneMicrophone()
        #else
        let mic = PhoneMicrophone()
        #endif
        let scribe: any Scribe
        #if os(macOS)
        scribe = ComputerScribe(hosts)
        #else
        do { scribe = try Phone.shared.chats.voice.scribe(hosts) } catch { return Phone.shared.say(error.localizedDescription) }
        #endif
        let t = Dictation(scribe, mic: mic) { [weak self] in Task { await self?.end(into: d) } }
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

/// The model that is spoken to and how much it thinks: always in sight, and changed right where one writes.
struct Tuning {
    let model: String
    var effort = ""
    var efforts: [(id: String, name: String)] = []
    var setEffort: (String) -> Void = { _ in }
    let pickModel: () -> Void
    /// Little room: only the model is named.
    var brief = false

    static func name(_ effort: String) -> String { effort == "xhigh" ? "Extra high" : effort.capitalized }
    static func all(_ e: [String]) -> [(id: String, name: String)] { e.map { ($0, name($0)) } }
}

struct TuningChip: View {
    let tuning: Tuning
    var body: some View {
        Menu {
            // Without a picture: it would push these words out of line with the ones below.
            Button("Change the model", action: tuning.pickModel)
            if !tuning.efforts.isEmpty {
                SwiftUI.Section("How much it thinks") {
                    ForEach(tuning.efforts, id: \.id) { e in Toggle(e.name, isOn: Binding { e.id == tuning.effort } set: { _ in tuning.setEffort(e.id) }) }
                }
            }
        } label: {
            HStack(spacing: 5) {
                Text(tuning.model.isEmpty ? "Choose a model" : tuning.model).fontWeight(.medium).lineLimit(1).truncationMode(.middle)
                if !tuning.efforts.isEmpty, !tuning.brief { Text(tuning.efforts.first { $0.id == tuning.effort }?.name ?? "Effort").foregroundStyle(.secondary).lineLimit(1).layoutPriority(1).contentTransition(.opacity) }
                Image(systemName: "chevron.down").font(.system(size: 9, weight: .semibold)).foregroundStyle(.secondary)
            }
            .font(.footnote).chipShape()
            .animation(.smooth(duration: 0.25), value: tuning.effort).animation(.smooth(duration: 0.25), value: tuning.model)
        }
        .menuOrder(.fixed)
        #if os(macOS)
        .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden)
        #endif
        .accessibilityLabel("Model and effort").accessibilityValue("\(tuning.model), \(Tuning.name(tuning.effort))")
    }
}

extension View {
    /// A small thing to press in the message field.
    func chipShape() -> some View {
        #if os(macOS)
        padding(.horizontal, 10).frame(height: 28).background(Color.ink.opacity(0.07), in: .capsule).contentShape(.capsule).hovers(.dim)
        #else
        padding(.horizontal, 11).frame(height: 34).background(Color.ink.opacity(0.07), in: .capsule).contentShape(.capsule)
        #endif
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
    /// The computers that may write down what is said, the one in front of the user first.
    var hosts: [Host] = []
    /// Whether what is said must be forgotten when that one is locked.
    var guarded = false
    var tuning: Tuning?
    /// Whether a model may use tools: turned on and off right here.
    var tools: Binding<Bool>?
    /// What is written is drawn, and not answered.
    var draws: Binding<Bool>?
    var talkAtOnce = false
    #if os(macOS)
    /// What the field does with keys, commands and files (mac/App/Core/Helper.swift).
    var helper: Helper
    /// After the model: how much it may do by itself. Before the microphone: how full the context is.
    var chips = AnyView(EmptyView()), gauge = AnyView(EmptyView())
    #endif
    /// Gets the message at once; when it answers false, the message comes back into the field.
    let send: (Outgoing) async -> Bool
    var stop: (() -> Void)?

    @State var voice = Voice()
    #if os(iOS)
    @State var picking = false
    @State var picked: [PhotosPickerItem] = []
    @State var camera = false
    @State var files = false
    #endif
    @State var sending = 0
    @FocusState var focused: Bool

    private var talk: Dictation? { voice.talk }
    private var empty: Bool { draft.isEmpty && talk == nil }

    #if os(macOS)
    private func attach() { helper.attach(draft: draft, voice: voice, hosts: hosts, send: go, stop: { stop?() }) }
    #endif

    var body: some View {
        VStack(spacing: 0) {
            if !draft.images.isEmpty { thumbs }
            Group {
                if let tuning {
                    // The words have the whole width, and everything else a line of its own.
                    VStack(spacing: 0) {
                        field.padding(.horizontal, 18).padding(.top, 14).padding(.bottom, 4)
                        HStack(spacing: 2) {
                            left
                            if let draws, draws.wrappedValue {
                                Button { draws.wrappedValue = false } label: {
                                    HStack(spacing: 6) {
                                        Image(systemName: "paintbrush.fill").font(.footnote)
                                        Text("Picture").fontWeight(.semibold)
                                        Image(systemName: "xmark").font(.system(size: 10, weight: .bold)).opacity(0.7)
                                    }
                                    .font(.footnote).foregroundStyle(Color.paper).padding(.horizontal, 13).frame(height: 34).background(Color.ink, in: .capsule).contentShape(.capsule)
                                }
                                .accessibilityLabel("Stop making a picture").transition(.scale(scale: 0.8).combined(with: .opacity))
                            } else { TuningChip(tuning: tuning).disabled(talk != nil).opacity(talk == nil ? 1 : 0.4).transition(.opacity) }
                            #if os(macOS)
                            chips.disabled(talk != nil).opacity(talk == nil ? 1 : 0.4).padding(.leading, 4)
                            Spacer(minLength: 0)
                            gauge
                            #else
                            Spacer(minLength: 0)
                            #endif
                            microphone
                            action
                        }
                        .padding(.leading, photos || talk != nil || draws != nil ? 4 : 10)
                    }
                } else {
                    HStack(alignment: .bottom, spacing: 0) {
                        left
                        field.padding(.vertical, 13).padding(.leading, photos || talk != nil ? 0 : 18)
                        microphone
                        action
                    }
                }
            }
            .buttonStyle(.plain)
        }
        .animation(.smooth(duration: 0.3), value: draft.images.count).animation(.smooth(duration: 0.25), value: talk?.state)
        .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 26))
        .padding(.horizontal, 12).padding(.bottom, 8).padding(.top, 6)
        .sensoryFeedback(.impact(weight: .light), trigger: sending)
        #if os(macOS)
        .overlay(alignment: .top) { Suggestions(helper: helper).padding(.horizontal, 12).alignmentGuide(.top) { $0[.bottom] } }
        .onAppear { attach() }
        .onChange(of: ObjectIdentifier(draft)) { was, _ in helper.detach(was); attach() }
        .onChange(of: [busy, disabled]) { attach() }
        .onDisappear { helper.detach(ObjectIdentifier(draft)) }
        #else
        .photosPicker(isPresented: $picking, selection: $picked, maxSelectionCount: max(1, Draft.mostImages - draft.images.count), matching: .images)
        .onChange(of: picked) { _, now in
            guard !now.isEmpty else { return }
            picked = []
            Task { for p in now { await phone.attempt { if let d = try await p.loadTransferable(type: Data.self) { try await draft.add(picture: d) } } } }
        }
        .fullScreenCover(isPresented: $camera) { CameraView { d in Task { await phone.attempt { try await draft.add(picture: d) } } }.ignoresSafeArea() }
        .sheet(isPresented: $files) {
            FilePicker(types: [.image, .text, .sourceCode, .json, .log]) { urls in
                files = false
                Task {
                    for u in urls {
                        await phone.attempt { try await draft.add(file: u) }
                        // Only the copy that iOS has made for the app.
                        if u.resolvingSymlinksInPath().path.hasPrefix(URL.temporaryDirectory.resolvingSymlinksInPath().path) { try? FileManager.default.removeItem(at: u) }
                    }
                }
            }
            .ignoresSafeArea()
        }
        .onChange(of: scene) { _, now in if now == .background { Task { await voice.end(into: draft) } } }
        #endif
        .onDisappear { Task { await voice.end(into: draft) } }
        // Locked: nothing of it is kept.
        .onChange(of: hosts.first?.known) { was, known in if guarded, was == true, known == false { voice.cancel() } }
        .task {
            guard talkAtOnce else { return }
            for _ in 0 ..< 50 where disabled { try? await Task.sleep(for: .milliseconds(100)) }
            if !disabled { voice.begin(hosts, into: draft) }
        }
    }

    /// One button that turns from one thing into the other.
    private var action: some View {
        let stops = busy && empty && stop != nil, off = !stops && (empty || disabled)
        return Button { if stops { stop?() } else { go() } } label: {
            Image(systemName: stops ? "stop.fill" : "arrow.up").font(stops ? .footnote.weight(.bold) : .body.weight(.bold))
                .contentTransition(.symbolEffect(.replace.downUp))
                .frame(width: 36, height: 36).background(Color.ink.opacity(off ? 0.12 : 1), in: .circle).foregroundStyle(off ? Color.ink.opacity(0.4) : Color.paper)
        }
        .animation(.smooth(duration: 0.25), value: stops).animation(.smooth(duration: 0.2), value: off)
        .accessibilityLabel(stops ? "Stop" : "Send").disabled(off).padding(6)
        #if os(iOS)
        .keyboardShortcut(.return, modifiers: .command)
        #else
        .help(stops ? "Stop (Esc)" : "Send (Return)")
        #endif
    }

    private var field: some View {
        @Bindable var draft = draft
        let hint = switch talk?.state {
        case nil: placeholder
        case .starting: "One moment"
        case .listening: "Listening"
        case .finishing: "Writing it down"
        }
        #if os(macOS)
        return Field(text: $draft.text, said: talk == nil ? nil : voice.said, hint: hint, helper: helper, draft: draft).accessibilityIdentifier("message")
        #else
        return TextField(hint, text: talk == nil ? $draft.text : .constant(joined(draft.text, voice.said)), axis: .vertical)
            .lineLimit(1 ... 7)
            .focused($focused)
            .disabled(talk != nil)
            .accessibilityIdentifier("message")
        #endif
    }

    @ViewBuilder private var left: some View {
        if talk != nil { round("Discard what was said", "xmark") { voice.cancel() } } else if photos || draws != nil { adder }
    }

    #if os(macOS)
    private var adder: some View {
        Menu {
            Button("Files and pictures", systemImage: "photo.on.rectangle") { helper.pickFiles() }
            SwiftUI.Section {
                Button("Mention a file", systemImage: "at") { helper.begin("@") }
                Button("Commands", systemImage: "command") { helper.begin("/") }
                Button("Run a shell command", systemImage: "terminal") { helper.begin("!") }
            }
        } label: { icon("plus") }
            .menuStyle(.button).menuIndicator(.hidden)
            .accessibilityLabel("Add to the message").help("Files, commands").disabled(disabled)
    }
    #else
    private var adder: some View {
        Menu {
            if photos {
                Button("Photos", systemImage: "photo.on.rectangle") { picking = true }
                if UIImagePickerController.isSourceTypeAvailable(.camera) { Button("Camera", systemImage: "camera") { camera = true } }
                Button("Files", systemImage: "folder") { files = true }
            }
            if let draws { SwiftUI.Section { Button("Make a picture", systemImage: "paintbrush") {
                draws.wrappedValue = true
                // Straight to writing: what it shall show.
                Task { try? await Task.sleep(for: .milliseconds(350)); focused = true }
            } } }
            if let tools { SwiftUI.Section { Toggle("Use tools", systemImage: "wrench.and.screwdriver", isOn: tools) } }
            if photos, UIPasteboard.general.hasImages {
                Button("Paste the picture", systemImage: "doc.on.clipboard") {
                    guard let d = UIPasteboard.general.image?.jpegData(compressionQuality: 0.95) else { return }
                    Task { await phone.attempt { try await draft.add(picture: d) } }
                }
            }
        } label: { icon("plus") }
            .accessibilityLabel("Add photos").disabled(disabled)
    }
    #endif

    private func icon(_ name: String) -> some View {
        Image(systemName: name).font(.title3).foregroundStyle(disabled ? .tertiary : .primary).frame(width: 44, height: 48).contentShape(.rect).hovers(.ink)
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
        // Taken at once: nothing that is written a moment later gets into it.
        guard talk != nil else { return hand() }
        // Sent while talking: that ends first.
        Task { if await voice.end(into: draft) { hand() } }
    }

    private func hand() {
        let m = Outgoing(text: draft.text.trimmingCharacters(in: .whitespacesAndNewlines), images: draft.images)
        guard !m.isEmpty else { return }
        (draft.text, draft.images) = ("", [])
        sending += 1
        Task { if await !send(m) { draft.putBack(m) } }
    }
}

#if os(iOS)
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
#endif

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
