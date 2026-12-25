/**
 * An edit changes the ground it touches and nothing else (#542).
 *
 * The bug this catches: shaping ran before the planet chose where its lakes, roads, landmarks and
 * bases go. One hollow dug on a hillside could move a lake, a landmark or a whole space base on the
 * far side of the world, and the woods round them with it.
 *
 * What stands on the ground at a fixed height must keep it too, or a carve would leave a base, a
 * landmark or a river in the air.
 */
import { describe, expect, it } from 'vitest'
import { PLANETS } from '../../src/world/planets'
import { settingsForRecipe } from '../../src/world/planetMap'
import { forgetPlanet, generateTerrain, terrainChecksum, type TerrainData } from '../../src/world/terrain/generate'
import { SCULPT, type SculptStamp } from '../../src/world/terrain/sculpt'
import { HELD, holdAt, riverHold, structureHold } from '../../src/world/terrain/heldGround'
import { TREE_STRIDE } from '../../src/world/terrain/forest'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { wrapDelta } from '../../shared/wrap'

const settingsOf = (id: string) => {
  const s = settingsForRecipe(PLANETS.find(p => p.id === id)!)
  if (id === 'alpine') {
    for (const [name, value] of Object.entries(ALPINE_SIERRA_SETTINGS)) {
      const key = name.replace(/^terrain\./, '') as keyof typeof s
      if (name.startsWith('terrain.') && key in s) s[key] = value
    }
  }
  return s
}
const OPTS = { resolution: 257 }
const apart = (d: TerrainData, ax: number, az: number, bx: number, bz: number) => Math.hypot(wrapDelta(ax, bx, d.size), wrapDelta(az, bz, d.size))
/** Where the planet put its places: the numbers a player would see move. */
const places = (d: TerrainData) => ({
  lakes: d.lava.pools.filter(p => !p.player).map(p => [p.x, p.z, p.radius, p.surface]),
  rivers: d.lava.rivers.map(r => [r.points[0].x, r.points[0].y, r.points[0].z, r.points.length, r.width]),
  roads: d.roads.map(r => r.points.map(p => [p.x, p.z])),
  monument: d.monument && [d.monument.x, d.monument.y, d.monument.z],
  landmarks: (d.architectures ?? []).map(a => [a.x, a.y, a.z, a.kind]),
  bases: (d.spaceBases ?? []).map(b => [b.x, b.y, b.z, b.yaw]),
  caves: (d.caves ?? []).map(c => [c.x, c.y, c.z]),
  caverns: (d.caverns ?? []).map(c => [c.x, c.y, c.z]),
  spawns: d.layout.spawns.map(s => [s.x, s.z]),
})

/** Free ground on land, at most one spot a quarter of the tile, so the edits are spread over the world. */
function spots(d: TerrainData): { x: number; z: number }[] {
  const out: { x: number; z: number }[] = []
  const half = d.size / 2, n = d.resolution, held = structureHold(d)
  for (let j = 8; j < n - 8; j += 4) for (let i = 8; i < n - 8; i += 4) {
    const x = -half + i * d.cell, z = -half + j * d.cell
    if (d.heights[j * n + i] < 14 || d.roadDist[j * n + i] < 60 || holdAt(d, held, x, z) > 0) continue
    if (d.lava.pools.some(p => apart(d, x, z, p.x, p.z) < p.radius + 60)) continue
    if (out.every(o => apart(d, x, z, o.x, o.z) > d.size / 4)) out.push({ x, z })
  }
  return out.slice(0, 3)
}

