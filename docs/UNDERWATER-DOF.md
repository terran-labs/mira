# Underwater depth of field prototype

Issue #204. Implemented prototype; typecheck, production build and the complete test
suite passed in operator-run isolation. Browser validation and GPU measurements are pending.
This is not an accepted performance result or a release recommendation.

## Rendering

Two half-resolution HDR fullscreen draws soften distant water scenery. They reuse the
existing scene color and hardware depth and add no geometry pass. A five-tap horizontal
filter feeds a five-tap vertical filter. Each tap rejects depth discontinuities to reduce
foreground halos. The final composite is part of the existing post shader, before glow
and display mapping. Close objects retain the original full-resolution picture.

Circle of confusion grows from the clear-foreground distance toward the existing
`water.underVisibility` distance. If clarity exceeds visibility, the transition still spans
at least one metre. This is a restrained Gaussian approximation, not a physical bokeh lens.
Hardware scene depth cannot represent every transparent layer; check vegetation, glowing
fauna, the water surface and cockpit edges before accepting the look.

The camera medium selects water only. Lava and air bypass the composite. Strength follows
the existing submerged blend and post budget. The blur does not alter water draw ordering
or scene fog. It uses the camera medium, so a partially submerged near plane is not masked
per pixel; surface-crossing frames need particular attention.

## Quality and controls

| Quality | Default strength | Blur graph |
|---|---:|---|
| Minimal | 0 | Absent |
| Low | 0 | Absent |
| Medium | 0 | Absent |
| High | 0.35 | Present |
| Ultra | 0.35 | Present |
| Cinematic | 0.35 | Present |

High is quality level 3. The quality governor remains the device policy; this prototype
adds no device-class exclusion. Its existing post shedding removes the effect at base/off.

Client sliders are registered through `shared/params.ts` by the existing Post module:

- `post.underwaterDof`: strength, 0–1; zero bypasses sampling and stops both blur draws.
- `post.underwaterClarity`: clear foreground distance in metres, initially 20.
- `post.underwaterRadius`: half-resolution pixel radius, initially 1.5; zero also bypasses.

The strength preset is owned by quality. Clarity and radius remain player tuning.
Eligible graphs contain both targets even at zero strength, so dragging through zero does
not rebuild a pipeline. Covered entry renders both targets with a nonzero blend, compiling
both passes before play. Air and zero-strength frames stop target updates and bypass blur
texture reads; they retain a uniform branch, graph storage and node scheduling overhead.
No zero-total-overhead claim is made. Dormant graphs shrink targets through the existing
post lifecycle, and the graph owns and disposes both targets.

## Validation and measurement

Run from this checkout through the installed Host queue and the trunk's `tools/heavy.sh`:

```sh
npm run typecheck
npx vitest run tests/core/post-chain.test.ts tests/fx/underwater-dof.test.ts
npm test
npm run build
node tools/underwater-dof-cost.mjs . <approved-local-artifact-directory>
```

For a QA image with Chromium rather than installed Chrome, set `MIRA_CHROME` to that
browser executable, following the existing share-card renderer convention. Metal is
requested only on macOS. Software GPU results must be identified as such and cannot
establish device performance.

The measurement tool serves and closes its own local built snapshot. Browser waits have
deadlines. It uses Alpine seed 4, a fixed submerged camera, no bots, fixed daylight and
flat waves, at 1280×720 DPR 1. It measures Minimal, Medium, High and Cinematic on both
WebGPU and WebGL 2. Four interleaved off/on/on/off blocks have 24 frames each; every fourth
frame uses native timers where supported. Untimed frames report serialized callback-to-GPU
completion p50/p95, excluding display pacing. Those values are not refresh-rate measurements.
Separate ordinary animation frames record requestAnimationFrame interval p50/p95 in the
same off/on/on/off order. These pacing observations depend on the host display and load.

