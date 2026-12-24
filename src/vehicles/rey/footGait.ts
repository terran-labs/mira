import { Quaternion, Vector3 } from 'three/webgpu'
import { REY_REST_HEIGHT, reyBrakeReach, reyGaitLift, reyGaitStep, reyGatherTime, reyPivotAngle, reyPivotTime, reyStopFollow, reyWalkSpeed, reyRunAt } from './params'

export interface ReyGroundContact {
  readonly point: Vector3
  readonly normal: Vector3
}

export type ReyTerrainProbe = (x: number, z: number, referenceY: number, out: ReyGroundContact) => boolean

const contact = (): ReyGroundContact => ({ point: new Vector3(), normal: new Vector3(0, 1, 0) })
const smooth = (u: number) => u * u * (3 - 2 * u)
/** Horizontal distance that a planted boot can travel relative to the hip before toe-off. */
const SUPPORT_TRAVEL = 0.56
const TOE_OFF_BLEND_TRAVEL = 0.20
const UPHILL_SWING_REACH = 2.15
const MAX_UPHILL_HANDOFFS = 2
const TAU = Math.PI * 2
const yawBetween = (a: Vector3, b: Vector3) => Math.atan2(a.z * b.x - a.x * b.z, a.x * b.x + a.z * b.z)

/** Ease off the plant, cruise through the swing, and brake into touchdown. */
function walkingSwing(u: number, rise: number): number {
  const fall = 0.12
  const area = 1 - rise * (2 / 3) - fall * 0.5
  if (u < rise) return u * u * u / (3 * rise * rise * area)
  if (u > 1 - fall) return 1 - (1 - u) * (1 - u) / (2 * fall * area)
  return (u - rise * (2 / 3)) / area
}

export class ReyGaitFoot {
  readonly sole = contact()
  readonly facing = new Vector3(0, 0, -1)
  readonly takeoff = new Vector3()
  phase = 0
  takeoffPhase: number | undefined
  takeoffDistance = 0
  takeoffRear = 0
  takeoffFront = 0
  planted = false
  stance = false
  /** True once this boot has left the ground in a step, until it comes down again. */
  swung = false
  private idleTakeoff = false
  constructor(readonly side: -1 | 1) {}

  get blendingFromIdle(): boolean {
    return this.idleTakeoff && this.takeoffDistance < TOE_OFF_BLEND_TRAVEL
  }

  release(): void {
    if (this.stance && this.takeoffPhase === undefined) this.beginSwing()
    else this.planted = false
  }

  beginSwing(fromIdle = false): void {
    this.planted = false
    this.idleTakeoff = fromIdle
    this.takeoffPhase = this.phase
    this.takeoffDistance = 0
    this.takeoff.copy(this.sole.point)
  }

  resetTakeoff(): void {
    this.idleTakeoff = false
    this.takeoffPhase = undefined
    this.takeoffDistance = 0
  }
}

/** A single braking impulse travels up the spine and out through the cloth
 * and tail. Each samples the same arrival at a different delay, even at a
 * detail switch. Nothing here feeds back into the support solve. */
export class ReyStopMotion {
  private pace = 0
  private age = 0
  private amplitude = 0
  side = 1
  forward = 1
  across = 0

  reset(): void { this.pace = this.amplitude = 0 }

  advance(dt: number, speed: number): void {
    // By touchdown the reported velocity has usually fallen almost to zero.
    this.pace = Math.max(speed, this.pace * Math.exp(-dt * 1.3))
    this.age += dt
    if (this.age > .88) this.amplitude = 0
  }

  begin(side: number, direction: Vector3, forward: Vector3): void {
    this.age = 0
    this.side = side
    this.forward = direction.dot(forward)
    this.across = direction.z * forward.x - direction.x * forward.z
    const scale = Math.min(1, this.pace / (1.15 * reyRunAt.value))
    this.amplitude = scale * scale * reyStopFollow.value
    this.pace = 0
  }

