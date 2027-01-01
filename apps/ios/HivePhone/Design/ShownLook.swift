import AVFoundation
import ImageIO
import Observation
import SwiftUI
import UIKit

/// The computer's look, as the app shows it: its colours, and what its wallpaper draws. The last one
/// is kept, and shown again before any computer is reached.
@MainActor
@Observable
final class ShownLook {
    /// What the wallpaper draws.
    enum Paper {
        case none
        case scene(WallpaperScene)
        case photo(UIImage)
        case video(AVQueuePlayer)
        case live(LiveWallpaper)

        /// It moves every frame, so nothing over it is blurred.
        var moves: Bool {
            switch self {
            case .video, .live: return true
            case .none, .scene, .photo: return false
            }
        }
    }

    private(set) var look: ComputerLook? = nil
    private(set) var colours: ComputerColours? = nil
    private(set) var paper = Paper.none

    @ObservationIgnored private let phone: Phone
    @ObservationIgnored private let kept: UserDefaults
    @ObservationIgnored private var looper: AVPlayerLooper? = nil
    /// What `paper` was made of, or is being made of.
    @ObservationIgnored private var drawn: ComputerLook? = nil
    /// It waits on a computer that was not reached, or did not answer.
    @ObservationIgnored private var waiting = false
    @ObservationIgnored private var reached = false
    @ObservationIgnored private var round = 0

    private static let key = "computer.look"

    init(phone: Phone, kept: UserDefaults = .standard) {
        self.phone = phone
        self.kept = kept
        if let data = kept.data(forKey: Self.key), let held = try? JSONDecoder().decode(KeptLook.self, from: data) {
            show(held.look)
        }
    }

    /// The overview changed: takes the look the core holds now. One computer gone takes its look
    /// with it; one only not heard from yet keeps it.
    func follow(_ overview: Overview) {
        let device = look?.device
        let reachable = overview.devices.contains { $0.id == (phone.look()?.device ?? device) && $0.reachable }
        let came = reachable && !reached
        reached = reachable
        if let now = phone.look() {
            if now != look { show(now) }
        } else if let device, !overview.devices.contains(where: { $0.id == device }) {
            show(nil)
        }
        if case .live(let live) = paper { live.show(agents: overview.agents) }
        if waiting, came { draw() }
    }

    func show(_ next: ComputerLook?) {
        look = next
        let now = next.map(ComputerColours.init)
        if now != colours { colours = now }
        kept.set(next.flatMap { try? JSONEncoder().encode(KeptLook($0)) }, forKey: Self.key)
        // A workspace opened or closed on the computer draws nothing again.
        var same = drawn
        same?.workspace = next?.workspace
        if same != next || (waiting && next?.workspace != nil) { draw() }
    }

    private func draw() {
        round += 1
        waiting = false
        drawn = look
        looper = nil
        guard let look else { return paper = .none }
        let wallpaper = look.wallpaper
        if let scene = WallpaperScene(rawValue: wallpaper.kind) { return paper = .scene(scene) }
        switch wallpaper.kind {
        case "image", "video":
            let video = wallpaper.kind == "video"
            paper = video ? .scene(.aurora) : .none
            guard let revision = wallpaper.revision else { return }
            let asked = round
            Task { await fetch(revision, video: video, of: look, round: asked) }
        case let kind where kind.hasPrefix("@"):
            guard let workspace = look.workspace else {
                waiting = true
                return paper = .scene(.mono)
            }
            paper = .live(LiveWallpaper(phone: phone, look: look, workspace: workspace) { [weak self, round] in
                // It misbehaved, or its computer did not give it: Mono instead.
                guard let self, self.round == round else { return }
                self.paper = .scene(.mono)
                self.waiting = $0
            })
        default:
            paper = .none
        }
    }

