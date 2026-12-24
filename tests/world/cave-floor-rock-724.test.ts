/**
 * Issue 724: inside a cave the ground is rock. What must stay true, for every kind of enclosed space
 * (hillside caverns, through tunnels, spring outlets, volcano chambers, lava tubes, sea caves, tide
 * and grottos) across several worlds:
 *  - a point on the floor inside is inside an enclosure, so marks, sound, grip, impacts and dust read
 *    rock there (`groundAt`); the bug: the heightfield named a cave floor as the hill's grass;
 *  - a point on the hill above the same cave, and open ground away from caves, is not;
 *  - no fern or succulent is placed inside any enclosure.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel, seaLevel } from '../../src/world/seaLevel'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { centreline, floorAt, hasChamber, chamberCentreS, type CavernPlacement } from '../../src/world/terrain/caves/cavernShape'
import { insideEnclosureAt } from '../../src/world/terrain/caves/enclosurePlan'
import { cavernRoofAt } from '../../src/world/terrain/caves/cavernVolume'
import { isCoastalGrotto, isSubmergedCavern } from '../../src/world/terrain/caves/seaCaveLayout'
import { solvedFloorAt } from '../../src/world/terrain/caves/springSolve'
import { fernSites } from '../../src/world/terrain/ArchipelagoFerns'
import { buildMixedSucculentLayout } from '../../src/world/terrain/SucculentGroves'

afterEach(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  params.set(terrainCaves.def.id, terrainCaves.def.default)
})

function world(planet: string, seed: number) {
  applyPlanet(planet, seed, { nameSeed: 1 })
  snapSeaLevel()
  params.set(terrainCaves.def.id, 1)
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  return { data, ground: new HeightSampler(data) }
}

function kindOf(c: CavernPlacement): string {
  if (isSubmergedCavern(c)) return 'submarine'
  if (isCoastalGrotto(c)) return 'grotto'
  if (c.kind && c.kind !== 'cavern') return c.kind
  return c.through ? 'through-tunnel' : 'cavern'
}

const at = (c: CavernPlacement, s: number, t: number) => ({ x: c.x + s * c.dirX - t * c.dirZ, z: c.z + s * c.dirZ + t * c.dirX })

/** Worlds that between them hold every cave kind, Mire for succulents and Archipelago for ferns. */
const WORLDS: readonly [string, number][] = [['alpine', 7], ['archipelago', 8526], ['archipelago', 7], ['swamp', 7], ['volcanic', 1]]

describe('inside a cave the ground is rock (#724)', () => {
  const kinds = new Set<string>()
  for (const [planet, seed] of WORLDS) {
    it(`${planet} ${seed}`, () => {
      const { data, ground } = world(planet, seed)
      const faults: string[] = []
      for (const c of data.caverns ?? []) {
        const kind = kindOf(c)
        // A spring's cave (#819): its pool, and half the way out to its door.
        if (c.solved) {
          const { pool, water } = c.solved, m = c.mouths![0]
          for (const k of [0, 0.5]) {
            const x = pool.x + (m.x - pool.x) * k, z = pool.z + (m.z - pool.z) * k, floor = solvedFloorAt(c.solved, x, z, water + 0.5)
            if (floor === undefined || !insideEnclosureAt(data, x, floor + 0.05, z)) faults.push(`${kind} ${k ? 'on its way out' : 'at its pool'}: floor not inside`)
            else kinds.add(kind)
            if (insideEnclosureAt(data, x, ground.heightAt(x, z) + 0.5, z)) faults.push(`${kind} ${k ? 'on its way out' : 'at its pool'}: hill above reads inside`)
          }
          continue
        }
        // The floor well inside: a few metres past the portal, and the chamber or mid-bore.
        const deep = hasChamber(c) && !c.through ? chamberCentreS(c) : c.length * 0.5
        for (const s of [c.portal + 4, deep]) {
          const p = at(c, s, centreline(c, s))
          const y = Math.max(ground.heightAt(p.x, p.z), floorAt(c, s))
          if (!insideEnclosureAt(data, p.x, y + 0.05, p.z)) faults.push(`${kind} at s=${s.toFixed(1)}: floor not inside`)
          else kinds.add(kind)
          // The hill over the same spot is outside.
          const roof = cavernRoofAt(data, c, p.x, p.z)
          if (roof - y > 3 && insideEnclosureAt(data, p.x, roof + 0.5, p.z)) faults.push(`${kind} at s=${s.toFixed(1)}: hill above reads inside`)
        }
      }
      // Ferns and succulents are never placed inside an enclosure.
      for (const site of fernSites(ground).flat()) {
        if (insideEnclosureAt(data, site.x, site.y + 0.05, site.z)) faults.push(`fern inside a cave at (${site.x.toFixed(0)}, ${site.z.toFixed(0)})`)
      }
      const sea = seaLevel()
      const liquidTop = (x: number, z: number) => (data.lava ? lavaSurfaceAt(data.lava, x, z, sea) : sea)
      const wet = (x: number, z: number) => ground.heightAt(x, z) <= liquidTop(x, z)
      const succ = buildMixedSucculentLayout(data, ground, liquidTop, wet)
      for (const p of [...succ.paddles, ...succ.rosettes]) {
        if (insideEnclosureAt(data, p.x, p.y + 0.05, p.z)) faults.push(`succulent inside a cave at (${p.x.toFixed(0)}, ${p.z.toFixed(0)})`)
      }
      expect(faults, faults.join('\n')).toEqual([])
    }, 120_000)
  }
  it('the worlds above hold every cave kind', () => {
    for (const k of ['cavern', 'through-tunnel', 'spring-outlet', 'volcano-chamber', 'lava-tube', 'submarine', 'grotto']) {
      expect([...kinds], k).toContain(k)
    }
  })
  it('open ground away from every cave is not inside', () => {
    const { data, ground } = world('alpine', 7)
    const pad = data.layout.spawns[0]
    expect(insideEnclosureAt(data, pad.x, ground.heightAt(pad.x, pad.z) + 0.05, pad.z)).toBe(false)
  })
})
