import type { Node } from 'three/webgpu'
import { Fn, If, abs, clamp, dot, exp, float, floor, fract, max, min, mix, sin, smoothstep, time, uniform, vec3, vec4, wgslFn } from 'three/tsl'
import { params } from '../../../shared/params'
import { enableF16, fastGalacticNoise3, useShaderF16 } from '../../core/shaderF16'
import { milkyWayAltitude, milkyWayDust, milkyWayGlow, milkyWayLook, milkyWayTint, milkyWayWander, milkyWayWidth } from './milkyWayParams'

/** Direction and pixel footprint in the rotating celestial frame. Gain includes sky visibility. */
export interface GalacticSkyInputs {
  skyDir: Node<'vec3'>
  pixelAngle: Node<'float'>
  starSize: Node<'float'>
  radius: Node<'float'>
  twinkle: Node<'float'>
  clarity: Node<'float'>
  gain: Node<'float'>
  orbitalStars: Node<'float'>
  milkyWay: Node<'float'>
  boost: Node<'float'>
  exposure: Node<'float'>
  /** Optional compile-time Milky Way look (0 = legacy band, 1 = organic band). Omitted builds both dynamically. */
  milkyWayLookMode?: 0 | 1
  /** When true (Mobile Minimal..High), trims the 3rd sub-pixel dust octave in organicBand while preserving brightness. */
  leanMobile?: boolean
}

type RGB = readonly [number, number, number]
type N = Node<'float'>
type V = Node<'vec3'>
const TILT = 55 * Math.PI / 180
const NORMAL: RGB = [0, Math.cos(TILT), Math.sin(TILT)]
const BAND_LIMIT = .35
const COOL: RGB = [.14, .22, .44], WARM: RGB = [.55, .38, .23], ROSE: RGB = [.36, .13, .23]
const AMBER: RGB = [1, .57, .32], BLUE: RGB = [.52, .70, 1], GOLD: RGB = [1, .88, .68], WHITE: RGB = [.89, .94, 1]
const LUMA: RGB = [.2126, .7152, .0722]
const CELLS = [135, 260, 460] as const
type Tier = 0 | 1 | 2
const RADIUS = [1.16, .72, .43] as const
// A centre moves at most .08 cells on any axis. Clip its whole filter to this cell.
const MAX_RADIUS = .415
const HERO_CUTOFF = 3
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
const lerp = (a: number, b: number, f: number) => a + (b - a) * f
const fraction = (x: number) => x - Math.floor(x)

// Eight lattice values with smooth trilinear interpolation. Hash four XY corners at once.
const galacticNoise3Fn: any = Fn(([p]: [V]) => {
  const i = floor(p).toVar(), f = fract(p).toVar()
  const u = f.mul(f).mul(vec3(3).sub(f.mul(2))).toVar()
  const key = vec4(0, 1, 57, 58).add(dot(i, vec3(1, 57, 113))).toVar()
  const p0 = fract(key.mul(.1031)).toVar(), q0 = p0.mul(p0.add(33.33)).toVar(), l0 = fract(q0.mul(q0.add(q0)))
  const p1 = fract(key.add(113).mul(.1031)).toVar(), q1 = p1.mul(p1.add(33.33)).toVar(), l1 = fract(q1.mul(q1.add(q1)))
  const z = mix(l0, l1, u.z).toVar()
  return mix(mix(z.x, z.y, u.x), mix(z.z, z.w, u.x), u.y)
}).setLayout({
  name: 'galacticNoise3',
  type: 'float',
  inputs: [{ name: 'pPos', type: 'vec3' }],
})

function noise3(p: V): N {
  return fastGalacticNoise3(p, galacticNoise3Fn)
}

function noiseCpu(x: number, y: number, z: number): number {
  const key = Math.floor(x) + 57 * Math.floor(y) + 113 * Math.floor(z)
  const u = smooth(0, 1, fraction(x)), v = smooth(0, 1, fraction(y)), w = smooth(0, 1, fraction(z))
  const hash = (n: number) => {
    const p = fraction(n * .1031), q = p * (p + 33.33)
    return fraction(q * (q + q))
  }
  const plane = (k: number) => lerp(lerp(hash(k), hash(k + 1), u), lerp(hash(k + 57), hash(k + 58), u), v)
  return lerp(plane(key), plane(key + 113), w)
}

