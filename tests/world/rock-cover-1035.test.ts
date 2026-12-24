import * as THREE from 'three/webgpu'
import { afterEach, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { terrainCavityAO } from '../../shared/previewParams'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import type { LayerSpec } from '../../src/world/terrain/flora'
import { GroundCover, coverRockThreshold } from '../../src/world/terrain/groundcover'
import { inlandWaterFor, terrainBlendWidth } from '../../src/world/terrain/material'
import { pbrRocksActive } from '../../src/world/terrain/pbrTerrainPacks'
import { terrainRockField } from '../../src/world/terrain/rockCover'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

interface PlantedLayer {
  spec: LayerSpec
  activeCount: number
  activeSlots: Int32Array
  slotOrigin: Float32Array
  slotGround: Float32Array
}

const saved = params.snapshot('all')
afterEach(() => {
  params.applySnapshot(saved)
  snapSeaLevel()
})

const worlds = [
  ...PLANETS.map(({ id }) => ({ id, relief: 0, pbr: false })),
  ...[1, 3, 4].map(relief => ({ id: 'alpine', relief, pbr: false })),
  { id: 'alpine', relief: 4, pbr: true },
]

it.each(worlds)('grass and flowers cannot grow through exposed rock on $id (relief $relief, PBR $pbr)', ({ id, relief, pbr }) => {
  const seed = 853714
  applyPlanet(id, seed)
  if (id === 'alpine') {
    if (relief) for (const [key, value] of Object.entries(ALPINE_SIERRA_SETTINGS)) params.set(key, value)
    params.set('terrain.alpineAscent', relief ? 1 : 0)
    params.set('terrain.alpineRelief', relief)
    params.set('terrain.pbrRocks', pbr ? 1 : 0)
  }
  snapSeaLevel()
  const sea = seaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings(), relief === 4 ? undefined : { resolution: 129 })
  const sampler = new HeightSampler(data)
  const rock = terrainRockField(data, {
    pbr: pbrRocksActive(), blend: terrainBlendWidth.value, cavityOn: terrainCavityAO.value > 0.5,
    useF16: false, shift: { x: 0, y: 0 }, lakes: inlandWaterFor(data, sea, worldSeaKind.value),
  })
  const camera = new THREE.PerspectiveCamera()
  const spawn = data.layout.spawns[0]
  camera.position.set(spawn.x, sampler.heightAt(spawn.x, spawn.z) + 2, spawn.z)
  if (relief === 4) camera.position.set(-577.4, 42.6, 884.5)
  const cover = new GroundCover(new THREE.Scene(), sampler, camera, () => 1, null, undefined, false)
  try {
    cover.setLevel(3)
    cover.sliceMs = Infinity
    cover.update()
    const { layers } = cover as unknown as { layers: PlantedLayer[] }
    let plants = 0, worst = 0
    for (const { spec, activeSlots, activeCount, slotOrigin, slotGround } of layers) {
      if (spec.motes || spec.growsOnRock || spec.forestFloor === 'stone' || spec.forestFloor === 'litter') continue
      plants += activeCount
      for (let i = 0; i < activeCount; i++) {
        const slot = activeSlots[i], j = slot * 3
        // Re-evaluate every root, including culled instances, without the planter's noise shortcuts.
        const weight = rock(slotOrigin[j], slotOrigin[j + 1], slotOrigin[j + 2], slotGround[slot * 4 + 1], sea)
        worst = Math.max(worst, weight)
      }
    }
    if (relief === 4) expect(plants).toBeGreaterThan(0)
    expect(worst).toBeLessThan(coverRockThreshold.value)
  } finally {
    cover.dispose()
  }
})
