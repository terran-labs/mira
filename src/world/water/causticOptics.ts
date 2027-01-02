/**
 * The optics behind the light on the bed under water (#1469): plain numbers, no renderer.
 *
 * The owner, 27 December 2026, on the net of lines that stood in for caustics: "These caustics
 * textures are pathetic. How do we get better ones?" That net was the zero crossings of two
 * multiplied sines: lines of one width, light only ever added, one colour, the same at every depth.
 *
 * What replaces it works from the cause. The surface is a sum of small waves. A sun ray entering at
 * x is bent by the slope there and lands on the bed, `depth` below, at
 *
 *     y = x - bend * depth * grad h(x)
 *
 * Neighbouring rays that converge make the bed brighter and rays that spread make it darker, by
 * exactly 1 / |det dy/dx|. That one number gives the bright folds where the map turns over, the dim
 * troughs between them, and the way lines sharpen at a focal depth and soften below it. Nothing is
 * drawn by hand.
 *
 * Two shaders use it. The lit shader of a phone, of a desktop at Medium and of WebGL 2 works the
 * number out per pixel from seven waves (underwater.ts causticPatternWaves). A desktop at High and
 * above on WebGPU traces a grid of the surface into a small map every frame (causticMap.ts), where
 * folds overlap and add as they do in water. This file holds the waves, the shared constants and a
 * plain copy of the per-pixel number for the tests.
 */

/** How far a ray's direction turns for a unit of surface slope, small angles: 1 - 1 / 1.333. */
export const WATER_BEND = 0.25
/** Water bends the sun's ray to three quarters of its sideways part (sunCover.ts uses the same). */
export const WATER_REFRACTION = 0.75
/**
 * Red, green and blue bend by slightly different amounts: water's index runs from about 1.331 in
 * red to 1.343 in blue, which moves (1 - 1/n) by 1.3 per cent either side of green. Real water, not
 * the 2.5 times of the first study pictures.
 */
export const WATER_DISPERSION = 0.013
/** Seconds after which every wave is back where it began, so one wrapped clock drives them all. */
export const CAUSTIC_LOOP_SECONDS = 64
/**
 * The focusing depth saturates: past a few metres the per-pixel form would fold over itself into
 * rings that water never shows, because it follows only one ray to each point. The traced map has
 * no such limit and does not use this.
 */
export const CAUSTIC_FOCUS_REACH = 7
/** Added under the square root: the brightest a fold may be is 1 / sqrt of this. */
export const CAUSTIC_PIXEL_SOFT = 0.012, CAUSTIC_MAP_SOFT = 0.014
/** The most light a point may be given, as a multiple of the unfocused light. */
export const CAUSTIC_PEAK = 7

export interface CausticWave {
  /** Wave vector, radians a metre. */
  kx: number; kz: number
  /** Height of the wave, metres. */
  amp: number
  /** Phase at the start of the loop, radians. */
  phase: number
  /** Whole turns in one loop of CAUSTIC_LOOP_SECONDS. */
  turns: number
}

/** A little of the night light focuses as the sun sets. Keep direct solar shafts separate. */
export function moonCausticShare(sunY: number, nightFloor: number): number {
  if (!(sunY < 0) || !(nightFloor > 0)) return 0
  const dusk = Math.min(1, -sunY / .15)
  return Math.min(.3, nightFloor * 2) * dusk * dusk * (3 - 2 * dusk)
}

