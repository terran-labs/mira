import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { ChaseCamera, armLift, camClearance, camDistance, camMode, constrainCamera, type CameraVehicle } from '../../src/core/ChaseCamera'
import { RAPIER, initPhysics } from '../../src/core/physics'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { Omega } from '../../src/vehicles/omega/Omega'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { Jet } from '../../src/vehicles/Jet'
import { cameraInLava } from '../../src/world/water/daylight'
import { Underwater, waterUnderwater } from '../../src/world/water/underwater'

function lavaCalderaTerrain(surfaceY = 10, bedY = -6): Terrain {
  return {
    size: 2048,
    heightAt: () => bedY,
    normalAt: (_x: number, _z: number, out = new THREE.Vector3()) => out.set(0, 1, 0),
    liquidHeightAt: () => surfaceY,
    liquidKindAt: () => 'lava' as const,
    hasLava: () => true,
  } as unknown as Terrain
}

function makeDummyGame(world: RAPIER.World): Game {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
  return {
    scene,
    camera,
    world,
    input: { state: { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, boost: false, fire: false, throttle: 0 } },
    add: () => {},
    remove: () => {},
  } as unknown as Game
}

function makeMockCameraVehicle(kind: string, pos: THREE.Vector3, subLavaCamera?: boolean): CameraVehicle {
  const object = new THREE.Object3D()
  object.position.copy(pos)
  return {
    kind,
    subLavaCamera,
    object,
    body: { linvel: () => ({ x: 0, y: 0, z: 0 }) },
  } as unknown as CameraVehicle
}

const prevUnderwater = waterUnderwater.value
const prevMode = camMode.value
const prevDist = camDistance.value

afterEach(() => {
  waterUnderwater.value = prevUnderwater
  camMode.value = prevMode
  camDistance.value = prevDist
  cameraInLava.value = 0
})

