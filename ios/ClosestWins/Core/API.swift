import Foundation

struct APIError: LocalizedError {
    /// HTTP status, or 0 when the server couldn't be reached.
    let status: Int
    let code: String
    let message: String

    var errorDescription: String? { message }
    var isRetryable: Bool { status == 0 || status >= 500 }
}

/// Talks to the same JSON endpoints as the website. GuestAuth supplies the player's session.
struct API {
    static let shared = API()

    let auth = GuestAuth(baseURL: baseURL)

    private static let baseURL: URL = {
        #if DEBUG
        let override = ProcessInfo.processInfo.environment["CW_SERVER_URL"]
        return override.flatMap { URL(string: $0) } ?? URL(string: "http://localhost:3000")!
        #else
        return URL(string: GameText.siteURL)!
        #endif
    }()

    private let session: URLSession = {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 20
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: config)
    }()

    func get<T: Decodable>(_ path: String) async throws -> T {
        try await send(request(path))
    }

    func post<T: Decodable>(_ path: String, _ body: some Encodable) async throws -> T {
        var req = request(path)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONEncoder().encode(body)
        return try await send(req)
    }

    func delete<T: Decodable>(_ path: String) async throws -> T {
        var req = request(path)
        req.httpMethod = "DELETE"
        return try await send(req)
    }

    private func request(_ path: String) -> URLRequest {
        URLRequest(url: URL(string: path, relativeTo: Self.baseURL)!)
    }

    private func send<T: Decodable>(_ req: URLRequest) async throws -> T {
        let token = try await auth.accessToken()
        var (data, status) = try await load(req, token: token)
        if status == 401, let token, let renewed = try await auth.refresh(replacing: token) {
            (data, status) = try await load(req, token: renewed)
        }
        guard (200..<300).contains(status) else {
            let body = try? JSONDecoder().decode(ErrorBody.self, from: data)
            throw APIError(status: status, code: body?.error.code ?? "error", message: body?.error.message ?? "Something went wrong.")
        }
        do {
            return try Self.decoder.decode(T.self, from: data)
        } catch {
            throw APIError(status: status, code: "bad_response", message: "The server sent something this app doesn't understand.")
        }
    }

    private func load(_ req: URLRequest, token: String?) async throws -> (Data, Int) {
        var req = req
        if let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        do {
            let (data, response) = try await session.data(for: req)
            return (data, (response as? HTTPURLResponse)?.statusCode ?? 0)
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        } catch {
            throw APIError(status: 0, code: "network", message: "Can't reach the server. Check your connection.")
        }
    }

    private struct ErrorBody: Decodable {
        struct Detail: Decodable {
            let code: String
            let message: String
        }
        let error: Detail
    }

    /// Server dates are ISO 8601 with milliseconds.
    static let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let text = try decoder.singleValueContainer().decode(String.self)
            let style = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
            if let date = try? style.parse(text) { return date }
            return try Date.ISO8601FormatStyle().parse(text)
        }
        return decoder
    }()
}
