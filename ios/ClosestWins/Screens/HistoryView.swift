import SwiftUI

struct HistoryView: View {
    @State private var games: [PastGame]?
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Stage {
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        Text("HISTORY").font(.display(36, relativeTo: .largeTitle))
                        if let games {
                            if games.isEmpty {
                                MessageCard(title: "No games yet", message: "Finish today's five and your score will show up here.")
                            } else {
                                stats(games.filter(\.isCompleted).map(\.total))
                                list(games)
                            }
                        } else if let error {
                            MessageCard(title: "Couldn't load your history", message: error, action: "Try again") { Task { await load() } }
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
            .navigationDestination(for: PastGame.self) { ResultsScreen(date: $0.date) }
            .task { await load() }
        }
    }

    private func load() async {
        do {
            let response: HistoryResponse = try await API.shared.get("/api/history")
            games = response.history
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func stats(_ totals: [Int]) -> some View {
        let average = totals.isEmpty ? nil : Int((Double(totals.reduce(0, +)) / Double(totals.count)).rounded())
        return HStack(spacing: 10) {
            stat("Played", "\(totals.count)")
            stat("Average", average.map(GameText.points) ?? "—")
            stat("Best", totals.max().map(GameText.points) ?? "—")
        }
    }

    private func stat(_ label: String, _ value: String) -> some View {
        VStack(spacing: 4) {
            Text(label).smallLabel().lineLimit(1).minimumScaleFactor(0.7)
            Text(value).font(.display(24)).lineLimit(1).minimumScaleFactor(0.6)
        }
        .frame(maxWidth: .infinity)
        .card(padding: 12)
        .accessibilityElement(children: .combine)
    }

    private func list(_ games: [PastGame]) -> some View {
        LazyVStack(spacing: 0) {
            ForEach(games) { game in
                NavigationLink(value: game) {
                    HStack {
                        Text("#\(game.number) · \(GameDate.weekday(game.date))").font(.game(.body, weight: .bold))
                        Spacer()
                        Text(game.isCompleted ? GameText.points(game.total) : "unfinished")
                            .font(.display(20)).foregroundStyle(game.isCompleted ? .white : Theme.inkSoft)
                        Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(Theme.inkSoft)
                    }
                    .frame(minHeight: 54)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                if game.id != games.last?.id { Divider().overlay(Theme.line) }
            }
        }
        .card(padding: 16)
    }
}
