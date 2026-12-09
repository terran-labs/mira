import { describe, expect, it } from 'vitest'
import {
  BENTHIC_HEADROOM, BENTHIC_KIND, BENTHIC_STRIDE, MIN_BENTHIC_DEPTH, benthicSolid, buildBenthicLayout,
} from '../../src/world/terrain/benthic'
import { REEF_KIND_HEIGHT } from '../../src/world/terrain/reefShapes'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'
import { waterPlantWake } from '../../shared/previewParams'
// Issue 465's preview on, as the beta has it: what these hold is its behaviour.
waterPlantWake.value = 1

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

    // Bugs this catches: a spire, arch or tall coral with no collider (driven straight
    // through, #145), a collider where nothing is drawn, and a formation breaching the sea.
    let solid = 0
    let sawCoral = false
    let sawSpire = false
    let sawArch = false
    for (let i = 0; i < count; i++) {
      const y = a.instances[i * BENTHIC_STRIDE + 1]
      const scale = a.instances[i * BENTHIC_STRIDE + 3]
      const kind = a.instances[i * BENTHIC_STRIDE + 5]
      expect(Number.isFinite(y) && Number.isFinite(scale)).toBe(true)
      expect(-y).toBeGreaterThanOrEqual(MIN_BENTHIC_DEPTH - 1e-4)
      expect(REEF_KIND_HEIGHT[kind] * scale).toBeLessThanOrEqual(-y - BENTHIC_HEADROOM + 1e-4)
      if (benthicSolid(kind, scale)) {
        const c = a.colliders[solid++]
        expect(c).toMatchObject({ index: i, kind })
        expect([Math.fround(c.x), Math.fround(c.z)]).toEqual([a.instances[i * BENTHIC_STRIDE], a.instances[i * BENTHIC_STRIDE + 2]])
        expect(Math.fround(c.scale)).toBe(scale)
        expect(Math.fround(c.girth)).toBe(a.instances[i * BENTHIC_STRIDE + 6])
      }
      if (kind >= BENTHIC_KIND.tableCoral) sawCoral = true
      if (kind === BENTHIC_KIND.rockSpire) sawSpire = true
      if (kind === BENTHIC_KIND.coralArch) sawArch = true
    }
    expect(a.colliders.length).toBe(solid)
    expect(sawCoral).toBe(true)
    expect(sawSpire).toBe(true)
    expect(sawArch).toBe(true)
    expect(benthicSolid(BENTHIC_KIND.rockSpire, 0.5) && benthicSolid(BENTHIC_KIND.coralArch, 0.9) && benthicSolid(BENTHIC_KIND.tubeCoral, 1.6)).toBe(true)

    const half = buildBenthicLayout(arch, 0, 0.35)
    expect(half.instances.length).toBeLessThan(a.instances.length)

    // Biome differentiation: Swamp/Mire highlights anemones & hydro chimneys; Tropical Archipelago has diverse coral flora.
    applyPlanet('swamp', 9)
    const swamp = sharedTerrain(9, currentTerrainSettings())
    const swampOut = buildBenthicLayout(swamp, 0, 1)
    expect(swampOut.look).toBe(8)
    const swampKinds = new Set<number>()
    for (let i = 0; i < swampOut.instances.length; i += BENTHIC_STRIDE) swampKinds.add(swampOut.instances[i + 5])
    expect(swampKinds.has(BENTHIC_KIND.anemoneCrown)).toBe(true)
    expect(swampKinds.has(BENTHIC_KIND.hydroChimney)).toBe(true)

    applyPlanet('volcanic', 1)
  })

  it('grows no mushrooms under water (#186)', () => {
    for (const [planet, seed] of [['archipelago', 17], ['swamp', 9]] as const) {
      applyPlanet(planet, seed)
      const out = buildBenthicLayout(sharedTerrain(seed, currentTerrainSettings()), 0, 1)
      for (let i = 0; i < out.instances.length; i += BENTHIC_STRIDE) {
        expect(out.instances[i + 5], `${planet} formation ${i / BENTHIC_STRIDE}`).not.toBe(BENTHIC_KIND.seaMushroom)
      }
    }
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
