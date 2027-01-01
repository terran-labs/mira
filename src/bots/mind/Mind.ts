/**
 * The mind of a self-driving vehicle: it decides what to do next and where, and asks a pilot
 * to get there. It has no opinion about which vehicle it drives.
 *
 * Every few seconds to a minute it picks an activity, weighted by its personality: take a
 * road somewhere, climb to the summit, strike out for ground it has not seen, tail another
 * vehicle, or show off. While driving it checks the ground ahead and steers round water,
 * cliffs and the world edge. When it stops making progress it gives up on that place and
 * picks another; it never teleports, so it is safe to put in charge of a player's vehicle.
 */
import { Vector3 } from 'three/webgpu'
import type { InputState } from '../../core/Input'
import type { Vehicle } from '../../vehicles/Vehicle'
import { CYBER_CONFIG } from '../../vehicles/cyber/params'
import { onRift } from '../fleet'
import { isSafeGround, type BotTerrain } from '../BotBrain'
import { roadPaths, roadWaypoint } from '../navigation'
import { freeSpirit, jetCruiseSpeed, jetForwardFlight, roadSpeed } from '../params'
import type { DriveGoal, Navigator, NavPoint, Pilot, PilotPose, PilotStatus, Route, StandingThing } from '../pilot/types'
import { planRoute, planningBudget, type PlanningBudget } from '../nav/budget'
import { hashString, seededRandom } from '../random'
import { nearestImage } from '../../../shared/wrap'
import { hullOf } from '../../world/terrain/seaShaft'
import { SolidAvoidBuffer, solidAvoidMargin } from './obstacleSteer'
import {
  WildlifeAvoidBuffer, wildlifeBrakePad, wildlifeVehiclePad,
  WILDLIFE_GENTLE_SPEED, WILDLIFE_PASS_RING, WILDLIFE_SWERVES, WILDLIFE_SWERVE_COS, WILDLIFE_SWERVE_SIN,
} from './wildlifeSteer'
import { type Personality, personalityFor } from './personality'
import { planDistance, toLocal } from '../../world/terrain/caves/cavernShape'

export type ActivityKind = 'road' | 'summit' | 'explore' | 'follow' | 'donut' | 'weave' | 'pause' | 'retreat' | 'visit' | 'flee' | 'hold'

export interface Activity {
  kind: ActivityKind
  /** Where it is going, when the activity has a place. */
  destination: NavPoint | null
  /** The vehicle being tailed, for 'follow'. */
  leader: Vehicle | null
  /** Mind time at which it gives up or finishes, seconds. */
  until: number
}

/** Whether a route that falls short still ends within 25 m of `to`. */
function endsNear({ points }: Route, to: NavPoint): boolean {
  const end = points[points.length - 1]
  return !!end && (end.x - to.x) * (end.x - to.x) + (end.z - to.z) * (end.z - to.z) <= 625
}

/** True when `v` is a Cyber Leviathan capable of deploying the 3x3 solar array (#695). */
export function isSolarCapableCyber(v: Vehicle): boolean {
  if (v.kind !== 'cyber' || !v.body.isValid() || v.zorbed) return false
  const cfg = (v as Vehicle & { config?: number }).config
  return cfg === CYBER_CONFIG.leviathan
}

/**
 * Minimum center-to-center stand-off radius (metres) around a stopped Cyber Leviathan so a bot's
 * hull and Hovercraft drift never intrude into `Cyber.checkSides()` solar deployment rays (#695:
 * Leviathan aft reach 6.57 m + Hovercraft half-length ~3.0 m + drift/turn safety margin).
 */
export function cyberSolarClearance(botKind: Vehicle['kind']): number {
  if (botKind === 'hovercraft') return 13.5
  if (botKind === 'jet' || botKind === 'rey') return 12.5
  return 11.5
}

const SCOOT_ANGLES = [0, 0.7, -0.7, 1.4, -1.4, 2.1, -2.1] as const
const SCOOT_COS = Float64Array.from(SCOOT_ANGLES, (a) => Math.cos(a))
const SCOOT_SIN = Float64Array.from(SCOOT_ANGLES, (a) => Math.sin(a))
/** How far round a parked player each step of a detour aims, rad. */
const HOLD_ROUND = Math.PI / 3
/** The circle a wheeled bot turns on when it pulls away at walking pace, m. */
const PULL_AWAY_RADIUS = 6

export interface Place extends NavPoint { kind: string; name?: string }

/** How a visit to each kind of place reads on screen. */
const SIGHTS: Record<string, string> = {
  peak: 'climbing to a lookout', vent: 'going to see the fire', shore: 'heading for the shore',
  spawn: 'dropping by a landing pad', 'road-end': 'seeing where the road ends',
  cavern: 'exploring a hidden cavern',
}

export interface MindOptions {
  /** Seeds the personality and every choice. Same seed, same terrain, same start: same drive. */
  seed: string
  personality?: Personality
  /** Route planner for open ground. Without one it follows roads and steers by sight. */
  navigator?: Navigator
  /**
   * Places worth a visit: peaks, vents, shores, pads. Read fresh each time it chooses, so a
   * regenerated world is picked up. See `pointsOfInterest` in nav/explore.ts.
   */
  places?: () => readonly Place[]
  /** Other vehicles it may tail. Read fresh each time it chooses. */
  others?: () => readonly Vehicle[]
}

/** What the vehicle is up to, for a label on screen. */
const CAPTIONS: Record<ActivityKind, string> = {
  road: 'cruising the road', summit: 'heading for the summit', explore: 'exploring', follow: 'tagging along',
  donut: 'doing donuts', weave: 'carving', pause: 'taking in the view', retreat: 'finding another way', visit: 'sightseeing',
  flee: 'making a run for it', hold: 'holding the hill',
}

const VISIT_CELL = 64
const INV_VISIT_CELL = 1 / VISIT_CELL
/** Candidate headings relative to the wanted one, nearest first, radians. */
const SWERVES = [0, 0.3, -0.3, 0.6, -0.6, 1, -1, 1.5, -1.5]
const SWERVE_COS = SWERVES.map(a => Math.cos(a))
const SWERVE_SIN = SWERVES.map(a => Math.sin(a))
const FLIGHT_LOOK_REACHES = [12, 25, 45, 70] as const
/** How far round a flying bot the standing things are listed for its pilot, m: room to climb over the tallest base on wings. */
const STANDING_REACH = 420
/** How far beyond its edge a standing thing is kept clear of, m; the route planner (nav/grid.ts) keeps the same. */
const STANDING_MARGIN = 14
/** The same for one part of a base, a rock or a pier, m: a jet's half span and a little. */
const PART_MARGIN = 7
/** Rocks, piers and the monument are listed this far round, m: as far as a pilot reads the ground ahead. */
const SOLID_REACH = 260
const FLEE_TURNS = [0, 0.7, -0.7, 1.4, -1.4] as const
const FLEE_COS = FLEE_TURNS.map(a => Math.cos(a))
const FLEE_SIN = FLEE_TURNS.map(a => Math.sin(a))
const HEX_COS = [0, 1, 2, 3, 4, 5].map(i => Math.cos(i * Math.PI / 3))
const HEX_SIN = [0, 1, 2, 3, 4, 5].map(i => Math.sin(i * Math.PI / 3))
const OCT_X50 = [0, 1, 2, 3, 4, 5, 6, 7].map(a => Math.cos(a * Math.PI / 4) * 50)
const OCT_Z50 = [0, 1, 2, 3, 4, 5, 6, 7].map(a => Math.sin(a * Math.PI / 4) * 50)

/** A reachability test: the route it found (null without a navigator), or null when unreachable. */
type Reach = { route: Route | null } | null

export class Mind {
  readonly personality: Personality
  activity: Activity = { kind: 'pause', destination: null, leader: null, until: 0 }
  /** Seconds the way ahead has been blocked or the pilot stuck. The owner may rescue on this. */
  troubleFor = 0
  /** Places abandoned as unreachable since the last reset, for tests and tuning. */
  abandoned = 0
  private time = 0
  private readonly random: () => number
  private readonly visits = new Map<number, number>()
  private route: Route | null = null
  private refresh: Generator<void, void, void> | null = null
  private routeIndex = 0
  private routeTime = 0
  private waypoint: NavPoint | null = null
  private waypointTime = 0
  private swerveSide = 1
  private backFromTree = 0
  private backUntil = 0
  private backSide = 1
  private passageSpeed = Infinity
  private progressX = 0
  private progressZ = 0
  private checkProgress = 0
  private lastKind: ActivityKind = 'pause'
  private passSide = 1
  private bestDistance = Infinity
  private leaderIdle = 0
  private readonly slide: NavPoint = { x: 0, z: 0 }
  private fleeTime = 0
  private holdRadius = 10
  private lastX = NaN
  private lastZ = NaN
  private sight: Place | null = null
  /** Where it has been, one point every few metres, newest last: the proven way back out. */
  private readonly trailX = new Float64Array(48)
  private readonly trailZ = new Float64Array(48)
  private trailHead = 0
  private trailCount = 0
  private readonly wayBackOut: NavPoint = { x: 0, z: 0 }
  private bestTime = 0
  private readonly goal: DriveGoal = { x: 0, z: 0, speed: 0 }
  private readonly pilotPose: PilotPose = {
    pos: { x: 0, y: 0, z: 0 },
    linvel: { x: 0, y: 0, z: 0 },
    rot: { x: 0, y: 0, z: 0, w: 1 },
  }
  private readonly forward = new Vector3()
  private readonly normal = new Vector3()
  private readonly avoidBuf: { x: number; y: number; z: number }[] = []
  private readonly avoidPool: { x: number; y: number; z: number }[] = []
  private readonly standing: StandingThing[] = []
  private standingTime = -Infinity
  private readonly followDest: NavPoint = { x: 0, z: 0 }
  private readonly fleeDest: NavPoint = { x: 0, z: 0 }
  private readonly cavernGoal: NavPoint = { x: 0, z: 0 }
  private readonly cavernLocal = { s: 0, t: 0 }
  private readonly roadTarget = { x: 0, y: 0, z: 0 }
  private readonly clearOut = { x: 0, z: 0, swerved: false }
  private readonly solidObs = new SolidAvoidBuffer()
  private readonly trunkMargin: number
  private readonly wildlifeObs = new WildlifeAvoidBuffer()
  private readonly wildlifePad: number
  private readonly wildlifeBrake: number
  private activitySeq = 0
  private readonly minNormalY: number
  private readonly idle: PilotStatus = { stuckFor: 0, airborne: false, flipped: false }
  /**
   * Route searches are rationed across every mind on the navigator (see nav/budget.ts). A
   * choice that has to test more places than this step allows is resumed next step: this
   * holds it, and the old activity carries on meanwhile.
   */
  private readonly budget: PlanningBudget | null
  private deciding: Generator<void, void, void> | null = null

  private readonly riftTruck: boolean
  constructor(
    readonly vehicle: Vehicle,
    private readonly terrain: BotTerrain,
    /** Public for choreography (src/bots/choreo.ts), which drives it directly for a scripted shot. */
    readonly pilot: Pilot,
    private readonly options: MindOptions,
  ) {
    this.personality = options.personality ?? personalityFor(options.seed, vehicle.kind)
    this.riftTruck = vehicle.botDriven && vehicle.kind === 'cyber' && onRift()
    this.random = seededRandom(hashString(`mind:${options.seed}`))
    this.budget = options.navigator ? planningBudget(options.navigator) : null
    const g = pilot.profile.maxGrade * 1.5
    this.minNormalY = 1 / Math.sqrt(1 + g * g)
    this.trunkMargin = solidAvoidMargin(vehicle.kind)
    this.wildlifePad = wildlifeVehiclePad(vehicle.kind)
    this.wildlifeBrake = wildlifeBrakePad(vehicle.kind)
  }

  private pushAvoid(x: number, y: number, z: number): void {
    const idx = this.avoidBuf.length
    let slot = this.avoidPool[idx]
    if (!slot) { slot = { x, y, z }; this.avoidPool[idx] = slot }
    else { slot.x = x; slot.y = y; slot.z = z }
    this.avoidBuf.push(slot)
  }

