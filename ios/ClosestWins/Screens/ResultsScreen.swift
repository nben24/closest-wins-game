import SwiftUI

struct ResultsScreen: View {
    let date: String

    @State private var results: ResultsView?
    @State private var error: String?

    var body: some View {
        Stage {
            ScrollView {
                VStack(spacing: 20) {
                    if let results {
                        if let attempt = results.attempt {
                            summary(results, attempt)
                            breakdown(results.rounds)
                            Text("ANSWERS").font(.display(26)).frame(maxWidth: .infinity, alignment: .leading)
                            ForEach(results.rounds) { round in
                                if let reveal = round.reveal {
                                    RevealCard(round: round, reveal: reveal, isDemo: results.challenge.isDemo)
                                    if !reveal.voided { everyone(round, results.everyone) }
                                }
                            }
                        } else {
                            MessageCard(title: "You haven't played #\(results.challenge.number) yet")
                        }
                    } else if let error {
                        MessageCard(title: "No results", message: error, action: "Try again") { Task { await load() } }
                    } else {
                        LoadingView()
                    }
                }
                .padding(16)
            }
        }
        .navigationTitle("Results")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Theme.paper, for: .navigationBar)
        .task { await load() }
    }

    private func load() async {
        do {
            results = try await API.shared.get("/api/results?date=\(date)")
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func summary(_ results: ResultsView, _ attempt: Attempt) -> some View {
        VStack(spacing: 6) {
            Text("\(GameText.title) #\(results.challenge.number) · \(GameDate.short(results.challenge.date))").smallLabel()
            Text(GameText.points(attempt.totalScore)).font(.display(66, relativeTo: .largeTitle)).foregroundStyle(Theme.sun)
                .accessibilityIdentifier("total")
            Text("out of \(GameText.points(attempt.maxScore ?? GameText.maxPointsPerDay))")
                .font(.game(.body, weight: .semibold)).foregroundStyle(Theme.inkSoft)
            if let everyone = results.everyone, let rank = everyone.rank {
                Text("You're \(Text("#\(rank)").bold().foregroundStyle(Theme.sun)) of \(everyone.players) player\(everyone.players == 1 ? "" : "s") today")
                    .padding(.top, 4)
            }
            if let text = GameText.shareText(results) {
                ShareLink(item: text) { Label("Share results", systemImage: "square.and.arrow.up") }
                    .buttonStyle(ChunkyButtonStyle.primary)
                    .padding(.top, 12)
            }
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .card(padding: 22)
    }

    private func breakdown(_ rounds: [Round]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("YOUR FIVE").font(.display(22))
            ForEach(rounds) { round in
                if let reveal = round.reveal {
                    let isHit = reveal.band == .bullseye
                    HStack(spacing: 10) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Q\(round.position)\(isHit ? " · Nailed it" : "")")
                                .font(.game(.footnote, weight: .bold)).foregroundStyle(isHit ? Theme.hit : Theme.inkSoft)
                            Text(round.prompt).font(.game(.callout)).lineLimit(2)
                            Text("Answer \(Text(GameText.value(reveal.answer, round.scoringType, unit: round.unit)).bold().foregroundStyle(.white)) · You \(Text(reveal.guess.map { GameText.value($0, round.scoringType) } ?? "—").bold().foregroundStyle(.white))")
                                .font(.game(.footnote)).foregroundStyle(Theme.inkSoft)
                        }
                        Spacer(minLength: 0)
                        VStack(alignment: .trailing, spacing: 4) {
                            Text(reveal.voided ? "—" : GameText.points(reveal.score))
                                .font(.display(20)).foregroundStyle(isHit ? Theme.hit : .white)
                            Text(reveal.band.symbol).foregroundStyle(Theme.inkSoft).accessibilityLabel(reveal.band.label)
                        }
                    }
                    .padding(12)
                    .background(isHit ? Theme.hitSoft : Theme.paper, in: RoundedRectangle(cornerRadius: 12))
                    .overlay { if isHit { RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.hit, lineWidth: 2) } }
                    .accessibilityElement(children: .combine)
                }
            }
        }
        .card(padding: 16)
    }

    @ViewBuilder private func everyone(_ round: Round, _ stats: EveryoneStats?) -> some View {
        if let question = stats?.questions.first(where: { $0.position == round.position }), let median = question.median {
            VStack(alignment: .leading, spacing: 4) {
                Text("Everyone · \(question.submitted) guesses").smallLabel()
                Text("Middle guess \(Text(GameText.value(median, round.scoringType, unit: round.unit)).bold()) · \(question.lowerPct)% too low · \(question.higherPct)% too high")
                if let beat = question.beatPct {
                    Text("You were closer than \(beat)% of players").font(.display(18)).foregroundStyle(Theme.sun)
                }
            }
            .card(padding: 16)
        }
    }
}