  sample(delay = 0): number {
    const t = this.age - delay
    if (!this.amplitude || t <= 0 || t >= .59) return 0
    const bend = t < .15 ? smooth(t / .15)
      : t < .37 ? 1 - 1.24 * smooth((t - .15) / .22)
      : -.24 * (1 - smooth((t - .37) / .22))
    return this.amplitude * bend
  }
}

/** The cycle follows displacement. Faster travel lengthens each step by adding flight time. */
export class ReyFootGait {
  readonly follow = new ReyStopMotion()
  readonly left = new ReyGaitFoot(-1)
  readonly right = new ReyGaitFoot(1)
  readonly rootStep = new Vector3()
  phase = 0
  /** How many boots have come down since this gait was made (#883). Only ever counts up. */
  footfalls = 0
  /** Where the newest of those boots came down, which way it pointed and which boot it was (#887). */
  readonly footfall = { point: new Vector3(), facing: new Vector3(0, 0, -1), side: 1 as -1 | 1 }
  private cycle = 0
  private ready = false
  private moving = false
  running = false
  runBlend = 0
  private pace = 0
  private hadTerrainProbe = false
  private sideways = 0
  private readonly previous = new Vector3()
  private readonly previousForward = new Vector3()
  private readonly forward = new Vector3()
  private readonly direction = new Vector3()
  private readonly offset = new Vector3()
  private readonly terrain = contact()
  private uphillSwing: ReyGaitFoot | undefined
  private readonly uphillLanding = new Vector3()
  private readonly uphillDirection = new Vector3()
  private readonly handoffRoot = new Vector3()
  private uphillTravel = 0
  private uphillGrade = 0
  private uphillCarry = 0
  private recoveringUphill = false
  private uphillLift = 0
  private uphillEaseIn = 0.27
  /** Signed load toward the planted hip and anticipation from the drawn heading. */
  pivotLoad = 0
  pivotTurn = 0
  private placingFoot?: ReyGaitFoot
  private placement = 0
  private stepKind: 'pivot' | 'brake' | 'gather' = 'pivot'
  private gather?: ReyGaitFoot
  private recentRun = 0
  private reach = 0
  compression = 0
  private readonly landing = contact()
  private readonly startFacing = new Vector3()
  private readonly startNormal = new Vector3()

  get handingOffUphill(): boolean { return this.uphillSwing !== undefined }
  get placing(): ReyGaitFoot | undefined { return this.placingFoot }

  reset(): void {
    this.follow.reset()
    this.ready = false
    this.rootStep.set(0, 0, 0)
    this.moving = false
    this.running = false
    this.runBlend = this.pace = 0
    this.placingFoot = undefined
    this.gather = undefined
    this.compression = this.recentRun = 0
    this.pivotTurn = this.pivotLoad = 0
    this.uphillSwing = undefined
    this.uphillCarry = 0
    this.recoveringUphill = false
    this.hadTerrainProbe = false
    this.cycle = 0
    this.sideways = 0
    this.left.planted = this.right.planted = false
    this.left.stance = this.right.stance = false
    this.left.swung = this.right.swung = false
    this.left.resetTakeoff()
    this.right.resetTakeoff()
  }

  private soleOffset(foot: ReyGaitFoot, rotation: Quaternion): Vector3 {
    return this.offset.set(foot.side * (0.145 + this.sideways * 0.035), 0, -0.039).applyQuaternion(rotation)
  }

  private sample(foot: ReyGaitFoot, root: Vector3, rotation: Quaternion, along: number, probe?: ReyTerrainProbe): boolean {
    const offset = this.soleOffset(foot, rotation)
    const x = root.x + offset.x + this.direction.x * along
    const z = root.z + offset.z + this.direction.z * along
    return this.sampleAt(x, z, root.y, probe)
  }

  private sampleAt(x: number, z: number, referenceY: number, probe?: ReyTerrainProbe): boolean {
    if (probe?.(x, z, referenceY, this.terrain)) return true
    this.terrain.point.set(x, referenceY - REY_REST_HEIGHT, z)
    this.terrain.normal.set(0, 1, 0)
    return !probe
  }

  private revalidatePlant(foot: ReyGaitFoot, referenceY: number, probe: ReyTerrainProbe): void {
    const { point, normal } = foot.sole
    if (!foot.planted || !probe(point.x, point.z, referenceY, this.terrain)) return
    point.y = this.terrain.point.y
    normal.copy(this.terrain.normal)
  }

