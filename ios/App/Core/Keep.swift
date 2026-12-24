// Everything that shall outlive the app. iOS deletes an app together with all of its files, and an app that is signed with
// one's own certificate is deleted often. So the user may choose a folder of their own ("coding data", in On My iPhone):
//
//   Chats/<id>/…       a copy of every chat, as in the app
//   Models/<id>.gguf   the models themselves: they are too large to be there twice
//   services.sealed    services with their keys, tools, memory; closed with a key that is in the keychain of this phone
//   computers.sealed   the linked computers, closed in the same way
//
// It is off until the user turns it on, and nothing outlives the app then. Turned off again, the folder and the key are
// deleted, and everything is in the app alone. iOS keeps the keychain when an app is deleted. After that the folder has to be
// opened once by hand; no app may open one by itself.
//
// When iOS does not give the folder at the start (its signature: Signature.swift; or the folder was moved, or is late), the app
// looks again for a while, and whenever it comes back to the front. What changes meanwhile is put into the folder later.
import CryptoKit
import Foundation
import Observation

@Observable final class Keep {
    nonisolated static let name = "coding data"
    private nonisolated static let ours = ["Chats", "Models", "services.sealed", "computers.sealed", "Read me.txt"]
    /// The folder, open for as long as the app runs.
    private(set) var root: URL?
    /// It was chosen, and cannot be opened: why.
    private(set) var lost: String?
    /// It was chosen, by this app and not by one that was deleted since.
    private(set) var chosen: Bool
    /// Something changed that is not in the folder yet.
    private(set) var behind: Bool

    @ObservationIgnored private let note: URL
    /// The one before: when iOS wants a new one, the old one may still be the better.
    @ObservationIgnored private let older: URL
    /// What was deleted while the folder could not be reached.
    @ObservationIgnored private let owed: URL
    @ObservationIgnored private let account: String
    @ObservationIgnored private var trouble = ""
    @ObservationIgnored private var finding = false
    /// Writing to the folder: one thing after the other, and never in the way of the screen.
    @ObservationIgnored private let hand = DispatchQueue(label: "keep", qos: .utility)

    /// `account`: tests have keys of their own.
    init(support: URL, account: String = "folder") {
        (note, older, owed) = (support.appending(path: "keep.bookmark"), support.appending(path: "keep.before"), support.appending(path: "keep.owed"))
        self.account = account
        chosen = Self.there(note)
        behind = Self.there(owed)
        if chosen { root = look() }
    }

    private nonisolated static func there(_ u: URL) -> Bool { FileManager.default.fileExists(atPath: u.path(percentEncoded: false)) }

    /// Also where it lies in the bin of the Files app, a folder can still be found.
    private static func enter(_ u: URL) throws {
        _ = u.startAccessingSecurityScopedResource()
        guard !u.path.contains("/.Trash/") else { throw Failure("It was deleted in the Files app.") }
        guard try u.checkResourceIsReachable() else { throw Failure("It is not there.") }
    }

    private func look() -> URL? {
        trouble = ""
        for f in [note, older] where Self.there(f) {
            do {
                let d = try Data(contentsOf: f)
                var stale = false
                let u = try URL(resolvingBookmarkData: d, bookmarkDataIsStale: &stale)
                try Self.enter(u)
                if stale, let new = try? u.bookmarkData() {
                    try? d.write(to: older, options: .atomic)
                    try? new.write(to: note, options: .atomic)
                }
                remember(u)
                return u
            } catch {
                let e = error as NSError
                if trouble.isEmpty { trouble = error is Failure ? error.localizedDescription : "\(error.localizedDescription) (\(e.domain) \(e.code))" }
            }
        }
        return nil
    }

    /// Looks for the folder until it is there, or for `patience` in seconds. True: it was not there before, and is now.
    func find(patience: [Double] = [0.2, 0.5, 1, 2, 3, 5]) async -> Bool {
        guard chosen, root == nil, !finding else { return false }
        finding = true
        defer { finding = false }
        for t in patience {
            try? await Task.sleep(for: .seconds(t))
            // Meanwhile the user has opened one, or turned it off.
            guard chosen, root == nil else { return false }
            if let u = look() {
                (root, lost) = (u, nil)
                return true
            }
        }
        lost = trouble
        return false
    }

