import SwiftUI

struct LeaderboardView: View {
    enum Scope: String { case day, week }

    /// What to load; changing it cancels a request that's still running.
    private struct Query: Hashable {
        var scope: Scope = .day
        /// Any date in the week to show, or nil for the current one.
        var weekOf: String?
    }

    @State private var query = Query()
    /// Boards already seen, shown right away while a fresh copy loads.
    @State private var boards: [Query: Board] = [:]
    @State private var champions: [WeekPodium] = []
    @State private var error: String?

    private var board: Board? { boards[query] }
    private var isWeekly: Bool { query.scope == .week }

    var body: some View {
        NavigationStack {
            Stage {
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        Text("LEADERBOARD").font(.display(36, relativeTo: .largeTitle))
                        Picker("Period", selection: Binding(get: { query.scope }, set: { show(Query(scope: $0)) })) {
                            Text("Today").tag(Scope.day)
                            Text("Weekly").tag(Scope.week)
                        }
                        .pickerStyle(.segmented)

                        if isWeekly { weekStepper }
                        if let board {
                            boardCard(board)
                        } else if let error {
                            MessageCard(title: "Couldn't load the leaderboard", message: error, action: "Try again") { Task { await load() } }
                        } else {
                            LoadingView()
                        }
                        if isWeekly, !champions.isEmpty { championsCard }
                        Text("Only finished games count. Ties share a rank. Weekly rankings add up each player's best 5 days (Monday–Sunday).")
                            .font(.game(.footnote)).foregroundStyle(Theme.inkSoft)
                            .multilineTextAlignment(.center).frame(maxWidth: .infinity)
                    }
                    .padding(16)
                }
                .refreshable { await load() }
            }
            .toolbar { ToolbarItem(placement: .principal) { Wordmark() } }
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.paper, for: .navigationBar)
        }
        .task(id: query) { await load() }
    }

    private func show(_ new: Query) {
        error = nil
        query = new
    }

    private func load() async {
        let query = query
        do {
            let date = query.weekOf.map { "&date=\($0)" } ?? ""
            let response: BoardResponse = try await API.shared.get("/api/leaderboard?scope=\(query.scope.rawValue)\(date)")
            boards[query] = response.board
            if query == self.query { error = nil }
        } catch is CancellationError {
            return
        } catch {
            if query == self.query, board == nil { self.error = error.localizedDescription }
        }
        if query.scope == .week, let response: ChampionsResponse = try? await API.shared.get("/api/leaderboard/champions") {
            champions = response.weeks
        }
    }

    private var weekStepper: some View {
        let isCurrent = board?.final != true
        return HStack {
            Button("‹ Prev") { step(-7) }.disabled(board == nil)
            Spacer()
            Text(board.map { isCurrent ? "This week" : "Week of \(GameDate.short($0.weekStart ?? $0.date))" } ?? "…")
                .font(.game(.body, weight: .bold))
            Spacer()
            Button("Next ›") { step(7) }.disabled(board == nil).opacity(isCurrent ? 0 : 1).accessibilityHidden(isCurrent)
        }
        .font(.game(.body, weight: .bold))
        .frame(minHeight: 44)
    }

    private func step(_ days: Int) {
        guard let start = board?.weekStart else { return }
        show(Query(scope: .week, weekOf: GameDate.adding(days, to: start)))
    }

    private func boardCard(_ board: Board) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(subtitle(board)).font(.game(.callout)).foregroundStyle(Theme.inkSoft)
            if board.top.isEmpty {
                Text(board.final == true ? "Nobody played that week." : "Nobody has finished yet. Be the first!")
            }
            ForEach(board.top) { RankRow(row: $0) }
            if let me = board.me, !board.top.contains(where: \.isViewer) {
                Text("⋯").frame(maxWidth: .infinity).foregroundStyle(Theme.inkSoft).accessibilityHidden(true)
                RankRow(row: me)
            }
            if board.me == nil, !board.top.isEmpty, board.final != true {
                Text(isWeekly ? "Finish a day this week to get on the board." : "Finish today's five to get on the board.")
                    .font(.game(.callout)).foregroundStyle(Theme.inkSoft)
            }
        }
        .card(padding: 16)
    }

    private func subtitle(_ board: Board) -> String {
        if let start = board.weekStart, let end = board.weekEnd {
            return "\(GameDate.short(start)) – \(GameDate.short(end)) · best 5 days count · \(board.totalPlayers) player\(board.totalPlayers == 1 ? "" : "s")"
        }
        return "\(GameDate.long(board.date)) · \(board.totalPlayers) finished"
    }

    private var championsCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("PAST CHAMPIONS").font(.display(22))
            ForEach(champions) { week in
                VStack(alignment: .leading, spacing: 6) {
                    Text("Week of \(GameDate.short(week.weekStart)) · \(week.players) player\(week.players == 1 ? "" : "s")")
                        .font(.game(.footnote, weight: .bold)).foregroundStyle(Theme.inkSoft)
                    ForEach(week.podium) { row in
                        HStack(spacing: 8) {
                            Text(["🥇", "🥈", "🥉"][min(max(row.rank, 1), 3) - 1]).accessibilityLabel("Rank \(row.rank)")
                            AvatarView(id: row.avatarId, size: 28)
                            Text(row.name + (row.isViewer ? " (you)" : "")).lineLimit(1)
                            Spacer()
                            Text(GameText.points(row.total)).font(.display(17))
                        }
                    }
                }
            }
        }
        .card(padding: 16)
    }
}
