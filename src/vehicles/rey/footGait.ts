import { Quaternion, Vector3 } from 'three/webgpu'
import type { NpcContact } from '../../world/npcContact'
import { REY_REST_HEIGHT, reyGaitLift, reyGaitStep, reyWalkSpeed } from './params'

export interface ReyGroundContact {
  readonly point: Vector3
  readonly normal: Vector3
}

export type ReyTerrainProbe = (x: number, z: number, referenceY: number, out: ReyGroundContact) => boolean

// Metres along the sole from its load centre, positive toward the toe.
const HEEL = -.07, TOE = .11
const PIVOT_COS = Math.cos(38 * Math.PI / 180)
const UP = new Vector3(0, 1, 0)
const contact = (): ReyGroundContact => ({ point: new Vector3(), normal: new Vector3(0, 1, 0) })
const smooth = (u: number) => u * u * (3 - 2 * u)
/** Horizontal distance that a planted boot can travel relative to the hip before toe-off. */
const SUPPORT_TRAVEL = 0.56
const TOE_OFF_BLEND_TRAVEL = 0.20
const UPHILL_SWING_REACH = 2.15
const MAX_UPHILL_HANDOFFS = 2
const TAU = Math.PI * 2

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
  pitch = 0
  swingStart = .5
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

/** The cycle follows displacement. Faster travel lengthens each step by adding flight time. */
export class ReyFootGait {
  readonly left = new ReyGaitFoot(-1)
  readonly right = new ReyGaitFoot(1)
  readonly rootStep = new Vector3()
  phase = 0
  runBlend = 0
  /** How many boots have come down since this gait was made (#883). Only ever counts up. */
  footfalls = 0
  /** Where the newest of those boots came down, which way it pointed and which boot it was (#887). */
  readonly footfall = { point: new Vector3(), facing: new Vector3(0, 0, -1), side: 1 as -1 | 1 }
  private cycle = 0
  private ready = false
  private moving = false
  private hadTerrainProbe = false
  private sideways = 0
  private press = 0
  private bracing = false
  private readonly previous = new Vector3()
  private readonly previousForward = new Vector3()
  private readonly forward = new Vector3()
  private readonly direction = new Vector3()
  private readonly offset = new Vector3()
  private readonly terrain = contact()
  private readonly heel = contact()
  private readonly toe = contact()
  private readonly turnout = new Vector3()
  private closingFirst?: ReyGaitFoot
  private steppingBack = false
  private readonly closingRoot = new Vector3()
  private pivotFoot?: ReyGaitFoot
  private pivotTime = 0
  private readonly pivotFacing = new Vector3()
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

  get handingOffUphill(): boolean { return this.uphillSwing !== undefined }

  reset(): void {
    this.bracing = false
    this.closingFirst = undefined
    this.left.pitch = this.right.pitch = 0
    this.pivotFoot = undefined
    this.ready = false
    this.rootStep.set(0, 0, 0)
    this.moving = false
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
    return this.offset.set(foot.side * (0.145 + this.sideways * 0.035 + this.press * .055), 0, -0.039).applyQuaternion(rotation)
  }

  private sample(foot: ReyGaitFoot, root: Vector3, rotation: Quaternion, along: number, probe?: ReyTerrainProbe, facing = this.forward): boolean {
    const offset = this.soleOffset(foot, rotation)
    const x = root.x + offset.x + this.direction.x * along
    const z = root.z + offset.z + this.direction.z * along
    return this.sampleAt(x, z, root.y, probe, facing)
  }

