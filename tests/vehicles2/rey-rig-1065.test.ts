import { expect, it, onTestFinished } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { ReyRig, type ReyPoseInput } from '../../src/vehicles/rey/ReyRig'
import { REY_REST_HEIGHT, reyPivotAngle, reyRunAt, reyStopFollow } from '../../src/vehicles/rey/params'
import { ReyFootGait, type ReyTerrainProbe } from '../../src/vehicles/rey/footGait'

const slope: ReyTerrainProbe = (x, z, _, hit) => {
  hit.point.set(x, .19 * x - .12 * z, z)
  hit.normal.set(-.19, 1, .12).normalize()
  return true
}
const pose: ReyPoseInput = {
  dt: 1 / 60, speed: 0, forwardSpeed: 0, lateralSpeed: 0, verticalSpeed: 0,
  grounded: true, steer: 0, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false, crouch: 0,
  terrain: slope,
}
function fixture() {
  const rig = new ReyRig()
  rig.object.position.y = REY_REST_HEIGHT
  onTestFinished(() => rig.dispose())
  return rig
}

it.each([0, 1, 2] as const)('keeps the skin attached with valid weights at detail %i', level => {
  const rig = fixture()
  rig.setDetail(level)
  rig.update({ ...pose, attention: new T.Vector3(4, 2, 1), reset: true })
  rig.object.updateMatrixWorld(true)
  // Include the cloth and tail, which have their own draw at the two closer distances.
  expect(rig.triangles).toBeLessThanOrEqual([8000, 1750, 500][level])
  const mixed = new Set<T.Bone>()
  const v = new T.Vector3()
  rig.object.traverseVisible(mesh => {
    if (!(mesh instanceof T.SkinnedMesh)) return
    const { skinIndex, skinWeight, position } = mesh.geometry.attributes
    for (let i = 0; i < position.count; i++) {
      let sum = 0
      for (let j = 0; j < 4; j++) {
        const bone = mesh.skeleton.bones[skinIndex.getComponent(i, j)]
        const weight = skinWeight.getComponent(i, j)
        if (!bone || !(weight >= 0 && weight <= 1)) throw Error('Invalid bone influence')
        if (weight > 0 && weight < 1) mixed.add(bone)
        sum += weight
      }
      mesh.getVertexPosition(i, v)
      if (!(Math.abs(sum - 1) < 1e-6 && Number.isFinite(v.lengthSq()))) throw Error('Detached skin vertex')
    }
  })
  const joints = [rig.back, rig.chest, rig.neck, rig.nape, rig.leftLeg.hip, rig.rightLeg.hip,
    rig.leftArm.shoulder, rig.rightArm.shoulder, rig.leftLeg.knee, rig.rightLeg.knee]
  for (const joint of joints) expect(mixed.has(joint), joint.name).toBe(true)
})

it('keeps every moving finger joined to the palm without open edges', () => {
  const rig = fixture()
  const body = rig.object.getObjectByName('rey-sculpt-body') as T.SkinnedMesh
  const { index, drawRange, attributes: { skinIndex, skinWeight } } = body.geometry
  const bones = body.skeleton.bones
  for (const arm of [rig.leftArm, rig.rightArm]) {
    const moving = new Set<number>()
    const digits = new Set<T.Bone>()
    for (let i = 0; i < skinIndex.count; i++) {
      for (let j = 0; j < 4; j++) {
        const bone = bones[skinIndex.getComponent(i, j)]
        if (skinWeight.getComponent(i, j) && arm.fingers.includes(bone)) {
          digits.add(bone)
          moving.add(i)
        }
      }
    }
    expect(digits).toEqual(new Set(arm.fingers))
    const edges = new Set<string>()
    const attached = new Set<number>()
    const neighbors = new Map<number, number[]>()
    for (let i = 0; i < drawRange.count; i += 3) {
      for (let j = 0; j < 3; j++) {
        const a = index!.getX(i + j), b = index!.getX(i + (j + 1) % 3)
        if (!moving.has(a) && !moving.has(b)) continue
        if (!edges.delete(b + '/' + a)) edges.add(a + '/' + b)
        if (!moving.has(b) && bones[skinIndex.getX(b)] === arm.wrist) attached.add(a)
        if (moving.has(a) && moving.has(b)) {
          if (!neighbors.has(a)) neighbors.set(a, [])
          neighbors.get(a)!.push(b)
        }
      }
    }
    expect(edges.size).toBe(0)
    for (const a of attached) for (const b of neighbors.get(a) ?? []) attached.add(b)
    expect(attached.size).toBe(moving.size)
  }
})

