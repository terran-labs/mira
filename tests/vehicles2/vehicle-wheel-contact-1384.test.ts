import { beforeAll, expect, it } from 'vitest'
import { Quaternion, Vector3 } from 'three/webgpu'
import { FIXED_DT, initPhysics, RAPIER, GROUP_ALL, GROUP_TERRAIN, groups, WHEEL_GROUND_GROUPS } from '../../src/core/physics'
import { createVehicle, type VehicleKind } from '../../src/vehicles'
import { harness } from './harness'

beforeAll(initPhysics)

const pairs: [VehicleKind, number, VehicleKind][] = []
for (const config of [0, 1, 3]) {
  for (const target of ['buggy', 'cyber', 'hovercraft', 'omega'] as const) pairs.push(['omega', config, target])
  for (const target of ['buggy', 'hovercraft', 'jet'] as const) pairs.push(['cyber', config, target])
}
for (const target of ['buggy', 'hovercraft', 'jet'] as const) pairs.push(['buggy', 0, target])

// A moving remote vehicle projects through a flat approach. One side drives over its
// centreline while the other stays on the lane. Only the target can lift a tyre above it.
it.each(pairs)('%s build %i rolls onto and off a %s', (kind, config, base) => {
  const { world, game, terrain } = harness(9.81, false)
  // Keep the target in the remote proxy mode throughout the crossing.
  const lower = createVehicle(game, terrain, base, new Vector3(), Math.PI)
  lower.isLocal = false
  lower.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true)
  world.step()
  const ray = new RAPIER.Ray({ x: 0, y: 5, z: 0 }, { x: 0, y: -1, z: 0 })
  // Sample the real target rather than assuming the same roof height on all builds.
  let roof = -Infinity
  for (let i = -30; i <= 30; i++) {
    ray.origin.z = i / 10
    const hit = world.castRay(ray, 8, true, undefined, WHEEL_GROUND_GROUPS)
    if (hit) roof = Math.max(roof, 5 - hit.timeOfImpact)
  }
  const lane = roof - .22
  world.createCollider(RAPIER.ColliderDesc.cuboid(30, .1, 60).setTranslation(0, lane - .1, 0)
    .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  const car = createVehicle(game, terrain, kind, new Vector3(0, 5, 9), 0, config)
  try {
    car.botDriven = config === 1
    const wheels = car.getWaterWheels()
    const front = wheels.findIndex(w => w.z < 0 && w.x > 0)
    const wheel = wheels[front]
    car.body.setTranslation({ x: -wheel.x, y: lane + car.restHeight(), z: 9 }, true)
    world.step()
    const hub = new Vector3(), rotation = new Quaternion()
    let supported = 0, compressed = false, lowest = Infinity
    let rest = 0, peakSpeed = 0
    for (let tick = 0; tick < 260; tick++) {
      if (tick === 50) {
        rest = car.getWaterWheels()[front].y
        game.input.state.y = .45
      }
      lower.body.setNextKinematicTranslation({ x: 0, y: 0, z: -tick * FIXED_DT * .25 })
      car.fixedUpdate(FIXED_DT)
      const contact = car.getWheelEffects!()[front]
      const w = car.getWaterWheels()[front]
      hub.set(w.x, w.y, w.z).applyQuaternion(rotation.copy(car.body.rotation())).add(car.body.translation())
      const velocity = car.body.linvel()
      peakSpeed = Math.max(peakSpeed, Math.hypot(velocity.x, velocity.y, velocity.z))
      ray.origin.x = hub.x; ray.origin.z = hub.z
      const below = world.castRay(ray, 8, true, undefined, WHEEL_GROUND_GROUPS, undefined, car.body)
      if (below?.collider.parent() === lower.body && 5 - below.timeOfImpact > lane + .05) {
        lowest = Math.min(lowest, (hub.y - w.radius - (5 - below.timeOfImpact)) / w.radius)
        if (contact.grounded && contact.point.y > lane + .025) {
          supported++
          if (w.y > rest) compressed = true
        }
      }
      world.step()
      car.postPhysics(FIXED_DT)
      if (car.body.translation().z < -6) break
    }
    // Starting from rest on a short approach must not turn a roof into a launcher.
    expect(peakSpeed).toBeLessThan(Math.sqrt(2 * 9.81 * 60))
    expect(supported).toBeGreaterThan(0)
    expect(compressed).toBe(true)
    // A flexing sidewall may compress, but the rim must stay clear.
    expect(lowest).toBeGreaterThan(-.25)
    expect(car.body.translation().z).toBeLessThan(-5)
    expect(lower.body.translation().y).toBe(0)
    expect(lower.body.translation().z).toBeLessThan(0)
  } finally {
    car.dispose(); lower.dispose(); world.free()
  }
})