function random(seed: number): () => number {
  return () => {
    seed = seed + 0x6D2B79F5 | 0
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
}

/**
 * A small wind sea: `count` waves from `shortest` to `longest` metres, headed every way. Each wave's
 * slope falls gently with its length (k to the power -0.6) so no two or three waves decide the
 * whole pattern, which is what drew a grid in the first study. With `tile` above 0 every wave fits a
 * square of that many metres a whole number of times, so a map of the tile repeats without a seam.
 * Each wave turns a whole number of times in the loop, near the speed water gives a wave of its
 * length scaled by `pace`.
 */
export function makeCausticWaves(count: number, seed: number, tile: number, shortest: number, longest: number, slope: number, pace = 0.5): CausticWave[] {
  const next = random(seed), out: CausticWave[] = []
  for (let i = 0; i < count; i++) {
    const length = shortest * Math.pow(longest / shortest, (i + next()) / count)
    let k = 2 * Math.PI / length
    const heading = next() * Math.PI * 2
    let kx = k * Math.cos(heading), kz = k * Math.sin(heading)
    if (tile > 0) {
      let m = Math.round(kx * tile / (2 * Math.PI))
      const n = Math.round(kz * tile / (2 * Math.PI))
      if (m === 0 && n === 0) m = 1
      kx = m * 2 * Math.PI / tile; kz = n * 2 * Math.PI / tile; k = Math.hypot(kx, kz)
    }
    const amp = slope * Math.pow(k / 10.5, -0.6) / k
    const phase = next() * Math.PI * 2
    // Deep-water waves: omega squared is g k.
    const turns = Math.max(1, Math.round(Math.sqrt(9.81 * k) * pace * CAUSTIC_LOOP_SECONDS / (2 * Math.PI)))
    out.push({ kx, kz, amp, phase, turns })
  }
  return out
}

/** The seven waves of the per-pixel shader. Not tiled: nothing repeats. */
export const CAUSTIC_PIXEL_WAVES: readonly CausticWave[] = makeCausticWaves(7, 5, 0, 0.36, 2.0, 0.066)
/** Metres one copy of the traced map covers. */
export const CAUSTIC_MAP_TILE = 12
/** The thirty-two waves of the traced map, each fitting its tile. */
export const CAUSTIC_MAP_WAVES: readonly CausticWave[] = makeCausticWaves(32, 11, CAUSTIC_MAP_TILE, 0.3, 4.0, 0.033)
/** The two depths the traced map is drawn for, metres of water along the ray. A pixel blends them by its own depth. */
export const CAUSTIC_MAP_SHALLOW = 1.8, CAUSTIC_MAP_DEEP = 7
/** Metres of blur for each metre of water, from the sun's width and the water's scattering. */
export const CAUSTIC_MAP_BLUR = 0.008, CAUSTIC_PIXEL_BLUR = 0.022

/** A wave's phase `seconds` into the loop. */
export function causticPhase(w: CausticWave, seconds: number): number {
  return w.phase - w.turns * (2 * Math.PI / CAUSTIC_LOOP_SECONDS) * seconds
}

/** How much of a wave is left after blurring over `sigma` metres: 1 for a long wave, toward 0 for one shorter than the blur. */
export function causticFilter(kSquared: number, sigma: number): number {
  const d = 1 + 0.25 * kSquared * sigma * sigma
  return 1 / (d * d)
}

/** The depth the per-pixel form focuses for: `depth` near the surface, levelling off at CAUSTIC_FOCUS_REACH. */
export function causticFocusDepth(depth: number): number {
  return depth > 0 ? CAUSTIC_FOCUS_REACH * (1 - Math.exp(-depth / CAUSTIC_FOCUS_REACH)) : 0
}

/**
 * The per-pixel number, as the shader works it out: the light at bed point (x, z) under `depth`
 * metres of water along the ray, as a multiple of the unfocused light. 1 is neither focused nor
 * spread. `sigma` is the blur in metres (depth and the size of the pixel on the bed); `refine` takes
 * the one step back along the ray that sharpens the folds.
 */
export function causticLight(x: number, z: number, depth: number, sigma: number, seconds = 0, refine = true, waves: readonly CausticWave[] = CAUSTIC_PIXEL_WAVES): number {
  const bend = WATER_BEND * causticFocusDepth(depth)
  let px = x, pz = z
  if (refine) {
    let gx = 0, gz = 0
    for (const w of waves) {
      const c = w.amp * causticFilter(w.kx * w.kx + w.kz * w.kz, sigma) * Math.cos(w.kx * x + w.kz * z + causticPhase(w, seconds))
      gx += c * w.kx; gz += c * w.kz
    }
    px += bend * gx; pz += bend * gz
  }
  let sxx = 0, sxz = 0, szz = 0
  for (const w of waves) {
    const s = w.amp * causticFilter(w.kx * w.kx + w.kz * w.kz, sigma) * Math.sin(w.kx * px + w.kz * pz + causticPhase(w, seconds))
    sxx += s * w.kx * w.kx; sxz += s * w.kx * w.kz; szz += s * w.kz * w.kz
  }
  const det = (1 + bend * sxx) * (1 + bend * szz) - bend * bend * sxz * sxz
  return Math.min(CAUSTIC_PEAK, 1 / Math.sqrt(det * det + CAUSTIC_PIXEL_SOFT))
}

/**
 * Where the sunlight that reaches a point under water came in: metres sideways toward the sun for
 * each metre of depth (x, z), and the length of the ray in the water for each metre of depth.
 * The same bend as the shade of decks and ice (sunCover.ts), so a floe's shade and the light round
 * it line up.
 */
export function causticSunPath(sun: { x: number; y: number; z: number }, out = { x: 0, z: 0, length: 1 }): { x: number; z: number; length: number } {
  const wide = Math.min(0.99, Math.hypot(sun.x, sun.z)) * WATER_REFRACTION
  const cos = Math.sqrt(1 - wide * wide)
  out.x = sun.x * WATER_REFRACTION / cos; out.z = sun.z * WATER_REFRACTION / cos; out.length = 1 / cos
  return out
}

/**
 * The share of the bed's light that is the sun's own, and so can be focused: the rest is the sky's,
 * which comes from every side and makes no pattern. `sunY` is the sun's height (1 overhead);
 * `sky` is the sky's light beside an overhead sun's. Near the horizon the share falls away, so a low
 * sun draws a quiet pattern and never a glare.
 */
export function causticSunShare(sunY: number, sky: number): number {
  if (!(sunY > 0)) return 0
  return sunY / (sunY + Math.max(1e-4, sky))
}
