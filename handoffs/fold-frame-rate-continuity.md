# Continuity: frame rate on the Galaxy Z Fold8, native shells, and what is next

Written 4 December 2026, morning, to continue the investigation of the night of 3 to 4 December
in a new thread. The full report with every measurement is `docs/research/fold-frame-rate.md`
(read it first; this file is the shortlist of what you need to pick the work up). Working
memory for the agent lives in `~/.claude/projects/-Users-aubreyfalconer-dev-vitrum/memory/`.

## Handover to the long-term performance thread (4 December 2026, afternoon)

Everything open from the frame-rate night, the three betas of 4 December and the lobby work,
ordered by evidence. The sections after this one keep the history and the owner's words; where
they disagree with this one, this one is newer. To start: read this section,
`docs/PERFORMANCE-STANDARDS.md` and `.claude/skills/mira-performance/SKILL.md`; pull main; agree
by message with any other lane on the Fold8 before using it; take a baseline with
`tools/lobby-timeline.mjs` at a known thermal status before changing anything.

### State at the hand-off

- `origin/main` at `d7155554` carries the betas of 4 December, all on `https://beta.mira.cc/`:
  v26.12.409 (frame rate on the Fold8, PR #268), v26.12.410 (the frame cap judges draws, PR
  #269) and v26.12.411 (the lobby, PR #274, ship 3051, frozen `20261204-094312-af50ece1`).
  Production is still v26.12.304; promoting needs the owner's words for that exact version.
- Open: PR #271 (Mira Beta and Mira as live-site Android apps; mergeable; nothing holds it).
  It adds the chapter "Graphics device lost at world entry on a hot Fold8" to this file, just
  before "Release state at the close of this thread"; until it merges, read that chapter at
  `75ee36a2` on `android/beta-and-production-apps`. PR #54 (typecheck and core tests on every
  pull request) has been open since 28 November: no CI workflow runs the tests, and the
  living-docs check runs only inside `tools/release.sh`.
- The standard is `docs/PERFORMANCE-STANDARDS.md` (a living document; v26.12.411 added the
  covered loop to section 3 and the asynchronous startup pipelines to section 7), with the skill
  above and the checklist in `AGENTS.md`. The factory's builder and reviewer read `AGENTS.md`,
  not `.claude/skills`.
- Worktrees on the Mac: `~/dev/mira-lobby` (the lobby lane; its branches are merged or about to
  be) and `~/dev/mira-fold-fps` (PR #271's lane).
- The integration checkout on `m2-vorteo-host` is shared and busy. Other lanes merge there and
  hold unpushed merges between their ship and their record; one of them committed v26.12.411's
  record before this thread could. Before merging there: `git fetch`, then require
  `git merge-base --is-ancestor origin/main HEAD`, a clean tree and no `ship.sh` or `release.sh`
  running. Launch `tools/ship.sh` from an `ssh host 'bash -s' <<'EOF'` heredoc: a trailing `&`
  inside an `ssh '... && ... &'` chain backgrounds the whole chain. Take the next free ship
  number after the newest `/tmp/mira-ship-<n>.*` on the host.

### Tools

In the repository: `tools/lobby-timeline.mjs URL 70 [--serial S]` loads the lobby afresh in the
phone's Chrome and samples the page's frame rate and p90, the busy time of the GPU process, main
thread and compositor, the pipelines, level, view, thermal status and GPU clock cap. The other
rigs are in the skill's table (`tools/device-bench.mjs`, `tools/quality-frame-cost.mjs`,
`tools/gl-error-probe.mjs`, `tools/startup-profile.mjs`, `tests/core/frame-cap-browser.mjs`,
`tools/perf-baseline.mjs`). In any page, `window.miraStartup.phases` lists the startup phases,
among them "frame 1 pipelines requested asynchronously", "frame 1 pipelines built" and "frame 1
render end to GPU work done".

Scratch scripts outside the repository, in `~/dev/mira/node_modules/.cache/`. A clean install
deletes them, so promote what you keep, as the timeline was. Each drives the phone's Chrome over
`adb forward tcp:9333 localabstract:chrome_devtools_remote` with Playwright.

- `lobby-profile.mjs URL [seconds]`: animation-frame rate, long tasks, DOM and canvas sizes,
  Performance metrics, and a 5 s trace of busy time by thread.
