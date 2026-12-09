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
import { Fn, mx_noise_float, wgslFn } from 'three/tsl'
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

const simplex3F16 = wgslFn(`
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
`)

/**
 * 3D Simplex noise in `[-1, 1]` using hardware `f16` vector math on WebGPU devices with
 * `shader-f16`, falling back cleanly to `fallback` (default `mx_noise_float`) on WebGL 2 or non-f16 WebGPU.
 */
export function fastNoise3(p: N, fallback: (v: N) => N = mx_noise_float): THREE.Node<'float'> {
  return Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      builder.enableShaderF16()
      return simplex3F16({ p })
    }
    return fallback(p)
  })() as unknown as THREE.Node<'float'>
}
