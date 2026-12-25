// The phone comes to this Mac: what `coding remote` does. The same background process, devices and files, whoever turned it on.
import AppKit
import CoreImage.CIFilterBuiltins
import SwiftUI

struct PhonePage: View {
    @Environment(Center.self) private var center
    @State private var job = Job()
    @State private var link: Link?
    @State private var ips = "*"
    @State private var code = ""
    @State private var joining = false
    @State private var secret: Shown?
    @State private var log: [JSON]?

    struct Link: Identifiable {
        let id = UUID()
        let url: String, until: Date
    }
    struct Shown: Identifiable {
        let id = UUID()
        let title: String, text: String, code: String
    }

    var body: some View {
        let h = center.host, r = h.phone
        Form {
            if r["set"].bool { there(r) } else { new }
            if job.running || !job.error.isEmpty { SwiftUI.Section { JobView(job: job) } }
        }
        .task { while !Task.isCancelled { await h.lookAtPhone(); try? await Task.sleep(for: .seconds(3)) } }
        .sheet(item: $link) { LinkSheet(link: $0) { link = nil } }
        .sheet(item: $secret) { s in
            VStack(alignment: .leading, spacing: 14) {
                Text(s.title).font(.headline)
                Text(s.text).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                Text(verbatim: s.code).font(.system(size: 12, design: .monospaced)).textSelection(.enabled).padding(12).frame(maxWidth: .infinity, alignment: .leading).background(Color.ink.opacity(0.06), in: .rect(cornerRadius: 10))
                HStack { Button("Copy") { copy(s.code) }; Spacer(); Button("Done") { secret = nil }.keyboardShortcut(.defaultAction) }
            }
            .padding(20).frame(width: 440)
        }
        .sheet(isPresented: Binding { log != nil } set: { if !$0 { log = nil } }) {
            VStack(spacing: 0) {
                List(Array((log ?? []).enumerated()), id: \.offset) { _, e in
                    HStack(alignment: .firstTextBaseline) { VStack(alignment: .leading, spacing: 1) { Text(verbatim: e["what"].string ?? ""); if let d = e["device"].string { Text(verbatim: d).font(.system(size: 11)).foregroundStyle(.secondary) } }; Spacer(); Text(Date(timeIntervalSince1970: (e["ts"].number ?? 0) / 1000).formatted(date: .abbreviated, time: .shortened)).foregroundStyle(.secondary).monospacedDigit() }
                }
                Divider()
                HStack { Spacer(); Button("Done") { log = nil }.keyboardShortcut(.defaultAction) }.padding(12)
            }
            .frame(width: 520, height: 420)
        }
    }

    // ---- set up already ------------------------------------------------------------------------------------------------------------

