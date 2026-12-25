/**
 * Aerial perspective: the planet's own air between the camera and the land (issue 427,
 * weather.aerialScattering).
 *
 * The sky (planetaryAtmo.ts) already marches Rayleigh and Mie scattering through the air round
 * the drawn sphere. The land in front of it took none of that air: a ridge 950 m away stood at
 * 99% of its own colour against a bright limb. This is the same air along the sight line to a
 * surface: what it lets through, per channel, and the sunlight it scatters toward the camera.
 *
 * What is true and what is chosen:
 *  - The sight line is the curved one. The camera and the surface each have a height over the
 *    sphere and a straight chord between them, so the chord's height at any point along it is
 *    exact (the same sums as the sky's march), and a long level chord dips into denser air.
 *  - Two points along the chord (Gauss and Legendre's) stand for the whole of it. Against a
 *    64 step march the air crossed is within a few percent inside the air and about an eighth
 *    out from orbit (tests/weather/aerial-perspective.test.ts). The part of a chord above the
 *    air's top is left out before the two points are placed.
 *  - The sun's own air column to each point is the ground's (read once a frame on the CPU from
 *    the sky's table) thinned by the point's height. No texture is read on the land.
 *  - The scattered light takes the sky's own grade: its 1.5 power, its brightness scale, its
 *    warm lean under a low sun and its paling of deep air. So a far ridge tends to the colour
 *    of the sky behind it.
 *  - How much of the sky's air stands in front of the land is a setting for each of the two
 *    kinds (weather.aerialRayleigh, weather.aerialMie). The planets are a few hundred metres
 *    across the view; the sky's full optical depth over that distance hid the volcano from a
 *    spawn pad.
 *
 * Pure maths first (the tests hold it), then the same sums as shader nodes with no sampler.
 */
import { Fn, If, clamp as clampNode, dot, exp, float, inverseSqrt, max, min, renderGroup, smoothstep, sqrt, uniform, vec3, vec4, wgslFn } from 'three/tsl'
import { Vector3, Vector4 } from 'three/webgpu'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import {
  ATMO_DEEP_COLUMN, ATMO_DEEP_GAIN, ATMO_DEEP_PALE, ATMO_DUSK_COLUMN, ATMO_DUSK_WARMTH, ATMO_MIN_ALTITUDE, MIE_SCALE_SHARE, RAYLEIGH_SCALE_SHARE,
  atmoSunlight, duskTint, localSunlight, sampleAtmoLut, sunPathPin, type AtmoState,
} from './planetaryAtmo'
import { SKY_FLOOR, diffuseSkyLevel, lowSunGrade, nightTint, type RGB, type SkyParams } from './skyMath'

type N = any // TSL node

/** Where the two points stand along a chord, as shares of its length, and the gap between them. */
export const AERIAL_GAUSS_A = 0.5 - Math.sqrt(1 / 12)
export const AERIAL_GAUSS_B = 0.5 + Math.sqrt(1 / 12)
const GAUSS_GAP = AERIAL_GAUSS_B - AERIAL_GAUSS_A
/** Mie's scale height is a quarter of Rayleigh's, so its density is Rayleigh's to the fourth power. */
const MIE_PER_RAYLEIGH = RAYLEIGH_SCALE_SHARE / MIE_SCALE_SHARE
const THREE_OVER_SIXTEENPI = 0.05968310365946075
const ONE_OVER_FOURPI = 0.07957747154594767
/** The Mie lobe takes the surface's own shade only this near the sun's direction. */
export const AERIAL_LIT_FROM = 0.25

/**
 * What the land's shader reads each frame, written by Environment (updateAerialLive). With `on`
 * 0 nothing else here is read and the fog is the shipped one.
 */
