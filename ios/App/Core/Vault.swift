// What stays on the phone: its key, the key that Face ID opens, and the computers it is linked to. Nothing of a chat.
//
// Both keys lie in a file of this app rather than in the keychain: apps signed with one and the same certificate share
// their part of the keychain, and this app is often signed with one that signs others too.
//
//   device   X25519, makes the encrypted connection. Alone it opens nothing.
//   signer   P-256, in the Secure Enclave: the file has only a handle that no other phone can use, and iOS asks for
//            Face ID (or the passcode) before every use.
import CryptoKit
import Foundation
import LocalAuthentication

nonisolated struct SavedHost: Codable, Equatable, Sendable {
    /// The computer's address at the relay, and its public key (base64url).
    let id: String
    let key: String
    /// The relay, with its secret path and a slash at the end.
    let site: URL
    var name: String
    /// What the user calls it on this phone.
    var label: String?
}

nonisolated struct Failure: LocalizedError {
    let text: String
    init(_ text: String) { self.text = text }
    var errorDescription: String? { text }
}

final class Vault {
    private nonisolated struct Contents: Codable {
        var device: Data
        var signer: Data?
        var credential: String?
        var hosts: [SavedHost] = []
        var chosen: String?
    }

    private let file: URL
    private var c: Contents
    /// Gets everything whenever it changes: a copy may be kept elsewhere, closed (Keep.swift).
    var saved: (Data) -> Void = { _ in }

    /// Throws while the phone has not been unlocked: the file is there, but closed.
    init(folder: URL? = nil) throws {
        let folder = folder ?? URL.applicationSupportDirectory.appending(path: "coding", directoryHint: .isDirectory)
        file = folder.appending(path: "phone.json")
        if FileManager.default.fileExists(atPath: file.path) {
            c = try JSONDecoder().decode(Contents.self, from: Data(contentsOf: file))
        } else {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            c = Contents(device: Handshake.Key().rawRepresentation)
            try save()
        }
    }

    private func save() throws {
        let d = try JSONEncoder().encode(c)
        try d.write(to: file, options: [.atomic, .completeFileProtection])
        var f = file
        var v = URLResourceValues()
        v.isExcludedFromBackup = true
        try f.setResourceValues(v)
        saved(d)
    }

    var all: Data { (try? JSONEncoder().encode(c)) ?? Data() }

    /// Take over what was kept. Only for a phone that is linked to nothing.
    func restore(_ d: Data) throws {
        guard c.hosts.isEmpty else { return }
        let old = try JSONDecoder().decode(Contents.self, from: d)
        guard !old.hosts.isEmpty else { return }
        c = old
        try save()
    }

    var key: Handshake.Key { get throws { try Handshake.Key(rawRepresentation: c.device) } }
    var hosts: [SavedHost] { c.hosts }
    var chosen: String? { c.chosen }

    func save(hosts: [SavedHost]) throws {
        c.hosts = hosts
        // Linked to nothing: whatever comes next is another phone to every computer.
        if hosts.isEmpty { (c.signer, c.credential, c.device) = (nil, nil, Handshake.Key().rawRepresentation) }
        try save()
    }

    func save(chosen: String) {
        c.chosen = chosen
        try? save()
    }

    /// One look at the phone; then a signature for the connections of every site.
    func sign(reason: String, _ sites: [(site: URL, bindings: [Data])]) async throws -> [Assertion] {
        if c.signer == nil {
            c.signer = try Signer.make()
            c.credential = Data.random(16).b64u
            try save()
        }
        guard let blob = c.signer, let id = c.credential else { return [] }
        let context = LAContext()
        context.localizedReason = reason
        #if targetEnvironment(simulator)
        // It has no keys that ask for Face ID; it is asked for by itself.
        try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)
        #else
        do { try await context.evaluateAccessControl(Signer.access(), operation: .useKeySign, localizedReason: reason) } catch let e as LAError where e.code == .authenticationFailed || e.isCancel { throw e } catch {
            // The key asks by itself then, when it is used: it never signs without its owner.
        }
        #endif
        return try await Signer.sign(blob, context: context, id: id, sites)
    }

    /// The public half, as the computer keeps it.
    func identity() throws -> (credentialId: String, passkey: String) {
        guard let blob = c.signer, let id = c.credential else { throw Failure("Face ID was not set up.") }
        return (id, try Signer.publicKey(blob).b64u)
    }
}

nonisolated extension LAError {
    /// The user closed the Face ID sheet, or went elsewhere.
    var isCancel: Bool { [.userCancel, .systemCancel, .appCancel, .notInteractive].contains(code) }
}

private nonisolated enum Signer {
    typealias Key = SecureEnclave.P256.Signing.PrivateKey

    static func access() throws -> SecAccessControl {
        // Gone when the passcode is turned off; never on another phone, nor in a backup.
        #if targetEnvironment(simulator)
        let a = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, .privateKeyUsage, nil)
        #else
        let a = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, [.privateKeyUsage, .userPresence], nil)
        #endif
        guard let a else { throw Failure("Face ID cannot be used on this phone.") }
        return a
    }

    static func make() throws -> Data {
        guard SecureEnclave.isAvailable else { throw Failure("This phone has no Secure Enclave.") }
        guard LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else { throw Failure("Set a passcode on this phone first: Settings, Face ID & Passcode.") }
        return try Key(accessControl: access()).dataRepresentation
    }

    static func publicKey(_ blob: Data) throws -> Data { try Key(dataRepresentation: blob).publicKey.derRepresentation }

    @concurrent static func sign(_ blob: Data, context: sending LAContext, id: String, _ sites: [(site: URL, bindings: [Data])]) async throws -> [Assertion] {
        let key = try Key(dataRepresentation: blob, authenticationContext: context)
        return try sites.map { s in try Assertion(credentialId: id, site: s.site, bindings: s.bindings) { try key.signature(for: $0).derRepresentation } }
    }
}