it('changes gait on a real touchdown while a planted boot stays fixed on a turning slope', () => {
  const gait = new ReyFootGait()
  const root = new T.Vector3(0, REY_REST_HEIGHT, 0), rotation = new T.Quaternion()
  const feet = [gait.left, gait.right]
  let changes = 0, supports = 0
  for (let frame = 0; frame < 240; frame++) {
    const speed = frame < 60 || frame >= 160 ? reyRunAt.value * .5 : reyRunAt.value * 1.25
    rotation.setFromAxisAngle(new T.Vector3(0, 1, 0), frame * .009)
    root.add(new T.Vector3(0, 0, -speed * pose.dt).applyQuaternion(rotation))
    root.y = REY_REST_HEIGHT + .19 * root.x - .12 * root.z
    const before = feet.map(f => f.planted && f.sole.point.clone())
    const count = gait.footfalls, run = gait.running
    gait.update(pose.dt, speed, root, rotation, slope, speed, 0)
    if (gait.running !== run) {
      expect(gait.footfalls).toBeGreaterThan(count)
      changes++
    }
    feet.forEach((foot, i) => {
      const contact = before[i]
      if (!foot.planted || !contact) return
      expect(foot.sole.point.distanceTo(contact)).toBeLessThan(1e-6)
      supports++
    })
  }
  expect(changes).toBe(2)
  expect(supports).toBeGreaterThan(0)
})

it.each(['walk', 'run', 'flight'] as const)('finishes a %s on the slope with one footprint per touchdown', mode => {
  const rig = fixture()
  const speed = reyRunAt.value * (mode === 'walk' ? .4 : 1.6)
  const boots = [rig.leftLeg.ankle, rig.rightLeg.ankle]
  const sole = (boot: T.Bone) => boot.localToWorld(new T.Vector3(0, -.109, -.039))
  const contact = (p: T.Vector3) => Math.abs(p.y - (.19 * p.x - .12 * p.z)) < 1e-5
  const heading = (bone: T.Bone) => new T.Vector3(0, 0, -1)
    .applyQuaternion(bone.getWorldQuaternion(new T.Quaternion())).setY(0).normalize()
  // Cut speed at single support or in flight. Use the visible pose, not a
  // particular point in the gait cycle, to choose the interruption.
  for (let i = 0; i < 120; i++) {
    const root = rig.object.position
    root.z -= speed * pose.dt
    root.y = REY_REST_HEIGHT - .12 * root.z
    rig.update({ ...pose, reset: !i, speed, forwardSpeed: speed })
    const pts = boots.map(sole)
    if (rig.footfalls && pts.filter(contact).length === (mode === 'flight' ? 0 : 1)
      && pts.some(p => p.y - (.19 * p.x - .12 * p.z) > .04)) break
  }
  const before = boots.map(sole)
  expect(before.filter(contact)).toHaveLength(mode === 'flight' ? 0 : 1)
  const firstCount = rig.footfalls
  const landings: number[] = []
  for (let frame = 0; frame < 120; frame++) {
    rig.update(pose)
    boots.forEach((boot, i) => {
      const p = sole(boot)
      if (contact(before[i]) && contact(p)) expect(p.distanceTo(before[i])).toBeLessThan(1e-5)
      if (!contact(before[i]) && contact(p)) landings.push(i)
      expect(heading(boot).dot(heading(rig.pelvis))).toBeGreaterThan(0)
      before[i].copy(p)
    })
    expect(rig.footfalls - firstCount).toBe(landings.length)
  }
  expect(before.every(contact)).toBe(true)
  expect(landings.length).toBeGreaterThan(0)
  expect(new Set(landings).size).toBe(landings.length)
  if (mode === 'flight') expect(landings).toHaveLength(2)
})

