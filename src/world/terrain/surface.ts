/**
 * What the ground is made of at a point, for anything that should respond to it: tyre marks
 * today, and dust, sound or grip later. Plain numbers and no renderer imports, so tests and
 * the server can read it.
 *
 * The terrain material (material.ts) decides the same things per pixel on the GPU, with
 * noise. This is the CPU's coarser reading of the same rules, using the same thresholds at
 * their midpoints: it names the surface a wheel is on, it does not reproduce every patch.
 */
import { wrapCoord } from '../../../shared/wrap'
import { cachedCavity, sampleCavity } from './cavity'
import { ZONE_BANDS } from './elevationZones'
import type { TerrainData } from './generate'
import { smoothstep } from './noise'
import { PAD_SURFACE_RADIUS, ROAD_WIDTH } from './roadConstants'
import { kalraithObsidianZone, ROOT_SOIL, volcanicSoilShare } from './regionalGeology'
import { ROCK_NOISE, terrainTriangle } from './rockCover'
import type { HeightSampler } from './sampler'
import { shaderNoise3, SNOW_SURFACE_THRESHOLD } from './snowCover'

export const SURFACE_KINDS = [
  'dust', 'sand', 'grass', 'mud', 'snow', 'ice', 'glass', 'regolith', 'rock', 'road', 'track',
] as const
/**
 * dust: dry soil, ash and clay. sand: loose sand and pale beaches. grass: meadow and turf.
 * mud: the swamp's wet ground. snow: lying snow. ice: the ice moon's plains. glass: obsidian.
 * regolith: the Moon's powder. rock: cliffs, basalt and scorched shores. road: a made road.
 * track: a worn dirt track.
 */
export type SurfaceKind = (typeof SURFACE_KINDS)[number]

/** Everything the classifier reads, so it can be tested without generating a world. */
export interface SurfaceInput {
  /** `terrain.look`: index into the palettes. */
  look: number
  /** 0 flat, 1 vertical (one minus the normal's y). */
  slope: number
  /** Ground height in metres. */
  height: number
  /** Sea level in metres. */
  sea: number
  /** True when the sea is lava, which scorches its shore to rock. */
  lavaSea: boolean
  /** Height where snow starts; a huge number on worlds with none. */
  snowHeight: number
  /** 0..1, how volcanic the ground is (the basalt mask). */
  volcanic: number
  /** Metres to the nearest road centreline. */
  roadDist: number
  /** True when this world's roads are made roads, false for worn tracks. */
  madeRoad: boolean
  /** Metres to the nearest materialization/spawn pad centre, if known. */
  padDist?: number
  /** Depth of liquid water above the ground at this point, metres (0 or absent on dry land or lava). */
  waterDepth?: number
  /** Optional 0..1 regional obsidian glass share on Kalraith (look 0, #690). */
  obsidianZone?: number
  /** Full soil reading at a wheel, including the drawn slope and basalt mask. */
  volcanicSoil?: number
  /** Alpine revision (`terrain.alpineRevision`): >= 1 uses Sierra zoned elevation bands and turfed banks (#762, #794). */
  alpineRev?: number
  /** Reference summit height (`zoneTop(data)`) for zoned Alpine elevation bands (#762, #794). */
  zoneTop?: number
  /**
   * Drawn snow cover `[0, 1]` from the terrain shader's mirrored snow mask (`evalTerrainSnowCover`, #727).
   * When provided, decides `'snow'` directly from the shader's noise, aspect, cavity and slope band;
   * when omitted (e.g. isolated unit tests), falls back to the noiseless midpoint threshold.
   */
  snowCover?: number
  /**
   * Opal ice drawn here, `[0, 1]`, on Glacial worlds: the glacier's field times what the slope holds (#727, #1441).
   * `snowCover` is the snow beside it; a cliff has neither and is bare slate.
   */
  glacialIce?: number
}

// Looks, by index into palettes.ts LOOK_NAMES.
const DESERT = 1, ALPINE = 2, ARCHIPELAGO = 3, ICE = 4, OBSIDIAN = 5, MOON = 7, SWAMP = 8

/** The bare ground of each look, away from cliffs, snow, shore and roads. */
const BASE: readonly SurfaceKind[] = ['dust', 'sand', 'grass', 'grass', 'ice', 'glass', 'dust', 'regolith', 'mud', 'dust']
/** What a look's open ground is made of, away from cliffs, snow, shore and roads. */
export function baseGround(look: number): SurfaceKind { return BASE[look] ?? 'dust' }
const HALF_ROAD_WIDTH = ROAD_WIDTH * 0.5
const INV_BASALT_SLOPE = 1 / 0.17

