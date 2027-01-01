import XCTest

/// One player starts a group, a second joins it with the code. Needs the game server (see ios/README.md).
final class GroupTests: XCTestCase {
    private let app = XCUIApplication()

    private func snap(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func tap(_ label: String, file: StaticString = #filePath, line: UInt = #line) {
        let button = app.buttons.matching(NSPredicate(format: "label ==[c] %@", label)).firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 15), label, file: file, line: line)
        for _ in 0..<4 where !button.isHittable { app.swipeUp() }
        button.tap()
    }

    private func startAsNewPlayer() {
        app.launchArguments = ["-reset-player"]
        if let url = ProcessInfo.processInfo.environment["CW_SERVER_URL"] { app.launchEnvironment["CW_SERVER_URL"] = url }
        app.launch()
        tap("Let's play")
        XCTAssertTrue(app.buttons["player"].waitForExistence(timeout: 15))
    }

    func testGroupsAndProfile() throws {
        continueAfterFailure = false
        startAsNewPlayer()

        app.buttons["player"].tap()
        snap("1-profile")
        // Pick whichever of these two avatars isn't already chosen, so there's a change to save.
        let otter = app.buttons["Otter"]
        XCTAssertTrue(otter.waitForExistence(timeout: 5))
        (otter.isSelected ? app.buttons["Panda"] : otter).tap()
        tap("Save changes")
        XCTAssertTrue(app.buttons["player"].waitForExistence(timeout: 15))

        app.tabBars.buttons["Groups"].tap()
        snap("2-groups")
        tap("Create group")
        let code = app.staticTexts["invite-code"]
        XCTAssertTrue(code.waitForExistence(timeout: 15))
        let invite = code.label
        XCTAssertEqual(invite.count, 8)
        snap("3-group-owner")

        startAsNewPlayer()
        app.tabBars.buttons["Groups"].tap()
        let field = app.textFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 15))
        for _ in 0..<4 where !field.isHittable { app.swipeUp() }
        field.tap()
        field.typeText(invite + "\n")
        XCTAssertTrue(code.waitForExistence(timeout: 15))
        XCTAssertEqual(code.label, invite)
        XCTAssertEqual(app.staticTexts.matching(NSPredicate(format: "label ENDSWITH '(you)'")).count, 1)
        XCTAssertFalse(app.buttons["Make a new code"].exists, "only the owner can change the code")
        snap("4-group-member")

        tap("Leave group")
        app.alerts.buttons["Leave"].tap()
        XCTAssertTrue(app.staticTexts["No groups yet"].waitForExistence(timeout: 15))
        snap("5-left")

        // Deleting the account starts over, and stays that way after a relaunch.
        app.tabBars.buttons["Today"].tap()
        app.buttons["player"].tap()
        tap("Delete my account")
        XCTAssertTrue(app.alerts.buttons["Delete"].waitForExistence(timeout: 5))
        snap("6-delete")
        app.alerts.buttons["Delete"].tap()
        let start = app.buttons.matching(NSPredicate(format: "label ==[c] %@", "Let's play")).firstMatch
        XCTAssertTrue(start.waitForExistence(timeout: 15))
        app.launchArguments = []
        app.launch()
        XCTAssertTrue(start.waitForExistence(timeout: 15))
        tap("Let's play")
        XCTAssertTrue(app.buttons["player"].waitForExistence(timeout: 15))
    }
}
