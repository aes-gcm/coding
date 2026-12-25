// What is decided without a screen: what is said about a computer, how chats are grouped, how paths are written. The
// same rules as in web/src/logic.ts.
import Foundation

nonisolated struct ComputerStatus: Equatable { var text: String, needs = 0, on = false }

#if os(iOS)
extension Host {
    /// A few words, always of the same kind and in the same place, so that nothing moves when they change.
    var status: ComputerStatus {
        switch phase {
        case .off: return .init(text: "Off or asleep")
        case .locked: return .init(text: "Locked")
        case .refused: return .init(text: "Not linked")
        case .blocked where !known || slow: return .init(text: "No access")
        case .offline where !known || slow: return .init(text: "No internet")
        case .connecting where !known || slow: return .init(text: "Connecting")
        default: return Self.status(of: sessions)
        }
    }

    nonisolated static func status(of sessions: [SessionSummary]) -> ComputerStatus {
        let needs = sessions.count { !$0.asks.isEmpty }, busy = sessions.count { $0.busy }
        let text = needs == 1 ? "Needs you" : needs > 1 ? "\(needs) need you" : busy > 0 ? "\(busy) working" : sessions.isEmpty ? "On" : "\(sessions.count) open"
        return .init(text: text, needs: needs, on: true)
    }
}
#endif

nonisolated struct Day: Identifiable, Equatable {
    let id: String
    var chats: [ChatSummary]
}

private nonisolated let british = Locale(identifier: "en_GB")

/// Chats by day: today, yesterday, the week before, then by month. They come newest first.
nonisolated func byDay(_ chats: [ChatSummary], now: Date = .now, calendar: Calendar = .current) -> [Day] {
    let today = calendar.startOfDay(for: now)
    func back(_ days: Int) -> Date { calendar.date(byAdding: .day, value: -days, to: today)! }
    var out: [Day] = []
    for c in chats {
        let d = Date(timeIntervalSince1970: c.updated / 1000)
        let month = Date.FormatStyle(locale: british, calendar: calendar, timeZone: calendar.timeZone).month(.wide)
        let name = d >= today ? "Today" : d >= back(1) ? "Yesterday" : d >= back(7) ? "Previous 7 days"
            : d.formatted(calendar.isDate(d, equalTo: now, toGranularity: .year) ? month : month.year())
        if out.last?.id == name { out[out.count - 1].chats.append(c) } else { out.append(Day(id: name, chats: [c])) }
    }
    return out
}

/// When a chat was last used. Not "5m ago": that would change while being read.
nonisolated func when(_ ms: Double, now: Date = .now, calendar: Calendar = .current) -> String {
    let d = Date(timeIntervalSince1970: ms / 1000), today = calendar.startOfDay(for: now)
    if d >= calendar.date(byAdding: .day, value: -1, to: today)! { return d.formatted(date: .omitted, time: .shortened) }
    let f = Date.FormatStyle(locale: british, calendar: calendar, timeZone: calendar.timeZone)
    return d.formatted(d >= calendar.date(byAdding: .day, value: -7, to: today)! ? f.weekday(.abbreviated) : f.day().month(.abbreviated))
}

nonisolated func ago(_ ms: Double, now: Date = .now) -> String {
    let s = now.timeIntervalSince1970 - ms / 1000
    return s < 60 ? "just now" : s < 3600 ? "\(Int(s / 60)) min ago" : s < 86400 ? "\(Int(s / 3600)) h ago"
        : "on \(Date(timeIntervalSince1970: ms / 1000).formatted(Date.FormatStyle(locale: british).day().month(.abbreviated)))"
}

nonisolated func duration(_ seconds: Double) -> String {
    let s = Int(max(0, seconds).rounded())
    return s < 60 ? "\(s)s" : s < 3600 ? "\(s / 60)m \(s % 60)s" : "\(s / 3600)h \(s % 3600 / 60)m"
}

/// The newest chats asked again, put in front of the older ones that were loaded before.
nonisolated func refreshed(_ old: [ChatSummary], _ page: [ChatSummary], total: Int) -> [ChatSummary] {
    guard let last = page.last, page.count < total else { return page }
    let have = Set(page.map(\.id))
    return page + old.filter { !have.contains($0.id) && $0.updated <= last.updated }
}

nonisolated func extended(_ old: [ChatSummary], _ page: [ChatSummary]) -> [ChatSummary] {
    let have = Set(old.map(\.id))
    return old + page.filter { !have.contains($0.id) }
}

// ---- paths, of macOS, Linux and Windows ----------------------------------------------------

private nonisolated func parts(_ p: String) -> [Substring] { p.split { $0 == "/" || $0 == "\\" } }

/// The last two parts of a path; a user's own folder by name.
nonisolated func shortPath(_ p: String) -> String {
    if p.wholeMatch(of: /(\/(Users|home)\/[^\/]+|[A-Za-z]:\\Users\\[^\\]+)[\\\/]?/) != nil { return "Home folder" }
    let s = parts(p).suffix(2).joined(separator: "/")
    return s.isEmpty ? p : s
}

/// ~ for the home folder.
nonisolated func nicePath(_ p: String, home: String? = nil) -> String {
    guard let home, !home.isEmpty, p == home || p.hasPrefix(home + "/") || p.hasPrefix(home + "\\") else { return p }
    return "~" + p.dropFirst(home.count)
}

/// The last part of a path, or the whole of a root such as / or C:\
nonisolated func folderName(_ p: String, home: String? = nil) -> String {
    p == home ? "Home folder" : parts(p).last.map(String.init) ?? p
}

nonisolated func inside(_ folder: String, _ name: String) -> String {
    let sep = folder.contains("\\") ? "\\" : "/"
    return folder.hasSuffix(sep) ? folder + name : folder + sep + name
}

/// What was written and what is being said, as one text.
nonisolated func joined(_ written: String, _ said: String) -> String {
    said.isEmpty ? written : written.isEmpty || written.last!.isWhitespace ? written + said : "\(written) \(said)"
}
