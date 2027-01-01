/**
 * One rescuer freeing one stuck vehicle with the grapple, the way a player would: pick an
 * anchor on the line the stuck vehicle should come out along, stop there, fire the hook at
 * it, reel in and drive away, ease off when it comes free, let go. If a pull does not do
 * it, reposition at a different angle and try again; after a few tries, give up.
 *
 * It drives through a pilot and fires through `TowGear`, so it runs the same in the game
 * (BotGear, networked cords) and in headless physics tests (a Bungee on a test world).
 * One `step` per physics step; it allocates nothing per step.
 *
 * The pull directions by situation:
 *   wedged, high-centred, stuck  back out along the way it came in (`entry`)
 *   bogged in lava or water      towards the nearest dry ground (`shore`)
 *   flipped                      across its roll axis, a little uphill, so the line rolls it over
 * Flipped is the hard case: the grapple pulls at the body's centre, which slides a vehicle but
 * cannot turn it. While the cord is tight on an upside-down vehicle, this adds the turning
 * effect the same pull would have if the hook sat on its roof (see `rightingTorque`).
 */
import { Vector3 } from 'three/webgpu'
import { wrapDelta } from '../../../shared/wrap'
import type { InputState } from '../../core/Input'
import type { Vehicle } from '../../vehicles/Vehicle'
import { planRoute } from '../nav/budget'
import type { DriveGoal, Navigator, NavPoint, Pilot, RoutePlan } from '../pilot/types'
import type { BotTerrain } from '../BotBrain'

export type StuckKind = 'flipped' | 'wedged' | 'bogged'

/** The grapple, as the rescue uses it. */
export interface TowGear {
  /** Fire the hook at `target` (it flies, then ties to whatever it hits). */
  fire(target: Vehicle): void
  /** Keep reeling in; call every step while pulling. */
  reel(target: Vehicle): void
  /** Keep the cord tied without reeling, so driving away does the pulling. */
  hold(target: Vehicle): void
  /** Keep the cord tied with positive slack so it exerts zero pull (charging tether). */
  slack?(target: Vehicle): void
  /** Let go of the cord. */
  release(target: Vehicle): void
  /** The cord is tied to `target`. */
  attachedTo(target: Vehicle): boolean
  /** The hook is in the air. */
  flying(): boolean
}

export type TowPhase = 'approach' | 'brace' | 'fire' | 'tow' | 'ease' | 'done' | 'failed'

export interface TowOptions {
  kind: StuckKind
  /** Unit vector on the ground (x, z): the way the stuck vehicle should come out. */
  pull: { x: number; z: number }
  /** Metres from the stuck vehicle to the anchor. Within the grapple's reach. */
  anchor?: number
  /** Tries before giving up. */
  attempts?: number
  /** Called when the phase changes, for chatter and tests. */
  onPhase?(phase: TowPhase, attempt: number): void
  /** Route planner: the way to the anchor goes round trenches and cliffs, as the bots' own drives do. */
  navigator?: Navigator
  /**
   * True while a partner is on its way to pull too: the line stays on and taut (up to
   * PULL_MAX_S) instead of timing out, so the two end up pulling together.
   */
  partnerComing?(): boolean
}

const BRACE_S = 0.6
const HOOK_WAIT_S = 2
const PULL_S = 9
/** Progress that extends a pull: this many metres along the pull line in PROGRESS_S seconds. */
const PROGRESS_M = 0.6
const PROGRESS_S = 3
/** No single pull lasts longer than this, progress or not. */
const PULL_MAX_S = 45
const APPROACH_S = 30
const EASE_S = 1
/** Shortest cord the rescuer reels to: closer than this and it would be pulled into the hole. */
const MIN_SPAN = 9
/** Never stand closer than this to see over a lip: nearer, the pull drags the rescuer in too. */
const SIGHT_MIN = 7
/** The roof hitch a hook would grip, metres above the centre, for the righting effect. */
const HITCH_UP = 0.9
const CHOOSE_REACHES = [10, 16, 24] as const
const RING8_COS = Float64Array.from({ length: 8 }, (_, k) => Math.cos(k * (Math.PI * 0.25)))
const RING8_SIN = Float64Array.from({ length: 8 }, (_, k) => Math.sin(k * (Math.PI * 0.25)))

