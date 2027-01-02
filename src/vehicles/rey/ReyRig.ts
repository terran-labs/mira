import * as T from 'three/webgpu'
import { riderContact, STRIKE } from '../../world/npcContact'
import { DUNE } from './suitColors'
import { WRIST_Y } from './launcher'
import { axialGrapple } from './axialGrapple'
import { GrapplePose } from './grapplePose'
import { retire } from '../../core/retire'
import { DEFAULT_SKIN, DEFAULT_TRIM } from '../../../shared/protocol'
import { SIGNATURE_TINTS } from '../tints'
import type { ReyDetail } from './detail'
import { REY_BOARD_WIDTH, boardWidthAt } from './boardContact'
import { ContactIK } from './contactIK'
import type { LedgeCatch } from './ledge'
import { ReyDrape } from './drape'
import { ReyHeadLook, type Bearing } from './headLook'
import { ReyMotion, type ReyMotionInput } from './motion'
import { pickReyEnergyHex, REY_SHOULDER_Y } from './params'
import { buildSculpt } from './sculpt'
import { Rebreather } from './rebreather'
import { SwimPose } from './swimPose'

export interface ReyPoseInput extends ReyMotionInput {
  readonly diving?: boolean
  readonly waterDepth?: number
  readonly grab?: number
  readonly sweep?: number
  readonly climb?: Pick<LedgeCatch, 'lip' | 'forward' | 'time'>
  /** Bearing in the rider frame, radians right and up from the eye line. */
  readonly look?: Bearing
  readonly camera?: T.Camera
  /** Live world-space wind vector (m/s) for natural cape cloth flutter and billow (#1672). */
  readonly wind?: Readonly<{ x: number; y: number; z: number }>
  readonly busy?: boolean
  /** Cabin choreography supplies its own cloth envelope and tail lift. */
  readonly transferring?: boolean
  readonly shield?: number
  readonly dt: number
  /**
   * A pose laid over the finished locomotion pose (the overhead glider, a vault, a wall run).
   * Called inside `update`, after every joint is posed and before the suit takes the joints
   * and the cape steps its cloth, so both see the body as it will be drawn.
   */
  readonly overlay?: () => void
  /** Horizontal ground speed (m/s). */
  readonly speed: number
  /** Signed forward speed along Rey's facing (m/s). */
  readonly forwardSpeed: number
  /** Signed lateral strafe/carve speed (m/s). */
  readonly lateralSpeed: number
  /** Vertical speed (m/s). */
  readonly verticalSpeed: number
  /** Steering / carving input (-1 left to +1 right). */
  readonly steer: number
  /** True when grounded on terrain or hovering on board over ground/water. */
  readonly grounded: boolean
  /** Hoverboard deploy blend (0 on foot .. 1 full hoverboard stance). */
  readonly boardBlend: number
  /** Board carving roll angle (radians). */
  readonly bankRad: number
  /** Precipice squirrel-suit glide blend (0..1). */
  readonly glideBlend: number
  /** True when towed by energy grapple (wakeboarding / aerial tow). */
  readonly towed: boolean
  /** Landing/ollie vertical crouch pulse (0..1). */
  readonly crouch: number
}

function pulse(time: number, start: number, hold: number, end: number) {
  return T.MathUtils.smoothstep(time, start, hold) * (1 - T.MathUtils.smoothstep(time, end - .53, end))
}

function joint(parent: T.Object3D, name: string, x: number, y: number, z: number): T.Group {
  const node = new T.Group()
  node.name = name
  node.position.set(x, y, z)
  parent.add(node)
  return node
}

function leg(parent: T.Group, side: -1 | 1) {
  const hip = joint(parent, 'rey-hip', side * 0.115, -0.05, 0)
  const knee = joint(hip, 'rey-knee', 0, -0.38, 0)
  const ankle = joint(knee, 'rey-ankle', 0, -0.36, 0)
  return { hip, knee, ankle }
}

function arm(parent: T.Group, side: -1 | 1) {
  const shoulder = joint(parent, 'rey-shoulder', side * 0.23, REY_SHOULDER_Y, 0.005)
  const elbow = joint(shoulder, 'rey-elbow', 0, -0.26, 0)
  const wrist = joint(elbow, 'rey-wrist', 0, WRIST_Y, 0)
  return { shoulder, elbow, wrist }
}

