/**
 * Headlights under water are seen through the water, like the sea bed they light. The owner, on
 * v26.11.2405: a submerged vehicle's beams were drawn "on top of the water", undistorted, while
 * the lit terrain under them was refracted. What must stay true:
 *  - the half of a beam or pool beyond the surface sorts before the water and the near half after;
 *  - the two halves' weights split every fragment between them exactly once, on either side;
 *  - a submerged lamp's pool lies on the bed under transparent water (never opaque lava);
 *  - a submerged vehicle's mist cone reaches the seabed instead of collapsing at the water surface.
 */
import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import type { Game, System } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { attachVehicleEffects } from '../../src/vehicles/effects'
import { CONE_ORDER, CONE_ORDER_BEYOND_WATER, headlightCones } from '../../src/vehicles/effects/cones'
import { headlightsEnabled } from '../../src/vehicles/effects/headlights'
import { LAMP_POSES } from '../../src/vehicles/effects/lamps'
import { GroundPools, POOL_ORDER, POOL_ORDER_BEYOND_WATER } from '../../src/vehicles/effects/pools'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { qualityLevel } from '../../src/core/quality'
import { params } from '../../shared/params'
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
      expect(tints).toEqual([true])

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
      expect(tints).toEqual([false])
    } finally {
      pools.dispose()
    }
  })

  it('keeps a pool from a lamp above the water on the surface', () => {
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
      expect(pools.mesh.geometry.attributes.position.getY(0)).toBeGreaterThan(-0.01)
      expect(pools.mesh.geometry.attributes.poolBeneath.getX(0)).toBe(0)
    } finally {
      pools.dispose()
    }
  })

  it('reaches the seabed with submerged cones even when real headlights are off', ({ onTestFinished }) => {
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
    const sky = Object.assign(new T.Object3D(), { sunDirection: { value: new T.Vector3(0, -1, 0) } })
    scene.add(sky)
    const game = {
      scene, camera, frames: 1, renderer: { toneMappingExposure: 1 },
      add(s: System) { systems.push(s); return s },
      remove(s: System) { systems.splice(systems.indexOf(s), 1); s.dispose?.() },
    } as unknown as Game
    const water = 0, bed = -4
    const terrain = {
      size: 400, renderCellSize: 4,
      heightAt: () => bed,
      liquidHeightAt: () => water,
      liquidKindAt: () => 'water',
      normalAt: (_x: number, _z: number, out: T.Vector3) => out.set(0, 1, 0),
    } as unknown as Terrain

    const pose = LAMP_POSES.buggy
    const object = new T.Group()
    object.position.set(0, bed + pose.restHeight - pose.y, 0)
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
    try {
      const world = systems[0] as unknown as { update(dt: number): void }
      world.update(0)
      const near = scene.getObjectByName('headlight-cones') as T.InstancedMesh
      const far = scene.getObjectByName('headlight-cones-beyond-water') as T.InstancedMesh
      expect(near).toBeTruthy()
      expect(far).toBeTruthy()
      expect(near.visible).toBe(true)
      expect(far.visible).toBe(true)
      far.onBeforeRender({} as never, scene, camera, far.geometry, far.material as T.Material, scene as never)
      const m = new T.Matrix4()
      far.getMatrixAt(0, m)
      const length = Math.hypot(m.elements[8], m.elements[9], m.elements[10])
      expect(length).toBeGreaterThan(1)
    } finally {
      detach()
    }
  })
})
