/** Analytic optics in linear sky radiance. Directions are unit world vectors, with +Y up.
 * The dome supplies the local air column, body visibility and ice/cloud eligibility.
 * Each inactive effect is an identity or zero, including in the reflection capture. */
import { Fn, If, dot, exp, float, inverseSqrt, max, mix, smoothstep, sqrt, vec3, wgslFn } from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'

type N = any // TSL node
type RGB = readonly [number, number, number]
const rgb = (component: (i: 0 | 1 | 2) => number): RGB => [component(0), component(1), component(2)]
const clamp01 = (x: number) => Math.max(0, Math.min(1, x))
function smooth(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}
const cosine = (a: RGB, b: RGB) => Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))
const kernel = (x: number) => Math.max(0, 1 - x * x) ** 2
const kernelNode = (x: N): N => { const k = x.mul(x).oneMinus().max(0).toVar(); return k.mul(k) }
const TW = [-0.26, -0.14, 0.025, 0.19] as const
const ICE = [-0.025, 0.055, 0.29, 0.50] as const
const windowWeight = (s: number, w: typeof TW | typeof ICE) => smooth(w[0], w[1], s) * (1 - smooth(w[2], w[3], s))
const windowNode = (s: N, w: typeof TW | typeof ICE): N => smoothstep(w[0], w[1], s).mul(smoothstep(w[2], w[3], s).oneMinus())
export const twilightOpticsWeight = (sunY: number) => windowWeight(sunY, TW)
export const iceHaloWeight = (sunY: number) => windowWeight(sunY, ICE)

// Broad linear RGB approximation to Chappuis absorption in the orange/yellow.
// The finite thickness of the ozone layer bounds the grazing column at the horizon.
const OZONE: RGB = [1.02, 0.84, 0.095]
const SHADOW: RGB = [0.45, 0.50, 0.75]
// Even where the underlying antisolar sky is almost black, the shadow contains
// scattered blue skylight. Warm backscatter emerges gradually at its upper edge.
const INDIGO: RGB = [0.009, 0.014, 0.040]
const ROSE: RGB = [0.108, 0.045, 0.060]
const BELT = [-0.063, 0.033, 0.32] as const
export function twilightSky(base: RGB, ray: RGB, sun: RGB, strength: number): RGB {
  const w = clamp01(strength) * twilightOpticsWeight(sun[1])
  if (!w) return base
  const horizon = smooth(-0.045, 0.018, ray[1])
  const az = ray[0] * sun[0] + ray[2] * sun[2]
  const sunward = smooth(0, 0.85, az) * (1 - smooth(0.03, 0.50, ray[1]))
  const path = 0.14 / Math.sqrt(sun[1] ** 2 + 0.017) * (0.18 + 0.82 * smooth(0.01, 0.78, ray[1])) * (1 - 0.86 * sunward)
  const anti = smooth(0.10, 0.88, -az)
  const dep = Math.max(0, -sun[1])
  const top = 0.016 + 1.42 * dep * anti
  const dusk = w * horizon * anti * smooth(-0.015, 0.028, -sun[1])
  const height = ray[1] - top
  const shadow = dusk * (1 - smooth(-0.048, 0.095, height))
  const rose = dusk * smooth(BELT[0], BELT[1], height) * (1 - smooth(BELT[1], BELT[2], height))
  return rgb(i => base[i] * Math.exp(-OZONE[i] * w * horizon * path) * (1 - (1 - SHADOW[i]) * shadow) + INDIGO[i] * shadow + ROSE[i] * rose)
}

