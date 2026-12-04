# Continuity: frame rate on the Galaxy Z Fold8, native shells, and what is next

Written 4 December 2026, morning, to continue the investigation of the night of 3 to 4 December
in a new thread. The full report with every measurement is `docs/research/fold-frame-rate.md`
(read it first; this file is the shortlist of what you need to pick the work up). Working
memory for the agent lives in `~/.claude/projects/-Users-aubreyfalconer-dev-vitrum/memory/`.

## Where the work is

- Repository `~/dev/mira` (trunk checkout, origin `terran-labs/mira`). The night's work is in
  the worktree `~/dev/mira-fold-fps` on branch `perf/fold-frame-rate`, based on `6ae69734`
  (v26.12.307). Everything was uncommitted at dawn; see the end of this file for the release
  state when this thread closed.
- `origin/main` moved 151 commits overnight (other lanes shipped betas v26.12.400 to
  v26.12.408). Rebase or merge before anything else; expect small conflicts in `src/ui/*.css`
  and `src/core/quality.ts`.
- Release tooling (`tools/ship.sh`, `tools/release.sh`, the frozen copies in
  `../Syn3h-stable`, the Cloudflare token `~/.config/syn3h/cloudflare-token`) lives on the
  integration host `m2-vorteo-host` (user `vtn`, checkout `/Users/vtn/dev/Syn3h`), not on this
  Mac. Betas go out from there (`ops/RELEASE.md`). Every release is a beta first; production
  needs the owner's words for that exact version.

## The device and how to talk to it

- Galaxy Z Fold8, SM-F971U1, inner display 120 Hz VRR, Android 16, Chrome 158. Wireless adb
  serial `adb-RFGL90VC27L-b5FSBR._adb-tls-connect._tcp`; always pass `-s`.
- Thermal: status 2 within about a minute of load caps the GPU at 461 MHz and cpu7 at 1498
  MHz. A fan cooler cuts recovery to about 50 s but does not lift the caps. Every number that
  matters was taken at those sustained clocks, never in the first cold minute.
- Controlled rig: `tools/device-bench.mjs` (Playwright over CDP through forwarded ports 9333
  to 9335; fixed world, scripted inputs, no live bots, matched thermal state; `--target
  android-webview`, `--webview-package cc.mira.app`, `--webview-extras`). The feedback that
  shaped it: perf A/Bs need a fixed world and matched thermal state; rigs stay in the repo.
- URL params that enter a planet without a tap: `autoplay=1&vehicle=buggy&daydream=0&planet=&seed=&room=`.
- Field switches (`src/core/fieldSwitches.ts`) ship and stay; a new device gate gets a switch.

## What was learned (numbers at the sustained clocks)

| Build and host | High | Medium |
|---|---|---|
| beta v26.12.307, Chrome | 30 fps | 33 fps |
| branch, Chrome | 37 fps, GPU 18.7 ms | 58 fps (Chrome's 60 Hz cap) |
| branch, Mira Android app | 62 fps, GPU 11.1 ms | 102 fps |

- Chrome 158 on Android holds every page to 60 Hz (`ThrottleMainFrameTo60Hz`, flag expired).
  Android System WebView has no such throttle, and the same frame costs about 60 per cent of
  the GPU time in a WebView that it costs in Chrome. That is the whole case for the shell.
- High frame costs at High: post chain 6.8 ms, volumetric clouds 5.9 ms, pixel ratio 1.25 to
  1.5 adds 12 ms, ambient occlusion 9.1 ms, contact shadows 5.5 ms. Medium gains from
  dropping flare, motion blur, shading and bloom. Phone High at pixel ratio 1 without clouds
  lands near 60 in Chrome and near 120 in the app (report section 5).
- Interface overhead: 1.4 ms a frame at High, nil at Medium, after the night's UI work (the
  `src/ui/*` changes on the branch: live text, notice flags, viewport size caching, cheaper
  CSS). Report section 8.
