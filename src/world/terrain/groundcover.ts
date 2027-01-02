/**
 * Ground cover: grass and small flowers round the camera, different on each kind of world.
 * What grows on each world is in `flora.ts`; this file draws it.
 *
 * How it is drawn. Each layer is one mesh of N x N instances laid on a grid of cells that
 * scrolls with the camera, like a treadmill: a slot always shows the cell nearest the camera
 * whose index matches it, so when the camera moves only the rows that scrolled are
 * recomputed. What grows in a cell is decided by an integer hash of the cell, so it is the
 * same for every player and repeats exactly at the world's edge. Blades are placed, turned,
 * swayed by the wind and thinned out with distance in the vertex shader. Purely visual: no
 * collision, and vehicles drive through it.
 *
 * How plants are made to grow out of the ground rather than sit on it:
 *  - each plant fades from the ground's own colour at its root (the terrain material's
 *    `groundColour`, evaluated at the plant's foot) to its own colour at the tip
 *  - it is lit with the ground's normal, so a tuft on a shaded slope is as dark as the slope
 *  - its base is darkened, and the ground under dense growth is darkened and tinted
 *    toward the plants (a coverage map the terrain material samples through `setCoverShade`)
 *  - far away, plants thin out one by one and their colour sinks back toward the ground's,
 *    so no ring shows where they stop
 *  - glow is confined to hearts and tips, faint by day and stronger at night
 *
 * With the preview `terrain.vegBlend` on (issue #330, vegBlend.ts) the root is exactly the
 * ground: its colour and roughness there with no shade on it, each vertex seated on the slope,
 * the plant's colour eased in per pixel, shade just above the root in dense growth, a soft
 * shade on the ground under a lone plant, and light through the tips. Off, the cover is drawn
 * as shipped: the same shader takes either path by a uniform, so the switch builds nothing.
 */
import { lodDitherKeep, lodFadeNode } from '../lod/lodFadeNode'
import { lodFadeSeconds } from '../lod/lodTransitions'
import { RUT_HALF_TRACK } from './ruts'
import { plateClearings, singerClearings } from '../chime/sites'
import { captureGroundCoverReach, effectiveGroundCoverGridN } from '../../core/captureLimits'
import { longFrames } from '../../core/longFrames'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { resolvedQualityProfile } from '../../core/quality'
import { spaceBaseBare } from '../architecture/baseFootprint'
import { nearCavern } from './caves/cavernLayout'
import * as THREE from 'three/webgpu'
import { alpineForestFloorSampler, forestOccupancy } from './forest'
import type { TerrainData } from './generate'
import { SceneryOccupancy } from './sceneryOccupancy'
import { groveFloor, type GroveFloor } from './groveFernSites'
import { SceneryCatalog } from './sceneryCatalog'
import {
  Fn, If, attribute, cameraPosition, cameraViewMatrix, cos, float, fract, inverseSqrt, mix, normalView, normalize, renderGroup, sin, storage, texture, time, uint,
  uniform, uniformArray, varying, vec2, vec3, vec4, vertexIndex, wgslFn,
} from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import { markRange } from '../../fx/updateRanges'
import { registerPrePassSkip } from '../../core/prePassSkip'
import { defineParam, params, worldLavaAltitude } from '../../../shared/params'
import { nearestImage, wrapCoord, wrapDelta } from '../../../shared/wrap'
import type { System } from '../../core/Game'
import { markStaticCurveTree } from '../curve'
import { FLORA, floraForLook, type Ground, type LayerSpec, type Plant, type PlantShape, matchFarShape, setTint, unit } from './flora'
import { lavaSurfaceAt, riverProfileAt } from './lava'
import { BANK_RISE, RIVER_MARGIN } from '../water/riverBed'
import { bankAllowsPlant, bankMarginNow } from './lavaBanks'
import type { TrailMap } from './goatTrails/lines'
import { KIND_VOLCANIC, LOOK_ALPINE, worldSeaKind } from './settings'
import { RIVER_WIDEN, waterRiverLines } from '../water/falls'
import { inlandWaterFor, terrainBlendWidth, type GroundNode, type TerrainMaterial } from './material'
import { pbrRocksActive } from './pbrTerrainPacks'
import { ROCK_THRESHOLD, ROCK_THIN_BAND, terrainRockField, type RockField } from './rockCover'
import { seamShift } from './seamShift'
import { hash2, phash2, pperlin, smoothstep, subSeed } from './noise'
import { ZONE_WIND, zoneTop } from './elevationZones'
import { zoneSnowAspect, zoneSnowHold, zoneSnowLine, zoneSnowOn, zoneSnowSoftness, zoneTalusAmount, zoneTint, zoneWindScour } from './elevationZonesShader'
import { LOOK_GLACIAL } from './glacialFields'
import { evalTerrainSnowCover, shaderNoise3, zoneSnowCover, type TerrainSnowQuery } from './snowCover'
import { terrainSnowHeight } from './alpineIce'
import { outdoorMinimum } from './alpineCliffs/surface'
import { cachedCavity, sampleCavity } from './cavity'
import { alpineRevision } from './settings'
import { ALPINE_VALLEY_START, alpineAscentActive, alpineLandscapeEnabled, alpineValleyActive, alpineValleyCover } from './alpineValley'
import { bakeCanopyCover } from './canopyCover'
import { alpineCanopyLine } from './alpineCanopy'
import { SIERRA_PLANT_HEIGHT, SIERRA_TREE_LINE, freshwaterLakesOf, isMultiLakeWorld, nearestFreshwaterLake, sierraBankCover, sierraForestActive, sierraPad, sierraZoneSite, type SierraZoneSite } from './forestLayout'
import { sierraBasinFrame, type SierraBasinFrame } from './glacialBasinFrame'
import { isFreshwaterWorld, usesGlacialBasinPasses } from './worldTraits'
import { paddleClearings, prepareSierraRootContacts, shadeSceneryContacts, sierraShoreBoulderProximity, type ShoreBoulderProximity } from './sceneryFootprints'
import { makeSierraShoreField, SIERRA_FLOOR_SUPPORT, SIERRA_SHINGLE_DRY, sierraDryFootprint, sierraFloorCover } from './glacialShore'
import { seaLevel, seaSettled } from '../seaLevel'
import { distanceToPolylineCapped } from './raster'
import { archPierPositions } from './archLayout'
import { PAD_VEGETATION_CLEAR, PAD_VEGETATION_FEATHER } from './roadConstants'
import type { HeightSampler } from './sampler'
import { permitsRoot } from './surface'

// Registered in settings.ts, which has no renderer imports, so planet recipes, tests and
// the server can set it without loading this file.
import { paletteFor } from './palettes'
import { terrainFloraHue, terrainFloraSeed, terrainFlowers, terrainGroundCover, terrainNightLife, terrainRoadStyle } from './settings'
import { prevailingWindHeading, prevailingWindStrength } from '../weather/wind'
import { storminess } from '../weather/params'
import { SWISH_CELL, SWISH_N, SwishField, coverSwishBend, coverSwishRise, trackFootNode, type Footprint } from './swish'
import { coverTrackTurn, coverWheelPrints, wheelFootprints, wheelTrail, type PrintWheel, type WheelTrail } from '../flora/wheelPrints'
import { retire } from '../../core/retire'
import type { SliceStep } from '../../core/sliced'
import { deviceClassSync } from '../../core/device'
import { terrainCavityAO, fireflyGlades, hoverJumpGrassRadius, vegBlend, vegContactShade, wildflowers } from '../../../shared/previewParams'
import {
  CLUMP_SHADE, CLUMP_SHADE_AT, CLUMP_SHADE_TOP, PUDDLE_DEPTH, PUDDLE_REACH, ROOT_SHARPNESS, type PuddleField, blendU, clumpShadeNode, puddleShadeNode,
  TREE_GROUND, currentFootGround, plantFootColour, puddles, rootMixNode, seatDropNode, syncVegBlend, useMattePlantLighting, useRoughPlantLighting,
} from './vegBlend'
import { setSunWall } from '../sky/terminatorNodes'
import { landSunlightHere } from '../weather/terrainShade'
import { MIRE_LOOK } from '../weather/mireSporeVeil'
import { aboveLiquid, flyReeds, mireFlyMaterial } from './mireFireflies'
import { FireflyScare, applyFireflyParams, fireflies, fireflyMaterial } from './fireflies'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { type BenchGround, bakeBenchGround, benchEdgeAt } from './alpineGeo/benchGround'
import { terrainBenchGround } from '../../../shared/previewParams'
import { onCaptureClock } from '../../core/clock'
import { floraAt, type FloraHere } from './scatter'
import { GroundTiles, markPainted } from './groundTiles'
import { GpuGrassCompute, GPU_GRASS_MIN_DENSITY, gpuGrassSupported, type ComputeRendererLike, type GpuGrassStats } from './gpuGrassCompute'
export const groundCover = terrainGroundCover

export const groundCoverShade = defineParam({
  id: 'terrain.groundCoverShade', label: 'Ground darkened under grass', group: 'Terrain', scope: 'world', default: 1, min: 0, max: 1, step: 0.05,
})

/**
 * No plant on any world stands taller than this, in metres, whatever its shape or scale:
 * the owner's rule is grass and small flowers only, nothing that reads as a tree, palm,
 * shrub or cactus. Enforced where plants are placed, so a new shape cannot break it.
 */
export const MAX_PLANT_HEIGHT = 0.6

/** The highest point of a plant shape at scale 1, in metres. */
export function plantTop(geometry: THREE.BufferGeometry): number {
  const p = geometry.getAttribute('position')
  let top = 0
  for (let i = 0; i < p.count; i++) top = Math.max(top, p.getY(i))
  return top
}

/**
 * For each ground cover layer on a planet (by its look): its tallest plant before and after
 * the height cap, sampled over many cells. For tests and reports.
 */
export function coverHeights(look: number, treeLine = 100): { top: number; tallest: number; capped: number }[] {
  const layers = floraForLook(look).layers(treeLine)
  return layers.map((spec) => {
    // A layer of several shapes reports its tallest: each shape is capped by its own top.
    const tops = layerShapes(spec).map((shape) => plantTop(shape.geometry))
    let top = 0, tallest = 0, capped = 0
    const out: Plant = { scale: 0, r: 1, g: 1, b: 1, lx: 0, lz: 0, shape: 0 }
    for (let h = 0; h < 30000; h++) {
      for (const patch of [0.2, 0.5, 0.7, 0.9]) {
        out.scale = 0; out.shape = 0
        spec.grow({
          x: 0, z: 0, y: 1, patch, region: patch, rock: 0, flow: patch > 0.6 ? 1 : 0,
          clumpD: 0.2, clump: patch, outX: 1, outZ: 0, treeLine, pocket: patch,
        }, (h * 2654435761) >>> 0, out)
        const t = tops[out.shape] ?? tops[0]
        if (t * out.scale > tallest) { tallest = t * out.scale; top = t }
        // The soft cap in Layer.plantCell never exceeds the hard one used here.
        capped = Math.max(capped, t * Math.min(out.scale, MAX_PLANT_HEIGHT / t))
      }
    }
    return { top: top || tops[0], tallest, capped }
  })
}

/** A layer's shapes: its own, or the several a `grow` rule picks between (LayerSpec.shapes). */
export function layerShapes(spec: LayerSpec): PlantShape[] {
  const shapes = spec.shapes ?? [{ geometry: spec.geometry, far: spec.far }]
  // A far shape shows the colour and cover of its full shape, so a plant does not darken where it changes (#1035).
  for (const shape of shapes) if (shape.far) matchFarShape(shape.geometry, shape.far)
  return shapes
}

/** Flower pockets: the wavelength in metres of the noise that gathers a meadow's flowers (Ground.pocket). */
export const POCKET = 18

/** Nothing grows within this height of the sea level: the largest wave crest plus 0.3 m. */
const SHORE_MARGIN = 1.8

/** Beside a made road nothing grows within this distance of its centreline, in metres. */
const ROAD_CLEAR = 7.5

/**
 * Beside a worn track (two wheel ruts RUT_HALF_TRACK either side of the centreline, worn
 * ground fading out by 3.6 to 5 m): short grass on the crown between the ruts, bare ruts,
 * and growth thinning back in from TRACK_RUTS to TRACK_CLEAR.
 */
const TRACK_CROWN = 0.6
/** Bare ground to 0.75 m past the ruts' line, as it was when they ran 1.3 m out (issue 531). */
const TRACK_RUTS = RUT_HALF_TRACK + 0.75
const TRACK_CLEAR = 4.5

/** Whether this planet's roads are drawn as worn tracks: its palette, unless the shared slider overrides it. */
export function roadsAreTracks(look: number): boolean {
  const style = Math.round(terrainRoadStyle.value)
  return style === 2 || (style === 0 && paletteFor(look).track > 0)
}

/** Distance to the nearest road centreline at a wrapped world point, interpolated between grid points. */
function roadDistAt(data: HeightSampler['data'], wx: number, wz: number, half = data.size * 0.5, invCell = 1 / data.cell, maxF = data.resolution - 1.001): number {
  const n = data.resolution
  const fx = Math.max(0, Math.min(maxF, (wx + half) * invCell))
  const fz = Math.max(0, Math.min(maxF, (wz + half) * invCell))
  const ix = Math.floor(fx), iz = Math.floor(fz), tx = fx - ix, tz = fz - iz
  const r = data.roadDist, i = iz * n + ix
  const a = r[i] + (r[i + 1] - r[i]) * tx
  const b = r[i + n] + (r[i + n + 1] - r[i + n]) * tx
  return a + (b - a) * tz
}

/**
 * Ground cover by height zone on revised Alpine worlds (#762): full in the valley and montane bands,
 * thinning through the subalpine, a little left in sheltered spots at the tree limit, none on the
 * rock band or the snow. The zones are the trees' own (elevationZones.ts, sierraZoneSite).
 */
export function zoneCoverShare(site: Pick<SierraZoneSite, 'point' | 'shelter'>): number {
  const { zone, within } = site.point
  switch (zone) {
    case 'valley': case 'montane': return 1
    case 'subalpine': return 1 - 0.6 * within
    case 'treeLimit': return 0.35 * (1 - within) * (0.7 + 0.6 * smoothstep(0.1, 0.6, site.shelter))
    default: return 0
  }
}

/**
 * zoneCoverShare over a world, sampled on an 8 m lattice and blended between its corners, so
 * every layer's cells share a few lattice samples instead of each sampling the slope ring.
 */
/**
 * How much of the subalpine and tree-limit turf grows by zone (#762): it rises through the
 * subalpine, is full at the tree limit, fades out across the lower rock band, none under snow.
 */
export function zoneTundraShare(site: Pick<SierraZoneSite, 'point'>): number {
  const { zone, within } = site.point
  switch (zone) {
    case 'subalpine': return smoothstep(0.1, 0.9, within)
    case 'treeLimit': return 1
    case 'rock': return 1 - smoothstep(0.05, 0.45, within)
    default: return 0
  }
}

/** The height-zone fields the lake world's cover reads at a point (zoneFloorField). */
export interface ZoneFloor {
  /** Share of the meadow's own cover (zoneCoverShare). */
  share: number
  /** Share of the subalpine and tree-limit turf (zoneTundraShare). */
  tundra: number
  /** 0..1 how scoured the ground is: exposed, and windward on a slope or on a crest. */
  scour: number
  /** 0..1 lee or sheltered: where cushions and heath gather. */
  lee: number
  /** 0..1 how snow-free the ground is at this point (0 on snow cover, 1 on bare ground; #826). */
  snowFree: number
}

/**
 * The zone fields over a world, sampled on an 8 m lattice and blended between its corners, so
 * every layer's cells share a few lattice samples instead of each sampling the slope ring. Wind
 * and scour follow elevationZones.ts (ZONE_WIND, sierraZoneSite) as the ground colour does.
 */
export function zoneFloorField(data: TerrainData, heightAt: (x: number, z: number) => number, snowF16 = false,
  heightAndNormalAt?: (x: number, z: number, n: { x: number; y: number; z: number }) => number): (x: number, z: number, out: ZoneFloor) => void {
  const top = zoneTop(data)
  const cavityField = cachedCavity(data)
  // The zoned snow as the ground draws it (#807): the bands above are fixed, but the drawn line wanders down north
  // faces, hollows and lee drifts, where grass and flowers stood on snow. Read once per lattice point.
  const snowLine = zoneSnowLine.value, snowSoft = zoneSnowSoftness.value, snowAspect = zoneSnowAspect.value
  const snowHold = zoneSnowHold.value, snowScour = zoneWindScour.value, snowOn = zoneSnowOn.value > 0.5
  const maskSeed = subSeed(data.seed, 71)
  const cells = Math.max(1, Math.round(data.size / 8))
  const spacing = data.size / cells, half = data.size * 0.5
  const cache = new Map<number, Float32Array>()
  const at = (ix: number, iz: number): Float32Array => {
    ix = ((ix % cells) + cells) % cells; iz = ((iz % cells) + cells) % cells
    const key = iz * cells + ix
    let v = cache.get(key)
    if (v === undefined) {
      const x = ix * spacing - half, z = iz * spacing - half, y = heightAt(x, z)
      const site = sierraZoneSite(heightAt, x, y, z, top, maskSeed)
      const d = 6
      const gx = (heightAt(x + d, z) - heightAt(x - d, z)) / (2 * d), gz = (heightAt(x, z + d) - heightAt(x, z - d)) / (2 * d)
      const len = Math.sqrt(gx * gx + gz * gz + 1), nx = -gx / len, nz = -gz / len
      const facing = nx * ZONE_WIND[0] + nz * ZONE_WIND[1]
      let ring = 0
      for (let k = 0; k < 8; k++) ring += heightAt(x + Math.cos(k * Math.PI / 4) * 14, z + Math.sin(k * Math.PI / 4) * 14)
      const crest = smoothstep(0.6, 1.6, y - ring / 8)
      const exposed = 1 - smoothstep(0.05, 0.15, site.shelter)
      const scour = exposed * Math.max(smoothstep(0.03, 0.09, site.slope) * smoothstep(0.05, 0.3, -facing), crest)
      v = new Float32Array([zoneCoverShare(site), zoneTundraShare(site), scour, Math.max(smoothstep(0.05, 0.3, facing), site.shelter)])
      if (cache.size >= 16384) cache.clear()
      cache.set(key, v)
    }
    return v
  }
  // Snow, on its own 2 m lattice: drawn patches are ten metres across on broken ground, so the 8 m lattice and its
  // 6 m normal missed most of them (#807 diagnosis: surfaceAt said snow where the share was still 0.5). Lazily
  // computed and only above the lowest possible snow line.
  const SNOW_STEP = 2
  const snowCells = Math.max(1, Math.round(data.size / SNOW_STEP)), snowSpacing = data.size / snowCells
  const snowCache = new Map<number, number>()
  const snowN = { x: 0, y: 1, z: 0 }
  const lowestSnow = snowLine - snowAspect - 0.08 - snowSoft * 2
  const snowFreeAt = (ix: number, iz: number): number => {
    ix = ((ix % snowCells) + snowCells) % snowCells; iz = ((iz % snowCells) + snowCells) % snowCells
    const key = iz * snowCells + ix
    let v = snowCache.get(key)
    if (v === undefined) {
      v = 1
      const x = ix * snowSpacing - half, z = iz * snowSpacing - half
      // The normal surfaceAt reads (the sampler's), so cover and footing agree; a finite difference otherwise.
      let y: number
      if (heightAndNormalAt) y = heightAndNormalAt(x, z, snowN)
      else {
        y = heightAt(x, z)
        const d = 1
        const gx = (heightAt(x + d, z) - heightAt(x - d, z)) / (2 * d), gz = (heightAt(x, z + d) - heightAt(x, z - d)) / (2 * d)
        const len = Math.sqrt(gx * gx + gz * gz + 1)
        snowN.x = -gx / len; snowN.y = 1 / len; snowN.z = -gz / len
      }
      if (y / top > lowestSnow) {
        const cav = sampleCavity(cavityField, data.size, data.cell, x, z)
        const snow = zoneSnowCover(x, y, z, snowN.x, snowN.y, snowN.z, top, cav,
          shaderNoise3(x * 0.012, y * 0.012, z * 0.012, snowF16), shaderNoise3(x * 0.09, y * 0.09, z * 0.09, snowF16),
          shaderNoise3(x * 0.7, y * 0.7, z * 0.7, snowF16), snowLine, snowSoft, snowAspect, snowHold, snowScour)
        v = 1 - smoothstep(0.32, 0.5, snow)
      }
      if (snowCache.size >= 65536) snowCache.clear()
      snowCache.set(key, v)
    }
    return v
  }
  const snowFree = (x: number, z: number): number => {
    if (!snowOn || !(top > 1)) return 1
    const fx = (wrapCoord(x, data.size) + half) / snowSpacing, fz = (wrapCoord(z, data.size) + half) / snowSpacing
    const ix = Math.floor(fx), iz = Math.floor(fz), tx = fx - ix, tz = fz - iz
    const a = snowFreeAt(ix, iz), b = snowFreeAt(ix + 1, iz), c = snowFreeAt(ix, iz + 1), d = snowFreeAt(ix + 1, iz + 1)
    return (a + (b - a) * tx) + ((c + (d - c) * tx) - (a + (b - a) * tx)) * tz
  }
  return (x: number, z: number, out: ZoneFloor): void => {
    const fx = (wrapCoord(x, data.size) + half) / spacing, fz = (wrapCoord(z, data.size) + half) / spacing
    const ix = Math.floor(fx), iz = Math.floor(fz), tx = fx - ix, tz = fz - iz
    const a = at(ix, iz), b = at(ix + 1, iz), c = at(ix, iz + 1), d = at(ix + 1, iz + 1)
    const blend = (k: number) => (a[k] + (b[k] - a[k]) * tx) + ((c[k] + (d[k] - c[k]) * tx) - (a[k] + (b[k] - a[k]) * tx)) * tz
    out.share = blend(0); out.tundra = blend(1); out.scour = blend(2); out.lee = blend(3)
    const free = snowFree(x, z)
    out.snowFree = free
    if (out.share > 0 || out.tundra > 0) {
      out.share *= free; out.tundra *= free
    }
  }
}

/** zoneCoverShare over a world (zoneFloorField's share alone), for tests and reports. */
export function zoneCoverField(data: TerrainData, heightAt: (x: number, z: number) => number): (x: number, z: number) => number {
  const field = zoneFloorField(data, heightAt)
  const out: ZoneFloor = { share: 0, tundra: 0, scour: 0, lee: 0, snowFree: 1 }
  return (x, z) => { field(x, z, out); return out.share }
}

/**
 * Share of the meadow's plants that a redwood grove leaves out, times the grove's shade (forest.ts,
 * groveShade, the floor's `grove`). Over 1, so the interior holds no meadow grass at all and the
 * grass comes back across the same edge the ferns and the litter thin over.
 */
const GROVE_FLOOR_BARE = 1.15

/** Plants count as near a river, pool or shore within this many metres of its edge. */
const FLOW_REACH = 35
const INV_FLOW_REACH = 1 / FLOW_REACH

/** Grass clumps: one per cell of this size, its centre jittered inside the cell. Divides every tile size. */
export const CLUMP = 3.2

/**
 * The coverage map: one texel per cell of the shading layer (the main grass), indexed the
 * same way as its treadmill slots, so the terrain can sample it with world position and
 * repeat wrapping. Every world's shading layer must use this grid.
 */
const SHADE_N = 176
const COVER_TILE = 16
const COVER_TILES = SHADE_N / COVER_TILE
const SHADE_SPACING = 0.8
const SHADE_REACH = SHADE_N * SHADE_SPACING * 0.5

const UP = new THREE.Vector3()

/** `g` modulo `n`, never negative. */
const wrapIndex = (g: number, n: number): number => { const r = g % n; return r < 0 ? r + n : r }

/**
 * Where the coverage map's grid stands against the world's cells after the camera has been carried
 * across a seam (#784): a world cell `g` of the shading grid is texel `(g + x, g + z) mod SHADE_N`.
 * Shared by every layer and read by the shaders as `coverShift` (texels / SHADE_N).
 */
interface CoverOffset { x: number; z: number }
/** The coverage map's offset for the shaders, in texture coordinates (texels / SHADE_N); one ground cover at a time. */
const coverShift = uniform(new THREE.Vector2())

// ---------------------------------------------------------------------------------------
// One scrolling layer
// ---------------------------------------------------------------------------------------

/** Camera cells are snapped to blocks this size, so rows are recomputed a few times a second, not every frame. */
const BLOCK = 8

/**
 * Replanting is spread over frames: all layers together spend about this long on it each
 * frame, in milliseconds. Measured on a desktop, replanting every row a block crossing
 * scrolled in one frame took 3 ms often and 45 to 54 ms when the layers' blocks lined
 * up, which is a visible hitch at driving speed. The rows that scroll in are at the far edge,
 * where plants have already thinned to nothing, so arriving a few frames late does not show.
 */
const SLICE_MS = 1.2
// Reserve room for the last group of cells and its indivisible instance upload.
const DRIVE_LIMIT_MS = 1.35
const WITH_SHADE_MS = 1.65
/** How many times that long is spent where a brush stroke changed something, until it is planted: about what each of the rebuild's own pieces takes. */
const STROKE_SLICES = 4
/** Cells replanted between looks at the clock (kept tight so multi-layer scrolls obey SLICE_MS, #408). */
const SLICE_CELLS = 16
/** A cell number no slot can stand for: the slot is due for planting (Layer.replant). */
const NO_CELL = -0x40000000

/**
 * What a device can afford to grow. The graphics level picks a row of COVER_LEVELS; the
 * player's own sliders (terrain.groundCover and the rest) apply on top and are never
 * changed by it.
 */
export interface CoverBudget {
  /** Share of the main grass that is planted, 0..1. 0 grows nothing at all. */
  density: number
  /** Share of the full distance plants are drawn to, 0..1. */
  reach: number
  /** Metres out to which plants keep their full shape before the cheaper far one. */
  detailNear: number
  /** Share of the flowers and other small plants that grow, 0..1. */
  flowers: number
  /** Grass bends away from vehicles. */
  bend: boolean
  /** Share of the fireflies and spores that come out at night, 0..1. */
  nightlife: number
}

/**
 * Six rows, cheapest first, for the six graphics levels. Until those land, the three
 * levels in use (safe, mobile, desktop) take rows 0, 2 and 4: see GroundCover.setLevel.
 *
 * | row | meant for                | grows                                                |
 * |-----|--------------------------|------------------------------------------------------|
 * | 0   | crash recovery, 2 GB     | nothing                                              |
 * | 1   | weak phones              | thin grass close by, half the flowers                |
 * | 2   | phones and tablets       | half the grass over 60 percent of the distance       |
 * | 3   | laptops, strong tablets  | most of the grass over 80 percent of the distance    |
 * | 4   | desktops                 | everything                                           |
 * | 5   | strong desktops          | everything, with full shapes out to 40 m             |
 *
 * Measured in headless Chrome in an alpine meadow, row 2 added 156 thousand triangles and
 * 0.4 ms to the median frame, row 4 about 600 thousand triangles (half of them the post
 * chain's second scene pass). Not yet timed on a phone.
 */
export const COVER_LEVELS: readonly CoverBudget[] = [
  { density: 0, reach: 0, detailNear: 0, flowers: 0, bend: false, nightlife: 0 },
  { density: 0.3, reach: 0.45, detailNear: 12, flowers: 0.5, bend: false, nightlife: 0 },
  { density: 0.5, reach: 0.6, detailNear: 18, flowers: 1, bend: true, nightlife: 0.5 },
  { density: 0.8, reach: 0.8, detailNear: 24, flowers: 1, bend: true, nightlife: 0.75 },
  { density: 1, reach: 1, detailNear: 24, flowers: 1, bend: true, nightlife: 1 },
  { density: 1, reach: 1, detailNear: 40, flowers: 1, bend: true, nightlife: 1 },
]

/**
 * A layer with a cheaper far shape (LayerSpec.far) draws the full one out to about this
 * distance, in metres. Each plant changes at its own distance within a fifth of it, so no
 * line shows. Measured in an alpine meadow on a desktop, grass was 960 thousand triangles
 * a frame before this.
 */
const LOD_NEAR = 24
/** The distance in use: the graphics level's `detailNear`. */
let lodNear = LOD_NEAR
const LOD_MARGIN = 3.4
const LOD_MIN_FACTOR = 0.8
// A far tuft may travel a full grass block before the next compaction. Finish fading
// the extra blades inside the closest possible promotion, including hysteresis.
export function grassDetailEnd(near: number): number {
  return Math.max(0, near * LOD_MIN_FACTOR - LOD_MARGIN - BLOCK * SHADE_SPACING)
}
const detailEnd = uniform(grassDetailEnd(LOD_NEAR)).setGroup(renderGroup)

/**
 * The budget as this device's own settings (client scope, never shared), so the graphics
 * level can preset them and a player can fine-tune them under it: the level's table in
 * core/quality.ts lists these ids with the six values from COVER_LEVELS. GroundCover reads
 * them every frame; nothing else should.
 */
export const coverDensity = defineParam({ id: 'cover.density', label: 'Grass density', group: 'Graphics', scope: 'client', default: 1, min: 0, max: 1, step: 0.05 })
export const coverReach = defineParam({ id: 'cover.reach', label: 'Plant draw distance', group: 'Graphics', scope: 'client', default: 1, min: 0, max: 1, step: 0.05 })
export const coverDetail = defineParam({ id: 'cover.detail', label: 'Full plant shapes out to, metres', group: 'Graphics', scope: 'client', default: 24, min: 0, max: 60, step: 1 })
/** Where plants stop at drawn rock and how gradually (#1035). The same on every level, device and channel. */
export const coverRockThreshold = defineParam({
  id: 'cover.rockThreshold', label: 'Rock share where plants stop', group: 'Graphics', scope: 'client',
  default: ROCK_THRESHOLD, min: 0.05, max: 1, step: 0.01,
})
export const coverRockBand = defineParam({
  id: 'cover.rockBand', label: 'Rock share over which plants thin', group: 'Graphics', scope: 'client',
  default: ROCK_THIN_BAND, min: 0, max: 1, step: 0.01,
})
export const coverFlowers = defineParam({ id: 'cover.flowers', label: 'Flower density', group: 'Graphics', scope: 'client', default: 1, min: 0, max: 1, step: 0.05 })
export const coverBend = defineParam({ id: 'cover.bend', label: 'Grass bends under vehicles', group: 'Graphics', scope: 'client', default: true })
export const coverNightLife = defineParam({ id: 'cover.nightLife', label: 'Fireflies and spores', group: 'Graphics', scope: 'client', default: 1, min: 0, max: 1, step: 0.05 })
/**
 * Share of the undergrowth (ferns, low shrubs, rushes, short sward and forest litter, LayerSpec.undergrowth) that is
 * planted, on top of the flowers row. A row of PRESET_TABLE in core/quality.ts by level; only the
 * glacial Alpine lake grows undergrowth today, so every other world is untouched by it.
 */
export const coverUndergrowth = defineParam({ id: 'cover.undergrowth', label: 'Ferns, shrubs, short sward and litter', group: 'Graphics', scope: 'client', default: 1, min: 0, max: 1, step: 0.05 })

/**
 * Where plants start to thin with distance on the glacial Alpine lake (#762), as a share of each
 * layer's reach: each plant is gone somewhere between this and 0.95 of it. Every other world thins
 * from 0.5. A row of PRESET_TABLE in core/quality.ts: later on the levels that can afford it, so banks
 * seen across the water keep their cover. Changes no instance count, only how much of each is drawn.
 */
export const coverLakeThin = defineParam({ id: 'cover.lakeThin', label: 'Lake cover thins from (share of reach)', group: 'Graphics', scope: 'client', default: 0.72, min: 0.5, max: 0.9, step: 0.01 })

/**
 * Share of the subalpine and tree-limit turf, cushions and willow that grows (#762), on top of the
 * undergrowth row. A row of PRESET_TABLE in core/quality.ts (phone Medium 0.4): it keeps phone Medium inside the
 * cover budget up high without thinning the lake's banks.
 */
export const coverTundra = defineParam({ id: 'cover.tundra', label: 'Tundra turf and cushions', group: 'Graphics', scope: 'client', default: 1, min: 0, max: 1, step: 0.05 })

/** The glacial Alpine lake's open meadow grass (#762): 0 leaves only the bank turf, 1 a full sward. */
export const sierraMeadowGrass = defineParam({
  id: 'terrain.sierraMeadowGrass', label: 'Alpine lake meadow grass', group: 'Terrain', scope: 'world', default: 1, min: 0, max: 1.5, step: 0.05,
})
/** The glacial Alpine lake's ferns, low shrubs and forest litter (#762), as a share of their full amount. */
export const sierraUndergrowth = defineParam({
  id: 'terrain.sierraUndergrowth', label: 'Alpine lake ferns, shrubs and litter', group: 'Terrain', scope: 'world', default: 1, min: 0, max: 1.5, step: 0.05,
})

/**
 * Alpine's olive grass (#1080), chosen by the owner on 27 December 2026. The lake meadow's blades were a darker, colder
 * green than the turf they stand in, on soil darkened to match them. 1, the default, brings the average blade to
 * OLIVE_BLADE and halves how far the soil under it is darkened. 0 is the look before it. Every blade is multiplied by
 * the same colour, so dry, middling and moist ground still differ. A room or a saved world that never names it gets the
 * olive. Fitted to the paint of the lake meadow's own clumps and swards, so it is for them alone: other plants, other
 * worlds and Alpine worlds from before the lake valley do not read it.
 */
export const grassTone = defineParam({
  id: 'terrain.grassTone', label: 'Alpine olive grass', group: 'Terrain', scope: 'world', default: 1, min: 0, max: 1, step: 0.05,
})
/**
 * Linear red, green and blue on the blade's own paint. Above 1 lifts it: plant tints are floats from here to the shader.
 * Close to the colour of the turf. A third brighter comes nearer to sunlit turf too, but blades then glow in a tree's
 * shadow, which grass does not take: they read 1.3 times the shaded ground, and 1.25 is the limit.
 */
export const OLIVE_BLADE = [0.975, 0.7125, 1.2] as const
/** What the greens before it average, counted from the grass planted at twelve places: revised lake worlds, then the first ones. */
const MEADOW_GREEN = [[0.5208, 0.651, 0.3981], [0.7253, 0.8203, 0.5393]] as const
const NO_SHADE = new THREE.Color(1, 1, 1)
/** `setTint` for the lake meadow's grass, then `olive` over it. Without one the tint is the green before it. */
function setGrassTint(plant: Plant, hex: number, vary: number, hash: number, olive: readonly number[] | null): void {
  setTint(plant, hex, vary, hash)
  if (!olive) return
  plant.r *= olive[0]
  plant.g *= olive[1]
  plant.b *= olive[2]
}

/** The ids above with their six values by graphics level, in the shape the level's preset table takes. */
export function coverPresetRows(): Record<string, (number | boolean)[]> {
  return {
    [coverDensity.def.id]: COVER_LEVELS.map((r) => r.density),
    [coverReach.def.id]: COVER_LEVELS.map((r) => r.reach),
    [coverDetail.def.id]: COVER_LEVELS.map((r) => r.detailNear),
    [coverFlowers.def.id]: COVER_LEVELS.map((r) => r.flowers),
    [coverBend.def.id]: COVER_LEVELS.map((r) => r.bend),
    [coverNightLife.def.id]: COVER_LEVELS.map((r) => r.nightlife),
  }
}

/** The share of each treadmill's reach that plants are drawn to, by graphics level. Read by the shaders. */
const reachScale = uniform(1).setGroup(renderGroup)
// A fixed 20 m fade can perforate even the nearest flowers on a phone.
const PLANT_BAND = 20
const PLANT_SOLID = 0.6

export function plantCoverage(end: GroundNode, distance: GroundNode): GroundNode {
  const start = end.mul(PLANT_SOLID).max(end.sub(PLANT_BAND))
  return end.sub(distance).div(end.sub(start)).clamp()
}

const SHAPE_BAND = 3
// Keep the inner 40% of even the shortest sward tuft at full width.
const SWARD_BAND = 15
const SWARD_FRACTION = 0.6
// A positive clock leaves 1 for plants already standing at entry, even at the longest fade.
const TIME_OFFSET = 4
const coverTime = uniform(TIME_OFFSET).setGroup(renderGroup)
const cellRate = uniform(1).setGroup(renderGroup)
const thinStart = uniform(0.5).setGroup(renderGroup)
const thinSpan = uniform(0.45).setGroup(renderGroup)
const invReachScale = uniform(1).setGroup(renderGroup)
const hermite = (x: GroundNode, e0: number | GroundNode, invSpan: number | GroundNode): THREE.Node<'float'> => {
  const t = (e0 === 0 ? x.mul(invSpan) : x.sub(e0).mul(invSpan)).clamp(0, 1).toVar()
  return t.mul(t).mul(float(3).sub(t.mul(2)))
}
const invHermite = (x: GroundNode, e1: number | GroundNode, invSpan: number | GroundNode): THREE.Node<'float'> =>
  float(1).sub(hermite(x, e1, invSpan))

/**
 * The wind the grass leans in: the room's prevailing wind from the weather (its heading,
 * and its strength as 0.35 in a calm to 1.6 in a gale), so gusts cross a meadow the way
 * the clouds and the sea are going. `gustPhase` advances faster in a stronger wind.
 */
const windDir = uniform(new THREE.Vector2(0.86, 0.51)).setGroup(renderGroup)
const windAmp = uniform(1).setGroup(renderGroup)
const gustPhase = uniform(0).setGroup(renderGroup)

/** Turns plant colours round the colour wheel (terrain.floraHue). */
const hueTurn = uniform(new THREE.Matrix3()).setGroup(renderGroup)
/** 1 when terrain.floraHue is non-zero; uniform guard skips mat3*vec3 on every grass pixel at default 0. */
const hueOn = uniform(0).setGroup(renderGroup)

/**
 * What presses the grass down: up to four vehicles and two points on the nearest one's
 * trail, each (x, z, radius in metres, how hard 0..1). Unused ones press with 0.
 */
const BENDERS = 6
const benders = Array.from({ length: BENDERS }, () => uniform(new THREE.Vector4(0, 0, 1, 0)).setGroup(renderGroup))
const benderInvSpan = Array.from({ length: BENDERS }, () => uniform(1 / 0.65).setGroup(renderGroup))
/** 1 when at least one hover/jet wash bender has w > 0.001; skips all 6 bender checks on wheeled scenes. */
const anyBender = uniform(0).setGroup(renderGroup)
const TRAIL_TAPS = [[0.22, 0.6], [0.5, 0.3]] as const
const evalBenderFn = Fn(([foot, b, invSpan]: [GroundNode, GroundNode, GroundNode]) => {
  const out = vec3(0, 0, 0).toVar()
  If(b.w.greaterThan(0.001), () => {
    const d = foot.sub(vec2(b.x, b.y)).toVar()
    const d2 = d.dot(d).toVar()
    If(d2.lessThan(b.z.mul(b.z)), () => {
      const invLen = inverseSqrt(d2.max(0.0025)).toVar()
      const len = d2.mul(invLen)
      const wT = b.z.sub(len).mul(invSpan).clamp(0, 1).toVar()
      const w = wT.mul(wT).mul(float(3).sub(wT.mul(2))).mul(b.w).toVar()
      out.assign(vec3(d.x.mul(w.mul(invLen)), d.y.mul(w.mul(invLen)), w))
    })
  })
  return out
}, { foot: 'vec2', b: 'vec4', invSpan: 'float', return: 'vec3' })