/** One skeleton and contact history survive changes in distance and camera. */
export class ReyRig {
  readonly object = new T.Group()
  readonly boardAnchor = joint(this.object, 'rey-board-anchor', 0, -0.88, 0)
  readonly pelvis = joint(this.object, 'rey-pelvis', 0, -0.02, 0)
  readonly torso = joint(this.pelvis, 'rey-torso', 0, 0.08, 0)
  readonly chestLight = joint(this.torso, 'rey-chest-light', 0, 0, 0)
  readonly head = joint(this.torso, 'rey-head', 0, 0.52, 0.005)
  readonly leftLeg = leg(this.pelvis, -1)
  readonly rightLeg = leg(this.pelvis, 1)
  readonly leftArm = arm(this.torso, -1)
  readonly rightArm = arm(this.torso, 1)
  private readonly launcher = axialGrapple(this.rightArm.wrist, this.pelvis)
  private equipped = false
  private holding = false
  private canBrace = false
  private readonly grapple = new GrapplePose()
  private readonly aim = new T.Vector3()
  private readonly offset = new T.Vector3()
  readonly transferJoints = [this.pelvis, this.torso, this.head,
    this.leftLeg.hip, this.leftLeg.knee, this.leftLeg.ankle,
    this.rightLeg.hip, this.rightLeg.knee, this.rightLeg.ankle,
    this.leftArm.shoulder, this.leftArm.elbow, this.leftArm.wrist,
    this.rightArm.shoulder, this.rightArm.elbow, this.rightArm.wrist]

  readonly rebreather = new Rebreather(this.pelvis)
  readonly swimPose = new SwimPose()
  private readonly motion = new ReyMotion()
  private braced = false
  private release?: { age: number; angles: T.Quaternion[]; hips: T.Vector3; eye: T.Vector3 }
  private readonly ik = new ContactIK()
  private readonly contact = new T.Vector3()
  private readonly pole = new T.Vector3()
  private readonly upper = new T.Quaternion()
  private readonly lower = new T.Quaternion()
  private readonly frame = new T.Quaternion()
  private readonly turnHand = new T.Quaternion()
  private readonly views: { sculpt: ReturnType<typeof buildSculpt>; drape?: ReyDrape }[]
  private level: ReyDetail = 0
  private lastPose?: ReyPoseInput
  private grip = 0
  /** What each hand holds outside the pose, set by `setGrip`. */
  private gripLeft = 0
  private gripRight = 0
  /** The cape's own inputs from the last `update`, kept for `flushPose`. */
  private lastFlick = 0
  private blinkTime = 2.8
  private lookTime = 0
  readonly rideEye = new T.Vector3()
  readonly headLook = new ReyHeadLook()
  private gaze = 0
  private elevation = 0
  private turn = 0
  private nod = 0
  private curiosity = 0
  private calm = 0
  private flick = 0
  private check = 0
  private back = 0
  private light = 0
  private blink = 0
  private transferGather = 0
  private transferTail = 0
  private transferLift = 0
  private readonly transferPose: {
    transferring: boolean
    dt: number; speed: number; forwardSpeed: number; lateralSpeed: number; verticalSpeed: number
    steer: number; grounded: boolean; boardBlend: number; bankRad: number; glideBlend: number
    towed: boolean; crouch: number; reset: boolean
    wind?: Readonly<{ x: number; y: number; z: number }>
  } = {
    transferring: true,
    dt: 0, speed: 0, forwardSpeed: 0, lateralSpeed: 0, verticalSpeed: 0,
    steer: 0, grounded: true, boardBlend: 0, bankRad: 0, glideBlend: 0,
    towed: false, crouch: 0, reset: true,
  }

  constructor() {
    this.object.name = 'rey-rig'
    this.head.userData.hideInRide = true
    this.views = ([0, 1, 2] as const).map(level => {
      const sculpt = buildSculpt(this, level)
      // At silhouette distance the sculpt carries its own cape, tail and deck.
      const drape = level === 2 ? undefined : new ReyDrape(this, level)
      this.object.add(sculpt.object)
      if (drape) {
        this.object.add(drape.object)
        drape.object.visible = level === 0
      }
      sculpt.setVisible(level === 0)
      return { sculpt, drape }
    })
    this.views[0].sculpt.update()
  }

