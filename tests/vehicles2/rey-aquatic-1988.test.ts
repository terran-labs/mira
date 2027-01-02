import { expect, it, onTestFinished } from 'vitest'
import { Mesh, Quaternion, Vector3 } from 'three/webgpu'
import { ReyRig, type ReyPoseInput } from '../../src/vehicles/rey/ReyRig'
import { swimSpeed } from '../../src/vehicles/rey/params'
import { spatialGuide } from '../../src/ui/help/spatialGuide'
import { helpEntries } from '../../src/ui/ContextHelp'

const standing: ReyPoseInput = {
  dt: 1 / 60, grounded: true, speed: 0, lateralSpeed: 0, forwardSpeed: 0, verticalSpeed: 0,
  steer: 0, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false, crouch: 0,
}
const tread = { ...standing, grounded: false, swimming: true, waterDepth: .26 }
const hover = { ...tread, waterDepth: 4, diving: true }
const cruise = { ...hover, speed: swimSpeed.value, forwardSpeed: swimSpeed.value }

function swimmer() {
  const rig = new ReyRig()
  onTestFinished(() => rig.dispose())
  rig.update({ ...standing, reset: true })
  return rig
}

function cloth(rig: ReyRig) {
  const mesh = rig.object.children.find(c => c.name === 'rey-drape' && c.visible) as Mesh
  return mesh.geometry
}

it('feeds the binding back to the collar, keeps the tail and only unfurls clear of the water', () => {
  const rig = swimmer()
  const reel = rig.capeReel
  let last = reel.retraction
  expect(last).toBe(0)
  for (let i = 0; i < 60; i++) {
    rig.update(tread)
    expect(reel.retraction).toBeGreaterThanOrEqual(last)
    expect(reel.retraction - last).toBeLessThan(.2)
    last = reel.retraction
  }
  expect(last).toBe(1)
  for (const detail of [1, 2, 0] as const) {
    rig.setDetail(detail)
    rig.update(hover)
    if (detail === 2) continue
    const g = cloth(rig)
    const indices = g.index!
    const firstTailVertex = indices.getX(indices.count - 3)
    expect(g.drawRange.count).toBeGreaterThan(0)
    expect(indices.array.slice(g.drawRange.start).every(i => i >= firstTailVertex)).toBe(true)
  }
  rig.update({ ...standing, waterDepth: -.42 })
  expect(reel.retraction).toBe(1)
  for (let i = 0; i < 90; i++) {
    rig.update(standing)
    expect(reel.retraction).toBeLessThanOrEqual(last)
    expect(last - reel.retraction).toBeLessThan(.2)
    last = reel.retraction
  }
  expect(last).toBe(0)
  expect(cloth(rig).drawRange.start).toBe(0)
})

it('takes pre-impact cues and resumes a saved dive without first showing loose cloth', () => {
  const rig = swimmer()
  for (let i = 0; i < 60; i++) rig.update({ ...standing, grounded: false, capeRetract: 1, rebreatherBlend: 1 })
  expect(rig.capeReel.retraction).toBe(1)
  expect(rig.rebreather.mouthBlend).toBe(1)
  rig.update(hover)
  expect(rig.rebreather.seated).toBe(true)
  rig.update({ ...standing, reset: true })
  expect(rig.capeReel.retraction).toBe(0)
  rig.update({ ...hover, reset: true })
  expect(rig.capeReel.retraction).toBe(1)
  expect(rig.rebreather.seated).toBe(true)
})

it('draws the hem out of shallow water before buoyancy takes over and can reverse mid-fold', () => {
  const rig = swimmer()
  const wade = { ...standing, waterDepth: -.3 }
  for (let i = 0; i < 10; i++) rig.update(wade)
  const partial = rig.capeReel.retraction
  expect(partial).toBeGreaterThan(0)
  expect(partial).toBeLessThan(1)
  rig.update(standing)
  expect(rig.capeReel.retraction).toBeLessThan(partial)
  expect(rig.capeReel.retraction).toBeGreaterThan(0)
  for (let i = 0; i < 60; i++) rig.update(wade)
  expect(rig.capeReel.retraction).toBe(1)
  expect(rig.rebreather.seated).toBe(false)
})

