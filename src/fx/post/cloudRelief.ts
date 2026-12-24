/**
 * Shape and self-shadow of the low cloud deck (#954, after #859): the numbers behind `post.cloudShape`, which
 * chooses what the march (cloudStrata.ts) is built with. No three.js here, so any slice can read it.
 *
 *   0  the deck as it was: the same shader, not the new one with its terms at zero
 *   1  a solid body with a lit side and a dark side (post.cloudBody, post.cloudSelfShadow)
 *   2  and domed heads over a flat base, with a silver edge against the sun (post.cloudBillowDomes, post.cloudSilverEdge)
 *   3  and lumps on the heads (post.cloudBillowLumps)
 *
 * The owner, 23 December 2026, shown three looks tuned from the settings there were: "None is enough: build
 * real billow detail into the shapes". The deck read as flat for three reasons, none of them noise:
 *
 *   mist   Alpine's deck has a density of 0.16. A sight line went some 160 m into a cloud 200 m thick before
 *          it was mostly absorbed, so a fold 30 m deep was averaged with everything behind it. `post.cloudBody`
 *          makes the body of a thin deck solid enough to have a surface.
 *   fill   In Alpine's daylight an even cream floor was laid over whatever the march had shaded, up to
 *          64 percent of it inside a body, and the lit cloud above bled light into every base.
 *          `post.cloudSelfShadow` takes most of both away while the sun is high.
 *   taps   With two sun taps the nearest stood 30 to 40 m off at midday over Alpine and nearly twice that at dusk, and
 *          cloud was all or nothing to it. It now stands about 18 m off at any hour, with two taps or three, and
 *          sees how deep it is, so shade grades over a head.
 *
 * `post.cloudBillowDomes` and `post.cloudBillowLumps` move the surface itself. Both use the channels of the one
 * shape read a sample already makes, so the sun taps see the same heads and lumps the eye does and they shade
 * each other. Nothing here adds a texture read, a step, a pass or a texture.
 */

/** What post.cloudShape asks for, as a whole step. Only the deck cut from baked noise (cloud look 2) has shapes. */
export function cloudShapeStep(setting: unknown, look = 2): 0 | 1 | 2 | 3 {
  const n = Math.round(Number(setting))
  return look >= 2 && n > 0 ? Math.min(3, n) as 1 | 2 | 3 : 0
}

// What counts as a body (its density is cloudMedium.ts cloudBodyDensity) -----------------------

/**
 * The density at which cloud starts to be a body, with a lit side, a dark side and an edge, and at which it is one.
 * Thinner cloud is mist or a wisp and keeps the light it had: a sample inside a solid deck, and the whole of a deck
 * as thin as Alpine's own 0.16, so with post.cloudBody at 0 that deck is lit as it is without relief.
 */
export const SOLID_FROM = 0.2, SOLID_TO = 0.5
/** How much of a body cloud of this density is, 0 to 1. */
export function solidShare(density: number): number {
  const t = Math.max(0, Math.min(1, (density - SOLID_FROM) / (SOLID_TO - SOLID_FROM)))
  return t > 0 ? t * t * (3 - 2 * t) : 0
}

// Shape ---------------------------------------------------------------------------------------

/**
 * Domes and lumps are carved out of the cloud there is and nothing is ever added, so no cloud stands where the deck
 * without them is clear, and whatever takes its cover from the weather map alone (a painted deck, a light map)
 * never misses one. Nor may they thin the sky: at least nine tenths of the cloud stays wherever it is thick or thin.
 *
 * So the cuts are narrow and deep. Only the borders between cells are cut, where a cell channel is under these values
 * (about the lowest quarter of it), and by a share of the room the column has: from what it must clear up to ROOM,
 * where the noise all but runs out. A column that is nearly clear is hardly cut, and past ROOM not at all. The shape
 * rises about 0.1 in 7 m, so by arithmetic the deepest creases go 10 to 30 m into a thick cloud and 3 to 10 at its top.
 */
export const DOME_CUT = 3, DOME_TOP = 0.42, LUMP_CUT = 3.5, LUMP_TOP = 0.41, ROOM = 1.03
/** What a cell channel is flattened to as a pixel or a step outgrows it: its middle value, which is not cut. */
export const CELL_MIDDLE = 0.48
/** The two finer cell sizes (60 m and 30 m) in a lump. */
export const LUMP_WEIGHTS = [0.6, 0.4] as const
/**
 * How fast each cell size (120, 60 and 30 m) goes flat as a pixel of the march outgrows it, per unit of blur, which
 * is 0 up to a pixel 4 m across and 0.2 at 16 m: gone by pixels of 16, 8 and 6 m. Lumps, the shade in folds and the
 * lumps the sun taps see all fade by this together: detail finer than a pixel shimmers, and stable beats detailed.
 * The heads themselves are as large as the shape's own and stay with it.
 *
 * A march step takes STEP_FADE of what it takes from a wisp (nothing up to 30 m, 0.2 of blur at 110 m). At the whole of
 * it, the 16 steps of High lost every 60 m lump from cloud lower than about 30 degrees. At none of it a model of the
 * march over Alpine (#954, 24 December 2026) had brightness flicker 30 to 42 percent more at 12 steps and 10 to 33 at
 * 16; at half, up to about 10 percent more, for less crawl as the view turns and more relief.
 */
export const CELL_FADE = [5, 15, 30] as const, STEP_FADE = 0.5

