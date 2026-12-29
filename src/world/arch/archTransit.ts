/**
 * World arch (#993): the sequence of a crossing.
 *
 * A vehicle drives through the opening. Its motion is captured in the arch's frame, the vehicle
 * is held (nothing moves it, and nothing about it is reset: its toggles, modes and Zorb stay as
 * they are), the room and the world change by the same path a change of public world takes, and
 * when the far world's ground and its arch exist, and all it takes to draw them (holdPipelines.ts),
 * the vehicle has the motion it brought back and the player has control again. The vehicle and its
 * camera are moved by one turn (`onCarry`), and the camera stands with the vehicle while it is held,
 * so neither moves on screen. There is no tunnel and no effect: the far view fills the screen as the
 * vehicle passes the frame, and the time the vehicle is held is the whole cost, recorded in
 * `lastHold` with its parts.
 *
 * Where the far view can follow a moving camera (`canDriveOn`), the vehicle is let go sooner: as soon
 * as the far ground is under it and that ground is the one in the picture. It drives on over real
 * ground with the picture still over the screen, and the real world is shown when it is finished. In
 * a private room it also waits for the room's answer, for a friend there may have changed that world:
 * another ground or sea keeps the vehicle held until that is built. If the answer comes only after the
 * vehicle has left and changes the ground under it, the picture is dropped at once (`onReplaced`).
 *
 * Every wait has a limit and a safe end, so a player is never left held:
 * - The arch is shut while the destination room cannot be reached: a vehicle that drives
 *   through a shut arch is not held and not moved. It drives through the frame on its own world.
 * - If the switch is refused as it starts, the vehicle is not held and not moved.
 * - If the far room does not answer in time the vehicle arrives on the far world all the same
 *   (the net client plays on without a room and keeps trying, as for any join).
 * - If the far world has no arch (its room turned the setting off) or its ground is not built in
 *   time, the vehicle is released at that world's pad, or where it stands, keeping its modes.
 *
 * AGENTS.md, "nothing but physics moves a player for where they drove": a crossing is the
 * player's own drive through a door, like the gateway gun's. This file moves a vehicle only
 * after `checkArchCrossing` saw that vehicle go through the opening under its own speed. Bots never
 * use it: it is given the player's vehicle and nothing else.
 *
 * The arch is a door open both ways: a vehicle counts from either side, and comes out of the far
 * arch still going the way it was going, in at the front and out at the back or the reverse. So
 * turning round after an arrival and driving back in leads back out of the first arch's front.
 *
 * The module knows nothing of the shell, the net client or the terrain: `ArchTransitHooks`
 * supplies them (wired in src/main.ts), so the sequence runs in a unit test with stand-ins.
 */
import * as THREE from 'three'
import type { RoomBuild } from '../../build/roomBuild'
import type { QualityLevel } from '../../core/quality'
import type { QuatLike, Vec3Like } from '../../gear/portal/portalMath'
import { applyCarry, archReach, archSideOf, captureCarry, checkArchCrossing, inArchDoorway, secondsToArch } from './archCrossing'
import { type ArchCarry, type ArchDestination, archExitPose, archFacePose, type PortalPose } from './contract'

/** After the far ground is built, how long to wait for the far room before arriving without it, ms. */
export const ARCH_ROOM_WAIT_MS = 2500
/** The longest a vehicle is ever held, ms. Past it the vehicle is released wherever it can be. */
export const ARCH_HOLD_LIMIT_MS = 12000
/** The most a stalled frame counts toward the limits, ms. A pause or a hidden page stops the clock entirely. */
export const ARCH_GAP_MS = 1000
/** How long a slice of the ground's rebuild may take in each frame of a hold, ms (`ProceduralTerrain.stagedBudgetMs`). */
export const ARCH_HOLD_SLICE_MS = 32
/** The same once the driver drives on behind the picture: the frames are the driver's again. */
export const ARCH_DRIVE_SLICE_MS = 4
/** The least the picture follows a vehicle let go before the world is shown, ms: by then its eye stands exactly where the camera does (FarView.ts). */
export const ARCH_FOLLOW_MS = 2000
/** No second crossing for this long after one ends, ms: an arrival sits on the far arch's plane. */
export const ARCH_COOLDOWN_MS = 900

/** Within this distance of the arch the shown destination is warmed, metres. */
export const ARCH_PREPARE_RANGE = 120
// A public assignment can hold a registry seat for ten seconds, even after we disconnect.
const ROOM_LEASE_MS = 10_000
const TURN_AWAY_MS = 1_000

