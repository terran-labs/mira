/**
 * Trade Wind Harbour (#542): the only base that stands over water. Bugs caught: a court, ramp or
 * arrival pad under the sea; a causeway over water too deep or too steep-sided to leave; a mast in
 * a lane; a sail hung low enough to hit; and a sail that reads as flat facets.
 */
import { describe, expect, it } from 'vitest'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import { withSpaceBaseDistrict } from '../../src/world/architecture/districtLayout'
import { gardenDesign } from '../../src/world/architecture/spaceBaseGardens'
import { auditStructureClearance, isClearOfDrivables, LEVIATHAN_MIN_CEILING } from '../../src/world/architecture/grammar'
import { HARBOUR_MAX_DEPTH, HARBOUR_SCALES, lagoonHasShore } from '../../src/world/architecture/harbourSite'
import { buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import { groundFeatures } from '../../src/world/architecture/siteGrading'
import { buildTropicHarbour, HARBOUR_COURT_RADIUS } from '../../src/world/architecture/tropicHarbour'
import { settingsForRecipe } from '../../src/world/planetMap'
import { lobbyOrbitPlanets } from '../../src/world/planetRecipes'
import { PAD_DECK_RADIUS } from '../../src/world/terrain/roadConstants'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'

const SEA = 0

describe('Trade Wind Harbour', () => {
  it.each(HARBOUR_SCALES)('keeps masts out of the lanes and sails above them at scale %s', scale => {
    for (const seed of [1, 7, 42, 101, 207]) {
      const plan = buildTropicHarbour(seed, scale)
      expect(auditStructureClearance(plan)).toEqual([])
      const roadTop = Math.max(...plan.primitives.flatMap(p => p.kind === 'ramp' ? p.points.map(q => q[1]) : []))
      const sails = plan.primitives.filter(p => p.kind === 'sail')
      expect(sails).toHaveLength(3)
      for (const s of sails) {
        expect(isClearOfDrivables(s.x, s.z, s.mastRadius * 1.7, plan.primitives), `mast, seed ${seed}`).toBe(true)
        expect(s.y + s.foot - roadTop).toBeGreaterThan(LEVIATHAN_MIN_CEILING)
      }
    }
  })

  it('lights each sail as one curve at every level of detail', () => {
    const plan = buildTropicHarbour(42)
    const only = { ...plan, primitives: plan.primitives.filter(p => p.kind === 'sail').slice(0, 1) }
    for (const lod of [0, 1, 2, 3] as const) {
      const { positions, normals } = buildSpaceBaseGeometry(only, lod, false).meshes.shell
      // Skip the capped footing below the cloth. Each cloth vertex has one normal per face.
      const seen = new Map<string, Set<string>>()
      const sail = only.primitives[0]
      if (sail.kind !== 'sail') throw Error('Missing sail')
      for (let i = 0; i < positions.length; i += 3) {
        if (positions[i + 1] < sail.y + sail.foot) continue
        const key = [0, 1, 2].map(k => positions[i + k].toFixed(3)).join()
        const set = seen.get(key) ?? new Set()
        set.add([0, 1, 2].map(k => Math.abs(normals[i + k]).toFixed(3)).join())
        seen.set(key, set)
      }
      expect(seen.size).toBeGreaterThan(12)
      expect([...seen.values()].every(set => set.size === 1), `LOD${lod}`).toBe(true)
    }
  })

  it('stands on a dry beach over a lagoon a vehicle can leave', () => {
    const recipe = lobbyOrbitPlanets().find(p => p.id === 'archipelago')!
    const data = generateTerrain(canonicalSeed('archipelago'), { ...settingsForRecipe(recipe), spaceBases: 2 })
    const site = data.spaceBases?.[0]
    expect(site?.archetype).toBe('tropic-harbour')
    const plan = site!.plan!, s = new HeightSampler(data)
    const c = Math.cos(site!.yaw), sn = Math.sin(site!.yaw)
    const ground = (x: number, z: number) => s.heightAt(site!.x + x * c + z * sn, site!.z - x * sn + z * c)
    const ring = (x: number, z: number, r: number) => {
      for (let i = 0; i < 24; i++) {
        const a = i * Math.PI / 12
        expect(ground(x + r * Math.cos(a), z + r * Math.sin(a))).toBeGreaterThan(SEA + 0.8)
      }
    }
    ring(0, 0, HARBOUR_COURT_RADIUS)
    for (const { toe, dir, halfWidth } of groundFeatures(plan).ramps) {
      for (let d = 0; d <= 28; d += 2) for (const side of [-halfWidth, 0, halfWidth]) {
        expect(ground(toe[0] + dir[0] * d - dir[1] * side, toe[1] + dir[1] * d + dir[0] * side)).toBeGreaterThan(SEA + 0.8)
      }
    }
    ring(plan.arrivalDisc!.x, plan.arrivalDisc!.z, PAD_DECK_RADIUS)
    const beds = plan.primitives.flatMap(p =>
      p.kind === 'ramp' ? p.points.filter(q => q[1] > 7).map(q => ground(q[0], q[2]))
        : p.kind === 'sail' ? [ground(p.x, p.z)] : [])
    expect(Math.min(...beds)).toBeGreaterThan(SEA - HARBOUR_MAX_DEPTH)
    expect(beds.filter(y => y < SEA).length).toBeGreaterThan(beds.length / 2)
    expect(lagoonHasShore(ground, SEA, plan.footprintRadius / 2)).toBe(true)
  }, 60_000)

  // Report only: HARBOUR_SEEDS=lobby,1,2,3 prints which worlds have a beach, and how large a crescent.
  it.skipIf(!process.env.HARBOUR_SEEDS)('reports how many worlds have a beach that fits', () => {
    const recipe = lobbyOrbitPlanets().find(p => p.id === 'archipelago')!
    const seeds = process.env.HARBOUR_SEEDS!.split(',').map(s => s === 'lobby' ? canonicalSeed('archipelago') : Number(s))
    let fits = 0
    for (const seed of seeds) {
      const start = performance.now()
      const data = generateTerrain(seed, { ...settingsForRecipe(recipe), spaceBases: 2 })
      const base = data.spaceBases?.[0]
      if (base) fits++
      const seconds = ((performance.now() - start) / 1000).toFixed(1)
      console.log(`harbour seed ${seed}: ${base ? `fits, footprint ${base.footprintRadius} m` : 'no beach'}, ${seconds} s`)
    }
    console.log(`harbour fits ${fits} of ${seeds.length}`)
    for (const design of ['tropic-harbour', 'geodesic-overpass'] as const) {
      const base = generateWorldSpaceBase(design, 3, 42)
      const plan = withSpaceBaseDistrict(base, design, () => 0)
      const { detail } = gardenDesign('archipelago', plan)
      console.log(design, 'triangles', [0, 1, 2, 3].map(lod =>
        buildSpaceBaseGeometry(plan, lod as 0 | 1 | 2 | 3, false, undefined, detail).triangleCount).join(' '))
    }
  }, 900_000)
})