  /** A short phrase for what it is doing now. */
  get caption(): string {
    const name = this.activity.kind === 'follow' ? this.activity.leader?.name : ''
    if (this.activity.kind === 'visit' && this.sight) return SIGHTS[this.sight.kind] ?? CAPTIONS.visit
    return name ? `following ${name}` : CAPTIONS[this.activity.kind]
  }

  /** The kind of place it is visiting ('vent', 'peak', 'shore'...), or null. */
  get sightKind(): string | null {
    return this.activity.kind === 'visit' ? this.sight?.kind ?? null : null
  }

  /** Share of the map's coarse cells this mind has driven through, 0..1. */
  get explored(): number {
    const side = Math.ceil(this.terrain.size / VISIT_CELL)
    return this.visits.size / (side * side)
  }

  /**
   * Go after one vehicle for a while: how a bot that cannot ram still joins the chase. With
   * `contact` (a game: taking "it", driving someone off the hill) it heads for the vehicle
   * itself, leading it, at full speed, and keeps on when it stops.
   */
  pursue(leader: Vehicle, seconds: number, contact = false): void {
    this.clearPlan(); this.begin('follow', null, leader, seconds); this.contact = contact
  }
  /** The current pursuit is for contact (see `pursue`). */
  private contact = false

  /** Get away from one vehicle for a while: what a bot does when whoever is "it" comes close. */
  flee(threat: Vehicle, seconds: number): void {
    this.clearPlan(); this.begin('flee', null, threat, seconds); this.fleeTime = 0
  }

  /**
   * Go to a place and stay inside it. `contest`: a game is being played for the place (the hill, a
   * race gate), so whoever stands in the way is fair to push. Otherwise a parked player is driven round.
   */
  hold(place: NavPoint, radius: number, seconds: number, contest = false): void {
    this.clearPlan(); this.begin('hold', { x: place.x, z: place.z, y: place.y }, null, seconds); this.holdRadius = radius; this.contesting = contest
  }
  private contesting = false

  /** Forget the current plan: after a teleport, a regenerated world, or a handover. */
  reset(): void {
    const a = this.activity
    a.kind = 'pause'; a.destination = null; a.leader = null; a.until = 0
    this.activitySeq++
    this.cancelRefresh(); this.route = null; this.waypoint = null; this.troubleFor = 0; this.bestDistance = Infinity; this.deciding = null
    this.backFromTree = this.checkProgress = 0
    this.solidObs.resetPassage()
    this.pilot.reset()
  }

