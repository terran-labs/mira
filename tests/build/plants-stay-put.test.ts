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
import { buildGrottoLayout, standingGrottos } from '../../src/world/terrain/Grottos'
import { buildSunkenLayout } from '../../src/world/terrain/sunkenStructures'
import { BENTHIC_STRIDE, buildBenthicLayout } from '../../src/world/terrain/benthic'
import { buildSeabedLifeLayout } from '../../src/world/terrain/SeabedLife'
import { buildTropicFloraLayout } from '../../src/world/terrain/tropicFlora/tropicLayout'
import { buildDesertFloraLayout } from '../../src/world/terrain/biomeFlora/desertLayout'
import { buildSpaceCrabLayout } from '../../src/world/terrain/SpaceCrabs'
import { fernSites } from '../../src/world/terrain/ArchipelagoFerns'
import { mireSites } from '../../src/world/terrain/mireFlora/grove'
import { bloomSites } from '../../src/world/terrain/starBloom/StarBlooms'
import { fireSites } from '../../src/world/terrain/fireFlora/layout'
import { planGlacialFlora } from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { plantMarsRocks } from '../../src/world/terrain/marsRockLayout'
import { plantGlacialErratics } from '../../src/world/terrain/MarsRocks'
import { plantAlpineOutcroppings } from '../../src/world/terrain/outcropRecipes'
import { plantShoreBoulders } from '../../src/world/terrain/shoreBoulderLayout'
import { composeBands } from '../../src/world/terrain/alpineCliffs/bands'
import { plantTalus } from '../../src/world/terrain/graniteBoulders/talus'
import { wrapDelta } from '../../shared/wrap'

type Spot = { x: number; z: number }
type Named = Record<string, readonly Spot[]>

/** Everything planted on one world, as plain lists of places. */
function planted(data: TerrainData): Named {
  const s = new HeightSampler(data), n = { x: 0, y: 1, z: 0 }
  const level = (x: number, z: number, world: TerrainData) => lavaSurfaceAt(world.lava, x, z, 0)
  const wet = () => false
  const sea = data.settings.dry > 0 ? -Infinity : 0
  const made = data.made ?? data, g = new HeightSampler(made)
  const laid = buildGrottoLayout(made, (x, z) => g.heightAt(x, z), (x, z) => 1 - g.normalAt(x, z, n).y, (x, z) => level(x, z, made), wet, 1, 0, 0.5)
  const grottos = standingGrottos(s, level, laid)
  const { instances } = buildBenthicLayout(data, sea), reef: Spot[] = []
  for (let i = 0; i < instances.length; i += BENTHIC_STRIDE) reef.push({ x: instances[i], y: instances[i + 1], z: instances[i + 2], scale: instances[i + 3], yaw: instances[i + 4], kind: instances[i + 5] } as Spot)
  const bed = buildSeabedLifeLayout(data, sea, 1, false, true)
  const tropic = buildTropicFloraLayout(data, sea)
  const erratics = plantGlacialErratics(data, s), outcrops = plantAlpineOutcroppings(data, s)
  const cliffs = outcrops.length ? composeBands(s, outcrops) : []
  return {
    'mushroom grottos': grottos.flatMap(g => g.plants),
    'mire giants': mireSites(s, level, laid),
    'star blooms': bloomSites(s, level, laid),
    'fire plants': fireSites(s, level, { worldSize: data.size, discs: [], strips: [] }),
    'ice plants': planGlacialFlora(s),
    'cascade ferns': fernSites(s).flat(),
    wrecks: buildSunkenLayout(data, sea),
    reef, 'sea cobbles': bed.cobbles, 'sea grass': bed.grass, fish: bed.fish.map(f => ({ x: f.cx, y: f.cy, z: f.cz, yaw: f.phase, scale: f.scale })), kelp: bed.kelp, seaweed: bed.seaweed, lanterns: bed.lanterns, vents: bed.vents,
    'tropic canopy': tropic.canopy, 'tropic lagoon': tropic.lagoon,
    'desert plants': buildDesertFloraLayout(data, s, level, wet).sites,
    'space crabs': buildSpaceCrabLayout(data, sea, 1).map(c => ({ ...c, x: c.homeX, z: c.homeZ })),
    'mars rocks': plantMarsRocks(data, s),
    'glacial boulders': erratics,
    outcrops, cliffs, talus: cliffs.length ? plantTalus(data, s, cliffs) : [],
    'shore stones': plantShoreBoulders(data, s, erratics),
  }
}

