import XCTest
@testable import HivePhone

/// The computer's look on the phone: its colours, what is kept of it, and what a live wallpaper may
/// say and is told.
@MainActor
final class ComputerLookTests: XCTestCase {
    private func look(bg: String = "#123456", kind: String = "none") -> ComputerLook {
        ComputerLook(
            device: "d", workspace: "w", dark: true, colors: ["bg": bg, "fg": "#fefefe", "warn": "orange"],
            terminal: TerminalLook(
                background: "#0a1b2c", foreground: "#ffffff", cursor: "#ffffff", selection: "#333333",
                ansi: Array(repeating: "#010203", count: 16)),
            wallpaper: Wallpaper(
                kind: kind, colour: true, brightness: 85, motion: true, panelTint: nil, contentTint: 20, revision: nil))
    }

    func testTheWindowsColoursAreTheComputersAndThePhonesOwnForWhatItDoesNotSay() {
        let window = UIWindow()
        let own = Tones.waiting.resolvedColor(with: UITraitCollection(userInterfaceStyle: .dark))
        window.overrideUserInterfaceStyle = .dark
        window.traitOverrides[ComputerColoursTrait.self] = ComputerColours(look())
        let traits = window.traitCollection
        XCTAssertEqual(Tones.background.resolvedColor(with: traits), Tones.rgb(0x123456))
        XCTAssertEqual(Tones.waiting.resolvedColor(with: traits), own, "a colour that is not #rrggbb")
        XCTAssertEqual(
            TerminalPalette(traits).background.components, [0x0a, 0x1b, 0x2c, 0xff].map { CGFloat($0) / 255 })
        XCTAssertEqual(
            ViewLook.theme(dark: true, increasedContrast: false, accent: nil, computer: ComputerColours(look())).colors["bg"],
            "#123456")
    }

    func testALookKeptComesBackAsItWas() throws {
        let kept = try JSONEncoder().encode(KeptLook(look(kind: "sunset")))
        XCTAssertEqual(try JSONDecoder().decode(KeptLook.self, from: kept).look, look(kind: "sunset"))
    }

    func testThePagesTintStaysReadableAndAChatIsSolidUntilTheComputersToolsAreNot() {
        XCTAssertEqual(WallpaperTint.page(nil), 0.92)
        XCTAssertEqual(WallpaperTint.page(10), 0.68)
        XCTAssertEqual(WallpaperTint.page(80), 0.8)
        XCTAssertNil(WallpaperTint.chat(nil))
        XCTAssertEqual(WallpaperTint.chat(20), 0.2)
    }

    func testALiveWallpaperSaysOnlyWhatTheProtocolHas() {
        let known: Set<String> = ["w/t"]
        XCTAssertEqual(WallpaperSaid(#"{"type":"ready","protocol":1}"#, creatures: known), .ready(1))
        XCTAssertEqual(WallpaperSaid(#"{"type":"drawn"}"#, creatures: known), .drawn)
        XCTAssertEqual(WallpaperSaid(#"{"type":"hover","id":null}"#, creatures: known), .hover(nil))
        XCTAssertEqual(WallpaperSaid(#"{"type":"hover","id":"w/t"}"#, creatures: known), .hover("w/t"))
        for wrong in [#"{"type":"hover","id":"w/other"}"#, #"{"type":"drawn","more":1}"#, #"{"type":"open"}"#, "drawn", "[]"] {
            XCTAssertNil(WallpaperSaid(wrong, creatures: known), wrong)
        }
    }

    /// The numbers the desktop's own roster (live/roster.ts) gives for the same words.
    func testAnAgentsCreatureIsTheOneTheDesktopDraws() {
        XCTAssertEqual(WallpaperCreature.hash("claude"), 0.1878158296458423, accuracy: 1e-12)
        XCTAssertEqual(WallpaperCreature.hash("codex"), 0.858339354628697, accuracy: 1e-12)
        XCTAssertEqual(WallpaperCreature.hash(""), 0.9270416311919689, accuracy: 1e-12)
        XCTAssertEqual(0.78 + 0.22 * WallpaperCreature.hash("workspace-é/tile-9"), 0.8471762583544478, accuracy: 1e-12)
    }
}
