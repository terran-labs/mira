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
import { qualityLevel, resolvedQualityProfile } from '../../core/quality'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { paintPlanetMap } from '../planetMap'
import { type PlanetRecipe, lobbyOrbitPlanets, planetById } from '../planets'
import { WORKER_TIMEOUT_MS, type TerrainWorkerLike } from '../terrain/terrainWorkerClient'
import { MAX_CELESTIAL_BODIES } from './ephemeris'

export const SKY_ATLAS_COLS = 4
export const SKY_ATLAS_ROWS = 2
export const SKY_TILE_W = 128
export const SKY_TILE_H = 64
export const SKY_ATLAS_W = SKY_ATLAS_COLS * SKY_TILE_W
export const SKY_ATLAS_H = SKY_ATLAS_ROWS * SKY_TILE_H
const SKY_TILE_TERRAIN_RES = 65
/** How long a cover waits for maps the worker still owes (`SkyPlanetAtlas.whole`). */
const COVER_WAIT_MS = 2000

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

/** Whether planets are drawn with their maps now. A phone draws them plain up to High. */
export function skyPlanetMapsDrawn(): boolean {
  const leanMobile = resolvedQualityProfile() === 'mobile' && Math.round(qualityLevel.value) <= 3
  return !leanMobile && skyTexturedPlanetsActive()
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
  if (!id) return { style: 0, nightGlow: 0 }
  if (id.endsWith(':glacialMoon') || id.endsWith(':convergenceMoonlet')) return { style: 4, nightGlow: 0 }
  if (id.includes(':')) return { style: 0, nightGlow: 0 }
  const base = id.split('~')[0]
  if (base === 'alpine') return { style: 1, nightGlow: 0 }
  if (base === 'archipelago') return { style: 2, nightGlow: 0 }
  if (base === 'obsidian') return { style: 3, nightGlow: 0.95 }
  if (base === 'volcanic') return { style: 3, nightGlow: 0.72 }
  if (base === 'ice') return { style: 4, nightGlow: 0 }
  if (base === 'desert' || base === 'badlands' || base === 'ares') return { style: 5, nightGlow: 0 }
  return { style: 0, nightGlow: 0 }
}

/** The visible Glacial is the canonical world, so show the same glacier fields as its lobby globe. */
const seedOf = (recipe: PlanetRecipe) => recipe.id === 'ice' ? canonicalSeed(recipe.id) : seedForRecipe(recipe.id)

/** Paint a 128x64 equirectangular RGBA tile whose alpha holds night-side lava seam glow (0..255). */
export function buildSkyPlanetTile(baseId: string): Uint8Array | null {
  const recipe = planetById(baseId)
  return recipe ? tileOf(recipe, paintPlanetMap(recipe.id, seedOf(recipe), SKY_TILE_W, SKY_TILE_H, {}, SKY_TILE_TERRAIN_RES).data) : null
}

