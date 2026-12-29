import * as T from 'three/webgpu'
import { expect, it, onTestFinished } from 'vitest'
import { ReyRig, type ReyPoseInput } from '../../src/vehicles/rey/ReyRig'
import { ReyFootGait } from '../../src/vehicles/rey/footGait'
import { REY_REST_HEIGHT, reyJumpSpeed, reyRunSpeed } from '../../src/vehicles/rey/params'

const idle: ReyPoseInput = {
  dt: 1 / 60, speed: 0, forwardSpeed: 0, lateralSpeed: 0, verticalSpeed: 0, grounded: true,
  steer: 0, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false, crouch: 0,
}

function fixture() {
  const rig = new ReyRig()
  onTestFinished(() => rig.dispose())
  rig.object.position.y = REY_REST_HEIGHT
  const mesh = rig.object.getObjectByName('rey-drape') as T.Mesh
  const index = mesh.geometry.index!
  const tail = index.getX(index.count - 3)
  const position = mesh.geometry.getAttribute('position')
  return { rig, mesh, position, tail }
}

it('breathes and changes support without moving either resting boot', () => {
  const { rig } = fixture()
  const sole = (ankle: T.Group) => ankle.localToWorld(new T.Vector3(0, -.109, -.039))
  const legs = [rig.leftLeg, rig.rightLeg]
  rig.update(idle)
  const plants = legs.map(leg => sole(leg.ankle))
  expect(plants[0].z).not.toBeCloseTo(plants[1].z)
  const lean = new Set<number>(), breath = new Set<number>()
  for (let i = 0; i < 100; i++) {
    rig.update({ ...idle, dt: .1 })
    lean.add(Math.sign(rig.pelvis.position.x))
    breath.add(Math.round(1000 * rig.torso.rotation.x))
    legs.forEach((leg, side) => expect(sole(leg.ankle).distanceTo(plants[side])).toBeLessThan(1e-5))
  }
  expect(lean.size).toBeGreaterThan(1)
  expect(breath.size).toBeGreaterThan(1)
})

it('hides the resting tail cap inside the hip while the linen hangs above the moving tip', () => {
  const { rig, position, tail } = fixture()
  const point = new T.Vector3()
  for (let i = 0; i < 50; i++) {
    rig.update({ ...idle, dt: .1, reset: i === 0 })
    // The hip suit is an oval centred just below the belt in pelvis space.
    for (let side = 0; side < 10; side++) {
      point.fromBufferAttribute(position, tail + side)
      rig.pelvis.worldToLocal(rig.object.localToWorld(point))
      expect((point.x / .18) ** 2 + ((point.y + .017) / .132) ** 2 + (point.z / .123) ** 2).toBeLessThan(1)
    }
    expect(position.getY(tail - 14)).toBeGreaterThan(position.getY(position.count - 1))
  }
})

it('passes the sideways bend down the tail before the tip reverses', () => {
  const { rig, position, tail } = fixture()
  // Compare the directions of two links, cancelling hip motion.
  const ring = (n: number) => {
    const center = new T.Vector3()
    for (let i = 0; i < 10; i++) center.add(new T.Vector3().fromBufferAttribute(position, tail + n * 10 + i))
    return center.multiplyScalar(.1)
  }
  const crossings: number[][] = [[], []]
  const previous = [0, 0]
  for (let i = 0; i < 180; i++) {
    rig.update({ ...idle, dt: .05, busy: true })
    for (const [j, n] of [3, 8].entries()) {
      const dx = ring(n + 1).x - ring(n).x
      if (previous[j] < 0 && dx >= 0) crossings[j].push(i)
      previous[j] = dx
    }
  }
  const [root, tip] = crossings
  expect(root.length).toBeGreaterThan(1)
  expect(tip.some(frame => frame > root[0] && frame < (root[0] + root[1]) / 2)).toBe(true)
})

it('keeps the tail above rising snow and both surfaces bounded through spikes, jumps and resets', () => {
  const { rig, position, tail, mesh } = fixture()
  const v = new T.Vector3()
  const terrain: ReyPoseInput['terrain'] = (x, z, _, out) => {
    out.point.set(x, .38 * z, z)
    out.normal.set(0, 1, -.38).normalize()
    return true
  }
  for (let frame = 0; frame < 160; frame++) {
    const t = frame % 40, grounded = t < 10 || t >= 30
    const speed = t < 10 ? 0 : reyRunSpeed.value * (t === 28 ? 8 : 1)
    rig.object.position.x = frame < 80 ? 0 : 200
    rig.update({ ...idle, terrain, grounded, speed, forwardSpeed: speed, steer: Math.sin(frame),
      dt: [0, .0001, .016, .1][t % 4], reset: frame === 80, crouch: t === 30 ? 1 : 0,
      verticalSpeed: grounded ? 0 : (20 - t) * reyJumpSpeed.value / 10 })
    let floor = Infinity, radius = 0
    for (let i = 0; i < position.count; i++) {
      v.fromBufferAttribute(position, i)
      radius = Math.max(radius, v.length())
      if (i >= tail) floor = Math.min(floor, v.y + REY_REST_HEIGHT - .38 * v.z)
    }
    expect(radius).toBeLessThan(mesh.geometry.boundingSphere!.radius)
    expect(floor).toBeGreaterThan(0)
    for (const joint of rig.transferJoints) expect(joint.quaternion.length()).toBeCloseTo(1)
  }
})

