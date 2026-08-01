# iOS app

SwiftUI, four source files, no dependencies. Feature parity with the Android
app: pair, browse continue-watching and your library, search, and a transport
bar.

**Written but never built.** It was authored on Windows, where Xcode does not
exist, so nothing here has been through a compiler. Expect to fix a line or two
on the first build; the logic and the API contract are the parts worth trusting,
because they mirror the Android app and the server test suite.

## Building it

There is no `.xcodeproj` in the repo. Generating one by hand off-Mac produces a
file that Xcode may or may not accept, and a broken project is worse than none —
so make a fresh one, which takes a minute:

1. Xcode → **File → New → Project → iOS → App**.
   - Product Name: `AutoSkipRemote`
   - Interface: **SwiftUI**, Language: **Swift**
   - Save it over `ios/AutoSkipRemote` (or anywhere, and copy the sources in).
2. Delete the `ContentView.swift` and `AutoSkipRemoteApp.swift` Xcode generated.
3. Drag these four files into the project, ticking **Copy items if needed**:
   - `AutoSkipRemoteApp.swift`
   - `ContentView.swift`
   - `RemoteModel.swift`
   - `Api.swift`
4. Add the Info.plist keys below.
5. Set your team under **Signing & Capabilities**, pick your iPhone, and run.

Minimum target: **iOS 17** — `ContentUnavailableView` and the two-parameter
`onChange(of:)` both need it. Lower it and those two call sites need rewriting.

## Info.plist

Two keys, both required, both about talking to a plain-HTTP server on your own
network:

```xml
<key>NSAppTransportSecurity</key>
<dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
</dict>

<key>NSLocalNetworkUsageDescription</key>
<string>Auto Skip Remote connects to the server on your PC to control playback.</string>
```

`NSAllowsLocalNetworking` permits cleartext to local addresses without opening
up the internet — narrower than the Android side can manage, because iOS
understands "local network" as a category and Android's config format does not.

`NSLocalNetworkUsageDescription` drives the permission prompt iOS shows the
first time the app touches the LAN. Without it the app is denied silently, which
looks exactly like the server being down.

## Free provisioning

With a free Apple ID the build is signed for **7 days** and then stops
launching; rebuild from Xcode to renew. A paid developer account ($99/yr) makes
it a year. Nothing in the app depends on which you use.

## What it cannot do

Drive other apps on the phone. iOS gives a third-party app no way to see or
touch another app's UI, so there is no iOS equivalent of the Android
accessibility service — no skipping intros in the Crunchyroll app on your
iPhone. This app controls the PC, which it does exactly as well as the Android
one.