  /** Keep the world anchor at the load centre even when only one end hits.
   * Use the chord for pitch and the two surface normals for cross slope. */
  private sampleAt(x: number, z: number, referenceY: number, probe?: ReyTerrainProbe, facing = this.forward): boolean {
    const { point, normal } = this.terrain
    const { heel, toe } = this
    const fx = facing.x, fz = facing.z
    const rear = probe?.(x + fx * HEEL, z + fz * HEEL, referenceY, heel)
      && Number.isFinite(heel.point.y) && heel.normal.y > .2
    const front = probe?.(x + fx * TOE, z + fz * TOE, referenceY, toe)
      && Number.isFinite(toe.point.y) && toe.normal.y > .2
    if (!rear && !front) {
      point.set(x, referenceY - REY_REST_HEIGHT, z)
      normal.copy(UP)
      return !probe
    }
    const hit = rear ? heel : toe
    normal.copy(hit.normal)
    if (rear && front) normal.add(toe.normal)
    normal.divideScalar(normal.y)
    const grade = -normal.dot(facing)
    if (rear && front) {
      const slope = (toe.point.y - heel.point.y) / (TOE - HEEL)
      // A riser between flat treads is not a ramp. Support the entire
      // sole on the high tread instead of cutting through the stair lip.
      if (Math.abs(slope - grade) > .28) {
        normal.copy(UP)
        point.set(x, Math.max(heel.point.y, toe.point.y), z)
      } else {
        normal.addScaledVector(facing, grade - slope)
        point.set(x, heel.point.y - HEEL * slope, z)
      }
    } else {
      point.set(x, hit.point.y - (rear ? HEEL : TOE) * grade, z)
    }
    normal.normalize()
    return true
  }

  private revalidatePlant(foot: ReyGaitFoot, referenceY: number, probe: ReyTerrainProbe): void {
    const { point, normal } = foot.sole
    if (!foot.planted || !probe(point.x, point.z, referenceY, this.terrain)) return
    point.y = this.terrain.point.y
    normal.copy(this.terrain.normal)
  }

