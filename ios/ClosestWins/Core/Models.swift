import Foundation

// Mirrors the JSON returned by src/app/api. Only the fields the app uses are declared.

struct Player: Codable, Equatable {
    let id: String
    let name: String
    let avatarId: String
    let adjective: String
    let noun: String
}

struct MeResponse: Decodable {
    let mode: String
    let hasIdentity: Bool
    let player: Player?
}

struct ProfileResponse: Decodable {
    let player: Player
}

enum ScoringType: String, Decodable {
    case ratio, absolute, year, percent
}

struct Challenge: Decodable, Equatable {
    let id: String
    let date: String
    let number: Int
    let isDemo: Bool
}

struct Attempt: Decodable {
    let status: String
    let totalScore: Int
    let roundsFinished: Int
    /// Only present in results.
    let maxScore: Int?

    var isCompleted: Bool { status == "completed" }
}

struct Reveal: Decodable {
    let guess: Double?
    let answer: Double
    let score: Int
    let explanation: String
    let sourceUrl: String?
    let sourceTitle: String?
    let referencePeriod: String?
    let voided: Bool
    let voidedReason: String?

    var band: ScoreBand { ScoreBand(points: score, answered: guess != nil, voided: voided) }
}

struct Round: Decodable, Identifiable {
    let position: Int
    let prompt: String
    let unit: String
    let category: String
    let scoringType: ScoringType
    let allowDecimal: Bool
    let allowNegative: Bool
    let status: String
    let answerOpensAt: Date
    let deadlineAt: Date
    let reveal: Reveal?

    var id: Int { position }
    var isOpen: Bool { status == "open" }
}

struct Timing: Decodable {
    let readingMs: Double
    let answerMs: Double
    let submitGraceMs: Double
}

struct PlayState: Decodable {
    let serverNow: Date
    let timing: Timing
    let challenge: Challenge?
    let attempt: Attempt?
    let rounds: [Round]
    let nextPosition: Int?
    let nextCategory: String?
}

struct SubmitResult: Decodable {
    let state: PlayState
}

struct EveryoneQuestion: Decodable {
    let position: Int
    let submitted: Int
    let median: Double?
    let higherPct: Int
    let lowerPct: Int
    let beatPct: Int?
}

struct EveryoneStats: Decodable {
    let rank: Int?
    let players: Int
    let questions: [EveryoneQuestion]
}

struct ResultsView: Decodable {
    let challenge: Challenge
    let attempt: Attempt?
    let rounds: [Round]
    let everyone: EveryoneStats?
}

struct BoardRow: Decodable, Identifiable {
    let rank: Int
    let playerId: String
    let name: String
    let avatarId: String
    let total: Int
    let isViewer: Bool
    let daysPlayed: Int?
    let daysCounted: Int?
    let average: Int?

    var id: String { playerId }
}

struct Board: Decodable {
    let date: String
    let weekStart: String?
    let weekEnd: String?
    let final: Bool?
    let totalPlayers: Int
    let top: [BoardRow]
    let me: BoardRow?
}

struct BoardResponse: Decodable {
    let board: Board
}

struct WeekPodium: Decodable, Identifiable {
    let weekStart: String
    let players: Int
    let podium: [BoardRow]

    var id: String { weekStart }
}

struct ChampionsResponse: Decodable {
    let weeks: [WeekPodium]
}

struct Leader: Decodable {
    let name: String
    let avatarId: String
    let total: Int
    let tiedWith: Int
    let isViewer: Bool
    let daysPlayed: Int?
    let players: Int?
}

struct LeadersSummary: Decodable {
    let today: Leader?
    let week: Leader?
    let lastWeek: Leader?
}

struct WinnerCode: Decodable {
    let weekStart: String
    let code: String
}

struct SummaryResponse: Decodable {
    let leaders: LeadersSummary
    let prize: WinnerCode?
}

struct PastGame: Decodable, Hashable, Identifiable {
    let date: String
    let number: Int
    let total: Int
    let status: String

    var id: String { date }
    var isCompleted: Bool { status == "completed" }
}

struct HistoryResponse: Decodable {
    let history: [PastGame]
}

struct GroupSummary: Decodable, Hashable, Identifiable {
    let id: String
    let label: String
    let memberCount: Int
    let isOwner: Bool
}

struct GroupsResponse: Decodable {
    let groups: [GroupSummary]
}

struct GroupResponse: Decodable {
    let group: GroupSummary
}

struct GroupMember: Decodable, Identifiable {
    let playerId: String
    let name: String
    let avatarId: String
    let role: String
    let isViewer: Bool

    var id: String { playerId }
}

struct GroupDetail: Decodable {
    struct Waiting: Decodable {
        let name: String
    }

    let label: String
    let inviteCode: String
    let isOwner: Bool
    let members: [GroupMember]
    let date: String
    let daily: [BoardRow]
    let notFinished: [Waiting]
    let weekStart: String
    let weekly: [BoardRow]
}

struct GroupDetailResponse: Decodable {
    let group: GroupDetail
}
