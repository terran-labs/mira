/**
 * Rey's hoverboard held overhead as a makeshift glider (#1753).
 *
 * Three parts:
 *   1. `stepGliderDeploy`: when the board goes overhead and when it comes back down.
 *   2. `gliderFlight.ts`: lift, energy, steering and the automatic round-out.
 *   3. `GliderPose`: swings the board from under the boots to over the head, turns it across
 *      the direction of travel like a small wing and puts both hands on its trailing rail.
 *
 * The first two are pure numbers. All of it acts through accelerations and joint angles: the
 * body is never placed or turned by hand (root rule 3).
 */
import * as T from 'three/webgpu'
import { FLIGHT } from './gliderFlight'
import { criticalEase } from '../damp'
import { REY_BOARD_WIDTH, REY_BOARD_LENGTH, REY_BOARD_Y, boardWidthAt } from './boardContact'
import { ContactIK } from './contactIK'

/** The board opens above this height while falling faster than `GLIDER_MIN_SINK` (m, m/s). */
export const GLIDER_MIN_CLEARANCE = 2.2
export const GLIDER_MIN_SINK = 1.2
/** Seconds for the board to swing overhead. */
export const GLIDER_SWING = 0.22
export const GLIDER_FLARE_HEIGHT = FLIGHT.flareHeight
export const GLIDER_TOUCHDOWN_SINK = FLIGHT.touchdownSink
export const GLIDER_FOOT_HANDOFF = FLIGHT.footHandoff
export const GLIDER_BOARD_HANDOFF = FLIGHT.boardHandoff
/**
 * The held board is turned a quarter about its own up axis, so its length lies across the
 * direction of travel (the owner, 31 December 2026: "perpendicular to his direction of travel
 * rather than parallel so it looks a little bit like a tiny parachute wing"). Its right rail
 * leads and its left rail trails.
 */
export const GLIDER_WING_YAW = Math.PI / 2
/** Each hand holds the trailing rail this far from the middle of the span: outside the shoulders (m). */
export const GLIDER_GRIP_SPAN = 0.24

const clamp = (v: number, lo: number, hi: number) => v < lo ? lo : v > hi ? hi : v
const mix = (a: number, b: number, t: number) => a + (b - a) * t
const smooth = (t: number) => { const u = clamp(t, 0, 1); return u * u * (3 - 2 * u) }

export interface GliderDeployState {
  open: boolean
  /** Opened by the fall itself, not by a held key. Stays open until landing or a tap. */
  auto: boolean
  /** The board key was pressed in the air: stay open without holding jump. */
  latch: boolean
  /** Let go on purpose in this fall: it stays down for the dive until a key asks again. */
  dropped: boolean
  /** The board toggle on the last step. Null before the first: a board already on is no press. */
  special: boolean | null
}

export const newGliderDeployState = (): GliderDeployState => ({ open: false, auto: false, latch: false, dropped: false, special: null })

export interface GliderDeployInput {
  /** False on the ground, on a rail, towed, climbing, in liquid, upside down or switched off. */
  eligible: boolean
  /** Height of the boots above ground or liquid, m. */
  altitude: number
  vy: number
  jumpHeld: boolean
  /** The board toggle as it stands this step. */
  special: boolean
  /** A winch tow can start on level ground. A rising release needs no fall first. */
  tow?: boolean
  upswing?: boolean
  /** Forward stick, for the on-foot leap. */
  forward: number
}

/**
 * Decide whether the board is overhead this step.
 *
 * Held jump opens it above `GLIDER_MIN_CLEARANCE` once falling, and letting go drops it for a
 * dive. Pressing the board key in the air latches it open without a held key. On foot it also
 * opens by itself on a long fall or a forward leap from height, as the old precipice glide did,
 * and then stays open until the ground unless jump is tapped. A board let go of stays down for
 * the rest of that fall unless a key asks again. It closes at the handoff height, lower on foot
 * than onto a live board.
 */