/** CPU reference for sampling dust structure on unit sky directions, without a longitude seam. */
export function galacticBandSample([x, y, z]: RGB) {
  const lat = y * NORMAL[1] + z * NORMAL[2], width = Math.abs(lat)
  const halo = .35 * Math.exp(-4.5 * lat * lat)
  const envelope = Math.exp(-30 * lat * lat) * (1 - smooth(.28, BAND_LIMIT, width))
  if (!envelope) return { envelope, halo, bandMask: 0, rift: 0, bulge: 0, cloud: 0 }
  const n = (scale: number, phase: number) => noiseCpu(x * scale + phase, y * scale - phase, z * scale + 2 * phase)
  const warp = n(3, 7), mid = n(8, 13), grain = n(21, 23)
  const cloud = .52 * warp + .32 * mid + .16 * grain
  const lane = lat + (warp - .5) * .19 + (mid - .5) * .075
  const rift = (1 - smooth(.009, .060, Math.abs(lane))) * (.55 + .45 * grain)
  const bulge = smooth(.38, 1, x) * Math.exp(-32 * lat * lat)
  return { envelope, halo, bandMask: Math.min(1, envelope * (.3 + cloud) * (1 - .78 * rift)), rift, bulge, cloud }
}

/**
 * The organic band (#510, `sky.milkyWayLook`): broad and uneven, its spine wandering a few
 * degrees off the great circle, star clouds mottled at several scales, and dust that is a
 * ragged, broken rift with patchy lanes rather than one dark line. Colour is close to neutral,
 * warmer toward the bulge and in dusty parts, cooler far from it; `tint` is its saturation.
 * At its brightest it is about half the old band's peak, and it stays far below the brightest
 * stars at every clarity (tests/sky/galactic-sky.test.ts).
 */
/** `altitude` (sky.milkyWayAltitude): 1 is the shipped brightening as the air thins, 0 none. */
export interface MilkyWayTune { glow: number; width: number; wander: number; dust: number; tint: number; altitude?: number }
export const MILKY_WAY_DEFAULTS: MilkyWayTune = {
  glow: milkyWayGlow.def.default, width: milkyWayWidth.def.default, wander: milkyWayWander.def.default,
  dust: milkyWayDust.def.default, tint: milkyWayTint.def.default, altitude: milkyWayAltitude.def.default,
}
/** Neutral, warm and cool tints, each of luminance 1. */
const NEUTRAL: RGB = [1, 1, 1], WARM_TINT: RGB = [1.18, .97, .74], COOL_TINT: RGB = [.88, 1.0, 1.17]
/** Exposed luminance of the organic band where its star clouds are densest, at full clarity. */
const ORGANIC_SCALE = .095
const ORGANIC_LIMIT = .5
const fbm3Cpu = (x: number, y: number, z: number, scale: number, phase: number) => {
  const n = (s: number, ph: number) => noiseCpu(x * s + ph, y * s - ph, z * s + 2 * ph)
  return .55 * n(scale, phase) + .3 * n(scale * 2.03, phase + 1) + .15 * n(scale * 4.1, phase + 2)
}