const twilightSkyFn = Fn(([baseCol, rayDir, sunDir, strVal, winVal, horizonY]: [N, N, N, N, N, N]) => {
  const result = vec3(baseCol).toVar()
  const w = strVal.clamp(0, 1).mul(winVal).toVar()
  If(w.greaterThan(0), () => {
    const horizon = smoothstep(-0.045, 0.018, horizonY).toVar()
    const az = dot(rayDir.xz, sunDir.xz).toVar()
    const sunward = smoothstep(0, 0.85, az).mul(smoothstep(0.03, 0.50, horizonY).oneMinus())
    const path = inverseSqrt(sunDir.y.mul(sunDir.y).add(0.017)).mul(0.14)
      .mul(smoothstep(0.01, 0.78, horizonY).mul(0.82).add(0.18)).mul(sunward.mul(-0.86).add(1))
    const anti = smoothstep(0.10, 0.88, az.negate()).toVar()
    const top = max(0, sunDir.y.negate()).mul(1.42).mul(anti).add(0.016).toVar()
    const dusk = w.mul(horizon).mul(anti).mul(smoothstep(-0.015, 0.028, sunDir.y.negate())).toVar()
    const height = horizonY.sub(top).toVar()
    const shadow = dusk.mul(smoothstep(-0.048, 0.095, height).oneMinus()).toVar()
    const rose = dusk.mul(smoothstep(BELT[0], BELT[1], height)).mul(smoothstep(BELT[1], BELT[2], height).oneMinus())
    result.assign(baseCol.mul(exp(vec3(...OZONE).mul(path.mul(w).mul(horizon).negate())))
      .mul(mix(vec3(1), vec3(...SHADOW), shadow)).add(vec3(...INDIGO).mul(shadow)).add(vec3(...ROSE).mul(rose)))
  })
  return result
}, { baseCol: 'vec3', rayDir: 'vec3', sunDir: 'vec3', strVal: 'float', winVal: 'float', horizonY: 'float', return: 'vec3' })

const h16 = (x: number) => `${x.toFixed(6)}h`

const twilightSkyF16 = wgslFn(`
fn twilightSkyF16(
  baseCol : vec3<f32>, rayDir : vec3<f32>, sunDir : vec3<f32>,
  strVal : f32, winVal : f32, horizonY : f32
) -> vec3<f32> {
  let w = clamp(f16(strVal), 0.0h, 1.0h) * f16(winVal);
  if (w <= 0.0h) { return baseCol; }
  let hy = f16(horizonY);
  let horizon = smoothstep(-0.045h, 0.018h, hy);
  let az = f16(dot(rayDir.xz, sunDir.xz));
  let sunward = smoothstep(0.0h, 0.85h, az) * (1.0h - smoothstep(0.03h, 0.50h, hy));
  let path = f16(inverseSqrt(sunDir.y * sunDir.y + 0.017) * 0.14)
    * (smoothstep(0.01h, 0.78h, hy) * 0.82h + 0.18h) * (1.0h - sunward * 0.86h);
  let anti = smoothstep(0.10h, 0.88h, -az);
  let negSunY = f16(-sunDir.y);
  let top = max(0.0h, negSunY) * 1.42h * anti + 0.016h;
  let dusk = w * horizon * anti * smoothstep(-0.015h, 0.028h, negSunY);
  let height = hy - top;
  let shadow = dusk * (1.0h - smoothstep(-0.048h, 0.095h, height));
  let rose = dusk * smoothstep(${h16(BELT[0])}, ${h16(BELT[1])}, height) * (1.0h - smoothstep(${h16(BELT[1])}, ${h16(BELT[2])}, height));
  let baseH = vec3<f16>(clamp(baseCol, vec3<f32>(0.0), vec3<f32>(65000.0)));
  let atten = exp(max(vec3<f16>(${h16(OZONE[0])}, ${h16(OZONE[1])}, ${h16(OZONE[2])}) * (-path * w * horizon), vec3<f16>(-16.0h)));
  let outH = baseH * atten * mix(vec3<f16>(1.0h), vec3<f16>(${h16(SHADOW[0])}, ${h16(SHADOW[1])}, ${h16(SHADOW[2])}), shadow)
    + vec3<f16>(${h16(INDIGO[0])}, ${h16(INDIGO[1])}, ${h16(INDIGO[2])}) * shadow
    + vec3<f16>(${h16(ROSE[0])}, ${h16(ROSE[1])}, ${h16(ROSE[2])}) * rose;
  return vec3<f32>(outH);
}
`)

export function twilightSkyNode(base: N, ray: N, sun: N, strength: N, window?: N, horizonY?: N): N {
  const win = window ?? windowNode(sun.y, TW)
  const hy = horizonY ?? ray.y
  return Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return twilightSkyF16({ baseCol: base, rayDir: ray, sunDir: sun, strVal: strength, winVal: win, horizonY: hy }) as N
    }
    return twilightSkyFn(base, ray, sun, strength, win, hy)
  })()
}

