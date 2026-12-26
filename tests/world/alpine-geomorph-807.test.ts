/**
 * Alpine geomorphology (#807). Fresh revision 2 worlds opt in at creation.
 *  - Off (the default on every channel), an Alpine world's ground is exactly what it was. (Saved
 *    worlds and players moving under their vehicles.)
 *  - On, the ground is finite, the tile's wrap seam is exact, and the same seed makes the same
 *    ground twice. (A seam step, NaN collisions, two players on different ground.)
 *  - On, the arrival pad's flat is untouched. (A player spawning into rock.)
 */
import { afterAll, describe, expect, it } from 'vitest'
import { alpineGeomorph } from '../../shared/previewParams'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, shapePass, SPAWN_FLAT_RADIUS, terrainChecksum } from '../../src/world/terrain/generate'
import { alpineGeomorphPass } from '../../src/world/terrain/alpineGeo/pass'

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

function alpine(seed: number, geomorph: number) {
  applyPlanet('alpine', seed, { nameSeed: 0, fresh: true })
  return { ...currentTerrainSettings(), alpineGeomorph: geomorph }
}

describe('Alpine geomorphology (#807)', () => {
  it('enables erosion on a fresh Sierra world and keeps missing save values off', () => {
    expect(alpineGeomorph.def.default).toBe(0)
    applyPlanet('alpine', 4, { nameSeed: 0, fresh: true })
    expect(currentTerrainSettings()).toMatchObject({ alpineRevision: 2, alpineGeomorph: 1 })
    applyPlanet('alpine', 4, { nameSeed: 0 })
    expect(currentTerrainSettings().alpineGeomorph).toBe(0)
  })

  it('leaves the ground unchanged when off', () => {
    const settings = alpine(4, 0)
    const withPass = generateTerrain(4, settings, { passes: [shapePass, alpineGeomorphPass] })
    const without = generateTerrain(4, settings, { passes: [shapePass] })
    expect(terrainChecksum(withPass)).toBe(terrainChecksum(without))
  })

  it.each([4, 7])('seed %i: finite, seamless, repeatable and clear of the pad', seed => {
    const settings = alpine(seed, 1)
    const a = generateTerrain(seed, settings, { passes: [shapePass, alpineGeomorphPass] })
    const b = generateTerrain(seed, settings, { passes: [shapePass, alpineGeomorphPass] })
    const plain = generateTerrain(seed, settings, { passes: [shapePass] })
    const { heights, resolution: n, cell, size } = a
    expect(terrainChecksum(a)).toBe(terrainChecksum(b))
    expect(terrainChecksum(a)).not.toBe(terrainChecksum(plain))
    for (let k = 0; k < heights.length; k++) if (!Number.isFinite(heights[k])) throw new Error(`non-finite height at ${k}`)
    for (let i = 0; i < n; i++) {
      expect(heights[i * n + n - 1]).toBe(heights[i * n])
      expect(heights[(n - 1) * n + i]).toBe(heights[i])
    }
    const half = size / 2
    for (const pad of a.layout.spawns) {
      const reach = Math.ceil(SPAWN_FLAT_RADIUS / cell) + 1
      const ci = Math.round((pad.x + half) / cell), cj = Math.round((pad.z + half) / cell)
      for (let dj = -reach; dj <= reach; dj++) for (let di = -reach; di <= reach; di++) {
        const i = ((ci + di) % (n - 1) + (n - 1)) % (n - 1), j = ((cj + dj) % (n - 1) + (n - 1)) % (n - 1)
        expect(heights[j * n + i]).toBe(plain.heights[j * n + i])
      }
    }
  })

  // Updated for #1157 steep-pit grading inside alpineGeomorph (pre-Sierra rev 0/1 and relief 0..3 stay unchanged).
  it.each([
    [4, 2603973941],
    [7, 3975833640],
    [373048, 2617344261],
  ] as const)('seed %i: bit-for-bit deterministic heightfield checksum matches #807+#1157 baseline', (seed, expected) => {
    const settings = alpine(seed, 1)
    const data = generateTerrain(seed, settings, { passes: [shapePass, alpineGeomorphPass] })
    expect(terrainChecksum(data)).toBe(expected)
  })
})
