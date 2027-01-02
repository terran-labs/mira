# Decisions

One entry per owner decision: date, what was decided, why, and what it changes.

## Friday 1 January 2027 (8:32 to 8:40 PM PST): Mandatory Live Checklist Synchronization (Zero Drift Rule)

**Decided** by the owner (set at 8:32 PM PST and refined at 8:40 PM PST): the Coordinator is permanently responsible for keeping the Vorteo thread checklist 100% live-synchronized at every work transition so the owner can glance at it anytime and see every spinning active task without ever having to ask.

**Why.** Stale, grouped, or deferred checklist updates hid individual active builders and made it hard for the owner to see which newly completed features were already live in `mira-live` ready for review.

**What it changes.** Codifies the Zero Drift Rule in `AGENTS.md` (Coordinator section) and `ops/PROTOCOL.md` section 1:
1. **1:1 per active issue or worker granularity:** track each active builder or issue individually as its own spinning `in_progress` item (storing `agentId` and `issue` in metadata) rather than hiding multiple workers inside grouped waves.
2. **Same-turn dispatch:** every new builder, reviewer, or release dispatch adds or marks its `in_progress` checklist item in that same turn (never deferred).
3. **Co-Pilot Preview Completion Cadence:** mark a feature's checklist item `completed` and reorder immediately the moment it is verified live in `mira-live` (manifest and bundle verified), so the owner can review all newly completed items in `mira-live` on each check-in and clear validated items while GitHub issues remain open with `built-unshipped` until live on `beta.mira.cc`.
4. **Explicit blocked transitions and resume reconciliation:** every blocked wait switches to `blocked` with a concrete human reason and expected unblock condition, and every continuation or post-compaction turn reconciles stale statuses against live reality first.

## Friday 1 January 2027 (8:09 PM PST): Local Preview Non-Regression & Manifest Standard

**Decided** by the owner after a `mira-live` preview roll silently skipped prior features: "Regarding this regression where you skipped a bunch of features, how do we ensure this never happens again? I need you to update agent instructions with all of your learnings. I want my local preview to always reflect your latest work as fast as you possibly can without any regressions or other screw ups"

**Why.** Rolling `mira-live` previews previously relied on manual assembly lists without a git-level non-regression diff against the previous live SHA, letting commits vanish silently across rolls, while uninspected WIP work risked entering the default preview if gates were loosened carelessly.

**What it changes.** Adds the mechanical git non-regression gate `tools/preview-nonregression.mjs` (covered by `tools/preview-nonregression.test.mjs` in `npm run test:tools`) and codifies four permanent rules across `AGENTS.md`, `ops/PROTOCOL.md` section 6, and `ops/RELEASE.md`:

1. **Machine-Checked Carry-Forward Manifest, Unpushed Local Audit, and Tree Assertions:** Every `mira-live` preview roll (`NYE<n>`) starts from latest `beta` (or active verified release train), carries forward EVERY unshipped feature from `.runtime/mira-live-manifest.json`, and MUST pass `node tools/preview-nonregression.mjs --prev <prev-live-sha> --next HEAD` before building or restarting `mira-live`. Silent drops are forbidden; intentional drops require `--allow-drop <issueOrSha>:<reason>` with a mandatory non-empty reason and appear on the owner's Preview Question Card. Folded in from the NYE13 `#2002` unpushed worktree miss: the gate also runs a mandatory 48-hour `Unpushed Local Work Audit` across local `refs/heads/feat/*` and `refs/heads/fix/*` lacking an upstream or ahead of `origin` (failing unless merged or explicitly recorded in `manifest.held` or `manifest.ignoredLocal`) and verifies optional per-feature `verifyFiles` and `verifyPatterns` assertions directly against `--next`'s Git tree.
2. **Fast Roll Entry Gate (No Uninspected WIP Geometry or Physics):** Only merge features into default `mira-live` after they pass `npm run typecheck`, `npm run check:rules`, affected tests, AND visual frame inspection (when visual/geometry) or handling check (when physics), WITHOUT waiting hours for full 18,000-test suites. Uninspected WIP work stays on its branch (or a separate explicitly labeled WIP preview if the owner asks).
3. **Continuous Fast Incremental Rolls:** Roll `mira-live` promptly whenever verified features land or a beta ships (building `dist/` on Nexus via `nexus-build.sh` outside quiet release browser gates, pulling via `node_transfer`, restarting via `paseo-preview.mjs`, and verifying live `/build.json` and bundle over Tailscale HTTPS).
4. **Transparent Co-Pilot Preview Card:** Every `mira-live` update refreshes `publish_artifact` (`kind: "url"`) and opens a fresh Global Question Card listing (1) Newly Added, (2) Carried Forward / Updated, (3) Intentionally Held or Dropped (with reasons), and (4) Actively In Flight so the owner never reports known in-flight work.

## Friday 1 January 2027 (7:09 to 7:17 PM PST): 9-Point Velocity and QA Operating Standard

**Decided** by the owner across the evening ops review (7:09 to 7:17 PM PST): adopt a 9-point operating standard to eliminate queue bottlenecks, cut wasted compute, speed up the playtest feedback loop, and institutionalize daily continuous improvement without weakening player invariants.

1. **Merge-queue batch full suites (Wave 1):** Low/medium-risk PRs (UI, copy, styling, single-module graphics/FX/tools) graduate to `ready-to-merge` on `npm run typecheck`, `npm run check:rules`, affected focused tests, and verified visual proof when visually relevant, relying on the beta train's single combined full 18,000-test suite (bisecting only if red). Individual pre-merge full suites remain required only for high-risk shared-core, physics, networking/server, or worldgen changes.
2. **Auto-supersede stale waiting jobs (Wave 1 + Wave 2):** `tools/nexus/nexus-queue.py add` automatically drops any unstarted waiting job on the exact same `(branch, kind, job name/tag)` (`run`, `suite`, `capture`, `film`) from an older commit, while never dropping distinct checks on the same branch/kind, `--base` baseline jobs, running jobs, quiet/alone/night scheduled slots, or jobs queued with `--keep-older`.
3. **Unlock M5 Max throughput (Wave 1):** Use M5 Max proactively for portable full suites whenever it is unpaused (`draining: false`) and above the `>= 130 GB` free disk floor.
4. **Fast-track suite speedup and slow-test pruning (Wave 1):** Continuously drive full-suite runtime toward `< 5 min` by combining splitting and pruning `> 10 s` non-invariant and tuning tests (starting with `world/first-step-ahead-866`) with higher Vitest file parallelism when a release suite owns Nexus quietly, requiring justification for any blocking test taking `> 10 s`.
5. **Raise non-quiet parallelism on 32-core Nexus and permanent 46 GiB memory cap (Wave 2):** Raise concurrent lightweight focused `run` slots in `tools/nexus/nexus-queue.py` to 5 to 6 parallel runs alongside captures (at most 4 long runs over 900 s, reserving places 5 and 6 for lightweight `may_be_fast` runs) and permanently raise the Nexus queue default memory cap from `32 GiB` to `46 GiB`: 46 GiB holds 4 captures, 1 suite, and 6 runs (45.9 GiB), and the 24-core shared-machine gate stays as it is (along with the fast-lane cap of 2, load limits, and memory guards).
6. **Narrow full-queue freezes strictly to quiet timing, 2-minute two-player smoke, and the ~20-minute browser gate (Wave 2):** Full-queue `away:true` holds apply strictly during (a) frame-time/FPS quiet timing measurements, (b) the 2-minute two-player smoke (under load 41 to 45, joins stretched from 1.5 s to 15 s), and (c) the ~20-minute 10-browser release gate, never freezing ordinary work for 60 to 90 minutes during non-timing build or prep steps.
7. **Shared per-release baseline capture cache and logic-only capture exemption (Wave 2):** Pure logic, net, tooling, and test-only PRs skip browser captures; rendering and UI builders reuse shared per-release cached `origin/beta` baseline captures keyed by `(commit, world link, capture script, WebGPU/WebGL, quality level)` when available, while performance and frame-cost measurements NEVER read from cache.
8. **Co-pilot rolling local Tailscale previews (7:15 PM PST standing order):** Roll the owner's local Tailscale playtest preview (`mira-live`) forward frequently as features compile and become playable without waiting hours for full unit test suites. In playtest feedback replies, the Coordinator and agents must explicitly flag when an area already has built, in-progress, or planned improvements not yet in the owner's current preview build.
9. **Daily 6:30 AM PST ops retrospective and Kaizen Question Card (7:09 PM PST standing order):** Run a recurring daily 6:30 AM PST schedule (`Mira Daily Morning Ops Retrospective & Kaizen Card`) that audits the prior 24 hours and leaves one multi-select owner Question Card with recommended continuous improvements, never editing standing rules without explicit owner approval.

**Why.** Individual pre-merge full suites on low-risk PRs, redundant stale waiting jobs, narrow 2-slot fast-lane caps, broad 60 to 90 minute queue freezes, repeated baseline captures, and waiting hours for full suites before refreshing `mira-live` were burning queue latency without adding player-facing safety.

**What it changes.** Updates `AGENTS.md`, `ops/PROTOCOL.md` (sections 4, 5, 6, 8, and new section 9), `ops/RELEASE.md`, `tools/nexus/nexus-queue.py`, `tools/nexus/nexus-lanes.sh`, `tools/nexus/nexus-queue.test.py`, and `tools/run-tool-tests.mjs`.

## Thursday 31 December 2026 at 5:24 PM PST. Cyber and the Class-A model budget (#1833)

The owner approved Cyber alongside Omega under #1025. Meshopt GLBs may cost up to 250 KiB gzip and 400 KiB raw each. The fleet keeps its 1.2 MiB aggregate limit. Ask first with reasons for any higher ceiling. The owner puts rendering cost, triangle counts and draw calls ahead of file size. Keep discrete LODs and load only under cover, never on first load or in the lobby.