/**
 * Tracks left by what touches the ground (wheels, treads, a Zorb): see swish.ts. One map for
 * the module, like the benders, since only one cover is drawn at a time.
 */
const swish = new SwishField()
const swishCentre = uniform(new THREE.Vector2()).setGroup(renderGroup)
const swishShift = uniform(new THREE.Vector2()).setGroup(renderGroup)
// Its render update sends the track map's changed rows to the GPU (swish.ts `upload`) before the
// frame's draws bind it; the value itself is set in `update`.
const swishTop = uniform(1).setGroup(renderGroup).onRenderUpdate(({ renderer }) => { if (renderer) swish.upload(renderer) })
const swishBend = uniform(0).setGroup(renderGroup)
/** How far a plant in a track is laid over at full strength (cover.swishBend 1): 80 degrees. */
const LAY = 1.4
/** Ground vehicles' footprints: half length and half width in metres, by kind. */
const FOOTPRINTS: Record<string, { halfLength: number; halfWidth: number }> = {
  buggy: { halfLength: 1.5, halfWidth: 1.05 }, 'buggy-classic': { halfLength: 1.5, halfWidth: 1.05 }, 'buggy-syn3h': { halfLength: 1.5, halfWidth: 1.05 },
  tank: { halfLength: 2.9, halfWidth: 1.75 },
}
/** What a vehicle tells the grass about itself (Vehicle.ts sets userData.vehicleTouch). */
interface VehicleTouch {
  kind: string; zorbRadius: number; grounded: number
  /** Every wheel or track pod, in the body's frame (Vehicle.getWaterWheels), where the vehicle reports them (issue 533). */
  wheels?: readonly PrintWheel[]
  /** A circle as big as the hull from above, metres (Vehicle.hullPlanRadius): the wash of a vehicle with no wheels (issue 708). */
  hullRadius?: number
}
/** The least radius a hovercraft's or jet's wash flattens grass over, metres: what every such vehicle had before issue 708. */
const WASH_MIN_RADIUS = 1.7

/** A rotation of linear RGB about the grey axis by `degrees`: hue changes, brightness and greys do not. */
export function hueMatrix(degrees: number, out = new THREE.Matrix3()): THREE.Matrix3 {
  const a = degrees * Math.PI / 180, c = Math.cos(a), s = Math.sin(a) / Math.sqrt(3), k = (1 - c) / 3
  return out.set(c + k, k - s, k + s, k + s, c + k, k - s, k - s, k + s, c + k)
}

const PAD_CLEAR_2 = PAD_VEGETATION_CLEAR * PAD_VEGETATION_CLEAR
const PAD_FEATHER_2 = PAD_VEGETATION_FEATHER * PAD_VEGETATION_FEATHER

/** One shape drawn many times: its mesh and the per-plant values the shader reads. */
class Batch {
  readonly mesh: THREE.Mesh
  private readonly geometry: THREE.InstancedBufferGeometry
  private readonly origin: THREE.InstancedBufferAttribute
  private readonly param: THREE.InstancedBufferAttribute
  private readonly tint: THREE.InstancedBufferAttribute
  readonly ground: THREE.InstancedBufferAttribute
  readonly originArr: Float32Array
  readonly paramArr: Float32Array
  readonly tintArr: Float32Array
  readonly groundArr: Float32Array
  readonly fadeArr: Float32Array
  private readonly attrs: readonly THREE.InstancedBufferAttribute[]
  /** Plants written so far in this pass, and last uploaded count. */
  k = 0
  private lastCount = -1
  private layerVisible = true
  /** Holds one plant of no size instead of none, for a covered draw (prepareCovered). */
  private primed = false

  constructor(shape: THREE.BufferGeometry, readonly room: number, material: THREE.Material) {
    const count = room
    // The batch's own geometry over the shape's vertices. Two layers may draw one shape (the ferns
    // on the bank and at the waterline): written on the shape itself, one layer's plants and count
    // replaced the other's, and the ferns blinked out and back as the player drove (#1007).
    const g = new THREE.InstancedBufferGeometry()
    g.name = shape.name
    g.setIndex(shape.index)
    for (const [name, attribute] of Object.entries(shape.attributes)) g.setAttribute(name, attribute)
    g.instanceCount = 0
    this.geometry = g
    this.originArr = new Float32Array(count * 3)
    this.paramArr = new Float32Array(count * 4)
    this.tintArr = new Float32Array(count * 3)
    this.groundArr = new Float32Array(count * 4)
    this.origin = new THREE.InstancedBufferAttribute(this.originArr, 3).setUsage(THREE.StreamDrawUsage)
    this.param = new THREE.InstancedBufferAttribute(this.paramArr, 4).setUsage(THREE.StreamDrawUsage)
    this.tint = new THREE.InstancedBufferAttribute(this.tintArr, 3).setUsage(THREE.StreamDrawUsage)
    this.ground = new THREE.InstancedBufferAttribute(this.groundArr, 4).setUsage(THREE.StreamDrawUsage)
    this.fadeArr = new Float32Array(count * 2)
    const fade = new THREE.InstancedBufferAttribute(this.fadeArr, 2).setUsage(THREE.StreamDrawUsage)
    this.attrs = [this.origin, this.param, this.tint, this.ground, fade]
    g.setAttribute('aCoverFade', fade)
    g.setAttribute('aOrigin', this.origin)
    g.setAttribute('aParam', this.param)
    g.setAttribute('aPlantTint', this.tint)
    g.setAttribute('aGround', this.ground)
    this.mesh = new THREE.Mesh(g, material)
    this.mesh.visible = false
    this.mesh.frustumCulled = false
    this.mesh.matrixAutoUpdate = false
    this.mesh.matrixWorldAutoUpdate = false
    this.mesh.updateMatrix()
    this.mesh.matrixWorld.copy(this.mesh.matrix)
  }

  begin(): void { this.k = 0 }

  /** Add the plant in slot `s` of the layer's slot arrays. */
  add(sO: Float32Array, sP: Float32Array, sT: Float32Array, sG: Float32Array, s: number, born: number, split = 0): void {
    // A shape given a share of the layer's cells (LayerSpec.share) draws no more than that.
    if (this.k >= this.room) return
    const k = this.k++, k3 = k * 3, k4 = k * 4, s3 = s * 3, s4 = s * 4
    this.fadeArr[k * 2] = born
    this.fadeArr[k * 2 + 1] = split
    const O = this.originArr, P = this.paramArr, T = this.tintArr, G = this.groundArr
    O[k3] = sO[s3]; O[k3 + 1] = sO[s3 + 1]; O[k3 + 2] = sO[s3 + 2]
    P[k4] = sP[s4]; P[k4 + 1] = sP[s4 + 1]; P[k4 + 2] = sP[s4 + 2]; P[k4 + 3] = sP[s4 + 3]
    T[k3] = sT[s3]; T[k3 + 1] = sT[s3 + 1]; T[k3 + 2] = sT[s3 + 2]
    G[k4] = sG[s4]; G[k4 + 1] = sG[s4 + 1]; G[k4 + 2] = sG[s4 + 2]; G[k4 + 3] = sG[s4 + 3]
  }

  /**
   * Set when every batch is drawn by one MergedCover: this batch's own mesh is then never drawn
   * or uploaded, and each pass's plants are handed to the merged draw instead.
   */
  merged: ((batch: Batch) => void) | null = null

  /** Whether the layer is shown (Layer.visible). */
  get shown(): boolean { return this.layerVisible }

  /** The shape this batch draws (its vertices, colours and aShape). */
  get shape(): THREE.BufferGeometry { return this.geometry }

  setLayerVisible(on: boolean): void {
    this.layerVisible = on
    if (this.merged) return
    this.mesh.visible = on && this.drawn > 0
  }

  /**
   * Before a covered draw: give a batch with no plants one of no size to draw (#1045). An instanced
   * draw of nothing is never issued, so a kind of plant with none in reach of the spawn pad would
   * have its shader finished in view, when the first one came into reach. The mesh stays hidden
   * until Game shows it for that draw (precompileMeshes), and the next plants written replace this one.
   */
  prepareCovered(): void {
    if (this.merged || this.primed || this.drawn > 0) return
    this.primed = true
    this.paramArr[1] = 0
    this.param.clearUpdateRanges()
    this.param.addUpdateRange(0, this.param.itemSize)
    this.param.needsUpdate = true
    this.geometry.instanceCount = 1
  }

  /** Draw what was added, uploading only that much. Hide empty batches so Three skips per-object render prep. */
  end(): void {
    const count = this.k
    this.primed = false
    this.geometry.instanceCount = count
    if (this.merged) { this.merged(this); return }
    this.mesh.visible = this.layerVisible && count > 0
    if (count === 0 && this.lastCount === 0) return
    const first = this.lastCount < 0
    this.lastCount = count
    if (count === 0 && !first) return
    const upload = Math.max(1, count)
    const attrs = this.attrs
    for (let i = 0; i < attrs.length; i++) {
      const a = attrs[i]
      a.clearUpdateRanges()
      a.addUpdateRange(0, upload * a.itemSize)
      a.needsUpdate = true
    }
  }

  get drawn(): number { return this.primed ? 0 : this.geometry.instanceCount }

  dispose(): void { this.geometry.dispose() }
}

/**
 * Whether a renderer can draw the cover merged: WebGPU (the WebGL fallback mirrors storage buffers
 * in textures that partial updates do not refresh) with storage buffers in the vertex stage.
 */
export function coverMergeSupported(renderer: { backend?: unknown }): boolean {
  const backend = renderer.backend as { isWebGPUBackend?: boolean; device?: { limits?: Record<string, number> } } | undefined
  if (!backend?.isWebGPUBackend) return false
  const limits = backend.device?.limits
  if (!limits) return false
  const vertexStage = limits.maxStorageBuffersInVertexStage
  return (limits.maxStorageBuffersPerShaderStage ?? 0) >= 2 && (vertexStage === undefined || vertexStage >= 2)
}

/** Most rows one MergedCover draws: two per shape (the near disc and an arc of sectors), full and far, of every plant layer of a world. A power of two (the row search halves it). */
export const MAX_COVER_ROWS = 64
/** Sectors round the camera that a batch's plants are sorted into, beyond the near disc. */
const SECTORS = 32
/** Sort keys: the near disc, then the sectors. */
const KEYS = SECTORS + 1
/** Metres round the camera within which plants are always drawn: a sector test there is not worth it. */
const NEAR_DISC = 8
/** The cosine of half a sector: the outer edge pushed out by its inverse touches the arc. */
const SECTOR_HALF_COS = Math.cos(Math.PI / SECTORS)
/** Metres added to the view test, for float rounding between this and the shader. */
const CULL_SLACK = 0.5
/**
 * Cosine and sine of each sector's two edges (s * 4: start cos, sin; then end cos, sin), from the
 * very expressions `sectorHidden` once evaluated on every call, so its corners are the same
 * numbers to the bit; it is asked about every sector of every batch for every camera each frame.
 */
const SECTOR_EDGES = (() => {
  const t = new Float64Array(SECTORS * 4)
  for (let s = 0; s < SECTORS; s++) {
    const a0 = s * (2 * Math.PI / SECTORS) - Math.PI, a1 = a0 + 2 * Math.PI / SECTORS
    t[s * 4] = Math.cos(a0); t[s * 4 + 1] = Math.sin(a0); t[s * 4 + 2] = Math.cos(a1); t[s * 4 + 3] = Math.sin(a1)
  }
  return t
})()
/** Floats per plant in the merged plant buffer: origin, param, tint and ground, a vec4 each. */
const PLANT_FLOATS = 16
/** Floats per shape vertex in the merged shape buffer: position, colour and aShape, a vec4 each. */
const SHAPE_FLOATS = 12

export interface CoverEntry { batch: Batch; shape: THREE.BufferGeometry; reach: number; stands?: LayerSpec['stands'] }

/**
 * Every plant batch of a world in one draw call instead of one per shape: 12 to 17 draws a frame
 * on the cover's worlds, each costing about 0.2 ms on a phone GPU (measured on a Pixel 11 Pro).
 *
 * Instancing draws every instance with the same vertices, so plants of different shapes cannot
 * share an instanced draw. This one is not instanced: it draws, as one run of vertices, each
 * batch's plants in turn, each plant as its shape's vertices. A table row per batch (its first
 * vertex in the run, its first plant in the plant buffer, its shape's vertex count and first
 * vertex in the shape buffer, and its layer's reach terms) lets the vertex shader find, from
 * the vertex's index alone, the plant and the shape vertex it draws. The material reads the very
 * numbers the instanced draws read from their attributes (attributeInputs), so it draws the same
 * plants, vertex for vertex, as the batches would have.
 *
 * Each batch owns a fixed range of the plant buffer, as many plants as it has room for; when a
 * layer rewrites a batch its plants are copied there and only that range is uploaded, in one
 * write where the batches drew four. The shapes are uploaded once.
 *
 * The shader draws a plant only if its origin is in a wide cone ahead of the camera (sizeDist):
 * about a third of the plants round the camera. The rest used to cost every one of their vertices
 * the row search, the plant reads and the view transform before collapsing to nothing. So each
 * batch's plants are sorted, when copied, into a near disc round the camera and 32 sectors
 * beyond it, and just before each draw the rows are laid out for the camera drawing: the disc,
 * and only the sectors where some plant could pass the shader's own test (sectorHidden). The
 * test is on plant origins alone, as the shader's is, so the plants drawn are exactly the ones
 * that were: wind, bending and tracks move vertices after that choice.
 */
export class MergedCover {
  /** Meadows made so far, so each can have a shader name of its own. */
  private static made = 0
  readonly mesh: THREE.Mesh
  private readonly geometry = new THREE.BufferGeometry()
  private batches: Batch[] = []
  private readonly plantAt: Int32Array
  private readonly verts: Int32Array
  private readonly shapeAt: Int32Array
  private readonly reaches: Float64Array
  /** Per batch, how it leaves at the end of its reach (standing). */
  private readonly stands: Float64Array
  /** Per batch: where its plants were sorted round (the camera then), and the farthest plant from there. */
  private readonly centre: Float64Array
  private readonly farR: Float64Array
  /** Per batch, KEYS + 1 starts: the near disc's plants first, then each sector's, then the end. */
  private readonly keyStart: Int32Array
  /** Per batch and key, the lowest and highest plant origin. */
  private readonly keyLow: Float32Array
  private readonly keyHigh: Float32Array
  private readonly plants: THREE.StorageBufferAttribute
  private readonly shapes: THREE.StorageBufferAttribute
  private readonly rows: THREE.Vector4[]
  private readonly reachRows: THREE.Vector4[]
  private readonly material: THREE.MeshStandardNodeMaterial
  /** Rows written for the last draw, and the vertices it drew: for tests and the lab. */
  private rowCount = 0
  private drawn = 0
  private disposed = false
  private readonly sortKey: Uint8Array
  private readonly counts = new Int32Array(KEYS)
  private readonly scratch: Float32Array

  constructor(entries: readonly CoverEntry[], look: TerrainMaterial | null, coverMap: THREE.Texture | null, private readonly camera: THREE.Camera) {
    if (entries.length * 2 > MAX_COVER_ROWS) throw new Error(`a world's cover has ${entries.length} shapes; one draw holds ${MAX_COVER_ROWS >> 1}`)
    const n = entries.length
    this.plantAt = new Int32Array(n); this.verts = new Int32Array(n); this.shapeAt = new Int32Array(n)
    this.reaches = new Float64Array(n)
    this.stands = new Float64Array(n)
    this.centre = new Float64Array(n * 2); this.farR = new Float64Array(n)
    this.keyStart = new Int32Array(n * (KEYS + 1))
    this.keyLow = new Float32Array(n * KEYS); this.keyHigh = new Float32Array(n * KEYS)
    let plants = 0, shapeVerts = 0, room = 0
    for (let i = 0; i < n; i++) {
      this.plantAt[i] = plants; plants += entries[i].batch.room
      room = Math.max(room, entries[i].batch.room)
      const g = entries[i].shape
      this.verts[i] = g.index ? g.index.count : g.getAttribute('position').count
      this.shapeAt[i] = shapeVerts; shapeVerts += this.verts[i]
    }
    this.sortKey = new Uint8Array(room)
    this.scratch = new Float32Array(room * PLANT_FLOATS)
    this.plants = new THREE.StorageBufferAttribute(new Float32Array(Math.max(1, plants) * PLANT_FLOATS), 4)
    this.plants.setUsage(THREE.StreamDrawUsage)
    // Shapes: each vertex's position, colour and aShape, as the batch's draw reads them (a
    // missing attribute reads as zero there too), indexed shapes written out triangle by triangle.
    this.shapes = new THREE.StorageBufferAttribute(new Float32Array(Math.max(1, shapeVerts) * SHAPE_FLOATS), 4)
    this.fill(entries)
    // Rows: (first vertex, first plant, vertices per plant, first shape vertex); unused rows
    // start past any vertex. Reach rows: the row's layer's reach terms, as attributeInputs makes them,
    // and how its plants leave (standing).
    this.rows = Array.from({ length: MAX_COVER_ROWS }, () => new THREE.Vector4(1e9, 0, 1, 0))
    this.reachRows = Array.from({ length: MAX_COVER_ROWS }, () => new THREE.Vector4(1, 5, 1 / 0.47, 0))
    // TSL's array elements are dynamically typed, as everywhere the shaders here index one.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rowsNode: any = uniformArray(this.rows, 'vec4')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const reachNode: any = uniformArray(this.reachRows, 'vec4')
    const plantNode = storage(this.plants, 'vec4').toReadOnly()
    const shapeNode = storage(this.shapes, 'vec4').toReadOnly()
    // Which row this vertex belongs to: the last row starting at or before it, by binary
    // search (row starts never decrease; row 0 starts at 0).
    const found = Fn(() => {
      const at = float(vertexIndex).toVar()
      const row = uint(0).toVar()
      for (let step = MAX_COVER_ROWS >> 1; step >= 1; step >>= 1) {
        If(rowsNode.element(row.add(step)).x.lessThanEqual(at), () => { row.addAssign(step) })
      }
      return row
    })().toVar()
    const rowData = rowsNode.element(found).toVar()
    const rel = vertexIndex.sub(uint(rowData.x)).toVar()
    const per = uint(rowData.z).toVar()
    const plantInRow = rel.div(per).toVar()
    const plant = uint(rowData.y).add(plantInRow).mul(4).toVar()
    const vertex = uint(rowData.w).add(rel.sub(plantInRow.mul(per))).mul(3).toVar()
    const reachRow = reachNode.element(found).toVar()
    const inputs: CoverInputs = {
      born: plantNode.element(plant).w as unknown as CoverF,
      split: plantNode.element(plant.add(2)).w as unknown as CoverF,
      origin: plantNode.element(plant).xyz as unknown as CoverV3,
      param: plantNode.element(plant.add(1)) as unknown as CoverV4,
      plantTint: plantNode.element(plant.add(2)).xyz as unknown as CoverV3,
      groundAttr: plantNode.element(plant.add(3)) as unknown as CoverV4,
      local: shapeNode.element(vertex).xyz as unknown as CoverV3,
      baseColor: shapeNode.element(vertex.add(1)).xyz as unknown as CoverV3,
      trackFoot: shapeNode.element(vertex.add(1)).w as unknown as CoverF,
      shape: shapeNode.element(vertex.add(2)) as unknown as CoverV4,
      drawnReach: reachScale.mul(reachRow.x) as unknown as CoverF,
      invBandReach: invReachScale.mul(reachRow.y) as unknown as CoverF,
      invFarReach: invReachScale.mul(reachRow.z) as unknown as CoverF,
      // Only a world with plants that stand asks: every other world's shader text is what it was.
      ...(entries.some((e) => e.stands) ? { stands: reachRow.w as unknown as CoverF } : {}),
    }
    // A name no other meadow has, kept for this one's life (#1247). three builds one graph for each name
    // and hands it, buffers included, to every material that gives the same one. The graph here holds
    // this meadow's own plants, so under a shared name the next world drew the last world's plants, at
    // the last world's places, and its own ground was bare. The name is not in the shader's text, and
    // three finds a compiled pipeline by that text: the next meadow still compiles nothing (#1133).
    this.material = coverMaterialFrom(inputs, look, coverMap, `:merged${++MergedCover.made}`)
    // Nothing is read per vertex from the geometry, but three's own position node declares the
    // attribute: one zero vertex repeated (stride 0), what three reads in place of a missing one,
    // with no vertex count of its own to cap the draw. Bounds are set so nothing walks it.
    const none = new THREE.InterleavedBuffer(new Float32Array(3), 0)
    this.geometry.setAttribute('position', new THREE.InterleavedBufferAttribute(none, 3, 0))
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity)
    this.geometry.boundingBox = new THREE.Box3(new THREE.Vector3(-Infinity, -Infinity, -Infinity), new THREE.Vector3(Infinity, Infinity, Infinity))
    this.geometry.setDrawRange(0, 0)
    this.mesh = new THREE.Mesh(this.geometry, this.material)
    this.mesh.name = 'groundcover-merged'
    // No later meadow can take this one's graph over, so retire() must not hold the mesh for it.
    this.mesh.userData.ownGraph = true
    this.mesh.visible = false
    this.mesh.frustumCulled = false
    this.mesh.matrixAutoUpdate = false
    this.mesh.matrixWorldAutoUpdate = false
    this.mesh.updateMatrix()
    this.mesh.matrixWorld.copy(this.mesh.matrix)
    // Laid out for the camera that draws it, just before it does.
    this.mesh.onBeforeRender = (_renderer, _scene, camera) => this.layOut(camera)
  }

  /** Draw these batches, and write out their shapes. */
  private fill(entries: readonly CoverEntry[]): void {
    this.batches = entries.map((e) => e.batch)
    const shapeArr = this.shapes.array as Float32Array
    shapeArr.fill(0)
    entries.forEach(({ batch, shape: g, reach, stands }, i) => {
      this.reaches[i] = reach
      this.stands[i] = standing(stands)
      batch.merged = (b) => this.take(i, b)
      const index = g.index, pos = g.getAttribute('position'), col = g.getAttribute('color'), sh = g.getAttribute('aShape')
      for (let v = 0; v < this.verts[i]; v++) {
        const src = index ? index.getX(v) : v, o = (this.shapeAt[i] + v) * SHAPE_FLOATS
        shapeArr[o] = pos.getX(src); shapeArr[o + 1] = pos.getY(src); shapeArr[o + 2] = pos.getZ(src)
        if (col) { shapeArr[o + 4] = col.getX(src); shapeArr[o + 5] = col.getY(src); shapeArr[o + 6] = col.getZ(src); if (col.itemSize > 3) shapeArr[o + 7] = col.getW(src) }
        if (sh) { shapeArr[o + 8] = sh.getX(src); shapeArr[o + 9] = sh.getY(src); shapeArr[o + 10] = sh.getZ(src); shapeArr[o + 11] = sh.getW(src) }
      }
    })
    this.shapes.needsUpdate = true
  }

  /**
   * Take over the cover of the same world after a brush stroke (#542): the same layers planted
   * afresh. The buffers and the material stay, so no program is built while somebody is playing.
   * False, and nothing changed, when these batches would not fit where the last ones were.
   */
  adopt(entries: readonly CoverEntry[]): boolean {
    if (entries.length !== this.batches.length) return false
    if (!entries.every(({ batch, shape: g }, i) => batch.room === this.batches[i].room && (g.index ? g.index.count : g.getAttribute('position').count) === this.verts[i])) return false
    for (const b of this.batches) b.merged = null
    this.keyStart.fill(0)
    this.fill(entries)
    return true
  }

  /**
   * Batch `i` was rewritten: copy its plants into its range, sorted round the camera into the
   * near disc and sectors (sortKey), and upload that.
   */
  private take(i: number, batch: Batch): void {
    const count = batch.drawn
    const cam = this.camera.position, cx = cam.x, cz = cam.z
    this.centre[i * 2] = cx; this.centre[i * 2 + 1] = cz
    const O = batch.originArr, Q = batch.paramArr, T = batch.tintArr, G = batch.groundArr
    const keyOf = this.sortKey, counts = this.counts, ks = i * (KEYS + 1), kl = i * KEYS
    const keyLow = this.keyLow, keyHigh = this.keyHigh
    counts.fill(0)
    keyLow.fill(Infinity, kl, kl + KEYS); keyHigh.fill(-Infinity, kl, kl + KEYS)
    const nearDiscSq = NEAR_DISC * NEAR_DISC
    const invSectorRad = SECTORS / (2 * Math.PI)
    let far = 0
    for (let k = 0; k < count; k++) {
      const k3 = k * 3
      const dx = O[k3] - cx, dz = O[k3 + 2] - cz, r2 = dx * dx + dz * dz, y = O[k3 + 1]
      let key = 0
      if (r2 >= nearDiscSq) {
        key = 1 + Math.floor((Math.atan2(dz, dx) + Math.PI) * invSectorRad)
        if (key > SECTORS) key = SECTORS
        if (r2 > far) far = r2
      }
      // A plant at an unreadable place is drawn with the near disc, which is always drawn.
      if (!(y === y) || !(r2 === r2)) key = 0
      keyOf[k] = key
      counts[key]++
      const idx = kl + key
      if (y < keyLow[idx]) keyLow[idx] = y
      if (y > keyHigh[idx]) keyHigh[idx] = y
    }
    this.farR[i] = Math.sqrt(far)
    let run = 0
    for (let key = 0; key < KEYS; key++) { this.keyStart[ks + key] = run; run += counts[key] }
    this.keyStart[ks + KEYS] = run
    for (let key = 0; key < KEYS; key++) counts[key] = this.keyStart[ks + key]
    const P = this.plants.array as Float32Array, at = this.plantAt[i]
    for (let k = 0; k < count; k++) {
      const o = (at + counts[keyOf[k]]++) * PLANT_FLOATS, k3 = k * 3, k4 = k * 4
      // Reuse the spare components of the origin and tint rows.
      P[o + 3] = batch.fadeArr[k * 2]; P[o + 11] = batch.fadeArr[k * 2 + 1]
      P[o] = O[k3]; P[o + 1] = O[k3 + 1]; P[o + 2] = O[k3 + 2]
      P[o + 4] = Q[k4]; P[o + 5] = Q[k4 + 1]; P[o + 6] = Q[k4 + 2]; P[o + 7] = Q[k4 + 3]
      P[o + 8] = T[k3]; P[o + 9] = T[k3 + 1]; P[o + 10] = T[k3 + 2]
      P[o + 12] = G[k4]; P[o + 13] = G[k4 + 1]; P[o + 14] = G[k4 + 2]; P[o + 15] = G[k4 + 3]
    }
    if (count === 0) return
    markRange(this.plants, at * PLANT_FLOATS, count * PLANT_FLOATS)
    this.plants.needsUpdate = true
  }

  /** Once a frame, after the layers: show the mesh while any batch has plants (the rows are laid out per draw). */
  sync(): void {
    let any = false
    for (let i = 0; i < this.batches.length && !any; i++) { const b = this.batches[i]; any = b.shown && b.drawn > 0 }
    this.mesh.visible = any
  }

  /**
   * Whether no plant in batch `i`'s sector `s` can pass the shader's view test for `view` (the
   * camera's world inverse): (view z <= 2.5 and |view x| <= 5 + 1.85 max(-z, 0)), applied to each
   * plant's origin. The sector, between the near disc and the batch's farthest plant and between
   * its lowest and highest origin, lies inside a prism of eight corners (the outer edge pushed out
   * to touch the arc); if the box round their view positions misses the test, so does every plant.
   */
  private sectorHidden(i: number, s: number, view: ArrayLike<number>): boolean {
    const kl = i * KEYS + 1 + s
    const lo = this.keyLow[kl], hi = this.keyHigh[kl]
    if (!(lo <= hi)) return true
    const cx = this.centre[i * 2], cz = this.centre[i * 2 + 1]
    const rIn = NEAR_DISC, rOut = Math.max(NEAR_DISC, this.farR[i]) / SECTOR_HALF_COS + 0.01
    let xMin = Infinity, xMax = -Infinity, zMin = Infinity
    // Also whether every corner is past the test's right edge, or its left: x beyond both
    // 5 and 5 - 1.85 z (the edge is the larger of the two lines, so past both is a convex
    // region, and a prism with every corner in it lies wholly in it).
    let right = true, left = true
    // The prism's eight corners: four columns (either edge, either radius) at the low and high y.
    // Minima, maxima and the two "every corner" tests do not depend on the order they are visited.
    for (let c = 0; c < 4; c++) {
      const e = s * 4 + (c & 1 ? 2 : 0), r = c & 2 ? rOut : rIn
      const x = cx + SECTOR_EDGES[e] * r, z = cz + SECTOR_EDGES[e + 1] * r
      for (let k = 0; k < 2; k++) {
        const y = k ? hi : lo
        const vx = view[0] * x + view[4] * y + view[8] * z + view[12]
        const vz = view[2] * x + view[6] * y + view[10] * z + view[14]
        if (vx < xMin) xMin = vx
        if (vx > xMax) xMax = vx
        if (vz < zMin) zMin = vz
        const edge = Math.max(5, 5 - 1.85 * vz) + CULL_SLACK
        if (!(vx > edge)) right = false
        if (!(-vx > edge)) left = false
      }
    }
    if (right || left || zMin > 2.5 + CULL_SLACK) return true
    const nearX = xMin <= 0 && xMax >= 0 ? 0 : Math.min(Math.abs(xMin), Math.abs(xMax))
    return nearX > 5 + 1.85 * Math.max(-zMin, 0) + CULL_SLACK
  }

  /** Lay the rows out for `camera`: each batch's near disc and the runs of its sectors it may see. */
  private layOut(camera: THREE.Camera): void {
    const view = camera.matrixWorldInverse.elements, rows = this.rows, reachRows = this.reachRows
    let row = 0, first = 0, written = 0
    const push = (i: number, from: number, to: number) => {
      if (to <= from) return
      if (row + 1 > written) written = row + 1
      const reach = this.reaches[i]
      rows[row].set(first, this.plantAt[i] + from, this.verts[i], this.shapeAt[i])
      reachRows[row].set(reach, 5 / reach, 1 / (0.47 * reach), this.stands[i])
      first += (to - from) * this.verts[i]
      row++
    }
    for (let i = 0; i < this.batches.length; i++) {
      const b = this.batches[i]
      if (!b.shown || b.drawn === 0) continue
      const ks = i * (KEYS + 1)
      // Keys in order: the disc, then sectors; a run of drawn keys is a run of plants. An empty
      // sector holds no plants, so it neither starts nor ends a run. The sectors round the
      // camera's view are one arc, so with the disc that is at most two runs a batch; anything
      // more is drawn whole rather than overflow the table.
      let runFrom = -1, runs = 0
      const start = row, firstBefore = first
      for (let key = 0; key <= KEYS; key++) {
        if (key > 0 && key < KEYS && this.keyStart[ks + key] === this.keyStart[ks + key + 1]) continue
        const shown = key < KEYS && (key === 0 || !this.sectorHidden(i, key - 1, view))
        if (shown && runFrom < 0) runFrom = key
        if (!shown && runFrom >= 0) { push(i, this.keyStart[ks + runFrom], this.keyStart[ks + key]); runFrom = -1; runs++ }
      }
      if (runs > 2) { row = start; first = firstBefore; push(i, 0, this.keyStart[ks + KEYS]) }
    }
    // Rows past the last one kept, including any a batch drawn whole wrote and gave back, would
    // be found by the search: they start past any vertex again.
    for (let r = row, end = Math.max(this.rowCount, written); r < end; r++) rows[r].set(1e9, 0, 1, 0)
    this.rowCount = row
    this.drawn = first
    this.geometry.setDrawRange(0, first)
  }

  /** Plants batch `i` holds, as they are in the plant buffer (sorted by key): for tests. */
  plantsOf(i: number): Float32Array {
    const at = this.plantAt[i] * PLANT_FLOATS, n = this.keyStart[i * (KEYS + 1) + KEYS]
    return (this.plants.array as Float32Array).subarray(at, at + n * PLANT_FLOATS)
  }

  /** The vertex shader's lookup, on the CPU: the row, plant and shape vertex drawn at vertex `v`. For tests. */
  locate(v: number): { row: number; plant: number; vertex: number } {
    let row = 0
    for (let step = MAX_COVER_ROWS >> 1; step >= 1; step >>= 1) if (this.rows[row + step].x <= v) row += step
    const r = this.rows[row], rel = v - r.x, k = Math.floor(rel / r.z)
    return { row, plant: r.y + k, vertex: r.w + (rel - k * r.z) }
  }

  /** Lay the rows out for `camera` now, as the draw would: for tests. */
  layOutFor(camera: THREE.Camera): void { camera.updateMatrixWorld(); this.layOut(camera) }

  /** Vertices of every plant the batches hold, and of those the last layout drew. */
  get heldVertices(): number {
    let n = 0
    for (let i = 0; i < this.batches.length; i++) { const b = this.batches[i]; if (b.shown) n += b.drawn * this.verts[i] }
    return n
  }
  get drawnVertices(): number { return this.drawn }

  dispose(deferMaterial = false): void {
    if (this.disposed) return
    this.disposed = true
    for (const b of this.batches) b.merged = null
    this.mesh.onBeforeRender = () => {}
    // StorageBufferAttributes are bound via storage() nodes rather than BufferGeometry attributes,
    // so geometry.dispose() does not release their WebGPU GPUBuffers on world switch (#408).
    ;(this.plants as THREE.StorageBufferAttribute & { dispose?: () => void }).dispose?.()
    ;(this.shapes as THREE.StorageBufferAttribute & { dispose?: () => void }).dispose?.()
    this.geometry.dispose()
    if (deferMaterial) {
      // Stop live param/biome listeners now, and let retire() free the material with the mesh
      // once the replacement meadow has drawn and reused its pipeline (#1133).
      ;(this.material.userData.stopCoverListeners as (() => void) | undefined)?.()
      const onMeshDispose = () => {
        this.mesh.removeEventListener('dispose', onMeshDispose)
        this.material.dispose()
      }
      this.mesh.addEventListener('dispose', onMeshDispose)
    } else {
      this.material.dispose()
    }
  }
}

type BurrowSites = readonly { x: number; z: number; radius: number }[]

