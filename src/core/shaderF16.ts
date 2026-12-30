/**
 * Hardware 16-bit half-float (WebGPU `shader-f16`) fragment math helpers.
 *
 * Mobile GPUs (Pixel 11 Pro PowerVR DXT, Galaxy Z Fold 8 Adreno, Apple Silicon) execute `f16`
 * vector math at up to 2x throughput and half the register pressure of `f32`, raising wave
 * occupancy at higher pixel densities. World-space integer cells stay in `f32` so coordinates
 * kilometres from the origin never lose precision; only local `[0, 1]` simplex offsets, kernel
 * falloff, and gradient dot products run in native `vec3<f16>` / `vec4<f16>`.
 *
 * Automatically falls back to standard MaterialX `mx_noise_float` on WebGL 2, on WebGPU devices
 * without `shader-f16`, or when `gfx.shaderF16` is disabled.
 */
import type * as THREE from 'three/webgpu'
import { Fn, mx_fractal_noise_float, mx_noise_float, vec3, wgslFn } from 'three/tsl'
import { defineParam } from '../../shared/params'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

export const shaderF16Enabled = defineParam<boolean>({
  id: 'gfx.shaderF16',
  label: '16-bit half-float fragment noise (WebGPU)',
  group: 'Graphics',
  scope: 'client',
  default: true,
})

/** True when the current NodeBuilder targets WebGPU with hardware `shader-f16` enabled. */
export function useShaderF16(builder: N): boolean {
  if (!shaderF16Enabled.value || !builder) return false
  if (typeof builder.enableShaderF16 !== 'function') return false
  // GLSLNodeBuilder defines enableShaderF16 as an error stub; restrict strictly to WGSL builders.
  if (typeof builder.getShaderStage === 'function' && builder.renderer?.backend?.isWebGPUBackend === false) return false
  const isWgsl = typeof builder.enableDirective === 'function'
  if (!isWgsl) return false
  return builder.renderer?.hasFeature?.('shader-f16') === true
}

/**
 * A shader function with the spaces its body can spare taken out: phone shaders are held to a length.
 * A function passed to it must not contain a `//` comment, because everything after it would be commented out.
 */
export const compact = (code: string): string => {
  const body = code.indexOf('{')
  return code.slice(0, body) + code.slice(body).replace(/\s+/g, ' ').replace(/ ?([-+*/=(){},;<>&|!:^]) ?/g, '$1')
}

/** The same 32 bit number in nine digits, which is all it takes: JavaScript would write up to 17 into a shader. */
export const nineDigits = (x: number): number => Number(Math.fround(x).toPrecision(9))

/**
 * Written out corner by corner on purpose. The same arithmetic on vec4s is half as long, and cost a Pixel
 * 11 Pro 1.1 ms a frame at Medium (#816, 23 December 2026).
 */
