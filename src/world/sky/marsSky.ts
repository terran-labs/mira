/**
 * The Martian sky (issue 486, Phase 2, preview sky.marsRealism). Pure numbers, no renderer
 * imports: the sky's march on the CPU (planetaryAtmo.ts) and in the shader (atmoNodes.ts), the
 * sky mesh and the tests read the same values.
 *
 * Applies only on Mars, decided as Phase 1 decides (terrain.look 9, marsRegolith.marsRealismActive).
 * Everywhere else every function here returns the shipped value.
 *
 * What the air is made of, and how each part of the look follows from it:
 * - The sun stands 1.52 times as far away as from the usual world, so its disc is 0.66 as wide.
 *   Its radiance per patch of disc is the same; the light it puts on the land is left as it is
 *   (the owner asked for the look, not a darker game).
 * - Fine iron-oxide dust, a micron or two across, does most of the scattering. It drinks blue
 *   light, so the light it scatters broadly is butterscotch: the day sky, brightest and warmest
 *   low down and round the sun, where the sight line crosses the most dust.
 * - The same grains send a narrow diffraction peak forward, and that peak is bluer than the rest.
 *   It is the cool glow round the sun. The broad warm light is mostly light scattered several
 *   times, and each scattering loses more of its blue; the forward peak is light scattered once.
 *   With the sun high the column is short and the warm light dominates even near the sun; as the
 *   sun sinks through a deep column the warm light dims and reddens and the forward peak is left.
 *   The model carries this with one continuous weight on the forward lobe by the sun's height
 *   (marsForwardShare): no switch, no hue pop at any sun height.
 * - Away from the sun the dusk sky goes a dusky brown grey (MARS_DUSK_TINT), not the cold blue
 *   the old blue-sunset tint painted on every deep sight line.
 */
import { LOOK_MARS } from '../terrain/marsRegolith'

type RGB = [number, number, number]

/**
 * The dust's optical terms for the sky's march, written each frame. `on` 0 leaves the march as
 * shipped. The Mie scattering becomes `broad * phase(broadG) + forward * phase(forwardG)` per channel;
 * extinction is unchanged.
 */
export interface DustOptics {
  on: number
  broad: RGB
  forward: RGB
  forwardG: number
  /**
   * The broad lobe's own asymmetry. The shipped Mie's (sky.mieDirectionalG, 0.78 on Mars) is nearly as
   * peaked as the forward lobe, so the warm light round the sun was as bright and as tight as the blue
   * and hid it. Dust's diffuse light is much broader.
   */
  broadG: number
  /** The dust's extinction per channel, as a multiple of the shipped Mie's: grey on Mars. */
  ext: RGB
}
export const createDustOptics = (): DustOptics => ({ on: 0, broad: [1, 1, 1], forward: [0, 0, 0], forwardG: 0.9, broadG: 0.5, ext: [1, 1, 1] })

/**
 * The share of the light it meets that Martian dust scatters rather than absorbs, per channel:
 * its single-scattering albedo, high in the red and lowest in the blue that iron oxide drinks.
 */
export const MARS_DUST_ALBEDO: RGB = [0.97, 0.86, 0.66]
/**
 * The colour of the narrow forward peak, before its strength. Saturated (issue 493): the peak is the brightest
 * part of the sky, where the tone map's shoulder and the Mars grade's warm gain take most of its colour out,
 * so a paler blue reached the screen as white lilac.
 */
export const MARS_FORWARD_TINT: RGB = [0.12, 0.45, 1]
/** Dusky brown grey: the deep dusk sky away from the sun, as a glow tint (skyMath.glowTint). */
export const MARS_DUSK_TINT: RGB = [0.96, 1, 1.4]
/** The sine of the sun's height over which the forward peak takes over, from a low sun to a high one. */
export const MARS_FORWARD_FROM = -0.05, MARS_FORWARD_TO = 0.5

