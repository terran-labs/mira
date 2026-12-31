/**
 * Where Rey's four lanes meet (issues 1753 to 1756): the board and glider, the cloth cape,
 * the grapple and the parkour moves all pose one skeleton and share one set of keys.
 *
 * Bugs these catch: a pose laid over the skeleton late (the glider's arms, a vault) that the
 * drawn suit never receives, a cape that snaps back to its rest shape every frame of a parkour
 * move, open hands on the glider's rails or a grip that closes the wrong hand, a cape drawn
 * through the arms that hold the board overhead, a grapple that reads a different reel speed
 * from the one in Rey's settings, help rows that name a key that does something else, and a
 * braking slide that throws the rider into the air when he lets go.
 */
import { beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { Matrix4, Vector3, type Bone, type Mesh } from 'three/webgpu'
import { params } from '../../shared/params'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { grappleReelMultiplier } from '../../src/gear/bungee/Bungee'
import { helpEntries } from '../../src/ui/ContextHelp'
import { Rey } from '../../src/vehicles/rey/Rey'
import { ReyRig, type ReyPoseInput } from '../../src/vehicles/rey/ReyRig'
import { REY_BOARD_LENGTH, REY_BOARD_WIDTH } from '../../src/vehicles/rey/boardContact'
import { newOllieState, spendOllie, stepOllie } from '../../src/vehicles/rey/boardPhysics'
import { REY_REST_HEIGHT, reyGrappleReelMult, reyOllieCharge } from '../../src/vehicles/rey/params'
import { harness } from './harness'

beforeAll(initPhysics)

const DT = FIXED_DT

const idle: ReyPoseInput = {
  dt: DT, speed: 0, forwardSpeed: 0, lateralSpeed: 0, verticalSpeed: 0, steer: 0,
  grounded: true, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false, crouch: 0,
}

function bareRig() {
  const rig = new ReyRig()
  rig.object.position.y = REY_REST_HEIGHT
  onTestFinished(() => rig.dispose())
  return rig
}

function spawn(y = 1.6) {
  const h = harness(9.81)
  const rey = new Rey(h.game, h.terrain, new Vector3(0, y, 0), 0)
  const input = h.game.input.state
  onTestFinished(() => {
    for (const p of params.all()) params.set(p.def.id, p.def.default)
    rey.dispose()
    h.world.free()
  })
  const tick = (n = 1) => { for (let i = 0; i < n; i++) { h.step(rey); rey.update(DT, 1) } }
  return { rey, input, tick }
}

const bonesOf = (rig: ReyRig) => {
  const bones: Bone[] = []
  rig.object.traverse(node => { if ((node as Bone).isBone) bones.push(node as Bone) })
  return bones
}

/** True when some bone of the drawn skin is an exact copy of this joint. */
function skinHas(bones: Bone[], joint: { position: Vector3; quaternion: Bone['quaternion']; scale: Vector3 }): boolean {
  const want = new Matrix4().compose(joint.position, joint.quaternion, joint.scale).elements
  return bones.some(bone => bone.matrix.elements.every((e, i) => Math.abs(e - want[i]) < 1e-6))
}

function distanceToSegment(p: Vector3, a: Vector3, b: Vector3): number {
  const ab = b.clone().sub(a)
  const t = Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / ab.lengthSq()))
  return p.distanceTo(a.clone().addScaledVector(ab, t))
}