  /** Boots that have come down so far, for the footstep sound (#883). */
  get footfalls(): number { return this.motion.footfalls }
  /** Where the newest of them landed, for the print it leaves (#887). */
  get footfall(): ReyMotion['footfall'] { return this.motion.footfall }

  recordLanding(side: -1 | 1, point: T.Vector3, facing: T.Vector3): void {
    this.motion.recordLanding(side, point, facing)
  }

  get detail(): ReyDetail {
    return this.level
  }

  setDetail(next: ReyDetail): void {
    if (next === this.level) return
    const previousDrape = this.views[this.level].drape
    this.show(this.level, false)
    this.level = next
    this.show(next, true)
    this.seatLauncher(this.equipped)
    // A distance change can arrive after the pose update on the same frame.
    const { sculpt, drape } = this.views[next]
    this.skin(sculpt, this.lastPose?.boardBlend)
    if (this.lastPose && drape) {
      if (previousDrape) drape.copyMotionFrom(previousDrape)
      drape.update({ ...this.lastPose, dt: 0, reset: !previousDrape }, this.transferGather, this.transferTail, this.transferLift, 0, 0, this.flick)
    }
  }

  private show(index: number, visible: boolean): void {
    const { sculpt, drape } = this.views[index]
    if (index === 0) this.rebreather.object.visible = visible
    sculpt.setVisible(visible)
    if (drape) drape.object.visible = visible
  }

  /** Warm all layouts under the loading cover, including otherwise hidden remote levels. */
  drawCoveredParts(draw: () => void): void {
    const wasVisible = this.head.visible
    const armed = this.launcher.barrel.visible
    this.launcher.barrel.visible = true
    try {
      this.head.visible = true
      for (let i = 0; i < this.views.length; i++) this.show(i, true)
      draw()
    } finally {
      this.launcher.barrel.visible = armed
      this.head.visible = wasVisible
      for (let i = 0; i < this.views.length; i++) this.show(i, i === this.level)
    }
  }

  setColors(body: string, accent: string, trim?: string, skin = DEFAULT_SKIN): string {
    // Factory paint keeps the linen suit. Skin follows the player even during paint transitions.
    const omega = SIGNATURE_TINTS.omega
    const standard = (body === '#1768b4' && accent === '#49e6ff')
      || (body === omega.body && accent === omega.accent)
    const armor = standard ? `#${DUNE.ceramic.toString(16)}` : body
    const boot = !trim || trim === DEFAULT_TRIM ? `#${DUNE.metal.toString(16)}` : trim
    for (const { sculpt, drape } of this.views) {
      sculpt.setColors(armor, skin, boot)
      drape?.setColors(armor, skin, boot)
    }
    const energy = pickReyEnergyHex(accent, trim === undefined ? [body] : [body, trim])
    this.launcher.shell.color.set(armor)
    this.launcher.core.color.set(energy)
    this.launcher.core.emissive.set(energy)
    this.rebreather.light.color.set(energy)
    this.rebreather.light.emissive.set(energy)
    return energy
  }

  setFlashlight(strength: number): void {
    for (const { sculpt } of this.views) sculpt.setFlashlight(strength)
  }

  setCollarLight(value: number): void {
    const strength = Number.isFinite(value) ? T.MathUtils.clamp(value, 0, 1) : 0
    if (strength === this.light) return
    this.light = strength
    for (const { sculpt } of this.views) sculpt.setCollarLight(strength)
  }

  /** A switch can happen halfway through a blink. Carry the clock and
   * actual eye pose across the cache boundary at the seat. */
  copyExpression(source: ReyRig): void {
    this.blinkTime = source.blinkTime
    this.lookTime = source.lookTime
    this.gaze = source.gaze
    this.blink = source.blink
    this.elevation = source.elevation
    this.skin(this.views[this.level].sculpt, 0)
  }

  /** Hand the joints, the eyes and both hands' curl to the drawn skin. */
  private skin(sculpt: ReturnType<typeof buildSculpt>, boardBlend = 0): void {
    sculpt.update(boardBlend, this.blink, this.gaze, Math.max(this.grip, this.gripLeft), this.elevation, Math.max(this.grip, this.gripRight),
      this.holding, this.holding ? this.grapple.supportGrip : 0)
  }