/**
 * The shipped Mie leans blue per channel (skyMath.MIE_CONST, about 2.2 times the red in the blue),
 * as haze of tiny droplets does. Dust a micron or two across dims every colour alike: these turn
 * the shipped Mie into a grey of the same mean strength.
 */
const MIE_GREY: RGB = [1.6031, 1.0611, 0.7231] // mean(MIE_CONST) / MIE_CONST[i]

/** True only on Mars (terrain.look 9) with the setting on. */
export function marsSkyActive(look: number, setting: number): boolean {
  return Math.round(Number(look)) === LOOK_MARS && Number(setting) > 0.5
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)
const smooth = (lo: number, hi: number, x: number) => { const t = clamp01((x - lo) / (hi - lo)); return t * t * (3 - 2 * t) }

/** The forward peak's weight for a sun at height `sunY` (sine): `noon` with the sun high, `low` as it sets. Continuous. */
export function marsForwardShare(sunY: number, noon: number, low: number): number {
  const y = Number.isFinite(sunY) ? sunY : 1
  const n = Math.max(0, Number(noon) || 0), l = Math.max(0, Number(low) || 0)
  return n + (l - n) * (1 - smooth(MARS_FORWARD_FROM, MARS_FORWARD_TO, y))
}

export interface MarsSkySettings { warmth: number; blueNoon: number; blueLow: number; tightness: number; spread: number }

/**
 * The hue of the sky's light under dust: its broad scattering albedo, with the Mie correction divided out.
 * `low`: how low the sun is, 0 to 1, which eases from one scattering to two for the longer path.
 */
export function dustFillTint(dust: DustOptics, low: number, out: [number, number, number]): [number, number, number] {
  for (let i = 0; i < 3; i++) {
    const albedo = dust.broad[i] / dust.ext[i]
    out[i] = albedo * (1 + low * (albedo - 1))
  }
  return out
}

/** How far Mars' own rust ground takes the place of the sky map's lower half, by its sun's height (`Environment.ts`). */
export const marsGroundReplace = (sunY: number): number => sunY > 0.02 ? 0.85 * Math.min(1, sunY * 4.5) : 0

/** Keep the meter's linear Rec. 709 luminance and fade back to starlight at night. */
export function dustFill(meter: readonly [number, number, number], tint: readonly [number, number, number], share: number, out: [number, number, number]): [number, number, number] {
  const scale = (0.2126 * meter[0] + 0.7152 * meter[1] + 0.0722 * meter[2]) / (0.2126 * tint[0] + 0.7152 * tint[1] + 0.0722 * tint[2])
  for (let i = 0; i < 3; i++) out[i] = meter[i] + (tint[i] * scale - meter[i]) * share
  return out
}

/** The dust's optics for this frame into `out`. `active` false leaves it off, as shipped. */
export function marsDustOptics(active: boolean, sunY: number, s: MarsSkySettings, out: DustOptics = createDustOptics()): DustOptics {
  if (!active) {
    out.on = 0
    out.broad[0] = out.broad[1] = out.broad[2] = 1
    out.forward[0] = out.forward[1] = out.forward[2] = 0
    out.ext[0] = out.ext[1] = out.ext[2] = 1
    return out
  }
  const w = Math.max(0, Number(s.warmth) || 0)
  for (let i = 0; i < 3; i++) {
    // Grey extinction; the scattered share is the albedo, by the warmth (0 grey dust, above 1 warmer still).
    out.ext[i] = MIE_GREY[i]
    out.broad[i] = Math.max(0, MIE_GREY[i] * (1 + (MARS_DUST_ALBEDO[i] - 1) * w))
  }
  const share = marsForwardShare(sunY, s.blueNoon, s.blueLow)
  for (let i = 0; i < 3; i++) out.forward[i] = MIE_GREY[i] * MARS_FORWARD_TINT[i] * share
  out.forwardG = Math.min(0.995, Math.max(0, Number(s.tightness) || 0))
  out.broadG = Math.min(0.95, Math.max(0, Number(s.spread) || 0))
  out.on = 1
  return out
}

