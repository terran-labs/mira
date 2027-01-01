/**
 * Plants painted by hand (#542). What must stay true, each a bug a player would hit:
 *  - a world with no scatter stamps is exactly the world its seed makes, trees and all;
 *  - painted trees are this world's own species, stand clear of roads, pads, pools and the sea
 *    like generated ones, never inside another trunk, and come back the same on every generation;
 *  - a clear stamp removes every tree under it and leaves every other tree, and its look, alone;
 *  - painted ground flora and clearing reach the ground cover in stroke order;
 *  - junk in storage never reaches the world, and nobody's painting is in play in company;
 *  - a world offers no brush for a plant it does not grow.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateTerrain, terrainChecksum, type TerrainData } from '../../src/world/terrain/generate'
import { sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { MIN_PLANT_HEIGHT, ROAD_CLEARANCE, TREE_STRIDE } from '../../src/world/terrain/forest'
import { SceneryCatalog } from '../../src/world/terrain/sceneryCatalog'
import { FLORA_TRIES, MAX_SCATTER, SCATTER, VEHICLE_REACH, floraAt, keepOutKey, parseScatter, scatterKey, scatterKindsFor, type ScatterStamp } from '../../src/world/terrain/scatter'
import { scatterStamp } from '../../src/build/scatterBrush'
import { keepOutFor } from '../../src/build/scatterStore'
import { hasGroundFlora } from '../../src/world/terrain/flora'
import { wrapCoord } from '../../shared/wrap'

// A world with trees (the setup clipmap-collider-fast-wave45c uses), at a small grid for speed.
const SEED = 4
const settings = () => ({ ...currentTerrainSettings(), treeCover: 0.5 })
const OPTS = { resolution: 129 }
const plain = generateTerrain(SEED, settings(), OPTS)
// As the game stands it up: closed along the tile's edge, which a world with anything done by hand already is.
sealSeam(plain)

/** A dry, road-free patch of ground the plain world grows trees on: the first tree well clear of roads. */
function treeSite(d: TerrainData): { x: number; z: number } {
  const half = d.size / 2
  for (let i = 0; i < d.trees.length; i += TREE_STRIDE) {
    const x = d.trees[i], z = d.trees[i + 2]
    const gi = Math.round((z + half) / d.cell) * d.resolution + Math.round((x + half) / d.cell)
    if (d.roadDist[gi] > 60 && d.trees[i + 1] > MIN_PLANT_HEIGHT + 5) return { x, z }
  }
  throw new Error('no tree site on the test world')
}
const slotOf = (d: TerrainData, i: number) => d.treeOriginalSlots?.[i] ?? i
const near = (d: TerrainData, ax: number, az: number, bx: number, bz: number) => Math.hypot(wrapCoord(ax - bx, d.size), wrapCoord(az - bz, d.size))

