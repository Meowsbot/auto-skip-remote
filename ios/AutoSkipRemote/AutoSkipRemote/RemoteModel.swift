import Foundation
import SwiftUI

/// App state. One observable object, because there is one server and one thing
/// playing on it.
@MainActor
final class RemoteModel: ObservableObject {

    @AppStorage("server") private var storedServer: String = ""
    @AppStorage("token") private var storedToken: String = ""

    @Published var paired = false
    @Published var loading = false
    @Published var message: String?

    @Published var playback = PlaybackState()
    @Published var library: [LibraryItem] = []
    @Published var continueWatching: [LibraryItem] = []
    @Published var searchResults: [SearchResult] = []
    @Published var searching = false

    private var api: Api?
    private var poller: Task<Void, Never>?

    var server: String { storedServer }

    init() {
        if !storedServer.isEmpty && !storedToken.isEmpty {
            api = Api(server: storedServer, token: storedToken)
            paired = true
            Task {
                await refresh()
                startPolling()
            }
        }
    }

    /// Polling, not a push channel. iOS suspends the app within seconds of it
    /// leaving the foreground and would drop a held connection anyway; two
    /// seconds while visible is what a transport bar actually needs. The task is
    /// cancelled on background, so nothing runs when nothing is watching.
    func startPolling() {
        poller?.cancel()
        poller = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(2))
                guard let self, let api = await self.api else { continue }
                if let state = try? await api.state() {
                    await MainActor.run { self.playback = state }
                }
            }
        }
    }

    func stopPolling() {
        poller?.cancel()
        poller = nil
    }

    func pair(server rawServer: String, token: String) async {
        guard let server = ServerAddress.normalize(rawServer) else {
            message = "That is not a valid address"
            return
        }
        guard !token.trimmingCharacters(in: .whitespaces).isEmpty else {
            message = "Paste the token the server printed"
            return
        }

        loading = true
        defer { loading = false }

        // /health takes no token, so check a real route — otherwise a wrong
        // token pairs happily and every later tap fails instead.
        let candidate = Api(server: server, token: token)
        do {
            playback = try await candidate.state()
        } catch {
            message = error.localizedDescription
            return
        }

        api = candidate
        storedServer = server
        storedToken = token
        paired = true
        message = "Paired with \(server)"
        await refresh()
        startPolling()
    }

    func unpair() {
        stopPolling()
        api = nil
        storedServer = ""
        storedToken = ""
        paired = false
        library = []
        continueWatching = []
        searchResults = []
        playback = PlaybackState()
    }

    func refresh() async {
        guard let api else { return }
        loading = true
        defer { loading = false }
        do {
            let response = try await api.library()
            library = response.library
            continueWatching = response.continueWatching
        } catch {
            message = error.localizedDescription
        }
    }

    /// Asks the PC to re-read its continue-watching rails, then reloads.
    func resync() async {
        await send(.refresh)
        try? await Task.sleep(for: .milliseconds(1500))
        await refresh()
    }

    func play(_ item: LibraryItem) async {
        await send(.open(url: item.url))
    }

    func send(_ command: Command) async {
        guard let api else { return }
        do {
            try await api.send(command)
        } catch {
            message = error.localizedDescription
        }
    }

    func search(_ query: String) async {
        guard let api else { return }
        guard !query.trimmingCharacters(in: .whitespaces).isEmpty else {
            searchResults = []
            return
        }
        searching = true
        defer { searching = false }
        do {
            searchResults = try await api.search(query)
        } catch {
            searchResults = []
            message = error.localizedDescription
        }
    }

    /// A searched title has no deep link — TMDB knows the show and which service
    /// carries it, never the URL that plays it, and no streaming service offers
    /// a public API that would. So the URL is captured once and remembered.
    func add(title: String, url: String, service: String, poster: String?) async {
        guard let api else { return }
        do {
            try await api.add(
                LibraryItem(title: title, url: url, service: service, poster: poster)
            )
            message = "Added \(title)"
            await refresh()
        } catch {
            message = error.localizedDescription
        }
    }

    func remove(_ item: LibraryItem) async {
        guard let api else { return }
        try? await api.remove(id: item.id)
        await refresh()
    }
}
