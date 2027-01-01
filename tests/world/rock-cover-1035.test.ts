import * as THREE from 'three/webgpu'
import { afterEach, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { terrainCavityAO } from '../../shared/previewParams'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { FIRE_BANK_FLOW, FLORA, type LayerSpec } from '../../src/world/terrain/flora'
import type { TerrainData } from '../../src/world/terrain/generate'
import { GroundCover, coverRockThreshold, flowAt } from '../../src/world/terrain/groundcover'
import { inlandWaterFor, terrainBlendWidth } from '../../src/world/terrain/material'
import { zoneTalusAmount, zoneTint } from '../../src/world/terrain/elevationZonesShader'
import { pbrRocksActive } from '../../src/world/terrain/pbrTerrainPacks'
import { terrainRockField, type RockField } from '../../src/world/terrain/rockCover'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { wrapCoord } from '../../shared/wrap'
import { ROOT_SOIL } from '../../src/world/terrain/regionalGeology'
import { FIRE_DRAWN_SOIL, fireDrawnSoilAt, permitsRoot, volcanicSoilShareAt } from '../../src/world/terrain/surface'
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
    // Wild Fire groundcover needs a warm bank as well as drawn loam.
    else if (share < 0.1 && (data.settings.look !== 0 ||
      (flowAt(sampler, x, z, y - sea) > FIRE_BANK_FLOW && permitsRoot(sampler, x, z, y)))) soil[bin]++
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
  const options = {
    pbr: pbrRocksActive(), blend: terrainBlendWidth.value, cavityOn: terrainCavityAO.value > 0.5,
    useF16: false, shift: { x: 0, y: 0 }, lakes: inlandWaterFor(data, sea, worldSeaKind.value),
    talus: zoneTalusAmount.value * (0.5 + 0.5 * zoneTint.value),
  }
  // Plants with their own basalt rule still have to clear the cliffs.
  const rock = terrainRockField(data, options), cliff = terrainRockField(data, { ...options, basalt: false })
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
      const drawn = spec.ownRockRule ? cliff : rock
      for (let i = 0; i < activeCount; i++) {
        const j = activeSlots[i] * 3
        const x = slotOrigin[j], y = slotOrigin[j + 1], z = slotOrigin[j + 2]
        const bareGlass = data.settings.look === 0 && fireDrawnSoilAt(sampler, x, z, y) < FIRE_DRAWN_SOIL
        if (drawn(x, y, z, sea) >= coverRockThreshold.value || bareGlass) onRock++
      }
    }
    expect(plants).toBeGreaterThan(0)
    expect(onRock, `of ${plants} plants`).toBe(0)
  } finally {
    cover.dispose()
  }
})

/** Gentle ground under the dark volcanic rock mask: `least` of it or more, at a point of the world. */
function gentleDarkGround(data: TerrainData, least: number): (x: number, z: number) => boolean {
  const sampler = new HeightSampler(data), normal = new THREE.Vector3(), n = data.resolution
  return (x, z) => {
    x = wrapCoord(x, data.size); z = wrapCoord(z, data.size)
    const ix = Math.min(n - 1, Math.round((x + data.size / 2) / data.cell)), iz = Math.min(n - 1, Math.round((z + data.size / 2) / data.cell))
    if (data.volcanic[iz * n + ix] < least) return false
    sampler.heightAndNormalAt(x, z, normal)
    return normal.y > 0.95
  }
}

it.each([['volcanic', 805284], ['obsidian', 805284], ['volcanic', 853714], ['obsidian', 853714]] as const)(
  'keeps actual groundcover roots on volcanic soil even with the optional cliff filter off, %s seed %i', (id, seed) => {
    applyPlanet(id, seed)
    snapSeaLevel()
    params.set('cover.rockThreshold', 1)
    const data = sharedTerrain(seed, currentTerrainSettings(), { resolution: 257 })
    const sampler = new HeightSampler(data), camera = new THREE.PerspectiveCamera()
    const cover = new GroundCover(new THREE.Scene(), sampler, camera, () => 1, null, undefined, false)
    let count = 0, bare = 0
    try {
      cover.setLevel(3)
      cover.sliceMs = Infinity
      const rivers = data.lava.rivers.slice(0, 3).map(r => r.points[r.points.length >> 1])
      for (const { x, z } of [...data.layout.spawns, ...rivers]) {
        camera.position.set(x, sampler.heightAt(x, z) + 2, z)
        cover.update()
        for (const { spec, activeSlots, activeCount, slotOrigin } of (cover as unknown as { layers: PlantedLayer[] }).layers) {
          if (spec.motes) continue
          count += activeCount
          for (let i = 0; i < activeCount; i++) {
            const j = activeSlots[i] * 3
            if (!(volcanicSoilShareAt(sampler, slotOrigin[j], slotOrigin[j + 2]) >= (data.settings.look === 0 ? FIRE_DRAWN_SOIL : ROOT_SOIL))) bare++
          }
        }
      }
    } finally { cover.dispose() }
    expect(count).toBeGreaterThan(0)
    expect(bare, 'roots in rock or mixed scree').toBe(0)
  },
)

// Desert rosettes still grow on the massif. The two volcanic looks now require ash.
it.each([['desert', 0.4]] as const)('the rock rule leaves the rosettes on the massif alone: %s', (id, least) => {
  const seed = 853714
  applyPlanet(id, seed)
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings(), { resolution: 257 }), sampler = new HeightSampler(data)
  const dark = gentleDarkGround(data, least)
  const places: { x: number; z: number }[] = []
  if (data.lava.rivers.length) for (const { points } of data.lava.rivers.slice(0, 3)) places.push(points[points.length >> 1])
  else {
    // No lava here: the 64 m square with the most of that ground.
    const box = 64, half = data.size / 2, counts = new Map<string, { x: number; z: number; n: number }>()
    for (let z = -half; z < half; z += 8) for (let x = -half; x < half; x += 8) {
      if (!dark(x, z)) continue
      const bx = Math.floor(x / box), bz = Math.floor(z / box), at = counts.get(`${bx},${bz}`) ?? { x: (bx + 0.5) * box, z: (bz + 0.5) * box, n: 0 }
      at.n++; counts.set(`${bx},${bz}`, at)
    }
    places.push([...counts.values()].sort((a, b) => b.n - a.n)[0])
  }
  const camera = new THREE.PerspectiveCamera(), cover = new GroundCover(new THREE.Scene(), sampler, camera, () => 1, null, undefined, false)
  const standing = (threshold: number): number => {
    params.set('cover.rockThreshold', threshold)
    let count = 0
    for (const { x, z } of places) {
      camera.position.set(x, sampler.heightAt(x, z) + 2, z)
      cover.update()
      for (const { spec, activeSlots, activeCount, slotOrigin } of (cover as unknown as { layers: PlantedLayer[] }).layers) {
        if (!spec.ownRockRule) continue
        for (let i = 0; i < activeCount; i++) if (dark(slotOrigin[activeSlots[i] * 3], slotOrigin[activeSlots[i] * 3 + 2])) count++
      }
    }
    return count
  }
  try {
    cover.setLevel(3)
    cover.sliceMs = Infinity
    const kept = standing(coverRockThreshold.value), all = standing(1)
    expect(all, 'plants on dark ground with the rule all but off').toBeGreaterThan(20)
    expect(kept / all, `${kept} of ${all} still stand`).toBeGreaterThan(0.9)
  } finally {
    cover.dispose()
  }
})
