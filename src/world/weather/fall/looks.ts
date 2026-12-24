/**
 * What falls from each world's sky (#954), as its card in the lobby says (planetFacts.ts, PLANET_LORE):
 * snow on Alpine, warm rain on Archipelago, ash on Volcanic, diamond dust on Ice, glass rain on Obsidian.
 *
 * One system draws and sounds them all (FallingWeather.ts, src/audio/fallVoice.ts). A world is a row
 * here, never a branch there. Worlds whose card promises nothing that falls have no row: Desert and Moon
 * are dry, and the dust and spores of Badlands, Mars and the Mire hang in the air.
 *
 * Rain and snow fall only from cloud the sky draws; diamond dust and ash have their own sources.
 *
 * It is a look and a sound. Nothing here reaches physics.
 */
import type { RecipeId } from '../../../../shared/recipes'

/**
 * What makes it fall. 'cloud': the weather's rain at that place, from the cloud's top down: a summit that stands
 * in its cap has snow coming down through the cloud, and one that stands out of it has none.
 * 'clear': ice crystals that form in clear air, so it thins as cloud comes over. 'vents': ash, thick round
 * whatever throws it and down the wind from there (ashFall.ts), whatever the cloud does.
 */
export type FallSource = 'cloud' | 'clear' | 'vents'

/** Two layers of generated noise: a steady wash and separate grains. Levels are 0 to 1 at full fall. */
export interface FallSound {
  wash: number
  /** Middle of the wash's band, Hz, and how narrow the band is. */
  washHz: number
  washQ: number
  grains: number
  grainsHz: number
  grainsQ: number
}

export interface FallLook {
  source: FallSource
  /** Metres a second downward in still air, and the share of the wind it follows. */
  speed: number
  drift: number
  /** Diameter in metres, and how much larger the largest is as a share of it. */
  size: number
  vary: number
  /** Metres it wanders to each side, and how fast. */
  flutter: number
  flutterRate: number
  /** How far it narrows and dims as it turns over, 0 for a drop. */
  tumble: number
  /** Share of them in the nearest of the three boxes (fallMath.ts LAYERS), and in the nearest two. */
  layers: readonly [number, number]
  /** Seconds of its own motion each one is drawn along: a streak at speed, a dot at rest. A sixtieth is a film camera's. */
  exposure: number
  colour: readonly [number, number, number]
  opacity: number
  /** Share of the sky's light and of the sun or moon's it returns, and how much brighter it is toward the light. */
  sky: number
  sun: number
  forward: number
  /** How strongly it flashes as it turns in the light. */
  glint: number
  /** Share of them that glow on their own, and the colour they glow. */
  embers: number
  emberColour: readonly [number, number, number]
  /** How much of the full fall reaches low ground; above the snow line it is all of it. 1 is the same everywhere. */
  low: number
  /** Opacity of the far curtains, 0 for a fall too fine to make one. */
  veil: number
  sound: FallSound
}

