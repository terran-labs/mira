import { afterEach, expect, it } from 'vitest'
import { tropicWhaleLength } from '../../shared/faunaParams'
import { canonicalNameSeed, canonicalSeed } from '../../shared/publicWorldIdentity'
import { wrapDelta, wrapDistance } from '../../shared/wrap'
import { WhaleSky, WhaleWatch } from '../../src/world/creatures/seaFauna/whaleWatch'
import { findWhaleSite, WHALE_REACH } from '../../src/world/creatures/seaFauna/whaleSite'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { effectiveDayLength } from '../../src/world/sky/dayCycle'
import { seaFrozen } from '../../src/world/terrain/seaIce'
import { currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { AbyssalField } from '../../src/world/water/AbyssalFauna'
import { SWIM_CELL } from '../../src/world/water/seaPassages'
import { anchorOf, newPose, whaleSharkPose, type WhaleSharkPose } from '../../src/world/water/whaleSharks/pose'
import { bodySection } from '../../src/world/water/whaleSharks/shape'
import { planWorldWhaleSharks, whaleSharkOptions, whaleSharkWorldOf } from '../../src/world/water/whaleSharks/world'
import { sharedTerrain } from '../world/sharedTerrain'

const seeds = [canonicalSeed('archipelago'), 618937]
afterEach(() => { applyPlanet('volcanic', 1); snapSeaLevel() })

function seaWorld(seed: number, world: 'archipelago' | 'swamp' = 'archipelago') {
  applyPlanet(world, seed, { nameSeed: canonicalNameSeed(world), source: 'preset', fresh: true })
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings(), { sealed: true })
  const sea = { sea: seaLevel(), seaKind: worldSeaKind.value, frozen: seaFrozen() }
  const sampler = new HeightSampler(data)
  const field = new AbyssalField({ data, liquidLevelAt: () => sea.sea, liquidKindAt: () => 'water',
    heightAt: (x, z) => sampler.heightAt(x, z) }, data.size, data.settings.look)
  return { data, sea, field }
}

it('leaves each great whale its full reach through a day of swims and night watches', () => {
  for (const seed of seeds) {
    const { data, sea, field } = seaWorld(seed)
    planWorldWhaleSharks(data, sea, whaleSharkOptions())
    const site = findWhaleSite(data, whaleSharkWorldOf(data, sea), tropicWhaleLength.value)!
    const family = [new WhaleWatch(0), new WhaleWatch(1), new WhaleWatch(2)]
    const sky = new WhaleSky(), start = 1_800_000_000
    for (let t = start; t < start + effectiveDayLength(); t += .5) {
      const light = sky.at(site, data.size, t)
      for (const w of family) {
        w.update(site, data.size, sea.sea, t, .5, light, undefined, [])
        const { x, y, z } = w.position, radius = WHALE_REACH * site.scale * (w.index === 2 ? .25 : 1)
        field.step(.1, w.position, [], 1, data.size, t)
        for (const [xyz, n] of [[field.jellyAt, field.jellyCount], [field.mantaAt, field.mantaCount]] as const) {
          for (let k = 0; k < n * 4; k += 4) {
            if (Math.hypot(x - xyz[k], y - xyz[k + 1], z - xyz[k + 2]) < radius + xyz[k + 3] * .8)
              throw Error(`Seed ${seed}, a local swimmer enters whale ${w.index}'s reach at ${t}`)
          }
        }
        for (let j = 0; j < w.index; j++) {
          const reach = WHALE_REACH * site.scale * (w.index === 2 ? 1.25 : 2)
          if (family[j].position.distanceTo(w.position) < reach)
            throw Error(`Seed ${seed}, whales ${j} and ${w.index} at ${t}`)
        }
      }
    }
  }
})

