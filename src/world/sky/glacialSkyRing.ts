/**
 * Canonical procedural overhead ice ring arch for Glacial (Sylnathea) in-world skies (#1671, #1678).
 *
 * Mirrors the exact radial multi-band geometry of Glacial's Galaxy Lobby ice rings
 * (`src/ui/galaxy/glacialRings.ts`) so the lobby diorama, Glacial seen from neighbouring worlds,
 * and Glacial's own sky arch depict one consistent solar system:
 *   - Inner C-ring veil (1.62..1.88 R), bright concentric B-ring ringlets, crisp dark Cassini
 *     division (2.28 R), luminous outer A-ring with Encke ripple (2.53 R), outer edge 2.68 R.
 *   - Real 3D surface-observer ray-plane intersection against Glacial's equatorial ring plane
 *     from planet center C = (0, -1, 0), producing natural perspective foreshortening toward
 *     both horizons and a true 3D spherical planet umbra shadow on the anti-solar flank.
 *   - Zero texture fetches, zero extra samplers, zero extra render passes, and strictly analytical
 *     antialiasing (no dFdx/dFdy inside branches). Guarded by `ringAxis.w > 0.001` so every
 *     non-Glacial world skips 100% of ring math.
 */
import { If, abs, clamp, dot, exp, float, length, max, min, mix, pow, select, sin, cos, smoothstep, vec3 } from 'three/tsl'
import type { Vec3 } from './skyMath'

// TSL node expressions mix Node<float> and Node<vec3> intermediates.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Canonical radial ring bounds in multiples of Glacial's planet radius (matches #1678/#1726 lobby rings). */
export const GLACIAL_SKY_RING_INNER = 1.62
export const GLACIAL_SKY_RING_OUTER = 2.68
export const GLACIAL_SKY_RING_CASSINI = 2.28
export const GLACIAL_SKY_RING_ENCKE = 2.53

/** Effective observer latitude (degrees) placing Glacial's equatorial arch cleanly across ~17..35 deg elevation. */
export const GLACIAL_SKY_RING_ARCH_LAT_DEG = 37

/** Equatorial south meridian (180 deg - sunAzimuth) matching `sunDirection()` so the ring arch sits in Glacial's true equatorial plane. */
export const GLACIAL_SKY_RING_BASE_AZIMUTH_OFFSET_DEG = 180