export const FALL_LOOKS: Readonly<Partial<Record<RecipeId, FallLook>>> = {
  // "Snowfall, Heavy above the tree line."
  alpine: {
    source: 'cloud', speed: 1.35, drift: 1, size: 0.011, vary: 1.1, flutter: 0.3, flutterRate: 1.1, tumble: 0.5, layers: [0.3, 0.7], exposure: 0.005,
    colour: [0.95, 0.97, 1], opacity: 1, sky: 0.88, sun: 0.04, forward: 0.8, glint: 0.12, embers: 0, emberColour: [0, 0, 0],
    low: 0.45, veil: 0.1,
    sound: { wash: 0.16, washHz: 620, washQ: 0.45, grains: 0.02, grainsHz: 3200, grainsQ: 1.2 },
  },
  // "Warm rain, Brief, most afternoons."
  archipelago: {
    source: 'cloud', speed: 8.6, drift: 0.85, size: 0.003, vary: 0.6, flutter: 0, flutterRate: 0, tumble: 0, layers: [0.55, 1], exposure: 1 / 60,
    colour: [0.86, 0.94, 0.98], opacity: 0.85, sky: 0.85, sun: 0.02, forward: 2, glint: 0, embers: 0, emberColour: [0, 0, 0],
    low: 1, veil: 0.08,
    sound: { wash: 0.6, washHz: 2600, washQ: 0.35, grains: 0.42, grainsHz: 1900, grainsQ: 2.2 },
  },
  // "Ashfall, Grey, warm and constant."
  volcanic: {
    source: 'vents', speed: 0.55, drift: 0.9, size: 0.012, vary: 1.3, flutter: 0.42, flutterRate: 0.7, tumble: 0.6, layers: [0.3, 0.7], exposure: 0.005,
    colour: [0.3, 0.285, 0.275], opacity: 0.9, sky: 0.7, sun: 0.04, forward: 0.4, glint: 0, embers: 0.05, emberColour: [3.2, 0.85, 0.16],
    low: 1, veil: 0.06,
    sound: { wash: 0.09, washHz: 1500, washQ: 0.6, grains: 0.05, grainsHz: 4200, grainsQ: 3 },
  },
  // "Diamond dust, Ice crystals from a clear sky."
  ice: {
    source: 'clear', speed: 0.28, drift: 0.8, size: 0.005, vary: 0.8, flutter: 0.22, flutterRate: 0.8, tumble: 0.3, layers: [0.5, 1], exposure: 0.005,
    colour: [0.86, 0.94, 1], opacity: 0.6, sky: 0.8, sun: 0.1, forward: 1.2, glint: 2.4, embers: 0, emberColour: [0, 0, 0],
    low: 1, veil: 0,
    sound: { wash: 0, washHz: 3000, washQ: 0.6, grains: 0.11, grainsHz: 6200, grainsQ: 14 },
  },
  // "Glass rain, Fine, sharp and rare."
  obsidian: {
    source: 'cloud', speed: 7.2, drift: 0.7, size: 0.003, vary: 0.7, flutter: 0, flutterRate: 0, tumble: 0, layers: [0.55, 1], exposure: 1 / 60,
    colour: [0.95, 0.72, 0.9], opacity: 0.8, sky: 0.7, sun: 0.06, forward: 1.4, glint: 1.6, embers: 0, emberColour: [0, 0, 0],
    low: 1, veil: 0.03,
    sound: { wash: 0.14, washHz: 5200, washQ: 0.7, grains: 0.34, grainsHz: 5400, grainsQ: 12 },
  },
}

/** What falls on a world, or null where nothing does. */
export const fallLookFor = (recipe: RecipeId | null | undefined): FallLook | null => (recipe && FALL_LOOKS[recipe]) || null

const unit = (v: number) => (v > 0 ? (v < 1 ? v : 1) : 0)
const smooth = (lo: number, hi: number, v: number) => { const t = unit((v - lo) / (hi - lo)); return t * t * (3 - 2 * t) }

/** Metres below the top over which the fall begins. */
export const TOP_FADE = 40
/** Metres to each side of the snow line over which a fall that is heavier up high grows to all of itself. */
export const LINE_FADE = 60
/** Cover at which diamond dust begins to thin, and at which there is none. */
export const CLEAR_COVER = [0.25, 0.6] as const

/** What the fall is worked out from at one place. */
export interface FallPlace {
  /** The weather there: weatherState.ts `at`. */
  rain: number; cover: number
  /** Height it falls from: the top of the cloud, or of the ash plume. */
  top: number
  /** Share of the ash that lands here (ashFall.ts ashShare). */
  ash: number
  /** World height, and the height of the snow line. */
  y: number; snowLine: number
  /** How closed in the place is, 0 open to 1 deep in a cave. */
  enclosure: number
  /** Whether it is under water or lava. */
  submerged: boolean
}

/** How hard it falls at a place, 0 none to 1 all of it. `hold` at 0 or above stands in for the weather, for films. */
export function fallAmount(look: FallLook | null, p: FallPlace, hold = -1): number {
  if (!look || p.submerged) return 0
  const fromSky = hold >= 0 ? hold
    : look.source === 'vents' ? p.ash
      : look.source === 'clear' ? 1 - smooth(CLEAR_COVER[0], CLEAR_COVER[1], p.cover)
        : p.cover > 0 ? p.rain : 0
  // It begins at the top. Held for a film it keeps to that too: no snow above the clouds.
  const under = look.source !== 'clear' && Number.isFinite(p.top) ? 1 - smooth(p.top - TOP_FADE, p.top, p.y) : 1
  const high = look.low < 1 && Number.isFinite(p.snowLine) ? smooth(p.snowLine - LINE_FADE, p.snowLine + LINE_FADE, p.y) : 1
  const amount = unit(fromSky) * under * (look.low + (1 - look.low) * high) * (1 - unit(p.enclosure))
  return Number.isFinite(amount) ? amount : 0
}
