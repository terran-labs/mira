/**
 * Roads and rivers a player lays in build mode (#542). What must stay true:
 *  - a world with no paths, or an empty set of them, is exactly the world the seed makes;
 *  - junk in storage never reaches the ground, and what is kept is bounded;
 *  - a river never runs uphill, ends at the sea or in a pond in the hollow it cannot leave, and
 *    leaves no bank steeper than a vehicle can climb;
 *  - a dry planet pours nothing;
 *  - a road is graded to what was drawn and joins the world's roads;
 *  - the same paths make the same world every time (so a room can carry them later);
 *  - nothing is laid while anyone else is in the room.
 */
import { describe, expect, it } from 'vitest'
import { generateTerrain, terrainChecksum, type TerrainData } from '../../src/world/terrain/generate'
import { sealSeam } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'
import { riverEdgeDistance } from '../../src/world/terrain/forest'
import { withinPolyline } from '../../src/world/terrain/raster'
import type { LavaPool, LavaRiver } from '../../src/world/terrain/lava'
import {
  MAX_RIVERS, MAX_ROAD_POINTS, MAX_ROADS, NO_PATHS, applyPlayerRivers, applyPlayerRoads, parsePaths, pathsKey, playerRoad, riverBankSlope, type PlayerPaths,
} from '../../src/world/terrain/playerPaths'
import { wrapCoord } from '../../shared/wrap'

function synthetic(height: (x: number, z: number) => number, settings: Record<string, number> = {}, n = 257, cell = 4): TerrainData {
  const size = (n - 1) * cell, half = size / 2
  const heights = new Float32Array(n * n)
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) heights[j * n + i] = height(-half + i * cell, -half + j * cell)
  // Periodic, as a generated tile is.
  for (let i = 0; i < n; i++) { heights[i * n + n - 1] = heights[i * n]; heights[(n - 1) * n + i] = heights[i] }
  return {
    resolution: n, cell, size, heights, seed: 3,
    settings: { dry: 0, kind: 1, landlocked: 0, alpineRevision: 0, ...settings },
    roadDist: new Float32Array(n * n).fill(999), roads: [],
    lava: { lake: null, rivers: [], pools: [] },
  } as unknown as TerrainData
}

/** Bilinear ground height, wrapping, as the terrain samples it. */
function groundAt(d: TerrainData, x: number, z: number): number {
  const n = d.resolution, m = n - 1, half = d.size / 2, w = (v: number) => ((((v + half) % d.size) + d.size) % d.size)
  const fx = w(x) / d.cell, fz = w(z) / d.cell, ix = Math.floor(fx), iz = Math.floor(fz), tx = fx - ix, tz = fz - iz
  const at = (i: number, j: number) => d.heights[((j % m + m) % m) * n + ((i % m + m) % m)]
  return (at(ix, iz) * (1 - tx) + at(ix + 1, iz) * tx) * (1 - tz) + (at(ix, iz + 1) * (1 - tx) + at(ix + 1, iz + 1) * tx) * tz
}

/**
 * The still surface of a pond is drawn as a flat disc to its radius, so no point of that edge may
 * be over lower ground (water standing in the air past its rim), but for a river's own mouth.
 * Returns the worst overhang in metres.
 */
function pondOverhang(d: TerrainData, pools: readonly LavaPool[], rivers: readonly LavaRiver[]): number {
  let worst = 0
  for (const p of pools) {
    const n = Math.max(48, Math.ceil(Math.PI * 2 * p.radius))
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2, x = p.x + Math.cos(a) * p.radius, z = p.z + Math.sin(a) * p.radius
      if (rivers.some(r => withinPolyline(r.points, false, x, z, r.width * 0.5 / 0.9 + 2))) continue
      worst = Math.max(worst, p.surface - groundAt(d, x, z))
    }
  }
  return worst
}

const periodic = (d: TerrainData): boolean => {
  const n = d.resolution
  for (let i = 0; i < n; i++) if (d.heights[i * n + n - 1] !== d.heights[i * n] || d.heights[(n - 1) * n + i] !== d.heights[i]) return false
  return true
}

/** Steepest rise between neighbouring samples that the river changed, per metre. */
function steepestCarved(before: Float32Array, d: TerrainData): number {
  const n = d.resolution, h = d.heights
  let worst = 0
  for (let j = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) {
    const k = j * n + i
    for (const o of [k + 1, k + n]) {
      if (h[k] === before[k] && h[o] === before[o]) continue
      worst = Math.max(worst, Math.abs(h[o] - h[k]) / d.cell)
    }
  }
  return worst
}

