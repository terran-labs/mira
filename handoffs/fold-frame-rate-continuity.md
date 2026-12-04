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
  android-webview`, `--webview-package cc.mira.beta`, `--webview-extras`). The feedback that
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

- `tools/android-webview/`: Kotlin shell (`MainActivity.kt`, `build.gradle.kts`, manifest
  with `appCategory="game"` and `game_mode_config.xml`, `build.sh`, README) built as two apps
  since 4 December 2026 (branch `android/beta-and-production-apps`): **Mira Beta**
  (`cc.mira.beta`) opens `https://beta.mira.cc/` live and **Mira** (`cc.mira.app`) opens
  `https://mira.cc/` live, so each runs what its site serves and needs no APK update when the
  game changes. `build.sh` builds both; `build.sh --bundled` (`-PmiraBundled=true`) builds a
  Mira Beta that carries this checkout's vite build inside the APK for benchmarks of one exact
  build, served through `WebViewAssetLoader` with `setDomain(BuildConfig.HOST)` so the page
  has the site's origin: storage and workers behave, the room socket is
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
- Launcher icon: generated, not shipped. `tools/android-webview/make-icon.ts` writes an
  adaptive vector icon (foreground, gradient background, monochrome) from the brand's own paths
  (`ICON_RINGS`, `ICON_WORLDS`, `ICON_STAR` and `ICON_COLOURS` in `src/ui/brand/wordmarkPath.ts`,
  brand set `mira3` in `src/ui/brand/LogoMark.ts`). The first APK wrongly used the old Syn3h
  `icon-512.png`; the owner asked for the correct latest logo on 4 December. Change the mark,
  rerun the script, rebuild.
- Thermal-aware governor: `src/core/thermal.ts` (reads the bridge, inert in browsers),
  `src/core/quality.ts` (`noteThermal`, `thermalHoldAt: 2`, `thermalDropAt: 3`, param
  `gfx.thermalGuard` default on; no climbs at status 2, one level down per step at 3 and
  above, pinned levels and level 0 untouched), label in `src/core/diagnosticSystem.ts`, tests
  in `tests/core/thermal-governor.test.ts`. Thresholds are this phone's.
- Frame-rate cap (4 December, owner's ask): `gfx.frameCap` in `src/core/quality.ts` (30, 60,
  90, 0 for the display's maximum; `FRAME_CAP_CHOICES`), default 60 on phones and tablets and
  0 on desktops (`defaultFrameCap`, device class from `src/core/device.ts`), persisted at
  `mira.graphics.frameCap`. The loop paces to it (`frameCapMs`, `src/core/Game.ts`) and the
  governor targets it (`paceMs`, `targetMs`): a capped frame is on target, not slow, and
  headroom is judged against the cap. A select in the Performance panel's level tools and a
  segmented control in Settings, Graphics (`choicesOf` in `src/ui/inspector/Inspector.ts`).
  `gfx.cap60` is hidden and feeds the same path; `?frameCap=30` still works. Tests
  `tests/core/frame-cap.test.ts`.
- Resolution as the governor's own axis (4 December, owner's ask): `RESOLUTION_LADDER` (2,
  1.5, 1.25, 1, 0.85, 0.7, 0.6) is one ladder for every level, from the top in force (display,
  player's render resolution, or the automatic ceiling `gfx.maxPixelRatio`, 1.5 on phones and
  2 on desktops) down to 0.6. The level's ratio is only where it starts (`startRatio`,
  `startRung()`); rungs above are boosts earned with headroom (`boosted`), below are the post
  rung then lower ratios (`easing`). Level drops and climbs keep the ratio found; levels climb
  only once the axis is at its top. Tests `tests/core/resolution-axis.test.ts`; the older
  cascade tests hold the ceiling at the level's ratio through `gov()` in
  `tests/core/quality-cascade.test.ts`. `tests/core/quality.md` has the dated section.
- Thermal in the performance monitor (4 December, owner's ask): a "Thermal (host)" row in the
  Performance panel and a "Thermal (host):" line in the Diagnostics report, from
  `thermalText()` in `src/core/thermal.ts` (status by Android's name and number, forecast
  headroom where given; "Not reported by this browser" elsewhere). Not charted over time yet;
  see the opportunities list.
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

## The owner's questions of 4 December morning, and the positions taken

- **"Mobile by default should probably cap at 60 fps for thermal reasons. Do you agree?"** Yes,
  as the default. At equal per-frame cost 120 frames a second draws about twice the GPU energy,
  and this phone reaches its clamp within a minute even at 60 in Chrome; a 60 cap is the right
  default for heat and battery, with 120 an opt-in or something the governor grants while the
  thermal status is 0 or 1 and takes back at 2. The shell still earns its place at a 60 cap: the
  same frame costs 60 per cent of Chrome's GPU time, so at 60 it runs cooler and holds High (62
  in the shell against 37 in Chrome). Build it as a registry param (phone default 60, desktop
  uncapped; the `?frameCap=` switch already exists) and a governor lever.
