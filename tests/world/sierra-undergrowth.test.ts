import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { FLORA } from '../../src/world/terrain/flora'
import { COVER_LEVELS, type CoverEntry, GroundCover, MergedCover, coverRockBand, coverRockThreshold, MAX_COVER_ROWS, MAX_PLANT_HEIGHT, layerShapes, plantTop, zoneCoverField, zoneCoverShare, zoneTundraShare } from '../../src/world/terrain/groundcover'
import { sharedTerrain } from './sharedTerrain'
import { ZONE_BANDS, zoneOf, zoneTop } from '../../src/world/terrain/elevationZones'
import { sierraPlaytestURL } from '../../src/dev/theLab/alpine/entry'
import { applyPlanet, applyWorldLink } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { alpineRevision, currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { freshwaterLakesOf } from '../../src/world/terrain/forestLayout'
import { terrainCavityAO } from '../../shared/previewParams'
import { seaLevel } from '../../src/world/seaLevel'
import { zoneTalusAmount, zoneTint } from '../../src/world/terrain/elevationZonesShader'
import { inlandWaterFor, terrainBlendWidth } from '../../src/world/terrain/material'
import { pbrRocksActive } from '../../src/world/terrain/pbrTerrainPacks'
import { terrainRockField } from '../../src/world/terrain/rockCover'
import { worldSeaKind } from '../../src/world/terrain/settings'

// #762: ferns, low shrubs and litter belong to the glacial Alpine lake only. Every other world
// keeps exactly the cover it had, and nothing here may stand taller than the cover's cap.
describe('Sierra undergrowth', () => {
  it('grows only on the glacial Alpine lake', () => {
    for (const [look, flora] of Object.entries(FLORA)) {
      const layers = flora.layers(100, false)
      expect(layers.some((spec) => spec.undergrowth || spec.forestFloor === 'under' || spec.forestFloor === 'litter'), `look ${look}`).toBe(false)
    }
    const glacial = FLORA[2].layers(510, true).filter((spec) => spec.undergrowth)
    expect(glacial.map((spec) => spec.forestFloor).sort()).toEqual(['bankSward', 'edge', 'litter', 'sward', 'under'])
  })

  it('fits every world\'s cover in one merged draw', () => {
    // A world with more shapes than one merged draw holds builds no ground cover at all on WebGPU.
    for (const [look, flora] of Object.entries(FLORA)) for (const shore of [false, true]) {
      const shapes = flora.layers(510, shore).filter((spec) => !spec.motes)
        .reduce((n, spec) => n + layerShapes(spec).reduce((m, shape) => m + (shape.far ? 2 : 1), 0), 0)
      expect(shapes, `look ${look}${shore ? ' lake' : ''}`).toBeLessThanOrEqual(MAX_COVER_ROWS >> 1)
    }
  })

  it('keeps every undergrowth and meadow shape under the plant height cap', () => {
    for (const spec of FLORA[2].layers(510, true).filter((s) => s.undergrowth || s.shade)) {
      for (const shape of layerShapes(spec)) {
        const top = plantTop(shape.geometry)
        expect(top).toBeGreaterThan(0)
        // Layer.plantCell presses every plant under the cap; the shape itself must start below it.
        expect(top).toBeLessThanOrEqual(MAX_PLANT_HEIGHT)
        if (shape.far) expect(shape.far.getAttribute('position').count).toBeLessThan(shape.geometry.getAttribute('position').count)
      }
    }
  })
})

describe('Alpine lake cover by height zone', () => {
  const previous = params.snapshot('world')
  afterEach(() => params.applySnapshot(previous, 'preset'))

  it('turns to tundra turf above the meadow and stops under snow', () => {
    const at = (e: number) => zoneTundraShare({ point: zoneOf(e) })
    expect(at((ZONE_BANDS.montane + ZONE_BANDS.subalpine) / 2)).toBe(0)
    expect(at(ZONE_BANDS.treeLimit * 0.93)).toBe(1)
    expect(at(ZONE_BANDS.snow + 0.05)).toBe(0)
  })

  it('is full low down, thins through the subalpine and stops on the rock band and snow', () => {
    const at = (e: number) => zoneCoverShare({ point: zoneOf(e), shelter: 0.3 })
    expect(at(ZONE_BANDS.montane * 0.5)).toBe(1)
    expect(at((ZONE_BANDS.montane + ZONE_BANDS.subalpine) / 2)).toBe(1)
    const low = at(ZONE_BANDS.subalpine + 0.001), high = at(ZONE_BANDS.treeLimit * 0.86 - 0.001)
    expect(low).toBeGreaterThan(high)
    expect(high).toBeGreaterThan(0)
    expect(at((ZONE_BANDS.treeLimit + ZONE_BANDS.snow) / 2)).toBe(0)
    expect(at(ZONE_BANDS.snow + 0.05)).toBe(0)
  })

  it.each([1, 373048] as const)('grows nothing on the rock band of revised seed %i and everything in its valley', (seed) => {
    const link = sierraPlaytestURL(new URL('https://example.test/lab.html'), seed)
    applyWorldLink(link.searchParams.get('world')!)
    const settings = currentTerrainSettings()
    if (alpineRevision(settings) < 1) return
    const data = generateTerrain(seed, settings)
    const sampler = new HeightSampler(data)
    const field = zoneCoverField(data, (x, z) => sampler.heightAt(x, z))
    const top = zoneTop(data)
    let rock = 0, valley = 0
    for (let z = -data.size / 2; z < data.size / 2; z += 37) for (let x = -data.size / 2; x < data.size / 2; x += 37) {
      const y = sampler.heightAt(x, z)
      // Clear of every band edge's aspect, shelter, noise and 8 m bilinear grid allowance.
      const hi8 = Math.max(y, sampler.heightAt(x + 8, z), sampler.heightAt(x - 8, z), sampler.heightAt(x, z + 8), sampler.heightAt(x, z - 8))
      const lo8 = Math.min(y, sampler.heightAt(x + 8, z), sampler.heightAt(x - 8, z), sampler.heightAt(x, z + 8), sampler.heightAt(x, z - 8))
      if (lo8 / top > ZONE_BANDS.treeLimit + 0.12 && hi8 / top < ZONE_BANDS.snow + 0.3) { expect(field(x, z)).toBe(0); rock++ }
      if (y > 2 && hi8 / top < ZONE_BANDS.subalpine - 0.15) { expect(field(x, z)).toBe(1); valley++ }
    }
    expect(rock).toBeGreaterThan(0)
    expect(valley).toBeGreaterThan(0)
  }, 60000)

  // #762 put ferns, sedges and bank sward round lakes that sit above the sea. #1035 keeps every plant off
  // ground drawn as stone, so the rim is held where a player would call its absence a bug: a bank drawn
  // as soil has its plants, and none of them stands on rock. A bank that is rock is bare.
  it('rims an elevated rev-2 lake with ferns, sedges, bank sward and grass where its bank is soil, never on rock (#762, #1035)', () => {
    try {
      applyPlanet('alpine', 373048, { nameSeed: 1, fresh: true })
      const settings = { ...currentTerrainSettings(), alpineAscent: 1, alpineRelief: 4, alpineRevision: 2, landlocked: 0 }
      const data = generateTerrain(373048, settings)
      const sampler = new HeightSampler(data)
      const lakes = freshwaterLakesOf(data)
      const primary = lakes.find(l => l.primary)!
      const elevated = lakes.find(l => !l.primary && l.elevation > 50 && l.elevation < 130)!
      expect(primary).toBeTruthy()
      expect(elevated).toBeTruthy()
      const sea = seaLevel()
      const rock = terrainRockField(data, {
        pbr: pbrRocksActive(), blend: terrainBlendWidth.value, cavityOn: terrainCavityAO.value > 0.5, useF16: false,
        shift: { x: 0, y: 0 }, lakes: inlandWaterFor(data, sea, worldSeaKind.value),
        talus: zoneTalusAmount.value * (0.5 + 0.5 * zoneTint.value),
      })
      const soilBelow = coverRockThreshold.value - coverRockBand.value

      const scene = new THREE.Scene()
      const camera = new THREE.PerspectiveCamera()
      const cover = new GroundCover(scene, sampler, camera)
      cover.sliceMs = 10_000
      let soilBanks = 0
      try {
        for (const lake of [primary, elevated]) {
          // A dry shoreline point just above the lake, on a bank drawn as soil if the lake has one.
          let sx = lake.x, sz = lake.z, found = false, soil = false
          for (let a = 0; a < 32 && !soil; a++) {
            const ang = (a / 32) * Math.PI * 2
            for (let r = 8; r < lake.radius + 16; r += 2) {
              const px = lake.x + Math.cos(ang) * r
              const pz = lake.z + Math.sin(ang) * r
              const h = sampler.heightAt(px, pz)
              if (h < lake.elevation + 0.3 || h > lake.elevation + 2.0) continue
              const onSoil = rock(px, h, pz, sea) < soilBelow
              if (!found || onSoil) { sx = px; sz = pz; found = true; soil = onSoil }
              if (onSoil) break
            }
          }
          expect(found, `dry shore point on lake ${lake.id}`).toBe(true)
          camera.position.set(sx, lake.elevation + 3, sz)
          for (let step = 0; step < 4; step++) cover.update(0.016)
          const { layers } = cover as unknown as { layers: { name: string; spec: { growsOnRock?: boolean; motes?: boolean }; activeCount: number; activeSlots: Int32Array; slotOrigin: Float32Array }[] }
          const planted = new Map<string, number>()
          let onRock = 0
          for (const { name, spec, activeCount, activeSlots, slotOrigin } of layers) {
            planted.set(name, (planted.get(name) ?? 0) + activeCount)
            if (spec.motes || spec.growsOnRock) continue
            for (let i = 0; i < activeCount; i++) {
              const j = activeSlots[i] * 3
              if (rock(slotOrigin[j], slotOrigin[j + 1], slotOrigin[j + 2], sea) >= coverRockThreshold.value) onRock++
            }
          }
          expect(onRock, `lake ${lake.id}: plants on ground drawn as rock`).toBe(0)
          if (!soil) continue
          soilBanks++
          expect(planted.get('edge') ?? 0, `lake ${lake.id} waterline ferns/sedges`).toBeGreaterThan(0)
          expect(planted.get('bankSward') ?? 0, `lake ${lake.id} bankSward`).toBeGreaterThan(0)
          expect(planted.get('grass') ?? 0, `lake ${lake.id} grass`).toBeGreaterThan(0)
        }
        expect(soilBanks, 'lakes with a soil bank to rim').toBeGreaterThan(0)
      } finally {
        cover.dispose()
      }
    } finally {
      applyPlanet('volcanic', 1, { nameSeed: 0 })
    }
  }, 60_000)
})

describe('ferns by the Alpine lake (#1007)', () => {
  const previous = params.snapshot('all')
  afterEach(() => params.applySnapshot(previous, 'preset'))

  it('moves only the requested shape transition, keeping its neighbours and their variation', () => {
    applyPlanet('alpine', 894493, { fresh: true })
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(-551.49, 0, -530.81)
    const alpine = FLORA[2], original = alpine.layers
    const cover = new GroundCover(new THREE.Scene(), new HeightSampler(sharedTerrain(894493, currentTerrainSettings())), camera)
    const draw = () => {
      cover.update()
      const { layers } = cover as unknown as { layers: { name: string; allBatches: CoverEntry['batch'][] }[] }
      return layers.find(l => l.name === 'under')!.allBatches.map(b => ({
        roots: b.originArr.slice(0, b.drawn * 3), fades: b.fadeArr.slice(0, b.drawn * 2),
      }))
    }
    try {
      cover.sliceMs = Infinity
      cover.setBudget(COVER_LEVELS[3])
      const before = draw()
      alpine.layers = (...args) => {
        const specs = original(...args)
        specs.find(s => s.forestFloor === 'under')!.shapes![1].near = 5
        return specs
      }
      cover.rebuild()
      const [fern, farFern, shrub, farShrub] = draw()
      expect([fern, farFern]).toEqual(before.slice(0, 2))
      const splits = shrub.fades.filter((v, i) => i % 2 === 1 && v > 0)
      expect(new Set(splits).size).toBeGreaterThan(1)
      expect(splits.every(v => v >= 4 && v <= 6)).toBe(true)
      expect(farShrub.fades.filter((v, i) => i % 2 === 1 && v < 0)).toEqual(splits.map(v => -v))
      alpine.layers = original
      cover.rebuild()
      expect(draw()).toEqual(before)
    } finally {
      alpine.layers = original
      cover.dispose()
    }
  })

  it('fits the High grove in one draw and rejects the first shape beyond capacity', () => {
    applyPlanet('alpine', 894493, { fresh: true })
    params.set('terrain.wildflowers', 1)
    const camera = new THREE.PerspectiveCamera()
    const cover = new GroundCover(new THREE.Scene(), new HeightSampler(sharedTerrain(894493, currentTerrainSettings())), camera)
    try {
      cover.setBudget(COVER_LEVELS[3])
      const { layers } = cover as unknown as { layers: { name: string; kind: string; allBatches: CoverEntry['batch'][] }[] }
      expect(layers.map(l => l.name)).toContain('sward')
      const entries = layers.filter(l => l.kind !== 'motes').flatMap(l =>
        l.allBatches.map(batch => ({ batch, shape: batch.shape, reach: 64 })))
      // Fill any spare slots without pinning the number of plants in the recipe.
      while (entries.length * 2 < MAX_COVER_ROWS) entries.push(entries[0])
      const build = () => new MergedCover(entries, null, null, camera)
      build().dispose()
      entries.push(entries[0])
      expect(build).toThrow(/one draw holds/)
    } finally { cover.dispose() }
  })

  // The bank and the waterline layer drew one fern shape, which held both layers' plant count and
  // plants: each time one was written the other's ferns vanished, or its old ones came back, so
  // dark ferns flashed in the meadow while driving.
  it.each([true, false])('stay as their own layer planted them when another layer is written (one draw: %s)', (merge) => {
    applyPlanet('alpine', 894493, { fresh: true })
    const data = generateTerrain(894493, currentTerrainSettings())
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(-181, 25.5, -730)
    const cover = new GroundCover(new THREE.Scene(), new HeightSampler(data), camera, () => 1, null, undefined, merge)
    try {
      cover.sliceMs = Infinity
      cover.update()
      interface BatchView { drawn: number; originArr: Float32Array; mesh: THREE.Mesh }
      const layers = (cover as unknown as { layers: { name: string; allBatches: BatchView[]; refreshDrawn(x: number, z: number): void }[] }).layers
      expect(layers.map((l) => l.name)).toEqual(expect.arrayContaining(['under', 'edge']))
      for (const layer of layers) {
        layer.refreshDrawn(camera.position.x, camera.position.z)
        const drawn = layer.allBatches.map((b) => b.drawn)
        for (const other of layers) if (other !== layer) other.refreshDrawn(camera.position.x, camera.position.z)
        expect(layer.allBatches.map((b) => b.drawn), layer.name).toEqual(drawn)
        for (const b of layer.allBatches) expect(b.mesh.geometry.getAttribute('aOrigin').array === b.originArr, layer.name).toBe(true)
      }
    } finally { cover.dispose() }
  })
})