describe('player paths leave a plain world alone', () => {
  it('generates exactly the seed\'s world with no paths or an empty set', () => {
    const settings = defaultTerrainSettings()
    const plain = generateTerrain(7, settings)
    for (const paths of [undefined, NO_PATHS, { v: 1 as const, r: [], s: [] }]) {
      const again = generateTerrain(7, settings, { paths })
      expect(terrainChecksum(again)).toBe(terrainChecksum(plain))
      expect(Array.from(again.roadDist)).toEqual(Array.from(plain.roadDist))
      expect(JSON.stringify(again.roads)).toBe(JSON.stringify(plain.roads))
      expect(JSON.stringify(again.lava)).toBe(JSON.stringify(plain.lava))
    }
    expect(pathsKey(NO_PATHS)).toBe('')
  })
})

describe('stored paths', () => {
  it('drops malformed entries and caps counts and sizes', () => {
    expect(parsePaths('x')).toBe(NO_PATHS)
    expect(parsePaths({ v: 2, r: [[0, 0, 50, 50]], s: [] })).toBe(NO_PATHS)
    const kept = parsePaths({
      v: 1,
      r: [[0, 0, 1, 1, 60, 0, Number.NaN, 4, 120, 0], 'road', [5, 5], [0, 0, 1e9, 0]],
      s: [[10, 20], [Number.POSITIVE_INFINITY, 0], 'x', [1, 2, 3]],
    })
    expect(kept.r.length).toBe(2)
    expect(kept.r[0]).toEqual([0, 0, 60, 0, 120, 0])
    expect(Math.max(...kept.r[1].map(Math.abs))).toBeLessThanOrEqual(8192)
    expect(kept.s).toEqual([[10, 20], [1, 2]])
    const huge = parsePaths({
      v: 1,
      r: Array.from({ length: 40 }, () => Array.from({ length: 400 }, (_, i) => i * 5)),
      s: Array.from({ length: 40 }, (_, i) => [i, i]),
    })
    expect(huge.r.length).toBe(MAX_ROADS)
    for (const line of huge.r) expect(line.length).toBeLessThanOrEqual(MAX_ROAD_POINTS * 2)
    expect(huge.s.length).toBe(MAX_RIVERS)
    expect(parsePaths(JSON.parse(JSON.stringify(huge)))).toEqual(huge)
  })
})

