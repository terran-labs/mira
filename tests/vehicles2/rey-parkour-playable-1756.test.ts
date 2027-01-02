import { type SkinnedMesh, Vector3 } from 'three/webgpu'
import { beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { Rey } from '../../src/vehicles/rey/Rey'
import { reyRunSpeed, reyWalkSpeed } from '../../src/vehicles/rey/params'
import { parkourFor } from '../../src/vehicles/rey/parkour'
import { harness } from './harness'

beforeAll(initPhysics)

function scene(y = 1) {
  const h = harness()
  const rey = new Rey(h.game, h.terrain, new Vector3(0, y, 0))
  onTestFinished(() => { rey.dispose(); h.world.free() })
  const input = h.game.input.state
  const box = (x: number, height: number, z: number, width: number, depth: number) =>
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(width, height / 2, depth)
      .setTranslation(x, height / 2, z).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  h.step(rey, y === 1 ? 35 : 1)
  const move = parkourFor.get(rey)!
  const tick = () => {
    h.step(rey)
    rey.update(FIXED_DT, 1)
    expect(Number.isFinite(rey.body.linvel().y + rey.rig.torso.rotation.x)).toBe(true)
  }
  const translate = vi.spyOn(rey.body, 'setTranslation')
  return { ...h, rey, input, box, tick, move, translate }
}

it('walks upright, sprints into a slide and rolls when C is tapped', () => {
  const { rey, tick, input, move, translate } = scene()
  input.y = 1
  for (const sprint of [false, true]) {
    input.sprint = sprint
    for (let i = 0; i < 55; i++) tick()
    const speed = -rey.body.linvel().z
    console.info('Rey flat ground m/s', sprint ? 'sprint' : 'walk', speed)
    const goal = sprint ? reyRunSpeed.value : reyWalkSpeed.value
    expect(Math.abs(speed - goal)).toBeLessThan(goal * .1)
    expect(move.state).toBe(sprint ? 'sprint' : 'ground')
    expect(rey.rig.torso.rotation.x < -.2).toBe(sprint)
  }
  input.z = -1
  tick()
  expect(move.state).toBe('slide')
  input.z = 0
  tick()
  expect(move.state).toBe('roll')
  expect(rey.body.linvel().y).toBeGreaterThan(0)
  expect(translate).not.toHaveBeenCalled()
})

it.each([[0, 0, 0, 'x', -1], [0, -1, 0, 'x', 1], [-1, 0, 0, 'z', 1],
  [1, 0, 0, 'z', -1], [0, 0, 1, 'y', -1]] as const)(
  'spends one directional air charge for x=%s y=%s w=%s', (x, y, w, axis, sign) => {
    const { rey, tick, input, move } = scene()
    input.brakes = true
    tick()
    input.brakes = false
    for (let i = 0; i < 20; i++) tick()
    const before = rey.body.linvel().y
    Object.assign(input, { x, y, w, brakes: true })
    tick()
    expect(rey.body.linvel().y).toBeGreaterThan(before)
    input.brakes = false
    for (let i = 0; i < 8; i++) tick()
    expect(move.bootPulse).toBeGreaterThan(0)
    expect(rey.rig.pelvis.rotation[axis] * sign).toBeGreaterThan(.4)
    input.special = true
    tick()
    expect(rey.isHoverboarding).toBe(true)
    input.special = false
    tick()
    input.brakes = true
    tick()
    expect(rey.jumps).toBe(2)
    input.brakes = false
    for (let i = 0; i < 160 && !rey.airJumpReady; i++) tick()
    expect(rey.airJumpReady).toBe(true)
  })

it('can mount and dismount on the way down and hold the second jump into a glide', () => {
  const { rey, tick, input } = scene()
  input.brakes = true
  for (let i = 0; i < 54; i++) tick()
  input.brakes = false
  input.special = true
  tick()
  expect(rey.isHoverboarding).toBe(true)
  expect(rey.gliderDeployed).toBe(false)
  input.special = false
  tick()
  expect(rey.isHoverboarding).toBe(false)
  input.brakes = true
  tick()
  expect(rey.jumps).toBe(2)
  for (let i = 0; i < 85 && !rey.gliderDeployed; i++) tick()
  expect(rey.gliderDeployed).toBe(true)
})

it('raises only the bottom cap by 55 cm, then rolls and restores the collider', () => {
  const { rey, tick, input, move } = scene(5)
  const collider = rey.body.collider(0)
  const height = collider.halfHeight()
  rey.body.setLinvel({ x: 0, y: 0, z: -8 }, true)
  input.z = -1
  tick()
  const offset = collider.translationWrtParent()!.y
  expect(offset + collider.halfHeight()).toBeCloseTo(height)
  expect(offset - collider.halfHeight() + height).toBeCloseTo(.55)
  for (let i = 0; i < 65 && move.state !== 'roll'; i++) tick()
  expect(move.state).toBe('roll')
  input.z = 0
  for (let i = 0; i < 45; i++) tick()
  expect(rey.body.translation().y).toBeCloseTo(rey.restHeight(), 1)
  expect(collider.halfHeight()).toBeCloseTo(height)
  expect(collider.translationWrtParent()!.y).toBeCloseTo(0)
})

it('kicks up and away, turns through a backflip and grips the opposite wall', () => {
  const { rey, tick, input, box, move, translate, world } = scene(5)
  box(0, 50, -1, 8, .4)
  box(0, 50, 5, 8, .4)
  world.step()
  input.y = 1
  input.sprint = true
  for (let i = 0; i < 8; i++) tick()
  expect(rey.traversal.cliff.mode).toBe('sprint')
  for (const sign of [1, -1]) {
    const y = rey.body.translation().y
    input.brakes = true
    tick()
    expect(rey.body.linvel().z * sign).toBeGreaterThan(0)
    expect(move.kicking).toBe(true)
    input.brakes = false
    for (let i = 0; i < 36 && !rey.traversal.cliff.mode; i++) tick()
    expect(rey.traversal.cliff.normal.z * sign).toBeLessThan(-.9)
    expect(rey.traversal.cliff.mode).toBe('sprint')
    expect(rey.body.translation().y).toBeGreaterThan(y)
    expect(rey.airJumpReady).toBe(true)
  }
  expect(translate).not.toHaveBeenCalled()
})

it('makes a released jump lower without turning a held jump into repeat takeoffs', () => {
  function jump(hold: boolean) {
    const { tick, input, rey } = scene()
    let peak = 0
    for (let i = 0; i < 110; i++) {
      input.brakes = i === 0 || hold
      tick()
      peak = Math.max(peak, rey.body.translation().y)
    }
    expect(rey.jumps).toBe(1)
    return peak
  }
  expect(jump(false)).toBeLessThan(jump(true))
})

it('spends a jump pressed just before ground contact only once', () => {
  const { tick, input, rey } = scene(2)
  while (rey.body.translation().y > 1.45) tick()
  input.z = 1
  tick()
  input.z = 0
  for (let i = 0; i < 10; i++) tick()
  expect(rey.jumps).toBe(1)
  expect(rey.body.linvel().y).toBeGreaterThan(0)
})

it.each([2, 9])('spends the air charge only outside the lip grace period (%i ticks)', delay => {
  const { tick, input, rey, box, world } = scene(2)
  const deck = box(0, 1, 0, 3, 3)
  for (let i = 0; i < 16; i++) tick()
  world.removeCollider(deck, true)
  for (let i = 0; i < delay; i++) tick()
  input.z = 1
  tick()
  expect(rey.body.linvel().y).toBeGreaterThan(0)
  expect(rey.airJumpReady).toBe(delay === 2)
})

it.each([.45, 1.1, 1.45])('vaults a %s m wall at speed with one measured palm and no position writes', height => {
  const { rey, input, tick, box, move, translate } = scene()
  box(0, height, -9, 2, .45)
  input.y = 1
  input.sprint = true
  let entered = 0, exit = 0, contact = Infinity, padHeight = Infinity
  for (let i = 0; i < 70; i++) {
    const before = -rey.body.linvel().z
    tick()
    if (move.state !== 'vault') continue
    // The head is parented directly to the rig. The torso driving the
    // visible suit must follow it even when contacts adjust the pose.
    const mesh = rey.rig.object.getObjectByName('rey-sculpt-body') as SkinnedMesh
    const torso = rey.rig.torso
    torso.updateMatrix()
    expect(mesh.skeleton.bones[1].matrix.elements).toEqual(torso.matrix.elements)
    if (!entered) entered = before
    exit = -rey.body.linvel().z
    expect(move.rightPalm.y).toBeCloseTo(height, 3)
    const hand = rey.rig.rightArm.wrist
    const distance = hand.localToWorld(new Vector3(0, -.05, 0)).distanceTo(move.rightPalm)
    if (distance < contact) {
      contact = distance
      padHeight = hand.localToWorld(new Vector3(0, -.10, 0)).y
    }
  }
  expect(entered).toBeGreaterThan(0)
  expect(exit).toBeGreaterThan(entered * .8)
  expect(contact).toBeLessThan(.10)
  expect(padHeight).toBeGreaterThanOrEqual(height - .01)
  expect(rey.body.translation().z).toBeLessThan(-10)
  expect(translate).not.toHaveBeenCalled()
})

it.each(['sensor', 'high', 'liquid'])('rejects a %s obstacle as a vault', reason => {
  const { input, tick, box, terrain, move } = scene()
  const rail = box(0, reason === 'high' ? 2 : 1, -7, 2, .5)
  if (reason === 'sensor') rail.setSensor(true)
  if (reason === 'liquid') terrain.liquidHeightAt = () => 1
  input.y = 1
  input.sprint = true
  for (let i = 0; i < 42; i++) {
    tick()
    expect(move.state).not.toBe('vault')
  }
})

it.each([true, false])('leaves a steep wall by kick or timeout without relatching (kick %s)', kick => {
  const { rey, input, tick, box, move, translate, world } = scene(6)
  box(1, 15, -12, .4, 22)
  world.step()
  rey.body.setLinvel({ x: 5, y: 0, z: -10 }, true)
  input.y = 1
  tick()
  expect(move.state).toBe('wallrun')
  expect(move.wallNormal.x).toBeLessThan(0)
  if (kick) {
    input.z = 1
    tick()
    expect(rey.body.linvel().x).toBeLessThan(-1)
    expect(rey.body.linvel().y).toBeGreaterThan(1)
  } else {
    for (let i = 0; i < 65; i++) tick()
  }
  expect(move.state).not.toBe('wallrun')
  expect(translate).not.toHaveBeenCalled()
})

it('slides with lower head clearance and restores the collider on board deployment', () => {
  const { rey, input, tick, move } = scene()
  const capsule = rey.body.collider(0)
  const height = capsule.halfHeight()
  input.y = 1
  input.sprint = true
  for (let i = 0; i < 30; i++) tick()
  input.z = -1
  tick()
  expect(move.state).toBe('slide')
  expect(capsule.halfHeight()).toBeLessThan(height)
  input.special = true
  tick()
  expect(capsule.halfHeight()).toBeCloseTo(height)
  expect(move.state).not.toBe('slide')
})

it('rolls out of a running drop by its own momentum, with no key, and stands still out of a standing one', () => {
  const drop = (speed: number) => {
    const { rey, tick, move, translate } = scene(4.5)
    rey.body.setLinvel({ x: 0, y: 0, z: -speed }, true)
    let rolled = false
    for (let i = 0; i < 90; i++) { tick(); rolled ||= move.state === 'roll' }
    expect(translate).not.toHaveBeenCalled()
    return rolled
  }
  expect(drop(8)).toBe(true)
  expect(drop(0)).toBe(false)
})

it('braces a long drop into a moving roll and returns to the normal gait', () => {
  const { rey, input, tick, move, translate } = scene(5.5)
  rey.body.setLinvel({ x: 0, y: 0, z: -10 }, true)
  for (let i = 0; i < 60 && move.state !== 'roll'; i++) {
    input.z = rey.body.translation().y < 2 ? -1 : 0
    tick()
  }
  expect(move.state).toBe('roll')
  expect(rey.body.linvel().z).toBeLessThan(-5)
  for (let i = 0; i < 35; i++) tick()
  expect(move.state).not.toBe('roll')
  expect(translate).not.toHaveBeenCalled()
})

it('moves two supported hands along a ledge and jumps away on a new press', () => {
  const { rey, input, tick, box, move } = scene()
  box(0, 3.5, -2.4, 4, 2)
  input.brakes = true
  tick()
  input.brakes = false
  for (let i = 0; i < 40 && !rey.climbing; i++) tick()
  expect(rey.climbing).toBe(true)
  input.x = 1
  const start = move.leftPalm.x
  for (let i = 0; i < 15; i++) tick()
  expect(move.leftPalm.x).toBeGreaterThan(start)
  expect(move.rightPalm.x).toBeGreaterThan(move.leftPalm.x)
  expect(move.rightPalm.y).toBeCloseTo(3.5)
  input.brakes = true
  tick()
  expect(rey.climbing).toBe(false)
  expect(rey.body.linvel().z).toBeGreaterThan(0)
})