  private stepFoot(foot: ReyGaitFoot, phase: number, duty: number, span: number, travel: number, liftHeight: number,
    root: Vector3, rotation: Quaternion, probe?: ReyTerrainProbe): void {
    const stance = phase < duty
    // A footfall is a boot that swung and has now come down: not a boot that was already
    // standing when the walk began, and not one every frame it stays down.
    if (!stance) foot.swung = true
    const wrapped = phase < foot.phase
    foot.phase = phase
    // A lower speed can widen nominal stance. Only a new cycle can replant an early release.
    if (wrapped) foot.resetTakeoff()
    if (stance && foot.takeoffPhase === undefined) {
      foot.takeoffFront = span * 0.5
      foot.takeoffRear = span * (0.5 - phase / duty)
    }
    if (stance && foot.planted) return
    const takeoff = foot.takeoffPhase
    const start = takeoff ?? duty
    const supporting = stance && takeoff === undefined
    const u = supporting ? 0 : (phase - start) / (1 - start)
    const rear = takeoff === undefined ? -span * 0.5 : foot.takeoffRear
    const front = takeoff === undefined ? span * 0.5 : foot.takeoffFront
    const along = supporting ? foot.takeoffRear : rear + (front - rear) * smooth(u)
    const hasSurface = this.sample(foot, root, rotation, along, probe)
    foot.sole.point.copy(this.terrain.point)
    if (takeoff === undefined) {
      foot.sole.normal.copy(this.terrain.normal)
      foot.facing.copy(this.forward)
    }
    foot.planted = supporting && !foot.stance && hasSurface
    if (foot.planted && foot.swung) this.land(foot)
    foot.stance = stance
    if (!foot.planted) {
      const lift = supporting ? 0.035 : liftHeight * Math.sin(Math.PI * u)
      foot.sole.point.y += lift
    }
    if (takeoff !== undefined) {
      // Start a shortened stance's swing from the actual world-space plant.
      foot.takeoffDistance += travel
      const blend = smooth(Math.min(1, foot.takeoffDistance / TOE_OFF_BLEND_TRAVEL))
      foot.sole.point.lerp(foot.takeoff, 1 - blend)
      foot.sole.normal.lerp(this.terrain.normal, blend).normalize()
      foot.facing.lerp(this.forward, blend).normalize()
    }
  }

  private land(foot: ReyGaitFoot): void {
    foot.swung = false
    this.footfalls++
    this.footfall.point.copy(foot.sole.point)
    this.footfall.facing.copy(foot.facing)
    this.footfall.side = foot.side
    this.running = this.pace >= reyRunAt.value * (this.running ? .84 : 1)
  }

  /** The right boot leaves the running board first. Keep both world contacts
   * when the ordinary walking solver takes over from the climb. */
  exitPlant(side: -1 | 1, contact: ReyGroundContact, facing: Vector3, root: Vector3, rotation: Quaternion): void {
    if (side === 1) this.reset()
    this.ready = this.hadTerrainProbe = true
    this.previous.copy(root)
    this.previousForward.set(0, 0, -1).applyQuaternion(rotation).setY(0).normalize()
    this.direction.copy(this.previousForward)
    const foot = side === 1 ? this.right : this.left
    foot.sole.point.copy(contact.point)
    foot.sole.normal.copy(contact.normal)
    foot.facing.copy(facing)
    foot.planted = true
    this.land(foot)
  }

  private settle(foot: ReyGaitFoot, root: Vector3, rotation: Quaternion, dt: number, snap: boolean, probe?: ReyTerrainProbe): void {
    foot.stance = false
    foot.resetTakeoff()
    if (foot.planted) return
    const hasSurface = this.sample(foot, root, rotation, 0, probe)
    const alpha = snap ? 1 : 1 - Math.exp(-18 * dt)
    foot.sole.point.lerp(this.terrain.point, alpha)
    foot.sole.normal.lerp(this.terrain.normal, alpha).normalize()
    foot.facing.lerp(this.forward, alpha).normalize()
    foot.planted = hasSurface && foot.sole.point.distanceToSquared(this.terrain.point) < 0.000025
    if (foot.planted) foot.sole.point.copy(this.terrain.point)
  }