/** The tile of a painted map, whoever painted it. */
function tileOf(recipe: PlanetRecipe, src: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(SKY_TILE_W * SKY_TILE_H * 4)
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
function keepTile(base: string, tile: Uint8Array | null): void {
  if (tileCache.size >= MAX_SKY_TILE_CACHE) {
    const oldest = tileCache.keys().next().value
    if (oldest !== undefined) tileCache.delete(oldest)
  }
  tileCache.set(base, tile)
}

/**
 * Has the maps painted in the terrain worker. Each is a small world generated and drawn: 50 to 200 ms on a desktop, which was one
 * long frame for every planet a new sky brought (#993). One is asked for at a time, so a ground asked for meanwhile waits behind
 * one at most. A worker that fails or falls silent is not asked again: the maps are then painted in the frame, as without one.
 */
class TileWorker {
  private making = false
  private lost: TerrainWorkerLike | null = null
  private forget = () => {}
  constructor(private readonly worker: () => TerrainWorkerLike | null) {}

  /** True if the map is being painted, or will be when the one before it is there. False: it has to be painted here. */
  ask(base: string): boolean {
    const worker = this.worker(), recipe = planetById(base)
    if (!worker || worker === this.lost || !recipe) return false
    if (!this.making) this.paint(worker, base, recipe)
    return true
  }

  private paint(worker: TerrainWorkerLike, base: string, recipe: PlanetRecipe): void {
    const key = `sky:${base}`
    let timer: ReturnType<typeof setTimeout> | undefined
    this.making = true
    this.forget = () => {
      clearTimeout(timer)
      worker.removeEventListener('message', onMessage); worker.removeEventListener('error', fail); worker.removeEventListener('messageerror', fail)
      this.making = false
    }
    const fail = () => { this.forget(); this.lost = worker }
    // Any word from it starts the wait again: it may be at work on a ground first.
    const wait = () => { clearTimeout(timer); timer = setTimeout(fail, WORKER_TIMEOUT_MS) }
    const onMessage = (event: Event) => {
      const reply = (event as MessageEvent<{ key?: string; data?: Uint8ClampedArray } | null>).data
      if (reply?.key !== key) { wait(); return }
      if (!reply.data) { fail(); return }
      this.forget()
      keepTile(base, tileOf(recipe, reply.data))
    }
    worker.addEventListener('message', onMessage); worker.addEventListener('error', fail); worker.addEventListener('messageerror', fail)
    wait()
    try {
      // Nobody lands on a planet in the sky. Without a `site` the worker would generate its whole world to look for one (#1477).
      worker.postMessage({ kind: 'planetMap', key, id: recipe.id, seed: seedOf(recipe), width: SKY_TILE_W, height: SKY_TILE_H, resolution: SKY_TILE_TERRAIN_RES, site: [0, 0, 0] })
    } catch { fail() }
  }

  dispose(): void { this.forget() }
}

/** Every planet a sky of the lobby's system can hold: Mars is in it whether the lobby offers it or not (Galaxy.surfaceBodies). */
const systemPlanets = (): string[] => [...new Set([...lobbyOrbitPlanets().map(planet => planet.id), 'ares'])]

/** The maps of the sky over the player, for a second view of the same planets: the opening of a world arch (#993). */
let overPlayer: SkyPlanetAtlas | null = null
export const skyPlanetMaps = (): SkyPlanetAtlas | null => overPlayer
export function lendPlanetMaps(atlas: SkyPlanetAtlas): void { overPlayer = atlas }

export class SkyPlanetAtlas {
  readonly data = new Uint8Array(SKY_ATLAS_W * SKY_ATLAS_H * 4)
  readonly texture: THREE.DataTexture
  private readonly slotIds: (string | null)[] = new Array(MAX_CELESTIAL_BODIES).fill(null)
  /** The frame each slot was last asked for in, by this sky or by a guest. */
  private readonly askedIn: number[] = new Array(MAX_CELESTIAL_BODIES).fill(-Infinity)
  private frame = 0
  /** Gives the worker that paints the maps (Terrain.terrainWorker), or null where there is none. */
  worker: () => TerrainWorkerLike | null = () => null
  private readonly painter = new TileWorker(() => this.worker())
  /** Since the last `paintAhead`: a planet was drawn, and those met without their map. */
  private shown = false
  private met: string[] = []
  /** The planets the last frame drew without their map. */
  private plain: string[] = []
  /** The system's planets whose maps are still to be painted ahead; made on first use. */
  private toCome?: string[]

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
   * Ensure visible celestial body ids are packed into their matching atlas slots. A map that is not there yet is painted in the
   * terrain worker, or without one here, at most `budget.remaining` a frame.
   * Returns the atlas slot index (`0..7`) or `-1` if analytic fallback should be used.
   */
  syncSlot(slotIndex: number, id: string | undefined, active: boolean, budget: { remaining: number }): number {
    if (!active || slotIndex < 0 || slotIndex >= MAX_CELESTIAL_BODIES || !id || id.includes(':')) {
      return -1
    }
    const base = id.split('~')[0]
    this.shown = true
    this.askedIn[slotIndex] = this.frame
    if (this.slotIds[slotIndex] === base) return slotIndex

    let tile = tileCache.get(base)
    if (tile === undefined) {
      this.met.push(base)
      if (this.painter.ask(base) || budget.remaining <= 0) return -1
      budget.remaining--
      const start = longFrames.start()
      tile = buildSkyPlanetTile(base)
      if (longFrames.tracing) longFrames.end('sky.planetTile', start)
      keepTile(base, tile)
    }
    if (!tile) return -1

    this.put(slotIndex, base, tile)
    return slotIndex
  }

  /**
   * The slot with a planet's map for a second view (`skyPlanetMaps`), or -1: that view draws it plain until it is painted.
   * One map serves both. A planet this sky has not got goes into a slot nobody has asked for since the last frame, and nothing is painted for it here.
   */
  guestSlot(id: string | undefined, active: boolean): number {
    if (!active || !id || id.includes(':')) return -1
    const base = id.split('~')[0]
    let slot = this.slotIds.indexOf(base)
    if (slot < 0) {
      const tile = tileCache.get(base)
      if (!tile) return -1
      slot = this.askedIn.findIndex(frame => frame < this.frame - 1)
      if (slot < 0) return -1
      this.put(slot, base, tile)
    }
    this.askedIn[slot] = this.frame
    return slot
  }

  private put(slot: number, base: string, tile: Uint8Array): void {
    this.blitTile(slot, tile)
    this.slotIds[slot] = base
    this.texture.needsUpdate = true
  }

  /**
   * Once a frame, after the slots. With every map of this sky there, the worker paints the other planets of the system, so whichever
   * world comes next has its sky's maps before it is asked for. Without a worker nothing is painted ahead.
   */
  paintAhead(): void {
    this.frame++
    const shown = this.shown
    this.shown = false
    if (this.met.length || this.plain.length) { this.plain = this.met; this.met = [] }
    if (!shown || this.plain.length) return
    this.toCome ??= systemPlanets()
    while (this.toCome.length && tileCache.has(this.toCome[0])) this.toCome.shift()
    if (this.toCome.length) this.painter.ask(this.toCome[0])
  }

  /**
   * For a cover about to lift: comes back when every planet of this sky has its map. What the worker still owes after
   * COVER_WAIT_MS is painted here, out of sight, one a turn.
   */
  async whole(turn: () => Promise<void>): Promise<void> {
    const until = performance.now() + COVER_WAIT_MS, owed = () => this.plain.find(base => !tileCache.has(base))
    for (let base = owed(); base; base = owed()) {
      if (performance.now() >= until || !this.painter.ask(base)) keepTile(base, buildSkyPlanetTile(base))
      await turn()
    }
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
    if (overPlayer === this) overPlayer = null
    this.painter.dispose()
    deferTextureDispose(this.texture)
  }
}