it.each(['omega', 'cyber', 'buggy'] as const)('%s exchanges momentum with a dynamic bot without self hits', kind => {
  const { world, game, terrain } = harness(9.81, false)
  const lower = createVehicle(game, terrain, 'buggy', new Vector3(0, 20, 0))
  const car = createVehicle(game, terrain, kind, new Vector3(0, 25, 0))
  lower.isLocal = false
  lower.botDriven = true
  try {
    const w = car.getWaterWheels().find(w => w.z < 0 && w.x > 0)!
    car.body.setTranslation({ x: -w.x, y: 21 + car.restHeight(), z: -w.z }, true)
    car.botDriven = true
    world.step()
    lower.fixedUpdate(FIXED_DT)
    expect(lower.wheelsGrounded).toBe(0)
    const before = lower.body.linvel().y
    car.fixedUpdate(FIXED_DT)
    expect(car.wheelsGrounded).toBeGreaterThan(0)
    expect(lower.body.linvel().y).toBeLessThan(before)
    world.step()
    for (let i = 0; i < 50; i++) {
      for (const v of [lower, car]) {
        v.postPhysics(FIXED_DT)
        const vel = v.body.linvel(), spin = v.body.angvel()
        expect(Math.hypot(vel.x, vel.y, vel.z, spin.x, spin.y, spin.z)).toBeLessThan(30)
        v.fixedUpdate(FIXED_DT)
      }
      world.step()
    }
  } finally {
    car.dispose(); lower.dispose(); world.free()
  }
})

// Drive off a short approach onto a free Buggy. Run the bot second so resetting its
// own forces cannot silently erase the tyre reaction. No kinematic hold or support
// deck under the crossing wheel once it reaches the Buggy.
it.each(['omega', 'cyber', 'buggy'] as const)('%s rolls across a grounded bot under power', kind => {
  const { world, game, terrain, step } = harness()
  const lower = createVehicle(game, terrain, 'buggy', new Vector3(0, 1, 0), Math.PI / 2)
  lower.isLocal = false
  lower.botDriven = true
  step(lower, 100)
  const lane = lower.body.translation().y + .9
  world.createCollider(RAPIER.ColliderDesc.cuboid(2, .1, 8).setTranslation(-1, lane - .1, 9.45)
    .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  const car = createVehicle(game, terrain, kind, new Vector3(0, 5, 7))
  try {
    const front = car.getWaterWheels().findIndex(w => w.x > 0 && w.z < 0)
    const wheel = car.getWaterWheels()[front]
    car.body.setTranslation({ x: -wheel.x, y: lane + car.restHeight(), z: 7 }, true)
    world.step()
    let contacts = 0, peak = 0
    for (let i = 0; i < 210; i++) {
      if (i === 50) game.input.state.y = .4
      car.fixedUpdate(FIXED_DT)
      const e = car.getWheelEffects!()[front]
      if (e.grounded && e.point.y > lane && e.point.z < 1.4) contacts++
      lower.fixedUpdate(FIXED_DT)
      world.step()
      for (const v of [car, lower]) {
        v.postPhysics(FIXED_DT)
        const p = v.body.translation(), vel = v.body.linvel(), spin = v.body.angvel()
        peak = Math.max(peak, Math.hypot(vel.x, vel.y, vel.z, spin.x, spin.y, spin.z))
        expect(Number.isFinite(p.x + p.y + p.z)).toBe(true)
      }
    }
    expect(contacts).toBeGreaterThan(0)
    expect(car.body.translation().z).toBeLessThan(lower.body.translation().z)
    expect(peak).toBeLessThan(35)
  } finally {
    car.dispose(); lower.dispose(); world.free()
  }
})