const simplex3F16 = wgslFn(compact(`
fn simplex3F16(p : vec3<f32>) -> f32 {
  let s = (p.x + p.y + p.z) * 0.33333334;
  let i = floor(p + vec3<f32>(s));
  let t = (i.x + i.y + i.z) * 0.16666667;
  let x0 = vec3<f16>(p - i + vec3<f32>(t));

  let g = step(x0.yzx, x0.xyz);
  let l = vec3<f16>(1.0h) - g;
  let i1 = min(g.xyz, l.zxy);
  let i2 = max(g.xyz, l.zxy);

  let x1 = x0 - i1 + vec3<f16>(0.16666667h);
  let x2 = x0 - i2 + vec3<f16>(0.33333333h);
  let x3 = x0 - vec3<f16>(0.5h);

  let ip = vec3<i32>(i);
  let i1i = vec3<i32>(i1);
  let i2i = vec3<i32>(i2);
  let ux = bitcast<u32>(ip.x);
  let uy = bitcast<u32>(ip.y);
  let uz = bitcast<u32>(ip.z);

  let h0 = (ux * 374761393u) ^ (uy * 668265263u) ^ (uz * 2147483647u);
  let h1 = ((ux + bitcast<u32>(i1i.x)) * 374761393u) ^ ((uy + bitcast<u32>(i1i.y)) * 668265263u) ^ ((uz + bitcast<u32>(i1i.z)) * 2147483647u);
  let h2 = ((ux + bitcast<u32>(i2i.x)) * 374761393u) ^ ((uy + bitcast<u32>(i2i.y)) * 668265263u) ^ ((uz + bitcast<u32>(i2i.z)) * 2147483647u);
  let h3 = ((ux + 1u) * 374761393u) ^ ((uy + 1u) * 668265263u) ^ ((uz + 1u) * 2147483647u);

  let k0 = (h0 ^ (h0 >> 13u)) * 1274126177u;
  let k1 = (h1 ^ (h1 >> 13u)) * 1274126177u;
  let k2 = (h2 ^ (h2 >> 13u)) * 1274126177u;
  let k3 = (h3 ^ (h3 >> 13u)) * 1274126177u;

  let b0 = (k0 ^ (k0 >> 16u)) & 15u;
  let b1 = (k1 ^ (k1 >> 16u)) & 15u;
  let b2 = (k2 ^ (k2 >> 16u)) & 15u;
  let b3 = (k3 ^ (k3 >> 16u)) & 15u;

  let u0 = select(x0.y, x0.x, b0 < 8u);
  let v0 = select(select(x0.z, x0.x, b0 == 12u || b0 == 14u), x0.y, b0 < 4u);
  let d0 = select(u0, -u0, (b0 & 1u) != 0u) + select(v0, -v0, (b0 & 2u) != 0u);

  let u1 = select(x1.y, x1.x, b1 < 8u);
  let v1 = select(select(x1.z, x1.x, b1 == 12u || b1 == 14u), x1.y, b1 < 4u);
  let d1 = select(u1, -u1, (b1 & 1u) != 0u) + select(v1, -v1, (b1 & 2u) != 0u);

  let u2 = select(x2.y, x2.x, b2 < 8u);
  let v2 = select(select(x2.z, x2.x, b2 == 12u || b2 == 14u), x2.y, b2 < 4u);
  let d2 = select(u2, -u2, (b2 & 1u) != 0u) + select(v2, -v2, (b2 & 2u) != 0u);

  let u3 = select(x3.y, x3.x, b3 < 8u);
  let v3 = select(select(x3.z, x3.x, b3 == 12u || b3 == 14u), x3.y, b3 < 4u);
  let d3 = select(u3, -u3, (b3 & 1u) != 0u) + select(v3, -v3, (b3 & 2u) != 0u);

  let m = max(vec4<f16>(0.6h) - vec4<f16>(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), vec4<f16>(0.0h));
  let m2 = m * m;
  let m4 = m2 * m2;
  return f32(dot(m4, vec4<f16>(d0, d1, d2, d3)) * 32.0h);
}
`))

/**
 * Exact FP32 WGSL twin of `simplex3F16`, for two uses. WebGPU devices without `shader-f16` (or with `gfx.shaderF16`
 * off) draw sea ice cracks in the exact same places with it (#1243). And relief on a surface that mirrors needs it:
 * half precision keeps the place inside a cell in steps, a centimetre of ground on an 11 m pattern, and a normal
 * taken by screen derivatives jumps at each one. Fire's glass showed the jumps as rows of white dots (#898).
 */
