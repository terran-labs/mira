import * as THREE from 'three/webgpu'
import { afterEach, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { terrainCavityAO } from '../../shared/previewParams'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { FLORA, type LayerSpec } from '../../src/world/terrain/flora'
import type { TerrainData } from '../../src/world/terrain/generate'
import { GroundCover, coverRockThreshold } from '../../src/world/terrain/groundcover'
import { inlandWaterFor, terrainBlendWidth } from '../../src/world/terrain/material'
import { zoneTalusAmount, zoneTint } from '../../src/world/terrain/elevationZonesShader'
import { pbrRocksActive } from '../../src/world/terrain/pbrTerrainPacks'
import { terrainRockField, type RockField } from '../../src/world/terrain/rockCover'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

interface PlantedLayer {
  spec: LayerSpec
  activeCount: number
  activeSlots: Int32Array
  slotOrigin: Float32Array
}

const saved = params.snapshot('all')
afterEach(() => {
  params.applySnapshot(saved)
  snapSeaLevel()
})

/** The middle of the 64 m square with the most dry, gentle, roadless ground of both kinds: rock and soil. */
function whereRockMeetsSoil(data: TerrainData, rock: RockField, sea: number): { x: number; z: number; both: number } {
  const n = data.resolution - 1, box = 64, across = Math.floor(data.size / box), normal = new THREE.Vector3()
  const sampler = new HeightSampler(data), rocky = new Uint32Array(across * across), soil = new Uint32Array(across * across)
  for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) {
    if (data.roadDist[iz * data.resolution + ix] < 12) continue
    const x = (ix + 0.4) * data.cell - data.size / 2, z = (iz + 0.4) * data.cell - data.size / 2
    const y = sampler.heightAndNormalAt(x, z, normal)
    // As steep as the planter goes on worlds other than the Sierra.
    if (y < sea + 3 || normal.y < 0.84) continue
    const bin = Math.floor((z + data.size / 2) / box) * across + Math.floor((x + data.size / 2) / box)
    const share = rock(x, y, z, sea)
    if (share >= coverRockThreshold.value) rocky[bin]++
    else if (share < 0.1) soil[bin]++
  }
  let best = 0
  for (let i = 1; i < rocky.length; i++) if (Math.min(rocky[i], soil[i]) > Math.min(rocky[best], soil[best])) best = i
  const at = (k: number) => (k + 0.5) * box - data.size / 2
  return { x: at(best % across), z: at(Math.floor(best / across)), both: Math.min(rocky[best], soil[best]) }
}

const SIERRA = Object.entries(ALPINE_SIERRA_SETTINGS)
const worlds: { name: string; id: string; settings: [string, number][] }[] = [
  // Every world that grows something; ice, the moon and Mars are bare.
  ...PLANETS.filter(({ values }) => FLORA[values['terrain.look'] as number].layers(100).length).map(({ id }) => ({ name: id, id, settings: [] as [string, number][] })),
  ...[1, 3].map(relief => ({
    name: `alpine, saved relief ${relief}`, id: 'alpine',
    settings: [['terrain.alpineAscent', 1], ['terrain.alpineRelief', relief]] as [string, number][],
  })),
  { name: 'alpine Sierra', id: 'alpine', settings: [...SIERRA, ['terrain.pbrRocks', 1]] },
  { name: 'alpine Sierra without its texture pack', id: 'alpine', settings: [...SIERRA, ['terrain.pbrRocks', 0]] },
]

it.each(worlds)('grass and flowers never grow out of ground drawn as rock: $name', ({ id, settings }) => {
  const seed = 853714
  applyPlanet(id, seed)
  for (const [key, value] of settings) params.set(key, value)
  snapSeaLevel()
  const sea = seaLevel()
  // The Sierra's height bands and lakes need its own grid; elsewhere a coarser world has the same rock rule.
  const sierra = settings.length > 2
  const terrain = currentTerrainSettings()
  const data = sharedTerrain(seed, terrain, sierra ? undefined : { resolution: 257 })
  const rock = terrainRockField(data, {
    pbr: pbrRocksActive(), blend: terrainBlendWidth.value, cavityOn: terrainCavityAO.value > 0.5,
    useF16: false, shift: { x: 0, y: 0 }, lakes: inlandWaterFor(data, sea, worldSeaKind.value),
    talus: zoneTalusAmount.value * (0.5 + 0.5 * zoneTint.value),
  })
  const spot = whereRockMeetsSoil(data, rock, sea)
  expect(spot.both, 'the world has a place to test').toBeGreaterThan(0)
  const sampler = new HeightSampler(data), camera = new THREE.PerspectiveCamera()
  camera.position.set(spot.x, sampler.heightAt(spot.x, spot.z) + 2, spot.z)
  const cover = new GroundCover(new THREE.Scene(), sampler, camera, () => 1, null, undefined, false)
  try {
    cover.setLevel(3)
    cover.sliceMs = Infinity
    cover.update()
    const { layers } = cover as unknown as { layers: PlantedLayer[] }
    let plants = 0, onRock = 0
    for (const { spec, activeSlots, activeCount, slotOrigin } of layers) {
      if (spec.motes || spec.growsOnRock) continue
      plants += activeCount
      for (let i = 0; i < activeCount; i++) {
        const j = activeSlots[i] * 3
        if (rock(slotOrigin[j], slotOrigin[j + 1], slotOrigin[j + 2], sea) >= coverRockThreshold.value) onRock++
      }
    }
    expect(plants).toBeGreaterThan(0)
    expect(onRock, `of ${plants} plants`).toBe(0)
  } finally {
    cover.dispose()
  }
})
