package bot.meows.autoskipremote

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.BufferedReader
import java.net.HttpURLConnection
import java.net.URL
import kotlin.time.Duration.Companion.seconds

/**
 * The whole network layer. See PROTOCOL.md for the contract.
 *
 * HttpURLConnection rather than a client library: this app makes six kinds of
 * request to one server on the LAN, and the alternative is 3 MB of dependency
 * for a convenience that saves about forty lines.
 *
 * Every call returns [Result]. A remote on a home network fails constantly and
 * boringly — the PC is asleep, the phone moved to mobile data, the token was
 * rotated — and the UI has to say which of those it was, so failure carries a
 * message rather than a stack trace.
 */

@Serializable
data class LibraryItem(
    val id: String = "",
    val title: String,
    val subtitle: String = "",
    val url: String,
    val service: String = "",
    val poster: String? = null,
    val progress: Double = 0.0,
)

@Serializable
data class LibraryResponse(
    val library: List<LibraryItem> = emptyList(),
    @SerialName("continueWatching") val continueWatching: List<LibraryItem> = emptyList(),
)

@Serializable
data class PlaybackState(
    val online: Boolean = false,
    val service: String? = null,
    val title: String? = null,
    val playing: Boolean = false,
    val position: Int = 0,
    val duration: Int = 0,
    val browsers: Int = 0,
)

@Serializable
data class SearchResult(
    val id: String,
    val kind: String,
    val title: String,
    val year: String? = null,
    val overview: String = "",
    val poster: String? = null,
)

@Serializable
data class SearchResponse(val results: List<SearchResult> = emptyList())

@Serializable
data class ProvidersResponse(
    val region: String = "",
    val providers: List<String> = emptyList(),
    val link: String? = null,
)

class ApiException(message: String) : Exception(message)

class Api(private val server: String, private val token: String) {

    private val json = Json { ignoreUnknownKeys = true }

    private fun open(path: String, method: String): HttpURLConnection {
        val connection = URL("$server$path").openConnection() as HttpURLConnection
        connection.requestMethod = method
        connection.setRequestProperty("Authorization", "Bearer $token")
        connection.setRequestProperty("Accept", "application/json")
        connection.connectTimeout = CONNECT_TIMEOUT_MS
        connection.readTimeout = READ_TIMEOUT_MS
        return connection
    }

    /**
     * The server reports its failures as JSON `{"error": "..."}`, and those
     * messages are written to be shown to a person — "no browser connected",
     * "search needs a TMDB API key". Surfacing the HTTP status instead would
     * throw away the only useful part.
     */
    private fun HttpURLConnection.readOrThrow(): String {
        val code = responseCode
        val body = (if (code in 200..299) inputStream else errorStream)
            ?.bufferedReader()?.use(BufferedReader::readText).orEmpty()
        if (code in 200..299) return body
        val message = runCatching {
            (json.parseToJsonElement(body) as JsonObject)["error"]
                ?.let { (it as JsonPrimitive).content }
        }.getOrNull()
        throw ApiException(
            when {
                message != null -> message
                code == 401 -> "Wrong token — re-pair with the token the server printed"
                code == 429 -> "Too many bad tokens; locked out for a few minutes"
                else -> "Server error $code"
            }
        )
    }

    private inline fun <T> call(block: () -> T): Result<T> = runCatching(block).recoverCatching {
        throw when (it) {
            is ApiException -> it
            is java.net.SocketTimeoutException -> ApiException("The PC did not answer — is it awake?")
            is java.net.ConnectException -> ApiException("Cannot reach $server — is the server running?")
            is java.net.UnknownHostException -> ApiException("Cannot find $server on this network")
            else -> ApiException(it.message ?: it.javaClass.simpleName)
        }
    }

    fun health(): Result<Boolean> = call {
        val connection = open("/health", "GET")
        try {
            connection.readOrThrow()
            true
        } finally {
            connection.disconnect()
        }
    }

    fun library(): Result<LibraryResponse> = call {
        val connection = open("/api/library", "GET")
        try {
            json.decodeFromString<LibraryResponse>(connection.readOrThrow())
        } finally {
            connection.disconnect()
        }
    }

    fun state(): Result<PlaybackState> = call {
        val connection = open("/api/state", "GET")
        try {
            json.decodeFromString<PlaybackState>(connection.readOrThrow())
        } finally {
            connection.disconnect()
        }
    }

    fun search(query: String): Result<List<SearchResult>> = call {
        val encoded = java.net.URLEncoder.encode(query, "UTF-8")
        val connection = open("/api/search?q=$encoded", "GET")
        try {
            json.decodeFromString<SearchResponse>(connection.readOrThrow()).results
        } finally {
            connection.disconnect()
        }
    }