  /**
   * Close each hand round what it holds: 0 open, 1 shut tight. The value stays until it is
   * set again, so whoever closes a hand opens it too. Seen at the next `update` or `flushPose`.
   */
  setGrip(left: number, right: number): void {
    this.gripLeft = Number.isFinite(left) ? T.MathUtils.clamp(left, 0, 1) : 0
    this.gripRight = Number.isFinite(right) ? T.MathUtils.clamp(right, 0, 1) : 0
  }

  /**
   * Publish a pose laid over the skeleton after `update`.
   *
   * `update` hands the joints to the drawn skin and drapes the cape before it returns, so a
   * pose changed afterwards would move the head and leave the suit behind. This hands the
   * joints over once more and lays the cape against the limbs where they now are. No clock
   * advances and the cloth is not reseeded: it keeps the shape and speed it had. A pose that
   * is known when `update` runs belongs in `overlay` instead, where the cloth is simulated
   * against it.
   */
  flushPose(): void {
    const { sculpt, drape } = this.views[this.level]
    const p = this.lastPose
    this.skin(sculpt, p && Number.isFinite(p.boardBlend) ? p.boardBlend : 0)
    if (!p || !drape || !drape.object.visible) return
    drape.update({ ...p, dt: 0, reset: false }, this.transferGather, this.transferTail, this.transferLift, 0, 0, this.lastFlick)
  }