/** CPU reference of the organic band at one sky direction (rotating celestial frame, unit length). */
export function organicBandSample([x, y, z]: RGB, t: MilkyWayTune = MILKY_WAY_DEFAULTS) {
  const lat0 = y * NORMAL[1] + z * NORMAL[2]
  const halo = .12 * Math.exp(-4.5 * lat0 * lat0)
  if (Math.abs(lat0) >= ORGANIC_LIMIT) return { lat: lat0, spine: 0, core: 0, dust: 0, mottle: 0, bulge: 0, halo, mask: 0, lum: halo * t.glow }
  const n = (s: number, ph: number) => noiseCpu(x * s + ph, y * s - ph, z * s + 2 * ph)
  const w1 = n(1.3, 3), w2 = n(2.6, 5), r1 = n(1.9, 29), r2 = n(3.4, 37)
  const spine = t.wander * .25 * ((w1 - .5) + .5 * (w2 - .5))
  const lat = lat0 - spine
  const sigma = t.width * .15 * (.75 + .55 * w2)
  const edge = 1 - smooth(.4, ORGANIC_LIMIT, Math.abs(lat0))
  const core = Math.exp(-lat * lat / (2 * sigma * sigma)) * edge
  const mottle = smooth(.28, .8, fbm3Cpu(x, y, z, 4.5, 17))
  const riftWidth = .02 + .035 * r2
  const rift = (1 - smooth(0, riftWidth, Math.abs(lat - (r1 - .5) * .1))) * smooth(.46, .66, r2)
  const lanes = smooth(.56, .8, fbm3Cpu(x, y, z, 9, 41))
  const dust = Math.min(.95, Math.min(.85, rift * .85 + lanes * .5 * core) * t.dust)
  const bulge = smooth(.3, 1, x) * Math.exp(-lat * lat / (2 * (1.4 * sigma) ** 2))
  const lum = t.glow * (core * (.45 + .9 * mottle) * (1 - dust) * (1 + .8 * bulge)) + halo * t.glow
  const mask = Math.min(1, core * (.45 + .9 * mottle) * (1 - dust) * .8)
  return { lat, spine, core, dust, mottle, bulge, halo, mask, lum }
}

/** Exposed diffuse RGB of the organic band at full sky visibility, before line-of-sight extinction. */
export function organicBandRGB(direction: RGB, clarity: number, intensity: number, t: MilkyWayTune = MILKY_WAY_DEFAULTS): RGB {
  const b = organicBandSample(direction, t)
  const warmth = Math.min(1, Math.max(0, b.bulge * .8 + b.dust * .5 + (b.mottle - .5) * .2))
  const k = intensity * ORGANIC_SCALE * b.lum * lerp(.25, lerp(.25, 1, t.altitude ?? 1), smooth(.15, 1, clarity))
  return [0, 1, 2].map(i => k * lerp(NEUTRAL[i], lerp(COOL_TINT[i], WARM_TINT[i], warmth), t.tint)) as unknown as RGB
}

/** Exposed diffuse RGB at full sky visibility, before line-of-sight extinction. */
export function galacticBandRGB(direction: RGB, clarity: number, intensity: number, altitude = milkyWayAltitude.def.default): RGB {
  const { bandMask, halo, bulge, cloud } = galacticBandSample(direction)
  const rgb = (i: number) => {
    const colour = lerp(COOL[i], WARM[i], bulge) + ROSE[i] * smooth(.52, .78, cloud) * .38
    return intensity * (COOL[i] * halo * lerp(.10, lerp(.10, .26, altitude), clarity)
      + colour * bandMask * (.38 + cloud) * lerp(.17, lerp(.17, .85, altitude), smooth(.15, 1, clarity)))
  }
  return [rgb(0), rgb(1), rgb(2)]
}

/** Peak luminance before filtering in exposed linear units, at full visibility. */
export function heroPeak(magnitude: number, clarity: number, boost: number) {
  const m3 = magnitude ** 3
  return lerp(.10 + .54 * m3 + 1.90 * smooth(.9, .98, magnitude), (.12 + 1.3 * m3 + 2.9 * smooth(.9, .98, magnitude)) * boost / 2.2, clarity)
}

/** Radial reference in star-cell units. Filtering broadens the core and conserves its energy. */
export function heroProfile(distance: number, radius: number, pixelAngle: number, size: number, exposedPeak: number, clarity: number, magnitude: number) {
  const intrinsic = radius * RADIUS[0] * (1 + .55 * (1 - clarity) * smooth(.90, .98, magnitude))
  const wanted = Math.max(intrinsic, pixelAngle * CELLS[0] * size * .5)
  const width = Math.min(wanted, MAX_RADIUS)
  const core = 1 - smooth(0, width, distance)
  const halo = (1 - smooth(0, Math.min(MAX_RADIUS, width * 1.55), distance)) ** 2
  return (intrinsic / wanted) ** 2 * (core + .045 * smooth(.65, 1, clarity) * smooth(HERO_CUTOFF, 4.2, exposedPeak) * halo * (1 - core))
}

