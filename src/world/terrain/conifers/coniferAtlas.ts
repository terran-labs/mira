/**
 * The conifer atlas as a texture. Painting lives in coniferAtlasPaint.ts (pure, worker-safe);
 * this wraps painted levels in a DataTexture.
 */
import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat, SRGBColorSpace } from 'three/webgpu'
import { ATLAS_H, ATLAS_W, coniferAtlasLevels } from './coniferAtlasPaint'

export * from './coniferAtlasPaint'

export type AtlasLevels = { data: Uint8Array; width: number; height: number }[]

/** `res` 2 paints the atlas at 2048 square: finer needles up close for four times the memory and paint time. */
export function coniferAtlas(res = 1, painted?: AtlasLevels): DataTexture {
  const levels = painted ?? coniferAtlasLevels(res)
  const texture = new DataTexture(levels[0].data, ATLAS_W * res, ATLAS_H * res, RGBAFormat)
  texture.name = 'Conifer sprays and bark'
  texture.userData.coniferAtlas = true
  texture.colorSpace = SRGBColorSpace
  texture.minFilter = LinearMipmapLinearFilter
  texture.magFilter = LinearFilter
  texture.generateMipmaps = false
  texture.anisotropy = 4
  texture.mipmaps = levels as unknown as DataTexture['mipmaps']
  texture.needsUpdate = true
  return texture
}

/** Put freshly painted levels into an existing atlas texture (a finer paint replacing the first). */
export function replaceAtlasLevels(texture: DataTexture, levels: AtlasLevels): void {
  // A GPU texture's size and mip count are fixed when it is made. If the stand-in (one texel, one
  // level) was already uploaded, writing the real levels into it fails ("MipLevel (9) is greater than
  // the number of mip levels (1)", 20 a world on Alpine revision 2, #762): release it first, so the
  // next use makes it anew at the new shape. Unchanged shapes keep their texture.
  const old = texture.image as { width?: number; height?: number } | undefined
  const oldLevels = (texture.mipmaps as unknown as AtlasLevels | undefined)?.length ?? 0
  if (old?.width !== levels[0].width || old?.height !== levels[0].height || oldLevels !== levels.length) texture.dispose()
  texture.image = { data: levels[0].data, width: levels[0].width, height: levels[0].height } as DataTexture['image']
  texture.mipmaps = levels as unknown as DataTexture['mipmaps']
  texture.needsUpdate = true
}
