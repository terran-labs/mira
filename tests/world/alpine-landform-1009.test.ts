/**
 * The glaciated Alpine range (#1009), the mountains of every revision 2 world.
 *  - An old link opens the same mountains as a new world, whatever it says of the setting that once
 *    chose between them. (Two players on different ground; a link that opens the old needles.)
 *  - The ground is finite, the tile's wrap seam is exact, and the same seed makes the same ground
 *    twice. (NaN collisions, a seam step, two players on different ground.)
 *  - Each arrival pad's flat is level. (A player spawning on a slope or into rock.)
 *  - A good share of the ground above the valley can be stood on by a Buggy. (The owner,
 *    24 December 2026: "generally too steep everywhere". The old ground measured 4%; this mode
 *    measures 46% to 73% across its looks, and the floor here is far below all of them so that
 *    tuning the look never trips it.)
 *  - Every cirque it reports lies inside the world with a finite floor. (A lane dressing or routing
 *    to a landform that is not there.)
 *  - No cliff piece stands clear of its mountain. (Pillars of rock on a dome, seen from the pad: a
 *    piece 60 m wide was set to the height of a summit a few metres wide.)
 */
import { afterAll, describe, expect, it } from 'vitest'
import { applyPlanet, applyWorldLink } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, shapePass, SPAWN_FLAT_RADIUS, terrainChecksum } from '../../src/world/terrain/generate'
import { alpineGlaciatedPass, glaciatedRange } from '../../src/world/terrain/alpineGeo/landformPass'
import { composeBands } from '../../src/world/terrain/alpineCliffs/bands'
import { plantAlpineOutcroppings } from '../../src/world/terrain/outcropRecipes'
import { HeightSampler } from '../../src/world/terrain/sampler'

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

function glaciated(seed: number) {
  applyPlanet('alpine', seed, { nameSeed: 0, fresh: true })
  return currentTerrainSettings()
}

/** The slope a Buggy stands and climbs on without sliding, as the landform report uses. */
const STANDABLE = Math.tan(14 * Math.PI / 180)
/** Far below every look's measured share (46% to 73%), far above the old ground's 4%. */
const STANDABLE_FLOOR = 0.2

describe('Glaciated Alpine range (#1009)', () => {
  it('is what an old link opens, and what no other world does', () => {
    const fresh = glaciated(349433)
    expect(glaciatedRange(fresh)).toBe(true)
    for (const old of ['', ',terrain.alpineGeomorph=0', ',terrain.alpineGeomorph=1']) {
      applyPlanet('volcanic', 1, { nameSeed: 0 })
      expect(applyWorldLink(`alpine.349433~terrain.alpineRevision=2${old}`)).not.toBeNull()
      const { kind, alpineSummit, alpineHorn, alpineRock, ...opened } = currentTerrainSettings()
      expect(glaciatedRange({ ...opened, kind })).toBe(true)
      expect({ kind, alpineSummit, alpineHorn, alpineRock }).toEqual({
        kind: fresh.kind, alpineSummit: fresh.alpineSummit, alpineHorn: fresh.alpineHorn, alpineRock: fresh.alpineRock,
      })
    }
    expect(glaciatedRange({ ...fresh, alpineRevision: 1 })).toBe(false)
    applyPlanet('volcanic', 1, { nameSeed: 0 })
    expect(glaciatedRange(currentTerrainSettings())).toBe(false)
  })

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

  it('seed 349433: every cliff piece has the mountain behind it', () => {
    const data = generateTerrain(349433, glaciated(349433))
    const sampler = new HeightSampler(data)
    const pieces = composeBands(sampler, plantAlpineOutcroppings(data, sampler))
    expect(pieces.length).toBeGreaterThan(0)
    for (const p of pieces) {
      const nx = Math.sin(p.yaw), nz = Math.cos(p.yaw), back = p.sz * 1.1
      // The middle of three spots along its back, so one gully behind it is not a fault. The older
      // rule stood 44 of 115 pieces here over 15 m clear, the worst 88 m.
      const behind = [-0.6, 0, 0.6].map(k => sampler.heightAt(p.x - nx * back + nz * p.sx * k, p.z - nz * back - nx * p.sx * k)).sort((a, b) => a - b)[1]
      expect(p.topY - behind, `piece at ${p.x.toFixed(0)}, ${p.z.toFixed(0)}`).toBeLessThan(20)
    }
  })
})