  /** One physics step: decide, then write the controls into `input`. */
  step(dt: number, input: InputState, knownPos?: { x: number; y: number; z: number }): PilotStatus {
    const body = this.vehicle.body
    if (!body.isValid()) return this.idle
    if (!Number.isFinite(dt) || dt < 0) dt = 0
    this.time += dt
    this.budget?.enter(this)
    // Snapshot reads (vehicles/bodyState.ts): the numbers Rapier gives, without a new object
    // per read. Nothing in a mind's step moves a body, so none of them goes stale here.
    const state = this.vehicle.state
    const here = knownPos ?? state.translation(), v = state.linvel()
    if (!Number.isFinite(here.x) || !Number.isFinite(here.y) || !Number.isFinite(here.z)) return this.idle
    const speed = Number.isFinite(v.x) && Number.isFinite(v.z) ? Math.sqrt(v.x * v.x + v.z * v.z) : 0
    const r = state.rotation(), qx = r.x, qy = r.y, qz = r.z, qw = r.w
    this.forward.set(-2 * (qx * qz + qw * qy), -2 * (qy * qz - qw * qx), -(1 - 2 * (qx * qx + qy * qy)))
    const pp = this.pilotPose
    pp.pos.x = here.x; pp.pos.y = here.y; pp.pos.z = here.z
    pp.linvel.x = v.x; pp.linvel.y = v.y; pp.linvel.z = v.z
    pp.rot.x = qx; pp.rot.y = qy; pp.rot.z = qz; pp.rot.w = qw
    this.goal.pose = pp
    // A jump in one step is a teleport. Across the seam of a wrapping world it is a whole
    // tile, and the plan is still good once it is moved the same way; otherwise start afresh.
    const jx = here.x - this.lastX, jz = here.z - this.lastZ
    if (Number.isFinite(jx) && jx * jx + jz * jz > 900) {
      const wrap = this.terrain.wrapSize
      const sx = wrap ? Math.round(jx / wrap) * wrap : 0, sz = wrap ? Math.round(jz / wrap) * wrap : 0
      const rjx = jx - sx, rjz = jz - sz
      this.standingTime = -Infinity
      if ((sx || sz) && rjx * rjx + rjz * rjz < 900) this.shiftPlan(sx, sz)
      else this.reset()
    }
    this.lastX = here.x; this.lastZ = here.z
    const cell = this.cellOf(here.x, here.z)
    this.visits.set(cell, (this.visits.get(cell) ?? 0) + dt)
    let trailFar = this.trailCount === 0
    if (!trailFar) {
      let lastIdx = this.trailHead + this.trailCount - 1
      if (lastIdx >= 48) lastIdx -= 48
      const tdx = this.trailX[lastIdx] - here.x, tdz = this.trailZ[lastIdx] - here.z
      trailFar = tdx * tdx + tdz * tdz > 64
    }
    if (trailFar) {
      let writeIdx: number
      if (this.trailCount < 48) {
        writeIdx = this.trailHead + this.trailCount
        if (writeIdx >= 48) writeIdx -= 48
        this.trailCount++
      } else {
        writeIdx = this.trailHead
        this.trailHead = writeIdx + 1 === 48 ? 0 : writeIdx + 1
      }
      this.trailX[writeIdx] = here.x
      this.trailZ[writeIdx] = here.z
    }

    const a = this.activity
    if (a.kind === 'follow' && !a.leader?.body.isValid()) {
      // Expiring the plan alone still reaches the follow read below in this step.
      a.until = 0; a.leader = null
    }
    let followPx = 0, followPz = 0, followPy = 0, followVx = 0, followVz = 0, followSpeed = 0, followCached = false, followSeq = -1
    if (a.kind === 'follow' && a.leader) {
      // Sit a few lengths behind the leader, on a side that is stable for this driver.
      // On a wrapping world, tail the nearest image of the leader: it may be just over the seam.
      const raw = a.leader.state.translation(), wrap = this.terrain.wrapSize
      const px = wrap ? nearestImage(raw.x, here.x, wrap) : raw.x
      const pz = wrap ? nearestImage(raw.z, here.z, wrap) : raw.z
      const lv = a.leader.state.linvel(), lvSpeed = Math.sqrt(lv.x * lv.x + lv.z * lv.z)
      followPx = px; followPy = raw.y; followPz = pz; followVx = lv.x; followVz = lv.z; followSpeed = lvSpeed; followCached = true; followSeq = this.activitySeq
      const isLevi = isSolarCapableCyber(a.leader)
      const sideMag = isLevi ? 6 : 4
      const side = this.personality.mischief > 0.5 ? sideMag : -sideMag
      const fd = this.followDest
      if (this.contact) {
        // For contact: where it will be a moment from now, not a few lengths behind it.
        const fdx = px - here.x, fdz = pz - here.z
        const lead = Math.min(1.2, Math.sqrt(fdx * fdx + fdz * fdz) * 0.05)
        fd.x = px + lv.x * lead; fd.z = pz + lv.z * lead
      } else {
        // When any followed leader slows or stops, fall back to its facing heading (never
        // divide by sub-millimetre physics jitter or collapse onto the leader's centre).
        let lvx: number, lvz: number
        if (lvSpeed >= 0.5) {
          const invLs = 1 / lvSpeed
          lvx = lv.x * invLs; lvz = lv.z * invLs
        } else {
          const lr = a.leader.state.rotation()
          const fx = -2 * (lr.x * lr.z + lr.w * lr.y)
          const fz = -(1 - 2 * (lr.x * lr.x + lr.y * lr.y))
          const fl = Math.sqrt(fx * fx + fz * fz)
          if (fl > 1e-4) { lvx = fx / fl; lvz = fz / fl }
          else {
            const bdx = px - here.x, bdz = pz - here.z, bl = Math.sqrt(bdx * bdx + bdz * bdz) || 1
            lvx = bdx / bl; lvz = bdz / bl
          }
        }
        const trail = isLevi ? cyberSolarClearance(this.vehicle.kind) + 1.5 : 9.5
        fd.x = px - lvx * trail + lvz * side
        fd.z = pz - lvz * trail - lvx * side
      }
      a.destination = fd
      // A leader that has stopped is no longer leading anywhere (unless the point is to reach it,
      // or freeSpirit === 0 asks bots to stay in company). Wait until the bot actually arrives
      // within 22 m before counting idle time so a bot crossing a pond does not give up mid-way.
      const ldx = px - here.x, ldz = pz - here.z
      const nearLeader = ldx * ldx + ldz * ldz < 484
      this.leaderIdle = !this.contact && freeSpirit.value > 0 && lvSpeed < 1.5 && nearLeader ? this.leaderIdle + dt : 0
      if (this.leaderIdle > (this.pilot.profile.flies ? 10 : 4)) a.until = 0
    }
    if (a.kind === 'flee') {
      // Every couple of seconds, pick somewhere it can stand that puts distance between
      // them: straight away from the threat if that is drivable, else off to one side.
      this.fleeTime -= dt
      if (!a.leader?.body.isValid()) a.until = 0
      else if (this.fleeTime <= 0 || !a.destination) {
        this.fleeTime = 2
        const rawT = a.leader.state.translation(), wrap = this.terrain.wrapSize
        const tx = wrap ? nearestImage(rawT.x, here.x, wrap) : rawT.x
        const tz = wrap ? nearestImage(rawT.z, here.z, wrap) : rawT.z
        const tdx = tx - here.x, tdz = tz - here.z
        const distSq = tdx * tdx + tdz * tdz
        const invAway = distSq > 1e-12 ? 1 / Math.sqrt(distSq) : 0
        const ax = invAway > 0 ? -tdx * invAway : 1, az = invAway > 0 ? -tdz * invAway : 0
        a.destination = null
        for (let fi = 0; fi < FLEE_TURNS.length; fi++) {
          const fc = FLEE_COS[fi], fs = FLEE_SIN[fi]
          const x = here.x + (ax * fc - az * fs) * 110, z = here.z + (ax * fs + az * fc) * 110
          if (this.standable(x, z)) { this.fleeDest.x = x; this.fleeDest.z = z; a.destination = this.fleeDest; break }
        }
        this.cancelRefresh(); this.route = null; this.bestDistance = Infinity; this.bestTime = this.time
        if (!a.destination || distSq > 25600) a.until = 0
      }
    }
    const destination = a.destination
    let destDx = 0, destDz = 0, distance = Infinity
    if (destination) {
      destDx = destination.x - here.x; destDz = destination.z - here.z
      distance = Math.sqrt(destDx * destDx + destDz * destDz)
    }
    // A shore is admired from a little way back, not from the waterline.
    const near = a.kind === 'visit' && this.sight?.kind === 'shore' ? 28 : 10
    const arrived = destination !== null && a.kind !== 'follow' && a.kind !== 'hold' && a.kind !== 'flee' && distance < near
    // Give up on a place it has stopped getting closer to: 12 seconds without gaining 5 m.
    if (destination && a.kind !== 'follow' && a.kind !== 'hold' && a.kind !== 'flee' && !this.deciding) {
      if (distance < this.bestDistance - 5) { this.bestDistance = distance; this.bestTime = this.time }
      else if (this.time - this.bestTime > 12) { this.abandoned++; a.until = 0 }
    }
    if (this.deciding || this.time >= a.until || arrived || this.troubleFor > 6) {
      if (!this.deciding) {
        const trouble = this.troubleFor > 6
        if (trouble) this.abandoned++
        // In trouble, do not pick another place from the same bad spot: first go back the way
        // it came, which is ground it has already driven, and choose again from there.
        const back = trouble && a.kind !== 'retreat' ? this.wayBack(here) : null
        if (back) { this.clearPlan(); this.begin('retreat', back, null, 10) }
        else { this.cancelRefresh(); this.deciding = this.choose(here, speed, arrived) }
      }
      // Usually done at once; when the planning budget is spent, resumed on a later step.
      if (this.deciding?.next().done) this.deciding = null
    }

    let treeLimit = Infinity
    let controlRecovery = false
    const goal = this.goal
    goal.special = false; goal.stopWithin = undefined; goal.altitude = undefined
    goal.keepWings = false; goal.targetAltitudeY = undefined; goal.matchSpeed = undefined; goal.avoidPeers = undefined
    goal.reverse = false
    goal.placeAt = undefined; goal.rests = false
    if (this.pilot.profile.flies) goal.standing = this.standingNear(here)
    const invFlatF = 1 / (Math.sqrt(this.forward.x * this.forward.x + this.forward.z * this.forward.z) || 1)
    const fwdX = this.forward.x * invFlatF, fwdZ = this.forward.z * invFlatF
    // What is behind matters to a pilot that backs out of trouble: look two lengths back and
    // one, and forbid reversing onto anything this vehicle cannot stand on.
    // A vehicle cruising forward (> 3 m/s along its nose) is neither stuck nor reversing, so skip both probes.
    if (this.pilot.profile.flies || v.x * this.forward.x + v.z * this.forward.z > 3) {
      goal.noReverse = false
    } else {
      const bx = -fwdX, bz = -fwdZ
      goal.noReverse = !this.standable(here.x + bx * 5, here.z + bz * 5) || !this.standable(here.x + bx * 10, here.z + bz * 10)
    }
    const act = this.activity
    this.wildlifeObs.count = 0
    if (act.kind === 'pause') {
      goal.placeAt = 0; goal.rests = true
      goal.x = here.x + this.forward.x * 10; goal.z = here.z + this.forward.z * 10; goal.speed = 0; goal.stopWithin = 1e6
      if (!this.pilot.profile.flies) this.wildlifeObs.collect(here.x, here.y, here.z, 22, this.wildlifePad, this.terrain.wrapSize)
    } else if (act.kind === 'donut') {
      // A point always off to one side is a circle; full lock and a steady speed do the rest.
      goal.x = here.x + this.forward.x * 2 - this.forward.z * 6 * this.swerveSide
      goal.z = here.z + this.forward.z * 2 + this.forward.x * 6 * this.swerveSide
      goal.speed = 9
      // Never do donuts near native wildlife (#795).
      if (!this.pilot.profile.flies && this.wildlifeObs.collect(here.x, here.y, here.z, 22, this.wildlifePad, this.terrain.wrapSize) > 0 && this.wildlifeObs.hasWithin(18)) {
        act.until = 0
      }
      // A donut drifts. If it has wandered to within a few lengths of anything it cannot
      // stand on, that is the end of the show.
      for (let i = 0; i < 6; i++) if (!this.standable(here.x + HEX_COS[i] * 12, here.z + HEX_SIN[i] * 12)) { act.until = 0; break }
    } else {
      // A follow chosen this step has no offset point yet: aim at the nearest image of the leader for now.
      let target: NavPoint = here
      if (act.destination) {
        target = act.destination
      } else if (act.leader?.body.isValid()) {
        const rawL = act.leader.state.translation(), wrap = this.terrain.wrapSize
        this.followDest.x = wrap ? nearestImage(rawL.x, here.x, wrap) : rawL.x
        this.followDest.z = wrap ? nearestImage(rawL.z, here.z, wrap) : rawL.z
        target = this.followDest
      }
      if (this.pilot.profile.flies && target !== here) {
        goal.placeAt = Math.hypot(target.x - here.x, target.z - here.z)
        goal.rests = act.kind === 'hold'
      }
      this.aimFor(here, target, speed, dt)
      let aimX = this.waypoint?.x ?? target.x, aimZ = this.waypoint?.z ?? target.z
      if (act.kind === 'weave') {
        const dx = aimX - here.x, dz = aimZ - here.z, scale = Math.sin(this.time * 1.6) * 7 / (Math.sqrt(dx * dx + dz * dz) || 1)
        const wx = aimX + dz * scale, wz = aimZ - dx * scale
        // Never weave laterally into water, lava, or steep banks (#798).
        if (this.standable(wx, wz) && this.standable(here.x + dz * scale, here.z - dx * scale)) {
          aimX = wx; aimZ = wz
        }
      }
      goal.speed = this.cruiseSpeed(act, distance)
      this.passageSpeed = Infinity
      let clear: { x: number; z: number; swerved: boolean } | null
      if (act.kind === 'retreat') {
        if (!this.pilot.profile.flies) this.wildlifeObs.collect(here.x, here.y, here.z, 22, this.wildlifePad, this.terrain.wrapSize)
        this.clearOut.x = aimX; this.clearOut.z = aimZ; this.clearOut.swerved = true
        clear = this.clearOut
      } else {
        clear = this.steerClear(here, aimX, aimZ, speed, fwdX, fwdZ, distance)
      }
      // In a grove the forward safety envelope can overlap both sides of
      // a passable opening. Only a contact or lack of progress calls for reverse.
      const inPassage = this.passageSpeed < Infinity
      const nosePinned = !inPassage && !this.pilot.profile.flies && speed < 2.2 && !goal.noReverse
        ? this.solidObs.nearestAhead(fwdX, fwdZ, 3.25)
        : null
      const wildlifeHold = !clear && this.wildlifeObs.count > 0 && this.wildlifeObs.hasWithin(16)
      if (clear && !nosePinned) {
        goal.x = clear.x; goal.z = clear.z
        if (clear.swerved) goal.speed = Math.min(goal.speed, 6.5)
        else if (!this.pilot.profile.flies && this.solidObs.hasClose(3.0)) goal.speed = Math.min(goal.speed, 7.5)
      }
      else {
        // Nothing ahead is drivable (or nose is pinned against a trunk): back away cleanly
        // (steering off any trunk right on the nose) and count the trouble.
        const blocked = nosePinned ?? (!this.pilot.profile.flies ? this.solidObs.nearestAhead(fwdX, fwdZ, 4.5) : null)
        if (blocked) {
          // Aim rear-quarter away from the trunk's side so the pilot turns off it while backing out.
          const away = blocked.side >= 0 ? -1 : 1
          const rx = -fwdZ * away, rz = fwdX * away
          goal.x = here.x - fwdX * 8 + rx * 5
          goal.z = here.z - fwdZ * 8 + rz * 5
        } else {
          goal.x = here.x - fwdX * 10; goal.z = here.z - fwdZ * 10
        }
        goal.speed = wildlifeHold ? WILDLIFE_GENTLE_SPEED : 4
        if (!this.pilot.profile.flies && !wildlifeHold && (nosePinned || speed < 2.5)) goal.reverse = true
      }
      const atRest = (act.kind === 'follow' && distance < (followSpeed < 2.5 ? 3 : 6))
        || (act.kind === 'hold' && distance < this.holdRadius * 0.6)
      if (inPassage && !atRest) {
        const hull = hullOf(body)
        const forward = v.x * fwdX + v.z * fwdZ
        const gap = this.solidObs.trunkGap(fwdX, fwdZ, hull.halfWidth, hull.halfLength)
        const wheeled = this.vehicle.kind !== 'hovercraft'
        if (!wheeled || goal.noReverse || this.time > this.backUntil) this.backFromTree = 0
        if (!this.checkProgress || (here.x - this.progressX) ** 2 + (here.z - this.progressZ) ** 2 >= 1) {
          this.progressX = here.x; this.progressZ = here.z
          this.checkProgress = this.time + 2
        }
        if (wheeled && !goal.noReverse && !this.backFromTree &&
            (this.time >= this.checkProgress || (gap < 0.25 && this.vehicle.touchingSolid(true)))) {
          this.solidObs.abandonPassage(this.time)
          this.backSide = -this.swerveSide
          this.backFromTree = 2 * hull.halfLength
          this.backUntil = this.time + 2
        }
        if (this.backFromTree > 0) {
          this.checkProgress = 0
          this.backFromTree = Math.max(0, this.backFromTree + Math.min(0, forward) * dt)
          this.swerveSide = this.backSide
          goal.x = here.x - fwdX * 8 - fwdZ * this.backSide * 5
          goal.z = here.z - fwdZ * 8 + fwdX * this.backSide * 5
          goal.reverse = true
          goal.speed = 4
        } else {
          // Mind owns recovery here. The pilot's shorter timeout would
          // otherwise interrupt an open turn. Leave room for pedal response.
          controlRecovery = wheeled
          const room = Math.max(0, gap - 0.3 - 0.15 * speed)
          treeLimit = Math.min(this.passageSpeed, Math.max(1.5, Math.sqrt(8 * room)))
          goal.speed = Math.min(goal.speed, treeLimit)
        }
      } else {
        this.checkProgress = this.backFromTree = 0
      }
      this.troubleFor = clear || wildlifeHold ? Math.max(0, this.troubleFor - dt) : this.troubleFor + dt
      if (act.kind === 'follow' && !this.contact && act.leader && followSpeed < 2.5 && !this.pilot.profile.flies) {
        // Stopped or nearly stopped leader: engage smooth braking well before the stand-off slot
        // so air-cushion Hovercrafts and ground bots never skid into a parked player or Leviathan.
        const slowRange = isSolarCapableCyber(act.leader) ? 18 : 16
        if (distance < slowRange) {
          goal.stopWithin = 3.0
          goal.speed = Math.min(goal.speed, Math.max(2, distance * 0.7))
        }
        if (distance < 6) { goal.x = target.x; goal.z = target.z }
      } else if (act.kind === 'follow' && distance < 6) {
        goal.stopWithin = 6; goal.x = target.x; goal.z = target.z
      }
      // On the hill: stop well inside the zone and stay, rather than circling its centre.
      if (act.kind === 'hold' && distance < this.holdRadius * 0.6) { goal.stopWithin = this.holdRadius * 0.6; goal.x = target.x; goal.z = target.z }
      // Coming in to a hold: slow on the pilot's own stopping profile, so it reaches the stop
      // zone above at a crawl. Run in at cruise speed, a jet crossed the zone at 14 m/s and swung
      // 30 m past, back and forth, for as long as it held (25 November 2026).
      else if (act.kind === 'hold' && this.pilot.profile.stopAccel) {
        const left = Math.max(0, distance - this.holdRadius * 0.6)
        goal.speed = Math.min(goal.speed, Math.sqrt(2 * this.pilot.profile.stopAccel * left) + 1)
      }
      if (act.kind === 'flee') goal.speed = Math.max(goal.speed, 16)
    }
    if (this.pilot.profile.flies && act.kind !== 'pause') {
      // An aircraft must be above the ground ahead before it gets there. Look along the way
      // it is going: hold a height that clears the highest ground within reach, and slow
      // down in proportion to how fast that ground rises, because it can only climb so quickly.
      const dx = goal.x - here.x, dz = goal.z - here.z, invD = 1 / (Math.sqrt(dx * dx + dz * dz) || 1), ux = dx * invD, uz = dz * invD, base = this.surface(here.x, here.z)
      let top = base, grade = 0
      for (let i = 0; i < FLIGHT_LOOK_REACHES.length; i++) {
        const reach = FLIGHT_LOOK_REACHES[i]
        const h = this.surface(here.x + ux * reach, here.z + uz * reach)
        top = Math.max(top, h); grade = Math.max(grade, (h - base) / reach)
      }
      // Enough to clear a steep cone ahead. Towers are kept out of it by never being a destination and by the wall check.
      goal.altitude = this.pilot.profile.cruiseAltitude + Math.min(60, top - base)
      if (grade > 0.2) goal.speed = Math.max(3, Math.min(goal.speed, 3 / grade))
    }
    if (this.pilot.profile.flies && this.options.others) {
      this.avoidBuf.length = 0
      const wrap = this.terrain.wrapSize
      const others = this.options.others()
      for (let i = 0; i < others.length; i++) {
        const other = others[i]
        if (other === this.vehicle || !other.body.isValid()) continue
        // Another vehicle, read through its snapshot (bodyState.ts): each bot reads every one each step.
        const p = other.state.translation()
        if (Math.abs(p.y - here.y) >= 20) continue
        const ox = wrap ? nearestImage(p.x, here.x, wrap) : p.x
        const oz = wrap ? nearestImage(p.z, here.z, wrap) : p.z
        const odx = ox - here.x, odz = oz - here.z
        if (odx * odx + odz * odz < 1225) {
          this.pushAvoid(ox, p.y, oz)
        }
      }
      if (this.avoidBuf.length) goal.avoidPeers = this.avoidBuf
    }
    // Wings for straight legs, overhead passes, and Explore aerial dogfighting.
    if (this.pilot.profile.flies && jetForwardFlight.value) {
      if (act.kind === 'follow' && !this.contact && freeSpirit.value > 0 && act.leader?.body.isValid()) {
        const reuse = followCached && this.activitySeq === followSeq
        let lpX: number, lpY: number, lpZ: number, lvx: number, lvz: number, leaderSpeed: number
        if (reuse) {
          lpX = followPx; lpY = followPy; lpZ = followPz; lvx = followVx; lvz = followVz; leaderSpeed = followSpeed
        } else {
          const wrap = this.terrain.wrapSize
          const rawP = act.leader.state.translation()
          lpX = wrap ? nearestImage(rawP.x, here.x, wrap) : rawP.x
          lpY = rawP.y
          lpZ = wrap ? nearestImage(rawP.z, here.z, wrap) : rawP.z
          const lv = act.leader.state.linvel()
          lvx = lv.x; lvz = lv.z
          leaderSpeed = Math.sqrt(lvx * lvx + lvz * lvz)
        }
        const leaderAgl = lpY - this.surface(lpX, lpZ)
        if (act.leader.kind === 'jet' && leaderAgl > 8 && leaderSpeed > 16) {
          const tx = lpX + lvx, tz = lpZ + lvz
          const dx = tx - here.x, dz = tz - here.z, invD = 1 / (Math.sqrt(dx * dx + dz * dz) || 1)
          const sideScale = (this.personality.mischief >= 0.5 ? 18 : -18) * invD
          goal.x = tx - dz * sideScale
          goal.z = tz + dx * sideScale
          goal.stopWithin = undefined
          goal.special = true
          goal.keepWings = true
          goal.altitude = Math.max(26, leaderAgl)
          goal.targetAltitudeY = lpY + 4
          goal.matchSpeed = Math.max(34, Math.min(85, Math.max(jetCruiseSpeed.value, leaderSpeed + 6)))
        } else {
          const ldx = lpX - here.x, ldz = lpZ - here.z, ld = Math.sqrt(ldx * ldx + ldz * ldz) || 1
          const speedNow = Math.max(speed, 1)
          const passed = (v.x * ldx + v.z * ldz) < -0.5 * ld * speedNow && ld > 150
          if (passed) this.passSide = -this.passSide
          let dirX: number, dirZ: number
          if (ld < 55 && speed > 8) { const invSp = 1 / speed; dirX = v.x * invSp; dirZ = v.z * invSp }
          else { const invLd = 1 / ld; dirX = ldx * invLd; dirZ = ldz * invLd }
          const tx = lpX + dirX * 170 - dirZ * (this.passSide * 22)
          const tz = lpZ + dirZ * 170 + dirX * (this.passSide * 22)
          goal.x = tx; goal.z = tz
          goal.stopWithin = undefined
          goal.special = true
          goal.keepWings = true
          goal.altitude = 26 + this.personality.boldness * 10
          goal.speed = Math.max(goal.speed, jetCruiseSpeed.value)
        }
      } else if (destination && act.kind !== 'follow' && act.kind !== 'pause') {
        const threshold = act.kind === 'hold' ? 400 : 180
        if (distance > threshold) {
          // Offer a long aim only when the corridor is clear and the nose is roughly aligned.
          const d = distance || 1, invD = 1 / d
          const reach = Math.min(d, 260), x = here.x + destDx * invD * reach, z = here.z + destDz * invD * reach
          const alignMin = act.kind === 'hold' ? 0.85 : 0.72
          const aligned = (this.forward.x * destDx + this.forward.z * destDz) * invD > alignMin
          if (aligned && this.crossable(here.x, here.z, x, z, here.y)) {
            goal.x = x; goal.z = z; goal.altitude = Math.max(32, goal.altitude ?? 0); goal.special = true
            if (act.kind !== 'hold') {
              goal.speed = Math.max(goal.speed, jetCruiseSpeed.value)
              goal.keepWings = true
            }
          }
        }
      }
    }
    // Never park, drift, or linger inside a stopped Cyber Leviathan's 3x3 solar canopy clearance
    // (#695) or inside a stopped vehicle's hull standoff envelope (e.g. a parked player on Pad 0).
    if (!this.pilot.profile.flies && !this.contact && this.options.others) {
      const leviClear = cyberSolarClearance(this.vehicle.kind)
      const isHover = this.vehicle.kind === 'hovercraft'
      const humanClear = isHover ? 8.5 : 6.5
      const peerClear = isHover ? 6.8 : 5.5
      const wrap = this.terrain.wrapSize
      const others = this.options.others()
      const holding = act.kind === 'hold' ? act.destination : null
      let nearestX = 0, nearestZ = 0, nearestClear = 0, worstMargin = Infinity, foundStopped = false, roundIt = false
      for (let i = 0; i < others.length; i++) {
        const other = others[i]
        if (other === this.vehicle || !other.body.isValid()) continue
        const isLevi = isSolarCapableCyber(other)
        // Contesting a hill or a race gate, only the Cyber Leviathan's solar clearance is kept. Sent
        // anywhere else, a bot keeps clear of a parked player too, unless it was sent to that player's side.
        if (!isLevi && holding && (this.contesting || other.botDriven)) continue
        const ov = other.state.linvel()
        const maxVelSq = isLevi ? 6.25 : 4.0
        if (ov.x * ov.x + ov.z * ov.z > maxVelSq) continue
        const op = other.state.translation()
        if (Math.abs(op.y - here.y) > 4.5) continue
        const ox = wrap ? nearestImage(op.x, here.x, wrap) : op.x
        const oz = wrap ? nearestImage(op.z, here.z, wrap) : op.z
        const dx = here.x - ox, dz = here.z - oz
        const dSq = dx * dx + dz * dz
        const reqClear = isLevi ? leviClear : (!other.botDriven ? humanClear : peerClear)
        if (!isLevi && holding) {
          const px = holding.x - op.x, pz = holding.z - op.z
          const ex = wrap ? nearestImage(px, 0, wrap) : px, ez = wrap ? nearestImage(pz, 0, wrap) : pz
          if (ex * ex + ez * ez < reqClear * reqClear) continue
        }
        if (dSq < reqClear * reqClear) {
          const margin = Math.sqrt(dSq) - reqClear
          if (margin < worstMargin) {
            worstMargin = margin
            nearestX = ox; nearestZ = oz; nearestClear = reqClear
            foundStopped = true; roundIt = !isLevi
          }
        }
      }
      if (foundStopped) {
        const dx = here.x - nearestX, dz = here.z - nearestZ
        const d = Math.sqrt(dx * dx + dz * dz)
        let ax: number, az: number
        if (d > 0.25) { ax = dx / d; az = dz / d }
        else { ax = this.forward.x; az = this.forward.z }
        if (holding && roundIt) {
          // On its way somewhere: round the parked one on the side it is already on, not back the way it came.
          const tx = (wrap ? nearestImage(holding.x, nearestX, wrap) : holding.x) - nearestX, tz = (wrap ? nearestImage(holding.z, nearestZ, wrap) : holding.z) - nearestZ
          const turn = ax * tz - az * tx >= 0 ? HOLD_ROUND : -HOLD_ROUND
          const cs = Math.cos(turn), sn = Math.sin(turn), rx = ax * cs - az * sn
          az = ax * sn + az * cs; ax = rx
        }
        const scootDist = nearestClear + 3.5
        let destX = nearestX + ax * scootDist, destZ = nearestZ + az * scootDist
        for (let si = 0; si < SCOOT_COS.length; si++) {
          const cs = SCOOT_COS[si], sn = SCOOT_SIN[si]
          const rx = ax * cs - az * sn, rz = ax * sn + az * cs
          const cx = nearestX + rx * scootDist, cz = nearestZ + rz * scootDist
          if (this.standable(cx, cz)) { destX = cx; destZ = cz; break }
        }
        goal.x = destX; goal.z = destZ
        goal.speed = isHover ? 10 : 8
        goal.stopWithin = 2.0
        // A wheeled bot standing nose to the parked one swings through it if it drives off forwards:
        // it backs out first (#542: one rolled a player's empty buggy 11 m while they were building).
        // With it behind, it drives straight off and never backs up, and waits where a trunk or a drop is in the way (#1200).
        const boxedIn = !isHover && this.turnSweeps(here, fwdX, fwdZ, destX, destZ, nearestX, nearestZ, nearestClear * 0.6)
        if (boxedIn && dx * fwdX + dz * fwdZ > 0) {
          goal.noReverse = true; goal.reverse = false
          this.solidObs.collect(this.terrain, here.x, here.z, 6, this.trunkMargin)
          const mx = here.x + fwdX * 2.5, mz = here.z + fwdZ * 2.5
          const open = this.crossable(here.x, here.z, mx, mz) && this.crossable(mx, mz, mx + fwdX * 2.5, mz + fwdZ * 2.5)
          if (!open || this.solidObs.nearestAhead(fwdX, fwdZ, 3.25)) goal.speed = 0
          else { goal.x = here.x + fwdX * 6; goal.z = here.z + fwdZ * 6 }
        } else if (boxedIn && goal.noReverse && !this.standable(here.x - fwdX * 5, here.z - fwdZ * 5)) goal.speed = 0
        else { goal.noReverse = false; goal.reverse = boxedIn }
        if (act.kind === 'pause') act.until = 0
      }
    }
    // Native wildlife personal-space guard (#795): never crowd, speed past, or intrude into
    // any native animal's protected bubble, regardless of mode (Explore, Tag, Hill, Follow).
    let wildlifeYielding = false
    let wildlifeSpeedLimit = Infinity
    if (!this.pilot.profile.flies && this.wildlifeObs.count > 0) {
      const wg = this.wildlifeObs.evaluateGuard(fwdX, fwdZ, v.x, v.z, this.wildlifeBrake)
      wildlifeSpeedLimit = wg.speedLimit
      if (wg.intruding) {
        wildlifeYielding = true
        const awayDot = fwdX * wg.awayX + fwdZ * wg.awayZ
        const escapeDist = 11
        let escX = here.x + wg.awayX * escapeDist
        let escZ = here.z + wg.awayZ * escapeDist
        for (let si = 0; si < SCOOT_COS.length; si++) {
          const cs = SCOOT_COS[si], sn = SCOOT_SIN[si]
          const rx = wg.awayX * cs - wg.awayZ * sn, rz = wg.awayX * sn + wg.awayZ * cs
          const cx = here.x + rx * escapeDist, cz = here.z + rz * escapeDist
          if (this.standable(cx, cz) && !this.wildlifeObs.pointInsideProtected(rx * escapeDist, rz * escapeDist, 1.0)) {
            escX = cx; escZ = cz
            break
          }
        }
        goal.x = escX; goal.z = escZ
        const reverseClear = !goal.noReverse && !this.wildlifeObs.pointInsideProtected(-fwdX * 5, -fwdZ * 5, 0.5)
        // Always back out or roll out strictly below the 3.5 m/s wildlife etiquette limit (#795).
        const escapeSpeed = WILDLIFE_GENTLE_SPEED
        wildlifeSpeedLimit = escapeSpeed
        if (awayDot < -0.15 && reverseClear) {
          goal.speed = escapeSpeed
          goal.reverse = true
          goal.stopWithin = undefined
        } else if (awayDot >= -0.15) {
          goal.speed = escapeSpeed
          goal.reverse = false
          goal.stopWithin = 2.0
        } else {
          // Boxed in behind by another animal or drop-off: hold calmly still instead of backing into wildlife.
          goal.x = here.x + fwdX * 6; goal.z = here.z + fwdZ * 6
          goal.speed = 0
          goal.reverse = false
          goal.stopWithin = 1e6
          wildlifeSpeedLimit = 0
        }
        this.troubleFor = Math.max(0, this.troubleFor - dt)
      } else if (wg.yielding) {
        wildlifeYielding = true
        goal.x = here.x + fwdX * 6; goal.z = here.z + fwdZ * 6
        goal.speed = 0
        goal.stopWithin = 1e6
        goal.reverse = false
        this.troubleFor = Math.max(0, this.troubleFor - dt)
      } else if (wg.speedLimit < goal.speed) {
        goal.speed = Math.min(goal.speed, wg.speedLimit)
      }
    }
    // A deliberate stop is never a failed gap. Let the animal guard
    // decide whether backing away is safe before inhibiting pilot recovery.
    if (wildlifeYielding || act.kind === 'pause' || goal.speed === 0 && treeLimit !== 0) {
      this.checkProgress = this.backFromTree = 0
      treeLimit = Infinity
    } else if (controlRecovery && !goal.reverse) goal.noReverse = true
    const status = this.pilot.drive(goal, input, dt)
    if ((treeLimit === 0 || speed > treeLimit + 0.15) && input.y >= 0) {
      input.y = 0
      input.brakes = true
    }
    // Bypass ground-pilot coast hysteresis near wildlife so bots always stay < 3.5 m/s within 10 m,
    // whether driving forward or backing out (#795).
    if (!this.pilot.profile.flies && wildlifeSpeedLimit < Infinity && speed > wildlifeSpeedLimit + 0.2) {
      input.y = 0
      input.brakes = true
    }
    if (!wildlifeYielding && (status.stuckFor > 3 || status.flipped)) this.troubleFor += dt
    return status
  }