    private func fetch(_ revision: String, video: Bool, of look: ComputerLook, round asked: Int) async {
        let file = WallpaperFiles.url(revision, video: video)
        if !FileManager.default.fileExists(atPath: file.path) {
            guard let workspace = look.workspace,
                  let data = try? await phone.wallpaperMedia(device: look.device, workspace: workspace, revision: revision)
            else {
                if asked == round { waiting = true }
                return
            }
            await Task.detached { WallpaperFiles.keep(data, at: file) }.value
        }
        if video {
            // A kind of video iOS does not play leaves Aurora, as on the computer.
            guard (try? await AVURLAsset(url: file).load(.isPlayable)) == true, asked == round else { return }
            // Beside whatever the person listens to, never in its place.
            try? AVAudioSession.sharedInstance().setCategory(.ambient)
            let player = AVQueuePlayer()
            player.isMuted = true
            player.preventsDisplaySleepDuringVideoPlayback = false
            looper = AVPlayerLooper(player: player, templateItem: AVPlayerItem(url: file))
            paper = .video(player)
        } else {
            let photo = await Task.detached { WallpaperFiles.photo(at: file) }.value
            guard let photo, asked == round else { return }
            paper = .photo(photo)
        }
    }
}

/// The photo or video the computer's wallpaper draws, kept by its revision, one at a time.
enum WallpaperFiles {
    private static let folder = URL.cachesDirectory.appendingPathComponent("wallpaper", isDirectory: true)

    /// A revision is 16 hex digits, as the core checks.
    static func url(_ revision: String, video: Bool) -> URL {
        folder.appendingPathComponent(revision).appendingPathExtension(video ? "mp4" : "image")
    }

    static func keep(_ data: Data, at url: URL) {
        try? FileManager.default.removeItem(at: folder)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? data.write(to: url, options: .atomic)
    }

    /// Decoded no larger than a phone's screen draws it.
    static func photo(at url: URL) -> UIImage? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
        let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: 4096,
        ] as CFDictionary)
        return image.map { UIImage(cgImage: $0) }
    }
}

/// A look, as it is kept between launches.
struct KeptLook: Codable, Equatable {
    private let device: String
    private let workspace: String?
    private let dark: Bool
    private let colors: [String: String]
    private let background, foreground, cursor, selection: String
    private let ansi: [String]
    private let kind: String
    private let colour: Bool
    private let brightness: UInt8
    private let motion: Bool
    private let panelTint, contentTint: UInt8?
    private let revision: String?

    init(_ look: ComputerLook) {
        device = look.device
        workspace = look.workspace
        dark = look.dark
        colors = look.colors
        background = look.terminal.background
        foreground = look.terminal.foreground
        cursor = look.terminal.cursor
        selection = look.terminal.selection
        ansi = look.terminal.ansi
        kind = look.wallpaper.kind
        colour = look.wallpaper.colour
        brightness = look.wallpaper.brightness
        motion = look.wallpaper.motion
        panelTint = look.wallpaper.panelTint
        contentTint = look.wallpaper.contentTint
        revision = look.wallpaper.revision
    }

    var look: ComputerLook {
        ComputerLook(
            device: device, workspace: workspace, dark: dark, colors: colors,
            terminal: TerminalLook(
                background: background, foreground: foreground, cursor: cursor, selection: selection, ansi: ansi),
            wallpaper: Wallpaper(
                kind: kind, colour: colour, brightness: brightness, motion: motion, panelTint: panelTint,
                contentTint: contentTint, revision: revision))
    }
}

/// Gives the window the computer's colours, and its dark or light: sheets and alerts follow.
struct WindowLook: UIViewRepresentable {
    let colours: ComputerColours?

    func makeUIView(context: Context) -> Carrier { Carrier() }

    func updateUIView(_ view: Carrier, context: Context) {
        view.colours = colours
        view.give()
    }

    final class Carrier: UIView {
        var colours: ComputerColours?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            give()
        }

        func give() {
            guard let window, window.traitCollection[ComputerColoursTrait.self] != colours else { return }
            window.traitOverrides[ComputerColoursTrait.self] = colours
            window.overrideUserInterfaceStyle = colours.map { $0.dark ? .dark : .light } ?? .unspecified
        }
    }
}
