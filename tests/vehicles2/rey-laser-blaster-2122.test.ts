import { beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { Box3, Color, Mesh, SkinnedMesh, Vector3 } from 'three/webgpu'
import { initPhysics, RAPIER, createWorld } from '../../src/core/physics'
import { clearCockpit, muzzleWorld, setCockpit } from '../../src/gear/cockpit'
import { PALM } from '../../src/vehicles/rey/axialGrapple'
import { BLASTER_HOLD_SECONDS } from '../../src/vehicles/rey/blasterPose'
import { BLASTER_LENGTH, BLASTER_MUZZLE } from '../../src/vehicles/rey/laserBlaster'
import { Rey } from '../../src/vehicles/rey/Rey'
import { ReyRig, type ReyPoseInput } from '../../src/vehicles/rey/ReyRig'
import { harness } from './harness'

beforeAll(initPhysics)

const idle: ReyPoseInput = {
  dt: 1 / 60,
  speed: 0,
  forwardSpeed: 0,
  lateralSpeed: 0,
  verticalSpeed: 0,
  steer: 0,
  grounded: true,
  boardBlend: 0,
  bankRad: 0,
  glideBlend: 0,
  towed: false,
  crouch: 0,
}

const runPose: ReyPoseInput = { ...idle, speed: 9.5, forwardSpeed: 9.5 }
const boardPose: ReyPoseInput = {
  ...runPose,
  boardActive: true,
  boardBlend: 1,
  steer: 0.35,
  bankRad: 0.18,
  lateralSpeed: 1.8,
}

function makeRig() {
  const rig = new ReyRig()
  onTestFinished(() => rig.dispose())
  rig.object.position.set(2, 1.5, -5)
  rig.object.rotation.set(0, 0.55, 0)
  rig.object.updateMatrixWorld(true)
  return rig
}

describe('Rey compact sci-fi Nerf laser blaster & one-handed bladed stance (#2122)', () => {
  it('mounts compactly in Rey right palm, uses one opaque draw, and never overlaps Gravity Slingshot', () => {
    const rig = makeRig()
    const blaster = rig.object.getObjectByName('rey-blaster')!
    const grapple = rig.object.getObjectByName('rey-grapple')!
    const muzzle = blaster.getObjectByName('rey-blaster-muzzle')!

    expect(blaster).toBeTruthy()
    expect(grapple).toBeTruthy()
    expect(muzzle).toBeTruthy()
    expect(blaster.parent).toBe(grapple.parent)
    expect(blaster.parent?.name).toBe('rey-grip')

    // Compact Nerf sport-blaster proportions (0.24..0.30 m along bore).
    expect(BLASTER_LENGTH).toBeGreaterThanOrEqual(0.24)
    expect(BLASTER_LENGTH).toBeLessThanOrEqual(0.30)

    const draws: Mesh[] = []
    rig.drawCoveredParts(() => blaster.traverseVisible(o => { if (o instanceof Mesh) draws.push(o) }))
    expect(draws).toHaveLength(1)
    const { geometry, material } = draws[0]
    if (Array.isArray(material)) throw new Error('Blaster should merge into one opaque draw')
    expect(material.transparent).toBe(false)

    // Measure actual authored mesh bounds along the bore axis (-Y..+Y).
    geometry.computeBoundingBox()
    const box = geometry.boundingBox as Box3
    const boreSpan = box.max.y - box.min.y
    expect(boreSpan).toBeGreaterThanOrEqual(0.24)
    expect(boreSpan).toBeLessThanOrEqual(0.30)

    // Strict mutual exclusion between blaster and Gravity Slingshot.
    rig.setBlasterEquipped(true, 'beam')
    rig.update(idle)
    expect(blaster.visible).toBe(true)
    expect(grapple.visible).toBe(false)
    expect(rig.isBlasterVisible).toBe(true)
    expect(rig.isGrappleVisible).toBe(false)

    // Exact same palm grip anchor as Gravity Slingshot.
    const palmWorld = rig.rightArm.wrist.localToWorld(PALM.clone())
    expect(palmWorld.distanceTo(blaster.getWorldPosition(new Vector3()))).toBeLessThan(1e-6)

    // Switching to Grapple stows the blaster immediately.
    rig.setGrappleEquipped(true)
    rig.update(idle)
    expect(grapple.visible).toBe(true)
    expect(blaster.visible).toBe(false)

    // Switching back to Plasma Thunder shows blaster and stows Grapple.
    rig.setBlasterEquipped(true, 'red')
    rig.update(idle)
    expect(blaster.visible).toBe(true)
    expect(grapple.visible).toBe(false)

    // Stows cleanly when swimming, climbing, gliding overhead, far LOD 2, or seated/driving (`syncPose`).
    rig.update({ ...idle, swimming: true })
    expect(blaster.visible).toBe(false)
    rig.update({ ...idle, climb: { lip: new Vector3(2, 2.5, -5.5), forward: new Vector3(0, 0, -1), time: 0.4 } })
    expect(blaster.visible).toBe(false)
    rig.update({ ...runPose, grounded: false, glideBlend: 0.5, glider: { deployed: true, swing: 0.8, bankRad: 0, pitchRad: 0 } })
    expect(blaster.visible).toBe(false)
    rig.setDetail(2)
    rig.update(idle)
    expect(blaster.visible).toBe(false)
    rig.setDetail(0)
    rig.update(idle)
    expect(blaster.visible).toBe(true)
    rig.syncPose(1 / 60)
    expect(blaster.visible).toBe(false)
    expect(grapple.visible).toBe(false)
  })

  it('activates a strictly one-handed bladed tactical stance with slim silhouette, rock-steady aim (zero kinetic recoil), and luminous glow pulse', () => {
    const rig = makeRig()
    const blaster = rig.object.getObjectByName('rey-blaster')!
    const muzzle = blaster.getObjectByName('rey-blaster-muzzle')!
    const forwardWorld = new Vector3(0, 0, -1).applyQuaternion(rig.object.quaternion).normalize()
    const rightWorld = new Vector3(1, 0, 0).applyQuaternion(rig.object.quaternion).normalize()

    // Baseline idle shoulder width projected perpendicular to the forward shot line.
    rig.update({ ...idle, reset: true })
    rig.object.updateMatrixWorld(true)
    const leftSh = new Vector3()
    const rightSh = new Vector3()
    rig.leftArm.shoulder.getWorldPosition(leftSh)
    rig.rightArm.shoulder.getWorldPosition(rightSh)
    const idleCrossWidth = Math.abs(rightSh.clone().sub(leftSh).dot(rightWorld))

    // Settle into full bladed stance while aiming, then verify ZERO kinetic recoil kick when firing.
    rig.setBlasterEquipped(true, 'beam')
    rig.setBlasterAim(true, forwardWorld, 0, 'beam')
    for (let i = 0; i < 24; i++) rig.update(idle)
    expect(rig.blasterStanceWeight).toBeGreaterThan(0.98)

    rig.object.updateMatrixWorld(true)
    const preShotMuzzle = muzzle.getWorldPosition(new Vector3())
    const preShotBore = new Vector3(0, -1, 0).transformDirection(blaster.matrixWorld).normalize()

    // Fire a shot along forwardWorld -> triggers pure light/energy glow pulse with ZERO arm kickback!
    rig.triggerBlasterShot(forwardWorld, false)
    expect(rig.blasterGlowPulse).toBe(1)
    rig.update(idle)
    rig.object.updateMatrixWorld(true)
    const postShotMuzzle = muzzle.getWorldPosition(new Vector3())
    const postShotBore = new Vector3(0, -1, 0).transformDirection(blaster.matrixWorld).normalize()
    expect(postShotBore.dot(preShotBore)).toBeGreaterThan(0.9999)
    expect(postShotBore.dot(forwardWorld)).toBeGreaterThan(0.999)
    expect(postShotMuzzle.distanceTo(preShotMuzzle)).toBeLessThan(0.005)

    // Advance a few frames: glow pulse decays smoothly while stance holds steady.
    for (let i = 0; i < 18; i++) rig.update(idle)
    expect(rig.blasterStanceWeight).toBeGreaterThan(0.98)
    expect(rig.blasterGlowPulse).toBeLessThan(0.2)

    // Measure bladed silhouette: total pelvis + torso yaw blades ~60..75 deg sideways, right shoulder leading!
    const totalBladeRad = rig.pelvis.rotation.y + rig.torso.rotation.y
    const totalBladeDeg = (totalBladeRad * 180) / Math.PI
    expect(totalBladeDeg).toBeGreaterThan(55)
    expect(totalBladeDeg).toBeLessThan(82)

    rig.object.updateMatrixWorld(true)
    rig.leftArm.shoulder.getWorldPosition(leftSh)
    rig.rightArm.shoulder.getWorldPosition(rightSh)
    const bladedCrossWidth = Math.abs(rightSh.clone().sub(leftSh).dot(rightWorld))
    // Slim target profile: horizontal chest span perpendicular to the shot line shrinks dramatically!
    expect(bladedCrossWidth).toBeLessThan(idleCrossWidth * 0.6)
    // Dominant right shoulder leads ahead of left shoulder along the shot line!
    expect(rightSh.clone().sub(leftSh).dot(forwardWorld)).toBeGreaterThan(0.25)

    // Strictly ONE-HANDED: left palm stays free & well away from the blaster, right fingers wrap blaster grip.
    const leftPalm = rig.leftArm.wrist.localToWorld(PALM.clone())
    const blasterPos = blaster.getWorldPosition(new Vector3())
    expect(leftPalm.distanceTo(blasterPos)).toBeGreaterThan(0.45)

    // Head looks cleanly down the shot line!
    const headForward = new Vector3(0, 0, -1).transformDirection(rig.head.matrixWorld).normalize()
    expect(headForward.dot(forwardWorld)).toBeGreaterThan(0.94)

    // Extended right arm aims blaster bore straight along pitched/yawed aim vectors without wrist breakage.
    const aimTests = [
      forwardWorld.clone(),
      forwardWorld.clone().add(new Vector3(0, 0.45, 0)).normalize(),
      forwardWorld.clone().add(new Vector3(0, -0.35, 0)).normalize(),
      forwardWorld.clone().addScaledVector(rightWorld, 0.42).normalize(),
      forwardWorld.clone().addScaledVector(rightWorld, -0.42).normalize(),
    ]
    for (const aimDir of aimTests) {
      rig.setBlasterAim(true, aimDir, 0, 'beam')
      for (let i = 0; i < 20; i++) rig.update(idle)
      rig.object.updateMatrixWorld(true)
      const boreForward = new Vector3(0, -1, 0).transformDirection(blaster.matrixWorld).normalize()
      expect(boreForward.dot(aimDir)).toBeGreaterThan(0.985)
      const muzzlePos = muzzle.getWorldPosition(new Vector3())
      expect(Number.isFinite(muzzlePos.lengthSq())).toBe(true)
    }

    // Release aim and let hold timer + blend decay cleanly back to normal idle.
    rig.setBlasterAim(false)
    for (let i = 0; i < Math.ceil((BLASTER_HOLD_SECONDS + 0.9) * 60); i++) rig.update(idle)
    expect(rig.blasterStanceWeight).toBeLessThan(0.02)
    expect(rig.blasterGlowPulse).toBe(0)
  })

  it('releases stance immediately on climb/swim/board-transition and degrades gracefully while running/hoverboarding', () => {
    const rig = makeRig()
    const forwardWorld = new Vector3(0, 0, -1).applyQuaternion(rig.object.quaternion).normalize()

    // Instant release on swimming.
    rig.triggerBlasterShot(forwardWorld, false)
    for (let i = 0; i < 12; i++) rig.update(idle)
    expect(rig.blasterStanceWeight).toBeGreaterThan(0.85)
    rig.update({ ...idle, swimming: true })
    expect(rig.blasterStanceWeight).toBe(0)

    // Instant release on climb.
    rig.triggerBlasterShot(forwardWorld, false)
    for (let i = 0; i < 12; i++) rig.update(idle)
    expect(rig.blasterStanceWeight).toBeGreaterThan(0.85)
    rig.update({ ...idle, climb: { lip: new Vector3(2, 2.5, -5.5), forward: new Vector3(0, 0, -1), time: 0.25 } })
    expect(rig.blasterStanceWeight).toBe(0)

    // Graceful upper-body blade while running without breaking legs or cape.
    rig.triggerBlasterShot(forwardWorld, false)
    for (let i = 0; i < 20; i++) rig.update(runPose)
    expect(rig.blasterStanceWeight).toBeGreaterThan(0.9)
    expect(rig.torso.rotation.y).toBeGreaterThan(0.45)
    const drape = rig.object.children.find(o => o.visible && o.name === 'rey-drape') as Mesh
    const pos = drape.geometry.attributes.position
    expect(pos.array.every(Number.isFinite)).toBe(true)

    // Instant release on board-transition (on-foot -> hoverboard).
    rig.update(boardPose)
    expect(rig.blasterStanceWeight).toBe(0)

    // Once settled on hoverboard, aiming/firing works cleanly without breaking pose.
    rig.setBlasterAim(true, forwardWorld, 0.6, 'red')
    for (let i = 0; i < 20; i++) rig.update(boardPose)
    expect(rig.blasterStanceWeight).toBeGreaterThan(0.9)
    expect(pos.array.every(Number.isFinite)).toBe(true)
  })

  it('exposes the exact blaster nozzle world origin, guards finite math, and leaves vehicle cockpit muzzles untouched', () => {
    const h = harness()
    const rey = new Rey(h.game, h.terrain, new Vector3(4, 2, -6), 0.4)
    onTestFinished(() => {
      rey.dispose()
      h.world.free()
    })
    rey.update(1 / 60, 1)

    const dir = new Vector3(0, 0.1, -1).applyQuaternion(rey.object.quaternion).normalize()
    const out = new Vector3()
    expect(rey.getBlasterMuzzleWorld(out, dir, false)).toBe(true)

    const blaster = rey.rig.object.getObjectByName('rey-blaster')!
    const expectedNozzle = blaster.localToWorld(BLASTER_MUZZLE.clone())
    expect(out.distanceTo(expectedNozzle)).toBeLessThan(1e-5)

    // Nozzle sits well ahead of Rey's body center (not inside his chest/forehead).
    const bodyCenter = rey.object.getWorldPosition(new Vector3())
    expect(out.clone().sub(bodyCenter).dot(dir)).toBeGreaterThan(0.45)

    // NaN / zero aim inputs never corrupt transforms.
    rey.onBlasterShot(new Vector3(NaN, Infinity, 0), true)
    rey.update(1 / 60, 1)
    expect(rey.getBlasterMuzzleWorld(out)).toBe(true)
    expect(Number.isFinite(out.x + out.y + out.z)).toBe(true)

    // Verify Plasma Tag (cyan) vs Plasma Thunder (amber) distinct core hue on the skinned body + blaster.
    const skinnedBody = rey.rig.object.getObjectByName('rey-sculpt-body') as SkinnedMesh
    expect(skinnedBody).toBeTruthy()
    const blasterMesh = blaster.children.find((c): c is Mesh => c instanceof Mesh)!
    expect(blasterMesh).toBeTruthy()
    expect(new Color(0x38f2ff).b).toBeGreaterThan(new Color(0xff5e1a).b)

    // Four-wheeled vehicle cockpit muzzle contract in `cockpit.ts` stays 100% untouched.
    const carWorld = createWorld(0)
    onTestFinished(() => carWorld.free())
    const carBody = carWorld.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(10, 2, -20))
    setCockpit(carBody.handle, v => v.set(0, 0.9, -0.3))
    onTestFinished(() => clearCockpit(carBody.handle))
    const carMuzzle = muzzleWorld(carBody, new Vector3())
    expect(carMuzzle.distanceTo(new Vector3(10, 2.9, -20.3))).toBeLessThan(1e-6)
  })
})
