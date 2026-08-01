# Protocol

Everything speaks HTTP to the server on the PC. Three parties:

```
  phone (Android / iOS)  ──POST /api/command──▶  server  ──SSE /api/events──▶  extension
                         ◀──GET  /api/state───            ◀──POST /api/state──
```

The phone never talks to the browser directly, and the extension never listens
on a port. Only the server accepts connections.

## Auth

Every route except `/health` needs the pairing token.

```
Authorization: Bearer <token>
```

`/api/events` is the exception: `EventSource` cannot set headers, so that one
route accepts `?token=<token>` instead. The server never logs URLs.

Eight bad tokens in a minute locks that IP out for five minutes. Comparison is
constant-time.

## Routes

| Method | Path | Who | Purpose |
| --- | --- | --- | --- |
| `GET` | `/health` | anyone | Reachability check. No token, reveals nothing |
| `GET` | `/api/events` | extension | SSE command stream |
| `POST` | `/api/command` | phone | Send one command |
| `GET` | `/api/state` | phone | What is playing right now |
| `POST` | `/api/state` | extension | Report playback state + continue-watching |
| `GET` | `/api/library` | phone | Hand-picked shows + harvested continue-watching |
| `POST` | `/api/library` | phone | Add or update a show |
| `DELETE` | `/api/library/:id` | phone | Remove a show |
| `GET` | `/api/search?q=` | phone | TMDB search. Optional, needs a key |
| `GET` | `/api/providers?id=&kind=` | phone | Which services carry it, per region |

`POST /api/command` returns **503** when no browser is attached. Commands are
never queued: a "play episode 3" that arrives twenty minutes later, when the
browser happens to reopen, is worse than a visible failure.

## Commands

`POST /api/command` with `{"type": ..., ...}`. Anything not in this table is
rejected with 400 before it reaches the browser.

| Type | Fields | Effect |
| --- | --- | --- |
| `open` | `url`, `fullscreen` (default true) | Navigate the player window to a title and play it |
| `fullscreen` | `on` (default true) | Window-level fullscreen |
| `play` / `pause` / `playPause` | — | Transport |
| `seek` | `by` — seconds, ±3600 | Relative seek |
| `skip` | — | Click the skip control on screen now, ignoring the configured delay |
| `nextEpisode` | — | Click the up-next control |
| `volume` | `level` — 0..1 | Set volume |
| `mute` | `on` (default true) | Mute |
| `refresh` | — | Re-harvest continue-watching and report back |

### `open` is the sharp one

It is the only command carrying a URL, and the extension navigates to whatever
it is handed. So the server restricts it to **https on a host the extension
actually supports** — the same ten services, matched with anchored patterns so
`crunchyroll.com.evil.example` fails. A stolen token still cannot turn the
remote into a general-purpose "make my logged-in browser visit this" gadget.

That list lives in `server/commands.js` and is deliberately duplicated from the
extension's `sites.js` rather than imported: the server must reject a bad URL
without loading the extension's source, and widening it should be a conscious
act in both places.

### Why window-level fullscreen

`chrome.windows.update({state: 'fullscreen'})`, not the player's own fullscreen
button. A content script calling `requestFullscreen()` has no transient user
activation and is rejected; a synthetic click on the player's control is
`isTrusted: false` and is ignored for the same reason. The window API needs no
gesture, and on a PWA window the result is what you wanted anyway.

## Events

SSE frames from `/api/events`:

| Event | Data | Meaning |
| --- | --- | --- |
| `hello` | `{id}` | Stream established |
| `command` | the validated command | Carry this out |

Plus `: ping` comment frames every 25s, and a `retry: 2000` preamble. Both are
frames without an `event:` line — parsers must skip them, which is what tripped
the first run of the test suite.

## State

`POST /api/state` from the extension:

```json
{
  "service": "crunchyroll",
  "title": "Frieren E1",
  "playing": true,
  "position": 42,
  "duration": 1440,
  "continueWatching": [
    { "title": "Frieren", "subtitle": "S1E5", "url": "https://…", "service": "crunchyroll",
      "poster": "https://…", "progress": 0.4 }
  ]
}
```

`continueWatching` is replaced wholesale, never merged — a show you finished
must vanish. Entries with no `url` are dropped; strings are truncated; the list
is capped at 200.

`GET /api/state` adds `online` (is a browser attached) and `browsers` (how
many).

## Search, and the limit worth knowing

TMDB search returns `{id, kind, title, year, overview, poster}`, and
`/api/providers` says which services carry it in your region.

**Neither gives a deep link.** TMDB says "Crunchyroll has this"; it does not
say which Crunchyroll URL plays it, and the services have no public API that
would. So the flow is: search finds the show and the service, you capture the
URL once, the library remembers it. Guessing URL shapes instead would fail for
exactly the long-tail titles you had to search for.