class Layer {
  grove?: SceneryOccupancy
  /**
   * One pair per shape the layer grows: the full shape, and the cheaper one for distant plants
   * where it has one. Most layers have one shape; a meadow's flowers have several, and the
   * cell's `grow` picks between them (Plant.shape).
   */
  private readonly batches: { near: Batch; far: Batch | null; maxScale: number; invMaxScale: number }[]
  /** Which shape each slot grows. */
  private readonly slotBorn: Float32Array
  private readonly slotShape: Uint8Array
  private readonly hasFar: boolean
  private readonly sierra: boolean
  private readonly glacialGrass: boolean
  private readonly glacialStone: boolean
  /** The launch pad in this world's basin frame. */
  private readonly pad: { x: number; z: number; radius: number }
  /** The glacial lake's waterline drifts, which grow down to the shingle's dry line. */
  private readonly glacialEdge: boolean
  /** On the glacial lake, cover may grow on steeper banks than elsewhere. */
  private readonly glacialSlope: boolean
  /** Revised glacial Alpine worlds (revision >= 1) carry denser shoreline undergrowth down to the waterline. */
  private readonly glacialRevised: boolean
  /** Multi-lake freshwater worlds (revision >= 2) anchor shorelines to each lake's own elevation. */
  private readonly multiLake: boolean
  // What each slot holds, by slot. Only slots where something grows are copied to the
  // instance attributes, so empty cells cost nothing to draw: most layers are sparse.
  private readonly slotOrigin: Float32Array
  private readonly slotParam: Float32Array
  private readonly slotTint: Float32Array
  private readonly slotGround: Float32Array
  private readonly cellX: Int32Array
  private readonly cellZ: Int32Array
  private readonly plant: Plant = { scale: 0, r: 1, g: 1, b: 1, lx: 0, lz: 0, shape: 0 }
  /** The painted flora or clear stamp over the cell being grown (scatter.ts floraAt). */
  private readonly floraHere: FloraHere = { clear: false, extra: 0 }
  private readonly ground: Ground = {
    x: 0, z: 0, y: 0, patch: 0, region: 0, rock: 0, flow: 0, clumpD: 0, clump: 0, outX: 0, outZ: 0, treeLine: 0, pocket: 0,
  }
  private filled = false
  /** Where a brush stroke changed something, until all of that is planted again: the lap over it comes before the lap over the rest. */
  private first: GroundTiles | null = null
  /** Filled ahead and never drawn: its first drawing comes at once, like that of a layer filled in one go. */
  private unseen = false
  /** The block-snapped corner of the cells the slots stand for now. */
  private lowX = 0
  private lowZ = 0
  /**
   * The slot a world cell `g` lives in is `(g + slotOffX) mod n` (and z alike). 0 until the camera
   * is carried across a seam, which moves every cell's number by a tile and this by as much the
   * other way, so the slots keep what they hold (#784).
   */
  private slotOffX = 0
  private slotOffZ = 0
  /** Slots still to be checked in a full lap, and where the lap has got to. */
  private fullLeft = 0
  private cursor = 0
  /** Incremental boundary-strip ring queue so block crossings visit only newly entered rows/cols. */
  private readonly queue: Int32Array
  private readonly queued: Uint8Array
  private qHead = 0
  private qTail = 0
  private qCount = 0
  /** O(active) list of slots where something actually grows, so compact() skips empty slots. */
  private readonly activeSlots: Int32Array
  private readonly activePos: Int32Array
  private readonly slotLodMul: Float32Array
  /** Alpine treadmill slots remember near (1) or far (2) until replanted. */
  private readonly slotLod: Uint8Array | null
  private activeCount = 0
  /** Some slot was replanted since the instances were last written. */
  private dirty = false
  /** Where the camera was when the instances were last written. */
  private drawnX = 0
  private drawnZ = 0
  /** Precomputed arch pier circles and noise periods so plantCell avoids per-cell setup. */
  private readonly archPiers: { x: number; z: number; pr2: number; r: number }[] = []
  /** Treadmill-filtered clearance subsets updated only when (lowX, lowZ) shifts by a block. */
  private nearLowX = Number.NaN
  private nearLowZ = Number.NaN
  private readonly nearSpawns: { x: number; z: number }[] = []
  private nearMonument = false
  private nearMonR2 = 0
  private readonly nearArchs: { x: number; z: number; dirX: number; dirZ: number; alongHalf: number; acrossHalf: number }[] = []
  private readonly nearCaves: { x: number; z: number; r2: number }[] = []
  private readonly nearPiers: { x: number; z: number; pr2: number }[] = []
  private readonly nearPools: { x: number; z: number; radius: number }[] = []
  private readonly nearRivers: { bounds: { minX: number; maxX: number; minZ: number; maxZ: number }; points: readonly { x: number; z: number }[]; halfW: number }[] = []
  private hasNearLava = false
  private hasNearCavern = false
  private readonly forestOcc: SceneryOccupancy
  /** Shelf and ledge ground (#820), when the world has benches and their sparse cover is enabled. */
  private bench: BenchGround | null = null
  private readonly cells: number
  private readonly pc: number
  private readonly rc: number
  private readonly kc: number
  private readonly pcInv: number
  private readonly rcInv: number
  private readonly kcInv: number
  private readonly halfSize: number
  private readonly invCell: number
  private readonly maxIdx: number
  private readonly turf?: { cavity: Float32Array; canopy: Float32Array | null }
  private readonly maxRoadF: number
  private readonly invBlockSpacing: number
  private readonly halfN: number
  private readonly clumpPeriod: number
  private readonly clumpSeed: number
  private readonly usesClump: boolean
  private readonly usesPatch: boolean
  private readonly usesRegion: boolean
  private readonly usesFlow: boolean
  private readonly maxRoll22: number
  private readonly maxHeight: number
  /** Full-grid cover cache allocated only when capture ground-cover expands `spec.n > SHADE_N`. */
  private readonly fullCover: Uint8Array | null
  /** The main grass (it shades the ground), night life, or the flowers and other small plants. */
  readonly kind: 'grass' | 'motes' | 'plants'
  /** Planted in proportion to cover.undergrowth as well as the flowers (LayerSpec.undergrowth). */
  get undergrowth(): boolean { return !!this.spec.undergrowth }
  private emptyBound = false
  constructor(
    private readonly spec: LayerSpec, private readonly sampler: HeightSampler, private readonly seed: number,
    material: THREE.Material,
    /** Coverage per slot, written when this is the shading layer. */
    private readonly cover: Uint8Array | null,
    /** Roads on this planet are worn tracks, so growth comes up to them. */
    private readonly tracks = false,
    private readonly mushrooms?: SceneryOccupancy,
    /** Dirty 16x16 tile flags for `cover` (11x11 tiles), set only when a cover byte changes. */
    private readonly coverDirtyTiles: Uint8Array | null = null,
    /** Optional root shade for an eligible cell, even when no grass is planted. */
    private readonly rootCover?: (ground: Ground, hash: number, plant: Plant) => number,
    /** The seeded basin frame (#762): where the lake, islets and pad lie on this world. Identity on revision 0. */
    frame?: SierraBasinFrame,
    /** The coverage map's offset against world cells, shared by every layer (#784). */
    private readonly coverOff: CoverOffset = { x: 0, z: 0 },
    private readonly rockAt?: RockField,
    /** Where the large plants' trunks stand, read at each cell: they can arrive after the cover is planted. */
    private readonly feet?: () => SceneryOccupancy | undefined,
    private readonly trails?: TrailMap,
    /** The same layer before a brush stroke (`holds`): this one goes on with what it had planted. */
    was?: Layer,
  ) {
    this.kind = cover ? 'grass' : spec.motes ? 'motes' : 'plants'
    const glacial = isFreshwaterWorld(sampler.data)
    this.multiLake = glacial && !usesGlacialBasinPasses(sampler.data) && isMultiLakeWorld(sampler.data)
    const primarySpawn = sampler.data.layout.spawns[0]
    this.pad = this.multiLake && primarySpawn ? { x: primarySpawn.x, z: primarySpawn.z, radius: 26 } : sierraPad(frame)
    this.sierra = sierraForestActive(sampler.data)
    this.glacialGrass = this.kind === 'grass' && glacial
    this.glacialStone = spec.forestFloor === 'stone' && glacial
    this.glacialEdge = glacial && spec.forestFloor === 'edge'
    this.glacialSlope = glacial && !spec.motes && spec.forestFloor !== 'stone' && spec.forestFloor !== 'litter'
    this.glacialRevised = glacial && alpineRevision(sampler.data.settings) >= 1
    const count = spec.n * spec.n
    this.fullCover = cover && spec.n !== SHADE_N ? was?.fullCover ?? new Uint8Array(count) : null
    this.slotOrigin = was?.slotOrigin ?? new Float32Array(count * 3)
    this.slotParam = was?.slotParam ?? new Float32Array(count * 4)
    this.slotTint = was?.slotTint ?? new Float32Array(count * 3)
    this.slotGround = was?.slotGround ?? new Float32Array(count * 4)
    // A layer of several shapes holds each in a share of its cells (LayerSpec.share), so
    // five kinds of flower take about the instance memory one kind did.
    const room = spec.shapes ? Math.ceil(count * Math.min(1, spec.share ?? 1)) : count
    this.batches = layerShapes(spec).map((shape) => {
      const maxScale = MAX_PLANT_HEIGHT / Math.max(1e-3, plantTop(shape.geometry))
      return {
        near: new Batch(shape.geometry, room, material),
        far: shape.far ? new Batch(shape.far, room, material) : null,
        // The largest scale the shape may take and stay under MAX_PLANT_HEIGHT.
        maxScale,
        invMaxScale: 1 / maxScale,
      }
    })
    this.hasFar = this.batches.some((b) => b.far)
    this.slotBorn = was?.slotBorn ?? new Float32Array(count).fill(1)
    this.slotShape = was?.slotShape ?? new Uint8Array(count)
    this.slotLodMul = was?.slotLodMul ?? new Float32Array(count)
    this.slotLod = glacial && this.hasFar ? was?.slotLod ?? new Uint8Array(count) : null
    this.cellX = was?.cellX ?? new Int32Array(count)
    this.cellZ = was?.cellZ ?? new Int32Array(count)
    this.queue = was?.queue ?? new Int32Array(count)
    this.queued = was?.queued ?? new Uint8Array(count)
    this.activeSlots = was?.activeSlots ?? new Int32Array(count)
    this.activePos = was?.activePos ?? new Int32Array(count).fill(-1)
    if (was) {
      this.lowX = was.lowX; this.lowZ = was.lowZ
      this.slotOffX = was.slotOffX; this.slotOffZ = was.slotOffZ
      this.activeCount = was.activeCount
      this.first = was.first
      // The lap goes on from here: begun at the first slot at each of many strokes, it would never reach the last.
      this.cursor = was.cursor
    }
    const data = sampler.data
    if (data.settings.look === LOOK_ALPINE && data.settings.alpineRelief === 4 && alpineLandscapeEnabled(data)) {
      this.turf = { cavity: cachedCavity(data).cavity, canopy: bakeCanopyCover(data) }
    }
    this.cells = Math.round(data.size / spec.spacing)
    this.pc = Math.max(1, Math.round(data.size * 0.012))
    this.rc = Math.max(1, Math.round(data.size * 0.004))
    this.kc = Math.max(1, Math.round(data.size / POCKET))
    const invSize = 1 / data.size
    this.pcInv = this.pc * invSize
    this.rcInv = this.rc * invSize
    this.kcInv = this.kc * invSize
    this.halfSize = data.size * 0.5
    this.invCell = 1 / data.cell
    this.maxIdx = data.resolution - 1
    this.maxRoadF = data.resolution - 1.001
    this.invBlockSpacing = 1 / (spec.spacing * BLOCK)
    this.halfN = spec.n * 0.5
    this.clumpPeriod = Math.round(data.size / CLUMP)
    this.clumpSeed = (data.seed * 7 + 5) | 0
    this.usesClump = spec.clumps ?? !spec.motes
    this.usesPatch = spec.patch ?? true
    this.usesRegion = spec.region ?? true
    this.usesFlow = spec.flow ?? true
    this.maxRoll22 = spec.maxRoll22 ?? 1
    this.maxHeight = spec.maxHeight ?? Infinity
    this.forestOcc = forestOccupancy(data)
    this.bench = terrainBenchGround.value > 0 ? bakeBenchGround(data) : null
    if (data.arches && data.arches.length) {
      for (const a of data.arches) {
        const pr = a.pierRadius + 4, pr2 = pr * pr
        for (const pier of archPierPositions(a)) this.archPiers.push({ x: pier.x, z: pier.z, pr2, r: pr })
      }
    }
    // Leave the ash legible and the singer's two walking paths clear (#1095).
    for (const c of [...plateClearings(data), ...singerClearings(data)]) {
      this.archPiers.push({ x: c.x, z: c.z, pr2: c.radius * c.radius, r: c.radius })
    }
  }

  private setActive(s: number, on: boolean): void {
    const pos = this.activePos[s]
    if (on) {
      if (pos < 0) {
        this.activePos[s] = this.activeCount
        this.activeSlots[this.activeCount++] = s
      }
    } else if (pos >= 0) {
      const last = this.activeSlots[--this.activeCount]
      if (pos < this.activeCount) {
        this.activeSlots[pos] = last
        this.activePos[last] = pos
      }
      this.activePos[s] = -1
    }
  }

  private enqueue(s: number, count: number): void {
    if (this.queued[s]) return
    this.queued[s] = 1
    this.queue[this.qTail] = s
    const next = this.qTail + 1
    this.qTail = next === count ? 0 : next
    this.qCount++
  }

  get meshes(): THREE.Mesh[] { return this.batches.flatMap((b) => (b.far ? [b.near.mesh, b.far.mesh] : [b.near.mesh])) }

  /** Every batch, full and far shapes, in drawing order. */
  get allBatches(): Batch[] { return this.batches.flatMap((b) => (b.far ? [b.near, b.far] : [b.near])) }

  /**
   * The first fill, round (camX, camZ), a few cells at a time, before anybody looks. Once it is
   * whole, follow() goes on from it like from any other; stopped halfway, follow() begins again.
   */
  *fillSteps(camX: number, camZ: number, amount: number, treeLine: number, sea: number,
    rivers: ReturnType<typeof waterRiverLines> | undefined): Generator<SliceStep, void> {
    if (this.filled) return
    const { n } = this.spec, count = n * n
    const lowX = this.lowX = Math.floor(camX * this.invBlockSpacing) * BLOCK - this.halfN
    const lowZ = this.lowZ = Math.floor(camZ * this.invBlockSpacing) * BLOCK - this.halfN
    this.refreshNearClearances(lowX, lowZ)
    for (let s = 0; s < count; s++) {
      if (s % 256 === 0) yield
      const j = (s / n) | 0
      const cx = this.cellX[s] = lowX + wrapIndex(s - j * n - lowX - this.slotOffX, n)
      const cz = this.cellZ[s] = lowZ + wrapIndex(j - lowZ - this.slotOffZ, n)
      this.plantCell(s, cx, cz, amount, treeLine, sea, rivers)
    }
    this.fullLeft = this.qHead = this.qTail = this.qCount = 0
    this.queued.fill(0)
    this.filled = this.dirty = this.unseen = true
  }

  /**
   * Bring the slots toward the cells nearest the camera that they stand for, replanting
   * until `deadline` (a performance.now() time; the first fill ignores it, so a new world
   * starts fully planted). Block crossings enqueue only the newly entered rows and columns
   * instead of rescanning all n*n slots, falling back to a full lap on initial fill or teleports.
   * Returns whether the drawn plants changed.
   */
  follow(
    camX: number,
    camZ: number,
    amount: number,
    treeLine: number,
    deadline: number,
    sea: number,
    getRivers: () => ReturnType<typeof waterRiverLines> | undefined,
    compactBudget?: { used: boolean; replantUsed: boolean; strokeFirst: boolean; travel: number },
  ): boolean {
    const { n } = this.spec
    const count = n * n
    const wasFilled = this.filled
    const lowX = Math.floor(camX * this.invBlockSpacing) * BLOCK - this.halfN
    const lowZ = Math.floor(camZ * this.invBlockSpacing) * BLOCK - this.halfN
    // With all the time there is, one lap over everything does it, from its beginning: this one has passed some cells by.
    const unhurried = deadline === Infinity
    if (this.first && (unhurried || !this.filled)) this.lapDone()
    if (!this.filled) {
      this.lowX = lowX
      this.lowZ = lowZ
      this.fullLeft = count
      this.qHead = this.qTail = this.qCount = 0
      this.queued.fill(0)
    } else if (lowX !== this.lowX || lowZ !== this.lowZ) {
      const prevLowX = this.lowX, prevLowZ = this.lowZ
      this.lowX = lowX
      this.lowZ = lowZ
      const dx = lowX - prevLowX, dz = lowZ - prevLowZ
      if (this.fullLeft > 0 || Math.abs(dx) >= n || Math.abs(dz) >= n) {
        this.fullLeft = count
        this.qHead = this.qTail = this.qCount = 0
        this.queued.fill(0)
      } else {
        if (dx !== 0) {
          const x0 = dx > 0 ? prevLowX + n : lowX
          const x1 = dx > 0 ? lowX + n : prevLowX
          for (let x = x0; x < x1; x++) {
            const col = wrapIndex(x + this.slotOffX, n)
            for (let row = 0; row < count; row += n) this.enqueue(row + col, count)
          }
        }
        if (dz !== 0) {
          const z0 = dz > 0 ? prevLowZ + n : lowZ
          const z1 = dz > 0 ? lowZ + n : prevLowZ
          for (let z = z0; z < z1; z++) {
            const row = wrapIndex(z + this.slotOffZ, n) * n
            for (let col = 0; col < n; col++) this.enqueue(row + col, count)
          }
        }
        if (this.fullCover) this.syncInnerCover(lowX, lowZ, prevLowX, prevLowZ)
      }
    }
    let sinceClock = 0
    const hasPending = this.fullLeft > 0 || this.qCount > 0
    // Respect the shared cross-layer frame deadline before starting work in subsequent layers (#408).
    // Initial world fill (!this.filled) runs completely, and the first layer with pending replant
    // cells always gets at least one SLICE_CELLS slice so forward progress holds even at sliceMs = 0.
    // While what a brush stroke changed is being planted in any layer, the rest waits in all of them.
    const waits = this.filled && !unhurried && !this.first && !!compactBudget?.strokeFirst
    const budgetLeft = !waits && (!this.filled || !compactBudget?.replantUsed || performance.now() < deadline)
    const hasWork = budgetLeft && hasPending
    const plantStart = hasWork ? longFrames.start() : 0
    const rivers = hasWork ? getRivers() : undefined
    if (hasWork && (lowX !== this.nearLowX || lowZ !== this.nearLowZ)) {
      this.refreshNearClearances(lowX, lowZ)
    }
    const remLowX = wrapIndex(lowX + this.slotOffX, n)
    const remLowZ = wrapIndex(lowZ + this.slotOffZ, n)
    while (budgetLeft && this.fullLeft > 0) {
      const s = this.cursor
      this.cursor = s + 1 === count ? 0 : s + 1
      this.fullLeft--
      const j = (s / n) | 0, i = s - j * n
      let ox = i - remLowX; if (ox < 0) ox += n
      let oz = j - remLowZ; if (oz < 0) oz += n
      const cx = lowX + ox
      const cz = lowZ + oz
      if (this.filled && this.cellX[s] === cx && this.cellZ[s] === cz) continue
      if (this.first && !this.first.has(cx * this.spec.spacing, cz * this.spec.spacing)) {
        // Left for the next lap. Passing one by takes a small part of the time planting it does.
        if ((sinceClock += 1 / 64) < SLICE_CELLS) continue
        sinceClock = 0
        if (performance.now() >= deadline) break
        continue
      }
      this.cellX[s] = cx
      this.cellZ[s] = cz
      this.plantCell(s, cx, cz, amount, treeLine, sea, rivers)
      this.dirty = true
      if (this.filled && compactBudget) compactBudget.replantUsed = true
      if (this.filled && ++sinceClock >= SLICE_CELLS) {
        sinceClock = 0
        if (performance.now() >= deadline) break
      }
    }
    if (budgetLeft && this.fullLeft === 0) {
      // Spread a new strip over several frames. A diagonal can open sqrt(2)
      // rows per cell travelled. Allow some headroom and at least one row.
      const travel = compactBudget?.travel
      const leave = travel && !this.behind
        ? Math.max(0, this.qCount - Math.max(n, Math.ceil(1.6 * n * travel / this.spec.spacing))) : 0
      while (this.qCount > leave) {
        const s = this.queue[this.qHead]
        const next = this.qHead + 1
        this.qHead = next === count ? 0 : next
        this.qCount--
        this.queued[s] = 0
        const j = (s / n) | 0, i = s - j * n
        let ox = i - remLowX; if (ox < 0) ox += n
        let oz = j - remLowZ; if (oz < 0) oz += n
        const cx = lowX + ox
        const cz = lowZ + oz
        if (this.cellX[s] === cx && this.cellZ[s] === cz) continue
        this.cellX[s] = cx
        this.cellZ[s] = cz
        this.plantCell(s, cx, cz, amount, treeLine, sea, rivers)
        this.dirty = true
        if (compactBudget) compactBudget.replantUsed = true
        if (++sinceClock >= SLICE_CELLS) {
          sinceClock = 0
          if (performance.now() >= deadline) break
        }
      }
    }
    if (hasWork) longFrames.end('terrain.groundCover', plantStart)
    const done = this.fullLeft === 0 && this.qCount === 0
    if (done) this.filled = true
    // The instances are written when a lap that replanted something finishes. They are also
    // written once the camera has moved a margin from where they were last written: plants
    // left out as too far away may have come into reach, and a camera faster than the
    // budget (a low jet) never finishes a lap but still sees what has been replanted.
    const movedDx = camX - this.drawnX, movedDz = camZ - this.drawnZ
    const step = this.compactStep
    if (!(done && this.dirty) && movedDx * movedDx + movedDz * movedDz < step * step) {
      if (done) this.lapDone()
      return false
    }
    // Once a layer has completed its initial fill, stagger extra layers' compact() passes
    // across frames when the shared frame deadline has already elapsed (#408). Always let
    // the first pending layer compact so a fast camera never starves updates.
    if (wasFilled && !this.unseen && compactBudget?.used && performance.now() >= deadline) return false
    const changed = this.dirty
    this.dirty = this.unseen = false
    const compactStart = longFrames.start()
    this.compact(camX, camZ)
    if (compactBudget) compactBudget.used = true
    longFrames.end('terrain.groundCover', compactStart)
    if (done) this.lapDone()
    return changed
  }

  /** What the stroke changed is planted and drawn: now the rest, which may hang on it from further off. */
  private lapDone(): void {
    if (!this.first) return
    this.first = null
    this.fullLeft = this.cellX.length
  }

  /** Write the instances again at the next update: what is drawn changed, not what is planted. */
  redraw(): void { this.dirty = true }

  /**
   * Plant every slot again: how much grows changed, not what. The plants there stay until their
   * slot is reached, and the work keeps to the frame's time like any other replanting.
   */
  replant(): void {
    this.cellX.fill(NO_CELL)
    this.fullLeft = this.cellX.length
    this.qHead = this.qTail = this.qCount = 0
    this.queued.fill(0)
  }

  /** Take away what already grows where these stand. Everything else stays as it is, so nothing is seen to grow back. */
  clearUnder(feet: Pick<SceneryOccupancy, 'overlaps'>): void {
    if (this.spec.motes) return
    // From the end: taking a slot out moves the last one into its place.
    for (let i = this.activeCount - 1; i >= 0; i--) {
      const s = this.activeSlots[i]
      if (!feet.overlaps(this.slotOrigin[s * 3], this.slotOrigin[s * 3 + 2], SceneryCatalog.grass.radius)) continue
      this.setActive(s, false)
      this.writeCover(s, 0)
      this.dirty = true
    }
  }

  /** Take up terrain.benchGround going on or off: plant again on the new rule, with the meshes and material there are. */
  followBench(): void {
    this.bench = terrainBenchGround.value > 0 ? bakeBenchGround(this.sampler.data) : null
    this.replant()
  }

  /** A new layer is planted within each update's time, like one planted again, instead of all at once. */
  plantInPieces(): void { this.replant(); this.filled = true }

  /** Slots still to be planted. */
  get due(): number { return this.fullLeft + this.qCount + (this.first ? this.cellX.length : 0) }

  /** Plant whatever is still due at the next update, however long that takes, as a new layer does. */
  plantAtOnce(): void { if (this.due > 0) this.filled = false }

  /** Whether a layer made of this would hold the very cells this one does, with the same plants in them on the same ground. */
  holds(spec: LayerSpec, seed: number): boolean {
    const mine = this.spec
    return this.filled && this.seed === seed && mine.n === spec.n && mine.spacing === spec.spacing && this.batches.length === (spec.shapes?.length ?? 1)
      && mine.share === spec.share && mine.forestFloor === spec.forestFloor && !mine.motes === !spec.motes && !mine.shade === !spec.shade
  }

  /** What a brush stroke changed is being planted before the rest. */
  get reshaped(): boolean { return this.first !== null }

  get replanting(): boolean { return this.fullLeft > 0 }

  /**
   * Go on with the plants of the layer before a brush stroke, which changed something at `moved`. They are all planted
   * again, there first, within each update's time. Until their turn comes those there stand on the ground as it now is,
   * and what the brush cleared is gone: a tuft at its old height hung in the air over a new hole.
   */
  goOn(moved: GroundTiles): void {
    this.plantInPieces()
    if (moved.empty) return
    const O = this.slotOrigin, { scatter, size } = this.sampler.data
    const paintable = !!scatter?.length && this.kind !== 'motes'
    // From the end: taking a slot out moves the last one into its place.
    for (let i = this.activeCount - 1; i >= 0; i--) {
      const s = this.activeSlots[i], x = O[s * 3], z = O[s * 3 + 2]
      if (!moved.has(x, z)) continue
      if (paintable && floraAt(scatter, size, x, z, this.floraHere).clear) {
        this.setActive(s, false)
        this.writeCover(s, 0)
      } else O[s * 3 + 1] = this.sampler.heightAt(x, z)
    }
    // One stroke may follow another before the first is planted.
    this.first = this.first ? new GroundTiles(size).add(this.first).add(moved) : moved
  }

  /**
   * Write the instances for where the camera is now. Between laps they are rewritten only once the
   * camera has moved a margin, so `drawn` can describe a camera a few metres back; a count taken
   * for a budget calls this first (GroundCover.stats).
   */
  refreshDrawn(camX: number, camZ: number): void {
    if (this.filled) this.compact(camX, camZ)
  }

  /**
   * The camera was carried a whole tile (dx, dz metres) across the world's seam (#784). Planting is
   * a function of the wrapped cell (phash2 over `cells` per tile), so the plants there are these
   * plants: renumber the cells, move what is drawn by the tile and keep every slot, instead of
   * replanting the whole treadmill over several frames (grass and the ground's shading under it
   * vanished for about four frames at every crossing). Returns false if this layer's cells do not
   * divide the tile, in which case it replants as before.
   */
  shiftTile(dx: number, dz: number): boolean {
    const { n, spacing } = this.spec
    const cx = Math.round(dx / spacing), cz = Math.round(dz / spacing)
    if (Math.abs(cx * spacing - dx) > 1e-6 || Math.abs(cz * spacing - dz) > 1e-6) return false
    if (!this.filled) return false
    this.lowX += cx; this.lowZ += cz
    this.slotOffX = wrapIndex(this.slotOffX - cx, n)
    this.slotOffZ = wrapIndex(this.slotOffZ - cz, n)
    const X = this.cellX, Z = this.cellZ, O = this.slotOrigin
    for (let s = 0; s < X.length; s++) { X[s] += cx; Z[s] += cz; O[s * 3] += dx; O[s * 3 + 2] += dz }
    this.nearLowX = Number.NaN; this.nearLowZ = Number.NaN
    this.drawnX += dx; this.drawnZ += dz
    this.dirty = true
    return true
  }

  /** Whether every slot shows the cell it stands for. */
  get settled(): boolean { return this.filled && this.due === 0 }

  get behind(): boolean { return this.qCount > this.spec.n * BLOCK }

  /** Metres left before the camera catches the rows waiting to be planted.
   * A strip across the treadmill has n slots. At a diagonal this errs early. */
  edgeDistance = Infinity
  measureEdge(x: number, z: number): void {
    const { n, spacing } = this.spec
    const dx = x - (this.lowX + this.halfN) * spacing
    const dz = z - (this.lowZ + this.halfN) * spacing
    this.edgeDistance = (this.halfN - this.qCount / n) * spacing - Math.max(Math.abs(dx), Math.abs(dz))
    // A shape change is a second edge, at the near model's range. Once
    // a rewrite is due, only missing rows closer than that take priority.
    if (this.hasFar) {
      const left = this.compactStep - Math.hypot(x - this.drawnX, z - this.drawnZ)
      if (left <= 0) this.edgeDistance = Math.min(this.edgeDistance, lodNear + left)
    }
  }

  /** Distance between writes, also the safety margin on each side of a shape change. */
  private get compactStep(): number {
    if (!this.hasFar) return this.margin
    // Update sparse leaves more often to avoid drawing both forms across a whole
    // block. Keep dense blades on their block cadence to avoid extra uploads.
    if (!this.spec.shade && this.spec.stands === 'leaves') return Math.min(this.margin, SHAPE_BAND)
    return Math.min(this.margin, Math.max(this.margin * 0.5, 6.4))
  }
  private get margin(): number { return BLOCK * this.spec.spacing }

  // A crab may dig under an existing tuft. Omit just the roots inside
  // the opening, leaving the seeded planting intact for when it fills in.
  private mouths: BurrowSites = []
  private readonly buried = new Set<number>()

  setBurrows(sites: BurrowSites): void {
    if (this.kind !== 'grass') return
    this.mouths = sites
    const previous = [...this.buried]
    this.findBuried()
    if (previous.length !== this.buried.size || previous.some(slot => !this.buried.has(slot))) this.redraw()
  }

  private findBuried(): void {
    const { n, spacing } = this.spec
    this.buried.clear()
    for (const { x, z, radius } of this.mouths) {
      const r = radius + .12
      for (let j = Math.floor((z - r) / spacing); j <= (z + r) / spacing; j++) {
        const row = wrapIndex(j + this.slotOffZ, n) * n
        for (let i = Math.floor((x - r) / spacing); i <= (x + r) / spacing; i++) {
          const slot = row + wrapIndex(i + this.slotOffX, n)
          if (this.activePos[slot] < 0) continue
          const dx = this.slotOrigin[slot * 3] - x, dz = this.slotOrigin[slot * 3 + 2] - z
          if (dx * dx + dz * dz < r * r) this.buried.add(slot)
        }
      }
    }
  }

  /** Copy the slots where something grows into the instance attributes, and draw only those. */
  private compact(camX: number, camZ: number): void {
    if (this.mouths.length) this.findBuried()
    const skip = this.buried.size ? this.buried : null
    this.drawnX = camX
    this.drawnZ = camZ
    const { batches, activeCount } = this
    if (activeCount === 0) {
      let allEmpty = true
      for (let b = 0; b < batches.length; b++) {
        if (batches[b].near.drawn !== 0 || (batches[b].far && batches[b].far!.drawn !== 0)) { allEmpty = false; break }
      }
      if (allEmpty) {
        if (this.emptyBound) return
        this.emptyBound = true
        // Ensure initial GPU buffer binding on first empty compact, then skip future empty passes.
        for (let b = 0; b < batches.length; b++) {
          batches[b].near.begin(); batches[b].near.end()
          if (batches[b].far) { batches[b].far!.begin(); batches[b].far!.end() }
        }
        return
      }
    }
    this.emptyBound = false
    // No plant is drawn past 0.95 of the reach (see coverMaterial), so those beyond it are
    // left out: the corners of the square treadmill on every device, and the outer ring
    // on the levels that draw a shorter distance.
    const step = this.compactStep
    const far = this.spec.n * this.spec.spacing * 0.5 * 0.95 * reachScale.value + step
    const far2 = far * far
    const sP = this.slotParam, sO = this.slotOrigin, sT = this.slotTint, sG = this.slotGround, sLod = this.slotLodMul
    const active = this.activeSlots
    const blades = this.spec.stands === 'blades'
    const leaf = this.spec.stands && this.spec.stands !== 'stone'
    const half = SHAPE_BAND / 2
    const lod = this.slotLod
    const shapeOf = this.slotShape
    for (let b = 0; b < batches.length; b++) { batches[b].near.begin(); batches[b].far?.begin() }
    for (let idx = 0; idx < activeCount; idx++) {
      const s = active[idx]
      if (skip?.has(s)) continue
      const s3 = s * 3
      const dx = sO[s3] - camX, dz = sO[s3 + 2] - camZ
      const d2 = dx * dx + dz * dz
      if (d2 > far2) continue
      const shape = shapeOf[s]
      const { near, far: distant } = batches[shape]
      if (leaf && this.slotBorn[s] < 0) {
        this.slotBorn[s] = cellRate.value ? coverTime.value : 1
        this.shadeUntil = coverTime.value + lodFadeSeconds.value
      }
      // The sign selects blade opening instead of the broad leaf screen mask.
      const grass = this.spec.shade || (blades && shape === 0)
      const born = !leaf ? 1 : grass ? -this.slotBorn[s] : this.slotBorn[s]
      if (!distant) {
        near.add(sO, sP, sT, sG, s, born)
        continue
      }
      const centre = lodNear * sLod[s]
      if (lod && grass) {
        // Meadow and sward lose only detail blades. These have already
        // narrowed to zero by this handover (grassDetailEnd).
        const limit = centre + (lod[s] === 1 ? LOD_MARGIN : lod[s] === 2 ? -LOD_MARGIN : 0)
        const useFar = detailEnd.value === 0 || limit <= 0 || d2 > limit * limit
        lod[s] = useFar ? 2 : 1
        const batch = useFar ? distant : near
        batch.add(sO, sP, sT, sG, s, born)
        continue
      }
      // Start opening at the old approach threshold. Keep the cheaper far
      // leaves through one extra half band on either side in case the layer
      // misses its turn. Opposite signs give complementary pixels in reverse too.
      const split = Math.max(half, centre - (lod ? LOD_MARGIN + half : 0))
      const guard = step + (lod ? SHAPE_BAND : half)
      const outer = split + guard, inner = Math.max(0, split - guard)
      const both = d2 >= inner * inner && d2 < outer * outer
      if (d2 < outer * outer) near.add(sO, sP, sT, sG, s, born, both ? split : 0)
      if (d2 >= inner * inner) distant.add(sO, sP, sT, sG, s, born, both ? -split : 0)
    }
    for (let b = 0; b < batches.length; b++) { batches[b].near.end(); batches[b].far?.end() }
  }

  /**
   * Draw the shade each plant near the map's centre leaves on the ground at its foot
   * (vegBlend.ts). `cover` is the shading layer's coverage: where growth is dense the ground
   * is already shaded as a whole, so a plant there leaves only a fifth of its own.
   */
  shadeGround(field: PuddleField, cover: Uint8Array, rowFrom: number, deadline: number): number {
    const O = this.slotOrigin, P = this.slotParam, active = this.activeSlots
    const cx = field.centreX, cz = field.centreZ, r2 = PUDDLE_REACH * PUDDLE_REACH
    const invSpacing = 1 / SHADE_SPACING
    const invRange = 1 / (255 * 0.7)
    const floorOffset = 0.1 / 0.7
    // For dense layers (grass), visit only the treadmill subgrid overlapping PUDDLE_REACH (~20x fewer cells).
    const { n, spacing } = this.spec
    const invLayerSpacing = 1 / spacing
    const gx0 = Math.max(this.lowX, Math.floor((cx - PUDDLE_REACH) * invLayerSpacing) - 1)
    const gx1 = Math.min(this.lowX + n - 1, Math.floor((cx + PUDDLE_REACH) * invLayerSpacing) + 1)
    const gz0 = Math.max(this.lowZ, Math.floor((cz - PUDDLE_REACH) * invLayerSpacing) - 1)
    const gz1 = Math.min(this.lowZ + n - 1, Math.floor((cz + PUDDLE_REACH) * invLayerSpacing) + 1)
    const subCells = gx1 >= gx0 && gz1 >= gz0 ? (gx1 - gx0 + 1) * (gz1 - gz0 + 1) : 0
    if (Number.isFinite(rowFrom) || (this.filled && subCells > 0 && (subCells < this.activeCount || this.activeCount > 512))) {
      const activePos = this.activePos
      const sameGrid = this.cover === cover && n === SHADE_N
      for (let gz = Math.max(rowFrom, gz0); gz <= gz1; gz++) {
        const row = wrapIndex(gz + this.slotOffZ, n) * n
        for (let gx = gx0; gx <= gx1; gx++) {
          const s = row + wrapIndex(gx + this.slotOffX, n)
          if (activePos[s] < 0) continue
          const o3 = s * 3, x = O[o3], z = O[o3 + 2]
          const dx = x - cx, dz = z - cz
          if (dx * dx + dz * dz > r2) continue
          let covByte: number
          if (sameGrid) {
            covByte = cover[s]
          } else {
            const ci = wrapIndex(Math.floor(x * invSpacing) + this.coverOff.x, SHADE_N)
            const cj = wrapIndex(Math.floor(z * invSpacing) + this.coverOff.z, SHADE_N)
            covByte = cover[cj * SHADE_N + ci]
          }
          const raw = covByte * invRange - floorOffset
          const t = raw <= 0 ? 0 : raw >= 1 ? 1 : raw
          field.splat(x, z, P[s * 4 + 1], this.contact(s, dx, dz) * (1 - 0.8 * t * t * (3 - 2 * t)))
        }
        if ((gz & 3) === 0 && gz < gz1 && performance.now() >= deadline) return gz + 1
      }
      return -Infinity
    }
    for (let idx = 0; idx < this.activeCount; idx++) {
      const s = active[idx], o3 = s * 3, x = O[o3], z = O[o3 + 2]
      const dx = x - cx, dz = z - cz
      if (dx * dx + dz * dz > r2) continue
      const ci = wrapIndex(Math.floor(x * invSpacing) + this.coverOff.x, SHADE_N)
      const cj = wrapIndex(Math.floor(z * invSpacing) + this.coverOff.z, SHADE_N)
      const raw = cover[cj * SHADE_N + ci] * invRange - floorOffset
      const t = raw <= 0 ? 0 : raw >= 1 ? 1 : raw
      field.splat(x, z, P[s * 4 + 1], this.contact(s, dx, dz) * (1 - 0.8 * t * t * (3 - 2 * t)))
    }
    return -Infinity
  }

  shadeUntil = 0

  private contact(s: number, dx: number, dz: number): number {
    const { stands, n, spacing, shade } = this.spec
    if (!stands || stands === 'stone') return 1
    const born = this.slotBorn[s]
    if (born < 0) return 0
    const age = cellRate.value ? Math.min(1, (coverTime.value - born) * cellRate.value) : 1
    const reach = n * spacing * 0.5 * reachScale.value
    const pick = (this.slotParam[s * 4] * 1.37) % 1
    const end = (thinStart.value + pick * thinSpan.value) * reach
    const gap = end - Math.sqrt(dx * dx + dz * dz)
    if (shade || (stands === 'blades' && !this.slotShape[s])) {
      const band = shade ? Math.max(SWARD_BAND, reach / 3) : Math.min(SWARD_BAND, SWARD_FRACTION * end)
      const t = Math.min(1, Math.max(0, gap / band))
      return Math.min(age, shade ? t : t * (2 - t * (3 - 2 * t)))
    }
    const start = Math.max(end * PLANT_SOLID, end - PLANT_BAND)
    return age * Math.max(0, Math.min(1, gap / (end - start)))
  }

  updateMireFlies(eye: THREE.Vector3, clock: number, height: (x: number, z: number) => number, surface: (x: number, z: number) => number): void {
    const batch = this.batches[0].near
    if (!batch.drawn) return
    flyReeds(batch, eye, clock, 40 * reachScale.value, height, surface)
    batch.ground.clearUpdateRanges()
    batch.ground.addUpdateRange(0, batch.drawn * 4)
    batch.ground.needsUpdate = true
  }

  set visible(on: boolean) {
    for (let i = 0; i < this.batches.length; i++) {
      this.batches[i].near.setLayerVisible(on)
      this.batches[i].far?.setLayerVisible(on)
    }
  }

  /** How many plants this layer draws now. */
  get drawn(): number { let n = 0; for (const b of this.batches) n += b.near.drawn + (b.far?.drawn ?? 0); return n }

  /** How many of them are drawn with the full shape. */
  get drawnNear(): number { let n = 0; for (const b of this.batches) n += b.near.drawn; return n }

  /** How many plants of each shape this layer draws now, full and far shapes together. */
  get drawnByShape(): number[] { return this.batches.map((b) => b.near.drawn + (b.far?.drawn ?? 0)) }
  /** Slots where something grows, drawn or not (for diagnostics). */
  get planted(): number { return this.activeCount }
  /** The layer's floor form or kind, so diagnostics can name it. */
  get name(): string { return this.spec.forestFloor ?? (this.spec.shade ? 'grass' : this.kind) }

