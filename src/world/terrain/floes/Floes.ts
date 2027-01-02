/**
 * Ice floes in the game (issue #1019): the bodies vehicles stand on, the load every vehicle puts
 * on them, and their drawing.
 *
 *  - Bodies. The floes nearest a vehicle this client simulates each have a kinematic body, the floe's
 *    outline as a solid (geometry.ts floeSolid) in the terrain's collision group with slab friction. Every
 *    vehicle's wheels and hull already collide with that group, so every vehicle drives on a floe
 *    with no code of its own. A kinematic body takes no impulse: the floe goes where its plan and
 *    its tilt say, and a vehicle on it rides, slides and falls off by ordinary contact. Every vehicle
 *    standing on one is told how the ice under it moves (`Vehicle.movingGround`), so its brakes hold it
 *    to the ice and not to the world. Nothing here writes a vehicle's pose but `carry`, after a gap.
 *  - Load. Each fixed step every vehicle is turned into points through its wheel contract
 *    (`Vehicle.getWaterWheels`): each wheel or track pod presses an equal share of the vehicle's
 *    weight where it stands. A vehicle that reports no wheels presses through the four corners of
 *    its hull; one that rides on air (`liquidAir`) presses from a little above. Never by kind name
 *    and never by a fixed wheel count.
 *  - Swell. Every floe also rocks a little by the room clock, loaded or not (tilt.ts floeRide). What
 *    is drawn, stood on and asked about is the ride; `state` holds the lean under load alone.
 *  - Clock. The drift and the swell follow the room's clock, which runs on while this game is paused,
 *    its tab is hidden or a frame is late, and leaps when a room is joined. Moving a body to match in
 *    one step would sweep the slab out from under whoever stands on it. So the floes keep a clock of
 *    their own that counts physics steps and leans gently toward the room's; and after a real gap a
 *    vehicle that was resting on a floe comes with it, to the same spot on the ice (`carry`, place.ts).
 *    A floe with a vehicle near it and nobody on it glides to its place instead, so it never lands on
 *    a swimmer at speed; one with nobody near is simply put there.
 *  - Others. A slab may be tipped by somebody else while a player on it is away. What a paused game
 *    tells the room is its spot on the slab with no load on it, and each client lays that on the slab
 *    as it has it (`poseSince`). Whoever comes back takes the lean as the others have it, in the same
 *    step as the drift; a lean heard of later is closed on slowly, so it throws nobody (`follow`).
 *  - Drawing. Three discrete builds per outline (geometry.ts), instanced, chosen per floe by
 *    distance and the graphics level's two distances. Opaque, so the real water surface covers the
 *    low rim of a leaning floe by depth alone and the water's draw order is untouched.
 *
 *  - Moorings. A moored slab is a slab like any other that stays where it is. Its tongue takes its lie from
 *    the slab's (tilt.ts tongueRide) and hands its load to it, so the two are one floe to whoever works them
 *    out: `leadOf` says which floe's six numbers count.
 *
 * Which client integrates a loaded floe, and how the others follow, is `FloeAuthority`
 * (the room's part is src/net). Offline, this client integrates them all.
 */
import * as THREE from 'three/webgpu'
import { surfaceIceSlabFriction } from '../../../../shared/params'
import { seaFloeMid, seaFloeNear, seaFloeSlick, seaFloeSlickAt, seaFloeSlickFrom, seaFloeSwell } from '../../../../shared/seaFloeParams'
import { wrapCoord } from '../../../../shared/wrap'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../../core/physics'
import type { Vehicle } from '../../../vehicles/Vehicle'
import { curveFactor, overHorizon, overHorizonFrom } from '../../curve'
import { CAP_RADII, FLOE_LODS, floeBuilds, floeSolid, type FloeMeshData } from './geometry'
import { floeMaterial } from './material'
import { fromIce, iceMotion, newIceFrame, toIce, type IceFrame, type IcePlace, type IcePose, type IceSeat, type IceSeen, type Quat, type Vec3 } from './place'
import { MAX_FLOES, emptyFloePlan, floePoseAt, floeSwellAt, type FloeMooring, type FloePlan, type FloePose } from './plan'
import { FLOE_SHAPES } from './shape'
import { bendTongue } from './tongue'
import { ICE_EDGE_FAR, type LampIce } from '../lampIce'
import { seaLeadSlabs } from '../seaIce'
import { SLABS, clearSlab, setSlab } from '../sunkIce'
import {
  FLOE_RIM, FLOE_STATE, addFloeLoad, clearFloeLoad, floeAtRest, floeLoadMass, floeMiddleY, floeRide, floeRotation, levelFloe, floeSprings, floeTopAt, insideFloe, newFloeLoad, overFloe, passToSlab, stepFloe, tongueRide,
  type FloeLoad, type FloeSprings, type FloeTuning,
} from './tilt'

/** Floes with a body at once. A body is only needed where a vehicle this client simulates can touch it. */
export const FLOE_BODIES = 12
/** A floe gets a body when a simulated vehicle is within this of its rim, metres, and keeps it a little further. */
const BODY_NEAR = 70, BODY_KEEP = 110
// At the end of the 1.5 m bend, both slopes drifting this far in
// opposite directions changes the height by about 1.5 mm.
const BEND_SLOPE_EPS = 0.0005
/** A contact this near a floe's top, metres, is on the floe. */
const ON_TOP = 1.2
/** A wheel's bottom or a hull's underside within this of the top is standing on it, metres. */
const CONTACT_REACH = 0.4
/** A cushion presses from its skirt height; a downwash from further, fading with height. */
const CUSHION_REACH = 1.6, DOWNWASH_REACH = 6

/** A room clock this far from the floes' own, seconds, is a gap (a pause, a room joined); less is leaned into. */
const CLOCK_GAP = 0.5
/** The share of the difference between the two clocks taken up each step. */
const CLOCK_LEAN = 0.1
/** The hardest a floe is pushed while it glides after a gap, m/s². */
const GLIDE_ACCEL = 0.3
/** The fastest a slab with a body is brought to the lean its simulator has, at its highest and beyond its own motion, m/s, and how hard that starts and stops, m/s²: a lift, not a kick. */
const CATCH_UP = 3, CATCH_ACCEL = 5
/** A vehicle parked at the rim of a leaning slab may be this far past it, metres, on the same slab laid flat. */
const RIM_SLACK = 1
/** Numbers kept per floe for a glide: x, z, heading and the swell's two slopes still to go, when it began and how long it takes. */
const GLIDE = 7
/** Past this many metres the ice under a slab's waterline is less than a pixel tall on a phone. */
const SUNK_RANGE = 160

/** One vehicle as the floes see it. `simulated`: this client runs its physics (the player's own, a hosted bot). */
export interface FloeRider { vehicle: Vehicle; simulated: boolean }

/** Who integrates a floe. Offline or with no room support every floe is `mine`. */
export interface FloeAuthority {
  /** May this client integrate floe `i` this step? False: another client does, and `follow` supplies its state. */
  mine(i: number): boolean
  /** Move floe `i`'s six numbers (at `state[at]`) toward where its simulator has it, or, `outright`, all the way. */
  follow?(i: number, state: Float64Array, at: number, outright?: boolean): boolean
  /**
   * Floe `i` was integrated here this step. `own`: a vehicle this client simulates stands on it.
   * `rest`: it has just come level and still (said once). `others`: how many vehicles other clients simulate press on it.
   */
  stepped?(i: number, own: boolean, rest: boolean, state: Float64Array, at: number, others?: number): void
  /**
   * One step at room time `t` of floe `i`'s six numbers as player `who`'s own screen had them, from how they were
   * there a step before (`outright`: not known). `theirs`: they sent the records. `none`: as they are here.
   */
  followedBy?(i: number, who: number, t: number, state: Float64Array, at: number, outright: boolean): 'theirs' | 'followed' | 'none'
}
const ALL_MINE: FloeAuthority = { mine: () => true }

