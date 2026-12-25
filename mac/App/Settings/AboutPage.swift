// The version, updates, the command for the terminal, and whether everything is there.
import AppKit
import SwiftUI

struct AboutPage: View {
    @Environment(Center.self) private var center
    @State private var about: JSON = .null
    @State private var checks: [JSON] = []
    @State private var update = Job()
    @State private var command = Job()

    var body: some View {
        let h = center.host
        Form {
            SwiftUI.Section {
                HStack(spacing: 16) {
                    Mark(size: 4)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("coding").font(.system(size: 17, weight: .bold))
                        Text("Agent \(h.version), window \(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")").foregroundStyle(.secondary)
                    }
                }
                .padding(.vertical, 6)
            }
            SwiftUI.Section("Updates") {
                Toggle("Install new versions of the agent by themselves", isOn: h.flag("autoUpdate"))
                Button("Look for a new version now") { update.run("update") { look() } }.disabled(update.running)
                JobView(job: update)
                if let v = h.updated { HStack { Text("\(v) is installed. New sessions use it."); Spacer(); Button("Use it for everything now") { center.host.renew() } } }
            } footer: { Note("They are the signed releases that the terminal gets too. The window itself comes with a new copy of this app.") }
            SwiftUI.Section("Terminal") {
                if let c = about["command"]["path"].string { LabeledContent("The command coding", value: nicePath(c, home: h.home)) } else {
                    Button("Add the command coding to the terminal") { command.run("addCommand") { look() } }.disabled(command.running || about.isNull)
                }
                JobView(job: command)
            } footer: { Note("The terminal and this app share everything in \(nicePath(h.settings.home, home: h.home)): settings, models, keys, chats. A chat begun in one goes on in the other.") }
            SwiftUI.Section("Files") {
                Button("Open settings.json") { NSWorkspace.shared.open(URL(filePath: h.settings.file)) }
                Button("Show the folder in the Finder") { NSWorkspace.shared.selectFile(nil, inFileViewerRootedAtPath: h.settings.home) }
                ForEach(h.settings.j["warnings"].strings, id: \.self) { Text($0).foregroundStyle(Color.bad) }
            } footer: { Note("Hooks, rules for permissions, headers of MCP servers and variables of the environment are set there by hand. A change holds at once.") }
            SwiftUI.Section("Check") {
                ForEach(checks, id: \.self["name"].string) { c in
                    LabeledContent { Text(verbatim: c["about"].string ?? "").foregroundStyle(.secondary) } label: { Label { Text(c["name"].string ?? "") } icon: { Image(systemName: c["ok"].bool ? "checkmark" : "xmark").foregroundStyle(c["ok"].bool ? Color.good : Color.bad) } }
                }
            }
            SwiftUI.Section { Button("The work of others in it") { if let u = Bundle.main.resourceURL?.appending(path: "coding/LICENSES-OF-OTHERS.txt") { NSWorkspace.shared.open(u) } }; SwiftUI.Link("coding on GitHub", destination: URL(string: "https://github.com/aes-gcm/coding")!) }
        }
        .task {
            look()
            checks = (try? await h.request("doctor"))?.array ?? []
        }
    }
    private func look() { Task { about = (try? await center.host.request("about")) ?? .null } }
}
