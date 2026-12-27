/**
 * Zero-allocation local wildlife etiquette and personal-space steering for bots (#795).
 *
 * Guarantees every bot (across Explore, Duckling Follow, Roam, Daydream, Tag, and King of the Hill)
 * steers wide around native land/shore wildlife starting ~15 m away, moderates speed strictly below
 * 3.5 m/s within 10 m (so bots never trigger fast-vehicle step-aside at 5 m/s, 7 m or the tight
 * contact shield), yields before entering the hard safety halo (>= 5.0 m for deer, >= 3.0 m for
 * small animals), and gently backs off if ever spawned or pushed too close, without hardcoding any
 * species names.
 */
import { nearestImage } from '../../../shared/wrap'
import type { Vehicle } from '../../vehicles/Vehicle'
import { defaultWildlifeBuffer, forEachWildlifeNear, WILDLIFE_VERTICAL_BAND } from '../../world/wildlifeRegistry'

/** Candidate wide swerve angles (radians) tried when routing around a herd or animal. */
export const WILDLIFE_SWERVES = [0, 0.35, -0.35, 0.7, -0.7, 1.05, -1.05, 1.4, -1.4, 1.85, -1.85, 2.3, -2.3] as const
export const WILDLIFE_SWERVE_COS = WILDLIFE_SWERVES.map(a => Math.cos(a))
export const WILDLIFE_SWERVE_SIN = WILDLIFE_SWERVES.map(a => Math.sin(a))

/** Gentle speed ceiling (m/s) held anywhere inside `WILDLIFE_GENTLE_RING` (10 m). */
export const WILDLIFE_GENTLE_SPEED = 2.4
/** Distance (metres) inside which bots always stay below 3.5 m/s so wildlife stays calm. */
export const WILDLIFE_GENTLE_RING = 11.5
/** Preferred lateral clearance (metres) when open ground allows bypassing the slow gentle ring (#1346). */
export const WILDLIFE_PASS_RING = WILDLIFE_GENTLE_RING + 1.0

/** Extra lateral envelope (metres) added on top of an animal's hard safety halo for sweeping clear. */
export function wildlifeVehiclePad(kind: Vehicle['kind']): number {
  if (kind === 'hovercraft') return 3.4
  if (kind === 'buggy' || kind === 'buggy-syn3h') return 2.6
  if (kind === 'jet' || kind === 'rey') return 2.8
  return 2.9
}

/** Extra braking cushion outside the hard safety halo so vehicle inertia stops cleanly outside. */
export function wildlifeBrakePad(kind: Vehicle['kind']): number {
  return kind === 'hovercraft' ? 2.0 : 0.75
}

interface WildlifeSlot {
  px: number
  pz: number
  /** Animal physical radius. */
  bodyR: number
  /** Hard personal-space halo (center-to-center minimum stand-off: >= 5.0 m deer, >= 3.0 m small). */
  buf: number
  /** Swept steering corridor avoidance radius (`buf + vehiclePad`). */
  steerR: number
  /** Current flat distance from vehicle center to animal center. */
  dist: number
}

export interface WildlifeGuardResult {
  /** True when any animal sits inside the outer caution envelope (~18 m). */
  near: boolean
  /** True when the bot must yield / hold brakes so it does not encroach on an animal's halo. */
  yielding: boolean
  /** True when the bot is already inside the hard safety halo and should gently back off. */
  intruding: boolean
  /** Maximum safe forward speed (m/s) (`Infinity` when unconstrained). */
  speedLimit: number
  /** Unit vector pointing directly away from the nearest encroaching animal. */
  awayX: number
  awayZ: number
  /** Signed distance into the nearest hard safety halo (`dist - buf`; negative means inside). */
  nearestMargin: number
}

/**
 * Reusable zero-allocation buffer populated once per steering step via `forEachWildlifeNear`.
 */
export class WildlifeAvoidBuffer {
  count = 0
  private readonly pool: WildlifeSlot[] = []
  private refX = 0
  private refY = 0
  private refZ = 0
  private wrapSize: number | undefined
  private pad = 2.6
  private readonly guardOut: WildlifeGuardResult = {
    near: false,
    yielding: false,
    intruding: false,
    speedLimit: Infinity,
    awayX: 0,
    awayZ: 0,
    nearestMargin: Infinity,
  }

