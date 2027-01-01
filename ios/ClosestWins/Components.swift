import SwiftUI

struct AvatarView: View {
    let id: String
    var size: CGFloat = 34

    var body: some View {
        let avatar = Names.avatar(id)
        Text(avatar.emoji)
            .font(.system(size: size * 0.58))
            .frame(width: size, height: size)
            .background(Color(hex: avatar.background), in: Circle())
            .overlay { Circle().strokeBorder(.white, lineWidth: 2) }
            .accessibilityHidden(true)
    }
}

/// The needle on a number line, drawn on the same 64-point grid as the web icon.
struct LogoMark: View {
    var size: CGFloat = 36

    var body: some View {
        Canvas { context, canvas in
            context.scaleBy(x: canvas.width / 64, y: canvas.height / 64)
            func line(_ x1: CGFloat, _ y1: CGFloat, _ x2: CGFloat, _ y2: CGFloat, _ width: CGFloat, _ color: Color) {
                var path = Path()
                path.move(to: CGPoint(x: x1, y: y1))
                path.addLine(to: CGPoint(x: x2, y: y2))
                context.stroke(path, with: .color(color), style: StrokeStyle(lineWidth: width, lineCap: .round))
            }
            context.fill(Path(roundedRect: CGRect(x: 0, y: 0, width: 64, height: 64), cornerRadius: 18), with: .color(Theme.pink))
            line(10, 44, 54, 44, 4, .white)
            for x in [18.0, 32, 46] { line(x, 40, x, 48, 3, .white) }
            line(38, 12, 32, 38, 5, Theme.sun)
            context.fill(Path(ellipseIn: CGRect(x: 27, y: 35, width: 10, height: 10)), with: .color(Theme.paper))
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

struct Wordmark: View {
    var body: some View {
        HStack(spacing: 8) {
            LogoMark(size: 32)
            Text(GameText.title.uppercased())
                .font(.display(20, relativeTo: .title3))
                .kerning(0.6)
                .foregroundStyle(Theme.sun)
        }
        .accessibilityElement(children: .combine)
    }
}

struct ScoreBadge: View {
    let band: ScoreBand

    private var colors: (background: Color, text: Color) {
        switch band {
        case .bullseye: (Theme.hit, Theme.hitInk)
        case .close: (Theme.mintSoft, Theme.mint)
        case .warm: (Theme.sunSoft, .white)
        case .ballpark: (Theme.coralSoft, Theme.coral)
        case .far: (Theme.plumSoft, Theme.plum)
        case .unanswered, .voided: (Theme.line, Theme.inkSoft)
        }
    }

    var body: some View {
        HStack(spacing: 5) {
            Text(band.symbol).accessibilityHidden(true)
            Text(band.label)
        }
        .font(.game(.subheadline, weight: .bold))
        .foregroundStyle(colors.text)
        .padding(.horizontal, 11)
        .padding(.vertical, 4)
        .background(colors.background, in: Capsule())
        .fixedSize()
    }
}

/// One line of a leaderboard or group standings.
struct RankRow: View {
    let row: BoardRow

    var body: some View {
        HStack(spacing: 10) {
            Text("\(row.rank)").font(.display(22)).foregroundStyle(row.rank <= 3 ? Theme.sun : .white).frame(minWidth: 28, alignment: .trailing)
            AvatarView(id: row.avatarId)
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 6) {
                    Text(row.name).font(.game(.body, weight: row.isViewer ? .bold : .regular)).lineLimit(1)
                    if row.isViewer {
                        Text("YOU").font(.game(.caption2, weight: .heavy)).foregroundStyle(Theme.paper)
                            .padding(.horizontal, 7).padding(.vertical, 2).background(Theme.sun, in: Capsule())
                    }
                }
                if let detail { Text(detail).font(.game(.caption)).foregroundStyle(Theme.inkSoft) }
            }
            Spacer(minLength: 4)
            Text(GameText.points(row.total)).font(.display(20))
        }
        .padding(8)
        .background(row.isViewer ? Theme.sunSoft : .clear, in: RoundedRectangle(cornerRadius: 12))
        .accessibilityElement(children: .combine)
    }

    private var detail: String? {
        guard let played = row.daysPlayed else { return nil }
        var parts = ["\(played) day\(played == 1 ? "" : "s")"]
        if let average = row.average { parts.append("avg \(GameText.points(average))") }
        if let counted = row.daysCounted, played > counted { parts.append("best \(counted) count") }
        return parts.joined(separator: " · ")
    }
}

struct ErrorText: View {
    let message: String

    init(_ message: String) { self.message = message }

    var body: some View {
        Text(message)
            .font(.game(.callout, weight: .semibold))
            .foregroundStyle(Theme.coral)
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
    }
}

struct LoadingView: View {
    var body: some View {
        ProgressView()
            .controlSize(.large)
            .tint(Theme.pink)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 60)
    }
}