export interface TransitBody {
  translation(): Vec3Like
  rotation(): QuatLike
  linvel(): Vec3Like
  angvel(): Vec3Like
  setLinvel(v: Vec3Like, wake: boolean): void
  setAngvel(v: Vec3Like, wake: boolean): void
  bodyType(): number
  setBodyType(type: number, wake: boolean): void
  isValid?(): boolean
  readonly handle?: number
}

export interface TransitVehicle {
  readonly body: TransitBody
  readonly bottomOffset?: number
  /** Move the body, its velocity and its drawn poses by a rotation and a translation (`Vehicle.carryThrough`). */
  carryThrough(turn: THREE.Matrix4): void
}

/** What the far side offers once its ground is built. */
export interface ArchArrivalSite {
  /** The far arch's own pose (its front), or null when that world has none. */
  readonly pose: PortalPose | null
  heightAt(x: number, z: number): number
}

export interface ArchTransitHooks {
  now(): number
  /**
   * The player's own vehicle. Never a bot's or a remote player's. Undefined while its driver cannot see where it goes:
   * in the lobby, and under a settings veil, where it still rolls. The hold waits for a world that is not drawn there.
   */
  vehicle(): TransitVehicle | undefined
  /** This world's arch, its own pose (its front), in the wrap image nearest the vehicle, or null when there is none built. */
  nearArch(): PortalPose | null
  /** The world pictured on the side the vehicle approaches. */
  destination(front: boolean): ArchDestination | null
  warmRoom?(destination: ArchDestination): boolean
  dropRoom?(): void
  /** Start preparing just the ground. */
  prepare?(destination: ArchDestination): void
  /** True when the destination's room can be reached now. False keeps the arch shut. */
  open(destination: ArchDestination): boolean
  /** Change room and world to the destination. False if it was refused: nothing has changed. */
  begin(destination: ArchDestination, front: boolean): boolean
  /** True once the far ground is completely built. */
  groundReady(): boolean
  /** True once the finished far ground can be drawn with nothing left to build for it. Absent: at once. */
  drawn?(): boolean
  /** True once the far room has welcomed the player. */
  roomReady(): boolean
  /** The welcome names any build the room will send. An empty room needs nothing further. */
  roomBuild?: Pick<RoomBuild, 'heldWorld' | 'ready'>
  /** True while the picture over the screen can follow a camera that moves on. Absent: the vehicle is held until the far world is drawn. */
  canDriveOn?(): boolean
  /** True while the far ground that stands, and all that has been asked for since, is the world in the picture. */
  asPictured?(): boolean
  /** Wait for the room by default. A local simulation without one can opt out. */
  asksRoom?(destination: ArchDestination): boolean
  /** The vehicle has been let go behind the picture, which follows its camera from here until `fillView(false)`. */
  driveOn?(): void
  /** The far world's arch and ground. Called only after the far ground has been swapped in. */
  arrivalSite(): ArchArrivalSite
  /** The arch arrival could not be made: put the vehicle at this world's pad, keeping its modes. */
  seatAtPad(vehicle: TransitVehicle): void
  /** The room we joined, independent of the name its welcome gives the world. */
  room?(): string | undefined
  identity?(): string
  /**
   * The far view fills the screen (true, at the crossing) or hands back to the real world (false).
   * `front` is the side the driver went in by: true for this world's arch's front. `atOnce`: the
   * picture no longer shows the world under the driver, so it goes without a dissolve.
   */
  fillView?(on: boolean, destination: ArchDestination, front: boolean, atOnce?: boolean): void
  /**
   * The far pose the far view's picture is drawn from, read at the crossing (null when unknown).
   * It is only compared with the true arrival for the report: the true site always wins.
   */
  pictureSite?(front: boolean): PortalPose | null
  /** The vehicle is held still (true) or let go (false): the camera stands with it, or follows it again. */
  holdCamera?(on: boolean): void
  /**
   * The vehicle has just been moved by `turn`, a rotation and a translation, and stands past `exit`,
   * the plane it came out of. The camera goes by the same turn, so nothing moves on screen.
   */
  onCarry?(turn: THREE.Matrix4, exit: PortalPose): void
  /** A vehicle drove at an arch that could not take it. The arch shows it is shut. */
  onShut?(destination: ArchDestination | null, reason: 'unreachable' | 'refused' | 'no-destination'): void
  /** The body type that holds a vehicle still (RAPIER.RigidBodyType.KinematicPositionBased). */
  readonly heldBodyType: number
}

