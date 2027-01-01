import * as THREE from 'three/webgpu'
import { bedLies, bedZones } from '../water/sediment'
import { GRUS, HIGH_ROCK, PBR_ROCK, TALUS } from './rockCover'
import { deferTextureDispose, stampSwappableTexture } from '../../core/textureLifecycle'
import {
  Fn, If, Loop, cameraPosition, color, cos, dot, float, floor, int, inverseSqrt, max, min, mix, pow, renderGroup, select, sin, smoothstep, step, texture, uniform, vec2, vec3, vec4,
} from 'three/tsl'
import { defineParam, params } from '../../../shared/params'
import { onFieldSwitches } from '../../core/fieldSwitches'
import { flashSwitches } from '../../core/flashSwitches'
import { resolvedQualityProfile } from '../../core/quality'
import { setGroundReport } from '../../core/groundReport'
import { grantedSampledTextures, lavaPackTextures } from '../../core/textureBudget'
import type { GroundNode } from './material'
import { shadeAt } from './seamShift'
import { gravelShare, mouthGravel } from './caves/mouthGround'
import { rockSnowColour, rockSnowCover } from './alpineRockSnow'
import { fastNoise3 } from '../../core/shaderF16'
import { createPackResidency } from './pbrPackResidency'
import type { TranscodedTerrainPack } from './pbrTerrainPackLoad'
import { TERRAIN_PBR_PACKS, type TerrainPbrPackId } from './pbrTerrainPackRegistry'

export {
  TERRAIN_PBR_PACKS, terrainPbrPackFor,
  type TerrainPbrPackId, type TerrainPbrPackSpec,
} from './pbrTerrainPackRegistry'

/**
 * Biome KTX2 PBR terrain pack switch (#762).
 * Defaults to 1 (identical on beta and production for #680 channel parity).
 * Setting 0 or passing ?pbrRocks=0 restores the procedural terrain and boulder shaders live
 * with zero texture fetches.
 */
export const terrainPbrRocks = defineParam({
  group: 'Terrain',
  scope: 'client',
  id: 'terrain.pbrRocks',
  label: 'Biome PBR terrain packs (0 procedural, 1 KTX2 PBR)',
  default: 1,
  min: 0,
  max: 1,
  step: 1,
})

/**
 * Where the turf's photographed grain gives way to the meadow's own broad colour (#1035).
 * The owner, 24 December 2026: "This texture also has obvious repeating patterns visible from a
 * distance." The turf picture repeats every 7 m and its light and dark is stretched about four
 * times to colour the meadow, so a far slope showed a grid of pale and dark squares. From this
 * distance the picture is read more and more blurred (wider sampling gradients, so a smaller mip
 * and no extra read) until, by `terrain.turfGrainFar`, every pixel takes the picture's mean and
 * the slope is coloured by the world-space fields alone (sun, hollows, broad and mid patches),
 * which do not repeat. 0 for the far distance turns it off.
 */
export const terrainTurfGrainNear = defineParam({
  group: 'Terrain', scope: 'client', id: 'terrain.turfGrainNear',
  label: 'Meadow ground: metres to where the turf grain starts to blur', default: 30, min: 0, max: 400, step: 5,
})
export const terrainTurfGrainFar = defineParam({
  group: 'Terrain', scope: 'client', id: 'terrain.turfGrainFar',
  label: 'Meadow ground: metres to where no turf grain is left (0 keeps it at any distance)', default: 200, min: 0, max: 1200, step: 10,
})
/** Sampling gradients are widened by up to this at the far distance: about seven mip levels, past one whole tile a pixel. */
const TURF_FAR_SPREAD = 128
const turfGrain = new THREE.Vector2()
const turfGrainU: GroundNode = uniform(turfGrain).setGroup(renderGroup).onRenderUpdate(() => {
  const far = terrainTurfGrainFar.value
  // (near, 1 / span); a zero span leaves the blur at 0 everywhere.
  const near = Math.max(0, Math.min(terrainTurfGrainNear.value, far - 1))
  return turfGrain.set(near, far > 0 ? 1 / Math.max(1, far - near) : 0)
})

/**
 * How many samples one read of a ground pack may take where the ground is seen at a low angle (#926).
 * 0 follows the device: 8 on desktops, 2 on phones, 4 for Alpine's granite there. Beside 4, a phone's beach at 2
 * is a little softer far off and the same near by. A change shows at once and builds no shader.
 */
export const packAnisotropy = defineParam({
  group: 'Graphics',
  scope: 'client',
  id: 'gfx.packAnisotropy',
  label: 'Ground photographs: samples at a low angle (0 by device)',
  default: 0,
  min: 0,
  max: 16,
  step: 1,
})
const packSamples = (packId: TerrainPbrPackId, tier: 'mobile' | 'desktop'): number =>
  packAnisotropy.value >= 1 ? Math.round(packAnisotropy.value)
    : tier === 'desktop' ? 8 : TERRAIN_PBR_PACKS[packId].ground.kind === 'layered' ? 2 : 4

// The registry of packs and the worlds they belong to is data in pbrTerrainPackRegistry.ts (#926).
// Alpine's names for the four roles every pack fills (wall rock, loose rock, shore or bed,
// ground cover): layers 0..3 albedo, 4..7 normal and roughness.
const LAYER_CLIFF_ALBEDO = 0
const LAYER_BOULDER_ALBEDO = 1
const LAYER_COBBLE_ALBEDO = 2
const LAYER_TURF_ALBEDO = 3
const LAYER_CLIFF_NORM = 4
const LAYER_BOULDER_NORM = 5
const LAYER_COBBLE_NORM = 6
const LAYER_TURF_NORM = 7

/** The stand-in's meadow, sRGB: as bright on average as the photographed turf (`TURF_MEAN_LUMA`), so grass is the same green while the file is on its way. */
export const STAND_IN_TURF = [92, 107, 63] as const

const standInAlbedo = [[164, 162, 158], [136, 134, 128], [82, 82, 74], STAND_IN_TURF] as const
const standInLinear = standInAlbedo.map(([r, g, b]) => vec3((r / 255) ** 2.2, (g / 255) ** 2.2, (b / 255) ** 2.2))

function createPlaceholderPack(): THREE.DataArrayTexture {
  const size = 4
  const layers = 8
  const data = new Uint8Array(size * size * layers * 4)
  // Neutral sRGB fallback tones for layers 0..3; flat tangent normal + matte roughness for layers 4..7.
  const fills: readonly [number, number, number, number][] = [
    ...standInAlbedo.map(([r, g, b]): [number, number, number, number] => [r, g, b, 255]),
    [128, 128, 224, 255],
    [128, 128, 226, 255],
    [128, 128, 180, 255],
    [128, 128, 236, 255],
  ]
  for (let l = 0; l < layers; l++) {
    const [r, g, b, a] = fills[l]
    const base = l * size * size * 4
    for (let i = 0; i < size * size; i++) {
      const o = base + i * 4
      data[o] = r
      data[o + 1] = g
      data[o + 2] = b
      data[o + 3] = a
    }
  }
  const tex = new THREE.DataArrayTexture(data, size, size, layers)
  tex.name = 'Ground photographs (not here yet)'
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.anisotropy = 8
  tex.generateMipmaps = true
  tex.colorSpace = THREE.NoColorSpace
  tex.needsUpdate = true
  return tex
}

export interface TerrainPbrPackStats {
  packId: TerrainPbrPackId
  tier: 'mobile' | 'desktop'
  url: string
  ready: boolean
  failed: boolean
  fetchMs: number
  transcodeMs: number
  totalMs: number
  wireBytes: number
  width: number
  height: number
  layers: number
  levels: number
  format: number
  anisotropy: number
  arrivedMs?: number
  error?: string
}

interface PackRuntime {
  readonly node: GroundNode
  readonly loadedU: GroundNode
  fadeStart: number | null
  /** The bound file remains usable while a different profile loads. */
  loaded: TerrainPbrPackStats | null
  stats: TerrainPbrPackStats | null
}

const FADE_MS = 1500
const placeholderPack = createPlaceholderPack()
const runtimes = new Map<TerrainPbrPackId, PackRuntime>()
/**
 * One pack in graphics memory at a time (#926): entering a world releases every other world's
 * pack, and a download that lands after the player has left is disposed instead of installed.
 */
const residency = createPackResidency<TerrainPbrPackId, THREE.CompressedArrayTexture>({
  discard: tex => { deferTextureDispose(tex) },
  released: (packId) => {
    const rt = runtimes.get(packId)
    if (!rt) return
    rt.loaded = null
    rt.node.value = placeholderPack
    rt.loadedU.value = 0
    if (rt.stats) rt.stats.ready = false
    rt.fadeStart = null
    rt.stats = null
  },
})
const pendingPackIds = new Set<TerrainPbrPackId>()
const stateListeners = new Set<() => void>()
let activeRenderer: THREE.WebGPURenderer | null = null
let rendererAttached!: (renderer: THREE.WebGPURenderer) => void
/** A pack's file may be fetched before there is a renderer to unpack it for. */
const firstRenderer = new Promise<THREE.WebGPURenderer>(resolve => { rendererAttached = resolve })

function runtimeFor(packId: TerrainPbrPackId): PackRuntime {
  const existing = runtimes.get(packId)
  if (existing) return existing
  const rt: PackRuntime = {
    node: texture(placeholderPack),
    loadedU: uniform(0).setGroup(renderGroup).onRenderUpdate(() => {
      if (rt.fadeStart === null) return
      const weight = Math.min(1, (performance.now() - rt.fadeStart) / FADE_MS)
      if (weight === 1) rt.fadeStart = null
      return weight
    }),
    fadeStart: null,
    loaded: null,
    stats: null,
  }
  runtimes.set(packId, rt)
  return rt
}

function notifyStateChange(): void {
  if (!pbrRocksActive()) dropPackFile()
  for (const fn of stateListeners) fn()
}

// Re-notify subscribers whenever ?pbrRocks=0 or terrain.pbrRocks flips live.
onFieldSwitches(() => { notifyStateChange() })
params.onChange((id) => {
  if (id === terrainPbrRocks.def.id) notifyStateChange()
  if (id === packAnisotropy.def.id) refilterPacks()
})

/** Give the pack in memory the filtering now asked for. three.js renews a sampler only with its texture, so the pack is uploaded again. */
function refilterPacks(): void {
  for (const [packId, { node, loaded }] of runtimes) {
    if (!loaded || loaded.anisotropy === packSamples(packId, loaded.tier)) continue
    node.value.anisotropy = loaded.anisotropy = packSamples(packId, loaded.tier)
    stampSwappableTexture(node.value)
  }
}

/** A download never changes the shader or the rock mask used to place plants and trails. */
export function pbrRocksActive(_packId: TerrainPbrPackId = 'alpine'): boolean {
  return !flashSwitches.pbrRocks0 && terrainPbrRocks.value > 0.5
}

/** Latest fetch/transcode telemetry for `packId`, or null if never requested. */
export function terrainPbrStats(packId: TerrainPbrPackId = 'alpine'): TerrainPbrPackStats | null {
  return runtimeFor(packId).stats
}

/** Subscribe to a live change of the pack switch. */
export function onTerrainPbrStateChange(listener: () => void): () => void {
  stateListeners.add(listener)
  return () => { stateListeners.delete(listener) }
}

/**
 * World entry (#926): `packId` is the entered world's ground pack, or null for a world that has
 * none. Every other pack leaves graphics memory, and the world's own pack is fetched when it is
 * enabled. Called by the ground material on every world it is given (material.ts setLook).
 * `withheld` is a pack the world owns and this device has no texture to spare for; it is only reported.
 */
export function setResidentTerrainPbrPack(packId: TerrainPbrPackId | null, withheld: TerrainPbrPackId | null = null): void {
  entered = { packId, withheld }
  if (coming?.job && coming.packId !== packId) dropPackFile()
  residency.enter(packId)
  for (const queued of [...pendingPackIds]) if (queued !== packId) pendingPackIds.delete(queued)
  if (packId && pbrRocksActive()) void ensureTerrainPbrPackLoaded(packId)
}

/**
 * The game builds a world behind the lobby before anyone has chosen one (main.ts). Its pack is over a
 * megabyte and the player may well pick another world, so it is held until an entry begins.
 */
export function holdTerrainPbrPacks(): void {
  dropPackFile()
  residency.hold()
}

interface PackFile {
  readonly packId: TerrainPbrPackId
  readonly tier: 'mobile' | 'desktop'
  readonly abort: AbortController
  readonly file: Promise<TranscodedTerrainPack>
  readonly started: number
  /** One consumer takes ownership of a prefetched texture, including disposal. */
  job?: Promise<void>
}
/** The one pack file on its way. Asking for another world's ends it. */
let coming: PackFile | null = null

const packTier = (): 'mobile' | 'desktop' => (resolvedQualityProfile() === 'mobile' ? 'mobile' : 'desktop')

function dropPackFile(): void {
  if (!coming) return
  coming.abort.abort()
  if (!coming.job) void coming.file.then(res => res.texture.dispose(), () => {})
  coming = null
}

const RETRY_MS = [2000, 5000, 15000, 30000]

function packFile(packId: TerrainPbrPackId, tier: 'mobile' | 'desktop', priority: RequestPriority = 'auto'): PackFile {
  if (coming?.packId === packId && coming.tier === tier) return coming
  dropPackFile()
  const started = performance.now()
  const abort = new AbortController()
  const { signal } = abort
  const renderer = activeRenderer ?? firstRenderer
  const file = (async () => {
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted()
      try {
        const { fetchAndTranscodeTerrainPack } = await import('./pbrTerrainPackLoad')
        return await fetchAndTranscodeTerrainPack(packId, tier, renderer, signal, priority)
      } catch (err) {
        if (signal.aborted || attempt === RETRY_MS.length) throw err
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, RETRY_MS[attempt])
          signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
        })
      }
    }
  })()
  // A prefetch may fail before the world has asked for it.
  file.catch(() => {})
  return (coming = { packId, tier, abort, file, started })
}

