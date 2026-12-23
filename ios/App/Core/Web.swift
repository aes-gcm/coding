// The web for a model: searching as the computer does it (src/tools/web.ts), reading pages in a browser that nobody sees and
// that forgets everything, and requests to any address.
import Foundation
import PDFKit
import WebKit

nonisolated enum SearchService: String, CaseIterable, Codable, Sendable {
    case duckduckgo, serper, tavily, brave, exa
    var name: String { [.duckduckgo: "DuckDuckGo", .serper: "Serper", .tavily: "Tavily", .brave: "Brave", .exa: "Exa"][self]! }
    var about: String { [.duckduckgo: "Free, without a key", .serper: "Google's results, with a key from serper.dev", .tavily: "With a key from tavily.com", .brave: "With a key from brave.com/search/api", .exa: "With a key from exa.ai"][self]! }
}

nonisolated struct Found: Equatable, Sendable { var title: String, url: String, text: String }

nonisolated enum Search {
    private static func ask(_ url: String, _ headers: [String: String], _ body: JSON?) async throws -> JSON {
        var r = URLRequest(url: URL(string: url)!, timeoutInterval: 25)
        for (k, v) in headers { r.setValue(v, forHTTPHeaderField: k) }
        if let body {
            r.httpMethod = "POST"
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = body.data
        }
        let (d, response) = try await Web.session.data(for: r)
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0, j = (try? JSON.parse(d)) ?? .null
        guard code != 200 else { return j }
        let said = j["message"].string ?? j["error"]["message"].string ?? j["detail"]["error"].string ?? j["error"].string ?? ""
        if [401, 403].contains(code) { throw Failure("The search service did not accept the key. Do not try again; tell the user to look at it in Settings, Tools, Web. \(said)") }
        if [402, 432, 433].contains(code) || said.localizedCaseInsensitiveContains("credit") { throw Failure("The key of the search service has no credit left. Do not try again; tell the user. \(said)") }
        throw Failure("The search service answered \(code). \(said)")
    }

    static func run(_ q: String, with s: SearchService, key: String) async throws -> (answer: String?, [Found]) {
        guard s == .duckduckgo || !key.isEmpty else { throw Failure("There is no key for \(s.name). Tell the user to add one in Settings, Tools, Web, or to choose DuckDuckGo there.") }
        func list(_ j: JSON, _ url: String, _ text: String) -> [Found] { j.array.compactMap { r in r[url].string.map { .init(title: r["title"].string ?? $0, url: $0, text: String((r[text].string ?? "").prefix(500))) } } }
        switch s {
        case .duckduckgo: return (nil, try await duckduckgo(q))
        case .serper:
            let j = try await ask("https://google.serper.dev/search", ["X-API-KEY": key], ["q": .string(q), "num": 10])
            let box = j["answerBox"], graph = j["knowledgeGraph"]
            let answer = box["answer"].string ?? box["snippet"].string ?? graph["description"].string.map { "\(graph["title"].string ?? ""): \($0)" }
            return (answer, list(j["organic"], "link", "snippet"))
        case .tavily: return (nil, list(try await ask("https://api.tavily.com/search", ["Authorization": "Bearer \(key)"], ["query": .string(q), "max_results": 10, "search_depth": "basic"])["results"], "url", "content"))
        case .brave:
            var c = URLComponents(string: "https://api.search.brave.com/res/v1/web/search")!
            c.queryItems = [.init(name: "q", value: q), .init(name: "count", value: "10")]
            return (nil, list(try await ask(c.url!.absoluteString, ["X-Subscription-Token": key, "Accept": "application/json"], nil)["web"]["results"], "url", "description").map { .init(title: $0.title, url: $0.url, text: plain($0.text)) })
        case .exa: return (nil, list(try await ask("https://api.exa.ai/search", ["x-api-key": key], ["query": .string(q), "numResults": 10, "contents": ["text": ["maxCharacters": 400]]])["results"], "url", "text"))
        }
    }

    private static func duckduckgo(_ q: String) async throws -> [Found] {
        var c = URLComponents()
        c.queryItems = [.init(name: "q", value: q), .init(name: "kl", value: "wt-wt")]
        var r = URLRequest(url: URL(string: "https://html.duckduckgo.com/html/")!, timeoutInterval: 20)
        r.httpMethod = "POST"
        r.httpBody = Data((c.percentEncodedQuery ?? "").replacing("+", with: "%2B").utf8)
        r.setValue(Web.agent, forHTTPHeaderField: "User-Agent")
        if let (d, _) = try? await Web.session.data(for: r) {
            let found = results(String(decoding: d, as: UTF8.self))
            if !found.isEmpty { return found }
        }
        // It wants to see a real browser.
        c.scheme = "https"
        c.host = "html.duckduckgo.com"
        c.path = "/html/"
        let html = try await Browser.source(c.url!)
        let found = results(html)
        if found.isEmpty, html.localizedCaseInsensitiveContains("anomaly") || html.localizedCaseInsensitiveContains("challenge") { throw Failure("DuckDuckGo wants to see a person instead of a program right now. Try once more later, or tell the user that a key for another service helps: Settings, Tools, Web.") }
        return found
    }

    /// One block per result; advertisements are left out.
    static func results(_ html: String) -> [Found] {
        html.split(separator: /<div[^>]+class="[^"]*\bresults_links\b/).dropFirst().compactMap { b in
            guard b.prefixMatch(of: /[^>]*\bresult--ad\b/) == nil, let a = b.firstMatch(of: /<a\b([^>]*\bclass="result__a"[^>]*)>([\s\S]*?)<\/a>/), let href = a.1.firstMatch(of: /\bhref="([^"]+)"/) else { return nil }
            var url = plain(String(href.1))
            if let u = url.firstMatch(of: /[?&]uddg=([^&]+)/) { url = String(u.1).removingPercentEncoding ?? url }
            if url.hasPrefix("//") { url = "https:" + url }
            guard !url.contains("duckduckgo.com/y.js") else { return nil }
            return .init(title: plain(String(a.2)), url: url, text: b.firstMatch(of: /class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/).map { plain(String($0.1)) } ?? "")
        }.prefix(10).map { $0 }
    }

    /// HTML of one line as text.
    static func plain(_ s: String) -> String {
        let named = ["lt": "<", "gt": ">", "quot": "\"", "apos": "'", "nbsp": " ", "mdash": "—", "ndash": "–", "hellip": "…", "middot": "·", "laquo": "«", "raquo": "»", "lsquo": "‘", "rsquo": "’", "ldquo": "“", "rdquo": "”", "amp": "&"]
        return s.replacing(/<[^>]+>/, with: "").replacing(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/) { m in
            let n = m.1
            if n.hasPrefix("#x") { return UInt32(n.dropFirst(2), radix: 16).flatMap(UnicodeScalar.init).map { String(Character($0)) } ?? "" }
            if n.hasPrefix("#") { return UInt32(n.dropFirst()).flatMap(UnicodeScalar.init).map { String(Character($0)) } ?? "" }
            return named[n.lowercased()] ?? String(m.0)
        }.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

nonisolated enum Web {
    /// As on a computer: pages for phones hide half of their text behind buttons.
    static let agent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15"
    static let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 40
        c.timeoutIntervalForResource = 120
        c.httpCookieStorage = nil
        c.urlCache = nil
        return URLSession(configuration: c)
    }()

    static func address(_ s: String) throws -> URL {
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let u = URL(string: t.contains("://") ? t : "https://" + t), ["https", "http"].contains(u.scheme?.lowercased()), u.host() != nil else { throw Failure("This is not a web address: \(s)") }
        return u
    }

    /// Something that is no page: text and JSON as they are, the words of a PDF.
    static func file(_ u: URL) async throws -> String {
        var r = URLRequest(url: u)
        r.setValue(agent, forHTTPHeaderField: "User-Agent")
        let (d, response) = try await session.data(for: r)
        let type = response.mimeType ?? "", code = (response as? HTTPURLResponse)?.statusCode ?? 200
        guard code < 400 else { throw Failure("The address answered \(code).") }
        if type == "application/pdf" || d.starts(with: Data("%PDF".utf8)) {
            guard let p = PDFDocument(data: d), let s = p.string, !s.isEmpty else { throw Failure("This PDF has no text in it, only pictures.") }
            return "[PDF, \(p.pageCount) pages]\n\(s)"
        }
        guard type.hasPrefix("text/") || type.contains("json") || type.contains("xml") || type.contains("javascript"), let s = String(data: d, encoding: .utf8) ?? String(data: d, encoding: .isoLatin1) else { throw Failure("This is not a page but a file: \(type), \(d.count) bytes.") }
        return s
    }
}

