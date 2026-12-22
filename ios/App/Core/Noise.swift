// The Noise Protocol Framework (noiseprotocol.org, revision 34) with 25519, AESGCM and SHA256, as in
// src/remote/noise.ts, and checked against the same published vectors. Two patterns:
//
//   KK      every connection of a linked phone: both sides already know each other's key
//   IKpsk1  linking: the phone knows the computer's key and a one-time secret from the code, and sends its own key
import CryptoKit
import Foundation

nonisolated extension Data {
    init?(b64u s: String) {
        guard s.utf8.allSatisfy({ (48 ... 57).contains($0) || (65 ... 90).contains($0) || (97 ... 122).contains($0) || $0 == 45 || $0 == 95 }) else { return nil }
        let t = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        self.init(base64Encoded: t + String(repeating: "=", count: (4 - t.count % 4) % 4))
    }

    var b64u: String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    static func random(_ n: Int) -> Data {
        var g = SystemRandomNumberGenerator()
        return Data((0 ..< n).map { _ in UInt8.random(in: 0 ... 255, using: &g) })
    }
}

nonisolated func sha256(_ parts: Data...) -> Data {
    var h = SHA256()
    for p in parts { h.update(data: p) }
    return Data(h.finalize())
}

nonisolated enum NoiseError: Error { case outOfOrder, badLength, badKey, missing, tooMany }

/// One direction of a connection: a key and a counter that both sides keep in step.
nonisolated struct CipherState: Sendable {
    private let key: SymmetricKey
    private var n: UInt64 = 0

    init(_ key: Data) { self.key = SymmetricKey(data: key) }

    private mutating func nonce() throws -> AES.GCM.Nonce {
        guard n < UInt64(1) << 53 else { throw NoiseError.tooMany }
        defer { n += 1 }
        return try AES.GCM.Nonce(data: Data(count: 4) + withUnsafeBytes(of: n.bigEndian) { Data($0) })
    }

    mutating func encrypt(_ plain: Data, ad: Data = Data()) throws -> Data {
        let box = try AES.GCM.seal(plain, using: key, nonce: nonce(), authenticating: ad)
        return box.ciphertext + box.tag
    }

    /// Throws unless this is exactly the next message of the other side: nothing changed, repeated, or left out.
    mutating func decrypt(_ data: Data, ad: Data = Data()) throws -> Data {
        guard data.count >= 16 else { throw NoiseError.badLength }
        let box = try AES.GCM.SealedBox(nonce: nonce(), ciphertext: data.dropLast(16), tag: data.suffix(16))
        return try AES.GCM.open(box, using: key, authenticating: ad)
    }
}

nonisolated struct Established: Sendable {
    var send: CipherState
    var receive: CipherState
    /// Unique to this connection and equal on both sides: what the unlock signs, to be worthless on any other.
    let binding: Data
    let remote: Data
}

