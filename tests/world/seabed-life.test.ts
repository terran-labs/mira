import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { presetFor, type QualityLevel } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { SeabedLife, buildSeabedLifeLayout } from '../../src/world/terrain/SeabedLife'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { waterSeabedLife, waterSunPath } from '../../src/world/water/params'
import { sharedTerrain } from './sharedTerrain'

afterEach(() => {
  applyPlanet('volcanic', 1)
  params.set(waterSeabedLife.def.id, waterSeabedLife.def.default)
  params.set(waterSunPath.def.id, waterSunPath.def.default)
})

describe('shallow seabed life and quality gating (#20)', () => {
  it('places shallow cobbles, seagrass, and submerged fish shoals on water worlds', () => {
    for (const biome of ['archipelago', 'alpine'] as const) {
      applyPlanet(biome, 1)
      const data = sharedTerrain(1, currentTerrainSettings())
      const s = new HeightSampler(data)
      const sea = 0
      const a = buildSeabedLifeLayout(data, sea, 1, false)
      const b = buildSeabedLifeLayout(data, sea, 1, false)
      expect(a).toEqual(b)
      expect(a.cobbles.length).toBeGreaterThan(20)
      expect(a.grass.length).toBeGreaterThan(30)
      expect(a.fish.length).toBeGreaterThan(20)

      const n = new THREE.Vector3()
      for (const c of a.cobbles) {
        const depth = sea - c.y
        expect(depth).toBeGreaterThanOrEqual(1.1 - 1e-4)
        expect(depth).toBeLessThanOrEqual(9.5 + 1e-4)
        expect(c.scaleY * 0.42).toBeLessThan(0.55)
      }
      for (const g of a.grass) {
        const depth = sea - g.y
        expect(depth).toBeGreaterThanOrEqual(0.8 - 1e-4)
        expect(depth).toBeLessThanOrEqual(16 + 1e-4)
        expect(1 - s.normalAt(g.x, g.z, n).y).toBeLessThan(0.45)
      }
      for (const f of a.fish) {
        expect(f.cy + f.bobAmp).toBeLessThanOrEqual(sea - 0.5)
        expect(Number.isFinite(f.radius) && f.radius > 1).toBe(true)
      }
    }
  })

  it('produces zero seabed life on dry, lava-sea, or frozen-sea worlds', () => {
    applyPlanet('moon', 1)
    const moon = sharedTerrain(1, currentTerrainSettings())
    expect(buildSeabedLifeLayout(moon, 0, 1, false)).toEqual({ cobbles: [], grass: [], fish: [] })

    applyPlanet('volcanic', 1)
    const volcanic = sharedTerrain(1, currentTerrainSettings())
    expect(buildSeabedLifeLayout(volcanic, 0, 0, false)).toEqual({ cobbles: [], grass: [], fish: [] })

    applyPlanet('ice', 1)
    const ice = sharedTerrain(1, currentTerrainSettings())
    expect(buildSeabedLifeLayout(ice, 0, 1, true)).toEqual({ cobbles: [], grass: [], fish: [] })
  })

  it('hides meshes completely at Minimal/Low presets and scales monotonically across levels', () => {
    for (const id of ['water.sunPath', 'water.seabedLife']) {
      for (let level = 1; level <= 5; level++) {
        expect(Number(presetFor(level as QualityLevel)[id])).toBeGreaterThanOrEqual(
          Number(presetFor((level - 1) as QualityLevel)[id]),
        )
      }
    }
    expect(presetFor(0)['water.seabedLife']).toBe(0)
    expect(presetFor(1)['water.seabedLife']).toBe(0)
    expect(Number(presetFor(2)['water.seabedLife'])).toBeGreaterThan(0)

    applyPlanet('archipelago', 1)
    const data = sharedTerrain(1, currentTerrainSettings())
    const scene = new THREE.Scene()
    const life = new SeabedLife(scene, new HeightSampler(data))
    const group = scene.getObjectByName('seabed-life')!
    expect(group).toBeTruthy()
    expect(group.visible).toBe(true)

    params.set('water.seabedLife', 0)
    life.update()
    expect(group.visible).toBe(false)

    params.set('water.seabedLife', 1)
    life.update()
    expect(group.visible).toBe(true)
    life.dispose()
  })
})
