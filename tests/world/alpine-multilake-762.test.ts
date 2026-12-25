/**
 * Alpine on the core planetary generator, landlocked, with lakes throughout (#762, the owner: "Alpine
 * needs to run through Mira's unified core planetary generator" and "should probably just have
 * lakes distributed throughout"). What must stay true:
 *  - Revision 2 runs the core passes, lakes included; revisions 0 and 1 keep their basin pipeline.
 *    (A saved world's ground moving under its players.)
 *  - A revision 2 world has no sea, and 3 to 6 lakes and tarns across the sphere, each 6 to 22 m deep,
 *    apart from one another, the primary within reach of the pad. (An ocean back; one pond; lakes
 *    merging; nothing to dive into.)
 *  - The primary lake lies beside the pad and below it, so its water is seen on arrival. (Arriving
 *    in the pad's hollow facing a rock wall, every lake on a bench above: all four seeds, #762.)
 *  - No road, tree or arrival pad is under an inland lake. (Drowned roads, trees or players.)
 */
import { afterAll, describe, expect, it } from 'vitest'
import { LONG_SWEEPS, sweepName } from '../longSweeps'
import { applyPlanet } from '../../src/world/planets'
import { alpineAscent, alpineRevisionParam } from '../../shared/previewParams'
import '../../src/world/terrain/settings'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { defaultPasses, generateTerrain, passesForWorld, terrainChecksum } from '../../src/world/terrain/generate'
import { inlandLakesPass } from '../../src/world/terrain/inlandLakes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { floorAt, groundBefore, toWorld } from '../../src/world/terrain/caves/cavernShape'
import { TREE_STRIDE } from '../../src/world/terrain/forest'
import { waterBodiesOf } from '../../src/world/water/waterBody'
import { wrapDelta } from '../../shared/wrap'

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

// Revision 2 alone makes the world landlocked (settings.ts isLandlocked): no landlocked flag is set.
// alpineGeomorph (#807) reshapes the mountains before the lakes are planned: the lake rules hold either way.
const sierra = (revision: number, alpineGeomorph = 0) => ({ ...currentTerrainSettings(), alpineAscent: 1, alpineRelief: 4, alpineRevision: revision, landlocked: 0, alpineGeomorph })

/** Frozen rev-0 and rev-1 checksums so multi-lake rev-2 work never moves saved basin worlds. */
const SAVED_BASIN_CHECKSUMS: ReadonlyArray<[revision: number, seed: number, checksum: number]> = [
  [0, 373048, 4200248396],
  [0, 1, 2227894310],
  [1, 373048, 3226333531],
  [1, 1, 2701953861],
]

function primaryCarvedWater(s: HeightSampler, lake: { x: number; z: number; radius: number; surface: number }): { wetCells: number; maxDepth: number } {
  let wetCells = 0
  let maxDepth = 0
  const r2 = lake.radius * lake.radius
  for (let dz = -lake.radius; dz <= lake.radius; dz += 4) {
    for (let dx = -lake.radius; dx <= lake.radius; dx += 4) {
      if (dx * dx + dz * dz > r2) continue
      const dep = lake.surface - s.heightAt(lake.x + dx, lake.z + dz)
      if (dep > 0) {
        wetCells++
        if (dep > maxDepth) maxDepth = dep
      }
    }
  }
  return { wetCells, maxDepth }
}