  private leadingPlant(): ReyGaitFoot {
    // Keep the leading contact in the direction of travel when both boots are planted.
    const leftAhead = this.offset.subVectors(this.left.sole.point, this.right.sole.point).dot(this.direction) >= 0
    const keepLeft = this.left.planted && (!this.right.planted || leftAhead)
    return keepLeft ? this.left : this.right
  }

  /** Once translation ends, displacement can no longer drive the swing.
   * Keep the world contact under the other hip and finish from the drawn pose. */
  private place(foot: ReyGaitFoot, kind: 'pivot' | 'brake' | 'gather', along: number,
    root: Vector3, rotation: Quaternion, probe?: ReyTerrainProbe): boolean {
    if (!this.sample(foot, root, rotation, along, probe)) {
      if (!along || !this.sample(foot, root, rotation, 0, probe)) return false
      along = 0
    }
    this.stepKind = kind
    this.reach = along
    this.placingFoot = foot
    this.placement = 0
    this.startFacing.copy(foot.facing)
    this.startNormal.copy(foot.sole.normal)
    foot.takeoff.copy(foot.sole.point)
    foot.planted = false
    foot.swung = true
    return true
  }

  private stop(root: Vector3, rotation: Quaternion, probe?: ReyTerrainProbe): void {
    this.left.stance = this.right.stance = false
    this.left.resetTakeoff()
    this.right.resetTakeoff()
    // A run can end in flight. Land the forward boot first in that case.
    const bothUp = !this.left.planted && !this.right.planted
    const leftAhead = this.offset.subVectors(this.left.sole.point, this.right.sole.point).dot(this.direction) >= 0
    const support = bothUp ? (leftAhead ? this.right : this.left) : this.leadingPlant()
    const free = support === this.left ? this.right : this.left
    if (free.planted && this.recentRun < .1) {
      // Double support already caught a quiet walk.
      this.gather = free
      return
    }
    const reach = reyBrakeReach.value * (.20 + .80 * this.recentRun) / (1 + Math.abs(this.climbGrade(support)))
    if (this.place(free, 'brake', reach, root, rotation, probe)) {
      this.gather = support
      this.follow.begin(free.side, this.direction, this.forward)
    }
  }

