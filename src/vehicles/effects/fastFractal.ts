/**
 * Fractal noise for vehicle effects: half precision where the GPU has it, three's own elsewhere.
 *
 * three's `mx_fractal_noise_float(p, octaves, lacunarity, diminish)` sums `octaves` octaves of
 * MaterialX Perlin noise in f32: the first at `p` and weight 1, each next at `lacunarity` times
 * the position and `diminish` times the weight. On a WebGPU device with `shader-f16` this sums
 * the same octaves of core/shaderF16.ts `fastNoise3` (f16 simplex) instead, at a fraction of the
 * arithmetic and the registers, and without the Perlin hash code in the shader. Everywhere else
 * (WebGL 2, no `shader-f16`, gfx.shaderF16 off) it is three's call itself, so those shaders do
 * not change.
 *
 * The simplex is not the Perlin at the same position: rendered side by side on the GPU, its
 * features are about half the size and its spread a third wider (standard deviation .43 against
 * .33). So each octave reads it at half the position and .76 of the weight, measured to match:
 * standard deviation .323 against .325, and correlation .88, .59 and .28 at a quarter, half and
 * three quarters of a Perlin cell against .83, .56 and .34. A different grain of the same size
 * and strength, which is what a smoke puff or a plasma ball needs.
 */
import type * as THREE from 'three/webgpu'
import { Fn, mx_fractal_noise_float, vec3 } from 'three/tsl'
import { fastNoise3, useShaderF16 } from '../../core/shaderF16'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Simplex position and weight that match one octave of three's Perlin noise (see above). */
const SIMPLEX_SCALE = .5, SIMPLEX_WEIGHT = .76

export function fastFractal3(p: N, octaves: number, lacunarity: number, diminish: number): THREE.Node<'float'> {
  return Fn((_: unknown[], builder: N) => {
    if (!useShaderF16(builder)) return mx_fractal_noise_float(p, octaves, lacunarity, diminish)
    // Each octave's position from the first, not a running product: expressions here are
    // emitted where they are used, after any assignment, so a running product would give every
    // octave the last position. (For the lacunarity 2 every caller uses, the two are the same.)
    const at = vec3(p).mul(SIMPLEX_SCALE).toVar()
    let sum: N = fastNoise3(at).mul(SIMPLEX_WEIGHT), scale = 1, weight = SIMPLEX_WEIGHT
    for (let i = 1; i < octaves; i++) {
      scale *= lacunarity; weight *= diminish
      sum = sum.add(fastNoise3(at.mul(scale)).mul(weight))
    }
    return sum
  })() as unknown as THREE.Node<'float'>
}
