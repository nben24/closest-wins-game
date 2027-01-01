# Architecture guide

This is the full technical guide to Closest Wins, written for coding agents and new developers. It describes what the code does, taken from the code itself. If this guide and the code disagree, trust the code and fix the guide in the same change.

- Product overview, costs and AI pipeline summary: [README.md](../README.md)
- Deployment, click by click: [SETUP.md](SETUP.md)
- Short rules every agent must follow: [AGENTS.md](../AGENTS.md)

## Contents

1. [The product in one minute](#1-the-product-in-one-minute)
2. [Rules that must never break](#2-rules-that-must-never-break)
3. [Stack and commands](#3-stack-and-commands)
4. [Code map](#4-code-map)
5. [Run modes and configuration](#5-run-modes-and-configuration)
6. [Database](#6-database)
7. [Time](#7-time)
8. [Playing a round](#8-playing-a-round)
9. [Scoring](#9-scoring)
10. [Daily challenges and scheduling](#10-daily-challenges-and-scheduling)
11. [Players, identity and admin access](#11-players-identity-and-admin-access)
12. [Groups, leaderboards and results](#12-groups-leaderboards-and-results)
13. [HTTP API](#13-http-api)
14. [Question bank and admin area](#14-question-bank-and-admin-area)
15. [AI question generation](#15-ai-question-generation)
16. [Automation and alert emails](#16-automation-and-alert-emails)
17. [Client and design system](#17-client-and-design-system)
18. [Security model](#18-security-model)
19. [Testing](#19-testing)
20. [How to make common changes](#20-how-to-make-common-changes)
21. [Gotchas](#21-gotchas)
22. [Why it is built this way](#22-why-it-is-built-this-way)

---

## 1. The product in one minute

Everyone gets the same five numerical questions each day, New York time. For each one a player has 4 seconds to read and 10 seconds to guess. Closer guesses earn more, up to 1,000 points per question and 5,000 per day. Speed earns nothing.

Players are anonymous guests with an avatar and a nickname built from approved words. They can join private groups, see daily and weekly leaderboards, and share a result that contains no spoilers. A private admin area manages the question bank, the schedule, and AI generation that checks each question against a source.

Vocabulary used in the code:

| Term | Meaning |
|---|---|
| Question | A row in the bank (`questions`). Used at most once, ever. |
| Challenge | One day's set of five (`daily_challenges` plus `challenge_questions`). |
| Snapshot | The copy of a question stored on the challenge when it is published. Players are judged only on this. |
| Attempt | One player's run at one challenge. |
| Round | One question within an attempt, with its own server deadlines. |
| Reveal | The answer, score and explanation for a finalized round. |
| Reserve or pool | Approved questions that have never been scheduled. |
| Job | A batch of AI generation. |
| Candidate | One AI idea inside a job, before it becomes a question. |
| Accepted, held, rejected | The outcomes of a candidate. Held means a person should look. |
| Void | Cancel a published question for everyone. It scores 0 and leaves the maximum. |

## 2. Rules that must never break

Read these before changing anything.

1. **The server owns time and score.** Deadlines are stamped in Postgres when a round begins. The client only displays them. Never accept a score, a timestamp or an "elapsed" value from the client.
2. **Never send an answer early.** `answer`, `explanation`, `sourceUrl` and similar fields leave the server only inside `reveal`, and only for a finalized round. Other people's guesses are available only after the viewer completed that day.
3. **Published challenges are immutable.** Never edit a snapshot. The only correction is a void, and a void cannot be undone. Database triggers enforce this.
4. **Finalized rounds never change.** A trigger enforces this too.
5. **A question is used once.** Anything that assigns questions to days takes `lockSchedule` first.
6. **Only approved questions reach players.** Approved questions need a source URL, title, excerpt and verification time. Demo questions are never scheduled in production unless `ALLOW_DEMO_CONTENT=true`.
7. **Every AI request goes through `paidStep` and calls its gate.** This is what enforces the spending limits. See [section 15](#15-ai-question-generation).
8. **The browser never touches tables.** RLS is on for every table with no policies. All data goes through server code on a privileged connection, so that server code must check identity, membership and admin status itself.
9. **Every admin page, action and route checks admin on the server.** Use `requireAdminPage()` in pages and `requireAdmin()` in actions and routes. Hiding a link is not protection.
10. **Players never enter public free text.** Nicknames and group names come from reviewed lists and are validated again on the server. The one exception is a problem report, which only the admin sees.
11. **Never edit an applied migration.** Add a new file.
12. **Inside `db.tx`, use only the `sql` you were given.** See [section 6](#6-database).

## 3. Stack and commands

Next.js 16 (App Router), React 19, TypeScript in strict mode, Tailwind CSS 4, Supabase (Postgres and Auth), PGlite (embedded Postgres for local use and tests), Zod 4, the Anthropic SDK, Vitest, Playwright, and Vercel hosting.

This Next.js version differs from older ones. Read the relevant guide in `node_modules/next/dist/docs/` before writing framework code. Examples you will meet here: `src/proxy.ts` fills the role of middleware, `params` and `searchParams` are promises, and `LayoutProps<"/path">` and `RouteContext<"/path">` are generated global types.

| Command | What it does |
|---|---|
| `npm run dev` | Development server on port 3000 |
| `npm run lint` | ESLint |
| `npm run typecheck` | Generates route types, then runs `tsc` |
| `npm test` | Vitest (unit and integration, real Postgres through PGlite) |
| `npm run test:e2e` | Playwright against a production build on port 3200 |
| `npm run check` | Lint, typecheck, tests and build |
| `npm run db:migrate` | Applies migrations to `DATABASE_URL`, or the local database |
| `npm run db:seed-demo` | Loads the demo questions |
| `npm run admin:grant -- EMAIL` | Makes a Supabase user an admin (`--revoke` removes them) |
| `npm run live:import -- FILE` | Loads an exported snapshot of live data into `.data/pglite-live` |
| `npm run dev:live` | Development server on that snapshot |
| `npm run vercel-build` | What Vercel runs: migrate on production, then build |

There is no CI in the repository, so run the checks yourself. `npm test` runs files one at a time and takes a few minutes. Test files don't share a database, so shards can run side by side: `npx vitest run --shard=1/4`, and so on.

## 4. Code map

```
src/
  proxy.ts                    refreshes Supabase auth cookies; decides no permissions
  config/game.ts              title, timezone, launch date, timing, limits
  app/
    (game)/                   player pages, wrapped in SessionProvider and .theme-gameshow
      play/play-client.tsx    the timed round state machine
      dev/guesses/            local preview tool, 404 outside local development
    admin/
      actions.ts              every admin server action
      login/                  outside the protected group
      (panel)/                protected pages; the layout calls requireAdminPage()
    api/                      JSON routes (section 13)
  components/                 shared player UI; components/admin for the admin area
  lib/
    scoring.ts                score formula, guess parsing, fair tolerances, bands
    time.ts                   game dates, weeks, daylight saving
    scheduler.ts              picks a balanced day and replacements (pure)
    question-types.ts         20 question types used for variety
    similarity.ts             duplicate and "same fact" detection
    content-checks.ts         free checks on a question's wording and data
    generation-feedback.ts    turns real play into hints for the generator
    names.ts                  avatars, nickname words, group words, screening
    insights.ts, guess-summary.ts, ranking.ts, share.ts, format.ts, labels.ts, units.ts
    demo-questions.ts         unverified demo set and browser practice questions
    env.ts                    all server environment access, run mode
    db/index.ts               the Db interface, both backends, migration runner
    client/                   browser helpers: api, session, number-input, sound
    supabase/                 browser and server auth clients
    server/
      play.ts                 round lifecycle
      challenges.ts           publish, schedule, reserve, replacements
      players.ts, identity.ts, groups.ts, leaderboard.ts, results.ts
      guesses.ts, feedback.ts, prizes.ts
      automation.ts, email.ts, notify.ts
      locks.ts, ratelimit.ts, clock.ts, errors.ts, cron-auth.ts, dev.ts
      source-check.ts         fetches a cited page safely and looks for the quote
      admin/                  auth, questions, ops, settings, answers
      ai/                     pipeline, provider, prompts, schemas, budget, pricing
supabase/migrations/          SQL, applied in name order
scripts/                      command line entry points
ios/                          native iPhone app (SwiftUI), a client of the same JSON API
tests/                        Vitest; tests/support has freshDb, makePlayer, fakeClock
e2e/                          Playwright
```

The usual flow is: page or route, then a function in `src/lib/server`, then `getDb()`. Rules that need no database live in `src/lib` as pure functions, so they can be tested directly. Keep that split.

## 5. Run modes and configuration

`appMode()` in `src/lib/env.ts` picks one of two modes.

| | Local mode | Supabase mode |
|---|---|---|
| When | No Supabase URL and key | Both are set |
| Database | PGlite in `.data/pglite` | `DATABASE_URL`, or `POSTGRES_URL` |
| Player identity | Signed httpOnly cookie | Anonymous Supabase user |
| Admin | `LOCAL_ADMIN_PASSWORD` | Supabase user listed in `admins` |
| Demo questions | Allowed | Blocked unless `ALLOW_DEMO_CONTENT=true` |

`assertDeployable()` throws a `ConfigError` when local mode runs on Vercel, or when Supabase mode has no database URL. That is deliberate: a missing variable must fail loudly.

A configured database URL always wins, whatever the mode. Scripts rely on this. Scripts print their target database first, so check that line before trusting a run.

| Variable | Notes |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | A pasted `/rest/v1/` suffix is removed |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | `NEXT_PUBLIC_SUPABASE_ANON_KEY` also works |
| `DATABASE_URL`, `POSTGRES_URL` | The first one wins. Use the transaction pooler (port 6543) on Vercel |
| `DATABASE_CA_CERT` | Without it, TLS is encrypted but the certificate isn't verified |
| `DATABASE_POOL_MAX` | Default 1 |
| `CRON_SECRET` | Required by both cron routes |
| `ANTHROPIC_API_KEY` | Without it, generation is off and nothing else changes |
| `ANTHROPIC_MODEL` | Default `claude-haiku-5-5` |
| `RESEND_API_KEY`, `ADMIN_ALERT_EMAIL`, `ALERT_FROM_EMAIL` | Alert emails. An address saved in the admin area wins over the variable |
| `ALLOW_DEMO_CONTENT` | Default true locally, false with Supabase |
| `LOCAL_ADMIN_PASSWORD`, `LOCAL_SESSION_SECRET`, `LOCAL_DB_DIR`, `LOCAL_SEED_DEMO` | Local only |
| `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_GAME_TITLE`, `NEXT_PUBLIC_GAME_LAUNCH_DATE` | Optional branding and links |

Read server variables through `env`, never through `process.env` in feature code. `env.ts` must not be imported by client components. Variables starting with `NEXT_PUBLIC_` are fixed at build time.

**Next.js configuration.** PGlite and `pg` are external server packages. Tailwind runs through a custom Turbopack rule for `*.css`. Security headers are set for all routes. Cache Components is off on purpose, because almost everything is per player.

## 6. Database

### Access layer

`getDb()` returns a `Db`, backed by either `pg` or PGlite:

```ts
db.query<T>(sql, params)   // rows
db.one<T>(sql, params)     // first row or null
db.tx(async (sql) => {})   // transaction
db.exec(sql)               // several statements, for migrations
```

There is no ORM. Write parameterized SQL, and only interpolate constants from the code.

**Transactions.** PGlite runs everything through one queue, and the production pool has one connection by default. A `getDb()` query made inside `db.tx` therefore waits for the transaction that is waiting for it. Locally it hangs forever. In production it fails after 10 seconds, when no connection becomes free. Use the `sql` argument inside the callback, and pass it on. Many helpers accept an optional `sql` for this reason, including `audit`, `notifyAdmin` and `monthlyUsage`. `resolveNotifications` does not, so call it outside a transaction.

**Value types.** `date` comes back as a `'YYYY-MM-DD'` string. `int8` and `numeric` come back as numbers. `timestamptz` comes back as a `Date`.

**Errors.** `isGuardError` recognizes errors raised by the integrity triggers (`P0001`). `isUniqueViolation` recognizes `23505`.

**Advisory locks** (`src/lib/server/locks.ts`) protect "check, then write" steps. Take the lock before reading or locking the rows the check depends on.

| Lock | Take it before |
|---|---|
| `lockSchedule` | Assigning questions to days |
| `lockQuestionBank` | Adding or approving a question after a duplicate check |
| `lockAiBudget` | Setting money aside for AI |

### Tables

| Table | Holds | Important rules |
|---|---|---|
| `app_settings` | Automation switches and limits | Exactly one row |
| `players` | Guest identity | Unique `auth_user_id`; unique nickname including suffix |
| `admins` | Supabase users with admin access | |
| `questions` | The bank | Approved needs source and `verified_at` unless demo; unique normalized wording among draft, review and approved |
| `daily_challenges` | One row per date | `scheduled` or `published`; source is manual, auto or reserve |
| `challenge_questions` | Five slots per day | Snapshot columns are filled at publish; also void fields and what a slot replaced |
| `attempts` | Player and challenge | Unique pair; cached total and rounds finished |
| `rounds` | Attempt and position | Unique pair; server timestamps, raw input, guess, score |
| `groups`, `group_members` | Private groups | 8 character invite code; owner or member |
| `question_feedback` | Thumbs and reports | One row per player, challenge and position |
| `prize_codes` | Weekly winner codes | One per week and player |
| `generation_jobs` | AI batches | Lease columns, counters, pause reason |
| `generation_candidates` | AI ideas | Proposal, research, checks and reasons as JSON |
| `ai_usage` | Cost log | Includes `held` rows for requests in progress |
| `admin_notifications` | Dashboard alerts | `dedupe_key` is unique while unresolved |
| `admin_emails` | Email outbox | Lease, attempts, next attempt, last error |
| `audit_log` | Who changed what | |
| `rate_limits` | Fixed window counters | Pruned nightly |
| `app_migrations` | Applied migrations | |

### Triggers

- `guard_challenge_questions`: only approved questions can be scheduled. Rows of a published day can change only to be voided, and a void is permanent.
- `guard_daily_challenges`: a published day can't be deleted or changed. Publishing needs five complete snapshots.
- `guard_rounds`: a finalized round can't change, and round timing can never change.

### Migrations

Files in `supabase/migrations/` are applied in name order and recorded in `app_migrations`. Each file also records itself with an insert at the end, so `npm run db:migrate`, the Supabase SQL editor and `supabase db push` can be mixed. PGlite migrates itself on startup. Production deploys migrate before building. Preview deploys never migrate.

A new table must enable RLS and revoke privileges from `public`, `anon` and `authenticated`. Copy the pattern from the `question_feedback` migration. `tests/db.test.ts` checks this.

Migrations run while the previous version of the site is still live, so keep them compatible with the code already deployed.

## 7. Time

- A game date is a `'YYYY-MM-DD'` string in `America/New_York`. Don't pass `Date` objects around as days.
- `src/lib/time.ts` has the helpers: `addDays`, `weekStartOf`, `startOfGameDate`, `nextGameDayStart`, `challengeNumber`, `isGameDate` and the formatters. Date arithmetic is calendar arithmetic, so days with 23 or 25 hours are safe.
- Weeks run Monday to Sunday.
- Challenge #1 is the launch date, 2026-11-01 by default.
- Server code that makes decisions uses `now()` from `src/lib/server/clock.ts` and `today()` from `challenges.ts`. Tests replace that clock. Plain `new Date()` in game logic can't be tested.
- The AI budget month is a UTC month, not a New York month.

## 8. Playing a round

Code: `src/lib/server/play.ts` and `src/app/(game)/play/play-client.tsx`.

```
Ready ──begin──▶ reading 4s ──▶ answering 10s ──▶ grace 1.5s ──▶ timed out
                                    │ submit
                                    ▼
                          answered or no_answer ──▶ reveal ──▶ next position
```

**State.** `GET /api/play/state` returns `PlayState`: `serverNow`, `timing`, `challenge`, `attempt`, `rounds`, `nextPosition` and `nextCategory`. The prompt of the next question is not included until it begins. Only its category is.

**Begin.** `beginRound` creates the attempt if needed, then stamps `reading_started_at`, `answer_opens_at` and `deadline_at`. Calling it again returns the same round with the same deadline, so a refresh or second tab gains nothing. Positions must be played in order.

**Submit.** `submitRound` behaves as follows:

| Situation | Result |
|---|---|
| More than 0.3 s before answers open | 409 `too_early` |
| Up to 1.5 s after the deadline | Accepted and scored |
| Later than that | Saved as `timed_out`, 0 points, `late: true` |
| Blank or invalid input | `no_answer`, 0 points |
| Round already final | Nothing changes, `duplicate: true` |
| Day rolled over at midnight | Still handled, against the original challenge |

Every mutation locks the attempt row first. Expired rounds are finalized whenever state is read or a round begins. `recomputeAttempt` always rebuilds totals from the rounds and skips voided questions.

**Client.** It estimates the clock offset from each response (`clockOffset` in `src/lib/client/api.ts`) and derives the phase from server timestamps. At the deadline it submits whatever was typed. Network errors and server errors are retried until the grace period ends, then the client asks the server for the real state.

Browser storage keys:

| Key | Storage | Purpose |
|---|---|---|
| `cw-draft-CHALLENGE-POSITION` | session | What was typed, for a refresh |
| `cw-sub-CHALLENGE-POSITION` | session | Submission id |
| `cw-ack-CHALLENGE` | local | Last reveal the player dismissed |
| `cw-sound` | local | Sound on or off, off by default |

**Practice** runs entirely in the browser with public questions. It sends and stores nothing.

## 9. Scoring

Code: `src/lib/scoring.ts`.

`points = round(1000 × 2^(−(e / t)^1.5))`

At `e = t` a guess earns 500. Only an exact answer earns 1000. Anything else is capped at 999.

| Type | Error `e` | Tolerance `t` | Default | Used for |
|---|---|---|---|---|
| `ratio` | `abs(ln(guess / answer))` | `ln(factor)` | 1.5 | Most quantities |
| `absolute` | Units off | Units | 10 | Small counts, zero, negatives |
| `year` | Years off | Years | 5 | Calendar years |
| `percent` | Points off | Points | 8 | Percentages |

**Guess parsing.** Commas, spaces and underscores are removed. Up to 6 decimals and an absolute value of 1e15 are allowed. Decimals and minus signs depend on the question. The keypad won't lock in a year outside 1000 to 2100. This is a client convenience, not a server rule.

**Fair tolerances.** `fairTolerance` raises a tolerance that is too strict and never lowers one:

| Case | Minimum |
|---|---|
| `ratio` | 1.35 easy, 1.5 medium, 1.8 hard |
| `year` | One eighth of the age, between 3 and 25 years |
| `percent` | 6 |
| `absolute` with an answer up to 30 | A quarter of the answer, at least 1.5 |

The same rules were applied to unplayed questions in SQL migrations. If you change them, add a migration for unplayed questions too, and leave published snapshots alone.

**Bands** (`scoreBand`):

| Points | Label | Share symbol |
|---|---|---|
| 900 and up | Bullseye | 🎯 |
| 700 and up | So close | 🟢 |
| 400 and up | Nice estimate | 🟡 |
| 100 and up | In the ballpark | 🟠 |
| Below 100, or no answer | Long shot, or No answer | ⚪ |
| Voided | Not counted | ➖ |

## 10. Daily challenges and scheduling

Code: `src/lib/server/challenges.ts` and the pure picker in `src/lib/scheduler.ts`.

**Lifecycle.** A day is scheduled with five question ids, then published. Publishing swaps out questions that are no longer eligible or repeat a fact, copies each question into its snapshot, and sets the status. From then on it is locked.

**Who publishes.** The nightly cron, or the first request of the day through `getPlayableChallenge(today())`. If today has no schedule, a set is assembled from the reserve and the admin is notified. A future date is never playable, and neither is a past date that was never published. If too few distinct facts remain, the day stays unpublished and the admin is alerted.

**Reserve.** `eligiblePool` returns approved questions that were never used, with demo content filtered, and only one per distinct fact. `inventoryStatus().inventoryDays` is scheduled days plus the reserve divided by five.

**Picking a day.** `pickDailySet` is deterministic for a date. It aims for 2 easy, 2 medium and 1 hard, in the order easy, medium, easy, hard, medium. It wants five different categories and type families, avoids types used by neighboring days, avoids a category three days in a row, and never puts similar subjects together. When the reserve is thin it relaxes these wishes in steps.

**Question types.** `question-types.ts` defines 20 types. AI questions keep the type they were written as, read from the candidate through `STORED_TYPE_SQL`. Other questions are classified by wording. `price` and `then_vs_now` count as one family.

**Same fact detection.** `similarity.ts` combines word overlap, letter overlap, subjects, answers and measurement keys, so "how fast is a cheetah" in miles and in kilometers count as one fact. Near duplicate wording starts at 0.62.

**Replacing removed questions.** `replaceRemovedScheduled` swaps rejected and archived questions out of upcoming days. It runs after a rejection, when the schedule page loads, and nightly. A question sent back to `review` keeps its slot so that it can be approved again. If it still isn't approved at publish time, it is swapped then.

**Rebuild.** `rebuildUpcoming` picks every scheduled day after today again. It is all or nothing.

## 11. Players, identity and admin access

**Identity** (`identity.ts`). In Supabase mode the browser signs in anonymously and the server reads verified claims with `getClaims()`. The iPhone app does the same, but sends its access token as `Authorization: Bearer` instead of a cookie. A request with an `Authorization` header is judged by that token alone; its cookies are ignored. In local mode `POST /api/session` sets a signed cookie, `cw_local_uid`, for browsers and the app alike. The local admin uses `cw_local_admin`, valid for 12 hours.

**Player.** An identity becomes a player when it saves a profile. `requirePlayer()` throws 401 `unauthorized` without an identity and 409 `no_profile` without a player.

**Nicknames** (`names.ts`). Adjective plus noun from fixed lists, screened for unfortunate combinations. If the name is taken, the server adds a number from 2 to 99, skipping a few blocked ones. Adding words requires no migration, but the tests check every combination.

**Admin** (`src/lib/server/admin/auth.ts`). In Supabase mode an admin is a user who isn't anonymous and has a row in `admins`. `getAdmin()` returns an `actor` string. Pass it to audited functions.

A player account belongs to one browser, or to one phone in the iPhone app. Clearing site data creates a new player. There is no recovery, and that is by design.

**Deleting an account** (`account.ts`, `DELETE /api/me`). Hands over the player's groups, then deletes the player, which cascades to games, memberships, feedback and winner codes. In Supabase mode it also deletes the anonymous `auth.users` row, and emails the admin if that fails. Administrators keep their login. The privacy policy and Apple's rules promise this, so a new table with player data must cascade from `players` or be cleaned up here. If you start collecting something new, update `/privacy`, `ios/ClosestWins/PrivacyInfo.xcprivacy` and the App Store privacy answers.

## 12. Groups, leaderboards and results

**Groups** (`groups.ts`). Up to 20 groups per player and 50 members per group. When the owner leaves, the earliest member takes over. When the last member leaves, the group is deleted. Only the owner can remove members or change the invite code. Someone outside the group gets the same 404 as for a group that doesn't exist.

**Leaderboards** (`leaderboard.ts`). Only completed attempts count. Ties share a rank: 1, 1, 3. The weekly total is the best five days, while the average uses every day played. Groups use the matching JavaScript version in `ranking.ts`, so change both together.

**Everyone's guesses** (`guesses.ts`). Locked until the viewer finishes that day. The server sends unnamed dots, the closest guesses (up to three names), and one wildest guess. A wildest guess needs at least three answers and a score under 50. The full list of who guessed what never reaches a player's browser.

**Results** (`results.ts`). Rounds, group comparisons, everyone's aggregate statistics (at least three submitted guesses), and the viewer's own feedback.

**Feedback** (`feedback.ts`). A thumb up or down and an optional report of up to 300 characters, only after finishing the day. Thumbs also guide the question generator.

**Weekly winner code** (`prizes.ts`). From the week of 2026-11-16, everyone tied for first in a finished week gets a private code in the form `XXXX-XXXX`. Only that player and the admin can see it. It proves who won, and the app promises no prize. The code and table names still say "prize".

**Sharing** (`share.ts`). Title, number, date, total, five symbols and the site address. Never prompts, guesses or answers.

## 13. HTTP API

Every handler is wrapped in `route()` from `errors.ts`. Errors always look like this:

```json
{ "error": { "code": "out_of_order", "message": "Questions must be played in order." } }
```

Shared errors: 400 `invalid_request` (failed validation), 400 `invalid_json`, 413 `too_large` (over 20,000 characters), 401 `unauthorized`, 403 `forbidden`, 404 `not_found`, 409 `no_profile`, 429 `rate_limited`, 503 `not_configured`, 500 `server_error`.

"Player" below means `requirePlayer()`. Rate limits are per player unless noted.

| Route | Access | Input | Returns | Limit |
|---|---|---|---|---|
| `GET /api/me` | Anyone | | `mode`, `hasIdentity`, `isAnonymous`, `player` or null | |
| `DELETE /api/me` | Identity | | `ok` (permanently deletes the account) | 5 per hour |
| `GET /api/session` | Anyone | | `mode`, and `supabase` with its public `url` and `publishableKey`, or null | |
| `POST /api/session` | Local mode | | `ok` | 30 per hour per IP |
| `POST /api/profile` | Identity | `avatarId`, `adjective`, `noun` | `player` | 20 per hour |
| `GET /api/play/state` | Player | | `PlayState` | |
| `POST /api/play/begin` | Player | `challengeId`, `position` | `PlayState` | 120 per minute, shared with submit |
| `POST /api/play/submit` | Player | `challengeId`, `position`, `guess` (string or null), `submissionId` | `state`, `round`, `duplicate`, `late` | Shared with begin |
| `GET /api/results` | Player | `?date` | `ResultsView` | |
| `GET /api/history` | Player | | `history` | |
| `POST /api/feedback` | Player | `date`, `position`, `reaction` (1, -1 or null) or `report` | `ok` | 40 per minute |
| `GET /api/leaderboard` | Player | `?scope=day` or `week`, `?date` | `board` | |
| `GET /api/leaderboard/summary` | Player | | `leaders`, `prize` | |
| `GET /api/leaderboard/champions` | Player | | `weeks` (last 8) | |
| `GET /api/leaderboard/guesses` | Player | `?date` | `guesses`, locked until finished | |
| `GET /api/groups` | Player | | `groups` | |
| `POST /api/groups` | Player | `adjective`, `noun` | `group` | 5 per hour |
| `POST /api/groups/join` | Player | `code` | `group` | 10 per 10 minutes, and 30 per IP |
| `GET /api/groups/[id]` | Member | `?date` | `group` | |
| `DELETE /api/groups/[id]` | Member | | `ok` (leaves the group) | |
| `POST /api/groups/[id]/invite` | Owner | | `inviteCode` (a new one) | 10 per hour |
| `DELETE /api/groups/[id]/members/[playerId]` | Owner | | `ok` | |
| `GET /api/invites/[code]` | Anyone | | `label` and `memberCount` only | 30 per 10 minutes |
| `POST /api/admin/jobs/[id]/advance` | Admin | | `status` | |
| `POST /api/admin/local-login` | Local mode | `password` | `ok` | 10 per 10 minutes per IP |
| `POST /api/admin/logout` | Anyone | | `ok`, clears the local cookie | |
| `GET /api/cron/daily` | `CRON_SECRET` | | Maintenance log | |
| `GET /api/cron/jobs` | `CRON_SECRET` | | 202, then works in the background | |
| `GET /api/dev/seed-guesses` | Local development | | Adds about 20 fake players | |
| `GET /api/dev/act-as` | Local development | `?player`, `?date` | Switches this browser's player | |

Play errors: 400 `invalid_position`; 409 `challenge_changed`, `out_of_order`, `not_started`, `too_early`.

Player data uses `Cache-Control: no-store`. Add it to any new route whose response depends on who asks.

## 14. Question bank and admin area

### Question states

```
new question ──▶ review ──▶ approved ──▶ on a scheduled day ──▶ published snapshot
                   ▲            │
                   └────────────┘ meaningful edit, or voided on a live day
```

Questions added by hand start in `review`. AI questions start in `review`, or in `approved` when automatic approval is on and every check passed. `draft` is used only when the admin turns a rejected AI idea into a question. A question can be rejected or archived from any state, and sent back to review.

- **Edit** (`updateQuestion`). Changing the prompt, answer, unit, scoring, source, input rules or reference period sends an approved question back to `review` and clears its verification. Changing the explanation, category or difficulty does not. Demo questions can't be edited.
- **Approve** (`approveQuestion`). Needs no blocking check, acknowledgement of any warning, and confirmation that the source was read. An identical approved question blocks it. An archived one blocks it only when the answer and period also match.
- **Void** (`voidQuestion`). Works on a live day. It asks for a reason that players see, recalculates every attempt and returns the bank copy to review.

### Content checks

`runContentChecks` returns errors, warnings and notes with stable codes. Errors block approval. Warnings block automatic approval. They cover prompt length (120 characters, 22 words), scoring setup, missing or insecure sources, unsuitable topics, celebrity wealth, undefined averages, relative time such as "currently", an answer given away in the prompt, and a source quote without the number.

### Pages

| Page | Purpose |
|---|---|
| `/admin` | Alerts, autopilot, stock, spending, participation, configuration |
| `/admin/questions` | Search, filter, bulk approve; `new` and `[id]` to add and edit |
| `/admin/generate`, `/admin/jobs/[id]` | Start and watch AI batches |
| `/admin/schedule` | Fill, rebuild, swap, unschedule, void |
| `/admin/leaderboard` | All boards, past winners and their codes |
| `/admin/answers` | Every guess per question, quality flags, player reports |
| `/admin/settings` | Autopilot, automation, limits, alert emails |

All admin writes are server actions in `src/app/admin/actions.ts`. Each one calls `requireAdmin()`, validates the form, calls a function in `src/lib/server`, then revalidates or redirects. Actions used with `ActionForm` return `{ error }` or `{ message }`. Changes write to `audit_log`.

`src/lib/server/admin/answers.ts` returns raw guesses with names. A test makes sure no player code imports it.

Quality flags on the answers page need at least five answers: **too easy** when 40% were exact, and **too strict** or **everyone was lost** when half scored under 100.

## 15. AI question generation

Code: `src/lib/server/ai/`. It runs only for the admin or automation, never during play.

| File | Role |
|---|---|
| `pipeline.ts` | Jobs, leases, steps, decisions |
| `provider.ts` | The `AiProvider` interface, `ClaudeProvider`, error types |
| `prompts.ts` | All prompts and content guidelines |
| `schemas.ts` | Zod schemas for model output |
| `budget.ts` | `paidStep`, monthly and per job limits |
| `pricing.ts` | Price table and the most a request can cost |

### Jobs

A job is a durable row that moves forward in small steps. `advanceJob(id, budgetMs)` takes a 120 second lease with a heartbeat, so only one worker acts at a time. It is called by the action that created the job, by the open job page, and by both cron routes.

Each step does one bounded thing: check up to 4 candidates side by side, or ask for one batch of up to 8 ideas. Ideas stop at twice the target. States are queued, running, paused, completed, failed and cancelled. Up to three jobs may be queued or running. One job may ask for up to 1,000 questions.

| Pause reason | Meaning | Continues |
|---|---|---|
| `credits` | The Anthropic account is out of credit | By itself, checked hourly |
| `monthly` | Monthly money or idea limit | By itself, when there's room |
| `job_limit` | The job used its own API calls | When the admin resumes. An automatic job completes instead |

### What happens to a candidate

1. **Propose.** The model writes ideas for planned types, guided by real scores, thumbs and recent questions.
2. **Free checks.** Content checks and duplicate checks. Failures are rejected before any money is spent on research.
3. **Blind research.** A second call sees the question but not the proposed answer. It fetches the suggested page first, and may use at most 2 searches and 2 fetches. It returns the number, unit, period, source address and an exact quote.
4. **Exact figure.** If research is clean and within 10% of the idea, the source's exact number is used. Never for years. With automatic approval on, a bigger gap can also be corrected, but only if the source check passes and a separate blind answer agrees.
5. **Independent source check.** The app fetches the page itself and looks for both the quote and the number.
6. **Decide.** `decide()` holds a candidate that is unsupported, contradicted, ambiguous, from a weak site, in the wrong unit, or whose sums don't add up. Years must match exactly. Other values may differ by 0.5%.
7. **Relaxed mode.** With automatic approval on, a held candidate gets a second chance if nothing in `relaxedBlockers` applies, typically because the app couldn't open the page. A separate model answer that never saw the first one then has to agree. A page that opens but lacks the quote never passes.
8. **Final check.** Before anything is approved automatically, one more call reads the finished question.
9. **Save.** `finishCandidate` checks ownership and duplicates again under a lock, applies fair tolerances, and saves the question as `approved` or `review`.

Held candidates also become questions in `review`. Rejected ones stay on the job page with reasons, where the admin can verify again, regenerate, or turn one into a draft.

Page content and model output are untrusted data. Prompts say so, output is validated with Zod, and code makes the decisions.

### Spending limits

`paidStep` works in three parts:

1. Under `lockAiBudget`, it writes a `held` row in `ai_usage` for the most the step could cost. If that doesn't fit, the step doesn't start.
2. The step calls `gate(totalUsd)` before **every** request, including continuations and retries. The gate checks the lease, the job's call limit and the monthly limit, and raises the hold if needed.
3. Afterwards the hold is replaced by real usage. A request with no answer stays counted at its maximum, because it may have been billed.

The SDK's own retries are off. The provider does its own, so that each one is counted.

| Setting | Default |
|---|---|
| Cost per month | $5 (estimated from list prices) |
| Ideas per month | 250 |
| API calls per job | 150 for up to 50 questions, scaled up for more |
| Retries per candidate | 1 |
| Output tokens per call | 16,000 |

`max_questions_per_job` still exists in the database but is no longer used.

An unknown model is priced at the highest rate. If you support a new model, add it to `MODEL_PRICES`. The real hard stop is a spend limit in the Anthropic Console.

## 16. Automation and alert emails

Code: `src/lib/server/automation.ts`, `email.ts` and `notify.ts`.

| Job | Trigger | Does |
|---|---|---|
| `runDailyMaintenance` | Vercel Cron, 05:15 UTC | Replaces removed questions, publishes today, fills the schedule, checks stock, starts a batch if needed, advances jobs, prunes rate limits, sends emails |
| `runJobWorker` | Supabase scheduler, every 10 minutes | Starts or retries a batch, advances jobs, schedules finished batches, sends emails |

05:15 UTC is just after midnight in New York, in winter and in summer.

**Settings.** `auto_generate`, `auto_approve` and `auto_schedule` are separate switches, all off by default. Autopilot turns all three on and selects relaxed approval.

**When a batch starts** (`supplyNeed`, pure). Below 4 days of stock, it orders 7 days of questions. With enough stock but nothing new for 2 days, it tops up to 11 days. New automatic batches are at least 20 hours apart. A failed one is retried after an hour, for up to 2 days.

**Alerts.** `notifyAdmin(kind, severity, message, dedupeKey)` creates a dashboard alert, once while it is unresolved. Kinds listed in `EMAILED_KINDS` are also emailed. `player_report`, `reserve_used` and `publish_replaced` stay on the dashboard.

**Emails.** Saved to an outbox before sending, retried for 7 days with the same idempotency key, and leased so two workers don't send together. `flushAdminEmails` never throws. Addresses are never written to logs or the audit log.

## 17. Client and design system

Player pages are client components that call the JSON API with `api()` from `src/lib/client/api.ts`, which throws `ApiClientError` with a `code`. `SessionProvider` loads `/api/me` and exposes `useSession()`. Admin pages are server components that read `src/lib/server` directly.

**Themes.** `globals.css` defines color tokens once and overrides them in `.theme-gameshow` (players: navy, yellow, pink) and `.theme-admin` (light). Use tokens such as `bg-card`, `text-ink-soft` and `btn-primary`, not raw colors, so shared components work in both. Text pairs are meant to meet WCAG AA contrast.

**Shared utilities.** `btn-primary`, `btn-ink`, `btn-soft`, `btn-ghost`, `card`, `chip`, `label`, `key`. `font-display` is Anton in the player theme, which has a single weight.

**Main components.** `Shell` (header, navigation, `compact` for play screens), `QuestionCard`, `Keypad`, `TimerBar`, `RevealPanel`, `ScoreBadge`, `NumberLine`, `EveryoneGuesses`, `Onboarding`.

**Keypad.** The app draws its own, so the phone keyboard never covers the question. It works on strings to avoid rounding errors. Physical keyboards work too.

**Accessibility.** Keep labels, `role="status"` messages, visible focus, targets of about 44 pixels, and reduced motion support. End to end tests find elements by these labels, so renaming one can break a test.

**iPhone app.** `ios/` holds a native SwiftUI app that uses the same JSON API. See [ios/README.md](../ios/README.md), which lists the Swift files that mirror web code. Installed copies can't be updated at will, so keep API changes backward compatible: add fields, and don't rename or remove the ones the app reads.

**Server and client boundary.** A server file may import only components or types from a `"use client"` file. A plain function becomes a client reference and crashes at runtime. Put shared helpers in a neutral file such as `labels.ts`. `tests/boundaries.test.ts` checks this.

## 18. Security model

- RLS with no policies on every table, and no privileges for browser roles. The public key can only sign in.
- `src/proxy.ts` only refreshes cookies. It never authorizes anything.
- Source pages are fetched with protection against private addresses, at most 4 hops, 12 seconds and 3 MB.
- Invite codes are protected by rate limits, and previews show no member names.
- IP addresses are stored only as salted hashes.
- Cron secrets are compared in constant time.
- Developer tools return 404 unless the app is in local mode, off Vercel, and not a production build.
- Errors are logged by name and message only, never with request bodies or credentials.
- Fair play is limited by design. A determined player can look something up or make a new guest account. Don't add device fingerprinting.

## 19. Testing

Vitest runs integration tests against real Postgres in memory. Nothing calls the network.

```ts
const db = await freshDb();                         // migrated and seeded
const clock = fakeClock("2026-11-10T15:00:00Z");    // controls now()
const player = await makePlayer(db);
clock.advance(4_000);
```

Reset what you replace, for example with `resetClock()`. Other test hooks: `setAiProviderForTests`, `setSourceCheckerForTests`, `setRetryWaitForTests`, `setEmailSenderForTests`, `setDbForTests`.

| When you change | Run at least |
|---|---|
| Round lifecycle | `play`, `time` |
| Scoring | `scoring`, `quality-prizes` |
| Scheduling or variety | `variety`, `replace-scheduled`, `generator-audit` |
| Duplicates or wording checks | `generator-audit`, `content`, `quote-matching` |
| AI pipeline | `pipeline`, `autopilot-checks`, `ai-budget`, `generation-feedback` |
| Automation or email | `automation`, `alert-emails` |
| Groups, boards, guesses, feedback | `groups`, `leaderboard`, `guesses`, `feedback` |
| Names or sharing | `names-ranking-share` |
| Identity or app sign-in | `identity` |
| Migrations | `db` |
| Admin answers or imports | `answers`, `boundaries` |

Run one with `npx vitest run tests/play.test.ts`. Run everything before you finish.

Playwright covers a complete game, refresh, timeout, sharing, groups and admin, on a phone and a desktop size. It uses a production build with an in memory database.

PGlite has a single connection, so it can't show races between real connections. Check lock changes against a disposable Postgres as well.

## 20. How to make common changes

**Add a setting.** Migration for the column, then `AppSettings`, `getSettings` and the map in `updateSettings`, then `SettingsInput` and `settingsAction`, then the settings page.

**Add an API route.** Wrap it in `route()`. Call `requirePlayer()` or `requireAdmin()` first. Rate limit writes. Validate with Zod after `readJson`. Put the logic in `src/lib/server`. Add `no-store` if the response is personal. Update [section 13](#13-http-api).

**Add an admin action.** Call `requireAdmin()` on the first line, use `admin.actor`, write an audit entry, revalidate the page.

**Add a table.** New migration with RLS and revoked privileges, plus the insert into `app_migrations`.

**Add a question category.** Migration to extend the check constraint, `CATEGORIES`, labels, prompts, and any demo content.

**Add a question type.** `QUESTION_TYPES`, `TYPE_INFO`, the classifier, and a family if it resembles another type.

**Change timing.** `TIMING` in `src/config/game.ts`. The numbers 4 and 10 also appear as text in the onboarding, ready and practice screens, and in the README.

**Change questions per day.** Avoid it. Five is built into constraints, triggers, Zod schemas, the picker, the UI and the maximum score.

**Add an alert.** `notifyAdmin` with a stable dedupe key. Add the kind to `EMAILED_KINDS` only if it needs attention away from the dashboard. Resolve it when the problem ends.

**Add an AI call.** Add a step with its maximum cost in `pricing.ts`, a method on `AiProvider`, and run it through `paidStep`, calling the gate before each request. Add a budget test.

**Fix a wrong live answer.** Don't write to the database. Void the question in the admin schedule page, then correct the bank copy.

## 21. Gotchas

- A test or request that hangs is often a `getDb()` query inside `db.tx`.
- Dates from the database are strings. Dates in New York and UTC differ for several hours each evening.
- Leaderboard ranking exists in SQL and in JavaScript. Fair tolerances exist in TypeScript and in old migrations.
- `questions.tolerance` for `ratio` is the factor itself, such as 1.5, not its logarithm.
- A long reference period can contain research notes. `cleanPlayerPeriod` decides what players see.
- An approved question can still be rejected later. Code that reads the schedule must not assume its questions are still approved.
- Autopilot counts only approved questions toward its target. Manual batches count held ones too.
- `advanceJob` can return a job that another worker is running. Check the status, and don't assume that this call did the work.
- After a cancelled job, unfinished steps must not save anything. Keep the ownership check in `finishCandidate`.
- Preview deployments share the live database if they share its variables, and they never apply migrations.
- Changed environment variables on Vercel apply only to new deployments.
- `next dev` rewrites its marked block in `AGENTS.md`. Keep project rules outside the markers.
- Winner codes are called "prize" in the code and "verification code" on screen. Keep the screen wording.

## 22. Why it is built this way

- **Server timing with a short grace period.** Refreshing must not help, and a slow connection must not hurt.
- **Snapshots and voids.** Changing a live answer would silently change scores people have already seen. A void is visible, equal for everyone and audited.
- **A curve instead of right or wrong.** Being close should feel good. Tolerances were loosened after early questions gave zeros to reasonable guesses.
- **Guests and approved words.** The game is for families, so it needs no accounts, personal data or moderation.
- **Anonymous dots.** The full list of names and guesses was replaced by dots and a few highlights, so it never reaches the browser.
- **Percent guesses above 100 are allowed.** Blocking them cost players the round under time pressure. They simply score 0.
- **Blind research.** A checker that saw the proposed number tended to agree with it.
- **Code decides, models advise.** A model agreeing with a model is weak evidence, so a source page has to contain the quote and the number. Relaxed mode is the one limited exception.
- **Money held before each request.** Several checks run at once. Counting only after the fact let them pass the limit together.
- **An outbox for email.** A crash or an outage must not lose the alert that says something is broken.
- **PGlite.** Local use and tests run real SQL, triggers and constraints without any account or Docker.
