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
  /** Damping as a share of critical. */
  damping: number
  /** Past the bump stop the spring is this many times stiffer. */
  bumpStiffness: number
  /** The most one wheel carries from its spring, as a multiple of its share of the weight. */
  loadMax: number
  /** Reference gravity the spring is rated for, m/s^2. */
  g0: number
  /** How far past the bump stop the hard stop begins, as a share of the tyre's radius (its sidewall's give). */
  sidewall: number
  /** The most the hard stop pushes, as a multiple of the wheel's share of the weight at g0. */
  hardMax: number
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
 */
export function suspensionLoad(squeeze: number, travel: number, vN: number, rates: SpringRates, share: number, radius: number, dt: number, tune: SuspensionTune = DEFAULT_SUSPENSION): number {
  const { spring, damper } = rates
  const sprung = spring * Math.min(squeeze, travel) + spring * tune.bumpStiffness * Math.max(0, squeeze - travel) - damper * vN
  let load = Math.max(0, Math.min(sprung, share * tune.g0 * tune.loadMax))
  const hardAt = travel + tune.sidewall * radius
  if (squeeze > hardAt && vN < 0 && dt > 0) {
    // The hard stop: take away the closing speed in one step, and no more.
    load = Math.max(load, Math.min(share * -vN / dt + share * tune.g0, share * tune.g0 * tune.hardMax))
  }
  return Number.isFinite(load) ? load : 0
}

/** A compression spring with a progressive stop and separate rebound damping, as used by Buggy. */
export function progressiveSuspensionLoad(
  spring: number, damper: number, rebound: number, bumpCompression: number, bumpSpring: number, bumpDamping: number,
): number {
  if (damper < 0) damper *= rebound
  if (bumpCompression > 0) {
    const x = bumpCompression
    spring += bumpSpring * (x < 1 ? x * x : 2 * x - 1)
    damper *= 1 + bumpDamping * Math.min(1, x)
  }
  return Math.max(0, damper + spring)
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
