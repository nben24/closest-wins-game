import Foundation
import Observation

/// Runs one day's game. The server owns the clock and the score: this only shows
/// its deadlines (corrected for clock differences) and sends the guess on time.
@MainActor @Observable
final class PlayModel {
    enum Phase {
        case reading, answering, expired
    }

    private(set) var state: PlayState?
    private(set) var error: String?
    private(set) var isStarting = false
    private(set) var isSubmitting = false
    /// Changes only when the round moves on, so the screen isn't redrawn on every tick.
    private(set) var phase: Phase?
    /// Last question whose answer the player has already dismissed.
    private(set) var acknowledged = 0
    var draft = "" {
        didSet { if let key = roundKey { UserDefaults.standard.set(draft, forKey: "draft-\(key)") } }
    }

    private var clockOffset: TimeInterval = 0
    private var submissionId = UUID().uuidString

    /// Starting from a state that's already loaded skips the spinner; a refresh still follows.
    init(initial: PlayState? = nil) {
        // An open round needs a fresh clock reading, so let the refresh load it.
        guard let initial, let id = initial.challenge?.id, !initial.rounds.contains(where: \.isOpen) else { return }
        state = initial
        acknowledged = UserDefaults.standard.integer(forKey: "seen-\(id)")
    }

    // MARK: Derived

    var openRound: Round? { state?.rounds.first(where: \.isOpen) }

    var unseenReveal: Round? {
        guard openRound == nil else { return nil }
        return state?.rounds.first { !$0.isOpen && $0.position > acknowledged }
    }

    /// Identifies the open round, so the view can restart its clock when it changes.
    var roundKey: String? {
        guard let id = state?.challenge?.id, let round = openRound else { return nil }
        return "\(id)-\(round.position)"
    }

    /// When the current phase ends, on this device's clock.
    var phaseEnd: Date? {
        guard let round = openRound, let phase else { return nil }
        return (phase == .reading ? round.answerOpensAt : round.deadlineAt).addingTimeInterval(-clockOffset)
    }

    private func updatePhase() {
        let serverNow = Date().addingTimeInterval(clockOffset)
        let new: Phase? = openRound.map { serverNow < $0.answerOpensAt ? .reading : serverNow < $0.deadlineAt ? .answering : .expired }
        if new != phase { phase = new }
    }

    var hasImplausibleYear: Bool {
        openRound?.scoringType == .year && !draft.isEmpty && !NumberInput.isPlausibleYear(draft)
    }

    // MARK: Actions

    func refresh() async {
        let sentAt = Date()
        do {
            apply(try await API.shared.get("/api/play/state"), sentAt: sentAt)
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }

    func begin(_ position: Int) async {
        guard let challengeId = state?.challenge?.id, !isStarting else { return }
        struct Body: Encodable { let challengeId: String; let position: Int }
        isStarting = true
        defer { isStarting = false }
        let sentAt = Date()
        do {
            apply(try await API.shared.post("/api/play/begin", Body(challengeId: challengeId, position: position)), sentAt: sentAt)
        } catch let error as APIError where ["out_of_order", "challenge_changed"].contains(error.code) {
            await refresh()
        } catch {
            self.error = error.localizedDescription
        }
    }

    /// Moves an open round from phase to phase and sends whatever is typed when time runs out.
    func runClock() async {
        guard let key = roundKey else { return }
        while !Task.isCancelled, roundKey == key {
            updatePhase()
            if phase == .expired, !isSubmitting {
                // Unstructured: leaving the screen must not cancel the final submission.
                await Task { await self.submit() }.value
                if roundKey == key { try? await Task.sleep(for: .seconds(1)) }
            }
            // Short steps, so a corrected clock or a return from the background is noticed.
            let wait = min(0.25, max(0.01, phaseEnd?.timeIntervalSinceNow ?? 0.25))
            try? await Task.sleep(for: .seconds(wait), tolerance: .milliseconds(5))
        }
    }

    func submit() async {
        guard let challengeId = state?.challenge?.id, let round = openRound, let key = roundKey, !isSubmitting else { return }
        struct Body: Encodable {
            let challengeId: String
            let position: Int
            let guess: String?
            let submissionId: String

            func encode(to encoder: Encoder) throws {
                var c = encoder.container(keyedBy: CodingKeys.self)
                try c.encode(challengeId, forKey: .challengeId)
                try c.encode(position, forKey: .position)
                try c.encode(guess, forKey: .guess) // the server expects an explicit null for a blank
                try c.encode(submissionId, forKey: .submissionId)
            }
            enum CodingKeys: CodingKey { case challengeId, position, guess, submissionId }
        }
        isSubmitting = true
        defer { isSubmitting = false }
        let body = Body(challengeId: challengeId, position: round.position, guess: draft.isEmpty ? nil : draft, submissionId: submissionId)
        let graceEnd = round.deadlineAt.addingTimeInterval((state?.timing.submitGraceMs ?? 1500) / 1000)

        for _ in 0..<4 {
            let sentAt = Date()
            do {
                let result: SubmitResult = try await API.shared.post("/api/play/submit", body)
                UserDefaults.standard.removeObject(forKey: "draft-\(key)")
                UserDefaults.standard.removeObject(forKey: "submission-\(key)")
                apply(result.state, sentAt: sentAt)
                return
            } catch let error as APIError where error.code == "too_early" {
                try? await Task.sleep(for: .milliseconds(300))
            } catch let error as APIError where error.isRetryable && Date().addingTimeInterval(clockOffset) <= graceEnd {
                try? await Task.sleep(for: .milliseconds(400))
            } catch {
                break
            }
        }
        // Fall back to whatever the server decided.
        await refresh()
    }

    func acknowledge(_ position: Int) {
        acknowledged = position
        if let id = state?.challenge?.id { UserDefaults.standard.set(position, forKey: "seen-\(id)") }
    }

    private func apply(_ new: PlayState, sentAt: Date) {
        let receivedAt = Date()
        // Assume the server stamped its time halfway through the round trip.
        clockOffset = new.serverNow.timeIntervalSince(sentAt.addingTimeInterval(receivedAt.timeIntervalSince(sentAt) / 2))
        let previousChallenge = state?.challenge?.id
        let previousKey = roundKey
        state = new
        error = nil
        if let id = new.challenge?.id {
            let saved = UserDefaults.standard.integer(forKey: "seen-\(id)")
            acknowledged = id == previousChallenge ? max(acknowledged, saved) : saved
        }
        if let key = roundKey, key != previousKey {
            // Pick up a guess in progress if the app was closed mid-question.
            submissionId = UserDefaults.standard.string(forKey: "submission-\(key)") ?? UUID().uuidString
            UserDefaults.standard.set(submissionId, forKey: "submission-\(key)")
            draft = UserDefaults.standard.string(forKey: "draft-\(key)") ?? ""
        }
        updatePhase()
    }
}
