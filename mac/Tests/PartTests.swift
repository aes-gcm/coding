import AppKit
import Foundation
import Testing
@testable import coding

@MainActor @Suite struct PartTests {
    @Test func commandsAreFoundByAllTheirNames() {
        #expect(Command.find("model")?.name == "model" && Command.find("CLEAR")?.name == "new" && Command.find("undo")?.name == "rewind" && Command.find("q")?.name == "exit")
        #expect(Command.find("nothing") == nil)
        let names = Command.all.flatMap { [$0.name] + $0.also }
        #expect(Set(names).count == names.count, "no name means two things")
    }

    @Test func noticesSayWhatMattersAndNothingAboutQuickAnswers() {
        #expect(Notices.words(["kind": "done", "ms": 2000, "title": "T", "text": "x"]) == nil)
        let done = Notices.words(["kind": "done", "ms": 60000, "title": "Cart", "text": "It is **right** now.\n\nMore"])
        #expect(done?.title == "Cart" && done?.text == "Finished: It is right now. More")
        #expect(Notices.words(["kind": "ask", "what": "permission", "title": "New chat", "text": "rm -rf x"])! == ("coding", "Needs your permission: rm -rf x"))
        #expect(Notices.words(["kind": "something new"]) == nil)
    }

    /// The coding inside of the app, or the installed one when that is newer.
    @Test func theNewerCodingIsUsed() throws {
        let dir = URL.temporaryDirectory.appending(path: "coding-which-\(UUID().uuidString)"), own = dir.appending(path: "own"), there = dir.appending(path: "there")
        defer { try? FileManager.default.removeItem(at: dir) }
        func put(_ u: URL, _ s: String, run: Bool = false) throws {
            try FileManager.default.createDirectory(at: u.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data(s.utf8).write(to: u)
            if run { try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: u.path) }
        }
        let had = ProcessInfo.processInfo.environment["CODING_ENGINE"]
        unsetenv("CODING_ENGINE")
        defer { if let had { setenv("CODING_ENGINE", had, 1) } }
        #expect(throws: Failure.self) { try EngineProcess.argv(own: own, installed: there) }
        try put(own.appending(path: "node/bin/node"), "", run: true)
        try put(own.appending(path: "coding/bin/coding.js"), "")
        try put(own.appending(path: "coding/package.json"), #"{"version":"0.9.0"}"#)
        let mine = own.appending(path: "coding/bin/coding.js").path, theirs = there.appending(path: "bin/coding.js").path
        #expect(try EngineProcess.argv(own: own, installed: there).last == mine)
        try put(there.appending(path: "bin/coding.js"), "")
        for (v, which) in [("0.10.0\n", theirs), ("0.9.0", mine), ("0.8.9", mine), ("rubbish", mine)] {
            try put(there.appending(path: "current"), v)
            #expect(try EngineProcess.argv(own: own, installed: there).last == which, "\(v)")
        }
    }

    @Test func theFieldGrowsWithItsText() {
        let v = MessageText(usingTextLayoutManager: false)
        v.font = .systemFont(ofSize: 14)
        let one = v.high(for: 300, most: 12)
        v.string = String(repeating: "word ", count: 60)
        let some = v.high(for: 300, most: 12)
        v.string = String(repeating: "word ", count: 6000)
        #expect(one < 30 && some > one * 3 && v.high(for: 300, most: 12) < one * 12)
    }

    @Test func textSizesStayWithinTheirSteps() {
        let was = TextSize.shared.step
        defer { TextSize.shared.set(was) }
        TextSize.shared.set(0)
        let usual = TextSize.points(14)
        TextSize.shared.set(99)
        #expect(TextSize.shared.step == TextSize.steps.upperBound && TextSize.points(14) > usual)
    }
}
