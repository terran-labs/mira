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
import { fastFractalNoise3 } from '../../core/shaderF16'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

export function fastFractal3(p: N, octaves: number, lacunarity: number, diminish: number): THREE.Node<'float'> {
  return fastFractalNoise3(p, octaves, lacunarity, diminish)
}
