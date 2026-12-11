// Computed location scout: invariants a wrong answer would break. Run with `npm run test:tools`.
// The scout is TypeScript importing the game's sources; tsx's tsImport loads it here.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tsImport } from 'tsx/esm/api'

const load = (p) => tsImport(p, import.meta.url)
const { loadWorld, dirOf, headingOf } = await load('./world.ts')
const { shelfChannel, rampLanding } = await load('./queries.ts')
const { ramps, archShape } = await load('./structures.ts')
const { sunAt, timeOfDayFor, scenery } = await load('./scenery.ts')

const alpine = loadWorld({ kind: 'alpine', seed: 7 })
const archipelago = loadWorld({ kind: 'archipelago', seed: 7 })

// Bug caught: a heading sign error sends a scene's vehicle the opposite way (README: 0 faces -Z, 90 faces -X).
test('headings follow the scene convention', () => {
  const n = dirOf(0), w = dirOf(Math.PI / 2)
  assert.ok(Math.abs(n.x) < 1e-9 && Math.abs(n.z + 1) < 1e-9)
  assert.ok(Math.abs(w.x + 1) < 1e-9 && Math.abs(w.z) < 1e-9)
  for (const h of [0.3, 1.9, -2.4]) { const d = dirOf(h); assert.ok(Math.abs(headingOf(d.x, d.z) - h) < 1e-9) }
})

// Bug caught: a longitude sign or scale error films at the wrong hour.
test('the suggested sun.timeOfDay gives the asked local hour at the camera', () => {
  for (const x of [-900, -120, 0, 664]) {
    const s = sunAt(alpine, x, 0, timeOfDayFor(alpine, x, 8.4))
    assert.ok(Math.abs(s.localHour - 8.4) < 1e-6, `x ${x}: local ${s.localHour}`)
  }
})

// Bug caught: a shelf whose channel touches the bed or crosses kelp, which grounds or snags the hovercraft.
test('every shelf channel is 3 to 6 m deep across its width and clear of kelp', () => {
  const rows = shelfChannel(alpine, { top: 3 })
  assert.ok(rows.length > 0)
  const kelp = scenery(alpine).kelp
  for (const c of rows) {
    const [[ax, az], [bx, bz]] = c.path
    const ux = (bx - ax) / 50, uz = (bz - az) / 50, nx = -uz, nz = ux
    for (let s = 0; s <= 50; s += 5) for (let l = -3; l <= 3; l += 1.5) {
      const d = alpine.depth(ax + ux * s + nx * l, az + uz * s + nz * l)
      assert.ok(d >= 2.6 && d <= 6.4, `depth ${d} on channel ${c.rank}`)
      assert.equal(kelp.near(ax + ux * s, az + uz * s, 3).length, 0)
    }
  }
})

// Bug caught: the ramp's frame transform or profile stream drifting from the builder, so a jump launches off air.
test('each launch ramp lip lies on the drawn deck', () => {
  const list = ramps(archipelago).filter(r => r.kind === 'launch-ramp')
  assert.ok(list.length >= 2)
  for (const r of list) {
    const a = r.placement, shape = archShape(archipelago, a), P = shape.position
    const yaw = Math.atan2(a.dirX, a.dirZ), c = Math.cos(yaw), s = Math.sin(yaw)
    let best = Infinity
    for (let i = 0; i < P.length; i += 3) {
      const x = a.x + (P[i] * c + P[i + 2] * s) * a.scale, z = a.z + (-P[i] * s + P[i + 2] * c) * a.scale, y = a.y + P[i + 1] * a.scale
      best = Math.min(best, Math.hypot(x - r.lip.x, y - r.lip.y, z - r.lip.z))
    }
    assert.ok(best < Math.max(1.5, r.width / 2 + 0.5), `lip ${best} m from the nearest deck vertex`)
    assert.ok(r.lipAngleDeg > 10 && r.lipAngleDeg < 45)
  }
  assert.ok(rampLanding(archipelago, {}).some(c => c.metrics.dryLandings > 0))
})

// Bug caught: an azimuth or longitude sign error, so the "sunrise ahead" shot has the sun behind or high.
test('a sunrise dive has a low rising sun ahead of its camera, on the line to the landmark', async () => {
  const { sunriseDive } = await load('./queries-sky.ts')
  const { skyAt } = await load('./sky.ts')
  const rows = sunriseDive(archipelago, { top: 2 })
  assert.ok(rows.length > 0)
  for (const c of rows) {
    const [cx, , cz] = c.camera.position, [lx, , lz] = c.camera.aim
    const s = skyAt(archipelago, cx, cz, c.timeOfDay).sun
    assert.ok(s.elevationDeg >= 0.9 && s.elevationDeg <= 8.1, `sun ${s.elevationDeg}`)
    assert.ok(skyAt(archipelago, cx, cz, c.timeOfDay + 0.1).sun.elevationDeg > s.elevationDeg, 'rising')
    const toL = (Math.atan2(lx - cx, -(lz - cz)) * 180 / Math.PI + 360) % 360
    assert.ok(Math.abs(((toL - s.azimuthDeg) % 360 + 540) % 360 - 180) < 13)
  }
})
