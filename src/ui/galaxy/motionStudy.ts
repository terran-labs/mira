/** Local controls for the development lobby. The absence of an override preserves ordinary motion. */
export type MotionStudyAxis = 'spin' | 'orbit'
export type MotionStudyMode = 'world-clock' | 'whimsy'
export interface MotionStudySetting { readonly mode: MotionStudyMode; readonly rate: number }

export const MOTION_STUDY_RATE = { min: 0.25, max: 4, step: 0.05 } as const
const WHIMSY_SPIN_SECONDS = new Map<string, number>([
  ['volcanic', 48], ['desert', 75], ['alpine', 60],
  ['archipelago', 38], ['ice', 112], ['swamp', 92],
])
const DEFAULT_WHIMSY_SPIN: MotionStudySetting = Object.freeze({ mode: 'whimsy', rate: 1 })

// The lobby formation makes a full circuit together. A local moon takes a
// shorter lap so its motion is visible during a visit to the lobby.
export const LOBBY_ORBIT_PERIOD = 150
export const LOBBY_MOON_PERIOD = 18

/** Seconds per displayed solar turn at 1×. Moons keep their clock by default. */
export function lobbyWhimsySpinPeriod(recipe: string): number | undefined {
  return WHIMSY_SPIN_SECONDS.get(recipe)
}

export function lobbySpinSetting(recipe: string, override: MotionStudySetting | null): MotionStudySetting | null {
  return override ?? (WHIMSY_SPIN_SECONDS.has(recipe) ? DEFAULT_WHIMSY_SPIN : null)
}

const settings = new Map<string, Partial<Record<MotionStudyAxis, MotionStudySetting>>>()
const listeners = new Set<() => void>()

export function getMotionStudy(bodyId: string, axis: MotionStudyAxis): MotionStudySetting | null {
  return settings.get(bodyId)?.[axis] ?? null
}

export function setMotionStudyAxis(bodyIds: string | readonly string[], axis: MotionStudyAxis, update: Partial<MotionStudySetting>): void {
  if (!import.meta.env.DEV) return
  let changed = false
  for (const body of typeof bodyIds === 'string' ? [bodyIds] : bodyIds) {
    const old = getMotionStudy(body, axis)
    const mode = update.mode ?? old?.mode ?? 'whimsy'
    const requested = update.rate ?? old?.rate ?? 1
    const rate = Number.isFinite(requested) ? Math.min(MOTION_STUDY_RATE.max, Math.max(MOTION_STUDY_RATE.min, requested)) : old?.rate ?? 1
    if (old?.mode === mode && old.rate === rate) continue
    const next = settings.get(body) ?? {}
    next[axis] = Object.freeze({ mode, rate })
    settings.set(body, next)
    changed = true
  }
  if (changed) for (const notify of listeners) notify()
}

export function resetMotionStudy(bodyIds?: string | readonly string[], axis?: MotionStudyAxis): void {
  if (!import.meta.env.DEV) return
  let changed = false
  const ids = typeof bodyIds === 'string' ? [bodyIds] : bodyIds ?? [...settings.keys()]
  for (const body of ids) {
    if (!axis) {
      changed = settings.delete(body) || changed
      continue
    }
    const entry = settings.get(body)
    if (!entry?.[axis]) continue
    delete entry[axis]
    if (!entry.spin && !entry.orbit) settings.delete(body)
    changed = true
  }
  if (changed) for (const notify of listeners) notify()
}

export function hasMotionStudy(): boolean { return settings.size !== 0 }

