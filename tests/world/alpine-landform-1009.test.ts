/**
 * The glaciated Alpine range (#1009, terrain.alpineGeomorph 2).
 *  - The ground is finite, the tile's wrap seam is exact, and the same seed makes the same ground
 *    twice. (NaN collisions, a seam step, two players on different ground.)
 *  - Each arrival pad's flat is level. (A player spawning on a slope or into rock.)
 *  - A good share of the ground above the valley can be stood on by a Buggy. (The owner,
 *    24 December 2026: "generally too steep everywhere". The old ground measured 4%; this mode
 *    measures 46% to 73% across its looks, and the floor here is far below all of them so that
 *    tuning the look never trips it.)
 *  - Every cirque it reports lies inside the world with a finite floor. (A lane dressing or routing
 *    to a landform that is not there.)
 */
import { afterAll, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, shapePass, SPAWN_FLAT_RADIUS, terrainChecksum } from '../../src/world/terrain/generate'
import { alpineGlaciatedPass } from '../../src/world/terrain/alpineGeo/landformPass'

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

function glaciated(seed: number) {
  applyPlanet('alpine', seed, { nameSeed: 0, fresh: true })
  return { ...currentTerrainSettings(), alpineGeomorph: 2 }
}

/** The slope a Buggy stands and climbs on without sliding, as the landform report uses. */
const STANDABLE = Math.tan(14 * Math.PI / 180)
/** Far below every look's measured share (46% to 73%), far above the old ground's 4%. */
const STANDABLE_FLOOR = 0.2

describe('Glaciated Alpine range (#1009)', () => {
  it.each([4, 349433])('seed %i: finite, seamless, repeatable, level at the pads and mostly standable', seed => {
    const settings = glaciated(seed)
    const passes = [shapePass, alpineGlaciatedPass]
    const a = generateTerrain(seed, settings, { passes })
    const b = generateTerrain(seed, settings, { passes })
    const { heights, resolution: n, cell, size } = a
    expect(terrainChecksum(a)).toBe(terrainChecksum(b))
    for (let k = 0; k < heights.length; k++) if (!Number.isFinite(heights[k])) throw new Error(`non-finite height at ${k}`)
    for (let i = 0; i < n; i++) {
      expect(heights[i * n + n - 1]).toBe(heights[i * n])
      expect(heights[(n - 1) * n + i]).toBe(heights[i])
    }

    const half = size / 2, wrap = (v: number) => ((v % (n - 1)) + (n - 1)) % (n - 1)
    let padY = Infinity
    for (const pad of a.layout.spawns) {
      const reach = Math.floor(SPAWN_FLAT_RADIUS / cell)
      const ci = Math.round((pad.x + half) / cell), cj = Math.round((pad.z + half) / cell)
      let lo = Infinity, hi = -Infinity
      for (let dj = -reach; dj <= reach; dj++) for (let di = -reach; di <= reach; di++) {
        if (Math.hypot(di, dj) * cell > SPAWN_FLAT_RADIUS) continue
        const y = heights[wrap(cj + dj) * n + wrap(ci + di)]
        lo = Math.min(lo, y); hi = Math.max(hi, y)
      }
      expect(hi - lo).toBeLessThan(1)
      padY = Math.min(padY, lo)
    }

    // Ground above the valley, outside the horn's own disc (it has its own road).
    const { volcano } = a.layout
    let above = 0, standable = 0
    for (let j = 1; j < n - 1; j++) for (let i = 1; i < n - 1; i++) {
      const y = heights[j * n + i]
      if (y < padY + 15) continue
      const x = i * cell - half, z = j * cell - half
      if (Math.hypot(x - volcano.x, z - volcano.z) < volcano.radius * 1.15) continue
      above++
      const gx = (heights[j * n + i + 1] - heights[j * n + i - 1]) / (2 * cell)
      const gz = (heights[(j + 1) * n + i] - heights[(j - 1) * n + i]) / (2 * cell)
      if (Math.hypot(gx, gz) <= STANDABLE) standable++
    }
    expect(above).toBeGreaterThan(0)
    expect(standable / above).toBeGreaterThan(STANDABLE_FLOOR)

    const cirques = a.alpineLandforms?.cirques ?? []
    expect(cirques.length).toBeGreaterThan(0)
    for (const c of cirques) {
      expect(Math.abs(c.x)).toBeLessThanOrEqual(half)
      expect(Math.abs(c.z)).toBeLessThanOrEqual(half)
      expect(c.radius).toBeGreaterThan(0)
      expect(Number.isFinite(c.floorY)).toBe(true)
    }
  })
})