export class TowRescue {
  phase: TowPhase = 'approach'
  attempt = 1
  /** It got a cord on and pulled at least once: it may take credit for the rescue. */
  pulled = false
  /** Seconds since the rescue began, and in the current phase. */
  elapsed = 0
  private inPhase = 0
  private readonly start = new Vector3()
  private pull: { x: number; z: number }
  private anchorDistance: number
  private readonly baseDistance: number
  private readonly maxAttempts: number
  private readonly goal: DriveGoal = { x: 0, z: 0, speed: 0 }
  private readonly up = new Vector3()
  private readonly anchorPt: NavPoint = { x: 0, z: 0 }
  private readonly candPt: NavPoint = { x: 0, z: 0 }
  private readonly bestPt: NavPoint = { x: 0, z: 0 }
  private readonly routePt: NavPoint = { x: 0, z: 0 }
  private readonly torqueOut = { x: 0, y: 0, z: 0 }
  private freedFor = 0
  private checkAt = 0
  private checkAlong = 0
  private pullUntil = 0
  private route: NavPoint[] | null = null
  private planning: RoutePlan | null = null
  private routeIdx = 0
  private waypoint: NavPoint | null = null
  private waypointTime = 0
  private readonly stuckTeleportSeq: number
  private readonly rescuerTeleportSeq: number

  constructor(
    readonly rescuer: Vehicle,
    readonly stuck: Vehicle,
    private readonly terrain: BotTerrain,
    private readonly gear: TowGear,
    private readonly pilot: Pilot,
    private readonly options: TowOptions,
  ) {
    this.pull = { ...options.pull }
    this.anchorDistance = this.baseDistance = options.anchor ?? (options.kind === 'wedged' ? 11 : 16)
    this.maxAttempts = options.attempts ?? 3
    this.stuckTeleportSeq = stuck.teleportSeq ?? 0
    this.rescuerTeleportSeq = rescuer.teleportSeq ?? 0
    const p = stuck.body.translation()
    this.start.set(p.x, p.y, p.z)
    this.anchorDistance = this.inSight(this.anchorDistance)
  }

  private deltaX(fromX: number, toX: number): number {
    const w = this.terrain.wrapSize
    return w ? wrapDelta(fromX, toX, w) : toX - fromX
  }

  private deltaZ(fromZ: number, toZ: number): number {
    const w = this.terrain.wrapSize
    return w ? wrapDelta(fromZ, toZ, w) : toZ - fromZ
  }

  get finished(): boolean { return this.phase === 'done' || this.phase === 'failed' }

  /** Where the rescuer stands to pull: on the pull line, out from the stuck vehicle. */
  anchor(): { x: number; z: number } {
    const p = this.stuck.body.translation()
    return { x: p.x + this.pull.x * this.anchorDistance, z: p.z + this.pull.z * this.anchorDistance }
  }

  private anchorInto(out: NavPoint): NavPoint {
    const p = this.stuck.body.translation()
    out.x = p.x + this.pull.x * this.anchorDistance
    out.z = p.z + this.pull.z * this.anchorDistance
    return out
  }

  /**
   * The stuck vehicle's own controls while it is being pulled: it drives with the cord, the
   * way a stuck driver guns the engine when a friend takes up the slack. Otherwise nothing.
   */
  assist(input: InputState): void {
    input.x = 0; input.z = 0; input.w = 0; input.brakes = false; input.fire = false
    if (this.phase !== 'tow') { input.y = 0; return }
    const q = this.stuck.body.rotation()
    const fx = -2 * (q.x * q.z + q.w * q.y)
    const fz = -(1 - 2 * (q.x * q.x + q.y * q.y))
    const s = this.stuck.body.translation(), r = this.rescuer.body.translation()
    const towards = fx * this.deltaX(s.x, r.x) + fz * this.deltaZ(s.z, r.z)
    input.y = towards >= 0 ? 1 : -1
  }

