/**
 * Issue 713's rock hold must change nothing on open ground. A camera that follows a car over
 * rolling hills, and is orbited round it, takes exactly the same path, frame for frame, with the
 * hold on (`camera.rockHold` 1) as with it off (0, the camera before #713). The bug this catches:
 * the hold's probes engaging against the terrain's heightfield and making the everyday chase
 * camera pop (v26.12.1502 staging, world 2 seed a: maxPop 0.087 before, 0.693 with the first fix).
 * A solid far away from the drive must not change it either.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { ChaseCamera, camRockHold, type CameraVehicle } from '../../src/core/ChaseCamera'
import type { Game } from '../../src/core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import type { Terrain } from '../../src/world/Terrain'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all().filter(p => p.def.group === 'Camera')) params.set(p.def.id, p.def.default)
})

const N = 128, CELL = 2, EXTENT = N * CELL
/** Rolling hills with a steep bank, the kind of ground the chase camera rides every day. */
const hill = (x: number, z: number) => 6 * Math.sin(x * 0.05) * Math.cos(z * 0.04) + 3 * Math.sin((x + z) * 0.11) + Math.max(0, x - 40) * 0.6

function hillsWorld(): RAPIER.World {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
  // Rapier: column major, rows along local Z, scale is the full extent, centred on the origin.
  const heights = new Float32Array((N + 1) * (N + 1))
  for (let ix = 0; ix <= N; ix++) for (let iz = 0; iz <= N; iz++) {
    heights[iz + ix * (N + 1)] = hill(ix * CELL - EXTENT / 2, iz * CELL - EXTENT / 2)
  }
  world.createCollider(RAPIER.ColliderDesc.heightfield(N, N, heights, { x: EXTENT, y: 1, z: EXTENT })
    .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  // A solid far from the drive: present in the world, never near the camera.
  world.createCollider(RAPIER.ColliderDesc.cuboid(3, 6, 3).setTranslation(110, 10, 110)
    .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  world.step()
  return world
}

/** Every frame's lens position, orientation and near plane for one drive and orbit. */
function drive(hold: number): number[] {
  // Each run starts from the same settings: the drive below changes the zoom as it goes.
  for (const p of params.all().filter(p => p.def.group === 'Camera')) params.set(p.def.id, p.def.default)
  params.set(camRockHold.def.id, hold)
  const world = hillsWorld()
  const camera = new THREE.PerspectiveCamera(80, 16 / 9, 0.5, 2000)
  const game = { camera, world, input: { suspended: false } } as unknown as Game
  const terrain = { heightAt: hill, liquidHeightAt: () => -Infinity, size: EXTENT } as unknown as Terrain
  const chase = new ChaseCamera(game, terrain)
  const velocity = { x: 0, y: 0, z: 0 }
  const object = new THREE.Object3D()
  const vehicle = {
    kind: 'buggy', camOffset: 3, object, zorb: { active: false, radius: 0 },
    body: { isValid: () => true, linvel: () => velocity },
  } as unknown as CameraVehicle
  const out: number[] = []
  const inner = chase as unknown as { yaw: number }
  const dt = 1 / 50
  for (let i = 0; i < 900; i++) {
    const t = i * dt
    // A winding drive over the hills at 6 to 14 m/s.
    const x = -60 + 70 * Math.sin(t * 0.12), z = -40 + 9 * t
    const prev = object.position.clone()
    object.position.set(x, hill(x, z) + 0.6, z)
    if (i > 0) { velocity.x = (x - prev.x) / dt; velocity.y = (object.position.y - prev.y) / dt; velocity.z = (z - prev.z) / dt }
    object.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(-velocity.x, -velocity.z))
    object.updateMatrixWorld(true)
    if (i === 0) chase.setVehicle(vehicle)
    // Chase for the first half, then orbit round the car at a steady rate, with zoom changes.
    params.set('camera.mode', i < 450 ? 0 : 2)
    if (i >= 450) inner.yaw += 2.5 * dt
    if (i === 300) params.set('camera.distance', 3)
    if (i === 600) params.set('camera.distance', 14)
    chase.update(dt)
    out.push(...camera.position.toArray(), ...camera.quaternion.toArray(), camera.near)
  }
  chase.dispose()
  world.free()
  return out
}

describe('the #713 rock hold leaves open ground alone', () => {
  it('follows and orbits a car over hills on exactly the pre-#713 path', () => {
    const before = drive(0)
    const after = drive(1)
    expect(after.length).toBe(before.length)
    let firstDiff = -1
    for (let i = 0; i < before.length; i++) if (before[i] !== after[i]) { firstDiff = i; break }
    expect(firstDiff, firstDiff < 0 ? '' : `frame ${Math.floor(firstDiff / 8)}: ${before[firstDiff]} became ${after[firstDiff]}`).toBe(-1)
  })
})
