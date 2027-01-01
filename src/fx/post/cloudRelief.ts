/**
 * Shape and self-shadow of the low cloud deck (#954, after #859): the numbers behind `post.cloudShape`, which
 * chooses what the march (cloudStrata.ts) is built with. No three.js here, so any slice can read it.
 *
 *   0  the deck as it was: the same shader, not the new one with its terms at zero
 *   1  a solid body with a lit side and a dark side (post.cloudBody, post.cloudSelfShadow)
 *   2  and billows: round heads and lumps, with a silver edge against the sun (cloudBillows.ts)
 *   3  the same with knobs of 16 m on the heads, where a level takes OUTLINE_STEPS march steps or more; it then takes KNOB_STEPS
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
 * The billows move the surface itself. They were first carved out of the cloud by the noise's own cells, which could
 * go no deeper than a tenth of it and did not show. They are now baked into a volume of their own that holds as much
 * cloud as before (cloudBillows.ts), read in place of the shape noise: no texture read, step or pass is added.
 *
 * A march of OUTLINE_STEPS or more draws them in the outline. Under that a step is as long as a head is wide, and in a
 * model of the march over Alpine (#954, 24 December 2026) outlines with billows crawled 6 to 72 percent more than shape 1's at 12
 * and 16 steps as the view turned, and at 24 steps 5 to 7 percent less with shape 2. There the eye keeps the plain outline and
 * the sun's taps and the folds take the billows, so the same heads are drawn in light alone.
 *
 * Close up, shape 2's heads are smooth and read as cotton wool. Shape 3's knobs are what a finer march can still draw
 * steadily: more steps, and no texture read that shape 2 does not make near an edge too.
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

/** How deep the cell noise cuts creases into the shape noise, for the march and for the billows baked on what it leaves. */
export const CREASE_CUT = 0.6
/** From this many march steps the eye sees the billows in a cloud's outline; under it in light and folds alone. */
export const OUTLINE_STEPS = 24
/**
 * The steps a march takes for the knobs of post.cloudShape 3, where it would take OUTLINE_STEPS or more without them. In
 * the model of the march (#954), knobs of 16 m crawl up to 45 percent more than shape 1's plain outline at 24 steps. At
 * 32 they crawl 1 to 21 percent less than shape 1 does at 24. That is against shape 1, whose bodies are as solid, and not
 * against shape 0: its cloud is thin and faint, and in the same model shape 3 crawls 6 to 7 times as much as it over
 * Alpine and about twice as much in Swamp, some 0.3 percent of a sunlit cloud's brightness. A march under OUTLINE_STEPS
 * keeps its steps and has no knobs, and no graphics level under them has a shape (quality.ts).
 */
export const KNOB_STEPS = 32
/**
 * What a metre into a cloud is in the units its shape is cut in, for post.cloudSoftEdge. At a rim the baked heads climb 0.022 a
 * metre and the lumps 0.017 (BILLOWS, twice `steep` over a ball's radius).
 */
export const SOFT_SLOPE = 0.02
/** The march steps for a level's own `steps` and a post.cloudShape. */
export const stepsForShape = (steps: number, shape: number): number => shape === 3 && steps >= OUTLINE_STEPS ? Math.max(steps, KNOB_STEPS) : steps
/**
 * How fast each cell size (120, 60 and 30 m) goes flat as a pixel of the march outgrows it, per unit of blur, which
 * is 0 up to a pixel 4 m across and 0.2 at 16 m: gone by pixels of 16, 8 and 6 m. Heads fade as the 60 m cells and
 * lumps as the 30 m ones, for the eye, the sun taps and the shade in folds together: detail finer than a pixel
 * shimmers, and stable beats detailed.
 *
 * A march step takes STEP_FADE of what it takes from a wisp (nothing up to 30 m, 0.2 of blur at 110 m). In a model of
 * the march over Alpine, checked against real frames (#954, 24 December 2026), it matters at 12 steps alone: with none
 * of it brightness is 7 to 10 percent noisier, with the whole of it folds lose the most relief. Swamp's steps are too
 * short for it to act.
 */
export const CELL_FADE = [5, 15, 30] as const, STEP_FADE = 0.5

/** The arithmetic a formula shared with the shader is written in: `T` is a number, or a shader node in cloudStrata.ts. */
export interface Arithmetic<T> { of(v: number): T; add(a: T, b: T): T; sub(a: T, b: T): T; mul(a: T, b: T): T; clamp01(v: T): T }
export const NUMBERS: Arithmetic<number> = { of: v => v, add: (a, b) => a + b, sub: (a, b) => a - b, mul: (a, b) => a * b, clamp01: v => Math.max(0, Math.min(1, v)) }

// Light ---------------------------------------------------------------------------------------

/** Cell sizes that make a fold, and the values between which a sample goes from the bottom of one to open. */
export const FOLD_WEIGHTS = [0.45, 0.35, 0.2] as const, FOLD_FROM = 0.38, FOLD_TO = 0.6
/**
 * The shade that folds too fine to see fade to: the average of the folds one does see (0.32 to 0.34 in a fine march
 * over Alpine, 25 to 50 degrees up, #954). Cells flattened to their middle value would shade as a fold of 0.57, so distant
 * cloud, and cloud marched in fewer steps, would come out darker.
 */
export const FOLD_FLAT = 0.33
/** The baked billows' creases, open to closed, and how much of a fold's shade fades with the heads and with the lumps. */
export const CREASE_FROM = 0.3, CREASE_TO = 0.9, CREASE_FADE = [0.55, 0.45] as const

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
export const RIM_PHASE = 0.72, RIM_CAP = 8, RIM_GAIN = 0.06
