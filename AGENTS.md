# Agent instructions for Mira

Engineering principles that apply to every lane. How the lanes work together is in `ops/`.

## Core engineering principle: generate it, do not ship it

Set by the owner on 14 November 2026.

**Procedurally generate everything we can.** When a thing can be generated at run time and
look as good as or better than a prebuilt asset, generate it. The reasons, in his order:

1. **It loads faster.** A shader, a path or a few numbers arrive in the first bundle. A
   bitmap is a separate request and megabytes on a phone.
2. **It is customisable by the player.** Anything generated from parameters can be given a
   seed, a colour or a slider. A baked image can only be swapped for another baked image.
3. **Fewer bitmaps to pre-generate and embed.** Every embedded image is something to
   licence, regenerate at each size and keep in step with the design.

In practice:

- Reach for shaders, vector paths, CSS, synthesised audio and seeded generators before
  textures, sprites, image files and recordings.
- Expose what you generate through the parameter registry (`shared/params.ts`) or plain
  options with a seed, so it can be tuned and shared.
- A generated thing must earn its place. Measure visual and audio quality as well as cost.
  Preserve supplied originals as source material; retaining a file does not authorize a
  runtime request. Ordinary play prohibits binary asset loading except where explicitly permitted.
  The game and laboratory generate their vehicle meshes. Curated About images
  may load only after deliberate About entry, with zero image requests before that action.
  Lazy loading alone does not satisfy this exception.
- Use current web platform features (WebGPU, WebGL 2, modern CSS, Web Audio) to cut
  load time and improve visual quality. Choose implementation techniques for this
  browser experience and measure their results.
- Measure before claiming a win: bytes shipped, time to first frame, frame cost.
- **Reaffirmed for all assets, with periodic head-to-head review (19 December 2026, `#762`):**
  Always prefer procedural in-game generation for all assets for the immediate future. In the
  blind Alpine conifer comparison (`6 m`, `40 m`, `400 m` under matched lighting), our generated
  fir (`0` bytes downloaded, `9,590` hero / `3,214` mid triangles, painted needle/bark atlas
  and baked hemi-octahedral impostors) beat the pre-made spruce (`8.2 MB`, `41,432` triangles)
  on visual quality, distant silhouettes, load speed and wire efficiency. Keep running honest
  head-to-head comparisons whenever we face new asset classes or pre-generated tech that could
  deliver clearly superior results, and revisit this rule as the tech evolves.
- **Build size and zero embedded media (8 December 2026, `#476`):** Never embed video or
  animation binaries (`.mp4`, `.mov`, `.webm`, `.avi`, `.gif`) or dead/legacy images into the
  deployed build. Curated Welcome/About stills stay lightweight WebP files loaded strictly after
  deliberate entry, with zero requests before entry. Every release must pass the blocking
  `tools/build-size-check.mjs` gate (`<= 21.0 MiB` raw / `<= 8.2 MiB` gzip deployed `dist/`
  excluding `.map` and frozen `v/` releases, `0` video binaries or GLBs, `<= 250 KiB` per non-share-card
  image).
- **Zero third-party reference meshes in git (8 December 2026):** Keep all external reference
  `.glb`, `.fbx`, `.blend` or downloaded model files strictly outside the repository in `/tmp/`
  only. Never commit reference binaries to git or cite them in repository commits, docs or
  source comments.
- **Vehicle camera, grapple, hitch and port anchor sync (8 December 2026, `#474`, `#475`):**
  Whenever any vehicle mesh, silhouette, ride height, wheelbase, track width or cabin changes,
  update and verify its front/rear/ride cameras, front grapple nose tip (`noseLocal`), rear
  tow-hitch receiver (`towHitchLocal`), weapon and thruster ports, lamps, wheel/track hubs and
  cockpit water cutouts in the same change.
- **Vehicle liquid interactions are generic (9 December 2026, `#498`):** never gate splashes,
  tyre spray, wakes, ripples, wet sheen or liquid audio on vehicle kind names or a fixed wheel
  count. Derive them from the vehicle's wheel contract (`Vehicle.getWaterWheels`, every wheel or
  track pod it has), its collider bounds, mass, beam and wet footprint, and its `liquidAir` for a
  cushion or downwash. A new vehicle implements `getWaterWheels` and gets every water and lava
  effect. Held by `tests/water/vehicle-water-fx.test.ts`, which covers every registered vehicle and
  configuration on its own.
- **Fleet-Wide Tire Standard, Option A Hybrid (10 December 2026, `#451`):** every wheeled vehicle
  (Buggy, Omega, Cyber and future wheeled builds) follows Option A Hybrid with zero double-stacking.
  Never stack sculpted 3D crown tread lugs on top of the procedural `tyre` bump shader on the same
  surface (`tyreBumpScale = 1.0` default in `src/vehicles/skins/showroom.ts`). Road and standard
  tires use a smooth tire carcass plus the unified procedural `tyre` TSL shader (dual circumferential
  channels, staggered all-terrain blocks, sipes, and smooth vulcanized sidewall with subtle bead
  ring and upper-shoulder buttresses across f32 and f16 tiers). Heavy off-road tires (Behemoth,
  Cyber Leviathan, and future off-road builds) add macro 3D outer-shoulder buttress lugs strictly on
  the outer sidewall shoulder to break the silhouette while keeping a smooth crown driven by the
  unified procedural `tyre` shader. Distant LOD1 and LOD2 builds drop all lug geometry to plain
  smooth wheels or cylinders within the 2,500 / 500 triangle budgets. Held by
  `tests/vehicles2/fleet-tire-standard.test.ts` and mirrored in `src/vehicles/PATTERN.md` Rule 10
  and `docs/ART-STYLE.md`.