- `lobby-cpu.mjs URL outdir`: style and layout invalidations with their stacks over 3 s, then a
  6 s CPU profile by self time.
- `lobby-startup.mjs URL` and `lobby-ticks.mjs URL`: the startup phases, canvases and quality
  state of an open page; game-loop ticks a second against animation frames.
- `map-pos.mjs <dist/assets> file:line:col ...`: minified positions to source lines through a
  build's source maps.
- `repro2.mjs <cdp endpoint> <level|auto> <cap> <seconds>`: the device-loss repro from PR #271's
  lane. It taps Valthaena IX and prints frame rate, pacing, view, level, ratio and thermal status
  every second until the first device-lost line.

### The lobby: what v26.12.411 did, and what is left

v26.12.411 requests the startup pipelines asynchronously behind the loading veil instead of
building them in line, paces the world loop behind the covered lobby to about 30 ticks a second,
and removes per-frame label layout. On a status-3 baseline run the in-line build had left the
GPU process presenting nothing for 16 s after the lobby appeared. Fresh loads, baseline then this
train, at thermal status 0 to 1 except that one baseline run, and not matched: the GPU clock cap
moved between 1300 and 461 MHz, and the shipped build's run was the hottest.

| | Baseline | v26.12.411 |
|---|---|---|
| First sample with the lobby live (loading done, 30 or more frames in that second) | 24 s and 34 s after navigation | 11 s, 16 s and 17 s (shipped build: 17 s) |
| Startup pipelines | in line: 2.0 s of main thread for 165 draws, then 22.5 s of GPU work at status 3 | requested in 1.0 to 1.4 s, built 4.2 to 5.1 s after the request began; the first real draw then took 0.2 s of main thread and 2.1 s of GPU work (shipped build) |
| Main thread busy behind the covered lobby, steady | 341 to 407 ms a second | 192 to 393; shipped build 273 to 284 |
| Game-loop ticks behind the covered lobby | 60 a second | 26.4 and 27.9 a second |

Open, most evidence first:

1. **The first frames after the asynchronous build.** The shipped build's first real world draw
   still kept the GPU busy 2.1 s on a hot phone, and in that run the page drew one frame in the
   sampled second during the build (p90 interval 1.7 s), where an earlier run drew 47. Find
   what the first draw carries that discovery did not build (compute pipelines, the environment
   capture, textures uploaded on first use) and whether the parallel builds starve the page on a
   capped CPU. Take a trace before changing anything.
2. **The lobby's render scale and crisp wordmark pass from the graphics level and the thermal
   status**, the owner's ask that the lobby use the quality levels and the automatic recommender.
   With the GPU capped at 461 MHz the lobby drew 43 to 58 fps, the GPU process's main thread 480
   to 770 ms a second busy and no pipelines building. The galaxy canvas is
   `Math.min(devicePixelRatio, 1.5) * qualityScale()` (1400 by 852 on the inner screen;
   `Galaxy.resize`) and the crisp wordmark canvas `Math.min(3, devicePixelRatio)` (2449 by 1491;
   `src/ui/brand/wordmarkCrisp.ts`), both every drawn frame. `src/ui/galaxy/Galaxy.ts` imports
   nothing from `src/core`: keep that, and let `Shell` pass a closure returning a ratio cap and
   crisp on or off from `graphicsLevel` and `onThermal` (`src/core/thermal.ts`), with the caps
   as registry parameters and a resize when either changes.
3. **The crisp wordmark canvas covers the screen but draws only inside the letters' box**, in a
   second WebGL context beside the galaxy's. Size it to the box and place it with CSS, or draw
   the letters in the galaxy's own context or once into a texture, so the compositor stops
   blending a 2449 by 1491 layer every frame. The wordmark field is also baked twice at startup
   (1541 by 615 and 2569 by 1024, half float, 34 and 62 ms on the Fold8); the second serves the
   crisp pass and can wait, or go when that pass is off. Unmeasured.
4. **The lobby ladder cannot shed on a GPU-bound phone** (`src/ui/quality/ladder.ts`). Its first
   two steps, ambience then post, do not make a GPU-bound frame 8 per cent faster, so its undo
   rule restores them and rests 30 s, doubling to 300 s; the render scale comes only at step 3.
   Its start level reads memory and core counts only. Start it from the graphics level, let the
   thermal status step it, and move the scale earlier.
