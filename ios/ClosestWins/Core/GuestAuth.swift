import Foundation
import Security

/// Guest sign-in. A local development server uses a cookie, which URLSession handles by itself.
/// The live server uses Supabase: the app holds a short-lived access token and a refresh token.
/// Those are the only key to a guest's scores, so they're kept in the Keychain.
actor GuestAuth {
    struct Tokens: Codable {
        var access: String
        var refresh: String
        var expires: Date
    }

    private struct ServerInfo: Decodable {
        struct Supabase: Decodable {
            let url: URL
            let publishableKey: String
        }
        let supabase: Supabase?
    }

    private let baseURL: URL
    private let store: TokenStore
    private var server: ServerInfo?
    private var tokens: Tokens?
    private var refreshing: Task<Tokens, Error>?

    init(baseURL: URL) {
        self.baseURL = baseURL
        store = TokenStore(account: baseURL.absoluteString)
        tokens = store.load()
    }

    /// A token that's good for at least another minute, or nil when this device has no Supabase session.
    func accessToken() async throws -> String? {
        guard let tokens else { return nil }
        if tokens.expires > Date().addingTimeInterval(60) { return tokens.access }
        return try await refresh(replacing: tokens.access)
    }

    /// Trades the refresh token for a new pair. Requests that need this at the same time share one exchange,
    /// because each refresh token works only once.
    func refresh(replacing old: String) async throws -> String? {
        if let refreshing { return try await refreshing.value.access }
        guard let tokens else { return nil }
        if tokens.access != old { return tokens.access }
        let task = Task { try await requestTokens("token?grant_type=refresh_token", body: ["refresh_token": tokens.refresh]) }
        refreshing = task
        defer { refreshing = nil }
        do {
            let new = try await task.value
            save(new)
            return new.access
        } catch let error as APIError where error.code == "session_ended" {
            save(nil)
            return nil
        }
    }

    /// Starts a guest session. Returns false for a local server, which uses its own cookie instead.
    func signIn() async throws -> Bool {
        if try await accessToken() != nil { return true }
        guard try await serverInfo().supabase != nil else { return false }
        save(try await requestTokens("signup", body: [:]))
        return true
    }

    /// Forgets this device's guest. Only for a deleted account: there's no way back to it.
    func forget() {
        save(nil)
    }

    private func save(_ new: Tokens?) {
        tokens = new
        store.save(new)
    }

    private func serverInfo() async throws -> ServerInfo {
        if let server { return server }
        let (data, status) = try await Self.load(URLRequest(url: baseURL.appending(path: "api/session")))
        guard status == 200, let info = try? JSONDecoder().decode(ServerInfo.self, from: data) else {
            throw APIError(status: status, code: "sign_in", message: "This server doesn't support the app yet.")
        }
        server = info
        return info
    }

    private func requestTokens(_ path: String, body: [String: String]) async throws -> Tokens {
        struct Response: Decodable {
            let access_token: String
            let refresh_token: String
            let expires_in: Double
        }
        guard let supabase = try await serverInfo().supabase, let url = URL(string: "auth/v1/\(path)", relativeTo: supabase.url.appending(path: "/")) else {
            throw APIError(status: 0, code: "sign_in", message: "Couldn't start a guest session.")
        }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue(supabase.publishableKey, forHTTPHeaderField: "apikey")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)
        let (data, status) = try await Self.load(request)
        if status == 200, let r = try? JSONDecoder().decode(Response.self, from: data) {
            return Tokens(access: r.access_token, refresh: r.refresh_token, expires: Date().addingTimeInterval(r.expires_in))
        }
        // Only a definite "no such session" ends it. Anything else may be temporary, and a guest can't sign back in.
        struct Failure: Decodable { let error_code: String? }
        let reason = (try? JSONDecoder().decode(Failure.self, from: data))?.error_code ?? ""
        let ended = ["refresh_token_not_found", "refresh_token_already_used", "session_not_found", "session_expired", "user_not_found"].contains(reason)
        throw APIError(status: status, code: ended ? "session_ended" : "sign_in", message: "Couldn't start a guest session. Please try again.")
    }

    private static func load(_ request: URLRequest) async throws -> (Data, Int) {
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            return (data, (response as? HTTPURLResponse)?.statusCode ?? 0)
        } catch {
            throw APIError(status: 0, code: "network", message: "Can't reach the server. Check your connection.")
        }
    }
}

/// One Keychain item per server.
struct TokenStore {
    let account: String

    private static let service = "closest-wins.guest-session"
    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: Self.service, kSecAttrAccount as String: account]
    }

    func load() -> GuestAuth.Tokens? {
        var result: CFTypeRef?
        let request = query.merging([kSecReturnData as String: true]) { $1 }
        guard SecItemCopyMatching(request as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return nil }
        return try? JSONDecoder().decode(GuestAuth.Tokens.self, from: data)
    }

    func save(_ tokens: GuestAuth.Tokens?) {
        guard let tokens, let data = try? JSONEncoder().encode(tokens) else {
            SecItemDelete(query as CFDictionary)
            return
        }
        let values: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlock,
        ]
        if SecItemUpdate(query as CFDictionary, values as CFDictionary) == errSecItemNotFound {
            SecItemAdd(query.merging(values) { $1 } as CFDictionary, nil)
        }
    }

    static func removeAll() {
        SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service] as CFDictionary)
    }
}