    @ViewBuilder private func there(_ r: JSON) -> some View {
        let on = r["on"].bool, up = r["connected"].bool
        SwiftUI.Section {
            Toggle(isOn: Binding { on } set: { job.run($0 ? "remoteOn" : "remoteOff") { look() } }) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Your phone can use this Mac")
                    Text(!on ? "Off: nothing can connect" : up ? "Connected as \"\(r["name"].string ?? "")\"" : r["error"].string.map { "Not connected: \($0)" } ?? (r["running"].bool ? "Connecting" : "The background process does not run. Turn this off and on")).font(.system(size: 11)).foregroundStyle(on && !up && r["error"].string != nil ? AnyShapeStyle(Color.bad) : AnyShapeStyle(.secondary))
                }
            }
            .disabled(job.running)
        } footer: { Note("It works also while this app is closed. A session that you start on the phone opens here when the app runs, and in a terminal otherwise.") }
        SwiftUI.Section("Devices") {
            let all = r["devices"].array
            if all.isEmpty { Text("None is linked yet.").foregroundStyle(.secondary) }
            ForEach(all, id: \.self["id"].string) { d in
                HStack {
                    VStack(alignment: .leading, spacing: 1) { Text(verbatim: d["name"].string ?? ""); Text("Linked \(ago(d["added"].number ?? 0)), used \(ago(d["seen"].number ?? 0))\(d["notify"].bool ? ", gets notifications" : "")").font(.system(size: 11)).foregroundStyle(.secondary) }
                    Spacer()
                    Sure(label: "Remove", question: "Remove \(d["name"].string ?? "")? It is cut off at once, and needs a new code to come back.", yes: "Remove") { Task { await center.attempt { try await center.host.request("remoteRevoke", ["id": d["id"]]) }; look() } }.controlSize(.small)
                }
            }
            Button("Link a phone…") { Task { if let l = await center.attempt({ try await center.host.request("remoteLink") }) { link = .init(url: l["url"].string ?? "", until: Date(timeIntervalSince1970: (l["expires"].number ?? 0) / 1000)) } } }.disabled(!on)
        }
        SwiftUI.Section {
            LabeledContent("Its page") { HStack { Text(verbatim: URL(string: r["site"].string ?? "")?.host() ?? "").foregroundStyle(.secondary); Button("Copy the address") { copy(r["site"].string ?? "") }.controlSize(.small) } }
            Written("Addresses that may open it", "* for any", value: r["ips"].string ?? "") { job.run("remoteIps", ["ips": .string($0)]) { look() } }.disabled(job.running)
        } header: { Text("The way in") } footer: { Note("The page is on your own Cloudflare account, at a secret address, and looks empty to everybody else. What goes back and forth is encrypted between the phone and this Mac. Every use needs Face ID or a fingerprint on the phone.") }
        SwiftUI.Section {
            Button(r["recovery"].bool ? "New recovery code…" : "Make a recovery code…") { Task { if let c = await center.attempt({ try await center.host.request("remoteRecovery") })?["code"].string { secret = .init(title: "Recovery code", text: "Keep it in your password manager: with it, a new phone can be linked from anywhere, once. Whoever has it can control this Mac. An earlier code no longer works.", code: c); look() } } }
            Button("Add another computer…") { Task { if let c = await center.attempt({ try await center.host.request("remoteInvite") })?["code"].string { secret = .init(title: "Another computer", text: "Run there: coding remote join\nIt asks for this code. Keep it to yourself.", code: c) } } }
            Button("Who connected…") { Task { log = await center.attempt { try await center.host.request("remoteLog") }?.array } }
        }
    }

    // ---- the first time ----------------------------------------------------------------------------------------------------------------

    @ViewBuilder private var new: some View {
        SwiftUI.Section {
            VStack(alignment: .leading, spacing: 8) {
                Text("Use the sessions of this Mac from your phone").font(.system(size: 15, weight: .semibold))
                Text("See them live, answer the agent, and start new ones, from anywhere. It needs a page of its own, which goes on a free Cloudflare account of yours; the browser opens for you to sign in. Nobody else can see what you do: it is encrypted between the phone and this Mac.").foregroundStyle(.secondary)
            }
            .padding(.vertical, 4)
            if !joining {
                TextField("Addresses that may open the page", text: $ips, prompt: Text("* for any"))
                Button("Set it up") { job.run("remoteSetup", ["ips": .string(ips)]) { look() } }.disabled(job.running || ips.trimmingCharacters(in: .whitespaces).isEmpty)
            } else {
                TextField("Code", text: $code, prompt: Text("From the other computer"))
                HStack { Button("Join") { job.run("remoteJoin", ["code": .string(code)]) { look() } }.disabled(job.running || code.isEmpty); Button("Back") { joining = false } }
            }
        } footer: { Note(joining ? "On the computer that is set up: Settings, Phone, Add another computer. Or in its terminal: coding remote invite." : "* lets every address in; the page still asks for a linked phone and a face or a finger. If yours is always the same, or a VPN gives you one, write it here.") }
        if !joining { SwiftUI.Section { Button("Another computer of mine is set up already…") { joining = true } } }
    }

    private func look() { Task { await center.host.lookAtPhone() } }
}

/// The code for a phone to scan. It closes by itself when a phone has used it.
private struct LinkSheet: View {
    @Environment(Center.self) private var center
    let link: PhonePage.Link
    let close: () -> Void
    @State private var before: Set<String>?

    private var devices: [JSON] { center.host.phone["devices"].array }
    private var new: JSON? { before.flatMap { b in devices.first { !b.contains($0["id"].string ?? "") } } }

    var body: some View {
        VStack(spacing: 16) {
            if let new {
                Image(systemName: "checkmark.circle.fill").font(.system(size: 44)).foregroundStyle(Color.good)
                Text("Linked: \(new["name"].string ?? "")").font(.headline)
                Button("Done", action: close).keyboardShortcut(.defaultAction)
            } else {
                Text("Scan this with your phone").font(.headline)
                TimelineView(.periodic(from: .now, by: 1)) { t in
                    let left = link.until.timeIntervalSince(t.date)
                    VStack(spacing: 12) {
                        ZStack {
                            if let q = Self.code(link.url) { Image(nsImage: q).interpolation(.none).resizable().scaledToFit().opacity(left > 0 ? 1 : 0.1) }
                            if left <= 0 { Text("This code has run out").font(.headline).foregroundStyle(.black) }
                        }
                        .frame(width: 280, height: 280).padding(14).background(.white, in: .rect(cornerRadius: 18)).accessibilityLabel("QR code")
                        Text(left > 0 ? "It works once, for \(duration(left))." : "Close this and make a new one.").foregroundStyle(.secondary).monospacedDigit()
                    }
                }
                Text("With the coding app: open it and tap \"Scan the code\". Without it: use the camera, open the page and follow it.").foregroundStyle(.secondary).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                HStack { Button("Copy the address instead") { copy(link.url) }; Spacer(); Button("Close", action: close).keyboardShortcut(.cancelAction) }
            }
        }
        .padding(22).frame(width: 380)
        .task {
            before = Set(devices.compactMap { $0["id"].string })
            while !Task.isCancelled { await center.host.lookAtPhone(); try? await Task.sleep(for: .seconds(1)) }
        }
    }

    static func code(_ s: String) -> NSImage? {
        let f = CIFilter.qrCodeGenerator()
        (f.message, f.correctionLevel) = (Data(s.utf8), "M")
        guard let i = f.outputImage?.transformed(by: .init(scaleX: 12, y: 12)), let c = CIContext().createCGImage(i, from: i.extent) else { return nil }
        return NSImage(cgImage: c, size: .zero)
    }
}
