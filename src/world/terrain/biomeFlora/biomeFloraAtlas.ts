/**
 * GPU DataTexture wrapper for the runtime-painted biome flora atlas (#802).
 * Built lazily on biome entry (zero cost on Lobby or inactive biomes) and cleanly disposed on exit.
 */
import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat, SRGBColorSpace } from 'three/webgpu'
import {
  BIOME_FLORA_ATLAS_H,
  BIOME_FLORA_ATLAS_W,
  biomeFloraAtlasLevels,
  type BiomeFloraId,
} from './biomeFloraAtlasPaint'

export * from './biomeFloraAtlasPaint'

export interface BiomeFloraAtlas {
  texture: DataTexture
  width: number
  height: number
  bytes: number
  paintMs: number
}

export function createBiomeFloraAtlas(biome: BiomeFloraId = 'desert', res = 1): BiomeFloraAtlas {
  const t0 = performance.now()
  const levels = biomeFloraAtlasLevels(biome, res)
  const paintMs = performance.now() - t0
  const width = BIOME_FLORA_ATLAS_W * res
  const height = BIOME_FLORA_ATLAS_H * res
  const bytes = levels.reduce((acc, lv) => acc + lv.data.byteLength, 0)
  const texture = new DataTexture(levels[0].data, width, height, RGBAFormat)
  texture.name = `Biome flora atlas (${biome})`
  texture.colorSpace = SRGBColorSpace
  texture.minFilter = LinearMipmapLinearFilter
  texture.magFilter = LinearFilter
  texture.generateMipmaps = false
  texture.anisotropy = 4
  texture.mipmaps = levels as unknown as DataTexture['mipmaps']
  texture.needsUpdate = true
  return { texture, width, height, bytes, paintMs }
}