/** The sun's apparent size as a share of the shipped disc: `size` on Mars with the setting on, else 1. */
export function marsSunScale(active: boolean, size: number): number {
  if (!active) return 1
  const s = Number(size)
  return Number.isFinite(s) && s > 0 ? s : 1
}

/** The shipped sun disc's edge, as the cosine of its angle (AlienSkyMesh). */
export const SUN_DISC_COS = 0.9999566769464484
/** How sharp the shipped disc's edge is, per unit of cosine. */
export const SUN_DISC_EDGE = 50000

/**
 * The disc's edge cosine and edge sharpness for a disc `scale` times the shipped size, so the
 * disc and its soft limb both shrink together: the edge's width in angle is a fixed share of the
 * disc's radius at every size. Exactly the shipped numbers at scale 1.
 */
export function sunDiscShape(scale: number, out: [number, number] = [SUN_DISC_COS, 1]): [number, number] {
  if (scale === 1 || !(scale > 0)) { out[0] = SUN_DISC_COS; out[1] = 1; return out }
  const angle = Math.acos(SUN_DISC_COS) * scale
  out[0] = Math.cos(angle)
  // 1 - cos is about angle squared over 2, so the edge's width in cosine scales by the square.
  out[1] = 1 / (scale * scale)
  return out
}

/**
 * How much higher the sun stands for the ice wisps than for the ground, as a sine: they float
 * far above the land, so they keep the low sun a little after sunset and catch it first at dawn.
 */
export const MARS_CIRRUS_SUN_LIFT = 0.12

/**
 * The ice wisps' look (AlienSkyMesh). Their most opacity at the full amount: a veil found on a second
 * look. Round two of review (10 December 2026) found the first wisps five to ten times too strong;
 * round three found the next ones invisible, so this sits between them.
 */
export const MARS_WISP_OPACITY = 0.18
/** A wisp is never brighter than the sky behind it by more than this factor. */
export const MARS_WISP_MAX_GAIN = 1.2
/** The wisps fade out toward the sun from 30 degrees and are gone inside 20 degrees of it (cosines; issue 493). */
export const MARS_WISP_SUN_OUTER = 0.86602540 // cos 30 degrees
export const MARS_WISP_SUN_INNER = 0.93969262 // cos 20 degrees
/** The horizon haze steps aside within these angles of a low sun (cosines of 35 and 5 degrees). */
export const MARS_GLOW_CLEAR_OUTER = 0.81915204
export const MARS_GLOW_CLEAR_INNER = 0.99619470

/**
 * How far the sky's horizon haze band steps aside inside the sun's forward glow, 0 to 1. The band is
 * the same dust the march draws; at a low sun its broad warm wash replaced half the sky's colour 2 to
 * 14 degrees up and hid the dust's blue glow. Rises with the forward peak's own low-sun weight, so it
 * is 0 with the sun high and changes continuously. 0 off Mars.
 */
export function marsGlowClear(active: boolean, sunY: number, strength: number): number {
  if (!active) return 0
  const k = Math.min(1, Math.max(0, Number(strength) || 0))
  return k * marsForwardShare(sunY, 0, 1)
}

/**
 * The sun's disc through the dust's whole column (round 3, 10 December 2026). Over Mars the dust's
 * optical depth overhead is about 0.3 to 0.9; a low sun shines through it many times over, so the
 * setting sun is a dim small disc. The sky's own march carries far less dust than that (the sky's
 * colour is tuned on it), so the disc alone takes the rest: exp(-depth (m - 1)), m the sun's air mass,
 * so with the sun overhead nothing changes. Never below exp(-MARS_DISC_DEPTH_MOST): the sun is always
 * there. 1 off Mars.
 *
 * Why it matters on screen: the disc is pure white (its radiance clamps every channel at the same
 * value) and carries 15 to 30 times the power of all the sky's own light within 10 degrees of a low
 * sun. The post chain's bloom, which only the disc passes, spread a few percent of that white over the
 * glow round the sun and turned the dust's blue to grey at every setting.
 */