export const simplex3F32Wgsl = wgslFn(compact(`
fn simplex3F32(p : vec3<f32>) -> f32 {
  let s = (p.x + p.y + p.z) * 0.33333334;
  let i = floor(p + vec3<f32>(s));
  let t = (i.x + i.y + i.z) * 0.16666667;
  let x0 = p - i + vec3<f32>(t);

  let g = step(x0.yzx, x0.xyz);
  let l = vec3<f32>(1.0) - g;
  let i1 = min(g.xyz, l.zxy);
  let i2 = max(g.xyz, l.zxy);

  let x1 = x0 - i1 + vec3<f32>(0.16666667);
  let x2 = x0 - i2 + vec3<f32>(0.33333333);
  let x3 = x0 - vec3<f32>(0.5);

  let ip = vec3<i32>(i);
  let i1i = vec3<i32>(i1);
  let i2i = vec3<i32>(i2);
  let ux = bitcast<u32>(ip.x);
  let uy = bitcast<u32>(ip.y);
  let uz = bitcast<u32>(ip.z);

  let h0 = (ux * 374761393u) ^ (uy * 668265263u) ^ (uz * 2147483647u);
  let h1 = ((ux + bitcast<u32>(i1i.x)) * 374761393u) ^ ((uy + bitcast<u32>(i1i.y)) * 668265263u) ^ ((uz + bitcast<u32>(i1i.z)) * 2147483647u);
  let h2 = ((ux + bitcast<u32>(i2i.x)) * 374761393u) ^ ((uy + bitcast<u32>(i2i.y)) * 668265263u) ^ ((uz + bitcast<u32>(i2i.z)) * 2147483647u);
  let h3 = ((ux + 1u) * 374761393u) ^ ((uy + 1u) * 668265263u) ^ ((uz + 1u) * 2147483647u);

  let k0 = (h0 ^ (h0 >> 13u)) * 1274126177u;
  let k1 = (h1 ^ (h1 >> 13u)) * 1274126177u;
  let k2 = (h2 ^ (h2 >> 13u)) * 1274126177u;
  let k3 = (h3 ^ (h3 >> 13u)) * 1274126177u;

  let b0 = (k0 ^ (k0 >> 16u)) & 15u;
  let b1 = (k1 ^ (k1 >> 16u)) & 15u;
  let b2 = (k2 ^ (k2 >> 16u)) & 15u;
  let b3 = (k3 ^ (k3 >> 16u)) & 15u;

  let u0 = select(x0.y, x0.x, b0 < 8u);
  let v0 = select(select(x0.z, x0.x, b0 == 12u || b0 == 14u), x0.y, b0 < 4u);
  let d0 = select(u0, -u0, (b0 & 1u) != 0u) + select(v0, -v0, (b0 & 2u) != 0u);

  let u1 = select(x1.y, x1.x, b1 < 8u);
  let v1 = select(select(x1.z, x1.x, b1 == 12u || b1 == 14u), x1.y, b1 < 4u);
  let d1 = select(u1, -u1, (b1 & 1u) != 0u) + select(v1, -v1, (b1 & 2u) != 0u);

  let u2 = select(x2.y, x2.x, b2 < 8u);
  let v2 = select(select(x2.z, x2.x, b2 == 12u || b2 == 14u), x2.y, b2 < 4u);
  let d2 = select(u2, -u2, (b2 & 1u) != 0u) + select(v2, -v2, (b2 & 2u) != 0u);

  let u3 = select(x3.y, x3.x, b3 < 8u);
  let v3 = select(select(x3.z, x3.x, b3 == 12u || b3 == 14u), x3.y, b3 < 4u);
  let d3 = select(u3, -u3, (b3 & 1u) != 0u) + select(v3, -v3, (b3 & 2u) != 0u);

  let m = max(vec4<f32>(0.6) - vec4<f32>(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), vec4<f32>(0.0));
  let m2 = m * m;
  let m4 = m2 * m2;
  return dot(m4, vec4<f32>(d0, d1, d2, d3)) * 32.0;
}
`))

