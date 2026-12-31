# Technical Capture, Titles, and Post-Production Runbook

Battle-tested commands, verified in-engine APIs, and exact `ffmpeg` pipelines for fast, zero-defect Mira video production.

## 1. Nexus WebGPU Capture Discipline (`#1050`)

Host Mac `tools/heavy.sh` refuses all browser captures to keep the owner's Mac responsive. Run every 3D capture on **Nexus**:

1. **Upload script to an isolated Nexus folder** (never collide with another video thread):
   ```sh
   ssh nexus 'mkdir -p ~/video-<slug>.noindex'
   scp /Users/vtn/dev/Mira-media/projects/<slug>/v1-previews/capture.mjs nexus:~/video-<slug>.noindex/capture.mjs
   ```
2. **Queue and wait at `normal` priority** (`--limit <= 1150` starts immediately without waiting for overnight windows; suffix `-wake` ensures automatic completion notice):
   ```sh
   ssh nexus 'JOB=$(python3 ~/mira-runner/nexus-queue.py add --here --by <agent-id> capture <beta-sha> <slug>-v1-wake --limit 1100 -- "node /Volumes/steward-users/aubrey/video-<slug>.noindex/capture.mjs") && echo "JOB=$JOB" && python3 ~/mira-runner/nexus-queue.py wait "$JOB"'
   ```
3. **Playwright import inside external Nexus scripts:**
   Always load `playwright-core` from the checked-out worktree's `package.json`, never a bare ESM import:
   ```js
   import { createRequire } from 'node:module'
   import { join } from 'node:path'
   const require = createRequire(join(process.cwd(), 'package.json'))
   const { chromium } = require('playwright-core')
   ```
4. **WebGPU launch flags on Nexus:**
   `channel: 'chrome'`, `headless: true`, args: `['--enable-unsafe-webgpu', '--enable-gpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-renderer-backgrounding', '--disable-background-timer-throttling']`.
5. **Verify `rc=0`, `errors=0`, and `strays from this job: 0`** in the job output before pulling frames.
6. **Pull frames cleanly over tar pipe:**
   ```sh
   ssh nexus 'tar -C /Volumes/steward-users/aubrey/mira-out/<slug>-v1-wake/frames -cf - .' | tar -C /Users/vtn/dev/Mira-media/projects/<slug>/v1-previews/frames -xf -
   ```

## 2. Verified In-Engine Capture APIs

Always verify exact method signatures against the target beta SHA before writing a capture script (`git -C /Users/vtn/dev/Syn3h show <sha>:src/...`). Key stable patterns:

- **Multi-scene deterministic stepping:** call `if (game.capturing) capture.end()` before every `await capture.begin({ epochMs, seed })`, and call `capture.end()` in `finally`.
- **Clean scene entry:** open `?planet=<id>&seed=<n>&autoplay=1&daydream=0&gfx=4&capture=1&channel=beta&room=<unique>`, wait for `window.mira?.shell.playing && !window.mira.shell.transitioning && window.miraNet?.connected && window.mira.game.tick > 30`, set `params.set('sun.dayLength', 0)` and `params.set('bots.tagBeams', false)`, wait for terrain/pipelines/materializing to clear, and run preroll settle ticks before frame 0.
- **Exact local solar hour and reflection warmup (`src/world/sky/skyMath.ts`, `src/world/sky/SkyEnvironmentMap.ts`):**
  On 2048 m worlds (`sun.spatialScale = 1`):
  ```js
  const localTod = (x, desiredLocalHour = 12.0) => (((desiredLocalHour - 24 * x / 2048) % 24) + 24) % 24
  ```
  Use `12.0` for blazing high noon, `9.5` to `10.5` for angled sunlit rays, and golden-hour elevation checks for dawn/dusk. **Always settle `SkyEnvironmentMap` before frame 0:** position the camera at its exact Frame 0 pose *first*, then call `setLocalHour(...)` (which invalidates reflections at the actual shot longitude), and step until `game.scene.userData.skyEnvironment.captures` advances plus at least `10` extra frames so all 4 progressive PMREM roughness mips (`LOD 0` to `LOD 3`) finish before frame `0000`. Skipping this leaves a stale daytime cubemap from spawn that flashes water and matte subjects bright white across frames `0000` to `0003`.
- **Heading convention:** `0 = -Z`, `+PI/2 = -X`, `PI = +Z`, `-PI/2 = +X`; forward vector is `(-sin(h), 0, -cos(h))`. To face direction `(dx, dz)`, use `Math.atan2(-dx, -dz)`.
- **Cinematic camera:**
  ```js
  camera.clearCinematicPose()
  camera.setCinematicPose(eye, target, fov)
  game.camera.position.copy(eye)
  game.camera.fov = fov
  game.camera.lookAt(target)
  game.camera.updateProjectionMatrix()
  ```
- **Bots and vehicles:**
  - `s.swapVehicle(kind, config)` (wait 4 to 6 step ticks before teleporting so materialize finishes!).
  - Live bot vehicles array is `s.bots.vehicles` (`readonly Vehicle[]`, each has `.body`, `.teleport`, `.object`).
  - `s.bots.choreo?.play(...)` places bots cleanly at setup.
- **Whale sharks (`#1150`):**
  - `s.whaleSharks.encounterPose(fi, mi, {})` returns exact live `{ x, y, z, heading, vx, vy, vz }` including active greeting/tow/breach state.
  - `s.whaleSharks.triggerGreeting(fi, mi)` triggers live `approach -> greet -> turnaround -> invite`.
  - `s.whaleSharks.interactionState()` reports `{ stage, family, member, inviting, towing, breaching, speed, nod, tailFlick, inviteGlow }`.
  - `window.miraNet.bungee.launch([dx, dy, dz])` fires an exact world-direction grapple (bypasses manual `LIFT`); `window.miraNet.bungee.letGo('released')` detaches cleanly between scenes.