export const aerialLive = {
  on: 0,
  /** The drawn planet's radius, the air's top above it and the camera's height above it, metres. */
  radius: 770, top: 720, altitude: ATMO_MIN_ALTITUDE,
  /** 1 / the Rayleigh scale height, per metre. */
  invHr: 1 / 120,
  /** Rayleigh and Mie optical depth straight up from the ground, per channel, times their settings. */
  tauR: [0, 0, 0] as RGB, tauM: [0, 0, 0] as RGB,
  /** Mie asymmetry (sky.mieDirectionalG). */
  g: 0.8,
  /** The sun's air column from the ground to the top of the air, in scale heights: Rayleigh, Mie. */
  sunColR: 0, sunColM: 0,
  /** The sky's brightness scale now, with the sun's strength in it. */
  sunScale: 0,
  /** The low sun's warm lean, per channel: glow tint squared less one, times the grade. */
  warm: [0, 0, 0] as RGB,
  /** How far deep air pales now (the sky's ATMO_DEEP_PALE, less under a low sun). */
  pale: 0,
  /** The setting for Rayleigh: the deep-air terms count the air by it. */
  share: 0.5,
  /** Night and twilight sky light the air scatters where it hides the land, per channel. */
  ambient: [0, 0, 0] as RGB,
}
export type AerialAir = typeof aerialLive

const _col: [number, number] = [0, 0]
const _colSun: [number, number] = [0, 0]
const _tint: RGB = [0, 0, 0]
const _night: RGB = [0, 0, 0]

/**
 * Bring `out` up to date from the sky's air. `rayleigh` and `mie` are the two settings,
 * `terminator` whether each place takes its own sun (sky.orbitalTerminator). Off (`enabled`
 * false, or a world with no air) leaves `on` 0.
 */
export function updateAerialLive(a: AtmoState, p: SkyParams, sunY: number, altitude: number, enabled: boolean, rayleigh: number, mie: number, terminator: boolean, out: AerialAir = aerialLive): AerialAir {
  const kR = Math.max(0, Number.isFinite(rayleigh) ? rayleigh : 0), kM = Math.max(0, Number.isFinite(mie) ? mie : 0)
  let sum = 0
  for (let i = 0; i < 3; i++) {
    out.tauR[i] = a.tauR[i] * kR * a.air
    // Martian dust (marsSky.ts): the haze between the eye and the land scatters the dust's warm colour.
    out.tauM[i] = a.tauM[i] * kM * a.air * (a.dust && a.dust.on > 0 ? a.dust.broad[i] : 1)
    sum += out.tauR[i] + out.tauM[i]
  }
  out.on = enabled && a.air > 0 && sum > 0 && Number.isFinite(sum) ? 1 : 0
  if (!out.on) return out
  out.radius = a.shape.radius
  out.top = a.shape.height
  out.altitude = Math.max(Number.isFinite(altitude) ? altitude : 0, ATMO_MIN_ALTITUDE)
  out.invHr = 1 / (a.shape.height * RAYLEIGH_SCALE_SHARE)
  out.g = a.g
  out.share = kR
  const baseCol = sampleAtmoLut(a.lut, 0, sunY, _col)
  // Issue 649 (sky.atmoSunPath): warm grazing aerial haze inside the air, easing smoothly back
  // to the small planet's own table by the top of the shell so orbital ocean stays crisp blue.
  const pin = sunPathPin(out.altitude, a.shape, a.sunPath)
  if (pin > 0 && a.sunLut.ratio > 0) {
    const earthCol = sampleAtmoLut(a.sunLut, 0, sunY, _colSun)
    out.sunColR = baseCol[0] + (earthCol[0] - baseCol[0]) * pin
    out.sunColM = baseCol[1] + (earthCol[1] - baseCol[1]) * pin
  } else {
    out.sunColR = baseCol[0]
    out.sunColM = baseCol[1]
  }
  const sunlight = terminator ? localSunlight(sunY) : atmoSunlight(sunY, a.shape, out.altitude)
  out.sunScale = a.sunScale * sunlight * Math.sqrt(sunlight)
  const grade = lowSunGrade(sunY)
  // The low sun's deep air leans to the same tint as the sky's deep sight lines (planetaryAtmo.duskTint).
  const tint = duskTint(p, _tint)
  const night = nightTint(p, _night), diffuse = diffuseSkyLevel(sunY, p)
  for (let i = 0; i < 3; i++) {
    out.warm[i] = (tint[i] * tint[i] - 1) * grade * ATMO_DUSK_WARMTH
    out.ambient[i] = (night[i] * diffuse + SKY_FLOOR[i]) * a.air
  }
  out.pale = ATMO_DEEP_PALE * (1 - grade)
  return out
}

