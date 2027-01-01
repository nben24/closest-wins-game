import SwiftUI

extension Color {
    init(hex: UInt32) {
        self.init(
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255)
    }
}

/// The website's "Game-show night" theme (see .theme-gameshow in src/app/globals.css).
enum Theme {
    static let paper = Color(hex: 0x12153D)
    static let stageGlow = Color(hex: 0x2B3190)
    static let card = Color(hex: 0x1D2260)
    static let cardShadow = Color(hex: 0x0B0D2A)
    static let inkSoft = Color(hex: 0xC3C7EF)
    static let line = Color(hex: 0x363D99)
    static let label = Color(hex: 0xFF9EC0)
    static let sun = Color(hex: 0xFFD23F)
    static let sunShadow = Color(hex: 0xB8890A)
    static let sunSoft = Color(hex: 0x3D3619)
    static let pink = Color(hex: 0xFF3D7F)
    static let pinkShadow = Color(hex: 0xA61647)
    static let coral = Color(hex: 0xFF5C93)
    static let coralSoft = Color(hex: 0x4A1D55)
    static let mint = Color(hex: 0x3DDBD9)
    static let mintSoft = Color(hex: 0x123F5C)
    static let sky = Color(hex: 0x8DB8FF)
    static let plum = Color(hex: 0xCDB0FF)
    static let plumSoft = Color(hex: 0x2F2770)
    static let key = Color(hex: 0x272D7C)
    static let hit = Color(hex: 0x2FE08A)
    static let hitInk = Color(hex: 0x0C2B1D)
    static let hitSoft = Color(hex: 0x0F3A2C)
}

extension Font {
    static func display(_ size: CGFloat, relativeTo style: TextStyle = .title) -> Font {
        .custom("Anton-Regular", size: size, relativeTo: style)
    }

    static func game(_ style: TextStyle, weight: Weight = .regular) -> Font {
        .system(style, design: .rounded, weight: weight)
    }
}

/// Navy backdrop with a spotlight from above.
struct Stage<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        ZStack {
            Theme.paper.ignoresSafeArea()
            RadialGradient(colors: [Theme.stageGlow, Theme.paper], center: UnitPoint(x: 0.5, y: -0.15), startRadius: 0, endRadius: 520)
                .ignoresSafeArea()
            content
        }
        .foregroundStyle(.white)
        .font(.game(.body))
    }
}

extension View {
    func card(padding: CGFloat = 20, border: Color = Theme.line) -> some View {
        self
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background {
                RoundedRectangle(cornerRadius: 24).fill(Theme.cardShadow).offset(y: 6)
                RoundedRectangle(cornerRadius: 24).fill(Theme.card)
            }
            .overlay { RoundedRectangle(cornerRadius: 24).strokeBorder(border, lineWidth: 2) }
    }

    func smallLabel() -> some View {
        font(.game(.footnote, weight: .bold)).textCase(.uppercase).kerning(0.5).foregroundStyle(Theme.label)
    }
}

/// Chunky button with a hard shadow that sinks when pressed.
struct ChunkyButtonStyle: ButtonStyle {
    var fill = Theme.sun
    var text = Theme.paper
    var shadow = Theme.sunShadow
    @Environment(\.isEnabled) private var isEnabled

    static let primary = ChunkyButtonStyle()
    static let secondary = ChunkyButtonStyle(fill: Theme.pink, text: .white, shadow: Theme.pinkShadow)

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.display(20, relativeTo: .title3))
            .kerning(1.2)
            .textCase(.uppercase)
            .foregroundStyle(text)
            .frame(maxWidth: .infinity, minHeight: 54)
            .background {
                RoundedRectangle(cornerRadius: 16).fill(shadow).offset(y: configuration.isPressed ? 2 : 4)
                RoundedRectangle(cornerRadius: 16).fill(fill)
            }
            .offset(y: configuration.isPressed ? 2 : 0)
            .opacity(isEnabled ? 1 : 0.5)
    }
}