describe('Alpine on the core generator, with lakes (#762)', () => {
  it('lets a client build revision 2 (it advertises the revision parameter\'s maximum)', () => {
    // An edit once raised alpineAscent's range instead, and every new world was lowered to 1.
    expect(alpineRevisionParam.def.max).toBe(2)
    expect(alpineAscent.def.max).toBe(1)
  })

  it('runs the core passes from revision 2 and keeps the basin before it', () => {
    applyPlanet('alpine', 373048, { nameSeed: 1, fresh: true })
    for (const revision of [0, 1]) {
      const names = passesForWorld({ settings: sierra(revision) }).map(p => p.name)
      expect(names, `revision ${revision}`).not.toContain(inlandLakesPass.name)
      expect(names, `revision ${revision}`).toContain('forest')
      expect(names.length, `revision ${revision}`).toBe(3)
    }
    const core = passesForWorld({ settings: sierra(2) }).map(p => p.name)
    expect(core).toContain(inlandLakesPass.name)
    expect(core).toContain('roads')
    expect(core).toContain('caverns')
  })

  it.each(SAVED_BASIN_CHECKSUMS)('keeps rev-%i seed %i terrain bit-for-bit identical', (revision, seed, checksum) => {
    applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
    const data = generateTerrain(seed, sierra(revision))
    expect(data.inlandLakes ?? []).toEqual([])
    expect(terrainChecksum(data)).toBe(checksum)
  }, 60_000)

  it.each([4, 7])('buries both ends of the shelter lintel and its centre on seed %i', seed => {
    applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
    const data = generateTerrain(seed, currentTerrainSettings())
    const c = data.caverns?.find(cave => cave.shelter)
    if (!c) throw new Error('Missing lakeside shelter')
    const crown = floorAt(c, c.portal) + c.tunnelHeight
    const cover = [-c.tunnelHalf, 0, c.tunnelHalf].map(lane => {
      const { x, z } = toWorld(c, c.portal, lane, { x: 0, z: 0 })
      return groundBefore(c, data.cell, data.size / 2, x, z) - crown
    })
    expect(Math.min(...cover)).toBeGreaterThanOrEqual(4)
  })

  for (const geomorph of [0, 1]) for (const seed of [373048, 1, 4, 4242, 680636]) {
    it(`gives seed ${seed} lakes and no sea, drowning nothing${geomorph ? ' (geomorphology on)' : ''}`, () => {
      applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
      const fresh = currentTerrainSettings()
      expect(fresh).toMatchObject({ alpineRevision: 2, alpineGeomorph: 1 })
      const data = generateTerrain(seed, geomorph ? fresh : sierra(2, 0))
      const size = data.size
      const bodies = waterBodiesOf(data, -80, 1)
      expect(bodies.some(b => b.kind === 'ocean' || !b.center), 'a sea').toBe(false)
      const lakes = bodies.filter(b => b.kind === 'lake' || b.kind === 'tarn')
      expect(lakes.length).toBeGreaterThanOrEqual(3)
      expect(lakes.length).toBeLessThanOrEqual(6)
      const inland = data.inlandLakes ?? []
      expect(inland.length).toBeGreaterThanOrEqual(3)
      const dist = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(wrapDelta(a.x, b.x, size), wrapDelta(a.z, b.z, size))
      for (const l of inland) {
        expect(l.depth).toBeGreaterThanOrEqual(6)
        expect(l.depth).toBeLessThanOrEqual(22)
        for (const o of inland) if (o !== l) expect(dist(l, o), 'lakes apart').toBeGreaterThan(l.radius + o.radius)
      }
      const primary = inland.find(l => l.primary)
      const pad = data.layout.spawns[0]
      expect(primary, 'a primary lake').toBeTruthy()
      expect(dist(primary!, pad)).toBeLessThan(600)
      const s0 = new HeightSampler(data)
      expect(primary!.surface, 'the primary lake under the pad').toBeLessThan(s0.heightAt(pad.x, pad.z))
      expect(dist(primary!, pad) - primary!.radius, 'the primary lake beside the pad').toBeLessThan(160)
      const water = primaryCarvedWater(s0, primary!)
      expect(water.wetCells, `seed ${seed} primary lake holds open water`).toBeGreaterThanOrEqual(40)
      expect(water.maxDepth, `seed ${seed} primary lake real carved depth`).toBeGreaterThanOrEqual(1.8)
      // Nothing under an inland lake: its surface over the ground within its radius.
      const s = s0
      const under = (x: number, z: number) => inland.some(l => dist(l, { x, z }) < l.radius && l.surface > s.heightAt(x, z))
      expect(under(pad.x, pad.z), 'the pad').toBe(false)
      for (const r of data.roads) for (const p of r.points) expect(under(p.x, p.z), `road point (${p.x.toFixed(0)}, ${p.z.toFixed(0)})`).toBe(false)
      for (let i = 0; i < data.trees.length; i += TREE_STRIDE) expect(under(data.trees[i], data.trees[i + 2]), `tree ${i / TREE_STRIDE}`).toBe(false)
    }, 60_000)
  }

  it.runIf(LONG_SWEEPS)(sweepName(true, 'gives every seed in 1..20 a real near-pad lake shore <= 200 m with dry pad and clear roads'), () => {
    const passes = defaultPasses()
    const lakePasses = passes.slice(0, passes.findIndex(p => p.name === inlandLakesPass.name) + 1)
    const outliers: string[] = []
    for (let seed = 1; seed <= 20; seed++) {
      applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
      const data = generateTerrain(seed, sierra(2), { passes: lakePasses })
      const size = data.size
      const pad = data.layout.spawns[0]
      const inland = data.inlandLakes ?? []
      const primary = inland.find(l => l.primary)
      const dist = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(wrapDelta(a.x, b.x, size), wrapDelta(a.z, b.z, size))
      const s = new HeightSampler(data)
      if (!primary) {
        outliers.push(`seed ${seed}: no primary lake`)
        continue
      }
      const shore = dist(primary, pad) - primary.radius
      const water = primaryCarvedWater(s, primary)
      const under = (x: number, z: number) => inland.some(l => dist(l, { x, z }) < l.radius && l.surface > s.heightAt(x, z))
      const padWet = under(pad.x, pad.z)
      let drownedRoads = 0
      for (const r of data.roads) for (const p of r.points) if (under(p.x, p.z)) drownedRoads++
      if (shore > 200 || primary.surface >= s.heightAt(pad.x, pad.z) || water.wetCells < 40 || water.maxDepth < 1.5 || padWet || drownedRoads > 0) {
        outliers.push(`seed ${seed}: shore=${shore.toFixed(1)}m wetCells=${water.wetCells} maxDepth=${water.maxDepth.toFixed(1)}m padWet=${padWet} drownedRoads=${drownedRoads}`)
      }
    }
    expect(outliers, outliers.join('\n')).toEqual([])
  }, 60_000)
})