export const MARS_DISC_DEPTH_MOST = 5
export function marsSunsetDisc(active: boolean, sunY: number, depth: number): number {
  if (!active) return 1
  const k = Math.max(0, Number(depth) || 0)
  if (k === 0) return 1
  const h = Math.max(0, Math.asin(Math.min(1, Math.max(-1, Number.isFinite(sunY) ? sunY : 1))) * 180 / Math.PI)
  // Kasten and Young's air mass.
  const m = 1 / (Math.sin(h * Math.PI / 180) + 0.50572 * Math.pow(h + 6.07995, -1.6364))
  return Math.exp(-Math.min(MARS_DISC_DEPTH_MOST, k * Math.max(0, m - 1)))
}

const fract = (x: number) => x - Math.floor(x)
/** The sky shader's gradient noise (AlienSkyMesh noiseFp32), on the CPU: for finding the wisps in a capture and for tests. */
export function skyNoise2(x: number, y: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10), uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10)
  const px0 = fract(ix * 0.1031), px1 = fract((ix + 1) * 0.1031)
  const py0 = fract(iy * 0.103), py1 = fract((iy + 1) * 0.103)
  const pz0 = fract(ix * 0.0973), pz1 = fract((ix + 1) * 0.0973)
  const s0 = px0 + pz0, s1 = px1 + pz1
  const b0 = px0 * pz0 + s0 * 33.33, b1 = px1 * pz1 + s1 * 33.33
  const c0 = s0 + 33.33, c1 = s1 + 33.33
  const g = (pxv: number, pyv: number, pzv: number, d: number, vx: number, vy: number) => {
    const qx = pxv + d, qy = pyv + d, qz = pzv + d
    return (fract((qx + qy) * qz) * 2 - 1) * vx + (fract((qx + qz) * qy) * 2 - 1) * vy
  }
  const a = g(px0, py0, pz0, b0 + py0 * c0, fx, fy)
  const b = g(px1, py0, pz1, b1 + py0 * c1, fx - 1, fy)
  const cc = g(px0, py1, pz0, b0 + py1 * c0, fx, fy - 1)
  const d = g(px1, py1, pz1, b1 + py1 * c1, fx - 1, fy - 1)
  const top = a + (b - a) * ux, bottom = cc + (d - cc) * ux
  return (top + (bottom - top) * uy) * 1.6
}

export interface WispSky { on: number; radius: number; altitude: number; cloudHeight: number }
/**
 * Where the wisps' rare patches are, toward unit direction `dir`: the CPU twin of the patch mask in
 * the sky's shader (0 none, up to 1), on the planet's cloud shell as atmoNodes.cloudShellNode maps it.
 * The fibres themselves are not mirrored.
 */
export function marsWispPatch(dir: [number, number, number], sky: WispSky, amount: number, scale: number, wind: [number, number]): number {
  if (!(amount > 0.001) || !(dir[1] > 0)) return 0
  let ux: number, uz: number
  if (sky.on > 0) {
    const R = sky.radius, h0 = Math.max(sky.altitude, 0.5), cloud = sky.cloudHeight
    const rc = R + h0, shell = R + cloud, mu = dir[1], flat = Math.hypot(dir[0], dir[2])
    const rs = rc * flat, disc = (shell - rs) * (shell + rs)
    if (!(disc > 0)) return 0
    const root = Math.sqrt(disc), b = rc * mu
    const t = h0 < cloud ? root - b : -b - root
    if (!(t > 0)) return 0
    const up = Math.min(1, Math.max(-1, (rc + mu * t) / shell)), s2 = 1 - up * up
    const arc = 1 + s2 * (1 / 6 + s2 * (3 / 40 + s2 * (15 / 336)))
    const k = t * arc * 5 / Math.max(cloud, 0.04)
    ux = dir[0] * k; uz = dir[2] * k
  } else {
    const k = 1 / Math.max(dir[1], 0.04)
    ux = dir[0] * k; uz = dir[2] * k
  }
  ux *= scale; uz *= scale
  const qx = (ux * wind[0] + uz * wind[1]) * 5, qy = (ux * -wind[1] + uz * wind[0]) * 5
  const W = MARS_WISP
  const n = skyNoise2(qx * W.patchFreq[0] + 3.1, qy * W.patchFreq[1] + 7.7) * 0.5 + 0.5
  return smooth(W.patchBase - amount * W.patchSlope, W.patchTop, n)
}