  private readonly visit = (
    x: number,
    y: number,
    z: number,
    radius: number,
    buffer?: number,
    id?: string,
  ): void => {
    // A skimmer can escort a car without steering or braking it. The two Mars
    // residents still count for line of sight and for a parked visitor.
    if (id === 'dust-skimmer' || id === 'rust-tumbler') return
    const dy = y - this.refY
    if (dy < -WILDLIFE_VERTICAL_BAND || dy > WILDLIFE_VERTICAL_BAND) return
    const wx = this.wrapSize ? nearestImage(x, this.refX, this.wrapSize) : x
    const wz = this.wrapSize ? nearestImage(z, this.refZ, this.wrapSize) : z
    const px = wx - this.refX
    const pz = wz - this.refZ
    const dist = Math.sqrt(px * px + pz * pz)
    const buf = buffer != null && buffer > 0 ? buffer : defaultWildlifeBuffer(radius)
    const steerR = buf + this.pad
    const idx = this.count++
    let slot = this.pool[idx]
    if (!slot) {
      slot = { px, pz, bodyR: radius, buf, steerR, dist }
      this.pool[idx] = slot
    } else {
      slot.px = px
      slot.pz = pz
      slot.bodyR = radius
      slot.buf = buf
      slot.steerR = steerR
      slot.dist = dist
    }
  }

  /** Populate relative offsets of all native wildlife within `queryRadius` metres. Zero allocations. */
  collect(
    hereX: number,
    hereY: number,
    hereZ: number,
    queryRadius: number,
    vehiclePad: number,
    wrapSize?: number,
  ): number {
    this.count = 0
    this.refX = hereX
    this.refY = hereY
    this.refZ = hereZ
    this.pad = vehiclePad
    this.wrapSize = wrapSize
    forEachWildlifeNear(hereX, hereZ, queryRadius, this.visit, wrapSize)
    return this.count
  }

  /** True if any collected animal lies within `dist` metres of the vehicle center. */
  hasWithin(dist: number): boolean {
    const n = this.count
    for (let i = 0; i < n; i++) {
      if (this.pool[i].dist <= dist) return true
    }
    return false
  }

  /**
   * Distance along unit ray `(ux, uz)` to the first animal's steering bubble out to `length`, or
   * `Infinity` when the corridor is clear. Pass `wide = true` to prefer bypassing outside
   * `WILDLIFE_PASS_RING` (`12.5 m`) so cruising vehicles do not clip the slow `WILDLIFE_GENTLE_RING`
   * when open ground allows a wide arc (#1346). Headings pointing cleanly away from an animal we
   * are already near are accepted so the bot can always arc smoothly outward.
   */
  firstHit(ux: number, uz: number, length: number, wide = false): number {
    const n = this.count
    if (n === 0) return Infinity
    let best = Infinity
    for (let i = 0; i < n; i++) {
      const { px, pz, steerR, dist } = this.pool[i]
      const r = wide && WILDLIFE_PASS_RING > steerR ? WILDLIFE_PASS_RING : steerR
      const along = px * ux + pz * uz
      // Moving cleanly away from this animal is always allowed.
      if (along <= 0) continue
      if (along > length + r) continue
      const perp = px * uz - pz * ux
      const absPerp = perp < 0 ? -perp : perp
      if (absPerp >= r) continue
      if (dist <= r) {
        // Already inside the steering halo: reject any ray that brings us closer.
        if (along > 0.05) return 0
        continue
      }
      const chord = Math.sqrt(r * r - perp * perp)
      const hit = along - chord
      if (hit > length) continue
      const clamped = hit > 0 ? hit : 0
      if (clamped < best) best = clamped
    }
    return best
  }

  /**
   * Turn-in arc check matching `SolidAvoidBuffer.arcHit`, checking both the candidate straight
   * corridor and the turn-in midpoint chord over the first ~9 m so vehicles with a finite turning
   * radius never cut a corner across an animal's personal space.
   */
  arcHit(fx: number, fz: number, ux: number, uz: number, length: number, wide = false): number {
    let best = this.firstHit(ux, uz, length, wide)
    const dot = fx * ux + fz * uz
    if (dot < 0.97 && dot > -0.35) {
      const mx = fx * 0.45 + ux * 0.55
      const mz = fz * 0.45 + uz * 0.55
      const mLen = Math.sqrt(mx * mx + mz * mz)
      if (mLen > 0.1) {
        const inv = 1 / mLen
        const turnCheck = length < 9 ? length : 9
        const midHit = this.firstHit(mx * inv, mz * inv, turnCheck, wide)
        if (midHit < best) best = midHit
      }
    }
    return best
  }