export function stepGliderDeploy(state: GliderDeployState, q: GliderDeployInput): boolean {
  const pressed = q.special && state.special === false
  const lifted = !q.special && state.special === true
  state.special = q.special
  if (!q.eligible || !Number.isFinite(q.altitude + q.vy)) {
    state.open = state.auto = state.latch = state.dropped = false
    return false
  }
  if (q.jumpHeld && (q.tow || q.upswing)) {
    state.open = true
    state.auto = state.dropped = false
    return true
  }
  if (pressed && q.altitude > GLIDER_MIN_CLEARANCE) state.latch = true
  if (lifted) state.latch = false
  const hold = q.jumpHeld || state.latch
  const handoff = q.special ? GLIDER_BOARD_HANDOFF : GLIDER_FOOT_HANDOFF
  if (state.open) {
    if (hold) state.auto = false
    if (q.altitude <= handoff) state.open = state.auto = false
    else if (!(hold || state.auto)) { state.open = false; state.dropped = true }
    return state.open
  }
  if (q.altitude <= Math.max(handoff, GLIDER_MIN_CLEARANCE)) return false
  if (hold && q.vy < -GLIDER_MIN_SINK) {
    state.open = true
    state.auto = false
  } else if (!state.dropped && !q.special && ((q.forward > 0.2 && q.altitude >= 4.5 && q.vy < -2.2) || (q.altitude >= 7.5 && q.vy < -6.8))) {
    // Trick flips on a live board use the same stick, so only a rider on foot gets this.
    state.open = state.auto = true
  }
  return state.open
}

/**
 * Rising air on the windward side of a slope, m/s. `pushX`/`pushZ` is the wind's push on the
 * rider and the normal is the ground's below. Fades out well above the ridge. Bounded.
 */
export function ridgeLift(
  pushX: number, pushZ: number, nx: number, nz: number, clearance: number, gravity: number,
): number {
  if (!Number.isFinite(pushX + pushZ + nx + nz + clearance + gravity) || !(gravity > 0)) return 0
  // Wind pushing into the face of the slope is deflected up it.
  const into = -(pushX * nx + pushZ * nz)
  const fade = clamp(1 - (clearance - 12) / 28, 0, 1)
  return clamp(into * 0.9, 0, 4) * Math.sqrt(gravity / 9.81) * fade
}

interface GliderArm { readonly shoulder: T.Group; readonly elbow: T.Group; readonly wrist: T.Group }
interface GliderLeg { readonly hip: T.Group; readonly knee: T.Group; readonly ankle: T.Group }

/** The joints the pose moves. `ReyRig` satisfies it. */
export interface GliderRig {
  readonly boardAnchor: T.Object3D
  readonly pelvis: T.Object3D
  readonly torso: T.Object3D
  readonly head: T.Object3D
  readonly leftLeg: GliderLeg
  readonly rightLeg: GliderLeg
  readonly leftArm: GliderArm
  readonly rightArm: GliderArm
}

/**
 * Where the cuff of the hand on `side` sits, in the board's own space. With the wing turned
 * (`GLIDER_WING_YAW`) the board's length runs from his left to his right and its left rail (-X)
 * is the trailing edge, so both hands hold that one rail, one each side of the middle.
 */
export function gliderGrip(side: -1 | 1, out: T.Vector3): T.Vector3 {
  const z = side * GLIDER_GRIP_SPAN, s = z / (REY_BOARD_LENGTH * 0.5)
  // The palm closes on the rail from behind and below, a hand's length under the edge.
  return out.set(-(boardWidthAt(s, REY_BOARD_WIDTH) + 0.022), -0.082, z)
}

/** Height of the held rails above the shoulders: arms long, elbows just unlocked (m). */
const GLIDER_REACH = 0.455
/** Angle of attack of the held board in the steady glide, radians. */
const TRIM_PITCH = 8 * Math.PI / 180
// Response times in seconds. The eyes lead, the legs finish the turn.
const FOLLOW = { look: .045, wing: .075, chest: .105, hips: .165, legs: .23, tuck: .11 }

/**
 * Carries the board overhead and holds it there.
 *
 * Run after the rig's own pose each frame. The board leaves the boots, swings round the
 * rider's right side, turns across the travel and settles over and a little ahead of the head,
 * leading edge up by the wing's pitch. Each hand is then solved onto the trailing rail with the
 * elbows out, fingers up the outside of the edge.
 */
