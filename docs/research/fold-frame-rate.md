# Frame rate on a Galaxy Z Fold8: what costs what, and how to get past 60

Night of 3 to 4 December 2026. Device: Galaxy Z Fold8 (SM-F971U1, Snapdragon with Adreno 8xx, inner display 120 Hz VRR, Android 16, Chrome 158). Build under test: branch `perf/fold-frame-rate` against beta v26.12.307 (6ae69734). Everything below was measured on this one phone unless it says otherwise.

## 1. The short version

Every number here is from the controlled rig (section 2) at the clocks the phone sustains after a minute of play (thermal status 2: GPU 461 of 1300 MHz, prime core 1.5 of 4.7 GHz), unless it says cool. In order of size:

1. **Heat sets the ceiling, not the renderer.** The same build on the same path draws 60 fps at High in the first cool minute and 37 once the clocks settle, which they do within a minute and stay for the session; a fan on the back shortens recovery and does not lift the caps. Every level target has to be set for the sustained state. The governor now hears the host's thermal status in the app and holds or steps down before the clocks move (section 9).
2. **The beta's main thread was the bottleneck at every level.** 20,800 DOM elements (a hidden Tweakpane and inspector), 57 `:has()` rules anchored on the root, and per-frame attribute and text writes meant each frame paid a whole-page style recalculation. The branch parks closed panels out of the document, writes to the DOM only on change and cuts the root `:has()` rules. At equal clocks and equal GPU time: High 30 to 37 fps, Medium 33 to 60 (Chrome's cap), main-thread busy time down 20 to 36 per cent (section 3). The whole remaining interface costs 1.4 ms a frame at High and nothing at Medium (section 8).
3. **Chrome holds the page to 60 Hz; the Android app does not, and the same frame costs 60 per cent of the GPU time there.** Chrome 158 ships `ThrottleMainFrameTo60Hz` on by default and every exemption tried still measured 60. The same build in the Mira app (section 7.2: a WebView shell with the build bundled, now installed on this phone) runs High at 62 fps and Medium at 102 at the sustained clocks, against 37 and 58 in Chrome. The owner's "solid 60 at High" exists today in the app; "occasional 120 at High" needs the GPU work in section 5. On iPhone there is no equivalent route that App Review allows (section 7.6).
4. **Two settings decide High's GPU cost: resolution and clouds.** Of High's 19 ms of GPU, the post chain is 6.8 and the volumetric clouds alone 5.9; everything else Medium and High draw is under 1.2 ms each, and the 1.25 to 1.5 pixel ratio step costs 12 ms (section 4). Phone High at pixel ratio 1 without clouds keeps every other effect and lands at 60 in Chrome and near 120 in the app (section 5). Medium has room to take flare, motion blur, vehicle shading and bloom for free at 60.
5. **Audio is heat, not frame time.** All audio off takes a thread from 740 to 18 ms busy per second and moves the frame rate by nothing on the GPU-bound scenes; 32 kHz saves 15 to 20 per cent of it, k-rate automation (done) about a third offline, and the remaining proposals in section 6.2 would bring the rest down by half again.
6. **Rapier native is not worth it; physics is 1.3 ms.** A native library behind a WebView bridge costs more in marshalling than it saves; the wasm SIMD build gained nothing on the Mac (phone rows in 7.5). **Cinematic stays a desktop level**: the post chain alone is 34 ms of its frame on this GPU.

## 2. Method

### 2.1 What was wrong with the first runs

The first night's A/B scripts (kept in the scratchpad, not the repo) were not controlled experiments, and the owner caught it. Each page load drew a fresh random planet, four live bots drove themselves and could ram the car, steering was zero so the terrain decided the path, and the daydream AI was disabled only late. Those numbers are not in this report except where labelled "first night" as rough indications.

### 2.2 The controlled rig

`tools/device-bench.mjs` (new on this branch) holds everything fixed that can be held fixed:

- **World:** a named scene gives the planet and seed (`?planet=alpine&seed=4`) and the time of day; the sun clock is stopped. Each load gets its own room, so the tab is the host and nobody joins.
- **Cast:** bots are either absent, parked as kinematic bodies in view with their brains removed, or (one scene, labelled) live. Daydream is off.
- **Level:** the governor is off and each level is set directly, then the rig waits for 60 consecutive frames under 100 ms before measuring, and records how long the switch stalled.
- **Pose and inputs:** before every block the player is teleported to the planet's first spawn pad at a fixed heading. A driver system inserted first in the physics step writes the player's input from a plan keyed on the step number: 1 s settle, then full throttle and a slow weave for 6 s of simulation. Vehicles copy input each physics step, so the path does not depend on frame rate; every block reports where the car ended. On the desktop, four blocks across two loads ended within 1 cm; on the phone, within about 0.7 m over 111 m.
- **Comparisons:** across loads (builds, browsers, load-time settings) run as arms in ABBA order so drift falls on both alike, and the same URL twice gives the noise floor. Within a load, a feature is toggled base, off, base, off, base.
- **Measured per block:** frames and wall time (fps), median and p95 frame time, GPU time from WebGPU timestamp queries, physics time, draw calls, DOM element count, and with `--trace` the per-thread busy time (renderer main, GPU process threads, audio) from a `toplevel` trace over the block. Each row also records the phone's thermal status, skin temperature and the GPU clock cap.
- **Thermal gate:** `--cool N` waits before each load until the status is N or lower.

Targets: desktop Chrome, Android Chrome over the DevTools socket, and the Android app (`tools/android-webview/`, package `cc.mira.app`; `--webview-extras` passes intent extras such as sustained performance mode, and the app is restarted so they apply).

