import { SOUNDSCAPE_CATALOG, type SoundscapeLayer, type SoundscapeProfile, type SoundscapeTarget } from './soundscapes'
import { WORLD_ARRANGEMENTS, WORLD_OPENINGS, WORLD_REPRISES, type TravelBar } from './WorldArrangements'

/** Sixteenth-note offset, scale degree above the tonic (motif) or current root (bass), and gate. */
export type ThemeHit = readonly [step: number, degree: number, gate: number]

export interface Tine {
  /** Second harmonic relative to the fundamental, and residual string noise. */
  readonly overtone: number
  readonly texture: number
  /** Multiplier on the decay time implied by the note's gate. */
  readonly ring: number
}

export interface WorldTheme {
  readonly title: string
  readonly restBpm: number
  readonly cruiseBpm: number
  /** Two four-chord routes through the same harmonic vocabulary. */
  readonly harmony: readonly [readonly number[], readonly number[]]
  /** Call, answer, and closing phrase. One phrase spans two bars. */
  readonly phrases: readonly [readonly ThemeHit[], readonly ThemeHit[], readonly ThemeHit[]]
  readonly register: number
  readonly bass: readonly ThemeHit[]
  readonly kick: readonly number[]
  readonly snare: readonly number[]
  readonly weight: number
  readonly tine: Tine
  readonly pulse?: 'road' | 'orbit'
  /** At rest the plucked notes lead and the held layers drop back (`restMix`). Left out: the held chord leads. */
  readonly rest?: 'notes'
  readonly arrangement: readonly TravelBar[]
  readonly opening: readonly [TravelBar, TravelBar]
  readonly reprise: Readonly<Partial<Record<number, TravelBar>>>
}

