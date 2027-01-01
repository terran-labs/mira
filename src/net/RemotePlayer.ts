/**
 * One remote vehicle (a player, or a bot the host simulates): the vehicle, its snapshot
 * buffer, and the proxy rule from VehicleNet.js. Near the local player the vehicle stays a
 * dynamic body, nudged toward the snapshot pose and given the snapshot's velocities, so
 * collisions with us are real physics. Farther away it is kinematic and placed exactly.
 */
import { nearestImage } from '../../shared/wrap'
import * as THREE from 'three/webgpu'
import { isBotId, type PlayerInfo, type WireState } from '../../shared/protocol'
import { RAPIER } from '../core/physics'
import type { Vehicle, VehicleObjectEvents } from '../vehicles/Vehicle'
import type { IcePose, IceSeat } from '../world/terrain/floes/place'
import { emptySample, type Sample, SnapshotBuffer } from './SnapshotBuffer'

/** Bounds on the learned ride height, metres; see RemotePlayer.clearance. */
const MIN_CLEARANCE = 0.1
const MAX_CLEARANCE = 1.5
const HAS_PERF = typeof performance !== 'undefined'

/** A dynamic proxy farther than this from its target is snapped, not blended. */
const SNAP_DISTANCE = 15
const SNAP_DISTANCE_SQ = SNAP_DISTANCE * SNAP_DISTANCE
const scratchPos = { x: 0, y: 0, z: 0 }
const scratchRot = { x: 0, y: 0, z: 0, w: 1 }
const scratchVec = { x: 0, y: 0, z: 0 }

export class RemotePlayer {
  readonly buffer = new SnapshotBuffer(32)
  readonly sample: Sample = emptySample()
  physical = true
  responding = true
  paused = false
  /** Currently in contact with the local vehicle. */
  touching = false
  lastRamSent = -Infinity
  /** Game time the local vehicle last touched this one, for relayed shoves (shove.ts). */
  lastContactAt = -Infinity
  delay = 0.1
  /**
   * Side of the wrapping world in metres, 0 when it does not wrap. On a wrapping world a
   * position is one of many images a whole tile apart, and three rules keep a remote vehicle
   * whole across the seam:
   *  1. Its snapshots are stored as one continuous track: each new state is taken at the image
   *     nearest the one before, so interpolation and extrapolation never blend across a tile.
   *     A sender's own whole-tile shift arrives as a jump of exactly one tile and vanishes here.
   *  2. It is placed at the image nearest the local player.
   *  3. When that image changes (we or they crossed the seam), the body is moved by the whole
   *     tile at once, not blended or snapped: its motion relative to us is unbroken.
   */
  wrapSize = 0
  /**
   * Ground height at a world position, when the client has a terrain. A remote vehicle is
   * placed where its snapshots say, and between or beyond snapshots that can be inside a
   * hill: the straight line between two states cuts through a crest the real vehicle drove
   * over, and carrying on along the last velocity runs into a rising slope. At speed that
   * was metres deep. So the placed height is never below the ground plus `clearance`.
   */
  groundAt: ((x: number, z: number, y?: number) => number) | null = null
  /**
   * Where the ice has a vehicle that parked on a floating slab, in the pose it gave at room time `t`
   * (#1019, WireState.onIce, Terrain.iceSince), or null when that slab is not in this world. A paused
   * player speaks once a second and the slab under them drifts, and tips under others, every step.
   */
  iceSince: ((p: [number, number, number], q: [number, number, number, number], t: number) => { p: [number, number, number]; q: [number, number, number, number] } | null) | null = null
  /**
   * The seat on a floating slab of a vehicle in the pose it had at room time `t`, given how high it stands, and
   * where that seat is as the slab lies now (Terrain.iceSeat, iceShown): we show others late, and the ice not.
   */
  iceSeat: ((id: number, pose: IcePose, rest: number, t: number, last: IceSeat | null) => IceSeat | null) | null = null
  iceShown: ((seat: IceSeat, pose: IcePose, carried: number) => IcePose | null) | null = null
  private seat: IceSeat | null = null
  private seatAt = Number.NaN
  /**
   * The least height above the ground this vehicle's own snapshots have shown, metres: its
   * ride height at its most compressed, learned from the sender, which is never underground.
   * It differs by vehicle (a buggy on its wheels, a hovercraft on its cushion, a zorb ball)
   * and only ever lowers, so a true position is never lifted. Bounded to stay sensible.
   */
  clearance = MAX_CLEARANCE
  /** The body was moved by a whole tile on the last step (for tests and diagnostics). */
  jumped = false
  /** Local arrival clock (`performance.now()`) of the latest pushed state snapshot. */
  lastPushedAt = -Infinity
  /**
   * It came into the world moving (#993) and no physics step has had it yet. Until then it is put
   * outright where playback has it, so it sets off from there at its own speed: blended toward that
   * place it would run after it, faster than the car it copies.
   */
  arriving = false
  /** Removes this vehicle's effects; call before removing the vehicle. */
  disposeEffects: () => void = () => {}
  private readonly q = new THREE.Quaternion()
  private readonly qt = new THREE.Quaternion()
  private readonly snapPos = new THREE.Vector3()
  private readonly snapQuat = new THREE.Quaternion()
  private lastEpoch = -1