describe('a river finds its own course', () => {
  it('runs downhill to the sea, never rises, and leaves banks a vehicle can climb', () => {
    // Ground falling east into the sea, with a gentle trough to follow.
    const d = synthetic((x, z) => 12 - x * 0.04 + Math.abs(z) * 0.01)
    const before = d.heights.slice()
    expect(applyPlayerRivers(d, { v: 1, r: [], s: [[-300, 40]] })).toBe(1)
    const river = d.lava.rivers[0]
    for (let i = 1; i < river.points.length; i++) expect(river.points[i].y).toBeLessThanOrEqual(river.points[i - 1].y)
    expect(river.seaMouth).toBe(true)
    expect(river.points[river.points.length - 1].x).toBeGreaterThan(river.points[0].x)
    expect(d.heights.every(Number.isFinite)).toBe(true)
    expect(periodic(d)).toBe(true)
    // The ground under the water is below it: the river has a bed.
    const mid = river.points[Math.floor(river.points.length / 2)]
    const n = d.resolution, half = d.size / 2
    const k = Math.round((mid.z + half) / d.cell) * n + Math.round((mid.x + half) / d.cell)
    expect(d.heights[k]).toBeLessThan(mid.y)
    // Nothing steeper than the bank grade, plus the fall of the ground it was cut into.
    expect(steepestCarved(before, d)).toBeLessThanOrEqual(riverBankSlope.def.default + 0.1)
  })

  it('pools in a hollow it cannot leave, below the hollow\'s rim', () => {
    const d = synthetic((x, z) => 10 + Math.hypot(x, z) * 0.06, { landlocked: 1 })
    applyPlayerRivers(d, { v: 1, r: [], s: [[200, 0]] })
    expect(d.lava.rivers.length).toBe(1)
    expect(d.lava.pools.length).toBe(1)
    const pool = d.lava.pools[0]
    const river = d.lava.rivers[0]
    expect(Math.hypot(pool.x, pool.z)).toBeLessThan(40)
    expect(river.points[river.points.length - 1].y).toBe(pool.surface)
    let rim = Infinity
    for (let k = 0; k < 64; k++) {
      const a = (k / 64) * Math.PI * 2
      rim = Math.min(rim, 10 + Math.hypot(pool.x + Math.cos(a) * pool.radius, pool.z + Math.sin(a) * pool.radius) * 0.06)
    }
    expect(pool.surface).toBeLessThan(rim)
    for (let i = 1; i < river.points.length; i++) expect(river.points[i].y).toBeLessThanOrEqual(river.points[i - 1].y)
    expect(pondOverhang(d, d.lava.pools, d.lava.rivers)).toBeLessThanOrEqual(0.05)
  })

  it('keeps a pond inside its basin where the ground falls away past one side of it', () => {
    // A hollow on a shelf whose east edge drops away: a disc level with the west rim would stand
    // in the air over the drop (seen on a mesa-top pond on 23 December 2026).
    const d = synthetic((x, z) => {
      const shelf = x < 10 ? 60 : 60 - (x - 10) * 0.9
      return shelf - 5 * Math.max(0, 1 - Math.hypot(x, z) / 30)
    }, { landlocked: 1 })
    applyPlayerRivers(d, { v: 1, r: [], s: [[-40, 0]] })
    expect(d.lava.pools.length + d.lava.rivers.length).toBeGreaterThan(0)
    expect(pondOverhang(d, d.lava.pools, d.lava.rivers)).toBeLessThanOrEqual(0.05)
  })

  it('runs on across the edge of the tile, as the world itself does', () => {
    // A valley whose floor lies 100 m past the +x edge, so the river must cross it to get there.
    const size = 256 * 4, half = size / 2, floor = -half + 100
    const d = synthetic((x, z) => 20 - 10 * Math.cos((2 * Math.PI * (x - floor)) / size) + Math.abs(z) * 0.01, { landlocked: 1 })
    const before = d.heights.slice()
    applyPlayerRivers(d, { v: 1, r: [], s: [[half - 150, 0]] })
    const river = d.lava.rivers[0]
    expect(Math.max(...river.points.map(p => p.x))).toBeGreaterThan(half + 40)
    // And whoever asks for the river's edge from inside the tile, to plant or to walk there, finds it past the edge too.
    for (const p of river.points) expect(riverEdgeDistance(d, wrapCoord(p.x, size), wrapCoord(p.z, size), 2), `the river at ${p.x.toFixed(0)}, ${p.z.toFixed(0)}`).toBeLessThan(0)
    // Carved on both sides of the seam, and the tile still wraps.
    const n = d.resolution, row = Math.round(half / d.cell) * n
    expect(d.heights[row + 5]).toBeLessThan(before[row + 5])
    expect(d.heights[row + n - 6]).toBeLessThan(before[row + n - 6])
    expect(periodic(d)).toBe(true)
    expect(d.heights.every(Number.isFinite)).toBe(true)
  })

  it('lays a road drawn across the edge of the tile as the short road it is, on both sides', () => {
    const size = 256 * 4, half = size / 2
    const d = synthetic((x, z) => 20 + 3 * Math.sin((2 * Math.PI * x) / size) + 2 * Math.cos((2 * Math.PI * z) / size))
    const before = d.heights.slice()
    // Drawn 60 m from one side of the edge to 60 m past it: the cursor gives places inside the tile.
    const line = [half - 60, 10, -half + 60, 40]
    const road = playerRoad(d, line)!
    const length = road.points.reduce((sum, p, i, all) => i ? sum + Math.hypot(p.x - all[i - 1].x, p.z - all[i - 1].z) : 0, 0)
    expect(length).toBeCloseTo(Math.hypot(120, 30), 3)
    applyPlayerRoads(d, { v: 1, r: [line], s: [] })
    // Every point is in the tile or within a road's width of it, and the middle of the world is untouched.
    for (const r of d.roads) for (const p of r.points) expect(Math.max(Math.abs(p.x), Math.abs(p.z))).toBeLessThan(half + 40)
    const n = d.resolution, near = (x: number, z: number) => Math.round((z + half) / d.cell) * n + Math.round((x + half) / d.cell)
    expect(d.heights[near(0, 25)]).toBe(before[near(0, 25)])
    expect(d.roadDist[near(0, 25)]).toBeGreaterThan(100)
    expect(d.roadDist[near(half - 24, 19)]).toBeLessThan(6)
    expect(d.roadDist[near(-half + 24, 31)]).toBeLessThan(6)
    expect(periodic(d)).toBe(true)
    // No step where the two pieces meet.
    for (let x = half - 20; x < half + 20; x += 2) expect(Math.abs(groundAt(d, x + 2, 25 + (x + 2 - half) / 4) - groundAt(d, x, 25 + (x - half) / 4))).toBeLessThan(1)
  })

  it('bounds the work for a road saved with places all over the world', () => {
    const d = synthetic(() => 20)
    const wild = Array.from({ length: MAX_ROAD_POINTS * 2 }, (_, i) => (i % 4 < 2 ? -480 : 30))
    expect(playerRoad(d, wild)!.points.length).toBeLessThan(1400)
  })

  it('marks where it crosses a road as a shallow ford, and lava never as one', () => {
    for (const kind of [1, 0]) {
      const d = synthetic((x, z) => 12 - x * 0.04 + Math.abs(z) * 0.01, { fords: 1, kind })
      // A north to south road along x = 0, with its distance field.
      const n = d.resolution, half = d.size / 2
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) d.roadDist[j * n + i] = Math.abs(-half + i * d.cell)
      const points = Array.from({ length: 41 }, (_, k) => ({ x: 0, y: 12, z: -200 + k * 10 }))
      d.roads.push({ kind: 'plain', closed: false, width: 11, points, fords: [] })
      applyPlayerRivers(d, { v: 1, r: [], s: [[-300, 0]] })
      const fords = d.roads[0].fords
      if (kind === 0) { expect(fords).toEqual([]); continue }
      expect(fords.length).toBe(1)
      expect(fords[0].depth).toBeGreaterThan(0)
      expect(fords[0].depth).toBeLessThanOrEqual(0.4)
    }
  })

  it('lays a river from a source a step from standing water, and pools one that cannot flow', () => {
    // A click that saved a source and laid nothing was seen on the lava planet.
    const d = synthetic((x) => 30 - x * 0.04, { landlocked: 1 })
    d.lava.pools.push({ x: 30, z: 0, radius: 24, surface: 30 })
    expect(applyPlayerRivers(d, { v: 1, r: [], s: [[0, 0]] })).toBe(1)
    expect(d.lava.rivers.length).toBe(1)
    const pit = synthetic((x, z) => 20 + Math.hypot(x, z) * 0.2, { landlocked: 1 })
    applyPlayerRivers(pit, { v: 1, r: [], s: [[0, 0]] })
    expect(pit.lava.pools.length).toBe(1)
    expect(pit.heights.every(Number.isFinite)).toBe(true)
  })

  it('pours nothing on a dry planet', () => {
    const d = synthetic((x) => 30 - x * 0.04, { dry: 1 })
    const before = d.heights.slice()
    expect(applyPlayerRivers(d, { v: 1, r: [], s: [[-300, 0]] })).toBe(0)
    expect(d.lava.rivers).toEqual([])
    expect(Array.from(d.heights)).toEqual(Array.from(before))
  })
})