describe('a pose laid over the skeleton reaches the suit and keeps the cape (#1753, #1756)', () => {
  it('hands a late pose to the drawn skin', () => {
    const rig = bareRig()
    rig.update({ ...idle, reset: true })
    const bones = bonesOf(rig)
    expect(bones.length).toBeGreaterThan(0)
    rig.torso.rotation.z += 0.4
    rig.leftArm.shoulder.rotation.x -= 1.1
    // `update` has already copied the joints. The late pose is not in the skin yet.
    expect(skinHas(bones, rig.leftArm.shoulder)).toBe(false)
    rig.flushPose()
    for (const joint of [rig.torso, rig.leftArm.shoulder]) expect(skinHas(bones, joint)).toBe(true)
  })

  it('steps the cape against a pose laid over inside the update', () => {
    // A lean of the kind a vault gives, held for a second at a run. Laid over inside the
    // update, the cloth is stepped against the leaning back and settles under gravity. Laid
    // on afterwards, it keeps the shape of an upright runner and only turns with the torso.
    const cape = (inside: boolean) => {
      const rig = bareRig()
      const cloth = (rig.object.getObjectByName('rey-drape') as Mesh).geometry.attributes.position
      const lean = () => { rig.torso.rotation.x -= 1.1 }
      const moving = { ...idle, speed: 2, forwardSpeed: 2 }
      rig.update({ ...moving, reset: true })
      let calls = 0
      for (let i = 0; i < 60; i++) {
        rig.object.position.z -= 2 * DT
        if (inside) rig.update({ ...moving, overlay: () => { calls++; lean() } })
        else { rig.update(moving); lean(); rig.flushPose() }
      }
      // Once an update, never more: the moves add to the pose and twice would double them.
      expect(calls).toBe(inside ? 60 : 0)
      expect((cloth.array as Float32Array).every(Number.isFinite)).toBe(true)
      // The suit has the lean either way.
      expect(skinHas(bonesOf(rig), rig.torso)).toBe(true)
      return Float32Array.from(cloth.array as Float32Array)
    }
    const stepped = cape(true), turned = cape(false)
    let apart = 0
    for (let i = 0; i < stepped.length; i++) apart = Math.max(apart, Math.abs(stepped[i] - turned[i]))
    expect(apart).toBeGreaterThan(0.05)
  })

  it('leaves the cloth as it was: no reseed and no step of the clock', () => {
    const rig = bareRig()
    const cape = (rig.object.getObjectByName('rey-drape') as Mesh).geometry.attributes.position
    rig.update({ ...idle, reset: true })
    // Run into a crosswind so the cloth is far from the shape a reseed would give it.
    const moving = { ...idle, speed: 9, forwardSpeed: 9, wind: { x: 11, y: 0, z: 0 } }
    for (let i = 0; i < 90; i++) {
      rig.object.position.z -= 9 * DT
      rig.update(moving)
    }
    const flying = Float32Array.from(cape.array as Float32Array)
    rig.update({ ...moving, dt: 0, reset: true })
    const reseeded = Float32Array.from(cape.array as Float32Array)
    let apart = 0
    for (let i = 0; i < flying.length; i++) apart = Math.max(apart, Math.abs(flying[i] - reseeded[i]))
    // The check below can only tell the two apart if they differ.
    expect(apart).toBeGreaterThan(0.05)

    // Again, this time publishing a vault's lean instead of reseeding.
    const again = bareRig()
    const cloth = (again.object.getObjectByName('rey-drape') as Mesh).geometry.attributes.position
    again.update({ ...idle, reset: true })
    for (let i = 0; i < 90; i++) {
      again.object.position.z -= 9 * DT
      again.update(moving)
    }
    const before = Float32Array.from(cloth.array as Float32Array)
    again.torso.rotation.x += 0.3
    again.flushPose()
    expect((cloth.array as Float32Array).every(Number.isFinite)).toBe(true)
    const leaned = Float32Array.from(cloth.array as Float32Array)
    // A second flush changes nothing: no time has passed.
    again.flushPose()
    expect(Array.from(cloth.array as Float32Array)).toEqual(Array.from(leaned))
    // Take the lean away and the cloth is exactly where the last real step left it.
    again.torso.rotation.x -= 0.3
    again.flushPose()
    let moved = 0
    for (let i = 0; i < before.length; i++) moved = Math.max(moved, Math.abs(before[i] - (cloth.array as Float32Array)[i]))
    expect(moved).toBeLessThan(1e-4)
  })

  it('closes each hand on its own', () => {
    const rig = bareRig()
    rig.update({ ...idle, reset: true })
    const skin = (rig.object.getObjectByName('rey-sculpt-body') as Mesh).geometry.attributes.position
    const open = Float32Array.from(skin.array as Float32Array)
    const left = Math.sign(rig.leftArm.shoulder.position.x)
    expect(left).not.toBe(0)
    /** Vertices moved on each side of the body, as [left, right]. */
    const moved = () => {
      const count = [0, 0]
      const now = skin.array as Float32Array
      for (let i = 0; i < open.length; i += 3) {
        if (Math.abs(now[i] - open[i]) + Math.abs(now[i + 1] - open[i + 1]) + Math.abs(now[i + 2] - open[i + 2]) < 1e-6) continue
        count[Math.sign(open[i]) === left ? 0 : 1]++
      }
      return count
    }
    rig.setGrip(1, 0)
    rig.flushPose()
    expect(moved()[0]).toBeGreaterThan(0)
    expect(moved()[1]).toBe(0)
    rig.setGrip(1, 1)
    rig.flushPose()
    expect(moved()[1]).toBeGreaterThan(0)
    // The grip stays through the next pose until it is opened.
    rig.update(idle)
    expect(moved()[0]).toBeGreaterThan(0)
    rig.setGrip(NaN, -3)
    rig.flushPose()
    expect(moved()).toEqual([0, 0])
    expect((skin.array as Float32Array).every(Number.isFinite)).toBe(true)
  })
})