/// A browser that nobody sees. Every use is a new one, which knows nothing of the others and keeps nothing.
final class Browser: NSObject, WKNavigationDelegate {
    struct NoPage: Error {}
    private let view: WKWebView
    private var loaded: CheckedContinuation<Void, any Error>?
    private static var rules: WKContentRuleList?

    private init(_ c: WKWebViewConfiguration) {
        view = WKWebView(frame: .init(x: 0, y: 0, width: 1280, height: 1600), configuration: c)
        super.init()
        view.navigationDelegate = self
        view.customUserAgent = Web.agent
    }

    private static func make(light: Bool) async -> Browser {
        let c = WKWebViewConfiguration()
        c.websiteDataStore = .nonPersistent()
        c.mediaTypesRequiringUserActionForPlayback = .all
        if light {
            if rules == nil { rules = try? await WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "light", encodedContentRuleList: #"[{"trigger":{"url-filter":".*","resource-type":["image","media","font"]},"action":{"type":"block"}}]"#) }
            if let r = rules { c.userContentController.add(r) }
        }
        return Browser(c)
    }

    private func end(_ e: (any Error)?) {
        if let e { loaded?.resume(throwing: e) } else { loaded?.resume() }
        loaded = nil
    }
    func webView(_: WKWebView, didFinish _: WKNavigation!) { end(nil) }
    func webView(_: WKWebView, didFail _: WKNavigation!, withError e: any Error) { end(e) }
    func webView(_: WKWebView, didFailProvisionalNavigation _: WKNavigation!, withError e: any Error) { end(e) }
    func webView(_: WKWebView, decidePolicyFor r: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        guard r.isForMainFrame, let t = r.response.mimeType, !["text/html", "application/xhtml+xml"].contains(t) else { return .allow }
        end(NoPage())
        return .cancel
    }

    private func load(_ seconds: Double, _ start: () -> Void) async throws {
        let late = Task {
            try await Task.sleep(for: .seconds(seconds))
            // Whatever is there by now has to do.
            end(nil)
        }
        defer { late.cancel() }
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { c in
                loaded = c
                start()
            }
        } onCancel: { Task { @MainActor in self.end(CancellationError()) } }
    }