  /**
   * `owned` is false when the vehicle belongs to someone else (a bot manager's vehicle that
   * this client merely steers); then releasing it must not dispose it.
   */
  constructor(public info: PlayerInfo, public vehicle: Vehicle, readonly owned = true) {
    vehicle.isLocal = false
    vehicle.botDriven = isBotId(info.id)
    vehicle.zorb.followsRemotePose = true
    vehicle.id = String(info.id)
    vehicle.name = info.name
    this.physical = vehicle.body.bodyType() === RAPIER.RigidBodyType.Dynamic
  }

  /** A pooled vehicle can next be used by an authoritative bot. */
  releasePose(): void {
    this.vehicle.zorb.followsRemotePose = false
  }

  push(s: WireState, now: number, sendRate: number, measure = true): void {
    this.lastPushedAt = HAS_PERF ? performance.now() : Date.now()
    // Parked on an ice slab: kept as that spot lies here, so the way there from the last live state
    // is no detour, with the sender's own word beside it for `steer` to go on working from.
    const parked = s.paused === true && s.onIce === true
    const ice = parked ? this.iceSince?.(s.p, s.q, s.t) ?? null : null
    let p = ice ? ice.p : s.p
    const q = ice ? ice.q : s.q
    const wrap = this.wrapSize
    const head = this.buffer.newest
    if (wrap > 0 && head) {
      const half = wrap * 0.5
      const dx = p[0] - head.p[0], dz = p[2] - head.p[2]
      if (dx > half || dx < -half || dz > half || dz < -half) {
        p = [nearestImage(p[0], head.p[0], wrap), p[1], nearestImage(p[2], head.p[2], wrap)]
      }
    }
    if (this.groundAt) {
      const above = p[1] - this.groundAt(p[0], p[2], p[1] + 1.5)
      // A state at or under the ground teaches nothing (and is lifted like any other sample).
      if (above > 0) this.clearance = Math.max(MIN_CLEARANCE, Math.min(this.clearance, above))
    }
    this.buffer.push(p === s.p && !parked ? s : { ...s, p, q, ...(parked ? { said: { p: s.p, q: s.q } } : {}) }, now, sendRate, measure)
  }

  /** Ask at the copy's height so a tunnel uses its floor, and only lift the copy. */
  private clearGround(x: number, y: number, z: number): number {
    if (!this.groundAt) return y
    const ground = this.groundAt(x, z, y + 1.5)
    return Number.isFinite(ground) ? Math.max(y, ground + this.clearance) : y
  }

