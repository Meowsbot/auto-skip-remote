package bot.meows.autoskipremote

import android.app.Application
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private val Application.dataStore by preferencesDataStore("pairing")
private val SERVER = stringPreferencesKey("server")
private val TOKEN = stringPreferencesKey("token")

data class UiState(
    val paired: Boolean = false,
    val server: String = "",
    val token: String = "",
    val loading: Boolean = false,
    val message: String? = null,
    val playback: PlaybackState = PlaybackState(),
    val library: List<LibraryItem> = emptyList(),
    val continueWatching: List<LibraryItem> = emptyList(),
    val searchResults: List<SearchResult> = emptyList(),
    val searching: Boolean = false,
)

class RemoteViewModel(app: Application) : AndroidViewModel(app) {

    private val _state = MutableStateFlow(UiState())
    val state: StateFlow<UiState> = _state.asStateFlow()

    private var api: Api? = null

    init {
        viewModelScope.launch {
            val prefs = getApplication<Application>().dataStore.data.first()
            val server = prefs[SERVER].orEmpty()
            val token = prefs[TOKEN].orEmpty()
            if (server.isNotEmpty() && token.isNotEmpty()) {
                api = Api(server, token)
                _state.value = _state.value.copy(paired = true, server = server, token = token)
                refresh()
            }
            pollWhilePaired()
        }
    }

    /**
     * Polling, not a push channel. The phone is asleep most of the time and a
     * held connection would be dropped by Doze within minutes anyway; two
     * seconds while the app is in the foreground is what a transport bar
     * actually needs, and nothing at all when it is backgrounded — which
     * [pollWhilePaired] gets for free by living in viewModelScope.
     */
    private fun pollWhilePaired() = viewModelScope.launch {
        while (true) {
            delay(2_000)
            val client = api ?: continue
            val result = withContext(Dispatchers.IO) { client.state() }
            result.onSuccess { playback ->
                _state.value = _state.value.copy(playback = playback)
            }
        }
    }

    fun pair(rawServer: String, token: String) = viewModelScope.launch {
        val server = ServerAddress.normalize(rawServer)
        if (server == null) {
            _state.value = _state.value.copy(message = "That is not a valid address")
            return@launch
        }
        if (token.isBlank()) {
            _state.value = _state.value.copy(message = "Paste the token the server printed")
            return@launch
        }

        _state.value = _state.value.copy(loading = true, message = null)
        val client = Api(server, token)
        // /health needs no token, so check a real route — otherwise a wrong
        // token pairs happily and every later tap fails instead.
        val result = withContext(Dispatchers.IO) { client.state() }
        _state.value = _state.value.copy(loading = false)

        result.onSuccess { playback ->
            api = client
            getApplication<Application>().dataStore.edit { prefs ->
                prefs[SERVER] = server
                prefs[TOKEN] = token
            }
            _state.value = _state.value.copy(
                paired = true, server = server, token = token,
                message = "Paired with $server", playback = playback,
            )
            refresh()
        }.onFailure { error ->
            _state.value = _state.value.copy(message = error.message)
        }
    }

    fun unpair() = viewModelScope.launch {
        api = null
        getApplication<Application>().dataStore.edit { it.clear() }
        _state.value = UiState()
    }

    fun refresh() = viewModelScope.launch {
        val client = api ?: return@launch
        _state.value = _state.value.copy(loading = true)
        val result = withContext(Dispatchers.IO) { client.library() }
        _state.value = _state.value.copy(loading = false)
        result.onSuccess {
            _state.value = _state.value.copy(
                library = it.library,
                continueWatching = it.continueWatching,
            )
        }.onFailure { error ->
            _state.value = _state.value.copy(message = error.message)
        }
    }

    /** Asks the PC to re-read its continue-watching rails, then reloads. */
    fun resync() = viewModelScope.launch {
        send(Command.Refresh)
        delay(1_500)
        refresh()
    }

    fun play(item: LibraryItem) = send(Command.Open(item.url))

    fun send(command: Command) = viewModelScope.launch {
        val client = api ?: return@launch
        val result = withContext(Dispatchers.IO) { client.command(command) }
        result.onFailure { error ->
            _state.value = _state.value.copy(message = error.message)
        }
    }

    fun search(query: String) = viewModelScope.launch {
        val client = api ?: return@launch
        if (query.isBlank()) {
            _state.value = _state.value.copy(searchResults = emptyList())
            return@launch
        }
        _state.value = _state.value.copy(searching = true)
        val result = withContext(Dispatchers.IO) { client.search(query) }
        _state.value = _state.value.copy(searching = false)
        result.onSuccess {
            _state.value = _state.value.copy(searchResults = it)
        }.onFailure { error ->
            _state.value = _state.value.copy(searchResults = emptyList(), message = error.message)
        }
    }

    /**
     * A searched title has no deep link — TMDB knows the show and which service
     * carries it, never the URL that plays it, and no streaming service offers
     * a public API that would. So the URL is captured once, here, and the
     * library remembers it. See PROTOCOL.md.
     */
    fun addToLibrary(title: String, url: String, service: String, poster: String?) =
        viewModelScope.launch {
            val client = api ?: return@launch
            val result = withContext(Dispatchers.IO) {
                client.addToLibrary(
                    LibraryItem(title = title, url = url, service = service, poster = poster)
                )
            }
            result.onSuccess {
                _state.value = _state.value.copy(message = "Added $title")
                refresh()
            }.onFailure { error ->
                _state.value = _state.value.copy(message = error.message)
            }
        }

    fun remove(item: LibraryItem) = viewModelScope.launch {
        val client = api ?: return@launch
        withContext(Dispatchers.IO) { client.removeFromLibrary(item.id) }
        refresh()
    }

    fun dismissMessage() {
        _state.value = _state.value.copy(message = null)
    }
}