  private expression(dt: number, steer: number, p?: ReyPoseInput, seated?: ReyHeadLook): void {
    const step = Number.isFinite(dt) ? T.MathUtils.clamp(dt, 0, .1) : 0
    this.lookTime += step
    this.blinkTime -= step
    if (this.blinkTime < -.21) this.blinkTime = 3.3 + 1.4 * Math.sin(this.lookTime * 1.7)
    // Close quickly, linger at the seam, then let the upper lid lift more slowly.
    const t = -this.blinkTime
    this.blink = T.MathUtils.smoothstep(t, 0, .073) * (1 - T.MathUtils.smoothstep(t, .093, .21))
    const glance = Math.sin(this.lookTime * 1.6)
    const { clamp, lerp, smoothstep } = T.MathUtils
    // Glide eases asymptotically to zero after landing.
    const free = p && !p.towed && !p.swimming && p.glideBlend < .02
    const look = free && p.look && Number.isFinite(p.look.right + p.look.up) ? p.look : undefined
    const social = free && p ? Math.max(clamp(p.hearth ?? 0, 0, 1), clamp(p.greet ?? 0, 0, 1)) : 0
    const hearth = free && p ? clamp(p.hearth ?? 0, 0, 1) : 0
    this.blink = Math.max(this.blink, hearth * (.18 + .06 * Math.sin(this.lookTime * 1.6)))
    const idle = free && !p.boardActive && !p.boardBlend && p.grounded && !p.busy &&
      !p.waving && !p.crouch && social < .05 && p.speed < .14 && Math.abs(steer) < .05
    if (p?.reset || !p) {
      this.calm = this.flick = this.check = this.back = 0
      this.turn = this.nod = this.curiosity = 0
    }
    // Let a little quiet accumulate before each gesture. The arm and tail
    // keep their own release so a step can interrupt even the peak pose.
    this.calm = idle ? (this.calm + step) % 18.7 : 0
    const tracking = p?.camera?.isCamera ? this.headLook : seated
    if (p?.camera?.isCamera) {
      this.headLook.update(step, this.object, p.camera, p.look, p.towed ? p.towDirection : undefined, !!idle)
    }
    const tIdle = tracking ? 0 : this.calm
    const release = 1 - Math.exp(-17 * step)
    this.flick = lerp(this.flick, pulse(this.calm, 2.6, 2.9, 3.8) * Math.sin((this.calm - 2.6) * 7.4), release)
    this.back = lerp(this.back, look || social > .05 ? 0 : pulse(tIdle, 7.1, 7.75, 8.9), release)
    this.check = lerp(this.check, look || social > .05 ? 0 : pulse(tIdle, 13.3, 13.86, 15.35), release)

    const target = Number.isFinite(steer) && Math.abs(steer) > .05 ? steer
      : Math.sign(glance) * .45 * T.MathUtils.smoothstep(Math.abs(glance), .86, .95)
    const interest = look && p && Number.isFinite(p.speed)
      ? (p.waving || social > .05 ? 1 : .87 * (1 - smoothstep(p.speed, 1, 7))) : 0
    const right = clamp(look?.right ?? 0, -1.2, 1.2)
    const up = clamp(look?.up ?? 0, -.7, .55)
    // The first stage leads the neck. A small, brief glance breaks a fixed stare.
    const dart = idle && !p.look ? .07 * Math.sign(glance) * smoothstep(Math.abs(glance), .97, 1) : 0
    const eyes = tracking ? clamp(tracking.eyes + dart, -1, 1) : clamp(lerp(target, right * 1.6, interest) + this.back - .55 * this.check, -1, 1)
    const high = tracking ? tracking.elevation : clamp(up * 2 * interest - this.check, -1, 1)
    this.gaze = tracking ? eyes : lerp(this.gaze, eyes, release)
    this.elevation = tracking ? high : lerp(this.elevation, high, release)
    if (Math.abs(eyes - this.gaze) < .001) this.gaze = eyes
    if (Math.abs(high - this.elevation) < .001) this.elevation = high
    if (!p) return

    // Eyes arrive before the head. Split the long look over the shoulder
    // between chest and neck, leaving the pelvis and planted feet alone.
    const follow = 1 - Math.exp(-(social > .05 ? 8.5 : 6) * step)
    const headTrack = social > .05 ? .88 : .76
    const nodTrack = social > .05 ? .85 : .75
    this.curiosity = lerp(this.curiosity, interest, follow)
    this.turn = lerp(this.turn, -right * headTrack * interest, follow)
    this.nod = lerp(this.nod, up * nodTrack * interest, follow)
    const check = this.check
    const hang = free && !p.busy && !p.waving && hearth < .05 && Number.isFinite(p.boardBlend + p.speed)
      ? (1 - p.boardBlend) * (1 - smoothstep(p.speed, 0, 2)) : 0
    this.leftArm.wrist.rotation.set(.15 * check - .28 * hang - .42 * hearth, -.46 * check + .21 * hang - .18 * hearth, -.18 * check + .11 * hang)
    this.rightArm.wrist.rotation.set(-.31 * hang - .42 * hearth, -.25 * hang + .18 * hearth, -.11 * hang)
    if (tracking) {
      tracking.followChest(this.torso, p.boardBlend)
      return
    }
    if (!free) return
    this.torso.rotation.y -= .38 * this.back - (social > .05 ? -right * .16 * social : 0)
    // A sideways board stance already turns the rider beneath the head.
    const straight = -this.pelvis.rotation.y - this.torso.rotation.y
    this.head.rotation.y = lerp(this.head.rotation.y, straight, this.curiosity) + this.turn - .93 * this.back + .29 * check
    this.head.rotation.x += this.nod - .46 * check + .1 * this.back
    this.head.rotation.z += -.16 * this.turn + .12 * this.back - .09 * check
    this.leftArm.shoulder.rotation.x += .84 * check
    this.leftArm.shoulder.rotation.z -= .32 * check
    this.leftArm.elbow.rotation.x += 1.58 * check
    this.leftArm.elbow.rotation.z += .84 * check
  }

  // Solve to the cuff, then orient the palm independently of the bend of
  // the elbow. The offset from the cuff to the three pads is about 10 cm.
  private plant(arm: ReyRig['leftArm'], weight: number) {
    const { shoulder, elbow, wrist } = arm
    this.upper.copy(shoulder.quaternion)
    this.lower.copy(elbow.quaternion)
    this.ik.solve(shoulder, elbow, this.contact, this.pole, -wrist.position.y)
    elbow.getWorldQuaternion(this.frame).invert().multiply(this.turnHand)
    wrist.quaternion.slerp(this.frame, weight)
    shoulder.quaternion.slerp(this.upper, 1 - weight)
    elbow.quaternion.slerp(this.lower, 1 - weight)
  }

