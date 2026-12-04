# Mira as an Android app

The web build, carried inside an APK, in a full-screen WebView that runs at the display's full
refresh rate. Chrome 158 on Android holds every page to 60 Hz (`ThrottleMainFrameTo60Hz`, on by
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
- The bundled build served as the site itself (`WebViewAssetLoader` with the site's domain,
  `-PmiraHost`, default beta.mira.cc): storage, workers and worklets behave as on the web, the
  room socket is same-origin (`wss://host/ws` is not intercepted and reaches the real server),
  and the server's origin check passes. The first attempt used the loader's default package
  origin, and the beta's server answered the socket handshake with 403; a build that must talk
  to a server on another origin can set `VITE_SERVER_URL`, and that server must then allow the
  app's origin.

The launcher icon is not a bitmap: `make-icon.ts` writes an adaptive icon (gradient background,
vector foreground and monochrome layer) from the same paths and colours as the web's `mira3`
icons (`src/ui/brand/wordmarkPath.ts`, `ICON_COLOURS` in `src/ui/brand/LogoMark.ts`). After a
redraw of the mark, `npx tsx tools/android-webview/make-icon.ts` and rebuild.

## Build and install

Needs the Android SDK (`local.properties` names it; `sdk.dir=...`) and the repository's node
modules. `build.sh` builds the web app into `app/src/main/assets` (ignored by git) and the APK
around it:

    tools/android-webview/build.sh                      # stands in for beta.mira.cc
    tools/android-webview/build.sh mira.cc              # production
    adb install -r tools/android-webview/app/build/outputs/apk/debug/app-debug.apk

Launch the bundled build, or a page of your own for a benchmark (a reversed local port works:
`adb reverse tcp:5197 tcp:5197` then `http://localhost:5197/`):

    adb shell am start -n cc.mira.app/.MainActivity
    adb shell am start -n cc.mira.app/.MainActivity --es url http://localhost:5197/ --ef rate 120
    adb shell am start -n cc.mira.app/.MainActivity --ez sustained true    # sustained performance mode

Web debugging is on in this build, so `chrome://inspect` and `tools/device-bench.mjs --target
android-webview` reach the page through `webview_devtools_remote_<pid>`. The app logs the
display's actual rate and the thermal status every five seconds under the tag `Mira`.

## Before a store listing

A concept build, not a release: debug-signed, web debugging always on, no release signing key,
no Play listing assets, and the 52 MB of web assets have not been trimmed (fonts, brand images
and the welcome pages could be fetched instead of shipped). Updating the game means shipping a
new APK, or pointing the shell at a URL; the right split (a thin shell that fetches a pinned
build, with the bundled one as the offline fallback) is a product decision.