- **"Our shell is still valuable, especially if it helps with realtime multiplayer audio."** The
  shell helps voice through control the page cannot have: microphone permission handled by the
  host (`WebChromeClient.onPermissionRequest`), the audio session in communication mode with
  the platform's echo cancellation and Bluetooth routing, audio focus, and a foreground service
  that keeps a call alive when the app is backgrounded. It does not lower WebRTC's own latency:
  the WebView runs the same Chromium audio stack as Chrome. Unmeasured; a spike item.
- **"Bloom looks expensive. Should we allow the pixel density to go even lower?"** Bloom is not
  the expensive one on this phone: 1.2 ms at Medium and 0.6 ms at High (report section 4).
  Resolution is: the 1.25 to 1.5 pixel-ratio step costs 12 ms and 1.25 itself 2.5 ms over 1.
  Every level from Minimal to Medium already renders at pixel ratio 1 (one render pixel per CSS
  pixel, well under the panel's native density), and the governor's resolution rungs go lower
  within a level (`RESOLUTION_STEPS` in `src/core/quality.ts`). Lower still is possible and
  cheap to try, but below about 0.75 the image goes soft on a 7.6 inch panel; the better buy is
  phone High at ratio 1 without clouds, and temporal upscaling (TAAU) to recover sharpness.
  Built the same day: the axis now reaches 0.6 at every level.
- **"We should probably allow the auto framerate system to set the pixel ratio by itself, and
  not link this to quality level, correct?"** Correct, and built (resolution axis above). The
  level still names a starting ratio so a cold start draws something sensible, but from there
  the governor owns the scale in both directions. What the level keeps: shading, particles,
  shadows, the post effects and their tiers, draw distance, bots. One caution for whoever
  tunes it: with the axis free, "High" on a phone can mean ratio 0.6 after a hot minute; the
  panel says so (`boosted`/`easing`), and the player's render resolution setting still pins it.
- **"Would it make sense to have a framerate cap dropdown in the game, defaulting to 60 but
  adjustable between 30/60/90/max?"** Yes, built (`gfx.frameCap`). Two notes. The default is
  60 on phones and tablets only; a desktop defaults to Max because its display and cooling can
  carry it and a 60 cap there would read as a regression on 144 Hz monitors. And 90 is honest
  only on displays that run at 90 or above; on a 60 Hz panel the loop will wait for vsync and
  the choice behaves as 60, which the display row in the Performance panel shows.

### Second batch, 4 December midday, answered here for the record

- **"The WebView's page is composited by the app's own HWUI path; in Chrome the page shares the
  GPU with Chrome's GPU process." Any other WebView wrapper to consider?** On Android every
  wrapper (Capacitor, Cordova, Tauri mobile, TWA, Flutter's webview plugin, React Native
  WebView) ends in the same Android System WebView, so none renders differently from the
  Kotlin shell; they only add a toolchain. The one engine that is not System WebView is
  GeckoView (Mozilla's, used by Firefox for Android). It is embeddable, uncapped like a WebView,
  but its WebGPU on Android is not shipped by default as of this writing (verify before
  spending a day). Nothing else is worth the time; the shell as built is the floor and the
  ceiling for a web build on Android.
- **What is "Sustained performance mode"?** `Window.setSustainedPerformanceMode(true)`, an
  Android 7 API: the device promises a lower but steady clock it can hold indefinitely instead
  of a boost it will throttle away. Only devices that declare
  `PowerManager.isSustainedPerformanceModeSupported()` honor it; the Fold8 does not, and the
  measurement confirmed it does nothing there. On devices that do, it trades peak for
  steadiness, which is what a game wants. Keep the intent extra; it costs nothing.
- **Babylon, Bevy, raw wgpu.** Babylon.js is a JavaScript engine running on the same WebGPU in
  the same WebView; it changes nothing about Chrome's 60 Hz, the WebView's compositor, or the
  thermal clamp, and would be a renderer rewrite for no frame gain. Bevy is a Rust engine on
  wgpu (Vulkan on Android, Metal on iOS): a native app, true 120 Hz and ProMotion, the GPU
  shared with no browser process, and an ECS that would want the game's systems restructured
  around it. Raw wgpu is the same renderer-level control without Bevy's ECS: Rust (or C++
  through Dawn), Vulkan/Metal underneath, Rapier's Rust crate reusable without wasm. Both are a
  full renderer, post chain and platform-audio rewrite; neither reuses the TypeScript
  renderer. See the rewrite estimates below.
- **Maximum performance on an iPhone by each path.** Safari or a WKWebView shell: 60 Hz
  requestAnimationFrame, no public way to 120 (`PreferPageRenderingUpdatesNear60FPSEnabled` is
  private; App Review would reject it), WebGPU on by default from iOS 26, and WebKit's Metal
  backend is efficient, so a steady 60 at High is a fair ceiling. Native Metal (wgpu, Bevy, or
  hand-written): 120 Hz ProMotion with `CADisplayLink.preferredFrameRateRange`, full GPU
  access, MetalFX temporal upscaling for free sharpness; the ceiling is thermal, as on the
  Fold. A JavaScriptCore plus Metal hybrid (game logic in JS, rendering native) is the middle:
  120 Hz drawing with the TypeScript simulation kept, at the cost of a bridge that serializes
  the scene each frame.
- **MacBook through the Mac App Store.** WKWebView and Tauri on macOS inherit WebKit's 60 Hz
  preference. An Electron or CEF app embeds Chromium, is allowed in the Mac App Store (sandboxed
  Electron apps ship there today), runs at the display's rate (120 Hz on ProMotion MacBooks) and
  gets Chromium's WebGPU: the same code, a store listing, and the full rate. Steam and a direct
  notarized download are the other desktop vectors; Windows gets WebView2 (Chromium) in an MSIX
  for the Microsoft Store. The web build already runs there; a desktop shell is packaging.
- **Partial or full rewrites and packaging vectors that could make sense.** In order of return
  for effort: (1) packaging only, no rewrite: the Android shell to the Play Store, an Electron
  or CEF shell to the Mac App Store, Steam and Windows; a WKWebView shell to the App Store as
  distribution at 60. (2) Subsystem rewrites inside the web build: the post chain as one
  pass with fewer bloom mips and TAAU; clouds cheaper or off on phones; audio voices into an
  AudioWorklet or wasm DSP; physics on a worker. All measurable with the rig, none touching the
  platform. (3) Renderer swap behind the TypeScript simulation: a native Metal/Vulkan renderer
  fed by the game's scene state, the hybrid above; 120 Hz on iPhone, but a second renderer to
  keep in step. (4) Full native (Bevy or wgpu): the most performance and the most code.
- **How much to rewrite for native ProMotion on iPhone instead of a WebView?** The renderer
  (`src/fx`, the post chain, the shaders in WGSL would move to MSL or stay WGSL through wgpu),
  the frame loop and display pacing, the audio engine against AVAudioEngine or AudioUnit, the
  interface (HTML and CSS have no native equivalent; SwiftUI or an in-engine UI), storage, the
  room socket (small), and the platform glue. What survives: Rapier (the Rust crate), the game
  rules and simulation if moved to Rust or kept in JavaScriptCore through the hybrid, the
  server, the assets and the shaders' logic. Rough size: the hybrid is the renderer and UI
  (half the client); full native is the whole client. Neither is a week.
- **"These has rules" and whether we need them at all.** Read as the game declaration and
  Samsung's game rules (`appCategory="game"`, `game_mode_config.xml`, the Game Mode
  intervention). Measured: declaring the app a game gave it a less steady clock policy under
  Samsung's Game Optimizing Service and no frame gain; Game Mode performance did nothing. The
  declaration buys Play Store category placement and the Game Dashboard overlay, not
  performance. Position: keep the manifest category for the store and drop the
  `game_mode_config.xml` interventions, or A/B it with the rig before the store build. Not
  changed in this merge; the owner's call. If "has rules" meant something else, ask.
