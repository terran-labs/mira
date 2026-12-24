/**
 * The slow build and the theremin's place in it, as pure functions so the rules are tested
 * without Web Audio. The conductor (Score.ts) feeds these from the clock and the world's hour.
 *
 *  growth    0..1, how far the piece has built since play began. It rises over
 *            `audio.buildTime` seconds of play and stays at 0 in the lobby.
 *  presence  0..1, how far forward the theremin lead may come: scarce by day, allowed
 *            forward at night, eased across dusk and dawn so it never switches.
 */
import type { Role } from './Composer'
import { currentHour } from '../../world/sky/dayCycle'

const INV_TRANSITION = 1 / 2.5
const smoothWindow = (a: number, v: number) => {
  const raw = (v - a) * INV_TRANSITION
  const t = raw <= 0 ? 0 : raw >= 1 ? 1 : raw
  return t * t * (3 - 2 * t)
}
const finite = (v: number, fallback: number) => Number.isFinite(v) ? v : fallback
const clamp01 = (v: number) => {
  if (!Number.isFinite(v) || v <= 0) return 0
  return v >= 1 ? 1 : v
}

/** Keep the beat out of short throttle taps and retain it through a brief rolling coast. */
export class Travel {
  private seconds = 0
  private coast = 0
  private amount = 0

  reset(): void {
    this.seconds = this.coast = this.amount = 0
  }

  update(dt: number, speed: number, throttle: number, override?: number): number {
    const step = Number.isFinite(dt) && dt > 0 ? dt : 0
    const spd = Number.isFinite(speed) ? Math.abs(speed) : 0
    const thr = Number.isFinite(throttle) ? Math.abs(throttle) : 0
    if (spd >= 7 && thr >= 0.12) {
      this.coast = 1.5
      this.seconds = Math.min(8, this.seconds + step)
    } else if (spd >= 4 && this.coast > 0) {
      this.coast = Math.max(0, this.coast - step)
    } else {
      this.seconds = 0
    }
    const rise = clamp01((this.seconds - 5) / 3)
    const target = rise * rise * (3 - 2 * rise)
    if (step > 0) {
      this.amount += (target - this.amount) * (1 - Math.exp(-step / (target > this.amount ? 0.55 : 1.4)))
    }
    if (!Number.isFinite(this.amount) || this.amount < 1e-5) this.amount = 0
    return override === undefined ? this.amount : clamp01(override)
  }
}

/**
 * The world's hour, 0..24, as the score hears it: the hour now on the day clock
 * (src/world/sky/dayCycle.ts), since sun.timeOfDay is only the clock's anchor.
 */
export const worldHour = (): number => currentHour()

/** Growth at which each part of the arc may begin. `still` (pads, drone, a picked chord) is always open. */
export const OPENS = { build: 0.35, theme: 0.55, climb: 0.8 } as const
/** Lead presence below which the theme is not stated at all: by day the lead waits for the climb. */
export const THEME_PRESENCE = 0.2
/**
 * Highest intensity the music may reach at a given growth: layers come with time, not with
 * the first push of the throttle. Eased in, so with a five-minute build the sequencer begins
 * to move at about half a minute, bass and drums arrive after a minute and a half, and a full
 * chase is possible only near the end.
 */
export const intensityCeiling = (growth: number) => {
  const g = clamp01(growth)
  return 0.08 + 0.92 * g * Math.sqrt(g)
}

/**
 * 0 by day, 1 by night, eased across dawn (05:00 to 07:30) and dusk (17:30 to 20:00).
 * Continuous in the hour, and wraps at midnight.
 */
export function nightness(hour: number): number {
  const h = ((finite(hour, 12) % 24) + 24) % 24
  return h < 12 ? 1 - smoothWindow(5, h) : smoothWindow(17.5, h)
}

/**
 * How far forward the lead may come, 0..1. `level` is the player's theremin level, `day` the
 * share of it heard in full daylight, `lobby` its level in the lobby (0 is silent there).
 */
export function leadPresence(playing: boolean, hour: number, level: number, day: number, lobby: number): number {
  const lvl = clamp01(level)
  if (!playing) return clamp01(lobby) * lvl
  const d = clamp01(day)
  return lvl * (d + (1 - d) * nightness(hour))
}

/**
 * Whether a section may begin, given how far the piece has built and how present the lead may
 * be. The lobby never climbs: it stays in the still opening, with an occasional statement of
 * the theme only if the player has given the lead a lobby level.
 */
export function roleOpen(role: Role, growth: number, presence: number, lobby = false): boolean {
  if (lobby) return role === 'still' || (role === 'theme' && presence >= THEME_PRESENCE)
  switch (role) {
    case 'still': return true
    case 'build': return growth >= OPENS.build
    case 'theme': return growth >= OPENS.theme && presence >= THEME_PRESENCE
    default: return growth >= OPENS.climb
  }
}
