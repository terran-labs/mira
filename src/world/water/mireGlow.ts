/**
 * The Mire's water by night (issue #402): living light in the murk, so a dive after dark is a
 * place with a floor, slopes and landmarks, not a black screen. Five things, all the Mire's own
 * olive, jade and amber, none of them neon:
 *
 *   murk       the water column itself glows faintly, in slow drifting patches
 *   bands      suspended algae gather in level strata between 15 and 60 m down, and a mist of
 *              light lies over the bed
 *   biofilm    mottled mats on the bed and on anything facing up, and their light on the
 *              undersides of what hangs over them
 *   veils      the motes round the camera become drifting clusters of plankton, each pulsing
 *              on its own slow rhythm (motes.ts)
 *   vents      wisps of glowing gas rising from the bed's fissures, and a warm green sheen on
 *              the underside of the surface
 *
 * Only in the Mire, only by night, only in water, and only with `water.mireNightGlow` on: one
 * strength (mireGlowStrength) multiplies all of it, so by day, on any other world and in lava
 * the picture is exactly as it was. All of it is drawn inside the underwater fog node
 * (underwater.ts) and the existing mote batch, behind that one uniform: no mesh, pass, texture
 * or shader variant is added, and switching it or a quality level builds nothing.
 */
import { Vector4 } from 'three/webgpu'
import { renderGroup, uniform } from 'three/tsl'
import { RECIPE_IDS } from '../../../shared/recipes'

type N = any // TSL node

/** terrain.look of the Mire (shared/recipes.ts calls it 'swamp'). */
export const MIRE_LOOK = RECIPE_IDS.indexOf('swamp')

/** Linear colours. Jade for the water and the plankton, olive for the deep murk, amber for the warm notes. */
export const MIRE_JADE: readonly [number, number, number] = [0.16, 0.62, 0.36]
export const MIRE_OLIVE: readonly [number, number, number] = [0.3, 0.42, 0.12]
export const MIRE_AMBER: readonly [number, number, number] = [0.72, 0.5, 0.14]

/** Sine of the sun's height over which the glow comes up as daylight goes: none by day, full by night. */
export const MIRE_NIGHT_FROM = 0.3, MIRE_NIGHT_TO = -0.08

const smooth = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t) }

/** How much of the night's glow is out for a sun this high: 0 in daylight, 1 once it is dark. */
export function mireNight(sunY: number): number {
  return Number.isFinite(sunY) ? smooth(MIRE_NIGHT_FROM, MIRE_NIGHT_TO, sunY) : 0
}

export interface MireGlowState {
  /** water.mireNightGlow, 0 to 1. */
  setting: number
  /** terrain.look. */
  look: number
  /** Sine of the sun's height. */
  sunY: number
  /** What the camera's lens is in. */
  kind: 'water' | 'lava' | null
}

/** The one strength everything is multiplied by, 0 to 1. 0 off the Mire, by day and out of water. */
export function mireGlowStrength(s: MireGlowState): number {
  if (s.look !== MIRE_LOOK || s.kind !== 'water' || !(s.setting > 0)) return 0
  return Math.min(1, s.setting) * mireNight(s.sunY)
}

/** Depths below the surface the algal strata lie at, metres, and each one's half thickness. */
export const ALGAL_BANDS: readonly (readonly [number, number])[] = [[18, 3.2], [33, 4.5], [51, 6]]
/** The strata begin and end here: none in the shallows, none below the deepest bed. */
export const ALGAL_FROM = 12, ALGAL_TO = 64

const ALGAL_INV0 = 1 / ALGAL_BANDS[0][1]
const ALGAL_INV1 = 1 / ALGAL_BANDS[1][1]
const ALGAL_INV2 = 1 / ALGAL_BANDS[2][1]
const ALGAL_AT0 = ALGAL_BANDS[0][0]
const ALGAL_AT1 = ALGAL_BANDS[1][0]
const ALGAL_AT2 = ALGAL_BANDS[2][0]