/** One crossing's timings, ms from the crossing. Unset parts did not happen. */
export interface ArchHoldReport {
  destination: ArchDestination
  /** The far ground's heights and collider were swapped in. */
  groundSwapped?: number
  /** The far ground was fully built. */
  groundReady?: number
  /** Every graphics pipeline of the finished far ground existed. */
  drawn?: number
  /** The far room welcomed the player. */
  roomReady?: number
  /** Control returned: the whole hold. */
  released: number
  /** `performance.now()` at the crossing: the zero of the times above. */
  startedAt: number
  /** How many times the ground was swapped: 2 when the far room answered with a world of its own. */
  swaps: number
  /** The longest the page went without a frame or a physics step while the vehicle was held, ms, and when it began. */
  stall: { ms: number; at: number }
  how: 'arch' | 'pad' | 'limit'
  /**
   * The vehicle was let go behind the picture: when the real world was shown, and the longest the page
   * went without a frame or a physics step until then, ms from the crossing. Unset while it still
   * drives, and when it was held until the world could be drawn. `replaced`: another ground came first.
   */
  drove?: { shown: number; stall: { ms: number; at: number }; replaced: boolean }
  /** True when the destination had been prepared before the crossing. */
  prepared: boolean
  /**
   * How far the true far arch stood from the place the far view's picture was drawn from, metres
   * (in the ground plane, and in height), and the angle between their facings, degrees. Unset
   * when the picture's place was not known or the far world had no arch.
   */
  pictureOffset?: { flat: number; height: number; turn: number }
}

interface Crossing {
  readonly destination: ArchDestination
  readonly carry: ArchCarry
  readonly vehicle: TransitVehicle
  readonly bodyType: number
  readonly startedAt: number
  readonly prepared: boolean
  /** The side the vehicle went in by, as it was before the step that took it through the plane. */
  readonly front: boolean
  swappedAt: number
  swaps: number
  groundAt: number
  drawnAt: number
  roomAt: number
  lookedAt: number | null
  stall: { ms: number; at: number }
  /** How long it has run, ms, a gap without frames counted as `ARCH_GAP_MS` at most. The limits go by this; the times above are the page's. */
  ran: number
  /** What `ran` was when the far ground was built, and when the vehicle was let go. */
  groundRan: number
  letGoRan: number
  /** When the vehicle was let go behind the picture, 0 while it is held. */
  letGoAt: number
  /** Set when the net client has asked whether this entry came by the arch. */
  claimed: boolean
  /** Where the far view's picture was drawn from at the crossing. */
  readonly picture: PortalPose | null
  pictureOffset?: { flat: number; height: number; turn: number }
}

const _pos = new THREE.Vector3()
const _rot = new THREE.Quaternion()
const _lin = new THREE.Vector3()
const _ang = new THREE.Vector3()
const _one = new THREE.Vector3(1, 1, 1)
const _from = new THREE.Matrix4()
const _turn = new THREE.Matrix4()

const alive = (v: TransitVehicle | undefined): v is TransitVehicle =>
  !!v && (typeof v.body.isValid !== 'function' || v.body.isValid())

/**
 * A room can have a setting that needs other shaders (`weather.shared`), and in play such a change is made behind
 * the settings veil. Not in a crossing. The veil would stand over the picture, nothing of the world is drawn under it,
 * and a hold that runs out would let the vehicle go where its driver cannot see. So from the switch until the far world
 * is shown such a change is made at once, as the shell makes it on the way down from the lobby, and its shaders are
 * built with the rest of that world's: `made` is called after each. One that fails half way ends there, as it would
 * under the veil: the room's message that brought it goes on, and what was made of it is built and waited for.
 */
export function withoutVeil(quality: { preparePostChange: (label: string, apply: () => void, rollback?: () => void) => void }, crossing: () => boolean, made: () => void): void {
  const veil = quality.preparePostChange
  quality.preparePostChange = (label, apply, rollback) => {
    if (!crossing()) { veil.call(quality, label, apply, rollback); return }
    try { apply() } catch (error) { console.warn(`World arch: '${label}' failed inside a crossing`, error) }
    made()
  }
}

