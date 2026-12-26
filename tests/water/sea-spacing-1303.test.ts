import { afterEach, expect, it } from 'vitest'
import { canonicalNameSeed, canonicalSeed } from '../../shared/publicWorldIdentity'
import { wrapDelta, wrapDistance } from '../../shared/wrap'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { effectiveDayLength } from '../../src/world/sky/dayCycle'
import { seaFrozen } from '../../src/world/terrain/seaIce'
import { currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { layoutCell, type FaunaWater } from '../../src/world/water/AbyssalFauna'
import { SWIM_CELL } from '../../src/world/water/seaPassages'
import { newPose, whaleSharkPose, type WhaleSharkPose } from '../../src/world/water/whaleSharks/pose'
import { bodySection } from '../../src/world/water/whaleSharks/shape'
import { planWorldWhaleSharks, whaleSharkOptions } from '../../src/world/water/whaleSharks/world'
import { sharedTerrain } from '../world/sharedTerrain'

const seeds = [canonicalSeed('archipelago'), 618937]
afterEach(() => { applyPlanet('volcanic', 1); snapSeaLevel() })

// Compare the actual broad head and narrowing body, including a nose passing
// through another shark when the centres are more than half a length apart.
const sections = Array.from({ length: 12 }, (_, i) => {
  const a = .04 + i * .06
  return { ...bodySection(a), along: .5 - a }
})
function hull(p: WhaleSharkPose, length: number) {
  const x = Math.sin(p.yaw), z = Math.cos(p.yaw), c = Math.cos(p.pitch), s = Math.sin(p.pitch)
  return sections.flatMap(({ along, w, h }) => [-1, 0, 1].map(side => {
    const across = side * Math.max(0, w - h)
    return { x: (x * c * along + z * across) * length, y: s * along * length,
      z: (z * c * along - x * across) * length, r: h * length }
  }))
}

it('keeps shark bodies apart at ordinary vents and meetings and out of the whale watch all day', () => {
  for (const seed of seeds) {
    applyPlanet('archipelago', seed, { nameSeed: canonicalNameSeed('archipelago'), source: 'preset', fresh: true })
    snapSeaLevel()
    const data = sharedTerrain(seed, currentTerrainSettings(), { sealed: true })
    const sea = { sea: seaLevel(), seaKind: worldSeaKind.value, frozen: seaFrozen() }
    const plan = planWorldWhaleSharks(data, sea, whaleSharkOptions())
    const sharks = plan.families.flatMap((family, fi) => family.members.map(({ length }, mi) =>
      ({ fi, mi, length, p: newPose(), spine: null as ReturnType<typeof hull> | null })))
    expect(plan.families.length).toBeGreaterThan(1)
    expect(plan.watch).toBeDefined()
    const watch = plan.watch!, start = 1_800_000_000
    for (let t = start; t < start + effectiveDayLength(); t += .5) {
      for (let i = 0; i < sharks.length; i++) {
        const a = sharks[i]
        const p = whaleSharkPose(plan, a.fi, a.mi, t, a.p)
        a.spine = null
        if (wrapDistance(p.x, p.z, watch.x, watch.z, plan.size) < watch.radius + .5 * a.length)
          throw Error(`Seed ${seed}, shark ${i} enters the great whales' orbit at ${t}`)
        for (let j = 0; j < i; j++) {
          const b = sharks[j], dx = wrapDelta(p.x, b.p.x, plan.size), dz = wrapDelta(p.z, b.p.z, plan.size)
          const dy = b.p.y - p.y, reach = .55 * (a.length + b.length)
          if (dx * dx + dz * dz + dy * dy > reach * reach) continue
          a.spine ??= hull(p, a.length)
          b.spine ??= hull(b.p, b.length)
          for (const u of a.spine) for (const v of b.spine) {
            const x = dx + v.x - u.x, z = dz + v.z - u.z, y = dy + v.y - u.y
            if (x * x + z * z + y * y < (u.r + v.r) ** 2)
              throw Error(`Seed ${seed}, sharks ${a.fi}.${a.mi} and ${b.fi}.${b.mi} at ${t}, heights ${p.y} and ${b.p.y}`)
          }
        }
      }
    }
  }
})

// A full cell on a shelf, a trench and deep water. The most crowded cases
// have little room to separate by depth.
const water: FaunaWater = { heightAt: x => -26 + 15 * Math.cos(x / 38), liquidLevelAt: () => 0, liquidKindAt: () => 'water' }
const cells = seeds.flatMap(seed => Array.from({ length: 200 }, (_, k) => {
  const x = k * SWIM_CELL
  return { x, ...layoutCell(water, x, 0, SWIM_CELL, seed + k) }
}))

it('keeps neighbouring jelly bells apart through their entire drift', () => {
  let pairs = 0
  for (const { x, jellies } of cells) for (const [i, a] of jellies.entries()) {
    // Bound each sine difference by the phase difference. This also holds
    // between samples, indefinitely, for any length of day.
    const edge = Math.min(a.x - x, x + SWIM_CELL - a.x, a.z, SWIM_CELL - a.z)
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
  for (const { x, mantas, jellies } of cells) for (const m of mantas) {
    const rx = Math.hypot(m.a * m.ct, m.b * m.st), rz = Math.hypot(m.a * m.st, m.b * m.ct)
    const edge = Math.min(m.cx - x - rx, x + SWIM_CELL - m.cx - rx, m.cz - rz, SWIM_CELL - m.cz - rz)
    if (edge < .8 * m.scale) throw Error('a wing enters the next circuit')
    for (const j of jellies) {
      shared++
      for (let t = 0; t < 1620; t++) {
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