const AUREOLE: RGB = [0.095, 0.12, 0.165]
/** Normalized forward Mie lobe in chord space, convolved with an apparent disc width. */
export function lunarAureole(ray: RGB, body: RGB, radius: number, phase: number, strength: number): RGB {
  const p = clamp01(phase)
  const width = 0.017 + 0.55 * Math.max(0, radius)
  const chord2 = 2 * (1 - cosine(ray, body))
  const far = Math.max(0, radius) + 0.19
  const q = width ** 2 / (width ** 2 + chord2)
  const light = clamp01(strength) * p * (0.25 + 0.75 * p) * q * Math.sqrt(q) * (1 - smooth(0.65 * far ** 2, far ** 2, chord2))
  return [AUREOLE[0] * light, AUREOLE[1] * light, AUREOLE[2] * light]
}

const lunarAureoleFn = Fn(([rayDir, bodyDir, radVal, phaseVal, strVal]: [N, N, N, N, N]) => {
  const out = vec3(0).toVar()
  const chord2 = dot(rayDir, bodyDir).clamp(-1, 1).oneMinus().mul(2).toVar()
  const far = radVal.max(0).add(0.19), limit = far.mul(far).toVar()
  If(chord2.lessThan(limit).and(strVal.greaterThan(0)).and(phaseVal.greaterThan(0)), () => {
    const width = radVal.max(0).mul(0.55).add(0.017), width2 = width.mul(width).toVar()
    const q = width2.div(width2.add(chord2)).toVar(), p = phaseVal.clamp(0, 1).toVar()
    out.assign(vec3(...AUREOLE).mul(strVal.clamp(0, 1)).mul(p.mul(p.mul(0.75).add(0.25)))
      .mul(q.mul(sqrt(q))).mul(smoothstep(limit.mul(0.65), limit, chord2).oneMinus()))
  })
  return out
}, { rayDir: 'vec3', bodyDir: 'vec3', radVal: 'float', phaseVal: 'float', strVal: 'float', return: 'vec3' })

const lunarAureoleF16 = wgslFn(`
fn lunarAureoleF16(rayDir : vec3<f32>, bodyDir : vec3<f32>, radVal : f32, phaseVal : f32, strVal : f32) -> vec3<f32> {
  if (strVal <= 0.0 || phaseVal <= 0.0) { return vec3<f32>(0.0); }
  let chord2 = (1.0 - clamp(dot(rayDir, bodyDir), -1.0, 1.0)) * 2.0;
  let rad = max(radVal, 0.0);
  let far = rad + 0.19;
  let limit = far * far;
  if (chord2 >= limit) { return vec3<f32>(0.0); }
  let width = rad * 0.55 + 0.017;
  let width2 = width * width;
  let q = f16(width2 / (width2 + chord2));
  let p = clamp(f16(phaseVal), 0.0h, 1.0h);
  let fall = 1.0h - f16(smoothstep(limit * 0.65, limit, chord2));
  let gain = clamp(f16(strVal), 0.0h, 1.0h) * (p * (p * 0.75h + 0.25h)) * (q * sqrt(q)) * fall;
  return vec3<f32>(vec3<f16>(${h16(AUREOLE[0])}, ${h16(AUREOLE[1])}, ${h16(AUREOLE[2])}) * gain);
}
`)

export function lunarAureoleNode(ray: N, body: N, radius: N, phase: N, strength: N): N {
  return Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return lunarAureoleF16({ rayDir: ray, bodyDir: body, radVal: radius, phaseVal: phase, strVal: strength }) as N
    }
    return lunarAureoleFn(ray, body, radius, phase, strength)
  })()
}

const EARTH: RGB = [0.035, 0.061, 0.099]
/** The parent illuminates the facing hemisphere most when the satellite presents a thin crescent. */
export function earthshine(normal: RGB, body: RGB, phase: number, strength: number, lit: number): RGB {
  const w = clamp01(strength) * (1 - smooth(0, 0.2, lit))
  const hemisphere = 0.14 + 0.86 * Math.max(0, -cosine(normal, body))
  const bounce = (1 - clamp01(phase)) ** 2 * hemisphere
  return rgb(i => 0.03 + w * (0.008 + EARTH[i] * bounce - 0.03))
}
export function earthshineNode(normal: N, body: N, phase: N, strength: N, lit: N): N {
  const unlit = phase.clamp(0, 1).oneMinus()
  const bounce = dot(normal, body).negate().clamp(0, 1).mul(0.86).add(0.14).mul(unlit.mul(unlit))
  return mix(vec3(0.03), vec3(...EARTH).mul(bounce).add(0.008), strength.clamp(0, 1).mul(smoothstep(0, 0.2, lit).oneMinus()))
}

