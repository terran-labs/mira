// Rey used to fall off the first overhang and take tiny steps even at a sprint.
import { Quaternion, Vector3 } from 'three/webgpu'
import { beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { FIXED_DT as dt, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { Rey } from '../../src/vehicles/rey/Rey'
import { harness } from './harness'

beforeAll(initPhysics)

// Tangent slabs around a quarter circle. Radius zero gives a square inside
// corner. Positive radius puts real seams between the wall and the roof.
function cave(radius: number, height = 8) {
  const h = harness()
  const step = Math.PI / 12
  const half = radius * Math.tan(step / 2)
  function slab(y: number, z: number, tilt: number, length: number) {
    const rot = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), tilt)
    const centre = new Vector3(0, 0, -.5).applyQuaternion(rot)
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(12, length / 2, .5)
      .setRotation(rot).setTranslation(0, y + centre.y, z + centre.z)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  }
  slab((height + half) / 2, 0, 0, height + half)
  if (radius) {
    for (let i = 1; i < 6; i++) {
      const a = step * i
      slab(height + radius * Math.sin(a), radius * (1 - Math.cos(a)), a, 2 * half)
    }
  }
  slab(height + radius, radius - half + 20, Math.PI / 2, 40)
  const rey = new Rey(h.game, h.terrain, new Vector3(0, 4, .68))
  h.world.step()
  onTestFinished(() => { rey.dispose(); h.world.free() })
  const translate = vi.spyOn(rey.body, 'setTranslation')
  const tick = (frames = 1) => {
    for (let i = 0; i < frames; i++) {
      h.step(rey)
      rey.update(dt, 1)
    }
    return new Vector3().copy(rey.body.translation())
  }
  return { tick, rey, input: h.game.input.state, cliff: rey.traversal.cliff, translate }
}

it.each([0, 3])('climbs around a %s m bend, holds the roof, traverses and kicks down', radius => {
  const { tick, rey, input, cliff, translate } = cave(radius)
  input.y = 1
  input.sprint = radius > 0
  let p = tick()
  const previous = cliff.rise.clone()
  for (let i = 0; i < 250 && p.z < radius + 2; i++) {
    p = tick()
    expect(cliff.mode).toBeDefined()
    expect(cliff.rise.dot(previous)).toBeGreaterThan(0)
    expect(cliff.right.x).toBeGreaterThan(0)
    previous.copy(cliff.rise)
  }
  expect(p.z).toBeGreaterThanOrEqual(radius + 2)
  expect(cliff.normal.y).toBeCloseTo(-1)
  const roof = tick(25)
  expect(roof.z).toBeGreaterThan(p.z)
  expect(roof.y).toBeCloseTo(p.y, 2)
  input.y = 0
  const stopped = tick(25)
  expect(tick(50).distanceTo(stopped)).toBeLessThan(.01)
  expect(cliff.mode).toBe('crawl')
  for (const c of cliff.contacts) {
    expect(c.supported).toBe(true)
    expect(c.point.y).toBeCloseTo(8 + radius)
    expect(c.lift).toBe(0)
  }
  input.x = 1
  expect(tick(12).x).toBeGreaterThan(stopped.x)
  input.x = 0
  input.brakes = true
  tick()
  expect(cliff.mode).toBeUndefined()
  expect(rey.body.linvel().y).toBeLessThan(0)
  expect(tick(5).y).toBeLessThan(stopped.y)
  expect(translate).not.toHaveBeenCalled()
})

it('keeps the same face when climbing straight up a spire edge and pausing', () => {
  const h = harness()
  h.world.createCollider(RAPIER.ColliderDesc.cuboid(10, 25, 10)
    .setTranslation(0, 25, -10).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  const rey = new Rey(h.game, h.terrain, new Vector3(10.39, 9, .48))
  onTestFinished(() => { rey.dispose(); h.world.free() })
  rey.body.setRotation(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 4), true)
  h.world.step()
  const { cliff } = rey.traversal
  const input = h.game.input.state
  for (let i = 0; i < 120; i++) {
    input.y = i < 50 ? 1 : 0
    input.sprint = i < 50
    h.step(rey)
    rey.update(dt, 1)
    expect(cliff.mode).toBeDefined()
    expect(cliff.support.z).toBeCloseTo(1)
    expect(cliff.normal.z).toBeCloseTo(1)
    expect(cliff.contacts.some(c => c.hand && c.supported)).toBe(true)
  }
  expect(rey.body.translation().y).toBeGreaterThan(9)
  expect(rey.body.linvel().y).toBeCloseTo(0)
})