/** The single-cell hero sample, for reporting brightness across a camera footprint.
 * Magnitude is independent of the distance from the projected disc centre. */
export function sampleHero(direction: RGB, radius: number, pixelAngle: number, size: number,
  clarity: number, boost: number, gain: number, exposure: number) {
  const sp = direction.map(c => c * CELLS[0])
  const p = sp.map((c, i) => fraction(Math.floor(c) * [.1031, .1030, .0973][i]))
  const d = p[0] * (p[1] + 33.33) + p[1] * (p[0] + 33.33) + p[2] * (p[2] + 33.33)
  const [x, y, z] = p.map(n => n + d)
  const h = [fraction((x + y) * z), fraction((x + x) * y), fraction((y + x) * x)]
  if (h[0] <= .96) return 0
  const distance = Math.hypot(...sp.map((n, i) => fraction(n) - .5 - (h[i] - .5) * .16))
  const peak = heroPeak(h[1], clarity, boost)
  return gain * peak * heroProfile(distance, radius, pixelAngle, size, peak * gain, clarity, h[1]) / Math.max(.001, exposure)
}

// Standalone WGSL f16 star layer (keeps cell hash and time phase in f32, runs disc/color/profile math in f16).
const galacticStarLayerF16 = wgslFn(`
fn galacticStarLayerF16(
  pTier: f32, pCells: f32, pRadScale: f32,
  pSkyDir: vec3<f32>, pPixelAng: f32, pStarSz: f32,
  pRadius: f32, pTwinkle: f32, pGain: f32,
  pMilky: f32, pBoost: f32, pMask: f32,
  pClarity: f32, pTime: f32
) -> vec3<f32> {
  let sp = pSkyDir * pCells;
  let hp = fract(floor(sp) * vec3<f32>(0.1031, 0.1030, 0.0973));
  let hq = hp + dot(hp, hp.yxz + 33.33);
  let hIn = fract((hq.xxy + hq.yxx) * hq.zyx);
  var chance: f32 = 0.0;
  if (pTier < 0.5) {
    chance = 0.04;
  } else if (pTier < 1.5) {
    chance = pMask * 0.15 + 0.07;
  } else {
    chance = pMask * 0.29;
  }
  if (hIn.x <= 1.0 - chance) {
    return vec3<f32>(0.0);
  }
  let offset = fract(sp) - 0.5 - (hIn - 0.5) * 0.16;
  let dist2 = dot(offset, offset);
  let baseRadius = pRadius * pRadScale;
  var intrinsic = baseRadius;
  if (pTier < 0.5) {
    intrinsic = baseRadius * (1.0 + (1.0 - pClarity) * 0.55 * smoothstep(0.90, 0.98, hIn.y));
  }
  let wanted = max(intrinsic, pPixelAng * (pCells * 0.5) * pStarSz);
  let widthIn = min(wanted, ${MAX_RADIUS});
  var outerIn = widthIn;
  if (pTier < 0.5) {
    outerIn = min(${MAX_RADIUS}, widthIn * 1.55);
  }
  if (dist2 >= outerIn * outerIn) {
    return vec3<f32>(0.0);
  }
  let d = f16(sqrt(dist2));
  let width = f16(widthIn);
  let outer = f16(outerIn);
  let h = vec3<f16>(hIn);
  let clarity = f16(pClarity);
  let core = 1.0h - smoothstep(0.0h, width, d);
  let mag = h.y;
  let mag3 = mag * mag * mag;
  var peak: f16 = 0.0h;
  var profile: f16 = core;
  if (pTier < 0.5) {
    let lowP = mag3 * 0.54h + 0.10h + smoothstep(0.9h, 0.98h, mag) * 1.90h;
    let hiP = (mag3 * 1.3h + 0.12h + smoothstep(0.9h, 0.98h, mag) * 2.9h) * f16(pBoost * (1.0 / 2.2));
    peak = mix(lowP, hiP, clarity);
    let halo = 1.0h - smoothstep(0.0h, outer, d);
    let expPeak = f32(peak) * pGain;
    profile = profile + halo * halo * (1.0h - core) * 0.045h * smoothstep(0.65h, 1.0h, clarity) * f16(smoothstep(${HERO_CUTOFF}.0, 4.2, expPeak));
  } else if (pTier < 1.5) {
    peak = mix(0.32h, 1.2h, clarity) * (mag3 * 0.8h + 0.2h);
  } else {
    peak = 0.46h * f16(pMask);
  }
  let warm = mix(vec3<f16>(${AMBER[0]}h, ${AMBER[1]}h, ${AMBER[2]}h), vec3<f16>(${GOLD[0]}h, ${GOLD[1]}h, ${GOLD[2]}h), smoothstep(0.0h, 0.36h, h.z));
  let pale = mix(warm, vec3<f16>(${WHITE[0]}h, ${WHITE[1]}h, ${WHITE[2]}h), smoothstep(0.36h, 0.72h, h.z));
  let colour = mix(pale, vec3<f16>(${BLUE[0]}h, ${BLUE[1]}h, ${BLUE[2]}h), smoothstep(0.72h, 1.0h, h.z));
  let lum = dot(colour, vec3<f16>(${LUMA[0]}h, ${LUMA[1]}h, ${LUMA[2]}h));
  let spectral = mix(vec3<f16>(1.0h), colour / max(lum, 0.0001h), mix(0.40h, 1.0h, clarity));
  let twSin = f16(sin(pTime * (hIn.z * 1.4 + 0.6) + hIn.y * 6.2832) * 0.5 + 0.5);
  let twinkle = 1.0h - f16(pTwinkle) * twSin;
  let spread = f16(intrinsic / max(wanted, 1e-6));
  var population: f16 = 1.0h;
  if (pTier > 0.5 && pTier < 1.5) {
    population = select(f16(min(pMilky, 1.0)), 1.0h, hIn.x > 0.93);
  }
  return vec3<f32>(spectral * (population * peak * profile * spread * spread * twinkle));
}
`)

