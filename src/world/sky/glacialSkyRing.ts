/**
 * Glacial's ice rings (#1800). Use the lobby's band coordinates, scaled out beyond the
 * atmosphere. The eye is on +Y at (R + altitude) / R in curve.ts's camera-centred frame.
 * Only the solid globe hides a downward ray. The sky supplies its actual air column.
 */
import { If, abs, cos, dFdx, dFdy, dot, exp, float, floor, fract, length, max, min, mix, select, sin, smoothstep, time, vec2, vec3 } from 'three/tsl'
import { atmoU } from './atmoNodes'
import type { Vec3 } from './skyMath'

// TSL node expressions mix Node<float> and Node<vec3> intermediates.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Canonical radial ring bounds in multiples of Glacial's planet radius (matches #1678/#1726 lobby rings). */
export const GLACIAL_SKY_RING_INNER = 1.62
export const GLACIAL_SKY_RING_OUTER = 2.68
export const GLACIAL_SKY_RING_CASSINI = 2.28
export const GLACIAL_SKY_RING_ENCKE = 2.53

/** The near arc clears the limb even at infinity (inner radius times sin(latitude) > 1). */
export const GLACIAL_RING_SCALE = 1.5
// Translate the whole profile inward so every band and gap keeps its width.
const RING_INSET = 0.105
export const glacialRingRadius = (band: number) => band * GLACIAL_RING_SCALE - RING_INSET
export const GLACIAL_SKY_RING_ARCH_LAT_DEG = 34

/** Equatorial south meridian (180 deg - sunAzimuth) matching `sunDirection()` so the ring arch sits in Glacial's true equatorial plane. */
export const GLACIAL_SKY_RING_BASE_AZIMUTH_OFFSET_DEG = 180

/** Put the high arc on the left of the gathering. At the centre of the triad only
 * the low, hazy end of the outer ring is above the horizon. */
export const GLACIAL_SKY_RING_CONVERGENCE_OFFSET_DEG = -78
const GROUND_COVERAGE = 0.17
const ORBIT_COVERAGE = 0.80
const ARCH_START = 1.12
const ARCH_FULL = 2.5

/** `terrain.look` index of Glacial (ice). */
export const GLACIAL_TERRAIN_LOOK_INDEX = 4

const DEG_TO_RAD = Math.PI / 180

const smooth01 = (x: number): number => {
  const t = Math.max(0, Math.min(1, x))
  return t * t * (3 - 2 * t)
}

const smoothstepNum = (edge0: number, edge1: number, x: number): number =>
  smooth01((x - edge0) / (edge1 - edge0))

function blendAngleDeg(fromDeg: number, toDeg: number, t: number): number {
  const diff = ((((toDeg - fromDeg) % 360) + 540) % 360) - 180
  return fromDeg + diff * t
}

/**
 * Compute Glacial's world-space equatorial ring plane normal `(nx, ny, nz)` and active strength `w`
 * for the sky dome uniform `AlienSkyMesh.glacialRingAxis`.
 * Strictly returns `[0, 1, 0, 0]` (`w = 0`) on every non-Glacial world.
 */
export function glacialSkyRingState(
  lookIdx: number,
  sunAzimuthDeg: number,
  convergenceStrength = 0,
  convergenceAzimuthDeg?: number | null,
  ringStrength = 1,
  out: [number, number, number, number] = [0, 1, 0, 0],
): [number, number, number, number] {
  const clampedStrength = Number.isFinite(ringStrength) ? Math.max(0, Math.min(1, ringStrength)) : 0
  if (Math.round(lookIdx) !== GLACIAL_TERRAIN_LOOK_INDEX) {
    out[0] = 0
    out[1] = 1
    out[2] = 0
    out[3] = 0
    return out
  }
  const baseAz = GLACIAL_SKY_RING_BASE_AZIMUTH_OFFSET_DEG - (Number.isFinite(sunAzimuthDeg) ? sunAzimuthDeg : 0)
  let peakAz = baseAz
  const convEase = smooth01(Number.isFinite(convergenceStrength) ? convergenceStrength : 0)
  if (convEase > 0 && convergenceAzimuthDeg !== undefined && convergenceAzimuthDeg !== null && Number.isFinite(convergenceAzimuthDeg)) {
    peakAz = blendAngleDeg(baseAz, convergenceAzimuthDeg + GLACIAL_SKY_RING_CONVERGENCE_OFFSET_DEG, convEase)
  }
  const azRad = peakAz * DEG_TO_RAD
  const latRad = GLACIAL_SKY_RING_ARCH_LAT_DEG * DEG_TO_RAD
  const cl = Math.cos(latRad)
  const sl = Math.sin(latRad)
  // Peak view direction in XZ is (+sin(az), 0, -cos(az)), so ringN points opposite in XZ and +sin(lat) in Y.
  out[0] = -Math.sin(azRad) * cl
  out[1] = sl
  out[2] = Math.cos(azRad) * cl
  // The polar aurora shares this axis. Switching off the dust must leave the pole fixed.
  out[3] = clampedStrength
  return out
}

