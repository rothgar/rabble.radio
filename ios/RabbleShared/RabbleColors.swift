import SwiftUI
import UIKit

/// Mirrors the brand tokens in src/app/globals.css (docs/brand.md): cream
/// paper, Retro Teal ink, Rebel Red accent, Vintage Orange secondary, Mustard
/// highlight. Light theme only. Shared with RabbleWidgets so the Live
/// Activity and Dynamic Island use the same palette as the app.
enum RabbleColors {
    static let bg = dynamic(0xF1FAEE, 0x062B38)            // Cream White / deep teal
    static let surface = dynamic(0xF8FCF5, 0x0B3A4A)
    static let surfaceRaised = dynamic(0xFFFEF9, 0x114757)
    static let ink = dynamic(0x073B4C, 0xF1FAEE)           // Solid fill: teal on cream, cream on teal
    static let inkMuted = dynamic(0x073B4C, 0xF1FAEE, lightAlpha: 0.08, darkAlpha: 0.10)
    static let text = dynamic(0x073B4C, 0xF1FAEE)
    static let textSecondary = dynamic(0x3D6472, 0xB9D1D8)
    static let textTertiary = dynamic(0x537079, 0x98B5BE)
    static let textOnInk = dynamic(0xF1FAEE, 0x073B4C)
    /// Fixed white, never flips: pairs with `accent`/`live`, which are themselves fixed (or near-fixed)
    /// across appearances, unlike `ink`, which `textOnInk` pairs with. Mirrors DESIGN.md's on-primary
    /// (#ffffff) and Android's M3 `onPrimary = Color.White` in both color schemes.
    static let textOnAccent = Color(UIColor(hex: 0xFFFFFF))
    static let accent = dynamic(0xE32231, 0xE32231)        // Rebel Red
    static let accentHover = dynamic(0xBA2935, 0xF0515D)
    static let accentMuted = dynamic(0xE63946, 0xE63946, lightAlpha: 0.12, darkAlpha: 0.18)
    static let accent2 = dynamic(0xFF7F00, 0xFF7F00)       // Vintage Orange
    static let accent2Dark = dynamic(0x9E4E00, 0xFFC185)
    static let highlight = dynamic(0xF9C74F, 0xF9C74F)     // Mustard Yellow
    static let highlightMuted = dynamic(0xF9C74F, 0xF9C74F, lightAlpha: 0.35, darkAlpha: 0.22)
    /// Fixed teal on the mustard "Paid" tag, never flips (mirrors
    /// --color-highlight-text and Android's highlightText token): `ink`
    /// itself flips to cream in dark mode, which would be illegible on mustard.
    static let highlightText = dynamic(0x073B4C, 0x073B4C)
    static let border = dynamic(0x073B4C, 0xE9F4EC)
    static let divider = dynamic(0x073B4C, 0xF1FAEE, lightAlpha: 0.18, darkAlpha: 0.18)
    static let live = dynamic(0xE32231, 0xF0515D)
    static let liveText = dynamic(0xA32731, 0xF5A6AD)      // On-air badge label; `live` itself is for the dot/border only
    static let success = dynamic(0x2A9D8F, 0x3DB9A9)
    static let successText = dynamic(0x1C6E64, 0x7FE0D2)   // Status text; `success` itself is for fills/rings/borders only
    static let warning = dynamic(0xF9C74F, 0xF9C74F)
    static let warningText = dynamic(0x8A5A00, 0xF9C74F)   // Status text; `warning` itself is for fills/rings/borders only
    static let error = dynamic(0xE32231, 0xF0515D)

    /// A colour that follows the light/dark appearance (the user's choice in Appearance, or the system).
    static func dynamic(_ light: UInt32, _ dark: UInt32, lightAlpha: Double = 1, darkAlpha: Double = 1) -> Color {
        Color(UIColor { trait in
            trait.userInterfaceStyle == .dark ? UIColor(hex: dark, alpha: darkAlpha) : UIColor(hex: light, alpha: lightAlpha)
        })
    }
}

extension UIColor {
    convenience init(hex: UInt32, alpha: Double = 1) {
        self.init(
            red: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: alpha)
    }
}

extension Color {
    init(hex: UInt32) {
        self.init(
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255)
    }
}