  /** Run before the vehicle's own fixed step. */
  steer(renderTime: number, maxExtrapolate: number, localPos: { x: number; y: number; z: number }, radius: number, blend: number): void {
    const s = this.buffer.sample(renderTime, maxExtrapolate, this.sample)
    if (s.mode === 'empty') return
    this.responding = s.mode !== 'stale'
    this.paused = s.paused
    const dst = this.vehicle.input, src = s.input
    dst.x = src.x; dst.y = src.y; dst.z = src.z; dst.w = src.w
    dst.brakes = src.brakes; dst.special = src.special; dst.fire = src.fire
    if (src.zorb !== undefined) dst.zorb = src.zorb
    if (this.vehicle.kind === 'hovercraft') this.vehicle.wingsOpen = s.hoverSub && !s.input.zorb
    // The same bit from a rider is a wave (#889, net/index.ts).
    // It ends with the news of it: a waver who pauses, hides the tab or drops off mid-wave sends
    // no "arm down", so a paused or stale rider is never left waving.
    else if (this.vehicle.kind === 'rey') this.vehicle.waving = Boolean(s.hoverSub) && !s.input.zorb && !s.paused && s.mode !== 'stale'
    // From a truck it is armed to launch (#922, chassis/LaunchControl.ts). Like the wave, it ends with the news of it.
    else if (this.vehicle.launch) this.vehicle.launch.remote = Boolean(s.hoverSub) && !s.input.zorb && !s.paused && s.mode !== 'stale'

    const body = this.vehicle.body
    const at = body.translation()
    let px = s.p[0], py = s.p[1], pz = s.p[2], q = s.q, v = s.v, w = s.w
    // Parked on the ice from the moment they stopped until the moment they went on, and not from the
    // moment we heard of either: we show everyone a little late.
    const held = this.iceSince ? this.buffer.at(renderTime) : undefined
    const ride = held?.said ? this.iceSince!(held.said.p, held.said.q, held.t) : null
    if (ride) { [px, py, pz] = ride.p; q = ride.q; this.paused = true }
    else if (this.iceSeat && !s.paused) {
      // Its seat is worked out from the last word of it, once, and kept: somebody whose connection drops
      // stays where they were on a slab that goes on moving, for as long as the room holds their place.
      const past = s.overrun > 0, t = past ? this.buffer.newest!.t : renderTime, carried = Math.min(s.overrun, maxExtrapolate)
      if (t !== this.seatAt) {
        this.seatAt = t
        this.seat = this.iceSeat(this.info.id, past ? this.buffer.newest! : s, this.vehicle.restHeight(), t, this.seat)
      }
      const on = this.seat && this.iceShown?.(this.seat, s, carried)
      if (on) { [px, py, pz] = on.p; q = on.q; v = on.v; w = on.w }
    }
    let cx = at.x, cy = at.y, cz = at.z
    this.jumped = false
    if (this.wrapSize > 0) {
      // The target at the image nearest us, and the body at the image nearest that target.
      const wrap = this.wrapSize, half = wrap * 0.5
      const dpx = px - localPos.x, dpz = pz - localPos.z
      if (dpx > half || dpx < -half) px = nearestImage(px, localPos.x, wrap)
      if (dpz > half || dpz < -half) pz = nearestImage(pz, localPos.z, wrap)
      const dcx = at.x - px, dcz = at.z - pz
      if (dcx > half || dcx < -half) cx = nearestImage(at.x, px, wrap)
      if (dcz > half || dcz < -half) cz = nearestImage(at.z, pz, wrap)
      if (cx !== at.x || cz !== at.z) {
        // A whole tile, in one move, with no velocity implied and nothing blended. shiftBy
        // moves the drawn position with the body, so nothing streaks across the world.
        this.vehicle.shiftBy(cx - at.x, cz - at.z)
        this.jumped = true
      }
    }
    py = this.clearGround(px, py, pz)
    const teleported = this.lastEpoch !== -1 && s.epoch !== this.lastEpoch
    this.lastEpoch = s.epoch
    const refX = teleported ? px : cx, refY = teleported ? py : cy, refZ = teleported ? pz : cz
    const ndx = refX - localPos.x, ndy = refY - localPos.y, ndz = refZ - localPos.z
    const near = ndx * ndx + ndy * ndy + ndz * ndz < radius * radius
    // A parked (hidden tab) vehicle is frozen on its owner's screen, so it is a wall here too.
    this.setPhysical(near && this.responding && !this.paused)

    const ex = px - cx, ey = py - cy, ez = pz - cz
    const snap = this.arriving || teleported || ex * ex + ey * ey + ez * ez > SNAP_DISTANCE_SQ
    if (snap) {
      scratchPos.x = px; scratchPos.y = py; scratchPos.z = pz
      scratchRot.x = q[0]; scratchRot.y = q[1]; scratchRot.z = q[2]; scratchRot.w = q[3]
      this.snapTo(scratchPos, scratchRot)
      if (!this.physical) {
        body.setNextKinematicTranslation(scratchPos)
        body.setNextKinematicRotation(scratchRot)
      } else {
        scratchVec.x = v[0]; scratchVec.y = v[1]; scratchVec.z = v[2]
        body.setLinvel(scratchVec, true)
        scratchVec.x = w[0]; scratchVec.y = w[1]; scratchVec.z = w[2]
        body.setAngvel(scratchVec, true)
      }
      return
    }

    if (!this.physical) {
      scratchPos.x = px; scratchPos.y = py; scratchPos.z = pz
      scratchRot.x = q[0]; scratchRot.y = q[1]; scratchRot.z = q[2]; scratchRot.w = q[3]
      body.setNextKinematicTranslation(scratchPos)
      body.setNextKinematicRotation(scratchRot)
      return
    }
    // Both endpoints can clear a ridge while the intermediate position is inside it.
    scratchPos.x = cx + ex * blend
    scratchPos.z = cz + ez * blend
    scratchPos.y = this.clearGround(scratchPos.x, cy + ey * blend, scratchPos.z)
    body.setTranslation(scratchPos, true)
    const r = body.rotation()
    this.q.set(r.x, r.y, r.z, r.w).slerp(this.qt.set(q[0], q[1], q[2], q[3]), blend)
    body.setRotation(this.q, true)
    scratchVec.x = v[0]; scratchVec.y = v[1]; scratchVec.z = v[2]
    body.setLinvel(scratchVec, true)
    scratchVec.x = w[0]; scratchVec.y = w[1]; scratchVec.z = w[2]
    body.setAngvel(scratchVec, true)
  }