it.each(['spire', 'underside'])('holds, rounds and reverses the outside %s ridge without a single air tick', kind => {
  const h = harness()
  const rock = h.world.createCollider(RAPIER.ColliderDesc.cuboid(10, 15, 10)
    .setTranslation(0, 20, -10).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  const roof = kind === 'underside'
  const rey = new Rey(h.game, h.terrain, roof ? new Vector3(0, 5.5, .52) : new Vector3(9.45, 9, .52))
  onTestFinished(() => { rey.dispose(); h.world.free() })
  h.world.step()
  const translate = vi.spyOn(rey.body, 'setTranslation')
  const { cliff } = rey.traversal
  const { state } = h.game.input
  const target = roof ? new Vector3(0, -1, 0) : new Vector3(1, 0, 0)
  const normal = new Vector3(0, 0, 1), support = normal.clone()
  let switches = 0
  function tick(count: number, x: number, y: number) {
    state.x = x
    state.y = y
    for (let i = 0; i < count; i++) {
      h.step(rey)
      rey.update(dt, 1)
      expect(cliff.mode).toBeDefined()
      expect(normal.dot(cliff.normal)).toBeGreaterThan(0)
      if (support.dot(cliff.support) < .5) switches++
      normal.copy(cliff.normal)
      support.copy(cliff.support)
      expect(rey.rig.pelvis.quaternion.length()).toBeCloseTo(1)
    }
    return new Vector3().copy(rey.body.translation())
  }
  tick(3, 0, 1)
  const move = (count: number, sign: number) => tick(count, roof ? 0 : sign, roof ? -sign : 0)
  for (let i = 0; i < 40 && !switches; i++) move(1, 1)
  expect(switches).toBe(1)
  const rest = move(25, 0)
  expect(move(35, 0).distanceTo(rest)).toBeLessThan(.01)
  expect(normal.dot(target)).toBeCloseTo(1)
  expect(cliff.contacts.some(c => c.hand && c.supported)).toBe(true)
  expect(move(38, 1).z).toBeLessThan(0)
  expect(switches).toBe(1)
  expect(move(65, -1).z).toBeGreaterThan(0)
  expect(normal.z).toBeCloseTo(1)
  expect(switches).toBe(2)
  expect(translate).not.toHaveBeenCalled()
  h.world.removeCollider(rock, true)
  h.world.step()
  state.x = state.y = 0
  h.step(rey)
  expect(cliff.mode).toBeUndefined()
})

it.each([0, .55])('catches a thin deck from below with hook offset %s and climbs outside its rail', offset => {
  const h = harness()
  const deck = 9, edge = 4
  h.world.createCollider(RAPIER.ColliderDesc.cuboid(8, .04, edge)
    .setTranslation(0, deck + .04, 0).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  h.world.createCollider(RAPIER.ColliderDesc.cuboid(8, .6, .1)
    .setTranslation(0, deck + .68, edge - .1).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  const rey = new Rey(h.game, h.terrain, new Vector3(0, 3, 0))
  onTestFinished(() => { rey.dispose(); h.world.free() })
  h.world.step()
  const translate = vi.spyOn(rey.body, 'setTranslation')
  const release = vi.fn()
  const { cliff } = rey.traversal
  rey.traversal.hook(rey.body.translation(), new Vector3(offset, deck, 0), 30, 1, 100, release)
  const tick = () => {
    h.step(rey)
    rey.update(dt, 1)
    return new Vector3().copy(rey.body.translation())
  }
  for (let i = 0; i < 90; i++) {
    const p = tick()
    expect(p.y).toBeLessThan(deck)
    expect(rey.traversal.jumped).toBe(false)
  }
  expect(release).toHaveBeenCalledOnce()
  expect(cliff.mode).toBe('crawl')
  expect(cliff.normal.y).toBeCloseTo(-1)
  expect(cliff.right.length()).toBeCloseTo(1)
  expect(cliff.contacts.every(c => c.supported)).toBe(true)
  const start = tick()
  h.game.input.state.y = 1
  let outside = false, crossed = false
  for (let i = 0; i < 200; i++) {
    const p = tick()
    if (p.z > edge) outside = true
    if (!outside) {
      expect(p.y).toBeLessThan(deck)
      expect(cliff.mode).toBeDefined()
    }
    if (p.y >= deck) {
      expect(outside).toBe(true)
      if (p.z < edge && p.y > deck + 1.28) {
        crossed = true
        break
      }
    }
  }
  expect(start.z).toBeLessThan(edge)
  expect(crossed).toBe(true)
  expect(translate).not.toHaveBeenCalled()
})

it('gains speed through longer pulls with planted palms and soles', () => {
  function measure(sprint: boolean) {
    const { tick, rey, input, cliff } = cave(0, 50)
    input.y = 1
    input.sprint = sprint
    const start = tick(20)
    const { leftLeg, rightLeg, leftArm, rightArm } = rey.rig
    const joints = [leftLeg.ankle, rightLeg.ankle, leftArm.wrist, rightArm.wrist]
    const limbs = joints.map(() => ({ low: Infinity, high: -Infinity, plants: 0, last: NaN }))
    const point = new Vector3()
    const frames = Math.round(2 / dt)
    let end = start
    for (let i = 0; i < frames; i++) {
      end = tick()
      for (const [j, c] of cliff.contacts.entries()) {
        expect(c.supported).toBe(true)
        const limb = limbs[j]
        const y = joints[j].getWorldPosition(point).y - end.y
        limb.low = Math.min(limb.low, y)
        limb.high = Math.max(limb.high, y)
        if (c.lift > 0) limb.last = NaN
        else {
          if (Number.isNaN(limb.last)) limb.plants++
          else expect(c.point.y).toBeCloseTo(limb.last, 4)
          limb.last = c.point.y
        }
      }
    }
    const travel = end.y - start.y
    const reach = limbs.map(l => l.high - l.low)
    const grips = limbs[2].plants
    console.info('Rey wall climb', { sprint, reach, gripsPerSecond: grips / (frames * dt), metresPerGrip: travel / grips })
    expect(grips).toBeGreaterThan(1)
    return { reach, travel, grips }
  }
  const hold = measure(false), shift = measure(true)
  expect(shift.travel).toBeGreaterThan(hold.travel)
  expect(shift.travel / shift.grips).toBeGreaterThan(hold.travel / hold.grips)
  for (const [i, reach] of hold.reach.entries()) {
    expect(reach).toBeGreaterThan(0)
    expect(shift.reach[i]).toBeGreaterThan(reach)
  }
})
