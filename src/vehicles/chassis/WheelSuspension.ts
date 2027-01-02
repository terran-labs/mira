/**
 * Wheel suspension for ray-wheeled vehicles (issue 451, extracted from the Omega for every truck
 * that stands on rays: the Omega now, the Cyber next).
 *
 * Three jobs, all pure numbers so the tests hold them without a physics world:
 *
 *   Contact   A large tyre is not a line. `tyreProbe` lays several rays under the tyre's own
 *             circle (centre, fore and aft, and for wide tyres either shoulder), each cast from
 *             the hub at the bump stop. A ray at `dz` from the hub meets the tyre's tread
 *             `depth = sqrt(R^2 - dz^2)` below it, so each hit is turned into the distance the
 *             centre ray would have read (`dist - depth + R`) and the nearest wins. A ridge under
 *             the front of a 1.36 m Behemoth tyre now holds the wheel up where one centre ray saw
 *             the valley beyond it and let the tyre sink into the rock.
 *   Spring    A linear spring over the travel, BUMP_STIFFNESS times stiffer past the bump stop,
 *             and a damper, capped at LOAD_MAX times the wheel's share of the weight: a hard
 *             landing is not a launch. Past the bump stop plus a sidewall's give, a hard stop
 *             cancels the closing speed outright (capped at HARD_MAX), so a tyre never passes
 *             through the ground whatever the landing. It only takes speed away: it never
 *             adds rebound.
 *   Clearance `fenderHubCap` is the highest the hub may ride in the body before the tyre's top
 *             meets the arch over it. The effective bump stop is the lower of the two, for the
 *             physics and the drawn wheel alike, so a big tyre or a low world never punches a
 *             wheel up through its fender.
 *
 * Gravity: the spring is rated for a reference gravity (standard, 9.81). With `preload` 0 a truck
 * rides higher on a light world, as it always has; with `preload` 1 the spring is rated for the
 * world it is on, so its stance is the same on Mars (3.71) as on Earth. Values between blend.
 */

/** A suspension's tuning: how hard it is damped and where its stops are. */
export interface SuspensionTune {
  /** Compression damping as a share of critical (and rebound damping when `reboundDamping` is omitted). */
  damping: number
  /** Optional separate rebound damping as a share of critical (defaults to `damping`; #688). */
  reboundDamping?: number
  /** Past the bump stop the spring is this many times stiffer. */
  bumpStiffness: number
  /** Optional progressive hydraulic bump-stop velocity dissipation factor (0 = pure elastic bump spring; #688). */
  bumpDamping?: number
  /** The most one wheel carries from its spring, as a multiple of its share of the weight. */
  loadMax: number
  /** Reference gravity the spring is rated for, m/s^2. */
  g0: number
  /** How far past the bump stop the hard stop begins, as a share of the tyre's radius (its sidewall's give). */
  sidewall: number
  /** The most the hard stop pushes, as a multiple of the wheel's share of the weight at g0. */
  hardMax: number
  /** Optional non-bouncing hard-stop penetration recovery rate (1/s; 0 = velocity arrest only, #2150). */
  hardRecover?: number
  /** Optional cap on upward recovery velocity from hard-stop penetration (m/s, default 2.5; #2150). */
  hardRecoverCap?: number
}

export const DEFAULT_SUSPENSION: Readonly<SuspensionTune> = {
  damping: 0.55,
  bumpStiffness: 4,
  loadMax: 6,
  g0: 9.81,
  sidewall: 0.15,
  hardMax: 40,
}

export interface SpringRates { spring: number; damper: number }

/**
 * The spring and damper rates for a wheel carrying `share` of the mass over `travel` metres,
 * sitting at half travel under the rated gravity. `preload` 0 rates it for `tune.g0`, 1 for the
 * world's `gravity` (floored at a tenth of g0 so a weightless world keeps a spring).
 */
export function springRates(share: number, travel: number, gravity: number, tune: SuspensionTune = DEFAULT_SUSPENSION, preload = 0, out: SpringRates = { spring: 0, damper: 0 }): SpringRates {
  const p = Math.max(0, Math.min(1, Number.isFinite(preload) ? preload : 0))
  const g = Math.max(tune.g0 * 0.1, Number.isFinite(gravity) ? gravity : tune.g0)
  const rated = tune.g0 + (g - tune.g0) * p
  const spring = share * rated / Math.max(1e-3, travel / 2)
  out.spring = spring
  out.damper = 2 * tune.damping * Math.sqrt(spring * share)
  return out
}