describe('Omega-only sub-lava furnace exploration (#477)', () => {
  it('allows constrainCamera and armLift below lava only when subLava=true', () => {
    waterUnderwater.value = true
    const terrain = lavaCalderaTerrain(10, -8)
    const pivot = new THREE.Vector3(0, -4, 0)
    const desired = new THREE.Vector3(0, -2, 8)
    const clearance = 0.6

    // Non-Omega vehicles (default subLava=false): strictly clamped above the lava surface.
    const clamped = constrainCamera(terrain, pivot, desired, clearance, 0, new THREE.Vector3(), false)
    expect(clamped.y).toBeGreaterThanOrEqual(10 + clearance - 1e-4)
    expect(armLift(terrain, pivot, desired, clearance, 20, 0.2, false)).toBeGreaterThan(10)

    // Omega (subLava=true): camera descends cleanly inside the lava basin, staying above the caldera bed.
    const submerged = constrainCamera(terrain, pivot, desired, clearance, 0, new THREE.Vector3(), true)
    expect(submerged.y).toBeLessThan(10)
    expect(submerged.y).toBeCloseTo(-2, 4)
    expect(armLift(terrain, pivot, desired, clearance, 20, 0.2, true)).toBe(0)
  })

  it('follows Omega beneath lava in ChaseCamera while keeping Buggy, Cyber, Hovercraft and Jet above lava', () => {
    waterUnderwater.value = true
    camMode.value = 0
    camDistance.value = 6
    const terrain = lavaCalderaTerrain(10, -10)
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    const scene = new THREE.Scene()
    const input = { suspended: false, typing: false }
    const chase = new ChaseCamera({ scene, camera, input } as unknown as Game, terrain)

    const deepPose = new THREE.Vector3(0, -5, 0)

    // Omega: chase camera follows underneath lava surface (y < 10) while clearing caldera bed (y > -10).
    const omegaTarget = makeMockCameraVehicle('omega', deepPose, true)
    chase.setVehicle(omegaTarget)
    for (let i = 0; i < 60; i++) chase.update(1 / 60)
    expect(camera.position.y).toBeLessThan(10)
    expect(camera.position.y).toBeGreaterThan(-10)

    // Every other vehicle kind stays strictly above the lava surface.
    for (const kind of ['buggy', 'cyber', 'hovercraft', 'jet']) {
      const other = makeMockCameraVehicle(kind, deepPose, undefined)
      chase.setVehicle(other)
      for (let i = 0; i < 60; i++) chase.update(1 / 60)
      expect(camera.position.y, `${kind} stays above lava surface`).toBeGreaterThanOrEqual(10 + camClearance.value - 0.05)
    }

    chase.dispose()
  })

  it('sets subLavaCamera exclusively on Omega and auto-seals Omega windows/roof in lava', async () => {
    await initPhysics()
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const terrain = lavaCalderaTerrain(10, -2)
    // Solid caldera floor at y = -2 so vehicles rest cleanly on the bed under lava.
    const floorBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -3, 0))
    world.createCollider(RAPIER.ColliderDesc.cuboid(100, 1, 100), floorBody)
    const game = makeDummyGame(world)

    const omega = new Omega(game, terrain, new THREE.Vector3(0, 0.5, 0), 0)
    const buggy = new MiraBuggy(game, terrain, new THREE.Vector3(10, 0, 0), 0)
    const cyber = new Cyber(game, terrain, new THREE.Vector3(20, 0, 0), 0)
    const hover = new Hovercraft(game, terrain, new THREE.Vector3(30, 0, 0), 0)
    const jet = new Jet(game, terrain, new THREE.Vector3(40, 0, 0), 0)

    try {
      expect(omega.subLavaCamera).toBe(true)
      expect((buggy as unknown as { subLavaCamera?: boolean }).subLavaCamera).toBeFalsy()
      expect((cyber as unknown as { subLavaCamera?: boolean }).subLavaCamera).toBeFalsy()
      expect((hover as unknown as { subLavaCamera?: boolean }).subLavaCamera).toBeFalsy()
      expect((jet as unknown as { subLavaCamera?: boolean }).subLavaCamera).toBeFalsy()

      // Even if the player had requested the roof open, driving into lava auto-seals Omega and keeps cockpitCutout active.
      omega.roofOpen = 1
      omega.input.special = true
      for (let i = 0; i < 120; i++) {
        omega.fixedUpdate(1 / 60)
        world.step()
      }
      expect(omega.underwaterSeal).toBe(true)
      expect(omega.roofOpen).toBeLessThan(0.05)
      expect(omega.cockpitCutout()).not.toBeNull()
    } finally {
      omega.dispose()
      buggy.dispose()
      cyber.dispose()
      hover.dispose()
      jet.dispose()
      world.free()
    }
  })

  it('activates glowing liquid furnace lighting in lava and cleanly restores full RGB on exit', () => {
    waterUnderwater.value = true
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    const sun = new THREE.DirectionalLight(0xffffff, 2)
    const hemi = new THREE.HemisphereLight(0xaaccff, 0x334455, 0.8)
    scene.add(sun, hemi)
    scene.environmentIntensity = 0.7

    const origSunR = sun.color.r, origSunG = sun.color.g, origSunB = sun.color.b
    const origHemiR = hemi.color.r, origHemiG = hemi.color.g, origHemiB = hemi.color.b
    const origGndR = hemi.groundColor.r, origGndG = hemi.groundColor.g, origGndB = hemi.groundColor.b

    const terrain = lavaCalderaTerrain(0, -10)
    const effect = new Underwater({ scene, camera } as unknown as Game, terrain)

    try {
      // Submerge camera deep inside lava (away from the per-pixel split band).
      camera.position.set(0, -4, 0)
      for (let i = 0; i < 30; i++) effect.update(1 / 60)

      expect(cameraInLava.value).toBe(1)
      expect(effect.amount).toBe(1)
      // Furnace lighting shifts directional/hemisphere strongly toward fiery orange-gold (red up, blue down).
      expect(sun.color.r).toBeGreaterThan(origSunR)
      expect(sun.color.b).toBeLessThan(origSunB * 0.5)
      expect(hemi.groundColor.r).toBeGreaterThan(origGndR)
      expect(hemi.groundColor.b).toBeLessThan(origGndB * 0.5)

      // Exit lava completely and verify exact RGB & intensity restoration (no residual orange tint!).
      camera.position.set(0, 4, 0)
      for (let i = 0; i < 30; i++) effect.update(1 / 60)

      expect(cameraInLava.value).toBe(0)
      expect(effect.amount).toBe(0)
      expect(sun.intensity).toBeCloseTo(2, 5)
      expect(sun.color.r).toBeCloseTo(origSunR, 5)
      expect(sun.color.g).toBeCloseTo(origSunG, 5)
      expect(sun.color.b).toBeCloseTo(origSunB, 5)
      expect(hemi.intensity).toBeCloseTo(0.8, 5)
      expect(hemi.color.r).toBeCloseTo(origHemiR, 5)
      expect(hemi.color.g).toBeCloseTo(origHemiG, 5)
      expect(hemi.color.b).toBeCloseTo(origHemiB, 5)
      expect(hemi.groundColor.r).toBeCloseTo(origGndR, 5)
      expect(hemi.groundColor.g).toBeCloseTo(origGndG, 5)
      expect(hemi.groundColor.b).toBeCloseTo(origGndB, 5)
      expect(scene.environmentIntensity).toBeCloseTo(0.7, 5)
    } finally {
      effect.dispose()
      expect(cameraInLava.value).toBe(0)
    }
  })
})
