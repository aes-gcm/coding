// The way of a user through a window, with a real engine and sessions in processes of their own. Only the model is not one
// (model.mjs). mac/test.sh gives all of it a place of its own. One after the other: each goes on where the last one ended.
import AppKit
import Foundation
import Testing
@testable import coding

private struct TimedOut: Error { let what: String }

@MainActor @Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["CODING_TEST_MODEL"] != nil)) struct WindowTests {
    private var center: Center { .shared }
    private var host: coding.Host { center.host }
    private static let env = ProcessInfo.processInfo.environment
    private var work: String { Self.env["CODING_TEST_WORK"]! }
    private var file: URL { URL(filePath: work).appending(path: "cart.js") }
    private var settings: URL { URL(filePath: Self.env["CODING_HOME"]!).appending(path: "settings.json") }
    private var desk: Desk { center.front! }

    /// What comes after something that went wrong says nothing.
    private static var broken = false

    private func until(_ what: String, seconds: Double = 15, _ f: () throws -> Bool) async throws {
        guard !Self.broken else { throw TimedOut(what: "an earlier one failed") }
        let end = Date.now.addingTimeInterval(seconds)
        while try !f() {
            guard Date.now < end else { Self.broken = true; throw TimedOut(what: "\(what); \(host.phase) \(host.error) \(center.toast) busy=\(desk.talk.state?.busy == true) draft=\(center.draft(desk.talk.draftId).text) field=\(desk.helper.view?.string ?? "none") fields=\(fields) \(desk.talk.entries.map { "\($0.kind): \($0.item.text)" })") }
            try await Task.sleep(for: .milliseconds(20))
        }
    }

    /// Every field in the window, to see what is wrong.
    private var fields: [String] {
        func all(_ v: NSView) -> [MessageText] { (v as? MessageText).map { [$0] } ?? [] + v.subviews.flatMap(all) }
        return NSApp.windows.flatMap { w in w.contentView.map(all)?.map { "\(w.title) \(w.isVisible) \($0.string) helper=\($0.helper != nil) same=\($0.helper === desk.helper) usual=\($0.draft === center.draft(desk.talk.draftId)) known=\(desk.helper.fields.allObjects.count)" } ?? [] } + ["now \(desk.talk.draftId)"]
    }

    private func press(_ code: UInt16, _ s: String = "", _ m: NSEvent.ModifierFlags = []) throws {
        let v = try #require(desk.helper.view), e = try #require(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: m, timestamp: 0, windowNumber: v.window?.windowNumber ?? 0, context: nil, characters: s, charactersIgnoringModifiers: s, isARepeat: false, keyCode: code))
        v.keyDown(with: e)
    }
    private func type(_ s: String) async throws {
        // A new conversation, and a question, bring a new field.
        try await until("the field") { desk.helper.view?.window != nil && desk.helper.view?.isEditable == true }
        try await Task.sleep(for: .milliseconds(60))
        desk.helper.view!.type(s)
    }
    private func say(_ s: String) async throws {
        try await type(s)
        try press(36, "\r")
    }
    private var words: [String] { desk.talk.entries.filter { $0.kind == .assistant }.map(\.item.text) }

    @Test func a1_nothingIsSetUp_andAProviderIsAdded() async throws {
        try await until("a window") { center.front != nil }
        host.start()
        try await until("the engine") { host.phase == .ready }
        #expect(host.fresh)
        let r = try await host.request("addProvider", ["name": "Test", "format": "chat", "address": .string(Self.env["CODING_TEST_MODEL"]!), "apiKey": "k-0"])
        let key = try #require(r["key"].string)
        let listed = try await host.request("providerModels", ["key": .string(key)])
        #expect(listed["models"].array.compactMap { $0["id"].string } == ["fast-1", "smart-2"])
        try await host.request("addModels", ["key": .string(key), "ids": ["fast-1", "smart-2"]])
        try await until("the models") { host.settings.models.count == 2 }
        #expect(!host.fresh && host.settings.model != nil)
        // The key is never shown whole, only its end.
        #expect(host.settings.providers.first?.key.state == "set")
        host.set("titles.enabled", .bool(false))
        // Only here, and with the rights of a secret.
        #expect((try FileManager.default.attributesOfItem(atPath: settings.path)[.posixPermissions] as? Int ?? 0) & 0o077 == 0)
    }

    @Test func a2_aTaskInAFolder_withAPermission() async throws {
        try Data("export const total = (sum) => sum * 2;\n".utf8).write(to: file)
        center.open(folder: work)
        #expect(desk.talk.isNew && desk.talk.startFolder == work)
        desk.set(mode: "ask")
        try await say("Fix the total")
        try await until("the question") { desk.talk.ask != nil }
        #expect(desk.talk.state?.mode == "ask" && desk.talk.sid != nil && host.sessions.first?.inWindow == true)
        #expect(try String(contentsOf: file, encoding: .utf8).contains("sum * 2"), "nothing is changed before the answer")
        let a = try #require(desk.talk.ask)
        guard case .permission = a.body else { Issue.record("not a permission"); return }
        #expect(await desk.talk.answer(a, ["action": "allow"]))
        try await until("the end") { desk.talk.state?.busy == false && words.last?.contains("right") == true }
        #expect(try String(contentsOf: file, encoding: .utf8) == "export const total = (sum) => sum;\n")
        let steps = Passage.all(desk.talk.entries).filter(\.steps).flatMap(\.entries).compactMap(\.item.tool)
        #expect(steps.map(\.kind) == [.read, .edit] && steps.last?.failed == false)
        #expect(desk.lastAnswer == "The total is **right** now.")
        desk.set(mode: "auto")
        try await until("the mode") { desk.mode == "auto" }
    }

    @Test func a3_whatIsWrittenMeanwhileWaits_andEscStops() async throws {
        try await say("Count slowly")
        try await until("the command") { desk.talk.state?.busy == true && desk.talk.entries.last?.item.tool?.kind == .command }
        try await say("And now?")
        try await until("the queue") { desk.talk.state?.queued == ["And now?"] }
        // Arrow up in the empty field takes it back.
        try press(126)
        try await until("the words back") { desk.talk.state?.queued.isEmpty == true && center.draft(desk.talk.draftId).text == "And now?" }
        try press(53, "\u{1b}")
        try await until("the stop") { desk.talk.state?.busy == false }
        #expect(!words.contains("Counted."))
        // Twice, when nothing runs: the field is empty again, but not lost.
        try press(53, "\u{1b}")
        try press(53, "\u{1b}")
        #expect(center.draft(desk.talk.draftId).text.isEmpty)
        try press(126)
        try await until("what was written before") { center.draft(desk.talk.draftId).text == "And now?" }
        try press(125)
        try await until("the empty field") { center.draft(desk.talk.draftId).text.isEmpty }
    }

    @Test func a4_aQuestion() async throws {
        try await say("Which one?")
        try await until("the question") { desk.talk.ask != nil }
        let a = try #require(desk.talk.ask)
        guard case .questions = a.body else { Issue.record("not a question"); return }
        // In one's own words, in the field below it.
        try await say("SQLite, please")
        try await until("the end") { desk.talk.ask == nil && desk.talk.state?.busy == false && words.last == "I take that one." }
    }

    @Test func a5_aCommandOfOnesOwn_andFilesByName() async throws {
        try await say("!echo from-the-user")
        try await until("its output") { desk.talk.entries.contains { $0.item.tool?.title.contains("from-the-user") == true || $0.item.text.contains("from-the-user") } && desk.talk.state?.shell != true }
        try await type("look at @ca")
        try await until("the files") { desk.helper.items.map(\.text).contains("cart.js") }
        try press(36, "\r")
        #expect(center.draft(desk.talk.draftId).text == "look at @cart.js ")
        center.draft(desk.talk.draftId).text = ""
        try await Task.sleep(for: .milliseconds(100))
        try await type("/ren")
        try await until("the commands") { desk.helper.items.first?.text == "/rename" }
        try press(48, "\t")
        #expect(center.draft(desk.talk.draftId).text == "/rename ")
        try await type("Shopping cart")
        try press(36, "\r")
        try await until("the name") { desk.talk.title == "Shopping cart" }
    }

    @Test func b1_theEngineFallsOver_andNothingIsLost() async throws {
        let sid = desk.talk.sid, n = desk.talk.entries.count
        let p = Process()
        (p.executableURL, p.arguments) = (URL(filePath: "/usr/bin/pkill"), ["-KILL", "-P", "\(getpid())"])
        try p.run()
        try await until("the fall") { host.phase != .ready }
        #expect(!desk.talk.entries.isEmpty, "the window shows what it had")
        try await until("the next engine") { host.phase == .ready }
        try await say("Hello again")
        try await until("the answer") { words.last == "OK." && desk.talk.state?.busy == false }
        #expect(desk.talk.sid == sid && desk.talk.entries.count > n, "the same session, which never noticed")
    }

    @Test func b2_theSessionFallsOver_andTheChatGoesOn() async throws {
        let sid = try #require(desk.talk.sid), chat = try #require(desk.talk.chat)
        try await say("Count slowly")
        try await until("the command") { desk.talk.state?.busy == true && desk.talk.entries.last?.item.tool?.kind == .command }
        let live = URL(filePath: Self.env["CODING_HOME"]!).appending(path: "live/\(sid).json")
        let pid = try #require(try JSON.parse(Data(contentsOf: live))["pid"].int)
        kill(pid_t(pid), SIGKILL)
        try await until("the news", seconds: 40) { desk.talk.gone && host.ended[sid] != nil }
        desk.settle()
        #expect(desk.talk.place == .chat(chat))
        try await until("the saved chat") { desk.talk.entries.count > 3 }
        try await say("Go on")
        try await until("the answer") { desk.talk.sid != nil && desk.talk.sid != sid && words.last == "OK." && desk.talk.state?.busy == false }
        #expect(desk.talk.chat == chat && desk.talk.title == "Shopping cart")
    }

    @Test func b3_settingsAreOneFileWithTheTerminal() async throws {
        // The terminal, perhaps a newer one, writes something that is not known here.
        var j = try JSON.parse(Data(contentsOf: settings)).object
        (j["fromTheFuture"], j["effort"]) = (["x": 1], "low")
        try JSON.object(j).data.write(to: settings, options: .atomic)
        try await until("the change from outside") { host.settings["effort"].string == "low" }
        host.set("webSearch.provider", "duckduckgo")
        try await until("the change from here") { try JSON.parse(Data(contentsOf: settings))["webSearch"]["provider"].string == "duckduckgo" }
        let now = try JSON.parse(Data(contentsOf: settings))
        #expect(now["fromTheFuture"]["x"].int == 1 && now["effort"].string == "low")
        // Not copied anywhere else.
        #expect(!Store.defaults.dictionaryRepresentation().keys.contains { $0.localizedCaseInsensitiveContains("provider") || $0.localizedCaseInsensitiveContains("apiKey") })
    }

    @Test func b4_closed_itIsASavedChat_andIsDeleted() async throws {
        let chat = try #require(desk.talk.chat), s = try #require(desk.talk.summary)
        desk.close(s)
        try await until("the saved chat") { desk.talk.place == .chat(chat) && host.sessions.isEmpty }
        try await until("the list") { host.chats?.contains { $0.id == chat && $0.title == "Shopping cart" } == true }
        #expect(await host.find("shopping")?.map(\.id) == [chat])
        desk.delete(try #require(host.chats?.first { $0.id == chat }))
        try await until("the end of it") { desk.talk.isNew && host.chats?.isEmpty == true }
        _ = try await host.request("quit")
        host.stop()
    }
}