export function classifySurface(i: SurfaceInput): SurfaceKind {
  if (i.padDist !== undefined && i.padDist < PAD_SURFACE_RADIUS) {
    return i.madeRoad ? 'road' : 'track'
  }
  // Roads are painted over everything else, snow included.
  if (i.madeRoad) {
    if (i.roadDist < HALF_ROAD_WIDTH) return 'road'
  } else if (i.roadDist < 2.4) {
    // The worn band is the two ruts (ruts.ts, RUT_HALF_TRACK) and the strip between and beside them.
    return 'track'
  }
  // Submerged water beds (inland mountaintop lakes, pools, rivers and ocean beds alike):
  // treat as soft bed sediment instead of snow or bare rock so submerged tyres leave clear
  // tracks and raise rich silt plumes everywhere underwater (#517).
  const depth = i.waterDepth ?? (i.look === ICE ? i.sea - i.height : 0)
  if ((i.look === ICE ? depth > 0 : depth > 0.05) && !i.lavaSea) {
    if (i.slope > 0.55) return 'rock'
    if (i.look === SWAMP) return 'mud'
    if (i.look === 0 || i.look === OBSIDIAN || i.look === 6 || i.look === MOON) return 'dust'
    return 'sand'
  }
  const zonedAlpine = i.look === ALPINE && (i.alpineRev ?? 0) >= 1
  const zonedTop = zonedAlpine && (i.zoneTop ?? 0) > 0 ? i.zoneTop! : 0
  // Glacial lies under snow and opal ice wherever its slope holds them (glacialGround.ts, #1441). When
  // `glacialIce` is supplied, follow the shader: whichever of the two covers more, or bare slate.
  if (i.look === ICE && i.glacialIce !== undefined) {
    const snow = i.snowCover ?? 0
    if (snow + i.glacialIce >= SNOW_SURFACE_THRESHOLD) return i.glacialIce >= snow ? 'ice' : 'snow'
    return i.slope > 0.27 ? 'rock' : 'regolith'
  }
  // Snow lies where the terrain shader draws snow cover (#727): exact mirrored mask when `snowCover`
  // is supplied, or the noiseless midpoint threshold when called without world coordinates in tests.
  if (i.look !== ICE) {
    if (i.snowCover !== undefined) {
      if (i.snowCover >= SNOW_SURFACE_THRESHOLD) return 'snow'
    } else if (zonedTop > 0) {
      if (i.snowHeight < 1e5 && i.height > zonedTop * ZONE_BANDS.snow && i.slope < 0.45) return 'snow'
    } else if (i.height > i.snowHeight + 22 && i.slope < 0.36) {
      return 'snow'
    }
  }
  // Cliff rock from a slope of 0.16 to 0.38.
  if (i.slope > 0.27) return 'rock'
  // Basalt: the volcanic mask, stronger where it is not flat (max factor is 0.9, so volcanic <= 0.5 cannot exceed 0.45).
  if (i.volcanic > 0.5) {
    let slopeFactor = (i.slope - 0.03) * INV_BASALT_SLOPE
    if (slopeFactor < 0) slopeFactor = 0
    else if (slopeFactor > 1) slopeFactor = 1
    if (i.volcanic * (0.5 + 0.4 * slopeFactor) > 0.45) return 'rock'
  }
  // The shore band, strongest within a few metres of the waterline.
  // Alpine rev 1 (#762) paints turfed meadow and damp peaty bank all the way to the lake
  // (sierraLakeBank, gravel only in rare small coves), never a 5 m pale shingle beach (#794).
  if (i.height - i.sea < 5) {
    if (i.lavaSea) return 'rock'
    if (i.look === DESERT || i.look === ARCHIPELAGO || (i.look === ALPINE && !zonedAlpine)) return 'sand'
  }
  // Alpine meadow gives way to tundra and scree above the tree limit (or below the classic snow line).
  if (i.look === ALPINE) {
    if (zonedTop > 0) {
      if (i.height > zonedTop * ZONE_BANDS.treeLimit) return 'dust'
    } else if (i.height > i.snowHeight * 0.67) {
      return 'dust'
    }
  }
  if (i.volcanicSoil !== undefined) return i.volcanicSoil < 0.5 ? 'glass' : 'dust'
  if ((i.look === 0 || i.look === OBSIDIAN) && i.obsidianZone !== undefined) {
    return volcanicSoilShare(i.height, 1 - i.slope, i.volcanic, i.obsidianZone) < 0.5 ? 'glass' : 'dust'
  }
  return BASE[i.look] ?? 'dust'
}

const triangles = new WeakMap<TerrainData, ReturnType<typeof terrainTriangle>>()

/** A collider face can be level while the renderer still shows a cliff at its foot.
 * Read the same three corners as the clipmap, including the basalt under the root. */
export function volcanicSoilShareAt(sampler: HeightSampler, x: number, z: number, y = sampler.heightAt(x, z),
  zone = kalraithObsidianZone): number {
  const { data } = sampler
  let read = triangles.get(data)
  if (!read) {
    // Temporary study adapter. Use the clipmap triangle for the soil channel.
    read = terrainTriangle(data.fireSoil ? { ...data, volcanic: data.fireSoil } : data)
    triangles.set(data, read)
  }
  const { slope, basalt } = read(x, z)
  if (data.fireSoil) return basalt * smoothstep(.46, .27, slope)
  return volcanicSoilShare(y, 1 - slope, basalt, zone(x, z, data.size))
}

