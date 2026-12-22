// What the code of `coding remote link` carries, the first frame of a connection, and what the unlock signs. As in
// src/remote/link.ts and src/remote/passkey.ts.
import CryptoKit
import Foundation

nonisolated struct Link: Equatable, Sendable {
    /// The computer's address at the relay, its public key, and the secret that works once.
    let host: Data
    let key: Data
    let secret: Data
    /// The address of the relay, with its secret path. A code alone does not have it.
    var site: URL?

    static let version: UInt8 = 1

    /// Reads a scanned or pasted text: the page's address with #p=…, or the code alone.
    init?(_ text: String) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let code = t.firstMatch(of: /[#&]p=([A-Za-z0-9_\-]+)/)?.1 ?? t.wholeMatch(of: /([A-Za-z0-9_\-]+)/)?.1,
              let b = Data(b64u: String(code)), b.count == 1 + 20 + 32 + 16, b[0] == Self.version else { return nil }
        host = b.subdata(in: 1 ..< 21)
        key = b.subdata(in: 21 ..< 53)
        secret = b.subdata(in: 53 ..< 69)
        site = Self.site(of: t)
    }

    /// Everything before the #, if it is an address one may talk to.
    private static func site(of text: String) -> URL? {
        guard let i = text.firstIndex(of: "#"), let c = URLComponents(string: String(text[..<i])), let host = c.host, c.user == nil, c.query == nil, c.path.hasSuffix("/") else { return nil }
        #if DEBUG
        if c.scheme == "http", ["localhost", "127.0.0.1"].contains(host) { return c.url }
        #endif
        return c.scheme == "https" && !host.isEmpty ? c.url : nil
    }

    /// The handshake secret and the public name of a link's secret.
    var psk: Data { sha256(Data("coding-remote link key".utf8), secret) }
    var id: Data { sha256(Data("coding-remote link id".utf8), secret).prefix(16) }
}

nonisolated enum Frame {
    static let connect: UInt8 = 1, link: UInt8 = 2, accept: UInt8 = 3, refuse: UInt8 = 4

    static func first(_ kind: UInt8, id: Data, message: Data) -> Data { Data([kind, Link.version]) + id + message }
    /// Ties the handshake to its purpose, the computer and the phone.
    static func prologue(_ kind: UInt8, host: Data, id: Data) -> Data { Data("coding-remote".utf8) + [Link.version, kind] + host + id }
    static func deviceId(_ key: Data) -> Data { sha256(Data("coding-remote device".utf8), key).prefix(16) }
}

/// Proof that the owner of this phone was here just now, in the form of a passkey's signature (WebAuthn): the computer
/// checks it as it checks that of the page. One signature may open several connections.
nonisolated struct Assertion: Sendable {
    let json: JSON

    static func challenge(_ bindings: [Data]) -> Data {
        bindings.reduce(into: Data("coding-remote unlock".utf8)) { $0 += $1 }.sha256
    }

    init(credentialId: String, site: URL, bindings: [Data], sign: (Data) throws -> Data) rethrows {
        // The computer reads these as they are; every value is plain ASCII without anything to escape.
        let client = Data(#"{"type":"webauthn.get","challenge":"\#(Self.challenge(bindings).b64u)","origin":"\#(site.origin)","crossOrigin":false}"#.utf8)
        // The site, "present and verified", and no counter.
        let data = sha256(Data((site.host() ?? "").utf8)) + [0x05, 0, 0, 0, 0]
        json = [
            "credentialId": .string(credentialId),
            "authenticatorData": .string(data.b64u),
            "clientDataJSON": .string(client.b64u),
            "signature": .string(try sign(data + sha256(client)).b64u),
            "bindings": .array(bindings.map { .string($0.b64u) }),
        ]
    }
}

nonisolated private extension Data { var sha256: Data { Data(SHA256.hash(data: self)) } }

nonisolated extension URL {
    /// As a browser writes it: no port when it is the usual one.
    var origin: String {
        let usual = scheme == "https" ? 443 : 80
        return "\(scheme ?? "https")://\(host() ?? "")\(port.map { $0 == usual ? "" : ":\($0)" } ?? "")"
    }
}