  /** Use actual heading on both local and interpolated riders. A held nudge
   * builds twist against the soles even when every single frame is tiny. */
  private atRest(dt: number, yaw: number, root: Vector3, rotation: Quaternion, probe?: ReyTerrainProbe): void {
    const turn = dt > 0 ? Math.max(-1, Math.min(1, yaw / (dt * 2.4))) : 0
    this.pivotTurn += (turn - this.pivotTurn) * (1 - Math.exp(-16 * dt))
    if (!this.placingFoot && this.gather) {
      const foot = this.gather
      this.gather = undefined
      // Leave a boot already under the hip alone. A cosmetic shuffle would
      // create a second print without taking any weight.
      const neutral = this.soleOffset(foot, rotation).add(root)
      if (!foot.planted || neutral.setY(foot.sole.point.y).distanceToSquared(foot.sole.point) > .035 ** 2) {
        this.place(foot, 'gather', 0, root, rotation, probe)
      }
    }
    if (!this.placingFoot && this.left.planted && this.right.planted) {
      const l = yawBetween(this.left.facing, this.forward)
      const r = yawBetween(this.right.facing, this.forward)
      // Open the inside leg first. The trailing leg then has the most twist.
      const foot = Math.abs(l) === Math.abs(r) ? (l > 0 ? this.left : this.right)
        : Math.abs(l) > Math.abs(r) ? this.left : this.right
      if (Math.max(Math.abs(l), Math.abs(r)) > reyPivotAngle.value * Math.PI / 180) {
        this.place(foot, 'pivot', 0, root, rotation, probe)
      }
    }
    const foot = this.placingFoot
    const load = foot ? -foot.side : .42 * this.pivotTurn
    this.pivotLoad += (load - this.pivotLoad) * (1 - Math.exp(-22 * dt))
    if (!foot) return

    // A fast spin must exchange support before the planted knee twists too far.
    const brake = this.stepKind === 'brake'
    const duration = this.stepKind === 'pivot' ? reyPivotTime.value
      : reyGatherTime.value * (brake ? .72 - .22 * this.recentRun : 1)
    const t = Math.min(1, this.placement + Math.max(dt / duration, Math.abs(yaw) / .48))
    if (brake) this.compression = (.3 + .7 * this.recentRun) * smooth(t)
    // Keep the last reachable patch at the edge of a slab. A missed probe
    // writes a fallback plane, which cannot carry weight. If the patch itself
    // vanished, return to the takeoff contact instead.
    const last = this.landing.point
    if (this.placement === 0 || this.sample(foot, root, rotation, this.reach, probe)
      || this.sampleAt(last.x, last.z, root.y, probe)) {
      last.copy(this.terrain.point)
      this.landing.normal.copy(this.terrain.normal)
    } else if (this.stepKind === 'pivot') {
      last.copy(foot.takeoff)
      this.landing.normal.copy(this.startNormal)
    } else {
      // An interrupted stride may have started in air. Never count that
      // airborne position as a landing if the entire ledge is gone.
      this.placingFoot = this.gather = undefined
      return
    }
    const u = smooth(t)
    this.placement = t
    foot.phase = t
    foot.sole.point.lerpVectors(foot.takeoff, last, u)
    foot.sole.normal.lerpVectors(this.startNormal, this.landing.normal, u).normalize()
    foot.facing.lerpVectors(this.startFacing, this.forward, u).normalize()
    const clearance = brake && foot.takeoff.y > last.y + .04 ? .12 : .58
    foot.sole.point.y += reyGaitLift.value * clearance * Math.sin(Math.PI * t)
    if (t === 1) {
      foot.resetTakeoff()
      foot.planted = true
      this.land(foot)
      this.placingFoot = undefined
    }
  }

  private startFromIdle(root: Vector3, rotation: Quaternion, span: number): void {
    const support = this.leadingPlant()
    const swing = support === this.left ? this.right : this.left
    this.cycle = support === this.left ? 0 : 0.5
    support.phase = 0
    support.stance = true

    // The first swing begins at its idle sole and joins the same distance-driven swing as toe-off.
    swing.phase = 0.5
    // A pivot can already have lifted this boot. Carry its pending contact
    // even while the new walk phase is inside nominal double support.
    swing.swung = !swing.planted && swing.swung
    swing.beginSwing(true)
    support.swung = false
    const neutral = this.soleOffset(swing, rotation).add(root)
    swing.takeoffRear = -neutral.sub(swing.sole.point).dot(this.direction)
    swing.takeoffFront = span * 0.5
  }

  private climbGrade(foot: ReyGaitFoot): number {
    const normal = foot.sole.normal
    return -normal.dot(this.direction) / Math.max(0.2, normal.y)
  }

  private uphillReach(point: Vector3, root: Vector3, advance = 0): boolean {
    const offset = this.offset.subVectors(point, root).addScaledVector(this.direction, -advance)
    const drop = root.y + advance * this.uphillGrade - point.y
    return offset.dot(this.direction) >= -Math.min(0.16, 0.09 / this.uphillGrade)
      && offset.x * offset.x + offset.z * offset.z <= SUPPORT_TRAVEL * SUPPORT_TRAVEL
      && drop <= REY_REST_HEIGHT + 0.17
  }