it('keeps the loose linen off the elbows and tail while accelerating into a turn', () => {
  const { rig, position, tail, mesh } = fixture()
  const index = mesh.geometry.index!
  const triangle = new T.Triangle(), nearest = new T.Vector3(), sample = new T.Vector3()
  const centers = Array.from({ length: 11 }, () => new T.Vector3())
  const elbows = [new T.Vector3(), new T.Vector3()]
  let gap = Infinity
  // Include a full idle tail sweep before breaking into the run.
  for (let frame = -50; frame < 90; frame++) {
    const speed = frame < 0 ? 0 : reyRunSpeed.value * Math.sin(Math.PI * frame / 90)
    rig.object.position.z -= speed * idle.dt
    rig.update({ ...idle, dt: frame < 0 ? .1 : idle.dt, speed, forwardSpeed: speed,
      steer: frame < 0 ? 0 : Math.sin(frame * .09), reset: frame === -50 })
    centers.forEach((center, ring) => {
      center.set(0, 0, 0)
      for (let j = 0; j < 10; j++) center.add(sample.fromBufferAttribute(position, tail + 10 * ring + j))
      center.multiplyScalar(.1)
    })
    rig.object.worldToLocal(rig.leftArm.elbow.getWorldPosition(elbows[0]))
    rig.object.worldToLocal(rig.rightArm.elbow.getWorldPosition(elbows[1]))
    for (let i = 0; index.getX(i) < tail; i += 3) {
      triangle.a.fromBufferAttribute(position, index.getX(i))
      triangle.b.fromBufferAttribute(position, index.getX(i + 1))
      triangle.c.fromBufferAttribute(position, index.getX(i + 2))
      for (const elbow of elbows) {
        gap = Math.min(gap, triangle.closestPointToPoint(elbow, nearest).distanceTo(elbow) - .044)
      }
      for (let j = 0; j < centers.length; j++) {
        const r = .065 * (1 - j / centers.length) ** 1.18
        gap = Math.min(gap, triangle.closestPointToPoint(centers[j], nearest).distanceTo(centers[j]) - r)
      }
    }
  }
  expect(gap).toBeGreaterThan(0)
})

it('keeps the loaded edge still while rolling through a walking plant', () => {
  const { rig } = fixture()
  const ankle = rig.leftLeg.ankle
  const edge = (z: number) => ankle.localToWorld(new T.Vector3(0, -.109, -.039 + z))
  const speed = 1.5
  rig.update({ ...idle, speed, forwardSpeed: speed, reset: true })
  const heel = edge(.103), toe = edge(-.128)
  let heelFrames = 0, toeFrames = 0
  for (let frame = 1; frame < 60; frame++) {
    rig.object.position.z -= speed * idle.dt
    rig.update({ ...idle, speed, forwardSpeed: speed })
    const h = edge(.103), t = edge(-.128)
    if (Math.abs(h.y) < 1e-5 && t.y > .001 && h.distanceTo(heel) < 1e-5) heelFrames++
    if (Math.abs(t.y) < 1e-5 && h.y > .001 && t.distanceTo(toe) < 1e-5) toeFrames++
    heel.copy(h)
    toe.copy(t)
  }
  expect(heelFrames).toBeGreaterThan(0)
  expect(toeFrames).toBeGreaterThan(0)
})

it('does not count a second touchdown when braking widens stance under a swinging foot', () => {
  const gait = new ReyFootGait()
  const root = new T.Vector3(0, REY_REST_HEIGHT, 0)
  const rotation = new T.Quaternion()
  const step = (speed: number) => {
    root.z -= speed * idle.dt
    gait.update(idle.dt, speed, root, rotation, undefined, speed, 0)
  }
  step(reyRunSpeed.value)
  for (let i = 0; i < 60 && !gait.left.swung; i++) step(reyRunSpeed.value)
  expect(gait.left.swung).toBe(true)
  const count = gait.footfalls
  step(1)
  expect(gait.footfalls).toBe(count)
  expect(gait.left.planted).toBe(false)
})
