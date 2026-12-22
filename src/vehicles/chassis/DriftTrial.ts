/**
 * Powered e-brake drift trial (#550, #674): a comparison against the stock rear handbrake, off by
 * default (`vehicle.ebrakeDriftTrial = false` on both beta and production per #680) so every build
 * drives exactly as it ships until the owner selects a default tune.
 *
 * Stock: while Shift and throttle are held above the handbrake gate, the rear tyres lock. Their
 * side grip drops, so the tail swings out, and their locked rolling drags the whole truck down
 * to a crawl in about three seconds (a held pull keeps 7 to 10 percent of 30 m/s). The arc
 * tightens because the truck slows, not because it drifts.
 *
 * Trial: the first `bite` seconds are the stock lock, so the breakaway is unchanged. Then the
 * rear brake eases over `fade` seconds to `sustain` of its stock drag while the rear side grip
 * stays loose, so the tail stays out and the front drive keeps the speed: a broad powered arc.
 * On release the rear side grip returns over `release` seconds instead of in one step, so the
 * tail settles rather than snapping back. Nothing here adds force, heading or speed: it only
 * scales the stock rear brake drag and the stock loose rear grip.
 *
 * The service brake (Shift alone), creep, reverse and the stock gate are untouched: the trial
 * acts only on wheels the stock code already treats as handbraked, and its release ramp is
 * cancelled the moment the driver brakes without throttle.
 */
import { params, vehicleEbrakeDriftTrial } from '../../../shared/params'

export interface DriftTrialTune {
  /** Seconds of the stock full rear lock at the start of a pull: the breakaway. */
  readonly bite: number
  /** Seconds over which the rear brake drag eases from stock to `sustain`. */
  readonly fade: number
  /** Share of the stock rear brake drag kept once the pull is sustained (0 rolls free, 1 is stock). */
  readonly sustain: number
  /** Seconds for the rear side grip to come back after the pull is released (0 is stock). */
  readonly release: number
  /**
   * Sustained rear side grip, as a multiple of the stock loose grip (1 is stock), reached over the
   * same `fade`. The stock catch still runs on top: as the tail's slip angle grows the rear grip
   * returns to full, so a slide that runs away is still caught.
   */
  readonly side?: number
  /**
   * Front steering under a sustained pull, as a multiple of the driver's own front wheel angle (1 or
   * unset is stock), reached over the same `fade` once the bite is over. Only while the handbrake is
   * held; the instant it is released the front steers as stock again. A comparison setting (#550).
   */
  readonly frontSteer?: number
  /**
   * Degrees of rear tyre slip that count as the tail having broken loose (default 8). The front
   * reduction waits for it within the current pull, so a pull that never breaks loose keeps stock
   * steering, and it eases in over `fade` from the moment it does.
   */
  readonly frontSlipDeg?: number
}

/** The seven wheeled builds that carry the rear handbrake. Tracks (lab only) stay stock. */
export type DriftBuild =
  | 'buggy'
  | 'omega.standard' | 'omega.behemoth' | 'omega.leviathan'
  | 'cyber.standard' | 'cyber.behemoth' | 'cyber.leviathan'

export const DRIFT_BUILDS: readonly DriftBuild[] = [
  'buggy', 'omega.standard', 'omega.behemoth', 'omega.leviathan', 'cyber.standard', 'cyber.behemoth', 'cyber.leviathan',
]

/**
 * One tune per build, kept apart so each can be judged and changed on its own. Second iteration
 * (17 December 2026): the stock lock for 0.15 s, eased over 0.3 s, with the sustained rear side grip
 * lowered (the stock catch still restores it as the slide runs away). No release ramp: in the
 * comparison it only tightened pulses and, on the Buggy, lengthened the exit slide.
 */
export const DRIFT_TRIAL_TUNES: Record<DriftBuild, DriftTrialTune> = {
  'buggy': { bite: 0.15, fade: 0.3, sustain: 0.3, release: 0, side: 0.75 },
  'omega.standard': { bite: 0.15, fade: 0.3, sustain: 0.25, release: 0, side: 0.6 },
  'omega.behemoth': { bite: 0.15, fade: 0.3, sustain: 0.25, release: 0, side: 0.6 },
  'omega.leviathan': { bite: 0.15, fade: 0.3, sustain: 0.15, release: 0, side: 0.6 },
  'cyber.standard': { bite: 0.15, fade: 0.3, sustain: 0.25, release: 0, side: 0.6 },
  'cyber.behemoth': { bite: 0.15, fade: 0.3, sustain: 0.25, release: 0, side: 0.6 },
  'cyber.leviathan': { bite: 0.15, fade: 0.3, sustain: 0.15, release: 0, side: 0.6 },
}

/** Select the trial (true) or stock (false, the default) for every vehicle via the parameter registry. */
export function setDriftTrial(on: boolean): void {
  params.set(vehicleEbrakeDriftTrial.def.id, Boolean(on))
}
export function driftTrialEnabled(): boolean {
  return Boolean(vehicleEbrakeDriftTrial.value)
}

const smooth = (u: number) => u * u * (3 - 2 * u)

/**
 * The front reduction is for sustained pulls only: it waits at least this long into a pull, so a short
 * pulse (half a second or less) steers exactly as the rear-only trial does.
 */
