import AVFoundation
import SwiftUI
import UIKit

extension EnvironmentValues {
    /// The computer's wallpaper shows under this screen: cards let it through.
    @Entry var overWallpaper = false
}

/// The computer's built-in scenes, drawn as it draws them (styles.css, `.hm-wallpaper`).
enum WallpaperScene: String {
    case aurora, ember, ice, mesh, sunset, forest, nebula, mono

    var base: UInt32 {
        switch self {
        case .aurora: return 0x090c16
        case .ember: return 0x130a07
        case .ice: return 0x05111a
        case .mesh: return 0x0a0914
        case .sunset: return 0x160a0c
        case .forest: return 0x07140d
        case .nebula: return 0x0a0816
        case .mono: return 0x0b0d12
        }
    }

    var blooms: [UInt32] {
        switch self {
        case .aurora: return [0x4f46e5, 0x14b8a6, 0x7c3aed]
        case .ember: return [0xf97316, 0xdb2777, 0xfbbf24]
        case .ice: return [0x0ea5e9, 0x22d3ee, 0x6366f1]
        case .mesh: return [0x8b5cf6, 0xec4899, 0x3b82f6]
        case .sunset: return [0xf97316, 0xef4444, 0xfbbf24]
        case .forest: return [0x10b981, 0x34d399, 0x84cc16]
        case .nebula: return [0xa855f7, 0x6366f1, 0xec4899]
        case .mono: return [0x475569, 0x64748b, 0x334155]
        }
    }
}

/// How much of the page's colour lies over the wallpaper, from 0 to 1.
enum WallpaperTint {
    /// Under Home and Settings: the computer's panel tint, never so thin that text is hard to read.
    static func page(_ panel: UInt8?) -> Double {
        min(max(Double(panel ?? 92), 68), 92) / 100
    }

    /// Under a chat: the computer's tint of its tools; nil while those are solid, and so is the chat.
    static func chat(_ content: UInt8?) -> Double? {
        content.map { Double($0) / 100 }
    }
}

/// A page's ground: the wallpaper under a sheet of the page's colour, else that colour alone.
struct PageGround: ViewModifier {
    @Environment(ShownLook.self) private var look: ShownLook?
    @Environment(\.accessibilityReduceTransparency) private var solid
    @Environment(\.colorSchemeContrast) private var contrast

    private var shows: Bool {
        guard !solid, contrast != .increased, let look else { return false }
        if case .none = look.paper { return false }
        return true
    }

    func body(content: Content) -> some View {
        let shows = self.shows
        content
            .scrollContentBackground(.hidden)
            .environment(\.overWallpaper, shows)
            .background {
                if shows, let look {
                    WallpaperGround(look: look, tint: WallpaperTint.page(look.look?.wallpaper.panelTint), still: false)
                } else {
                    Look.background.ignoresSafeArea()
                }
            }
            .toolbarBackground(shows ? .hidden : .automatic, for: .navigationBar)
    }
}

/// A chat's ground: see-through only while the computer's tools are, and then the wallpaper holds still.
struct ChatGround: View {
    let look: ShownLook

    var body: some View {
        if let tint = WallpaperTint.chat(look.look?.wallpaper.contentTint) {
            WallpaperGround(look: look, tint: tint, still: true)
        } else {
            Look.background.ignoresSafeArea()
        }
    }
}

/// The wallpaper, with a sheet of the page's colour over it, `tint` of it.
struct WallpaperGround: View {
    let look: ShownLook
    let tint: Double
    /// It holds still, and sharp: behind a chat.
    let still: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var moving: Bool { !still && !reduceMotion && look.look?.wallpaper.motion == true }
    /// A photo or video is dimmed as on the computer.
    private var dim: Double { max(0, 1 - Double(look.look?.wallpaper.brightness ?? 85) / 100) }