  private palms({ lip, forward: f, time }: NonNullable<ReyPoseInput['climb']>) {
    for (const side of [-1, 1]) {
      const weight = T.MathUtils.smoothstep(time, 0, .14) *
        (1 - T.MathUtils.smoothstep(time, .994 + side * .07, 1.20 + side * .07))
      if (!weight) continue
      this.contact.copy(lip).addScaledVector(f, .012)
      this.contact.x -= .23 * f.z * side
      this.contact.z += .23 * f.x * side
      this.contact.y += .03
      this.turnHand.setFromAxisAngle(this.pole.set(0, -1, 0), Math.atan2(f.x, -f.z))
        .multiply(this.frame.setFromAxisAngle(this.pole.set(1, 0, 0), 1.51))
      const arm = side < 0 ? this.leftArm : this.rightArm
      if (time < .14) {
        // Lead with the fingers. Interpolating the joint rotations alone
        // sweeps the wrist through the wall on its way to the top.
        this.contact.lerp(arm.wrist.getWorldPosition(this.pole), 1 - weight)
        this.contact.y += .072 * Math.sin(Math.PI * weight)
        this.turnHand.slerp(arm.wrist.getWorldQuaternion(this.frame), 1 - weight)
      }
      // Keep both elbows outside the wall as the chest rolls over the edge.
      this.pole.set(-f.z * side * .84 - f.x, -.32, f.x * side * .84 - f.z)
        .applyQuaternion(this.torso.getWorldQuaternion(this.frame).invert())
      this.plant(arm, time < .14 ? 1 : weight)
    }
  }

  private seatLauncher(on: boolean): void {
    const p = this.lastPose
    const { barrel, dock, palm } = this.launcher
    const overhead = p?.glider ? p.glider.swing > 0 : (p?.glideBlend ?? 0) > 0
    const busy = p?.climb || p?.waving || p?.greet || p?.hearth || p?.transferring || riderContact(this.object)
    barrel.visible = on && this.level !== 2 && !busy
    this.canBrace = this.level !== 2 && !busy && !overhead
    this.holding = on && this.canBrace
    const socket = overhead ? dock : palm
    if (barrel.parent !== socket) socket.add(barrel)
  }

  setGrappleEquipped(on: boolean): void {
    this.equipped = on
    const previous = this.holding
    this.seatLauncher(on)
    if (previous !== this.holding) this.skin(this.views[this.level].sculpt, this.lastPose?.boardBlend)
  }

  /** Cord force in multiples of the effective weight. An airborne hook carries no load. */
  setGrappleLoad(load: number): void {
    this.grapple.load = Number.isFinite(load) ? Math.max(0, load) : 0
  }

  /** Solve after interpolation so the cord starts on the lit face even during a carve. */
  getGrappleMuzzleWorld(out: T.Vector3, target?: T.Vector3): T.Vector3 {
    if (target && Number.isFinite(target.x + target.y + target.z)) {
      // A live cord also equips a remote player. Neither a cord nor an
      // aim query can steal the hand from the overhead rail or a greeting.
      this.seatLauncher(true)
      if (!this.holding) return this.launcher.muzzle.getWorldPosition(out)
      this.grapple.solve(this, target)
      // Bungee solves after the locomotion update. Publish those same
      // joints to the skinned glove before the renderer samples it.
      this.skin(this.views[this.level].sculpt, this.lastPose?.boardBlend)
    }
    return this.launcher.muzzle.getWorldPosition(out)
  }

  private edgeGrab(weight: number) {
    // The left palm cups the toe edge between the boots. The right arm
    // still follows the tow line as the chest folds into the grab.
    const deck = this.boardAnchor
    deck.localToWorld(this.contact.set(-boardWidthAt(.105, REY_BOARD_WIDTH) + .042, .032, .09))
    deck.getWorldQuaternion(this.turnHand).multiply(this.frame.set(-.5, -.5, -.5, .5))
    this.pole.set(-1, .15, -.55).applyQuaternion(this.torso.getWorldQuaternion(this.frame).invert())
    this.plant(this.leftArm, weight)
    this.grip = weight * .86
  }

