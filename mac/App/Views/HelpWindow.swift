// The commands of the message field and the keys.
import SwiftUI

struct HelpWindow: View {
    private static let keys = [
        ("Return", "Send. While the agent works, the message waits for its next step"), ("⇧Return", "New line"), ("Esc", "Stop the agent. Twice: clear the field, or go back when it is empty"), ("⇧Tab", "Change what it may do without asking"),
        ("/", "Commands"), ("@", "Mention a file or a folder"), ("!", "Run a command of your own; the agent sees what comes of it"), ("↑ ↓", "What you wrote before"), ("⌃R", "Search what you wrote before"), ("Hold Space", "Talk, when voice is on (Settings, Voice)"),
        ("⌘N", "New session"), ("⌘O", "Open a folder"), ("⌘T", "New tab"), ("⌥⌘N", "New window"), ("⌘F", "Search chats"), ("⌘1 to ⌘9", "Open sessions"), ("⌘I", "Everything about the session"), ("⇧⌘D", "Changes in the folder"),
        ("⇧⌘M", "Change the model"), ("⌘↩", "Interrupt and send what waits"), ("⌘Y", "Allow what it asks for"), ("⌘B", "Move the running command to the background"), ("⌘D", "Talk"), ("⌥⌘Z", "Go back to an earlier message"), ("⇧⌘C", "Copy the last answer"), ("⌘+ ⌘- ⌘0", "Size of the text"),
    ]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 26) {
                part("Keys", Self.keys)
                part("Commands in the message field", Command.all.map { ("/\($0.name)" + ($0.args.isEmpty ? "" : " \($0.args)"), $0.about) })
                Text("Your own commands are Markdown files in .coding/commands of a project or in ~/.coding/commands. The terminal has the same ones.").font(.subheadline).foregroundStyle(.secondary)
            }
            .padding(26).frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
        }
        .background(Color.paper).frame(minWidth: 480, minHeight: 400)
    }

    private func part(_ name: String, _ all: [(String, String)]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(name).font(.headline)
            Grid(alignment: .topLeading, horizontalSpacing: 20, verticalSpacing: 7) {
                ForEach(all, id: \.0) { k, v in
                    GridRow {
                        Text(verbatim: k).font(.system(.subheadline, design: .monospaced)).frame(width: 190, alignment: .leading)
                        Text(v).font(.subheadline).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
    }
}
