import XCTest
@testable import ClosestWins

final class CoreTests: XCTestCase {
    private func type(_ keys: [NumberInput.Key], decimal: Bool = false, negative: Bool = false) -> String {
        keys.reduce("") { NumberInput.press($1, in: $0, allowDecimal: decimal, allowNegative: negative) }
    }

    func testKeypad() {
        XCTAssertEqual(type([.digit(0), .digit(5)]), "5")
        XCTAssertEqual(type([.decimal, .digit(5)]), "5", "decimal key ignored when not allowed")
        XCTAssertEqual(type([.decimal, .digit(5), .decimal], decimal: true), "0.5")
        XCTAssertEqual(type([.digit(4), .negative], negative: true), "-4")
        XCTAssertEqual(type([.digit(4), .negative, .negative], negative: true), "4")
        XCTAssertEqual(type([.digit(4), .digit(2), .delete]), "4")
        XCTAssertEqual(type(Array(repeating: .digit(9), count: 20)).count, 15)
        XCTAssertEqual(type([.decimal] + Array(repeating: .digit(1), count: 9), decimal: true), "0.111111")
    }

    func testShiftAndDisplay() {
        XCTAssertEqual(NumberInput.shift("1.5", places: 6), "1500000")
        XCTAssertEqual(NumberInput.shift("0.0005", places: 3), "0.5")
        XCTAssertEqual(NumberInput.shift("-2", places: 3), "-2000")
        XCTAssertEqual(NumberInput.shift("", places: 3), "")
        XCTAssertEqual(NumberInput.shift("9999999999", places: 9), "9999999999", "too long: unchanged")
        XCTAssertEqual(NumberInput.display("1234567"), "1,234,567")
        XCTAssertEqual(NumberInput.display("123"), "123")
        XCTAssertEqual(NumberInput.display("-1234.50"), "−1,234.50")
        XCTAssertEqual(NumberInput.display("5."), "5.")
    }

    func testYears() {
        XCTAssertFalse(NumberInput.isPlausibleYear("12"))
        XCTAssertTrue(NumberInput.isPlausibleYear("1995"))
        XCTAssertEqual(GameText.value(1997, .year), "1997")
    }

    func testFormatting() {
        XCTAssertEqual(GameText.value(1234567.5, .ratio), "1,234,567.5")
        XCTAssertEqual(GameText.words(1_500_000), "1.5 million")
        XCTAssertEqual(GameText.words(10_000), "10 thousand")
        XCTAssertNil(GameText.words(9_999))
    }

    func testDescribeMiss() {
        func miss(_ type: ScoringType, _ answer: Double, _ guess: Double) -> String {
            GameText.describeMiss(type: type, answer: answer, guess: guess, unit: "miles")
        }
        XCTAssertEqual(miss(.ratio, 100, 100), "Exactly right!")
        XCTAssertEqual(miss(.ratio, 100, 250), "2.5× too high")
        XCTAssertEqual(miss(.ratio, 100, 25), "4× too low")
        XCTAssertEqual(miss(.ratio, 100, 110), "10% too high")
        XCTAssertEqual(miss(.year, 2000, 1999), "1 year too early")
        XCTAssertEqual(miss(.percent, 50, 42.5), "7.5 percentage points too low")
        XCTAssertEqual(miss(.absolute, 10, 7), "3 miles too low")
    }

    func testBands() {
        XCTAssertEqual(ScoreBand(points: 900), .bullseye)
        XCTAssertEqual(ScoreBand(points: 899), .close)
        XCTAssertEqual(ScoreBand(points: 400), .warm)
        XCTAssertEqual(ScoreBand(points: 100), .ballpark)
        XCTAssertEqual(ScoreBand(points: 99), .far)
        XCTAssertEqual(ScoreBand(points: 0, answered: false), .unanswered)
        XCTAssertEqual(ScoreBand(points: 950, voided: true), .voided)
    }

    func testDates() throws {
        XCTAssertEqual(GameDate.short("2026-11-16"), "Nov 16")
        XCTAssertEqual(GameDate.long("2026-12-31"), "Thursday, December 31")
        XCTAssertEqual(GameDate.adding(7, to: "2026-12-28"), "2027-01-04")
        // Midnight in New York is 05:00 UTC in winter and 04:00 UTC in summer.
        let winter = try Date.ISO8601FormatStyle().parse("2026-12-31T23:00:00Z")
        XCTAssertEqual(GameDate.nextChallenge(after: winter), try Date.ISO8601FormatStyle().parse("2027-01-01T05:00:00Z"))
        let summer = try Date.ISO8601FormatStyle().parse("2026-07-01T12:00:00Z")
        XCTAssertEqual(GameDate.nextChallenge(after: summer), try Date.ISO8601FormatStyle().parse("2026-07-02T04:00:00Z"))
        XCTAssertEqual(GameDate.countdown(from: winter, to: winter.addingTimeInterval(3 * 3600 + 125)), "3h 2m")
    }

    func testDecodesServerDates() throws {
        let json = Data(#"["2026-12-31T23:00:40.250Z"]"#.utf8)
        let dates = try API.decoder.decode([Date].self, from: json)
        XCTAssertEqual(dates[0].timeIntervalSince1970, 1_798_758_040.25, accuracy: 0.001)
    }
}
