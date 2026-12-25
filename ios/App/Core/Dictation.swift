// Talking instead of typing: this phone's microphone, and somebody who writes down what it hears (Scribes.swift).
// Everything heard is kept until the end, so that nothing said is lost when a connection breaks in between.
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
        #if os(macOS)
        guard await AVAudioApplication.requestRecordPermission() else { throw Failure("The microphone is not allowed. Allow it for coding: System Settings, Privacy & Security, Microphone.") }
        #else
        guard await AVAudioApplication.requestRecordPermission() else { throw Failure("The microphone is not allowed. Allow it for coding in the settings of this phone.") }
        #endif
        guard !closed else { return }
        do {
            #if os(macOS)
            Inputs.use(Phone.shared.microphone, for: engine)
            #else
            let s = AVAudioSession.sharedInstance()
            try s.setCategory(.record, mode: .default, options: [.allowBluetoothHFP])
            try s.setActive(true)
            #endif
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
                #if os(macOS)
                let changes: [Notification.Name] = [.AVAudioEngineConfigurationChange]
                #else
                let changes: [Notification.Name] = [AVAudioSession.interruptionNotification, .AVAudioEngineConfigurationChange]
                #endif
                for n in changes {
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
        #if os(iOS)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        #endif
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

    @ObservationIgnored private let scribe: any Scribe
    @ObservationIgnored private let mic: any Microphone
    @ObservationIgnored private let onEnd: () -> Void
    @ObservationIgnored private var heard = Data()
    @ObservationIgnored private var ending: Task<String, any Error>?
    @ObservationIgnored private var over = false

    /// - `onEnd`: it has to end now: the microphone was taken away, or the recording is as long as it may be
    init(_ scribe: any Scribe, mic: any Microphone, onEnd: @escaping () -> Void) { (self.scribe, self.mic, self.onEnd) = (scribe, mic, onEnd) }

    func start() async throws {
        let ready = Task { try await scribe.begin { [weak self] in self?.said($0) } onEnd: { [weak self] in self?.onEnd() } }
        do {
            // Both at once: what is said while the other side gets ready is not lost.
            try await mic.open({ [weak self] in self?.take($0, $1) }, onEnd: { [weak self] in self?.onEnd() })
            try await ready.value
        } catch {
            cancel()
            throw error
        }
    }

    private func said(_ t: String) { if ending == nil, !over { text = t } }

    private func take(_ pcm: Data, _ level: Double) {
        guard !over, ending == nil, !pcm.isEmpty else { return }
        heard += pcm
        if state == .starting { state = .listening }
        self.level = level
        scribe.take(pcm)
    }

    /// Stop listening; the whole text. Throws when nothing could be written down; `text` is what was shown.
    func finish() async throws -> String {
        if let ending { return try await ending.value }
        let t = Task {
            mic.close()
            state = .finishing
            defer { gone() }
            return heard.isEmpty || over ? "" : try await scribe.finish(heard)
        }
        ending = t
        return try await t.value
    }

    /// Forget everything said.
    func cancel() {
        guard !over else { return }
        gone()
        text = ""
        scribe.cancel()
    }

    private func gone() {
        over = true
        mic.close()
        heard = Data()
    }
}