  /** Filter planet-wide clearance lists once per treadmill block shift instead of per grass cell. */
  private refreshNearClearances(lowX: number, lowZ: number): void {
    this.nearLowX = lowX
    this.nearLowZ = lowZ
    const data = this.sampler.data
    const worldSize = data.size
    const halfWorld = this.halfSize
    const { n, spacing } = this.spec
    const cx = wrapCoord((lowX + n * 0.5) * spacing, worldSize)
    const cz = wrapCoord((lowZ + n * 0.5) * spacing, worldSize)
    const treadRad = n * spacing * 0.72 + spacing

    const nearSpawns = this.nearSpawns
    nearSpawns.length = 0
    const spawns = data.layout.spawns
    const spawnRad = treadRad + PAD_VEGETATION_FEATHER
    const spawnRad2 = spawnRad * spawnRad
    const arrival = !this.sierra && alpineAscentActive(data) ? ALPINE_VALLEY_START : null
    for (let i = arrival ? -1 : 0; i < spawns.length; i++) {
      const sp = i < 0 ? arrival! : spawns[i]
      let dx = cx - sp.x
      if (dx > halfWorld) dx -= worldSize; else if (dx < -halfWorld) dx += worldSize
      let dz = cz - sp.z
      if (dz > halfWorld) dz -= worldSize; else if (dz < -halfWorld) dz += worldSize
      if (dx * dx + dz * dz <= spawnRad2) nearSpawns.push(sp)
    }
    // The world arch's plinth (#993) keeps cover off it exactly as a pad does. Absent while `world.arch` is off.
    const arch = data.worldArch
    if (arch) {
      let dx = cx - arch.pose.p[0]
      if (dx > halfWorld) dx -= worldSize; else if (dx < -halfWorld) dx += worldSize
      let dz = cz - arch.pose.p[2]
      if (dz > halfWorld) dz -= worldSize; else if (dz < -halfWorld) dz += worldSize
      if (dx * dx + dz * dz <= spawnRad2) nearSpawns.push({ x: arch.pose.p[0], z: arch.pose.p[2] })
    }

    const monument = data.monument
    if (monument) {
      const mClear = monument.radius + 4
      const mr = treadRad + mClear
      let dx = cx - monument.x
      if (dx > halfWorld) dx -= worldSize; else if (dx < -halfWorld) dx += worldSize
      let dz = cz - monument.z
      if (dz > halfWorld) dz -= worldSize; else if (dz < -halfWorld) dz += worldSize
      this.nearMonument = dx * dx + dz * dz <= mr * mr
      this.nearMonR2 = mClear * mClear
    } else {
      this.nearMonument = false
      this.nearMonR2 = 0
    }

    const nearArchs = this.nearArchs
    nearArchs.length = 0
    const archs = data.architectures
    if (archs && archs.length) {
      for (let i = 0; i < archs.length; i++) {
        const site = archs[i]
        const ar = treadRad + site.radius + 10
        let dx = cx - site.x
        if (dx > halfWorld) dx -= worldSize; else if (dx < -halfWorld) dx += worldSize
        let dz = cz - site.z
        if (dz > halfWorld) dz -= worldSize; else if (dz < -halfWorld) dz += worldSize
        if (dx * dx + dz * dz <= ar * ar) {
          nearArchs.push({
            x: site.x, z: site.z, dirX: site.dirX, dirZ: site.dirZ,
            alongHalf: site.radius + 5, acrossHalf: site.radius * 0.65,
          })
        }
      }
    }

    const nearCaves = this.nearCaves
    nearCaves.length = 0
    const caves = data.caves
    if (caves && caves.length) {
      for (let i = 0; i < caves.length; i++) {
        const c = caves[i]
        // Bare only at the pool's own edge: nothing stands over a spring (#819), and a wider clearing
        // drew a bald ring round it. The stream beyond is kept clear by its drawn water.
        const clear = c.poolRadius + 1.5
        const cr = treadRad + clear
        let dx = cx - c.poolX
        if (dx > halfWorld) dx -= worldSize; else if (dx < -halfWorld) dx += worldSize
        let dz = cz - c.poolZ
        if (dz > halfWorld) dz -= worldSize; else if (dz < -halfWorld) dz += worldSize
        if (dx * dx + dz * dz <= cr * cr) nearCaves.push({ x: c.poolX, z: c.poolZ, r2: clear * clear })
      }
    }
    const spaceBases = data.spaceBases
    if (spaceBases && spaceBases.length) {
      for (let i = 0; i < spaceBases.length; i++) {
        for (const { x, z, r } of spaceBaseBare(spaceBases[i])) {
          const cr = treadRad + r
          let dx = cx - x
          if (dx > halfWorld) dx -= worldSize; else if (dx < -halfWorld) dx += worldSize
          let dz = cz - z
          if (dz > halfWorld) dz -= worldSize; else if (dz < -halfWorld) dz += worldSize
          if (dx * dx + dz * dz <= cr * cr) nearCaves.push({ x, z, r2: r * r })
        }
      }
    }

    const nearPiers = this.nearPiers
    nearPiers.length = 0
    const piers = this.archPiers
    for (let i = 0; i < piers.length; i++) {
      const pier = piers[i]
      const pr = treadRad + pier.r
      let dx = cx - pier.x
      if (dx > halfWorld) dx -= worldSize; else if (dx < -halfWorld) dx += worldSize
      let dz = cz - pier.z
      if (dz > halfWorld) dz -= worldSize; else if (dz < -halfWorld) dz += worldSize
      if (dx * dx + dz * dz <= pr * pr) nearPiers.push(pier)
    }

    let hasCav = false
    const caverns = data.caverns
    if (caverns && caverns.length) {
      for (let i = 0; i < caverns.length; i++) {
        const c = caverns[i]
        const cr = treadRad + c.clearRadius + 21
        let dx = cx - c.centreX
        if (dx > halfWorld) dx -= worldSize; else if (dx < -halfWorld) dx += worldSize
        let dz = cz - c.centreZ
        if (dz > halfWorld) dz -= worldSize; else if (dz < -halfWorld) dz += worldSize
        if (dx * dx + dz * dz <= cr * cr) { hasCav = true; break }
      }
    }
    this.hasNearCavern = hasCav

    const lava = data.lava
    let nearLake = false
    if (lava.lake) {
      const lr = treadRad + lava.lake.radius
      let dx = cx - lava.lake.x
      if (dx > halfWorld) dx -= worldSize; else if (dx < -halfWorld) dx += worldSize
      let dz = cz - lava.lake.z
      if (dz > halfWorld) dz -= worldSize; else if (dz < -halfWorld) dz += worldSize
      nearLake = dx * dx + dz * dz <= lr * lr
    }
    const nearPools = this.nearPools
    nearPools.length = 0
    const pools = lava.pools
    for (let i = 0; i < pools.length; i++) {
      const p = pools[i]
      const pr = treadRad + p.radius + FLOW_REACH
      let dx = cx - p.x
      if (dx > halfWorld) dx -= worldSize; else if (dx < -halfWorld) dx += worldSize
      let dz = cz - p.z
      if (dz > halfWorld) dz -= worldSize; else if (dz < -halfWorld) dz += worldSize
      if (dx * dx + dz * dz <= pr * pr) nearPools.push(p)
    }
    const nearRivers = this.nearRivers
    nearRivers.length = 0
    const lavaRivers = lava.rivers
    const riverPad = treadRad + FLOW_REACH
    for (let i = 0; i < lavaRivers.length; i++) {
      const r = lavaRivers[i]
      const b = r.bounds
      const halfW = r.width * 0.5
      const rcx = (b.minX + b.maxX) * 0.5, rcz = (b.minZ + b.maxZ) * 0.5
      const rhx = (b.maxX - b.minX) * 0.5 + riverPad + halfW
      const rhz = (b.maxZ - b.minZ) * 0.5 + riverPad + halfW
      let dx = cx - rcx
      if (dx > halfWorld) dx -= worldSize; else if (dx < -halfWorld) dx += worldSize
      let dz = cz - rcz
      if (dz > halfWorld) dz -= worldSize; else if (dz < -halfWorld) dz += worldSize
      if (Math.abs(dx) <= rhx && Math.abs(dz) <= rhz) nearRivers.push({ bounds: b, points: r.points, halfW })
    }
    this.hasNearLava = nearLake || nearPools.length > 0 || nearRivers.length > 0
  }

  /** Metres from (x, z) to the edge of the nearest lake, pool or river in reach, or `reach` when none is. */
  private lavaEdgeNear(x: number, z: number, reach: number): number {
    let best = reach
    const lake = this.sampler.data.lava.lake
    if (lake) {
      const lim = best + lake.radius
      const dx = lake.x - x
      if (dx > -lim && dx < lim) {
        const dz = lake.z - z
        if (dz > -lim && dz < lim) {
          const d2 = dx * dx + dz * dz
          if (d2 < lim * lim) {
            best = Math.sqrt(d2) - lake.radius
            if (best <= 0) return 0
          }
        }
      }
    }
    const pools = this.nearPools
    for (let i = 0; i < pools.length; i++) {
      const p = pools[i]
      const lim = best + p.radius
      const dx = p.x - x
      if (dx <= -lim || dx >= lim) continue
      const dz = p.z - z
      if (dz <= -lim || dz >= lim) continue
      const d2 = dx * dx + dz * dz
      if (d2 < lim * lim) {
        best = Math.sqrt(d2) - p.radius
        if (best <= 0) return 0
      }
    }
    const rivers = this.nearRivers
    for (let i = 0; i < rivers.length; i++) {
      const r = rivers[i], b = r.bounds, span = best + r.halfW
      if (x < b.minX - span || x > b.maxX + span || z < b.minZ - span || z > b.maxZ + span) continue
      const d = distanceToPolylineCapped(r.points, false, x, z, span) - r.halfW
      if (d < best) {
        best = d
        if (best <= 0) return 0
      }
    }
    return best > 0 ? best : 0
  }

  private flowAtNear(x: number, z: number, aboveSea: number): number {
    let best = Math.max(0, aboveSea - (this.sierra ? SIERRA_PLANT_HEIGHT : SHORE_MARGIN)) * 2.5
    if (best <= 0) return 1
    const pools = this.nearPools
    const rivers = this.nearRivers
    // Fast-path Alpine/highland cells far above sea level with no nearby pools or rivers (~90% of hills).
    if (pools.length === 0 && rivers.length === 0 && best >= FLOW_REACH) return 0
    for (let i = 0; i < pools.length; i++) {
      const p = pools[i]
      const cap = (best < FLOW_REACH ? best : FLOW_REACH) + p.radius
      const dx = p.x - x, dz = p.z - z
      const d2 = dx * dx + dz * dz
      if (d2 >= cap * cap) continue
      const d = Math.sqrt(d2) - p.radius
      if (d < best) {
        if (d <= 0) return 1
        best = d
      }
    }
    for (let i = 0; i < rivers.length; i++) {
      const r = rivers[i]
      const b = r.bounds
      const reach = best < FLOW_REACH ? best : FLOW_REACH
      if (x < b.minX - reach || x > b.maxX + reach || z < b.minZ - reach || z > b.maxZ + reach) continue
      const d = distanceToPolylineCapped(r.points, false, x, z, reach + r.halfW) - r.halfW
      if (d < best) {
        if (d <= 0) return 1
        best = d
      }
    }
    const t = Math.max(0, Math.min(1, 1 - best * INV_FLOW_REACH))
    return t * t
  }

  /**
   * Copy newly-entered cells of the inner `SHADE_N x SHADE_N` terrain-shade window from
   * `fullCover` into `cover` when an expanded capture treadmill scrolls.
   */
  private syncInnerCover(lowX: number, lowZ: number, prevLowX: number, prevLowZ: number): void {
    const full = this.fullCover
    const cover = this.cover
    if (!full || !cover) return
    const n = this.spec.n
    const offset = (n - SHADE_N) >> 1
    const ix0 = lowX + offset, ix1 = ix0 + SHADE_N
    const iz0 = lowZ + offset, iz1 = iz0 + SHADE_N
    const prevIx0 = prevLowX + offset, prevIz0 = prevLowZ + offset
    const dx = lowX - prevLowX, dz = lowZ - prevLowZ
    const tiles = this.coverDirtyTiles
    const copyCell = (gx: number, gz: number) => {
      const sx = wrapIndex(gx + this.slotOffX, n), sz = wrapIndex(gz + this.slotOffZ, n)
      const val = full[sz * n + sx]
      const cx = wrapIndex(gx + this.coverOff.x, SHADE_N), cz = wrapIndex(gz + this.coverOff.z, SHADE_N)
      const idx = cz * SHADE_N + cx
      if (cover[idx] === val) return
      cover[idx] = val
      if (tiles) tiles[(cz >> 4) * COVER_TILES + (cx >> 4)] = 1
    }
    if (Math.abs(dx) >= SHADE_N || Math.abs(dz) >= SHADE_N) {
      for (let gz = iz0; gz < iz1; gz++) {
        for (let gx = ix0; gx < ix1; gx++) copyCell(gx, gz)
      }
      return
    }
    if (dx !== 0) {
      const sx0 = dx > 0 ? prevIx0 + SHADE_N : ix0
      const sx1 = dx > 0 ? ix1 : prevIx0
      for (let gz = iz0; gz < iz1; gz++) {
        for (let gx = sx0; gx < sx1; gx++) copyCell(gx, gz)
      }
    }
    if (dz !== 0) {
      const sz0 = dz > 0 ? prevIz0 + SHADE_N : iz0
      const sz1 = dz > 0 ? iz1 : prevIz0
      for (let gz = sz0; gz < sz1; gz++) {
        for (let gx = ix0; gx < ix1; gx++) copyCell(gx, gz)
      }
    }
  }

  private writeCover(s: number, value: number): void {
    const cover = this.cover
    if (!cover) return
    let idx = s
    if (this.fullCover) {
      this.fullCover[s] = value
      const gx = this.cellX[s]
      const gz = this.cellZ[s]
      const offset = (this.spec.n - SHADE_N) >> 1
      const ix0 = this.lowX + offset
      const iz0 = this.lowZ + offset
      if (gx < ix0 || gx >= ix0 + SHADE_N || gz < iz0 || gz >= iz0 + SHADE_N) return
      idx = wrapIndex(gz + this.coverOff.z, SHADE_N) * SHADE_N + wrapIndex(gx + this.coverOff.x, SHADE_N)
    }
    if (cover[idx] === value) return
    cover[idx] = value
    const tiles = this.coverDirtyTiles
    if (tiles) {
      const y = (idx / SHADE_N) | 0
      const x = idx - y * SHADE_N
      tiles[(y >> 4) * COVER_TILES + (x >> 4)] = 1
    }
  }

  private plantCell(
    s: number,
    cx: number,
    cz: number,
    amount: number,
    treeLine: number,
    sea: number,
    rivers: ReturnType<typeof waterRiverLines> | undefined,
  ): void {
    const planted = this.tryPlantCell(s, cx, cz, amount, treeLine, sea, rivers)
    if (planted !== true) {
      this.setActive(s, false)
      this.writeCover(s, planted === false ? 0 : planted)
    }
  }

  private tryPlantCell(
    s: number,
    cx: number,
    cz: number,
    amount: number,
    treeLine: number,
    sea: number,
    rivers: ReturnType<typeof waterRiverLines> | undefined,
  ): boolean | number {
    const cells = this.cells
    // Early-reject sparse cells (flowers, motes) before hashing position/yaw or sampling terrain.
    if (!(amount > 0) || unit(phash2(cx, cz, this.seed + 3, cells), 3) > amount) return false
    const data = this.sampler.data
    const { spacing } = this.spec
    const h = phash2(cx, cz, this.seed, cells)
    const paintable = !!data.scatter?.length && this.kind !== 'motes', unlucky = this.maxRoll22 < 1 && unit(h, 22) > this.maxRoll22
    if (unlucky && !paintable) return false
    const x = (cx + 0.1 + 0.8 * unit(h, 0)) * spacing
    const z = (cz + 0.1 + 0.8 * unit(h, 10)) * spacing
    // Painted by hand (#542, scatter.ts): read before the layer's own odds turn the cell away, or a sown one would never get its tries.
    const painted = paintable ? floraAt(data.scatter, data.size, x, z, this.floraHere) : undefined
    if (painted?.clear) return false
    // Stones and what a forest lays under its trees are not the brush's, nor is the turf where the forest's own rule lays it.
    const sown = painted && !this.spec.growsOnRock && !this.spec.forestFloor && !(this.rootCover && this.cover) ? painted.extra : 0
    if (unlucky && !sown) return false
    // Combined height + normal lookup rejects underwater, shore, above-treeline, and steep cliff cells immediately.
    const y = this.sampler.heightAndNormalAt(x, z, UP)
    const dryMargin = this.glacialRevised
      ? (this.glacialEdge ? 0.05
        : this.glacialStone || this.spec.forestFloor === 'sward' || this.spec.forestFloor === 'bankSward' || this.spec.forestFloor === 'under' || this.glacialGrass ? 0.16
        : !this.spec.motes ? 0.20 : SHORE_MARGIN)
      : (this.glacialStone || this.glacialEdge ? SIERRA_SHINGLE_DRY : this.sierra && !this.spec.motes ? SIERRA_PLANT_HEIGHT : SHORE_MARGIN)
    // The lake's banks and headlands carry turf, sedge and rushes on slopes to about 50 degrees (#762).
    if (y < sea + dryMargin || y > this.maxHeight || UP.y < (this.glacialSlope ? (this.spec.forestFloor === 'under' || this.glacialEdge ? 0.48 : 0.56) : 0.84)) return false
    const worldSize = data.size, halfWorld = this.halfSize
    const wx = x >= -halfWorld && x < halfWorld ? x : wrapCoord(x, worldSize)
    const wz = z >= -halfWorld && z < halfWorld ? z : wrapCoord(z, worldSize)
    // Waterline plants cannot survive away from a lake. Reject before the
    // rock, forest and slope fields, using the same bound as multiLakeShoreAt.
    if (this.glacialEdge && this.multiLake && this.rootCover && !nearestFreshwaterLake(data, wx, wz, 34)) return false
    // The graded shelf extends past the actual pad. Keep the pad itself clear (PAD_VEGETATION_CLEAR..FEATHER),
    // and on revised Alpine let lush grass and sward rise naturally just outside the feather instead of
    // leaving a 12 m bare mud moat around the pad.
    const apronRadius = this.glacialRevised ? PAD_VEGETATION_FEATHER + 2.5 : this.pad.radius + 0.8
    const apron = this.sierra && (wx - this.pad.x) ** 2 + (wz - this.pad.z) ** 2 < apronRadius * apronRadius
    if (apron && !this.glacialGrass && !(this.glacialRevised && this.spec.forestFloor === 'sward')) return false
    let minPadDist2 = Infinity
    const spawns = this.nearSpawns
    for (let i = 0; i < spawns.length; i++) {
      const sp = spawns[i]
      let pdx = wx - sp.x
      if (pdx > halfWorld) pdx -= worldSize; else if (pdx < -halfWorld) pdx += worldSize
      let pdz = wz - sp.z
      if (pdz > halfWorld) pdz -= worldSize; else if (pdz < -halfWorld) pdz += worldSize
      const d2 = pdx * pdx + pdz * pdz
      if (d2 < PAD_CLEAR_2) return false
      if (d2 < minPadDist2) minPadDist2 = d2
    }
    if (this.nearMonument) {
      const monument = data.monument!
      let mdx = wx - monument.x
      if (mdx > halfWorld) mdx -= worldSize; else if (mdx < -halfWorld) mdx += worldSize
      let mdz = wz - monument.z
      if (mdz > halfWorld) mdz -= worldSize; else if (mdz < -halfWorld) mdz += worldSize
      if (mdx * mdx + mdz * mdz < this.nearMonR2) return false
    }
    // Dry, gentle ground, off the roads.
    const road = roadDistAt(data, wx, wz, this.halfSize, this.invCell, this.maxRoadF)
    let roadScale = 1
    if (!this.tracks) {
      if (road < ROAD_CLEAR) return false
    } else if (road < TRACK_CROWN) {
      // Only short grass on the crown between the ruts.
      if (!this.cover) return false
      roadScale = 0.45
    } else if (road < TRACK_CLEAR) {
      if (road < TRACK_RUTS) return false
      // Thinning back in from the worn edge of the track, shorter nearer it.
      const t = (road - TRACK_RUTS) * (1 / (TRACK_CLEAR - TRACK_RUTS))
      if (unit(phash2(cx, cz, this.seed + 5, cells), 7) > t * t * (3 - 2 * t)) return false
      roadScale = 0.55 + 0.45 * t
    }
    if (this.bench && !this.spec.motes) {
      // Benches (#820): leave room for stone along the edge. Cover grows in clumps, thicker
      // toward the tread's middle, and none over the lip or the talus. A goat ledge is bare rock and
      // gravel: a few tufts, only where soil gathers against its wall.
      const { edge, across } = benchEdgeAt(this.bench, worldSize, wx, wz)
      if (edge < 3.5) {
        if (edge > -0.8) return false
        const depth = Math.min(1, -edge / 4)
        const clump = unit(hash2(Math.floor(wx * 0.7), Math.floor(wz * 0.7), this.seed + 820), 3)
        if (clump > (across < 0 ? 0.12 + depth * 0.4 : Math.max(0, across - 0.6) * 0.9)) return false
      }
    }
    if (!this.spec.motes && (this.forestOcc.overlaps(wx, wz, SceneryCatalog.grass.radius)
      || this.grove?.overlaps(wx, wz, SceneryCatalog.grass.radius)
      || this.mushrooms?.overlaps(wx, wz, SceneryCatalog.grass.radius)
      || this.feet?.()?.overlaps(wx, wz, SceneryCatalog.grass.radius))) return false
    // Goat trails (#820): bare on the worn tread, thinning back to full growth over its edge.
    if (this.trails && !this.spec.motes) {
      const worn = this.trails.wearAt(wx, wz)
      // Bare where worn hard; elsewhere some plants go and the rest are cropped short, so the edge
      // frays into shortened grass instead of cutting from soil to full height (coordinator, 23 Dec).
      if (worn > 0 && (worn > 0.7 || unit(h, 29) < worn * 0.9)) return false
      if (worn > 0) roadScale = Math.min(roadScale, 1 - worn * 0.65)
    }
    const archs = this.nearArchs
    if (archs.length) {
      const archEdgeCut = unit(h, 19) * 3
      for (let i = 0; i < archs.length; i++) {
        const site = archs[i]
        let dx = wx - site.x
        if (dx > halfWorld) dx -= worldSize; else if (dx < -halfWorld) dx += worldSize
        let dz = wz - site.z
        if (dz > halfWorld) dz -= worldSize; else if (dz < -halfWorld) dz += worldSize
        const along = dx * site.dirX + dz * site.dirZ
        const across = dx * site.dirZ - dz * site.dirX
        const edge = Math.max(Math.abs(along) - site.alongHalf, Math.abs(across) - site.acrossHalf)
        if (edge < archEdgeCut) return false
      }
    }
    // Over a cavern the grid's ground is the cavern's floor: nothing grows inside or on the pit.
    if (this.hasNearCavern && nearCavern(data, wx, wz, 21)) return false
    const caves = this.nearCaves
    if (caves.length) {
      for (let i = 0; i < caves.length; i++) {
        const c = caves[i]
        let cdx = wx - c.x
        if (cdx > halfWorld) cdx -= worldSize; else if (cdx < -halfWorld) cdx += worldSize
        let cdz = wz - c.z
        if (cdz > halfWorld) cdz -= worldSize; else if (cdz < -halfWorld) cdz += worldSize
        if (cdx * cdx + cdz * cdz < c.r2) return false
      }
    }
    const piers = this.nearPiers
    for (let i = 0; i < piers.length; i++) {
      const pier = piers[i]
      let adx = wx - pier.x
      if (adx > halfWorld) adx -= worldSize; else if (adx < -halfWorld) adx += worldSize
      let adz = wz - pier.z
      if (adz > halfWorld) adz -= worldSize; else if (adz < -halfWorld) adz += worldSize
      if (adx * adx + adz * adz < pier.pr2) return false
    }
    // Plant by the draped profile even if a ribbon has already been drawn.
    // On multi-lake freshwater worlds (rev >= 2), let shoreline ferns/sedges and bank sward reach
    // right down to `body.elevation + dryMargin` (+0.05 m for edge, +0.16 m for sward/grass) with zero submersion.
    const waterMargin = this.multiLake ? dryMargin : 0.3
    if (this.hasNearLava && lavaSurfaceAt(data.lava, wx, wz, -1e9, rivers, undefined, riverProfileAt) > y - waterMargin) return false
    // Keep every planted species back from damp gravel, including flowers and scatter.
    if (this.nearRivers.length && rivers && data.settings.kind !== KIND_VOLCANIC && !this.spec.motes) {
      for (let i = 0; i < rivers.length; i++) {
        const { width, bounds } = data.lava.rivers[i]
        const near = width * 0.5 + RIVER_MARGIN, half = near + RIVER_WIDEN
        // The image of this spot nearest the river: its bank may lie across the world's seam.
        const rx = nearestImage(wx, (bounds.minX + bounds.maxX) * 0.5, worldSize)
        const rz = nearestImage(wz, (bounds.minZ + bounds.maxZ) * 0.5, worldSize)
        if (rx < bounds.minX - half || rx > bounds.maxX + half || rz < bounds.minZ - half || rz > bounds.maxZ + half) continue
        if (riverProfileAt(rivers[i], near, rx, rz) >= y - BANK_RISE) return false
        // The water may run on to the bank of a wider channel: nothing grows on ground under it.
        if (riverProfileAt(rivers[i], width * 0.5, rx, rz) >= y + 0.1) return false
      }
    }
    // The hot margin beside lava grows nothing (issue 401, lavaBanks.ts): its edge is ragged over
    // a few metres and thinned plant by plant, so the bare ground has no drawn outline.
    // (Motes are the embers in the air there: they stay.)
    const bankMargin = this.hasNearLava && this.kind !== 'motes' ? bankMarginNow() : 0
    if (bankMargin > 0 && data.settings.kind === KIND_VOLCANIC) {
      const edge = this.lavaEdgeNear(wx, wz, bankMargin * 1.3)
      if (edge <= bankMargin * 1.22) {
        if (edge <= bankMargin * 0.62) return false
        const ragged = 0.6 * unit(hash2(Math.floor(wx * 0.3), Math.floor(wz * 0.3), this.seed + 11), 4) + 0.4 * unit(phash2(cx, cz, this.seed + 13, cells), 6)
        if (!bankAllowsPlant(edge, bankMargin, ragged)) return false
      }
    }
    if (minPadDist2 < PAD_FEATHER_2) {
      const minPadDist = Math.sqrt(minPadDist2)
      const t = (minPadDist - PAD_VEGETATION_CLEAR) * (1 / (PAD_VEGETATION_FEATHER - PAD_VEGETATION_CLEAR))
      if (unit(phash2(cx, cz, this.seed + 7, cells), 9) > t * t * (3 - 2 * t)) return false
      roadScale = Math.min(roadScale, 0.55 + 0.45 * t)
    }
    // Nothing grows out of ground drawn as rock (#1035): plants thin and shorten toward its edge and
    // stop there. A steep lake bank keeps its turf wherever the shader paints turf (rockCover.ts).
    let rockScale = 1
    if (this.rockAt) {
      const rock = this.rockAt(x, y, z, sea)
      const stop = coverRockThreshold.value
      if (rock >= stop) return false
      const start = Math.max(0, stop - coverRockBand.value)
      if (rock > start) {
        const keep = 1 - smoothstep(start, stop, rock)
        if (unit(phash2(cx, cz, this.seed + 29, cells), 7) >= keep) return false
        rockScale = 0.5 + 0.5 * keep
      }
    }
    const iz = ((wz + this.halfSize) * this.invCell + 0.5) | 0
    const ix = ((wx + this.halfSize) * this.invCell + 0.5) | 0
    const gi = (iz < this.maxIdx ? iz : this.maxIdx) * data.resolution + (ix < this.maxIdx ? ix : this.maxIdx)
    const g = this.ground
    g.x = x; g.z = z; g.y = y
    g.treeLine = treeLine
    g.rock = data.volcanic[gi]
    g.patch = this.usesPatch ? 0.5 + 0.5 * pperlin(x * this.pcInv, z * this.pcInv, this.seed + 9, this.pc, this.pc) : 0
    g.region = this.usesRegion ? 0.5 + 0.5 * pperlin(x * this.rcInv, z * this.rcInv, 4242, this.rc, this.rc) : 0
    g.flow = this.usesFlow ? this.flowAtNear(wx, wz, y - sea) : 0
    // Only layers that use clump fields pay for the 9-point Voronoi search + sqrt.
    if (this.usesClump) clumpAt(g, x, z, this.clumpPeriod, this.clumpSeed)
    if (this.spec.pockets) {
      g.pocket = 0.5 + 0.5 * pperlin(x * this.kcInv, z * this.kcInv, this.seed + 21, this.kc, this.kc)
    }
    const p = this.plant
    p.scale = 0; p.lx = 0; p.lz = 0; p.shape = 0
    let rootCover = 0
    if (this.rootCover) rootCover = this.rootCover(g, h, p)
    else this.spec.grow(g, h, p)
    // A sown cell gets a few more tries at this planet's own plants. Rock, height and water still say no, but the noise that
    // gathers them into pockets and drifts is not asked where again: the player's brush has said. Each try stands at the heart
    // of a pocket, or by turns where the kinds of rich ground and of bare ground grow thickest.
    if (sown > 0 && !(p.scale > 0)) {
      const { patch, pocket } = g
      for (let t = 1; t <= sown && !(p.scale > 0); t++) {
        if (this.spec.pockets) g.pocket = 1
        else if (this.usesPatch) g.patch = t % 2 ? 0.85 : 0.2
        p.scale = 0; p.lx = 0; p.lz = 0; p.shape = 0
        const again = hash2(h | 0, t, 0x5ca7)
        if (this.rootCover) this.rootCover(g, again, p)
        else this.spec.grow(g, again, p, true)
      }
      g.patch = patch; g.pocket = pocket
    }
    if (!(p.scale > 0)) return Math.round(rootCover)
    if (!this.spec.motes) {
      const shift = seamShift.value as THREE.Vector2
      if (!permitsRoot(this.sampler, wx, wz, y, shift.x, shift.y)) return false
    }
    if (apron) p.scale = Math.min(p.scale, 0.44)
    p.scale *= roadScale * rockScale
    const batch = this.batches[p.shape] ?? this.batches[0]
    // A replant of the same cell keeps its clock. Start new cells only at compaction,
    // since the time-sliced lap can end much later than the sampling of this cell.
    if (this.filled && (this.activePos[s] < 0 || this.slotOrigin[s * 3] !== Math.fround(x)
      || this.slotOrigin[s * 3 + 2] !== Math.fround(z) || this.slotShape[s] !== p.shape)) this.slotBorn[s] = -1
    this.slotShape[s] = batch === this.batches[p.shape] ? p.shape : 0
    // Write slot origin, yaw, LOD multiplier, and params only for surviving active cells.
    const O = this.slotOrigin
    O[s * 3] = x; O[s * 3 + 1] = y; O[s * 3 + 2] = z
    const P = this.slotParam
    const yaw = unit(h, 5) * Math.PI * 2
    P[s * 4] = yaw
    const lodMul = LOD_MIN_FACTOR + 0.4 * ((yaw * 2.17) % 1)
    this.slotLodMul[s] = lodMul
    if (this.slotLod) this.slotLod[s] = 0
    // Soft cap: small plants keep their size, tall ones are pressed under the limit
    // gradually, so a layer near the cap keeps its variety instead of all stopping at it.
    P[s * 4 + 1] = batch.maxScale * Math.tanh(p.scale * batch.invMaxScale)
    P[s * 4 + 2] = p.lx
    P[s * 4 + 3] = p.lz
    this.setActive(s, true)
    const T = this.slotTint
    T[s * 3] = p.r; T[s * 3 + 1] = p.g; T[s * 3 + 2] = p.b
    const G = this.slotGround
    G[s * 4] = UP.x; G[s * 4 + 1] = UP.y; G[s * 4 + 2] = UP.z; G[s * 4 + 3] = g.rock
    if (this.turf && g.rock === 0) {
      // The clipmap fields wrap at resolution - 1. Use the nonpositive
      // (no basalt) half of the rock channel, even across live pack changes.
      const k = (iz < this.maxIdx ? iz : 0) * this.maxIdx + (ix < this.maxIdx ? ix : 0)
      const hollow = Math.max(0, this.turf.cavity[k])
      G[s * 4 + 3] = -(Math.round(hollow * 255) + (this.turf.canopy?.[k] ?? 0) * 0.5)
    }
    this.writeCover(s, Math.round(Math.max(rootCover, 180 * Math.min(1.4, p.scale))))
    return true
  }

  dispose(): void {
    for (const b of this.batches) { b.near.dispose(); b.far?.dispose() }
  }
}

/**
 * How close the nearest river, pool or shore is: 1 at its edge, falling to 0 FLOW_REACH
 * metres away. On volcanic worlds that is lava, on the others water. `aboveSea` is the
 * ground's height over the sea.
 */
export function flowAt(sampler: HeightSampler, x: number, z: number, aboveSea: number): number {
  const lava = sampler.data.lava
  const size = sampler.data.size, half = size * 0.5
  let best = Math.max(0, aboveSea - SHORE_MARGIN) * 2.5
  if (best <= 0) return 1
  const pools = lava.pools
  for (let i = 0; i < pools.length; i++) {
    const p = pools[i]
    const cap = (best < FLOW_REACH ? best : FLOW_REACH) + p.radius
    let dx = p.x - x, dz = p.z - z
    if (size > 0) {
      if (dx > half) dx -= size; else if (dx < -half) dx += size
      if (dz > half) dz -= size; else if (dz < -half) dz += size
    }
    const d2 = dx * dx + dz * dz
    if (d2 >= cap * cap) continue
    const d = Math.sqrt(d2) - p.radius
    if (d < best) {
      if (d <= 0) return 1
      best = d
    }
  }
  const rivers = lava.rivers
  for (let i = 0; i < rivers.length; i++) {
    const r = rivers[i]
    const b = r.bounds
    const reach = best < FLOW_REACH ? best : FLOW_REACH
    if (x < b.minX - reach || x > b.maxX + reach || z < b.minZ - reach || z > b.maxZ + reach) continue
    const halfW = r.width * 0.5
    const d = distanceToPolylineCapped(r.points, false, x, z, reach + halfW) - halfW
    if (d < best) {
      if (d <= 0) return 1
      best = d
    }
  }
  const t = Math.max(0, Math.min(1, 1 - best * INV_FLOW_REACH))
  return t * t
}

/**
 * The nearest grass clump to (x, z): its distance, a hash shared by its blades, and the
 * direction from its centre. Clumps sit one per CLUMP cell, jittered, and repeat with the
 * world (`period` clump cells across it).
 */
const INV_CLUMP = 1 / CLUMP
// Bit-exact 9-point Voronoi cell cache: row-major treadmill scans revisit the same (ix, iz) ~6-8x in a row.
let lastClumpIx = Number.NaN
let lastClumpIz = Number.NaN
let lastClumpPeriod = -1
let lastClumpSeed = -1
const clumpPx = new Float64Array(9)
const clumpPz = new Float64Array(9)
const clumpPh = new Int32Array(9)

export function clumpAt(g: Ground, x: number, z: number, period: number, seed: number): void {
  const fx = x * INV_CLUMP, fz = z * INV_CLUMP
  const ix = Math.floor(fx), iz = Math.floor(fz)
  if (ix !== lastClumpIx || iz !== lastClumpIz || period !== lastClumpPeriod || seed !== lastClumpSeed) {
    lastClumpIx = ix; lastClumpIz = iz; lastClumpPeriod = period; lastClumpSeed = seed
    const wx1 = ((ix % period) + period) % period
    const wx0 = wx1 === 0 ? period - 1 : wx1 - 1
    const wx2 = wx1 + 1 === period ? 0 : wx1 + 1
    const wz1 = ((iz % period) + period) % period
    const wz0 = wz1 === 0 ? period - 1 : wz1 - 1
    const wz2 = wz1 + 1 === period ? 0 : wz1 + 1
    let k = 0
    for (let dz = -1; dz <= 1; dz++) {
      const cz = iz + dz
      const wz = dz === -1 ? wz0 : dz === 0 ? wz1 : wz2
      for (let dx = -1; dx <= 1; dx++, k++) {
        const cx = ix + dx
        const wx = dx === -1 ? wx0 : dx === 0 ? wx1 : wx2
        const h = hash2(wx, wz, seed)
        clumpPh[k] = h
        clumpPx[k] = cx + 0.15 + 0.7 * unit(h, 0)
        clumpPz[k] = cz + 0.15 + 0.7 * unit(h, 10)
      }
    }
  }
  let bestSq = Infinity, bh = 0, bx = 0, bz = 0
  for (let k = 0; k < 9; k++) {
    const px = clumpPx[k], pz = clumpPz[k]
    const ddx = fx - px, ddz = fz - pz
    const d2 = ddx * ddx + ddz * ddz
    if (d2 < bestSq) { bestSq = d2; bh = clumpPh[k]; bx = px; bz = pz }
  }
  const bestNorm = Math.sqrt(bestSq)
  g.clumpD = bestNorm * CLUMP
  g.clump = unit(bh, 20)
  const inv = bestNorm > 1e-4 / CLUMP ? 1 / bestNorm : 0
  g.outX = (fx - bx) * inv
  g.outZ = (fz - bz) * inv
}

// ---------------------------------------------------------------------------------------
// The shared material
// ---------------------------------------------------------------------------------------

/**
 * How bright glow is: faint by day, full at night, and divided by how far the camera's
 * exposure has risen so glowing plants keep their colour instead of burning out to white.
 * Set each frame by GroundCover.
 */
const glowScale = uniform(1).setGroup(renderGroup)

/** Placement, wind and distance thinning in the vertex stage; colour, light and glow after. */
/**
 * Where the cover material reads a plant and its shape from: the per-plant instance attributes
 * and the shape's own vertex attributes of one batch's instanced draw, or the shared buffers of
 * the one draw that holds every batch (MergedCover). Also the three reach terms, constants of one
 * layer's material or a row of the merged draw's table: the same numbers either way.
 */
type CoverV3 = ReturnType<typeof attribute<'vec3'>>
type CoverV4 = ReturnType<typeof attribute<'vec4'>>
const reachTerm = (x: number) => reachScale.mul(x)
type CoverF = ReturnType<typeof reachTerm>
interface CoverInputs {
  origin: CoverV3; param: CoverV4; plantTint: CoverV3; groundAttr: CoverV4; local: CoverV3; baseColor: CoverV3; shape: CoverV4
  /** Where this vertex's blade reads the track map, from the plant's middle (packTrackFoot). */
  trackFoot: CoverF
  drawnReach: CoverF; invBandReach: CoverF; invFarReach: CoverF
  /** How the plant leaves at the end of its reach (standing); absent where every plant shrinks. */
  stands?: CoverF
  born?: CoverF
  split?: CoverF
}

/** The last number in each reach row. Only litter shrinks to its root. */
const STANDING = { stone: 3, blades: 2, leaves: 1, stalks: 0 }
export const standing = (stands: LayerSpec['stands']): number => stands ? STANDING[stands] : -1

/**
 * A plant that stands (LayerSpec.stands) comes in over the last fifth of the treadmill's reach before its
 * own end, at its full height all the way: first as slivers in the colour of the ground, which open
 * to their width, then in its own colour, and its glow comes last, so no dot of light swells on the way
 * in. Each pair is where that part starts and ends, as shares of that fifth from the plant's end.
 */
const ARRIVE_WIDTH = [0, 0.7] as const, ARRIVE_COLOUR = [0.2, 1.2] as const, ARRIVE_GLOW = [0.6, 1.5] as const
/** What a plant that does not stand has come: past every part above. */
const ARRIVED = 9

/**
 * The size of a plant drawn `d` metres from the eye, nearer than `goneAt` where it ends, and for plants
 * that stand how far in it has come (0 at its end, 1 a fifth of the reach nearer). A plant that stands has its
 * full size wherever it is drawn. Statements of the vertex stage; exported so that a test can run them.
 */
export function plantSize({ full, d, goneAt, dReach, invBandReach, glow, stands }: Record<'full' | 'd' | 'goneAt' | 'dReach' | 'invBandReach' | 'glow', GroundNode> & { stands?: GroundNode }): { size: GroundNode; come: GroundNode | null } {
  const fadeStart = goneAt.sub(dReach.mul(0.2)).toVar()
  const size = float(full).toVar()
  // ~75% of visible grass tufts lie closer than fadeStart: skip fade Hermite there.
  const shrink = () => { size.mulAssign(invHermite(d, fadeStart, invBandReach)) }
  const come = stands ? float(ARRIVED).toVar() : null
  if (come) {
    If(stands.greaterThan(-0.5), () => {
      come.assign(goneAt.sub(d).mul(invBandReach))
      // A stone has no blades to open. Start its colour immediately so it finishes in one band.
      If(stands.greaterThanEqual(STANDING.stone), () => { come.addAssign(ARRIVE_COLOUR[0]) })
    }).ElseIf(d.greaterThan(fadeStart), shrink)
  } else {
    If(d.greaterThan(fadeStart), shrink)
  }
  // All three vertices of a detail blade carry the same negative glow marker.
  // Shrink them together at the plant origin using the current eye distance; on a plant that
  // stands they come in as the plant did, narrow at its full height (#1451).
  If(glow.lessThan(0), () => {
    const shrinkDetail = () => { size.mulAssign(hermite(detailEnd.sub(d), 0, 1 / 5)) }
    if (come) {
      If(stands.greaterThan(-0.5), () => {
        come.assign(come.min(detailEnd.sub(d).mul(1 / 5)))
        // Out of its reach it has no width to draw: leave the vertex early.
        If(come.lessThanEqual(0), () => { size.assign(0) })
      }).Else(shrinkDetail)
    } else shrinkDetail()
  })
  return { size, come }
}

