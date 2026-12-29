/**
 * Analytical LEAN sun glitter, visible-facet grazing reflection tilt, and wind-aligned aged foam
 * streak helpers (#1431, adapted procedurally in TSL from Noniv/web-ocean's MIT optical model).
 *
 * Every wave slot in `surface.ts` and `mobileSea.ts` already knows its unit direction and its
 * unresolved slope variance `0.5 * slope^2 * (1 - keep^2)`. Accumulating that variance as a 2x2
 * symmetric positive semi-definite slope covariance `(covXX, covZZ, covXZ)` gives exact distance
 * and wind anisotropy across WebGPU (f16/f32), WebGL 2, and Mobile with +0 textures, +0 samplers,
 * +0 uniform buffers, and +0 compute passes.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, clamp, dFdx, dFdy, dot, exp, float, inverseSqrt, max, min, normalize, renderGroup,
  smoothstep, sqrt, uniform, vec2, vec3, wgslFn,
} from 'three/tsl'
import { flashSwitches } from '../../core/flashSwitches'
import { compact, enableF16, useShaderF16 } from '../../core/shaderF16'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Solar angular radius (~0.266 deg) + anti-aliased disc variance floor in slope space. */
export const LEAN_SOLAR_VARIANCE = 0.00004
/** Cap on screen-space derivative slope AA covariance (matches Noniv/web-ocean ocean.js). */
export const LEAN_AA_MAX = 0.03
/** Visible-facet grazing reflection tilt scale (matches Noniv/web-ocean ocean.js). */
export const LEAN_REFLECT_TILT = 0.32
/** Unresolved sub-capillary slope variance floor (near, far ramp 30 m to 500 m). */
export const LEAN_UNRES_NEAR = 0.0014
export const LEAN_UNRES_FAR = 0.0032
/** Downwind Langmuir foam streak coordinate frequencies (~3.16x along-wind elongation). */
export const LEAN_FOAM_STRETCH_ALONG = 0.038
export const LEAN_FOAM_STRETCH_ACROSS = 0.12
/** Color-preserving HDR specular peak cap (keeps bloom crisp without single-pixel blowout). */
export const LEAN_SPEC_CAP = 8.0

/**
 * Shared render-group switch uniform (0 UBOs added): 1 by default, 0 when `?waterLean=0` is active.
 * Read live per frame so A/B comparisons toggle cleanly without rebuilding shaders.
 */
export const waterLeanActive = uniform(1).setGroup(renderGroup).onRenderUpdate(() => (flashSwitches.waterLean0 ? 0 : 1))

/**
 * Rotate a 2x2 wind-frame slope covariance `(wAA, wRR, wAR)` into world XZ using unit wind vector
 * `(wx, wz)`. Preserves trace (`covXX + covZZ == wAA + wRR`) and positive semi-definiteness.
 */
export function rotateWindCov(
  wAA: THREE.Node<'float'>,
  wRR: THREE.Node<'float'>,
  wAR: THREE.Node<'float'>,
  wx: THREE.Node<'float'>,
  wz: THREE.Node<'float'>,
): THREE.Node<'vec3'> {
  const wx2 = wx.mul(wx).toConst()
  const wz2 = wz.mul(wz).toConst()
  const wxz = wx.mul(wz).toConst()
  const twoWxzWAr = wxz.mul(wAR).mul(2).toConst()
  const covXX = wx2.mul(wAA).sub(twoWxzWAr).add(wz2.mul(wRR))
  const covZZ = wz2.mul(wAA).add(twoWxzWAr).add(wx2.mul(wRR))
  const covXZ = wxz.mul(wAA.sub(wRR)).add(wx2.sub(wz2).mul(wAR))
  return vec3(covXX, covZZ, covXZ)
}

/**
 * Anisotropic screen-space slope derivative covariance `0.5 * (dsx dsx^T + dsy dsy^T)`, clamped so
 * grazing discontinuities never blow out. Must be called in uniform fragment control flow.
 */
