import Foundation

/// Player-facing text and formatting. Mirrors src/lib/format.ts, labels.ts, scoring.ts and share.ts.
enum GameText {
    static let title = "Closest Wins"
    static let tagline = "Five numbers a day. Closest guess wins."
    static let siteURL = "https://closest-wins-game.vercel.app"
    static let maxPointsPerDay = 5000
    private static let locale = Locale(identifier: "en_US")

    static func number(_ n: Double, maxDecimals: Int = 6) -> String {
        guard n.isFinite else { return "—" }
        return n.formatted(.number.locale(locale).precision(.fractionLength(0...maxDecimals)).rounded(rule: .toNearestOrAwayFromZero))
    }

    static func points(_ n: Int) -> String {
        n.formatted(.number.locale(locale))
    }

    /// Years have no thousands separator (1997, not 1,997).
    static func value(_ n: Double, _ type: ScoringType) -> String {
        type == .year ? String(format: "%.0f", n.rounded()) : number(n)
    }

    static func value(_ n: Double, _ type: ScoringType, unit: String) -> String {
        unit.isEmpty ? value(n, type) : "\(value(n, type)) \(unit)"
    }

    /// "1.5 million" style helper; nil when it wouldn't help.
    static func words(_ n: Double) -> String? {
        guard abs(n) >= 10_000 else { return nil }
        let units: [(Double, String)] = [(1e12, "trillion"), (1e9, "billion"), (1e6, "million"), (1e3, "thousand")]
        for (size, word) in units where abs(n) >= size {
            let x = n / size
            return "\(number(x, maxDecimals: x >= 100 ? 0 : 2)) \(word)"
        }
        return nil
    }

    static func describeMiss(type: ScoringType, answer: Double, guess: Double, unit: String) -> String {
        let diff = guess - answer
        if abs(diff) <= 1e-9 * max(1, abs(answer)) { return "Exactly right!" }
        let direction = diff > 0 ? "high" : "low"
        switch type {
        case .year:
            let years = Int(abs(diff.rounded()))
            return "\(years) year\(years == 1 ? "" : "s") too \(diff > 0 ? "late" : "early")"
        case .percent:
            return "\(number(abs(diff), maxDecimals: 2)) percentage point\(abs(diff) == 1 ? "" : "s") too \(direction)"
        case .ratio where answer > 0 && guess > 0:
            let ratio = guess / answer
            if ratio >= 2 { return "\(number(ratio, maxDecimals: 1))× too high" }
            if ratio <= 0.5 { return "\(number(1 / ratio, maxDecimals: 1))× too low" }
            let pct = abs(ratio - 1) * 100
            return "\(number(pct, maxDecimals: pct < 10 ? 1 : 0))% too \(direction)"
        case .ratio, .absolute:
            return [number(abs(diff)), unit, "too", direction].filter { !$0.isEmpty }.joined(separator: " ")
        }
    }

    static func category(_ id: String) -> String {
        [
            "everyday": "Everyday life",
            "food": "Food & drink",
            "animals": "Animals & nature",
            "entertainment": "Movies, music & TV",
            "geography": "Places & distances",
            "products": "Products & prices",
            "sports": "Sports",
            "science": "Science & tech",
        ][id] ?? id
    }

    static func hint(for round: Round) -> String {
        switch round.scoringType {
        case .year: return "Enter a year, like 1995"
        case .percent: return "Enter a percentage from 0 to 100"
        case .ratio, .absolute:
            return (round.allowDecimal ? "Decimals OK" : "Whole number") + (round.allowNegative ? " · can be negative" : "")
        }
    }

    static func shareText(_ results: ResultsView) -> String? {
        guard let attempt = results.attempt, attempt.isCompleted else { return nil }
        return [
            "\(title) #\(results.challenge.number) · \(GameDate.short(results.challenge.date))",
            "\(points(attempt.totalScore)) / \(points(attempt.maxScore ?? maxPointsPerDay))",
            results.rounds.compactMap { $0.reveal?.band.shareSymbol }.joined(),
            siteURL,
        ].joined(separator: "\n")
    }
}

/// Friendly result bands: symbol and words, never color alone.
enum ScoreBand {
    case bullseye, close, warm, ballpark, far, unanswered, voided

    init(points: Int, answered: Bool = true, voided: Bool = false) {
        if voided { self = .voided }
        else if !answered { self = .unanswered }
        else if points >= 900 { self = .bullseye }
        else if points >= 700 { self = .close }
        else if points >= 400 { self = .warm }
        else if points >= 100 { self = .ballpark }
        else { self = .far }
    }

    var label: String {
        switch self {
        case .bullseye: "Bullseye!"
        case .close: "So close"
        case .warm: "Nice estimate"
        case .ballpark: "In the ballpark"
        case .far: "Long shot"
        case .unanswered: "No answer"
        case .voided: "Not counted"
        }
    }

    var symbol: String {
        switch self {
        case .bullseye: "◎"
        case .close: "●"
        case .warm: "◐"
        case .ballpark: "○"
        case .far: "◌"
        case .unanswered: "·"
        case .voided: "–"
        }
    }

    var shareSymbol: String {
        switch self {
        case .bullseye: "🎯"
        case .close: "🟢"
        case .warm: "🟡"
        case .ballpark: "🟠"
        case .far, .unanswered: "⚪"
        case .voided: "➖"
        }
    }
}

/// Game dates are plain YYYY-MM-DD strings in New York time. Calendar math on them is done in UTC.
enum GameDate {
    private static func calendar(_ zone: String) -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: zone)!
        return calendar
    }

    private static func parse(_ date: String) -> Date? {
        let parts = date.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return calendar("UTC").date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }

    private static func format(_ date: String, _ pattern: String) -> String {
        guard let day = parse(date) else { return date }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: "UTC")
        formatter.dateFormat = pattern
        return formatter.string(from: day)
    }

    static func short(_ date: String) -> String { format(date, "MMM d") }
    static func weekday(_ date: String) -> String { format(date, "EEE, MMM d") }
    static func long(_ date: String) -> String { format(date, "EEEE, MMMM d") }

    static func adding(_ days: Int, to date: String) -> String {
        guard let day = parse(date), let moved = calendar("UTC").date(byAdding: .day, value: days, to: day) else { return date }
        let c = calendar("UTC").dateComponents([.year, .month, .day], from: moved)
        return String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
    }

    /// When the next daily challenge begins: midnight in New York.
    static func nextChallenge(after now: Date) -> Date {
        let newYork = calendar("America/New_York")
        return newYork.date(byAdding: .day, value: 1, to: newYork.startOfDay(for: now)) ?? now
    }

    static func countdown(from now: Date, to target: Date) -> String {
        let minutes = Int(max(0, target.timeIntervalSince(now)) / 60)
        return "\(minutes / 60)h \(minutes % 60)m"
    }
}
