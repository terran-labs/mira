import { afterEach, beforeAll, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import { omegaCrabFast, omegaSteerFloor, omegaTurnShare } from '../../shared/omegaParams'
import { FIXED_HZ, initPhysics } from '../../src/core/physics'
import { CRAB_FAST, CRAB_FADE } from '../../src/vehicles/chassis/SteeringRig'
import { Omega } from '../../src/vehicles/omega/Omega'
import { OMEGA_BUILDS } from '../../src/vehicles/omega/omegaChassis'
import { harness } from './harness'

beforeAll(initPhysics)
function restore() {
  for (const p of [omegaCrabFast, omegaTurnShare, omegaSteerFloor]) params.set(p.def.id, p.def.default)
}
afterEach(restore)

// Same rolling start on level ground, above the end of the crab fade even for Tracks.
function drive(config: number, x: number, w: number) {
  const h = harness()
  const truck = new Omega(h.game, h.terrain, new Vector3(0, 2, 0), 0, config)
  try {
    truck.isLocal = false
    h.step(truck, 2 * FIXED_HZ)
    const body = truck.body
    body.setLinvel({ x: 0, y: 0, z: -1.2 * CRAB_FADE[1] }, true)
    Object.assign(truck.input, { x, y: 1, w })
    let leastUp = 1, leastForward = Infinity, heading = 0
    for (let i = 0; i < FIXED_HZ; i++) {
      h.step(truck)
      const r = body.rotation(), v = body.linvel()
      const noseX = -2 * (r.w * r.y + r.x * r.z)
      const noseZ = 2 * (r.x * r.x + r.y * r.y) - 1
      leastUp = Math.min(leastUp, 1 - 2 * (r.x * r.x + r.z * r.z))
      leastForward = Math.min(leastForward, noseX * v.x + noseZ * v.z)
      heading = Math.atan2(noseX, -noseZ)
    }
    // A rollover or the tail overtaking the nose must fail even if the truck recovers.
    expect(leastUp).toBeGreaterThan(0)
    expect(leastForward).toBeGreaterThan(0)
    const v = body.linvel()
    return { heading, diagonal: Math.atan2(v.x, -v.z) - heading, rack: -truck.steer[0] }
  } finally {
    truck.dispose()
    h.world.free()
  }
}

it.each(OMEGA_BUILDS)('$name crabs more steeply and turns harder at speed without spinning out', ({ id }) => {
  // Compare to the previous settings, without pinning the new steering angles or turn rate.
  params.set(omegaCrabFast.def.id, CRAB_FAST)
  params.set(omegaTurnShare.def.id, 2.4)
  params.set(omegaSteerFloor.def.id, 5.5)
  const oldCrab = drive(id, 0, 1)
  const oldTurn = drive(id, 1, 0)
  restore()
  for (const side of [-1, 1]) {
    const crab = drive(id, 0, side)
    expect(side * crab.rack).toBeGreaterThan(oldCrab.rack)
    expect(side * crab.diagonal).toBeGreaterThan(oldCrab.diagonal)
    expect(Math.abs(crab.heading)).toBeLessThan(Math.abs(crab.diagonal))
  }
  expect(drive(id, 1, 0).heading).toBeGreaterThan(oldTurn.heading)
})
