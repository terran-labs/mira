/**
 * Glacial's ice rings (#1800). Use the lobby's band coordinates, scaled out beyond the
 * atmosphere. The eye is on +Y at (R + altitude) / R in curve.ts's camera-centred frame.
 * Only the solid globe hides a downward ray. The sky supplies its actual air column.
 */
import { If, abs, clamp, dot, exp, float, fract, length, max, min, mix, pow, select, sin, cos, smoothstep, time, vec3 } from 'three/tsl'
import { atmoU } from './atmoNodes'
import type { Vec3 } from './skyMath'

// TSL node expressions mix Node<float> and Node<vec3> intermediates.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Canonical radial ring bounds in multiples of Glacial's planet radius (matches #1678 lobby rings). */
export const GLACIAL_SKY_RING_INNER = 1.28
export const GLACIAL_SKY_RING_OUTER = 2.28
export const GLACIAL_SKY_RING_CASSINI = 1.91
export const GLACIAL_SKY_RING_ENCKE = 2.15

/** The near arc clears the limb even at infinity (inner radius times sin(latitude) > 1). */
export const GLACIAL_RING_SCALE = 1.5
export const GLACIAL_SKY_RING_ARCH_LAT_DEG = 34

/** Equatorial south meridian (180 deg - sunAzimuth) matching `sunDirection()` so the ring arch sits in Glacial's true equatorial plane. */
export const GLACIAL_SKY_RING_BASE_AZIMUTH_OFFSET_DEG = 180

/** Put the high arc on the left of the gathering. At the centre of the triad only
 * the low, hazy end of the outer ring is above the horizon. */
export const GLACIAL_SKY_RING_CONVERGENCE_OFFSET_DEG = -72
const GROUND_TRANSMISSION = 0.38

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
  if (Math.round(lookIdx) !== GLACIAL_TERRAIN_LOOK_INDEX || clampedStrength <= 0.001) {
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
  out[3] = clampedStrength
  return out
}

