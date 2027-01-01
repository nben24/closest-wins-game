import SwiftUI

struct PlayView: View {
    /// Called with the game date to show its results, or nil to go back home.
    let onClose: (String?) -> Void

    @Environment(\.scenePhase) private var scenePhase
    @State private var game: PlayModel

    init(initial: PlayState?, onClose: @escaping (String?) -> Void) {
        self.onClose = onClose
        _game = State(initialValue: PlayModel(initial: initial))
    }

    /// Which step is showing. Only a change of step animates, never typing or the timer.
    private var step: String {
        if let round = game.unseenReveal { return "reveal-\(round.position)" }
        if let round = game.openRound { return "question-\(round.position)" }
        return game.state == nil ? "loading" : "ready-\(game.state?.nextPosition ?? 0)"
    }

    var body: some View {
        Stage {
            VStack(spacing: 12) {
                header
                VStack(spacing: 12) { content }
                    .id(step)
                    .transition(.asymmetric(insertion: .opacity.combined(with: .offset(y: 14)), removal: .opacity))
            }
            .animation(.snappy(duration: 0.28), value: step)
            .padding(.horizontal, 16)
            .padding(.bottom, 8)
        }
        .dynamicTypeSize(...DynamicTypeSize.xxLarge) // the question and keypad must share one screen
        .task { await game.refresh() }
        .task(id: game.roundKey) { await game.runClock() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await game.refresh() } }
        }
    }

    private var header: some View {
        HStack {
            Button { onClose(nil) } label: {
                Image(systemName: "xmark").font(.headline).frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel("Close")
            Spacer()
            progress
            Spacer()
            Color.clear.frame(width: 44, height: 44)
        }
        .foregroundStyle(Theme.inkSoft)
    }

    private var progress: some View {
        HStack(spacing: 6) {
            ForEach(1...5, id: \.self) { position in
                let round = game.state?.rounds.first { $0.position == position }
                let isCurrent = round?.isOpen == true || (round == nil && game.state?.nextPosition == position)
                Capsule()
                    .fill(round != nil && round?.isOpen == false ? .white : isCurrent ? Theme.pink : Theme.line)
                    .frame(width: 34, height: 9)
            }
        }
        .accessibilityElement()
        .accessibilityLabel("Progress: \(game.state?.attempt?.roundsFinished ?? 0) of 5 done")
    }

    @ViewBuilder private var content: some View {
        if let state = game.state {
            if let challenge = state.challenge {
                if let round = game.unseenReveal, let reveal = round.reveal {
                    revealScreen(round, reveal, state, challenge)
                } else if let round = game.openRound, let phase = game.phase {
                    QuestionView(game: game, round: round, phase: phase, timing: state.timing)
                } else if state.attempt?.isCompleted == true {
                    MessageCard(title: "You're done for today!", message: "\(GameText.points(state.attempt?.totalScore ?? 0)) points", action: "See results") {
                        onClose(challenge.date)
                    }
                    Spacer()
                } else {
                    readyScreen(state)
                }
            } else {
                MessageCard(title: "Today's challenge isn't ready yet", message: "Please check back a little later.")
                Spacer()
            }
        } else if let error = game.error {
            MessageCard(title: "Something went wrong", message: error, action: "Try again") { Task { await game.refresh() } }
            Spacer()
        } else {
            LoadingView()
            Spacer()
        }
    }

    private func readyScreen(_ state: PlayState) -> some View {
        let position = state.nextPosition ?? 1
        return VStack(spacing: 16) {
            Spacer()
            VStack(spacing: 12) {
                Text("Question \(position) of 5").smallLabel()
                if let category = state.nextCategory {
                    Text(GameText.category(category))
                        .font(.game(.callout, weight: .semibold)).foregroundStyle(Theme.inkSoft)
                        .padding(.horizontal, 14).padding(.vertical, 6)
                        .background(Theme.paper, in: Capsule())
                        .overlay { Capsule().strokeBorder(Theme.line) }
                }
                Text("READY?").font(.display(44, relativeTo: .largeTitle))
                Text("You'll get \(Int(state.timing.readingMs / 1000)) seconds to read, then \(Int(state.timing.answerMs / 1000)) seconds to answer.")
                    .foregroundStyle(Theme.inkSoft)
                Button(game.isStarting ? "Starting…" : "Show the question") { Task { await game.begin(position) } }
                    .buttonStyle(ChunkyButtonStyle.primary)
                    .disabled(game.isStarting)
                    .padding(.top, 12)
            }
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .card(padding: 24)
            if let attempt = state.attempt {
                Text("Score so far: \(Text(GameText.points(attempt.totalScore)).bold().foregroundStyle(.white))").foregroundStyle(Theme.inkSoft)
            }
            if let error = game.error {
                Text(error).font(.game(.callout, weight: .semibold)).foregroundStyle(Theme.coral)
            }
            Spacer()
            Spacer()
        }
    }

    private func revealScreen(_ round: Round, _ reveal: Reveal, _ state: PlayState, _ challenge: Challenge) -> some View {
        let isLast = state.attempt?.isCompleted == true
        return VStack(spacing: 12) {
            ScrollView {
                RevealCard(round: round, reveal: reveal, isDemo: challenge.isDemo).padding(.bottom, 10)
            }
            .scrollBounceBehavior(.basedOnSize)
            HStack {
                Text("Total").foregroundStyle(Theme.inkSoft)
                Spacer()
                Text(GameText.points(state.attempt?.totalScore ?? 0)).font(.display(24))
            }
            .font(.game(.title3))
            Button(isLast ? "See my results" : "Next question") {
                game.acknowledge(round.position)
                if isLast { onClose(challenge.date) }
            }
            .buttonStyle(ChunkyButtonStyle.secondary)
        }
        .sensoryFeedback(trigger: round.position, { _, _ in reveal.score >= 700 ? .success : .impact })
        .onAppear { AccessibilityNotification.ScreenChanged().post() }
    }
}

