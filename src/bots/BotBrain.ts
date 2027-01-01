import { Quaternion, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import type { Game, System } from '../core/Game'
import type { InputState } from '../core/Input'
import { GROUP_PROJECTILE, GROUP_TERRAIN, RAPIER, groups } from '../core/physics'
import type { Vehicle } from '../vehicles/Vehicle'
import { zorbSpeed } from '../vehicles/zorb'
import type { TerrainData } from '../world/terrain/generate'
import type { Terrain } from '../world/Terrain'
import * as p from './params'
import { isRoadFord } from './nav/fords'
import { BotGearController, type BotGearHooks } from './gear'
import { DuckFollower, GATHER_RADIUS } from './duck'
import { roadWaypoint, type RoadTerrain, type RoadPoint } from './navigation'
import type { Mind } from './mind/Mind'
import { SolidAvoidBuffer, solidAvoidMargin } from './mind/obstacleSteer'
import {
  WildlifeAvoidBuffer, WILDLIFE_GENTLE_SPEED, WILDLIFE_PASS_RING, wildlifeBrakePad, wildlifeVehiclePad,
  WILDLIFE_SWERVES, WILDLIFE_SWERVE_COS, WILDLIFE_SWERVE_SIN,
} from './mind/wildlifeSteer'
import { wildlifeClearanceRay } from '../world/wildlifeRegistry'
import { GROUND_PROFILE } from './pilot/ground'
import { createCyberAirPilot } from './pilot/cyberAir'
import { onRift } from './fleet'
import type { DriveGoal, Navigator, Pilot } from './pilot/types'
import { hashString, seededRandom } from './random'
import { gameGear, intercept as interceptSkill, ramming, skill } from './skills'
import { interceptPoint, pincerOffset } from './tactics'
import { nearestImage, wrapCoord } from '../../shared/wrap'
export type BotTerrain = Terrain & RoadTerrain & {
  data?: Partial<Pick<TerrainData, 'monument' | 'architectures' | 'caverns'>>
  liquidHeightAt?(x: number, z: number): number | null | undefined
}
const clamp = (x: number, max = 1) => Math.max(-max, Math.min(max, x))
/** Centre to centre distance a playful bot keeps from the vehicle it chases: about two metres of air between bumpers. */
const KEEP_GAP = 7
/** Fastest a bot that is "it" in tag closes the last metres: a touch, not a ram. m/s. */
const TAP_SPEED = 1
const CHASE_SWERVES = [0, 0.3, -0.3, 0.6, -0.6, 1.0, -1.0, 1.5, -1.5] as const
const CHASE_COS = CHASE_SWERVES.map(a => Math.cos(a))
const CHASE_SIN = CHASE_SWERVES.map(a => Math.sin(a))
/** Positive means turn right. Our forward is -Z; positive Y rotation turns left. */
export function steeringError(forward: { x: number; z: number }, delta: { x: number; z: number }): number {
  const err = Math.atan2(forward.x * delta.z - forward.z * delta.x, forward.x * delta.x + forward.z * delta.z)
  return Number.isFinite(err) ? err : 0
}
export function isSafeGround(terrain: BotTerrain, x: number, z: number): boolean {
  // A wrapping world has no edge to stay away from: the far side of the seam is more ground.
  if (!terrain.wrapSize && (Math.abs(x) > terrain.size / 2 - 3 || Math.abs(z) > terrain.size / 2 - 3)) return false
  const ground = terrain.heightAt(x, z)
  if (!Number.isFinite(ground)) return false
  // Read liquidHeightAt directly without short-circuiting on liquidKindAt: ProceduralTerrain's
  // liquidKindAt returns null on dry shoreline banks (ground >= surface), which previously skipped
  // the 0.5 m dry-ground clearance margin along gentle lake shores (#798).
  const liquid = terrain.liquidHeightAt?.(x, z)
  return liquid == null || !Number.isFinite(liquid) || ground > liquid + 0.5 || isRoadFord(terrain, x, z)
}
function flatDistSq(ax: number, az: number, bx: number, bz: number, wrap?: number): number {
  let dx = bx - ax, dz = bz - az
  if (wrap) {
    const half = wrap * 0.5
    if (dx > half || dx < -half) dx = nearestImage(bx, ax, wrap) - ax
    if (dz > half || dz < -half) dz = nearestImage(bz, az, wrap) - az
  }
  return dx * dx + dz * dz
}
export interface BotMatch {
  mode: 'tag' | 'hill'
  /** Tag: the vehicle that is "it", if any. */
  it?: Vehicle | null
  /** King of the Hill: the zone to hold. */
  zone?: { x: number; z: number; radius: number } | null
  /** King of the Hill: the zone itself (a ring round the lake, or a disc), to tell who is in it. */
  ring?: { x: number; z: number; inner: number; outer: number } | null
  /** King of the Hill: who holds it now, if anyone. */
  holder?: Vehicle | null
}
/**
 * A request from outside the bot's own head, for a while: a player's chat request
 * (src/bots/banter) or a rescue (src/bots/rescue). While set it wins over moods and games;
 * a race still comes first. `until` is in brain seconds (see `clock`).
 *   follow   trail this vehicle like a duckling, as the bots trail the host by default
 *   chase    tail it closely through the mind's pursuit
 *   goto     drive to a point and stay there
 *   stay     brake where it is
 *   avoid    keep away from this vehicle
 *   control  the caller writes the controls each step; returns false when finished. `playful`
 *            is true while it is bots enjoying themselves together, not work such as a rescue
 */
export type BrainDirective =
  | { kind: 'follow' | 'chase'; leader: Vehicle; until: number }
  | { kind: 'goto'; x: number; y: number; z: number; radius: number; until: number }
  | { kind: 'stay'; until: number }
  | { kind: 'avoid'; threat: Vehicle; until: number }
  | { kind: 'control'; step(dt: number, input: InputState): boolean; playful?(): boolean; purpose?: 'rescue' | 'wildlife' }

export class BotBrain implements System {
  directive: BrainDirective | null = null
  encounterPilot: Pilot | null = null
  creatureGoal: DriveGoal | null = null
  private drivingCreatureGoal = false

  get freeForCreature(): boolean {
    return this.vehicle.kind === 'hovercraft' && this.encounterPilot !== null && !this.remote &&
      !this.directive && !this.raceGoal && !this.match && !this.holdRecovery &&
      this.trouble.stuck < 3 && this.trouble.flipped === 0 &&
      p.canDrive.value && p.topThrottle.value > 0
  }
  /** Seconds this brain has run: the clock directives count against. */
  clock = 0
  /** While true the old self-rescue (a teleport to a pad) waits: someone is coming to help. */
  holdRecovery = false
  private applied: BrainDirective | null = null
  /** Freed by someone else (src/bots/rescue): start the trouble clocks again. */
  clearTrouble(): void {
    this.immobileTime = this.liquidTime = this.flippedTime = this.trunkBackTime = 0
    this.lastPosition.copy(this.vehicle.body.translation())
    this.mind?.reset()
  }
  /** Seconds going nowhere, upside down, or with wheels in liquid: for the bots' chatter. */
  get trouble(): { stuck: number; flipped: number; bog: number } {
    return { stuck: Math.max(this.mind?.troubleFor ?? 0, this.immobileTime), flipped: this.flippedTime, bog: this.liquidTime }
  }

  remote = false
  /**
   * The games (src/bots/BotManager.ts assigns it): whom this bot goes after. On the hill, a
   * person or bot in the zone to ram or grapple off it; in tag, whoever is "it" (to take the
   * role), or for a bot that is "it", whom to score on with a laser. Null leaves it to its
   * moods. `gameSlot` of `gameOf` is its place among the bots on the same target (the pincer).
   */
  gameTarget: Vehicle | null = null
  gameSlot = 0
  gameOf = 1
  /** The hill: whether this bot may take its turn holding the zone (a few at once, by difficulty). */
  mayContest = true
  /** Tag: brain seconds until which this bot lets a new "it" get away, before going after them. */
  regroupUntil = 0
  /** Driving at `target` to make contact in a game: interception, pincer and ram commitment. */
  private hunting = false
  /** The hill, in turns: holding the zone, then moving on so it does not become a jam. */
  private hillPhase: 'contest' | 'away' = 'contest'
  private hillTime = 0
  private gear: BotGearController | null = null
  setGear(hooks: BotGearHooks | null) {
    if (hooks && !this.gear) this.gear = new BotGearController(this.vehicle, () => this.terrain.wrapSize, target => {
      const here = this.vehicle.body.translation(), there = this.imageOf(target.body.translation(), here, this.peerImage)
      const delta = this.rayDelta.set(there.x - here.x, there.y - here.y, there.z - here.z), length = delta.length()
      if (length < 0.01) return false
      delta.multiplyScalar(1 / length)
      if (!wildlifeClearanceRay(here.x, here.y, here.z, delta.x, delta.y, delta.z, length, undefined, this.terrain.wrapSize)) return false
      this.losRay.origin = here; this.losRay.dir = delta
      return !this.game.world.castRay(this.losRay, length, true, undefined, groups(GROUP_PROJECTILE, GROUP_TERRAIN))
    }, (x, z) => isSafeGround(this.terrain, x, z) && (this.navigator?.passable(x, z, GROUND_PROFILE) ?? this.terrain.normalAt(x, z, this.passNormal).y > 0.85))
    this.gear?.setHooks(hooks)
  }
  dispose() { this.clearZorb(); this.duck.follow(null); this.gear?.setHooks(null) }
  requestRecovery?: () => boolean
  target: Vehicle | null = null
  /**
   * The player changed vehicle in place: chase the new one where the old one was the target.
   * A duckling's line moves with it on its next step (DuckFollower.follow starts a fresh
   * track for a new leader), and a mind tailing the old vehicle is pointed at the new one.
   */
  setLocalPlayer(next: Vehicle): void {
    const previous = this.localPlayer
    if (next === previous) return
    if (this.target === previous) this.target = next
    this.localPlayer = next
    if (this.mind?.activity.leader === previous) this.mind.activity.leader = next
  }
  /**
   * The bot's own mind, when it has one. With it the bot alternates between chasing and
   * roaming on its own agenda, in the share set by `bots.freeSpirit`. Without it, it chases.
   */
  mind: Mind | null = null
  /** What it is doing now: 'chase' is the original pursuit, 'roam' is the mind's choice. */
  raceGoal: { countdown: boolean; destination: { x: number; y: number; z: number; radius: number } } | null = null
  private racing = false
  private raceDestX = NaN
  private raceDestZ = NaN
  mood: 'chase' | 'roam' = 'chase'
  private moodTime = 0
  private mindPursuing = false
  private steer = 0
  /**
   * The game being played, when networking tells the manager. In tag, the bot that is "it"
   * hunts the nearest vehicle and the others run from it when it is close; on the hill, most
   * bots go and hold the zone. Null leaves a bot to its own moods.
   */
  match: BotMatch | null = null
  /** Route planner for open ground, shared by every bot. Without it the chase is by sight. */
  navigator: Navigator | null = null
  private lineClear = true
  private lineTime = 0
  private random: () => number = () => 0.5
  reversing = false
  rescues = 0
  private reverseBrake = 0
  private routeTime = 0
  private waypoint: RoadPoint | null = null
  private strategyTime = 0
  private targetTime = 2
  private fireTime = 0
  private immobileTime = 0
  private liquidTime = 0
  private flippedTime = 0
  private readonly lastPosition = new Vector3()
  private readonly forward = new Vector3()
  private readonly up = new Vector3()
  private readonly zorbQuat = new Quaternion()
  private readonly zorbNormal = new Vector3()
  private readonly rayDelta = new Vector3()
  private readonly losRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 })
  private readonly wrapFrom = { x: 0, y: 0, z: 0 }
  private readonly wrapTo = { x: 0, y: 0, z: 0 }
  private readonly passNormal = new Vector3()
  private readonly aimScratch = { x: 0, z: 0 }
  private readonly shoreScratch = { x: 0, z: 0 }
  private readonly waypointScratch: RoadPoint = { x: 0, z: 0 } as RoadPoint
  private readonly solidObs = new SolidAvoidBuffer()
  private readonly trunkMargin: number
  private readonly wildlifeObs = new WildlifeAvoidBuffer()
  private readonly wildlifePad: number
  private readonly wildlifeBrake: number
  private wildlifeSwerveSide = 1
  private trunkSwerveSide = 1
  private trunkBackTime = 0
  private trunkBackSteer = 0
  private readonly spreadSeed: number
  private peerCache = new Float64Array(0)
  private hoverSubModeParam = params.get('hover.subMode')
  private readonly isStandable = (x: number, z: number) => this.standable(x, z)
  private zorbUntil = 0
  private zorbCooldownUntil = 0
  private zorbCheckAt = 0
  private targets: readonly Vehicle[] = []
  private peers: readonly Vehicle[] = []
  /** Baby duck following, while chasing at a playful aggression. See duck.ts. */
  readonly duck: DuckFollower
  private duckClock = 0
  /** Backing away from the target: out of its way as it reverses, or out of its lap when it stops. */
  private backing = false
  private readonly cyberAir?: ReturnType<typeof createCyberAirPilot>
  setPeers(vehicles: readonly Vehicle[]) { this.peers = vehicles }
  constructor(private readonly game: Game, private readonly terrain: BotTerrain, readonly vehicle: Vehicle, private localPlayer: Vehicle, readonly index = 0) {
    vehicle.isLocal = false
    vehicle.botDriven = true
    if (vehicle.kind === 'cyber' && 'hasThrusters' in vehicle && vehicle.hasThrusters && onRift()) {
      this.cyberAir = createCyberAirPilot(vehicle, terrain, index)
    }
    this.lastPosition.copy(vehicle.body.translation())
    const golden = (index * 0.61803398875) % 1
    this.spreadSeed = golden - 0.5
    // Original VhiclBot.cs:25 staggered checks randomly. Index gives repeatable staggering.
    this.strategyTime = golden * p.strategyInterval.value
    this.random = seededRandom(hashString(`mood:${vehicle.id}:${index}`))
    this.duck = new DuckFollower(vehicle, index)
    this.trunkMargin = solidAvoidMargin(vehicle.kind)
    this.wildlifePad = wildlifeVehiclePad(vehicle.kind)
    this.wildlifeBrake = wildlifeBrakePad(vehicle.kind)
  }

  /** A tag ends at the first bumper touch. Following the speed we just gave the
   * other vehicle would keep adding throttle as we pushed it along. */
  private touchingTagTarget(target: Vehicle): boolean {
    const body = this.vehicle.body, world = this.game.world
    let touching = false
    for (let i = 0; i < body.numColliders() && !touching; i++) {
      const collider = body.collider(i)
      world.contactPairsWith(collider, other => {
        if (other.parent() !== target.body) return
        world.contactPair(collider, other, manifold => {
          if (manifold.numContacts() > 0) touching = true
        })
      })
    }
    return touching
  }

  /** May a bot stand here: dry, inside the world, not a cliff. */
  private standable(x: number, z: number): boolean {
    return isSafeGround(this.terrain, x, z) && (this.navigator?.passable(x, z, GROUND_PROFILE) ?? true)
  }

  /** Playful company rather than a hunt: at or below RAM_AGGRESSION, with following on. */
  private get playful(): boolean {
    return p.followYou.value > 0 && p.aggression.value <= p.RAM_AGGRESSION
  }
  /**
   * Chase or roam for the next while. Sociable bots chase more, and a player close by is
   * hard to ignore. Spells are long enough to get somewhere and short enough to surprise.
   */
  private chooseMood(distance: number) {
    const free = p.freeSpirit.value, sociable = this.mind!.personality.sociability - 0.5
    // The ends of the slider are absolute: 0 is the original relentless pursuit, 1 never chases.
    // Between them a playful bot is a duckling: it follows most of the time and wanders off
    // only briefly, for longer the more playful it is, then hurries back.
    const duckling = this.playful
    const chase = free <= 0 ? 1 : free >= 1 ? 0 : duckling ? (p.followYou.value >= 1 ? 1 : p.followYou.value + sociable * 0.2 + (distance < 60 ? 0.1 : 0)) : 1 - free + sociable * 0.4 + (distance < 60 ? 0.2 : 0)
    this.mood = this.random() < chase ? 'chase' : 'roam'
    const spell = this.random()
    this.moodTime = duckling
      ? this.mood === 'chase' ? 20 + spell * 25 : (4 + spell * 8) * (0.5 + p.playfulness.value)
      : this.mood === 'chase' ? 15 + spell * 20 : 30 + spell * 40
    this.mind!.reset(); this.mindPursuing = false; this.reversing = false; this.trunkBackTime = 0; this.immobileTime = 0; this.strategyTime = 0
    this.lastPosition.copy(this.vehicle.body.translation())
  }
  private nearestOther(here: { x: number; z: number }): Vehicle | null {
    let best: Vehicle | null = null, bestMetric = Infinity
    const wrap = this.terrain.wrapSize
    for (let pass = 0; pass < 2; pass++) {
      const list = pass === 0 ? this.targets : this.peers
      for (let i = 0; i < list.length; i++) {
        const candidate = list[i]
        if (candidate === this.vehicle || !candidate.body.isValid()) continue
        const q = candidate.state.translation()
        const m = flatDistSq(here.x, here.z, q.x, q.z, wrap)
        if (m < bestMetric) { bestMetric = m; best = candidate }
      }
    }
    return best
  }
  private readonly targetImage = { x: 0, y: 0, z: 0 }
  private readonly peerImage = { x: 0, y: 0, z: 0 }
  /**
   * Where `p` is as seen from `ref`. On a wrapping world that is the nearest of its images,
   * so a target just across the seam is a few metres ahead, not a whole world behind.
   * Elsewhere it is `p` itself.
   */
  private imageOf<T extends { x: number; y: number; z: number }>(p: T, ref: { x: number; z: number }, out = this.targetImage): { x: number; y: number; z: number } {
    const wrap = this.terrain.wrapSize
    if (!wrap) return p
    const half = wrap * 0.5
    const dx = p.x - ref.x, dz = p.z - ref.z
    out.x = dx <= half && dx >= -half ? p.x : nearestImage(p.x, ref.x, wrap)
    out.y = p.y
    out.z = dz <= half && dz >= -half ? p.z : nearestImage(p.z, ref.z, wrap)
    return out
  }

  /** True when a vehicle can drive straight from a to b with two metres to spare each side. */
  /** Liquid on the straight line from a to b, sampled every two metres (short lines only). */
  private liquidBetween(a: { x: number; z: number }, b: { x: number; z: number }): boolean {
    const dx = b.x - a.x, dz = b.z - a.z, d = Math.sqrt(dx * dx + dz * dz)
    if (d <= 2) return false
    const invD = 1 / d, ux = dx * invD, uz = dz * invD
    for (let t = 2; t < d; t += 2) if (!isSafeGround(this.terrain, a.x + ux * t, a.z + uz * t)) return true
    return false
  }
  private afloatAt(p: { x: number; z: number }): boolean {
    const liquid = this.terrain.liquidKindAt && !this.terrain.liquidKindAt(p.x, p.z) ? undefined : this.terrain.liquidHeightAt?.(p.x, p.z)
    return liquid != null && Number.isFinite(liquid) && this.terrain.heightAt(p.x, p.z) <= liquid + 0.15 && !isRoadFord(this.terrain, p.x, p.z)
  }
  private targetAshore = true
  private clearLine(a: { x: number; z: number }, b: { x: number; z: number }): boolean {
    const dx = b.x - a.x, dz = b.z - a.z, dSq = dx * dx + dz * dz
    if (dSq < 1) return true
    const d = Math.sqrt(dSq), invD = 1 / d, ux = dx * invD, uz = dz * invD
    const nx = -uz * 2, nz = ux * 2
    const limit = Math.min(d, 90)
    for (let t = 2; t <= limit; t += 2) {
      const x = a.x + ux * t, z = a.z + uz * t
      for (let side = -1; side <= 1; side++) if (!this.navigator!.passable(x + nx * side, z + nz * side, GROUND_PROFILE)) return false
    }
    return true
  }
  /** Roaming: the mind drives. The brain only watches for the cases that need a rescue. */
  private roam(dt: number, input: InputState, here: { x: number; y: number; z: number }) {
    this.duck.active = false
    const status = this.mind!.step(dt, input, here)
    // Being over liquid is trouble only for wheels: a hovercraft rides on it and a jet is above it.
    const wheeled = this.vehicle.kind !== 'jet' && this.vehicle.kind !== 'hovercraft'
    let afloat = false
    let groundY: number | undefined
    if (wheeled) {
      const liquid = this.terrain.liquidKindAt && !this.terrain.liquidKindAt(here.x, here.z) ? undefined : this.terrain.liquidHeightAt?.(here.x, here.z)
      if (liquid != null && Number.isFinite(liquid)) {
        groundY = this.terrain.heightAt(here.x, here.z)
        afloat = groundY <= liquid + 0.15 && !isRoadFord(this.terrain, here.x, here.z)
      }
      if (!afloat && p.canDrive.value && p.topThrottle.value > 0) {
        this.applyLiquidGuard(input, here, false, false, true)
      }
    }
    // In liquid counts as trouble only while it is trying to drive and getting nowhere: a buggy
    // paddling, or driving along the bed, is fine, and one that stops in water by choice (it
    // sinks, since water-sinks) can drive out again whenever it likes.
    // A buggy that stops in water by choice sinks to the bed and looks stuck: it heads for the
    // nearest dry ground instead, and only then, if it cannot get there, is it in trouble.
    if (afloat && Math.abs(input.y) < 0.1 && !this.holdRecovery) {
      const shore = this.shoreNear(here, here)
      if (shore) this.mind!.hold({ x: shore.x, y: here.y, z: shore.z }, 3, 15)
    }
    this.liquidTime = afloat && Math.abs(input.y) > 0.1 && this.slow() ? this.liquidTime + dt : 0
    this.flippedTime = status.flipped && !this.vehicle.zorbed ? this.flippedTime + dt : 0
    // A rescue holds the bot's own recovery, but never for a bot that is lost.
    if (this.holdRecovery) { if (this.lost(here, groundY)) { this.rescue(); this.mind!.reset() } return }
    if (this.liquidTime >= p.recoveryTime.value || this.flippedTime >= p.recoveryTime.value / 2 || this.mind!.troubleFor >= p.recoveryTime.value || this.lost(here, groundY)) {
      this.rescue(); this.mind!.reset()
    }
  }
  /**
   * A little feeling, shown with the controls the vehicle already has. Drawn over the
   * pursuit's own commands; the ground probe after this still has the last word.
   *   wiggle  the wheels waggle side to side, standing or trotting
   *   nod     a blip of throttle against the brakes: the nose dips and bobs
   *   spin    a tight happy circle on arrival, only with room all round
   */
  private flourish(kind: 'wiggle' | 'nod' | 'spin', t: number, input: InputState, here: { x: number; z: number }, distance: number) {
    if (kind === 'wiggle') { input.x = Math.sin(this.duckClock * 9) * 0.9; return }
    if (kind === 'nod') { const on = t % 0.4 < 0.15; input.y = on ? 0.8 : 0; input.brakes = !on; return }
    // Room for a spin: the target and every other bot at least a spin's width away.
    if (distance < 9) return
    for (let i = 0; i < this.peers.length; i++) {
      const peer = this.peers[i]
      if (peer === this.vehicle || !peer.body.isValid()) continue
      const q = this.imageOf(peer.state.translation(), here, this.peerImage)
      const dx = q.x - here.x, dz = q.z - here.z
      if (dx * dx + dz * dz < 64) return
    }
    input.x = this.index % 2 ? 1 : -1; input.y = 0.55; input.brakes = false
  }
  setTargets(vehicles: readonly Vehicle[]) { this.targets = vehicles; this.targetTime = 2 }
  private selectTarget() {
    // VhiclBot.cs:61 targets the player. VehicleBot.js:14-25 selects nearest, excluding self.
    if (Math.round(p.targetMode.value) === 0) { this.target = this.localPlayer.body.isValid() ? this.localPlayer : null; return }
    const here = this.vehicle.state.translation()
    let distance = Infinity
    this.target = null
    const wrap = this.terrain.wrapSize
    for (let i = 0; i < this.targets.length; i++) {
      const candidate = this.targets[i]
      if (candidate === this.vehicle || !candidate.body.isValid()) continue
      const q = candidate.state.translation()
      const flatSq = flatDistSq(here.x, here.z, q.x, q.z, wrap)
      const dy = q.y - here.y
      const d = flatSq + dy * dy
      if (d < distance) { distance = d; this.target = candidate }
    }
  }
  private static readonly SHORE_RADII = [8, 16, 32, 64, 128, 256] as const
  private static readonly SHORE_COS = Array.from({ length: 16 }, (_, i) => Math.cos(i * (Math.PI / 8)))
  private static readonly SHORE_SIN = Array.from({ length: 16 }, (_, i) => Math.sin(i * (Math.PI / 8)))
  private static readonly GENTLE_SHORE_NORMAL_Y = 0.88
  /**
   * The nearest safe dry ground to `here`, preferring gentle ground (`normal.y >= 0.88`) on the
   * side towards `towards`; at most 256 m. Steep banks are kept only as a fallback when no gentle
   * shore exists within reach (#798).
   */
  private shoreNear(here: { x: number; z: number }, towards: { x: number; z: number }): { x: number; z: number } | null {
    let fallbackBest = Infinity, fallbackX = 0, fallbackZ = 0, hasFallback = false
    for (let r = 0; r < BotBrain.SHORE_RADII.length; r++) {
      const radius = BotBrain.SHORE_RADII[r]
      let gentleBest = Infinity, gentleX = 0, gentleZ = 0, hasGentle = false
      for (let i = 0; i < 16; i++) {
        const x = here.x + BotBrain.SHORE_COS[i] * radius, z = here.z + BotBrain.SHORE_SIN[i] * radius
        if (!isSafeGround(this.terrain, x, z)) continue
        const ny = this.terrain.normalAt(x, z, this.shoreNormal).y
        const passable = !this.navigator || this.navigator.passable(x, z, GROUND_PROFILE)
        const tdx = x - towards.x, tdz = z - towards.z
        const dist = Math.sqrt(tdx * tdx + tdz * tdz)
        if (ny >= BotBrain.GENTLE_SHORE_NORMAL_Y && passable) {
          if (dist < gentleBest) { gentleBest = dist; gentleX = x; gentleZ = z; hasGentle = true }
        } else {
          const steepPenalty = ny < 0.85 ? 2 : 1.35
          const score = dist * steepPenalty + radius
          if (score < fallbackBest) { fallbackBest = score; fallbackX = x; fallbackZ = z; hasFallback = true }
        }
      }
      if (hasGentle) {
        this.shoreScratch.x = gentleX; this.shoreScratch.z = gentleZ
        return this.shoreScratch
      }
    }
    if (hasFallback) {
      this.shoreScratch.x = fallbackX; this.shoreScratch.z = fallbackZ
      return this.shoreScratch
    }
    return null
  }
  private readonly shoreWaitScratch = { x: 0, z: 0 }
  /**
   * Pick a gentle, dry holding spot well back from the waterline when the target is in liquid or
   * on impassable terrain, so holding bots do not slide down steep Alpine banks into the lake (#798).
   */
  private shoreWaitSpot(there: { x: number; z: number }, here: { x: number; z: number }): { x: number; z: number } | null {
    const shore = this.shoreNear(there, here)
    if (!shore) return null
    const ax = shore.x - there.x, az = shore.z - there.z
    const invL = 1 / (Math.sqrt(ax * ax + az * az) || 1)
    const ux = ax * invL, uz = az * invL
    // Pick the nearest inland offset that sits on gentle dry ground with at least 8 m of dry buffer
    // toward the waterline (avoiding both steep lakeside ramps and needlessly distant waiting spots).
    const offsets = [0, 4, 8, 12]
    let fallbackX = shore.x, fallbackZ = shore.z, hasFallback = false
    for (let oi = 0; oi < offsets.length; oi++) {
      const off = offsets[oi]
      const px = shore.x + ux * off, pz = shore.z + uz * off
      if (!this.standable(px, pz)) continue
      const ny = this.terrain.normalAt(px, pz, this.shoreNormal).y
      const buffered =
        isSafeGround(this.terrain, px - ux * 6, pz - uz * 6) &&
        isSafeGround(this.terrain, px - ux * 8, pz - uz * 8) &&
        isSafeGround(this.terrain, px + uz * 4, pz - ux * 4) &&
        isSafeGround(this.terrain, px - uz * 4, pz + ux * 4)
      if (ny >= BotBrain.GENTLE_SHORE_NORMAL_Y && buffered) {
        this.shoreWaitScratch.x = px; this.shoreWaitScratch.z = pz
        return this.shoreWaitScratch
      }
      if (!hasFallback && ny >= 0.85) {
        fallbackX = px; fallbackZ = pz; hasFallback = true
      }
    }
    this.shoreWaitScratch.x = fallbackX; this.shoreWaitScratch.z = fallbackZ
    return this.shoreWaitScratch
  }
  private readonly shoreNormal = new Vector3()
  /** Moving slower over the ground than a buggy paddles or crawls along a bed. */
  private slow(): boolean {
    const v = this.vehicle.state.linvel()
    return v.x * v.x + v.z * v.z < 2.25
  }
  /** Somewhere no tow can reach: below the world, or not a number at all. Recovered at once. */
  private lost(here: { x: number; y: number; z: number }, knownGroundY?: number): boolean {
    if (!Number.isFinite(here.x) || !Number.isFinite(here.y) || !Number.isFinite(here.z)) return true
    const groundY = knownGroundY ?? this.terrain.heightAt(here.x, here.z)
    return here.y < groundY - 10
  }
  /**
   * Hop back to a landing pad now: the old self-rescue, when a rescue has given up (its line
   * says so). Waiting for the timers instead let the bot be noticed again first, and loop.
   */
  recover(): void { this.rescue(); this.mind?.reset() }
  private rescue() {
    // A hop is for bots only: never move a vehicle a person drives (the owner's rule, AGENTS.md).
    if (this.vehicle.isLocal) return
    if (this.requestRecovery) {
      if (this.requestRecovery()) {
        this.lastPosition.copy(this.vehicle.body.translation()); this.immobileTime = this.liquidTime = this.flippedTime = this.strategyTime = this.trunkBackTime = 0
        this.reversing = false; this.routeTime = 0; this.waypoint = null; this.reverseBrake = p.reverseBrakeTime.value; this.rescues++
      }
      return
    }
    for (let i = 0; i < 16; i++) {
      const spawn = this.terrain.spawnPoint(this.index + i + 1)
      if (!isSafeGround(this.terrain, spawn.position.x, spawn.position.z)) continue
      this.vehicle.teleport(spawn.position, spawn.heading)
      this.vehicle.teleportSeq++
      this.lastPosition.copy(spawn.position); this.immobileTime = this.liquidTime = this.flippedTime = this.strategyTime = this.trunkBackTime = 0
      this.reversing = false; this.routeTime = 0; this.waypoint = null; this.reverseBrake = p.reverseBrakeTime.value; this.rescues++; return
    }
  }
  /**
   * Whether gear may be used now. In the games (bots.gameGear) only with a part in them: on
   * the hill at whoever it is driving off the zone, in tag at "it", or by "it" at its target.
   * In free play, bots.tagBeams governs as before.
   */
  mayUseGear: () => boolean = () => {
    const match = this.match
    if (!match) return p.canFire.value
    if (!gameGear.value || !this.target) return false
    if (match.mode === 'hill') return this.hunting
    return this.hunting || (match.it === this.vehicle && this.target === this.gameTarget)
  }
  fixedUpdate(dt: number) {
    if (this.remote) { this.clearZorb(); this.gear?.cancel(); return }
    this.drive(dt)
    if (!this.cyberAir?.flying && !this.match && !this.raceGoal && !this.rescueControl && !this.clearing) {
      this.leaveRoom(this.vehicle.input, this.targets)
      // A watcher can resume its approach after driving off another bot. Keep that spot clear too.
      if (this.directive?.kind === 'control' && this.directive.purpose === 'wildlife') this.leaveRoom(this.vehicle.input, this.peers)
    }
    if (!this.drivingCreatureGoal) this.gear?.step(dt, this.target, this.vehicle.input, this.mayUseGear(), p.canDrive.value)
  }
  private get rescueControl(): boolean {
    return this.directive?.kind === 'control' && this.directive.purpose === 'rescue'
  }
  private groundHeading(): Vector3 {
    const { x, y, z, w } = this.vehicle.state.rotation()
    return this.forward.set(-2 * (x * z + w * y), 0, 2 * (x * x + y * y) - 1).normalize()
  }
  /** A scripted approach (including wildlife watching) can bypass the pilot's parked-car detour.
   * Brake only on a closing course, leaving a bot free to turn away or back out. */
  private leaveRoom(input: InputState, vehicles: readonly Vehicle[]): void {
    if (!input.y || this.vehicle.kind === 'jet' || this.vehicle.zorbed) return
    // The aggression slider explicitly opts pursuit into contact. Watching wildlife never does.
    if (p.aggression.value > p.RAM_AGGRESSION && !this.directive && this.mood === 'chase') return
    const here = this.vehicle.state.translation(), v = this.vehicle.state.linvel()
    const reach = KEEP_GAP + Math.min(12, (v.x * v.x + v.z * v.z) / 16)
    for (const other of vehicles) {
      if (other === this.vehicle || !other.body.isValid()) continue
      const at = this.imageOf(other.state.translation(), here, this.peerImage)
      const dx = at.x - here.x, dz = at.z - here.z
      if (Math.abs(here.y - at.y) > 2 || dx * dx + dz * dz > reach * reach) continue
      const pv = other.state.linvel()
      if (pv.x * pv.x + pv.z * pv.z > 0.25) continue
      const f = this.groundHeading()
      if ((dx * f.x + dz * f.z) * input.y <= 0 || Math.abs(dx * f.z - dz * f.x) > 4) continue
      input.y = 0
      input.brakes = true
      this.immobileTime = this.strategyTime = 0
      return
    }
  }

  private clearing: RAPIER.RigidBody | null = null
  /** Keep going until both axles are clear, even after the last tyre loses roof contact.
   * A car under a bridge never triggers this because no wheel is standing on it. */
  private driveOffRoof(input: InputState): boolean {
    const support = this.vehicle.wheelSupportBody ?? this.clearing
    if (!support?.isValid()) { this.clearing = null; return false }
    const here = this.vehicle.state.translation()
    const at = this.imageOf(support.translation(), here, this.peerImage)
    const dx = at.x - here.x, dz = at.z - here.z
    if (dx * dx + dz * dz >= KEEP_GAP * KEEP_GAP || Math.abs(here.y - at.y) > 4) {
      this.clearing = null
      return false
    }
    this.clearing = support
    const f = this.groundHeading()
    const away = dx * f.x + dz * f.z > 0 ? -1 : 1
    this.wildlifeObs.collect(here.x, here.y, here.z, 16, this.wildlifePad, this.terrain.wrapSize)
    this.solidObs.collect(this.terrain, here.x, here.z, 10, this.trunkMargin)
    const v = this.vehicle.state.linvel()
    // Try the other end only while still on the roof. Once down, never drive back
    // onto the car just because something blocks the last few metres of the exit.
    for (let i = 0; i < (this.vehicle.wheelSupportBody ? 2 : 1); i++) {
      const sign = i === 0 ? away : -away
      const ux = sign * f.x, uz = sign * f.z
      if (this.vehicleAlong(here, ux, uz, 3, support) ||
          this.wildlifeObs.firstHit(ux, uz, 4) < Infinity ||
          this.solidObs.firstHit(ux, uz, 4) < Infinity ||
          !this.standable(here.x + ux * 4, here.z + uz * 4)) continue
      input.brakes = v.x * ux + v.z * uz > WILDLIFE_GENTLE_SPEED
      input.y = input.brakes ? 0 : sign * p.topThrottle.value * 0.6
      this.immobileTime = this.strategyTime = 0
      return true
    }
    if (!this.vehicle.wheelSupportBody) { this.clearing = null; return false }
    input.brakes = true
    return true
  }
  private clearZorb(): void {
    this.zorbUntil = 0
    if (this.vehicle.zorbView) this.vehicle.zorbView = null
    this.flippedTime = 0
  }
  private isWaterAt(px: number, pz: number): boolean {
    if (this.terrain.liquidKindAt) {
      const kind = this.terrain.liquidKindAt(px, pz)
      if (kind && kind !== 'water') return false
    }
    const lh = this.terrain.liquidHeightAt?.(px, pz)
    if (lh == null || !Number.isFinite(lh)) return false
    return this.terrain.heightAt(px, pz) <= lh + 0.3
  }
  /** True when a wheeled Zorb roll along `(dirX, dirZ)` and velocity `(vx, vz)` stays well clear of liquid/edges (#798). */
  private zorbTrajectorySafe(here: { x: number; z: number }, dirX: number, dirZ: number, vx: number, vz: number): boolean {
    if (!isSafeGround(this.terrain, here.x, here.z) || this.isWaterAt(here.x, here.z)) return false
    // Immediate 6 m collar around the bot: never Zorb right on a shoreline lip.
    if (
      !isSafeGround(this.terrain, here.x + 6, here.z) ||
      !isSafeGround(this.terrain, here.x - 6, here.z) ||
      !isSafeGround(this.terrain, here.x, here.z + 6) ||
      !isSafeGround(this.terrain, here.x, here.z - 6)
    ) return false
    const dl = Math.sqrt(dirX * dirX + dirZ * dirZ)
    if (dl > 1e-4) {
      const ux = dirX / dl, uz = dirZ / dl
      // Zorb weaves laterally (+/- 0.35), so check center ray out to 36 m and +/- 0.35 rad fan out to 28 m.
      const c = 0.93937, s = 0.34290 // cos(0.35), sin(0.35)
      const lx = ux * c - uz * s, lz = ux * s + uz * c
      const rx = ux * c + uz * s, rz = -ux * s + uz * c
      for (let d = 4; d <= 36; d += 4) {
        const px = here.x + ux * d, pz = here.z + uz * d
        if (!isSafeGround(this.terrain, px, pz) || this.isWaterAt(px, pz)) return false
        if (d <= 28) {
          if (!isSafeGround(this.terrain, here.x + lx * d, here.z + lz * d)) return false
          if (!isSafeGround(this.terrain, here.x + rx * d, here.z + rz * d)) return false
        }
      }
    }
    const vSq = vx * vx + vz * vz
    if (vSq > 2.25) {
      const invV = 1 / Math.sqrt(vSq), vux = vx * invV, vuz = vz * invV
      for (let d = 4; d <= 28; d += 4) {
        const px = here.x + vux * d, pz = here.z + vuz * d
        if (!isSafeGround(this.terrain, px, pz) || this.isWaterAt(px, pz)) return false
      }
    }
    return true
  }
  /** Playful ground bots intermittently activate Zorb mode on dry slopes (hovercrafts also on water, #134, #798). */
  private stepPlayfulZorb(input: InputState): boolean {
    const wheeled = this.vehicle.kind !== 'jet' && this.vehicle.kind !== 'hovercraft'
    const eligible =
      this.vehicle.kind !== 'jet' &&
      this.mood === 'roam' &&
      p.freeSpirit.value > 0 &&
      !this.match &&
      !this.raceGoal &&
      !this.directive &&
      !this.holdRecovery &&
      p.botsPlayfulZorb.value &&
      zorbSpeed.value > 0 &&
      p.playfulness.value > 0 &&
      p.canDrive.value &&
      p.topThrottle.value > 0
    const mischief = this.mind?.personality.mischief ?? 0.5
    if (!eligible || mischief < 0.4) {
      if (this.zorbUntil > 0 || this.vehicle.zorbView) this.clearZorb()
      return false
    }
    const wasActive = this.clock < this.zorbUntil
    if (!wasActive) {
      if (this.vehicle.zorbView) this.clearZorb()
      if (this.clock < this.zorbCooldownUntil || this.clock < this.zorbCheckAt) return false
    }
    // Snapshot reads (vehicles/bodyState.ts), as in drive: nothing below moves the body.
    const here = this.vehicle.state.translation()
    // Never roll through native wildlife in a Zorb (#795).
    this.wildlifeObs.collect(here.x, here.y, here.z, 24, this.wildlifePad, this.terrain.wrapSize)
    if (this.wildlifeObs.hasWithin(wasActive ? 16 : 22)) {
      if (this.zorbUntil > 0 || this.vehicle.zorbView) this.clearZorb()
      return false
    }
    const v = this.vehicle.state.linvel()
    this.terrain.normalAt(here.x, here.z, this.zorbNormal)
    let dirX = this.zorbNormal.x, dirZ = this.zorbNormal.z
    if (this.zorbNormal.y >= 0.96 || dirX * dirX + dirZ * dirZ < 0.0025) {
      if (v.x * v.x + v.z * v.z > 2.25) { dirX = v.x; dirZ = v.z }
      else {
        const r = this.vehicle.state.rotation()
        dirX = -2 * (r.x * r.z + r.w * r.y)
        dirZ = -(1 - 2 * (r.x * r.x + r.y * r.y))
      }
    }
    // Wheeled bots never Zorb toward liquid or world edges; cancel immediately if nearing water (#798).
    if (wheeled && !this.zorbTrajectorySafe(here, dirX, dirZ, v.x, v.z)) {
      if (wasActive || this.vehicle.zorbView) {
        this.clearZorb()
        this.zorbCooldownUntil = Math.max(this.zorbCooldownUntil, this.clock + 10)
      } else {
        this.zorbCheckAt = this.clock + 2
      }
      return false
    }
    if (!wasActive) {
      this.zorbCheckAt = this.clock + 2
      let triggered = this.zorbNormal.y < 0.94
      if (!triggered && !wheeled) {
        const r = this.vehicle.state.rotation()
        const fwdX = -2 * (r.x * r.z + r.w * r.y), fwdZ = -(1 - 2 * (r.x * r.x + r.y * r.y))
        const invFl = 1 / (Math.sqrt(fwdX * fwdX + fwdZ * fwdZ) || 1)
        const fx = fwdX * invFl, fz = fwdZ * invFl
        triggered = this.isWaterAt(here.x, here.z) || this.isWaterAt(here.x + fx * 10, here.z + fz * 10) || this.isWaterAt(here.x + fx * 18, here.z + fz * 18)
      }
      if (!triggered) return false
      const chance = p.playfulness.value * (0.4 + mischief * 0.5)
      if (this.random() >= chance) return false
      this.zorbUntil = this.clock + 5 + this.random() * 4
      this.zorbCooldownUntil = this.zorbUntil + 25 + this.random() * 25
    }
    const halfYaw = Math.atan2(-dirX, -dirZ) * 0.5
    this.zorbQuat.set(0, Math.sin(halfYaw), 0, Math.cos(halfYaw))
    this.vehicle.zorbView = this.zorbQuat
    input.zorb = true
    input.special = false
    input.brakes = false
    input.y = 0.9
    input.x = Math.sin(this.clock * 2.2) * 0.35
    this.flippedTime = 0
    this.liquidTime = 0
    this.immobileTime = 0
    return true
  }
  /** True when `(x, z)` is dry, inside the world, and (when `checkCliff` is set) passable for wheels. */
  private corridorPointSafe(x: number, z: number, checkCliff: boolean): boolean {
    if (!isSafeGround(this.terrain, x, z)) return false
    if (checkCliff && this.navigator !== null && !this.navigator.passable(x, z, GROUND_PROFILE)) return false
    return true
  }
  /**
   * Sample a braking corridor every 3 m (center + +/- 1.8 m lateral track) along `(ux, uz)` up to
   * `reach` metres. Returns the distance of the nearest hazard, or Infinity when completely clear.
   */
  private probeCorridor(here: { x: number; z: number }, ux: number, uz: number, reach: number, checkCliff: boolean, lateralWidth = 1.8): number {
    const rx = -uz * lateralWidth, rz = ux * lateralWidth
    for (let d = 3; d < reach; d += 3) {
      const cx = here.x + ux * d, cz = here.z + uz * d
      if (!this.corridorPointSafe(cx, cz, checkCliff)) return d
      if (lateralWidth > 0 && (
        !this.corridorPointSafe(cx + rx, cz + rz, checkCliff) ||
        !this.corridorPointSafe(cx - rx, cz - rz, checkCliff)
      )) return d
    }
    const ex = here.x + ux * reach, ez = here.z + uz * reach
    if (!this.corridorPointSafe(ex, ez, checkCliff)) return reach
    if (lateralWidth > 0 && (
      !this.corridorPointSafe(ex + rx, ez + rz, checkCliff) ||
      !this.corridorPointSafe(ex - rx, ez - rz, checkCliff)
    )) return reach
    return Infinity
  }
  /**
   * Choose steering side (+1 right, -1 left) away from water/cliffs along `(ux, uz)`.
   * Compares dry clearance on +/- 30 deg and +/- 60 deg fans; falls back to per-bot parity when tied.
   */
  private steerAwayFromWet(here: { x: number; z: number }, ux: number, uz: number, checkCliff: boolean): number {
    // 30 deg (cos=0.866, sin=0.5) and 60 deg (cos=0.5, sin=0.866). Right turn in XZ (fwd=-Z) rotates +angle: (ux*c - uz*s, ux*s + uz*c).
    let rightScore = 0, leftScore = 0
    for (let ai = 0; ai < 2; ai++) {
      const c = ai === 0 ? 0.866025 : 0.5, s = ai === 0 ? 0.5 : 0.866025
      const rux = ux * c - uz * s, ruz = ux * s + uz * c
      const lux = ux * c + uz * s, luz = -ux * s + uz * c
      for (let d = 4; d <= 16; d += 4) {
        if (this.corridorPointSafe(here.x + rux * d, here.z + ruz * d, checkCliff)) rightScore += 1
        else break
      }
      for (let d = 4; d <= 16; d += 4) {
        if (this.corridorPointSafe(here.x + lux * d, here.z + luz * d, checkCliff)) leftScore += 1
        else break
      }
    }
    if (rightScore !== leftScore) return rightScore > leftScore ? 1 : -1
    return this.index % 2 ? -1 : 1
  }
  /**
   * Multi-point braking-corridor guard for wheeled bots (chase, duckling, and roam/shore-hold):
   * stops bots with firm `input.brakes = true` before they coast or slide downhill into water,
   * then backs/steers toward the dry side without reversing over another wet edge (#798).
   */
  private applyLiquidGuard(input: InputState, here: { x: number; y?: number; z: number }, waypointActive: boolean, checkCliff: boolean, mindDriven = false): void {
    const r = this.vehicle.state.rotation(), qx = r.x, qy = r.y, qz = r.z, qw = r.w
    const rawFx = -2 * (qx * qz + qw * qy), rawFz = -(1 - 2 * (qx * qx + qy * qy))
    const invF = 1 / (Math.sqrt(rawFx * rawFx + rawFz * rawFz) || 1)
    const fx = rawFx * invF, fz = rawFz * invF
    const v = this.vehicle.state.linvel()
    const speed = Math.sqrt(v.x * v.x + v.z * v.z)
    const fwdSpeed = v.x * fx + v.z * fz
    const onSafeHere = isSafeGround(this.terrain, here.x, here.z)
    const commandingMove = !input.brakes && Math.abs(input.y) > 0.05
    // Peacefully parked on dry ground with brakes held: do not twitch.
    if (onSafeHere && !commandingMove && speed < 0.6) return

    const direction = input.y < -0.05 || (Math.abs(input.y) <= 0.05 && fwdSpeed < -0.6) ? -1 : 1
    const ux = fx * direction, uz = fz * direction
    const lateral = mindDriven ? 0 : 1.8
    // When Mind is already routing/swerving around a lake or beach, keep a generous emergency braking
    // envelope (~v^2/10) so downhill sandy shores never slide wheeled bots into water/lava (#798).
    const lookAhead = mindDriven
      ? Math.max(5, Math.min(22, speed * speed * (1 / 10) + 3.5))
      : waypointActive
        ? Math.max(5, Math.min(18, speed * 0.9 + 3))
        : Math.max(6, Math.min(45, Math.max(speed * 0.9 + 3, speed * speed * (1 / 10) + 4)))

    let hazard = !onSafeHere
    if (!hazard && (commandingMove || fwdSpeed * direction > 0.6)) {
      const hitDist = this.probeCorridor(here, ux, uz, lookAhead, checkCliff, lateral)
      if (hitDist < Infinity) {
        const emergencyDist = Math.max(5, speed * speed * (1 / 10) + 3.0)
        hazard = !mindDriven || Math.abs(input.x) < 0.35 || hitDist <= emergencyDist
      }
    }
    let velHazard = false
    if (!hazard && speed > 0.8) {
      const invV = 1 / speed
      const velReach = mindDriven
        ? Math.max(5, Math.min(22, speed * speed * (1 / 10) + 3.5))
        : Math.max(5, Math.min(45, speed * speed * (1 / 10) + 4))
      // Always guard velocity corridor against liquid & world edge (never cliffs in roam so roads stay smooth).
      velHazard = this.probeCorridor(here, v.x * invV, v.z * invV, velReach, false, lateral) < Infinity
      hazard = velHazard
    }
    if (!hazard) return

    // Signed speed moving toward the detected hazard.
    const speedIntoHazard = velHazard ? speed : fwdSpeed * direction
    const awaySide = this.steerAwayFromWet(here, ux, uz, checkCliff)
    if (speedIntoHazard > 0.8) {
      // Rolling or sliding toward water: slam firm brakes and steer away from the wet edge.
      input.brakes = true
      input.y = 0
      input.x = awaySide * direction
      return
    }
    // In Mind-driven mode, once slow on safe ground, let Mind turn along its planned route unless
    // the bot is actively commanding throttle into immediate water (< 4.5 m) or standing on the wet band.
    if (mindDriven && onSafeHere && (!commandingMove || this.probeCorridor(here, ux, uz, 4.5, false, 0) === Infinity)) {
      return
    }
    // Crawling or stopped near the edge: reverse away only if the opposite direction is dry and clear of wildlife (#795) and vehicles (#1200); otherwise hold brakes.
    const backClear = this.probeCorridor(here, -ux, -uz, 9, false) === Infinity
    let wildlifeBehind = false
    if (backClear) {
      this.wildlifeObs.collect(here.x, here.y ?? this.vehicle.state.translation().y, here.z, 12, this.wildlifePad, this.terrain.wrapSize)
      wildlifeBehind = this.wildlifeObs.count > 0 && this.wildlifeObs.firstHit(-ux, -uz, 9) < Infinity
    }
    // The ground 3 m back is dry, so it never backs much farther than that before the mind drives on.
    if (backClear && !wildlifeBehind && !this.vehicleAlong(here, -ux, -uz, 4)) {
      input.brakes = false
      input.y = -direction * p.topThrottle.value * 0.55
      // Reversing swings the nose away from the steered side, so invert awaySide when direction > 0.
      input.x = awaySide * -direction
    } else {
      input.brakes = true
      input.y = 0
      input.x = 0
    }
  }
  /**
   * The hill in turns. A bot holds the zone for 20 to 35 seconds, then goes elsewhere for 15
   * to 25 (seeded per bot), so bots fight for it without parking in it for good: a person is
   * never stalled indefinitely, and a parked bot can always be pushed. True while contesting.
   */
  private hillSpell(dt: number): boolean {
    this.hillTime -= dt
    if (this.hillTime <= 0) {
      this.hillPhase = this.hillPhase === 'contest' ? 'away' : 'contest'
      const r = this.random()
      this.hillTime = this.hillPhase === 'contest' ? 20 + r * 15 : 15 + r * 10
      if (this.hillPhase === 'away') { this.mind?.reset(); this.moodTime = 0 }
    }
    return this.hillPhase === 'contest'
  }
  /** True when another vehicle stands in the way within `reach` metres along `(ux, uz)`, so driving there would push it. One overhead, in the air or on a deck, does not. */
  private vehicleAlong(here: { x: number; z: number }, ux: number, uz: number, reach: number, ignore?: RAPIER.RigidBody): boolean {
    const wrap = this.terrain.wrapSize, y = this.vehicle.state.translation().y
    for (let pass = 0; pass < 2; pass++) {
      const list = pass === 0 ? this.targets : this.peers
      for (let i = 0; i < list.length; i++) {
        const other = list[i]
        if (other === this.vehicle || other.body === ignore || !other.body.isValid()) continue
        const q = other.state.translation()
        if (Math.abs(q.y - y) > 4) continue
        const dx = (wrap ? nearestImage(q.x, here.x, wrap) : q.x) - here.x, dz = (wrap ? nearestImage(q.z, here.z, wrap) : q.z) - here.z
        const along = dx * ux + dz * uz
        // Half of each vehicle's length past the reach, and half of each one's width to either side.
        if (along > 0 && along < reach + 3 && Math.abs(dz * ux - dx * uz) < 3.5) return true
      }
    }
    return false
  }
  /** Nearest other vehicle within `radius` metres, for a bot that is "it" to run from. */
  private nearestWithin(here: { x: number; z: number }, radius: number): Vehicle | null {
    let best: Vehicle | null = null, bestMetric = radius * radius
    const wrap = this.terrain.wrapSize
    for (let pass = 0; pass < 2; pass++) {
      const list = pass === 0 ? this.targets : this.peers
      for (let i = 0; i < list.length; i++) {
        const candidate = list[i]
        if (candidate === this.vehicle || !candidate.body.isValid()) continue
        const q = candidate.state.translation()
        const m = flatDistSq(here.x, here.z, q.x, q.z, wrap)
        if (m <= bestMetric) { bestMetric = m; best = candidate }
      }
    }
    return best
  }
  /**
   * Enforce #795 native wildlife personal-space & speed etiquette on any 'control' directive
   * (StructurePlay, CavernHangout, SolarCampfire, HostRescue, etc.) so scripted maneuvers never
   * blast past or reverse through deer/crabs while Mind is bypassed.
   */
  private applyControlWildlifeGuard(input: InputState, here: { x: number; y: number; z: number }): void {
    if (this.vehicle.kind === 'jet') return
    this.wildlifeObs.collect(here.x, here.y, here.z, 24, this.wildlifePad, this.terrain.wrapSize)
    if (this.wildlifeObs.count === 0) return
    const r = this.vehicle.state.rotation(), qx = r.x, qy = r.y, qz = r.z, qw = r.w
    const rawFx = -2 * (qx * qz + qw * qy), rawFz = -(1 - 2 * (qx * qx + qy * qy))
    const invF = 1 / (Math.sqrt(rawFx * rawFx + rawFz * rawFz) || 1)
    const fx = rawFx * invF, fz = rawFz * invF
    const v = this.vehicle.state.linvel()
    const speed = Math.sqrt(v.x * v.x + v.z * v.z)
    const wg = this.wildlifeObs.evaluateGuard(fx, fz, v.x, v.z, this.wildlifeBrake)
    // Preserve calm parked wheel wiggles (e.g. WildlifeWatchDirector).
    if (input.brakes && Math.abs(input.y) < 0.05 && speed < 0.5) return

    // Never drive or reverse directly into a nearby animal's bubble.
    if (input.y < -0.05 && this.wildlifeObs.firstHit(-fx, -fz, 12) < Infinity) {
      input.y = 0
      input.brakes = true
      return
    }
    if (input.y > 0.05 && this.wildlifeObs.firstHit(fx, fz, 10) < Infinity && (wg.yielding || wg.intruding)) {
      input.y = 0
      input.brakes = true
      return
    }
    if (wg.intruding) {
      const moveSign = input.y < -0.05 ? -1 : input.y > 0.05 ? 1 : 0
      const movingAway = moveSign !== 0 && moveSign * (fx * wg.awayX + fz * wg.awayZ) > 0.25
      if (!movingAway || speed > WILDLIFE_GENTLE_SPEED) {
        input.y = 0
        input.brakes = true
      } else {
        input.y = Math.max(-0.35, Math.min(0.35, input.y))
      }
      return
    }
    if (wg.yielding) {
      input.y = 0
      input.brakes = true
      return
    }
    if (wg.speedLimit < Infinity) {
      if (speed > wg.speedLimit + 0.15) {
        input.y = 0
        input.brakes = true
      } else if (speed > Math.max(0.5, wg.speedLimit - 0.35) && Math.abs(input.y) > 0.25) {
        input.y = Math.sign(input.y) * 0.25
      }
    }
  }
  private isGone(v: Vehicle): boolean { return !v.body.isValid() || v === this.vehicle }
  /** Drive to a place the ordinary way, round whatever stands between, and stay there. Needs a mind. `fresh`: a new trip. */
  driveTo(dt: number, input: InputState, to: { x: number; y: number; z: number }, radius: number, seconds: number, fresh: boolean): void {
    if (fresh || this.mind!.activity.kind !== 'hold') this.mind!.hold({ x: to.x, y: to.y, z: to.z }, radius, seconds)
    this.mood = 'roam'; this.roam(dt, input, this.vehicle.body.translation())
  }

  /** Act on the directive. True when it has driven this step; false to carry on as usual. */
  private steerByDirective(dt: number, input: InputState): boolean {
    const d = this.directive!, mind = this.mind!
    if (('until' in d && this.clock >= d.until) || ((d.kind === 'follow' || d.kind === 'chase') && this.isGone(d.leader)) || (d.kind === 'avoid' && this.isGone(d.threat))) {
      this.directive = this.applied = null; mind.reset(); this.moodTime = 0
      return false
    }
    const fresh = this.applied !== d
    this.applied = d
    const left = 'until' in d ? d.until - this.clock : 0
    const here = this.vehicle.body.translation()
    switch (d.kind) {
      case 'control':
        if (!d.step(dt, input)) { this.directive = this.applied = null; mind.reset(); this.moodTime = 0 }
        else this.applyControlWildlifeGuard(input, here)
        return true
      case 'stay':
        input.brakes = true
        return true
      case 'goto':
        this.driveTo(dt, input, d, d.radius, left, fresh)
        return true
      case 'avoid':
        if (fresh || mind.activity.kind !== 'flee') mind.flee(d.threat, left)
        this.mood = 'roam'; this.roam(dt, input, here)
        return true
      case 'chase':
        if (fresh || mind.activity.kind !== 'follow' || mind.activity.leader !== d.leader) mind.pursue(d.leader, left)
        this.mood = 'roam'; this.roam(dt, input, here)
        return true
      case 'follow':
        // The ordinary duckling follow, pointed at this leader rather than the host.
        this.target = d.leader; this.mood = 'chase'; this.moodTime = Math.max(this.moodTime, 1)
        return false
    }
  }
  private drive(dt: number) {
    // Do not even clear input: network playback owns this state.
    if (this.remote) return
    if (!Number.isFinite(dt) || dt < 0) dt = 0
    const input = this.vehicle.input
    input.x = 0; input.y = 0; input.z = 0; input.w = 0
    input.brakes = false; input.fire = false; input.zorb = false
    // Hovercraft consumes edges. Keep its previous latch until a pilot requests another mode.
    if (this.vehicle.kind !== 'hovercraft') input.special = false
    else {
      const subParam = this.hoverSubModeParam ?? (this.hoverSubModeParam = params.get('hover.subMode'))
      if (!subParam?.value) input.special = false
    }
    this.clock += dt
    this.targetTime += dt; this.fireTime += dt
    // VehicleBot.js:11 refreshes enemies every two seconds; invalid targets refresh immediately.
    if (this.targetTime >= 2 || !this.target?.body.isValid()) { this.selectTarget(); this.targetTime = 0 }
    const canDrive = p.canDrive.value, canMove = canDrive && p.topThrottle.value > 0
    // Stay with a jump through changes of mood. Tows and orders take priority.
    if (this.cyberAir?.step(dt, input, canMove && !this.directive && !this.holdRecovery &&
      !this.clearing && !this.creatureGoal && !this.match && !this.raceGoal && !this.gear?.towing)) {
      this.immobileTime = this.flippedTime = 0
      return
    }
    if (canMove && !this.rescueControl && this.driveOffRoof(input)) return
    const creature = this.creatureGoal
    if (creature && this.freeForCreature && this.encounterPilot) {
      if (!this.drivingCreatureGoal) { this.clearZorb(); this.gear?.cancel(); this.mind?.reset() }
      this.drivingCreatureGoal = true
      const status = this.encounterPilot.drive(creature, input, dt)
      input.y *= p.topThrottle.value
      this.immobileTime = status.stuckFor
      this.flippedTime = status.flipped ? dt : 0
      return
    }
    if (this.drivingCreatureGoal) {
      this.drivingCreatureGoal = false
      this.mind?.reset()
      this.moodTime = 0
    }
    // A rescue under way (a 'control' directive) outranks a race: a tow is not dropped mid-pull.
    if (this.directive?.kind === 'control' && this.mind && canMove && this.steerByDirective(dt, input)) return
    if (this.raceGoal && this.mind && canMove) {
      if (this.raceGoal.countdown) {
        if (this.racing) { this.mind.reset(); this.racing = false; this.raceDestX = NaN; this.raceDestZ = NaN }
        input.brakes = true
        return
      }
      const dest = this.raceGoal.destination
      if (!this.racing || this.raceDestX !== dest.x || this.raceDestZ !== dest.z) {
        this.mind.hold(dest, Math.max(1, dest.radius / 2), 125, true)
        this.racing = true
        this.raceDestX = dest.x
        this.raceDestZ = dest.z
      }
      this.roam(dt, input, this.vehicle.state.translation()); return
    }
    if (this.racing) { this.mind?.reset(); this.racing = false; this.raceDestX = NaN; this.raceDestZ = NaN; this.moodTime = 0 }
    if (this.directive && this.mind && canMove && this.steerByDirective(dt, input)) { this.clearZorb(); return }
    if (this.stepPlayfulZorb(input)) return
    // A part in a game (BotManager.assignGames): on the hill, someone in the zone to drive off;
    // in tag, whoever is "it", to take the role. Then the target is theirs.
    {
      const m = this.match, g = this.gameTarget
      this.hunting = Boolean(m && g?.body.isValid() && g !== this.vehicle && (m.mode === 'hill' || (m.mode === 'tag' && m.it === g && this.clock >= this.regroupUntil)))
      if (this.hunting) this.target = g
    }
    let cachedHere: { x: number; y: number; z: number } | undefined
    let cachedThere: { x: number; y: number; z: number } | undefined
    let cachedTarget: Vehicle | null = null
    if (this.mind && canMove) {
      // Snapshot reads (bodyState.ts), as below: nothing here moves a body before `here` and
      // `there` are last read (a rescue returns at once), and neither is written to.
      const here = cachedHere = this.vehicle.state.translation()
      const there = this.target ? (cachedTarget = this.target, cachedThere = this.imageOf(this.target.state.translation(), here)) : undefined
      const match = this.match
      if (match?.mode === 'hill' && match.zone) {
        if (this.hunting) {
          // Someone is in the zone: drive at them to ram them off it (the grapple is gear).
          this.mood = 'chase'; this.moodTime = Math.max(this.moodTime, 1)
        } else if (this.mayContest && this.hillSpell(dt)) {
          if (this.mind.activity.kind !== 'hold') this.mind.hold(match.zone, match.zone.radius, 120, true)
          this.mood = 'roam'; this.roam(dt, input, here); return
        }
      } else if (match?.mode === 'tag' && match.it?.body.isValid()) {
        if (match.it === this.vehicle) {
          // It: run from whoever comes close, catchably (the flee re-plans every two seconds,
          // and a gentler bot runs slower); between threats, keep near someone to score on.
          if (this.gameTarget?.body.isValid()) this.target = this.gameTarget
          const chaser = this.nearestWithin(here, 45)
          if (chaser) {
            if (this.mind.activity.kind !== 'flee' || this.mind.activity.leader !== chaser) this.mind.flee(chaser, 6)
            this.mood = 'roam'; this.roam(dt, input, here)
            input.y *= 0.6 + 0.4 * skill(ramming.value, 'unit')
            return
          }
        } else if (this.hunting) {
          // Someone else is it: go and take the role, cutting them off.
          this.mood = 'chase'; this.moodTime = Math.max(this.moodTime, 1)
        }
      }
      // The older competitive tag below (above RAM_AGGRESSION, or following off) still applies
      // to a bot the games gave no part.
      if (!this.hunting && !this.playful && match?.mode === 'tag' && match.it?.body.isValid()) {
        if (match.it === this.vehicle) {
          // It: hunt whoever is nearest, relentlessly, until someone else is it.
          this.mood = 'chase'; this.moodTime = Math.max(this.moodTime, 1); this.target = this.nearestOther(here) ?? this.target
        } else {
          const t = match.it.state.translation(), wrap = this.terrain.wrapSize
          const closeIt = flatDistSq(here.x, here.z, t.x, t.z, wrap) < 4900
          if (closeIt || this.mind.activity.kind === 'flee') {
            if (this.mind.activity.kind !== 'flee') this.mind.flee(match.it, 10)
            this.mood = 'roam'; this.roam(dt, input, here); return
          }
        }
      }
      this.moodTime -= dt
      if (this.moodTime <= 0) {
        const mdx = there ? there.x - here.x : 0, mdz = there ? there.z - here.z : 0
        this.chooseMood(there ? Math.sqrt(mdx * mdx + mdz * mdz) : Infinity)
      }
      // In Explore, bot jets join wingtip formation alongside an airborne flying player jet.
      if (this.vehicle.kind === 'jet' && !match && p.jetForwardFlight.value && p.jetFormationDist.value > 0) {
        let flyLeader: Vehicle | null = null
        let bestDistSq = p.jetFormationDist.value * p.jetFormationDist.value
        const wrap = this.terrain.wrapSize
        const count = this.targets.length || 1
        for (let ci = 0; ci < count; ci++) {
          const cand = this.targets.length ? this.targets[ci] : this.localPlayer
          if (cand === this.vehicle || cand.botDriven || cand.kind !== 'jet' || !cand.body.isValid()) continue
          const tv = cand.state.linvel()
          const tSpeedSq = tv.x * tv.x + tv.z * tv.z
          const winged = (cand as { wingsOpen?: boolean }).wingsOpen === true || tSpeedSq > 576
          if (!winged || tSpeedSq <= 400) continue
          const tp = cand.state.translation()
          const dSq = flatDistSq(here.x, here.z, tp.x, tp.z, wrap)
          if (dSq > bestDistSq) continue
          const liq = this.terrain.liquidKindAt && !this.terrain.liquidKindAt(tp.x, tp.z) ? -Infinity : (this.terrain.liquidHeightAt?.(tp.x, tp.z) ?? -Infinity)
          const ground = Math.max(this.terrain.heightAt(tp.x, tp.z), liq)
          if (tp.y - ground <= 10) continue
          bestDistSq = dSq; flyLeader = cand
        }
        if (flyLeader) {
          let slot = 0
          const myIdx = this.peers.indexOf(this.vehicle)
          for (let i = 0; i < this.peers.length; i++) {
            const peer = this.peers[i]
            if (peer === this.vehicle || !peer.botDriven || peer.kind !== 'jet' || !peer.body.isValid()) continue
            if (peer.id && this.vehicle.id ? peer.id < this.vehicle.id : myIdx > i) slot++
          }
          this.duck.active = false
          const status = this.mind.stepFormation(flyLeader, slot, this.peers, dt, input, here)
          this.flippedTime = status.flipped ? this.flippedTime + dt : 0
          if (this.lost(here) || (!this.holdRecovery && this.flippedTime >= p.recoveryTime.value / 2)) {
            this.rescue(); this.mind.reset()
          }
          return
        }
      }
      // The original pursuit below steers wheels. A hovercraft or a jet chases through its
      // mind instead: it tails the target with its own pilot. When not hunting for contact,
      // honour Mind voluntarily ending an idle follow instead of forcing it straight back into
      // pursue on the next step while the target is still parked.
      const wheeled = this.vehicle.kind !== 'jet' && this.vehicle.kind !== 'hovercraft'
      if (!wheeled && this.mood === 'chase' && this.target) {
        const followingTarget = this.mind.activity.leader === this.target && this.mind.activity.kind === 'follow'
        if (this.hunting) {
          if (!followingTarget) this.mind.pursue(this.target, Math.max(this.moodTime, 5), true)
          this.mindPursuing = true
        } else if (!followingTarget) {
          const tv = this.target.state.linvel()
          const targetMoving = tv.x * tv.x + tv.z * tv.z >= 2.25
          if (!this.mindPursuing || targetMoving || p.freeSpirit.value <= 0) {
            this.mind.pursue(this.target, Math.max(this.moodTime, 0), false)
            this.mindPursuing = true
          }
        }
      } else if (this.mood !== 'chase') {
        this.mindPursuing = false
      }
      if (this.mood === 'roam' || !this.target || !wheeled) { this.roam(dt, input, here); return }
    }
    if (!this.target) return
    const here = cachedHere ?? this.vehicle.state.translation()
    const there = cachedTarget === this.target && cachedThere ? cachedThere : this.imageOf(this.target.state.translation(), here)
    // Snapshot reads (bodyState.ts): neither this vehicle nor its target is moved during drive.
    const r = this.vehicle.state.rotation(), qx = r.x, qy = r.y, qz = r.z, qw = r.w
    this.forward.set(-2 * (qx * qz + qw * qy), -2 * (qy * qz - qw * qx), -(1 - 2 * (qx * qx + qy * qy)))
    this.up.set(2 * (qx * qy - qw * qz), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz + qw * qx))
    const dx = there.x - here.x, dz = there.z - here.z, distance = Math.sqrt(dx * dx + dz * dz)
    const velocity = this.vehicle.state.linvel(), speed = Math.sqrt(velocity.x * velocity.x + velocity.z * velocity.z)
    // Outside races, a playful bot trails its target like a duckling. Being tagged
    // does not silently change the player's following choice.
    const ducking = this.mind !== null && this.playful && !this.hunting && !this.raceGoal && canDrive
    if (ducking) this.duck.follow(this.target)
    this.duck.active = ducking
    let targetVelocity: { x: number; y: number; z: number } | undefined
    const step = ducking ? this.duck.step(dt, here, there, p.playfulness.value, this.isStandable, targetVelocity = this.target.state.linvel(), speed) : null
    // On a road the duckling steers as the pursuit does: the road waypoints are tuned for
    // switchbacks and banks. The duck then only sets its speed, which is what keeps the line.
    // Off road it heads for its place on the leader's track (the pursuit would aim ahead of
    // a moving leader); gathering and giving way are always the duck's.
    const duck = step && (step.mode !== 'line' || !this.waypoint) ? step : null
    this.duckClock += dt
    // The pursuit below drives straight at the target. When a cliff or liquid lies on that
    // line and no road leads there, the mind takes the detour: it follows a planned route
    // with the same pilot that tours the island, then hands back once the way is clear.
    if (this.mind && this.navigator && canMove) {
      this.lineTime -= dt
      if (this.lineTime <= 0) {
        // A target where wheels cannot go (in lava or water, on a cliff) is not followed in: the
        // bot waits on gentle dry ground well back from the shore, and the chase resumes on land.
        // Close in, the straight line is still checked for liquid (a bank, a lava tongue).
        this.targetAshore = this.standable(there.x, there.z)
        this.lineClear = this.targetAshore && (distance < 18 ? !this.liquidBetween(here, there) : this.clearLine(here, there))
        // Refresh promptly when moving fast or near the shore so bots never coast 10 m blindly (#798).
        this.lineTime = speed > 6 || !this.targetAshore || distance < 40 ? 0.15 : 0.4
        if (!this.targetAshore && !this.afloatAt(here)) {
          const waitSpot = this.shoreWaitSpot(there, here)
          const wx = waitSpot ? waitSpot.x : here.x, wz = waitSpot ? waitSpot.z : here.z
          // Re-planned only when the waiting place moves: a fresh hold drops the route.
          const d = this.mind.activity.kind === 'hold' ? this.mind.activity.destination : null
          if (!d || flatDistSq(d.x, d.z, wx, wz, this.terrain.wrapSize) > 9) this.mind.hold({ x: wx, y: here.y, z: wz }, 4, 30)
        }
      }
      if (!this.targetAshore) { this.roam(dt, input, here); return }
      if (!this.lineClear && !this.waypoint) {
        if (this.mind.activity.leader !== this.target || this.mind.activity.kind !== 'follow') this.mind.pursue(this.target, 30, this.hunting)
        this.roam(dt, input, here); return
      }
    }
    targetVelocity ??= this.target.state.linvel()
    const lead = Math.min(0.8, distance * (1 / 45)) * p.aggression.value
    let aimX = duck ? duck.x : there.x + targetVelocity.x * lead, aimZ = duck ? duck.z : there.z + targetVelocity.z * lead
    if (this.hunting) {
      // Cut them off: head for where we can meet, at the speed this bot can make, blended from
      // where they are by the interception skill; a second pursuer takes the other flank.
      const reach = Math.max(speed, p.cornerSpeed.value)
      const meet = interceptPoint(here, reach, there, targetVelocity, skill(interceptSkill.value, 'unit'))
      const side = pincerOffset(this.gameSlot, this.gameOf, distance)
      if (side !== 0) {
        const tx = meet.x - here.x, tz = meet.z - here.z, invTl = side / (Math.sqrt(tx * tx + tz * tz) || 1)
        aimX = meet.x + tz * invTl; aimZ = meet.z - tx * invTl
      } else {
        aimX = meet.x; aimZ = meet.z
      }
    }
    const liquid = this.terrain.liquidKindAt && !this.terrain.liquidKindAt(here.x, here.z) ? undefined : this.terrain.liquidHeightAt?.(here.x, here.z)
    let groundY: number | undefined
    let afloat = false
    if (liquid != null && Number.isFinite(liquid)) {
      groundY = this.terrain.heightAt(here.x, here.z)
      afloat = groundY <= liquid + 0.15 && !isRoadFord(this.terrain, here.x, here.z)
    }
    // Chasing, a bot in liquid always heads for the shore (below): trouble only while slow.
    this.liquidTime = afloat && p.canDrive.value && velocity.x * velocity.x + velocity.z * velocity.z < 2.25 ? this.liquidTime + dt : 0
    if (afloat) {
      // Bots try to crawl toward dry ground before requesting a return to their pad.
      const shore = this.shoreNear(here, there)
      if (shore) { aimX = shore.x; aimZ = shore.z }
    }
    this.routeTime -= dt
    if (this.routeTime <= 0) {
      // Roads are given inside the tile; on a wrapping world this bot may be at an image
      // outside it. Ask in tile coordinates, then bring the answer back beside the bot.
      const w = this.terrain.wrapSize
      let from = here, to = there
      if (w) {
        this.wrapFrom.x = wrapCoord(here.x, w); this.wrapFrom.y = here.y; this.wrapFrom.z = wrapCoord(here.z, w)
        this.wrapTo.x = wrapCoord(there.x, w); this.wrapTo.y = there.y; this.wrapTo.z = wrapCoord(there.z, w)
        from = this.wrapFrom; to = this.wrapTo
      }
      const found = !afloat && distance > 4 ? roadWaypoint(this.terrain, from, to, Math.max(8, Math.min(16, speed * 0.6))) : null
      if (found && w) {
        Object.assign(this.waypointScratch, found)
        this.waypointScratch.x = nearestImage(found.x, here.x, w)
        this.waypointScratch.z = nearestImage(found.z, here.z, w)
        this.waypoint = this.waypointScratch
      } else {
        this.waypoint = found
      }
      this.routeTime = 0.4
    }
    // A duckling keeps to the target's own track, which is already the way the target drove.
    const waypoint = !duck && !afloat && distance > 4 ? this.waypoint : null
    if (waypoint) { aimX = waypoint.x; aimZ = waypoint.z }
    // Stable per-bot lateral offsets fade out near contact so every bot can still ram.
    const spread = this.hunting ? 0 : this.spreadSeed * p.approachSpread.value * Math.min(1, Math.max(0, distance - 8) * 0.05)
    if (!duck && !afloat && distance > 0.1) {
      const ax = aimX - here.x, az = aimZ - here.z, invLen = 1 / (Math.sqrt(ax * ax + az * az) || 1)
      const offset = (waypoint ? Math.max(-1, Math.min(1, spread)) : spread) * invLen
      aimX += az * offset; aimZ -= ax * offset
    }
    // Repel nearby allies, never the selected target. This prevents a single-file pileup.
    // Cache wrapped peer positions when a waypoint is active so the road-traffic pass reuses them without a second WASM FFI sweep.
    const peers = this.peers
    const cachePeers = waypoint !== null && peers.length > 0
    if (cachePeers && this.peerCache.length < peers.length * 4) this.peerCache = new Float64Array(peers.length * 4)
    const pc = this.peerCache
    const repelScale = waypoint ? 0.25 : 2
    for (let i = 0; i < peers.length; i++) {
      const peer = peers[i]
      if (peer === this.vehicle) { if (cachePeers) pc[i * 4] = 0; continue }
      if (peer === this.target) {
        if (cachePeers) { pc[i * 4] = 1; pc[i * 4 + 1] = there.x; pc[i * 4 + 2] = there.y; pc[i * 4 + 3] = there.z }
        continue
      }
      if (!peer.body.isValid()) { if (cachePeers) pc[i * 4] = 0; continue }
      // The snapshot (bodyState.ts): every bot reads every peer each step, and nothing here moves them.
      const pos = this.imageOf(peer.state.translation(), here, this.peerImage)
      if (cachePeers) { pc[i * 4] = 1; pc[i * 4 + 1] = pos.x; pc[i * 4 + 2] = pos.y; pc[i * 4 + 3] = pos.z }
      const px = here.x - pos.x, pz = here.z - pos.z
      const sepSq = px * px + pz * pz
      if (sepSq > 0.01 && sepSq < 49) {
        const separation = Math.sqrt(sepSq), push = (7 - separation) * repelScale / separation
        aimX += px * push; aimZ += pz * push
      }
    }
    // On a road, queue behind traffic instead of steering around it toward the edge.
    // Include the pursued player: catching a slow leader is not permission to ram on a bend.
    let trafficLimit = Infinity
    const aimDx = aimX - here.x, aimDz = aimZ - here.z
    const roadAhead = aimDx * this.forward.x + aimDz * this.forward.z
    if (waypoint && roadAhead > 0 && roadAhead * roadAhead > (aimDx * aimDx + aimDz * aimDz) * 0.64) {
      let seenTarget = this.hunting || !this.target
      const fx = this.forward.x, fz = this.forward.z
      for (let i = 0; i <= peers.length; i++) {
        const peer: Vehicle | null = i < peers.length ? peers[i]! : (!seenTarget ? this.target : null)
        if (!peer) break
        if (peer === this.target) seenTarget = true
        let posX: number, posY: number, posZ: number
        if (i < peers.length && cachePeers) {
          if (pc[i * 4] === 0) continue
          posX = pc[i * 4 + 1]; posY = pc[i * 4 + 2]; posZ = pc[i * 4 + 3]
        } else {
          if (peer === this.vehicle || !peer.body.isValid()) continue
          const pos = peer === this.target ? there : this.imageOf(peer.state.translation(), here, this.peerImage)
          posX = pos.x; posY = pos.y; posZ = pos.z
        }
        const px = posX - here.x, pz = posZ - here.z
        const ahead = px * fx + pz * fz
        const side = Math.abs(px * fz - pz * fx)
        if (ahead <= 3 || ahead > 25 || side > 4 || Math.abs(posY - here.y) > 6) continue
        const v = peer === this.target ? targetVelocity : peer.state.linvel(), along = Math.max(0, v.x * fx + v.z * fz)
        trafficLimit = Math.min(trafficLimit, Math.max(0, along + (ahead - 6 - speed * 0.7) * 0.8))
      }
    }
    // Playful by default: below RAM_AGGRESSION the chase ends a little way short of the
    // target, closing no faster than it pulls away plus a margin that shrinks to nothing at
    // KEEP_GAP, so a bot catches up, matches speed and waits rather than ramming. In tag a
    // bot that is "it" must touch to pass it on: it may close all the way, but only at a
    // tap's speed. The limit rides on the traffic brake below, which also stops a bot
    // waiting politely from counting as stuck.
    // Getting out of a reversing target's way is the one time the gap must not hold a bot back.
    // Only while heading toward it: a bot moving off to a place farther away is not closing.
    const toward = (aimX - here.x) * dx + (aimZ - here.z) * dz > 0
    if (this.hunting && distance > 0.1 && toward) {
      // In a game contact is the point: close as fast as the ramming skill commits to, from a
      // firm nudge (about 3 m/s faster than the target) to a full-speed hit.
      const away = (targetVelocity.x * dx + targetVelocity.z * dz) / distance
      const commit = skill(ramming.value, 'unit')
      trafficLimit = Math.min(trafficLimit, Math.max(0, away + 3 + commit * 14 + Math.max(0, distance - 12) * 0.8))
    } else if (p.aggression.value <= p.RAM_AGGRESSION && distance > 0.1 && duck?.mode !== 'give-way' && toward) {
      const tagging = this.match?.mode === 'tag' && this.match.it === this.vehicle
      const away = (targetVelocity.x * dx + targetVelocity.z * dz) / distance
      const allowed = tagging ? away + Math.max(TAP_SPEED, (distance - KEEP_GAP) * 0.8) : away + (distance - KEEP_GAP) * 0.8
      trafficLimit = tagging && distance < KEEP_GAP && this.touchingTagTarget(this.target)
        ? 0 : Math.min(trafficLimit, Math.max(0, allowed))
    }
    if (step) trafficLimit = Math.min(trafficLimit, step.limit)
    // Steer smoothly around solid tree trunks, boulders, and #710 Astra flora trunks while chasing or duckling-following (#762, #798).
    let trunkSwerved = false
    this.solidObs.count = 0
    if (!afloat && !this.backing) {
      const adx = aimX - here.x, adz = aimZ - here.z
      const aimDist = Math.sqrt(adx * adx + adz * adz)
      if (aimDist > 1.5) {
        const trunkReach = Math.max(7, Math.min(18, speed * 1.15 + 4.5))
        const checkLen = Math.min(trunkReach, Math.max(4.5, aimDist - 1.2))
        if (this.solidObs.collect(this.terrain, here.x, here.z, checkLen + 2.5, this.trunkMargin) > 0) {
          const ux = adx / aimDist, uz = adz / aimDist
          if (this.solidObs.arcHit(this.forward.x, this.forward.z, ux, uz, checkLen) < Infinity) {
            let chosenCx = ux, chosenCz = uz, chosenSwerve = 0, chosenStep = checkLen, foundClear = false
            let bestScore = -Infinity, bestCx = ux, bestCz = uz, bestSwerve = 0, bestHit = 0
            for (let si = 1; si < CHASE_SWERVES.length; si++) {
              const swerve = CHASE_SWERVES[si]
              const cs = CHASE_COS[si], sn = CHASE_SIN[si] * this.trunkSwerveSide
              const cx = ux * cs - uz * sn
              const cz = ux * sn + uz * cs
              const probeDist = checkLen < 10 ? checkLen : 10
              const probeX = here.x + cx * probeDist, probeZ = here.z + cz * probeDist
              if (!isSafeGround(this.terrain, probeX, probeZ)) continue
              if (this.navigator && !this.navigator.passable(probeX, probeZ, GROUND_PROFILE)) continue
              const hit = this.solidObs.arcHit(this.forward.x, this.forward.z, cx, cz, checkLen)
              if (hit === Infinity) {
                chosenCx = cx; chosenCz = cz; chosenSwerve = swerve
                chosenStep = Math.max(8, Math.min(aimDist, 16))
                foundClear = true
                break
              }
              if (hit >= 3.5) {
                const score = hit - (swerve < 0 ? -swerve : swerve) * 2.5 + (swerve * this.trunkSwerveSide >= 0 ? 0.5 : 0)
                if (score > bestScore) {
                  bestScore = score; bestCx = cx; bestCz = cz; bestSwerve = swerve; bestHit = hit
                }
              }
            }
            if (!foundClear && bestScore > -Infinity) {
              chosenCx = bestCx; chosenCz = bestCz; chosenSwerve = bestSwerve
              chosenStep = Math.max(6, Math.min(bestHit, 12))
              foundClear = true
            }
            if (foundClear) {
              if (chosenSwerve * this.trunkSwerveSide < 0) this.trunkSwerveSide = -this.trunkSwerveSide
              aimX = here.x + chosenCx * chosenStep
              aimZ = here.z + chosenCz * chosenStep
              trunkSwerved = true
              trafficLimit = Math.min(trafficLimit, 8.5)
            }
          }
        }
      }
    }
    // Native wildlife personal-space avoidance (#795): steer smoothly wide around wildlife starting
    // ~14 to 16 m away, decelerate cleanly before ~7 to 8 m, yield without triggering stuck-rescue,
    // and gently back off if ever spawned or pushed inside an animal's protected bubble.
    const wildlifeReach = Math.max(15, Math.min(28, speed * 1.5 + 11))
    this.wildlifeObs.collect(here.x, here.y, here.z, wildlifeReach + 12, this.wildlifePad, this.terrain.wrapSize)
    const wildlifeGuard = this.wildlifeObs.evaluateGuard(this.forward.x, this.forward.z, velocity.x, velocity.z, this.wildlifeBrake)
    let wildlifeSwerved = false
    let wildlifeYieldOnly = false
    if (this.wildlifeObs.count > 0) {
      trafficLimit = Math.min(trafficLimit, wildlifeGuard.speedLimit)
      if (!this.backing && !wildlifeGuard.intruding) {
        const wdx = aimX - here.x, wdz = aimZ - here.z
        const wDist = Math.sqrt(wdx * wdx + wdz * wdz)
        if (wDist > 0.5) {
          const ux = wdx / wDist, uz = wdz / wDist
          const checkLen = Math.min(wildlifeReach, Math.max(14, wDist))
          const aimInsideBubble = wDist <= wildlifeReach && this.wildlifeObs.pointInsideProtected(wdx, wdz, 1.0)
          const wantWide = distance > WILDLIFE_PASS_RING + 2
          const tightBlocked = this.wildlifeObs.arcHit(this.forward.x, this.forward.z, ux, uz, checkLen, false) < Infinity
          const wideBlocked = wantWide && this.wildlifeObs.arcHit(this.forward.x, this.forward.z, ux, uz, checkLen, true) < Infinity
          if (aimInsideBubble && wildlifeGuard.nearestMargin < 3.5) {
            // The player or target itself sits right beside wildlife: hold calmly outside the bubble.
            wildlifeYieldOnly = true
            trafficLimit = 0
          } else if (tightBlocked || wideBlocked || aimInsideBubble) {
            let foundClear = false
            let tightIdx = -1, tightCx = 0, tightCz = 0
            for (let wi = 1; wi < WILDLIFE_SWERVES.length; wi++) {
              const swerve = WILDLIFE_SWERVES[wi]
              const cs = WILDLIFE_SWERVE_COS[wi], sn = WILDLIFE_SWERVE_SIN[wi] * this.wildlifeSwerveSide
              const cx = ux * cs - uz * sn
              const cz = ux * sn + uz * cs
              const probeDist = Math.min(12, checkLen)
              const px = here.x + cx * probeDist, pz = here.z + cz * probeDist
              if (!afloat && !isSafeGround(this.terrain, px, pz)) continue
              if (!afloat && this.navigator && !this.navigator.passable(px, pz, GROUND_PROFILE)) continue
              if (this.solidObs.count > 0 && this.solidObs.arcHit(this.forward.x, this.forward.z, cx, cz, Math.min(12, checkLen)) < Infinity) continue
              if (this.wildlifeObs.arcHit(this.forward.x, this.forward.z, cx, cz, checkLen, false) < Infinity) continue
              if (wantWide && Math.abs(swerve) <= 1.05 && this.wildlifeObs.arcHit(this.forward.x, this.forward.z, cx, cz, checkLen, true) < Infinity) {
                if (tightIdx < 0) { tightIdx = wi; tightCx = cx; tightCz = cz }
                continue
              }
              if (wantWide && Math.abs(swerve) > 1.05 && tightIdx >= 0) break
              if (swerve < 0) this.wildlifeSwerveSide = -this.wildlifeSwerveSide
              const stepDist = Math.max(11, Math.min(wDist, 18))
              aimX = here.x + cx * stepDist
              aimZ = here.z + cz * stepDist
              wildlifeSwerved = true
              trafficLimit = Math.min(trafficLimit, 8.5, wildlifeGuard.speedLimit)
              foundClear = true
              break
            }
            if (!foundClear && tightIdx >= 0 && (tightBlocked || aimInsideBubble)) {
              if (WILDLIFE_SWERVES[tightIdx] < 0) this.wildlifeSwerveSide = -this.wildlifeSwerveSide
              const stepDist = Math.max(11, Math.min(wDist, 18))
              aimX = here.x + tightCx * stepDist
              aimZ = here.z + tightCz * stepDist
              wildlifeSwerved = true
              trafficLimit = Math.min(trafficLimit, 8.5, wildlifeGuard.speedLimit)
              foundClear = true
            }
            if (!foundClear && (tightBlocked || aimInsideBubble) && wildlifeGuard.near) {
              wildlifeYieldOnly = true
              trafficLimit = 0
            }
          }
        }
      }
    }
    this.aimScratch.x = aimX - here.x; this.aimScratch.z = aimZ - here.z
    const error = steeringError(this.forward, this.aimScratch)
    // VhiclBot.cs:35-55 and VehicleBot.js:79-91: wrap yaw, divide by 20 degrees,
    // 2 degree dead zone, full steering within 15 metres, 0.6 clamp farther away.
    // Predict heading slightly ahead at speed using yaw rate so steer slew + input smoothing lag
    // cannot sustain a high-speed S-slalom limit cycle when chasing a moving target.
    const yawLead = !this.reversing && speed > 8 ? this.vehicle.state.angvel().y * Math.min(0.22, (speed - 8) * 0.025) : 0
    const rotation = (error + yawLead) * (180 / (20 * Math.PI))
    if (p.canDrive.value && p.topThrottle.value > 0 && p.aggression.value > 0) {
      this.strategyTime += dt
      this.flippedTime = this.up.y < 0.2 && !this.vehicle.zorbed ? this.flippedTime + dt : 0
      if (this.strategyTime >= p.strategyInterval.value) {
        // VhiclBot.cs:63-74 switches to reverse when movement is below one metre.
        const mdx = this.lastPosition.x - here.x, mdy = this.lastPosition.y - here.y, mdz = this.lastPosition.z - here.z
        const stuckDist = p.stuckDistance.value
        const wasReversing = this.reversing
        this.reversing = mdx * mdx + mdy * mdy + mdz * mdz < stuckDist * stuckDist
        if (this.reversing && !wasReversing) this.reverseBrake = p.reverseBrakeTime.value
        this.immobileTime = this.reversing ? this.immobileTime + this.strategyTime : 0
        this.strategyTime = 0; this.lastPosition.copy(here)
      }
      // A duckling facing its target backs away rather than turning in front of it: when the
      // target reverses towards it (swinging aside on full lock to the open side), and when it
      // has ended up closer than the gathering arc after a stop (straight back). Facing away,
      // it simply drives to its place.
      const facing = dx * this.forward.x + dz * this.forward.z > 0
      const backing = duck !== null && !afloat && facing && (duck.mode === 'give-way' || (duck.mode === 'gather' && distance < GATHER_RADIUS - 3))
      if (backing) { this.reversing = true; this.reverseBrake = 0 } else if (this.backing) this.reversing = false
      this.backing = backing
      if (afloat || trafficLimit < 1) {
        this.reversing = false
        if (!afloat) { this.immobileTime = 0; this.strategyTime = 0; this.lastPosition.copy(here) }
      }
      // Already parked inside the stopped target's gather ring: jostling against a neighbour
      // while backing to widen the arc is waiting, not being stuck.
      if (!afloat && duck?.mode === 'gather' && distance <= GATHER_RADIUS + 4) {
        this.immobileTime = 0
      }
      const gain = this.hunting ? Math.max(1, p.aggression.value) : p.aggression.value
      input.x = this.reversing ? clamp(-rotation) : Math.abs(rotation) < 0.1 ? 0 : clamp(rotation * gain, waypoint || trunkSwerved || wildlifeSwerved || distance < 15 ? 1 : 0.6)
      if (waypoint && !this.reversing && !trunkSwerved && !wildlifeSwerved) {
        // Four-wheel steering needs a gentle curvature command on narrow roads.
        // Full original pursuit lock makes the buggy circle an eight-metre waypoint.
        const adx = aimX - here.x, adz = aimZ - here.z
        const look = Math.max(8, Math.sqrt(adx * adx + adz * adz))
        input.x = Math.abs(error) > Math.PI * 0.5 ? Math.sign(error) * 0.6 : clamp(6 * Math.sin(error) / look, 0.6)
      }
      input.y = (this.hunting ? 1 : Math.min(1, p.aggression.value)) * p.topThrottle.value * (this.reversing ? -1 : 1)
      // Keep enough throttle to turn, but shed speed before a tight corner.
      if (!this.reversing && Math.abs(error) > 0.6 && speed > p.cornerSpeed.value) {
        input.y *= 0.25; input.brakes = speed > p.cornerSpeed.value * 1.5
      }
      if (waypoint && !this.reversing) {
        const roadLimit = Math.max(p.roadCornerSpeed.value, p.roadSpeed.value * (1 - Math.min(1, Math.abs(error))))
        if (speed > roadLimit) {
          input.y = Math.min(input.y, 0.15); input.brakes ||= speed > roadLimit * 1.2
        }
      }
      if (trafficLimit < Infinity && !this.reversing && speed > trafficLimit) {
        input.y = 0; input.brakes ||= speed > trafficLimit + 0.5
      }
      // Told to wait: hold still on the brakes rather than creep forward and brake by turns.
      if (trafficLimit < 0.3 && !this.reversing) { input.y = 0; input.brakes = true }
      if (duck?.flourish && !this.reversing && !afloat && !wildlifeGuard.near) this.flourish(duck.flourish, duck.flourishTime, input, here, distance)
      // Stop spinning wheels before asking the drivetrain to reverse.
      if (this.reverseBrake > 0) { input.brakes = true; this.reverseBrake = Math.max(0, this.reverseBrake - dt) }
      if (this.backing) {
        // Reversing on full lock swings the tail toward the side the wheel is turned: the
        // driver's right for +1. Steer toward the side the place to go lies on.
        const giveWay = duck!.mode === 'give-way', rx = -this.forward.z, rz = this.forward.x
        input.brakes = false; input.y = -p.topThrottle.value * (giveWay ? 1 : 0.5)
        input.x = giveWay ? ((duck!.x - here.x) * rx + (duck!.z - here.z) * rz >= 0 ? 1 : -1) : 0
        // Never back into a native animal behind us (#795).
        if (wildlifeGuard.near && (-this.forward.x * wildlifeGuard.awayX - this.forward.z * wildlifeGuard.awayZ) < -0.15) {
          input.y = 0; input.brakes = true
        }
      } else if (!afloat && trafficLimit >= 1) {
        // If a chasing bot ever noses right up against a solid trunk, back and swing cleanly off it.
        if (this.trunkBackTime <= 0 && !this.reversing && speed < 2.2 && this.solidObs.count > 0) {
          const blocked = this.solidObs.nearestAhead(this.forward.x, this.forward.z, 3.6)
          if (blocked) {
            this.trunkBackTime = 0.85
            // Reversing with +1 lock swings the tail right and the nose left (away from a right-side trunk).
            this.trunkBackSteer = blocked.side >= 0 ? 1 : -1
          }
        }
        if (this.trunkBackTime > 0) {
          this.trunkBackTime = Math.max(0, this.trunkBackTime - dt)
          input.brakes = false
          input.y = -p.topThrottle.value * 0.7
          input.x = this.trunkBackSteer
        }
      } else {
        this.trunkBackTime = 0
      }
      // Final personal-space override (#795): gently back out if spawned/pushed inside a bubble,
      // or hold brakes cleanly when yielding so we never crowd wildlife or trigger stuck-rescue.
      if (wildlifeGuard.intruding) {
        this.immobileTime = 0; this.strategyTime = 0; this.lastPosition.copy(here)
        this.trunkBackTime = 0
        const awayDot = this.forward.x * wildlifeGuard.awayX + this.forward.z * wildlifeGuard.awayZ
        const closing = -(velocity.x * wildlifeGuard.awayX + velocity.z * wildlifeGuard.awayZ)
        if (closing > 0.25) {
          input.y = 0; input.brakes = true; input.x = 0
        } else if (awayDot < 0.15) {
          const backX = here.x - this.forward.x * 4.5, backZ = here.z - this.forward.z * 4.5
          if (afloat || isSafeGround(this.terrain, backX, backZ)) {
            input.brakes = false
            input.y = -p.topThrottle.value * 0.45
            const rx = -this.forward.z, rz = this.forward.x
            const side = rx * wildlifeGuard.awayX + rz * wildlifeGuard.awayZ
            input.x = side >= 0 ? 0.6 : -0.6
          } else {
            input.y = 0; input.brakes = true
          }
        } else {
          input.brakes = false
          input.y = p.topThrottle.value * 0.45
          this.aimScratch.x = wildlifeGuard.awayX; this.aimScratch.z = wildlifeGuard.awayZ
          const escErr = steeringError(this.forward, this.aimScratch)
          input.x = clamp(escErr * 1.4, 0.8)
        }
      } else if (wildlifeGuard.yielding || wildlifeYieldOnly) {
        this.immobileTime = 0; this.strategyTime = 0; this.lastPosition.copy(here)
        this.reversing = false; this.trunkBackTime = 0
        input.y = 0; input.brakes = true
      }
      // Multi-point braking-corridor probe: brake firmly before rolling into water, cliffs or edges (#798).
      if (!afloat) {
        this.applyLiquidGuard(input, here, waypoint !== null, !waypoint)
      }
      // Whatever the pursuit asked for, the wheel gets there at the rate hands can move it:
      // quick when crawling, slower at speed. The original snapped lock to lock every step.
      const rate = (speed < 20 ? 3.6 - speed * 0.09 : 1.8) * dt
      const wantSteer = Number.isFinite(input.x) ? input.x : 0
      if (!Number.isFinite(this.steer)) this.steer = 0
      this.steer += Math.max(-rate, Math.min(rate, wantSteer - this.steer)); input.x = this.steer
      if (this.lost(here, groundY) || (!this.holdRecovery && (this.liquidTime >= p.recoveryTime.value || this.immobileTime >= p.recoveryTime.value || this.flippedTime >= p.recoveryTime.value / 2))) this.rescue()
    } else {
      // VehicleBot.js:118-120 disables driving. Pausing must not trigger a rescue.
      input.brakes = true; this.strategyTime = this.immobileTime = this.liquidTime = this.flippedTime = 0; this.lastPosition.copy(here)
    }
    // VehicleBot.js:124-126 fires once per second if terrain does not block the target
    // and no native wildlife sits near the beam or target (#795).
    // Gear consumes input.fire; this controller never spawns projectiles itself.
    if (p.canFire.value && this.fireTime >= p.fireInterval.value) {
      const delta = this.rayDelta.set(dx, there.y - here.y, dz), lengthSq = delta.lengthSq()
      if (lengthSq > 1e-4) {
        const length = Math.sqrt(lengthSq)
        delta.multiplyScalar(1 / length)
        if (wildlifeClearanceRay(here.x, here.y, here.z, delta.x, delta.y, delta.z, length, undefined, this.terrain.wrapSize)) {
          this.losRay.origin = here; this.losRay.dir = delta
          const hit = this.game.world.castRay(this.losRay, length, true, undefined, groups(GROUP_PROJECTILE, GROUP_TERRAIN))
          if (!hit) { input.fire = true; this.fireTime = 0 }
        }
      }
    }
  }
}
