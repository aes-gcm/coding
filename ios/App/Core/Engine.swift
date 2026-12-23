// A model that runs on the phone itself, through llama.cpp (ios/engine.sh fetches it). Everything here happens on one
// thread, one thing after the other: a model in memory cannot do two things at once.
import Foundation
import Synchronization

/// Holds an answer that is being written: for good, or while the app is not in front, when iOS allows no work on the GPU.
nonisolated final class Reins: Sendable {
    private let stopped = Atomic(false)
    private static let waiting = Atomic(false)

    func stop() { stopped.store(true, ordering: .relaxed) }
    static func hold(_ on: Bool) { waiting.store(on, ordering: .relaxed) }

    /// Waits as long as it has to. False: it is over.
    func go() -> Bool {
        while !stopped.load(ordering: .relaxed), Self.waiting.load(ordering: .relaxed) { usleep(50_000) }
        return !stopped.load(ordering: .relaxed)
    }
}

/// Bytes that become text as soon as whole letters are there: a letter may be spread over several tokens.
nonisolated struct Letters {
    private var held: [UInt8] = []

    mutating func take(_ bytes: some Sequence<UInt8>) -> String {
        held += bytes
        // At most the last three bytes can be the beginning of a letter.
        for cut in 0 ... min(3, held.count) {
            guard let s = String(validating: held.dropLast(cut), as: UTF8.self) else { continue }
            held = Array(held.suffix(cut))
            return s
        }
        defer { held = [] }
        return String(decoding: held, as: UTF8.self)
    }
}

/// How a family of models wants a conversation to be written down.
nonisolated struct Script: Sendable {
    /// `marks` holds signs that only we may write; what a person or a model wrote stays plain text, whatever is in it.
    enum Part: Equatable { case marks(String), plain(String) }

    var first = ""
    let begin: String, end: String, model: String
    /// In the instructions: that it shall think.
    var think = ""
    /// Before an answer, with and without thoughts; what ends the thoughts; and what we write when it thinks too long.
    let thoughts: String, noThoughts: String, thoughtsEnd: String, enough: String
    let heat: Float, best: Int32, share: Float, again: Float
    /// Whether we know how it asks for tools.
    var calls = false

    static let qwen = Script(begin: "<|im_start|>", end: "<|im_end|>\n", model: "assistant", thoughts: "<think>\n", noThoughts: "<think>\n\n</think>\n\n", thoughtsEnd: "</think>",
                             enough: "\n\nThat is enough thinking; now the answer.\n</think>\n\n", heat: 0.7, best: 20, share: 0.8, again: 1.05)
    static let gemma = Script(first: "<bos>", begin: "<|turn>", end: "<turn|>\n", model: "model", think: "<|think|>\n", thoughts: "<|channel>thought\n", noThoughts: "", thoughtsEnd: "<channel|>",
                              enough: "\nThat is enough thinking; now the answer.<channel|>", heat: 1, best: 64, share: 0.95, again: 1, calls: true)
    static func of(_ architecture: String) -> Script? { architecture.hasPrefix("gemma4") ? .gemma : architecture.hasPrefix("qwen") ? .qwen : nil }

    private func turn(_ who: String, _ text: String, marks: String = "") -> [Part] { [.marks("\(begin)\(who)\n\(marks)"), .plain(text.trimmingCharacters(in: .whitespacesAndNewlines)), .marks(end)] }
    func head(_ instructions: String, thinks: Bool, tools: [Provider.Offer] = []) -> [Part] {
        let marks = thinks ? think : ""
        guard !tools.isEmpty else { return [.marks(first)] + (instructions.isEmpty && marks.isEmpty ? [] : turn("system", instructions, marks: marks)) }
        return [.marks(first), .marks("\(begin)system\n\(marks)"), .plain(instructions)] + tools.flatMap(Gemma.offer) + [.marks(end)]
    }
    func said(_ t: Provider.Turn) -> [Part] {
        if !t.user, !t.rounds.isEmpty { return [.marks("\(begin)\(model)\n")] + done(t.rounds) + (t.text.isEmpty ? [] : [.plain(t.text), .marks(end)]) }
        // It gets words only.
        return turn(t.user ? "user" : model, (t.photos.isEmpty ? "" : "[\(t.photos.count == 1 ? "A photo" : "\(t.photos.count) photos") that you cannot see]\n") + t.text)
    }
    /// What it did and what came of it, in one go with what it says next.
    private func done(_ r: [Provider.Round]) -> [Part] {
        r.flatMap { r in (r.text.isEmpty ? [] : [.plain(r.text)]) + (calls ? r.calls.flatMap(Gemma.call) + r.calls.flatMap(Gemma.result) : []) }
    }
    func answer(thinks: Bool) -> [Part] { [.marks("\(begin)\(model)\n" + (thinks ? thoughts : noThoughts))] }
}