/**
 * A player is entering a world whose ground wears `packId` (null for none), and that world may still be
 * being built: fetch and unpack its file alongside. It stays out of graphics memory, and off the
 * ground of the world being left, until the new ground asks for it. A page that goes straight into its
 * world asks at `low` priority, before the engine and the renderer have come.
 */
export function fetchTerrainPbrPackAhead(packId: TerrainPbrPackId | null, priority: RequestPriority = 'auto'): void {
  if (coming && coming.packId !== packId) dropPackFile()
  if (!packId || !pbrRocksActive()) return
  const rt = runtimeFor(packId)
  if (rt.stats?.failed) rt.stats = rt.loaded // A new visit gets a fresh set of attempts.
  if (packId === residency.resident()) void openTerrainPbrPacks()
  else if (typeof window !== 'undefined') packFile(packId, packTier(), priority)
}

/** A player is entering the world as it is now built: fetch its pack, if it is not here already. */
function openTerrainPbrPacks(): Promise<void> {
  const packId = residency.open()
  return packId && pbrRocksActive() ? ensureTerrainPbrPackLoaded(packId) : Promise.resolve()
}

/** The cover waits at most a second. Files still on the way fade in on the same shader. */
const ENTRY_WAIT_MS = 1000
export async function terrainPbrPackForEntry(): Promise<void> {
  const loading = openTerrainPbrPacks()
  const packId = residency.resident()
  if (coming && coming.packId !== packId) dropPackFile()
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([loading, new Promise<void>(resolve => { timer = setTimeout(resolve, ENTRY_WAIT_MS) })])
  clearTimeout(timer)
  if (!packId || packId !== residency.resident()) return
  const rt = runtimeFor(packId)
  if (rt.loaded) {
    rt.fadeStart = null
    rt.loadedU.value = 1
  }
}

let entered: { packId: TerrainPbrPackId | null; withheld: TerrainPbrPackId | null } | null = null

/** Which ground the entered world is wearing and why, for the copied Diagnostics report. */
setGroundReport(() => {
  const granted = `${grantedSampledTextures()} textures per shader granted`
  if (!entered) return 'no world built yet'
  const { packId, withheld } = entered
  if (withheld) return `generated; the ${withheld} photographs need ${lavaPackTextures()} textures per shader and this device granted ${grantedSampledTextures()}, so they were not downloaded`
  if (!packId) return `generated; this world has no photographs; ${granted}`
  const { stats, loaded } = runtimeFor(packId)
  if (flashSwitches.pbrRocks0 || terrainPbrRocks.value <= 0.5) return `generated; the ${packId} photographs are switched off; ${granted}`
  const fallback = loaded ? `${loaded.tier} photographs`
    : TERRAIN_PBR_PACKS[packId].ground.kind === 'granite' ? 'stand-in colours' : 'generated ground'
  if (stats?.failed) return `${fallback}, ${packId} photographs failed (${stats.error}); ${granted}`
  if (!stats?.ready) return `${fallback}, ${packId} photographs still coming; ${granted}`
  return `${packId} photographs, arrived ${((stats.arrivedMs ?? 0) / 1000).toFixed(1)} s after the start, ${stats.tier} file, ${(stats.wireBytes / 1024).toFixed(0)} KiB; ${granted}`
})

/** The pack the entered world holds in graphics memory, or null. */
export function residentTerrainPbrPack(): TerrainPbrPackId | null {
  return residency.resident()
}

/** Weight of the photographs, from 0 on the stand-in to 1 after the fade. */
export function terrainPbrPackReady(packId: TerrainPbrPackId): GroundNode {
  return runtimeFor(packId).loadedU
}

/** The one sampled 8-layer binding of `packId`: a 4x4 stand-in until its pack is resident. */
export function terrainPbrPackNode(packId: TerrainPbrPackId): GroundNode {
  return runtimeFor(packId).node
}

/**
 * Register the active renderer so KTX2Loader can detect native BC7/ASTC/ETC2 hardware support.
 * Never starts a download on its own; only drains packs already requested by an entered biome.
 */
export function attachTerrainPbrRenderer(renderer: THREE.WebGPURenderer | null | undefined): void {
  if (!renderer) return
  activeRenderer = renderer
  rendererAttached(renderer)
  if (pendingPackIds.size === 0) return
  const queued = [...pendingPackIds]
  pendingPackIds.clear()
  for (const packId of queued) {
    if (pbrRocksActive()) void ensureTerrainPbrPackLoaded(packId)
  }
}

/**
 * Lazy-load and transcode the 8-layer KTX2 PBR pack for `packId`.
 * Call ONLY when entering a biome that declares a pack (0 requests in lobby or non-PBR biomes).
 * Keep the same bindings on slow lines and after a failed download.
 */
export function ensureTerrainPbrPackLoaded(packId: TerrainPbrPackId = 'alpine'): Promise<void> {
  if (typeof window === 'undefined' || !pbrRocksActive()) return Promise.resolve()
  // A pack that is not the entered world's never loads, and none does in the lobby (#926).
  if (!residency.admits(packId)) return Promise.resolve()
  if (!activeRenderer) {
    pendingPackIds.add(packId)
    return Promise.resolve()
  }
  const rt = runtimeFor(packId)
  const tier = packTier()
  if (coming && coming.tier !== tier) dropPackFile()
  if (rt.loaded?.tier === tier) {
    rt.stats = rt.loaded
    ;(globalThis as Record<string, unknown>).__miraPbrRocksStats = rt.loaded
    return Promise.resolve()
  }
  if (rt.stats?.failed && rt.stats.tier === tier) return Promise.resolve()
  if (coming?.packId === packId && coming.job) return coming.job

  const ticket = residency.begin(packId)
  if (!ticket) return Promise.resolve()
  const stats: TerrainPbrPackStats = {
    packId,
    tier,
    url: '',
    ready: false,
    failed: false,
    fetchMs: 0,
    transcodeMs: 0,
    totalMs: 0,
    wireBytes: 0,
    width: 0,
    height: 0,
    layers: 0,
    levels: 0,
    format: 0,
    anisotropy: packSamples(packId, tier),
  }
  rt.stats = stats
  ;(globalThis as Record<string, unknown>).__miraPbrRocksStats = stats
  ;(globalThis as Record<string, unknown>).__miraTerrainPbrState = () => ({
    active: pbrRocksActive(packId),
    blend: rt.loadedU.value,
    stats: rt.stats,
  })

  const own = packFile(packId, tier)
  const job = (async () => {
    try {
      const res = await own.file
      const tex = res.texture
      if (coming !== own) {
        residency.abandon(ticket)
        tex.dispose()
        return
      }
      coming = null
      tex.anisotropy = stats.anisotropy = packSamples(packId, tier)
      stats.url = res.url
      stats.wireBytes = res.wireBytes
      stats.fetchMs = res.fetchMs
      stats.transcodeMs = res.transcodeMs
      stats.totalMs = res.totalMs
      stampSwappableTexture(tex)
      // The player left this world while the pack was on its way: residency has disposed it.
      if (!residency.settle(ticket, tex)) return
      if (!rt.loaded) rt.fadeStart = performance.now()
      rt.loaded = stats
      tex.name = `Ground photographs (${packId})`
      rt.node.value = tex
      stats.arrivedMs = performance.now() - own.started
      stats.width = tex.image?.width ?? 0
      stats.height = tex.image?.height ?? 0
      stats.layers = tex.image?.depth ?? 8
      stats.levels = tex.mipmaps?.length ?? 0
      stats.format = Number(tex.format)
      stats.ready = true
      console.info('[terrainPbr]', JSON.stringify(stats))
    } catch (err) {
      if (coming === own) coming = null
      const current = residency.current(ticket)
      residency.abandon(ticket)
      // Ended for another world's file, which is not a failure.
      if (own.abort.signal.aborted) return
      stats.failed = true
      stats.error = String(err)
      // A failure that lands after the player left must not undo the next visit's load.
      if (!current) return
      console.warn(`Mira terrain photographs failed for ${packId}:`, err)
    }
  })()
  own.job = job
  ;(globalThis as Record<string, unknown>).__miraPbrRocksPromise = job
  return job
}

export const sampleAlbedoGrad = (packNode: GroundNode, uv: GroundNode, dx: GroundNode, dy: GroundNode, layer: GroundNode) =>
  pow(max(packNode.sample(uv).depth(layer).grad(dx, dy).xyz, vec3(0.0001)), vec3(2.2))

/**
 * The same photographs at a fixed small mip: the tone of about half a metre of ground, not its grain.
 * For a reading at a point with no pixel to filter by, such as a plant's foot in the vertex stage
 * (#1067), where three's WGSL has no gradient sampling.
 */
const MEAN_MIP = 6
const sampleAlbedoMean: typeof sampleAlbedoGrad = (packNode, uv, _dx, _dy, layer) =>
  pow(max(packNode.sample(uv).depth(layer).level(float(MEAN_MIP)).xyz, vec3(0.0001)), vec3(2.2))

export const sampleNormRoughGrad = (packNode: GroundNode, uv: GroundNode, dx: GroundNode, dy: GroundNode, layer: GroundNode) =>
  packNode.sample(uv).depth(layer).grad(dx, dy).xyz

const sampleAlbedo2D = (packNode: GroundNode, uv: GroundNode, layer: GroundNode) =>
  pow(max(packNode.sample(uv).depth(layer).xyz, vec3(0.0001)), vec3(2.2))

const sampleNormRough2D = (packNode: GroundNode, uv: GroundNode, layer: GroundNode) =>
  packNode.sample(uv).depth(layer).xyz

export const triWeights = (n: GroundNode) => {
  const a = vec3(n).abs()
  const a2 = a.mul(a)
  const w2 = a2.mul(a2)
  return w2.div(max(w2.x.add(w2.y).add(w2.z), 1e-4))
}

/** Triplanar linear albedo with explicit gradients (legal inside WebGPU non-uniform control flow). */
const triAlbedoGradFn = (packNode: GroundNode, pos: GroundNode, dpx: GroundNode, dpy: GroundNode, w: GroundNode, role: number, sample = sampleAlbedoGrad) => {
  const layer = int(role)
  const p = vec3(pos), gx = vec3(dpx), gy = vec3(dpy)
  const x = sample(packNode, vec2(p.z, p.y), vec2(gx.z, gx.y), vec2(gy.z, gy.y), layer)
  const y = sample(packNode, vec2(p.x, p.z), vec2(gx.x, gx.z), vec2(gy.x, gy.z), layer)
  const z = sample(packNode, vec2(p.x, p.y), vec2(gx.x, gx.y), vec2(gy.x, gy.y), layer)
  return alpineColour(role, x.mul(w.x).add(y.mul(w.y)).add(z.mul(w.z)))
}

/** Pure-math triplanar tangent-normal combiner (zero textures/uniforms; shared across cliff octaves). */
const triCombineNormFn = Fn(([sx, sy, sz, n, w]: [GroundNode, GroundNode, GroundNode, GroundNode, GroundNode]) => {
  const nx = sx.xy.mul(2).sub(1)
  const ny = sy.xy.mul(2).sub(1)
  const nz = sz.xy.mul(2).sub(1)
  const signX = select(n.x.greaterThanEqual(0), float(1), float(-1))
  const signZ = select(n.z.greaterThanEqual(0), float(1), float(-1))
  const dx = vec3(0, nx.y, nx.x.mul(signX)).mul(w.x)
  const dy = vec3(ny.x, 0, ny.y).mul(w.y)
  const dz = vec3(nz.x.mul(signZ), nz.y, 0).mul(w.z)
  const rough = sx.z.mul(w.x).add(sy.z.mul(w.y)).add(sz.z.mul(w.z))
  return vec4(dx.add(dy).add(dz), rough)
}, { sx: 'vec3', sy: 'vec3', sz: 'vec3', n: 'vec3', w: 'vec3', return: 'vec4' })

/** Triplanar world-space normal perturbation (xyz) + roughness (w) with explicit gradients. */
const triNormalRoughGradFn = (packNode: GroundNode, pos: GroundNode, dpx: GroundNode, dpy: GroundNode, n: GroundNode, w: GroundNode, layer: GroundNode) => {
  const p = vec3(pos), gx = vec3(dpx), gy = vec3(dpy)
  const sx = sampleNormRoughGrad(packNode, vec2(p.z, p.y), vec2(gx.z, gx.y), vec2(gy.z, gy.y), layer)
  const sy = sampleNormRoughGrad(packNode, vec2(p.x, p.z), vec2(gx.x, gx.z), vec2(gy.x, gy.z), layer)
  const sz = sampleNormRoughGrad(packNode, vec2(p.x, p.y), vec2(gx.x, gx.y), vec2(gy.x, gy.y), layer)
  return triCombineNormFn(sx, sy, sz, vec3(n), vec3(w))
}

/** Triplanar linear albedo (uniform control flow, used by boulder materials). */
const triAlbedoFn = (packNode: GroundNode, pos: GroundNode, w: GroundNode, layer: GroundNode) => {
  const p = vec3(pos)
  const x = sampleAlbedo2D(packNode, vec2(p.z, p.y), layer)
  const y = sampleAlbedo2D(packNode, vec2(p.x, p.z), layer)
  const z = sampleAlbedo2D(packNode, vec2(p.x, p.y), layer)
  return x.mul(w.x).add(y.mul(w.y)).add(z.mul(w.z))
}

