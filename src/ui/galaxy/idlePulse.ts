/**
 * The lobby at rest (the owner, 16 November 2026): once nobody has touched it for a while,
 * the planets breathe. Each swells its own hover glow (hoverGlow.ts) slowly in and out on its
 * own slow, wandering period, at its own random phase, with long quiet stretches between, so
 * the system never blinks in step and is never a field of lights. Any input fades it all out.
 *
 * Pure numbers, seeded, so checks can reproduce it. Galaxy.ts asks for each world's pulse each
 * frame and draws it with the hover glow's own effect and colours; its caption brightens with it.
 */
import { defineParam } from '../../../shared/params'

const P = { group: 'Graphics', scope: 'client' } as const
/** Seconds without input before the planets start to breathe. */
export const idleAfter = defineParam({ ...P, id: 'lobby.idleAfter', lobbyGroup: 'Planets', label: 'Lobby at rest: seconds before planets pulse (0 never)', default: 8, min: 0, max: 60, step: 1 })
/** The range each planet's period is drawn from, in seconds. */
export const idlePeriodMin = defineParam({ ...P, id: 'lobby.idlePeriodMin', lobbyGroup: 'Planets', label: 'Lobby at rest: shortest pulse period (s)', default: 6, min: 2, max: 30, step: 0.5 })
export const idlePeriodMax = defineParam({ ...P, id: 'lobby.idlePeriodMax', lobbyGroup: 'Planets', label: 'Lobby at rest: longest pulse period (s)', default: 14, min: 2, max: 40, step: 0.5 })
/** A pulse's peak against a real hover's full glow: a little under, so hovering still reads stronger. */
export const idlePeak = defineParam({ ...P, id: 'lobby.idlePeak', lobbyGroup: 'Planets', label: 'Lobby at rest: pulse peak (share of hover)', default: 0.8, min: 0, max: 1, step: 0.05 })

/** Share of each period the swell lasts; the rest is quiet. */
export const SWELL = 0.36
const PI_OVER_SWELL = Math.PI / SWELL
/** Seconds for the whole rest state to come in once idle, and to go on input. */
const FADE_IN = 2.5, FADE_OUT = 0.45
const INV_FADE_IN = 1 / FADE_IN, INV_FADE_OUT = 1 / FADE_OUT
const INV_2P32 = 1 / 4294967296

/** A small seeded generator (mulberry32): the same sequence for the same seed. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) * INV_2P32
  }
}

/** The swell inside one period, 0 to 1: a smooth hump over the first SWELL of it, then quiet. */
export function swell(u: number): number {
  if (u <= 0 || u >= SWELL) return 0
  const s = Math.sin(u * PI_OVER_SWELL)
  return s * s
}

interface Breath { start: number; period: number; variation: number }

export class IdlePulse {
  /** 0 to 1: how far the whole rest state is in. */
  envelope = 0
  private readonly breaths: Breath[]
  private readonly random: () => number
  constructor(seed: number, private readonly count: number) {
    this.random = seeded(seed)
    const low = idlePeriodMin.value, high = Math.max(low, idlePeriodMax.value)
    const span = high - low
    const breaths = new Array<Breath>(count)
    for (let i = 0; i < count; i++) {
      // Its own period, and a random phase: it may start anywhere in its first breath.
      const variation = this.random(), period = low + span * variation
      breaths[i] = { start: -this.random() * period, period, variation }
    }
    this.breaths = breaths
  }
  /** Fade the whole state toward `on` over `dt` seconds. Returns true while it is changing. */
  fade(on: boolean, dt: number): boolean {
    const before = this.envelope
    if (on) {
      const next = before + dt * INV_FADE_IN
      this.envelope = next < 1 ? next : 1
    } else {
      const next = before - dt * INV_FADE_OUT
      this.envelope = next > 0 ? next : 0
    }
    return this.envelope !== before
  }
  /** Each world's pulse at time `t` seconds (rest clock), 0 to 1, before the envelope and peak. */
  at(t: number): number[] {
    const count = this.count
    const out = new Array<number>(count)
    const low = idlePeriodMin.value, high = Math.max(low, idlePeriodMax.value)
    const span = high - low
    const breaths = this.breaths
    for (let i = 0; i < count; i++) {
      const b = breaths[i]
      // A new breath each period, its length wandering 20% either way round the planet's own,
      // so no two planets fall into step and no pattern repeats.
      while (t >= b.start + b.period) {
        b.start += b.period
        const base = low + span * b.variation
        b.period = base * (0.8 + 0.4 * this.random())
      }
      out[i] = swell((t - b.start) / b.period)
    }
    return out
  }
}

export const restFade = { in: FADE_IN, out: FADE_OUT }
