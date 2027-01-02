import { Quaternion, Raycaster, Vector3 } from 'three/webgpu'
import { beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import { Rey } from '../../src/vehicles/rey/Rey'
import { harness } from './harness'

beforeAll(initPhysics)

function scene(wall = true, yaw = 0) {
  const { world, game, terrain } = harness()
  const rey = new Rey(game, terrain, new Vector3(0, 1, 0))
  const normal = new Vector3(Math.sin(yaw), 0, Math.cos(yaw))
  const face = normal.clone().multiplyScalar(-.42)
  const centre = face.clone().addScaledVector(normal, -.2)
  if (wall) world.createCollider(RAPIER.ColliderDesc.cuboid(8, 3, .2)
    .setTranslation(centre.x, 1, centre.z).setRotation(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw))
    .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  let buggy: MiraBuggy | undefined
  const drive = (frames: number) => {
    for (let i = 0; i < frames; i++) {
      buggy?.fixedUpdate(FIXED_DT)
      rey.fixedUpdate(FIXED_DT)
      world.step()
      buggy?.postPhysics(FIXED_DT)
      rey.postPhysics(FIXED_DT)
      // Players draw before the bots. The hands must meet this frame's paint.
      rey.update(FIXED_DT, 1)
      buggy?.update(FIXED_DT, 1)
    }
  }
  onTestFinished(() => { buggy?.dispose(); rey.dispose(); world.free() })
  drive(36)
  const car = async () => {
    buggy = new MiraBuggy(game, terrain, new Vector3(0, .73, -1.98), -Math.PI / 2, 'buggy', () => new MiraBuggySkin())
    buggy.isLocal = false
    expect(await buggy.waitForCoveredBody()).toBe(true)
    drive(60)
    return buggy
  }
  return { rey, input: game.input.state, drive, car, terrain, normal, face, world }
}

const palms = (rey: Rey) => [rey.rig.leftArm, rey.rig.rightArm].map(arm => {
  for (const joint of [arm.shoulder, arm.elbow, arm.wrist]) expect(joint.quaternion.toArray().every(Number.isFinite)).toBe(true)
  return arm.wrist.localToWorld(new Vector3(0, -.027, -.029))
})

it('squares the shoulders and plants both open hands on an oblique wall, then lets go', () => {
  const { rey, input, drive, normal, face } = scene(true, .24)
  expect(rey.pushBlend).toBe(0)
  input.y = .35
  drive(3)
  expect(rey.pushBlend).toBeGreaterThan(0)
  expect(rey.pushBlend).toBeLessThan(1)
  drive(22)
  expect(rey.pushBlend).toBe(1)
  const torso = rey.rig.torso.getWorldQuaternion(new Quaternion())
  const spine = new Vector3(0, 1, 0).applyQuaternion(torso)
  expect(spine.dot(normal)).toBeLessThan(-.4)
  expect(Math.abs(new Vector3(1, 0, 0).applyQuaternion(torso).dot(normal))).toBeLessThan(.02)
  const [left, right] = palms(rey)
  expect(left.distanceTo(right)).toBeGreaterThan(.3)
  for (const point of [left, right]) expect(Math.abs(point.sub(face).dot(normal))).toBeLessThan(.005)
  for (const arm of [rey.rig.leftArm, rey.rig.rightArm]) {
    const hand = arm.wrist.getWorldQuaternion(new Quaternion())
    expect(new Vector3(0, 0, 1).applyQuaternion(hand).dot(normal)).toBeGreaterThan(.99)
    expect(new Vector3(0, -1, 0).applyQuaternion(hand).y).toBeGreaterThan(.9)
  }
  input.y = 0
  drive(1)
  expect(rey.pushBlend).toBeLessThan(1)
  expect(rey.pushBlend).toBeGreaterThan(0)
  drive(10)
  expect(rey.pushBlend).toBe(0)
})

it('plants both boots at a standstill and releases when steering along the wall', () => {
  const { rey, input, drive } = scene()
  input.y = .4
  drive(70)
  expect(rey.pushBlend).toBe(1)
  const boots = [rey.rig.leftLeg, rey.rig.rightLeg].map(leg => leg.ankle)
  const before = boots.map(boot => boot.getWorldPosition(new Vector3()))
  drive(20)
  boots.forEach((boot, i) => expect(boot.getWorldPosition(new Vector3()).distanceTo(before[i])).toBeLessThan(.01))
  input.y = .05
  input.w = .9
  drive(15)
  expect(rey.pushBlend).toBe(0)
})

it('does not brace on a sensor or a post too narrow for two hands', () => {
  const { rey, input, drive, world } = scene(false)
  world.createCollider(RAPIER.ColliderDesc.cuboid(1, 2, .05).setTranslation(0, 1, -.3).setSensor(true))
  world.createCollider(RAPIER.ColliderDesc.cuboid(.09, 2, .05).setTranslation(0, 1, -.47))
  input.y = .4
  drive(24)
  expect(rey.pushBlend).toBe(0)
})

it.each(['airborne', 'swimming', 'board', 'crouching', 'grappling', 'brushing past'])('leaves the hands free while %s', mode => {
  const { rey, input, drive, terrain } = scene()
  input.y = .4
  if (mode === 'airborne') rey.teleport(new Vector3(0, 3, 0), 0)
  if (mode === 'swimming') terrain.liquidHeightAt = () => 1.2
  if (mode === 'board') input.special = true
  if (mode === 'crouching') input.z = -1
  if (mode === 'grappling') rey.rig.setGrappleEquipped(true)
  if (mode === 'brushing past') { input.y = .28; input.w = .42 }
  for (let i = 0; i < 14; i++) {
    drive(1)
    expect(rey.pushBlend).toBe(0)
  }
})

it('pushes a rolling Buggy through contact alone with both pads against the drawn shell', async () => {
  const { rey, input, drive, car } = scene(false)
  const buggy = await car()
  const start = buggy.body.translation()
  const place = vi.spyOn(buggy.body, 'setTranslation')
  const ray = new Raycaster()
  let planted = 0, worstGap = 0, peak = start.y
  input.y = .5
  for (let i = 0; i < 42; i++) {
    drive(1)
    const p = buggy.body.translation(), v = buggy.body.linvel()
    peak = Math.max(peak, p.y)
    expect(Number.isFinite(v.x + v.y + v.z + p.x + p.y + p.z)).toBe(true)
    expect(buggy.wheelsGrounded).toBeGreaterThan(0)
    if (rey.pushBlend < .99) continue
    planted++
    buggy.object.updateWorldMatrix(true, true)
    for (const point of palms(rey)) {
      ray.set(point.clone().add(new Vector3(0, 0, .12)), new Vector3(0, 0, -1))
      const hit = ray.intersectObject(buggy.object).find(h => {
        for (let part: typeof h.object | null = h.object; part; part = part.parent) if (!part.visible) return false
        return true
      })
      expect(hit).toBeDefined()
      worstGap = Math.max(worstGap, point.distanceTo(hit!.point))
    }
  }
  expect(planted, 'Rey should keep both hands on the rolling shell').toBeGreaterThan(1)
  expect(worstGap).toBeLessThan(.015)
  expect(buggy.body.translation().z).toBeLessThan(start.z)
  expect(peak - start.y).toBeLessThan(buggy.restHeight())
  expect(place).not.toHaveBeenCalled()
})
