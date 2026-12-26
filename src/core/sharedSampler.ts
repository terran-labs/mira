/**
 * Read one texture through another's sampler.
 *
 * A WebGPU device has two limits per shader stage: sampled textures and samplers (how a texture is
 * read). Game asks for more sampled textures (core/textureBudget.ts), but 16 samplers is all a
 * device guarantees (and all a Pixel 11 Pro offers, beside 48 textures). Three gives every
 * filtered texture a sampler of its own, so the lit ground at desktop Ultra stood at 16 of 16, and
 * one more texture drew no ground at all (#1262, #926). Textures that wrap and filter alike need
 * only one sampler between them.
 *
 * WebGL 2 has no such split: there the texture is read as usual.
 */
import type { Texture } from 'three/webgpu'
import { Fn, float, int, sampler, wgslFn } from 'three/tsl'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const read = wgslFn(`
fn sharedRead(map: texture_2d<f32>, by: sampler, at: vec2<f32>) -> vec4<f32> {
  return textureSampleLevel(map, by, at, 0.0);
}
`)
const readLayer = wgslFn(`
fn sharedReadLayer(map: texture_2d_array<f32>, by: sampler, at: vec2<f32>, layer: i32) -> vec4<f32> {
  return textureSampleLevel(map, by, at, layer, 0.0);
}
`)

/** Whether two textures are read by the same rules, so that either's sampler serves both. */
export function sameSampling(a: Texture, b: Texture): boolean {
  return a.wrapS === b.wrapS && a.wrapT === b.wrapT && a.magFilter === b.magFilter && a.minFilter === b.minFilter && a.anisotropy === b.anisotropy
}

const lent = new WeakMap<object, Set<unknown>>()
/**
 * Leave `map` without a sampler in the shader `builder` is writing, and in no other: the texture
 * itself is not touched, because other shaders read it with a sampler of its own. Every read of
 * `map` in this shader must then be a shared one.
 */
function withoutSampler(builder: N, map: Texture): void {
  let maps = lent.get(builder)
  if (!maps) {
    const own = maps = new Set<unknown>()
    const was = builder.isUnfilterable
    lent.set(builder, own)
    builder.isUnfilterable = function (tex: unknown) { return own.has(tex) || was.call(this, tex) }
  }
  maps.add(map)
}

/**
 * `map` at `at` (and `layer` of an array texture), its full-size level, read through the sampler
 * of `lender`: a texture node whose texture wraps and filters the same. Where it does not, `map`
 * keeps a sampler of its own.
 */
export function sampleThrough(map: N, lender: N, at: N, layer?: number): N {
  return Fn((_: unknown[], builder: N) => {
    const own = layer === undefined ? map.sample(at) : map.sample(at).depth(layer)
    const wgsl = typeof builder?.enableDirective === 'function' && builder.renderer?.backend?.isWebGPUBackend === true
    if (!wgsl || !sameSampling(map.value, lender.value)) return own.level(float(0))
    withoutSampler(builder, map.value)
    const by = sampler(lender.sample(at))
    return layer === undefined ? read({ map: own, by, at }) : readLayer({ map: own, by, at, layer: int(layer) })
  })()
}