private struct QuestionView: View {
    @Bindable var game: PlayModel
    let round: Round
    let phase: PlayModel.Phase
    let timing: Timing

    private var isInputEnabled: Bool { phase == .answering && !game.isSubmitting }

    var body: some View {
        VStack(spacing: 10) {
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    Text(GameText.category(round.category)).smallLabel()
                    Text(round.prompt).font(.display(25)).fixedSize(horizontal: false, vertical: true)
                }
                .card(padding: 16)
                .padding(.bottom, 8)
            }
            .scrollBounceBehavior(.basedOnSize)
            timer
            entry
            Keypad(value: $game.draft, round: round)
                .disabled(!isInputEnabled)
            Button("Lock it in") { Task { await game.submit() } }
                .buttonStyle(ChunkyButtonStyle.primary)
                .disabled(!isInputEnabled || game.hasImplausibleYear)
        }
    }

    private var timer: some View {
        CountdownBar(phase: phase, end: game.phaseEnd ?? .now, total: (phase == .reading ? timing.readingMs : timing.answerMs) / 1000)
    }

    private var entry: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .lastTextBaseline) {
                Text(game.draft.isEmpty ? (isInputEnabled ? "Your guess" : "Get ready…") : NumberInput.display(game.draft))
                    .font(.display(32))
                    .foregroundStyle(game.draft.isEmpty ? Theme.inkSoft.opacity(0.6) : .white)
                    .lineLimit(1).minimumScaleFactor(0.5)
                    .accessibilityIdentifier("guess")
                Spacer()
                if !round.unit.isEmpty {
                    Text(round.unit).font(.game(.title3, weight: .bold)).foregroundStyle(Theme.inkSoft)
                }
            }
            Text(hint)
                .font(.game(.footnote, weight: game.hasImplausibleYear ? .bold : .regular))
                .foregroundStyle(game.hasImplausibleYear ? Theme.sun : Theme.inkSoft)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(isInputEnabled ? Theme.card : Theme.paper, in: RoundedRectangle(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(isInputEnabled ? .white : Theme.line, lineWidth: 2) }
    }

    private var hint: String {
        if game.isSubmitting { return "Locking in your answer…" }
        if phase == .expired { return "Time's up. Checking your answer…" }
        if game.hasImplausibleYear { return "Enter all 4 digits, like 1995" }
        let words = round.scoringType == .year ? nil : Double(game.draft).flatMap(GameText.words)
        return [words.map { "≈ \($0)" }, GameText.hint(for: round)].compactMap { $0 }.joined(separator: " · ")
    }
}

/// Redraws itself every frame so the rest of the screen doesn't have to.
private struct CountdownBar: View {
    let phase: PlayModel.Phase
    let end: Date
    let total: TimeInterval

