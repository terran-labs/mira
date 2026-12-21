/**
 * GPU DataTexture wrapper for the procedural 1024x1024 Glacial vegetation atlas (#802).
 * Follows coniferAtlas.ts: premultiplied coverage-preserving custom mipmaps, zero shipped images.
 */
import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat, SRGBColorSpace } from 'three/webgpu'
import { GLACIAL_ATLAS_H, GLACIAL_ATLAS_W, glacialAtlasLevels } from './glacialAtlasPaint'

export * from './glacialAtlasPaint'

export interface GlacialAtlasResult {
  texture: DataTexture
  width: number
  height: number
  bytes: number
  paintMs: number
}

export function createGlacialFloraAtlas(res = 1): GlacialAtlasResult {
  const t0 = performance.now()
  const levels = glacialAtlasLevels(res)
  const paintMs = performance.now() - t0
  const width = GLACIAL_ATLAS_W * res
  const height = GLACIAL_ATLAS_H * res
  const bytes = levels.reduce((acc, lv) => acc + lv.data.byteLength, 0)
  const texture = new DataTexture(levels[0].data, width, height, RGBAFormat)
  texture.name = 'Glacial Flora Atlas (#802)'
  texture.colorSpace = SRGBColorSpace
  texture.minFilter = LinearMipmapLinearFilter
  texture.magFilter = LinearFilter
  texture.generateMipmaps = false
  texture.anisotropy = 4
  texture.mipmaps = levels as unknown as DataTexture['mipmaps']
  texture.needsUpdate = true
  return { texture, width, height, bytes, paintMs }
}