// Single-level WGSL/GLSL fp32 fallback function shared across all three star tiers (0, 1, 2).
const galacticStarLayerFn: any = Fn(([tierF, cells, radScale, skyDir, pixelAngle, starSize, radiusU, twinkleU, gainU, milkyWayU, boostU, mask, clarity, tNow]: [N, N, N, V, N, N, N, N, N, N, N, N, N, N]) => {
  const sp = skyDir.mul(cells).toVar()
  const hp = fract(floor(sp).mul(vec3(.1031, .1030, .0973))).toVar()
  const hq = hp.add(dot(hp, hp.yxz.add(33.33))).toVar()
  const h = fract(hq.xxy.add(hq.yxx).mul(hq.zyx)).toVar()
  const light = vec3(0).toVar()
  const chance = float(0).toVar()
  If(tierF.lessThan(0.5), () => { chance.assign(0.04) })
    .ElseIf(tierF.lessThan(1.5), () => { chance.assign(mask.mul(.15).add(.07)) })
    .Else(() => { chance.assign(mask.mul(.29)) })
  If(h.x.greaterThan(float(1).sub(chance)), () => {
    const offset = fract(sp).sub(.5).sub(h.sub(.5).mul(.16)).toVar()
    const dist2 = dot(offset, offset).toVar()
    const baseRadius = radiusU.mul(radScale).toVar()
    const intrinsic = float(baseRadius).toVar()
    If(tierF.lessThan(0.5), () => {
      intrinsic.assign(baseRadius.mul(float(1).add(float(1).sub(clarity).mul(.55).mul(smoothstep(.90, .98, h.y)))))
    })
    const wanted = max(intrinsic, pixelAngle.mul(cells.mul(.5)).mul(starSize)).toVar()
    const width = min(wanted, MAX_RADIUS).toVar()
    const outer = float(width).toVar()
    If(tierF.lessThan(0.5), () => { outer.assign(min(MAX_RADIUS, width.mul(1.55))) })
    If(dist2.lessThan(outer.mul(outer)), () => {
      const d = dist2.sqrt().toVar(), core = float(1).sub(smoothstep(0, width, d)).toVar()
      const mag = h.y, mag3 = mag.mul(mag).mul(mag).toVar()
      const peak = float(0).toVar()
      const profile = float(core).toVar()
      If(tierF.lessThan(0.5), () => {
        peak.assign(mix(mag3.mul(.54).add(.10).add(smoothstep(.9, .98, mag).mul(1.90)), mag3.mul(1.3).add(.12).add(smoothstep(.9, .98, mag).mul(2.9)).mul(boostU).div(2.2), clarity))
        const halo = float(1).sub(smoothstep(0, outer, d)).toVar()
        profile.addAssign(halo.mul(halo).mul(float(1).sub(core)).mul(.045).mul(smoothstep(.65, 1, clarity)).mul(smoothstep(HERO_CUTOFF, 4.2, peak.mul(gainU))))
      }).ElseIf(tierF.lessThan(1.5), () => {
        peak.assign(mix(.32, 1.2, clarity).mul(mag3.mul(.8).add(.2)))
      }).Else(() => {
        peak.assign(float(.46).mul(mask))
      })
      const warm = mix(vec3(...AMBER), vec3(...GOLD), smoothstep(0, .36, h.z))
      const pale = mix(warm, vec3(...WHITE), smoothstep(.36, .72, h.z))
      const colour = mix(pale, vec3(...BLUE), smoothstep(.72, 1, h.z)).toVar()
      const spectral = mix(vec3(1), colour.div(dot(colour, vec3(...LUMA))), mix(.40, 1, clarity))
      const twinkle = float(1).sub(twinkleU.mul(sin(tNow.mul(h.z.mul(1.4).add(.6)).add(h.y.mul(6.2832))).mul(.5).add(.5)))
      const spread = intrinsic.div(wanted).toVar()
      const population = float(1).toVar()
      If(tierF.greaterThan(0.5).and(tierF.lessThan(1.5)), () => {
        population.assign(mix(min(milkyWayU, 1), 1, h.x.greaterThan(.93).toFloat()))
      })
      light.assign(spectral.mul(population).mul(peak).mul(profile).mul(spread.mul(spread)).mul(twinkle))
    })
  })
  return light
}).setLayout({
  name: 'galacticStarLayer',
  type: 'vec3',
  inputs: [
    { name: 'pTier', type: 'float' }, { name: 'pCells', type: 'float' }, { name: 'pRadScale', type: 'float' },
    { name: 'pSkyDir', type: 'vec3' }, { name: 'pPixelAng', type: 'float' }, { name: 'pStarSz', type: 'float' },
    { name: 'pRadius', type: 'float' }, { name: 'pTwinkle', type: 'float' }, { name: 'pGain', type: 'float' },
    { name: 'pMilky', type: 'float' }, { name: 'pBoost', type: 'float' }, { name: 'pMask', type: 'float' },
    { name: 'pClarity', type: 'float' }, { name: 'pTime', type: 'float' },
  ],
})

