/**
 * Core biome outcropping recipes (`DEFAULT_OUTCROP_RECIPES`) over Mira's biome-agnostic
 * spherical `TerrainOutcroppings` engine (#762).
 *
 * Alpine's recipe (`ALPINE_OUTCROP_RECIPE`) plants the anchors. The walls drawn on them, and
 * collided with, are the shells in `alpineCliffs/buttress.ts` with the `alpineCliffs/granite.ts`
 * surface (#807).
 *
 * Contiguous sheer cliff-wall composition + full-planet 2,048 x 2,048 m coverage:
 *   - Strictly gated to Alpine revision >= 1 (`hasGlacialLandform`); revision 0 returns `[]`.
 *   - Band A composes interlocking 3-to-5-slab sheer granite cliff-wall assemblies across
 *     far-shore and valley massifs so they read as towering 150-250 m walls rising out of the
 *     conifers; Band B frames near-valley hillsides; Band C stratifies across the entire
 *     `[-size/2, size/2)` wrapping planet (all 4 quadrants + antipode, spherically horizon-culled).
 */
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { shapedGround } from '../architecture/baseFootprint'
import { buildButtress } from './alpineCliffs/buttress'
import { createGranite } from './alpineCliffs/granite'
import { buildKnob } from './alpineCliffs/meadow'
import { nearCavern } from './caves/cavernLayout'
import { ZONE_BANDS, zoneTop } from './elevationZones'
import { plannedTrees, TREE_STRIDE } from './forest'
import type { TerrainData } from './generate'
import { laidOnceSteps, madeGround, settled, skirtLeft } from './madeGround'
import { onGraniteShelf } from './alpineGeo/shelfKeepOut'
import { hash2, lerp, subSeed } from './noise'
import { distanceToPolylineCapped } from './raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from './roadConstants'
import type { HeightSampler } from './sampler'
import { sierraBasinFrame } from './glacialBasinFrame'
import { homeIn, multiLakeFaunaFrame, SIERRA_DEER_FAMILY } from '../creatures/worldFauna/species'
import { SIERRA_SMALL_GROUPS } from '../creatures/worldFauna/speciesSmall'
import { isFeaturePermitted, resolveBiomeContext } from '../biomeCanon'
import { freshwaterLakesOf, isMultiLakeWorld, sierraWildlifeClear } from './forestLayout'
import {
  OUTCROP_ARCHETYPES,
  type OutcropArchetype, type OutcropRecipe, type OutcropStats, type TerrainOutcropping,
} from './TerrainOutcroppings'
import { drain, type SliceStep } from '../../core/sliced'
import { hasGlacialLandform, usesGlacialBasinPasses } from './worldTraits'
import { MARS_OUTCROP_RECIPE } from './marsButtes'

export { OUTCROP_ARCHETYPES, type OutcropArchetype, type OutcropStats, type TerrainOutcropping }

/** Planet-wide cap across the 2,048 x 2,048 m spherical Alpine world (horizon-culled per frame). */
export const OUTCROP_MAX_INSTANCES = 180
/** Local Y of the deep flared buried skirt base (guarantees zero floating even on steep 55-deg walls). */
export const OUTCROP_SKIRT_LOCAL_Y = -0.75

const TAU = Math.PI * 2
const D = Math.SQRT1_2
const COMPASS: readonly [number, number][] = [
  [1, 0], [D, D], [0, 1], [-D, D], [-1, 0], [-D, -D], [0, -1], [D, -D],
]
const unit = (h: number, shift: number) => ((h >>> shift) & 1023) / 1023

/** Distance from point (px, pz) to segment AB in wrapped world space. */
function segmentDist2D(
  px: number, pz: number, ax: number, az: number, bx: number, bz: number, size: number,
): number {
  const abx = wrapDelta(ax, bx, size), abz = wrapDelta(az, bz, size)
  const apx = wrapDelta(ax, px, size), apz = wrapDelta(az, pz, size)
  const len2 = abx * abx + abz * abz
  const t = len2 > 1e-6 ? Math.max(0, Math.min(1, (apx * abx + apz * abz) / len2)) : 0
  return Math.hypot(apx - abx * t, apz - abz * t)
}