  private startUphillSwing(support: ReyGaitFoot, root: Vector3, rotation: Quaternion,
    probe: ReyTerrainProbe, fromIdle: boolean, lift: number): boolean {
    const swing = support === this.left ? this.right : this.left
    this.uphillGrade = this.climbGrade(support)
    const lead = this.offset.subVectors(support.sole.point, root).dot(this.direction)
    // Give a foot near the hip a shorter support interval than one already placed up the ramp.
    const travel = Math.min(0.38, Math.max(fromIdle ? 0.14 : 0.10, lead + Math.min(0.16, 0.09 / this.uphillGrade)))
    const from = swing.sole.point
    const target = this.soleOffset(swing, rotation).add(root).addScaledVector(this.direction, travel * 1.65)
    const dx = target.x - from.x, dz = target.z - from.z
    // Shorten a long catch-up step instead of asking the lifted boot to accelerate across it.
    const reach = Math.min(1, travel * UPHILL_SWING_REACH / Math.max(0.001, Math.hypot(dx, dz)))
    if (!this.sampleAt(from.x + dx * reach, from.z + dz * reach, root.y, probe)) return false

    this.uphillSwing = swing
    this.uphillLanding.copy(this.terrain.point)
    this.uphillDirection.copy(this.direction)
    this.uphillTravel = travel
    this.recoveringUphill = this.uphillLanding.y < support.sole.point.y || !this.uphillReach(this.uphillLanding, root, travel)
    this.uphillLift = lift * (fromIdle ? 0.42 : 0.50)
    this.uphillEaseIn = fromIdle ? 0.37 : 0.27
    support.stance = true
    support.phase = 0
    swing.stance = true
    swing.phase = 0.5
    swing.beginSwing(fromIdle)
    this.cycle = support === this.left ? 0 : 0.5
    this.phase = this.cycle * TAU
    this.moving = true
    return true
  }

  private poseUphillSwing(foot: ReyGaitFoot, progress: number, referenceY: number, probe?: ReyTerrainProbe): boolean {
    const eased = walkingSwing(progress, this.uphillEaseIn)
    const point = foot.sole.point.lerpVectors(foot.takeoff, this.uphillLanding, eased)
    const hit = probe?.(point.x, point.z, referenceY, this.terrain) ?? false
    // Follow the real surface under the swing. Keep the planned arc if terrain detail drops or a probe misses.
    if (hit) {
      point.y = Math.max(point.y, this.terrain.point.y)
      foot.sole.normal.lerp(this.terrain.normal, eased).normalize()
    }
    point.y += this.uphillLift * Math.sin(Math.PI * eased)
    foot.facing.lerp(this.forward, eased).normalize()
    const support = foot === this.left ? this.right : this.left
    support.phase = progress * 0.5
    foot.phase = 0.5 + support.phase
    this.cycle = (foot === this.left ? foot.phase : support.phase) % 1
    this.phase = this.cycle * TAU
    if (hit && progress === 1) point.y = this.terrain.point.y
    return hit || !probe
  }

  private recoverUphillSwing(foot: ReyGaitFoot, travel: number, root: Vector3, rotation: Quaternion,
    probe?: ReyTerrainProbe): boolean {
    const point = foot.sole.point
    const target = this.soleOffset(foot, rotation).add(root).addScaledVector(this.direction, 0.08)
    const dx = target.x - point.x, dz = target.z - point.z
    const limit = travel * UPHILL_SWING_REACH
    const reach = Math.min(1, limit / Math.max(0.001, Math.hypot(dx, dz)))
    const x = point.x + dx * reach, z = point.z + dz * reach
    if (!this.sampleAt(x, z, root.y, probe)) return false
    if (this.terrain.point.y > point.y + limit) {
      // Lift before advancing onto a taller surface encountered during recovery.
      point.y += limit
      return false
    }
    point.x = x
    point.z = z
    // Follow the surface without dropping an already lifted sole suddenly onto it.
    point.y = Math.max(this.terrain.point.y, point.y - travel)
    foot.sole.normal.copy(this.terrain.normal)
    foot.facing.copy(this.forward)
    return point.y === this.terrain.point.y && this.uphillReach(point, root)
  }

