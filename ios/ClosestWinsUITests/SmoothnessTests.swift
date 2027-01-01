import XCTest

/// Plays one question and lets the clock run out. Record the screen while it runs to check
/// that the countdown and transitions are smooth. Needs the game server (see ios/README.md).
final class SmoothnessTests: XCTestCase {
    func testOneQuestion() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-reset-player"]
        if let url = ProcessInfo.processInfo.environment["CW_SERVER_URL"] { app.launchEnvironment["CW_SERVER_URL"] = url }
        app.launch()
        for label in ["Let's play", "Play today's five", "Show the question"] {
            let button = app.buttons.matching(NSPredicate(format: "label ==[c] %@", label)).firstMatch
            XCTAssertTrue(button.waitForExistence(timeout: 20))
            button.tap()
        }
        // Reading plus answering is 14 seconds. Don't query the app meanwhile: that would slow it down.
        Thread.sleep(forTimeInterval: 15.5)
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label ==[c] 'Next question'")).firstMatch.waitForExistence(timeout: 5))
    }
}