/**
 * The load a wheel's suspension carries this step, in force units (mass units times m/s^2).
 *   squeeze  how far the hub is pushed up from full droop, metres (travel - (dist - radius))
 *   vN       the contact's speed along the ground's normal, m/s (negative closing)
 *   radius   the tyre's radius, for the sidewall's give before the hard stop
 * Never negative: a spring pushes, it does not pull a wheel down onto the ground.
 * Supports optional asymmetric compression/rebound damping (`tune.reboundDamping`) and
 * progressive hydraulic bump-stop energy dissipation (`tune.bumpDamping`) while staying
 * bit-for-bit identical when omitted (#688).
 */
export function suspensionLoad(squeeze: number, travel: number, vN: number, rates: SpringRates, share: number, radius: number, dt: number, tune: SuspensionTune = DEFAULT_SUSPENSION): number {
  const { spring, damper } = rates
  const hasAsymRebound = tune.reboundDamping !== undefined && tune.damping > 1e-6
  const reboundScale = hasAsymRebound ? Math.max(0, tune.reboundDamping! / tune.damping) : 1
  const bumpDepth = Math.max(0, squeeze - travel)
  const bumpDamp = tune.bumpDamping !== undefined && tune.bumpDamping > 0 ? tune.bumpDamping : 0
  let springTerm = spring * Math.min(squeeze, travel) + spring * tune.bumpStiffness * bumpDepth
  let dampTerm = vN > 0 && hasAsymRebound ? -damper * reboundScale * vN : -damper * vN
  if (bumpDepth > 0 && bumpDamp > 0) {
    const bumpSpan = Math.max(0.05, tune.sidewall * Math.max(0.1, radius))
    const u = Math.min(1, bumpDepth / bumpSpan)
    if (vN < 0) {
      // Progressive hydraulic bump-stop compression arrest, stability-capped so it dissipates
      // closing velocity cleanly instead of numerically bouncing the chassis back upward.
      const hydComp = damper * bumpDamp * u * u * -vN
      dampTerm += hydComp
      if (share > 0 && dt > 0) {
        dampTerm = Math.min(dampTerm, 0.85 * share * (-vN) / dt)
      }
    } else if (vN > 0) {
      // Hydraulic bump-stop rebound bleed absorbs stored bump-spring recoil cleanly.
      const hydReb = damper * reboundScale * bumpDamp * 0.6 * u * vN
      dampTerm -= hydReb
      if (share > 0 && dt > 0) {
        dampTerm = Math.max(dampTerm, -0.85 * share * vN / dt)
      }
    }
    springTerm = Math.min(springTerm, share * tune.g0 * tune.loadMax)
  }
  const sprung = springTerm + dampTerm
  let load = Math.max(0, Math.min(sprung, share * tune.g0 * tune.loadMax))
  const hardAt = travel + tune.sidewall * radius
  const recoverRate = tune.hardRecover !== undefined && tune.hardRecover > 0 ? tune.hardRecover : 0
  if (dt > 0 && (squeeze > hardAt || (recoverRate > 0 && vN < 0 && squeeze - vN * dt > hardAt))) {
    const recoverCap = tune.hardRecoverCap !== undefined && tune.hardRecoverCap > 0 ? tune.hardRecoverCap : 2.5
    // Predictive C0-continuous velocity target: while approaching hardAt within one step, decelerate
    // just enough to reach hardAt instead of tunnelling past the bump stop; once past hardAt, arrest
    // closing speed and gently push out penetration without exceeding recoverCap (zero pogo rebound).
    const vTarget = squeeze < hardAt
      ? -(hardAt - squeeze) / dt
      : (recoverRate > 0 ? Math.min(recoverCap, (squeeze - hardAt) * recoverRate) : 0)
    if (vN < vTarget) {
      load = Math.max(load, Math.min(share * (vTarget - vN) / dt + share * tune.g0, share * tune.g0 * tune.hardMax))
    }
  }
  return Number.isFinite(load) ? load : 0
}