const THEMES = {
  volcanic: {
    title: 'Under the Caldera', restBpm: 64, cruiseBpm: 102, rest: 'notes',
    harmony: [[0, 1, 5, 0], [0, 3, 1, 4]],
    phrases: [
      [[0, 0, 7], [7, 1, 3], [12, 4, 7], [23, 3, 4]],
      [[2, 5, 7], [12, 4, 4], [19, 1, 7]],
      [[0, 3, 6], [10, 1, 5], [18, 0, 11]],
    ],
    register: 56, bass: [[0, 0, 4], [6, 0, 3], [10, 7, 2], [14, 4, 2]],
    kick: [0, 6, 11], snare: [8], weight: .92,
    tine: { overtone: .24, texture: .16, ring: .82 },
  },
  desert: {
    title: 'Dunes at Meridian', restBpm: 68, cruiseBpm: 100, rest: 'notes',
    harmony: [[0, 3, 6, 4], [0, 5, 3, 4]],
    phrases: [
      [[0, 0, 5], [5, 2, 3], [8, 5, 7], [21, 4, 4], [28, 2, 3]],
      [[1, 4, 7], [11, 6, 4], [16, 5, 5], [25, 3, 4]],
      [[0, 2, 5], [9, 1, 4], [16, 0, 12]],
    ],
    register: 62, bass: [[0, 0, 5], [7, 4, 2], [10, 0, 3], [14, 2, 2]],
    kick: [0, 7, 12], snare: [6, 14], weight: .72,
    tine: { overtone: .17, texture: .14, ring: .86 },
  },
  alpine: {
    // High Pass: D–A–E and the answer at beat six, transposed into the world's mode.
    // The road ostinato's 0/.77/1.54/2/2.77/3.48 beats sit at 0/3/6/8/11/14 here.
    title: 'High Pass', restBpm: 78, cruiseBpm: 110, rest: 'notes',
    harmony: [[0, 5, 2, 6], [0, 5, 3, 6]],
    phrases: [
      [[0, 0, 5], [6, 4, 5], [12, 1, 8], [24, 2, 3], [28, -1, 3]],
      [[2, 4, 5], [8, 6, 5], [14, 3, 7], [24, 1, 7]],
      [[0, 7, 6], [8, 6, 5], [14, 4, 5], [21, 1, 4], [26, 0, 6]],
    ],
    register: 60, bass: [[0, 0, 3], [3, 0, 3], [6, 7, 1], [8, 0, 3], [11, 4, 2], [14, 7, 1]],
    kick: [0, 6, 10], snare: [4, 12], weight: .92,
    tine: { overtone: .21, texture: .1, ring: .92 }, pulse: 'road',
  },
  archipelago: {
    // Glass Cavern's three-note question, answered in a lilting rhythm instead of a close echo.
    title: 'Tidal Lanterns', restBpm: 65, cruiseBpm: 94, rest: 'notes',
    harmony: [[0, 5, 3, 4], [0, 3, 1, 4]],
    phrases: [
      [[0, 0, 5], [5, 4, 4], [10, 1, 6], [19, 5, 5], [26, 3, 5]],
      [[2, 7, 6], [9, 5, 4], [16, 3, 5], [23, 2, 7]],
      [[0, 4, 5], [7, 2, 5], [14, 1, 5], [20, 0, 10]],
    ],
    register: 65, bass: [[0, 0, 6], [8, 4, 3], [13, 2, 2]],
    kick: [0, 10], snare: [12], weight: .58,
    tine: { overtone: .13, texture: .065, ring: 1.04 },
  },
  ice: {
    title: 'The Blue Meridian', restBpm: 58, cruiseBpm: 86, rest: 'notes',
    harmony: [[0, 1, 5, 4], [0, 6, 3, 1]],
    phrases: [
      [[0, 7, 7], [8, 3, 5], [16, 4, 7], [25, 0, 6]],
      [[1, 6, 7], [10, 7, 8], [23, 2, 7]],
      [[0, 3, 7], [12, 1, 6], [21, 0, 10]],
    ],
    register: 68, bass: [[0, 0, 7], [9, 4, 4], [14, 7, 2]],
    kick: [0, 9], snare: [8], weight: .54,
    tine: { overtone: .28, texture: .065, ring: 1.16 },
  },
  obsidian: {
    // Glass Cavern: D–A–E, then lower replies tucked behind each of the three notes.
    title: 'Glass Cavern', restBpm: 64, cruiseBpm: 91,
    harmony: [[0, 5, 0, 4], [0, 1, 5, 0]],
    phrases: [
      [[0, 0, 5], [4, 4, 5], [8, 1, 8], [20, -3, 6]],
      [[0, 4, 5], [5, 2, 6], [12, 1, 7], [24, -2, 7]],
      [[0, 0, 5], [4, 4, 5], [8, 1, 7], [17, 0, 12]],
    ],
    register: 67, bass: [[0, 0, 8], [10, 4, 4], [15, 7, 1]],
    kick: [0, 10], snare: [8], weight: .48,
    tine: { overtone: .19, texture: .055, ring: 1.13 },
  },
  badlands: {
    title: 'Red Mesa', restBpm: 70, cruiseBpm: 106,
    harmony: [[0, 4, 3, 6], [0, 2, 5, 4]],
    phrases: [
      [[0, 0, 4], [4, -1, 3], [7, 2, 4], [12, 4, 7], [25, 6, 4]],
      [[0, 5, 7], [9, 3, 4], [14, 2, 4], [20, 4, 7]],
      [[0, 6, 5], [8, 4, 4], [13, 2, 4], [20, 0, 11]],
    ],
    register: 57, bass: [[0, 0, 3], [4, 7, 2], [7, 0, 3], [12, 4, 3]],
    kick: [0, 5, 11], snare: [8, 15], weight: .9,
    tine: { overtone: .26, texture: .19, ring: .74 },
  },
  moon: {
    // After Orbit: D–A–E roughly 1.4 beats apart. The lower line answers only after the rest.
    title: 'After Orbit', restBpm: 58, cruiseBpm: 75, rest: 'notes',
    harmony: [[0, 5, 2, 6], [0, 1, 5, 4]],
    phrases: [
      [[0, 0, 7], [6, 4, 7], [12, 1, 11]],
      [[3, 2, 7], [9, 6, 7], [15, 3, 13]],
      [[0, 4, 8], [11, 1, 8], [22, 0, 10]],
    ],
    register: 60, bass: [[0, 0, 13]],
    kick: [0], snare: [], weight: .38,
    tine: { overtone: .12, texture: .045, ring: 1.22 }, pulse: 'orbit',
  },
  swamp: {
    title: 'Lights in the Mire', restBpm: 62, cruiseBpm: 88,
    harmony: [[0, 5, 1, 4], [0, 2, 3, 5]],
    phrases: [
      [[0, 0, 7], [9, 3, 5], [15, 2, 5], [24, 5, 7]],
      [[3, 4, 6], [11, 1, 5], [18, 6, 9]],
      [[0, 5, 7], [10, 3, 4], [16, 1, 6], [25, 0, 6]],
    ],
    register: 55, bass: [[0, 0, 5], [7, 2, 3], [12, 4, 3]],
    kick: [0, 7, 13], snare: [10], weight: .62,
    tine: { overtone: .11, texture: .12, ring: .94 },
  },
  ares: {
    title: 'The Last Relay', restBpm: 60, cruiseBpm: 97, rest: 'notes',
    harmony: [[0, 6, 3, 4], [0, 4, 5, 1]],
    phrases: [
      [[0, 4, 5], [5, 0, 5], [11, 6, 5], [19, 5, 7], [28, 3, 3]],
      [[0, 7, 8], [12, 4, 5], [20, 6, 5], [27, 5, 4]],
      [[0, 4, 6], [9, 3, 5], [17, 1, 5], [24, 0, 8]],
    ],
    register: 62, bass: [[0, 0, 5], [5, 4, 3], [10, 0, 3], [14, 7, 2]],
    kick: [0, 5, 12], snare: [8, 14], weight: .73,
    tine: { overtone: .2, texture: .125, ring: .98 },
  },
} as const satisfies Record<Exclude<SoundscapeTarget, 'lobby'>, Omit<WorldTheme, 'arrangement' | 'opening' | 'reprise'>>

