import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { ChaseCamera, nearCornerFactor } from '../../src/core/ChaseCamera'
import { GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, markTerrainFloor, RAPIER } from '../../src/core/physics'
import { createVehicle, type VehicleKind } from '../../src/vehicles'
import { vehicleConfigs } from '../../src/vehicles/configs'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) if (p.def.group === 'Camera') params.set(p.def.id, p.def.default)
})

const kinds: VehicleKind[] = ['buggy', 'omega', 'cyber', 'hovercraft', 'jet']
const builds = kinds.flatMap(kind => {
  const configs = vehicleConfigs(kind)
  return (configs.length ? configs : [{ id: 0, name: 'Standard' }]).map(c => ({ kind, config: c.id, name: c.name }))
})

/** Real vehicle shapes with a prescribed drive, independent of tyre and thrust tuning.
 * The world casts below check the placed camera, not the solver's reported arm. */
function drive(kind: VehicleKind, config: number, degrees: number, aspect: number, cutPortal = false) {
  const { world, game, terrain } = harness(0, false)
  const camera = new THREE.PerspectiveCamera(80, aspect, 0.5, 2000)
  Object.assign(game, { camera })
  const angle = degrees * Math.PI / 180
  const rot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), angle)
  const floor = (z: number) => -z * Math.tan(angle)
  terrain.heightAt = (_, z) => floor(z)
  const place = (shape: RAPIER.ColliderDesc) => world.createCollider(shape.setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  place(RAPIER.ColliderDesc.cuboid(100, 1, 150).setRotation(rot).setTranslation(0, -1 / Math.cos(angle), 0))
  const v = createVehicle(game, terrain, kind, new THREE.Vector3(0, 5, 12), 0, config)
  const rest = v.restHeight()
  const roof = rest + (v.ridePosition?.position.y ?? 1) + 0.95
  if (!degrees) {
    if (cutPortal) {
      // A height sample near a cut can return the mountainside above the
      // lane. The swept lens must follow the open mesh through both lips.
      terrain.isInsideEnclosureAt = (_, y, z) => z < 0 && z > -24 && y < roof
      terrain.viewHeightAt = (_, z) => z < 1 && z > -33 ? roof + 7 : 0
    }
    // The brow spans z = 0 to -24. The driver's line clears it but a high boom does not.
    place(RAPIER.ColliderDesc.cuboid(30, 1, 12).setTranslation(0, roof + 1, -12))
    params.set('camera.distance', 12)
  }
  world.step()
  const chase = new ChaseCamera(game, terrain)
  const speed = degrees ? 36.6 : 22
  const velocity = new THREE.Vector3(0, 0, -speed).applyQuaternion(rot)
  const plan = v.standingPlan()
  const local = new THREE.Vector3(), inv = rot.clone().invert()
  const flight = new THREE.Vector3(), prev = new THREE.Vector3()
  const last = new THREE.Quaternion()
  let jump = 0, turn = 0, shortest = Infinity, worstPull = 0
  try {
    chase.setVehicle(v)
    for (let i = 0; i < 180; i++) {
      const pos = v.object.position.set(0, rest, 0).applyQuaternion(rot).addScaledVector(velocity, (i - 38) / 60)
      v.object.quaternion.copy(rot)
      v.body.setTranslation(pos, true)
      v.body.setRotation(rot, true)
      v.body.setLinvel(velocity, true)
      world.step()
      chase.update(1 / 60)
      const eye = camera.position
      const r = camera.near * nearCornerFactor(camera.fov, camera.aspect)
      const ball = new RAPIER.Ball(r - 1e-4)
      const hit = world.intersectionWithShape(eye, camera.quaternion, ball, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS)
      expect(hit, 'lens or near corner inside hull, ground or rock at frame ' + i).toBeNull()
      flight.subVectors(eye, pos)
      local.copy(flight).applyQuaternion(inv)
      // The spare and wing can extend past the last solid shape.
      const top = (v.ridePosition?.position.y ?? 0) + 0.28
      const tail = Math.max(plan.tail, v.towHitchLocal(new THREE.Vector3()).z)
      expect(local.z >= tail + r || local.y >= top + r || Math.abs(local.x) >= plan.beam + r,
        'lens inside the rear silhouette at frame ' + i).toBe(true)
      if (!degrees && eye.z <= 0 && eye.z >= -24) {
        expect(eye.y + r, 'lens above tunnel at frame ' + i + ' with eye ' + eye.toArray()).toBeLessThan(roof)
      }
      if (i) {
        jump = Math.max(jump, flight.distanceTo(prev))
        turn = Math.max(turn, last.angleTo(camera.quaternion))
        worstPull = Math.max(worstPull, prev.length() - flight.length())
      }
      shortest = Math.min(shortest, flight.length())
      prev.copy(flight)
      last.copy(camera.quaternion)
    }
    expect(shortest).toBeGreaterThan(plan.tail)
    expect(worstPull, 'one-frame pull-in').toBeLessThan(3)
    expect(jump, 'camera jumped relative to vehicle').toBeLessThan(3)
    expect(turn, 'instant orbit reversal').toBeLessThan(0.25)
  } finally {
    chase.dispose()
    v.dispose()
    world.free()
  }
}