// Radial density waves. Each entry gives cycles per radius at the B ring,
// change in frequency per radius, contrast and phase. Integrate frequency
// for the phase, but use its local value for the pixel filter.
const WAVES = [
  [18, 16, 0.15, 1.4], [34, -19, 0.22, -0.4], [47, 38, 0.23, 2.9],
  [72, -52, 0.27, 0.7], [109, 64, 0.19, -1.3], [164, -105, 0.14, 1.8],
] as const
// Locate the filtered bands relative to the wider lobby rings (#1726).
const B_CENTRE = GLACIAL_SKY_RING_INNER + 0.43
const CASSINI_HALF = 0.031
const ENCKE_HALF = 0.008
const F_CENTRE = GLACIAL_SKY_RING_OUTER - 0.052

/** CPU mirror of the filtered optical depth. Width is in normalised radii per pixel. */
export function glacialSkyRingDensity(r: number, width = 0, clump = 0): number {
  if (!Number.isFinite(r) || r <= GLACIAL_SKY_RING_INNER || r >= GLACIAL_SKY_RING_OUTER) return 0
  const u = r - B_CENTRE
  let density = 1 + 0.035 * clump
  for (const [frequency, slope, amplitude, phase] of WAVES) {
    const fade = 1 - smoothstepNum(0.22, 0.5, width * (frequency + slope * u))
    density += amplitude * fade * Math.sin(2 * Math.PI * u * (frequency + 0.5 * slope * u) + phase)
  }
  // Difference of two filtered steps preserves the area of a subpixel gap.
  const band = (centre: number, half: number, feather: number) => {
    const w = feather + 0.65 * width
    return smoothstepNum(-w, w, r - centre + half) - smoothstepNum(-w, w, r - centre - half)
  }
  const veil = 0.19 * smoothstepNum(GLACIAL_SKY_RING_INNER, B_CENTRE - 0.10, r)
  const b = veil + 0.88 * smoothstepNum(B_CENTRE - 0.17, B_CENTRE - 0.04, r) + 0.18 * smoothstepNum(B_CENTRE + 0.06, B_CENTRE + 0.14, r)
  const a = 0.68 * (1 - smoothstepNum(GLACIAL_SKY_RING_ENCKE + 0.01, F_CENTRE - 0.026, r))
  const main = (b + (a - b) * smoothstepNum(GLACIAL_SKY_RING_CASSINI - 0.025, GLACIAL_SKY_RING_CASSINI + 0.025, r))
    * (1 - band(GLACIAL_SKY_RING_CASSINI, CASSINI_HALF, 0.009))
    * (1 - band(GLACIAL_SKY_RING_ENCKE, ENCKE_HALF, 0.003))
  const dust = (0.31 * band(F_CENTRE, 0.005, 0.009) + 0.08 * band(F_CENTRE, 0.019, 0.033))
    * (1 - smoothstepNum(F_CENTRE + 0.022, GLACIAL_SKY_RING_OUTER, r))
  const tau = (main + dust) * Math.max(0.12, density)
  return 1 - Math.exp(-tau)
}

export interface GlacialSkyRingSample {
  readonly hit: boolean
  readonly rNorm: number
  readonly density: number
  readonly shadow: number
  readonly alpha: number
}