    var body: some View {
        TimelineView(.animation(paused: phase == .expired)) { context in
            let remaining = phase == .expired ? 0 : max(0, end.timeIntervalSince(context.date))
            let seconds = Int(remaining.rounded(.up))
            let isUrgent = phase == .answering && seconds <= 3
            let color = phase == .reading ? Theme.sky : isUrgent ? Theme.coral : Theme.mint
            VStack(spacing: 5) {
                HStack {
                    Text(phase == .reading ? "Reading" : phase == .answering ? "Answer now" : "Time's up").foregroundStyle(color)
                    Spacer()
                    Text("\(seconds)s").monospacedDigit()
                }
                .font(.game(.callout, weight: .bold))
                Capsule().fill(Theme.line)
                    .overlay(alignment: .leading) {
                        Rectangle().fill(color).scaleEffect(x: min(1, remaining / total), anchor: .leading)
                    }
                    .clipShape(Capsule())
                    .frame(height: 11)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// In-app number pad: decimal and minus keys appear only when the question allows them.
private struct Keypad: View {
    @Binding var value: String
    let round: Round
    @State private var taps = 0

    private var rows: [[NumberInput.Key?]] {
        let left: NumberInput.Key? = round.allowNegative ? .negative : round.allowDecimal ? .decimal : nil
        var rows: [[NumberInput.Key?]] = [
            [.digit(1), .digit(2), .digit(3)], [.digit(4), .digit(5), .digit(6)], [.digit(7), .digit(8), .digit(9)],
            [left, .digit(0), .delete],
        ]
        if round.allowNegative && round.allowDecimal { rows.append([.decimal]) }
        return rows
    }

    var body: some View {
        VStack(spacing: 7) {
            if round.scoringType == .ratio {
                HStack(spacing: 7) {
                    magnitude("thousand", 3)
                    magnitude("million", 6)
                    magnitude("billion", 9)
                }
            }
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                HStack(spacing: 7) {
                    ForEach(Array(row.enumerated()), id: \.offset) { _, key in
                        if let key { button(key) } else { Color.clear.frame(height: 48) }
                    }
                }
            }
        }
        .sensoryFeedback(.impact(weight: .light), trigger: taps)
    }

    private func button(_ key: NumberInput.Key) -> some View {
        Button {
            value = NumberInput.press(key, in: value, allowDecimal: round.allowDecimal, allowNegative: round.allowNegative)
            taps += 1
        } label: {
            Group {
                switch key {
                case .digit(let d): Text("\(d)")
                case .decimal: Text(".")
                case .negative: Text("±")
                case .delete: Image(systemName: "delete.left.fill").font(.title3)
                }
            }
        }
        .buttonStyle(KeyStyle(height: 48))
        .accessibilityLabel(label(key))
    }

    private func label(_ key: NumberInput.Key) -> String {
        switch key {
        case .digit(let d): "\(d)"
        case .decimal: "Decimal point"
        case .negative: "Toggle negative"
        case .delete: "Delete last digit"
        }
    }

    private func magnitude(_ word: String, _ places: Int) -> some View {
        Button {
            value = NumberInput.shift(value, places: places)
            taps += 1
        } label: {
            Text("× \(word)").font(.game(.subheadline, weight: .bold)).foregroundStyle(Theme.inkSoft)
        }
        .buttonStyle(KeyStyle(height: 38, fill: Theme.paper, border: Theme.line))
        .disabled(value.isEmpty || value == "-")
        .accessibilityLabel("Multiply by one \(word)")
    }
}

private struct KeyStyle: ButtonStyle {
    let height: CGFloat
    var fill = Theme.key
    var border = Color.clear
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.display(24))
            .foregroundStyle(.white)
            .frame(maxWidth: .infinity)
            .frame(height: height)
            .background(configuration.isPressed ? Theme.line : fill, in: RoundedRectangle(cornerRadius: 14))
            .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(border, lineWidth: 2) }
            .contentShape(Rectangle())
            .opacity(isEnabled ? 1 : 0.4)
            .scaleEffect(configuration.isPressed ? 0.95 : 1)
            // Light up at once, then fade, so quick taps are still visible.
            .animation(configuration.isPressed ? nil : .easeOut(duration: 0.18), value: configuration.isPressed)
    }
}
