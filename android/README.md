# Android app

Kotlin, Compose, four source files. Pair with the server, browse
continue-watching and your library, search, and drive playback.

Builds clean: `app-debug.apk`, 18 MB, against SDK 35 / AGP 8.7.3 / Kotlin 2.0.21.

## Building

```
cd android
./gradlew assembleDebug          # app/build/outputs/apk/debug/app-debug.apk
./gradlew installDebug           # with a device attached over adb
```

`local.properties` points at the SDK. If yours lives elsewhere, edit `sdk.dir`.

Min SDK 26, target 35.

## Installing without Android Studio

```
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

Or copy the APK to the phone and open it — you will need "install unknown apps"
for whatever opened it.

## Pairing

Run the server on the PC, then type the address and token it printed. The app
checks a real authenticated route rather than `/health`, so a wrong token fails
at pairing time instead of on every later tap.

Both are kept in DataStore. Unpair clears them.

## Design notes

- **Polling, not a push channel.** Two seconds while the app is in the
  foreground, nothing when it is not. A held connection would be dropped by Doze
  within minutes anyway, and a transport bar does not need better than 2s.
- **`HttpURLConnection`, not a client library.** Six kinds of request to one
  server on the LAN. A dependency for that costs megabytes and saves forty lines.
- **Server errors are shown verbatim.** The server writes them for a person —
  "no browser connected", "search needs a TMDB API key" — and replacing them
  with an HTTP status throws away the only useful part.
- **`Command` is a sealed interface**, mirrored from `server/commands.js`, so an
  unknown command cannot be constructed. The server would reject it anyway;
  failing at compile time is better.
- **`ServerAddress.normalize` is ported deliberately**, bugs and all — see the
  comment on it. `pc.local:8787` must not parse as the scheme `pc.local`, and
  `ftp://pc` must not become the origin `http://ftp`.

## Cleartext

`network_security_config.xml` permits cleartext broadly, and says why: the
server address is whatever you type, and Android's `<domain>` entries are
hostnames, not CIDR blocks — listing `192.168.0.0` would match exactly one host
while reading like a restriction. The app only ever talks to the address you
paired with, and the token is required on every request.

## What this app deliberately does not do

Drive the streaming apps on the phone itself. That would be an
`AccessibilityService`, which is a different project with a different risk
profile: sideload-only (Play Store rejects accessibility APIs used for
non-accessibility purposes), enabled by hand in Settings, and it would need the
extension's rail/carousel and link guards rebuilt against Android's node tree
before it could be trusted to click anything.