export function slopeAaCovariance(sx: THREE.Node<'float'>, sz: THREE.Node<'float'>): THREE.Node<'vec3'> {
  const sl = vec2(sx, sz)
  const dsx = dFdx(sl).toConst()
  const dsy = dFdy(sl).toConst()
  const aaXX = dsx.x.mul(dsx.x).add(dsy.x.mul(dsy.x)).mul(0.5).toConst()
  const aaZZ = dsx.y.mul(dsx.y).add(dsy.y.mul(dsy.y)).mul(0.5).toConst()
  const aaXZ = dsx.x.mul(dsx.y).add(dsy.x.mul(dsy.y)).mul(0.5).toConst()
  const peak = max(max(aaXX, aaZZ), float(1e-6))
  const k = min(float(1), float(LEAN_AA_MAX).div(peak)).toConst()
  return vec3(aaXX.mul(k), aaZZ.mul(k), aaXZ.mul(k))
}

/**
 * Compact WGSL LEAN sun specular evaluator. Keeps covariance determinant, Mahalanobis exponent,
 * NDF Jacobian, and Smith lambda in f32 so calm lakes (det ~ 1e-8) never flush to zero in f16 FTZ,
 * while evaluating Fresnel and final radiance scaling in f16.
 */
const leanSunSpecF16 = wgslFn(compact(`
fn leanSunSpecF16(
  viewDir : vec3<f32>, sunDir : vec3<f32>, slope : vec2<f32>, cov : vec3<f32>,
  sunCol : vec3<f32>, mask : f32, sunMax : f32, invSunMax : f32, cap : f32
) -> vec3<f32> {
  if (sunDir.y <= 0.001 || mask <= 0.0001) { return vec3<f32>(0.0); }
  let hr = sunDir + viewDir + vec3<f32>(0.0, 1e-4, 0.0);
  let ih = inverseSqrt(max(dot(hr, hr), 1e-12));
  let H = hr * ih;
  if (H.y <= 0.002) { return vec3<f32>(0.0); }
  let hs = vec2<f32>(-H.x, -H.z) / max(H.y, 0.002);
  let dsl = hs - slope;
  let cxx = max(cov.x, 1e-5);
  let czz = max(cov.y, 1e-5);
  let maxOff = sqrt(cxx * czz) * 0.98;
  let cxz = clamp(cov.z, -maxOff, maxOff);
  let det = max(cxx * czz - cxz * cxz, 1e-10);
  let e = (dsl.x * dsl.x * czz - 2.0 * dsl.x * dsl.y * cxz + dsl.y * dsl.y * cxx) / det;
  if (e > 24.0) { return vec3<f32>(0.0); }
  let pdf = exp(-0.5 * e) / (6.2831853 * sqrt(det));
  let hy2 = H.y * H.y;
  let Dm = pdf / max(hy2 * hy2, 1e-6);
  var lamV : f32 = 0.0;
  {
    let h2 = viewDir.x * viewDir.x + viewDir.z * viewDir.z;
    var sig2 = 0.5 * (cxx + czz);
    if (h2 > 1e-6) {
      let invH = inverseSqrt(h2);
      let ax = viewDir.x * invH;
      let az = viewDir.z * invH;
      sig2 = max(ax * ax * cxx + az * az * czz + 2.0 * ax * az * cxz, 1e-7);
    }
    let a = max(viewDir.y, 0.002) * inverseSqrt(max(2.0 * sig2, 1e-7));
    if (a < 1.6) { lamV = (1.0 - 1.259 * a + 0.396 * a * a) / max(3.535 * a + 2.181 * a * a, 1e-5); }
  }
  var lamL : f32 = 0.0;
  {
    let h2 = sunDir.x * sunDir.x + sunDir.z * sunDir.z;
    var sig2 = 0.5 * (cxx + czz);
    if (h2 > 1e-6) {
      let invH = inverseSqrt(h2);
      let ax = sunDir.x * invH;
      let az = sunDir.z * invH;
      sig2 = max(ax * ax * cxx + az * az * czz + 2.0 * ax * az * cxz, 1e-7);
    }
    let a = max(sunDir.y, 0.002) * inverseSqrt(max(2.0 * sig2, 1e-7));
    if (a < 1.6) { lamL = (1.0 - 1.259 * a + 0.396 * a * a) / max(3.535 * a + 2.181 * a * a, 1e-5); }
  }
  let G = 1.0 / (1.0 + lamV + lamL);
  let vh = max(dot(viewDir, H), 0.0);
  let f1 = 1.0h - f16(vh);
  let f2 = f1 * f1;
  let Fh = 0.02h + 0.98h * f2 * f2 * f1;
  let raw = f32(Fh) * Dm * G / (4.0 * max(viewDir.y, 0.02)) * mask;
  let gain = min(raw * sunMax, cap) * invSunMax;
  return vec3<f32>(vec3<f16>(sunCol) * f16(gain));
}
`))

