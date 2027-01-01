import UIKit

/// The computer's colours, as the phone draws in them (docs/design/phone-look-2026-11-01.md): its
/// palette by token, and its terminal's.
struct ComputerColours: Equatable {
    let dark: Bool
    let palette: [String: UInt32]
    let terminal: TerminalPalette?

    init(_ look: ComputerLook) {
        dark = look.dark
        palette = look.colors.compactMapValues(Self.value)
        terminal = TerminalPalette(look.terminal)
    }

    static func == (one: Self, other: Self) -> Bool {
        one.dark == other.dark && one.palette == other.palette && one.terminal == other.terminal
    }

    /// `#rrggbb` as a number.
    static func value(_ hex: String) -> UInt32? {
        guard hex.count == 7, hex.hasPrefix("#") else { return nil }
        return UInt32(hex.dropFirst(), radix: 16)
    }
}

/// The computer's colours as a trait of the window: every colour of `Tones` is read again when they
/// change, in UIKit's views and SwiftUI's, sheets among them. Nil: the phone's own colours.
struct ComputerColoursTrait: UITraitDefinition {
    static let defaultValue: ComputerColours? = nil
    static let affectsColorAppearance = true
}