/** Spatial hash over tree trunks so lower/mid-slope outcrops avoid poking trunks through rock. */
function buildTreeGrid(trees: Float32Array, size: number) {
  const cell = 32
  const buckets = new Map<number, number[]>()
  for (let i = 0; i < trees.length; i += TREE_STRIDE) {
    const gx = Math.floor(trees[i] / cell)
    const gz = Math.floor(trees[i + 2] / cell)
    const key = (gx + 4096) * 8192 + (gz + 4096)
    let list = buckets.get(key)
    if (!list) { list = []; buckets.set(key, list) }
    list.push(i)
  }
  return (x: number, z: number, radius: number): boolean => {
    const r = radius + 1.5
    const r2 = r * r
    const minX = Math.floor((x - r) / cell), maxX = Math.floor((x + r) / cell)
    const minZ = Math.floor((z - r) / cell), maxZ = Math.floor((z + r) / cell)
    for (let gz = minZ; gz <= maxZ; gz++) {
      for (let gx = minX; gx <= maxX; gx++) {
        const list = buckets.get((gx + 4096) * 8192 + (gz + 4096))
        if (!list) continue
        for (let k = 0; k < list.length; k++) {
          const i = list[k]
          const dx = wrapDelta(x, trees[i], size)
          const dz = wrapDelta(z, trees[i + 2], size)
          if (dx * dx + dz * dz < r2) return false
        }
      }
    }
    return true
  }
}

/**
 * Deterministic full-planet (2,048 x 2,048 m wrapping sphere) placement of contiguous sheer
 * granite cliff-wall assemblies and monumental 3D outcroppings for Alpine revision 1.
 * Strictly returns `[]` for revision 0 and non-Alpine worlds.
 */
/** An Alpine world's outcrops, on its ground as it now is (madeGround.ts). */
export function plantAlpineOutcroppings(data: TerrainData, now: HeightSampler): TerrainOutcropping[] {
  return drain(plantingSteps(data, now))
}