export interface AerialResult {
  /** What the air lets through of the surface, per channel. 1 with no air. */
  through: RGB
  /** Light the air adds in front of the surface, graded as the sky's is. 0 with no air. */
  light: RGB
  /** Rayleigh air crossed, in scale heights of level air at the ground. */
  column: number
}
export const createAerialResult = (): AerialResult => ({ through: [1, 1, 1], light: [0, 0, 0], column: 0 })

/** The chord's height above the sphere `t` metres along it (the sky march's own sum). */
function chordHeight(t: number, b2: number, rc: number, h0: number): number {
  const q = t * (t + b2)
  return Math.max(0, h0 + q / (Math.sqrt(Math.max(0, rc * rc + q)) + rc))
}

/** The straight sight line's terms: 2 b of r(t)^2 = rc^2 + t^2 + 2 b t, set so the chord ends at the surface's own height. */
function chordTerm(air: AerialAir, height: number, chord: number): number {
  const h0 = air.altitude, L = Math.max(chord, 1e-3)
  return ((height - h0) * (height + h0 + 2 * air.radius) - L * L) / L
}

/** Where a chord from above the air enters it, metres along: 0 from inside the air, the chord's length if it never does. */
function chordEntry(air: AerialAir, b2: number, L: number): number {
  if (!(air.altitude > air.top)) return 0
  const rc = air.radius + air.altitude, top = air.radius + air.top, hb = b2 * 0.5
  const disc = hb * hb - (rc - top) * (rc + top)
  if (!(disc > 0)) return L
  return Math.min(L, Math.max(0, -hb - Math.sqrt(disc)))
}

/**
 * The air between the camera and a surface `height` metres above the sphere, `chord` metres
 * away in a straight line, seen at `cosTheta` from the sun (the cosine of the angle between
 * the sight line and the sun). `lit` is the surface's share of the sun for the Mie lobe (0 to
 * 1), `place` its share of the camera's sky light. The shader's sums, step for step.
 */
