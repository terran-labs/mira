import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat } from 'three/webgpu'
import { GLACIAL_ATLAS_H, GLACIAL_ATLAS_W, glacialAtlasLevels } from './glacialAtlasPaint'

export * from './glacialAtlasPaint'

export interface GlacialAtlasResult {
  texture: DataTexture
  width: number
  height: number
  bytes: number
  paintMs: number
}

export function createGlacialFloraAtlas(): GlacialAtlasResult {
  const t0 = performance.now()
  const levels = glacialAtlasLevels()
  const paintMs = performance.now() - t0
  const width = GLACIAL_ATLAS_W
  const height = GLACIAL_ATLAS_H
  const bytes = levels.reduce((acc, lv) => acc + lv.data.byteLength, 0)
  const texture = new DataTexture(levels[0].data, width, height, RGBAFormat)
  texture.name = 'Glacial Flora Atlas (#802)'
  texture.minFilter = LinearMipmapLinearFilter
  texture.magFilter = LinearFilter
  texture.generateMipmaps = false
  texture.anisotropy = 4
  texture.mipmaps = levels as unknown as DataTexture['mipmaps']
  texture.needsUpdate = true
  return { texture, width, height, bytes, paintMs }
}