- **Temperature as a trackable metric in the performance monitor for this merge.** Done as a
  row (Thermal (host): status and headroom) in the panel and the report. Charting it beside
  frame time over the panel's two-minute window is the next step: `PerformanceHistory` samples
  would carry `thermal` and `headroom`, and the panel's polyline gets a second series. Half a
  day; listed under opportunities.

## Further optimization opportunities, called out

Everything below is unbuilt unless a line says otherwise. Each has a measurement to take first.

**GPU (the frame on phones is GPU-bound; report sections 4 and 5).**
- Phone-class High: pixel ratio 1 and no volumetric clouds on phones; near 60 in Chrome and
  near 120 in the shell by the night's numbers. The resolution axis now does the ratio part by
  itself; the clouds want a level rule or a device-class rule.
- Temporal upscaling (TAAU) so the axis can sit at 0.7 to 0.85 without going soft; the post
  chain already has a temporal pass at Ultra to build on.
- One scene pass: fold the separate post passes into fewer render targets; fewer bloom mips on
  phones (bloom is 0.6 to 1.2 ms, so this is tidiness, not the frame).
- `rg11b10ufloat` or `rgb10a2` intermediate targets instead of `rgba16float` where WebGPU
  allows: half the bandwidth on a bandwidth-bound mobile GPU.