it('keeps both leg solves identical while the shoulders carry through a run stop', () => {
  const rig = fixture(), original = reyStopFollow.value
  onTestFinished(() => { params.set(reyStopFollow.def.id, original) })
  function replay(amount: number) {
    params.set(reyStopFollow.def.id, amount)
    const frames: T.Vector3[][] = []
    for (let i = -60; i < 60; i++) {
      const speed = i < 0 ? reyRunAt.value * 1.6 : 0
      const z = -Math.min(i, 0) * speed * pose.dt
      rig.object.position.set(0, REY_REST_HEIGHT - .12 * z, z)
      rig.update({ ...pose, speed, forwardSpeed: speed, reset: i === -60 })
      if (i >= 0) frames.push([rig.leftLeg, rig.rightLeg].flatMap(leg =>
        [leg.hip, leg.knee, leg.ankle, leg.toes].map(bone => bone.getWorldPosition(new T.Vector3()))))
    }
    return frames
  }
  const rest = replay(0)
  replay(reyStopFollow.def.max!).forEach((points, frame) => {
    points.forEach((p, i) => expect(p.distanceTo(rest[frame][i])).toBeLessThan(1e-6))
  })
})

it('holds a world target as both neck joints follow, without dragging either sole', () => {
  const rig = fixture()
  rig.update({ ...pose, reset: true })
  const legs = [rig.leftLeg, rig.rightLeg]
  const sole = (leg: typeof rig.leftLeg) => leg.ankle.localToWorld(new T.Vector3(0, -.109, -.039))
  const feet = legs.map(sole)
  const attention = new T.Vector3(5, 2, -3)
  for (let frame = 0; frame < 90; frame++) {
    rig.update({ ...pose, attention })
    legs.forEach((leg, i) => expect(sole(leg).distanceTo(feet[i])).toBeLessThan(.0001))
  }
  for (const bone of [rig.chest, rig.neck, rig.nape, rig.head]) expect(Math.abs(bone.rotation.y)).toBeGreaterThan(.01)
  const look = new T.Vector3(0, 0, -1).applyQuaternion(rig.head.getWorldQuaternion(new T.Quaternion()))
  const direction = attention.sub(rig.head.localToWorld(new T.Vector3(0, .255, -.14))).normalize()
  expect(look.dot(direction)).toBeGreaterThan(.98)
})

it('takes a nudge through the hips without lifting or rotating a boot', () => {
  const rig = fixture()
  rig.update({ ...pose, reset: true })
  const ankles = [rig.leftLeg.ankle, rig.rightLeg.ankle]
  const rest = ankles.map(ankle => ankle.getWorldQuaternion(new T.Quaternion()))
  const hips = rig.pelvis.position.x
  rig.object.rotation.y = T.MathUtils.degToRad(reyPivotAngle.value / 4)
  rig.update(pose)
  expect(rig.pelvis.position.x).not.toBe(hips)
  expect(rig.footfalls).toBe(0)
  ankles.forEach((ankle, i) => expect(ankle.getWorldQuaternion(new T.Quaternion()).angleTo(rest[i])).toBeLessThan(1e-5))
})