/** Pure CPU mirror of `glacialSkyRingNode` ray-plane intersection for unit verification. */
export function sampleGlacialSkyRing(
  dir: Readonly<Vec3>,
  sunDir: Readonly<Vec3>,
  ringAxis: readonly [number, number, number, number],
  altitudeInRadii = 0,
): GlacialSkyRingSample {
  const miss: GlacialSkyRingSample = { hit: false, rNorm: 0, density: 0, shadow: 1, alpha: 0 }
  const eye = 1 + Math.max(0, altitudeInRadii)
  if (!(ringAxis[3] > 0.001) || (dir[1] < 0 && eye * Math.hypot(dir[0], dir[2]) < 1)) return miss
  const denom = dir[0] * ringAxis[0] + dir[1] * ringAxis[1] + dir[2] * ringAxis[2]
  if (!(denom < -1e-5)) return miss
  const t = -eye * ringAxis[1] / denom
  if (!(t > 0)) return miss
  const rx = dir[0] * t
  const ry = dir[1] * t + eye
  const rz = dir[2] * t
  const radius = Math.hypot(rx, ry, rz)
  const rNorm = (radius + RING_INSET) / GLACIAL_RING_SCALE
  if (rNorm <= GLACIAL_SKY_RING_INNER || rNorm >= GLACIAL_SKY_RING_OUTER) return miss
  // Project a one milliradian ray cone. The radial and plane normal are orthogonal.
  const slope = (rx * dir[0] + ry * dir[1] + rz * dir[2]) / (radius * denom)
  const width = Math.min(0.04, 0.001 * t * Math.hypot(1, slope) / GLACIAL_RING_SCALE)
  const density = glacialSkyRingDensity(rNorm, width, Math.sin(rx * 8 + rz * 12) * Math.cos(ry * 17 + rz))
  const alongS = rx * sunDir[0] + ry * sunDir[1] + rz * sunDir[2]
  let shadow = 1
  if (alongS < 0) {
    const px = rx - sunDir[0] * alongS
    const py = ry - sunDir[1] * alongS
    const pz = rz - sunDir[2] * alongS
    shadow = smoothstepNum(0.72, 1.28, Math.hypot(px, py, pz))
  }
  const coverage = GROUND_COVERAGE + (ORBIT_COVERAGE - GROUND_COVERAGE) * smoothstepNum(ARCH_START, ARCH_FULL, eye)
  const alpha = density * ringAxis[3] * coverage
  return { hit: alpha > 0.001, rNorm, density, shadow, alpha }
}

/** Optical depth across the sheet. A pixel sees the mean of each wave once the
 * rings get too narrow to resolve. Keep the Cassini and Encke gaps independent
 * of the wave contrast, including on the shadowed arc. */
function ringOpacity(r: N, width: N, clump: N): N {
  const u = r.sub(B_CENTRE).toVar()
  const density = clump.mul(0.035).add(1).toVar()
  for (const [frequency, slope, amplitude, phase] of WAVES) {
    const cycles = u.mul(slope).add(frequency).mul(width)
    const fade = smoothstep(0.22, 0.5, cycles).oneMinus()
    const angle = u.mul(0.5 * slope).add(frequency).mul(u).mul(2 * Math.PI).add(phase)
    density.addAssign(sin(angle).mul(amplitude).mul(fade))
  }
  const band = (centre: number, half: number, feather: number) => {
    const w = width.mul(0.65).add(feather).toVar()
    return smoothstep(w.negate(), w, r.sub(centre - half))
      .sub(smoothstep(w.negate(), w, r.sub(centre + half)))
  }
  const veil = smoothstep(GLACIAL_SKY_RING_INNER, B_CENTRE - 0.10, r).mul(0.19)
  const b = veil.add(smoothstep(B_CENTRE - 0.17, B_CENTRE - 0.04, r).mul(0.88)).add(smoothstep(B_CENTRE + 0.06, B_CENTRE + 0.14, r).mul(0.18))
  const a = smoothstep(GLACIAL_SKY_RING_ENCKE + 0.01, F_CENTRE - 0.026, r).oneMinus().mul(0.68)
  const main = mix(b, a, smoothstep(GLACIAL_SKY_RING_CASSINI - 0.025, GLACIAL_SKY_RING_CASSINI + 0.025, r))
    .mul(band(GLACIAL_SKY_RING_CASSINI, CASSINI_HALF, 0.009).oneMinus())
    .mul(band(GLACIAL_SKY_RING_ENCKE, ENCKE_HALF, 0.003).oneMinus())
  const dust = band(F_CENTRE, 0.005, 0.009).mul(0.31).add(band(F_CENTRE, 0.019, 0.033).mul(0.08))
    .mul(smoothstep(F_CENTRE + 0.022, GLACIAL_SKY_RING_OUTER, r).oneMinus())
  const tau = main.add(dust).mul(max(0.12, density))
  return exp(tau.negate()).oneMinus()
}

/** Crystals stay in the plane. Broaden the point spread as a pixel spans
 * more ice and conserve each glint's energy, then lose it below resolution. */
function crystalGlint(rel: N, normal: N, footprint: N, hash3: (p: N) => N): N {
  const along = rel.x.mul(normal.z).sub(rel.z.mul(normal.x))
  const p = vec2(along, rel.y).mul(17).toVar()
  const h = hash3(vec3(floor(p), 5.7)).toVar()
  const d = fract(p).sub(h.xy.mul(0.54).add(0.23)).toVar()
  const size = footprint.mul(17).toVar()
  const area = size.mul(size).mul(0.32).add(0.0018).toVar()
  const gleam = exp(dot(d, d).negate().div(area)).mul(float(0.0018).div(area))
  const flicker = sin(time.mul(1.3).add(h.x.mul(17))).mul(0.28).add(0.72)
  return gleam.mul(flicker).mul(smoothstep(0.62, 0.99, h.z)).mul(smoothstep(0.14, 0.32, size).oneMinus())
}