/** Triplanar world-space normal perturbation (xyz) + roughness (w) (uniform control flow, boulders). */
const triNormalRoughFn = (packNode: GroundNode, pos: GroundNode, n: GroundNode, w: GroundNode, layer: GroundNode) => {
  const p = vec3(pos)
  const sx = sampleNormRough2D(packNode, vec2(p.z, p.y), layer)
  const sy = sampleNormRough2D(packNode, vec2(p.x, p.z), layer)
  const sz = sampleNormRough2D(packNode, vec2(p.x, p.y), layer)
  const nx = sx.xy.mul(2).sub(1)
  const ny = sy.xy.mul(2).sub(1)
  const nz = sz.xy.mul(2).sub(1)
  const signX = select(vec3(n).x.greaterThanEqual(0), float(1), float(-1))
  const signZ = select(vec3(n).z.greaterThanEqual(0), float(1), float(-1))
  const dx = vec3(0, nx.y, nx.x.mul(signX)).mul(w.x)
  const dy = vec3(ny.x, 0, ny.y).mul(w.y)
  const dz = vec3(nz.x.mul(signZ), nz.y, 0).mul(w.z)
  const rough = sx.z.mul(w.x).add(sy.z.mul(w.y)).add(sz.z.mul(w.z))
  return vec4(dx.add(dy).add(dz), rough)
}

export const luma = (c: GroundNode) => dot(vec3(c), vec3(0.27, 0.54, 0.19))

/** Calibrate rock texture into cool weathered high-Alpine granite. */
// #807: Sierra and San Juan granite is a pale warm grey (feldspar cream, quartz, flecks of
// biotite), not blue-grey. The cast keeps the old luma (0.80) and moves its hue toward warm
// neutral; the sky's fill still cools the shade.
const toGranite = (c: GroundNode) => mix(vec3(c), vec3(luma(c)), 0.70).mul(vec3(0.83, 0.8, 0.765))

// Terrain pixels supply measured texture luminance. Plant vertices use the mean
// of the turf layer after the same 2.2 conversion (0.11718 at 1k, 0.11735 at 512).
export const TURF_MEAN_LUMA = 0.1173

// --- Stochastic simplex/hex anti-tiling (#1323) ---
// Equilateral triangle lattice (dual Voronoi hexagons, 3 vertices per fragment) with a
// trig-free per-vertex hash, per-hex random UV offset and full [0, 2pi) rotation, exact
// analytic rotated gradients (zero mip-seam lines on WebGPU and WebGL 2), rotated tangent
// normal reconstruction, and variance-preserving blending (Heitz & Neyret / Mikkelsen).
export const HEX_TILING = {
  skewX: 1.1547005383792517, // 2 / sqrt(3)
  skewY: 0.5773502691896258, // 1 / sqrt(3)
  unskewX: 0.8660254037844386, // sqrt(3) / 2
  weightCut: 0.005, // Smooth zero-crossing at b <= 0.266 -> avg ~1.63 active taps/pixel
  twoPi: 6.283185307179586,
  turfUvScale: 0.42, // ~2.38 m turf tile
  turfLatticeScale: 0.36, // ~2.78 m hex edge (non-commensurate with turfUvScale)
  turfMicroScale: 0.96, // ~1.04 m close-up micro detail on rich tiers
  gritUvScale: 1.04, // ~0.96 m close soil pebble scatter on rich tiers
  talusUvScale: 0.22, // ~4.55 m talus rock field
  talusLatticeScale: 0.18, // ~5.56 m talus hex edge
  // Fixed 63 deg offset rotation for secondary micro/grit reads reusing the primary hex hashes.
  microRotCos: 0.4539904997395468,
  microRotSin: 0.8910065241883679,
  gritRotCos: -0.4539904997395468,
  gritRotSin: 0.8910065241883679,
  invStdCap: 1.45, // Keeps 3-way hex junctions crisp without dark/bright contrast overshoot
} as const

// --- Lean mobile banded stochastic anti-tiling (#1323 mobile-High optimization) ---
// Zero-loop, zero-trig (cos/sin/inverseSqrt/pow-free) 2-tap max albedo + 1-tap dominant normal
// anti-tiling for phones (`resolvedQualityProfile() === 'mobile'`). Uses an isotropic 2D value
// noise + shared mid/broad scalar field to partition the meadow into C1-continuous organic bands,
// each with a trig-free rational-circle 360-deg rotation and random UV offset, variance-preserving
// polynomial contrast blending, and distance early-outs (>145 m normal, >200 m albedo).
export const MOBILE_TILING = {
  noiseScale: 0.28, // ~3.57 m organic cell size, incommensurate with turfUvScale (0.42)
  noiseAmp: 8.0,
  midAmp: 3.5,
  broadAmp: 5.0,
  deadband: 0.22, // Pure 1-tap core across ~45% of meadow; smooth C1 2-tap transition across ~55%
  invStdQuad: 2.6274170000, // 1 + u*(1 + 2.627417*u) for u=w*(1-w): matches 1/sqrt(w^2+(1-w)^2) within 1.2%, 0 inverseSqrt
  srgbLinA: 0.72, // c*c*(0.72 + 0.28*c) matches c^2.2 within 0.0003 at TURF_MEAN_LUMA with 0 pow()
  srgbLinB: 0.28,
  normFadeNear: 55,
  normFadeFar: 145,
  seamFadeHi: 0.50,
  seamFadeLo: 0.18,
} as const

/** CPU mirror of the lean mobile 2D value noise + band field (#1323). */
export function mobileBandFieldCpu(px: number, pz: number, mid: number, broad: number): number {
  const fract = (x: number) => x - Math.floor(x)
  const sx = px * MOBILE_TILING.noiseScale
  const sz = pz * MOBILE_TILING.noiseScale
  const ix = Math.floor(sx), iz = Math.floor(sz)
  const fx = sx - ix, fz = sz - iz
  const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz)
  const base = ix * 0.1031 + iz * 0.11369
  const hashQ = (v: number) => {
    const q = fract(v)
    return fract(q * (q + 33.33) * (q + q))
  }
  const h00 = hashQ(base)
  const h10 = hashQ(base + 0.1031)
  const h01 = hashQ(base + 0.11369)
  const h11 = hashQ(base + 0.21679)
  const vn = (h00 + (h10 - h00) * ux) + ((h01 + (h11 - h01) * ux) - (h00 + (h10 - h00) * ux)) * uz
  return vn * MOBILE_TILING.noiseAmp + mid * MOBILE_TILING.midAmp + broad * MOBILE_TILING.broadAmp
}

/** CPU mirror of the trig-free rational-circle per-band transform [ox, oy, cos, sin] (#1323). */
export function mobileBandTransformCpu(k: number): readonly [number, number, number, number] {
  const fract = (x: number) => x - Math.floor(x)
  const ks = k + 19.19
  let p0 = fract(ks * 0.1031)
  let p1 = fract(ks * 0.1030)
  let p2 = fract(ks * 0.0973)
  const d = p0 * (p1 + 33.33) + p1 * (p2 + 33.33) + p2 * (p0 + 33.33)
  p0 += d
  p1 += d
  p2 += d
  const ox = fract((p0 + p1) * p2)
  const oy = fract((p0 + p2) * p1)
  const h2 = fract((p1 + p2) * p0)
  const t = h2 * 2 - 1
  const t2 = t * t
  const inv = (ox >= 0.5 ? 1 : -1) / (1 + t2)
  return [ox, oy, (1 - t2) * inv, 2 * t * inv]
}

/** CPU mirror of lean mobile band weights and C0-continuous normal seam attenuation (#1323). */
export function mobileBandWeightsCpu(band: number): {
  kDom: number
  kSec: number
  wSec: number
  invStd: number
  seamMask: number
} {
  const smoothstep = (e0: number, e1: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)))
    return t * t * (3 - 2 * t)
  }
  const bi = Math.floor(band)
  const bf = band - bi
  const bw = smoothstep(MOBILE_TILING.deadband, 1 - MOBILE_TILING.deadband, bf)
  const hiDom = bw >= 0.5
  const kDom = hiDom ? bi + 1 : bi
  const kSec = hiDom ? bi : bi + 1
  const wSec = hiDom ? 1 - bw : bw
  const u = wSec * (1 - wSec)
  const invStd = 1 + u * (1 + u * MOBILE_TILING.invStdQuad)
  const seamMask = smoothstep(MOBILE_TILING.seamFadeHi, MOBILE_TILING.seamFadeLo, wSec)
  return { kDom, kSec, wSec, invStd, seamMask }
}

/** CPU mirror of the GPU trig-free hash for anti-tiling invariant tests (#1323). */
export function hexHash32Cpu(vx: number, vy: number): readonly [number, number, number] {
  const fract = (x: number) => x - Math.floor(x)
  let p0 = fract(vx * 0.1031)
  let p1 = fract(vy * 0.1030)
  let p2 = fract(vx * 0.0973)
  const d = p0 * (p1 + 33.33) + p1 * (p2 + 33.33) + p2 * (p0 + 33.33)
  p0 += d
  p1 += d
  p2 += d
  return [fract((p0 + p1) * p2), fract((p0 + p2) * p1), fract((p1 + p2) * p0)]
}

/** CPU mirror of the GPU equilateral simplex/hex weights for invariant tests (#1323). */
export function stochasticHexLattice(px: number, py: number): {
  vertices: readonly [readonly [number, number], readonly [number, number], readonly [number, number]]
  weights: readonly [number, number, number]
  invStd: number
} {
  const sx = px * HEX_TILING.skewX
  const sy = py + px * HEX_TILING.skewY
  const ix = Math.floor(sx)
  const iy = Math.floor(sy)
  const fx = sx - ix
  const fy = sy - iy
  const lower = fx >= fy
  const vertices: readonly [readonly [number, number], readonly [number, number], readonly [number, number]] = lower
    ? [[ix, iy], [ix + 1, iy], [ix + 1, iy + 1]]
    : [[ix, iy], [ix, iy + 1], [ix + 1, iy + 1]]
  const b0 = 1 - Math.max(fx, fy)
  const b1 = Math.abs(fx - fy)
  const b2 = Math.min(fx, fy)
  const r0 = Math.max(b0 * b0 * b0 * b0 - HEX_TILING.weightCut, 0)
  const r1 = Math.max(b1 * b1 * b1 * b1 - HEX_TILING.weightCut, 0)
  const r2 = Math.max(b2 * b2 * b2 * b2 - HEX_TILING.weightCut, 0)
  const sum = Math.max(r0 + r1 + r2, 1e-5)
  const w0 = r0 / sum
  const w1 = r1 / sum
  const w2 = r2 / sum
  const invStd = Math.min(1 / Math.sqrt(Math.max(w0 * w0 + w1 * w1 + w2 * w2, 1e-4)), HEX_TILING.invStdCap)
  return { vertices, weights: [w0, w1, w2], invStd }
}

/**
 * Pure-math typed TSL helpers for stochastic hex-tiling (#1323): zero textures or uniforms
 * inside typed Fn bodies so WebGPU main pass, normals pre-pass, and WebGL 2 all validate cleanly
 * while keeping Phone Medium/High WGSL strictly smaller than the procedural fallback.
 */
const rot2Fn = Fn(([u, cs]: [GroundNode, GroundNode]) =>
  vec2(u.x.mul(cs.x).sub(u.y.mul(cs.y)), u.x.mul(cs.y).add(u.y.mul(cs.x))),
{ u: 'vec2', cs: 'vec2', return: 'vec2' })

/** Rotate a 2D vector by (c, s): u' = (c*x - s*y, s*x + c*y). */
const rot2 = (u: GroundNode, c: GroundNode, s: GroundNode) => rot2Fn(u, vec2(c, s))

/** Inverse-rotate a tangent-space normal XY back to world XZ: n = R^T * t = (c*tx + s*ty, -s*tx + c*ty). */
const rot2T = (t: GroundNode, c: GroundNode, s: GroundNode) => rot2Fn(t, vec2(c, s.negate()))

const hexSkewBaseFn = Fn(([xz, mb]: [GroundNode, GroundNode]) => {
  const hexWarp = vec2(mb.x.mul(0.32).add(mb.y.mul(0.24)), mb.y.mul(0.28).sub(mb.x.mul(0.26)))
  const pLat = xz.mul(HEX_TILING.turfLatticeScale).add(hexWarp)
  const sk = vec2(pLat.x.mul(HEX_TILING.skewX), pLat.y.add(pLat.x.mul(HEX_TILING.skewY))).toVar()
  const base = floor(sk)
  const f = sk.sub(base)
  return vec4(base.x, base.y, f.x, f.y)
}, { xz: 'vec2', mb: 'vec2', return: 'vec4' })

const hexVertexTransformFn = Fn(([vi]: [GroundNode]) => {
  const p3 = vec3(vi.x, vi.y, vi.x).mul(vec3(0.1031, 0.1030, 0.0973)).fract().toVar()
  p3.addAssign(dot(p3, vec3(p3.y, p3.z, p3.x).add(33.33)))
  const h = vec3(p3.x.add(p3.y).mul(p3.z), p3.x.add(p3.z).mul(p3.y), p3.y.add(p3.z).mul(p3.x)).fract()
  const ang = h.z.mul(HEX_TILING.twoPi)
  return vec4(h.x, h.y, cos(ang), sin(ang))
}, { vi: 'vec2', return: 'vec4' })

const hexBaryWeightsFn = Fn(([f]: [GroundNode]) => {
  const b = vec3(float(1).sub(max(f.x, f.y)), f.x.sub(f.y).abs(), min(f.x, f.y)).toVar()
  const b2 = b.mul(b).toVar()
  const rw = max(b2.mul(b2).sub(HEX_TILING.weightCut), vec3(0)).toVar()
  const w = rw.div(rw.x.add(rw.y).add(rw.z).max(1e-5)).toVar()
  const invStd = inverseSqrt(dot(w, w).max(1e-4)).min(HEX_TILING.invStdCap)
  return vec4(w.x, w.y, w.z, invStd)
}, { f: 'vec2', return: 'vec4' })

