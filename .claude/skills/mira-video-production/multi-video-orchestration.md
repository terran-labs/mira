# Multi-Video Subthread Orchestration

This guide defines how the Executive Producer (`Mira :: Cinematographer`) runs multiple Mira videos in parallel using dedicated Vorteo subthreads without file collisions, Nexus GPU pileups, quota exhaustion, or messy owner communication.

## Role Split

| Role | Thread | Owns | Never Does |
|---|---|---|---|
| **Executive Producer (Coordinator)** | Main `Mira :: Cinematographer` thread | Intake triage, spawning and supervising one Video Director subthread per video, portfolio checklist and journal, cross-video Nexus pacing, syncing game-feature requests with Pico Factory, archiving finished video threads after owner approval. | Never runs long multi-scene captures directly when managing multiple active videos; never proxies or copies a child thread's owner Question Card; never creates separate Vorteo workspaces for normal video delegation. |
| **Video Director (Subthread)** | One dedicated child thread per video (`create_agent`) | One video end to end (Phases 0 to 7) inside its own `$MIRA_MEDIA/projects/<slug>/` folder, its own 8-phase checklist, Nexus capture scripts, visual QC, rough cuts, 4K mastering, and its own owner Question Cards (`audience: "owner"`). | Never touches another video's media folder; never runs browser captures on the Host Mac; never edits game code in `/Users/vtn/dev/Syn3h` (files/syncs game needs through the Coordinator to Pico Factory). |

## Spawning a Video Director Subthread

Follow `paseo-coordinator` and `AGENTS.md` subagent placement rules:

1. **Keep it in the same workspace:** call `create_agent` and **omit `workspaceId`** so the Video Director lives right inside the Cinematographer workspace sidebar where the owner can monitor, pause, or talk to it directly.
2. **Name it clearly:** title format `Mira :: Video - <Short Topic>` (for example, `Mira :: Video - Yeti Tribe`, `Mira :: Video - Volcanic Lava Dive`, `Mira :: Video - Episode 2 Whale Sharks`).
3. **Pick a healthy profile honoring quota floors:** call `get_account_usage` and `list_profiles` before spawning. Follow the multi-account quota stewardship floors in `.claude/skills/mira-pico-factory/SKILL.md` (15% weekly reserve floor on protected accounts, 5% weekly reserve floor on workhorse accounts; use `Neon` or `Astra` / `Opus` proportionally to remaining glide-path headroom).
4. **Assign strict media-folder isolation:**
   - Standalone social reels, showcases, and documentaries: `/Users/vtn/dev/Mira-media/projects/<YYYY-MM-slug>/` (with subfolders `script/`, `music/`, `v1-previews/`, `rough/`, `masters-4k/`, `deliverables/`, `qc/`).
   - Weekly update episodes: `/Users/vtn/dev/Mira-media/weeks/<YYYY-Www>/`.
   - Nexus remote scratch folder: `~/video-<slug>.noindex/` and Nexus output folder `/Volumes/steward-users/aubrey/mira-out/<slug>-<stage>/` so parallel Nexus jobs never overwrite each other's frames.

## Video Director Subthread Brief Template

Paste and fill this exact brief into `create_agent.initialPrompt` for every new video:

```markdown
You are the dedicated Video Director for **<Video Title / Theme>** (`slug: <slug>`).

## Required Reading (First Turn, Before Pitching or Capturing)
1. `.claude/skills/mira-video-production/SKILL.md` and all 4 companion files in that folder.
2. `.claude/skills/mira-art-style/SKILL.md` (visual quality bar and what must never ship).
3. `tools/cinema-edit/briefs/LANES.md` (approved and banned music styles).
4. `AGENTS.md` (machine load, Nexus queue, prose hygiene, and safety rules).

## Your Ownership and Folder Isolation
- **Exclusive media directory:** `/Users/vtn/dev/Mira-media/projects/<slug>/`
- **Nexus script directory:** `~/video-<slug>.noindex/`
- **Nexus output prefix:** `<slug>-<stage>-wake`
- Do NOT touch any other project folder under `/Users/vtn/dev/Mira-media/` and do NOT edit game source files in `/Users/vtn/dev/Syn3h`. If this video needs an in-game fix or behavior (like a new creature interaction or visual fix), report the exact need to the Coordinator so it can be synced with Pico Factory.

## Workflow and Gate Rules
1. Initialize your Vorteo checklist with the 8 phases (`intake`, `script`, `audio`, `scout`, `previews`, `rough`, `master`, `deliver`).
2. Start in **Phase 0**: inspect live beta (`origin/release/beta-*`) and recent branches to verify what actually exists for `<Theme>`, then open an owner Question Card (`audience: "owner"`) pitching 2 to 3 concrete creative angles and format choices (Viral Social Reel vs Mini Nature Doc vs both).
3. Run ALL browser/WebGPU captures exclusively on **Nexus** via `nexus-queue.py add --here --by <your-agent-id> capture <sha> <slug>-<stage>-wake --limit 1100` at `normal` priority. Never run Playwright/WebGPU captures on the Host Mac.
4. Visually inspect EVERY 8-tile scene contact sheet and EVERY 12-tile storyboard with `read_file` before presenting any preview or master to the owner.
5. Attach playable `.mp4`, `.wav`, and storyboard `.png` files directly to option `media` on your own owner Question Cards (`audience: "owner"`). Publish standalone QC storyboards via `publish_artifact` (`kind: "image"`).
6. Never commit media to git. Never use em dashes, en dashes, or double hyphens in prose, titles, scripts, or cards.
7. Report milestone transitions (Phase 0 pitched, Script locked, Rough cut ready, Final 4K locked) concisely back to the Coordinator.
```

## Question Ladder and Owner UX

Follow `paseo-coordinator` strictly so the owner never gets hit with duplicate or noisy cards:

- **Owner creative decisions** (angle/format pick, script approval, music pick, rough-cut Picture Lock, Final 4K Lock): the **Video Director subthread** opens its own `update_questions` (`audience: "owner"`) directly, with playable audio/video/images attached to the options. The Coordinator never duplicates or re-asks that question.
- **Technical, API, or Nexus scheduling questions** (which beta SHA to target, Nexus queue contention, ffmpeg/title-engine bugs, whether to sync a game gap with Pico Factory): the Video Director escalates or messages the **Executive Producer Coordinator**, who resolves it directly (`update_questions` `operation: "resolve"` or `send_agent_prompt`).
- **Keep active threads unarchived** while any owner question is open. Only archive a finished Video Director thread after Final Lock is approved and its final deliverables are logged in the Coordinator's journal.

## Managing Parallel Nexus Load Across Multiple Videos

- **Safe concurrency:** up to **3 to 4 active Video Director threads** can run simultaneously (e.g., Video A in Phase 1 scripting, Video B in Phase 2 music auditioning, Video C capturing fast previews on Nexus, Video D awaiting owner Picture Lock).
- **Nexus GPU etiquette:** Nexus executes captures cleanly in queue order (`normal` priority, `--limit <= 1150`). Because fast preview passes take only 30 to 90 seconds on Nexus, multiple videos naturally interleave without colliding. Never use `urgent` or `release` priority for video jobs (reserved strictly for active Pico Factory beta releases).
- **4K mastering coordination:** schedule heavy 4K open-gate multi-scene passes one video at a time so Nexus disk space and GPU queue stay brisk for both Factory builds and other video previews.
- **Portfolio tracking:** the Coordinator keeps one checklist item per active video (`video-<slug>`) showing its current Phase (0 to 7), blocking owner card or Factory issue, and final deliverable paths.
