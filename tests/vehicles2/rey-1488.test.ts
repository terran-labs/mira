import { ChaseCamera } from '../../src/core/ChaseCamera'
import { Matrix4, PerspectiveCamera, Vector3 } from 'three/webgpu'
import { beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { boardWidthAt, REY_BOARD_WIDTH } from '../../src/vehicles/rey/boardContact'
import { ReyDrape } from '../../src/vehicles/rey/drape'
import { ReyRig } from '../../src/vehicles/rey/ReyRig'
import { WakeGrab } from '../../src/vehicles/rey/wakeboarding'
import { Rey } from '../../src/vehicles/rey/Rey'
import { harness } from './harness'

beforeAll(initPhysics)

function scene(z = .4) {
  const h = harness()
  const rey = new Rey(h.game, h.terrain, new Vector3(0, 1, z))
  const input = h.game.input.state
  const solid = (y: number, depth = 1.75, width = 3) =>
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(width, depth, 3).setTranslation(0, y - depth, -3)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  onTestFinished(() => { rey.dispose(); h.world.free() })
  h.step(rey, 60)
  const tick = () => { h.step(rey); rey.update(FIXED_DT, 1) }
  const jump = () => { input.brakes = true; tick(); input.brakes = false }
  return { ...h, rey, input, solid, tick, jump }
}

it('uses the jump to catch with both palms and plants on the deck without writing the body position', () => {
  const { rey, solid, jump, tick, game, terrain } = scene()
  const camera = new PerspectiveCamera()
  Object.assign(game, { camera })
  const chase = new ChaseCamera(game, terrain)
  chase.setVehicle(rey)
  onTestFinished(() => chase.dispose())
  tick()
  chase.update(FIXED_DT)
  const eye = camera.position.clone()
  solid(3.5)
  const set = vi.spyOn(rey.body, 'setTranslation')
  const last = new Vector3().copy(rey.body.translation())
  jump()
  let frames = 0, held = 0, braced = false
  for (let i = 0; i < 145; i++) {
    tick()
    const p = rey.body.translation()
    if (!Number.isFinite(p.x + p.y + p.z) || last.distanceTo(p) > .42 || Math.abs(p.x) > .05) throw Error('Body jumped')
    last.copy(p)
    chase.update(FIXED_DT)
    if (!(camera.position.distanceTo(eye) < .6) || Math.abs(camera.position.x - eye.x) > .1) throw Error('Camera jumped')
    eye.copy(camera.position)
    const wrists = [rey.rig.leftArm, rey.rig.rightArm].map(a => a.wrist.getWorldPosition(new Vector3()))
    if (wrists.some(v => v.y < 3.47 && v.z < -.005)) throw Error('Hand inside wall at step ' + i)
    if (!rey.climbing) continue
    frames++
    const sole = rey.rig.leftLeg.ankle.localToWorld(new Vector3(0, -.109, -.039))
    if (sole.z < -.08 && Math.abs(sole.y - 3.5) < .025 && wrists.some(v => Math.abs(v.z) < .07 && Math.abs(v.y - 3.53) < .07)) braced = true
    if (wrists.every(v => Math.abs(v.z) < .06 && Math.abs(v.y - 3.53) < .05)) held++
  }
  expect(frames).toBeGreaterThan(0)
  expect(held).toBeGreaterThan(5)
  expect(braced).toBe(true)
  expect(set).not.toHaveBeenCalled()
  expect(rey.climbing).toBe(false)
  expect(last.z).toBeLessThan(-.35)
  expect(last.y - rey.restHeight()).toBeCloseTo(3.5, 1)
  expect(rey.wheelsGrounded).toBeGreaterThan(0)
})

it('takes a running jump onto a thin deck and stays there when the controls go neutral', () => {
  const { rey, solid, input, tick, jump } = scene(12)
  solid(4, .12)
  input.y = 1
  input.sprint = true
  for (let i = 0; i < 50 && rey.body.translation().z > 4.8; i++) tick()
  expect(rey.body.linvel().z).toBeLessThan(-8)
  jump()
  for (let i = 0; i < 50 && !rey.climbing; i++) tick()
  expect(rey.climbing).toBe(true)
  input.y = 0
  for (let i = 0; i < 115; i++) tick()
  expect(rey.climbing).toBe(false)
  expect(rey.body.translation().z).toBeLessThan(0)
  expect(rey.body.translation().y - rey.restHeight()).toBeCloseTo(4, 1)
})

it.each(['roof','narrow','water','lava','sensor','distant','no jump'])('refuses an unsafe catch or missing input (%s)', kind => {
  const { rey, solid, terrain, jump, tick } = scene(kind === 'distant' ? 1.9 : .4)
  const edge = solid(3.5, 1.75, kind === 'narrow' ? .1 : 3)
  // An overhang covers both Rey and the deck. A flush roof is itself another reachable edge.
  if (kind === 'roof') solid(4.92, .1).setTranslation({ x: 0, y: 4.82, z: -1 })
  if (kind === 'sensor') edge.setSensor(true)
  if (kind === 'water') terrain.liquidHeightAt = () => .1
  if (kind === 'lava') terrain.liquidKindAt = (_, z) => z < 0 ? 'lava' : null
  if (kind === 'no jump') rey.body.setLinvel({ x: 0, y: 9, z: 0 }, true)
  else jump()
  for (let i = 0; i < 100; i++) {
    tick()
    if (rey.climbing) throw Error('Unexpected catch at step ' + i)
  }
})

it.each(['jump','back','obstruction','lost support','reset'])('releases the edge on %s', kind => {
  const { rey, solid, jump, tick, world, input } = scene()
  const edge = solid(3.5)
  jump()
  for (let i = 0; i < 60 && !rey.climbing; i++) tick()
  expect(rey.climbing).toBe(true)
  if (kind === 'jump') input.brakes = true
  if (kind === 'back') input.y = -1
  if (kind === 'obstruction') solid(4.92, .1)
  if (kind === 'lost support') world.removeCollider(edge, true)
  if (kind === 'reset') rey.resetForWorld()
  for (let i = 0; i < 8; i++) tick()
  expect(rey.climbing).toBe(false)
  expect(rey.body.translation().z).toBeGreaterThan(0)
})

it('lets go without snapping a loaded arm when the deck floods', () => {
  const { rey, solid, terrain, jump, tick } = scene()
  solid(3.5)
  jump()
  for (let i = 0; i < 35; i++) tick()
  expect(rey.climbing).toBe(true)
  const arm = rey.rig.rightArm
  const held = arm.wrist.getWorldPosition(new Vector3())
  terrain.liquidKindAt = () => 'water'
  tick()
  expect(rey.climbing).toBe(false)
  expect(arm.wrist.getWorldPosition(new Vector3()).distanceTo(held)).toBeLessThan(.18)
  for (let i = 0; i < 20; i++) tick()
  expect(arm.wrist.getWorldPosition(new Vector3()).distanceTo(held)).toBeGreaterThan(.2)
})

it('grabs the actual edge only on a towed ollie and releases for the landing', () => {
  const { rey, input, terrain, tick } = scene()
  terrain.liquidHeightAt = () => .25
  terrain.liquidKindAt = () => 'water'
  input.special = true
  rey.body.setLinvel({ x: 0, y: 0, z: -13 }, true)
  const { boardAnchor, leftArm, rightArm } = rey.rig
  let held = 0, previous = 0
  for (let frame = -80; frame < 170; frame++) {
    const p = rey.body.translation()
    rey.onWakeboardTow(p.x, 1.5, p.z - 18, 0, 0, -13, 180, true)
    input.brakes = frame === 0
    tick()
    const grab = rey.wakeGrab
    if (!Number.isFinite(grab + p.y) || Math.abs(grab - previous) > .2) throw Error('Grab snapped')
    previous = grab
    if (grab === 1) {
      const cuff = boardAnchor.worldToLocal(leftArm.wrist.getWorldPosition(new Vector3()))
      const knee = rey.rig.leftLeg.knee.getWorldPosition(new Vector3())
      if (knee.distanceTo(leftArm.elbow.getWorldPosition(new Vector3())) < .15) throw Error('Elbow crossed knee')
      const other = boardAnchor.worldToLocal(rightArm.wrist.getWorldPosition(new Vector3()))
      if (Math.abs(cuff.x + boardWidthAt(0, REY_BOARD_WIDTH)) > .08 || Math.abs(cuff.z) > .18 || Math.abs(cuff.y) > .05 ||
        other.z > -.3 || rey.wheelsGrounded) throw Error('Missed edge grab or balance arm')
      held++
    }
  }
  expect(held).toBeGreaterThan(1)
  expect(rey.wheelsGrounded).toBeGreaterThan(0)
  expect(rey.wakeGrab).toBe(0)
  expect(rey.getWaterWheels()).toHaveLength(2)
})

it.each([0, 1] as const)('keeps the grab clear of the collar and chest at detail %i', level => {
  const rig = new ReyRig()
  const cape = new ReyDrape(rig, level)
  onTestFinished(() => { cape.dispose(); rig.dispose() })
  const mesh = cape.object.geometry
  const xyz = mesh.getAttribute('position'), index = mesh.getIndex()!
  const seam = index.getX(1), tail = index.getX(index.count - 3)
  const local = new Matrix4(), v = new Vector3()
  // Sweep into and out of the grab, including opposite banks and crossflow.
  for (let i = 0; i <= 60; i++) {
    const grab = Math.min(1, i / 18, (60 - i) / 18)
    const steer = Math.sin(i * .19)
    const pose = { dt: FIXED_DT, speed: 16, forwardSpeed: 15, lateralSpeed: steer * 6,
      verticalSpeed: 10 - i / 3, grounded: false, steer, boardBlend: 1, bankRad: steer * .42,
      glideBlend: 0, towed: true, crouch: 0, grab }
    rig.update(pose)
    cape.update(pose)
    local.multiplyMatrices(rig.pelvis.matrix, rig.torso.matrix).invert()
    for (let j = seam; j < tail; j++) {
      v.fromBufferAttribute(xyz, j).applyMatrix4(local)
      if (v.y > .49 && Math.hypot(v.x, v.z - .005) < .12) throw Error('Fabric inside the collar')
      // The upper chest in torsoForms encloses this ellipse down to the shoulders.
      if (v.y >= .404 && v.y <= .445 && Math.hypot(v.x / .157, (v.z - .009) / .109) < 1)
        throw Error('Loose fabric inside the upper chest')
      if (v.y < .41 && Math.abs(v.x) < .18 && v.z < .1) throw Error('Fabric across the chest')
      if (grab >= .65 && v.z < -.025) throw Error('Shoulder fold ahead of the neck')
    }
  }
})

it('ignores short skips and untowed flight, then eases out on tow loss and resets on bad data', () => {
  const grab = new WakeGrab()
  for (let i = 0; i < 45; i++) {
    grab.step(.02, false, 5, 3, 9.81)
    grab.step(.02, true, .14, -2, 9.81)
    expect(grab.weight).toBe(0)
  }
  for (let i = 0; i < 45; i++) grab.step(.02, true, 3, 2, 9.81)
  expect(grab.weight).toBe(1)
  grab.step(.02, false, 3, 2, 9.81)
  expect(grab.weight).toBeGreaterThan(0)
  for (const dt of [0,.001,.1, NaN]) grab.step(dt, true, 1, 2, 9.81)
  expect(grab.weight).toBe(0)
  expect(grab.sweep).toBe(0)
})

it('drops the catch and releases its collider when disposed mid climb', () => {
  const { game, terrain, world, step } = harness()
  const rey = new Rey(game, terrain, new Vector3(0, 1, .4))
  try {
    world.createCollider(RAPIER.ColliderDesc.cuboid(3, 1.75, 3).setTranslation(0, 1.75, -3))
    step(rey, 60)
    game.input.state.brakes = true
    for (let n = 0; n < 30 && !rey.climbing; n++) step(rey)
    expect(rey.climbing).toBe(true)
    const handle = rey.body.handle
    rey.dispose()
    expect(rey.climbing).toBe(false)
    expect(world.getRigidBody(handle)).toBeFalsy()
  } finally { world.free() }
})