const smithLambdaTsl = (dir: N, cxx: N, czz: N, cxz: N): THREE.Node<'float'> => Fn(() => {
  const out = float(0).toVar()
  const h2 = dir.x.mul(dir.x).add(dir.z.mul(dir.z)).toConst()
  const sig2 = cxx.add(czz).mul(0.5).toVar()
  If(h2.greaterThan(1e-6), () => {
    const invH = inverseSqrt(h2).toConst()
    const ax = dir.x.mul(invH).toConst()
    const az = dir.z.mul(invH).toConst()
    sig2.assign(max(ax.mul(ax).mul(cxx).add(az.mul(az).mul(czz)).add(ax.mul(az).mul(cxz).mul(2)), float(1e-7)))
  })
  const a = max(dir.y, float(0.002)).mul(inverseSqrt(max(sig2.mul(2), float(1e-7)))).toConst()
  If(a.lessThan(1.6), () => {
    const a2 = a.mul(a)
    out.assign(float(1).sub(a.mul(1.259)).add(a2.mul(0.396)).div(max(a.mul(3.535).add(a2.mul(2.181)), float(1e-5))))
  })
  return out
})()

const leanSunSpecTsl = Fn(([viewDir, sunDir, slope, cov, sunCol, mask, sunMax, invSunMax, cap]: [N, N, N, N, N, N, N, N, N]) => {
  const out = vec3(0).toVar()
  If(sunDir.y.greaterThan(0.001).and(mask.greaterThan(0.0001)), () => {
    const hr = sunDir.add(viewDir).add(vec3(0, 1e-4, 0)).toConst()
    const ih = inverseSqrt(max(dot(hr, hr), float(1e-12))).toConst()
    const H = hr.mul(ih).toConst()
    If(H.y.greaterThan(0.002), () => {
      const hs = vec2(H.x.negate(), H.z.negate()).div(max(H.y, float(0.002))).toConst()
      const dsl = hs.sub(slope).toConst()
      const cxx = max(cov.x, float(1e-5)).toConst()
      const czz = max(cov.y, float(1e-5)).toConst()
      const maxOff = sqrt(cxx.mul(czz)).mul(0.98).toConst()
      const cxz = clamp(cov.z, maxOff.negate(), maxOff).toConst()
      const det = max(cxx.mul(czz).sub(cxz.mul(cxz)), float(1e-10)).toConst()
      const e = dsl.x.mul(dsl.x).mul(czz).sub(dsl.x.mul(dsl.y).mul(cxz).mul(2)).add(dsl.y.mul(dsl.y).mul(cxx)).div(det).toConst()
      If(e.lessThanEqual(24), () => {
        const pdf = exp(e.mul(-0.5)).div(sqrt(det).mul(6.2831853)).toConst()
        const hy2 = H.y.mul(H.y).toConst()
        const Dm = pdf.div(max(hy2.mul(hy2), float(1e-6))).toConst()
        const G = float(1).div(float(1).add(smithLambdaTsl(viewDir, cxx, czz, cxz)).add(smithLambdaTsl(sunDir, cxx, czz, cxz))).toConst()
        const f1 = float(1).sub(max(dot(viewDir, H), float(0))).toConst()
        const f2 = f1.mul(f1).toConst()
        const Fh = float(0.02).add(f2.mul(f2).mul(f1).mul(0.98)).toConst()
        const raw = Fh.mul(Dm).mul(G).div(max(viewDir.y, float(0.02)).mul(4)).mul(mask)
        const gain = min(raw.mul(sunMax), cap).mul(invSunMax)
        out.assign(sunCol.mul(gain))
      })
    })
  })
  return out
}, {
  viewDir: 'vec3', sunDir: 'vec3', slope: 'vec2', cov: 'vec3',
  sunCol: 'vec3', mask: 'float', sunMax: 'float', invSunMax: 'float', cap: 'float',
  return: 'vec3',
})

