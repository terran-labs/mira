import { expect, it, onTestFinished } from 'vitest'
import { Group, type Mesh, Quaternion, Vector3 } from 'three/webgpu'
import { ReyRig, type ReyPoseInput } from '../../src/vehicles/rey/ReyRig'
import { ReyDrape } from '../../src/vehicles/rey/drape'
import { ReyFootGait } from '../../src/vehicles/rey/footGait'
import { REY_REST_HEIGHT } from '../../src/vehicles/rey/params'
import { REY_BOARD_LENGTH, REY_BOARD_WIDTH, boardDeckHeight } from '../../src/vehicles/rey/boardContact'

const idle: ReyPoseInput = {
  dt: 1 / 60, speed: 0, forwardSpeed: 0, lateralSpeed: 0, verticalSpeed: 0, steer: 0,
  grounded: true, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false, crouch: 0,
}

function fixture() {
  const rig = new ReyRig()
  rig.object.position.y = REY_REST_HEIGHT
  onTestFinished(() => rig.dispose())
  return rig
}

it('keeps free cloth outside the deck through gusts, banking and changes of frame duration', () => {
  const rig = fixture()
  const mesh = rig.object.getObjectByName('rey-drape')!
  const geometry = (mesh as Mesh).geometry
  const xyz = geometry.attributes.position, index = geometry.index!
  const end = index.getX(index.count - 3), v = new Vector3()
  const inverse = new Quaternion()
  let time = 0, minGap = Infinity
  for (let frame = 0; frame < 100; frame++) {
    const dt = [1 / 120, 1 / 20, 1 / 60, 1 / 30][frame % 4]
    time += dt
    const speed = frame < 50 ? 35 : 0
    rig.object.position.z -= speed * dt
    rig.update({ ...idle, dt, speed, forwardSpeed: speed, boardBlend: 1, crouch: .85,
      bankRad: .5 * Math.sin(4 * time), wind: { x: 8 * Math.cos(time), y: -7, z: 2 } })
    expect(xyz.array.every(Number.isFinite)).toBe(true)
    inverse.copy(rig.boardAnchor.quaternion).invert()
    for (let i = 0; i < end; i++) {
      v.fromBufferAttribute(xyz, i).sub(rig.boardAnchor.position).applyQuaternion(inverse)
      if (Math.abs(v.x) > REY_BOARD_WIDTH / 2 || Math.abs(v.z) > REY_BOARD_LENGTH / 2) continue
      minGap = Math.min(minGap, v.y - boardDeckHeight(2 * v.z / REY_BOARD_LENGTH, 0))
    }
  }
  expect(Number.isFinite(minGap)).toBe(true)
  expect(minGap).toBeGreaterThan(0)
})

it('keeps a moving hem responsive to crosswind at 35 m/s even at 20 fps', () => {
  const group = new Group(), pelvis = new Group(), torso = new Group()
  group.add(pelvis)
  pelvis.add(torso)
  const cape = new ReyDrape({ object: group, pelvis, torso }, 0)
  onTestFinished(() => cape.dispose())
  const hem = (wind: number, dt: number) => {
    const pose = { ...idle, boardBlend: 1, dt, speed: 35, forwardSpeed: 35, wind: { x: wind, y: 0, z: 0 } }
    cape.update({ ...pose, reset: true })
    for (let i = 0; i < Math.round(1 / dt); i++) {
      group.position.z -= 35 * dt
      cape.update(pose)
    }
    return cape.hemCenter(new Vector3())
  }
  for (const dt of [1 / 120, 1 / 20]) {
    const left = hem(-14, dt), right = hem(14, dt)
    expect(left.x).toBeLessThan(0)
    expect(right.x).toBeGreaterThan(0)
    expect(Math.min(left.z, right.z)).toBeGreaterThan(.5)
  }
})

it.each([-1, 1])('fits both ends of the boots on a faceted slope with direction %i', sign => {
  const rig = fixture()
  const height = (x: number, z: number) => .16 * x - .36 * sign * z
  rig.update({ ...idle, reset: true, terrain(x, z, _y, out) {
    out.point.set(x, height(x, z), z)
    // The face normal alone misses part of the rise between contacts.
    out.normal.set(-.16, 1, .29 * sign).normalize()
    return true
  } })
  for (const { ankle } of [rig.leftLeg, rig.rightLeg]) {
    for (const offset of [.07, -.11]) {
      const end = ankle.localToWorld(new Vector3(0, -.109, -.039 + offset))
      expect(Math.abs(end.y - height(end.x, end.z))).toBeLessThan(.004)
    }
  }
})

it('supports the toe on the upper tread and drops the pelvis toward the lower boot', () => {
  const rig = fixture()
  rig.update({ ...idle, reset: true })
  const flat = rig.pelvis.position.y
  rig.update({ ...idle, reset: true, terrain(x, z, _y, out) {
    out.point.set(x, x > 0 ? -.12 : z < -.19 ? .12 : 0, z)
    out.normal.set(0, 1, 0)
    return true
  } })
  const toe = rig.leftLeg.ankle.localToWorld(new Vector3(0, -.109, -.149))
  expect(toe.y).toBeGreaterThanOrEqual(.119)
  expect(rig.pelvis.position.y).toBeLessThan(flat)
  expect(rig.rightLeg.ankle.localToWorld(new Vector3(0, -.109, -.039)).y).toBeCloseTo(-.12, 4)
})

it('turns in place by lifting one boot while the other stays planted in world space', () => {
  const gait = new ReyFootGait(), root = new Vector3(0, REY_REST_HEIGHT, 0), rotation = new Quaternion()
  const step = () => gait.update(1 / 60, 0, root, rotation, undefined, 0, 0)
  step()
  rotation.setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 3)
  let lift = 0
  for (let frame = 0; frame < 30; frame++) {
    const l = gait.left.sole.point.clone(), r = gait.right.sole.point.clone()
    step()
    expect(gait.left.planted && l.equals(gait.left.sole.point) || gait.right.planted && r.equals(gait.right.sole.point)).toBe(true)
    lift = Math.max(lift, gait.left.sole.point.y, gait.right.sole.point.y)
  }
  expect(lift).toBeGreaterThan(0)
  expect(gait.footfalls).toBe(2)
})
