# What it may cost, and what to spend first

Open this before you choose a technique and again before you hand over. The standard is [docs/PERFORMANCE-STANDARDS.md](../../../docs/PERFORMANCE-STANDARDS.md); numbers here are copied from it with their source. If the two disagree, the standard is right.

The budget is finite, and that is a tool, not an apology. Every millisecond goes where a player will see it.

## The budget

- At 60 frames a second a frame has 16.7 ms, and the GPU may take about 14.
- Galaxy Z Fold8, sustained clocks, 3 to 4 December 2026: High costs 19 ms of GPU time in Chrome and 11.3 in the app. Medium costs 7.9 and 4.9.
- **So High in Chrome is already over.** Anything added there is paid for with resolution: the governor lowers the render scale, then the level.
- iPhone has not been measured. Say so; do not guess.

## Where the time goes

Measured on the same phone (standard, section 2):

| Thing | GPU time |
|---|---|
| Pixel ratio 1.25 to 1.5 at High | 12 ms |
| The whole chain of full-screen passes at High | 6.8 ms |
| Volumetric clouds, part of that | 5.9 ms |
| Turning ambient occlusion on (includes the switch itself) | 9.1 ms |
| All ground cover, 10 draws | 0.5 to 1.2 ms |
| Bloom | 0.6 to 1.2 ms |
| Shadows at level 2 | about 0.9 ms |
| Heat shimmer | 0.7 ms |

Pixels and full-screen passes are dear. Shape, vertex work and a good silhouette are cheap.

## What to spend first

**N22. Spend in this order.** Owner approved, 24 December 2026 (#1065). The order is a judgement, best return first, from the costs above and from how each technique works in our code. Where it says "not measured", nobody knows the cost in Mira yet.

| | Technique | What it buys | What it costs a phone | Carried by |
|---|---|---|---|---|
| 1 | Silhouette, proportion, mass | Most of what people call quality | Nothing beyond triangles already drawn | near, middle, far |
| 2 | Groves, clearings, big things bringing small things | A world that looks grown | Nothing in a frame; done when the world is built | all |
| 3 | One palette per world, ground colour at every root | Everything belongs | Vertex work. Grass does it inside its 0.5 to 1.2 ms; trees not measured | all |
| 4 | Colour, age and shade in the vertices | Coat pattern, depth in folds, worn edges | Nothing extra; the channel is already there | near, middle, far |
| 5 | Planted feet, body on the slope, a gaze that chooses | Weight and intent | CPU only, not measured | all; see N9 |
| 6 | One skin with shared weights | Necks, shoulders and hips that move like flesh | The same shader work as now, up to 8 more bones an animal; not measured | near, middle |
| 7 | Few motions with different timing and strength | A crowd that is not a chorus line | A few numbers each | all |
| 8 | Small glowing parts that tint their neighbours | Night comes alive | Vertex work; bloom is already paid for | near, middle; a point of light far |
| 9 | Generated hair texture and near tufts | Coat you want to touch | More triangles near only; not measured | near |
| 10 | Fine surface relief | Skin and bark close up | A texture read on every pixel | near, not on phones for fur |
| 11 | Real-time shadows on small things | Grounding | Another draw into each shadow map | desktop; a soft drawn shade on phones |
| 12 | Stacked see-through layers, extra full-screen passes | Little that 1 to 9 do not give | The dearest thing here | do not add |

Spend from the top. If a model still looks poor, the fault is nearly always in rows 1 to 5, and no shader will save it.

## Triangles

| | Near | Middle | Far | Source |
|---|---|---|---|---|
| Generated vehicles | 12,000 | 2,500 | 500 | `src/vehicles/PATTERN.md` |
| Sculpted trucks approved by name | 25,000 to 35,000 | about 2,500 | about 500 | owner, 8 December 2026 |
| Hero creatures approved by name | up to 35,000, inside a scene budget | not set | not set | owner, 24 December 2026, #1012 |
| Rey | 8,000 | 1,750 | 500 | `tests/vehicles2/rey-sculpt.test.ts` |

What animals use now, counted from the generators on 24 December 2026:

| | Near, desktop | Near, phone | Middle | Far | Bones |
|---|---|---|---|---|---|
| Goat, family C adult | 11,849 | 4,529 | about 2,900 | about 1,300 | 24 |
| Mule deer, buck | 21,424 | 6,588 | about 4,500 | about 1,800 | 24 |
| Mule deer, fawn | 25,958 | 7,123 | about 5,000 | about 1,500 | 24 |

The fawn is the smallest deer and the most expensive. The cottontail, chipmunk and beavers on beta are over 12,000 near on desktop as well. Those are faults to fix when each is rebuilt, not precedents.

**N23. Limits for ordinary creatures.** Owner approved, 24 December 2026 (#1065). No test enforces them yet. Near 12,000 on desktop and 5,000 on a phone, middle 3,000, far 1,300. These are family C's own numbers, rounded. Only a creature the owner names is a hero.

**The hero scene budget has no number yet.** It is being tried on the Yeti (#1012). Until it is set, report the triangles of the whole group in view, not of one animal. Triangles go only where they are truly worth it (owner, #1012).

## Distance

- Separate versions for each object, chosen by its own size on screen and the graphics level (owner, 4 December 2026), with a short hand-over between them (owner, 24 December 2026, #1015). Register the kind with `registerLodKind` (`src/world/lod/lodTransitions.ts`).
- Deer change at 9 and 30 m on desktop, 6 and 18 on a phone, and stop at 110 and 60. All scale with `fauna.range`.
- Fewer animals at low levels, never worse-looking ones.
- No version may change colour, stance or outline enough for a player to see the switch.

## Rules the code depends on

- **Nothing is built in view.** Every material, and every kind of mesh that uses it, is drawn once under the loading cover or the settings veil. `tools/gl-error-probe.mjs` fails a production release otherwise.
- **One skeleton size in a batch,** padded, so that a material needs one pipeline (#762).
- **Eight vertex buffers.** An instanced mesh that goes past eight, its instance matrix included, builds a graph for every mesh (#1045).
- **A feature joins the graphics levels through a row in `PRESET_TABLE`** (`src/core/quality.ts`) and a parameter. Never test the level's number.
- **No new full-screen pass** for a look that belongs to one object.
- **Bytes count.** Generated code ships in the first download. A prepared file is a second one, and needs approval ([generate-or-load.md](generate-or-load.md)). State the bytes added.

## Measuring

Heavy jobs go through `tools/heavy.sh`, on the machine your coordinator names.

| Question | Tool |
|---|---|
| Frame cost on a phone | `tools/device-bench.mjs`, the same world, pose and inputs each run |
| Frame cost on desktop by level | `tools/quality-frame-cost.mjs` |
| First frame and bytes | `tools/startup-profile.mjs` |
| Anything built in play | `tools/gl-error-probe.mjs` |
| Triangles and bones | Count them from the generator; it takes two seconds and no browser |

A phone's first cool minute is not evidence, and nor is a busy shared machine. Compare before and after in the same state. Report device, browser or app, thermal state, level, scene and tool. What you did not measure, call "not measured".