describe.each([['alpine', 42, 2], ['volcanic', 7, 1], ['archipelago', 5, 2]] as const)('an edit on %s, seed %i', (id, seed, spaceBases) => {
  const settings = { ...settingsOf(id), spaceBases }
  const plain = generateTerrain(seed, settings, OPTS)

  it('moves no lake, road, landmark or base, and no ground or tree beyond its reach', () => {
    const at = spots(plain)
    expect(at.length, 'free ground to shape').toBeGreaterThan(0)
    // One world with an edit at each spot: a hollow, a pond in it and a hill beside it.
    const sculpt: SculptStamp[] = at.flatMap(({ x, z }) => [{ t: SCULPT.carve, x, z, r: 40, a: 12 }, { t: SCULPT.pond, x, z, r: 30, a: 0 }, { t: SCULPT.raise, x: x + 60, z, r: 24, a: 9 }])
    const shaped = generateTerrain(seed, settings, { ...OPTS, sculpt })
    expect(places(shaped)).toEqual(places(plain))
    const reach = 60 + 24 + plain.cell * 2, n = plain.resolution, half = plain.size / 2
    const beyond = (x: number, z: number, more = 0) => at.every(s => apart(plain, s.x, s.z, x, z) > reach + more)
    let changed = 0, strayed = 0
    for (let k = 0; k < plain.heights.length; k++) {
      if (shaped.heights[k] === plain.heights[k]) continue
      changed++
      if (beyond((k % n) * plain.cell - half, Math.floor(k / n) * plain.cell - half)) strayed++
    }
    expect(changed, 'the edits shaped the ground').toBeGreaterThan(0)
    expect(strayed, 'samples of ground changed beyond reach of every edit').toBe(0)
    const farTrees = (d: TerrainData) => {
      const set = new Set<string>()
      for (let i = 0; i < d.trees.length; i += TREE_STRIDE) if (beyond(d.trees[i], d.trees[i + 2], 12)) set.add(`${d.trees[i].toFixed(2)},${d.trees[i + 1].toFixed(2)},${d.trees[i + 2].toFixed(2)},${d.trees[i + 4]}`)
      return set
    }
    const before = farTrees(plain), after = farTrees(shaped)
    expect([...after].filter(k => !before.has(k)), 'trees planted far from every edit').toEqual([])
    expect([...before].filter(k => !after.has(k)), 'trees lost far from every edit').toEqual([])
  }, 30_000)

  it('leaves the ground under what stands, and the planet\'s rivers, where they were', () => {
    const structures = structureHold(plain), rivers = riverHold(plain)
    const stands = [plain.monument, ...(plain.spaceBases ?? []), ...(plain.architectures ?? []), plain.layout.spawns[0]].filter(Boolean) as { x: number; z: number }[]
    const river = plain.lava.rivers[0]
    if (river) stands.push(river.points[river.points.length >> 1])
    expect(stands.length).toBeGreaterThan(0)
    const shaped = generateTerrain(seed, settings, { ...OPTS, sculpt: stands.slice(0, 8).map(s => ({ t: SCULPT.carve, x: s.x, z: s.z, r: 70, a: 25 })) })
    expect(places(shaped)).toEqual(places(plain))
    let kept = 0
    for (let k = 0; k < plain.heights.length; k++) {
      if (Math.max(structures?.[k] ?? 0, rivers?.[k] ?? 0) < 1) continue
      kept++
      if (Math.abs(shaped.heights[k] - plain.heights[k]) > 1e-4) throw new Error(`ground under what stands moved by ${(shaped.heights[k] - plain.heights[k]).toFixed(2)} m`)
    }
    expect(kept).toBeGreaterThan(0)
  }, 60_000)

  it('takes a river round what stands, and lays a road without moving any of it', () => {
    const structures = structureHold(plain)
    const stand = plain.monument ?? (plain.spaceBases ?? [])[0] ?? plain.layout.spawns[0]
    const laid = generateTerrain(seed, settings, { ...OPTS, paths: { v: 1, r: [[stand.x - 160, stand.z, stand.x + 160, stand.z]], s: [[stand.x, stand.z]] } })
    const before = places(plain), after = places(laid)
    expect({ ...after, rivers: after.rivers.slice(0, before.rivers.length), roads: after.roads.slice(0, before.roads.length) }).toEqual(before)
    for (const river of laid.lava.rivers.slice(plain.lava.rivers.length)) {
      for (const p of river.points) expect(holdAt(plain, structures, p.x, p.z), 'a river through what stands').toBeLessThanOrEqual(HELD)
    }
    expect(laid.heights.every(Number.isFinite)).toBe(true)
  }, 60_000)

  it('makes the same world from the planet it kept as from nothing, whatever was edited before', () => {
    const [spot] = spots(plain)
    const edit = { ...OPTS, sculpt: [{ t: SCULPT.carve, x: spot.x, z: spot.z, r: 40, a: 12 }, { t: SCULPT.pond, x: spot.x, z: spot.z, r: 30, a: 0 }] as SculptStamp[] }
    // The tests above left this world's planet kept, after other edits of it.
    const kept = generateTerrain(seed, settings, edit)
    expect(kept.timings.planetKept, 'started from the kept planet').toBeDefined()
    forgetPlanet()
    const whole = generateTerrain(seed, settings, edit)
    expect(whole.timings.planetKept).toBeUndefined()
    expect(terrainChecksum(kept)).toBe(terrainChecksum(whole))
    expect(Array.from(kept.trees)).toEqual(Array.from(whole.trees))
    expect(places(kept)).toEqual(places(whole))
    expect(Array.from(kept.roadDist)).toEqual(Array.from(whole.roadDist))
    // And an unshaped world is never made from it.
    expect(generateTerrain(seed, settings, OPTS).timings.planetKept).toBeUndefined()
  }, 60_000)
})
