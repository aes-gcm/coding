// Talking instead of typing: this phone's microphone, written down by the computer with its own speech-to-text
// (src/remote/dictation.ts). Everything heard is kept until the end, so that nothing said is lost when the connection
// breaks in between.
import AVFAudio
import Observation

/// Gives mono, 16 kHz, 16 bit, and how loud each piece is, 0 to 1.
protocol Microphone: AnyObject {
    func open(_ onPiece: @escaping @MainActor (Data, Double) -> Void, onEnd: @escaping @MainActor () -> Void) async throws
    func close()
}

nonisolated final class PhoneMicrophone: Microphone {
    @MainActor private let engine = AVAudioEngine()
    @MainActor private var watcher: Task<Void, Never>?
    @MainActor private var closed = false

    @MainActor init() {}

    @MainActor func open(_ onPiece: @escaping @MainActor (Data, Double) -> Void, onEnd: @escaping @MainActor () -> Void) async throws {
        guard await AVAudioApplication.requestRecordPermission() else { throw Failure("The microphone is not allowed. Allow it for coding in the settings of this phone.") }
        guard !closed else { return }
        let s = AVAudioSession.sharedInstance()
        do {
            try s.setCategory(.record, mode: .default, options: [.allowBluetoothHFP])
            try s.setActive(true)
            let format = engine.inputNode.outputFormat(forBus: 0)
            guard format.sampleRate > 0, let resampler = Resampler(from: format) else { throw Failure("") }
            let (pieces, out) = AsyncStream.makeStream(of: (Data, Double).self)
            Self.tap(engine.inputNode, format: format, resampler: resampler, out: out)
            engine.prepare()
            try engine.start()
            Task { for await (pcm, level) in pieces where !closed { onPiece(pcm, level) } }
        } catch {
            close()
            throw Failure("The microphone cannot be used right now.")
        }
        // A call, or another app that takes the microphone; other headphones change what the engine was made for.
        watcher = Task {
            await withTaskGroup { g in
                for n in [AVAudioSession.interruptionNotification, .AVAudioEngineConfigurationChange] {
                    g.addTask { for await _ in NotificationCenter.default.notifications(named: n).map({ _ in () }) { return } }
                }
                await g.next()
                g.cancelAll()
            }
            if !Task.isCancelled, !closed { onEnd() }
        }
    }

    /// Outside of the main actor: the block is called on the thread of the sound.
    private static func tap(_ node: AVAudioInputNode, format: AVAudioFormat, resampler: Resampler, out: AsyncStream<(Data, Double)>.Continuation) {
        node.installTap(onBus: 0, bufferSize: AVAudioFrameCount(format.sampleRate / 10), format: format) { @Sendable buffer, _ in
            out.yield((resampler.push(buffer), loudness(buffer)))
        }
    }

    @MainActor func close() {
        guard !closed else { return }
        closed = true
        watcher?.cancel()
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}

/// Turns the sound of a microphone into 16 kHz piece by piece, without seams. Used from one thread at a time.
nonisolated final class Resampler: @unchecked Sendable {
    private let converter: AVAudioConverter
    private let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true)!

    init?(from: AVAudioFormat) {
        guard let c = AVAudioConverter(from: from, to: format) else { return nil }
        converter = c
        c.downmix = true
    }

    func push(_ heard: AVAudioPCMBuffer) -> Data {
        let room = AVAudioFrameCount((Double(heard.frameLength) * 16000 / heard.format.sampleRate).rounded(.up)) + 64
        guard let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: room) else { return Data() }
        nonisolated(unsafe) var given: AVAudioPCMBuffer? = heard
        converter.convert(to: out, error: nil) { _, status in
            defer { given = nil }
            status.pointee = given == nil ? .noDataNow : .haveData
            return given
        }
        guard let p = out.int16ChannelData, out.frameLength > 0 else { return Data() }
        return Data(bytes: p[0], count: Int(out.frameLength) * 2)
    }
}

/// As it is heard: -60 dB is silence.
nonisolated func loudness(_ b: AVAudioPCMBuffer) -> Double {
    guard let p = b.floatChannelData, b.frameLength > 0 else { return 0 }
    var sum = 0.0
    for i in 0 ..< Int(b.frameLength) { sum += Double(p[0][i] * p[0][i]) }
    let rms = (sum / Double(b.frameLength)).squareRoot()
    return rms > 0 ? min(1, max(0, (20 * log10(min(1, rms)) + 60) / 60)) : 0
}

@Observable final class Dictation {
    enum State { case starting, listening, finishing }
    private(set) var state = State.starting
    /// Everything said so far.
    private(set) var text = ""
    private(set) var level = 0.0