/**
 * The other two ways that veil comes up are the player's own: a graphics level, the slow-frames offer's among them, and Liquid
 * glass. The settings open in a hold as anywhere in play. Either can take longer to build than a hold may last, so what is
 * picked before the far world is shown is kept until then and made as in play; the settings show it from the start (`showPick`).
 * The last level picked counts, as under the veil. Of the glass every load is run: one does not do another's work.
 * For `Game.add`, behind the crossing.
 */
export function keepPicks(
  quality: { manualChange: (level: QualityLevel, apply: () => void) => void; showPick(level: QualityLevel | null): void },
  shell: { applyGlassMaterial(load: () => Promise<void>): void },
  crossing: () => boolean,
  needsGlass: () => boolean = () => true,
): { update(): void } {
  const change = quality.manualChange, glass = shell.applyGlassMaterial, loads = new Set<() => Promise<void>>()
  type Choice = { level: QualityLevel; apply: () => void }
  let picked: Choice | null = null
  const take = (): Choice | null => {
    const kept = picked
    picked = null
    if (kept) quality.showPick(null)
    return kept
  }
  quality.manualChange = (level, apply) => {
    // A newer choice than the one kept.
    take()
    if (!crossing()) { change.call(quality, level, apply); return }
    picked = { level, apply }
    quality.showPick(level)
  }
  shell.applyGlassMaterial = load => { if (crossing()) loads.add(load); else glass.call(shell, load) }
  return {
    update() {
      if ((!picked && loads.size === 0) || crossing()) return
      const kept = take(), waiting = [...loads]
      loads.clear()
      if (kept) change.call(quality, kept.level, kept.apply)
      if (waiting.length > 0 && needsGlass()) glass.call(shell, async () => {
        for (const load of waiting) {
          try { await load() } catch (error) { console.warn('Glass preparation failed', error) }
        }
      })
    },
  }
}

export class ArchTransit {
  private crossing: Crossing | null = null
  /** True while `begin` changes the room and the world: the near room's own settings go back to rest in it. */
  private beginning = false
  /** The crossing whose vehicle has been let go and drives on behind the picture. Never both this and `crossing`. */
  private onward: Crossing | null = null
  private readonly prev = { x: 0, y: 0, z: 0 }
  private hasPrev = false
  private prevBody: TransitBody | null = null
  private coolUntil = -Infinity
  private warm: ArchDestination | null = null
  private assignedAt = -Infinity
  private aimedAt = -Infinity
  private preparedFor: ArchDestination | null = null
  /** True from the arrival until the net client has asked about it once (`claimArrival`). */
  private unclaimedArrival = false
  private arrival?: { room: string; world?: string; welcomed: boolean }

  /** The first welcome can replace the provisional planet. A later host choice is a new entry. */
  welcome(...entries: ((alreadyHere: boolean) => boolean)[]): void {
    const a = this.arrival
    if (!a || a.welcomed) return
    if (a.room !== this.hooks.room?.()) { this.arrival = undefined; return }
    if (this.hooks.groundReady()) {
      // A rename alone causes no ground swap. Both listeners must know it before the next dig.
      for (const entered of entries) entered(true)
      this.arrival = undefined
      return
    }
    a.welcomed = true
    a.world = this.hooks.identity?.()
  }

  get releasedHere(): boolean {
    const a = this.arrival
    return !!a && !this.crossing && a.room === this.hooks.room?.() && a.world === this.hooks.identity?.()
  }

  /** The network listener runs after the local one. Both must see the same arrival for this swap. */
  roomGround(): boolean {
    const released = this.releasedHere
    if (this.arrival && (this.arrival.welcomed || this.arrival.room !== this.hooks.room?.())) this.arrival = undefined
    return released
  }

  /** The last finished crossing's timings, for the hold breakdown. */
  lastHold: ArchHoldReport | null = null

  constructor(private readonly hooks: ArchTransitHooks) {}

  /** True while a vehicle is held between worlds. */
  get arriving(): boolean { return this.crossing !== null }

  /** True from the switch of room and world until the far world is shown. */
  get changingWorlds(): boolean { return this.beginning || this.crossing !== null || this.onward !== null }

  /** True while a vehicle let go drives on behind the picture. The far arch takes nobody until its own world is shown. */
  get drivingOn(): boolean { return this.onward !== null }

