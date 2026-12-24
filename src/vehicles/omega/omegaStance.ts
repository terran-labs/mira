/**
 * The Omega's Monster stance (issue 925; the owner's choice of 23 December 2026): what a tyre
 * size setting does to where the wheels stand.
 *
 * At the stock size nothing moves: the truck is as it shipped. A tyre past the size a build's
 * wheel wells hold driving straight (`fit`) no longer goes inside its arch, and the truck makes
 * room two ways at once, the way a lifted truck does: it rides higher (the bump stop comes down, so
 * the tyre stays below the arch edges and the sill) and the hubs step outboard on longer arms. How
 * much of the room comes from each is one setting, `omega.stanceLift`. Both grow evenly from
 * nothing at stock to what the fit point needs, and on from there with the measured table, so the
 * slider has no cliff in it (the Fleet lead's decision of 24 December 2026). The further a wheel
 * steers the more room its ends need, so past the fit point the steering lock also comes in.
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
 * written by `npx tsx tools/omega-clearance.ts --table`, and tests/vehicles2/omega-monster-stance.test.ts
 * holds the result to the meshes: a body or wheel change that makes the table wrong fails there.
 */
import { omegaStanceLift, omegaSuspensionLift, omegaTireScale } from '../../../shared/omegaParams'
import { effectiveBumpY } from '../chassis/WheelSuspension'
import { OMEGA } from './omegaBody'
import type { OmegaBuild } from './omegaChassis'
import { OMEGA_STANCE_TABLE, type OmegaStanceTable } from './omegaStanceTable'
import { POD_RADIUS } from './omegaWheels'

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
  /** How far each hub stands further out than the build's own track, metres: the extra length of each arm. 0 at stock and below. */
  step: number
  /** How far the bump stops come down below where the arch limit already puts them, metres: the truck rides this much higher. 0 at stock and below. */
  lift: number
  /** Half the track at the hubs, metres. */
  hubX: number
  /** Furthest any wheel may steer, degrees. Infinity up to the fit point: the build's own limits stand. */
  lock: number
}

const STANCE: OmegaStance = { setting: 1, radius: 0, halfWidth: 0, step: 0, lift: 0, hubX: 0, lock: Infinity }

/** Step and lift at each of a rising list of sizes, for one lift share: straight lines between them are the stance. */
interface StanceLine { share: number; sizes: number[]; step: number[]; lift: number[] }
const LINES = new Map<OmegaStanceTable, StanceLine>()

/** Straight lines through (xs, ys) at x, held to the ends. `xs` rises. */
function along(xs: readonly number[], ys: readonly number[], x: number): number {
  const last = xs.length - 1
  if (x <= xs[0]) return ys[0]
  if (x >= xs[last]) return ys[last]
  let k = 1
  while (xs[k] < x) k++
  return ys[k - 1] + (ys[k] - ys[k - 1]) * (x - xs[k - 1]) / (xs[k] - xs[k - 1])
}

/**
 * The stance at each measured size, from nothing at stock, for a lift share. The table is measured
 * at steps of a few centimetres, so the least step that clears with no lift climbs it in stairs:
 * the line laid over those stairs (never under one) is the all-step stance, and the share takes
 * part of it back, in return for the lift the table asks for at the step that is left. Neither ever
 * falls as the tyre grows. Worked out when the share changes, not each tick.
 */
function stanceLine(table: OmegaStanceTable, share: number): StanceLine {
  const known = LINES.get(table)
  if (known?.share === share) return known
  const { sizes, steps, lift } = table
  const clear = lift.map(row => steps[row.findIndex(need => need <= 1e-9)] ?? steps[steps.length - 1])
  const over = sizes.map((s, j) => {
    let top = clear[j]
    for (let a = 0; a < j; a++) for (let b = j + 1; b < sizes.length; b++) top = Math.max(top, clear[a] + (clear[b] - clear[a]) * (s - sizes[a]) / (sizes[b] - sizes[a]))
    return top
  })
  const line: StanceLine = { share, sizes: [1], step: [0], lift: [0] }
  for (let j = 0; j < sizes.length; j++) {
    const step = Math.max(line.step[j], over[j] * (1 - share))
    line.sizes.push(sizes[j]); line.step.push(step); line.lift.push(Math.max(line.lift[j], along(steps, lift[j], step)))
  }
  LINES.set(table, line)
  return line
}

/**
 * Where a build's wheels stand for a tyre size setting. `share` is how much of the room a big tyre
 * needs comes from lift, 0 to 1 (omega.stanceLift): 0 is all step, 1 all lift.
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
  if (!fit || s <= 1 || fit.sizes.length === 0) return out
  const line = stanceLine(fit, Math.min(1, Math.max(0, share)))
  out.step = along(line.sizes, line.step, s)
  out.lift = along(line.sizes, line.lift, s)
  out.hubX = stock + out.step
  out.lock = omegaLockAt(build, s, fit.fit, fit.max)
  return out
}

/** Clearance kept between a tyre's top and the arch over it, metres (the audit's figures are already to contact; Omega.bumpYFor). */
export const ARCH_MARGIN = 0.002

/** The origin's height over level ground at rest for a tyre radius and suspension lift, before the stance's own lift. */
export function omegaRestAt(build: OmegaBuild, radius: number, lift: number): number {
  const own = OMEGA.groundY + OMEGA.wheelRadius - lift + build.travel / 2
  const bumpY = Math.min(effectiveBumpY(own, build.archTop[0], radius, ARCH_MARGIN), effectiveBumpY(own, build.archTop[1], radius, ARCH_MARGIN))
  return radius + build.travel / 2 - bumpY
}

const REST: OmegaStance = { ...STANCE }
/**
 * The origin's height over level ground once a build has settled on the tyre size and lift the
 * settings ask for: where a truck is set down, whether or not one exists yet (vehicles/swap.ts).
 */
export function omegaRestHeight(build: OmegaBuild): number {
  const stance = omegaStance(build, omegaTireScale.value, REST)
  const base = build.gear === 'tracks' ? POD_RADIUS : OMEGA.wheelRadius
  return omegaRestAt(build, base * build.tyre * stance.setting, build.lift + omegaSuspensionLift.value) + stance.lift
}
