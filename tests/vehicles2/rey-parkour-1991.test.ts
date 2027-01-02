import { PerspectiveCamera, Quaternion, Vector3 } from 'three/webgpu'
import { beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { Rey } from '../../src/vehicles/rey/Rey'
import { parkourFor } from '../../src/vehicles/rey/parkour'
import { entryTime } from '../../src/vehicles/rey/highDive'
import { reyJumpSpeed } from '../../src/vehicles/rey/params'
import { harness } from './harness'

beforeAll(initPhysics)

function track(y = 1) {
  const h = harness()
  Object.assign(h.game, { camera: new PerspectiveCamera() })
  const rey = new Rey(h.game, h.terrain, new Vector3(0, y, 0))
  const input = h.game.input.state
  const tick = (n = 1) => {
    for (let i = 0; i < n; i++) {
      h.step(rey)
      rey.update(FIXED_DT, 1)
      const p = rey.body.translation(), v = rey.body.linvel()
      expect(Number.isFinite(p.x + p.y + p.z + v.x + v.y + v.z)).toBe(true)
      for (const joint of [rey.rig.pelvis, rey.rig.head, rey.rig.leftArm.wrist, rey.rig.rightLeg.ankle]) {
        expect(Number.isFinite(joint.quaternion.lengthSq() + joint.position.lengthSq())).toBe(true)
      }
    }
  }
  onTestFinished(() => { rey.dispose(); h.world.free() })
  tick(y === 1 ? 32 : 1)
  const teleport = vi.spyOn(rey.body, 'setTranslation')
  onTestFinished(() => expect(teleport).not.toHaveBeenCalled())
  const block = (y: number, z: number, halfHeight: number, halfDepth: number) =>
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(4, halfHeight, halfDepth)
      .setTranslation(0, y, z).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  return { ...h, rey, tick, input, block, move: parkourFor.get(rey)! }
}

it('runs through a reversal on an arc without stopping or snapping the hips', () => {
  const { input, tick, rey } = track()
  input.y = 1
  tick(40)
  input.y = -1
  let curved = false
  for (let frame = 0; frame < 52; frame++) {
    const facing = rey.object.quaternion.clone()
    tick()
    const v = rey.body.linvel()
    expect(Math.hypot(v.x, v.z)).toBeGreaterThan(.1)
    expect(facing.angleTo(rey.object.quaternion)).toBeLessThan(Math.PI / 4)
    curved ||= Math.abs(v.x) > Math.abs(v.z)
  }
  expect(curved).toBe(true)
  expect(rey.body.linvel().z).toBeGreaterThan(0)
})

it.each([-1, 1])('holds the upper body forward while strafing %s', side => {
  const { game, input, tick, rey } = track()
  Object.assign(game.input, { held: (key: string) => key === (side > 0 ? 'KeyE' : 'KeyQ') })
  input.w = side
  const falls = rey.footfalls
  tick(40)
  expect(side * rey.body.translation().x).toBeGreaterThan(0)
  expect(rey.footfalls).toBeGreaterThan(falls)
  expect(new Vector3(0, 0, -1).applyQuaternion(rey.object.quaternion).z).toBeLessThan(-.9)
  expect(rey.jumps).toBe(0)
})

it('walks through a low passage, stays low on release and refuses to spring into the roof', () => {
  const { rey, input, tick, move, block } = track()
  const height = rey.body.collider(0).halfHeight()
  const eye = rey.rig.rideEye.y
  input.z = -1
  tick(16)
  expect(rey.rig.rideEye.y).toBeLessThan(eye)
  block(1.48, -1.25, .13, 1.8)
  input.y = 1
  tick(18)
  input.z = 0
  input.brakes = true
  tick()
  expect(move.crouching).toBe(true)
  expect(rey.jumps).toBe(0)
  expect(rey.body.collider(0).halfHeight()).toBeLessThan(height)
  input.brakes = false
  for (let i = 0; i < 210 && move.crouching; i++) tick()
  expect(rey.body.translation().z).toBeLessThan(-3)
  expect(rey.body.collider(0).halfHeight()).toBeCloseTo(height)
})

it('unloads a held crouch into a single higher launch', () => {
  const { rey, input, tick } = track()
  input.z = -1
  tick(20)
  input.brakes = true
  tick()
  expect(rey.body.linvel().y).toBeGreaterThan(reyJumpSpeed.value)
  tick(25)
  expect(rey.jumps).toBe(1)
})

it('refuses to open the crouched capsule through a thin shelf during a cartwheel', () => {
  const { rey, input, tick, block, move } = track()
  input.z = -1
  tick(20)
  const half = rey.body.collider(0).halfHeight()
  block(rey.body.translation().y + .35, 0, .05, 3)
  tick()
  input.w = 1
  tick(4)
  expect(move.crouching).toBe(true)
  expect(rey.body.collider(0).halfHeight()).toBeCloseTo(half)
})

it('cartwheels to screen right even facing away and accepts a jump on the first recovery step', () => {
  const { game, rey, tick, move, input } = track()
  game.camera.rotation.y = Math.PI
  input.z = -1
  input.w = 1
  tick()
  input.z = input.w = 0
  for (let i = 0; i < 50 && move.state === 'cartwheel'; i++) tick()
  expect(rey.body.translation().x).toBeLessThan(0)
  input.brakes = true
  tick()
  expect(move.aerial).toBe('handspring')
  expect(rey.body.linvel().y).toBeGreaterThan(reyJumpSpeed.value)
})

it('rolls from a crouch towards camera forward', () => {
  const { game, rey, tick, move, input } = track()
  game.camera.rotation.y = Math.PI
  input.z = -1
  tick(16)
  input.sprint = true
  input.y = 1
  tick(3)
  expect(move.state).toBe('roll')
  expect(rey.body.linvel().z).toBeGreaterThan(0)
})

it('follows the shoulder through a moving roll and comes up running', () => {
  const { input, move, rey, tick } = track()
  input.y = 1
  tick(32)
  input.z = -1
  tick(3)
  input.z = 0
  tick()
  expect(move.state).toBe('roll')
  const start = rey.body.translation().z
  let inverted = false
  for (let i = 0; i < 50; i++) {
    const q = rey.rig.pelvis.quaternion.clone()
    tick()
    expect(q.angleTo(rey.rig.pelvis.quaternion)).toBeLessThan(Math.PI / 2)
    inverted ||= new Vector3(0, 1, 0).applyQuaternion(rey.rig.pelvis.quaternion).y < 0
  }
  expect(inverted).toBe(true)
  expect(rey.body.translation().z).toBeLessThan(start)
  expect(move.state).toBe('ground')
})

it('lets go of a stationary ledge hang only when tuck is released', () => {
  const { input, move, rey, block, tick } = track()
  block(1.75, -2.4, 1.75, 2)
  input.brakes = true
  tick()
  input.brakes = false
  for (let i = 0; i < 40 && !rey.climbing; i++) tick()
  expect(rey.climbing).toBe(true)
  input.z = -1
  tick(60)
  expect(move.state).toBe('ledge')
  input.z = 0
  tick(70)
  expect(rey.climbing).toBe(false)
  expect(rey.body.translation().y).toBeGreaterThan(3.5)
})

it.each([-1, 1])('plants an inverted cartwheel %s and converts one buffered jump to real height', side => {
  const { input, tick, move, rey } = track()
  input.z = -1
  input.w = side
  tick()
  expect(move.state).toBe('cartwheel')
  input.w = input.z = 0
  let inverted = false
  let palm = Infinity
  for (let i = 0; i < 44 && move.state === 'cartwheel'; i++) {
    input.brakes = i === 13
    tick()
    const { pelvis, leftArm, rightArm } = rey.rig
    if (new Vector3(0, 1, 0).applyQuaternion(pelvis.quaternion).y < 0) {
      inverted = true
      for (const arm of [leftArm, rightArm]) palm = Math.min(palm, arm.wrist.getWorldPosition(new Vector3()).y)
    }
  }
  expect(inverted).toBe(true)
  expect(palm).toBeLessThan(.3)
  expect(move.aerial).toBe('handspring')
  expect(side * rey.body.translation().x).toBeGreaterThan(0)
  expect(rey.body.linvel().y).toBeGreaterThan(reyJumpSpeed.value)
  input.brakes = false
  tick(20)
  expect(rey.jumps).toBe(1)
})

it.each([
  [0, 1, 0, 0, 'front'], [0, -1, 0, 0, 'back'], [-1, 0, 0, 0, 'aerial'],
  [0, 0, 1, 0, 'corkscrew'], [0, 0, 0, -1, 'tuck'], [0, 1, 0, -1, 'pike'],
  [0, 0, 0, 0, 'layout'],
] as const)('turns a second jump into one directed aerial (%s,%s,%s,%s) %s', (x, y, w, z, aerial) => {
  const { rey, tick, input, move } = track()
  input.brakes = true
  tick(6)
  input.brakes = false
  tick(10)
  Object.assign(input, { x, y, w, z, brakes: true })
  tick()
  expect(move.aerial).toBe(aerial)
  input.brakes = false
  tick(12)
  const { leftLeg, pelvis } = rey.rig
  if (aerial === 'pike' || aerial === 'layout') expect(Math.abs(leftLeg.knee.rotation.x)).toBeLessThan(.5)
  if (aerial === 'tuck') expect(leftLeg.knee.rotation.x).toBeLessThan(-1)
  const up = new Vector3(0, 1, 0).applyQuaternion(pelvis.quaternion)
  if (aerial === 'corkscrew') expect(Math.abs(pelvis.rotation.y)).toBeGreaterThan(1)
  else expect(up.y).toBeLessThan(0)
  input.brakes = true
  tick()
  expect(rey.jumps).toBe(2)
})

it('cartwheels off real rock, tucks above deep water and seats the rebreather before entry', () => {
  const { rey, tick, input, move, terrain, world } = track(19)
  world.createCollider(RAPIER.ColliderDesc.cuboid(8, 1, 6).setTranslation(-6.6, 17, 0)
    .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  terrain.liquidHeightAt = () => 7
  terrain.liquidKindAt = () => 'water'
  tick(20)
  input.w = 1
  input.z = -1
  tick()
  expect(move.state).toBe('cartwheel')
  input.z = input.w = 0
  let swan = false, folded = false, equipped = false, retracted = false
  for (let i = 0; i < 155 && !rey.swimming; i++) {
    tick()
    const gap = rey.body.translation().y - 7
    if (gap > 0 && rey.highDive.active) {
      const spine = new Vector3(0, 1, 0).applyQuaternion(rey.rig.pelvis.getWorldQuaternion(new Quaternion()))
      // Travel is along positive X. Turn into the flight path before folding.
      swan ||= Math.abs(rey.rig.rightArm.shoulder.rotation.z) > 1 && spine.x > .7
      folded ||= swan && rey.rig.rightLeg.knee.rotation.x < -1.5
      equipped ||= rey.rig.rebreather.seated
      retracted ||= rey.highDive.cape > .95
    }
    expect(rey.gliderDeployed).toBe(false)
  }
  expect({ swan, folded, equipped, retracted }).toEqual({ swan: true, folded: true, equipped: true, retracted: true })
  expect(rey.swimming).toBe(true)
  // The swimmer should inherit the entry line and gradually turn out
  // of it, even when the previous motion was a sideways cartwheel.
  const pose = new Quaternion()
  const prior = rey.rig.pelvis.getWorldQuaternion(new Quaternion())
  expect(new Vector3(0, 1, 0).applyQuaternion(prior).y).toBeLessThan(-.9)
  for (let i = 0; i < 30; i++) {
    tick()
    rey.rig.pelvis.getWorldQuaternion(pose)
    expect(pose.angleTo(prior)).toBeLessThan(Math.PI / 8)
    prior.copy(pose)
  }
  expect(rey.highDive.active).toBe(false)
  expect(rey.highDive.weight).toBeLessThan(.05)
})

it.each(['lava', 'shallow', 'bridge'])('leaves the automatic dive off over %s', kind => {
  const { terrain, tick, rey, block, world } = track(12)
  if (kind === 'bridge') {
    block(7, 0, .5, 8)
    // Register the deck in Rapier's query pipeline before the first fall sample.
    world.step()
  }
  terrain.liquidKindAt = () => kind === 'lava' ? 'lava' : 'water'
  terrain.liquidHeightAt = () => kind === 'shallow' ? 1 : 6
  for (let i = 0; i < 45; i++) {
    tick()
    expect(rey.highDive.active).toBe(false)
    expect(rey.highDive.breath).toBe(0)
  }
})

it('rejects invalid or rising water approaches and predicts faster entries sooner', () => {
  for (const v of [NaN, Infinity, 0, 1]) expect(entryTime(10, v, 9.81)).toBe(Infinity)
  expect(entryTime(10, -20, 9.81)).toBeLessThan(entryTime(10, -8, 9.81))
})

it('keeps a late shoreline crossing feet first when the valve cannot reach the mouth in time', () => {
  const { rey, tick, terrain } = track(9.5)
  terrain.liquidKindAt = () => 'water'
  terrain.liquidHeightAt = x => x < .3 ? .5 : 7
  rey.body.setLinvel({ x: 5, y: -8, z: 0 }, true)
  tick(14)
  expect(rey.body.translation().x).toBeGreaterThan(.3)
  expect(rey.highDive.weight).toBe(0)
  expect(rey.highDive.breath).toBe(0)
})