describe('the river brush preview', () => {
  it('shows the course the click will lay, ending where that river ends', async () => {
    const { coursePreview } = await import('../../src/build/pathBrushes')
    const { traceCourse } = await import('../../src/world/terrain/playerPaths')
    const bowl = (x: number, z: number) => 10 + Math.hypot(x, z) * 0.06
    const rings = coursePreview(200, 0, bowl, () => -Infinity)
    const laid = traceCourse(synthetic(bowl, { landlocked: 1 }), 200, 0)
    const end = laid.points[laid.points.length - 1]
    const last = rings[rings.length - 1]
    expect(Math.hypot(200 + last.x - end.x, last.z - end.z)).toBeLessThan(8)
    for (const r of rings) expect([r.x, r.y, r.z].every(Number.isFinite)).toBe(true)
    // Water in the way ends the course there.
    const short = coursePreview(200, 0, bowl, x => (x < 150 ? 100 : -Infinity))
    expect(200 + short[short.length - 1].x).toBeGreaterThan(130)
  })
})

describe('a drawn road', () => {
  it('stops at the shore instead of running underwater', () => {
    // Ground falling east into the sea at x = 300.
    const d = synthetic((x) => 12 - x * 0.04)
    const road = playerRoad(d, [-200, 0, 100, 0, 420, 0])
    expect(road).not.toBeNull()
    const last = road!.points[road!.points.length - 1]
    expect(last.x).toBeLessThan(300)
    for (const p of road!.points) expect(12 - p.x * 0.04).toBeGreaterThan(0)
    expect(playerRoad(d, [350, 0, 450, 0])).toBeNull()
  })
})

