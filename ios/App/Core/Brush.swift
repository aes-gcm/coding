// The model on this phone that draws, through stable-diffusion.cpp (ios/brush.sh builds it). Its three files are only mapped
// into memory, and it is there only while it draws.
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// Where its parts are: what draws, what understands the words, and what makes a picture of the result.
nonisolated struct BrushFiles: Sendable { let model: URL, words: URL, paint: URL }

#if canImport(diffusion)
import diffusion

actor Brush {
    private nonisolated let queue = DispatchSerialQueue(label: "brush", qos: .userInitiated)
    nonisolated var unownedExecutor: UnownedSerialExecutor { queue.asUnownedSerialExecutor() }
    static let steps: Int64 = 4

    /// Hears between two steps: tells how far it is, waits while the app is not in front, and ends it when it is not wanted.
    private final class Ear: Sendable {
        nonisolated(unsafe) var picture: OpaquePointer?
        let reins: Reins, tell: @Sendable (Double) -> Void
        init(_ r: Reins, _ t: @escaping @Sendable (Double) -> Void) { (reins, tell) = (r, t) }
    }

    func draw(_ prompt: String, width: Int, height: Int, with f: BrushFiles, _ reins: Reins, _ tell: @escaping @Sendable (Double) -> Void) throws -> Data {
        guard reins.go() else { throw CancellationError() }
        func ok(_ s: sd_status_t) throws { if s != SD_STATUS_OK { throw Failure(s == SD_STATUS_OUT_OF_MEMORY ? "There is not enough free memory to draw right now." : "The picture could not be made. Keep the app open while it draws, and try again.") } }
        sd_set_log_callback({ _, _, _ in }, nil, false)
        let o = sd_ctx_opt_create()
        defer { sd_opt_free(o) }
        for (k, u) in [("diffusion_model_path", f.model), ("llm_path", f.words), ("vae_path", f.paint)] { try ok(sd_opt_set_string(o, k, u.path(percentEncoded: false))) }
        try ok(sd_opt_set_bool(o, "enable_mmap", true))
        try ok(sd_opt_set_int(o, "n_threads", 4))
        var made: OpaquePointer?
        guard sd_ctx_create(o, &made) == SD_STATUS_OK, let context = made else { throw Failure("The model that draws could not be opened. Delete it in Settings and download it again.") }
        defer { sd_ctx_free(context) }

        let ear = Ear(reins, tell)
        ear.picture = context
        try ok(sd_ctx_set_progress_callback(context, { p, me in
            guard let p = p?.pointee, let me else { return }
            let ear = Unmanaged<Ear>.fromOpaque(me).takeUnretainedValue()
            if let s = p.stage, String(cString: s).contains("sampl"), p.total > 0 { ear.tell(Double(p.completed) / Double(p.total)) }
            if !ear.reins.go(), let c = ear.picture { sd_cancel_generation(c, SD_CANCEL_ALL) }
        }, Unmanaged.passUnretained(ear).toOpaque(), nil))

        let i = sd_img_gen_opt_create()
        defer { sd_opt_free(i) }
        try ok(sd_opt_set_string(i, "prompt", prompt))
        try ok(sd_opt_set_int(i, "width", Int64(width)))
        try ok(sd_opt_set_int(i, "height", Int64(height)))
        try ok(sd_opt_set_int(i, "seed", .random(in: 1 ... Int64(Int32.max))))
        try ok(sd_opt_set_int(i, "sample.steps", Self.steps))
        try ok(sd_opt_set_string(i, "sample.method", "euler"))
        try ok(sd_opt_set_float(i, "sample.guidance.txt_cfg", 1))
        var result: OpaquePointer?
        let end = withExtendedLifetime(ear) { sd_generate_image(context, i, &result) }
        defer { sd_result_free(result) }
        guard reins.go() else { throw CancellationError() }
        try ok(end)
        guard sd_result_get_image_count(result) > 0, let t = sd_result_get_image(result, 0) else { throw Failure("No picture came out.") }
        return try Self.png(t)
    }

    /// Three bytes for every point, row by row.
    private static func png(_ t: OpaquePointer) throws -> Data {
        guard sd_tensor_type(t) == sd_tensor_type_t(SD_TENSOR_U8), sd_tensor_rank(t) >= 3, sd_tensor_dim(t, 0) == 3, let raw = sd_tensor_data(t) else { throw Failure("The picture came in a form that is not known.") }
        let (w, h) = (Int(sd_tensor_dim(t, 1)), Int(sd_tensor_dim(t, 2))), bytes = Data(bytes: raw, count: w * h * 3)
        let out = NSMutableData()
        guard let from = CGDataProvider(data: bytes as CFData), let image = CGImage(width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 24, bytesPerRow: w * 3, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: [], provider: from, decode: nil, shouldInterpolate: true, intent: .defaultIntent),
              let to = CGImageDestinationCreateWithData(out, UTType.png.identifier as CFString, 1, nil) else { throw Failure("The picture could not be made.") }
        CGImageDestinationAddImage(to, image, nil)
        CGImageDestinationFinalize(to)
        return out as Data
    }
}
#else
/// The simulator, and an app that was built without it.
actor Brush {
    func draw(_ prompt: String, width: Int, height: Int, with _: BrushFiles, _ reins: Reins, _ tell: @escaping @Sendable (Double) -> Void) async throws -> Data {
        #if DEBUG && targetEnvironment(simulator)
        if ProcessInfo.processInfo.environment["CODING_PAINTER"] != nil {
            for i in 1 ... 4 {
                try await Task.sleep(for: .milliseconds(700))
                tell(Double(i) / 4)
            }
            guard reins.go(), let c = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { throw CancellationError() }
            for y in 0 ..< height {
                c.setFillColor(red: 0.2 + 0.7 * Double(y) / Double(height), green: 0.3, blue: 0.9 - 0.5 * Double(y) / Double(height), alpha: 1)
                c.fill(CGRect(x: 0, y: y, width: width, height: 1))
            }
            let out = NSMutableData()
            guard let image = c.makeImage(), let to = CGImageDestinationCreateWithData(out, UTType.png.identifier as CFString, 1, nil) else { throw CancellationError() }
            CGImageDestinationAddImage(to, image, nil)
            CGImageDestinationFinalize(to)
            return out as Data
        }
        #endif
        throw Failure("Drawing on the phone needs a real iPhone, not the simulator.")
    }
}
#endif