  /** One physics step. Writes the rescuer's controls into `input`. */
  step(dt: number, input: InputState): TowPhase {
    if (this.finished) return this.phase
    if (!Number.isFinite(dt) || dt < 0) dt = 0
    this.elapsed += dt
    this.inPhase += dt
    if (
      !this.rescuer.body.isValid() ||
      !this.stuck.body.isValid() ||
      this.rescuer.zorbed ||
      this.stuck.zorbed ||
      (this.stuck.teleportSeq ?? 0) !== this.stuckTeleportSeq ||
      (this.rescuer.teleportSeq ?? 0) !== this.rescuerTeleportSeq
    ) {
      this.gear.release(this.stuck)
      return this.set('failed')
    }
    // Freed on its own (it self-righted, or another rescuer did it): stand down.
    const here = this.rescuer.body.translation()
    const stuckPos = this.stuck.body.translation()
    if (
      !Number.isFinite(here.x) || !Number.isFinite(here.y) || !Number.isFinite(here.z) ||
      !Number.isFinite(stuckPos.x) || !Number.isFinite(stuckPos.y) || !Number.isFinite(stuckPos.z)
    ) {
      this.gear.release(this.stuck)
      return this.set('failed')
    }
    if (this.phase !== 'tow' && this.phase !== 'ease' && this.free(dt)) { this.gear.release(this.stuck); return this.set('done') }
    switch (this.phase) {
      case 'approach': {
        const a = this.anchorInto(this.anchorPt)
        const adx = this.deltaX(here.x, a.x), adz = this.deltaZ(here.z, a.z)
        a.x = here.x + adx; a.z = here.z + adz
        const dSq = adx * adx + adz * adz
        // Far off, the planner's route (it sees cliffs and seas, not narrow notches); close in,
        // a straight drive if the ground on the way is level and dry, or round by the nearest
        // waypoint whose legs both are. Re-chosen once a second.
        this.waypointTime -= dt
        if (this.waypointTime <= 0) { this.waypointTime = 1; this.waypoint = this.chooseWay(here, a) }
        const w = this.waypoint ?? a
        const last = w === a
        this.drive(input, dt, w.x, w.z, dSq > 625 ? 10 : last ? 5 : 7, last ? 2.5 : undefined)
        if (dSq < 20.25) return this.set('brace')
        if (this.inPhase > APPROACH_S) return this.retry()
        return this.phase
      }
      case 'brace':
        this.brake(input)
        if (this.inPhase > BRACE_S) { this.gear.fire(this.stuck); return this.set('fire') }
        return this.phase
      case 'fire': {
        this.brake(input)
        if (this.gear.attachedTo(this.stuck)) {
          this.gear.reel(this.stuck)
          this.pulled = true
          this.freedFor = 0; this.checkAt = 0; this.pullUntil = 0
          const s0 = this.stuck.body.translation()
          this.checkAlong = this.deltaX(this.start.x, s0.x) * this.pull.x + this.deltaZ(this.start.z, s0.z) * this.pull.z
          return this.set('tow')
        }
        // Do not reel while the hook is still flying or anchored to a missed ground obstacle (#693).
        if (this.gear.flying()) {
          this.gear.hold(this.stuck)
        } else if (this.inPhase > 0.15) {
          return this.retry()
        }
        if (this.inPhase > HOOK_WAIT_S && !this.gear.flying()) return this.retry()
        return this.phase
      }
      case 'tow': {
        if (!this.gear.attachedTo(this.stuck)) return this.retry()
        // The grapple pulls both ends alike, so reeling all the way in would drag the rescuer
        // back into the hole. Reel while the cord is long; once it is short, hold the line
        // and let driving away take up the strain.
        const s = this.stuck.body.translation()
        const sdx = this.deltaX(here.x, s.x), sdy = s.y - here.y, sdz = this.deltaZ(here.z, s.z)
        const spanSq = sdx * sdx + sdy * sdy + sdz * sdz
        // Wheels near water: never reel. The grapple pulls the rescuer as hard as the stuck one,
        // and a buggy dragged into the shallows helps nobody. Hold the line and drive instead.
        let doReel = spanSq > MIN_SPAN * MIN_SPAN
        if (doReel && this.rescuer.kind !== 'hovercraft' && this.rescuer.kind !== 'jet') {
          const invSpan = 1 / Math.sqrt(spanSq)
          const towardX = sdx * invSpan, towardZ = sdz * invSpan
          if (this.wet(here.x, here.z) || this.wet(here.x + towardX * 5, here.z + towardZ * 5)) doReel = false
        }
        if (doReel) this.gear.reel(this.stuck); else this.gear.hold(this.stuck)
        const a = this.anchorInto(this.anchorPt)
        a.x = here.x + this.deltaX(here.x, a.x); a.z = here.z + this.deltaZ(here.z, a.z)
        if (this.rescuer.kind === 'hovercraft') this.drive(input, dt, a.x + this.pull.x * 40, a.z + this.pull.z * 40, 24, undefined, true)
        else this.drive(input, dt, a.x + this.pull.x * 30, a.z + this.pull.z * 30, 6)
        if (this.options.kind === 'flipped') this.rightingTorque(dt)
        if (this.free(dt)) { this.gear.release(this.stuck); return this.set('ease') }
        // Keep pulling while it is coming: every few seconds of real progress along the pull
        // line buys another pull, up to a ceiling. A slow drag out of deep water is not a failure.
        const along = this.deltaX(this.start.x, s.x) * this.pull.x + this.deltaZ(this.start.z, s.z) * this.pull.z
        if (this.inPhase - this.checkAt > PROGRESS_S) {
          if (along - this.checkAlong > PROGRESS_M && this.inPhase < PULL_MAX_S) this.pullUntil = this.inPhase + PULL_S
          this.checkAt = this.inPhase; this.checkAlong = along
        }
        if (this.options.partnerComing?.() && this.inPhase < PULL_MAX_S) this.pullUntil = Math.max(this.pullUntil, this.inPhase + 1)
        if (this.inPhase > Math.max(PULL_S, this.pullUntil)) return this.retry()
        return this.phase
      }
      case 'ease':
        this.brake(input)
        return this.inPhase > EASE_S ? this.set('done') : this.phase
    }
    return this.phase
  }