export function aerialPerspective(air: AerialAir, height: number, chord: number, cosTheta: number, lit = 1, place = 1, out: AerialResult = createAerialResult()): AerialResult {
  out.through[0] = out.through[1] = out.through[2] = 1
  out.light[0] = out.light[1] = out.light[2] = 0
  out.column = 0
  if (!air.on || !Number.isFinite(height + chord + cosTheta)) return out
  const h0 = air.altitude, rc = air.radius + h0, L = Math.max(chord, 1e-3)
  const b2 = chordTerm(air, height, L)
  const t0 = chordEntry(air, b2, L), span = L - t0
  if (!(span > 0)) return out
  const invHr = air.invHr
  const eA = Math.exp(-chordHeight(t0 + span * AERIAL_GAUSS_A, b2, rc, h0) * invHr)
  const eB = Math.exp(-chordHeight(t0 + span * AERIAL_GAUSS_B, b2, rc, h0) * invHr)
  // Where the chord starts: the camera's own air, or the air's top.
  const e0 = Math.exp(-Math.min(h0, air.top) * invHr)
  const mA = eA * eA * eA * eA, mB = eB * eB * eB * eB, m0 = e0 * e0 * e0 * e0
  const unitR = span * invHr, unitM = unitR * MIE_PER_RAYLEIGH
  // Air crossed up to each point (a trapezium from the start, then between the two) and in all.
  const cAR = unitR * AERIAL_GAUSS_A * 0.5 * (e0 + eA), cBR = cAR + unitR * GAUSS_GAP * 0.5 * (eA + eB), totR = unitR * 0.5 * (eA + eB)
  const cAM = unitM * AERIAL_GAUSS_A * 0.5 * (m0 + mA), cBM = cAM + unitM * GAUSS_GAP * 0.5 * (mA + mB), totM = unitM * 0.5 * (mA + mB)
  const c = cosTheta * 0.5 + 0.5
  const rPhase = THREE_OVER_SIXTEENPI * (1 + c * c)
  const g2 = air.g * air.g, mDen = Math.max(1e-6, 1 - 2 * air.g * cosTheta + g2)
  const mPhase = ONE_OVER_FOURPI * (1 - g2) / (mDen * Math.sqrt(mDen)) * (cosTheta > AERIAL_LIT_FROM ? Math.min(1, Math.max(0, lit)) : 1)
  const dR = unitR * 0.5, dM = unitM * 0.5
  const deepIn = totR * air.share
  const warm = Math.min(1, deepIn / ATMO_DUSK_COLUMN)
  const dT = Math.min(1, Math.max(0, (deepIn - 1) / (ATMO_DEEP_COLUMN - 1))), deep = dT * dT * (3 - 2 * dT)
  let grey = 0
  for (let i = 0; i < 3; i++) {
    const tR = air.tauR[i], tM = air.tauM[i]
    const atA = (tR * rPhase * eA * dR + tM * mPhase * mA * dM) * Math.exp(-(tR * (cAR + air.sunColR * eA) + tM * (cAM + air.sunColM * mA)))
    const atB = (tR * rPhase * eB * dR + tM * mPhase * mB * dM) * Math.exp(-(tR * (cBR + air.sunColR * eB) + tM * (cBM + air.sunColM * mB)))
    const v = Math.max(0, atA + atB)
    out.light[i] = v * Math.sqrt(v) * air.sunScale * (1 + air.warm[i] * warm)
    out.through[i] = Math.exp(-(tR * totR + tM * totM))
  }
  grey = out.light[0] * 0.2126 + out.light[1] * 0.7152 + out.light[2] * 0.0722
  const gain = 1 + (ATMO_DEEP_GAIN - 1) * deep, pale = air.pale * deep
  for (let i = 0; i < 3; i++) {
    out.light[i] = ((out.light[i] + (grey - out.light[i]) * pale) * gain + air.ambient[i] * (1 - out.through[i])) * place
  }
  out.column = totR
  return out
}

/** The Rayleigh air crossed by a chord, in scale heights, by a march of `steps`: what the two points stand for. */
export function aerialColumnMarched(air: AerialAir, height: number, chord: number, steps = 64): number {
  const h0 = air.altitude, rc = air.radius + h0, L = Math.max(chord, 1e-3)
  const b2 = chordTerm(air, height, L)
  const t0 = chordEntry(air, b2, L), span = L - t0
  let sum = 0
  for (let i = 0; i < steps; i++) sum += Math.exp(-chordHeight(t0 + span * (i + 0.5) / steps, b2, rc, h0) * air.invHr)
  return sum * span / steps * air.invHr
}

// Shader nodes -----------------------------------------------------------------------------------

const liveU = <T,>(value: T, read: () => T): N => (uniform(value as never) as N).setGroup(renderGroup).onRenderUpdate(read)
const shapeV = new Vector4(), sunV = new Vector4(), gradeV = new Vector4(), entryV = new Vector4()
const tauRV = new Vector3(), tauMV = new Vector3(), warmV = new Vector3(), ambientV = new Vector3()
const U = {
  /** (planet centre to camera, camera height, 1 / Rayleigh scale height, gate). */
  shape: liveU(shapeV, () => shapeV.set(aerialLive.radius + aerialLive.altitude, aerialLive.altitude, aerialLive.invHr, aerialLive.on)),
  /** (the sun's Rayleigh column, its Mie column, Mie asymmetry, brightness scale). */
  sun: liveU(sunV, () => sunV.set(aerialLive.sunColR, aerialLive.sunColM, aerialLive.g, aerialLive.sunScale)),
  /** (deep air's paling, the Rayleigh setting, twice the planet's radius, the air's density where a chord starts). */
  grade: liveU(gradeV, () => gradeV.set(aerialLive.pale, aerialLive.share, 2 * aerialLive.radius, Math.exp(-Math.min(aerialLive.altitude, aerialLive.top) * aerialLive.invHr))),
  /** (1 while the camera is above the air, (rc - top)(rc + top), 0, 0). */
  entry: liveU(entryV, () => {
    const rc = aerialLive.radius + aerialLive.altitude, top = aerialLive.radius + aerialLive.top
    return entryV.set(aerialLive.altitude > aerialLive.top ? 1 : 0, (rc - top) * (rc + top), 0, 0)
  }),
  tauR: liveU(tauRV, () => tauRV.set(aerialLive.tauR[0], aerialLive.tauR[1], aerialLive.tauR[2])),
  tauM: liveU(tauMV, () => tauMV.set(aerialLive.tauM[0], aerialLive.tauM[1], aerialLive.tauM[2])),
  warm: liveU(warmV, () => warmV.set(aerialLive.warm[0], aerialLive.warm[1], aerialLive.warm[2])),
  ambient: liveU(ambientV, () => ambientV.set(aerialLive.ambient[0], aerialLive.ambient[1], aerialLive.ambient[2])),
}
/** True while weather.aerialScattering is on over a world with air. */
export const aerialOn: N = U.shape.w.greaterThan(0.5)