const hexRotUvFn = Fn(([vi, baseUv, tr, cellToUv]: [GroundNode, GroundNode, GroundNode, GroundNode]) => {
  const ctr = vec2(vi.x.mul(HEX_TILING.unskewX), vi.y.sub(vi.x.mul(0.5)))
  return rot2Fn(baseUv.sub(ctr.mul(cellToUv)), tr.zw).add(tr.xy)
}, { vi: 'vec2', baseUv: 'vec2', tr: 'vec4', cellToUv: 'float', return: 'vec2' })

const hexPickViFn = Fn(([sb, idx]: [GroundNode, GroundNode]) => {
  const step1 = select(sb.z.greaterThanEqual(sb.w), vec2(1, 0), vec2(0, 1))
  return sb.xy.add(select(idx.equal(0), vec2(0, 0), select(idx.equal(1), step1, vec2(1, 1))))
}, { sb: 'vec4', idx: 'int', return: 'vec2' })

/** Vectorized 4-corner trig-free 2D value noise + branchless band weights (kDom, kSec, wSec) (#1323). */
const mobileBandFn = Fn(([xz, midIn, broadIn]: [GroundNode, GroundNode, GroundNode]) => {
  const p = xz.mul(MOBILE_TILING.noiseScale)
  const i = vec2(floor(p)).toVar()
  const f = p.sub(i).toVar()
  const u = f.mul(f).mul(vec2(3).sub(f.mul(2))).toVar()
  const base = i.x.mul(0.1031).add(i.y.mul(0.11369))
  const q = vec4(base, base.add(0.1031), base.add(0.11369), base.add(0.21679)).fract().toVar()
  const h = q.mul(q.add(33.33)).mul(q.add(q)).fract()
  const vn = mix(mix(h.x, h.y, u.x), mix(h.z, h.w, u.x), u.y)
  const band = vn.mul(MOBILE_TILING.noiseAmp).add(midIn.mul(MOBILE_TILING.midAmp)).add(broadIn.mul(MOBILE_TILING.broadAmp)).toVar()
  const bi = floor(band).toVar()
  const bw = smoothstep(MOBILE_TILING.deadband, 1 - MOBILE_TILING.deadband, band.sub(bi)).toVar()
  const hi = step(0.5, bw).toVar()
  return vec3(bi.add(hi), bi.add(float(1).sub(hi)), mix(bw, float(1).sub(bw), hi))
}, { xz: 'vec2', midIn: 'float', broadIn: 'float', return: 'vec3' })

/** Trig-free per-band random UV offset (xy) + exact unit-circle 360-deg rotation (zw = cos, sin) (#1323). */
const mobileBandTransformFn = Fn(([k]: [GroundNode]) => {
  const ks = k.add(19.19)
  const p3 = vec3(ks).mul(vec3(0.1031, 0.1030, 0.0973)).fract().toVar()
  p3.addAssign(dot(p3, vec3(p3.y, p3.z, p3.x).add(33.33)))
  const h = vec3(p3.x.add(p3.y).mul(p3.z), p3.x.add(p3.z).mul(p3.y), p3.y.add(p3.z).mul(p3.x)).fract().toVar()
  const t = h.z.mul(2).sub(1).toVar()
  const t2 = t.mul(t).toVar()
  const inv = step(0.5, h.x).mul(2).sub(1).div(t2.add(1)).toVar()
  return vec4(h.x, h.y, float(1).sub(t2).mul(inv), t.mul(2).mul(inv))
}, { k: 'float', return: 'vec4' })

/** Fast mobile turf linear luminance without pow()/exp2()/log2() transcendentals (#1323). */
const turfLumaFastFn = Fn(([s]: [GroundNode]) =>
  luma(s.mul(s).mul(vec3(MOBILE_TILING.srgbLinA).add(s.mul(MOBILE_TILING.srgbLinB)))),
{ s: 'vec3', return: 'float' })

const sampleTurfLumaFast = (packNode: GroundNode, uv: GroundNode, dx: GroundNode, dy: GroundNode) =>
  turfLumaFastFn(packNode.sample(uv).depth(int(LAYER_TURF_ALBEDO)).grad(dx, dy).xyz)

/**
 * How much of its light an Alpine meadow sends back, as a multiple of the turf mix below. That mix
 * returns about 0.0585 of it. The photographed turf it is drawn from returns TURF_MEAN_LUMA, twice
 * as much, and the owner chose the photograph's own brightness (#1838, 1 January 2027).
 * The land and every plant on it read this one function, so blades keep the colour of their ground.
 */
const MEADOW_BRIGHTNESS = 2

function alpineTurf(
  turfLuma: GroundNode, y: GroundNode, top: GroundNode, hollow: GroundNode,
  broad: GroundNode, mid: GroundNode, fine: GroundNode, sunward: GroundNode,
) {
  const turfVal = mix(float(0.38), float(1.72), smoothstep(0.025, 0.25, turfLuma)).toVar()
  const mossMix = smoothstep(-0.32, 0.48, float(mid).mul(0.55).add(float(fine).mul(0.40)).add(hollow.mul(0.32)).sub(float(sunward).mul(0.22))).toVar()
  const humusPocket = smoothstep(0.38, 0.80, float(1).sub(smoothstep(0.03, 0.22, turfLuma)).mul(0.68).add(hollow.mul(0.38)).sub(float(mid).mul(0.26))).toVar()
  const meadowGreen = mix(vec3(0.056, 0.132, 0.036), vec3(0.108, 0.198, 0.048), float(sunward).mul(0.52).add(float(broad).mul(0.24).add(0.26))).mul(turfVal)
  const deepMoss = vec3(0.030, 0.098, 0.035).mul(turfVal)
  const coolHumus = mix(vec3(0.036, 0.030, 0.023), vec3(0.068, 0.050, 0.030), smoothstep(-0.4, 0.5, float(fine))).mul(turfVal)
  const lushGround = mix(meadowGreen, deepMoss, mossMix.mul(0.62))
  const turfCol = mix(lushGround, coolHumus, humusPocket.mul(0.68))
    .mul(float(0.84).add(float(broad).mul(0.20)).add(float(mid).mul(0.14))).toVar()
  // #807: Sierra and San Juan meadows are a mosaic, not a lawn. Sun-facing, convex, wind-dried
  // ground cures to straw-gold sedge in drifts tens of metres across; hollows and shade stay green.
  const dryness = smoothstep(0.3, 0.85, float(sunward).mul(0.55).add(float(broad).mul(0.4)).add(float(mid).mul(0.2))
    .sub(hollow.mul(0.6)).sub(mossMix.mul(0.25))).mul(0.5).toVar()
  const straw = mix(vec3(0.17, 0.15, 0.07), vec3(0.25, 0.21, 0.1), smoothstep(-0.4, 0.5, float(fine))).mul(turfVal.mul(0.5).add(0.5))
  turfCol.assign(mix(turfCol, straw, dryness))
  // #807: the KTX2 path skipped the zone band colours, so lawn-green turf ran up to the snow's
  // edge. Above the tree limit (zones 0.37 of the top) turf thins to alpine tundra: olive sedge,
  // straw, rust heath and grey-green lichen crust, a mosaic by the mid and fine fields, drier on
  // sunny ground. Same bands as elevationZones.ts; no noise beyond the shared fields.
  const tundraW = smoothstep(top.mul(0.3), top.mul(0.4), y.add(float(broad).mul(22)).add(hollow.mul(-12))).toVar()
  If(tundraW.greaterThan(0.004), () => {
    const m = smoothstep(-0.5, 0.5, float(mid))
    const f2 = smoothstep(-0.6, 0.6, float(fine))
    const sedge = mix(vec3(0.1, 0.12, 0.055), vec3(0.2, 0.18, 0.09), smoothstep(0.1, 0.9, m.mul(0.6).add(float(sunward).mul(0.4))))
    const heath = mix(vec3(0.12, 0.08, 0.045), vec3(0.15, 0.1, 0.05), f2)
    const crust = mix(vec3(0.12, 0.125, 0.1), vec3(0.19, 0.19, 0.16), f2)
    const tundra = mix(mix(sedge, heath, smoothstep(0.6, 0.9, m.mul(0.5).add(f2.mul(0.5))).mul(0.5)), crust,
      smoothstep(0.62, 0.95, f2.mul(0.5).add(float(1).sub(m).mul(0.5))).mul(0.6)).mul(turfVal.mul(0.35).add(0.65))
    turfCol.assign(mix(turfCol, tundra, tundraW.mul(0.85)))
  })
  return { turfCol: turfCol.mul(MEADOW_BRIGHTNESS).toVar(), turfVal, humusPocket }
}

function bankAndCanopy(
  turfCol: GroundNode, turfVal: GroundNode, yW: GroundNode, mid: GroundNode, fine: GroundNode,
  canopy: GroundNode | undefined, rockMask: GroundNode, target?: GroundNode,
) {
  // Gentle bank transition into deep mossy damp earth near the lake (y < 2.6 m).
  const bankBand = float(1).sub(smoothstep(0.15, 2.65, yW.add(float(mid).mul(0.42))))
  const bankRich = mix(vec3(0.66, 0.80, 0.62), vec3(0.94, 0.98, 0.90), smoothstep(0.25, 2.3, yW))
  const bank = mix(turfCol, turfCol.mul(bankRich), bankBand)
  const outCol = target ?? bank.toVar()
  if (target) outCol.assign(bank)

  // High-contrast dappled forest floor under tree crowns: deep cool woodland moss & dark
  // pine-needle duff directly beneath dense crowns, broken by crisp sunlit mossy gaps.
  if (canopy) {
    const can = float(canopy).toVar()
    const shade = smoothstep(0.12, 0.74, can).mul(float(1).sub(rockMask)).toVar()
    const dapple = smoothstep(0.04, 0.56, float(fine).mul(0.62).add(float(mid).mul(0.38)))
      .mul(float(1).sub(smoothstep(0.65, 0.94, can))).toVar()
    const needleMat = smoothstep(0.30, 0.84, can.add(float(fine).mul(0.18)))
    // The paint tints the floor; the trees' own shadow darkens it. Real needle duff is a pale, dry
    // brown, and with the moss at 0.38 to 0.48 of the turf a shaded floor drew near black. The four
    // tints below are the look the Alpine lead picked from frames of the running page on 24 December
    // 2026 (#1044): the moss barely darker than the turf, the duff and the sun fleck half again as
    // bright as before. It is all in the constants, so the shader does no more work than it did.
    const coolMossShade = outCol.mul(vec3(0.87, 0.99, 0.84))
    // Dry red-brown needle duff: 0x3d2c1e, and 0x604630 warmed toward the needles' 0x7d4c2e, in
    // linear light, each half again as bright.
    const pineDuff = mix(vec3(0.0705, 0.0375, 0.0195), vec3(0.225, 0.099, 0.0435), smoothstep(-0.3, 0.5, float(fine))).mul(turfVal)
    const floorBase = mix(coolMossShade, pineDuff, needleMat.mul(0.66))
    const shadedFloor = mix(floorBase, outCol.mul(vec3(1.56, 1.62, 1.41)), dapple.mul(0.72))
    outCol.assign(mix(outCol, shadedFloor, shade.mul(0.86)))
  }
  return outCol
}

function hollowShade(hollow: GroundNode): GroundNode {
  return float(1).sub(hollow.mul(0.22))
}

// Alpine has no generated layer underneath. Fade each role from the same colour as its
// stand-in, after combining samples. Grass reads the same turf at its mean brightness.
const alpineColour = (layer: number, colour: GroundNode) =>
  mix(standInLinear[layer], colour, terrainPbrPackReady('alpine'))
const turfBrightness = (brightness: GroundNode) =>
  mix(luma(standInLinear[LAYER_TURF_ALBEDO]), brightness, terrainPbrPackReady('alpine'))

/** Natural soil at a plant. Omit surface grit, bare rock and submerged beds. */
export function alpinePlantSoil(
  y: GroundNode, yW: GroundNode, top: GroundNode, hollow: GroundNode, canopy: GroundNode,
  broad: GroundNode, mid: GroundNode, fine: GroundNode, sunward: GroundNode,
): GroundNode {
  const { turfCol, turfVal } = alpineTurf(turfBrightness(float(TURF_MEAN_LUMA)), y, top, hollow, broad, mid, fine, sunward)
  return bankAndCanopy(turfCol, turfVal, yW, mid, fine, canopy, float(0)).mul(hollowShade(hollow))
}

/** The ground at a cave's mouth (#1842, caves/mouthGround.ts). */
export interface PbrMouth {
  /** (bare ground, broken stone at a wall's foot), 0 to 1. */
  cover: GroundNode
  /** The earth's mean colour here. */
  earth: GroundNode
  /** The rock as it truly stands, for the photographs' projection: the lip's normals are smoothed for its light. */
  face: GroundNode
}
/** Mean light of the boulder and the cobble photographs, linear, and the scales a mouth's earth and gravel are laid at, per metre. */
const SOIL_MEAN = [0.399, 0.34, 0.271] as const, GRAVEL_MEAN = [0.229, 0.162, 0.099] as const
const MOUTH_SOIL_SCALE = 0.42, MOUTH_GRAVEL_TURN = [0.79, -0.55] as const

export interface PbrAlpineSurfaceResult {
  colour: GroundNode
  normalDelta: GroundNode
  roughness: GroundNode
  /** Put the arithmetic shared with the normal at the caller's scope, outside the albedo gate. */
  prepareMasks(): void
}