/** How much suspended algae hangs at a depth below the surface, 0 to 1: level bands, soft edged. */
export function algalBands(depth: number): number {
  if (!(depth > ALGAL_FROM && depth < ALGAL_TO)) return 0
  const d0 = (depth - ALGAL_AT0) * ALGAL_INV0
  const d1 = (depth - ALGAL_AT1) * ALGAL_INV1
  const d2 = (depth - ALGAL_AT2) * ALGAL_INV2
  const amount = Math.exp(-d0 * d0) + Math.exp(-d1 * d1) + Math.exp(-d2 * d2)
  return Math.min(1, amount) * smooth(ALGAL_FROM, ALGAL_FROM + 4, depth) * (1 - smooth(ALGAL_TO - 6, ALGAL_TO, depth))
}

/** The mist over the bed reaches this high, metres, and thins to a third every MIST_FALLOFF. */
export const MIST_HEIGHT = 14, MIST_FALLOFF = 4.5

/** How much luminous mist hangs at a height over the bed, 0 to 1: thickest on the floor, gone by MIST_HEIGHT. */
export function seabedMist(height: number): number {
  if (!(height >= 0 && height < MIST_HEIGHT)) return 0
  return Math.exp(-height / MIST_FALLOFF) * (1 - smooth(MIST_HEIGHT * 0.6, MIST_HEIGHT, height))
}

/**
 * Metres of a sight line that lie inside the mist: a line of length `distance` ending on the
 * bed, falling at `viewY` (the vertical part of its unit direction). A level line runs through
 * the mist for longest; the length is bounded so a grazing line cannot go to infinity.
 */
export function mistPath(distance: number, viewY: number): number {
  return Math.max(0, Math.min(distance, MIST_HEIGHT / Math.max(Math.abs(viewY), 0.12)))
}

/**
 * The biofilm's mottling at a place on the bed, 0 to 1: broad mats with bare mud between them.
 * The shader works out the same sum of waves, so this is what a tool or test reads.
 */
export function biofilmMats(x: number, z: number): number {
  const a = Math.sin(x * 0.19 + Math.sin(z * 0.13) * 1.7) * Math.sin(z * 0.23 - Math.sin(x * 0.11) * 1.3)
  const b = Math.sin(x * 0.71 + z * 0.37) * Math.sin(z * 0.83 - x * 0.29)
  return smooth(0.08, 0.62, a * 0.72 + b * 0.28 + 0.22)
}

/** Most the glow adds to a pixel, linear, at full strength: bright enough to read by, never a lamp. */
export const MURK_LEVEL = 0.028, BAND_LEVEL = 0.05, MIST_LEVEL = 0.06, BIOFILM_LEVEL = 0.11, BOUNCE_LEVEL = 0.05, UNDERSIDE_LEVEL = 0.12, VENT_LEVEL = 0.16

/** A vent's wisp: how wide at the bed and how much wider it grows per metre of rise, and how high it reaches. */
export const VENT_RADIUS = 0.7, VENT_SPREAD = 0.09, VENT_HEIGHT = 22
/** Vents the fog draws at once: the nearest to the camera. */
export const VENT_COUNT = 4

/** How bright a vent's wisp is at a height over its fissure and a distance from its axis, 0 to 1. */
export function ventWisp(height: number, radial: number): number {
  if (!(height > 0 && height < VENT_HEIGHT)) return 0
  const radius = VENT_RADIUS + height * VENT_SPREAD
  const q = radial / radius
  return Math.exp(-q * q) * smooth(0, 1.5, height) * (1 - smooth(VENT_HEIGHT * 0.45, VENT_HEIGHT, height))
}

/**
 * A plankton mote's pulse at a time, 0 to 1, from its own two seeds: a calm low glow most of the
 * time and a slow swell now and then, on a period of its own (11 to 29 s) so no two keep time.
 */
export function planktonPulse(time: number, seedA: number, seedB: number): number {
  const period = 11 + seedA * 18
  const s = Math.sin((time / period + seedB) * Math.PI * 2) * 0.5 + 0.5
  return 0.22 + 0.78 * s * s * s * s
}