/**
 * The line a plant that stands (LayerSpec.stands) opens from, at one vertex: how far out of the plant's middle,
 * `flat` being where that vertex belongs. An upright stalk's is over its foot; a leaf's lies in the upright plane
 * through the plant's middle and its foot, which it leans out along; a mat's blade runs from its foot to its own tip,
 * which `sway` tells apart, so the tip never moves. Exported so that a test can run it.
 */
export function plantAxis({ flat, foot, tint, sway, stands }: Record<'flat' | 'foot' | 'tint' | 'sway' | 'stands', GroundNode>): GroundNode {
  const away = foot.dot(foot).sqrt().max(1e-4)
  const along = foot.div(away)
  const leaf = along.mul(mix(away, flat.dot(along), tint.mul(stands.min(1))))
  return mix(leaf, mix(foot, flat, sway.mul(2.5).min(1)), stands.sub(1).max(0))
}

/** Stones keep their whole outline even at the first trace of their colour. */
export function narrows(come: GroundNode, stands: GroundNode): GroundNode {
  return come.lessThan(ARRIVE_WIDTH[1]).and(stands.lessThan(STANDING.stone))
}

/** One layer's batches drawn by instancing: plant data per instance, the shape per vertex, the reach as constants. */
function attributeInputs(reach: number, stands?: LayerSpec['stands']): CoverInputs {
  return {
    born: attribute<'vec2'>('aCoverFade', 'vec2').x as unknown as CoverF,
    split: attribute<'vec2'>('aCoverFade', 'vec2').y as unknown as CoverF,
    origin: attribute<'vec3'>('aOrigin', 'vec3'),
    param: attribute<'vec4'>('aParam', 'vec4'),
    plantTint: attribute<'vec3'>('aPlantTint', 'vec3'),
    groundAttr: attribute<'vec4'>('aGround', 'vec4'),
    local: attribute<'vec3'>('position', 'vec3'),
    baseColor: attribute<'vec4'>('color', 'vec4').xyz as unknown as CoverV3,
    trackFoot: attribute<'vec4'>('color', 'vec4').w as unknown as CoverF,
    shape: attribute<'vec4'>('aShape', 'vec4'),
    drawnReach: reachScale.mul(reach),
    invBandReach: invReachScale.mul(5 / reach),
    invFarReach: invReachScale.mul(1 / (0.47 * reach)),
    // A uniform, so leaves and stalks are one shader text and one pipeline.
    ...(stands ? { stands: uniform(standing(stands)) as unknown as CoverF } : {}),
  }
}

function coverMaterial(reach: number, look: TerrainMaterial | null, coverMap: THREE.Texture | null = null, stands?: LayerSpec['stands']): THREE.MeshStandardNodeMaterial {
  // A layer's reach and the way its plants stand are both part of its shader.
  return coverMaterialFrom(attributeInputs(reach, stands), look, coverMap, `:to${reach}${stands ? `:${stands}` : ''}`)
}

/** `ownName` is added to the shader's name when `inputs` read buffers that belong to this material alone (MergedCover), or when its plants stand. */
function coverMaterialFrom(inputs: CoverInputs, look: TerrainMaterial | null, coverMap: THREE.Texture | null = null, ownName = ''): THREE.MeshStandardNodeMaterial {
  const { origin, param, plantTint, groundAttr, local, baseColor, shape, trackFoot, stands } = inputs
  const sway = shape.x
  const tintMix = shape.y
  const glow = shape.z
  const own = shape.w

  // Thin out with distance plant by plant: each one (picked by its random turn) vanishes
  // at its own distance between half the treadmill's reach and its edge, so the edge of
  // the cover is a gradual thinning, not a ring.
  const pick = fract(param.x.mul(1.37))
  // A blade takes the cell clock through width, independently of any signed
  // shape mask. Other plants take it through the shared pixel coverage.
  const cellAge = inputs.born
    ? cellRate.greaterThan(0).select(coverTime.sub(inputs.born.abs()).mul(cellRate).clamp(), float(1))
    : float(1)
  // Half-space and wide-cone vertex cull BEFORE distance sqrt/smoothstep: collapse grass tufts
  // behind, outside the horizontal cone, or past goneAt to zero size (>60% of the 360-degree treadmill).
  const { drawnReach, invBandReach, invFarReach } = inputs
  const invShadeSpan = invReachScale.mul(1 / (0.45 * SHADE_REACH))
  // Its size and its distance, and for plants that stand how far in they have come (ARRIVE_WIDTH).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sizeDist: any = Fn(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const out: any = vec4(0).toVar()
    const viewOrigin = cameraViewMatrix.mul(vec4(origin, 1)).toVar()
    const inView = viewOrigin.z.lessThanEqual(2.5).and(viewOrigin.x.abs().lessThanEqual(viewOrigin.z.negate().max(0).mul(1.85).add(5.0)))
    If(inView, () => {
      const dReach = drawnReach.toVar()
      const goneAt = pick.mul(thinSpan).add(thinStart).mul(dReach).toVar()
      const d2 = viewOrigin.xyz.dot(viewOrigin.xyz).toVar()
      If(d2.lessThan(goneAt.mul(goneAt)), () => {
        const d = d2.sqrt().toVar()
        const { size: sz, come } = plantSize({ full: param.y, d, goneAt, dReach, invBandReach, glow, stands })
        out.assign(vec4(sz, d, come ?? ARRIVED, 1))
        if (inputs.born && inputs.split && stands) {
          const { born, split } = inputs
          const broad = born.greaterThan(0).and(stands.greaterThan(-0.5)).and(stands.lessThan(STANDING.stone))
          const edge = broad.select(plantCoverage(goneAt, d), float(1))
          const coverage = born.lessThan(0).select(float(1), cellAge.mul(edge))
          out.w.assign(coverage)
          If(split.notEqual(0), () => {
            const flat = origin.xz.sub(cameraPosition.xz).length()
            const near = split.abs().sub(flat).div(SHAPE_BAND).add(0.5).clamp()
            out.w.assign(lodFadeNode(near, split.lessThan(0), coverage))
          })
        }
      })
    })
    return out
  })().toVar()
  /** How far one part of a standing plant's arrival has come at this vertex, 0 to 1. */
  const arrived = ([from, to]: readonly [number, number]) => hermite(sizeDist.z, from, 1 / (to - from))
  /** `share` of a plant's own colour or glow, held back while a standing plant comes in. */
  const held = (share: GroundNode, part: readonly [number, number]): GroundNode => (stands ? share.mul(arrived(part)) : share)
  const size = sizeDist.x as CoverF
  const dist = sizeDist.y as CoverF
  const tipness = sway.min(1).toVar()
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 1, metalness: 0, side: THREE.DoubleSide })
  // Named so a pipeline built for it can be told from any other's (tools/veg-blend-shots.mjs).
  material.name = 'groundcover'
  if (inputs.born && stands) material.maskNode = lodDitherKeep(varying(sizeDist.w))
  if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'fx'
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const wind = windDir as any
  // Compute yaw-rotated local offset once per visible vertex so worldPos and vegBlend vSoil share cos/sin.
  const turned = Fn(() => {
    const out = vec3(0, 0, 0).toVar()
    const sz = size.toVar()
    If(sz.greaterThan(0.001), () => {
      const c = cos(param.x).toVar()
      const s = sin(param.x).toVar()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let at: any = local
      if (stands) {
        // Narrowed about its own axis at this height.
        at = vec3(local).toVar()
        // Reflect smoothstep about the linear ramp for short grass. It spends
        // more of its short band at partial width without extending its reach.
        const end = pick.mul(thinSpan).add(thinStart).mul(drawnReach)
        const short = stands.equal(STANDING.blades)
        const band = short.select(end.mul(SWARD_FRACTION).min(SWARD_BAND),
          drawnReach.mul(1 / 3).max(SWARD_BAND))
        const t = end.sub(dist).div(band).clamp().toVar()
        const open = short.select(t.mul(2).sub(hermite(t, 0, 1)), t)
        const width = inputs.born
          ? inputs.born.lessThan(0).select(open.min(cellAge)
            .min(glow.lessThan(0).select(arrived(ARRIVE_WIDTH), float(1))), float(1)).toVar()
          : arrived(ARRIVE_WIDTH)
        If(inputs.born ? width.lessThan(1) : narrows(sizeDist.z, stands), () => {
          const foot = trackFootNode(trackFoot).toVar()
          const flat = vec2(local.x, local.z).toVar()
          const thin = mix(plantAxis({ flat, foot, tint: tintMix, sway, stands }), flat, width).toVar()
          at.assign(vec3(thin.x, local.y, thin.y))
        })
      }
      out.assign(vec3(at.x.mul(c).add(at.z.mul(s)), at.y, at.z.mul(c).sub(at.x.mul(s))).mul(sz))
    })
    return out
  })().toVar()
  // The wind moves a blade's tip. Its colour and its wheel track both come from its fixed foot.
  const bladeOffset = (sz: GroundNode) => {
    const foot = trackFootNode(trackFoot).toVar()
    const c = cos(param.x).toVar(), s = sin(param.x).toVar()
    return vec2(foot.x.mul(c).add(foot.y.mul(s)), foot.y.mul(c).sub(foot.x.mul(s))).mul(sz)
  }
  // Culled grass tufts (behind camera, outside horizontal cone, or past drawn reach — >60%
  // of the 360-degree treadmill) collapse to origin with zero scale. Guarding yaw trig, wind,
  // vehicle benders, swish track texture fetch, and vertex soil noise skips all of that ALU per vertex.
  const buildWorldPos = (blendOn: boolean) => Fn(() => {
    // Anchor shared vertex vars at top-level of positionNode so vNormal, vSoil, vMine, and vPack
    // reuse one evaluation instead of re-emitting sizeDist and turned across every varying.
    const coverAnchor = sizeDist.x.add(turned.x).mul(0)
    const out = vec3(origin.x.add(coverAnchor), origin.y, origin.z).toVar()
    const sz = size.toVar()
    If(sz.greaterThan(0.001), () => {
      // Clump lean: the whole plant shears sideways with height.
      const up = turned.y.toVar()
      const lean = vec3(param.z, 0, param.w).mul(up)
      // Wind: a slow gust front crossing the world plus each plant's own flutter, bending the
      // tips and leaving the roots still. Skip wind trig on root vertices where tipness == 0.
      const bend = float(0).toVar()
      const tip = tipness.toVar()
      If(tip.greaterThan(0.001), () => {
        const along = origin.x.mul(windDir.x).add(origin.z.mul(windDir.y))
        const gust = sin(along.mul(0.08).sub(gustPhase)).mul(0.5).add(0.5)
        const flutter = sin(time.mul(2.6).add(origin.x.mul(1.7)).add(origin.z.mul(2.3)))
        bend.assign(tip.mul(tip).mul(sz).mul(gust.mul(0.16).mul(windAmp).add(flutter.mul(0.035))))
      })
      // Vehicles & tyre tracks: skip all 12 benders and swish texture fetch on root vertices (up == 0),
      // and pre-reject each bender by squared radius so >99% of vertices skip sqrt/smoothstep/div.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const press: any = float(0).toVar(), push: any = vec2(0, 0).toVar()
      const lying = float(0).toVar()
      const laid = vec3(0, 0, 0).toVar()
      If(up.greaterThan(0.0001), () => {
        const hasWash = anyBender.greaterThan(0.5)
        const hasSwish = swishTop.greaterThan(0.001).and(swishBend.greaterThan(0.001))
        If(hasWash.or(hasSwish), () => {
          const foot = vec2(origin.x, origin.z).toVar()
          If(hasWash, () => {
            for (let bi = 0; bi < benders.length; bi++) {
              const r = evalBenderFn(foot, benders[bi], benderInvSpan[bi]).toVar()
              If(r.z.greaterThan(press), () => { press.assign(r.z) })
              push.addAssign(r.xy)
            }
          })
          // Skip swish range check, texture fetch, and lay-over trig when swish is inactive or outside map.
          If(hasSwish, () => {
            const edge = foot.sub(swishCentre).abs().toVar()
            const edgeMax = edge.x.max(edge.y).toVar()
            const swishHalf = SWISH_N * SWISH_CELL * 0.5
            If(edgeMax.lessThan(swishHalf), () => {
              const inMap = float(1).toVar()
              If(edgeMax.greaterThan(swishHalf - 3), () => {
                inMap.assign(invHermite(edgeMax, swishHalf - 3, 1 / 3))
              })
              // Read at this blade's own place, turned and scaled with its plant: an Alpine clump is over a
              // metre across, so blades under a tyre can belong to plants centred outside its track (#822).
              const stand = foot.add(bladeOffset(sz)).toVar()
              const track = texture(swish.texture, stand.mul(1 / (SWISH_N * SWISH_CELL)).add(swishShift)).level(float(0)).toVar()
              If(track.z.greaterThan(0.001), () => {
                const raw = track.z.mul(swishTop).min(1).toVar()
                const h = float(1).toVar()
                If(raw.lessThan(0.999), () => { h.assign(hermite(raw, 0, 1)) })
                lying.assign(h.mul(inMap))
                If(lying.greaterThan(0.001), () => {
                  const swept = vec2(track.x, track.y).mul(255 / 127).sub(128 / 127).toVar()
                  const fall = swept.mul(inverseSqrt(swept.dot(swept).max(1e-8))).toVar()
                  const angle = lying.mul(swishBend).mul(LAY).min(1.54).toVar()
                  const sA = sin(angle).toVar()
                  laid.assign(vec3(fall.x.mul(sA), cos(angle).sub(1), fall.y.mul(sA)).mul(up))
                })
              })
            })
          })
        })
      })
      // The wash: pressed and shoved by the benders above, exactly as before.
      const shove = vec3(push.x.mul(0.85), press.mul(-0.72), push.y.mul(0.85)).mul(up).add(laid)
      const shiver = float(0).toVar()
      If(press.greaterThan(0.001), () => {
        shiver.assign(sin(time.mul(23).add(origin.x.mul(5.1)).add(origin.z.mul(3.7))).mul(0.03).mul(press).mul(tip).mul(sz))
      })
      // A plant lying in a track sways less, and takes the wind back as it rises.
      const bendCalm = bend.mul(float(1).sub(lying.mul(0.75))).toVar()
      const blown = vec3(wind.x.mul(bendCalm).add(shiver), 0, wind.y.mul(bendCalm).add(shiver))
      if (blendOn) {
        // Seated on the slope under it and sunk a little (terrain.vegBlend; omitted when off).
        const seatY = seatDropNode(turned.x, turned.z, groundAttr)
        out.addAssign(turned.add(lean).add(blown).add(shove).add(vec3(0, seatY, 0)))
      } else {
        out.addAssign(turned.add(lean).add(blown).add(shove))
      }
    })
    return out
  })()

  // Lit with the ground's normal at the plant's foot, tipped a little toward straight up
  // for the upper parts so tall stems catch some sky. Evaluate view-space transform per vertex,
  // guarded by size > 0.001 so culled tufts skip normalize + mat3*vec3 (pass groundAttr explicitly
  // so node graph traversals still inspect aGround).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const vNormal = varying(Fn(([gAttr]: [any]) => {
    const out = vec3(0, 1, 0).toVar()
    If(size.greaterThan(0.001), () => {
      const groundN = vec3(gAttr.x, gAttr.y, gAttr.z)
      const n = vec3(groundN).toVar()
      If(tipness.greaterThan(0.001), () => {
        n.assign(normalize(mix(groundN, vec3(0, 1, 0), tipness.mul(0.16))))
      })
      out.assign(cameraViewMatrix.mul(vec4(n, 0)).xyz)
    })
    return out
  })(groundAttr))
  material.normalNode = normalize(vNormal)

  // All colour inputs (baseColor, plantTint, soil, size, far, local.y) are per-vertex or
  // per-instance: they are worked out in the vertex stage, guarded by size > 0.001, and the
  // pixel only mixes them. Compile-time specialize on `terrain.vegBlend` and active world biomes
  // (alpine, snow, lava) and rebuild cleanly when either toggles (#151).
  const fallbackSoil = vec3(0.35, 0.3, 0.25)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const plantColour = (): any => {
    const rawMine = baseColor.mul(mix(vec3(1), plantTint, tintMix)).toVar()
    const mine = vec3(rawMine).toVar()
    If(hueOn.greaterThan(0.5), () => {
      mine.assign((hueTurn as any).mul(rawMine).max(0))
    })
    return mine
  }
  const applyCoverGraph = () => {
    const blendOn = Boolean(vegBlend.value)
    const biomeOpts = look?.activeGroundBiomes ?? { alpine: true, snow: true, lava: true }
    const ground = currentFootGround()
    const field = blendOn && inputs.born && biomeOpts.turf && ground && ground.look === look
      ? plantFootColour(ground, TREE_GROUND) : null
    setSunWall(material, field ? { normal: normalView, keeps: null, landOnly: true } : undefined)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    material.positionNode = buildWorldPos(blendOn) as any
    if (blendOn) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const vSoil: any = varying(Fn(() => {
        const out = vec4(fallbackSoil, 1).toVar()
        const sz = size.toVar()
        If(sz.greaterThan(0.001), () => {
          // Where this vertex stands: its own place so a wide plant's roots follow ground colour across it.
          const at = vec3(origin.x.add(turned.x.mul(blendU.x)), origin.y, origin.z.add(turned.z.mul(blendU.x)))
          const usualSoil = () => {
            const surface = look
              ? look.groundSurface(at, groundAttr.y, groundAttr.w, biomeOpts, groundAttr)
              : { col: fallbackSoil as GroundNode, roughness: float(0.9) as GroundNode }
            const soilCol = vec3(surface.col).toVar()
            // The ground as the terrain draws it here, the shade plants leave on it included.
            out.assign(vec4(soilCol.mul(float(1).sub(puddleShadeNode(at.x, at.z))), surface.roughness))
          }
          if (field && inputs.born) {
            // The field includes the meadow and contact shades. Negative roughness
            // marks a blade so the fragment doesn't apply them a second time.
            If(inputs.born.lessThan(0), () => {
              const foot = vec2(origin.x, origin.z).add(bladeOffset(sz))
              out.assign(vec4(field.sampleGround(foot), -0.9))
            }).Else(usualSoil)
          } else usualSoil()
        })
        return out
      })())
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const vMine: any = varying(Fn(() => {
        const out = vec4(0, 0, 0, 0).toVar()
        const sz = size.toVar()
        If(sz.greaterThan(0.001), () => {
          out.assign(vec4(plantColour(), tipness))
        })
        return out
      })())
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const vPack: any = varying(Fn(() => {
        const out = vec4(0, 0, 0, 0).toVar()
        const sz = size.toVar()
        If(sz.greaterThan(0.001), () => {
          const dReach = drawnReach.toVar()
          const far = float(0).toVar()
          If(dist.greaterThan(dReach.mul(0.45)), () => { far.assign(hermite(dist, dReach.mul(0.45), invFarReach)) })
          // How dense the growth round the foot is: one blurred read of the coverage map the
          // terrain shades itself with, faded with distance exactly as the terrain's shade is.
          const dense = float(0).toVar()
          if (coverMap) {
            const shadeReach = reachScale.mul(SHADE_REACH).toVar()
            If(dist.lessThan(shadeReach.mul(0.95)), () => {
              const near = float(1).toVar()
              If(dist.greaterThan(shadeReach.mul(0.5)), () => { near.assign(invHermite(dist, shadeReach.mul(0.5), invShadeSpan)) })
              const d = texture(coverMap, vec2(origin.x, origin.z).mul(1 / (SHADE_N * SHADE_SPACING)).add(coverShift)).level(float(1.5)).r.toVar()
              If(d.greaterThan(0.1), () => {
                If(d.lessThan(0.8), () => {
                  dense.assign(hermite(d, 0.1, 1 / 0.7).mul(near))
                }).Else(() => {
                  dense.assign(near)
                })
              })
            })
          }
          out.assign(vec4(own, local.y.mul(sz), held(float(1).sub(far.mul(0.55)), ARRIVE_COLOUR), dense))
        })
        return out
      })())
      // On shader-f16 WebGPU, fuse rootMix, soil tinting, clumpShade, and roughness into one native f16 call.
      const coverSurface = (Fn((_: unknown[], builder: GroundNode) => {
        if (useShaderF16(builder)) {
          enableF16(builder)
          return coverSurfaceF16({ vSoil, vMine: vMine.xyz, vPack, shadeTint, shadeStrength, blendU })
        }
        const sm = float(0).toVar()
        If(blendU.x.greaterThan(0.5).and(vPack.z.greaterThan(0.001)).and(vPack.x.greaterThan(0.001)), () => {
          sm.assign(rootMixNode(vPack.x).mul(vPack.z))
        })
        const outCol = vSoil.xyz.toVar()
        const outRough = float(1).toVar()
        If(blendU.x.greaterThan(0.5), () => {
          const soilShaded = vSoil.xyz.mul(mix(vec3(1), shadeTint, vPack.w.mul(shadeStrength).mul(0.75)))
          outCol.assign(mix(soilShaded, vMine.xyz, sm).mul(clumpShadeNode(vPack.y, vPack.w)))
          outRough.assign(mix(vSoil.w, float(1), sm))
        })
        return vec4(outCol, outRough)
      })() as GroundNode).toVar()
      // A blade's bend is halfway up. Keep its whole lower half on the ground
      // colour, including on the distant triangles that have no bend vertex.
      const blade = vSoil.w.lessThan(0)
      const upper = vMine.w.mul(2).sub(1).max(0).mul(vPack.z)
      const surface = field ? Fn(() => {
        // A hill already blocks the sun that would cast the tuft's shadow.
        const direct = landSunlightHere.toVar()
        const out = vec4(0).toVar()
        If(blade, () => {
          // Start the clump shade at the bend too. In absolute height its
          // darkest part would be buried in the lower half of a long blade.
          const shade = clumpShadeNode(vPack.y.mul(upper), vPack.w.mul(vPack.z).mul(direct))
          const col = mix(vSoil.xyz, vMine.xyz, upper.mul(vPack.x)).mul(shade)
          out.assign(vec4(col, vSoil.w.negate()))
        }).Else(() => { out.assign(coverSurface) })
        return out
      })().toVar() : coverSurface
      const tip = field ? blade.select(upper.mul(upper), vMine.w) : vMine.w
      material.colorNode = surface.xyz
      material.roughnessNode = surface.w
      if (deviceClassSync() !== 'desktop') useMattePlantLighting(material, tip)
      else useRoughPlantLighting(material, tip)
    } else {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const vSoil: any = varying(Fn(() => {
        const out = vec4(fallbackSoil, 1).toVar()
        const sz = size.toVar()
        If(sz.greaterThan(0.001), () => {
          const surface = look
            ? look.groundSurface(origin, groundAttr.y, groundAttr.w, biomeOpts, groundAttr)
            : { col: fallbackSoil as GroundNode, roughness: float(0.9) as GroundNode }
          const soilCol = vec3(surface.col).toVar()
          const col = vec3(soilCol).toVar()
          If(own.greaterThan(0.001), () => {
            const mine = plantColour()
            const dReach = drawnReach.toVar()
            const far = float(0).toVar()
            If(dist.greaterThan(dReach.mul(0.45)), () => { far.assign(hermite(dist, dReach.mul(0.45), invFarReach)) })
            const showMine = held(own.mul(float(1).sub(far.mul(0.55))), ARRIVE_COLOUR)
            col.assign(mix(soilCol, mine, showMine))
          })
          const h = local.y.mul(sz).toVar()
          const contact = float(0.55).toVar()
          If(h.greaterThan(0.001), () => {
            If(h.lessThan(0.22), () => {
              contact.assign(hermite(h, 0, 1 / 0.22).mul(0.45).add(0.55))
            }).Else(() => {
              contact.assign(1)
            })
          })
          out.assign(vec4(col.mul(contact), 1))
        })
        return out
      })())
      material.colorNode = vSoil.xyz
      material.roughnessNode = float(1)
      if (deviceClassSync() !== 'desktop') useMattePlantLighting(material, float(0))
      else useRoughPlantLighting(material, float(0))
    }
  }
  let currentBlendOn = Boolean(vegBlend.value)
  let currentBiomeKey = look?.groundBiomeKey ?? ''
  applyCoverGraph()
  material.customProgramCacheKey = () => `groundcover:${vegBlend.value ? 'blend' : 'plain'}${look?.groundBiomeKey ?? ''}${ownName}:solid60`
  const rebuildCoverGraph = () => {
    const nextBlendOn = Boolean(vegBlend.value)
    const nextBiomeKey = look?.groundBiomeKey ?? ''
    if (nextBlendOn === currentBlendOn && nextBiomeKey === currentBiomeKey) return
    currentBlendOn = nextBlendOn
    currentBiomeKey = nextBiomeKey
    applyCoverGraph()
    material.needsUpdate = true
  }
  const stopVegParam = params.onChange((id) => {
    if (id === vegBlend.def.id) rebuildCoverGraph()
  })
  const stopBiome = look?.onGroundBiomeChange?.(rebuildCoverGraph)
  let listenersStopped = false
  const stopListeners = () => {
    if (listenersStopped) return
    listenersStopped = true
    stopVegParam()
    stopBiome?.()
  }
  material.userData.stopCoverListeners = stopListeners
  material.addEventListener('dispose', stopListeners)
  // Glow only where the geometry asks for it (hearts and tips), in the plant's own colour.
  // Pulses in slow waves that travel across the ground, so a grove breathes together.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const vertEmissive: any = varying(Fn(() => {
    const out = vec3(0, 0, 0).toVar()
    const sz = size.toVar()
    // Uniform-guard glowScale so daytime frames skip distance Hermite, hueTurn, and pulse sin() on all glowing flora.
    If(sz.greaterThan(0.001).and(glow.greaterThan(0.001)).and(glowScale.greaterThan(0.001)), () => {
      const dReach = drawnReach.toVar()
      const far = float(0).toVar()
      If(dist.greaterThan(dReach.mul(0.45)), () => { far.assign(hermite(dist, dReach.mul(0.45), invFarReach)) })
      const g = held(glow.mul(float(1).sub(far)), ARRIVE_GLOW).toVar()
      If(g.greaterThan(0.001), () => {
        const rawMine = baseColor.mul(mix(vec3(1), plantTint, tintMix)).toVar()
        const mine = vec3(rawMine).toVar()
        If(hueOn.greaterThan(0.5), () => {
          mine.assign((hueTurn as any).mul(rawMine).max(0))
        })
        const pulse = sin(time.mul(1.6).sub(origin.x.mul(0.11)).sub(origin.z.mul(0.08))).mul(0.3).add(0.8)
        out.assign(mine.mul(g).mul(pulse).mul(glowScale))
      })
    })
    return out
  })())
  // Everything that grows or lies on the ground shares the terrain's outdoor night minimum (#715,
  // #814, #826, #1035), with no extra texture. #826 gave it to stones only, to keep the plants'
  // contrast. But on a night dark enough for the minimum to be all that shows of the ground, that left
  // every blade at its true near-black on ground held up to a visible grey: the owner's "gray sheet"
  // with dark flecks (24 December 2026). The minimum now follows each surface's own colour, so a blade
  // keeps its green and its tip stays paler than its root.
  material.emissiveNode = vertEmissive.add(outdoorMinimum(normalView).floor)
  // Low cover decides its own minimum here; the sky light must not add a second one (#1156).
  material.userData.ownNightMinimum = true
  return material
}

const coverSurfaceF16 = wgslFn(`
fn coverSurfaceF16(
  vSoil : vec4<f32>, vMine : vec3<f32>, vPack : vec4<f32>,
  shadeTint : vec3<f32>, shadeStrength : f32, blendU : vec4<f32>
) -> vec4<f32> {
  if (blendU.x <= 0.5) {
    return vec4<f32>(vSoil.xyz, 1.0);
  }
  var sm : f16 = 0.0h;
  if (vPack.z > 0.001 && vPack.x > 0.001) {
    let u = 1.0h - clamp(f16(vPack.x), 0.0h, 1.0h);
    var rm : f16 = 1.0h;
    if (u > 0.001h) {
      let p = f16(blendU.y);
      if (abs(p - ${ROOT_SHARPNESS.toFixed(1)}h) < 0.001h) {
        rm = 1.0h - u * u * u;
      } else {
        rm = 1.0h - pow(u, p);
      }
    }
    sm = rm * f16(vPack.z);
  }
  let tintW = f16(vPack.w) * f16(shadeStrength) * 0.75h;
  let soilShaded = vec3<f16>(vSoil.xyz) * mix(vec3<f16>(1.0h), vec3<f16>(shadeTint), tintW);
  var col = mix(soilShaded, vec3<f16>(vMine), sm);
  let h = vPack.y;
  if (h > 0.0001 && h < ${CLUMP_SHADE_TOP.toFixed(4)} && vPack.w > 0.001 && blendU.z > 0.001) {
    let hf = f16(h);
    var bump : f16 = 0.0h;
    if (hf < ${CLUMP_SHADE_AT.toFixed(4)}h) {
      let t = clamp(hf * ${(1 / CLUMP_SHADE_AT).toFixed(4)}h, 0.0h, 1.0h);
      bump = t * t * (3.0h - t * 2.0h);
    } else {
      let t = clamp((${CLUMP_SHADE_TOP.toFixed(4)}h - hf) * ${(1 / (CLUMP_SHADE_TOP - CLUMP_SHADE_AT)).toFixed(4)}h, 0.0h, 1.0h);
      bump = t * t * (3.0h - t * 2.0h);
    }
    col = col * (1.0h - min(f16(vPack.w) * f16(blendU.z) * ${CLUMP_SHADE.toFixed(4)}h, 0.9h) * bump);
  }
  let rough = mix(f16(vSoil.w), 1.0h, sm);
  return vec4<f32>(vec3<f32>(col), f32(rough));
}
`)

const coverTerrainShadeF16 = wgslFn(`
fn coverTerrainShadeF16(baseCol : vec3<f32>, dIn : f32, nearIn : f32, shadeTint : vec3<f32>, shadeStrength : f32) -> vec3<f32> {
  var shadeW : f16 = 1.0h;
  if (dIn < 0.8) {
    let t = clamp((f16(dIn) - 0.1h) * ${(1 / 0.7).toFixed(4)}h, 0.0h, 1.0h);
    shadeW = t * t * (3.0h - t * 2.0h);
  }
  let w = shadeW * f16(nearIn) * f16(shadeStrength) * 0.75h;
  return vec3<f32>(vec3<f16>(baseCol) * mix(vec3<f16>(1.0h), vec3<f16>(shadeTint), w));
}
`)

/** The ground's tint under dense growth, and how strongly it is applied. */
export const shadeTint = uniform(new THREE.Color(1, 1, 1)).setGroup(renderGroup)
interface CoverTexBackend {
  isWebGPUBackend?: boolean
  device?: {
    queue: {
      writeTexture(
        dest: { texture: unknown; mipLevel: number; origin: { x: number; y: number; z: number } },
        data: ArrayBufferView,
        layout: { offset: number; bytesPerRow: number; rowsPerImage: number },
        size: { width: number; height: number; depthOrArrayLayers: number },
      ): void
    }
  }
  has?(tex: unknown): boolean
  get?(tex: unknown): { texture?: unknown } | undefined
}

let activeCoverUpload: ((renderer: { backend?: unknown }) => void) | null = null
const shadeStrength = uniform(1).setGroup(renderGroup).onRenderUpdate(({ renderer }) => {
  if (renderer && activeCoverUpload) activeCoverUpload(renderer)
})

// ---------------------------------------------------------------------------------------

export class GroundCover implements System {
  /**
   * Whether the ground draws its snow with the f16 simplex noise (WebGPU with shader-f16) or MaterialX
   * Perlin, so the cover's snow mask reads the same field the ground draws (#807). Set by ProceduralTerrain.
   */
  snowF16: () => boolean = () => false
  /**
   * The ground the large plants' trunks cover, once they are there: nothing small grows out of a
   * trunk (#568). They load after the cover is planted. Set by ProceduralTerrain.
   */
  feet: () => SceneryOccupancy | undefined = () => undefined
  /** Paddle fans reserve the whole resting blade and the route down the slope. */
  private plantedFeet() {
    const data = this.sampler.data
    return data.settings.look === 1 ? paddleClearings(data) : this.feet()
  }
  private clearedFeet?: SceneryOccupancy
  private clearing?: GroveFloor
  private readonly group = new THREE.Group()
  private layers: Layer[] = []
  private material: THREE.MeshStandardNodeMaterial[] = []
  /** The night life's one material (fireflies.ts), built with the first world that has any and kept. */
  private flyLook: THREE.SpriteNodeMaterial | null = null
  /** Every plant layer drawn in one call (MergedCover), when mergeDraws is on; null otherwise. */
  private merged: MergedCover | null = null
  /** Opt-in WebGPU compute tile-culling + drawIndirect primary grass layer (?gpuGrass=1, #1659). */
  private gpuGrass: GpuGrassCompute | null = null
  private rendererOf: (() => ComputeRendererLike | null | undefined) | null = null
  private readonly scare = new FireflyScare()
  private disposed = false
  private amount = -1
  /** The sliders the planting was last done for: a change in any replants. */
  private plantedCover = Number.NaN
  private plantedBankMargin = Number.NaN
  private plantedRoad = Number.NaN
  private plantedFlowers = Number.NaN
  private plantedNight = Number.NaN
  private plantedBench = false
  private plantedSeed = Number.NaN
  private plantedGlades = Number.NaN
  private plantedWildflowers = Number.NaN
  private lastHue = Number.NaN
  /** The budget in force: a copy of the cover.* settings, refreshed every frame. */
  private budget: CoverBudget = { ...COVER_LEVELS[4] }
  private vehicles: (() => Iterable<THREE.Object3D>) | null = null
  /** Seconds this cover has run, for the trail behind the nearest vehicle. */
  private clock = 0
  private readonly pressing: { x: number; z: number; r: number; w: number; d2: number; o: THREE.Object3D | null }[] =
    Array.from({ length: 4 }, () => ({ x: 0, z: 0, r: 1, w: 0, d2: Infinity, o: null }))
  private readonly pulses: { x: number; z: number; r: number; w: number; age: number; life: number }[] =
    Array.from({ length: 4 }, () => ({ x: 0, z: 0, r: 1, w: 0, age: 1, life: 0.48 }))
  private pulseCursor = 0
  private trailOf: THREE.Object3D | null = null
  private readonly trail: { x: number; z: number; t: number; r: number; w: number }[] = []
  private readonly trailPool: { x: number; z: number; t: number; r: number; w: number }[] = []
  /**
   * A capture (core/clock.ts; issue 535/619) starts the grass where every run starts it: gust
   * phase, cover clock, and vehicle trails/pulses reset to zero on the capture's clock.
   */
  private readonly stopCaptureReset = onCaptureClock(on => {
    if (!on) return
    gustPhase.value = 0
    this.clock = 0
    while (this.trail.length) this.trailPool.push(this.trail.pop()!)
    this.trailOf = null
    for (const p of this.pulses) { p.age = p.life; p.w = 0 }
  })
  private riversLoaded = false
  private riversData: HeightSampler['data'] | null = null
  private riversSea = Number.NaN
  private riversCache: ReturnType<typeof waterRiverLines> | undefined
  private readonly getRiversBound = (): ReturnType<typeof waterRiverLines> | undefined => {
    const data = this.sampler.data
    if (!this.riversLoaded || this.riversData !== data) {
      this.riversLoaded = true
      this.riversData = data
      this.riversCache = waterRiverLines(data, this.sampler, this.riversSea)
    }
    return this.riversCache
  }
  private readonly heightAtBound = (x: number, z: number): number => this.sampler.heightAt(x, z)
  /** How long replanting may take each frame, in milliseconds. Tests set it to finish at once or to crawl. */
  sliceMs = SLICE_MS
  private treeLine = 0
  /** Coverage of the shading layer, one byte per slot; see SHADE_N. */
  private readonly cover = new Uint8Array(SHADE_N * SHADE_N)
  /** The coverage map's grid against world cells, shared with every layer (#784). */
  private readonly coverOff: CoverOffset = { x: 0, z: 0 }
  /** Complete pre-allocated CPU mipmap chain (176 -> 1) so scrolling grass never triggers 7 GPU mipmap render passes. */
  private readonly coverMips: { data: Uint8Array; width: number; height: number }[] = (() => {
    const mips: { data: Uint8Array; width: number; height: number }[] = [{ data: this.cover, width: SHADE_N, height: SHADE_N }]
    let w = SHADE_N, h = SHADE_N
    while (w > 1 || h > 1) {
      w = Math.max(1, w >> 1); h = Math.max(1, h >> 1)
      mips.push({ data: new Uint8Array(w * h), width: w, height: h })
    }
    return mips
  })()
  private plantedMushrooms?: SceneryOccupancy
  /** True while a rebuild of the ground is under way that ends by replanting this cover itself. */
  replantComing?: () => boolean
  private plantedTrails?: TrailMap
  private readonly coverTex = new THREE.DataTexture(this.cover, SHADE_N, SHADE_N, THREE.RedFormat, THREE.UnsignedByteType)
  private readonly coverDirtyTiles = new Uint8Array(COVER_TILES * COVER_TILES)
  private readonly coverGpuDirtyTiles = new Uint8Array(COVER_TILES * COVER_TILES)
  private coverGpuDirtyCount = 0
  private coverGpuFull = true
  private coverSubWrites = false
  private coverLastGpuTex: unknown = null
  private readonly coverStripScratch = new Uint8Array(SHADE_N * SHADE_N)
  private readonly coverRectX = new Uint8Array(COVER_TILES * COVER_TILES)
  private readonly coverRectY = new Uint8Array(COVER_TILES * COVER_TILES)
  private readonly coverRectW = new Uint8Array(COVER_TILES * COVER_TILES)
  private readonly coverRectH = new Uint8Array(COVER_TILES * COVER_TILES)
  private readonly coverDest = { texture: null as unknown, mipLevel: 0, origin: { x: 0, y: 0, z: 0 } }
  private readonly coverLayout = { offset: 0, bytesPerRow: SHADE_N, rowsPerImage: SHADE_N }
  private readonly coverSize = { width: SHADE_N, height: SHADE_N, depthOrArrayLayers: 1 }
  private readonly boundCoverUpload = (renderer: { backend?: unknown }) => this.uploadCover(renderer)
  private readonly unregisterPrePassSkip: () => void