// Inscribed samples of the body, fins and swept tail from shape.ts.
// The upper lobe can reach another animal long before the spines meet.
function sharkSections() {
  const points: { a: number; along: number; x: number; y: number; r: number; span: number }[] = []
  const add = (a: number, x: number, y: number, r: number, span = 0, along = .5 - a) =>
    points.push({ a, along, x, y, r, span })
  for (let i = 0; i < 12; i++) {
    const a = .04 + i * .06, { w, h, lift } = bodySection(a)
    for (const side of [-1, 0, 1]) add(a, side * Math.max(0, w - h), lift, h)
  }
  for (let i = -6; i <= 6; i++) {
    const u = Math.abs(i / 6)
    const along = -.47 - .12 * u ** 1.3 * (i >= 0 ? 1.15 : .9) - .0425 * (1 - .85 * u) + .03 * (1 - u)
    add(.92 + .08 * u, 0, .012 + u * (i >= 0 ? .26 * .92 : -.17 * .85), .012 * (1 - u * .7), 0, along)
  }
  for (let i = 1; i <= 4; i++) {
    const u = i / 4, d = .465 + .08 * u * u, back = bodySection(d)
    add(d, 0, back.lift + .92 * back.h + .11 * u, .01 * (1 - .75 * u), u)
    const a = .27 + .16 * u * u, gill = bodySection(a)
    for (const side of [-1, 1])
      add(a, side * (.875 * gill.w + .152 * u), gill.lift - .284 * gill.h - .0496 * u - .01 * u * u, .01 * (1 - .75 * u), u)
  }
  return points
}

const sections = sharkSections()
function hull(p: WhaleSharkPose, length: number, stroke: number, cruise: number) {
  // Transform the three axes once per pose. All 61 samples use this frame.
  const axis = (x: number, y: number, z: number) => {
    const a = newPose()
    anchorOf(p, x, y, z, 1, a)
    return { x: a.x - p.x, y: a.y - p.y, z: a.z - p.z }
  }
  const forward = axis(length, 0, 0), side = axis(0, length, 0), up = axis(0, 0, length)
  const turn = Math.max(-1, Math.min(1, p.turn))
  const size = (.05 + .035 * Math.min(1, p.speed / Math.max(1, cruise))) * stroke
  const lift = .012 * Math.sin(p.tail * .5 + 1.3)
  function smooth(x: number) {
    const u = Math.max(0, Math.min(1, x))
    return u * u * (3 - 2 * u)
  }
  let low = Infinity, high = -Infinity
  const points = sections.map(({ a, along, x, y, r, span }) => {
    const wave = Math.sin(p.tail - a * 5) * smooth((a - .22) / .78) ** 2 * size
    const curve = turn * .6 * (a - .3) ** 2 * (smooth((a - .3) / .3) + .2)
    const across = x + wave + curve, above = y + span * lift
    const dy = forward.y * along + side.y * across + up.y * above
    low = Math.min(low, p.y + dy - r * length)
    high = Math.max(high, p.y + dy + r * length)
    return {
      x: forward.x * along + side.x * across + up.x * above, y: dy,
      z: forward.z * along + side.z * across + up.z * above, r: r * length,
    }
  })
  return { low, high, points }
}

// The bell and wing tests below bound each resident to its own cell.
// Only step the camera simulation when a shark can reach their water.
function residentWater(field: AbyssalField, size: number) {
  const n = Math.round(size / SWIM_CELL), width = size / n
  const top = new Float64Array(n * n).fill(-Infinity)
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const cell = field.cellAt(i, j), k = j * n + i
    for (const a of cell.jellies) top[k] = Math.max(top[k], a.y + a.sway + .8 * a.scale)
    for (const m of cell.mantas) top[k] = Math.max(top[k], m.y + m.heave + m.scale + .05)
  }
  return (p: WhaleSharkPose, length: number) => {
    const u = (p.x + size / 2) / width, v = (p.z + size / 2) / width, r = .72 * length / width
    for (let j = Math.floor(v - r); j <= v + r; j++) for (let i = Math.floor(u - r); i <= u + r; i++) {
      if (p.y - .72 * length <= top[((j + n) % n) * n + (i + n) % n]) return true
    }
    return false
  }
}

