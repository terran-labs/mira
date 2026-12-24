/**
 * A brush stroke moves no plant, grotto, wreck or rock that it does not touch (#542).
 *
 * The bug this catches: several plantings draw every place from one run of random numbers, or pick
 * the best few places in the whole world. One hollow dug on a hillside then moved every giant plant
 * on the planet, the ones beside the player included, and their solid stems with them.
 */
import { describe, expect, it } from 'vitest'
import { PLANETS } from '../../src/world/planets'
import { settingsForRecipe } from '../../src/world/planetMap'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { SCULPT, type SculptStamp } from '../../src/world/terrain/sculpt'
import { holdAt, structureHold } from '../../src/world/terrain/heldGround'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { buildGrottoLayout } from '../../src/world/terrain/Grottos'
import { buildSunkenLayout } from '../../src/world/terrain/sunkenStructures'
import { BENTHIC_STRIDE, buildBenthicLayout } from '../../src/world/terrain/benthic'
import { buildSeabedLifeLayout } from '../../src/world/terrain/SeabedLife'
import { buildMixedSucculentLayout } from '../../src/world/terrain/SucculentGroves'
import { buildTropicFloraLayout } from '../../src/world/terrain/tropicFlora/tropicLayout'
import { buildDesertFloraLayout } from '../../src/world/terrain/biomeFlora/desertLayout'
import { fernSites } from '../../src/world/terrain/ArchipelagoFerns'
import { mireSites } from '../../src/world/terrain/mireFlora/grove'
import { bloomSites } from '../../src/world/terrain/starBloom/StarBlooms'
import { fireSites } from '../../src/world/terrain/fireFlora/layout'
import { planGlacialFlora } from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { plantMarsRocks } from '../../src/world/terrain/marsRockLayout'
import { plantGlacialErratics } from '../../src/world/terrain/MarsRocks'
import { plantAlpineOutcroppings } from '../../src/world/terrain/outcropRecipes'
import { plantShoreBoulders } from '../../src/world/terrain/shoreBoulderLayout'
import { wrapDelta } from '../../shared/wrap'

type Spot = { x: number; z: number }
type Named = Record<string, readonly Spot[]>

/** Everything planted on one world, as plain lists of places. */
function planted(data: TerrainData): Named {
  const s = new HeightSampler(data)
  const height = (x: number, z: number) => s.heightAt(x, z)
  const slope = (x: number, z: number) => Math.hypot((height(x + 2, z) - height(x - 2, z)) / 4, (height(x, z + 2) - height(x, z - 2)) / 4)
  const level = (x: number, z: number) => lavaSurfaceAt(data.lava, x, z, 0)
  const wet = (x: number, z: number) => level(x, z) > height(x, z)
  const sea = data.settings.dry > 0 ? -Infinity : 0
  const grottos = buildGrottoLayout(data, height, slope, level, wet, 1, 0, 0.5)
  const { instances } = buildBenthicLayout(data, sea), reef: Spot[] = []
  for (let i = 0; i < instances.length; i += BENTHIC_STRIDE) reef.push({ x: instances[i], y: instances[i + 1], z: instances[i + 2], scale: instances[i + 3], yaw: instances[i + 4], kind: instances[i + 5] } as Spot)
  const bed = buildSeabedLifeLayout(data, sea, 1, false)
  const succulents = buildMixedSucculentLayout(data, s, level, wet, grottos)
  const tropic = buildTropicFloraLayout(data, sea)
  const erratics = plantGlacialErratics(data, s)
  return {
    'mushroom grottos': grottos.flatMap(g => g.plants),
    'mire giants': mireSites(s, level, grottos),
    'star blooms': bloomSites(s, level, grottos),
    'fire plants': fireSites(s, level, { worldSize: data.size, discs: [], strips: [] }),
    'ice plants': planGlacialFlora(s),
    'cascade ferns': fernSites(s).flat(),
    wrecks: buildSunkenLayout(data, sea),
    reef, 'sea cobbles': bed.cobbles, 'sea grass': bed.grass, fish: bed.fish, kelp: bed.kelp, seaweed: bed.seaweed, lanterns: bed.lanterns, vents: bed.vents,
    paddles: succulents.paddles, rosettes: succulents.rosettes,
    'tropic canopy': tropic.canopy, 'tropic lagoon': tropic.lagoon,
    'desert plants': buildDesertFloraLayout(data, s, level, wet).sites,
    'mars rocks': plantMarsRocks(data, s),
    'glacial boulders': erratics,
    outcrops: plantAlpineOutcroppings(data, s),
    'shore stones': plantShoreBoulders(data, s, erratics),
  }
}

/** Dry spots free to shape, spread over the world. */
function spots(d: TerrainData): Spot[] {
  const out: Spot[] = [], half = d.size / 2, n = d.resolution, held = structureHold(d)
  for (let j = 8; j < n - 8; j += 4) for (let i = 8; i < n - 8; i += 4) {
    const x = -half + i * d.cell, z = -half + j * d.cell, y = d.heights[j * n + i]
    if (y < 4 || d.roadDist[j * n + i] < 40 || holdAt(d, held, x, z) > 0) continue
    if (d.lava.pools.some(p => Math.hypot(wrapDelta(x, p.x, d.size), wrapDelta(z, p.z, d.size)) < p.radius + 60)) continue
    if (out.every(o => Math.hypot(wrapDelta(x, o.x, d.size), wrapDelta(z, o.z, d.size)) > d.size / 4)) out.push({ x, z })
  }
  return out.slice(0, 3)
}

const REACH = 160
/** Where a thing stands and which of its kind it is: what a player would see change. */
const key = (o: Spot) => {
  const p = o as Spot & { y?: number; yaw?: number; scale?: number; kind?: unknown; variant?: unknown }
  return [p.x, p.y, p.z, p.yaw, p.scale].map(v => v?.toFixed(3)).join() + `,${String(p.kind)},${String(p.variant)}`
}

describe.each(PLANETS.map(p => p.id))('a stroke on %s', id => {
  it('moves nothing planted beyond its reach', () => {
    const settings = settingsForRecipe(PLANETS.find(p => p.id === id)!)
    const world = (sculpt?: SculptStamp[]) => { const d = generateTerrain(11, settings, sculpt ? { sculpt } : {}); sealSeam(d); return d }
    const plain = world(), before = planted(plain), at = spots(plain)
    expect(at.length, 'free ground to shape').toBeGreaterThan(0)
    const moved: string[] = []
    for (const spot of at) {
      const after = planted(world([{ t: SCULPT.carve, ...spot, r: 40, a: 12 }, { t: SCULPT.raise, x: spot.x + 60, z: spot.z, r: 24, a: 9 }]))
      const far = (o: Spot) => Math.hypot(wrapDelta(o.x, spot.x, plain.size), wrapDelta(o.z, spot.z, plain.size)) > REACH
      for (const name of Object.keys(before)) {
        const was = new Set(before[name].filter(far).map(key)), now = new Set((after[name] ?? []).filter(far).map(key))
        const gone = [...was].filter(k => !now.has(k)).length, come = [...now].filter(k => !was.has(k)).length
        if (gone || come) moved.push(`${name} at ${spot.x.toFixed(0)},${spot.z.toFixed(0)}: ${gone} of ${was.size} gone, ${come} new`)
      }
    }
    console.info(`${id}: ${Object.entries(before).filter(([, v]) => v.length).map(([k, v]) => `${k} ${v.length}`).join(', ')}`)
    expect(moved).toEqual([])
  }, 60_000)
})