export interface AerialNodes { through: N; light: N }

const aerialPointsFn = Fn(([height, chord, shape, grade, entry]: [N, N, N, N, N]) => {
  const rc = shape.x, h0 = shape.y, invHr = shape.z
  const L = max(chord, 1e-3).toVar() as N
  const b2 = height.sub(h0).mul(height.add(h0).add(grade.z)).sub(L.mul(L)).div(L).toVar() as N
  const t0 = float(0.0).toVar() as N
  If(entry.x.greaterThan(0.5), () => {
    const hb = b2.mul(0.5).toVar() as N
    const disc = hb.mul(hb).sub(entry.y).toVar() as N
    t0.assign(L)
    If(disc.greaterThan(0.0), () => { t0.assign(clampNode(hb.negate().sub(sqrt(disc)), 0.0, L)) })
  })
  const span = L.sub(t0).toVar() as N
  const rc2 = rc.mul(rc).toVar() as N
  const tA = t0.add(span.mul(AERIAL_GAUSS_A)).toVar() as N
  const qA = tA.mul(tA.add(b2)).toVar() as N
  const eA: N = exp(max(0.0, h0.add(qA.div(sqrt(max(rc2.add(qA), 0.0)).add(rc)))).mul(invHr).negate())
  const tB = t0.add(span.mul(AERIAL_GAUSS_B)).toVar() as N
  const qB = tB.mul(tB.add(b2)).toVar() as N
  const eB: N = exp(max(0.0, h0.add(qB.div(sqrt(max(rc2.add(qB), 0.0)).add(rc)))).mul(invHr).negate())
  return vec4(eA, eB, span, 0.0)
}, { height: 'float', chord: 'float', shape: 'vec4', grade: 'vec4', entry: 'vec4', return: 'vec4' })

const aerialThroughFn = Fn(([pts, shape, tauR, tauM]: [N, N, N, N]) => {
  const unitR = pts.z.mul(shape.z).toVar() as N
  const totR = unitR.mul(0.5).mul(pts.x.add(pts.y))
  const eA2 = pts.x.mul(pts.x).toVar() as N, eB2 = pts.y.mul(pts.y).toVar() as N
  const totM = unitR.mul(MIE_PER_RAYLEIGH * 0.5).mul(eA2.mul(eA2).add(eB2.mul(eB2)))
  return exp(tauR.mul(totR).add(tauM.mul(totM)).negate())
}, { pts: 'vec4', shape: 'vec4', tauR: 'vec3', tauM: 'vec3', return: 'vec3' })