  /** Snap both physics and render interpolation pose cleanly, breaking trails across a portal or long jump. */
  private snapTo(pos: { x: number; y: number; z: number }, rot: { x: number; y: number; z: number; w: number }): void {
    const v = this.vehicle
    if (typeof v.snapPose === 'function') {
      this.snapPos.set(pos.x, pos.y, pos.z)
      this.snapQuat.set(rot.x, rot.y, rot.z, rot.w)
      v.snapPose(this.snapPos, this.snapQuat)
    } else {
      v.body.setTranslation(pos, true)
      v.body.setRotation(rot, true)
    }
    if (v.object) {
      v.object.position.set(pos.x, pos.y, pos.z)
      v.object.quaternion.set(rot.x, rot.y, rot.z, rot.w)
      ;(v.object as THREE.Object3D<VehicleObjectEvents>).dispatchEvent?.({ type: 'tileshift', dx: 0, dz: 0 })
    }
  }

  /**
   * Keep the vehicle at the image nearest the local player between physics steps. The local
   * player's own whole-tile shift happens after a step; without this a neighbour would be
   * drawn a world away for the frame before the next one.
   */
  reimage(localPos: { x: number; z: number }): void {
    const wrap = this.wrapSize
    if (!(wrap > 0)) return
    const at = this.vehicle.body.translation()
    const half = wrap * 0.5
    const rdx = at.x - localPos.x, rdz = at.z - localPos.z
    const dx = rdx > half || rdx < -half ? nearestImage(at.x, localPos.x, wrap) - at.x : 0
    const dz = rdz > half || rdz < -half ? nearestImage(at.z, localPos.z, wrap) - at.z : 0
    if (dx !== 0 || dz !== 0) this.vehicle.shiftBy(dx, dz)
  }

  setPhysical(physical: boolean): void {
    if (physical === this.physical) return
    this.vehicle.body.setBodyType(physical ? RAPIER.RigidBodyType.Dynamic : RAPIER.RigidBodyType.KinematicPositionBased, true)
    this.physical = physical
  }

  /**
   * The terrain changed under us: park on the new ground until fresh states arrive. In a
   * different world (`entered`), its owner arrives in a fresh vehicle too: drop the copy's Zorb
   * ball and toggles now, so it shows no ball or open wings while its first state is on the way.
   * When `preserveNewest` is true (same-world rebuild, or a post-welcome snapshot already arrived
   * from the new room while terrain staged asynchronously), keep the newest snapshot so paused
   * or stationary players remain visible.
   */
  reseat(heightAt: (x: number, z: number) => number, entered = false, preserveNewest = !entered): void {
    const newest = this.buffer.newest
    if (entered && !preserveNewest) {
      const inp = this.vehicle.input
      inp.x = 0; inp.y = 0; inp.z = 0; inp.w = 0
      inp.brakes = false; inp.special = false; inp.fire = false; inp.zorb = false
      if (this.vehicle.kind === 'hovercraft') this.vehicle.wingsOpen = false
      this.vehicle.waving = false
      this.vehicle.zorb.remove()
    }
    this.buffer.clear()
    this.lastEpoch = -1
    this.setPhysical(false)
    const t = this.vehicle.body.translation()
    // From the newest known height (#705 trial): under a roof the floor beneath, else heightAt as before.
    const refY = newest ? newest.p[1] : t.y
    const groundY = Number.isFinite(refY) ? this.vehicle.groundUnder(t.x, refY, t.z) : heightAt(t.x, t.z)
    const y = preserveNewest && newest
      ? Math.max(newest.p[1], (Number.isFinite(groundY) ? groundY : 0) + 0.25)
      : (Number.isFinite(groundY) ? groundY : 0) + this.vehicle.restHeight()
    scratchPos.x = t.x; scratchPos.y = y; scratchPos.z = t.z
    this.vehicle.body.setTranslation(scratchPos, true)
    this.vehicle.body.setNextKinematicTranslation(scratchPos)
    if (preserveNewest && newest) {
      this.buffer.push({
        ...newest,
        p: [t.x, y, t.z],
        ...(newest.paused ? { v: [0, 0, 0], w: [0, 0, 0] } : {}),
      }, newest.t, 20, false)
    }
  }
}
