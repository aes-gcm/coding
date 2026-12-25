// /rewind: back to before one of one's messages, with the conversation, the files, or both.
import SwiftUI

struct GoBack: View {
    @Environment(Center.self) private var center
    @Environment(\.dismiss) private var dismiss
    let desk: Desk
    let start: String?
    @State private var points: [JSON]?
    @State private var chosen: String?
    @State private var going = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Go back to before a message").font(.headline)
                Text("What was said since then is taken out of the chat. Files that the agent changed since then can be put back too; what commands changed cannot.").font(.subheadline).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            .padding(20)
            Divider()
            Group {
                if let points {
                    if points.isEmpty { Text("There is no message to go back to yet.").foregroundStyle(.secondary).frame(maxWidth: .infinity, maxHeight: .infinity) } else {
                        ScrollViewReader { r in
                            ScrollView { LazyVStack(spacing: 2) { ForEach(points, id: \.self["id"].string) { row($0).id($0["id"].string) } }.padding(10) }
                                .onAppear { r.scrollTo(chosen, anchor: .center) }
                        }
                    }
                } else { ProgressView().controlSize(.small).frame(maxWidth: .infinity, maxHeight: .infinity) }
            }
            .frame(height: 300)
            Divider()
            let files = points?.first { $0["id"].string == chosen }?["files"].int ?? 0
            HStack(spacing: 10) {
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
                Spacer()
                if files > 0 {
                    Button("Only the Files") { go(code: true, talk: false) }
                    Button("Only the Conversation") { go(code: false, talk: true) }
                }
                Button(files > 0 ? "Conversation and \(files) \(files == 1 ? "File" : "Files")" : "Go Back") { go(code: files > 0, talk: true) }.keyboardShortcut(.defaultAction)
            }
            .disabled(going).padding(16)
        }
        .frame(width: 560)
        .task { await look() }
    }

    private func row(_ p: JSON) -> some View {
        let id = p["id"].string, n = p["files"].int ?? 0
        return Button { chosen = id } label: {
            HStack(spacing: 12) {
                Text(verbatim: (p["text"].string ?? "").replacingOccurrences(of: "\n", with: " ")).lineLimit(2).multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                VStack(alignment: .trailing, spacing: 1) {
                    Text(ago(p["ts"].number ?? 0))
                    if n > 0 { Text("\(n) \(n == 1 ? "file" : "files") since") }
                }
                .font(.caption).foregroundStyle(.secondary)
            }
            .font(.callout).padding(.horizontal, 10).padding(.vertical, 8).background(Color.ink.opacity(id == chosen ? 0.12 : 0), in: .rect(cornerRadius: 10)).contentShape(.rect).hovers()
        }
        .buttonStyle(.plain).accessibilityAddTraits(id == chosen ? .isSelected : [])
    }

    private func look() async {
        // A saved chat is opened for it.
        if case .chat = desk.talk.place { guard await desk.talk.open() else { return dismiss() } }
        guard let sid = desk.talk.sid, let r = await center.attempt({ try await center.host.session(sid, "rewindPoints") }) else { return dismiss() }
        chosen = r.array.contains { $0["id"].string == start } ? start : r.array.last?["id"].string
        points = r.array.reversed()
    }

    private func go(code: Bool, talk: Bool) {
        guard let sid = desk.talk.sid, let chosen else { return }
        going = true
        Task {
            defer { going = false }
            guard let r = await center.attempt({ try await center.host.session(sid, "rewind", ["id": .string(chosen), "code": .bool(code), "conversation": .bool(talk)]) }) else { return }
            dismiss()
            // The message is there to be written anew.
            let d = center.draft(desk.talk.draftId)
            if talk, d.isEmpty, let t = r["prompt"].string { d.text = t }
            let n = r["restored"].array.count
            center.say([talk ? "The conversation is back where it was" : "", code ? "\(n) \(n == 1 ? "file was" : "files were") put back" : ""].filter { !$0.isEmpty }.joined(separator: ", "))
            desk.helper.focus()
        }
    }
}
