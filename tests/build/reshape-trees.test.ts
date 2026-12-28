/**
 * The world's own trees under build mode (#542). Bugs these catch:
 *  - pouring a small pond planted a wood across the meadow round it, over the player's plaza and
 *    gates: the forest laid out a lakeside grove (95 m) round the player's pond as round a real lake
 *    (capture of feat/542-build-all at 9737f2fe4, Alpine, after five land stamps);
 *  - a generated tree stood on a player's deck, plaza or ramp;
 *  - a pond poured onto the arrival pad drowned it.
 * Reshaping changes tree placement only within reach of the reshaped ground, and no tree stands
 * inside a built piece's footprint.
 */
import { describe, expect, it } from 'vitest'
import { PLANETS } from '../../src/world/planets'
import { settingsForRecipe } from '../../src/world/planetMap'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { SCULPT, pondRefusal } from '../../src/world/terrain/sculpt'
import { TREE_STRIDE, plannedTrees } from '../../src/world/terrain/forest'
import { SceneryCatalog } from '../../src/world/terrain/sceneryCatalog'
import { SCATTER, treeComesBack, treeInsideKeepOut, type KeepOut } from '../../src/world/terrain/scatter'
import { groundIsHeld } from '../../src/world/terrain/heldGround'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { wrapDelta } from '../../shared/wrap'

const SEED = 4
/** The Alpine world a player gets today: many lakes, each with its lakeside grove, and trees. */
const settings = () => {
  const s = settingsForRecipe(PLANETS.find(p => p.id === 'alpine')!)
  for (const [id, value] of Object.entries(ALPINE_SIERRA_SETTINGS)) {
    const key = id.replace(/^terrain\./, '') as keyof typeof s
    if (id.startsWith('terrain.') && key in s) s[key] = value
  }
  return s
}
const OPTS = { resolution: 257 }
/** The brush the pond is poured with, m. */
const POND = 30
const plain = generateTerrain(SEED, settings(), OPTS)
const far = (d: TerrainData, ax: number, az: number, bx: number, bz: number) => Math.hypot(wrapDelta(ax, bx, d.size), wrapDelta(az, bz, d.size))
const treesOf = (d: TerrainData) => {
  const out = new Map<string, number>()
  for (let i = 0; i < d.trees.length; i += TREE_STRIDE) out.set(`${d.trees[i].toFixed(2)},${d.trees[i + 2].toFixed(2)}`, d.trees[i + 4])
  return out
}
/** Dry ground with trees about it that takes a pond, clear of roads (roadDist stops counting at 64 m), water and whatever stands. */
function site(d: TerrainData): { x: number; z: number } {
  const half = d.size / 2
  for (let i = 0; i < d.trees.length; i += TREE_STRIDE * 3) {
    const x = d.trees[i], z = d.trees[i + 2]
    const gi = Math.round((z + half) / d.cell) * d.resolution + Math.round((x + half) / d.cell)
    if (d.roadDist[gi] < 60 || d.trees[i + 1] < 10 || groundIsHeld(d, x, z)) continue
    if (d.lava.pools.some(p => far(d, x, z, p.x, p.z) < p.radius + 120)) continue
    if (pondRefusal(d, x, z, POND)) continue
    return { x, z }
  }
  throw new Error('no wooded dry site on the test world')
}