  /** The next point to drive to on the way to the anchor `a`. */
  private chooseWay(here: { x: number; z: number }, a: NavPoint): NavPoint {
    const adx = a.x - here.x, adz = a.z - here.z
    const nav = this.options.navigator
    if (nav && adx * adx + adz * adz > 1600) {
      if (!this.route) {
        this.planning ??= planRoute(nav, here, a, this.pilot.profile)
        const result = this.planning.next()
        if (!result.done) return a
        this.planning = null
        this.route = result.value?.points ?? []
        this.routeIdx = 0
      }
      while (this.route.length - this.routeIdx > 1) {
        const pt = this.route[this.routeIdx]
        const rx = this.deltaX(here.x, pt.x), rz = this.deltaZ(here.z, pt.z)
        if (rx * rx + rz * rz >= 100) break
        this.routeIdx++
      }
      if (this.route.length - this.routeIdx > 1) {
        const pt = this.route[this.routeIdx]
        this.routePt.x = here.x + this.deltaX(here.x, pt.x)
        this.routePt.z = here.z + this.deltaZ(here.z, pt.z)
        this.routePt.y = pt.y
        return this.routePt
      }
    }
    if (this.clear(here, a)) return a
    const s = this.stuck.body.translation()
    const sx = here.x + this.deltaX(here.x, s.x), sz = here.z + this.deltaZ(here.z, s.z)
    let hasBest = false, cost = Infinity
    const cand = this.candPt
    for (let ri = 0; ri < CHOOSE_REACHES.length; ri++) {
      const reach = CHOOSE_REACHES[ri]
      for (let k = 0; k < 8; k++) {
        const wx = sx + RING8_COS[k] * reach, wz = sz + RING8_SIN[k] * reach
        const dx1 = wx - here.x, dz1 = wz - here.z, dx2 = a.x - wx, dz2 = a.z - wz
        const c = Math.sqrt(dx1 * dx1 + dz1 * dz1) + Math.sqrt(dx2 * dx2 + dz2 * dz2)
        if (c < cost && this.level(wx, wz)) {
          cand.x = wx; cand.z = wz
          if (this.clear(here, cand) && this.clear(cand, a)) {
            cost = c; this.bestPt.x = wx; this.bestPt.z = wz; hasBest = true
          }
        }
      }
    }
    return hasBest ? this.bestPt : a
  }