const DEG = Math.PI / 180
const COS22 = Math.cos(22 * DEG), INV_SIN22 = 1 / Math.sin(22 * DEG)
const HALO: RGB = [0.20, 0.17, 0.16]
const EDGE: RGB = [-0.40, 0, 0.42]
/** Linearize cos(theta) only across the narrow annulus. Parhelia lie at solar elevation. */
export function iceHalo(ray: RGB, sun: RGB, strength: number): RGB {
  const w = clamp01(strength) * iceHaloWeight(sun[1]) * smooth(-0.035, 0.018, ray[1])
  const delta = (COS22 - cosine(ray, sun)) * INV_SIN22 / DEG
  if (!w || Math.abs(delta) >= 2) return [0, 0, 0]
  const dogs = 1 + 2.3 * kernel((ray[1] - sun[1]) / 0.029) * (1 - smooth(0.10, 0.32, sun[1]))
  return rgb(i => HALO[i] * w * dogs * kernel((delta - EDGE[i]) / 1.1))
}
const iceHaloFn = Fn(([rayDir, sunDir, strVal, winVal, horizonY]: [N, N, N, N, N]) => {
  const out = vec3(0).toVar()
  const w = strVal.clamp(0, 1).mul(winVal).toVar()
  If(w.greaterThan(0), () => {
    const delta = float(COS22).sub(dot(rayDir, sunDir).clamp(-1, 1)).mul(INV_SIN22 / DEG).toVar()
    If(delta.abs().lessThan(2), () => {
      const dogs = kernelNode(rayDir.y.sub(sunDir.y).mul(1 / 0.029)).mul(2.3).mul(smoothstep(0.10, 0.32, sunDir.y).oneMinus()).add(1)
      const offset = vec3(delta).sub(vec3(...EDGE)).mul(1 / 1.1)
      const k = offset.mul(offset).oneMinus().max(0).toVar()
      out.assign(vec3(...HALO).mul(k.mul(k)).mul(w).mul(dogs).mul(smoothstep(-0.035, 0.018, horizonY)))
    })
  })
  return out
}, { rayDir: 'vec3', sunDir: 'vec3', strVal: 'float', winVal: 'float', horizonY: 'float', return: 'vec3' })

const iceHaloF16 = wgslFn(`
fn iceHaloF16(rayDir : vec3<f32>, sunDir : vec3<f32>, strVal : f32, winVal : f32, horizonY : f32) -> vec3<f32> {
  let w = clamp(f16(strVal), 0.0h, 1.0h) * f16(winVal);
  if (w <= 0.0h) { return vec3<f32>(0.0); }
  let delta = (${COS22} - clamp(dot(rayDir, sunDir), -1.0, 1.0)) * ${INV_SIN22 / DEG};
  if (abs(delta) >= 2.0) { return vec3<f32>(0.0); }
  let dK = max(1.0h - f16((rayDir.y - sunDir.y) * ${(1 / 0.029).toFixed(6)}) * f16((rayDir.y - sunDir.y) * ${(1 / 0.029).toFixed(6)}), 0.0h);
  let dogs = dK * dK * 2.3h * (1.0h - smoothstep(0.10h, 0.32h, f16(sunDir.y))) + 1.0h;
  let offset = (vec3<f16>(f16(delta)) - vec3<f16>(${h16(EDGE[0])}, ${h16(EDGE[1])}, ${h16(EDGE[2])})) * ${h16(1 / 1.1)};
  let k = max(vec3<f16>(1.0h) - offset * offset, vec3<f16>(0.0h));
  let outH = vec3<f16>(${h16(HALO[0])}, ${h16(HALO[1])}, ${h16(HALO[2])}) * (k * k) * (w * dogs * smoothstep(-0.035h, 0.018h, f16(horizonY)));
  return vec3<f32>(outH);
}
`)

export function iceHaloNode(ray: N, sun: N, strength: N, window?: N, horizonY?: N): N {
  const win = window ?? windowNode(sun.y, ICE)
  const hy = horizonY ?? ray.y
  return Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return iceHaloF16({ rayDir: ray, sunDir: sun, strVal: strength, winVal: win, horizonY: hy }) as N
    }
    return iceHaloFn(ray, sun, strength, win, hy)
  })()
}