const themeByProfile = new Map<string, WorldTheme>()
for (const target of Object.keys(THEMES) as (keyof typeof THEMES)[]) {
  const theme: WorldTheme = {
    ...THEMES[target], arrangement: WORLD_ARRANGEMENTS[target],
    opening: WORLD_OPENINGS[target], reprise: WORLD_REPRISES[target],
  }
  for (const profile of SOUNDSCAPE_CATALOG[target]) themeByProfile.set(profile.id, theme)
}

/** Layers whose level differs while a `rest: 'notes'` world is at rest, as the owner chose by ear (#1973). */
const REST_NOTES: Partial<Record<SoundscapeLayer, number>> = {
  pad: 0.35, drone: 0.35, choir: 0.35, organ: 0.35, strings: 0.35, pluck: 1.4,
}
/** Travel by which the full arrangement is back: where the travelling bars begin (Composer.ts). */
const REST_GONE = 0.23

/**
 * A layer's level at rest, as a multiplier: 1 wherever the world has no arrangement of its own for
 * rest. It eases back to 1 as the vehicle gets under way, and for a release, which wants every layer.
 */
export function restMix(world: WorldTheme | null, layer: SoundscapeLayer, travel: number, release: number): number {
  const at = world?.rest === 'notes' ? REST_NOTES[layer] : undefined
  if (at === undefined) return 1
  const under = Math.max(0, Math.min(1, travel / REST_GONE)) || 0, peak = Math.max(0, Math.min(1, release)) || 0
  return 1 + (at - 1) * (1 - under * under * (3 - 2 * under)) * (1 - peak)
}

/** The four soundscape profiles of a world share its composition and keep their own arrangements. */
export function worldThemeFor(profile: SoundscapeProfile | null): WorldTheme | null {
  return profile ? themeByProfile.get(profile.id) ?? null : null
}