export class GliderPose {
  private readonly ik = new ContactIK()
  private readonly target = new T.Vector3()
  private readonly pole = new T.Vector3()
  private readonly upper = new T.Quaternion()
  private readonly lower = new T.Quaternion()
  private readonly hand = new T.Quaternion()
  private readonly frame = new T.Quaternion()
  private readonly basis = new T.Matrix4()
  private readonly overhead = new T.Vector3()
  private readonly span = new T.Vector3()
  private readonly angles = new T.Euler()
  private readonly look = { x: 0, v: 0 }
  private readonly roll = { x: 0, v: 0 }
  private readonly chest = { x: 0, v: 0 }
  private readonly hips = { x: 0, v: 0 }
  private readonly legs = { x: 0, v: 0 }
  private readonly tuck = { x: 0, v: 0 }
  /** Eased 0 to 1: board under the boots to board overhead. */
  blend = 0

  reset(): void {
    this.blend = 0
    for (const state of [this.look, this.roll, this.chest, this.hips, this.legs, this.tuck]) state.x = state.v = 0
  }

  /** How firmly the hands hold the rails, 0 to 1. The fingers close as the palms arrive. */
  get grip(): number { return smooth((this.blend - 0.5) / 0.4) }

  /** Advance the swing. Returns the eased blend. */
  step(dt: number, open: boolean, bank = 0, turn = 0, pitch = 0): number {
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0
    // Reaches 95 per cent in `GLIDER_SWING`.
    this.blend += ((open ? 1 : 0) - this.blend) * (1 - Math.exp(-3 * step / GLIDER_SWING))
    if (Math.abs((open ? 1 : 0) - this.blend) < 0.004) this.blend = open ? 1 : 0
    if (this.blend > 0) {
      const bend = open ? clamp(turn, -1, 1) : 0
      criticalEase(this.look, bend, FOLLOW.look, step)
      criticalEase(this.roll, open ? bank : 0, FOLLOW.wing, step)
      criticalEase(this.chest, bend, FOLLOW.chest, step)
      criticalEase(this.hips, bend, FOLLOW.hips, step)
      criticalEase(this.legs, bend, FOLLOW.legs, step)
      criticalEase(this.tuck, open ? clamp(.55 * Math.abs(bend) + 2.5 * pitch, 0, 1) : 0, FOLLOW.tuck, step)
    }
    return this.blend
  }

  private rotate(joint: T.Object3D, weight: number, x: number, y: number, z: number): void {
    joint.quaternion.slerp(this.frame.setFromEuler(this.angles.set(x, y, z)), weight)
  }

  private hang(rig: GliderRig, weight: number): void {
    const chest = this.chest.x, hips = this.hips.x, legs = this.legs.x, tuck = this.tuck.x
    // The chest leads into the bank. The hips swing out, then unwind past
    // the shoulders as the wing levels. The gaze stays on the exit.
    const twist = .78 * hips - .42 * legs
    this.rotate(rig.pelvis, weight, -.22 + .35 * tuck, twist, .12 * hips)
    this.rotate(rig.torso, weight, -.09 - .23 * tuck, -twist - .26 * chest, -.12 * hips - .47 * this.roll.x)
    this.rotate(rig.head, weight, .24 - .12 * tuck, .26 * chest - .98 * this.look.x, .36 * this.roll.x)
    this.scissor(rig.leftLeg, -1, weight, tuck)
    this.scissor(rig.rightLeg, 1, weight, tuck)
  }

  private scissor(leg: GliderLeg, side: number, weight: number, tuck: number): void {
    // Draw the inside knee up while the outside boot sweeps back.
    const swing = side * this.legs.x
    const fold = tuck * (.75 + .25 * swing)
    this.rotate(leg.hip, weight, .12 + .94 * fold + .49 * swing, -.18 * this.legs.x, side * .13 - .29 * this.legs.x)
    this.rotate(leg.knee, weight, -.26 - 1.13 * fold - .25 * swing, 0, 0)
    this.rotate(leg.ankle, weight, -.38 + .38 * fold, -side * .1, 0)
  }

