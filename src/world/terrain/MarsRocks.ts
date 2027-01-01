/**
 * Sharp fractured dark basaltic float rocks and crater boulder fields on Mars (issue 486).
 *
 * 100% procedural instanced geometry and TSL material:
 *  - Two instanced rock kinds, a fractured basalt slab and a wind-cut ventifact, in two shapes
 *    each (`marsRockForms.ts`), dressed as one stone (`marsRockSurface.ts`).
 *  - Discrete fine/coarse spatial LOD blocks (`64 m` cells, `60 m` fine / `260 m` far cutoff),
 *    `freezeMatrix`, `markStaticCurveTree`, `applyCurve`, `skipInNormalsPrePass`, zero bitmaps,
 *    zero `DynamicDrawUsage`, and covered `precompileMeshes()` for zero late shader builds.
 *  - Solid Rapier static colliders and bot obstacle entries for large boulders (`solid === true`),
 *    strictly cleared when `terrain.marsRealism === 0` or on non-Mars worlds.
 */
import { clearsWater } from './rockWater'
import * as THREE from 'three/webgpu'
import RAPIER from '@dimforge/rapier3d-compat'
import { effectiveSubsystemCeiling } from '../../core/captureLimits'
import type { System } from '../../core/Game'
import { nearestImage, wrapDelta } from '../../../shared/wrap'
import { resolvedQualityProfile } from '../../core/quality'
import { retire } from '../../core/retire'
import { params } from '../../../shared/params'
import { terrainMarsRealism } from '../../../shared/previewParams'
import { applyCurve, curveFactor, curveOffset, markStaticCurveTree } from '../curve'
import { freezeMatrix } from '../staticMatrix'
import { useAdaptiveRoughEnvironment } from './vegBlend'
import { type MarsRock, MARS_ROCK_MAX_COUNT, MARS_ROCK_MAX_SOLID, plantMarsRocks } from './marsRockLayout'
import { marsRockPicks, pairForms } from './marsRockForms'
import { buildWindRock } from './marsRockShapes'
import { dressWindRock, marsRockGround, packRockIce } from './marsRockSurface'
import { terrainBlendWidth } from './material'
import type { HeightSampler } from './sampler'
import type { TerrainStaticObstacle } from '../Terrain'
import { nearCavern } from './caves/cavernLayout'
import { forestOccupancy } from './forest'
import type { TerrainData } from './generate'
import { sameValue, type GroundTiles } from './groundTiles'
import { snowKey } from './snowKey'
import { asLaid, laidOnce, madeGround, settled } from './madeGround'
import { hash2, lerp, subSeed } from './noise'
import { weatheredGranite } from './graniteBoulders/weathered'
import { graniteMaterial } from './graniteBoulders/surface'
import { graniteCollider, graniteSurface } from './graniteBoulders/collision'
import { alpineRevision } from './settings'
import { distanceToPolylineCapped } from './raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from './roadConstants'
import { SceneryOccupancy, structuralOccupancy } from './sceneryOccupancy'
import { sierraBasinFrame } from './glacialBasinFrame'
import { recordSierraErraticContacts } from './sceneryFootprints'
import { sierraPad, sierraWorldPoint } from './forestLayout'
import { ShoreBoulders, type GraniteInstance } from './ShoreBoulders'
import { arrivalLaneClears, shoreBoulderSteps, type ShoreBoulder } from './shoreBoulderLayout'
import { drain, type SliceStep } from '../../core/sliced'
import { hasBasaltRegolith, hasGlacialBasin } from './worldTraits'
import type { Fragment } from '../riftTraffic/talus'

const ROCK_BLOCK = 64
const INV_ROCK_BLOCK = 1 / ROCK_BLOCK
const ROCK_NEAR = 60
const ROCK_FAR = 260
const ROCK_NEAR_SQ = ROCK_NEAR * ROCK_NEAR
const ROCK_FAR_SQ = ROCK_FAR * ROCK_FAR

interface RockBatch {
  bx: number
  bz: number
  variant: 0 | 1
  indices: number[]
  low: number
  high: number
}

/** Append fragments only to a matching draw that already encloses them.
 * Preserve the original instance order, shape picks and culling spheres. */
export function rockBatches(original: MarsRock[], fallen: readonly Fragment[] = []) {
  const rocks = fallen.length ? original.slice() : original
  const blocks = new Map<number, RockBatch[]>()
  const key = (x: number, z: number) => (x + 32768) * 65536 + (z + 32768)
  let solids = 0
  for (let i = 0; i < original.length; i++) {
    const r = original[i], variant = r.variant
    const bx = Math.floor(r.x * INV_ROCK_BLOCK), bz = Math.floor(r.z * INV_ROCK_BLOCK)
    const k = key(bx, bz)
    let block = blocks.get(k)
    if (!block) { block = []; blocks.set(k, block) }
    const batch: RockBatch = block[variant] ??= { bx, bz, variant, indices: [], low: Infinity, high: -Infinity }
    batch.indices.push(i)
    batch.low = Math.min(batch.low, r.y)
    batch.high = Math.max(batch.high, r.y + r.sy)
    if (r.solid) solids++
  }
  // Never leave isolated pebbles where a whole fan could not be drawn.
  const fan: { rock: Fragment; batch: RockBatch }[] = []
  let solidInFan = 0
  for (let i = 0; i <= fallen.length; i++) {
    const r = fallen[i]
    if (!r || r.fan !== fallen[i - 1]?.fan) {
      if (fan.length >= 5) {
        for (const { rock, batch } of fan) {
          batch.indices.push(rocks.length)
          rocks.push(rock)
        }
        solids += solidInFan
      }
      fan.length = 0
      solidInFan = 0
    }
    if (!r || rocks.length + fan.length >= MARS_ROCK_MAX_COUNT) continue
    if (r.solid && solids + solidInFan >= MARS_ROCK_MAX_SOLID) continue
    const x = Math.floor(r.x * INV_ROCK_BLOCK), z = Math.floor(r.z * INV_ROCK_BLOCK)
    let best: RockBatch | undefined, nearest = Infinity
    for (let bx = x - 1; bx <= x + 1; bx++) for (let bz = z - 1; bz <= z + 1; bz++) {
      const batch = blocks.get(key(bx, bz))?.[r.variant]
      if (!batch) continue
      const dx = r.x - (bx + 0.5) * ROCK_BLOCK, dz = r.z - (bz + 0.5) * ROCK_BLOCK
      const d = Math.hypot(dx, dz, r.y - (batch.high + batch.low) / 2)
      if (d < nearest && d + Math.hypot(r.sx, r.sy, r.sz) <= batchRadius(batch)) {
        nearest = d
        best = batch
      }
    }
    if (!best) continue
    fan.push({ rock: r, batch: best })
    if (r.solid) solidInFan++
  }
  return { rocks, blocks }
}

