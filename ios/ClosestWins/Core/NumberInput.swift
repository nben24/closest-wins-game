import Foundation

/// The guess being typed, kept as text to avoid rounding drift. Mirrors src/lib/client/number-input.ts.
enum NumberInput {
    enum Key: Hashable {
        case digit(Int), decimal, negative, delete
    }

    static let maxDigits = 15

    private static func split(_ value: String) -> (sign: String, body: String) {
        value.hasPrefix("-") ? ("-", String(value.dropFirst())) : ("", value)
    }

    static func press(_ key: Key, in current: String, allowDecimal: Bool, allowNegative: Bool) -> String {
        let (sign, body) = split(current)
        switch key {
        case .delete:
            return String(current.dropLast())
        case .negative:
            guard allowNegative else { return current }
            return sign.isEmpty ? "-\(body)" : body
        case .decimal:
            guard allowDecimal, !body.contains(".") else { return current }
            return "\(sign)\(body.isEmpty ? "0" : body)."
        case .digit(let d):
            guard body.filter(\.isNumber).count < maxDigits else { return current }
            if let dot = body.firstIndex(of: "."), body[dot...].count > 6 { return current }
            return body == "0" ? "\(sign)\(d)" : "\(sign)\(body)\(d)"
        }
    }

    /// Multiply by 10^places by moving the decimal point.
    static func shift(_ value: String, places: Int) -> String {
        let (sign, body) = split(value)
        guard body.contains(where: \.isNumber) else { return value }
        let parts = body.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
        var fraction = parts.count > 1 ? parts[1] : ""
        fraction += String(repeating: "0", count: max(0, places - fraction.count))
        var whole = parts[0] + fraction.prefix(places)
        while whole.count > 1, whole.hasPrefix("0") { whole.removeFirst() }
        var rest = String(fraction.dropFirst(places))
        while rest.hasSuffix("0") { rest.removeLast() }
        let result = rest.isEmpty ? whole : "\(whole).\(rest)"
        return result.filter(\.isNumber).count > maxDigits ? value : sign + result
    }

    /// Commas in the whole part, everything after the point exactly as typed.
    static func display(_ value: String) -> String {
        guard !value.isEmpty else { return "" }
        let (sign, body) = split(value)
        let parts = body.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
        let whole = Array(parts[0].isEmpty ? "0" : parts[0])
        var grouped = ""
        for (i, digit) in whole.enumerated() {
            if i > 0, (whole.count - i) % 3 == 0 { grouped.append(",") }
            grouped.append(digit)
        }
        return (sign.isEmpty ? "" : "−") + grouped + (parts.count > 1 ? ".\(parts[1])" : "")
    }

    /// "0" or "12" for a year is a slip, not a guess.
    static func isPlausibleYear(_ value: String) -> Bool {
        guard let year = Int(value) else { return false }
        return (1000...2100).contains(year)
    }
}