const gradNoise2F16 = wgslFn(`
fn gradNoise2F16(p : vec2<f32>) -> f32 {
  let i = floor(p);
  let f = vec2<f16>(p - i);
  let u = f * f * f * (f * (f * 6.0h - 15.0h) + 10.0h);

  let ix0 = i.x;
  let ix1 = i.x + 1.0;
  let iy0 = i.y;
  let iy1 = i.y + 1.0;

  let px0 = fract(ix0 * 0.1031);
  let px1 = fract(ix1 * 0.1031);
  let py0 = fract(iy0 * 0.103);
  let py1 = fract(iy1 * 0.103);
  let pz0 = fract(ix0 * 0.0973);
  let pz1 = fract(ix1 * 0.0973);

  let s0 = px0 + pz0;
  let s1 = px1 + pz1;
  let b0 = px0 * pz0 + s0 * 33.33;
  let b1 = px1 * pz1 + s1 * 33.33;
  let c0 = s0 + 33.33;
  let c1 = s1 + 33.33;

  let fx0 = f.x;
  let fy0 = f.y;
  let fx1 = f.x - 1.0h;
  let fy1 = f.y - 1.0h;

  let d00 = b0 + py0 * c0;
  let q00x = px0 + d00; let q00y = py0 + d00; let q00z = pz0 + d00;
  let a = (f16(fract((q00x + q00y) * q00z)) * 2.0h - 1.0h) * fx0 + (f16(fract((q00x + q00z) * q00y)) * 2.0h - 1.0h) * fy0;

  let d10 = b1 + py0 * c1;
  let q10x = px1 + d10; let q10y = py0 + d10; let q10z = pz1 + d10;
  let b = (f16(fract((q10x + q10y) * q10z)) * 2.0h - 1.0h) * fx1 + (f16(fract((q10x + q10z) * q10y)) * 2.0h - 1.0h) * fy0;

  let d01 = b0 + py1 * c0;
  let q01x = px0 + d01; let q01y = py1 + d01; let q01z = pz0 + d01;
  let cc = (f16(fract((q01x + q01y) * q01z)) * 2.0h - 1.0h) * fx0 + (f16(fract((q01x + q01z) * q01y)) * 2.0h - 1.0h) * fy1;

  let d11 = b1 + py1 * c1;
  let q11x = px1 + d11; let q11y = py1 + d11; let q11z = pz1 + d11;
  let d = (f16(fract((q11x + q11y) * q11z)) * 2.0h - 1.0h) * fx1 + (f16(fract((q11x + q11z) * q11y)) * 2.0h - 1.0h) * fy1;

  return f32(mix(mix(a, b, u.x), mix(cc, d, u.x), u.y) * 1.6h);
}
`)

const periodicNoise3F16 = wgslFn(`
fn periodicNoise3F16(point : vec3<f32>, period : vec2<f32>, invPeriod : vec2<f32>) -> f32 {
  let cell = floor(point);
  let f = vec3<f16>(point - cell);
  let t = f * f * (vec3<f16>(3.0h) - f * 2.0h);

  let xz0 = cell.xz - floor(cell.xz * invPeriod) * period;
  let xz1Next = xz0 + vec2<f32>(1.0);
  let xz1 = select(xz1Next, vec2<f32>(0.0), xz1Next >= period);
  let pxz0 = fract(xz0 * vec2<f32>(0.1031, 0.13787));
  let pxz1 = fract(xz1 * vec2<f32>(0.1031, 0.13787));
  let py0 = fract(cell.y * 0.11369);
  let py1 = fract((cell.y + 1.0) * 0.11369);

  let px = vec4<f32>(pxz0.x, pxz1.x, pxz0.x, pxz1.x);
  let py = vec4<f32>(py0, py0, py1, py1);
  let px19 = px + vec4<f32>(19.19);
  let py19 = py + vec4<f32>(19.19);
  let cXY = px * py19;
  let sXY = px + py;

  let pz0 = pxz0.y;
  let pz0_19 = pz0 + 19.19;
  let d0 = cXY + py * pz0_19 + pz0 * px19;
  let low4 = vec4<f16>(fract((sXY + d0 * 2.0) * (pz0 + d0)));

  let pz1 = pxz1.y;
  let pz1_19 = pz1 + 19.19;
  let d1 = cXY + py * pz1_19 + pz1 * px19;
  let high4 = vec4<f16>(fract((sXY + d1 * 2.0) * (pz1 + d1)));

  let z4 = mix(low4, high4, t.z);
  let y2 = mix(z4.xy, z4.zw, t.y);
  return f32(mix(y2.x, y2.y, t.x));
}
`)

