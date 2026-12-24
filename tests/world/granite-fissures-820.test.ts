/**
 * Granite fissures (#820): walk-in clefts and joint gullies cut into fresh Alpine worlds. The bugs a
 * player would hit: a trough narrow enough to trap a wheel (the 0.35 m to 10 m rule), a cut wall
 * ending in mid air, a cleft floor too steep to drive back out, an old link or saved world opening
 * on different ground, or a fissure cut into a road.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { alpineFissures } from '../../shared/previewParams'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { ALPINE_SHELVES_LINK_VERSION, LINK_VERSIONS } from '../../shared/worldLinkVersion'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { SHELVES } from '../../src/world/terrain/alpineGeo/shelves'
import { FISSURES, type GraniteFissure } from '../../src/world/terrain/alpineGeo/fissures'
import { ROAD_FLAT_HALF } from '../../src/world/terrain/roadConstants'

const SEEDS = [894493, 2024, 4242, 123, 555]
const worlds = new Map<number, { off: TerrainData; on: TerrainData; saved: TerrainData }>()

beforeAll(() => {
  for (const seed of SEEDS) {
    applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
    const base = currentTerrainSettings()
    worlds.set(seed, {
      off: generateTerrain(seed, { ...base, alpineFissures: 0 }),
      on: generateTerrain(seed, { ...base, alpineFissures: 1 }),
      saved: generateTerrain(seed, { ...base, alpineFissures: undefined }),
    })
  }
}, 240_000)

/**
 * The widths that matter for a wheel, every 4 m along a fissure, sampled 0.5 m apart on the
 * collider's surface (HeightSampler matches its triangles). A gully: how wide its cut is at half
 * its depth (what the gully adds to the hillside, whose own dips are not its doing). A cleft: how
 * wide its floor is between its walls: out from the line until the ground rises 1 m above the floor,
 * twice a wheel's radius (the floor itself climbs up to 0.6 m between 4 m grid points)
 * (an open side where the hill falls away is an edge, not a trough).
 */
function widths(off: TerrainData, on: TerrainData, f: GraniteFissure, kind: 'clefts' | 'gullies'): number[] {
  const so = new HeightSampler(off), sn = new HeightSampler(on), p = f.path, out: number[] = []
  const STEP = 0.5, R = 40
  for (let s = 1; s < p.length / 4 - 1; s += 2) {
    const tx = p[4 * s + 4] - p[4 * s - 4], tz = p[4 * s + 5] - p[4 * s - 3], tl = Math.hypot(tx, tz)
    const nx = -tz / tl, nz = tx / tl, cx = p[4 * s], cz = p[4 * s + 1]
    const at = (o: number) => sn.heightAt(cx + nx * o, cz + nz * o)
    if (kind === 'clefts') {
      // The turning bowl at the end is round: a chord across it near the end wall is not a slot.
      // The bowl itself is FISSURES.cleftBowl * 2 across.
      if ((p.length / 4 - 1 - s) * 2 < FISSURES.cleftBowl) continue
      const floor = p[4 * s + 2]
      if (Math.abs(at(0) - floor) > 1) continue
      let a = 0, b = 0
      while (a > -R && at(a - STEP) - floor <= 1) a -= STEP
      while (b < R && at(b + STEP) - floor <= 1) b += STEP
      out.push(b - a)
    } else {
      const cut = (o: number) => so.heightAt(cx + nx * o, cz + nz * o) - at(o)
      const d = cut(0)
      // Where the carve tapers to nothing at a gully's ends there is no trough to fall into.
      if (d < 0.35) continue
      let a = 0, b = 0
      while (a > -R && cut(a - STEP) >= d / 2) a -= STEP
      while (b < R && cut(b + STEP) >= d / 2) b += STEP
      out.push(b - a)
    }
  }
  return out
}

describe('granite fissures (#820)', () => {
  it('are off by default, stamped on for fresh Alpine worlds, and share the #820 link version', () => {
    expect(alpineFissures.def.default).toBe(0)
    expect(ALPINE_SIERRA_SETTINGS['terrain.alpineFissures']).toBe(1)
    const row = LINK_VERSIONS.find(r => r.id === 'terrain.alpineFissures')
    expect(row).toMatchObject({ version: ALPINE_SHELVES_LINK_VERSION, value: 1, legacy: 0 })
  })

  it('the Alpine worlds have clefts and gullies', () => {
    let clefts = 0, gullies = 0
    for (const { on } of worlds.values()) { clefts += on.graniteFissures?.clefts.length ?? 0; gullies += on.graniteFissures?.gullies.length ?? 0 }
    expect(clefts, 'clefts').toBeGreaterThan(0)
    expect(gullies, 'gullies').toBeGreaterThan(0)
  })

  for (const seed of SEEDS) {
    it(`no trough a wheel can reach is between 0.35 m and 10 m wide, seed ${seed}`, () => {
      const { off, on } = worlds.get(seed)!
      const narrow: string[] = []
      for (const kind of ['clefts', 'gullies'] as const) on.graniteFissures?.[kind].forEach((f, i) => {
        for (const w of widths(off, on, f, kind)) if (w < 10) narrow.push(`${kind} ${i}: ${w} m`)
      })
      expect(narrow).toEqual([])
    })

    it(`leaves no new step against untouched ground, seed ${seed}`, () => {
      const { off, on } = worlds.get(seed)!
      const n = on.resolution, span = n - 1, faults: string[] = []
      for (let k = 0; k < n * n; k++) {
        if (Math.abs(on.heights[k] - off.heights[k]) < 0.01) continue
        const i = k % n, j = (k - i) / n
        if (i === span || j === span) continue
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const kk = (((j + dj) % span + span) % span) * n + ((i + di) % span + span) % span
          if (Math.abs(on.heights[kk] - off.heights[kk]) >= 0.01) continue
          const now = Math.abs(on.heights[k] - on.heights[kk]), was = Math.abs(off.heights[k] - off.heights[kk])
          if (now > was + 0.01 && now > SHELVES.maxStep + 0.01) faults.push(`cell ${i},${j}: ${now.toFixed(1)} m`)
        }
      }
      expect(faults).toEqual([])
    })

    it(`only lowers ground, never a road, and cleft floors climb no steeper than a Buggy can, seed ${seed}`, () => {
      const { off, on } = worlds.get(seed)!
      let raised = 0, onRoad = 0
      for (let k = 0; k < on.heights.length; k++) {
        const d = on.heights[k] - off.heights[k]
        if (d > 0.01) raised++
        if (d < -0.01 && on.roadDist[k] < ROAD_FLAT_HALF + 2) onRoad++
      }
      expect(raised).toBe(0)
      expect(onRoad).toBe(0)
      for (const c of on.graniteFissures?.clefts ?? []) {
        const p = c.path
        for (let s = 1; s < p.length / 4; s++) expect(Math.abs(p[4 * s + 2] - p[4 * s - 2]) / 2).toBeLessThanOrEqual(SHELVES.climb)
      }
    })

    it(`a saved world without the setting keeps its ground, seed ${seed}`, () => {
      const { off, saved } = worlds.get(seed)!
      expect(saved.graniteFissures).toBeUndefined()
      let diff = 0
      for (let k = 0; k < off.heights.length; k++) if (off.heights[k] !== saved.heights[k]) diff++
      expect(diff).toBe(0)
    })
  }
})
