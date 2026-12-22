import CryptoKit
import Foundation
import Testing
@testable import coding

private final class Here {}
private func hex(_ s: String) -> Data { Data(stride(from: 0, to: s.count, by: 2).map { UInt8(s.dropFirst($0).prefix(2), radix: 16)! }) }

@Suite struct NoiseTests {
    private func key(_ j: JSON) throws -> Handshake.Key { try .init(rawRepresentation: hex(j.string!)) }

    @Test func publishedVectors() throws {
        let file = try #require(Bundle(for: Here.self).url(forResource: "noise-vectors", withExtension: "json"))
        let vectors = try JSON.parse(Data(contentsOf: file)).array
        #expect(Set(vectors.map { String($0["protocol_name"].string!.split(separator: "_")[1]) }) == ["KK", "IKpsk1"])
        for v in vectors {
            let pattern = Handshake.Pattern(rawValue: String(v["protocol_name"].string!.split(separator: "_")[1]))!
            let (i, r) = (try key(v["init_static"]), try key(v["resp_static"]))
            let psk = pattern == .IKpsk1 ? hex(v["init_psks"].array[0].string!) : nil
            var a = try Handshake(pattern, initiator: true, prologue: hex(v["init_prologue"].string!), s: i, rs: r.publicKey.rawRepresentation, psk: psk, e: key(v["init_ephemeral"]))
            var b = try Handshake(pattern, initiator: false, prologue: hex(v["resp_prologue"].string!), s: r, rs: pattern == .KK ? i.publicKey.rawRepresentation : nil, psk: psk, e: key(v["resp_ephemeral"]))
            let m = v["messages"].array.map { (hex($0["payload"].string!), hex($0["ciphertext"].string!)) }
            #expect(try a.write(m[0].0) == m[0].1)
            #expect(try b.read(m[0].1) == m[0].0)
            #expect(try b.write(m[1].0) == m[1].1)
            #expect(try a.read(m[1].1) == m[1].0)
            var (A, B) = (try a.finish(), try b.finish())
            if let h = v["handshake_hash"].string { #expect(A.binding == hex(h)) }
            #expect(A.binding == B.binding)
            #expect(B.remote == i.publicKey.rawRepresentation && A.remote == r.publicKey.rawRepresentation)
            #expect(m.count >= 4)
            for (n, x) in m.dropFirst(2).enumerated() {
                if n % 2 == 0 {
                    #expect(try A.send.encrypt(x.0) == x.1)
                    #expect(try B.receive.decrypt(x.1) == x.0)
                } else {
                    #expect(try B.send.encrypt(x.0) == x.1)
                    #expect(try A.receive.decrypt(x.1) == x.0)
                }
            }
        }
    }

    private func pair() throws -> (Handshake, Handshake) {
        let (p, h) = (Handshake.Key(), Handshake.Key())
        return (try Handshake(.KK, initiator: true, prologue: Data([1]), s: p, rs: h.publicKey.rawRepresentation), try Handshake(.KK, initiator: false, prologue: Data([1]), s: h, rs: p.publicKey.rawRepresentation))
    }

    @Test func wrongKeysPurposesAndBytesAreRefused() throws {
        let (p, h) = (Handshake.Key(), Handshake.Key())
        func answer(phone: Handshake.Key, rs: Data, prologue: Data, change: Bool = false) throws -> Data {
            var a = try Handshake(.KK, initiator: true, prologue: prologue, s: phone, rs: rs)
            var b = try Handshake(.KK, initiator: false, prologue: Data([1]), s: h, rs: p.publicKey.rawRepresentation)
            var m = try a.write()
            if change { m[40] ^= 1 }
            return try b.read(m)
        }
        let good = h.publicKey.rawRepresentation
        #expect(try answer(phone: p, rs: good, prologue: Data([1])).isEmpty)
        #expect(throws: (any Error).self) { try answer(phone: Handshake.Key(), rs: good, prologue: Data([1])) }
        #expect(throws: (any Error).self) { try answer(phone: p, rs: Handshake.Key().publicKey.rawRepresentation, prologue: Data([1])) }
        #expect(throws: (any Error).self) { try answer(phone: p, rs: good, prologue: Data([2])) }
        #expect(throws: (any Error).self) { try answer(phone: p, rs: good, prologue: Data([1]), change: true) }
        // A public key made to give a known secret.
        #expect(throws: (any Error).self) { try answer(phone: p, rs: Data(count: 32), prologue: Data([1])) }
    }

    @Test func messagesOfAnySizeInOrderOnly() throws {
        var (a, b) = try pair()
        _ = try b.read(a.write())
        _ = try a.read(b.write())
        var (A, B) = (SecureChannel(try a.finish()), SecureChannel(try b.finish()))
        for n in [0, 1, 59_999, 60_000, 60_001, 200_000] {
            let m = Data.random(n)
            let frames = try A.seal(m)
            #expect(frames.count == max(1, (n + 59_999) / 60_000))
            var got: Data?
            for f in frames { got = try B.open(f) }
            #expect(got == m)
        }
        let two = try A.seal(Data("1".utf8)) + A.seal(Data("2".utf8))
        #expect(throws: (any Error).self) { try B.open(two[1]) }
    }
}

@Suite struct LinkTests {
    let code = Data([1] + Array(repeating: 7, count: 20) + Array(repeating: 8, count: 32) + Array(repeating: 9, count: 16)).b64u

