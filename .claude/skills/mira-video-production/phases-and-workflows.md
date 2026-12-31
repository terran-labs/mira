# Phases, Format Blueprints, and Worked Walkthrough

This guide details every discrete phase from initial idea to final 4K delivery, gives ready-to-use format blueprints, and walks through a complete concrete example ("let's shoot a video on the new Yeti tribe").

## Format Blueprints and Flagship House Styles

Pick the format and house style in Phase 0 based on the owner's goal. Every flagship video follows the **Standard Mira Opening**: open with **1 to 3 fast-cut viral hooks (0 to 4.5 s)**, then transition cleanly into either of Mira's **two flagship house styles**:
- **House Style 1, Music Video:** driven by an ElevenLabs track in our `LANES.md` home sound (dreamy indie-electronic or moody alternative electronic) with beat-synced cuts and lyrics/captions.
- **House Style 2, Dramatic Narrated Documentary:** opens with the owner's resonant movie-trailer *"In a world..."* voice over dramatic spectacle, then pivots cleanly into warm, dry comedic nature-documentary narration over an instrumental score and world SFX.

A single theme can spawn both a punchy 15 to 45 s vertical spin-off reel and a flagship 60 to 120 s cut from the same scouted scenes.

| Format | Target Length | Aspect & FPS | Audio Spine | Best For |
|---|---|---|---|---|
| **A. Viral Social Reel** | 15 to 45 s | Native `9:16` (`2160x3840` master + `1080x1920` share), 30 fps | 1 to 3 fast-cut hooks (0 to 4.5 s) + punchy music/ambient bed + optional 1 to 3 crisp narration or caption lines + world SFX | Scroll-stopping Reels, Shorts, TikToks, holiday drops, creature or ritual spotlights |
| **B. Dramatic Narrated Documentary** | 60 to 120 s | `16:9` (`3840x2160`) + `9:16` (`2160x3840`), 24 or 30 fps | 1 to 3 fast-cut hooks (0 to 4.5 s) + owner *"In a world..."* trailer intro pivoting into dry comedic nature-doc VO + ElevenLabs instrumental + Mira SFX | Whale sharks, Yeti tribe solstice rituals, underground gecko raves, biome expeditions |
| **C. Flagship Music Video** | 90 to 150 s | `16:9` (`3840x2160`) + `9:16` (`2160x3840`), 24 or 30 fps | 1 to 3 fast-cut hooks or 12 s cold open + ElevenLabs vocal track (`LANES.md` home sound) + beat-synced Signal titles | Weekly multi-feature recaps ("Four weeks in"), festive or theme music videos |

## Phase-by-Phase Execution Playbook

Every Video Director subthread initializes its Vorteo checklist with these 8 milestones (using clean IDs like `<slug>-intake`, `<slug>-script`, `<slug>-audio`, `<slug>-scout`, `<slug>-previews`, `<slug>-rough`, `<slug>-master`, `<slug>-deliver`).

### Phase 0: Intake, Reality Scout, and Pitch
1. **Verify reality in code and git first.** Before pitching a single shot, inspect what is actually live on `https://beta.mira.cc/` vs unmerged branches vs planned issues. Check animations, interactions, lighting, and creature/vehicle behaviors directly in source.
2. **Spot game gaps immediately.** If the subject lacks a key cinematic behavior (e.g., an animal interaction, a visual artifact, or a particle bug), note it up front and offer to sync/file it with the Pico Factory before filming.
3. **Pitch 2 to 3 distinct creative concepts on a Question Card (`audience: "owner"`):**
   - Give each option a concrete 0 to 2 s hook, target format/length, audio approach (owner VO vs pure music vs vocal track), and honest pros/cons.
   - Recommend the strongest option first.

### Phase 1: Creative Brief, Hook, and Script Lock
1. **Design the 0 to 2 s visual hook first.** On social feeds, frame 1 must immediately answer "why should I keep watching?" (motion, scale, light, charm, or surprise).
2. **Write the shot-by-beat blueprint:**
   - Timestamped visual beats (typically 3 to 5 beats for a Viral Reel, 6 to 8 beats for a Mini Nature Doc).
   - For narrated docs: write a clean **Teleprompter Read** (approx. 1.9 to 2.1 spoken words per second, leaving 2 to 5 s pauses for pure camera/world breathing room!). Blend prestige nature-doc wonder with light winks and dry deadpan humor. Zero AI-slop clichés, zero forced puns, zero em/en dashes.
   - Save in `$MIRA_MEDIA/projects/<slug>/script/<slug>-draft-1.md`.
3. **Gate:** Open Question Card for script approval (or revise cleanly in 1 round until locked).

