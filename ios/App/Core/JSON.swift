// JSON as a value. What the computer sends may grow new fields and kinds; whatever is not known here is left out
// instead of failing.
import Foundation

nonisolated enum JSON: Sendable, Equatable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSON])
    case object([String: JSON])

    static func parse(_ data: Data) throws -> JSON {
        do {
            return JSON(any: try JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed))
        } catch {
            // JavaScript may cut a text between the two halves of an emoji. Foundation refuses such a half.
            guard let mended = mendSurrogates(data) else { throw error }
            return JSON(any: try JSONSerialization.jsonObject(with: mended, options: .fragmentsAllowed))
        }
    }

    private init(any: Any) {
        switch any {
        case let s as String: self = .string(s)
        case let n as NSNumber: self = CFGetTypeID(n) == CFBooleanGetTypeID() ? .bool(n.boolValue) : .number(n.doubleValue)
        case let a as [Any]: self = .array(a.map(JSON.init(any:)))
        case let o as [String: Any]: self = .object(o.mapValues(JSON.init(any:)))
        default: self = .null
        }
    }

    private var any: Any {
        switch self {
        case .null: NSNull()
        case .bool(let b): b
        case .number(let n): n.rounded() == n && abs(n) < 9e15 ? Int(n) : n
        case .string(let s): s
        case .array(let a): a.map(\.any)
        case .object(let o): o.mapValues(\.any)
        }
    }

    var data: Data {
        // Only what was made here is written, and all of it is valid.
        (try? JSONSerialization.data(withJSONObject: any, options: [.fragmentsAllowed, .withoutEscapingSlashes])) ?? Data()
    }

    subscript(key: String) -> JSON {
        if case .object(let o) = self { return o[key] ?? .null }
        return .null
    }

    var string: String? { if case .string(let s) = self { s } else { nil } }
    var number: Double? { if case .number(let n) = self { n } else { nil } }
    var int: Int? { number.flatMap { Int(exactly: $0.rounded()) } }
    var bool: Bool { if case .bool(let b) = self { b } else { false } }
    var array: [JSON] { if case .array(let a) = self { a } else { [] } }
    var object: [String: JSON] { if case .object(let o) = self { o } else { [:] } }
    var strings: [String] { array.compactMap(\.string) }
    var isNull: Bool { self == .null }
}

nonisolated extension JSON: ExpressibleByStringLiteral, ExpressibleByBooleanLiteral, ExpressibleByIntegerLiteral, ExpressibleByArrayLiteral, ExpressibleByDictionaryLiteral, ExpressibleByNilLiteral {
    init(stringLiteral s: String) { self = .string(s) }
    init(booleanLiteral b: Bool) { self = .bool(b) }
    init(integerLiteral n: Int) { self = .number(Double(n)) }
    init(arrayLiteral a: JSON...) { self = .array(a) }
    init(dictionaryLiteral o: (String, JSON)...) { self = .object(Dictionary(o) { $1 }) }
    init(nilLiteral: ()) { self = .null }
}

/// Puts U+FFFD in place of every `\ud…` escape without its other half; nil when there is none.
nonisolated func mendSurrogates(_ data: Data) -> Data? {
    var b = [UInt8](data)
    var changed = false
    func unit(_ i: Int) -> UInt32? {
        guard i + 6 <= b.count, b[i] == 0x5c, b[i + 1] == 0x75 else { return nil }
        return UInt32(String(decoding: b[i + 2 ..< i + 6], as: UTF8.self), radix: 16)
    }
    var i = 0
    while i < b.count {
        guard b[i] == 0x5c else { i += 1; continue }
        guard let u = unit(i) else { i += 2; continue }
        if (0xd800 ..< 0xdc00).contains(u), let v = unit(i + 6), (0xdc00 ..< 0xe000).contains(v) { i += 12; continue }
        if (0xd800 ..< 0xe000).contains(u) {
            b.replaceSubrange(i + 2 ..< i + 6, with: Array("fffd".utf8))
            changed = true
        }
        i += 6
    }
    return changed ? Data(b) : nil
}

/// Something went wrong, in words for the user.
nonisolated struct Failure: LocalizedError {
    let text: String
    init(_ text: String) { self.text = text }
    var errorDescription: String? { text }
}