/// How the Gemma family writes tools down. Texts stand between signs of their own, so they can hold anything.
nonisolated enum Gemma {
    private static let quote = "<|\"|>"
    private static func text(_ s: String) -> [Script.Part] { [.marks(quote), .plain(s), .marks(quote)] }
    private static func list(_ all: [[Script.Part]], _ open: String, _ close: String) -> [Script.Part] {
        [.plain(open)] + all.enumerated().flatMap { $0.offset == 0 ? $0.element : [.plain(",")] + $0.element } + [.plain(close)]
    }
    private static func value(_ j: JSON) -> [Script.Part] {
        switch j {
        case .string(let s): text(s)
        case .array(let a): list(a.map(value), "[", "]")
        case .object(let o): list(o.sorted { $0.key < $1.key }.map { [.plain("\($0.key):")] + value($0.value) }, "{", "}")
        default: [.plain(String(decoding: j.data, as: UTF8.self))]
        }
    }
    private static func field(_ j: JSON) -> [Script.Part] {
        var all: [[Script.Part]] = []
        if let d = j["description"].string { all.append([.plain("description:")] + text(d)) }
        if !j["enum"].array.isEmpty { all.append([.plain("enum:")] + value(j["enum"])) }
        all.append([.plain("type:")] + text((j["type"].string ?? "string").uppercased()))
        return list(all, "{", "}")
    }

    static func offer(_ t: Provider.Offer) -> [Script.Part] {
        let fields = t.input["properties"].object.sorted { $0.key < $1.key }.map { [.plain("\($0.key):")] + field($0.value) }
        var inside: [[Script.Part]] = fields.isEmpty ? [] : [[.plain("properties:")] + list(fields, "{", "}")]
        if !t.input["required"].array.isEmpty { inside.append([.plain("required:")] + value(t.input["required"])) }
        inside.append([.plain("type:")] + text("OBJECT"))
        return [.marks("<|tool>"), .plain("declaration:\(t.name){description:")] + text(t.about) + [.plain(",parameters:")] + list(inside, "{", "}") + [.plain("}"), .marks("<tool|>")]
    }
    static func call(_ c: Provider.Call) -> [Script.Part] { [.marks("<|tool_call>"), .plain("call:\(c.name)")] + value(c.json) + [.marks("<tool_call|>")] }
    static func result(_ c: Provider.Call) -> [Script.Part] { [.marks("<|tool_response>"), .plain("response:\(c.name){value:")] + text(c.output) + [.plain("}"), .marks("<tool_response|>")] }

    /// "call:name{key:<|"|>text<|"|>,n:3}" as a name and JSON. Small models leave signs out now and then; what can be
    /// understood is.
    static func read(_ s: String) -> (name: String, input: JSON)? {
        guard let open = s.firstIndex(of: "{") else { return nil }
        let name = s[..<open].replacing("call:", with: "").trimmingCharacters(in: .whitespacesAndNewlines)
        var rest = s[open...]
        guard !name.isEmpty, let j = parse(&rest) else { return nil }
        return (name, j)
    }

    private static func blank(_ s: inout Substring) { s = s.drop(while: \.isWhitespace) }
    private static func quoted(_ s: inout Substring) -> String? {
        for q in [quote, "\""] where s.hasPrefix(q) {
            let from = s.dropFirst(q.count)
            guard let end = from.range(of: q) else {
                // Never closed: everything up to the end of the call.
                defer { s = "" }
                return String(from).trimmingCharacters(in: .init(charactersIn: "}"))
            }
            s = from[end.upperBound...]
            return String(from[..<end.lowerBound])
        }
        return nil
    }
    private static func parse(_ s: inout Substring) -> JSON? {
        blank(&s)
        if let t = quoted(&s) { return .string(t) }
        if s.first == "{" || s.first == "[" {
            let object = s.first == "{", close: Character = object ? "}" : "]"
            var fields: [String: JSON] = [:], all: [JSON] = []
            s = s.dropFirst()
            while true {
                blank(&s)
                if s.first == "," { s = s.dropFirst(); continue }
                guard let c = s.first, c != close else { break }
                if object {
                    guard let key = quoted(&s) ?? s.firstIndex(of: ":").map({ i in defer { s = s[i...] }; return String(s[..<i]).trimmingCharacters(in: .whitespacesAndNewlines) }) else { return nil }
                    blank(&s)
                    guard s.first == ":" else { return nil }
                    s = s.dropFirst()
                    guard let v = parse(&s) else { return nil }
                    fields[key] = v
                } else {
                    guard let v = parse(&s) else { return nil }
                    all.append(v)
                }
            }
            s = s.dropFirst()
            return object ? .object(fields) : .array(all)
        }
        let word = s.prefix { !",}]".contains($0) }
        guard !word.isEmpty else { return nil }
        s = s.dropFirst(word.count)
        let w = word.trimmingCharacters(in: .whitespacesAndNewlines)
        return w == "true" ? .bool(true) : w == "false" ? .bool(false) : w == "null" ? .null : Double(w).map(JSON.number) ?? .string(w)
    }
}

