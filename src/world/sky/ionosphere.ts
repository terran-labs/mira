/**
 * The aurora as light in a shell of the planet's upper air (sky.ionosphereAurora, issue #345).
 *
 * The auroras of AlienSkyMesh and aurora.ts are painted on the sky's dome by view direction: a
 * jet could climb for ever and never reach them. This is the same light placed in the world:
 * a shell between R + base and R + top round the sphere planetaryAtmo.ts bends the air round,
 * above the cloud layer's shell. From the ground it is curtains arched over the night; from
 * inside it the sheets stand above, beside and below; from above it is ribbons wrapped round
 * a dark planet, cut off cleanly by the planet itself.
 *
 * Pure maths, no renderer imports. ionoNodes.ts copies `ionoMarch` step for step into the sky
 * shader; this copy is what the tests hold.
 *
 * How it is drawn in a handful of steps with no stripes:
 *  - A curtain is a thin vertical sheet standing on a curved line on the ground. Sheets are
 *    the lines where a fold value f(ground position) is a whole number, and their brightness
 *    across the sheet is a narrow pulse `sheetPulse` of f.
 *  - A sky ray stays in one vertical plane through the planet's centre, so its track over the
 *    ground is a straight line.
 *  - A step does not sample the pulse at a point (which misses every sheet between two
 *    samples and draws the samples' own shells as stripes). It integrates the pulse exactly
 *    over the fold values the step crosses, from the pulse's closed-form antiderivatives
 *    (`sheetMoments`). Every sheet a ray crosses gives its whole light however few the steps.
 *  - A ray's height above the planet is not even along it: it changes with the square of the
 *    distance from the ray's lowest point. The light by height is carried through a step on
 *    that curve (`stepCurve`), so a ray that skims a level gathers what one just under it does.
 *  - The fold is not straight along a step either where a sheet curls. Each step end carries
 *    the fold's own slope along the ray (the waves' gradients are exact), and a step is
 *    taken in IONO_PIECES pieces along the smooth curve those slopes give, with no more
 *    reads of the waves.
 *  - Where a sheet curls and is seen nearly edge on, the fold along the ray is all curve: it
 *    comes up to the sheet, turns and leaves. A straight piece cannot follow that, and what
 *    it misses is drawn as a stair up the sheet's edge, one tread a piece. So a piece that
 *    meets one sheet only takes the fold as a curve (a parabola through its ends with the
 *    smooth curve's slopes) and integrates the pulse along it exactly (`curvedMoments`).
 *    Only a piece long enough to cross several sheets, which it then crosses near square on,
 *    is taken straight (`sheetMoments`).
 *  - Steps do not divide the ray. They end where the ray crosses fixed heights in the shell
 *    (`ionoLevel`), so every ray, from any height, sees one and the same light by height: the
 *    profile drawn straight between those levels. The second level is the top of the hem, so
 *    the hem is crisp at any step count, and nothing changes where a ray's one stretch
 *    through the shell becomes two (a ray that dips into the hollow under it and comes back).
 *
 * What is chosen, not physical: the shell is hundreds of metres up, not a hundred kilometres,
 * for the same reason the air's shell is (planetaryAtmo.ts): the planet is 770 m in radius.
 */

/** The most layers the shell is cut into from under or inside it (sky.ionoLayers tops out here). A ray takes a step a layer it crosses. */
export const IONO_MAX_LAYERS = 8
/** The fewest it is drawn with: the hem and the rest. */
export const IONO_MIN_LAYERS = 2
/**
 * From above the shell a ray skims it: a layer that is a hundred metres of a ray from the
 * ground is five hundred from orbit, and the fold between a step's two ends is a guess over
 * that much ground. A curled sheet at the planet's edge was drawn as a stair, a tread a layer
 * (owner review, 5 December 2026). So the shell is cut finer from above: one more layer for
 * each IONO_ORBIT_CLIMB metres the camera is over the shell's top, up to IONO_ORBIT_LAYERS
 * times the level's own count. It is one count for the whole sky, so it draws no line across
 * it: a count that changed from ray to ray drew a faint ring where it changed (measured: up to
 * 9% of a sheet's light).
 */
export const IONO_ORBIT_LAYERS = 2.5
export const IONO_ORBIT_CLIMB = 25
/** The most layers in all, for the shader's loop. */
export const IONO_LAYER_LIMIT = Math.ceil(IONO_MAX_LAYERS * IONO_ORBIT_LAYERS)
/** Layers the shell is cut into for a camera `altitude` metres above the sphere, a shell that ends at `top`, and a level's own count. */
export function ionoLayers(layers: number, altitude: number, top: number): number {
  if (layers < 1) return 0
  const own = Math.max(IONO_MIN_LAYERS, Math.min(IONO_MAX_LAYERS, Math.round(layers)))
  return Math.min(Math.ceil(own * IONO_ORBIT_LAYERS), own + Math.max(0, Math.ceil((altitude - top) / IONO_ORBIT_CLIMB)))
}
/** Pieces a step is taken in, along the smooth curve through its ends. */
export const IONO_PIECES = 2
/** Share of the shell's thickness over which the light comes up above its lower edge: the hem. */
export const IONO_HEM = 0.04
/** The light is faded out over the shell's top, from this share of its thickness. */
export const IONO_TOP_FADE = 0.7
/** The upper colour comes in between these shares of the thickness, and is drawn this much stronger. */
export const IONO_HIGH_FROM = 0.15
export const IONO_HIGH_TO = 0.8
export const IONO_HIGH_GAIN = 1.25
/** Below this change of fold value across a straight piece, the pulse is read at the piece's middle. */
export const IONO_FLAT_STEP = 2e-3
/** Fine rays along a sheet, radians per fold period: about one ray every 38 m at 280 m spacing. */
export const IONO_RAY_FREQUENCY = 46
/**
 * Rays are drawn in full while a stretch crosses under this many sheets, and not at all at
 * IONO_RAY_FADE_TO: a stretch reads the rays of its nearest sheet only. Under 0.8, with sheets
 * this thin, a stretch holds the light of one sheet.
 */