/** Diagonal framing offset (degrees) applied when an explicit convergence azimuth is pinned. */
export const GLACIAL_SKY_RING_CONVERGENCE_OFFSET_DEG = 22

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
export function glacialSkyRingDensity(rNorm: number, detailFade = 1): number {
  if (!Number.isFinite(rNorm) || rNorm <= GLACIAL_SKY_RING_INNER || rNorm >= GLACIAL_SKY_RING_OUTER) return 0
  const innerVeil = smoothstepNum(GLACIAL_SKY_RING_INNER, GLACIAL_SKY_RING_INNER + 0.26, rNorm)
  const fine = 0.72 + (0.20 * Math.sin(rNorm * 46.0) * Math.cos(rNorm * 24.0 + 0.8) + 0.08 * Math.sin(rNorm * 95.0)) * detailFade
  const bBand = 0.22 + 0.66 * innerVeil * fine
  const aFade = 1 - 0.34 * smoothstepNum(GLACIAL_SKY_RING_CASSINI + 0.03, GLACIAL_SKY_RING_OUTER, rNorm)
  const cassiniD = (rNorm - GLACIAL_SKY_RING_CASSINI) / 0.032
  const cassini = 1 - 0.90 * Math.exp(-Math.min(cassiniD * cassiniD, 16))
  const enckeD = (rNorm - GLACIAL_SKY_RING_ENCKE) / 0.014
  const encke = 1 - 0.48 * Math.exp(-Math.min(enckeD * enckeD, 16)) * (0.45 + 0.55 * detailFade)
  return Math.max(0, Math.min(1, bBand * aFade * cassini * encke))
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
): GlacialSkyRingSample {
  const miss: GlacialSkyRingSample = { hit: false, rNorm: 0, density: 0, shadow: 1, alpha: 0 }
  if (!(ringAxis[3] > 0.001) || !(dir[1] > 0)) return miss
  const denom = dir[0] * ringAxis[0] + dir[1] * ringAxis[1] + dir[2] * ringAxis[2]
  if (!(denom < -0.04)) return miss
  const t = -ringAxis[1] / denom
  if (!(t > 0)) return miss
  const rx = dir[0] * t
  const ry = dir[1] * t + 1
  const rz = dir[2] * t
  const rNorm = Math.hypot(rx, ry, rz)
  const aaRing = Math.max(0.008, Math.min(0.065, 0.006 / Math.max(Math.abs(denom), 0.12)))
  if (rNorm <= GLACIAL_SKY_RING_INNER - aaRing || rNorm >= GLACIAL_SKY_RING_OUTER + aaRing) return miss
  const edgeMask = smoothstepNum(GLACIAL_SKY_RING_INNER - aaRing, GLACIAL_SKY_RING_INNER + aaRing, rNorm)
    * (1 - smoothstepNum(GLACIAL_SKY_RING_OUTER - aaRing, GLACIAL_SKY_RING_OUTER + aaRing, rNorm))
  if (!(edgeMask > 0.001)) return miss
  const detailFade = 1 - smoothstepNum(0.015, 0.055, aaRing)
  const density = glacialSkyRingDensity(rNorm, detailFade)
  const alongS = rx * sunDir[0] + ry * sunDir[1] + rz * sunDir[2]
  let shadow = 1
  if (alongS < 0) {
    const px = rx - sunDir[0] * alongS
    const py = ry - sunDir[1] * alongS
    const pz = rz - sunDir[2] * alongS
    shadow = smoothstepNum(0.91, 1.09, Math.hypot(px, py, pz))
  }
  const horizonFade = smoothstepNum(0.015, 0.10, dir[1])
  const alpha = Math.max(0, Math.min(0.26, edgeMask * density * ringAxis[3] * horizonFade * 0.22))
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
  If(skyNeed.and(ringStr.greaterThan(0.001)).and(direction.y.greaterThan(0.0)), () => {
    const ringN = ringAxis.xyz
    const denom = dot(direction, ringN).toVar()
    If(denom.lessThan(-0.04), () => {
      const t = ringN.y.negate().div(denom).toVar()
      const rel = vec3(direction.x.mul(t), direction.y.mul(t).add(1.0), direction.z.mul(t)).toVar()
      const rNorm = length(rel).toVar()
      const aaRing = clamp(float(0.006).div(max(abs(denom), 0.12)), 0.008, 0.065).toVar()
      If(rNorm.greaterThan(float(GLACIAL_SKY_RING_INNER).sub(aaRing)).and(rNorm.lessThan(float(GLACIAL_SKY_RING_OUTER).add(aaRing))), () => {
        const edgeMask = smoothstep(float(GLACIAL_SKY_RING_INNER).sub(aaRing), float(GLACIAL_SKY_RING_INNER).add(aaRing), rNorm)
          .mul(float(1.0).sub(smoothstep(float(GLACIAL_SKY_RING_OUTER).sub(aaRing), float(GLACIAL_SKY_RING_OUTER).add(aaRing), rNorm))).toVar()
        If(edgeMask.greaterThan(0.001), () => {
          const detailFade = float(1.0).sub(smoothstep(0.015, 0.055, aaRing)).toVar()
          const innerVeil = smoothstep(GLACIAL_SKY_RING_INNER, GLACIAL_SKY_RING_INNER + 0.26, rNorm)
          const fine = float(0.72).add(
            sin(rNorm.mul(46.0)).mul(cos(rNorm.mul(24.0).add(0.8))).mul(0.20)
              .add(sin(rNorm.mul(95.0)).mul(0.08))
              .mul(detailFade),
          )
          const bBand = float(0.22).add(innerVeil.mul(0.66).mul(fine))
          const aFade = float(1.0).sub(smoothstep(GLACIAL_SKY_RING_CASSINI + 0.03, GLACIAL_SKY_RING_OUTER, rNorm).mul(0.34))
          const cassiniD = rNorm.sub(GLACIAL_SKY_RING_CASSINI).mul(1 / 0.032).toVar()
          const cassini = float(1.0).sub(exp(min(cassiniD.mul(cassiniD), 16.0).negate()).mul(0.90))
          const enckeD = rNorm.sub(GLACIAL_SKY_RING_ENCKE).mul(1 / 0.014).toVar()
          const encke = float(1.0).sub(exp(min(enckeD.mul(enckeD), 16.0).negate()).mul(0.48).mul(float(0.45).add(detailFade.mul(0.55))))
          const density = clamp(bBand.mul(aFade).mul(cassini).mul(encke), 0.0, 1.0).toVar()
          // Real 3D planet shadow cast by Glacial's own globe onto the anti-solar portion of the ring arch.
          const alongS = dot(rel, sunDir).toVar()
          const perpS = length(rel.sub(sunDir.mul(alongS)))
          const shadow = select(alongS.lessThan(0.0), smoothstep(0.91, 1.09, perpS), float(1.0)).toVar()
          const sunAngle = float(0.52).add(float(0.40).add(abs(dot(ringN, sunDir)).mul(0.60)).mul(0.48))
          const forwardScatter = pow(max(dot(direction, sunDir), 0.0), 3.0).mul(0.22)
          const phaseTint = smoothstep(GLACIAL_SKY_RING_INNER, GLACIAL_SKY_RING_OUTER, rNorm)
          const iceCol = mix(vec3(0.84, 0.92, 1.00), vec3(0.56, 0.80, 1.00), phaseTint).toVar()
          const litCol = iceCol.mul(sunAngle.add(forwardScatter)).mul(0.38)
          const umbraCol = iceCol.mul(vec3(0.40, 0.58, 0.82)).mul(0.025)
          const ringLit = mix(umbraCol, litCol, shadow)
          const horizonFade = smoothstep(0.015, 0.10, direction.y)
          const alpha = clamp(edgeMask.mul(density).mul(ringStr).mul(horizonFade).mul(0.22), 0.0, 0.26).toVar()
          // Single shared-air composition: foreground air + sun glare (without the sun's own disc),
          // aurora, clouds, and horizon haze remain in front of the space-side ring arch (#1061, #1671).
          const front = bodyBg.add(bodyGlare)
          const throughAir = front.add(ringLit.sub(behind).mul(Fex.mul(bodyVis)))
          texColor.addAssign(throughAir.sub(texColor).mul(alpha.mul(open)))
        })
      })
    })
  })
}