Scenes so far: `alpine-drive`, `alpine-parked`, `alpine-crowd` (four parked bots), `alpine-bots` (four live bots, not deterministic), `archipelago-drive`, `volcanic-drive`. A biome or cast is one table row.

### 2.3 Caveats

- One phone, one night, no case, brightness down. Until 21:05 the phone ran on battery over USB and reached thermal status 3 in every run longer than six minutes; after that it sat on a wall charger under a fan. The fan did not lift the sustained caps (status 2, GPU 461 MHz, prime core 1498 MHz, reached within a minute of play) but cut recovery to status 1 from a quarter of an hour to about 50 s, which is what made cooled ABBA runs practical. Every "controlled" figure below is at those status 2 caps unless it says cool.
- GPU timestamps measure GPU active time between the renderer's passes; they do not include the compositor.
- Trace busy times roughly double the cost of what they measure; read shares, not absolutes.
- The live-bots scene varies between loads by design; its across-load figures are approximate.

## 3. Before and after

Controlled run `w-ab-cool.jsonl`: alpine-drive, Chrome, two rounds in ABBA order, two blocks per load, each load started once the phone had cooled to status 1. By the first block of every load the phone had settled at its status 2 caps (GPU 461 MHz, prime core 1498 MHz) and stayed there, so all sixteen blocks are at the same clocks. Medians, with the round-to-round spread about 1 fps.