/**
 * The ice wisps' shape (issue 493), one set of numbers for the sky's shader and the CPU mirror
 * below, so the wisps can be measured without a screen. Tuned to the targets in tests/sky:
 * coverage a few percent of the sky, peak opacity under 0.1, no patch over 3% of a frame, none
 * within 20 degrees of the sun.
 */
export const MARS_WISP = {
  /** The patch mask: noise frequency across and along the wind, and its threshold (base less amount times slope, up to top). */
  patchFreq: [0.12, 0.3] as const, patchBase: 0.82, patchSlope: 0.3, patchTop: 1.0,
  /** The slow curl that bends the fibres: frequency and strength. */
  curlFreq: 0.22, curl: 1.6,
  /** How much the streaking varies along the fibres: frequency, share and base. */
  stretchFreq: 0.09, stretchShare: 0.45, stretchBase: 0.7,
  /** Two scales of soft ridged fibres: frequencies, ridge thresholds and weights. */
  fine1: [1.0, 2.6] as const, fine2: [2.1, 5.4] as const, ridge1: 0.72, ridge2: 0.82, weight1: 0.7, weight2: 0.3,
} as const

export interface WispTuning { amount: number; streak: number; scale: number; wind: [number, number]; drift: number }

/**
 * The wisps' opacity toward unit direction `dir`, the CPU twin of the sky shader's (fp32 noise),
 * before the brightness cap: the patch mask, the curl, the varying streaking, the two fibre
 * scales, the horizon fade and the sun's exclusion.
 */
export function marsWispAlpha(dir: [number, number, number], sky: WispSky, sun: [number, number, number], t: WispTuning): number {
  if (!(t.amount > 0.001) || !(dir[1] > 0)) return 0
  const cosSun = dir[0] * sun[0] + dir[1] * sun[1] + dir[2] * sun[2]
  const sunFade = 1 - smooth(MARS_WISP_SUN_OUTER, MARS_WISP_SUN_INNER, cosSun)
  const fade = (sky.on > 0 ? shellGrazingFade(dir, sky) : smooth(0, 0.08, dir[1])) * smooth(0.08, 0.24, dir[1]) * sunFade
  if (!(fade > 0.001)) return 0
  const uv = wispUv(dir, sky)
  if (!uv) return 0
  const ux = uv[0] * t.scale, uz = uv[1] * t.scale
  const qx = (ux * t.wind[0] + uz * t.wind[1]) * 5, qy = (ux * -t.wind[1] + uz * t.wind[0]) * 5
  const W = MARS_WISP
  const patch = smooth(W.patchBase - t.amount * W.patchSlope, W.patchTop, skyNoise2(qx * W.patchFreq[0] + 3.1, qy * W.patchFreq[1] + 7.7) * 0.5 + 0.5)
  if (!(patch > 0.001)) return 0
  const cx = skyNoise2(qx * W.curlFreq + 1.7, qy * W.curlFreq + 9.2) * W.curl, cy = skyNoise2(qx * W.curlFreq + 8.3, qy * W.curlFreq + 2.8) * W.curl
  const stretch = t.streak * (skyNoise2(qx * W.stretchFreq + 4.4, qy * W.stretchFreq + 0.6) * W.stretchShare + W.stretchBase)
  const px = qx / stretch + t.drift + cx, py = qy + cy
  const r1 = 1 - Math.abs(skyNoise2(px * W.fine1[0], py * W.fine1[1]))
  const r2 = 1 - Math.abs(skyNoise2(px * W.fine2[0] + 5.2, py * W.fine2[1] + 1.3))
  const fibres = smooth(W.ridge1, 1, r1) * W.weight1 + smooth(W.ridge2, 1, r2) * W.weight2
  return Math.min(1, Math.max(0, fibres * patch)) * t.amount * MARS_WISP_OPACITY * fade
}