  // ---- choosing what to do -----------------------------------------------------------

  private shiftPlan(dx: number, dz: number): void {
    // Destinations may be shared objects (a road point, a place of interest): move a copy.
    if (this.activity.destination) this.activity.destination = { ...this.activity.destination, x: this.activity.destination.x + dx, z: this.activity.destination.z + dz }
    for (let i = 0; i < this.trailCount; i++) {
      const idx = (this.trailHead + i) % 48
      this.trailX[idx] += dx
      this.trailZ[idx] += dz
    }
    // Routes and road waypoints are asked for again rather than moved: they are cheap. A
    // choice still being made weighed places in the old frame: make it again.
    this.cancelRefresh(); this.route = null; this.waypoint = null; this.waypointTime = 0; this.deciding = null
  }

  private clearPlan(): void {
    this.deciding = null; this.cancelRefresh(); this.route = null; this.waypoint = null; this.troubleFor = 0; this.bestDistance = Infinity; this.bestTime = this.time
  }

  /** A point about 40 m back along its own trail, or null if it has barely moved. */
  private wayBack(here: { x: number; z: number }): NavPoint | null {
    for (let i = this.trailCount - 1; i >= 0; i--) {
      const idx = (this.trailHead + i) % 48
      const cx = this.trailX[idx], cz = this.trailZ[idx]
      const dx = cx - here.x, dz = cz - here.z
      if (dx * dx + dz * dz > 1600) {
        this.trailCount = i + 1
        this.wayBackOut.x = cx; this.wayBackOut.z = cz
        return this.wayBackOut
      }
    }
    return null
  }