/** CPU mirror of Glacial's radial multi-band density curve for deterministic unit tests. */
export function glacialSkyRingDensity(rNorm: number, detailFade = 1, clump = 0): number {
  if (!Number.isFinite(rNorm) || rNorm <= GLACIAL_SKY_RING_INNER || rNorm >= GLACIAL_SKY_RING_OUTER) return 0
  const innerVeil = smoothstepNum(GLACIAL_SKY_RING_INNER, 1.50, rNorm)
  const phase = rNorm + 0.008 * Math.sin(37 * rNorm) + 0.003 * clump
  const fine = 0.69 + 0.15 * Math.sin(26 * phase + Math.sin(13 * phase)) + 0.055 * clump
    + (0.11 * Math.cos(88 * phase) + 0.08 * Math.sin(153 * phase + clump)) * detailFade
  const strands = (0.14 * Math.cos(249 * phase + clump) + 0.10 * Math.sin(407 * phase - clump)) * detailFade ** 2
  const bBand = innerVeil * (0.08 + 0.84 * (fine + strands))
  const aFade = 1 - 0.34 * smoothstepNum(1.94, GLACIAL_SKY_RING_OUTER, rNorm)
  const cassiniD = (rNorm - GLACIAL_SKY_RING_CASSINI) / 0.032
  const cassini = 1 - 0.90 * Math.exp(-Math.min(cassiniD * cassiniD, 16))
  const enckeD = (rNorm - GLACIAL_SKY_RING_ENCKE) / 0.014
  const encke = 1 - 0.48 * Math.exp(-Math.min(enckeD * enckeD, 16)) * (0.45 + 0.55 * detailFade)
  const veil = 1 - smoothstepNum(2.17, GLACIAL_SKY_RING_OUTER, rNorm)
  return Math.max(0, Math.min(1, bBand * aFade * cassini * encke * veil))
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
  const rNorm = Math.hypot(rx, ry, rz) / GLACIAL_RING_SCALE
  const aaRing = Math.max(0.002, Math.min(0.065, 0.0008 * t / Math.max(Math.abs(denom), 0.12)))
  if (rNorm <= GLACIAL_SKY_RING_INNER - aaRing || rNorm >= GLACIAL_SKY_RING_OUTER + aaRing) return miss
  const edgeMask = smoothstepNum(GLACIAL_SKY_RING_INNER - aaRing, GLACIAL_SKY_RING_INNER + aaRing, rNorm)
    * (1 - smoothstepNum(GLACIAL_SKY_RING_OUTER - aaRing, GLACIAL_SKY_RING_OUTER + aaRing, rNorm))
  if (!(edgeMask > 0.001)) return miss
  const detailFade = 1 - smoothstepNum(0.015, 0.055, aaRing)
  const density = glacialSkyRingDensity(rNorm, detailFade, Math.sin(rx * 8 + Math.sin(rz * 12)) * Math.cos(ry * 17 + rz))
  const alongS = rx * sunDir[0] + ry * sunDir[1] + rz * sunDir[2]
  let shadow = 1
  if (alongS < 0) {
    const px = rx - sunDir[0] * alongS
    const py = ry - sunDir[1] * alongS
    const pz = rz - sunDir[2] * alongS
    shadow = smoothstepNum(0.72, 1.28, Math.hypot(px, py, pz))
  }
  const coverage = GROUND_TRANSMISSION + (1 - GROUND_TRANSMISSION) * smoothstepNum(1.12, 2, eye)
  const alpha = edgeMask * density * ringAxis[3] * 0.87 * coverage
  return { hit: alpha > 0.001, rNorm, density, shadow, alpha }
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
): void {
  const ringStr = ringAxis.w
  If(skyNeed.and(ringStr.greaterThan(0.001)).and(open.greaterThan(0.0)), () => {
    const ringN = ringAxis.xyz
    const denom = dot(direction, ringN).toVar()
    If(denom.lessThan(-1e-5), () => {
      const eye = select(atmoU.shape.w.greaterThan(0), max(float(atmoU.shape.z), 0).mul(float(atmoU.derived3.z)).add(1), float(1)).toVar()
      const t = ringN.y.negate().mul(eye).div(denom).toVar()
      const rel = direction.mul(t).add(vec3(0, eye, 0)).toVar()
      const rNorm = length(rel).div(GLACIAL_RING_SCALE).toVar()
      const aaRing = clamp(t.mul(0.0008).div(max(abs(denom), 0.12)), 0.002, 0.065).toVar()
      If(rNorm.greaterThan(float(GLACIAL_SKY_RING_INNER).sub(aaRing)).and(rNorm.lessThan(float(GLACIAL_SKY_RING_OUTER).add(aaRing))), () => {
        const edgeMask = smoothstep(float(GLACIAL_SKY_RING_INNER).sub(aaRing), float(GLACIAL_SKY_RING_INNER).add(aaRing), rNorm)
          .mul(float(1.0).sub(smoothstep(float(GLACIAL_SKY_RING_OUTER).sub(aaRing), float(GLACIAL_SKY_RING_OUTER).add(aaRing), rNorm))).toVar()
        If(edgeMask.greaterThan(0.001), () => {
          const detailFade = float(1.0).sub(smoothstep(0.015, 0.055, aaRing)).toVar()
          const innerVeil = smoothstep(GLACIAL_SKY_RING_INNER, 1.50, rNorm)
          const clump = sin(rel.x.mul(8).add(sin(rel.z.mul(12)))).mul(cos(rel.y.mul(17).add(rel.z))).toVar()
          const phase = rNorm.add(sin(rNorm.mul(37)).mul(0.008)).add(clump.mul(0.003)).toVar()
          const fine = float(0.69).add(sin(phase.mul(26).add(sin(phase.mul(13)))).mul(0.15)).add(clump.mul(0.055))
            .add(cos(phase.mul(88)).mul(0.11).add(sin(phase.mul(153).add(clump)).mul(0.08)).mul(detailFade))
          const strands = cos(phase.mul(249).add(clump)).mul(0.14)
            .add(sin(phase.mul(407).sub(clump)).mul(0.10)).mul(detailFade.mul(detailFade))
          const bBand = innerVeil.mul(float(0.08).add(fine.add(strands).mul(0.84)))
          const aFade = float(1.0).sub(smoothstep(1.94, GLACIAL_SKY_RING_OUTER, rNorm).mul(0.34))
          const cassiniD = rNorm.sub(GLACIAL_SKY_RING_CASSINI).mul(1 / 0.032).toVar()
          const cassini = float(1.0).sub(exp(min(cassiniD.mul(cassiniD), 16.0).negate()).mul(0.90))
          const enckeD = rNorm.sub(GLACIAL_SKY_RING_ENCKE).mul(1 / 0.014).toVar()
          const encke = float(1.0).sub(exp(min(enckeD.mul(enckeD), 16.0).negate()).mul(0.48).mul(float(0.45).add(detailFade.mul(0.55))))
          const veil = float(1).sub(smoothstep(2.17, GLACIAL_SKY_RING_OUTER, rNorm))
          const density = clamp(bBand.mul(aFade).mul(cassini).mul(encke).mul(veil), 0.0, 1.0).toVar()
          // Real 3D planet shadow cast by Glacial's own globe onto the anti-solar portion of the ring arch.
          const alongS = dot(rel, sunDir).toVar()
          const perpS = length(rel.sub(sunDir.mul(alongS)))
          const shadow = select(alongS.lessThan(0.0), smoothstep(0.72, 1.28, perpS), float(1.0)).toVar()
          const sunAngle = float(0.52).add(float(0.40).add(abs(dot(ringN, sunDir)).mul(0.60)).mul(0.48))
          const forwardScatter = pow(max(dot(direction, sunDir), 0.0), 3.0).mul(0.22)
          const phaseTint = smoothstep(GLACIAL_SKY_RING_INNER, GLACIAL_SKY_RING_OUTER, rNorm)
          const iceCol = mix(vec3(0.84, 0.92, 1.00), vec3(0.54, 0.69, 0.85), phaseTint).toVar()
          // Bright ice still catches direct light through the same atmospheric column as the sky.
          // Sparkles stay on the plane. Vary brightness slowly so a stationary camera
          // sees a glint travel through the ice instead of a new scatter each frame.
          const dust = fract(vec3(rel).mul(vec3(47.17, 81.31, 63.23))).toVar()
          const glint = smoothstep(0.79, 0.98, dot(dust, vec3(0.38, 0.33, 0.29)))
            .mul(sin(time.mul(1.6).add(clump.mul(11))).mul(0.32).add(0.54)).mul(detailFade)
          const litCol = iceCol.mul(sunAngle.add(forwardScatter)).mul(clump.mul(0.08).add(0.88).add(glint))
          const umbraCol = iceCol.mul(vec3(0.40, 0.58, 0.82)).mul(0.025)
          const ringLit = mix(umbraCol, litCol, shadow)
          const coverage = mix(float(GROUND_TRANSMISSION), float(1), smoothstep(1.12, 2, eye))
          const alpha = edgeMask.mul(density).mul(ringStr).mul(0.87).mul(coverage).toVar()
          // Single shared-air composition: foreground air + sun glare (without the sun's own disc),
          // aurora, clouds, and horizon haze remain in front of the space-side ring arch (#1061, #1671).
          const front = bodyBg.add(bodyGlare)
          const throughAir = front.add(ringLit.sub(behind).mul(Fex.mul(max(0.94, bodyVis))))
          texColor.addAssign(throughAir.sub(texColor).mul(alpha.mul(open)))
        })
      })
    })
  })
}