/** The cloud shell's place toward `dir` (atmoNodes.cloudShellNode), as the wisps' uv before their scale; null where the shell is not in view. */
function wispUv(dir: [number, number, number], sky: WispSky): [number, number] | null {
  if (!(sky.on > 0)) { const k = 1 / Math.max(dir[1], 0.04); return [dir[0] * k, dir[2] * k] }
  const R = sky.radius, h0 = Math.max(sky.altitude, 0.5), cloud = sky.cloudHeight
  const rc = R + h0, shell = R + cloud, mu = dir[1], rs = rc * Math.hypot(dir[0], dir[2])
  const disc = (shell - rs) * (shell + rs)
  if (!(disc > 0)) return null
  const root = Math.sqrt(disc), b = rc * mu, t = h0 < cloud ? root - b : -b - root
  if (!(t > 0)) return null
  const up = Math.min(1, Math.max(-1, (rc + mu * t) / shell)), s2 = 1 - up * up
  const arc = 1 + s2 * (1 / 6 + s2 * (3 / 40 + s2 * (15 / 336)))
  const k = t * arc * 5 / Math.max(cloud, 0.04)
  return [dir[0] * k, dir[2] * k]
}
function shellGrazingFade(dir: [number, number, number], sky: WispSky): number {
  const R = sky.radius, h0 = Math.max(sky.altitude, 0.5), cloud = sky.cloudHeight
  const rc = R + h0, shell = R + cloud, mu = dir[1], rs = rc * Math.hypot(dir[0], dir[2])
  const disc = (shell - rs) * (shell + rs)
  if (!(disc > 0)) return 0
  const root = Math.sqrt(disc), b = rc * mu, t = h0 < cloud ? root - b : -b - root
  if (!(t > 0)) return 0
  const grazing = Math.abs(t + b) / shell
  return grazing < 0.16 ? smooth(0, 1, grazing / 0.16) : 1
}

/**
 * Whether the sun's look draws its air corona and wide dust lobe (and the fans they carry), 1, or the sky's
 * march owns them, 0 (issue 493). On Mars with sky.marsRealism the march draws the dust's forward scattering
 * itself, a broad warm lobe and a narrow blue one, and that is the aureole. The look drew it a second time,
 * widened about three times as for thick dusty air (sunOptics eases any air past 0.2 to full and takes the
 * preset's dust at full depth, where the march takes it at the world's 0.32) and held on screen whatever the
 * exposure: 1.2 to 9.6 times the sky's own light beyond 10 degrees of a sun 8 degrees up, so the brown sky went
 * pale blue grey, and its slow fans made a cross through the noon sun. The eye's tight core stays.
 */
export function marsDustOwnsAureole(active: boolean): number {
  return active ? 0 : 1
}

/**
 * Daylight stars and the Milky Way on Mars (issue 493): the shipped sky lets them through by day on
 * thin-air worlds (the day star gain and the star field's own (1 - air) / exposure term), and the noon
 * frame showed stars over the Martian day sky, where its butterscotch glow hides them. On Mars with
 * sky.marsRealism they fade out as the sun rises past the horizon, by its height, inside the air only.
 * 1 everywhere else and at night.
 */
export function marsDayStars(active: boolean, sunY: number): number {
  return active ? 1 - smooth(-0.1, 0.02, Number.isFinite(sunY) ? sunY : 1) : 1
}

/** 1 with the camera inside the planet's shell of air, falling to 0 between half its height and its top (orbit). */
export function marsInsideAir(altitude: number, shellHeight: number): number {
  const h = Math.max(1, Number(shellHeight) || 1)
  return 1 - smooth(0.5 * h, h, Number.isFinite(altitude) ? altitude : 0)
}