    /// There was such a folder before the app was installed anew.
    var remembered: Bool { !chosen && key(make: false) != nil }
    /// A new one never takes the place of one that may still be there.
    var newName: String { chosen || remembered ? "\(Self.name) \(Date.now.formatted(.iso8601.year().month().day()))" : Self.name }

    var models: URL? { root?.appending(path: "Models", directoryHint: .isDirectory) }
    /// As the Files app shows it.
    var shown: String { root.map { $0.path.components(separatedBy: "/File Provider Storage/").last ?? $0.lastPathComponent }.map { $0.split(separator: "/").suffix(3).joined(separator: ", ") } ?? "" }

    private static func isOurs(_ u: URL) -> Bool { u.lastPathComponent.hasPrefix(name) || (there(u.appending(path: "Read me.txt")) && there(u.appending(path: "Chats"))) }

    /// The folder of ours in which a new one was made by mistake.
    static func around(_ made: URL) -> URL? {
        let p = made.deletingLastPathComponent()
        return p.lastPathComponent.hasPrefix(name) ? p : nil
    }
    /// A folder that was just made, and is not wanted there.
    static func discard(_ made: URL) {
        _ = made.startAccessingSecurityScopedResource()
        if (try? FileManager.default.contentsOfDirectory(atPath: made.path(percentEncoded: false)))?.isEmpty == true { try? FileManager.default.removeItem(at: made) }
        made.stopAccessingSecurityScopedResource()
    }

    /// The folder itself, or the one in it that is ours, or a new one in it: "On My iPhone" is easily opened instead. What was
    /// kept in another one until now moves there.
    func open(_ picked: URL) throws {
        do { try Self.enter(picked) } catch { throw Failure("This folder cannot be opened. \(error.localizedDescription)") }
        let u = Self.isOurs(picked) ? picked : picked.appending(path: Self.name, directoryHint: .isDirectory)
        // The folders of this app go when it goes.
        guard !u.resolvingSymlinksInPath().path.hasPrefix(URL.documentsDirectory.resolvingSymlinksInPath().path) else { throw Failure("This place belongs to the app and is deleted with it. Tap the arrow at the top left first, until it says On My iPhone.") }
        guard !u.path.contains("/Mobile Documents/") else { throw Failure("This is iCloud Drive: everything would be uploaded, the models too. Choose On My iPhone instead.") }
        guard key(make: true) != nil else { throw Failure("The keychain of this iPhone cannot be used right now.") }
        let fm = FileManager.default
        try fm.createDirectory(at: u, withIntermediateDirectories: true)
        try fm.createDirectory(at: note.deletingLastPathComponent(), withIntermediateDirectories: true)
        try u.bookmarkData().write(to: note, options: .atomic)
        try? fm.removeItem(at: older)
        let before = root.flatMap { $0.resolvingSymlinksInPath().path == u.resolvingSymlinksInPath().path ? nil : $0 }
        let inside = u.appending(path: Self.name, directoryHint: .isDirectory)
        // Within one disk this is only a change of names, however large the models are.
        hand.sync { for old in [inside, before].compactMap(\.self) where Self.there(old) { Self.move(old, into: u) } }
        (root, lost, chosen) = (u, nil, true)
        remember(u)
        catchUp {}
        write("Read me.txt", Data("The app coding keeps your chats, services, computers and models here, because you turned on Keep my data. They stay when the app is deleted.\nAfter installing it again, or when the app does not find this folder: Settings, Keep my data, Open the folder.\nTo have nothing left: turn Keep my data off in the app, or delete this folder.\n".utf8))
    }