// Read the game positions at the same room time as each shark. The public
// survey also samples the animals on independent clocks.
function neighbour(field: AbyssalField, p: WhaleSharkPose, length: number, stroke: number, cruise: number) {
  let body: ReturnType<typeof hull> | undefined
  function touches(dx: number, dy: number, dz: number, r: number) {
    if (dx * dx + dy * dy + dz * dz > (.72 * length + r) ** 2) return false
    body ??= hull(p, length, stroke, cruise)
    return body.points.some(b => (dx - b.x) ** 2 + (dy - b.y) ** 2 + (dz - b.z) ** 2 < (r + b.r) ** 2)
  }
  for (let k = 0; k < field.jellyCount * 4; k += 4) {
    const a = field.jellyAt
    if (touches(a[k] - p.x, a[k + 1] - p.y, a[k + 2] - p.z, .8 * a[k + 3])) return 'bell'
  }
  for (let k = 0; k < field.mantaCount * 4; k += 4) {
    const m = field.mantaAt, angle = field.mantaPose[k], scale = m[k + 3]
    const reach = .72 * length + scale + .05
    if (Math.abs(m[k] - p.x) > reach || Math.abs(m[k + 2] - p.z) > reach || Math.abs(m[k + 1] - p.y) > reach) continue
    for (let f = -.75; f <= .75; f += .25) {
      if (touches(m[k] - p.x + Math.cos(angle) * f * scale, m[k + 1] - p.y,
        m[k + 2] - p.z - Math.sin(angle) * f * scale, scale * .12 * (1 - Math.abs(f)) + .05)) return 'wing'
    }
  }
}

it('keeps shark bodies apart at ordinary vents and meetings and out of the whale watch through a full circuit', () => {
  for (const [world, worlds] of [['archipelago', seeds], ['swamp', [canonicalSeed('swamp'), 613097]]] as const) for (const seed of worlds) {
    const { data, sea, field } = seaWorld(seed, world)
    const plan = planWorldWhaleSharks(data, sea, whaleSharkOptions())
    const sharks = plan.families.flatMap((family, fi) => family.members.map(({ length, stroke }, mi) =>
      ({ fi, mi, length, stroke, p: newPose(), spine: null as ReturnType<typeof hull> | null })))
    expect(plan.families.length).toBeGreaterThan(1)
    if (world === 'archipelago') expect(plan.watch).toBeDefined()
    // A discrete switch of depth at the edge of a ring could cross a
    // neighbour between samples. No swimmer travels a cm in 20 microseconds.
    for (const family of plan.families) for (const leg of family.legs) {
      const fi = family.index, edge = leg.start - family.phase
      for (let mi = 0; mi < family.members.length; mi++) {
        const a = whaleSharkPose(plan, fi, mi, edge - .00001, newPose())
        const b = whaleSharkPose(plan, fi, mi, edge + .00001, newPose())
        if (Math.hypot(wrapDistance(a.x, a.z, b.x, b.z, plan.size), a.y - b.y) > .01)
          throw Error(`Seed ${seed}, shark ${fi}.${mi} jumps at a ${leg.kind} boundary at ${edge}`)
      }
    }
    const near = residentWater(field, data.size)
    const watch = plan.watch, start = 1_800_000_000
    // The circuit outlasts a Tropic day. The crowded departure was
    // 2,364 seconds in, long after the sun had come round again.
    for (let t = start; t < start + plan.cycle; t += .5) {
      for (let i = 0; i < sharks.length; i++) {
        const a = sharks[i]
        const p = whaleSharkPose(plan, a.fi, a.mi, t, a.p)
        if (p.mood !== 'breach' && Math.abs(p.vy) > 1.5)
          throw Error(`Seed ${seed}, shark ${a.fi}.${a.mi} moves vertically at ${p.vy} m/s at ${t}`)
        if (near(p, a.length)) {
          field.step(.1, p, [], 1, data.size, t)
          const hit = neighbour(field, p, a.length, a.stroke, plan.cruise)
          if (hit) throw Error(`Seed ${seed}, shark ${a.fi}.${a.mi} meets a ${hit} at ${t} in ${p.x},${p.y},${p.z}`)
        }
        a.spine = null
        if (watch && wrapDistance(p.x, p.z, watch.x, watch.z, plan.size) < watch.radius + .5 * a.length)
          throw Error(`Seed ${seed}, shark ${i} enters the great whales' orbit at ${t}`)
        for (let j = 0; j < i; j++) {
          const b = sharks[j], dx = wrapDelta(p.x, b.p.x, plan.size), dz = wrapDelta(p.z, b.p.z, plan.size)
          const dy = b.p.y - p.y, reach = .72 * (a.length + b.length)
          if (dx * dx + dz * dz + dy * dy > reach * reach) continue
          a.spine ??= hull(p, a.length, a.stroke, plan.cruise)
          b.spine ??= hull(b.p, b.length, b.stroke, plan.cruise)
          // Most near neighbours are passing at distinct depths. Only
          // compare the individual fin and body samples in shared water.
          if (a.spine.high < b.spine.low || b.spine.high < a.spine.low) continue
          for (const u of a.spine.points) for (const v of b.spine.points) {
            const x = dx + v.x - u.x, z = dz + v.z - u.z, y = dy + v.y - u.y
            if (x * x + z * z + y * y < (u.r + v.r) ** 2)
              throw Error(`Seed ${seed}, sharks ${a.fi}.${a.mi} and ${b.fi}.${b.mi} at ${t}, heights ${p.y} and ${b.p.y}`)
          }
        }
      }
    }
  }
})