export interface FloeHooks {
  /** The current plan (rebuilt by the owner on a new world, sea level or setting). */
  plan(): FloePlan
  /** The tilt tuning as it stands (read when the plan or a setting changes). */
  tuning(): FloeTuning
  /** A number that changes whenever `plan()` or `tuning()` would give something new. */
  revision(): number
  /** Room clock, seconds. */
  roomTime(): number
  /** Every vehicle in the world: the player's, other players', bots. */
  riders(): Iterable<FloeRider>
  /** A vehicle was brought along with its slab over a gap, this far: its camera goes too. */
  carried?(vehicle: Vehicle, dx: number, dz: number): void
  /** The camera, for levels of detail. */
  view(out: THREE.Vector3): THREE.Vector3
  /** May the slabs be drawn yet? Asked once a frame, with the plan up to date. Not while their shader waits for a cover. */
  drawable?(): boolean
}

/** What the minimap reads (Terrain.seaFloes): pooled arrays, stable order, no allocation on read. */
export interface FloeView {
  /** Changes when the set of floes does. */
  revision: number
  count: number
  x: Float32Array
  z: Float32Array
  radius: Float32Array
  heading: Float32Array
  shape: Uint8Array
  /** What holds each (plan.ts HELD). */
  held: Uint8Array
}

/** `frame`: how the body moves in the step it was last sent on, in full precision. */
interface Slot {
  body: RAPIER.RigidBody
  colliders: RAPIER.Collider[]
  floe: number
  frame: IceFrame
  tongue?: { top: Float32Array; topIndices: Uint32Array; ramp: number; slab: number }
}

/** Shortest wrapped offset on a tile of side `size`. */
const wrapDelta = (d: number, size: number): number => wrapCoord(d, size)

const _pose: FloePose = { x: 0, z: 0, yaw: 0 }, _was: FloePose = { x: 0, z: 0, yaw: 0 }
const _swell = { x: 0, z: 0 }, _swellWas = { x: 0, z: 0 }
const _q = { x: 0, y: 0, z: 0, w: 1 }
const _v = new THREE.Vector3(), _by = { x: 0, z: 0 }
const _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _quat = new THREE.Quaternion()
/** Where one vehicle presses, world x, y, z in a row (findFeet), and a load nobody reads. */
const _feet: number[] = [], _noLoad = newFloeLoad()
const _frame = newIceFrame()
/** Metres off the ice up to which another player's vehicle goes wholly with the slab, and over which it is let go: a jump is its own. */
const COMPANY_NEAR = 0.5, COMPANY_FADE = 1.5
const smooth = (u: number): number => { const v = Math.min(1, Math.max(0, u)); return v * v * (3 - 2 * v) }
/** Steps back from which another player's screen is followed when it has not been (asSeenBy): the longest a slab is behind after a blow. */
const SEEN_OVER = 40
const _qOwn = new THREE.Quaternion(), _qIce = new THREE.Quaternion()

/** Fraction of level slab traction at this lean in degrees, shared by tyres and hulls. */
export function floeHold(lean: number): number {
  const from = seaFloeSlickFrom.value, full = Math.max(from + 0.1, seaFloeSlickAt.value)
  const u = Math.min(1, Math.max(0, (lean - from) / (full - from))), ease = u * u * (3 - 2 * u)
  return 1 + (Math.min(1, Math.max(0.02, seaFloeSlick.value)) - 1) * ease
}

export class Floes {
  readonly meshes: THREE.InstancedMesh[] = []
  private readonly caps: FloeMeshData['ranges'][] = []
  private readonly widest = new Float32Array(FLOE_LODS * FLOE_SHAPES)
  /** The slabs a phone's water looks into this frame, nearest first, and how far off each rim is. */
  private readonly sunkSlab = new Int32Array(SLABS)
  private readonly sunkAway = new Float64Array(SLABS)
  /** Six numbers per floe (tilt.ts): heave, two slopes and their rates, under load alone. */
  state = new Float64Array(0)
  /** The same six with the swell added, worked out for a floe when it is asked about (rideAt). */
  private ride = new Float64Array(0)
  /** Two more of the same layout a ride can be made from: no lean at all, and the lean a step from now (frameAt). */
  private level = new Float64Array(0)
  private ahead = new Float64Array(0)
  /** The same layout once more: a lean another player's vehicle rides, as they saw it (seatOf) or as it is here (poseShown). */
  private asSeen = new Float64Array(0)
  /** Three numbers a floe: how fast its heave and slopes changed in the last step, whoever works it out. */
  private going = new Float64Array(0)
  /** The floes' own clock, seconds: the room time their bodies stand at. NaN before the first step. */
  private clock = Number.NaN
  /** The room's clock when the last step ran, and that step's length: what a frame between steps is drawn from. */
  private heard = 0
  private stride = 0
  /** The plan was made afresh since the last step: whatever slab a vehicle stood on is gone. */
  private replanned = false
  private glide = new Float64Array(0)
  /** How fast each followed floe is being brought to its simulator's lean, m/s (follow). */
  private closing = new Float64Array(0)
  authority: FloeAuthority = ALL_MINE
  private plan: FloePlan = emptyFloePlan()
  /** The mooring each tongue belongs to, by its place in the plan. */
  private tongues: (FloeMooring | undefined)[] = []
  private springs: FloeSprings = floeSprings(this.plan, { tipGiant: 0, tipSmall: 0, refMass: 1, period: 3, damping: 0.5, giantRadius: 1, gravity: 9.81 })
  private seen = Number.NaN
  private tuning: FloeTuning = { tipGiant: 0, tipSmall: 0, refMass: 1, period: 3, damping: 0.5, giantRadius: 1, gravity: 9.81 }
  private loads: FloeLoad[] = []
  /** Per floe: a vehicle this client simulates stands on it this step; and it was moving last step. */
  private own = new Uint8Array(0)
  /** How many vehicles that others simulate press on each, in the step under way. */
  private others = new Uint8Array(0)
  private moving = new Uint8Array(0)
  /** Vehicle and floe pairs in contact last step, so a landing is counted once. */
  private touching = new Set<number>()
  private touchingNow = new Set<number>()
  /** Where each vehicle this client simulates is this step, x and z in turn. */
  private readonly near: number[] = []
  /** The simulated vehicles standing on a floe as of the last step, and which: they are told how it moves. */
  private readonly standing: Vehicle[] = []
  private readonly standingOn: number[] = []
  private readonly slots: Slot[] = []
  private readonly viewData: FloeView = { revision: 0, count: 0, x: new Float32Array(MAX_FLOES), z: new Float32Array(MAX_FLOES), radius: new Float32Array(MAX_FLOES), heading: new Float32Array(MAX_FLOES), shape: new Uint8Array(MAX_FLOES), held: new Uint8Array(MAX_FLOES) }
  private material?: THREE.MeshStandardNodeMaterial

  /** `builds`: what `floeBuildSteps` gives, when it was made ahead of time. Without it the slabs are shaped for the first plan that has any (#1113). */
  constructor(private readonly scene: THREE.Object3D, private readonly hooks: FloeHooks, private readonly world: RAPIER.World | null, builds?: readonly FloeMeshData[]) {
    if (builds) this.shape(builds)
  }