    /// Everything of ours goes from one folder into another, the newer of two. Nothing is deleted that could not be moved.
    private nonisolated static func move(_ a: URL, into b: URL) {
        let fm = FileManager.default
        func date(_ u: URL) -> Date {
            let chat = u.appending(path: "chat.json")
            return (try? (there(chat) ? chat : u).resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast
        }
        func take(_ f: URL, _ t: URL) throws {
            if there(t) {
                guard date(f) > date(t) else { return }
                try fm.removeItem(at: t)
            }
            try fm.moveItem(at: f, to: t)
        }
        do {
            for n in ours where there(a.appending(path: n)) {
                let (f, t) = (a.appending(path: n), b.appending(path: n))
                guard ["Chats", "Models"].contains(n) else { try take(f, t); continue }
                try fm.createDirectory(at: t, withIntermediateDirectories: true)
                for x in try fm.contentsOfDirectory(at: f, includingPropertiesForKeys: nil) { try take(x, t.appending(path: x.lastPathComponent)) }
            }
            clear(a)
        } catch {}
    }

    private nonisolated static func clear(_ u: URL) {
        let fm = FileManager.default
        // The folder itself may not be ours to delete; what is in it is.
        for n in ours { try? fm.removeItem(at: u.appending(path: n)) }
        if (try? fm.contentsOfDirectory(atPath: u.path(percentEncoded: false)))?.isEmpty == true { try? fm.removeItem(at: u) }
    }

    /// Nothing outlives the app from now on: the folder goes, and the key with it. The models have to be out of it before.
    /// False: the folder cannot be reached, and is still there.
    func stop() async -> Bool {
        await settle()
        let had = root != nil
        if let root { Self.clear(root) }
        for f in [note, older, owed] { try? FileManager.default.removeItem(at: f) }
        (root, lost, chosen, behind) = (nil, nil, false, false)
        forget()
        return had
    }

    /// Do not offer to bring anything back any more. What is closed with this key stays closed.
    func forget() { SecItemDelete(item as CFDictionary) }

    // ---- while it cannot be reached ----------------------------------------------------------------------

    private func fallBehind(deleted: String? = nil) {
        guard chosen else { return }
        if behind, deleted == nil { return }
        behind = true
        try? JSONEncoder().encode(gone + [deleted].compactMap(\.self)).write(to: owed, options: .atomic)
    }
    private var gone: [String] { (try? Data(contentsOf: owed)).flatMap { try? JSONDecoder().decode([String].self, from: $0) } ?? [] }

    /// The folder is there again: `everything` writes what is in the app now.
    func catchUp(_ everything: () -> Void) {
        guard root != nil else { return }
        gone.forEach(remove)
        everything()
        try? FileManager.default.removeItem(at: owed)
        behind = false
    }

    // ---- what is in it -----------------------------------------------------------------------------------

    func write(_ path: String, _ d: Data) {
        guard let f = root?.appending(path: path) else { return fallBehind() }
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
        guard let f = root?.appending(path: path) else { return fallBehind(deleted: path) }
        hand.async { try? FileManager.default.removeItem(at: f) }
    }

    func seal(_ name: String, _ d: Data) {
        guard root != nil else { return fallBehind() }
        guard let key = key(make: true), let c = try? AES.GCM.seal(d, using: key, authenticating: Data(name.utf8)).combined else { return }
        write("\(name).sealed", c)
    }

    /// nil: not there, or closed with a key that this phone does not have.
    func unseal(_ name: String) -> Data? {
        guard let f = root?.appending(path: "\(name).sealed"), let c = try? Data(contentsOf: f), let key = key(make: false), let box = try? AES.GCM.SealedBox(combined: c) else { return nil }
        return try? AES.GCM.open(box, using: key, authenticating: Data(name.utf8))
    }

    /// It is there, and the key it was closed with is not.
    func isLocked(_ name: String) -> Bool { root.map { Self.there($0.appending(path: "\(name).sealed")) } == true && unseal(name) == nil }

    /// Until everything is written.
    func settle() async { await withCheckedContinuation { c in hand.async { c.resume() } } }

    // ---- the key --------------------------------------------------------------------------------------------

    private var item: [CFString: Any] { [kSecClass: kSecClassGenericPassword, kSecAttrService: "coding.keep", kSecAttrAccount: account] }

    /// Where the folder is, next to the key: so that iOS can show it at once when it has to be opened by hand.
    private func remember(_ u: URL) {
        guard place?.path != u.path else { return }
        SecItemUpdate(item as CFDictionary, [kSecAttrGeneric: Data(u.path.utf8)] as CFDictionary)
    }
    var place: URL? {
        var q = item, found: CFTypeRef?
        q[kSecReturnAttributes] = true
        guard SecItemCopyMatching(q as CFDictionary, &found) == errSecSuccess, let d = (found as? [CFString: Any])?[kSecAttrGeneric] as? Data else { return nil }
        return URL(filePath: String(decoding: d, as: UTF8.self), directoryHint: .isDirectory)
    }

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