function batchRadius({ low, high }: RockBatch) {
  return Math.hypot(ROCK_BLOCK * 0.78, (high - low) * 0.5 + 3)
}

/** `g` with one block's ground beside it: the vertices and the index stay shared. */
function grounded(g: THREE.BufferGeometry, ground: THREE.InstancedBufferAttribute, bend: THREE.InstancedBufferAttribute): THREE.BufferGeometry {
  const own = new THREE.BufferGeometry().setIndex(g.index)
  for (const [name, a] of Object.entries(g.attributes)) own.setAttribute(name, a)
  own.boundingSphere = g.boundingSphere
  return own.setAttribute('marsGround', ground).setAttribute('marsBend', bend)
}

const STREAM_ACTIVATE_R = 160
const STREAM_PRUNE_R = 200
const STREAM_STEP = 6
const MOVER_ACTIVATE_R = 90
const MOVER_PRUNE_R = 120
const MOVER_POLL_TICKS = 15

interface RockBlock {
  group: THREE.Group
  fine: THREE.InstancedMesh[]
  coarse: THREE.InstancedMesh[]
  x: number
  z: number
}

interface PlacedRockCollider {
  collider: RAPIER.Collider
  x: number
  y: number
  z: number
  wx: number
  wz: number
}

interface SolidRockSpec {
  x: number
  y: number
  z: number
  qx: number
  qy: number
  qz: number
  qw: number
  shape: THREE.BufferGeometry
  scale: MarsRock
  collider: RAPIER.Collider | null
  wx: number
  wz: number
}

export const GLACIAL_ERRATIC_CAP = 74
export const GLACIAL_SOLID_ERRATIC_CAP = 32
export const GLACIAL_ERRATIC_REACH = 1.07
const ERRATIC_TAU = Math.PI * 2
const ERRATIC_GOLDEN_ANGLE = 2.39996323
const ERRATIC_D = Math.SQRT1_2
const ERRATIC_COMPASS = [[1, 0], [ERRATIC_D, ERRATIC_D], [0, 1], [-ERRATIC_D, ERRATIC_D], [-1, 0], [-ERRATIC_D, -ERRATIC_D], [0, -1], [ERRATIC_D, -ERRATIC_D]] as const
const erraticUnit = (hash: number, shift: number) => ((hash >>> shift) & 1023) / 1023
const ERRATIC_INLET_SHELVES = [
  { yaw: -0.94, fractureYaw: 0.72, lead: [[-22, -25], [-21, -29], [-22, -33], [-24, -36]],
    front: [[-23, -13], [-25, -11], [-21, -15], [-27, -15], [-23, -17]], backup: [-22, -20, -30, -31] },
  { yaw: 1.04, fractureYaw: -0.78, lead: [[20.5, -19], [21.5, -23], [22.5, -27], [24, -29]],
    front: [[23, -10], [25, -11], [21, -11], [26, -14], [24, -7]], backup: [23, -18, 33, -30] },
] as const
const ERRATIC_INLET_STEPS = [[0, 0], ...ERRATIC_COMPASS] as const
type ErraticInletSeat = { yaw: number; kind: 'wet-lead' | 'dry-face' }

export const glacialErraticClearsArrival = arrivalLaneClears

/** A glacial basin's erratic boulders, on its ground as it now is (madeGround.ts). */
export function plantGlacialErratics(data: TerrainData, now: HeightSampler): MarsRock[] {
  return settled(now, 'erratics', laidOnce(now, 'erratics', () => layGlacialErratics(data.made ?? data, madeGround(now))), ROAD_FLAT_HALF + 3.2)
}