/**
 * Single-pass KTX2 PBR Alpine terrain shading (#762).
 * Uses `p` only for elevation and camera distance, and `pN` (`shadeAt(p)`, #784) for every
 * world-space texture lookup so crossing a wrapping world seam never shifts rock, talus,
 * cobble, or turf patterns.
 */
export function pbrAlpineSurface(
  p: GroundNode,
  pN: GroundNode,
  dpx: GroundNode,
  dpy: GroundNode,
  normal: GroundNode,
  summit: GroundNode,
  cavity: GroundNode,
  broad: GroundNode,
  mid: GroundNode,
  fine: GroundNode,
  bareGround: GroundNode,
  sunward: GroundNode,
  canopy: GroundNode | undefined,
  zoneTop: GroundNode,
  zoned: GroundNode,
  talusSetting: GroundNode,
  zoneTintSetting: GroundNode,
  zoneSnowCover: GroundNode | null,
  rich: boolean,
  graniteWeight: GroundNode,
  /**
   * (how far inside an inland lake 0..1, height over its surface) (#762, material.ts inlandWaterAt).
   * The waterline collar and cobble bed below sit at y = 0, the glacial basin's lake; inside an inland
   * lake they follow its own surface, so a lake at 10 or 72 m has a cobble bed, not meadow.
   */
  inlandWater?: GroundNode,
  /** Only the colour's mean tone at `p`, read without derivatives (sampleAlbedoMean): `dpx` and `dpy` are not used. */
  meanTone = false,
  /** Lean mobile tiers (Minimal..High) use the pre-#1323 turf path to minimize mobile WGSL compile cost. */
  leanMobile = false,
  mouth?: PbrMouth,
): PbrAlpineSurfaceResult {
  const albedo = meanTone ? sampleAlbedoMean : sampleAlbedoGrad
  const packNode = runtimeFor('alpine').node
  const up = vec3(normal).normalize().toVar()
  const slope = float(1).sub(up.y).toVar()
  const y = float(p.y).toVar()
  // Height over the water the banks, collar and bed answer to: y itself (the glacial basin's lake is
  // at 0) or, inside an inland lake, height over that lake's surface (#762).
  const yW = inlandWater ? mix(y, vec2(inlandWater).y, vec2(inlandWater).x).toVar() : y
  const hollow = float(cavity).max(0).toVar()
  const facing = mouth ? vec3(mouth.face).normalize().toVar() : up
  const w = triWeights(facing).toVar()
  const camD = cameraPosition.sub(p).length().toVar()
  const closeGroundFade = float(1).sub(smoothstep(16, 56, camD)).toVar()
  const detailFade = float(1).sub(smoothstep(120, 320, camD)).toVar()
  const normalFade = float(1).sub(smoothstep(550, 1450, camD)).toVar()
  const gx = vec3(dpx).toVar()
  const gy = vec3(dpy).toVar()
  const dxzX = vec2(gx.x, gx.z).toVar()
  const dxzY = vec2(gy.x, gy.z).toVar()

  // Exposure mask: bare cliff granite on steep slopes and high alpine faces, broken by
  // multi-scale fracture seam noise so granite ribs emerge crisply out of mossy hillsides.
  const on = float(zoned)
  const top = mix(float(summit), float(zoneTop), on).toVar()
  const alpineBand = smoothstep(top.mul(HIGH_ROCK.lo), top.mul(HIGH_ROCK.hi), y.add(float(broad).mul(HIGH_ROCK.wander)))
    .mul(mix(float(1), smoothstep(HIGH_ROCK.slopeLo, HIGH_ROCK.slopeHi, slope), on)).toVar()
  const seamBreak = float(broad).mul(PBR_ROCK.broad).add(float(mid).mul(PBR_ROCK.mid))
    .add(float(fine).mul(PBR_ROCK.fine)).add(hollow.mul(PBR_ROCK.hollow))
  const cliffExposure = smoothstep(PBR_ROCK.lo, PBR_ROCK.hi, slope.add(seamBreak)).mul(float(bareGround)).toVar()
  const rockMask = max(cliffExposure, alpineBand.mul(PBR_ROCK.high)).clamp(0, 1).toVar()

  // Subtle domain warp from shared low-frequency fields.
  const warp2 = vec2(float(broad).mul(0.18).add(float(mid).mul(0.06)), float(mid).mul(0.14).sub(float(broad).mul(0.08))).toVar()
  const xz = vec2(pN.x, pN.z).toVar()

  // Shared talus & bank masks (computed once for both albedo and normal/roughness passes).
  // The numbers are rockCover.ts's, which keeps plants off this stone (#1035).
  const screeSlope = smoothstep(TALUS.slopeLo, TALUS.slopeHi, slope).mul(float(1).sub(smoothstep(TALUS.steepLo, TALUS.steepHi, slope)))
  const highBand = smoothstep(top.mul(TALUS.bandLo), top.mul(TALUS.bandHi), y.add(float(broad).mul(TALUS.wander)))
  const windScour = zoneSnowCover ? vec4(zoneSnowCover).z : float(0)
  const talusAmt = max(
    screeSlope.mul(highBand).mul(float(1).add(hollow.mul(TALUS.hollow))),
    alpineBand.mul(float(1).sub(smoothstep(TALUS.slopeLo, TALUS.slopeHi, slope))).mul(max(windScour, smoothstep(top.mul(TALUS.fellLo), top.mul(TALUS.fellHi), y))),
  ).mul(float(talusSetting)).mul(float(zoneTintSetting).mul(0.5).add(0.5)).mul(float(bareGround)).mul(float(1).sub(cliffExposure.mul(TALUS.cliff))).clamp(0, TALUS.max).toVar()
  // A mouth's bare earth takes the talus's two reads, with the boulder photograph for packed earth and the cobble one for its
  // gravel: no read is added, and no place has both. On the foot of a wall they are laid on its face.
  const cover = mouth ? vec2(mouth.cover).toVar() : null
  const looseAmt = cover ? max(talusAmt, cover.x).toVar() : talusAmt
  const bareHere = cover ? cover.x.greaterThan(talusAmt).toVar() : null
  const laid = (v: GroundNode): GroundNode => {
    const flat = vec2(v.x, v.z)
    return bareHere ? select(bareHere.and(facing.y.abs().lessThan(0.6)), vec2(select(facing.x.abs().greaterThan(facing.z.abs()), v.z, v.x), v.y), flat) : flat
  }
  const looseAt = cover ? laid(vec3(pN)).toVar() : xz, looseX = cover ? laid(gx).toVar() : dxzX, looseY = cover ? laid(gy).toVar() : dxzY
  const either = (bare: GroundNode, talus: GroundNode): GroundNode => (bareHere ? select(bareHere, bare, talus) : talus)
  const bankPebble = smoothstep(0.12, 0.58, float(mid).mul(0.5).add(float(fine).mul(0.5)))
    .mul(float(0.26).add(slope.mul(1.3)).add(float(1).sub(smoothstep(0.0, 2.2, yW)).mul(0.45))).clamp(0, 0.72).toVar()

  const mobile = resolvedQualityProfile() === 'mobile'
  const cellToUv = float(HEX_TILING.turfUvScale / HEX_TILING.turfLatticeScale)
  const cellToMicro = float(HEX_TILING.turfMicroScale / HEX_TILING.turfLatticeScale)
  const turfUvB = leanMobile ? vec2(xz.x.mul(0.39).sub(xz.y.mul(0.16)), xz.x.mul(0.16).add(xz.y.mul(0.39))).add(warp2.mul(0.28)).toVar() : null
  const turfDxB = leanMobile ? vec2(dxzX.x.mul(0.39).sub(dxzX.y.mul(0.16)), dxzX.x.mul(0.16).add(dxzX.y.mul(0.39))) : null
  const turfDyB = leanMobile ? vec2(dxzY.x.mul(0.39).sub(dxzY.y.mul(0.16)), dxzY.x.mul(0.16).add(dxzY.y.mul(0.39))) : null

  const prepareMasks = () => {
    rockMask.toStack()
    talusAmt.toStack()
    if (cover) { cover.toStack(); looseAmt.toStack() }
  }
  const colour = Fn(() => {
    const outCol = vec3(0.12, 0.19, 0.09).toVar()

    // 1. Layer 3 (+ close Layer 2 pebble grit on rich tiers): stochastic anti-tiled turf (#1323)
    // with per-patch random offset + rotation, exact rotated analytic gradients, and variance-
    // preserving luma blending around TURF_MEAN_LUMA. Skipped on pure cliff rock (rockMask >= 0.995).
    const turfLuma = float(TURF_MEAN_LUMA).toVar()
    if (meanTone) {
      turfLuma.assign(luma(albedo(packNode, xz.mul(HEX_TILING.turfUvScale).add(warp2.mul(0.28)), vec2(0), vec2(0), int(LAYER_TURF_ALBEDO))))
    } else if (leanMobile) {
      // Pre-#1323 lean mobile turf path: zero stochastic helpers or extra branches on Mobile Minimal..High.
      const turfUvA = xz.mul(0.14).add(warp2.mul(0.42)).toVar()
      const grainGone = camD.sub(turfGrainU.x).mul(turfGrainU.y).clamp(0, 1).toVar()
      const grainSpread = grainGone.mul(grainGone).mul(TURF_FAR_SPREAD).add(1).toVar()
      const turfA = albedo(packNode, turfUvA, dxzX.mul(grainSpread.mul(0.14)), dxzY.mul(grainSpread.mul(0.14)), int(LAYER_TURF_ALBEDO)).toVar()
      const turfB = albedo(packNode, turfUvB!, turfDxB!.mul(grainSpread), turfDyB!.mul(grainSpread), int(LAYER_TURF_ALBEDO)).toVar()
      const turfRaw = mix(turfA, turfB, smoothstep(-0.35, 0.45, float(mid)).mul(0.42).add(0.32)).toVar()
      turfLuma.assign(luma(turfRaw))
    } else if (mobile) {
      // Lean mobile path: zero-loop, trig-free 2-tap max albedo (1 tap on ~45% pure band cores,
      // 0 taps past turfGrainFar) so Pixel 11 Pro High stays lean while breaking grass tiling.
      If(rockMask.lessThan(0.995), () => {
        const lumaRaw = float(TURF_MEAN_LUMA).toVar()
        const grainGone = camD.sub(float(turfGrainU.x)).mul(float(turfGrainU.y)).clamp(0, 1).toVar()
        If(grainGone.lessThan(0.99), () => {
          const grainSpread = grainGone.mul(grainGone).mul(TURF_FAR_SPREAD).add(1).toVar()
          const baseUv = xz.mul(HEX_TILING.turfUvScale).toVar()
          const dux = dxzX.mul(HEX_TILING.turfUvScale).mul(grainSpread).toVar()
          const duy = dxzY.mul(HEX_TILING.turfUvScale).mul(grainSpread).toVar()
          const mb = mobileBandFn(xz, float(mid), float(broad)).toVar()
          const trDom = mobileBandTransformFn(mb.x).toVar()
          const uvDom = rot2Fn(baseUv, trDom.zw).add(trDom.xy)
          const lDom = sampleTurfLumaFast(packNode, uvDom, rot2Fn(dux, trDom.zw), rot2Fn(duy, trDom.zw)).toVar()
          const wSec = mb.z
          If(wSec.greaterThan(0.001), () => {
            const trSec = mobileBandTransformFn(mb.y).toVar()
            const uvSec = rot2Fn(baseUv, trSec.zw).add(trSec.xy)
            const lSec = sampleTurfLumaFast(packNode, uvSec, rot2Fn(dux, trSec.zw), rot2Fn(duy, trSec.zw))
            const blended = mix(lDom, lSec, wSec)
            const u = wSec.mul(float(1).sub(wSec)).toVar()
            const invStd = float(1).add(u.mul(u.mul(MOBILE_TILING.invStdQuad).add(1)))
            lDom.assign(float(TURF_MEAN_LUMA).add(blended.sub(TURF_MEAN_LUMA).mul(invStd)))
          })
          lumaRaw.assign(mix(lDom, float(TURF_MEAN_LUMA), smoothstep(0.85, 0.99, grainGone)).clamp(0.002, 0.95))
        })
        turfLuma.assign(lumaRaw.mul(float(1).add(float(mid).mul(0.12)).add(float(broad).mul(0.08))).clamp(0.002, 0.95))
      })
    } else {
      If(rockMask.lessThan(0.995), () => {
        const grainGone = camD.sub(float(turfGrainU.x)).mul(float(turfGrainU.y)).clamp(0, 1)
        const grainSpread = grainGone.mul(grainGone).mul(TURF_FAR_SPREAD).add(1).toVar()
        const microFade = rich ? closeGroundFade.mul(float(1).sub(smoothstep(0.82, 0.95, rockMask))).toVar() : float(0)
        const sb = hexSkewBaseFn(xz, vec2(float(mid), float(broad))).toVar()
        const hw = hexBaryWeightsFn(sb.zw).toVar()
        const baseUv = xz.mul(HEX_TILING.turfUvScale).toVar()
        const dux = dxzX.mul(HEX_TILING.turfUvScale).mul(grainSpread).toVar()
        const duy = dxzY.mul(HEX_TILING.turfUvScale).mul(grainSpread).toVar()
        const lumaAcc = float(0).toVar()
        Loop({ start: 0, end: 3, type: 'int', condition: '<', name: 'hexAlb' } as never, (inputs: unknown) => {
          const { hexAlb } = inputs as { hexAlb: GroundNode }
          const wi = select(hexAlb.equal(0), hw.x, select(hexAlb.equal(1), hw.y, hw.z)).toVar()
          If(wi.greaterThan(0), () => {
            const vi = hexPickViFn(sb, hexAlb).toVar()
            const tr = hexVertexTransformFn(vi).toVar()
            const uvR = hexRotUvFn(vi, baseUv, tr, cellToUv)
            const lBase = luma(sampleAlbedoGrad(packNode, uvR, rot2Fn(dux, tr.zw), rot2Fn(duy, tr.zw), int(LAYER_TURF_ALBEDO)))
            if (rich) {
              const lV = lBase.toVar()
              If(microFade.greaterThan(0.01), () => {
                const csM = rot2Fn(tr.zw, vec2(HEX_TILING.microRotCos, HEX_TILING.microRotSin)).toVar()
                const uvM = hexRotUvFn(vi, xz.mul(HEX_TILING.turfMicroScale), vec4(tr.y.add(0.37), tr.x.add(0.71), csM.x, csM.y), cellToMicro)
                const lM = luma(sampleAlbedoGrad(packNode, uvM, rot2Fn(dxzX.mul(HEX_TILING.turfMicroScale), csM), rot2Fn(dxzY.mul(HEX_TILING.turfMicroScale), csM), int(LAYER_TURF_ALBEDO)))
                const microGain = float(0.55).add(lM.div(TURF_MEAN_LUMA).clamp(0.45, 1.85).mul(0.45))
                lV.assign(mix(lV, lV.mul(microGain), microFade.mul(0.65)))
              })
              lumaAcc.addAssign(lV.mul(wi))
            } else {
              lumaAcc.addAssign(lBase.mul(wi))
            }
          })
        })
        const lumaVP = float(TURF_MEAN_LUMA).add(lumaAcc.sub(TURF_MEAN_LUMA).mul(hw.w)).clamp(0.002, 0.95)
        turfLuma.assign(lumaVP.mul(float(1).add(float(mid).mul(0.12)).add(float(broad).mul(0.08))).clamp(0.002, 0.95))
      })
    }
    turfLuma.assign(turfBrightness(turfLuma))
    const { turfCol, turfVal, humusPocket } = alpineTurf(turfLuma, y, top, hollow, broad, mid, fine, sunward)

    // Crisp cool-granite mineral pebble & gravel scatter in exposed soil pockets and banks (< 56 m on rich tiers).
    if (rich) {
      If(closeGroundFade.mul(bankPebble).greaterThan(0.01).and(rockMask.lessThan(0.92)).and(yW.greaterThan(-0.1)), () => {
        const gC = float(HEX_TILING.gritRotCos), gS = float(HEX_TILING.gritRotSin)
        const gritUv = rot2(xz.mul(HEX_TILING.gritUvScale), gC, gS).add(warp2.mul(0.55))
        const grit = albedo(packNode, gritUv, rot2(dxzX.mul(HEX_TILING.gritUvScale), gC, gS), rot2(dxzY.mul(HEX_TILING.gritUvScale), gC, gS), int(LAYER_COBBLE_ALBEDO))
        const gritCob = alpineColour(LAYER_COBBLE_ALBEDO, grit).toVar()
        const gritLuma = luma(gritCob)
        const gritCol = mix(gritCob, vec3(gritLuma), 0.62).mul(vec3(0.68, 0.71, 0.66))
          .mul(mix(float(0.45), float(1.38), smoothstep(0.05, 0.25, gritLuma)))
        const pebbleMask = bankPebble.mul(closeGroundFade).mul(float(0.38).add(humusPocket.mul(0.62))).mul(0.56)
        turfCol.assign(mix(turfCol, gritCol, pebbleMask))
      })
    }

    bankAndCanopy(turfCol, turfVal, yW, mid, fine, canopy, rockMask, outCol)

    // #807: grus apron. Granite weathers to coarse pale sand (decomposed granite) that collects in
    // a skirt round the foot of every face, so walls rise out of their own debris instead of out
    // of lawn. Strongest where the skirt is dry and sunny, mossier in shaded hollows. Colour only,
    // from the turf texture's own luma for grain.
    const apron = smoothstep(0.0, GRUS.hi, rockMask).mul(float(1).sub(smoothstep(GRUS.offLo, GRUS.offHi, rockMask)))
      .mul(float(GRUS.base).add(float(sunward).mul(GRUS.sun)).sub(hollow.mul(GRUS.hollow))).clamp(0, GRUS.max).toVar()
    If(apron.greaterThan(0.004), () => {
      const grit = smoothstep(0.03, 0.25, turfLuma)
      const grus = mix(vec3(0.24, 0.22, 0.19), vec3(0.42, 0.39, 0.34), grit.mul(0.7).add(smoothstep(-0.4, 0.5, float(fine)).mul(0.3)))
      outCol.assign(mix(outCol, grus, apron))
    })

    // 2. Layer 0 + Layer 1: Fractured vertical granite cliffs and weathered granite rock faces.
    If(rockMask.greaterThan(0.002).and(graniteWeight.lessThan(1)), () => {
      const pMacro = vec3(pN).mul(0.0135).add(vec3(warp2.x, warp2.y, warp2.x.negate()).mul(0.05)).toVar()
      const pMed = vec3(pN).mul(0.068).add(vec3(warp2.y, warp2.x.negate(), warp2.y).mul(0.12)).toVar()
      const faceMacro = triAlbedoGradFn(packNode, pMacro, gx.mul(0.0135), gy.mul(0.0135), w, LAYER_CLIFF_ALBEDO, albedo).toVar()
      const faceMed = triAlbedoGradFn(packNode, pMed, gx.mul(0.068), gy.mul(0.068), w, LAYER_CLIFF_ALBEDO, albedo).toVar()
      const boulderDetail = rich
        ? triAlbedoGradFn(packNode, vec3(pN).mul(0.24), gx.mul(0.24), gy.mul(0.24), w, LAYER_BOULDER_ALBEDO, albedo).toVar()
        : faceMed

      const macroLuma = luma(faceMacro).toVar()
      const medLuma = luma(faceMed).toVar()
      const combinedRaw = mix(faceMacro, faceMed, float(0.42).add(detailFade.mul(0.18))).toVar()
      const graniteBase = toGranite(combinedRaw).mul(vec3(1.38, 1.32, 1.24)).toVar()
      const fracture = smoothstep(0.14, 0.42, macroLuma.mul(0.55).add(medLuma.mul(0.45))).toVar()
      const freshFace = smoothstep(0.32, 0.68, medLuma.mul(0.6).add(luma(boulderDetail).mul(0.4)))
      // #807: the crack net at full contrast at every range read as crumpled paper on whole
      // mountainsides. Near it keeps its bite; past ~300 m it eases to a third and the face
      // reads by its broad tones (sheets, stains, streaks) instead.
      const crackBite = detailFade.mul(0.65).add(0.35).toVar()
      const cliffTone = graniteBase
        .mul(mix(mix(vec3(0.82, 0.82, 0.83), vec3(0.42, 0.44, 0.48), crackBite), mix(vec3(1.2, 1.18, 1.15), vec3(1.58, 1.54, 1.48), crackBite), fracture))
        .add(vec3(0.055, 0.050, 0.044).mul(freshFace)).toVar()

      if (rich) {
        const closeStone = toGranite(boulderDetail).mul(1.45)
        cliffTone.assign(mix(cliffTone, cliffTone.mul(closeStone.add(0.42)), detailFade.mul(0.38)))
      }

      const zoneShift = mix(vec3(1.09, 1.05, 1.00), vec3(0.84, 0.89, 0.95), smoothstep(-0.38, 0.48, float(broad).add(float(mid).mul(0.25))))
      const sunWarm = mix(vec3(1), vec3(1.12, 1.07, 0.99), float(sunward))
      const verticalRunoff = smoothstep(0.24, 0.70, float(broad).mul(0.6).add(float(mid).mul(0.5))).mul(smoothstep(0.22, 0.55, slope))
      const finalCliff = cliffTone.mul(zoneShift).mul(sunWarm).mul(mix(vec3(1), vec3(0.72, 0.71, 0.70), verticalRunoff.mul(0.42))).toVar()
      // #807: iron-oxide staining, the ochre and rust weathering rind on Sierra granite (and the
      // San Juans' altered volcanics), in broad patches on steep faces, from the shared fields.
      // And desert-varnish water streaks: dark lanes hanging down steep faces, one noise tap
      // stretched eight times along height (lanes ~10 m across, ~80 m long), only on rock.
      const stain = smoothstep(0.18, 0.62, float(mid).mul(0.7).sub(float(broad).mul(0.45)).add(hollow.mul(0.2)))
        .mul(smoothstep(0.2, 0.5, slope)).mul(0.55).toVar()
      finalCliff.assign(mix(finalCliff, finalCliff.mul(vec3(1.13, 0.98, 0.8)), stain))
      const streakN = fastNoise3(vec3(pN.x.mul(0.1), float(pN.y).mul(0.0125), pN.z.mul(0.1)).add(vec3(warp2.x, 0, warp2.y).mul(0.3)))
      const lane = smoothstep(0.25, 0.65, streakN.add(float(fine).mul(0.15)))
        .mul(smoothstep(0.3, 0.62, slope)).mul(float(1).sub(alpineBand.mul(0.5))).toVar()
      finalCliff.assign(finalCliff.mul(float(1).sub(lane.mul(0.34))))

      // Mossy scree & lichen-flecked pockets right along the hillside rock-to-soil collar below snowline.
      const rockCollar = rockMask.mul(float(1).sub(rockMask)).mul(4).mul(float(1).sub(smoothstep(top.mul(0.40), top.mul(0.58), y)))
      const lichenPocket = smoothstep(0.18, 0.62, float(mid).mul(0.55).add(float(fine).mul(0.45))).mul(rockCollar)
      const collarTone = mix(outCol.mul(0.74), vec3(0.22, 0.30, 0.16), lichenPocket.mul(0.55))
      const blendedCliff = mix(finalCliff, collarTone, rockCollar.mul(0.34))
      outCol.assign(mix(outCol, blendedCliff, rockMask))
    })

    // 3. Layer 1: Talus & scree fans on mid-steep slopes and high alpine fell-field, with subtle
    // mossy pockets at lower elevations so rocky hillsides knit into woodland slopes.
    If(looseAmt.greaterThan(0.005), () => {
      const talusCs = either(vec2(...MOUTH_GRAVEL_TURN), vec2(0.21, -0.14)), scaleA = either(float(MOUTH_SOIL_SCALE), float(0.11))
      const talusA = albedo(packNode, looseAt.mul(scaleA).add(warp2.mul(0.4)), looseX.mul(scaleA), looseY.mul(scaleA), int(LAYER_BOULDER_ALBEDO))
      const talusB = albedo(packNode, rot2Fn(looseAt, talusCs), rot2Fn(looseX, talusCs), rot2Fn(looseY, talusCs), either(int(LAYER_COBBLE_ALBEDO), int(LAYER_BOULDER_ALBEDO)))
      const talus = mix(talusA, talusB, smoothstep(-0.4, 0.4, float(mid)).mul(0.5).add(0.25))
      const talusCol = toGranite(alpineColour(LAYER_BOULDER_ALBEDO, talus))
        .mul(mix(vec3(0.70, 0.69, 0.65), vec3(1.16, 1.13, 1.07), smoothstep(-0.45, 0.45, float(broad).mul(0.6).add(float(mid).mul(0.4))))).toVar()
      const lowMoss = float(1).sub(smoothstep(top.mul(0.32), top.mul(0.50), y))
        .mul(smoothstep(0.10, 0.58, float(mid).mul(0.5).add(float(fine).mul(0.5))))
      talusCol.assign(mix(talusCol, talusCol.mul(vec3(0.55, 0.72, 0.48)), lowMoss.mul(0.42)))
      if (mouth && cover && bareHere) If(bareHere, () => {
        const here = terrainPbrPackReady('alpine'), even = (c: GroundNode, mean: readonly [number, number, number]) => mix(vec3(1), vec3(c).div(vec3(...mean)), here)
        talusCol.assign(mouthGravel(vec3(mouth.earth), even(talusA, SOIL_MEAN), even(talusB, GRAVEL_MEAN), cover.y, mid, fine))
      })
      outCol.assign(mix(outCol, talusCol, looseAmt))
    })

    // 4. Layer 2: Dark damp-earth waterline collar (y -0.4..+0.90 m) + shore pebble creep +
    // submerged river cobbles, eliminating any abrupt green-to-blue seam at the shoreline.
    If(yW.lessThan(0.95), () => {
      const edge = yW.add(float(mid).mul(0.18)).add(float(fine).mul(0.09)).toVar()
      const dampBand = float(1).sub(smoothstep(0.06, 0.88, edge)).toVar()
      const wetCore = float(1).sub(smoothstep(-0.12, 0.34, edge)).toVar()
      const dampMul = mix(vec3(0.60, 0.62, 0.54), vec3(0.34, 0.36, 0.31), wetCore)
      outCol.assign(mix(outCol, outCol.mul(dampMul), dampBand))

      const shorePebble = float(1).sub(smoothstep(-0.22, 0.56, edge)).toVar()
      If(shorePebble.greaterThan(0.002), () => {
        const cobCs = vec2(0.74 * 0.54, 0.67 * 0.54)
        const largeCob = albedo(packNode, rot2Fn(xz, cobCs).add(warp2.mul(0.35)), rot2Fn(dxzX, cobCs), rot2Fn(dxzY, cobCs), int(LAYER_COBBLE_ALBEDO)).toVar()
        const smallCob = albedo(packNode, xz.mul(1.22).add(warp2.mul(0.2)), dxzX.mul(1.22), dxzY.mul(1.22), int(LAYER_COBBLE_ALBEDO)).toVar()
        const cobBlend = smoothstep(-0.35, 0.45, float(mid).mul(0.7).add(luma(largeCob).sub(luma(smallCob)).mul(0.6))).toVar()
        const cobRaw = alpineColour(LAYER_COBBLE_ALBEDO, mix(smallCob, largeCob, cobBlend)).toVar()
        const cobTone = luma(cobRaw)
        const cobCol = mix(cobRaw, vec3(cobTone), 0.38)
          .mul(mix(vec3(0.30, 0.44, 0.34), vec3(0.58, 0.60, 0.54), smoothstep(-0.4, 0.5, float(broad).mul(0.55).add(float(mid).mul(0.45)))))
          .mul(mix(float(0.32), float(1.04), smoothstep(0.03, 0.24, cobTone)))
        const submerged = float(1).sub(smoothstep(-0.20, 0.04, edge))
        const bankCobble = shorePebble.mul(smoothstep(-0.25, 0.50, float(fine).mul(0.6).add(cobTone.mul(2.2)))).mul(0.65)
        const cobMask = max(submerged, bankCobble).clamp(0, 1).mul(bedLies(slope, rockMask))
        const zones = bedZones(yW.negate(), slope, float(broad), float(mid))
        const fines = mix(vec3(0.156, 0.127, 0.082), vec3(0.035, 0.043, 0.033), zones.silt)
          .mul(float(fine).mul(0.24).add(float(mid).mul(0.32)).add(cobTone.mul(0.46)).add(0.92))
        const bedCol = mix(fines, cobCol.mul(0.76), zones.stone)
        outCol.assign(mix(outCol, bedCol, cobMask))
      })
    })

    outCol.assign(outCol.mul(hollowShade(hollow)))
    return outCol
  })().toVar()
  // The normal and roughness photographs need derivatives; a mean tone is matte turf or stone.
  if (meanTone) return { colour, normalDelta: vec3(0), roughness: float(0.9), prepareMasks }

  const normRough = Fn(() => {
    // Stochastic hex-tiled normal relief + roughness (#1323), sharing pure-math helpers with albedo
    // so the normals pre-pass skips albedo taps completely while matching every hex rotation.
    const outNorm = vec3(0).toVar()
    const outRough = float(0.9).toVar()
    if (leanMobile) {
      // Pre-#1323 lean mobile turf normal: single static tap with zero band math or extra branches.
      const turfNR = sampleNormRoughGrad(packNode, turfUvB!, turfDxB!, turfDyB!, int(LAYER_TURF_NORM)).toVar()
      outNorm.assign(vec3(turfNR.x.mul(2).sub(1), 0, turfNR.y.mul(2).sub(1)).mul(1.25).mul(detailFade))
      outRough.assign(float(turfNR.z).clamp(0.80, 0.96))
    } else if (mobile) {
      const mobileNormFade = float(1).sub(smoothstep(MOBILE_TILING.normFadeNear, MOBILE_TILING.normFadeFar, camD)).toVar()
      If(rockMask.lessThan(0.995).and(mobileNormFade.greaterThan(0.01)), () => {
        const grainGone = camD.sub(float(turfGrainU.x)).mul(float(turfGrainU.y)).clamp(0, 1)
        const normSpread = grainGone.mul(grainGone).mul(24).add(1).toVar()
        const mb = mobileBandFn(xz, float(mid), float(broad)).toVar()
        const trDom = mobileBandTransformFn(mb.x).toVar()
        const uvDom = rot2Fn(xz.mul(HEX_TILING.turfUvScale), trDom.zw).add(trDom.xy)
        const dux = dxzX.mul(HEX_TILING.turfUvScale).mul(normSpread)
        const duy = dxzY.mul(HEX_TILING.turfUvScale).mul(normSpread)
        const nr = sampleNormRoughGrad(packNode, uvDom, rot2Fn(dux, trDom.zw), rot2Fn(duy, trDom.zw), int(LAYER_TURF_NORM)).toVar()
        const nDom = rot2T(nr.xy.mul(2).sub(1), trDom.z, trDom.w)
        const seamMask = smoothstep(MOBILE_TILING.seamFadeHi, MOBILE_TILING.seamFadeLo, mb.z)
        const normWeight = mobileNormFade.mul(seamMask).toVar()
        outNorm.assign(vec3(nDom.x, 0, nDom.y).mul(1.25).mul(normWeight))
        outRough.assign(mix(float(0.9), float(nr.z).clamp(0.80, 0.96), normWeight))
      })
    } else {
      If(rockMask.lessThan(0.995), () => {
        const grainGone = camD.sub(float(turfGrainU.x)).mul(float(turfGrainU.y)).clamp(0, 1)
        const normSpread = grainGone.mul(grainGone).mul(24).add(1).toVar()
        const microFade = rich ? closeGroundFade.mul(float(1).sub(smoothstep(0.82, 0.95, rockMask))).toVar() : float(0)
        const sb = hexSkewBaseFn(xz, vec2(float(mid), float(broad))).toVar()
        const hw = hexBaryWeightsFn(sb.zw).toVar()
        const baseUv = xz.mul(HEX_TILING.turfUvScale).toVar()
        const dux = dxzX.mul(HEX_TILING.turfUvScale).mul(normSpread).toVar()
        const duy = dxzY.mul(HEX_TILING.turfUvScale).mul(normSpread).toVar()
        const nrAcc = vec3(0).toVar()
        Loop({ start: 0, end: 3, type: 'int', condition: '<', name: 'hexNrm' } as never, (inputs: unknown) => {
          const { hexNrm } = inputs as { hexNrm: GroundNode }
          const wi = select(hexNrm.equal(0), hw.x, select(hexNrm.equal(1), hw.y, hw.z)).toVar()
          If(wi.greaterThan(0), () => {
            const vi = hexPickViFn(sb, hexNrm).toVar()
            const tr = hexVertexTransformFn(vi).toVar()
            const uvR = hexRotUvFn(vi, baseUv, tr, cellToUv)
            const nr = sampleNormRoughGrad(packNode, uvR, rot2Fn(dux, tr.zw), rot2Fn(duy, tr.zw), int(LAYER_TURF_NORM)).toVar()
            const nBase = rot2T(nr.xy.mul(2).sub(1), tr.z, tr.w)
            const rBase = float(nr.z).clamp(0.80, 0.96)
            if (rich) {
              const nW = nBase.toVar()
              const rW = rBase.toVar()
              If(microFade.greaterThan(0.01), () => {
                const csM = rot2Fn(tr.zw, vec2(HEX_TILING.microRotCos, HEX_TILING.microRotSin)).toVar()
                const uvM = hexRotUvFn(vi, xz.mul(HEX_TILING.turfMicroScale), vec4(tr.y.add(0.37), tr.x.add(0.71), csM.x, csM.y), cellToMicro)
                const nrM = sampleNormRoughGrad(packNode, uvM, rot2Fn(dxzX.mul(HEX_TILING.turfMicroScale), csM), rot2Fn(dxzY.mul(HEX_TILING.turfMicroScale), csM), int(LAYER_TURF_NORM)).toVar()
                nW.addAssign(rot2T(nrM.xy.mul(2).sub(1), csM.x, csM.y).mul(microFade.mul(0.95)))
                rW.assign(mix(rW, float(nrM.z).clamp(0.80, 0.96), microFade.mul(0.45)))
              })
              nrAcc.addAssign(vec3(nW.x, nW.y, rW).mul(wi))
            } else {
              nrAcc.addAssign(vec3(nBase.x, nBase.y, rBase).mul(wi))
            }
          })
        })
        outNorm.assign(vec3(nrAcc.x.mul(hw.w), 0, nrAcc.y.mul(hw.w)).mul(1.25).mul(detailFade))
        outRough.assign(nrAcc.z.clamp(0.80, 0.96))
      })
    }

    if (rich) {
      If(closeGroundFade.mul(bankPebble).greaterThan(0.01).and(rockMask.lessThan(0.95)), () => {
        const gC = float(HEX_TILING.gritRotCos), gS = float(HEX_TILING.gritRotSin)
        const gritUv = rot2(xz.mul(HEX_TILING.gritUvScale), gC, gS).add(warp2.mul(0.55))
        const gritNR = sampleNormRoughGrad(packNode, gritUv, rot2(dxzX.mul(HEX_TILING.gritUvScale), gC, gS), rot2(dxzY.mul(HEX_TILING.gritUvScale), gC, gS), int(LAYER_COBBLE_NORM)).toVar()
        const gN = rot2T(gritNR.xy.mul(2).sub(1), gC, gS)
        const gritDelta = vec3(gN.x, 0, gN.y).mul(0.95).mul(bankPebble)
        outNorm.addAssign(gritDelta.mul(closeGroundFade))
        outRough.assign(mix(outRough, float(gritNR.z).clamp(0.68, 0.90), bankPebble.mul(closeGroundFade).mul(0.28)))
      })
    }

    If(rockMask.greaterThan(0.002).and(graniteWeight.lessThan(1)), () => {
      const pMacro = vec3(pN).mul(0.0135).add(vec3(warp2.x, warp2.y, warp2.x.negate()).mul(0.05)).toVar()
      const pMed = vec3(pN).mul(0.068).add(vec3(warp2.y, warp2.x.negate(), warp2.y).mul(0.12)).toVar()
      const nMacro = triNormalRoughGradFn(packNode, pMacro, gx.mul(0.0135), gy.mul(0.0135), facing, w, int(LAYER_CLIFF_NORM)).toVar()
      const nMed = triNormalRoughGradFn(packNode, pMed, gx.mul(0.068), gy.mul(0.068), facing, w, int(LAYER_CLIFF_NORM)).toVar()
      const cliffDelta = nMacro.xyz.mul(1.10).add(nMed.xyz.mul(1.15)).toVar()
      if (rich) {
        const nClose = triNormalRoughGradFn(packNode, vec3(pN).mul(0.24), gx.mul(0.24), gy.mul(0.24), facing, w, int(LAYER_BOULDER_NORM))
        cliffDelta.addAssign(nClose.xyz.mul(0.65).mul(detailFade))
      }
      const cliffRough = mix(nMacro.w, nMed.w, 0.55).clamp(0.72, 0.96)
      outNorm.assign(mix(outNorm, cliffDelta.mul(normalFade), rockMask))
      outRough.assign(mix(outRough, cliffRough, rockMask))
    })

    If(looseAmt.greaterThan(0.005), () => {
      const talusCs = either(vec2(...MOUTH_GRAVEL_TURN), vec2(0.21, -0.14))
      const talusNR = sampleNormRoughGrad(packNode, rot2Fn(looseAt, talusCs), rot2Fn(looseX, talusCs), rot2Fn(looseY, talusCs), either(int(LAYER_COBBLE_NORM), int(LAYER_BOULDER_NORM))).toVar()
      const talusDelta = vec3(talusNR.x.mul(2).sub(1), 0, talusNR.y.mul(2).sub(1)).mul(cover ? either(gravelShare(cover.y, mid, fine).mul(0.9), float(0.85)) : 0.85).mul(normalFade)
      outNorm.assign(mix(outNorm, talusDelta, looseAmt))
      outRough.assign(mix(outRough, cover ? either(talusNR.z.clamp(0.78, 0.95), talusNR.z) : talusNR.z, looseAmt))
    })

    If(yW.lessThan(0.95), () => {
      const edge = yW.add(float(mid).mul(0.18)).add(float(fine).mul(0.09)).toVar()
      // Matte damp earth on natural slopes (0.68..0.80, never glossy plastic), smoother only on wet stones.
      const dampBand = float(1).sub(smoothstep(0.06, 0.88, edge))
      outRough.assign(mix(outRough, float(0.70), dampBand.mul(0.55)))

      const shorePebble = float(1).sub(smoothstep(-0.22, 0.56, edge)).toVar()
      If(shorePebble.greaterThan(0.002), () => {
        const cobCs = vec2(0.74 * 0.54, 0.67 * 0.54)
        const nLarge = sampleNormRoughGrad(packNode, rot2Fn(xz, cobCs).add(warp2.mul(0.35)), rot2Fn(dxzX, cobCs), rot2Fn(dxzY, cobCs), int(LAYER_COBBLE_NORM)).toVar()
        const nSmall = sampleNormRoughGrad(packNode, xz.mul(1.22).add(warp2.mul(0.2)), dxzX.mul(1.22), dxzY.mul(1.22), int(LAYER_COBBLE_NORM)).toVar()
        const cobBlend = smoothstep(-0.35, 0.45, float(mid).mul(0.7)).toVar()
        const nRotXY = rot2Fn(nLarge.xy.mul(2).sub(1), vec2(0.74, -0.67))
        const nCobXY = mix(nSmall.xy.mul(2).sub(1), nRotXY, cobBlend)
        const cobDelta = vec3(nCobXY.x, 0, nCobXY.y).mul(1.15).mul(detailFade)
        const submerged = float(1).sub(smoothstep(-0.20, 0.04, edge))
        const cobMask = max(submerged, shorePebble.mul(0.52)).clamp(0, 1).mul(bedLies(slope, rockMask))
        const cobRough = mix(float(0.68), mix(nSmall.z, nLarge.z, cobBlend).mul(0.78).clamp(0.46, 0.72), submerged)
        outNorm.assign(mix(outNorm, cobDelta, cobMask))
        outRough.assign(mix(outRough, cobRough, cobMask))
      })
    })

    return mix(vec4(0, 0, 0, 0.9), vec4(outNorm, outRough), terrainPbrPackReady('alpine'))
  })().toVar()

  return {
    colour,
    normalDelta: normRough.xyz,
    roughness: normRough.w,
    prepareMasks,
  }
}

