import { describe, expect, it } from 'vitest'
import {
  BENTHIC_KIND, BENTHIC_STRIDE, MAX_BENTHIC_COLLIDERS, MIN_BENTHIC_DEPTH, buildBenthicLayout,
} from '../../src/world/terrain/benthic'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

describe('deep-seafloor benthic rock spires and coral formations', () => {
  it('places deterministic rock spires and coral groves only in deep ocean water', () => {
    applyPlanet('archipelago', 17)
    const arch = sharedTerrain(17, currentTerrainSettings())
    const a = buildBenthicLayout(arch, 0, 1)
    const b = buildBenthicLayout(arch, 0, 1)
    expect(a.instances).toEqual(b.instances)
    expect(a.colliders).toEqual(b.colliders)

    const count = a.instances.length / BENTHIC_STRIDE
    expect(count).toBeGreaterThan(80)
    expect(a.colliders.length).toBeGreaterThan(2)
    expect(a.colliders.length).toBeLessThanOrEqual(MAX_BENTHIC_COLLIDERS)

    let sawCoral = false
    let sawSpire = false
    for (let i = 0; i < count; i++) {
      const y = a.instances[i * BENTHIC_STRIDE + 1]
      const scale = a.instances[i * BENTHIC_STRIDE + 3]
      const kind = a.instances[i * BENTHIC_STRIDE + 5]
      expect(Number.isFinite(y) && Number.isFinite(scale)).toBe(true)
      expect(-y).toBeGreaterThanOrEqual(MIN_BENTHIC_DEPTH - 1e-4)
      if (kind >= BENTHIC_KIND.tableCoral) sawCoral = true
      if (kind === BENTHIC_KIND.rockSpire) sawSpire = true
    }
    expect(sawCoral).toBe(true)
    expect(sawSpire).toBe(true)

    const half = buildBenthicLayout(arch, 0, 0.35)
    expect(half.instances.length).toBeLessThan(a.instances.length)
    applyPlanet('volcanic', 1)
  })

  it('produces zero formations on dry Moon and omits tropical corals on frozen Ice Moon', () => {
    applyPlanet('moon', 3)
    const moon = sharedTerrain(3, currentTerrainSettings())
    const dryOut = buildBenthicLayout(moon, 0, 1)
    expect(dryOut.instances.length).toBe(0)
    expect(dryOut.colliders.length).toBe(0)

    applyPlanet('ice', 5)
    const ice = sharedTerrain(5, currentTerrainSettings())
    const iceOut = buildBenthicLayout(ice, 0, 1)
    const count = iceOut.instances.length / BENTHIC_STRIDE
    expect(count).toBeGreaterThan(20)
    for (let i = 0; i < count; i++) {
      const kind = iceOut.instances[i * BENTHIC_STRIDE + 5]
      expect(kind).toBeLessThan(BENTHIC_KIND.tableCoral)
    }
    applyPlanet('volcanic', 1)
  })
})