function layer(tier: Tier, i: GalacticSkyInputs, mask: N, clarity: N): V {
  return Fn((_: unknown[], builder: any) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return galacticStarLayerF16({
        pTier: float(tier), pCells: float(CELLS[tier]), pRadScale: float(RADIUS[tier]),
        pSkyDir: i.skyDir, pPixelAng: i.pixelAngle, pStarSz: i.starSize,
        pRadius: i.radius, pTwinkle: i.twinkle, pGain: i.gain,
        pMilky: i.milkyWay, pBoost: i.boost, pMask: mask,
        pClarity: clarity, pTime: time,
      })
    }
    return galacticStarLayerFn(
      float(tier), float(CELLS[tier]), float(RADIUS[tier]),
      i.skyDir, i.pixelAngle, i.starSize, i.radius, i.twinkle, i.gain, i.milkyWay, i.boost, mask, clarity, time,
    )
  })() as unknown as V
}

const live = (param: { value: number; def: { id: string } }) => {
  const node = uniform(param.value)
  params.onChange(id => { if (id === param.def.id) node.value = param.value })
  return node
}
let organic: { look: N; glow: N; width: N; wander: N; dust: N; tint: N; altitude: N } | null = null
/** One uniform per band setting, shared by every sky: a drag shows next frame with no rebuild. */
const organicControls = () => organic ??= {
  look: live(milkyWayLook), glow: live(milkyWayGlow), width: live(milkyWayWidth),
  wander: live(milkyWayWander), dust: live(milkyWayDust), tint: live(milkyWayTint),
  altitude: live(milkyWayAltitude),
}

