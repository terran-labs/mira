/**
 * The bed under every liquid: the terrain's height field as one wrapping texture, so water and
 * lava shaders know the depth under any pixel without a depth pass.
 */
import * as THREE from 'three/webgpu'
import { stampSwappableTexture } from '../../core/textureLifecycle'

/** The terrain's height field as a texture, for depth under any pixel of any water surface. */
export interface WaterBed { texture: THREE.DataTexture; size: number; reference: number }

/**
 * The height field the terrain is drawn and driven on, as one wrapping half-float texture.
 *
 * The sea mesh has a vertex every ten metres or so. Depth interpolated across triangles that
 * size gives foam and shallows straight polygon edges. The height field has a sample every
 * four metres and the GPU interpolates it per pixel, so the shore follows the land. Heights
 * are stored relative to `reference` (the sea level), where half floats are finest.
 */
export function buildBedTexture(data: { heights: Float32Array; resolution: number; size: number }, reference: number): WaterBed {
  // The last row and column repeat the first on a wrapping tile.
  const res = data.resolution
  const n = res - 1
  const heights = data.heights
  const toHalf = THREE.DataUtils.toHalfFloat
  const out = new Uint16Array(n * n)
  for (let iz = 0, outRow = 0, inRow = 0; iz < n; iz++, outRow += n, inRow += res) {
    for (let ix = 0; ix < n; ix++) {
      const v = heights[inRow + ix] - reference
      out[outRow + ix] = toHalf(v < -60000 ? -60000 : v > 60000 ? 60000 : v)
    }
  }
  const map = new THREE.DataTexture(out, n, n, THREE.RedFormat, THREE.HalfFloatType)
  map.name = 'Water bed'
  map.wrapS = map.wrapT = THREE.RepeatWrapping
  map.magFilter = map.minFilter = THREE.LinearFilter
  map.generateMipmaps = false
  stampSwappableTexture(map)
  return { texture: map, size: data.size, reference }
}

/** Until a world is built: one texel far below any surface, so everything reads as deep. */
export const NO_BED = (() => {
  const map = new THREE.DataTexture(new Uint16Array([THREE.DataUtils.toHalfFloat(-1000)]), 1, 1, THREE.RedFormat, THREE.HalfFloatType)
  map.name = 'Water bed stand-in'
  // Match buildBedTexture's filtering and wrapping so Three.js WebGPU compiles
  // textureSampleLevel() rather than unfiltered integer textureLoad() before setBed() runs (#828).
  map.wrapS = map.wrapT = THREE.RepeatWrapping
  map.magFilter = map.minFilter = THREE.LinearFilter
  map.generateMipmaps = false
  map.needsUpdate = true
  return map
})()

/**
 * A cave's pool (#819), in the attributes every inland sheet carries. Its `edge` is this, over twice the
 * 1e4 of other still water, so whatever reads the edge as a distance finds open water. The shared bed map
 * holds the hill over the cave, so `flowSpeed`, which still water has no use for, carries the pool's depth.
 * How much of the sheet is there to see is the second of `confluence`, as on any end that thins away.
 */
export const POOL_EDGE = 2.5e4
/** An `edge` over this is a cave's pool. */
export const POOL_EDGE_LEAST = 1.7e4
/** The share of the sun a cave's walls send back, about: water in there mirrors that where it cannot see the sky. */
export const CAVE_WALL_SHINE = 0.025
