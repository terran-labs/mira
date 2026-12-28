/**
 * A brush stroke moves no plant, grotto, wreck or rock that it does not touch (#542).
 *
 * The bug this catches: several plantings draw every place from one run of random numbers, or pick
 * the best few places in the whole world. One hollow dug on a hillside then moved every giant plant
 * on the planet, the ones beside the player included, and their solid stems with them.
 */
import { describe, expect, it } from 'vitest'
import { PLANETS, applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { KIND_VOLCANIC, currentTerrainSettings } from '../../src/world/terrain/settings'
import { LOOK_BADLANDS } from '../../src/world/terrain/regionalGeology'
import { generateTerrain, type GenerateOptions, type TerrainData } from '../../src/world/terrain/generate'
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
import { fireBaseGround, fireSites } from '../../src/world/terrain/fireFlora/layout'
import { obsidianSites } from '../../src/world/terrain/obsidianFlora/grove'
import { hasGlassCountry } from '../../src/world/terrain/obsidianFlora/country'
import { badlandsPlantSites } from '../../src/world/terrain/badlandsFlora/sites'
import { planGlacialFlora } from '../../src/world/terrain/glacialFlora/glacialPlacement'
import { plantMarsRocks } from '../../src/world/terrain/marsRockLayout'
import { plantGlacialErratics } from '../../src/world/terrain/MarsRocks'
import { plantAlpineOutcroppings } from '../../src/world/terrain/outcropRecipes'
import { plantShoreBoulders } from '../../src/world/terrain/shoreBoulderLayout'
import { planBands } from '../../src/world/terrain/alpineCliffs/bands'
import { plantKnobAprons } from '../../src/world/terrain/alpineCliffs/meadow'
import { plantTalus } from '../../src/world/terrain/graniteBoulders/talus'
import { someOf } from '../../src/world/terrain/madeGround'
import { buildLakeFloorLayout } from '../../src/world/terrain/LakeFloorScenery'
import { plantBankStones } from '../../src/world/terrain/LavaBankRocks'
import { waterRiverLines } from '../../src/world/water/falls'
import { faunaFrameOf, hasWorldFaunaRecipe } from '../../src/world/creatures/worldFauna'
import { SIERRA_DEER_FAMILY, homeIn } from '../../src/world/creatures/worldFauna/species'
import { SIERRA_SMALL_GROUPS } from '../../src/world/creatures/worldFauna/speciesSmall'
import { wrapCoord, wrapDelta } from '../../shared/wrap'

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
  const { standing: cliffs, planned } = outcrops.length ? planBands(s, outcrops) : { standing: [], planned: [] }
  const lake = buildLakeFloorLayout(data, s), herds = faunaFrameOf(data, s), hot = fireBaseGround(s)
  // The banks as volcanics.ts lists them: every river, then the pools.
  const cell = (v: number) => Math.min(data.resolution - 1, Math.max(0, Math.round((wrapCoord(v, data.size) + data.size / 2) / data.cell)))
  const road = (x: number, z: number) => data.roadDist[cell(z) * data.resolution + cell(x)]
  const lines = data.settings.kind === KIND_VOLCANIC ? waterRiverLines(data, s, sea) ?? data.lava.rivers.map(r => r.points) : []
  const stones = plantBankStones({
    strips: lines.map((points, i) => ({ points, half: (data.lava.rivers[i].width + 1.5) / 2 })),
    discs: lines.length ? data.lava.pools : [], worldSize: data.size,
  }, { size: data.size, heightAt: (x, z) => s.heightAt(x, z), roadDistanceAt: road }, data.seed)
  return {
    'mushroom grottos': grottos.flatMap(g => g.plants),
    'mire giants': mireSites(s, level, laid),
    'star blooms': bloomSites(s, level, laid),
    'fire plants': fireSites(s, hot.liquid, hot.banks),
    'glass plants': hasGlassCountry(data) ? obsidianSites(s, laid, hot) : [],
    'badlands plants': Math.round(data.settings.look) === LOOK_BADLANDS ? badlandsPlantSites(data, s) : [],
    'ice plants': planGlacialFlora(s),
    'cascade ferns': fernSites(s).flat(),
    wrecks: buildSunkenLayout(data, sea),
    reef, 'sea cobbles': bed.cobbles, 'sea grass': bed.grass, fish: bed.fish.map(f => ({ x: f.cx, y: f.cy, z: f.cz, yaw: f.phase, scale: f.scale })), kelp: bed.kelp, seaweed: bed.seaweed, lanterns: bed.lanterns, vents: bed.vents,
    'tropic canopy': tropic.canopy, 'tropic lagoon': tropic.lagoon,
    'desert plants': buildDesertFloraLayout(data, s, level, wet).sites,
    'space crabs': buildSpaceCrabLayout(data, sea, 1).map(c => ({ ...c, x: c.homeX, z: c.homeZ })),
    'mars rocks': plantMarsRocks(data, s),
    'glacial boulders': erratics,
    outcrops, cliffs, talus: cliffs.length ? plantTalus(data, s, planned) : [],
    'knob scree': plantKnobAprons(data, s, someOf(cliffs, c => !!c.variant)),
    'shore stones': plantShoreBoulders(data, s, erratics),
    'lake logs': lake.logs.map(l => ({ x: l.start.x, y: l.start.y, z: l.start.z, yaw: l.roll, scale: l.length, kind: l.kind })),
    'beaver lodges': lake.lodges.map(l => ({ ...l.anchor.lodgeCenter, yaw: l.outX })), 'lake bubbles': lake.bubbles,
    'lava stones': stones.map(b => ({ x: b.x, y: b.y, z: b.z, yaw: b.yaw, scale: b.sx, kind: b.rank })),
    'herd homes': hasWorldFaunaRecipe(data) ? [SIERRA_DEER_FAMILY, ...SIERRA_SMALL_GROUPS].map(g => homeIn(herds, g).home) : [],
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

/**
 * How far the highest thing of a kind stands over its own ground, m. Fish swim, and are left out. A cliff or a
 * knob is rock well below its seat, so it hangs once the foot of that buried skirt shows anywhere round it.
 */
function gaps(data: TerrainData, all: Named, near: (o: Spot) => boolean): Record<string, number> {
  const s = new HeightSampler(data), out: Record<string, number> = {}
  const lowest = (o: Spot, radius: number) => {
    let low = s.heightAt(o.x, o.z)
    for (let r = 1; r <= 4; r++) for (let i = 0; i < 16; i++) low = Math.min(low, s.heightAt(o.x + radius * r / 4 * Math.cos(i * Math.PI / 8), o.z + radius * r / 4 * Math.sin(i * Math.PI / 8)))
    return low
  }
  for (const [name, list] of Object.entries(all)) {
    if (name === 'fish') continue
    for (const o of list as readonly (Spot & { y?: number; radius?: number; skirtBottomY?: number })[]) if (o.y !== undefined && near(o)) {
      const gap = o.skirtBottomY === undefined ? o.y - s.heightAt(o.x, o.z) : Math.max(0, o.skirtBottomY - lowest(o, o.radius!))
      out[name] = Math.max(out[name] ?? -Infinity, gap)
    }
  }
  return out
}

/** How far any rock with a skirt rose beyond what the ground under its middle did, m: one lifted off it hides behind its own skirt. */
function lifted(plain: TerrainData, shaped: TerrainData, before: readonly Spot[], after: readonly Spot[]): number {
  type Rock = Spot & { y: number; skirtBottomY?: number }
  const was = new HeightSampler(plain), is = new HeightSampler(shaped), stood = new Map((before as readonly Rock[]).map(o => [`${o.x},${o.z}`, o.y]))
  return (after as readonly Rock[]).reduce((most, o) => o.skirtBottomY === undefined ? most
    : Math.max(most, o.y - (stood.get(`${o.x},${o.z}`) ?? o.y) - Math.max(0, is.heightAt(o.x, o.z) - was.heightAt(o.x, o.z))), 0)
}

const REACH = 160
/** Where a thing stands and which of its kind it is: what a player would see change. */
const key = (o: Spot) => {
  const p = o as Spot & { y?: number; yaw?: number; scale?: number; kind?: unknown; variant?: unknown }
  return [p.x, p.y, p.z, p.yaw, p.scale].map(v => v?.toFixed(3)).join() + `,${String(p.kind)},${String(p.variant)}`
}

/** How a kind differs between two worlds, counting only what `counts`: '' where it does not. */
function differs(before: readonly Spot[], after: readonly Spot[] = [], counts: (o: Spot) => boolean): string {
  const was = new Set(before.filter(counts).map(key)), now = new Set(after.filter(counts).map(key))
  const gone = [...was].filter(k => !now.has(k)).length, come = [...now].filter(k => !was.has(k)).length
  return gone || come ? `${gone} of ${was.size} gone, ${come} new` : ''
}

/** What somebody did at a place, and how far round it anything may change, m. */
interface Work extends Spot { reach: number; how: GenerateOptions }
const stroke = (s: SculptStamp): Work => ({ x: s.x, z: s.z, reach: s.r, how: { sculpt: [s] } })

/**
 * Small work at the waterside, where one place depended on the last: the first shore logs buried, a road
 * laid across each lava river, a lava river of the player's own far from the others, and a hollow dug on
 * the walk from the pad to the lake.
 */
function waterside(d: TerrainData, all: Named): Work[] {
  const out = all['lake logs'].filter(l => (l as Spot & { kind?: string }).kind === 'halfSubmerged').slice(0, 3).map(l => stroke({ t: SCULPT.raise, x: l.x, z: l.z, r: 8, a: 5 }))
  if (all['lava stones'].length) for (const river of d.lava.rivers.slice(0, 3)) {
    const i = Math.floor(river.points.length / 2), a = river.points[i], b = river.points[i + 1]
    if (!b) continue
    const by = 12 / Math.hypot(b.x - a.x, b.z - a.z), across = [-3, -2, -1, 0, 1, 2, 3].flatMap(k => [a.x - (b.z - a.z) * by * k, a.z + (b.x - a.x) * by * k])
    out.push({ x: a.x, z: a.z, reach: 80, how: { paths: { v: 1, r: [across], s: [] } } })
  }
  if (all['lava stones'].length) {
    const hot = [...d.lava.pools, ...d.lava.rivers.flatMap(r => r.points)], held = structureHold(d), n = d.resolution
    const spring = Array.from(d.heights.keys()).filter(i => i % 7 === 0 && d.heights[i] > 12 && d.roadDist[i] > 40)
      .map(i => ({ x: (i % n) * d.cell - d.size / 2, z: Math.floor(i / n) * d.cell - d.size / 2 }))
      .find(at => holdAt(d, held, at.x, at.z) === 0 && !hot.some(p => Math.hypot(wrapDelta(p.x, at.x, d.size), wrapDelta(p.z, at.z, d.size)) < 250))
    if (spring) out.push({ ...spring, reach: 60, how: { paths: { v: 1, r: [], s: [[spring.x, spring.z]] } } })
  }
  const lake = d.inlandLakes?.find(l => l.primary), pad = d.layout.spawns[0]
  if (lake) {
    const dx = wrapDelta(pad.x, lake.x, d.size), dz = wrapDelta(pad.z, lake.z, d.size), way = 1 - (lake.radius + 20) / Math.hypot(dx, dz)
    out.push(stroke({ t: SCULPT.carve, x: pad.x + dx * way, z: pad.z + dz * way, r: 14, a: 14 }))
  }
  return out
}

/** What the waterside case is there to watch: a world without them would pass by having nothing to turn over. */
const WATCHED: Record<string, readonly string[]> = { alpine: ['lake logs', 'beaver lodges', 'cliffs', 'knob scree', 'herd homes'], volcanic: ['lava stones'] }

describe.each(PLANETS.map(p => p.id))('a stroke on %s', id => {
  // The world somebody starting one today gets: Alpine's lakes, cliffs and herds are in no older one.
  const world = (how?: GenerateOptions) => {
    applyPlanet(id, 11, { nameSeed: 1, resetWorld: true, fresh: true })
    snapSeaLevel()
    const d = generateTerrain(11, currentTerrainSettings(), how ? { ...how, made: true } : {})
    sealSeam(d)
    if (d.made) sealSeam(d.made)
    return d
  }

  it('turns over nothing further along a bank or a shore', () => {
    const plain = world(), before = planted(plain), moved: string[] = [], works = waterside(plain, before)
    for (const name of WATCHED[id] ?? []) expect(before[name].length, `${name} to watch`).toBeGreaterThan(0)
    if (WATCHED[id]) expect(works.length, 'work at the waterside').toBeGreaterThanOrEqual(4)
    let poured = 0
    for (const work of works) {
      const now = world(work.how), after = planted(now)
      // A river changes its banks all the way down to its pool.
      const own = now.lava.rivers.slice(plain.lava.rivers.length), at = [work, ...own.flatMap(r => [...r.points, r.pool])]
      poured += own.length
      for (const name of ['lake logs', 'beaver lodges', 'lake bubbles', 'lava stones', 'herd homes']) {
        // The longest log there is may reach out of it. Nothing dug moves the herds' homes.
        const why = differs(before[name], after[name], o => name === 'herd homes' || !at.some(p => Math.hypot(wrapDelta(o.x, p.x, plain.size), wrapDelta(o.z, p.z, plain.size)) <= work.reach + 14))
        if (why) moved.push(`${name} at ${work.x.toFixed(0)},${work.z.toFixed(0)}: ${why}`)
      }
    }
    expect(moved).toEqual([])
    if (id === 'volcanic') expect(poured, 'a lava river of the player\'s own').toBe(1)
  }, 60_000)

  it('moves nothing planted beyond its reach, and leaves nothing hanging over the hole', () => {
    const plain = world(), before = planted(plain), at = spots(plain, before)
    expect(at.length, 'free ground to shape').toBeGreaterThan(0)
    const moved: string[] = [], hanging: string[] = [], sits = gaps(plain, before, () => true)
    for (const spot of at) {
      const shaped = world({ sculpt: [{ t: SCULPT.carve, ...spot, r: 40, a: 12 }, { t: SCULPT.raise, x: spot.x + 60, z: spot.z, r: 24, a: 9 }] }), after = planted(shaped)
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
        const why = differs(before[name], after[name], far)
        if (why) moved.push(`${name} at ${spot.x.toFixed(0)},${spot.z.toFixed(0)}: ${why}`)
        const up = lifted(plain, shaped, before[name], after[name])
        if (up > 0.01) hanging.push(`${name} at ${spot.x.toFixed(0)},${spot.z.toFixed(0)}: lifted ${up.toFixed(1)} m`)
      }
    }
    console.info(`${id}: ${Object.entries(before).filter(([, v]) => v.length).map(([k, v]) => `${k} ${v.length}`).join(', ')}`)
    expect(moved).toEqual([])
    expect(hanging).toEqual([])
  }, 60_000)
})