Native timestamps isolate the two named blur render targets, excluding the scene and final
composite. WebGPU also records the whole frame GPU span. WebGL uses disjoint timer queries
around each blur draw and discards disjoint samples. Unsupported timers report null, never
CPU time relabelled as GPU cost. Disabled tiers must produce no blur draws. The tool checks
for graph and backend pipeline creation during strength toggles and repeated real water
crossings at eligible levels, and records raw samples,
actual drawing-buffer sizes, browser version, host hardware, total JavaScript bundle bytes
and gzip bytes. Its startup observation is navigation-to-playing polling time, not precise
time to first frame. It does not attribute whole-bundle bytes or startup time to DoF alone.
Each backend has its own failure boundary. A lost or unavailable backend records its
reason, renderer identity and completed rows, then the tool tries the other backend.
Recognized availability failures exit with status 2; invariant failures and unexpected
errors exit with status 1 even if another backend is unavailable. Complete runs exit 0.
Software-renderer signatures are identified when exposed; unknown adapter identity is not
treated as proof of a hardware renderer. A Linux VM run is not native M5 GPU evidence.

An optional artifact directory receives High frames in air and water at desktop and phone
viewport sizes. Inspect these locally, including a real surface crossing and transparent
edges; phone viewport emulation is not mobile GPU coverage. Any owner preview link must
come from the managed preview broker. This prototype does not publish previews.

## Current evidence and acceptance limits

The operator verified a passing typecheck and all 8 tests in the two focused files on the
corrected snapshot. The full Vitest result was 462 passing files, 3,765 passing tests and
one skipped test. All four runtime source files and both test files matched that snapshot.
The offline Linux run verified all 220 Node tooling tests and all 24 Python tests passed,
including both real workerd boot tests. Earlier Mac loopback `EPERM` failures and missing
QA-image CA certificates were resolved by the operator's isolated validation environment;
no product or unrelated test changes were needed.

Vite initially stopped before bundling because the validation sandbox denied the tsx Unix
socket. After adding Chromium to disposable offline Debian ARM64 QA, the corrected
production build passed with Chromium 156. The first benchmark opened Mira and joined a
room, then WebGPU queue completion failed with `OperationError: A valid external Instance
reference no longer exists`. That attempt produced no WebGPU rows and never reached
WebGL 2. The revised measurement tool did try both backends and returned exit status 1:

- Both browser renderers identified SwiftShader on Debian ARM64 Chromium 156.
- WebGPU was unavailable after queue completion threw the same external-instance error.
- WebGL 2 opened Mira but timed out after 120 seconds waiting for the first quality
  transition to settle.
- Each backend recorded zero completed tiers, zero page errors, no frames and no GPU
  timing rows. No native M5 GPU evidence was obtained.

The WebGL settle predicate matches the real implementation: `setLevel` applies through
`manualChange`; `getQualityState().level` publishes the selected level; manual preparation
holds `applyingQuality`; the shell removes `.quality-change-veil` in its completion
cleanup. Inspection found no concrete predicate defect. The cause of the software-renderer
transition timeout is not established; the timeout remains a failed benchmark, not a pass.
No GPU timings, reviewed browser frames or verified owner preview are available.

The worktree dependencies were provisioned by the operator. Queued validation attempted
with Homebrew Node failed before starting because `libsimdjson.33.dylib` is missing.
Using the working NVM Node reached the same real Host queue runner, which failed with
`Error: spawnSync ps EPERM` in `processIdentity`. No private queue or permission change was
used. Remaining validation runs in operator-managed isolation.

| Backend | Minimal | Medium | High | Cinematic |
|---|---|---|---|---|
| WebGPU isolated blur cost | Unmeasured | Unmeasured | Unmeasured | Unmeasured |
| WebGL 2 isolated blur cost | Unmeasured | Unmeasured | Unmeasured | Unmeasured |

The issue's 0.4–0.8 ms estimate is not a measurement. Before acceptance, fill in measured
results, inspect foreground clarity and waterline transitions at both sizes, verify no late
pipelines during repeated real crossings and quality changes, and assess frame pacing on
the tested hardware. If the cost or appearance is unsuitable, keep the prototype disabled
or revise it within a newly agreed scope. The files can be reviewed as a prototype, but GPU
cost, visual acceptance and real-browser late-build verification remain outstanding.
Neither acceptance, merging nor a production release is authorized here.