describe('painted plants', () => {
  it('leaves a world with no scatter exactly as its seed makes it', () => {
    const none = generateTerrain(SEED, settings(), { ...OPTS, scatter: [] })
    sealSeam(none)
    expect(terrainChecksum(none)).toBe(terrainChecksum(plain))
    expect(Array.from(none.trees)).toEqual(Array.from(plain.trees))
    expect(none.treeOriginalSlots ? Array.from(none.treeOriginalSlots) : null).toEqual(plain.treeOriginalSlots ? Array.from(plain.treeOriginalSlots) : null)
    expect(none.scatter).toBeUndefined()
    expect(scatterKey([])).toBe('')
  })

  it('plants this world\'s own trees clear of roads, pads, pools and each other, the same every time', () => {
    const site = treeSite(plain)
    const stamps: ScatterStamp[] = [
      { k: SCATTER.clear, x: site.x, z: site.z, r: 70, d: 1, s: 1 },
      { k: SCATTER.trees, x: site.x, z: site.z, r: 70, d: 1, s: 12345 },
    ]
    const painted = generateTerrain(SEED, settings(), { ...OPTS, scatter: stamps })
    const again = generateTerrain(SEED, settings(), { ...OPTS, scatter: stamps })
    expect(Array.from(again.trees)).toEqual(Array.from(painted.trees))
    // The ground is untouched: only plants change.
    expect(terrainChecksum(painted)).toBe(terrainChecksum(plain))
    const grown = new Set<number>()
    for (let i = 4; i < plain.trees.length; i += TREE_STRIDE) grown.add(plain.trees[i])
    const half = painted.size / 2
    const fresh: number[] = []
    for (let i = 0, j = 0; i < painted.trees.length; i += TREE_STRIDE, j++) if (slotOf(painted, j) >= 20000) fresh.push(i)
    expect(fresh.length).toBeGreaterThan(0)
    // As close to a spawn pad as the forest itself ever plants, and no closer.
    let padGap = Infinity
    for (let i = 0; i < plain.trees.length; i += TREE_STRIDE) for (const p of plain.layout.spawns) padGap = Math.min(padGap, near(plain, plain.trees[i], plain.trees[i + 2], p.x, p.z))
    for (const i of fresh) {
      const x = painted.trees[i], y = painted.trees[i + 1], z = painted.trees[i + 2]
      expect([x, y, z, painted.trees[i + 3]].every(Number.isFinite)).toBe(true)
      expect(grown.has(painted.trees[i + 4])).toBe(true)
      expect(near(painted, x, z, site.x, site.z)).toBeLessThanOrEqual(70 + 1e-3)
      expect(y).toBeGreaterThanOrEqual(MIN_PLANT_HEIGHT)
      const gi = Math.round((z + half) / painted.cell) * painted.resolution + Math.round((x + half) / painted.cell)
      expect(painted.roadDist[gi]).toBeGreaterThanOrEqual(ROAD_CLEARANCE)
      for (const p of painted.layout.spawns) expect(near(painted, x, z, p.x, p.z)).toBeGreaterThan(Math.min(padGap, 20) - 1)
      for (const p of painted.lava.pools) expect(near(painted, x, z, p.x, p.z)).toBeGreaterThan(p.radius)
    }
    // No trunk stands in another, painted or generated.
    for (const i of fresh) {
      for (let k = 0; k < painted.trees.length; k += TREE_STRIDE) {
        if (k === i) continue
        const gap = near(painted, painted.trees[i], painted.trees[i + 2], painted.trees[k], painted.trees[k + 2])
        if (gap > 30) continue
        expect(gap).toBeGreaterThan((painted.trees[i + 3] + painted.trees[k + 3]) * SceneryCatalog.tree.radius)
      }
    }
  })

  it('keeps painted trees off the pieces the player built', () => {
    const site = treeSite(plain)
    const piece = { x: site.x, z: site.z, x2: site.x + 30, z2: site.z, r: 12 }
    const painted = generateTerrain(SEED, settings(), {
      ...OPTS, scatterKeepOut: [piece],
      scatter: [{ k: SCATTER.clear, x: site.x, z: site.z, r: 70, d: 1, s: 1 }, { k: SCATTER.trees, x: site.x, z: site.z, r: 70, d: 1, s: 777 }],
    })
    let fresh = 0
    for (let i = 0, j = 0; i < painted.trees.length; i += TREE_STRIDE, j++) {
      if (slotOf(painted, j) < 20000) continue
      fresh++
      const x = painted.trees[i], z = painted.trees[i + 2]
      const t = Math.max(0, Math.min(1, wrapCoord(x - piece.x, painted.size) / 30))
      const gap = Math.hypot(wrapCoord(x - piece.x, painted.size) - 30 * t, wrapCoord(z - piece.z, painted.size))
      expect(gap).toBeGreaterThan(piece.r)
    }
    expect(fresh).toBeGreaterThan(0)
  })

  it('plants no tree on a vehicle under the brush, and driving away afterwards changes nothing', () => {
    const site = treeSite(plain)
    const size = plain.size
    const clear: ScatterStamp = { k: SCATTER.clear, x: site.x, z: site.z, r: 70, d: 1, s: 1 }
    const freshTrees = (stroke: ScatterStamp) => {
      const d = generateTerrain(SEED, settings(), { ...OPTS, scatter: [clear, { ...stroke, d: 1 }] })
      const trees: { x: number; z: number }[] = []
      for (let i = 0, j = 0; i < d.trees.length; i += TREE_STRIDE, j++) {
        if (slotOf(d, j) >= 20000) trees.push({ x: d.trees[i], z: d.trees[i + 2] })
      }
      expect(trees.length).toBeGreaterThan(0)
      return trees
    }
    // A fixed offset from the brush centre can miss every painted tree.
    // Park beside a trunk the same stroke actually plants without protection.
    const [bare] = parseScatter([scatterStamp(SCATTER.trees, site.x, site.z, 70, 777, [], size)])
    const control = freshTrees(bare)
    const parked = { x: control[0].x + VEHICLE_REACH / 2, z: control[0].z }
    const far = { x: site.x + 400, z: site.z }
    // What build mode keeps for the stroke: the vehicle under the brush, not the one far off.
    const [stamp] = parseScatter([scatterStamp(SCATTER.trees, site.x, site.z, 70, 777, [far, parked], size)])
    expect(stamp.v).toEqual([Math.round(parked.x * 10) / 10, Math.round(parked.z * 10) / 10])
    expect(scatterStamp(SCATTER.clear, site.x, site.z, 70, 777, [parked], size).v).toBeUndefined()
    expect(scatterStamp(SCATTER.trees, site.x, site.z, 70, 777, [far], size).v).toBeUndefined()
    const gap = (trees: typeof control) => Math.min(...trees.map(p => near(plain, p.x, p.z, parked.x, parked.z)))
    expect(gap(control)).toBeLessThan(VEHICLE_REACH)
    expect(gap(freshTrees(stamp))).toBeGreaterThan(VEHICLE_REACH)
    // The world is named by its stamps and pieces alone: nothing about it follows a vehicle about.
    const world = globalThis as { mira?: unknown }, before = world.mira
    try {
      const key = () => `${scatterKey([stamp])}${keepOutKey(keepOutFor('nowhere:1:1'))}`
      world.mira = { player: { body: { translation: () => parked } } }
      const here = key()
      world.mira = { player: { body: { translation: () => far } } }
      expect(key()).toBe(here)
    } finally { world.mira = before }
    expect(scatterKey([stamp])).not.toBe(scatterKey([{ ...stamp, v: [1, 2] }]))
  })

  it('clears every tree under the brush and leaves the others, and their looks, as they were', () => {
    const site = treeSite(plain)
    const cleared = generateTerrain(SEED, settings(), { ...OPTS, scatter: [{ k: SCATTER.clear, x: site.x, z: site.z, r: 50, d: 1, s: 3 }] })
    const kept = new Map<string, number>()
    for (let i = 0, j = 0; i < cleared.trees.length; i += TREE_STRIDE, j++) {
      expect(near(cleared, cleared.trees[i], cleared.trees[i + 2], site.x, site.z)).toBeGreaterThanOrEqual(50)
      kept.set(`${cleared.trees[i]},${cleared.trees[i + 2]}`, slotOf(cleared, j))
    }
    for (let i = 0, j = 0; i < plain.trees.length; i += TREE_STRIDE, j++) {
      if (near(plain, plain.trees[i], plain.trees[i + 2], site.x, site.z) < 50) continue
      // Same place, same variant: removing trees never reshuffles the rest.
      expect(kept.get(`${plain.trees[i]},${plain.trees[i + 2]}`)).toBe(slotOf(plain, j))
    }
    expect(cleared.trees.length).toBeLessThan(plain.trees.length)
  })

  it('gives the ground cover the flora and clear stamps in stroke order', () => {
    const size = 2048
    expect(floraAt(undefined, size, 0, 0).extra).toBe(0)
    const flowers: ScatterStamp = { k: SCATTER.flora, x: 0, z: 0, r: 30, d: 1, s: 1 }
    const clear: ScatterStamp = { k: SCATTER.clear, x: 0, z: 0, r: 30, d: 1, s: 2 }
    expect(floraAt([flowers], size, 5, 5)).toEqual({ clear: false, extra: FLORA_TRIES })
    expect(floraAt([flowers], size, 50, 5).extra).toBe(0)
    expect(floraAt([flowers, clear], size, 5, 5).clear).toBe(true)
    expect(floraAt([clear, flowers], size, 5, 5)).toEqual({ clear: false, extra: FLORA_TRIES })
    // The world wraps: a brush at one edge reaches across it.
    expect(floraAt([{ ...flowers, x: size / 2 - 5 }], size, -size / 2 + 5, 0).extra).toBe(FLORA_TRIES)
  })
})

