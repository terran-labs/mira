# Frame cost and performance baselines

Frame cost is reported for reference. Releases proceed regardless of the result or whether a measurement is available.

The production tier (`ops/RELEASE.md`) runs `tools/quality-frame-cost.mjs` once and splits what it says (the owner, 24 December 2026, #1103). Its error verdict is a required check: an uncaught page error or a WebGL error at any of the six levels fails the tier, because nothing else there draws Low or Ultra. Its timings, the single-snapshot table below, are a report after the receipt and never fail anything. A measured table is saved beside the receipt as `../Syn3h-stable/tiers/<id>.json.frame-cost.md`, ready for `set-performance` below. A table taken while the one-minute load was above the machine's core count is reported as unmeasured, with both load readings, and no table is saved; the error verdict of that run stands. The production checks run on Nexus with Chrome (`ops/RELEASE.md`), so the table is measured there. It names its CPU: compare it only with tables from the same machine, never with older ones taken on the release Mac or the M5.

## Paired release baseline (against the previous version)

Single runs taken hours apart on a shared machine reflect load swings more than code changes. Measure each frozen beta or release paired and alternated (AB, BA, AB) against the preceding frozen snapshot, reporting medians with the `min..max` spread:

```sh
tools/heavy.sh env MIRA_HEAVY_TIMEOUT_S=7200 node tools/perf-baseline.mjs ../Syn3h-stable/<frozen-id> \
  [--against ../Syn3h-stable/<prev-id>] [--rounds 3] \
  [--update-notes release-notes/releases/<version>.md] [--resume]
```

- When `--against` is omitted, `tools/perf-baseline.mjs` picks the preceding frozen snapshot from `../Syn3h-stable/releases.tsv` (falling back to `release-notes/betas.tsv`).
- Artifacts are saved beside the frozen copies in `../Syn3h-stable/perf-baselines/<version>/baseline.json` (updated atomically after every round for `--resume`) and `../Syn3h-stable/perf-baselines/<version>/frame-cost.md`.
- To insert or update an already measured table into release notes later:

```sh
node tools/release-notes.mjs set-performance <version> ../Syn3h-stable/perf-baselines/<version>/frame-cost.md
```

In the release notes, put the table under `### Performance` with `#### Frame cost, measured on <version> against <prev-version>` (or `#### Frame cost, measured on <version>` for a single-build table via `tools/quality-frame-cost.mjs`). If no quiet run ran, write `Frame cost: not measured for <version>`. Published notes are final.

## Single-snapshot check

```sh
tools/heavy.sh node tools/quality-frame-cost.mjs <frozen-checkout>
```

Desktop Chrome measures all six presets on one page per backend at 1280 x 720, DPR 1. Alpine seed 4 stays at 23:00 on the planet's clock so that tables stay comparable. Where the camera stands it is 18:28 and dusk, with the headlights at 56 percent of full. On v26.12.2711 (WebGPU) the scene drew the same headlight counts there as at 23:00 local: the player's two lamps at High, Cinematic and Ultra, ten beams at High, and four headlight pools at Cinematic and Ultra. Levels below Cinematic draw no pools of other vehicles at any hour (`#1482`, `#1484`). Four mixed bots are parked with their drivers paused. Each preset runs in two interleaved blocks (60 frames settle, 96 sampled frames total).

23:00 is the planet's clock. The table's first line also gives the hour and the sun's height where the camera stands. `MIRA_FRAME_COST_PARAMS='{"id":1}'` holds a setting at every level: the tool sets it again after each change of level, reads it back before and after timing, and ends with an error and no table when it did not hold (`#1482`).

## Full 30-cell matrix (`tools/performance-check.mjs`)

Running all 30 scene x tier cells exceeds `heavy.sh`'s default 1800 s timeout and is refused unless you either raise the timeout or split into disjoint shards into one shared directory:

```sh
tools/heavy.sh env MIRA_HEAVY_TIMEOUT_S=7200 node tools/performance-check.mjs /tmp/mira-matrix --resume
```

Or across three heavy jobs, merging at the end (each cell writes `<cell>.json` and updates `results.json` atomically as it completes, and `--resume` skips completed cells):

```sh
tools/heavy.sh node tools/performance-check.mjs /tmp/mira-matrix --shard 1/3 --resume
tools/heavy.sh node tools/performance-check.mjs /tmp/mira-matrix --shard 2/3 --resume
tools/heavy.sh node tools/performance-check.mjs /tmp/mira-matrix --shard 3/3 --resume
node tools/performance-check.mjs /tmp/mira-matrix --merge
```

## Shader census

At train assembly compare the eight worlds against the previous beta. Use saved traces first.
Run the comparison in a Nexus job. Review flags before staging. They do not fail the train.

```sh
node tools/shader-census.mjs before/entry.jsonl after/entry.jsonl
node tools/shader-census.mjs combined.jsonl --base m-beta-train-v26.12.3006 --head HEAD
node tools/shader-census.mjs prod3007/report.json
```

A single file with A and B visits uses those groups. Otherwise a combined trace defaults to
the newest local beta train tag and HEAD. Pass the exact commits when replaying an older pair.
A Pixel round folder or its report joins visits by label and commit to `verified/entry.jsonl`
and the adjacent `timings.jsonl`. A report alone gives timing deltas. Missing fields and
missing worlds stay visible as `n/a`. Use matched devices, routes, graphics levels and seeds.

If either trace is missing, run `node tools/shader-census.mjs --capture` in an ordinary
Nexus capture job on each revision. Supply the same script with the queue's `--with` option
for a revision that predates it. Each job writes `entry.jsonl` into its output folder.
Each world gets a fresh Chrome context on WebGPU at Medium with seed 42 and a Buggy.
The probe records render and compute requests through three seconds after first drive.
Repeat noisy pairs in alternating order before attributing a slowdown to the change.

Counts split at first reveal by request time, starting at Play. Late includes work behind
cover. In view uses the game's CPU build counter and excludes covered work. Older traces
without that counter report only the late requests. Request and Ready are
median timestamps relative to Play within each visit. Drive is first playable time from
navigation. Slowest measures request to completion. The tail is the completion gap between
the last two pipelines requested before the late shaders or pipeline wait step.
Names omit generated numeric suffixes. The table shows candidate medians and signed changes.
Review extra builds in view (or late requests if unavailable), new names, precompile or drive increases over 300 ms,
a new last shader with a tail over 200 ms and the largest shader slowdown over 200 ms.
The census does not replace the strict in-view probe.

## World build time (`tools/world-build-report.ts`)

How long each planet's ground takes to generate, in processor milliseconds, with the three slowest stages. Reported, never a gate: the suite holds no time limit on it, because such a limit failed on the machine's load and not on a fault a player would meet (24 December 2026, #819). World building became two to four times slower between 14 and 23 December 2026 and nothing showed it until a phone was measured (#840); one table per release makes a doubling visible the day it lands.

```
npx tsx tools/world-build-report.ts
```

Run it on Nexus as a `run` job, for the release and for the one before it, and put both tables in the release report. Compare only tables from the same machine. A phone takes several times longer than either; its figures come from the Pixel.
