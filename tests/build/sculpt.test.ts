/**
 * Ground shaped by hand (#542). What must stay true:
 *  - a world with no stamps is exactly the world the seed makes;
 *  - a shaped world is still finite and still wraps: its last row and column equal its first;
 *  - raise lifts, carve digs and level reaches the height asked for at the brush centre;
 *  - junk in storage never reaches the ground;
 *  - a pond stands in its hollow below the lowest point of its rim, never on a road or a dry planet.
 */
import { describe, expect, it } from 'vitest'
import { generateTerrain, terrainChecksum, type TerrainData } from '../../src/world/terrain/generate'
import { PLANETS } from '../../src/world/planets'
import { settingsForRecipe } from '../../src/world/planetMap'
import { wrapCoord } from '../../shared/wrap'
import { sealSeam } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'
import { POND_WET, SCULPT, applyPonds, applySculpt, parseSculpt, pondRefusal, pondSearch, searchPond, sculptKey, sculptPass, type SculptStamp } from '../../src/world/terrain/sculpt'

function flat(n = 65, cell = 4): TerrainData {
  return { resolution: n, cell, size: (n - 1) * cell, heights: new Float32Array(n * n).fill(10) } as unknown as TerrainData
}
const at = (d: TerrainData, x: number, z: number) =>
  d.heights[Math.round((z + d.size / 2) / d.cell) * d.resolution + Math.round((x + d.size / 2) / d.cell)]

describe('hand-shaped ground', () => {
  it('raises, carves and levels at the brush centre and fades to nothing at its rim', () => {
    const d = flat()
    applySculpt(d, [{ t: SCULPT.raise, x: 0, z: 0, r: 40, a: 6 }])
    expect(at(d, 0, 0)).toBeCloseTo(16, 4)
    expect(at(d, 40, 0)).toBeCloseTo(10, 4)
    applySculpt(d, [{ t: SCULPT.carve, x: 0, z: 0, r: 40, a: 9 }])
    expect(at(d, 0, 0)).toBeCloseTo(7, 4)
    applySculpt(d, [{ t: SCULPT.level, x: 0, z: 0, r: 40, a: 25 }])
    expect(at(d, 0, 0)).toBeCloseTo(25, 4)
  })

  it('wraps: a brush over the edge shapes both sides and the tile stays periodic', () => {
    const d = flat()
    const half = d.size / 2
    applySculpt(d, [{ t: SCULPT.raise, x: half - 4, z: 20, r: 32, a: 8 }, { t: SCULPT.smooth, x: half, z: 20, r: 24, a: 1 }])
    const n = d.resolution
    for (let i = 0; i < n; i++) {
      expect(d.heights[i * n + n - 1]).toBe(d.heights[i * n])
      expect(d.heights[(n - 1) * n + i]).toBe(d.heights[i])
    }
    expect(at(d, -half + 8, 20)).toBeGreaterThan(10.5)
    expect(d.heights.every(Number.isFinite)).toBe(true)
  })

  it('leaves an unshaped world exactly as its seed makes it, and changes a shaped one', () => {
    const settings = defaultTerrainSettings()
    const plain = generateTerrain(7, settings)
    const none = generateTerrain(7, settings, { sculpt: [] })
    expect(terrainChecksum(none)).toBe(terrainChecksum(plain))
    const stamps: SculptStamp[] = [{ t: SCULPT.raise, x: 300, z: -200, r: 60, a: 12 }]
    const shaped = generateTerrain(7, settings, { sculpt: stamps })
    expect(terrainChecksum(shaped)).not.toBe(terrainChecksum(plain))
    sealSeam(shaped)
    expect(shaped.heights.every(Number.isFinite)).toBe(true)
    expect(sculptKey(stamps)).not.toBe(sculptKey([]))
  })

  it('drops malformed stamps', () => {
    expect(parseSculpt('x')).toEqual([])
    const kept = parseSculpt([{ t: 0, x: 1, z: 2, r: 9999, a: 3 }, { t: 9, x: 0, z: 0, r: 5, a: 1 }, { t: 1, x: Number.NaN, z: 0, r: 5, a: 1 }, null])
    expect(kept.length).toBe(1)
    expect(kept[0].r).toBeLessThanOrEqual(160)
  })
})