  /**
   * Warm the destination: the arch calls this when a player is near and looking. Safe to call
   * every frame; it acts once per destination.
   */
  prepare(destination: ArchDestination): void {
    if (this.crossing || this.onward) return
    const known = this.preparedFor
    if (known && known.recipe === destination.recipe && known.seed === destination.seed && known.preferredRoom === destination.preferredRoom) return
    this.preparedFor = destination
    try { this.hooks.prepare?.(destination) } catch (error) { console.warn('World arch: prepare failed', error) }
  }

  private dropRoom(): void {
    if (this.warm) this.hooks.dropRoom?.()
    this.warm = null
  }

  private approach(next: ArchDestination | null, now: number): void {
    if (this.warm && (now - this.assignedAt >= ROOM_LEASE_MS || (next
      ? next.recipe !== this.warm.recipe || next.preferredRoom !== this.warm.preferredRoom
      : now - this.aimedAt >= TURN_AWAY_MS))) this.dropRoom()
    if (!next) return
    this.aimedAt = now
    if (this.warm || now - this.assignedAt < ROOM_LEASE_MS || !this.hooks.warmRoom) return
    this.assignedAt = now
    if (this.hooks.warmRoom(next)) this.warm = next
  }

  /**
   * After each physics step: watch the player's vehicle for a
   * crossing. While a vehicle is held, see whether it can arrive.
   */
  postPhysics(): void {
    if (this.crossing) { this.advance(); return }
    if (this.onward) { this.follow(this.onward); return }
    const vehicle = this.hooks.vehicle()
    const arch = this.hooks.nearArch()
    if (!alive(vehicle) || !arch) { this.dropRoom(); this.hasPrev = false; return }
    const t = vehicle.body.translation()
    if (!Number.isFinite(t.x + t.y + t.z)) { this.hasPrev = false; return }
    if (!this.hasPrev || this.prevBody !== vehicle.body) {
      this.prev.x = t.x; this.prev.y = t.y; this.prev.z = t.z
      this.hasPrev = true
      this.prevBody = vehicle.body
      return
    }
    // The side it was on before this step: after it, a vehicle that crossed is already on the other.
    const v = vehicle.body.linvel()
    const front = archSideOf(arch, this.prev, v)
    const face = archFacePose(arch, front)
    // Warm only the way the car is driving. Keep the current choice while circling close to the plane.
    const [nx, , nz] = face.n, dx = t.x - arch.p[0], dz = t.z - arch.p[2]
    const now = this.hooks.now()
    if (Math.hypot(dx, t.y - arch.p[1], dz) >= ARCH_PREPARE_RANGE) this.dropRoom()
    else {
      const next = nx * v.x + nz * v.z < 0 ? this.hooks.destination(front) : null
      if (next && (!this.preparedFor || dx * nx + dz * nz >= 8)) this.prepare(next)
      const seconds = next && secondsToArch(arch, t, v)
      const aimed = seconds !== null && seconds <= 3 && inArchDoorway(arch, {
        x: t.x + v.x * seconds, y: t.y + v.y * seconds, z: t.z + v.z * seconds,
      })
      this.approach(aimed ? next : null, now)
    }
    const crossed = now >= this.coolUntil && checkArchCrossing(face, this.prev, t, v, archReach(vehicle.bottomOffset))
    this.prev.x = t.x; this.prev.y = t.y; this.prev.z = t.z
    if (crossed) this.cross(vehicle, face, front)
  }

  /** Each frame: the limits count the page's own time and not physics steps, so a stalled step cannot outlast them. */
  update(): void {
    if (this.warm && this.hooks.now() - this.assignedAt >= ROOM_LEASE_MS) this.dropRoom()
    if (this.crossing) this.advance()
    else if (this.onward) this.follow(this.onward)
  }

  /**
   * The far ground's heights and collider have just been swapped in (a terrain rebuild listener,
   * in place of the pad seat). Put the held vehicle at the far arch, still held, so no physics
   * step and no safety net ever sees it under the new ground.
   */
  onGround(): void {
    const c = this.crossing
    if (!c || !alive(c.vehicle)) return
    if (!c.swappedAt) c.swappedAt = this.hooks.now()
    c.swaps++
    this.place(c, false)
  }

  /**
   * The ground has changed under a vehicle already let go: the room answered late with a world of its
   * own, or its host changed it. The shell seats the vehicle as for any such change. The picture is of
   * a world that is gone, so it is dropped at once.
   */
  onReplaced(): void {
    if (this.onward) this.show(this.onward, true)
  }

