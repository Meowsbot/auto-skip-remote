import SwiftUI

struct ContentView: View {
    @EnvironmentObject private var model: RemoteModel
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Group {
            if model.paired {
                HomeView()
            } else {
                PairingView()
            }
        }
        .alert(
            "Remote",
            isPresented: Binding(
                get: { model.message != nil },
                set: { if !$0 { model.message = nil } }
            ),
            actions: { Button("OK", role: .cancel) { model.message = nil } },
            message: { Text(model.message ?? "") }
        )
        .onChange(of: scenePhase) { _, phase in
            // Nothing should poll while the app is not on screen; iOS would
            // suspend it within seconds anyway, and a task that resumes into a
            // dead socket just produces a spurious error on return.
            if phase == .active, model.paired { model.startPolling() } else { model.stopPolling() }
        }
    }
}

// MARK: - Pairing

struct PairingView: View {
    @EnvironmentObject private var model: RemoteModel
    @State private var server = ""
    @State private var token = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Auto Skip Remote").font(.largeTitle.bold())
            Text("Run the server on your PC. It prints an address and a token on startup.")
                .font(.subheadline)
                .foregroundStyle(.secondary)

            TextField("192.168.1.20:8787", text: $server)
                .textFieldStyle(.roundedBorder)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .keyboardType(.URL)

            SecureField("Token", text: $token)
                .textFieldStyle(.roundedBorder)

            Button {
                Task { await model.pair(server: server, token: token) }
            } label: {
                if model.loading {
                    ProgressView().frame(maxWidth: .infinity)
                } else {
                    Text("Pair").frame(maxWidth: .infinity)
                }
            }
            .buttonStyle(.borderedProminent)
            .disabled(model.loading)

            Spacer()
        }
        .padding(24)
    }
}

// MARK: - Home

struct HomeView: View {
    @EnvironmentObject private var model: RemoteModel

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                NowPlayingView()
                TabView {
                    ItemListView(
                        items: model.continueWatching,
                        empty: "Nothing in progress — pull to refresh once an episode is open on the PC"
                    )
                    .tabItem { Label("Continue", systemImage: "play.circle") }

                    ItemListView(items: model.library, empty: "No saved shows yet — add one from Search")
                        .tabItem { Label("Library", systemImage: "square.stack") }

                    SearchView()
                        .tabItem { Label("Search", systemImage: "magnifyingglass") }
                }
            }
            .navigationTitle(model.playback.online ? "Connected" : "PC not connected")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { Task { await model.resync() } } label: {
                        Image(systemName: "arrow.clockwise")
                    }
                }
                ToolbarItem(placement: .topBarLeading) {
                    Button("Unpair") { model.unpair() }
                }
            }
        }
    }
}

struct NowPlayingView: View {
    @EnvironmentObject private var model: RemoteModel

    private func clock(_ seconds: Int) -> String {
        String(format: "%d:%02d", seconds / 60, seconds % 60)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(model.playback.title ?? "Nothing playing")
                .font(.headline)
                .lineLimit(1)
            if model.playback.duration > 0 {
                Text("\(clock(model.playback.position)) / \(clock(model.playback.duration))")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            HStack(spacing: 14) {
                Button("-30s") { Task { await model.send(.seek(by: -30)) } }
                Button("-10s") { Task { await model.send(.seek(by: -10)) } }
                Button { Task { await model.send(.playPause) } } label: {
                    Image(systemName: "playpause.fill").font(.title2)
                }
                Button("+10s") { Task { await model.send(.seek(by: 10)) } }
                Button("+30s") { Task { await model.send(.seek(by: 30)) } }
            }

            HStack(spacing: 14) {
                Button("Skip now") { Task { await model.send(.skip) } }
                Button { Task { await model.send(.nextEpisode) } } label: {
                    Image(systemName: "forward.end.fill")
                }
                Button { Task { await model.send(.fullscreen(on: true)) } } label: {
                    Image(systemName: "arrow.up.left.and.arrow.down.right")
                }
            }
        }
        .buttonStyle(.bordered)
        .padding()
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.quaternary.opacity(0.3))
    }
}

struct ItemListView: View {
    @EnvironmentObject private var model: RemoteModel
    let items: [LibraryItem]
    let empty: String

    var body: some View {
        Group {
            if items.isEmpty {
                ContentUnavailableView("Nothing here", systemImage: "tray", description: Text(empty))
            } else {
                List {
                    ForEach(items, id: \.listID) { item in
                        Button {
                            Task { await model.play(item) }
                        } label: {
                            HStack {
                                if let poster = item.poster, let url = URL(string: poster) {
                                    AsyncImage(url: url) { image in
                                        image.resizable().aspectRatio(contentMode: .fill)
                                    } placeholder: {
                                        Color.gray.opacity(0.2)
                                    }
                                    .frame(width: 64, height: 36)
                                    .clipShape(RoundedRectangle(cornerRadius: 4))
                                }
                                VStack(alignment: .leading) {
                                    Text(item.title).lineLimit(2)
                                    if !item.service.isEmpty {
                                        Text(item.service).font(.caption).foregroundStyle(.secondary)
                                    }
                                }
                                Spacer()
                                Image(systemName: "play.fill").foregroundStyle(.tint)
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
                .refreshable { await model.refresh() }
            }
        }
    }
}

// MARK: - Search

struct SearchView: View {
    @EnvironmentObject private var model: RemoteModel
    @State private var query = ""
    @State private var pending: SearchResult?

    var body: some View {
        VStack {
            HStack {
                TextField("Search", text: $query)
                    .textFieldStyle(.roundedBorder)
                    .onSubmit { Task { await model.search(query) } }
                Button("Go") { Task { await model.search(query) } }
                    .disabled(model.searching)
            }
            .padding(.horizontal)

            List(model.searchResults) { result in
                HStack {
                    if let poster = result.poster, let url = URL(string: poster) {
                        AsyncImage(url: url) { image in
                            image.resizable().aspectRatio(contentMode: .fill)
                        } placeholder: {
                            Color.gray.opacity(0.2)
                        }
                        .frame(width: 46, height: 68)
                        .clipShape(RoundedRectangle(cornerRadius: 4))
                    }
                    VStack(alignment: .leading) {
                        Text(result.title).fontWeight(.semibold)
                        Text([result.year, result.kind].compactMap { $0 }.joined(separator: " · "))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button("Add") { pending = result }
                }
            }
        }
        .sheet(item: $pending) { result in
            CaptureUrlView(result: result) { pending = nil }
        }
    }
}

/// TMDB gives the show and which service carries it, never the URL that plays
/// it — and no streaming service publishes a way to look that up. So it is
/// captured once, here, and the library remembers it.
struct CaptureUrlView: View {
    @EnvironmentObject private var model: RemoteModel
    let result: SearchResult
    let onDone: () -> Void

    @State private var url = ""
    @State private var service = ""

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Watch URL", text: $url)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                    TextField("Service (e.g. crunchyroll)", text: $service)
                        .textInputAutocapitalization(.never)
                } header: {
                    Text(result.title)
                } footer: {
                    Text("Open it once on the PC and copy the address. No streaming service publishes a way to look this up.")
                }
            }
            .navigationTitle("Add to library")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        Task {
                            await model.add(
                                title: result.title,
                                url: url.trimmingCharacters(in: .whitespaces),
                                service: service.trimmingCharacters(in: .whitespaces),
                                poster: result.poster
                            )
                            onDone()
                        }
                    }
                    .disabled(url.trimmingCharacters(in: .whitespaces).isEmpty)
                }
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", action: onDone)
                }
            }
        }
    }
}