it.each([-1, 1])('inherits the lifted boot when walking out of a pivot in direction %i', sign => {
  const gait = new ReyFootGait()
  const root = new T.Vector3(0, REY_REST_HEIGHT, 0), rotation = new T.Quaternion()
  gait.update(pose.dt, 0, root, rotation, slope, 0, 0)
  const angle = sign * T.MathUtils.degToRad(reyPivotAngle.value + 1)
  const swing = sign > 0 ? gait.left : gait.right
  const support = sign > 0 ? gait.right : gait.left
  const planted = support.sole.point.clone()
  for (let i = 1; i <= 10; i++) {
    rotation.setFromAxisAngle(new T.Vector3(0, 1, 0), angle * i / 10)
    gait.update(pose.dt, 0, root, rotation, slope, 0, 0)
  }
  const lifted = swing.sole.point.clone()
  expect(lifted.y).toBeGreaterThan(.19 * lifted.x - .12 * lifted.z)
  const step = new T.Vector3(0, 0, -pose.dt).applyQuaternion(rotation)
  for (let frame = 0; frame < 90 && !gait.footfalls; frame++) {
    root.add(step)
    root.y = REY_REST_HEIGHT + .19 * root.x - .12 * root.z
    gait.update(pose.dt, 1, root, rotation, slope, 1, 0)
    if (!frame) {
      expect(swing.sole.point.distanceTo(lifted)).toBeLessThan(1e-6)
      expect(swing.swung).toBe(true)
    }
    expect(support.planted).toBe(true)
    expect(support.sole.point.distanceTo(planted)).toBeLessThan(1e-6)
  }
  expect(swing.planted).toBe(true)
  expect(gait.footfalls).toBe(1)
  expect(gait.footfall.side).toBe(swing.side)
})

it('returns a pivot boot to the takeoff patch when its landing disappears', () => {
  const gait = new ReyFootGait()
  const root = new T.Vector3(0, REY_REST_HEIGHT, 0), rotation = new T.Quaternion()
  gait.update(pose.dt, 0, root, rotation, slope, 0, 0)
  const start = gait.left.sole.point.clone(), fixed = gait.right.sole.point.clone()
  const rim: ReyTerrainProbe = (x, z, y, hit) => z <= start.z && slope(x, z, y, hit)
  const angle = T.MathUtils.degToRad(reyPivotAngle.value + 1)
  for (let i = 1; i <= 10; i++) {
    rotation.setFromAxisAngle(new T.Vector3(0, 1, 0), angle * i / 10)
    gait.update(pose.dt, 0, root, rotation, slope, 0, 0)
  }
  expect(gait.left.planted).toBe(false)
  for (let i = 0; i < 90; i++) {
    gait.update(pose.dt, 0, root, rotation, rim, 0, 0)
    expect(gait.right.sole.point.distanceTo(fixed)).toBeLessThan(1e-6)
    if (gait.left.planted) break
  }
  expect(gait.left.planted).toBe(true)
  expect(gait.left.sole.point.distanceTo(start)).toBeLessThan(1e-6)
  expect(gait.footfalls).toBe(1)
})

it.each([[-1, 30, 6], [1, 60, 1]] as const)(
  'keeps support and records each landing once in a half turn (%i, %i Hz, %i s)', (sign, hz, seconds) => {
    const rig = fixture()
    const legs = [rig.leftLeg, rig.rightLeg]
    const down = (leg: typeof rig.leftLeg) => leg.ankle.localToWorld(new T.Vector3(0, -.109, -.039))
    const heading = (bone: T.Bone) => new T.Vector3(0, 0, -1)
      .applyQuaternion(bone.getWorldQuaternion(new T.Quaternion())).setY(0).normalize()
    rig.update({ ...pose, reset: true })
    const previous = legs.map(down)
    const planted = [true, true]
    let contacts = 0
    for (let i = 1; i <= (seconds + 1) * hz; i++) {
      // A replicated rider can have heading samples without any steering input.
      rig.object.rotation.y = sign * Math.PI * Math.min(1, i / (seconds * hz))
      rig.update({ ...pose, dt: 1 / hz })
      const hips = heading(rig.pelvis)
      for (const [j, leg] of legs.entries()) {
        const p = down(leg)
        const grounded = Math.abs(p.y - (.19 * p.x - .12 * p.z)) < 1e-5
        if (grounded && planted[j]) expect(p.distanceTo(previous[j])).toBeLessThan(1e-5)
        if (grounded && !planted[j]) contacts++
        expect(heading(leg.ankle).dot(hips)).toBeGreaterThan(0)
        planted[j] = grounded
        previous[j].copy(p)
      }
      expect(planted.some(Boolean)).toBe(true)
      expect(rig.footfalls).toBe(contacts)
    }
    expect(planted.every(Boolean)).toBe(true)
    expect(contacts).toBeGreaterThan(0)
  },
)