### Phase 2: Audio and Music Lock
1. **Check `tools/cinema-edit/briefs/LANES.md` before generating.**
   - **Home sound:** dreamy indie-electronic, moody alternative electronic, or warm analog expedition instrumentals (for nature docs).
   - **Permanently banned:** synth-pop, glossy 80s synth anthems, big-room EDM, melodic euphoric trance, raw sawtooth synth.
   - Describe musical traits only; never name real artists, songs, or labels in ElevenLabs briefs.
2. **Generate 2 to 3 distinct musical candidates** (saved under `$MIRA_MEDIA/projects/<slug>/music/`).
3. **Owner audition card:** Attach the `.wav` / `.mp3` clips directly to `update_questions` choice `media` so the owner listens and picks in one click.
4. **If owner-narrated:** once Script Draft is locked, remind the owner he can drop a Voice Memo or mic take anytime; continue scouting and fast preview captures in parallel while waiting so zero time is wasted!

### Phase 3: World Scout and Technical Prep
1. **Pin exact target build SHA** (latest live beta `origin/release/beta-xxxx`, or an approved feature branch if filming a preview of unreleased work).
2. **Compute exact world coordinates and local solar lighting:**
   - Use true local solar noon/golden-hour math (`localHour = wrapHour(timeOfDay + 24 * x / 2048)` on 2048 m worlds) so lighting is exact on the first capture.
   - Verify every scene's live engine hooks (`window.mira`, `s.bots.vehicles`, creature pose/interaction APIs, terrain height, water/snow depth) in git source before writing the capture script.
3. **Sync blockers with Pico Factory:** message the Factory coordinator if any bug or missing interaction blocks an authentic shot, and record the issue number.

### Phase 4: Fast Preview Capture and Visual QC (Nexus)
1. **Write one self-contained deterministic capture script** (`$MIRA_MEDIA/projects/<slug>/v1-previews/capture-nexus.mjs`) at fast preview resolution (`1280x720` for 16:9 or `720x1280` for 9:16, 24 or 30 fps) with preroll settling before frame 0 and `capture.end()` cleanly between scenes.
2. **Run strictly on Nexus** (`nexus-queue.py`, `normal` priority, `--limit <= 1150`).
3. **Mandatory Director Visual QC (NEVER SKIP):**
   - Pull frames and render an 8-tile contact sheet for every scene.
   - Open every contact sheet with `read_file` and check: composition, subject size, lighting, motion readability, zero watermarks, zero start-up glitches, zero terrain clipping, zero empty frames.
   - Fix and re-shoot any weak scene on Nexus immediately before assembling the rough cut!
4. **Shot Iteration Questions Always Carry Reference Photos:**
   - Whenever iterating on shots with the owner (lighting time of day, weather intensity, framing angles, color mood, or look-dev), **never ask text-only questions**.
   - Render real settled reference stills on Nexus for every option (e.g., 1 to 2 key moments per lighting mood in one quick ~30 s pass), inspect them with `read_file`, and attach each option's images directly via `update_questions` option `media: [{ path, caption }]`.

### Phase 5: Score-Synced Rough Cut and Picture Lock
1. **Render the Episode 1-style closing card** (or format-appropriate end title) over live serene in-engine closing footage. Never use a flat solid slate.
2. **Assemble the rough cut** synced to the approved music track. **For every narrated first-draft preview, NEVER use robotic TTS (such as `macOS say`) over music.** Keep the approved soundtrack **100% pure and unducked (`-14 LUFS`)** and burn in crisp, clean smoked-glass closed captions (`.ass`) displaying the exact proposed narration lines in time with the cut so the owner feels the full music, visuals, and script cadence cleanly before recording his real Voice Memo. Fade music cleanly and render a **12-tile QC storyboard**.
3. **Inspect the 12-tile storyboard with `read_file`** to catch any cross-scene mismatch, watermark, or framing flaw.
4. **Gate:** Publish the storyboard via `publish_artifact` (`kind: "image"`), encode a lightweight **fast-streaming preview copy** (`720p`, ~5 to 7 MB, `-crf 25 -maxrate 1100k -bufsize 2200k`, `aac 96k`, `+faststart`), and open an owner Question Card (`audience: "owner"`) attaching the fast-streaming `.mp4` and storyboard directly to option `media` while clearly listing both the fast-streaming preview and full-quality download paths. Iterate on any owner creative notes cleanly until **Picture Lock**.

### Phase 6: 4K Mastering and Native Vertical Framing
1. **Re-capture locked scenes at native 4K on Nexus:**
   - Dual-delivery films (wide + vertical): use open-gate `3840x2880` (`openGate`) or dedicated native `3840x2160` (16:9) + `2160x3840` (9:16) passes where vertical framing needs closer camera distance or adjusted horizon/subject placement.
   - Social-only reels: native `2160x3840` (9:16) with 2x jittered AA or multi-subframe motion blur where appropriate.
