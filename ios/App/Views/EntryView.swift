// One entry of a coding session.
import SwiftUI

struct EntryView: View {
    let entry: Entry
    let talk: Talk

    // Thoughts above it fold up first.
    var body: some View { content(entry.item).transition(.opacity.animation(.easeOut(duration: 0.25).delay(0.15))) }

    @ViewBuilder private func content(_ i: Item) -> some View {
        switch i.kind {
        case .user: UserEntry(item: i, talk: talk)
        case .assistant: Flow(i.text, live: i.live) { MarkdownView(text: $0).equatable() }.copyable(i.text)
        // Steps have a card of their own (Steps.swift).
        case .thinking, .tool, .server: EmptyView()
        case .notice: Text(i.text).font(.subheadline).foregroundStyle(i.level == "error" ? AnyShapeStyle(Color.bad) : AnyShapeStyle(HierarchicalShapeStyle.secondary))
        case .compact: Rule(text: i.text)
        case .turn: if i.interrupted || i.error != nil || (i.ms ?? 0) > 5000 { TurnEnd(item: i) }
        }
    }
}

private struct Rule: View {
    let text: String
    var body: some View {
        HStack(spacing: 10) {
            Rectangle().fill(Color.hairline).frame(height: 1)
            Text(text).font(.footnote).foregroundStyle(.secondary).fixedSize()
            Rectangle().fill(Color.hairline).frame(height: 1)
        }
    }
}

private struct TurnEnd: View {
    let item: Item
    var body: some View {
        let how = item.interrupted ? "Stopped after" : item.error != nil ? "Failed after" : "Worked for"
        VStack(alignment: .leading, spacing: 4) {
            Text("\(how) \(duration((item.ms ?? 0) / 1000))").foregroundStyle(.secondary)
            if let e = item.error { Text(e).foregroundStyle(Color.bad) }
        }
        .font(.footnote)
    }
}

private struct UserEntry: View {
    let item: Item
    let talk: Talk
    @State var detail: Detail?
    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            if !item.mine { Text("From another session").font(.footnote).foregroundStyle(.secondary) }
            Bubble(text: detail?.text ?? item.text, images: detail?.images.compactMap { UIImage(data: $0) } ?? []).copyable(detail?.text ?? item.text, message: item.message)
            if detail == nil, item.images > 0 || item.more {
                Button(item.images == 0 ? "Show all" : item.images == 1 ? "Show the picture" : "Show \(item.images) pictures") { Task { detail = await Phone.shared.attempt { try await talk.detail(item.id) } } }
                    .font(.subheadline.weight(.semibold)).buttonStyle(.plain).frame(minHeight: 32).hovers(.dim)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
}
