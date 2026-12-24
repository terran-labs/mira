/**
 * Build mode saves are untrusted and the world wraps (#542 review, findings 4e, 5, 6, 7). Bugs these catch:
 *  - a save holding x = 1e17 hangs the game on every load (the sculpt loop never steps forward);
 *  - a span saved a trillion metres long asks for billions of ramp points; a palette key such as
 *    "toString" is taken for a real finish;
 *  - a pond stamped just past the tile edge leaves a carved hole with no water: the pool is found
 *    by distance from a centre outside the tile;
 *  - a race gate saved past the edge can never be taken;
 *  - a painted tree is planted on the player's vehicle.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { terrainPlanetSize } from '../../src/world/terrain/settings'
import type { TerrainData } from '../../src/world/terrain/generate'
import { SCULPT, applyPonds, applySculpt, parseSculpt } from '../../src/world/terrain/sculpt'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { parseSave } from '../../src/build/playerBase'
import { gatesOf, passes } from '../../src/build/course'
import { buildTileSize } from '../../src/build/tile'
import { VEHICLE_REACH, keepOutFor, setVehicleSource } from '../../src/build/scatterStore'

afterEach(() => { params.set(terrainPlanetSize.def.id, terrainPlanetSize.def.default); setVehicleSource(() => null) })

function flat(n = 129, cell = 4): TerrainData {
  const heights = new Float32Array(n * n).fill(10)
  return {
    resolution: n, cell, size: (n - 1) * cell, heights, seed: 5, settings: { dry: 0 },
    roadDist: new Float32Array(n * n).fill(999), lava: { lake: null, rivers: [], pools: [] },
  } as unknown as TerrainData
}

describe('a malformed save loads in bounded time', () => {
  it('drops a sculpt stamp at x = 1e17, and applying one anyway still finishes', () => {
    expect(parseSculpt([{ t: SCULPT.raise, x: 1e17, z: 0, r: 30, a: 4 }, { t: SCULPT.raise, x: 10, z: 0, r: 30, a: 4 }]).length).toBe(1)
    const d = flat()
    const start = performance.now()
    applySculpt(d, [{ t: SCULPT.raise, x: 1e17, z: -3e16, r: 30, a: 4 }])
    expect(performance.now() - start).toBeLessThan(2000)
    expect(d.heights.every(Number.isFinite)).toBe(true)
  })

  it('drops absurd pieces, undrivable spans and inherited palette names, and keeps the good ones', () => {
    const size = 2048
    const save = parseSave({
      v: 1, n: 1e30, pieces: [
        { id: 1, k: 'gate', x: 1e17, y: 0, z: 0 },
        { id: 2, k: 'span', x: 0, y: 0, z: 0, x2: 1e12, y2: 0, z2: 0 },
        { id: 3, k: 'span', x: 0, y: 0, z: 0, x2: 2, y2: 0, z2: 0 },
        { id: 4, k: 'gate', x: 10, y: 0, z: 10, c: 'toString' },
        { id: 5, k: 'span', x: 0, y: 0, z: 0, x2: 60, y2: 4, z2: 0 },
      ],
    }, size)
    expect(save.pieces.map(p => p.id)).toEqual([4, 5])
    expect(save.pieces[0].c).toBeUndefined()
    expect(save.n).toBeLessThan(1e9)
  })
})

describe('saves past the tile edge', () => {
  it('brings a piece saved past the edge into the tile, a span by its first end so it stays whole', () => {
    const size = 2048, half = size / 2
    const save = parseSave({ v: 1, pieces: [{ id: 1, k: 'span', x: half + 10, y: 0, z: 0, x2: half + 70, y2: 4, z2: 0 }] }, size)
    const p = save.pieces[0]
    expect(p.x).toBeCloseTo(-half + 10, 6)
    expect(p.x2! - p.x).toBeCloseTo(60, 6)
  })

  it('pours a pond stamped 10 m past the edge where a vehicle there floats in it', () => {
    const d = flat()
    const half = d.size / 2
    const x = half + 10
    applySculpt(d, [{ t: SCULPT.carve, x, z: 0, r: 40, a: 12 }])
    applyPonds(d, [{ t: SCULPT.pond, x, z: 0, r: 30, a: 0 }])
    expect(d.lava.pools.length).toBe(1)
    const pool = d.lava.pools[0]
    expect(pool.x).toBeGreaterThanOrEqual(-half)
    expect(pool.x).toBeLessThan(half)
    // The same place seen from inside the tile, where a vehicle on the wrapped world is.
    expect(lavaSurfaceAt(d.lava, -half + 10, 0, -Infinity)).toBe(pool.surface)
  })

  it('times a gate saved past the edge when the vehicle drives through it', () => {
    const size = buildTileSize(), half = size / 2
    const [gate] = gatesOf(parseSave({ v: 1, pieces: [{ id: 1, k: 'gate', x: half + 5, y: 0, z: 0, r: 0 }] }, size).pieces)
    // Driving along z through the opening at the gate's place inside the tile.
    expect(passes(gate, -half + 5, 1, -3, -half + 5, 1, 3, size)).toBe(true)
    // And a gate placed live just inside one edge, driven through just across it.
    const near = { x: half - 1, y: 0, z: 0, r: 0, half: 7 }
    expect(passes(near, -half + 2, 1, -3, -half + 2, 1, 3, size)).toBe(true)
  })
})

describe('painted trees keep off the vehicle', () => {
  it('adds the vehicle to the ground painted trees keep off, and nothing when there is no vehicle', () => {
    setVehicleSource(() => null)
    expect(keepOutFor('nowhere:1:1')).toEqual([])
    setVehicleSource(() => ({ x: 101, z: -49 }))
    const k = keepOutFor('nowhere:1:1')
    expect(k.length).toBe(1)
    expect(Math.hypot(k[0].x - 101, k[0].z + 49)).toBeLessThanOrEqual(2)
    expect(k[0].r).toBe(VEHICLE_REACH)
    // In company every screen must grow the same trees, and each has a different vehicle.
    expect(keepOutFor('nowhere:1:1', 1)).toEqual([])
    expect(keepOutFor('nowhere:1:1', 1, { live: true, mayEdit: false, heldWorld: 'nowhere:1:1', pieces: () => [] })).toEqual([])
  })
})