struct MessageCard: View {
    let title: String
    var message: String?
    var action: String?
    var perform: () -> Void = {}

    var body: some View {
        VStack(spacing: 12) {
            Text(title).font(.display(26))
            if let message { Text(message).foregroundStyle(Theme.inkSoft) }
            if let action {
                Button(action, action: perform).buttonStyle(ChunkyButtonStyle.primary).padding(.top, 8)
            }
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .card(padding: 24)
    }
}

/// Answer first, then how the guess compares, the points, and the story behind the number.
struct RevealCard: View {
    let round: Round
    let reveal: Reveal
    let isDemo: Bool

    private var isHit: Bool { reveal.band == .bullseye }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Question \(round.position) of 5").smallLabel()
                Text(round.prompt).font(.game(.body, weight: .semibold)).foregroundStyle(Theme.inkSoft)
            }

            answerBox

            VStack(alignment: .leading, spacing: 2) {
                Text("Your guess").smallLabel()
                // Side by side when both fit on one line, stacked when the unit is long.
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .lastTextBaseline) {
                        guessText
                        Spacer(minLength: 12)
                        missLabel
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        guessText.minimumScaleFactor(0.5)
                        missLabel
                    }
                }
            }

            Rectangle().fill(Theme.line).frame(height: 2)

            HStack {
                ScoreBadge(band: reveal.band)
                Spacer()
                Text(reveal.voided ? "—" : "+\(GameText.points(reveal.score))")
                    .font(.display(28)).foregroundStyle(Theme.sun)
                Text("pts").font(.game(.callout, weight: .bold)).foregroundStyle(Theme.inkSoft)
            }

            if reveal.voided {
                Text("This question was voided for everyone\(reveal.voidedReason.map { ": \($0)" } ?? ".") It doesn't count toward anyone's score.")
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.sunSoft, in: RoundedRectangle(cornerRadius: 12))
            }
            if !reveal.explanation.isEmpty {
                Text(reveal.explanation).font(.game(.body)).lineSpacing(3)
            }
            source
        }
        .card(padding: 18)
    }

    private var answerBox: some View {
        VStack(spacing: 4) {
            if isHit {
                Text("◎ Nailed it")
                    .font(.display(14, relativeTo: .footnote)).kerning(1.5).textCase(.uppercase)
                    .foregroundStyle(Theme.hit)
                    .padding(.horizontal, 12).padding(.vertical, 3)
                    .background(Theme.hitInk, in: Capsule())
            }
            Text("The answer").font(.game(.footnote, weight: .bold)).textCase(.uppercase).kerning(0.8)
            Text(GameText.value(reveal.answer, round.scoringType, unit: round.unit))
                .font(.display(44, relativeTo: .largeTitle))
                .multilineTextAlignment(.center)
                .minimumScaleFactor(0.4)
                .lineLimit(2)
            if round.scoringType != .year, let words = GameText.words(reveal.answer) {
                Text("≈ \(words)").font(.game(.footnote, weight: .semibold))
            }
        }
        .foregroundStyle(isHit ? Theme.hitInk : .white)
        .padding(14)
        .frame(maxWidth: .infinity)
        .background(isHit ? Theme.hit : Theme.pink, in: RoundedRectangle(cornerRadius: 16))
        .shadow(color: isHit ? Theme.hit.opacity(0.5) : .clear, radius: 12)
        .accessibilityElement(children: .combine)
    }

    private var guessText: some View {
        Text(reveal.guess.map { GameText.value($0, round.scoringType, unit: round.unit) } ?? "—")
            .font(.display(28))
            .foregroundStyle(isHit ? Theme.hit : .white)
            .lineLimit(1)
    }

    private var missLabel: some View {
        Text(missText)
            .font(.game(.callout, weight: isHit ? .heavy : .semibold))
            .foregroundStyle(isHit ? Theme.hit : Theme.inkSoft)
    }

    private var missText: String {
        if let guess = reveal.guess {
            return GameText.describeMiss(type: round.scoringType, answer: reveal.answer, guess: guess, unit: round.unit)
        }
        return round.status == "timed_out" ? "Time ran out" : "No answer"
    }

    @ViewBuilder private var source: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let period = reveal.referencePeriod { Text("Reference period: \(period)") }
            if let link = reveal.sourceUrl, let url = URL(string: link), url.scheme == "https" || url.scheme == "http" {
                // Demo links were never verified, so they aren't called a source.
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(isDemo ? "Learn more:" : "Source:")
                    Link(destination: url) {
                        Text(reveal.sourceTitle ?? url.host() ?? link).underline().multilineTextAlignment(.leading)
                    }
                    .foregroundStyle(Theme.sky)
                }
            }
        }
        .font(.game(.footnote))
        .foregroundStyle(Theme.inkSoft)
    }
}
