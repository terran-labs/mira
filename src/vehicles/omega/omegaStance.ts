/**
 * The Omega's Monster stance (issue 925; the owner's choice of 23 December 2026): what a tyre
 * size setting does to where the wheels stand.
 *
 * Up to the size a build's wheel wells hold (`fit`) nothing moves. Past it the tyre no longer goes
 * inside its arch, so the hubs step outboard on longer arms until the tyre's inner face stands
 * clear of the bodywork beside it, and the further a wheel then steers the more room its ends
 * need, so the steering lock comes in as the tyre grows. The truck already rides higher for a big
 * tyre: the hub keeps its place under the body, so the body rises by the growth in radius, and
 * the bump stop comes down to keep the tyre's top under the arch line (Omega.bumpYFor, archTop).
 *
 * One function, `omegaStance`, is the whole answer for a build and a setting. The physics
 * (Omega.ts), the water wheels and the drawn wheels and links all read it, so the track and ride
 * height a player sees are the ones the truck drives on. Plain numbers and pure functions, no
 * physics world.
 *
 * The figures in FIT are read from the meshes by `npx tsx tools/omega-clearance.ts` and held to
 * them by tests/vehicles2/omega-monster-stance.test.ts: a body or wheel change that makes one
 * wrong fails that test, with the new figure in its message.
 */
import { OMEGA } from './omegaBody'
import type { OmegaBuild } from './omegaChassis'

/** What the wheel meshes and the bodywork give a build's tyres, as measured. */
export interface OmegaFit {
  /** The largest tyre size setting the build's wheel wells hold at every steering angle and all its travel. */
  readonly fit: number
  /** The largest setting the build takes. The six-wheeler's is where its tandem tyres would touch. */
  readonly max: number
  /** The outermost bodywork a tyre larger than `fit` stands beside, |x| in the body's frame, metres. */
  readonly flank: number
  /** The mounted wheel mesh's half width at the standard size and the build's own width, metres. */
  readonly halfWidth: number
  /** Furthest the front wheels steer at the largest setting, degrees: the lock comes in to this from the build's own. */
  readonly lockAtMax: number
}

/** Air kept between a stepped-out tyre's inner face and the bodywork, metres. */
export const STANCE_GAP = 0.03

/**
 * Measured 23 December 2026 from the shipped omega-*.glb bodies and wheels (tools/omega-clearance.ts).
 * Tracks has no entry: a pod is not a tyre and keeps the stance it had.
 */
const FIT: Readonly<Record<string, OmegaFit>> = {
  Standard: { fit: 1.06, max: 1.6, flank: 1.115, halfWidth: 0.2, lockAtMax: 20 },
  Behemoth: { fit: 1.06, max: 1.6, flank: 1.255, halfWidth: 0.25, lockAtMax: 20 },
  Leviathan: { fit: 1.05, max: 1.05, flank: 1.135, halfWidth: 0.2, lockAtMax: 25 },
}

/** The build's measured fit, or null for a build whose running gear is not a tyre. */
export const omegaFit = (build: OmegaBuild): OmegaFit | null => build.gear === 'tracks' ? null : FIT[build.name] ?? null

/** The largest tyre size setting this build takes: the shared setting is held to it (the slider's own range is every build's). */
export function omegaTireLimit(build: OmegaBuild): number {
  return omegaFit(build)?.max ?? Infinity
}

/** A tyre's drawn and driven width as a multiple of the standard wheel's: half the setting's growth, on the build's own. */
export const omegaTyreWidth = (build: OmegaBuild, setting: number): number => build.width * (1 + (setting - 1) * 0.5)

export interface OmegaStance {
  /** The tyre size setting in effect: the one asked for, held to the build's limit. */
  setting: number
  /** Tyre radius, metres (for a pod, hub to belt bottom is scaled the same way by Omega.ts). */
  radius: number
  /** The tyre's half width, metres. */
  halfWidth: number
  /** How far each hub stands further out than the build's own track, metres: the extra length of each arm. 0 up to the fit point. */
  step: number
  /** Half the track at the hubs, metres. */
  hubX: number
  /** Furthest the front wheels may steer, degrees. Infinity up to the fit point: the build's own limits stand. */
  lock: number
}

const STANCE: OmegaStance = { setting: 1, radius: 0, halfWidth: 0, step: 0, hubX: 0, lock: Infinity }

/**
 * Where a build's wheels stand for a tyre size setting. Written into `out` (a shared scratch
 * object when omitted: copy what you keep).
 */
export function omegaStance(build: OmegaBuild, setting: number, out: OmegaStance = STANCE): OmegaStance {
  const fit = omegaFit(build)
  const s = Math.min(Number.isFinite(setting) ? setting : 1, fit?.max ?? Infinity)
  const stock = OMEGA.track + build.outset
  out.setting = s
  out.radius = OMEGA.wheelRadius * build.tyre * s
  out.halfWidth = (fit?.halfWidth ?? OMEGA.wheelWidth / 2 * build.width) * (1 + (s - 1) * 0.5)
  out.step = 0; out.hubX = stock; out.lock = Infinity
  if (!fit || s <= fit.fit) return out
  // Past the fit point the tyre stands outside the body. Its lock comes in evenly to `lockAtMax`
  // at the largest setting, and the hub stands far enough out that at that lock the tyre's inner
  // face and its swinging end both clear the flank.
  const t = fit.max > fit.fit ? (s - fit.fit) / (fit.max - fit.fit) : 1
  const own = build.maxSteerDeg ?? OPEN_LOCK
  const lock = own + (Math.min(own, fit.lockAtMax) - own) * t
  const rad = lock * Math.PI / 180
  const hubX = fit.flank + STANCE_GAP + out.halfWidth * Math.cos(rad) + out.radius * Math.sin(rad) * SWING
  out.hubX = Math.max(stock, hubX)
  out.step = out.hubX - stock
  out.lock = lock
  return out
}

/** The lock a build with no limit of its own starts from at the fit point, degrees: the creep lock (Omega.ts CREEP_MAX_STEER). */
const OPEN_LOCK = 48
/**
 * Share of the tyre's radius its swinging end reaches toward the body at the height the bodywork
 * starts: the hub rides below the sill, so the tyre's widest chord passes under it.
 */
const SWING = 0.5

/**
 * The largest setting whose stance asks for no more step than `step`: how big the tyre may be
 * while the hubs are still on their way out. Bisection; the step grows with the setting.
 */
export function omegaSettingForStep(build: OmegaBuild, step: number): number {
  const fit = omegaFit(build)
  if (!fit) return Infinity
  if (omegaStance(build, fit.max).step <= step + 1e-9) return fit.max
  let lo = fit.fit, hi = fit.max
  for (let k = 0; k < 24; k++) {
    const mid = (lo + hi) / 2
    if (omegaStance(build, mid).step <= step + 1e-9) lo = mid; else hi = mid
  }
  return lo
}
