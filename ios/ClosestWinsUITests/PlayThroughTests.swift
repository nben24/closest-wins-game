import XCTest

/// Plays a full day as a new player. Needs the game server running (see ios/README.md).
final class PlayThroughTests: XCTestCase {
    private func snap(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    /// Buttons are styled in uppercase, which also changes their label, so ignore case.
    private func button(_ label: String, in app: XCUIApplication) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label ==[c] %@", label)).firstMatch
    }

    func testFullGame() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-reset-player"]
        if let url = ProcessInfo.processInfo.environment["CW_SERVER_URL"] { app.launchEnvironment["CW_SERVER_URL"] = url }
        app.launch()

        let start = button("Let's play", in: app)
        XCTAssertTrue(start.waitForExistence(timeout: 30))
        snap("1-onboarding")
        start.tap()

        let play = button("Play today's five", in: app)
        XCTAssertTrue(play.waitForExistence(timeout: 30))
        snap("2-home")
        play.tap()

        // Optional real guesses, e.g. TEST_RUNNER_CW_GUESSES=4,499,48,51,1990
        let guesses = ProcessInfo.processInfo.environment["CW_GUESSES"]?.split(separator: ",").map(String.init) ?? []

        for question in 1...5 {
            let guess = question <= guesses.count ? guesses[question - 1] : "1960"
            let show = button("Show the question", in: app)
            XCTAssertTrue(show.waitForExistence(timeout: 15))
            if question == 1 { snap("3-ready") }
            show.tap()

            let lock = button("Lock it in", in: app)
            XCTAssertTrue(lock.waitForExistence(timeout: 15))
            XCTAssertFalse(lock.isEnabled, "input stays off while reading")
            XCTAssertTrue(app.buttons["1"].wait(for: \.isEnabled, toEqual: true, timeout: 8))
            var digits = guess.map(String.init)
            if question == 3 {
                // Quitting mid-question must not lose the guess (or restart the clock).
                let first = digits.removeFirst()
                app.buttons[first].tap()
                app.terminate()
                app.launchArguments = []
                app.launch()
                let resume = button("Continue", in: app)
                XCTAssertTrue(resume.waitForExistence(timeout: 8))
                resume.tap()
                XCTAssertTrue(app.staticTexts["guess"].waitForExistence(timeout: 5))
                XCTAssertEqual(app.staticTexts["guess"].label, first)
            }
            for digit in digits { app.buttons[digit].tap() }
            snap("4-question-\(question)")

            // Question 2 runs out the clock: the typed guess must be sent automatically.
            if question != 2 { lock.tap() }
            let next = button(question == 5 ? "See my results" : "Next question", in: app)
            XCTAssertTrue(next.waitForExistence(timeout: 20))
            if question == 2 {
                XCTAssertFalse(app.staticTexts["Time ran out"].exists)
                XCTAssertFalse(app.staticTexts["No answer"].exists)
            }
            snap("5-reveal-\(question)")
            next.tap()
        }

        XCTAssertTrue(app.staticTexts["total"].waitForExistence(timeout: 15))
        XCTAssertTrue(button("Share results", in: app).exists)
        snap("6-results")

        app.tabBars.buttons["Ranks"].tap()
        XCTAssertTrue(app.staticTexts["LEADERBOARD"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'YOU'")).firstMatch.waitForExistence(timeout: 15))
        snap("7-ranks")
        app.buttons["Weekly"].tap()
        XCTAssertTrue(app.staticTexts["This week"].waitForExistence(timeout: 15))
        snap("8-weekly")

        app.tabBars.buttons["History"].tap()
        let game = app.buttons.matching(NSPredicate(format: "label BEGINSWITH '#'")).firstMatch
        XCTAssertTrue(game.waitForExistence(timeout: 15))
        snap("8b-history")
        game.tap()
        XCTAssertTrue(app.staticTexts["total"].waitForExistence(timeout: 15))

        // Relaunching keeps the player and today's result.
        app.launchArguments = []
        app.launch()
        XCTAssertTrue(button("See results & share", in: app).waitForExistence(timeout: 30))
        snap("9-home-done")
    }
}