| Level | Beta v26.12.307 | Branch | GPU ms (beta / branch) | Main thread busy, ms per s (beta / branch) |
|---|---|---|---|---|
| High | 29.9 to 31.0 fps, 33.3 ms | 36.1 to 37.3 fps, 27.6 ms | 19.0 / 18.9 | 1055 / 672 |
| Medium | 32.7 to 34.0 fps, 33.1 ms | 58.0 to 58.9 fps, 16.7 ms (Chrome's cap) | 11.1 / 8.0 | 958 / 781 |

The GPU cost is the same on both builds. The whole gain is main-thread work removed: the beta spent about a full core per second on style recalculation, layout and the governor's per-frame bookkeeping, and at Medium it was CPU-bound at 33 fps with a GPU that had room for 90. The branch at Medium sits on the 60 Hz cap with a third of the frame to spare (8 ms of GPU, main thread 78 per cent busy on a throttled core); at High it is GPU-bound at the hot clocks.

On a cool phone (status 0, the first minute of a session, `c-ab.jsonl` round 0): the branch draws 59.7 fps at High (GPU 9.0 ms) and 59.0 at Medium (7.3 ms). The same build an hour into the night, at status 3 with the GPU at 222 to 342 MHz: 16 to 22 fps at High. Section 1 is about that spread, not about the build.

### 3.1 Other biomes and casts

The branch in Chrome at the status 2 caps, two blocks each (`w-scenes.jsonl`, uncooled but every row at GPU 461 MHz), against the alpine drive above (37 fps High, 58 Medium):

| Scene | High: fps, GPU ms, physics ms, draws | Medium: fps, GPU ms, physics ms |
|---|---|---|
| alpine, parked at the spawn pad | 41.0, 17.8, 2.0, 153 | 60 (cap), 7.3, 1.7 |
| alpine, driving past four parked bots | 38.5, 18.0, 2.0, 181 | 60 (cap), 7.5, 1.2 |
| alpine, driving with four live bots (`alpine-bots`, not deterministic) | 33.5 to 35, 19.0, 2.5 | 57 to 58, 7.9 |
| archipelago, driving over water | 33.2, 17.6, 2.4, 164 | 54.2, 7.1 |

Biome moves High by about 4 fps either way (parked alpine 41, archipelago 33) and the GPU time hardly at all (17.6 to 19.0 ms); the archipelago's lower frame rate at both levels comes with the lowest GPU time of the set, so it is main-thread or compositor work (water surfaces, more terrain tiles in flight), not shading. Four parked bots cost 28 draw calls and nothing measurable; four live bots cost about 1 ms of physics and 2 to 3 fps at High. None of this changes the level recommendations; the alpine drive is a fair middle case.

## 4. What each feature costs at High and Medium

Within one load, each feature is toggled base, off, base, off, base on alpine-drive; the rows below are the medians of the on and off blocks. "Promotion" rows (`+name`) turn on a setting from the level above, so they show what moving it down would cost. GPU time is the renderer's own passes; the frame rate at Medium is Chrome's 60 Hz cap, so there the GPU column is the one to read.

### 4.1 Medium (`w-L2.jsonl`, status 2 caps throughout)

Everything Medium currently draws is cheap: no present feature costs more than 0.5 ms of GPU or moves the frame rate off the cap.

| Feature at Medium | GPU ms on, off | Note |
|---|---|---|
| post chain (as a whole) | 7.3, 7.0 | the Medium chain is already lean |
| shadows | 7.4, 7.5 | within noise |
| ground cover | 7.4, 6.9 | 0.5 ms, the largest present item; 10 draw calls |
| sky reflection, water detail, ripples, caustics, seabed life, terrain detail normal, vehicle shading, tyre marks, fog banks, headlight cones | 7.3 to 7.5 both ways | within noise on this scene (little water in view) |
| audio off | 7.4, 7.5 | audio thread 741 to 18 ms/s; frame unchanged |
| music off | 7.4, 7.5 | audio thread 780 to 285 ms/s; frame unchanged |

Promotions, in order of cost:

| Added at Medium | GPU ms base, with | Frame rate | Verdict |
|---|---|---|---|
| clouds (High's volumetric layer) | 9.1, 13.2 | 49 to 43 fps | 4.1 ms: does not fit a phone Medium, and barely fits High |
| pixel ratio 1.25 | 6.5, 9.0 | at cap | 2.5 ms for resolution; the biggest single item High pays |
| bloom | 8.4, 9.6 | 52 to 51 | 1.2 ms |
| heat shimmer | 8.4, 9.1 | 51 to 49 | 0.7 ms |
| vehicle shading 3 | 6.5, 6.8 | at cap | 0.3 ms |
| lens flare | 8.3, 8.5 | at cap | 0.2 ms |
| motion blur | 7.7, 7.9 | at cap | 0.2 ms |
| ground cover 0.8, seabed 0.75 | 6.5, 6.7 and 6.5, 6.5 | at cap | free |
| temporal AA | 8.0, 8.3 | 57 to 21 during the block | GPU cost 0.3 ms; the frame-rate collapse is the pipeline compile when it switches on, not steady state. A measurement that wants its steady cost must settle longer after the toggle. |

(The GPU base drifts between rows, 6.5 to 9.1 ms, because the GPU cap swung between 382 and 646 MHz during this uncooled sweep; read each row's pair, not the column.)

### 4.2 High (`w-L3.jsonl`, 145 rows, GPU cap 461 MHz on every pair that matters)

High in Chrome at the sustained clocks is 36 fps, 27.5 ms a frame, 19 ms of it GPU. Where the 19 ms goes:

| Feature at High | GPU ms on, off | fps on, off | Note |
|---|---|---|---|
| post chain (as a whole) | 19.0, 12.2 | 34, 47 | 6.8 ms: a third of the frame |
| volumetric clouds | 19.9, 14.0 | 35, 43 | 5.9 ms: the largest single effect, most of the post chain's cost |
| ground cover | 19.0, 17.8 | 36, 41 | 1.2 ms and 10 draw calls |
| terrain detail normal | 19.0, 18.0 | 36, 38 | 1.0 ms |
| bloom | 19.7, 19.1 | 35, 34 | 0.6 ms; frame 28.4 to 23.8 but a noisy pair |
| heat shimmer | 18.9, 19.6 | 36, 35 | within noise (reversed) |
| motion blur | 19.5, 19.2 | 35, 36 | 0.3 ms |
| shadows | 20.4, 20.4 | 35, 35 | nothing on this scene at midday (the first, hot sweep said 1.5; this cooled one says 0) |
| lens flare, fog banks, headlight cones, sky reflection, water detail, ripples, caustics, seabed life, vehicle shading, tyre marks | all within 0.3 ms | | |
| glass backdrop, CSS animations | 18.9 to 19.5 both ways | 36 to 41 | noise; section 8 has the cooled pairs |
| audio off | 18.9, 19.1 | 37, 36 | audio thread 598 to 16 ms/s; frame unchanged |
| music off | 18.4, 18.6 | 37, 37 | audio thread 649 to 427 |

Promotions from Cinematic, in order of cost:

| Added at High | GPU ms base, with | fps | Verdict |
|---|---|---|---|
| pixel ratio 1.5 (from 1.25) | 14.6, 26.6 (cap had risen to 578 for this pair) | 43 to 31 | +12 ms, 80 per cent more GPU for 44 per cent more pixels: the frame is resolution-bound |
| ambient occlusion | 19.3, 28.4 | 35 to 18 | +9.1 ms, plus the draw count doubles while materials recompile |
| contact shadows | 19.7, 25.2 | 35 to 22 | +5.5 ms, same recompile |
| ground pools | 18.7, 19.8 | 36 to 38 | +1.1 ms |
| shadows level 2 | 14.6, 15.5 | 48 to 47 | about +0.9 ms (cap swung 461 to 646 during the pair) |
| temporal AA | 19.3, 18.4 | 36 to 15 | GPU cost nil; the frame rate is the pipeline compile stall again, main thread 630 to 1100 ms/s |

Two things follow. First, resolution is the lever: the pixel ratio step costs more than every effect together, which is why section 5 puts phone High at ratio 1. Second, clouds at 5.9 ms are a Cinematic effect wearing a High badge on this GPU.

## 5. Where to put the effects

The owner's target is a solid 60 at High with occasional 120, on this phone, at the clocks it actually sustains. The budget at those clocks: 16.7 ms a frame for 60, of which the GPU may take about 14 (the compositor and present take the rest); 8.3 ms for 120, GPU about 6.5. High today is 19 ms of GPU in Chrome and 11.3 in the app; Medium is 7.9 and 4.9.

**High on a phone should be High at pixel ratio 1, without the clouds.** The two High settings that cost more than the whole of Medium's feature list are resolution and the volumetric clouds. Pixel ratio 1.25 against 1.0 cost 2.5 ms at Medium (section 4.1), and at High the frame is resolution-bound (1.5 against 1.25 cost 12 ms, section 4.2), so dropping High to ratio 1.0 is worth 3 to 5 ms of its 19; on a 7.6 inch panel the difference is not visible from a lap. Clouds are 5.9 ms, a third of High's GPU time, for a sky layer. With both changed, High keeps bloom (0.6 ms), heat, flare, motion blur, ground cover (1.2), terrain detail (1.0), shadows, vehicle shading 3 and the rest of the post chain, and lands near 9 to 10 ms of GPU in Chrome and 6 in the app at the sustained clocks: 60 in Chrome with room, and the app within reach of 120. Clouds move to Cinematic on phones (or become a phone-class High option that the governor sheds first).

**Medium can take more than it does.** Nothing it draws costs over 0.5 ms, and it has 6 to 8 ms of GPU headroom under the 60 Hz cap in Chrome and runs at 95 in the app. Flare and motion blur (0.4 ms together) and vehicle shading 3 (0.3) move down for free; bloom (1.2) fits with room to spare at 60 but costs a third of the 120 Hz budget, so it is the one to decide by target: if Medium is "120 in the app", leave bloom at High; if Medium is "60 everywhere", take it.

**Per device class, then the governor.** The presets should be chosen per device class (phone, tablet, desktop: pixel ratio, clouds, the post chain's size) and the governor should handle drift within a class; it already handles resolution and post rungs, and with the shell's thermal status it now holds and steps down before the clocks move (section 9). Defining the levels by frame-time budget alone would make "High" mean different pictures on different phones, which players cannot reason about.

**120 at High** is GPU work, not settings: temporal upscaling (TAAU, in three.js r184) in place of native resolution, a single scene pass instead of two, fewer bloom mips, rg11b10 HDR targets. Those cut the frame's GPU cost roughly in half and are what moves "occasional 120" from Medium to High. Estimate a week or two of renderer work, measured step by step with the rig.

## 6. Audio

### 6.1 Verdict

Controlled, within one load at the status 2 caps (`w-L2.jsonl`, `c-L3.jsonl`): at Medium, all audio off takes the audio thread from 741 to 18 ms busy per second and leaves the frame at 57 fps either way, GPU 7.4 to 7.5 ms, main thread unchanged; music alone off takes it to 285 ms/s with the same nil effect on the frame. At High (hot sweep) audio off is 36 to 35 fps, within noise, with the thread at 593 to 18 ms/s. In the one scene that is CPU-heavy, four live bots (`w-bots-toggle2.jsonl`, physics 2.5 to 6 ms, not deterministic), audio off was worth 1.5 fps at High and 3.5 at Medium, inside that scene's own scatter (its base blocks range 43 to 53 fps at Medium), which is the contention showing through once the main thread is near its limit. So the audio engine costs about three quarters of a core, continuously, and no frame time on the GPU-bound scenes. Its cost is thermal: at these caps the renderer's main thread and the GPU process share two or three usable cores with it, and every core-second of audio is heat that brings the status 2 caps a little sooner and holds them a little longer. That makes it worth cutting, and makes it the wrong place to look for frame rate.

48 kHz against 32 kHz on the phone (`w-audiorate2.jsonl`, four live bots at High, cooled, ABBA, four blocks each, both arms at the status 2 caps): the audio thread goes from 705 to 864 ms busy per second (median 757) to 580 to 662 (median 649), 15 to 20 per cent less, with the frame rate the same (34.7 against 34.8 fps) and the main thread the same. Less than the offline estimate of 30 per cent, which means a good share of the phone's audio cost is per-block rather than per-sample (node scheduling, the HRTF panners' per-block FFTs), which is what proposal 3 removes. (The first run, `w-audiorate.jsonl`, is void: the setting was not persisted across the reload the rig does, and both arms ran at 48 kHz; the rows record `audioHz: 48000` on both, which is how it was caught. Persistence is on the branch now.)

What was already clear before the controlled rows: the audio graph runs on its own realtime thread, so it does not sit in the frame. Muting it moved Cinematic from 19.3 to 20.2 fps on the first night, and the renderer main thread did not get faster. Its cost is 450 to 850 ms of CPU per second on a throttled phone, which is heat, battery, and contention for the two or three cores the renderer and GPU process want. On a phone at thermal status 3, every core-second matters, so the audio work is worth cutting; it is not the lever that turns 40 into 60.

### 6.2 Cheaper ways to the same soundscape

From the audio research (offline renders at 48 kHz on the desktop, ms of render per second of audio; rankings are robust, phone absolutes are not):

| | Change | Saves (offline) | Risk | Status |
|---|---|---|---|---|
| 1 | k-rate automation on glided oscillator and filter params | engine voice 5.8 to 3.0; four remote voices 27.1 to 15.7; about 35 per cent of the non-score graph | very low: steps every 2.7 ms under 0.1 to 0.4 s glides | done on this branch |
| 2 | 32 kHz context | non-score 40.9 to 28.6; score about 30 per cent | low to moderate: above 16 kHz is lost (phone speakers do not reproduce it); check voice chat resampling and Safari | setting added and persisted; on the phone 15 to 20 per cent off the audio thread (section 6.1) |
| 3 | all remote engine voices in one AudioWorklet (equal-power pan and distance inside) | four voices 27.1 to 2.4 | medium: new DSP to match by ear; interim step is a lean remote voice with equal-power panners, 27.1 to 15.7 with no new code | prototype at `scratchpad/research/audio/site/vehicles.worklet.js` |
| 4 | flattened hall FDN (bit-identical output) | 12.3 to 7.9 on the reverb | none | prototype `hallflat.worklet.js` |
| 5 | unplug idle voices at their bus (scrub chain when slide is 0, wing field when not winged, WorldAudio sub-voices at silence, score layers at level 0) | engine 1.9, WorldAudio 3.0, score 15 to 30 per cent early in the build | low | not done |
| 6 | small items: ceiling `oversample='none'`, meter analyser only when read, equal-power panners for far one-shots, cheaper splash | 10 to 30 ms/s | low | not done |
| 7 | `latencyHint: 'playback'` | fewer wakeups, no DSP change; cues lag tens of ms | low | not done |
| 8 | on strain, lean remote voices or cap them at 2 instead of the lite score | | low | not done |

1 and 2 together, measured offline: the non-score graph 40.9 to about 19 (minus 54 per cent). Adding 3 brings it to about 9 at 32 kHz. The phone's numbers do not match the desktop's proportions (on the Fold the non-score graph costs 3.7 times the score; on the desktop the score costs 1.6 times the rest), so the HRTF panners and convolver (FFT-heavy, slow on Android) are the likely phone-specific cost, which is what 3 removes.

## 7. Delivery: how to get past 60 Hz

### 7.1 Why Chrome shows 60 on a 120 Hz phone

Chrome 158 for Android ships `ThrottleMainFrameTo60Hz` enabled by default (cc/base/features.cc; enabled 4 December 2025 in commit 1f5c459f0473, first in Chrome 145, "after a field trial showed improvements" in power, latency and memory). On any display faster than about 108 Hz it spaces main-thread frames to every other vsync: requestAnimationFrame, style, layout and main-thread canvas commits all land at exactly 60. The `chrome://flags` entry expired at milestone 155 and cannot be revived in 158; the only switch left is a command-line file written over adb, which players will never do.

Exemptions in the source: element fullscreen on an element that is or contains a displayed canvas (Chrome 156+), pointer lock, WebXR, and worker rAF on an OffscreenCanvas (the feature that would throttle it, `kThrottleOffscreenCanvasTo60Hz`, exists but is off). On this phone every exemption I could try still measured 60 Hz: fullscreen on the canvas, on its box and on the document, and a worker rAF on a bare page. The display was held at 60 for Chrome in each case; Chrome votes "no preference" for a canvas game outside input, and the system stays at 60. Google can flip any of these server-side without a release, so even a case that worked would be a bet on Finch.

### 7.2 The WebView wrapper: 120 Hz today, same code

`tools/android-webview/` is a 300-line Kotlin app: one WebView, web debugging on, picks the fastest display mode at the current resolution (`preferredDisplayModeId`) and re-votes `setRequestedFrameRate(120)` after every `onDraw`. WebView's own throttle feature (`kThrottleMainFrameTo60HzWebView`) is off by default, and WebView already votes the High frame-rate category when it covers half the screen; the explicit 120 vote is what moves the panel from "90 or more" to 120. WebGPU works in it (same Chromium 158, Adreno 8xx), as do the AudioWorklets and Rapier.

Controlled run `w-wv-cool.jsonl`: same build (:5196), alpine-drive, two rounds ABBA, every block at the same caps (status 2, GPU 461 MHz, prime core 1498 MHz). Medians of four blocks per cell:

| Level | Chrome tab | WebView wrapper |
|---|---|---|
| High | 37.0 fps, frame 27.1 ms, GPU 18.7 ms | 61.0 fps, frame 15.7 ms, GPU 11.3 ms |
| Medium | 57.8 fps (the cap), GPU 7.9 ms | 95.4 fps, frame 9.9 ms, GPU 4.9 ms |
| Low, driving (first night, hot, uncontrolled) | 60 (the cap) | 115 fps |

Two effects, not one. The cap is gone, and the same frame costs about 60 per cent of the GPU time. The WebView's page is composited by the app's own HWUI path; in Chrome the page shares the GPU with Chrome's GPU process, whose compositor threads were 450 to 1100 ms busy per second in these runs (`CompositorGpuThread`, `CrGpuMain`). The WebView's canvas is slightly larger (880 x 1166 against 880 x 1117, because Chrome's toolbar takes a strip), so the difference is not resolution.

On this phone at its sustained clocks, the wrapper at High is at 60 and at Medium near 100: the owner's target ("a solid 60 and occasional 120 at High") is met for 60 by the wrapper alone, and 120 is a Medium or Low thing until the GPU work in section 5 lands.

The wrapper also gives what the web cannot: `PowerManager.getThermalHeadroom` and thermal status callbacks for the governor (section 1, point 1), `setSustainedPerformanceMode` where the device supports it (this one does not), immersive fullscreen without a gesture, and a home-screen icon that is not a Chrome shortcut. Cost: a Play listing, an APK signing key, and WebView's compositor path (no hardware overlays by default), which costs some GPU-process time; the controlled run quantifies it.

What it is not: a native port. Mira's whole bundle runs unchanged from the production URL or from bundled assets; the shell is a dozen lines of glue. A PWA or TWA does not help because both are Chrome.

**The concept build on the phone this morning.** After the owner accepted the direction, the probe became an app: package `cc.mira.app`, label "Mira", the game's icon, the web build carried inside the package (52 MB, untrimmed) and served by `WebViewAssetLoader` as `https://beta.mira.cc/` itself, so the page keeps the site's origin and its room socket is same-origin (sockets are not intercepted and reach the real server; the first attempt used the loader's default package origin and the beta's server refused the handshake with 403, which `src/net/Connection.ts` now also allows for with a build-time `VITE_SERVER_URL` should an app ever need a foreign origin), a `MiraNative` bridge for thermal status, headroom, display rate and Game Mode, a `mira:thermal` event to the page, and a game declaration (`appCategory="game"`, `game_mode_config.xml`) so Game Mode and Samsung's Game Booster offer a performance profile. `tools/android-webview/build.sh` builds both halves. It is installed on the Fold8 and opens from the launcher without the laptop. Still a debug build: no release key, web debugging on, assets untrimmed (README lists what a listing needs).

Controlled comparison of the app against Chrome on the final build (`w-app.jsonl`, alpine-drive, cooled, two rounds ABBA, four blocks per cell, all at thermal status 2):

| Level | Chrome tab | Mira app |
|---|---|---|
| High | 37.0 fps, frame 27.5 ms, GPU 18.7 ms | 62.2 fps, frame 15.5 ms, GPU 11.1 ms |
| Medium | 57.9 fps (the cap), GPU 7.9 ms | 102.5 fps, frame 8.8 ms, GPU 4.5 ms |

Same result as the probe within a frame a second, so the bundled build, the bridge and the game declaration cost nothing. One difference the rows record: at the same thermal status the system gave the app a GPU cap of 826 MHz and a prime-core cap of 1267 MHz, where Chrome got 461 and 1498. The phone runs Samsung's Game Optimizing Service (`com.samsung.android.game.gos`), which manages apps declared as games with its own clock policy; the earlier probe, not declared as a game, got Chrome's caps and the same frame rates, so on this phone the policy neither helped nor hurt the result. It is worth knowing before reading any app-against-browser GPU time as an engine difference: the 60 per cent figure is from the undeclared probe at equal caps (`w-wv-cool.jsonl`), and it holds.

Sustained performance mode: not supported on this device (`isSustainedPerformanceModeSupported` false, from the app's log), so `w-app-sustained.jsonl` is a repeat of the app row with a fresh process per load. Game Mode performance (`w-app-gamemode.jsonl`, set with `cmd game mode performance`, confirmed by the app's `gameMode=2` log line): no measurable change. Round 0 of both runs matched the plain app (62 fps High, 97 Medium, GPU cap 726 to 826 MHz); round 1 of both fell to 47 to 51 at High and 85 at Medium with the GPU cap at 646 MHz, still at status 2. Two things to take from that: Game Mode performance is not a lever on this phone, and the clock policy the system applies to the declared game is less steady than the one Chrome gets (GPU cap 646 to 826 MHz and prime core 1267 to 2438 MHz across eight loads, against Chrome's fixed 461 and 1498), which the frame-time governor and the thermal hold are there to absorb.

### 7.3 Rendering from a worker

Chromium's source says a dedicated worker driving an OffscreenCanvas is not throttled. My bare-page test on this phone measured 60 in the worker too, so the display vote, not the throttle, held it there; whether a real WebGPU scene in a worker gets the panel to 120 is untested. The port is not small: the glass UI and input read the DOM, so the worker needs a message bridge for everything the renderer reads from the page. Estimate 2 to 6 weeks for the full move, 1 to 3 days for a decisive spike with Mira's real scene. It is the only route that could give 120 Hz in Chrome without a wrapper, and it also isolates frames from main-thread style work on every platform. Worth the spike; not worth the port until the spike shows 120.

### 7.4 Engines and native hosts

Nothing on the list delivers browser WebGPU, native Android Vulkan and an HTML interface from one codebase (details in the research notes):

- **react-native-webgpu** (0.27.1, Dawn, active): three.js with TSL runs on it, but Hermes has no JIT and its WebAssembly is marked not production-ready, so Rapier would need a native binding and all of Mira's JS would run interpreted. The HTML UI would live in a separate WebView anyway. It removes Chrome's IPC and nothing else.
- **Babylon.js plus Babylon Native:** the native side is a GL-first source preview; no HTML on native.
- **Bevy, raw wgpu:** total Rust rewrite; browser WebGPU is experimental in Bevy.
- **Filament, Godot:** no browser WebGPU. **Unity:** WebGPU opt-in and young on the web, C# rewrite.
- **PlayCanvas:** web only; gains nothing on Android over three.js.

The GPU problem is also the same in every engine: the post chain runs the same passes through the same Vulkan driver on the same tile-based GPU. The fixes are techniques inside three.js r187 (section 5): one scene pass instead of two, temporal upscaling (TAAU and FSR1 shipped in r184) in place of pixel ratio 2 with 4x MSAA at Cinematic, fewer bloom mips, rg11b10 HDR targets (99.8 per cent of Qualcomm Android WebGPU reports), transient attachments (r187 uses them automatically when Chrome exposes them).

### 7.5 Rust physics: native, SIMD, or leave it

The owner asked for Rapier "compiled in native code" in the Android build. The measured case against it, then what native could still buy.

- **What physics costs now.** In the controlled rows the physics step is 1.3 ms a frame at High and Medium with no bots, 2.2 to 2.7 ms with four live bots, on the throttled prime core. That is 5 to 10 per cent of a 27 ms High frame and under a sixth of a 16.7 ms Medium one. The GPU is 19 ms of the High frame. Making physics free would move High from 37 to about 39 fps in Chrome.
- **A native Rapier behind the WebView.** Rapier is Rust, so it compiles to an Android `.so` as readily as to wasm. But the game's physics loop is JavaScript: every step it writes inputs, reads every body's pose and contacts, and the terrain collider is built from heightfields the JS side generates. Across a JNI and `addJavascriptInterface` bridge that is a string-serialised round trip per call on the WebView's JS thread; the Chromium WebView has no shared-memory channel into page JavaScript. The marshalling alone would cost more than the 1.3 ms it replaces. The only honest native physics is a native game loop, which is the react-native-webgpu or full-port path of 7.4.
- **SIMD wasm**, the build target that does exist for the wasm Rapier: on the Mac the physics step went from 0.56 to 0.55 ms; on the phone (`w-simd.jsonl`, four live bots at Medium, stock against the SIMD build, cooled, ABBA, four blocks each) 2.1 ms against 2.1 ms, frame rate 55 against 54 within the live-bot scatter. Nothing.
- **Where native would matter:** on the audio thread (700 to 850 ms/s of CPU, section 6), if the DSP moved into a native engine behind an AudioWorklet SharedArrayBuffer ring; and in the terrain workers, which already run in wasm. Neither is a frame-time lever; both are heat.

Verdict: leave Rapier as wasm, consider the SIMD build only if the phone shows a difference, and spend native effort on the shell's thermal and display control, which is where it measurably paid.

### 7.6 iPhone: would an App Store wrapper do the same?

Research only (no iPhone in the room tonight); sources are in the notes. Short answer: no, not today, and not through anything App Review allows.

- **Safari holds requestAnimationFrame at 60 Hz on ProMotion iPhones by default.** WebKit's `PreferPageRenderingUpdatesNear60FPSEnabled` defaults on for every platform but visionOS; WebKit engineers confirmed on iOS 18 and iOS 26 that pages, home-screen web apps included, stay at 60 unless the player flips Settings, Apps, Safari, Advanced, Feature Flags, "Prefer Page Rendering Updates near 60fps". Scrolling and compositor animations run at 120; rAF does not.
- **WKWebView has no public way past it.** There is no `setRequestedFrameRate` analogue. The bug asking for one (WebKit 294338, filed June 2025) is still open with no decision. `CADisableMinimumFrameDurationOnPhone` covers native CADisplayLink, not the web view. One wallet app reached 120 Hz rAF on an iPhone 17 Pro Max by flipping the preference through private `WKPreferences` SPI; a Capacitor plugin author reports the same trick ignored on iOS 26.5. Either way it is SPI, which guideline 2.5.1 forbids, so it is not a product path.
- **WebGPU is on by default from iOS 26 in Safari and in WKWebView alike** (a build-time constant, not a Safari feature flag), with one real-device report of adapter and device creation inside a WKWebView on iOS 26.1. Below iOS 26 there is no `navigator.gpu`.
- **No evidence of a GPU saving.** Nobody has published a Safari against WKWebView frame-time comparison for a full-screen canvas; both run WebKit's GPU process. Expect parity, not Android's 40 per cent.
- **App Review.** A single HTML5 game bundled in the binary is judged under 4.2 (more than a repackaged website, lasting value) and 2.5.2 (no downloaded code that adds features), not under 4.7's catalogue rules; loading the game from a server is tolerated only if it does not change functionality, so bundle it. 2.5.6 requires WebKit; the EU alternative-engine entitlements are for browsers only and exclude embedded content.

So an iOS app of Mira is a distribution and offline story (icon, store presence, bundled assets, the same shell pattern as Android with a `WKScriptMessageHandler` for thermal state via `ProcessInfo.thermalState`), not a frame-rate one. The frame-rate route on iPhone is the same as everywhere: cheaper frames (section 5). If Apple resolves 294338, the shell is where the one-line fix would go.

## 8. The interface's total cost

The owner asked what the optimized interface costs in total, with everything off as the floor. `noUI` hides the whole shell (every HUD element, stick, chat, notices), `backdrop` removes the glass blur filters, `cssAnims` stops the interface's CSS animations. Cooled run `w-ui-cool.jsonl`, alpine-drive, two rounds, each toggled against base within the load, all blocks at the status 2 caps:

| | High: fps, frame ms, main ms/s (on, off) | Medium: fps, main ms/s (on, off) |
|---|---|---|
| whole interface (`noUI`) | 36 to 38 fps; 27.8 to 26.4 ms; 654 to 661 | 60 and 60 (cap); 712 to 775 |
| glass backdrop filters | 36 to 36; 28.4 to 27.8; 625 to 655 | 57 to 59; 767 to 770 |
| CSS animations | 36 to 36; 28.3 to 28.3; 646 to 621 | 60 to 58; 745 to 811 |

On this branch the entire interface costs about 1.4 ms a frame at High (two frames a second) and nothing measurable at Medium, where the frame sits on the cap either way. The main-thread busy time does not move when the interface goes away, so what is left of its cost is compositor and GPU work (the glass layers are composited every frame), not script or style. On the beta the same toggle was worth about 10 fps at High on the first night, hot and uncontrolled; the gap between those two numbers is section 9's work.

What remains in play, from the DOM counts in each row: about 890 elements (20,800 on the beta), of which the HUD, sticks and nameplates are live; the 34 remaining root-anchored `:has()` rules are lobby and menu states that do not change during a drive.

## 9. Changes on this branch

All uncommitted on `perf/fold-frame-rate`; typecheck and the unit suite pass (section 9.1).

**Interface, in play**
- Closed panels leave the document. The world inspector is replaced by a comment placeholder while closed and put back on open (`Inspector.ts`); the Tweakpane is disposed on hide and rebuilt on show (`ParamPanel.ts`, folders come back closed). 20,818 elements in play become about 890.
- Per-frame DOM writes only on change: `liveText.ts` (text nodes), an `assign` helper in `Shell.update`, guards in TouchControls, RaceHud, VehicleNameplates, Minimap, AccessoryControls, ContextHelp, PerformancePanel, MatchHud, Scoreboard, Daydream, FpsMeter, FocusHud, NameTags, flashCounter. A same-value attribute or text write still invalidates style; these stop it.
- Minimap turn goes straight onto the canvases and a ring element instead of two custom properties on the shell.
- Root-anchored `:has()` rules: 57 to 34. The inspector's state is a `has-inspector` class the inspector writes; pause, report, chat row, toast and match announcement rules use sibling combinators on classes that already exist; the bottom stack sets `has-bottom-notice` from a MutationObserver; exit confirm, round end and chat hidden get classes from their writers (`noticeFlags.ts`). The 34 left are lobby and menu states that do not flip during play.
- Lobby settings can borrow the Glass group from the inspector while it is parked (`LobbySettings.gameInspector`).

**Audio**
- Mute mutes everything, not only the music gain (`src/audio/index.ts`, earlier in the night).
- `automationRate = 'k-rate'` on every oscillator and filter param the frame loop glides and on the slow LFO targets in the score (`kRate.ts`; Engine, WorldAudio, weatherWind, submerge filter, ScoreSynth). Gains with audio-rate modulators stay a-rate. Offline, one engine voice goes from 5.8 to 3.0 ms per second of audio.
- `audio.sampleRate` setting (0 takes the device rate; 32000 is the candidate for phones), read when the context is made and kept in localStorage so it survives the reload it needs (the first phone comparison ran without the persistence and measured 48 kHz against 48 kHz; section 6.1 has the rerun).

**Thermal-aware governor**
- `src/core/thermal.ts`: the host's thermal status and headroom, from the shell's `MiraNative` bridge and its `mira:thermal` events; null in a plain browser.
- `QualityGovernor.noteThermal` (`src/core/quality.ts`): at status 2 and above no level climbs, whatever the frame times say; each step up to or past status 3 drops one level at once; recovery is the frame-time rules' own climb waits once the status falls below 2; a hand-pinned level is never moved. Setting `gfx.thermalGuard` (Graphics, default on). Reason `thermal` in the diagnostics. Tests in `tests/core/thermal-governor.test.ts`.
- Why those thresholds: on this phone status 2 is where the GPU cap falls to 461 MHz and stays, and status 3 is where it swings between 191 and 578 MHz; frame-time evidence arrives a window or two after each, and every climb attempted while warm heats the phone further.

**Network**
- `src/net/Connection.ts`: `VITE_SERVER_URL` names the room server in production builds too, for pages that are not served by the room server (the Android app's bundled build).

**Tools**
- `tools/device-bench.mjs`: the controlled benchmark (section 2.2); `--webview-extras` for intent extras.
- `tools/android-webview/`: the Android app (section 7.2): bundled build, bridge, game declaration, `build.sh`.

**Tests**
- Browser tests updated for the parked inspector (`tests/ui/*.mjs`: a closed inspector is absent, not hidden).

### 9.1 Validation

- `tsc --noEmit`: clean after every change tonight.
- Unit suite (`vitest run`): one run mid-evening had 1 failing (`server-url.test.ts`, which I had made wrong by letting a plain `ws://` setting win on an HTTPS page; fixed, and a case for a packaged build's `wss://` added); the final run is below.
- Browser tests (`tests/ui/*.mjs`): the Chrome halves of inspector, sidebar, lobby settings, cursor panels, toggle clarity, chat composer, saved worlds, interface mode and handling presets pass; the WebKit halves fail to launch because Playwright's WebKit is not installed on this machine (the same failure on the beta checkout; installing it is a download I did not start without asking).
- Minimap ring: screenshot compared against the beta at the same pose, same picture.
- The Android app, driven over its DevTools socket after the queue freed the phone (`scratchpad/fold/app-check.mjs`): the bundled build opens from the launcher with no laptop attached, the lobby renders from the package, a planet entered with the rig's parameters reports `playing`, `connected` and `isHost` against the beta's room server, WebGPU as the backend, the audio context running at 48 kHz, `MiraNative` present with thermal status 2, headroom 0.96, the display at 120 Hz and Game Mode standard, 917 DOM elements, and the app's log shows the 120 Hz mode held. No `mira:thermal` event arrived in the five seconds watched because the status did not change in them; the listener path is the same `evaluateJavascript` call the log line comes from. Screenshots of the lobby and of play are in the scratchpad (`mira-app.png`, `mira-app2.png`).
- Unit suite, final run after every change: 462 files, 3773 passing, 1 skipped.

## 10. What to do next

In the order I would do it, with what each buys on this phone at its sustained clocks:

1. **Review and land this branch** (section 9): the beta's High goes from 30 to 37 fps and Medium from 33 to 60 in Chrome with no picture change. One day of review; the browser suite's WebKit halves need Playwright's WebKit installed to run.
2. **Decide the Android app** (section 7.2): the owner has accepted the direction. The build on the phone is the concept; a release needs a signing key, a Play listing, trimmed assets (52 MB of web files, half of them fonts and images that could be fetched), web debugging off, and a policy for updates (a thin shell that fetches a pinned build, with the bundled one as the offline fallback, is my recommendation). About a week to a store-ready build, most of it listing and signing work rather than code. Chrome stays the fallback for everyone else.
3. **Phone-class High at pixel ratio 1** (section 5): the one preset change that puts High at 60 in the app and near it in Chrome, keeping bloom, heat and flare. A morning's work plus a rig run to confirm.
4. **Watch the thermal governor in the wild** (section 9): it is on by default in the app and inert in browsers. The thresholds are this phone's; a second device would say whether status 2 is the right hold point everywhere. Logging the status into the performance history would make that a report, not a guess.
5. **GPU work for 120 at High** (section 5): temporal upscaling, one scene pass, fewer bloom mips, rg11b10 targets. One to two weeks, measured with the rig step by step; it is also what every other platform, iPhone included, needs.
6. **Audio proposals 3 to 8** (section 6.2): one AudioWorklet for the remote engine voices, the flattened hall, idle voices unplugged. Heat and battery, not frames; a few days.
7. **Worker rendering spike** (section 7.3): one to three days to learn whether Chrome would give 120 Hz to a worker-driven WebGPU scene. Only matters if the app is not shipped.
8. **iPhone** (section 7.6): a WKWebView shell is a distribution choice, not a frame-rate one; build it when a store presence is wanted, and watch WebKit bug 294338.

Not recommended: a native Rapier (section 7.5), an engine change (section 7.4), Cinematic on any phone (section 1).
