import SwiftUI

struct HomeView: View {
    let showRanks: () -> Void

    @Environment(Session.self) private var session
    @Environment(\.scenePhase) private var scenePhase
    @State private var state: PlayState?
    @State private var summary: SummaryResponse?
    @State private var board: Board?
    @State private var error: String?
    @State private var isPlaying = false
    @State private var isEditingPlayer = false
    @State private var path: [String] = []

    var body: some View {
        NavigationStack(path: $path) {
            Stage {
                ScrollView {
                    VStack(alignment: .leading, spacing: 20) {
                        if let player = session.player {
                            Button { isEditingPlayer = true } label: {
                                HStack(spacing: 10) {
                                    AvatarView(id: player.avatarId)
                                    Text("Hi, \(Text(player.name).bold().foregroundStyle(.white)) 👋").foregroundStyle(Theme.inkSoft)
                                    Spacer()
                                    Image(systemName: "pencil").foregroundStyle(Theme.inkSoft)
                                }
                                .font(.game(.title3))
                                .frame(minHeight: 44)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityHint("Edit your player")
                            .accessibilityIdentifier("player")
                        }
                        if let prize = summary?.prize { winnerCard(prize) }
                        if let state {
                            if let challenge = state.challenge {
                                today(challenge, state.attempt, serverNow: state.serverNow)
                                if let leaders = summary?.leaders { leadersCard(leaders) }
                            } else {
                                MessageCard(title: "Today's challenge isn't ready yet", message: "The questions are still being prepared. Please check back a little later.")
                            }
                        } else if let error {
                            MessageCard(title: "Something went wrong", message: error, action: "Try again") { Task { await load() } }
                        } else {
                            LoadingView()
                        }
                    }
                    .padding(16)
                }
                .refreshable { await load() }
            }
            .toolbar { ToolbarItem(placement: .principal) { Wordmark() } }
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.paper, for: .navigationBar)
            .navigationDestination(for: String.self) { ResultsScreen(date: $0) }
        }
        .task { await load() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await load() } }
        }
        .sheet(isPresented: $isEditingPlayer, onDismiss: { Task { await load() } }) {
            if let player = session.player { ProfileView(player: player) }
        }
        .fullScreenCover(isPresented: $isPlaying, onDismiss: { Task { await load() } }) {
            PlayView(initial: state) { date in
                if let date { path = [date] }
                isPlaying = false
            }
        }
    }

    private func load() async {
        async let play: PlayState = API.shared.get("/api/play/state")
        async let leaders: SummaryResponse = API.shared.get("/api/leaderboard/summary")
        async let ranks: BoardResponse = API.shared.get("/api/leaderboard?scope=day")
        do {
            state = try await play
            error = nil
        } catch is CancellationError {
            return
        } catch {
            self.error = error.localizedDescription
        }
        // Extras: the screen works without them.
        if let leaders = try? await leaders { summary = leaders }
        if let ranks = try? await ranks { board = ranks.board }
    }

    private func today(_ challenge: Challenge, _ attempt: Attempt?, serverNow: Date) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(GameDate.long(challenge.date)).smallLabel()
            Text("CHALLENGE #\(challenge.number)").font(.display(44, relativeTo: .largeTitle)).foregroundStyle(Theme.sun)
                .lineLimit(1).minimumScaleFactor(0.6)

            if let attempt, attempt.isCompleted {
                HStack(alignment: .lastTextBaseline, spacing: 6) {
                    Text(GameText.points(attempt.totalScore)).font(.display(44, relativeTo: .largeTitle))
                    Text("/ \(GameText.points(GameText.maxPointsPerDay))").font(.display(20)).foregroundStyle(Theme.inkSoft)
                }
                if let board, let me = board.me {
                    Button(action: showRanks) {
                        Text("\(Text("#\(me.rank)").bold().foregroundStyle(Theme.sun)) of \(board.totalPlayers) today · \(Text("Leaderboard").bold().underline())")
                    }
                    .buttonStyle(.plain)
                }
                Button("See results & share") { path = [challenge.date] }
                    .buttonStyle(ChunkyButtonStyle.primary).padding(.top, 8)
                TimelineView(.periodic(from: .now, by: 30)) { context in
                    Text("Next challenge in \(GameDate.countdown(from: context.date, to: GameDate.nextChallenge(after: serverNow)))")
                        .font(.game(.callout)).foregroundStyle(Theme.inkSoft)
                        .frame(maxWidth: .infinity)
                }
                .padding(.top, 6)
            } else {
                Text(attempt.map { "You've finished \($0.roundsFinished) of 5." } ?? "Five questions. Closest guess wins.")
                    .foregroundStyle(Theme.inkSoft)
                Button(attempt == nil ? "Play today's five" : "Continue") { isPlaying = true }
                    .buttonStyle(ChunkyButtonStyle.primary).padding(.top, 8)
            }
        }
        .card(padding: 22)
    }

    private func winnerCard(_ prize: WinnerCode) -> some View {
        VStack(spacing: 6) {
            Text("🏆").font(.largeTitle).accessibilityHidden(true)
            Text("YOU WON LAST WEEK!").font(.display(24)).foregroundStyle(Theme.sun)
            Text("Your winner verification code (week of \(GameDate.short(prize.weekStart))):").foregroundStyle(Theme.inkSoft)
            Text(prize.code).font(.display(34)).kerning(3).textSelection(.enabled)
            Text("Only you can see this. If the host asks, share it to confirm you're the winner.")
                .font(.game(.footnote)).foregroundStyle(Theme.inkSoft)
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .card(border: Theme.sun)
    }

    private func leadersCard(_ leaders: LeadersSummary) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            if let today = leaders.today {
                leaderRow("👑", "Leading today", today, detail: "of \(today.players ?? 0) played")
            } else {
                Text("👑  Nobody has finished today yet. Be the first!").foregroundStyle(Theme.inkSoft)
            }
            if let week = leaders.week {
                Divider().overlay(Theme.line)
                leaderRow("🏆", "Leading this week", week, detail: week.daysPlayed.map { "\($0) day\($0 == 1 ? "" : "s")" })
            }
            if let last = leaders.lastWeek {
                Divider().overlay(Theme.line)
                leaderRow("🥇", "Last week's champion", last, detail: nil)
            }
        }
        .card(padding: 18)
    }

    private func leaderRow(_ icon: String, _ label: String, _ leader: Leader, detail: String?) -> some View {
        Button(action: showRanks) {
            HStack(spacing: 10) {
                Text(icon).accessibilityHidden(true)
                AvatarView(id: leader.avatarId)
                VStack(alignment: .leading, spacing: 1) {
                    Text(label).font(.game(.footnote, weight: .bold)).foregroundStyle(Theme.inkSoft)
                    Text((leader.isViewer ? "You!" : leader.name) + (leader.tiedWith > 0 ? " +\(leader.tiedWith) tied" : ""))
                        .font(.game(.body, weight: .semibold)).lineLimit(1)
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 1) {
                    Text(GameText.points(leader.total)).font(.display(20)).foregroundStyle(Theme.sun)
                    if let detail { Text(detail).font(.game(.caption2)).foregroundStyle(Theme.inkSoft) }
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
    }
}
