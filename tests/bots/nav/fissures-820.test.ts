/**
 * Granite fissures (#820): bots do not wedge in a cleft or a gully. A bot that drives into a cleft's
 * turning bowl or along a gully's floor must be able to plan its way back to an arrival pad, and a
 * gully must never cut off a route the hillside had before it was worn. The coordinator asked for
 * a bot path check over a few seeds, 23 December 2026.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { worldLavaAltitude } from '../../../shared/params'
import { createNavigator } from '../../../src/bots/nav/grid'
import type { Terrain, TerrainRoadPath } from '../../../src/world/Terrain'
import { applyPlanet } from '../../../src/world/planets'
import { generateTerrain, type TerrainData } from '../../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../../src/world/terrain/lava'
import { HeightSampler } from '../../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../../src/world/terrain/settings'
import { spawnPointAt } from '../../../src/world/terrain/spawn'
import { GROUND } from './fixtures'

afterAll(() => applyPlanet('volcanic', 1))

/** Worlds with clefts as well as gullies (seed 894493 has gullies only). */
const SEEDS = [4242, 2024, 123]

function asTerrain(data: TerrainData, sea: number): Terrain {
  const s = new HeightSampler(data)
  return {
    size: data.size,
    heightAt: (x, z) => s.heightAt(x, z),
    normalAt: (x, z, out) => s.normalAt(x, z, out),
    spawnPoint(i) { const p = spawnPointAt(s, i); return { position: { x: p.x, y: p.y, z: p.z }, heading: p.heading } as never },
    liquidHeightAt: (x, z) => lavaSurfaceAt(data.lava, x, z, sea),
    liquidKindAt: (x, z) => lavaSurfaceAt(data.lava, x, z, sea) > s.heightAt(x, z) ? 'water' : null,
    roadPaths: () => data.roads as readonly TerrainRoadPath[],
    vents: () => data.vents,
    dispose() {},
  } as Terrain
}

describe('bots do not wedge in granite fissures (#820)', () => {
  for (const seed of SEEDS) {
    it(`plans out of every cleft and along every gully, seed ${seed}`, () => {
      applyPlanet('alpine', seed, { nameSeed: 0, fresh: true })
      const base = currentTerrainSettings(), sea = worldLavaAltitude.value
      const on = generateTerrain(seed, { ...base, alpineFissures: 1 })
      const off = generateTerrain(seed, { ...base, alpineFissures: 0 })
      const navOn = createNavigator(asTerrain(on, sea)), navOff = createNavigator(asTerrain(off, sea))
      const pad = on.layout.spawns[0]
      const faults: string[] = []
      for (const [i, c] of (on.graniteFissures?.clefts ?? []).entries()) {
        const p = c.path, last = p.length / 4 - 1
        const r = navOn.route({ x: p[4 * last], z: p[4 * last + 1] }, { x: pad.x, z: pad.z }, GROUND)
        if (!r?.reached) faults.push(`cleft ${i}: no route from its bowl to the pad`)
      }
      for (const [i, g] of (on.graniteFissures?.gullies ?? []).entries()) {
        const p = g.path, mid = Math.floor(p.length / 8)
        const from = { x: p[4 * mid], z: p[4 * mid + 1] }
        const before = navOff.route(from, { x: pad.x, z: pad.z }, GROUND)
        if (!before?.reached) continue
        const after = navOn.route(from, { x: pad.x, z: pad.z }, GROUND)
        if (!after?.reached) faults.push(`gully ${i}: the pad was reachable from here before the gully and is not now`)
      }
      expect(faults, faults.join('\n')).toEqual([])
    }, 180_000)
  }
})