    /// Opens a page, waits until its text no longer grows, and asks it something.
    static func read(_ u: URL, _ question: String) async throws -> Any? {
        let b = await make(light: true)
        defer { b.view.stopLoading() }
        try await b.load(15) { b.view.load(URLRequest(url: u, timeoutInterval: 20)) }
        var had = -1
        for _ in 0 ..< 10 {
            let n = (try? await b.view.evaluateJavaScript("document.body ? document.body.innerText.length : 0")) as? Int ?? 0
            if n == had, n > 200 { break }
            had = n
            try await Task.sleep(for: .milliseconds(350))
        }
        return try await b.view.evaluateJavaScript(question)
    }

    static func source(_ u: URL) async throws -> String { try await read(u, "document.documentElement.outerHTML") as? String ?? "" }

    /// The words of a page, with its headings, lists and links.
    static func page(_ u: URL) async throws -> (title: String, address: String, text: String) {
        do {
            let r = try await read(u, words) as? [String: Any] ?? [:]
            let t = r["text"] as? String ?? ""
            guard !t.isEmpty else { throw Failure("The page is empty, or shows nothing without a person in front of it.") }
            return (r["title"] as? String ?? "", r["url"] as? String ?? u.absoluteString, t)
        } catch is NoPage { return ("", u.absoluteString, try await Web.file(u)) }
    }

