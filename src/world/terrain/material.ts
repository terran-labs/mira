/**
 * Terrain shading in TSL: zero binary assets, everything from world position, the vertex normal,
 * a per-vertex volcanic mask, and a rolling high-resolution procedural RoadField DataTexture.
 *
 *  - dusty red-orange / tropical / alpine / badlands / lunar / obsidian ground by biome palette
 *  - banded rock on steep slopes and basalt on volcano flanks
 *  - crisp sci-fi composite roads (zero painted stripes) and parallel wheel tracks (zero grid diamonds)
 *  - circular biome-matched textured staging surfaces around every materialization pad
 */
import { BASALT, CLIFF, GRANITE_FACE, INLAND_WATER_FEATHER, ROCK_NOISE, cliffSpan, cliffStart } from './rockCover'
import { RUT_HALF_TRACK } from './ruts'
import { bankGround } from './lavaBanks'
import { shadeRiverBed } from '../water/riverBed'
import { longFrames } from '../../core/longFrames'
import { deferTextureDispose } from '../../core/textureLifecycle'
import * as THREE from 'three/webgpu'
import {
  Fn, If, Loop, atan, attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, color, cos, dot, float, floor, inverseSqrt, max, min, mix, mod as wrap,
  normalGeometry, normalView, normalViewGeometry, positionView, positionWorld, pow, renderGroup, select, sin, smoothstep, step, texture, time,
  uniform, uniformArray, vec2, vec3, vec4, viewportSize, wgslFn, length, round,
} from 'three/tsl'
import { enableF16, fastNoise3 as mx_noise_float, useShaderF16 } from '../../core/shaderF16'
import { shadeAt } from './seamShift'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { applyCurve } from '../curve'
import { paletteFor } from './palettes'
import { glacialSurface as orbitalSurface } from '../sky/glacialOrbitNodes'
import { LOOK_GLACIAL, type GlacialFieldPhases } from './glacialFields'
import { GLACIAL_ROCK_LOOK } from './glacialGround'
import {
  glacialHoldNode, glacialInhomogeneity, glacialLand, glacialMilkyIce, glacialRock, glacialSignals, glacialSnowColour, glacialSurface,
} from './glacialMaterial'
import type { GroundReading } from './clipmapField'
import { acrossWind, sastrugi, snowSunGlint } from './sastrugi'
import { setSnowIndentWorldSize, snowIndentSlopeNode } from './snowIndents'
import { snowDeformCompiled, snowDeformFragmentNode, type SnowDeformFragmentResult } from './snowDeform'
import {
  DESERT_WIND, LOOK_DESERT_SAND, applyAeolianSandColor, applyAeolianSandRoughness, makeAeolianSandSignal, uSandCraft,
} from './aeolianSand'
import { applyFireHistory } from './fireHistoryShading'
import { firePavement, fireSoil, fireSpecular } from './fireReflection'
import { exposedGlass, openGlass, openGlassLighting, volcanicRifts } from './volcanicRifts'
import { PAD_SURFACE_RADIUS, ROAD_WIDTH } from './roadConstants'
import { PLANET_ROAD_SURFACES, rasterCauseway, roadSurfacePaletteFor, volcanicMasonry } from './routeSurface'
import type { Road } from './roads'
import { LOOK_ALPINE, isLandlocked, terrainRoadStyle } from './settings'
import { waterBodiesOf } from '../water/waterBody'
import { alpineIceLine } from './alpineIce'
import { SHORE_SNOW, SHORE_ROUGHNESS } from './iceShore'
import type { TerrainData } from './generate'
import { wrapDelta } from '../../../shared/wrap'
import { GRANITE_FRACTURE } from './alpineGranite'
import { sameValue } from './groundTiles'
import { ascentGranite, ascentGraniteColour, ascentRoadWeather, ascentSnow } from './alpineAscentMaterial'
import { graniteFace, graniteGrain, lakeBedMean, sierraJointInputs, sierraLandColour, sierraShelfSnow, sierraStone } from './graniteRock'
import {
  alpinePlantSoil, ensureTerrainPbrPackLoaded, onTerrainPbrStateChange, pbrAlpineSurface, pbrRocksActive,
  setResidentTerrainPbrPack, terrainPbrPackNode, terrainPbrPackReady,
  type PbrAlpineSurfaceResult,
} from './pbrTerrainPacks'
import { TERRAIN_PBR_PACKS, TERRAIN_PBR_PACK_IDS, terrainPbrPackFor, type TerrainPbrPackId } from './pbrTerrainPackRegistry'
import { pbrLayeredGroundSurface, type LayeredGroundZones } from './pbrLayeredGround'
import { MIRE_MUD_DROWNED, mireGroundZones } from './mireZones'
import { zoneGroundColour, zoneIceLine, zoneLedgeSnow, zoneSnow, zoneSnowOn, zoneTalus, zoneTalusAmount, zoneSnowAspect, zoneSnowColour, zoneSnowHold, zoneSnowLine, zoneSnowSoftness, zoneTint, zoneWeights, zoneWindScour } from './elevationZonesShader'
import { defineParam, params } from '../../../shared/params'
import { alpineGranite, alpineRoadLook, terrainBedBreakup, terrainBedDip, terrainBedJoints, terrainBedThrow, terrainCliffGeology, terrainMacroNormalsAA, terrainMarsRealism, terrainWetShores } from '../../../shared/previewParams'
import { BED_BREAK, BED_LOOKS, FAULT_CRACK, JOINT_PIXELS, bandPhaseOf, bandRunFn, bedBlockFn, bedJointFn, bedMoveFn, bedShareFn, bedStateFn, bedWideFn, dipSlope, packBedsFn, partingOpenFn, rockBlocksFn } from './bedBreakup'
import {
  LOOK_MARS, MARS_BASALT_ROUGHNESS, MARS_BEDS, MARS_COLORS, MARS_CROSS, MARS_DUST_ROUGHNESS, MARS_FINE_AMP, MARS_FINE_FREQ,
  MARS_FINE_REACH, MARS_MEGA_AMP, MARS_MEGA_FREQ, MARS_MEGA_REACH, MARS_RIPPLE_SLOPE_HI, MARS_RIPPLE_SLOPE_LO,
  MARS_WIND, marsRealismActive,
} from './marsRegolith'
import { marsBasalt, marsRockRoughness, marsSandDrift, marsWallColour, marsWallRelief } from './marsStrata'
import {
  BADLANDS_ALKALI_ROUGHNESS, BADLANDS_BASALT_ROUGHNESS, BADLANDS_PROVINCE_COLORS,
  KALRAITH_GLASS_COVER, KALRAITH_OBSIDIAN_COLORS, KALRAITH_OBSIDIAN_GLOSS, KALRAITH_SOIL_ROAD_COLORS, LOOK_BADLANDS, LOOK_KALRAITH,
} from './regionalGeology'
import {
  BED_BARE, BED_CAST, BED_HARD, BED_SLOPE_FROM, BED_UNEVEN, BED_WAVE, GEOLOGY_FADE, GEOLOGY_REACH, GRAIN_ALBEDO, GRAIN_ROUGHNESS, LIP_FADE, LIP_ROUND, NOSE_HEIGHT, NOSE_ROUND,
  ROUGHNESS_MAX, ROUGHNESS_MIN, geologyStyle, geologyTier,
} from './cliffGeology'
import {
  BUTTRESS_HEIGHT, CRAG_FREQUENCY, CRAG_HEIGHT, MACRO_FADE, MACRO_FROM, MACRO_FULL, MACRO_GAIN, MACRO_TO, SPECULAR_AA_CAP, SPECULAR_AA_GAIN,
  STRATA_BIG, STRATA_FREQUENCY, STRATA_HEIGHT, STRATA_MID, STRATA_RATE,
} from './macroRelief'
import { caveAccessAt, daylightAt, setSunWall } from '../sky/terminatorNodes'
import { caveInside, caveMinimumRadiance, setHillSkyShare, setTerrainSkyHeight } from './caves/skyAccessNodes'
import { greenLook, mouthCover, mouthDust, mouthEarth, mouthEarthOf, mouthFresh, mouthMoss } from './caves/mouthGround'
import { graniteSurfaceNodes, outdoorMinimum } from './alpineCliffs/surface'
import { SNOW_SHARE, SNOW_TINT, subsurfaceU, WET_FEATHER, WET_FULL_SHARE, WET_GAIN, WET_POWER, WET_REACH, WET_REACH_LEAST, WET_ROUGHNESS, WET_UNDER_FROM, WET_UNDER_GONE, useSubsurfaceLighting, wetShoresActive, wetShoresSetting } from './surfaceLook'
import { waterSeaFrozen } from '../water/params'
import { useAdaptiveRoughEnvironment } from './vegBlend'
import { levelNumber, presetCell, qualityLevel, qualityProfile, resolvedQualityProfile } from '../../core/quality'
import { flashSwitches } from '../../core/flashSwitches'
import { sampleDdgiNode } from '../../fx/gi/ddgiNodes'
import { ddgiCompiledEnabled, gfxDdgi } from '../../fx/gi/ddgiParams'
import { lavaPackFits } from '../../core/textureBudget'

/** The ground maps a pack can name (`LayeredGroundLook.zones`). */
const LAYERED_ZONES: Readonly<Record<'mire', LayeredGroundZones>> = { mire: { at: mireGroundZones, drowned: MIRE_MUD_DROWNED } }

const R = { group: 'Terrain', scope: 'client', default: 1, min: 0, max: 1, step: 0.01 } as const
/** Centimetre to decimetre grain in the normal near the camera, gone by 60 m; ripples on sand. */
export const terrainDetailNormal = defineParam({ ...R, id: 'terrain.detailNormal', label: 'Ground: close-up grain' })
/** Roughness by zone (rock, ash, road) and glitter on sand and snow. Half by default since 30 November 2026. */
export const terrainSurfaceResponse = defineParam({ ...R, default: 0.5, id: 'terrain.surfaceResponse', label: 'Ground: surface response and glitter' })
/** Hue and value drift every few hundred metres. */
export const terrainMacroColour = defineParam({ ...R, id: 'terrain.macroColour', label: 'Ground: large colour variation' })
/** One accent colour per planet, used sparingly. */
export const terrainAccent = defineParam({ ...R, id: 'terrain.accent', label: 'Ground: accent colour' })
/** Iron oxide follows the broken rock beds on Fire (#643). */
export const volcanicAccentBands = defineParam<number>({
  ...R, default: 1, id: 'terrain.volcanicAccentBands',
  label: 'Volcanic mineral accent: iron oxide seams along rock beds',
})
/** Effective volcanic rock-bed seam weight for biome `look` and slider `setting` (0 on every non-Volcanic world). */
export function volcanicAccentBandWeight(look: number, setting: number): number {
  if (look !== 0 || !Number.isFinite(setting)) return 0
  return Math.min(1, Math.max(0, setting))
}
export const terrainRelief = defineParam({ ...R, id: 'terrain.relief', label: 'Ground: relief strength', default: 0.2 })
export const terrainCliffRelief = defineParam({ ...R, id: 'terrain.cliffRelief', label: 'Ground: cliff rock relief', default: 0.35 })
/** Cliff geology (cliffGeology.ts, issue 448): what a level draws (0 none, 1 beds, 2 all; the quality level sets it) and how strongly its ledges tilt the light. */
export const terrainCliffGeologyDetail = defineParam({ id: 'terrain.cliffGeologyDetail', label: 'Ground: cliff geology detail (0 none, 1 beds, 2 full)', group: 'Terrain', scope: 'client', default: 2, min: 0, max: 2, step: 1 })
export const terrainCliffGeologyRelief = defineParam({ id: 'terrain.cliffGeologyRelief', label: 'Ground: cliff geology ledge relief', group: 'Terrain', scope: 'client', default: 1, min: 0, max: 3, step: 0.05 })
/**
 * How wide and how broken the borders between ground zones are (#254): soil to cliff rock, shore to
 * inland ground, basalt to soil, meadow to tundra to snow. 0 is the tight single band each had
 * before; 1 is the widest. The midpoint of every band stays where it was, so the CPU's reading of
 * the surface (surface.ts) still names the same ground.
 */
export const terrainBlendWidth = defineParam({ ...R, default: 0.6, id: 'terrain.blendWidth', label: 'Ground: zone transition width' })
/** Loose stones and bare soil in the band where soil gives way to cliff rock. 0 for none. */
export const terrainScree = defineParam({ ...R, default: 0.5, id: 'terrain.scree', label: 'Ground: scree at cliff feet' })
/** Metres the pad's staging apron takes to fade into the ground, with a ragged edge. 0 is the old crisp ring. */
export const terrainPadFeather = defineParam({ ...R, default: 5, max: 10, step: 0.1, id: 'terrain.padFeather', label: 'Ground: pad apron feather (m)' })
/** Trodden dust and grit thinning outward beyond the pad's apron. 0 for none. */
export const terrainPadShoulder = defineParam({ ...R, default: 0.5, id: 'terrain.padShoulder', label: 'Ground: pad dust shoulder' })
const RICH = [terrainDetailNormal, terrainSurfaceResponse, terrainMacroColour, terrainAccent]

const MAX_PADS = 1
const ROAD_TEX_N = 512
const ROAD_TEX_ROW_BYTES = ROAD_TEX_N * 4
const MAX_ROAD_DIRTY_RECTS = 16
const STYLE_N = 256
const ROAD_TEX_CELL = 0.375
const INV_ROAD_TEX_CELL = 1 / ROAD_TEX_CELL
const ROAD_TEX_HALF = ROAD_TEX_N / 2
const ROAD_TEX_SPAN = ROAD_TEX_N * ROAD_TEX_CELL // 192 m toroidal window (96 m radius)
// Re-centre in 16-texel (6.0 m) blocks: leaves >=90 m valid radius around the camera (shader samples <88 m)
// while cutting 1 MB DataTexture uploads and strip rasterization by >10x while driving.
const ROAD_TEX_HYSTERESIS = 16
const ROAD_TEX_MASK = ROAD_TEX_N - 1
const ROAD_FIELD_MAX_DIST = 14.0
const ROAD_ALONG_PERIOD = 16.0
const ROAD_CLEAR_U32 = new Uint32Array(new Uint8Array([255, 128, 128, 0]).buffer)[0]
const ROAD_ALPHA_U32 = new Uint32Array(new Uint8Array([0, 0, 0, 255]).buffer)[0]

const mod = (a: number, n: number): number => ((a % n) + n) % n

interface RoadSegment {
  ax: number
  az: number
  dx: number
  dz: number
  invLen2: number
  len: number
  along0: number
  phaseScale: number
}

interface RoadSlice {
  cx: number
  cz: number
  hx: number
  hz: number
  segs: RoadSegment[]
}

interface RoadTexBackend {
  isWebGPUBackend?: boolean
  device?: { queue: { writeTexture(dest: GPUTexelCopyTextureInfo, data: BufferSource, layout: GPUTexelCopyBufferLayout, size: GPUExtent3DDict): void } }
  has?(object: object): boolean
  get?(object: object): { texture?: GPUTexture }
}

// Round only the paint. A quadratic through the midpoints either side of
// each kink stays inside the graded strip. Keep long segments straight
// beyond 3 m from the corner and leave the extended seam endpoints alone.
export function roundedRutPoints(points: Road['points']) {
  const last = points.length - 1
  if (last < 2) return points
  const loop = points[0].x === points[last].x && points[0].z === points[last].z
  const result: { x: number; z: number }[] = []
  const end = loop ? last : last + 1
  for (let i = 0; i < end; i++) {
    const p = points[i]
    if (!loop && (i === 0 || i === last)) { result.push(p); continue }
    const a = points[i ? i - 1 : last - 1], b = points[i + 1]
    const ax = a.x - p.x, az = a.z - p.z, bx = b.x - p.x, bz = b.z - p.z
    const incoming = Math.hypot(ax, az), outgoing = Math.hypot(bx, bz)
    const reach = Math.min(3, incoming / 2, outgoing / 2)
    // Already straight to within three degrees.
    if (!reach || ax * bx + az * bz < -0.9986 * incoming * outgoing) { result.push(p); continue }
    const u = reach / incoming, v = reach / outgoing
    for (let j = 0; j <= 4; j++) {
      const t = j / 4, left = u * (1 - t) ** 2, right = v * t * t
      result.push({ x: p.x + left * ax + right * bx, z: p.z + left * az + right * bz })
    }
  }
  if (loop) result.push(result[0])
  return result
}

/** Everything a RoadField reads of these roads, in a list of its own: where they run, and what they are laid with. */
function roadTracks(roads: readonly Road[], worldSize: number): Float64Array {
  const out = [worldSize]
  for (const road of roads) {
    out.push(road.points.length, road.closed ? 1 : 0, road.roundedRuts ? 1 : 0, road.surface === 'causeway' ? 1 : 0)
    for (const p of road.points) out.push(p.x, p.z)
  }
  return Float64Array.from(out)
}

/**
 * Rolling high-resolution toroidal DataTexture around the camera storing exact sub-metre
 * distance to the nearest road centreline (R) and seamless longitudinal phase (G=cos, B=sin).
 * The first 256 by 256 alpha texels hold the whole world's causeway weights. Their coordinates
 * are fixed while the RGB window rolls around the camera.
 */
export class RoadField {
  readonly data = new Uint8Array(ROAD_TEX_N * ROAD_TEX_N * 4)
  private readonly data32 = new Uint32Array(this.data.buffer)
  readonly texture = new THREE.DataTexture(this.data, ROAD_TEX_N, ROAD_TEX_N, THREE.RGBAFormat, THREE.UnsignedByteType)
  private hasStyles = false
  private readonly bestD2 = new Float32Array(ROAD_TEX_N * ROAD_TEX_N)
  private readonly bestTheta = new Float64Array(ROAD_TEX_N * ROAD_TEX_N)
  private readonly touchedSlots = new Int32Array(ROAD_TEX_N * ROAD_TEX_N)
  private slices: RoadSlice[] = []
  /** What the slices were cut from (roadTracks). */
  private tracks: Float64Array | undefined
  private worldSize = 2048
  private ox = NaN
  private oz = NaN
  private cleared = false
  private readonly dirtyRects = new Int16Array(MAX_ROAD_DIRTY_RECTS * 4)
  private dirtyCount = 0
  private fullDirty = false
  private subWrites = false
  private lastGpuTex: GPUTexture | null = null
  // Reusable packed buffer for vertical strips (w < ROAD_TEX_N) so Dawn's writeTexture IPC
  // copies only w * h * 4 bytes instead of striding ROAD_TEX_ROW_BYTES * height (~1 MiB/column).
  private stripScratch = new Uint32Array(ROAD_TEX_N * 32)
  private readonly dest = { texture: null as unknown as GPUTexture, origin: { x: 0, y: 0 } }
  private readonly layout = { offset: 0, bytesPerRow: ROAD_TEX_ROW_BYTES }
  private readonly size = { width: ROAD_TEX_N, height: ROAD_TEX_N }

  constructor() {
    const t = this.texture
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    t.magFilter = t.minFilter = THREE.LinearFilter
    t.generateMipmaps = false
    this.clearAll()
    t.needsUpdate = true
  }

  private pushDirtyRect(x: number, y: number, w: number, h: number): void {
    if (this.fullDirty || w <= 0 || h <= 0) return
    if (this.dirtyCount >= MAX_ROAD_DIRTY_RECTS) {
      this.fullDirty = true
      this.dirtyCount = 0
      return
    }
    const o = this.dirtyCount++ * 4
    this.dirtyRects[o] = x
    this.dirtyRects[o + 1] = y
    this.dirtyRects[o + 2] = w
    this.dirtyRects[o + 3] = h
  }

  private markWorldRect(ix0: number, iz0: number, ix1: number, iz1: number): void {
    if (this.fullDirty) return
    const spanX = ix1 - ix0 + 1
    const spanZ = iz1 - iz0 + 1
    if (spanX >= ROAD_TEX_N && spanZ >= ROAD_TEX_N) {
      this.fullDirty = true
      this.dirtyCount = 0
      return
    }
    const sx = ix0 & ROAD_TEX_MASK
    const x1 = spanX >= ROAD_TEX_N ? 0 : sx
    const w1 = spanX >= ROAD_TEX_N ? ROAD_TEX_N : Math.min(spanX, ROAD_TEX_N - sx)
    const w2 = spanX >= ROAD_TEX_N ? 0 : spanX - w1

    const sz = iz0 & ROAD_TEX_MASK
    const y1 = spanZ >= ROAD_TEX_N ? 0 : sz
    const h1 = spanZ >= ROAD_TEX_N ? ROAD_TEX_N : Math.min(spanZ, ROAD_TEX_N - sz)
    const h2 = spanZ >= ROAD_TEX_N ? 0 : spanZ - h1

    this.pushDirtyRect(x1, y1, w1, h1)
    if (w2 > 0) this.pushDirtyRect(0, y1, w2, h1)
    if (h2 > 0) {
      this.pushDirtyRect(x1, 0, w1, h2)
      if (w2 > 0) this.pushDirtyRect(0, 0, w2, h2)
    }
  }

  private commitDirty(): void {
    if (this.subWrites) return
    this.texture.needsUpdate = true
    this.fullDirty = false
    this.dirtyCount = 0
  }

  /**
   * Flush only the modified toroidal strips straight into the WebGPU texture instead of
   * re-uploading all 1 MiB on every 6 m scroll step. WebGL 2 and first-frame WebGPU keep
   * Three.js's full DataTexture upload via `needsUpdate`.
   */
  upload(renderer: { backend?: unknown }): void {
    const backend = renderer.backend as RoadTexBackend | undefined
    if (!backend?.isWebGPUBackend || !backend.device || !backend.has?.(this.texture)) return
    const gpu = backend.get?.(this.texture)?.texture
    if (!gpu) return
    if (this.lastGpuTex && this.lastGpuTex !== gpu) {
      this.fullDirty = true
      this.dirtyCount = 0
    }
    this.lastGpuTex = gpu
    this.subWrites = true
    if (!this.fullDirty && this.dirtyCount === 0) return
    const queue = backend.device.queue
    const dest = this.dest, layout = this.layout, size = this.size, data = this.data
    dest.texture = gpu
    if (this.fullDirty) {
      dest.origin.x = 0
      dest.origin.y = 0
      layout.offset = 0
      layout.bytesPerRow = ROAD_TEX_ROW_BYTES
      size.width = ROAD_TEX_N
      size.height = ROAD_TEX_N
      queue.writeTexture(dest, data, layout, size)
      this.fullDirty = false
      this.dirtyCount = 0
      return
    }
    const rects = this.dirtyRects
    const src32 = this.data32
    for (let i = 0; i < this.dirtyCount; i++) {
      const o = i * 4
      const x = rects[o], y = rects[o + 1], w = rects[o + 2], h = rects[o + 3]
      dest.origin.x = x
      dest.origin.y = y
      size.width = w
      size.height = h
      if (w === ROAD_TEX_N) {
        layout.offset = y * ROAD_TEX_ROW_BYTES
        layout.bytesPerRow = ROAD_TEX_ROW_BYTES
        queue.writeTexture(dest, data, layout, size)
      } else {
        const need = w * h
        if (need > this.stripScratch.length) this.stripScratch = new Uint32Array(need)
        const scratch = this.stripScratch
        for (let r = 0; r < h; r++) {
          const srcOff = (y + r) * ROAD_TEX_N + x
          scratch.set(src32.subarray(srcOff, srcOff + w), r * w)
        }
        layout.offset = 0
        layout.bytesPerRow = w * 4
        queue.writeTexture(dest, scratch.subarray(0, need), layout, size)
      }
    }
    this.dirtyCount = 0
  }

  private clearAll(): void {
    const maxD2 = ROAD_FIELD_MAX_DIST * ROAD_FIELD_MAX_DIST
    this.bestD2.fill(maxD2)
    if (this.hasStyles) {
      for (let z = 0; z < ROAD_TEX_N; z++) this.clearRow(z * ROAD_TEX_N, 0, ROAD_TEX_N)
    } else this.data32.fill(ROAD_CLEAR_U32)
    this.cleared = true
  }

  /** False when these are the roads it holds already. A brush stroke makes a world's roads again, and nearly always the same ones: what is drawn of them stays (#542). */
  setRoads(roads: readonly Road[], worldSize: number): boolean {
    const tracks = roadTracks(roads, worldSize)
    if (sameValue(this.tracks, tracks)) return false
    this.tracks = tracks
    this.worldSize = Math.max(256, worldSize)
    const hasStyles = roads.some(road => road.surface === 'causeway')
    if (hasStyles || this.hasStyles) {
      const style = new Uint8Array(STYLE_N * STYLE_N)
      rasterCauseway(roads, this.worldSize, STYLE_N, style)
      for (let z = 0; z < STYLE_N; z++) for (let x = 0; x < STYLE_N; x++) {
        this.data[4 * (z * ROAD_TEX_N + x) + 3] = style[z * STYLE_N + x]
      }
      this.fullDirty = true
      this.dirtyCount = 0
      this.commitDirty()
    }
    this.hasStyles = hasStyles
    const slices: RoadSlice[] = []
    for (const road of roads) {
      const pts = road.roundedRuts ? roundedRutPoints(road.points) : road.points
      const segCount = road.closed ? pts.length : pts.length - 1
      if (segCount <= 0) continue

      const cumLen = new Float64Array(segCount + 1)
      for (let s = 0; s < segCount; s++) {
        const a = pts[s]
        const b = pts[(s + 1) % pts.length]
        const dx = b.x - a.x, dz = b.z - a.z
        cumLen[s + 1] = cumLen[s] + Math.sqrt(dx * dx + dz * dz)
      }
      const totalLen = cumLen[segCount]
      const closedCycles = Math.max(1, Math.round(totalLen / ROAD_ALONG_PERIOD))
      const phaseScale = road.closed && totalLen > 1
        ? (Math.PI * 2 * closedCycles) / totalLen
        : (Math.PI * 2) / ROAD_ALONG_PERIOD

      for (let start = 0; start < segCount; start += 16) {
        const end = Math.min(segCount, start + 16)
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
        const segs: RoadSegment[] = []
        for (let s = start; s < end; s++) {
          const a = pts[s]
          const b = pts[(s + 1) % pts.length]
          const dx = b.x - a.x
          const dz = b.z - a.z
          const len2 = dx * dx + dz * dz
          if (len2 < 1e-6) continue
          const len = Math.sqrt(len2)
          if (a.x < minX) minX = a.x
          if (a.x > maxX) maxX = a.x
          if (b.x < minX) minX = b.x
          if (b.x > maxX) maxX = b.x
          if (a.z < minZ) minZ = a.z
          if (a.z > maxZ) maxZ = a.z
          if (b.z < minZ) minZ = b.z
          if (b.z > maxZ) maxZ = b.z
          segs.push({ ax: a.x, az: a.z, dx, dz, invLen2: 1 / len2, len, along0: cumLen[s], phaseScale })
        }
        if (segs.length > 0) {
          slices.push({
            cx: (minX + maxX) * 0.5,
            cz: (minZ + maxZ) * 0.5,
            hx: (maxX - minX) * 0.5,
            hz: (maxZ - minZ) * 0.5,
            segs,
          })
        }
      }
    }
    this.slices = slices
    this.ox = NaN
    this.oz = NaN
    if (slices.length === 0 && !this.cleared) {
      this.clearAll()
      this.fullDirty = true
      this.dirtyCount = 0
      this.commitDirty()
    }
    return true
  }

  /** Sample the rasterized distance stored at world `(x, z)` inside the current window. For tests. */
  distAt(x: number, z: number): number {
    const ix = Math.floor(x * INV_ROAD_TEX_CELL) & ROAD_TEX_MASK
    const iz = Math.floor(z * INV_ROAD_TEX_CELL) & ROAD_TEX_MASK
    return (this.data[(iz * ROAD_TEX_N + ix) * 4] / 255) * ROAD_FIELD_MAX_DIST
  }

  update(camX: number, camZ: number): void {
    if (!Number.isFinite(camX) || !Number.isFinite(camZ)) return
    if (this.slices.length === 0 && this.cleared) return
    const nx = Math.floor(camX * INV_ROAD_TEX_CELL) - ROAD_TEX_HALF
    const nz = Math.floor(camZ * INV_ROAD_TEX_CELL) - ROAD_TEX_HALF
    if (
      Number.isFinite(this.ox) && Number.isFinite(this.oz)
      && Math.abs(nx - this.ox) < ROAD_TEX_HYSTERESIS
      && Math.abs(nz - this.oz) < ROAD_TEX_HYSTERESIS
    ) return
    const start = longFrames.start()
    const dx = nx - this.ox
    const dz = nz - this.oz
    if (!Number.isFinite(dx) || !Number.isFinite(dz) || Math.abs(dx) >= ROAD_TEX_N || Math.abs(dz) >= ROAD_TEX_N) {
      this.stampRect(nx, nz, nx + ROAD_TEX_N - 1, nz + ROAD_TEX_N - 1)
      this.fullDirty = true
      this.dirtyCount = 0
    } else {
      if (dx > 0) {
        this.stampRect(this.ox + ROAD_TEX_N, nz, nx + ROAD_TEX_N - 1, nz + ROAD_TEX_N - 1)
        this.markWorldRect(this.ox + ROAD_TEX_N, nz, nx + ROAD_TEX_N - 1, nz + ROAD_TEX_N - 1)
      } else if (dx < 0) {
        this.stampRect(nx, nz, this.ox - 1, nz + ROAD_TEX_N - 1)
        this.markWorldRect(nx, nz, this.ox - 1, nz + ROAD_TEX_N - 1)
      }
      const rx0 = Math.max(nx, this.ox)
      const rx1 = Math.min(nx + ROAD_TEX_N - 1, this.ox + ROAD_TEX_N - 1)
      if (rx0 <= rx1) {
        if (dz > 0) {
          this.stampRect(rx0, this.oz + ROAD_TEX_N, rx1, nz + ROAD_TEX_N - 1)
          this.markWorldRect(rx0, this.oz + ROAD_TEX_N, rx1, nz + ROAD_TEX_N - 1)
        } else if (dz < 0) {
          this.stampRect(rx0, nz, rx1, this.oz - 1)
          this.markWorldRect(rx0, nz, rx1, this.oz - 1)
        }
      }
    }
    this.ox = nx
    this.oz = nz
    this.commitDirty()
    longFrames.end('terrain.roadField', start)
  }

  /** Clear the rolling RGB without touching the fixed world map in alpha. */
  private clearRow(row: number, start: number, end: number): void {
    let i = row + start
    if (this.hasStyles && row < STYLE_N * ROAD_TEX_N) {
      const stop = row + Math.min(end, STYLE_N)
      for (; i < stop; i++) this.data32[i] = (this.data32[i] & ROAD_ALPHA_U32) | ROAD_CLEAR_U32
    }
    this.data32.fill(ROAD_CLEAR_U32, i, row + end)
  }

  private stampRect(ix0: number, iz0: number, ix1: number, iz1: number): void {
    const maxD2 = ROAD_FIELD_MAX_DIST * ROAD_FIELD_MAX_DIST
    const d = this.data
    const best = this.bestD2
    const bestTheta = this.bestTheta
    const touched = this.touchedSlots
    let touchedCount = 0
    const spanX = ix1 - ix0 + 1
    if (spanX >= ROAD_TEX_N) {
      for (let iz = iz0; iz <= iz1; iz++) {
        const row = (iz & ROAD_TEX_MASK) * ROAD_TEX_N
        best.fill(maxD2, row, row + ROAD_TEX_N)
        this.clearRow(row, 0, ROAD_TEX_N)
      }
    } else {
      const sx = ix0 & ROAD_TEX_MASK
      const firstLen = Math.min(spanX, ROAD_TEX_N - sx)
      const secondLen = spanX - firstLen
      for (let iz = iz0; iz <= iz1; iz++) {
        const row = (iz & ROAD_TEX_MASK) * ROAD_TEX_N
        best.fill(maxD2, row + sx, row + sx + firstLen)
        this.clearRow(row, sx, sx + firstLen)
        if (secondLen > 0) {
          best.fill(maxD2, row, row + secondLen)
          this.clearRow(row, 0, secondLen)
        }
      }
    }
    if (!this.slices.length) { this.cleared = true; return }
    this.cleared = false

    const wx0 = ix0 * ROAD_TEX_CELL
    const wx1 = (ix1 + 1) * ROAD_TEX_CELL
    const wz0 = iz0 * ROAD_TEX_CELL
    const wz1 = (iz1 + 1) * ROAD_TEX_CELL
    const wcx = (wx0 + wx1) * 0.5
    const wcz = (wz0 + wz1) * 0.5
    const whx = (wx1 - wx0) * 0.5
    const whz = (wz1 - wz0) * 0.5
    const size = this.worldSize
    const invSize = 1 / size
    const invMaxDist255 = 255 / ROAD_FIELD_MAX_DIST

    for (let li = 0; li < this.slices.length; li++) {
      const slice = this.slices[li]
      const shiftX = size * Math.round((wcx - slice.cx) * invSize)
      const shiftZ = size * Math.round((wcz - slice.cz) * invSize)
      if (Math.abs(slice.cx + shiftX - wcx) > whx + slice.hx + ROAD_FIELD_MAX_DIST) continue
      if (Math.abs(slice.cz + shiftZ - wcz) > whz + slice.hz + ROAD_FIELD_MAX_DIST) continue

      const segs = slice.segs
      for (let si = 0; si < segs.length; si++) {
        const seg = segs[si]
        const ax = seg.ax + shiftX
        const az = seg.az + shiftZ
        const segDx = seg.dx
        const segDz = seg.dz
        const bx = ax + segDx
        const bz = az + segDz
        const sMinX = (ax < bx ? ax : bx) - ROAD_FIELD_MAX_DIST
        const sMaxX = (ax > bx ? ax : bx) + ROAD_FIELD_MAX_DIST
        const sMinZ = (az < bz ? az : bz) - ROAD_FIELD_MAX_DIST
        const sMaxZ = (az > bz ? az : bz) + ROAD_FIELD_MAX_DIST
        const tx0 = Math.max(ix0, Math.floor(sMinX * INV_ROAD_TEX_CELL))
        const tx1 = Math.min(ix1, Math.floor(sMaxX * INV_ROAD_TEX_CELL))
        const tz0 = Math.max(iz0, Math.floor(sMinZ * INV_ROAD_TEX_CELL))
        const tz1 = Math.min(iz1, Math.floor(sMaxZ * INV_ROAD_TEX_CELL))
        if (tx0 > tx1 || tz0 > tz1) continue
        const segInvLen2 = seg.invLen2
        const phase0 = seg.along0 * seg.phaseScale
        const phaseLen = seg.len * seg.phaseScale
        const dxInvLen2 = segDx * segInvLen2
        const dzInvLen2 = segDz * segInvLen2
        const tStep = ROAD_TEX_CELL * dxInvLen2
        // Tighten each row's X scan to the exact perpendicular capsule strip |segDz*pxAx - segDx*pzAz| <= R*len.
        const useStrip = Math.abs(segDz) > 1e-4
        const invDz = useStrip ? 1 / segDz : 0
        const rowSlope = segDx * invDz
        const rowHalf = useStrip ? Math.abs(ROAD_FIELD_MAX_DIST * seg.len * invDz) + ROAD_TEX_CELL : 0

        for (let iz = tz0; iz <= tz1; iz++) {
          const pzAz = (iz + 0.5) * ROAD_TEX_CELL - az
          let rx0 = tx0
          let rx1 = tx1
          if (useStrip) {
            const cx = ax + pzAz * rowSlope
            const c0 = Math.floor((cx - rowHalf) * INV_ROAD_TEX_CELL)
            const c1 = Math.floor((cx + rowHalf) * INV_ROAD_TEX_CELL)
            if (c0 > rx0) rx0 = c0
            if (c1 < rx1) rx1 = c1
            if (rx0 > rx1) continue
          }
          let pxAx = (rx0 + 0.5) * ROAD_TEX_CELL - ax
          let tRaw = pxAx * dxInvLen2 + pzAz * dzInvLen2
          const row = (iz & ROAD_TEX_MASK) * ROAD_TEX_N
          for (let ix = rx0; ix <= rx1; ix++, pxAx += ROAD_TEX_CELL, tRaw += tStep) {
            const t = tRaw < 0 ? 0 : tRaw > 1 ? 1 : tRaw
            const rx = segDx * t - pxAx
            const rz = segDz * t - pzAz
            const d2 = rx * rx + rz * rz
            const slot = row + (ix & ROAD_TEX_MASK)
            const prev = best[slot]
            if (d2 >= prev) continue
            if (prev === maxD2) touched[touchedCount++] = slot
            best[slot] = d2
            bestTheta[slot] = phase0 + t * phaseLen
          }
        }
      }
    }
    // Evaluate sqrt, cos, and sin once per winning texel instead of once per overlapping segment.
    for (let k = 0; k < touchedCount; k++) {
      const slot = touched[k]
      const dist = Math.sqrt(best[slot])
      const theta = bestTheta[slot]
      const o = slot * 4
      d[o] = (dist * invMaxDist255 + 0.5) | 0
      d[o + 1] = (128.5 + 127 * Math.cos(theta)) | 0
      d[o + 2] = (128.5 + 127 * Math.sin(theta)) | 0
    }
  }

  dispose(): void {
    deferTextureDispose(this.texture)
  }
}

export interface TerrainMaterial {
  /**
   * Put the lava banks (lavaBanks.ts, issue 401) into the ground's shader. Once in they stay,
   * gated by a uniform: the first call rebuilds the material, later ones do nothing. Never
   * called on a world without lava rivers or pools, or while lava.bankStyle has never been on,
   * so those keep the shipped shader.
   */
  setLavaBanks(): void
  readonly roadField: RoadField
  readonly coverShade: Parameters<TerrainMaterial['setCoverShade']>[0]
  material: THREE.MeshStandardNodeMaterial
  setSummit(height: number): void
  /**
   * The height elevation zones measure against (elevationZones.ts zoneTop), or 0 for a world made before zones
   * (Alpine revision 0), which keeps its earlier snow.
   */
  setZoneTop(height: number): void
  setSea(level: number): void
  setSun(dir: THREE.Vector3, daylight: number): void
  /** Ascent comes from the adopted terrain's Alpine kind and ascent setting. */
  setLook(look: number, lavaSea: boolean, lavaLake: boolean, snowHeight: number, valleyPilot?: boolean, ascent?: boolean, relief?: number): void
  setGlacialField(phases: GlacialFieldPhases): void
  setLake(x: number, z: number, radius: number, surface: number): void
  /**
   * The world's inland lakes and tarns (#762), up to INLAND_WATER_MAX, each (x, z, radius, surface):
   * ground inside one colours by its own waterline (bed, wet collar, shore) instead of the sea's.
   */
  setInlandWater(bodies: readonly { x: number; z: number; radius: number; surface: number }[], data?: TerrainData): void
  /** Register road splines and spawn/materialization pad centres for crisp close-up road/pad rendering. */
  setRoads(roads: readonly Road[], worldSize: number, spawns?: readonly { x: number; z: number }[]): void
  /** Update the rolling high-resolution RoadField around the active camera position. */
  updateRoadCamera(camX: number, camZ: number): void
  groundColour(at: GroundNode, normalY: GroundNode, rockMask: GroundNode, rockOnly?: boolean): GroundNode
  /**
   * Evaluate rock-only and full ground colours at the same surface point while emitting the
   * ground shading graph strictly once (for cave-rock hoods and natural arches).
   */
  groundColourPair(
    at: GroundNode,
    normalY: GroundNode,
    rockMaskA: GroundNode,
    rockMaskB: GroundNode,
    wantRock: GroundNode,
    wantGround: GroundNode,
    /** A cave's own stone on a green world: how far the bare soil of its mouth covers it here, however steep (mouthGround.ts). It has that soil for turf too. */
    earth?: GroundNode | null,
  ): { rockBase: GroundNode; groundCol: GroundNode }
  /** Shared WGSL function variant for materials that sample both ground and rock modes (e.g. cave-rock). */
  groundColourShared(at: GroundNode, normalY: GroundNode, rockMask: GroundNode, rockOnly: boolean): GroundNode
  /**
   * Level underwater bed colour (`normalY = 1, rockMask = 0`, below sea level): omits cliff,
   * basalt, alpine tundra, snow, and lava branches mathematically absent on every planet's seabed.
   * Under a Sierra lake it is the lake's own dark silt, darkened with depth (#1237).
   */
  groundBedColour(at: GroundNode): GroundNode
  /**
   * The ground's colour and roughness at a point that is not one of its own pixels (a plant's
   * root, issue #330), from one evaluation of the ground. The roughness is the natural ground's:
   * soil, rock, cliff and snow, without roads, sparkle or gloss.
   */
  groundSurface(
    at: GroundNode,
    normalY: GroundNode,
    rockMask: GroundNode,
    opts?: { readonly alpine: boolean; readonly snow: boolean; readonly lava: boolean; readonly turf?: boolean },
    plantGround?: GroundNode,
  ): { col: GroundNode; roughness: GroundNode }
  /**
   * The ground a plant's foot stands in (#1067), at a point that is not one of the terrain's own pixels:
   * `groundSurface` and, over it, the broad colour of the world layers named, each painted by the very
   * function the drawn terrain paints it with. Made for the vertex stage: no derivatives, no road, no
   * fine detail (cracks, glints, stones), no shade. Call inside a `Fn`.
   */
  footGround(at: GroundNode, ground: GroundReading, layers: FootLayers): GroundNode
  /**
   * Open ground at the caller's OWN pixels, off roads and pads and above any shore: for earth that lies on the
   * ground and has to run into it without a line (#863). Colour, roughness and the small bumps that shade it are
   * worked out per pixel with the ground's own fields, so its clouds and its grain go on unbroken.
   * `normal` leans a view normal by those bumps.
   */
  openGround(normalY: GroundNode, rockMask: GroundNode, badlands: boolean): {
    col: GroundNode; roughness: GroundNode; normal(view: GroundNode): GroundNode
  }
  setCoverShade(fn: ((at: GroundNode, col: GroundNode) => GroundNode) | null): void
  setDetail(share: number): void
  drawCoveredMinimal(draw: () => void): void
  /** True when the active world biome carries snow (snowHeight < 10000). */
  readonly hasSnow: boolean
  /** Active biome flags for ground helpers (`''`, `'-snow'`, `'-alpine'`, `'-lava'`). */
  readonly groundBiomeKey: string
  /** Active ground-helper biome flags for subscribing consumers (GroundCover, cave-rock). */
  readonly activeGroundBiomes: { readonly alpine: boolean; readonly snow: boolean; readonly lava: boolean; readonly turf?: boolean; readonly glacial?: boolean; readonly green?: boolean }
  /** Subscribe to biome snow flag transitions (for dependent materials such as cave-rock). */
  onSnowChange(listener: () => void): () => void
  /** Subscribe to ground-helper biome flag transitions (snow, alpine, lava). */
  onGroundBiomeChange(listener: () => void): () => void
  dispose(): void
}

/**
 * The world layers a plant can stand in, compiled into its shader only where it can meet them. Each is
 * also gated by a uniform, so a plant that grows on several worlds keeps one shader across them all.
 */
export interface FootLayers {
  /** Alpine: tundra, snow, and the granitic valley's turf, stone, scree and damp banks. */
  readonly alpine?: boolean
  /** Fire: the glow's darkened basalt, the obsidian flows and the eruption history. */
  readonly fire?: boolean
  /** Badlands: salt flats, basalt caprock and hoodoo ground. */
  readonly badlands?: boolean
  /** Glacial: milky ice and powdered bare ground. */
  readonly glacial?: boolean
  /** The wet band along a water shore. */
  readonly shore?: boolean
}

export function groundTier(share: number): 0 | 1 | 2 {
  return share >= 0.9 ? 2 : share >= 0.6 ? 1 : 0
}

/** A TSL node. Left loose because TSL's own node types do not compose across calls. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type GroundNode = any

/** How much a full crevice darkens the ground's colour, and a full crest pales it (baked cavity, issue 428). */
export const CREVICE_TINT = 0.16, CREST_WEAR = 0.05

/**
 * The dappled shade and litter under tree crowns, `shade` of it, for the ground and for a trunk's foot
 * alike. The granitic valley's texture pack paints its own forest floor instead (pbrAlpineSurface).
 */
function paintForestFloor(out: GroundNode, can: GroundNode, shade: GroundNode, mid: GroundNode, fine: GroundNode): void {
  If(shade.greaterThan(0.002), () => {
    const dapple = smoothstep(0.14, 0.70, float(fine).mul(0.65).add(float(mid).mul(0.35)))
      .mul(float(1).sub(smoothstep(0.62, 0.92, can)))
    const litter = smoothstep(0.35, 0.85, can.add(float(fine).mul(0.16)))
    const deepShade = mix(vec3(0.44, 0.49, 0.42), vec3(0.46, 0.37, 0.27), litter.mul(0.45))
    const floorTone = mix(deepShade, vec3(0.86, 0.88, 0.78), dapple.mul(0.68))
    out.assign(mix(out, out.mul(floorTone), shade.mul(0.88)))
  })
}

/** The ground's soil and rock blend. `strata` is the WGSL for the rock's banding, worked out from the argument `arg`. */
const baseBlendSource = (name: string, arg: string, strataCode: string) => `
fn ${name}(
  c: f32, huge: f32, big: f32, mid: f32, grit: f32, ${arg}: f32, uScree: f32,
  groundDark: vec3<f32>, groundLight: vec3<f32>, rockDark: vec3<f32>, rockLight: vec3<f32>
) -> vec3<f32> {
  let cf = f16(c);
  var res = vec3<f16>(0.0h);
  var soilCol = vec3<f16>(0.0h);
  if (cf < 0.999h) {
    let sT = smoothstep(-1.1h, 1.1h, f16(huge) * 0.9h + f16(big) * 0.45h + f16(mid) * 0.25h);
    soilCol = mix(vec3<f16>(groundDark), vec3<f16>(groundLight), sT);
    res = soilCol;
  }
  if (cf > 0.001h) {
    let strata = ${strataCode};
    let rock = mix(vec3<f16>(rockDark), vec3<f16>(rockLight), strata * 0.22h + f16(mid) * 0.45h + 0.35h);
    let rockMix = select(mix(soilCol, rock, cf), rock, cf >= 0.999h);
    res = rockMix;
    let screeAmt = cf * (1.0h - cf) * 4.0h * f16(uScree) * 0.7h;
    if (screeAmt > 0.001h) {
      let stones = smoothstep(-0.6h, 0.7h, f16(grit) + f16(mid) * 0.6h);
      let talus = mix(soilCol * 0.88h, rock * 1.1h, stones);
      res = mix(rockMix, talus, screeAmt);
    }
  }
  return vec3<f32>(res);
}
`
const terrainBaseBlendF16 = wgslFn(baseBlendSource('terrainBaseBlendF16', 'atY', 'f16(sin(atY * 0.3 + big * 7.0 + mid * 2.5)) * 0.5h + 0.5h'))
/** The same with the bed breakup (issue 898): the banding is the beds' own tone. */
const terrainBaseBlendBedsF16 = wgslFn(baseBlendSource('terrainBaseBlendBedsF16', 'strataIn', 'f16(strataIn)'))

const terrainShoreWetF16 = wgslFn(`
fn terrainShoreWetF16(col: vec3<f32>, shoreWet: f32) -> vec3<f32> {
  let c = vec3<f16>(col);
  let wet = pow(max(c, vec3<f16>(0.0h)), vec3<f16>(${WET_POWER.toFixed(5)}h)) * ${WET_GAIN.toFixed(5)}h;
  return vec3<f32>(mix(c, wet, f16(shoreWet)));
}
`)

const terrainBasaltShoreMacroF16 = wgslFn(`
fn terrainBasaltShoreMacroF16(
  baseCIn: vec3<f32>, rmIn: f32, slopeIn: f32, bigIn: f32, midIn: f32, gritIn: f32, uBlendIn: f32,
  dyIn: f32, blendLoIn: f32, blendHiIn: f32, isRockOnly: f32,
  darkRockA: vec3<f32>, darkRockB: vec3<f32>, shoreCol: vec3<f32>,
  richOn: f32, m1In: f32, m2In: f32, uMacroIn: f32
) -> vec4<f32> {
  var c = vec3<f16>(baseCIn);
  var amt: f16 = 0.0h;
  let big = f16(bigIn);
  let mid = f16(midIn);
  let uBlend = f16(uBlendIn);
  let rm = f16(rmIn);
  if (rm > ${BASALT.min}h) {
    let basalt = mix(vec3<f16>(darkRockA), vec3<f16>(darkRockB), smoothstep(-0.8h, 0.8h, big * 0.7h + mid * 0.3h));
    let basaltEdge = rm + (big * ${BASALT.broad}h + mid * ${BASALT.mid}h) * uBlend * (rm * (1.0h - rm) * 4.0h);
    let clamped = clamp(basaltEdge * (${BASALT.base}h + smoothstep(${BASALT.lo}h, ${BASALT.hi}h, f16(slopeIn)) * ${BASALT.gain}h), 0.0h, 1.0h);
    c = mix(c, basalt, clamped);
    amt = clamped;
  }
  if (isRockOnly > 0.5) {
    if (dyIn < 5.0) {
      let dy = f16(max(dyIn, -16.0));
      c = mix(c, vec3<f16>(shoreCol), (1.0h - smoothstep(0.0h, 5.0h, dy)) * 0.4h);
    }
  } else {
    let strandF = dyIn + (bigIn * 3.5 + midIn * 1.6 + gritIn * 0.5) * uBlendIn;
    if (strandF < blendHiIn) {
      let strand = f16(clamp(strandF, -64.0, 64.0));
      c = mix(c, vec3<f16>(shoreCol), (1.0h - smoothstep(f16(blendLoIn), f16(blendHiIn), strand)) * 0.9h);
    }
  }
  if (richOn > 0.5) {
    let uM = f16(uMacroIn);
    let warm = f16(m2In) * 0.07h * uM;
    c = c * (f16(m1In) * 0.1h * uM + 1.0h) * vec3<f16>(1.0h + warm, 1.0h, 1.0h - warm);
  }
  return vec4<f32>(vec3<f32>(c), f32(amt));
}
`)

const terrainGeologyBedColorF16 = wgslFn(`
fn terrainGeologyBedColorF16(
  outIn: vec3<f32>, bedX: f32, bedY: f32, markIn: vec4<f32>, geoRockIn: vec4<f32>, shareIn: f32
) -> vec3<f32> {
  let res = vec3<f16>(outIn);
  let seen = f16(bedY);
  let mark = vec4<f16>(markIn);
  let geoRock = vec4<f16>(geoRockIn);
  let through = f16(fract(bedX));
  let edge = min(through, 1.0h - through);
  let stone = res;
  let eT = clamp(edge * f16(1.0 / 0.3), 0.0h, 1.0h);
  let foot = mix(1.0h, eT * eT * (3.0h - 2.0h * eT) * 0.24h + 0.76h, seen);
  let light = (1.0h + (mark.x - 0.5h) * geoRock.y * seen) * (1.0h - mark.z * geoRock.z * seen) * foot;
  let castV = mark.y * geoRock.w * seen;
  let lit = stone * light * vec3<f16>(1.0h + castV, 1.0h, 1.0h - castV * 1.2h);
  let lum = dot(stone, vec3<f16>(0.3h, 0.55h, 0.15h));
  let pale = mix(stone, vec3<f16>(lum), 0.6h) * vec3<f16>(1.5h, 1.46h, 1.3h);
  return vec3<f32>(mix(res, mix(lit, pale, mark.w * seen), f16(shareIn)));
}
`)

const steadyHighlightF16 = wgslFn(`
fn steadyHighlightF16(r: f32, nx: vec3<f32>, ny: vec3<f32>, sharpMask: f32, farOn: f32) -> f32 {
  if (farOn <= 0.5 || r >= 0.999) { return r; }
  let nxh = vec3<f16>(nx);
  let nyh = vec3<f16>(ny);
  let kernel = min((dot(nxh, nxh) + dot(nyh, nyh)) * ${SPECULAR_AA_GAIN.toFixed(5)}h, ${SPECULAR_AA_CAP.toFixed(5)}h) * f16(sharpMask);
  let rh = f16(r);
  let alpha = rh * rh;
  return f32(min(sqrt(sqrt(alpha * alpha + kernel)), 1.0h));
}
`)

const terrainShoreWetEvalF16 = wgslFn(`
fn terrainShoreWetEvalF16(hIn: f32, bigIn: f32, midIn: f32, fineIn: f32) -> f32 {
  let h = f16(hIn);
  let shoreNoise = f16(bigIn) * 0.35h + f16(midIn) * 0.4h + f16(fineIn) * 0.25h;
  let top = clamp(shoreNoise * 0.5h + 0.5h, 0.0h, 1.0h) * ${(WET_REACH - WET_REACH_LEAST).toFixed(5)}h + ${WET_REACH_LEAST.toFixed(5)}h;
  let upper = 1.0h - smoothstep(top * ${WET_FULL_SHARE.toFixed(5)}h, top, h);
  if (upper <= 0.0h) { return 0.0; }
  let under = smoothstep(${WET_UNDER_GONE.toFixed(5)}h, ${WET_UNDER_FROM.toFixed(5)}h, h);
  return f32(pow(upper, ${WET_FEATHER.toFixed(5)}h) * under);
}
`)

const terrainPadSignalsMadeF16 = wgslFn(`
fn terrainPadSignalsMadeF16(
  dPadIn: f32, bigIn: f32, midIn: f32, fineIn: f32, roadFadeIn: f32, nearRoadFadeIn: f32,
  uPadFeatherIn: f32, uPadMadeIn: vec2<f32>, uPadShoulderInvSpanIn: f32, uPadEdgeIn: vec2<f32>
) -> vec4<f32> {
  let dPad = f16(dPadIn);
  let big = f16(bigIn);
  let mid = f16(midIn);
  let fine = f16(fineIn);
  let rf = f16(roadFadeIn);
  let nrf = f16(nearRoadFadeIn);
  let padRagged = dPad + (big * 0.5h + mid * 0.35h + fine * 0.12h) * f16(uPadFeatherIn);
  let mT = clamp((padRagged - f16(uPadMadeIn.x)) * f16(uPadMadeIn.y), 0.0h, 1.0h);
  let pMask = (1.0h - mT * mT * (3.0h - 2.0h * mT)) * rf;
  let sT = clamp((padRagged - ${(PAD_SURFACE_RADIUS - 2).toFixed(4)}h) * f16(uPadShoulderInvSpanIn), 0.0h, 1.0h);
  let pShoulder = (1.0h - sT * sT * (3.0h - 2.0h * sT)) * (smoothstep(-0.45h, 0.35h, mid + fine * 0.5h) * 0.45h + 0.55h) * f16(uPadEdgeIn.x) * rf * 0.6h;
  let pCollar = smoothstep(${(PAD_SURFACE_RADIUS - 1.3).toFixed(4)}h, ${(PAD_SURFACE_RADIUS - 0.5).toFixed(4)}h, dPad)
    * (1.0h - smoothstep(${(PAD_SURFACE_RADIUS - 0.2).toFixed(4)}h, ${(PAD_SURFACE_RADIUS + 0.4).toFixed(4)}h, dPad)) * nrf * f16(uPadEdgeIn.y);
  let pSeam = (1.0h - smoothstep(0.025h, 0.095h, abs(dPad - 10.8h))) * nrf;
  return vec4<f32>(f32(pMask), f32(pShoulder), f32(pCollar), f32(pSeam));
}
`)

const terrainPadSignalsTrackF16 = wgslFn(`
fn terrainPadSignalsTrackF16(
  dPadIn: f32, bigIn: f32, midIn: f32, fineIn: f32, roadFadeIn: f32, nearRoadFadeIn: f32,
  uPadFeatherIn: f32, uPadWornIn: vec2<f32>, uPadShoulderInvSpanIn: f32, uPadEdgeIn: vec2<f32>
) -> vec4<f32> {
  let dPad = f16(dPadIn);
  let big = f16(bigIn);
  let mid = f16(midIn);
  let fine = f16(fineIn);
  let rf = f16(roadFadeIn);
  let nrf = f16(nearRoadFadeIn);
  let padRagged = dPad + (big * 0.5h + mid * 0.35h + fine * 0.12h) * f16(uPadFeatherIn);
  let wT = clamp((padRagged + mid * 0.35h + fine * 0.25h - f16(uPadWornIn.x)) * f16(uPadWornIn.y), 0.0h, 1.0h);
  let pMask = (1.0h - wT * wT * (3.0h - 2.0h * wT)) * rf;
  let sT = clamp((padRagged - ${(PAD_SURFACE_RADIUS - 2).toFixed(4)}h) * f16(uPadShoulderInvSpanIn), 0.0h, 1.0h);
  let pShoulder = (1.0h - sT * sT * (3.0h - 2.0h * sT)) * (smoothstep(-0.45h, 0.35h, mid + fine * 0.5h) * 0.45h + 0.55h) * f16(uPadEdgeIn.x) * rf * 0.6h;
  let pCollar = smoothstep(${(PAD_SURFACE_RADIUS - 1.3).toFixed(4)}h, ${(PAD_SURFACE_RADIUS - 0.5).toFixed(4)}h, dPad)
    * (1.0h - smoothstep(${(PAD_SURFACE_RADIUS - 0.2).toFixed(4)}h, ${(PAD_SURFACE_RADIUS + 0.4).toFixed(4)}h, dPad)) * nrf * f16(uPadEdgeIn.y);
  return vec4<f32>(f32(pMask), f32(pShoulder), f32(pCollar), 0.0);
}
`)

const terrainRoughnessCoreF16 = wgslFn(`
fn terrainRoughnessCoreF16(
  cliffIn: f32, pavedIn: f32, trackIn: f32, curRockIn: f32, curSnowIn: f32, shoreGlossIn: f32
) -> vec2<f32> {
  let cliff = f16(cliffIn);
  let paved = f16(pavedIn);
  let track = f16(trackIn);
  let curRock = f16(curRockIn);
  let curSnow = f16(curSnowIn);
  let plain = max(0.78h, 0.97h - cliff * 0.1h - paved * 0.16h * (1.0h - track));
  var zoned = mix(0.9h, 0.52h, curRock) - f16(shoreGlossIn);
  zoned = mix(zoned, 0.8h, cliff * (1.0h - curRock));
  if (curSnow > 0.0001h) {
    zoned = mix(zoned, 0.42h, curSnow * (1.0h - paved));
  }
  return vec2<f32>(f32(plain), f32(zoned));
}
`)

const terrainGeoRockRoughF16 = wgslFn(`
fn terrainGeoRockRoughF16(
  outIn: f32, grainMixIn: f32, shareIn: f32, bedWIn: f32, markZIn: f32, markWIn: f32,
  bigIn: f32, fineIn: f32, glossIn: f32
) -> f32 {
  let patina = smoothstep(0.1h, 0.55h, f16(bigIn) + f16(fineIn) * 0.25h);
  let rock = clamp(
    0.86h - f16(bedWIn) * 0.14h - patina * 0.14h + (f16(markZIn) + f16(markWIn)) * 0.1h + f16(grainMixIn) * ${(GRAIN_ROUGHNESS * 0.5).toFixed(5)}h,
    ${ROUGHNESS_MIN.toFixed(4)}h,
    ${ROUGHNESS_MAX.toFixed(4)}h,
  );
  return f32(mix(f16(outIn), rock - f16(glossIn), f16(shareIn)));
}
`)

const terrainWettedRoughF16 = wgslFn(`
fn terrainWettedRoughF16(rIn: f32, midIn: f32, shoreWetIn: f32) -> f32 {
  if (shoreWetIn <= 0.001) { return rIn; }
  let wetR = clamp(f16(midIn) * 0.5h + 0.5h, 0.0h, 1.0h) * ${(WET_ROUGHNESS[1] - WET_ROUGHNESS[0]).toFixed(5)}h + ${WET_ROUGHNESS[0].toFixed(5)}h;
  return f32(mix(f16(rIn), wetR, f16(shoreWetIn)));
}
`)

/** Most inland lakes and tarns the ground shades by their own waterline (#762). */
export const INLAND_WATER_MAX = 8

/**
 * The lakes and tarns a world's ground shades by their own waterline (setInlandWater), largest first:
 * a landlocked world's fresh inland bodies; none on any other world, whose ground keeps the sea's
 * waterline exactly as before (#762).
 */
export function inlandWaterFor(world: Parameters<typeof waterBodiesOf>[0], sea: number, seaKind: number): { x: number; z: number; radius: number; surface: number }[] {
  if (!isLandlocked(world.settings)) return []
  return waterBodiesOf(world, sea, seaKind)
    .filter(b => b.center && b.radius && b.kind !== 'lava' && b.kind !== 'ocean')
    .sort((a, b) => b.radius! - a.radius!)
    .slice(0, INLAND_WATER_MAX)
    .map(b => ({ x: b.center!.x, z: b.center!.z, radius: b.radius!, surface: b.elevation }))
}

/**
 * How steep Glacial's snow may find a land cave's lip (#1364, #1441), whatever the lip's own mesh says. It lies over all of the
 * lip and thins out on the stone behind it (rockMaterial.ts): ended on the lip, it left two dark slabs cut out of the white.
 */
const LIP_SNOW = 0.13

export function createTerrainMaterial(clipmap?: ReturnType<import('./clipmapField').ClipmapField['nodes']>, sharedRoadField?: RoadField): TerrainMaterial {
  const summit = uniform(200)
  const sea = uniform(0)
  const lake = uniform(new THREE.Vector4(0, 0, 0, -1000))
  const p = positionWorld
  // Where the shading patterns are read: the world position plus the tiles the camera has been
  // carried across the world's seam, so a crossing changes no pattern (seamShift.ts, #784). Roads,
  // pads, heights and distances keep `p`.
  const pN = shadeAt(p).toVar()
  const volcanicMask = attribute<'float'>('volcanic', 'float')
  const volcanic = clipmap?.volcanic ?? volcanicMask
  // Baked cavity light (issue 428, cavity.ts): 1 and 0 with terrain.cavityAO off or no clipmap, which change nothing below.
  const bakedAo: GroundNode = clipmap?.ao ?? float(1)
  const bakedCavity: GroundNode = clipmap?.cavity ?? float(0)

  const roadField = sharedRoadField ?? new RoadField()
  const roadTexActive = uniform(0).setGroup(renderGroup)
  roadTexActive.onRenderUpdate((frame) => {
    if (frame.renderer) roadField.upload(frame.renderer)
    return roadTexActive.value
  })
  const uWorldSize = uniform(2048)
  const uInvWorldSize = uniform(1 / 2048)
  // Inland lakes and tarns (#762): (x, z, radius, surface) each, with their count. A landlocked world
  // has no sea to set a waterline, so its lake beds were coloured as meadow (green from above, the
  // arrival descent showed). Count 0, as on every world with none, leaves the sea's waterline exact.
  // In the render group, as the other uniforms the shared ground helpers read (object-group uniforms
  // collided by name between the terrain's materials and broke their WGSL: "nodeUniform0 not found").
  const inlandWater = (uniformArray(Array.from({ length: INLAND_WATER_MAX }, () => new THREE.Vector4(0, 0, 0, -1000)), 'vec4') as GroundNode).setGroup(renderGroup)
  const inlandCount = uniform(0).setGroup(renderGroup)
  // Keep the frozen bank independent of the eight lakebed colour slots.
  // Only the nearest basin needs a close-up glaze. Select it on the CPU,
  // including small summit tarns on worlds with a sea.
  let basins: THREE.Vector4[] = []
  let hasSea = false
  const frozenSea = uniform(0).setGroup(renderGroup).onRenderUpdate(() => hasSea && waterSeaFrozen.value ? 1 : 0)
  const frozenBasin = uniform(new THREE.Vector4()).setGroup(renderGroup)
  frozenBasin.onRenderUpdate(frame => {
    const eye = frame.camera?.position, v = frozenBasin.value
    v.set(0, 0, 0, -10000)
    if (!eye) return v
    let best = Infinity
    for (const b of basins) {
      const dx = wrapDelta(eye.x, b.x, uWorldSize.value), dz = wrapDelta(eye.z, b.y, uWorldSize.value)
      const distance = Math.max(0, Math.sqrt(dx * dx + dz * dz) - b.z)
      const score = distance * distance + (eye.y - b.w) ** 2
      if (score < best) { best = score; v.copy(b) }
    }
    return v
  })
  /** (how far inside the nearest inland lake 0..1, height over its surface) at `at`. */
  // JS-unrolled across INLAND_WATER_MAX slots (zero TSL Loop node so mobile High stays at 0 WGSL loops, #445/#762)
  // and inlined at each call site (no Fn layout around renderGroup uniforms, keeping multi-material WGSL valid).
  const inlandWaterAt = (at: GroundNode): GroundNode => Fn(() => {
    const out = vec2(0, 0).toVar()
    If(inlandCount.greaterThan(0.5), () => {
      for (let i = 0; i < INLAND_WATER_MAX; i++) {
        const evalSlot = () => {
          const b = (inlandWater.element(i) as GroundNode).toVar()
          // Wrapped on the world's tile, as the ground itself.
          const d = vec2(at.x.sub(b.x), at.z.sub(b.y)).toVar()
          d.assign(d.sub(round(d.mul(uInvWorldSize)).mul(uWorldSize)))
          const w = float(1).sub(smoothstep(b.z, b.z.add(INLAND_WATER_FEATHER), length(d)))
          out.assign(select(w.greaterThan(out.x), vec2(w, at.y.sub(b.w)), out))
        }
        if (i === 0) evalSlot()
        else If(inlandCount.greaterThan(i + 0.5), evalSlot)
      }
    })
    return out
  })().toVar()
  /** Height over the water that colours the ground at `at`: the sea's, or an inland lake's inside one. */
  // The shaded point's, built once and shared by every use (one unrolled check per fragment).
  const inlandP = inlandWaterAt(p)
  const aboveWaterP = mix(p.y.sub(sea), inlandP.y, inlandP.x)
  const aboveWaterAt = (at: GroundNode): GroundNode => {
    if (at === p) return aboveWaterP
    const rel = inlandWaterAt(at)
    return mix(at.y.sub(sea), rel.y, rel.x)
  }
  const uGlacialPhases = uniform(new THREE.Vector3())
  const uPadCount = uniform(0)
  const padUniforms = Array.from({ length: MAX_PADS }, () => uniform(new THREE.Vector2(1e6, 1e6)))

  // Every terrain distance ramp caps at <= 505 m; skip sqrt() on distant horizon pixels past 510 m.
  const camDist = Fn(() => {
    const rel = p.sub(cameraPosition).toVar()
    const d2 = rel.dot(rel).toVar()
    const d = float(510).toVar()
    If(d2.lessThan(510 * 510), () => { d.assign(d2.sqrt()) })
    return d
  })().toVar()
  const hermite = (x: GroundNode, e0: number | GroundNode, invSpan: number | GroundNode): THREE.Node<'float'> => {
    if (typeof e0 === 'number' && typeof invSpan === 'number' && invSpan > 0) return smoothstep(e0, e0 + 1 / invSpan, x)
    const shifted = e0 === 0 ? x : x.sub(e0)
    return smoothstep(0, 1, invSpan === 1 ? shifted : shifted.mul(invSpan))
  }
  const invHermite = (x: GroundNode, e1: number | GroundNode, invSpan: number | GroundNode): THREE.Node<'float'> =>
    float(1).sub(hermite(x, e1, invSpan))
  // All four camera-distance ramps occupy disjoint intervals: (16, 64), (66, 84), (140, 220), (280, 500).
  // Evaluate all four in one branch so every terrain fragment runs at most one Hermite instead of four.
  const camFades = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar() // x=nearRoadFade, y=texBlend, z=fineFade, w=roadFade
    const d = camDist.toVar()
    If(d.lessThan(500), () => {
      If(d.lessThanEqual(16), () => {
        out.assign(vec4(1, roadTexActive, 1, 1))
      }).ElseIf(d.lessThan(64), () => {
        out.assign(vec4(invHermite(d, 16, 1 / 48), roadTexActive, 1, 1))
      }).ElseIf(d.lessThanEqual(66), () => {
        out.assign(vec4(0, roadTexActive, 1, 1))
      }).ElseIf(d.lessThan(84), () => {
        const tb = float(0).toVar()
        If(roadTexActive.greaterThan(0.001), () => { tb.assign(invHermite(d, 66, 1 / 18).mul(roadTexActive)) })
        out.assign(vec4(0, tb, 1, 1))
      }).ElseIf(d.lessThanEqual(140), () => {
        out.assign(vec4(0, 0, 1, 1))
      }).ElseIf(d.lessThan(220), () => {
        out.assign(vec4(0, 0, invHermite(d, 140, 1 / 80), 1))
      }).ElseIf(d.lessThanEqual(280), () => {
        out.assign(vec4(0, 0, 0, 1))
      }).Else(() => {
        out.assign(vec4(0, 0, 0, invHermite(d, 280, 1 / 220)))
      })
    })
    return out
  })().toVar()
  const nearRoadFade = camFades.x
  const texBlend = camFades.y
  const fineFade = camFades.z
  const roadFade = camFades.w
  // ~1.5 m micro-grain falls below a pixel past ~150 m; fade out and skip 3D Simplex noise past 220 m.
  const fine = Fn(() => {
    const out = float(0).toVar()
    const w = fineFade.toVar()
    If(w.greaterThan(0.001), () => {
      out.assign(mx_noise_float(pN.mul(ROCK_NOISE.fine)).mul(w))
    })
    return out
  })().toVar()

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const slowNoise = (at: any) => vec4(
    mx_noise_float(at.mul(ROCK_NOISE.huge)), mx_noise_float(at.mul(0.0019).add(31)),
    mx_noise_float(at.mul(0.0041).add(77)), mx_noise_float(at.mul(0.006).add(3)),
  )
  const terrainSlow = slowNoise(pN).toVarying()
  const bedWave = (at: GroundNode): GroundNode =>
    sin(at.x.mul(BED_WAVE.kx)).mul(BED_WAVE.ax).add(sin(at.z.mul(BED_WAVE.kz)).mul(BED_WAVE.az))
  // Pack 83 m macro noise (0.012), 250 m vein mask (0.004), and 300-370 m cliff-geology bed wave
  // in one vec3 vertex varying so terrain fragments skip a full 3D Simplex noise and 2 sin() calls.
  const terrainMidSlow = vec3(
    mx_noise_float(pN.mul(ROCK_NOISE.broad)),
    mx_noise_float(pN.mul(0.004).add(17)),
    bedWave(pN),
  ).toVarying()
  // Share one 0.09/m noise across terrain ground(), shoreWet, roads, cliffs, and geology after rebuild().
  // The glass worlds mirror their relief, and in half precision its steps are wider than a pixel: rows of white dots (#898).
  const glassWorld = (): boolean => biomeKalraith || biomeSeam
  const terrainMid = mx_noise_float(pN.mul(ROCK_NOISE.mid), undefined, glassWorld).toVar()

  const U = (hex: number) => uniform(new THREE.Color(hex))
  const pal = {
    groundDark: U(0), groundLight: U(0), rockDark: U(0), rockLight: U(0),
    darkRockA: U(0), darkRockB: U(0), shore: U(0), roadDark: U(0), roadLight: U(0), roadLine: U(0),
  }
  const glow = uniform(1)
  const snowLine = uniform(1e6)
  // Elevation zones (#762, elevationZones.ts): the live snow and ice settings, shares of the summit height.
  // The highest ground: zones are shares of it (setZoneTop; until set, the summit).
  const zTop = uniform(200)
  // 1 where zones apply (Alpine revision 1 and above); 0 keeps a saved world's earlier shelf snow. A uniform, so no rebuild.
  const zOn = uniform(0)
  const zLine = uniform(zoneSnowLine.value).setGroup(renderGroup).onRenderUpdate(() => zoneSnowLine.value)
  const zSoft = uniform(zoneSnowSoftness.value).setGroup(renderGroup).onRenderUpdate(() => zoneSnowSoftness.value)
  const zAspect = uniform(zoneSnowAspect.value).setGroup(renderGroup).onRenderUpdate(() => zoneSnowAspect.value)
  const zIce = uniform(zoneIceLine.value).setGroup(renderGroup).onRenderUpdate(() => zoneIceLine.value)
  const zHold = uniform(zoneSnowHold.value).setGroup(renderGroup).onRenderUpdate(() => zoneSnowHold.value)
  const zScour = uniform(zoneWindScour.value).setGroup(renderGroup).onRenderUpdate(() => zoneWindScour.value)
  const zTintU = uniform(zoneTint.value).setGroup(renderGroup).onRenderUpdate(() => zoneTint.value)
  const zLedge = uniform(zoneLedgeSnow.value).setGroup(renderGroup).onRenderUpdate(() => zoneLedgeSnow.value)
  const zTalusU = uniform(zoneTalusAmount.value).setGroup(renderGroup).onRenderUpdate(() => zoneTalusAmount.value)
  const zSnowU = uniform(zoneSnowOn.value).setGroup(renderGroup).onRenderUpdate(() => zoneSnowOn.value)
  // Zoned snow applies only where zones do and its switch is on; otherwise the earlier shelf snow.
  const zSnowOn = zOn.mul(select(zSnowU.greaterThan(0.5), float(1), float(0)))
  const alpine = uniform(0)
  const granite = uniform(0).setGroup(renderGroup).onRenderUpdate(() => alpineGranite.value)
  const valleyPilot = uniform(0)
  const snowColour = U(0xeef2f6)
  // setSun writes these once a frame for every terrain ring: one shared copy per pass, not one per ring.
  const sunDir = uniform(new THREE.Vector3(0.4, 0.5, 0.7)).setGroup(renderGroup)
  const sunDaylight = uniform(1).setGroup(renderGroup)
  const gloss = uniform(0)
  // Per-biome sci-fi road & pad tuning:
  // x: slate cool tint blend (Alpine engineered basalt-slate composite)
  // y: composite rib/joint detail weight
  // z: road/pad roughness offset
  // w: cleat/tread depth on tracks
  const roadProfile = uniform(new THREE.Vector4(0, 0.5, 0, 0.5))

  let tier: 0 | 1 | 2 = 2
  const near = () => (tier >= 2 ? 1 : 0)
  const colour = () => (tier >= 1 ? 1 : 0)
  const effective = () => [
    terrainDetailNormal.value * near(), terrainSurfaceResponse.value * near(),
    terrainMacroColour.value * colour(), terrainAccent.value * colour(),
  ]
  let rich = effective().some((v) => v > 0)
  const uDetail = uniform(terrainDetailNormal.value)
  const uResponse = uniform(terrainSurfaceResponse.value)
  const uMacro = uniform(terrainMacroColour.value)
  const uAccent = uniform(terrainAccent.value)
  const uRelief = uniform(terrainRelief.value)
  const uCliffRelief = uniform(terrainCliffRelief.value)
  /** Far rock relief and specular anti-aliasing (issue 431, macroRelief.ts): 1 on, 0 the ground as shipped. */
  const uFarRelief = uniform(terrainMacroNormalsAA.value > 0 ? 1 : 0)
  /** Cliff geology (issue 448, cliffGeology.ts): its tier (0 off), ledge relief, and the planet's rock: (bed metres, tone, parting, cast) and dust. */
  const uGeology = uniform(geologyTier(terrainCliffGeology.value, terrainCliffGeologyDetail.value))
  // Alpine's existing surface key chooses the graph at covered entry. The
  // geology uniform can skip the reads without a new shader in play.
  const pixelSurface: GroundNode = clipmap && Fn(() => biomeAlpine
    ? clipmap.pixelSurface(p, camDist, uGeology)
    : vec4(clipmap.normal, clipmap.road))().toVar()
  const drawnNormal = clipmap ? vec3(pixelSurface.xyz) : normalGeometry
  // Glacial's snow and the lava worlds' glass ask the slope that is lit, on a cave's lip too.
  const surfaceNormal: GroundNode = clipmap ? Fn(() => biomeGlacial || biomeLava || biomeKalraith || biomeSeam ? drawnNormal : clipmap.paintNormal(drawnNormal))().toVar() : drawnNormal
  const surfaceViewNormal = clipmap ? cameraViewMatrix.mul(vec4(drawnNormal, 0)).xyz : undefined
  const uGeologyRelief = uniform(terrainCliffGeologyRelief.value)
  const geologyRock = uniform(new THREE.Vector4(2.6, 0.42, 0.5, 0.08))
  // Bed breakup (issue 898, bedBreakup.ts): (dip slope, throw metres, joint darkness, seed). `bedBreakOn` is
  // compiled in or out with the surface (surfaceKey), so off is the shipped shader, exactly.
  const uBedBreak = uniform(new THREE.Vector4(0, 0, 0, 0))
  /** (share of a parting's length that may open, fault or rock block size in metres). */
  const uBedSeam = uniform(new THREE.Vector2(1, 40))
  let bedBreakOn = false
  /** 1 where `bedBreakOn`. For earth other meshes draw (`openGround`), which is built once and must go on matching this ground when its beds are chosen again. */
  const uBandBreak = uniform(0)
  /** 1 while the switch is on. A ground compiled with broken beds draws whole ones at 0, so a level that sheds them builds nothing. */
  const uBedShow = uniform(1)
  /** Rock without visible sediment (Moon and Mire) uses blocks instead of beds. */
  let bedBlocks = false
  /** The beds at this pixel, worked out once for every term that reads them (`bedMoveFn` or `rockBlocksFn`), or null where the breakup is compiled out. */
  let curBed: GroundNode | null = null
  /** What goes with it, each worked out once too: the fault block (`bedBlockFn`), the rock from afar (tone, metres proud), and on Fire how open the nearest parting is, which its veins and its beds both read. */
  let curBlock: GroundNode | null = null, curWide: GroundNode | null = null, curParting: GroundNode | null = null
  let bedLook = 0
  const applyBedBreak = (): void => {
    const rock = geologyStyle(bedLook), show = terrainBedBreakup.value > 0 ? 1 : 0
    uBedShow.value = show
    uBedBreak.value.set(dipSlope(rock.dip * terrainBedDip.value) * show, rock.throw * terrainBedThrow.value * show, rock.joints * terrainBedJoints.value * show, bedLook * 7.31 + 1.7)
    uBedSeam.value.set(rock.seam, rock.block)
  }
  /** A bed term on rock steep enough to show its beds, `plain` anywhere else and, unless it is `always` needed, while the switch is off. What the branch needs is read before it. */
  const onSteepRock = (plain: () => GroundNode, inputs: () => GroundNode[], work: (...read: GroundNode[]) => GroundNode, always = false): GroundNode => Fn(() => {
    const out = plain().toVar(), read = inputs().map((node) => node.toVar()), steep = max(terrainCliff, terrainSlope.sub(BED_SLOPE_FROM)).greaterThan(0.001)
    If(always ? steep : steep.and(uBedShow.greaterThan(0.5)), () => { out.assign(work(...read)) })
    return out
  })().toVar()
  const bedWarp = (): GroundNode => vec3(terrainMidSlow.z, terrainMidSlow.x, terrainMid)
  // Volcanic glass has no beds to throw: with the crack closed there (crackOpen) the step between two fault blocks
  // was still cut into the relief, and the glass mirrored the sky along it as a thin white line (#898). So on Fire and
  // Seam ground the throw goes with the share of glass. Every other world passes the uniform as it is.
  // Glass that lies open to the sky: there a fault has neither crack nor throw. On a wall both stay: the owner chose a
  // noon picture with two such cracks on the wall, and closed by the glass alone they left a dotted pale row there.
  const lyingGlass = (): GroundNode => curKalraithObs.mul(openGlass(vec3(surfaceNormal).y))
  const bedStyle = (): GroundNode => biomeKalraith || biomeSeam
    ? vec4(uBedBreak.x, uBedBreak.y.mul(float(1).sub(lyingGlass())), uBedBreak.z, uBedBreak.w)
    : uBedBreak
  const makeBedNodes = (): void => {
    curBlock = curBed = curWide = curParting = null
    if (bedBlocks) {
      // Dropping block detail must leave plain rock. A null bed would restore
      // the height stripes in both the near geology and the distant relief.
      const plain = () => vec4(0, 0, 0.5, 0)
      curBed = bedBreakOn ? onSteepRock(plain, () => [bedWarp(), worldFoot], (wave, foot) => rockBlocksFn(p, vec3(uBedBreak.w, uBedSeam.y, foot), wave)) : plain()
      curWide = vec4(curBed).zw
      return
    }
    if (!bedBreakOn) return
    const block = curBlock = onSteepRock(() => vec4(0, 0, 1, 0), () => [], () => bedBlockFn(p.mul(float(BED_BREAK.cell).div(uBedSeam.y)), uBedBreak.w))
    // Always worked out: the near beds are counted from it. Without a dip or a throw it moves nothing.
    const bed = curBed = onSteepRock(() => vec4(0, 0, 0, 0.5), () => [vec4(block), bedWarp(), worldFoot, vec4(surfaceNormal, terrainCliff)],
      (at, wave, foot, up) => {
        const moved = vec4(bedMoveFn(at, p, bedStyle(), vec3(geologyRock.x, uBedSeam.y, foot), wave, up)).toVar()
        // A crack of the hill ends as a cave's lip turns in: on the lip's smooth wall it hung as a black line inside the arch (#1383).
        if (clipmap) moved.y.mulAssign(clipmap.open)
        return moved
      }, true)
    curWide = onSteepRock(() => vec2(0.5, 0), () => [vec4(bed), bedWarp(), worldFoot],
      (at, wave, foot) => bedWideFn(at, p, uBedBreak.w, vec3(geologyRock.x, uBedSeam.y, foot), wave))
    // Without near beds (a phone at Medium) the veins have no parting to share.
    if (biomeVolcanicBands && geologyOn) curParting = onSteepRock(() => float(0), () => [vec4(bed), float(fine)], (at, grain) => partingOpenFn(packBedsFn(at.z, at.w).x, p, grain), true)
  }
  /** How whole the beds are: 1 right up to a fault's crack, none in the middle of it. */
  const bedCalm = (core: GroundNode): GroundNode => float(1).sub(smoothstep(FAULT_CRACK.bedsTo, FAULT_CRACK.bedsGone, core.y))
  /** How far into a fault's crack a pixel is while the crack can still be seen, 0 to 1, or null where no beds are broken (#898). */
  const crackDark = (): GroundNode | null => curBed && !bedBlocks
    // (A cold crack does not cross open melt: on volcanic glass it gives way where a fissure has darkened the ground, #1545.)
    ? glassWorld() ? crackOpen().mul(terrainCliff).mul(float(1).sub(curRoadPad.paved)).mul(curRift.w.min(1))
      : crackOpen().mul(terrainCliff).mul(float(1).sub(curRoadPad.paved))
    : null
  /**
   * A fault's crack as the ground draws it: the beds' own value, but closed on volcanic glass (#898). There its groove
   * tilted a mirror to the sky, white faces beside a black line, and Fire's fissures now tell of cracks in glass.
   * Every reader takes it from here (darkness, relief, shade), so the three cannot disagree.
   */
  const crackOpen = (): GroundNode => biomeKalraith || biomeSeam
    ? float(vec4(curBed).y).mul(float(1).sub(lyingGlass()))
    : float(vec4(curBed).y)
  const geologyDust = uniform(0.25)
  /** Photorealistic Mars regolith, megaripples and basalt geology (issue 486): 1 on Mars with preview on, 0 otherwise. */
  const uMarsRealism = uniform(0)
  let currentLook = 0
  // Blend widths are uniforms: moving a slider never compiles a shader.
  const uBlend = uniform(terrainBlendWidth.value)
  const uBlendParams = uniform(new THREE.Vector4(cliffStart(0), 1 / cliffSpan(0), 2, 1 / 6))
  const uBlendHi = uniform(new THREE.Vector2(cliffStart(0) + cliffSpan(0), 8))
  const uSnowParams = uniform(new THREE.Vector4(1e6, 1 / 45, 4.5e5, 1 / 4.5e5))
  const uSnowHi = uniform(new THREE.Vector2(1e6 + 45, 9e5))
  const uLakeInvReach = uniform(0)
  const applyBlendAndSnow = () => {
    const b = uBlend.value
    const sl = snowLine.value
    const cliffLo = cliffStart(b)
    const span = cliffSpan(b)
    const shoreLo = 2 - b
    const shoreSpan = 6 + 6 * b
    const snowLo = sl - b * 14
    const snowSpan = 45 + b * 28
    const zoneLo = sl * 0.45
    const zoneSpan = Math.max(1e-5, sl * 0.45)
    uBlendParams.value.set(cliffLo, 1 / span, shoreLo, 1 / shoreSpan)
    uBlendHi.value.set(cliffLo + span, shoreLo + shoreSpan)
    uSnowParams.value.set(snowLo, 1 / snowSpan, zoneLo, 1 / zoneSpan)
    uSnowHi.value.set(snowLo + snowSpan, zoneLo + zoneSpan)
  }
  applyBlendAndSnow()
  const uScree = uniform(terrainScree.value)
  const uPadFeather = uniform(terrainPadFeather.value)
  // x: shoulder strength (none while the feather is 0), y: how much of the crisp rim collar is left.
  const uPadEdge = uniform(new THREE.Vector2(0, 1))
  const uPadMade = uniform(new THREE.Vector2(PAD_SURFACE_RADIUS - 0.35, 1 / 0.7))
  const uPadWorn = uniform(new THREE.Vector2(PAD_SURFACE_RADIUS - 1.4, 1 / 2.05))
  const uPadShoulderInvSpan = uniform(1 / 3)
  const applyPadEdge = () => {
    const f = terrainPadFeather.value
    uPadFeather.value = f
    uPadEdge.value.set(terrainPadShoulder.value * Math.min(1, f), 1 - Math.min(1, f / 3))
    uPadMade.value.set(PAD_SURFACE_RADIUS - 0.35 - f * 0.45, 1 / (0.7 + f))
    uPadWorn.value.set(PAD_SURFACE_RADIUS - 1.4 - f * 0.5, 1 / (2.05 + f * 1.2))
    uPadShoulderInvSpan.value = 1 / (3 + f * 1.5)
  }
  applyPadEdge()
  const accent = U(0)
  const accentMode = uniform(new THREE.Vector3(0, 0, 0))
  const uVolcanicAccentBands = uniform(0)
  const syncVolcanicAccent = () => {
    uVolcanicAccentBands.value = volcanicAccentBandWeight(currentLook, volcanicAccentBands.value)
  }
  syncVolcanicAccent()
  // The cliff and cavern roof use the same warped bed coordinates. The partings carry
  // the iron oxide, with gaps within a seam and whole beds left bare (#643).
  const mineralAccent = (
    at: GroundNode, base: GroundNode, cliff: GroundNode, big: GroundNode, mid: GroundNode, slow: GroundNode,
    includeVolcanicBands = true, broken: GroundNode | null = null,
  ): GroundNode => Fn(() => {
    const out = vec3(base).toVar()
    const atN = at === p ? pN : shadeAt(at)
    const core = broken && !bedBlocks ? vec4(broken).toVar() : null, parting = core && includeVolcanicBands && curParting ? float(curParting).toVar() : null
    If(accentMode.x.greaterThan(0.01).and(uAccent.greaterThan(0.001)), () => {
      const amount = float(0).toVar()
      const addStandardAccent = () => {
        const where = smoothstep(0, 0.45, slow.w).toVar()
        If(where.greaterThan(0.001), () => {
          const streak = float(0).toVar(), margin = float(0).toVar()
          If(cliff.greaterThan(0.01).and(accentMode.y.lessThan(0.99)), () => {
            const drift = mx_noise_float(vec3(atN.x.mul(0.11), at.y.mul(0.015), atN.z.mul(0.11)).add(9))
            streak.assign(smoothstep(0.2, 0.65, drift).mul(cliff))
          })
          If(accentMode.y.greaterThan(0.01), () => {
            const up = aboveWaterAt(at).toVar()
            If(up.greaterThan(1.5).and(up.lessThan(16.0)), () => {
              const upBand = smoothstep(1.5, 4.0, up).mul(float(1).sub(smoothstep(7.0, 16.0, up)))
              margin.assign(upBand.mul(float(1).sub(cliff)).mul(smoothstep(-0.3, 0.3, mid)))
            })
          })
          amount.assign(mix(streak, margin, accentMode.y).mul(where))
        })
      }
      if (includeVolcanicBands) {
        If(uVolcanicAccentBands.lessThan(1), addStandardAccent)
        If(uVolcanicAccentBands.greaterThan(0), () => {
          const bedHere = (): GroundNode => {
            const wave = at === p ? terrainMidSlow.z : bedWave(atN)
            const b0 = at.y.add(wave).add(big.mul(BED_WAVE.big)).add(mid.mul(BED_WAVE.mid))
              .div(geologyStyle(0).bed).toVar()
            return b0.add(sin(b0.mul(BED_UNEVEN.k).add(BED_UNEVEN.p)).mul(BED_UNEVEN.a))
          }
          const bed = (core ? core.z : bedHere()).toVar()
          // With the breakup the veins lie in the same partings the beds have, and end where those heal. A phone at Medium
          // draws no near beds for them to match, so there they follow the faults and are short: open on a quarter of the length.
          const packed = core && parting ? packBedsFn(core.z, core.w).toVar() : null
          if (packed) bed.assign(packed.x)
          const through = bed.fract().toVar()
          const edge: GroundNode = packed ? min(through, float(1).sub(through)).mul(packed.y) : min(through, float(1).sub(through))
          const nearest = bed.add(0.5).floor(), line = core ? nearest.toVar() : nearest, bears = sin(line.mul(3.7).add(1.1))
          // At the old share the threads were the longest lines left on a cliff of broken beds (#898).
          const seam = core ? smoothstep(0.55, 0.97, bears) : smoothstep(0.25, 0.9, bears)
          const exposed = smoothstep(-0.22, 0.48, big.mul(0.55).add(mid.mul(0.45)))
          const width = mix(0.105, 0.20, exposed)
          const band = float(1).sub(smoothstep(0.035, width, edge))
          // Fade narrow bands into stone as they approach the size of a pixel.
          const seen = float(1).sub(smoothstep(110, 320, positionView.z.abs()))
          let shows: GroundNode = core ? exposed.mul(bedCalm(core)) : exposed
          if (parting) shows = shows.mul(parting)
          else if (core) shows = shows.mul(smoothstep(0.7, 1.2, sin(p.x.mul(BED_BREAK.openKx).add(line.mul(2.4))).add(sin(p.z.mul(BED_BREAK.openKz).add(line.mul(4.1))))))
          const vein = band.mul(seam).mul(shows).mul(cliff).mul(seen)
          amount.assign(mix(amount, vein, uVolcanicAccentBands))
        })
      } else {
        addStandardAccent()
      }
      out.assign(mix(base, accent, amount.mul(accentMode.x).mul(uAccent).mul(0.6)))
    })
    return out
  })()
  const terrainSlope = float(1).sub(surfaceNormal.y)
  const terrainCliff = smoothstep(
    uBlendParams.x,
    uBlendHi.x,
    terrainSlope
      .add(terrainMid.mul(uBlend.mul(CLIFF.midBlend).add(CLIFF.mid)))
      .add(terrainSlow.x.mul(CLIFF.huge).add(terrainMidSlow.x.mul(CLIFF.broad)).add(fine.mul(CLIFF.fine))
        .mul(uBlend).mul(smoothstep(CLIFF.slopeLo, CLIFF.slopeHi, terrainSlope))),
  ).toVar()

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ground = (
    at: any,
    normalY: any,
    rockMask: any,
    rockOnly: boolean | GroundNode = false,
    opts: { alpine: boolean; snow: boolean; lava: boolean; accent?: boolean; volcanicBands?: boolean; ascent?: boolean; roadWeather?: GroundNode; beds?: boolean; mars?: boolean } = { alpine: true, snow: true, lava: true, accent: true, volcanicBands: true },
  ) => {
    const isDynamicRock = typeof rockOnly !== 'boolean'
    // Bed breakup: the rock's wide banding is its beds' own tone, in place of one even wave of height. Only the ground
    // itself asks for it. Caves and springs read this colour at the same position node, and keep one program across worlds.
    const beds: GroundNode | null = opts.beds ? curBed : null, wide: GroundNode | null = opts.beds ? curWide : null
    const atN = at === p ? pN : shadeAt(at).toVar()
    const slow = at === p ? terrainSlow : slowNoise(atN).toVar()
    const huge = slow.x
    const big = at === p ? terrainMidSlow.x : mx_noise_float(atN.mul(ROCK_NOISE.broad)).toVar()
    const mid = at === p ? terrainMid : mx_noise_float(atN.mul(ROCK_NOISE.mid)).toVar()
    const slope = float(1).sub(normalY).toVar()
    // ~1.5 m grain; the terrain's own pixels already have it.
    const grit = at === p ? fine : mx_noise_float(atN.mul(ROCK_NOISE.fine)).toVar()
    // Soil to cliff rock: the slope band widens about its old midpoint (0.27) and its edge wanders
    // with four octaves, so rock comes in as tongues and patches, not a contour line. The extra
    // wander needs some slope, so level ground never grows rock.
    const computeCliff = () => {
      const sh = smoothstep(CLIFF.slopeLo, CLIFF.slopeHi, slope)
      const wSlope = huge.mul(CLIFF.huge).add(big.mul(CLIFF.broad)).add(grit.mul(CLIFF.fine)).mul(uBlend).mul(sh)
      const x = slope.add(mid.mul(uBlend.mul(CLIFF.midBlend).add(CLIFF.mid))).add(wSlope)
      return smoothstep(uBlendParams.x, uBlendHi.x, x)
    }
    const cliff = (rockOnly === true
      ? float(1)
      : at === p && rockOnly === false
        ? terrainCliff
        : isDynamicRock
          ? Fn(() => {
            const c = float(1).toVar()
            If((rockOnly as GroundNode).lessThan(0.5), () => { c.assign(computeCliff()) })
            return c
          })().toVar()
          : computeCliff().toVar()
    )
    let col: GroundNode
    if (rockOnly === true) {
      const strata: GroundNode = wide ? wide.x : sin(at.y.mul(0.3).add(big.mul(7)).add(mid.mul(2.5))).mul(0.5).add(0.5)
      col = mix(pal.rockDark, pal.rockLight, strata.mul(0.22).add(mid.mul(0.45)).add(0.35))
    } else {
      // Skip cliff strata sin(), rock mix, and scree talus on ~75% of terrain pixels (flat/gentle ground),
      // and skip soil blend when rockOnly is dynamically 1 (cave-rock interiors).
      col = Fn((_: unknown[], builder: GroundNode) => {
        if (useShaderF16(builder)) {
          enableF16(builder)
          const shared = {
            c: cliff, huge, big, mid, grit, uScree,
            groundDark: pal.groundDark, groundLight: pal.groundLight,
            rockDark: pal.rockDark, rockLight: pal.rockLight,
          }
          return wide ? terrainBaseBlendBedsF16({ ...shared, strataIn: wide.x }) : terrainBaseBlendF16({ ...shared, atY: at.y })
        }
        const out = vec3(0).toVar()
        const c = cliff.toVar()
        const bedTone = wide ? float(wide.x).toVar() : null
        const soilCol = vec3(0).toVar()
        If(c.lessThan(0.999), () => {
          soilCol.assign(mix(pal.groundDark, pal.groundLight, smoothstep(-1.1, 1.1, huge.mul(0.9).add(big.mul(0.45)).add(mid.mul(0.25)))))
          out.assign(soilCol)
        })
        If(c.greaterThan(0.001), () => {
          const strata: GroundNode = bedTone ?? sin(at.y.mul(0.3).add(big.mul(7)).add(mid.mul(2.5))).mul(0.5).add(0.5)
          const rock = mix(pal.rockDark, pal.rockLight, strata.mul(0.22).add(mid.mul(0.45)).add(0.35)).toVar()
          const rockMix = select(c.greaterThanEqual(0.999), rock, mix(soilCol, rock, c)).toVar()
          out.assign(rockMix)
          // Scree and talus only live in the cliff-foot transition band (0 < cliff < 1).
          const screeAmt = c.mul(float(1).sub(c)).mul(4).mul(uScree).mul(0.7).toVar()
          If(screeAmt.greaterThan(0.001), () => {
            const stones = smoothstep(-0.6, 0.7, grit.add(mid.mul(0.6)))
            const talus = mix(soilCol.mul(0.88), rock.mul(1.1), stones)
            out.assign(mix(rockMix, talus, screeAmt))
          })
        })
        return out
      })()
    }

    // Mask-guard dark basalt rock blending (present on volcanic, crater, and cavern terrains).
    // Basalt mask, shore strand blend, and rich macro warmth/luminance: fused in hardware f16 on shader-f16 WebGPU.
    const preBasalt = col
    const basaltShoreMacro = (Fn((_: unknown[], builder: GroundNode) => {
      if (useShaderF16(builder)) {
        enableF16(builder)
        const rockOnlyArg = rockOnly === true ? float(1) : isDynamicRock ? (rockOnly as GroundNode) : float(0)
        return terrainBasaltShoreMacroF16({
          baseCIn: preBasalt, rmIn: rockMask, slopeIn: slope, bigIn: big, midIn: mid, gritIn: grit, uBlendIn: uBlend,
          dyIn: aboveWaterAt(at), blendLoIn: uBlendParams.z, blendHiIn: uBlendHi.y, isRockOnly: rockOnlyArg,
          darkRockA: pal.darkRockA, darkRockB: pal.darkRockB, shoreCol: pal.shore,
          richOn: float(rich ? 1 : 0), m1In: rich ? slow.y : float(0), m2In: rich ? slow.z : float(0), uMacroIn: uMacro,
        })
      }
      const baseC = vec3(preBasalt).toVar()
      const c = vec3(baseC).toVar()
      const amt = float(0).toVar()
      const rm = rockMask.toVar()
      If(rm.greaterThan(BASALT.min), () => {
        const basalt = mix(pal.darkRockA, pal.darkRockB, smoothstep(-0.8, 0.8, big.mul(0.7).add(mid.mul(0.3))))
        const basaltEdge = rm.add(big.mul(BASALT.broad).add(mid.mul(BASALT.mid)).mul(uBlend).mul(rm.mul(float(1).sub(rm)).mul(4)))
        const clamped = basaltEdge.mul(float(BASALT.base).add(smoothstep(BASALT.lo, BASALT.hi, slope).mul(BASALT.gain))).clamp(0, 1).toVar()
        c.assign(mix(baseC, basalt, clamped))
        amt.assign(clamped)
      })
      const rockShore = () => {
        const dy = aboveWaterAt(at).toVar()
        If(dy.lessThan(5.0), () => {
          c.assign(mix(c, pal.shore, float(1).sub(smoothstep(0, 5, dy)).mul(0.4)))
        })
      }
      const groundShore = () => {
        const strand = aboveWaterAt(at).add(big.mul(3.5).add(mid.mul(1.6)).add(grit.mul(0.5)).mul(uBlend)).toVar()
        If(strand.lessThan(uBlendHi.y), () => {
          c.assign(mix(c, pal.shore, float(1).sub(smoothstep(uBlendParams.z, uBlendHi.y, strand)).mul(0.9)))
        })
      }
      if (rockOnly === true) {
        rockShore()
      } else if (isDynamicRock) {
        If((rockOnly as GroundNode).greaterThan(0.5), rockShore).Else(groundShore)
      } else {
        groundShore()
      }
      if (rich) {
        const warm = slow.z.mul(0.07).mul(uMacro).toVar()
        c.assign(c.mul(slow.y.mul(0.1).mul(uMacro).add(1)).mul(vec3(float(1).add(warm), 1, float(1).sub(warm))))
      }
      return vec4(c, amt)
    })() as GroundNode).toVar()
    col = basaltShoreMacro.xyz
    const rockAmount = basaltShoreMacro.w

    if (rich && opts.accent !== false) col = mineralAccent(at, col, cliff, big, mid, slow, opts.volcanicBands !== false, beds)

    // Compile-time omit Alpine tundra zone on non-Alpine worlds.
    let zone: GroundNode = float(0)
    if (opts.alpine) {
      const preAlpine = col
      const alpineRes = Fn(() => {
        const baseC = vec3(preAlpine).toVar()
        const out = vec3(baseC).toVar()
        const z = float(0).toVar()
        If(alpine.greaterThan(0.5), () => {
          const zIn = at.y.add(big.mul(18)).add(huge.mul(30).add(mid.mul(5)).mul(uBlend)).toVar()
          If(zIn.greaterThan(uSnowParams.z), () => {
            const zVal = smoothstep(uSnowParams.z, uSnowHi.y, zIn).toVar()
            z.assign(zVal)
            const tundra = mix(color(0x8a8452), color(0x6f6a5c), smoothstep(-0.4, 0.6, mid))
            out.assign(mix(baseC, tundra, zVal.mul(float(1).sub(cliff))))
          })
        })
        return vec4(out, z)
      })().toVar()
      col = alpineRes.xyz
      zone = alpineRes.w
    }

    // Compile-time omit snow calculation on snowless worlds, and gate by slope and height bounds.
    const ascentSnowPack = opts.ascent && opts.snow
      ? ascentSnow(at.y, slope, snowLine, huge, big, mid, grit, opts.roadWeather)
      : null
    let snow: GroundNode = ascentSnowPack ? ascentSnowPack.x : float(0)
    if (opts.snow && !ascentSnowPack) {
      snow = Fn(() => {
        const s = float(0).toVar()
        If(snowLine.lessThan(10000).and(slope.lessThan(0.5)), () => {
          const sIn = at.y.add(big.mul(22)).add(mid.mul(6)).add(huge.mul(16).add(grit.mul(3)).mul(uBlend)).toVar()
          If(sIn.greaterThan(uSnowParams.x), () => {
            s.assign(smoothstep(uSnowParams.x, uSnowHi.x, sIn).mul(float(1).sub(smoothstep(0.22, 0.5, slope))))
          })
        })
        return s
      })().toVar()
    }
    if (opts.mars && opts.snow) {
      // Only convex lips shed the surrounding sand. The cooler north face keeps
      // more rime. Fixed aspect so the surface under the tyres never follows the clock.
      // Keep in step with evalTerrainSnowCover.
      const lip = smoothstep(0.12, 0.46, bakedCavity.negate())
      const shade = smoothstep(-0.12, 0.32, surfaceNormal.z.negate())
      const flecks = smoothstep(-0.18, 0.24, mid.add(grit.mul(0.35)))
      snow = snow.mul(lip).mul(shade.mul(0.22).add(0.12)).mul(flecks).toVar()
    }
    if (opts.lava) col = col.mul(float(1).sub(glow.mul(rockMask).mul(0.28)))
    if (opts.snow) {
      const upperSnow = ascentSnowPack ? mix(snowColour, color(0x96bbd2), ascentSnowPack.y) : snowColour
      col = mix(col, upperSnow, snow)
    }

  return { col, cliff, mid, big, grit, zone, snow, rockAmount, ascentIce: ascentSnowPack?.y ?? float(0) }
  }
  // Persistent non-subscribing consumers (GroundCover, SeabedLife, MarsPebbles) share
  // one shader across world switches, so shared/single ground helpers keep full biome flags.
  // Captured object-group uniforms are not allowed here: keep shared uniforms in renderGroup to avoid per-object naming collisions.
  const sharedGroundFns: [GroundNode | null, GroundNode | null] = [null, null]
  const getSharedGroundFn = (): GroundNode => {
    const idx = rich ? 1 : 0
    let fn = sharedGroundFns[idx]
    if (!fn) {
      fn = Fn(([at, ny, rMask, rOnly]: [GroundNode, GroundNode, GroundNode, GroundNode]) => {
        return ground(at, ny, rMask, rOnly).col
      }, { at: 'vec3', ny: 'float', rMask: 'float', rOnly: 'float', return: 'vec3' })
      sharedGroundFns[idx] = fn
    }
    return fn
  }

  let base = ground(p, surfaceNormal.y, volcanic, false, { alpine: false, snow: false, lava: false, accent: false, volcanicBands: false })
  const cliff = terrainCliff
  const mid = terrainMid
  const big = terrainMidSlow.x
  const aboveSea = aboveWaterAt(p)
  // Wet shores (issue 429, #524, surfaceLook.ts): gradual, multi-scale noise-broken feathering
  // from saturated shore into dry land (0 away from a water sea's edge or on lava/frozen seas).
  const wetOn = uniform(0).setGroup(renderGroup).onRenderUpdate(() => (wetShoresActive(wetShoresSetting(), glow.value > 0.5, waterSeaFrozen.value === true) ? 1 : 0))
  const shoreWetAt = (above: GroundNode, atN: GroundNode, broad: GroundNode, middle: GroundNode): GroundNode => Fn((_: unknown[], builder: GroundNode) => {
    const out = float(0).toVar()
    const h = above.toVar()
    If(wetOn.greaterThan(0.5).and(h.lessThan(WET_REACH)).and(h.greaterThan(WET_UNDER_GONE)), () => {
      const fine = mx_noise_float(atN.mul(0.38))
      if (useShaderF16(builder)) {
        enableF16(builder)
        out.assign(terrainShoreWetEvalF16({ hIn: h, bigIn: broad, midIn: middle, fineIn: fine }))
      } else {
        const shoreNoise = broad.mul(0.35).add(middle.mul(0.4)).add(fine.mul(0.25))
        const top = shoreNoise.mul(0.5).add(0.5).clamp().mul(WET_REACH - WET_REACH_LEAST).add(WET_REACH_LEAST).toVar()
        // The dry cap is the end of the ramp. Start fading above the fully wet strip.
        const upper = float(1).sub(smoothstep(top.mul(WET_FULL_SHARE), top, h))
        out.assign(pow(upper, float(WET_FEATHER)).mul(hermite(h, WET_UNDER_GONE, 1 / (WET_UNDER_FROM - WET_UNDER_GONE))))
      }
    })
    return out
  })()
  const shoreWet: GroundNode = shoreWetAt(aboveSea, pN, big, mid).toVar()
  /** Ground `col` as dark and saturated as `wet` of it is soaked. */
  const wetGround = (col: GroundNode, wet: GroundNode): GroundNode => Fn((_: unknown[], builder: GroundNode) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return terrainShoreWetF16({ col, shoreWet: wet })
    }
    return mix(col, pow(max(col, vec3(0)), vec3(WET_POWER)).mul(WET_GAIN), wet)
  })()
  /** The roughness `r` of ground that is `wet`: glossy, by the ground's own noise. */
  const wetGroundRoughness = (r: GroundNode, middle: GroundNode, wet: GroundNode): GroundNode => Fn((_: unknown[], builder: GroundNode) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return terrainWettedRoughF16({ rIn: r, midIn: middle, shoreWetIn: wet })
    }
    return mix(r, middle.mul(0.5).add(0.5).clamp().mul(WET_ROUGHNESS[1] - WET_ROUGHNESS[0]).add(WET_ROUGHNESS[0]), wet)
  })()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let coverShade: ((at: any, col: any) => any) | null = null

  const roadAttr = attribute<'float'>('road', 'float')
  const roadBase = clipmap ? float(pixelSurface.w) : roadAttr
  const edge = ROAD_WIDTH / 2
  const track = uniform(0)
  const wear = uniform(1)

  // High-resolution sub-metre RoadField lookup near camera, blending into the base distance over 66..84 m.
  const roadSample = Fn(() => {
    // Past the road texture the direction is a fixed one, never (0.5, 0.5): that decodes to a zero
    // vector, atan(0, 0) is undefined, and on Apple GPUs it is NaN, which blackened all terrain
    // beyond 88 m. The direction's weight (alongValid) is 0 out there, so its value is never seen.
    const out = vec4(roadBase.mul(1 / ROAD_FIELD_MAX_DIST).min(1), 1.0, 0.5, 0).toVar()
    const dCam = camDist.toVar()
    const pxz = vec2(p.x, p.z).toVar()
    // RoadField covers distances <= 14 m; vertex roadDist >= 22 m guarantees the fragment is off-road
    // even across LOD1 diagonals, letting ~85% of near terrain skip the 1 MB RoadField texture fetch.
    If(dCam.lessThan(88).and(roadTexActive.greaterThan(0.5)).and(roadBase.lessThan(22)), () => {
      out.assign(texture(roadField.texture, pxz.mul(1 / ROAD_TEX_SPAN)).level(float(0)))
    })
    return out
  })().toVar()
  const roadDist = Fn(() => {
    const d = roadBase.toVar()
    If(texBlend.greaterThan(0.001), () => {
      d.assign(mix(d, roadSample.r.mul(ROAD_FIELD_MAX_DIST), texBlend))
    })
    return d
  })().toVar()

  // Analytic wrapped distance to the nearest spawn / materialization pad for circular staging surfaces (#169).
  // All pad terms multiply by roadFade (0 past 500 m), so distant terrain skips the pad check + sqrt.
  const padDist = Fn(() => {
    const out = float(1000).toVar()
    const dCam = camDist.toVar()
    If(dCam.lessThan(505).and(uPadCount.greaterThan(0.5)), () => {
      const p2 = vec2(p.x, p.z)
      let best2: GroundNode
      if (MAX_PADS === 1) {
        const d = p2.sub(padUniforms[0]).toVar()
        const wd = d.sub(uWorldSize.mul(floor(d.mul(uInvWorldSize).add(0.5)))).toVar()
        best2 = wd.dot(wd).toVar()
      } else {
        best2 = float(1e9).toVar()
        for (let k = 0; k < MAX_PADS; k++) {
          const d = p2.sub(padUniforms[k]).toVar()
          const wd = d.sub(uWorldSize.mul(floor(d.mul(uInvWorldSize).add(0.5)))).toVar()
          const d2 = wd.dot(wd)
          const activeD2 = mix(float(1e9), d2, step(float(k + 0.5), uPadCount)).toVar()
          If(activeD2.lessThan(best2), () => { best2.assign(activeD2) })
        }
      }
      // Pad aprons/shoulders fade out within ~36 m (best2 < 1600); skip sqrt on ~99% of terrain pixels.
      If(best2.lessThan(1600), () => {
        out.assign(best2.sqrt())
      })
    })
    return out
  })().toVar()

  // Fade wheel ruts smoothly as roads enter the circular pad apron so no circular rut ring forms.
  const rutPadFade = smoothstep(float(11.0), float(17.5), padDist).toVar()
  const uLookOn = uniform(0)

  // Compile-time split of made-road (isTrack=false) vs natural-track (isTrack=true) pad and road signals
  // so every world compiles only its active road/pad path (pruning the unused branch and wobble noise).
  const makeRoadPadNodes = (isTrack: boolean, withRouteLook: boolean) => {
    const padSignals = Fn((_: unknown[], builder: GroundNode) => {
      const out = vec4(0, 0, 0, 0).toVar()
      const dPad = padDist.toVar()
      If(dPad.lessThan(50), () => {
        if (useShaderF16(builder)) {
          enableF16(builder)
          out.assign(isTrack
            ? terrainPadSignalsTrackF16({
              dPadIn: dPad, bigIn: big, midIn: mid, fineIn: fine, roadFadeIn: roadFade,
              nearRoadFadeIn: nearRoadFade, uPadFeatherIn: uPadFeather, uPadWornIn: uPadWorn,
              uPadShoulderInvSpanIn: uPadShoulderInvSpan, uPadEdgeIn: uPadEdge,
            })
            : terrainPadSignalsMadeF16({
              dPadIn: dPad, bigIn: big, midIn: mid, fineIn: fine, roadFadeIn: roadFade,
              nearRoadFadeIn: nearRoadFade, uPadFeatherIn: uPadFeather, uPadMadeIn: uPadMade,
              uPadShoulderInvSpanIn: uPadShoulderInvSpan, uPadEdgeIn: uPadEdge,
            }))
        } else {
          const padRagged = dPad.add(big.mul(0.5).add(mid.mul(0.35)).add(fine.mul(0.12)).mul(uPadFeather)).toVar()
          const pMask = (isTrack
            ? invHermite(padRagged.add(mid.mul(0.35)).add(fine.mul(0.25)), uPadWorn.x, uPadWorn.y)
            : invHermite(padRagged, uPadMade.x, uPadMade.y)
          ).mul(roadFade)
          // Trodden dust and grit beyond the apron, patchy, gone a feather and a half past its edge.
          const pShoulder = invHermite(padRagged, PAD_SURFACE_RADIUS - 2, uPadShoulderInvSpan)
            .mul(hermite(mid.add(fine.mul(0.5)), -0.45, 1.25).mul(0.45).add(0.55))
            .mul(uPadEdge.x).mul(roadFade).mul(0.6)
          // Subtle circular pad apron rim and architectural expansion ring (not a road loop).
          const pCollar = hermite(dPad, PAD_SURFACE_RADIUS - 1.3, 1.25)
            .mul(invHermite(dPad, PAD_SURFACE_RADIUS - 0.2, 1 / 0.6)).mul(nearRoadFade).mul(uPadEdge.y)
          const pSeam = isTrack ? float(0) : invHermite(dPad.sub(10.8).abs(), 0.025, 1 / 0.07).mul(nearRoadFade)
          out.assign(vec4(pMask, pShoulder, pCollar, pSeam))
        }
      })
      return out
    })().toVar()
    const padMask = padSignals.x
    const padShoulder = padSignals.y
    const padCollar = padSignals.z
    const padSeam = padSignals.w

    // Skip all road mask smoothsteps, rut noise, and guide channels on ~88% of off-road terrain pixels (roadDist >= 8 m).
    const roadSignals = Fn(() => {
      const out = vec4(0, 0, 0, 0).toVar()
      const d = roadDist.toVar()
      const rf = roadFade.toVar()
      If(d.lessThan(8.0).and(rf.greaterThan(0.001)), () => {
        const fade = rutPadFade.toVar()
        if (!isTrack) {
          const m = invHermite(d, edge - 0.35, 1 / 0.7).toVar()
          // Twin recessed composite guide tracks at +/-1.65 m with 0.5 m transverse anti-slip rib texture.
          const gOff = d.sub(1.65).abs()
          const gChannel = invHermite(gOff, 0.16, 1 / 0.49).mul(nearRoadFade).mul(fade)
          out.assign(vec4(m.mul(rf), m, float(0), gChannel))
        } else {
          // Organic multi-scale shoulder breakup (broad wind-drift + medium gravel + fine grit)
          // so natural tracks feather organically into local ground instead of ruler-straight stripes (#690).
          const gritDrift = mid.mul(1.55).add(fine.mul(0.75)).add(big.mul(0.45))
          const ragged = d.add(gritDrift).toVar()
          If(ragged.lessThan(5.6), () => {
            const worn = invHermite(ragged, 1.1, 1 / 3.8)
            const r = float(0).toVar()
            If(d.lessThan(3.4).and(fade.greaterThan(0.01)), () => {
              const wobble = mx_noise_float(pN.mul(0.21)).mul(0.16)
              const rOff = d.sub(RUT_HALF_TRACK).add(wobble).abs()
              const dustBreak = float(0.68).add(fine.mul(0.18)).clamp(0.45, 0.92)
              r.assign(invHermite(rOff, 0.16, 1 / 0.58).mul(fade).mul(dustBreak))
            })
            const crown = invHermite(d, 0.25, 1 / 0.65)
            const edgeFade = invHermite(ragged, 2.8, 1 / 2.6)
            const trackAmount = worn.mul(wear).mul(float(1).sub(crown.mul(0.28))).mul(0.76).add(r.mul(0.32)).clamp(0, 0.92).mul(edgeFade)
            out.assign(vec4(trackAmount.mul(rf), float(0), r, float(0)))
          })
        }
      })
      return out
    })().toVar()
    const roadPaved = roadSignals.x
    const made = roadSignals.y
    const rut = roadSignals.z
    const guideChannel = roadSignals.w
    const paved = max(roadPaved, padMask).toVar()
    /** The composite road's share: all of it with no look, only the pad apron under one. */
    const legacyPaved = mix(paved, padMask, uLookOn).toVar()
    /**
     * Shared near-road along-vector evaluation (within 64 m only): x slabJoint (made roads only),
     * y ribWave, z angle along road (16 m a turn), w along weight for Alpine road looks.
     */
    const roadAlongWave = Fn(() => {
      const out = vec4(0, 0.5, 0, 0).toVar()
      const dCam = camDist.toVar()
      const dRoad = roadDist.toVar()
      const sample = roadSample.toVar()
      const blend = texBlend.toVar()
      const maxReach = withRouteLook
        ? select(uLookOn.greaterThan(0.5), float(Math.max(LOOK_REACH, 6.0)), float(6.0))
        : float(6.0)
      If(dCam.lessThan(66).and(dRoad.lessThan(maxReach)).and(roadTexActive.greaterThan(0.5)), () => {
        const alongVec = vec2(sample.g, sample.b).mul(2).sub(1).toVar()
        const alongValid = hermite(alongVec.length(), 0.28, 1 / 0.47).mul(blend).toVar()
        const theta = atan(alongVec.y, alongVec.x).toVar()
        if (withRouteLook) {
          If(dRoad.lessThan(6.0), () => {
            if (!isTrack) out.x.assign(invHermite(sin(theta).abs(), 0.02, 1 / 0.075).mul(alongValid).mul(nearRoadFade))
            out.y.assign(cos(theta.mul(32)).mul(0.5).add(0.5))
          })
          const lookCond = LOOK_REACH < 6.0 ? uLookOn.greaterThan(0.5).and(dRoad.lessThan(LOOK_REACH)) : uLookOn.greaterThan(0.5)
          If(lookCond, () => {
            out.z.assign(theta)
            out.w.assign(alongValid.mul(invHermite(dCam, 44, 0.05)))
          })
        } else {
          if (!isTrack) out.x.assign(invHermite(sin(theta).abs(), 0.02, 1 / 0.075).mul(alongValid).mul(nearRoadFade))
          out.y.assign(cos(theta.mul(32)).mul(0.5).add(0.5))
        }
      })
      return out
    })().toVar()
    const slabJoint = roadAlongWave.x
    const ribWave = roadAlongWave.y
    const roadAlong = roadAlongWave.zw
    return { padSignals, padMask, padShoulder, padCollar, padSeam, roadSignals, roadPaved, made, rut, guideChannel, paved, legacyPaved, roadAlongWave, slabJoint, ribWave, roadAlong }
  }
  const LOOK_REACH = edge + 4
  let curRoadPad = makeRoadPadNodes(false, false)

  // Rise [4.15, 4.85] and fall [5.05, 5.65] never overlap; outside (4.15, 5.65) shoulder bevel is 0.
  const shoulderBevelNode = () => hermite(roadDist, 4.15, 1 / 0.7).mul(invHermite(roadDist, 5.05, 1 / 0.6)).mul(nearRoadFade)

  // Skip sun dot + snow shadow smoothstep on all snowless worlds, lowlands, and sunlit faces.
  const makeSnowShadowAmt = (curSnow: GroundNode, pavedNode: GroundNode) => Fn(() => {
    const out = float(0).toVar()
    const s = curSnow.toVar()
    If(s.greaterThan(0.001).and(sunDaylight.greaterThan(0.001)), () => {
      const ndotl = surfaceNormal.dot(sunDir)
      const snowAway = invHermite(ndotl, -0.18, 1 / 0.53)
      out.assign(s.mul(float(1).sub(pavedNode)).mul(snowAway).mul(sunDaylight))
    })
    return out
  })().toVar()
  let curSnowShadowAmt: GroundNode = float(0)
  // Share one world-space squared pixel footprint (derivatives stay in uniform control flow);
  // defer sqrt() to narrow resolution transition bands and active Alpine road-look pixels.
  const pDx = p.dFdx().toVar(), pDy = p.dFdy().toVar()
  const worldFootprintSq = max(pDx.dot(pDx), pDy.dot(pDy)).toVar()

  // ---- Alpine road looks (#319, `terrain.alpineRoadLook`) ----------------------------------------
  // Three ways to draw Alpine's made road, picked by one uniform so that switching builds nothing:
  // 1 a fitted granite and slate causeway, 2 hexagonal basalt decking with a mineral kerb, 3 a
  // crushed-granite pass with bedrock showing through. Every term sits behind `uLookOn` and the
  // road's reach, so ground away from a road pays one comparison, and with the look at 0 the road
  // is the slate composite exactly as before.
  //
  // What can be seen from where decides how each is built. The road's direction comes from the
  // RoadField texture, which ends 88 m from the camera, and past it the distance to the road is one
  // value per 4 m vertex: true at the road's edge, wrong within a few metres of its centreline. So
  // whatever must read from a hillside or a jet (stones, panels, bedrock, kerbs, verges, drifted
  // snow) is laid out in world space or keyed to the edge, and only what is seen from the driving
  // seat (kerb joints, wheel troughs, ruts, markers) uses the direction or the centreline.
  const lookOverride = uniform(0)
  // The map repeats in world space, including in the aerial clipmap. The
  // half-texel offset aligns its first and last samples to the tile edges.
  const weight = Fn(() => {
    const w = float(0).toVar()
    If(lookOverride.equal(1).and(roadDist.lessThan(edge + 4)).and(camDist.lessThan(505)), () => {
      const uv = p.xz.mul(uInvWorldSize).add(0.5).fract().mul((STYLE_N - 1) / ROAD_TEX_N).add(0.5 / ROAD_TEX_N)
      w.assign(texture(roadField.texture, uv).level(float(0)).a)
    })
    return w
  })().toVar()
  const uLook = select(lookOverride.equal(1), select(weight.greaterThan(0.5), float(1), float(3)), lookOverride.sub(1)).toVar()
  // Gravel fills the gaps as the fitted stones give way to the pass. Both
  // patterns meet at the same aggregate colour and roughness at equal weight.
  const patternStrength = select(lookOverride.equal(1), smoothstep(float(0), float(0.48), weight.sub(0.5).abs()), float(1)).toVar()
  const uLegacyDetail = uniform(1)
  const uLookSmooth = select(uLook.greaterThan(2.5), float(0.25), float(1)).toVar()
  // Biome-adaptive procedural road surface palette (#319): updated in setLook() from PLANET_ROAD_SURFACES
  // so every planet gets its own cohesive flagstones, kerbs, mineral pass, bedrock, cobbles, and verge
  // with zero extra textures and zero extra shader pipelines.
  const initRoutePal = roadSurfacePaletteFor(LOOK_ALPINE)
  const routePal = {
    stoneDark: uniform(new THREE.Color(initRoutePal.stoneDark)),
    stoneLight: uniform(new THREE.Color(initRoutePal.stoneLight)),
    stoneWarm: uniform(new THREE.Color(initRoutePal.stoneWarm)),
    accentDark: uniform(new THREE.Color(initRoutePal.accentDark)),
    accentLight: uniform(new THREE.Color(initRoutePal.accentLight)),
    kerbDark: uniform(new THREE.Color(initRoutePal.kerbDark)),
    kerbLight: uniform(new THREE.Color(initRoutePal.kerbLight)),
    joint: uniform(new THREE.Color(initRoutePal.joint)),
    passDark: uniform(new THREE.Color(initRoutePal.passDark)),
    passLight: uniform(new THREE.Color(initRoutePal.passLight)),
    bedrockDark: uniform(new THREE.Color(initRoutePal.bedrockDark)),
    bedrockLight: uniform(new THREE.Color(initRoutePal.bedrockLight)),
    cobbleDark: uniform(new THREE.Color(initRoutePal.cobbleDark)),
    cobbleLight: uniform(new THREE.Color(initRoutePal.cobbleLight)),
    vergeSoil: uniform(new THREE.Color(initRoutePal.vergeSoil)),
    vergeCast: uniform(new THREE.Color(initRoutePal.vergeCast)),
    vergeGrowthDark: uniform(new THREE.Color(initRoutePal.vergeGrowthDark)),
    vergeGrowthLight: uniform(new THREE.Color(initRoutePal.vergeGrowthLight)),
  }
  const routeRough = uniform(new THREE.Vector4(...initRoutePal.roughness))
  const routeParams = uniform(new THREE.Vector2(initRoutePal.vergeGrowthStrength, initRoutePal.passStrength))
  const FLAG = 1.45 // m, causeway flagstone spacing
  const COBBLE = 0.32 // m, the pass's loose stone spacing
  const HEX = 2.8 // m, decking panel across flats
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const hash2 = (g: any) => sin(vec2(g.dot(vec2(127.1, 311.7)), g.dot(vec2(269.5, 183.3)))).mul(43758.5453).fract()
  /** 1 while a pattern of this size (m) covers a few pixels, 0 once it is under about one. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const seen = (foot: any, size: number) => float(1).sub(smoothstep(float(size * 0.22), float(size * 0.6), foot))

  /**
   * Jittered cells of `size` metres at `at`. x: distance to the nearest point, y: distance from the
   * border with the next nearest (both in metres), z: the cell's own random number. Call inside Fn.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cellsFn = Fn(([at, size]: [any, any]) => {
    const cellAt = at.div(size).toVar()
    const cell = floor(cellAt).toVar()
    const fr = cellAt.sub(cell).toVar()
    const f1 = float(9).toVar()
    const f2 = float(9).toVar()
    const id = float(0).toVar()
    Loop(
      { start: -1, end: 2, type: 'int', condition: '<' },
      { start: -1, end: 2, type: 'int', condition: '<' },
      ({ i, j }) => {
        const off = vec2(float(i), float(j))
        const h = hash2(cell.add(off)).toVar()
        const r = off.add(h.mul(0.76).add(0.12)).sub(fr).toVar()
        const d2 = r.dot(r).toVar()
        f2.assign(min(f2, max(f1, d2)))
        id.assign(select(d2.lessThan(f1), h.x, id))
        f1.assign(min(f1, d2))
      },
    )
    const near: GroundNode = f1.sqrt().toVar()
    return vec3(near.mul(size) as GroundNode, f2.sqrt().sub(near).mul(size) as GroundNode, id)
  }, { at: 'vec2', size: 'float', return: 'vec3' })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cells = (at: any, size: number) => cellsFn(at, float(size))

  /**
   * The pattern. x: tone (which stone, panel or bedrock), y: joint, crack or recess, z: how much
   * of the pixel is road surface, w: the kerb (1, 2) or the wheel ruts (3).
   * On Mobile Minimal..High (`leanMobile`), omit the 3x3 Voronoi `cells()` loops; omit Look 2
   * hexagonal decking unless `includeDecking` is active (`alpineRoadLook === 3`).
   */
  const makeLookPat = (
    leanMobileRoute: boolean, includeDecking: boolean, padMaskNode: GroundNode, roadAlongNode: GroundNode,
    roadWeather: GroundNode | null = null, marsPass = false,
  ) => Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    const d = roadDist.toVar()
    const dCam = camDist.toVar()
    const footSq = worldFootprintSq.toVar()
    const q = vec2(pN.x, pN.z).toVar()
    const m = mid.toVar()
    const f = fine.toVar()
    const bg = big.toVar()
    const along = roadAlongNode.toVar()
    const nearTex = texBlend.toVar()
    const rutFade = rutPadFade.toVar()
    If(uLookOn.greaterThan(0.5).and(d.lessThan(LOOK_REACH)).and(dCam.lessThan(505)), () => {
      const foot = footSq.sqrt().toVar()
      const keep = roadFade.mul(float(1).sub(padMaskNode))
      const causewayBranch = () => {
        // 1 Causeway: fitted granite and slate. Both paths give each stone a single palette ID.
        const toneVal = float(0.38).toVar()
        const joint = float(0).toVar()
        const stones = seen(foot, FLAG).toVar()
        if (leanMobileRoute) {
          // Stagger the courses and skew the cuts with two triangular waves. The existing
          // grain roughens the edges only. A continuous noise ID paints contour rings (#1506).
          const skew = q.yx.mul(vec2(0.21, 0.17)).add(m.mul(0.4)).fract().sub(0.5).abs()
          const bed = q.mul(vec2(0.82 / FLAG, 1.18 / FLAG)).add(skew.mul(0.94)).add(f.mul(0.042)).toVar()
          const tile = vec2(bed.x.add(floor(bed.y).mul(0.5)), bed.y).toVar()
          // Interleaved gradient noise per tile keeps adjacent stones distinct along both axes.
          const id = floor(tile).dot(vec2(0.06711056, 0.00583715)).fract().mul(52.982).fract()
          toneVal.assign(mix(float(0.38), id, stones))
          const fromCentre = tile.fract().sub(0.5).abs().toVar()
          const radius = max(fromCentre.x, fromCentre.y)
          const aa = max(float(0.014), foot.mul(0.5 / FLAG)).toVar()
          joint.assign(smoothstep(float(0.476).sub(aa), aa.add(0.476), radius).mul(stones))
        } else {
          // Skip 3x3 Voronoi cells() (18 sin + 2 sqrt) once flagstones fall below pixel size (~50 m).
          If(stones.greaterThan(0.001), () => {
            const flag = cells(q, FLAG).toVar()
            const gap = flag.y
            const id = flag.z
            const jointW = max(float(0.06), foot.mul(0.9)).toVar()
            // 1 in the joint itself, falling through 0.35 across each stone's worn shoulder.
            // Skip joint smoothstep div on ~80% of flagstone interiors and shoulder Hermite past 0.34.
            const jMain = float(0).toVar()
            const jHi = jointW.mul(1.5).toVar()
            If(gap.lessThan(jHi), () => {
              const jLo = jointW.mul(0.35).toVar()
              If(gap.greaterThan(jLo), () => { jMain.assign(float(1).sub(smoothstep(jLo, jHi, gap))) })
                .Else(() => { jMain.assign(1) })
            })
            const jShoulder = float(0).toVar()
            If(gap.lessThan(0.34), () => { jShoulder.assign(invHermite(gap, 0, 1 / 0.34).mul(0.35)) })
            joint.assign(max(jMain, jShoulder).mul(stones))
            toneVal.assign(mix(float(0.38), id, stones))
          })
        }
        // A course of kerb stones along each edge, a metre long, with one seam inside it.
        // Rise [edge-1.12, edge-1.0] and fall [edge-0.04, edge+0.12] never overlap; skip outside kerb band.
        const kerb = float(0).toVar()
        If(d.greaterThan(edge - 1.12).and(d.lessThan(edge + 0.12)), () => {
          kerb.assign(1)
          If(d.lessThan(edge - 1.0), () => { kerb.assign(hermite(d, edge - 1.12, 1 / 0.12)) })
            .ElseIf(d.greaterThan(edge - 0.04), () => { kerb.assign(invHermite(d, edge - 0.04, 1 / 0.16)) })
        })
        const kerbJoint = float(0).toVar()
        If(kerb.greaterThan(0.001).and(along.y.greaterThan(0.001)), () => {
          kerbJoint.assign(invHermite(sin(along.x.mul(8)).abs(), 0.03, 1 / 0.11).mul(along.y))
        })
        // Narrow 0.14 m kerb seam: skip invHermite + seen() across ~98.5% of Causeway road pixels.
        const kerbSeam = float(0).toVar()
        const seamD = d.sub(edge - 1.06).abs().toVar()
        If(seamD.lessThan(0.07), () => {
          const ks = float(1).toVar()
          If(seamD.greaterThan(0.02), () => { ks.assign(invHermite(seamD, 0.02, 20)) })
          kerbSeam.assign(ks.mul(seen(foot, 0.5)))
        })
        out.assign(vec4(
          toneVal,
          max(mix(joint, kerbJoint, kerb), kerbSeam),
          invHermite(d, edge - 0.14, 1 / 0.28),
          kerb,
        ))
      }
      const passBranch = () => {
        // 3 Pass: compacted gravel with a ragged edge, worn through to pale bedrock in places, and
        // loose stones: a few bedded in the road, many thrown to its shoulders.
        const slabNoise = mx_noise_float(vec3(q.x.mul(0.11), q.y.mul(0.11), 55.5))
        const slab = hermite(slabNoise.add(bg.mul(0.3)).add(m.mul(0.2)), 0.05, 1 / 0.45).toVar()
        const stoneShade = float(0).toVar()
        if (!leanMobileRoute && !marsPass) {
          const cobSeen = seen(foot, COBBLE * 0.7).toVar()
          // Skip 3x3 Voronoi cells() (18 sin + 2 sqrt) once loose 32 cm cobbles fall below pixel size (~15 m).
          If(cobSeen.greaterThan(0.001), () => {
            const shoulder = hermite(d.add(m), edge - 3.2, 1 / 2.6).mul(invHermite(d.add(m.mul(0.8)), edge + 1.0, 1 / 2.6))
            const cob = cells(q, COBBLE).toVar()
            // Which cells hold a stone, and how big: more and bigger on the shoulders.
            // Guard margin fract() and smoothstep() behind holds > 0.5 (skips 52-93% of cobble pixels).
            const holds = step(mix(float(0.93), float(0.52), shoulder), cob.z).toVar()
            If(holds.greaterThan(0.5), () => {
              // Broken stone is angular: the cell itself, set back from its borders by a varying margin.
              const margin = cob.z.mul(7.3).fract().mul(0.07).add(0.035).toVar()
              const edgeW = max(float(0.015), foot.mul(0.7))
              const stone = smoothstep(margin, margin.add(edgeW), cob.y).mul(cobSeen)
              stoneShade.assign(stone.mul(cob.z.mul(3.7).fract().mul(0.5).add(0.5)))
            })
          })
        }
        // One pair per lane. Keep the compact tread and its feathered
        // edges within the same distance field all the way to 66 m.
        const ruts = (marsPass
          ? invHermite(d.sub(RUT_HALF_TRACK).add(m.mul(0.045)).abs(), 0.13, 1 / 0.24)
          : invHermite(d.sub(RUT_HALF_TRACK).add(m.mul(0.12)).abs(), 0.25, 1 / 0.45)).mul(nearTex).mul(rutFade)
        const stone = roadWeather ? max(float(slab), float(roadWeather.x).mul(0.9)) : slab
        const rutOnStone = marsPass ? ruts : ruts.mul(float(1).sub(slab.mul(0.6)))
        const tyreShade = roadWeather ? rutOnStone.mul(float(1).sub(roadWeather.x.mul(1.45).min(1))) : rutOnStone
        out.assign(vec4(
          marsPass ? stone.mul(smoothstep(2.6, 4.2, d)) : stone,
          stoneShade,
          (marsPass
            ? invHermite(d.add(m.mul(0.42)).add(f.mul(0.16)), 3.8, 1 / 1.8)
            : invHermite(d.add(m.mul(1.9)).add(f.mul(0.55)), edge - 2.1, 1 / 2.8)).mul(routeParams.y),
          tyreShade,
        ))
      }
      if (includeDecking) {
        If(uLook.lessThan(1.5), causewayBranch).ElseIf(uLook.lessThan(2.5), () => {
          // 2 Decking: hexagonal basalt panels, a brushed mineral kerb, wheel troughs near the camera.
          const panels = seen(foot, HEX).toVar()
          const toneVal = float(0.45).toVar()
          const joint = float(0).toVar()
          // Skip hex lattice wrap + hash2 when panels are sub-pixel.
          If(panels.greaterThan(0.001), () => {
            const s = vec2(1, 1.7320508)
            const h = q.mul(1 / HEX).toVar()
            const a = wrap(h, s).sub(s.mul(0.5)).toVar()
            const b = wrap(h.sub(s.mul(0.5)), s).sub(s.mul(0.5)).toVar()
            const g = select(a.dot(a).lessThan(b.dot(b)), a, b).toVar()
            const tone = hash2(floor(h.sub(g).mul(2).add(0.5))).x
            const gAbs: GroundNode = g.abs().toVar()
            const gap = float(0.5).sub(max(gAbs.x, gAbs.dot(s.mul(0.5)))).mul(HEX).toVar()
            const jointW = max(float(0.07), foot.mul(0.85)).toVar()
            const jHi = jointW.mul(1.4).toVar()
            If(gap.lessThan(jHi), () => {
              const jLo = jointW.mul(0.4).toVar()
              If(gap.greaterThan(jLo), () => { joint.assign(float(1).sub(smoothstep(jLo, jHi, gap)).mul(panels)) })
                .Else(() => { joint.assign(panels) })
            })
            toneVal.assign(mix(float(0.45), tone, panels))
          })
          // Rise [edge-1.0, edge-0.9] and fall [edge-0.3, edge-0.2] never overlap; skip outside kerb band.
          const kerb = float(0).toVar()
          If(d.greaterThan(edge - 1.0).and(d.lessThan(edge - 0.2)), () => {
            kerb.assign(1)
            If(d.lessThan(edge - 0.9), () => { kerb.assign(hermite(d, edge - 1.0, 10)) })
              .ElseIf(d.greaterThan(edge - 0.3), () => { kerb.assign(invHermite(d, edge - 0.3, 10)) })
          })
          // Narrow 0.10 m kerb seam: skip invHermite + seen() across ~99% of Decking road pixels.
          const kerbSeam = float(0).toVar()
          const seamD = d.sub(edge - 0.95).abs().toVar()
          If(seamD.lessThan(0.05), () => {
            const ks = float(1).toVar()
            If(seamD.greaterThan(0.015), () => { ks.assign(invHermite(seamD, 0.015, 1 / 0.035)) })
            kerbSeam.assign(ks.mul(seen(foot, 0.4)))
          })
          out.assign(vec4(
            toneVal,
            max(joint.mul(float(1).sub(kerb)), kerbSeam),
            invHermite(d, edge - 0.1, 5),
            kerb,
          ))
        }).Else(passBranch)
      } else {
        If(uLook.lessThan(1.5), causewayBranch).Else(passBranch)
      }
      out.z.mulAssign(keep)
    })
    return out
  })().toVar()
  // Fire and legacy Obsidian share a running bond. A course spans the crown, then four
  // more on each side. Use the same packed channels as the causeway so colour, relief,
  // roughness and the ember inlay all see the same cuts. No texture or neighbour search.
  const basaltPattern = (pad: GroundNode, along: GroundNode) => Fn(() => {
    const out = vec4(0).toVar()
    const d = roadDist.toVar()
    const footSq = worldFootprintSq.toVar()
    const phase = along.toVar()
    If(d.lessThan(LOOK_REACH).and(camDist.lessThan(505)), () => {
      const foot = footSq.sqrt().toVar()
      const aa = foot.clamp(0.005, 0.46).toVar()
      // Reuse the local geology down to hand-sized inclusions. Finer aggregate
      // breaks up both the polish and the cuts only while it spans several pixels.
      const grains = float(0).toVar()
      If(foot.lessThan(0.068), () => {
        grains.assign(mx_noise_float(pN.mul(8)).mul(seen(foot, 0.12)))
        If(foot.lessThan(0.018), () => {
          grains.addAssign(mx_noise_float(pN.mul(31)).mul(seen(foot, 0.032)).mul(0.68))
        })
      })
      const deposit = fine.mul(0.52).add(mid.mul(0.78)).add(grains.mul(0.39)).toVar()
      const lip = d.sub(edge - 0.76).add(grains.mul(0.035)).toVar()
      const kerb = smoothstep(aa.negate(), aa, lip).toVar()
      const verge = d.add(deposit.mul(0.19))
      const cover = float(1).sub(smoothstep(float(edge - 0.17).sub(aa), float(edge + 0.18).add(aa), verge))
      const reveal = phase.y.mul(invHermite(foot, 0.04, 7)).toVar()
      // Wind carries fines across the shoulders in broken patches. Keep this
      // broad signal as the phase field gives out below an airborne camera.
      const ash = hermite(lip.add(deposit.mul(0.73)), -2.4, 0.7).mul(invHermite(lip, -0.4, 2))
      const tone = deposit.mul(0.68).add(0.35).add(ash.mul(0.33)).clamp(0.02, 0.98).toVar()
      const cut = float(0).toVar()
      If(reveal.greaterThan(0.001), () => {
        // Eight staggered blocks per phase, with a slight shear and chipped
        // edges. Both the blocks and the shorter kerbs wrap exactly at ±pi.
        const course = d.mul(4.5 / (edge - 0.76)).add(0.5).add(deposit.mul(0.07)).toVar()
        const row = floor(course).toVar()
        const s = phase.x.mul(8 / (2 * Math.PI)).add(grains.mul(0.016)).toVar()
        const v = course.fract().sub(0.5).toVar()
        const u = s.add(row.mul(0.46)).add(v.mul(0.13)).add(fine.mul(0.06)).toVar()
        const cross = float(0.5).sub(u.fract().sub(0.5).abs()).mul(2)
        const block = float(0.5).sub(s.mul(2).fract().sub(0.5).abs())
        const gap = mix(min(cross, float(0.5).sub(v.abs())), block, kerb)
        const shade = sin(floor(u).mul(Math.PI * 0.75).add(row.mul(4.2)))
        const hairline = float(1).sub(smoothstep(0, aa.add(0.013), gap))
        cut.assign(hairline.mul(float(0.013).div(aa).min(1)).mul(reveal))
        tone.assign(tone.add(shade.mul(0.095).mul(reveal)).clamp(0, 1))
      })
      const rebate = float(1).sub(smoothstep(0, aa.add(0.042), lip.abs())).mul(float(0.06).div(aa).min(1))
      out.assign(vec4(tone, max(cut, rebate), cover.mul(roadFade).mul(float(1).sub(pad)), kerb))
    })
    return out
  })().toVar()

  const basaltFinish = (pattern: GroundNode) => Fn(() => {
    const out = vec4(0.8, 0, 0, 0).toVar()
    const pat = vec4(pattern).toVar()
    If(pat.z.greaterThan(0.001), () => {
      // Far from the rolling road field, the vertex distance overestimates
      // the centreline. Broaden the worn band without drawing a second pair.
      const far = float(1).sub(texBlend).toVar()
      const wheel = roadDist.sub(RUT_HALF_TRACK).sub(far.mul(0.56)).add(fine.mul(0.18)).abs()
      const polish = float(1).sub(smoothstep(0.12, far.mul(0.62).add(0.72), float(wheel)))
        .mul(rutPadFade).mul(invHermite(camDist, 145, 1 / 85)).mul(pat.x.mul(-0.38).add(1)).toVar()
      const dust = float(0.91).sub(weight.mul(0.05)).sub(pat.x.mul(0.13))
      const glass = mix(dust, float(0.24).add(pat.x.mul(0.13)), polish)
      const rough = mix(mix(glass, float(0.73), pat.w), float(0.93), pat.y.mul(0.65))
      // Retain partial coverage as the rebate narrows below one pixel.
      const ember = float(pat.y).mul(float(pat.y)).mul(hermite(mid.add(fine.mul(0.35)), 0.06, 4))
        .mul(float(pat.w).mul(0.78).add(0.22)).mul(float(pat.z))
      out.assign(vec4(rough, 0, ember, polish))
    })
    return out
  })().toVar()

  const basaltColour = (ground: GroundNode, pat: GroundNode, aux: GroundNode, grit: GroundNode) => {
    // The sky already provides the highlights. Keep the diffuse return low,
    // especially on Fire where the sun and lava both light the upper faces.
    const stone = mix(vec3(0.007, 0.0075, 0.009), vec3(0.015, 0.016, 0.019), pat.x)
    const dust = mix(stone, vec3(0.023, 0.021, 0.020), pat.x.mul(pat.x).mul(0.46))
    const worn = mix(dust, stone.mul(vec3(0.71, 0.78, 0.89)), aux.w)
    const kerb = mix(vec3(0.013, 0.013, 0.014), vec3(0.034, 0.031, 0.030), pat.x)
    const slab = mix(worn, kerb, pat.w).mul(grit.mul(0.32).add(1))
    return mix(ground, slab.mul(float(1).sub(pat.y.mul(0.32))), pat.z)
  }

  let curLookPat: GroundNode = vec4(0, 0, 0, 0)

  /**
   * x: roughness of the road surface, y: snow lying on it or its verge, z: light from the decking's
   * kerb markers, w: the verge beside the road (1, 3) or the decking's wheel troughs (2).
   */
  const makeLookAux = (
    curSnow: GroundNode, lookPatNode: GroundNode, includeDecking: boolean, padMaskNode: GroundNode, roadAlongNode: GroundNode,
    roadWeather: GroundNode | null = null,
  ) => Fn(() => {
    const out = vec4(0.8, 0, 0, 0).toVar()
    const d = roadDist.toVar()
    const dCam = camDist.toVar()
    const pat = lookPatNode.toVar()
    const m = mid.toVar()
    const f = fine.toVar()
    const bg = big.toVar()
    const sn = curSnow.toVar()
    const along = roadAlongNode.toVar()
    const nearTex = texBlend.toVar()
    const rutFade = rutPadFade.toVar()
    const footSq = worldFootprintSq.toVar()
    If(uLookOn.greaterThan(0.5).and(d.lessThan(LOOK_REACH)).and(dCam.lessThan(505)), () => {
      const keep = roadFade.mul(float(1).sub(padMaskNode)).toVar()
      // Stone holds damp in patches a few tens of metres across: that is what catches the sun.
      const damp = hermite(bg.add(m.mul(0.35)), -0.1, 1 / 0.6)
      const causewayAux = () => {
        const slate = step(0.74, pat.x)
        const stone = mix(routeRough.x, min(float(0.96), routeRough.x.add(0.04)), slate).sub(damp.mul(0.08))
        const rough = mix(mix(stone, routeRough.w, pat.w), float(0.96), hermite(pat.y, 0.4, 2.5))
        // Snow drifts in from the shoulders, lies in the joints and dusts the crown; skip 4 Hermites when snowless.
        const snowOut = float(0).toVar()
        If(sn.greaterThan(0.001), () => {
          const drift = hermite(d.add(m.mul(1.5)).add(f.mul(0.4)), edge - 2.6, 1 / 2.8)
          const snow = sn.mul(max(drift, max(hermite(pat.y, 0.5, 2.5).mul(0.8), hermite(m, 0.05, 1 / 0.55).mul(0.42))))
          snowOut.assign(hermite(snow, 0.3, 2.5))
        })
        const verge = invHermite(d.add(m.mul(0.9)).add(f.mul(0.3)), edge + 0.1, 0.4).mul(float(1).sub(pat.z))
        out.assign(vec4(rough, snowOut, 0, verge))
      }
      const passAux = () => {
        const rough = mix(mix(mix(routeRough.y, routeRough.y.sub(0.1).max(0.32), pat.w), routeRough.z.sub(damp.mul(0.14)).max(0.24), pat.x), routeRough.z.add(0.06).min(0.96), step(0.01, pat.y))
        // Snow lies on the crown and shoulders; wheels keep the ruts clear and wind the bedrock. Skip 3 Hermites when snowless.
        const snow = float(0).toVar()
        If(sn.greaterThan(0.001), () => {
          const lie = hermite(m.add(f.mul(0.4)), -0.25, 1 / 0.7).mul(0.5).add(0.3).sub(pat.x.mul(0.2))
          const shoulder = hermite(d.add(m), edge - 2.6, 1 / 3.2)
          snow.assign(hermite(sn.mul(max(lie, shoulder)).mul(float(1).sub(pat.w.mul(0.9))).mul(float(1).sub(pat.y.mul(0.5))), 0.3, 2.5))
          if (roadWeather) {
            // Carry the same drifts onto the granite layer. Sparse dust stays
            // over the swept stone, while the lee pockets join verge snow.
            const dust = sn.mul(mix(float(0.26), float(0.78), roadWeather.y))
            snow.assign(mix(snow, dust, max(roadWeather.x, roadWeather.y)))
          }
        })
        // Bare trodden soil under the loose stone, to both sides.
        const scree = hermite(d.add(m), edge - 3.0, 1 / 2.2).mul(invHermite(d.add(m.mul(0.8)), edge + 0.9, 0.4))
        out.assign(vec4(rough, snow, 0, scree))
      }
      if (includeDecking) {
        const foot = footSq.sqrt().toVar()
        If(uLook.lessThan(1.5), causewayAux).ElseIf(uLook.lessThan(2.5), () => {
          const trough = invHermite(d.sub(RUT_HALF_TRACK).abs(), 0.34, 1 / 0.32).mul(nearTex).mul(rutFade).toVar()
          const polished = hermite(pat.x, 0.7, 1 / 0.16)
          const panel = mix(float(0.62), float(0.3), polished).sub(damp.mul(0.12))
          const rough = mix(mix(mix(panel, float(0.72), trough), float(0.28), pat.w), float(0.9), pat.y)
          // The deck sheds its snow, joints included (white joints read as painted lines): it banks
          // against the kerb only. Skip both snow Hermites when snowless.
          const snow = float(0).toVar()
          If(sn.greaterThan(0.001), () => {
            const drift = hermite(d.add(m.mul(0.9)), edge - 1.5, 1 / 1.7)
            snow.assign(hermite(sn.mul(drift), 0.3, 2.5))
          })
          // A flush lozenge in the kerb every 8 m: narrow 0.2 m kerb strip skips sin() + seen() on ~98% of Decking road pixels.
          const marker = float(0).toVar()
          const markerDist = d.sub(edge - 0.6).abs().toVar()
          If(markerDist.lessThan(0.1).and(along.y.greaterThan(0.001)), () => {
            marker.assign(invHermite(sin(along.x).abs(), 0.035, 40).mul(along.y).mul(invHermite(markerDist, 0.06, 25)).mul(seen(foot, 0.3)))
          })
          out.assign(vec4(rough, snow, marker.mul(float(1).sub(snow)), trough))
        }).Else(passAux)
      } else {
        If(uLook.lessThan(1.5), causewayAux).Else(passAux)
      }
      out.y.mulAssign(keep)
      out.z.mulAssign(keep)
      out.w.mulAssign(keep)
    })
    return out
  })().toVar()
  let curLookAux: GroundNode = vec4(0.8, 0, 0, 0)

  /** The ground's colour `c` with the look's road, verge and snow laid over it. Call inside a guard. */
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const lookColour = (
    c: any, pat: any, aux: any, lk: any, d: any, m: any, f: any, meadowAmt: any, zoneAmt: any, rib: any, foot: any, nearTex: any,
    leanMobileRoute: boolean, includeDecking: boolean, marsPass: boolean,
  ) => {
    const outCol = vec3(c).toVar()
    const grainTone = hermite(f.mul(0.8).add(m.mul(0.45)), -0.5, 1).toVar()
    // Grain a hand across, only where a pixel can show it (mobile <= High reuses existing fine noise).
    const grit = float(0).toVar()
    if (leanMobileRoute) {
      grit.assign(f.mul(0.5))
    } else {
      const gritSeen = seen(foot, 0.3).toVar()
      If(gritSeen.greaterThan(0.01), () => { grit.assign(mx_noise_float(pN.mul(5.5)).mul(gritSeen)) })
    }
    const causewayCol = () => {
      const growthAmt = meadowAmt.mul(routeParams.x).clamp(0, 1.25).toVar()
      const moss = mix(routePal.vergeGrowthDark, routePal.vergeGrowthLight, hermite(m, -0.3, 1 / 0.7)).toVar()
      // Keep the mobile fade to aggregate smooth when the stones shrink below a pixel.
      const within = leanMobileRoute ? pat.x : pat.x.mul(7.31).fract().toVar()
      const warm = leanMobileRoute ? grainTone : pat.x.mul(13.7).fract()
      // Primary fitted stone in a natural mineral run; roughly one stone in four a darker accent stone.
      const primaryStone = mix(mix(routePal.stoneDark, routePal.stoneLight, within), routePal.stoneWarm, warm.mul(0.35))
      const accentStone = mix(routePal.accentDark, routePal.accentLight, within)
      // Weather blotches a metre across that ignore joints, plus fine mineral grit.
      const blotch = leanMobileRoute ? grainTone : hermite(m.mul(0.7).add(f.mul(0.9)), -0.45, 1)
      const stone = mix(primaryStone, accentStone, step(0.74, pat.x)).mul(blotch.mul(0.42).add(0.76)).mul(grit.mul(0.16).add(1)).toVar()
      // Each stone is worn round at its shoulder: darker toward the joint.
      stone.assign(stone.mul(float(1).sub(pat.y.mul(1 / 0.35).min(1).mul(0.2))))
      stone.assign(mix(stone, mix(routePal.kerbDark, routePal.kerbLight, grainTone).mul(grit.mul(0.09).add(1)), pat.w.mul(float(1).sub(pat.y.mul(0.5)))))
      // Vegetation/moss works in from the verge on vegetated worlds only (vergeGrowthStrength > 0).
      const creep = growthAmt.mul(hermite(d.add(m.mul(1.3)), edge - 2.4, 1 / 2.2)).mul(hermite(f.add(m.mul(0.5)).add(grit.mul(0.5)), -0.1, 1 / 0.6)).mul(0.55)
      stone.assign(mix(stone, moss, creep.clamp(0, 0.85)))
      const jointCol = mix(routePal.joint, moss.mul(0.75), growthAmt.mul(0.7).clamp(0, 0.85))
      // Mobile already smooths the whole joint in the pattern, with no separate shoulder.
      const mortar = leanMobileRoute ? pat.y : hermite(pat.y, 0.4, 2.5)
      stone.assign(mix(stone, jointCol, mortar.mul(0.9)))
      const gravel = mix(routePal.passDark, routePal.passLight, grainTone).mul(grit.mul(0.2).add(1))
      const vergeCol = mix(gravel, moss, growthAmt.mul(hermite(m.add(f.mul(0.3)), -0.25, 1 / 0.7)).clamp(0, 0.9))
      outCol.assign(mix(outCol, vergeCol, aux.w.mul(0.8)))
      outCol.assign(mix(outCol, stone, pat.z))
    }
    const passCol = () => {
      if (marsPass) {
        // Keep the bedrock patches on the verge. The pale dry crown and
        // pressed wheel lines follow the lane, even on a shaded bend.
        const crown = invHermite(d, 0.32, 1 / 0.55).mul(nearTex)
        const fines = mix(routePal.passDark, routePal.passLight, f.mul(0.16).add(m.mul(0.09)).add(0.54))
        const packed = mix(fines, routePal.bedrockDark, pat.x.mul(0.55))
        const tread = float(1).add(crown.mul(0.19)).sub(pat.w.mul(0.54))
        outCol.assign(mix(outCol, packed.mul(tread), pat.z))
        return
      }
      const growthAmt = meadowAmt.mul(routeParams.x).clamp(0, 1.25).toVar()
      // Compacted biome mineral gravel: two tones of fines with lighter pebbles standing out.
      const fines = mix(routePal.passDark, routePal.passLight, grainTone).mul(grit.mul(0.2).add(1))
      const gravel = fines.add(hermite(grit, 0.25, 4).mul(0.035))
      // Where traffic has worn through: exposed underlying biome bedrock with soft edges.
      const bedrock = mix(routePal.bedrockDark, routePal.bedrockLight, hermite(m, -0.4, 1.25)).mul(grit.mul(0.07).add(1))
      const surface = mix(gravel, bedrock, pat.x.mul(0.85)).toVar()
      surface.assign(surface.mul(float(1).sub(pat.w.mul(0.3))))
      // A strip of turf/moss between the ruts on vegetated worlds.
      const crown = invHermite(d.add(m.mul(0.25)), 0.3, 1 / 0.55).mul(nearTex).mul(growthAmt).mul(float(1).sub(pat.x))
        .mul(hermite(m.add(f.mul(0.6)).add(grit.mul(0.6)), -0.35, 1 / 0.6))
      surface.assign(mix(surface, outCol.mul(0.9), crown.mul(0.75).clamp(0, 0.8)))
      const soil = mix(outCol, routePal.vergeSoil, aux.w.mul(0.55).mul(float(1).sub(pat.z)))
      const withRoad = mix(soil, surface, pat.z)
      if (leanMobileRoute) {
        outCol.assign(mix(withRoad, routePal.vergeCast, aux.w.mul(0.3)))
      } else {
        // Loose shoulder stones, each its own shade.
        const has = step(0.01, pat.y)
        const stoneCol = mix(routePal.cobbleDark, routePal.cobbleLight, pat.y).mul(grit.mul(0.1).add(1))
        const farCast = aux.w.mul(float(1).sub(seen(foot, COBBLE * 0.7))).mul(0.3)
        outCol.assign(mix(mix(withRoad, routePal.vergeCast, farCast), stoneCol, has.mul(hermite(pat.y, 0, 1 / 0.3))))
      }
    }
    if (includeDecking) {
      If(lk.lessThan(1.5), causewayCol).ElseIf(lk.lessThan(2.5), () => {
        const basalt = mix(color(0x191c20), color(0x2b3036), pat.x)
        const panel = mix(basalt, color(0x232b35), hermite(pat.x, 0.7, 1 / 0.16)).mul(grainTone.mul(0.1).add(0.95)).mul(grit.mul(0.07).add(1)).toVar()
        // Wheel troughs: recessed, ribbed across the road.
        panel.assign(panel.mul(mix(float(1), mix(float(0.74), float(0.92), rib), aux.w)))
        panel.assign(panel.mul(float(1).sub(pat.y.mul(0.55))))
        // The kerb is brushed along the road: skip sin() and seen() across ~80% of non-kerb Decking road pixels.
        If(pat.w.greaterThan(0.001), () => {
          const brushed = sin(d.mul(70).add(m.mul(2))).mul(0.5).add(0.5).mul(seen(foot, 0.12))
          const kerbCol = mix(color(0x595d63), color(0x87898b), brushed.mul(0.5).add(0.25))
          panel.assign(mix(panel, kerbCol, pat.w.mul(float(1).sub(pat.y.mul(0.6)))))
        })
        // Markers: dark glass by day, lit by the emissive term after dark.
        panel.assign(mix(panel, mix(color(0x2e2110), color(0x101f2e), zoneAmt), aux.z.mul(0.85)))
        // The deck's outer chamfer seats into the ground with a line of shade.
        outCol.assign(outCol.mul(float(1).sub(invHermite(d, edge, 1).mul(float(1).sub(pat.z)).mul(0.3))))
        outCol.assign(mix(outCol, panel, pat.z))
      }).Else(passCol)
    } else {
      If(lk.lessThan(1.5), causewayCol).Else(passCol)
    }
    return mix(outCol, snowColour, aux.y)
  }
  /* eslint-enable @typescript-eslint/no-explicit-any */

  const worldFoot = worldFootprintSq.sqrt().toVar()
  // A pixel's footprint that stays smooth across the mesh's triangles (#762): the camera's
  // distance times one pixel's angle, over how squarely the ground meets the view. worldFoot
  // comes from the position's screen derivatives, which change plane at every triangle edge;
  // a shader that fades by it at a grazing view prints the 4 m mesh as a faint grid.
  const smoothFootprint = (minFacing = 0.12) => camDist
    .mul(float(2).div(cameraProjectionMatrix.mul(vec4(0, 1, 0, 0)).y.mul(viewportSize.y)))
    .div(max(cameraPosition.sub(p).normalize().dot(surfaceNormal).abs(), minFacing))
  const resolved = (frequency: number) => float(1).sub(smoothstep(0.25, 0.75, worldFoot.mul(frequency)))
  // A stretched grain in the ground plane. Use the same transform for its
  // position and derivatives so grazing pixels filter across the short axis.
  const duffCoordinates = (at: GroundNode) => vec3(
    float(at.x).mul(0.60).add(float(at.z).mul(0.34)), at.y,
    float(at.z).mul(1.13).sub(float(at.x).mul(0.64)),
  )

  /**
   * The close octaves of grain (primary, 8.7 and 23 to the metre; 23/m omitted on lean mobile),
   * packed as `vec2(closeSum, grainMix)` once inside `camDist < 60` so normal, colour, and roughness
   * share one evaluation. Sierra also packs a ground colour channel weighted
   * toward the isotropic octaves, without changing the existing two outputs.
   */
  const makeCloseGrain = (withMicro23: boolean, sierra = false, fireSoil = false): GroundNode => Fn(() => {
    const out = sierra ? null : vec2(0).toVar()
    const sierraOut = sierra ? vec3(0).toVar() : null
    const near = camDist.lessThan(60)
    const detail = uDetail.greaterThan(0)
    const primaryFrequency = sierra ? (withMicro23 ? 2.55 : 1.45) : 3.1
    const sierraPrimary = sierra ? Fn(() => {
      const dx = duffCoordinates(pDx).toVar(), dy = duffCoordinates(pDy).toVar()
      const cycles = max(dx.dot(dx), dy.dot(dy)).sqrt().mul(primaryFrequency)
      return float(1).sub(smoothstep(0.28, 0.78, cycles))
    })().toVar() : undefined
    // Medium can shed the close normal while retaining ground colour.
    // Keep its filtered 3.1/m octave for both moss tone and the deposit edge.
    const primaryEnabled = fireSoil ? detail.or(uMacro.greaterThan(0)) : detail
    If(sierra ? near : near.and(primaryEnabled), () => {
      const primary = sierraPrimary ?? resolved(primaryFrequency).toVar()
      If(primary.greaterThan(0.001), () => {
        const g0 = mx_noise_float((sierra ? duffCoordinates(pN) : pN).mul(primaryFrequency)).mul(primary).toVar()
        const sum = g0.mul(0.05).toVar()
        const mixSum = g0.mul(0.5).toVar()
        // The duff's long axis can still resolve on a grazing pixel while
        // its short axis is lost. Fade that colour separately; roughness
        // and the close normal retain their existing filtered signals.
        const fragments = sierra ? g0.mul(0.19)
          .mul(float(1).sub(smoothstep(0.095, 0.27, worldFoot))).toVar() : null
        const r87 = resolved(8.7).toVar()
        const secondary = r87.greaterThan(0.001)
        If(sierra || fireSoil ? secondary.and(detail) : secondary, () => {
          const g1 = mx_noise_float(pN.mul(8.7)).mul(r87).toVar()
          sum.addAssign(g1.mul(0.02))
          mixSum.addAssign(g1.mul(0.3))
          if (fragments) fragments.addAssign(g1.mul(0.78))
          if (withMicro23) {
            const r23 = resolved(23).toVar()
            If(r23.greaterThan(0.001), () => {
              const g2 = mx_noise_float(pN.mul(23)).mul(r23).toVar()
              sum.addAssign(g2.mul(0.008))
              mixSum.addAssign(g2.mul(0.2))
              if (fragments) fragments.addAssign(g2.mul(0.28))
            })
          }
        })
        const fade = invHermite(camDist, 6, 1 / 54)
        if (sierraOut && fragments) sierraOut.assign(vec3(sum, mixSum.mul(fade), fragments.mul(fade)))
        else if (out) out.assign(vec2(sum, mixSum.mul(fade)))
      })
    })
    return sierraOut ?? out ?? vec2(0)
  })().toVar()
  const wantLeanMobile = () => resolvedQualityProfile() === 'mobile' && Math.round(qualityLevel.value) <= 3
  let leanMobile = wantLeanMobile()
  // Close granite grain (#762) is compiled from High up on desktop and Cinematic+ on mobile;
  // phones at High and below keep the lighter ground shader (-14.5 KB WGSL on Phone High).
  const wantGraniteGrain = () => Math.round(qualityLevel.value) >= (resolvedQualityProfile() === 'mobile' ? 4 : 3)
  let graniteGrainOn = wantGraniteGrain()
  let curCloseGrain: GroundNode = makeCloseGrain(!leanMobile)

  /**
   * Cliff geology (cliffGeology.ts, issue 448), worked out once a pixel and read by colour, roughness and
   * the normal. `geologyBed` is (where the pixel lies in the beds, how much of them shows, how much of the
   * pixel is rock, its bed's hardness); `geologyMark` is (the bed's tone, its cast, the parting, the dust on
   * its top). All of it is skipped with the preview off, past GEOLOGY_REACH, and where soil covers
   * the rock. No noise is added: the beds are sines of the position and the slow fields
   * the colour already has. A pixel's span in beds comes from the ground's own footprint, so no derivative
   * is taken inside a branch.
   */
  const hardOf = (id: GroundNode): GroundNode => sin(id.mul(BED_HARD.k).add(BED_HARD.p)).mul(0.5).add(0.5)
  const castOf = (id: GroundNode): GroundNode => sin(id.mul(BED_CAST.k).add(BED_CAST.p))
  // x: sheet coverage, y: main fracture, z: offset from the next group of sheets.
  // Explicit typed Fn signature emits ONE shared WGSL helper instead of inlining at all 4 cliff sites.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const graniteStructureFn = Fn(([pos]: [any]) => {
    const f = GRANITE_FRACTURE
    const strike = pos.x.mul(f.strikeX).add(pos.y.mul(f.strikeY)).add(pos.z.mul(f.strikeZ))
      .add(sin(pos.x.mul(f.bendX).add(pos.z.mul(f.bendZ))).mul(f.bend)).toVar()
    const into = strike.fract().toVar()
    const variation = sin(wrap(strike.floor(), float(8)).mul(f.panelPhase)).toVar()
    const end = float(f.closeOfGroup).add(variation.mul(f.groupVariation)).toVar()
    const sheets = smoothstep(f.jointCore, f.fullSheet, into)
      .mul(float(1).sub(smoothstep(end, end.add(f.feather), into)))
    const joint = invHermite(min(into, float(1).sub(into)), f.jointCore, 1 / (f.jointEdge - f.jointCore))
    return vec3(sheets, joint, variation)
  }, { pos: 'vec3', return: 'vec3' })
  const graniteStructure = () => graniteStructureFn(p)
  const makeGeologyNodes = (curSnow: GroundNode | null, withAlpine = false, pavedNode: GroundNode = curRoadPad.paved,
    withTier2 = true, ascentCoverage?: GroundNode, filledCracks = false) => {
    const bedWidth = withAlpine ? geologyRock.x.mul(mix(1, 1.55, granite)) : geologyRock.x
    const bedPixelOf = () => worldFoot.div(bedWidth).mul(1.3)
    const core: GroundNode | null = curBed
    if (core && bedBlocks) {
      // Broken blocks in the beds' places: a block's tone, its cracks for partings, its rounded face for a nose. No
      // coordinate runs up the face, so nothing downstream can draw a level line from it.
      const bed: GroundNode = Fn(() => {
        const out = vec4(0.5, 0, 0, 0.5).toVar(), block = vec4(core).toVar(), stone = float(cliff).mul(float(1).sub(pavedNode)).toVar()
        if (curSnow) stone.mulAssign(float(1).sub(curSnow))
        If(uGeology.greaterThan(0.5).and(camDist.lessThan(GEOLOGY_REACH)), () => {
          out.assign(vec4(0.5, invHermite(camDist, GEOLOGY_FADE, 1 / (GEOLOGY_REACH - GEOLOGY_FADE)), stone, block.z))
        })
        return out
      })().toVar()
      const share: GroundNode = bed.y.mul(bed.z)
      return {
        bed, seen: bed.y, share, mark: vec4(core.z, 0, core.y, 0).toVar(), ledge: core.w.mul(share).toVar(), ledgeShare: share,
        state: null, joint: null, footX: bed.x,
      }
    }
    const bed: GroundNode = Fn(() => {
      const out = vec4(0, 0, 0, 0.5).toVar()
      const coreIn = core ? vec4(core).toVar() : null
      const enabled = uGeology.greaterThan(0.5).and(camDist.lessThan(GEOLOGY_REACH))
      If(enabled, () => {
        // Beds emerge where plants give way to bare rock. Use the same exposure for
        // colour and relief so the normal cannot reveal a bed through the soil (#1709).
        If(cliff.greaterThan(withTier2 ? BED_BARE : 0.01), () => {
          // A massive bed is up to 3.7 nominal beds thick and is seen that much further; each bed's own size is weighed below.
          const colourFade = invHermite(bedBreakOn ? bedPixelOf().div(3.7) : bedPixelOf(), 0.25, 1 / 0.35).mul(invHermite(camDist, GEOLOGY_FADE, 1 / (GEOLOGY_REACH - GEOLOGY_FADE)))
          // Whole ledges have their own projected fade. A normals-only pass can
          // skip the colour footprint and reject even a face-on lip beyond reach.
          const visibleBeds = !coreIn && withTier2
            ? skipInNormalsPrePass(colourFade, step(camDist.mul(LIP_FADE[0]), bedWidth))
            : colourFade
          const seen = (ascentCoverage ? visibleBeds.mul(float(1).sub(ascentCoverage)) : visibleBeds).toVar()
          If(seen.greaterThan(0.001), () => {
            // Whole beds, and Alpine's sheeted granite, count their own level; every other broken bed was counted with its faults.
            const height = coreIn && !withAlpine ? null : (coreIn ? p.y.add(coreIn.x) : p.y).add(terrainMidSlow.z).add(big.mul(BED_WAVE.big)).add(mid.mul(BED_WAVE.mid)).toVar()
            const weight = float(seen).toVar()
            if (coreIn) weight.mulAssign(bedCalm(coreIn))
            // Exfoliation sheets are thicker and curve around the face. Give them more
            // relief within a group, and offset the next group across the healed joint.
            if (withAlpine && height) If(granite.greaterThan(0.5), () => {
              const structure = graniteStructure().toVar()
              height.addAssign(big.mul(4.2).add(mid.mul(0.9)).add(structure.z.mul(3.2)))
              weight.mulAssign(structure.x)
            })
            const b0 = height ? height.div(bedWidth).toVar() : null
            const b: GroundNode = (b0 ? b0.add(sin(b0.mul(BED_UNEVEN.k).add(BED_UNEVEN.p)).mul(BED_UNEVEN.a)) : float(coreIn!.z)).toVar()
            if (coreIn) {
              const packed = packBedsFn(b, withAlpine ? bedShareFn(b, p, uBedBreak.w) : coreIn.w).toVar()
              b.assign(packed.x)
            }
            const hard = hardOf(b.floor()).toVar()
            // Share the exposed face across neighbouring beds regardless of hardness.
            let rock: GroundNode = (withTier2 ? smoothstep(BED_BARE, 1, cliff) : cliff).mul(float(1).sub(pavedNode))
            if (curSnow) rock = rock.mul(float(1).sub(curSnow))
            out.assign(vec4(b, weight, rock, hard))
          })
        })
      })
      return out
    })().toVar()
    const parted = curParting, block = curBlock
    // `state` and `joint` are read inside branches below. Each reader copies them to its own variable before it
    // branches, as it does `bed`, so neither is first worked out in a branch that another reader never enters.
    /** Bed breakup: (package index, 1 in the massive bed, thickness in nominal beds, how open the nearest parting is). */
    const state: GroundNode | null = core ? Fn(() => {
      const out = vec4(0, 0, 1, 0).toVar()
      const bedIn = vec4(bed).toVar(), coreIn = vec4(core).toVar(), openIn = parted ? float(parted).toVar() : null
      const foot = filledCracks ? worldFoot.toVar() : null
      If(bedIn.y.mul(bedIn.z).greaterThan(0.002), () => {
        // Alpine's sheeted granite counts its own beds, so its package is its own as well.
        const share = withAlpine ? bedShareFn(bedIn.x.floor().add(0.5).mul(BED_BREAK.pack / (BED_BREAK.thin + 1)), p, uBedBreak.w) : coreIn.w
        // Use the same scale on both sides, even where a thin bed meets a thick one.
        // A subpixel crack should lose its relief and shade together.
        const open = (openIn ?? partingOpenFn(bedIn.x, p, fine)).mul(uBedSeam.x)
        const visible = foot ? open.mul(invHermite(foot.div(bedWidth), 0.012, 1 / 0.048)) : open
        out.assign(bedStateFn(bedIn.x, share, visible))
      })
      return out
    })().toVar() : null
    /** Bed breakup, full geology only: joint darkness, strongest in the massive beds. */
    const joint: GroundNode | null = state && block && withTier2 ? Fn(() => {
      const out = float(0).toVar()
      const bedIn = vec4(bed).toVar(), stateIn = vec4(state).toVar(), blockIn = vec4(block).toVar()
      If(bedIn.y.mul(bedIn.z).greaterThan(0.002).and(uGeology.greaterThan(1.5)), () => {
        const through = bedIn.x.fract(), edgeDist = min(through, float(1).sub(through))
        // Taper the extra massive-bed joint strength smoothly into the thin-bed baseline near bed boundaries
        // so vertical joints never step horizontally into dFdx/dFdy where a massive bed meets a thin bed (#898).
        const massExtra = stateIn.y.mul(0.85).mul(smoothstep(0, 0.12, edgeDist))
        out.assign(bedJointFn(blockIn, p, uBedBreak, worldFoot, uBedSeam.y).mul(massExtra.add(0.15)))
      })
      return out
    })().toVar() : null
    const mark: GroundNode = Fn(() => {
      const out = vec4(0.5, 0, 0, 0).toVar()
      const bedIn = vec4(bed).toVar()
      const stateIn = state ? vec4(state).toVar() : null, jointIn = joint ? float(joint).toVar() : null
      If(bedIn.y.mul(bedIn.z).greaterThan(0.002), () => {
        const b = bedIn.x, hard = bedIn.w
        const bedFloor = b.floor().toVar()
        if (withTier2) {
          const through = b.fract().toVar()
          const edge = min(through, float(1).sub(through)).toVar()
          const tone = float(hard).toVar(), cast = castOf(bedFloor).toVar()
          const parting = float(0).toVar(), dust = float(0).toVar()
          If(uGeology.greaterThan(1.5), () => {
            const bedPixel = (stateIn ? bedPixelOf().div(stateIn.z) : bedPixelOf()).toVar()
            // A bed's tone runs into its neighbour's over a few pixels at their boundary.
            const soft = max(float(0.035), bedPixel.mul(1.5))
            const into = float(0.5).sub(smoothstep(0.0, stateIn ? min(soft.add(float(1).sub(stateIn.w).mul(0.4)), float(0.5)) : soft, edge).mul(0.5)).toVar()
            If(into.greaterThan(0.001), () => {
              const beside = bedFloor.add(through.sub(0.5).sign()).toVar()
              tone.assign(mix(hard, hardOf(beside), into))
              cast.assign(mix(cast, castOf(beside), into))
            })
            // A parting is as open as its own number says, and breaks off where the stone has healed.
            // Both sides of the crack share the nominal bed width. Using each
            // layer's thickness here leaves a step where thin and thick beds meet.
            const band = (stateIn && filledCracks
              ? invHermite(max(edge, bedPixelOf().mul(3)), 0.012, 1 / 0.048)
              : float(1).sub(smoothstep(0.012, max(float(0.06), bedPixel.mul(2.5)), edge))).toVar()
            If(band.greaterThan(0.001), () => {
              const open = sin(b.add(0.5).floor().mul(3.7).add(1.1)).mul(0.4).add(0.6)
              parting.assign(band.mul(open).mul(stateIn ? stateIn.w : hermite(fine.add(mid.mul(0.5)), -0.45, 1 / 0.55)))
            })
            if (jointIn) parting.assign(max(parting, jointIn))
            // Pale dust lies on the top of a bed, least on a hard one and none in a parting.
            dust.assign(hermite(through.sub(into), 0.74, 1 / 0.2).mul(float(1).sub(hard.mul(0.5))).mul(float(1).sub(parting)).mul(geologyDust))
          })
          out.assign(vec4(tone, cast, parting, dust))
        } else {
          out.assign(vec4(hard, castOf(bedFloor), float(0), float(0)))
        }
      })
      return out
    })().toVar()
    /** Per-bed visibility for colour and roughness: thin beds fade before massive ones without stepping ledge relief. */
    const seen: GroundNode = state ? Fn(() => {
      const bedIn = vec4(bed).toVar(), stateIn = vec4(state).toVar()
      return bedIn.y.mul(invHermite(bedPixelOf().div(stateIn.z), 0.25, 1 / 0.35))
    })().toVar() : bed.y
    /** How much of the pixel is geology: rock, and the beds resolved. */
    const share: GroundNode = seen.mul(bed.z)
    /** How much of a ledge's height the rock shows here. */
    const ledgeShare: GroundNode = !state && withTier2 ? bed.z : bed.y.mul(bed.z)
    /** Height of the ledge above the face in metres. */
    const ledge: GroundNode = Fn(() => {
      const out = float(0).toVar()
      const bedIn = vec4(bed).toVar()
      const stateIn = state ? vec4(state).toVar() : null
      // On glass the narrow groove reflects a dotted line beside the joint.
      // Keep its dark mark above and leave the glass surface intact (#1545).
      const jointIn = joint && !glassWorld() ? float(joint).toVar() : null
      const foot = state ? worldFoot.toVar() : null
      If(bedIn.y.mul(bedIn.z).greaterThan(0.002), () => {
        const x = bedIn.x.fract().mul(2).sub(1).toVar(), x2 = x.mul(x).toVar()
        const tall = bedIn.w.mul(0.55).add(0.45)
        let nose: GroundNode
        if (!stateIn && withTier2) {
          // The lip of a whole bed becomes a sawtooth at grazing angles. Estimate
          // its projected width from the smooth normal. A screen derivative here
          // would itself enter the height gradient and light up triangle edges.
          const facing = dot(surfaceNormal, cameraPosition.sub(p))
          const resolved = smoothstep(LIP_FADE[0], LIP_FADE[1], facing.mul(bedWidth).div(camDist.mul(camDist)))
          // A quadratic meets both its neighbour at zero slope and the original
          // profile at full slope. Only the gradient contributes to the normal.
          const rise = float(1).sub(x2.mul(x2)).toVar(), lip = min(rise, LIP_ROUND).toVar()
          nose = rise.sub(lip).add(lip.mul(lip).mul(1 / (2 * LIP_ROUND))).mul(tall).mul(resolved)
        } else if (!stateIn || !foot) {
          nose = float(1).sub(x2.mul(x2)).mul(tall)
        } else {
          const thin = min(stateIn.z, float(1)).toVar(), edge = smoothstep(0, 1, x.abs()).toVar()
          const bedFade = invHermite(foot.div(bedWidth.mul(stateIn.z)), 0.045, 1 / 0.1).toVar()
          if (glassWorld()) {
            const curve = mix(x2.mul(x2), x2, smoothstep(NOSE_ROUND[0], NOSE_ROUND[1], foot.div(bedWidth)))
            const lip = float(1).sub(curve).mul(tall).mul(thin)
            nose = mix(mix(tall.mul(thin), float(0.4), edge), lip, stateIn.w)
            nose = mix(float(0.4).sub(edge.mul(stateIn.w).mul(0.4)), nose, bedFade)
          } else {
            // Both beds reach the same height with a level tangent. A cusp here
            // lights alternating pixel pairs along a sandstone lip.
            const centre = mix(float(0.4), tall.mul(thin), bedFade)
            nose = mix(centre, float(1).sub(stateIn.w).mul(0.4), edge)
          }
          if (jointIn && foot) nose = nose.sub(jointIn.mul(0.6).mul(invHermite(foot, JOINT_PIXELS.cut, 1 / (JOINT_PIXELS.dark - JOINT_PIXELS.cut))))
          // What is left still dips at every open parting, and glass mirrors that groove as a string of beads. There the
          // whole relief leaves for one flat height, by a measure all beds share, so no step stands between two of them.
          const whole: GroundNode = foot && glassWorld() ? invHermite(foot.div(bedWidth), 0.045, 1 / 0.1).toVar() : float(1)
          if (foot && glassWorld()) nose = mix(float(0.4), nose, whole)
        }
        out.assign(nose.mul(NOSE_HEIGHT).mul(bedWidth).mul(ledgeShare))
      })
      return out
    })().toVar()
    /**
     * Where the colour takes the shade at a bed's foot from: the fraction is how far through the bed, drawn in
     * to mid-bed where the parting has healed, so no dark line runs on. Without the breakup, the bed's own coordinate.
     */
    const footX: GroundNode = state ? mix(float(0.5), bed.x.fract(), state.w) : bed.x
    // `state` and `joint` are null where the breakup is compiled out, and `joint` below the full geology tier too.
    return { bed, seen, mark, share, ledge, ledgeShare, state, joint, footX }
  }
  let geologyOn = uGeology.value > 0
  let geoTier2 = uGeology.value > 1.5
  let curGeo = makeGeologyNodes(null, false, curRoadPad.paved, geoTier2)

  let biomeSnow = false
  const snowListeners = new Set<() => void>()
  const groundBiomeListeners = new Set<() => void>()
  let biomeLava = false
  let biomeSeam = false
  let biomeFire = false
  let biomeAlpine = false
  /** Turf, moss or meadow covers the open ground: a cave's mouth has bare soil instead (mouthGround.ts). */
  let biomeGreen = false
  /** The earth of a mouth, one for the hill and the cave's stone. */
  const uMouthEarth = uniform(new THREE.Vector3()).setName('mouthEarth')
  let biomeAscent = false
  let biomeSierra = false
  let biomeGranitic = false
  let biomePbrRocks = pbrRocksActive('alpine')
  const plantTurf = () => biomeAlpine && biomeGranitic && biomePbrRocks
  // The entered world's ground pack (#926, pbrTerrainPackRegistry.ts), and that pack again when its
  // four layers are laid over the generated ground and the pack is on (null: generated ground only).
  let worldPack: TerrainPbrPackId | null = null
  let biomeLayeredPack: TerrainPbrPackId | null = null
  const layeredPackOf = (pack: TerrainPbrPackId | null) =>
    pack && TERRAIN_PBR_PACKS[pack].ground.kind === 'layered' && pbrRocksActive(pack) ? pack : null
  let curAscentGranite: GroundNode | null = null
  let curPbrAlpine: PbrAlpineSurfaceResult | null = null
  // Sierra granite's stains, joints and ledges (#762): colour multiplier xyz, relief metres w.
  let curGraniteFace: GroundNode | null = null
  // Close granite grain (#762): vec4(height slope across, up, albedo change, drawn), or null where compiled out.
  let curGraniteGrain: GroundNode | null = null
  /** Zoned snow on Sierra granite (#762): vec4(cover, ice, scour, drift) from elevationZones.zoneSnow, or null. */
  let curZoneSnow: GroundNode | null = null
  let biomeRouteLook = false
  let biomeSparkle = false
  let biomeMars = false
  let biomeDesert = false
  let curDesertAeolian: GroundNode | null = null
  let biomeKalraith = false
  let biomeBadlands = false
  let biomeGlacial = false
  let biomeTrack = false
  let biomeAccent = false
  let biomeVolcanicBands = false
  const wantWetShore = (lava = biomeLava) => wetShoresActive(wetShoresSetting(), lava, waterSeaFrozen.value === true) && params.get('terrain.dry')?.value !== true
  let biomeWetShore = wantWetShore(false)
  const wantDdgi = () => ddgiCompiledEnabled() && (flashSwitches.ddgi1 || resolvedQualityProfile() !== 'mobile')
  let biomeDdgi = wantDdgi()

  /**
   * Photorealistic Mars surface fields (issue 486, `marsRegolith.ts`): compiled ONLY when
   * `biomeMars` is active (`look === 9`) and gated at runtime by `uMarsRealism` so turning the
   * preview off builds nothing and every other planet pays zero GPU instructions.
   *
   * Returns `vec4(rippleHeight, rippleCrest, basaltSand, basaltOutcrop)`:
   *  - x: distance-antialiased asymmetric aeolian megaripple + fine dust ripple height (m)
   *  - y: signed crest/trough contrast (-0.5..0.5) for windward ochre dust vs leeward hematite
   *  - z: dark wind-sorted basaltic sand pocket share (0..1) in crater basins and hollows
   *  - w: exposed fractured dark basaltic bedrock share (0..1) on steep walls and scarps
   */
  const marsAeolianCrest = (phase: GroundNode): GroundNode => {
    const skewed = sin(phase.add(sin(phase).mul(0.38)))
    const u = skewed.mul(0.5).add(0.5).clamp(0, 1)
    return pow(u, float(1.55))
  }
  // A fallen Mars bed is rock even where its broken top lies level. The inset
  // normal's length marks those vertices (ClipmapField normalizes it for lighting).
  // Referenced strictly inside withMars branches so non-Mars shaders add zero varyings.
  const marsFrameLength = clipmap ? attribute('insetFrame', 'vec4').xyz.length() : float(0)
  const marsSlab = marsFrameLength.sub(1).clamp(0, 1)
  const marsSurface = vec3(max(terrainSlope, marsSlab), marsSlab, marsFrameLength.sub(2).max(0)).toVarying()
  const marsBedPoint = p.add(vec3(0, marsSurface.z, 0))
  // The two swept lanes are 7.2 m apart. Keep the wind pattern outside
  // both lanes even where the colour of loose dust shows through the track.
  const marsLoose = smoothstep(3.9, 5.7, roadDist)
  // A cut can extend under a sandy terrace. Fade the exposed rock on
  // the filtered slope before applying any of its colour or relief.
  const cutCover = float(clipmap?.canopy ?? 0).mul(smoothstep(0.035, 0.13, marsSurface.x)).toVar()
  const marsCut = marsLoose.mul(cutCover).toVar()
  const exposedWall = (natural: GroundNode) => mix(natural, marsLoose, cutCover)
  const makeMarsSignal = (curSnow: GroundNode | null, curRock: GroundNode, pavedNode: GroundNode): GroundNode => Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    // An interpolated normal at a rim can point up on a steep triangle.
    // Take derivatives outside the branch and test the face as well.
    const face = vec3(pDx).cross(vec3(pDy)).toVar()
    If(uMarsRealism.greaterThan(0.5), () => {
      const slope = marsSurface.x
      const notRoad = (curSnow ? float(1).sub(pavedNode).mul(float(1).sub(curSnow)) : float(1).sub(pavedNode)).toVar()
      const up = face.y.abs().div(face.length().max(1e-9))
      const flatW = invHermite(slope, MARS_RIPPLE_SLOPE_LO, 1 / (MARS_RIPPLE_SLOPE_HI - MARS_RIPPLE_SLOPE_LO))
        .mul(smoothstep(0.95, 0.99, up)).mul(marsLoose).mul(notRoad).mul(float(1).sub(marsCut)).toVar()
      const warp = big.mul(0.75).add(mid.mul(0.35)).toVar()
      const across = pN.x.mul(MARS_CROSS[0]).add(pN.z.mul(MARS_CROSS[1])).toVar()
      const rippleH = float(0).toVar()
      const crestTone = float(0).toVar()
      If(flatW.greaterThan(0.005).and(camDist.lessThan(MARS_MEGA_REACH)), () => {
        const along = pN.x.mul(MARS_WIND[0]).add(pN.z.mul(MARS_WIND[1])).toVar()
        // Medium wind-aligned Transverse Aeolian Ridges (megaripples, ~1.7 m spacing), bifurcating cross-wind.
        const megaRes = resolved(MARS_MEGA_FREQ).mul(invHermite(camDist, 38, 1 / (MARS_MEGA_REACH - 38))).toVar()
        If(megaRes.greaterThan(0.002), () => {
          const bifurcate = sin(across.mul(0.15).add(warp.mul(3.4))).mul(1.85).add(sin(across.mul(0.065).sub(big.mul(2.8))).mul(2.35))
          // Organic TAR dune corridors interleaved with firmer oxidized gravel lag flats (zero uniform corduroy stripes).
          const corridor = big.mul(0.95).add(mid.mul(0.65)).add(bakedCavity.max(0).mul(0.70))
          const trainMask = hermite(corridor, 0.02, 1 / 0.62).mul(0.92).add(0.08)
          const megaC = marsAeolianCrest(along.mul(Math.PI * 2 * MARS_MEGA_FREQ).add(warp.mul(6.8)).add(bifurcate))
          const signed = megaC.sub(0.5).mul(megaRes).mul(trainMask)
          rippleH.addAssign(signed.mul(MARS_MEGA_AMP * 2.35))
          crestTone.addAssign(signed.mul(0.88))
        })
        // Fine close-up aeolian dust ripples (~0.29 m spacing), slightly angled across micro-basins.
        If(camDist.lessThan(MARS_FINE_REACH), () => {
          const fineRes = resolved(MARS_FINE_FREQ).mul(invHermite(camDist, 10, 1 / (MARS_FINE_REACH - 10))).toVar()
          If(fineRes.greaterThan(0.002), () => {
            const k = Math.PI * 2 * MARS_FINE_FREQ
            const fineC = marsAeolianCrest(along.mul(0.96 * k).add(across.mul(0.28 * k)).add(warp.mul(2.1)))
            const signedF = fineC.sub(0.5).mul(fineRes)
            // Water packs the fine dust flat. Leave the colour and larger ridges
            // intact, but keep the wet sheen from tracing every crest in dots.
            // Mars has a sea. Reading the inland lake table here would pull it into the normals pass.
            const loose = biomeWetShore ? smoothstep(WET_REACH_LEAST, WET_REACH, p.y.sub(sea)) : float(1)
            rippleH.addAssign(signedF.mul(MARS_FINE_AMP * 2.35).mul(loose))
            crestTone.addAssign(signedF.mul(0.40))
          })
        })
        rippleH.mulAssign(flatW)
        crestTone.mulAssign(flatW)
      })
      const sandPocket = marsSandDrift(across, surfaceNormal, big, mid, bakedCavity.max(0)).mul(flatW)
      // Exposed fractured dark basalt bedrock on steep crater walls, caldera rims, canyon scarps, and Mars buttes.
      const wallMask = exposedWall(max(max(cliff, marsSurface.y), curRock.mul(0.88)).mul(notRoad)).toVar()
      const basaltOutcrop = marsBasalt(marsBedPoint, big, mid, wallMask, mix(curRock, float(0), marsCut))
      out.assign(vec4(rippleH, crestTone, sandPocket, basaltOutcrop))
    })
    return out
  })().toVar()
  let curMarsSignal: GroundNode = vec4(0, 0, 0, 0)

  /**
   * Kalraith coalesced obsidian lava-flow vein mask (`look === 0`, #690): exact periodic TSL mirror
   * of `kalraithObsidianZone(at.x, at.z, worldSize)`. Terrain hoists this to `vKalraithObs` (Wave 37C),
   * while `groundColourPair` evaluates it in fragment space from existing `at` so `cave-rock` adds
   * zero inter-stage `@location` varyings (WebGPU `maxInterStageShaderVariables = 16`).
   */
  const evalKalraithObsidian = (at: GroundNode) => Fn(() => {
    const k = uInvWorldSize.mul(Math.PI * 2)
    const u = at.x.mul(k).toVar()
    const v = at.z.mul(k).toVar()
    const u1 = u.add(sin(v.add(0.6)).mul(0.64)).add(cos(u.mul(2).sub(v).sub(0.5)).mul(0.36)).toVar()
    const v1 = v.add(cos(u.sub(0.9)).mul(0.64)).add(sin(u.add(v.mul(2)).add(0.7)).mul(0.36)).toVar()
    const wu = u1.add(sin(v1.mul(2).add(u1).add(0.4)).mul(0.32)).add(cos(u1.mul(3).sub(v1.mul(2)).sub(1.2)).mul(0.14)).toVar()
    const wv = v1.add(cos(u1.mul(2).sub(v1).sub(0.9)).mul(0.32)).add(sin(u1.mul(2).add(v1.mul(3)).add(0.6)).mul(0.14)).toVar()
    const rA = float(1).sub(sin(wu.add(wv.mul(2)).add(0.15)).abs())
    const rB = float(1).sub(sin(wu.mul(2).sub(wv).sub(0.65)).abs())
    const vA = rA.mul(float(0.84).add(sin(wu.mul(2).sub(wv).add(0.4)).mul(0.16))).toVar()
    const vB = rB.mul(float(0.84).add(cos(wu.add(wv.mul(2)).sub(0.7)).mul(0.16))).toVar()
    const trunk = max(vA, vB).toVar()
    const junction = vA.mul(vB)
    const rC = float(1).sub(sin(wu.mul(3).add(wv.mul(2)).add(0.85).add(sin(wu.mul(2).sub(wv.mul(3))).mul(0.52))).abs())
    const corridor = smoothstep(0.26, 0.72, trunk)
    const trib = smoothstep(0.68, 0.94, rC).mul(float(0.28).add(corridor.mul(0.72)))
    const splay = sin(wu.mul(5).sub(wv.mul(4)).sub(0.3)).mul(0.55).add(cos(wu.mul(4).add(wv.mul(6)).add(1.1)).mul(0.45))
    const raw = max(trunk, trib.mul(0.90)).add(junction.mul(0.25)).add(splay.mul(smoothstep(0.32, 0.86, trunk)).mul(0.085))
    return smoothstep(0.57, 0.75, raw)
  })()
  const makeKalraithObsidian = () => evalKalraithObsidian(p).toVarying('vKalraithObs')
  /** Runtime gate (0 off, 1 Kalraith) so cave-rock-lava shares one pipeline across Volcanic & Obsidian (#690). */
  const uKalraithObs = uniform(0)
  /**
   * 1 on a Sierra world (Alpine with the granite ascent), whose lake bed is dark wet silt and cobbles
   * (graniteRock.ts sierraLakeBed, or the PBR cobble bed), not the soil and pale shore strand
   * groundBedColour gives other seabeds (#1237). In the render group: other materials read it.
   */
  const uSierraLakeBed = uniform(0).setGroup(renderGroup)
  let curFireGlass: GroundNode = float(0)
  let curFireNatural: GroundNode = float(0)
  let curKalraithObs: GroundNode = float(0)

  /**
   * Badlands four-province geological mask (`look === 6`, #690): exact periodic TSL mirror of
   * `badlandsProvinces(p.x, p.z, worldSize)` returning `vec4(painted, alkali, basalt, hoodoo)`,
   * compiled ONLY when `biomeBadlands` is active.
   */
  const evalBadlandsProvinces = (at: GroundNode): GroundNode => Fn(() => {
    const k = uInvWorldSize.mul(Math.PI * 2)
    const u = at.x.mul(k).toVar()
    const v = at.z.mul(k).toVar()
    const wu = u.add(sin(u.sub(v).add(0.5)).mul(0.48)).add(cos(u.mul(2).add(v).sub(1.1)).mul(0.25)).toVar()
    const wv = v.add(cos(u.add(v).sub(0.8)).mul(0.48)).add(sin(u.sub(v.mul(2)).add(0.6)).mul(0.25)).toVar()
    const axisA = float(0.5)
      .add(sin(wu.add(0.2)).mul(0.3))
      .add(cos(wv.sub(wu).add(1.4)).mul(0.18))
      .add(sin(wu.mul(2).add(wv)).mul(0.1))
      .toVar()
    const axisB = float(0.5)
      .add(cos(wv.sub(0.6)).mul(0.3))
      .add(sin(wu.add(wv).sub(0.9)).mul(0.18))
      .add(cos(wu.sub(wv.mul(2)).add(0.5)).mul(0.1))
      .toVar()
    const alkaliRaw = smoothstep(0.5, 0.72, axisA).mul(float(1).sub(smoothstep(0.34, 0.58, axisB))).toVar()
    const basaltRaw = smoothstep(0.5, 0.72, axisB).mul(float(1).sub(smoothstep(0.34, 0.58, axisA))).toVar()
    const hoodooRaw = smoothstep(0.48, 0.7, axisA).mul(smoothstep(0.48, 0.7, axisB)).toVar()
    const paintedRaw = max(float(0.06), float(1).sub(alkaliRaw).sub(basaltRaw).sub(hoodooRaw)).toVar()
    const invSum = float(1).div(paintedRaw.add(alkaliRaw).add(basaltRaw).add(hoodooRaw))
    return vec4(paintedRaw.mul(invSum), alkaliRaw.mul(invSum), basaltRaw.mul(invSum), hoodooRaw.mul(invSum))
  })()
  const makeBadlandsProvinces = () => evalBadlandsProvinces(p).toVar()
  /** Runtime gates for a plant's foot (`footGround`), whose shader outlives a change of world. */
  const uBadlands = uniform(0).setGroup(renderGroup).onRenderUpdate(() => (biomeBadlands ? 1 : 0))
  const uGlacial = uniform(0).setGroup(renderGroup).onRenderUpdate(() => (biomeGlacial ? 1 : 0))
  /** 1 where the granitic Alpine ground is drawn from its texture pack, 2 where it is drawn without it, else 0. */
  const uGranitic = uniform(0).setGroup(renderGroup).onRenderUpdate(() => (biomeGranitic ? (biomePbrRocks ? 1 : 2) : 0))

  // A place's own fields, as the two world layers below read them: the terrain hands in its pixel's, a
  // plant's foot hands in its own (#1067). `road` is what a road or a pad does to the layer; bare ground has none.
  type GroundPlace = { y: GroundNode; big: GroundNode; mid: GroundNode; fine: GroundNode; cliff: GroundNode; rockAmount: GroundNode }
  type RoadOver = { paved: GroundNode; rut: GroundNode; keep: GroundNode }

  /** Black obsidian flows over soil, laid onto `out` by `mask` (evalKalraithObsidian, #690). */
  const paintObsidian = (out: GroundNode, mask: GroundNode, place: GroundPlace, road?: RoadOver, bedTone?: GroundNode | null): void => {
    const { y, big, mid, fine, cliff, rockAmount } = place
    const obs = mask.toVar()
    If(obs.greaterThan(0.005), () => {
      const edgeMask = obs.mul(float(1).sub(obs)).mul(4)
      const marginTongue = mid.mul(0.15).add(fine.mul(0.08)).mul(edgeMask)
      const obsCrisp = smoothstep(0.08, 0.86, obs.add(marginTongue)).toVar()
      const scorchedRim = obsCrisp.mul(float(1).sub(obsCrisp)).mul(4)
      const shadeT = smoothstep(-0.85, 0.85, big.mul(0.6).add(mid.mul(0.4)).add(fine.mul(0.2))).toVar()
      const veinCore = smoothstep(0.55, 0.96, obsCrisp)
      const obsApron = mix(color(KALRAITH_OBSIDIAN_COLORS.groundDark), color(KALRAITH_OBSIDIAN_COLORS.groundLight), shadeT)
      const obsGround = mix(obsApron, color(KALRAITH_OBSIDIAN_COLORS.rockDark), veinCore.mul(0.42))
      const obsCliffRaw = mix(color(KALRAITH_OBSIDIAN_COLORS.rockDark), color(KALRAITH_OBSIDIAN_COLORS.rockLight), shadeT)
      // Deepen sheared vertical obsidian cleavage faces and pick out crisp fracture bands (#690).
      // With the bed breakup (#898) a band is one of the beds and ends with it: a massive bed pale, a run of thin ones
      // deep. Without it the bands are an even wave of height, 11 m apart, right round a headland: at a third of their
      // strength they are a hint of layers, at full strength a hill of stripes (#898).
      const facetBand: GroundNode = bedTone
        ? smoothstep(0.1, 0.5, bedTone).mul(cliff)
        : smoothstep(0.58, 0.90, sin(y.mul(0.55).add(big.mul(4.5)).add(mid.mul(2.4))).mul(0.5).add(0.5)).mul(cliff).mul(0.35)
      const deep: GroundNode = bedTone ? smoothstep(0.1, 0.5, bedTone.negate()).mul(0.4).add(0.38) : float(0.38)
      const obsCliffDeep = mix(obsCliffRaw, color(KALRAITH_OBSIDIAN_COLORS.facetDeep), cliff.mul(deep))
      const obsCliff = mix(obsCliffDeep, color(KALRAITH_OBSIDIAN_COLORS.facetEdge), facetBand.mul(0.50))
      const obsTerrain = mix(obsGround, obsCliff, max(cliff, rockAmount.mul(0.75)))
      if (!road) {
        out.assign(mix(mix(out, color(KALRAITH_OBSIDIAN_COLORS.facetDeep), scorchedRim.mul(0.32)), obsTerrain, obsCrisp.mul(KALRAITH_GLASS_COVER)))
        return
      }
      const { paved, rut, keep } = road
      const obsRoadRaw = mix(color(KALRAITH_OBSIDIAN_COLORS.roadDark), color(KALRAITH_OBSIDIAN_COLORS.roadLight), shadeT).toVar()
      const obsRoad = mix(obsRoadRaw, obsRoadRaw.mul(0.78), rut.mul(0.75).mul(nearRoadFade))
      const obsRoadBlend = smoothstep(0.06, 0.9, paved.add(fine.mul(0.1)).clamp(0, 1))
      const obsCol = mix(obsTerrain, obsRoad, obsRoadBlend.mul(0.92))
      const soilScorched = mix(out, color(KALRAITH_OBSIDIAN_COLORS.facetDeep), scorchedRim.mul(0.32).mul(float(1).sub(paved)))
      out.assign(mix(soilScorched, obsCol, obsCrisp.mul(KALRAITH_GLASS_COVER).mul(keep)))
    })
  }

  /**
   * Salt flats, basalt caprock and ribbed hoodoo ground over the Badlands clay, by their shares (evalBadlandsProvinces, #690).
   * Badlands is banded rock, so its cream and rose bands stay. With the bed breakup (#898) they follow its faults and dip,
   * lie unevenly, and each one ends along the face: `shift` is the metres the beds are moved here, null where they are whole.
   * `broken`, where given, is how much of that shows (0 or 1), for a caller that cannot be built again.
   */
  const paintBadlandsProvinces = (
    out: GroundNode, provinces: GroundNode, place: GroundPlace, road?: RoadOver,
    beds?: { shift?: GroundNode | null; broken?: GroundNode },
  ): void => {
    const { y, big, mid, fine, cliff, rockAmount } = place
    const shift = beds?.shift ?? null
    const broken = beds?.broken
    const bp = provinces.toVar()
    const roadMix = road ? smoothstep(0.06, 0.9, road.paved.add(fine.mul(0.1)).clamp(0, 1)).toVar() : null
    const rutDim = road ? mix(float(1), float(0.84), road.rut.mul(0.75).mul(nearRoadFade)).toVar() : null
    /** A province's ground, crossed by its own road where there is one. */
    const crossed = (soil: GroundNode, roadHex: number, share: number): GroundNode =>
      roadMix ? mix(soil, color(roadHex).mul(rutDim as GroundNode), roadMix.mul(share)) : soil
    const kept = (amount: GroundNode): GroundNode => road ? amount.mul(road.keep) : amount
    const alkaliAmt = bp.y.mul(float(1).sub(cliff.mul(0.85))).toVar()
    If(alkaliAmt.greaterThan(0.005), () => {
      const saltMottle = smoothstep(-0.7, 0.7, mid.mul(0.65).add(fine.mul(0.35)))
      const saltCol = mix(color(BADLANDS_PROVINCE_COLORS.alkaliRim), color(BADLANDS_PROVINCE_COLORS.alkaliFlat), saltMottle)
      const saltFinal = crossed(saltCol, BADLANDS_PROVINCE_COLORS.alkaliRoad, 0.78)
      out.assign(mix(out, saltFinal, kept(alkaliAmt.mul(0.82))))
    })
    const basaltAmt = bp.z.mul(max(cliff, rockAmount).mul(0.72).add(0.22)).toVar()
    If(basaltAmt.greaterThan(0.005), () => {
      const capTone = smoothstep(-0.75, 0.75, big.mul(0.55).add(mid.mul(0.45)))
      const basaltCol = mix(color(BADLANDS_PROVINCE_COLORS.basaltDark), color(BADLANDS_PROVINCE_COLORS.basaltLight), capTone)
      const basaltFinal = crossed(basaltCol, BADLANDS_PROVINCE_COLORS.basaltRoad, 0.78)
      out.assign(mix(out, basaltFinal, kept(basaltAmt.clamp(0, 0.88))))
    })
    const hoodooAmt = bp.w.toVar()
    const bandY: GroundNode = shift ? y.add(shift).toVar() : y
    If(hoodooAmt.greaterThan(0.005), () => {
      let evenPhase: GroundNode = bandY.mul(0.52).add(big.mul(5.2)).add(mid.mul(1.7))
      if (shift) evenPhase = evenPhase.toVar()
      const uneven: GroundNode = shift ? bandPhaseOf(evenPhase) : evenPhase
      const phase: GroundNode = shift ? (broken ? mix(evenPhase, uneven, broken) : uneven).toVar() : evenPhase
      const rosePhase: GroundNode = shift ? phase.mul(0.47).add(1.9).toVar() : phase.mul(0.47).add(1.9)
      let creamWave: GroundNode = sin(phase).mul(0.5).add(0.5), roseWave: GroundNode = sin(rosePhase).mul(0.5).add(0.5)
      if (shift) {
        // Lowering the wave narrows a band to a point where it ends, rather than fading it out at full width.
        const gone = (run: GroundNode): GroundNode => broken ? float(1).sub(run).mul(broken) : float(1).sub(run)
        creamWave = creamWave.sub(gone(bandRunFn(phase, p, float(0), mid)).mul(0.85))
        roseWave = roseWave.sub(gone(bandRunFn(rosePhase, p, float(1.3), mid)).mul(0.65))
      }
      const creamBand = smoothstep(0.15, 0.85, creamWave)
      const roseBand = smoothstep(0.35, 0.9, roseWave)
      const sandCol = mix(color(BADLANDS_PROVINCE_COLORS.hoodooOchre), color(BADLANDS_PROVINCE_COLORS.hoodooCream), creamBand.mul(0.65)).toVar()
      sandCol.assign(mix(sandCol, color(BADLANDS_PROVINCE_COLORS.hoodooRose), roseBand.mul(0.35)))
      const hoodooFinal = crossed(sandCol, BADLANDS_PROVINCE_COLORS.hoodooRoad, 0.72)
      out.assign(mix(out, hoodooFinal, hoodooAmt.mul(cliff.mul(0.55).add(0.35)).clamp(0, 0.82)))
    })
  }
  let curBadlandsProv: GroundNode = vec4(1, 0, 0, 0)
  let includeDecking = Math.round(alpineRoadLook.value) === 3
  let includeBasalt = false
  let curGlacial: ReturnType<typeof glacialSurface> | null = null
  let curDrift: GroundNode | null = null
  let curSnowGlint: GroundNode | null = null
  let curSnowIndent: GroundNode | null = null
  let curSnowDeform: SnowDeformFragmentResult | null = null

  let glacialSlope: GroundNode = terrainSlope
  /**
   * Thin snow on a Glacial cliff: a cap along the top of each bed, broken along its length, and powder on the slate's
   * shelves just past where the ground stops holding (#1441). A cap is measured in metres down from the bed's top, so a
   * thick bed wears no thicker a cap. Drawn only: it is not cover, and nothing underfoot reads it.
   */
  const ledgeSnow = (land: GroundNode, shelves: GroundNode | null, withGeo: boolean): GroundNode => Fn(() => {
    const out = float(0).toVar()
    const slope = float(glacialSlope).toVar(), grain = float(mid).mul(0.6).add(float(fine).mul(0.5)).toVar()
    const bed = withGeo ? vec4(curGeo.bed).toVar() : null, thick = withGeo && curGeo.state ? float(vec4(curGeo.state).z).toVar() : float(1)
    If(land.greaterThan(0.001).and(slope.greaterThan(0.2)).and(slope.lessThan(0.86)), () => {
      const shelf = shelves ? float(shelves).toVar() : float(0)
      const steeper = slope.sub(0.40).max(0).mul(2.6)
      const cling = smoothstep(0.02, 0.24, shelf.add(grain.mul(0.45)).add(bakedCavity.max(0).mul(0.3)).sub(steeper))
        .mul(float(1).sub(smoothstep(0.42, 0.62, slope))).mul(0.55)
      out.assign(cling)
      if (bed) {
        const below = bed.x.add(0.5).fract().sub(0.5).abs().mul(geologyRock.x).mul(thick)
        const depth = smoothstep(-0.6, 0.7, grain).mul(0.26).add(0.12).add(shelf.mul(0.09)).toVar()
        // Too thin for a pixel, a cap is drawn wider and fainter, not as a hard line.
        const wide = max(depth, worldFoot.mul(2.5)).toVar()
        // Centre the snow on the lip so its coverage agrees where the bed index wraps.
        const cap = float(1).sub(smoothstep(0, wide, below)).mul(depth.div(wide))
          .mul(bed.y).mul(bed.z)
          .mul(smoothstep(-0.30, -0.06, grain.add(shelf.mul(0.35)))).mul(float(1).sub(smoothstep(0.68, 0.86, slope))).mul(0.6)
        out.assign(max(out, cap))
      }
      out.mulAssign(land)
    })
    return out
  })().toVar()

  const buildColour = (
    withGeo = geologyOn, withSnow = biomeSnow, withAlpine = biomeAlpine, withRouteLook = biomeRouteLook,
    withMars = biomeMars, isLeanMobile = leanMobile, withDecking = includeDecking, withTrack = biomeTrack,
    withWetShore = biomeWetShore, withGeoTier2 = geoTier2,
    withKalraith = biomeKalraith, withBadlands = biomeBadlands,
  ) => {
    const basalt = includeBasalt
    const { padSignals, padMask, padShoulder, padCollar, padSeam, roadSignals, rut, guideChannel, paved, legacyPaved, roadAlongWave, slabJoint, ribWave } = curRoadPad
    const legacyObsidian = biomeSeam
    const glacial = curGlacial
    const drift = curDrift
    const snowIndent = curSnowIndent
    const snowDeform = curSnowDeform
    const desertSand = curDesertAeolian
    const ascentStone = curAscentGranite
    const pbrAlpine = curPbrAlpine
    const sierra = biomeSierra
    const granitic = biomeGranitic
    // On zoned ground the snow is painted after the land colour (zoneSnowColour), so the land paints none of its own.
    const zoneSnowCover = curZoneSnow
    const shelfSnow = granitic ? (zoneSnowCover ? base.snow.mul(float(1).sub(zSnowOn)) : base.snow) : undefined
    const sierraCloseGrain = granitic && !pbrAlpine ? curCloseGrain.z : undefined
    const shadeCover = coverShade
    let col = base.col
    const curZone = withAlpine ? base.zone : float(0)
    const curSnow = withSnow ? base.snow : float(0)
    const meadow = float(1).sub(curZone).mul(float(1).sub(cliff)).toVar()
    if (withAlpine && !pbrAlpine) {
      const before = col
      col = Fn(() => {
        const baseC = vec3(before).toVar()
        const c = vec3(baseC).toVar()
        const classicRock = ascentStone ? float(1).sub(ascentStone.w) : float(1)
        If(granite.greaterThan(0.5).and(cliff.greaterThan(0.05)).and(classicRock.greaterThan(0.002)), () => {
          // Broad mineral faces with irregular diagonal joints. Reuse the terrain's existing
          // noise at both scales and leave the snow on the benches and the road surface alone.
          const grain = big.mul(0.62).add(mid.mul(0.38)).toVar()
          const rock = mix(color(0x817b82), color(0xc6baaa), smoothstep(-0.65, 0.65, grain))
          const structure = graniteStructure().toVar()
          const fracture = structure.y.mul(smoothstep(-0.44, 0.30, mid)).mul(invHermite(camDist, 980, 1 / 540))
          const face = cliff.mul(float(1).sub(curSnow)).mul(float(1).sub(paved)).mul(0.83).mul(classicRock)
          c.assign(mix(baseC, rock.mul(float(1).sub(fracture.mul(0.51))), face))
          If(valleyPilot.greaterThan(0.5), () => {
            const foothill = invHermite(p.xz.sub(vec2(177, 58)).length(), 90, 1 / 140)
              .mul(invHermite(p.y, 35, 1 / 65))
            const mica = smoothstep(-0.35, 0.55, grain).mul(0.13).add(0.09)
            c.assign(mix(c, c.mul(float(1).add(mica)), foothill.mul(face)))
          })
        })
        if (!isLeanMobile) {
          const open = meadow.toVar()
          If(alpine.greaterThan(0.5).and(camDist.lessThan(160)).and(open.greaterThan(0.01)), () => {
            const patch = hermite(mx_noise_float(pN.mul(0.021).add(40)), 0.25, 1 / 0.35).toVar()
            // Skip petal and bloom 3D Simplex noises on ~75% of Alpine meadow pixels outside wildflower patches.
            If(patch.greaterThan(0.001), () => {
              const petal = hermite(mx_noise_float(pN.mul(1.9)), 0.35, 2.5).toVar()
              // Skip bloom 3D Simplex noise on ~75% of wildflower patch pixels between petals.
              If(petal.greaterThan(0.001), () => {
                const bloom = mix(color(0xe8c93a), color(0xb06ad0), hermite(mx_noise_float(pN.mul(0.008).add(90)), -0.2, 2.5))
                const nearGround = invHermite(camDist, 30, 1 / 130)
                c.assign(mix(c, bloom, patch.mul(petal).mul(nearGround).mul(open).mul(0.7)))
              })
            })
          })
        }
        return c
      })()
    }
    // On a layered pack the shade goes over the finished layers in rebuild(), so photographs darken under plants too.
    if (shadeCover && !glacial && !biomeLayeredPack) col = shadeCover(p, col)
    // Multiply by mixed tint so col (wildflowers Fn + coverShade puddle lookup) evaluates strictly once.
    if (withSnow) {
      const snowShadowTint = ascentStone ? vec3(0.69, 0.86, 1.20) : vec3(0.76, 0.89, 1.16)
      col = col.mul(mix(vec3(1, 1, 1), snowShadowTint, curSnowShadowAmt.mul(0.85)))
    }

    // Guard road & pad composite shading behind paved/padShoulder > 0.001 so ~92% of off-road
    // terrain pixels skip all 15 mix/smoothstep road evaluations every frame.
    const groundCol = col
    col = Fn(() => {
      const baseG = vec3(groundCol).toVar()
      const c = vec3(baseG).toVar()
      const pAmt = (withRouteLook ? legacyPaved : paved).toVar()
      const shAmt = padShoulder.toVar()
      const pat = withRouteLook ? curLookPat.toVar() : null
      const aux = withRouteLook ? curLookAux.toVar() : null
      const lookAmt = withRouteLook ? max(pat!.z, max(aux!.y, aux!.w)).toVar() : null
      const lk = withRouteLook ? uLook.toVar() : null
      const lD = withRouteLook ? roadDist.toVar() : null
      const lM = withRouteLook ? mid.toVar() : null
      const lF = withRouteLook ? fine.toVar() : null
      const lMeadow = withRouteLook ? meadow.toVar() : null
      const lZone = withRouteLook ? curZone.toVar() : null
      const lRib = withRouteLook ? ribWave.toVar() : null
      const lFootSq = withRouteLook ? worldFootprintSq.toVar() : null
      const lNear = withRouteLook ? texBlend.toVar() : null
      const roadOrLook = withRouteLook
        ? pAmt.greaterThan(0.001).or(shAmt.greaterThan(0.001)).or(lookAmt!.greaterThan(0.001))
        : pAmt.greaterThan(0.001).or(shAmt.greaterThan(0.001))
      If(roadOrLook, () => {
        // Procedural road & pad aggregate base colour: dark slate-basalt composite on Alpine/made roads,
        // biome-matched compacted mineral earth/sand/ash/regolith on track worlds (Kalraith volcanic
        // soil uses darker compacted volcanic earth instead of bright pale tan, #690).
        const packedGrain = hermite(mid.add(fine.mul(0.45)), -0.6, 1 / 1.2)
        const rawPacked = (withKalraith
          ? mix(color(KALRAITH_SOIL_ROAD_COLORS.roadDark), color(KALRAITH_SOIL_ROAD_COLORS.roadLight), packedGrain)
          : mix(pal.roadDark, pal.roadLight, packedGrain)
        ).toVar()
        const baseCol = mix(baseG, mix(baseG.mul(0.82), rawPacked, 0.42), shAmt).toVar()
        c.assign(baseCol)
        If(pAmt.greaterThan(0.001), () => {
          // Compile-time split of made-road (withTrack=false) vs natural-track (withTrack=true) shading.
          let roadShade: GroundNode
          if (!withTrack) {
            const shoulderBevel = shoulderBevelNode()
            const slateComposite = mix(color(0x282d34), color(0x414752), hermite(mid.mul(0.6).add(fine.mul(0.55)), -0.55, 1 / 1.1))
            const madeSurface = mix(rawPacked, slateComposite, roadProfile.x).toVar()
            // Subtle sci-fi infrastructure detail on made roads (zero white edge stripes).
            const ribTint = mix(float(0.84), float(0.95), ribWave)
            let madeDetailed = mix(madeSurface, madeSurface.mul(ribTint), guideChannel.mul(roadProfile.y))
            madeDetailed = madeDetailed.mul(float(1).sub(slabJoint.mul(0.22).mul(roadProfile.y)))
            madeDetailed = madeDetailed.mul(float(1).sub(shoulderBevel.mul(0.18)))
            // Circular pad staging texture on made-road worlds: clean composite apron + subtle collar/seam.
            const madePad = madeSurface
              .mul(float(1).sub(padCollar.mul(0.15)))
              .mul(float(1).sub(padSeam.mul(0.16).mul(roadProfile.y)))
            roadShade = mix(madeDetailed, madePad, padMask)
          } else {
            // Track worlds: couple compacted track closely to underlying local ground colour so roads
            // belong organically to soil, rock slopes, sand, and gravel, with subtle wheel ruts (#690).
            const gravelMix = float(0.42).add(hermite(fine.mul(0.75).add(mid.mul(0.45)), -0.65, 1 / 1.3).mul(0.16))
            const compactedTrack = mix(baseCol.mul(0.76), rawPacked, gravelMix).toVar()
            const cleatShade = glacial ? float(0.98) : mix(float(0.94), float(1.02), ribWave)
            const trackWithRuts = mix(compactedTrack, compactedTrack.mul(0.84).mul(cleatShade), rut.mul(0.75).mul(nearRoadFade))
            // Circular pad staging texture on natural/track worlds: compacted mineral aggregate matching the planet.
            const radialGrade = invHermite(padDist, 7.0, 1 / (PAD_SURFACE_RADIUS - 7.0)).mul(0.14).add(0.86)
            const wornPad = mix(baseCol.mul(0.66), rawPacked, 0.72).mul(radialGrade).mul(float(1).sub(padCollar.mul(0.08)))
            roadShade = mix(trackWithRuts, wornPad, padMask)
          }
          const trackBlend = withTrack
            ? smoothstep(0.06, 0.9, pAmt.add(fine.mul(0.1)).clamp(0, 1))
            : pAmt.mul(0.94)
          c.assign(mix(baseCol, roadShade, trackBlend))
        })
        if (withRouteLook) {
          If(lookAmt!.greaterThan(0.001), () => {
            if (basalt) {
              c.assign(basaltColour(c, pat!, aux!, lF!))
              return
            }
            const lFoot = lFootSq!.sqrt().toVar()
            const coloured = lookColour(c, pat!, aux!, lk!, lD!, lM!, lF!, lMeadow!, lZone!, lRib!, lFoot, lNear!, isLeanMobile, withDecking, withMars)
            const aggregate = mix(routePal.passDark, routePal.passLight, hermite(lF!, -0.5, 1))
            const join = mix(c, aggregate, invHermite(lD!, edge - 1, 0.5).mul(roadFade).mul(float(1).sub(padMask)).mul(routeParams.y))
            c.assign(mix(join, coloured, patternStrength))
          })
        }
      })
      return c
    })()

    // Crevices hold a little shade and dust, crests are worn a little paler (baked cavity, issue 428). At 0 this is times 1.
    const weathered = float(1).sub(bakedCavity.max(0).mul(CREVICE_TINT)).add(bakedCavity.min(0).negate().mul(CREST_WEAR))
    // Fine mineral grit across ground, roads, and pads so close surfaces never look like flat paint.
    const dry = col.mul(fine.mul(0.08).add(0.96)).mul(weathered)
    // Cliff geology (issue 448): the close grain in the colour of all ground, and the beds on its rock.
    return Fn(() => {
      // Anchor shared terrain/road/pad/wet vars in dependency order via .toVar()
      // BEFORE closeGrain, geologyMark, and dry so inner If blocks (geologyBed, geologyMark,
      // roadSignals, padSignals) reuse ONE evaluation instead of re-emitting RoadField
      // texture fetches, 60-line camFades, padDist, roadSignals, padSignals, and fine noise.
      // Never anchor curLookPat/curLookAux at root scope so off-road pixels never hold road-look
      // registers live across ground/cliff/snow evaluation.
      // Stack each dependency directly. A dummy sum times zero still emits every add.
      const anchor = (field: GroundNode) => field.isVarNode ? field.toStack() : field.toConst()
      if (pixelSurface) { anchor(pixelSurface); anchor(surfaceNormal) }
      for (const field of [camDist, camFades, mid, fine, worldFootprintSq, worldFoot, roadSample,
        roadDist, padDist, padSignals, roadSignals, paved, roadAlongWave]) anchor(field)
      // Anchor the shared grain before the natural-ground branch so colour
      // and the other material outputs can reference it in the same scope.
      if (sierraCloseGrain) anchor(sierraCloseGrain)
      if (withWetShore) anchor(shoreWet)
      if (withSnow) anchor(curSnow)
      if (withRouteLook) for (const field of [weight, uLook, patternStrength, uLookSmooth, legacyPaved]) anchor(field)
      const out: GroundNode = vec3(dry).toVar()
      if (withGeo) {
        const gMark = curGeo.mark.toVar()
        if (withGeoTier2) {
          const grainVal = curCloseGrain.y.toVar()
          If(uGeology.greaterThan(1.5), () => {
            // Grit, sand and soil vary by a tenth or so close up; a road keeps its made surface.
            out.mulAssign(float(1).add(grainVal.mul(GRAIN_ALBEDO).mul(float(1).sub(paved))))
          })
        }
        const gSeen = float(curGeo.seen).toVar()
        const share = float(curGeo.share).toVar()
        If(share.greaterThan(0.002), () => {
          out.assign(Fn((_: unknown[], builder: GroundNode) => {
            if (useShaderF16(builder)) {
              enableF16(builder)
              return terrainGeologyBedColorF16({
                outIn: out, bedX: curGeo.footX, bedY: gSeen, markIn: gMark, geoRockIn: geologyRock, shareIn: share,
              })
            }
            const seen = gSeen, mark = gMark
            const through = curGeo.footX.fract(), edge = min(through, float(1).sub(through))
            const stone: GroundNode = out
            // The foot of a bed and an overhang hold no light; nor does a parting.
            const foot: GroundNode = mix(float(1), hermite(edge, 0, 1 / 0.3).mul(0.24).add(0.76), seen)
            const light: GroundNode = float(1).add(mark.x.sub(0.5).mul(geologyRock.y).mul(seen)).mul(float(1).sub(mark.z.mul(geologyRock.z).mul(seen))).mul(foot)
            const cast: GroundNode = mark.y.mul(geologyRock.w).mul(seen)
            const lit = stone.mul(light).mul(vec3(float(1).add(cast), 1, float(1).sub(cast.mul(1.2))))
            const lum = stone.dot(vec3(0.3, 0.55, 0.15))
            const pale = mix(stone, vec3(lum), 0.6).mul(vec3(1.5, 1.46, 1.3))
            return mix(out, mix(lit, pale, mark.w.mul(seen)), share)
          })())
        })
      }
      if (withMars) {
        // makeMarsSignal already gates itself. Its result must dominate all three uses or
        // Three emits the ripple and basalt calculation again for roughness and relief.
        const ms = curMarsSignal.toVar()
        If(uMarsRealism.greaterThan(0.5), () => {
          const notRoad = float(1).sub(paved).mul(float(1).sub(curSnow)).toVar()
          const slopeM = marsSurface.x
          // Use the existing filtered grain, including the hand-sized
          // octave on phones. Worn strips hold less grit than the crown.
          const closeDust = invHermite(camDist, 8, 1 / 7).mul(invHermite(slopeM, 0.04, 1 / 0.1))
          const pressed = withRouteLook ? curLookPat.w.mul(curLookPat.z) : rut
          out.mulAssign(float(1).add(curCloseGrain.y.mul(closeDust).mul(float(0.62).sub(pressed.mul(0.4)))))
          // 1. Directional aeolian ripples: warm sunlit ochre dust crests vs deeper oxidized hematite troughs.
          const ochre = color(MARS_COLORS.ochreCrest)
          const hemTrough = color(MARS_COLORS.hematiteTrough)
          const crestAmt = ms.y.max(0).mul(1.05).clamp(0, 0.44)
          const troughAmt = ms.y.negate().max(0).mul(1.15).clamp(0, 0.42)
          out.assign(mix(out, ochre, crestAmt))
          out.assign(mix(out, hemTrough, troughAmt))
          // 2. Wind-sorted dark basaltic sand drifts in crater basins, leeward pockets, and sheltered hollows.
          const basaltSandCol = mix(color(MARS_COLORS.basaltSand), color(MARS_COLORS.charcoalBasalt), fine.mul(0.35).add(0.5).clamp(0, 1))
          out.assign(mix(out, basaltSandCol, ms.z.mul(0.74)))
          // 2b. Weathered basaltic scree and talus aprons transitioning escarpments into dusty plains.
          const talusBand = hermite(slopeM, 0.11, 1 / 0.14).mul(invHermite(slopeM, 0.28, 1 / 0.18)).mul(notRoad)
          const screeNoise = hermite(mid.mul(0.65).add(fine.mul(0.55)), -0.15, 1 / 0.75)
          out.assign(mix(out, basaltSandCol, talusBand.mul(screeNoise).mul(0.46)))
          // 3. Exposed Gale/Jezero layered sedimentary strata & angular fractured sandstone/basalt on walls & buttes.
          const wall = exposedWall(max(cliff, marsSurface.y).mul(notRoad)).toVar()
          // Strata tint the underlying soil, so replace the slope-selected
          // sand under them as well as supplying the wall mask.
          const bed = mix(color(MARS_COLORS.hematiteBed), color(MARS_COLORS.dustMantle), mid.mul(0.18).add(0.34))
          out.assign(mix(out, bed, marsCut))
          marsWallColour(out, wall, camDist, { p: marsBedPoint, pN, big, mid, fine, ms, worldFoot, resolved })
        })
      }
      if (withKalraith) {
        // Kalraith dual-geology (#690): coalesced black obsidian lava-flow veins interwoven through
        // Volfana's loam, with crisp cooled-lava tongues at vein edges and dark
        // crushed-obsidian slate roads where routes cross veins.
        const bedTone = curWide ? float(curWide.x).sub(0.5).toVar() : null
        // A cave's lip cuts through one thick pale bed broadside, and it hung there as a flat plate. Round the lip the beds
        // lose their tone and the rock keeps its grain (#1364).
        if (bedTone && clipmap) bedTone.assign(mix(mid.mul(0.2).add(fine.mul(0.35)), bedTone, clipmap.open.mul(0.85).add(0.15)))
        paintObsidian(out, curKalraithObs, { y: p.y, big, mid, fine, cliff, rockAmount: base.rockAmount }, {
          paved, rut,
          // Keep procedural route-look flagstones/pass readable where routes cross obsidian provinces (#319).
          keep: withRouteLook ? float(1).sub(curLookPat.z.mul(uLookOn).mul(0.8)) : float(1),
        }, bedTone)
        // Fire's eruption history (#685): old ash, folded glass at selected vents, young downhill
        // basalt, laid over the regional ground. Strength 0 by default (terrain.fireHistory).
        out.assign(applyFireHistory(out, p, cliff, paved, mid, fine, curKalraithObs))
      }
      if (legacyObsidian) {
        const natural = float(1).sub(max(paved, max(padMask, padShoulder))).clamp(0, 1)
        paintObsidian(out, curKalraithObs.mul(natural), { y: p.y, big, mid, fine, cliff, rockAmount: base.rockAmount })
      }
      if (withBadlands) {
        // Badlands regional geological variety (#690): alkali salt flats, dark basalt caprock, and ribbed
        // hoodoo strata, harmonizing roads gently with each province so tracks never look pasted on.
        paintBadlandsProvinces(out, curBadlandsProv, { y: p.y, big, mid, fine, cliff, rockAmount: base.rockAmount }, {
          paved, rut, keep: withRouteLook ? float(1).sub(curLookPat.z.mul(uLookOn).mul(0.8)) : float(1),
        }, { shift: curBed ? float(curBed.x) : null })
      }
      // The crack at a fault holds no light, whatever the rock's own colour (#898). Drawn at every level: it is what the
      // offset beds end at, and a phone has no other line there.
      const crack = crackDark()
      if (crack) out.mulAssign(float(1).sub(crack.mul(FAULT_CRACK.dark)))
      if (pbrAlpine) {
        // The normal needs both masks even on pavement. Keep the photographs inside the gate.
        pbrAlpine.prepareMasks()
        const natural = float(1).sub(max(paved, max(padMask, padShoulder))).clamp(0, 1).toVar()
        If(natural.greaterThan(0.002), () => {
          const basePbr = pbrAlpine.colour
          out.assign(mix(out, shadeCover ? shadeCover(p, basePbr) : basePbr, natural))
          if (zoneSnowCover) {
            const zs = vec4(zoneSnowCover)
            If(zs.x.greaterThan(0.001), () => {
              out.assign(mix(out, zoneSnowColour(zs, surfaceNormal, sunDir, mid, fine), zs.x.mul(natural).mul(zSnowOn)))
            })
            if (shelfSnow) {
              const mottled = smoothstep(-0.48, 0.51, float(big).mul(0.65).add(float(mid).mul(0.35)))
              const snow = mix(color(0xbfc4c7), color(0xf6f3e9), mottled)
              out.assign(mix(out, snow, shelfSnow.mul(natural)))
            }
          } else if (shelfSnow) {
            const mottled = smoothstep(-0.48, 0.51, float(big).mul(0.65).add(float(mid).mul(0.35)))
            const snow = mix(color(0xbfc4c7), color(0xf6f3e9), mottled)
            out.assign(mix(out, snow, shelfSnow.mul(natural)))
          }
        })
      } else if (sierra && ascentStone) {
        const natural = float(1).sub(max(paved, max(padMask, padShoulder))).clamp(0, 1).toVar()
        // Build the shared face outside the branch below so the normal can read it too.
        const face = granitic && curGraniteFace ? vec4(curGraniteFace).toVar() : undefined
        If(natural.greaterThan(0.002), () => {
          const sunward = granitic ? smoothstep(0.08, 0.83, surfaceNormal.dot(sunDir)).mul(sunDaylight) : undefined
          const colour = sierraLandColour(p, surfaceNormal, summit, ascentStone, bakedCavity, big, mid, fine,
            worldFoot, withSnow ? snowLine : null, granitic, shelfSnow, sunward, sierraCloseGrain, face,
            granitic ? clipmap?.canopy : undefined, zTop, zOn, inlandP)
          out.assign(mix(out, shadeCover ? shadeCover(p, colour) : colour, natural))
          if (zoneSnowCover) {
            // Band colours on gentle ground (#762): forest floor, parkland, talus. Rock faces (stone exposure) and
            // steep ground keep the land colour; snow lies over all of it below.
            const gentle = float(1).sub(smoothstep(0.16, 0.42, float(1).sub(vec3(surfaceNormal).y)))
            const bare = ascentStone ? float(1).sub(vec4(ascentStone).w.mul(0.85)) : float(1)
            const zoneAmount = bare.mul(natural).mul(zTintU).mul(zOn).toVar()
            // Talus spills over the foot of exposed granite too: only the barest faces keep their stone.
            const talusAmount = (ascentStone ? float(1).sub(vec4(ascentStone).w.mul(0.2)) : float(1)).mul(natural)
              .mul(zTintU.mul(0.5).add(0.5)).mul(zTalusU).mul(zOn).toVar()
            If(max(zoneAmount, talusAmount).greaterThan(0.002), () => {
              const weights = zoneWeights(p, surfaceNormal, zTop, bakedCavity, big, mid)
              // Wind scour from the zoned snow (vec4 z), so bare fell-field and scoured snow agree.
              const windScoured = vec4(zoneSnowCover).z
              const band = zoneGroundColour(weights, surfaceNormal, bakedCavity, windScoured, mid, fine)
              // From the montane band up only: the valley floor, its strand and banks keep the land colour.
              out.assign(mix(out, band, zoneAmount.mul(gentle).mul(vec4(weights).x)))
              // Talus and scree below the walls, and the stony fell-field of the alpine band (zones.talus 0 skips it).
              If(talusAmount.greaterThan(0.002), () => {
                const talus = vec4(zoneTalus(p, cameraPosition, weights, surfaceNormal, bakedCavity, mid, fine, !leanMobile, windScoured,
                  worldFootprintSq.sqrt()))
                out.assign(mix(out, talus.xyz, talus.w.mul(talusAmount)))
              })
            })
            const zs = vec4(zoneSnowCover)
            If(zs.x.greaterThan(0.001), () => {
              out.assign(mix(out, zoneSnowColour(zs, surfaceNormal, sunDir, mid, fine), zs.x.mul(natural).mul(zSnowOn)))
            })
          }
        })
      } else if (ascentStone) {
        const stone = vec4(ascentStone).toVar()
        If(stone.w.greaterThan(0.002), () => {
          out.assign(ascentGraniteColour(out, stone))
        })
      }
      if (clipmap?.canopy && !withMars && !pbrAlpine && !(sierra && ascentStone && granitic)) {
        // Core dappled forest-floor canopy shade on every forested planet (#762, zero extra
        // texture bindings: reads atlas channel B). Treeless worlds bake 0 and skip the branch.
        const can = float(clipmap.canopy).toVar()
        const natural = float(1).sub(max(paved, max(padMask, padShoulder))).clamp(0, 1)
        paintForestFloor(out, can, smoothstep(0.08, 0.72, can)
          .mul(float(1).sub(base.cliff.clamp(0, 1))).mul(natural).toVar(), mid, fine)
      }
      if (withWetShore) {
        // Sierra's natural bank already darkens toward the water. Keep the
        // shared wet colour where the underlying pad and road still show.
        const wetColour = granitic ? shoreWet.mul(max(paved, max(padMask, padShoulder))).toVar() : shoreWet
        If(wetColour.greaterThan(0.001), () => {
          out.assign(wetGround(out, wetColour))
        })
      }
      if (glacial) {
        out.mulAssign(glacial.rockTint).mulAssign(glacial.rockBalance)
        out.assign(glacialLand(out, glacial.snowColour, glacial.iceColour, glacial.snow, glacial.ice, ledgeSnow(glacial.rockCoverage, glacial.shelves, withGeo)))
        if (shadeCover) out.assign(shadeCover(p, out))
      }
      if (drift) out.mulAssign(float(1).add(drift.y.mul(drift.z)))
      if (snowIndent) out.assign(mix(out, out.mul(vec3(0.86, 0.91, 0.98)), snowIndent.z.mul(0.14)))
      if (snowDeform) {
        // Toroidal snow deformation shading (#1576): compressed-track darkening, directional rut
        // self-shadow with cool glacier-blue trough bounce, depth-dependent blue back-scatter
        // subsurface tint (attenuated by compression), and grazing pristine-snow crystal sheen.
        const viewDir = cameraPosition.sub(p).normalize().toVar()
        const comp = snowDeform.compression
        const pristine = float(1).sub(comp.mul(0.65)).clamp(0, 1)
        const shadowTint = mix(vec3(0.62, 0.78, 1.03), vec3(1, 1, 1), snowDeform.selfShadow)
        out.mulAssign(shadowTint)
        const troughDark = max(comp.mul(0.30), snowDeform.depth.mul(0.36))
        out.assign(mix(out, out.mul(vec3(0.68, 0.79, 0.95)), troughDark))
        const backDot = dot(sunDir.negate(), viewDir).clamp(0, 1)
        const backScatter = pow(backDot, float(2.2)).mul(sunDaylight).mul(pristine)
        const bermGlow = float(0.22).add(snowDeform.berm.mul(0.78)).add(snowDeform.depth.mul(0.35))
        out.assign(mix(out, out.mul(vec3(0.74, 0.91, 1.12)), backScatter.mul(bermGlow).mul(0.24).clamp(0, 0.35)))
        const graze = pow(float(1).sub(dot(surfaceNormal, viewDir).clamp(0, 1)), float(3.0))
        const glintBoost = graze.mul(sunDaylight).mul(pristine).mul(0.10)
        out.addAssign(vec3(0.88, 0.95, 1.06).mul(glintBoost).mul(drift ? drift.z : float(0)))
      }
      if (curDesertAeolian) {
        out.assign(applyAeolianSandColor(out, curDesertAeolian))
      }
      if (!biomeLava) {
        shadeRiverBed(p, out, {
          distance: camDist, normal: surfaceNormal, sun: sunDir, daylight: sunDaylight,
          pixel: pDx.dot(pDx).mul(pDy.dot(pDy)).sqrt().sqrt(), lean: isLeanMobile,
          shaded: pN,
        })
      }
      return out
    })()
  }

  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.95, metalness: 0 })
  const setupOutput = material.setupOutput
  material.setupOutput = function (builder, output) {
    return setupOutput.call(this, builder, biomeGlacial
      ? orbitalSurface(output, undefined, { normal: surfaceNormal, height: p.y.sub(sea) })
      : output)
  }
  if (clipmap) {
    setTerrainSkyHeight(material, clipmap.nativeHeight)
    // 0 on all other land, and 1 where a cave's lip has turned in from its hill.
    setHillSkyShare(material, clipmap.open.oneMinus(), () => biomeGreen)
  }
  useAdaptiveRoughEnvironment(material, 0.84)
  const wrapPrePassOutputs = () => {
    material.colorNode = skipInNormalsPrePass(material.colorNode, vec3(0.5))
    material.roughnessNode = skipInNormalsPrePass(material.roughnessNode, float(1))
    material.emissiveNode = skipInNormalsPrePass(material.emissiveNode, vec3(0))
  }
  material.colorNode = buildColour()
  // The sky's light reaches a hollow less: the baked occlusion, on every level and device. 1 with terrain.cavityAO off.
  const groundAo = skipInNormalsPrePass(bakedAo, float(1))
  material.aoNode = groundAo
  // Snow takes light a little past the terminator and glows where the sun skims it (issue 430).
  // Compile the custom subsurface lighting model ONLY on snow worlds (Alpine, Ice) on Desktop
  // or Mobile Cinematic/Ultra; snowless worlds and Mobile <= High keep standard PhysicalLightingModel
  // (retaining bright snow albedo + blue shadow tint via curSnowShadowAmt).
  const useSnowSss = () => biomeSnow && !leanMobile
  // The land's own smooth normal, before any relief: what the headlights (#1278) and the sun (#1489) ask first.
  const baseHeadlightNormal: GroundNode = surfaceViewNormal ?? normalViewGeometry
  const applyLightingModel = () => {
    if (useSnowSss()) {
      const snow = base.snow.mul(float(1).sub(curRoadPad.paved))
      useSubsurfaceLighting(material, snow.mul(SNOW_SHARE), SNOW_TINT, true, undefined, curSnowGlint)
      setSunWall(material, { normal: baseHeadlightNormal, keeps: snow })
    } else {
      const glowing = rich && curGlacial && !leanMobile
      setSunWall(material, { normal: baseHeadlightNormal, keeps: glowing ? curGlacial!.held : null })
      material.setupLightingModel = rich && curGlacial
        ? (curSnowGlint && !leanMobile ? curGlacial.lightingModel(curSnowGlint) : curGlacial.setupLightingModel)
        : biomeFire ? fireSpecular(() => ({ glass: curFireGlass, kept: curRift.w.min(1), natural: curFireNatural, sun: sunDir.value }))
        : biomeKalraith || biomeSeam ? openGlassLighting(vec3(surfaceNormal).y, curKalraithObs, curRoadPad.paved, () => curRift.w.min(1))
        : THREE.MeshStandardNodeMaterial.prototype.setupLightingModel
      const lit = material as unknown as { __miraSubsurface?: { grazing: boolean; active: GroundNode } }
      if (glowing) lit.__miraSubsurface = { grazing: true, active: subsurfaceU }
      else delete lit.__miraSubsurface
    }
  }
  // three asks for this at every draw and keeps drawing the old shader while the answer is the same, so it must change
  // with everything the shader is built from (#1221). Worked out by redraw() below, which every rebuild goes through.
  let programKey = ''
  material.customProgramCacheKey = () => programKey
  const stopMicroEnable = clipmap?.onMicroEnable?.(() => redraw()) ?? null
  applyLightingModel()

  /**
   * The lava's glow on the shore: by height over the lava sea, and with the #685 trial's `contact`
   * (bankGround: height over the nearest lava's own level, weight) the larger of that and the same
   * profile by the local height times its weight, never their sum. One source for both: the cracks
   * noise is read once and the pulse applied once (using seam-shifted `pN`, #784). Without `contact`
   * (no banks drawn) the graph is the shipped one; with the trial off the weight is 0 and the value
   * is the shipped one. Both are gated and scaled by `glow` as before: banks have sources only on
   * volcanic worlds, which always have their crater lake (lava.ts lavaPass), so `glow` is 1 wherever
   * the contact can act.
   */
  const makeShoreGlow = (contact: GroundNode | null) => Fn(() => {
    const out = float(0).toVar()
    const h = aboveSea.toVar()
    const hl = contact ? contact.x.toVar() : null
    const local = contact ? contact.y.greaterThan(0.001).and(hl!.lessThan(3.0)).toVar() : null
    If(glow.greaterThan(0.001).and(local ? h.lessThan(3.0).or(local) : h.lessThan(3.0)), () => {
      const cracks = float(0).toVar()
      const nearBank = local?.and(hl!.lessThan(1.2))
      const nearCracks = biomeFire ? nearBank : nearBank ? h.lessThan(1.2).or(nearBank) : h.lessThan(1.2)
      if (nearCracks) If(nearCracks, () => {
        cracks.assign(hermite(mx_noise_float(vec3(pN.x.mul(0.55), pN.z.mul(0.55), time.mul(0.15))).mul(0.5).add(0.5), 0.62, 1 / 0.23))
      })
      const profile = (x: GroundNode) => {
        const shoreS = invHermite(x, -1.5, 1 / 4.5).toVar()
        return shoreS.mul(shoreS).mul(0.55).add(invHermite(x, -0.2, 1 / 1.4).mul(cracks).mul(1.4))
      }
      // A low beach can stay within a metre of the sea for a long way.
      // Match the molten contact at zero, then let the dry plates show.
      const beach = biomeFire
        ? invHermite(h.mul(mid.mul(.9).add(1).clamp(.5, 1.5)), 0, 1 / .115).mul(0.3018)
        : profile(h)
      const level: GroundNode = local
        ? max(select(h.lessThan(3.0), beach, float(0)), select(local, profile(hl!).mul(float(contact!.y)), float(0)))
        : beach
      out.assign(level.mul(sin(time.mul(0.9).add(pN.x.mul(0.13)).add(pN.z.mul(0.11))).mul(0.12).add(0.95)))
    })
    return out
  })()
  const shoreGlow = makeShoreGlow(null)

  // Skip crater lava-lake distance sqrt and facing dot on all water, ice, and dry worlds (glow == 0),
  // and pre-reject volcanic pixels outside the 2.6 * radius glow reach by squared distance.
  const lakeGlow = Fn(() => {
    const out = float(0).toVar()
    If(glow.greaterThan(0.001).and(lake.z.greaterThan(0.5)), () => {
      const toLake = vec2(lake.x.sub(p.x), lake.y.sub(p.z)).toVar()
      const d2 = toLake.dot(toLake).toVar()
      const maxR = lake.z.mul(2.6).toVar()
      If(d2.lessThan(maxR.mul(maxR)), () => {
        const invLakeDist = inverseSqrt(max(d2, 1e-6)).toVar()
        const lakeDist = d2.mul(invLakeDist)
        const facing = vec2(surfaceNormal.x, surfaceNormal.z).dot(toLake).mul(invLakeDist).max(0)
        const reach = invHermite(lakeDist, lake.z.mul(0.9), uLakeInvReach)
        const rise = invHermite(p.y, lake.w.add(4), 1 / 91).mul(hermite(p.y, lake.w.sub(6), 1 / 7))
        out.assign(reach.mul(rise).mul(facing.mul(0.85).add(0.15)).mul(0.55))
      })
    })
    return out
  })()

  let curRift: GroundNode = vec4(0, 0, 0, 1)
  // The night glow follows each place's own night (sky.orbitalTerminator): the camera's with it off.
  // Skip daylightAt + mix on >99.99% of terrain pixels without Alpine kerb markers.
  const makeKerbMarkerEmissive = (aux: GroundNode, curZone: GroundNode) => Fn(() => {
    const out = vec3(0).toVar()
    const m = aux.z.toVar()
    If(m.greaterThan(0.001), () => {
      out.assign(mix(vec3(1.0, 0.56, 0.16), vec3(0.4, 0.78, 1.0), curZone).mul(m).mul(float(1).sub(daylightAt(positionWorld, sunDaylight))).mul(0.22))
    })
    return out
  })()
  let curKerbMarkerEmissive: GroundNode = vec3(0)
  material.userData.ownNightMinimum = true
  // Expose the unperturbed geometric normal so grazing vehicle headlights blend cleanly without
  // screen-space bump-normal zebra/diffractive streaks (#1278).
  ;(material as unknown as { headlightBaseNormal?: GroundNode }).headlightBaseNormal = baseHeadlightNormal
  const caveGroundMinimum = Fn(() => {
    const out = vec3(0).toVar()
    // Inside a cave the cave's minimum; in the open at night the open ground's, which is kept above it so
    // a cave always reads darker than outside (#715). Both are on-screen values held through the grade.
    const within = caveInside(caveAccessAt(positionWorld)).toVar()
    const { form, floor: openFloor } = outdoorMinimum(normalView)
    out.assign(mix(openFloor, caveMinimumRadiance.mul(form), within))
    return out
  })()
  // `contact`: the #685 trial contact from the banks (bankGround), (height, weight, gloss), while they are drawn.
  const buildBaseEmissive = (withLava = biomeLava, withSeam = biomeSeam, withSnow = biomeSnow, withRouteLook = biomeRouteLook, withDecking = includeDecking, withKalraith = biomeKalraith, contact: GroundNode | null = null): GroundNode => {
    let em: GroundNode = withRouteLook && withDecking ? curKerbMarkerEmissive : vec3(0)
    if (includeBasalt) {
      // A little caldera light on the exposed kerb tops. Reserve hot amber for the incisions.
      const face = curLookPat.z.mul(float(1).sub(curLookPat.y.mul(0.42)))
      const rim = curLookPat.w.mul(curLookPat.x.mul(0.8).add(0.7))
      const scattered = vec3(0.019, 0.021, 0.025).mul(curLookPat.x).mul(float(1).sub(curLookAux.w))
      em = vec3(0.031, 0.016, 0.011).mul(rim).add(scattered).mul(face)
        .add(vec3(0.37, 0.078, 0.009).mul(curLookAux.z))
    }
    if (withLava) em = em.add(vec3(1.0, 0.2, 0.02).mul((contact ? makeShoreGlow(contact) : shoreGlow).add(lakeGlow)).mul(glow))
    if (withKalraith || withSeam) em = em.add(curRift.xyz)
    if (withSnow) {
      const snowSky = biomeGranitic ? vec3(0.027, 0.031, 0.036) : vec3(0.055 * 0.45, 0.125 * 0.45, 0.25 * 0.45)
      em = em.add(snowSky.mul(curSnowShadowAmt))
    }
    // Cave floors never go fully black either (#715): where the terrain's own ground runs inside a cave,
    // the same faint cool minimum as the cave rock, scaled by neither the night level, the depth nor the
    // ground's colour, and nothing in open air.
    em = em.add(caveGroundMinimum)
    return em
  }

  const makeSpark = (curSnow: GroundNode, curRock: GroundNode, pavedNode: GroundNode) => Fn(() => {
    const s = float(0).toVar()
    const dCam = camDist.toVar()
    // Guard loose-surface mask, grain footprint, smoothstep, floor, and 3D Simplex noise to close resolved pixels.
    If(uResponse.greaterThan(0.001).and(dCam.lessThan(35)), () => {
      const footSq = worldFootprintSq.toVar()
      If(footSq.lessThan((0.75 / 45) * (0.75 / 45)), () => {
        const lse = max(curSnow, accentMode.z.mul(float(1).sub(cliff)).mul(float(1).sub(curRock))).mul(float(1).sub(pavedNode)).toVar()
        If(lse.greaterThan(0.001), () => {
          const grainVisibility = invHermite(footSq.sqrt().mul(45), 0.25, 2)
          const distVis = invHermite(dCam, 6, 1 / 29)
          const amount = lse.mul(grainVisibility).mul(distVis).mul(uResponse).toVar()
          If(amount.greaterThan(0.001), () => {
            // One round point to a lit column of ground 22 mm wide (#1430). A column and not a cube, which a slope
            // cuts at a corner and leaves a sliver of.
            const at = pN.xz.mul(45).toVar(), cell = at.floor().toVar()
            const sn = mx_noise_float(vec3(cell.x, 0, cell.y).mul(0.731).add(0.37)).toVar()
            If(sn.greaterThan(0.42), () => {
              // A grain of 3 mm, never much under a pixel: it grows with the pixel, and fills its column by
              // the distance where the glitter fades out. Its place in the column is its own.
              const foot = footSq.sqrt().mul(45).toVar()
              const radius = foot.mul(foot.mul(2.4).add(0.6)).max(0.14).toVar()
              const place = cell.mul(0.7549).add(cell.yx.mul(0.5698)).fract().sub(0.5).mul(float(1).sub(radius.mul(2)).max(0))
              // Along the ground, so it is round on a slope too.
              const d = at.sub(cell).sub(0.5).sub(place).toVar()
              const rise = d.dot(surfaceNormal.xz).div(surfaceNormal.y.max(0.2)).toVar()
              const inside = radius.sub(d.dot(d).add(rise.mul(rise)).sqrt()).div(foot).add(0.5).clamp(0, 1)
              // What it lost in size it gets back in strength, but never past 0.4: a grain smoother than that sends
              // the sun past the eye, and its middle goes darker than its rim.
              s.assign(hermite(sn, 0.42, 12.5).mul(amount).div(radius.mul(radius).mul(Math.PI).min(1)).min(0.4).mul(inside))
            })
          })
        })
      })
    })
    return s
  })().toVar()
  let curSpark: GroundNode = makeSpark(base.snow, base.rockAmount, curRoadPad.paved)

  /**
   * Specular anti-aliasing (macroRelief.ts widenedRoughness): the roughness widened by what one
   * pixel spans of the finished shading normal. Passing the shared `shadedNormal` node avoids
   * Three.js r187 evaluating `buildNormal()` twice (once for Roughness and again for Normal).
   * A glint (`sharp`) is meant to be a point and is left alone. With the preview off the
   * roughness passes through untouched.
   */
  const steadyHighlight = (roughness: GroundNode, shadedNormal: GroundNode, sharp?: GroundNode): GroundNode => Fn((_: unknown[], builder: GroundNode) => {
    const n = shadedNormal.toVar()
    const nx = n.dFdx().toVar(), ny = n.dFdy().toVar()
    if (useShaderF16(builder)) {
      enableF16(builder)
      const sharpMask = sharp ? float(1).sub(sharp.clamp(0, 1)) : float(1)
      return steadyHighlightF16({ r: roughness, nx, ny, sharpMask, farOn: uFarRelief })
    }
    let kernel: GroundNode = nx.dot(nx).add(ny.dot(ny)).mul(SPECULAR_AA_GAIN).min(SPECULAR_AA_CAP)
    if (sharp) kernel = kernel.mul(float(1).sub(sharp.clamp(0, 1)))
    const r = float(roughness).toVar()
    const alpha = r.mul(r)
    return select(uFarRelief.greaterThan(0.5), alpha.mul(alpha).add(kernel).sqrt().sqrt().min(1), r)
  })()
  const buildRoughness = (shadedNormal: GroundNode, withGeo = geologyOn, withRouteLook = biomeRouteLook, withGlint = biomeSnow || biomeSparkle, withMars = biomeMars, withLava = biomeLava, withSnow = biomeSnow, withTrack = biomeTrack, withWetShore = biomeWetShore, withGeoTier2 = geoTier2, withKalraith = biomeKalraith, withBadlands = biomeBadlands) => {
    const basalt = includeBasalt
    const { rut, guideChannel, paved, legacyPaved } = curRoadPad
    const curRock = base.rockAmount
    const curSnow = withSnow ? base.snow : float(0)
    const grainMix: GroundNode = curCloseGrain.y
    const glacial = curGlacial
    // A lit ice facet is glossier, so the sun's highlight on it turns with the view (#756).
    const drift = curDrift
    const snowIndent = curSnowIndent
    const snowDeform = curSnowDeform
    const withGlacial = (r: GroundNode) => {
      const ground = glacial
        ? mix(mix(mix(r, glacial.rockRoughness, glacial.rockCoverage), float(glacial.snowRoughness), glacial.held),
          glacial.iceRoughness, glacial.ice)
        : r
      const crust = drift ? mix(ground, drift.w, drift.z) : ground
      const packed = snowIndent ? mix(crust, float(0.52), snowIndent.z.mul(0.25)) : crust
      const deformed = snowDeform
        ? mix(mix(packed, float(0.56), snowDeform.compression.mul(0.55)), float(0.20), snowDeform.crust.mul(0.78))
        : packed
      return glacial ? mix(deformed, float(0.2), glacial.facet) : deformed
    }
    const withIce = (r: GroundNode) => biomeAscent
      ? mix(r, float(0.34), base.ascentIce.mul(curSnow).mul(float(1).sub(paved)))
      : r
    // Bare Sierra granite is matte (#762), with small glacier-polished patches that break up
    // the sun's highlight. Reuses the 11 m noise; no new taps.
    const granite = curAscentGranite
    const pbrAlpine = curPbrAlpine
    const withAscentIce = (r: GroundNode) => pbrAlpine
      ? mix(withIce(r), pbrAlpine.roughness, float(1).sub(paved).mul(float(1).sub(curSnow)).clamp(0, 1))
      : biomeGranitic && granite
        ? mix(max(withIce(r), mix(withIce(r), float(0.93), vec4(granite).w)), float(0.7),
            smoothstep(0.55, 0.75, mid).mul(vec4(granite).w).mul(float(1).sub(curSnow)).mul(0.5))
        : withIce(r)
    // Wet ground is glossy: a sheen by the ground's noise where the band is wet, the same roughness elsewhere.
    // #762 lake lane: on the Sierra lake's natural bank the full sheen read as plastic up close (phone
    // lake frames, 23 to 29 degree banks). There it is at most half strength and gone on banks steeper
    // than about 25 degrees, so the band reads as damp soil and stone (about 0.55 at its wettest).
    const sheenWet = biomeGranitic
      ? shoreWet.mul(float(1).sub(smoothstep(0.04, 0.1, float(1).sub(vec3(surfaceNormal).y)))).mul(0.5).toVar()
      : shoreWet
    const wetted = (r: GroundNode): GroundNode => withWetShore ? wetGroundRoughness(r, mid, sheenWet) : r
    // Volcanic glass: narrow polished bands catch grazing light. Tracks and pads are left alone. It goes in ahead of
    // `steadyHighlight`: taken off afterwards it undid that guard on every ledge a pixel wide, which then mirrored the
    // sky as a row of white dots (#898).
    // A cave's lip turns in smoothly: at full polish the sun drew one long white streak along it (#1383), and from the side
    // it stood as a pale plate that mirrored the sky (#1364).
    const glassPolish: GroundNode = clipmap && (biomeKalraith || biomeSeam) ? curKalraithObs.mul(mix(float(0.12), float(1), clipmap.open)).toVar() : curKalraithObs
    const withGlass = (r: GroundNode): GroundNode => {
      if (!biomeKalraith && !biomeSeam) return r
      const polish = glassPolish.mul(float(1).sub(max(curRoadPad.paved, max(curRoadPad.padMask, curRoadPad.padShoulder))))
      // Inside a fissure's dark lip the glass is rough: a polished lip mirrored the noon sky as white bevels (#898).
      const cut = curRift.w.sub(1).mul(select(curRift.w.lessThan(1), 2, 0.33)).add(biomeSeam ? 0.41 : 0.13)
      return float(r).sub(polish.mul(cut)).max(0.11)
    }
    if (!rich) {
      const plain = withTrack
        ? max(float(0.78), float(0.97).sub(cliff.mul(0.1)))
        : max(float(0.78), float(0.97).sub(cliff.mul(0.1)).sub(paved.mul(0.16)))
      const basePlain = withKalraith ? plain.sub(gloss).sub(glassPolish.mul(KALRAITH_OBSIDIAN_GLOSS * 0.75)).max(0.14) : plain.sub(gloss)
      return steadyHighlight(withGlacial(wetted(withAscentIce(withGlass(basePlain)))), shadedNormal)
    }
    const shoreGloss = withLava ? invHermite(aboveSea, 1, 1 / 11).mul(glow).mul(0.12) : float(0)
    const roughPair = (Fn((_: unknown[], builder: GroundNode) => {
      if (useShaderF16(builder)) {
        enableF16(builder)
        return terrainRoughnessCoreF16({
          cliffIn: cliff, pavedIn: paved, trackIn: float(withTrack ? 1 : 0), curRockIn: curRock,
          curSnowIn: curSnow, shoreGlossIn: shoreGloss,
        })
      }
      const pl = withTrack
        ? max(float(0.78), float(0.97).sub(cliff.mul(0.1)))
        : max(float(0.78), float(0.97).sub(cliff.mul(0.1)).sub(paved.mul(0.16)))
      let zn: GroundNode = withLava ? mix(float(0.9), float(0.52), curRock).sub(shoreGloss) : mix(float(0.9), float(0.52), curRock)
      zn = mix(zn, float(0.8), cliff.mul(float(1).sub(curRock)))
      if (withSnow) zn = mix(zn, float(0.42), curSnow.mul(float(1).sub(paved)))
      return vec2(pl, zn)
    })() as GroundNode).toVar()
    const plain = roughPair.x
    // Guard road roughness shaping behind paved > 0.001 so ~92% of off-road terrain skips it.
    const baseZoned = roughPair.y
    const zoned = Fn(() => {
      const z = baseZoned.toVar()
      const pAmt = (withRouteLook ? legacyPaved : paved).toVar()
      If(pAmt.greaterThan(0.001), () => {
        const roadBaseRough = float(0.74).add(roadProfile.z)
        const rutPolish = (withTrack ? rut : guideChannel).mul(0.14)
        const roadRough = max(float(0.34), roadBaseRough.sub(rutPolish).add(shoulderBevelNode().mul(0.14)))
        z.assign(mix(z, roadRough, pAmt))
      })
      if (withRouteLook) {
        If(uLookOn.greaterThan(0.5), () => {
          const patZ = curLookPat.z.toVar()
          const auxY = curLookAux.y.toVar()
          If(patZ.add(auxY).greaterThan(0.001), () => {
            const ps = basalt ? float(1) : patternStrength.toVar()
            z.assign(mix(z, mix(float(0.88), curLookAux.x, ps), patZ))
            z.assign(mix(z, float(0.42), auxY.mul(ps)))
          })
        })
      }
      return z
    })()
    const shipped = (withGlint ? mix(mix(plain, zoned, uResponse), float(0.1), curSpark) : mix(plain, zoned, uResponse)).sub(gloss).max(0.08)
    const glintNode = withGlint
      ? (glacial ? curSpark.mul(float(1).sub(glacial.ice)) : curSpark)
      : undefined
    const applyMarsRoughness = (rNode: GroundNode): GroundNode => {
      if (!withMars && !withKalraith && !withBadlands) return rNode
      return Fn(() => {
        const r = float(rNode).toVar()
        if (withMars) {
          const ms = curMarsSignal.toVar()
          If(uMarsRealism.greaterThan(0.5), () => {
            const notRoad = float(1).sub(paved).mul(float(1).sub(curSnow))
            r.assign(mix(r, marsRockRoughness(ms, mid, fine, marsSurface.y), notRoad))
          })
        }
        if (withKalraith) {
          // Volcanic glass sheen strictly in Kalraith's obsidian provinces: steep sheared obsidian
          // cliff facets polish glossier than flat ash-dusted obsidian plains, and crushed obsidian
          // road gravel carries subtle worn-glass sheen while Martian rust stays matte (#690).
          const obs = glassPolish.toVar()
          If(obs.greaterThan(0.005), () => {
            const notRoad = float(1).sub(paved)
            const offRoadGloss = float(0.78).add(cliff.mul(0.52)).mul(notRoad)
            const roadGloss = paved.mul(0.5)
            const facetGloss = float(KALRAITH_OBSIDIAN_GLOSS).mul(offRoadGloss.add(roadGloss))
            r.assign(r.sub(obs.mul(facetGloss)).max(0.11))
          })
        }
        if (withBadlands) {
          // Sunlit salt crust glaze on alkali flats and firmer dark basalt caprock facets (#690).
          const bp = curBadlandsProv.toVar()
          const notRoad = float(1).sub(paved)
          const saltW = bp.y.mul(float(1).sub(cliff.mul(0.85))).mul(notRoad)
          const basaltW = bp.z.mul(max(cliff, curRock).mul(0.75).add(0.18)).mul(notRoad)
          r.assign(mix(r, float(BADLANDS_ALKALI_ROUGHNESS), saltW.mul(0.75)))
          r.assign(mix(r, float(BADLANDS_BASALT_ROUGHNESS), basaltW.clamp(0, 0.85)))
        }
        return r
      })()
    }
    const desertSand = curDesertAeolian
    const withDesertSand = (r: GroundNode): GroundNode => desertSand ? applyAeolianSandRoughness(r, desertSand, glintNode) : r
    // A crack at a fault is rough and holds no highlight: polished rock would mirror the sky from inside it (#898).
    const crack = crackDark()
    const withCrack = (r: GroundNode): GroundNode => crack ? mix(r, float(1), crack) : r
    if (!withGeo) return steadyHighlight(withDesertSand(withGlacial(wetted(withAscentIce(withCrack(withGlass(applyMarsRoughness(shipped))))))), shadedNormal, glintNode)
    // Cliff geology (issue 448): rock takes its beds' roughness, and close ground its grain's.
    const withGeology = Fn((_: unknown[], builder: GroundNode) => {
      const out = float(shipped).toVar()
      const useF16 = useShaderF16(builder)
      if (useF16) enableF16(builder)
      If(uGeology.greaterThan(0.5), () => {
        if (withGeoTier2) {
          If(uGeology.greaterThan(1.5), () => {
            let grainStep = grainMix.mul(GRAIN_ROUGHNESS * 0.5).mul(float(1).sub(paved))
            if (withGlint) grainStep = grainStep.mul(float(1).sub(curSpark.clamp(0, 1)))
            out.addAssign(grainStep)
          })
        }
        const share = float(curGeo.share).toVar()
        If(share.greaterThan(0.002), () => {
          // Hard beds a little polished, partings and dust rough, patina glossier, the grain breaking it up.
          const mark = vec4(curGeo.mark).toVar()
          if (useF16) {
            out.assign(terrainGeoRockRoughF16({
              outIn: out, grainMixIn: grainMix, shareIn: share, bedWIn: mark.x,
              markZIn: mark.z, markWIn: mark.w, bigIn: big, fineIn: fine, glossIn: gloss,
            }))
          } else {
            const patina = hermite(big.add(fine.mul(0.25)), 0.1, 1 / 0.45)
            const rock: GroundNode = float(0.86).sub(mark.x.mul(0.14)).sub(patina.mul(0.14)).add(mark.z.mul(0.1)).add(mark.w.mul(0.1)).add(grainMix.mul(GRAIN_ROUGHNESS * 0.5)).clamp(ROUGHNESS_MIN, ROUGHNESS_MAX)
            out.assign(mix(out, rock.sub(gloss), share))
          }
        })
        out.assign(out.clamp(0.08, 1))
      })
      return out
    })()
    return steadyHighlight(withDesertSand(withGlacial(wetted(withAscentIce(withCrack(withGlass(applyMarsRoughness(withGeology))))))), shadedNormal, glintNode)
  }

  const buildNormal = (richSurface: boolean, withGeo = geologyOn, withRouteLook = biomeRouteLook, withSparkle = biomeSparkle, withGlint = biomeSnow || biomeSparkle, withMars = biomeMars, withTrack = biomeTrack, isLeanMobile = leanMobile) => {
    const basalt = includeBasalt
    const { padMask, padSeam, made, rut, guideChannel, paved, slabJoint, ribWave } = curRoadPad
    const glacial = curGlacial
    const drift = curDrift
    const snowIndent = curSnowIndent
    const snowDeform = curSnowDeform
    const desertSand = curDesertAeolian
    const ascentStone = curAscentGranite
    const pbrAlpine = curPbrAlpine
    return Fn(() => {
    // Fire also needs both octaves outside the relief branch for the ash.
    // The grain already guards its own range and detail level.
    if (biomeFire) curCloseGrain.toStack()
    const dist = camDist.toVar()
    const height = float(0).toVar()
    if (!pbrAlpine) If(dist.lessThan(220), () => {
      const fade = invHermite(dist, 40, 1 / 180)
      // Damp natural macro lumpiness on made composite roads and staging pads so they read smooth and graded.
      const smoothRoadMask = (withTrack ? padMask.mul(0.35) : max(made, padMask.mul(0.95))).mul(roadFade)
      const lumpScale = withRouteLook ? float(1).sub(smoothRoadMask.mul(0.72).mul(uLookSmooth)) : float(1).sub(smoothRoadMask.mul(0.72))
      height.assign(mid.mul(0.5).mul(lumpScale).add(fine.mul(0.1).mul(resolved(0.7))).mul(fade))
    })
    if (richSurface && !pbrAlpine) {
      const mid10 = mid.toVar()
      const pavedLocal = paved.toVar()
      If(dist.lessThan(60).and(uDetail.greaterThan(0)), () => {
        // Nest monotonic resolution octaves (3.1 < 8.7 < 23/m) so pixels past ~30 m skip
        // 8.7/m & 23/m smoothsteps + noises and past ~12 m skip 23/m noise.
        // The three octaves are worked out once for the pixel (closeGrain above) and shared with colour and roughness.
        const close = curCloseGrain.x.toVar()
        const ripple = float(0).toVar()
        if (withSparkle) {
          const curRock = base.rockAmount
          const sandy = accentMode.z.mul(float(1).sub(cliff)).mul(float(1).sub(curRock)).mul(float(1).sub(pavedLocal)).toVar()
          // On Desert with #1430 aeolian craft active, analytical asymmetric ripples replace the legacy sine+noise ripple.
          const legacyRippleMask = desertSand ? sandy.mul(float(1).sub(uSandCraft)) : sandy
          If(legacyRippleMask.greaterThan(0.001), () => {
            // Skip sand ripple sin() + 3D Simplex noise once ripples fall below pixel resolution (~22-60 m).
            const r2 = resolved(2).toVar()
            If(r2.greaterThan(0.001), () => {
              ripple.assign(sin(pN.x.mul(9.2).add(pN.z.mul(7.6)).add(mid10.mul(14)).add(mx_noise_float(pN.mul(0.35)).mul(5))).mul(0.007).mul(legacyRippleMask).mul(r2))
            })
          })
        }
        // Subtle road track grooves, expansion seams, and cleat impressions in surface normal;
        // skipped on >90% of off-road terrain pixels and on Alpine causeway/decking looks.
        const roadMicro = float(0).toVar()
        If(pavedLocal.greaterThan(0.001).and(uLegacyDetail.greaterThan(0.001)), () => {
          if (!withTrack) {
            roadMicro.assign(
              ribWave.sub(0.5).mul(0.032).mul(guideChannel).mul(roadProfile.y).mul(resolved(2.0))
                .sub(slabJoint.mul(0.045).mul(resolved(1.2)))
                .sub(padSeam.mul(0.035).mul(resolved(1.2)))
                .mul(pavedLocal).mul(uLegacyDetail),
            )
          } else {
            roadMicro.assign(
              ribWave.sub(0.5).mul(0.032).mul(rut).mul(roadProfile.w).mul(resolved(2.0))
                .sub(rut.mul(0.09).mul(resolved(0.9)))
                .mul(pavedLocal).mul(uLegacyDetail),
            )
          }
        })
        if (withRouteLook) {
          // Guard Alpine road-look normal recess behind uLookOn > 0.5 and curLookPat.y > 0.001 so non-look
          // biomes and all off-road Alpine pixels skip lookRecess and resolved(1.2) completely.
          If(uLookOn.greaterThan(0.5).and(curLookPat.y.greaterThan(0.001)), () => {
            if (basalt) {
              roadMicro.subAssign(curLookPat.y.mul(curLookPat.z).mul(0.004).mul(resolved(0.18)))
            } else {
              const lookRecess = curLookPat.y.mul(mix(curLookPat.z, float(-1.6), step(2.5, uLook))).mul(float(1).sub(curLookAux.y))
              roadMicro.subAssign(lookRecess.mul(patternStrength).mul(0.05).mul(resolved(1.2)))
            }
          })
        }
        const closeFade = invHermite(dist, 6, 1 / 54)
        height.addAssign((withSparkle ? close.add(ripple).add(roadMicro) : close.add(roadMicro)).mul(closeFade).mul(uDetail))
      })
    }
    // Granite height supplies the relief on these faces. Keep the original
    // normal bands in the uncovered surface, with a gradual handoff at its edges.
    if (!pbrAlpine) {
    const legacyCliff = ascentStone ? cliff.mul(float(1).sub(ascentStone.w)) : cliff
    const cliffAmount = legacyCliff.mul(uCliffRelief).toVar()
    const bigN = big.toVar()
    const midN = mid.toVar()
    // Bed breakup: metres the rock stands proud here, from its own beds, in place of the two even waves of height below.
    // A block's face is a gentler shape than a bed's edge, so it is drawn stronger.
    const proud: GroundNode | null = curWide ? float(curWide.y).mul(bedBlocks ? 1.8 : 1).toVar() : null
    If(cliffAmount.greaterThan(0.01).and(dist.lessThan(380)), () => {
      // Nest monotonic cliff resolution octaves (0.5 < 0.68 < 1.8/m) so far cliffs skip cliffFade, sin(), and both noises.
      const rStrat = resolved(0.5).toVar()
      If(rStrat.greaterThan(0.001), () => {
        const cliffFade = invHermite(dist, 60, 1 / 320)
        const bandRate = biomeAlpine ? mix(0.95, 0.61, granite) : float(0.95)
        const beds: GroundNode = proud ? proud.mul(0.9) : sin(p.y.mul(bandRate).add(bigN.mul(5.5)).add(midN.mul(2.2))).mul(0.28).mul(rStrat)
        const cliffH = beds.toVar()
        if (biomeAlpine) If(granite.greaterThan(0.5), () => { cliffH.mulAssign(graniteStructure().x.mul(0.76)) })
        const rCrag = resolved(0.68).toVar()
        If(rCrag.greaterThan(0.001), () => {
          cliffH.addAssign(mx_noise_float(vec3(pN.x.mul(0.32), p.y.mul(0.68), pN.z.mul(0.32)).add(19), undefined, glassWorld).mul(0.32).mul(rCrag))
          if (!isLeanMobile) {
            const rGrit = resolved(1.8).toVar()
            If(rGrit.greaterThan(0.001), () => {
              cliffH.addAssign(mx_noise_float(pN.mul(1.8).add(43)).mul(0.08).mul(rGrit))
            })
          }
        })
        height.addAssign(cliffH.mul(cliffAmount).mul(cliffFade).mul(2.4))
      })
    })
    // Far relief (issue 431, macroRelief.ts): past the reach of the grain above, steep rock keeps its
    // ledges and crags out to MACRO_TO, from the two slow fields the colour already computed. It fades in
    // as the close relief fades out, with the rock mask (so level ground and roads stay clean), and each
    // part leaves before it is finer than a pixel.
    If(uFarRelief.greaterThan(0.5).and(dist.greaterThan(MACRO_FROM)).and(dist.lessThan(MACRO_TO)).and(cliffAmount.greaterThan(0.01)), () => {
      const share = hermite(dist, MACRO_FROM, 1 / (MACRO_FULL - MACRO_FROM)).mul(invHermite(dist, MACRO_FADE, 1 / (MACRO_TO - MACRO_FADE)))
      const bandRate = biomeAlpine ? mix(STRATA_RATE, STRATA_RATE * 0.67, granite) : float(STRATA_RATE)
      const strata: GroundNode = proud ?? sin(p.y.mul(bandRate).add(bigN.mul(STRATA_BIG)).add(midN.mul(STRATA_MID))).abs().mul(STRATA_HEIGHT).mul(resolved(STRATA_FREQUENCY))
      const crags = midN.mul(CRAG_HEIGHT).add(bigN.mul(BUTTRESS_HEIGHT)).mul(resolved(CRAG_FREQUENCY))
      const layers = strata.toVar()
      if (biomeAlpine) If(granite.greaterThan(0.5), () => { layers.mulAssign(graniteStructure().x.mul(0.90)) })
      height.addAssign(layers.add(crags).mul(cliffAmount).mul(float(1).sub(paved)).mul(share).mul(MACRO_GAIN))
    })
    }
    if (withMars) {
      const ms = curMarsSignal.toVar()
      If(uMarsRealism.greaterThan(0.5), () => {
        // Sharp-crested wind ripples and megaripples (pre-antialiased in marsSignal.x).
        height.addAssign(ms.x)
        if (withRouteLook) {
          const groove = curLookPat.w.mul(curLookPat.z).mul(invHermite(roadDist, 1.6, 1 / 0.6))
          height.subAssign(groove.mul(0.025).mul(resolved(1.8)).mul(uDetail))
        }
        // Stepped sedimentary terrace ledges, vertical joints, and close-up fractured sandstone relief.
        const wallRock = exposedWall(max(cliff, marsSurface.y))
        marsWallRelief(height, wallRock, dist, { p: marsBedPoint, pN, big, mid, fine, ms, worldFoot, resolved }, marsSurface.z)
      })
    }
    // Cliff geology's ledges (issue 448) tilt the light at their own strength, apart from the grain's: a bed's
    // nose is real metres of relief. Combine uniform-scaled heights before dFdx/dFdy (linearity) to halve derivatives.
    // On Mars with marsRealism active, marsWallRelief supplies smooth C-infinity stepped strata relief without
    // fract() derivative spikes on overhang bevels or horizontal cliff striping on tilted fallen slabs.
    const bedRelief = withMars ? uGeologyRelief.mul(float(1).sub(uMarsRealism.clamp(0, 1)))
      : glacial ? uGeologyRelief.mul(0.8) : uGeologyRelief
    const glassFault = withGeo && glassWorld() ? curBlock : null
    let terrainHeight: GroundNode = withGeo && !glassFault ? height.mul(uRelief).add(curGeo.ledge.mul(bedRelief)) : height.mul(uRelief)
    // Not on volcanic glass (#1545): the dent's near wall lies outside the crack's own darkness, and as tilted glass it
    // lit up in pale blue faces along the crack. Without the dent the crack is as dark and reads as deep.
    if (withGeo && curBed && !bedBlocks && !glassWorld()) {
      const deep = invHermite(worldFoot, FAULT_CRACK.deepFrom, 1 / (FAULT_CRACK.deepGone - FAULT_CRACK.deepFrom)).mul(FAULT_CRACK.deep)
      terrainHeight = terrainHeight.sub(crackOpen().mul(deep).mul(terrainCliff).mul(bedRelief))
    }
    if (ascentStone) terrainHeight = terrainHeight.add(ascentStone.z.mul(uCliffRelief).mul(uRelief))
    // Ledge steps and joint grooves on exposed Sierra granite (#762).
    if (ascentStone && curGraniteFace) {
      terrainHeight = terrainHeight.add(float(curGraniteFace.w).mul(ascentStone.w).mul(uCliffRelief).mul(uRelief))
    }
    const bareOfIce = glacial ? float(1).sub(glacial.ice.mul(0.87)).sub(glacial.snow.mul(0.8)) : null
    const totalH = (bareOfIce ? terrainHeight.mul(bareOfIce).add(glacial!.relief) : terrainHeight).toVar()
    const dH = vec2(totalH.dFdx(), totalH.dFdy()).toVar()
    if (withGeo && clipmap && !glassFault) {
      // On open land bare rock comes in over metres of slope. At the foot of a mouth's wall the rock turns from floor to wall within
      // a hand, a whole ledge rose with it, and its flank faced the ground: a dark line ran along every wall (#1842). On a
      // cave's lip a ledge tilts the light by its own shape alone, never by how much of it shows.
      const shown = curGeo.ledgeShare.toVar(), ledge = curGeo.ledge, lip = clipmap.native.oneMinus().mul(bedRelief)
      // Taken before the choice: `select` is a branch in the shader, and no derivative may stand in one.
      const ofShare = vec2(shown.dFdx(), shown.dFdy()).toVar(), ofLedge = vec2(ledge.dFdx(), ledge.dFdy()).toVar()
      const come = select(shown.greaterThan(0.02), ofShare.mul(ledge.div(shown.max(0.02))), ofLedge)
      dH.subAssign(come.mul(bareOfIce ? lip.mul(bareOfIce) : lip))
    }
    if (glassFault && !biomeFire) {
      // A fault shifts the beds. Comparing heights across that jump tilts the glass
      // into bright dots, even across molten rock (#1545). Fade the slope after
      // differentiation so the edge of the fade cannot make another ledge.
      const distance = glassFault.z.abs().mul(uBedSeam.y).sub(worldFoot)
      const resolved = smoothstep(BED_BREAK.crack, 2 * BED_BREAK.crack, distance)
      const ledge = curGeo.ledge
      dH.addAssign(vec2(ledge.dFdx(), ledge.dFdy()).mul(bedRelief).mul(resolved))
    }
    const sx = positionView.dFdx().toVar()
    const sy = positionView.dFdy().toVar()
    const n = (surfaceViewNormal ?? normalView).toVar()
    const out = vec3(0, 1, 0).toVar()
    out.assign(n)
    // Derivatives run unconditionally for uniform 2x2 quad evaluation; skip Mikkelsen cross/normalize on flat/distant ground.
    if (!pbrAlpine) If(dH.x.abs().add(dH.y.abs()).greaterThan(1e-6), () => {
      const r1 = sy.cross(n).toVar()
      const r2 = n.cross(sx)
      const det = sx.dot(r1).toVar()
      // On Mars overhangs and rock silhouettes, a 2x2 quad straddling a sharp lip or depth jump has
      // tiny |det| or huge |dH| relative to sx/sy; damping bump perturbation on that 1-pixel quad
      // eliminates bright white glints and pale vertical edge fringes without softening rock faces.
      const quadClean = withMars
        ? smoothstep(0.08, 0.36, det.abs().div(max(sx.dot(sx), sy.dot(sy)).max(1e-8)))
            .mul(float(1).sub(smoothstep(0.45, 1.2, max(dH.x.abs(), dH.y.abs()).div(max(sx.length(), sy.length()).max(1e-4)))))
        : float(1)
      const grad = det.sign().mul(r1.mul(dH.x).add(r2.mul(dH.y))).mul(quadClean)
      out.assign(det.abs().mul(n).sub(grad).normalize())
    })
    if (pbrAlpine) {
      const naturalN = float(1).sub(max(paved, padMask)).clamp(0, 1)
      const snowDamp = biomeSnow ? float(1).sub(base.snow.mul(0.85)) : float(1)
      const nW = vec3(surfaceNormal).normalize().toVar()
      const delta = pbrAlpine.normalDelta.mul(naturalN).mul(snowDamp).mul(uCliffRelief.div(0.35)).toVar()
      const tangent = delta.sub(nW.mul(nW.dot(delta)))
      out.assign(out.add(cameraViewMatrix.mul(vec4(tangent, 0)).xyz.mul(0.55)).normalize())
    }
    // Close granite grain (#762): the analytic gradient of a smooth height on the face's own axes
    // leans the normal against it; no screen derivatives. Scaled by the cliff relief setting.
    if (curGraniteGrain && ascentStone) {
      const gr = vec4(curGraniteGrain)
      const nW = vec3(surfaceNormal).normalize().toVar()
      const sx = nW.x.mul(nW.x), sz = nW.z.mul(nW.z)
      // The grain's across axis: z for faces looking along x, x otherwise (graniteGrain).
      const toZ = select(sx.div(max(sx.add(sz), 0.0001)).greaterThan(0.5), float(1), float(0))
      const acrossDir = vec3(float(1).sub(toZ), 0, toZ)
      const lean = acrossDir.mul(gr.x).add(vec3(0, 1, 0).mul(gr.y))
        .mul(vec4(ascentStone).w).mul(uCliffRelief.div(0.35)).toVar()
      const tangent = lean.sub(nW.mul(nW.dot(lean)))
      out.assign(out.sub(cameraViewMatrix.mul(vec4(tangent, 0)).xyz).normalize())
    }
    if (desertSand) {
      // Exact analytical footprint-filtered aeolian ripple gradient along DESERT_WIND (#1430):
      // bypasses uRelief (0.2) and dFdx/dFdy quad artifacts, fading cleanly to 0 past footprint 1.36.
      const nW = vec3(surfaceNormal).normalize()
      const rippleTilt = vec3(DESERT_WIND[0], 0, DESERT_WIND[1]).mul(desertSand.x.mul(uDetail))
      const rippleTangent = rippleTilt.sub(nW.mul(nW.dot(rippleTilt)))
      out.assign(out.sub(cameraViewMatrix.mul(vec4(rippleTangent, 0)).xyz).normalize())
    }
    if (drift) {
      const tilt = acrossWind.mul(drift.x.mul(drift.z))
      out.assign(out.sub(cameraViewMatrix.mul(vec4(tilt, 0)).xyz).normalize())
    }
    if (snowIndent) {
      const indentTilt = vec3(snowIndent.x, 0, snowIndent.y)
      out.assign(out.sub(cameraViewMatrix.mul(vec4(indentTilt, 0)).xyz).normalize())
    }
    if (snowDeform) {
      const deformTilt = vec3(snowDeform.slopeX, 0, snowDeform.slopeZ)
      out.assign(out.sub(cameraViewMatrix.mul(vec4(deformTilt, 0)).xyz).normalize())
    }
    if (!richSurface || !withGlint) return vec3(out)
    const glint = (glacial ? curSpark.mul(float(1).sub(glacial.ice)) : curSpark).toVar()
    If(glint.greaterThan(0), () => {
      const cellAt = pN.mul(45).floor().mul(0.731).toVar()
      const tilt = vec3(mx_noise_float(cellAt.add(5.1)), mx_noise_float(cellAt.add(11.7)), 0)
      out.assign(out.add(tilt.mul(glint).mul(0.7)).normalize())
    })
    return vec3(out)
  })().toVar()
  }

  let shadedNormal: GroundNode = buildNormal(rich, geologyOn)
  material.normalNode = shadedNormal
  material.roughnessNode = buildRoughness(shadedNormal, geologyOn)
  material.emissiveNode = buildBaseEmissive()
  const applyDdgi = () => {
    if (!biomeDdgi) return
    // Five metres under its hill a cave's mouth has no outdoor light to throw back; its own stone further in has none either.
    const ddgi = sampleDdgiNode(p, drawnNormal, true, clipmap ? float(1).sub(smoothstep(1.5, 5, clipmap.under)) : null).toVar()
    const baseAo = (material.aoNode ?? float(1)) as GroundNode
    material.aoNode = skipInNormalsPrePass(baseAo.mul(ddgi.w), float(1))
    const baseEm = (material.emissiveNode ?? vec3(0)) as GroundNode
    const albedo = vec3(material.colorNode as GroundNode)
    material.emissiveNode = baseEm.add(albedo.mul(ddgi.xyz))
  }
  applyDdgi()
  wrapPrePassOutputs()
  // The lava banks (lavaBanks.ts): laid over the finished colour and roughness, with their light
  // added to the emissive. Only compiled onto lava worlds (`biomeLava`): once a player visits a
  // volcanic world (including the lobby boot world), `banks` latches true, so gating on `biomeLava`
  // keeps non-lava worlds like Alpine KTX2 PBR free of an unused lava-bank texture binding (#796).
  let banks = false
  const applyBank = () => {
    if (biomeKalraith || biomeSeam) {
      material.colorNode = vec3(material.colorNode as GroundNode).mul(curRift.w)
    }
    const crack = crackDark(), hollow: GroundNode = crack ? float(bakedAo).mul(float(1).sub(crack.mul(FAULT_CRACK.shade))) : bakedAo
    // Restore the original graph only when leaving a glazed or a cracked variant.
    let bankReturn: GroundNode | undefined
    let ownAo = crack ? skipInNormalsPrePass(hollow, float(1)) : groundAo
    curFireGlass = float(0)
    curFireNatural = float(0)
    if (biomeFire) {
      // Roots use the depth of weathered material. Only its pockets in
      // hollows collect loose loam. Use the existing 8 and 20 m cavity bake.
      const natural = max(curRoadPad.paved, max(curRoadPad.padMask, curRoadPad.padShoulder)).oneMinus().clamp(0, 1).toVar()
      const pocket = bakedCavity.add(mid.mul(.045)).add(fine.mul(.018))
      const deposit = curKalraithObs.oneMinus().mul(smoothstep(-.035, .085, pocket))
      const damp = big.mul(.64).add(mid.mul(.72)).add(fine.mul(.3)).add(bakedCavity.clamp(0, .35).mul(.55))
      // Keep the grain and eruption history in value. The rust of the
      // photographed scree must not colour a glass plate in open sunlight.
      const baseColour = vec3(material.colorNode as GroundNode).toVar()
      const value = baseColour.dot(vec3(.24, .6, .16)).clamp(0, .12)
      const plane = clipmap?.viewNormal ?? normalView
      const fold = clipmap ? clipmap.fold.mul(clipmap.native).mul(clipmap.open) : float(0)
      // A glass crest can become subpixel long before the grain of a facing slope.
      const foot = smoothFootprint(.012).toVar()
      const slab = firePavement(pN, plane, fine, mid, fold, foot)
      const loam = fireSoil(pN, foot, deposit, slab.crack, damp, curCloseGrain.y)
      const glass = loam.w.oneMinus().mul(natural).toVar()
      const rock = mix(color(0x191816), color(0x2c2a29), smoothstep(0, .10, value)).mul(slab.tone)
      const grain = fine.mul(.24).add(mid.mul(.16)).add(1)
      const crust = mix(rock, loam.xyz, loam.w).mul(grain).mul(curRift.w)
      material.normalNode = mix(vec3(shadedNormal), slab.normal, glass).normalize()
      material.colorNode = mix(baseColour, crust, natural)
      // A partially covered edge scatters the glint before the normal
      // turns into the soil. Keep the polished bevel on exposed cuts.
      const contact = glass.mul(loam.w).toVar()
      material.roughnessNode = mix(float(material.roughnessNode as GroundNode), slab.rough, glass).add(contact.mul(1.6)).min(1)
      ownAo = skipInNormalsPrePass(hollow.mul(float(1).sub(glass.mul(slab.crack).mul(.87)).sub(contact.mul(1.2))), float(1))
      // The bank bounce includes a constant return from black basalt.
      // Let the exposed facets catch it, but keep it out of deep joints.
      bankReturn = mix(float(1), slab.tone.clamp(.08, 1.8), glass)
      curFireGlass = glass.mul(curRift.w.min(1))
      curFireNatural = natural
    }
    if (material.aoNode !== ownAo) material.aoNode = ownAo
    if (!banks || !biomeLava) {
      if ((biomeAlpine || biomeGlacial) && !biomeLava) {
        const snow = biomeGlacial ? float(1) : curZoneSnow ? max(base.snow, curZoneSnow.x) : base.snow
        const clear = float(1).sub(max(curRoadPad.paved, max(curRoadPad.padMask, curRoadPad.padShoulder))).clamp(0, 1)
        const glaze = Fn(() => {
          const h = select(frozenSea.greaterThan(0.5), p.y.sub(sea).abs(), float(10000)).toVar()
          If(frozenBasin.z.greaterThan(0), () => {
            const delta = p.xz.sub(frozenBasin.xy).toVar()
            delta.subAssign(round(delta.mul(uInvWorldSize)).mul(uWorldSize))
            const outside = length(delta).sub(frozenBasin.z).max(0)
            const spread = smoothstep(16, 55, frozenBasin.z).mul(1.5).add(1)
            h.assign(min(h, p.y.sub(frozenBasin.w).abs().div(spread).add(outside)))
          })
          const reach = float(0.12).add(length(surfaceNormal.xz).mul(1.12)).add(mid.mul(0.16)).max(0.08)
          return float(1).sub(smoothstep(0, reach, h)).mul(smoothstep(0.67, 0.92, surfaceNormal.y))
            .mul(snow).mul(clear).mul(float(1).sub(smoothstep(240, 320, camDist))).toVar()
        })().toVar()
        material.colorNode = mix(vec3(material.colorNode as GroundNode), vec3(...SHORE_SNOW), glaze)
        material.roughnessNode = mix(float(material.roughnessNode as GroundNode), float(SHORE_ROUGHNESS), glaze)
        // The heightfield bake sees the hollow under the lake. Packed snow
        // at the level of the ice no longer sits at the bottom of that hollow.
        material.aoNode = skipInNormalsPrePass(mix(hollow, float(1), glaze), float(1))
        // The level ice and the last few centimetres of compressed snow
        // reflect the same sky. Leave steep rock and the collision slope alone.
        const up = cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz
        material.normalNode = mix(vec3(shadedNormal), up, glaze.mul(0.94)).normalize()
      }
      material.emissiveNode = buildBaseEmissive()
      applyDdgi()
      wrapPrePassOutputs()
      return
    }
    // The #685 trial's shore gloss: the sea's (buildRoughness shoreGloss) by height over the local
    // level instead, only by what it exceeds the sea's, and only where the sea's applies (rich tiers
    // of a lava world). 0 to 0.12; bankGround never takes roughness below CONTACT_GLOSS_FLOOR with it.
    const contactGloss = biomeLava && rich
      ? (h: GroundNode, weight: GroundNode) => max(invHermite(h, 1, 1 / 11).mul(weight).sub(invHermite(aboveSea, 1, 1 / 11)), 0).mul(glow).mul(0.12)
      : undefined
    const bank = bankGround(p, surfaceNormal, camDist, material.colorNode, material.roughnessNode, time, contactGloss, biomeFire, bankReturn)
    material.colorNode = bank.colour
    material.roughnessNode = bank.roughness
    material.emissiveNode = buildBaseEmissive(biomeLava, biomeSeam, biomeSnow, biomeRouteLook, includeDecking, biomeKalraith, bank.contact).add(bank.light)
    applyDdgi()
    wrapPrePassOutputs()
  }
  /**
   * Every choice the ground is built by, and the only list of them: a rebuild is due when it changes (setLook), `surfaces`
   * keeps one graph for each, and three draws the new shader because its key holds it too (#1221: a flight used to land on
   * the last planet's shader). A new choice goes here and nowhere else. Held by tests/world/ground-key-1221.test.ts.
   * What only sets a uniform stays out: a level that sheds the broken beds in play (uBedShow, #898) builds nothing.
   */
  const switches = () => [
    rich, geologyOn, geoTier2, leanMobile, includeDecking, graniteGrainOn, banks && biomeLava, !!coverShade,
    biomeSnow, biomeLava, biomeSeam, biomeFire, biomeAlpine, biomeAscent, biomeSierra, biomeGranitic, biomePbrRocks && biomeGranitic,
    biomeRouteLook, biomeSparkle, biomeMars, biomeDesert, biomeTrack, biomeAccent, biomeVolcanicBands, biomeWetShore,
    biomeKalraith, biomeBadlands, biomeGlacial, biomeGranitic && resolvedQualityProfile() === 'mobile', bedBreakOn, bedBlocks, biomeDdgi,
    biomeLayeredPack ? 1 + TERRAIN_PBR_PACK_IDS.indexOf(biomeLayeredPack) : 0, biomeGreen,
  ]
  const surfaceKey = () => switches().map(Number).join('') + (includeBasalt ? ':basalt' : '')
  /** Have three look at the material again, under the key of what it is built from now. */
  const redraw = () => {
    programKey = `terrain:${surfaceKey()}${clipmap?.hasMicro?.() ? ':micro' : ''}`
    material.needsUpdate = true
  }
  const snapshot = () => ({
    base,
    curCloseGrain,
    curAscentGranite,
    curPbrAlpine,
    curGraniteFace,
    curGraniteGrain,
    curZoneSnow,
    curRoadPad,
    curRift,
    curSnowShadowAmt,
    curLookPat,
    curLookAux,
    curGeo,
    curBed,
    curBlock,
    curWide,
    curParting,
    curMarsSignal,
    curDesertAeolian,
    curFireGlass,
    curFireNatural,
    curKalraithObs,
    curBadlandsProv,
    curGlacial,
    glacialSlope,
    curDrift,
    curSnowGlint,
    curSnowIndent,
    curKerbMarkerEmissive,
    curSpark,
    colorNode: material.colorNode,
    aoNode: material.aoNode,
    normalNode: material.normalNode,
    headlightBaseNormal: (material as unknown as { headlightBaseNormal?: GroundNode }).headlightBaseNormal,
    shadedNormal,
    roughnessNode: material.roughnessNode,
    emissiveNode: material.emissiveNode,
  })
  const surfaces = new Map([[surfaceKey(), snapshot()]])
  redraw()
  // Mars keeps its own strata (marsStrata.ts) and packed Alpine granite draws no procedural beds. At 1 only the
  // worlds signed off for this level break their beds (BED_LOOKS); 2 breaks every world's, to look at one before it is.
  const wantBedBreak = (): boolean =>
    terrainBedBreakup.value > 0 && !biomeMars && !(biomeGranitic && biomePbrRocks)
    && (terrainBedBreakup.value > 1 || (geologyOn ? BED_LOOKS.near : BED_LOOKS.phone).includes(Math.round(currentLook)))
  /** Choose the beds this ground is built with. What a level sheds later is a uniform (uBedShow), not a choice here. */
  const chooseBeds = (): void => {
    bedBreakOn = wantBedBreak()
    bedBlocks = geologyStyle(bedLook).seam <= 0
    uBandBreak.value = bedBreakOn ? 1 : 0
  }
  const rebuild = () => {
    chooseBeds()
    const key = surfaceKey()
    const saved = surfaces.get(key)
    if (saved) {
      base = saved.base
      curCloseGrain = saved.curCloseGrain
      curAscentGranite = saved.curAscentGranite
      curPbrAlpine = saved.curPbrAlpine
      curGraniteFace = saved.curGraniteFace
      curGraniteGrain = saved.curGraniteGrain
      curZoneSnow = saved.curZoneSnow
      curRoadPad = saved.curRoadPad
      curRift = saved.curRift
      curSnowShadowAmt = saved.curSnowShadowAmt
      curLookPat = saved.curLookPat
      curLookAux = saved.curLookAux
      curGeo = saved.curGeo
      curBed = saved.curBed
      curBlock = saved.curBlock
      curWide = saved.curWide
      curParting = saved.curParting
      curMarsSignal = saved.curMarsSignal
      curDesertAeolian = saved.curDesertAeolian
      curFireGlass = saved.curFireGlass
      curFireNatural = saved.curFireNatural
      curKalraithObs = saved.curKalraithObs
      curBadlandsProv = saved.curBadlandsProv
      curGlacial = saved.curGlacial
      glacialSlope = saved.glacialSlope
      curDrift = saved.curDrift
      curSnowGlint = saved.curSnowGlint
      curSnowIndent = saved.curSnowIndent
      curKerbMarkerEmissive = saved.curKerbMarkerEmissive
      curSpark = saved.curSpark
      material.colorNode = saved.colorNode
      material.aoNode = saved.aoNode
      material.roughnessNode = saved.roughnessNode
      material.normalNode = saved.normalNode
      ;(material as unknown as { headlightBaseNormal?: GroundNode }).headlightBaseNormal = saved.headlightBaseNormal
      shadedNormal = saved.shadedNormal
      material.emissiveNode = saved.emissiveNode
    } else {
      const roadWeather = biomeAscent && biomeSnow
        ? ascentRoadWeather(p.y, snowLine, surfaceNormal, roadDist, edge, big, mid, fine)
        : null
      // Both Fire and the old Obsidian look use the same deposits as the root planner.
      // (Read before the beds: a fault's throw fades with the glass, makeBedNodes.)
      const volcanicGround = biomeKalraith || biomeSeam
      curKalraithObs = volcanicGround ? exposedGlass(p.y, surfaceNormal.y, volcanic, makeKalraithObsidian()) : float(0)
      makeBedNodes()
      base = ground(p, surfaceNormal.y, volcanic, false, {
        beds: true, alpine: biomeAlpine, snow: biomeSnow, lava: biomeLava, mars: biomeMars,
        accent: biomeAccent, volcanicBands: biomeVolcanicBands, ascent: biomeAscent,
        roadWeather: roadWeather ?? undefined,
      })
      const usePbrAlpine = biomeGranitic && biomePbrRocks
      if (usePbrAlpine) void ensureTerrainPbrPackLoaded('alpine')
      // The wider Sierra primary octave remains available to colour on
      // tiers that omit close normal detail. Fine octaves keep the tier gate.
      curCloseGrain = usePbrAlpine ? vec3(0, 0, 0) : makeCloseGrain(!leanMobile, biomeGranitic, biomeFire && leanMobile)
      curRoadPad = makeRoadPadNodes(biomeTrack, biomeRouteLook)
      const natural = float(1).sub(max(curRoadPad.paved, max(curRoadPad.padMask, curRoadPad.padShoulder))).clamp(0, 1)
      const bareGround = smoothstep(0, 1, aboveSea).mul(natural)
      curZoneSnow = null
      if (biomeGranitic && biomeSnow) {
        // Where snow truly lies (#762, elevationZones.ts): the zoned line by aspect, shelter and wind, held on gentle
        // ground and ledges, scoured off crests, with glacial ice in high bowls. Replaces the shelf snow.
        // A world made before zones (zOn 0), or with zones.snow off, keeps the earlier shelf snow exactly and computes
        // no zoned snow: the switch is a uniform, so the branch is skipped in uniform control flow.
        const foot = worldFootprintSq.sqrt()
        const zoned = Fn(() => {
          const cover = vec4(0).toVar()
          If(zSnowOn.greaterThan(0.5), () => {
            cover.assign(zoneSnow(p, surfaceNormal, zTop, bakedCavity, big, mid, fine, zLine, zSoft, zAspect, zIce, zHold, zScour, zLedge,
              uGlacialPhases, foot))
          })
          return cover
        })().toVar()
        const shelves = sierraShelfSnow(p, surfaceNormal, summit, snowLine, big, mid, bakedCavity)
        curZoneSnow = zoned
        base = { ...base, snow: mix(base.snow, mix(shelves, vec4(zoned).x, zSnowOn), bareGround).toVar() }
      }
      const richGranite = rich && geoTier2 && !leanMobile
      // A cave's lip wears its hill's rock at the edge, granite where the hill has it and weathered rock where turf lies, and turns to
      // fresh granite by its own slope only some metres under it.
      const fresh = clipmap ? max(clipmap.native, mouthFresh(clipmap.under, mid, fine)) : float(1)
      // What lies on a mouth's floor and at the foot of its walls. All other land has none of it and asks no more than that.
      const mouthGround = biomeGreen && clipmap ? {
        cover: Fn(() => {
          const out = vec2(0).toVar()
          If(clipmap.mouth.y.greaterThan(0.01).or(clipmap.under.greaterThan(0.05)), () => { out.assign(mouthCover(clipmap.mouth, clipmap.under, surfaceNormal.y, mid, fine, pN)) })
          return out.mul(natural)
        })().toVar(),
        earth: mouthEarth(uMouthEarth, mid, fine),
        face: Fn(() => clipmap.face(surfaceNormal))().toVar(),
      } : undefined
      const graniteWeight = smoothstep(GRANITE_FACE.lo, GRANITE_FACE.hi, clipmap ? mix(clipmap.hillSlope, terrainSlope, fresh) : terrainSlope).mul(bareGround).mul(zOn)
        .mul(mouthGround ? mouthGround.cover.x.oneMinus() : 1).toVar()
      if (usePbrAlpine) {
        const sunward = smoothstep(0.08, 0.83, surfaceNormal.dot(sunDir)).mul(sunDaylight)
        curPbrAlpine = pbrAlpineSurface(
          p, pN, pDx, pDy, surfaceNormal, summit, bakedCavity, big, mid, fine, bareGround, sunward,
          clipmap?.canopy, zTop, zOn, zTalusU, zTintU, curZoneSnow, richGranite, graniteWeight, inlandP,
          false, leanMobile, mouthGround,
        )
        curAscentGranite = null
        curGraniteGrain = null
        curGraniteFace = null
      } else {
        curPbrAlpine = null
        curAscentGranite = biomeSierra
          ? sierraStone(pN, uInvWorldSize, terrainSlope, bareGround, base.snow, big, mid, fine, worldFoot, richGranite,
            biomeGranitic, biomeGranitic ? sierraJointInputs(p, uInvWorldSize, pDx, pDy, surfaceNormal) : undefined)
          : biomeAscent
            ? ascentGranite(pN, uInvWorldSize, base.cliff, bareGround, base.snow, big, mid, fine, worldFoot, richGranite)
            : null
        curGraniteGrain = biomeGranitic && graniteGrainOn
          ? graniteGrain(p, surfaceNormal, uGlacialPhases, pDx, pDy).toVar()
          : null
        curGraniteFace = biomeGranitic
          ? graniteFace(p, surfaceNormal, uGlacialPhases, big, mid, smoothFootprint(), richGranite, fine, pDx, pDy,
            // #762: the close block layer still aliases into a comb on faces turning away from the view.
            // Off on every tier until it is rebuilt to hold at any angle; it also saves 12 KB of WGSL.
            false, curGraniteGrain).toVar()
          : null
      }
      const glacialPaved = biomeGlacial ? max(curRoadPad.paved, curRoadPad.padShoulder).clamp(0, 1).toVar() : null
      const naturalLand = glacialPaved ? smoothstep(0, 1, aboveSea).mul(float(1).sub(glacialPaved)) : null
      // How steep the snow finds the land. Near the camera the land's own slope is read from the atlas. Far off, one
      // drawn triangle can climb from level land to well up a cliff, and snow kept on its lower half stands up the wall as a
      // row of teeth: there a steep triangle is a cliff over all of itself (#1441). Only a steep one: begun lower, a gentle
      // foot's snow line breaks into tiles. A phone up to High has only that part.
      glacialSlope = naturalLand ? Fn(() => {
        const s = float(terrainSlope).toVar()
        const face = vec3(p.dFdx()).cross(vec3(p.dFdy())).toVar()
        const tilt = float(1).sub(face.y.abs().div(face.length().max(1e-9))).toVar()
        If(naturalLand.greaterThan(0.001), () => {
          if (clipmap && !leanMobile) If(s.greaterThan(0.01).and(s.lessThan(0.92)), () => { s.assign(mix(s, clipmap.nativeSlope(p.xz), clipmap.native)) })
          // A cave's lip asks its hill: by its own slope the snow ended where the mesh did, and bare rock lay round a Glacial
          // mouth like cut paper (#1364).
          if (clipmap) If(clipmap.steeper.greaterThan(0.001), () => {
            const hill = s.sub(leanMobile ? clipmap.steeper : clipmap.steeper.mul(float(1).sub(clipmap.native)))
            s.assign(min(s, max(hill, LIP_SNOW)))
          })
          s.assign(max(s, tilt.mul(smoothstep(0.34, 0.50, tilt)).mul(smoothstep(60, 140, camDist))))
        })
        return s
      })().toVar() : terrainSlope
      curGlacial = naturalLand
        ? glacialSurface(
          p.xz.mul(uInvWorldSize), uGlacialPhases, surfaceNormal, cameraPosition.sub(p),
          sunDir, naturalLand, vec3(big, mid, fine), bakedCavity, pN, worldFoot, leanMobile, glacialSlope, glacialPaved,
        )
        : null
      const curSnowNode = biomeSnow ? base.snow : null
      // Glacial's snow follows slope, not altitude, and its ridges run on over the opal ice (#727, #1441).
      // Alpine uses the same snow cover as tyre marks, including Sierra's scoured slopes.
      const cover = curGlacial ? curGlacial.held.mul(natural) : biomeAlpine && curSnowNode ? curSnowNode.mul(bareGround) : null
      const glintCover = curGlacial ? curGlacial.snow.mul(natural) : cover
      const compileSunGlints = !leanMobile && Boolean(glintCover)
      curDrift = cover ? sastrugi(pN.xz, cover, surfaceNormal.y, cameraPosition.sub(p), camDist, worldFoot, mid, fine, sunDaylight, compileSunGlints) : null
      // Sunlit microfacet crystal glints (#1473): skipped on leanMobile so Mobile Minimal..High keep
      // identical shader size and compile time.
      curSnowGlint = compileSunGlints && glintCover
        ? snowSunGlint(pN.xz, glintCover, surfaceNormal, cameraPosition.sub(p), sunDir, camDist, worldFoot)
        : null
      // Skip 8-slot unrolled snow-indent storage shader on lean mobile tiers (Minimal..High)
      // to avoid ~17 KB / +50 branch WGSL bloat that regresses mobile cold-load compile time (#1286).
      curSnowIndent = cover && !leanMobile ? snowIndentSlopeNode(p, cover, surfaceNormal.y, camDist, worldFoot, uWorldSize) : null
      // Field-switched 512x512 toroidal snow deformation (#1576): compiled only when ?snowDeform=1
      // on non-lean Glacial and Alpine tiers (zero samplers via textureLoad, 0 B when off).
      curSnowDeform = snowDeformCompiled() && !leanMobile && (biomeGlacial || biomeAlpine) && cover
        ? snowDeformFragmentNode(p, cover, surfaceNormal.y, worldFoot, sunDir)
        : null
      const headTiltX = curSnowIndent && curSnowDeform
        ? curSnowIndent.x.add(curSnowDeform.slopeX)
        : curSnowDeform ? curSnowDeform.slopeX : curSnowIndent?.x
      const headTiltZ = curSnowIndent && curSnowDeform
        ? curSnowIndent.y.add(curSnowDeform.slopeZ)
        : curSnowDeform ? curSnowDeform.slopeZ : curSnowIndent?.y
      ;(material as unknown as { headlightBaseNormal?: GroundNode }).headlightBaseNormal = headTiltX && headTiltZ
        ? baseHeadlightNormal.sub(cameraViewMatrix.mul(vec4(headTiltX, 0, headTiltZ, 0)).xyz).normalize()
        : baseHeadlightNormal
      curSnowShadowAmt = curSnowNode ? makeSnowShadowAmt(curSnowNode, curRoadPad.paved) : float(0)
      if (includeBasalt) {
        curLookPat = basaltPattern(curRoadPad.padMask, curRoadPad.roadAlong)
        curLookAux = basaltFinish(curLookPat)
      } else {
        curLookPat = biomeRouteLook ? makeLookPat(leanMobile, includeDecking, curRoadPad.padMask, curRoadPad.roadAlong, roadWeather, biomeMars) : vec4(0, 0, 0, 0)
        curLookAux = biomeRouteLook ? makeLookAux(curSnowNode ?? float(0), curLookPat, includeDecking, curRoadPad.padMask, curRoadPad.roadAlong, roadWeather) : vec4(0.8, 0, 0, 0)
      }
      const effectiveGeo = geologyOn && !usePbrAlpine
      // Snow and moss fill fine cracks. Bare cliffs keep their dark partings at distance.
      curGeo = effectiveGeo ? makeGeologyNodes(curGlacial ? curGlacial.held : curSnowNode, biomeAlpine,
        curRoadPad.paved, geoTier2, curAscentGranite?.w, biomeGlacial || biomeLayeredPack === 'mire') : curGeo
      curMarsSignal = biomeMars ? makeMarsSignal(curSnowNode, base.rockAmount, curRoadPad.paved) : vec4(0, 0, 0, 0)
      curDesertAeolian = biomeDesert
        ? makeAeolianSandSignal({
          pN, surfaceNormal, bakedCavity, big, mid, camDist, worldFoot,
          cliff: base.cliff, rockAmount: base.rockAmount, paved: curRoadPad.paved,
          shoreWet: biomeWetShore ? shoreWet : float(0),
          richRipples: rich && !leanMobile,
        })
        : null
      curRift = volcanicGround
        ? volcanicRifts(p, pN, surfaceNormal, curKalraithObs, natural, big, mid, fine, worldFoot, () => daylightAt(positionWorld, sunDaylight), tier >= 2 && !leanMobile, leanMobile ? camDist : null, biomeFire)
        : vec4(0, 0, 0, 1)
      curBadlandsProv = biomeBadlands ? makeBadlandsProvinces() : vec4(1, 0, 0, 0)
      curKerbMarkerEmissive = biomeRouteLook && includeDecking ? makeKerbMarkerEmissive(curLookAux, biomeAlpine ? base.zone : float(0)) : vec3(0)
      // The old square-cell glitter would flash through the filtered crystals on Alpine.
      const looseGlitter = (biomeSnow || biomeSparkle) && !curDrift
      curSpark = looseGlitter ? makeSpark(curSnowNode ?? float(0), base.rockAmount, curRoadPad.paved) : float(0)
      material.colorNode = buildColour(effectiveGeo, biomeSnow, biomeAlpine, biomeRouteLook, biomeMars, leanMobile, includeDecking, biomeTrack, biomeWetShore, geoTier2, biomeKalraith, biomeBadlands)
      shadedNormal = buildNormal(rich, effectiveGeo, biomeRouteLook, biomeSparkle, looseGlitter, biomeMars, biomeTrack, leanMobile)
      material.normalNode = shadedNormal
      material.roughnessNode = buildRoughness(shadedNormal, effectiveGeo, biomeRouteLook, looseGlitter, biomeMars, biomeLava, biomeSnow, biomeTrack, biomeWetShore, geoTier2, biomeKalraith, biomeBadlands)
      if (biomeGranitic) {
        // At a steep contact both draws evaluate the same granite. Keep the
        // zoned ground on gentler slopes and preserve roads and pads.
        const amount = graniteWeight
        const rock = graniteSurfaceNodes(shadeAt(p), surfaceNormal.y, surfaceViewNormal ?? normalView,
          zTop, zLine, zSnowOn, resolvedQualityProfile() === 'mobile', amount, float(1))
        material.colorNode = mix(vec3(material.colorNode as GroundNode), rock.colour, amount)
        material.roughnessNode = mix(float(material.roughnessNode as GroundNode), rock.roughness, amount)
        material.normalNode = shadedNormal = mix(vec3(shadedNormal), rock.normal, amount).normalize()
      }
      if (mouthGround && clipmap) {
        // Moss on the rock of the edge. Then the earth itself, where no pack of the world's own lays it (`pbrAlpineSurface`).
        const mossy = mouthMoss(material.colorNode as GroundNode, clipmap.under, surfaceNormal.y, mid, fine)
        const rock = mix(mouthDust(mossy, mouthGround.earth, clipmap.mouth.x, clipmap.under, mid, fine), vec3(material.colorNode as GroundNode), natural.oneMinus())
        material.colorNode = mix(rock, usePbrAlpine ? vec3(material.colorNode as GroundNode) : mouthGround.earth.mul(mouthGround.cover.y.mul(0.3).oneMinus()), mouthGround.cover.x)
        if (!usePbrAlpine) material.roughnessNode = mix(float(material.roughnessNode as GroundNode), float(0.88), mouthGround.cover.x)
      }
      if (biomeLayeredPack) {
        // The world's ground pack laid over the generated ground (#926, pbrLayeredGround.ts), off roads and pads.
        const ground = TERRAIN_PBR_PACKS[biomeLayeredPack].ground
        if (ground.kind === 'layered') {
          // The bed this point lies in, counted as the lines drawn on this cliff are. Broken beds (#898) are counted
          // with their faults and come thick and thin: vec2(bed, its thickness in nominal beds). Of whole ones, Mars
          // paints its own strata and every other world has makeGeologyNodes's beds. No wall is laid on ground too
          // gentle for `onSteepRock`, so the count is never missing where it is read.
          const broken: GroundNode | null = curBed && !bedBlocks ? packBedsFn(vec4(curBed).z, vec4(curBed).w).toVar() : null
          const bedHeight = (biomeMars
            ? p.y.mul(MARS_BEDS.perMetre).add(big.mul(MARS_BEDS.big)).add(mid.mul(MARS_BEDS.mid))
            : p.y.add(terrainMidSlow.z).add(big.mul(BED_WAVE.big)).add(mid.mul(BED_WAVE.mid)).div(geologyRock.x)).toVar()
          const uneven = biomeMars ? MARS_BEDS.uneven : BED_UNEVEN
          const fadeMetres = max(float(0.03), smoothFootprint().mul(2.6))
          const laid = pbrLayeredGroundSurface(terrainPbrPackNode(biomeLayeredPack), ground.look, {
            p, pN, dpx: pDx, dpy: pDy, normal: surfaceNormal, aboveWater: aboveSea, big, mid, fine,
            bed: broken ? broken.x : bedHeight.add(sin(bedHeight.mul(uneven.k).add(uneven.p)).mul(uneven.a)),
            // A few centimetres either side of a bed's edge, two pixels at least, a quarter of the bed at most.
            bedFade: min(biomeMars ? fadeMetres.mul(MARS_BEDS.perMetre) : fadeMetres.div(broken ? geologyRock.x.mul(broken.y) : geologyRock.x), 0.25),
            // Switching texture tiles at each bed would redraw the contours on unlayered rock.
            bedsDrawn: biomeMars || (!bedBlocks && geologyOn && uGeology.greaterThan(0.5)),
            // Frost and snow lie over the pack as the generated ground painted them.
            natural: natural.mul(terrainPbrPackReady(biomeLayeredPack)).mul(biomeSnow ? float(1).sub(base.snow) : float(1)),
            // Nothing is wet beside lava or a frozen sea.
            wet: biomeWetShore ? shoreWet : float(0),
            // The normals pass needs neither of these.
            generated: skipInNormalsPrePass(material.colorNode as GroundNode, vec3(0.5)),
            generatedRoughness: skipInNormalsPrePass(material.roughnessNode as GroundNode, float(1)),
            rich: rich && !leanMobile,
            zones: ground.look.zones && LAYERED_ZONES[ground.look.zones],
            mouth: mouthGround,
          })
          const nW = vec3(surfaceNormal).normalize()
          const lean = vec3(laid.normalDelta).mul(laid.weight)
          const tangent = lean.sub(nW.mul(nW.dot(lean)))
          material.colorNode = coverShade ? coverShade(p, laid.colour) : laid.colour
          material.roughnessNode = curDesertAeolian
            ? applyAeolianSandRoughness(laid.roughness, curDesertAeolian, curSpark)
            : laid.roughness
          const pbrNormalWeight = curDesertAeolian
            ? mix(float(0.55), float(0.32), curDesertAeolian.w.mul(curDesertAeolian.z))
            : float(0.55)
          material.normalNode = shadedNormal = vec3(shadedNormal).add(cameraViewMatrix.mul(vec4(tangent, 0)).xyz.mul(pbrNormalWeight)).normalize()
        }
      }
      applyBank()
      surfaces.set(key, snapshot())
    }
    applyLightingModel()
    redraw()
  }
  const syncMarsRealism = () => {
    uMarsRealism.value = marsRealismActive(currentLook, terrainMarsRealism.value) ? 1 : 0
  }
  const stopPbrState = onTerrainPbrStateChange(() => {
    const nextPbr = pbrRocksActive('alpine')
    if (nextPbr !== biomePbrRocks) {
      biomePbrRocks = nextPbr
      if (biomeGranitic) {
        if (nextPbr) void ensureTerrainPbrPackLoaded('alpine')
        rebuild()
        if (biomeAlpine) for (const fn of groundBiomeListeners) fn()
      }
    }
    const nextLayered = layeredPackOf(worldPack)
    if (nextLayered !== biomeLayeredPack) {
      biomeLayeredPack = nextLayered
      if (nextLayered) void ensureTerrainPbrPackLoaded(nextLayered)
      rebuild()
    }
  })
  const stopMaterialSettings = params.onChange((id) => {
    if (id === qualityLevel.def.id || id === qualityProfile.def.id) {
      const nextLean = wantLeanMobile()
      const nextGrain = wantGraniteGrain()
      const nextDdgi = wantDdgi()
      // One-way latch on qualityLevel drops (#408): Mobile Cinematic (4) -> High (3) keeps
      // the compiled shader instead of stalling mid-drive; stepping up (<= 3 -> 4/5) or
      // switching qualityProfile updates cleanly. Granite grain and DDGI latch the same way.
      const profile = id === qualityProfile.def.id
      const leanMoves = profile ? nextLean !== leanMobile : (!nextLean && leanMobile)
      const grainMoves = profile ? nextGrain !== graniteGrainOn : (nextGrain && !graniteGrainOn)
      const ddgiMoves = profile ? nextDdgi !== biomeDdgi : (nextDdgi && !biomeDdgi)
      if (leanMoves || grainMoves || ddgiMoves) {
        if (leanMoves) leanMobile = nextLean
        if (grainMoves) graniteGrainOn = nextGrain
        if (ddgiMoves) biomeDdgi = nextDdgi
        rebuild()
      }
      return
    }
    if (id === volcanicAccentBands.def.id) {
      syncVolcanicAccent()
      const nextVolcBands = uVolcanicAccentBands.value > 0
      if (nextVolcBands !== biomeVolcanicBands) { biomeVolcanicBands = nextVolcBands; rebuild() }
      return
    }
    if (id === gfxDdgi.def.id) {
      // One-way session latch (#408): uGlobal.x already gates DDGI at runtime with a warp-uniform
      // early-out, so Auto drops (Desktop 3 -> 2 -> 1 -> 0) skip all DDGI reads immediately with
      // zero mid-drive terrain recompile. Stepping upward (0 -> 1) latches and rebuilds cleanly.
      const nextDdgi = wantDdgi()
      if (nextDdgi && !biomeDdgi) { biomeDdgi = true; rebuild() }
      return
    }
    if (id === terrainWetShores.def.id || id === waterSeaFrozen.def.id || id === 'terrain.dry') {
      const nextWet = wantWetShore()
      if (nextWet !== biomeWetShore) { biomeWetShore = nextWet; rebuild() }
      return
    }
    if (id === terrainRelief.def.id) { uRelief.value = terrainRelief.value; return }
    if (id === terrainCliffRelief.def.id) { uCliffRelief.value = terrainCliffRelief.value; return }
    if (id === terrainMacroNormalsAA.def.id) { uFarRelief.value = terrainMacroNormalsAA.value > 0 ? 1 : 0; return }
    if (id === terrainMarsRealism.def.id) { syncMarsRealism(); return }
    if (id === terrainCliffGeology.def.id || id === terrainCliffGeologyDetail.def.id) {
      const next = geologyTier(terrainCliffGeology.value, terrainCliffGeologyDetail.value)
      uGeology.value = next
      const wantGeo = next > 0
      const wantGeoTier2 = next > 1.5
      // One-way session latch (#408): uGeology already gates both geology tiers at runtime,
      // so Auto drops (2 -> 1 -> 0) skip the ALU immediately with zero mid-drive terrain recompile.
      // Stepping upward (0 -> 1 -> 2) latches and rebuilds cleanly.
      if ((wantGeo && !geologyOn) || (wantGeoTier2 && !geoTier2)) {
        if (wantGeo) geologyOn = true
        if (wantGeoTier2) geoTier2 = true
        rebuild()
      }
      return
    }
    if (id === terrainBedDip.def.id || id === terrainBedThrow.def.id || id === terrainBedJoints.def.id) { applyBedBreak(); return }
    if (id === terrainBedBreakup.def.id) {
      // One-way session latch (#408), as for the geology above: a drop to a level whose own value is 0 only sets the
      // uniform, and the next world compiles without the beds. Switched off by hand, the ground is built without them now.
      const shed = bedBreakOn && terrainBedBreakup.value === 0 && presetCell(id, levelNumber(qualityLevel.value)) === 0
      if (!shed && wantBedBreak() !== bedBreakOn) rebuild()
      applyBedBreak()
      return
    }
    if (id === terrainCliffGeologyRelief.def.id) { uGeologyRelief.value = terrainCliffGeologyRelief.value; return }
    if (id === terrainBlendWidth.def.id) { uBlend.value = terrainBlendWidth.value; applyBlendAndSnow(); return }
    if (id === terrainScree.def.id) { uScree.value = terrainScree.value; return }
    if (id === terrainPadFeather.def.id || id === terrainPadShoulder.def.id) { applyPadEdge(); return }
    if (RICH.some((r) => r.def.id === id)) applyRich()
  })
  function applyRich(): void {
    const [d, r, m, a] = effective()
    uDetail.value = d
    uResponse.value = r
    uMacro.value = m
    uAccent.value = a
    const on = d > 0 || r > 0 || m > 0 || a > 0
    // One-way session latch (#408): rich branches are uniform-gated by uDetail/uResponse/
    // uMacro/uAccent, so Low -> Minimal drops zero them at runtime without recompiling terrain.
    if (on && !rich) { rich = true; rebuild() }
  }
  if (clipmap) material.positionNode = clipmap.position
  material.name = 'terrain'
  applyCurve(material)

  let paletteTrack = 1
  const applyRoadStyle = () => {
    const style = terrainRoadStyle.value as number
    const t = style === 1 ? 0 : style === 2 ? Math.max(paletteTrack, 0.9) : paletteTrack
    track.value = t > 0 ? 1 : 0
    wear.value = t
  }
  // Multi-style procedural road looks (#319) apply to every biome wired in PLANET_ROAD_SURFACES
  // unless the player explicitly forces plain worn tracks (terrain.roadStyle === 2).
  let hasRoutePalette = false
  const applyRoadLook = (allowRebuild = true) => {
    const look = hasRoutePalette && (terrainRoadStyle.value as number) !== 2 ? Math.round(alpineRoadLook.value) : 0
    lookOverride.value = look
    uLookOn.value = look > 0 ? 1 : 0
    // The composite's guide-channel ribs stay under the decking's wheel troughs only.
    uLegacyDetail.value = look === 0 || look === 3 ? 1 : 0
    const nextDecking = look === 3
    const nextBasalt = volcanicMasonry(currentLook, look)
    if (nextDecking !== includeDecking || nextBasalt !== includeBasalt) {
      includeBasalt = nextBasalt
      includeDecking = nextDecking
      if (allowRebuild && biomeRouteLook) rebuild()
    }
  }
  const stopRoadStyle = params.onChange((id) => {
    if (id === terrainRoadStyle.def.id) {
      const prevDecking = includeDecking, prevBasalt = includeBasalt
      applyRoadStyle()
      applyRoadLook(false)
      const nextTrack = track.value > 0.5
      if (nextTrack !== biomeTrack || (biomeRouteLook && (includeDecking !== prevDecking || includeBasalt !== prevBasalt))) {
        biomeTrack = nextTrack
        rebuild()
      }
    }
    if (id === alpineRoadLook.def.id) applyRoadLook()
  })

  const ROAD_PROFILES: readonly [number, number, number, number][] = [
    [0.15, 0.45, 0.04, 0.55], // 0 Volcanic: compacted ash/basalt grit
    [0.05, 0.35, 0.12, 0.5],  // 1 Desert: dry packed sand/sandstone gravel
    [0.82, 0.85, -0.1, 0.35], // 2 Alpine: weathered basalt-slate composite, zero stripes
    [0.05, 0.35, 0.08, 0.55], // 3 Archipelago: warm compacted earth/coral tracks
    [0.45, 0.65, -0.26, 0],   // 4 Glacial: wind-packed tracks with continuous ruts
    [0.6, 0.7, -0.22, 0.6],   // 5 Obsidian: scoured volcanic glass tracks
    [0.12, 0.4, 0.06, 0.55],  // 6 Badlands: compacted red-clay aggregate
    [0.35, 0.6, 0.08, 0.85],  // 7 Moon: pressed regolith rover treads
    [0.05, 0.3, -0.2, 0.6],   // 8 Swamp: damp dark compacted mud tracks
    [0.10, 0.45, 0.08, 0.78], // 9 Mars: compacted iron-oxide regolith rover tracks
  ]

  let lastSunX = NaN, lastSunY = NaN, lastSunZ = NaN, lastDaylight = NaN

  return {
    material, roadField,
    get coverShade() { return coverShade },
    setSummit(height) {
      summit.value = Math.max(20, height)
      zTop.value = Math.max(zTop.value, summit.value)
    },
    setZoneTop(height) {
      zOn.value = height > 0 ? 1 : 0
      if (height > 0) zTop.value = Math.max(20, height)
    },
    setGlacialField(phases) {
      uGlacialPhases.value.set(...phases)
    },
    setLook(look, lavaSea, lavaLake, snowHeight, pilot = false, ascent = false, relief = 0) {
      valleyPilot.value = pilot ? 1 : 0
      currentLook = look
      syncVolcanicAccent()
      syncMarsRealism()
      const nextGlacial = look === LOOK_GLACIAL
      // The rock under Glacial's snow is the Moon's grey, cooled to slate, in Glacial's own beds (#1441).
      const groundLook = nextGlacial ? GLACIAL_ROCK_LOOK : look
      const original = paletteFor(look)
      const c = nextGlacial ? paletteFor(groundLook) : original
      for (const k in pal) pal[k as keyof typeof pal].value.setHex(c[k as keyof typeof pal])
      if (nextGlacial) {
        pal.shore.value.setHex(original.shore)
        pal.roadDark.value.setHex(original.roadDark)
        pal.roadLight.value.setHex(original.roadLight)
        pal.roadLine.value.setHex(original.roadLine)
      }
      snowColour.value.setHex(c.snow)
      accent.value.setHex(c.accent)
      paletteTrack = original.track
      applyRoadStyle()
      accentMode.value.set(c.accent ? 1 : 0, c.accentShore, c.sparkle)
      gloss.value = c.gloss
      const rock = geologyStyle(look)
      bedLook = look
      applyBedBreak()
      geologyRock.value.set(rock.bed, rock.tone, rock.parting, rock.cast)
      geologyDust.value = rock.silt * 0.5
      const prof = ROAD_PROFILES[look] ?? ROAD_PROFILES[0]
      roadProfile.value.set(prof[0], prof[1], prof[2], prof[3])
      if (lavaSea) pal.shore.value.setHex(0x140a08)
      glow.value = lavaSea || lavaLake ? 1 : 0
      snowLine.value = nextGlacial ? 1e6 : snowHeight
      applyBlendAndSnow()
      alpine.value = look === LOOK_ALPINE ? 1 : 0
      hasRoutePalette = !!PLANET_ROAD_SURFACES[look]
      const rPal = roadSurfacePaletteFor(look)
      routePal.stoneDark.value.setHex(rPal.stoneDark)
      routePal.stoneLight.value.setHex(rPal.stoneLight)
      routePal.stoneWarm.value.setHex(rPal.stoneWarm)
      routePal.accentDark.value.setHex(rPal.accentDark)
      routePal.accentLight.value.setHex(rPal.accentLight)
      routePal.kerbDark.value.setHex(rPal.kerbDark)
      routePal.kerbLight.value.setHex(rPal.kerbLight)
      routePal.joint.value.setHex(rPal.joint)
      routePal.passDark.value.setHex(rPal.passDark)
      routePal.passLight.value.setHex(rPal.passLight)
      routePal.bedrockDark.value.setHex(rPal.bedrockDark)
      routePal.bedrockLight.value.setHex(rPal.bedrockLight)
      routePal.cobbleDark.value.setHex(rPal.cobbleDark)
      routePal.cobbleLight.value.setHex(rPal.cobbleLight)
      routePal.vergeSoil.value.setHex(rPal.vergeSoil)
      routePal.vergeCast.value.setHex(rPal.vergeCast)
      routePal.vergeGrowthDark.value.setHex(rPal.vergeGrowthDark)
      routePal.vergeGrowthLight.value.setHex(rPal.vergeGrowthLight)
      routeRough.value.set(rPal.roughness[0], rPal.roughness[1], rPal.roughness[2], rPal.roughness[3])
      routeParams.value.set(rPal.vergeGrowthStrength, rPal.passStrength)
      const before = surfaceKey()
      applyRoadLook(false)
      const nextLava = lavaSea || lavaLake
      const nextSeam = Boolean(c.seam)
      const nextSnow = snowLine.value < 10000
      const nextAlpine = look === LOOK_ALPINE
      const nextAscent = nextAlpine && ascent
      const nextGranitic = ascent && relief === 4
      // World entry names the world's ground pack; every other pack leaves graphics memory (#926).
      const ownPack = terrainPbrPackFor({ look, ascent, relief })
      // The lava field is an array texture too, read by every lava world and always by Kalraith's look.
      const noRoom = (nextLava || Math.round(look) === LOOK_KALRAITH) && !lavaPackFits()
      worldPack = noRoom ? null : ownPack
      setResidentTerrainPbrPack(worldPack, noRoom ? ownPack : null)
      const nextLayered = layeredPackOf(worldPack)
      const nextSierra = nextGranitic || (ascent && relief === 3)
      const nextRouteLook = hasRoutePalette
      const nextSparkle = c.sparkle > 0
      const nextMars = Math.round(look) === LOOK_MARS
      const nextDesert = Math.round(look) === LOOK_DESERT_SAND
      const nextKalraith = Math.round(look) === LOOK_KALRAITH
      uKalraithObs.value = nextKalraith ? 1 : 0
      uSierraLakeBed.value = nextSierra ? 1 : 0
      const nextBadlands = Math.round(look) === LOOK_BADLANDS
      const nextLeanMobile = wantLeanMobile()
      const nextGraniteGrain = wantGraniteGrain()
      const nextTrack = track.value > 0.5
      const nextAccent = Boolean(c.accent)
      const nextVolcanicBands = uVolcanicAccentBands.value > 0
      const nextWetShore = wantWetShore(nextLava)
      const snowChanged = nextSnow !== biomeSnow
      const nextGreen = greenLook(look)
      const groundBiomeChanged = snowChanged || nextGreen !== biomeGreen || nextAlpine !== biomeAlpine || nextLava !== biomeLava || nextGlacial !== biomeGlacial
        || plantTurf() !== (nextAlpine && nextGranitic && biomePbrRocks)
      biomeLava = nextLava
      biomeSeam = nextSeam
      biomeFire = look === 0
      biomeSnow = nextSnow
      biomeAlpine = nextAlpine
      biomeGreen = nextGreen
      uMouthEarth.value.set(...mouthEarthOf(look))
      biomeAscent = nextAscent
      biomeSierra = nextSierra
      biomeGranitic = nextGranitic
      biomeLayeredPack = nextLayered
      biomeRouteLook = nextRouteLook
      biomeSparkle = nextSparkle
      biomeMars = nextMars
      biomeDesert = nextDesert
      biomeKalraith = nextKalraith
      biomeBadlands = nextBadlands
      biomeGlacial = nextGlacial
      leanMobile = nextLeanMobile
      graniteGrainOn = nextGraniteGrain
      biomeTrack = nextTrack
      biomeAccent = nextAccent
      biomeVolcanicBands = nextVolcanicBands
      biomeWetShore = nextWetShore
      chooseBeds()
      if (surfaceKey() === before) return
      rebuild()
      if (snowChanged) for (const fn of snowListeners) fn()
      if (groundBiomeChanged) for (const fn of groundBiomeListeners) fn()
    },
    setRoads(roads, worldSize, spawns = []) {
      const sz = Math.max(256, worldSize)
      uWorldSize.value = sz
      uInvWorldSize.value = 1 / sz
      setSnowIndentWorldSize(sz)
      const count = Math.min(MAX_PADS, spawns.length)
      uPadCount.value = count
      for (let i = 0; i < MAX_PADS; i++) {
        if (i < count) padUniforms[i].value.set(spawns[i].x, spawns[i].z)
        else padUniforms[i].value.set(1e6, 1e6)
      }
      const laid = !sharedRoadField && roadField.setRoads(roads, worldSize)
      roadTexActive.value = roads.length > 0 ? 1 : 0
      if (laid && count > 0) roadField.update(spawns[0].x, spawns[0].z)
    },
    updateRoadCamera(camX, camZ) {
      if (roadTexActive.value > 0) roadField.update(camX, camZ)
    },
    groundColour(at, normalY, rockMask, rockOnly) {
      // Persistent non-subscribing consumers (SeabedLife, MarsPebbles) share one shader across world switches.
      return ground(at, normalY, rockMask, rockOnly).col
    },
    groundColourPair(at, normalY, rockMaskA, rockMaskB, wantRock, wantGround, earth = null) {
      const atN = shadeAt(at)
      const slow = slowNoise(atN).toVarying()
      const huge = slow.x
      const big = mx_noise_float(atN.mul(ROCK_NOISE.broad)).toVarying()
      const mid = mx_noise_float(atN.mul(ROCK_NOISE.mid)).toVar()
      // Evaluate Kalraith obsidian mask in fragment space from existing interpolated `at` on lava
      // worlds only (0 extra @location vertex varyings so cave-rock stays <= 16 inter-stage outputs;
      // gated at runtime by uKalraithObs so cave-rock-lava adds zero new pipelines and skips on Obsidian).
      const kalraithObs = biomeLava
        ? Fn(() => {
          const o = float(0).toVar()
          If(uKalraithObs.greaterThan(0.5), () => {
            o.assign(evalKalraithObsidian(at))
          })
          return o
        })().toVar()
        : null
      const slope = float(1).sub(normalY).toVar()
      const grit = float(0).toVar()
      const snow = biomeSnow ? float(0).toVar() : null
      if (biomeSnow) {
        const needSnow = snowLine.lessThan(10000).and(slope.lessThan(0.5))
        If(wantGround.or(needSnow), () => {
          grit.assign(mx_noise_float(atN.mul(ROCK_NOISE.fine)))
        })
        If(needSnow, () => {
          const sIn = at.y.add(big.mul(22)).add(mid.mul(6)).add(huge.mul(16).add(grit.mul(3)).mul(uBlend)).toVar()
          If(sIn.greaterThan(uSnowParams.x), () => {
            snow!.assign(smoothstep(uSnowParams.x, uSnowHi.x, sIn).mul(float(1).sub(smoothstep(0.22, 0.5, slope))))
          })
        })
      } else {
        If(wantGround, () => {
          grit.assign(mx_noise_float(atN.mul(ROCK_NOISE.fine)))
        })
      }

      const cliff = float(1).toVar()
      const rockInit = vec3(0).toVar()
      const groundInit = vec3(0).toVar()
      const needRockStrata = select(wantRock, float(1), float(0)).toVar()
      If(wantGround, () => {
        const sh = smoothstep(CLIFF.slopeLo, CLIFF.slopeHi, slope)
        const wSlope = huge.mul(CLIFF.huge).add(big.mul(CLIFF.broad)).add(grit.mul(CLIFF.fine)).mul(uBlend).mul(sh)
        const x = slope.add(mid.mul(uBlend.mul(CLIFF.midBlend).add(CLIFF.mid))).add(wSlope)
        cliff.assign(smoothstep(uBlendParams.x, uBlendHi.x, x))
        if (earth && biomeGreen) cliff.mulAssign(earth.oneMinus())
        If(cliff.greaterThan(0.001), () => { needRockStrata.assign(1) })
      })
      If(needRockStrata.greaterThan(0.5), () => {
        const strata = sin(at.y.mul(0.3).add(big.mul(7)).add(mid.mul(2.5))).mul(0.5).add(0.5)
        rockInit.assign(mix(pal.rockDark, pal.rockLight, strata.mul(0.22).add(mid.mul(0.45)).add(0.35)))
      })
      If(wantGround, () => {
        const soilCol = vec3(0).toVar()
        If(cliff.lessThan(0.999), () => {
          // The land's own ground, as it lies beside it: the plain soil drew a pale strip behind every sill (#1364).
          if (earth && biomeGreen) {
            soilCol.assign(mouthEarth(uMouthEarth, mid, grit))
          } else if (plantTurf()) {
            const water = inlandWaterAt(at).toVar()
            soilCol.assign(alpinePlantSoil(at.y, mix(at.y, water.y, water.x).toVar(), mix(summit, zTop, zOn).toVar(), float(0), float(0), big, mid, grit,
              smoothstep(0.08, 0.83, sunDir.y).mul(sunDaylight).toVar())
              // The land's grain is a photograph. Two fields of noise stand in for it here, with no texture read.
              .mul(float(1).add(mx_noise_float(atN.mul(5.3)).mul(0.5)).add(grit.mul(0.55)).max(0.3)))
          } else soilCol.assign(mix(pal.groundDark, pal.groundLight, smoothstep(-1.1, 1.1, huge.mul(0.9).add(big.mul(0.45)).add(mid.mul(0.25)))))
          groundInit.assign(soilCol)
        })
        If(cliff.greaterThan(0.001), () => {
          // Alpine's hills wear photographed granite, more than twice as light as the plain rock deep in a cave. The stone next
          // to the hill has its mean tone, broken by noise: with its own it stood as a dark wall behind every lip (#1364).
          const hillRock = plantTurf()
            ? vec3(0.45, 0.39, 0.325).mul(mix(0.5, 1.6, smoothstep(-0.4, 0.45, mid.mul(0.3).add(grit.mul(0.35)).add(mx_noise_float(atN.mul(2.3)).mul(0.4)).add(mx_noise_float(atN.mul(6.7)).mul(0.3))))).toVar()
            : rockInit
          const rockMix = select(cliff.greaterThanEqual(0.999), hillRock, mix(soilCol, hillRock, cliff)).toVar()
          groundInit.assign(rockMix)
          const screeAmt = cliff.mul(float(1).sub(cliff)).mul(4).mul(uScree).mul(0.7).toVar()
          If(screeAmt.greaterThan(0.001), () => {
            const stones = smoothstep(-0.6, 0.7, grit.add(mid.mul(0.6)))
            const talus = mix(soilCol.mul(0.88), hillRock.mul(1.1), stones)
            groundInit.assign(mix(rockMix, talus, screeAmt))
          })
        })
      })

      const macroMul = rich
        ? (() => {
          const m1 = slow.y
          const m2 = slow.z
          const warm = m2.mul(0.07).mul(uMacro).toVar()
          return vec3(float(1).add(warm), 1, float(1).sub(warm)).mul(m1.mul(0.1).mul(uMacro).add(1)).toVar()
        })()
        : null

      const rockOut = vec3(0).toVar()
      const groundOut = vec3(0).toVar()
      Loop({ start: 0, end: 2, type: 'int', condition: '<' }, ({ i }) => {
        const isRock = i.equal(0)
        const active = select(isRock, wantRock, wantGround)
        If(active, () => {
          const c = select(isRock, float(1), cliff).toVar()
          const rm = select(isRock, rockMaskA, rockMaskB).toVar()
          const col = select(isRock, rockInit, groundInit).toVar()
          const rockAmount = float(0).toVar()
          If(rm.greaterThan(BASALT.min), () => {
            const basalt = mix(pal.darkRockA, pal.darkRockB, smoothstep(-0.8, 0.8, big.mul(0.7).add(mid.mul(0.3))))
            const basaltEdge = rm.add(big.mul(BASALT.broad).add(mid.mul(BASALT.mid)).mul(uBlend).mul(rm.mul(float(1).sub(rm)).mul(4)))
            const clamped = basaltEdge.mul(float(BASALT.base).add(smoothstep(BASALT.lo, BASALT.hi, slope).mul(BASALT.gain))).clamp(0, 1)
            col.assign(mix(col, basalt, clamped))
            rockAmount.assign(clamped)
          })
          If(isRock, () => {
            const dy = aboveWaterAt(at).toVar()
            If(dy.lessThan(5.0), () => {
              col.assign(mix(col, pal.shore, float(1).sub(smoothstep(0, 5, dy)).mul(0.4)))
            })
          }).Else(() => {
            const strand = aboveWaterAt(at).add(big.mul(3.5).add(mid.mul(1.6)).add(grit.mul(0.5)).mul(uBlend)).toVar()
            If(strand.lessThan(uBlendHi.y), () => {
              col.assign(mix(col, pal.shore, float(1).sub(smoothstep(uBlendParams.z, uBlendHi.y, strand)).mul(0.9)))
            })
          })
          if (macroMul) {
            col.mulAssign(macroMul)
            col.assign(mineralAccent(at, col, c, big, mid, slow))
          }
          if (biomeAlpine) {
            If(isRock.not().and(alpine.greaterThan(0.5)), () => {
              const zIn = at.y.add(big.mul(18)).add(huge.mul(30).add(mid.mul(5)).mul(uBlend)).toVar()
              If(zIn.greaterThan(uSnowParams.z), () => {
                const zVal = smoothstep(uSnowParams.z, uSnowHi.y, zIn)
                const tundra = mix(color(0x8a8452), color(0x6f6a5c), smoothstep(-0.4, 0.6, mid))
                col.assign(mix(col, tundra, zVal.mul(float(1).sub(c))))
              })
            })
          }
          if (biomeLava) col.mulAssign(float(1).sub(glow.mul(rm).mul(0.28)))
          if (kalraithObs) {
            // Kalraith obsidian province tint on cavern/tunnel ground patches & collars (#690/#662/#696).
            const obs = kalraithObs.toVar()
            If(obs.greaterThan(0.005), () => {
              const shadeT = smoothstep(-0.85, 0.85, big.mul(0.6).add(mid.mul(0.4)))
              const obsGround = mix(color(KALRAITH_OBSIDIAN_COLORS.groundDark), color(KALRAITH_OBSIDIAN_COLORS.groundLight), shadeT)
              const obsCliff = mix(color(KALRAITH_OBSIDIAN_COLORS.rockDark), color(KALRAITH_OBSIDIAN_COLORS.rockLight), shadeT)
              const obsCol = mix(obsGround, obsCliff, max(c, rockAmount.mul(0.75)))
              col.assign(mix(col, obsCol, obs.mul(0.92)))
            })
          }
          if (snow) col.assign(mix(col, snowColour, snow))
          If(isRock, () => { rockOut.assign(col) }).Else(() => { groundOut.assign(col) })
        })
      })
      return { rockBase: rockOut, groundCol: groundOut }
    },
    groundColourShared(at, normalY, rockMask, rockOnly) {
      return getSharedGroundFn()(at, normalY, rockMask, float(rockOnly ? 1 : 0))
    },
    groundBedColour(at) {
      // Underwater seabed is level (normalY = 1 -> cliff = 0), rockMask = 0, and below sea level
      // (alpine/snow/lava = 0): exact soil + shore strand + macro warmth/mineralAccent without
      // cliff strata, scree, basalt, alpine tundra, snow, or lava branches (#151).
      return Fn(() => {
        const atN = shadeAt(at).toVar()
        const slow = slowNoise(atN).toVar()
        const huge = slow.x
        const big = mx_noise_float(atN.mul(ROCK_NOISE.broad)).toVar()
        const mid = mx_noise_float(atN.mul(ROCK_NOISE.mid)).toVar()
        const grit = mx_noise_float(atN.mul(ROCK_NOISE.fine)).toVar()
        const col: GroundNode = mix(
          pal.groundDark,
          pal.groundLight,
          smoothstep(-1.1, 1.1, huge.mul(0.9).add(big.mul(0.45)).add(mid.mul(0.25))),
        ).toVar()
        const strand = aboveWaterAt(at).add(big.mul(3.5).add(mid.mul(1.6)).add(grit.mul(0.5)).mul(uBlend)).toVar()
        If(strand.lessThan(uBlendHi.y), () => {
          col.assign(mix(col, pal.shore, float(1).sub(smoothstep(uBlendParams.z, uBlendHi.y, strand)).mul(0.9)))
        })
        if (rich) {
          const warm = slow.z.mul(0.07).mul(uMacro).toVar()
          col.assign(col.mul(slow.y.mul(0.1).mul(uMacro).add(1)).mul(vec3(float(1).add(warm), 1, float(1).sub(warm))))
          col.assign(mineralAccent(at, col, float(0), big, mid, slow))
        }
        // A Sierra lake's bed is its dark wet silt, darker with depth (#1237). Without this, pondweed
        // rooted two metres down faded at its foot into the pale shore strand and stood on white blocks.
        If(uSierraLakeBed.greaterThan(0.5), () => {
          const above = aboveWaterAt(at).toVar()
          const submerged = float(1).sub(smoothstep(-0.18, 0.06, above))
          col.assign(mix(col, lakeBedMean(above.negate(), mid, grit), submerged))
        })
        return col
      })()
    },
    groundSurface(at, normalY, rockMask, opts = { alpine: true, snow: true, lava: true }, plantGround) {
      if (opts.turf && plantGround) {
        // Same natural turf as the land. Reuse the three noise fields and
        // the lake height, skipping the generic cliff, gravel and snow mix.
        const atN = shadeAt(at).toVar()
        const broad = mx_noise_float(atN.mul(0.012)).toVar()
        const mid = mx_noise_float(atN.mul(0.09)).toVar()
        const fine = mx_noise_float(atN.mul(0.7)).toVar()
        const packed = max(rockMask.negate(), 0).toVar()
        const hollow = floor(packed).mul(1 / 255).toVar()
        const canopy = packed.fract().mul(2)
        const sunward = smoothstep(0.08, 0.83, plantGround.xyz.dot(sunDir)).mul(sunDaylight).toVar()
        const water = inlandWaterAt(at).toVar()
        const yW = mix(at.y, water.y, water.x).toVar()
        const top = mix(summit, zTop, zOn).toVar()
        const col = alpinePlantSoil(at.y, yW, top, hollow, canopy, broad, mid, fine, sunward)
        return { col, roughness: float(0.9) }
      }
      // Default opts keep all biomes active for non-subscribing callers across world switches;
      // subscribing consumers (GroundCover) pass look.activeGroundBiomes and rebuild on change.
      // Alpine plants store cavity and canopy below zero in the rock channel.
      // Neither field is basalt when the photographic pack is off.
      const rock = opts.alpine && plantGround ? max(rockMask, 0) : rockMask
      const g = ground(at, normalY, rock, false, opts)
      // As buildRoughness zones natural ground: soil 0.9, basalt 0.52, cliff rock 0.8, snow 0.42.
      let roughness: GroundNode = mix(float(0.9), float(0.52), g.rockAmount)
      roughness = mix(roughness, float(0.8), g.cliff.mul(float(1).sub(g.rockAmount)))
      if (opts.snow) roughness = mix(roughness, float(0.42), g.snow)
      return { col: g.col, roughness }
    },
    footGround(at, reading, layers) {
      const n = vec3(reading.normal)
      const atN = shadeAt(at).toVar()
      const above = aboveWaterAt(at).toVar()
      // The granitic valley replaces the whole base colour, including its shore. The shared
      // foot map rebuilds on a turf change, so it need not compile both ground shaders (#1310).
      if (layers.alpine && plantTurf()) {
        const big = mx_noise_float(atN.mul(ROCK_NOISE.broad)).toVar()
        const mid = mx_noise_float(atN.mul(ROCK_NOISE.mid)).toVar()
        const fine = mx_noise_float(atN.mul(ROCK_NOISE.fine)).toVar()
        const sunward = smoothstep(0.08, 0.83, n.dot(sunDir)).mul(sunDaylight).toVar()
        const lying = vec4(0).toVar()
        If(zSnowOn.greaterThan(0.5), () => {
          lying.assign(zoneSnow(at, n, zTop, reading.cavity, big, mid, fine, zLine, zSoft, zAspect, zIce, zHold, zScour, zLedge,
            uGlacialPhases, float(0.5)))
        })
        const land = pbrAlpineSurface(
          at, atN, vec3(0), vec3(0), n, summit, reading.cavity, big, mid, fine, smoothstep(0, 1, above), sunward,
          reading.canopy, zTop, zOn, zTalusU, zTintU, lying, false, float(0), inlandWaterAt(at), true,
        )
        const turf = mix(land.colour, zoneSnowColour(lying, n, sunDir, mid, fine), lying.x.mul(zSnowOn)).toVar()
        return coverShade ? coverShade(at, turf) : turf
      }
      const g = ground(at, n.y, float(reading.rock).toVar(), false, { alpine: !!layers.alpine, snow: !!layers.alpine, lava: !!layers.fire, volcanicBands: false })
      const cliff = float(g.cliff).toVar(), big = float(g.big).toVar(), mid = float(g.mid).toVar(), fine = float(g.grit).toVar()
      // The drawn ground's fine grit takes this much of its colour on average.
      const out = vec3(g.col).mul(0.96).toVar()
      const place = { y: at.y, big, mid, fine, cliff, rockAmount: g.rockAmount }
      if (layers.fire) {
        If(uKalraithObs.greaterThan(0.5), () => {
          const obsidian = exposedGlass(at.y, n.y, reading.rock, evalKalraithObsidian(at))
          paintObsidian(out, obsidian, place)
          out.assign(applyFireHistory(out, at, cliff, float(0), mid, fine, obsidian))
        })
      }
      if (layers.badlands) {
        If(uBadlands.greaterThan(0.5), () => { paintBadlandsProvinces(out, evalBadlandsProvinces(at), place) })
      }
      if (layers.alpine) {
        // The valley's ground is painted whole by its texture pack. Without the pack (terrain.pbrRocks off)
        // the ground is another function of many of the pixel's own nodes, and the foot keeps the base colour.
        // Under its crowns the ground is shade and needle litter, and a foot without them stands there bright.
        const can = float(reading.canopy).toVar()
        If(uGranitic.lessThan(0.5), () => {
          paintForestFloor(out, can, smoothstep(0.08, 0.72, can).mul(float(1).sub(cliff.clamp(0, 1))).toVar(), mid, fine)
        })
      }
      // Grass and flowers shade the soil round a foot as they shade the ground beside it.
      if (coverShade && !layers.glacial) out.assign(coverShade(at, out))
      if (layers.shore) {
        // The granitic valley's natural bank darkens toward its water by itself, as buildColour has it.
        const wet = shoreWetAt(above, atN, big, mid).mul(select(uGranitic.greaterThan(0.5), float(0), float(1))).toVar()
        If(wet.greaterThan(0.001), () => {
          out.assign(wetGround(out, wet))
        })
      }
      if (layers.glacial) {
        If(uGlacial.greaterThan(0.5), () => {
          const signals = glacialSignals(at.xz.mul(uInvWorldSize), uGlacialPhases, smoothstep(0, 1, above)).toVar()
          const rock = glacialRock(signals.x.add(signals.y), vec2(mid, fine))
          const held = glacialHoldNode(float(1).sub(n.y), big, mid, fine, reading.cavity).toVar()
          out.assign(glacialLand(out.mul(rock.tint).mul(rock.balance), glacialSnowColour(n, sunDir, big, mid, fine, reading.cavity),
            glacialMilkyIce(glacialInhomogeneity(signals)), signals.y.mul(held), signals.x.mul(held), float(0)))
        })
      }
      return out
    },
    openGround(normalY, rockMask, badlands) {
      // Not `p` itself: the terrain's own pixels read slope and grain from its baked map, which no other mesh has.
      const g = ground(p.toVar(), normalY, rockMask, false, { alpine: false, snow: false, lava: false })
      const close = curCloseGrain
      const col = Fn(() => {
        const out = vec3(g.col).mul(g.grit.mul(0.08).add(0.96)).toVar()
        out.mulAssign(float(1).add(close.y.mul(GRAIN_ALBEDO).mul(step(1.5, uGeology))))
        if (badlands) {
          paintBadlandsProvinces(out, makeBadlandsProvinces(), { y: p.y, big: g.big, mid: g.mid, fine: g.grit, cliff: g.cliff, rockAmount: g.rockAmount }, undefined, {
            // Level ground is not moved by a fault, but its bands end where the ground's round it do. The caller keeps
            // this material until the next world, and a phone that climbs a level gets its broken beds before that.
            shift: float(0), broken: uBandBreak,
          })
        }
        return out
      })()
      const roughness = mix(mix(float(0.9), float(0.52), g.rockAmount), float(0.8), g.cliff.mul(float(1).sub(g.rockAmount)))
      // As buildNormal's height for level ground, in metres.
      const height = g.mid.mul(0.5).add(g.grit.mul(0.1).mul(resolved(0.7))).mul(invHermite(camDist, 40, 1 / 180)).add(close.x).mul(uRelief)
      return {
        col, roughness,
        normal: view => Fn(() => {
          const n = vec3(view).toVar(), h = float(height).toVar()
          const sx = positionView.dFdx().toVar(), sy = positionView.dFdy().toVar()
          const r1 = sy.cross(n).toVar(), r2 = n.cross(sx), det = sx.dot(r1).toVar()
          return det.abs().mul(n).sub(det.sign().mul(r1.mul(h.dFdx()).add(r2.mul(h.dFdy())))).normalize()
        })(),
      }
    },
    setDetail(share) {
      const next = groundTier(share)
      if (next === tier) return
      tier = next
      applyRich()
    },
    drawCoveredMinimal(draw) {
      const previous = tier
      tier = 0
      try { applyRich(); draw() }
      finally { tier = previous; applyRich() }
    },
    setLavaBanks() {
      if (banks) return
      banks = true
      if (!biomeLava) return
      surfaces.clear()
      // As in setCoverShade: a colour-only rebuild would drop the world's ground pack (#926).
      if (biomeLayeredPack) { rebuild(); return }
      const effectiveGeo = geologyOn && !(biomeGranitic && biomePbrRocks)
      material.colorNode = buildColour(effectiveGeo)
      material.roughnessNode = buildRoughness(shadedNormal, effectiveGeo)
      applyBank()
      surfaces.set(surfaceKey(), snapshot())
      redraw()
    },
    setCoverShade(fn) {
      coverShade = fn
      surfaces.clear()
      // A colour-only rebuild would drop the shared granite, or the world's ground pack (#926),
      // over the finished hillside while leaving its normals on the old graph.
      if (biomeGranitic || biomeLayeredPack) { rebuild(); return }
      const effectiveGeo = geologyOn && !(biomeGranitic && biomePbrRocks)
      material.colorNode = buildColour(effectiveGeo)
      material.roughnessNode = buildRoughness(shadedNormal, effectiveGeo)
      applyBank()
      surfaces.set(surfaceKey(), snapshot())
      redraw()
    },
    setLake(x, z, radius, surface) {
      if (!Number.isFinite(x + z + radius + surface)) return
      lake.value.set(x, z, radius, surface)
      uLakeInvReach.value = radius > 0 ? 1 / (radius * 1.7) : 0
    },
    setSea(level) {
      if (!Number.isFinite(level)) return
      sea.value = level
    },
    setInlandWater(bodies, data) {
      hasSea = !!data && !data.settings.dry && !isLandlocked(data.settings)
      basins = []
      if (data) {
        const ice = Math.fround(alpineIceLine(data, waterSeaFrozen.value))
        for (const b of [data.lava?.lake, ...(data.lava?.pools ?? [])]) {
          if (b && Math.fround(b.surface) >= ice) basins.push(new THREE.Vector4(b.x, b.z, b.radius, b.surface))
        }
      }
      const n = Math.min(INLAND_WATER_MAX, bodies.length)
      for (let i = 0; i < INLAND_WATER_MAX; i++) {
        const b = bodies[i]
        ;(inlandWater.array[i] as THREE.Vector4).set(i < n ? b.x : 0, i < n ? b.z : 0, i < n ? b.radius : 0, i < n ? b.surface : -1000)
      }
      inlandCount.value = n
    },
    setSun(dir, daylight) {
      if (!Number.isFinite(dir.x + dir.y + dir.z + daylight)) return
      if (dir.x === lastSunX && dir.y === lastSunY && dir.z === lastSunZ && daylight === lastDaylight) return
      const lenSq = dir.x * dir.x + dir.y * dir.y + dir.z * dir.z
      if (!(lenSq > 1e-12)) return
      lastSunX = dir.x; lastSunY = dir.y; lastSunZ = dir.z; lastDaylight = daylight
      sunDir.value.copy(dir).normalize()
      sunDaylight.value = daylight
    },
    get hasSnow() { return biomeSnow },
    get groundBiomeKey() {
      return `${biomeSnow ? '-snow' : ''}${biomeAlpine ? '-alpine' : ''}${biomeLava ? '-lava' : ''}${plantTurf() ? '-turf' : ''}`
    },
    get activeGroundBiomes() {
      return { alpine: biomeAlpine, snow: biomeSnow, lava: biomeLava, turf: plantTurf(), glacial: biomeGlacial, green: biomeGreen }
    },
    onSnowChange(listener) {
      snowListeners.add(listener)
      return () => { snowListeners.delete(listener) }
    },
    onGroundBiomeChange(listener) {
      groundBiomeListeners.add(listener)
      return () => { groundBiomeListeners.delete(listener) }
    },
    dispose() {
      stopMaterialSettings()
      stopPbrState()
      stopRoadStyle()
      stopMicroEnable?.()
      snowListeners.clear()
      groundBiomeListeners.clear()
      surfaces.clear()
      if (!sharedRoadField) roadField.dispose()
      material.dispose()
    },
  }
}