const aerialLightFn = Fn(([pts, through, cosTheta, litVal, place, shape, sun, grade, tauR, tauM, warm, ambient]: [N, N, N, N, N, N, N, N, N, N, N, N]) => {
  const eA = pts.x as N, eB = pts.y as N, e0 = grade.w as N
  const eA2 = eA.mul(eA).toVar() as N, mA = eA2.mul(eA2).toVar() as N
  const eB2 = eB.mul(eB).toVar() as N, mB = eB2.mul(eB2).toVar() as N
  const e02 = e0.mul(e0).toVar() as N, m0 = e02.mul(e02).toVar() as N
  const unitR = pts.z.mul(shape.z).toVar() as N, unitM = unitR.mul(MIE_PER_RAYLEIGH).toVar() as N
  const cAR = unitR.mul(AERIAL_GAUSS_A * 0.5).mul(e0.add(eA)).toVar() as N
  const cBR = cAR.add(unitR.mul(GAUSS_GAP * 0.5).mul(eA.add(eB))).toVar() as N
  const totR = unitR.mul(0.5).mul(eA.add(eB)).toVar() as N
  const cAM = unitM.mul(AERIAL_GAUSS_A * 0.5).mul(m0.add(mA)).toVar() as N
  const cBM = cAM.add(unitM.mul(GAUSS_GAP * 0.5).mul(mA.add(mB))).toVar() as N
  const c = cosTheta.mul(0.5).add(0.5).toVar() as N
  const rPhase = float(THREE_OVER_SIXTEENPI).mul(c.mul(c).add(1.0)).toVar() as N
  const g = sun.z as N, g2 = g.mul(g).toVar() as N
  const invSqrtM = inverseSqrt(max(1e-6, float(1.0).sub(g.mul(2.0).mul(cosTheta)).add(g2))).toVar() as N
  const mPhase = float(ONE_OVER_FOURPI).mul(float(1.0).sub(g2)).mul(invSqrtM).mul(invSqrtM).mul(invSqrtM).mul(litVal).toVar() as N
  const srcR = tauR.mul(rPhase.mul(unitR).mul(0.5)).toVar() as N, srcM = tauM.mul(mPhase.mul(unitM).mul(0.5)).toVar() as N
  const atA = srcR.mul(eA).add(srcM.mul(mA)).mul(exp(tauR.mul(cAR.add(sun.x.mul(eA))).add(tauM.mul(cAM.add(sun.y.mul(mA)))).negate()))
  const atB = srcR.mul(eB).add(srcM.mul(mB)).mul(exp(tauR.mul(cBR.add(sun.x.mul(eB))).add(tauM.mul(cBM.add(sun.y.mul(mB)))).negate()))
  const raw = max(atA.add(atB), vec3(0.0)).toVar() as N
  const deepIn = totR.mul(grade.y).toVar() as N
  const scattered = raw.mul(sqrt(raw)).mul(sun.w).mul(vec3(1.0).add(warm.mul(min(deepIn.mul(1 / ATMO_DUSK_COLUMN), 1.0)))).toVar() as N
  const deep = smoothstep(1.0, ATMO_DEEP_COLUMN, deepIn).toVar() as N
  const grey = dot(scattered, vec3(0.2126, 0.7152, 0.0722))
  const graded = scattered.add(vec3(grey).sub(scattered).mul(grade.x.mul(deep))).mul(deep.mul(ATMO_DEEP_GAIN - 1).add(1.0))
  return graded.add(ambient.mul(vec3(1.0).sub(through))).mul(place)
}, {
  pts: 'vec4', through: 'vec3', cosTheta: 'float', litVal: 'float', place: 'float',
  shape: 'vec4', sun: 'vec4', grade: 'vec4', tauR: 'vec3', tauM: 'vec3', warm: 'vec3', ambient: 'vec3',
  return: 'vec3',
})

const aerialThroughF16 = wgslFn(`
fn aerialThroughF16(pts : vec4<f32>, shape : vec4<f32>, tauR : vec3<f32>, tauM : vec3<f32>) -> vec3<f32> {
  let eA = f16(pts.x);
  let eB = f16(pts.y);
  let unitR = f16(min(pts.z * shape.z, 512.0));
  let totR = unitR * 0.5h * (eA + eB);
  let eA2 = eA * eA;
  let eB2 = eB * eB;
  let totM = unitR * ${ (MIE_PER_RAYLEIGH * 0.5).toFixed(4) }h * (eA2 * eA2 + eB2 * eB2);
  let opt = vec3<f16>(tauR) * totR + vec3<f16>(tauM) * totM;
  return vec3<f32>(exp(max(-opt, vec3<f16>(-20.0h))));
}
`)