    fun providers(id: String, kind: String): Result<ProvidersResponse> = call {
        val connection = open("/api/providers?id=$id&kind=$kind", "GET")
        try {
            json.decodeFromString<ProvidersResponse>(connection.readOrThrow())
        } finally {
            connection.disconnect()
        }
    }

    fun addToLibrary(item: LibraryItem): Result<Unit> = call {
        post("/api/library", json.encodeToString(LibraryItem.serializer(), item))
    }

    fun removeFromLibrary(id: String): Result<Unit> = call {
        val connection = open("/api/library/${java.net.URLEncoder.encode(id, "UTF-8")}", "DELETE")
        try {
            connection.readOrThrow()
            Unit
        } finally {
            connection.disconnect()
        }
    }

    /** Fire a command. See [Command] for the vocabulary the server accepts. */
    fun command(command: Command): Result<Unit> = call {
        post("/api/command", command.toJson().toString())
    }

    private fun post(path: String, body: String) {
        val connection = open(path, "POST")
        try {
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            connection.outputStream.use { it.write(body.toByteArray()) }
            connection.readOrThrow()
        } finally {
            connection.disconnect()
        }
    }

    companion object {
        val CONNECT_TIMEOUT_MS = 5.seconds.inWholeMilliseconds.toInt()
        val READ_TIMEOUT_MS = 15.seconds.inWholeMilliseconds.toInt()
    }
}

/**
 * The command vocabulary, mirrored from server/commands.js. A sealed type
 * rather than free-form JSON so an unknown command cannot be built at all —
 * the server would reject it anyway, but failing at compile time beats failing
 * over the network.
 */
sealed interface Command {
    fun toJson(): JsonObject

    data class Open(val url: String, val fullscreen: Boolean = true) : Command {
        override fun toJson() = buildJsonObject {
            put("type", "open"); put("url", url); put("fullscreen", fullscreen)
        }
    }

    data class Fullscreen(val on: Boolean = true) : Command {
        override fun toJson() = buildJsonObject { put("type", "fullscreen"); put("on", on) }
    }

    data object Play : Command {
        override fun toJson() = buildJsonObject { put("type", "play") }
    }

    data object Pause : Command {
        override fun toJson() = buildJsonObject { put("type", "pause") }
    }

    data object PlayPause : Command {
        override fun toJson() = buildJsonObject { put("type", "playPause") }
    }

    data class Seek(val by: Int) : Command {
        override fun toJson() = buildJsonObject { put("type", "seek"); put("by", by) }
    }

    data object Skip : Command {
        override fun toJson() = buildJsonObject { put("type", "skip") }
    }

    data object NextEpisode : Command {
        override fun toJson() = buildJsonObject { put("type", "nextEpisode") }
    }

    data class Volume(val level: Double) : Command {
        override fun toJson() = buildJsonObject { put("type", "volume"); put("level", level) }
    }

    data class Mute(val on: Boolean = true) : Command {
        override fun toJson() = buildJsonObject { put("type", "mute"); put("on", on) }
    }

    data object Refresh : Command {
        override fun toJson() = buildJsonObject { put("type", "refresh") }
    }
}

/**
 * Normalising what someone types into the server box. Ported deliberately from
 * the extension's `normalizeServer`, including the two bugs it was fixed for:
 * "starts with http" turns `ftp://pc` into the origin `http://ftp`, and
 * "contains a colon" reads `pc.local:8787` as the scheme `pc.local`, because
 * dots and dashes are legal scheme characters. A scheme is a scheme only when
 * followed by `//`; a colon before digits is a port.
 */
object ServerAddress {
    private val SCHEME_WITH_AUTHORITY = Regex("^[a-z][a-z0-9+.-]*://", RegexOption.IGNORE_CASE)
    private val SCHEME_WITHOUT_PORT = Regex("^[a-z][a-z0-9+.-]*:(?!\\d)", RegexOption.IGNORE_CASE)

    fun normalize(raw: String): String? {
        val text = raw.trim()
        if (text.isEmpty()) return null
        val candidate = when {
            SCHEME_WITH_AUTHORITY.containsMatchIn(text) -> text
            SCHEME_WITHOUT_PORT.containsMatchIn(text) -> return null
            else -> "http://$text"
        }
        val url = runCatching { URL(candidate) }.getOrNull() ?: return null
        if (url.protocol != "http" && url.protocol != "https") return null
        if (url.host.isNullOrBlank()) return null
        val port = if (url.port == -1) "" else ":${url.port}"
        return "${url.protocol}://${url.host}$port"
    }
}