export function subscribeMotionStudy(listener: () => void): () => void {
  if (!import.meta.env.DEV) return () => {}
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

const TAU = Math.PI * 2
const MAX_CLOCK_CORRECTION = 0.72
/** Signed shortest arc, including when clocks cross the 0 / 2π meridian. */
export const motionArc = (from: number, to: number): number => ((to - from + Math.PI) % TAU + TAU) % TAU - Math.PI
/** The arc between two moving angles, the short way round at first and the same way round from then on. */
export const carriedArc = (before: number | undefined, from: number, to: number): number => {
  const arc = motionArc(from, to)
  return before === undefined ? arc : before + motionArc(before, arc)
}

/**
 * The angle a dive's world ends at (#1004). A local hour belongs over the spot the camera aims at,
 * at `longitude` (radians). A planet's hour is the whole globe's: it needs no landing spot, and the
 * hour over any spot is then the one a player standing there has.
 */
export const landingGoal = (landing: { readonly local: number } | { readonly planet: number }, longitude: number): number =>
  'local' in landing ? landing.local * Math.PI / 12 - longitude : landing.planet * Math.PI / 12

/** A landing hour learned with less of the dive's ease left than this is let go: the turn would whip round. */
export const LANDING_LATEST = 0.5
/** Radians. A goal that moves further than this between two frames has been learned, not drifted. */
const LANDING_MOVED = 0.1
/**
 * The turn of a dive's world to the hour the player lands in (#1004). That hour can become known
 * after the dive has begun (a link's hour, once the world it names is the one loaded), and
 * its goal moves when the spot the camera aims at does (the game's first tick puts its camera over
 * the pad). Each time the turn takes over from the angle on screen, the short way round, and spends
 * what is left of the dive's own ease.
 */
export class LandingTurn {
  private shift = 0
  private from = 1
  private arc: number | undefined
  private goal: number | undefined
  /** `shown` is the angle on screen. */
  constructor(private shown: number) {}
  /** `goal` is where the turn ends, `free` the lobby's own turning angle, `weight` the ease still left (1 to 0). */
  angle(goal: number, free: number, weight: number): number {
    if (this.goal === undefined || (weight >= LANDING_LATEST && Math.abs(motionArc(this.goal, goal)) > LANDING_MOVED)) {
      this.shift = motionArc(free, this.shown); this.from = weight; this.arc = undefined
    }
    this.goal = goal
    this.arc = carriedArc(this.arc, goal, free + this.shift)
    return this.shown = goal + this.arc * Math.min(1, weight / this.from)
  }
}

interface AngleState {
  phase: number
  goal: number
  mode: MotionStudyMode | null
  rate: number
  flightOffset?: number
}

/** Display angles only. The caller owns clocks, the track geometry and the timestamp. */
export class MotionStudyAngles {
  private readonly tracks = new Map<string, AngleState>()
  get active(): boolean { return this.tracks.size > 0 }
  clear(): void { this.tracks.clear() }
  retain(ids: ReadonlySet<string>): void {
    for (const key of this.tracks.keys()) if (!ids.has(key)) this.tracks.delete(key)
  }

  sample(
    id: string, setting: MotionStudySetting | null, baseline: number, physical: number,
    whimsyRate: number, dt: number, preview = 1,
  ): number {
    let state = this.tracks.get(id)
    if (!state) {
      if (!setting) return baseline
      // Changing preset starts at the phase that was already shown.
      state = { phase: baseline, goal: setting.mode === 'world-clock' ? physical : baseline, mode: setting.mode, rate: 0 }
      this.tracks.set(id, state)
      return baseline
    }
    const mode = setting?.mode ?? null
    const target = mode === 'world-clock' ? physical : baseline
    const seconds = Math.max(0, Math.min(dt, 0.25))
    if (seconds > 0) {
      if (mode === 'whimsy') {
        const rate = whimsyRate * setting!.rate
        state.rate = rate + (state.rate - rate) * Math.exp(-seconds / 0.3)
        state.phase = (state.phase + state.rate * seconds) % TAU
      } else {
        // Carry a normally moving target forward without steady-state lag. Treat a re-anchor,
        // clock seek or mode switch as a correction, never as sudden orbital velocity.
        const advance = state.mode === mode ? motionArc(state.goal, target) : 0
        const carry = Math.abs(advance) < 0.18 ? advance : 0
        const start = state.phase + carry
        const correction = motionArc(start, target)
        const ease = 1 - Math.exp(-seconds / 0.42)
        const bound = MAX_CLOCK_CORRECTION * seconds
        const adjustment = Math.min(bound, Math.max(-bound, correction * ease))
        state.phase = Math.abs(correction) < 0.0001 ? target : (start + adjustment) % TAU
        state.rate = carry / seconds
        if (!mode && state.phase === baseline) {
          this.tracks.delete(id)
          return baseline
        }
      }
      state.goal = target
      state.mode = mode
    }
    if (preview <= 0 || preview >= 1) {
      state.flightOffset = undefined
      return preview <= 0 ? baseline : state.phase
    }
    // Keep the same winding during a flight even if the two angles pass opposite one another.
    state.flightOffset = carriedArc(state.flightOffset, baseline, state.phase)
    return baseline + state.flightOffset * preview
  }
}