    @Test func readsAddressesAndCodes() throws {
        let l = try #require(Link(" https://relay.example.workers.dev/Zx81kQp0secret/#p=\(code)\n"))
        #expect(l.host == Data(repeating: 7, count: 20) && l.key == Data(repeating: 8, count: 32) && l.secret == Data(repeating: 9, count: 16))
        #expect(l.site?.absoluteString == "https://relay.example.workers.dev/Zx81kQp0secret/")
        #expect(Link(code)?.site == nil && Link(code) != nil)
        for bad in ["", "hello", "https://example.com/", "https://example.com/#p=abc", String(code.dropLast(4)), "2" + code.dropFirst()] { #expect(Link(bad) == nil, "\(bad)") }
        // Nothing but the encrypted web, except in tests.
        for site in ["http://relay.example.com/x/", "ftp://a.b/", "https://me@relay.example.com/x/", "https://relay.example.com/x"] { #expect(Link("\(site)#p=\(code)")?.site == nil, "\(site)") }
    }

    @Test func originsAsABrowserWritesThem() {
        #expect(URL(string: "https://a.example.com/x/")!.origin == "https://a.example.com")
        #expect(URL(string: "https://a.example.com:443/x/")!.origin == "https://a.example.com")
        #expect(URL(string: "http://localhost:8787/x/")!.origin == "http://localhost:8787")
    }

    @Test func theUnlockIsAPasskeySignature() throws {
        let key = P256.Signing.PrivateKey()
        let site = URL(string: "https://a.example.com/secret/")!
        let bindings = [Data.random(32), Data.random(32)]
        let a = Assertion(credentialId: "id", site: site, bindings: bindings) { try! key.signature(for: $0).derRepresentation }.json
        let client = try #require(Data(b64u: a["clientDataJSON"].string!)), data = try #require(Data(b64u: a["authenticatorData"].string!))
        let c = try JSON.parse(client)
        #expect(c["type"].string == "webauthn.get" && c["origin"].string == "https://a.example.com" && !c["crossOrigin"].bool)
        #expect(c["challenge"].string == sha256(Data("coding-remote unlock".utf8), bindings[0], bindings[1]).b64u)
        #expect(data == sha256(Data("a.example.com".utf8)) + [5, 0, 0, 0, 0])
        #expect(key.publicKey.isValidSignature(try .init(derRepresentation: Data(b64u: a["signature"].string!)!), for: data + sha256(client)))
        #expect(a["bindings"].strings == bindings.map(\.b64u))
    }
}

@Suite struct JSONTests {
    @Test func roundTrip() throws {
        let j: JSON = ["a": 1, "b": [true, nil, "ж/🙂"], "c": ["d": 1_766_500_000_123]]
        #expect(try JSON.parse(j.data) == j)
        #expect(String(decoding: JSON.number(1_766_500_000_123).data, as: UTF8.self) == "1766500000123")
        #expect(j["a"].bool == false && j["b"].array[0].bool && j["b"].array[0].number == nil)
    }

    @Test func halfOfAnEmoji() throws {
        #expect(try JSON.parse(Data(#"{"t":"a\ud83d"}"#.utf8))["t"].string?.utf16.count == 2)
        #expect(try JSON.parse(Data(#"{"t":"\ude42b","u":"\ud83d\ude42"}"#.utf8))["u"].string == "🙂")
        #expect(try JSON.parse(Data(#"{"t":"\\ud83d"}"#.utf8))["t"].string == #"\ud83d"#)
        #expect(throws: (any Error).self) { try JSON.parse(Data("{".utf8)) }
    }
}