it('keeps the wave moving down a finite tail and avoids a flip on dive, turn and ascent', () => {
  const rig = swimmer()
  const bones = [rig.head, rig.torso, rig.pelvis, rig.rightLeg.hip, rig.leftLeg.knee,
    rig.rightLeg.ankle, rig.rightArm.shoulder, rig.rightArm.elbow, rig.rightArm.wrist]
  const last = bones.map(b => b.quaternion.clone())
  const at = new Vector3(), previous = new Vector3()
  const amplitude = [0, 0]
  let frames = 0, moving = 0
  for (const pose of [tread, { ...cruise, diving: false, waterDepth: .26 }, { ...hover, verticalSpeed: -3 },
    cruise, { ...cruise, steer: 1 }, hover, { ...hover, verticalSpeed: 3 }, tread, standing]) {
    for (let i = 0; i < 80; i++) {
      rig.update(pose)
      for (const [k, bone] of bones.entries()) {
        expect(bone.quaternion.angleTo(last[k])).toBeLessThan(Math.PI / 2)
        last[k].copy(bone.quaternion)
      }
      const positions = cloth(rig).attributes.position
      expect(positions.array.every(Number.isFinite)).toBe(true)
      at.fromBufferAttribute(positions, positions.count - 1)
      if (frames++) expect(previous.distanceTo(at)).toBeLessThan(.65)
      if (pose === cruise) {
        if (previous.distanceTo(at) > .0001) moving++
        for (const [k, t] of [.1, .95].entries()) {
          amplitude[k] = Math.max(amplitude[k], Math.abs(rig.swimPose.tailTangent(t, new Vector3()).x))
        }
      }
      previous.copy(at)
    }
  }
  expect(moving).toBeGreaterThan(0)
  expect(amplitude[1]).toBeGreaterThan(amplitude[0])
})

it('tracks a shark tow through vertical with both hands forward and both boots trailing', () => {
  const rig = swimmer()
  rig.object.rotation.y = 1.3
  const axis = new Vector3(), q = new Quaternion()
  const dir = new Vector3()
  const lastWrist = new Quaternion()
  for (let frame = 0; frame <= 120; frame++) {
    const a = frame * Math.PI / 120
    dir.set(Math.cos(a), Math.sin(a), 0)
    rig.update({ ...hover, reset: !frame, speed: 17.2, towed: true, towDirection: dir })
    rig.getGrappleMuzzleWorld(new Vector3(), dir.clone().multiplyScalar(20))
    rig.rightArm.wrist.getWorldQuaternion(q)
    if (frame) expect(q.angleTo(lastWrist)).toBeLessThan(Math.PI / 2)
    lastWrist.copy(q)
    for (const bone of [rig.pelvis, rig.torso]) {
      axis.set(0, 1, 0).applyQuaternion(bone.getWorldQuaternion(q))
      expect(dir.dot(axis)).toBeGreaterThan(.99)
    }
    for (const arm of [rig.leftArm, rig.rightArm]) {
      axis.copy(arm.wrist.getWorldPosition(new Vector3())).sub(arm.shoulder.getWorldPosition(new Vector3()))
      expect(dir.dot(axis.normalize())).toBeGreaterThan(.95)
    }
    for (const leg of [rig.leftLeg, rig.rightLeg]) {
      axis.copy(leg.ankle.getWorldPosition(new Vector3())).sub(leg.hip.getWorldPosition(new Vector3()))
      expect(dir.dot(axis.normalize())).toBeLessThan(-.98)
    }
  }
})

it('follows transverse velocity and holds a level spine while cruising', () => {
  const rig = swimmer()
  const pose = { ...cruise, forwardSpeed: 0, lateralSpeed: cruise.speed }
  const axis = new Vector3()
  for (let i = 0; i < 120; i++) {
    rig.update({ ...pose, reset: !i })
    axis.set(0, 1, 0).applyQuaternion(rig.pelvis.quaternion)
    expect(axis.x).toBeGreaterThan(.9)
    expect(Math.abs(axis.y)).toBeLessThan(.2)
  }
})

it('shows the same dive and ascent controls in both help surfaces', () => {
  for (const touch of [true, false]) {
    const state = { kind: 'rey' as const, swimming: true, touch, locked: false, zorbed: false,
      flight: false, canFlip: false, sunk: null, liftOff: false, jetIntro: false }
    const guide = spatialGuide(touch, false, state)
    const entries = helpEntries(state)
    for (const [id, key] of [['rey.dive', touch ? 'DIVE' : 'Q'], ['rey.rise', touch ? 'RISE' : 'E']]) {
      expect(entries.find(e => e.id === id)?.caps).toContain(key)
      expect(guide).toContain(`>${key}<`)
    }
    expect(guide).not.toContain('Sidestep')
    expect(guide).not.toMatch(/TUCK|BRAKE|Glide|Jump/)
    expect(guide).toContain('Hold depth')
  }
})
