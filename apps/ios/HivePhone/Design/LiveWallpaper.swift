import UIKit
import WebKit

/// A package's live wallpaper the computer draws, on the phone (docs/design/phone-look-2026-11-01.md):
/// its page in a web view of its own, kept nowhere, its files the computer's, under its policy. It is
/// told what the desktop tells one (live wallpaper protocol 1), everything it says is checked, it is
/// never touched and never has the keyboard, and it is off for good once it misbehaves.
final class LiveWallpaper: UIView, WKNavigationDelegate, WKURLSchemeHandler {
    enum Mode: String {
        case run, hold, still
    }

    private static let page = "__entry.html"
    private static let mostFiles = 16
    private static let mostRefused = 8
    private static let mostASecond = 120

    private let phone: Phone
    private let look: ComputerLook
    private let workspace: String
    /// Told once when it is off: whether its computer may yet give it.
    private let off: (Bool) -> Void
    private let origin = ViewOrigin(id: "wallpaper")!
    private var web: WKWebView?
    private var loading: [ObjectIdentifier: Task<Void, Never>] = [:]
    private var ready = false
    private var refused = 0
    private var heard = (second: 0, count: 0)
    private var mode = Mode.hold
    private var creatures: [WallpaperCreature] = []
    private var told: [String: String] = [:]

    init(phone: Phone, look: ComputerLook, workspace: String, off: @escaping (Bool) -> Void) {
        self.phone = phone
        self.look = look
        self.workspace = workspace
        self.off = off
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        let scripts = WKUserContentController()
        scripts.addUserScript(WKUserScript(
            source: viewBridge(), injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .page))
        scripts.add(Posts(self), contentWorld: .page, name: "hive")
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.setURLSchemeHandler(self, forURLScheme: ViewOrigin.scheme)
        configuration.userContentController = scripts
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        let web = WKWebView(frame: .zero, configuration: configuration)
        web.navigationDelegate = self
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.alpha = 0
        addSubview(web)
        self.web = web
        if let url = origin.url(of: Self.page) { web.load(URLRequest(url: url)) }
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not used")
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        web?.frame = bounds
        tell("viewport", viewport)
    }

    func set(_ mode: Mode) {
        self.mode = mode
        tell("mode", mode.rawValue)
    }

    func show(agents: [Agent]) {
        creatures = WallpaperCreature.of(agents)
        tell("creatures", creatures.map(\.said))
    }

    // MARK: What it is told

    private var viewport: [String: Any] {
        let scale = window?.screen.scale ?? 2
        return ["w": Int(bounds.width.rounded()), "h": Int(bounds.height.rounded()), "dpr": min(scale, 2)]
    }

    /// One part of what it is told, when it is not what it was told last.
    private func tell(_ part: String, _ value: Any) {
        guard ready else { return }
        post(["type": part, part: value], as: part)
    }

    private func post(_ message: [String: Any], as part: String) {
        guard let data = try? JSONSerialization.data(withJSONObject: message, options: .sortedKeys),
              let text = String(data: data, encoding: .utf8), told[part] != text
        else { return }
        told[part] = text
        web?.callAsyncJavaScript(
            "window.__hive.said(text)", arguments: ["text": text], in: nil, in: .page, completionHandler: nil)
    }

    private func hello() {
        ready = true
        let colors = look.colors
        post([
            "type": "hello", "protocol": 1, "viewport": viewport, "mode": mode.rawValue,
            "look": [
                "page": colors["bg"] ?? "#000000", "text": colors["fg"] ?? "#ffffff",
                "attention": colors["warn"] ?? "#e8a64a", "dark": look.dark, "colour": look.wallpaper.colour,
                "mono": "ui-monospace, Menlo, monospace",
            ] as [String: Any],
            "creatures": creatures.map(\.said), "tiles": [Any](), "seeThrough": false,
        ], as: "hello")
    }

    // MARK: What it says

    fileprivate func said(_ text: String) {
        guard web != nil else { return }
        let second = Int(ProcessInfo.processInfo.systemUptime)
        heard = heard.second == second ? (second, heard.count + 1) : (second, 1)
        guard heard.count <= Self.mostASecond else { return stop() }
        switch WallpaperSaid(text, creatures: Set(creatures.map(\.id))) {
        case .ready(let version):
            if version > 1 { return stop() }
            if !ready { hello() }
        case .drawn:
            UIView.animate(withDuration: 0.4) { self.web?.alpha = 1 }
        case .hover:
            break
        case nil:
            refused += 1
            if refused >= Self.mostRefused { stop() }
        }
    }

    private func stop(mayCome: Bool = false) {
        guard let web else { return }
        self.web = nil
        web.configuration.userContentController.removeAllScriptMessageHandlers()
        web.navigationDelegate = nil
        web.stopLoading()
        web.removeFromSuperview()
        off(mayCome)
    }

    // MARK: Its files