// The same full set of homes a player can find, including cells either side
// of the map seam. Each resident must keep its own margin to the boundary.
function* homes() {
  for (const seed of seeds) {
    const { data, sea, field } = seaWorld(seed)
    planWorldWhaleSharks(data, sea, whaleSharkOptions())
    const n = Math.round(data.size / SWIM_CELL), width = data.size / n, day = effectiveDayLength()
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      yield { x: i * width - data.size / 2, z: j * width - data.size / 2, width, day, ...field.cellAt(i, j) }
    }
  }
}

it('keeps neighbouring jelly bells apart through their entire drift', () => {
  let pairs = 0
  for (const { x, z, width, jellies } of homes()) for (const [i, a] of jellies.entries()) {
    // Bound each sine difference by the phase difference. This also holds
    // between samples, indefinitely, for any length of day.
    const edge = Math.min(a.x - x, x + width - a.x, a.z - z, z + width - a.z)
    if (edge + 1e-8 < 3.5 + .8 * a.scale) throw Error('a bell can drift into the next swarm')
    for (let j = 0; j < i; j++) {
      const b = jellies[j], phase = Math.abs(a.phase - b.phase) * 40
      const current = phase * Math.hypot(2 + 1.5 * 1.7, 2 * 1.3 + 1.5 * .6)
      if (Math.hypot(a.x - b.x, a.z - b.z) < .8 * (a.scale + b.scale) + current)
        throw Error('two bells share the same drift')
      pairs++
    }
  }
  expect(pairs).toBeGreaterThan(0)
})

it('leaves a wing between neighbouring manta circuits and a clear way past the swarm all day', () => {
  let shared = 0
  for (const { x, z, width, day, mantas, jellies } of homes()) for (const m of mantas) {
    if (!Number.isFinite(m.y + m.heave)) throw Error(`A ray lost its depth near ${x},${z}`)
    const rx = Math.hypot(m.a * m.ct, m.b * m.st), rz = Math.hypot(m.a * m.st, m.b * m.ct)
    const edge = Math.min(m.cx - x - rx, x + width - m.cx - rx, m.cz - z - rz, z + width - m.cz - rz)
    if (edge < .8 * m.scale) throw Error('a wing enters the next circuit')
    for (const j of jellies) {
      shared++
      for (let t = 1_800_000_000; t < 1_800_000_000 + day; t++) {
        const u = m.phase * 2 * Math.PI + t * m.rate, p = j.phase * 40
        const y = m.y + Math.sin(t * .13 + m.phase * 40) * m.heave - j.y - Math.sin(t * .09 + p * 2.1) * j.sway
        if (Math.abs(y) > .8 * j.scale + .45) continue
        const mx = m.a * Math.cos(u), mz = m.b * Math.sin(u)
        const dx = m.cx + mx * m.ct - mz * m.st - j.x - 2 * Math.sin(t * .11 + p) - 1.5 * Math.sin(t * .047 + 1.7 * p)
        const dz = m.cz + mx * m.st + mz * m.ct - j.z - 2 * Math.cos(t * .093 + 1.3 * p) - 1.5 * Math.sin(t * .052 + .6 * p)
        if (Math.hypot(dx, dz) < .8 * j.scale + .8 * m.scale) throw Error(`a manta meets a bell at ${t}`)
      }
    }
  }
  expect(shared).toBeGreaterThan(0)
})