const aerialLightF16 = wgslFn(`
fn aerialLightF16(
  pts : vec4<f32>, through : vec3<f32>, cosTheta : f32, litVal : f32, place : f32,
  shape : vec4<f32>, sun : vec4<f32>, grade : vec4<f32>,
  tauR : vec3<f32>, tauM : vec3<f32>, warm : vec3<f32>, ambient : vec3<f32>
) -> vec3<f32> {
  let eA = f16(pts.x);
  let eB = f16(pts.y);
  let e0 = f16(grade.w);
  let eA2 = eA * eA; let mA = eA2 * eA2;
  let eB2 = eB * eB; let mB = eB2 * eB2;
  let e02 = e0 * e0; let m0 = e02 * e02;
  let unitR = f16(min(pts.z * shape.z, 512.0));
  let unitM = unitR * ${ MIE_PER_RAYLEIGH.toFixed(1) }h;
  let cAR = unitR * ${ (AERIAL_GAUSS_A * 0.5).toFixed(7) }h * (e0 + eA);
  let cBR = cAR + unitR * ${ (GAUSS_GAP * 0.5).toFixed(7) }h * (eA + eB);
  let totR = unitR * 0.5h * (eA + eB);
  let cAM = unitM * ${ (AERIAL_GAUSS_A * 0.5).toFixed(7) }h * (m0 + mA);
  let cBM = cAM + unitM * ${ (GAUSS_GAP * 0.5).toFixed(7) }h * (mA + mB);
  let c = f16(cosTheta) * 0.5h + 0.5h;
  let rPhase = ${ THREE_OVER_SIXTEENPI.toFixed(7) }h * (c * c + 1.0h);
  let g = sun.z;
  let g2 = g * g;
  let invSqrtM = inverseSqrt(max(1e-6, 1.0 - g * 2.0 * cosTheta + g2));
  let mPhase = f16(min(${ ONE_OVER_FOURPI.toFixed(7) } * (1.0 - g2) * invSqrtM * invSqrtM * invSqrtM * litVal, 4096.0));
  let tR = vec3<f16>(tauR);
  let tM = vec3<f16>(tauM);
  let srcR = tR * (rPhase * unitR * 0.5h);
  let srcM = tM * (mPhase * unitM * 0.5h);
  let sunX = f16(sun.x);
  let sunY = f16(sun.y);
  let atA = (srcR * eA + srcM * mA) * exp(max(-(tR * (cAR + sunX * eA) + tM * (cAM + sunY * mA)), vec3<f16>(-20.0h)));
  let atB = (srcR * eB + srcM * mB) * exp(max(-(tR * (cBR + sunX * eB) + tM * (cBM + sunY * mB)), vec3<f16>(-20.0h)));
  let raw = max(atA + atB, vec3<f16>(0.0h));
  let deepIn = totR * f16(grade.y);
  let scattered = raw * sqrt(raw) * f16(sun.w) * (vec3<f16>(1.0h) + vec3<f16>(warm) * min(deepIn * ${ (1 / ATMO_DUSK_COLUMN).toFixed(6) }h, 1.0h));
  let deep = smoothstep(1.0h, ${ ATMO_DEEP_COLUMN.toFixed(3) }h, deepIn);
  let grey = dot(scattered, vec3<f16>(0.2126h, 0.7152h, 0.0722h));
  let graded = (scattered + (vec3<f16>(grey) - scattered) * (f16(grade.x) * deep)) * (deep * ${ (ATMO_DEEP_GAIN - 1).toFixed(4) }h + 1.0h);
  return vec3<f32>((graded + vec3<f16>(ambient) * (vec3<f16>(1.0h) - vec3<f16>(through))) * f16(place));
}
`)

const callAerialThrough = (pts: N, shape: N, tauR: N, tauM: N): N => Fn((_: unknown[], builder: N) => {
  if (useShaderF16(builder)) {
    enableF16(builder)
    return aerialThroughF16({ pts, shape, tauR, tauM })
  }
  return aerialThroughFn(pts, shape, tauR, tauM)
})()