  /**
   * Pick the next activity. A generator: each place it weighs is checked with a route search,
   * and when this step's share of searches is spent it yields and is resumed next step, with
   * the same random draws in the same order. The old activity carries on until it commits.
   */
  private *choose(here: { x: number; z: number }, speed: number, arrived: boolean): Generator<void, void, void> {
    const p = this.personality, r = this.random
    // Having got somewhere, the patient stop to look; the restless do not.
    if (arrived && this.lastKind !== 'pause' && r() < 0.25 + p.patience * 0.5) {
      return this.commit('pause', null, null, 1.5 + r() * 2.5)
    }
    let roomy = false
    if (speed < 12 && !this.pilot.profile.flies) {
      roomy = this.terrain.normalAt(here.x, here.z, this.normal).y > 0.96
      if (roomy) for (let i = 0; i < 6; i++) if (!this.standable(here.x + HEX_COS[i] * 28, here.z + HEX_SIN[i] * 28)) { roomy = false; break }
    }
    const leader = this.pickLeader(here)
    const road = this.pickRoadPoint(here)
    const summit = this.pickSummit()
    const options: [ActivityKind, number][] = [
      ['explore', 1 + p.curiosity * 1.5],
      ['road', road ? 0.8 + p.patience : 0],
      ['summit', summit ? 0.3 + p.boldness * 0.8 : 0],
      ['visit', this.options.places ? 0.7 + p.curiosity : 0],
      ['follow', leader ? p.sociability * (this.riftTruck && !leader.botDriven ? 3 : 1.6) : 0],
      // Stunts are for wheels and skirts; an aircraft showing off near a mountain ends badly.
      ['donut', roomy && speed < 12 && !this.pilot.profile.flies ? p.mischief * 0.7 : 0],
      ['weave', this.pilot.profile.flies ? 0 : p.mischief * 0.5],
    ]
    let total = 0
    for (const o of options) { if (o[0] === this.lastKind) o[1] *= o[0] === 'explore' ? 0.6 : 0.15; total += o[1] }
    let roll = r() * total, kind: ActivityKind = 'explore', found: Reach
    for (const [k, w] of options) { roll -= w; if (roll <= 0) { kind = k; break } }
    if (kind === 'road' && (found = yield* this.reachable(here, road!))) return this.commit('road', road, null, 90, found.route)
    if (kind === 'summit' && (found = yield* this.reachable(here, summit!))) return this.commit('summit', summit, null, 150, found.route)
    if (kind === 'visit') {
      const sight = this.pickSight(here)
      if (sight && (found = yield* this.reachable(here, sight))) { this.commit('visit', sight, null, 120, found.route); this.sight = sight; return }
    }
    if (kind === 'follow') return this.commit('follow', null, leader, 20 + r() * 30)
    if (kind === 'donut') { this.swerveSide = r() < 0.5 ? 1 : -1; return this.commit('donut', null, null, 3.5 + r() * 3) }
    // A few tries at somewhere new that the planner agrees can be reached.
    for (let i = 0; i < 3; i++) {
      const place = this.pickFrontier(here)
      if (place && (found = yield* this.reachable(here, place))) return this.commit(kind === 'weave' ? 'weave' : 'explore', place, null, kind === 'weave' ? 12 + r() * 10 : 75, found.route)
    }
    if (road && (found = yield* this.reachable(here, road))) return this.commit('road', road, null, 90, found.route)
    this.commit('pause', null, null, 2)
  }

  /**
   * Ask the planner before committing to a place, and return the route if there is one so
   * it is not searched for again. Waits for a share of the planning budget first.
   */
  private *reachable(here: { x: number; z: number }, place: NavPoint): Generator<void, Reach, void> {
    const navigator = this.options.navigator
    if (!navigator) return { route: null }
    // Waiting moves the vehicle a little: plan from where it is when the search runs.
    while (!this.mayPlan()) { yield; here = this.vehicle.body.translation() }
    const route = yield* planRoute(navigator, here, place, this.pilot.profile)
    const end = route?.points[route.points.length - 1]
    if (!route || !end || (!route.reached && (end.x - place.x) * (end.x - place.x) + (end.z - place.z) * (end.z - place.z) > 625)) return null
    return { route }
  }

  /** May this mind run a route search now? Aircraft routes are straight lines, never searched. */
  private mayPlan(): boolean {
    return this.pilot.profile.flies || !this.budget || this.budget.take()
  }

  /** Drop the old plan and start a new activity, keeping the route the choice found. */
  private commit(kind: ActivityKind, destination: NavPoint | null, leader: Vehicle | null, seconds: number, route: Route | null = null): void {
    this.clearPlan()
    if (route) { this.adopt(route); this.routeTime = 4 }
    this.begin(kind, destination, leader, seconds)
  }

  private begin(kind: ActivityKind, destination: NavPoint | null, leader: Vehicle | null, seconds: number): void {
    const a = this.activity
    a.kind = kind; a.destination = destination; a.leader = leader; a.until = this.time + seconds
    this.activitySeq++
    this.contact = false
    this.leaderIdle = 0
    this.lastKind = kind
  }

  /** Somewhere drivable it has seen little of, biased to the way it is already facing. */
  private pickFrontier(here: { x: number; z: number }): NavPoint | null {
    const heading = Math.atan2(this.forward.z, this.forward.x), p = this.personality
    const minR = this.pilot.profile.flies ? 220 : 70, spanR = this.pilot.profile.flies ? 340 : 230
    let found = false, bestX = 0, bestZ = 0, bestScore = -Infinity
    const hereY = this.terrain.heightAt(here.x, here.z)
    for (let i = 0; i < 16; i++) {
      const angle = heading + (this.random() - 0.5) * Math.PI * 1.6, radius = minR + this.random() * spanR
      const x = here.x + Math.cos(angle) * radius, z = here.z + Math.sin(angle) * radius
      if (!this.standable(x, z)) continue
      const seen = this.visits.get(this.cellOf(x, z)) ?? 0
      const climb = (this.terrain.heightAt(x, z) - hereY) / radius
      const score = (1 + p.curiosity * 2) / (1 + seen * 0.2) + climb * (p.boldness - 0.3) * 4 + this.random() * 0.5
      if (score > bestScore) { bestScore = score; bestX = x; bestZ = z; found = true }
    }
    return found ? { x: bestX, z: bestZ } : null
  }

  /** A point on some road, well away from here, preferring roads it has not driven. */
  private pickRoadPoint(here: { x: number; z: number }): NavPoint | null {
    let best: NavPoint | null = null, bestScore = -Infinity
    for (const road of roadPaths(this.terrain)) {
      const points = 'points' in road ? road.points : road
      if (points.length < 2) continue
      for (let i = 0; i < 3; i++) {
        const point = points[Math.floor(this.random() * points.length)]
        const pdx = point.x - here.x, pdz = point.z - here.z, dSq = pdx * pdx + pdz * pdz
        if (dSq < 14400) continue
        const d = Math.sqrt(dSq)
        // Prefer road it has not driven and road that lies ahead: doubling straight back
        // along the way it came looks aimless.
        const ahead = (pdx * this.forward.x + pdz * this.forward.z) / d
        const score = 1 / (1 + (this.visits.get(this.cellOf(point.x, point.z)) ?? 0) * 0.2) + this.random() * 0.6 - d / 4000 + ahead * 0.4
        if (score > bestScore) { bestScore = score; best = point }
      }
    }
    return best
  }

  /** A place of interest at a sensible distance that it has not been to. */
  private pickSight(here: { x: number; z: number }): Place | null {
    const places = this.options.places?.()
    if (!places) return null
    let best: Place | null = null, bestScore = -Infinity
    for (let i = 0; i < places.length; i++) {
      const place = places[i]
      if (place.kind === 'summit' || place.kind === 'road-mid') continue
      const pdx = place.x - here.x, pdz = place.z - here.z, dSq = pdx * pdx + pdz * pdz
      if (dSq < 8100 || dSq > 490000) continue
      const d = Math.sqrt(dSq)
      const score = 1 / (1 + (this.visits.get(this.cellOf(place.x, place.z)) ?? 0)) + this.random() * 0.8 - Math.abs(d - 300) / 800
      if (score > bestScore) { bestScore = score; best = place }
    }
    return best
  }

  private pickSummit(): NavPoint | null {
    const s = this.terrain.summit?.()
    if (!s) return null
    if (s.landing) {
      const rim = this.terrain.roadPaths?.().find(road => road.kind === 'rim')
      const point = rim?.points.length ? rim.points[Math.floor(this.random() * rim.points.length)] : s.landing
      return (this.visits.get(this.cellOf(point.x, point.z)) ?? 0) > 20 ? null : point
    }
    const angle = this.random() * Math.PI * 2
    const point = { x: s.x + Math.cos(angle) * s.rimRadius, z: s.z + Math.sin(angle) * s.rimRadius, y: s.rimHeight }
    return (this.visits.get(this.cellOf(point.x, point.z)) ?? 0) > 20 ? null : point
  }

  private pickLeader(here: { x: number; z: number }): Vehicle | null {
    const others = this.options.others?.()
    if (!others) return null
    let best: Vehicle | null = null, bestDistSq = 160000
    const wrap = this.terrain.wrapSize
    for (let i = 0; i < others.length; i++) {
      const other = others[i]
      if (other === this.vehicle || !other.body.isValid()) continue
      const p = other.state.translation(), v = other.state.linvel()
      if (v.x * v.x + v.z * v.z < 9) continue
      const px = wrap ? nearestImage(p.x, here.x, wrap) : p.x
      const pz = wrap ? nearestImage(p.z, here.z, wrap) : p.z
      const pdx = px - here.x, pdz = pz - here.z
      const dSq = pdx * pdx + pdz * pdz
      // Someone going somewhere, not someone parked or already on our bumper: tailing a
      // vehicle that is itself chasing us turns into two cars circling each other.
      if (dSq < 400) continue
      // Join a nearby moving driver before falling in behind another truck.
      if (this.riftTruck && !other.botDriven && dSq < 120 * 120) return other
      if (dSq >= bestDistSq) continue
      bestDistSq = dSq; best = other
    }
    return best
  }