  private wet(x: number, z: number): boolean {
    const liquid = this.terrain.liquidHeightAt?.(x, z)
    return liquid != null && Number.isFinite(liquid) && this.terrain.heightAt(x, z) < liquid + 0.3
  }

  /** The straight drive from a to b crosses only level, dry ground. */
  private clear(a: { x: number; z: number }, b: { x: number; z: number }): boolean {
    const dx = b.x - a.x, dz = b.z - a.z
    const n = Math.ceil(Math.sqrt(dx * dx + dz * dz) * (1 / 1.5))
    const invN = 1 / n
    for (let i = 1; i < n; i++) {
      const f = i * invN
      const x = a.x + dx * f, z = a.z + dz * f
      const liquid = this.terrain.liquidHeightAt?.(x, z)
      if (liquid != null && Number.isFinite(liquid) && this.terrain.heightAt(x, z) < liquid + 0.3) return false
      if (this.terrain.normalAt(x, z, this.up).y < 0.85) return false
    }
    return true
  }

  /** Level, dry ground a vehicle can stand on, sampled around (x, z). */
  private level(x: number, z: number): boolean {
    for (let i = 0; i < 5; i++) {
      const sx = x + (i === 1 ? 3 : i === 2 ? -3 : 0)
      const sz = z + (i === 3 ? 3 : i === 4 ? -3 : 0)
      const liquid = this.terrain.liquidHeightAt?.(sx, sz)
      if (liquid != null && Number.isFinite(liquid) && this.terrain.heightAt(sx, sz) < liquid + 0.3) return false
      if (this.terrain.normalAt(sx, sz, this.up).y < 0.9) return false
    }
    return true
  }

  /**
   * The farthest point on the pull line, no farther than `want` metres, from which the stuck
   * vehicle's roof can be seen over the ground between: a hook fired from behind the lip of a
   * deep trench only finds the lip. Liquid does not block sight. Once per attempt.
   */
  private inSight(want: number): number {
    const s = this.stuck.body.translation()
    const roof = s.y + HITCH_UP
    const inv12 = 1 / 12
    for (let d = want; d >= SIGHT_MIN; d -= 1) {
      const ax = s.x + this.pull.x * d, az = s.z + this.pull.z * d
      const ay = this.terrain.heightAt(ax, az) + 1.6
      const dsx = s.x - ax, dsz = s.z - az, dsy = roof - ay
      let clear = true
      for (let i = 1; i < 12; i++) {
        const f = i * inv12
        if (ay + dsy * f < this.terrain.heightAt(ax + dsx * f, az + dsz * f) + 0.15) { clear = false; break }
      }
      if (clear) return d
    }
    return want
  }

  /** Give up cleanly from outside (rescue cancelled, setting turned off). */
  abort(): void {
    if (this.finished) return
    this.gear.release(this.stuck)
    this.set('failed')
  }

  /** Free: upright, out of any liquid, and moved off the spot (or, flipped, simply upright). */
  private free(dt: number): boolean {
    const p = this.stuck.body.translation()
    const rot = this.stuck.body.rotation()
    // Y component of (0, 1, 0) rotated by unit quaternion rot is 1 - 2 * (x^2 + z^2).
    const upY = 1 - 2 * (rot.x * rot.x + rot.z * rot.z)
    const liquid = this.terrain.liquidHeightAt?.(p.x, p.z)
    // Free of the water once it is shallower than 30 cm: a vehicle can drive out of that itself.
    const wet = liquid != null && Number.isFinite(liquid) && this.terrain.heightAt(p.x, p.z) < liquid - 0.3
    const mdx = this.deltaX(this.start.x, p.x), mdz = this.deltaZ(this.start.z, p.z)
    const ok = upY > 0.75 && !wet && (this.options.kind === 'flipped' ? true : mdx * mdx + mdz * mdz > 12.25)
    this.freedFor = ok ? this.freedFor + dt : 0
    return this.freedFor > 0.5
  }

