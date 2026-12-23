// Pictures: a model that talks does not draw. It asks for one with a tool, and another model makes it: one of a service that
// the user has added, or the one on this phone.
import Foundation
import UIKit

/// Who draws.
nonisolated struct Painter: Codable, Equatable, Sendable {
    /// A service, or `Provider.phone`.
    var source: String, model: String
}

nonisolated enum Shape: String, CaseIterable, Sendable {
    case square, portrait, landscape
    var size: String { [.square: "1024x1024", .portrait: "1024x1536", .landscape: "1536x1024"][self]! }
}

extension Provider {
    /// Services list everything they have in one row. These names are known for drawing.
    nonisolated var painters: [String] {
        all.filter { m in
            let n = m.lowercased()
            return ["image", "flux", "imagen", "banana", "dall-e", "seedream", "ideogram", "recraft", "stable-diffusion", "hunyuan-image", "midjourney"].contains(where: n.contains)
                && !["video", "upscal", "remove-background", "edit", "kontext", "character", "topaz", "crisp"].contains(where: n.contains)
        }
    }

    /// One picture. Most services have OpenAI's request for it; some draw as an answer in a chat.
    @concurrent nonisolated func draw(_ prompt: String, _ shape: Shape, model: String) async throws -> Data {
        guard format == .openai else { throw Failure("\(name) does not draw. Choose another service: Settings, Tools, Draw with.") }
        let host = try url("models").host() ?? ""
        var last: any Error = Failure("\(name) sent no picture.")
        let plain: [String: JSON] = ["model": .string(model), "prompt": .string(prompt), "n": 1]
        let ways: [(String, JSON)] = [("images/generations", .object(plain.merging(["size": .string(shape.size)]) { $1 })), ("images/generations", .object(plain)),
                                      ("chat/completions", ["model": .string(model), "modalities": ["image", "text"], "messages": [["role": "user", "content": .string("\(prompt)\n\nShape: \(shape.rawValue)")]]])]
        for (request, body) in host.hasSuffix("openrouter.ai") ? [ways[2]] : ways {
            do {
                var r = try self.request(request, body: body)
                r.timeoutInterval = 300
                return try await Self.picture(in: try await fetch(r))
            } catch let e as Refused {
                last = e
                // Only what is said about the form of the request is worth another try: it may cost something.
                guard [400, 404, 405, 422].contains(e.code) else { throw e }
            }
        }
        throw last
    }

    /// Where in an answer the picture is: as it is, as a data address, or somewhere to fetch it from.
    nonisolated static func picture(in j: JSON) async throws -> Data {
        let d = j["data"].array.first ?? .null, m = j["choices"].array.first?["message"] ?? .null
        let found = [d["b64_json"], d["url"], m["images"].array.first?["image_url"]["url"] ?? .null, m["images"].array.first?["url"] ?? .null].compactMap(\.string).first { !$0.isEmpty }
        guard let s = found else { throw Failure(m["content"].string.map { "Instead of a picture came: \($0.prefix(300))" } ?? "The service sent no picture.") }
        if let u = URL(string: s), ["https", "http"].contains(u.scheme) { return try await Web.session.data(from: u).0 }
        guard let data = Data(base64Encoded: s.hasPrefix("data:") ? String(s.split(separator: ",", maxSplits: 1).last ?? "") : s, options: .ignoreUnknownCharacters) else { throw Failure("The picture could not be read.") }
        return data
    }
}

extension Chats {
    /// Draws with what the user has chosen.
    func draw(_ prompt: String, _ shape: Shape) async throws -> Data {
        guard let p = tools.settings.painter ?? onlyPainter else { throw Failure("Nobody is chosen who draws. Tell the user to choose one: Settings, Tools, Draw with.") }
        let d: Data
        if p.source == Provider.phone { d = try await local.draw(prompt, shape, with: p.model) } else {
            guard let s = provider(p.source) else { throw Failure("The service that drew is not there any more. Tell the user to choose another one: Settings, Tools, Draw with.") }
            d = try await s.draw(prompt, shape, model: p.model)
        }
        // As a photo: a tenth of the size, and nothing in it but the picture.
        guard let i = UIImage(data: d), let jpeg = i.jpegData(compressionQuality: 0.92) else { throw Failure("What came is no picture.") }
        return jpeg
    }

    /// With the one on this phone there is nothing to choose.
    var onlyPainter: Painter? { local.painters.first.map { .init(source: Provider.phone, model: $0.name) } }
}

func pictureTools(_ draw: @escaping @MainActor (String, Shape) async throws -> Data) -> [Tool] {
    [Tool(name: "make_picture", kit: .pictures, about: "Have a picture made by an image model, when the user wants something drawn, painted or shown as a photo. Write the prompt yourself, in English and in detail: subject, surroundings, style, light, composition; text that shall be in it in quotes. The picture is shown to the user at once; you do not see it.",
          input: schema(["prompt": text("What is to be seen"), "shape": choice("square if left out", Shape.allCases.map(\.rawValue))], ["prompt"]),
          done: "Drew a picture", now: "Drawing", one: "drew a picture", many: "drew # pictures") { j in
        let d = try await draw(try need(j, "prompt"), Shape(rawValue: j["shape"].string ?? "") ?? .square)
        return .init(text: "The picture is made and shown to the user.", picture: d)
    }]
}