  // ---- getting there -----------------------------------------------------------------

  /**
   * When an exterior ground bot aims for a point buried inside a carved hillside cavern
   * (e.g., following a player who drove underground or visiting a cavern POI), the heightfield
   * above that (x, z) is an unreachable steep hillside. Route to the cavern's exterior mouth
   * apron instead so A* finds a real entrance route instead of flooding the whole island (#408).
   */
  private cavernRouteTarget(here: { x: number; y: number; z: number }, target: NavPoint): NavPoint {
    if (this.pilot.profile.flies) return target
    const caverns = this.terrain.data?.caverns
    if (!caverns?.length) return target
    const wrap = this.terrain.wrapSize ?? 0
    const targetY = target.y ?? (this.activity.kind === 'follow' ? this.activity.leader?.state.translation().y : undefined)
    for (let i = 0; i < caverns.length; i++) {
      const c = caverns[i]
      const tx = wrap > 0 ? nearestImage(target.x, c.centreX, wrap) : target.x
      const tz = wrap > 0 ? nearestImage(target.z, c.centreZ, wrap) : target.z
      const dx = tx - c.centreX, dz = tz - c.centreZ
      const bound = (c.clearRadius ?? 60) + 8
      if (dx * dx + dz * dz > bound * bound) continue
      toLocal(c, tx, tz, this.cavernLocal)
      if (this.cavernLocal.s <= 2 || planDistance(c, this.cavernLocal.s, this.cavernLocal.t) >= 4) continue
      // Only redirect if the target is actually underground (or has no elevation, like a cavern POI).
      if (targetY !== undefined && targetY >= this.terrain.heightAt(tx, tz) - 4) continue
      // If this bot is already inside the same cavern, leave the target untouched.
      const hx = wrap > 0 ? nearestImage(here.x, c.centreX, wrap) : here.x
      const hz = wrap > 0 ? nearestImage(here.z, c.centreZ, wrap) : here.z
      toLocal(c, hx, hz, this.cavernLocal)
      if (this.cavernLocal.s > 0 && planDistance(c, this.cavernLocal.s, this.cavernLocal.t) < 4
          && here.y < this.terrain.heightAt(hx, hz) - 4) return target
      const apron = c.apron ?? 12
      const mx = c.x - c.dirX * apron
      const mz = c.z - c.dirZ * apron
      this.cavernGoal.x = wrap > 0 ? nearestImage(mx, here.x, wrap) : mx
      this.cavernGoal.z = wrap > 0 ? nearestImage(mz, here.z, wrap) : mz
      return this.cavernGoal
    }
    return target
  }

  /** Whether the planner can deliver the drive to `target`. It is a whole search, or two: ask for one bot at a time. */
  *hasRoadTo(target: NavPoint): Generator<void, boolean, void> {
    const { navigator } = this.options, half = (this.terrain.wrapSize ?? 0) / 2
    if (!navigator) return true
    // The planner's map ends at the world's seam, and a road to a place beyond it is planned to the edge. So ask again
    // from where that comes out on the other side, or a cave with a ridge in front of it over there passes for reachable.
    const over = (to: number, end: number) => half > 0 && Math.abs(to) > half ? -Math.sign(to) * (half - 2) : end
    const home = (to: number) => half > 0 && Math.abs(to) > half ? to - Math.sign(to) * half * 2 : to
    let from: NavPoint = this.vehicle.body.translation(), to = target
    for (let leg = 0; leg < 2; leg++) {
      const route = yield* planRoute(navigator, from, to, this.pilot.profile)
      const end = route?.points[route.points.length - 1]
      if (!route || !end) return false
      if (endsNear(route, to)) return true
      if (!route.reached) return false
      from = { x: over(to.x, end.x), y: end.y, z: over(to.z, end.z) }
      to = { x: home(to.x), y: to.y, z: home(to.z) }
    }
    return false
  }

  private cancelRefresh(): void {
    this.refresh?.return()
    this.refresh = null
  }

  /** The bot can pass several waypoints before a queued route arrives. */
  private adopt(route: Route | null): void {
    this.route = route
    this.routeIndex = 0
    if (!route || !this.options.navigator?.plan) return
    const here = this.vehicle.body.translation()
    let best = Infinity
    for (let i = 0; i < route.points.length; i++) {
      const dx = route.points[i].x - here.x, dz = route.points[i].z - here.z
      const distance = dx * dx + dz * dz
      if (distance < best) { this.routeIndex = i; best = distance }
    }
  }

  private *refreshRoute(navigator: Navigator, here: NavPoint, target: NavPoint): Generator<void, void, void> {
    const route = yield* planRoute(navigator, here, target, this.pilot.profile)
    this.adopt(route)
    this.routeTime = this.activity.kind === 'follow' ? (route?.reached === false ? 3.5 : 1.5) : 4
    if (route && !route.reached && this.activity.kind !== 'follow' && this.activity.kind !== 'retreat') {
      if (!endsNear(route, target)) { this.abandoned++; this.activity.until = 0 }
    }
  }

  /** Refresh the look ahead point: along a planned route, else along the roads, else direct. */
  private aimFor(here: { x: number; y: number; z: number }, target: NavPoint, speed: number, dt: number): void {
    // Look further ahead the faster it goes, as a driver does: a near aim point at speed
    // means sawing at the wheel.
    const look = Math.max(10, Math.min(30, speed * 1.2))
    const navigator = this.options.navigator
    if (navigator) {
      this.routeTime -= dt
      // Refresh the route every few seconds, when this step's planning budget allows: if it
      // is spent, keep the route it has (or steer by the roads) and ask again next step. Not
      // while a new choice is being made: the old target is about to be dropped.
      if (!this.refresh && (!this.route || this.routeTime <= 0) && !this.deciding && this.mayPlan()) {
        this.refresh = this.refreshRoute(navigator, here, { ...this.cavernRouteTarget(here, target) })
      }
      if (!this.deciding && this.refresh?.next().done) this.refresh = null
      const points = this.route?.points
      if (points?.length) {
        const lookSq = look * look
        while (this.routeIndex < points.length - 1) {
          const pdx = points[this.routeIndex].x - here.x, pdz = points[this.routeIndex].z - here.z
          if (pdx * pdx + pdz * pdz >= lookSq) break
          this.routeIndex++
        }
        // Aim at the spot on the route that is `look` metres away, sliding along it, rather
        // than at the next waypoint: a waypoint aim jumps each time one is passed, and every
        // jump is a twitch at the wheel.
        const b = points[this.routeIndex], a = this.routeIndex > 0 ? points[this.routeIndex - 1] : null
        const bdx = b.x - here.x, bdz = b.z - here.z, dbSq = bdx * bdx + bdz * bdz
        let slid = false
        if (a && dbSq > lookSq) {
          const adx = a.x - here.x, adz = a.z - here.z, daSq = adx * adx + adz * adz
          if (daSq < lookSq) {
            // Where a circle of radius `look` round the vehicle crosses the segment, ahead of it.
            // Interpolating by distance instead put the aim inside the turning circle once the
            // vehicle was a few metres along a long segment, and it orbited the aim at full lock.
            const ex = b.x - a.x, ez = b.z - a.z, length = Math.sqrt(ex * ex + ez * ez) || 1, invL = 1 / length, ux = ex * invL, uz = ez * invL
            const s = (here.x - a.x) * ux + (here.z - a.z) * uz, off = daSq - s * s
            const along = Math.min(length, s + Math.sqrt(Math.max(0, lookSq - Math.max(0, off))))
            this.slide.x = a.x + ux * along; this.slide.z = a.z + uz * along; this.waypoint = this.slide
            slid = true
          }
        }
        if (!slid) this.waypoint = b
        return
      }
    }
    this.waypointTime -= dt
    if (this.waypointTime > 0) return
    this.waypointTime = 0.4
    const fdx = target.x - here.x, fdz = target.z - here.z
    const far = fdx * fdx + fdz * fdz > 324
    if (far && !this.pilot.profile.flies) {
      this.roadTarget.x = target.x
      this.roadTarget.y = target.y ?? this.terrain.heightAt(target.x, target.z)
      this.roadTarget.z = target.z
      this.waypoint = roadWaypoint(this.terrain, here, this.roadTarget, look)
    } else {
      this.waypoint = null
    }
  }

  private cruiseSpeed(activity: Activity, distance: number): number {
    const bold = this.personality.boldness
    const onRoad = this.waypoint !== null && !this.options.navigator
    let speed = onRoad ? roadSpeed.value * (0.85 + bold * 0.4) : 8 + bold * 6
    // Carry speed over open ridges. Turns, obstacles and yielding still cap it.
    if (this.riftTruck && !onRoad && distance > 32 &&
      (activity.kind === 'explore' || activity.kind === 'summit' || activity.kind === 'road')) speed = 16 + bold * 9
    if (this.pilot.profile.flies) speed = 11 + bold * 4
    // Going for contact in a game: as fast as it dares for the last stretch. Farther off it
    // drives as usual, so switchbacks on the way are taken at road speed.
    if (activity.kind === 'follow' && this.contact && distance < 60) speed = Math.max(speed, this.pilot.profile.flies ? 18 : 16 + bold * 6)
    return speed
  }

  private readonly parkedBuf: { px: number; pz: number; r: number; levi: boolean }[] = []
  private readonly parkedPool: { px: number; pz: number; r: number; levi: boolean }[] = []

