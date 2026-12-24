/**
 * Narwhals in the open leads (#1019).
 *
 * Bugs these catch: a narwhal, its tusk or its tail inside the ice; one passing through the shelf or
 * the bed; a pod squeezed into water too narrow or shallow for it; a jump at a change of act; two
 * players seeing different pods; a round that misses the moments the captures look for.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { leadEdgeAt, planLeads } from '../../src/world/terrain/seaLeads'
import { seaLeadCount, seaLeadLength, seaLeadPools, seaLeadShelf, seaLeadWidth } from '../../shared/seaLeadParams'
import { iceWorldOf } from '../../src/world/creatures/iceFauna'
import { NARWHAL_MIN_DEPTH, NARWHAL_MIN_OPEN, leadDepthAt, narwhalAt, planNarwhals } from '../../src/world/creatures/iceFauna/narwhals'
import { newBody, newWhalePose } from '../../src/world/creatures/iceFauna/pose'
import { sharedTerrain } from './sharedTerrain'

const SEEDS = [373048, 1, 4242, 90210]
/** Body centre to tusk tip and to the fluke notch at scale 1, metres (the model's half extents). */
const TUSK = 3.8, TAIL = 2.1

afterEach(() => { applyPlanet('volcanic', 1); snapSeaLevel() })

function glacial(seed: number, widths = 1) {
  applyPlanet('ice', seed)
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings())
  const sampler = new HeightSampler(data)
  const sea = seaLevel()
  const leads = planLeads(data, sea, { leads: seaLeadCount.value, pools: seaLeadPools.value, width: seaLeadWidth.value * widths, length: seaLeadLength.value, shelf: seaLeadShelf.value })
  return { data, sea, leads, world: iceWorldOf(data, sampler, sea, undefined, leads) }
}

describe('the narwhal pod lives in water that fits it', () => {
  it('on every seed has either a whole pod or none, and wider leads give it a home', () => {
    for (const seed of SEEDS) {
      const { data, leads, world } = glacial(seed)
      const pod = planNarwhals(world, leads, data.cell)
      if (pod) expect(pod.members.length).toBe(4)
    }
    // Wider leads (the giant cracks to come) only add homes.
    const wide = glacial(373048, 2.5)
    expect(planNarwhals(wide.world, wide.leads, wide.data.cell)).not.toBeNull()
  })

  it.each(SEEDS)('seed %i: body, tusk and tail stay in open water, clear of the shelf and the bed, through a whole round', seed => {
    const { data, sea, leads, world } = glacial(seed, 2.5)
    const pod = planNarwhals(world, leads, data.cell)
    if (!pod) return
    const b = newBody(), p = newWhalePose()
    const acts = new Set<string>()
    for (let m = 0; m < pod.members.length; m++) {
      const s = pod.members[m].scale
      let px = NaN, pz = NaN
      for (let t = 0; t < pod.period; t += 0.25) {
        narwhalAt(pod, m, leads, world, data.cell, 1_800_000_000 + t, b, p)
        expect([b.x, b.y, b.z, b.yaw, b.pitch, ...Object.values(p)].every(Number.isFinite)).toBe(true)
        acts.add(b.act)
        // Heading in the horizontal plane: yaw 0 faces +X.
        const hx = Math.cos(b.yaw), hz = -Math.sin(b.yaw), flat = Math.cos(b.pitch)
        for (const reach of [0, TUSK * s * flat, -TAIL * s * flat]) {
          expect(leadEdgeAt(leads, b.x + hx * reach, b.z + hz * reach)).toBeLessThan(-1)
        }
        // Above the shelving ice and the bed under it, and never far out of the water.
        const depth = leadDepthAt(leads, world, b.x, b.z, data.cell)
        expect(b.y).toBeGreaterThan(sea - depth + 0.3)
        expect(b.y).toBeLessThan(sea)
        if (Number.isFinite(px)) expect(Math.hypot(b.x - px, b.z - pz), `member ${m} at ${t} (${b.act})`).toBeLessThan(2.5)
        px = b.x; pz = b.z
      }
    }
    for (const act of ['travel', 'breathe', 'rest', 'tusk']) expect(acts.has(act)).toBe(true)
  })

  it('never takes a run narrower or shallower than the pod needs, and plans the same pod twice', () => {
    const { data, leads, world } = glacial(373048, 2.5)
    const pod = planNarwhals(world, leads, data.cell)
    if (!pod) return
    for (let i = 0; i < pod.line.length / 2; i++) {
      const x = pod.line[i * 2], z = pod.line[i * 2 + 1]
      expect(leadEdgeAt(leads, x, z)).toBeLessThan(-(NARWHAL_MIN_OPEN + leads.shelf) + 1e-6)
      expect(leadDepthAt(leads, world, x, z, data.cell)).toBeGreaterThan(NARWHAL_MIN_DEPTH - 1)
    }
    const again = glacial(373048, 2.5)
    expect(JSON.stringify(planNarwhals(again.world, again.leads, again.data.cell))).toBe(JSON.stringify(pod))
  })

  it('has no pod with no leads', () => {
    const { data, sea, world } = glacial(373048)
    const none = planLeads(data, sea, { leads: 0, pools: 0, width: 18, length: 240, shelf: 10 })
    expect(planNarwhals(world, none, data.cell)).toBeNull()
  })
})