export const FRONT_STEER_SUSTAINED_S = 0.5

/** Per-vehicle state: how long the current pull has been held and how much release ramp is left. */
export class DriftTrialState {
  private held = 0
  /** Seconds into the current pull at which the tail was first seen loose, or -1 until it is. */
  private looseAt = -1
  private releaseLeft = 0
  /** Was the trial on during the last step (stock steps never start a release ramp). */
  private active = false
  private build: DriftBuild | null = null

  private get tune(): DriftTrialTune | null {
    return driftTrialEnabled() && this.build ? DRIFT_TRIAL_TUNES[this.build] : null
  }

  /**
   * Advance one physics step for the build being driven. `handbrake` is the stock handbrake decision; `serviceBraking` is true
   * when the driver brakes without throttle, which ends any release ramp at once.
   */
  step(build: DriftBuild | null, handbrake: boolean, serviceBraking: boolean, dt: number): void {
    this.build = build
    const tune = this.tune
    if (!tune) { this.held = 0; this.looseAt = -1; this.releaseLeft = 0; this.active = false; return }
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
    if (handbrake) {
      this.held += safeDt
      this.releaseLeft = 0
    } else {
      if (this.held > 0 && tune.release > 0) this.releaseLeft = 1
      this.held = 0
      this.looseAt = -1
      this.releaseLeft = serviceBraking ? 0 : Math.max(0, this.releaseLeft - (tune.release > 0 ? safeDt / tune.release : 1))
    }
    this.active = true
  }

  /** Share of the stock rear brake drag to apply on a handbraked rear wheel (1 is stock). */
  lock(): number {
    const tune = this.tune
    if (!tune || !this.active) return 1
    if (this.held <= tune.bite) return 1
    const u = tune.fade > 0 ? Math.min(1, (this.held - tune.bite) / tune.fade) : 1
    return 1 + (tune.sustain - 1) * smooth(u)
  }

  /**
   * A handbraked rear wheel's slip angle this step (radians). Once it reaches the tune's frontSlipDeg
   * during a pull, the tail counts as loose until the pull ends.
   */
  noteRearSlip(angle: number): void {
    const tune = this.tune
    if (!tune || tune.frontSteer === undefined || this.held <= 0 || this.looseAt >= 0 || !Number.isFinite(angle)) return
    if (angle >= (tune.frontSlipDeg ?? 8) * Math.PI / 180) this.looseAt = this.held
  }

  /**
   * Multiplier on the front wheels' steering target: 1 until a pull is sustained (past
   * FRONT_STEER_SUSTAINED_S and its bite) and its tail has broken loose, then eased to frontSteer over
   * `fade` from the latest of those moments.
   */
  frontSteer(): number {
    const tune = this.tune
    if (!tune || !this.active || tune.frontSteer === undefined || tune.frontSteer === 1 || this.looseAt < 0) return 1
    const from = Math.max(FRONT_STEER_SUSTAINED_S, tune.bite, this.looseAt)
    // A small margin so a pull of exactly the sustained length, summed step by step, does not count.
    if (this.held <= from + 1e-6) return 1
    const u = tune.fade > 0 ? Math.min(1, (this.held - from) / tune.fade) : 1
    return 1 + (tune.frontSteer - 1) * smooth(u)
  }

  /** The loose rear grip floor for a handbraked rear wheel: `hbBase` when stock, eased toward `side` times it. */
  rearGrip(hbBase: number): number {
    const base = Number.isFinite(hbBase) ? hbBase : 1
    const tune = this.tune
    if (!tune || !this.active || tune.side === undefined || tune.side === 1 || this.held <= tune.bite) return base
    const u = tune.fade > 0 ? Math.min(1, (this.held - tune.bite) / tune.fade) : 1
    return Math.min(1, Math.max(0, base * (1 + (tune.side - 1) * smooth(u))))
  }

  /**
   * Multiplier on a rear wheel's grip just after a pull ends: from the loose `hbBase` back to 1
   * over the release ramp. 1 when stock, during a pull, or once the ramp is spent.
   */
  releaseGrip(hbBase: number): number {
    if (this.releaseLeft <= 0 || !this.tune || !Number.isFinite(hbBase)) return 1
    return 1 + (hbBase - 1) * smooth(this.releaseLeft)
  }

  reset(): void { this.held = 0; this.looseAt = -1; this.releaseLeft = 0; this.active = false }
}

/** The trial build for a kind and its configuration name, or null when it has none (Tracks). */
export function driftBuildOf(kind: 'buggy' | 'omega' | 'cyber', configName: string): DriftBuild | null {
  if (kind === 'buggy') return 'buggy'
  const id = `${kind}.${configName.toLowerCase()}`
  return (DRIFT_BUILDS as readonly string[]).includes(id) ? id as DriftBuild : null
}

/**
 * Research probe (#550): when set, each vehicle reports every grounded tyre's horizontal world force
 * (front or rear axle) as it is applied, with its rolling-direction part on its own, so a comparison can split the slowing between the axles.
 * Null in play; one null check per wheel.
 */
export let driftForceProbe: ((front: boolean, fx: number, fz: number, alongX: number, alongZ: number) => void) | null = null
export function setDriftForceProbe(probe: typeof driftForceProbe): void { driftForceProbe = probe }
