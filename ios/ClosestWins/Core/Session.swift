import Foundation
import Observation

/// Who is playing. Players are guests: no email or password.
@MainActor @Observable
final class Session {
    enum Status: Equatable {
        case loading, ready
        case failed(String)
    }

    private(set) var status: Status = .loading
    private(set) var player: Player?
    private var hasIdentity = false

    func load() async {
        status = .loading
        do {
            let me: MeResponse = try await API.shared.get("/api/me")
            player = me.player
            hasIdentity = me.hasIdentity
            status = .ready
        } catch is CancellationError {
            // The view went away; the next load starts over.
        } catch {
            status = .failed(error.localizedDescription)
        }
    }

    func saveProfile(avatarId: String, adjective: String, noun: String) async throws {
        if !hasIdentity {
            if try await !API.shared.auth.signIn() {
                struct Empty: Codable {}
                struct Ok: Decodable { let ok: Bool }
                let _: Ok = try await API.shared.post("/api/session", Empty())
            }
            hasIdentity = true
        }
        let saved: ProfileResponse = try await API.shared.post(
            "/api/profile", ["avatarId": avatarId, "adjective": adjective, "noun": noun])
        player = saved.player
    }
}
