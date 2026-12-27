import { beforeAll, describe, expect, it } from 'vitest'
import { Quaternion, Vector3 } from 'three/webgpu'
import { Input } from '../../src/core/Input'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { Omega } from '../../src/vehicles/omega/Omega'
import { harness } from './harness'

beforeAll(initPhysics)

const degrees = Math.PI / 180
const axle = new Vector3(1, 0, 0)
const solid = groups(GROUP_TERRAIN, GROUP_ALL)

function driver(h: ReturnType<typeof harness>, config: number, y: number) {
  // Run the local tire probes, including shoulder contacts, with no corrective input.
  Object.assign(h.game, { input: new Input(new EventTarget() as unknown as Window), time: 0 })
  const truck = new Omega(h.game, h.terrain, new Vector3(0, y, 0), 0, config)
  truck.isLocal = true
  return truck
}

describe.each([['Standard', 0], ['Behemoth', 1]] as const)('Omega %s nose first landings (#1369)', (_, config) => {
  // The first impact could stop the truck or kick its tail into the slope hard enough
  // to flip it forward. Follow the rebound for more than a second after tire contact.
  it.each([
    { speed: 20, fall: 18, nose: 25, bank: 0, tilt: 0 },
    { speed: 35, fall: 12, nose: 20, bank: 8, tilt: 0 },
    { speed: 35, fall: 12, nose: 25, bank: 8, tilt: 0 },
    { speed: 27.5, fall: 12, nose: 15, bank: 16, tilt: 0 },
    { speed: 35, fall: 6, nose: 10, bank: 24, tilt: 0 },
    { speed: 27.5, fall: 12, nose: 10, bank: 30, tilt: 0 },
    // One front tire hits first. Damping pitch alone let the Behemoth roll onto its side.
    { speed: 35, fall: 18, nose: 10, bank: 24, tilt: 3 },
  ])('rolls on at $speed m/s, nose $nose degrees low, bank $bank, tilt $tilt', ({ speed, fall, nose, bank, tilt }) => {
    const h = harness(9.81, false)
    const angle = bank * degrees
    h.terrain.heightAt = (_, z) => -z * Math.tan(angle)
    h.terrain.normalAt = (_, _z, out) => out.set(0, Math.cos(angle), Math.sin(angle))
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(90, .5, 220)
      .setTranslation(0, -.5 / Math.cos(angle), 0).setRotation(new Quaternion().setFromAxisAngle(axle, angle))
      .setFriction(1).setCollisionGroups(solid))
    h.world.step()
    const v = driver(h, config, 4)
    try {
      const pose = new Quaternion().setFromAxisAngle(axle, -nose * degrees)
      pose.multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), tilt * degrees))
      v.body.setRotation(pose, true)
      v.body.setLinvel({ x: 0, y: -fall, z: -speed }, true)
      let hit = -1, leastUp = 1, clearance = Infinity
      for (let i = 0; i < 2 / FIXED_DT; i++) {
        h.step(v)
        const q = v.body.rotation(), p = v.body.translation()
        leastUp = Math.min(leastUp, 1 - 2 * (q.x * q.x + q.z * q.z))
        clearance = Math.min(clearance, p.y - h.terrain.heightAt(p.x, p.z))
        if (hit < 0 && v.wheelsGrounded) hit = i
        if (hit >= 0 && i - hit === Math.round(.3 / FIXED_DT)) {
          const velocity = v.body.linvel()
          // A glancing impact that costs more speed along the bank than the
          // truck carried into it is a snag, even when the truck stays upright.
          const along = speed * Math.cos(angle) - fall * Math.sin(angle)
          const into = speed * Math.sin(angle) + fall * Math.cos(angle)
          const rolling = -velocity.z * Math.cos(angle) + velocity.y * Math.sin(angle)
          expect(rolling).toBeGreaterThan(Math.max(0, along - into))
        }
      }
      expect(hit).toBeGreaterThan(0)
      expect(hit * FIXED_DT).toBeLessThan(1)
      expect(leastUp).toBeGreaterThan(0)
      expect(clearance).toBeGreaterThan(0)
    } finally { v.dispose(); h.world.free() }
  })

  it.each(['wall', 'trunk', 'lamp'])('still stops at a solid %s', obstacle => {
    const h = harness()
    const barrier = obstacle === 'wall' ? RAPIER.ColliderDesc.cuboid(5, 3, .25)
      : RAPIER.ColliderDesc.cylinder(3, obstacle === 'trunk' ? .3 : .08)
    h.world.createCollider(barrier.setTranslation(0, 3, -8).setCollisionGroups(solid))
    const v = driver(h, config, 2)
    try {
      h.step(v, Math.ceil(2 / FIXED_DT))
      v.body.setLinvel({ x: 0, y: 0, z: -30 }, true)
      let farthest = 0
      for (let i = 0; i < 1 / FIXED_DT; i++) {
        h.step(v)
        farthest = Math.max(farthest, -v.body.translation().z)
      }
      expect(farthest).toBeGreaterThan(4)
      expect(farthest).toBeLessThan(8)
    } finally { v.dispose(); h.world.free() }
  })
})
