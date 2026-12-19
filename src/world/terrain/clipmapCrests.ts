/**
 * Crests kept on the coarse clipmap rings (#762).
 *
 * The clipmap's rings double their spacing outward (clipmap.ts): at 600 m a phone at Medium draws
 * the ground every 32 m, and each ring vertex reads the atlas at its own point only
 * (clipmapField.ts). A tower or rib narrower than the spacing falls between vertices and is gone,
 * from its silhouette and its light alike: sheer granite reads as soft domes from the lake.
 *
 * This keeps them. A mip chain baked once per terrain holds, for every block of 2^(k+1) cells, the
 * block's highest point and the mean of its normals. A coarse ring vertex reads the chain once, at
 * the level matching its spacing (blended through the ring's own morph so nothing pops), and takes
 * the higher of its point height and the block's crest, and the block's mean normal. A peak inside
 * a ring cell now lifts the vertices round it instead of vanishing; a wall's face keeps the way it
 * faces instead of whichever ledge the point happened to hit.
 *
 * Cost: no triangles, no pass, and nothing in the fragment stage. The vertex stage binds one more
 * texture (half float RGBA, about a third of the atlas's texels at 8 bytes: 0.7 MiB on a 2 km tile,
 * 2.7 MiB on 4 km) and does one filtered read per coarse-ring vertex. Rings at or finer than the
 * grid's cell read nothing and draw exactly as before, so the ground near the camera, where vehicles
 * are, is the collider's ground. On coarse rings the drawn ground can stand above the collider by up
 * to the block's crest over the point (`crestGap`); nothing stands on it there.
 *
 * `terrain.clipmapCrests` sets the strength: 0 is the shipped clipmap, for comparison.
 */
import * as T from 'three/webgpu'
import { defineParam } from '../../../shared/params'
import type { TerrainData } from './generate'

export const clipmapCrests = defineParam({
  id: 'terrain.clipmapCrests', label: 'Distant terrain keeps its crests (0 off, 1 full)', group: 'Terrain', scope: 'client',
  default: 1, min: 0, max: 1, step: 0.05,
})

export interface CrestLevel {
  /** Texels per side. */
  size: number
  /** Cells per texel side: 2 at the first level. */
  span: number
  /** Highest point of each block, metres. */
  max: Float32Array
  /** Mean unit normal of each block, xyz, not renormalised. */
  normal: Float32Array
}

/**
 * The chain, from 2 x 2 cells up to the whole tile. The grid is periodic (the seam row repeats the
 * first), so blocks are taken over the n x n period. Normals are the grid's own (central
 * differences over the wrapped grid), the same ones the atlas packs.
 */
export function bakeCrests(data: Pick<TerrainData, 'resolution' | 'heights' | 'cell'>): CrestLevel[] {
  const row = data.resolution, n = row - 1, h = data.heights, cell = data.cell
  // Level -1: every cell, with its normal.
  let size = n
  let max = new Float32Array(n * n)
  let normal = new Float32Array(n * n * 3)
  for (let z = 0; z < n; z++) {
    const zm = z === 0 ? n - 1 : z - 1, zp = z === n - 1 ? 0 : z + 1
    for (let x = 0; x < n; x++) {
      const xm = x === 0 ? n - 1 : x - 1, xp = x === n - 1 ? 0 : x + 1
      const i = z * n + x
      max[i] = h[z * row + x]
      const nx = h[z * row + xm] - h[z * row + xp], nz = h[zm * row + x] - h[zp * row + x], ny = 2 * cell
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz)
      normal[i * 3] = nx * inv; normal[i * 3 + 1] = ny * inv; normal[i * 3 + 2] = nz * inv
    }
  }
  const levels: CrestLevel[] = []
  let span = 1
  while (size > 1) {
    const next = size >> 1
    const nMax = new Float32Array(next * next), nNormal = new Float32Array(next * next * 3)
    for (let z = 0; z < next; z++) {
      for (let x = 0; x < next; x++) {
        const a = 2 * z * size + 2 * x, b = a + 1, c = a + size, d = c + 1
        const o = z * next + x
        nMax[o] = Math.max(max[a], max[b], max[c], max[d])
        for (let k = 0; k < 3; k++) nNormal[o * 3 + k] = 0.25 * (normal[a * 3 + k] + normal[b * 3 + k] + normal[c * 3 + k] + normal[d * 3 + k])
      }
    }
    size = next; span *= 2; max = nMax; normal = nNormal
    levels.push({ size, span, max, normal })
  }
  return levels
}

/** The chain as a half float RGBA texture with its own mips: (max height, mean normal xyz). */
export function crestTexture(levels: CrestLevel[], into?: T.DataTexture): T.DataTexture {
  const mipmaps = levels.map(level => {
    const out = new Uint16Array(level.size * level.size * 4)
    for (let i = 0; i < level.size * level.size; i++) {
      out[i * 4] = T.DataUtils.toHalfFloat(level.max[i])
      out[i * 4 + 1] = T.DataUtils.toHalfFloat(level.normal[i * 3])
      out[i * 4 + 2] = T.DataUtils.toHalfFloat(level.normal[i * 3 + 1])
      out[i * 4 + 3] = T.DataUtils.toHalfFloat(level.normal[i * 3 + 2])
    }
    return { data: out, width: level.size, height: level.size }
  })
  const tex = into ?? new T.DataTexture(new Uint16Array(4), 1, 1, T.RGBAFormat, T.HalfFloatType)
  if (mipmaps.length) {
    tex.image = { data: mipmaps[0].data, width: mipmaps[0].width, height: mipmaps[0].height }
    tex.mipmaps = mipmaps as unknown as T.DataTexture['mipmaps']
  }
  tex.generateMipmaps = false
  tex.wrapS = tex.wrapT = T.RepeatWrapping
  tex.magFilter = T.LinearFilter
  tex.minFilter = T.LinearMipmapLinearFilter
  tex.needsUpdate = true
  return tex
}

/**
 * How far the drawn ground can stand above the collider at a ring of `step` metres: the largest
 * crest-over-point gap at that ring's level over the whole world, metres. 0 for rings at or finer
 * than the cell. For reports and tests.
 */
export function crestGap(data: Pick<TerrainData, 'resolution' | 'heights' | 'cell'>, levels: CrestLevel[], step: number): number {
  const k = Math.round(Math.log2(step / data.cell)) - 1
  if (k < 0) return 0
  const level = levels[Math.min(k, levels.length - 1)]
  const row = data.resolution, n = row - 1
  let worst = 0
  for (let z = 0; z < n; z += level.span) {
    for (let x = 0; x < n; x += level.span) {
      const crest = level.max[Math.floor(z / level.span) * level.size + Math.floor(x / level.span)]
      const gap = crest - data.heights[z * row + x]
      if (gap > worst) worst = gap
    }
  }
  return worst
}
