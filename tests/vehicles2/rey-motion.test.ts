
import { beforeAll, onTestFinished, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { registerPartner, STRIKE, type ContactPartner } from '../../src/world/npcContact'
import { Rey } from '../../src/vehicles/rey/Rey'
import { ReyRig, type ReyPoseInput } from '../../src/vehicles/rey/ReyRig'
import { REY_BOARD_CAMBER, REY_BOARD_Y } from '../../src/vehicles/rey/boardContact'
import { ReyMotion, type ReyMotionInput } from '../../src/vehicles/rey/motion'
import { REY_REST_HEIGHT, reyHoverHeight, reyRunSpeed, reyStrafeSpeed, reyWalkSpeed } from '../../src/vehicles/rey/params'
import { waterSortOf } from '../../src/world/water/acrossSurface'
import { harness } from './harness'

beforeAll(initPhysics)

const basePose: ReyPoseInput = {
  dt: 1 / 60, speed: 0, forwardSpeed: 0, lateralSpeed: 0, verticalSpeed: 0, steer: 0,
  grounded: true, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false, crouch: 0,
}

function sole(ankle: T.Object3D): T.Vector3 {
  return ankle.localToWorld(new T.Vector3(0, -0.109, -0.039))
}

function rigFixture() {
  const rig = new ReyRig()
  onTestFinished(() => rig.dispose())
  return { rig, motion: new ReyMotion() }
}

function uphillFixture(grade = 0.8) {
  const h = harness()
  const rey = new Rey(h.game, h.terrain, new T.Vector3())
  onTestFinished(() => { rey.dispose(); h.world.free() })
  const rig = rey.rig
  const motion = new ReyMotion()
  const normal = new T.Vector3(0, 1, grade).normalize()
  const height = (z: number) => -grade * z
  const capsule = rey.body.collider(0)
  // The lower sphere of an upright capsule touches along the plane normal.
  const restingY = capsule.halfHeight() + capsule.radius() / normal.y
  const walk = reyWalkSpeed.def.default * 0.4
  const ankles = [rig.leftLeg.ankle, rig.rightLeg.ankle]
  const gait = motion['gait']
  const contacts = [gait.left, gait.right]
  const terrain: ReyMotionInput['terrain'] = (x, z, _y, out) => {
    out.point.set(x, height(z), z)
    out.normal.copy(normal)
    return true
  }
  function step(speed: number, override: Partial<ReyPoseInput> = {}, lift = 0, distance = speed * basePose.dt) {
    const z = rey.object.position.z - distance
    rey.object.position.set(0, height(z) + restingY + lift, z)
    motion.update({ ...basePose, terrain, speed: Math.abs(speed), forwardSpeed: speed, verticalSpeed: grade * speed, ...override }, rig)
  }
  return { rey, rig, walk, ankles, contacts, height, step }
}

describe('Rey’s planted gait', () => {
  it('seats idle fallback soles on the ramp when terrain detail returns', () => {
    const { rig, motion } = rigFixture()
    const ankles = [rig.leftLeg.ankle, rig.rightLeg.ankle]
    const grade = 0.5
    const normal = new T.Vector3(-grade, 1, 0).normalize()
    const height = (x: number) => grade * x
    rig.object.position.y = REY_REST_HEIGHT + 0.04
    motion.update(basePose, rig)
    const fallback = ankles.map(sole)
    for (const point of fallback) expect(Math.abs(point.y - height(point.x))).toBeGreaterThan(0.02)

    let queries = 0
    const terrain: NonNullable<ReyMotionInput['terrain']> = (x, z, _y, out) => {
      queries++
      out.point.set(x, height(x), z)
      out.normal.copy(normal)
      return true
    }
    motion.update({ ...basePose, terrain }, rig)
    for (const [i, ankle] of ankles.entries()) {
      const point = sole(ankle)
      expect(point.x).toBeCloseTo(fallback[i].x, 5)
      expect(point.z).toBeCloseTo(fallback[i].z, 5)
      expect(point.y).toBeCloseTo(height(point.x), 5)
      const up = new T.Vector3(0, 1, 0).applyQuaternion(ankle.getWorldQuaternion(new T.Quaternion()))
      expect(up.distanceTo(normal)).toBeLessThan(0.001)
    }
    expect(queries).toBe(2)
    motion.update({ ...basePose, terrain }, rig)
    expect(queries).toBe(2)
  })

  it.each([1, -1])('keeps the first uphill step continuous from idle with facing %i', facing => {
    const { rey, walk, ankles, contacts, height, step } = uphillFixture()
    if (facing < 0) rey.object.rotation.y = Math.PI
    step(0, { reset: true })
    const idle = ankles.map(sole)
    let previous = idle
    const held = [true, true]
    let lifted = false
    for (let frame = 1; frame <= 24; frame++) {
      const speed = walk * Math.min(1, frame / 10)
      step(speed, { forwardSpeed: facing * speed })
      const feet = ankles.map(sole)
      for (const [i, foot] of feet.entries()) {
        const gap = foot.y - height(foot.z)
        expect(gap).toBeGreaterThan(-0.015)
        if (frame <= 4) {
          expect(foot.distanceTo(previous[i])).toBeLessThan(0.045)
          held[i] = held[i] && contacts[i].planted && foot.distanceTo(idle[i]) < 0.003
        }
        lifted ||= gap > 0.02 && foot.z < idle[i].z - 0.02
      }
      previous = feet
    }
    expect(held.some(Boolean)).toBe(true)
    expect(lifted).toBe(true)
  })

  it('seeds fresh soles when a moving reset follows an idle plant', () => {
    const { rey, walk, ankles, height, step } = uphillFixture()
    step(0, { reset: true })
    const idle = ankles.map(sole)
    rey.object.position.z -= 0.6
    step(walk, { reset: true })
    for (const [i, foot] of ankles.map(sole).entries()) {
      expect(foot.z).toBeLessThan(idle[i].z - 0.2)
      expect(foot.y - height(foot.z)).toBeGreaterThan(-0.015)
    }
  })

  it('hands off grounded uphill support without a swing surge as travel varies', () => {
    const { rey, walk, ankles, contacts, height, step } = uphillFixture(0.6)
    step(0, { reset: true })
    let previous = ankles.map(sole)
    let planted = contacts.map(foot => foot.planted)
    const touchdowns = [0, 0]
    const travelPattern = [0.35, 0.56, 0.88, 0.61, 0.43, 0.74]
    // Exercise the same distance even when the walking speed changes.
    const frames = Math.ceil(5 / (walk * basePose.dt))
    for (let frame = 0; frame < frames; frame++) {
      const previousZ = rey.object.position.z
      step(walk * travelPattern[frame % travelPattern.length])
      const travel = previousZ - rey.object.position.z
      const feet = ankles.map(sole)
      const nextPlanted = contacts.map(foot => foot.planted)
      expect(feet.some((foot, i) => nextPlanted[i] && Math.abs(foot.y - height(foot.z)) < 0.01)).toBe(true)
      for (const [i, foot] of feet.entries()) {
        expect(foot.y - height(foot.z)).toBeGreaterThan(-0.015)
        const moved = foot.distanceTo(previous[i])
        if (planted[i] && nextPlanted[i]) expect(moved).toBeLessThan(0.003)
        const horizontal = Math.hypot(foot.x - previous[i].x, foot.z - previous[i].z)
        expect(horizontal).toBeLessThan(2.95 * travel + 0.004)
        if (!planted[i] && nextPlanted[i]) touchdowns[i]++
      }
      previous = feet
      planted = nextPlanted
    }
    expect(touchdowns[0]).toBeGreaterThan(2)
    expect(touchdowns[1]).toBeGreaterThan(2)
  })

  it('carries uneven uphill travel across touchdowns and recovers continuously from a missed plant', () => {
    const { walk, ankles, contacts, height, step } = uphillFixture(0.547)
    const speed = walk * 0.53
    // Horizontal travel from the gentle uphill capture, rounded to millimetres.
    const travel = [0.013, 0.073, 0.014, 0.057, 0.111, 0.024, 0.124, 0.076, 0.025, 0.104,
      0.140, 0.163, 0.136, 0.136, 0.153, 0.027, 0.027, 0.082, 0.137, 0.055, 0.109,
      0.136, 0.027, 0.153, 0.164, 0.027, 0.027, 0.142, 0.054, 0.027, 0.147, 0.164, 0.164, 0.164, 0.055]
    step(0, { reset: true })
    let previous = ankles.map(sole)
    let held = contacts.map(foot => foot.planted)
    let anchors = contacts.map(foot => foot.sole.point.clone())
    const supports = [0, 0]
    const advance = (distance: number, miss = false) => {
      const dt = Math.min(0.1, distance / speed)
      step(speed, miss ? { dt, terrain: () => false } : { dt }, 0, distance)
      const feet = ankles.map(sole)
      const planted = contacts.map((contact, side) => contact.planted && Math.abs(feet[side].y - height(feet[side].z)) < 0.01)
      for (const [side, point] of feet.entries()) {
        expect(point.y - height(point.z)).toBeGreaterThan(-0.015)
        const moved = point.distanceTo(previous[side])
        expect(moved).toBeLessThan(3.6 * distance + 0.02)
        if (held[side] && planted[side] && anchors[side].equals(contacts[side].sole.point)) expect(moved).toBeLessThan(0.003)
        if (!held[side] && planted[side]) supports[side]++
      }
      previous = feet
      held = planted
      anchors = contacts.map(foot => foot.sole.point.clone())
      return planted.some(Boolean)
    }
    for (const distance of travel) expect(advance(distance)).toBe(true)
    expect(supports[0]).toBeGreaterThan(1)
    expect(supports[1]).toBeGreaterThan(1)

    // Remove the incoming contact long enough to put the old support outside reach.
    expect(advance(0.50, true)).toBe(false)
    let stable = 0
    for (let i = 0; i < 25; i++) stable = advance(travel[i % travel.length]) ? stable + 1 : 0
    expect(stable).toBeGreaterThan(4)
  })

  it('keeps the rendered soles continuous when reversing out of an uphill swing', () => {
    const { walk, ankles, height, step } = uphillFixture(0.6)
    step(0, { reset: true })
    for (let frame = 0; frame < 5; frame++) step(walk * 0.45)
    const before = ankles.map(sole)
    step(-walk * 0.45)
    for (const [i, foot] of ankles.map(sole).entries()) {
      expect(foot.distanceTo(before[i])).toBeLessThan(0.045)
      expect(foot.y - height(foot.z)).toBeGreaterThan(-0.015)
    }
  })

  it('keeps a world-space support foot during forward, backward and sideways steps on a slope', () => {
    for (const [dx, dz] of [[0, -1], [0, 1], [1, 0]]) {
      const { rig, motion } = rigFixture()
      const height = (x: number, z: number) => x * 0.15 + z * 0.1
      const pose: ReyPoseInput & ReyMotionInput = {
        ...basePose, forwardSpeed: -3 * dz, lateralSpeed: 3 * dx, speed: 3,
        terrain(x, z, _y, out) {
          out.point.set(x, height(x, z), z)
          out.normal.set(-0.15, 1, -0.1).normalize()
          return true
        },
      }
      let previous = [new T.Vector3(), new T.Vector3()]
      const plants = [0, 0], lifts = [0, 0]
      const holding = [false, false]
      for (let frame = 0; frame < 95; frame++) {
        const x = dx * frame * 0.05, z = dz * frame * 0.05
        rig.object.position.set(x, height(x, z) + REY_REST_HEIGHT, z)
        motion.update({ ...pose, reset: frame === 0 }, rig)
        const feet = [sole(rig.leftLeg.ankle), sole(rig.rightLeg.ankle)]
        for (const [i, foot] of feet.entries()) {
          const gap = foot.y - height(foot.x, foot.z)
          expect(gap).toBeGreaterThan(-0.015)
          const stationary = Math.abs(gap) < 0.015 && foot.distanceTo(previous[i]) < 0.005
          if (stationary && !holding[i]) plants[i]++
          holding[i] = stationary
          if (gap > 0.04) lifts[i]++
        }
        previous = feet
      }
      // Each foot must repeatedly leave the slope and take weight without skating.
      // Counting total grounded frames would penalize a correct running flight phase.
      for (const side of [0, 1]) {
        expect(plants[side]).toBeGreaterThan(1)
        expect(lifts[side]).toBeGreaterThan(0)
      }
    }
  })

  it('releases both planted soles smoothly on a sustained uphill walk', () => {
    const { walk, ankles, contacts, height, step } = uphillFixture()
    const previous = [new T.Vector3(), new T.Vector3()]
    const stableFrames = [0, 0]
    const releases = [0, 0]
    for (let frame = 0; frame < 180; frame++) {
      step(walk, { reset: frame === 0 })
      for (const [i, ankle] of ankles.entries()) {
        const point = sole(ankle)
        const moved = point.distanceTo(previous[i])
        const gap = point.y - height(point.z)
        expect(gap).toBeGreaterThan(-0.015)
        if (contacts[i].takeoffPhase !== undefined && contacts[i].takeoffDistance === 0) {
          expect(point.distanceTo(contacts[i].takeoff)).toBeLessThan(0.003)
        }
        if (frame > 0 && moved < 0.003 && Math.abs(gap) < 0.01) {
          stableFrames[i]++
        } else {
          if (stableFrames[i] >= 2 && contacts[i].takeoffPhase !== undefined) {
            // A genuine plant must ease into swing, without the old 60 mm reach correction.
            expect(moved).toBeLessThan(0.045)
            releases[i]++
          }
          stableFrames[i] = 0
        }
        previous[i].copy(point)
      }
    }
    expect(releases[0]).toBeGreaterThan(2)
    expect(releases[1]).toBeGreaterThan(2)
  })

  it.each(['idle', 'air', 'board'] as const)('keeps an early release continuous through slowdown and into %s', mode => {
    const { rey, rig, walk, ankles, contacts, height, step } = uphillFixture()
    let released = -1
    for (let frame = 0; frame < 120 && released < 0; frame++) {
      step(walk, { reset: frame === 0 })
      released = contacts.findIndex(foot => foot.takeoffPhase !== undefined && foot.stance)
    }
    expect(released).toBeGreaterThanOrEqual(0)
    const contact = contacts[released]
    const ankle = ankles[released]
    const plant = sole(ankle)
    expect(plant.y - height(plant.z)).toBeCloseTo(0, 2)
    const phase = contact.takeoffPhase
    const slow = walk * 0.4
    for (const speed of [walk, walk, slow, slow, slow]) {
      const previous = sole(ankle)
      const previousZ = rey.object.position.z
      const before = contact.takeoffDistance
      step(speed)
      const recovered = sole(ankle)
      expect(contact.takeoffPhase).toBe(phase)
      expect(contact.planted).toBe(false)
      expect(contact.takeoffDistance).toBeCloseTo(before + previousZ - rey.object.position.z, 6)
      expect(recovered.z).toBeLessThanOrEqual(previous.z + 0.003)
      expect(recovered.y - height(recovered.z)).toBeGreaterThan(-0.015)
    }
    expect(sole(ankle).distanceTo(plant)).toBeGreaterThan(0.02)

    const transition = mode === 'air' ? { grounded: false, verticalSpeed: 4 }
      : mode === 'board' ? { boardActive: true, boardBlend: 1 } : {}
    step(0, transition, mode === 'board' ? reyHoverHeight.def.default : 0)
    for (const foot of contacts) {
      expect(foot.takeoffPhase).toBeUndefined()
      expect(foot.takeoffDistance).toBe(0)
    }
    if (mode === 'idle') {
      for (let frame = 0; frame < 40; frame++) step(0)
      for (const foot of ankles.map(sole)) expect(foot.y - height(foot.z)).toBeCloseTo(0, 2)
    } else if (mode === 'air') {
      for (let frame = 1; frame <= 10; frame++) step(walk, transition, 4 * frame * basePose.dt)
      for (const foot of ankles.map(sole)) {
        expect(Math.abs(foot.z - rey.object.position.z)).toBeLessThan(0.4)
        expect(foot.y - height(foot.z)).toBeGreaterThan(0.08)
      }
    } else {
      for (const foot of ankles.map(sole)) expect(rig.boardAnchor.worldToLocal(foot).y).toBeCloseTo(REY_BOARD_CAMBER, 3)
    }
  })

  it('keeps a human-scale cadence with measurable world plants and flight at default travel speeds', () => {
    const cases = [
      { forward: reyWalkSpeed.def.default, lateral: 0 },
      { forward: 0, lateral: reyStrafeSpeed.def.default },
      { forward: reyRunSpeed.def.default, lateral: 0 },
    ]
    const seconds = 3
    for (const { forward, lateral } of cases) {
      const { rig, motion } = rigFixture()
      const speed = Math.hypot(forward, lateral)
      let takeoffs = 0, flightFrames = 0, plantedPairs = 0
      const previous = [new T.Vector3(), new T.Vector3()]
      for (let frame = 0; frame < seconds * 60; frame++) {
        rig.object.position.set(lateral * frame * basePose.dt, REY_REST_HEIGHT, -forward * frame * basePose.dt)
        motion.update({ ...basePose, speed, forwardSpeed: forward, lateralSpeed: lateral, reset: frame === 0 }, rig)
        const feet = [sole(rig.leftLeg.ankle), sole(rig.rightLeg.ankle)]
        if (feet.every(point => point.y > 0.025)) flightFrames++
        for (const [i, point] of feet.entries()) {
          const held = Math.abs(point.y) < 0.006
          const wasHeld = frame > 0 && Math.abs(previous[i].y) < 0.006
          if (!held && wasHeld) takeoffs++
          if (held && wasHeld && point.distanceTo(previous[i]) < 0.002) plantedPairs++
          expect(Math.abs(point.z - rig.object.position.z)).toBeLessThan(0.45)
          expect(Math.abs(point.x - rig.object.position.x)).toBeLessThan(0.5)
          expect(point.y).toBeGreaterThan(-0.015)
          previous[i].copy(point)
        }
      }
      // A sprint may have brief contacts, but it cannot chatter through a dozen contacts per second.
      expect(takeoffs / seconds).toBeGreaterThan(2)
      expect(takeoffs / seconds).toBeLessThan(6)
      expect(plantedPairs).toBeGreaterThanOrEqual(takeoffs / 2)
      expect(flightFrames).toBeGreaterThan(0)
    }
  })

  it('keeps every joint finite through a running pivot, jump, landing and stop', () => {
    const { rig, motion } = rigFixture()
    for (let i = 0; i < 180; i++) {
      const yaw = Math.PI * T.MathUtils.smoothstep(i, 40, 56)
      const speed = i < 12 || i > 150 ? 0 : i < 36 ? 1.6 : reyRunSpeed.value
      const jump = T.MathUtils.clamp((i - 74) / 50, 0, 1)
      rig.object.rotation.y = yaw
      rig.object.position.y = REY_REST_HEIGHT + 4 * jump * (1 - jump)
      rig.object.translateZ(-speed * basePose.dt)
      motion.update({ ...basePose, speed, forwardSpeed: speed, grounded: jump === 0 || jump === 1,
        verticalSpeed: jump > 0 && jump < 1 ? 5 - 10 * jump : 0, reset: i === 0 }, rig)
      rig.object.updateMatrixWorld(true)
      expect(rig.transferJoints.every(joint => joint.matrixWorld.elements.every(Number.isFinite))).toBe(true)
    }
    for (const ankle of [rig.leftLeg.ankle, rig.rightLeg.ankle]) expect(Math.abs(sole(ankle).y)).toBeLessThan(.015)
  })

  it('discards world plants during jumping and swimming and seats fresh contacts on landing', () => {
    for (const swimming of [false, true]) {
      const { rig, motion } = rigFixture()
      rig.object.position.y = REY_REST_HEIGHT
      motion.update({ ...basePose, reset: true }, rig)
      const initial = sole(rig.leftLeg.ankle)
      for (let frame = 1; frame <= 12; frame++) {
        rig.object.position.set(0, swimming ? REY_REST_HEIGHT : REY_REST_HEIGHT + 0.4, -0.18 * frame)
        motion.update({ ...basePose, swimming, grounded: swimming, verticalSpeed: swimming ? 0 : 6 }, rig)
        const point = sole(rig.leftLeg.ankle)
        expect(Math.abs(point.z - rig.object.position.z)).toBeLessThan(0.4)
      }
      rig.object.position.set(0, REY_REST_HEIGHT, -2.2)
      motion.update(basePose, rig)
      const landed = sole(rig.leftLeg.ankle)
      expect(landed.y).toBeCloseTo(initial.y, 3)
      expect(landed.z - initial.z).toBeCloseTo(-2.2, 3)
    }
  })

  it('holds both soles at the banked deck through steering and crouch without applying body bank twice', () => {
    const { rig, motion } = rigFixture()
    rig.object.position.y = 1.5
    rig.object.rotation.z = 0.43
    for (const crouch of [0, 0.5, 1]) {
      motion.update({ ...basePose, boardActive: true, boardBlend: 1, bankRad: 0.43, physicalBank: true, steer: 0.8, crouch }, rig)
      expect(rig.boardAnchor.rotation.z).toBe(0)
      expect(rig.boardAnchor.position.y).toBeCloseTo(REY_BOARD_Y)
      for (const leg of [rig.leftLeg, rig.rightLeg]) {
        const point = rig.boardAnchor.worldToLocal(sole(leg.ankle))
        expect(point.y).toBeCloseTo(REY_BOARD_CAMBER, 3)
        expect(Math.abs(point.z)).toBeGreaterThan(0.25)
        expect(Math.abs(point.x)).toBeLessThan(0.06)
      }
    }
  })
})

describe('Rey’s upper body', () => {
  function handReach(arm: ReyRig['leftArm']): T.Vector3 {
    const wrist = arm.elbow.localToWorld(new T.Vector3(0, -0.25, 0))
    return wrist.sub(arm.shoulder.getWorldPosition(new T.Vector3()))
  }

  it('leans the head ahead of the hips in a glide and looks along travel', () => {
    const { rig, motion } = rigFixture()
    rig.object.rotation.y = 0.7
    const travel = new T.Vector3(3, -4, -15)
    motion.update({
      ...basePose, grounded: false, glideBlend: 1, speed: Math.hypot(travel.x, travel.z),
      forwardSpeed: -travel.z, lateralSpeed: travel.x, verticalSpeed: travel.y,
    }, rig)
    const pelvis = rig.pelvis.getWorldPosition(new T.Vector3())
    const head = rig.head.getWorldPosition(new T.Vector3())
    const riderForward = new T.Vector3(0, 0, -1).applyQuaternion(rig.object.quaternion)
    expect(head.sub(pelvis).dot(riderForward)).toBeGreaterThan(0)
    const look = new T.Vector3(0, 0, -1).applyQuaternion(rig.head.getWorldQuaternion(new T.Quaternion()))
    expect(look.dot(travel.applyQuaternion(rig.object.quaternion).normalize())).toBeGreaterThan(0.98)
  })

  it('reaches both hands toward a tow ahead of a sideways board stance', () => {
    const { rig, motion } = rigFixture()
    rig.object.rotation.set(0.08, 0.7, 0.2)
    const towDirection = new T.Vector3(0.4, 0.1, -1).normalize().applyQuaternion(rig.object.quaternion)
    motion.update({
      ...basePose, boardBlend: 1, boardActive: true, physicalBank: true, bankRad: 0.2, towed: true, towDirection,
    }, rig)
    const riderForward = new T.Vector3(0, 0, -1).applyQuaternion(rig.object.quaternion)
    for (const arm of [rig.leftArm, rig.rightArm]) {
      const reach = handReach(arm)
      expect(reach.dot(riderForward)).toBeGreaterThan(0)
      expect(reach.normalize().dot(towDirection)).toBeGreaterThan(0.85)
    }
  })

  it('hangs both hands in front at rest and counter-swings them during a forward walk', () => {
    const { rig, motion } = rigFixture()
    rig.object.position.y = REY_REST_HEIGHT
    motion.update({ ...basePose, reset: true }, rig)
    for (const arm of [rig.leftArm, rig.rightArm]) {
      const reach = handReach(arm)
      expect(reach.y).toBeLessThan(0)
      expect(reach.z).toBeLessThan(0)
    }

    const speed = 3
    let leftArmLed = false
    let rightArmLed = false
    for (let frame = 1; frame < 90; frame++) {
      rig.object.position.z = -frame * speed * basePose.dt
      motion.update({ ...basePose, speed, forwardSpeed: speed }, rig)
      const head = rig.head.getWorldPosition(new T.Vector3())
      expect(head.z).toBeLessThan(rig.pelvis.getWorldPosition(new T.Vector3()).z)
      const footDifference = sole(rig.leftLeg.ankle).z - sole(rig.rightLeg.ankle).z
      const armDifference = handReach(rig.leftArm).z - handReach(rig.rightArm).z
      leftArmLed ||= armDifference < -0.08 && footDifference > 0.08
      rightArmLed ||= armDifference > 0.08 && footDifference < -0.08
    }
    expect(leftArmLed && rightArmLed).toBe(true)
  })
})

it.each([false, true])('walks upright on alternating planted boots into a Yeti hug (skipHighFive %s)', skipHighFive => {
  const h = harness()
  // The two sides of the path meet at a shallow ridge. The height field
  // alone is flat, so a boot must use the actual collision surface here.
  const ridge = .01
  h.world.createCollider(RAPIER.ColliderDesc.cuboid(.15, .05, 4)
    .setTranslation(-.25, ridge - .05, -2).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  const rey = new Rey(h.game, h.terrain, new T.Vector3(0, REY_REST_HEIGHT, 0), 0)
  const { rig } = rey
  rey.isLocal = true
  const root = new T.Group()
  root.position.z = -3.5
  root.rotation.y = -Math.PI / 2
  h.game.scene.add(rey.object, root)
  h.game.scene.userData.playerVehicleCache = { active: rey }
  const host: ContactPartner = { root, shoulder: root, reach: 1.19, welcome: 'ready' }
  const remove = registerPartner(h.game.scene, host)
  onTestFinished(() => { remove(); rey.dispose(); h.world.free() })
  const step = () => { h.step(rey); rey.update(FIXED_DT, 1) }
  for (let i = 0; i < 15; i++) step()
  rey.greetYeti(skipHighFive ? { skipHighFive } : undefined)
  const boots = [rig.leftLeg.ankle, rig.rightLeg.ankle]
  let previous = boots.map(sole)
  const swings: number[] = []
  const closingSupports = new Set<number>()
  for (let i = 0; i < 6 / FIXED_DT; i++) {
    step()
    const state = rey.socialState
    // The partner's palm solver is exercised in the full reunion test.
    if (!skipHighFive && host.contact && state.contactSeconds >= STRIKE) host.contact.clapped = true
    if (state.lift > 0) break
    const up = new T.Vector3(0, 1, 0).applyQuaternion(rig.torso.getWorldQuaternion(new T.Quaternion()))
    expect(up.y).toBeGreaterThan(Math.cos(10 * Math.PI / 180))
    const feet = boots.map(sole)
    for (const [side, foot] of feet.entries()) {
      const floor = foot.x < -.1 ? ridge : 0
      if (Math.abs(foot.y - floor) > .003 || foot.distanceTo(previous[side]) > .002) continue
      if (feet[1 - side].y < ridge + .04) continue
      if (state.hug > 0) closingSupports.add(side)
      else if (state.mode === 'greet-walk' && swings.at(-1) !== side) swings.push(side)
    }
    previous = feet
  }
  expect(swings.length).toBeGreaterThanOrEqual(3)
  expect(closingSupports.size).toBe(2)
  expect(rey.socialState.lift).toBeGreaterThan(0)
})

describe('Rey’s board support', () => {
  it('hovers without thrust over a ledge whose centre projection has no supporting collider', () => {
    const h = harness(9.81, false)
    h.terrain.heightAt = () => -12
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(4, 0.3, 0.5)
      .setTranslation(0, -0.3, -0.82).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(4, 0.3, 0.5)
      .setTranslation(0, -0.3, 0.82).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
    h.world.step()
    const rey = new Rey(h.game, h.terrain, new T.Vector3(0, reyHoverHeight.value - REY_BOARD_Y, 0))
    try {
      rey.isLocal = false
      rey.input.special = true
      // No stick: since #1753 the forward stick pushes the board along dry ground.
      h.step(rey, 120)
      const { x, y, z } = rey.body.translation()
      expect(y).toBeGreaterThan(-REY_BOARD_Y)
      expect(Math.hypot(x, z)).toBeLessThan(0.1)
      expect(rey.wheelsGrounded).toBeGreaterThan(0)
      expect(rey.getWaterWheels()).toHaveLength(2)
    } finally {
      rey.dispose()
      h.world.free()
    }
  })

  it('hands detail off cleanly and preserves water registration and covered near draws', () => {
    const h = harness()
    const rey = new Rey(h.game, h.terrain, new T.Vector3(0, 2, 0))
    try {
      const board = rey.hoverboard
      const nearTriangles = (board.deckMesh.geometry.index!.count + board.waveMesh.geometry.index!.count) / 3
      expect(nearTriangles).toBeLessThanOrEqual(720)
      board.setDetail(1)
      expect(board.deckMesh.visible).toBe(true)
      expect(board.waveMesh.visible).toBe(false)
      board.setDetail(2)
      expect(board.deckMesh.visible).toBe(false)
      expect(board.waveMesh.visible).toBe(false)
      expect(waterSortOf(board.deckMesh)).toBe('split')
      expect(waterSortOf(board.waveMesh)).toBe('split')
      rey.drawCoveredParts(() => {
        expect(board.detail).toBe(0)
        expect(board.object.visible).toBe(true)
        expect(board.waveMesh.visible).toBe(true)
      })
      expect(board.detail).toBe(2)
      expect(board.deckMesh.visible).toBe(false)
      expect(board.object.visible).toBe(false)
      board.setDetail(0)
      expect(board.deckMesh.visible).toBe(true)
      expect(board.waveMesh.visible).toBe(true)
      expect(rey.ridePosition.position.y).toBeGreaterThan(rey.noseLocal(new T.Vector3()).y)
      expect(rey.noseLocal(new T.Vector3()).z).toBeLessThan(rey.towHitchLocal(new T.Vector3()).z)
      expect(rey.object.userData.ownLamps).toBe(true)
      expect(rey.rig.head.userData.hideInRide).toBe(true)
    } finally {
      rey.dispose()
      h.world.free()
    }
  })
})
