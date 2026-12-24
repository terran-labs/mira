/**
 * The Omega's Monster stance (issue 925; the owner's choice of 23 December 2026): what a tyre
 * size setting does to where the wheels stand.
 *
 * Up to the size a build's wheel wells hold driving straight (`fit`) nothing moves: the truck is
 * as it shipped. Past it the tyre no longer goes inside its arch, and the truck makes room two
 * ways at once, the way a lifted truck does: it rides higher (the bump stop comes down, so the
 * tyre stays below the arch edges and the sill) and the hubs step outboard on longer arms. How
 * much of the room comes from each is one setting, `omega.stanceLift`. The further a wheel steers
 * the more room its ends need, so the steering lock also comes in as the tyre grows.
 *
 * The truck already rode higher for a big tyre before this: the hub keeps its place under the
 * body, so the body rises by the growth in radius, and the bump stop comes down to keep the
 * tyre's top under the arch line (Omega.bumpYFor, archTop). The stance's `lift` is on top of that.
 *
 * One function, `omegaStance`, is the whole answer for a build and a setting. The physics
 * (Omega.ts), the water wheels and the drawn wheels and links all read it, so the track and ride
 * height a player sees are the ones the truck drives on. Plain numbers and pure functions, no
 * physics world.
 *
 * The room a tyre needs is measured from the meshes, not worked out: omegaStanceTable.ts is
 * written by `npx tsx tools/omega-clearance.ts --write`, and tests/vehicles2/omega-monster-stance.test.ts
 * holds the result to the meshes: a body or wheel change that makes the table wrong fails there.
 */
import { omegaStanceLift } from '../../../shared/omegaParams'
import { OMEGA } from './omegaBody'
import type { OmegaBuild } from './omegaChassis'
import { OMEGA_STANCE_TABLE, type OmegaStanceTable } from './omegaStanceTable'

/** Furthest any wheel steers at the largest tyre size, degrees: the lock comes in to this from the build's own. */
export const LOCK_AT_MAX = 20
/** The lock a build with no limit of its own starts from at the fit point, degrees: the creep lock (Omega.ts CREEP_MAX_STEER). */
const OPEN_LOCK = 48

/** The build's measured table, or null for a build whose running gear is not a tyre (a pod keeps the stance it had). */
export const omegaFit = (build: OmegaBuild): OmegaStanceTable | null => build.gear === 'tracks' ? null : OMEGA_STANCE_TABLE[build.name] ?? null

/** The largest tyre size setting this build takes: the shared setting is held to it (the slider's own range is every build's). */
export function omegaTireLimit(build: OmegaBuild): number {
  return omegaFit(build)?.max ?? Infinity
}

/** A tyre's drawn and driven width as a multiple of the standard wheel's: half the setting's growth, on the build's own. */
export const omegaTyreWidth = (build: OmegaBuild, setting: number): number => build.width * (1 + (setting - 1) * 0.5)

/**
 * Furthest any wheel steers at a tyre size setting, degrees, for a build whose wells hold up to
 * `fit` and which takes up to `max`. Infinity up to the fit point: the build's own limits stand.
 * The measuring tool sweeps each size to this lock, so the table and the truck agree.
 */
export function omegaLockAt(build: OmegaBuild, setting: number, fit: number, max: number): number {
  if (setting <= fit) return Infinity
  const own = build.maxSteerDeg ?? OPEN_LOCK
  const t = max > fit ? Math.min(1, (setting - fit) / (max - fit)) : 1
  return own + (Math.min(own, LOCK_AT_MAX) - own) * t
}

export interface OmegaStance {
  /** The tyre size setting in effect: the one asked for, held to the build's limit. */
  setting: number
  /** Tyre radius, metres (for a pod, hub to belt bottom is scaled the same way by Omega.ts). */
  radius: number
  /** The tyre's half width, metres. */
  halfWidth: number
  /** How far each hub stands further out than the build's own track, metres: the extra length of each arm. 0 up to the fit point. */
  step: number
  /** How far the bump stops come down below where the arch limit already puts them, metres: the truck rides this much higher. 0 up to the fit point. */
  lift: number
  /** Half the track at the hubs, metres. */
  hubX: number
  /** Furthest any wheel may steer, degrees. Infinity up to the fit point: the build's own limits stand. */
  lock: number
}

const STANCE: OmegaStance = { setting: 1, radius: 0, halfWidth: 0, step: 0, lift: 0, hubX: 0, lock: Infinity }
/** The table's row for one size: lift needed at each step, blended between the two measured sizes either side. */
let row = new Float64Array(0)

/** `row` at a step, metres of lift: straight lines between the measured steps. */
function liftAt(steps: readonly number[], step: number): number {
  const last = steps.length - 1
  if (step <= steps[0]) return row[0]
  if (step >= steps[last]) return row[last]
  let k = 1
  while (steps[k] < step) k++
  const t = (step - steps[k - 1]) / (steps[k] - steps[k - 1])
  return row[k - 1] + (row[k] - row[k - 1]) * t
}

/**
 * Where a build's wheels stand for a tyre size setting. `share` is how much of the room a tyre
 * past its wells needs comes from lift, 0 to 1 (omega.stanceLift): 0 is all step, 1 all lift.
 * Written into `out` (a shared scratch object when omitted: copy what you keep).
 */
export function omegaStance(build: OmegaBuild, setting: number, out: OmegaStance = STANCE, share: number = omegaStanceLift.value): OmegaStance {
  const fit = omegaFit(build)
  const s = Math.min(Number.isFinite(setting) ? setting : 1, fit?.max ?? Infinity)
  const stock = OMEGA.track + build.outset
  out.setting = s
  out.radius = OMEGA.wheelRadius * build.tyre * s
  out.halfWidth = OMEGA.wheelWidth / 2 * omegaTyreWidth(build, s)
  out.step = 0; out.lift = 0; out.hubX = stock; out.lock = Infinity
  if (!fit || s <= fit.fit || fit.sizes.length === 0) return out
  // The measured row for this size: lift needed (beyond the arch limit) at each step out.
  const { sizes, steps, lift } = fit
  let j = 1
  while (j < sizes.length - 1 && sizes[j] < s) j++
  const lo = sizes.length > 1 ? j - 1 : 0, hi = sizes.length > 1 ? j : 0
  const t = hi > lo ? Math.min(1, Math.max(0, (s - sizes[lo]) / (sizes[hi] - sizes[lo]))) : 0
  if (row.length < steps.length) row = new Float64Array(steps.length)
  for (let k = 0; k < steps.length; k++) row[k] = lift[lo][k] + (lift[hi][k] - lift[lo][k]) * t
  // All step: the least step that needs no lift. The share moves back along the measured curve
  // from there toward no step at all, taking whatever lift that step then needs.
  let full = steps[steps.length - 1]
  for (let k = 0; k < steps.length; k++) {
    if (row[k] > 1e-9) continue
    full = k === 0 ? steps[0] : steps[k - 1] + (steps[k] - steps[k - 1]) * (row[k - 1] / (row[k - 1] - row[k]))
    break
  }
  out.step = full * (1 - Math.min(1, Math.max(0, share)))
  out.lift = liftAt(steps, out.step)
  out.hubX = stock + out.step
  out.lock = omegaLockAt(build, s, fit.fit, fit.max)
  return out
}