function* plantingSteps(data: TerrainData, now: HeightSampler): Generator<SliceStep, TerrainOutcropping[]> {
  const laid = yield* laidOnceSteps(now, 'outcrops', () => layAlpineOutcroppings(data.made ?? data, madeGround(now)))
  return settled(now, 'outcrops', laid, ROAD_FLAT_HALF + 6, skirtLeft)
}
function* layAlpineOutcroppings(data: TerrainData, sampler: HeightSampler): Generator<SliceStep, TerrainOutcropping[]> {
  if (!hasGlacialLandform(data) || !isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'geology:alpine-outcrops')) return []

  const seed = subSeed(data.seed, 7629)
  const size = data.size
  const half = size * 0.5
  const basinMode = usesGlacialBasinPasses(data)
  const multiLake = !basinMode && isMultiLakeWorld(data)
  const freshwaterLakes = multiLake ? freshwaterLakesOf(data) : []
  const basinFrame = basinMode ? sierraBasinFrame(data) : undefined
  const faunaFrame = basinFrame ?? multiLakeFaunaFrame(data, sampler)
  const top = zoneTop(data)
  const treeLineCeiling = top * ZONE_BANDS.krummholz
  const treeClear = buildTreeGrid(plannedTrees(data), size)
  const animalHomes = [SIERRA_DEER_FAMILY, ...SIERRA_SMALL_GROUPS].map(g => homeIn(faunaFrame, g))
  const caverns = data.caverns ?? []
  const out: TerrainOutcropping[] = []
  const assemblyIds: number[] = []
  const normal = { x: 0, y: 1, z: 0 }

  const primaryLake = freshwaterLakes.find(l => l.primary) ?? freshwaterLakes[0]
  const pad = basinFrame ? basinFrame.pad : faunaFrame.pad
  const padMinDist = Math.max(pad.keepOut + 15, pad.radius)
  const lakeC = basinFrame
    ? basinFrame.lake.centre
    : (primaryLake ? { x: primaryLake.x, z: primaryLake.z } : faunaFrame.lake.centre)
  let viewEye: { x: number; z: number }
  let viewDirX: number
  let viewDirZ: number
  if (basinFrame) {
    viewEye = basinFrame.view.eye
    viewDirX = basinFrame.view.dirX
    viewDirZ = basinFrame.view.dirZ
  } else {
    viewEye = { x: pad.x, z: pad.z }
    const vdx = wrapDelta(pad.x, lakeC.x, size)
    const vdz = wrapDelta(pad.z, lakeC.z, size)
    const vLen = Math.hypot(vdx, vdz) || 1
    viewDirX = vdx / vLen
    viewDirZ = vdz / vLen
  }
  const viewRightX = -viewDirZ, viewRightZ = viewDirX
  const spawns = data.layout.spawns
  let nextAssemblyId = 1

  /** True when point `(px, pz)` at ground height `h` sits dry above any freshwater lake surface. */
  function isDryPoint(px: number, pz: number, h: number): boolean {
    if (!Number.isFinite(h) || h < 2.2) return false
    for (let li = 0; li < freshwaterLakes.length; li++) {
      const fl = freshwaterLakes[li]
      const d = Math.hypot(wrapDelta(px, fl.x, size), wrapDelta(pz, fl.z, size))
      if (d < fl.radius + 4 && h < fl.elevation + 2.2) return false
    }
    return true
  }

  function tryPlace(
    rawX: number, rawZ: number,
    archetype: OutcropArchetype,
    sx: number, sy: number, sz: number,
    yaw: number,
    minY: number, maxY: number,
    minNy: number, maxNy: number,
    checkTrees: boolean,
    assemblyId = 0,
  ): TerrainOutcropping | null {
    if (out.length >= OUTCROP_MAX_INSTANCES) return null
    const x = wrapCoord(rawX, size)
    const z = wrapCoord(rawZ, size)
    const radius = Math.max(sx, sz) * 1.12
    // Granite shelves and their approaches stay open (#820).
    if (onGraniteShelf(data, x, z, radius)) return null

    // Keep clear of spawn pad (+15 m beyond keepOut, and clear of the full 53 m arrival shelf).
    if (Math.hypot(wrapDelta(x, pad.x, size), wrapDelta(z, pad.z, size)) < padMinDist + radius) return null
    if (multiLake) {
      for (let si = 0; si < spawns.length; si++) {
        if (Math.hypot(wrapDelta(x, spawns[si].x, size), wrapDelta(z, spawns[si].z, size)) < padMinDist + radius) return null
      }
      if (Math.hypot(wrapDelta(x, faunaFrame.inlet.x, size), wrapDelta(z, faunaFrame.inlet.z, size)) < 28 + radius) return null
    } else if (basinFrame) {
      // Keep foreground eye, inlet and pad-to-lake sightline corridor clean.
      if (Math.hypot(wrapDelta(x, basinFrame.nearShore.x, size), wrapDelta(z, basinFrame.nearShore.z, size)) < 36 + radius) return null
      if (Math.hypot(wrapDelta(x, basinFrame.inlet.x, size), wrapDelta(z, basinFrame.inlet.z, size)) < 38 + radius) return null
      if (!sierraWildlifeClear(x, z, radius + 4, basinFrame)) return null
    }

    // Keep clear of every animal home & foraging reach.
    for (const h of animalHomes) {
      if (Math.hypot(wrapDelta(x, h.home.x, size), wrapDelta(z, h.home.z, size)) < h.home.radius + h.reach + radius + 4) {
        return null
      }
    }

    // Keep clear of the carved lakeside shelter mouth, pit AND its opening-view sightline.
    if (nearCavern(data, x, z, radius + 30)) return null
    for (const c of caverns) {
      if (Math.hypot(wrapDelta(x, c.centreX, size), wrapDelta(z, c.centreZ, size)) < c.clearRadius + radius + 30) return null
      if (segmentDist2D(x, z, viewEye.x, viewEye.z, c.x, c.z, size) < radius + 26) return null
    }

    // Keep clear of roads, caves, space bases, monument, arches.
    for (const road of data.roads) {
      const clear = Math.max(ROAD_SHOULDER, ROAD_FLAT_HALF, road.width * 0.5) + radius + 6
      if (distanceToPolylineCapped(road.points, road.closed, x, z, clear) < clear) return null
    }
    for (const cave of data.caves ?? []) {
      if (Math.hypot(wrapDelta(x, cave.x, size), wrapDelta(z, cave.z, size)) < cave.clearRadius + radius + 8) return null
    }
    for (const base of data.spaceBases ?? []) {
      if (shapedGround(base).some(d => Math.hypot(wrapDelta(x, d.x, size), wrapDelta(z, d.z, size)) < d.r + radius + 12)) return null
    }
    if (data.monument) {
      if (Math.hypot(wrapDelta(x, data.monument.x, size), wrapDelta(z, data.monument.z, size)) < data.monument.radius + radius + 16) return null
    }
    for (const arch of data.arches ?? []) {
      if (Math.hypot(wrapDelta(x, arch.x, size), wrapDelta(z, arch.z, size)) < arch.halfSpan + arch.pierRadius + radius + 12) return null
    }

    // Slabs inside the same cliff-wall assembly interlock cleanly (~18% overlap); distinct formations stay cleanly spaced.
    for (let i = 0; i < out.length; i++) {
      const o = out[i]
      const sameWall = assemblyId > 0 && assemblyIds[i] === assemblyId
      const minGap = sameWall
        ? (o.radius + radius) * 0.62
        : (o.radius + radius) * 1.02 + (archetype <= 1 && o.archetype <= 1 ? 16 : 10)
      if (Math.hypot(wrapDelta(x, o.x, size), wrapDelta(z, o.z, size)) < minGap) return null
    }

    const centerY = sampler.heightAndNormalAt(x, z, normal)
    if (!Number.isFinite(centerY) || centerY < minY || centerY > maxY) return null
    if (!isDryPoint(x, z, centerY)) return null
    if (normal.y < minNy || normal.y > maxNy) return null

    // Full 8-point perimeter check at the TRUE outer skirt rim (1.06x for normalized [-1..1] hero
    // cliff monoliths, 1.26x for flared procedural hillside outcrops): guarantees dry land (zero
    // water overlap with sea or any elevated inland lake) & zero exposed bottom edge even on steep flanks.
    let footMinY = centerY
    let footMaxY = centerY
    const footR = Math.max(sx, sz) * (archetype <= 1 ? 1.06 : 1.26)
    for (let k = 0; k < COMPASS.length; k++) {
      const [dx, dz] = COMPASS[k]
      const rx = x + dx * footR, rz = z + dz * footR
      const h = sampler.heightAt(rx, rz)
      if (!isDryPoint(rx, rz, h)) return null
      if (h < footMinY) footMinY = h
      if (h > footMaxY) footMaxY = h
    }

    // Reject sheer near-vertical walls where the downhill skirt could expose from below.
    const slopeSpan = footMaxY - footMinY
    if (slopeSpan > sy * 0.95) return null

    // Deeply grounded skirt: every outcrop extends down to OUTCROP_SKIRT_LOCAL_Y (-0.75), keeping the
    // bottom rim >= 0.27 * sy strictly underground at every perimeter sample while standing above trees.
    const skirtLocalY = OUTCROP_SKIRT_LOCAL_Y
    const y = Math.min(centerY, footMinY + sy * 0.48)
    const skirtBottomY = y + skirtLocalY * sy
    if (skirtBottomY > footMinY - 2.0) return null

    const exposedAboveCenter = (y + sy * 0.88) - centerY
    const exposedAboveUphill = (y + sy * 0.88) - footMaxY
    if (exposedAboveCenter < sy * 0.34 || exposedAboveUphill < -sy * 0.22) return null

    // Keep conifer trunks clear of lower/mid-slope outcrop cores while letting trees hug the outer skirt.
    if (checkTrees && centerY < treeLineCeiling + 15 && !treeClear(x, z, radius * 0.62)) return null

    const pitch = Math.max(-0.12, Math.min(0.12, normal.z * 0.14))
    const roll = Math.max(-0.12, Math.min(0.12, -normal.x * 0.14))
    const solid = ((archetype === 2 || archetype === 3) && centerY < 145 && normal.y >= 0.56)
      || (archetype <= 1 && centerY < 105 && normal.y >= 0.52)
    const topY = y + sy * 1.05

    const item: TerrainOutcropping = {
      x, y, z, sx, sy, sz, yaw, pitch, roll, radius, archetype, solid,
      footMinY, footMaxY, skirtBottomY, topY,
    }
    out.push(item)
    assemblyIds.push(assemblyId)
    return item
  }

  /**
   * Compose a contiguous interlocking 3-to-5-slab sheer granite cliff-wall assembly along the
   * massif face tangent so slabs knit into one towering 150-250 m Yosemite granite wall.
   */
  function placeWallAssembly(
    cx: number, cz: number,
    facingYaw: number,
    bits: number,
    wingPairs: 1 | 2,
    minY: number, maxY: number,
  ): number {
    const id = nextAssemblyId++
    const coreArch: OutcropArchetype = 0
    const coreSy = lerp(58, 90, unit(bits, 8))
    const coreSx = lerp(24, 36, unit(bits, 14))
    const coreSz = coreSx * lerp(0.76, 0.92, unit(bits, 20))
    const core = tryPlace(cx, cz, coreArch, coreSx, coreSy, coreSz, facingYaw, minY, maxY, 0.44, 0.88, false, id)
    if (!core) return 0

    let placed = 1
    // Wall tangent perpendicular to facing direction (facing forward = sin(yaw), cos(yaw)).
    const tx = Math.cos(facingYaw)
    const tz = -Math.sin(facingYaw)
    const fx = Math.sin(facingYaw)
    const fz = Math.cos(facingYaw)

    for (const side of [-1, 1] as const) {
      let anchor = core
      for (let w = 1; w <= wingPairs; w++) {
        const wBits = hash2(id * 17 + w, side > 0 ? 501 : 701, seed)
        const wingArch: OutcropArchetype = w === 1 ? 1 : 3
        const falloff = w === 1 ? lerp(0.74, 0.90, unit(wBits, 4)) : lerp(0.56, 0.72, unit(wBits, 4))
        const wsx = coreSx * falloff
        const wsy = coreSy * lerp(0.72, 0.92, unit(wBits, 10)) * (w === 1 ? 1 : 0.80)
        const wsz = wsx * lerp(0.76, 0.94, unit(wBits, 16))
        const stepAlong = (anchor.radius + Math.max(wsx, wsz) * 1.12) * 0.74
        const stepBack = (unit(wBits, 22) - 0.55) * 10
        const wx = anchor.x + tx * side * stepAlong - fx * stepBack
        const wz = anchor.z + tz * side * stepAlong - fz * stepBack
        const wingYaw = facingYaw + side * lerp(0.06, 0.24, unit(wBits, 26))
        const wing = tryPlace(wx, wz, wingArch, wsx, wsy, wsz, wingYaw, minY - 6, maxY, 0.44, 0.90, false, id)
        if (!wing) break
        anchor = wing
        placed++
      }
    }
    return placed
  }

  // --- Band A: Contiguous opening-view Yosemite cliff-wall assemblies across the lake ---
  // Compose interlocking 3-to-5-slab sheer walls along left, center, and right far-shore massifs.
  const wallAngles = [-0.66, -0.34, -0.06, 0.26, 0.58, -0.82, 0.78]
  const wallMinY = multiLake ? (primaryLake?.elevation ?? 10) + 18 : 32
  const wallMinNy = multiLake ? 0.36 : 0.44
  const wallMaxNy = multiLake ? 0.90 : 0.86
  let bandACount = 0
  for (let i = 0; i < wallAngles.length && bandACount < 22; i++) {
    const bits = hash2(i, 101, seed)
    const ang = wallAngles[i] + (unit(bits, 0) - 0.5) * 0.06
    const ca = Math.cos(ang), sa = Math.sin(ang)
    const rx = viewDirX * ca + viewRightX * sa
    const rz = viewDirZ * ca + viewRightZ * sa
    const startD = (multiLake ? 190 : 250) + unit(bits, 6) * 65
    for (let dist = startD; dist <= 860; dist += 24) {
      const px = viewEye.x + rx * dist
      const pz = viewEye.z + rz * dist
      const h = sampler.heightAndNormalAt(px, pz, normal)
      if (h < wallMinY || h > top * 0.72 || normal.y < wallMinNy || normal.y > wallMaxNy) continue
      const yaw = Math.atan2(-rx, -rz) + (unit(bits, 22) - 0.5) * 0.32
      const wingPairs: 1 | 2 = i < 3 ? 2 : 1
      const added = placeWallAssembly(px, pz, yaw, bits, wingPairs, wallMinY - 4, top * 0.74)
      if (added > 0) {
        bandACount += added
        break
      }
    }
  }
  // On multi-lake worlds, also frame steep mountain backdrops behind secondary distributed lakes/tarns.
  if (multiLake && freshwaterLakes.length > 1) {
    let secAdded = 0
    for (let li = 0; li < freshwaterLakes.length && secAdded < 14; li++) {
      const fl = freshwaterLakes[li]
      if (fl.primary || fl.radius < 45) continue
      for (let a = 0; a < 8 && secAdded < 14; a++) {
        const bits = hash2(li * 19 + a, 211, seed)
        const ang = (a / 8) * TAU + (unit(bits, 0) - 0.5) * 0.35
        const rx = Math.cos(ang), rz = Math.sin(ang)
        for (let dist = fl.radius + 55; dist <= fl.radius + 260; dist += 28) {
          const px = fl.x + rx * dist
          const pz = fl.z + rz * dist
          const h = sampler.heightAndNormalAt(px, pz, normal)
          if (h < fl.elevation + 20 || h > top * 0.74 || normal.y < 0.36 || normal.y > 0.90) continue
          const yaw = Math.atan2(-rx, -rz)
          const added = placeWallAssembly(px, pz, yaw, bits, 1, fl.elevation + 14, top * 0.74)
          if (added > 0) { secAdded += added; break }
        }
      }
    }
  }

  yield
  // --- Band B: Near-valley framing hillside shelves & treeline bastions around the opening lake ---
  const nearTarget = Math.min(OUTCROP_MAX_INSTANCES, out.length + 14)
  const nearMinY = multiLake ? (primaryLake?.elevation ?? 10) + 4.5 : 6.0
  for (let i = 0; i < 42 && out.length < nearTarget; i++) {
    const bits = hash2(i, 404, seed)
    const ang = Math.atan2(viewDirZ, viewDirX) + (unit(bits, 0) - 0.5) * 2.5
    const dist = lerp(88, 360, unit(bits, 6))
    const baseX = lakeC.x + Math.cos(ang) * dist
    const baseZ = lakeC.z + Math.sin(ang) * dist
    const sx = lerp(10.5, 18.0, unit(bits, 11))
    const sy = lerp(7.5, 13.5, unit(bits, 16))
    const sz = sx * lerp(0.58, 0.85, unit(bits, 21))
    const yaw = Math.atan2(lakeC.x - baseX, lakeC.z - baseZ) + (unit(bits, 2) - 0.5) * 1.1
    for (let s = 0; s < 7; s++) {
      const rOff = s === 0 ? 0 : 7 + s * 3.5
      const aOff = s * 2.39996 + unit(bits, 14) * TAU
      if (tryPlace(baseX + Math.cos(aOff) * rOff, baseZ + Math.sin(aOff) * rOff, 2, sx, sy, sz, yaw, nearMinY, Math.max(82, nearMinY + 75), 0.54, 0.94, true)) break
    }
  }

  yield
  // --- Band C: Full-planet 2,048 x 2,048 m stratified spherical coverage ---
  // Covers ALL 4 quadrants, the closed backdrop chain, cross range, far-side massifs, ridgelines,
  // forested flanks, and the exact antipode (~1,024-1,448 m from lake.centre).
  const gridN = 14
  const cellSpan = size / gridN
  const cells: { gx: number; gz: number; key: number }[] = []
  for (let gz = 0; gz < gridN; gz++) {
    for (let gx = 0; gx < gridN; gx++) {
      cells.push({ gx, gz, key: hash2(gx + 17, gz + 53, seed + 911) })
    }
  }
  cells.sort((a, b) => a.key - b.key)

  let farWallAssemblies = 0
  for (let pass = 0; pass < 3 && out.length < OUTCROP_MAX_INSTANCES; pass++) {
    const passLimit = pass === 0 ? Math.min(OUTCROP_MAX_INSTANCES, 132) : OUTCROP_MAX_INSTANCES
    for (let ci = 0; ci < cells.length && out.length < passLimit; ci++) {
      if ((ci & 31) === 31) yield
      const { gx, gz } = cells[ci]
      const x0 = -half + gx * cellSpan
      const z0 = -half + gz * cellSpan

      for (let probe = 0; probe < 12; probe++) {
        const bits = hash2(ci * 13 + probe, pass * 71 + 303, seed)
        const px = x0 + (0.12 + 0.76 * unit(bits, 0)) * cellSpan
        const pz = z0 + (0.12 + 0.76 * unit(bits, 10)) * cellSpan
        const h = sampler.heightAndNormalAt(px, pz, normal)
        if (!Number.isFinite(h) || h < 6.0 || h > top * 0.74) continue

        const slopeLen = Math.hypot(normal.x, normal.z)
        const downhillYaw = slopeLen > 0.06
          ? Math.atan2(normal.x, normal.z)
          : unit(bits, 20) * TAU
        const yaw = downhillYaw + (unit(bits, 22) - 0.5) * 0.8

        const roll = unit(bits, 4)
        let placed = false
        const towerMaxY = multiLake ? 165 : 135
        const shelfMaxY = multiLake ? 115 : 88
        if (h >= 38 && normal.y >= (multiLake ? 0.36 : 0.44) && normal.y <= (multiLake ? 0.90 : 0.88) && (!multiLake || roll >= 0.36 || h > shelfMaxY)) {
          // Compose interlocking 3-slab sheer cliff assemblies on major far-side massifs, plus bold monoliths.
          if (pass === 0 && farWallAssemblies < 10 && roll < 0.34 && out.length <= OUTCROP_MAX_INSTANCES - 3) {
            if (placeWallAssembly(px, pz, yaw, bits, 1, 34, top * 0.74) > 0) {
              farWallAssemblies++
              placed = true
            }
          }
          if (!placed) {
            const arch: OutcropArchetype = roll < 0.52 ? 0 : 1
            const sy = arch === 0 ? lerp(32, 58, unit(bits, 8)) : lerp(26, 48, unit(bits, 8))
            const sx = arch === 0 ? lerp(17, 27, unit(bits, 14)) : lerp(17, 26, unit(bits, 14))
            const sz = sx * lerp(0.76, 1.04, unit(bits, 18))
            placed = Boolean(tryPlace(px, pz, arch, sx, sy, sz, yaw, 34, top * 0.74, multiLake ? 0.38 : 0.46, multiLake ? 0.90 : 0.88, false))
          }
        } else if (h >= 16 && h <= towerMaxY && normal.y >= 0.50 && normal.y <= 0.92 && roll < 0.55) {
          // Mid-elevation treeline shoulders: craggy cliff towers & talus bastions (solid when drivable).
          const sx = lerp(13.5, 22.5, unit(bits, 8))
          const sy = lerp(15.0, 26.0, unit(bits, 14))
          const sz = sx * lerp(0.62, 0.90, unit(bits, 18))
          placed = Boolean(tryPlace(px, pz, 3, sx, sy, sz, yaw, 15, towerMaxY, 0.50, 0.92, true))
        } else if (h >= 6.0 && h <= shelfMaxY && normal.y >= 0.56 && normal.y <= 0.96) {
          // Lower-to-mid forested hillsides & valley slopes: drivable hogback granite shelves.
          const sx = lerp(10.0, 17.5, unit(bits, 8))
          const sy = lerp(7.5, 13.0, unit(bits, 14))
          const sz = sx * lerp(0.58, 0.85, unit(bits, 18))
          placed = Boolean(tryPlace(px, pz, 2, sx, sy, sz, yaw, 6.0, shelfMaxY, 0.56, 0.96, true))
        }
        if (placed) break
      }
    }
  }

  return out
}

/** Alpine revision >= 1 granite cliff-wall & outcropping recipe for `TerrainOutcroppings`. */
export const ALPINE_OUTCROP_RECIPE: OutcropRecipe = {
  id: 'alpine-granite',
  buttresses: 'bands',
  groupName: 'alpine-granite-outcroppings',
  meshPrefix: 'alpine-outcrop',
  matches: (data: TerrainData) => hasGlacialLandform(data),
  plant: plantingSteps,
  buildGeometry: lod => buildButtress(lod),
  buildVariantGeometry: lod => buildKnob(lod),
  createMaterial: createGranite,
}

/** Registered biome outcropping recipes; future biomes append here without changing core engine code. */
export const DEFAULT_OUTCROP_RECIPES: readonly OutcropRecipe[] = [
  ALPINE_OUTCROP_RECIPE, MARS_OUTCROP_RECIPE,
]