/** Deterministic glacial erratic boulder placement for glacial basins, after forest & structures. */
function layGlacialErratics(data: TerrainData, sampler: HeightSampler): MarsRock[] {
  if (!hasGlacialBasin(data)) return []
  const seed = subSeed(data.seed, 762), out: MarsRock[] = []
  const size = data.size, half = size / 2
  const frame = sierraBasinFrame(data)
  const at = (x: number, z: number) => sierraWorldPoint(x, z, frame)
  const across = frame.dirToWorld({ x: 1, z: 0 })
  const turn = Math.atan2(-across.z, across.x)
  const PAD = sierraPad(frame)
  const spawns = data.layout.spawns.filter(p => Math.hypot(p.x - PAD.x, p.z - PAD.z) > 1)
  const structures = structuralOccupancy({ ...data, layout: { ...data.layout, spawns } })
  const forest = forestOccupancy(data), occupied = new SceneryOccupancy(size)
  const normal = { x: 0, y: 1, z: 0 }
  let solids = 0

  function tryRock(x: number, z: number, sx: number, sy: number, sz: number, bits: number, shore: boolean, seat?: ErraticInletSeat): MarsRock | undefined {
    if (out.length === GLACIAL_ERRATIC_CAP) return
    const radius = GLACIAL_ERRATIC_REACH * Math.max(sx, sz)
    if (Math.abs(x) + radius > half - data.cell || Math.abs(z) + radius > half - data.cell) return
    if (!arrivalLaneClears(x, z, radius, frame) || forest.overlaps(x, z, radius, 1.55)
      || occupied.overlaps(x, z, radius, 0.68) || structures.overlaps(x, z, radius, 2)) return
    if (nearCavern(data, x, z, radius + 16)) return
    for (const cave of data.caves ?? []) {
      if (Math.hypot(wrapDelta(x, cave.x, size), wrapDelta(z, cave.z, size)) < cave.clearRadius + radius + 2) return
    }
    for (const base of data.spaceBases ?? []) {
      if (Math.hypot(wrapDelta(x, base.x, size), wrapDelta(z, base.z, size)) < Math.max(base.footprintRadius, base.gradeRadius ?? 0) + radius + 5) return
    }
    for (const road of data.roads) {
      const clear = Math.max(ROAD_SHOULDER, ROAD_FLAT_HALF, road.width * 0.5) + radius + 3.2
      if (distanceToPolylineCapped(road.points, road.closed, x, z, clear) < clear) return
    }
    if (!clearsWater(data, x, z, radius)) return

    const ground = sampler.heightAndNormalAt(x, z, normal)
    const dryFace = seat?.kind === 'dry-face'
    if (!Number.isFinite(ground) || ground < (dryFace ? 0.46 : shore ? 0.18 : 1.2) || normal.y < (shore ? 0.76 : 0.72)) return
    if (shore && ground > 4.7) return
    const yaw = seat?.yaw ?? erraticUnit(bits, 0) * ERRATIC_TAU
    const cosine = seat ? Math.cos(yaw) : 0
    const sine = seat ? Math.sin(yaw) : 0
    let footMinY = ground, footMaxY = ground, wetBank = false, wettedFootprint = false
    for (const [dx, dz] of ERRATIC_COMPASS) {
      const foot = sampler.heightAt(x + dx * radius * 0.68, z + dz * radius * 0.68)
      const outer = sampler.heightAt(x + dx * (radius + 5), z + dz * (radius + 5))
      if (!Number.isFinite(foot) || !Number.isFinite(outer)) return
      footMinY = Math.min(footMinY, foot)
      footMaxY = Math.max(footMaxY, foot)
      if (outer < -0.16) wetBank = true
      if (seat && (dryFace || !wettedFootprint)) {
        const rim = dryFace ? GLACIAL_ERRATIC_REACH : 0.84
        const localX = dx * sx * rim, localZ = dz * sz * rim
        const bank = sampler.heightAt(x + localX * cosine + localZ * sine, z - localX * sine + localZ * cosine)
        if (dryFace && !(bank >= 0.22)) return
        if (dryFace) {
          footMinY = Math.min(footMinY, bank)
          footMaxY = Math.max(footMaxY, bank)
        }
        wettedFootprint = bank < -0.06
      }
    }
    if ((shore && !wetBank) || (dryFace && footMinY < 0.22)) return
    const y = Math.min(ground - sy * 0.15, footMinY + sy * 0.40 - 0.055)
    if (seat?.kind === 'wet-lead' && (!wettedFootprint || y - sy * 0.55 >= 0)) return
    const exposed = y + sy * 0.72 - footMaxY
    if (exposed < sy * 0.24 || (!shore && footMinY < 0.30)) return
    if (dryFace) {
      const front = sz * GLACIAL_ERRATIC_REACH + 0.65
      const end = sx * GLACIAL_ERRATIC_REACH + 0.65
      const faceY = y + sy * 0.43 - 0.08
      if (!(sampler.heightAt(x + sine * front, z + cosine * front) < faceY)) return
      const endX = cosine * end, endZ = -sine * end
      const lowerEnd = Math.min(sampler.heightAt(x + endX, z + endZ), sampler.heightAt(x - endX, z - endZ))
      if (!(lowerEnd < faceY)) return
    }
    const needsContact = radius >= 1.55 && exposed > 0.40
    if (needsContact && solids >= GLACIAL_SOLID_ERRATIC_CAP) return
    const rock: MarsRock = { x, y, z, sx, sy, sz, yaw, pitch: 0, roll: 0,
      radius, variant: (bits & 2) === 0 ? 0 : 1, solid: needsContact, footMinY }
    occupied.register({ x, z, radius, clearance: 0, category: 'erratic' })
    out.push(rock)
    if (needsContact) solids++
    return rock
  }

  function cluster(x: number, z: number, key: number, shore: boolean, inlet = false): boolean {
    if (out.length >= GLACIAL_ERRATIC_CAP || solids >= GLACIAL_SOLID_ERRATIC_CAP) return false
    const form = hash2(key, 61, seed)
    const sx = inlet ? lerp(1.60, 2.50, erraticUnit(form, 4)) : lerp(2.70, 4.45, erraticUnit(form, 4))
    const sy = inlet ? lerp(1.05, 1.75, erraticUnit(form, 14)) : lerp(1.72, 3.10, erraticUnit(form, 14))
    const sz = sx * lerp(inlet ? 0.56 : 0.68, inlet ? 0.79 : 0.98, erraticUnit(form, 21))
    const phase = ERRATIC_TAU * erraticUnit(form, 0)
    let primary: MarsRock | undefined
    for (let i = 0; i < 31 && !primary; i++) {
      const distance = Math.sqrt(i) * (inlet ? 1.58 : shore ? 2.25 : 3.4), a = phase + i * ERRATIC_GOLDEN_ANGLE
      primary = tryRock(x + Math.cos(a) * distance, z + Math.sin(a) * distance, sx, sy, sz, form, shore)
    }
    if (!primary) return false
    const companions = shore && !inlet ? 2 : 3
    let planted = 0
    for (let i = 0; i < 16 && planted < companions; i++) {
      const bits = hash2(key, i, seed + 42)
      const sizeVal = lerp(inlet ? 0.86 : 0.68, inlet ? 1.46 : 1.68, erraticUnit(bits, 7))
      const a = phase + ERRATIC_GOLDEN_ANGLE * i
      const distance = primary.radius + sizeVal * GLACIAL_ERRATIC_REACH
        + lerp(inlet ? 0.62 : 0.75, inlet ? 1.55 : 2.6, erraticUnit(bits, 16))
      if (tryRock(primary.x + Math.cos(a) * distance, primary.z + Math.sin(a) * distance,
        sizeVal, sizeVal * lerp(0.56, 0.76, erraticUnit(bits, 19)), sizeVal * 0.83, bits, shore)) planted++
    }
    return true
  }

  for (const [side, shelf] of ERRATIC_INLET_SHELVES.entries()) {
    const inletStart = out.length
    const bits = hash2(side, 61, seed)
    const wetSeat: ErraticInletSeat = { yaw: shelf.yaw + turn + (erraticUnit(bits, 7) - 0.5) * 0.24, kind: 'wet-lead' }
    const drySeat: ErraticInletSeat = { yaw: shelf.fractureYaw + turn + (erraticUnit(bits, 17) - 0.5) * 0.36, kind: 'dry-face' }
    let lead: MarsRock | undefined
    for (const [bx, bz] of shelf.lead) {
      const { x, z } = at(bx, bz)
      for (const [dx, dz] of ERRATIC_INLET_STEPS) {
        lead = tryRock(x + dx, z + dz, 3.0, 2.55, 1.84, bits, true, wetSeat)
          ?? tryRock(x + dx, z + dz, 2.58, 2.10, 1.66, bits, true, wetSeat)
        if (lead) break
      }
      if (lead) break
    }
    if (lead) {
      let companions = 0
      for (let i = 0; i < ERRATIC_COMPASS.length && companions < 2; i++) {
        const [dx, dz] = ERRATIC_COMPASS[(i + (side ? 2 : 6)) % ERRATIC_COMPASS.length]
        const fragment = hash2(side, i, seed + 42)
        const sx = lerp(1.10, 1.57, erraticUnit(fragment, 7))
        const gap = lead.radius + sx * GLACIAL_ERRATIC_REACH + 0.70
        if (tryRock(lead.x + dx * gap, lead.z + dz * gap, sx, sx * 0.68, sx * 0.79, fragment, true)) companions++
      }
    } else {
      const [x, z, fallbackX, fallbackZ] = shelf.backup
      const first = at(x, z), fallback = at(fallbackX, fallbackZ)
      if (!cluster(first.x, first.z, side, true, true)) cluster(fallback.x, fallback.z, side + 3, true, true)
    }
    if (out.length - inletStart >= 4) continue
    let face: MarsRock | undefined
    for (const [sx, sy, sz] of [[3.25, 2.52, 1.52], [2.65, 2.10, 1.31]]) {
      for (const [bx, bz] of shelf.front) {
        const { x, z } = at(bx, bz)
        for (const [dx, dz] of ERRATIC_INLET_STEPS) {
          face = tryRock(x + dx, z + dz, sx, sy, sz, bits | 2, true, drySeat)
          if (face) break
        }
        if (face) break
      }
      if (face) break
    }
  }
  const isletSeat = at(-41, -293)
  cluster(isletSeat.x, isletSeat.z, 2, true)
  for (const side of [-1, 1]) {
    for (const [i, station] of [-47, -94, -151, -218, -275, -326].entries()) {
      const key = 10 + i * 2 + (side > 0 ? 1 : 0)
      const z = station + lerp(-9, 9, erraticUnit(hash2(key, 7, seed), 5))
      let searchedShelf = false
      for (let x = 172; x > 20; x -= 3) {
        const probe = at(side * x, z)
        const y = sampler.heightAt(probe.x, probe.z)
        if (y >= 0.38 || (searchedShelf && y >= 0)) continue
        const seat = at(side * (x + 3.5), z)
        if (cluster(seat.x, seat.z, key, true) || y < 0) break
        searchedShelf = true
      }
    }
  }
  const moraine = [[-47, -18], [54, -28], [-64, 66], [62, 58], [-157, -112], [164, -103],
    [-198, -265], [192, -250], [-78, -382], [84, -388], [-210, 88], [210, 104]] as const
  for (const [i, [x, z]] of moraine.entries()) { const w = at(x, z); cluster(w.x, w.z, 50 + i, false) }
  // The distributed-lake world has no single moraine. Look for isolated
  // pasture seats beyond the arrival basin using the same exclusion tests.
  if (alpineRevision(data.settings) >= 2) {
    for (let i = 0; i < 128 && solids < GLACIAL_SOLID_ERRATIC_CAP; i++) {
      const bits = hash2(i, 807, seed)
      const x = size * (erraticUnit(bits, 0) - 0.5)
      const z = size * (erraticUnit(bits, 11) - 0.5)
      const y = sampler.heightAndNormalAt(x, z, normal)
      if (normal.y < 0.94 || y < 6 || y > 95) continue
      const sx = lerp(2.8, 4.7, erraticUnit(bits, 21))
      tryRock(x, z, sx, sx * 0.79, sx * 0.71, bits | 2, false)
    }
  }
  recordSierraErraticContacts(data, out)
  return out
}

