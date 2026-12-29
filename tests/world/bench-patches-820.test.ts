/**
 * Bench patches (#820): the level treads goats live on and the ramps between them, read from the ground.
 * What must stay true, each a fault a player would see:
 *  - A tread above the meadow is listed and the meadow is not (goats grazing a meadow: the owner's
 *    complaint on 24 December 2026).
 *  - Two treads joined by a ramp are linked, `drive` only when a Buggy can climb every metre of it and
 *    `bound` only within a goat's bound (a herd that walks into a wall, a Buggy sent up a ramp it cannot climb).
 *  - Nothing is listed on blocked ground (goats on a road or a lake).
 *  - On a real Alpine world every standing spot is level ground above the meadow, off water and roads.
 */
import { describe, expect, it } from 'vitest'
import { BENCH_PATCHES, findBenchPatches } from '../../src/world/terrain/alpineGeo/benchPatches'
import { ROAD_ENVELOPE, stepGrade, type ShelfGrid } from '../../src/world/terrain/alpineGeo/shelves'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'

const RES = 129, CELL = 4, SIZE = (RES - 1) * CELL

/**
 * A ridge that varies along x only: meadow at 0, a 0.2 ramp to a tread at 24 m, a ramp of `grade` up 20 m
 * to a second tread, then a cliff back to the meadow (the world wraps).
 */
function staircase(grade: number): ShelfGrid {
  const y = (i: number) => {
    if (i < 30) return 0
    if (i < 60) return (i - 30) * CELL * 0.2
    if (i < 76) return 24
    if (i < 120) return Math.min(44, 24 + (i - 75) * CELL * grade)
    return 0
  }
  const profile = Array.from({ length: RES - 1 }, (_, i) => y(i))
  const heights = new Float32Array(RES * RES)
  for (let j = 0; j < RES; j++) for (let i = 0; i < RES; i++) heights[j * RES + i] = profile[i % (RES - 1)]
  return { resolution: RES, cell: CELL, size: SIZE, heights }
}

/** World x of grid column i. */
const xOf = (i: number) => -SIZE / 2 + i * CELL
const pad = { x: xOf(10), z: 0 }