const galacticNoise3F16 = wgslFn(`
fn galacticNoise3F16(p : vec3<f32>) -> f32 {
  let i = floor(p);
  let f = vec3<f16>(p - i);
  let u = f * f * (vec3<f16>(3.0h) - f * 2.0h);

  let base = dot(i, vec3<f32>(1.0, 57.0, 113.0));
  let key = vec4<f32>(0.0, 1.0, 57.0, 58.0) + vec4<f32>(base);
  let p0 = fract(key * 0.1031);
  let q0 = p0 * (p0 + vec4<f32>(33.33));
  let l0 = vec4<f16>(fract(q0 * (q0 + q0)));

  let p1 = fract((key + vec4<f32>(113.0)) * 0.1031);
  let q1 = p1 * (p1 + vec4<f32>(33.33));
  let l1 = vec4<f16>(fract(q1 * (q1 + q1)));

  let z4 = mix(l0, l1, u.z);
  let y2 = mix(z4.xy, z4.zw, u.y);
  return f32(mix(y2.x, y2.y, u.x));
}
`)

/**
 * 3D Simplex noise in `[-1, 1]` using hardware `f16` vector math on WebGPU devices with
 * `shader-f16`, falling back cleanly to `fallback` (default `mx_noise_float`) on WebGL 2 or non-f16 WebGPU.
 */
export function enableF16(builder: N): void {
  builder.enableShaderF16()
  builder.enableDirective('f16', 'vertex')
  builder.enableDirective('f16', 'fragment')
}

/**
 * Calibration factors matching `simplex3F16` feature size and standard deviation to MaterialX
 * 3D Perlin (`mx_noise_float`): measured on GPU as sd 0.323 vs 0.325 and matching quarter/half/
 * three-quarter cell autocorrelation when sampling simplex at 0.5x position and 0.76x amplitude.
 */
const PERLIN_MATCH_SCALE = 0.5
const PERLIN_MATCH_WEIGHT = 0.76

/**
 * Unscaled 3D Simplex noise in `[-1, 1]` using hardware `f16` vector math on WebGPU devices
 * with `shader-f16`. Use when replacing an existing 3D simplex fallback (e.g. Ashima simplex in
 * `water/surface.ts`); for MaterialX Perlin (`mx_noise_float`) drop-ins use `fastNoise3`.
 */
export function fastSimplex3(p: N, fallback: (v: N) => N = mx_noise_float): THREE.Node<'float'> {
  return Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return simplex3F16({ p })
    }
    return fallback(p)
  })() as unknown as THREE.Node<'float'>
}

/**
 * MaterialX-calibrated 3D Simplex noise using hardware `f16` vector math on WebGPU devices with
 * `shader-f16`, falling back cleanly to `fallback` (default `mx_noise_float`) on WebGL 2 or
 * non-f16 WebGPU. Scaled (0.5x pos, 0.76x amp) so feature size and contrast match Perlin grain.
 * `whole`, asked as the shader is built, takes the same noise in full precision (`simplex3F32Wgsl`).
 */
export function fastNoise3(p: N, fallback: (v: N) => N = mx_noise_float, whole?: () => boolean): THREE.Node<'float'> {
  return Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return ((whole?.() ? simplex3F32Wgsl : simplex3F16)({ p: vec3(p).mul(PERLIN_MATCH_SCALE) }) as N).mul(PERLIN_MATCH_WEIGHT)
    }
    return fallback(p)
  })() as unknown as THREE.Node<'float'>
}

/**
 * 3D fractal Brownian motion using MaterialX-calibrated hardware `f16` `simplex3F16` octaves on
 * WebGPU devices with `shader-f16`, falling back cleanly to `mx_fractal_noise_float` on WebGL 2
 * or non-f16 WebGPU.
 */