export const IONO_RAY_FADE_FROM = 0.8
export const IONO_RAY_FADE_TO = 1.3
/** The pole side is taken from a sample's bearing once it is this far off over the ground, metres. */
export const IONO_POLE_REACH = 120
/**
 * The sheets wander from straight by three slow waves of the ground (`ionoWarp`): two long
 * ones, one for each family of sheets, and a shorter, smaller one both share. Their
 * wavelengths are metres of ground, several steps of a ray long, because a step follows the
 * fold by a smooth curve through its two ends: a wave shorter than a step would be lost
 * between them and crease the sheets where steps meet.
 */
export const IONO_WARP_WAVELENGTH = [760, 940, 340] as const
/** How far each wave moves a sheet, in sheet spacings, at a style's warp of 1: the long wave, then the short. */
export const IONO_WARP = [0.38, 0.04] as const
/** How far a sheet's light swells and sinks along its length: 1 - this at its dimmest. */
export const IONO_SWELL = 0.55
/** The second family of sheets: its turn from the first (radians) and its spacing as a multiple. */
export const IONO_SECOND_TURN = -0.82
export const IONO_SECOND_SPACING = 1.3
/** The first family's turn off the line across the pole's bearing, radians. */
export const IONO_FIRST_TURN = 0.21
/** How much stronger the aurora's trace of sky light is at the brightest height inside the shell. */
export const IONO_INSIDE_SKYLIGHT = 1.5
/**
 * A sheet seen edge on is tens of times the light of one seen across, and from inside the
 * shell a ray runs through several. The eye is spared both: a ray's light is drawn toward
 * IONO_SHOULDER and never past it (`ionoTone`), and the whole aurora is drawn 1 / (1 +
 * IONO_INSIDE_DIM) as bright at the brightest height inside the shell as from the ground, as
 * eyes in it would adapt.
 */
export const IONO_SHOULDER = 1.1
export const IONO_INSIDE_DIM = 1.5

/**
 * A look for each `sky.auroraStyle`, as numbers the one shader path reads (no branch per style).
 *  - spacing: metres between sheets of the first family. The sky a camera on the ground sees
 *    of the shell is the part within about 700 m of it over the ground, so sheets a few
 *    hundred metres apart put several in one sky.
 *  - width, width2: half width of a sheet's pulse, in fold periods (0.5 leaves no gap: gas).
 *  - second: strength of the second family, which folds through the first.
 *  - rays: depth of the fine rays along a sheet, 0 none.
 *  - diffuse: an even glow through the shell, as a share of a sheet's peak.
 *  - fade: the height the light falls to a third over, as a share of the shell's thickness.
 *  - pole: how far the light keeps to the pole's side of the sky, 0 all round.
 *  - warp: how far the sheets wander from straight.
 *  - gain: its brightness against the dome treatment's own.
 */
export interface IonoStyle { spacing: number; width: number; width2: number; second: number; rays: number; diffuse: number; fade: number; pole: number; warp: number; gain: number }
export const IONO_STYLES: readonly IonoStyle[] = [
  // 0 the curtains: two families all round the sky, rayed.
  { spacing: 280, width: 0.065, width2: 0.05, second: 0.6, rays: 0.55, diffuse: 0.004, fade: 0.5, pole: 0, warp: 1, gain: 3.6 },
  // 1 a low arc: single long arcs across the pole's bearing, soft above a crisp hem.
  { spacing: 650, width: 0.045, width2: 0.045, second: 0, rays: 0.45, diffuse: 0.003, fade: 0.4, pole: 1, warp: 0.8, gain: 7 },
  // 2 tall curtains: thin sheets lit to the top of the shell.
  { spacing: 300, width: 0.055, width2: 0.045, second: 0.5, rays: 0.65, diffuse: 0.003, fade: 0.95, pole: 0.88, warp: 1, gain: 5 },
  // 3 a diffuse glow: pulses so wide they join, and the even glow.
  { spacing: 400, width: 0.5, width2: 0.5, second: 0.6, rays: 0, diffuse: 0.25, fade: 0.6, pole: 0.88, warp: 1.6, gain: 0.8 },
]
export const ionoStyle = (style: number): IonoStyle => IONO_STYLES[Math.max(0, Math.min(IONO_STYLES.length - 1, Math.round(style)))]