  /**
   * Check the ground toward the aim point and, if it is not drivable, the nearest heading
   * that is. Returns null when every direction ahead is blocked.
   */
  private steerClear(here: { x: number; y: number; z: number }, aimX: number, aimZ: number, speed: number, fwdX: number, fwdZ: number, destDist = Infinity): { x: number; z: number; swerved: boolean } | null {
    const profile = this.pilot.profile
    const dx = aimX - here.x, dz = aimZ - here.z, d = Math.sqrt(dx * dx + dz * dz) || 1
    const invD = 1 / d
    // An aircraft looks much further: what matters is a wall it cannot out-climb.
    // A driver who turns the wheel smoothly has to see trouble earlier: about two seconds ahead.
    const reach = profile.flies ? 70 : Math.max(10, Math.min(36, speed * 2))
    const trunkReach = Math.max(8, Math.min(20, speed * 1.15 + 5))
    const trunkCheckLen = Math.min(trunkReach, Math.max(6, d))
    const wildlifeReach = Math.max(15, Math.min(28, speed * 1.5 + 11))
    const qReach = reach * 0.25, hReach = reach * 0.5
    const hereSurf = profile.flies ? 0 : this.surface(here.x, here.z)
    const ux = dx * invD, uz = dz * invD
    let parkedReady = false
    if (!profile.flies) {
      // Collect local solid obstacles and native wildlife up front so guards stay fresh even if all swerves fail.
      this.solidObs.collect(this.terrain, here.x, here.z, Math.max(18, trunkCheckLen + 2.5), this.trunkMargin)
      this.wildlifeObs.collect(here.x, here.y, here.z, wildlifeReach + 12, this.wildlifePad, this.terrain.wrapSize)
    }
    const hull = !profile.flies && this.solidObs.trees ? hullOf(this.vehicle.body) : null
    const passage = hull ? this.solidObs.passage(this.time, fwdX, fwdZ, ux, uz, hull.halfWidth, hull.halfLength) : null
    let straightTrunkBlocked = false
    let straightWildlifeBlocked = false
    let bestPartialScore = -Infinity, bestCx = ux, bestCz = uz, bestSwerve = 0, bestHit = 0
    // Prefer bypassing outside WILDLIFE_PASS_RING when open ground permits so cruising vehicles
    // do not crawl through the 11.5 m gentle ring, falling back to the tight halo in narrow spots (#1346).
    const wantWideWildlife = !profile.flies && this.wildlifeObs.count > 0 && destDist > WILDLIFE_PASS_RING + 2
    let hasTightWildlife = false, tightX = 0, tightZ = 0, tightSwerve = 0, tightSwerved = false, tightIsPassage = false
    // A passage still has to clear the usual ground, parked car and wildlife guards.
    for (let si = passage ? -1 : 0; si < SWERVES.length; si++) {
      const swerve = si < 0 ? 0 : SWERVES[si]
      // Try the side it last chose first, so it does not dither between two ways round.
      // Rotate unit (ux, uz) by precomputed cos/sin to avoid atan2 + 16 trig calls per step.
      let cx: number, cz: number
      if (si < 0 && passage) {
        cx = passage.x; cz = passage.z
      } else if (swerve === 0) {
        cx = ux; cz = uz
      } else {
        const cs = SWERVE_COS[si], sn = SWERVE_SIN[si] * this.swerveSide
        cx = ux * cs - uz * sn
        cz = ux * sn + uz * cs
      }
      const nearX = here.x + cx * qReach, nearZ = here.z + cz * qReach
      const midX = here.x + cx * hReach, midZ = here.z + cz * hReach
      const endX = here.x + cx * reach, endZ = here.z + cz * reach
      if (profile.flies) {
        if (!this.crossable(here.x, here.z, nearX, nearZ, here.y) || !this.crossable(nearX, nearZ, midX, midZ, here.y) || !this.crossable(midX, midZ, endX, endZ, here.y)) continue
      } else {
        // Chain surface heights across the three sub-legs (3 lookups/swerve instead of 6, reusing hereSurf across all swerves).
        const nearSurf = this.groundStepCrossable(hereSurf, nearX, nearZ, qReach)
        if (Number.isNaN(nearSurf)) continue
        const midSurf = this.groundStepCrossable(nearSurf, midX, midZ, qReach)
        if (Number.isNaN(midSurf)) continue
        if (Number.isNaN(this.groundStepCrossable(midSurf, endX, endZ, hReach))) continue
        // Check the turn-in midpoint chord against liquid/impassable terrain when turning sharply
        // so a finite turning radius never cuts across a shoreline (#798).
        if (profile.liquid === 'blocked') {
          const turnDot = fwdX * cx + fwdZ * cz
          if (turnDot < 0.92 && turnDot > -0.35) {
            const mx = fwdX * 0.45 + cx * 0.55, mz = fwdZ * 0.45 + cz * 0.55
            const mLen = Math.sqrt(mx * mx + mz * mz)
            if (mLen > 0.1) {
              const invM = 1 / mLen
              const arcLen = Math.min(8, hReach)
              const arcSurf = this.groundStepCrossable(hereSurf, here.x + mx * invM * (arcLen * 0.5), here.z + mz * invM * (arcLen * 0.5), arcLen * 0.5)
              if (Number.isNaN(arcSurf) || Number.isNaN(this.groundStepCrossable(arcSurf, here.x + mx * invM * arcLen, here.z + mz * invM * arcLen, arcLen * 0.5))) continue
            }
          }
        }
        if (!parkedReady) {
          this.collectParked(here, reach)
          parkedReady = true
        }
        if (this.parkedInWayCached(cx * reach, cz * reach, reach)) continue
        if (this.wildlifeObs.count > 0) {
          if (this.wildlifeObs.arcHit(fwdX, fwdZ, cx, cz, wildlifeReach, false) < Infinity) {
            if (swerve === 0) straightWildlifeBlocked = true
            continue
          }
          if (wantWideWildlife && Math.abs(swerve) <= 1.05 && this.wildlifeObs.arcHit(fwdX, fwdZ, cx, cz, wildlifeReach, true) < Infinity) {
            if (swerve === 0) straightWildlifeBlocked = true
            if (!hasTightWildlife) {
              if (si < 0 && passage) {
                hasTightWildlife = true; tightIsPassage = true
                tightX = here.x + cx * 6; tightZ = here.z + cz * 6; tightSwerve = 0; tightSwerved = true
              } else if (this.solidObs.arcHit(fwdX, fwdZ, cx, cz, trunkCheckLen) === Infinity) {
                hasTightWildlife = true; tightIsPassage = false
                const tightStep = straightWildlifeBlocked ? Math.max(11, Math.min(d, 18)) : Math.max(reach, Math.min(d, 20))
                tightX = swerve === 0 ? aimX : here.x + cx * tightStep
                tightZ = swerve === 0 ? aimZ : here.z + cz * tightStep
                tightSwerve = swerve; tightSwerved = swerve !== 0
              }
            }
            continue
          }
          // Do not turn ~86+ deg off course solely for a wide bypass when a clean forward tight pass already exists.
          if (wantWideWildlife && Math.abs(swerve) > 1.05 && hasTightWildlife) break
        }
        if (si < 0 && passage) {
          this.passageSpeed = passage.speed
          this.clearOut.x = here.x + cx * 6
          this.clearOut.z = here.z + cz * 6
          this.clearOut.swerved = true
          return this.clearOut
        }
        const straightHit = this.solidObs.firstHit(cx, cz, trunkCheckLen)
        const trunkHit = this.solidObs.arcHit(fwdX, fwdZ, cx, cz, trunkCheckLen)
        if (trunkHit < Infinity) {
          if (swerve === 0) straightTrunkBlocked = true
          // In dense groves where every straight ray or turn-in chord grazes a trunk, remember the
          // heading with the deepest unobstructed gap (preferring clear straight corridors so close
          // trunks still trigger an active swerve instead of giving up).
          const effectiveHit = straightHit >= 4.5 ? Math.min(straightHit, trunkCheckLen) : trunkHit
          if (effectiveHit >= 4.5) {
            const turnClear = trunkHit < trunkCheckLen ? trunkHit : trunkCheckLen
            const score = effectiveHit * 0.65 + turnClear * 0.35 - (swerve < 0 ? -swerve : swerve) * 2.5 + (swerve >= 0 ? 0.5 : 0)
            if (score > bestPartialScore) {
              bestPartialScore = score; bestCx = cx; bestCz = cz; bestSwerve = swerve; bestHit = effectiveHit
            }
          }
          continue
        }
      }
      if (swerve === 0) {
        this.clearOut.x = aimX; this.clearOut.z = aimZ; this.clearOut.swerved = false
        return this.clearOut
      }
      // SWERVE_SIN is already scaled by this.swerveSide, so swerve < 0 means the opposite side won.
      if (swerve < 0) this.swerveSide = -this.swerveSide
      // Tighter lookahead when swerving closely around a trunk so the ground pilot applies crisp steering lock;
      // wide arc when routing around a wildlife herd so the bot sweeps smoothly past.
      const stepDist = straightWildlifeBlocked ? Math.max(11, Math.min(d, 18)) : straightTrunkBlocked ? 6 : Math.max(reach, Math.min(d, 20))
      this.clearOut.x = here.x + cx * stepDist; this.clearOut.z = here.z + cz * stepDist; this.clearOut.swerved = true
      return this.clearOut
    }
    // Wide fallback scan when a wildlife herd spans the normal forward swerve cone (#795, #1346).
    if (!profile.flies && this.wildlifeObs.count > 0) {
      const wideReach = Math.min(reach, 14)
      const qWide = wideReach * 0.5
      if (wantWideWildlife) {
        for (let wi = 1; wi < WILDLIFE_SWERVES.length; wi++) {
          const swerve = WILDLIFE_SWERVES[wi]
          if (Math.abs(swerve) > 1.05) break
          const cs = WILDLIFE_SWERVE_COS[wi], sn = WILDLIFE_SWERVE_SIN[wi] * this.swerveSide
          const cx = ux * cs - uz * sn
          const cz = ux * sn + uz * cs
          const midSurf = this.groundStepCrossable(hereSurf, here.x + cx * qWide, here.z + cz * qWide, qWide)
          if (Number.isNaN(midSurf)) continue
          if (Number.isNaN(this.groundStepCrossable(midSurf, here.x + cx * wideReach, here.z + cz * wideReach, qWide))) continue
          if (this.solidObs.arcHit(fwdX, fwdZ, cx, cz, Math.min(trunkCheckLen, wideReach)) < Infinity) continue
          if (this.wildlifeObs.arcHit(fwdX, fwdZ, cx, cz, wildlifeReach, true) < Infinity) continue
          if (swerve < 0) this.swerveSide = -this.swerveSide
          this.clearOut.x = here.x + cx * 14; this.clearOut.z = here.z + cz * 14; this.clearOut.swerved = true
          return this.clearOut
        }
      }
      if (hasTightWildlife) {
        if (tightIsPassage && passage) this.passageSpeed = passage.speed
        else if (tightSwerve < 0) this.swerveSide = -this.swerveSide
        this.clearOut.x = tightX; this.clearOut.z = tightZ; this.clearOut.swerved = tightSwerved
        return this.clearOut
      }
      for (let wi = 1; wi < WILDLIFE_SWERVES.length; wi++) {
        const swerve = WILDLIFE_SWERVES[wi]
        const cs = WILDLIFE_SWERVE_COS[wi], sn = WILDLIFE_SWERVE_SIN[wi] * this.swerveSide
        const cx = ux * cs - uz * sn
        const cz = ux * sn + uz * cs
        const midSurf = this.groundStepCrossable(hereSurf, here.x + cx * qWide, here.z + cz * qWide, qWide)
        if (Number.isNaN(midSurf)) continue
        if (Number.isNaN(this.groundStepCrossable(midSurf, here.x + cx * wideReach, here.z + cz * wideReach, qWide))) continue
        if (this.solidObs.arcHit(fwdX, fwdZ, cx, cz, Math.min(trunkCheckLen, wideReach)) < Infinity) continue
        if (this.wildlifeObs.arcHit(fwdX, fwdZ, cx, cz, wildlifeReach, false) < Infinity) continue
        if (swerve < 0) this.swerveSide = -this.swerveSide
        this.clearOut.x = here.x + cx * 12; this.clearOut.z = here.z + cz * 12; this.clearOut.swerved = true
        return this.clearOut
      }
    }
    if (bestPartialScore > -Infinity) {
      if (bestSwerve < 0) this.swerveSide = -this.swerveSide
      const stepDist = Math.max(6, Math.min(bestHit, 14))
      this.clearOut.x = here.x + bestCx * stepDist; this.clearOut.z = here.z + bestCz * stepDist; this.clearOut.swerved = true
      return this.clearOut
    }
    return null
  }

  /** Would turning toward (gx, gz) at walking pace carry this vehicle within `clear` m of the point (px, pz)? */
  private turnSweeps(here: { x: number; z: number }, fwdX: number, fwdZ: number, gx: number, gz: number, px: number, pz: number, clear: number): boolean {
    const dx = gx - here.x, dz = gz - here.z
    const turn = Math.atan2(fwdX * dz - fwdZ * dx, fwdX * dx + fwdZ * dz), side = turn >= 0 ? PULL_AWAY_RADIUS : -PULL_AWAY_RADIUS
    // From the centre of the turn to here, turned a sixth of the way at a time.
    const cx = here.x - fwdZ * side, cz = here.z + fwdX * side, rx = here.x - cx, rz = here.z - cz
    for (let i = 1; i <= 6; i++) {
      const cs = Math.cos(turn * i / 6), sn = Math.sin(turn * i / 6)
      const x = cx + rx * cs - rz * sn - px, z = cz + rx * sn + rz * cs - pz
      if (x * x + z * z < clear * clear) return true
    }
    return false
  }

