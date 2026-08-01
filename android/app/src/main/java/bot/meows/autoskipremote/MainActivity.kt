package bot.meows.autoskipremote

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Fullscreen
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.SkipNext
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import coil.compose.AsyncImage

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            MaterialTheme(colorScheme = darkColorScheme()) {
                Surface(modifier = Modifier.fillMaxSize()) { App() }
            }
        }
    }
}

@Composable
fun App(model: RemoteViewModel = viewModel()) {
    val state by model.state.collectAsState()
    val snackbar = remember { SnackbarHostState() }

    LaunchedEffect(state.message) {
        state.message?.let {
            snackbar.showSnackbar(it)
            model.dismissMessage()
        }
    }

    Scaffold(snackbarHost = { SnackbarHost(snackbar) }) { padding ->
        Box(Modifier.padding(padding)) {
            if (!state.paired) PairingScreen(state, model) else HomeScreen(state, model)
        }
    }
}

/* -------------------------------------------------------------------- pairing */

@Composable
private fun PairingScreen(state: UiState, model: RemoteViewModel) {
    var server by remember { mutableStateOf(state.server) }
    var token by remember { mutableStateOf("") }

    Column(
        modifier = Modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        Text("Auto Skip Remote", style = MaterialTheme.typography.headlineMedium)
        Spacer(Modifier.height(8.dp))
        Text(
            "Run the server on your PC. It prints an address and a token on startup.",
            style = MaterialTheme.typography.bodyMedium,
        )
        Spacer(Modifier.height(24.dp))

        OutlinedTextField(
            value = server,
            onValueChange = { server = it },
            label = { Text("Server") },
            placeholder = { Text("192.168.1.20:8787") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        Spacer(Modifier.height(12.dp))
        OutlinedTextField(
            value = token,
            onValueChange = { token = it },
            label = { Text("Token") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        Spacer(Modifier.height(20.dp))

        FilledTonalButton(
            onClick = { model.pair(server, token) },
            enabled = !state.loading,
            modifier = Modifier.fillMaxWidth(),
        ) {
            if (state.loading) CircularProgressIndicator(Modifier.size(18.dp))
            else Text("Pair")
        }
    }
}

/* ----------------------------------------------------------------------- home */

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HomeScreen(state: UiState, model: RemoteViewModel) {
    var tab by remember { mutableStateOf(0) }
    val tabs = listOf("Continue", "Library", "Search")

    Column(Modifier.fillMaxSize()) {
        TopAppBar(
            title = { Text(if (state.playback.online) "Connected" else "PC not connected") },
            actions = {
                IconButton(onClick = { model.resync() }) {
                    Icon(Icons.Default.Refresh, contentDescription = "Refresh")
                }
                TextButton(onClick = { model.unpair() }) { Text("Unpair") }
            },
        )

        NowPlaying(state, model)

        TabRow(selectedTabIndex = tab) {
            tabs.forEachIndexed { index, title ->
                Tab(selected = tab == index, onClick = { tab = index }, text = { Text(title) })
            }
        }

        when (tab) {
            0 -> ItemList(state.continueWatching, model, "Nothing in progress — press refresh once an episode is open on the PC")
            1 -> ItemList(state.library, model, "No saved shows yet — add one from Search")
            2 -> SearchTab(state, model)
        }
    }
}

@Composable
private fun NowPlaying(state: UiState, model: RemoteViewModel) {
    val playback = state.playback
    Card(Modifier.fillMaxWidth().padding(12.dp)) {
        Column(Modifier.padding(14.dp)) {
            Text(
                playback.title ?: "Nothing playing",
                style = MaterialTheme.typography.titleMedium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (playback.duration > 0) {
                Text(
                    "${clock(playback.position)} / ${clock(playback.duration)}",
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            Spacer(Modifier.height(10.dp))
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                TextButton(onClick = { model.send(Command.Seek(-30)) }) { Text("-30s") }
                TextButton(onClick = { model.send(Command.Seek(-10)) }) { Text("-10s") }
                IconButton(onClick = { model.send(Command.PlayPause) }) {
                    Icon(Icons.Default.PlayArrow, contentDescription = "Play or pause")
                }
                TextButton(onClick = { model.send(Command.Seek(10)) }) { Text("+10s") }
                TextButton(onClick = { model.send(Command.Seek(30)) }) { Text("+30s") }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                TextButton(onClick = { model.send(Command.Skip) }) { Text("Skip now") }
                IconButton(onClick = { model.send(Command.NextEpisode) }) {
                    Icon(Icons.Default.SkipNext, contentDescription = "Next episode")
                }
                IconButton(onClick = { model.send(Command.Fullscreen(true)) }) {
                    Icon(Icons.Default.Fullscreen, contentDescription = "Fullscreen")
                }
            }
        }
    }
}

private fun clock(seconds: Int): String {
    val minutes = seconds / 60
    return "%d:%02d".format(minutes, seconds % 60)
}

@Composable
private fun ItemList(items: List<LibraryItem>, model: RemoteViewModel, empty: String) {
    if (items.isEmpty()) {
        Box(Modifier.fillMaxSize().padding(32.dp), contentAlignment = Alignment.Center) {
            Text(empty, style = MaterialTheme.typography.bodyMedium)
        }
        return
    }
    LazyColumn(Modifier.fillMaxSize()) {
        items(items, key = { it.url }) { item ->
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (item.poster != null) {
                    AsyncImage(
                        model = item.poster,
                        contentDescription = null,
                        modifier = Modifier.size(width = 64.dp, height = 36.dp)
                            .clip(RoundedCornerShape(4.dp)),
                    )
                    Spacer(Modifier.width(12.dp))
                }
                Column(Modifier.weight(1f)) {
                    Text(
                        item.title,
                        style = MaterialTheme.typography.bodyLarge,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (item.service.isNotEmpty()) {
                        Text(item.service, style = MaterialTheme.typography.bodySmall)
                    }
                }
                FilledTonalButton(onClick = { model.play(item) }) { Text("Play") }
            }
        }
    }
}

/* --------------------------------------------------------------------- search */

@Composable
private fun SearchTab(state: UiState, model: RemoteViewModel) {
    var query by remember { mutableStateOf("") }
    var pending by remember { mutableStateOf<SearchResult?>(null) }

    Column(Modifier.fillMaxSize().padding(12.dp)) {
        OutlinedTextField(
            value = query,
            onValueChange = { query = it },
            label = { Text("Search") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        Spacer(Modifier.height(8.dp))
        FilledTonalButton(onClick = { model.search(query) }, enabled = !state.searching) {
            Text(if (state.searching) "Searching…" else "Search")
        }
        Spacer(Modifier.height(12.dp))

        val target = pending
        if (target != null) {
            // TMDB gives the show and which service carries it, never the URL
            // that plays it. Captured once, here; the library remembers it.
            CaptureUrl(target, model) { pending = null }
            return@Column
        }

        LazyColumn(Modifier.fillMaxSize()) {
            items(state.searchResults, key = { it.kind + it.id }) { result ->
                Row(
                    modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (result.poster != null) {
                        AsyncImage(
                            model = result.poster,
                            contentDescription = null,
                            modifier = Modifier.size(width = 46.dp, height = 68.dp)
                                .clip(RoundedCornerShape(4.dp)),
                        )
                        Spacer(Modifier.width(12.dp))
                    }
                    Column(Modifier.weight(1f)) {
                        Text(result.title, fontWeight = FontWeight.SemiBold)
                        Text(
                            listOfNotNull(result.year, result.kind).joinToString(" · "),
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                    TextButton(onClick = { pending = result }) { Text("Add") }
                }
            }
        }
    }
}

@Composable
private fun CaptureUrl(result: SearchResult, model: RemoteViewModel, onDone: () -> Unit) {
    var url by remember { mutableStateOf("") }
    var service by remember { mutableStateOf("") }

    Column {
        Text(result.title, style = MaterialTheme.typography.titleMedium)
        Spacer(Modifier.height(4.dp))
        Text(
            "Paste the URL that plays it. Open it once on the PC and copy the address — " +
                "no streaming service publishes a way to look this up.",
            style = MaterialTheme.typography.bodySmall,
        )
        Spacer(Modifier.height(12.dp))
        OutlinedTextField(
            value = url,
            onValueChange = { url = it },
            label = { Text("Watch URL") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        Spacer(Modifier.height(8.dp))
        OutlinedTextField(
            value = service,
            onValueChange = { service = it },
            label = { Text("Service") },
            placeholder = { Text("crunchyroll") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        Spacer(Modifier.height(12.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilledTonalButton(onClick = {
                model.addToLibrary(result.title, url.trim(), service.trim(), result.poster)
                onDone()
            }) { Text("Save") }
            TextButton(onClick = onDone) { Text("Cancel") }
        }
    }
}