export function buildGlacialErraticGeometry(variant: 0 | 1, detail: 0 | 1 | 3): THREE.BufferGeometry {
  return weatheredGranite(variant === 0 ? 4 : 5, detail)
}

export function createGlacialErraticMaterial(): THREE.MeshStandardNodeMaterial {
  return graniteMaterial(false)
}

/** Biome recipe for scattered terrain rocks & erratics inside `MarsRocks`. */
export interface TerrainRockRecipe {
  readonly id: string
  readonly groupName: string
  readonly reactToMarsRealism: boolean
  matches(data: Pick<TerrainData, 'settings'>): boolean
  plant(data: TerrainData, sampler: HeightSampler): MarsRock[]
}

export const GLACIAL_ERRATIC_ROCK_RECIPE: TerrainRockRecipe = {
  id: 'glacial-erratics',
  groupName: 'glacial-erratics',
  reactToMarsRealism: false,
  matches: (data) => hasGlacialBasin(data),
  plant: plantGlacialErratics,
}

export const MARS_BASALT_ROCK_RECIPE: TerrainRockRecipe = {
  id: 'mars-basalt',
  groupName: 'mars-basalt-rocks',
  reactToMarsRealism: true,
  matches: (data) => hasBasaltRegolith(data, terrainMarsRealism.value),
  plant: plantMarsRocks,
}