/**
 * Triplanar KTX2 PBR shading for Sierra glacial erratics (#762).
 * Shares the Alpine 8-layer KTX2 binding (Layers 0/1 albedo + 4/5 normal/roughness) with
 * seam-shifted UVs (#784) and zero extra downloads or VRAM.
 */
export function pbrBoulderSurface(p: GroundNode, normal: GroundNode, shore: boolean, packId: TerrainPbrPackId = 'alpine'): {
  colour: GroundNode
  normalDelta: GroundNode
  roughness: GroundNode
} {
  const packNode = runtimeFor(packId).node
  const colour = Fn(() => {
    const pS = shadeAt(p)
    const up = vec3(normal).normalize()
    const w = triWeights(up)
    const pBoulder = vec3(pS).mul(0.46)
    const pJoint = vec3(pS).mul(0.15)

    const closeGrain = triAlbedoFn(packNode, pBoulder, w, int(LAYER_BOULDER_ALBEDO))
    const facets = triAlbedoFn(packNode, pJoint, w, int(LAYER_CLIFF_ALBEDO))
    const blotch = luma(closeGrain)
    const vein = luma(facets)
    const crevice = smoothstep(0.08, 0.28, vein.add(blotch.sub(0.24).mul(0.16)))
    const flake = smoothstep(0.36, 0.62, vein.add(blotch.mul(0.22)))

    const stone = toGranite(closeGrain).mul(vec3(1.22, 1.20, 1.16))
      .mul(float(0.56).add(vein.mul(1.18)))
      .mul(mix(float(0.38), float(1.0), crevice))
      .add(vec3(0.048, 0.046, 0.042).mul(flake))

    const turfHint = sampleAlbedo2D(packNode, vec2(pS.x, pS.z).mul(0.34), int(LAYER_TURF_ALBEDO))
    const lichen = smoothstep(0.28, 0.72, up.y).mul(smoothstep(0.18, 0.42, blotch)).mul(shore ? 0.14 : 0.34)
    const mossed = mix(stone, turfHint.mul(vec3(0.42, 0.56, 0.34)), lichen)

    const wet = float(1).sub(smoothstep(0.06, 0.52, float(p.y).add(blotch.sub(0.25).mul(0.22))))
    return mossed.mul(float(1).sub(wet.mul(0.42)))
  })()

  const normRough = Fn(() => {
    const pS = shadeAt(p)
    const up = vec3(normal).normalize()
    const w = triWeights(up)
    const pBoulder = vec3(pS).mul(0.46)
    const pJoint = vec3(pS).mul(0.15)
    const nBoulder = triNormalRoughFn(packNode, pBoulder, up, w, int(LAYER_BOULDER_NORM))
    const nJoint = triNormalRoughFn(packNode, pJoint, up, w, int(LAYER_CLIFF_NORM))
    const wet = float(1).sub(smoothstep(0.06, 0.52, float(p.y)))
    const normalDelta = nBoulder.xyz.mul(0.95).add(nJoint.xyz.mul(0.75))
    const roughness = max(float(0.44), mix(nBoulder.w, nJoint.w, 0.4).sub(wet.mul(0.28)))
    return vec4(normalDelta, roughness)
  })()

  return { colour, normalDelta: normRough.xyz, roughness: normRough.w }
}