  /**
   * `exposureOver` reports how many times its daytime value the camera exposure is now.
   * `look` is the terrain's material: plants take their roots' colour from it and it
   * darkens the ground under dense growth.
   */
  constructor(
    private readonly scene: THREE.Scene, private readonly sampler: HeightSampler, private readonly camera: THREE.Camera,
    private readonly exposureOver: () => number = () => 1,
    private readonly look: TerrainMaterial | null = null,
    private readonly mushroomFootprints?: () => SceneryOccupancy | undefined,
    /** Draw every plant layer in one call (MergedCover): on WebGPU where the vertex stage may read storage buffers (coverMergeSupported). */
    private readonly mergeDraws = false,
    private readonly liquidAt: (x: number, z: number) => number = () => seaLevel(),
    private readonly trailMap?: () => TrailMap | undefined,
    /** True while whoever rebuilds the world plants the cover a piece at a time (`slowSteps`), once its ground is there: `update` leaves it alone. */
    private readonly leavesPlanting: () => boolean = () => false,
  ) {
    this.group.name = 'groundcover'
    scene.add(this.group)
    this.unregisterPrePassSkip = registerPrePassSkip(scene, this.group)
    const t = this.coverTex
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    t.magFilter = THREE.LinearFilter
    t.minFilter = THREE.LinearMipmapLinearFilter
    t.generateMipmaps = false
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    t.mipmaps = this.coverMips as any
    t.needsUpdate = true
    activeCoverUpload = this.boundCoverUpload
    look?.setCoverShade((at: GroundNode, col: GroundNode) => {
      // One hardware trilinear mip read over the CPU-mipmapped 176x176 coverage texture
      // (matching coverMaterial's level(1.5) root lookup): eliminates 4 extra texture fetches
      // per foreground terrain pixel while keeping the same ~3-cell soft meadow floor shade.
      return Fn((_: unknown[], builder: GroundNode) => {
        const useF16 = useShaderF16(builder)
        if (useF16) enableF16(builder)
        const baseCol = vec3(col).toVar()
        const out = vec3(baseCol).toVar()
        // Uniform guard skips distance checks on worlds/levels with cover shade off;
        // squared-distance pre-check skips sqrt() + smoothstep() on ~80% of terrain pixels past ~62 m.
        If(shadeStrength.greaterThan(0.001), () => {
          const shadeReach = reachScale.mul(SHADE_REACH).toVar()
          const maxR = shadeReach.mul(0.95).toVar()
          const delta = vec2(at.x, at.z).sub(vec2(cameraPosition.x, cameraPosition.z)).toVar()
          const d2 = delta.dot(delta).toVar()
          If(d2.lessThan(maxR.mul(maxR)), () => {
            const halfReach = shadeReach.mul(0.5).toVar()
            const near = float(1).toVar()
            const mip = float(1.5).toVar()
            // Foreground terrain within min(20 m, halfReach) has near === 1 and mip === 1.5: skip sqrt() and both Hermites.
            If(d2.greaterThan(400).or(d2.greaterThan(halfReach.mul(halfReach))), () => {
              const dist = d2.sqrt().toVar()
              If(dist.greaterThan(halfReach), () => {
                near.assign(invHermite(dist, halfReach, invReachScale.mul(1 / (0.45 * SHADE_REACH))))
              })
              If(dist.greaterThan(20), () => {
                If(dist.lessThan(65), () => {
                  mip.assign(hermite(dist, 20, 1 / 45).add(1.5))
                }).Else(() => {
                  mip.assign(2.5)
                })
              })
            })
            const uv = vec2(at.x, at.z).mul(1 / (SHADE_N * SHADE_SPACING)).add(coverShift)
            const d = texture(t, uv).level(mip).r.toVar()
            // Bare ground/roads/rocks (d <= 0.1) have zero cover shade: skip Hermite, mix, and vec3 multiply.
            If(d.greaterThan(0.1), () => {
              if (useF16) {
                out.assign(coverTerrainShadeF16({ baseCol, dIn: d, nearIn: near, shadeTint, shadeStrength }) as GroundNode)
              } else {
                const shadeW = float(1).toVar()
                If(d.lessThan(0.8), () => {
                  shadeW.assign(hermite(d, 0.1, 1 / 0.7))
                })
                out.assign(baseCol.mul(mix(vec3(1), shadeTint, shadeW.mul(near).mul(shadeStrength).mul(0.75))))
              }
            })
          })
        })
        // The soft shade a plant leaves at its foot (terrain.vegBlend): one read, none while it is off.
        out.mulAssign(float(1).sub(puddleShadeNode(at.x, at.z)))
        return out
      })()
    })
    this.budget = { ...this.budget, density: -1 }
    this.applyBudget()
  }

  /**
   * The graphics level, out of `of` levels. With the three in use today (safe, mobile,
   * desktop) the level takes rows 0, 2 and 4 of COVER_LEVELS; with six it takes its own row.
   */
  setLevel(level: number, of = 3): void {
    const l = Math.max(0, Math.min(of - 1, Math.round(level)))
    this.setBudget(COVER_LEVELS[of >= COVER_LEVELS.length ? l : Math.round(l * (COVER_LEVELS.length - 2) / Math.max(1, of - 1))])
  }

  /**
   * What this device can afford to grow: a row of COVER_LEVELS, or the caller's own.
   * Written to the cover.* settings as a preset, so it does not count as the player's own
   * choice, and applied at once.
   */
  setBudget(budget: CoverBudget): void {
    params.set(coverDensity.def.id, budget.density, 'preset')
    params.set(coverReach.def.id, budget.reach, 'preset')
    params.set(coverDetail.def.id, budget.detailNear, 'preset')
    params.set(coverFlowers.def.id, budget.flowers, 'preset')
    params.set(coverBend.def.id, budget.bend, 'preset')
    params.set(coverNightLife.def.id, budget.nightlife, 'preset')
    this.applyBudget()
  }

  /** A level changed out of view: take its cover budget now, so the preparation draw builds what it plants. */
  prepareClimb(behindVeil = false): void {
    this.applyBudget()
    // The player waits behind a cover: plant it all there, not thicker and thicker after it lifts.
    if (behindVeil) for (const l of this.layers) l.plantAtOnce()
  }

  /** Night life was left out when the layers were made, because this level grew none. */
  private withoutNightLife = false

  /**
   * Plant the layers there are again for the budget now, keeping their meshes, material and
   * shaders: a level change must build nothing in view (#943). False when the layers it needs were
   * never made, as when a world was entered at a level that grows less.
   */
  private replant(): boolean {
    if ((this.gpuGrass !== null) !== this.wantsGpuGrass()) return false
    if (this.budget.density <= 0) {
      // Nothing is drawn; the layers are kept, for the way back.
      this.clearCover()
    } else if (this.layers.length === 0 && !this.gpuGrass || this.withoutNightLife && this.budget.nightlife * terrainNightLife.value > 0) return false
    this.plantedUndergrowth = coverUndergrowth.value
    this.plantedTundra = coverTundra.value
    for (const l of this.layers) l.replant()
    this.puddlesStale = true
    return true
  }

  /** Provide the live WebGPU renderer for the opt-in `?gpuGrass=1` compute path (#1659). */
  setRenderer(renderer: (() => ComputeRendererLike | null | undefined) | null): void {
    this.rendererOf = renderer
  }

  /** Telemetry for the active `?gpuGrass=1` compute path, or null when off / unsupported. */
  get gpuGrassStats(): GpuGrassStats | null {
    return this.gpuGrass?.stats ?? null
  }

  /** Diagnostic-only GPU readback of live indirect tile & instance counts (never called during play). */
  readbackGpuGrassCounts(): Promise<{ activeTiles: number; nearInstances: number; farInstances: number } | null> {
    if (!this.gpuGrass) return Promise.resolve(null)
    return this.gpuGrass.readbackIndirectCounts(this.rendererOf?.() as Parameters<GpuGrassCompute['readbackIndirectCounts']>[0])
  }

  private wantsGpuGrass(density = this.budget.density): boolean {
    return density >= GPU_GRASS_MIN_DENSITY && gpuGrassSupported(this.rendererOf?.())
  }

  private dispatchGpuGrass(): void {
    const gpu = this.gpuGrass
    if (!gpu || this.disposed) return
    if (!this.group.visible || this.amount <= 0 || this.budget.density <= 0 || this.leavesPlanting()) {
      gpu.setVisible(false)
      return
    }
    gpu.dispatch(
      this.rendererOf?.(),
      this.camera,
      this.amount * this.budget.density,
      reachScale.value,
      thinStart.value,
      thinSpan.value,
      lodNear,
      this.seaForRivers(),
    )
  }

  /**
   * A covered draw builds only the shaders of what it draws. The cover is first planted round
   * wherever the camera starts, and once that jumps to the spawn pad it grows back a slice a frame:
   * layers still empty at entry filled in during the first second of play, and the first to need a
   * shader had it built in view (#1045). Nobody sees these frames, so plant all of it before the
   * draw, and give every kind that does not grow round here one plant of no size to draw.
   */
  prepareCoveredDraw(): void {
    this.finishPlanting()
    this.awaitingFirstDraw = true
    for (const layer of this.layers) for (const batch of layer.allBatches) batch.prepareCovered()
    this.dispatchGpuGrass()
  }

  prepareWorldDraw(): void {
    if (!this.disposed) this.dispatchGpuGrass()
  }

  prepareWorldCapture(): void {
    if (!this.disposed) this.dispatchGpuGrass()
  }

  private awaitingFirstDraw = false

  // A late room placement can move the lens after the covered draw. GroundCover.update
  // runs before ChaseCamera.update, so even a settled layer can still be at the pad.
  // The first render update sees the actual lens. Leave later driving on its usual budget.
  renderUpdate(): void {
    if (!this.awaitingFirstDraw) return
    this.awaitingFirstDraw = false
    this.finishPlanting()
  }

  private finishPlanting(): void {
    const slice = this.sliceMs
    this.sliceMs = Infinity
    try { this.update(0) } finally { this.sliceMs = slice }
  }

  /** Take up the cover.* settings if any changed. */
  private applyBudget(): void {
    const was = this.budget
    const density = coverDensity.value, reach = coverReach.value, detailNear = coverDetail.value
    const flowers = coverFlowers.value, bend = coverBend.value, nightlife = coverNightLife.value
    if (was.density === density && was.reach === reach && was.detailNear === detailNear && was.flowers === flowers
      && was.bend === bend && was.nightlife === nightlife
      && this.plantedUndergrowth === coverUndergrowth.value && this.plantedTundra === coverTundra.value) return
    // What is planted depends on these; the rest only changes how it is drawn.
    const replant = was.density !== density || was.flowers !== flowers || was.nightlife !== nightlife
      || this.plantedUndergrowth !== coverUndergrowth.value || this.plantedTundra !== coverTundra.value
    this.budget = { density, reach, detailNear, flowers, bend, nightlife }
    reachScale.value = reach || 1
    invReachScale.value = 1 / reachScale.value
    lodNear = detailNear
    detailEnd.value = grassDetailEnd(detailNear)
    this.group.visible = density > 0
    if (!bend) { for (const b of benders) b.value.w = 0; anyBender.value = 0; swishTop.value = 0; swishBend.value = 0 }
    if (replant) { if (!this.replant()) this.rebuild(true) }
    else for (const l of this.layers) l.redraw()
  }

  private mouths: BurrowSites = []
  setBurrows(sites: BurrowSites): void {
    this.mouths = sites
    for (const layer of this.layers) layer.setBurrows(sites)
  }

  /**
   * The vehicles whose wheels and wash bend the grass: called every frame, so it should
   * return the live objects without allocating.
   */
  setVehicles(vehicles: (() => Iterable<THREE.Object3D>) | null): void { this.vehicles = vehicles }

  /** Trigger a short radial ripple in nearby grass and flowers (blast, gust, shockwave). */
  pulse(x: number, z: number, radius: number, strength = 1): void {
    if (this.disposed || !Number.isFinite(x + z + radius + strength) || !(radius > 0) || !(strength > 0)) return
    let slot = this.pulses[0]
    let found = false
    for (let i = 0; i < this.pulses.length; i++) {
      if (this.pulses[i].age >= this.pulses[i].life) { slot = this.pulses[i]; found = true; break }
    }
    if (!found) {
      slot = this.pulses[this.pulseCursor]
      this.pulseCursor = (this.pulseCursor + 1) & 3
    }
    slot.x = x
    slot.z = z
    slot.r = Math.max(2, Math.min(24, radius))
    slot.w = Math.max(0.25, Math.min(1.6, strength))
    slot.age = 0
    slot.life = 0.48
  }

  /** What is pressing the grass now: (x, z, radius, how hard) for each bender in use. For tests and the lab. */
  pressed(): { x: number; z: number; r: number; w: number }[] {
    return benders.map((b) => ({ x: b.value.x, z: b.value.y, r: b.value.z, w: b.value.w })).filter((b) => b.w > 0)
  }

  /** How many plants each layer draws now, and whether every layer has caught up with the camera. */
  stats(): { drawn: number[]; near: number[]; shapes: number[][]; planted: number[]; names: string[]; settled: boolean } {
    // Count what is drawn from where the camera is now, not from where the instances were last
    // written: those can lag the camera by a margin, which made budget counts depend on its path.
    const p = this.camera.position
    for (const l of this.layers) if (l.kind !== 'motes') l.refreshDrawn(p.x, p.z)
    this.merged?.sync()
    return {
      drawn: this.layers.map((l) => l.drawn), near: this.layers.map((l) => l.drawnNear),
      shapes: this.layers.map((l) => l.drawnByShape),
      planted: this.layers.map((l) => l.planted),
      names: this.layers.map((l) => l.name),
      settled: this.layers.every((l) => l.settled),
    }
  }

  private updateCoverMipmaps(): void {
    const dirty = this.coverDirtyTiles
    let anyDirty = false
    for (let i = 0; i < dirty.length; i++) {
      if (dirty[i]) { anyDirty = true; break }
    }
    if (!anyDirty) return
    const mips = this.coverMips
    // Mips 1..4 (88, 44, 22, 11) align exactly on the 11x11 tile grid (176 = 11 * 16): update only dirty tiles.
    for (let level = 1; level <= 4 && level < mips.length; level++) {
      const prev = mips[level - 1], cur = mips[level]
      const src = prev.data, dst = cur.data
      const sw = prev.width, dw = cur.width
      const tw = COVER_TILE >> level
      for (let ty = 0; ty < COVER_TILES; ty++) {
        const tileRow = ty * COVER_TILES
        const y0 = ty * tw
        for (let tx = 0; tx < COVER_TILES; tx++) {
          if (!dirty[tileRow + tx]) continue
          const x0 = tx * tw
          for (let dy = 0; dy < tw; dy++) {
            const y = y0 + dy
            const r0 = (y << 1) * sw, r1 = r0 + sw, dr = y * dw
            for (let dx = 0; dx < tw; dx++) {
              const x = x0 + dx, sx = x << 1
              dst[dr + x] = (src[r0 + sx] + src[r0 + sx + 1] + src[r1 + sx] + src[r1 + sx + 1] + 2) >> 2
            }
          }
        }
      }
    }
    // Mips 5..7 (5x5, 2x2, 1x1 = 30 bytes total): recompute whole so odd dimensions stay bit-identical.
    for (let level = 5; level < mips.length; level++) {
      const prev = mips[level - 1], cur = mips[level]
      const src = prev.data, dst = cur.data
      const sw = prev.width, sh = prev.height, dw = cur.width, dh = cur.height
      for (let y = 0; y < dh; y++) {
        const y0 = y << 1
        const y1 = y0 + 1 < sh ? y0 + 1 : y0
        const r0 = y0 * sw, r1 = y1 * sw, dr = y * dw
        for (let x = 0; x < dw; x++) {
          const x0 = x << 1
          const x1 = x0 + 1 < sw ? x0 + 1 : x0
          dst[dr + x] = (src[r0 + x0] + src[r0 + x1] + src[r1 + x0] + src[r1 + x1] + 2) >> 2
        }
      }
    }
    if (this.coverSubWrites) {
      const gpuDirty = this.coverGpuDirtyTiles
      for (let i = 0; i < dirty.length; i++) {
        if (dirty[i]) {
          dirty[i] = 0
          if (!gpuDirty[i]) { gpuDirty[i] = 1; this.coverGpuDirtyCount++ }
        }
      }
    } else {
      dirty.fill(0)
      this.coverTex.needsUpdate = true
    }
  }

  /**
   * Flush only the changed 16x16 tiles (and their aligned mips) straight into the WebGPU
   * coverage texture instead of re-uploading all 8 full mip levels on every scroll step.
   */
  uploadCover(renderer: { backend?: unknown }): void {
    if (this.disposed) return
    const backend = renderer.backend as CoverTexBackend | undefined
    const queue = backend?.isWebGPUBackend ? backend.device?.queue : undefined
    if (!queue || !backend?.has?.(this.coverTex)) return
    const gpuTex = backend.get?.(this.coverTex)?.texture
    if (!gpuTex) return
    if (!this.coverSubWrites) {
      this.coverLastGpuTex = gpuTex
      this.coverSubWrites = true
      this.coverGpuFull = false
      this.coverGpuDirtyTiles.fill(0)
      this.coverGpuDirtyCount = 0
      return
    }
    if (this.coverLastGpuTex !== gpuTex) {
      this.coverLastGpuTex = gpuTex
      this.coverGpuFull = true
      this.coverGpuDirtyTiles.fill(0)
      this.coverGpuDirtyCount = 0
    }
    if (!this.coverGpuFull && this.coverGpuDirtyCount === 0) return
    const mips = this.coverMips
    const dest = this.coverDest, layout = this.coverLayout, size = this.coverSize
    dest.texture = gpuTex
    size.depthOrArrayLayers = 1
    if (this.coverGpuFull || this.coverGpuDirtyCount >= COVER_TILES * COVER_TILES) {
      dest.origin.x = 0
      dest.origin.y = 0
      layout.offset = 0
      for (let level = 0; level < mips.length; level++) {
        const mip = mips[level]
        dest.mipLevel = level
        layout.bytesPerRow = mip.width
        layout.rowsPerImage = mip.height
        size.width = mip.width
        size.height = mip.height
        queue.writeTexture(dest, mip.data, layout, size)
      }
      this.coverGpuFull = false
      this.coverGpuDirtyTiles.fill(0)
      this.coverGpuDirtyCount = 0
      return
    }
    const gpuDirty = this.coverGpuDirtyTiles
    const scratch = this.coverStripScratch
    // Coalesce adjacent dirty 16x16 tiles into maximal 2D rectangles (horizontal + vertical runs)
    // so vertical scrolling strips upload in one writeTexture call per mip instead of 11.
    const rX = this.coverRectX, rY = this.coverRectY, rW = this.coverRectW, rH = this.coverRectH
    let rectCount = 0
    let minTx = COVER_TILES, maxTx = -1, minTy = COVER_TILES, maxTy = -1
    for (let ty = 0; ty < COVER_TILES; ty++) {
      const rowBase = ty * COVER_TILES
      let tx = 0
      while (tx < COVER_TILES) {
        if (!gpuDirty[rowBase + tx]) { tx++; continue }
        const startTx = tx
        while (tx < COVER_TILES && gpuDirty[rowBase + tx]) tx++
        let endTy = ty + 1
        while (endTy < COVER_TILES) {
          const nextBase = endTy * COVER_TILES
          let allDirty = true
          for (let x = startTx; x < tx; x++) {
            if (!gpuDirty[nextBase + x]) { allDirty = false; break }
          }
          if (!allDirty) break
          endTy++
        }
        for (let y = ty; y < endTy; y++) {
          const b = y * COVER_TILES
          for (let x = startTx; x < tx; x++) gpuDirty[b + x] = 0
        }
        rX[rectCount] = startTx
        rY[rectCount] = ty
        rW[rectCount] = tx - startTx
        rH[rectCount] = endTy - ty
        rectCount++
        if (startTx < minTx) minTx = startTx
        if (tx - 1 > maxTx) maxTx = tx - 1
        if (ty < minTy) minTy = ty
        if (endTy - 1 > maxTy) maxTy = endTy - 1
      }
    }
    this.coverGpuDirtyCount = 0
    if (rectCount === 0) return

    for (let level = 0; level <= 1 && level < mips.length; level++) {
      const mip = mips[level]
      const data = mip.data, mw = mip.width
      const tw = COVER_TILE >> level
      dest.mipLevel = level
      for (let i = 0; i < rectCount; i++) {
        const startTx = rX[i], startTy = rY[i], spanTiles = rW[i], spanRows = rH[i]
        const spanW = spanTiles * tw
        const spanH = spanRows * tw
        const y0 = startTy * tw
        dest.origin.x = startTx * tw
        dest.origin.y = y0
        layout.rowsPerImage = spanH
        size.width = spanW
        size.height = spanH
        if (spanTiles === COVER_TILES) {
          layout.offset = y0 * mw
          layout.bytesPerRow = mw
          queue.writeTexture(dest, data, layout, size)
        } else {
          const x0 = startTx * tw
          for (let r = 0; r < spanH; r++) {
            const srcOff = (y0 + r) * mw + x0
            scratch.set(data.subarray(srcOff, srcOff + spanW), r * spanW)
          }
          layout.offset = 0
          layout.bytesPerRow = spanW
          queue.writeTexture(dest, scratch.subarray(0, spanW * spanH), layout, size)
        }
      }
    }
    // Mip 2 (44x44): upload one single bounding rect covering all dirty tiles (<= 1.9 KB).
    if (2 < mips.length) {
      const mip = mips[2]
      const data = mip.data, mw = mip.width
      const tw = COVER_TILE >> 2
      const spanTiles = maxTx - minTx + 1
      const spanW = spanTiles * tw
      const spanH = (maxTy - minTy + 1) * tw
      const x0 = minTx * tw, y0 = minTy * tw
      dest.mipLevel = 2
      dest.origin.x = x0
      dest.origin.y = y0
      layout.rowsPerImage = spanH
      size.width = spanW
      size.height = spanH
      if (spanTiles === COVER_TILES) {
        layout.offset = y0 * mw
        layout.bytesPerRow = mw
        queue.writeTexture(dest, data, layout, size)
      } else {
        for (let r = 0; r < spanH; r++) {
          const srcOff = (y0 + r) * mw + x0
          scratch.set(data.subarray(srcOff, srcOff + spanW), r * spanW)
        }
        layout.offset = 0
        layout.bytesPerRow = spanW
        queue.writeTexture(dest, scratch.subarray(0, spanW * spanH), layout, size)
      }
    }
    // Mips 3..7 (22x22 down to 1x1 = 635 bytes total): 1 whole-mip write each instead of tiny 2x2 tiles.
    dest.origin.x = 0
    dest.origin.y = 0
    layout.offset = 0
    for (let level = 3; level < mips.length; level++) {
      const mip = mips[level]
      dest.mipLevel = level
      layout.bytesPerRow = mip.width
      layout.rowsPerImage = mip.height
      size.width = mip.width
      size.height = mip.height
      queue.writeTexture(dest, mip.data, layout, size)
    }
  }

  private clearCover(): void {
    for (let i = 0; i < this.coverMips.length; i++) this.coverMips[i].data.fill(0)
    this.coverDirtyTiles.fill(0)
    if (this.coverSubWrites) {
      this.coverGpuFull = true
      this.coverGpuDirtyTiles.fill(0)
      this.coverGpuDirtyCount = 0
    } else {
      this.coverTex.needsUpdate = true
    }
  }

  /** The terrain changed: replant for the new world. */
  /**
   * The camera was carried a whole tile (dx, dz metres) across the world's seam (#784): carry every
   * layer with it, and move the coverage map's grid by the same number of cells, so nothing is
   * replanted and the ground's shading under the grass does not change. A layer whose cells do
   * not divide the tile is replanted as before.
   */
  shiftTile(dx: number, dz: number): void {
    if (this.disposed || !Number.isFinite(dx + dz)) return
    this.lastX += dx
    this.lastZ += dz
    const cx = Math.round(dx / SHADE_SPACING), cz = Math.round(dz / SHADE_SPACING)
    const shade = Math.abs(cx * SHADE_SPACING - dx) < 1e-6 && Math.abs(cz * SHADE_SPACING - dz) < 1e-6
    let shadeCarried = true
    for (const l of this.layers) {
      const carried = l.shiftTile(dx, dz)
      if (l.kind === 'grass' && !carried) shadeCarried = false
    }
    if (this.gpuGrass) this.gpuGrass.shiftTile(dx, dz)
    if (shade && shadeCarried) {
      this.coverOff.x = wrapIndex(this.coverOff.x - cx, SHADE_N)
      this.coverOff.z = wrapIndex(this.coverOff.z - cz, SHADE_N)
      ;(coverShift.value as THREE.Vector2).set(this.coverOff.x / SHADE_N, this.coverOff.z / SHADE_N)
    }
    if (swish.shiftTile(dx, dz)) {
      swishShift.value.set(swish.offX / SWISH_N, swish.offZ / SWISH_N)
      swishCentre.value.copy(swish.centre)
    }
    this.scare.shiftTile(dx, dz)
    for (let i = 0; i < this.pulses.length; i++) {
      const p = this.pulses[i]
      if (p.age < p.life) { p.x += dx; p.z += dz }
    }
    if (this.vehicles) {
      for (const o of this.vehicles()) {
        const was = this.last.get(o)
        if (was) { was.x += dx; was.z += dz }
        const wt = this.trails.get(o)
        if (wt) {
          for (let i = 0; i < wt.length; i += 2) {
            if (Number.isFinite(wt[i])) wt[i] += dx
            if (Number.isFinite(wt[i + 1])) wt[i + 1] += dz
          }
        }
      }
    }
    // Otherwise the shading layer kept its slot offset and replants under it: so does the map.
    // The contact shade under the plants is redrawn round the camera at the next update, not after
    // its usual 0.1 s wait; the bend trail behind the nearest vehicle moves with it.
    this.puddlesStale = true
    this.puddlesAt = -1
    for (const t of this.trail) { t.x += dx; t.z += dz }
  }