Worked examples: the terrain and its roads, the sky and its scattering, conifers and baked
impostors (`src/world/terrain/conifers/`), vehicle engine voices (`src/audio/`), the lobby
starfield and nebula (`src/ui/Starfield.ts`), the Mira wordmark as one vector path
(`src/ui/brand/`), QR codes (`src/ui/QrCode.ts`).

## Testing principle: test what must stay true, report what is tuned

Set by the owner on 16 November 2026, after a night in which checking the checks took
longer than shipping the game.

**A test earns its place only if its failure means a player would hit a bug.** A test
that fails because someone improved the game is a cost, and we stop paying it.

1. **Invariants block releases.** A vehicle rests upright, does not fall through the
   ground, never produces a non-finite value, can move under input, and survives a
   network round trip. Saves load. Modes follow their rules. These live in `tests/` and
   the suite must be green: a failing test is fixed or deleted the same day, never
   carried as a "known failure".
2. **Tuning does not.** Top speed, acceleration, jump distance, turn radius, drift and
   anything else the owner adjusts by feel must not be pinned to a number in a blocking
   test. A test may assert a number only when the owner would call a change to that
   number a bug. Where a threshold is needed, derive it from the parameter registry
   (`shared/params.ts`) so retuning moves the expectation with it.
3. **Handling is reported.** Measured handling per vehicle goes into the handling report
   (`npx tsx tools/handling-report.ts`) and the release notes, where a surprising change
   is visible without stopping a release.
4. **Validation scales with risk.**
   - Interface, copy, styling: typecheck, the affected tests, one look in a browser at
     phone and desktop size.
   - Physics, bots, world generation: the above plus the full suite.
   - Physics, also: one real drive in a browser against `main` before the change is
     reported as working. Simulation numbers alone have been wrong (27 November 2026:
     a water rework passed every test and sank in the game).
   - Networking and the room server: the above plus a boot of the real Workers runtime
     and the two-player smoke test.
   - Any change to code shared between lanes: the full suite before it is accepted.
   - A release: the tier for its stage, set out in `ops/RELEASE.md` (a light tier for a
     beta, the full set once for production, on the exact beta build). The release tool
     freezes, deploys, checks the public address and rolls back on failure.
   - A look is reviewed from frames at phone and desktop size. Do not add a blocking
     browser check for a look; add one only when a named player-facing fault has recurred.
5. **Run the test; do not package it.** Unit tests and typechecks run directly through
   `tools/heavy.sh`. No bespoke runners, hash pins, receipts or process-closure audits
   around a test that finishes in seconds. If a check needs its own harness, the harness
   is the smell.
6. **One review, of the change.** Review the diff and its result once. Do not review
   test runners, evidence files or another agent's review.
7. **Two failed runs, then fix the product or the test.** Do not gather more
   measurements of a failure that is already understood.
8. **Delete freely.** Before adding a test, name the bug it would catch. When a test
   has needed editing in most changes to its subject, rewrite it as an invariant or
   remove it. Slow tests (over ten seconds) need a reason to be in the blocking suite.


## Field diagnostics: link switches ship and stay

Set by the owner on 23 November 2026 (ops/DECISIONS.md).

Diagnostic link switches are part of the product: they ship in every production release and
stay. Never strip one when the bug it served is closed.

- Each is read once at start, changes nothing when absent, and is named in the copied
  Diagnostics report.
- A new device-specific gate (an effect off on some devices) gets a switch to turn it on and off.
- The set on 23 November: `?webgl=1`, `?gfx=N`, `?diag=1`, `?blank=1`, `?shadows=0`,
  `?shadows=1`, `?shading=0`, `?post=base|off`, `?samples=1`, `?lowrest=1`, `?freeze=1`,
  `?ui=flat`, `?gpuTrace=1`, `?frameCanary=1`, `?frameProbe=1`, `?canvasBackdrop=1`, `?presentHold=1`, `?canvasAlpha=opaque`, `?presentLate=1`, `?frameCap=30`, `?shadowUpdate=once|2`, `?shadowCascades=1`, `?shadowMap=512|1024|2048`,
  `?shadowColor=0`, `?shadowFilter=hard`, `?shadowFade=0`. FIELD_SWITCHES in src/core/fieldSwitches.ts
  is the one list: it feeds Performance, Diagnostics, Field switches, the copied link, the report's
  switch line and the README table. A new switch goes there.
- Lobby switches, kept in production the same way but not in FIELD_SWITCHES, whose rows act on the
  game in play: `?wordmark=N`, `?intro=N`, `?solid=0`, `?white=1`, `?tune=1`
  (src/ui/brand/wordmarkFlags.ts). They shape only the lobby's name and opening, read once at
  start; the README's "Other switches for this visit" table lists them.

## Game principle: nothing but physics moves a player for where they drove

Set by the owner on 18 November 2026, after the game set his buggy upright in a lava pool
he had fallen into on v26.11.1802: "This is a non-violent game. There is no death... It's
about exploration."

**The game never moves, resets or respawns a player's vehicle as a consequence of where
they drove.** Lava, deep water, a fall, being stuck or lying upside down are places to be
and to get out of, not failures the game repairs. In practice:

- Lava and water slow, float, sink and heat a vehicle by physics. Nothing teleports a
  player out, and every vehicle can leave a pool under its own power (a jet's engines are
  dead under water and lava: it floats up, the player turns it to surface nose first, and it
  flies off from the surface, `jet.liquidFloat`, on beta until the owner signs it off, #632;
  a capsized buggy floats back onto its wheels). King of the Hill counts a player in lava as off the hill until they drive
  out; it never sends them to their pad.