  private advanceUphillSwing(travel: number, nextLift: number, root: Vector3, rotation: Quaternion,
    probe: ReyTerrainProbe | undefined, continueWalking: boolean, span: number): void {
    // Bound the number of terrain queries per pose, and keep anything we could not spend.
    const carry = Math.min(this.uphillCarry, travel * 0.5)
    this.uphillCarry -= carry
    let remaining = travel + carry
    if (remaining <= 0) return
    for (let handoff = 0; handoff < MAX_UPHILL_HANDOFFS && this.uphillSwing; handoff++) {
      const foot = this.uphillSwing
      if (this.recoveringUphill) {
        foot.takeoffDistance += remaining
        if (this.recoverUphillSwing(foot, remaining, root, rotation, probe)) {
          this.finishUphillSwing(foot, root, rotation, probe, continueWalking, span, nextLift, true)
        }
        return
      }

      const untilTouchdown = this.uphillTravel - foot.takeoffDistance
      const reachedTouchdown = remaining >= untilTouchdown
      const used = Math.min(remaining, untilTouchdown)
      foot.takeoffDistance += used
      remaining -= used
      const progress = reachedTouchdown ? 1 : foot.takeoffDistance / this.uphillTravel
      const fraction = travel > 0 ? Math.min(1, remaining / travel) : 0
      const atContact = this.handoffRoot.copy(root).addScaledVector(this.rootStep, -fraction)
      const hit = this.poseUphillSwing(foot, progress, atContact.y, probe)
      if (!reachedTouchdown) {
        if (!this.uphillReach(this.uphillLanding, root, this.uphillTravel - foot.takeoffDistance)) {
          this.recoveringUphill = true
        }
        return
      }

      // A contact crossed within the update can be valid there but already behind the live root.
      // Keep the swing alive until its touchdown can support the current pose.
      if (hit && !this.uphillReach(foot.sole.point, root)) {
        this.recoveringUphill = true
        continue
      }
      this.finishUphillSwing(foot, atContact, rotation, probe, continueWalking, span, nextLift, hit)
      if (remaining <= 0) return
    }
    if (this.uphillSwing) this.uphillCarry += remaining
  }

  private finishUphillSwing(foot: ReyGaitFoot, root: Vector3, rotation: Quaternion, probe: ReyTerrainProbe | undefined,
    continueWalking: boolean, span: number, nextLift: number, landed: boolean): void {
    if (!landed && continueWalking && probe) {
      // No contact here. Bring this same foot forward while keeping any reachable support.
      this.recoveringUphill = true
      return
    }
    this.uphillSwing = undefined
    this.recoveringUphill = false
    foot.resetTakeoff()
    foot.planted = landed
    // The uphill handoff plants its own feet and never reaches stepFoot: count its landings here,
    // or a slow climb is silent and leaves no prints.
    if (landed) this.land(foot)
    if (landed && continueWalking && probe && this.climbGrade(foot) > 0.25
      && this.startUphillSwing(foot, root, rotation, probe, false, nextLift)) return
    // Use the contacts we still have when the slope ends or the planned touchdown misses.
    this.uphillCarry = 0
    if (this.left.planted || this.right.planted) this.startFromIdle(root, rotation, span)
    else this.moving = false
    this.phase = this.cycle * TAU
  }

