import { Quaternion, Vector3 } from 'three/webgpu'
import { REY_REST_HEIGHT, reyGaitLift, reyGaitStep, reyWalkSpeed } from './params'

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
  takeoffPhase: number | undefined
  takeoffDistance = 0
  takeoffRear = 0
  takeoffFront = 0
  planted = false
  stance = false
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
  private cycle = 0
  private ready = false
  private moving = false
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
  private uphillTravel = 0
  private uphillLift = 0
  private uphillEaseIn = 0.27

  get handingOffUphill(): boolean { return this.uphillSwing !== undefined }

  reset(): void {
    this.ready = false
    this.rootStep.set(0, 0, 0)
    this.moving = false
    this.uphillSwing = undefined
    this.hadTerrainProbe = false
    this.cycle = 0
    this.sideways = 0
    this.left.planted = this.right.planted = false
    this.left.stance = this.right.stance = false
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

  private startFromIdle(root: Vector3, rotation: Quaternion, span: number): void {
    const support = this.leadingPlant()
    const swing = support === this.left ? this.right : this.left
    this.cycle = support === this.left ? 0 : 0.5
    support.phase = 0
    support.stance = true

    // The first swing begins at its idle sole and joins the same distance-driven swing as toe-off.
    swing.phase = 0.5
    swing.beginSwing(true)
    const neutral = this.soleOffset(swing, rotation).add(root)
    swing.takeoffRear = -neutral.sub(swing.sole.point).dot(this.direction)
    swing.takeoffFront = span * 0.5
  }

  private climbGrade(foot: ReyGaitFoot): number {
    const normal = foot.sole.normal
    return -normal.dot(this.direction) / Math.max(0.2, normal.y)
  }

  private startUphillSwing(support: ReyGaitFoot, root: Vector3, rotation: Quaternion,
    probe: ReyTerrainProbe, fromIdle: boolean, lift: number): boolean {
    const swing = support === this.left ? this.right : this.left
    const lead = this.offset.subVectors(support.sole.point, root).dot(this.direction)
    // Give a foot near the hip a shorter support interval than one already placed up the ramp.
    const travel = Math.min(0.38, Math.max(fromIdle ? 0.14 : 0.10, lead + Math.min(0.16, 0.09 / this.climbGrade(support))))
    const from = swing.sole.point
    const target = this.soleOffset(swing, rotation).add(root).addScaledVector(this.direction, travel * 1.65)
    const dx = target.x - from.x, dz = target.z - from.z
    // Shorten a long catch-up step instead of asking the lifted boot to accelerate across it.
    const reach = Math.min(1, travel * 2.15 / Math.max(0.001, Math.hypot(dx, dz)))
    if (!this.sampleAt(from.x + dx * reach, from.z + dz * reach, root.y, probe)
      || this.terrain.point.y < support.sole.point.y) return false

    this.uphillSwing = swing
    this.uphillLanding.copy(this.terrain.point)
    this.uphillDirection.copy(this.direction)
    this.uphillTravel = travel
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

  private advanceUphillSwing(foot: ReyGaitFoot, travel: number, nextLift: number, root: Vector3, rotation: Quaternion,
    probe: ReyTerrainProbe | undefined, continueWalking: boolean, span: number): void {
    foot.takeoffDistance += travel
    const progress = Math.min(1, foot.takeoffDistance / this.uphillTravel)
    const eased = walkingSwing(progress, this.uphillEaseIn)
    const point = foot.sole.point.lerpVectors(foot.takeoff, this.uphillLanding, eased)
    const hit = probe?.(point.x, point.z, root.y, this.terrain) ?? false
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
    if (progress < 1) return

    this.uphillSwing = undefined
    foot.resetTakeoff()
    foot.planted = hit || !probe
    if (foot.planted) {
      if (hit) point.y = this.terrain.point.y
      if (continueWalking && probe && this.climbGrade(foot) > 0.25
        && this.startUphillSwing(foot, root, rotation, probe, false, nextLift)) return
    }
    // Use the contacts we still have when the slope ends or the planned touchdown misses.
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

    if (speed < 0.22 && travel <= dt * 0.22) {
      this.moving = false
      this.uphillSwing = undefined
      this.settle(this.left, root, rotation, dt, reseat, probe)
      this.settle(this.right, root, rotation, dt, reseat, probe)
      return
    }
    const run = Math.min(1, speed / Math.max(1, reyWalkSpeed.value))
    const maxCadence = 5.8 - run * 1.5
    const cycleLength = 2 * Math.max(reyGaitStep.value, speed / maxCadence)
    this.sideways = Math.min(1, Math.abs(this.forward.x * this.direction.z - this.forward.z * this.direction.x))
    const span = Math.min(SUPPORT_TRAVEL - this.sideways * 0.08, cycleLength * 0.54)
    const duty = span / cycleLength
    const lift = reyGaitLift.value * (0.7 + 0.75 * run)
    const slowWalk = speed <= reyWalkSpeed.value * 0.55
    if (this.uphillSwing) {
      if (this.uphillDirection.dot(this.direction) < 0 && (this.left.planted || this.right.planted)) {
        this.uphillSwing = undefined
        this.startFromIdle(root, rotation, span)
        this.phase = this.cycle * TAU
      } else {
        this.advanceUphillSwing(this.uphillSwing, travel, lift, root, rotation, probe, slowWalk, span)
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