/**
 * What the glow adds to the water's colour where no surface is drawn to carry it: the sky seen
 * up through the water is tinted by one colour (AlienSkyMesh's underwater seam), so it takes
 * the murk, the bands at the lens's depth and the surface's sheen as one even light. Without it
 * the gaps between the waves overhead stay black against a glowing sea.
 */
const MURK_BASE_R = MIRE_OLIVE[0] * MURK_LEVEL * 0.7
const MURK_BASE_G = MIRE_OLIVE[1] * MURK_LEVEL * 0.7
const MURK_BASE_B = MIRE_OLIVE[2] * MURK_LEVEL * 0.7
const SHEEN_R = MIRE_JADE[0] * 0.65 + MIRE_AMBER[0] * 0.35
const SHEEN_G = MIRE_JADE[1] * 0.65 + MIRE_AMBER[1] * 0.35
const SHEEN_B = MIRE_JADE[2] * 0.65 + MIRE_AMBER[2] * 0.35

export function mireSkyGlow(strength: number, depth: number, extinction: number, out: [number, number, number] = [0, 0, 0]): [number, number, number] {
  const bands = algalBands(depth) * BAND_LEVEL * 0.5
  const sheen = Math.exp(-Math.max(0, depth) * Math.max(0, extinction)) * UNDERSIDE_LEVEL * 0.65
  out[0] = strength * (MURK_BASE_R + MIRE_JADE[0] * bands + SHEEN_R * sheen)
  out[1] = strength * (MURK_BASE_G + MIRE_JADE[1] * bands + SHEEN_G * sheen)
  out[2] = strength * (MURK_BASE_B + MIRE_JADE[2] * bands + SHEEN_B * sheen)
  return out
}

// One set of uniforms for the page: the underwater fog writes them, the fog and the motes read them.
export const mireGlowUniforms = {
  strength: uniform(0).setGroup(renderGroup) as N,
  /** The nearest vents: x, bed height, z, and 1 where the slot holds one. */
  vents: Array.from({ length: VENT_COUNT }, () => uniform(new Vector4(0, -1e6, 0, 0)).setGroup(renderGroup) as N),
}

const _order: number[] = []
const _dist: number[] = []
const _wx: number[] = []
const _wz: number[] = []

/** Write the nearest `VENT_COUNT` submerged vents to the uniforms. No allocation once warm. */
export function setMireVents(sites: readonly { x: number; y: number; z: number }[] | undefined, camX: number, camZ: number, surface: number, wrap = 0): void {
  const slots = mireGlowUniforms.vents
  const n = sites?.length ?? 0
  const invWrap = wrap > 0 ? 1 / wrap : 0
  const maxY = surface - 2
  let count = 0
  for (let i = 0; i < n; i++) {
    const s = sites![i]
    if (s.y >= maxY) continue
    let dx = s.x - camX, dz = s.z - camZ
    if (invWrap > 0) { dx -= Math.round(dx * invWrap) * wrap; dz -= Math.round(dz * invWrap) * wrap }
    _order[count] = i
    _dist[count] = dx * dx + dz * dz
    _wx[count] = camX + dx
    _wz[count] = camZ + dz
    count++
  }
  // A few sites at most: a partial selection of the nearest is cheaper than a sort.
  for (let k = 0; k < slots.length; k++) {
    let best = -1, bestD = Infinity
    for (let j = k; j < count; j++) { const d = _dist[j]; if (d < bestD) { bestD = d; best = j } }
    const v = slots[k].value as Vector4
    if (best < 0) { v.set(0, -1e6, 0, 0); continue }
    const idx = _order[best], wx = _wx[best], wz = _wz[best]
    if (best !== k) {
      _order[best] = _order[k]; _dist[best] = _dist[k]; _wx[best] = _wx[k]; _wz[best] = _wz[k]
    }
    v.set(wx, sites![idx].y, wz, 1)
  }
}