- Automatic uprighting (`Vehicle.uprightRescue`) never fires in or over lava or water. On
  dry ground it stays, pending the owner's decision.
- The player's own controls are allowed to move them: Flip upright (the U key, and FLIP in
  BRAKE's place on touch, both offered only while it can act), and the Zorb. So is in-fiction help by physics: bots that tow a stuck player out
  with a cord, and the player's own grapple (the rescue rework the owner approved on
  17 November 2026).
- A reload resumes the saved pose, in liquid too. A rebuild of the same world re-seats the
  vehicle where it is, on the ground or the liquid's surface, whichever is higher. Only
  entering a different world starts at a spawn pad.
- The nets that remain (falling below the world, a non-finite position, tunnelling under the
  ground) are for broken states only. Each one firing is a bug: it is logged to the console
  and the room server's log (`src/core/rescueLog.ts`).
- Bots may hop themselves back to a pad; a bot hop never applies to a vehicle a person drives.

`tests/vehicles2/no-reset.test.ts` holds this: every vehicle held in deep lava and deep water
for a minute, and a buggy on its roof in shallow lava and water, is moved by nothing but
physics; and every vehicle leaves a lava or water pool from its surface and its bed within the
pool's radius at walking pace.

## Working agreement: where the work is and who decides

Set down on 27 November 2026 from the owner's standing directions, so that any agent or
factory picking this project up starts from the same rules.

**The work is in this repository's GitHub issues.** They are the only backlog.
`ops/BACKLOG.md` and `ops/LANES.md` are history. Labels:

- State: `ready-to-merge` (accepted, needs only a rebase and a release), `built-unshipped`
  (exists on a branch, not finished or not accepted), `needs-owner` (waits on a decision or
  a real device), `later` (queued at low priority).
- Area: `physics`, `graphics`, `interface`, `networking`, `performance`, `tooling`,
  `feature`.

An issue names its branch, what is left and what done means. When the owner gives feedback
on shipped work, record it on the matching issue, or open one, before building anything.

### Tell the development story on GitHub

