# Mira as an Android app

The site in a full-screen WebView that runs at the display's full refresh rate. Two apps from
one shell: **Mira Beta** (`cc.mira.beta`) opens https://beta.mira.cc/ and **Mira**
(`cc.mira.app`) opens https://mira.cc/, so each runs what its site serves and updates with it.
A third build carries the web build inside the package for benchmarks of one exact build. Chrome 158 on Android holds every page to 60 Hz (`ThrottleMainFrameTo60Hz`, on by
default, flag expired); Android System WebView has no such throttle, and this app votes an
explicit 120 Hz after every draw. On a Galaxy Z Fold8 the same frame also costs about 60 per
cent of the GPU time it costs in Chrome. WebGPU, Rapier and the audio worklets run unchanged.
Measurements and the reasoning are in docs/research/fold-frame-rate.md.

What the shell adds that a page cannot have:

- `MiraNative`, a small bridge the page reads through src/core/thermal.ts: the device's thermal
  status (Android's 0 to 6 scale), a headroom forecast, the display's refresh rate and the Game
  Mode in force. A `mira:thermal` event fires on the window when the status changes; the quality
  governor stops climbing at moderate and drops a level at severe (`gfx.thermalGuard`).
- A game declaration (`appCategory="game"`, `game_mode_config.xml`), so Android Game Mode and
  Samsung's Game Booster let the player pick a performance or battery profile.
- When bundled (`build.sh --bundled`, `-PmiraBundled=true`), the build served as the site itself
  (`WebViewAssetLoader` with the site's domain): storage, workers and worklets behave as on the
  web, the room socket is same-origin (`wss://host/ws` is not intercepted and reaches the real
  server), and the server's origin check passes. A live build intercepts nothing. The first attempt used the loader's default package
  origin, and the beta's server answered the socket handshake with 403; a build that must talk
  to a server on another origin can set `VITE_SERVER_URL`, and that server must then allow the
  app's origin.

The launcher icon is not a bitmap: `make-icon.ts` writes an adaptive icon (gradient background,
vector foreground and monochrome layer) from the same paths and colours as the web's `mira3`
icons (`src/ui/brand/wordmarkPath.ts`, `ICON_COLOURS` in `src/ui/brand/LogoMark.ts`). After a
redraw of the mark, `npx tsx tools/android-webview/make-icon.ts` and rebuild.

## Build and install

Needs the Android SDK (`local.properties` names it; `sdk.dir=...`) and, for the bundled build,
the repository's node modules:

    tools/android-webview/build.sh              # Mira Beta and Mira, live
    tools/android-webview/build.sh --bundled    # Mira Beta carrying this checkout's web build
    adb install -r tools/android-webview/app/build/outputs/apk/beta/debug/app-beta-debug.apk
    adb install -r tools/android-webview/app/build/outputs/apk/production/debug/app-production-debug.apk

Launch an app, or a page of your own for a benchmark (a reversed local port works:
`adb reverse tcp:5197 tcp:5197` then `http://localhost:5197/`):

    adb shell am start -n cc.mira.beta/cc.mira.app.MainActivity
    adb shell am start -n cc.mira.beta/cc.mira.app.MainActivity --es url http://localhost:5197/ --ef rate 120
    adb shell am start -n cc.mira.beta/cc.mira.app.MainActivity --ez sustained true    # sustained performance mode

Web debugging is on in this build, so `chrome://inspect` and `tools/device-bench.mjs --target
android-webview` reach the page through `webview_devtools_remote_<pid>`. The app logs the
display's actual rate and the thermal status every five seconds under the tag `Mira`.

## Before a store listing

Concept builds, not releases: debug-signed, web debugging always on, no release signing key, no
Play listing assets. The live apps need no APK update when the game changes; the bundled build
still ships 52 MB of web assets that have not been trimmed. An offline fallback (the bundled
build behind the live site) is a product decision.