nonisolated struct Handshake {
    typealias Key = Curve25519.KeyAgreement.PrivateKey
    enum Pattern: String { case KK, IKpsk1 }
    private enum Token { case e, s, ee, es, se, ss, psk }

    private let messages: [[Token]]
    private let initiator: Bool
    private let s: Key
    private let psk: Data?
    private var e: Key?
    private var re: Data?
    private var rs: Data?
    private var h: Data
    private var ck: Data
    private var cipher: CipherState?
    private var step = 0
    private var broken = false

    /// - `rs`: the other side's key, where the pattern needs it known in advance
    /// - `e`: tests only: a fixed ephemeral key
    init(_ pattern: Pattern, initiator: Bool, prologue: Data, s: Key, rs: Data? = nil, psk: Data? = nil, e: Key? = nil) throws {
        if pattern == .IKpsk1, psk?.count != 32 { throw NoiseError.missing }
        messages = pattern == .KK ? [[.e, .es, .ss], [.e, .ee, .se]] : [[.e, .es, .s, .ss, .psk], [.e, .ee, .se]]
        (self.initiator, self.s, self.rs, self.psk, self.e) = (initiator, s, rs, pattern == .IKpsk1 ? psk : nil, e)
        let name = Data("Noise_\(pattern.rawValue)_25519_AESGCM_SHA256".utf8)
        h = name.count <= 32 ? name + Data(count: 32 - name.count) : sha256(name)
        ck = h
        mixHash(prologue)
        // What both know beforehand: the initiator's key (KK only), then the responder's.
        for initiators in pattern == .KK ? [true, false] : [false] {
            guard let k = initiators == initiator ? s.publicKey.rawRepresentation : rs else { throw NoiseError.missing }
            mixHash(k)
        }
    }

    private mutating func mixHash(_ d: Data) { h = sha256(h, d) }

    private static func hkdf(_ ck: Data, _ ikm: Data, _ n: Int) -> [Data] {
        let mac = { (k: Data, d: Data) in Data(HMAC<SHA256>.authenticationCode(for: d, using: SymmetricKey(data: k))) }
        let temp = mac(ck, ikm)
        var out: [Data] = []
        for i in 1 ... n { out.append(mac(temp, (out.last ?? Data()) + [UInt8(i)])) }
        return out
    }

    private mutating func mixKey(_ ikm: Data) {
        let k = Self.hkdf(ck, ikm, 2)
        ck = k[0]
        cipher = CipherState(k[1])
    }

    private mutating func mixKeyAndHash(_ ikm: Data) {
        let k = Self.hkdf(ck, ikm, 3)
        ck = k[0]
        mixHash(k[1])
        cipher = CipherState(k[2])
    }

    private mutating func encryptAndHash(_ plain: Data) throws -> Data {
        let c = try cipher?.encrypt(plain, ad: h) ?? plain
        mixHash(c)
        return c
    }

    private mutating func decryptAndHash(_ data: Data) throws -> Data {
        let p = try cipher?.decrypt(data, ad: h) ?? data
        mixHash(data)
        return p
    }

    private mutating func dh(_ mine: Key?, _ theirs: Data?) throws {
        guard let mine, let theirs else { throw NoiseError.outOfOrder }
        let secret = try mine.sharedSecretFromKeyAgreement(with: .init(rawRepresentation: theirs)).withUnsafeBytes { Data($0) }
        // The result of a public key made to give it.
        guard secret.contains(where: { $0 != 0 }) else { throw NoiseError.badKey }
        mixKey(secret)
    }

    private mutating func mix(_ t: Token) throws {
        switch t {
        case .ee: try dh(e, re)
        case .ss: try dh(s, rs)
        // The first letter is the initiator's key, the second the responder's.
        case .es: initiator ? try dh(e, rs) : try dh(s, re)
        case .se: initiator ? try dh(s, re) : try dh(e, rs)
        case .psk: mixKeyAndHash(psk!)
        case .e, .s: break
        }
    }

    private mutating func next(write: Bool) throws -> [Token] {
        guard !broken, step < messages.count, (step % 2 == 0) == (initiator == write) else { throw NoiseError.outOfOrder }
        step += 1
        // Until this message is through, a failure ends the handshake.
        broken = true
        return messages[step - 1]
    }

    mutating func write(_ payload: Data = Data()) throws -> Data {
        var out = Data()
        for t in try next(write: true) {
            switch t {
            case .e:
                let k = e ?? Key()
                e = k
                let pub = k.publicKey.rawRepresentation
                out += pub
                mixHash(pub)
                if psk != nil { mixKey(pub) }
            case .s: out += try encryptAndHash(s.publicKey.rawRepresentation)
            default: try mix(t)
            }
        }
        out += try encryptAndHash(payload)
        broken = false
        return out
    }

    mutating func read(_ data: Data) throws -> Data {
        guard data.count <= 65535 else { throw NoiseError.badLength }
        var rest = data
        func take(_ n: Int) throws -> Data {
            guard rest.count >= n else { throw NoiseError.badLength }
            defer { rest = Data(rest.dropFirst(n)) }
            return Data(rest.prefix(n))
        }
        for t in try next(write: false) {
            switch t {
            case .e:
                let pub = try take(32)
                re = pub
                mixHash(pub)
                if psk != nil { mixKey(pub) }
            case .s: rs = try decryptAndHash(take(32 + (cipher == nil ? 0 : 16)))
            default: try mix(t)
            }
        }
        let payload = try decryptAndHash(rest)
        broken = false
        return payload
    }

    func finish() throws -> Established {
        guard !broken, step == messages.count, let rs else { throw NoiseError.outOfOrder }
        let k = Self.hkdf(ck, Data(), 2).map(CipherState.init)
        return Established(send: k[initiator ? 0 : 1], receive: k[initiator ? 1 : 0], binding: h, remote: rs)
    }
}

/// JSON messages over an established connection, cut into pieces that fit a Noise message (src/remote/channel.ts).
nonisolated struct SecureChannel: Sendable {
    private static let piece = 60_000
    private static let limit = 64 * 1024 * 1024
    private var e: Established
    private var parts = Data()

    init(_ e: Established) { self.e = e }
    var binding: Data { e.binding }

    mutating func seal(_ message: Data) throws -> [Data] {
        var frames: [Data] = []
        var rest = message[...]
        repeat {
            let part = rest.prefix(Self.piece)
            rest = rest.dropFirst(Self.piece)
            frames.append(try e.send.encrypt(Data([rest.isEmpty ? 1 : 0]) + part))
        } while !rest.isEmpty
        return frames
    }

    /// A whole message, once its last piece is here.
    mutating func open(_ frame: Data) throws -> Data? {
        let p = try e.receive.decrypt(frame)
        guard let last = p.first, last <= 1, parts.count + p.count <= Self.limit else { throw NoiseError.badLength }
        parts += p.dropFirst()
        guard last == 1 else { return nil }
        defer { parts = Data() }
        return parts
    }
}
