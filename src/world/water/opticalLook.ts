/**
 * Two things water does to light (issue 442, water.opticalLook), as plain numbers the shader
 * copies (surface.ts, refraction.ts) and the tests hold.
 *
 * Light through a crest. A wave's crest is thin: with the sun low and behind it, sunlight comes
 * through the water and out toward the camera, and the crest glows the water's own shallow
 * colour. The shipped crest lift is the same from every side. This adds the sun's light where
 * the view looks across the waves toward the sun: the lobe is the fourth power of how nearly
 * the sight line runs against the sun's direction bent a little by the surface's normal, times
 * how high the crest stands, how low the sun is, and the sun's own strength there (the land's
 * shadow, a cloud's, the planet's night). Nothing at night and nothing looking down-sun.
 *
 * Colour lost with depth. The shipped water takes the bed's light away evenly in every colour
 * along its path through the water. Real water takes red first: a sandy shelf goes from its own
 * colour through aquamarine to the sea's blue as it deepens. Here each channel has its own rate.
 * The channel the planet's deep water is strongest in keeps the shipped rate, so nothing is ever
 * brighter than it was, and the others die faster the weaker they are in that colour: red first
 * in a blue sea, red and blue in the Mire's green. It applies where the water composites the
 * bed itself (the refraction path); where the bed shows by plain blending there is one share for
 * all three channels and this cannot act.
 *
 * The water's own colour with depth. So the same holds on every device, the water's body colour
 * (what it sends back itself, drawn everywhere) runs from the planet's shallow colour to its
 * deep one channel by channel too: the deep water's strongest channel exactly as shipped, the
 * others reaching the deep colour sooner by the same rates. A blue sea's shallows go from
 * aquamarine through teal to blue; the Mire's from olive to jade. Every channel stays between
 * the planet's own two colours, and opacity is not touched.
 */

const clamp01 = (x: number) => Math.min(1, Math.max(0, x))
const ease = (lo: number, hi: number, x: number) => { const t = clamp01((x - lo) / (hi - lo)); return t * t * (3 - 2 * t) }

/** How far the sun's direction is bent by the surface's normal before the sight line is held against it. */
export const SSS_NORMAL_BEND = 0.35
/** The glow's strength: the share of the sun's light, in the water's shallow colour, a full crest sends on at the lobe's peak. */
export const SSS_GAIN = 0.85
/** The crest height (as surface.ts's crestN, about -1 to 1) at which the glow begins and is whole. */
export const SSS_CREST: readonly [number, number] = [0.05, 0.55]
/** The sun's height (its direction's vertical part) under which the glow is whole, and over which it has gone. */
export const SSS_SUN_LOW: readonly [number, number] = [0.3, 0.75]
/** How much faster the weakest channel of the deep water dies than the strongest. */
export const ABSORB_SPREAD = 1.6
/** The shipped attenuation: a tenth of the bed's light survives one water.clarity of path. */
export const CLARITY_TENTH = 2.3

/** The lobe: 1 looking straight against the (bent) sun direction, 0 from the side and down-sun. `viewAgainstSun` is the cosine between the sight line to the camera and the reverse of the bent sun direction. */
export function sssLobe(viewAgainstSun: number): number {
  const c = clamp01(Number.isFinite(viewAgainstSun) ? viewAgainstSun : 0)
  return c * c * c * c
}
/** How much of the glow the sun's height allows: all of it low, none high, none at or under the horizon. */
export function sssSunShare(sunY: number): number {
  if (!Number.isFinite(sunY) || !(sunY > 0)) return 0
  return (1 - ease(SSS_SUN_LOW[0], SSS_SUN_LOW[1], sunY)) * ease(0, 0.04, sunY)
}
/** The glow a crest adds, as a share of the sun's light in the shallow colour. `lit` is the sun's strength there, 0 to 1. */
export function crestGlow(viewAgainstSun: number, crest: number, sunY: number, lit: number, setting = 1): number {
  if (!(setting > 0.5) || !Number.isFinite(crest + lit)) return 0
  return SSS_GAIN * sssLobe(viewAgainstSun) * ease(SSS_CREST[0], SSS_CREST[1], crest) * sssSunShare(sunY) * clamp01(lit)
}

/** Each channel's rate as a multiple of the shipped one, from the planet's deep water colour (linear rgb): 1 for its strongest channel, up to 1 + ABSORB_SPREAD for a channel it has none of. */
export function absorbRates(deep: readonly [number, number, number], out: [number, number, number] = [1, 1, 1]): [number, number, number] {
  const most = Math.max(deep[0], deep[1], deep[2])
  for (let i = 0; i < 3; i++) out[i] = most > 1e-6 && Number.isFinite(deep[i]) ? 1 + ABSORB_SPREAD * (1 - clamp01(deep[i] / most)) : 1
  return out
}
/**
 * How much of the shallow colour a channel still has where the shipped grade is `grade` (0 at
 * the surface, 1 deep): the shipped share to the power of the channel's rate. The strongest
 * channel (rate 1) is the shipped share exactly.
 */
export function bodyKeep(grade: number, rate: number): number {
  const keep = 1 - clamp01(Number.isFinite(grade) ? grade : 1)
  return Math.pow(keep, Number.isFinite(rate) && rate > 1 ? rate : 1)
}
/** The water's body colour at a grade: each channel between the planet's shallow and deep colours. With the setting off, the shipped mix. */
export function bodyColour(shallow: readonly [number, number, number], deep: readonly [number, number, number], grade: number, rates: readonly [number, number, number], setting = 1): [number, number, number] {
  const out: [number, number, number] = [0, 0, 0]
  for (let i = 0; i < 3; i++) out[i] = deep[i] + (shallow[i] - deep[i]) * bodyKeep(grade, setting > 0.5 ? rates[i] : 1)
  return out
}

/**
 * What the bed's light is multiplied by, per channel, on top of the shipped attenuation: the
 * extra each channel loses over `path` metres of water of the given clarity. 1 at no depth and
 * for the strongest channel; never above 1.
 */
export function absorbExtra(path: number, clarity: number, rates: readonly [number, number, number], setting = 1): [number, number, number] {
  if (!(setting > 0.5) || !Number.isFinite(path + clarity)) return [1, 1, 1]
  const k = -CLARITY_TENTH * Math.max(0, path) / Math.max(1e-4, clarity)
  return [Math.exp(k * (rates[0] - 1)), Math.exp(k * (rates[1] - 1)), Math.exp(k * (rates[2] - 1))]
}