describe('the world\'s own trees under build mode', () => {
  it('a poured pond changes trees only within reach of the ground it reshaped', () => {
    expect(plain.trees.length).toBeGreaterThan(0)
    const at = site(plain)
    const ponded = generateTerrain(SEED, settings(), {
      ...OPTS, sculpt: [{ t: SCULPT.pond, x: at.x, z: at.z, r: POND, a: 0 }],
    })
    expect(ponded.lava.pools.length, 'the pond poured').toBe(plain.lava.pools.length + 1)
    const before = treesOf(plain), after = treesOf(ponded)
    // Reach of the reshape: the farthest ground the pond moved, and a tree's crown and footing beyond it.
    let moved = POND
    for (let i = 0; i < plain.heights.length; i++) {
      if (Math.abs(ponded.heights[i] - plain.heights[i]) < 0.05) continue
      const n = plain.resolution, half = plain.size / 2
      moved = Math.max(moved, far(plain, (i % n) * plain.cell - half, Math.floor(i / n) * plain.cell - half, at.x, at.z))
    }
    expect(moved, 'a small pond stays a small change').toBeLessThan(POND * 2.5 + 12)
    const reach = moved + 12
    for (const [key, species] of before) {
      const [x, z] = key.split(',').map(Number)
      if (far(plain, x, z, at.x, at.z) < reach) continue
      expect(after.get(key), `tree at ${key} moved by a pond ${far(plain, x, z, at.x, at.z).toFixed(0)} m away`).toBe(species)
    }
    for (const key of after.keys()) {
      const [x, z] = key.split(',').map(Number)
      if (far(plain, x, z, at.x, at.z) < reach) continue
      expect(before.has(key), `tree at ${key} planted by a pond ${far(plain, x, z, at.x, at.z).toFixed(0)} m away`).toBe(true)
    }
  })

  it('pours no pond over the arrival pad, but one near it', () => {
    const pad = plain.layout.spawns[0]
    expect(pad, 'the test world has an arrival pad').toBeTruthy()
    const on = generateTerrain(SEED, settings(), { ...OPTS, sculpt: [{ t: SCULPT.carve, x: pad.x, z: pad.z, r: 30, a: 10 }, { t: SCULPT.pond, x: pad.x, z: pad.z, r: 20, a: 0 }] })
    expect(on.lava.pools.length, 'no pond on the pad').toBe(plain.lava.pools.length)
    for (const p of on.lava.pools) expect(far(on, p.x, p.z, pad.x, pad.z)).toBeGreaterThan(p.radius)
    expect(pondRefusal(plain, pad.x, pad.z, 20)).toBe('pad')
    expect(pondRefusal(plain, pad.x + 60, pad.z, 20)).not.toBe('pad')
  })

  it('says why before the tap wherever the world would pour nothing', () => {
    // The dock asks pondRefusal while the player aims, so what it says must be what the world does.
    const road = plain.roads[0].points[Math.floor(plain.roads[0].points.length / 2)]
    expect(pondRefusal(plain, road.x, road.z, 20)).not.toBeNull()
    const on = generateTerrain(SEED, settings(), { ...OPTS, sculpt: [{ t: SCULPT.pond, x: road.x, z: road.z, r: 20, a: 0 }] })
    expect(on.lava.pools.length, 'no pond on a road').toBe(plain.lava.pools.length)
    const at = site(plain)
    expect(pondRefusal(plain, at.x, at.z, 24), 'open ground takes a pond').toBeNull()
  })

  it('says whether a tree stands inside a keep-out, as the keep-off would find it', () => {
    const at = site(plain)
    expect(treeInsideKeepOut(plain, { x: at.x, z: at.z, x2: at.x, z2: at.z, r: 10 })).toBe(true)
    const built = generateTerrain(SEED, settings(), { ...OPTS, scatterKeepOut: [{ x: at.x, z: at.z, x2: at.x, z2: at.z, r: 10 }] })
    expect(treeInsideKeepOut(built, { x: at.x, z: at.z, x2: at.x, z2: at.z, r: 10 })).toBe(false)
  })

  it('says whether a tree comes back where a piece is taken away, and not while another still covers it', () => {
    const at = site(plain), low: KeepOut = { x: at.x, z: at.z, x2: at.x, z2: at.z, r: 10 }, upper: KeepOut = { ...low, r: 8 }
    const built = generateTerrain(SEED, settings(), { ...OPTS, scatterKeepOut: [low, upper] })
    expect(treeComesBack(built, low, [])).toBe(true)
    expect(treeComesBack(built, upper, [low]), 'the upper floor alone').toBe(false)
    expect(treeComesBack(plain, low, []), 'nothing was taken').toBe(false)
  })

  it('keeps every generated tree off the built pieces, and leaves the rest', () => {
    const at = site(plain)
    const deck: KeepOut = { x: at.x, z: at.z, x2: at.x, z2: at.z, r: 20 }
    const ramp: KeepOut = { x: at.x + 60, z: at.z, x2: at.x + 120, z2: at.z, r: 4.8 }
    const built = generateTerrain(SEED, settings(), { ...OPTS, scatterKeepOut: [deck, ramp] })
    for (let i = 0; i < built.trees.length; i += TREE_STRIDE) {
      const x = built.trees[i], z = built.trees[i + 2], trunk = built.trees[i + 3] * SceneryCatalog.tree.radius
      expect(far(built, x, z, deck.x, deck.z)).toBeGreaterThan(deck.r + trunk)
      const t = Math.max(0, Math.min(1, wrapDelta(ramp.x, x, built.size) / 60))
      expect(Math.hypot(wrapDelta(ramp.x, x, built.size) - 60 * t, wrapDelta(ramp.z, z, built.size))).toBeGreaterThan(ramp.r + trunk)
    }
    expect(built.trees.length).toBeLessThan(plain.trees.length)
    // Trees well away from both pieces are exactly as the seed made them.
    const before = treesOf(plain), after = treesOf(built)
    for (const [key, species] of before) {
      const [x, z] = key.split(',').map(Number)
      if (far(plain, x, z, at.x + 60, at.z) < 100) continue
      expect(after.get(key)).toBe(species)
    }
    // Rocks, boulders and animals are placed round the planned trees: a deck that takes its trees
    // away, or a clearing brush, must not set a boulder down somewhere new.
    expect(Array.from(plannedTrees(built))).toEqual(Array.from(plannedTrees(plain)))
    const cleared = generateTerrain(SEED, settings(), { ...OPTS, scatter: [{ k: SCATTER.clear, x: at.x, z: at.z, r: 60, d: 1, s: 1 }] })
    expect(cleared.trees.length).toBeLessThan(plain.trees.length)
    expect(Array.from(plannedTrees(cleared))).toEqual(Array.from(plannedTrees(plain)))
  })
})