it('leaves a pool that was dug as deep as it goes a bank wheels climb, and its water where it was', () => {
  const d = flat(), pool = { x: 6, z: -10, radius: 26, surface: 9.4 }, { cell, size, resolution: n } = d
  Object.assign(d, { seed: 5, settings: { dry: 0 }, roads: [], vents: [], layout: { spawns: [], summitHeight: 0 }, lava: { lake: null, rivers: [], pools: [pool] } })
  const from = (i: number) => Math.hypot((i % n) * cell - size / 2 - pool.x, Math.floor(i / n) * cell - size / 2 - pool.z)
  for (let i = 0; i < n * n; i++) d.heights[i] = Math.min(10, pool.surface - 1.6 + 2.2 * (from(i) / pool.radius) ** 2)
  const made = d.heights.slice()
  sculptPass([{ t: SCULPT.carve, x: pool.x, z: pool.z, r: 36, a: 40 }]).run(d)
  let dug = 0, steepest = 0
  for (let j = 1; j < n - 1; j++) for (let i = 1; i < n - 1; i++) {
    const k = j * n + i
    if (made[k] - d.heights[k] > 1) dug++
    if (from(k) >= pool.radius) expect(d.heights[k], 'the shore holds the water in').toBeGreaterThan(pool.surface)
    else for (const to of [k + 1, k + n]) if (from(to) < pool.radius) steepest = Math.max(steepest, Math.abs(d.heights[to] - d.heights[k]) / cell)
  }
  expect(dug, 'the brush dug the bed').toBeGreaterThan(20)
  expect(steepest, 'rise per metre').toBeLessThan(0.5)
})