describe('the overhead glider with the cloth cape (#1753, #1754)', () => {
  it('curls both hands round the rails and keeps the cape under the board and off the arms', () => {
    const { rey, input, tick } = spawn(120)
    const rig = rey.rig
    const skin = (rig.object.getObjectByName('rey-sculpt-body') as Mesh).geometry.attributes.position
    const open = Float32Array.from(skin.array as Float32Array)
    const cape = (rig.object.getObjectByName('rey-drape') as Mesh).geometry.attributes.position
    input.brakes = true
    tick(Math.round(2 / DT))
    expect(rey.gliderSwing).toBe(1)
    // Hands shut on the rails.
    let curled = 0
    for (let i = 0; i < open.length; i++) if (Math.abs((skin.array as Float32Array)[i] - open[i]) > 1e-4) curled++
    expect(curled).toBeGreaterThan(0)

    // Bank both ways, dive and flare: through all of it the cape stays clear.
    const v = new Vector3(), a = new Vector3(), b = new Vector3(), deck = new Vector3()
    let nearestArm = Infinity, aboveDeck = 0
    const steps = Math.round(0.5 / DT)
    for (const [x, y] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
      input.x = x
      input.y = y
      for (let i = 0; i < steps && rey.gliderDeployed; i++) {
        tick()
        rey.object.updateMatrixWorld(true)
        expect((cape.array as Float32Array).every(Number.isFinite)).toBe(true)
        const toBoard = new Matrix4().copy(rig.boardAnchor.matrixWorld).invert().multiply(rig.object.matrixWorld)
        for (const arm of [rig.leftArm, rig.rightArm]) {
          // From the middle of the upper arm to the cuff. The collar is sewn on at the shoulder.
          rig.object.worldToLocal(arm.shoulder.getWorldPosition(a))
          rig.object.worldToLocal(arm.elbow.getWorldPosition(b))
          a.lerp(b, 0.5)
          const wrist = rig.object.worldToLocal(arm.wrist.getWorldPosition(new Vector3()))
          for (let k = 0; k < cape.count; k++) {
            v.fromBufferAttribute(cape, k)
            nearestArm = Math.min(nearestArm, distanceToSegment(v, a, b), distanceToSegment(v, b, wrist))
          }
        }
        for (let k = 0; k < cape.count; k++) {
          deck.fromBufferAttribute(cape, k).applyMatrix4(toBoard)
          if (Math.abs(deck.x) > REY_BOARD_WIDTH / 2 || Math.abs(deck.z) > REY_BOARD_LENGTH / 2) continue
          if (deck.y > 0) aboveDeck++
        }
      }
    }
    expect(rey.gliderDeployed).toBe(true)
    // Clear of the sleeve, whose own radius is about 5 cm.
    expect(nearestArm).toBeGreaterThan(0.06)
    expect(aboveDeck).toBe(0)

    // Let go: the hands open again.
    input.x = input.y = 0
    input.brakes = false
    tick(Math.round(0.8 / DT))
    expect(rey.gliderSwing).toBe(0)
    let stillCurled = 0
    for (let i = 0; i < open.length; i++) if (Math.abs((skin.array as Float32Array)[i] - open[i]) > 1e-4) stillCurled++
    // The arms move with the fall, but the bind shape of every finger is open again.
    expect(stillCurled).toBe(0)
  })
})

describe('the grapple reads Rey\'s own reel setting (#1753, #1755)', () => {
  it('follows the setting and never reels at less than double', () => {
    onTestFinished(() => { params.set(reyGrappleReelMult.def.id, reyGrappleReelMult.def.default) })
    expect(grappleReelMultiplier('rey')).toBe(reyGrappleReelMult.def.default)
    expect(reyGrappleReelMult.def.default).toBeGreaterThanOrEqual(2)
    params.set(reyGrappleReelMult.def.id, 3.1)
    expect(grappleReelMultiplier('rey')).toBeCloseTo(3.1)
    // A value from outside the range, however it got there.
    for (const bad of [0.5, NaN, -4]) {
      reyGrappleReelMult.value = bad
      expect(grappleReelMultiplier('rey')).toBeGreaterThanOrEqual(2)
      expect(Number.isFinite(grappleReelMultiplier('rey'))).toBe(true)
    }
    // Every other driver reels at the cord's own speed.
    for (const kind of ['buggy', 'jet', undefined]) expect(grappleReelMultiplier(kind)).toBe(1)
  })
})