/** The organic band in the shader, as `organicBandSample` and `organicBandRGB`. Returns (rgb, star mask). */
function organicBand(d: V, clarity: N, leanMobile = false): Node<'vec4'> {
  const u = organicControls()
  return Fn(() => {
    const out = vec4(0).toVar()
    const lat0 = dot(d, vec3(...NORMAL)).toVar()
    const halo = exp(lat0.mul(lat0).mul(-4.5)).mul(.12).toVar()
    const lum = halo.mul(u.glow).toVar(), mask = float(0).toVar(), warmth = float(0).toVar()
    If(abs(lat0).lessThan(ORGANIC_LIMIT), () => {
      const n = (sc: number, ph: number) => noise3(d.mul(sc).add(vec3(ph, -ph, 2 * ph))).toVar()
      const fbm = (sc: number, ph: number) => leanMobile
        ? n(sc, ph).mul(0.647).add(n(sc * 2.03, ph + 1).mul(0.353))
        : n(sc, ph).mul(.55).add(n(sc * 2.03, ph + 1).mul(.3)).add(n(sc * 4.1, ph + 2).mul(.15))
      const w1 = n(1.3, 3), w2 = n(2.6, 5), r1 = n(1.9, 29), r2 = n(3.4, 37)
      const spine = u.wander.mul(.25).mul(w1.sub(.5).add(w2.sub(.5).mul(.5)))
      const lat = lat0.sub(spine).toVar()
      const sigma = u.width.mul(.15).mul(w2.mul(.55).add(.75)).toVar()
      const edge = float(1).sub(smoothstep(.4, ORGANIC_LIMIT, abs(lat0)))
      const core = exp(lat.mul(lat).div(sigma.mul(sigma).mul(-2))).mul(edge).toVar()
      // Skip mottle and dust lane FBM evaluations when core is zero on the outer band wings.
      const mottle = float(0).toVar()
      const lanes = float(0).toVar()
      If(core.greaterThan(0.001), () => {
        mottle.assign(smoothstep(.28, .8, fbm(4.5, 17)))
        If(u.dust.greaterThan(0.001), () => {
          lanes.assign(smoothstep(.56, .8, fbm(9, 41)))
        })
      })
      const riftWidth = r2.mul(.035).add(.02)
      const rift = float(1).sub(smoothstep(0, riftWidth, abs(lat.sub(r1.sub(.5).mul(.1))))).mul(smoothstep(.46, .66, r2))
      const dust = min(min(rift.mul(.85).add(lanes.mul(.5).mul(core)), .85).mul(u.dust), .95).toVar()
      const wide = sigma.mul(1.4)
      const bulge = smoothstep(.3, 1, d.x).mul(exp(lat.mul(lat).div(wide.mul(wide).mul(-2)))).toVar()
      const clouds = core.mul(mottle.mul(.9).add(.45)).mul(float(1).sub(dust)).toVar()
      lum.addAssign(u.glow.mul(clouds).mul(bulge.mul(.8).add(1)))
      mask.assign(min(clouds.mul(.8), 1))
      warmth.assign(clamp(bulge.mul(.8).add(dust.mul(.5)).add(mottle.sub(.5).mul(.2)), 0, 1))
    })
    const tint = mix(vec3(...NEUTRAL), mix(vec3(...COOL_TINT), vec3(...WARM_TINT), warmth), u.tint)
    // Brighter as the air thins (clarity), by sky.milkyWayAltitude: the ground value stays, the clear-air one comes down.
    out.assign(vec4(tint.mul(lum).mul(ORGANIC_SCALE).mul(mix(.25, mix(.25, 1, u.altitude), smoothstep(.15, 1, clarity))), mask))
    return out
  })()
}