  /** Snapshot stationary obstacles within `reach + 13` m once per steerClear instead of per swerve. */
  private collectParked(here: { x: number; z: number }, reach: number): void {
    const buf = this.parkedBuf
    buf.length = 0
    const others = this.options.others?.()
    if (!others) return
    const a = this.activity, hill = a.kind === 'hold' ? a.destination : null
    const holdRadiusSq = this.holdRadius * this.holdRadius
    const isHover = this.vehicle.kind === 'hovercraft'
    const leviClear = cyberSolarClearance(this.vehicle.kind) + 2.5
    const baseClear = isHover ? 7.5 : 6.0
    const wrap = this.terrain.wrapSize
    for (let i = 0; i < others.length; i++) {
      const other = others[i]
      if (other === this.vehicle || !other.body.isValid()) continue
      const isLevi = !this.contact && isSolarCapableCyber(other)
      // Only ignore the leader when intentionally going for contact (Tag / KotH hunt).
      // Non-contact followers must route cleanly around a parked leader instead of driving through them.
      if (other === a.leader && this.contact) continue
      const v = other.state.linvel()
      if (v.x * v.x + v.z * v.z > 9) continue
      const r = isLevi ? leviClear : baseClear
      const maxDist = reach + r
      const rawP = other.state.translation()
      const ox = wrap ? nearestImage(rawP.x, here.x, wrap) : rawP.x
      const oz = wrap ? nearestImage(rawP.z, here.z, wrap) : rawP.z
      const px = ox - here.x, pz = oz - here.z
      if (px * px + pz * pz > maxDist * maxDist) continue
      if (hill && !isLevi) {
        const hdx = ox - hill.x, hdz = oz - hill.z
        if (hdx * hdx + hdz * hdz < holdRadiusSq) continue
      }
      const idx = buf.length
      let slot = this.parkedPool[idx]
      if (!slot) { slot = { px, pz, r, levi: isLevi }; this.parkedPool[idx] = slot }
      else { slot.px = px; slot.pz = pz; slot.r = r; slot.levi = isLevi }
      buf.push(slot)
    }
  }

  /**
   * Is a vehicle that is standing still (or nearly) on the line from here to here + (dx, dz)?
   * Moving traffic sorts itself out; a parked one has to be driven round, including a parked
   * non-contact leader so Hovercrafts never cut through a player sitting on the pad.
   */
  private parkedInWayCached(dx: number, dz: number, length: number): boolean {
    const buf = this.parkedBuf
    if (buf.length === 0) return false
    const invLen = 1 / (length || 1)
    const ux = dx * invLen, uz = dz * invLen
    for (let i = 0; i < buf.length; i++) {
      const { px, pz, r } = buf[i]
      const along = px * ux + pz * uz
      if (along < 0) continue
      const clamped = along < length ? along : length
      const cx = px - ux * clamped, cz = pz - uz * clamped
      if (cx * cx + cz * cz < r * r) return true
    }
    return false
  }

  /** Ground-vehicle single-segment crossability returning `surface(bx, bz)` on pass or `NaN` on reject. */
  private groundStepCrossable(aSurf: number, bx: number, bz: number, run: number): number {
    const profile = this.pilot.profile
    if (this.options.navigator) { if (!this.options.navigator.passable(bx, bz, profile, this.pilotPose.pos)) return NaN }
    else if (profile.liquid === 'blocked' ? !isSafeGround(this.terrain, bx, bz) : Math.abs(bx) > this.terrain.size * 0.5 - 3 || Math.abs(bz) > this.terrain.size * 0.5 - 3) return NaN
    const bSurf = this.surface(bx, bz)
    const grade = (bSurf - aSurf) / (run || 1)
    if (grade > profile.maxGrade || grade < -profile.maxGrade * 1.5) return NaN
    // Gentle along the line of travel can still be a steep side slope: a traverse across a
    // flank rolls a wheeled vehicle. Reject ground tilted past the descent limit any way.
    if (profile.liquid === 'blocked' && this.terrain.normalAt(bx, bz, this.normal).y < this.minNormalY) return NaN
    return bSurf
  }

  /**
   * The space bases, arches, rocks and the like a flying bot may cross soon, for its pilot to climb over or
   * go round (#1208): the terrain under them says nothing of them. A base it only passes is one hill.
   * A base it is in, or that its place is in (somebody to keep up with, a hill to hold, a sight), is its
   * separate towers, decks and roads, each at its own height, so that it comes down between them.
   */
  private standingNear(here: { x: number; y: number; z: number }): readonly StandingThing[] {
    if (this.time < this.standingTime) return this.standing
    this.standingTime = this.time + 0.5
    this.standing.length = 0
    const a = this.activity, wrap = this.terrain.wrapSize
    const place = a.kind === 'hold' || a.kind === 'follow' || a.kind === 'visit' ? a.destination : null
    let among = false
    for (const o of this.terrain.staticObstacles?.() ?? []) {
      if (o.groundOnly && !among) continue
      const x = wrap ? nearestImage(o.x, here.x, wrap) : o.x, z = wrap ? nearestImage(o.z, here.z, wrap) : o.z
      const whole = Boolean(o.airOnly && !o.groundOnly), far = whole || Boolean(o.groundOnly)
      const r = o.radius + (whole ? STANDING_MARGIN : PART_MARGIN), reach = (far ? STANDING_REACH : SOLID_REACH) + r
      const dx = x - here.x, dz = z - here.z, apart = dx * dx + dz * dz
      if (whole) among = false
      if (apart > reach * reach) continue
      const under = here.y < o.topY
      if (whole) {
        const leaving = dx * this.forward.x + dz * this.forward.z < 0
        among = under && apart < (leaving ? r * r : o.radius * o.radius)
        if (!among && place) {
          const px = (wrap ? nearestImage(place.x, x, wrap) : place.x) - x, pz = (wrap ? nearestImage(place.z, z, wrap) : place.z) - z
          among = px * px + pz * pz < r * r
        }
        if (among) continue
      } else if (under && apart < o.radius * o.radius) continue
      this.standing.push({ x, z, r, topY: o.topY, far })
    }
    return this.standing
  }

  /** True if terrain or liquid surface at (x, z) exceeds `ceiling`, short-circuiting on ground height. */
  private surfaceAbove(x: number, z: number, ceiling: number): boolean {
    const ground = this.terrain.heightAt(x, z)
    if (ground > ceiling) return true
    if (this.pilot.profile.liquid === 'blocked') return false
    if (this.terrain.liquidKindAt && !this.terrain.liquidKindAt(x, z)) return false
    const liquid = this.terrain.liquidHeightAt?.(x, z)
    return liquid != null && Number.isFinite(liquid) && liquid > ceiling
  }

  /** May this vehicle travel from a to b: dry (or floating), inside the world, not too steep. */
  private crossable(ax: number, az: number, bx: number, bz: number, hereY?: number): boolean {
    const profile = this.pilot.profile
    if (profile.flies) {
      // Fly over what rises gently and round what towers: a mesa, a spire or a crag face
      // that stands far above the aircraft within a few seconds' flight is a wall. Sample
      // the whole leg, and a wing's width to each side: a shard of glass a few metres wide
      // slips between two samples taken thirty metres apart.
      // An aircraft cannot stop in three metres: turn back well before the world's edge.
      if (!this.terrain.wrapSize && (Math.abs(bx) > this.terrain.size * 0.5 - 40 || Math.abs(bz) > this.terrain.size * 0.5 - 40)) return false
      const ceiling = (hereY ?? this.vehicle.state.translation().y) + 22, dx = bx - ax, dz = bz - az, length = Math.sqrt(dx * dx + dz * dz) || 1
      const invLen = 1 / length, ux = dx * invLen, uz = dz * invLen
      const sx = -uz * 5, sz = ux * 5
      for (let t = 6; t <= length; t += 6) {
        const x = ax + ux * t, z = az + uz * t
        if (this.surfaceAbove(x, z, ceiling) || this.surfaceAbove(x + sx, z + sz, ceiling) || this.surfaceAbove(x - sx, z - sz, ceiling)) return false
      }
      return true
    }
    return !Number.isNaN(this.groundStepCrossable(this.surface(ax, az), bx, bz, Math.sqrt((bx - ax) * (bx - ax) + (bz - az) * (bz - az))))
  }

  private standable(x: number, z: number): boolean {
    const profile = this.pilot.profile
    if (profile.flies) {
      // An aircraft can hover anywhere, but a place on top of a tower (a spire, a shard, a
      // butte) can only be reached by climbing its face, and that is how jets crash. Somewhere
      // is a destination only if the ground round it is not far below it.
      if (!this.terrain.wrapSize && (Math.abs(x) > this.terrain.size * 0.5 - 40 || Math.abs(z) > this.terrain.size * 0.5 - 40)) return false
      const top = this.surface(x, z)
      for (let a = 0; a < 8; a++) if (top - this.surface(x + OCT_X50[a], z + OCT_Z50[a]) > 40) return false
      return true
    }
    if (this.options.navigator) return this.options.navigator.passable(x, z, profile, this.pilotPose.pos)
    if (profile.liquid !== 'blocked') return Math.abs(x) < this.terrain.size * 0.5 - 3 && Math.abs(z) < this.terrain.size * 0.5 - 3
    return isSafeGround(this.terrain, x, z) && this.terrain.normalAt(x, z, this.normal).y > 0.85
  }

  private surface(x: number, z: number): number {
    const ground = this.terrain.heightAt(x, z)
    if (this.pilot.profile.liquid === 'blocked') return ground
    if (this.terrain.liquidKindAt && !this.terrain.liquidKindAt(x, z)) return ground
    const liquid = this.terrain.liquidHeightAt?.(x, z)
    return liquid != null && Number.isFinite(liquid) ? Math.max(ground, liquid) : ground
  }

  /**
   * Hold loose wingtip echelon formation alongside an airborne flying leader jet without
   * mid-air ramming. Returns the pilot status from this step.
   */
  stepFormation(
    leader: Vehicle,
    slot: number,
    peers: readonly Vehicle[],
    dt: number,
    input: InputState,
    knownPos?: { x: number; y: number; z: number },
  ): PilotStatus {
    const body = this.vehicle.body
    if (!body.isValid() || !leader.body.isValid()) return this.idle
    const here = knownPos ?? this.vehicle.state.translation()
    const wrap = this.terrain.wrapSize
    const rawL = leader.state.translation()
    const lx = wrap ? nearestImage(rawL.x, here.x, wrap) : rawL.x
    const lz = wrap ? nearestImage(rawL.z, here.z, wrap) : rawL.z
    const lv = leader.state.linvel()
    const lSpeed = Math.sqrt(lv.x * lv.x + lv.z * lv.z)
    let hx: number, hz: number
    if (lSpeed > 3) {
      hx = lv.x / lSpeed; hz = lv.z / lSpeed
    } else {
      const lq = leader.state.rotation()
      const fx = -2 * (lq.x * lq.z + lq.w * lq.y)
      const fz = -(1 - 2 * (lq.x * lq.x + lq.y * lq.y))
      const fl = Math.sqrt(fx * fx + fz * fz) || 1
      hx = fx / fl; hz = fz / fl
    }
    const rx = -hz, rz = hx
    const tier = Math.floor(slot / 2)
    const sign = slot % 2 === 0 ? 1 : -1
    const sideOff = sign * (16 + tier * 14)
    const backOff = 14 + tier * 14
    const sx = lx - hx * backOff + rx * sideOff
    const sz = lz - hz * backOff + rz * sideOff
    const look = Math.max(55, lSpeed * 1.5)
    const alongErr = (sx - here.x) * hx + (sz - here.z) * hz

    this.avoidBuf.length = 0
    this.pushAvoid(lx, rawL.y, lz)
    for (let i = 0; i < peers.length; i++) {
      const peer = peers[i]
      if (peer === this.vehicle || peer === leader || !peer.body.isValid()) continue
      const rp = peer.state.translation()
      if (Math.abs(rp.y - here.y) >= 25) continue
      const px = wrap ? nearestImage(rp.x, here.x, wrap) : rp.x
      const pz = wrap ? nearestImage(rp.z, here.z, wrap) : rp.z
      const pdx = px - here.x, pdz = pz - here.z
      if (pdx * pdx + pdz * pdz < 1600) {
        this.pushAvoid(px, rp.y, pz)
      }
    }

    const goal = this.goal
    goal.x = sx + hx * look
    goal.z = sz + hz * look
    goal.speed = Math.max(24, lSpeed)
    goal.altitude = 24
    goal.targetAltitudeY = rawL.y + tier * 4
    goal.matchSpeed = Math.max(24, Math.min(95, lSpeed + alongErr * 0.45))
    goal.special = true
    goal.keepWings = true
    goal.stopWithin = undefined
    goal.noReverse = false
    goal.avoidPeers = this.avoidBuf
    return this.pilot.drive(goal, input, dt)
  }

  private cellOf(x: number, z: number): number {
    return Math.floor(x * INV_VISIT_CELL + 4096) * 8192 + Math.floor(z * INV_VISIT_CELL + 4096)
  }
}
