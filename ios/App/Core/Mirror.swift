// This phone's copy of an open session (src/control/mirror.ts). Every entry is an object of its own, so that text that
// is being written draws one entry again and not the conversation.
import Foundation
import Observation
import SwiftUI

@Observable final class Entry: Identifiable {
    let id: String
    /// Never changes, so asking for it does not make a view wait for changes of the text.
    @ObservationIgnored let kind: Item.Kind
    /// Something an agent does, and not something that is said.
    var step: Bool { kind == .thinking || kind == .tool || kind == .server }
    private(set) var item: Item
    /// In UTF-16 units, as the computer counts.
    @ObservationIgnored private var length: Int

    init(_ item: Item) { (id, kind, self.item, length) = (item.id, item.kind, item, item.text.utf16.count) }

    func put(_ new: Item) {
        length = new.text.utf16.count
        if new != item { item = new }
    }

    func add(_ text: String, at: Int) -> Bool {
        guard at == length else { return false }
        length += text.utf16.count
        item.text += text
        return true
    }
}

@Observable final class SessionMirror {
    private(set) var state: SessionState
    /// Index of the first entry in the whole conversation; earlier ones are asked for.
    private(set) var start: Int
    private(set) var entries: [Entry]
    @ObservationIgnored private(set) var epoch: String

    init?(_ c: SessionChange) {
        guard case .snapshot(let epoch, let state, let start, let items) = c else { return nil }
        (self.epoch, self.state, self.start, entries) = (epoch, state, start, items.map(Entry.init))
    }

    /// False when the change does not fit: something was missed, and a new snapshot is needed.
    func apply(_ c: SessionChange) -> Bool {
        switch c {
        case .snapshot(let epoch, let state, let start, let items):
            if self.state != state { self.state = state }
            let same = epoch == self.epoch
            let kept = same && start >= self.start && start <= self.start + entries.count ? Array(entries.prefix(start - self.start)) : []
            let had = same ? Dictionary(entries.map { ($0.id, $0) }) { $1 } : [:]
            let now = items.map { i in
                guard let e = had[i.id] else { return Entry(i) }
                e.put(i)
                return e
            }
            self.epoch = epoch
            // What is on the screen already stays there: the connection was only made again.
            if entries.map(\.id) != (kept + now).map(\.id) || !same { entries = kept + now }
            self.start = start - kept.count
            return true
        case .state(let j):
            var s = state
            s.change(j)
            if s != state { state = s }
            return true
        case .view(let epoch, let put, let deltas):
            guard epoch == self.epoch else { return false }
            for p in put {
                if let e = entry(p.id) { e.put(p) } else { withAnimation(.smooth(duration: 0.3)) { entries.append(Entry(p)) } }
            }
            for d in deltas {
                guard let e = entry(d.id) else {
                    // An entry of a kind this version does not know.
                    continue
                }
                guard e.add(d.text, at: d.at) else { return false }
            }
            return true
        }
    }

    /// What changes is nearly always near the end.
    private func entry(_ id: String) -> Entry? { entries.last { $0.id == id } }

    func prepend(start: Int, items: [Item]) {
        let have = Set(entries.map(\.id))
        entries.insert(contentsOf: items.filter { !have.contains($0.id) }.map(Entry.init), at: 0)
        self.start = start
    }

    /// Lets go of the oldest entries of a long session; they can be asked for again.
    func trim(to n: Int) {
        guard entries.count > n * 2 else { return }
        start += entries.count - n
        entries.removeFirst(entries.count - n)
    }
}
