// The sizes of text. macOS has no setting that apps could follow, and its own sizes are small for reading: so the shared views
// get larger ones here under the same names, and the user makes them larger or smaller (View, Bigger).
//
// These names stand before those of SwiftUI in this app: Swift takes what a module declares itself.
import Observation
import SwiftUI
import Synchronization

nonisolated final class TextSize: Observable, Sendable {
    static let shared = TextSize()
    static let steps = -2 ... 8
    private let registrar = ObservationRegistrar()
    private let now = Mutex(0)

    private init() { now.withLock { $0 = min(max(Store.defaults.integer(forKey: "textSize"), Self.steps.lowerBound), Self.steps.upperBound) } }

    var step: Int {
        registrar.access(self, keyPath: \.step)
        return now.withLock { $0 }
    }
    func set(_ n: Int) {
        let n = min(max(n, Self.steps.lowerBound), Self.steps.upperBound)
        registrar.withMutation(of: self, keyPath: \.step) { now.withLock { $0 = n } }
        Store.defaults.set(n, forKey: "textSize")
    }
    static func points(_ p: CGFloat) -> CGFloat { (p * (1 + CGFloat(shared.step) * 0.08) * 2).rounded() / 2 }
}

nonisolated extension Font {
    private static func size(_ s: TextStyle) -> CGFloat {
        switch s {
        case .largeTitle: 26
        case .title: 22
        case .title2: 19
        case .title3: 16.5
        case .headline, .body: 14
        case .callout: 13.5
        case .subheadline: 13
        case .footnote: 12
        case .caption: 11.5
        case .caption2: 10.5
        default: 14
        }
    }
    static func system(_ style: TextStyle, design: Design? = nil, weight: Weight? = nil) -> Font { .system(size: TextSize.points(size(style)), weight: weight ?? (style == .headline ? .semibold : .regular), design: design) }
    static var title2: Font { .system(.title2) }
    static var title3: Font { .system(.title3) }
    static var headline: Font { .system(.headline) }
    static var body: Font { .system(.body) }
    static var callout: Font { .system(.callout) }
    static var subheadline: Font { .system(.subheadline) }
    static var footnote: Font { .system(.footnote) }
    static var caption: Font { .system(.caption) }
    static var caption2: Font { .system(.caption2) }
}

/// What the app itself remembers: only how its windows look. Everything else is in ~/.coding, for the terminal too.
nonisolated enum Store {
    /// With another home (tests) also another place for this.
    nonisolated(unsafe) static let defaults: UserDefaults = {
        guard let home = ProcessInfo.processInfo.environment["CODING_HOME"] else { return .standard }
        return UserDefaults(suiteName: "io.github.aes-gcm.coding.mac.\(abs(home.utf8.reduce(5381) { ($0 &* 33) &+ Int($1) }))") ?? .standard
    }()
}