  /** Try again from a different angle, or give up after the last try. */
  private retry(): TowPhase {
    this.gear.release(this.stuck)
    if (this.attempt >= this.maxAttempts) return this.set('failed')
    this.attempt++
    this.inPhase = 0
    this.planning?.return(null)
    this.planning = null
    this.route = null
    this.routeIdx = 0
    this.waypointTime = 0
    // A different idea each time: swing the pull line by 35 degrees, alternating sides, and
    // stand closer in for a steeper line over a lip, then farther out on a longer one.
    this.anchorDistance = this.baseDistance + (this.attempt % 2 ? 6 : -3)
    const angle = (this.attempt % 2 ? -1 : 1) * 0.61
    const c = Math.cos(angle), s = Math.sin(angle)
    this.pull = { x: this.pull.x * c - this.pull.z * s, z: this.pull.x * s + this.pull.z * c }
    this.anchorDistance = this.inSight(this.anchorDistance)
    return this.set('approach')
  }

  /**
   * The pull of a hook on the upper side of a capsized hull, not the centre: torque = hitch
   * offset x pull. Only the turning part is added; the cord's own pull at the centre is already
   * applied by the grapple. Applied by whoever owns the stuck vehicle's body (the host, for a
   * bot), and stops once upright (`uy >= 0.75`) so the vehicle settles onto its wheels.
   */
  private rightingTorque(dt: number): void {
    if (!(dt > 0) || !Number.isFinite(dt)) return
    const q = this.stuck.body.rotation()
    const uy = 1 - 2 * (q.x * q.x + q.z * q.z)
    if (uy >= 0.75) return
    const s = this.stuck.body.translation(), r = this.rescuer.body.translation()
    let dx = this.deltaX(s.x, r.x), dy = r.y - s.y, dz = this.deltaZ(s.z, r.z)
    const lenSq = dx * dx + dy * dy + dz * dz
    if (!Number.isFinite(lenSq) || lenSq <= 0) return
    const invLen = 1 / Math.sqrt(lenSq)
    dx *= invLen; dy *= invLen; dz *= invLen
    // Roughly the grapple's own pull on this body: two g, shared with the rescuer.
    // Hitch offset sits at the top of the capsized hull (+Y world, opposite ground contact) so
    // torque = (0, HITCH_UP, 0) x d rolls the top toward the rescuer with ground friction.
    const forceDt = this.stuck.body.mass() * 19.62 * dt
    if (!Number.isFinite(forceDt)) return
    const imp = this.torqueOut
    imp.x = HITCH_UP * dz * forceDt
    imp.y = 0
    imp.z = -HITCH_UP * dx * forceDt
    this.stuck.body.applyTorqueImpulse(imp, true)
  }

  private drive(input: InputState, dt: number, x: number, z: number, speed: number, stopWithin?: number, noReverse?: boolean): void {
    this.goal.x = x; this.goal.z = z; this.goal.speed = speed; this.goal.stopWithin = stopWithin
    this.goal.noReverse = noReverse; this.goal.altitude = this.rescuer.kind === 'jet' ? 4 : undefined
    this.pilot.drive(this.goal, input, dt)
  }

  private brake(input: InputState): void {
    input.x = 0; input.y = 0; input.z = 0; input.w = 0; input.brakes = true; input.fire = false
    if (this.rescuer.kind === 'jet') {
      const p = this.rescuer.body.translation()
      this.goal.x = p.x; this.goal.z = p.z; this.goal.speed = 0; this.goal.altitude = 4; this.goal.stopWithin = 1
      this.pilot.drive(this.goal, input, 0.02)
    }
  }

  private set(phase: TowPhase): TowPhase {
    if (phase !== this.phase) {
      this.phase = phase
      this.inPhase = 0
      this.options.onPhase?.(phase, this.attempt)
    }
    return phase
  }
}
