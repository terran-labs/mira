import { afterAll, expect, it } from 'vitest'
import { canonicalNameSeed, canonicalSeed } from '../../shared/publicWorldIdentity'
import '../../src/world/terrain/settings'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { applyRealHoleOpenings, supportBelowAt } from '../../src/world/terrain/caves/realHoles'
import { insetRoofAt } from '../../src/world/terrain/terrainInsets'

// The actual Cyber sweep points where the guard lifted a falling car back onto
// an absent hill. Each tuple is x, previous chassis height + 0.25, z, next height.
const sweeps = [
  ['archipelago', 751482, 2, [
    [-135.92130, 63.34250, -522.46790, 62.92774],
    [-135.92044, 63.73785, -521.84467, 63.32772],
  ]],
  ['desert', 1, 2, [
    [-566.16443, 61.38182, 57.05860, 60.97542],
  ]],
  ['ares', 102488, 2, [
    [102.48740, 75.44440, -597.71619, 75.01871],
    [102.68733, 73.89845, -599.13489, 73.48155],
    [101.61336, 73.80214, -599.17377, 73.39465],
    [103.28160, 74.67916, -598.42609, 74.26145],
  ]],
] as const

afterAll(() => { applyPlanet('volcanic', 1) })

for (const [id, seed, index, points] of sweeps) {
  it(`lets the vehicle clear the cut rim on ${id} ${seed}`, () => {
    const identity = canonicalSeed(id) === seed ? { nameSeed: canonicalNameSeed(id) } : {}
    applyPlanet(id, seed, { fresh: true, resetWorld: true, ...identity })
    const data = generateTerrain(seed, currentTerrainSettings())
    sealSeam(data)
    applyRealHoleOpenings(data)
    const sampler = new HeightSampler(data)
    expect(data.caverns?.[index].realHole).toBe(true)
    // The camera samples both sides of the lip, sometimes in a neighbouring
    // image of the world. Distant plans must never hide a ledge or a roof.
    const [px, py, pz] = points[0]
    for (let dx = -48; dx <= 48; dx += 3) {
      const x = px + dx, z = pz - dx / 3, h = sampler.heightAt(x, z)
      const full = supportBelowAt(data, x + data.size, py, z, h)
      expect(supportBelowAt(data, x + data.size, py, z, h, true)).toEqual(full)
      const roof = insetRoofAt(data, x, z)
      expect(insetRoofAt(data, x, z, full.y)).toBe(roof - full.y > 1 ? roof : NaN)
    }
    for (const [x, ref, z, y] of points) {
      const h = sampler.heightAt(x, z)
      const support = supportBelowAt(data, x, ref, z, h)
      expect(support.y, `vehicle at ${x}, ${z}`).toBeLessThan(y)
      expect(support.kind).toBe('cave')
    }
  }, 30_000)
}