    func webView(_ webView: WKWebView, start urlSchemeTask: any WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url else {
            return urlSchemeTask.didFailWithError(URLError(.badURL))
        }
        guard let path = origin.path(of: url), loading.count < Self.mostFiles else {
            return answer(urlSchemeTask, ViewOrigin.answer(url, with: nil))
        }
        let id = ObjectIdentifier(urlSchemeTask as AnyObject)
        let (phone, device, workspace) = (self.phone, look.device, self.workspace)
        loading[id] = Task { [weak self] in
            let file = try? await phone.wallpaperFile(device: device, workspace: workspace, path: path)
            // Stopped meanwhile: WebKit wants nothing more of it.
            guard let self, self.loading.removeValue(forKey: id) != nil else { return }
            self.answer(urlSchemeTask, ViewOrigin.answer(url, with: file))
            if file == nil, path == Self.page { self.stop(mayCome: true) }
        }
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: any WKURLSchemeTask) {
        loading.removeValue(forKey: ObjectIdentifier(urlSchemeTask as AnyObject))?.cancel()
    }

    private func answer(_ task: any WKURLSchemeTask, _ served: ViewOrigin.Served?) {
        guard let served else { return task.didFailWithError(URLError(.badServerResponse)) }
        task.didReceive(served.response)
        task.didReceive(served.data)
        task.didFinish()
    }

    // MARK: Where it may go

    func webView(
        _ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
    ) {
        decisionHandler(navigationAction.request.url.flatMap { origin.path(of: $0) } == Self.page ? .allow : .cancel)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        stop()
    }

    /// The user content controller holds its handlers strongly, so this holds the wallpaper weakly.
    private final class Posts: NSObject, WKScriptMessageHandler {
        private weak var wallpaper: LiveWallpaper?

        init(_ wallpaper: LiveWallpaper) {
            self.wallpaper = wallpaper
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.frameInfo.isMainFrame, let text = message.body as? String else { return }
            wallpaper?.said(text)
        }
    }
}

/// What a live wallpaper may say, with its own keys and no others.
enum WallpaperSaid: Equatable {
    case ready(Int)
    case drawn
    case hover(String?)

    /// Nil for anything else, and for a creature it was not told of.
    init?(_ text: String, creatures: Set<String>) {
        guard let said = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] else { return nil }
        switch (said["type"] as? String, Set(said.keys)) {
        case ("ready", ["type", "protocol"]):
            guard let version = said["protocol"] as? Int else { return nil }
            self = .ready(version)
        case ("drawn", ["type"]):
            self = .drawn
        case ("hover", ["type", "id"]):
            if said["id"] is NSNull {
                self = .hover(nil)
            } else if let id = said["id"] as? String, creatures.contains(id) {
                self = .hover(id)
            } else {
                return nil
            }
        default:
            return nil
        }
    }
}

/// One agent's creature in a live wallpaper, as the desktop's roster picks it (live/roster.ts): the
/// same kind for every agent of a program, the same size for an agent wherever it is drawn.
struct WallpaperCreature: Equatable {
    let id: String
    let agent: String?
    let kind: Double
    let size: Double
    let state: String

    private static let most = 8

    var said: [String: Any] {
        ["id": id, "agent": agent as Any? ?? NSNull(), "kind": kind, "size": size, "state": state]
    }

    /// At most eight: those that need the person first, then those at work, in the agents' own order.
    static func of(_ agents: [Agent]) -> [WallpaperCreature] {
        let ranked = agents.enumerated().map { place, agent in (place, rank(agent), agent) }
        return ranked.sorted { ($0.1, $0.0) < ($1.1, $1.0) }.prefix(most).sorted { $0.0 < $1.0 }.map { _, rank, agent in
            let id = "\(agent.at.workspace)/\(agent.at.tile)"
            return WallpaperCreature(
                id: id, agent: agent.program?.id, kind: hash(agent.program?.id ?? ""), size: 0.78 + 0.22 * hash(id),
                state: ["needs-you", "working", "ready", "resting"][rank])
        }
    }

    private static func rank(_ agent: Agent) -> Int {
        if agent.waiting != nil { return 0 }
        switch agent.state {
        case .working: return 1
        case .exited: return 3
        default: return 2
        }
    }

    /// From 0 to 1, as the desktop works it out from the same words.
    static func hash(_ words: String) -> Double {
        var sum: Int32 = 0
        for unit in words.utf16 { sum = sum &* 31 &+ Int32(unit) }
        var h = (sum &* 374_761_393) ^ (Int32(words.utf16.count) &* 668_265_263) ^ (5 &* 1_442_695_041)
        func shifted(_ by: UInt32) -> Int32 { Int32(bitPattern: UInt32(bitPattern: h) >> by) }
        h = (h ^ shifted(13)) &* 1_274_126_177
        h ^= shifted(16)
        return Double(UInt32(bitPattern: h)) / 4_294_967_296
    }
}
