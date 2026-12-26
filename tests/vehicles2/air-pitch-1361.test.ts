import { beforeAll, describe, expect, it } from 'vitest'
import { Quaternion, Vector3 } from 'three/webgpu'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { createVehicle, VEHICLE_KINDS } from '../../src/vehicles'
import { vehicleConfigs } from '../../src/vehicles/configs'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { cyberThrusterBurn } from '../../src/vehicles/cyber/params'
import { harness } from './harness'

beforeAll(initPhysics)

const builds = VEHICLE_KINDS.flatMap(({ kind }) => {
  const configs = vehicleConfigs(kind, { includeLabOnly: true })
  return (configs.length ? configs : [{ id: 0, name: 'standard' }]).map(c => ({
    kind, config: c.id, name: `${kind} ${c.name}`, special: kind === 'rey',
  }))
})
const flights = builds.concat([
  { kind: 'buggy', config: 0, name: 'Buggy with wings', special: true },
  { kind: 'jet', config: 0, name: 'Jet in flight', special: true },
])

describe('Airborne pitch follows the stick (#1361)', () => {
  it.each(flights)('$name lowers the nose on W and raises it on S', ({ kind, config, special }) => {
    // Measure the body itself. A fixed world X torque would reverse on the return trip.
    for (const heading of [0, Math.PI]) for (const pedal of [1, -1]) {
      const h = harness()
      const v = createVehicle(h.game, h.terrain, kind, new Vector3(0, 100, 0), heading, config, false)
      try {
        v.isLocal = false
        v.input.special = special
        v.body.setLinvel({ x: 0, y: 0, z: heading === 0 ? -35 : 35 }, true)
        h.step(v, Math.ceil(.6 / FIXED_DT))
        expect(v.wheelsGrounded).toBe(0)
        if (kind === 'buggy' || kind === 'jet') expect(v.wingsOpen).toBe(special)
        const nose = () => new Vector3(0, 0, -1).applyQuaternion(new Quaternion().copy(v.body.rotation())).y
        const before = nose()
        v.input.y = pedal
        h.step(v, Math.ceil(.25 / FIXED_DT))
        expect(v.wheelsGrounded).toBe(0)
        expect((nose() - before) * pedal, `heading ${heading}, pedal ${pedal}`).toBeLessThan(0)
      } finally { v.dispose(); h.world.free() }
    }
  })

  it('keeps the same pitch direction after Standard Cyber runs out of gas', () => {
    const h = harness(0)
    const v = new Cyber(h.game, h.terrain, new Vector3(0, 100, 0))
    try {
      v.isLocal = false
      h.step(v, Math.ceil(.6 / FIXED_DT))
      v.input.special = true
      h.step(v, Math.ceil(cyberThrusterBurn.value / FIXED_DT) + 2)
      expect(v.thrusterFuel).toBe(0)
      v.input.special = false
      for (const pedal of [1, -1]) {
        v.input.y = pedal
        h.step(v)
        expect(v.airAttitude.pitch * pedal).toBeLessThan(0)
      }
    } finally { v.dispose(); h.world.free() }
  })

  // Jet throttle is on a different axis. The board, pads and wheel builds can all ride a ramp.
  it.each(builds.filter(b => b.kind !== 'jet'))('$name stays upright over a lip with W held', ({ kind, config, special }) => {
    const h = harness()
    const tilt = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), .08)
    const center = new Vector3(0, -.25, -12).applyQuaternion(tilt)
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(6, .25, 12).setRotation(tilt)
      .setTranslation(center.x, center.y, center.z).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
    const v = createVehicle(h.game, h.terrain, kind, new Vector3(0, 2, 12), 0, config, false)
    try {
      v.isLocal = false
      v.input.special = special
      h.step(v, Math.ceil(2 / FIXED_DT))
      expect(v.wheelsGrounded).toBeGreaterThan(0)
      v.body.setLinvel({ x: 0, y: 0, z: -32 }, true)
      v.input.y = 1
      let launched = false, landed = false, leastUp = 1, mostGyro = 0
      for (let i = 0; i < 3 / FIXED_DT; i++) {
        h.step(v)
        const q = v.body.rotation()
        leastUp = Math.min(leastUp, 1 - 2 * (q.x * q.x + q.z * q.z))
        mostGyro = Math.max(mostGyro, Math.abs(v.airAttitude?.pitch ?? 0))
        if (v.body.translation().z < -26 && v.wheelsGrounded === 0) launched = true
        if (launched && v.wheelsGrounded > 0) landed = true
      }
      expect(launched).toBe(true)
      expect(landed).toBe(true)
      expect(mostGyro).toBe(0)
      expect(leastUp).toBeGreaterThan(0)
    } finally { v.dispose(); h.world.free() }
  })
})
