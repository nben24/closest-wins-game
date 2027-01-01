# Closest Wins for iPhone

A native SwiftUI app (iOS 17 or later, no third-party packages) that plays the same game as the website through the same JSON API. The server still owns the timer, scoring and leaderboards.

**Status:** simulator prototype. Debug builds use a local server and release builds use the live site. It has player setup, editing and deletion, today's game, results and sharing, the leaderboard, groups and history. Practice, question feedback, group guess comparisons and invite links that open the app are not built yet.

## Run it

1. From the repository root, start the game server: `npm run dev` (http://localhost:3000).
2. Open `ios/ClosestWins.xcodeproj` in Xcode, choose the **ClosestWins** scheme and an iPhone simulator, and press ⌘R.

To use another local server, set `CW_SERVER_URL` in the scheme's environment variables (Product → Scheme → Edit Scheme → Run → Arguments).

To start over as a new player, delete the app from the simulator, or add the launch argument `-reset-player` (debug builds only).

## Tests

⌘U runs the unit tests and a UI test that plays a full day. The UI test needs the server running and **creates a real player and score on it**, so point it at a throwaway database:

```bash
# from the repository root, with no other dev server running
LOCAL_DB_DIR=.data/ios-test npm run dev

# in a second terminal; use a simulator name from `xcrun simctl list devices available`
TEST_RUNNER_CW_SERVER_URL=http://localhost:3000 xcodebuild test \
  -project ios/ClosestWins.xcodeproj -scheme ClosestWins \
  -destination 'platform=iOS Simulator,name=iPhone 18 Pro'
```

## Layout

```
ClosestWins/Core/      API client, models, game state, formatting, number entry
ClosestWins/Screens/   onboarding, home, play, results, leaderboard, groups, history, profile
ClosestWins/Theme.swift, Components.swift   colors, buttons, cards, shared views
```

Some files mirror the web code and need to change together with it:

| Swift | Web |
|---|---|
| `Core/Models.swift` | responses from `src/app/api` |
| `Core/Names.swift` | `src/lib/names.ts` |
| `Core/GameText.swift` | `src/lib/format.ts`, `labels.ts`, `scoring.ts` (bands), `share.ts` |
| `Core/NumberInput.swift` | `src/lib/client/number-input.ts` |
| `Core/GuestAuth.swift` | `src/app/api/session/route.ts`, `src/lib/server/identity.ts` |

## Before the App Store

- Deploy `DELETE /api/me`, `/privacy` and `/support`, which the app's profile screen uses. App Store Connect asks for both page addresses.
- App Store Connect's privacy answers must match `ClosestWins/PrivacyInfo.xcprivacy`: user ID and gameplay content, linked to the player, not used for tracking.
- Players are guests, separate from any player they have on the website. Losing the phone loses the account until Sign in with Apple or similar exists.
- `com.example.closestwins.localapp` is a placeholder. Choose the permanent bundle identifier before the first TestFlight build.
