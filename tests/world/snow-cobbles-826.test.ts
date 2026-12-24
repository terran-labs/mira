/**
 * Issue #826: Alpine forest-floor cobbles (`forestFloor: 'stone'`) must not appear as bare dark
 * discs on snow above the snow line, and the ground-cover material shares the terrain's outdoor
 * night floor (`outdoorMinimum`) without adding any sampled texture.
 */
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { GroundCover, zoneFloorField, type ZoneFloor } from '../../src/world/terrain/groundcover'
import { sharedTerrain } from './sharedTerrain'
import { validateShaderMesh } from '../lib/shaderScope'

interface BatchView {
  shown: boolean
  drawn: number
  originArr: Float32Array
  paramArr: Float32Array
  mesh: THREE.Mesh
}
interface LayerView {
  spec: { forestFloor?: string }
  allBatches: BatchView[]
}

const saved = params.snapshot('all')
afterEach(() => {
  params.applySnapshot(saved)
  applyPlanet('volcanic', 1)
})

describe('#826 Alpine snow cobbles and shared ground-cover night floor', () => {
  it('plants zero forest-floor cobbles on Alpine snow cover and compiles a valid shader with outdoor night floor', () => {
    applyPlanet('alpine', 894493)
    for (const [k, v] of Object.entries(ALPINE_SIERRA_SETTINGS)) params.set(k, v)
    const data = sharedTerrain(894493, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const field = zoneFloorField(data, (x, z) => sampler.heightAt(x, z), false, (x, z, n) => sampler.heightAndNormalAt(x, z, n))
    const zf: ZoneFloor = { share: 0, tundra: 0, scour: 0, lee: 0, snowFree: 1 }

    // Owner pass coordinates (120.5, 254.5, -307.9) sit in solid snow cover.
    field(120.5, -307.9, zf)
    expect(zf.snowFree).toBe(0)

    const camera = new THREE.PerspectiveCamera()
    camera.position.set(120.5, 255.6, -307.9)
    const scene = new THREE.Scene()
    const cover = new GroundCover(scene, sampler, camera, () => 1, null, undefined, false)
    try {
      cover.setLevel(4)
      cover.sliceMs = Infinity
      cover.update(0.016)
      const layers = (cover as unknown as { layers: LayerView[]; material: THREE.MeshStandardNodeMaterial[] }).layers
      const stoneLayer = layers.find((l) => l.spec.forestFloor === 'stone')
      expect(stoneLayer).toBeDefined()

      // Every planted stone cell must sit on snow-free ground (snowFree > 0.05).
      let snowStones = 0
      for (const b of stoneLayer!.allBatches) {
        if (!b.shown) continue
        for (let i = 0; i < b.drawn; i++) {
          const sc = b.paramArr[i * 4 + 1]
          if (!(sc > 0.001)) continue
          const ox = b.originArr[i * 3]
          const oz = b.originArr[i * 3 + 2]
          field(ox, oz, zf)
          if (zf.snowFree <= 0.05) snowStones++
        }
      }
      expect(snowStones).toBe(0)

      // Stone layers keep their own material and plants theirs, and both compile cleanly under shader
      // scope validation. Since #1035 both carry the shared outdoorMinimum night floor; the `:nf` key
      // and row flag still tell the two apart.
      const mats = (cover as unknown as { material: THREE.MeshStandardNodeMaterial[] }).material
      const stoneMats = mats.filter((m) => Boolean(m.userData.nightFloor))
      const plantMats = mats.filter((m) => !m.userData.nightFloor)
      expect(stoneMats.length).toBeGreaterThan(0)
      expect(plantMats.length).toBeGreaterThan(0)
      for (const m of stoneMats) expect(m.customProgramCacheKey()).toContain(':nf')
      for (const m of plantMats) expect(m.customProgramCacheKey()).not.toContain(':nf')
      const stoneMesh = stoneLayer!.allBatches[0]?.mesh
      const grassLayer = layers.find((l) => l.spec.forestFloor !== 'stone')
      expect(stoneMesh).toBeDefined()
      expect(validateShaderMesh(stoneMesh)).toEqual([])
      expect(validateShaderMesh(grassLayer!.allBatches[0].mesh)).toEqual([])
    } finally {
      cover.dispose()
    }
  })

  it('scopes MergedCover nightFloor row flags strictly to stone batches', () => {
    applyPlanet('alpine', 894493)
    for (const [k, v] of Object.entries(ALPINE_SIERRA_SETTINGS)) params.set(k, v)
    const data = sharedTerrain(894493, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(0, 20, 0)
    const scene = new THREE.Scene()
    const cover = new GroundCover(scene, sampler, camera, () => 1, null, undefined, true)
    try {
      cover.setLevel(4)
      const merged = cover.mergedDraw as unknown as { nightFloor: Uint8Array; mesh: THREE.Mesh } | null
      expect(merged).not.toBeNull()
      const layers = (cover as unknown as { layers: LayerView[] }).layers
      let idx = 0
      let stoneBatches = 0
      let plantBatches = 0
      for (const layer of layers) {
        if ((layer as unknown as { kind: string }).kind === 'motes') continue
        const want = layer.spec.forestFloor === 'stone' ? 1 : 0
        for (let b = 0; b < layer.allBatches.length; b++) {
          expect(merged!.nightFloor[idx++]).toBe(want)
          if (want) stoneBatches++; else plantBatches++
        }
      }
      expect(stoneBatches).toBeGreaterThan(0)
      expect(plantBatches).toBeGreaterThan(0)
      expect(validateShaderMesh(merged!.mesh)).toEqual([])
    } finally {
      cover.dispose()
    }
  })

  it('also keeps Alpine rev 0 shelf-snow slopes free of bare forest-floor cobbles', () => {
    applyPlanet('alpine', 894493)
    const data = sharedTerrain(894493, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(126.0, 255.6, -303.6)
    const scene = new THREE.Scene()
    const cover = new GroundCover(scene, sampler, camera, () => 1, null, undefined, false)
    try {
      cover.setLevel(4)
      cover.sliceMs = Infinity
      cover.update(0.016)
      const layers = (cover as unknown as { layers: LayerView[] }).layers
      const stoneLayer = layers.find((l) => l.spec.forestFloor === 'stone')
      expect(stoneLayer).toBeDefined()
      let nearSnowStones = 0
      for (const b of stoneLayer!.allBatches) {
        if (!b.shown) continue
        for (let i = 0; i < b.drawn; i++) {
          const sc = b.paramArr[i * 4 + 1]
          if (!(sc > 0.001)) continue
          const ox = b.originArr[i * 3]
          const oz = b.originArr[i * 3 + 2]
          if (Math.hypot(ox - 120.5, oz - (-307.9)) < 25) nearSnowStones++
        }
      }
      expect(nearSnowStones).toBe(0)
    } finally {
      cover.dispose()
    }
  })
})
