// Linking a computer: scan the code it shows, or paste its address; then Face ID.
@preconcurrency import AVFoundation
import SwiftUI

struct LinkScreen: View {
    var body: some View { LinkView(first: false).background(Color.paper).navigationTitle("Add a computer").navigationBarTitleDisplayMode(.inline) }
}

struct LinkView: View {
    @Environment(Phone.self) private var phone
    let first: Bool
    @State var link: Link?
    @State var scanning = false
    @State var busy = false

    var body: some View {
        VStack(spacing: 0) {
            Spacer()
            Mark(size: 8).padding(.bottom, 32)
            VStack(spacing: 10) {
                Text(link != nil ? "Link this phone" : first ? "Your computers, from here" : "Link another computer").font(.title2.bold())
                if link != nil {
                    Text("It can use your computer from now on. Face ID protects it.").foregroundStyle(.secondary)
                } else {
                    Text("Run this on the computer, then scan the code it shows.").foregroundStyle(.secondary)
                    Text("coding remote link").font(.system(.subheadline, design: .monospaced)).padding(.horizontal, 14).padding(.vertical, 9).background(Color.card, in: .capsule)
                }
                if !phone.error.isEmpty { Text(phone.error).font(.subheadline).foregroundStyle(Color.bad).padding(.top, 6) }
            }
            .multilineTextAlignment(.center)
            Spacer()
            VStack(spacing: 10) {
                if let link {
                    Button { go(link) } label: { if busy { ProgressView().tint(.paper) } else { Text("Link with Face ID") } }.buttonStyle(MainButton()).disabled(busy)
                    Button("Cancel") { self.link = nil }.buttonStyle(MainButton(quiet: true)).disabled(busy)
                } else {
                    Button("Scan the code") { scanning = true }.buttonStyle(MainButton())
                    Button("Paste the address") {
                        phone.error = ""
                        if let l = Link(clipboard()) { link = l } else { phone.say("There is no address of a computer in the clipboard") }
                    }
                    .buttonStyle(MainButton(quiet: true))
                    Text("On a device that is linked already: Settings, the computer, Link another device.").font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center).padding(.top, 4)
                }
            }
            .padding(.bottom, 16)
        }
        .padding(.horizontal, 28).frame(maxWidth: 460).frame(maxWidth: .infinity)
        .animation(.snappy, value: link)
        .sheet(isPresented: $scanning) {
            Scanner { l in
                scanning = false
                phone.error = ""
                link = l
            }
        }
        .onDisappear { phone.error = "" }
    }

    private func clipboard() -> String {
        #if DEBUG
        // Tests: iOS asks before it hands out the clipboard, and stops everything until that is answered.
        if let s = ProcessInfo.processInfo.environment["CODING_PASTE"] { return s.split(separator: "\n").map(String.init)[phone.hosts.count] }
        #endif
        return UIPasteboard.general.string ?? ""
    }

    private func go(_ l: Link) {
        busy = true
        Task {
            if await !phone.link(l) { link = nil }
            busy = false
        }
    }
}

private struct Scanner: View {
    @Environment(\.dismiss) private var dismiss
    let found: (Link) -> Void
    @State var allowed: Bool?
    @State var other = false

    var body: some View {
        NavigationStack {
            VStack(spacing: 18) {
                if allowed == false {
                    Notice(icon: "camera", title: "The camera is not allowed", text: "Allow it for coding in the settings of this phone, or paste the address instead.") {
                        Button("Open Settings") { if let u = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(u) } }.buttonStyle(MainButton()).frame(maxWidth: 220)
                    }
                } else {
                    ZStack { if allowed == true { Camera { text in if let l = Link(text) { found(l) } else { other = true } } } }
                        .frame(maxWidth: .infinity).aspectRatio(1, contentMode: .fit).background(Color.card).clipShape(.rect(cornerRadius: 28))
                    Text(other ? "That is not the code of: coding remote link" : "Hold the phone so that the whole code is in the picture.").font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
                    Spacer()
                }
            }
            .padding(20)
            .navigationTitle("Scan the code").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } } }
        }
        .task { allowed = await AVCaptureDevice.requestAccess(for: .video) }
    }
}

private struct Camera: UIViewRepresentable {
    let onText: (String) -> Void

    func makeUIView(context: Context) -> Preview {
        let v = Preview()
        v.onText = onText
        v.start()
        return v
    }
    func updateUIView(_ v: Preview, context: Context) { v.onText = onText }
    static func dismantleUIView(_ v: Preview, coordinator: ()) { v.stop() }

    final class Preview: UIView, @preconcurrency AVCaptureMetadataOutputObjectsDelegate {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var onText: (String) -> Void = { _ in }
        private nonisolated(unsafe) let session = AVCaptureSession()
        private let queue = DispatchQueue(label: "camera")

        func start() {
            guard let d = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back), let i = try? AVCaptureDeviceInput(device: d), session.canAddInput(i) else { return }
            let o = AVCaptureMetadataOutput()
            session.addInput(i)
            guard session.canAddOutput(o) else { return }
            session.addOutput(o)
            o.setMetadataObjectsDelegate(self, queue: .main)
            o.metadataObjectTypes = [.qr]
            // A dense code on a screen, held close.
            if (try? d.lockForConfiguration()) != nil {
                if d.isAutoFocusRangeRestrictionSupported { d.autoFocusRangeRestriction = .near }
                d.unlockForConfiguration()
            }
            let l = layer as! AVCaptureVideoPreviewLayer
            l.session = session
            l.videoGravity = .resizeAspectFill
            queue.async { [session] in session.startRunning() }
        }

        func stop() { queue.async { [session] in session.stopRunning() } }

        func metadataOutput(_: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from _: AVCaptureConnection) {
            if let s = objects.lazy.compactMap({ ($0 as? AVMetadataMachineReadableCodeObject)?.stringValue }).first { onText(s) }
        }
    }
}