  update(dt: number, speed: number, root: Vector3, rotation: Quaternion, probe: ReyTerrainProbe | undefined,
    forwardSpeed: number, lateralSpeed: number): void {
    this.forward.set(0, 0, -1).applyQuaternion(rotation).setY(0).normalize()
    this.rootStep.subVectors(root, this.previous)
    const translation = Math.hypot(this.rootStep.x, this.rootStep.z)
    const reseat = !this.ready || translation > 1.5 || Math.abs(this.rootStep.y) > 0.65
    const yaw = reseat ? 0 : yawBetween(this.previousForward, this.forward)
    const pivot = this.forward.distanceTo(this.previousForward) * 0.22
    const travel = reseat ? 0 : translation + pivot
    this.previous.copy(root)
    this.previousForward.copy(this.forward)
    if (reseat) {
      this.reset()
      // On the first frame there is no displacement history. A strafe must
      // land ahead of lateral motion, or the first planted leg gets left behind.
      this.direction.set(lateralSpeed, 0, -forwardSpeed).applyQuaternion(rotation).setY(0)
      if (this.direction.lengthSq() > 1e-6) this.direction.normalize()
      else this.direction.copy(this.forward)
    } else if (translation > 0.001) {
      this.direction.copy(this.rootStep).setY(0).multiplyScalar(1 / translation)
    }
    this.ready = true

    // A fallback plant can survive the return to near detail without taking another step.
    if (probe && !this.hadTerrainProbe && !reseat) {
      this.revalidatePlant(this.left, root.y, probe)
      this.revalidatePlant(this.right, root.y, probe)
    }
    this.hadTerrainProbe = probe !== undefined
    this.pace = speed
    if (reseat) {
      this.running = speed >= reyRunAt.value
      this.runBlend = Number(this.running)
    }
    this.runBlend += (Number(this.running) - this.runBlend) * (1 - Math.exp(-12 * dt))

    this.compression *= Math.exp(-12 * dt)
    this.follow.advance(dt, speed)
    if (speed < 0.22 && (reseat || translation <= dt * 0.22)) {
      if (this.moving) this.stop(root, rotation, probe)
      this.moving = false
      this.uphillSwing = undefined
      this.uphillCarry = 0
      if (!this.placingFoot && !this.gather) {
        this.settle(this.left, root, rotation, dt, reseat, probe)
        this.settle(this.right, root, rotation, dt, reseat, probe)
      }
      this.atRest(dt, yaw, root, rotation, probe)
      if (this.left.planted && this.right.planted) {
        this.running = false
        this.recentRun = 0
      }
      return
    }
    this.placingFoot = this.gather = undefined
    // Deceleration can cross the walk threshold before the final contact.
    this.recentRun = this.running ? 1 : this.recentRun * Math.exp(-2.4 * dt)
    this.pivotLoad *= Math.exp(-16 * dt)
    this.pivotTurn *= Math.exp(-16 * dt)
    // Reach depends on actual travel even before the first touchdown. Using
    // walk cadence here can seed a second, unreachable plant behind a climb.
    const pace = Math.min(1, speed / Math.max(1, reyWalkSpeed.value))
    const maxCadence = 5.8 - pace * 1.5
    const cycleLength = 2 * Math.max(reyGaitStep.value, speed / maxCadence)
    this.sideways = Math.min(1, Math.abs(this.forward.x * this.direction.z - this.forward.z * this.direction.x))
    const span = Math.min(SUPPORT_TRAVEL - this.sideways * 0.08, cycleLength * (.54 - .16 * this.runBlend))
    const duty = span / cycleLength
    const lift = reyGaitLift.value * (.7 + pace * .75 + this.runBlend * .24)
    const slowWalk = speed <= reyWalkSpeed.value * 0.55
    if (this.uphillSwing) {
      if (this.uphillDirection.dot(this.direction) < 0 && (this.left.planted || this.right.planted)) {
        this.uphillSwing = undefined
        this.uphillCarry = 0
        this.startFromIdle(root, rotation, span)
        this.phase = this.cycle * TAU
      } else {
        this.advanceUphillSwing(travel, lift, root, rotation, probe, slowWalk, span)
      }
      return
    }
    const hasPlant = this.left.planted || this.right.planted
    // Enter from idle or double support. A release already in progress keeps its original recovery.
    const canStartUphill = !this.moving ? hasPlant : this.left.planted && this.right.planted
    if (slowWalk && probe && canStartUphill) {
      const support = this.leadingPlant()
      if (this.climbGrade(support) > 0.25 && this.startUphillSwing(support, root, rotation, probe, !this.moving, lift)) return
    }
    const startingFromIdle = !this.moving && hasPlant
    if (!this.moving) {
      if (startingFromIdle) this.startFromIdle(root, rotation, span)
      else {
        this.cycle = 0
        this.left.stance = this.right.stance = false
      }
      this.moving = true
    }
    // The displacement leading into this sample still belongs to the idle stance.
    const stepTravel = startingFromIdle ? 0 : travel
    this.cycle = (this.cycle + stepTravel / cycleLength) % 1
    this.phase = this.cycle * TAU
    this.stepFoot(this.left, this.cycle, duty, span, stepTravel, lift, root, rotation, probe)
    this.stepFoot(this.right, (this.cycle + 0.5) % 1, duty, span, stepTravel, lift, root, rotation, probe)
  }
}