  /**
   * `reshaped`: this is the same world under a brush stroke, which moved the ground at `moved`. The plants stand on while they are
   * planted again. Planted in one go they held the picture for up to 169 ms on Alpine (#542). `moved` is null where all of it moved.
   */
  rebuild(reshaped = false, moved?: GroundTiles | null): void {
    if (this.disposed) return
    // The same world under a brush stroke plants the same layers, so what draws them is kept for them (MergedCover.adopt).
    let kept = reshaped ? this.merged : null
    if (kept) this.merged = null
    const was = this.layers, before = this.puddleTerrain
    this.disposeLayers(true)
    const data = this.sampler.data
    const flora = floraForLook(data.settings.look)
    const ascent = alpineAscentActive(data)
    const glacial = isFreshwaterWorld(data)
    const sierra = sierraForestActive(data)
    if (data !== this.puddleTerrain) {
      this.resetTransientEffects()
      if (glacial || this.puddleTerrain && isFreshwaterWorld(this.puddleTerrain)) {
        this.hidePuddles()
      }
    }
    this.puddleTerrain = data
    if (glacial && this.budget.density > 0) prepareSierraRootContacts(data)
    this.treeLine = sierra ? SIERRA_TREE_LINE : ascent ? alpineCanopyLine(data) : data.layout.summitHeight * 0.3
    const revisedAlpine = glacial && alpineRevision(data.settings) >= 1
    // On revised Alpine worlds, shift the ground shade beneath dense grass toward natural deep
    // woodland moss so the turf bed reads earthy forest green rather than brown mud or neon lawn (#762).
    shadeTint.value.setHex(revisedAlpine ? 0x4b783c : glacial ? 0xc4bc90 : flora.shade)
    // Lake worlds from before the revision keep their soil: it is already as light as the half taken off here.
    const tone = glacial && Math.round(data.settings.look) === LOOK_ALPINE ? grassTone.value : 0
    if (revisedAlpine) shadeTint.value.lerp(NO_SHADE, 0.5 * tone)
    const olive = tone > 0 ? MEADOW_GREEN[revisedAlpine ? 0 : 1].map((green, c) => 1 + (OLIVE_BLADE[c] / green - 1) * tone) : null
    // A level that grows nothing builds no layers and leaves the ground unshaded. Night
    // life the device or the room has turned off is not built either.
    const nightLife = this.budget.nightlife * terrainNightLife.value
    this.withoutNightLife = !(nightLife > 0)
    const specs = (this.budget.density > 0 ? flora.layers(this.treeLine, glacial).filter((spec) => !spec.motes || nightLife > 0) : []).map((spec) => {
      if (spec.motes) return spec
      const expandedN = effectiveGroundCoverGridN(spec.n, spec.spacing, BLOCK)
      return expandedN === spec.n ? spec : { ...spec, n: expandedN }
    })
    const tracks = roadsAreTracks(data.settings.look)
    this.plantedMushrooms = this.mushroomFootprints?.()
    this.plantedTrails = this.trailMap?.()
    this.clearedFeet = this.plantedFeet()
    this.clearing = undefined
    // The plant seed reshuffles placement and colour picks; 0 is the planet's own.
    const seed = data.seed * 31 + 77 + Math.round(terrainFloraSeed.value) * 7919
    const valley = !sierra && (ascent || alpineValleyActive(data))
    const forestFloor = this.budget.density > 0 ? alpineForestFloorSampler(this.sampler) : undefined
    const floor = { shelter: 0, root: 0, meadow: 0, soil: 0, dry: 0, grove: 0 }
    const multiLake = glacial && !usesGlacialBasinPasses(data) && isMultiLakeWorld(data)
    // One basin frame per rebuild (#762): the lake, islets and pad move and turn by seed on rev 0-1 worlds.
    const frame = sierra && !multiLake ? sierraBasinFrame({ seed: data.seed, settings: data.settings, size: data.size }) : undefined
    const shoreField = glacial && !multiLake ? makeSierraShoreField(data.size, seed, this.heightAtBound, frame) : null
    const multiLakePrimaryElev = multiLake ? (freshwaterLakesOf(data).find(l => l.primary)?.elevation ?? 10) : 0
    const multiLakePatchPeriod = Math.max(1, Math.round(data.size / 9))
    const multiLakeRegionPeriod = Math.max(1, Math.round(data.size / 32))
    const multiLakeDetail = multiLakePatchPeriod / data.size
    const multiLakeBroad = multiLakeRegionPeriod / data.size
    const MULTI_DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1],
      [Math.SQRT1_2, Math.SQRT1_2], [-Math.SQRT1_2, Math.SQRT1_2],
      [-Math.SQRT1_2, -Math.SQRT1_2], [Math.SQRT1_2, -Math.SQRT1_2]] as const
    const multiLakeDryFootprint = (x: number, z: number, radius: number, minimum: number): boolean => {
      if (!(this.heightAtBound(x, z) >= minimum)) return false
      for (const [dx, dz] of MULTI_DIRS) {
        if (!(this.heightAtBound(x + dx * radius, z + dz * radius) >= minimum)) return false
      }
      return true
    }
    const multiLakeShoreAt = multiLake
      ? (wx: number, wz: number, y: number, out: typeof shore): number | undefined => {
          const patch = pperlin(wx * multiLakeDetail, wz * multiLakeDetail, seed + 137, multiLakePatchPeriod, multiLakePatchPeriod)
          const region = pperlin(wx * multiLakeBroad, wz * multiLakeBroad, seed + 211, multiLakeRegionPeriod, multiLakeRegionPeriod)
          out.open = false
          out.turf = smoothstep(-0.25, 0.25, region * 0.56 + patch * 0.75)
          out.bank = out.gravel = out.shoulder = 0
          const hit = nearestFreshwaterLake(data, wx, wz, 34)
          if (!hit) return undefined
          const elev = hit.lake.elevation
          const height = y - elev
          if (!(height >= 0.04 && height < 14)) return elev
          let distance = 20
          for (const probe of [4, 8, 13, 18]) {
            let found = false
            for (const [dx, dz] of MULTI_DIRS) {
              if (this.heightAtBound(wx + dx * probe, wz + dz * probe) < elev - 0.08) { found = true; break }
            }
            if (found) { distance = probe; break }
          }
          out.gravel = (1 - smoothstep(2, 11, distance)) * (1 - smoothstep(2, 5, height)) *
            smoothstep(-0.12, 0.24, region * 0.8 - patch * 0.53)
          out.bank = (1 - smoothstep(9, 20, distance)) * smoothstep(0.18, 1.25, height) *
            (1 - smoothstep(7, 13, height))
          const dryCrest = smoothstep(0.68, 1.28, height) * (1 - smoothstep(2.9, 5.4, height))
          const run = smoothstep(-0.20, 0.32, region * 0.90 + patch * 0.35)
          out.shoulder = out.bank * dryCrest * (0.30 + 0.70 * run) * (1 - smoothstep(0.19, 0.66, out.gravel))
          return elev
        }
      : null
    const dryFoot = multiLakeShoreAt ? multiLakeDryFootprint :
      (x: number, z: number, r: number, minH: number) => sierraDryFootprint(this.heightAtBound, x, z, r, minH, frame)
    const shore = { bank: 0, gravel: 0, turf: 0, shoulder: 0, open: false }
    // Revision 0 keeps its plants exactly; revised worlds thin the cover by height zone.
    const zoneFloor = glacial && alpineRevision(data.settings) >= 1 ? zoneFloorField(data, this.heightAtBound, this.snowF16(), (x, z, n) => this.sampler.heightAndNormalAt(x, z, n)) : null
    const zone: ZoneFloor = { share: 1, tundra: 0, scour: 0, lee: 0, snowFree: 1 }
    this.plantedRockThreshold = coverRockThreshold.value
    this.plantedRockBand = coverRockBand.value
    this.plantedTalus = zoneTalusAmount.value * (0.5 + 0.5 * zoneTint.value)
    this.plantedBlend = terrainBlendWidth.value
    this.plantedPbr = this.photographedRock()
    this.plantedCavity = terrainCavityAO.value > 0.5
    this.plantedF16 = this.snowF16()
    const rockOptions = {
      pbr: this.plantedPbr, blend: this.plantedBlend, cavityOn: this.plantedCavity,
      useF16: this.plantedF16, shift: seamShift.value, lakes: inlandWaterFor(data, seaLevel(), worldSeaKind.value),
      ignoreBelow: Math.max(0, this.plantedRockThreshold - this.plantedRockBand), talus: this.plantedTalus,
    }
    const rockAt = specs.length ? terrainRockField(data, rockOptions) : undefined
    const cliffAt = specs.some(spec => spec.ownRockRule) ? terrainRockField(data, { ...rockOptions, basalt: false }) : undefined
    const stoneSnowHeight = terrainSnowHeight(data)
    const stoneSnowCavity = stoneSnowHeight < 10000 && data.settings.look === 2 && ascent && ((data.settings.alpineRelief ?? 0) === 4 || (data.settings.alpineRelief ?? 0) === 3)
      ? cachedCavity(data)
      : null
    const stoneSnowQuery: TerrainSnowQuery = {
      x: 0, y: 0, z: 0, seamShiftX: 0, seamShiftZ: 0, nx: 0, ny: 1, nz: 0,
      look: data.settings.look, snowHeight: stoneSnowHeight, summit: data.layout.summitHeight,
      zoneTop: alpineRevision(data.settings) >= 1 ? zoneTop(data) : 0,
      alpineAscent: ascent, alpineRelief: data.settings.alpineRelief ?? 0,
      alpineRev: alpineRevision(data.settings), blendWidth: 1, cavity: 0, roadDist: 1e6,
      useF16: this.snowF16(), zoneSnowOn: zoneSnowOn.value, zoneSnowLine: zoneSnowLine.value,
      zoneSnowSoftness: zoneSnowSoftness.value, zoneSnowAspect: zoneSnowAspect.value,
      zoneSnowHold: zoneSnowHold.value, zoneWindScour: zoneWindScour.value,
    }
    const stoneSnowFree = (sx: number, sy: number, sz: number, nx: number, ny: number, nz: number): number => {
      // Glacial's snow is drawn over its ground and does not decide where its stones lie (#1441).
      if (!(stoneSnowHeight < 10000) || data.settings.look === LOOK_GLACIAL) return 1
      stoneSnowQuery.x = sx; stoneSnowQuery.y = sy; stoneSnowQuery.z = sz
      stoneSnowQuery.nx = nx; stoneSnowQuery.ny = ny; stoneSnowQuery.nz = nz
      stoneSnowQuery.cavity = stoneSnowCavity ? sampleCavity(stoneSnowCavity, data.size, data.cell, sx, sz) : 0
      const snow = evalTerrainSnowCover(stoneSnowQuery)
      return 1 - smoothstep(0.32, 0.5, snow)
    }
    const sierraCover = { grass: 0, scrub: 0, sprigs: 0 }
    // Undergrowth drifts (#762): runs some fifteen to thirty metres long with open gaps between,
    // so the banks keep ways down to the water for animals and vehicles.
    const driftPeriod = Math.max(1, Math.round(data.size / 24))
    const driftScale = driftPeriod / data.size
    const meadowGrass = sierraMeadowGrass.value
    // Waterline drift lanes: about 50 m wavelength, so drifts run some twenty to thirty metres.
    const edgePeriod = Math.max(1, Math.round(data.size / 48))
    const edgeScale = edgePeriod / data.size
    const underAmount = sierraUndergrowth.value
    // The waterline drifts reach six metres up the bank where the level affords the undergrowth
    // (cover.undergrowth 0.7 and up), four on phone Medium.
    // The waterline grid is 0.6 m; below High it is thinned below the 0.8 m grid's density, so phone
    // Medium's bank count does not rise.
    // Sward patches (#762): a six-metre field shared by the short sward and the taller clumps, so
    // grass gathers into continuous patches with bare soil only between some of them.
    const swardPeriod = Math.max(1, Math.round(data.size / 6))
    const swardScale = swardPeriod / data.size
    const swardPatch = (x: number, z: number) => {
      const broad = pperlin(x * swardScale, z * swardScale, data.seed + 763, swardPeriod, swardPeriod)
      const fine = pperlin(x * swardScale * 3, z * swardScale * 3, data.seed + 764, swardPeriod * 3, swardPeriod * 3)
      return broad + 0.35 * fine
    }
    const islandPeriod = Math.max(1, Math.round(data.size / 22))
    const islandScale = islandPeriod / data.size
    const canopy = ascent ? forestOccupancy(data) : null
    const boulderProx = (shoreField || multiLakeShoreAt) ? sierraShoreBoulderProximity(data) : null
    const boulderHit: ShoreBoulderProximity = { inside: false, rim: 0 }
    const seedOf = (i: number): number => (seed + i * 1013) | 0
    const useGpuGrass = this.wantsGpuGrass()
      && specs.some((s) => !!s.shade && !s.motes && s.spacing === SHADE_SPACING && s.n >= SHADE_N && !s.shapes)
    const gpuSpecIndex = useGpuGrass
      ? specs.findIndex((s) => !!s.shade && !s.motes && s.spacing === SHADE_SPACING && s.n >= SHADE_N && !s.shapes)
      : -1
    const cpuSpecs = gpuSpecIndex >= 0 ? specs.filter((_, idx) => idx !== gpuSpecIndex) : specs
    const cpuSeedOf = (i: number): number => seedOf(gpuSpecIndex >= 0 && i >= gpuSpecIndex ? i + 1 : i)
    const goesOn = reshaped && moved !== null && was.length > 0 && was.length <= cpuSpecs.length && was.every((layer, i) => layer.holds(cpuSpecs[i], cpuSeedOf(i)))
    if (!goesOn) {
      // New layers start with their slots at the map's own grid.
      this.coverOff.x = 0; this.coverOff.z = 0
      ;(coverShift.value as THREE.Vector2).set(0, 0)
      this.clearCover()
    }
    if (gpuSpecIndex >= 0) {
      const gpuSpec = specs[gpuSpecIndex]
      const gpuSeed = seedOf(gpuSpecIndex)
      const shapes = layerShapes(gpuSpec)
      const primaryShape = shapes[0]
      const gpuSea = glacial ? seaLevel() : worldLavaAltitude.value
      const gpuDryMargin = revisedAlpine ? 0.16 : (sierra ? SIERRA_PLANT_HEIGHT : SHORE_MARGIN)
      const gpuSlopeMin = glacial ? 0.56 : 0.84
      const gpuMaxHeight = gpuSpec.maxHeight ?? Infinity
      const gpuForestOcc = forestOccupancy(data)
      const gpuRivers = waterRiverLines(data, this.sampler, gpuSea)
      const gpuBankMargin = data.settings.kind === KIND_VOLCANIC ? bankMarginNow() : 0
      const gpuClearCircles: { x: number; z: number; r2: number }[] = []
      if (data.monument) {
        const mr = data.monument.radius + 4
        gpuClearCircles.push({ x: data.monument.x, z: data.monument.z, r2: mr * mr })
      }
      for (const c of data.caves ?? []) {
        const cr = c.poolRadius + 1.5
        gpuClearCircles.push({ x: c.poolX, z: c.poolZ, r2: cr * cr })
      }
      for (const sb of data.spaceBases ?? []) {
        for (const { x, z, r } of spaceBaseBare(sb)) gpuClearCircles.push({ x, z, r2: r * r })
      }
      for (const a of data.arches ?? []) {
        const pr = a.pierRadius + 4, pr2 = pr * pr
        for (const p of archPierPositions(a)) gpuClearCircles.push({ x: p.x, z: p.z, r2: pr2 })
      }
      for (const c of [...plateClearings(data), ...singerClearings(data)]) {
        gpuClearCircles.push({ x: c.x, z: c.z, r2: c.radius * c.radius })
      }
      const gpuArchSites = (data.architectures ?? []).map((site) => ({
        x: site.x, z: site.z, dirX: site.dirX, dirZ: site.dirZ,
        alongHalf: site.radius + 5, acrossHalf: site.radius * 0.65,
      }))
      const gpuWorldSize = data.size
      const gpuWaterMargin = multiLake ? gpuDryMargin : 0.3
      const gpuRockStop = this.plantedRockThreshold
      const gpuRockStart = Math.max(0, gpuRockStop - this.plantedRockBand)
      const gpuHasLava = !!(data.lava.lake || data.lava.pools.length || data.lava.rivers.length)
      const gpuHasCavern = !!(data.caverns && data.caverns.length)
      const gpuFloraHere: FloraHere = { clear: false, extra: 0 }
      const gpuMaskSampler = {
        allowAt: (wx: number, wz: number, y: number, _rd: number): number => {
          if (y < gpuSea + gpuDryMargin || y > gpuMaxHeight) return 0
          if (data.scatter?.length && floraAt(data.scatter, gpuWorldSize, wx, wz, gpuFloraHere).clear) return 0
          if (gpuForestOcc.overlaps(wx, wz, SceneryCatalog.grass.radius)) return 0
          if (this.plantedMushrooms?.overlaps(wx, wz, SceneryCatalog.grass.radius)) return 0
          if (this.clearedFeet?.overlaps(wx, wz, SceneryCatalog.grass.radius)) return 0
          if (gpuHasCavern && nearCavern(data, wx, wz, 21)) return 0
          for (let ci = 0; ci < gpuClearCircles.length; ci++) {
            const c = gpuClearCircles[ci]
            const cdx = wrapDelta(c.x, wx, gpuWorldSize), cdz = wrapDelta(c.z, wz, gpuWorldSize)
            if (cdx * cdx + cdz * cdz < c.r2) return 0
          }
          for (let ai = 0; ai < gpuArchSites.length; ai++) {
            const site = gpuArchSites[ai]
            const dx = wrapDelta(site.x, wx, gpuWorldSize), dz = wrapDelta(site.z, wz, gpuWorldSize)
            const along = dx * site.dirX + dz * site.dirZ
            const across = dx * site.dirZ - dz * site.dirX
            if (Math.abs(along) < site.alongHalf && Math.abs(across) < site.acrossHalf) return 0
          }
          if (gpuHasLava && lavaSurfaceAt(data.lava, wx, wz, -1e9, gpuRivers, undefined, riverProfileAt) > y - gpuWaterMargin) return 0
          if (gpuRivers && data.settings.kind !== KIND_VOLCANIC) {
            for (let ri = 0; ri < gpuRivers.length; ri++) {
              const { width, bounds } = data.lava.rivers[ri]
              const near = width * 0.5 + RIVER_MARGIN, half = near + RIVER_WIDEN
              const rx = nearestImage(wx, (bounds.minX + bounds.maxX) * 0.5, gpuWorldSize)
              const rz = nearestImage(wz, (bounds.minZ + bounds.maxZ) * 0.5, gpuWorldSize)
              if (rx < bounds.minX - half || rx > bounds.maxX + half || rz < bounds.minZ - half || rz > bounds.maxZ + half) continue
              if (riverProfileAt(gpuRivers[ri], near, rx, rz) >= y - BANK_RISE) return 0
              if (riverProfileAt(gpuRivers[ri], width * 0.5, rx, rz) >= y + 0.1) return 0
            }
          }
          if (gpuBankMargin > 0 && gpuHasLava) {
            const lake = data.lava.lake
            if (lake) {
              const d = Math.hypot(wrapDelta(lake.x, wx, gpuWorldSize), wrapDelta(lake.z, wz, gpuWorldSize)) - lake.radius
              if (d <= gpuBankMargin * 0.85) return 0
            }
            for (let pi = 0; pi < data.lava.pools.length; pi++) {
              const p = data.lava.pools[pi]
              const d = Math.hypot(wrapDelta(p.x, wx, gpuWorldSize), wrapDelta(p.z, wz, gpuWorldSize)) - p.radius
              if (d <= gpuBankMargin * 0.85) return 0
            }
            for (let ri = 0; ri < data.lava.rivers.length; ri++) {
              const r = data.lava.rivers[ri], b = r.bounds, span = gpuBankMargin + r.width * 0.5
              const rx = nearestImage(wx, (b.minX + b.maxX) * 0.5, gpuWorldSize)
              const rz = nearestImage(wz, (b.minZ + b.maxZ) * 0.5, gpuWorldSize)
              if (rx < b.minX - span || rx > b.maxX + span || rz < b.minZ - span || rz > b.maxZ + span) continue
              if (distanceToPolylineCapped(r.points, false, rx, rz, span) - r.width * 0.5 <= gpuBankMargin * 0.85) return 0
            }
          }
          if (this.plantedTrails) {
            const worn = this.plantedTrails.wearAt(wx, wz)
            if (worn > 0.7) return 0
          }
          if (boulderProx) {
            boulderProx(wx, wz, boulderHit)
            if (boulderHit.inside) return 0
          }
          let weight = 1
          if (rockAt) {
            const rk = rockAt(wx, y, wz, gpuSea)
            if (rk >= gpuRockStop) return 0
            if (rk > gpuRockStart) weight *= 1 - smoothstep(gpuRockStart, gpuRockStop, rk)
          }
          if (zoneFloor) {
            zoneFloor(wx, wz, zone)
            if (zone.share <= 0.02) return 0
            weight *= zone.share
          }
          if (shoreField || multiLakeShoreAt) {
            if (multiLakeShoreAt) multiLakeShoreAt(wx, wz, y, shore)
            else shoreField!(wx, wz, y, gpuSea, shore)
            if (shore.open) return 0
            forestFloor?.(wx, wz, floor)
            if (floor.grove > 0.02) weight *= 1 - GROVE_FLOOR_BARE * floor.grove
            const patchNow = swardPatch(wx, wz)
            const wave = smoothstep(-0.35, 0.30, patchNow)
            const meadowSoil = revisedAlpine ? Math.max(0.76, floor.soil) : floor.soil
            const sward = meadowGrass * meadowSoil
              * (revisedAlpine ? 0.80 + 0.18 * floor.meadow + 0.10 * shore.turf : 0.55 + 0.3 * floor.meadow + 0.15 * shore.turf)
              * (1 - (revisedAlpine ? 0.42 : 0.75) * shore.gravel)
              * (1 - (revisedAlpine ? 0.28 : 0.55) * smoothstep(0.35, 0.8, floor.shelter))
              * (revisedAlpine ? 0.74 + 0.26 * wave : 0.45 + 0.55 * smoothstep(-0.3, 0.15, patchNow))
            sierraFloorCover(shore, floor.shelter, floor.root, sierraCover)
            weight *= Math.max(sierraCover.grass, Math.min(revisedAlpine ? 0.96 : 0.92, sward))
          } else if (forestFloor) {
            forestFloor(wx, wz, floor)
            if (floor.grove > 0.02) weight *= 1 - GROVE_FLOOR_BARE * floor.grove
            const meadow = 0.28 + 0.72 * floor.meadow + 0.16 * floor.shelter
            weight *= floor.soil * meadow
          } else if (valley) {
            const underTrees = canopy?.overlaps(wx, wz, 3)
            weight *= alpineValleyCover(wx, y, wz, false) * (underTrees ? 0.68 : 1)
          }
          // Soft meadow thinning returns >= 0.01 so hard-block corner checks only fire on true exclusions.
          return weight <= 0.005 ? 0 : Math.max(0.01, Math.min(1, weight))
        },
      }
      const tintLo: [number, number, number] = revisedAlpine ? [0.73, 0.82, 0.65] : [0.86, 0.90, 0.84]
      const tintHi: [number, number, number] = revisedAlpine ? [0.85, 0.85, 0.70] : [1.04, 1.04, 0.95]
      if (olive) {
        for (let c = 0; c < 3; c++) { tintLo[c] *= olive[c]; tintHi[c] *= olive[c] }
      }
      this.gpuGrass = new GpuGrassCompute({
        spec: gpuSpec,
        seed: gpuSeed,
        sampler: this.sampler,
        nearShape: primaryShape.geometry,
        farShape: primaryShape.far ?? null,
        look: this.look,
        coverMap: this.coverTex,
        tracks,
        dryMargin: gpuDryMargin,
        slopeMin: gpuSlopeMin,
        maxHeight: gpuMaxHeight,
        sea: gpuSea,
        heightCapScale: MAX_PLANT_HEIGHT / Math.max(1e-3, plantTop(primaryShape.geometry)),
        tintLo,
        tintHi,
        scaleBase: revisedAlpine ? 0.78 : 0.72,
        scaleSpan: revisedAlpine ? 0.65 : 0.62,
        standsValue: standing(gpuSpec.stands),
        hasStands: !!gpuSpec.stands,
        reachScaleNode: reachScale as unknown as THREE.Node<'float'>,
        invReachScaleNode: invReachScale as unknown as THREE.Node<'float'>,
        thinStartNode: thinStart as unknown as THREE.Node<'float'>,
        thinSpanNode: thinSpan as unknown as THREE.Node<'float'>,
        maskSampler: gpuMaskSampler,
        createMaterial: (inputs, lookMat, coverMap, ownName) =>
          coverMaterialFrom(inputs as unknown as CoverInputs, lookMat, coverMap, ownName),
      })
      this.group.add(...this.gpuGrass.meshes)
    }
    this.shadeLayer = -1
    this.layers = cpuSpecs.map((spec, i) => {
      // Layers on the same grid share a material: it depends only on the treadmill's reach and on how its plants leave.
      const reach = spec.n * spec.spacing * 0.5
      let m: THREE.Material | undefined = spec.motes
        ? (this.flyLook ??= data.settings.look === MIRE_LOOK ? mireFlyMaterial() : fireflyMaterial(reach, reachScale))
        : this.material.find((x) => x.userData.reach === reach && x.userData.stands === spec.stands)
      if (!m) {
        const made = coverMaterial(reach, this.look, this.coverTex, spec.stands)
        made.userData.reach = reach
        made.userData.stands = spec.stands
        this.material.push(made)
        m = made
      }
      const shading = !!spec.shade
      if (shading && (spec.n < SHADE_N || spec.spacing !== SHADE_SPACING)) throw new Error('the shading layer must use the coverage grid')
      const growForestFloor = (shoreField || multiLakeShoreAt) && !spec.motes
        ? (ground: Ground, hash: number, plant: Plant): number => {
            const x = wrapCoord(ground.x, data.size), z = wrapCoord(ground.z, data.size)
            if (zoneFloor) {
              zoneFloor(x, z, zone)
              // The turf layers carry the subalpine and tree-limit cover themselves; the meadow's
              // own grass and flowers thin out by zone. Flowers thin by whole six-metre drifts, so
              // what is left up high stays in drifts, never single blooms.
              const turf = spec.forestFloor === 'sward' || spec.forestFloor === 'bankSward' || spec.forestFloor === 'under' || spec.forestFloor === 'stone'
              const keep = turf ? Math.max(zone.share, zone.tundra) : zone.share
              const drifts = !shading && !spec.forestFloor
              const roll = drifts ? ((hash2(Math.floor(x / 6), Math.floor(z / 6), data.seed + 921) >>> 4) & 1023) / 1023
                : ((hash2(Math.floor(x * 5), Math.floor(z * 5), data.seed + 919) >>> 4) & 1023) / 1023
              if (spec.forestFloor !== 'stone' && (keep <= 0 || (keep < 1 && roll >= keep))) return 0
              // The level's tundra share thins the turf itself, once.
              zone.tundra *= this.plantedTundra // read when planting: a level change replants these layers
            }
            let nearLakeElev: number | undefined
            let sea: number
            if (multiLakeShoreAt) {
              nearLakeElev = multiLakeShoreAt(x, z, ground.y, shore)
              sea = nearLakeElev ?? multiLakePrimaryElev
            } else {
              sea = this.plantedSierraSea ?? worldLavaAltitude.value
              shoreField!(x, z, ground.y, sea, shore)
            }
            forestFloor?.(x, z, floor)
            // A redwood grove's floor (#1044) is needle litter with ferns in it: the meadow's grass, sward
            // and flowers thin out under its crowns and ease back in at its edge.
            if (floor.grove > 0.02 && !spec.motes && spec.forestFloor !== 'litter' && spec.forestFloor !== 'under' && unit(hash, 15) < GROVE_FLOOR_BARE * floor.grove) return 0
            if (boulderProx) boulderProx(x, z, boulderHit)
            else { boulderHit.inside = false; boulderHit.rim = 0 }
            // Keep plants from sprouting through the solid core of a shoreline boulder.
            if (boulderHit.inside && spec.forestFloor !== 'litter') return 0
            const pick = unit(hash, 11)
            if (spec.forestFloor === 'edge') {
              // Waterline drifts (#762): lush ferns and arching sedges carpeting the bank from
              // y = +0.05 m up into the wooded slope, wrapping tightly around shoreline boulders.
              if (multiLakeShoreAt && nearLakeElev === undefined) return 0
              const rise = ground.y - sea
              const pocket = boulderHit.rim
              // Read when planting: the level's row may land after the world is rebuilt.
              const full = coverUndergrowth.value >= 0.7
              const edgeRise = revisedAlpine
                ? (full ? 3.8 : 2.6) + 1.0 * pocket
                : (full ? 1.8 : 1.3) + 0.8 * pocket
              const edgeDensity = revisedAlpine
                ? (full ? 1 : 0.48 + 0.36 * pocket)
                : (full ? 1 : 0.2 + 0.45 * pocket)
              if (shore.open || rise < 0.04 || rise > edgeRise || (!revisedAlpine && shore.gravel > 0.92 && pocket < 0.15)) return 0
              const lane = pperlin(x * edgeScale, z * edgeScale, data.seed + 771, edgePeriod, edgePeriod)
              const drift = revisedAlpine
                ? Math.max(0.62 + 0.38 * smoothstep(-0.28, 0.16, lane), pocket)
                : Math.max(smoothstep(-0.22, 0.05, lane), pocket * 0.96)
              if (drift <= 0) return 0
              // Only where open water lies nearby (or directly beside a shoreline boulder / low bank).
              const wet = sea - 0.05
              const reach = revisedAlpine ? 12 : 7
              if (pocket < 0.12 && !(revisedAlpine && shore.bank > 0.06) && !(this.heightAtBound(x + reach, z) < wet || this.heightAtBound(x - reach, z) < wet
                || this.heightAtBound(x, z + reach) < wet || this.heightAtBound(x, z - reach) < wet)) return 0
              const heart = Math.max(0.75 + 0.25 * smoothstep(0.05, 0.3, lane), 0.9 * pocket)
              // Dense at the waterline, feathering smoothly into the woodland undergrowth upslope.
              const inland = 1 - 0.55 * smoothstep((revisedAlpine ? 1.8 : 0.9) + 0.6 * pocket, edgeRise, rise)
              const gravelMask = revisedAlpine
                ? 1 - 0.22 * smoothstep(0.55, 0.96, shore.gravel) * (1 - 0.7 * pocket)
                : 1 - 0.5 * smoothstep(0.5, 0.92, shore.gravel) * (1 - 0.65 * pocket)
              const chance = Math.min(0.95, 0.97 * drift * heart * inland * underAmount * edgeDensity * gravelMask)
              if (unit(hash, 22) >= chance) return 0
              // Sedge right at the water and boulder toes; lush ferns massing closely behind them.
              const sedge = (!revisedAlpine && shore.gravel > 0.75 && pocket < 0.2)
                || unit(hash, 6) < (revisedAlpine ? 0.30 : 0.28) + 0.48 * (1 - smoothstep(0.22, 1.05, rise)) + 0.18 * shore.gravel + 0.14 * pocket
              plant.shape = sedge ? 1 : 0
              const r = unit(hash, 2)
              // Large, overlapping ferns and full sedge clumps tucked into boulder seams.
              const scale = sedge
                ? (revisedAlpine ? 1.15 : 1.05) + 0.42 * r + 0.16 * pocket
                : (revisedAlpine ? 1.34 : 1.30) + 0.44 * r + 0.16 * pocket
              const footMin = revisedAlpine ? sea + 0.04 : sea + 0.10
              if (!dryFoot(x, z, (sedge ? 0.10 : 0.20) * scale, footMin)) return 0
              plant.scale = scale
              // Natural earthy Pacific-Northwest green multipliers (deep shaded emerald to warm sunlit sage).
              setTint(plant, revisedAlpine
                ? (sedge ? 0xc8dcb4 : floor.dry > 0.55 ? 0xd2dab4 : 0xb8d0a8)
                : (sedge ? 0xd0e2b8 : floor.dry > 0.5 ? 0x9aa878 : 0x7ea068), 0.16, hash)
              return 0
            }
            if (spec.forestFloor === 'bankSward') {
              // Bank and hillside sward (#762): a broad overlapping emerald carpet reaching 15 to 45 m
              // so banks and sunlit hillsides read as lush grass rather than bare soil.
              if (shore.open || shore.gravel > (revisedAlpine ? 0.78 : 0.4)) return 0
              if (zone.tundra > 0.05 && shore.bank < 0.2) {
                // Heath and sedge turf through the subalpine and tree-limit bands (#762), edge to edge
                // in its patches, sparse on scoured ground, thickest in the lee.
                const patch = smoothstep(-0.38, 0.0, swardPatch(x, z))
                const turf = Math.min(0.88, zone.tundra * underAmount * (0.8 - 0.62 * zone.scour + 0.12 * zone.lee) * patch)
                if (unit(hash, 22) >= turf) return 0
                plant.shape = 1
                plant.scale = 1.3 + 0.5 * unit(hash, 2)
                setTint(plant, zone.scour > 0.5 ? 0xf2e8d0 : unit(hash, 6) < 0.5 ? 0xf0ecdc : 0xe4eed6, 0.16, hash)
                return 0
              }
              const rise = ground.y - sea
              const bankStrength = revisedAlpine
                ? Math.max(shore.bank, rise >= 0.14 && rise < 28 ? (1 - smoothstep(18, 28, rise)) * 0.94 : 0)
                : shore.bank
              if (bankStrength < (revisedAlpine ? 0.08 : 0.2)) return 0
              const cover = revisedAlpine
                ? 0.74 + 0.26 * smoothstep(-0.35, 0.15, swardPatch(x, z))
                : smoothstep(-0.3, 0.05, swardPatch(x, z))
              const chance = Math.min(revisedAlpine ? 0.94 : 0.8, meadowGrass * underAmount * bankStrength * cover * Math.max(revisedAlpine ? 0.72 : 0.45, floor.soil)
                * (1 - (revisedAlpine ? 0.28 : 0.6) * smoothstep(0.45, 0.85, floor.shelter)))
              if (unit(hash, 22) >= chance) return 0
              plant.scale = (revisedAlpine ? 1.14 : 1.15) + 0.44 * unit(hash, 2)
              setGrassTint(plant, revisedAlpine
                ? (floor.dry > 0.55 ? 0xd4dbb4 : 0xc2d8ae)
                : (floor.dry > 0.5 ? 0xece4c0 : 0xdcecc6), 0.16, hash, olive)
              return 0
            }
            if (spec.forestFloor === 'sward') {
              if (shore.open || shore.gravel > (revisedAlpine ? 0.74 : 0.4)) return 0
              const patch = swardPatch(x, z)
              const cover = revisedAlpine
                ? 0.68 + 0.32 * smoothstep(-0.35, 0.15, patch)
                : smoothstep(-0.32, 0.05, patch) * (0.7 + 0.3 * smoothstep(0.05, 0.35, patch))
              // Up high the sward is sedge turf: on the soil the treeline thins, sparse where scoured.
              const soil = Math.max(revisedAlpine ? Math.max(0.72, floor.soil) : floor.soil, zone.tundra * (0.85 - 0.65 * zone.scour))
              const chance = Math.min(0.95, meadowGrass * underAmount * soil * cover * (1 - (revisedAlpine ? 0.28 : 0.6) * smoothstep(0.45, 0.85, floor.shelter))
                * (1 - (revisedAlpine ? 0.40 : 1) * shore.gravel))
              if (unit(hash, 22) >= chance) return 0
              // Up high, near the camera, the mat is the heath and sedge turf (#762).
              const heath = zone.tundra > 0.05 && unit(hash, 8) < zone.tundra
              plant.shape = heath ? 1 : 0
              // Broad mats knit tightly into an undulating mossy forest carpet near the camera.
              plant.scale = heath ? 1.45 + 0.4 * unit(hash, 2) : ((revisedAlpine ? 1.04 : 1.05) + 0.48 * unit(hash, 2)) * (0.72 + 0.28 * cover)
              setGrassTint(plant, heath ? (unit(hash, 6) < 0.5 ? 0xf0ecdc : 0xe4eed6)
                : revisedAlpine ? (floor.dry > 0.55 ? 0xd6dab4 : floor.dry > 0.3 ? 0xc8dab0 : 0xbad2a8)
                : floor.dry > 0.55 ? 0xf0e6c0 : floor.dry > 0.3 ? 0xe2ecc8 : 0xd8ecc4, 0.16, hash, heath ? null : olive)
              return 0
            }
            if (spec.forestFloor === 'under' || spec.forestFloor === 'litter') {
              if (shore.open || shore.gravel > (spec.forestFloor === 'under' ? 0.88 : 0.7)) return 0
              if (spec.forestFloor === 'litter') {
                if (shore.gravel > 0.3) return 0
                // Shed needles, twigs and cones under the crowns, thickest by the trunks.
                // A pine skirt can only increase the shade weight, up to one.
                // Only rolls between those two bounds need a trunk lookup.
                const roll = unit(hash, 22)
                if (roll >= Math.min(0.8, 0.78 * floor.soil * underAmount)) return 0
                const shade = smoothstep(0.32, 0.72, floor.shelter) * (0.55 + 0.45 * floor.root)
                if (roll >= 0.78 * (shade * floor.soil) * underAmount) {
                  if (floor.grove > 0.02) return 0
                  const skirt = forestFloor?.pineLitter(x, z) ?? 0
                  if (roll >= 0.78 * (skirt * floor.soil) * underAmount) return 0
                }
                plant.scale = 0.8 + 0.6 * unit(hash, 2)
                setTint(plant, floor.dry > 0.5 ? 0xf0e6d6 : 0xdcd4c8, 0.16, hash)
                return 0
              }
              // Ferns and mossy woodland shrubs along wooded banks, hillsides, forest edges, tree roots and boulder skirts.
              if (zone.tundra > 0.05) {
                // Cushions in the lee and shelter, dwarf willow mats near the tree limit; little on
                // scoured ground (#762).
                const t = zone.tundra * underAmount * (0.1 + 0.42 * zone.lee) * (1 - 0.85 * zone.scour)
                if (unit(hash, 22) < Math.min(0.6, t)) {
                  const willow = unit(hash, 6) < 0.3 + 0.3 * zone.lee * (1 - zone.share)
                  plant.shape = willow ? 1 : 2
                  plant.scale = willow ? 0.45 + 0.2 * unit(hash, 2) : 0.8 + 0.5 * unit(hash, 2)
                  setTint(plant, willow ? 0xd4dcc8 : unit(hash, 8) < 0.5 ? 0xf4f0e4 : 0xe8f0dc, 0.16, hash)
                  return 0
                }
              }
              const rise = ground.y - sea
              const edge = smoothstep(0.03, 0.20, floor.shelter) * (1 - (revisedAlpine ? 0.20 : 0.45) * smoothstep(0.66, 0.92, floor.shelter))
              const bank = revisedAlpine
                ? Math.max(shore.bank, (1 - smoothstep(10, 28, rise)) * 0.74) * (1 - 0.42 * smoothstep(0.45, 0.82, shore.gravel))
                : shore.bank * (1 - smoothstep(0.35, 0.7, shore.gravel))
              const driftNoise = pperlin(x * driftScale, z * driftScale, data.seed + 761, driftPeriod, driftPeriod)
              const drift = revisedAlpine
                ? Math.max(0.56 + 0.44 * smoothstep(-0.26, 0.16, driftNoise), boulderHit.rim * 0.96)
                : Math.max(smoothstep(-0.18, 0.12, driftNoise), boulderHit.rim * 0.85)
              // The heart of a drift is thick; its rim thins plant by plant.
              const heart = Math.max(0.65 + 0.35 * smoothstep(0.12, 0.4, driftNoise), 0.9 * boulderHit.rim)
              // The waterline foot of a bank or headland: ferns and sedge right down to the rocky edge.
              const foot = shore.bank * (1 - smoothstep(1.0, 2.6, rise)) * (1 - smoothstep(0.75, 0.92, shore.gravel))
              const chance = Math.min(0.85, ((0.95 * edge + 0.92 * bank) * Math.max(revisedAlpine ? 0.62 : 0.42, floor.soil) + 0.75 * foot + 0.68 * boulderHit.rim) * drift * heart * underAmount)
              if (unit(hash, 22) >= chance) return 0
              const wetEdge = Math.max(bank * (1 - smoothstep(0.9, 2.6, rise)), foot)
              if (!revisedAlpine && ((hash2(Math.floor(x * 3), Math.floor(z * 3), data.seed + 931) >>> 4) & 1023) / 1023 < 0.8 * wetEdge) return 0
              const roll = unit(hash, 6)
              // Dwarf willow on the bank's dry shoulders and headlands above the waterline sedges.
              const willowBank = bank * smoothstep(0.8, 1.6, rise) * (1 - smoothstep(5, 8, rise))
              // Shapes: 0 fern, 1 mossy woodland shrub (or dwarf willow by tint), 2 cushion.
              const willow = roll >= 0.75 * wetEdge && roll < 0.75 * wetEdge + (revisedAlpine ? 0.18 : 0.35) * willowBank
              const shape = revisedAlpine
                ? (rise < 0.48 ? 0 : willow ? 1 : roll < 0.42 + 0.20 * floor.dry + 0.14 * shore.shoulder ? 1 : 0)
                : (roll < 0.75 * wetEdge ? 0 : willow ? 1 : roll < 0.18 + 0.42 * floor.dry + 0.3 * shore.shoulder ? 1 : 0)
              if (shore.gravel > (revisedAlpine ? 0.74 : 0.35)) return 0
              // Steep bank faces (normals 0.48 to 0.6) carry ferns only.
              if (UP.y < 0.6 && (bank < 0.25 || shape === 1)) return 0
              // No small fern inside a redwood grove (#1044, the Alpine lead, 24 December 2026): the
              // sword ferns are the ferns there, and beside them this one reads as a dark V standing on
              // its point. It thins out across the grove's edge by the grove's shade, as the meadow's
              // plants do, so there is no line where it stops. Under fir and pine it stays.
              if (shape === 0 && floor.grove > 0.02 && unit(hash, 15) < GROVE_FLOOR_BARE * floor.grove) return 0
              plant.shape = shape
              const r = unit(hash, 2)
              const scale = shape === 1
                ? (revisedAlpine ? 1.15 : 0.95) + 0.40 * r
                : (revisedAlpine ? 1.15 : 0.95) + 0.46 * r * (0.68 + 0.32 * Math.max(edge, bank, boulderHit.rim))
              const footMin = revisedAlpine ? sea + 0.08 : sea + SIERRA_SHINGLE_DRY
              if (!dryFoot(x, z, (revisedAlpine ? 0.30 : 0.42) * scale, footMin)) return 0
              plant.scale = scale
              setTint(plant, revisedAlpine
                ? (willow ? 0xc6d8bc : shape === 1 ? (floor.dry > 0.55 ? 0xd0d8b2 : 0xbcd2a8) : (floor.dry > 0.55 ? 0xc8d4ae : 0xb4cca2))
                : (willow ? 0xeef0e6 : shape === 1 ? (floor.dry > 0.55 ? 0xf2ead2 : 0xe4ecd4) : floor.dry > 0.5 ? 0xd4d8b0 : 0xbcd2a8), 0.16, hash)
              return 0
            }
            if (spec.forestFloor === 'stone') {
              // Never plant bare dark cobbles on snow cover (#826); feather smoothly at the snow edge
              // on both zoned Alpine (rev 1+) and shelf/classic-snow Alpine (rev 0 or zones.snow = 0).
              const snowFree = zoneFloor && zoneSnowOn.value > 0.5
                ? zone.snowFree
                : stoneSnowFree(x, ground.y, z, UP.x, UP.y, UP.z)
              if (snowFree <= 0.05 || (snowFree < 1 && unit(hash, 13) >= snowFree)) return 0
              const bed = shore.gravel
              if (zone.tundra > 0.05 && bed < 0.07 && !shore.open) {
                // Small stones through the high turf, many more on scoured ground (#762).
                if (UP.y < 0.75 || unit(hash, 22) >= Math.min(0.6, zone.tundra * (0.04 + 0.5 * zone.scour))) return 0
                plant.scale = (0.4 + 0.5 * unit(hash, 2)) * (0.8 + 0.4 * zone.scour)
                setTint(plant, unit(hash, 6) < 0.5 ? 0xb8bcb4 : 0xcac0aa, 0.14, hash)
                return 0
              }
              // Only actual banks use the wider slope range and lower seat.
              if (shore.open || (bed < 0.07 && (UP.y < 0.94 || ground.y < sea + SIERRA_PLANT_HEIGHT)) ||
                  unit(hash, 22) >= 0.018 + 0.67 * bed + 0.035 * floor.shelter * shore.turf) return 0
              const scale = (0.49 + 0.48 * unit(hash, 2)) * (0.86 + 0.36 * bed)
              if (!dryFoot(x, z, 0.65 * scale, sea + SIERRA_SHINGLE_DRY)) return 0
              plant.scale = scale
              setTint(plant, unit(hash, 6) < 0.54 ? 0xaeb3ad : 0xcabb9f, 0.14, hash)
              return 0
            }
            if (!shading && !spec.forestFloor) {
              const rise = ground.y - sea
              const lupinBand = spec.spacing === 3.2 && (!multiLakeShoreAt || nearLakeElev !== undefined) && rise > 0.18 && rise < (revisedAlpine ? 8.0 : 4.5)
              const lupinFocus = Math.max(boulderHit.rim, revisedAlpine ? shore.bank * 0.75 : 0)
              const boulderLupin = lupinBand && lupinFocus > 0.12
              const gate = boulderLupin ? Math.min(0.95, 0.40 + 0.55 * lupinFocus) : 0.15 + 0.44 * shore.turf + 0.23 * shore.bank
              if (shore.open || pick >= gate) return 0
              const prevFlow = ground.flow
              if (boulderLupin) ground.flow = Math.max(ground.flow, 0.88 * lupinFocus)
              spec.grow(ground, hash, plant)
              ground.flow = prevFlow
              plant.scale *= boulderLupin ? 0.85 + 0.24 * lupinFocus : 0.63 + 0.26 * shore.turf
              if (revisedAlpine && boulderLupin) {
                // Cool blue-violet alpine lupine accents punctuating the deep green ferns and boulder skirts.
                plant.r *= 0.84
                plant.g *= 0.88
                plant.b = Math.min(1.35, plant.b * 1.18)
              }
              return 0
            }
            sierraFloorCover(shore, floor.shelter, floor.root, sierraCover)
            if (spec.forestFloor === 'low') {
              // This is the same roll as the cheap rejection at the head of planting.
              if (unit(hash, 22) >= sierraCover.scrub) return 0
              const scale = 0.78 + 0.61 * unit(hash, 2) + 0.15 * shore.turf
              if (!dryFoot(x, z, SIERRA_FLOOR_SUPPORT.scrub * scale, sea + SIERRA_SHINGLE_DRY)) return 0
              plant.scale = scale
              setTint(plant, shore.shoulder > 0.24 ? 0xc3cbb3 : floor.dry > 0.42 ? 0xcdbfaf : 0xbec9b1, 0.16, hash)
              return 0
            }
            if (spec.forestFloor === 'sprig') {
              // Keep sparse dry seed stalks restrained on revised Alpine so hillsides stay lush green.
              const sprigChance = revisedAlpine ? sierraCover.sprigs * 0.28 : sierraCover.sprigs
              if (unit(hash, 22) >= sprigChance) return 0
              const scale = 0.67 + 0.39 * unit(hash, 2)
              if (!dryFoot(x, z, SIERRA_FLOOR_SUPPORT.sprig * scale, sea + SIERRA_SHINGLE_DRY)) return 0
              plant.scale = scale
              setTint(plant, revisedAlpine ? 0x9ec488 : 0xd0c3ab, 0.16, hash)
              return 0
            }
            const shade = 90 * floor.root * floor.soil * (1 - ground.flow) + 23 * shore.gravel
            // The open meadow (#762): a dense continuous lush green carpet across sunlit hillsides,
            // banks and groves, thinning onto shingle and granite while keeping the launch lane clear.
            const patchNow = swardPatch(x, z)
            const wave = smoothstep(-0.35, 0.30, patchNow)
            const meadowSoil = revisedAlpine ? Math.max(0.76, floor.soil) : floor.soil
            const sward = shore.open ? 0 : meadowGrass * meadowSoil * (revisedAlpine ? 0.80 + 0.18 * floor.meadow + 0.10 * shore.turf : 0.55 + 0.3 * floor.meadow + 0.15 * shore.turf)
              * (1 - (revisedAlpine ? 0.42 : 0.75) * shore.gravel) * (1 - (revisedAlpine ? 0.28 : 0.55) * smoothstep(0.35, 0.8, floor.shelter))
              // Continuous lush hills with organic density & height swells, zero polka-dot bare mud.
              * (revisedAlpine ? 0.74 + 0.26 * wave : 0.45 + 0.55 * smoothstep(-0.3, 0.15, patchNow))
            const grass = Math.max(sierraCover.grass, Math.min(revisedAlpine ? 0.96 : 0.92, sward))
            if (pick >= grass) return shade
            const heightRand = unit(hash, 2)
            const lush = sward > sierraCover.grass ? (0.72 + 0.28 * floor.meadow) * (1 - 0.28 * floor.dry) : 0
            const scale = shore.open ? 0.24 + 0.12 * heightRand
              : revisedAlpine
                ? (0.68 + 0.42 * wave + 0.36 * heightRand + 0.14 * shore.bank) * (0.85 + 0.22 * lush)
                : Math.max(0.5 + 0.4 * heightRand + 0.25 * shore.turf + 0.12 * shore.bank, lush * (0.9 + 0.7 * heightRand))
            const grassFootMin = revisedAlpine ? sea + 0.08 : sea + SIERRA_SHINGLE_DRY
            if (shore.bank > 0.02 && !dryFoot(x, z, (revisedAlpine ? 0.28 : SIERRA_FLOOR_SUPPORT.grass) * scale, grassFootMin)) return shade
            plant.scale = scale
            // Natural earthy Yosemite greens: rich deep shaded emerald in hollows, warmer sage-meadow on sunlit crests.
            setGrassTint(plant, revisedAlpine
              ? (lush > 0 && shore.bank < 0.4 ? (floor.dry > 0.55 ? 0xd8d8b2 : floor.dry > 0.3 ? 0xcad8ae : 0xbad0a6)
                : shore.bank > 0.3 || floor.dry < 0.40 ? 0xbcd2a8 : 0xd2d6b2)
              : (lush > 0 && shore.bank < 0.4 ? (floor.dry > 0.55 ? 0xf2e6c0 : floor.dry > 0.3 ? 0xe2ecc4 : 0xd6ecc0)
                : shore.bank > 0.4 || floor.dry < 0.32 ? 0xdce4cc : 0xe6dcc4), 0.18, hash, olive)
            return shade
          }
        : forestFloor && !spec.motes
        ? (ground: Ground, hash: number, plant: Plant): number => {
            forestFloor(ground.x, ground.z, floor)
            if (floor.grove > 0.02 && unit(hash, 15) < GROVE_FLOOR_BARE * floor.grove) return 0
            const rootShade = shading ? 144 * floor.root * floor.soil * (1 - ground.flow) : 0
            const low = spec.forestFloor === 'low'
            const stone = spec.forestFloor === 'stone'
            // Keep non-freshwater Alpine snow bands free of bare dark cobbles too (#826).
            if (stone) {
              const snowFree = stoneSnowFree(ground.x, ground.y, ground.z, UP.x, UP.y, UP.z)
              if (snowFree <= 0.05 || (snowFree < 1 && unit(hash, 13) >= snowFree)) return 0
            }
            const bank = sierra && !stone ? sierraBankCover(ground.x, ground.y, ground.z, frame) : 0
            if (low || stone) {
              // Share patches across the two layer grids so rocks and low plants read
              // as one island at stand edges. Use periodic noise across the tile seam.
              const patch = pperlin(ground.x * islandScale, ground.z * islandScale, data.seed + 723, islandPeriod, islandPeriod)
              const edge = smoothstep(0.07, 0.37, floor.shelter) * smoothstep(0.91, 0.58, floor.shelter)
              const island = smoothstep(-0.18, 0.26, patch) * edge
              const rocky = smoothstep(0.28, 0.73, ground.rock)
              // Thin the old distributions. A clearing never gains a plant or stone
              // that the same cell would have rejected before grouping.
              const underTrees = stone && canopy?.overlaps(ground.x, ground.z, 3)
              const previousCover = stone
                ? (valley ? alpineValleyCover(ground.x, ground.y, ground.z, true) * (underTrees ? 0.22 : 1) : 1)
                : floor.soil * (0.28 + 0.62 * Math.max(floor.shelter, bank * 0.75))
              if (unit(hash, 11) > previousCover) return 0
              const group = stone ? Math.max(island, rocky * smoothstep(-0.28, 0.16, patch)) : Math.max(island, bank * smoothstep(-0.03, 0.31, patch))
              if (unit(hash, 17) >= group) return 0
              spec.grow(ground, hash, plant)
              if (plant.scale > 0 && stone) {
                // Retain the original buried skirt and cap while mixing smaller chips
                // into the group. No stone grows beyond its previous scale.
                plant.scale *= 0.72 + 0.28 * Math.max(group, unit(hash, 2))
                plant.r *= 0.91 + 0.12 * floor.dry
                plant.g *= 0.91
                plant.b *= 0.89 + 0.08 * rocky
              } else if (plant.scale > 0) {
                plant.scale *= (1 - 0.42 * floor.shelter - 0.25 * floor.dry) * (0.75 + 0.25 * group)
                plant.r *= 0.86 + 0.24 * floor.dry - 0.10 * floor.shelter
                plant.g *= 0.88 - 0.13 * floor.dry - 0.13 * floor.shelter
                plant.b *= 0.89 - 0.19 * floor.dry
              }
              return 0
            }

            const meadow = 0.28 + 0.72 * floor.meadow + (shading ? 0.16 : 0) * floor.shelter
            const cover = floor.soil * (sierra ? Math.min(1, meadow + 0.43 * bank) : meadow)
            if (unit(hash, 11) > cover) return rootShade
            spec.grow(ground, hash, plant)
            if (shading && plant.scale > 0) {
              plant.scale *= 1 - 0.42 * floor.shelter - 0.25 * floor.dry
              plant.r *= 0.86 + 0.24 * floor.dry - 0.10 * floor.shelter
              plant.g *= 0.88 - 0.13 * floor.dry - 0.13 * floor.shelter
              plant.b *= 0.89 - 0.19 * floor.dry
              if (sierra) {
                plant.r *= 0.86
                plant.b *= 1.04
              }
            }
            return rootShade
          }
        : undefined
      const stoneSnowGate = !growForestFloor && !spec.motes && spec.forestFloor === 'stone' && stoneSnowHeight < 10000
      const plantedSpec: LayerSpec = growForestFloor || (!valley && !stoneSnowGate) || spec.motes ? spec : {
        ...spec,
        grow(ground, hash, plant) {
          if (stoneSnowGate) {
            const snowFree = stoneSnowFree(ground.x, ground.y, ground.z, UP.x, UP.y, UP.z)
            if (snowFree <= 0.05 || (snowFree < 1 && unit(hash, 13) >= snowFree)) return
          }
          if (valley) {
            const underTrees = canopy?.overlaps(ground.x, ground.z, 3)
            const groveCover = underTrees ? (shading ? 0.68 : 0.22) : 1
            if (unit(hash, 11) > alpineValleyCover(ground.x, ground.y, ground.z, !shading) * groveCover) return
          }
          spec.grow(ground, hash, plant)
        },
      }
      const layer = new Layer(plantedSpec, this.sampler, cpuSeedOf(i), m, shading ? this.cover : null, tracks, this.plantedMushrooms, shading ? this.coverDirtyTiles : null, growForestFloor, frame, this.coverOff, spec.motes || spec.growsOnRock ? undefined : spec.ownRockRule ? cliffAt : rockAt, () => this.clearedFeet, this.plantedTrails, goesOn ? was[i] : undefined)
      if (this.mouths.length) layer.setBurrows(this.mouths)
      // Lights are transparent: drawn after the ground and the plants, and sorted against the
      // water like every other transparent thing in the world. They fly over dry ground only.
      if (spec.motes) for (const mesh of layer.meshes) { mesh.renderOrder = 2; mesh.name = 'fireflies'; registerAcrossWater(mesh, 'above') }
      if (!this.mergeDraws || spec.motes) this.group.add(...layer.meshes)
      return layer
    })
    if (this.mergeDraws) {
      const entries: CoverEntry[] = []
      this.layers.forEach((layer, i) => {
        if (layer.kind === 'motes') return
        const spec = cpuSpecs[i], reach = spec.n * spec.spacing * 0.5
        for (const batch of layer.allBatches) entries.push({ batch, shape: batch.shape, reach, stands: spec.stands })
      })
      if (kept?.adopt(entries)) { this.merged = kept; kept = null }
      else if (entries.length > 0) {
        this.merged = new MergedCover(entries, this.look, this.coverTex, this.camera)
        this.group.add(this.merged.mesh)
      }
    }
    if (kept) this.dropMerged(kept)
    this.turn = goesOn ? ((this.turn ?? 0) + 1) % this.layers.length : null
    if (goesOn) {
      const at = markPainted(new GroundTiles(data.size), before?.scatter, data.scatter), { x, z } = this.camera.position
      if (moved) at.add(moved)
      // A higher preset can append a night layer. Only carry over layers that existed.
      for (let i = 0; i < was.length; i++) { this.layers[i].goOn(at); this.layers[i].refreshDrawn(x, z) }
    }
    markStaticCurveTree(this.group)
    this.amount = groundCover.value
    this.plantedCover = groundCover.value
    this.plantedRoad = terrainRoadStyle.value
    this.plantedFlowers = terrainFlowers.value
    this.plantedNight = terrainNightLife.value
    this.plantedBench = terrainBenchGround.value > 0
    this.plantedSeed = terrainFloraSeed.value
    this.plantedGlades = fireflyGlades.value
    this.plantedWildflowers = wildflowers.value
    this.plantedBankMargin = bankMarginNow()
    this.plantedCaptureReach = captureGroundCoverReach.value
    this.plantedSierraSea = glacial ? seaLevel() : undefined
    this.plantedUndergrowth = coverUndergrowth.value
    this.plantedTundra = coverTundra.value
    this.lakeWorld = glacial
    this.plantedMeadowGrass = sierraMeadowGrass.value
    this.plantedSierraUnder = sierraUndergrowth.value
    this.plantedGrassTone = grassTone.value
    this.puddlesStale = true
  }

  private puddleTerrain?: TerrainData
  /** The shade map was drawn for plants that have since changed, and when (this.clock) it was last drawn. */
  private puddlesStale = true
  private puddlesAt = -1
  private shadeLayer = -1
  private shadeRow = -Infinity

  private hidePuddles(): void {
    this.shadeLayer = -1
    puddles.setDepth(0)
    const leavingSierra = this.puddleTerrain && isFreshwaterWorld(this.puddleTerrain)
    if (this.puddlesAt < 0 || (!leavingSierra && !isFreshwaterWorld(this.sampler.data))) return
    puddles.begin(puddles.centreX, puddles.centreZ)
    puddles.end()
    this.puddlesAt = -1
    this.puddlesStale = true
  }

  /**
   * Keep the map of shade at the feet of plants (vegBlend.ts) drawn round the camera: again
   * when plants near it changed or it has moved a metre and a half, ten times a second at most.
   */
  private shadePuddles(camX: number, camZ: number, changed: boolean, on: boolean, deadline: number): void {
    const data = this.sampler.data
    if (!on || (isFreshwaterWorld(data) && vegContactShade.value === 0)) {
      this.puddlesStale = true
      this.hidePuddles()
      return
    }
    puddles.setDepth(PUDDLE_DEPTH * vegContactShade.value)
    if (changed) this.puddlesStale = true
    const dx = camX - puddles.centreX, dz = camZ - puddles.centreZ
    if (this.shadeLayer < 0 || this.puddlesAt < 0 || dx * dx + dz * dz > PUDDLE_REACH * PUDDLE_REACH) {
      if (!(this.puddlesStale || dx * dx + dz * dz > 2.25)) return
      if (this.clock - this.puddlesAt < 0.1 && this.puddlesAt >= 0) return
      if (this.puddlesAt < 0) deadline = Infinity
      this.puddlesAt = this.clock
      this.puddlesStale = false
      puddles.begin(camX, camZ)
      this.shadeLayer = 0
      this.shadeRow = -Infinity
    }
    // Finish at the original centre. The renderer keeps the complete previous
    // map until end(), even if a dense patch takes several frames.
    while (this.shadeLayer < this.layers.length) {
      const l = this.layers[this.shadeLayer]
      if (l.kind !== 'motes') this.shadeRow = l.shadeGround(puddles, this.cover, this.shadeRow, deadline)
      if (Number.isFinite(this.shadeRow)) return
      this.shadeLayer++
      if (performance.now() >= deadline) return
    }
    shadeSceneryContacts(data, puddles)
    puddles.end()
    this.shadeLayer = -1
  }

  // Fire's landing can be bare. Ask for its merged plant shader alongside
  // the trees, before the vehicles, even when the first camera sees none.
  *precompileLongestMeshes(): Iterable<THREE.Mesh> {
    if (this.sampler.data.settings.look === 0 && this.group.visible && this.merged) yield this.merged.mesh
  }

  /** Every mesh the cover draws with, shown in a covered draw whether or not any of its plants grow round here (#1045). */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (!this.group.visible) return
    if (this.merged) yield this.merged.mesh
    if (this.gpuGrass) yield* this.gpuGrass.meshes
    // With a merged draw the plants' own meshes are not in the scene; the night life's always are.
    for (const layer of this.layers) if (!this.merged || layer.kind === 'motes') yield* layer.meshes
  }

  /** The sliders that decide what is planted, as one value to compare. */
  precompileQualityMeshes(): Iterable<THREE.Mesh> { return this.precompileMeshes() }

  private plantedRockThreshold = 0
  private plantedRockBand = 0
  private plantedTalus = 0
  private plantedBlend = 0
  private plantedPbr = false
  private plantedCavity = false
  private plantedF16 = false
  private plantedCaptureReach = 0
  private plantedSierraSea?: number
  private plantedUndergrowth = 1
  private plantedTundra = 1
  /** This world is the glacial Alpine lake, whose cover thins later with distance (coverLakeThin). */
  private lakeWorld = false
  private plantedMeadowGrass = 1
  private plantedSierraUnder = 1
  private plantedGrassTone = 1

  /** Whether this world's rock is drawn from the Alpine photographs: the one ground whose plants ask (rockCover.ts). */
  private photographedRock(): boolean {
    const { data } = this.sampler
    return alpineLandscapeEnabled(data) && data.settings.alpineRelief === 4 && pbrRocksActive('alpine')
  }

  private slidersChanged(): boolean {
    return groundCover.value !== this.plantedCover
      || coverRockThreshold.value !== this.plantedRockThreshold
      || coverRockBand.value !== this.plantedRockBand
      || zoneTalusAmount.value * (0.5 + 0.5 * zoneTint.value) !== this.plantedTalus
      || terrainBlendWidth.value !== this.plantedBlend
      || this.photographedRock() !== this.plantedPbr
      || (terrainCavityAO.value > 0.5) !== this.plantedCavity
      || this.snowF16() !== this.plantedF16
      || terrainRoadStyle.value !== this.plantedRoad
      || terrainFlowers.value !== this.plantedFlowers
      || terrainNightLife.value !== this.plantedNight
      || terrainFloraSeed.value !== this.plantedSeed
      || fireflyGlades.value !== this.plantedGlades
      || wildflowers.value !== this.plantedWildflowers
      || bankMarginNow() !== this.plantedBankMargin
      || captureGroundCoverReach.value !== this.plantedCaptureReach
      || sierraMeadowGrass.value !== this.plantedMeadowGrass
      || sierraUndergrowth.value !== this.plantedSierraUnder
      || grassTone.value !== this.plantedGrassTone
      || (this.plantedSierraSea !== undefined && this.plantedSierraSea !== worldLavaAltitude.value && seaSettled())
  }

  private lastHeading = NaN
  private lastCosH = 1
  private lastSinH = 0
  private lastFootDt = -1
  private lastFootBlend = 0
  private readonly compactBudget = { used: false, replantUsed: false, strokeFirst: false, travel: NaN }
  /** First layer for this stroke. Layer zero also gets a turn, so null means no stroke. */
  private turn: number | null = null
  private readonly driveOrder: Layer[] = []
  private lastX = NaN
  private lastZ = NaN

  /** Nearest gaps first, without changing the draw order or allocating a
   * sort buffer on each frame. The list usually has fewer than ten layers. */
  private orderForDrive(x: number, z: number): boolean {
    let behind = false
    for (let i = 0; i < this.layers.length; i++) {
      const layer = this.layers[i]
      if (layer.behind) behind = true
      layer.measureEdge(x, z)
      let j = i
      while (j > 0 && this.driveOrder[j - 1].edgeDistance > layer.edgeDistance) {
        this.driveOrder[j] = this.driveOrder[j - 1]
        j--
      }
      this.driveOrder[j] = layer
    }
    this.driveOrder.length = this.layers.length
    return behind
  }

  /** How much of a layer grows, from the device's budget and the player's settings. */
  private amountOf(l: Layer): number {
    if (l.kind === 'grass') return this.amount * this.budget.density
    if (l.kind === 'motes') return this.budget.nightlife * terrainNightLife.value
    const flowers = this.amount * this.budget.flowers * terrainFlowers.value
    return l.undergrowth ? flowers * this.plantedUndergrowth : flowers
  }

  /** The sea's height the plants keep to. Draped river lines are recomputed when it or the ground changes. */
  private seaForRivers(): number {
    const sea = this.plantedSierraSea ?? worldLavaAltitude.value
    if (this.riversSea !== sea || this.riversData !== this.sampler.data) {
      this.riversLoaded = false
      this.riversSea = sea
      this.riversData = null
      this.riversCache = undefined
    }
    return sea
  }

  /**
   * The first planting, round (x, z), a piece at a time, before an entry needs it
   * (ProceduralTerrain.aheadSteps). It ends early when a setting or the level changes what grows.
   */
  *aheadSteps(x: number, z: number): Generator<SliceStep, void> {
    if (this.disposed) return
    this.applyBudget()
    if (!(this.budget.density > 0)) return
    if (this.slidersChanged() || this.plantedMushrooms !== this.mushroomFootprints?.()) this.rebuild()
    yield
    if (this.amount <= 0) return
    const { budget, layers } = this
    const sea = this.seaForRivers()
    const rivers = this.getRiversBound()
    for (const l of layers) {
      const fill = l.fillSteps(x, z, this.amountOf(l), this.treeLine, sea, rivers)
      while (!this.disposed && this.budget === budget && this.layers === layers && !fill.next().done) yield
    }
  }

  update(dt = 1 / 60): void {
    if (this.disposed) return
    if (this.leavesPlanting()) {
      // The settings are the next world's already. Planted now, all of it would be thrown away with the old ground, and what stands is of a world that is going.
      this.group.visible = false
      shadeStrength.value = 0
      this.hidePuddles()
      return
    }
    this.grow(dt)
  }

  /** What `rebuild` made is planted a piece at a time. It ends early where nothing grows, or behind a camera too fast for it: the updates do the rest. */
  *slowSteps(): Generator<void> {
    for (const layer of this.layers) layer.plantInPieces()
    for (let was = Infinity; ;) {
      const due = this.layers.reduce((sum, layer) => sum + layer.due, 0)
      if (due === 0 || due >= was || this.disposed) return
      was = due
      this.grow(0)
      yield
    }
  }

  private grow(dt: number): void {
    const start = this.lakeWorld ? Math.min(0.9, Math.max(0.5, coverLakeThin.value)) : 0.5
    if (thinStart.value !== start) { thinStart.value = start; thinSpan.value = 0.95 - start }
    this.updateLayers(Number.isFinite(dt) && dt > 0 ? dt : 0)
    // After every layer has written its batches this frame (and whatever the early returns skipped).
    this.merged?.sync()
  }

  /** The merged draw, for tests and the lab. */
  /** The arrival can be chosen after planting. Clear just the fully trodden
   * tufts now. Distant patches use the same map when their tiles come in. */
  clearTread(map: TrailMap) {
    const tread = { overlaps: (x: number, z: number) => map.wearAt(x, z) > .7 }
    for (const layer of this.layers) layer.clearUnder(tread)
  }

  get mergedDraw(): MergedCover | null { return this.merged }

  private updateLayers(dt: number): void {
    this.applyBudget()
    const blended = syncVegBlend()
    if (!(this.budget.density > 0)) { this.hidePuddles(); return }
    // These are looks only, so the terrain does not regenerate: replant here.
    if (this.slidersChanged()) this.rebuild()
    // The grottos were laid out afresh. In a rebuild of the ground they come before the cover, which is replanted
    // last: answering here as well planted it twice a brush stroke, the first time with a program of its own (#542).
    else if (!this.replantComing?.() && (this.plantedMushrooms !== this.mushroomFootprints?.() || this.plantedTrails !== this.trailMap?.())) this.rebuild(true)
    // A change to the shelf setting moves plants on their existing mesh.
    if (terrainBenchGround.value > 0 !== this.plantedBench) {
      this.plantedBench = !this.plantedBench
      for (const l of this.layers) l.followBench()
      this.puddlesStale = true
    }
    const feet = this.plantedFeet()
    if (feet !== this.clearedFeet) {
      this.clearedFeet = feet
      if (feet) for (const l of this.layers) l.clearUnder(feet)
    }
    // The grove is chosen after planting. Clear existing tufts once and
    // keep the same ground free when players return from across the world.
    const clearing = groveFloor(this.sampler.data)
    if (clearing !== this.clearing) {
      this.clearing = clearing
      const grove = clearing && new SceneryOccupancy(this.sampler.data.size)
      if (grove && clearing) for (const p of clearing)
        grove.register({ ...p, clearance: .23, category: 'grove' })
      for (const layer of this.layers) {
        layer.grove = grove
        if (grove) layer.clearUnder(grove)
      }
    }
    // At zero nothing is drawn at all.
    this.group.visible = this.amount > 0
    shadeStrength.value = this.amount > 0 ? groundCoverShade.value : 0
    if (this.amount <= 0) { this.hidePuddles(); return }
    const over = this.exposureOver()
    // Night is when the exposure has been raised well above its daytime value: measured,
    // it is about 1.9 by day and 7.6 at night on a volcanic world.
    const night = Math.max(0, Math.min(1, (over - 2.5) * (1 / 3.5)))
    glowScale.value = (0.3 + 3.7 * night) / Math.max(1, over)
    const hue = terrainFloraHue.value
    if (hue !== this.lastHue) {
      this.lastHue = hue
      hueOn.value = Math.abs(hue) > 1e-4 ? 1 : 0
      hueMatrix(hue, hueTurn.value)
    }
    // The room's wind: its heading, and its strength from a calm to a gale.
    const heading = prevailingWindHeading(), strength = prevailingWindStrength()
    if (heading !== this.lastHeading) {
      this.lastHeading = heading
      this.lastCosH = Math.cos(heading)
      this.lastSinH = Math.sin(heading)
      windDir.value.set(this.lastCosH, this.lastSinH)
    }
    const cosH = this.lastCosH, sinH = this.lastSinH
    windAmp.value = 0.35 + 1.25 * strength
    // Kept within a turn so the shader's sine stays exact however long the game runs.
    gustPhase.value = (gustPhase.value + dt * (0.9 + 1.4 * strength)) % (Math.PI * 2)
    this.clock += dt
    coverTime.value = TIME_OFFSET + this.clock
    cellRate.value = lodFadeSeconds.value > 0 ? 1 / lodFadeSeconds.value : 0
    if (this.budget.bend) this.press(dt)
    // Night life: out from dusk, fewer in a strong wind or a storm, and parting round
    // whatever drives through. Embers ride the wind. Nothing is gathered while none is out.
    fireflies.night.value = night
    fireflies.glow.value = glowScale.value
    if (night > 0.02 && this.flyLook) {
      applyFireflyParams()
      const rough = Math.max(strength, Math.max(0, (storminess.value - 0.5) * 2))
      fireflies.out.value = 1 - 0.8 * Math.min(1, Math.max(0, (rough - 0.3) * (1 / 0.6)))
      fireflies.wind.value.set(cosH, sinH).multiplyScalar(0.3 + 1.2 * strength)
      this.scare.update(dt, this.camera.position, this.vehicles?.() ?? null, this.heightAtBound)
    }
    const p = this.camera.position
    if (!Number.isFinite(p.x + p.z)) return
    let shadeChanged = false, plantsChanged = false
    // One deadline for all layers, so the frame's replanting is bounded however many
    // layers scrolled at once.
    // Whoever holds the brush is looking at what it changed: that is worth more of the frame than ground at the edge of sight.
    const strokeFirst = this.compactBudget.strokeFirst = this.layers.some(l => l.reshaped)
    const travel = Math.hypot(p.x - this.lastX, p.z - this.lastZ)
    this.lastX = p.x; this.lastZ = p.z
    const startMs = performance.now()
    let sliceMs = strokeFirst ? this.sliceMs * STROKE_SLICES : this.sliceMs
    let order = this.layers
    if (!strokeFirst && Number.isFinite(travel) && dt > 0 && sliceMs > 0 && sliceMs <= SLICE_MS) {
      // One normal slice per 1/60 s or third of a metre (20 m/s), whichever
      // needs more rows. Never try to pay back a stall or teleport in one go.
      // If another strip arrived before the last one was planted, allow a
      // second slice to catch up, still inside the same hard frame limit.
      const behind = this.orderForDrive(p.x, p.z)
      sliceMs = Math.min(DRIVE_LIMIT_MS, sliceMs * Math.max(1, 60 * dt, 3 * travel) * (behind ? 2 : 1))
      order = this.driveOrder
    }
    const deadline = startMs + (this.plantedCaptureReach > 0 ? Math.max(sliceMs, 16) : sliceMs)
    const sea = this.seaForRivers()
    this.compactBudget.used = false
    this.compactBudget.replantUsed = false
    this.compactBudget.travel = order === this.driveOrder ? travel : 0
    // A stroke has two laps. Keep its turn through the full replant after
    // the edited patch clears. Only moving strips have a nearest missing edge.
    for (let li = 0; li < this.layers.length; li++) {
      const l = this.turn === null ? order[li] : this.layers[(li + this.turn) % this.layers.length]
      const kind = l.kind
      // Night life is planted all day and stays in the draw list all day: by day each light
      // is a quad of no size (fireflies.ts), so its pipeline is built with the world's first
      // frame and dusk has nothing to plant, show or compile.
      const lChanged = l.follow(p.x, p.z, this.amountOf(l), this.treeLine, deadline, sea, this.getRiversBound, this.compactBudget)
      if (kind === 'motes' && this.sampler.data.settings.look !== 0 && this.sampler.data.settings.look !== 5) {
        const dry = aboveLiquid(p, this.liquidAt)
        l.visible = dry
        if (dry && night > 0 && this.sampler.data.settings.look === MIRE_LOOK) {
          l.updateMireFlies(p, this.clock, this.heightAtBound, this.liquidAt)
        }
      }
      // Only the shading grass layer writes to this.cover; skip coverTex upload + mipmap regen when only flowers/motes scrolled.
      if (kind === 'grass' && lChanged) shadeChanged = true
      if (kind !== 'motes' && (lChanged || l.shadeUntil > this.puddlesAt + TIME_OFFSET)) plantsChanged = true
    }
    if (this.gpuGrass) {
      const gpuCoverChanged = this.gpuGrass.syncCoverMap(p.x, p.z, this.amount * this.budget.density, SHADE_N, this.cover, this.coverOff, this.coverDirtyTiles)
      if (gpuCoverChanged) shadeChanged = true
    }
    if (this.turn !== null && !this.layers.some(l => l.reshaped || l.replanting)) this.turn = null
    this.shadePuddles(p.x, p.z, plantsChanged, blended, order === this.driveOrder ? startMs + WITH_SHADE_MS : Infinity)
    // The coverage map + mip chain is ~41 kB: computing mips on CPU (~30 us) avoids 7 GPU mipmap render passes per scroll.
    if (shadeChanged) this.updateCoverMipmaps()
  }

  /**
   * Point the shader's benders at the four vehicles nearest the camera that are low enough
   * to touch the grass, and at two points on the nearest one's trail, so the grass it
   * crossed takes a moment to stand up again.
   */
  private static readonly SWISH_FOOTPRINT_REACH_SQ = (SWISH_N * SWISH_CELL * 0.5 + 4) ** 2

  private press(dt: number): void {
    const cam = this.camera.position, slots = this.pressing
    for (let i = 0; i < slots.length; i++) { const s = slots[i]; s.w = 0; s.d2 = Infinity; s.o = null }
    let prints = 0
    const swishFootprintReachSq = GroundCover.SWISH_FOOTPRINT_REACH_SQ
    if (this.vehicles) {
      for (const o of this.vehicles()) {
        const x = o.position.x, z = o.position.z
        const dx = x - cam.x, dz = z - cam.z
        const d2 = dx * dx + dz * dz
        if (d2 > 8100) continue
        // Whatever rolls on the ground (wheels, treads, a Zorb) leaves a track; see swish.ts.
        const touch = (o.userData.vehicleTouch as (() => VehicleTouch) | undefined)?.()
        // Each wheel or pod presses its own patch, laid along the travel (issue 533). A vehicle with
        // wheels never flutters the grass from its middle; one with none (a jet, a hovercraft) does.
        if (touch && touch.zorbRadius <= 0 && touch.wheels && touch.wheels.length > 0 && coverWheelPrints.value > 0) {
          prints += this.wheelPrints(o, touch.wheels, prints, d2, dt)
          continue
        }
        // Only sample terrain height when clearance is actually needed (airborne wheeled/zorb prints within track range, or wash vehicles).
        const isTracked = touch ? (touch.zorbRadius > 0 || FOOTPRINTS[touch.kind] !== undefined) : false
        const needsClearance = !isTracked || (d2 <= swishFootprintReachSq && (touch!.zorbRadius > 0 || touch!.grounded <= 0))
        const clearance = needsClearance ? Math.max(0, o.position.y - this.sampler.heightAt(x, z)) : 0
        const ground = touch ? this.footprint(o, touch, clearance, prints, d2, dt) : 'wash'
        if (ground === 'printed') prints++
        if (ground !== 'wash') continue
        // A hovercraft's or a jet's wash flutters the grass: wheels press hardest; a
        // hovercraft a metre or two up still flattens it with its wash, over a wider
        // circle. A jump briefly carries that wash farther from the skirt and down to the ground.
        const wash = o.userData.hoverJumpWash ?? 0
        const jump = wash > 0 ? Math.sin(Math.min(1, (1 - wash) * 3.5) * Math.PI / 2) * wash : 0
        const w = Math.max(0, Math.min(1, 1 - (clearance - 1.5) / (4.5 + 4.5 * jump)))
        if (w <= 0) continue
        // Keep the four nearest, nearest first.
        let i = slots.length - 1
        if (d2 >= slots[i].d2) continue
        const spare = slots[i]
        while (i > 0 && slots[i - 1].d2 > d2) { slots[i] = slots[i - 1]; i-- }
        slots[i] = spare
        const load = o.userData.repulsorLoad ?? 0
        spare.x = x; spare.z = z; spare.d2 = d2; spare.o = o
        spare.r = Math.max(WASH_MIN_RADIUS, touch?.hullRadius ?? 0) + 0.7 * clearance + load + hoverJumpGrassRadius.value * jump
        const strength = w * (1 + 0.35 * (load + jump))
        spare.w = jump > 0 ? Math.min(1.35, strength) : strength
      }
    }
    // Fold transient blast/gust pulses into available bender slots without disturbing slots[0]'s vehicle trail.
    const minPulseSlot = slots[0].o ? 1 : 0
    for (let pi = 0; pi < this.pulses.length; pi++) {
      const p = this.pulses[pi]
      if (p.age >= p.life) continue
      p.age += dt
      if (p.age >= p.life) continue
      const t = p.age / p.life
      const curR = p.r * (0.35 + 0.65 * Math.sqrt(t))
      const curW = p.w * (1 - t) * (1 - t)
      if (curW <= 0.01) continue
      const pdx = p.x - cam.x, pdz = p.z - cam.z
      const pd2 = pdx * pdx + pdz * pdz
      if (pd2 > 14400) continue
      let targetIdx = -1
      for (let i = minPulseSlot; i < slots.length; i++) {
        if (slots[i].w <= 0) { targetIdx = i; break }
        if (targetIdx < 0 || slots[i].d2 > slots[targetIdx].d2) targetIdx = i
      }
      if (targetIdx >= 0 && (slots[targetIdx].w <= 0 || pd2 < slots[targetIdx].d2)) {
        const s = slots[targetIdx]
        s.x = p.x; s.z = p.z; s.r = curR; s.w = curW; s.d2 = pd2; s.o = null
      }
    }
    let activeBenders = false
    for (let i = 0; i < slots.length; i++) {
      const w = slots[i].w
      const r = slots[i].r
      benders[i].value.set(slots[i].x, slots[i].z, r, w)
      benderInvSpan[i].value = 1 / (0.65 * Math.max(1e-4, r))
      if (w > 0.001) activeBenders = true
    }
    swish.update(dt, cam.x, cam.z, this.prints, prints, coverSwishRise.value)
    swishCentre.value.copy(swish.centre); swishTop.value = swish.hasActive ? swish.top : 0; swishBend.value = coverSwishBend.value
    // The trail: where the nearest vehicle was about a quarter and a half second ago.
    const lead = slots[0], trail = this.trail
    if (lead.o !== this.trailOf) {
      this.trailOf = lead.o
      while (trail.length) this.trailPool.push(trail.pop()!)
    }
    while (trail.length && this.clock - trail[0].t > 1) this.trailPool.push(trail.shift()!)
    const last = trail[trail.length - 1]
    if (lead.o) {
      const ldx = last ? lead.x - last.x : 1
      const ldz = last ? lead.z - last.z : 0
      if (!last || ldx * ldx + ldz * ldz > 0.09) {
        const rec = this.trailPool.pop() ?? { x: 0, z: 0, t: 0, r: 0, w: 0 }
        rec.x = lead.x; rec.z = lead.z; rec.t = this.clock; rec.r = lead.r; rec.w = lead.w
        trail.push(rec)
      }
    }
    let k = slots.length
    for (let ti = 0; ti < TRAIL_TAPS.length; ti++) {
      const age = TRAIL_TAPS[ti][0], share = TRAIL_TAPS[ti][1]
      let at = null
      for (let i = trail.length - 1; i >= 0; i--) if (this.clock - trail[i].t >= age) { at = trail[i]; break }
      if (at) {
        const w = at.w * share
        const r = at.r * 0.9
        benders[k].value.set(at.x, at.z, r, w)
        benderInvSpan[k].value = 1 / (0.65 * Math.max(1e-4, r))
        if (w > 0.001) activeBenders = true
      } else benders[k].value.w = 0
      k++
    }
    anyBender.value = activeBenders ? 1 : 0
  }

  /** Footprints of ground vehicles this frame, reused; and where each was last frame. */
  private readonly prints: Footprint[] = []
  private readonly last = new WeakMap<THREE.Object3D, { x: number; z: number; vx: number; vz: number }>()

  /**
   * If this vehicle rolls on the ground (wheels, treads, a Zorb), write its footprint into
   * `prints[at]` ('printed'), or 'off' while it is in the air or beyond the track map's
   * reach (24 m). Hovercraft and jets are 'wash': they flutter the grass instead.
   */
  private footprint(o: THREE.Object3D, touch: VehicleTouch, clearance: number, at: number, d2: number, dt: number): 'printed' | 'off' | 'wash' {
    const size = FOOTPRINTS[touch.kind]
    let w = 0, halfLength = 0, halfWidth = 0
    if (touch.zorbRadius > 0) {
      // A rolling ball presses a path about three quarters as wide as itself.
      halfLength = halfWidth = touch.zorbRadius * 0.75
      w = clearance < touch.zorbRadius + 0.6 ? 1 : 0
    } else if (size) {
      halfLength = size.halfLength; halfWidth = size.halfWidth
      // Wheels on the ground; copies whose contact is not simulated go by their height.
      w = touch.grounded > 0 ? 1 : clearance < 1.0 ? 1 : clearance < 1.6 ? (1.6 - clearance) * (1 / 0.6) : 0
    } else return 'wash'
    const x = o.position.x, z = o.position.z
    let was = this.last.get(o)
    if (!was) { was = { x, z, vx: 0, vz: 0 }; this.last.set(o, was) }
    const px = was.x, pz = was.z
    was.x = x; was.z = z
    if (w <= 0 || d2 > GroundCover.SWISH_FOOTPRINT_REACH_SQ) return 'off'
    // Its heading on the ground: the object's forward (-z), flattened.
    const q = o.quaternion
    let fx = -2 * (q.x * q.z + q.w * q.y), fz = -(1 - 2 * (q.x * q.x + q.y * q.y))
    const nSq = fx * fx + fz * fz
    if (nSq > 1e-6) { const invN = 1 / Math.sqrt(nSq); fx *= invN; fz *= invN } else { fx = 0; fz = -1 }
    const p = this.prints[at] ?? (this.prints[at] = { x: 0, z: 0, px: 0, pz: 0, fx: 0, fz: 0, halfLength: 0, halfWidth: 0, w: 0 })
    const dmx = x - px, dmz = z - pz
    const maxMove = 2 + 80 * dt
    if (dt > 0 && dmx * dmx + dmz * dmz < maxMove * maxMove) {
      if (dt !== this.lastFootDt) {
        this.lastFootDt = dt
        this.lastFootBlend = -Math.expm1(-dt * (1 / 0.14))
      }
      const blend = this.lastFootBlend
      const invDt = 1 / dt
      was.vx += (dmx * invDt - was.vx) * blend
      was.vz += (dmz * invDt - was.vz) * blend
    } else {
      was.vx = was.vz = 0
    }
    const speedSq = was.vx * was.vx + was.vz * was.vz
    if (speedSq > 0.36) {
      const invSpeed = 1 / Math.sqrt(speedSq)
      p.travelX = was.vx * invSpeed
      p.travelZ = was.vz * invSpeed
    } else {
      p.travelX = fx
      p.travelZ = fz
    }
    // A Zorb or body can reuse a wheel's slot from the previous frame.
    p.shoulder = p.part = p.turnRate = undefined
    p.x = x; p.z = z; p.px = px; p.pz = pz; p.fx = fx; p.fz = fz; p.halfLength = halfLength; p.halfWidth = halfWidth; p.w = w
    return 'printed'
  }

  private readonly trails = new WeakMap<THREE.Object3D, WheelTrail>()

  /** Write a footprint for each of a vehicle's wheels that is down into `prints[at]` onward; how many. */
  private wheelPrints(o: THREE.Object3D, wheels: readonly PrintWheel[], at: number, d2: number, dt: number): number {
    const x = o.position.x, z = o.position.z
    let was = this.last.get(o)
    if (!was) { was = { x, z, vx: 0, vz: 0 }; this.last.set(o, was) }
    const dmx = x - was.x, dmz = z - was.z, maxMove = 2 + 80 * dt
    if (dt > 0 && dmx * dmx + dmz * dmz < maxMove * maxMove) {
      const blend = -Math.expm1(-dt * (1 / 0.14))
      was.vx += (dmx / dt - was.vx) * blend
      was.vz += (dmz / dt - was.vz) * blend
    } else was.vx = was.vz = 0
    was.x = x; was.z = z
    const trail = wheelTrail(wheels.length, this.trails.get(o))
    this.trails.set(o, trail)
    if (d2 > GroundCover.SWISH_FOOTPRINT_REACH_SQ) { trail.fill(NaN); return 0 }
    // The way it is going on the ground; its heading while it barely moves.
    const q = o.quaternion, speedSq = was.vx * was.vx + was.vz * was.vz
    let tx = -2 * (q.x * q.z + q.w * q.y), tz = -(1 - 2 * (q.x * q.x + q.y * q.y))
    if (speedSq > 0.36) { const inv = 1 / Math.sqrt(speedSq); tx = was.vx * inv; tz = was.vz * inv } else {
      const n = Math.hypot(tx, tz)
      if (n > 1e-6) { tx /= n; tz /= n } else { tx = 0; tz = -1 }
    }
    return wheelFootprints(o.position, q, wheels, this.heightAtBound, tx, tz, trail, this.prints, at, coverTrackTurn.value)
  }

  /** How bent the grass is in a ground vehicle's track at a point, 0..1, and the way it was pushed. For tests and the lab. */
  tracked(x: number, z: number): { bend: number; push: { x: number; z: number } } {
    return { bend: swish.bendAt(x, z), push: swish.pushAt(x, z) }
  }

  private disposeLayers(deferMergedMaterial = false): void {
    if (this.gpuGrass) {
      const meshes = [...this.gpuGrass.meshes]
      if (meshes.length) this.group.remove(...meshes)
      this.gpuGrass.dispose()
      if (meshes.length) retire(...meshes)
      this.gpuGrass = null
    }
    if (this.merged) this.dropMerged(this.merged, deferMergedMaterial)
    this.merged = null
    for (const l of this.layers) {
      if (l.kind === 'motes') for (const mesh of l.meshes) unregisterAcrossWater(mesh)
      this.group.remove(...l.meshes); l.dispose(); retire(...l.meshes)
    }
    this.layers = []
    this.driveOrder.length = 0
  }

  private dropMerged(merged: MergedCover, deferMaterial = false): void {
    this.group.remove(merged.mesh); merged.dispose(deferMaterial); retire(merged.mesh)
  }

  private resetTransientEffects(): void {
    swish.resetShift()
    swishShift.value.set(0, 0)
    if (swish.hasActive) {
      // Shift the swish window past its full width so SwishField clears all bent cells and flags upload.
      const farX = (Number.isFinite(swish.centre.x) ? swish.centre.x : 0) + SWISH_N * SWISH_CELL * 2
      const farZ = Number.isFinite(swish.centre.y) ? swish.centre.y : 0
      swish.update(0, farX, farZ, this.prints, 0, coverSwishRise.value)
    }
    for (let i = 0; i < this.pulses.length; i++) this.pulses[i].age = this.pulses[i].life
    this.pulseCursor = 0
    this.trailOf = null
    while (this.trail.length) this.trailPool.push(this.trail.pop()!)
    for (let i = 0; i < this.pressing.length; i++) {
      const s = this.pressing[i]
      s.w = 0; s.d2 = Infinity; s.o = null
    }
    for (let i = 0; i < benders.length; i++) benders[i].value.w = 0
    anyBender.value = 0
    swishTop.value = 0
    this.riversLoaded = false
    this.riversData = null
    this.riversCache = undefined
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.stopCaptureReset()
    this.disposeLayers()
    this.resetTransientEffects()
    shadeStrength.value = 0
    fireflies.out.value = 0
    for (const m of this.material) m.dispose()
    this.material = []
    this.flyLook?.dispose()
    this.flyLook = null
    this.look?.setCoverShade(null)
    this.hidePuddles()
    this.puddleTerrain = undefined
    this.puddlesAt = -1
    if (activeCoverUpload === this.boundCoverUpload) activeCoverUpload = null
    deferTextureDispose(this.coverTex)
    this.unregisterPrePassSkip()
    this.scene.remove(this.group)
  }
}