- Ambient occlusion (9.1 ms) and contact shadows (5.5 ms) at Ultra: half-resolution AO with a
  bilateral upsample, or a cheaper contact shadow.
- Shadow map resolution by device class; shadows at 1 are already Medium's floor.
- Measure first: GPU pass times from the frame profiler (`FrameProfiler.gpuPasses`) on the
  Fold at sustained clocks, per level, with the rig.

**CPU and threads.**
- The 19-bot scale test (owner's ask) decides whether Rapier moves to a worker: 1.3 ms alone,
  2.1 to 2.7 with four bots; linear growth would put 19 near 6 ms, which a worker hides.
- Audio voice synthesis per vehicle grows with the fleet; the same test measures the audio
  thread.
- Interface: 1.4 ms at High after the night's work; the remaining cost is nameplates and the
  minimap when many vehicles move. Batching nameplates into one canvas is the next step.

**Audio (report section 6, proposals 3 to 8).**
- 32 kHz is shipped. Still open: fewer simultaneous engine voices by distance, a shared
  reverb bus instead of per-voice convolvers, wasm DSP for the engine synth, control-rate
  everything (kRate is shipped for filters and oscillators), pausing voices for vehicles out of
  earshot, and an AudioWorklet for the mixer so the main thread never touches audio.
- Multiplayer voice through the shell: microphone permission from the host, communication
  audio session with platform echo cancellation, Bluetooth routing, a foreground service for
  calls in the background. Unmeasured.

**Network.**
- Interpolation of 19 remote vehicles and the snapshot rate at that count (the scale test).
- The room cap is 12 vehicles (`ops/STATE.md`); lifting it is a server and design question
  before a performance one.

**Lobby (owner's ask; nothing measured yet).**
- Profile `src/ui/Starfield.ts` (nebula and stars), the wordmark, glass CSS, twins and
  overflow rooms on the Fold at sustained clocks. Then wire the lobby to the quality levels
  and let the governor and the thermal guard run there.

**Shell and platform.**
- Store-ready build: release signing, web debugging off, trim the 52 MB of bundled assets, Play
  listing, the thin shell that fetches a pinned build with the bundled one as the fallback.
- Decide the game declaration (above): keep the category, drop or A/B the Game Mode
  interventions.
- The cap grants: let the governor lift the cap to the display's rate while thermal status is
  0 or 1 and return to 60 at 2, on phones that chose Max. Today the cap is the player's alone.
- Desktop shells (Electron or CEF) for the Mac App Store and Steam: packaging only.

**Performance monitor.**
- Chart thermal status and headroom over time next to frame time (see the last answer above).
- Show the frame cap and the axis position (boost or ease) as one line in the HUD; the panel
  has them, the HUD overlay has only the rung.

## Open work, in the owner's order where he gave one

1. **The lobby is slow on the Fold and needs to be fully optimized** (owner, 4 December
   morning). Nothing was measured on the lobby overnight; the rig only entered planets. Start
   by profiling the lobby on the device at sustained clocks (starfield and nebula
   `src/ui/Starfield.ts`, the wordmark, glass CSS, the twins and overflow rooms). The owner
   added: the lobby must use the quality levels and the auto level recommender as well, in
   addition to every other optimization. Today the governor and `gfx` levels act on the planet
   render; the lobby draws at one quality regardless. Wire the lobby's effects to the same
   levels and let the governor (including the thermal guard) run there.
2. Land `perf/fold-frame-rate` on main and ship it as a beta (see the release state at the end
   of the file).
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

## Graphics device lost at world entry on a hot Fold8 (4 December 2026, after the apps shipped)

The owner reported that Mira Beta (the live-site app) "crashes every time they tap a world". What
it is: about nine seconds after the tap, as the entry warm-up finishes and the first real world
frames run, Dawn reports `WebGPU Device Lost: A valid external Instance reference no longer
exists` and the site shows "The graphics device was lost. Reload to keep playing." Logcat in the
app process shows the cause one step down: `SharedContextState context lost via EXT_robustness.
Reset status = GL_GUILTY_CONTEXT_RESET_KHR` (the GPU driver reset our context for a fault or a
hang of our own making), preceded by three HWUI `Davey!` stalls of about 2 s each and followed
by hundreds of `AdrenoVK-0: Pipeline create failed`. What was ruled out, each on the device:

- Not the live-load shell. `build.sh --bundled` (the previous asset-loader build of the same
  code) loses the device the same way at the same moment.
- Not the quality level by itself. Minimal (level 0) survived; High (level 3) survived too when
  the phone was at thermal status 2. Both losses, and every loss seen, happened at thermal
  status 3 with the GPU capped (max_gpuclk 461 MHz at status 2 last night; status 3 is lower).
- Chrome on the same phone at High, status 2: entered and played 40 s without loss. Chrome never
  reached status 3 in the time available, so Chrome-at-status-3 is unproven; a second entry in
  Chrome sat at "covered" between 11 and 28 fps for 40 s without entering, which is its own
  oddity (not investigated).
- The frame cap paces only `view === 'playing'`. During the entry warm-up the view is `lobby`
  or `covered` and the loop ran at 72 to 120 fps on the 120 Hz panel (`paced: false`), so the
  phone heats through the very phase that then faults. In Chrome that phase runs at 60 Hz
  because Chrome holds pages to 60.

What this points at: the first world frames after the cover lifts are too long for a GPU held
at its thermal floor (the kernel's hang watchdog is on the order of 2 s, the same length as the
stalls), and nothing in the shell can lengthen that watchdog. Candidate fixes are in the site:
pace the lobby and the covered warm-up as play is paced (cheap, and the user-visible frame
counter in the lobby would stop reading 110); treat thermal status 3 as a reason to enter at a
lower level or a lower render scale (`thermalGuard` exists; check whether it acts before entry);
spread the first frames' work (the `warmEntry` slices cover pipelines, not the first full
draws). The shell could also vote 60 Hz instead of 120 while the status is 3, which would slow
the heating but not remove the fault. A repro script lives at
`/Users/aubreyfalconer/dev/mira/node_modules/.cache/repro2.mjs` (CDP endpoint, level or auto,
cap, seconds); it prints fps, paced, view, level and the thermal status every second and stops
at the first device-lost console line.

## Release state at the close of this thread

- `perf/fold-frame-rate` (head `4b7bb586`) merged to main on the integration host as
  `c180b5bc` (PR #268, merged 4 December 2026 07:37 local when the ship pushed main), tag
  `m-perf-fold-1-r1`. Ship 3049 (`tools/ship.sh 3049 "Performance tuning: ..." --beta`) ran
  07:23 to 07:37: gap OK, dry run OK, load gate passed at 3.33, frozen as
  `20261204-073215-c180b5bc`, deployed to `https://beta.mira.cc/` as **v26.12.409**
  (`release-notes/betas.tsv`). The deploy reset any occupied beta rooms. Production
  (`https://mira.cc/`) remains on v26.12.304; promoting needs the owner's words for that version.
- Another lane landed `61b34df3` (play-test preview service) on main minutes later; the
  record commit for the beta sits on top of it.
- Validation behind the merge: `npx tsc --noEmit` 0; `npx vitest run` 468 files, 3812 passed,
  1 skipped, 109 s; `node tools/release-notes.mjs check v26.12.409` passes.
- The Android APK was rebuilt from `4b7bb586` (`tools/android-webview/build.sh`, 60 MB,
  debug-signed) and installed on the Fold8. Verified over the WebView debugging port: the page
  is the new build, Settings shows the Frame rate cap control (30, 60, 90, Max), the
  Performance panel select defaults to 60 with nothing persisted, `MiraNative` reports thermal
  0, headroom 0.80, 120 Hz, and the APK carries the generated adaptive icon. Not verified on
  the device because the phone locked itself mid-check: the live Thermal (host) row in play
  (unit-tested) and the launcher's rendering of the icon. Screen captures of the WebGPU
  surface come back black; use the debugging port (`adb forward tcp:9333
  localabstract:webview_devtools_remote_<pid>`) or a camera.
- Within the hour the owner saw the frame counter at 90 to 112 under the 60 cap on the Fold8.
  Cause: the loop paced its draws but measured every animation frame, so the counter, the
  meter and the governor all saw the display's rate (the governor took twice the headroom it
  had). Fixed on `perf/frame-cap-draws` (v26.12.410 notes): under a cap the frame measured,
  shown and judged is the interval between draws, the meter counts `FrameMetrics.draws`, and
  the pacing threshold is nine tenths of the cap so an early animation frame still draws.
  `tests/core/frame-cap-browser.mjs` checks it in headless Chrome.