describe('bench patches (#820)', () => {
  it('lists two treads above the meadow, not the meadow, and links them by a drivable ramp', () => {
    const { patches, links } = findBenchPatches(staircase(0.2), { pad })
    expect(patches.map(p => Math.round(p.y)).sort((a, b) => a - b)).toEqual([24, 44])
    expect(patches.every(p => p.drivable)).toBe(true)
    expect(patches.every(p => p.minWidth >= BENCH_PATCHES.minWidth)).toBe(true)
    // Both treads stand within an alp's rise of the meadow: grass, not rock, so no goat settles there.
    expect(patches.every(p => p.alp)).toBe(true)
    expect(links).toHaveLength(1)
    expect(links[0]).toMatchObject({ walk: true, bound: true, drive: true })
    expect(patches[links[0].a].y).toBeLessThan(patches[links[0].b].y)
  })

  it('marks a goat ramp too steep for a Buggy, and the tread above it not drivable', () => {
    const { patches, links } = findBenchPatches(staircase(0.6), { pad })
    const high = patches.find(p => Math.round(p.y) === 44)!
    expect(high.drivable).toBe(false)
    expect(patches.find(p => Math.round(p.y) === 24)!.drivable).toBe(true)
    expect(links).toHaveLength(1)
    expect(links[0]).toMatchObject({ bound: true, drive: false })
  })

  it('does not link treads across rock steeper than a goat walks', () => {
    const { patches, links } = findBenchPatches(staircase(1.5), { pad })
    expect(patches).toHaveLength(2)
    expect(links).toHaveLength(0)
  })

  it('marks a tread high above the valley as rock, not alp', () => {
    const grid = staircase(0.2)
    // Lift the upper tread and its ramp's top 60 m: it now stands far above the meadow around it.
    for (let j = 0; j < RES; j++) for (let i = 100; i < 120; i++) grid.heights[j * RES + i] += 60
    const { patches } = findBenchPatches(grid, { pad })
    const high = patches.find(p => p.y > 80)!
    expect(high.alp).toBe(false)
  })

  it('reaches treads from a pad that sits on a road', () => {
    const grid = staircase(0.2)
    // A road under the pad: blocked for patches, still driven.
    const blocked = new Uint8Array(RES * RES)
    for (let j = 0; j < RES; j++) for (let i = 6; i < 15; i++) blocked[j * RES + i] = 1
    const { patches } = findBenchPatches(grid, { pad, blocked })
    expect(patches.find(p => Math.round(p.y) === 24)!.drivable).toBe(true)
  })

  it('lists nothing on blocked ground', () => {
    const grid = staircase(0.2)
    const blocked = new Uint8Array(RES * RES)
    for (let j = 0; j < RES; j++) for (let i = 100; i < 120; i++) blocked[j * RES + i] = 1
    const { patches } = findBenchPatches(grid, { pad, blocked })
    expect(patches.map(p => Math.round(p.y))).toEqual([24])
  })

  it('links no treads across a road', () => {
    const grid = staircase(0.2)
    // A road down the ramp between the treads: a herd may not wander over it.
    const blocked = new Uint8Array(RES * RES)
    for (let j = 0; j < RES; j++) for (let i = 86; i < 88; i++) blocked[j * RES + i] = 1
    const { patches, links } = findBenchPatches(grid, { pad, blocked })
    expect(patches).toHaveLength(2)
    expect(links).toHaveLength(0)
  })

  it('does not drive over the ridge between a cell\'s two triangles', () => {
    // Both ends of the step lie at 0, and the split between the two triangles stands 4 m above them.
    const at = (i: number, j: number) => (i === 0 && j === 1) || (i === 1 && j === 0) ? 4 : 0
    expect(stepGrade(at, 0, 0, 1, 1, 4)).toBeGreaterThan(BENCH_PATCHES.climb)
    // The other diagonal runs along the split itself.
    const other = (i: number, j: number) => (i === 0 && j === 0) || (i === 1 && j === 1) ? 4 : 0
    expect(stepGrade(other, 1, 0, -1, 1, 4)).toBe(0)
  })

  it('does not join two treads over the ridge between a cell\'s two triangles', () => {
    // Two treads of 11 vertices a side at 24 m, corner to corner across a line of level vertices whose
    // neighbours either side rise to 1.6 m above it: every diagonal step ends level, over a ridge.
    const heights = new Float32Array(RES * RES), put = (i: number, j: number, y: number) => { heights[j * RES + i] = y }
    for (const from of [20, 36]) for (let j = 0; j < 11; j++) for (let i = 0; i < 11; i++) put(from + i, from + j, 24)
    for (const [q, b] of [0.3, 1, 1.6, 1.6, 1, 0.3].entries()) {
      const k = 30 + q
      put(k, k, 24); put(k + 1, k, 24 + b); put(k, k + 1, 24 + b)
    }
    const { patches } = findBenchPatches({ resolution: RES, cell: CELL, size: SIZE, heights }, { pad })
    expect(patches.length).toBeGreaterThanOrEqual(2)
    for (const p of patches) expect(p.area).toBeLessThanOrEqual(11 * 11 * CELL * CELL)
  })

  it('finds the same standing spots when a tread lies across the world\'s edge', () => {
    // The staircase turned round the world so its upper tread straddles the seam.
    const grid = staircase(0.2), m = RES - 1, shift = m - 110
    const heights = new Float32Array(RES * RES)
    for (let j = 0; j < RES; j++) for (let i = 0; i < RES; i++) heights[j * RES + i] = grid.heights[j * RES + (((i - shift) % m) + m) % m]
    const widest = (list: ReturnType<typeof findBenchPatches>) => list.patches.map(p => [Math.round(p.y), Math.round(p.minWidth)]).sort()
    const plain = findBenchPatches(grid, { pad }), turned = findBenchPatches({ ...grid, heights }, { pad: { x: xOf((10 + shift) % m), z: 0 } })
    expect(widest(turned)).toEqual(widest(plain))
    // Each spot keeps within a herd's reach of the ramp's foot, measured the short way round.
    for (const l of turned.links) for (const [id, x] of [[l.a, l.ax], [l.b, l.bx]]) {
      const off = Math.abs(turned.patches[id].x - x)
      expect(Math.min(off, SIZE - off)).toBeLessThanOrEqual(BENCH_PATCHES.herdReach)
    }
  })

  it('puts every standing spot on a real Alpine world on level open ground above the meadow', () => {
    const seed = 894493
    applyPlanet('alpine', seed, { nameSeed: 0, fresh: true })
    const d = generateTerrain(seed, currentTerrainSettings())
    const patches = d.benchPatches ?? []
    expect(patches.length).toBeGreaterThan(0)
    const n = d.resolution, half = d.size / 2, c = d.cell
    const spawn = d.layout.spawns[0]
    const at = (x: number, z: number) => d.heights[Math.round((z + half) / c) * n + Math.round((x + half) / c)]
    const meadow = at(spawn.x, spawn.z) + BENCH_PATCHES.meadowRise
    for (const p of patches) {
      const i = Math.round((p.x + half) / c), j = Math.round((p.z + half) / c), k = j * n + i
      expect(p.y, `patch at (${p.x}, ${p.z})`).toBeGreaterThan(meadow)
      expect(Number.isFinite(p.y)).toBe(true)
      const g = Math.hypot(d.heights[k + 1] - d.heights[k - 1], d.heights[k + n] - d.heights[k - n]) / (2 * c)
      expect(g).toBeLessThanOrEqual(BENCH_PATCHES.tread + 1e-6)
      expect(d.roadDist[k]).toBeGreaterThanOrEqual(ROAD_ENVELOPE)
    }
    // A shelf a vehicle drives onto (the shelf test holds that) reads as a drivable patch: the pad sits
    // on a road, and a flood that treated roads as walls once marked every patch undrivable.
    for (const sh of d.graniteShelves ?? []) {
      const near = patches.filter(p => Math.hypot(p.x - sh.x, p.z - sh.z) < sh.length / 2 + sh.width && Math.abs(p.y - sh.y) < 2)
      if (near.length) expect(near.some(p => p.drivable), `shelf at (${sh.x.toFixed(0)}, ${sh.z.toFixed(0)})`).toBe(true)
    }
    for (const l of d.benchLinks ?? []) {
      expect(l.a).toBeLessThan(patches.length)
      expect(l.b).toBeLessThan(patches.length)
    }
  })
})
