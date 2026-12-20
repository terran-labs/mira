// Stunt solver: invariants a wrong take would break. Run with `npm run test:tools`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tsImport } from 'tsx/esm/api'

const load = (p) => tsImport(p, import.meta.url)
const { loadWorld, dirOf } = await load('../cinema-scout/world.ts')
const { makeStage } = await load('./sim.ts')
const { perturb } = await load('./solve.ts')

const w = loadWorld({ kind: 'alpine', seed: 7, params: { 'world.spaceBases': 0 } })
const stage = await makeStage(w, 336, -24, 300)
const take = { kind: 'omega', start: { x: 336, z: 40, heading: 0 }, axes: [{ at: 0, y: 1 }], duration: 4 }

// Bug caught: state leaking between runs (a shared registry, a reused Rapier world), so the solver's
// best take is not the take the capture replays.
test('the same take runs identically twice', () => {
  const a = stage.run(take), b = stage.run(take)
  assert.equal(a.length, b.length)
  const la = a[a.length - 1], lb = b[b.length - 1]
  assert.deepEqual([la.x, la.y, la.z, la.heading], [lb.x, lb.y, lb.z, lb.heading])
})

// Bug caught: the start heading or the drive axis read with the wrong sign, sending the vehicle backwards.
test('full drive moves the vehicle along its start heading, upright', () => {
  const s = stage.run(take), first = s[0], last = s[s.length - 1], u = dirOf(0)
  const along = (last.x - first.x) * u.x + (last.z - first.z) * u.z
  assert.ok(along > 10, `moved ${along} m along the heading`)
  assert.ok(Math.min(...s.map(x => x.upY)) > 0.8)
  assert.ok(s.every(x => Number.isFinite(x.x + x.y + x.z)))
})

// Bug caught: a perturbed trial that reorders or drops keys, so the margin measures a different take.
test('perturbation keeps every key and the first at zero', () => {
  const spec = { ...take, axes: [{ at: 0, y: 1 }, { at: 2, x: 1 }, { at: 3, x: 0 }], input: [{ at: 2, code: 'ShiftLeft', down: true }] }
  let n = 1
  const r = () => ((n = (n * 16807) % 2147483647) / 2147483647)
  for (let i = 0; i < 20; i++) {
    const p = perturb(spec, r)
    assert.equal(p.axes.length, 3); assert.equal(p.axes[0].at, 0); assert.equal(p.input.length, 1)
    assert.ok(Math.hypot(p.start.x - spec.start.x, p.start.z - spec.start.z) <= 0.43)
  }
})

// Bug caught: a bake that tests each command only against its next neighbour collapses a slow curve
// into one long ramp, so the scene replays different controls from the solve (18U: a 0.036 pitch
// command replayed as 0 and the jet climbed 80 m instead of descending).
test('baked keys reproduce every recorded command within tolerance', async () => {
  const { bake } = await load('./bake.ts')
  const { axesAt } = await load('../lib/cinema-scene.mjs')
  const rec = Array.from({ length: 500 }, (_, i) => { const t = i / 50; return { t, x: Math.sin(t * 0.7) * 0.3, y: 0.04 * Math.sin(t * 0.2) ** 2, z: t < 5 ? 0.5 : 1, w: 0 } })
  const keys = bake(rec, 0.004)
  assert.ok(keys.length < rec.length / 2, 'the bake drops commands a line reproduces')
  for (const r of rec) for (const k of ['x', 'y', 'z', 'w']) assert.ok(Math.abs((axesAt(keys, r.t)[k] ?? 0) - r[k]) <= 0.0051, `${k} at ${r.t}`)
})