/** The shell's lower and upper heights above the sphere, metres, kept in order and apart. */
export function ionoShell(base: number, top: number): { base: number; top: number } {
  const b = Math.max(1, Number.isFinite(base) ? base : 450)
  return { base: b, top: Math.max(b + 10, Number.isFinite(top) ? top : 830) }
}

/**
 * The height of level `k` of `layers`, as a share of the shell's thickness: 0 the lower edge,
 * 1 the top of the hem, then closer together low down where the light is, up to the top.
 */
export function ionoLevel(k: number, layers: number): number {
  if (k <= 0) return 0
  const v = Math.min(1, (k - 1) / Math.max(1, layers - 1))
  return IONO_HEM + (1 - IONO_HEM) * v * Math.sqrt(v)
}

/**
 * Where a step of the ray from `altitude` metres above the sphere of `radius`, toward a unit
 * direction whose height is `mu`, begins and ends inside the shell between `base` and `top`:
 * the camera if it is inside, each level the ray crosses going down, its lowest point if that
 * is inside, and each level it crosses coming up. `visit` is called in order along the ray
 * with the distance, the height as a share of the thickness, whether a new stretch starts
 * there (no step joins it to the one before), and whether it is behind what lies under the
 * shell (the clouds, the planet's edge): everything seen from under the shell, and everything
 * beyond the hollow. The planet ends the ray. Returns how many were visited.
 */
export function ionoBoundaries(
  mu: number, altitude: number, radius: number, base: number, top: number, layers: number,
  visit: (t: number, x: number, start: boolean, back: boolean) => void,
): number {
  const rc = radius + altitude, rIn = radius + base, rOut = radius + top, thick = top - base
  const impact = rc * Math.sqrt(Math.max(0, 1 - mu * mu))
  if (!(rOut > impact) || (altitude >= top && mu >= 0)) return 0
  const ground = mu < 0 && impact < radius
  let back = altitude < base
  if (back && ground) return 0
  const b = rc * mu
  let count = 0, open = false
  const emit = (t: number, x: number): void => { visit(t, x, !open, back); open = true; count++ }
  if (altitude > base && altitude < top) emit(0, (altitude - base) / thick)
  if (mu < 0) {
    for (let k = layers; k >= 0; k--) {
      const x = ionoLevel(k, layers), r = rIn + x * thick
      if (!(r > impact && r < rc)) continue
      // Products, not differences of squares: exact where a ray grazes a large sphere.
      emit(-b - Math.sqrt((r - impact) * (r + impact)), x)
      if (k === 0) { open = false; back = true }
    }
    if (impact > rIn && impact < rOut) emit(-b, (impact - rIn) / thick)
  }
  if (!ground) for (let k = 0; k <= layers; k++) {
    const x = ionoLevel(k, layers), r = rIn + x * thick
    if (!(r > impact)) continue
    const t = Math.sqrt((r - impact) * (r + impact)) - b
    if (t > 0) emit(t, x)
  }
  return count
}