#if canImport(llama)
import llama

actor Engine {
    private nonisolated let queue = DispatchSerialQueue(label: "engine", qos: .userInitiated)
    nonisolated var unownedExecutor: UnownedSerialExecutor { queue.asUnownedSerialExecutor() }

    private var file: URL?
    private var model: OpaquePointer?
    private var context: OpaquePointer?
    private var batch: OpaquePointer?
    private var vocab: OpaquePointer?
    private var script = Script.qwen
    /// What the model has read and written so far, …
    private var read: [llama_token] = []
    /// … and how it was after the last message of the user. Its memory cannot simply be cut there (part of it is one state
    /// that changes with every word), but it can be put back to that place: then only what is new has to be read.
    private var mark: (count: Int, state: [UInt8])?

    static let most = 512
    /// Longer answers of a small model go round in circles.
    static let longest = 4096

    func wake(_ f: URL) throws {
        if file == f, context != nil { return }
        sleep()
        llama_log_set({ _, _, _ in }, nil)
        llama_backend_init()
        var m = llama_model_default_params()
        #if targetEnvironment(simulator)
        m.n_gpu_layers = 0
        #endif
        let size = Double((try? f.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
        #if os(iOS)
        // The file is only mapped into memory; what counts against the limit of an app is the rest, less than one gigabyte.
        let free = os_proc_available_memory()
        guard Double(ProcessInfo.processInfo.physicalMemory) > size + 3.5e9, free == 0 || free > 1_200_000_000 else { throw Failure("This iPhone does not have enough memory for this model.") }
        #endif
        guard let model = llama_model_load_from_file(f.path(percentEncoded: false), m) else { throw Failure("The model could not be opened. Delete it in Settings and download it again.") }
        self.model = model
        vocab = llama_model_get_vocab(model)
        var name = [CChar](repeating: 0, count: 64)
        llama_model_meta_val_str(model, "general.architecture", &name, name.count)
        guard let s = Script.of(String(decoding: name.prefix { $0 != 0 }.map(UInt8.init(bitPattern:)), as: UTF8.self)) else {
            sleep()
            throw Failure("This app does not know how to talk to this model.")
        }
        script = s
        var c = llama_context_default_params()
        // How far back it remembers, in tokens.
        c.n_ctx = ProcessInfo.processInfo.physicalMemory > 9_000_000_000 ? 16384 : 8192
        c.n_batch = UInt32(Self.most)
        c.n_ubatch = UInt32(Self.most)
        c.n_threads = 4
        c.n_threads_batch = 4
        guard let context = llama_init_from_model(model, c) else {
            sleep()
            throw Failure("There is not enough free memory for this model right now.")
        }
        self.context = context
        batch = llama_batch_ext_init(context)
        file = f
    }

    /// Give the memory back.
    func sleep() {
        if let batch { llama_batch_ext_free(batch) }
        if let context { llama_free(context) }
        if let model { llama_model_free(model) }
        (batch, context, model, vocab, file, read, mark) = (nil, nil, nil, nil, nil, [], nil)
    }

    private func tokens(_ parts: [Script.Part]) -> [llama_token] {
        parts.flatMap { p -> [llama_token] in
            let (text, marks) = switch p { case .marks(let s): (s, true); case .plain(let s): (s, false) }
            guard !text.isEmpty else { return [] }
            var out = [llama_token](repeating: 0, count: text.utf8.count + 8)
            let n = llama_tokenize(vocab, text, Int32(text.utf8.count), &out, Int32(out.count), false, marks)
            return Array(out.prefix(max(0, Int(n))))
        }
    }

    private func bytes(_ t: llama_token, marks: Bool = false) -> [UInt8] {
        var b = [CChar](repeating: 0, count: 256)
        let n = llama_token_to_piece(vocab, t, &b, Int32(b.count), 0, marks)
        return b.prefix(max(0, Int(n))).map(UInt8.init(bitPattern:))
    }

    /// Let it read. False: stopped on the way.
    private func feed(_ new: ArraySlice<llama_token>, _ reins: Reins) throws -> Bool {
        var rest = new
        while !rest.isEmpty {
            guard reins.go() else { return false }
            let part = rest.prefix(Self.most)
            llama_batch_ext_clear(batch)
            for (i, t) in part.enumerated() {
                let at = llama_batch_ext_add_token(batch, 0, t)
                var place = llama_pos(read.count + i)
                llama_batch_ext_set_pos(batch, at, &place)
            }
            llama_batch_ext_set_output_logits(batch, Int32(part.count - 1), true)
            guard llama_process(context, LLAMA_PROCESS_TYPE_DECODE, batch) == 0 else {
                forget()
                throw Failure("The model stopped working. Try again.")
            }
            read += part
            rest = rest.dropFirst(part.count)
        }
        return true
    }

    private func forget() {
        llama_memory_clear(llama_get_memory(context), true)
        (read, mark) = ([], nil)
    }

    /// Make what it has read a beginning of `all`, and as much of it as possible.
    private func rewind(to all: [llama_token]) {
        if all.starts(with: read) { return }
        if let m = mark, all.starts(with: read.prefix(m.count)), llama_state_seq_set_data_ext(context, m.state, m.state.count, 0, llama_state_seq_flags(LLAMA_STATE_SEQ_FLAGS_PARTIAL_ONLY)) == m.state.count,
           llama_memory_seq_rm(llama_get_memory(context), 0, llama_pos(m.count), -1) { read.removeSubrange(m.count...) } else { forget() }
    }

    private func remember() {
        let flags = llama_state_seq_flags(LLAMA_STATE_SEQ_FLAGS_PARTIAL_ONLY)
        var s = [UInt8](repeating: 0, count: llama_state_seq_get_size_ext(context, 0, flags))
        mark = llama_state_seq_get_data_ext(context, &s, s.count, 0, flags) == s.count ? (read.count, s) : nil
    }

    /// `thoughts`: how many tokens it may think before it answers; nil for not at all.
    func answer(_ turns: [Provider.Turn], instructions: String, thoughts: Int?, tools: [Provider.Offer] = [], _ reins: Reins, _ out: @Sendable (Provider.Piece) -> Void) throws {
        guard reins.go(), context != nil else { return }
        // The oldest messages are left out when there is no room for all and an answer; several at once, so that the next
        // answers begin with the same ones and nothing has to be read again.
        let room = Int(llama_n_ctx(context)) - 1024 - (thoughts ?? 0)
        let tools = script.calls ? tools : []
        let first = tokens(script.head(instructions, thinks: thoughts != nil, tools: tools))
        var said = turns.map { tokens(script.said($0)) }
        while said.count > 1, first.count + said.reduce(0, { $0 + $1.count }) > room { said.removeFirst(min(8, said.count - 1)) }
        while said.count > 1, turns[turns.count - said.count].user == false { said.removeFirst() }
        let all = first + said.joined()
        guard all.count <= room else { throw Failure("This is too long for the model on this iPhone. Send a shorter part of it.") }

        rewind(to: all)
        if read.count < all.count || read.isEmpty {
            guard try feed(all[read.count...], reins) else { return }
            remember()
        }
        // After a tool it goes on in the middle of its answer.
        let goesOn = turns.last.map { !$0.user && !$0.rounds.isEmpty && $0.text.isEmpty } ?? false
        guard try feed(tokens(goesOn ? thoughts != nil ? [.marks(script.thoughts)] : [] : script.answer(thinks: thoughts != nil))[...], reins) else { return }

        let sampler = llama_sampler_chain_init(llama_sampler_chain_default_params())
        defer { llama_sampler_free(sampler) }
        llama_sampler_chain_add(sampler, llama_sampler_init_penalties(llama_vocab_n_tokens(vocab), 256, script.again, 0, 0))
        llama_sampler_chain_add(sampler, llama_sampler_init_top_k(script.best))
        llama_sampler_chain_add(sampler, llama_sampler_init_top_p(script.share, 1))
        llama_sampler_chain_add(sampler, llama_sampler_init_temp(tools.isEmpty ? script.heat : min(script.heat, 0.5)))
        llama_sampler_chain_add(sampler, llama_sampler_init_dist(.random(in: 0 ... .max)))

        let end = tokens([.marks(script.thoughtsEnd)]).first
        func sign(_ s: String) -> llama_token? { tools.isEmpty ? nil : tokens([.marks(s)]).first }
        let (callBegins, callEnds, resultBegins) = (sign("<|tool_call>"), sign("<tool_call|>"), sign("<|tool_response>"))
        var call: [UInt8]?, asked = 0
        // It thinks now and then without having been asked to.
        let thoughtBegins = script.thoughts.contains("channel") ? tokens([.marks("<|channel>")]).first : nil
        var most = thoughts ?? 0, skip = ""
        var thinking = thoughts != nil, count = 0, letters = Letters(), begun = false
        // After a tool it may not end without a word: the first one is chosen among those that say something.
        let talks = goesOn ? llama_sampler_chain_init(llama_sampler_chain_default_params()) : nil
        defer { if let talks { llama_sampler_free(talks) } }
        if let talks {
            let ends = Set([llama_vocab_eos(vocab), llama_vocab_eot(vocab), resultBegins ?? -1] + tokens([.marks(script.end)]).prefix(1)).filter { $0 >= 0 }.map { llama_logit_bias(token: $0, bias: -.infinity) }
            llama_sampler_chain_add(talks, llama_sampler_init_logit_bias(llama_vocab_n_tokens(vocab), Int32(ends.count), ends))
            llama_sampler_chain_add(talks, llama_sampler_init_top_k(script.best))
            llama_sampler_chain_add(talks, llama_sampler_init_top_p(0.9, 1))
            llama_sampler_chain_add(talks, llama_sampler_init_temp(0.7))
            llama_sampler_chain_add(talks, llama_sampler_init_dist(.random(in: 0 ... .max)))
        }
        var held = ""
        while reins.go() {
            let t = llama_sampler_sample(!begun && held.isEmpty && !thinking && call == nil && count < 6 ? talks ?? sampler : sampler, context, -1)
            if t == thoughtBegins, !thinking, call == nil {
                guard try feed([t], reins) else { return }
                (thinking, most, count, letters, skip) = (true, 300, 0, Letters(), "thought\n")
                continue
            }
            // It waits for what comes of its calls.
            let over = llama_vocab_is_eog(vocab, t) || (t == resultBegins && asked > 0)
            if t == callBegins, call == nil {
                guard try feed([t], reins) else { return }
                (call, thinking) = ([], false)
                continue
            }
            if let c = call {
                if over || t == callEnds || c.count > 20_000 {
                    if let r = Gemma.read(String(decoding: c, as: UTF8.self)) {
                        out(.call(asked, id: "call_\(UUID().uuidString.prefix(12))", name: r.name, input: String(decoding: r.input.data, as: UTF8.self)))
                        asked += 1
                    }
                    call = nil
                    if over || c.count > 20_000 { return }
                } else { call = c + bytes(t, marks: true) }
                guard try feed([t], reins) else { return }
                continue
            }
            if thinking, over || count >= most {
                guard try feed(tokens([.marks(script.enough)])[...], reins) else { return }
                (thinking, count, letters) = (false, 0, Letters())
                continue
            }
            if over {
                if !held.isEmpty { out(.text(held)) }
                return
            }
            guard count < Self.longest, read.count < Int(llama_n_ctx(context)) - 1 else { return out(.cut) }
            guard try feed([t], reins) else { return }
            count += 1
            if thinking, t == end {
                (thinking, count, letters) = (false, 0, Letters())
                continue
            }
            var s = letters.take(bytes(t))
            if thinking {
                // The name of the channel is no thought.
                while let c = skip.first, s.first == c { (skip, s) = (String(skip.dropFirst()), String(s.dropFirst())) }
                if !s.isEmpty { out(.thinking(s)) }
            } else {
                if !begun {
                    // Now and then it forgets the sign before a call, and writes "web_search{…" as if it were words.
                    held = String((held + s).drop(while: \.isWhitespace))
                    let names = tools.flatMap { ["\($0.name){", "call:\($0.name){"] }, starts = names + tools.map { "\($0.name):" }
                    // … or "remember: …", where there is only one thing to say.
                    let short = tools.first { held.hasPrefix("\($0.name):") && $0.input["required"].array.count == 1 }
                    if let t = short, let key = t.input["required"].strings.first {
                        (call, held) = (Array("call:\(t.name){\(key):<|\"|>\(held.dropFirst(t.name.count + 1).drop(while: \.isWhitespace))".utf8), "")
                        continue
                    }
                    if names.contains(where: held.hasPrefix) {
                        (call, held) = (Array(held.utf8), "")
                        continue
                    }
                    if held.isEmpty || starts.contains(where: { $0.hasPrefix(held) }) { continue }
                    (s, held) = (held, "")
                }
                if !s.isEmpty {
                    begun = true
                    out(.text(s))
                }
            }
        }
    }
}
#else
/// The simulator: llama.cpp is published for real iPhones only.
actor Engine {
    func sleep() {}
    func wake(_: URL) throws { throw Failure("A model on the phone needs a real iPhone, not the simulator.") }
    func answer(_: [Provider.Turn], instructions _: String, thoughts _: Int?, tools _: [Provider.Offer] = [], _: Reins, _: @Sendable (Provider.Piece) -> Void) throws {}
}
#endif