    var body: some View {
        GeometryReader { space in
            ZStack {
                switch look.paper {
                case .none:
                    EmptyView()
                case .scene(let scene):
                    SceneView(scene: scene, moving: moving, size: space.size)
                        .id(moving)
                    Vignette()
                    LinearGradient(
                        stops: [.init(color: .white.opacity(0.06), location: 0), .init(color: .clear, location: 0.3)],
                        startPoint: .top, endPoint: .bottom)
                case .photo(let photo):
                    Image(uiImage: photo)
                        .resizable()
                        .scaledToFill()
                        .frame(width: space.size.width, height: space.size.height)
                        .blur(radius: still ? 0 : 18, opaque: true)
                        .saturation(still ? 1 : 1.3)
                    Vignette()
                    Color.black.opacity(dim)
                case .video(let player):
                    VideoGround(player: player, playing: moving)
                    Vignette()
                    Color.black.opacity(dim)
                case .live(let live):
                    Look.background
                    LiveGround(live: live, mode: still ? .hold : moving ? .run : .still)
                }
                Look.background.opacity(tint)
            }
            .frame(width: space.size.width, height: space.size.height)
            .clipped()
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// Darker towards the corners.
private struct Vignette: View {
    var body: some View {
        EllipticalGradient(
            stops: [.init(color: .clear, location: 0.4), .init(color: .black.opacity(0.6), location: 1)],
            center: .center, startRadiusFraction: 0, endRadiusFraction: 0.707)
    }
}

/// A built-in scene: three soft lights over its base, drifting slowly.
private struct SceneView: View {
    let scene: WallpaperScene
    let moving: Bool
    let size: CGSize
    @State private var drifted = false

    var body: some View {
        let (w, h) = (size.width, size.height)
        let side = max(w, h) * 0.75
        let small = max(w, h) * 0.55
        ZStack(alignment: .topLeading) {
            Color(uiColor: Tones.rgb(scene.base))
            bloom(0, side: side, opacity: 0.55, at: CGPoint(x: -0.12 * w, y: -0.22 * h))
                .scaleEffect(drifted ? 1.18 : 1)
                .offset(x: drifted ? 0.12 * w : 0, y: drifted ? 0.08 * h : 0)
                .animation(drift(34), value: drifted)
            bloom(1, side: side, opacity: 0.55, at: CGPoint(x: 1.16 * w - side, y: 1.28 * h - side))
                .scaleEffect(drifted ? 0.92 : 1.1)
                .offset(x: drifted ? -0.1 * w : 0, y: drifted ? -0.06 * h : 0)
                .animation(drift(42), value: drifted)
            bloom(2, side: small, opacity: 0.4, at: CGPoint(x: 0.38 * w, y: 0.28 * h))
                .scaleEffect(drifted ? 1.2 : 0.9)
                .offset(x: drifted ? -0.08 * w : 0, y: drifted ? 0.1 * h : 0)
                .animation(drift(50), value: drifted)
        }
        .frame(width: w, height: h, alignment: .topLeading)
        .onAppear { if moving { drifted = true } }
    }

    private func drift(_ seconds: Double) -> Animation? {
        moving ? .linear(duration: seconds).repeatForever(autoreverses: true) : nil
    }

    private func bloom(_ index: Int, side: CGFloat, opacity: Double, at corner: CGPoint) -> some View {
        let color = Color(uiColor: Tones.rgb(scene.blooms[index]))
        return RadialGradient(
            stops: [
                .init(color: color, location: 0), .init(color: color.opacity(0.55), location: 0.28),
                .init(color: color.opacity(0), location: 0.64),
            ],
            center: .center, startRadius: 0, endRadius: side * 0.707)
            .frame(width: side, height: side)
            .opacity(opacity)
            .offset(x: corner.x, y: corner.y)
    }
}

/// The video, filling the screen, playing only while it is seen and may move.
private struct VideoGround: UIViewRepresentable {
    let player: AVQueuePlayer
    let playing: Bool

    func makeUIView(context: Context) -> Screen {
        let view = Screen()
        view.screen.videoGravity = .resizeAspectFill
        return view
    }

    func updateUIView(_ view: Screen, context: Context) {
        view.playing = playing
        view.screen.player = player
        view.play()
    }

    final class Screen: UIView {
        override class var layerClass: AnyClass { AVPlayerLayer.self }
        var screen: AVPlayerLayer { layer as! AVPlayerLayer }
        var playing = false

        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window != nil { play() } else { screen.player?.pause() }
        }

        func play() {
            guard window != nil else { return }
            if playing { screen.player?.play() } else { screen.player?.pause() }
        }
    }
}

/// The live wallpaper's page, one for the app: the screen in sight has it.
private struct LiveGround: UIViewRepresentable {
    let live: LiveWallpaper
    let mode: LiveWallpaper.Mode

    func makeUIView(context: Context) -> Holder { Holder() }

    func updateUIView(_ view: Holder, context: Context) {
        view.live = live
        view.mode = mode
        view.take()
    }

    final class Holder: UIView {
        weak var live: LiveWallpaper?
        var mode = LiveWallpaper.Mode.hold

        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window != nil { take() } else if live?.superview === self { live?.set(.hold) }
        }

        func take() {
            guard window != nil, let live else { return }
            if live.superview !== self { addSubview(live) }
            live.frame = bounds
            live.set(mode)
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            if live?.superview === self { live?.frame = bounds }
        }
    }
}