/** Minimum drawn Fire loam share (matching material.ts applyBank `soil`) required for roots under both f32 and f16 noise (#1396, #1700). */
export const FIRE_DRAWN_SOIL = 0.55

/**
 * Exact Fire drawn soil share at (x, z) for one shader noise path (`useF16`), mirroring
 * `material.ts` `applyBank()` and `dustSource.ts` `fireGround()` using the shared cavity bake.
 */
export function fireSoilAt(
  sampler: HeightSampler,
  x: number,
  z: number,
  useF16: boolean,
  y = sampler.heightAt(x, z),
  shiftX = 0,
  shiftZ = 0,
): number {
  const weathered = volcanicSoilShareAt(sampler, x, z, y)
  if (sampler.data.fireSoil) return weathered
  if (weathered < ROOT_SOIL) return 0
  const { data } = sampler
  const cavity = sampleCavity(cachedCavity(data), data.size, data.cell, x, z)
  if (cavity < -0.05) return 0
  const px = x + shiftX, pz = z + shiftZ
  const { mid, fine } = ROCK_NOISE
  const m = shaderNoise3(px * mid, y * mid, pz * mid, useF16)
  const f = shaderNoise3(px * fine, y * fine, pz * fine, useF16)
  return weathered * smoothstep(-0.035, 0.085, cavity + m * 0.045 + f * 0.018)
}

/**
 * Conservative drawn Fire soil share across BOTH GPU noise backends (`shader-f16` on and off),
 * guaranteeing deterministic multiplayer plant layouts never land on obsidian plates on any device.
 */
export function fireDrawnSoilAt(
  sampler: HeightSampler,
  x: number,
  z: number,
  y = sampler.heightAt(x, z),
  shiftX = 0,
  shiftZ = 0,
): number {
  const weathered = volcanicSoilShareAt(sampler, x, z, y)
  if (sampler.data.fireSoil) return weathered
  if (weathered < ROOT_SOIL) return 0
  const { data } = sampler
  const cavity = sampleCavity(cachedCavity(data), data.size, data.cell, x, z)
  if (cavity < -0.05) return 0
  const px = x + shiftX, pz = z + shiftZ
  const { mid, fine } = ROCK_NOISE
  const m32 = shaderNoise3(px * mid, y * mid, pz * mid, false)
  const f32 = shaderNoise3(px * fine, y * fine, pz * fine, false)
  const s32 = weathered * smoothstep(-0.035, 0.085, cavity + m32 * 0.045 + f32 * 0.018)
  if (s32 < FIRE_DRAWN_SOIL) return s32
  const m16 = shaderNoise3(px * mid, y * mid, pz * mid, true)
  const f16 = shaderNoise3(px * fine, y * fine, pz * fine, true)
  const s16 = weathered * smoothstep(-0.035, 0.085, cavity + m16 * 0.045 + f16 * 0.018)
  return s32 < s16 ? s32 : s16
}

export function permitsRoot(sampler: HeightSampler, x: number, z: number, y?: number, shiftX = 0, shiftZ = 0): boolean {
  const look = sampler.data.settings.look
  if (look === 0) {
    const drawn = fireDrawnSoilAt(sampler, x, z, y, shiftX, shiftZ)
    return drawn >= FIRE_DRAWN_SOIL && (!sampler.data.fireSoil || triangles.get(sampler.data)!(x, z).slope <= .0603)
  }
  return look !== OBSIDIAN || volcanicSoilShareAt(sampler, x, z, y) >= ROOT_SOIL
}

let lastGridCell = -1
let lastGridInvCell = 0

/** Bilinear read of a per-sample grid (roadDist, volcanic) at a world position, wrapped. */
export function sampleGrid(data: TerrainData, grid: Float32Array, x: number, z: number): number {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return 0
  const cell = data.cell
  if (cell !== lastGridCell) { lastGridCell = cell; lastGridInvCell = 1 / cell }
  const n = data.resolution, size = data.size
  const half = size * 0.5
  const invCell = lastGridInvCell
  const wx = x >= -half && x < half ? x : wrapCoord(x, size)
  const wz = z >= -half && z < half ? z : wrapCoord(z, size)
  const gx = (wx + half) * invCell
  const gz = (wz + half) * invCell
  const maxIdx = n - 2
  const ix = gx >= 0 ? (gx > maxIdx ? maxIdx : gx | 0) : Math.floor(gx)
  const iz = gz >= 0 ? (gz > maxIdx ? maxIdx : gz | 0) : Math.floor(gz)
  const fx = gx - ix
  const fz = gz - iz
  const i = iz * n + ix
  const g00 = grid[i]
  const top = g00 + (grid[i + 1] - g00) * fx
  const g01 = grid[i + n]
  const bottom = g01 + (grid[i + n + 1] - g01) * fx
  return top + (bottom - top) * fz
}