describe('a poured pond', () => {
  const world = (dry = 0): TerrainData => {
    const d = flat(129)
    return Object.assign(d, {
      seed: 5, settings: { dry }, roadDist: new Float32Array(d.heights.length).fill(999),
      lava: { lake: null, rivers: [], pools: [] },
    }) as TerrainData
  }
  const rimMin = (d: TerrainData, x: number, z: number, r: number) => {
    let low = Infinity
    for (let k = 0; k < 64; k++) low = Math.min(low, at(d, x + Math.cos(k / 64 * Math.PI * 2) * r, z + Math.sin(k / 64 * Math.PI * 2) * r))
    return low
  }

  it('stands in its hollow, below the lowest point of its rim, even on a slope', () => {
    const d = world()
    // A slope falling to the east, with a hollow carved into it.
    const n = d.resolution
    for (let i = 0; i < n - 1; i++) for (let j = 0; j < n - 1; j++) d.heights[i * n + j] = 40 - Math.abs(j - n / 2) * 0.2
    applySculpt(d, [{ t: SCULPT.carve, x: 40, z: 0, r: 40, a: 10 }])
    applyPonds(d, [{ t: SCULPT.pond, x: 40, z: 0, r: 36, a: 0 }])
    expect(d.lava.pools.length).toBe(1)
    const pool = d.lava.pools[0]
    expect(pool.surface).toBeLessThan(rimMin(d, 40, 0, pool.radius))
    expect(at(d, 40, 0)).toBeLessThan(pool.surface - 1)
    expect(d.heights.every(Number.isFinite)).toBe(true)
    for (let i = 0; i < n; i++) expect(d.heights[i * n + n - 1]).toBe(d.heights[i * n])
  })

  /** Ground falling to the east at `degrees`, high enough that no part of it reaches the sea. */
  const slope = (degrees: number): TerrainData => {
    const d = world(), n = d.resolution
    const rise = Math.tan(degrees * Math.PI / 180) * d.cell
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) d.heights[i * n + j] = 200 - Math.abs(j - (n - 1) / 2) * rise
    return d
  }
  /** The share of a pond's circle under at least half a metre of water. */
  const wet = (d: TerrainData, x: number, z: number, r: number): number => {
    const surface = d.lava.pools.at(-1)!.surface
    let under = 0, all = 0
    for (let u = -r; u <= r; u += 2) for (let v = -r; v <= r; v += 2) if (Math.hypot(u, v) < r) { all++; if (at(d, x + u, z + v) < surface - 0.5) under++ }
    return under / all
  }

  // Found on 24 December 2026: on open ground the smallest pond dug nothing and drew nothing in 105 of
  // 123 places tried, and the dock had said it could be poured.
  it('digs its own basin on open ground and on a gentle slope, with banks a vehicle can climb', () => {
    for (const degrees of [0, 4, 8, 11]) for (const r of [18, 40]) {
      const d = slope(degrees), before = d.heights.slice(), n = d.resolution
      expect(pondRefusal(d, 100, 0, r), `${degrees} degrees, ${r} m`).toBeNull()
      applyPonds(d, [{ t: SCULPT.pond, x: 100, z: 0, r, a: 0 }])
      expect(d.lava.pools.length).toBe(1)
      expect(wet(d, 100, 0, r), `${degrees} degrees, ${r} m`).toBeGreaterThan(1 / 3)
      expect(d.lava.pools[0].surface).toBeLessThan(rimMin(d, 100, 0, r))
      let steepest = 0
      for (let i = 1; i < n - 1; i++) for (let j = 1; j < n - 1; j++) {
        const k = i * n + j
        // Never raised, and no wall where the digging stops.
        expect(d.heights[k]).toBeLessThanOrEqual(before[k])
        if (before[k] - d.heights[k] < 0.05) continue
        steepest = Math.max(steepest, Math.abs(d.heights[k] - d.heights[k + 1]) / d.cell, Math.abs(d.heights[k] - d.heights[k + n]) / d.cell)
      }
      expect(steepest, `${degrees} degrees, ${r} m`).toBeLessThan(1)
    }
  })

  it('says why it will not pour, and then leaves the ground alone', () => {
    const cliff = slope(30), before = cliff.heights.slice()
    expect(pondRefusal(cliff, 100, 0, 18)).toBe('steep')
    applyPonds(cliff, [{ t: SCULPT.pond, x: 100, z: 0, r: 18, a: 0 }])
    expect(cliff.lava.pools).toEqual([])
    expect(cliff.heights).toEqual(before)
    // The bank cut above a pond may not reach into a lake that is already there.
    const lake = slope(8)
    lake.lava.pools.push({ x: 60, z: 0, radius: 24, surface: 195 })
    expect(pondRefusal(lake, 100, 0, 18)).toBe('water')
  })

  // Found on 24 December 2026: the Alpine arrival valley holds the planet's own base, and nearly every
  // place in it refused a pond because a deck or a ramp stood somewhere within thirty metres.
  it('laps round what stands beside it and keeps that ground dry, but never drowns it', () => {
    for (const [degrees, r, gap] of [[0, 18, 4], [0, 30, 4], [4, 18, 9]]) {
      const label = `${degrees} degrees, ${r} m`
      // Something 10 m wide stands near the pond's edge.
      const at0 = 100 + r + gap, d = Object.assign(slope(degrees), { architectures: [{ x: at0, z: 0, radius: 10, scale: 1 }] }) as unknown as TerrainData
      const before = d.heights.slice(), n = d.resolution, half = d.size / 2
      expect(pondRefusal(d, 100, 0, r), label).toBeNull()
      applyPonds(d, [{ t: SCULPT.pond, x: 100, z: 0, r, a: 0 }])
      expect(wet(d, 100, 0, r), label).toBeGreaterThan(POND_WET)
      let steepest = 0
      for (let i = 1; i < n - 1; i++) for (let j = 1; j < n - 1; j++) {
        const k = i * n + j
        if (Math.hypot(j * d.cell - half - at0, i * d.cell - half) <= 10) expect(d.heights[k], label).toBe(before[k])
        if (before[k] - d.heights[k] < 0.05) continue
        steepest = Math.max(steepest, Math.abs(d.heights[k] - d.heights[k + 1]) / d.cell, Math.abs(d.heights[k] - d.heights[k + n]) / d.cell)
      }
      expect(steepest, label).toBeLessThan(1)
      // On top of it there is no pond, and the ground stays as it was.
      const over = Object.assign(slope(degrees), { architectures: [{ x: 100, z: 0, radius: 10, scale: 1 }] }) as unknown as TerrainData
      expect(pondRefusal(over, 100, 0, r), label).toBe('standing')
    }
    // Something in a hollow beside it would be under the water: refused.
    const low = Object.assign(slope(0), { architectures: [{ x: 114, z: 0, radius: 6, scale: 1 }] }) as unknown as TerrainData
    for (let i = 0; i < low.heights.length; i++) {
      const x = (i % low.resolution) * low.cell - low.size / 2, z = Math.floor(i / low.resolution) * low.cell - low.size / 2
      if (Math.hypot(x - 114, z) < 7) low.heights[i] -= 3
    }
    expect(pondRefusal(low, 100, 0, 30)).toBe('standing')
  })

  it('never says yes and then pours nothing, anywhere near a landing pad', () => {
    const settings = settingsForRecipe(PLANETS.find(p => p.id === 'swamp')!)
    const d = generateTerrain(7, settings, { resolution: 257 })
    const own = d.lava.pools.length, keep = d.heights.slice()
    let poured = 0
    for (const pad of d.layout.spawns.slice(0, 4)) for (let ring = 70; ring <= 230; ring += 40) for (let k = 0; k < 12; k++) {
      const x = pad.x + ring * Math.cos(k / 12 * Math.PI * 2), z = pad.z + ring * Math.sin(k / 12 * Math.PI * 2)
      const yes = pondRefusal(d, x, z, 24) === null
      applyPonds(d, [{ t: SCULPT.pond, x, z, r: 24, a: 0 }])
      expect(d.lava.pools.length - own, `${Math.round(x)}, ${Math.round(z)}`).toBe(yes ? 1 : 0)
      if (yes) { poured++; expect(wet(d, wrapCoord(x, d.size), wrapCoord(z, d.size), 24)).toBeGreaterThan(POND_WET) }
      d.lava.pools.length = own
      d.heights.set(keep)
    }
    expect(poured).toBeGreaterThan(0)
  })

  it('goes to the nearest ground that takes it, and nowhere when none near does', () => {
    const wall = (x: number, z: number) => Math.hypot(x, z) < 20 ? 'standing' as const : null
    const find = (refuses: typeof wall, x: number, z: number) => searchPond(pondSearch(x, z), refuses)
    const spot = find(wall, 5, 0)
    expect(spot.no).toBeNull()
    expect(wall(spot.x, spot.z)).toBeNull()
    expect(Math.hypot(spot.x - 5, spot.z)).toBeLessThanOrEqual(24)
    expect(find(wall, 60, 0)).toMatchObject({ x: 60, z: 0, no: null, tried: 1 })
    expect(find(() => 'steep' as never, 3, 4)).toMatchObject({ x: 3, z: 4, no: 'steep', done: true })
    // Taken a trial at a time, over many frames, it ends in the same place.
    const slow = pondSearch(5, 0)
    for (let frame = 0; frame < 60 && !slow.done; frame++) searchPond(slow, wall, () => false)
    expect(slow).toEqual(spot)
  })

  it('pours nothing on a dry planet or across a road', () => {
    const dry = world(1)
    applyPonds(dry, [{ t: SCULPT.pond, x: 0, z: 0, r: 30, a: 0 }])
    expect(dry.lava.pools).toEqual([])
    const road = world()
    const before = at(road, 0, 0)
    road.roadDist[Math.round(road.resolution / 2) * road.resolution + Math.round(road.resolution / 2) + 3] = 0
    applyPonds(road, [{ t: SCULPT.pond, x: 0, z: 0, r: 30, a: 0 }])
    expect(road.lava.pools).toEqual([])
    expect(at(road, 0, 0)).toBe(before)
  })

  it('joins a generated world as one of its pools and leaves an unpoured world alone', () => {
    const settings = defaultTerrainSettings()
    const plain = generateTerrain(7, settings)
    const stamps: SculptStamp[] = [{ t: SCULPT.carve, x: 300, z: -200, r: 70, a: 14 }, { t: SCULPT.pond, x: 300, z: -200, r: 50, a: 0 }]
    const poured = generateTerrain(7, settings, { sculpt: stamps })
    expect(poured.heights.every(Number.isFinite)).toBe(true)
    expect(poured.lava.pools.length).toBeGreaterThanOrEqual(plain.lava.pools.length)
    for (const pool of poured.lava.pools) expect(Number.isFinite(pool.surface)).toBe(true)
  })
})
