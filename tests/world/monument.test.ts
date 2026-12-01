import { describe, expect, it } from 'vitest'
import { SPAWN_BLEND_RADIUS, defaultPasses, generateTerrain, terrainChecksum } from '../../src/world/terrain/generate'
import { TREE_STRIDE } from '../../src/world/terrain/forest'
import { monumentForceAt } from '../../src/world/terrain/monumentLayout'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { wrapDelta } from '../../shared/wrap'
import { sharedTerrain } from './sharedTerrain'

describe('seed-driven procedural biome monuments', () => {
  it('places one deterministic monument on every biome recipe clear of spawns, roads, and sea', () => {
    for (const planet of PLANETS) {
      applyPlanet(planet.id, 17)
      const settings17 = currentTerrainSettings()
      const a = sharedTerrain(17, settings17)
      const b = sharedTerrain(17, settings17)
      const c = sharedTerrain(888, settings17)
      const m = a.monument!
      expect(m).toBeTruthy()
      expect(m).toEqual(b.monument)
      expect(m.kind).toBe(settings17.look)
      if (!a.settings.dry) expect(m.y).toBeGreaterThan(0.5)
      for (const pad of a.layout.spawns) {
        const d = Math.hypot(wrapDelta(m.x, pad.x, a.size), wrapDelta(m.z, pad.z, a.size))
        expect(d).toBeGreaterThan(SPAWN_BLEND_RADIUS)
      }
      // Changing the world seed generates a new landmark placement and seed variant.
      expect(c.monument).toBeTruthy()
      expect(
        c.monument!.x !== m.x || c.monument!.z !== m.z || c.monument!.seed !== m.seed,
      ).toBe(true)
    }
    applyPlanet('volcanic', 1)
  })

  it('does not alter heightfield determinism and clears trees from the monument footprint', () => {
    applyPlanet('alpine', 5)
    const settings = currentTerrainSettings()
    const full = generateTerrain(5, settings)
    const withoutMonument = generateTerrain(5, settings, {
      passes: defaultPasses().filter(p => p.name !== 'monument'),
    })
    expect(withoutMonument.monument).toBeNull()
    expect(terrainChecksum(full)).toBe(terrainChecksum(withoutMonument))

    const m = full.monument!
    expect(m).toBeTruthy()
    for (let i = 0; i < full.trees.length; i += TREE_STRIDE) {
      const dx = wrapDelta(full.trees[i], m.x, full.size)
      const dz = wrapDelta(full.trees[i + 2], m.z, full.size)
      expect(Math.hypot(dx, dz)).toBeGreaterThanOrEqual(m.radius + 5.9)
    }
    applyPlanet('volcanic', 1)
  })

  it('produces a gentle bounded resonance force inside the monument aperture and zero far away', () => {
    applyPlanet('obsidian', 11)
    const d = sharedTerrain(11, currentTerrainSettings())
    const m = d.monument!
    const out = { x: 0, y: 0, z: 0 }
    expect(monumentForceAt(d, 10, m.x, m.y + 2, m.z, out, 1)).toBe(true)
    expect(out.y).toBeGreaterThan(1)
    expect(out.y).toBeLessThanOrEqual(9.5)
    expect([out.x, out.y, out.z].every(Number.isFinite)).toBe(true)

    const off = { x: 0, y: 0, z: 0 }
    expect(monumentForceAt(d, 10, m.x + m.radius + 25, m.y + 2, m.z, off, 1)).toBe(false)
    expect(off).toEqual({ x: 0, y: 0, z: 0 })

    const muted = { x: 0, y: 0, z: 0 }
    expect(monumentForceAt(d, 10, m.x, m.y + 2, m.z, muted, 0)).toBe(false)
    applyPlanet('volcanic', 1)
  })
})
