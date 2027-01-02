/**
 * Unified smart orbit camera and tight roof-hugging aim reticle framing (#554).
 *
 * Verifies:
 *  - Production default (`camera.unifiedOrbit = 0`) preserves exact shipped #516 behaviour.
 *  - Beta preview (`camera.unifiedOrbit = 1`):
 *    1. Tight roof-hugging aim reticle keeps the reticle strictly above every vehicle roof across
 *       zoom levels and orbit pitches while keeping tires comfortably visible in frame.
 *    2. Ceiling-aware capped lift (`<= camera.maxArmLift`, default 2.2 m) stops outdoor cliff
 *       sky-rocketing and never lifts into cave ceilings, bridges, or Space Base overpasses.
 *    3. Cave `viewHeightAt` floor awareness prevents mountain heightmaps above caves from lifting
 *       or teleporting the lens into the cave roof.
 *    4. Lateral pillar whiskers distinguish thin Space Base columns (smooth pass-by easing) from
 *       solid walls/ceilings (immediate inward clamp).
 *    5. Underwater, waterline crossing, and spring-cave breach respect overhead ceilings cleanly
 *       with smooth frame-to-frame motion and finite transforms.
 *    6. `#637` tile-edge wrap, `#653` ride camera, and `#487` paused orbit remain intact.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import {
  ChaseCamera,
  camMaxArmLift,
  camPillarStability,
  camRoofMargin,
  camUnifiedOrbit,
  castCeilingClearance,
  clipCameraSmart,
  smartArmLift,
  unifiedAimClearance,
  vehicleAimClearance,
  vehicleRoofTop,
  type CameraVehicle,
} from '../../src/core/ChaseCamera'
import type { Game } from '../../src/core/Game'
import { GROUP_ALL, GROUP_TERRAIN, initPhysics, RAPIER, groups } from '../../src/core/physics'
import type { Terrain } from '../../src/world/Terrain'

beforeAll(initPhysics)
beforeEach(() => {
  for (const p of params.all().filter(p => p.def.group === 'Camera')) params.set(p.def.id, p.def.default)
})

function mockVehicle(kind: string, camOffset: number, zorbRadius = 0, y = 20): CameraVehicle {
  const object = new THREE.Object3D()
  object.position.set(0, y, 0)
  const ridePosition = new THREE.Object3D()
  const rideY = kind === 'cyber' ? 0.85 : kind === 'omega' ? 0.755 : kind === 'jet' ? 0.42 : kind === 'hovercraft' ? 0.69 : 0.94
  ridePosition.position.set(0, rideY, 0)
  object.add(ridePosition)
  object.updateMatrixWorld(true)
  return {
    kind,
    camOffset,
    object,
    ridePosition,
    zorb: { active: zorbRadius > 0, radius: zorbRadius },
    body: { isValid: () => true, linvel: () => ({ x: 0, y: 0, z: 0 }), translation: () => object.position },
  } as unknown as CameraVehicle
}

describe('unified smart orbit camera and tight aim framing (#554)', () => {
  it('enables unified orbit by default (1) with exact #516 parity when turned off (0)', () => {
    expect(camUnifiedOrbit.def.default).toBe(1)
    expect(camUnifiedOrbit.def.scope).toBe('client')
    expect(camMaxArmLift.def.default).toBeCloseTo(2.2, 5)
    expect(camRoofMargin.def.default).toBeCloseTo(0.38, 5)
    expect(camPillarStability.def.default).toBeCloseTo(0.75, 5)

    params.set('camera.unifiedOrbit', 0)
    expect(vehicleAimClearance(mockVehicle('omega', 3.5))).toBeCloseTo(2.1, 5)
    expect(vehicleAimClearance(mockVehicle('cyber', 3.5))).toBeCloseTo(2.2, 5)
  })

  it('hugs vehicle roofs tightly while keeping reticle unobstructed and tires visible across zoom levels and pitches', () => {
    params.set('camera.unifiedOrbit', 1)
    params.set('camera.mode', 2)

    const vehicles: [string, number, number][] = [
      ['buggy', 3, 0],
      ['omega', 3.5, 0],
      ['cyber', 3.5, 0],
      ['hovercraft', 2, 0],
      ['jet', 5, 0],
      ['buggy', 3, 5.25],
    ]
    const zooms = [1.5, 4.0, 6.25, 12.0]
    const pitches = [-40, -15, 0, 20, 45]

    for (const [kind, offset, zorbR] of vehicles) {
      const camera = new THREE.PerspectiveCamera(80, 16 / 9, 0.1, 1000)
      const game = { camera, input: { suspended: false } } as unknown as Game
      const terrain = { heightAt: () => -50 } as unknown as Terrain
      const chase = new ChaseCamera(game, terrain)
      const veh = mockVehicle(kind, offset, zorbR)
      chase.setVehicle(veh)

      const roof = vehicleRoofTop(veh)
      // At close level zoom, Omega/Cyber aim clearance drops well below old oversized 2.1..2.2 m.
      if (zorbR === 0 && (kind === 'omega' || kind === 'cyber')) {
        const closeClear = unifiedAimClearance(veh, offset + 1.5, 80, 0)
        expect(closeClear, kind).toBeGreaterThan(roof + 0.15)
        expect(closeClear, kind).toBeLessThan(1.75)
      }

      for (const dist of zooms) {
        params.set('camera.distance', dist)
        const totalDist = Math.max(offset, zorbR) + dist
        const halfFovSpan = totalDist * Math.tan((80 * Math.PI) / 360)
        for (const pitchDeg of pitches) {
          const pitchRad = (pitchDeg * Math.PI) / 180
          const internal = chase as unknown as { yaw: number; pitch: number; shownYaw: number; shownPitch: number; distance: number }
          internal.yaw = internal.shownYaw = 0
          internal.pitch = internal.shownPitch = pitchRad
          internal.distance = dist
          // Step enough frames for aimClear easing to settle.
          for (let i = 0; i < 40; i++) chase.update(1 / 60)

          const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion)
          const toVehicle = veh.object.position.clone().sub(camera.position)
          const originUp = toVehicle.dot(camUp)
          const roofWorld = veh.object.position.clone().add(new THREE.Vector3(0, roof, 0))
          // True world-up orbit pivot (#2104): the center aim reticle sits strictly above the
          // vehicle's actual world roof point at every pitch without tilting the pivot off-center.
          expect(roofWorld.sub(camera.position).dot(camUp), `${kind} zorb=${zorbR} d=${dist} pitch=${pitchDeg}`).toBeLessThan(0)
          expect(originUp, `${kind} zorb=${zorbR} d=${dist} pitch=${pitchDeg}`).toBeLessThan(-roof * Math.cos(pitchRad))

          // For non-Zorb wheeled/ground craft at level view, tires (-0.95 m) stay comfortably above bottom edge.
          if (zorbR === 0 && pitchDeg === 0) {
            const tireY = originUp - 0.95
            expect(tireY, `${kind} tires visible at d=${dist}`).toBeGreaterThan(-halfFovSpan * 0.92)
          }
        }
      }

      // First-person ride camera (#653) stays strictly locked to ridePosition.
      params.set('camera.mode', 1)
      chase.update(1 / 60)
      const rideWorld = veh.ridePosition!.getWorldPosition(new THREE.Vector3())
      expect(camera.position.distanceTo(rideWorld)).toBeLessThan(1e-4)
      params.set('camera.mode', 2)
      chase.dispose()
    }
  })

  it('caps outdoor cliff lift to maxArmLift and never lifts into cave ceilings or Space Base overpasses', () => {
    params.set('camera.unifiedOrbit', 1)
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    // Overpass / cavern ceiling at y = 4.2 (bottom face at y = 3.7).
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(20, 0.5, 20)
        .setTranslation(0, 4.2, 0)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    )
    // Solid cliff wall behind the vehicle at z = +4.5.
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(20, 15, 0.5)
        .setTranslation(0, 10, 5.0)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    )
    world.step()

    // 1) Outdoor cliff (no ceiling): smartArmLift stays strictly <= maxArmLift (2.2 m), never +10 m.
    const cliffTerrain = { heightAt: (_x: number, z: number) => (z > 4 ? 25 : 0) } as unknown as Terrain
    const outdoorLift = smartArmLift(
      cliffTerrain,
      null,
      new THREE.Vector3(0, 2.2, 0),
      new THREE.Vector3(0, 2.2, 9.25),
      1.2,
      camMaxArmLift.value,
    )
    expect(outdoorLift).toBeGreaterThan(1.4)
    expect(outdoorLift).toBeLessThanOrEqual(camMaxArmLift.value + 1e-6)

    // 2) Under low ceiling (y = 3.7 bottom face): castCeilingClearance stops lift into ceiling.
    const ceilDist = castCeilingClearance(world, 0, 2.6, 2.0, 5.0)
    expect(ceilDist).toBeCloseTo(1.1, 2)
    const underRoofLift = smartArmLift(
      cliffTerrain,
      world,
      new THREE.Vector3(0, 2.6, 0),
      new THREE.Vector3(0, 2.6, 4.0),
      1.2,
      camMaxArmLift.value,
    )
    expect(underRoofLift).toBeLessThanOrEqual(0.65)

    // 3) Integrated ChaseCamera inside a cave where heightAt() returns the mountain roof (+40 m)
    //    while viewHeightAt() returns the cave floor (0 m): camera stays inside cave (y < 3.7, z < 4.5).
    const camera = new THREE.PerspectiveCamera(80, 16 / 9, 0.1, 1000)
    const game = { camera, world, input: { suspended: false } } as unknown as Game
    const caveTerrain = {
      heightAt: () => 40,
      viewHeightAt: (_x: number, _z: number, y: number) => (y < 10 ? 0 : 40),
    } as unknown as Terrain
    const chase = new ChaseCamera(game, caveTerrain)
    const veh = mockVehicle('omega', 3.5, 0, 1.0)
    chase.setVehicle(veh)
    params.set('camera.mode', 2)
    for (let i = 0; i < 30; i++) chase.update(1 / 60)

    expect(Number.isFinite(camera.position.x + camera.position.y + camera.position.z)).toBe(true)
    expect(camera.position.y).toBeLessThan(3.7)
    expect(camera.position.y).toBeGreaterThanOrEqual(1.0)
    expect(camera.position.z).toBeLessThan(4.5)

    // Paused orbit inside the same cave also respects ceiling and wall cleanly.
    chase.orbitWhilePaused(15, -5)
    expect(camera.position.y).toBeLessThan(3.7)
    expect(camera.position.z).toBeLessThan(4.5)

    chase.dispose()
    world.free()
  })

  it('distinguishes thin Space Base columns from solid walls using lateral whiskers', () => {
    params.set('camera.unifiedOrbit', 1)
    const right = new THREE.Vector3(1, 0, 0)
    const pivot = new THREE.Vector3(0, 2.5, 0)
    const desired = new THREE.Vector3(0, 2.5, 9.25)
    const out = new THREE.Vector3()

    // Case A: Thin 0.36 m wide column centered at z = 4.5.
    const pillarWorld = new RAPIER.World({ x: 0, y: 0, z: 0 })
    pillarWorld.createCollider(
      RAPIER.ColliderDesc.cuboid(0.18, 6, 0.18)
        .setTranslation(0, 3, 4.5)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    )
    pillarWorld.step()
    const pillarHit = clipCameraSmart(pillarWorld, pivot, desired, 0.3, right, out)
    expect(pillarHit.clipped).toBe(true)
    expect(pillarHit.narrow).toBe(true)

    // Integrated ChaseCamera: brief 2-frame pass-by past the thin column eases smoothly instead of slamming to z < 4.5.
    const camPillar = new THREE.PerspectiveCamera(80, 16 / 9, 0.1, 1000)
    const gamePillar = { camera: camPillar, world: pillarWorld, input: { suspended: false } } as unknown as Game
    const flatTerrain = { heightAt: () => 0 } as unknown as Terrain
    const chasePillar = new ChaseCamera(gamePillar, flatTerrain)
    const vehPillar = mockVehicle('buggy', 3, 0, 1.0)
    vehPillar.object.position.set(4, 1.0, 0) // Start clear of pillar
    chasePillar.setVehicle(vehPillar)
    params.set('camera.mode', 2)
    chasePillar.update(1 / 60)
    const openZ = camPillar.position.z
    expect(openZ).toBeGreaterThan(8.5)

    // Slide behind the thin column for 2 frames: arm eases gently instead of snapping straight to 4.1 m.
    vehPillar.object.position.set(0, 1.0, 0)
    chasePillar.update(1 / 60)
    chasePillar.update(1 / 60)
    expect(camPillar.position.z).toBeGreaterThan(6.5)

    // Stay parked behind the column (> 0.6 s): smoothly clears in front of the column.
    for (let i = 0; i < 45; i++) chasePillar.update(1 / 60)
    expect(camPillar.position.z).toBeLessThan(4.8)
    chasePillar.dispose()
    pillarWorld.free()

    // Case B: Wide solid wall at z = 4.5 -> narrow === false and immediate inward clamp.
    const wallWorld = new RAPIER.World({ x: 0, y: 0, z: 0 })
    wallWorld.createCollider(
      RAPIER.ColliderDesc.cuboid(12, 6, 0.25)
        .setTranslation(0, 3, 4.5)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    )
    wallWorld.step()
    const wallHit = clipCameraSmart(wallWorld, pivot, desired, 0.3, right, out)
    expect(wallHit.clipped).toBe(true)
    expect(wallHit.narrow).toBe(false)

    const camWall = new THREE.PerspectiveCamera(80, 16 / 9, 0.1, 1000)
    const gameWall = { camera: camWall, world: wallWorld, input: { suspended: false } } as unknown as Game
    const chaseWall = new ChaseCamera(gameWall, flatTerrain)
    const vehWall = mockVehicle('buggy', 3, 0, 1.0)
    chaseWall.setVehicle(vehWall)
    params.set('camera.mode', 2)
    chaseWall.update(1 / 60)
    expect(camWall.position.z).toBeLessThan(4.25)
    chaseWall.dispose()
    wallWorld.free()
  })

  it('keeps waterline crossing smooth, respects spring-cave ceilings on breach, and preserves #637 wrap', () => {
    params.set('camera.unifiedOrbit', 1)

    // 1) Enclosed spring cave with water at y = 0 and rock roof at y = 4.2 (bottom at y = 3.7).
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(20, 0.5, 20)
        .setTranslation(0, 4.2, 0)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    )
    world.step()

    const camera = new THREE.PerspectiveCamera(80, 16 / 9, 0.1, 1000)
    const game = { camera, world, input: { suspended: false } } as unknown as Game
    const springTerrain = {
      wrapSize: 1024,
      heightAt: () => 25,
      viewHeightAt: (_x: number, _z: number, y: number) => (y < 10 ? -6 : 25),
      liquidHeightAt: () => 0,
      liquidKindAt: () => 'water',
    } as unknown as Terrain
    const chase = new ChaseCamera(game, springTerrain)
    const vel = { x: 0, y: 0, z: 0 }
    const veh = mockVehicle('hovercraft', 2, 0, -2.5)
    ;(veh as unknown as { body: { linvel: () => typeof vel } }).body.linvel = () => vel
    chase.setVehicle(veh)
    params.set('camera.mode', 0)

    // Rise smoothly from submerged (-2.5 m) across waterline (0 m) to +2.0 m inside the spring cave.
    chase.update(1 / 60)
    let prevY = camera.position.y
    for (let i = 1; i <= 90; i++) {
      const nextY = -2.5 + (4.5 * i) / 90
      vel.y = (nextY - veh.object.position.y) * 60
      veh.object.position.y = nextY
      chase.update(1 / 60)
      expect(Number.isFinite(camera.position.y)).toBe(true)
      // Smooth waterline transition: zero violent single-frame snap.
      expect(Math.abs(camera.position.y - prevY)).toBeLessThan(0.8)
      // Never clips above the spring-cave rock roof (bottom face y = 3.7).
      expect(camera.position.y).toBeLessThan(3.7)
      prevY = camera.position.y
    }

    // 2) #637 tile-edge seam wrap parity: shift + cinematic wrap stay on the player's tile copy.
    const beforeX = camera.position.x
    veh.object.position.x += 1024
    chase.shift(1024, 0)
    chase.update(1 / 60)
    expect(camera.position.x - beforeX).toBeGreaterThan(1020)

    chase.setCinematicPose(new THREE.Vector3(veh.object.position.x + 1024 + 5, 3, 5), new THREE.Vector3(veh.object.position.x + 1024, 1, 0))
    chase.update(1 / 60)
    expect(Math.abs(camera.position.x - veh.object.position.x)).toBeLessThan(50)

    chase.dispose()
    world.free()
  })

  it('ignores outdoor Rapier HeightField undersides in ceiling probes, handles rock-embedded whiskers, and caps close-zoom cave pitch/lift', () => {
    params.set('camera.unifiedOrbit', 1)

    // 1) Real Rapier HeightField rising hill behind the vehicle (z > 2 rises from 0 to +4 m).
    const hfWorld = new RAPIER.World({ x: 0, y: 0, z: 0 })
    const rows = 20, cols = 20
    const heights = new Float32Array((rows + 1) * (cols + 1))
    const hillHeight = (_x: number, z: number) => (z > 2 ? Math.min(4, (z - 2) * 0.5) : 0)
    // Rapier HeightField column-major: index = r + c * (rows + 1), x spans [-20, 20], z spans [-20, 20].
    for (let c = 0; c <= cols; c++) {
      const z = -20 + (40 * c) / cols
      for (let r = 0; r <= rows; r++) {
        const x = -20 + (40 * r) / rows
        heights[r + c * (rows + 1)] = hillHeight(x, z)
      }
    }
    hfWorld.createCollider(
      RAPIER.ColliderDesc.heightfield(rows, cols, heights, { x: 40, y: 1, z: 40 })
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    )
    hfWorld.step()

    // Upward probe starting below the HeightField hill must ignore the HeightField underside.
    expect(castCeilingClearance(hfWorld, 0, 1.0, 8.0, 10.0)).toBe(Infinity)

    // smartArmLift on the real HeightField rising hill lifts smoothly up to cap (not blocked by HeightField).
    const hillTerrain = { heightAt: hillHeight } as unknown as Terrain
    const lift = smartArmLift(
      hillTerrain,
      hfWorld,
      new THREE.Vector3(0, 2.0, 0),
      new THREE.Vector3(0, 2.0, 9.0),
      1.2,
      camMaxArmLift.value,
    )
    expect(lift).toBeGreaterThan(1.4)
    expect(lift).toBeLessThanOrEqual(camMaxArmLift.value + 1e-6)
    hfWorld.free()

    // 2) Lateral whiskers starting inside solid rock must return narrow === false (never false-clear).
    //    Center pivot (0, 2, 0) is open and hits a central obstacle at z = 4.5, while side walls
    //    embed both whisker origins (x = +-0.25, z = 0) inside solid rock.
    const rockWorld = new RAPIER.World({ x: 0, y: 0, z: 0 })
    rockWorld.createCollider(
      RAPIER.ColliderDesc.cuboid(0.18, 6, 0.18)
        .setTranslation(0, 2, 4.5)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    )
    for (const side of [-1, 1]) {
      rockWorld.createCollider(
        RAPIER.ColliderDesc.cuboid(0.15, 4, 0.4)
          .setTranslation(side * 0.3, 2, 0)
          .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
      )
    }
    rockWorld.step()
    const rockOut = new THREE.Vector3()
    const rockHit = clipCameraSmart(
      rockWorld,
      new THREE.Vector3(0, 2, 0),
      new THREE.Vector3(0, 2, 9),
      0.12,
      new THREE.Vector3(1, 0, 0),
      rockOut,
    )
    expect(rockHit.clipped).toBe(true)
    expect(rockHit.narrow).toBe(false)
    rockWorld.free()

    // 3) Close-zoom chase inside a flat cave under a steep exterior mountain:
    //    near-plane floor lift stays below cave ceiling and slope pitch follows cave floor, not mountain roof.
    const caveWorld = new RAPIER.World({ x: 0, y: 0, z: 0 })
    caveWorld.createCollider(
      RAPIER.ColliderDesc.cuboid(40, 0.5, 40)
        .setTranslation(0, 4.1, 0)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    )
    caveWorld.step()
    const camera = new THREE.PerspectiveCamera(80, 16 / 9, 0.1, 1000)
    const game = { camera, world: caveWorld, input: { suspended: false } } as unknown as Game
    const steepRoofTerrain = {
      heightAt: (_x: number, z: number) => 30 + z * 1.5, // Steep mountain outside
      viewHeightAt: (_x: number, _z: number, y: number) => (y < 10 ? 0 : 30), // Flat cave floor inside
    } as unknown as Terrain
    const chase = new ChaseCamera(game, steepRoofTerrain)
    const vel = { x: 0, y: 0, z: -12 }
    const veh = mockVehicle('buggy', 3, 0, 0.8)
    ;(veh as unknown as { body: { linvel: () => typeof vel } }).body.linvel = () => vel
    chase.setVehicle(veh)
    params.set('camera.mode', 0)
    params.set('camera.distance', 2.0) // close > 0 triggers near-plane floor check
    for (let i = 0; i < 60; i++) {
      veh.object.position.z -= 12 / 60
      chase.update(1 / 60)
      expect(camera.position.y).toBeLessThan(3.6)
    }
    // Flat cave floor -> camera pitch stays near level (not pitched steeply by the exterior mountain slope).
    const fwd = camera.getWorldDirection(new THREE.Vector3())
    expect(Math.abs(fwd.y)).toBeLessThan(0.18)
    chase.dispose()
    caveWorld.free()
  })

  it('lifts cleanly out of flat ground when aiming steeply upward instead of pulling inside the rear chassis', () => {
    const flatTerrain = { heightAt: () => 0 }
    // Vehicle pivot at y = 2.0, camera pitched steeply upward so desired.y dips 3.3 m below pivot (-1.3 m underground).
    const pivot = new THREE.Vector3(0, 2.0, 0)
    const desired = new THREE.Vector3(0, -1.3, 5.8)
    const lift = smartArmLift(flatTerrain, null, pivot, desired, 0.8, 2.2)
    // Must recover all the way to ground + clearance (0.8 m -> lift = 2.1 m), not saturate underground.
    expect(desired.y + lift).toBeGreaterThanOrEqual(0.79)

    // Still caps obstacle lift above pivot on a rising cliff (desired.y >= pivot.y).
    const cliffTerrain = { heightAt: (_x: number, z: number) => Math.max(0, z * 1.2) }
    const levelDesired = new THREE.Vector3(0, 2.0, 8.0)
    const cliffLift = smartArmLift(cliffTerrain, null, pivot, levelDesired, 0.8, 2.2)
    expect(cliffLift).toBeLessThanOrEqual(2.2)
  })
})