- Audio: frame rate unchanged by audio; 32 kHz takes the audio thread from 757 to 649 ms/s
  (15 to 20 per cent). The first measurement was void because the client param was not
  persisted across reload; `src/audio/unlock.ts` now stores `mira.audioSampleRate`.
  Proposals 3 to 8 in report section 6 are unbuilt.
- Rapier physics: 1.3 ms a frame, 2.1 to 2.7 with four live bots. The SIMD wasm build measured
  the same (2.1 vs 2.1). A native `.so` behind the JavaScript bridge would pay more in
  marshalling than the step costs. Not worth it; the native effort went to display and
  thermal control instead.
- Samsung Game Optimizing Service applies a less steady clock policy to an app declared as a
  game (GPU 646 to 826 MHz, cpu 1267 to 2438) than Chrome gets (fixed 461/1498); frame rate
  unchanged. Game Mode performance and sustained performance mode do nothing here (sustained
  mode unsupported on this device).
- Thermal headroom read through the bridge sat at 0.96 at status 2.

## What was built (on the branch)

- `tools/android-webview/`: Kotlin shell `cc.mira.app` (`MainActivity.kt`, `build.gradle.kts`,
  manifest with `appCategory="game"` and `game_mode_config.xml`, `build.sh`, README). It
  carries the vite build inside the APK and serves it through `WebViewAssetLoader` with
  `setDomain(BuildConfig.HOST)` (default `beta.mira.cc`, `-PmiraHost=mira.cc` for production)
  so the page has the site's origin: storage and workers behave, the room socket is
  same-origin (sockets are not intercepted, so `wss://host/ws` reaches the real server) and
  the server's origin check passes. The first attempt used the loader's package origin and the
  beta's server answered the handshake 403. `VITE_SERVER_URL` is honored on HTTPS only when
  it is `wss:` (`src/net/Connection.ts`, test in `tests/net/server-url.test.ts`).
- The shell votes `setRequestedFrameRate(120)` after every draw (WebView re-votes the High
  category on each draw on Android 15+), picks the fastest display mode at the current
  resolution, hides system bars, keeps the screen on, and exposes `MiraNative`
  (`thermalStatus`, `thermalHeadroom(seconds)`, `displayRefreshRate`, `gameMode`, `version`)
  plus a `mira:thermal` window event. Web debugging is on (concept build). Intent extras
  `url`, `rate`, `sustained` for benchmarks. Wasm MIME fixed in `shouldInterceptRequest`.
- Launcher icon: the app must use the current brand set, `BRAND_SET = 'mira3'` in
  `src/ui/brand/LogoMark.ts` (`public/brand/mira3-icon-512.png`, maskable variant for the
  adaptive foreground). The first APK wrongly used the old Syn3h `icon-512.png`; the owner
  asked for the correct latest logo on 4 December.
- Thermal-aware governor: `src/core/thermal.ts` (reads the bridge, inert in browsers),
  `src/core/quality.ts` (`noteThermal`, `thermalHoldAt: 2`, `thermalDropAt: 3`, param
  `gfx.thermalGuard` default on; no climbs at status 2, one level down per step at 3 and
  above, pinned levels and level 0 untouched), label in `src/core/diagnosticSystem.ts`, tests
  in `tests/core/thermal-governor.test.ts`. Thresholds are this phone's.
- Report `docs/research/fold-frame-rate.md` (about 8000 words, sections 1 to 10).

## Product direction from the owner (4 December, in his words where quoted)

- "A Play Store wrapper is an absolutely acceptable, potentially viable product direction. I'm
  also open to an iOS store wrapper as well."
- Wanted "a native build running on this device with every optimization ... including Rapier
  compiled in native code, etc." (Rapier native was measured and declined with numbers; the
  rest was delivered.) "Excellent, excellent idea on the thermal-aware governor. Do that as
  well." Authorized to keep exploring native wrappers for higher visual and frame-rate quality.