export interface LeanSunSpecInputs {
  viewDir: THREE.Node<'vec3'>
  sunDir: THREE.Node<'vec3'>
  slope: THREE.Node<'vec2'>
  cov: THREE.Node<'vec3'>
  sunCol: THREE.Node<'vec3'> | THREE.Node<'color'>
  mask: THREE.Node<'float'>
  sunMax: THREE.Node<'float'>
  invSunMax: THREE.Node<'float'>
  cap?: THREE.Node<'float'> | number
}

/**
 * Evaluate analytical 2D anisotropic LEAN sun specular radiance (bivariate Gaussian slope NDF +
 * directional Smith masking-shadowing + dielectric Fresnel F0 = 0.02).
 */
export function leanSunSpecular(p: LeanSunSpecInputs): THREE.Node<'vec3'> {
  const capNode = typeof p.cap === 'number' ? float(p.cap) : (p.cap ?? float(LEAN_SPEC_CAP))
  return Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return leanSunSpecF16({
        viewDir: p.viewDir, sunDir: p.sunDir, slope: p.slope, cov: p.cov,
        sunCol: p.sunCol, mask: p.mask, sunMax: p.sunMax, invSunMax: p.invSunMax, cap: capNode,
      })
    }
    return leanSunSpecTsl(p.viewDir, p.sunDir, p.slope, p.cov, p.sunCol, p.mask, p.sunMax, p.invSunMax, capNode)
  })() as unknown as THREE.Node<'vec3'>
}

/**
 * Visible-facet grazing reflection tilt (Phase 1B, Noniv/web-ocean ocean.js:168-174).
 * At grazing angles, wave troughs facing away from the eye are occluded by foreground crests, so
 * the mean visible reflection normal tilts gently toward the horizontal view direction `vh`.
 */
const leanReflectTiltF16 = wgslFn(compact(`
fn leanReflectTiltF16(normal : vec3<f32>, viewDir : vec3<f32>, cov : vec3<f32>, strength : f32) -> vec3<f32> {
  if (strength <= 0.001) { return normal; }
  let h2 = viewDir.x * viewDir.x + viewDir.z * viewDir.z;
  if (h2 <= 1e-6) { return normal; }
  let invH = inverseSqrt(h2);
  let vhx = viewDir.x * invH;
  let vhz = viewDir.z * invH;
  let sig2 = max(vhx * vhx * max(cov.x, 1e-5) + vhz * vhz * max(cov.y, 1e-5) + 2.0 * vhx * vhz * cov.z, 1e-6);
  let sigV = sqrt(sig2);
  let aV = max(viewDir.y, 0.002) / (1.41421356 * sigV);
  let tilt = ${LEAN_REFLECT_TILT.toFixed(4)} * sigV * (1.0 - smoothstep(0.0, 2.5, aV)) * strength;
  return normalize(normal + vec3<f32>(vhx * tilt, 0.0, vhz * tilt));
}
`))

const leanReflectTiltTsl = Fn(([normal, viewDir, cov, strength]: [N, N, N, N]) => {
  const out = vec3(normal).toVar()
  If(strength.greaterThan(0.001), () => {
    const h2 = viewDir.x.mul(viewDir.x).add(viewDir.z.mul(viewDir.z)).toConst()
    If(h2.greaterThan(1e-6), () => {
      const invH = inverseSqrt(h2).toConst()
      const vhx = viewDir.x.mul(invH).toConst()
      const vhz = viewDir.z.mul(invH).toConst()
      const cxx = max(cov.x, float(1e-5))
      const czz = max(cov.y, float(1e-5))
      const sig2 = max(vhx.mul(vhx).mul(cxx).add(vhz.mul(vhz).mul(czz)).add(vhx.mul(vhz).mul(cov.z).mul(2)), float(1e-6))
      const sigV = sqrt(sig2).toConst()
      const aV = max(viewDir.y, float(0.002)).div(sigV.mul(1.41421356))
      const tilt = float(LEAN_REFLECT_TILT).mul(sigV).mul(float(1).sub(smoothstep(0, 2.5, aV))).mul(strength).toConst()
      out.assign(normalize(normal.add(vec3(vhx.mul(tilt), 0, vhz.mul(tilt)))))
    })
  })
  return out
}, { normal: 'vec3', viewDir: 'vec3', cov: 'vec3', strength: 'float', return: 'vec3' })

