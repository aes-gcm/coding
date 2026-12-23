// Everything that shall outlive the app. iOS deletes an app together with all of its files, and an app that is signed with
// one's own certificate is deleted often. So the user may choose a folder of their own ("coding data", in On My iPhone):
//
//   Chats/<id>/…       a copy of every chat, as in the app
//   Models/<id>.gguf   the models themselves: they are too large to be there twice
//   services.sealed    services with their keys, tools, memory; closed with a key that is in the keychain of this phone
//   computers.sealed   the linked computers, closed in the same way
//
// It is off until the user turns it on, and nothing outlives the app then. Turned off again, the folder and the key are
// deleted, and everything is in the app alone. iOS keeps the keychain when an app is deleted. After that the folder has to be opened once by hand; no app may open one by
// itself.
import CryptoKit
import Foundation
import Observation

@Observable final class Keep {
    nonisolated static let name = "coding data"
    /// The folder, open for as long as the app runs.
    private(set) var root: URL?
    /// It was chosen, and is not there any more.
    private(set) var lost = false

    @ObservationIgnored private let note: URL
    @ObservationIgnored private let account: String
    /// Writing to the folder: one thing after the other, and never in the way of the screen.
    @ObservationIgnored private let hand = DispatchQueue(label: "keep", qos: .utility)

    /// `account`: tests have keys of their own.
    init(support: URL, account: String = "folder") {
        (note, self.account) = (support.appending(path: "keep.bookmark"), account)
        guard let d = try? Data(contentsOf: note) else { return }
        var stale = false
        guard let u = try? URL(resolvingBookmarkData: d, bookmarkDataIsStale: &stale), Self.usable(u) else {
            lost = true
            return
        }
        root = u
        if stale, let new = try? u.bookmarkData() { try? new.write(to: note, options: .atomic) }
    }

    /// Also where it lies in the bin of the Files app, a folder can still be found.
    private static func usable(_ u: URL) -> Bool {
        _ = u.startAccessingSecurityScopedResource()
        return !u.path.contains("/.Trash/") && (try? u.checkResourceIsReachable()) == true
    }

    /// There was such a folder before the app was installed anew.
    var remembered: Bool { root == nil && !lost && key(make: false) != nil }

    var models: URL? { root?.appending(path: "Models", directoryHint: .isDirectory) }

    /// The folder itself, or the one in it that is ours: "On My iPhone" is easily opened instead.
    func open(_ picked: URL) throws {
        guard Self.usable(picked) else { throw Failure("This folder cannot be opened.") }
        let inside = picked.appending(path: Self.name, directoryHint: .isDirectory)
        let u = picked.lastPathComponent != Self.name && FileManager.default.fileExists(atPath: inside.path(percentEncoded: false)) ? inside : picked
        // The folders of this app go when it goes.
        guard !u.resolvingSymlinksInPath().path.hasPrefix(URL.documentsDirectory.resolvingSymlinksInPath().path) else { throw Failure("This place belongs to the app and is deleted with it. Tap the arrow at the top left first, until it says On My iPhone.") }
        guard !u.path.contains("/Mobile Documents/") else { throw Failure("This is iCloud Drive: everything would be uploaded, the models too. Choose On My iPhone instead.") }
        guard key(make: true) != nil else { throw Failure("The keychain of this iPhone cannot be used right now.") }
        try FileManager.default.createDirectory(at: note.deletingLastPathComponent(), withIntermediateDirectories: true)
        try u.bookmarkData().write(to: note, options: .atomic)
        (root, lost) = (u, false)
        write("Read me.txt", Data("The app coding keeps your chats, services, computers and models here, because you turned on Keep my data. They stay when the app is deleted.\nAfter installing it again: Bring everything back, and open this folder.\nTo have nothing left: turn Keep my data off in the app, or delete this folder.\n".utf8))
    }

    /// Nothing outlives the app from now on: the folder goes, and the key with it. The models have to be out of it before.
    func stop() async {
        await settle()
        if let root {
            let fm = FileManager.default
            // The folder itself may not be ours to delete; what is in it is.
            for f in (try? fm.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? [] where ["Chats", "Models", "services.sealed", "computers.sealed", "Read me.txt"].contains(f.lastPathComponent) { try? fm.removeItem(at: f) }
            if (try? fm.contentsOfDirectory(atPath: root.path(percentEncoded: false)))?.isEmpty == true { try? fm.removeItem(at: root) }
        }
        try? FileManager.default.removeItem(at: note)
        (root, lost) = (nil, false)
        forget()
    }

    /// Do not offer to bring anything back any more. What is closed with this key stays closed.
    func forget() { SecItemDelete(item as CFDictionary) }

    // ---- what is in it -----------------------------------------------------------------------------------

    func write(_ path: String, _ d: Data) {
        guard let f = root?.appending(path: path) else { return }
        hand.async {
            try? FileManager.default.createDirectory(at: f.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? d.write(to: f, options: .atomic)
        }
    }

    /// Copies what is not there yet.
    func copy(_ from: URL, to path: String) {
        guard let f = root?.appending(path: path) else { return }
        hand.async {
            guard !FileManager.default.fileExists(atPath: f.path(percentEncoded: false)) else { return }
            try? FileManager.default.createDirectory(at: f.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? FileManager.default.copyItem(at: from, to: f)
        }
    }

    func remove(_ path: String) {
        guard let f = root?.appending(path: path) else { return }
        hand.async { try? FileManager.default.removeItem(at: f) }
    }

    func seal(_ name: String, _ d: Data) {
        guard root != nil, let key = key(make: false), let c = try? AES.GCM.seal(d, using: key, authenticating: Data(name.utf8)).combined else { return }
        write("\(name).sealed", c)
    }

    /// nil: not there, or closed with a key that this phone does not have.
    func unseal(_ name: String) -> Data? {
        guard let f = root?.appending(path: "\(name).sealed"), let c = try? Data(contentsOf: f), let key = key(make: false), let box = try? AES.GCM.SealedBox(combined: c) else { return nil }
        return try? AES.GCM.open(box, using: key, authenticating: Data(name.utf8))
    }
    func has(_ path: String) -> Bool { root.map { FileManager.default.fileExists(atPath: $0.appending(path: path).path(percentEncoded: false)) } ?? false }

    /// Until everything is written.
    func settle() async { await withCheckedContinuation { c in hand.async { c.resume() } } }

    // ---- the key --------------------------------------------------------------------------------------------

    private var item: [CFString: Any] { [kSecClass: kSecClassGenericPassword, kSecAttrService: "coding.keep", kSecAttrAccount: account] }

    private func key(make: Bool) -> SymmetricKey? {
        var q = item, found: CFTypeRef?
        q[kSecReturnData] = true
        if SecItemCopyMatching(q as CFDictionary, &found) == errSecSuccess, let d = found as? Data { return SymmetricKey(data: d) }
        guard make else { return nil }
        let k = SymmetricKey(size: .bits256)
        var a = item
        a[kSecValueData] = k.withUnsafeBytes { Data($0) }
        a[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(a as CFDictionary, nil) == errSecSuccess ? k : nil
    }
}
