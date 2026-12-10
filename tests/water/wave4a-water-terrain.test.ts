/**
 * Wave 4A underwater, water, and terrain integrity tests:
 *  - #517: submerged inland lakebed tire tracks and rich silt plumes
 *  - #518: clip river water meshes and delta pools at ocean seaLevel
 *  - #521: blocking basin rim containment invariant (no open-air vertical water walls)
 *  - #522: generic rich underwater bubble streams across all registered vehicles
 *  - #524: soft organic shoreline beach wetness transition
 *  - #534: exclude bubbles, ambient motes, and silt from inside vehicle CockpitVolumes
 *  - WGSL and GLSL shaderScopeErrors checks for every edited TSL shader
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { params } from '../../shared/params'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { Volcanics } from '../../src/world/terrain/volcanics'
import { classifySurface } from '../../src/world/terrain/surface'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { WET_FEATHER, WET_REACH, WET_REACH_LEAST, shoreWetness } from '../../src/world/terrain/surfaceLook'
import { clipRiverAboveLevel, riverCrossing } from '../../src/world/water/falls'
import { buildRiverSurface } from '../../src/world/water/surface'
import { BubbleField, UnderwaterBubbles } from '../../src/world/water/bubbles'
import { Motes, moteExcludedByCockpit } from '../../src/world/water/motes'
import {
  COCKPIT_VOLUMES, isInsideActiveCockpit, setCutoutSubject, syncCutout,
} from '../../src/world/water/vehicleCutout'
import { waterVehicleCutout } from '../../src/world/water/params'
import { VehicleLiquidFx, type LiquidFxSink } from '../../src/world/water/vehicleWaterFx'
import { ParticleBatch } from '../../src/vehicles/effects/ParticleBatch'
import { dustSprite } from '../../src/vehicles/effects/sprites'
import { TREADS, siltChance, wheelMark, type WheelMark } from '../../src/vehicles/effects/treads'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import { vehicleConfigs } from '../../src/vehicles/configs'
import { CYBER_COCKPIT, LEVIATHAN_COCKPIT } from '../../src/vehicles/cyber/Cyber'
import { OMEGA_COCKPIT_4X4, OMEGA_COCKPIT_6X6 } from '../../src/vehicles/omega/Omega'
import { harness } from '../vehicles2/harness'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

beforeAll(initPhysics)

afterEach(() => {
  setCutoutSubject(null)
  waterVehicleCutout.value = waterVehicleCutout.def.default
  syncCutout()
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

describe('#517 submerged inland lakebed tire tracks and rich silt plumes', () => {
  it('classifies submerged mountaintop lakebeds and riverbeds as soft sediment instead of snow or rock', () => {
    // High-altitude Alpine mountaintop lakebed (y = 254 m, well above snowHeight = 100 m)
    const alpineLakebed = classifySurface({
      look: 2, slope: 0.08, height: 254, sea: 0, lavaSea: false,
      snowHeight: 100, volcanic: 0.3, roadDist: 60, madeRoad: false, waterDepth: 6,
    })
    expect(alpineLakebed).toBe('sand')
    expect(siltChance(alpineLakebed, 6, 0.2, 8)).toBeGreaterThan(0.35)

    // Tread mark on that submerged lakebed has clear seabed contrast (far stronger than rock/frost).
    const mark: WheelMark = { alpha: 0, dim: 1, keep: 1, width: 1, life: 1, tread: 0, seabed: 0, tint: 0, wet: false }
    const rockMark: WheelMark = { alpha: 0, dim: 1, keep: 1, width: 1, life: 1, tread: 0, seabed: 0, tint: 0, wet: false }
    wheelMark(TREADS[alpineLakebed], alpineLakebed, 6, 0.2, mark)
    wheelMark(TREADS.rock, 'rock', 6, 0.2, rockMark)
    expect(mark.alpha).toBeGreaterThan(0.2)
    expect(mark.alpha).toBeGreaterThan(rockMark.alpha * 2)
    expect(mark.seabed).toBeGreaterThan(0.9)

    // Mire submerged pond bed -> mud (rich dark silt), Volcanic water bed -> dust, steep underwater cliff -> rock
    expect(classifySurface({
      look: 8, slope: 0.05, height: 80, sea: 0, lavaSea: false,
      snowHeight: 1e6, volcanic: 0, roadDist: 60, madeRoad: false, waterDepth: 3,
    })).toBe('mud')
    expect(classifySurface({
      look: 2, slope: 0.65, height: 254, sea: 0, lavaSea: false,
      snowHeight: 100, volcanic: 0, roadDist: 60, madeRoad: false, waterDepth: 6,
    })).toBe('rock')
    // Above the water at the same alpine elevation still reads snow.
    expect(classifySurface({
      look: 2, slope: 0.08, height: 265, sea: 0, lavaSea: false,
      snowHeight: 100, volcanic: 0.3, roadDist: 60, madeRoad: false, waterDepth: 0,
    })).toBe('snow')
  })
})

describe('#518 clip river water meshes and delta pools at ocean seaLevel', () => {
  it('clips river polylines and ribbon vertices cleanly at arbitrary sea levels', () => {
    const line = [
      { x: 0, y: 12, z: 0, blend: 0, fade: 1 },
      { x: 10, y: 4, z: 0, blend: 0.4, fade: 1 },
      { x: 20, y: -4, z: 0, blend: 1, fade: 1 },
      { x: 30, y: -6, z: 0, blend: 1, fade: 1 },
    ]
    for (const sea of [0, 5, -3]) {
      const clipped = clipRiverAboveLevel(line, sea)
      expect(clipped.length).toBeGreaterThanOrEqual(2)
      expect(clipped[clipped.length - 1].y).toBeCloseTo(sea, 5)
      for (const p of clipped) expect(p.y).toBeGreaterThanOrEqual(sea - 1e-6)

      const deepBed = { heightAt: () => sea - 8 }
      const geom = buildRiverSurface(deepBed, clipped, 8, () => 2, 2, { minY: sea })
      const pos = geom.getAttribute('position')
      for (let i = 0; i < pos.count; i++) {
        expect(pos.getY(i), `sea=${sea} vertex ${i}`).toBeGreaterThanOrEqual(sea - 1e-5)
      }
      geom.dispose()
    }
    // Wholly submerged river returns empty.
    expect(clipRiverAboveLevel([{ x: 0, y: -2, z: 0 }, { x: 10, y: -5, z: 0 }], 0)).toEqual([])
  })

  it('never renders a river ribbon or delta pool mesh submerged below ocean seaLevel', () => {
    for (const planet of ['archipelago', 'alpine', 'mire', 'desert', 'ice'] as const) {
      for (const seed of [1, 2, 4]) {
        applyPlanet(planet, seed)
        const data = generateTerrain(seed, currentTerrainSettings())
        sealSeam(data)
        const sampler = new HeightSampler(data)
        const scene = new THREE.Scene()
        const camera = new THREE.PerspectiveCamera()
        const volcanics = new Volcanics(scene, sampler, () => 1, () => 1, camera)
        try {
          const entries = (volcanics as unknown as { meshes: { mesh: THREE.Mesh; bottom: number }[] }).meshes
          for (const entry of entries) {
            const pos = entry.mesh.geometry.getAttribute('position')
            for (let i = 0; i < pos.count; i++) {
              expect(pos.getY(i), `${planet} seed ${seed} mesh below ocean`).toBeGreaterThanOrEqual(-0.02)
            }
          }
        } finally {
          volcanics.dispose()
        }
      }
    }
  }, 60_000)
})

describe('#521 blocking invariant: lake and pool basin rim containment', () => {
  it('keeps every inland lake and pool contained inside terrain rims with zero open-air water walls', () => {
    const planets = ['alpine', 'archipelago', 'volcanic', 'desert', 'mire', 'ice'] as const
    const seeds = [1, 2, 4, 7]
    let bodiesChecked = 0
    for (const planet of planets) {
      for (const seed of seeds) {
        applyPlanet(planet, seed)
        const data = generateTerrain(seed, currentTerrainSettings())
        sealSeam(data)
        const sampler = new HeightSampler(data)
        const crossing = riverCrossing(data.lava)
        const bodies = data.lava.lake ? [data.lava.lake, ...data.lava.pools] : data.lava.pools
        for (const b of bodies) {
          if (b.surface <= 0.05) continue
          bodiesChecked++
          for (let k = 0; k < 120; k++) {
            const a = (k / 120) * Math.PI * 2
            const px = b.x + Math.cos(a) * b.radius
            const pz = b.z + Math.sin(a) * b.radius
            if (crossing(px, pz)) continue
            const rimHeight = sampler.heightAt(px, pz)
            expect(
              rimHeight,
              `${planet} seed ${seed} rim at (${px.toFixed(1)}, ${pz.toFixed(1)}) vs surface ${b.surface.toFixed(2)}`,
            ).toBeGreaterThanOrEqual(b.surface - 0.05)
          }
        }
      }
    }
    expect(bodiesChecked).toBeGreaterThan(20)
  }, 120_000)
})

describe('#522 generic lively underwater bubble streams for all vehicles', () => {
  const BUILDS: { kind: VehicleKind; config: number; name: string }[] = VEHICLE_KINDS.flatMap(({ kind }) => {
    const configs = vehicleConfigs(kind, { includeLabOnly: true })
    return (configs.length ? configs : [{ id: 0, name: 'standard' }]).map((c) => ({
      kind, config: c.id, name: `${kind} ${c.name}`,
    }))
  })

  it('emits wheel and hull bubble streams for every submerged registered build, scaling with tyres and mass', () => {
    const sink: LiquidFxSink = { tyreDrop() {}, tyreFoam() {}, wheelSkip() {} }
    const totals = new Map<string, number>()
    for (const build of BUILDS) {
      const h = harness()
      h.terrain.liquidKindAt = (() => 'water') as never
      h.terrain.liquidHeightAt = (() => 10) as never
      const v = createVehicle(h.game, h.terrain, build.kind, new THREE.Vector3(0, 2, 0), 0, build.config)
      const fx = new VehicleLiquidFx(h.terrain, sink)
      const pos = new THREE.Vector3(0, 2, 0)
      const vel = { x: 0, y: -1, z: -8 }
      let emitted = 0
      let nonFinite = 0
      const perWheel = new Float64Array(16)
      const emit = (x: number, y: number, z: number, count: number, spread: number, rScale: number) => {
        if (![x, y, z, count, spread, rScale].every(Number.isFinite)) nonFinite++
        emitted += count
      }
      for (let step = 0; step < 30; step++) {
        const n = fx.place(v, pos, 0, 0)
        fx.vehicleBubbles(v, 1 / 60, n, 10, pos, vel, step === 0 ? 4 : 0, emit)
        for (let w = 0; w < n; w++) perWheel[w] += fx.stats.bubblesByWheel[w]
      }
      expect(nonFinite, build.name).toBe(0)
      expect(emitted, build.name).toBeGreaterThan(10)
      const wheelCount = v.getWaterWheels().length
      for (let w = 0; w < wheelCount; w++) {
        expect(perWheel[w], `${build.name} wheel ${w}`).toBeGreaterThan(0)
      }
      totals.set(build.name, emitted)
    }
    const buggyCount = totals.get('buggy standard') ?? [...totals.entries()].find(([k]) => k.startsWith('buggy'))![1]
    const omegaEntries = [...totals.entries()].filter(([k]) => k.startsWith('omega'))
    expect(omegaEntries.length).toBeGreaterThan(0)
    for (const [name, count] of omegaEntries) {
      expect(count, `${name} vs buggy`).toBeGreaterThan(buggyCount)
    }
  }, 60_000)
})

describe('#524 softened organic shoreline beach wetness transition', () => {
  it('feathers gradually into dry land without a sharp step edge', () => {
    expect(WET_REACH).toBeGreaterThan(1.2)
    expect(WET_FEATHER).toBeGreaterThan(1.2)
    for (const noise of [-1, 0, 1]) {
      let maxDrop = 0
      let prev = shoreWetness(0, noise)
      for (let h = 0.05; h <= WET_REACH; h += 0.05) {
        const cur = shoreWetness(h, noise)
        expect(cur).toBeLessThanOrEqual(prev + 1e-12)
        maxDrop = Math.max(maxDrop, prev - cur)
        prev = cur
      }
      // Smooth gradient per 5 cm step: no harsh band cliff.
      expect(maxDrop).toBeLessThan(0.25)
    }
    // Wide noise-driven edge variation between low and high noise.
    expect(shoreWetness(WET_REACH_LEAST, -1)).toBe(0)
    expect(shoreWetness(WET_REACH_LEAST, 1)).toBeGreaterThan(0.3)
  })
})

describe('#534 exclude bubbles, ambient motes, and silt from inside vehicle cabins', () => {
  const volumes = [
    ['buggy', COCKPIT_VOLUMES.buggy],
    ['jet', COCKPIT_VOLUMES.jet],
    ['hovercraft', COCKPIT_VOLUMES.hovercraft],
    ['omega 4x4', OMEGA_COCKPIT_4X4],
    ['omega 6x6', OMEGA_COCKPIT_6X6],
    ['cyber standard', CYBER_COCKPIT],
    ['cyber leviathan', LEVIATHAN_COCKPIT],
  ] as const

  it('prevents any bubble or mote from spawning or surviving inside every closed CockpitVolume', () => {
    const water = { heightAt: () => -30, liquidKindAt: () => 'water' as const, liquidHeightAt: () => 0 }
    waterVehicleCutout.value = 1
    for (const [label, volume] of volumes) {
      const obj = new THREE.Object3D()
      obj.position.set(15, -8, -12)
      obj.rotation.set(0.15, 0.7, -0.05, 'YXZ')
      obj.updateMatrixWorld(true)
      setCutoutSubject(() => ({ kind: label, object: obj, cockpitCutout: () => volume }))
      expect(syncCutout(), label).toBe(true)

      const centreWorld = new THREE.Vector3(...volume.centre).applyMatrix4(obj.matrixWorld)
      const outsideWorld = new THREE.Vector3(volume.centre[0] + volume.half[0] + 1.5, volume.centre[1], volume.centre[2]).applyMatrix4(obj.matrixWorld)

      // Ambient motes excluded inside cabin, visible outside.
      expect(moteExcludedByCockpit(centreWorld.x, centreWorld.y, centreWorld.z), `${label} mote inside`).toBe(true)
      expect(moteExcludedByCockpit(outsideWorld.x, outsideWorld.y, outsideWorld.z), `${label} mote outside`).toBe(false)

      // Bubbles cannot spawn inside the cabin and rising bubbles entering the cabin are removed.
      const field = new BubbleField()
      field.exclude = isInsideActiveCockpit
      field.emit(centreWorld.x, centreWorld.y, centreWorld.z, 40, 0.05, water, 120)
      expect(field.particles, `${label} emitted inside cabin`).toHaveLength(0)

      // Spawn safely outside, then step with a bubble moved inside the cabin -> culled immediately.
      field.emit(outsideWorld.x, outsideWorld.y, outsideWorld.z, 5, 0.05, water, 120)
      expect(field.particles.length).toBeGreaterThan(0)
      field.particles[0].x = centreWorld.x
      field.particles[0].y = centreWorld.y
      field.particles[0].z = centreWorld.z
      field.step(0.05, centreWorld, water, 120)
      for (const p of field.particles) {
        expect(isInsideActiveCockpit(p.x, p.y, p.z, p.radius), `${label} surviving bubble inside`).toBe(false)
      }
    }
  })
})

describe('WGSL and GLSL shader scope checks for Wave 4A edited TSL materials', () => {
  it('compiles UnderwaterBubbles, Motes, ParticleBatch (silt/dust), and TerrainMaterial cleanly in WGSL and GLSL', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const dummyTerrain = {
      size: 100,
      heightAt: () => -20,
      liquidKindAt: () => 'water' as const,
      liquidHeightAt: () => 0,
    }
    const bubbles = new UnderwaterBubbles(scene, dummyTerrain, camera)
    const motes = new Motes(scene)
    const siltBatch = new ParticleBatch(16, dustSprite, false, 2)
    const terrainMat = createTerrainMaterial()
    const terrainGeo = new THREE.PlaneGeometry(16, 16, 2, 2)
    const vCount = terrainGeo.getAttribute('position').count
    terrainGeo.setAttribute('volcanic', new THREE.BufferAttribute(new Float32Array(vCount), 1))
    terrainGeo.setAttribute('road', new THREE.BufferAttribute(new Float32Array(vCount).fill(64), 1))
    const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat.material)

    const meshes: [string, THREE.Mesh][] = [
      ['UnderwaterBubbles', bubbles.mesh],
      ['Motes', motes.mesh],
      ['ParticleBatch (silt)', siltBatch.mesh],
      ['TerrainMaterial (shoreWet)', terrainMesh],
    ]
    try {
      for (const [name, mesh] of meshes) {
        for (const [lang, Builder] of [['wgsl', THREE.WGSLNodeBuilder], ['glsl', THREE.GLSLNodeBuilder]] as const) {
          const { vertex, fragment } = buildStages(mesh, Builder)
          expect(shaderScopeErrors(vertex, fragment, lang), `${name} (${lang})`).toEqual([])
        }
      }
    } finally {
      bubbles.dispose()
      motes.dispose()
      siltBatch.dispose()
      terrainGeo.dispose()
      terrainMat.dispose()
    }
  }, 60_000)
})