  /**
   * Asked by the net client when it would place an arrival on the pad: true, once, when this
   * entry came by the arch, so the pad seat, the fresh vehicle and the arrival sound are skipped.
   */
  claimArrival(): boolean {
    if (this.crossing) { this.crossing.claimed = true; return true }
    if (!this.unclaimedArrival) return false
    this.unclaimedArrival = false
    return true
  }

  /**
   * The world is being left another way (the lobby, another room): let go without placing anything.
   * The visit the arch began is over with it, so the next arrival is placed like any other, also
   * when the far room never answered and so nobody asked about this one.
   */
  cancel(): void {
    this.dropRoom()
    this.preparedFor = null
    this.arrival = undefined
    this.unclaimedArrival = false
    const c = this.crossing ?? this.onward
    if (!c) return
    if (this.crossing) this.unhold(c)
    this.crossing = this.onward = null
    try { this.hooks.fillView?.(false, c.destination, c.front) } catch { /* cosmetic */ }
  }

  /** `face` is the arch as seen from the side the vehicle came from, `front` which side that was. */
  private cross(vehicle: TransitVehicle, face: PortalPose, front: boolean): void {
    const now = this.hooks.now()
    // One answer per pass, whatever it is: a shut arch must not be asked again every step.
    this.coolUntil = now + ARCH_COOLDOWN_MS
    const destination = this.hooks.destination(front)
    if (!destination) { this.shut(null, 'no-destination'); return }
    if (!this.hooks.open(destination)) { this.shut(destination, 'unreachable'); return }
    const body = vehicle.body
    const carry = captureCarry(face, { pos: body.translation(), rot: body.rotation(), linvel: body.linvel(), angvel: body.angvel() })
    if (!carry) return
    const prepared = this.preparedFor !== null && this.preparedFor.recipe === destination.recipe && this.preparedFor.seed === destination.seed && this.preparedFor.preferredRoom === destination.preferredRoom
    if (this.warm && (this.warm.recipe !== destination.recipe || this.warm.preferredRoom !== destination.preferredRoom)) this.dropRoom()
    let begun = false
    this.beginning = true
    try { begun = this.hooks.begin(destination, front) } catch (error) { console.warn('World arch: the switch failed to start', error) }
    this.beginning = false
    // Refused: nothing has been touched, so the vehicle simply drives on where it is.
    if (!begun) { this.dropRoom(); this.shut(destination, 'refused'); return }
    this.warm = null // the connection is now the room's
    const room = this.hooks.room?.()
    this.arrival = room ? { room, world: this.hooks.identity?.(), welcomed: false } : undefined
    const bodyType = body.bodyType()
    if (bodyType !== this.hooks.heldBodyType) body.setBodyType(this.hooks.heldBodyType, true)
    this.holdCamera(true)
    let picture: PortalPose | null = null
    try { picture = this.hooks.pictureSite?.(front) ?? null } catch { /* report only */ }
    this.crossing = { destination, carry, vehicle, bodyType, startedAt: now, prepared, front, swappedAt: 0, swaps: 0, groundAt: 0, drawnAt: 0, roomAt: 0, lookedAt: now, stall: { ms: 0, at: 0 }, ran: 0, groundRan: 0, letGoRan: 0, letGoAt: 0, claimed: false, picture }
    this.preparedFor = null
    this.hasPrev = false
    try { this.hooks.fillView?.(true, destination, front) } catch { /* cosmetic */ }
  }

  private shut(destination: ArchDestination | null, reason: 'unreachable' | 'refused' | 'no-destination'): void {
    try { this.hooks.onShut?.(destination, reason) } catch { /* cosmetic */ }
  }

  private advance(): void {
    const c = this.crossing
    if (!c) return
    const now = this.hooks.now()
    // The vehicle is gone, swapped for another: that one is nobody's to place, and the view is given back.
    if (!alive(c.vehicle)) { this.cancel(); return }
    this.look(c, now)
    if (c.swappedAt) {
      const drawn = this.built(c, now)
      // The room may answer with a world of its own, which rebuilds the ground again: wait for
      // both, but for the room only so long.
      const roomDone = c.roomAt > 0 || (c.groundAt > 0 && c.ran - c.groundRan >= ARCH_ROOM_WAIT_MS)
      if (drawn && roomDone) { this.finish(c, this.place(c, true) ? 'arch' : 'pad'); return }
      if (this.mayDriveOn(c)) { this.letGo(c); return }
    }
    if (c.ran >= ARCH_HOLD_LIMIT_MS) {
      // Out of time. With ground under it the arch arrival still holds; otherwise the pad.
      // `place` seats at the pad itself when the far world has no arch.
      if (c.swappedAt) this.place(c, true)
      else {
        this.unhold(c)
        try { this.hooks.seatAtPad(c.vehicle) } catch (error) { console.warn('World arch: pad seat failed', error) }
      }
      this.finish(c, 'limit')
    }
  }

