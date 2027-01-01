/**
 * Headlights under water are seen through the water, like the sea bed they light. The owner, on
 * v26.11.2405: a submerged vehicle's beams were drawn "on top of the water", undistorted, while
 * the lit terrain under them was refracted. What must stay true:
 *  - the half of a beam or pool beyond the surface sorts before the water and the near half after;
 *  - the two halves' weights split every fragment between them exactly once, on either side;
 *  - a submerged lamp's pool lies on the bed under transparent water (never opaque lava);
 *  - a submerged vehicle's mist cone reaches the seabed instead of collapsing at the water surface;
 *  - a beam from a lamp above the water ends at the surface, and its pool lies on the bed, never on the water.
 */
import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import type { Game, System } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { attachVehicleEffects, samplePlanktonSources, type PlanktonSource } from '../../src/vehicles/effects'
import { CONE_ORDER, CONE_ORDER_BEYOND_WATER, CONE_ROOT, headlightCones, underwaterConeRoot } from '../../src/vehicles/effects/cones'
import { headlightsEnabled } from '../../src/vehicles/effects/headlights'
import { LAMP_POSES, lampPitch } from '../../src/vehicles/effects/lamps'
import { GroundPools, POOL_ORDER, POOL_ORDER_BEYOND_WATER } from '../../src/vehicles/effects/pools'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { qualityLevel } from '../../src/core/quality'
import { params } from '../../shared/params'
import { underwaterReachScale } from '../../shared/previewParams'
import { orderFor } from '../../src/world/water/acrossSurface'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { beyondSurface } from '../../src/world/water/sideOfSurface'