/** Scene-linear emission. The caller supplies the daytime/occlusion guard and atmospheric extinction. */
export function galacticSkyNode(i: GalacticSkyInputs): V {
  return Fn(() => {
    const light = vec3(0).toVar(), mask = float(0).toVar()
    const clarity = clamp(i.clarity, 0, 1).toVar()
    const look = organicControls().look, altitude = organicControls().altitude
    const includeOrganic = i.milkyWayLookMode === undefined || i.milkyWayLookMode === 1
    const includeLegacy = i.milkyWayLookMode === undefined || i.milkyWayLookMode === 0
    if (includeOrganic) {
      const cond = i.milkyWayLookMode === 1 ? i.milkyWay.greaterThan(0) : i.milkyWay.greaterThan(0).and(look.greaterThan(.5))
      If(cond, () => {
        const band = organicBand(i.skyDir, clarity, Boolean(i.leanMobile)).toVar()
        light.addAssign(band.xyz.mul(i.milkyWay))
        mask.assign(band.w)
        If(mask.greaterThan(.05).and(clarity.greaterThan(.2)), () => {
          light.addAssign(layer(2, i, mask, clarity).mul(smoothstep(.2, .45, clarity)).mul(i.milkyWay))
        })
      })
    }
    if (includeLegacy) {
      const cond = i.milkyWayLookMode === 0 ? i.milkyWay.greaterThan(0) : i.milkyWay.greaterThan(0).and(look.lessThan(.5))
      If(cond, () => {
        const lat = dot(i.skyDir, vec3(...NORMAL)).toVar(), width = abs(lat).toVar()
        const lat2 = lat.mul(lat).toVar()
        const halo = exp(lat2.mul(-4.5)).mul(.35)
        light.addAssign(vec3(...COOL).mul(halo).mul(mix(.10, mix(.10, .26, altitude), clarity)).mul(i.milkyWay))
        If(width.lessThan(BAND_LIMIT), () => {
          const octave = (scale: number, phase: number) => noise3(i.skyDir.mul(scale).add(vec3(phase, -phase, 2 * phase))).toVar()
          const warp = octave(3, 7), mid = octave(8, 13), grain = octave(21, 23)
          const cloud = warp.mul(.52).add(mid.mul(.32)).add(grain.mul(.16)).toVar()
          const lane = lat.add(warp.sub(.5).mul(.19)).add(mid.sub(.5).mul(.075))
          const rift = float(1).sub(smoothstep(.009, .06, abs(lane))).mul(grain.mul(.45).add(.55)).toVar()
          const envelope = exp(lat2.mul(-30)).mul(float(1).sub(smoothstep(.28, BAND_LIMIT, width)))
          mask.assign(envelope.mul(cloud.add(.3)).mul(float(1).sub(rift.mul(.78))).clamp(0,1))
          const bulge = smoothstep(.38, 1, i.skyDir.x).mul(exp(lat.mul(lat).mul(-32))).toVar()
          const colour = mix(vec3(...COOL), vec3(...WARM), bulge).add(vec3(...ROSE).mul(smoothstep(.52,.78,cloud)).mul(.38))
          light.addAssign(colour.mul(mask).mul(cloud.add(.38)).mul(mix(.17, mix(.17, .85, altitude), smoothstep(.15, 1, clarity))).mul(i.milkyWay))
          If(mask.greaterThan(.05).and(clarity.greaterThan(.2)), () => {
            light.addAssign(layer(2, i, mask, clarity).mul(smoothstep(.2,.45,clarity)).mul(i.milkyWay))
          })
        })
      })
    }
    If(i.orbitalStars.greaterThan(.5), () => {
      light.addAssign(layer(0, i, mask, clarity))
      light.addAssign(layer(1, i, mask, clarity))
    })
    return light.mul(i.gain).div(max(.001, i.exposure))
  })()
}