    /// Sent about five times a second; and how much goes into one message when all of it is sent again.
    private static let piece = 6400, bulk = 1_500_000

    @ObservationIgnored private let hosts: [Host]
    @ObservationIgnored private let mic: any Microphone
    @ObservationIgnored private let onEnd: () -> Void
    @ObservationIgnored private var heard = Data()
    /// How much of it the computer has.
    @ObservationIgnored private var sent = 0
    @ObservationIgnored private var host: Host?
    @ObservationIgnored private var id = 0
    @ObservationIgnored private var opening: Task<Void, any Error>?
    @ObservationIgnored private var ending: Task<String, any Error>?
    @ObservationIgnored private var over = false

    /// - `hosts`: the computers to try, the one in front of the user first: another one may do it when that cannot
    /// - `onEnd`: it has to end now: the microphone was taken away, or the recording is as long as it may be
    init(_ hosts: [Host], mic: any Microphone, onEnd: @escaping () -> Void) { (self.hosts, self.mic, self.onEnd) = (hosts, mic, onEnd) }

    func start() async throws {
        let opening = Task { try await begin(live: true) }
        self.opening = opening
        do {
            try await mic.open({ [weak self] in self?.take($0, $1) }, onEnd: { [weak self] in self?.onEnd() })
            try await opening.value
        } catch {
            cancel()
            throw error
        }
    }

    private func begin(live: Bool) async throws {
        var first: (any Error)?
        for h in host.map({ [$0] }) ?? hosts {
            do {
                let r = try await h.request("voiceStart", ["live": .bool(live)])
                guard let id = r["id"].int else { throw Failure("The computer did not answer.") }
                if over { return Self.leave(h, id) }
                (host, self.id, sent) = (h, id, 0)
                h.onVoice = { [weak self] id, text, done in
                    guard let self, id == self.id, ending == nil else { return }
                    self.text = text
                    if done { onEnd() }
                }
                return send(all: false)
            } catch { first = first ?? error }
        }
        throw first ?? Failure("Not connected right now.")
    }

    private static func leave(_ h: Host, _ id: Int) { Task { try? await h.request("voiceCancel", ["id": .number(Double(id))]) } }

    private func take(_ pcm: Data, _ level: Double) {
        guard !over, ending == nil, !pcm.isEmpty else { return }
        heard += pcm
        if state == .starting { state = .listening }
        self.level = level
        send(all: false)
    }

    /// Send what the computer does not have yet, in pieces worth a message.
    private func send(all: Bool) {
        while let host, id != 0, heard.count - sent >= (all ? 1 : Self.piece) {
            let part = heard.subdata(in: sent ..< min(heard.count, sent + Self.bulk))
            sent += part.count
            let id = id
            Task {
                do { try await host.request("voiceAudio", ["id": .number(Double(id)), "pcm": .string(part.base64EncodedString())]) } catch {
                    // Lost with the connection: the end sends everything once more.
                    if self.id == id { self.id = 0 }
                }
            }
        }
    }

    /// Stop listening; the whole text. Throws when nothing could be written down; `text` is what was shown.
    func finish() async throws -> String {
        if let ending { return try await ending.value }
        let t = Task { try await end() }
        ending = t
        return try await t.value
    }

    private func end() async throws -> String {
        mic.close()
        state = .finishing
        defer { gone() }
        _ = try? await opening?.value
        if heard.isEmpty || over { return "" }
        if id != 0, let host {
            send(all: true)
            // The pieces are on their way before the end is said.
            await Task.yield()
            do { return try await stop(host) } catch {
                // The computer said why: once more would not help. Unless the dictation went with the connection.
                let said = error.localizedDescription
                if id != 0, host.phase == .ready, !["is over", "did not answer", "connection was lost"].contains(where: said.contains) { throw error }
            }
        }
        for _ in 0 ..< 100 where !over && host?.phase != .ready && host?.known == true { try? await Task.sleep(for: .milliseconds(200)) }
        if over { return "" }
        id = 0
        try await begin(live: false)
        guard let host else { throw Failure("Not connected right now.") }
        send(all: true)
        await Task.yield()
        return try await stop(host)
    }

    private func stop(_ host: Host) async throws -> String {
        try await host.request("voiceStop", ["id": .number(Double(id))])["text"].string ?? ""
    }

    /// Forget everything said.
    func cancel() {
        guard !over else { return }
        let (host, id) = (host, id)
        gone()
        text = ""
        if let host, id != 0 { Self.leave(host, id) }
    }

    private func gone() {
        over = true
        mic.close()
        heard = Data()
        host?.onVoice = nil
    }
}
