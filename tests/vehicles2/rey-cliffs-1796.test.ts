import { Quaternion, Vector3 } from 'three/webgpu'
import { beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { FIXED_DT as dt, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { cordPull } from '../../src/gear/bungee/rope'
import { bungeeDamping, bungeeMaxPull, bungeeStiffness } from '../../src/gear/bungee/params'
import { Rey } from '../../src/vehicles/rey/Rey'
import { REY_SHOULDER_Y } from '../../src/vehicles/rey/params'
import { Swing } from '../../src/vehicles/rey/swing'
import { harness } from './harness'

beforeAll(initPhysics)
const up = new Vector3(0, 1, 0)
const forward = new Vector3(0, 0, -1)

function scene(y = 5, angle = 0, height = 40) {
  const h = harness()
  const normal = new Vector3(0, Math.sin(angle), Math.cos(angle))
  const rot = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -angle)
  const centre = new Vector3(0, height / 2 - y, -1).applyQuaternion(rot)
  h.world.createCollider(RAPIER.ColliderDesc.cuboid(10, height / 2, 1)
    .setTranslation(centre.x, centre.y + y, centre.z).setRotation(rot)
    .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  const rey = new Rey(h.game, h.terrain, new Vector3(0, y, .68))
  h.world.step()
  onTestFinished(() => { rey.dispose(); h.world.free() })
  const input = h.game.input.state
  const tick = (n = 1) => {
    for (let i = 0; i < n; i++) {
      h.step(rey)
      rey.update(dt, 1)
    }
    return new Vector3().copy(rey.body.translation())
  }
  const translate = vi.spyOn(rey.body, 'setTranslation')
  return { rey, normal, input, tick, translate, world: h.world, move: rey.traversal, cliff: rey.traversal.cliff }
}

it.each([0, .42])('climbs hand over foot and traverses both ways at wall tilt %s', angle => {
  const { rey, input, tick, cliff, normal, translate } = scene(6, angle)
  input.y = 1
  const start = tick(8)
  const planted = new Set<number>()
  const { leftLeg, rightLeg, leftArm, rightArm } = rey.rig
  const joints = [leftLeg.ankle, rightLeg.ankle, leftArm.wrist, rightArm.wrist]
  for (let frame = 0; frame < 21; frame++) {
    tick()
    expect(cliff.mode).toBe('crawl')
    expect(cliff.normal.dot(normal)).toBeGreaterThan(.99)
    for (const [i, c] of cliff.contacts.entries()) {
      expect(c.supported).toBe(true)
      if (c.lift > .001) continue
      const joint = joints[i].getWorldPosition(new Vector3())
      const gap = joint.sub(c.point).dot(normal)
      expect(gap).toBeGreaterThan(0)
      expect(gap).toBeLessThan(c.hand ? .12 : .17)
      planted.add(i)
    }
  }
  expect(planted.size).toBe(4)
  const high = tick()
  expect(high.y).toBeGreaterThan(start.y)
  input.y = 0
  input.x = 1
  const right = tick(12)
  expect(right.x).toBeGreaterThan(high.x)
  input.x = -1
  input.y = -1
  const down = tick(15)
  expect(down.y).toBeLessThan(right.y)
  expect(down.x).toBeLessThan(right.x)
  input.brakes = true
  tick()
  expect(cliff.mode).toBeUndefined()
  expect(normal.dot(rey.body.linvel())).toBeGreaterThan(0)
  expect(rey.body.linvel().y).toBeGreaterThan(0)
  expect(translate).not.toHaveBeenCalled()
})

it('plants both boots, leans away from the rock, descends and kicks free of the rope', () => {
  const { rey, input, tick, cliff, move, translate } = scene()
  const release = vi.fn()
  move.hook(rey.body.translation(), new Vector3(0, 23, 0), 0, 1, 100, release)
  input.y = 1
  const start = tick(8)
  for (const y of [1, -1]) {
    input.y = y
    for (let i = 0; i < 16; i++) {
      const p = tick()
      expect(cliff.mode).toBe('rappel')
      expect(p.z).toBeGreaterThan(.36)
      const { torso, head, leftLeg, rightLeg } = rey.rig
      expect(head.getWorldPosition(new Vector3()).z).toBeGreaterThan(torso.getWorldPosition(new Vector3()).z)
      for (const leg of [leftLeg, rightLeg]) {
        expect(up.clone().applyQuaternion(leg.ankle.getWorldQuaternion(new Quaternion())).dot(cliff.normal)).toBeGreaterThan(.99)
        expect(leg.ankle.getWorldPosition(new Vector3()).z).toBeGreaterThan(.08)
      }
    }
    if (y > 0) expect(rey.body.translation().y).toBeGreaterThan(start.y)
    expect(y * rey.body.linvel().y).toBeGreaterThan(0)
  }
  input.brakes = true
  tick()
  expect(release).toHaveBeenCalledOnce()
  expect(rey.body.linvel().z).toBeGreaterThan(0)
  expect(rey.body.linvel().y).toBeGreaterThan(0)
  expect(translate).not.toHaveBeenCalled()
})

it.each([
  { angle: 0, forward: 1, reel: 0 },
  { angle: 0, forward: 0, reel: 30 },
  { angle: .52, forward: 1, reel: 30 },
])('stops at the planted hook under sustained wall input %o', ({ angle, forward, reel }) => {
  const { rey, input, tick, move, cliff, translate } = scene(5, angle)
  const anchor = new Vector3(0, 9, -4 * Math.tan(angle))
  move.hook(rey.body.translation(), anchor, reel, 1, 100, () => {})
  input.y = forward
  const rising = tick(10)
  expect(rising.y).toBeGreaterThan(5)
  expect(rising.y).toBeLessThan(anchor.y)
  let peak = rising.y
  for (let i = 0; i < 150; i++) peak = Math.max(peak, tick().y)
  expect(peak + REY_SHOULDER_Y).toBeLessThanOrEqual(anchor.y + .001)
  expect(cliff.mode).toBe('rappel')
  expect(move.attached).toBe(true)
  expect(tick(50).y + REY_SHOULDER_Y).toBeCloseTo(anchor.y, 2)
  expect(Math.abs(rey.body.linvel().y)).toBeLessThan(.01)
  input.y = -1
  expect(tick(15).y).toBeLessThan(peak)
  expect(translate).not.toHaveBeenCalled()
})

it('kicks away from a wall without launching above the hook after a zip', () => {
  const { rey, input, tick, move } = scene()
  const anchor = new Vector3(0, 9, 0)
  rey.teleport(new Vector3(0, 5, 8), 0)
  move.hook(rey.body.translation(), anchor, 30, 1, 100, () => {})
  input.y = 1
  tick(120)
  expect(move.cliff.mode).toBe('rappel')
  input.brakes = true
  const p = tick(10)
  expect(move.attached).toBe(false)
  expect(p.z).toBeGreaterThan(1)
  expect(p.y).toBeLessThanOrEqual(anchor.y)
})

it('releases a hook at a real lip and mantles onto the top', () => {
  const { rey, input, tick, move } = scene(5, 0, 9)
  move.hook(rey.body.translation(), new Vector3(0, 9, 0), 30, 1, 100, () => {})
  input.y = 1
  const p = tick(75)
  expect(move.attached).toBe(false)
  expect(p.y).toBeGreaterThan(9)
  expect(p.z).toBeLessThan(0)
})

it('rises along the wall when swinging away from the plumb line', () => {
  const { rey, input, tick, move } = scene()
  const anchor = new Vector3(0, 11, 0)
  move.hook(rey.body.translation(), anchor, 0, 1, 100, () => {})
  input.x = 1
  const start = tick(4), end = tick(30)
  expect(end.x).toBeGreaterThan(start.x)
  expect(end.y).toBeGreaterThan(start.y)
  expect(Math.abs(end.distanceTo(anchor) - start.distanceTo(anchor))).toBeLessThan(.6)
})

it('runs up a tall wall, clears the lip and returns to ground movement', () => {
  const { rey, input, tick, cliff, translate } = scene(4, 0, 9)
  rey.body.setLinvel({ x: 0, y: 0, z: -10 }, true)
  input.y = 1
  tick(4)
  expect(cliff.mode).toBe('sprint')
  expect(cliff.normal.z).toBeGreaterThan(.99)
  const p = tick(37)
  expect(p.y).toBeGreaterThan(9)
  expect(p.z).toBeLessThan(0)
  expect(cliff.mode).toBeUndefined()
  expect(translate).not.toHaveBeenCalled()
})

it('rounds a convex corner without sticking to empty space', () => {
  const { input, tick, cliff, rey } = scene()
  rey.teleport(new Vector3(9.45, 5, .52))
  input.y = 1
  tick(3)
  input.y = 0
  input.x = 1
  const p = tick(36)
  expect(cliff.mode).toBe('crawl')
  expect(cliff.normal.x).toBeGreaterThan(.8)
  expect(p.x).toBeGreaterThan(10)
  expect(p.z).toBeLessThan(0)
})

it.each(['pause', 'up', 'across'])('keeps continuous four-point contact at a convex edge (%s)', path => {
  const { input, tick, cliff, rey } = scene()
  rey.teleport(new Vector3(9.45, 5, .52))
  input.y = 1
  tick(3)
  input.y = 0
  // At half a metre per second it takes about 92 ticks to reach the
  // middle of the arc from 55 cm before the edge.
  input.x = .2
  if (path !== 'across') {
    tick(92)
    input.x = 0
    input.y = path === 'up' ? .3 : 0
    tick(30)
  }
  const { pelvis, torso, head, leftArm, rightArm, leftLeg, rightLeg } = rey.rig
  const joints = [pelvis, torso, head, leftArm.wrist, rightArm.wrist, leftLeg.ankle, rightLeg.ankle]
  const last = joints.map(j => j.getWorldPosition(new Vector3()))
  const normal = cliff.normal.clone(), point = new Vector3()
  const start = rey.body.translation()
  let mode = cliff.mode, changes = 0, misses = 0, turn = 0, motion = 0, travel = 0
  for (let i = 0; i < 180; i++) {
    tick()
    if (cliff.mode !== mode) changes++
    mode = cliff.mode
    if (mode !== 'crawl' || cliff.contacts.some(c => !c.supported)) misses++
    const angle = normal.angleTo(cliff.normal)
    turn = Math.max(turn, angle)
    travel += angle
    normal.copy(cliff.normal)
    joints.forEach((joint, index) => {
      joint.getWorldPosition(point)
      motion = Math.max(motion, last[index].distanceTo(point))
      last[index].copy(point)
    })
  }
  const end = rey.body.translation()
  if (process.env.REY_TRACE) console.log({ path, changes, misses, turn, travel, motion, start, end, normal })
  expect(changes).toBe(0)
  expect(misses).toBe(0)
  expect(turn).toBeLessThan(path === 'across' ? .08 : .001)
  expect(motion).toBeLessThan(path === 'pause' ? .001 : .1)
  if (path === 'across') {
    expect(travel).toBeCloseTo(Math.PI / 2, 1)
    expect(end.z).toBeLessThan(0)
    expect(normal.x).toBeGreaterThan(.99)
  } else {
    expect(Math.min(normal.x, normal.z)).toBeGreaterThan(.4)
    if (path === 'up') expect(end.y).toBeGreaterThan(start.y)
    else {
      expect(new Vector3().copy(end).distanceTo(start)).toBeLessThan(.001)
      input.brakes = true
      tick()
      expect(cliff.mode).toBeUndefined()
      expect(normal.dot(rey.body.linvel())).toBeGreaterThan(0)
    }
  }
})

it('turns onto an inside wall, then releases when the wall ends', () => {
  const { input, tick, cliff, world, rey } = scene()
  const side = world.createCollider(RAPIER.ColliderDesc.cuboid(1, 20, 5)
    .setTranslation(2, 20, 5).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  world.step()
  input.y = 1
  tick(3)
  input.y = 0
  input.x = 1
  for (let i = 0; i < 40; i++) {
    tick()
    expect(cliff.mode).toBe('crawl')
  }
  expect(cliff.normal.x).toBeLessThan(-.99)
  expect(rey.body.translation().z).toBeGreaterThan(1)
  world.removeCollider(side, true)
  tick(2)
  expect(cliff.mode).toBeUndefined()
})

it('releases at the base and lets Rey back away on foot', () => {
  const { input, tick, cliff } = scene(1.25)
  input.y = 1
  tick(4)
  input.y = -1
  const p = tick(35)
  expect(cliff.mode).toBeUndefined()
  expect(p.z).toBeGreaterThan(1)
})

it('keeps a diving pendulum inside its sphere and carries speed through the bottom', () => {
  const swing = new Swing()
  const p = new Vector3(0, 19, 10), v = new Vector3(0, -12, -1), dv = new Vector3()
  swing.attach(p, new Vector3(0, 22, 0))
  // Same mass, entry velocity, gravity and anchor with the original
  // damped tow. Compare horizontal speed at each rider's closest pass.
  const towed = p.clone(), velocity = v.clone(), inward = new Vector3()
  const tuning = { omega: bungeeStiffness.value, zeta: bungeeDamping.value, maxAccel: bungeeMaxPull.value * 9.81 }
  let bottom = 0, towBottom = 0, nearest = Infinity
  for (let i = 0; i < 100; i++) {
    swing.step(p, v, dt, 9.81, forward, 0, 0, 0, Infinity, 1, 100, dv)
    v.add(dv)
    v.y -= 9.81 * dt
    if (swing.taut) expect(v.dot(swing.radial)).toBeLessThanOrEqual(.001)
    p.addScaledVector(v, dt)
    expect(p.distanceTo(swing.anchor)).toBeLessThanOrEqual(swing.length + 1e-5)
    if (Math.abs(p.z) < .5) bottom = Math.max(bottom, Math.abs(v.z))
    const span = inward.subVectors(swing.anchor, towed).length()
    inward.normalize()
    const force = cordPull(span, swing.length, -velocity.dot(inward), 1, tuning)
    velocity.addScaledVector(inward, force * dt)
    velocity.y -= 9.81 * dt
    towed.addScaledVector(velocity, dt)
    if (Math.abs(towed.z) < nearest) {
      nearest = Math.abs(towed.z)
      towBottom = Math.abs(velocity.z)
    }
  }
  expect(bottom).toBeGreaterThan(towBottom)
  expect(bottom).toBeGreaterThan(12)
})

it('lifts a low swing and boosts only loaded rising releases', () => {
  const swing = new Swing(), dv = new Vector3()
  const p = new Vector3(0, 1.2, 0), v = new Vector3(0, -5, -12)
  swing.attach(p, new Vector3(0, 12, 0))
  swing.step(p, v, dt, 9.81, forward, 0, 0, 0, .28, 1, 100, dv)
  expect(v.y + dv.y).toBeGreaterThan(0)
  swing.taut = true
  expect(swing.release(v, dv).length()).toBe(0)
  v.y = 8
  expect(swing.release(v, dv).y).toBeGreaterThan(0)
  expect(dv.z).toBeLessThan(0)
  swing.taut = false
  expect(swing.release(v, dv).length()).toBe(0)
})

it('steers along the arc and takes in line under forward input', () => {
  const swing = new Swing(), dv = new Vector3()
  const p = new Vector3(0, 6, 0), v = new Vector3(0, 0, -12)
  swing.attach(p, new Vector3(0, 20, 0))
  const length = swing.length
  swing.step(p, v, dt, 9.81, forward, 1, 1, 0, 5, 1, 100, dv)
  expect(dv.x).toBeGreaterThan(0)
  expect(swing.length).toBeLessThan(length)
  expect(v.add(dv).y).toBeGreaterThan(0)
})

it('converts a zip arrival into a higher free arc on a fresh jump', () => {
  const { rey, input, tick, move } = scene(5, 0, 8)
  const anchor = new Vector3(0, 8, 0)
  rey.teleport(new Vector3(0, 5, 8), 0)
  move.hook(rey.body.translation(), anchor, 30, 1, 100, () => {})
  for (let i = 0; i < 30 && move.swing.arrival === 0; i++) tick()
  expect(move.swing.arrival).toBeGreaterThan(0)
  input.brakes = true
  tick()
  input.brakes = false
  expect(move.attached).toBe(false)
  expect(tick(25).y).toBeGreaterThan(anchor.y + 3)
})