Every Expert Modeler pass needs weighted face normals, two-segment bevels, 3 mm recessed shutlines, vertex-color micro-AO and automated Blender topology checks. Inspect orthographic views, eight angles and Studio close-ups of lights, pillars, roof rails, wheel wells and panel seams. Cyber stays unmounted for visual review (#1834).

## Monday 28 December 2026 (about 2:02 PM PST): four of the seven new animals may go to production (`#1065`)

**Decided** by the owner on question card `ec6a200a`, "Which of the seven new animals may go to production?": "Black bears, Walruses, Monk seals, Flamingos". The owner accepted the animals lead's recommendation.

**Why.** Golden trout, glow shrimp and archerfish are still hard to make out from their own links (`#1516`), so they were not proposed for a yes yet.

**What it changes.** Black bears, walruses, monk seals and flamingos are approved by name for production. Golden trout, glow shrimp and archerfish stay on the beta until `#1516` is repaired, the owner has seen new pictures and has approved each by name. A beta that holds an animal without that approval is not promoted to production. This decision approves no production release.

## Monday 28 December 2026 at 5:05 AM PST. Hidden async shader warm-ups (#1130, #1477)

**Decided** by the owner on question card `0e324a7c`. After reveal, allow async shader
warm-ups only for undrawn objects excluded from play until their promises resolve.
Allow at most one skipped 60 Hz refresh per spaced item, at most 36 ms, never on adjacent
frames. Keep visible and blocking compiles failing. Check the renderer's draw record,
log every late build and prove the gate rejects a visible build with a negative test.

**Why.** A hidden cave stand-in can prepare a shader without drawing it. A visible mesh
such as the lava bank stones must never trigger that work in play.

**What it changes.** The production probe fails synchronous compilation after reveal,
visible or previously drawn builds, exposure or drawing before completion, and uncaught
page, WebGL or WebGPU errors. Log every late build and its timing, including covered
requests that finish after reveal.

**Engineering choices.** Check every interval from one frame before the request through
one frame after completion. An interval over 25 ms counts as a skipped refresh. This
midpoint between one and two refreshes catches a 33.3 ms interval. Reject a second skip
in the same span and adjacent skips even across neighbouring spans.
Biomes measured 43 to 48 ms on the first landing frame of a Pixel 11 Pro without late
builds. Print that frame separately. It has no exemption if a late build overlaps it.
Time WebGL separately from error polling. Require a quiet rerun if load prevents measuring
late work or the timing pass sees fewer late builds or undrawn async pipelines.

## Friday 25 December (about 10:00 AM PST): pitch moonshots before connected quota runs out

**Decided** by the owner, in a note on the question card about the atmosphere and cloud moonshots: "Add a long-standing directive and encode it in our agents files when you notice connected accounts that are expiring within 3 days and/or have resets expiring in 3 days that we need to be using. You should proactively reach out to me with Moonshot ideas to implement". The note names three kinds: "This caliber of new performance visual features", "Delightful Easter eggs" and "Other functionality".

**Why.** The owner wants full use of every subscription connected here.

**What it changes.** Adds "Proactive quota utilization and moonshots" to `AGENTS.md`, with the full rule in `ops/PROTOCOL.md` section 1. The coordinator added two conditions: each pitch follows a quick read-only audit, and no moonshot branch starts before the owner says yes. "Resets expiring" is read as both a weekly window that resets and a saved reset that lapses. Review added one card for each ending, and that five-hour windows do not count. To stay under its 12 KiB limit, `AGENTS.md` lost only wording that `ops/PROTOCOL.md`, `src/world/AGENTS.md`, `tools/build-size-check.mjs` and the release notes guide already carry.

## Thursday 24 December (about 11:46 PM PST): the shared preview and the hourly betas are one flow (`#761`)

**Decided** by the owner: the shared local preview, opened through its Tailscale link, and the hourly public betas on `beta.mira.cc` are one unified flow. They are never separate branches that drift apart. In the owner's words, at 11:44 PM: "I was hoping that you would simply push each new feature as it landed into the local preview and you would incorporate all new local preview features into each successive beta release by the hour." At 11:46 PM the owner answered the question card that followed with "Unified staging preview (Recommended)".

**Why.** The shared preview had been built from rolling `preview/1224-everything-*` branches, which carried unreviewed work. What the owner saw there could differ from what the next beta shipped.

**What it changes.**

- The shared preview is the latest beta plus each reviewed and accepted feature, added as it is accepted. Each hourly beta ships that exact verified tree.
- Unreviewed or untested work never goes into the shared preview, and nobody keeps a rolling `preview/*-everything-*` branch.
- Unfinished work stays on its own feature branch until it passes review and tests. It gets a temporary preview of its own, clearly labelled as unfinished, only when the owner explicitly asks to see it.
- The three visual previews that `AGENTS.md` section 5 requires for major lava, fire, smoke, cockpit and morph reworks count as asked for: they are the owner's standing request. They stay in a clearly labelled temporary preview of their own, or in frames, and join the shared preview only once the work is accepted.
- This replaces one part of the decision of 15 November below: work no longer joins the shared preview on a typecheck and unit tests alone.

## Thursday 24 December (about 9:50 PM PST): you arrive facing open country, with the base beside or behind you (`#1119`)

**Decided** by the owner on a question card, "When a world has a space base, may you arrive facing it?": "Face open country". The other choice was to face the base's ramp, which is what v26.12.2414 does.

**Why.** He had asked on the same day for arrivals that face "the most interesting direction" with "no large walls, cliffs, etc. right in front of it" (`#1104`).

**What it changes.** The landing stays before a ramp, but the view chooser of `#1104` now picks the way you face there too, and closes every bearing with a part of the base on it. Where a landing has the base on one side and cliffs on the rest, the site search takes a landing nearby with an open side, but never at the price of the base's outer district. That moves the ground in about one world in ten: 9 of the 88 worlds the base studies use, and 18 of 175 fresh ones. None of them loses its outer district. A landing closed all round still faces the ramp; none of the 88 is.

## Thursday 24 December (about 2:45 PM PST): space bases stay on in every world (`#542`)

**Decided** by the owner: "Are space bases turned off right now? If so, this is wrong. Please turn them back on and continue improving them."

**Why.** `#665` had paused them in active worlds while they were reworked, so a world a player made, or a private one, opened without a base.

**What it changes.** `world.spaceBases` defaults to 2: every new world opens at its planet's base, on beta and production alike (`#680`). The bases improve in place, with no setting that keeps an older one. A saved world that stored "no bases" keeps that choice.

## Thursday 24 December: the production receipt says what ran the checks, and those checks run on the M5 (`#1103`)

**Decided** by the owner on the test audit of `#1103`, in four approved changes to the production release checks: a stopped promotion resumes from the check it stopped in; the frame cost timings leave the verdict; the ten core browser checks run when the beta is cut and the promotion reads their result; and the receipt says what ran the checks and is refused from a checkout with changed tracked files. The same day, on where they run: "Production checks always run on your M5."

**Why.** A promotion stopped in its sixth check started again at the first and lost 45 minutes. A run with patched check files and a substituted browser left the same receipt as a clean one. WebKit crashes on Nexus, and nothing heavy runs on the release Mac (`#1050`).

**What it changes.** Heavy checks (suites, typechecks, builds, browsers) run directly on Nexus through its queue. The rare job that must run on the release Mac goes through `tools/heavy.sh`. No bespoke wrappers or receipt harnesses go around a test that finishes in seconds. The release's own receipt is not such a harness: it records what ran the production checks (the checkout, the machine, each browser and its build, and a hash of the frozen copy they ran on), and a promotion reads it and runs none of them on the release Mac. `AGENTS.md` says this in one short line because the file is held under 12 KiB; the full rules are in `ops/RELEASE.md`. Rulings made the same day by the coordinator, not the owner, are marked as such there: an error in the frame cost tool still fails the tier, `MIRA_SKIP_TIER` is refused on anything that reaches production, and the long sweeps are queued by the operator after each beta.

## Thursday 24 December (about 11:47 AM PST): the art guide is approved, and loading a prepared mesh becomes a question to test (`#1065`)

**Decided** by the owner after reading the art guide for modeling agents, in three parts:

1. **All 26 numbered rules (N1 to N26) are approved.** They cover form, skeletons, animation, fur, wetness, glow, how plants and rocks meet the ground, triangle limits, and the proof shown before a model is accepted.
2. **Generating at run time stays the default. A prepared mesh may be tested against it for each new type of entity.** The modeler runs the comparison and recommends one. A type is loaded only after the owner approves it by name.
3. **The Expert Modeler profile builds every model:** creatures, characters, vegetation, vehicles and the rest (named by the owner about 11:45 AM the same day). Other builders keep the systems, tests, captures and review. The owner wants the choice of modeling agent looked at again when new models are released.

**Why.** Nobody had written down how to rig, animate or ground a model here, and the first mountain goats showed it in their necks. The owner also asked whether generating everything costs quality. Our own record is mixed. The generated fir (`#762`) read better than a premade spruce at 400 m and was close at 40 m, but the note written at the time still found it lighter up close, against more than four times the triangles. The entry of 19 December below gives that comparison to the fir outright. The prepared Omega body (`#783`) and the loaded Alpine rock surface (`#762`) both beat the generated versions. No animal has been made both ways.

**What it changes.** The rules live in `.claude/skills/mira-art-style/SKILL.md` and the files beside it, and `generate-or-load.md` there sets out what each route costs and what a fair test is. `AGENTS.md` section 1, `docs/ART-STYLE.md` sections 4 and 5 and `docs/PERFORMANCE-STANDARDS.md` section 4 agree with them. The mountain goat is the first head to head. The size limits, the ban on third-party meshes and the rule that the first download and the lobby request no model file are unchanged (`#1025`), so the build gate still refuses every model file except Omega's until the owner approves another type.

## Thursday 24 December (about 9:55 AM PST): the Mac stays responsive; suites, builds and captures run on Nexus (`#1050`)

**Decided** by the owner, after his answers to question cards took 10 to 30 seconds to register and a preview he had asked for could not start: "Can't you run the beta releases Unit Suite on the Nexus? Why are you allowing these things to overload this box here? This box needs to be responsive at all times." And: "Now that the Nexus is available, you should revisit your logic about what you run where. It's been taking me more than 10, sometimes even 30 seconds, for every single question I answer to register here. This is unacceptable. You need to keep yourself responsive at all times."
**Why.** The release Mac is also the Host that runs the Vorteo server. That morning its one-minute load sat between 36 and 59 on 12 cores for most of an hour: lane jobs in three heavy and two fast slots, a beta release running its own unit suite with six workers, and about 30 live threads.
**What it changes.** Nothing heavy runs on the Mac: no suite, build, browser capture, film or batch, through `tools/heavy.sh` or beside it. They go to Nexus with `nexus-queue.py add`. `tools/heavy.sh` has one heavy slot and one fast slot and refuses a full suite, a build and a browser capture with the line that queues it on Nexus; work that needs the Mac (the Pixel, a production shader probe, the owner's preview) names itself with `MIRA_HEAVY_NEEDS_MAC`. `tools/release.sh --beta` no longer runs the unit suite: it reads the result Nexus wrote for the exact commit and stops without one (`ops/RELEASE.md`). Replaces "at most three heavy builders on the Mac" in `ops/PROTOCOL.md` section 4.

## Thursday 24 December (9:52 PST): a saved world opens on the improved terrain (`#819`)

**Decided** by the owner, asked whether saved worlds should get the new spring caves: "Yes, replace the huts everywhere. Note: You weren't supposed to remove the spring caves. You were supposed to make them look completely unique and gorgeous. We have already talked about this. In cases where we're improving the terrain with things that are just better in every way, like this, saving a world should take you to that world with the improved terrain. If you want to play things exactly as they were, that's what the previous version system is for. Please ensure you're not doing a bunch of extra work to save old worlds in new versions of the game when players can instead just play the old version of the game."

**What it changes.** This is the rule for all terrain work, not only the caves. A change that is better in every way goes to every world, new, saved or shared, with no setting that keeps the old ground, no legacy value, no row in `shared/worldLinkVersion.ts` and no code that rebuilds the old ground. Where a setting is needed, its improved value is the registry default, so a save that says nothing about it gets it. An old save or link must still open its own world, on whole ground (`tests/world/saved-link-ground.test.ts`). A row is only for a matter of taste, or for a change that would wreck something a player made or chose. Row 1 (river banks, `#816`) shipped before this and stays.

## Thursday 24 December (about 9:15 AM PST): the build's gzip ceiling is a round 10 MiB (`#1000`)

**Decided** by the owner, asked whether the gzip ceiling should go back to the 8.2 MiB of `#476` or to 9.0 MiB: "Let's just have this be a round number and go with 10 megabytes. More importantly, builds don't need to always be as absolutely optimized as they possibly can."
**Why.** The ceiling had been raised to 10.5 MiB for the terrain packs (`#762`) and a branch proposed lowering both totals to just above what the build needs. The owner does not want the ceilings used to squeeze every build.
**What it changes.** `LIMITS.maxTotalGzipBytes` in `tools/build-size-check.mjs` is 10.0 MiB, down from 10.5. The raw total stays at 23.5 MiB and no other limit moves. The build stood at 18.79 MiB raw and 8.47 MiB gzip that morning, so nothing has to shrink. The proposal to lower both totals (`perf/1000-lower-build-size-ceilings`) is dropped. A ceiling changes again only on the owner's word.

## Thursday 24 December (about 4:25 AM PST): helpers default to Claude, Astra for 3D modeling

**Decided** by the owner, lifting a one-night rule that kept helpers on the connected Claude accounts only: "Rule is over. You've made excellent progress tonight. Allow any thread to delegate to Astra if it is doing 3D modeling or any other tasks that Astra is really good at. In my experience, Pico seems to be better than Astra at everything other than 3D modeling specifically."
**Why.** The earlier line in `ops/PROTOCOL.md` named Astra for systems, physics, architecture and UI, and a builder spawned a helper on another provider from it that night.
**What it changes.** `ops/PROTOCOL.md` section 1, Mode 2: helpers default to the Claude profiles (Fable for look and craft, Opus for systems and checks); any thread may delegate to Astra for 3D modeling or other work Astra is really good at.

## Thursday 24 December (about 3:10 AM PST): keep Omega's model files, tighten the rule (`#1025`)

**Decided** by the owner, asked whether shipped model files should stay: "Keep Omega, tighten the rule".
**Why.** The build carried model files nothing requested in play: four cliff meshes, 618 KB with their texture, shipped in every build until `#957` removed them. The Omega's sculpted body is the one case where a generated shape did not match a real vehicle.
**What it changes.** The first download contains no model file and the lobby requests none. Geometry is generated by default. The one exception is a sculpted real-world vehicle the owner has approved by name (Omega, `#783`): geometry only, no textures, meshopt compressed, built from checked-in scripts, at most 250 KiB a file and 1.2 MiB together, requested only when its vehicle is needed and mounted under the covered preparation. Every model file in the deployed build must be reachable by a player, and a new one needs the owner's approval naming it. `tools/build-size-check.mjs` fails a build that ships a model file no deployed script names, or whose `index.html` names one, and its test fails when a source file outside `MODEL_LOADERS` imports one.

## Wednesday 23 December (11:08 PM PST): any player's portal carries anyone (`#1038`)

**Decided** by the owner, asked whether another player's portal should be able to carry your vehicle: "Keep: any gateway carries anyone". The choice reads in full: "Playful, matches the grapple. Add it to the rule's list of exceptions."
**What it changes.** `AGENTS.md` section 3 names the portal gun beside the grapple and the tow cord, as something that may move a player. It holds for a player who does not have the portal gun, which is not open to every player yet (`#1075`).

## Wednesday 23 December: a private room never resets its world under a connected person (`#965`)

**Decided** by the owner, on the question "Should a room ever reset its world while a person is still connected to it, paused or in another tab?": "Never in private rooms"

**Why.** A player alone in a private world who paused with Escape, or left the tab in the background, for five minutes came back to the default world with their vehicle on its arrival pad. That breaks the standing rule that only entering a different world starts at a spawn pad.

**What it changes.** In a private room (anything that is not a planet's public room) the idle reset does not run while any person is connected, paused and background tabs included. The idle limit counts from when the last of them disconnects, so the reset that clears a stale world for the next visitor still happens once the room is empty. A held place is not a connection. Public rooms keep the idle reset they had. Not asked and unchanged: a solo player whose connection drops for longer than their place is kept, 30 seconds, still loses the room's world (`#995` ended the loss between 15 and 30 seconds). Held by "Room idle reset" in `tests/net/room.test.ts`.

## Wednesday 23 December (10:23 PM PST): a same-world rebuild leaves the vehicle alone (`#945`)

**Decided** by the owner on an Open Question card. Question: "When a world rebuilds under you, should the game leave your vehicle exactly where it is?" Answer, 23 December 2026: "Yes, leave it alone".

**Why.** A terrain slider or seed moved by any player in an unlocked room rebuilds the terrain on every client, and the rebuild set each player's vehicle on the ground or the liquid's surface, level and at rest. A jet at 200 m was parked on the ground, a moving vehicle stopped dead, one on a base deck ended under the deck and one sunk on a sea bed was lifted to the surface. That is the game moving a player who has not gone anywhere, against the rule of 18 November 2026.

**What it changes.** `seatAfterRebuild` (`src/core/worldEntry.ts`) leaves the vehicle's pose, velocity and modes untouched on a same-world rebuild, and raises only a vehicle the new ground would bury, straight up and just far enough to stand on it. Ground that drops away lets the vehicle fall by physics. The sentence in `AGENTS.md` under "nothing but physics moves a player" that allowed a re-seat onto the ground or the liquid's surface is replaced. Held by `tests/vehicles2/rebuild-keeps-pose-945.test.ts`. Entering a different world still starts at the pad.

## Wednesday 23 December: a ground pack for every biome, limited per download instead of in total (`#926`)

**Decided** by the owner on `#926`, asked how the other biomes should reach Alpine's ground quality: "Raise the cap. Note: I trust you. Do this right. It could make sense to eliminate the cap entirely, just ensure that we're optimizing textures as much as possible and being smart, but also going for AAA quality visuals. We should be able to lazy load texture packages for each world on entry and cache them intelligently, correct?"

**Why.** The 20 December limits (`<= 600 KiB` mobile, `<= 1.5 MiB` desktop, `<= 2.5 MiB` for all packs together) left room for Alpine's pack and no other, so every other biome painted its ground from generated patterns alone. No player downloads every pack: a world entry fetches one file for its tier, and its address carries a hash of its contents, so a browser keeps it until the file changes.

**What it changes.** `tools/build-size-check.mjs` keeps the two per-download ceilings (`<= 600 KiB` mobile, `<= 1.5 MiB` desktop, per pack) and drops the ceiling on all packs together, printing their total on a `TERRAIN PACKS` line in every size report instead. The two build ceilings keep the numbers of 24 December (`#1000`) and now measure everything except biome ground packs, so a new biome needs no raise. The registry (`src/world/terrain/pbrTerrainPackRegistry.ts`) holds one pack per biome that earns it, chosen from the world by data; one pack is in graphics memory at a time (`pbrPackResidency.ts`); the packer is checked in as `tools/terrain-pack-build.mjs`; and Tropic, Mars, Desert, Volcanic and the Mire follow Alpine. Generated ground remains the fallback when a pack is off (`?pbrRocks=0`) or fails to load. Sources stay public domain, kept outside the repository with their origin records.

## Sunday 20 December (14:40 PST): never hold back beta deploys for active players (`#761`)

**Decided** by the owner as a standing order: "NEVER hold back a beta because a player is in it."
**What it changes.** Replaces the old beta occupied-room hold notice in `ops/RELEASE.md` so public beta deploys to `beta.mira.cc` proceed immediately regardless of active players, while reserving active-player caution for production (`mira.cc`) releases and keeping automated checks in private rooms.

## Sunday 20 December: 1-binding KTX2 PBR terrain pack standard approved (`#762`)

**Decided** by the owner (`adopt_ktx2_pbr` on `#762`): adopt lazy-loaded, 1-binding 8-layer KTX2 PBR terrain packs as Mira's core biome terrain standard, shipping Alpine first with future biomes (Volcanic, Badlands, Desert, Ice, Moon) plugging into the same registry with zero engine rework, while keeping vegetation, audio, sky, water, FX, and all non-terrain assets procedural.

**Why.** Pure procedural Alpine rock shading (`sierraStone.ts`) required 20 iterations, still read softer than the alpine lake photographic target, and drove Alpine's ground fragment shader to 126 to 159 KB WGSL. In the head-to-head benchmark, packing four terrain surface sets (granite cliff, weathered boulder/talus, river cobbles, alpine mossy turf) into a single 8-layer BasisU ETC1S `CompressedArrayTexture` (layers 0 to 3 sRGB albedo, layers 4 to 7 linear normal XY + roughness B) delivered sharper cliff fractures, boulders, and submerged cobbles, shrank Alpine ground WGSL across every tier (158.7 KB down to 139.9 KB on Desktop Ultra, 152.3 KB down to 133.5 KB on Desktop High, 126.3 KB down to 115.8 KB on Phone Medium), stayed strictly inside `#772`'s 16/17-texture limit at Ultra with 1 binding, transcoded off the main thread in a worker, and cost 477 KiB on mobile (`512x512`) and 1.25 MiB on desktop (`1024x1024` lean ETC1S, visually indistinguishable from the 1.68 MiB quality-185 pack at 37.3 dB PSNR on static cliffs while saving 438 KiB).

**What it changes.** Adds the biome-agnostic `TERRAIN_PBR_PACKS` loader (`src/world/terrain/pbrTerrainPacks.ts` + dynamic `pbrTerrainPackLoad.ts`) wired into Alpine terrain, glacial erratics, and grounded shoreline granite boulders (`SierraShoreStones.ts`) using the single shared 8-layer binding and `#784` `shadeAt(p)` world-wrap UVs. Defaults `terrain.pbrRocks` to `1` identically on beta and production (`#680`), adds permanent live diagnostic field switch `?pbrRocks=0` (plus automatic fallback to procedural on load error), emits content-hashed `assets/terrain/<name>.<hash>.ktx2` and lazy `assets/terrain/basis/basis_transcoder.{js,wasm}` with zero requests in the lobby or on non-PBR biomes, and updates `AGENTS.md`, `src/world/AGENTS.md`, `tools/check-shipped-assets.mjs`, `tools/build-size-check.mjs` (`23.5 MiB` raw / `10.5 MiB` gzip total; `<= 600 KiB` mobile, `<= 1.5 MiB` desktop, `<= 2.5 MiB` total terrain KTX2), `tools/runtime-assets-check.mjs`, and `tests/ops/no-bitmaps.test.ts`.

## Saturday 19 December (19:40 PST): Option C Hybrid vehicle mesh pipeline approved (`#783`)

**Decided** by the owner (`opt_c_hybrid` on `#783`): approve Option C (Hybrid: pre-generated compressed geometry for sculpted automotive vehicles paired with procedural TSL shaders and dynamic rigs) while keeping sci-fi craft, materials, tires, wetness, lava glow, audio, and all non-vehicle assets procedural.

**Why.** Auditing live `beta-3467` Omega against the 35 owner car-wash photos showed that porting Blender Python into runtime TypeScript (`stockShell.ts`, `stockHardware.ts`, `stockGeometry.ts`) delivered the worst of both worlds: stacked beveled boxes for seats, console, mirrors, and a 20-triangle cabin tub; flat 2D extruded H-tail stickers fighting quarter-panel bleed-through; ~43,455 mounted LOD0 triangles (already over the 35,000-triangle ceiling); and 2.06 s of cold CPU generation time on Apple Silicon (`stockOmegaBase()` 1,493 ms + `attachGlb()` 571 ms, slower on mobile cores). By contrast, authoring sculpted exterior, interior, and recessed 3D optical housings in checked-in Blender Python and exporting 14-bit quantized + `EXT_meshopt_compression` geometry-only GLBs hits ~90 to 130 KiB gzip (~140 to 200 KiB raw) lazy-loaded per vehicle with < 2 ms decode via Three's `meshopt_decoder.module.js` (28.6 KiB raw / 7.6 KiB gzip JS module embedding an 8.5 KiB base / 12.3 KiB SIMD WebAssembly kernel inline, with zero separate `.wasm` file or request and zero bytes downloaded for players not spawning that vehicle), while keeping 100% of Mira's procedural TSL paints, clearcoat, flakes, tires, wetness, lava glow, and suspension linkages intact.

**What it changes.** Adds a narrow exception in `AGENTS.md`, `src/vehicles/AGENTS.md`, and `src/vehicles/PATTERN.md` (Rule 8) for in-house build-generated, texture-free, quantized + `EXT_meshopt_compression` vehicle GLBs (`<= 250 KiB` raw per file, `<= 1.2 MiB` total vehicle GLBs, zero embedded `images` or `textures`, reproducible from checked-in Blender Python scripts). Updates `vite.config.ts` and `vite.lab.config.ts` to emit Vite `?url` imported vehicle GLBs to content-hashed `assets/vehicles/<name>.<hash>.glb`, updates `tools/build-size-check.mjs`, `tools/check-shipped-assets.mjs`, and `tools/runtime-assets-check.mjs` to enforce path, size, texture-free, and meshopt-compression invariants, and adds `src/vehicles/skins/meshoptGlb.ts` for shared lazy decoding. All bans on bitmaps, videos, recorded audio, Draco WASM, `public/` models, and third-party meshes stay intact.

## Saturday 19 December (17:05 PST): pin Coordinator / Factory Foreman two-mode discipline at the top of root AGENTS.md

**Decided** by the owner after observing the Factory Coordinator repeatedly lose its foreman operating model following profile switches and compactions.

**Why.** In the pre-overhaul 50 KB `AGENTS.md`, the foreman section sat past line 427 and was silently truncated away; in the initial slimmed rewrite, it had been moved out into non-injected `ops/PROTOCOL.md`. Keeping the two-mode model (Mode 1 Fast Triage vs Mode 2 Orchestrator & Factory Manager, plus the hard prohibition on running heavy jobs, multi-file edits, `schedule()` timers, or polling shells in the coordinator thread) inside the first 3 KiB of root `AGENTS.md` ensures it is always injected at top priority on every turn.

**What it changes.** Added `## Coordinator / Factory Foreman mode` within the first 3,072 bytes of root `AGENTS.md`, aligned `ops/PROTOCOL.md` Section 1 to the same two-mode definition, and added a blocking `< 3,072`-byte placement check in `tests/core/agents-docs-hygiene.test.ts` so future cleanups can never bury or evict it.

## Saturday 19 December: procedural-first reaffirmed for all assets, and streamlined agent instructions

**Decided** by the owner (`#762`, and 15:48 PST): default to procedural in-game generation across all asset classes for the immediate future, while continuing to run honest head-to-head comparisons whenever new asset classes or superior pre-generated techniques emerge so the rule evolves with the tech. On the same afternoon, after noticing the Alpine conifer experiment cited by name in `AGENTS.md`, the owner directed an overhaul of all agent instruction files so `AGENTS.md` stays lean, evergreen, and non-truncated without historical war stories or experiment anecdotes.

**Why.** In the blind Alpine conifer comparison (6 m, 40 m, and 400 m under matched lighting), the generated fir (0 bytes downloaded, 9,590 hero and 3,214 mid triangles, painted needle and bark atlas, baked hemi-octahedral impostors) beat the pre-made spruce (8.2 MB, 41,432 triangles) on visual quality, distant silhouettes, load speed, and wire efficiency. Keeping experiment write-ups and chronological incident diaries in `AGENTS.md` had bloated the root file past 50 KB, causing agent harnesses to truncate more than half of the active rules.

**What it changes.** Active engineering rules stay crisp and evergreen in `AGENTS.md`, detailed operational playbooks live in `ops/PROTOCOL.md`, `ops/RELEASE.md`, and domain docs/skills, and chronological owner decisions, quotes, and experiment rationale live here in `ops/DECISIONS.md`.

## Thursday 17 December: tell the development story on GitHub

**Decided** by the owner after reading `#542` (setting [the four original space bases](https://github.com/terran-labs/mira/issues/542#issuecomment-7605034622) and [the ramp cross section](https://github.com/terran-labs/mira/issues/552#issuecomment-7602967199) as the writing and illustration bar). Supersedes the earlier 10-11 December per-milestone comment cadence (`#612`, when the owner opened an issue to find a three-hour-old fix with no comments or screenshots).

**What it changes.** Every issue holds the full narrative history starting with the owner's exact words and original media; every PR stands on its own; one named editor per change posts meaningful discoveries, design shifts, decisions, and matched visual/measured evidence while leaving routine tool/queue chatter in journals and CI. Full rubric lives in `ops/PROTOCOL.md`.

## Tuesday 15 December: distance fog parity, water sort enforcement, and the creature standard

**Decided** by the owner across three reviews:
- **Distance fog and occlusion (`#743`):** the same air lies between the camera and every world surface or effect at the same point on a sight line (`src/world/weather/atmosphere.ts`). Lite and full graphs and LODs must preserve the same fog response; occlusion comes from scene depth and geometry, never thicker fog.
- **Water transparency draw order (`#736`):** tightened the 3 December water rule after seabed vent bubbles drew crisp on top of the sea on `v26.12.1510`: "These bubbles are showing through the [water]. Fix this, and ensure that all future transparent objects integrate with the water correctly on the first try." Every transparent world mesh declares its relation to water via `registerAcrossWater`, `attachWaterHalf`, or `userData.waterSortExempt` (`tests/water/transparent-water-sort-736.test.ts` and dev console warnings enforce it).
- **Creature and character standard (`#707`):** reviewing the first beach crabs on `v26.12.1505`: "Our art style is whimsical, photorealistic, performant on low-end hardware and artistic as we possibly can given these constraints." "Our mantas are the gold standard. They're absolutely gorgeous. These crabs do not currently live up to that standard." Documented in `docs/ART-STYLE.md` section 4 and `.claude/skills/mira-art-style/SKILL.md`.

## Sunday 13 December: beta and production share identical feature defaults (`#680`)

**Decided** by the owner: "Do we have any difference in features enabled on beta versus production? We shouldn't. If I approve something for promotion to production after previewing on beta, I should see the same thing in production."

**What it changes.** Supersedes the 4 December `betaDefault` preview mechanism. Never gate features behind `betaDefault` or channel-specific defaults; `beta.mira.cc` itself is the staging gate. Enforced by `tests/core/channel-parity-680.test.ts`. Only host, SEO, and build-channel identification may differ by hostname.

## Friday 11 December: unshipped-work tracking, machine sizing, filming preroll, and film priority

**Decided** by the owner across four threads:
- **Nothing built is left unshipped in silence (`#586`):** after the minimap North Pole marker sat built and tested on a branch for a day untracked ("Have other items been lost and never shipped? Who's keeping track of those?"), git and GitHub issues became the sole record. Every unmerged branch must carry its issue number and sit in one of five explicit states, swept via `node tools/unshipped-report.mjs` (`ops/PROTOCOL.md`).
- **Size the work to the machine:** after eight concurrent builders drove the 12-core M2 Mac load average to 20-60 for six hours (film captures dropped from ~22 fps to 1.4-4 fps, frame cost swung from 30 ms to 312 ms, tests hit 60 s timeouts): "Are we learning here that you were running too many tasks in parallel and the overall delivery was massively slowed because of the contention on the machine?" Heavy-job builders are capped at 3, load is checked via `uptime` and `tools/heavy.sh status`, and releases/measurements run on a quiet machine (`ops/PROTOCOL.md`).
- **Filming principle:** "when you're taking shots of vehicles, the vehicles look like they're organically present in the scene and not like they were dropped in, throttle ramped up, etc. on the starting frame" and vehicles must be "driving naturally at the first frame of each shot." Every captured shot prerolls before frame 1 and verifies steady motion or settled rest from the trace before review.
- **Weekly video priority lane (2:25pm Pacific):** "the film renders are authorized for priority when they need it," strictly per owner request from either the coordinator or weekly video thread (`MIRA_HEAVY_PRIORITY=1`, never default, release jobs still outrank it).

## Thursday 10 December: fleet-wide tire standard, Option A Hybrid (`#451`)

**Decided** by the owner: wheeled vehicles use a smooth tire carcass plus the unified procedural `tyre` TSL shader with zero 3D crown lug stacking (`tyreBumpScale = 1.0`), adding macro 3D outer-shoulder buttress lugs strictly on heavy off-road tires and dropping all lugs on LOD1/LOD2. Enforced by `tests/vehicles2/fleet-tire-standard.test.ts` and documented in `src/vehicles/PATTERN.md` Rule 10 and `docs/ART-STYLE.md`.

## Wednesday 9 December: generic vehicle liquid FX and weekly executive progress update

**Decided** by the owner:
- **Generic liquid interactions (`#498`):** never gate splashes, spray, wakes, ripples, wet sheen, or liquid audio on vehicle kind names or fixed wheel count; derive them from `Vehicle.getWaterWheels`, collider bounds, mass, beam, wet footprint, and `liquidAir` (`tests/water/vehicle-water-fx.test.ts`).
- **Weekly executive progress update:** runs Wednesdays at 8:00 AM PST for the exact 7-day window in a 450-500 word executive format for CTOx peers, with an audited scorecard counted from local sources and no Verification Gaps section (`ops/PROTOCOL.md`).

## Tuesday 8 December: build size gate, zero reference meshes, anchor sync, and player-facing notes

**Decided** by the owner:
- **Build size and zero embedded media (`#476`):** no video/animation binaries (`.mp4`, `.mov`, `.webm`, `.avi`, `.gif`), GLBs, or dead images in `dist/`; enforced by `tools/build-size-check.mjs` (then 21.0 MiB raw and 8.2 MiB gzip; `<= 250 KiB` per non-share-card image). The totals were raised to 23.5 MiB raw and 10.5 MiB gzip (20 December 2026, `f05390542`, `#762`), and the owner then set the gzip total to a round 10 (24 December 2026, `#1000`), so they are now `<= 23.5 MiB` raw / `<= 10 MiB` gzip, and checked vehicle model files were allowed by `#783`. `LIMITS` in the tool holds the current numbers, and `docs/PERFORMANCE-STANDARDS.md`, section 9, lists them.
- **Zero third-party reference meshes in git:** keep downloaded `.glb`/`.fbx`/`.blend` files strictly in `/tmp/` and never commit or cite them.
- **Vehicle anchor sync (`#474`, `#475`):** geometry/silhouette/ride-height/cabin changes must update cameras, `noseLocal`, `towHitchLocal`, weapon/thruster ports, lamps, hubs, and cockpit cutouts in the same change (`src/vehicles/PATTERN.md` Rule 9).
- **Edited player release notes:** after a day's Updates heading listed dozens of technical bullets ("Focus on how it impacts the player's experience, not just a boring list of technical changes. Make it engaging, snarky, and worth reading"), every release day carries an edited `release-notes/days/YYYY-MM-DD.md` summary (1-3 plain paragraphs, Terran Labs/Freed voice, no technical jargon or banned words; `release-notes/README.md`).

## Friday 4 December: living documents, performance standards, shared card UX, and beta previews

**Decided** by the owner:
- **Living documents:** standards whose numbers evolve (`docs/PERFORMANCE-STANDARDS.md`, `docs/ART-STYLE.md`) are tracked in `docs/living-docs.json`, updated in the same change, synced via `node tools/living-docs.mjs sync`, and state only settled facts (never presenting proposals as rules alongside open questions).
- **Performance standards & discrete LODs:** `docs/PERFORMANCE-STANDARDS.md` and `.claude/skills/mira-performance/SKILL.md` govern budgets; levels of detail are discrete per object by proximity and graphics level, never one mesh thinned by graphics level.
- **Shared card, modal, and overlay UX:** all modals/sheets/overlays use the global smoked-glass chrome (`card-chrome.css`, `theme-halo.css`, `glass.css`), `button.card-close` with `CARD_CLOSE`, domain icon reuse, and hide the right rail while open.
- **Beta preview defaults (superseded 13 December by `#680`):** originally directed preview features to default on via `betaDefault`; replaced on 13 December by strict beta/production parity.

## Thursday 3 December (tightened 6 December): art style guide and foreman coordinator model

**Decided** by the owner:
- **Art style direction:** `docs/ART-STYLE.md` and `.claude/skills/mira-art-style/SKILL.md` govern all visual craft; major lava, fire/smoke FX, cockpit, and morph reworks require 3 visual previews (`publish_preview` with `variantSet`) before merge.
- **Foreman coordinator triage:** the coordinator stays unblocked as a factory floor foreman, triaging owner messages immediately, delegating deep dives/heavy runs to parallel workers across isolated worktrees, avoiding `schedule()` waits that stall Vorteo's owner queue, and surfacing decisions via global Question Cards (`ops/PROTOCOL.md`).

## Monday 30 November: panel scroll header rules hide at top and fade in on scroll

**Decided** by the owner, in their words: "Anywhere we have vertically scrolling contents inside of panels and we're showing these gradient-style lines to delineate between the fixed title and the scrolling contents, you need to hide the line when the contents are at the top, and you need to smoothly, rapidly fade the line in as the contents are scrolled down. Ensure this pattern is applied consistently everywhere and is described in our agent's UX instructions to be applied consistently for future systems as well."

**Why.** At `scrollTop = 0`, nothing is scrolling under the fixed header, so an always-visible divider line creates unnecessary visual separation; revealing the `--rule` hairline only once contents begin moving under the title gives clear depth when scrolling while keeping resting panels clean.

**What it changes.** Shared CSS in `src/ui/card-chrome.css` renders header divider hairlines via `::after` controlled by `--scroll-rule-opacity` (`0` at `scrollTop <= 0.5 px`, fading in linearly over `16 px` of scroll with a `120 ms ease-out` opacity transition, instant under reduced motion), driven centrally by `mountScrollBoundaryFades` (`src/ui/scrollBoundaryFade.ts`). Applied across all in-game sidebar cards, Lobby Settings, Report a bug, and any future panels carrying `data-scroll-header-rule`, and documented in `AGENTS.md`.

## Friday 27 November: GitHub issues are the backlog, and physics needs a real browser drive

**Decided** from the owner's standing directions for factory handover and after a water rework passed every unit test yet sank in the game.

**What it changes.** GitHub issues are the sole backlog (`ops/BACKLOG.md` and `ops/LANES.md` are history only). Every physics change requires one real drive in a browser against `main` before it is reported as working.

## Wednesday 25 November: beta first, production on the owner's approval

**Decided** by the owner, in their words: "We should also now introduce beta versus production
releases for Mira. The next release after this one should be a beta and should not go prod until
I physically approve it for production release. You should add beta.mira.cc for testing beta
builds."

**What it changes.** Every release after v26.11.2500 ships first to https://beta.mira.cc/ (the
staging Worker, with its own rooms) and is promoted to production, byte for byte with no
rebuild, only when the owner approves that version in their own words. The protocol, the
commands and the hotfix path are in ops/RELEASE.md.

## Tuesday 24 November: failed physics downloads retry automatically

**Decided** by the owner, in his words: "failed physics downloads should retry automatically".

**Why.** A dropped connection while the physics engine downloads used to leave the player
with a reload message, even when the next request would have worked.

**What it changes.** This replaces the "no fallback" rule of 15 November (9:32am entry). A
failed download of the physics engine now retries by itself, five tries with backoff, with
one line on the loading veil and a Try again button after the last try (v26.11.2403). The
single load path is unchanged: one streaming compile of one file, and no second path.

## Monday 23 November: diagnostic link switches stay in every production release

**Decided** by the owner, in his words: "I love all your URL params to test different
parameters in the game. Please continue leaving these in for all future production releases
so we have field diagnostic capabilities from this point forward."

**Why.** The black flashes on his iPhone could not be reproduced on our machines. Link
switches let him turn one thing off at a time on his own phone, and that is how the flashes
were traced to sun shadows on Safari WebGPU (v26.11.2304). A bug seen only in the field
needs field switches, and they must still be there the next time.

**What it changes.** Diagnostic link switches ship in production and stay: none is stripped
when the bug it served is closed. Each is read once at start, changes nothing when absent,
and is named in the copied Diagnostics report. A new device-specific gate gets a switch to
turn it on and off. The set on 23 November: ?webgl=1, ?gfx=N, ?diag=1, ?blank=1,
?shadows=0, ?shadows=1, ?shading=0, ?post=base|off, ?samples=1, ?lowrest=1, ?freeze=1, ?ui=flat, ?gpuTrace=1,
?frameCanary=1, ?frameProbe=1, ?canvasBackdrop=1, ?presentHold=1, ?canvasAlpha=opaque, ?presentLate=1, ?frameCap=30, ?shadowUpdate=once|2, ?shadowCascades=1, ?shadowMap=512|1024|2048, ?shadowColor=0, ?shadowFilter=hard, ?shadowFade=0.
They are also rows in Performance, Diagnostics, Field switches (src/core/fieldSwitches.ts).
The rule is in AGENTS.md.

## Wednesday 18 November: nothing but physics moves a player for where they drove

**Decided** by the owner after `v26.11.1802` automatically uprighted his buggy in a lava pool: "This is a non-violent game. There is no death... It's about exploration." (Follows the 17 November rescue rework approving in-fiction physics help via grapple and bot tow cords.)

**What it changes.** The game never moves, resets, or respawns a player's vehicle because of where they drove. Lava and water act by physics only, `Vehicle.uprightRescue` never fires in or over liquid, reloads resume saved poses in liquid, and broken-state safety nets log as bugs (`src/core/rescueLog.ts`). Enforced by `tests/vehicles2/no-reset.test.ts`.

## Monday 16 November: test what must stay true, report what is tuned

**Decided** by the owner after a night in which checking the checks took longer than shipping the game.

**What it changes.** A test earns its place only if its failure means a player hits a bug. Invariants block releases and stay green; tuning does not block and handling is reported (`npx tsx tools/handling-report.ts`); validation scales with risk; tests run directly through `tools/heavy.sh` with no bespoke wrappers.

## Monday 16 November: code under PolyForm, creative work under CC BY-NC-SA 4.0

**Decided** by the owner. The code keeps the PolyForm Noncommercial License 1.0.0. The
creative work is added under Creative Commons Attribution-NonCommercial-ShareAlike 4.0
International, attributed as "Syn3h by Terran Labs, https://www.syn3h.com".

**Why.** Creative Commons recommends against its licences for software, and they grant no
patent licence, so PolyForm stays the right fit for the code. CC BY-NC-SA fits the
writing, meshes, images and videos, and its share-alike term keeps remixes of them open.

**What it changes.** `LICENSE-CC-BY-NC-SA.md` holds the official, unmodified legal code.
`NOTICE.md` says which parts fall under which licence, that a file which is both is code
while its shared output is creative work, that third-party components keep their own
licences, and that neither licence covers the Syn3h name or logo. The README and the About
screen name both licences. `LICENSE.md` and the package's SPDX identifier are unchanged.
Outside contributions now need an agreement that covers both licences; none exists yet.

## Sunday 15 November, overnight: normal-entry features and continued coordination

The owner directed all developed features to default on without special URLs. This
supersedes the earlier default-off policy. Keep player controls and performance tiers;
explicitly identify unfinished features and validation gaps. Do not treat mutually
exclusive vehicle, biome, music or interface choices as switches that must all be on.

The owner established an overnight goal: finish existing assignments, then improve
performance tiers and diagnostics, cursor-locked UX with minimap-edge vignettes, gear,
playful bots, multiplayer reliability and visibly transparent water. Diagnostics should
show FPS and history, rendering factors, detected hardware and rendering failures.
Sustained poor performance should offer one floating control to ignore advice or lower
the rendering tier. Prepare the morning brief at 8am Pacific.

## Sunday 15 November, overnight: deployment occupancy and generated wind

The Orchestrator relayed the owner's direct instruction never to hold deployments
because someone is in a lobby. Frozen-build validation, public checks and immediate
rollback remain required. Occupancy is no longer a release gate.

The owner answered the wind question: generated wind only. UX owns removing the recorded
wind layer. This supersedes the recording-retention rule for wind only; the music
and laser recordings remain.

## Sunday 15 November, 11:33am Pacific: full version numbers, and a frozen build for judges

**Decided** by the owner. Builds are named by their full version (v26.11.1503), not by an
integer release number. Judges must be able to load the build frozen before noon by a
version parameter on www.syn3h.com, so he can keep building and shipping after noon while
the project is judged fairly against others finished at noon. The functionality ships
before noon.

**What it changes.** v26.11.1503 (live since 11:20am) is the build frozen before noon. The
Orchestrator adds version-addressed serving to the site, with a direct frozen link as the
fallback, and does not ship a protocol change that would force a frozen build to reload.
Later releases must keep earlier frozen versions loadable.

## Sunday 15 November, 11:24am Pacific: licensed under PolyForm Noncommercial 1.0.0

**Decided** by the owner: "Update our Git repo with the PolyForm Noncommercial." He wants
people free to extend the game but not to make money from it without a licence from him.
The public repository had no licence at all.

**What it changes.** `LICENSE.md` holds the official, unmodified text; `NOTICE.md` carries
the required notice and how to ask for a commercial licence; the README and package
metadata name it. Syn3h is source-available, not open source in the strict sense.
Contributions from others will need a short agreement so he can license the whole
commercially. The copyright holder is written as Terran Labs unless he says otherwise.

## Sunday 15 November, 10:45am Pacific: three places to look, one dev preview with everything

**Decided** by the owner: "Eliminate all the outstanding extraneous previews. We should only
have the live site, the live dev preview, and the vehicle lab. Merge all latest work into
the live dev preview ASAP." He is told through Open questions when it is ready. Finishing
the interface is his highest priority for the remaining hour.

**What it changes.** One dev preview serves the integration branch and receives every
lane's work as it passes typecheck and unit tests. The UX, Post Effects, water and other
lane previews are stopped through the broker; lanes verify on local servers. The release
check stays separate and still runs every browser check. The second build freezes when the
interface work arrives green or at 11:10am, whichever is first, and sheds from the bottom
of his priority list. Release 6 went live at 10:19am.

## Sunday 15 November, 9:32am to 9:45am Pacific: physics engine loading, and a lobby of planets only

**Decided** by the owner.

- The physics engine loads alongside the lobby and ships as a separate compiled file, in
  today's demo release if it can be done safely.
- No fallback if it fails to load: the player is told the game could not load and to reload.
- The lobby offers no vehicles, only planets to click. Vehicle choice lives in play.

**What it changes.** Performance builds one loading path for the engine and a reload
message for failure. The tank is not added to the lobby; the in-play selector lists all
four vehicles. A lobby that is interactive before the engine arrives needs a startup
restructure and follows the demo. Release 6 was cut early, at about 9:40am, to take the
recorded audio off the live site sooner.

## Sunday 15 November, 9:05am to 9:40am Pacific: pause, panels and touch stick

**Decided** by the owner, in four messages.

- The game does not run in a background tab: audio fades out and pauses, and nothing
  consumes CPU.
- Escape with the cursor already free pauses, with a floating "Paused. Click to resume"
  message and all audio fading to zero over about 500 ms.
- Panels being open or closed is a function of cursor locking alone; there is no separate
  panel state. Locked means driving with panels closed; free means panels open.
- The touch joystick floats: it appears where the first drag begins, with no permanent
  stick in the lower left.

**What it changes.** One pause controller serves both the hidden tab and Escape. UX removes
the stored panel state and defines the single equivalent state for touch. What other
players see when a guest or the host is paused is still to be decided by the Orchestrator.

## Sunday 15 November, 9:15am Pacific: one approved design per vehicle in the noon release

**Decided** by the owner: "In the version we're shipping at noon today, there should only be
one approved hovercraft, buggy, tank, and jet. You shouldn't be saving old versions that are
loaded into the game."

**What it changes.** The noon release offers four vehicles with one design each. Alternate,
study and superseded designs are not loaded, bundled or reachable by sliders, links, saved
settings or bots; the vehicle lab stays out of the production build. The hovercraft and tank
ship in their current model-based form, since he has not approved a generated body for
either. Design-selecting parameters on the hovercraft and tank branches stay out of the
candidate.

## Sunday 15 November, 9:02am Pacific: new vehicle designs are announced as questions

**Decided** by the owner, in the Hovercraft lead's thread: "Send me a global question
message whenever new vehicle designs are available, including for the hovercraft, tank, any
other vehicles. Apply this as a rule in the vehicles thread."

**What it changes.** When a design round is verified live in the shared vehicle lab, its
lead asks him through Open questions, with the designs as options and the lab link. The
Vehicles lane records the rule and passes it to every vehicle lead. A lead copies the
Foreman when it asks.

## Sunday 15 November, 9:05am Pacific: gear names and looks approved

**Decided** by the owner. Player-facing names: Plasma Tag (was tag beam), Plasma Thunder
(was Big Red), Chaser (was Pesters), Grapple (was Bungee), Yoink. He approved the Weapons
lane's first recommendation for each item's look and synthesized sound. Internal
identifiers and wire messages stay as they are. At 9:22am he added: the Syn3h Buggy is
called simply the Buggy, now that the classic buggy is gone.

## Sunday 15 November, 9:00am Pacific: the rule is what the running game loads

**Decided** by the owner: "Binary assets in the codebase are okay. Binary assets that get
loaded into the running game are unacceptable."

**What it changes.** The release check is defined by the requests a scripted play session
makes, not by what the repository holds. Install icons and the share card stay as checked
in, because the game never loads them; no build-time generation is needed. Fonts are
loaded at run time; he then chose to keep Barlow, trimmed to the weights used, as a
standing exception. The vehicle models kept for noon are the one dated exception. The physics
engine's compiled code is classed as code, not an asset, and is reported to him with its
size so he can object. `AGENTS.md` is updated.

## Sunday 15 November, 8:55am Pacific: classic buggy removed; live models stay for noon

**Decided** by the owner, answering the Foreman's question on the 1.7 MB of vehicle models.

**What it changes.** The classic buggy leaves the game now, with its model files; old room
links and saved sessions that name it fall back to the Syn3h buggy. Unused model files and
the two dead textures are deleted. Models the game still loads (Syn3h buggy, tank and
treads, hovercraft) stay for the noon release on an explicit approved list and are replaced
by generated vehicles after the demo. Questions on the install icons, the share card and the
Barlow font are still open with him.

## Sunday 15 November, 8:20am Pacific: no recorded audio or baked textures ship

**Decided** by the owner: "There shouldn't be any pre-generated textures, audio files, or
any other large binary data." He asked why the release 5 lobby plays the recorded music
and not the synthesised score.

**Why it happened.** The audio code defaults to the Space Station recording; the generated
score was an opt-in choice in the music selector. That followed the earlier rule that his
recorded originals stay, which this decision withdraws.

**What it changes.** The generated score becomes the default and only music, lobby
included. The four recorded tracks, the three recorded cues, the unused wind recording and
the two vehicle textures leave the build; cues are synthesised. A release check will fail
on any shipped audio file or non-required image. Install icons and the share card stay
because platforms require bitmaps. Vehicle meshes (about 1.9 MB) are kept for the noon demo
and put to the owner as a separate question. `AGENTS.md` is updated to match. Not live:
release 5 still plays the recording until a successor passes its checks.

## Sunday 15 November, overnight: coordinated validation queue

After host load exceeded 40 and preview validation stalled, the Orchestrator removed
the load-based throttle bypass. Every heavy job now takes one of three machine-wide
slots. Each lane runs one queued job with at most two test workers during recovery.
Release jobs use the same queue. The temporary blanket heavy-job hold has been cleared.

## Saturday 14 November, about 11:15pm Pacific: roads are worn tracks except on the alpine world

**Decided** (Terrain Lab thread, relayed by the Orchestrator). "I don't think anything
other than the alpine forest should have the clean asphalt road with edges". Every planet
but alpine draws its roads as worn tracks. On trunk; not in release 3.

## Saturday 14 November, 11:26pm Pacific: the throttle comes back in a gentler form

**What happened.** Lifting the throttle at 10:13pm raised load to 30 to 45. The preview
broker's health checks time out at that load and it fails closed, so every preview link
went down at about 11:10pm. The device list had not changed; nothing needed re-approving.

**What changed.** Heavy jobs now run at low priority, vitest is capped at three workers a
run, and jobs queue above a load of 8 with five slots. The Foreman restarted the game,
dashboard and vehicle lab previews through the broker on the owner's request. If the
owner wants no throttle at all, the cost is that his preview links drop under load.

## Saturday 14 November, 10:25pm to 10:35pm Pacific: four decisions in the Foreman thread

1. **Releases may go public overnight unseen.** "Yes. All new releases may go public
   overnight without me looking at each one. Keep shipping as fast as you can." The
   Orchestrator ships on its own checks, rolls back at once if a check on the live site
   fails, and keeps the fixes only build ready.
2. **The judges' hand-over at noon** is the public address https://www.syn3h.com/ and the
   GitHub repository link. Nothing else needs preparing.
3. **Weather is a go.** Wind as a real force on vehicles, zorb balls especially; a
   generated wind sound heard relative to the camera, so a chase camera behind a fast jet
   hears it too; and more fog on "pretty much all worlds, unless there's a world like a
   moon that really doesn't need fog". A Weather Lab lane owns it. The owner authorised new
   Codex workspaces, but the platform does not let the Foreman start Codex threads, so the
   lane started on Claude 1 for him to move.
4. **No "(AI Generated)" line on published releases,** "past, present, and future". It is
   removed from the two live GitHub releases, the notes files and the tool. This is an
   exception for release notes; his general rule for other posts stands.

## Saturday 14 November, about 10:15pm Pacific: no cut-off; build and ship as fast as possible; noon is the hand-over

**Decided** (Terrain Lab thread, relayed by the Orchestrator). "Tell the Orchestrator to
eliminate its cutoff and just continue building and shipping everything as fast as we
possibly can. I'm going to be hand-managing this. I'll decide what the cutoff is tomorrow.
Our final deadline cutoff is at noon. that's when the judges need this handed over."

**What it changes.** The 9am Sunday cut-off for release 3 is gone, and so is the Foreman's
"nothing after 10am" limit; the owner sets the cut-off himself on Sunday. Trunk keeps
landing as fast as the gate allows. Open, asked of him at 10:25pm: whether "shipping"
includes public releases to www.syn3h.com that he has not looked at, and what the judges'
hand-over at noon consists of. Until he answers nothing is deployed. Also approved in that
thread: six new planets (Archipelago, Ice moon, Obsidian, Badlands, a low gravity Moon, a
Methane swamp).

## Saturday 14 November, 10:10pm Pacific: unthrottle, and review every half hour

**Decided.** The owner asked why there is a throttle at all and for everything to be
unthrottled, and for a review every half hour of optimizations made, problems smoothed
out, and help needed from him.

**Why.** At 10:08pm the three heavy job slots were full with about fourteen jobs waiting,
while load was 14 on 12 cores and memory was 92 percent free. Trunk merges had fallen
from 33 an hour to 2.

**What it changes.** The throttle becomes load aware: jobs run at once while the machine
has room, and queue for one of eight slots only when load passes 12. The gate helper gets
its own slot. The Foreman reviews every half hour through the night.

## Saturday 14 November, 10:40pm Pacific: releases tell the story of the build; one GIF frame per scene

**Decided.** The GitHub releases should tell the story of the project from its start, in
more granular steps than the two public releases. The owner allowed deleting and
recreating the existing ones. The showcase GIF holds exactly one frame per composed scene.

**What it changes.** Fourteen releases, one per chapter of the day: twelve milestone
builds, each marked as not released publicly, then the two public releases, renumbered
v26.11.1412 and v26.11.1413. Each has a short narrative of what happened in that stretch
and screenshots of the game as it was then. The GIF is rebuilt with eight frames.

## Saturday 14 November, about 10:30pm Pacific: the pointer steers the camera

**Decided** (UX thread, relayed by the Orchestrator). "Our interface should capture the
cursor. Moving the cursor around should orbit the camera while driving, unless Escape is
tapped."

## Saturday 14 November, evening: four decisions made in lead threads

Relayed by the Orchestrator at 9:30pm with the owner's words as the leads quoted them.

1. **No large vegetation on any world** (Terrain Lab thread). "The alpine trees look
   absolutely ridiculous, and they're destroying it for me. Eliminate all large vegetation
   such as trees from all worlds, eliminate cacti, etc."
2. **Planets are drawn larger than true** (Terrain Lab thread). "Yes, definitely draw
   planets larger than true." Roundness defaults to 0.4, so the summit shows from every
   spawn pad. This settles the opening view gate, pending his look at the comparison page.
3. **Wrapping is always on** (Terrain Lab thread). "Wrapping should not be optional.
   Wrapping is a core feature." The wrap switch is deleted. Consequence: round planets
   cannot ship without the wrap, so the full trunk option depends on the seam checks.
4. **The galaxy lobby replaces the panel lobby** (UX thread). "Replace the lobby ASAP",
   "Don't hold back. Try shipping the full Galaxy Lobby now". It is the default on trunk,
   with the panel lobby as fallback.

## Saturday 14 November, 9:10pm Pacific: calendar versions, release notes and GitHub releases, as in Freed and Vorteo

**Decided.** Syn3h adopts the versioning, release notes and GitHub tagging used by Freed
and Vorteo. Every earlier production release is published retroactively as a tagged
GitHub release with full notes and screenshots.

**What it changes.** Production versions are `YY.M.DDBUILD` with a `v` prefix, the build
counting from 00 each day: release 1 becomes v26.11.1400 and release 2 becomes v26.11.1401.
The `release-N` tags stay, because the release, rollback and domain tools use them. Notes
live in `release-notes/releases/` and follow Freed's shape: the "(AI Generated)" line, a
one line deck, features, fixes, how to play, known issues, and screenshots captured from
that release's own frozen build. The release script writes the version into the build
file and drafts the notes; the showcase GIF attaches to the same GitHub release.

## Saturday 14 November, 9:05pm Pacific: every production release makes a showcase GIF for the README

**Decided.** As in the Freed project, each production release generates an animated GIF
of the game's best scenes, and the GitHub README embeds it. The owner named bots, visible
tag beams, the lobby and vistas, and left the rest to the Foreman's judgment.

**What it changes.** A capture tool renders a fixed list of scenes from the frozen release
build, assembles a looping GIF and uploads it with the stills to a GitHub release for the
release tag. The README embeds the latest release's GIF, so it follows production without
further commits. A failed capture is reported loudly but never blocks or undoes a release
that is already live. The first one is made for release 2 without redeploying. The README's
own wording is brought in line with the no violence rule at the same time.

## Saturday 14 November, 8:40pm Pacific: keep building overnight, decide the demo build in the morning

**Decided.** No feature freeze tonight. Lanes keep building overnight. Which build runs the
demo is decided on Sunday morning.

**Why.** The owner wants as much of the vision as possible in front of the audience. The
Foreman recommended a freeze at 9:30pm with one approved release by 10am; he chose to
keep going.

**What it changes.** Release 2 stays public overnight. Nothing deploys overnight, because
the bar for release 3 needs the owner's eyes. So that the morning decision is a choice
between tested things, the Orchestrator keeps three options ready: release 2 as it is; a
fixes only build (release 2 plus the worded loading veil, the bounded start and any
defect fixes); and full trunk. Standing limits: no release while anyone is playing, none
after 10am Sunday without the owner's word, and the opening view must show the volcano.
The Foreman sweeps hourly overnight and has a morning brief ready by 8am.

## Saturday 14 November, 6:25pm Pacific: cut over syn3h.com as soon as possible

**Decided.** "Cut over ASAP." The owner gave his word for the domain switch without
waiting to see release 1 on the workers.dev address first.

**Why.** He wants the game on the domain tonight. The Foreman had recommended he
see release 1 first; he chose speed. Rollback takes about a minute.

**What it changes.** As soon as Cloudflare access exists: ship release 1 from the current
candidate, and if its automated checks pass on the workers.dev address, export the zone
and attach www.syn3h.com at once with the owner approved flag. The automated checks still
gate the switch; the owner's viewing does not. Scope is www only; the apex redirect and
all mail records are untouched. Account facts from his screenshot: workers.dev subdomain
af-4e7, no existing Worker named syn3h, free plan at the time.

## Saturday 14 November, about 6:15pm Pacific: wild shores, and wings float you out

**Decided** (in the Terrain Lab thread, relayed by the Orchestrator).

1. Shores stay wild. Guaranteed beaches were built and reverted on the owner's word.
2. "Buggies should float very aggressively when their force field wings are deployed. This
   allows them to climb out of any situation." Wings are the way out of steep coasts and of
   lava.

**What it changes.** The Vehicles lane builds the aggressive wing float, with captures
required. UX adds a HUD hint. No terrain work on beaches.

## Saturday 14 November, 5:32pm Pacific: Cloudflare Workers Paid, and keep the relay

**Decided.** Build production on Cloudflare Workers and pay the 5 USD a month for Workers
Paid. The room server stays a WebSocket relay; no switch to WebRTC peer to peer tonight.

**Why.** The free plan's 100,000 room requests a day would be spent in about two hours of a
full room, and tonight's testing shares that day with the demo. Peer to peer fails on
phone and venue networks and would replace tested code the night before the demo.

**What it changes.** The owner upgrades the account. Release 1 still waits for Cloudflare
access on this machine. A packet loss study and a venue fallback runbook are in flight.

## Saturday 14 November, about 5:15pm Pacific: no death or violence in any world

**Decided** (in the Terrain Lab thread, relayed by the Orchestrator). No death or violence
in any world. Lava is sticky and makes things glow. Vehicles are indestructible.

**What it changes.** King of the Hill no longer eliminates: a vehicle in lava is stuck and
glowing, then returns to its pad or drives out slowly. The Orchestrator is routing this to
Multiplayer, Vehicles, UX and Bots. Laser tag: decided at 5:22pm. The mechanic stays and is
renamed tag beams, with no weapon wording anywhere in the interface.

## Saturday 14 November, about 5:15pm Pacific: classic buggy is off the MVP

**Decided** (in the classic buggy thread, relayed by the Orchestrator). The classic buggy
lane is closed and the vehicle is off the MVP. Its post-MVP list is `TODO.md` at the repo
root. Open: whether it stays selectable in the lobby.

## Saturday 14 November, about 5:15pm Pacific: threads the owner switches may run on Claude 2

**Observed, not yet confirmed by the owner.** The UX, jet and hovercraft threads report
that the owner moved them to Claude 2 himself. The Orchestrator and Foreman treat that as
his choice for those threads. Neither starts anything on Claude 2.

## Saturday 14 November, 5:00pm Pacific: production replaces the current syn3h.com tonight

**Decided.** The production release of the new game replaces the site now at syn3h.com,
tonight. (The owner's message said "synth.com"; the Foreman read that as syn3h.com and
asked him to correct it if wrong.)

**Why.** The owner wants the new game to be what the domain serves.

**What it changes.** Production's address is syn3h.com, not only a workers.dev address.
Facts checked at 5:00pm: the domain's DNS is already on Cloudflare; the apex redirects to
www; www serves a page titled "Syn3h - A Community of Creators"; the domain receives email
through Google, so mail records must not be touched. Order of work: ship release 1 to the
workers.dev address and verify it, record the existing DNS records for rollback, then
attach syn3h.com and www to the Worker. Blocked on Cloudflare access. The cutover itself
waits for the owner's word after he has seen release 1.

## Saturday 14 November, 4:57pm Pacific: pause the classic buggy and tank leads

**Decided.** The classic buggy and tank lead threads are paused for tonight. Their branches
and threads are kept.

**Why.** Machine load reached 50 to 69 on 12 cores with ten lanes running. Neither vehicle
is on the demo's critical path.

**What it changes.** Eight lanes remain. Both paused leads were told to stop their
processes, commit work in progress and report what they found. Only the owner or the
Foreman resumes them. Heavy jobs on all lanes go through `tools/heavy.sh`, three at a time.

## Saturday 14 November, 4:45pm Pacific: the stable channel is production on Cloudflare

**Decided.** The frozen demo build is called the production release and is served from
Cloudflare. Cloudflare is updated each time a new production release ships. There is no
separate stable preview link.

**Why.** The preview service would not start a third link, and a Cloudflare deployment was
needed anyway so the audience can join from phones. One channel does both jobs.

**What it changes.** Protocol rule 6 now reads live preview and production. The Orchestrator
ships production releases: a green, tagged milestone, frozen with the promotion script,
deployed from that frozen copy, then checked with the multiplayer smoke test against the
public address. The Multiplayer lead prepares and verifies the deployment. This decision is
the owner's go ahead to deploy production releases. It is blocked until Cloudflare access
exists on the machine: `wrangler whoami` reported not authenticated at 4:46pm.

## Saturday 14 November, 4:33pm Pacific: start all six empty lanes

**Decided.** Start threads now for Multiplayer and all five vehicle leads (Syn3h buggy,
classic buggy, jet, hovercraft, tank).

**Why.** Maximum parallelism for tonight's push. The Foreman recommended starting only
Multiplayer and the Syn3h buggy until the owner had driven the game; he chose all six.

**What it changes.** Six new lead threads run on Claude 1 with Opus, each in its own
workspace and worktree, as peers of the Orchestrator. Ten lanes now hand off to one
merger, so protocol rules 3 (lane tests only) and 4 (batched merges) are no longer
optional. All six lanes draw on the Claude 1 quota alongside the Orchestrator and Terrain
Lab.

## Saturday 14 November, 4:27pm Pacific: the Foreman coordinates and reports

**Decided.** The Foreman is the owner's single point of coordination and reports on the
work in every other Syn3h thread. The owner plans a five hour push, to about 9:30pm
Pacific, to advance as much of the whole vision as possible.

**Why.** Twelve workspaces now exist. He wants one thread to think in and one place to
hear what is happening.

**What it changes.** The Foreman sweeps every thread about every half hour and reports
what is playable, broken, or waiting on him. The coordination rules are in
`ops/PROTOCOL.md` and the lane map is in `ops/LANES.md`. The chain of command in
`FOREMAN-BRIEF.md` stands: the Foreman directs the Orchestrator only.

## Saturday 14 November, 4:24pm Pacific: publish the repo

**Decided** (in the Orchestrator's thread). The `syn3h` repository goes public now.

**What it changes.** The Orchestrator is carrying this out. The API keys committed in two
other public repositories still need revoking by the owner.

## Monday 16 November, about 10:28pm Pacific: generated skins for every vehicle

**Decided** by the owner, in the generated-vehicles thread: "You are authorized to ship
generated skins for all vehicles now, including the buggy."

**What it changes.** The game loads no vehicle model files: the buggy is generated in code,
and the tank's legacy model path is deleted. The model files move from public/models to
tools/models as source material, never copied by the build, and the run-time asset check
fails on any model request. This supersedes, from the release that ships veh/generated-vehicles,
the entries above that kept the hovercraft and tank in model-based form for the candidate,
that named the vehicle models as the one dated exception, and that kept the live models for
the noon release.

## Saturday 26 December, 8:39am Pacific: global no-hover-lift button rule and unified pillbox inputs (#1353)

**Decided** by the owner during the dev build playtest (`77e24871f`): never move any button
upward on the screen when hovered; make frosted hover glow and press response physically
consistent across every button in the UI; match the Settings quality selector to the 44 px pill
height and capsule radius without step dashes underneath; put field labels inside the left of
unified pillbox text inputs in a smaller font than user input (with Name's dice integrated
inside the right end behind a vertical divider); keep switch ON states subtle and elegant;
rename `Mute audio` / `Mute music` to `Audio` / `Music` with ON = audible and OFF = `muted`;
shorten `Bots may play with me` to `Bots play with me` on one line with `Show my location to
other players` directly underneath; and keep Phone Home slightly shorter with a larger
borderless UFO icon and a tactile press animation.

**What it changes.** Standing UI rules in `src/ui/AGENTS.md` and a blocking style scan in
`tests/ui/ui-polish-consistency-1353.test.ts` forbid vertical hover lift on any button across
`src/ui/`.

## Saturday 26 December, 8:57am Pacific: Holodeck default Glass Style (#1353)

**Decided** by the owner after reviewing the lobby buttons, Lobby Settings drawer, and Alpine
holographic world banner: replace the proposed Crystal style with **Holodeck** (`Holodeck | Liquid | Flat`),
making `Holodeck` the first and default Glass Style across both Lobby and in-world UI. Use
subtle, elegant glowing holographic surfaces (dark translucent glass, fine micro-scanlines,
delicate iridescent hairline borders, consistent hover glow and press feel across every button,
icon, pillbox input, and switch) with zero WebGPU glass passes and automatic `backdrop-filter`
blur removal on Minimal and Low tiers (`data-gfx="0"`, `data-gfx="1"`, `data-ui-frost="off"`,
`data-drive-glass="shed"`).

**What it changes.** `GLASS_HOLODECK = 3` becomes the default in `shared/params.ts` and first
option in `src/ui/glassMaterial.ts`; `html[data-glass-material="holodeck"]` styles all lobby and
in-world chrome uniformly in CSS without adding shader cost.

## Saturday 26 December, 9:00am Pacific: Auto resolution switch and Settings row order (#1353)

**Decided** by the owner during the Settings review: rename `Render resolution` to `Auto resolution`,
present it as a standard toggle switch identical to `Auto quality` directly below `Auto quality`,
hide the manual resolution slider completely whenever `Auto resolution` is on, reveal the slider,
percentage, and pixel dimensions only when `Auto resolution` is off, and move `Frame rate cap`
below `Auto resolution` (and below the revealed slider in manual mode).

**What it changes.** `PerformancePanel.ts` and `performance-panel.css` order the primary Settings
rows as `Auto quality`, `Auto resolution` (plus conditional `.wi-res-manual`), and `Frame rate cap`
in both the in-world Settings panel and Lobby Settings Graphics drawer.

## Saturday 26 December, 9:07am Pacific: grouped segmented radio tracks (#1353)

**Decided** by the owner: adjacent radio and segmented selector options across the entire interface
must display a shared outer highlight region encompassing the full option group, with a bolder inner
highlight on the selected option so grouped controls read clearly as one selector.

**What it changes.** Shared `--seg-track-*` and `--seg-active-*` tokens in `src/ui/theme-halo.css`
and `src/ui/glass.css` wrap `.glass-stops` (`Holodeck | Liquid | Flat`), `.performance-cap-seg`
(`30 | 60 | 90 | Max`), `.wi-seg` (inspector segmented rows, Game mode, Chat tabs), and
`.wi-config-picker`. Recorded as a permanent UX rule in `src/ui/AGENTS.md` and enforced by
`tests/ui/ui-polish-consistency-1353.test.ts`.