export function leanReflectionNormal(
  normal: THREE.Node<'vec3'>,
  viewDir: THREE.Node<'vec3'>,
  cov: THREE.Node<'vec3'>,
  strength: THREE.Node<'float'>,
): THREE.Node<'vec3'> {
  return Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return leanReflectTiltF16({ normal, viewDir, cov, strength })
    }
    return leanReflectTiltTsl(normal, viewDir, cov, strength)
  })() as unknown as THREE.Node<'vec3'>
}

/**
 * Wind-aligned foam streak 3D noise coordinate (Phase 1C, ~3.16x elongated along `windDir`).
 */
export function windFoamStreakCoord(
  xz: THREE.Node<'vec2'>,
  windDir: THREE.Node<'vec2'>,
  seedOffset: THREE.Node<'vec2'>,
  drift: THREE.Node<'float'>,
): THREE.Node<'vec3'> {
  const along = xz.x.mul(windDir.x).add(xz.y.mul(windDir.y))
  const across = xz.y.mul(windDir.x).sub(xz.x.mul(windDir.y))
  return vec3(
    along.mul(LEAN_FOAM_STRETCH_ALONG).add(seedOffset.x),
    across.mul(LEAN_FOAM_STRETCH_ACROSS).add(seedOffset.y),
    drift,
  )
}

/* -------------------------------------------------------------------------- */
/* CPU twins for deterministic invariant tests (tests/water/lean-glitter-1431) */
/* -------------------------------------------------------------------------- */

export interface SlopeCov2D {
  xx: number
  zz: number
  xz: number
}

/** Unresolved 2x2 slope covariance contributed by one wave of peak slope `s` along unit `(ux, uz)`. */
export function waveSlopeCovarianceCpu(slope: number, ux: number, uz: number, keep: number): SlopeCov2D {
  const v = 0.5 * slope * slope * (1 - keep * keep)
  return { xx: v * ux * ux, zz: v * uz * uz, xz: v * ux * uz }
}

/** CPU twin of `rotateWindCov`. */
export function rotateWindCovCpu(wAA: number, wRR: number, wAR: number, wx: number, wz: number): SlopeCov2D {
  const wx2 = wx * wx, wz2 = wz * wz, wxz = wx * wz
  return {
    xx: wx2 * wAA - 2 * wxz * wAR + wz2 * wRR,
    zz: wz2 * wAA + 2 * wxz * wAR + wx2 * wRR,
    xz: wxz * (wAA - wRR) + (wx2 - wz2) * wAR,
  }
}

/** CPU twin of directional Beckmann-Smith masking lambda. */
export function lambdaSmithCpu(dx: number, dy: number, dz: number, cov: SlopeCov2D): number {
  const cxx = Math.max(cov.xx, 1e-5)
  const czz = Math.max(cov.zz, 1e-5)
  const maxOff = Math.sqrt(cxx * czz) * 0.98
  const cxz = Math.max(-maxOff, Math.min(maxOff, cov.xz))
  const h2 = dx * dx + dz * dz
  let sig2 = 0.5 * (cxx + czz)
  if (h2 > 1e-6) {
    const invH = 1 / Math.sqrt(h2)
    const ax = dx * invH, az = dz * invH
    sig2 = Math.max(ax * ax * cxx + az * az * czz + 2 * ax * az * cxz, 1e-7)
  }
  const a = Math.max(dy, 0.002) / Math.sqrt(Math.max(2 * sig2, 1e-7))
  if (a >= 1.6) return 0
  return (1 - 1.259 * a + 0.396 * a * a) / Math.max(3.535 * a + 2.181 * a * a, 1e-5)
}