/**
 * Triplanar KTX2 PBR shading for monumental grounded Alpine shoreline granite boulders and
 * cobbles (`ShoreBoulders.ts`, #762). Reuses the shared 1-binding 8-layer Alpine KTX2 array
 * (Layers 0/1/4/5 + subtle Layer 3 lichen) with `#784` seam-shifted UVs while preserving
 * per-vertex base contact AO (`aStoneAo`), dark glossy wet waterline collar, and capillary-damp zone.
 */
export function pbrShoreBoulderSurface(p: GroundNode, normal: GroundNode, stoneAo: GroundNode, packId: TerrainPbrPackId = 'alpine'): {
  colour: GroundNode
  normalDelta: GroundNode
  roughness: GroundNode
} {
  const packNode = runtimeFor(packId).node
  const colour = Fn(() => {
    const pS = shadeAt(p)
    const up = vec3(normal).normalize()
    const w = triWeights(up)
    const pBoulder = vec3(pS).mul(0.52)
    const pJoint = vec3(pS).mul(0.17)

    const closeGrain = triAlbedoFn(packNode, pBoulder, w, int(LAYER_BOULDER_ALBEDO))
    const facets = triAlbedoFn(packNode, pJoint, w, int(LAYER_CLIFF_ALBEDO))
    const blotch = luma(closeGrain)
    const vein = luma(facets)
    const crevice = smoothstep(0.08, 0.28, vein.add(blotch.sub(0.24).mul(0.16)))
    const flake = smoothstep(0.36, 0.62, vein.add(blotch.mul(0.22)))
    const crownLift = smoothstep(0.28, 0.82, up.y).mul(0.14)

    // Cool silver-grey sunlit granite with broad weathered fracture variation.
    const stone = toGranite(closeGrain).mul(vec3(1.18, 1.18, 1.16))
      .mul(float(0.58).add(vein.mul(1.14)))
      .mul(float(1).add(crownLift))
      .mul(mix(float(0.40), float(1.0), crevice))
      .add(vec3(0.042, 0.041, 0.039).mul(flake))

    // Restrained olive-grey mountain lichen on sheltered upper shoulders only.
    const turfHint = sampleAlbedo2D(packNode, vec2(pS.x, pS.z).mul(0.34), int(LAYER_TURF_ALBEDO))
    const lichen = smoothstep(0.10, 0.72, up.y).mul(smoothstep(0.22, 0.46, blotch)).mul(0.11)
    const dryStone = mix(stone, turfHint.mul(vec3(0.44, 0.56, 0.36)), lichen)

    // Strong base-seam contact AO darkening so boulders sit heavily grounded on dry or wet banks.
    const seamHeight = smoothstep(0.0, 1.0, float(stoneAo).add(blotch.sub(0.25).mul(0.16)))
    const underShade = float(0.62).add(float(0.38).mul(smoothstep(-0.35, 0.45, up.y)))
    const groundAo = seamHeight.mul(underShade)
    const grounded = mix(color(0x1f231b), dryStone, float(0.30).add(groundAo.mul(0.70)))

    // Dark glossy wet waterline rim (lake level y = 0) with organic capillary-damp zone above it.
    const waterBias = blotch.sub(0.25).mul(0.24)
    const wetRim = float(1).sub(smoothstep(0.05, 0.50, float(p.y).add(waterBias)))
    const dampZone = float(1).sub(smoothstep(0.36, 0.92, float(p.y).add(waterBias)))
    return grounded.mul(float(1).sub(wetRim.mul(0.52)).sub(dampZone.mul(0.14)))
  })()

  const normRough = Fn(() => {
    const pS = shadeAt(p)
    const up = vec3(normal).normalize()
    const w = triWeights(up)
    const pBoulder = vec3(pS).mul(0.52)
    const pJoint = vec3(pS).mul(0.17)
    const nBoulder = triNormalRoughFn(packNode, pBoulder, up, w, int(LAYER_BOULDER_NORM))
    const nJoint = triNormalRoughFn(packNode, pJoint, up, w, int(LAYER_CLIFF_NORM))
    const wetRim = float(1).sub(smoothstep(0.05, 0.50, float(p.y)))
    const dampZone = float(1).sub(smoothstep(0.36, 0.92, float(p.y)))
    // Smooth dark satin wet sheen without glittering micro-specular dots (#431).
    const normalDelta = nBoulder.xyz.mul(0.95).add(nJoint.xyz.mul(0.75)).mul(float(1).sub(wetRim.mul(0.45)))
    const baseRough = mix(nBoulder.w, nJoint.w, 0.42).clamp(0.78, 0.95)
    const roughness = max(float(0.42), baseRough.sub(wetRim.mul(0.42)).sub(dampZone.mul(0.08)))
    return vec4(normalDelta, roughness)
  })()

  return { colour, normalDelta: normRough.xyz, roughness: normRough.w }
}