/** Optional Baja hydraulic shock parameters for progressiveSuspensionLoad (#688). */
export interface BajaShockOptions {
  /** Contact velocity along the shock axis, m/s (negative closing/compressing, positive extending). */
  vN?: number
  /** Wheel's share of chassis mass, for explicit-Euler compression/rebound stability capping. */
  share?: number
  /** Physics step duration, seconds. */
  dt?: number
  /** Gravity magnitude, m/s^2, for weight-referenced elastic load capping. */
  gravity?: number
  /** High-speed compression blow-off threshold (m/s): above this closing speed, bypass valving
   *  softens spike forces so sharp bumps tuck the wheel instead of vaulting the chassis. */
  blowOffSpeed?: number
  /** Hydraulic bump-stop rebound bleed share (damps unloading out of deep bump-stop compression). */
  bumpRebound?: number
  /** Maximum elastic spring + bump-stop load as a multiple of wheel weight. */
  loadMax?: number
}

/**
 * A compression spring with a progressive hydraulic bump-stop and asymmetric rebound damping,
 * as used by Buggy (and Jet oleo gear without `opts`). When `opts` is provided (#688), applies
 * Baja internal-bypass compression blow-off, progressive hydraulic bump-stop energy dissipation
 * on both compression and rebound, elastic load capping, and explicit-Euler velocity arrest
 * clamping so high drops plant cleanly without pogo rebound.
 */
export function progressiveSuspensionLoad(
  spring: number, damper: number, rebound: number, bumpCompression: number, bumpSpring: number, bumpDamping: number,
  opts?: BajaShockOptions,
): number {
  if (!opts) {
    if (damper < 0) damper *= rebound
    if (bumpCompression > 0) {
      const x = bumpCompression
      spring += bumpSpring * (x < 1 ? x * x : 2 * x - 1)
      damper *= 1 + bumpDamping * Math.min(1, x)
    }
    return Math.max(0, damper + spring)
  }
  let s = Number.isFinite(spring) ? spring : 0
  let d = Number.isFinite(damper) ? damper : 0
  const x = Number.isFinite(bumpCompression) && bumpCompression > 0 ? bumpCompression : 0
  const reb = Number.isFinite(rebound) && rebound >= 0 ? rebound : 1
  const bSpring = Number.isFinite(bumpSpring) && bumpSpring > 0 ? bumpSpring : 0
  const bDamp = Number.isFinite(bumpDamping) && bumpDamping > 0 ? bumpDamping : 0
  const vN = opts.vN !== undefined && Number.isFinite(opts.vN) ? opts.vN : 0

  // High-speed compression blow-off (Baja bypass shim stack): soak sharp washboard hits cleanly.
  const blow = opts.blowOffSpeed !== undefined && Number.isFinite(opts.blowOffSpeed) && opts.blowOffSpeed > 0 ? opts.blowOffSpeed : 0
  if (d > 0 && blow > 0 && vN < -blow) {
    const vClose = -vN
    const c = d / vClose
    d = c * (blow + (vClose - blow) * 0.45)
  }

  // Asymmetric rebound damping: firmer extension absorbs landing energy without pogo bounce.
  if (d < 0) d *= reb

  // Progressive hydraulic bump-stop zone: gentle elastic progression + strong hydraulic dissipation.
  if (x > 0) {
    s += bSpring * (x < 1 ? x * x : 2 * x - 1)
    if (bDamp > 0) {
      const xZone = Math.min(1.5, x)
      if (d > 0) {
        d *= 1 + bDamp * xZone * (0.45 + 0.55 * Math.min(1, xZone))
      } else if (d < 0) {
        const bumpReb = opts.bumpRebound !== undefined && Number.isFinite(opts.bumpRebound) && opts.bumpRebound >= 0 ? opts.bumpRebound : 0.55
        d *= 1 + bDamp * bumpReb * Math.min(1, xZone)
      }
    }
  }

  // Elastic spring load cap prevents deep bump-stop compression from catapulting the chassis.
  const share = opts.share !== undefined && Number.isFinite(opts.share) && opts.share > 0 ? opts.share : 0
  const gRef = opts.gravity !== undefined && Number.isFinite(opts.gravity) && opts.gravity > 0 ? opts.gravity : DEFAULT_SUSPENSION.g0
  const loadMax = opts.loadMax !== undefined && Number.isFinite(opts.loadMax) && opts.loadMax > 0 ? opts.loadMax : 0
  if (share > 0 && loadMax > 0) {
    s = Math.min(s, share * gRef * loadMax)
  }

  // Explicit-Euler damper stability cap: hydraulic damping can cancel up to 85% of closing or
  // opening velocity per step without ever overshooting zero and injecting synthetic bounce.
  const dt = opts.dt !== undefined && Number.isFinite(opts.dt) && opts.dt > 0 ? opts.dt : 0
  if (share > 0 && dt > 0 && opts.vN !== undefined && Number.isFinite(opts.vN)) {
    if (vN < 0 && d > 0) {
      d = Math.min(d, (0.85 * share * -vN) / dt)
    } else if (vN > 0 && d < 0) {
      d = Math.max(d, -(0.85 * share * vN) / dt)
    }
  }

  const load = Math.max(0, s + d)
  return Number.isFinite(load) ? load : 0
}