/** Where to dig: free ground inland, on a shore and on the deep sea bed, then one thing of every kind the world has. */
function spots(d: TerrainData, all: Named): Spot[] {
  const half = d.size / 2, n = d.resolution, held = structureHold(d), out: Spot[] = []
  const near = (a: Spot, x: number, z: number, r: number) => Math.hypot(wrapDelta(x, a.x, d.size), wrapDelta(z, a.z, d.size)) < r
  const free = (x: number, z: number) => holdAt(d, held, x, z) === 0 && !d.lava.pools.some(p => near(p, x, z, p.radius + 60))
  for (const [low, high] of [[4, 200], [-1.5, 1.5], [-60, -14]]) {
    search: for (let j = 9; j < n - 8; j += 5) for (let i = 9; i < n - 8; i += 5) {
      const x = -half + i * d.cell, z = -half + j * d.cell, y = d.heights[j * n + i]
      if (y < low || y > high || d.roadDist[j * n + i] < 40 || !free(x, z) || out.some(o => near(o, x, z, 300))) continue
      out.push({ x, z })
      break search
    }
  }
  // The first of each kind: losing it is what deals every later one afresh where one run of numbers places them all.
  for (const list of Object.values(all)) {
    const first = list.find(o => free(o.x, o.z))
    if (first && !out.some(o => near(o, first.x, first.z, 30))) out.push({ x: first.x, z: first.z })
  }
  return out
}

/** How far the highest thing of a kind stands over its own ground, m. Fish swim, and are left out. */
function gaps(data: TerrainData, all: Named, near: (o: Spot) => boolean): Record<string, number> {
  const s = new HeightSampler(data), out: Record<string, number> = {}
  for (const [name, list] of Object.entries(all)) {
    if (name === 'fish') continue
    for (const o of list as readonly (Spot & { y?: number })[]) if (o.y !== undefined && near(o)) out[name] = Math.max(out[name] ?? -Infinity, o.y - s.heightAt(o.x, o.z))
  }
  return out
}

const REACH = 160
/** Where a thing stands and which of its kind it is: what a player would see change. */
const key = (o: Spot) => {
  const p = o as Spot & { y?: number; yaw?: number; scale?: number; kind?: unknown; variant?: unknown }
  return [p.x, p.y, p.z, p.yaw, p.scale].map(v => v?.toFixed(3)).join() + `,${String(p.kind)},${String(p.variant)}`
}

describe.each(PLANETS.map(p => p.id))('a stroke on %s', id => {
  it('moves nothing planted beyond its reach, and leaves nothing hanging over the hole', () => {
    const settings = settingsForRecipe(PLANETS.find(p => p.id === id)!)
    const world = (sculpt?: SculptStamp[]) => { const d = generateTerrain(11, settings, sculpt ? { sculpt, made: true } : {}); sealSeam(d); if (d.made) sealSeam(d.made); return d }
    const plain = world(), before = planted(plain), at = spots(plain, before)
    expect(at.length, 'free ground to shape').toBeGreaterThan(0)
    const moved: string[] = [], hanging: string[] = [], sits = gaps(plain, before, () => true)
    for (const spot of at) {
      const shaped = world([{ t: SCULPT.carve, ...spot, r: 40, a: 12 }, { t: SCULPT.raise, x: spot.x + 60, z: spot.z, r: 24, a: 9 }]), after = planted(shaped)
      const far = (o: Spot) => Math.hypot(wrapDelta(o.x, spot.x, plain.size), wrapDelta(o.z, spot.z, plain.size)) > REACH
      let ground = 0
      for (let i = 0; i < plain.heights.length; i++) {
        if (shaped.heights[i] !== plain.heights[i] && far({ x: (i % plain.resolution) * plain.cell - plain.size / 2, z: Math.floor(i / plain.resolution) * plain.cell - plain.size / 2 })) ground++
      }
      if (ground) moved.push(`the ground itself at ${spot.x.toFixed(0)},${spot.z.toFixed(0)}: ${ground} places`)
      for (const [name, gap] of Object.entries(gaps(shaped, after, o => !far(o)))) {
        if (gap > sits[name] + 0.1) hanging.push(`${name} at ${spot.x.toFixed(0)},${spot.z.toFixed(0)}: ${(gap - sits[name]).toFixed(1)} m`)
      }
      for (const name of Object.keys(before)) {
        const was = new Set(before[name].filter(far).map(key)), now = new Set((after[name] ?? []).filter(far).map(key))
        const gone = [...was].filter(k => !now.has(k)).length, come = [...now].filter(k => !was.has(k)).length
        if (gone || come) moved.push(`${name} at ${spot.x.toFixed(0)},${spot.z.toFixed(0)}: ${gone} of ${was.size} gone, ${come} new`)
      }
    }
    console.info(`${id}: ${Object.entries(before).filter(([, v]) => v.length).map(([k, v]) => `${k} ${v.length}`).join(', ')}`)
    expect(moved).toEqual([])
    expect(hanging).toEqual([])
  }, 120_000)
})
