// Somebody who writes down what a microphone hears, and the one that both apps have: a computer with coding, with its own
// speech-to-text, key and proxy (/voice there; src/remote/dictation.ts). The others are in Scribes.swift.
import Foundation

protocol Scribe: AnyObject {
    /// - `onText`: everything said so far
    func begin(onText: @escaping (String) -> Void, onEnd: @escaping () -> Void) async throws
    /// Comes also before `begin` is through.
    func take(_ pcm: Data)
    /// The whole text. `all`: the whole recording, for a service that lost some of it.
    func finish(_ all: Data) async throws -> String
    func cancel()
}

final class ComputerScribe: Scribe {
    /// Sent about five times a second; and how much goes into one message when all of it is sent again.
    private static let piece = 6400, bulk = 1_500_000
    private let hosts: [Host]
    private var host: Host?
    private var id = 0
    private var waiting = Data()
    private var over = false

    /// The one in front of the user first: another one may do it when that cannot.
    init(_ hosts: [Host]) { self.hosts = hosts }

    func begin(onText: @escaping (String) -> Void, onEnd: @escaping () -> Void) async throws {
        try await begin(live: true, onText, onEnd)
        send(all: false)
    }

    private func begin(live: Bool, _ onText: @escaping (String) -> Void, _ onEnd: @escaping () -> Void) async throws {
        var first: (any Error)?
        for h in host.map({ [$0] }) ?? hosts {
            do {
                guard let id = try await h.request("voiceStart", ["live": .bool(live)])["id"].int else { throw Failure("The computer did not answer.") }
                if over { return Self.leave(h, id) }
                (host, self.id) = (h, id)
                h.onVoice = { [weak self] i, text, done in
                    guard let self, i == self.id, !over else { return }
                    onText(text)
                    if done { onEnd() }
                }
                return
            } catch { first = first ?? error }
        }
        throw first ?? Failure("Not connected right now.")
    }

    private static func leave(_ h: Host, _ id: Int) { Task { try? await h.request("voiceCancel", ["id": .number(Double(id))]) } }

    func take(_ pcm: Data) {
        waiting += pcm
        send(all: false)
    }

    private func send(all: Bool) {
        while let host, id != 0, waiting.count >= (all ? 1 : Self.piece) {
            let part = Data(waiting.prefix(Self.bulk))
            waiting = Data(waiting.dropFirst(part.count))
            let id = id
            Task {
                do { try await host.request("voiceAudio", ["id": .number(Double(id)), "pcm": .string(part.base64EncodedString())]) } catch {
                    // Lost with the connection: the end sends everything once more.
                    if self.id == id { self.id = 0 }
                }
            }
        }
    }

    func finish(_ all: Data) async throws -> String {
        defer { cancel(tell: false) }
        guard let host else { return "" }
        if id != 0 {
            send(all: true)
            // The pieces are on their way before the end is said.
            await Task.yield()
            do { return try await stop(host) } catch {
                // The computer said why: once more would not help. Unless the dictation went with the connection.
                let said = error.localizedDescription
                if id != 0, host.phase == .ready, !["is over", "did not answer", "connection was lost"].contains(where: said.contains) { throw error }
            }
        }
        for _ in 0 ..< 100 where !over && host.phase != .ready && host.known { try? await Task.sleep(for: .milliseconds(200)) }
        if over { return "" }
        (id, waiting) = (0, all)
        try await begin(live: false, { _ in }, {})
        send(all: true)
        await Task.yield()
        return try await stop(host)
    }

    private func stop(_ host: Host) async throws -> String { try await host.request("voiceStop", ["id": .number(Double(id))])["text"].string ?? "" }

    func cancel() { cancel(tell: true) }

    private func cancel(tell: Bool) {
        guard !over else { return }
        over = true
        waiting = Data()
        host?.onVoice = nil
        if tell, let host, id != 0 { Self.leave(host, id) }
    }
}
