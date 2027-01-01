/** Local controls for the development lobby. The absence of an override preserves ordinary motion. */
import type { DiveHour } from '../../world/landingHour'

export type MotionStudyAxis = 'spin' | 'orbit'
export type MotionStudyMode = 'world-clock' | 'whimsy'
export interface MotionStudySetting { readonly mode: MotionStudyMode; readonly rate: number }

export const MOTION_STUDY_RATE = { min: 0.25, max: 4, step: 0.05 } as const
const WHIMSY_SPIN_SECONDS = new Map<string, number>([
  ['volcanic', 48], ['desert', 75], ['alpine', 60],
  ['archipelago', 38], ['ice', 112], ['swamp', 92], ['ares', 68],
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

/**
 * The angle a dive turns its world to (#1004). An hour at the landing belongs over `longitude` (radians), where the camera
 * comes down. The planet's own hour is the whole globe's, so it is right over every landing.
 */
export const diveGoal = (hour: DiveHour, longitude: number): number =>
  'local' in hour ? hour.local * Math.PI / 12 - longitude : hour.planet * Math.PI / 12

interface AngleState {
  phase: number
  goal: number
  mode: MotionStudyMode | null
  rate: number
  flightOffset?: number
}

/** Display angles only. The caller owns clocks, the track geometry and the timestamp. A flight (`preview` 1 to 0) ends at `goal`. */
export class MotionStudyAngles {
  private readonly tracks = new Map<string, AngleState>()
  get active(): boolean { return this.tracks.size > 0 }
  clear(): void { this.tracks.clear() }
  retain(ids: ReadonlySet<string>): void {
    for (const key of this.tracks.keys()) if (!ids.has(key)) this.tracks.delete(key)
  }

  sample(
    id: string, setting: MotionStudySetting | null, baseline: number, physical: number,
    whimsyRate: number, dt: number, preview = 1, goal = baseline,
  ): number {
    let state = this.tracks.get(id)
    if (!state) {
      if (!setting && goal === baseline) return baseline
      // Changing preset starts at the phase that was already shown. So does a dive to another hour.
      state = { phase: baseline, goal: setting?.mode === 'world-clock' ? physical : baseline, mode: setting?.mode ?? null, rate: 0 }
      this.tracks.set(id, state)
      if (goal === baseline) return baseline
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
        if (!mode && state.phase === baseline && goal === baseline) {
          this.tracks.delete(id)
          return baseline
        }
      }
      state.goal = target
      state.mode = mode
    }
    if (preview <= 0 || preview >= 1) {
      state.flightOffset = undefined
      return preview <= 0 ? goal : state.phase
    }
    const offset = motionArc(goal, state.phase)
    // Keep the same winding during a flight even if the two angles pass opposite one another.
    state.flightOffset = state.flightOffset === undefined ? offset
      : state.flightOffset + motionArc(state.flightOffset, offset)
    return goal + state.flightOffset * preview
  }
}