2. **Render zero-flash 4K titles:** use `tools/cinema-titles` (`origin/fix/589-4k-title-flash`, which forces `K=1` and awaits iframe 2x rAF at `>= 2160px`), keeping portrait credits lowered cleanly (`y = 0.94`).
3. **Verify zero frame-to-frame flashing** and inspect contact sheets of every 4K master clip.

### Phase 7: Final Broadcast Audio Mix, QC, and Delivery
1. **Audio finishing:** clean owner narration (80 Hz high-pass, gentle de-ess, 3:1 vocal compressor, subtle room polish), align exact cut timings to spoken cadence, layer real Mira SFX, duck music cleanly under speech, and master to **`-14 LUFS` integrated / `-2.0 dBTP` true peak**.
2. **Deliver complete export bundle** in `$MIRA_MEDIA/projects/<slug>/deliverables/`:
   - `*-4k-wide.mp4` (`3840x2160`, if wide format)
   - `*-4k-vertical.mp4` (`2160x3840`, native portrait)
   - `*-1080p-wide.mp4` and/or `*-1080p-vertical.mp4` (fast share copies, `+faststart`, `yuv420p`)
3. **Final Visual QC:** inspect contact sheets of every final exported file (checking titles, RGB screen blends, credits placement, fade-ins/outs).
4. **Gate:** Open Final Lock Question Card with playable links and QC storyboard. Upon owner approval, mark checklist complete, journal the final deliverables, and archive the video subthread cleanly.

---

## Worked Example: "Let's Shoot a Video on the New Yeti Tribe"

Here is how the skill executes the moment the owner says: *"Let's shoot a video on the new Yeti tribe."*

1. **Phase 0 (Intake and Subthread Kickoff):**
   - Coordinator spawns a dedicated subthread `Mira :: Video - Yeti Tribe` in the same workspace (`$MIRA_MEDIA/projects/yeti-tribe/`).
   - Subthread immediately inspects live beta for the Yeti camp (solid Yeti camp, animated Yetis, baby Yetis, campfire lighting, aurora/snow weather, vehicles like Hovercraft/Buggy/Omega visiting, Rey interactions).
   - Subthread opens a Question Card pitching 3 concrete options:
     - **Option A (Recommended): 30 s Viral Social Reel ("Found the Secret Yeti Village")**, native 9:16, cold-open orbital sweep over snow crest revealing glowing firelit tents and dancing baby Yetis under aurora, punchy 3-line deadpan caption/narration hook, crisp Mira.cc sparkler or Episode 1 closing card.
     - **Option B: 90 s Mini Nature Documentary ("Field Notes: The Alpine Yeti Tribe")**, 16:9 + 9:16, owner Attenborough-deadpan narration + warm analog acoustic score, tracking a lone explorer vehicle arriving at dusk, observing family warmth, campfire dance, sleds/tents, and snow-storm coziness.
     - **Option C: Both from one shared scout** (shoot the 30 s viral vertical reel first in 1 day, then expand into the 90 s documentary with owner VO).
2. **Phase 1 (Script and Hook):**
   - Hook (0:00 to 0:02): Low snow-dust glide cresting a moonlit ridge straight onto a warm firelit Yeti village with four baby Yetis mid-dance and emerald aurora pulsing overhead.
   - Beat 2 (0:02 to 0:10): Intimate 90-degree orbital pass around the crackling stone campfire, capturing firelight on knit sweaters, cozy parent-and-baby gestures, and warm tent interiors.
   - Beat 3 (0:10 to 0:20): Playful human-meets-Yeti moment (Rey waving by the fire or a Buggy coasting quietly up with headlights dimming in respect).
   - Beat 4 (0:20 to 0:30): Slow aerial crane pull-back revealing the entire glowing village nestled beneath jagged peaks and full aurora, transitioning seamlessly into the Episode 1-style `MIRA / Mira.cc` closing card.
3. **Phase 2 (Audio):** Generate 2 acoustic-ambient winter/expedition instrumental beds (no cheesy jingles, no synth-pop), layer real crackling fire + soft mountain wind + Yeti warmth, audition on Question Card.
4. **Phase 3 (Scout):** Read exact Yeti camp placement, firelight radius, `starlightNight` / aurora parameters, and animation cycles directly from live beta source so the campfire flickers organically and every Yeti is mid-life on frame 0.
5. **Phase 4 to 7 (Nexus Previews -> Rough Cut -> 4K Native Vertical/Wide -> Final Lock):** Capture fast 720x1280 / 1280x720 previews on Nexus in ~60 s, visually QC every frame (no floating feet, no stiff neck joins, warm firelight bounce on snow, zero watermarks), deliver playable rough cut on Question Card, then master 4K (`2160x3840` + `3840x2160`) with zero-flash titles and `-14 LUFS` mix!
