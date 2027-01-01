/**
 * Penguins at the open leads (#1019, on #892's leads).
 *
 * Bugs these catch: a penguin walking on water or swimming through ice; one jumping at a change of
 * act; two players seeing different crossings; a crossing planned on a world with no leads; a
 * crossing missing one of the moments the captures look for.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { leadEdgeAt, planLeads } from '../../src/world/terrain/seaLeads'
import { seaLeadCount, seaLeadLength, seaLeadPools, seaLeadShelf, seaLeadWidth } from '../../shared/seaLeadParams'
import { iceWorldOf } from '../../src/world/creatures/iceFauna'
import { CROSS_MAX_OPEN, crossingPenguinAt, planLeadCrossings, type LeadCrossing } from '../../src/world/creatures/iceFauna/leadPenguins'
import { newBody, newPenguinPose } from '../../src/world/creatures/iceFauna/pose'
import { sharedTerrain } from './sharedTerrain'

const SEEDS = [373048, 1, 4242, 90210]
const WATER_ACTS = new Set(['enter', 'swim', 'porpoise', 'exit'])

afterEach(() => { applyPlanet('volcanic', 1); snapSeaLevel() })

function glacial(seed: number, withLeads = true) {
  applyPlanet('ice', seed)
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings())
  const sampler = new HeightSampler(data)
  const sea = seaLevel()
  const o = withLeads
    ? { leads: seaLeadCount.value, pools: seaLeadPools.value, width: seaLeadWidth.value, length: seaLeadLength.value, shelf: seaLeadShelf.value }
    : { leads: 0, pools: 0, width: 18, length: 240, shelf: 10 }
  const leads = planLeads(data, sea, o)
  const world = iceWorldOf(data, sampler, sea, undefined, leads)
  return { world, leads, sea, sampler }
}

function walk(cr: LeadCrossing, world: ReturnType<typeof glacial>['world'], each: (m: number, t: number, b: ReturnType<typeof newBody>) => void, step = 0.5) {
  const b = newBody(), p = newPenguinPose()
  for (let m = 0; m < cr.members.length; m++) for (let t = 0; t < 2 * cr.half; t += step) {
    crossingPenguinAt(cr, m, world, 1_800_000_000 + t, b, p)
    expect([b.x, b.y, b.z, b.yaw, b.pitch, ...Object.values(p)].every(Number.isFinite)).toBe(true)
    each(m, t, b)
  }
}

describe('penguins cross the leads', () => {
  it.each(SEEDS)('seed %i: walk on the ice, swim only in open water, and pass through every moment', seed => {
    const { world, leads, sea, sampler } = glacial(seed)
    const crossings = planLeadCrossings(world, leads)
    expect(crossings.length).toBeGreaterThan(0)
    // Files cross ordinary leads only: never one wider than about 40 m of open water.
    for (const cr of crossings) expect(2 * (cr.r - leads.shelf)).toBeLessThanOrEqual(CROSS_MAX_OPEN)
    const acts = new Set<string>()
    for (const cr of crossings) walk(cr, world, (_m, _t, b) => {
      acts.add(b.act)
      if (WATER_ACTS.has(b.act)) {
        // In the water: above the bed, not far above the surface (a porpoise or a hop).
        expect(b.y).toBeGreaterThan(sampler.heightAt(b.x, b.z))
        expect(b.y).toBeLessThan(sea + 0.7)
        if (b.act === 'swim' || b.act === 'porpoise') expect(leadEdgeAt(leads, b.x, b.z)).toBeLessThan(0)
      } else {
        // On foot: on the ice, never on water.
        expect(leadEdgeAt(leads, b.x, b.z)).toBeGreaterThan(0)
        expect(Math.abs(b.y - world.ground(b.x, b.z))).toBeLessThan(0.05)
      }
    })
    for (const act of ['file', 'queue', 'enter', 'swim', 'porpoise', 'exit', 'mill']) expect(acts.has(act)).toBe(true)
  })

  it.each(SEEDS)('seed %i: nobody jumps through a whole round trip', seed => {
    const { world, leads } = glacial(seed)
    for (const cr of planLeadCrossings(world, leads)) {
      const b = newBody(), p = newPenguinPose()
      for (let m = 0; m < cr.members.length; m++) {
        let px = NaN, pz = NaN, pyaw = NaN
        for (let t = 0; t < 2 * cr.half; t += 0.05) {
          crossingPenguinAt(cr, m, world, 1_800_000_000 + t, b, p)
          if (Number.isFinite(px)) {
            expect(Math.hypot(b.x - px, b.z - pz), `member ${m} at ${t.toFixed(2)} (${b.act})`).toBeLessThan(0.5)
            // A penguin turns briskly, but never in one frame: under 4 rad/s.
            expect(Math.abs(Math.atan2(Math.sin(b.yaw - pyaw), Math.cos(b.yaw - pyaw))), `turn, member ${m} at ${t.toFixed(2)} (${b.act})`).toBeLessThan(0.2)
          }
          px = b.x; pz = b.z; pyaw = b.yaw
        }
      }
    }
  })

  it('plans the same crossings twice, and none without leads', () => {
    const a = glacial(373048), b = glacial(373048)
    expect(JSON.stringify(planLeadCrossings(b.world, b.leads))).toBe(JSON.stringify(planLeadCrossings(a.world, a.leads)))
    const none = glacial(373048, false)
    expect(planLeadCrossings(none.world, none.leads)).toEqual([])
  })
})