const smooth = (a: number, b: number, x: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
const wrap = (f: number): number => f - Math.floor(f + 0.5)

/**
 * The light at a height in the shell, 0 to 1, for `x` = share of its thickness (0 lower edge):
 * up over the hem, falling to a third each `fade`, and out by the top.
 */
export function ionoProfile(x: number, fade: number): number {
  if (!(x > 0) || !(x < 1)) return 0
  return smooth(0, IONO_HEM, x) * Math.exp(-x / Math.max(1e-3, fade)) * (1 - smooth(IONO_TOP_FADE, 1, x))
}

/** A sheet's brightness across it: 1 on its line, 0 from `width` fold periods away. `u` is the fold value wrapped to -0.5..0.5. */
export function sheetPulse(u: number, width: number): number {
  const c = Math.max(0, 1 - Math.abs(u) / width)
  return c * c
}
/** sheetPulse less its mean over a period (2 width / 3), integrated from 0: periodic, with mean 0. */
export function sheetPulseIntegral(u: number, width: number): number {
  const c = Math.max(0, 1 - Math.abs(u) / width)
  return Math.sign(u) * (width / 3) * (1 - c * c * c) - (2 * width / 3) * u
}
/** sheetPulseIntegral integrated, less its own mean: periodic, with mean 0. */
export function sheetPulseIntegral2(u: number, width: number): number {
  const a = Math.abs(u), c = Math.max(0, 1 - a / width), c2 = c * c
  return (width / 3) * (a - a * a - 1 / 6 + (width / 4) * c2 * c2 - width * width / 10)
}
/** sheetPulseIntegral2 integrated from 0: periodic too. */
export function sheetPulseIntegral3(u: number, width: number): number {
  const a = Math.abs(u), c = Math.max(0, 1 - a / width), c2 = c * c, w2 = width * width
  return Math.sign(u) * (width / 3) * (a * a / 2 - a * a * a / 3 - a / 6 - (w2 / 10) * a + (w2 / 20) * (1 - c2 * c2 * c))
}

/**
 * The means over a step of pulse(f), pulse(f) s and pulse(f) s squared, where the fold value
 * runs evenly from `f0` (s = 0) to `f1` (s = 1). Exact for any number of sheets crossed in
 * the step, in either direction.
 */
export function sheetMoments(f0: number, f1: number, width: number, out: [number, number, number] = [0, 0, 0]): [number, number, number] {
  const d = f1 - f0
  if (Math.abs(d) < IONO_FLAT_STEP) {
    // Too short a step for the differences below: the pulse at its middle, and its slope there.
    const u = wrap(0.5 * (f0 + f1)), c = Math.max(0, 1 - Math.abs(u) / width)
    const g = c * c, tilt = -Math.sign(u) * c * d / (6 * width)
    out[0] = g; out[1] = g / 2 + tilt; out[2] = g / 3 + tilt
    return out
  }
  const u0 = wrap(f0), u1 = wrap(f1), third = width / 3
  const g1 = sheetPulseIntegral(u1, width) / d, h1 = sheetPulseIntegral2(u1, width) / (d * d)
  out[0] = 2 * third + g1 - sheetPulseIntegral(u0, width) / d
  out[1] = third + g1 - h1 + sheetPulseIntegral2(u0, width) / (d * d)
  out[2] = (2 / 3) * third + g1 - 2 * h1 + 2 * (sheetPulseIntegral3(u1, width) - sheetPulseIntegral3(u0, width)) / (d * d * d)
  return out
}

function curvedPart(u0: number, b: number, c: number, invW: number, from: number, to: number, side: number, out: [number, number, number]): void {
  const h = to - from
  if (!(h > 0)) return
  // In the part's own span 0 to 1, so its numbers stay near 1 in single precision.
  const uFrom = u0 + (b + c * from) * from
  const a0 = Math.max(0, 1 - side * uFrom * invW)
  const a1 = -side * (b + 2 * c * from) * h * invW
  const a2 = -side * c * h * h * invW
  const k0 = a0 * a0, k1 = 2 * a0 * a1, k2 = a1 * a1 + 2 * a0 * a2, k3 = 2 * a1 * a2, k4 = a2 * a2
  const i0 = k0 + k1 * 0.5 + k2 * (1 / 3) + k3 * 0.25 + k4 * 0.2
  const i1 = k0 * 0.5 + k1 * (1 / 3) + k2 * 0.25 + k3 * 0.2 + k4 * (1 / 6)
  const i2 = k0 * (1 / 3) + k1 * 0.25 + k2 * 0.2 + k3 * (1 / 6) + k4 * (1 / 7)
  out[0] += h * i0
  out[1] += h * (from * i0 + h * i1)
  out[2] += h * (from * from * i0 + 2 * from * h * i1 + h * h * i2)
}

function curvedReach(u0: number, b: number, c: number, from: number, to: number, uFrom: number, uTo: number, way: number, level: number): number {
  if (way * (level - uFrom) <= 0) return from
  if (way * (level - uTo) >= 0) return to
  const root = Math.sqrt(Math.max(0, b * b - 4 * c * (u0 - level)))
  // The root on this run: the form that does not cancel, by which way the curve starts.
  const v = b * way >= 0 ? 2 * (level - u0) / (b + way * root) : (way * root - b) / (2 * c)
  return Math.min(to, Math.max(from, v))
}

function curvedRun(u0: number, b: number, c: number, width: number, invW: number, from: number, to: number, out: [number, number, number]): void {
  if (!(to > from)) return
  const uFrom = u0 + (b + c * from) * from
  const uTo = u0 + (b + c * to) * to
  const way = uTo >= uFrom ? 1 : -1
  const first = curvedReach(u0, b, c, from, to, uFrom, uTo, way, -way * width)
  const line = curvedReach(u0, b, c, from, to, uFrom, uTo, way, 0)
  const last = curvedReach(u0, b, c, from, to, uFrom, uTo, way, way * width)
  curvedPart(u0, b, c, invW, first, line, -way, out)
  curvedPart(u0, b, c, invW, line, last, way, out)
}

/**
 * The means over a piece of pulse(u), pulse(u) s and pulse(u) s squared, where the fold value
 * less its nearest whole number runs u0 + b s + c s squared for s from 0 to 1: a curve, with a
 * turn inside the piece if it has one. Exact, for that one sheet: the piece must not reach
 * the next (IONO_CURVED_REACH). The curve is cut at its turn into runs where it only rises or
 * only falls; on each, the pulse is two squared lines either side of the sheet's own line, and
 * each is integrated where the run is inside it.
 */
export function curvedMoments(u0: number, b: number, c: number, width: number, out: [number, number, number] = [0, 0, 0]): [number, number, number] {
  out[0] = out[1] = out[2] = 0
  const invW = 1 / width
  const turn = Math.abs(c) > 1e-9 ? Math.min(1, Math.max(0, -b / (2 * c))) : 1
  curvedRun(u0, b, c, width, invW, 0, turn, out)
  curvedRun(u0, b, c, width, invW, turn, 1, out)
  return out
}
/**
 * A piece whose fold values span less than this (its slope's and its curve's sizes together)
 * meets one sheet only and is taken as a curve; from IONO_STRAIGHT_REACH it is taken straight;
 * between, some of each.
 */
export const IONO_CURVED_REACH = 0.6
export const IONO_STRAIGHT_REACH = 0.8

/**
 * How the light by height runs through a step, as the share `q` of it that is even: between
 * two points `along0` and `along1` metres along the ray from its lowest point (negative before
 * it), a light that is `w0` at the first and `w1` at the second is
 * w0 + (w1 - w0) (q s + (1 - q) s squared) at the share s of the step. 1 far from the lowest
 * point, 0 for a step that starts on it and 2 for one that ends on it.
 */
export function stepCurve(along0: number, along1: number): number {
  const sum = along0 + along1
  return Math.abs(sum) < 1e-6 ? 1 : 2 * along0 / sum
}

/** Everything a sky ray needs of the shell and tonight's aurora. Environment keeps one and writes the shader's uniforms from it. */
export interface IonoState {
  /** The planet's radius, and the shell's lower and upper heights above it, metres. */
  radius: number; base: number; top: number
  /** Layers the shell is cut into (ionoLayers, from sky.ionoLayers); 0 draws nothing here. */
  layers: number
  /** Its light now, 0 for none: the aurora's gate times the style's gain. */
  gain: number
  /** Fold values per metre of ground for the two families of sheets, as (x, z) each. */
  fold1: [number, number]; fold2: [number, number]
  width: number; width2: number; second: number; rays: number; diffuse: number
  /** 1 / the height the light falls to a third over, as a share of the thickness. */
  fadeInverse: number
  pole: number; warp: number
  /** Unit heading (x, z) on the ground toward the pole. */
  poleHeading: [number, number]
  /** The ground position under the camera in the pattern's own place, metres. */
  origin: [number, number]
  /** Seconds of the aurora's own clock. */
  clock: number
}
export function createIonoState(): IonoState {
  return {
    radius: 770, base: 450, top: 830, layers: 0, gain: 0, fold1: [0, 1 / 520], fold2: [1 / 676, 0],
    width: 0.055, width2: 0.045, second: 0.65, rays: 0.5, diffuse: 0.03, fadeInverse: 1 / 0.42, pole: 0, warp: 1,
    poleHeading: [0, -1], origin: [0, 0], clock: 0,
  }
}

const COS_FIRST = Math.cos(IONO_FIRST_TURN), SIN_FIRST = Math.sin(IONO_FIRST_TURN)
const COS_SECOND = Math.cos(IONO_SECOND_TURN), SIN_SECOND = Math.sin(IONO_SECOND_TURN)

/**
 * Bring `state` up to date for a style. `gate` is the aurora's light now (Environment's
 * auroraLit), `height` sky.auroraHeight, `seed` 0..1 from the world's seed. `camera` is the
 * camera's ground position: the pattern is fixed to the ground, so flying moves through it.
 * `altitude` is the camera's height above the sphere, for the eye's adaptation inside the shell.
 */
export function updateIonoState(
  state: IonoState, style: number, gate: number, height: number, layers: number,
  radius: number, base: number, top: number, poleX: number, poleZ: number, seed: number, cameraX: number, cameraZ: number, altitude = 0,
): IonoState {
  const look = ionoStyle(style)
  const b = Math.max(1, Number.isFinite(base) ? base : 450)
  state.radius = radius; state.base = b; state.top = Math.max(b + 10, Number.isFinite(top) ? top : 830)
  // Sheets run across the pole's bearing, as arcs do: the fold value climbs toward the pole.
  const invSpacing1 = 1 / look.spacing
  state.fold1[0] = (poleX * COS_FIRST - poleZ * SIN_FIRST) * invSpacing1
  state.fold1[1] = (poleX * SIN_FIRST + poleZ * COS_FIRST) * invSpacing1
  const invSpacing2 = 1 / (look.spacing * IONO_SECOND_SPACING)
  state.fold2[0] = (poleX * COS_SECOND - poleZ * SIN_SECOND) * invSpacing2
  state.fold2[1] = (poleX * SIN_SECOND + poleZ * COS_SECOND) * invSpacing2
  state.width = look.width; state.width2 = look.width2; state.second = look.second
  state.rays = look.rays; state.diffuse = look.diffuse
  state.fadeInverse = 1 / (look.fade * Math.max(0.25, height))
  state.pole = look.pole; state.warp = look.warp
  state.poleHeading[0] = poleX; state.poleHeading[1] = poleZ
  state.origin[0] = cameraX + seed * 3700; state.origin[1] = cameraZ - seed * 2300
  state.gain = gate <= 0 ? 0 : Math.max(0, gate) * look.gain / (1 + IONO_INSIDE_DIM * ionoInside(altitude, state))
  state.layers = ionoLayers(layers, altitude, state.top)
  return state
}

const TAU = Math.PI * 2
/** Each wave: its wavelength's index, the two directions (x, z) of its phase and of the sine that bends it, how far it is bent, and their drifts a second. */
export const IONO_WAVES = [
  { k: [0.83, 0.56], bendK: [-0.53, 0.81], bend: 0.7, drift: 0.05, bendDrift: 0.11 },
  { k: [-0.62, 0.78], bendK: [0.88, 0.47], bend: 0.7, drift: -0.04, bendDrift: -0.09 },
  { k: [0.3, -0.95], bendK: [0.66, 0.21], bend: 0.7, drift: -0.07, bendDrift: -0.13 },
] as const
const IONO_WAVE_SCALES = [
  TAU / IONO_WARP_WAVELENGTH[0],
  TAU / IONO_WARP_WAVELENGTH[1],
  TAU / IONO_WARP_WAVELENGTH[2],
] as const

/**
 * The three waves at a ground point (metres) and a time (the aurora's clock), each -1..1: a
 * sine whose phase another sine bends, so no two crests are alike. Sines, not noise: a ray
 * reads them at every step, they cost a fifth as much, and their slopes are exact. `out` is
 * (value, slope by x, slope by z) for each wave in turn, slopes per metre.
 */
export function ionoWaves(x: number, z: number, clock: number, out: number[] = new Array<number>(9)): number[] {
  for (let i = 0; i < 3; i++) {
    const w = IONO_WAVES[i], scale = IONO_WAVE_SCALES[i]
    const px = x * scale, pz = z * scale
    const inner = px * w.bendK[0] + pz * w.bendK[1] + clock * w.bendDrift
    const phase = px * w.k[0] + pz * w.k[1] + w.bend * Math.sin(inner) + clock * w.drift
    const turn = Math.cos(phase) * scale, bent = w.bend * Math.cos(inner)
    const o = i * 3
    out[o] = Math.sin(phase)
    out[o + 1] = turn * (w.k[0] + bent * w.bendK[0])
    out[o + 2] = turn * (w.k[1] + bent * w.bendK[1])
  }
  return out
}
/** The three waves' values alone (skips 6 cosine/slope evaluations). */
export function ionoWarp(x: number, z: number, clock: number, out: [number, number, number] = [0, 0, 0]): [number, number, number] {
  for (let i = 0; i < 3; i++) {
    const w = IONO_WAVES[i], scale = IONO_WAVE_SCALES[i]
    const px = x * scale, pz = z * scale
    const inner = px * w.bendK[0] + pz * w.bendK[1] + clock * w.bendDrift
    out[i] = Math.sin(px * w.k[0] + pz * w.k[1] + w.bend * Math.sin(inner) + clock * w.drift)
  }
  return out
}

export interface IonoLight {
  /**
   * Light in front of what lies under the shell and light behind it (ionoBoundaries), each as
   * (lower colour, upper colour) amounts.
   */
  near: [number, number]; far: [number, number]
  /** Step boundaries evaluated: 0 when nothing was drawn. */
  evaluations: number
}
export const createIonoLight = (): IonoLight => ({ near: [0, 0], far: [0, 0], evaluations: 0 })

/** A step end: both families' fold values, their slopes along the ray, their along-sheet coordinates, and the light there in each colour. */
interface Boundary { f1: number; f2: number; m1: number; m2: number; a1: number; a2: number; lo: number; hi: number }
const boundaryZero = (): Boundary => ({ f1: 0, f2: 0, m1: 0, m2: 0, a1: 0, a2: 0, lo: 0, hi: 0 })
function copyBoundary(dst: Boundary, src: Boundary): void {
  dst.f1 = src.f1; dst.f2 = src.f2; dst.m1 = src.m1; dst.m2 = src.m2
  dst.a1 = src.a1; dst.a2 = src.a2; dst.lo = src.lo; dst.hi = src.hi
}
const _prev = boundaryZero(), _cur = boundaryZero(), _mid = boundaryZero(), _from = boundaryZero()
const _m1: [number, number, number] = [0, 0, 0], _m2: [number, number, number] = [0, 0, 0], _line: [number, number, number] = [0, 0, 0], _wave = new Array<number>(9).fill(0)

/** How much of a wave is left when it is averaged over `half` radians either side of a point: 1 at none, 0 over many turns. */
export const rayBlur = (half: number): number => { const h2 = half * half; return 1 / (1 + h2 / 6 + h2 * h2 / 40) }
/**
 * The fine rays' light over a span of a sheet's along-coordinate, centred on `a` and `half`
 * radians either side: 1 at their brightest, 1 - depth / 2 where the span covers many rays.
 * `keep` fades the rays out and leaves that mean.
 */
const rayLight = (a: number, half: number, clock: number, depth: number, keep: number): number =>
  1 - depth * (0.5 + keep * (0.3 * Math.sin(a + clock * 0.45) * rayBlur(half) + 0.2 * Math.sin(a * 0.37 - clock * 0.3) * rayBlur(0.37 * half)))

/**
 * One sky ray from `altitude` metres above the sphere toward the unit direction `dir`: the
 * aurora's light along it, the same steps the shader takes, before `ionoTone`. Nothing is
 * evaluated when there is no aurora, no layers, or the ray misses the shell.
 */
export function ionoMarch(dir: readonly [number, number, number], altitude: number, s: IonoState, out: IonoLight = createIonoLight()): IonoLight {
  out.near[0] = out.near[1] = out.far[0] = out.far[1] = 0
  out.evaluations = 0
  if (!(s.gain > 0.001) || s.layers < 1) return out
  const R = s.radius, rc = R + altitude, mu = dir[1], thick = s.top - s.base, invThick = 1 / thick
  const horizontal = Math.sqrt(dir[0] * dir[0] + dir[2] * dir[2]), inv = 1 / Math.max(horizontal, 1e-5)
  const hx = dir[0] * inv, hz = dir[2] * inv
  const toward = hx * s.poleHeading[0] + hz * s.poleHeading[1]
  const impact = rc * horizontal
  const fade = 1 / s.fadeInverse
  const f1h = s.fold1[0] * hx + s.fold1[1] * hz, f2h = s.fold2[0] * hx + s.fold2[1] * hz
  const boundary = (t: number, x: number, o: Boundary): void => {
    const rho = R * Math.atan2(horizontal * t, rc + mu * t)
    const wx = s.origin[0] + hx * rho, wz = s.origin[1] + hz * rho
    const wave = ionoWaves(wx, wz, s.clock, _wave)
    const lin1 = s.fold1[0] * wx + s.fold1[1] * wz, lin2 = s.fold2[0] * wx + s.fold2[1] * wz
    o.f1 = lin1 + s.warp * (IONO_WARP[0] * wave[0] + IONO_WARP[1] * wave[6])
    o.f2 = lin2 + s.warp * (IONO_WARP[0] * wave[3] - IONO_WARP[1] * wave[6]) - s.clock * 0.0095
    // The folds' slopes along the ray: their slopes over the ground, along the ray's track, at the pace it covers ground here.
    const r = R + s.base + x * thick, pace = R * impact / (r * r)
    const s0 = wave[1] * hx + wave[2] * hz, s1 = wave[4] * hx + wave[5] * hz, s2 = wave[7] * hx + wave[8] * hz
    o.m1 = (f1h + s.warp * (IONO_WARP[0] * s0 + IONO_WARP[1] * s2)) * pace
    o.m2 = (f2h + s.warp * (IONO_WARP[0] * s1 - IONO_WARP[1] * s2)) * pace
    // Along each sheet: the other axis of the same ground, so the rays stand still on it.
    o.a1 = (s.fold1[0] * wz - s.fold1[1] * wx) * IONO_RAY_FREQUENCY + wave[3] * 3
    o.a2 = (s.fold2[0] * wz - s.fold2[1] * wx) * IONO_RAY_FREQUENCY + wave[0] * 3
    const p = ionoProfile(x, fade)
    const side = smooth(-0.55, 0.75, toward * rho / (rho + IONO_POLE_REACH)) * 0.88 + 0.12
    // The light swells and sinks along a sheet, slowly: the two long waves, apart from the one that bends it.
    const swell = 1 - IONO_SWELL * (0.5 + 0.3 * wave[3] - 0.2 * wave[0])
    const lit = p * (1 + (side - 1) * s.pole) * swell
    const high = smooth(IONO_HIGH_FROM, IONO_HIGH_TO, x)
    o.lo = lit * (1 - high); o.hi = lit * high * IONO_HIGH_GAIN
    out.evaluations++
  }
  /**
   * A family's light over a piece from fold value `f0` to `f1`, with the smooth curve's slopes
   * `s0` and `s1` at its ends (in fold change a piece): the pulse's three means in `m`, and
   * returned, the fine rays over the part of the piece that lies inside its nearest sheet.
   * That part is where the sheet's pulse and the piece overlap along the ray's line; the rays
   * are read at its middle and averaged over its length. So two pieces side by side read one
   * sheet's rays as one piece twice as long would, and a ray that runs along a sheet averages
   * them away: nothing changes at a piece's end.
   */
  const family = (f0: number, f1: number, s0: number, s1: number, a0: number, a1: number, width: number, m: [number, number, number]): number => {
    const d = f1 - f0, bend = 0.5 * (s1 - s0)
    // How far the piece ranges over the fold: its slope's and its curve's sizes together.
    const range = Math.abs(d - bend) + Math.abs(bend)
    const straight = width >= 0.25 ? 1 : smooth(IONO_CURVED_REACH, IONO_STRAIGHT_REACH, range)
    if (straight < 1) {
      curvedMoments(f0 - Math.floor(0.5 * (f0 + f1) + 0.5), d - bend, bend, width, m)
      if (straight > 0) {
        sheetMoments(f0, f1, width, _line)
        for (let i = 0; i < 3; i++) m[i] += (_line[i] - m[i]) * straight
      }
    } else sheetMoments(f0, f1, width, m)
    if (!(s.rays > 0)) return 1
    let from = 0, to = 1
    if (Math.abs(d) >= IONO_FLAT_STEP) {
      const cross = (Math.floor(0.5 * (f0 + f1) + 0.5) - f0) / d, reach = width / Math.abs(d)
      from = Math.min(1, Math.max(0, cross - reach)); to = Math.min(1, Math.max(0, cross + reach))
    }
    const run = a1 - a0
    return rayLight(a0 + run * 0.5 * (from + to), Math.abs(run) * 0.5 * (to - from), s.clock, s.rays, 1 - smooth(IONO_RAY_FADE_FROM, IONO_RAY_FADE_TO, Math.abs(d)))
  }
  const lowest = -rc * mu
  /** The light of the piece from `a` at `ta` to `b` at `tb`, added to `sum`. */
  const stretch = (a: Boundary, b: Boundary, ta: number, tb: number, sum: [number, number]): void => {
    const r1 = family(a.f1, b.f1, a.m1, b.m1, a.a1, b.a1, s.width, _m1)
    const r2 = s.second > 0 ? family(a.f2, b.f2, a.m2, b.m2, a.a2, b.a2, s.width2, _m2) * s.second : 0
    const q = stepCurve(ta - lowest, tb - lowest)
    // Each family's share of the light at the piece's end, and so of the light at its start.
    const end1 = q * _m1[1] + (1 - q) * _m1[2], end2 = q * _m2[1] + (1 - q) * _m2[2], even = q / 2 + (1 - q) / 3
    // The piece's light is start * w0 + end * w1, for the light w0 and w1 at its ends.
    const start = (_m1[0] - end1) * r1 + (_m2[0] - end2) * r2 + s.diffuse * (1 - even)
    const end = end1 * r1 + end2 * r2 + s.diffuse * even
    const dt = (tb - ta) * invThick
    sum[0] += (start * a.lo + end * b.lo) * dt
    sum[1] += (start * a.hi + end * b.hi) * dt
  }
  let tPrev = 0
  ionoBoundaries(mu, altitude, R, s.base, s.top, s.layers, (t, x, start, back) => {
    boundary(t, x, _cur)
    if (!start) {
      // In pieces along the smooth curve through the step's ends and their slopes; the light on its own curve.
      const dt = t - tPrev, q = stepCurve(tPrev - lowest, t - lowest), sum = back ? out.far : out.near
      let tFrom = tPrev
      copyBoundary(_from, _prev)
      // The curve's slopes in fold change a piece, as a piece's own change is measured.
      const pieces = IONO_PIECES
      const perPiece = dt / pieces, m10 = _prev.m1 * perPiece, m20 = _prev.m2 * perPiece, m11 = _cur.m1 * perPiece, m21 = _cur.m2 * perPiece
      _from.m1 = m10; _from.m2 = m20
      for (let j = 1; j <= pieces; j++) {
        const v = j / pieces, v2 = v * v, v3 = v2 * v
        // The cubic through both ends with both slopes (Hermite).
        const h00 = 2 * v3 - 3 * v2 + 1, h10 = (v3 - 2 * v2 + v) * dt, h01 = 3 * v2 - 2 * v3, h11 = (v3 - v2) * dt
        const share = q * v + (1 - q) * v2
        _mid.f1 = h00 * _prev.f1 + h10 * _prev.m1 + h01 * _cur.f1 + h11 * _cur.m1
        _mid.f2 = h00 * _prev.f2 + h10 * _prev.m2 + h01 * _cur.f2 + h11 * _cur.m2
        // The cubic's slope here.
        const g00 = (6 * v2 - 6 * v) / pieces, g10 = 3 * v2 - 4 * v + 1, g11 = 3 * v2 - 2 * v
        _mid.m1 = g00 * (_prev.f1 - _cur.f1) + g10 * m10 + g11 * m11
        _mid.m2 = g00 * (_prev.f2 - _cur.f2) + g10 * m20 + g11 * m21
        _mid.a1 = _prev.a1 + (_cur.a1 - _prev.a1) * v; _mid.a2 = _prev.a2 + (_cur.a2 - _prev.a2) * v
        _mid.lo = _prev.lo + (_cur.lo - _prev.lo) * share; _mid.hi = _prev.hi + (_cur.hi - _prev.hi) * share
        const tTo = tPrev + dt * v
        stretch(_from, _mid, tFrom, tTo, sum)
        tFrom = tTo
        copyBoundary(_from, _mid)
      }
    }
    tPrev = t
    copyBoundary(_prev, _cur)
  })
  for (let i = 0; i < 2; i++) { out.near[i] *= s.gain; out.far[i] *= s.gain }
  return out
}

/** A ray's light as it is drawn: the whole of a faint one, and never more than IONO_SHOULDER of a bright one. */
export function ionoTone(light: IonoLight): IonoLight {
  const k = 1 / (1 + (light.near[0] + light.near[1] + light.far[0] + light.far[1]) / IONO_SHOULDER)
  for (let i = 0; i < 2; i++) { light.near[i] *= k; light.far[i] *= k }
  return light
}

/** How deep in the aurora's light the camera is, 0 outside the shell to 1 at its brightest height. */
export function ionoInside(altitude: number, s: IonoState): number {
  const x = (altitude - s.base) / (s.top - s.base)
  if (!(x > 0) || !(x < 1)) return 0
  const fade = 1 / s.fadeInverse
  const peak = ionoProfile(IONO_HEM, fade)
  return peak > 0 ? Math.min(1, ionoProfile(x, fade) / peak) : 0
}