export const DEFAULT_ROCK_RECIPES: readonly TerrainRockRecipe[] = [
  GLACIAL_ERRATIC_ROCK_RECIPE,
  MARS_BASALT_ROCK_RECIPE,
]

export class MarsRocks implements System {
  readonly group = new THREE.Group()
  /** Both shapes of each kind as drawn up close, which is also how they collide. */
  private readonly solidGeos: [THREE.BufferGeometry, THREE.BufferGeometry][]
  private readonly fineGeos: [THREE.BufferGeometry, THREE.BufferGeometry]
  private readonly coarseGeos: [THREE.BufferGeometry, THREE.BufferGeometry]
  private readonly material: THREE.MeshStandardNodeMaterial
  private blocks: RockBlock[] = []
  /** Wet-shoreline boulders & cobbles (driven by `DEFAULT_SHORE_BOULDER_RECIPES`, issue 762). */
  shoreBoulders?: ShoreBoulders
  private colliders: PlacedRockCollider[] = []
  private solidSpecs: SolidRockSpec[] = []
  private solidObstaclesList: TerrainStaticObstacle[] = []
  private size = 0
  private drawDistSq = ROCK_FAR_SQ
  private lastCamX = NaN
  private lastCamZ = NaN
  private syncX = NaN
  private syncZ = NaN
  private moverSyncTick = 0
  private lastMoverCount = 0
  private moverCoords = new Float64Array(0)
  private readonly syncPos = { x: 0, y: 0, z: 0 }
  private readonly rotEuler = new THREE.Euler()
  private readonly rotQuat = new THREE.Quaternion()
  private readonly unsubscribe: () => void
  private lastActive = false
  private disposed = false
  /** Total Mars rocks planted for the current world (0 on non-Mars or when preview is off). */
  planted = 0
  /** What stands, as laid out: compared before a reshape rebuilds any of it. */
  private laid: { rocks: readonly MarsRock[]; stones: readonly GraniteInstance[]; recipe: string | undefined; snow: string } | null = null
  /** Total solid physics boulders active for the current world. */
  solidPlanted = 0

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera: THREE.Camera,
    private readonly streamColliders = false,
    /** The caller runs `rebuildSteps()` itself, a piece at a time. */
    deferBuild = false,
    /** Whether the ground's snow is drawn with half-float noise, so the ice on a rock matches it. */
    private readonly snowF16: () => boolean = () => false,
    private readonly cullBlocks: () => boolean = () => false,
  ) {
    this.group.name = 'mars-basalt-rocks'
    freezeMatrix(this.group)
    this.scene.add(this.group)

    const forms = (v: 0 | 1, detail: 1 | 3): [THREE.BufferGeometry, THREE.BufferGeometry] => [buildWindRock(v, detail, 1), buildWindRock(v, detail, 2)]
    this.solidGeos = [forms(0, 3), forms(1, 3)]
    this.fineGeos = [pairForms(...this.solidGeos[0]), pairForms(...this.solidGeos[1])]
    this.coarseGeos = [pairForms(...forms(0, 1)), pairForms(...forms(1, 1))]
    this.material = this.createMaterial()

    if (!deferBuild) this.rebuild()
    this.unsubscribe = params.onChange((id) => {
      if (id === terrainMarsRealism.def.id && !hasGlacialBasin(this.sampler.data)) this.rebuild()
    })
  }

  private createMaterial(): THREE.MeshStandardNodeMaterial {
    const mat = new THREE.MeshStandardNodeMaterial()
    mat.name = 'Mars basalt float rocks'
    if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'fx'
    useAdaptiveRoughEnvironment(mat, 0.84)
    dressWindRock(mat)
    applyCurve(mat)
    return mat
  }

  /** The original obstacle discs before a player moved the ground beneath them. */
  *originalObstacles() {
    if (!this.laid) return
    for (const rock of asLaid(this.laid.rocks)) if (rock.solid) yield { x: rock.x, z: rock.z, radius: rock.radius + .45 }
    for (const stone of asLaid(this.laid.stones)) if (stone.solid) yield { x: stone.x, z: stone.z, radius: stone.radius + .3 }
  }

  /** Whether any rock reaches into a disc, the small ones a wheel rolls over too; `asMade`: before a player moved the ground. */
  drawnOver(x: number, z: number, radius: number, asMade = false): boolean {
    const { laid } = this
    if (!laid) return false
    for (const list of [laid.rocks, laid.stones] as readonly (readonly { x: number; z: number; radius: number }[])[]) for (const rock of asMade ? asLaid(list) : list) {
      if ((rock.x - x) ** 2 + (rock.z - z) ** 2 < (rock.radius + radius) ** 2) return true
    }
    return false
  }

  /** Large solid rocks for bot navigation and obstacle avoidance. */
  obstacles(): readonly TerrainStaticObstacle[] {
    return this.solidObstaclesList
  }

  /** Whether the current world uses the rock scatter. */
  get active(): boolean {
    return this.lastActive
  }

  setDrawDistance(distance: number): void {
    const far = Math.min(effectiveSubsystemCeiling(ROCK_FAR), Math.max(ROCK_NEAR + 20, distance))
    this.drawDistSq = far * far
    this.lastCamX = NaN
    this.shoreBoulders?.setDrawDistance(far)
  }

  /** `changed`: where a reshape moved the ground (null: another world). The same rocks on ground that did not move stay (#542). */
  rebuild(changed: GroundTiles | null = null): void {
    drain(this.rebuildSteps(changed))
  }

  /**
   * `inPlace`: somebody is watching. Only the search for their places is taken in pieces then: the old rocks stand,
   * solid as they were, until the new ones take their place in one step.
   */
  *rebuildSteps(changed: GroundTiles | null = null, inPlace = false): Generator<SliceStep, void> {
    if (this.disposed) return
    const data = this.sampler.data
    const recipe = DEFAULT_ROCK_RECIPES.find((r) => r.matches(data))
    const original = recipe ? recipe.plant(data, this.sampler) : []
    yield
    const stones = yield* shoreBoulderSteps(data, this.sampler, original)
    const debris = data.riftTraffic?.fallen
    const { rocks, blocks } = recipe === MARS_BASALT_ROCK_RECIPE
      ? rockBatches(original, debris?.length ? settled(this.sampler, 'cut fragments', debris, 4.5) : [])
      : { rocks: original, blocks: new Map<number, RockBatch[]>() }
    const laid = { rocks, stones, recipe: recipe?.groupName, snow: snowKey(data) }
    if (changed && this.laid && this.size === data.size && sameValue(this.laid, laid, true)
      && ![...rocks, ...stones].some(r => changed.touches(r.x, r.z, r.radius + 8))) return
    const making = this.makeSteps(data, recipe, rocks, stones, laid, !!changed, blocks, original.length)
    if (!inPlace) { yield* making; return }
    yield
    if (!this.disposed) drain(making)
  }

  /** Take away the rocks that stand and make these. */
  private *makeSteps(data: TerrainData, recipe: TerrainRockRecipe | undefined, rocks: MarsRock[], stones: readonly ShoreBoulder[],
    laid: NonNullable<MarsRocks['laid']>, reshape: boolean, blocks: Map<number, RockBatch[]>, originalCount: number): Generator<SliceStep, void> {
    this.clear(reshape)
    this.laid = laid
    this.size = data.size
    this.lastCamX = NaN
    this.lastCamZ = NaN
    this.planted = rocks.length
    this.lastActive = Boolean(recipe || stones.length)
    this.group.name = recipe?.groupName ?? (stones.length ? 'shore-boulders' : 'mars-basalt-rocks')
    const granite = recipe === GLACIAL_ERRATIC_ROCK_RECIPE
    yield
    if (stones.length || (granite && rocks.length)) {
      if (!this.shoreBoulders) {
        this.shoreBoulders = new ShoreBoulders(this.group)
        this.shoreBoulders.setDrawDistance(Math.sqrt(this.drawDistSq))
      }
      const erratics = granite ? rocks.map(r => ({
        ...r, erratic: true, kind: 0 as const, form: r.variant === 0 ? 4 as const : 5 as const, rank: 0,
      })) : []
      yield* this.shoreBoulders.rebuildSteps([...stones, ...erratics], data.size, this.sampler)
      for (const r of erratics) {
        if (!r.solid) continue
        this.addSolidCollider(r, this.shoreBoulders.colliderShape(r.form))
        this.solidObstaclesList.push({ x: r.x, z: r.z, radius: r.radius + 0.45, topY: r.y + r.sy * 1.1 })
        this.solidPlanted++
      }
      for (const stone of stones) {
        if (!stone.solid) continue
        this.addSolidCollider({ ...stone, variant: 0, footMinY: stone.y }, this.shoreBoulders.colliderShape(stone.form))
        this.solidObstaclesList.push({ x: stone.x, z: stone.z, radius: stone.radius + 0.3, topY: stone.y + stone.sy * 0.9 })
        this.solidPlanted++
      }
    }
    if (!recipe || !rocks.length || granite) return
    const { solidGeos, fineGeos, coarseGeos, material } = this
    const grounds = rocks.map(marsRockGround(data, this.sampler, terrainBlendWidth.value, this.snowF16()))
    const picks = marsRockPicks(rocks, data.size, grounds, solidGeos)

    for (let i = 0; i < rocks.length; i++) {
      const r = rocks[i]

      if (r.solid) {
        this.addSolidCollider(r, solidGeos[r.variant][picks[i]])
        this.solidObstaclesList.push({ x: r.x, z: r.z, radius: r.radius + 0.45, topY: r.y + r.sy * 1.1 })
        this.solidPlanted++
      }
    }

    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const e = new THREE.Euler()
    const v = new THREE.Vector3()
    const sc = new THREE.Vector3()

    const curved = new THREE.Sphere(), offset = new THREE.Vector3()
    for (const block of blocks.values()) {
      const { bx, bz } = block[0] ?? block[1]
      const cx = (bx + 0.5) * ROCK_BLOCK
      const cz = (bz + 0.5) * ROCK_BLOCK
      const group = new THREE.Group()
      group.position.set(cx, 0, cz)
      const fineList: THREE.InstancedMesh[] = []
      const coarseList: THREE.InstancedMesh[] = []

      for (const batch of block) {
        if (!batch) continue
        const { variant: vi, indices: list, low, high } = batch
        // The block's own view of the shared mesh, so each rock can carry the ground it stands on.
        const ground = new THREE.InstancedBufferAttribute(new Float32Array(list.length * 4), 4)
        const bend = new THREE.InstancedBufferAttribute(new Float32Array(list.length * 3), 3)
        const fine = new THREE.InstancedMesh(grounded(fineGeos[vi], ground, bend), material, list.length)
        for (let i = 0; i < list.length; i++) {
          const r = rocks[list[i]]
          e.set(r.pitch, r.yaw, r.roll, 'YXZ')
          q.setFromEuler(e)
          m.compose(v.set(r.x - cx, r.y, r.z - cz), q, sc.set(r.sx, r.sy, r.sz))
          fine.setMatrixAt(i, m)
          // Block coordinates: the block moves whole when the world wraps.
          const g = grounds[list[i]], x = r.x - cx, z = r.z - cz
          ground.setXYZW(i, g.y - g.gx * x - g.gz * z + g.bx * (x * x - z * z) + g.bz * 2 * x * z,
            g.gx - 2 * (g.bx * x + g.bz * z), g.gz + 2 * (g.bx * z - g.bz * x), packRockIce(g.ice, list[i] >= originalCount))
          bend.setXYZ(i, g.bx, g.bz, picks[list[i]])
        }
        fine.instanceMatrix.needsUpdate = true
        const coarse = new THREE.InstancedMesh(grounded(coarseGeos[vi], ground, bend), material, list.length)
        coarse.instanceMatrix = fine.instanceMatrix

        const sphere = new THREE.Sphere(new THREE.Vector3(0, (low + high) * 0.5, 0), batchRadius(batch))
        // The block wraps as a unit. Allow for the height of its highest
        // rock spreading the batch on the globe. Test the sun separately.
        const intersects: THREE.Mesh['intersectsFrustum'] = frustum => {
          if (!this.cullBlocks()) return true
          const p = curved.center.copy(group.position).add(sphere.center)
          curveOffset(p.x, p.y, p.z, offset)
          curved.radius = sphere.radius * (1 + Math.max(0, p.y + sphere.radius) * curveFactor())
          p.add(offset)
          return frustum.intersectsSphere(curved)
        }
        for (const mesh of [fine, coarse]) {
          mesh.boundingSphere = sphere
          mesh.intersectsFrustum = intersects
          mesh.userData.curvedBounds = true
          mesh.castShadow = mesh === fine
          mesh.receiveShadow = true
          mesh.visible = false
          freezeMatrix(mesh)
          group.add(mesh)
        }
        fineList.push(fine)
        coarseList.push(coarse)
      }

      freezeMatrix(group)
      this.group.add(group)
      this.blocks.push({ group, fine: fineList, coarse: coarseList, x: cx, z: cz })
    }
    markStaticCurveTree(this.group)
  }

  /** Every solid stone is as solid as its near mesh is drawn, never a box around it (#830). */
  private addSolidCollider(r: MarsRock, shape: THREE.BufferGeometry): void {
    this.rotEuler.set(r.pitch, r.yaw, r.roll, 'YXZ')
    const q = this.rotQuat.setFromEuler(this.rotEuler)
    const spec: SolidRockSpec = {
      x: r.x, y: r.y, z: r.z,
      qx: q.x, qy: q.y, qz: q.z, qw: q.w,
      shape, scale: r, collider: null, wx: NaN, wz: NaN,
    }
    if (this.streamColliders) {
      this.solidSpecs.push(spec)
      return
    }
    const collider = this.createSpecCollider(spec, r.x, r.z)
    this.colliders.push({ collider, x: r.x, y: r.y, z: r.z, wx: r.x, wz: r.z })
  }

  private createSpecCollider(s: SolidRockSpec, wx: number, wz: number): RAPIER.Collider {
    const desc = graniteCollider(graniteSurface(s.shape, s.scale))
      .setTranslation(wx, s.y, wz)
      .setFriction(0.85)
      .setRestitution(0.15)
      .setRotation({ x: s.qx, y: s.qy, z: s.qz, w: s.qw })
    return this.world.createCollider(desc)
  }

  /** Shift and stream solid boulder colliders around the player and movers (`keepSeam()`). */
  syncColliders(px: number, pz: number, movers?: readonly RAPIER.RigidBody[]): void {
    if (this.disposed || !Number.isFinite(px + pz)) return
    if (!this.streamColliders) {
      if (!this.colliders.length || (Math.abs(px - this.syncX) < STREAM_STEP && Math.abs(pz - this.syncZ) < STREAM_STEP)) return
      this.syncX = px
      this.syncZ = pz
      const size = this.size
      const pos = this.syncPos
      for (let i = 0; i < this.colliders.length; i++) {
        const c = this.colliders[i]
        const wx = nearestImage(c.x, px, size)
        const wz = nearestImage(c.z, pz, size)
        if (wx === c.wx && wz === c.wz) continue
        c.wx = wx
        c.wz = wz
        if (c.collider.isValid()) {
          pos.x = wx
          pos.y = c.y
          pos.z = wz
          c.collider.setTranslation(pos)
        }
      }
      return
    }

    if (!this.solidSpecs.length) return
    const moved = !(Math.abs(px - this.syncX) < STREAM_STEP && Math.abs(pz - this.syncZ) < STREAM_STEP)
    const moverCount = movers?.length ?? 0
    if (!moved) {
      if (moverCount === 0) {
        if (this.lastMoverCount === 0) return
        this.lastMoverCount = 0
        this.moverSyncTick = 0
      } else if (moverCount === this.lastMoverCount) {
        if (++this.moverSyncTick < MOVER_POLL_TICKS) return
        this.moverSyncTick = 0
      } else {
        this.lastMoverCount = moverCount
        this.moverSyncTick = 0
      }
    } else {
      this.syncX = px
      this.syncZ = pz
      this.moverSyncTick = 0
      this.lastMoverCount = moverCount
    }

    let activeMovers = 0
    if (movers && moverCount > 0) {
      if (this.moverCoords.length < moverCount * 2) this.moverCoords = new Float64Array(moverCount * 2)
      for (let i = 0; i < moverCount; i++) {
        const m = movers[i]
        if (!m.isValid()) continue
        const t = m.translation()
        this.moverCoords[activeMovers * 2] = t.x
        this.moverCoords[activeMovers * 2 + 1] = t.z
        activeMovers++
      }
    }

    const size = this.size
    const pos = this.syncPos
    const actSq = STREAM_ACTIVATE_R * STREAM_ACTIVATE_R
    const pruneSq = STREAM_PRUNE_R * STREAM_PRUNE_R
    const moverActSq = MOVER_ACTIVATE_R * MOVER_ACTIVATE_R
    const moverPruneSq = MOVER_PRUNE_R * MOVER_PRUNE_R
    const coords = this.moverCoords
    let dirty = false

    for (let i = 0; i < this.solidSpecs.length; i++) {
      const s = this.solidSpecs[i]
      const wx = nearestImage(s.x, px, size)
      const wz = nearestImage(s.z, pz, size)
      const pdx = wx - px
      const pdz = wz - pz
      const pd2 = pdx * pdx + pdz * pdz
      let tx = wx
      let tz = wz
      let keep = false

      if (s.collider !== null) {
        if (pd2 <= pruneSq) {
          keep = true
        } else if (activeMovers > 0) {
          for (let j = 0; j < activeMovers; j++) {
            const mx = coords[j * 2]
            const mz = coords[j * 2 + 1]
            const mwx = nearestImage(s.x, mx, size)
            const mwz = nearestImage(s.z, mz, size)
            const mdx = mwx - mx
            const mdz = mwz - mz
            if (mdx * mdx + mdz * mdz <= moverPruneSq) {
              tx = mwx
              tz = mwz
              keep = true
              break
            }
          }
        }
        if (!keep) {
          if (s.collider.isValid()) this.world.removeCollider(s.collider, true)
          s.collider = null
          s.wx = NaN
          s.wz = NaN
          dirty = true
        } else if (tx !== s.wx || tz !== s.wz) {
          s.wx = tx
          s.wz = tz
          if (s.collider.isValid()) {
            pos.x = tx
            pos.y = s.y
            pos.z = tz
            s.collider.setTranslation(pos)
          }
        }
      } else {
        if (pd2 <= actSq) {
          keep = true
        } else if (activeMovers > 0) {
          for (let j = 0; j < activeMovers; j++) {
            const mx = coords[j * 2]
            const mz = coords[j * 2 + 1]
            const mwx = nearestImage(s.x, mx, size)
            const mwz = nearestImage(s.z, mz, size)
            const mdx = mwx - mx
            const mdz = mwz - mz
            if (mdx * mdx + mdz * mdz <= moverActSq) {
              tx = mwx
              tz = mwz
              keep = true
              break
            }
          }
        }
        if (keep) {
          s.collider = this.createSpecCollider(s, tx, tz)
          s.wx = tx
          s.wz = tz
          dirty = true
        }
      }
    }

    if (dirty) {
      this.colliders.length = 0
      for (let i = 0; i < this.solidSpecs.length; i++) {
        const s = this.solidSpecs[i]
        if (s.collider !== null) {
          this.colliders.push({ collider: s.collider, x: s.x, y: s.y, z: s.z, wx: s.wx, wz: s.wz })
        }
      }
    }
  }

  /** Before a covered draw: every shore boulder and erratic level gets a stone to draw, an empty one too (#1045). */
  prepareCoveredDraw(): void {
    this.shoreBoulders?.prepareCovered()
  }

  /** One mesh of each archetype/detail for covered warmup so zero late GPU builds occur in play. */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (this.shoreBoulders) yield* this.shoreBoulders.precompileMeshes()
    const first = this.blocks[0]
    if (!first) return
    for (const m of first.fine) yield m
    for (const m of first.coarse) yield m
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  update(dt = 0): void {
    if (this.disposed) return
    const camX = this.camera.position.x
    const camZ = this.camera.position.z
    if (!Number.isFinite(camX + camZ)) return
    this.shoreBoulders?.follow(dt, this.camera)
    if (!this.blocks.length) return
    if (camX === this.lastCamX && camZ === this.lastCamZ) return
    this.lastCamX = camX
    this.lastCamZ = camZ

    const size = this.size
    const half = size * 0.5
    const invSize = size > 0 ? 1 / size : 0
    const farSq = this.drawDistSq

    for (let i = 0; i < this.blocks.length; i++) {
      const b = this.blocks[i]
      let dx = b.x - camX
      let x = b.x
      if (size > 0 && (dx > half || dx < -half)) {
        dx -= Math.round(dx * invSize) * size
        x = camX + dx
      }
      let dz = b.z - camZ
      let z = b.z
      if (size > 0 && (dz > half || dz < -half)) {
        dz -= Math.round(dz * invSize) * size
        z = camZ + dz
      }
      const d2 = dx * dx + dz * dz
      const showFine = d2 < ROCK_NEAR_SQ
      const showCoarse = !showFine && d2 < farSq
      for (let k = 0; k < b.fine.length; k++) {
        if (b.fine[k].visible !== showFine) b.fine[k].visible = showFine
      }
      for (let k = 0; k < b.coarse.length; k++) {
        if (b.coarse[k].visible !== showCoarse) b.coarse[k].visible = showCoarse
      }
      if (showFine || showCoarse) {
        if (b.group.position.x !== x || b.group.position.z !== z) {
          b.group.position.set(x, 0, z)
          b.group.updateMatrix()
          b.group.updateMatrixWorld()
        }
      }
    }
  }

  private clear(keepShore = false): void {
    this.laid = null
    for (let i = 0; i < this.colliders.length; i++) {
      const c = this.colliders[i].collider
      if (c.isValid()) this.world.removeCollider(c, true)
    }
    this.colliders = []
    this.solidSpecs = []
    this.syncX = NaN
    this.syncZ = NaN
    this.moverSyncTick = 0
    this.lastMoverCount = 0
    this.solidObstaclesList = []
    for (let i = 0; i < this.blocks.length; i++) {
      const b = this.blocks[i]
      this.group.remove(b.group)
      for (const m of [...b.fine, ...b.coarse]) m.geometry.dispose()
      retire(...b.fine, ...b.coarse)
    }
    this.blocks = []
    this.shoreBoulders?.clear(keepShore)
    this.planted = 0
    this.solidPlanted = 0
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.unsubscribe()
    this.clear()
    this.shoreBoulders?.dispose()
    for (const g of this.solidGeos.flat()) g.dispose()
    for (const g of this.fineGeos) g.dispose()
    for (const g of this.coarseGeos) g.dispose()
    this.material.dispose()
    this.group.parent?.remove(this.group)
  }
}
