// For whom iOS takes this app. A certificate that somebody else gives out is often for one bundle identifier only, and signing
// apps leave the app its own. It runs then, but iOS (27, and the simulator of 26) refuses it every folder: tapping Open in the
// panel of iOS does nothing, and a folder that was made by the app is lost with its next start (Cocoa 257). Nothing in
// the app can change that; signed with the identifier of the certificate, everything works. So the app says it.
import Foundation

nonisolated enum Signature {
    /// The bundle identifier the app has to be signed with. nil: it is right, or not known.
    static let wants: String? = {
        #if DEBUG
        if let id = ProcessInfo.processInfo.environment["CODING_SIGNED_FOR"] { return id }
        #endif
        return Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision").flatMap { try? Data(contentsOf: $0) }.flatMap { wanted(by: $0, of: Bundle.main.bundleIdentifier ?? "") }
    }()

    /// A profile is a property list within a signature.
    static func wanted(by profile: Data, of id: String) -> String? {
        guard let a = profile.range(of: Data("<?xml".utf8)), let b = profile.range(of: Data("</plist>".utf8), in: a.lowerBound ..< profile.endIndex),
              let p = try? PropertyListSerialization.propertyList(from: Data(profile[a.lowerBound ..< b.upperBound]), format: nil) as? [String: Any],
              let full = (p["Entitlements"] as? [String: Any])?["application-identifier"] as? String, let dot = full.firstIndex(of: ".") else { return nil }
        // The team comes first.
        let its = String(full[full.index(after: dot)...])
        return its == id || (its.hasSuffix("*") && id.hasPrefix(its.dropLast())) ? nil : its
    }
}
