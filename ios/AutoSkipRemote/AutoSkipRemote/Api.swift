import Foundation

/// The whole network layer. See PROTOCOL.md for the contract.
///
/// URLSession and Codable only — this app makes six kinds of request to one
/// server on the LAN, and a dependency manager would be more setup than code.
///
/// Errors carry a sentence meant for a person. A remote on a home network fails
/// constantly and boringly — the PC is asleep, the phone moved to cellular, the
/// token was rotated — and the UI has to say which of those it was.

struct LibraryItem: Codable, Identifiable, Hashable {
    var id: String = ""
    var title: String
    var subtitle: String = ""
    var url: String
    var service: String = ""
    var poster: String?
    var progress: Double = 0

    /// The server assigns ids; `url` is what is actually unique in a list.
    var listID: String { url }
}

struct LibraryResponse: Codable {
    var library: [LibraryItem] = []
    var continueWatching: [LibraryItem] = []
}

struct PlaybackState: Codable {
    var online: Bool = false
    var service: String?
    var title: String?
    var playing: Bool = false
    var position: Int = 0
    var duration: Int = 0
    var browsers: Int = 0
}

struct SearchResult: Codable, Identifiable, Hashable {
    var id: String
    var kind: String
    var title: String
    var year: String?
    var overview: String = ""
    var poster: String?
}

struct SearchResponse: Codable {
    var results: [SearchResult] = []
}

struct ServerError: Codable {
    var error: String
}

enum ApiError: LocalizedError {
    case message(String)

    var errorDescription: String? {
        switch self {
        case .message(let text): return text
        }
    }
}

/// The command vocabulary, mirrored from `server/commands.js`. An enum rather
/// than free-form JSON so an unknown command cannot be constructed — the server
/// would reject it anyway, but failing at compile time beats failing over the
/// network.
enum Command {
    case open(url: String, fullscreen: Bool = true)
    case fullscreen(on: Bool)
    case play
    case pause
    case playPause
    case seek(by: Int)
    case skip
    case nextEpisode
    case volume(level: Double)
    case mute(on: Bool)
    case refresh

    var body: [String: Any] {
        switch self {
        case .open(let url, let fullscreen):
            return ["type": "open", "url": url, "fullscreen": fullscreen]
        case .fullscreen(let on): return ["type": "fullscreen", "on": on]
        case .play: return ["type": "play"]
        case .pause: return ["type": "pause"]
        case .playPause: return ["type": "playPause"]
        case .seek(let by): return ["type": "seek", "by": by]
        case .skip: return ["type": "skip"]
        case .nextEpisode: return ["type": "nextEpisode"]
        case .volume(let level): return ["type": "volume", "level": level]
        case .mute(let on): return ["type": "mute", "on": on]
        case .refresh: return ["type": "refresh"]
        }
    }
}

struct Api {
    let server: String
    let token: String

    private var session: URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 15
        config.waitsForConnectivity = false
        return URLSession(configuration: config)
    }

    private func request(_ path: String, method: String = "GET", body: Data? = nil) throws -> URLRequest {
        guard let url = URL(string: server + path) else {
            throw ApiError.message("That server address is not usable")
        }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            request.httpBody = body
            request.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        }
        return request
    }

    /// The server reports failures as `{"error": "..."}`, and those messages are
    /// written to be read — "no browser connected", "search needs a TMDB API
    /// key". Replacing them with the status code throws away the useful part.
    private func send(_ request: URLRequest) async throws -> Data {
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch let error as URLError {
            switch error.code {
            case .timedOut: throw ApiError.message("The PC did not answer — is it awake?")
            case .cannotConnectToHost, .networkConnectionLost:
                throw ApiError.message("Cannot reach \(server) — is the server running?")
            case .cannotFindHost: throw ApiError.message("Cannot find \(server) on this network")
            default: throw ApiError.message(error.localizedDescription)
            }
        }

        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            if let reported = try? JSONDecoder().decode(ServerError.self, from: data) {
                throw ApiError.message(reported.error)
            }
            switch status {
            case 401: throw ApiError.message("Wrong token — re-pair with the token the server printed")
            case 429: throw ApiError.message("Too many bad tokens; locked out for a few minutes")
            default: throw ApiError.message("Server error \(status)")
            }
        }
        return data
    }

    private func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        do {
            return try JSONDecoder().decode(type, from: data)
        } catch {
            throw ApiError.message("The server sent something this app could not read")
        }
    }

    func state() async throws -> PlaybackState {
        try decode(PlaybackState.self, from: try await send(try request("/api/state")))
    }

    func library() async throws -> LibraryResponse {
        try decode(LibraryResponse.self, from: try await send(try request("/api/library")))
    }

    func search(_ query: String) async throws -> [SearchResult] {
        let encoded = query.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? ""
        let data = try await send(try request("/api/search?q=\(encoded)"))
        return try decode(SearchResponse.self, from: data).results
    }

    func add(_ item: LibraryItem) async throws {
        let body = try JSONEncoder().encode(item)
        _ = try await send(try request("/api/library", method: "POST", body: body))
    }

    func remove(id: String) async throws {
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id
        _ = try await send(try request("/api/library/\(encoded)", method: "DELETE"))
    }

    func send(_ command: Command) async throws {
        let body = try JSONSerialization.data(withJSONObject: command.body)
        _ = try await send(try request("/api/command", method: "POST", body: body))
    }
}

/// Normalising what someone types into the server box. Ported deliberately from
/// the extension's `normalizeServer`, including the two bugs it was fixed for:
/// "starts with http" turns `ftp://pc` into the origin `http://ftp`, and
/// "contains a colon" reads `pc.local:8787` as the scheme `pc.local`, because
/// dots and dashes are legal scheme characters. A scheme is a scheme only when
/// followed by `//`; a colon before digits is a port.
enum ServerAddress {
    static func normalize(_ raw: String) -> String? {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { return nil }

        let hasAuthority = text.range(of: "^[a-z][a-z0-9+.-]*://", options: [.regularExpression, .caseInsensitive]) != nil
        let hasBareScheme = text.range(of: "^[a-z][a-z0-9+.-]*:[^0-9]", options: [.regularExpression, .caseInsensitive]) != nil

        let candidate: String
        if hasAuthority {
            candidate = text
        } else if hasBareScheme {
            return nil
        } else {
            candidate = "http://" + text
        }

        guard let components = URLComponents(string: candidate),
              let scheme = components.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              let host = components.host, !host.isEmpty
        else { return nil }

        let port = components.port.map { ":\($0)" } ?? ""
        return "\(scheme)://\(host)\(port)"
    }
}