  /** Pose the board and both arms. `pitchRad` is the wing's pitch, nose up positive. */
  apply(rig: GliderRig, pitchRad: number): void {
    const e = smooth(this.blend / .9)
    if (e <= 0) return
    this.hang(rig, e)
    const anchor = rig.boardAnchor
    const arc = Math.sin(Math.PI * e)
    // Turn the wing across the path, then pitch, roll and yaw about the rail.
    anchor.rotation.set((TRIM_PITCH + (Number.isFinite(pitchRad) ? pitchRad : 0)) * e, GLIDER_WING_YAW * e, anchor.rotation.z * (1 - e) - 0.9 * arc)
    anchor.quaternion.premultiply(this.frame.setFromEuler(this.angles.set(0, -.36 * this.look.x * e, -.7 * this.roll.x * e)))

    // Position the rail by its midpoint. The higher grip sets the height
    // limit for BOTH hands. Keep the elbows unlocked even at maximum bank.
    const frame = anchor.parent
    const { leftArm, rightArm } = rig
    leftArm.shoulder.getWorldPosition(this.overhead)
    rightArm.shoulder.getWorldPosition(this.target)
    if (frame) {
      frame.worldToLocal(this.overhead)
      frame.worldToLocal(this.target)
    }
    this.overhead.add(this.target).multiplyScalar(.5)
    const halfShoulders = this.target.sub(this.overhead)
    const offset = this.span.set(0, 0, GLIDER_GRIP_SPAN).applyQuaternion(anchor.quaternion).sub(halfShoulders)
    const length = leftArm.elbow.position.length() + leftArm.wrist.position.length() - .003
    const ahead = .085
    const rise = Math.sqrt(Math.max(0, length ** 2 - offset.x ** 2 - (Math.abs(offset.z) + ahead) ** 2))
    this.overhead.y += Math.min(GLIDER_REACH, rise - Math.abs(offset.y))
    this.overhead.z -= ahead
    this.overhead.sub(gliderGrip(1, this.target).setZ(0).applyQuaternion(anchor.quaternion))
    // Round the right side of the body, never through it.
    anchor.position.set(this.overhead.x * e + 0.46 * arc, mix(REY_BOARD_Y, this.overhead.y, e), this.overhead.z * e - 0.12 * arc)
    const weight = smooth((this.blend - 0.35) / 0.55)
    if (weight <= 0) return
    anchor.updateWorldMatrix(true, false)
    rig.torso.updateWorldMatrix(true, false)
    this.plant(rig, rig.leftArm, -1, weight)
    this.plant(rig, rig.rightArm, 1, weight)
  }

  private plant(rig: GliderRig, arm: GliderArm, side: -1 | 1, weight: number): void {
    const { shoulder, elbow, wrist } = arm
    this.upper.copy(shoulder.quaternion)
    this.lower.copy(elbow.quaternion)
    rig.boardAnchor.localToWorld(gliderGrip(side, this.target))
    // Elbows out to the side and a little forward, in the torso's frame.
    this.pole.set(side, -0.2, -0.35)
    this.ik.solve(shoulder, elbow, this.target, this.pole, -wrist.position.y)
    // Fingers run up the outside of the trailing rail and the palm faces the board.
    // The hand's fingers lie along its own -Y and close toward its own -Z, which for both hands
    // is the board's +X: forward, into the wing.
    this.basis.set(
      0, 0, -1, 0,
      0, -1, 0, 0,
      -1, 0, 0, 0,
      0, 0, 0, 1,
    )
    rig.boardAnchor.getWorldQuaternion(this.hand).multiply(this.frame.setFromRotationMatrix(this.basis))
    elbow.getWorldQuaternion(this.frame).invert().multiply(this.hand)
    wrist.quaternion.slerp(this.frame, weight)
    shoulder.quaternion.slerp(this.upper, 1 - weight)
    elbow.quaternion.slerp(this.lower, 1 - weight)
  }
}
