import type { Texture } from 'three/webgpu'

/**
 * Monotonically increasing texture version floor for textures swapped onto live TSL
 * `TextureNode` bindings (`node.value = nextTex`).
 *
 * In Three.js 0.187 WebGPU, `Bindings._createBindings()` initializes `binding.generation` from
 * `texture.version` without adding the bind group to `textureData.bindGroups`, and
 * `Bindings._update()` only rebuilds a cached `GPUBindGroup` when `binding.generation !== generation`.
 * Fresh `DataTexture` / `RenderTarget` textures start at version 0 or 1, so replacing a live
 * `TextureNode`'s value and disposing the previous texture can collide (`1 === 1` or `0 === 0`),
 * leaving surviving render contexts bound to a destroyed `GPUTexture`.
 *
 * Stamping each swappable texture with a strictly unique version guarantees a generation mismatch
 * in `Bindings._update()`, and deferring disposal across two animation frames guarantees any
 * in-flight GPU submit completes before the old GPU texture is destroyed.
 */
let nextSwappableVersion = 100

/**
 * Assign a strictly unique initial version to a texture before its first GPU upload so Three.js
 * WebGPU `textureData.generation` never collides with stand-in or previously disposed textures.
 */
export function stampSwappableTexture<T extends Texture>(tex: T, markNeedsUpdate = true, previousVersion = 0): T {
  nextSwappableVersion = Math.max(nextSwappableVersion, previousVersion) + 1
  // r188 types version as readonly. Three still uses a writable counter for binding generations.
  const counter: { version: number } = tex
  counter.version = nextSwappableVersion
  if (markNeedsUpdate) {
    tex.needsUpdate = true
    nextSwappableVersion = Math.max(nextSwappableVersion, tex.version)
  }
  return tex
}

/**
 * Dispose a GPU texture or render target after two animation frames so any in-flight command
 * buffer completes before the resource is destroyed. Falls back to synchronous disposal outside
 * a browser environment.
 */
export function deferTextureDispose(resource: { dispose(): void } | null | undefined): void {
  if (!resource) return
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => requestAnimationFrame(() => resource.dispose()))
  } else {
    resource.dispose()
  }
}
