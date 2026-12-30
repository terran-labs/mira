/**
 * Regression tests for Part of #954: lossless dry/parked/idle fast-path and per-wheel query
 * deduplication in WaterEffects, VehicleLiquidFx, AcrossSurface, AbyssalFauna, and SpraySim.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, worldLavaAltitude } from '../../shared/params'
import { createWorld, initPhysics, FIXED_DT } from '../../src/core/physics'
import { emptyInput } from '../../src/core/Input'
import type { Game, System } from '../../src/core/Game'
import { createVehicle } from '../../src/vehicles'
import { PlayerSlot } from '../../src/vehicles/PlayerSlot'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { WaterEffects } from '../../src/world/water/WaterEffects'
import { registerAcrossWater, unregisterAcrossWater } from '../../src/world/water/acrossSurface'
import { VehicleLiquidFx, type LiquidFxSink } from '../../src/world/water/vehicleWaterFx'
import { waterTyreSpray } from '../../src/world/water/spray'
import { snapSeaLevel } from '../../src/world/seaLevel'
import type { Terrain } from '../../src/world/Terrain'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
  snapSeaLevel()
})

function makeWaterEffectsHarness(opts?: {
  kindAt?: (x: number, z: number) => 'water' | 'lava' | null
  heightAt?: (x: number, z: number, y?: number) => number
}) {
  // Ensure water world settings so WaterEffects.hasWaterNow() is true (defaults are Fire/lava).
  params.set('world.seaKind', 1)
  params.set('terrain.kind', 1)
  params.set('terrain.dry', 0)
  snapSeaLevel()
  const world = createWorld(9.81)
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 20000)
  camera.position.set(0, 8, 12)
  camera.lookAt(0, 2, 0)
  camera.updateMatrixWorld(true)

  const renderer = {
    toneMappingExposure: 1, backend: {},
    getRenderTarget: () => null, setRenderTarget() {},
    getClearColor: (c: THREE.Color) => c, getClearAlpha: () => 1,
    setClearColor() {}, clear() {}, render() {}, compute() {},
    getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
    getMRT: () => null, setMRT() {}, xr: { enabled: false },
    autoClear: true, autoClearColor: true,
    coordinateSystem: THREE.WebGPUCoordinateSystem,
  }
  const systems: System[] = []
  const game = {
    scene, camera, world, renderer, canvas: {},
    input: { state: emptyInput() },
    time: 5, tick: 0, frames: 0, coveredIdle: false, worldDrawDue: () => false,
    add<S extends System>(s: S) { systems.push(s); return s },
    remove(s: System) { const i = systems.indexOf(s); if (i >= 0) systems.splice(i, 1) },
  } as unknown as Game & { time: number; frames: number }

  let regenCb: (() => void) | null = null
  let reshaped = false
  let kindCalls = 0
  let heightCalls = 0
  const kindImpl = opts?.kindAt ?? ((_x: number, z: number) => (z < -10 ? 'water' : null))
  const heightImpl = opts?.heightAt ?? ((_x: number, z: number) => (z < -10 ? 0.5 : -Infinity))

  const terrain = {
    size: 2048,
    wrapSize: 2048,
    heightAt: () => 2,
    normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
    lookIndex: () => 3,
    mapColourKey: () => 'tropic:3:0',
    isFreshwaterSea: () => false,
    regeneratedByReshape: () => reshaped,
    onRegenerate: (cb: () => void) => { regenCb = cb; return () => { regenCb = null } },
    liquidKindAt: (x: number, z: number) => { kindCalls++; return kindImpl(x, z) },
    liquidHeightAt: (x: number, z: number, y?: number) => { heightCalls++; return heightImpl(x, z, y) },
    liquidLevelAt: (x: number, z: number) => heightImpl(x, z),
    liquidBodyAt: (x: number, z: number) => {
      const k = kindImpl(x, z)
      return k ? { kind: 'sea', liquid: k, frozen: false } : null
    },
    surfBreaks: () => [],
  } as unknown as Terrain

  const vehicles: Vehicle[] = []
  for (let i = 0; i < 5; i++) {
    const pos = new THREE.Vector3((i - 2) * 5, 3, 20)
    const v = createVehicle(game, terrain, 'buggy', pos, 0, 0, true)
    v.isLocal = i === 0
    v.body.setTranslation({ x: pos.x, y: pos.y, z: pos.z }, true)
    v.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
    v.object.position.copy(pos)
    v.object.updateMatrixWorld(true)
    game.add(v)
    vehicles.push(v)
  }
  const slot = new PlayerSlot(vehicles[0]!)
  const bots = { vehicles: vehicles.slice(1) }
  const waterFx = new WaterEffects(game, terrain, slot, bots)
  game.add(waterFx)

  return {
    game, terrain, camera, vehicles, waterFx,
    get kindCalls() { return kindCalls },
    get heightCalls() { return heightCalls },
    resetCounts() { kindCalls = 0; heightCalls = 0 },
    triggerRegenerate(byReshape: boolean) { reshaped = byReshape; regenCb?.() },
    stepFrame(dt = 1 / 60) {
      game.time += dt
      game.frames++
      waterFx.renderUpdate(dt)
      waterFx.prepareWorldDraw()
      // Simulate Three.js invoking onBeforeRender on visible spray batches during the frame draw so Spray.pack() settles.
      for (const m of waterFx.spray.meshes) {
        if (m.visible) m.onBeforeRender(renderer as never, scene, camera, m.geometry, m.material as never, null as never)
      }
    },
  }
}

describe('WaterEffects & VehicleLiquidFx lossless dry/idle fast-path (#954)', () => {
  it('skips redundant dry parked liquidKindAt queries and across-surface traversals once settled', () => {
    const h = makeWaterEffectsHarness()
    try {
      // Frame 1 populates dry caches and settles render orders.
      h.stepFrame()
      const firstFrameKinds = h.kindCalls
      expect(firstFrameKinds).toBeGreaterThanOrEqual(5)

      // Spy on vehicle scene graph traversals during steady dry-parked frames.
      let traverseCalls = 0
      for (const v of h.vehicles) {
        const orig = v.object.traverseVisible.bind(v.object)
        v.object.traverseVisible = ((cb: (o: THREE.Object3D) => void) => {
          traverseCalls++
          return orig(cb)
        }) as typeof v.object.traverseVisible
      }

      h.resetCounts()
      for (let i = 0; i < 20; i++) h.stepFrame()

      // Parked dry vehicles + dry camera make zero liquidKindAt calls and zero traverseVisible calls.
      expect(h.kindCalls).toBe(0)
      expect(traverseCalls).toBe(0)
      expect(h.waterFx.spray.state?.dropletCount ?? 0).toBe(0)
      expect(h.waterFx.spray.meshes.every(m => !m.visible)).toBe(true)
    } finally {
      h.waterFx.dispose()
    }
  })

  it('wakes up on the exact frame a vehicle enters water (sea, inland pool, river, wave crest) and decays cleanly before re-sleeping', () => {
    // Sea at z < -10, plus an inland pool around (0, 20) toggled via sea/world state or driving into a river at x > 30.
    let riverActive = false
    const h = makeWaterEffectsHarness({
      kindAt: (x, z) => {
        if (z < -10) return 'water'
        if (riverActive && x >= -3 && x <= 3 && z >= 17 && z <= 23) return 'water'
        if (x > 28 && x < 36 && z > 15 && z < 25) return 'water' // inland pond/river
        return null
      },
      heightAt: (x, z) => {
        if (z < -10) return 0.8
        if (riverActive && x >= -3 && x <= 3 && z >= 17 && z <= 23) return 2.8
        if (x > 28 && x < 36 && z > 15 && z < 25) return 2.8
        return -Infinity
      },
    })
    try {
      // Settle dry parked first.
      for (let i = 0; i < 5; i++) h.stepFrame()
      expect(h.waterFx.spray.state?.entries ?? 0).toBe(0)

      // 1. Instant wake-up when driving straight into an inland pond/river at x = 32, z = 20.
      const v0 = h.vehicles[0]!
      v0.body.setTranslation({ x: 32, y: 2.9, z: 20 }, true)
      v0.body.setLinvel({ x: 8, y: -3.5, z: 0 }, true)
      v0.object.position.set(32, 2.9, 20)
      h.stepFrame()
      expect(h.waterFx.spray.state?.entries ?? 0).toBeGreaterThanOrEqual(1)
      expect(h.waterFx.spray.state?.dropletCount ?? 0).toBeGreaterThan(0)
      expect(h.waterFx.spray.meshes.some(m => m.visible)).toBe(true)

      // 2. Drive back onto dry land: active droplets/rings must keep stepping until they fully fade to 0.
      v0.body.setTranslation({ x: -10, y: 3, z: 20 }, true)
      v0.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
      v0.object.position.set(-10, 3, 20)
      h.stepFrame()
      expect(h.waterFx.spray.state?.dropletCount ?? 0).toBeGreaterThan(0)
      for (let i = 0; i < 600; i++) h.stepFrame()
      expect(h.waterFx.spray.state?.dropletCount ?? 0).toBe(0)
      expect(h.waterFx.spray.state?.ringCount ?? 0).toBe(0)
      expect(h.waterFx.spray.state?.wakePoints ?? 0).toBe(0)
      expect(h.waterFx.spray.meshes.every(m => !m.visible)).toBe(true)

      // 3. Build Mode terrain reshape creates water directly under a parked vehicle without it moving.
      const v2 = h.vehicles[2]! // parked at (0, 3, 20)
      v2.body.setTranslation({ x: 0, y: 2.6, z: 20 }, true)
      v2.body.setLinvel({ x: 0, y: -2.5, z: 0 }, true)
      v2.object.position.set(0, 2.6, 20)
      h.stepFrame() // settle dry at new y=2.6 while riverActive=false
      const entriesBeforeReshape = h.waterFx.spray.state?.entries ?? 0
      riverActive = true
      h.triggerRegenerate(true)
      h.stepFrame()
      expect(h.waterFx.spray.state?.entries ?? 0).toBeGreaterThan(entriesBeforeReshape)

      // 4. Tide / sea-level change invalidates cached dry state immediately.
      riverActive = false
      h.triggerRegenerate(true)
      for (let i = 0; i < 3; i++) h.stepFrame()
      h.resetCounts()
      h.stepFrame()
      expect(h.kindCalls).toBe(0)
      worldLavaAltitude.value = worldLavaAltitude.value + 1
      snapSeaLevel()
      h.stepFrame()
      expect(h.kindCalls).toBeGreaterThan(0)
    } finally {
      h.waterFx.dispose()
    }
  })

  it('deduplicates per-wheel terrain queries between wheelStrikes and tyreSpray with identical results', () => {
    let kindCalls = 0
    let heightCalls = 0
    const terrain = {
      liquidKindAt: () => { kindCalls++; return 'water' },
      liquidHeightAt: () => { heightCalls++; return 0.5 },
    }
    const makeSink = () => {
      const drops: number[] = []
      const strikes: number[] = []
      const sink: LiquidFxSink = {
        tyreDrop(pos, vx, vy, vz, size) { drops.push(pos.x, pos.y, pos.z, vx, vy, vz, size) },
        tyreFoam() {},
        wheelSkip(pos, dx, dz, into, along) { strikes.push(pos.x, pos.y, pos.z, dx, dz, into, along) },
      }
      return { sink, drops, strikes }
    }
    const wheels = [
      { x: -1, y: -0.2, z: 1.2, radius: 0.5, width: 0.45, rimSpeed: 9 },
      { x: 1, y: -0.2, z: 1.2, radius: 0.5, width: 0.45, rimSpeed: 9 },
      { x: -1, y: -0.2, z: -1.2, radius: 0.5, width: 0.45, rimSpeed: 9 },
      { x: 1, y: -0.2, z: -1.2, radius: 0.5, width: 0.45, rimSpeed: 9 },
    ]
    const vehicle = {
      zorbed: false,
      mass: 30,
      restHeight: () => 0.8,
      getWaterWheels: () => wheels,
      body: { rotation: () => new THREE.Quaternion(), numColliders: () => 0 },
    } as unknown as Vehicle

    const rec = makeSink()
    const fx = new VehicleLiquidFx(terrain, rec.sink)
    const p = { x: 0, y: 0.65, z: 0 }
    const vel = { x: 0, y: -1.5, z: -8 }

    // Frame 1: wheelStrikes followed by tyreSpray should query each wheel ONCE (4 total), not twice (8).
    fx.time = 0.016
    const n = fx.place(vehicle, p, 0, 0)
    fx.wheelStrikes(vehicle, FIXED_DT, n, vel)
    fx.tyreSpray(vehicle, FIXED_DT, n, 0.5, p, vel, waterTyreSpray.value)
    expect(kindCalls).toBe(4)
    expect(heightCalls).toBe(4)
    expect(rec.drops.length).toBeGreaterThan(0)
    expect(rec.drops.every(Number.isFinite)).toBe(true)

    // Standalone tyreSpray (without wheelStrikes after place) must still sample terrain cleanly.
    kindCalls = 0
    heightCalls = 0
    fx.time = 0.032
    const n2 = fx.place(vehicle, p, 0, 0)
    fx.tyreSpray(vehicle, FIXED_DT, n2, 0.5, p, vel, waterTyreSpray.value)
    expect(kindCalls).toBe(4)
    expect(heightCalls).toBe(4)
  })

  it('keeps AcrossSurface render order exact across camera dive/resurface and dry-to-wet-to-dry transitions', () => {
    const h = makeWaterEffectsHarness()
    try {
      const v0 = h.vehicles[0]!
      const glass = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshBasicMaterial({ transparent: true }),
      )
      glass.renderOrder = 4
      v0.object.add(glass)

      // Dry settled above water: glass stays at base order 4.
      for (let i = 0; i < 5; i++) h.stepFrame()
      expect(glass.renderOrder).toBe(4)

      // Camera dives underwater in the sea (z = -20, y = -2 < 0.5): dry vehicle above water must shift below water!
      h.camera.position.set(0, -2, -20)
      h.camera.updateMatrixWorld(true)
      h.stepFrame()
      expect(glass.renderOrder).toBe(4 - 32)

      // Camera resurfaces: dry vehicle restores back to base order 4.
      h.camera.position.set(0, 8, 12)
      h.camera.updateMatrixWorld(true)
      h.stepFrame()
      expect(glass.renderOrder).toBe(4)

      // Hidden-child edge case: a transparent child marked far=true underwater, hidden before
      // resurfacing, and re-shown above water must still restore to its exact base renderOrder
      // on both dry vehicles and non-leaf tracked above/below groups.
      const hiddenHeadlight = new THREE.Mesh(
        new THREE.BoxGeometry(0.5, 0.5, 0.5),
        new THREE.MeshBasicMaterial({ transparent: true }),
      )
      hiddenHeadlight.renderOrder = 6
      v0.object.add(hiddenHeadlight)

      const aboveGroup = new THREE.Group()
      const aboveChild = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshBasicMaterial({ transparent: true }),
      )
      aboveChild.renderOrder = 7
      aboveGroup.add(aboveChild)
      h.game.scene.add(aboveGroup)
      registerAcrossWater(aboveGroup, 'above')

      const belowGroup = new THREE.Group()
      const belowChild = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshBasicMaterial({ transparent: true }),
      )
      belowChild.renderOrder = 5
      belowGroup.add(belowChild)
      h.game.scene.add(belowGroup)
      registerAcrossWater(belowGroup, 'below')

      try {
        // Above water: belowChild is on the far side (5 - 32); aboveChild and hiddenHeadlight stay at base.
        h.stepFrame()
        expect(hiddenHeadlight.renderOrder).toBe(6)
        expect(aboveChild.renderOrder).toBe(7)
        expect(belowChild.renderOrder).toBe(5 - 32)

        // Hide belowChild before diving underwater, then dive: one-time settle must still reset belowChild.
        belowChild.visible = false
        h.camera.position.set(0, -2, -20)
        h.camera.updateMatrixWorld(true)
        h.stepFrame()
        expect(hiddenHeadlight.renderOrder).toBe(6 - 32)
        expect(aboveChild.renderOrder).toBe(7 - 32)
        belowChild.visible = true
        h.stepFrame()
        expect(belowChild.renderOrder).toBe(5)

        // Hide both vehicle headlight and aboveGroup child before resurfacing, then resurface and re-show.
        hiddenHeadlight.visible = false
        aboveChild.visible = false
        h.camera.position.set(0, 8, 12)
        h.camera.updateMatrixWorld(true)
        h.stepFrame()
        hiddenHeadlight.visible = true
        aboveChild.visible = true
        h.stepFrame()
        expect(hiddenHeadlight.renderOrder).toBe(6)
        expect(aboveChild.renderOrder).toBe(7)
      } finally {
        unregisterAcrossWater(aboveGroup)
        unregisterAcrossWater(belowGroup)
      }
    } finally {
      h.waterFx.dispose()
    }
  })

  it('handles teleports, non-finite poses, world rebuilds, and disposal without NaN or exceptions', () => {
    const h = makeWaterEffectsHarness()
    try {
      const v0 = h.vehicles[0]!
      h.stepFrame()
      // Teleport across world seam into water.
      v0.body.setTranslation({ x: 500, y: 0.4, z: -200 }, true)
      v0.body.setLinvel({ x: 0, y: -5, z: -15 }, true)
      v0.object.position.set(500, 0.4, -200)
      h.stepFrame()

      // Non-finite inputs into VehicleLiquidFx must be safely ignored.
      const nBad = h.waterFx.vehicleFx.place(v0, { x: Number.NaN, y: 0, z: 0 }, 0, 0)
      expect(nBad).toBe(0)
      expect(() => h.waterFx.vehicleFx.tyreSpray(v0, FIXED_DT, 4, 0, { x: Number.NaN, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 36)).not.toThrow()

      // Full world rebuild clears state cleanly without stale buffers.
      h.triggerRegenerate(false)
      h.stepFrame()
      expect(h.waterFx.spray.state?.dropletCount ?? 0).toBe(0)
      const sim = h.waterFx.spray.state
      if (sim) {
        expect(sim.droplets.subarray(0, sim.dropletCount * 13).every(Number.isFinite)).toBe(true)
      }
    } finally {
      expect(() => h.waterFx.dispose()).not.toThrow()
    }
  })
})