Owner direction, 17 December 2026, after reading #542. This applies to every agent,
including coordinators, builders and reviewers, on every issue, pull request and comment.
Read [the four original space bases](https://github.com/terran-labs/mira/issues/542#issuecomment-7605034622)
and [the ramp cross section](https://github.com/terran-labs/mira/issues/552#issuecomment-7602967199)
for the standard of writing and illustration.

**The issue holds the history.** Record the owner's feedback first, in their exact words,
with every supplied screenshot or clip in the same comment. Identify the scene, take and
build when known. Preserve those originals and earlier discoveries as the work changes.

**Give each development a reason to read on.** Start with what someone saw or tried.
Show the moment that explained the problem, the choice it led to and how the experience
changed. Include the promising idea that failed when it explains the design. For example,
a bridge cleared the road below it, but its middle column stood squarely in the plaza.
Show where the driver got stuck and where the column went.

- Post when there is a discovery, a meaningful design change, a decision or a release
  worth showing. Add related evidence to the same chapter. Skip the running commentary
  on branches, integration, queues, handoffs, test runs, retries and validation.
  Keep routine updates in the work journal and raw output in CI or the working notes.
  A failed check earns a paragraph when it reveals something a reader needs to know.
- For a visual change, lead with a carefully composed frame of the actual work. Show the
  surroundings, then get close enough to see the detail. Match pose, scene, seed, time
  and quality across before and after views, at desktop and phone sizes where relevant.
  Caption each pair so the reader knows where to look. Show motion in a short clip.
  Label sketches, diagrams, older frames and proposals accurately. Wait for the pictures
  before publishing a visual result. Never substitute a promise of screenshots.
- For work people cannot see, explain the consequence with a concrete example, a small
  measured comparison or a clear diagram. Include the conditions behind a measurement.
  Link to relevant checks. Keep required revision, branch, device, result lines and
  reproduction details in a single compact, collapsed evidence section when needed.
  Verify them against git and the actual results. Say plainly what remains unverified
  and distinguish proposed, built, tested, accepted, on beta and live.
- **Every PR stands on its own.** Give it a descriptive title. Open with the change a
  player or maintainer will notice and why it matters. Put the strongest image or
  comparison near the top, explain the important tradeoff, and tell the reviewer how
  to try it. Link the issue for the full history. Update the PR body as the design
  changes. Keep review comments specific to the decision or defect at hand.
  Preserve the required authorship line and issue closing references.
- Attach evidence directly on GitHub. The installed CLI supports `gh issue comment`
  with `--body-file` and `--attach './frame.png#Alt text'`. Use descriptive alt text
  and inline GitHub attachments in the PR too. Never link a local path or commit
  evidence images without the owner's explicit permission.
- **One editor per change.** The coordinator names the issue, editor and illustration
  expectations in the first assignment. Workers send findings, exact evidence and media
  to that editor. No duplicate progress posts. Keep branch state and acceptance evidence
  current on the issue by editing the relevant chapter, including when work is parked.
- **Read it before accepting it.** Open the rendered issue and PR. Check that the story
  makes sense without the chat, the images and clips open, captions match and claims
  have evidence. Fix stale or broken material before acceptance. If the only news is a
  passing check, leave it in the checks.

**Nothing built is left unshipped in silence.** Set by the owner on 11 December 2026, after
he asked about the minimap's North Pole marker (`#586`) and learned it had sat built and tested
on a branch for a day, reviewed by nobody and tracked by nobody, because its worker stopped and
the coordinator's checklist never listed it: "Have other items been lost and never shipped?
Who's keeping track of those?"

The coordinator keeps track. Chat history, a worker's memory and a session checklist are not
the record of what exists; git and the issues are. A branch with commits that are not on `main`
is work somebody paid for, and it is in exactly one of these states, visible on its issue:

- **On the next beta train**, labelled `ready-to-merge`, its tip named as accepted.
- **Being worked or reviewed**, with a live worker named on the coordinator's checklist.
- **Waiting on the owner**, labelled `needs-owner`, with an open Question Card that says what
  he must decide.
- **Unfinished and parked**, labelled `built-unshipped`, with a comment saying what is left.
- **Dropped or superseded**, said so in a comment on the issue, and the branch deleted.

How that is kept true:

- **A builder who pushes a tested revision** labels the issue `built-unshipped` in the same
  step, removes `factory:ready`, and messages the coordinator with the tip. "Available for
  review" in a comment that nobody was told about is how work gets lost.
- **The coordinator sweeps** at the start of every session, at every handoff between agents or
  accounts, and before every beta train: run `node tools/unshipped-report.mjs` (until it is in
  your checkout: `git for-each-ref --no-merged=origin/main refs/remotes/origin` beside
  `gh issue list --state open`). Every branch it lists must be in one of the five states above.
  Anything that is not gets reviewed, assigned, asked about or dropped before new backlog is
  pulled. The sweep's result goes in the journal with the count.
- **A handoff rebuilds from the record.** A coordinator taking over does not trust the
  inherited checklist to be complete. It lists every unmerged branch and every open issue with
  a branch, and reconciles the checklist to them, before reporting status to the owner.
- **A worker that stops leaves a trail.** When a worker ends, errors or loses its account, the
  coordinator records on each of its issues what was pushed, what was not, and where the
  uncommitted work is, the same day.
- **Reviews have an owner and a day.** A revision offered for review is reviewed in the same
  session it arrives, or goes on the checklist with a name. Accepted work rides the next train;
  an accepted branch that has missed two trains is a fault to explain on its issue.
- **A work branch carries its issue number in its name**, as `fix/586-polar-marker`, so the
  report can tie it to its issue. A branch named without one shows as untracked however well
  its issue is labelled; rename it or open the issue. Guessing the issue from commit text
  mislabels branches that carry another issue's commits, so the tool does not.
- **Local-only branches are pushed.** Work that exists on one machine is one disk failure from
  gone. Push every work branch the day it is made.
- **When the owner asks where something is**, answer from git and the issue, say plainly
  whether it is built, tested, accepted, on beta or live, and say who dropped it if it was
  dropped.

**Closing issues and queueing Factory work.**
- Every PR body or merge commit onto `main` that resolves issues must list `Closes #<n>` for
  each resolved issue (repeat `Closes` per issue, for example `Closes #190, Closes #209`; bare
  `(#190 #209)` does not trigger GitHub's native auto-close). `.github/workflows/issue-hygiene.yml`
  also catches multi-issue `Closes` lines and batch merge commits on `main`, and strips stale
  workflow labels (`built-unshipped`, `ready-to-merge`, `factory:ready`, `factory:running`) when
  an issue closes.
- When filing a scoped issue that is ready for Lean Factory pickup, apply `--label factory:ready`
  at creation time instead of only noting it in the issue body.

**Releases** follow `ops/RELEASE.md`: every release is a beta first, and production needs
the owner's approval of that exact version in their own words. There is no standing
approval.
- **Beta and production share identical feature defaults (13 December 2026, `#680`).** Set by the owner on 13 December 2026: "Do we have any difference in features enabled on beta versus production? We shouldn't. If I approve something for promotion to production after previewing on beta, I should see the same thing in production." Never gate features behind `betaDefault` or channel-specific defaults; `beta.mira.cc` itself is the staging gate before production promotion. Every registered parameter must resolve to the exact same default on `'beta'` and `'production'` (enforced by `tests/core/channel-parity-680.test.ts`). Only host, SEO, and build-channel identification may differ by hostname.
- Player digests (`release-notes/player/v*.md`) must start with a single-line summary strictly under 70 characters, followed by 2 to 5 `- ` bullets and no banned words (`tools/lib/public-words.mjs`). Always run `node tools/release-notes.mjs check <version>` before committing.
- **What players read is edited, not logged.** Set by the owner on 8 December 2026, after a day's heading on the Updates page listed dozens of technical changes: "Focus on how it impacts the player's experience, not just a boring list of technical changes. Make it engaging, snarky, and worth reading." The standard is `release-notes/README.md`, "Writing for players". In short:
  - Every day with a release has `release-notes/days/YYYY-MM-DD.md`, written or updated in the same change as that day's release. Plain paragraphs, no headings or bullets. "Keep it to 3 paragraphs tops, ideally one paragraph for most release days."
  - Say what changes when the player drives, flies, dives or explores. A day of speed work is one or two sentences about the game running better, never a list of what was made faster.
  - The voice is Terran Labs and Freed: human first, dry, a little snarky, declarative. No hype, no corporate filler, no rendering or programming terms.
  - Every claim is something that shipped that day. Read the day's digests and notes before writing. Never invent a feature, a number, a reaction or a joke at a real person's expense.
  - No banned words (`tools/lib/public-words.mjs`), and no em dashes, en dashes or double hyphens, in digests and day summaries alike.
  - A release's own list of changes covers only what changed since the release or beta immediately before it, never the running total since the last production release.

**Acceptance.** Nothing rides a release until whoever coordinates the work has reviewed the
branch's diff and its frames and named its tip as accepted. Check that tip on the remote
yourself; do not trust a reported hash. A builder finishing is not acceptance.

**Not authorized until the owner says so, each time:** a production release; a crowd test
against the staging Worker; uploading images to this repository or its README; editing or
publishing the studio website; rewriting pushed history. An old go-ahead does not carry
over to a new occasion.

**Size the work to the machine.** Set by the owner on 11 December 2026, after a day in which
the coordinator ran eight builders at once on the release Mac and everything got slower: "Are we
learning here that you were running too many tasks in parallel and the overall delivery was
massively slowed because of the contention on the machine?" Yes. The Mac has 12 cores (8
performance, 4 efficiency). Its load average sat between 20 and 60 for six hours, mostly above 40. What that
cost, measured that day: film captures ran at 1.4 to 4 frames a second against about 22 on a
quiet machine; one build's frame cost measured 30 ms on one run and 312 ms on the next, so no
performance number could be reported; tests timed out at their 60 second limit at load 47;
full suites and browser probes were stopped and restarted from zero to clear the machine; and
a beta sat staged for hours behind its own lane's jobs.

More agents is not more throughput once the machine is full. The coordinator owns the load:

- **Look before you add.** Read `uptime` and `tools/heavy.sh status` before starting a worker.
  A one-minute load above the core count (12 on the M2) means the machine is already
  oversubscribed: add no worker that will run suites, builds or browsers until it falls.
- **At most three builders that need heavy jobs at once**, matching the queue's three heavy
  slots. Further workers get work that needs none: reading, diagnosis from code, issue
  records, reviews of diffs and posted frames. Say in each assignment which kind it is.
- **One full suite at a time across the lane.** Builders run typecheck and the affected tests
  while iterating and the full suite once, on the tip they hand over.
- **The owner's deadline gets the machine first.** When he is waiting on something today, a
  film cut or a release, clear the machine for it before he has to ask, and tell the other
  workers to hold. Finishing one thing he is waiting for beats advancing eight.
- **Releases and measurements run on a quiet machine.** Hold the lane's heavy jobs for a
  release instead of letting its load gate wait behind them, and take frame cost only when the
  load is below the core count; otherwise report it as unmeasured.
- **Stopping a job throws its work away.** Before clearing the machine, let a job that is
  nearly done finish, and count the restart cost when deciding who yields.
- **Say what the queue is doing in estimates.** An estimate given to the owner at load 45 is a
  guess; give the quiet-machine time and say the queue is the uncertainty.

**The shared machine.** Heavy jobs (suites, builds, headless browsers) go through the trunk's
`tools/heavy.sh`. Start the server, run the check and stop the server inside one job, with a
time limit on every wait. Stop only processes you started, by the process id you recorded.
Never stop processes by name or pattern (`ops/PROTOCOL.md`, section 11).

**How the owner wants things built.**

- On 4 December 2026 the owner said, “You should also default all features you're working on to on in the beta so I can simply preview the normal beta and test all new features and sign off on what I like and work with you to further revise or turn off what I don't.” Give a feature in preview a registry `betaDefault` and keep its shipped production `default`. The client and room choose defaults at runtime from their channel. When the owner signs off, move the preview value to `default` and remove `betaDefault`. If the owner rejects the feature, remove its `betaDefault`.

- Declare a world-scoped `betaDefault` in a module that `server/room.ts` imports, directly or transitively. The room needs the declaration to validate the setting and to tell a guest which defaults it can omit.
- Interface work ships to beta when its checks pass and is adjusted from the owner's
  feedback there. There is no preview gate before a beta.
- Motion: no slide animations, and nothing already on screen jumps when something else
  appears.
- Everything adjustable goes on the parameter registry so the owner can tune it live.
- Give an estimate sized to the request. If it sounds large, break it down and cut it to
  what was asked before quoting it.

## UX principles

**Shared card, modal, and overlay design system (4 December 2026)**

- Use the global smoked-glass card chrome in `card-chrome.css`, `theme-halo.css` and `glass.css` for every modal, sheet and overlay card. Give contents generous padding and keep surface colours and borders in the shared styles.
- Close cards with the shared bare upper-right X, `button.card-close` with `CARD_CLOSE` from `src/ui/cardClose.ts`. Avoid custom text close buttons.
- Reuse domain controls and their SVG icons, including the Game card's single-row vehicle picker.
- Opening any blocking modal hides the right-hand inspector, tooltip and FPS meter with the normal rail transition to zero opacity, a 24px rightward translation and disabled pointer events. Respect reduced motion.
- Before accepting a new or changed dialog, capture and inspect screenshots with it open at desktop and phone sizes.

Apply these rules to every existing and future panel, sheet, dialog, or inspector in `src/ui/`.

- **Scroll-revealed panel header rules (30 November 2026):** Anywhere vertically scrolling contents sit under a fixed panel title or header and a gradient hairline (`--rule` in `src/ui/card-chrome.css`) separates them, hide that hairline while scrolled to the top (`scrollTop <= 0.5 px`) and smoothly, rapidly fade it in as the contents scroll down (`0` to `1` over the first `16 px` of scroll with a `120 ms ease-out` opacity transition, disabled under `prefers-reduced-motion: reduce`).
- Never draw a fixed always-visible `border-top` or `border-bottom` `--rule` along the seam between a fixed header and vertically scrolling body. Anchor an `::after` hairline (`opacity: var(--scroll-rule-opacity, 0)`) to the fixed header, mark custom/new headers with `data-scroll-header-rule` (and the scroller with `data-scroll-header-body` when it is not the immediate next sibling), and let `mountScrollBoundaryFades` (`src/ui/scrollBoundaryFade.ts`) drive `--scroll-rule-opacity`.
- Keep all `--rule` dividers inside static non-scrolling sections unchanged.

**How to report.**

- Lead with the point, in plain language. Say plainly whether a thing is proposed, built,
  tested or live, and never imply a check ran when it did not.
- Count results from result lines, never by arithmetic on what should have run.
- Correct your own earlier statement as soon as you find it was wrong.
- Any issue, comment or pull request body an agent writes begins with the line
  `(AI Generated)`. Release notes and release descriptions do not.

**Weekly executive progress update.** Set by the owner on 9 December 2026.

- It runs every Wednesday at 8:00 AM PST and covers the exact seven day window, written as
  "Wednesday, <Month> <Day>, 8:00 AM PST to Wednesday, <Month> <Day>, 8:00 AM PST". It is written
  for sharing with the owner's CTOx peer community, at about 450 to 500 words (the half-length
  executive format).
- Its structure, in this order:
  1. An accessible opening paragraph for executives: shipping pace, marquee features and
     performance breakthroughs.
  2. Performance, memory and build size gains as a single paragraph, with verified device and
     date measurements.
  3. A compact audited scorecard table counted directly from authoritative local sources
     (`betas.tsv`, `history.tsv`, git `main`, the unit test suite, and the local Vorteo owner
     evidence and answered Open Question cards). No daily breakdown table.
  4. Concise grouped feature highlights that keep public beta and production apart from
     admin-only work in progress.
- It never includes a "Verification Gaps" section, and uses no em dashes, en dashes or double
  hyphens.

## Coordinator triage, delegation, and global Question Cards

Set by the owner on 3 December 2026 and tightened on 6 December 2026:

**The coordinator is a streamlined factory floor foreman, never a solo investigator or sequential builder.** Stay unblocked and immediately responsive to incoming owner questions, playtest reports, and ideas while supervising parallel work in progress across subworkers, worktrees, and peer threads.

- **Rapid triage first, every turn.** When an owner message arrives, triage it immediately in one lightweight pass:
  1. Answer straightforward questions directly if the answer is already known or requires at most one quick read.
  2. Identify when a question, bug report, or idea warrants a deep investigation, repro, benchmark, or technical report, and immediately delegate that investigation to a research/builder subagent instead of running multi-round code dives, tests, or `tsx` scripts inside the coordinator thread.
  3. Update an existing GitHub issue or file a new GitHub issue (`(AI Generated)`) so nothing is lost.
  4. Never block the coordinator thread by running `vitest`, `tsc`, builds, browser captures, or multi-step code forensics directly. Offload all heavy or multi-round work to subagents/workers so the foreman thread returns control fast.
- **Never block the coordinator thread with `schedule()` timers or background waits.** Calling `schedule()` (one-shot backup timers or polling loops) keeps the coordinator session in a `running` state inside Vorteo, which **blocks Vorteo's incoming owner message queue** from draining until the timer expires or the owner force-cancels! Vorteo's `create_agent` / `send_agent_prompt` with `notifyOnFinish: true` already wake an `idle` coordinator reactively whenever any worker finishes, errors, or messages back. Always finish coordinator triage turns cleanly and return to `idle` with **zero active `schedule()` timers** so queued owner messages deliver immediately.
- **Drain the incoming triage queue before pulling backlog.** Only when the owner-message triage queue is empty should the coordinator pull additional existing issues from the backlog and hand large engineering projects off to new or idle worker threads.
- **Never process queued items sequentially in the coordinator thread.** Delegate disjoint work in parallel across isolated worktrees (`Fable` for visual/organic craft and shaders, `Astra` for systems/physics/architecture/UI), keeping integration, review, and release gating clean.
- **Global Question Cards for decisions.** Whenever the owner asks for architectural proposals, design options, or questions that require a decision or confirmation, publish them via global Open Question cards (`update_questions`) so the owner can review and respond reliably across clients even if they miss chat scrollback.

## Distance fog and occlusion

The same air lies between the camera and every world surface or effect at the same point
on a sight line (owner, 15 December 2026, #743). Follow this rule in every new or changed
world material, including terrain, cave rock, water and lava, vehicles, and particles.

- Use the shared air evaluation in `src/world/weather/atmosphere.ts`. Evaluate transmission
  and scattered light to the visible fragment, with the same depth, height and sight-line
  conventions as terrain. Include haze, aerial scattering, the horizon veil and fog banks
  wherever terrain takes them. Apply each air segment once. When refraction removes air
  from a scene colour, undo the same evaluation that the sampled draw used.
- Trace both the material and the passes that draw it. Keep the same base air in the lite
  graph with volumetrics off and in the full graph. Check supported fallbacks, instancing
  and every near and distant representation, including LOD transitions. A cheaper shader
  must preserve the same fog response.
- Composite according to the actual blend state. Normal alpha keeps its coverage and
  blends the fogged surface colour. Premultiplied RGB weights the scattered light by
  coverage. Additive light uses transmission only. For custom blends, attenuate emitted
  light and weight scattered light by the coverage that replaces the background. An empty
  sprite contributes nothing. If the default fog hook is bypassed, apply shared air in
  the replacement path, including on emissive fire.
- Use scene depth and visibility to hide what is behind solid terrain. Fix leaks at the
  geometry, culling or depth path. Increasing fog cannot serve as occlusion.
- Review matched before and after frames at desktop and phone sizes. Compare the changed
  draw with terrain at matching depth and height, near and far, including a foreground
  occluder. Show the lite graph with volumetrics off and the full graph at the same pose
  and weather. Include a clip for motion or an LOD transition. Post the evidence on the
  issue. Add or extend regression coverage for the failure through the affected render
  paths. Assert parity, single application, blend identity or occlusion as applicable,
  without pinning fog density, palette or other tuning.

## Water transparency and refraction draw order

Set by the owner on 3 December 2026, and tightened on 15 December 2026 after vent bubbles under
the sea drew crisp on top of it on v26.12.1510 (`#736`): "These bubbles are showing through the
[water]. Fix this, and ensure that all future transparent objects integrate with the water
correctly on the first try".

The water is a transparent sheet at `WATER_RENDER_ORDER` (-2) that writes no depth. A transparent
mesh drawn after it is painted over the sea, crisp and untinted, even when it is metres under it.
So every transparent mesh you add to the world declares how it stands against the water, in the
same change that creates it. Pick exactly one:

- **Always under the water** (bubbles, plankton, fauna, seabed glows): `registerAcrossWater(mesh, 'below')`
  from `src/world/water/acrossSurface.ts`, and `unregisterAcrossWater(mesh)` in its `dispose`.
- **Never under the water** (spray, mist, surface foam, markers that float on top):
  `registerAcrossWater(mesh, 'above')`, with the matching unregister.
- **Crosses the surface as a whole object** (a marker, a beam end, a creature that breaches):
  `registerAcrossWater(mesh, 'origin')` (sorted by its origin) or `'auto'` (by its bounding
  sphere), with the matching unregister.
- **One batch with parts on both sides at once** (a particle batch spread over the waterline):
  split it with `attachWaterHalf(parent, beyondClone, baseOrder)` from
  `src/world/water/sideOfSurface.ts`.
- **Part of a vehicle**: nothing to do; WaterEffects sorts every transparent part of a
  vehicle's `object` each frame.
- **Can never be below any water surface** (screen-space overlays, sky, high cloud): set
  `mesh.userData.waterSortExempt = '<why>'`. A reason is required.

Worked example, the vent bubbles of `#736` (`src/world/terrain/ventFauna.ts`): a transparent
plume at render order 2 rising from vents on the seabed. It is always under the water, so after
`scene.add(this.bubbleMesh)` it calls `registerAcrossWater(this.bubbleMesh, 'below')`, and its
`dispose` calls `unregisterAcrossWater(this.bubbleMesh)`. Seen from above it now draws before the
surface and the water refracts, tints and absorbs it; seen from below it draws as it is.

How this is held:

- `waterSortOf(mesh)` in `acrossSurface.ts` is the one rule: it returns how a mesh is sorted, or
  null when nothing sorts it.
- `tests/water/transparent-water-sort-736.test.ts` builds the real scene graphs (worlds, vehicle
  forms, effects) and fails on every transparent mesh whose `waterSortOf` is null. It discovers
  meshes by walking the scene, so a new effect is checked without anyone adding it to a list.
- Development builds name each visible unsorted transparent mesh in the console every two seconds
  (`[water] transparent mesh ... is not sorted against the water`). A warning there is a bug to fix
  before the change is handed over.
- Never set `renderOrder >= WATER_RENDER_ORDER` on an underwater or cross-surface transparent mesh
  as a substitute for one of the above.
- `tests/water/underwater-fx-refraction.test.ts` keeps its checks of how each mode sorts and splits.

## Living documents: standards are kept true in the same change

Set down on 4 December 2026 at the owner's direction: standards whose numbers keep changing need a lifecycle, so agents know to keep them updated.

A living document is a standard other work is held to. They are listed in `docs/living-docs.json`, each with the files it describes. Today: `docs/PERFORMANCE-STANDARDS.md` and `docs/ART-STYLE.md`.

- **Update in the same change.** A change that alters something a living document states (a budget, a level, a measured cost, a rule, an owner direction) updates that document in the same commit or pull request. A change is not done while the document still says the old thing.
- **Generate what lives in code.** A number the code holds is copied into the document by `node tools/living-docs.mjs sync`, between `generated` markers. Never type such a number by hand. `tools/living-docs.test.mjs` runs with `npm run test:tools` and fails when a generated block is stale, and `tools/release.sh` runs the same check before it builds anything, so run `sync` and commit the result with the change.
- **Only settled things go in.** A living document states what has been measured, what the code enforces and what the owner has decided, each with its source or date. It never states a proposal as a rule and never carries open questions (the owner, 4 December 2026: do not speak confidently and then describe it as an open question). Proposals and questions go on an issue or to the owner, and enter the document once settled.
- **Source what was measured.** A measured number states its device, date and source. Replace it only with a new measurement, and say so.
- **Check for drift before you rely on one.** `node tools/living-docs.mjs report` lists the commits that touched a document's watched files since the document was last edited. Run it before starting work a living document governs and before a production promotion. Then either update the document or state that nothing it says has changed.
- **Owner directions land in the document.** When the owner corrects a look or a cost, record it in the matching living document as well as on the issue, with the date.
- **Adding one.** A new standard becomes a living document by adding it to `docs/living-docs.json` with its watched files and a "Last reviewed: YYYY-MM-DD" line. Add a generator to `tools/living-docs.mjs` for any table the code already holds.
- **Reviewing one.** Change "Last reviewed" only after reading the whole document against the code. The coordinator does this for every listed document when a production release is prepared (`ops/RELEASE.md`, the promote step).

## Performance standards

Set down on 4 December 2026. `docs/PERFORMANCE-STANDARDS.md` is the standard: what was
measured, what the code enforces, what the owner decided. It sits beside `docs/ART-STYLE.md`:
the art guide says what a thing looks like, the standard says what it may cost. Claude sessions
also load `.claude/skills/mira-performance/SKILL.md`; this section is the same checklist for
every other agent.

- **Read the standard before** adding or changing a mesh, material, shader, effect, post pass,
  particle system, quality level, the governor, startup or the bundle, and run
  `node tools/living-docs.mjs report` to see whether the code under it has moved.
- **Know the budget.** On the reference phone (Galaxy Z Fold8 at its sustained clocks) High in
  Chrome is already over its GPU budget; a cost added at High or below is one the governor
  sheds, and the player sees a lower render scale, then a lower level. Place a feature by the
  level that can afford it: a `PRESET_TABLE` row in `src/core/quality.ts` with its parameter on
  the registry. Never branch on the level number.
- **Build nothing in view.** Materials and pipelines are built during the covered entry
  preparation or behind the settings veil on a quality change; `tools/gl-error-probe.mjs` fails
  a production release on a build it sees in play.
- **Levels of detail are discrete**, switched per object by proximity and graphics level. Do
  not make one mesh and thin it by graphics level (the owner, 4 December 2026).
- **Measure before you claim**, on the device class the change is for, at matched thermal
  state, with the rig's fixed scene and inputs (`tools/device-bench.mjs` on a phone,
  `tools/quality-frame-cost.mjs` on desktop, `tools/startup-profile.mjs` for the first frame
  and bytes). A number from a phone's first cool minute or a loaded shared machine is not
  evidence.
- **The pull request reports** the device and browser or app, thermal state, scene, level,
  tool and arguments, and the three numbers where they apply: bytes shipped, time to first
  frame, frame cost before and after. Say plainly what was not measured. Frame cost is
  reported, never a release gate (`ops/RELEASE-PERFORMANCE.md`).
- **Keep the standard true.** A change to `LEVELS`, `PRESET_TABLE`, the frame cap, the
  resolution axis or the thermal constants runs `node tools/living-docs.mjs sync` in the same
  change. Known departures from the standard are issues labelled `performance`; check them
  before measuring so an open freeze or build-in-view is not read as your change's cost.

## Art style direction

Set by the owner on 3 December 2026:

- Follow `docs/ART-STYLE.md` and `.claude/skills/mira-art-style/SKILL.md` across all architectural, mineral, vegetation, creature, sky, cockpit, particle FX, and underwater visual work. Sharp angles belong to sci-fi monoliths and structures; natural rocks, cobbles, arches, and marine life must never use flat-faceted low-poly geometry.
- Fire, lava surface, heat shimmer, smoke, cockpit geometry, and major visual FX reworks must follow the volumetric soft-wisp rules and cutout bans in `docs/ART-STYLE.md` Section 7 and ship 3 visual previews (`publish_preview` with `variantSet`) for owner sign-off before merging.


## Creature and character standard: the mantas are the bar

Set by the owner on 15 December 2026, reviewing the first beach crabs (`#707`): "Our art style is whimsical, photorealistic, performant on low-end hardware and artistic as we possibly can given these constraints." "Our mantas are the gold standard. They're absolutely gorgeous. These crabs do not currently live up to that standard." He asked for the standard to be written into the documentation, the agent instructions and the skills, so that future creatures and characters are consistent.

The standard is `docs/ART-STYLE.md`, section 4, "The creature and character standard", mirrored in the `mira-art-style` skill. Every creature or character meets it before it is accepted:

- **Smooth form** at a modest triangle count: no flat facets, with a discrete far shape when the creature is seen in numbers.
- **Place and colour it yourself.** On a three `InstancedMesh`, displacement from `positionLocal` works on world coordinates, and a colour node that reads `instanceColor` is multiplied by it again. Both faults reached beta in the first crabs.
- **Light in the world's bioluminescent language:** one light per kind, alive at night, each creature's own tempo.
- **Motion with variety and intent,** the same for every player in a room, and never harmed by anything a player does.
- **Shown before acceptance:** eye-level frames by day, at dusk and at night, at desktop and phone size; a clip of each behaviour; a frame beside a manta under the same light; counts and frame cost.

## Filming principle: vehicles are already living in the scene

Set by the owner on 11 December 2026, after telling the weekly video's agents several times: "when
you're taking shots of vehicles, the vehicles look like they're organically present in the scene and
not like they were dropped in, throttle ramped up, etc. on the starting frame." Earlier the same
week: vehicles must be "driving naturally at the first frame of each shot."

This applies to every captured shot of the game: weekly videos, trailers, share cards, release
stills and review frames.

- **Nothing starts on frame one.** Place every vehicle and run the simulation before the first
  recorded frame (the scene's lead or preroll) until it has reached the state the shot shows. No
  vehicle may spawn, drop onto its suspension, light its lamps, open its throttle or begin to
  accelerate inside the recorded frames, unless the shot is about that action.
- **Parked vehicles are at rest.** Suspension settled, no bounce, lamps already in their final
  state, for at least a second before the first frame.
- **Moving vehicles are already under way.** Steady speed, with throttle, flame, wake, spray, dust
  and trails established before the first frame. A hovering or stationary start that then moves off
  reads as staged; a shot that needs a standing start shows the vehicle arriving first.
- **Check it from the trace, not by eye.** Before a take is sent for review, read each vehicle's
  speed, vertical speed, suspension travel and throttle over the first second of recorded frames.
  A take that shows a settle or a start-up there is filmed again; it is not sent on.
- **A camera locked rigidly to a vehicle can make real motion look parked.** That is a framing
  choice for the director, not a breach of this rule, but say so when you send the take.

The capture tool should refuse or flag a take that breaks the first three points once it carries
that check; until then the check is the person filming's job.