describe('lamps across the water surface', () => {
  it('draws the far half before the water and the near half after it', () => {
    for (const [near, far] of [[CONE_ORDER, CONE_ORDER_BEYOND_WATER], [POOL_ORDER, POOL_ORDER_BEYOND_WATER]]) {
      expect(far).toBe(orderFor(near, true))
      expect(far).toBeLessThan(WATER_RENDER_ORDER)
      expect(near).toBeGreaterThan(WATER_RENDER_ORDER)
    }
  })

  it('gives every fragment to exactly one half, on the right side', () => {
    for (const below of [0, 1]) for (let y = -3; y <= 3; y += 0.05) {
      const far = beyondSurface(y, 0, below)
      expect(far).toBeGreaterThanOrEqual(0)
      expect(far).toBeLessThanOrEqual(1)
      // Well clear of the surface: all in one half.
      if (y < -0.2) expect(far).toBe(below ? 0 : 1)
      if (y > 0.2) expect(far).toBe(below ? 1 : 0)
    }
  })

  it('lays a submerged lamp\'s pool on the bed under transparent water and keeps opaque lava on top', () => {
    const pools = new GroundPools(2)
    const object = new T.Object3D()
    const pose = LAMP_POSES.buggy
    const water = 0, bed = -4
    object.position.set(0, bed + pose.restHeight - pose.y, 0)
    object.updateMatrixWorld(true)
    const tints: boolean[] = []
    try {
      pools.update(
        [{ object, pose, size: 1, strength: 1 }],
        new T.Vector3(0, 5, 10),
        () => water,
        (_x, _z, out, beneath) => { tints.push(Boolean(beneath)); out.r = out.g = out.b = 0.5 },
        4,
        0,
        () => bed,
      )
      expect(pools.drawn).toBe(1)
      const y = pools.mesh.geometry.attributes.position.getY(0)
      expect(y).toBeLessThan(bed + 0.5)
      expect(pools.mesh.geometry.attributes.poolBeneath.getX(0)).toBe(1)
      expect(tints.length).toBeGreaterThan(0)
      expect(tints.every(Boolean)).toBe(true)

      // Opaque lava returns liquid height as groundAt, so the pool remains on the lava surface.
      tints.length = 0
      object.position.set(0, water + pose.restHeight - pose.y, 0)
      object.updateMatrixWorld(true)
      pools.update(
        [{ object, pose, size: 1, strength: 1 }],
        new T.Vector3(0, 5, 10),
        () => water,
        (_x, _z, out, beneath) => { tints.push(Boolean(beneath)); out.r = out.g = out.b = 0.5 },
        4,
        0,
        () => water,
      )
      expect(pools.drawn).toBe(1)
      expect(pools.mesh.geometry.attributes.poolBeneath.getX(0)).toBe(0)
      expect(tints.length).toBeGreaterThan(0)
      expect(tints.every((v) => !v)).toBe(true)
    } finally {
      pools.dispose()
    }
  })

  it('lays a pool from a lamp above the water on the bed, never on the surface', () => {
    const pools = new GroundPools(2)
    const object = new T.Object3D()
    const pose = LAMP_POSES.buggy
    object.position.set(0, 0.5, 0)
    object.updateMatrixWorld(true)
    try {
      pools.update(
        [{ object, pose, size: 1, strength: 1 }],
        new T.Vector3(0, 5, 10),
        () => 0,
        (_x, _z, out) => { out.r = out.g = out.b = 0.5 },
        4,
        0,
        () => -0.5,
      )
      expect(pools.drawn).toBe(1)
      // No lit patch on the water (the owner, 4 December 2026, #277): the light is on the bed,
      // drawn before the water so the water tints and absorbs it.
      expect(pools.mesh.geometry.attributes.position.getY(0)).toBeLessThan(-0.4)
      expect(pools.mesh.geometry.attributes.poolBeneath.getX(0)).toBe(1)
    } finally {
      pools.dispose()
    }
  })

  /** A buggy with its front lamps `lampHeight` metres above a 4 m deep sea, and its cone batch written once. */
  function coneRig(lampHeight: number, onTestFinished: (fn: () => void) => void, water = 0) {
    const prevLights = headlightsEnabled.value, prevCones = headlightCones.value, prevQuality = qualityLevel.value
    onTestFinished(() => {
      headlightsEnabled.value = prevLights
      params.set(headlightCones.def.id, prevCones)
      qualityLevel.value = prevQuality
    })
    headlightsEnabled.value = false
    params.set(headlightCones.def.id, 1)
    qualityLevel.value = 1

    const systems: System[] = []
    const camera = new T.PerspectiveCamera()
    camera.position.set(0, 4, 10)
    camera.updateMatrixWorld(true)
    const scene = new T.Scene()
    scene.userData.headlightLevel=1
    const game = {
      scene, camera, frames: 1, renderer: { toneMappingExposure: 1 },
      add(s: System) { systems.push(s); return s },
      remove(s: System) { systems.splice(systems.indexOf(s), 1); s.dispose?.() },
    } as unknown as Game
    const bed = water - 4
    const terrain = {
      size: 400, renderCellSize: 4,
      heightAt: () => bed,
      liquidHeightAt: () => water,
      liquidLevelAt: () => water,
      liquidKindAt: () => 'water',
      normalAt: (_x: number, _z: number, out: T.Vector3) => out.set(0, 1, 0),
    } as unknown as Terrain

    const pose = LAMP_POSES.buggy
    const object = new T.Group()
    object.position.set(0, water + lampHeight - pose.y, 0)
    object.updateMatrixWorld(true)
    scene.add(object)
    const vehicle = {
      kind: 'buggy', object,
      body: { translation: () => ({ x: 0, y: object.position.y, z: 0 }), linvel: () => ({ x: 0, y: 0, z: 0 }) },
      prevPos: new T.Vector3(), currPos: new T.Vector3(),
      input: { x: 0, y: 0, z: 0, brakes: false, special: false },
      colors: { accent: '#40c0ff' }, wheelsGrounded: 4, wingsOpen: false, landedThisStep: false, landingImpact: 0, zorbed: false,
    } as unknown as Vehicle

    const detach = attachVehicleEffects(game, terrain, vehicle, { local: true })
    onTestFinished(detach)
    const world = systems[0] as unknown as { update(dt: number): void }
    world.update(1)
    const near = scene.getObjectByName('headlight-cones') as T.InstancedMesh
    const far = scene.getObjectByName('headlight-cones-beyond-water') as T.InstancedMesh
    far.onBeforeRender({} as never, scene, camera, far.geometry, far.material as T.Material, scene as never)
    const m = new T.Matrix4()
    far.getMatrixAt(0, m)
    const lampWater = far.geometry.getAttribute('lampWater')
    return { game, world, vehicle, near, far, length: Math.hypot(m.elements[8], m.elements[9], m.elements[10]), wet: lampWater.getX(0), sea: lampWater.getY(0), inlandLevel: lampWater.getZ(0), root: lampWater.getW(0), pose }
  }

  it('limits plankton flares and parting to active submerged lamps and moving hulls', ({ onTestFinished }) => {
    const { game, world, vehicle } = coneRig(-3, onTestFinished)
    const sample: PlanktonSource = {
      hull: new T.Vector3(), velocity: new T.Vector4(), axis: new T.Vector4(),
      lamps: [new T.Vector4(), new T.Vector4()],
    }
    samplePlanktonSources(game, [sample])
    expect(sample.velocity.w).toBe(0)
    expect(sample.lamps.every(p => p.w > 0 && p.w <= 1)).toBe(true)
    expect(sample.axis.w).toBeGreaterThan(0)
    expect(sample.axis.w).toBeLessThan(1)

    vehicle.body.linvel = () => ({ x: 50, y: 0, z: -50 })
    params.set(headlightCones.def.id, 0)
    game.scene.userData.headlightLevel = 0
    ;(game as { frames: number }).frames++
    world.update(1)
    samplePlanktonSources(game, [sample])
    expect(sample.velocity.w).toBeGreaterThan(0)
    expect(sample.velocity.w).toBeLessThanOrEqual(1)
    expect(sample.velocity.toArray().every(Number.isFinite)).toBe(true)
    expect(sample.lamps.every(p => p.w === 0)).toBe(true)

    params.set(headlightCones.def.id, 1)
    vehicle.object.position.y = 8
    game.scene.userData.headlightLevel = 1
    ;(game as { frames: number }).frames++
    world.update(1)
    samplePlanktonSources(game, [sample])
    expect(sample.velocity.w).toBe(0)
    expect(sample.lamps.every(p => p.w === 0)).toBe(true)
  })

  it('reaches the seabed with submerged cones even when real headlights are off', ({ onTestFinished }) => {
    // The lamp rests a buggy's height over the bed, 4 m down.
    const rig = coneRig(-4 + LAMP_POSES.buggy.restHeight, onTestFinished)
    expect(rig.near.visible).toBe(true)
    expect(rig.far.visible).toBe(true)
    expect(rig.length).toBeGreaterThan(1)
    // A lamp under water: its beam is kept under the surface, where it lights the bed.
    expect(rig.wet).toBe(1)
    expect(rig.sea).toBe(1)
  })

  it('clips a submerged high beam to its lake surface above sea level', ({ onTestFinished }) => {
    const old = underwaterReachScale.value
    onTestFinished(() => { underwaterReachScale.value = old })
    underwaterReachScale.value = underwaterReachScale.def.default
    const rig = coneRig(-2, onTestFinished, 35)
    expect(rig.wet).toBe(1)
    expect(rig.sea).toBe(0)
    expect(rig.inlandLevel).toBeCloseTo(35)
  })

  it('lets a long submerged beam reach full strength near the lamp', ({ onTestFinished }) => {
    const rig = coneRig(-1, onTestFinished)
    expect(rig.length * CONE_ROOT).toBeGreaterThan(underwaterConeRoot.value)
    expect(rig.length * rig.root).toBeCloseTo(underwaterConeRoot.value)
  })

  it('keeps the upper submerged beam visible when the axis hits the bed at the lamp', ({ onTestFinished }) => {
    const clearance = .02
    const rig = coneRig(-4 + clearance, onTestFinished)
    expect(clearance / Math.sin(lampPitch(rig.pose, underwaterReachScale.value))).toBeLessThan(underwaterConeRoot.value)
    expect(rig.length * rig.root).toBeCloseTo(underwaterConeRoot.value)
    expect(rig.wet).toBe(1)
  })

  it('ends a beam from above the water at the surface, not in the deep under it', ({ onTestFinished }) => {
    // The owner, 4 December 2026 (#277): a hovercraft's beam must not slice into deep water.
    const height = 1
    const rig = coneRig(height, onTestFinished)
    // Along the axis, the surface is the lamp's height over its sine of pitch away; the bed is 5 m down.
    const toSurface = height / Math.sin(lampPitch(rig.pose)), toBed = (height + 4) / Math.sin(lampPitch(rig.pose))
    expect(rig.length).toBeCloseTo(toSurface, 1)
    expect(rig.length).toBeLessThan(toBed / 2)
    // A lamp in the air over the sea: the shader clips its beam to the air.
    expect(rig.wet).toBe(0)
    expect(rig.sea).toBe(1)
    expect(rig.root).toBeCloseTo(CONE_ROOT)
  })
})
