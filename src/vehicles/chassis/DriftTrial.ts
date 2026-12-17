/**
 * Powered e-brake drift trial (#550, #674): a comparison against the stock rear handbrake, off by
 * default so every build drives exactly as it ships.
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

export interface DriftTrialTune {
  /** Seconds of the stock full rear lock at the start of a pull: the breakaway. */
  readonly bite: number
  /** Seconds over which the rear brake drag eases from stock to `sustain`. */
  readonly fade: number
  /** Share of the stock rear brake drag kept once the pull is sustained (0 rolls free, 1 is stock). */
  readonly sustain: number
  /** Seconds for the rear side grip to come back after the pull is released (0 is stock). */
  readonly release: number
}

/** The seven wheeled builds that carry the rear handbrake. Tracks (lab only) stay stock. */
export type DriftBuild =
  | 'buggy'
  | 'omega.standard' | 'omega.behemoth' | 'omega.leviathan'
  | 'cyber.standard' | 'cyber.behemoth' | 'cyber.leviathan'

export const DRIFT_BUILDS: readonly DriftBuild[] = [
  'buggy', 'omega.standard', 'omega.behemoth', 'omega.leviathan', 'cyber.standard', 'cyber.behemoth', 'cyber.leviathan',
]

/** One tune per build, kept apart so each can be judged and changed on its own. */
export const DRIFT_TRIAL_TUNES: Record<DriftBuild, DriftTrialTune> = {
  'buggy': { bite: 0.35, fade: 0.5, sustain: 0.3, release: 0.3 },
  'omega.standard': { bite: 0.4, fade: 0.6, sustain: 0.25, release: 0.35 },
  'omega.behemoth': { bite: 0.4, fade: 0.6, sustain: 0.25, release: 0.35 },
  'omega.leviathan': { bite: 0.45, fade: 0.7, sustain: 0.15, release: 0.45 },
  'cyber.standard': { bite: 0.4, fade: 0.6, sustain: 0.25, release: 0.35 },
  'cyber.behemoth': { bite: 0.4, fade: 0.6, sustain: 0.25, release: 0.35 },
  'cyber.leviathan': { bite: 0.45, fade: 0.7, sustain: 0.15, release: 0.45 },
}

let trialOn = false

/** Select the trial (true) or stock (false, the default) for every vehicle. Local comparison only. */
export function setDriftTrial(on: boolean): void { trialOn = on }
export function driftTrialEnabled(): boolean { return trialOn }

const smooth = (u: number) => u * u * (3 - 2 * u)

/** Per-vehicle state: how long the current pull has been held and how much release ramp is left. */
export class DriftTrialState {
  private held = 0
  private releaseLeft = 0
  /** Was the trial on during the last step (stock steps never start a release ramp). */
  private active = false
  private build: DriftBuild | null = null

  private get tune(): DriftTrialTune | null { return trialOn && this.build ? DRIFT_TRIAL_TUNES[this.build] : null }

  /**
   * Advance one physics step for the build being driven. `handbrake` is the stock handbrake decision; `serviceBraking` is true
   * when the driver brakes without throttle, which ends any release ramp at once.
   */
  step(build: DriftBuild | null, handbrake: boolean, serviceBraking: boolean, dt: number): void {
    this.build = build
    const tune = this.tune
    if (!tune) { this.held = 0; this.releaseLeft = 0; this.active = false; return }
    if (handbrake) {
      this.held += dt
      this.releaseLeft = 0
    } else {
      if (this.held > 0 && tune.release > 0) this.releaseLeft = 1
      this.held = 0
      this.releaseLeft = serviceBraking ? 0 : Math.max(0, this.releaseLeft - (tune.release > 0 ? dt / tune.release : 1))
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
   * Multiplier on a rear wheel's grip just after a pull ends: from the loose `hbBase` back to 1
   * over the release ramp. 1 when stock, during a pull, or once the ramp is spent.
   */
  releaseGrip(hbBase: number): number {
    if (this.releaseLeft <= 0 || !this.tune) return 1
    return 1 + (hbBase - 1) * smooth(this.releaseLeft)
  }

  reset(): void { this.held = 0; this.releaseLeft = 0; this.active = false }
}

/** The trial build for a kind and its configuration name, or null when it has none (Tracks). */
export function driftBuildOf(kind: 'buggy' | 'omega' | 'cyber', configName: string): DriftBuild | null {
  if (kind === 'buggy') return 'buggy'
  const id = `${kind}.${configName.toLowerCase()}`
  return (DRIFT_BUILDS as readonly string[]).includes(id) ? id as DriftBuild : null
}
