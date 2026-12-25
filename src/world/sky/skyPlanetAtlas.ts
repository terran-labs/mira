/**
 * Lightweight 4x2 procedural planet texture atlas for in-game sky planets (#545).
 *
 * Packs up to MAX_CELESTIAL_BODIES (8) visible celestial worlds into a single 512x128 RGBA
 * DataTexture (128x64 equirectangular tile per slot) so AlienSkyMesh renders rotating textured
 * planets with sun-aligned day/night terminators and Obsidian night-side lava glow in ZERO extra
 * draw calls. Active on High / Cinematic / Ultra (qualityLevel >= 3); Minimal/Low/Medium stay
 * on the fast analytic disc shader.
 */
import * as THREE from 'three/webgpu'
import { defineParam } from '../../../shared/params'
import { canonicalSeed } from '../../../shared/publicWorldIdentity'
import { longFrames } from '../../core/longFrames'
import { qualityLevel } from '../../core/quality'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { paintPlanetMap } from '../planetMap'
import { planetById } from '../planets'
import { MAX_CELESTIAL_BODIES } from './ephemeris'

export const SKY_ATLAS_COLS = 4
export const SKY_ATLAS_ROWS = 2
export const SKY_TILE_W = 128
export const SKY_TILE_H = 64
export const SKY_ATLAS_W = SKY_ATLAS_COLS * SKY_TILE_W
export const SKY_ATLAS_H = SKY_ATLAS_ROWS * SKY_TILE_H
const SKY_TILE_TERRAIN_RES = 65

/** High+ rotating textured sky planets toggle (default: 1, client-scoped). */
export const skyTexturedPlanets = defineParam({
  id: 'sky.texturedPlanets',
  label: 'Textured rotating sky planets (High+)',
  group: 'Sky',
  scope: 'client',
  default: 1,
  min: 0,
  max: 1,
  step: 1,
})

/** True when quality tier is High / Cinematic / Ultra (>= 3) and the setting is enabled. */
export function skyTexturedPlanetsActive(
  quality = Number(qualityLevel.value),
  setting = Number(skyTexturedPlanets.value),
): boolean {
  return quality >= 3 && setting > 0.5
}

export interface SkyBodyStyle {
  /** Analytic disc biome style fallback: 0 default/lunar, 1 alpine snowy, 2 archipelago turquoise, 3 volcanic/obsidian lava, 4 ice, 5 arid. */
  readonly style: number
  /** Night-side emissive lava glow multiplier (0 on cool worlds, > 0 on Obsidian/Volcanic). */
  readonly nightGlow: number
}

/** Deterministic base seed per recipe id so sky planets match the lobby's procedural character. */
function seedForRecipe(baseId: string): number {
  let h = 2166136261
  for (let i = 0; i < baseId.length; i++) h = Math.imul(h ^ baseId.charCodeAt(i), 16777619)
  return ((h >>> 0) % 900000) + 1000
}

/** Style and night-side lava glow metadata for any celestial body id. */
export function skyBodyStyleForId(id: string | undefined): SkyBodyStyle {
  if (!id || id.includes(':')) return { style: 0, nightGlow: 0 }
  const base = id.split('~')[0]
  if (base === 'alpine') return { style: 1, nightGlow: 0 }
  if (base === 'archipelago') return { style: 2, nightGlow: 0 }
  if (base === 'obsidian') return { style: 3, nightGlow: 0.95 }
  if (base === 'volcanic') return { style: 3, nightGlow: 0.72 }
  if (base === 'ice') return { style: 4, nightGlow: 0 }
  if (base === 'desert' || base === 'badlands' || base === 'ares') return { style: 5, nightGlow: 0 }
  return { style: 0, nightGlow: 0 }
}