5. **Lift the loading veil at the galaxy's first frame.** The veil waits for the first world
   draw, so the asynchronous build still reads as veil time. The request itself is one 1.0 to
   1.4 s main-thread task (the discovery traversal); slice it as `warmEntry` slices its sweeps.
6. **An unidentified CSS animation invalidates style about 300 times a second behind the
   covered lobby** (`[Animation]` in `lobby-cpu.mjs`'s list, without a script stack). Find it
   with the DevTools Animation domain or by disabling stylesheets in turn, and pause it while
   covered.
7. **Per-frame DOM queries in `Shell.update`** (`src/ui/Shell.ts`): `querySelectorAll` 8.3 ms a
   second and `matchMedia` 1.9 ms a second behind the lobby, measured before the pacing. Cache
   the nodes and the `MediaQueryList` objects.
8. **Pace the 'lobby' view and the covered entry warm-up.** Only 'covered' (about 30 ticks since
   v26.12.411) and 'playing' (the frame cap) are paced. The plain lobby, the descent and the
   warm-up run at the display's rate, up to 120 in the app shell, which heats the phone through
   the phase that then loses the device (item 12).
9. **The idle galaxy never idles.** It draws at 30 fps while anything moves, and the orbits
   follow the room clock, so something always moves. Try 15 to 20 fps without input, flight or
   opening, and the still hold above level 0. The world's canvas under the opaque galaxy is
   still a composited layer; try `visibility: hidden` on it while covered, minding the WebGPU
   context. Both unmeasured.
10. **What still runs behind the covered lobby.** Before the pacing, water took about 45 ms a
    second (`seaWaves` 18.6, `liquidWaves` about 27), matrix updates about 12, lava 2.6, plus
    physics; the pacing roughly halves these. Skip the visual-only updates while covered, after
    checking which ones feed buoyancy (`liquidBodyAt`).
11. **Covered level climbs on phones.** The governor may take a pending level climb behind the
    lobby (`pendingClimbReady`, `Game.takeCoveredClimb`), building pipelines nobody sees on the
    strength of frames that say nothing about play. Not seen on 4 December (level 3 rung 1
    throughout; the thermal hold at status 2 blocks climbs). If a timeline shows pipelines
    climbing while covered on a phone, hold covered climbs at the start level there.

### World entry and heat

12. **The graphics device is lost at world entry at thermal status 3** (PR #271's chapter). All
    four losses seen happened at status 3. Minimal survived; High survived at status 2; Chrome at
    status 2 played 40 s; Chrome at status 3 is untested. Signature: three HWUI "Davey!" stalls
    of about 2 s, then `GL_GUILTY_CONTEXT_RESET_KHR`, then Dawn's "A valid external Instance
    reference no longer exists" and hundreds of AdrenoVK pipeline failures; the kernel's hang
    watchdog is on the order of the stalls. Candidates in the site: pace the lobby and the
    warm-up (item 8); at status 3 enter at a lower level or render scale (check whether
    `gfx.thermalGuard` in `src/core/quality.ts` acts before entry); spread the first full world
    frames, which `warmEntry` does not slice (it slices pipelines). The shell could vote 60 Hz at
    status 3, which slows the heating without removing the fault.

### Play, carried from the frame-rate night

13. Everything in "Further optimization opportunities, called out" below still stands; none of
    it was started on 4 December. The largest: phone-class High at pixel ratio 1 without the
    volumetric clouds (5.9 ms), the post chain, temporal upscaling, narrower intermediate
    targets, and the 19-bot scale test (the owner's ask) that decides whether physics moves to a
    worker.
14. **Under a frame cap the simulation still updates on every animation frame** (v26.12.410).
    In the 120 Hz shell at a 60 cap every system's `update` runs twice per draw. Run the
    render-only updates on drawn frames; physics is fixed-step already. Unmeasured; check input
    latency first.

### Decisions only the owner can make (open since PR #273)

1. A headroom rule for phones: High in Chrome on the Fold8 is 19 ms of GPU against a budget of
   about 14.
2. Phone High at pixel ratio 1 without the volumetric clouds (`docs/research/fold-frame-rate.md`,
   section 5), which the measurements put at 60 in the app.
3. Whether frame cost ever gates anything. Today it is reported and releases proceed regardless.
4. A desktop reference machine and a second Android device, so the standard carries more than
   one phone's numbers.

### Pitfalls learned on 4 December

- The phone is shared between lanes. One lane launched the Mira Beta app during a measurement;
  Chrome went to the background and the debugging connection dropped. Agree who holds the device
  first, and check `adb shell dumpsys activity activities | grep topResumedActivity` before a run.
- Chrome on Android holds pages to 60 Hz and the app shell runs at 120: name the surface with
  every number.
- The three startup world draws (`Game.startupFrames`, `worldDrawDue`) are load-bearing: the sky
  capture and the end of loading wait for them. Only frames that drew count; an early build of
  v26.12.411 counted its waiting frames among them.
- Thermal status moves within a run, and the GPU cap moves within a status (1300 to 578 MHz at
  status 0 in one run). Read the clock cap with every sample, not only the status.
- In zsh, quote `--include='*.ts'` for grep, or the glob fails before grep runs.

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

**Lobby.** Measured and partly fixed on 4 December (v26.12.411); the open items are in the
handover at the top of this file. Not profiled on their own yet: `src/ui/Starfield.ts`, glass
CSS, the twins and the overflow rooms.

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

The handover at the top of this file orders the open work as of 4 December afternoon; items
1 and 2 below are done or under way there. Kept for the owner's words.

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

## The lobby on the Fold8 (4 December 2026, after the apps and the device-loss finding)

The owner, leaving for an hour or two: the lobby on this phone is "crazy slow"; optimise it, beta
releases authorised. Measured on a fresh load in Chrome against a local `vite preview` of main
(`d28cc730`), with `tools/lobby-timeline.mjs` (new in this change; it was a scratch script first)
and `window.miraStartup`:

- **The lobby froze for about 16 s right after it appeared.** The first startup world draw behind
  the opaque galaxy built every High pipeline synchronously: "frame 1 render call" 2.0 s on the
  main thread with 165 draws, then "frame 1 render end to GPU work done" 22.5 s at thermal status
  3, during which the GPU process presented nothing (no animation frame from 3.8 s to 19.9 s).
- **Behind the lobby the world ran at Chrome's 60 ticks a second**, main thread 340 to 500 ms a
  second busy (water waves, lava, physics, updateWorldMatrix) for a world nobody saw.
- **The labels forced a layout every frame**: `chip.hidden` written to its own value on every
  label every frame (Blink invalidates style anyway), then `host.clientWidth` read in the galaxy
  loop (50 ms a second of forced layout in the CPU profile).
- A CSS animation invalidates style about 300 times a second behind the lobby ("[Animation]" in
  the invalidation trace; not identified, not fixed).

Fixed on `perf/lobby-fold` (v26.12.411 notes): the first covered startup draw goes through
`CoveredPipelines` in discovery (`Game.requestStartupPipelines`, asynchronous pipeline requests,
world draws held until they settle, then the three startup draws); the loop ticks at most about
30 times a second while covered (`COVERED_TICK_MS`, `Game.coveredTickSkipped`, after the startup
draws and the load); the label `hidden` write is guarded and the galaxy caches its host size at
resize. The device measurements, restated after the ship from the shipped build's own run,
are in the handover at the top of this file.

What is left, with its evidence: in the third run the GPU clock was capped at 461 MHz by heat and
the lobby drew at 43 to 58 frames a second with the GPU process's main thread 480 to 770 ms a
second busy and no pipelines being built. The lobby is then bound by its own drawing: the galaxy
canvas at ratio 1.5 (1400 by 852) and the crisp wordmark pass at ratio 2.625 (2449 by 1491),
each frame. The lobby ladder (`src/ui/quality/ladder.ts`) did not step down because its first
steps (ambience, post) do not speed a GPU-bound frame by the 8 per cent its undo rule wants. The
next change is the owner's stated wish: the lobby's render scale and crisp pass follow the
graphics level and the host's thermal status (`onThermal`, `deviceClassSync`), with parameters
on the registry. Also worth doing: lift the loading veil at the galaxy's first frame and let the
pipelines build behind a live lobby (today the veil waits for the first world draw, so the
asynchronous build still shows as veil time, about 4 s on this phone).