/**
 * TSL sky-dome pass rendering Glacial's canonical translucent ice ring arch behind Glacial's air (`Fex`),
 * aurora, clouds, and horizon haze, and in front of stars and distant planets.
 */
export function glacialSkyRingNode(
  texColor: N,
  direction: N,
  sunDir: N,
  ringAxis: N,
  Fex: N,
  bodyBg: N,
  bodyGlare: N,
  behind: N,
  open: N,
  bodyVis: N,
  skyNeed: N,
  exposure: N,
  hash3: (p: N) => N,
): void {
  const ringStr = ringAxis.w
  // Differentiate the ray before any pixel-dependent branch. The derivative
  // of the plane hit is t * (dRay - ray * dot(dRay, n) / dot(ray, n)).
  const dx = dFdx(direction).toVar() as N, dy = dFdy(direction).toVar() as N
  If(skyNeed.and(ringStr.greaterThan(0.001)).and(open.greaterThan(0.0)), () => {
    const ringN = ringAxis.xyz
    const denom = dot(direction, ringN).toVar()
    If(denom.lessThan(-1e-5), () => {
      const eye = select(atmoU.shape.w.greaterThan(0), max(float(atmoU.shape.z), 0).mul(float(atmoU.derived3.z)).add(1), float(1)).toVar()
      const t = ringN.y.negate().mul(eye).div(denom).toVar()
      const rel = direction.mul(t).add(vec3(0, eye, 0)).toVar()
      const radius = length(rel).toVar()
      const rNorm = radius.add(RING_INSET).div(GLACIAL_RING_SCALE).toVar()
      If(rNorm.greaterThan(GLACIAL_SKY_RING_INNER).and(rNorm.lessThan(GLACIAL_SKY_RING_OUTER)), () => {
        const hitStep = (d: N) => d.sub(direction.mul(dot(d, ringN).div(denom))).mul(t).toVar()
        const sx = hitStep(dx), sy = hitStep(dy)
        const radial = rel.div(radius.mul(GLACIAL_RING_SCALE)).toVar()
        const width = min(0.04, length(vec2(dot(radial, sx), dot(radial, sy)))).toVar()
        const clump = sin(rel.x.mul(8).add(rel.z.mul(12))).mul(cos(rel.y.mul(17).add(rel.z)))
        const density = ringOpacity(rNorm, width, clump).toVar()
        const orbit = smoothstep(ARCH_START, ARCH_FULL, eye).toVar()
        const alpha = density.mul(ringStr).mul(mix(float(GROUND_COVERAGE), float(ORBIT_COVERAGE), orbit)).toVar()

        // Sunward rays are lit. On the far arc the globe casts a soft cylindrical umbra.
        const alongS = dot(rel, sunDir).toVar()
        const perpS = length(rel.sub(sunDir.mul(alongS)))
        const shadow = select(alongS.lessThan(0), smoothstep(0.72, 1.28, perpS), float(1)).toVar()
        const phase = dot(direction, sunDir).toVar()
        const incidence = abs(dot(ringN, sunDir)).mul(0.34).add(0.66)
        const scattering = phase.mul(phase).mul(0.16).add(phase.mul(0.08)).add(0.90)
        const ice = mix(vec3(0.35, 0.76, 1.22), vec3(0.84, 1.09, 1.33), density)
        const footprint = max(length(sx), length(sy))
        const glint = crystalGlint(rel, ringN, footprint, hash3)
        // Bias glancing light toward blue ice at the limb. The foreground
        // atmosphere still attenuates the entire spectrum once below.
        const impact = length(direction.xz).mul(eye)
        const limb = smoothstep(1, 1.48, impact).oneMinus().mul(orbit)
        const silver = ice.mul(mix(vec3(1), vec3(0.16, 0.39, 1.18), limb))
        const lit = silver.mul(incidence.mul(scattering)).add(vec3(2.4, 3.3, 4.0).mul(glint))
        const ringLit = mix(vec3(0.008, 0.019, 0.046), lit, shadow)
          .mul(mix(float(0.29), float(0.93), orbit)).div(max(exposure, 0.01))
        // Composite exactly once through the same atmospheric column as the stars.
        const front = bodyBg.add(bodyGlare)
        const throughAir = front.add(ringLit.sub(behind).mul(Fex.mul(max(0.94, bodyVis))))
        texColor.addAssign(throughAir.sub(texColor).mul(alpha.mul(open)))
      })
    })
  })
}