/** Paint a 128x64 equirectangular RGBA tile whose alpha holds night-side lava seam glow (0..255). */
export function buildSkyPlanetTile(baseId: string): Uint8Array | null {
  const recipe = planetById(baseId)
  if (!recipe) return null
  // The visible Glacial is the canonical world, so show the same glacier fields as its lobby globe.
  const seed = recipe.id === 'ice' ? canonicalSeed(recipe.id) : seedForRecipe(recipe.id)
  const map = paintPlanetMap(recipe.id, seed, SKY_TILE_W, SKY_TILE_H, {}, SKY_TILE_TERRAIN_RES)
  const out = new Uint8Array(SKY_TILE_W * SKY_TILE_H * 4)
  const src = map.data
  const isLava = recipe.values['world.seaKind'] === 0
  for (let i = 0; i < src.length; i += 4) {
    const r = src[i], g = src[i + 1], b = src[i + 2]
    out[i] = r
    out[i + 1] = g
    out[i + 2] = b
    if (isLava) {
      // Bright orange/white molten lava fissures glow faintly on the planet's dark hemisphere.
      const hot = Math.max(0, Math.min(1, (r - b - 45) / 145)) * Math.max(0, Math.min(1, (r - 60) / 140))
      out[i + 3] = Math.round(hot * 255)
    } else {
      out[i + 3] = 0
    }
  }
  return out
}

const MAX_SKY_TILE_CACHE = 32
const tileCache = new Map<string, Uint8Array | null>()

export class SkyPlanetAtlas {
  readonly data = new Uint8Array(SKY_ATLAS_W * SKY_ATLAS_H * 4)
  readonly texture: THREE.DataTexture
  private readonly slotIds: (string | null)[] = new Array(MAX_CELESTIAL_BODIES).fill(null)

  constructor() {
    this.texture = new THREE.DataTexture(this.data, SKY_ATLAS_W, SKY_ATLAS_H, THREE.RGBAFormat)
    this.texture.minFilter = THREE.LinearFilter
    this.texture.magFilter = THREE.LinearFilter
    this.texture.wrapS = THREE.ClampToEdgeWrapping
    this.texture.wrapT = THREE.ClampToEdgeWrapping
    this.texture.colorSpace = THREE.SRGBColorSpace
    this.texture.generateMipmaps = false
    this.texture.needsUpdate = true
  }

  /**
   * Ensure visible celestial body ids are packed into their matching atlas slots.
   * Paints at most `maxNewPerCall` uncached planet tiles per frame so entering a world never hitches.
   * Returns the atlas slot index (`0..7`) or `-1` if analytic fallback should be used.
   */
  syncSlot(slotIndex: number, id: string | undefined, active: boolean, budget: { remaining: number }): number {
    if (!active || slotIndex < 0 || slotIndex >= MAX_CELESTIAL_BODIES || !id || id.includes(':')) {
      return -1
    }
    const base = id.split('~')[0]
    if (this.slotIds[slotIndex] === base) return slotIndex

    let tile = tileCache.get(base)
    if (tile === undefined) {
      if (budget.remaining <= 0) return -1
      budget.remaining--
      const start = longFrames.start()
      tile = buildSkyPlanetTile(base)
      if (longFrames.tracing) longFrames.end('sky.planetTile', start)
      if (tileCache.size >= MAX_SKY_TILE_CACHE) {
        const oldest = tileCache.keys().next().value
        if (oldest !== undefined) tileCache.delete(oldest)
      }
      tileCache.set(base, tile)
    }
    if (!tile) return -1

    this.blitTile(slotIndex, tile)
    this.slotIds[slotIndex] = base
    this.texture.needsUpdate = true
    return slotIndex
  }

  private blitTile(slotIndex: number, tile: Uint8Array): void {
    const col = slotIndex % SKY_ATLAS_COLS
    const row = Math.floor(slotIndex / SKY_ATLAS_COLS)
    const dstX = col * SKY_TILE_W
    const dstY = row * SKY_TILE_H
    const rowBytes = SKY_TILE_W * 4
    const atlasStride = SKY_ATLAS_W * 4
    for (let y = 0; y < SKY_TILE_H; y++) {
      const srcOff = y * rowBytes
      const dstOff = (dstY + y) * atlasStride + dstX * 4
      this.data.set(tile.subarray(srcOff, srcOff + rowBytes), dstOff)
    }
  }

  dispose(): void {
    deferTextureDispose(this.texture)
  }
}