  update(p: ReyPoseInput): void {
    // Release physics immediately, including on obstruction. Carry the
    // outgoing pose for a fraction of a second on an interrupted pull.
    if (p.reset || p.climb) this.release = undefined
    else if (this.braced) {
      this.release = { age: 0, angles: this.transferJoints.map(j => j.quaternion.clone()),
        hips: this.pelvis.position.clone(), eye: this.rideEye.clone() }
    }
    this.braced = !!p.climb && p.climb.time < 1.4
    this.head.rotation.order = 'XYZ'
    this.lastPose = p
    this.seatLauncher(this.equipped)
    const greeting = riderContact(this.object)
    this.motion.update(p, this, greeting)
    const { sculpt, drape } = this.views[this.level]
    const boardBlend = Number.isFinite(p.boardBlend) ? p.boardBlend : 0
    this.grip = 0
    this.swimPose.apply(p, this)
    // Keep the camera on the locomotion pose, before the cosmetic offsets.
    this.rideEye.set(0, .255, -.14)
      .applyQuaternion(this.head.quaternion).add(this.head.position)
      .applyQuaternion(this.torso.quaternion).add(this.torso.position)
      .applyQuaternion(this.pelvis.quaternion).add(this.pelvis.position)
    this.expression(p.dt, p.steer, p)
    if (this.holding) {
      // A relaxed carry clears the recovering thigh on the backswing.
      this.rightArm.wrist.rotation.y += 1.52
      this.rightArm.wrist.rotation.x += .26
    }
    let clapFlick = 0
    if (greeting && greeting.partner) {
      this.pelvis.position.y += greeting.hop
      // Give the contact choreography the final word over the neck.
      if (p.camera?.isCamera) this.headLook.apply(this.head, this.torso, this.pelvis, greeting.nod)
      else this.head.rotation.x -= greeting.nod
      const n = greeting.meetNormal
      // The sculpt's palm pad is 27 mm down the cuff and 29 mm forward.
      this.turnHand.setFromAxisAngle(this.pole.set(0, 1, 0), Math.atan2(-n.x, -n.z))
        .multiply(this.frame.set(0, 0, 1, 0))
      this.contact.copy(greeting.meetPoint).addScaledVector(n, -.029 - greeting.pullback)
      this.contact.y -= .027
      this.pole.set(1, -.6, .35)
      this.plant(this.rightArm, greeting.weight)
      const hug = greeting.hug
      if (hug) {
        this.object.getWorldQuaternion(this.frame).invert()
        this.pelvis.position.add(this.offset.copy(greeting.embrace).applyQuaternion(this.frame))
        this.head.rotation.z -= .19 * hug
        this.head.rotation.y = T.MathUtils.lerp(this.head.rotation.y, -.62, hug)
        this.blink = Math.max(this.blink, .23 * hug)
        const swing = Math.sin((greeting.elapsed - 1.3) * 5)
        const up = greeting.lift / .42
        for (let side = -1; side <= 1; side += 2) {
          const leg = side < 0 ? this.leftLeg : this.rightLeg
          leg.hip.rotation.x -= up * (.11 + side * .08 * swing)
          leg.knee.rotation.x -= up * (.32 + side * .14 * swing)
          leg.ankle.rotation.x -= up * .29
          const arm = side < 0 ? this.leftArm : this.rightArm
          this.contact.copy(greeting.rider).add(greeting.embrace).addScaledVector(n, .34)
          this.contact.x -= side * n.z * .49
          this.contact.z += side * n.x * .49
          this.contact.y += .43 + .04 * side
          this.pole.set(side, .64, .2)
          this.turnHand.setFromAxisAngle(this.aim.set(0, 1, 0), Math.atan2(-n.x, -n.z) + side * .85)
          this.plant(arm, hug)
        }
      }
      const impact = (greeting.elapsed - STRIKE) * 10
      if (!greeting.skipHighFive && impact > 0) clapFlick = .65 * Math.sin(impact * 2) * Math.exp(-impact)
    } else if (p.climb) this.palms(p.climb)
    else if (p.grab && Number.isFinite(p.grab)) this.edgeGrab(T.MathUtils.clamp(p.grab, 0, 1))
    if (this.release) {
      const drop = this.release
      drop.age += Number.isFinite(p.dt) ? Math.max(0, p.dt) : 0
      const w = 1 - T.MathUtils.smoothstep(drop.age, 0, .16)
      this.pelvis.position.lerp(drop.hips, w)
      this.rideEye.lerp(drop.eye, w)
      this.transferJoints.forEach((joint, i) => joint.quaternion.slerp(drop.angles[i], w))
      if (!w) this.release = undefined
    }
    this.grapple.advance(this, p, this.canBrace)
    p.overlay?.()
    const grip = this.rebreather.update(p, this)
    if (grip) {
      const unit = this.rebreather.object
      unit.localToWorld(this.contact.set(-.082, -.032, -.012))
      unit.getWorldQuaternion(this.turnHand)
      this.pole.set(-1, -.65, .2)
      this.plant(this.leftArm, grip)
      this.gripLeft = Math.max(this.gripLeft, .8 * grip)
    }
    if (p.camera?.isCamera && !greeting?.partner) this.headLook.apply(this.head, this.torso, this.pelvis)
    this.setCollarLight(p.shield ?? 0)
    this.skin(sculpt, boardBlend)
    if (this.transferGather > 0 || this.transferTail !== 0 || this.transferLift > 0) {
      // Ease the cloth and tail back to their live shapes after an interrupted exit.
      const dt = Number.isFinite(p.dt) && p.dt > 0 ? p.dt : 0
      const decay = Math.exp(-10 * dt)
      this.transferGather *= decay
      this.transferTail *= decay
      this.transferLift *= decay
      if (this.transferGather < .005) this.transferGather = 0
      if (this.transferLift < .005) this.transferLift = 0
      if (Math.abs(this.transferTail) < .005) this.transferTail = 0
    }
    this.lastFlick = this.flick + clapFlick
    drape?.update(p, this.transferGather, this.transferTail, this.transferLift, 0, 0, this.lastFlick)
  }

