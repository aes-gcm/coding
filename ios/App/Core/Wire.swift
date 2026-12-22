// One socket to the relay and the encrypted connection inside it. Everything that takes time (keys, decryption, JSON)
// happens here, away from the screen; what comes out are events, in the order they came.
import Foundation

nonisolated enum Refusal: String, Sendable {
    case unknownDevice = "unknown-device", unknownLink = "unknown-link", badHandshake = "bad-handshake", busy, version
}

actor Wire {
    enum Event: Sendable {
        /// The relay says whether the computer is connected.
        case computer(Bool)
        case established(binding: Data)
        case message(HostMessage)
        case refused(Refusal)
        /// The encrypted connection is not to be trusted any more.
        case broken
        /// The relay answered a ping, or said anything at all.
        case heard
        /// The last one. `opened`: the relay had let us in.
        case closed(opened: Bool)
    }

    nonisolated let events: AsyncStream<Event>
    private let out: AsyncStream<Event>.Continuation
    private let task: URLSessionWebSocketTask
    private let host: Data
    private let hostKey: Data
    private let key: Handshake.Key
    private var link: Link?
    private var handshake: Handshake?
    private var channel: SecureChannel?
    private var opened = false
    private var over = false

    private static let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 24 * 3600
        c.timeoutIntervalForResource = 7 * 24 * 3600
        c.urlCache = nil
        c.httpCookieStorage = nil
        return URLSession(configuration: c)
    }()

    init(site: URL, host: Data, hostKey: Data, key: Handshake.Key, link: Link?) {
        (self.host, self.hostKey, self.key, self.link) = (host, hostKey, key, link)
        (events, out) = AsyncStream.makeStream()
        var c = URLComponents(url: site.appending(path: "to/\(host.b64u)"), resolvingAgainstBaseURL: false)!
        c.scheme = site.scheme == "https" ? "wss" : "ws"
        var r = URLRequest(url: c.url!)
        // The relay takes connections of its own page only.
        r.setValue(site.origin, forHTTPHeaderField: "Origin")
        task = Self.session.webSocketTask(with: r)
        task.maximumMessageSize = 1024 * 1024
    }

    func run() async {
        task.resume()
        let slow = Task { [task] in
            try await Task.sleep(for: .seconds(20))
            if !opened { task.cancel() }
        }
        while !over, let m = try? await task.receive() {
            opened = true
            switch m {
            case .string(let s): text(s)
            case .data(let d): frame(d)
            @unknown default: break
            }
        }
        slow.cancel()
        task.cancel()
        if !over { out.yield(.closed(opened: opened)) }
        out.finish()
    }

    private func text(_ s: String) {
        out.yield(.heard)
        guard let m = try? JSON.parse(Data(s.utf8)), m["t"].string == "host" else { return }
        // The computer came, went, or came anew: a new handshake in any case.
        (handshake, channel) = (nil, nil)
        out.yield(.computer(m["on"].bool))
        guard m["on"].bool else { return }
        do {
            let kind = link == nil ? Frame.connect : Frame.link
            let id = link?.id ?? Frame.deviceId(key.publicKey.rawRepresentation)
            var hs = try Handshake(link == nil ? .KK : .IKpsk1, initiator: true, prologue: Frame.prologue(kind, host: host, id: id), s: key, rs: hostKey, psk: link?.psk)
            let first = try hs.write()
            handshake = hs
            transmit(Frame.first(kind, id: id, message: first))
        } catch { out.yield(.broken) }
    }

    private func frame(_ d: Data) {
        out.yield(.heard)
        do {
            if var c = channel {
                let m = try c.open(d)
                channel = c
                if let m, let message = HostMessage(try JSON.parse(m)) { out.yield(.message(message)) }
            } else if d.first == Frame.refuse {
                handshake = nil
                out.yield(.refused(Refusal(rawValue: String(decoding: d.dropFirst(), as: UTF8.self)) ?? .badHandshake))
            } else if d.first == Frame.accept, var hs = handshake {
                _ = try hs.read(Data(d.dropFirst()))
                let c = SecureChannel(try hs.finish())
                (channel, handshake) = (c, nil)
                out.yield(.established(binding: c.binding))
            } else { out.yield(.broken) }
        } catch { out.yield(.broken) }
    }

    private func transmit(_ d: Data) {
        // Errors show at the receiving end.
        task.send(.data(d)) { _ in }
    }

    func send(_ m: JSON) {
        guard !over, var c = channel, let frames = try? c.seal(m.data) else { return }
        channel = c
        for f in frames { transmit(f) }
    }

    /// The code has done its work. When the computer comes anew on this socket, the phone is one it knows.
    func linked() { link = nil }

    func ping() { task.send(.string("ping")) { _ in } }

    /// No longer wanted: nothing more is said.
    func close() {
        over = true
        (handshake, channel) = (nil, nil)
        task.cancel(with: .goingAway, reason: nil)
        out.finish()
    }
}