const callAerialLight = (pts: N, through: N, cosTheta: N, litVal: N, place: N, shape: N, sun: N, grade: N, tauR: N, tauM: N, warm: N, ambient: N): N => Fn((_: unknown[], builder: N) => {
  if (useShaderF16(builder)) {
    enableF16(builder)
    return aerialLightF16({ pts, through, cosTheta, litVal, place, shape, sun, grade, tauR, tauM, warm, ambient })
  }
  return aerialLightFn(pts, through, cosTheta, litVal, place, shape, sun, grade, tauR, tauM, warm, ambient)
})()

/**
 * Evaluate aerial scattering directly inside an existing `Fn()` scope so `points` and `through`
 * are materialized once as local WGSL variables instead of re-emitted across sibling `Fn()` blocks.
 * `air` is how much of the planet's air is counted: the land's own share unless a caller brings another. Its `column`, a
 * variable of the caller's, takes the Rayleigh air crossed, in zenith columns (AerialResult.column).
 */
export function evalAerialInScope(height: N, chord: N, dir: N, sunDir: N, lit: (() => N) | undefined, place: N, scatter = true, air: { tauR: N; tauM: N; grade: N; column?: N } = U): AerialNodes {
  const through = vec3(1.0).toVar() as N
  const light = vec3(0.0).toVar() as N
  If(aerialOn, () => {
    const pts = aerialPointsFn(height, chord, U.shape, air.grade, U.entry).toVar() as N
    If(pts.z.greaterThan(0.0), () => {
      const th = callAerialThrough(pts, U.shape, air.tauR, air.tauM).toVar() as N
      through.assign(th)
      if (air.column) air.column.assign(pts.z.mul(U.shape.z).mul(0.5).mul(pts.x.add(pts.y)))
      if (scatter) {
        const cosTheta = dot(dir, sunDir).toVar() as N
        const litVal = float(1.0).toVar() as N
        if (lit) If(cosTheta.greaterThan(AERIAL_LIT_FROM), () => { litVal.assign(clampNode(lit(), 0.0, 1.0)) })
        light.assign(callAerialLight(pts, th, cosTheta, litVal, place, U.shape, U.sun, air.grade, air.tauR, air.tauM, U.warm, U.ambient))
      }
    })
  })
  return { through, light }
}

/**
 * aerialPerspective as nodes, for a surface at flat world height `height`, `chord` metres from
 * the camera along the unit sight line `dir`. `sunDir` is the sun's direction, `lit` builds the
 * surface's share of the sun (asked for only inside the Mie lobe), `place` its share of the
 * camera's sky light. Off, `through` is exactly 1 and `light` exactly 0. No texture is read.
 */
export function aerialScatteringNode(height: N, chord: N, dir: N, sunDir: N, lit: (() => N) | undefined, place: N): AerialNodes {
  // Materialize points and through inside Fn() guards so TSL emits each once per fragment instead
  // of re-evaluating aerialPointsFn/aerialThroughFn across every downstream fog branch.
  const points = Fn(() => {
    const out = vec4(0.0).toVar() as N
    If(aerialOn, () => { out.assign(aerialPointsFn(height, chord, U.shape, U.grade, U.entry)) })
    return out
  })().toVar() as N
  const through = Fn(() => {
    const out = vec3(1.0).toVar() as N
    If(aerialOn.and(points.z.greaterThan(0.0)), () => { out.assign(callAerialThrough(points, U.shape, U.tauR, U.tauM)) })
    return out
  })().toVar() as N
  const light = Fn(() => {
    const out = vec3(0.0).toVar() as N
    If(aerialOn.and(points.z.greaterThan(0.0)), () => {
      const cosTheta = dot(dir, sunDir).toVar() as N
      const litVal = float(1.0).toVar() as N
      if (lit) If(cosTheta.greaterThan(AERIAL_LIT_FROM), () => { litVal.assign(clampNode(lit(), 0.0, 1.0)) })
      out.assign(callAerialLight(points, through, cosTheta, litVal, place, U.shape, U.sun, U.grade, U.tauR, U.tauM, U.warm, U.ambient))
    })
    return out
  })().toVar() as N
  return { through, light }
}