/**
 * Triplanar KTX2 PBR shading for monumental 3D granite outcroppings (`TerrainOutcroppings.ts` / `outcropRecipes.ts`, #762).
 * Reuses the shared 1-binding 8-layer Alpine KTX2 array (Layers 0/1 albedo + 4/5 normal/roughness + subtle
 * Layer 3 lichen/soil hint) with `#784` seam-shifted UVs and zero extra downloads or VRAM.
 * Matches `pbrAlpineTerrainSurface` cliff tones so 3D spurs, monoliths and hillside shelves knit seamlessly
 * into the surrounding granite walls while carrying base contact AO and snow/ice on flat upper ledges.
 */
export function pbrOutcropSurface(
  p: GroundNode,
  normal: GroundNode,
  outcropAo: GroundNode,
  snowLine: GroundNode,
  zoneTopU: GroundNode,
  packId: TerrainPbrPackId = 'alpine',
): {
  colour: GroundNode
  normalDelta: GroundNode
  roughness: GroundNode
} {
  const packNode = runtimeFor(packId).node
  // #807 pass 2: the snow cover once per fragment, shared by colour and roughness (it was built in
  // both, about nine noise taps twice). Both read it at the material's top level, never inside a
  // branch, so the one declaration is in scope for both.
  const snowShared = rockSnowCover(shadeAt(p), vec3(normal).normalize(), outcropAo, snowLine, zoneTopU,
    cameraPosition.distance(p)).toVar('outcropSnowCover')
  const colour = Fn(() => {
    const pS = shadeAt(p)
    const up = vec3(normal).normalize()
    const w = triWeights(up)
    const dist = cameraPosition.distance(p).toVar()
    const closeFade = float(1).sub(smoothstep(45, 220, dist))

    // Dual-scale granite cliff + weathered boulder sampling so 15–50 m crags read crisply from 600 m down to 6 m.
    const pMacro = vec3(pS).mul(0.024)
    const pMed = vec3(pS).mul(0.095)
    const cliffMacro = triAlbedoFn(packNode, pMacro, w, int(LAYER_CLIFF_ALBEDO)).toVar()
    const boulderMed = triAlbedoFn(packNode, pMed, w, int(LAYER_BOULDER_ALBEDO)).toVar()
    const macroLuma = luma(cliffMacro).toVar()
    const medLuma = luma(boulderMed).toVar()

    const combinedRaw = mix(cliffMacro, boulderMed, float(0.38).add(closeFade.mul(0.22))).toVar()
    const graniteBase = toGranite(combinedRaw).mul(vec3(1.06, 1.04, 1.00)).toVar()
    const fracture = smoothstep(0.14, 0.44, macroLuma.mul(0.55).add(medLuma.mul(0.45)))
    const freshFace = smoothstep(0.36, 0.72, medLuma.mul(0.65).add(macroLuma.mul(0.35)))
    const crownLift = smoothstep(0.32, 0.88, up.y).mul(0.08)

    const cliffTone = graniteBase
      .mul(mix(vec3(0.42, 0.44, 0.48), vec3(1.42, 1.39, 1.35), fracture))
      .mul(float(1).add(crownLift))
      .add(vec3(0.032, 0.030, 0.027).mul(freshFace))

    // Subtle olive-grey mountain lichen on lower-elevation sheltered ledges below the snowline.
    const belowSnow = float(1).sub(smoothstep(float(snowLine).sub(50), float(snowLine).add(25), float(p.y)))
    const turfHint = sampleAlbedo2D(packNode, vec2(pS.x, pS.z).mul(0.22), int(LAYER_TURF_ALBEDO))
    const lichen = smoothstep(0.20, 0.72, up.y).mul(smoothstep(0.20, 0.46, medLuma)).mul(belowSnow).mul(0.15)
    const dryStone = mix(cliffTone, turfHint.mul(vec3(0.46, 0.58, 0.36)), lichen)

    // Strong grounded base contact AO + subtle soil/talus creep right at the buried root below snowline.
    const seam = smoothstep(0.0, 1.0, float(outcropAo).add(medLuma.sub(0.25).mul(0.14)))
    const underShade = float(0.64).add(float(0.36).mul(smoothstep(-0.35, 0.45, up.y)))
    const aoFactor = float(0.34).add(seam.mul(underShade).mul(0.66))
    const footSoil = float(1).sub(smoothstep(0.02, 0.24, float(outcropAo))).mul(belowSnow).mul(0.36)
    const grounded = mix(dryStone, color(0x3a382d), footSoil).mul(aoFactor)

    // Snow on benches, tops and in upward-facing crevices, its edges cutting across facets (#807).
    const snowMask = snowShared
    const snowTone = rockSnowColour(pS, outcropAo, dist).mul(float(0.94).add(smoothstep(0.12, 0.42, macroLuma).mul(0.06)))
    return mix(grounded, snowTone, snowMask)
  })()

  const normRough = Fn(() => {
    const pS = shadeAt(p)
    const up = vec3(normal).normalize()
    const w = triWeights(up)
    const dist = cameraPosition.distance(p).toVar()
    const normalFade = float(1).sub(smoothstep(450, 1050, dist))
    const closeFade = float(1).sub(smoothstep(45, 220, dist))

    const nMacro = triNormalRoughFn(packNode, vec3(pS).mul(0.024), up, w, int(LAYER_CLIFF_NORM)).toVar()
    const nMed = triNormalRoughFn(packNode, vec3(pS).mul(0.095), up, w, int(LAYER_BOULDER_NORM)).toVar()
    const snowMask = snowShared
    // Snow fills the granite's cracks: its relief is a quarter of the rock's beneath it.
    const normalDelta = nMacro.xyz.mul(1.05).add(nMed.xyz.mul(float(0.65).add(closeFade.mul(0.35)))).mul(normalFade)
      .mul(float(1).sub(snowMask.mul(0.75)))
    const baseRough = mix(nMacro.w, nMed.w, 0.48).clamp(0.74, 0.96)
    const roughness = max(float(0.56), baseRough.sub(snowMask.mul(0.14)))
    return vec4(normalDelta, roughness)
  })()

  return { colour, normalDelta: normRough.xyz, roughness: normRough.w }
}