  /** Transfers pose the joints directly while vehicle physics stays in the active slot. */
  syncPose(
    dt: number, gather = 0, tailDeflection = 0, gaze: number | ReyHeadLook = 0, grip = 0, tailLift = 0, seat = 0, flight = 0,
    wind?: Readonly<{ x: number; y: number; z: number }>,
  ): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
    const safeGather = Number.isFinite(gather) ? Math.max(0, Math.min(1, gather)) : 0
    const safeTail = Number.isFinite(tailDeflection) ? Math.max(-1.5, Math.min(1.5, tailDeflection)) : 0
    const { sculpt, drape } = this.views[this.level]
    this.leftArm.shoulder.position.y = this.rightArm.shoulder.position.y = REY_SHOULDER_Y
    if (typeof gaze === 'number') this.expression(safeDt, gaze)
    else this.expression(safeDt, 0, undefined, gaze)
    this.grip = Number.isFinite(grip) ? T.MathUtils.clamp(grip, 0, 1) : 0
    sculpt.update(0, this.blink, this.gaze, this.grip, this.elevation)
    this.transferGather = safeGather
    this.transferTail = safeTail
    this.transferLift = Number.isFinite(tailLift) ? T.MathUtils.clamp(tailLift, 0, 2) : 0
    this.launcher.barrel.visible = this.holding = this.equipped = false
    this.transferPose.dt = safeDt
    this.transferPose.reset = safeDt === 0
    this.transferPose.wind = wind
    if (drape) {
      // The folded cape and coiled tail are below the rim in the distant seat.
      drape.object.visible = this.level === 0 || seat < 1
      if (drape.object.visible) drape.update(this.transferPose, safeGather, safeTail, this.transferLift, seat, flight)
    }
  }

  get triangles(): number {
    let count = 0
    this.object.traverseVisible(child => {
      if (child instanceof T.Mesh) {
        const g = child.geometry
        count += Math.min(g.drawRange.count, g.index?.count ?? g.getAttribute('position').count) / 3
      }
    })
    return count
  }

  dispose(): void {
    this.lastPose = undefined
    this.rebreather.dispose()
    this.launcher.barrel.traverse(part => {
      if (part instanceof T.Mesh) { part.geometry.dispose(); part.material.dispose() }
    })
    for (const { sculpt, drape } of this.views) {
      drape?.dispose()
      sculpt.dispose()
    }
    this.object.removeFromParent()
    retire(this.object)
  }
}