    private static let words = #"""
    (() => {
      const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'IFRAME', 'SVG', 'CANVAS', 'NAV', 'FOOTER', 'BUTTON', 'TEMPLATE', 'DIALOG', 'SELECT']);
      const block = /^(P|DIV|SECTION|ARTICLE|UL|OL|TABLE|TR|BLOCKQUOTE|HEADER|DL|DT|DD|FIGURE|MAIN|FORM|ASIDE)$/;
      const line = (s) => s.trim().replace(/\s+/g, ' ');
      // Letters as letters: addresses in other scripts are three times as long otherwise.
      const plain = (u) => { try { const d = decodeURI(u); return /[\s()]/.test(d) ? u : d; } catch { return u; } };
      const read = (root) => {
        const out = [];
        const walk = (n) => {
          if (n.nodeType === 3) return void out.push(n.data.replace(/\s+/g, ' '));
          if (n.nodeType !== 1 || skip.has(n.tagName.toUpperCase()) || n.getAttribute('aria-hidden') === 'true' || getComputedStyle(n).display === 'none') return;
          const t = n.tagName;
          if (/^H[1-6]$/.test(t)) return void out.push('\n\n' + '#'.repeat(+t[1]) + ' ' + line(n.innerText) + '\n\n');
          if (t === 'BR') return void out.push('\n');
          if (t === 'PRE') return void out.push('\n```\n' + n.innerText + '\n```\n');
          if (t === 'IMG') return void (n.alt && out.push('[picture: ' + n.alt + ']'));
          if (t === 'A' && !n.querySelector('p,div,h1,h2,h3,h4,li')) { const x = line(n.innerText); return void (x && out.push(/^https?:/.test(n.href) && x.length < 200 && n.href.split('#')[0] !== location.href.split('#')[0] ? '[' + x + '](' + plain(n.href) + ')' : x)); }
          if (t === 'LI') out.push('\n- ');
          if (t === 'TD' || t === 'TH') out.push(' | ');
          const b = block.test(t);
          if (b) out.push('\n');
          for (const c of n.childNodes) walk(c);
          if (b) out.push('\n');
        };
        walk(root);
        return out.join('').replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
      };
      const main = document.querySelector('main, article, [role=main]');
      let text = main ? read(main) : '';
      if (text.length < 400 && document.body) text = read(document.body);
      return { title: document.title, url: location.href, text };
    })()
    """#

    /// JavaScript in a page of its own that can reach nothing. The process ends with it, also when it never comes to an end.
    static func calculate(_ code: String) async throws -> String {
        let b = await make(light: false)
        try await b.load(5) { b.view.loadHTMLString("<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'\">", baseURL: nil) }
        let (out, wrong): (String, String?) = try await withCheckedThrowingContinuation { c in
            var open = true
            func end(_ r: Result<(String, String?), any Error>) {
                guard open else { return }
                open = false
                c.resume(with: r)
            }
            b.view.callAsyncJavaScript(#"""
            const out = []; const show = (v) => typeof v === 'string' ? v : v === undefined ? 'undefined' : typeof v === 'function' || typeof v === 'bigint' ? String(v) : JSON.stringify(v, (k, x) => typeof x === 'bigint' ? String(x) : x, 1);
            console.log = console.info = console.warn = console.error = (...a) => out.push(a.map(show).join(' '));
            let v;
            try { try { v = await (0, eval)(code); } catch (e) { if (!(e instanceof SyntaxError)) throw e; const Later = Object.getPrototypeOf(async function () {}).constructor; let f; try { f = new Later('return (' + code + '\n)'); } catch { f = new Later(code); } v = await f(); } } catch (e) { return { error: String(e), out: out.join('\n') }; }
            if (v !== undefined) out.push(show(v));
            return { out: out.join('\n') };
            """#, arguments: ["code": code], in: nil, in: .page) { r in
                switch r {
                case .success(let v): end(.success(((v as? [String: Any])?["out"] as? String ?? "", (v as? [String: Any])?["error"] as? String)))
                case .failure(let e): end(.failure(Failure(e.localizedDescription)))
                }
            }
            Task {
                try? await Task.sleep(for: .seconds(15))
                // It is given up together with its page.
                end(.failure(Failure("It did not come to an end within 15 seconds.")))
            }
        }
        if let e = wrong { throw Failure([out, e].filter { !$0.isEmpty }.joined(separator: "\n")) }
        return out.isEmpty ? "Done, without a result. End with an expression, or use console.log." : out
    }
}

func webTools(_ box: ToolBox) -> [Tool] {
    [
        Tool(name: "web_search", kit: .web, about: "Search the web. Gives titles, addresses and a few words of each result; open_page reads one of them.", input: schema(["query": text("What to search for")], ["query"]),
             done: "Searched the web for", now: "Searching the web for", one: "searched the web", many: "searched the web # times", object: { $0["query"].string }) { [weak box] j in
            let q = try need(j, "query"), s = box?.settings ?? .init()
            let (answer, found) = try await Search.run(q, with: s.search, key: s.keys[s.search.rawValue]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "")
            guard !found.isEmpty || answer != nil else { return .init(text: "Nothing was found.") }
            return .init(text: (answer.map { ["Answer: \($0)"] } ?? []).joined() + found.enumerated().map { "\n\n\($0 + 1). \($1.title)\n\($1.url)\n\($1.text)" }.joined())
        },
        Tool(name: "open_page", kit: .web, about: "Read a web page, a PDF or a text file as text with its links. Long ones come in parts of 30000 characters: ask for the next part with \"from\".", input: schema(["url": text("The address"), "from": number("Where to go on, 0 for the beginning")], ["url"]),
             done: "Read", now: "Reading", one: "read a page", many: "read # pages", object: { ($0["url"].string).flatMap { URL(string: $0)?.host() ?? $0 }?.replacing(/^www\./, with: "") }) { j in
            let p = try await Browser.page(try Web.address(try need(j, "url"))), from = max(0, j["from"].int ?? 0)
            let part = p.text.dropFirst(from).prefix(30_000)
            guard !part.isEmpty else { throw Failure("The text ends at \(p.text.count).") }
            let more = p.text.count - from - part.count
            return .init(text: "\(p.title)\n\(p.address)\n\n\(part)" + (more > 0 ? "\n\n[\(more) more characters: go on with \"from\": \(from + part.count)]" : ""))
        },
        Tool(name: "http_request", kit: .web, about: "Send a request to any address, as curl does, and get the status, the headers and the body. For APIs; open_page is better for pages.",
             input: schema(["url": text("The address"), "method": text("GET if left out"), "headers": ["type": "object", "description": "Headers by their names", "additionalProperties": ["type": "string"]], "body": text("The body, as text")], ["url"]),
             done: "Sent a request to", now: "Sending a request to", one: "sent a request", many: "sent # requests", object: { ($0["url"].string).flatMap { URL(string: $0)?.host() ?? $0 } },
             asks: { j in
                 let m = (j["method"].string ?? "GET").uppercased()
                 return ["GET", "HEAD", "OPTIONS"].contains(m) ? nil : "Send this \(m) request to \(j["url"].string.flatMap { URL(string: $0)?.host() } ?? "this address")?"
             }) { j in
            var r = URLRequest(url: try Web.address(try need(j, "url")))
            r.httpMethod = (j["method"].string ?? "GET").uppercased()
            for (k, v) in j["headers"].object { r.setValue(v.string ?? String(decoding: v.data, as: UTF8.self), forHTTPHeaderField: k) }
            if let b = j["body"].string ?? (j["body"].isNull ? nil : String(decoding: j["body"].data, as: UTF8.self)), !b.isEmpty { r.httpBody = Data(b.utf8) }
            let (d, response) = try await Web.session.data(for: r)
            let h = response as? HTTPURLResponse
            let heads = (h?.allHeaderFields ?? [:]).map { "\($0.key): \($0.value)" }.sorted().prefix(30).joined(separator: "\n")
            let body = String(data: d, encoding: .utf8) ?? "[\(d.count) bytes that are no text]"
            return .init(text: "\(h?.statusCode ?? 0)\n\(heads)\n\n\(body.prefix(30_000))\(body.count > 30_000 ? "\n[\(body.count - 30_000) more characters]" : "")")
        },
    ]
}