describe('paths in a generated world', () => {
  const settings = defaultTerrainSettings()
  const plain = generateTerrain(7, settings)
  // A source on land well above the sea, and a road from one world road point out across the land.
  const land = (() => {
    const n = plain.resolution, half = plain.size / 2
    let best = { x: 0, z: 0, h: -Infinity }
    for (let j = n >> 3; j < n - (n >> 3); j += 8) for (let i = n >> 3; i < n - (n >> 3); i += 8) {
      const h = plain.heights[j * n + i]
      if (h > 20 && h < 60 && plain.roadDist[j * n + i] > 60 && h > best.h) best = { x: -half + i * plain.cell, z: -half + j * plain.cell, h }
    }
    return best
  })()
  const start = plain.roads[0]?.points[Math.floor((plain.roads[0]?.points.length ?? 0) / 2)]
  const paths: PlayerPaths = parsePaths({
    v: 1,
    r: start ? [[start.x, start.z, start.x + 60, start.z + 30, start.x + 140, start.z + 40]] : [],
    s: Number.isFinite(land.h) ? [[land.x, land.z]] : [],
  })

  it('lays both, stays finite and wraps, and makes the same world every time', () => {
    expect(paths.r.length + paths.s.length).toBeGreaterThan(0)
    const a = generateTerrain(7, settings, { paths })
    const b = generateTerrain(7, settings, { paths })
    expect(terrainChecksum(a)).toBe(terrainChecksum(b))
    expect(terrainChecksum(a)).not.toBe(terrainChecksum(plain))
    sealSeam(a)
    expect(a.heights.every(Number.isFinite)).toBe(true)
    for (const pool of a.lava.pools) expect(Number.isFinite(pool.surface)).toBe(true)
    // The player's ponds stay inside their basins in the finished world, after every later pass.
    const theirs = a.lava.pools.filter(p => !plain.lava.pools.some(q => Math.hypot(q.x - p.x, q.z - p.z) < 1 && q.radius === p.radius))
    expect(pondOverhang(a, theirs, a.lava.rivers)).toBeLessThanOrEqual(0.05)
    if (paths.s.length) {
      expect(a.lava.rivers.length).toBeGreaterThan(plain.lava.rivers.length)
      const river = a.lava.rivers[a.lava.rivers.length - 1]
      for (let i = 1; i < river.points.length; i++) expect(river.points[i].y).toBeLessThanOrEqual(river.points[i - 1].y)
    }
    expect(pathsKey(paths)).not.toBe('')
  })

  it('grades a drawn road to its own line, so the ground a wheel meets is the road drawn', () => {
    if (!paths.r.length) return
    const a = generateTerrain(7, settings, { paths: { v: 1, r: paths.r, s: [] } })
    expect(a.roads.length).toBe(plain.roads.length + 1)
    const road = a.roads[a.roads.length - 1]
    const n = a.resolution, half = a.size / 2
    for (const p of road.points) {
      const k = Math.round((p.z + half) / a.cell) * n + Math.round((p.x + half) / a.cell)
      expect(a.roadDist[k]).toBeLessThan(a.cell)
      expect(Math.abs(groundAt(a, p.x, p.z) - p.y), `road at ${p.x.toFixed(0)}, ${p.z.toFixed(0)}`).toBeLessThan(1.5)
    }
  })
})

describe('paths are for solo worlds until rooms carry them', () => {
  it('gives the terrain no paths while anyone else is in the room', async () => {
    const { pathsInPlay, savePaths } = await import('../../src/build/pathStore')
    savePaths('test:1:1', { v: 1, r: [[0, 0, 50, 0]], s: [[10, 10]] })
    expect(pathsInPlay('test:1:1', 0).s.length).toBe(1)
    expect(pathsInPlay('test:1:1', 1)).toBe(NO_PATHS)
    expect(pathsInPlay('test:1:1', 4)).toBe(NO_PATHS)
  })
})

describe('player passes in order (#542)', () => {
  it('lays player roads after the sculpting on a pipeline with no road pass of its own (the glacial basin)', async () => {
    const { playerPasses } = await import('../../src/world/terrain/generate')
    const { sierraBasinPass } = await import('../../src/world/terrain/glacialBasin')
    const { cliffShelterPass } = await import('../../src/world/terrain/caves/cliffShelter')
    const { forestPass } = await import('../../src/world/terrain/forest')
    const names = playerPasses([sierraBasinPass, cliffShelterPass, forestPass], {
      sculpt: [{ t: 0, x: 0, z: 0, r: 20, a: 4 }],
      paths: { v: 1, r: [[0, 0, 80, 0]], s: [] },
      scatter: [{ k: 0, x: 0, z: 0, r: 20, d: 1, s: 1 }],
    }).map(p => p.name)
    expect(names.indexOf('sculpt')).toBeGreaterThanOrEqual(0)
    expect(names.indexOf('player-roads')).toBeGreaterThan(names.indexOf('sculpt'))
    expect(names.at(-1)).toBe('scatter')
  })
})
