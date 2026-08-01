# Auto Skip Remote

Control what plays on the PC from your phone. Pick a series, it opens in the
Crunchyroll / Netflix / Disney+ / Prime Video window, goes fullscreen, and skips
its own intros — the skipping being [Auto Skip](https://github.com/Meowsbot/auto-skip),
which this extends rather than replaces.

Three parts:

| Part | State |
| --- | --- |
| `server/` | Node, no dependencies. **41 tests pass** against a live server |
| Extension | Shipped in [Auto Skip 2.2.0](https://github.com/Meowsbot/auto-skip) as `remote.js` / `remote-worker.js`. Off by default |
| `android/` | Kotlin + Compose. **Builds clean** — 18 MB debug APK |
| `ios/` | SwiftUI, complete. **Never compiled** — written on Windows, needs a Mac |

Nothing has been run end-to-end yet: that needs the server running, the
extension paired in Edge, and a phone on the same network.

Playback happens on the PC. The phone only ever sends commands, so the phone
apps are thin: a list, a search box, and a transport bar.

## Server

```
cd server
node server.js          # listen on the LAN, print the pairing token
node server.js --local  # loopback only
node test/selftest.js   # 41 tests, against a real server on a scratch config
```

First run generates a pairing token and prints it with the LAN address. That is
the pairing detail — the token goes into the extension's settings and into each
phone. Rotate with `node rotate-token.js`; everything must be re-paired after.

State lives in `server/data/config.json`: the token, your hand-picked library,
the last reported playback state, and an optional TMDB key.

### Security

This is a service on your LAN that can drive a logged-in browser. It is built
accordingly, and you should still treat it that way.

- Bearer token on every route but `/health`, compared in constant time.
- Eight bad tokens in a minute locks that IP out for five minutes.
- `open` accepts **https on the ten supported streaming hosts only**, matched
  with anchored patterns. A stolen token cannot point your browser at an
  arbitrary site. This is the single most important control here.
- Binds to the LAN and prints the exact address; never 0.0.0.0 by accident.
- No route reflects arbitrary input back, no route reads the filesystem, and
  the command vocabulary is a fixed table.

Do not port-forward it. If you want it off the LAN, put it behind a VPN.

### Search

Optional, and off unless you supply a key. Set `TMDB_API_KEY` or put `tmdbKey`
in `config.json` — free from themoviedb.org. Without one, everything except
`/api/search` works and search returns a clear error saying what is missing.

The streaming services have no public search API, so TMDB provides titles,
posters and per-region availability. It does **not** provide deep links; see
PROTOCOL.md for why that means you capture a show's URL once, by hand.

## Protocol

See [PROTOCOL.md](PROTOCOL.md) — routes, the command table, the SSE frames, and
the state shape. Both phone apps are written against it, so it is the thing to
read before touching either.

## What is not here, and why

- **TV and Chromecast.** Deliberately out of scope for now. Casting on
  Crunchyroll, Disney+ and Prime is driven by their own sender SDKs and receiver
  ids; a third-party app cannot initiate it. YouTube and possibly Netflix are
  reachable over DIAL, and an Android TV box could be driven properly by
  intents — but that is a different project from this one.
- **iOS parity.** Apple gives a third-party app no way to automate other apps.
  The iOS app can drive the PC exactly as well as the Android one; it can never
  do on the phone what the Android accessibility service could.