/**
 * Below full droop a wheel may hang a little further on a light spring (`extra` metres), so it
 * reaches the ground over a crest instead of hanging in the air: what a real suspension's last
 * droop does. `beyond` is how far past full droop the ground is (0 at full droop, `extra` at the
 * end of the reach). The load fades from `share` of the wheel's weight times `lightShare` to 0:
 * enough to grip and drive, never enough to lift the body.
 */
export function droopLoad(beyond: number, extra: number, share: number, g: number, lightShare = 0.08): number {
  if (!(extra > 0) || !(beyond >= 0) || beyond > extra) return 0
  return share * g * lightShare * (1 - beyond / extra)
}

/** True when the hub has passed the hard stop: for a bump in the driver's seat, and for tests. */
export function pastHardStop(squeeze: number, travel: number, radius: number, tune: SuspensionTune = DEFAULT_SUSPENSION): boolean {
  return squeeze > travel + tune.sidewall * radius
}

/**
 * The highest the hub may ride in the body's frame so the tyre's top clears the arch above it.
 *   archTop  the underside of the arch over the wheel, body frame y, metres (Infinity: no arch)
 *   radius   the tyre's radius now
 *   margin   clearance kept between the tread and the arch, metres
 */
export function fenderHubCap(archTop: number, radius: number, margin = 0.02): number {
  return Number.isFinite(archTop) ? archTop - radius - margin : Infinity
}

/** The bump stop's hub height in effect: the suspension's own, or lower if the arch demands it. */
export function effectiveBumpY(bumpY: number, archTop: number, radius: number, margin = 0.02): number {
  return Math.min(bumpY, fenderHubCap(archTop, radius, margin))
}

/** One ray under a tyre: its offset from the hub (x across, z along the body), and the tread's depth below the hub there. */
export interface TyreSample { dx: number; dz: number; depth: number }

/**
 * The rays laid under a tyre of `radius` and `width`. `rays` 1 is the centre alone (the old
 * contact); 3 adds fore and aft at 0.6 of the radius (a crest across the truck); 5 adds the two
 * shoulders under the hub, a third of the width either side (a crest along it, where one ray let
 * the inner shoulder sink into the slope); 7 adds a further fore and aft pair at 0.85. Lay it out
 * at radius 1 and multiply `dz` and `depth` by the tyre's radius at use: the live tyre size
 * setting then moves nothing but a factor.
 */
export function tyreProbe(radius: number, width: number, rays: number): TyreSample[] {
  const out: TyreSample[] = [{ dx: 0, dz: 0, depth: radius }]
  const along = (f: number) => { for (const s of [-1, 1]) out.push({ dx: 0, dz: s * f * radius, depth: radius * Math.sqrt(1 - f * f) }) }
  if (rays >= 3) along(0.6)
  if (rays >= 5) for (const s of [-1, 1]) out.push({ dx: s * width / 3, dz: 0, depth: radius })
  if (rays >= 7) along(0.85)
  return out
}

/**
 * The distance the centre ray would read for a hit `dist` along a sample's ray: the sample's
 * tread sits `depth` under the hub, the centre's sits `radius` under it.
 */
export function equivalentDistance(dist: number, sample: TyreSample, radius: number): number {
  return dist - sample.depth + radius
}

/** How far to cast a sample's ray: the travel, plus its tread's depth under the hub. */
export function sampleReach(sample: TyreSample, travel: number): number {
  return travel + sample.depth
}

/**
 * Of several hits under one tyre, the one that holds it highest: the index of the least
 * equivalent distance, or -1 if none. `dists[i]` is NaN or Infinity for a ray that hit nothing
 * (or hit a wall, which the caller filters).
 */
export function nearestContact(dists: ArrayLike<number>, probe: readonly TyreSample[], radius: number): number {
  let best = -1, bestDist = Infinity
  for (let i = 0; i < probe.length; i++) {
    const d = dists[i]
    if (!Number.isFinite(d)) continue
    const e = equivalentDistance(d, probe[i], radius)
    if (e < bestDist) { bestDist = e; best = i }
  }
  return best
}