  /** Make the slabs' meshes and their one shader, once. Most worlds never have a floe, and make neither. */
  private shape(ready?: readonly FloeMeshData[]): void {
    if (this.material) return
    const builds = ready ?? floeBuilds() // after the check: this is asked every frame
    this.material = floeMaterial()
    for (let lod = 0; lod < FLOE_LODS; lod++) for (let shape = 0; shape < FLOE_SHAPES; shape++) {
      const d = builds[lod * FLOE_SHAPES + shape]
      this.caps.push(d.ranges)
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.BufferAttribute(d.positions, 3))
      g.setAttribute('normal', new THREE.BufferAttribute(d.normals, 3))
      g.setAttribute('floeBand', new THREE.BufferAttribute(d.bands, 2))
      g.setIndex(new THREE.Uint16BufferAttribute(d.indices, 1))
      g.setDrawRange(0, d.ranges[0].count)
      const mesh = new THREE.InstancedMesh(g, this.material, MAX_FLOES)
      mesh.name = `ice-floes-lod${lod}-shape${shape}`
      mesh.count = 0
      mesh.frustumCulled = false
      mesh.receiveShadow = true
      mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
      this.meshes.push(mesh)
      this.scene.add(mesh)
    }
  }

  /** Floes currently holding a body, for tests and diagnostics. */
  get placed(): number { let n = 0; for (const s of this.slots) if (s.floe >= 0) n++; return n }
  get count(): number { return this.plan.count }
  currentPlan(): FloePlan { return this.plan }

  /** Adopt the hooks' plan when it has changed: state starts level, bodies are released. */
  private sync(): void {
    const rev = this.hooks.revision()
    if (rev === this.seen) return
    this.seen = rev
    const plan = this.hooks.plan()
    if (plan !== this.plan) this.replanned = true
    this.plan = plan
    this.tuning = this.hooks.tuning()
    this.springs = floeSprings(this.plan, this.tuning)
    this.state = new Float64Array(this.plan.count * FLOE_STATE)
    this.ride = new Float64Array(this.plan.count * FLOE_STATE)
    this.level = new Float64Array(this.plan.count * FLOE_STATE)
    this.ahead = new Float64Array(this.plan.count * FLOE_STATE)
    this.asSeen = new Float64Array(this.plan.count * FLOE_STATE)
    this.going = new Float64Array(this.plan.count * 3)
    this.glide = new Float64Array(this.plan.count * GLIDE)
    this.closing = new Float64Array(this.plan.count)
    this.loads = Array.from({ length: this.plan.count }, newFloeLoad)
    this.own = new Uint8Array(this.plan.count)
    this.others = new Uint8Array(this.plan.count)
    this.moving = new Uint8Array(this.plan.count)
    this.touching.clear()
    for (const s of this.slots) this.release(s)
    const v = this.viewData
    v.revision++
    v.count = this.plan.count
    for (let i = 0; i < v.count; i++) { v.radius[i] = this.plan.radius[i]; v.shape[i] = this.plan.shape[i]; v.held[i] = this.plan.held?.[i] ?? 0 }
    this.tongues = []
    for (const m of this.plan.moorings ?? []) this.tongues[m.tongue] = m
  }

  /** The floe whose lean floe `i` lies by: its own, or for a tongue its slab's. */
  private leadOf(i: number): number { return this.tongues[i]?.slab ?? i }

  /** The time the floes stand at: their own clock, or the room's before the first step. */
  private now(): number { return Number.isNaN(this.clock) ? this.hooks.roomTime() : this.clock }

  /** The share of floe `i`'s glide still to go at time `t`: 1 when it begins, 0 once it is in place. */
  private gliding(i: number, t: number): number {
    const g = i * GLIDE, took = this.glide[g + 6]
    if (!(took > 0)) return 0
    const u = Math.min(1, Math.max(0, (t - this.glide[g + 5]) / took))
    return 1 - u * u * (3 - 2 * u)
  }

  /** Where floe `i` is at time `t`: its place on the clock, plus what is left of a glide. */
  private poseAt(i: number, t: number, out: FloePose, glide = true): FloePose {
    floePoseAt(this.plan, i, t, out)
    const left = glide ? this.gliding(i, t) : 0, g = i * GLIDE
    if (left > 0) { out.x += this.glide[g] * left; out.z += this.glide[g + 1] * left; out.yaw += this.glide[g + 2] * left }
    return out
  }

  private swellAt(i: number, t: number, out: { x: number; z: number }, glide = true): { x: number; z: number } {
    floeSwellAt(this.plan, i, t, seaFloeSwell.value, out)
    const left = glide ? this.gliding(i, t) : 0, g = i * GLIDE
    if (left > 0) { out.x += this.glide[g + 3] * left; out.z += this.glide[g + 4] * left }
    return out
  }

  /** How floe `i` lies at time `t`, swell and all, under the lean it has or one given. */
  private rideAt(i: number, t: number, glide = true, lean = this.state): Float64Array {
    const tongue = this.tongues[i], on = this.leadOf(i)
    floeRide(lean, on, this.swellAt(on, t, _swell, glide), this.ride, this.springs)
    if (tongue) tongueRide(this.plan, this.ride, tongue)
    return this.ride
  }

  /**
   * The clock went from `from` to `to` without the steps between.
   *
   * A vehicle resting on a floe goes with it, in this one step: the same spot on the ice, the same
   * heading on it, the same speed over it. Nothing else may be moved here. It is not a rescue: a
   * vehicle in the water, on the shore or in the air is left alone, and if the slab it stood on is no
   * longer in the plan it stays where it is and physics takes over (AGENTS.md, "nothing but physics
   * moves a player for where they drove"; tests/vehicles2/no-reset.test.ts).
   */
  private carry(from: number, to: number): void {
    const plan = this.plan
    // Who rests where is read before anything moves.
    const along: { vehicle: Vehicle; floe: number; place: IcePlace }[] = []
    if (!this.replanned) for (const rider of this.hooks.riders()) {
      const floe = rider.simulated ? this.restingOn(rider.vehicle) : -1
      if (floe >= 0) along.push({ vehicle: rider.vehicle, floe, place: this.placeIn(floe, from, rider.vehicle.getState()) })
    }
    // Somebody else may have tipped a slab meanwhile: it lies as they have it, not as it did when we left.
    for (const a of along) { const on = this.leadOf(a.floe); if (!this.authority.mine(on)) this.authority.follow?.(on, this.state, on * FLOE_STATE, true) }
    for (let i = 0; i < plan.count; i++) {
      const g = i * GLIDE, slot = this.slotOf(i)
      if (!slot || along.some(a => this.leadOf(a.floe) === this.leadOf(i))) {
        this.glide.fill(0, g, g + GLIDE)
        if (slot) this.seat(slot, to)
        continue
      }
      this.poseAt(i, from, _was); this.swellAt(i, from, _swellWas)
      floePoseAt(plan, i, to, _pose); floeSwellAt(plan, i, to, seaFloeSwell.value, _swell)
      const x = _was.x - _pose.x, z = _was.z - _pose.z, yaw = _was.yaw - _pose.yaw, sx = _swellWas.x - _swell.x, sz = _swellWas.z - _swell.z
      // The farthest any part of the slab has to travel; an eased move of `far` metres in T seconds peaks at 6 far / T².
      const far = Math.hypot(x, z) + (Math.abs(yaw) + Math.hypot(sx, sz)) * plan.radius[i]
      this.glide[g] = x; this.glide[g + 1] = z; this.glide[g + 2] = yaw; this.glide[g + 3] = sx; this.glide[g + 4] = sz
      this.glide[g + 5] = to; this.glide[g + 6] = Math.sqrt(6 * far / GLIDE_ACCEL)
    }
    for (const a of along) {
      const at = a.vehicle.body.translation(), pose = fromIce(this.frameAt(a.floe, to), a.place)
      const dx = wrapDelta(pose.p[0] - at.x, plan.size), dz = wrapDelta(pose.p[2] - at.z, plan.size)
      a.vehicle.carryPose([at.x + dx, pose.p[1], at.z + dz], pose.q, pose.v, pose.w)
      this.hooks.carried?.(a.vehicle, dx, dz)
    }
  }

  /** The floe whose top this vehicle rests on as things stand, or -1: its middle over the slab, and a foot on the ice. */
  private restingOn(vehicle: Vehicle): number {
    const p = vehicle.body.translation(), t = this.now()
    if (!Number.isFinite(p.x + p.y + p.z)) return -1
    _feet.length = 0
    for (let i = 0; i < this.plan.count; i++) {
      if (!this.inReach(i, p.x, p.z)) continue
      this.poseAt(i, t, _pose)
      if (!overFloe(this.plan, i, _pose, p.x, p.z)) continue
      if (_feet.length === 0) this.findFeet(vehicle)
      const ride = this.rideAt(i, t)
      // The reach of plain contact for everyone: a craft on its cushion hangs its underside at the ice, one in flight does not.
      for (let f = 0; f < _feet.length; f += 3) if (addFloeLoad(_noLoad, this.plan, ride, i, _pose, _feet[f], _feet[f + 1], _feet[f + 2], 1, CONTACT_REACH)) return i
    }
    return -1
  }

  /**
   * Floe `i` at time `t`, and a step later. `bare`: by the clock and the swell alone, with no load on
   * it and no glide, the one way it lies that every client works out alike. The returned frame is reused.
   */
  private frameAt(i: number, t: number, bare = false, now = bare ? this.level : this.state): IceFrame {
    const k = this.leadOf(i) * FLOE_STATE
    for (let n = 0; n < 3; n++) { this.ahead[k + n] = now[k + n] + now[k + 3 + n] * _frame.h; this.ahead[k + 3 + n] = now[k + 3 + n] }
    this.poseOf(i, t, _frame.p, _frame.q, !bare, now)
    this.poseOf(i, t + _frame.h, _frame.pNext, _frame.qNext, !bare, this.ahead)
    return _frame
  }

  private placeIn(i: number, t: number, pose: { p: number[]; q: number[]; v: number[]; w: number[] }): IcePlace {
    return toIce(this.frameAt(i, t), this.plan.size, [this.plan.homeX[i], this.plan.homeZ[i]], pose as IcePose)
  }

  /** Where on a floe this vehicle rests, or null when it rests on none: a spot that outlasts a pause or a reload (place.ts). */
  placeOf(vehicle: Vehicle): IcePlace | null {
    this.sync()
    const i = this.restingOn(vehicle)
    return i < 0 ? null : this.placeIn(i, this.now(), vehicle.getState())
  }

  /**
   * Where a place on the ice is now, or null when its slab is not in this world's plan. `room`: as a
   * paused game tells it to the room (WireState.onIce): by the room's clock, since its own stands
   * still, and on the slab with no load on it, since somebody else may be tipping it by now.
   */
  poseOfPlace(place: IcePlace, room = false): IcePose | null {
    this.sync()
    const plan = this.plan
    for (let i = 0; i < plan.count; i++) {
      if (Math.abs(wrapDelta(plan.homeX[i] - place.home[0], plan.size)) > 0.5 || Math.abs(wrapDelta(plan.homeZ[i] - place.home[1], plan.size)) > 0.5) continue
      const pose = fromIce(this.frameAt(i, room ? this.hooks.roomTime() : this.now(), room), place)
      // On the world's own tile: a slab at the seam reaches past it.
      pose.p[0] = wrapDelta(pose.p[0], plan.size); pose.p[2] = wrapDelta(pose.p[2], plan.size)
      return pose
    }
    return null
  }

  /**
   * Another player's vehicle, parked on a slab by a paused game that gave this pose for it at room
   * time `t` (poseOfPlace, `room`): where that spot is now on the slab as it lies here, whoever is
   * tipping it. Null when no slab of this plan was there.
   */
  poseSince(p: Vec3, q: Quat, t: number): IcePose | null {
    this.sync()
    const plan = this.plan
    let on = -1, most = -RIM_SLACK
    for (let i = 0; i < plan.count; i++) {
      if (!this.inReach(i, p[0], p[2])) continue
      const inside = insideFloe(plan, i, this.poseAt(i, t, _pose, false), p[0], p[2])
      if (inside > most) { most = inside; on = i }
    }
    if (on < 0) return null
    const place = toIce(this.frameAt(on, t, true), plan.size, [plan.homeX[on], plan.homeZ[on]], { p, q, v: [0, 0, 0], w: [0, 0, 0] })
    place.v = [0, 0, 0]
    return fromIce(this.frameAt(on, this.now()), place)
  }

  /**
   * Where on the ice player `who`'s vehicle was in the pose they gave for room time `t`, `rest` high when it
   * stands: on the slab as their own screen had it then. They saw it late, unless they were working it
   * out, so neither how it lies here nor how it lay here will do. Null for one on no slab. `last`: their seat
   * before this one, to go on from.
   */
  seatOf(who: number, pose: IcePose, rest: number, t: number, last?: IceSeat | null): IceSeat | null {
    this.sync()
    const plan = this.plan, [x, y, z] = pose.p
    let floe = -1, inside = -RIM_SLACK
    for (let i = 0; i < plan.count; i++) {
      if (!this.inReach(i, x, z)) continue
      const d = insideFloe(plan, i, this.poseAt(i, t, _pose), x, z)
      if (d > inside) { inside = d; floe = i }
    }
    if (floe < 0) return null
    const seen = last?.floe === floe ? last.seen : { t: Number.NaN, how: 'none' as const, closing: 0, s: new Float64Array(FLOE_STATE), was: new Float64Array(FLOE_STATE) }
    const lean = this.asSeenBy(floe, who, t, seen)
    const off = y - floeTopAt(plan, this.rideAt(floe, t, true, lean), floe, this.poseAt(floe, t, _pose), x, z) - rest
    return { floe, off, inside, seen, place: toIce(this.frameAt(floe, t, false, lean), plan.size, [plan.homeX[floe], plan.homeZ[floe]], pose) }
  }

  /**
   * The lean floe `i` had on player `who`'s own screen at room time `t`: `seen` is taken on to then step for
   * step as their game went, from the same records and by the same rules as ours (`follow`). A slab that is
   * struck is a while behind there, and no fixed delay says by how much. While it catches up it moves at another
   * rate than the one it is told of; the rates given are how it moved, which is what their vehicle rode.
   */
  private asSeenBy(floe: number, who: number, t: number, seen: IceSeen) {
    const i = this.leadOf(floe), { s, was } = seen, dt = this.stride, out = this.asSeen, k = i * FLOE_STATE
    if (!(t > seen.t - dt && t < seen.t + SEEN_OVER * dt)) { seen.t = t - SEEN_OVER * dt; seen.how = 'none' }
    while (seen.t < t) {
      const had = seen.how !== 'none'
      was.set(s); seen.t += dt
      seen.how = this.authority.followedBy?.(i, who, seen.t, s, 0, !had) ?? 'none'
      seen.closing = seen.how === 'followed' && had ? this.caughtUp(i, s, 0, was[0], was[1], was[2], seen.closing, dt) : 0
      if (!had) was.set(s)
    }
    if (seen.how === 'none') return this.state
    const back = (seen.t - t) / dt
    for (let n = 0; n < FLOE_STATE; n++) out[k + n] = s[n] + (was[n] - s[n]) * back
    if (seen.how === 'followed') for (let n = 0; n < 3; n++) out[k + 3 + n] = (s[n] - was[n]) / dt
    return out
  }

  /**
   * Another player's vehicle as it is shown now: in its seat on the slab as it lies here now. We show others
   * a little late and the ice not, so on a tipping slab a vehicle shown at `pose`, where it was, would
   * sink into the ice or hang over it. `carried`: seconds since the last word of it, over which it goes
   * on across the ice as fast as it went. One in the air, or over the rim, is let go bit by bit; null
   * when it is quite off, or the slab is no longer there.
   */
  poseShown(seat: IceSeat, pose: IcePose, carried: number): IcePose | null {
    this.sync()
    const plan = this.plan, { floe, place } = seat
    if (plan.homeX[floe] !== place.home[0] || plan.homeZ[floe] !== place.home[1]) return null
    // As it lies, and as it moves: one that is followed goes at another rate than its simulator's while it catches up.
    const lean = this.asSeen, on = this.leadOf(floe), k = on * FLOE_STATE
    for (let n = 0; n < 3; n++) { lean[k + n] = this.state[k + n]; lean[k + 3 + n] = this.going[on * 3 + n] }
    const now = fromIce(this.frameAt(floe, this.now(), false, lean), { ...place, p: place.p.map((p, k) => p + place.v[k] * carried) as Vec3 })
    const inside = Math.min(seat.inside, insideFloe(plan, floe, this.poseAt(floe, this.now(), _pose), now.p[0], now.p[2]))
    const share = smooth((inside + RIM_SLACK) / (2 * RIM_SLACK)) * (1 - smooth((Math.abs(seat.off) - COMPANY_NEAR) / COMPANY_FADE))
    if (!(share > 0)) return null
    for (let k = 0; k < 3; k++) {
      now.p[k] = pose.p[k] + (k === 1 ? now.p[k] - pose.p[k] : wrapDelta(now.p[k] - pose.p[k], plan.size)) * share
      now.v[k] = pose.v[k] + (now.v[k] - pose.v[k]) * share
      now.w[k] = pose.w[k] + (now.w[k] - pose.w[k]) * share
    }
    now.q = _qOwn.fromArray(pose.q).slerp(_qIce.fromArray(now.q), share).toArray() as Quat
    return now
  }

  /**
   * Take floe `i` toward where its simulator has it. The two are a hair apart as a rule. After a
   * gap, a stall or a join they can be metres apart at the rim, and closing that in a few steps
   * would throw whoever stands there: where a vehicle of ours may be on it, whatever there is to make
   * up beyond the slab's own motion is made up at CATCH_UP, gently at both ends.
   */
  private follow(i: number, dt: number): void {
    const s = this.state, k = i * FLOE_STATE, heave = s[k], x = s[k + 1], z = s[k + 2]
    const told = this.authority.follow?.(i, s, k)
    this.closing[i] = told && this.slotOf(i) ? this.caughtUp(i, s, k, heave, x, z, this.closing[i], dt) : 0
    const g = i * 3
    this.going[g] = (s[k] - heave) / dt; this.going[g + 1] = (s[k + 1] - x) / dt; this.going[g + 2] = (s[k + 2] - z) / dt
  }

  /** Hold floe `i`'s step from `heave`, `x` and `z` to what `s` has from `k` on to that; `closing` is how fast it was catching up, m/s, and the answer how fast it is. */
  private caughtUp(i: number, s: Float64Array, k: number, heave: number, x: number, z: number, closing: number, dt: number): number {
    const dh = s[k] - heave - s[k + 3] * dt, dx = s[k + 1] - x - s[k + 4] * dt, dz = s[k + 2] - z - s[k + 5] * dt
    // The high rim rises by the slope and by the lift of the middle together (tilt.ts floeLift).
    const far = Math.abs(dh) + Math.hypot(dx, dz) * this.plan.radius[i] * (1 + FLOE_RIM)
    const most = Math.min(CATCH_UP, closing + CATCH_ACCEL * dt, Math.sqrt(2 * CATCH_ACCEL * far)) * dt
    if (far > most) {
      const back = 1 - most / far
      s[k] -= dh * back; s[k + 1] -= dx * back; s[k + 2] -= dz * back
    }
    return Math.min(far, most) / dt
  }

  /** The minimap's view: positions and headings as this client shows them now. The same object every call. */
  view(): FloeView {
    this.sync()
    const v = this.viewData, t = this.now()
    for (let i = 0; i < v.count; i++) {
      this.poseAt(i, t, _pose)
      v.x[i] = _pose.x; v.z[i] = _pose.z; v.heading[i] = _pose.yaw
    }
    return v
  }

  /**
   * Tell every vehicle standing on a floe how the ice under it moves in this step: as its body was sent,
   * whatever moved it (drift, swell, load, a glide, another player's lean caught up with), since that
   * is the motion its wheels meet.
   */
  private tellStanding(): void {
    for (let n = 0; n < this.standing.length; n++) {
      const slot = this.slotOf(this.standingOn[n]), vehicle = this.standing[n], ground = vehicle.movingGround
      if (!slot) continue
      iceMotion(slot.frame, this.plan.size, vehicle.body.worldCom(), ground.v, ground.w)
      ground.on = true
    }
  }

  private forgetStanding(): void {
    for (const vehicle of this.standing) vehicle.movingGround.on = false
    this.standing.length = this.standingOn.length = 0
  }

  /** One physics step: gather every vehicle's load, advance the floes, move the bodies. */
  fixedUpdate(dt: number): void {
    this.forgetStanding()
    this.sync()
    const plan = this.plan, n = plan.count
    const room = this.hooks.roomTime()
    let t = this.now()
    if (Math.abs(room - t) > CLOCK_GAP) { this.carry(t, room); t = room } else t += (room - t) * CLOCK_LEAN
    this.replanned = false
    this.clock = t + dt; this.heard = room; this.stride = dt
    if (n === 0) return
    for (let i = 0; i < n; i++) clearFloeLoad(this.loads[i])
    this.own.fill(0); this.others.fill(0)
    this.touchingNow.clear()
    this.near.length = 0
    let riderIndex = 0
    for (const rider of this.hooks.riders()) this.gather(rider.vehicle, rider.simulated, riderIndex++, t)
    const swap = this.touching; this.touching = this.touchingNow; this.touchingNow = swap
    for (const m of plan.moorings ?? []) passToSlab(m, this.loads[m.tongue], this.loads[m.slab])
    for (let i = 0; i < n; i++) {
      if (this.tongues[i]) continue
      const at = i * FLOE_STATE
      // Another client simulates it: show what it has, and integrate nothing here.
      if (!this.authority.mine(i)) { this.follow(i, dt); this.moving[i] = 1; continue }
      const loaded = this.loads[i].force > 0
      if (!loaded && floeAtRest(this.state, i)) {
        if (this.moving[i]) { this.moving[i] = 0; levelFloe(this.state, i); this.going.fill(0, i * 3, i * 3 + 3); this.authority.stepped?.(i, false, true, this.state, at) }
        continue
      }
      stepFloe(this.state, this.springs, i, dt, loaded ? this.loads[i] : null)
      for (let n = 0; n < 3; n++) this.going[i * 3 + n] = this.state[at + 3 + n]
      this.moving[i] = 1
      this.authority.stepped?.(i, this.own[i] === 1, false, this.state, at, this.others[i])
    }
    if (this.world) this.moveBodies(this.clock, dt)
    this.tellStanding()
  }

  /** Turn one vehicle into point loads on whichever floes it is over. */
  private gather(vehicle: Vehicle, simulated: boolean, riderIndex: number, t: number): void {
    const body = vehicle.body
    const p = body.translation()
    if (!Number.isFinite(p.x + p.y + p.z)) return
    if (simulated) this.near.push(p.x, p.z)
    const plan = this.plan, size = plan.size
    // Nothing far above or below the sea's surface can be standing on a floe.
    if (p.y > plan.sea + DOWNWASH_REACH + 6 || p.y < plan.sea - 6) return
    let air: ReturnType<Vehicle['liquidAir']> = null, counted = -1
    _feet.length = 0
    for (let i = 0; i < plan.count; i++) {
      if (!this.inReach(i, p.x, p.z)) continue
      this.poseAt(i, t, _pose)
      const ride = this.rideAt(i, t)
      // What it presses with: heavier leans a floe further, though not in proportion (tilt.ts floeLoadMass).
      const mass = floeLoadMass(vehicle.mass, this.tuning)
      if (!(mass > 0) || !Number.isFinite(mass)) return
      if (_feet.length === 0) air = this.findFeet(vehicle)
      const lin = body.linvel()
      const lead = this.leadOf(i), key = riderIndex * MAX_FLOES + lead
      const arriving = !this.touching.has(key) && air === null
      const reachUp = air === 'cushion' ? CUSHION_REACH : air === 'downwash' ? DOWNWASH_REACH : CONTACT_REACH
      const feet = _feet.length / 3, share = mass * this.gravity / feet, part = mass / feet
      let on = false, stands = false
      for (let f = 0; f < _feet.length; f += 3) {
        const x = _feet[f], y = _feet[f + 1], z = _feet[f + 2]
        // Where a tongue runs on under its slab's top, the slab carries.
        if (lead !== i && overFloe(plan, lead, this.poseAt(lead, t, _was), x, z)) continue
        // A downwash presses less the higher the craft hangs; a wheel, a cushion or a hull, its whole share.
        const fade = air === 'downwash' ? Math.max(0, 1 - Math.max(0, y - floeTopAt(plan, ride, i, _pose, x, z)) / DOWNWASH_REACH) : 1
        if (addFloeLoad(this.loads[i], plan, ride, i, _pose, x, y, z, share * fade, reachUp, arriving, part, -lin.y)) {
          on = true
          // A craft hanging on its downwash is in the air; one on its cushion or its gear is on the ice.
          if (air !== 'downwash' || y - floeTopAt(plan, ride, i, _pose, x, z) <= CONTACT_REACH) stands = true
        }
      }
      if (stands && simulated && this.standing[this.standing.length - 1] !== vehicle) { this.standing.push(vehicle); this.standingOn.push(i) }
      if (!on) continue
      this.touchingNow.add(key)
      if (simulated) this.own[lead] = 1
      else if (counted !== lead) { this.others[lead]++; counted = lead }
    }
  }

  /** Whether (x, z) can be over floe `i` anywhere on its wander, with room for a vehicle's length. */
  private inReach(i: number, x: number, z: number): boolean {
    const plan = this.plan, reach = plan.radius[i] + plan.amp[i] + 8
    const hx = wrapDelta(x - plan.homeX[i], plan.size), hz = wrapDelta(z - plan.homeZ[i], plan.size)
    return hx * hx + hz * hz <= reach * reach
  }

  /** Where a vehicle presses, into `_feet`: each wheel's lowest point, or the four corners of its hull's underside. Returns what holds it up if that is air. */
  private findFeet(vehicle: Vehicle): ReturnType<Vehicle['liquidAir']> {
    const p = vehicle.body.translation(), r = vehicle.body.rotation(), wheels = vehicle.getWaterWheels()
    const rest = wheels.length > 0 ? 0 : vehicle.restHeight(), half = wheels.length > 0 ? 0 : Math.max(0.8, vehicle.hullPlanRadius() * 0.6)
    _feet.length = 0
    for (let f = 0; f < (wheels.length || 4); f++) {
      if (wheels.length > 0) _v.set(wheels[f].x, wheels[f].y - wheels[f].radius, wheels[f].z)
      else _v.set(f & 1 ? half : -half, -rest, f & 2 ? half * 1.4 : -half * 1.4)
      _v.applyQuaternion(r as unknown as THREE.Quaternion)
      _feet.push(p.x + _v.x, p.y + _v.y, p.z + _v.z)
    }
    return wheels.length > 0 ? null : vehicle.liquidAir()
  }

  private get gravity(): number { const g = this.world ? -this.world.gravity.y : 9.81; return g > 0 && Number.isFinite(g) ? g : 9.81 }

  /** Give the nearest floes to each simulated vehicle a body, and move every body to its floe's next place. */
  private moveBodies(next: number, dt: number): void {
    const plan = this.plan, size = plan.size, world = this.world!
    // Release bodies whose floe no simulated vehicle is near any more; claim bodies for floes that one is.
    for (const s of this.slots) if (s.floe >= 0 && this.nearestRider(s.floe, next) > BODY_KEEP) this.release(s)
    for (let i = 0; i < plan.count; i++) {
      if (this.slotOf(i)) continue
      const near = this.nearestRider(i, next)
      if (near > BODY_NEAR) continue
      let slot = this.slots.find(s => s.floe < 0)
      if (!slot && this.slots.length < FLOE_BODIES) {
        slot = { body: world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased()), colliders: [], floe: -1, frame: newIceFrame() }
        this.slots.push(slot)
      }
      if (!slot) {
        // Every body is in use: the floe farthest from any vehicle gives its body up to a nearer one.
        // (The first browser run had a basin's first twelve floes hold every body, and a buggy set
        // on the thirteenth fell through it.)
        let far = near, loser: Slot | undefined
        for (const s of this.slots) { const d = this.nearestRider(s.floe, next); if (d > far) { far = d; loser = s } }
        if (!loser) continue
        this.release(loser)
        slot = loser
      }
      const solid = floeSolid(plan.shape[i], plan.radius[i])
      const slabs = solid.slab.flatMap(points => RAPIER.ColliderDesc.convexHull(points) ?? []), keel = RAPIER.ColliderDesc.convexHull(solid.keel)
      if (slabs.length < solid.slab.length || !keel) continue
      const ice = groups(GROUP_TERRAIN, GROUP_ALL)
      // The top's triangles act as one face: without the flag their seams stop whatever slides over them.
      const top = RAPIER.ColliderDesc.trimesh(solid.top, solid.topIndices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
      slot.colliders.push(
        world.createCollider(top.setCollisionGroups(ice).setFriction(surfaceIceSlabFriction.value).setRestitution(0), slot.body),
        ...slabs.map(slab => world.createCollider(slab.setCollisionGroups(ice).setFriction(surfaceIceSlabFriction.value).setRestitution(0), slot.body)),
        // The underside grips nothing, and takes the lesser friction of any pair: see floeSolid.
        world.createCollider(keel.setCollisionGroups(ice).setFriction(0).setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min).setRestitution(0), slot.body),
      )
      slot.floe = i
      if (this.tongues[i]) slot.tongue = { top: solid.top, topIndices: solid.topIndices, ramp: Infinity, slab: Infinity }
      // A new body starts where its floe is: no sweep from wherever the slot last was.
      this.seat(slot, next)
    }
    for (const s of this.slots) {
      if (s.floe < 0) continue
      const { p, q, pNext, qNext } = s.frame
      p.copy(pNext); q.copy(qNext); s.frame.h = dt
      this.poseOf(s.floe, next, pNext, qNext)
      // poseOf has just filled both rides, including the swell. The slab and
      // tongue turn about parallel axes, so only their slopes along the way matter.
      const m = this.tongues[s.floe]
      if (m && s.tongue) {
        const { top, topIndices } = s.tongue
        const t = m.tongue * FLOE_STATE, f = m.slab * FLOE_STATE
        const ramp = this.ride[t + 1] * m.x + this.ride[t + 2] * m.z
        const slab = this.ride[f + 1] * m.x + this.ride[f + 2] * m.z
        // Compare with the last shape installed, so slow changes accumulate.
        if (Math.abs(ramp - s.tongue.ramp) > BEND_SLOPE_EPS || Math.abs(slab - s.tongue.slab) > BEND_SLOPE_EPS) {
          bendTongue(top, ramp, slab)
          s.colliders[0].setShape(new RAPIER.TriMesh(top, topIndices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES))
          s.tongue.ramp = ramp
          s.tongue.slab = slab
        }
      }
      // The world wraps and a slab may lie across its edge: its body stands on the side its nearest vehicle is on.
      // One side is enough. The bots this client drives are kept on their player's side of the edge
      // (ProceduralTerrain.keepSeam), and other players' vehicles stand on their own game's slab.
      // That side changes only when the vehicle is itself moved a whole tile. The body then goes a whole tile too, set
      // down and not swept, in the same step: to whatever rests on it, nothing has moved.
      this.nearestRider(s.floe, next)
      pNext.x = _by.x + wrapDelta(pNext.x - _by.x, size)
      pNext.z = _by.z + wrapDelta(pNext.z - _by.z, size)
      const dx = size * Math.round((pNext.x - p.x) / size), dz = size * Math.round((pNext.z - p.z) / size)
      if (dx || dz) { p.x += dx; p.z += dz; s.body.setTranslation(p, false) }
      s.body.setNextKinematicTranslation(pNext)
      s.body.setNextKinematicRotation(qNext)
      // Apply the same tilt curve to the top and the body. The keel, the last of them, stays frictionless.
      const lean = Math.acos(Math.max(-1, 1 - 2 * (qNext.x * qNext.x + qNext.z * qNext.z))) * 180 / Math.PI
      const hold = floeHold(lean)
      // Skip small changes while tipping, but always return to full grip at Rapier's float precision.
      const friction = Math.fround(surfaceIceSlabFriction.value * hold)
      if (Math.abs(s.colliders[0].friction() - friction) > (hold === 1 ? 0 : 0.002)) for (let c = 0; c < s.colliders.length - 1; c++) s.colliders[c].setFriction(friction)
    }
  }

  /** Floe `i` at time `t`: the middle of its top, and its rotation. */
  private poseOf(i: number, t: number, at: { x: number; y: number; z: number }, q: { x: number; y: number; z: number; w: number }, glide = true, lean = this.state): void {
    this.poseAt(i, t, _pose, glide)
    at.x = _pose.x; at.z = _pose.z
    const ride = this.rideAt(i, t, glide, lean)
    at.y = floeMiddleY(this.plan, ride, i)
    floeRotation(ride, i, _pose.yaw, q)
  }

  /** Put a floe's body straight where the floe is at time `t`, with no sweep between. */
  private seat(slot: Slot, t: number): void {
    const { pNext, qNext } = slot.frame
    this.poseOf(slot.floe, t, pNext, qNext)
    slot.body.setTranslation(pNext, false)
    slot.body.setRotation(qNext, false)
  }

  private slotOf(i: number): Slot | undefined { for (const s of this.slots) if (s.floe === i) return s; return undefined }

  private release(s: Slot): void {
    if (this.world) for (const c of s.colliders) this.world.removeCollider(c, false)
    s.colliders.length = 0
    s.tongue = undefined
    s.floe = -1
    // Park the empty body far below, so a stale kinematic target can never sweep through play.
    s.body.setTranslation({ x: 0, y: -1e4, z: 0 }, false)
  }

  /** The floe over (x, z) as it lies now, its place left in `_pose`, or -1 where there is none. */
  private over(x: number, z: number): number {
    this.sync()
    const plan = this.plan, t = this.now()
    for (let i = 0; i < plan.count; i++) {
      const reach = plan.radius[i] + plan.amp[i]
      const hx = wrapDelta(x - plan.homeX[i], plan.size), hz = wrapDelta(z - plan.homeZ[i], plan.size)
      if (hx * hx + hz * hz > reach * reach) continue
      this.poseAt(i, t, _pose)
      if (overFloe(plan, i, _pose, x, z)) return i
    }
    return -1
  }

  /** The top of the floe over (x, z), metres, as it lies now, or -Infinity where there is none: a place to set a vehicle down. */
  topAt(x: number, z: number): number {
    const i = this.over(x, z)
    return i < 0 ? -Infinity : floeTopAt(this.plan, this.rideAt(i, this.now()), i, _pose, x, z)
  }

  private lampOn = -1
  private readonly lampPose: FloePose = { x: 0, z: 0, yaw: 0 }
  /** What `lampIce` gives back: the top of slab `lampOn`, carried on along its lean past the rim, and the metres to that rim. */
  private readonly lampFace: LampIce = {
    surfaceAt: (x, z) => floeTopAt(this.plan, this.ride, this.lampOn, this.lampPose, x, z),
    edgeAt: (x, z) => Math.min(ICE_EDGE_FAR, insideFloe(this.plan, this.lampOn, this.lampPose, x, z)),
  }
  /** The slab under a lamp at (x, y, z), or null: its light lies on that slab and ends at its rim (lampIce.ts, #1233). Good until the next call. */
  lampIce(x: number, y: number, z: number): LampIce | null {
    const i = this.lampOn = this.over(x, z)
    if (i < 0) return null
    Object.assign(this.lampPose, _pose)
    this.rideAt(i, this.now())
    return y > this.lampFace.surfaceAt(x, z) ? this.lampFace : null
  }

  /**
   * A start on the widest floe: its middle, facing the nearest part of its rim, so a player who
   * simply drives on tips it. `y` is the slab's top now; null with no floes. Asked for when the
   * vehicle is placed and not before, since a floe drifts.
   */
  arrival(): { x: number; y: number; z: number; heading: number } | null {
    this.sync()
    const plan = this.plan
    if (plan.count === 0) return null
    let i = 0
    for (let j = 1; j < plan.count; j++) if (plan.radius[j] > plan.radius[i]) i = j
    const t = this.now()
    this.poseAt(i, t, _pose)
    const { x, z } = _pose
    let least = Infinity, heading = 0
    for (let k = 0; k < 48; k++) {
      const a = k * Math.PI / 24, dx = -Math.sin(a), dz = -Math.cos(a) // the way a vehicle faces at heading `a`
      let d = 0
      while (d < least && overFloe(plan, i, _pose, x + dx * d, z + dz * d)) d += 0.25
      if (d < least) { least = d; heading = a }
    }
    return { x, y: floeTopAt(plan, this.rideAt(i, t), i, _pose, x, z), z, heading }
  }

  /**
   * True when (x, y, z) is on a floe's top: a wheel standing there is on ice, whatever the bed far
   * below it is made of (ProceduralTerrain.groundAt, which sets a tyre's grip, marks and sound).
   */
  under(x: number, y: number, z: number): boolean { return this.gripOn(x, y, z) > 0 }

  /**
   * Tyre grip at (x, y, z) as a share of the grip on a level slab: 0 when the point is not on a
   * floe's top, 1 on a level floe, falling to `sea.floes.slick` as the floe tips.
   */
  gripOn(x: number, y: number, z: number): number {
    const plan = this.plan
    if (plan.count === 0 || y < plan.sea - 12 || y > plan.sea + 24) return 0
    let t = Number.NaN
    for (let i = 0; i < plan.count; i++) {
      const reach = plan.radius[i] + plan.amp[i]
      const hx = wrapDelta(x - plan.homeX[i], plan.size), hz = wrapDelta(z - plan.homeZ[i], plan.size)
      if (hx * hx + hz * hz > reach * reach) continue
      if (t !== t) t = this.now()
      this.poseAt(i, t, _pose)
      if (!overFloe(plan, i, _pose, x, z)) continue
      const ride = this.rideAt(i, t)
      if (Math.abs(y - floeTopAt(plan, ride, i, _pose, x, z)) > ON_TOP) continue
      const k = i * FLOE_STATE
      const lean = Math.atan(Math.hypot(ride[k + 1], ride[k + 2])) * 180 / Math.PI
      return floeHold(lean)
    }
    return 0
  }

  /** Metres from floe `i`'s rim to the nearest vehicle this client simulates (Infinity with none), which `_by` then has the place of. */
  private nearestRider(i: number, t: number): number {
    const plan = this.plan, near = this.near
    this.poseAt(i, t, _pose)
    let best = Infinity
    for (let k = 0; k < near.length; k += 2) {
      const dx = wrapDelta(near[k] - _pose.x, plan.size), dz = wrapDelta(near[k + 1] - _pose.z, plan.size), d = dx * dx + dz * dz
      if (d < best) { best = d; _by.x = near[k]; _by.z = near[k + 1] }
    }
    return Math.sqrt(best) - plan.radius[i]
  }

  /** Metres over the ground from a place to the nearest slab's rim: Infinity with no slab. */
  awayFrom(eye: { readonly x: number; readonly z: number }): number {
    this.sync()
    const plan = this.plan, t = this.now()
    let least = Infinity
    for (let i = 0; i < plan.count; i++) {
      this.poseAt(i, t, _pose)
      least = Math.min(least, Math.hypot(wrapDelta(_pose.x - eye.x, plan.size), wrapDelta(_pose.z - eye.z, plan.size)) - plan.radius[i])
    }
    return least
  }

  /** Whether `update` would draw any slab for a camera at that place, in this plan's world: the horizon alone hides them, at
   * every graphics level. `lowest` is the lowestHeight of the world's ground. */
  drawnFrom(eye: { readonly x: number; readonly y: number; readonly z: number }, lowest: number): boolean {
    this.sync()
    const plan = this.plan, t = this.now()
    for (let i = 0; i < plan.count; i++) {
      this.poseAt(i, t, _pose)
      const x = eye.x + wrapDelta(_pose.x - eye.x, plan.size), z = eye.z + wrapDelta(_pose.z - eye.z, plan.size)
      if (!overHorizonFrom(eye, plan.size, lowest, x, z, plan.radius[i], floeMiddleY(plan, this.rideAt(i, t), i) + 2)) return true
    }
    return false
  }

  /** Draw: every floe, at the build its distance and the graphics level give it. */
  update(): void {
    this.sync()
    const plan = this.plan
    // Between two steps the drawing runs on from the last one, by a step at most: a paused game draws a still slab.
    const t = this.now() + (Number.isNaN(this.clock) ? 0 : Math.min(this.stride, Math.max(0, this.hooks.roomTime() - this.heard)) - this.stride)
    const cam = this.hooks.view(_v)
    const near = seaFloeNear.value, mid = Math.max(near, seaFloeMid.value)
    this.widest.fill(0)
    for (const mesh of this.meshes) mesh.count = 0
    const drawn = this.hooks.drawable?.() ?? true, count = drawn ? plan.count : 0
    if (count) this.shape()
    const sunk = seaLeadSlabs()
    let held = 0
    for (let i = 0; i < count; i++) {
      this.poseAt(i, t, _pose)
      const r = plan.radius[i]
      // The image of the tile nearest the camera.
      const x = cam.x + wrapDelta(_pose.x - cam.x, plan.size), z = cam.z + wrapDelta(_pose.z - cam.z, plan.size)
      const ride = this.rideAt(i, t)
      const y = floeMiddleY(plan, ride, i)
      if (overHorizon(x, z, r, y + 2)) continue
      const d = Math.hypot(x - cam.x, y - cam.y, z - cam.z) - r
      const lod = d < near ? 0 : d < mid ? 1 : 2
      const group = lod * FLOE_SHAPES + plan.shape[i], mesh = this.meshes[group]
      this.widest[group] = Math.max(this.widest[group], r)
      // The nearest few, nearest first, for the phone's water to see through to (sunkIce.ts).
      if (sunk) {
        let s = held
        for (; s > 0 && this.sunkAway[s - 1] > d; s--) if (s < SLABS) { this.sunkAway[s] = this.sunkAway[s - 1]; this.sunkSlab[s] = this.sunkSlab[s - 1] }
        if (s < SLABS) { this.sunkAway[s] = d; this.sunkSlab[s] = i; held = Math.min(SLABS, held + 1) }
      }
      floeRotation(ride, i, _pose.yaw, _q)
      _m.compose(_p.set(x, y, z), _quat.set(_q.x, _q.y, _q.z, _q.w), _s.set(r, 1, r))
      mesh.setMatrixAt(mesh.count++, _m)
    }
    if (sunk) for (let s = 0; s < SLABS; s++) {
      if (s >= held || this.sunkAway[s] > SUNK_RANGE) { clearSlab(sunk.data, sunk.base, s); continue }
      const i = this.sunkSlab[s], ride = this.rideAt(i, t), k = i * FLOE_STATE
      this.poseAt(i, t, _pose)
      setSlab(sunk.data, sunk.base, s, plan.shape[i], cam.x + wrapDelta(_pose.x - cam.x, plan.size), cam.z + wrapDelta(_pose.z - cam.z, plan.size),
        plan.radius[i], _pose.yaw, floeMiddleY(plan, ride, i) - plan.sea, ride[k + 1], ride[k + 2])
    }
    // The largest slab visible in a draw sets the spacing for all of it.
    // Sag scales with radius squared and inversely with the radius of the planet.
    const bend = Math.sqrt(770 * curveFactor())
    for (let i = 0; i < this.meshes.length; i++) {
      const mesh = this.meshes[i]
      mesh.visible = mesh.count > 0
      if (!mesh.visible) continue
      const ranges = this.caps[i], radius = this.widest[i] * bend
      let k = 0
      while (k+1 < ranges.length && radius > ranges[k].radius) k++
      mesh.geometry.setDrawRange(ranges[k].start, ranges[k].count)
      mesh.instanceMatrix.needsUpdate = true
    }
  }

  /** Every build, so each pipeline is compiled under the loading cover and none in view. Asked on a world that can have floes. */
  precompileMeshes(): Iterable<THREE.Mesh> { this.shape(); return this.meshes }

  dispose(): void {
    this.forgetStanding()
    const sunk = seaLeadSlabs()
    if (sunk) for (let s = 0; s < SLABS; s++) clearSlab(sunk.data, sunk.base, s)
    for (const s of this.slots) { this.release(s); this.world?.removeRigidBody(s.body) }
    this.slots.length = 0
    for (const mesh of this.meshes) { this.scene.remove(mesh); mesh.geometry.dispose(); mesh.dispose() }
    this.meshes.length = 0
    this.material?.dispose()
  }
}