- iPhone answer: no frame-rate route. WKWebView has no public way past the 60 Hz rAF
  (`PreferPageRenderingUpdatesNear60FPSEnabled`, WebKit bug 294338); the private API would fail
  App Review; EU alternative engines are browsers only. WebGPU is on by default in WKWebView
  from iOS 26. An iOS shell is a distribution and offline story only. Report section 7.6.
- 4 December morning: "Ship all your latest optimizations on our beta channel. Update the new
  android app to use our correct latest logo."

## Open work, in the owner's order where he gave one

1. **The lobby is slow on the Fold and needs to be fully optimized** (owner, 4 December
   morning). Nothing was measured on the lobby overnight; the rig only entered planets. Start
   by profiling the lobby on the device at sustained clocks (starfield and nebula
   `src/ui/Starfield.ts`, the wordmark, glass CSS, the twins and overflow rooms). The owner
   added: the lobby must use the quality levels and the auto level recommender as well, in
   addition to every other optimization. Today the governor and `gfx` levels act on the planet
   render; the lobby draws at one quality regardless. Wire the lobby's effects to the same
   levels and let the governor (including the thermal guard) run there.
2. Land `perf/fold-frame-rate` on main and ship it as a beta (in progress when this thread
   closed; see the end of the file).
3. Phone-class High preset: pixel ratio 1 and no volumetric clouds on phones, then the
   governor from there (report section 5). Device class before the governor.
4. The store-ready app: release signing, web debugging off, trim the 52 MB of bundled assets
   (fonts, brand bitmaps, welcome pages could be fetched), Play listing assets, the thin shell
   that fetches a pinned build with the bundled one as the offline fallback. A product decision
   on update cadence (APK per release vs pointing at a URL).
5. GPU work toward a steady 120 in the app: the post chain and clouds are the two big levers.
6. Audio proposals 3 to 8 (report section 6).
7. **Scale test with 19 other bots** (owner, 4 December morning): "we want to support more
   players in future and we should check if physics or anything else becomes a bottleneck in
   this scenario." Every overnight number was taken with no live bots, or four. Run the rig
   with 19 bots on the Fold at sustained clocks and break the frame down again: Rapier step
   (1.3 ms alone, 2.1 to 2.7 with four), network and interpolation of 19 remote vehicles,
   nameplates and name tags, minimap markers, audio voices per vehicle, draw calls and
   shadows for 20 vehicles. Note the room cap is 12 vehicles today (`ops/STATE.md`); the
   test needs a local room server with the cap lifted or a bot-only room.
8. Worker spike for physics or audio on a second thread (unmeasured; the 19-bot test decides
   whether physics needs it).
8. iOS shell as distribution only, if the owner wants it.

## Pitfalls that cost time

- Pattern-matched `pkill` has silently failed on this machine; write pidfiles and kill by PID,
  then verify. Two preview chains survived one pidfile kill because they were children of a
  wrapper; kill the group.
- `singleTask` launch mode on the shell breaks the `url` intent extra. Removed.
- The beta room server returns 403 to a WebSocket handshake from a foreign origin; a bundled
  build must either stand in for the site's domain or the server must allow its origin.
- Do not trust the first cold minute of any device measurement.
- WebKit halves of the browser suite are not installed here (the Playwright download needs the
  owner's yes). Chrome halves pass.
- The machine is shared with factory lanes: heavy jobs through the trunk's `tools/heavy.sh`,
  never stop processes by name, respect the release gap and the load gate.

## Standing rules for the agent on this project

Nova persona; candid; no em or en dashes anywhere; never name an AI vendor or agent product in
branch names, commits, PR or issue text, and no `Co-Authored-By` agent trailers; every body
posted to GitHub or another service starts with the line `(AI Generated).` then a blank line;
never publish or change an external service without the owner's authorization; disclose heavy
or background work with its cost and how to stop it; never generate artificial load; releases
to beta first and production, crowd tests, README images, the studio site and history rewrites
need explicit approval each time; field switches stay; no slide animations; parameters go in
the registry (`shared/params.ts`). Commit only when asked.

## Release state at the close of this thread

(Filled in when the beta goes out or the attempt stops.)