/** CPU twin of `leanSunSpecular` returning scalar radiance multiplier before `sunCol`. */
export function leanSunSpecularCpu(
  viewDir: readonly [number, number, number],
  sunDir: readonly [number, number, number],
  slope: readonly [number, number],
  cov: SlopeCov2D,
  mask = 1,
  sunMax = 1,
  cap = LEAN_SPEC_CAP,
): number {
  if (sunDir[1] <= 0.001 || mask <= 0.0001) return 0
  const hrx = sunDir[0] + viewDir[0], hry = sunDir[1] + viewDir[1] + 1e-4, hrz = sunDir[2] + viewDir[2]
  const ih = 1 / Math.sqrt(Math.max(hrx * hrx + hry * hry + hrz * hrz, 1e-12))
  const hx = hrx * ih, hy = hry * ih, hz = hrz * ih
  if (hy <= 0.002) return 0
  const hsx = -hx / Math.max(hy, 0.002), hsz = -hz / Math.max(hy, 0.002)
  const dslx = hsx - slope[0], dslz = hsz - slope[1]
  const cxx = Math.max(cov.xx, 1e-5), czz = Math.max(cov.zz, 1e-5)
  const maxOff = Math.sqrt(cxx * czz) * 0.98
  const cxz = Math.max(-maxOff, Math.min(maxOff, cov.xz))
  const det = Math.max(cxx * czz - cxz * cxz, 1e-10)
  const e = (dslx * dslx * czz - 2 * dslx * dslz * cxz + dslz * dslz * cxx) / det
  if (e > 24) return 0
  const pdf = Math.exp(-0.5 * e) / (2 * Math.PI * Math.sqrt(det))
  const hy2 = hy * hy
  const Dm = pdf / Math.max(hy2 * hy2, 1e-6)
  const G = 1 / (1 + lambdaSmithCpu(viewDir[0], viewDir[1], viewDir[2], cov) + lambdaSmithCpu(sunDir[0], sunDir[1], sunDir[2], cov))
  const vh = Math.max(viewDir[0] * hx + viewDir[1] * hy + viewDir[2] * hz, 0)
  const f1 = 1 - vh
  const Fh = 0.02 + 0.98 * f1 * f1 * f1 * f1 * f1
  const raw = Fh * Dm * G / (4 * Math.max(viewDir[1], 0.02)) * mask
  const sMax = Math.max(sunMax, 1e-4)
  return Math.min(raw * sMax, cap) / sMax
}

/** CPU twin of `leanReflectionNormal`. */
export function leanReflectionNormalCpu(
  normal: readonly [number, number, number],
  viewDir: readonly [number, number, number],
  cov: SlopeCov2D,
  strength = 1,
): [number, number, number] {
  if (strength <= 0.001) return [normal[0], normal[1], normal[2]]
  const h2 = viewDir[0] * viewDir[0] + viewDir[2] * viewDir[2]
  if (h2 <= 1e-6) return [normal[0], normal[1], normal[2]]
  const invH = 1 / Math.sqrt(h2)
  const vhx = viewDir[0] * invH, vhz = viewDir[2] * invH
  const sig2 = Math.max(vhx * vhx * Math.max(cov.xx, 1e-5) + vhz * vhz * Math.max(cov.zz, 1e-5) + 2 * vhx * vhz * cov.xz, 1e-6)
  const sigV = Math.sqrt(sig2)
  const aV = Math.max(viewDir[1], 0.002) / (Math.SQRT2 * sigV)
  const t = Math.max(0, Math.min(1, aV / 2.5))
  const sm = t * t * (3 - 2 * t)
  const tilt = LEAN_REFLECT_TILT * sigV * (1 - sm) * strength
  const nx = normal[0] + vhx * tilt, ny = normal[1], nz = normal[2] + vhz * tilt
  const invL = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz)
  return [nx * invL, ny * invL, nz * invL]
}

/** CPU twin of aged foam streak modulation: fresh foam (density >= 0.82) stays dense, aged foam streaks along wind. */
export function agedFoamStreakMixCpu(density: number, streakNoise01: number): number {
  const t = Math.max(0, Math.min(1, (density - 0.42) / (0.82 - 0.42)))
  const freshK = t * t * (3 - 2 * t)
  const streak = 0.35 + 0.65 * Math.max(0, Math.min(1, streakNoise01))
  return streak + (1 - streak) * freshK
}
