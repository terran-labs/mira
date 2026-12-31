---
name: mira-video-production
description: End-to-end production system for Mira videos, from "let's shoot a video about X" to viral social reels, mini nature documentaries, and weekly update films. Covers the 8 discrete phases, multi-video subthread orchestration, camera and audio craft, benchmarks of what good looks like, Nexus WebGPU capture, zero-flash 4K titles, and visual QC gates.
---

# Mira Video Production

Turn any theme ("let's shoot a video on the new Yeti tribe", a biome showcase, a creature spotlight, or a weekly update) into a viral social reel or prestige nature-documentary video captured 100% in-engine from Mira.

## The Creative Bar

Every video aims for **viral social reel energy meets prestige nature documentary craft**:

- **Hook in the first 2 seconds (1 to 3 fast-cut viral hooks, 0 to 4.5 s):** open every flagship video with 1 to 3 kinetic, scroll-stopping micro-hooks before transitioning cleanly into the full documentary or music video (never a slow dark void, menu, or nervous idle).
- **Two flagship house styles:** (a) **Music Video** (`LANES.md` home sound, beat-synced spectacle) and (b) **Dramatic Narrated Documentary** (owner's resonant movie-trailer *"In a world..."* voice transitioning smoothly into dry, comedic nature-doc narration).
- **Living world with warmth and dry wit:** showcase Mira's whimsical, photorealistic planets, gentle and clever creatures, and playful vehicles. Zero violence, zero cringe, zero AI-slop voiceover.
- **Deliberate cinema camera:** sweeping orbital nature-doc arcs, aerial crane reveals, smooth C2/smoothstep pushes, and subject framing large enough to read cleanly on a phone.
- **Zero visual or audio defects:** zero version watermarks, zero start-up materialize beams or wobbles, zero label flashing, crisp RGB compositing, and broadcast `-14 LUFS` audio.

## Read This File First, Then Open What Your Phase Needs

All paths are in this folder.

| Need | Open |
|---|---|
| Step-by-step Phases 0 to 7, format blueprints, and worked Yeti Tribe walkthrough | [phases-and-workflows.md](phases-and-workflows.md) |
| Managing multiple concurrent videos as dedicated subthreads | [multi-video-orchestration.md](multi-video-orchestration.md) |
| What good looks like (proven Mira benchmarks, camera craft, and what must never ship) | [what-good-looks-like.md](what-good-looks-like.md) |
| Nexus WebGPU capture, live engine APIs, zero-flash 4K titles, ffmpeg, and audio mix | [technical-capture-and-post.md](technical-capture-and-post.md) |

Also read `.claude/skills/mira-art-style/SKILL.md` before judging visuals, `tools/cinema-edit/briefs/LANES.md` before generating music, and `AGENTS.md` for safety and machine-load rules.

## Multi-Video Subthread Architecture

The owner works on multiple videos at once. Keep productions isolated and fast:

- **Executive Producer (this coordinator thread):** owns portfolio priorities, spawns one dedicated **Video Director subthread** per video via `create_agent` (same Vorteo workspace; omit `workspaceId`), coordinates game-feature blockers with the Pico Factory, paces Nexus GPU jobs across videos, and archives finished video threads after owner lock.
- **Video Director (one subthread per video):** owns one video end to end inside its own folder (`$MIRA_MEDIA/projects/<slug>/` or `$MIRA_MEDIA/weeks/<week>/`), runs its 8-phase checklist, captures all frames on Nexus, visually inspects every contact sheet, and opens its own owner Question Cards (`audience: "owner"`) for creative decisions. Never proxy or re-ask a child thread's owner question from the coordinator.

Full briefs, quota-floor routing, and concurrency rules live in [multi-video-orchestration.md](multi-video-orchestration.md).

## The 8 Discrete Production Phases

Every video moves through these 8 phases in order. Never skip visual QC or jump to 4K before picture lock.

| Phase | Name | Key Outputs | Exit Gate |
|---|---|---|---|
| **0** | **Intake and Kickoff** | Spawn dedicated Video Director subthread; scout what is live on beta vs active branches; pick format (Viral Reel, Mini Nature Doc, or Weekly Film). | Owner picks angle and format on Question Card. |
| **1** | **Creative Brief and Script** | 0 to 2 s hook, beat-by-beat shot plan, tone, and teleprompter script (or sung lyrics / caption lines). | Owner approves script on Question Card. |
| **2** | **Audio and Music Lock** | ElevenLabs instrumental or song (`LANES.md` home sound; never synth-pop or big-room EDM), plus owner Voice Memo narration plan and Mira SFX cues. | Owner picks winning track on Question Card. |
| **3** | **World Scout and Game-Gap Sync** | Exact beta SHA, coordinates, true local solar longitude, verified in-engine APIs, and any needed in-game behavior filed/synced with Pico Factory early. | All scene locations, lighting, and engine APIs verified. |
| **4** | **Fast Previews (Nexus)** | Deterministic 720p/1080p 24 to 30 fps WebGPU captures on Nexus (`strays=0`, `errors=0`), preroll settled before frame 1. | Director visually inspects 8-tile contact sheets for every scene and fixes faults locally. |
| **5** | **Score-Synced Rough Cut** | Edited rough cut with 100% pure unducked music (`-14 LUFS`), crisp burned-in `.ass` closed captions of the proposed script (never robotic TTS), Episode 1-style closing card over live footage, and 12-tile QC storyboard. | Playable `.mp4` and storyboard attached to Question Card; Owner grants Picture Lock. |
| **6** | **4K Mastering and Vertical** | 4K open-gate (`3840x2880` -> `3840x2160` wide + native `2160x3840` portrait) on Nexus, zero-flash 4K titles (`K=1` + iframe 2x rAF), lowered portrait credits. | Zero-flash verification passes; contact sheets pass visual QC. |
| **7** | **Final Mix, QC, and Delivery** | Broadcast `-14 LUFS / -2.0 dBTP` mix (cleaned VO + ducked music + SFX), final 4K wide, 4K portrait, and 1080p share copies. | Owner grants Final Lock on Question Card; artifacts archived cleanly. |

## Non-Negotiable Production Rules

1. **All browser captures run on Nexus (`#1050`).** Never run Playwright/WebGPU captures on the Host Mac. Queue on Nexus via `nexus-queue.py add --here --by <agent-id> capture <sha> <name>-wake --limit 1100` at `normal` priority.
2. **Visual inspection before every owner handoff.** Always inspect 8-tile scene contact sheets and 12-tile cut storyboards with `read_file` before presenting anything to the owner. Never show uninspected footage.
3. **Zero watermarks, zero start-up junk.** Every delivered frame must be free of beta version stamps, materialize beams, spawn pops, gear-deploy glitches, or start-up camera snaps.
4. **Live world closing cards, Episode 1 style.** Never end on a flat colored slate. Composite the `MIRA` vector wordmark, closing line, drifting pastel `Mira.cc`, and `AF / An Aubrey Falconer project` (lowered cleanly on portrait) over live, serene in-engine footage.
5. **RGB compositing only.** Never apply `ffmpeg blend=all_mode=screen` in YUV (causes neon magenta tint). Convert both streams to `format=gbrp` before screen blending, or overlay straight RGBA alpha.
6. **File real game gaps early.** If a video needs an authentic in-game behavior (like curious whale shark greetings or deleting stray exhaust flames), sync with Pico Factory in Phase 0 or 3 instead of faking clunky workarounds.
7. **Fast-streaming previews on Question Cards, full-quality paths clearly labeled.** Every video attached to `update_questions` (`audience: "owner"`) option `media` MUST use lightweight fast-streaming compression (`720p`, ~5 to 7 MB, `-crf 25 -maxrate 1100k -bufsize 2200k`, `aac 96k`, `-movflags +faststart`) so it plays instantly on any connection. Always label the **Fast-Streaming Preview** clearly alongside the **Full-Quality Download** (`1080p` / `4K` file path). Keep `publish_artifact` for standalone storyboards, stills, and live previews.
8. **Reference photos mandatory on every visual Question Card.** Never ask the owner to choose lighting, time of day, weather, camera framing, or look-dev options from text alone. First capture real settled reference photos (or fast-streaming preview clips) on Nexus for every option, visually QC them, and attach them directly to each `update_questions` option via `media: [{ path, caption }]` so the owner decides from real frames side by side.
9. **Zero media in git.** All raw frames, clips, music, scripts, and masters live outside the repo under `$MIRA_MEDIA` (`/Users/vtn/dev/Mira-media/`). Never commit videos, WAVs, or large stills to `terran-labs/mira`.