  /** The game loop stops for a pause or a hidden page. Start timing again at the next frame. */
  pauseClock(): void {
    const c = this.crossing ?? this.onward
    if (c) c.lookedAt = null
  }

  /** Each look at a crossing: how long it has run, and the longest the page has gone without one. */
  private look(c: Crossing, now: number): void {
    const last = c.lookedAt ?? now, gap = now - last
    if (gap > c.stall.ms) c.stall = { ms: gap, at: last - c.startedAt }
    c.ran += Math.min(gap, ARCH_GAP_MS)
    c.lookedAt = now
  }

  /** Note how far the far world and its room have come. True when all of that world can be drawn. */
  private built(c: Crossing, now: number): boolean {
    const ground = this.hooks.groundReady()
    const drawn = ground && (this.hooks.drawn?.() ?? true)
    if (!c.groundAt && ground) { c.groundAt = now; c.groundRan = c.ran }
    // A second rebuild has its own to build: the time kept is the last.
    if (!drawn) c.drawnAt = 0
    else if (!c.drawnAt) c.drawnAt = now
    // A welcome may promise a build. Only the last part of that build completes the room.
    if (!this.hooks.roomReady() || this.waitingForBuild()) c.roomAt = 0
    else if (!c.roomAt) c.roomAt = now
    return drawn
  }

  private waitingForBuild(): boolean {
    const room = this.hooks.roomBuild
    return !!room && room.heldWorld !== null && !room.ready(room.heldWorld)
  }

  /**
   * Whether a vehicle that stands on the far ground can be let go before its world is drawn: the
   * picture can follow it, the ground is the picture's, and the room has said so, or has not
   * answered in time.
   */
  private mayDriveOn(c: Crossing): boolean {
    if (!this.hooks.canDriveOn?.() || !this.hooks.asPictured?.() || this.waitingForBuild()) return false
    return c.roomAt > 0 || c.ran >= ARCH_ROOM_WAIT_MS || !(this.hooks.asksRoom?.(c.destination) ?? true)
  }

  /** The hold is over and the picture stays: the vehicle drives on. */
  private letGo(c: Crossing): void {
    if (!this.place(c, true)) { this.finish(c, 'pad'); return }
    this.crossing = null
    this.onward = c
    c.letGoAt = this.hooks.now()
    c.letGoRan = c.ran
    this.unclaimedArrival = !c.claimed
    this.report(c, 'arch')
    // From here the stall is the driver's own.
    c.stall = { ms: 0, at: 0 }
    try { this.hooks.driveOn?.() } catch (error) { console.warn('World arch: the picture does not follow', error) }
  }

  /** While a vehicle let go drives on: show the real world once it is finished, or at the limit whatever there is of it. */
  private follow(c: Crossing): void {
    const now = this.hooks.now()
    this.look(c, now)
    const drawn = this.built(c, now)
    if ((drawn && c.ran - c.letGoRan >= ARCH_FOLLOW_MS) || c.ran >= ARCH_HOLD_LIMIT_MS) this.show(c, false)
  }

  /** The real world takes the picture's place. */
  private show(c: Crossing, replaced: boolean): void {
    const now = this.hooks.now()
    this.onward = null
    this.coolUntil = now + ARCH_COOLDOWN_MS
    this.hasPrev = false
    const drove = { shown: now - c.startedAt, stall: c.stall, replaced }
    this.report(c, 'arch', drove)
    try { this.hooks.fillView?.(false, c.destination, c.front, replaced) } catch { /* cosmetic */ }
    console.info(`world arch: the world shown ${Math.round(drove.shown)} ms after the crossing${replaced ? ', another ground having come' : ''}`, this.lastHold)
  }