describe('Orbit clearance and continuity (#1402)', () => {
  it('stays in the lane when terrain samples report the top of the tunnel', () => {
    drive('buggy', 0, 0, 16 / 9, true)
  })

  it('keeps a clear rear view on approach to a steep ice sheet', () => {
    const { world, game, terrain } = harness(0)
    const camera = new THREE.PerspectiveCamera(80, 16 / 9, 0.5, 2000)
    Object.assign(game, { camera })
    const rot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 4)
    markTerrainFloor(world.createCollider(RAPIER.ColliderDesc.cuboid(30, 0.1, 30)
      .setRotation(rot).setTranslation(0, -0.15, 0).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))))
    terrain.heightAt = (_, z) => Math.max(0, -z)
    const v = createVehicle(game, terrain, 'buggy', new THREE.Vector3(0, 1, 30))
    world.step()
    const chase = new ChaseCamera(game, terrain)
    try {
      chase.setVehicle(v)
      for (let i = 0; i <= 45; i++) {
        v.object.position.z = 30 - i * 0.6
        v.body.setLinvel({ x: 0, y: 0, z: -36 }, true)
        chase.update(1 / 60)
      }
      // The driver is still on level ground with open sky behind them.
      expect(camera.position.z - v.object.position.z).toBeGreaterThan(2 * v.standingPlan().tail)
    } finally {
      chase.dispose()
      v.dispose()
      world.free()
    }
  })

  it('clears the roof with a wall against the spare, then returns behind the car', () => {
    const { world, game, terrain } = harness(0)
    const camera = new THREE.PerspectiveCamera(80, 16 / 9, 0.5, 2000)
    Object.assign(game, { camera })
    const v = createVehicle(game, terrain, 'buggy', new THREE.Vector3(0, 1, 0))
    const tail = v.standingPlan().tail
    const wall = tail + 0.2
    world.createCollider(RAPIER.ColliderDesc.cuboid(20, 20, 1).setTranslation(0, 20, wall + 1)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
    world.step()
    const chase = new ChaseCamera(game, terrain)
    try {
      chase.setVehicle(v)
      v.object.position.set(0, 1, 0)
      chase.update(1 / 60)
      expect(camera.position.z).toBeLessThan(wall)
      expect(camera.position.y).toBeGreaterThan(1 + (v.ridePosition?.position.y ?? 0))
      for (let i = 1; i < 220; i++) {
        v.object.position.z = -i * 0.12
        v.body.setLinvel({ x: 0, y: 0, z: -7.2 }, true)
        chase.update(1 / 60)
        expect(camera.position.z + camera.near * nearCornerFactor(camera.fov, camera.aspect)).toBeLessThan(wall)
      }
      expect(camera.position.z - v.object.position.z).toBeGreaterThan(tail)
    } finally {
      chase.dispose()
      v.dispose()
      world.free()
    }
  })

  for (const { kind, config, name } of builds) {
    it(kind + ' ' + name + ' clears steep grades, a low brow and its exit', () => {
      drive(kind, config, 35, 16 / 9)
      drive(kind, config, 55, 390 / 844)
      drive(kind, config, 0, 16 / 9)
      drive(kind, config, 0, 390 / 844)
    })
  }
})