- **Standard cinema CLI (`tools/cinema.mjs`):** for existing declarative JSON scenes (`--scene`, `--open-gate`, `--film`, `--draft`, `--subframes`), prefer `tools/cinema.mjs` when its rig/spline/replay features fit the shot.

## 3. Mandatory Visual QC Contact Sheets

Generate and read with `read_file` for EVERY scene and EVERY assembled cut:

- **8-tile scene sheet (4x2):**
  ```sh
  ffmpeg -y -loglevel error -framerate 24 -i frames/<scene>/%04d.jpg \
    -vf "select='not(mod(n,35))',scale=480:270,tile=4x2:margin=4:padding=4:color=0x111111" \
    -frames:v 1 qc/<scene>.jpg
  ```
- **12-tile cut storyboard (4x3):** extract 12 key timestamps spanning every beat + closing card and tile into `qc/<slug>-storyboard.png`, then inspect every single tile with `read_file`.

## 4. Episode 1-Style Zero-Flash Titles and RGB Compositing

- **Title engine:** use `tools/cinema-titles` from `origin/fix/589-4k-title-flash` (forces `K=1` + iframe 2x rAF at `>= 2160px`, eliminating 4K label flashing). Keep a clean worktree under `/Users/vtn/dev/Syn3h-wt/cinema-titles-589` (never create worktrees in `/tmp/`, per `docs/1063-worktrees-not-in-tmp`).
- **Closing card JSON (`mode: "titles"`, `opening: false`):** set `end.in`, `end.out`, `end.close`, `end.small: "Mira.cc · Free · In your browser · No install · Captured in-engine"`, `end.credit: "An Aubrey Falconer project"`, and `end.credits: { "9x16": { "y": 0.94 } }` for lowered portrait credits.
- **Screen-blending glowing title layers (e.g., sparklers) in `ffmpeg`:**
  ALWAYS convert both streams to RGB (`format=gbrp`) before `blend=all_mode=screen`, then back to `format=yuv420p` after. Never run `blend=all_mode=screen` in YUV (turns white/gold highlights neon magenta!):
  ```sh
  -filter_complex "[0:v]format=gbrp[bg];[1:v]format=gbrp[fg];[bg][fg]blend=all_mode=screen:all_opacity=1,format=yuv420p[out]"
  ```
- **RGBA ProRes/PNG alpha overlays:** use standard `overlay=x=<X>:y=<Y>:eof_action=pass:format=auto:enable='between(t,A,B)'`.

## 5. Audio Production and Broadcast Mix

- **Music generation:** read `tools/cinema-edit/briefs/LANES.md` first. Read ElevenLabs API key at runtime from macOS Keychain (`security find-generic-password -s mira-elevenlabs -a mira -w`) or `ELEVENLABS_API_KEY`; never print or commit keys. Archive every generated track + brief under `$MIRA_MEDIA/projects/<slug>/music/archive/`.
- **First-draft narrated previews (zero robotic TTS):** NEVER lay `macOS say` or robotic synthetic TTS over the music. Keep the ElevenLabs soundtrack 100% pure and unducked (`loudnorm=I=-14:TP=-2.0:LRA=11`) and burn in clean smoked-glass `.ass` closed captions (`ass=captions.ass`) showing the exact proposed narration lines in time with the cut.
- **Owner narration cleanup chain (`ffmpeg`, once real Voice Memo arrives):**
  ```sh
  highpass=f=80,acompressor=threshold=-18dB:ratio=3:attack=8:release=120:makeup=3,alimiter=limit=-2.0dB
  ```
- **Final broadcast loudness target:** normalize mixed stereo output (`48 kHz`, `AAC 192k` for share / `256k-320k` for 4K masters) to **`loudnorm=I=-14:TP=-2.0:LRA=11`**, ducking music `-8` to `-12 dB` cleanly beneath spoken lines with smooth attack/release.
- **Delivery encoding baseline (ALWAYS label fast-streaming previews vs full-quality downloads):**
  - **Fast-Streaming Preview Copy (REQUIRED for every video attached to owner Question Cards / inline reviews):** `720p` (`1280x720` wide or `720x1280` portrait), targeting **~5 to 7 MB** per 45 to 60 s clip so playback starts instantaneously on mobile/PWA:
    ```sh
    ffmpeg -y -i full.mp4 -vf "scale='if(gt(iw,ih),1280,720)':'if(gt(iw,ih),720,1280)':flags=lanczos" \
      -c:v libx264 -preset medium -crf 25 -maxrate 1100k -bufsize 2200k -pix_fmt yuv420p \
      -c:a aac -b:a 96k -ar 48000 -movflags +faststart preview-faststream.mp4
    ```
    Attach `preview-faststream.mp4` to `update_questions` option `media`, and clearly label both **Fast-Streaming Preview (~5 to 7 MB)** and **Full-Quality Download (1080p share / 4K master)** in your reply and card description.
  - **4K Master (16:9 or 9:16):** H.264 High (`-crf 15` to `16`, `-preset slow`, `-pix_fmt yuv420p`, BT.709 color tags, `-movflags +faststart`) or ProRes 422 HQ archive.
  - **1080p Full-Quality Share Copy:** H.264 High (`-crf 18`, `-preset medium`, `-pix_fmt yuv420p`, `-movflags +faststart`).