  /**
   * Put the vehicle at the far arch. `moving` false keeps it held and still; true hands it back
   * with the motion it brought. Returns false when the far world has no arch to arrive at, having
   * seated the vehicle at the pad instead when `moving`.
   */
  private place(c: Crossing, moving: boolean): boolean {
    let site: ArchArrivalSite | null = null
    try { site = this.hooks.arrivalSite() } catch (error) { console.warn('World arch: no arrival site', error) }
    // Straight on through: in at the front is out at the back, and the reverse.
    const exit = site?.pose ? archExitPose(site.pose, c.front) : null
    const out = exit ? applyCarry(exit, c.carry, c.vehicle.bottomOffset ?? 0.9, (x, z) => site!.heightAt(x, z)) : null
    if (!exit || !out) {
      if (moving) {
        this.unhold(c)
        try { this.hooks.seatAtPad(c.vehicle) } catch (error) { console.warn('World arch: pad seat failed', error) }
      }
      return false
    }
    // The turn from where it stands to there. The second time, when it is let go, that is no move at all.
    const body = c.vehicle.body, at = body.translation(), facing = body.rotation()
    _from.compose(_pos.set(at.x, at.y, at.z), _rot.set(facing.x, facing.y, facing.z, facing.w).normalize(), _one).invert()
    _turn.compose(_pos.set(out.pos.x, out.pos.y, out.pos.z), _rot.set(out.rot.x, out.rot.y, out.rot.z, out.rot.w), _one).multiply(_from)
    if (moving) this.unhold(c)
    // `carryThrough` turns the velocities with the rest, so they are handed to it from before the turn.
    _rot.setFromRotationMatrix(_turn).invert()
    if (moving) { _lin.set(out.linvel.x, out.linvel.y, out.linvel.z); _ang.set(out.angvel.x, out.angvel.y, out.angvel.z) } else { _lin.set(0, 0, 0); _ang.set(0, 0, 0) }
    body.setLinvel(_lin.applyQuaternion(_rot), true)
    body.setAngvel(_ang.applyQuaternion(_rot), true)
    c.vehicle.carryThrough(_turn)
    try { this.hooks.onCarry?.(_turn, exit) } catch (error) { console.warn('World arch: the camera was not carried', error) }
    if (!moving) return true
    const truth = site?.pose
    if (c.picture && truth) {
      const dot = Math.max(-1, Math.min(1, c.picture.n[0] * truth.n[0] + c.picture.n[1] * truth.n[1] + c.picture.n[2] * truth.n[2]))
      c.pictureOffset = {
        flat: Math.hypot(truth.p[0] - c.picture.p[0], truth.p[2] - c.picture.p[2]),
        height: truth.p[1] - c.picture.p[1],
        turn: Math.acos(dot) * 180 / Math.PI,
      }
    }
    return true
  }

  private holdCamera(on: boolean): void {
    try { this.hooks.holdCamera?.(on) } catch (error) { console.warn('World arch: the camera was not held', error) }
  }

  private unhold(c: Crossing): void {
    this.holdCamera(false)
    if (!alive(c.vehicle)) return
    if (c.vehicle.body.bodyType() !== c.bodyType) c.vehicle.body.setBodyType(c.bodyType, true)
  }

  private finish(c: Crossing, how: ArchHoldReport['how']): void {
    const now = this.hooks.now()
    this.crossing = null
    this.unclaimedArrival = !c.claimed
    this.coolUntil = now + ARCH_COOLDOWN_MS
    this.hasPrev = false
    this.report(c, how)
    try { this.hooks.fillView?.(false, c.destination, c.front) } catch { /* cosmetic */ }
  }

  /** Write the crossing down as `lastHold`: when the vehicle is let go, and once more when the world is shown to one that drove on. */
  private report(c: Crossing, how: ArchHoldReport['how'], drove?: ArchHoldReport['drove']): void {
    const since = (at: number): number | undefined => (at ? at - c.startedAt : undefined)
    const released = (c.letGoAt || this.hooks.now()) - c.startedAt
    this.lastHold = {
      destination: c.destination,
      groundSwapped: since(c.swappedAt),
      groundReady: since(c.groundAt),
      drawn: since(c.drawnAt),
      roomReady: since(c.roomAt),
      released,
      startedAt: c.startedAt,
      swaps: c.swaps,
      stall: drove && this.lastHold ? this.lastHold.stall : c.stall,
      how,
      prepared: c.prepared,
      ...(drove ? { drove } : {}),
      ...(c.pictureOffset ? { pictureOffset: c.pictureOffset } : {}),
    }
    if (!drove) console.info(`world arch: held ${Math.round(released)} ms (${how})`, this.lastHold)
  }
}