  private stepFoot(foot: ReyGaitFoot, phase: number, duty: number, span: number, travel: number, liftHeight: number,
    root: Vector3, rotation: Quaternion, probe?: ReyTerrainProbe): void {
    // A widening duty cycle on braking cannot turn a swinging boot into
    // support mid-step. Finish its arc before the next heel strike.
    const wrapped = phase < foot.phase
    const stance = phase < duty && (!foot.swung || wrapped)
    // A footfall is a boot that swung and has now come down: not a boot that was already
    // standing when the walk began, and not one every frame it stays down.
    let landed = false
    if (!stance) {
      if (!foot.swung || wrapped) foot.swingStart = duty
      foot.swung = true
    } else if (foot.swung) { foot.swung = false; this.footfalls++; landed = true }
    foot.phase = phase
    // A lower speed can widen nominal stance. Only a new cycle can replant an early release.
    if (wrapped) foot.resetTakeoff()
    if (stance && foot.takeoffPhase === undefined) {
      foot.takeoffFront = span * 0.5
      foot.takeoffRear = span * (0.5 - phase / duty)
    }
    // Roll around the heel, load the flat sole, then roll over the toe.
    // At sprint speed the entire brief contact belongs to the ball of the foot.
    const load = phase / duty
    const roll = (1 - this.runBlend) * (1 - this.sideways) * smooth(Math.max(0, Math.min(1, (foot.sole.normal.y - .92) / .06)))
    foot.pitch = stance && foot.takeoffPhase === undefined
      ? roll * (.16 * smooth(Math.max(0, 1 - load / .18)) - .32 * smooth(Math.max(0, (load - .76) / .24))) : 0
    if (stance && foot.planted) return
    const takeoff = foot.takeoffPhase
    const start = takeoff ?? foot.swingStart
    const supporting = stance && takeoff === undefined
    const u = supporting ? 0 : (phase - start) / (1 - start)
    const rear = takeoff === undefined ? -span * 0.5 : foot.takeoffRear
    const front = takeoff === undefined ? span * 0.5 : foot.takeoffFront
    // Recover the heel under the seat before driving the knee through.
    // The shin unfolds late so the foot is already sweeping back at contact.
    const arc = Math.sin(Math.PI * u)
    const run = this.runBlend * (1 - this.sideways) * Number(takeoff === undefined)
    const along = supporting ? foot.takeoffRear : rear + (front - rear) * smooth(u)
      - run * .17 * Math.sin(2 * Math.PI * u) * arc
    if (!supporting && takeoff === undefined) {
      foot.pitch = roll * (-.32 + .48 * smooth(u)) - (.25 + .68 * run) * Math.sin(1.42 * Math.PI * u) * arc
    }
    const hasSurface = this.sample(foot, root, rotation, along, probe)
    foot.sole.point.copy(this.terrain.point)
    if (landed) {
      this.footfall.point.copy(this.terrain.point)
      this.footfall.facing.copy(this.forward)
      this.footfall.side = foot.side
    }
    if (takeoff === undefined) {
      foot.sole.normal.copy(this.terrain.normal)
      foot.facing.copy(this.forward)
    }
    foot.planted = supporting && !foot.stance && hasSurface
    foot.stance = stance
    if (!foot.planted) {
      const lift = supporting ? 0.035 : liftHeight * arc * (1 + run * .28 * Math.cos(Math.PI * u))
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

  private settle(foot: ReyGaitFoot, root: Vector3, rotation: Quaternion, dt: number, snap: boolean, probe?: ReyTerrainProbe): void {
    foot.pitch *= Math.exp(-20 * dt)
    foot.stance = false
    foot.resetTakeoff()
    if (foot.planted) return
    // Stagger the next free boot only. Once planted, a weight shift
    // must never move it. Keep the compact stance on steep ground.
    const turnout = this.turnout.copy(this.forward).applyAxisAngle(UP, -foot.side * .21)
    const hasSurface = this.restTarget(foot, root, rotation, turnout, probe)
    const alpha = snap ? 1 : 1 - Math.exp(-18 * dt)
    foot.sole.point.lerp(this.terrain.point, alpha)
    foot.sole.normal.lerp(this.terrain.normal, alpha).normalize()
    foot.facing.lerp(turnout, alpha).normalize()
    foot.planted = hasSurface && foot.sole.point.distanceToSquared(this.terrain.point) < 0.000025
    if (foot.planted) foot.sole.point.copy(this.terrain.point)
  }

  private restTarget(foot: ReyGaitFoot, root: Vector3, rotation: Quaternion, turnout: Vector3, probe?: ReyTerrainProbe): boolean {
    let hasSurface = this.sample(foot, root, rotation, 0, probe, turnout)
    const stagger = foot.side * (.103 + .085 * this.press) * smooth(Math.max(0, Math.min(1, (this.terrain.normal.y - .94) / .05)))
    if (hasSurface && stagger) {
      const { x, z } = this.terrain.point
      hasSurface = this.sampleAt(x - this.forward.x * stagger, z - this.forward.z * stagger, root.y, probe, turnout)
      if (!hasSurface) hasSurface = this.sampleAt(x, z, root.y, probe, turnout)
    }
    return hasSurface
  }

  private plantError(foot: ReyGaitFoot, root: Vector3, rotation: Quaternion): number {
    const delta = this.soleOffset(foot, rotation).add(root).sub(foot.sole.point)
    return Math.hypot(delta.x, delta.z)
  }

  /** Replant the more twisted boot first. The support boot never follows
   * the yaw of the root until it too has lifted off. */
  private pivot(dt: number, root: Vector3, rotation: Quaternion, probe?: ReyTerrainProbe): boolean {
    if (!this.pivotFoot) {
      if (!this.left.planted || !this.right.planted) return false
      const left = this.turnout.copy(this.forward).applyAxisAngle(UP, .21).dot(this.left.facing)
      const right = this.turnout.copy(this.forward).applyAxisAngle(UP, -.21).dot(this.right.facing)
      let foot = left < right ? this.left : this.right
      if (Math.min(left, right) >= PIVOT_COS) {
        if (!this.bracing) return false
        // Step into and out of the brace one boot at a time, even at a static wall.
        const l = this.plantError(this.left, root, rotation)
        const r = this.plantError(this.right, root, rotation)
        if (Math.max(l, r) < .23) {
          if (!this.press) this.bracing = false
          return false
        }
        foot = l > r ? this.left : this.right
      }
      this.pivotFoot = foot
      foot.takeoff.copy(foot.sole.point)
      this.pivotFacing.copy(foot.facing)
      foot.planted = false
      foot.pitch = 0
      this.pivotTime = 0
    }
    const foot = this.pivotFoot
    this.pivotTime += dt
    const u = Math.min(1, this.pivotTime / .16)
    const t = smooth(u)
    const heading = this.turnout.copy(this.forward).applyAxisAngle(UP, -foot.side * .21)
    const angle = Math.atan2(this.pivotFacing.z * heading.x - this.pivotFacing.x * heading.z, this.pivotFacing.dot(heading))
    foot.facing.copy(this.pivotFacing).applyAxisAngle(UP, angle * t)
    const hit = this.bracing ? this.restTarget(foot, root, rotation, foot.facing, probe)
      : this.sample(foot, root, rotation, 0, probe, foot.facing)
    foot.sole.point.lerpVectors(foot.takeoff, this.terrain.point, t)
    foot.sole.point.y += .075 * Math.sin(Math.PI * u)
    foot.sole.normal.lerp(this.terrain.normal, t).normalize()
    if (u === 1) {
      this.pivotFoot = undefined
      foot.planted = hit
      if (hit) {
        this.footfalls++
        this.footfall.side = foot.side
        this.footfall.point.copy(foot.sole.point)
        this.footfall.facing.copy(foot.facing)
      }
    }
    return true
  }

  private leadingPlant(): ReyGaitFoot {
    // Keep the leading contact in the direction of travel when both boots are planted.
    const leftAhead = this.offset.subVectors(this.left.sole.point, this.right.sole.point).dot(this.direction) >= 0
    const keepLeft = this.left.planted && (!this.right.planted || leftAhead)
    return keepLeft ? this.left : this.right
  }

  private startFromIdle(root: Vector3, rotation: Quaternion, span: number): void {
    const support = this.leadingPlant()
    const swing = support === this.left ? this.right : this.left
    this.cycle = support === this.left ? 0 : 0.5
    support.phase = 0
    support.stance = true

    // The first swing begins at its idle sole and joins the same distance-driven swing as toe-off.
    swing.phase = 0.5
    swing.beginSwing(true)
    // Re-phased here: a flag left from before the re-phase would count a boot that has not swung.
    swing.swung = false; support.swung = false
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

    swing.pitch = support.pitch = 0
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
    const hit = this.sampleAt(point.x, point.z, referenceY, probe)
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
    if (landed) {
      foot.swung = false; this.footfalls++
      // Where it landed, for the print (#887): the sole the handoff has just planted.
      this.footfall.point.copy(foot.sole.point)
      this.footfall.facing.copy(this.forward)
      this.footfall.side = foot.side
    }
    if (landed && continueWalking && probe && this.climbGrade(foot) > 0.25
      && this.startUphillSwing(foot, root, rotation, probe, false, nextLift)) return
    // Use the contacts we still have when the slope ends or the planned touchdown misses.
    this.uphillCarry = 0
    if (this.left.planted || this.right.planted) this.startFromIdle(root, rotation, span)
    else this.moving = false
    this.phase = this.cycle * TAU
  }

  /** The embrace has a fixed deadline. Finish one boot at a time, starting
   * with the free or trailing one. Keep each landing until the step back. */
  private closeStep(foot: ReyGaitFoot, u: number, rotation: Quaternion, probe?: ReyTerrainProbe) {
    const progress = Math.max(0, Math.min(1, u))
    if (!progress || (progress === 1 && foot.planted)) return
    // Keep the takeoff inside the leg's reach as the weight transfers.
    // Dropping that constraint at toe-off pops the hips up in one frame.
    if (foot.takeoffPhase === undefined) foot.beginSwing()
    const hit = this.sample(foot, this.closingRoot, rotation, 0, probe)
    foot.sole.point.lerpVectors(foot.takeoff, this.terrain.point, smooth(progress))
    foot.sole.point.y += reyGaitLift.value * Math.sin(Math.PI * progress)
    foot.sole.normal.lerp(this.terrain.normal, progress).normalize()
    foot.facing.lerp(this.forward, progress).normalize()
    foot.pitch *= 1 - progress
    foot.planted = hit && progress === 1
    if (foot.planted) {
      foot.resetTakeoff()
      this.footfalls++
      this.footfall.side = foot.side
      this.footfall.point.copy(foot.sole.point)
      this.footfall.facing.copy(foot.facing)
    }
  }

  update(dt: number, speed: number, root: Vector3, rotation: Quaternion, probe: ReyTerrainProbe | undefined,
    forwardSpeed: number, lateralSpeed: number, greeting = false, contact?: NpcContact, press = 0): void {
    this.press = press
    this.forward.set(0, 0, -1).applyQuaternion(rotation).setY(0).normalize()
    this.rootStep.subVectors(root, this.previous)
    const translation = Math.hypot(this.rootStep.x, this.rootStep.z)
    const reseat = !this.ready || translation > 1.5 || Math.abs(this.rootStep.y) > 0.65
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
    if (press) this.bracing = true

    // A fallback plant can survive the return to near detail without taking another step.
    if (probe && !this.hadTerrainProbe && !reseat) {
      this.revalidatePlant(this.left, root.y, probe)
      this.revalidatePlant(this.right, root.y, probe)
    }
    this.hadTerrainProbe = probe !== undefined

    const hug = contact?.hug ?? 0
    if (contact && hug && !reseat) {
      // Plan fresh steps back to the capsule on set-down. The approach
      // can end mid-swing, so replaying its takeoff could leave a foot up.
      if (!this.closingFirst || (!this.steppingBack && contact.lift > 0)) {
        this.steppingBack = contact.lift > 0
        const support = this.closingFirst ?? this.leadingPlant()
        this.closingFirst = support === this.left ? this.right : this.left
        // A render frame can cross touchdown and lift together.
        if (this.steppingBack && this.closingFirst.takeoffPhase !== undefined) {
          this.closeStep(this.closingFirst, 1, rotation, probe)
        }
        this.closingRoot.copy(root).addScaledVector(contact.embrace, this.steppingBack ? -1 : 1 / hug - 1).setY(root.y)
        for (const foot of [this.left, this.right]) {
          foot.resetTakeoff()
          foot.stance = foot.swung = false
        }
        this.moving = false
        this.uphillSwing = this.pivotFoot = undefined
      }
      const second = this.closingFirst === this.left ? this.right : this.left
      const phase = 2 * (this.steppingBack ? 1 - hug : hug)
      // Leave a brief double support at each handoff, including set-down.
      this.closeStep(this.closingFirst, phase / .95, rotation, probe)
      this.closeStep(second, (phase - 1) / .95, rotation, probe)
      return
    }
    this.closingFirst = undefined

    const effort = smooth(Math.max(0, Math.min(1, (speed - 1.65) / 4.6)))
    this.runBlend += (effort - this.runBlend) * (reseat ? 1 : 1 - Math.exp(-10 * dt))
    if (speed < 0.22 && (reseat || translation <= dt * 0.22)) {
      this.moving = false
      this.uphillSwing = undefined
      this.uphillCarry = 0
      if (this.pivot(dt, root, rotation, probe)) return
      this.settle(this.left, root, rotation, dt, reseat, probe)
      this.settle(this.right, root, rotation, dt, reseat, probe)
      return
    }
    this.pivotFoot = undefined
    const run = Math.min(1, speed / Math.max(1, reyWalkSpeed.value))
    if (!press) this.bracing = false
    // A pair of half-metre steps used to repeat over three times a second
    // at a jog. Lengthen the airborne part instead of speeding up the feet.
    const climbing = this.climbGrade(this.leadingPlant()) > .25
    const maxCadence = climbing ? 5.8 - run * 1.5 : 1.68 + Math.min(2.64, .30 * speed + .62 * this.runBlend)
    // Shorten steps on the slow approach instead of hanging a foot in
    // the air for a full second as the walker brakes to a stop.
    const step = greeting ? Math.min(reyGaitStep.value, Math.max(.22, speed * .5)) : reyGaitStep.value
    const cycleLength = 2 * Math.max(step, speed / maxCadence)
    this.sideways = Math.min(1, Math.abs(this.forward.x * this.direction.z - this.forward.z * this.direction.x))
    const span = Math.min(SUPPORT_TRAVEL - this.sideways * 0.08, cycleLength * 0.54)
    const duty = span / cycleLength
    const lift = reyGaitLift.value * (climbing ? .7 + .75 * run : .84 + .50 * run + 1.6 * this.runBlend) * (1 - .38 * press)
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