describe('the help rows name the keys as they act (#1753, #1755, #1756)', () => {
  const rows = (flight: boolean, touch = false) => helpEntries({
    kind: 'rey', touch, locked: false, zorbed: false, flight, canFlip: false, sunk: null, liftOff: false, jetIntro: false,
  })
  const text = (flight: boolean, touch = false) => rows(flight, touch).map(row => `${row.caps.join(' ')}: ${row.text}`).join('\n')

  it('lists the ride on the board and the run on foot', () => {
    // On the board, the jump key crouches and the ollie comes on release.
    expect(text(true)).toMatch(/Hold Shift: Crouch, let go to ollie/)
    expect(text(true)).toMatch(/S A D: .*power slide/)
    expect(text(true)).toMatch(/Q E: Grab in the air, switch stance on a rail/)
    expect(text(true)).not.toMatch(/vault|wall run/)
    // On foot the same key jumps, and the board tricks are not offered.
    expect(text(false)).toMatch(/Shift: Jump, vault and wall run/)
    expect(text(false)).not.toMatch(/ollie|power slide|Grab/)
    for (const flight of [true, false]) {
      expect(text(flight)).toMatch(/Hold Shift: Overhead glider while falling/)
      expect(text(flight)).toMatch(/A D W S: Glider: bank, dive, flare/)
      expect(rows(flight)[0].text).toMatch(/Grapple.*default/)
      // One row for each thing, in a fixed order.
      const ids = rows(flight).map(row => row.id)
      expect(new Set(ids).size).toBe(ids.length)
      expect(rows(flight).map(row => row.priority)).toEqual([...rows(flight).map(row => row.priority)].sort((a, b) => a - b))
    }
  })

  it('names touch buttons on a phone and no keyboard keys', () => {
    for (const flight of [true, false]) {
      expect(text(flight, true)).not.toMatch(/Shift|Space|\bQ\b|\bL\b/)
      expect(text(flight, true)).toMatch(/Hold BRAKE: Glider/)
      // The column must end above the minimap: five rows, none long enough to wrap twice.
      expect(rows(flight, true).length).toBeLessThanOrEqual(5)
      for (const row of rows(flight, true)) expect(row.text.length).toBeLessThanOrEqual(18)
    }
  })
})

describe('a jump held from the ground stays a jump (#1753, #1756)', () => {
  it('never opens the glider from a key held at rest, and opens it for a press made in the air', () => {
    const { rey, input, tick } = spawn()
    tick(30)
    const from = rey.body.translation()
    const x0 = from.x, z0 = from.z
    // Held at rest, the way a parked vehicle holds its brake.
    input.brakes = true
    for (let i = 0; i < Math.round(5 / DT); i++) {
      tick()
      expect(rey.gliderDeployed).toBe(false)
    }
    const to = rey.body.translation()
    expect(Math.hypot(to.x - x0, to.z - z0)).toBeLessThan(0.5)
    input.brakes = false
    tick(30)
    // High up, a press made in the air is the glider.
    const air = spawn(60)
    air.tick(5)
    air.input.brakes = true
    air.tick(Math.round(1 / DT))
    expect(air.rey.gliderDeployed).toBe(true)
  })
})

describe('a braking slide ends on the ground (#1753)', () => {
  it('spends the press: nothing fires on release, and the next press charges again', () => {
    const state = newOllieState()
    const hold = (n: number, held: boolean) => {
      let fired = false
      for (let i = 0; i < n; i++) fired = stepOllie(state, held, true, 0, 0, reyOllieCharge.value, DT).fire || fired
      return fired
    }
    hold(10, true)
    expect(state.charging).toBe(true)
    spendOllie(state)
    // Still held: it must not start charging again under the same press.
    expect(hold(20, true)).toBe(false)
    expect(state.charging).toBe(false)
    expect(hold(20, false)).toBe(false)
    // A fresh press is an ollie as before.
    hold(10, true)
    expect(state.charging).toBe(true)
    expect(hold(2, false)).toBe(true)
  })

  it('keeps a real board down after a crouched braking slide, and still pops a crouched carve', () => {
    const run = (brake: boolean) => {
      const { rey, input, tick } = spawn()
      input.special = true
      tick(60)
      const f = new Vector3(0, 0, -1).applyQuaternion(rey.object.quaternion).setY(0).normalize()
      const v = rey.body.linvel(), m = rey.body.mass()
      // A push along the board, not a placement.
      rey.body.applyImpulse({ x: (f.x * 17 - v.x) * m, y: 0, z: (f.z * 17 - v.z) * m }, true)
      tick(5)
      const jumps = rey.jumps
      input.brakes = true
      input.x = 1
      input.y = brake ? -1 : 0
      let slid = 0
      for (let i = 0; i < Math.round(0.5 / DT); i++) { tick(); slid = Math.max(slid, rey.boardSlide) }
      expect(slid).toBeGreaterThan(0.5)
      input.brakes = false
      let rise = -Infinity
      for (let i = 0; i < Math.round(0.4 / DT); i++) { tick(); rise = Math.max(rise, rey.body.linvel().y) }
      return { popped: rey.jumps - jumps, rise }
    }
    const braked = run(true)
    expect(braked.popped).toBe(0)
    expect(braked.rise).toBeLessThan(2)
    const carved = run(false)
    expect(carved.popped).toBe(1)
    expect(carved.rise).toBeGreaterThan(3)
  })
})