export function fastFractalNoise3(p: N, octaves = 2, lacunarity = 2, diminish = 0.5): THREE.Node<'float'> {
  const count = Math.max(1, Math.min(6, Math.round(octaves)))
  return Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      const at = vec3(p).mul(PERLIN_MATCH_SCALE).toVar()
      let sum: N = (simplex3F16({ p: at }) as N).mul(PERLIN_MATCH_WEIGHT)
      let scale = 1
      let weight = PERLIN_MATCH_WEIGHT
      for (let i = 1; i < count; i++) {
        scale *= lacunarity
        weight *= diminish
        sum = sum.add((simplex3F16({ p: at.mul(scale) }) as N).mul(weight))
      }
      return sum
    }
    return mx_fractal_noise_float(p, count, lacunarity, diminish)
  })() as unknown as THREE.Node<'float'>
}

/**
 * 2D sinless gradient noise (matching AlienSkyMesh's `noise`) using `f32` cell hashes and
 * native `f16` quintic smoothstep + gradient dot interpolation on WebGPU `shader-f16`.
 */
export function fastNoise2(p: N, fallback: (v: N) => N): THREE.Node<'float'> {
  return Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return gradNoise2F16({ p })
    }
    return fallback(p)
  })() as unknown as THREE.Node<'float'>
}

/**
 * Periodic 3D cloud lattice noise using `f32` tile-wrapped corner hashes and native `vec4<f16>`
 * trilinear interpolation on WebGPU devices with `shader-f16`.
 */
export function fastPeriodicNoise3(point: N, period: N, invPeriod: N, fallback: (p: N, per: N, inv: N) => N): THREE.Node<'float'> {
  return Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return periodicNoise3F16({ point, period, invPeriod })
    }
    return fallback(point, period, invPeriod)
  })() as unknown as THREE.Node<'float'>
}

/**
 * 3D lattice value noise for celestial dust bands using `f32` lattice keys and native `vec4<f16>`
 * trilinear interpolation on WebGPU devices with `shader-f16`.
 */
export function fastGalacticNoise3(p: N, fallback: (v: N) => N): THREE.Node<'float'> {
  return Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return galacticNoise3F16({ p })
    }
    return fallback(p)
  })() as unknown as THREE.Node<'float'>
}

/**
 * Hardware f16 ACESFilmic tone mapping + sRGB OETF (matching Three.js r187 to < 0.56 of an 8-bit
 * LSB across [0, 50] HDR inputs). Clamps exposed linear input to 200.0 before `m * m` in the
 * RRT/ODT rational fit so bright sun/specular pixels never overflow IEEE 754 half precision.
 */
export const acesToSrgbF16 = wgslFn(`
fn acesToSrgbF16(rawIn: vec3<f32>, exposure: f32) -> vec3<f32> {
  let c = vec3<f16>(clamp(rawIn * (exposure * (1.0 / 0.6)), vec3<f32>(0.0), vec3<f32>(200.0)));
  let m = vec3<f16>(
    dot(c, vec3<f16>(0.59719h, 0.35458h, 0.04823h)),
    dot(c, vec3<f16>(0.07600h, 0.90834h, 0.01566h)),
    dot(c, vec3<f16>(0.02840h, 0.13383h, 0.83777h))
  );
  let a = m * (m + 0.0245786h) - 0.000090537h;
  let b = m * (m * 0.983729h + 0.4329510h) + 0.238081h;
  let r = a / b;
  let lin = clamp(vec3<f16>(
    dot(r, vec3<f16>(1.60475h, -0.53108h, -0.07367h)),
    dot(r, vec3<f16>(-0.10208h, 1.10813h, -0.00605h)),
    dot(r, vec3<f16>(-0.00327h, -0.07276h, 1.07602h))
  ), vec3<f16>(0.0h), vec3<f16>(1.0h));
  let srgb = select(pow(lin, vec3<f16>(0.41666h)) * 1.055h - 0.055h, lin * 12.92h, lin <= vec3<f16>(0.0031308h));
  return vec3<f32>(srgb);
}
`)