describe('scatter in storage and in company', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

  it('drops malformed stamps and caps the count', () => {
    expect(parseScatter('x')).toEqual([])
    expect(parseScatter([{ k: 7, x: 0, z: 0, r: 20, d: 1, s: 1 }, { k: 0, x: Number.NaN, z: 0, r: 20, d: 1, s: 1 }, null, { k: 1, x: 0, z: 0, r: 20, d: 1 }])).toEqual([])
    const [one] = parseScatter([{ k: 0, x: 1, z: 2, r: 9999, d: 4, s: -9.5 }])
    expect(one.r).toBeLessThanOrEqual(160)
    expect(one.d).toBeLessThanOrEqual(1)
    expect(Number.isInteger(one.s) && one.s >= 0).toBe(true)
    expect(parseScatter(Array.from({ length: MAX_SCATTER + 50 }, () => ({ k: 1, x: 0, z: 0, r: 20, d: 1, s: 1 }))).length).toBe(MAX_SCATTER)
  })

  it('keeps painting through a reload, and none of it is in play with anyone else in the room', async () => {
    const items = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => { items.set(k, v) }, removeItem: (k: string) => { items.delete(k) } })
    vi.resetModules()
    const store = await import('../../src/build/scatterStore')
    store.saveScatter('alpine:7:1', [{ k: SCATTER.trees, x: 10, z: 20, r: 30, d: 0.5, s: 9 }])
    vi.resetModules()
    const reloaded = await import('../../src/build/scatterStore')
    expect(reloaded.scatterInPlay('alpine:7:1', 0).length).toBe(1)
    expect(reloaded.scatterInPlay('alpine:7:1', 1)).toEqual([])
    items.set('mira.scatter.v1:junk', '{"not":"a list"')
    expect(reloaded.scatterFor('junk')).toEqual([])
  })
})

describe('brushes a world offers', () => {
  it('offers no tree brush where nothing grows trees, and nothing at all on bare worlds', () => {
    const none = { trees: new Float32Array(0) }
    expect(scatterKindsFor(none, false)).toEqual([])
    expect(scatterKindsFor(none, true)).toEqual([SCATTER.flora, SCATTER.clear])
    expect(scatterKindsFor(plain, true)).toContain(SCATTER.trees)
    for (const bare of [4, 7, 9]) expect(hasGroundFlora(bare)).toBe(false)
    expect(hasGroundFlora(2)).toBe(true)
  })
})