/** The arithmetic a formula shared with the shader is written in: `T` is a number, or a shader node in cloudStrata.ts. */
export interface Arithmetic<T> { of(v: number): T; add(a: T, b: T): T; sub(a: T, b: T): T; mul(a: T, b: T): T; max(a: T, b: T): T }
const NUMBERS: Arithmetic<number> = { of: v => v, add: (a, b) => a + b, sub: (a, b) => a - b, mul: (a, b) => a * b, max: Math.max }

/**
 * How much more of the shape noise a sample must clear with domes and lumps than the `needed` it must without,
 * never less than 0. `within` is its height in its own cloud (0 base, 1 top), so a base stays one flat floor and the
 * heads part toward the top; `cells` are the shape's three cell channels. `lumps` is null in a build without them,
 * which then holds none of their code. The one formula: the march calls it with nodes, a test with numbers.
 */
export function carve<T>(m: Arithmetic<T>, needed: T, within: T, cells: readonly [T, T, T], domes: T, lumps: T | null): T {
  const under = (top: number, v: T): T => m.max(m.of(0), m.sub(m.of(top), v))
  let cut = m.mul(m.mul(m.mul(under(DOME_TOP, cells[0]), within), m.of(DOME_CUT)), domes)
  if (lumps !== null) {
    const lump = m.add(m.mul(cells[1], m.of(LUMP_WEIGHTS[0])), m.mul(cells[2], m.of(LUMP_WEIGHTS[1])))
    cut = m.add(cut, m.mul(m.mul(under(LUMP_TOP, lump), m.of(LUMP_CUT)), lumps))
  }
  return m.mul(cut, under(ROOM, needed))
}
export function cloudCarve(needed: number, within: number, cells: readonly [number, number, number], domes: number, lumps: number): number {
  return carve(NUMBERS, needed, within, cells, domes, lumps)
}

// Light ---------------------------------------------------------------------------------------

/** Cell sizes that make a fold, and the values between which a sample goes from the bottom of one to open. */
export const FOLD_WEIGHTS = [0.45, 0.35, 0.2] as const, FOLD_FROM = 0.38, FOLD_TO = 0.6
/**
 * The shade that folds too fine to see fade to: the average of the folds one does see (0.32 to 0.34 in a fine march
 * over Alpine, 25 to 50 degrees up, #954). Cells flattened to CELL_MIDDLE would shade as a fold of 0.57, so distant
 * cloud, and cloud marched in fewer steps, would come out darker.
 */
export const FOLD_FLAT = 0.33

/** With self-shadow, how much deeper than its own edge a sun tap must be to count in full. */
export const SHADE_SOFT = 0.2
/**
 * The nearest sun tap, in metres: near enough to find the fold a sample is in, far enough to leave a lit surface.
 * As a share of the light step it is kept between NEAR_LEAST and NEAR_MOST, for a deck far thicker or thinner than
 * Alpine's, whose light step is about 52 m at midday and 94 m at dusk.
 */
export const NEAR_TAP = 18, NEAR_LEAST = 0.1, NEAR_MOST = 0.5
/**
 * The sun taps after the nearest one, for two and for three of them: a level may take fewer, never look different.
 * Each row is [place, slope, share] and stands for slope * near + share of the way, near being the nearest tap's
 * place, all in light steps. That is the stretch up to half way to its neighbours, and always 3 in all, the whole
 * way the taps without relief stand for. The first row's place is the nearest tap's own.
 */
export const SUN_TAPS: Readonly<Record<2 | 3, readonly (readonly [number, number, number])[]>> = {
  2: [[0, 0.5, 0.8], [1.6, -0.5, 2.2]],
  3: [[0, 0.5, 0.45], [0.9, -0.5, 1.1], [2.2, 0, 1.45]],
}
/** The taps for one light step in metres, as [place, share] in light steps: the CPU copy of the march's. */
export function sunTaps(count: 2 | 3, lightStep: number): [number, number][] {
  const near = Math.max(NEAR_LEAST, Math.min(NEAR_MOST, NEAR_TAP / Math.max(1, lightStep)))
  return SUN_TAPS[count].map(([at, slope, share], i) => [i ? at : near, slope * near + share])
}
/**
 * Most that self-shadow takes: the sky's and the sun's light in a fold, the sun's in a base, the lit body's bleed
 * into it, the zenith's, and the even daylight fill. And what a sunlit head gains. A base keeps the horizon's glow
 * and the ground's.
 */
export const FOLD_SKY = 0.6, FOLD_SUN = 0.55, BASE_DARK = 0.5, BLEED_LESS = 0.8, OVER_LESS = 0.8, FILL_LESS = 0.9, HEAD_GAIN = 0.5

/**
 * Dark bases belong to a high sun. Between these sines of its height they fade: a low sun shines in under the
 * deck, and what it sends through the lit body is all that keeps a base peach. Without it a base has only the sky's
 * light in the planet's blue shade colour, which over a peach horizon comes out a dirty grey (Alpine at dusk:
 * about 0.18, 0.16, 0.16 against 0.32, 0.25, 0.19 before). Night cloud keeps its light for the same reason:
 * softly lit, never black (#434). The bleed comes back whole, the other darkening keeps LOW_KEEPS of itself.
 */
export const LOW_SUN_FROM = 0.08, LOW_SUN_TO = 0.35, LOW_KEEPS = 0.35

/** The silver edge: how forward its light is, its cap and its strength against the sun's. Only a body has one (solidShare). */
export const RIM_PHASE = 0.72, RIM_CAP = 8, RIM_GAIN = 0.07