  /** True if point `(dx, dz)` relative to `(refX, refZ)` sits inside any animal's hard safety halo. */
  pointInsideProtected(dx: number, dz: number, extraMargin = 0): boolean {
    const n = this.count
    for (let i = 0; i < n; i++) {
      const s = this.pool[i]
      const rx = dx - s.px
      const rz = dz - s.pz
      const r = s.buf + extraMargin
      if (rx * rx + rz * rz < r * r) return true
    }
    return false
  }

  /**
   * Evaluate the personal-space safety envelope against current heading `(fx, fz)` and vehicle
   * velocity `(vx, vz)`. Returns a reused scratch object (zero allocations).
   */
  evaluateGuard(
    fx: number,
    fz: number,
    vx: number,
    vz: number,
    brakePad: number,
  ): WildlifeGuardResult {
    const out = this.guardOut
    out.near = false
    out.yielding = false
    out.intruding = false
    out.speedLimit = Infinity
    out.awayX = 0
    out.awayZ = 0
    out.nearestMargin = Infinity

    const n = this.count
    if (n === 0) return out

    let sumAwayX = 0
    let sumAwayZ = 0
    let awayWeight = 0

    for (let i = 0; i < n; i++) {
      const { px, pz, buf, dist } = this.pool[i]
      const margin = dist - buf
      if (margin < out.nearestMargin) out.nearestMargin = margin
      const cautionOuter = Math.max(20.0, buf + 12.0 + brakePad)
      if (dist >= cautionOuter) continue
      out.near = true

      const invD = dist > 1e-4 ? 1 / dist : 0
      const toX = invD > 0 ? px * invD : fx
      const toZ = invD > 0 ? pz * invD : fz
      const headingInto = fx * toX + fz * toZ
      const closing = vx * toX + vz * toZ
      const stopLine = buf + brakePad

      // Guarantee speed < 3.5 m/s anywhere within 10 m (so bots never trigger fast-vehicle
      // step-aside at 5 m/s, 7 m or the tight Zorb contact shield), ramping down smoothly from
      // ~19 m out whenever closing or approaching.
      if (dist <= WILDLIFE_GENTLE_RING) {
        let cap = WILDLIFE_GENTLE_SPEED
        if (headingInto > 0.1 || closing > 0.25) {
          const remain = dist - stopLine
          const stopCap = remain <= 0 ? 0 : remain * 0.72
          if (stopCap < cap) cap = stopCap
        }
        if (cap < out.speedLimit) out.speedLimit = cap
      } else if (headingInto > 0.08 || closing > 0.25) {
        // Smooth braking runway outside 11.5 m when either heading or velocity actually aims into
        // the gentle ring, so high-speed bots enter the 10 m ring already < 3.5 m/s while vehicles
        // already bypassing cleanly outside 11.5 m keep cruising pace (#1346).
        const perpHeading = Math.abs(px * fz - pz * fx)
        const spd = Math.sqrt(vx * vx + vz * vz)
        const perpVel = spd > 0.5 ? Math.abs(px * vz - pz * vx) / spd : perpHeading
        if (perpHeading < WILDLIFE_GENTLE_RING || perpVel < WILDLIFE_GENTLE_RING) {
          const cap = WILDLIFE_GENTLE_SPEED + (dist - WILDLIFE_GENTLE_RING) * 0.9
          if (cap < out.speedLimit) out.speedLimit = cap
        }
      }

      if (dist <= stopLine && (headingInto > 0.05 || closing > 0.15)) {
        out.yielding = true
        out.speedLimit = 0
      }

      if (dist < buf) {
        out.intruding = true
        out.yielding = true
        out.speedLimit = 0
      }

      if (dist < stopLine + 2.0) {
        const w = 1 / Math.max(0.5, dist)
        sumAwayX -= toX * w
        sumAwayZ -= toZ * w
        awayWeight += w
      }
    }

    if (awayWeight > 0) {
      const len = Math.sqrt(sumAwayX * sumAwayX + sumAwayZ * sumAwayZ)
      if (len > 1e-4) {
        out.awayX = sumAwayX / len
        out.awayZ = sumAwayZ / len
      } else {
        out.awayX = -fx
        out.awayZ = -fz
      }
    }
    return out
  }
}
