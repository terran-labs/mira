/**
 * A frozen sea: the Ice Moon's. When the world setting `world.seaFrozen` is on (defined by
 * the water's parameters; read here by id, so there is one flag and no import between the
 * lanes), the liquid queries treat the sea as absent and the sea is a sheet of ice instead:
 *  - a slab collider whose top is the sea level, slippery (friction SEA_ICE_FRICTION), over
 *    the same window of ground as the terrain's heightfield and moved with it;
 *  - the sea's meshes drawn with an ice material: pale floes, blue only in the cracks
 *    between them and in shadow, a little gloss.
 * Inland Alpine ice uses the same material with its own clipped surfaces.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, Loop, abs, attribute, cameraPosition, color, dot, float, floor, glslFn, int, min, mix, normalViewGeometry, output, positionLocal, positionViewDirection, positionWorld, select, smoothstep, uint, uniform, uniformArray, vec2, vec3, vec4, wgslFn } from 'three/tsl'
import { compact, enableF16, fastNoise3, useShaderF16, simplex3F32Wgsl } from '../../core/shaderF16'
import { params, seaIceGlint, surfaceSeaIceFriction } from '../../../shared/params'
import { longFrames } from '../../core/longFrames'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, markTerrainFloor } from '../../core/physics'
import { markGround } from '../../core/restoredOverlap'
import { COLLIDER_MARGIN, colliderMarginFor, createGridCollider } from './collider'
import { LOOK_GLACIAL } from './glacialFields'
import { glacialLeadMask, glacialShoreDetail, glacialSurface } from '../sky/glacialOrbitNodes'
import type { TerrainData } from './generate'
import { SEA_ICE } from './palettes'
import { LEAD_WATER_EPS, NO_SEA_LEVEL, RAGGED_AMP, RAGGED_OCTAVES, raggedNoise, type LeadPlan, type LeadShelf, type WallTile } from './seaLeads'
import { clipmapNodes } from '../water/clipmap'
import { WATER_MARK, waterSceneCopy } from '../water/refraction'
import { ICE_SHARE, SNOW_TINT, useSubsurfaceLighting } from './surfaceLook'
import { SHORE_REACH, SHORE_ROUGHNESS, SHORE_SNOW } from './iceShore'
import { ZONE_WIND } from './elevationZones'
import { LEAD_LIP, SUNK_SIZE, sunkIceDepth } from './sunkIce'
import { levelNumber, presetCell, qualityLevel, resolvedQualityProfile } from '../../core/quality'
import { flashSwitches } from '../../core/flashSwitches'
import { caveMinimumRadiance } from './caves/skyAccessNodes'
import { CAVE_MIN_EDGE, ICE_HALL_BASE_RGB } from './caves/skyAccessParams'
import { shadeAt } from './seamShift'

/** Default collider friction of a body on the frozen sea: the heightfield's is 1. */
export const SEA_ICE_FRICTION = surfaceSeaIceFriction.def.default
/** Frozen lakes and rivers keep their existing friction when the sea is retuned. */
export const INLAND_ICE_FRICTION = 0.45
/** Half the slab's thickness. Thick enough that nothing tunnels through it at speed. */
const SLAB = 2

let seaFrozenParam: ReturnType<typeof params.get> | undefined

/** True when the world's sea is frozen. */
export function seaFrozen(): boolean {
  if (!seaFrozenParam) seaFrozenParam = params.get('world.seaFrozen')
  return seaFrozenParam?.value === true
}

/**
 * The ice sheet's collider: a slab with its top at `level`, covering the same window as the
 * terrain's heightfield centred at (centreX, centreZ). Where the ground rises above the sea
 * the heightfield is on top; where it lies below, the ice is.
 *
 * With open leads (`iceTops`, seaLeads.ts, #892) the ice is instead a heightfield of those heights
 * on the terrain's own grid and window: the sea level on solid ice, shelving down at each lead's
 * edge and below the bed where the water is open, so a vehicle floats in the lead and drives out up
 * the shelf.
 */
export function createSeaIceCollider(world: RAPIER.World, data: TerrainData, centreX: number, centreZ: number, level: number,
  iceTops?: Float32Array): RAPIER.Collider {
  const spanStart = longFrames.start()
  try {
    longFrames.event('terrain.collider.ice')
    const friction = surfaceSeaIceFriction.value
    if (iceTops) return createGridCollider(world, data, iceTops, centreX, centreZ, friction)
    const cx = Number.isFinite(centreX) ? centreX : 0
    const cz = Number.isFinite(centreZ) ? centreZ : 0
    const y = Number.isFinite(level) ? level : 0
    const extent = (data.resolution - 1 + 2 * COLLIDER_MARGIN) * data.cell
    return markTerrainFloor(world.createCollider(
      RAPIER.ColliderDesc.cuboid(extent / 2, SLAB, extent / 2)
        .setTranslation(cx, y - SLAB, cz)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
        .setFriction(friction),
    ))
  } finally {
    longFrames.end('terrain.collider.ice', spanStart)
  }
}

/** Cells per side of one canonical Glacial sea-ice collider tile (128 m at 4 m and 2 m grids). */
const ICE_CHUNK = 32
function iceChunkFor(cell: number): number {
  return Math.max(ICE_CHUNK, Math.round((ICE_CHUNK * 4) / (cell > 0 ? cell : 4)))
}

interface SeaIceMeshData {
  verts: Float32Array
  idx: Uint32Array
}
interface SeaIceChunkSpec {
  bx: number
  bz: number
  cx: number
  cz: number
  baseX: number
  baseZ: number
  halfX: number
  halfZ: number
  flatFull: boolean
  sheet: SeaIceMeshData | null
  shelf: SeaIceMeshData | null
}
interface SeaIceSlot {
  sheet: RAPIER.Collider | null
  shelf: RAPIER.Collider | null
}
interface SeaIceGridMeta {
  data: TerrainData
  tops: Float32Array
  level: number
  friction: number
  specs: SeaIceChunkSpec[]
  active: Map<number, SeaIceSlot>[]
}

const seaIceMetaCache = new WeakMap<RAPIER.Collider[], SeaIceGridMeta>()
const seaIcePos = { x: 0, y: 0, z: 0 }

function iceTileKey(kx: number, kz: number): number {
  return (kx + 1024) * 2048 + (kz + 1024)
}

function makeFlatRectMesh(halfX: number, halfZ: number, level: number): SeaIceMeshData {
  return {
    verts: new Float32Array([
      -halfX, level, -halfZ,
      -halfX, level, halfZ,
      halfX, level, -halfZ,
      halfX, level, halfZ,
    ]),
    idx: new Uint32Array([0, 1, 2, 2, 1, 3]),
  }
}

function buildSeaIceChunkSpecs(data: TerrainData, tops: Float32Array, level: number): SeaIceChunkSpec[] {
  const { resolution: n, cell, size } = data
  const period = n - 1
  const half = size / 2
  const chunkCells = iceChunkFor(cell)
  const dry = level - LEAD_WATER_EPS
  const fullHalf = (chunkCells * cell) / 2
  const flatFullMesh = makeFlatRectMesh(fullHalf, fullHalf, level)
  const specs: SeaIceChunkSpec[] = []
  const maxVerts = (chunkCells + 1) * (chunkCells + 1)
  const sheetMap = new Int32Array(maxVerts)
  const shelfMap = new Int32Array(maxVerts)

  for (let bz = 0; bz < period; bz += chunkCells) {
    const cz = Math.min(chunkCells, period - bz)
    const halfZ = (cz * cell) / 2
    const baseZ = -half + bz * cell + halfZ
    for (let bx = 0; bx < period; bx += chunkCells) {
      const cx = Math.min(chunkCells, period - bx)
      const halfX = (cx * cell) / 2
      const baseX = -half + bx * cell + halfX
      let allFlat = true
      for (let j = 0; j <= cz && allFlat; j++) {
        const row = (bz + j) * n + bx
        for (let i = 0; i <= cx; i++) {
          if (tops[row + i] !== level) { allFlat = false; break }
        }
      }
      if (allFlat) {
        const flatFull = cx === chunkCells && cz === chunkCells
        specs.push({
          bx, bz, cx, cz, baseX, baseZ, halfX, halfZ, flatFull,
          sheet: flatFull ? flatFullMesh : makeFlatRectMesh(halfX, halfZ, level),
          shelf: null,
        })
        continue
      }

      const stride = cx + 1
      const count = stride * (cz + 1)
      sheetMap.fill(-1, 0, count)
      shelfMap.fill(-1, 0, count)
      const sheetVerts: number[] = [], sheetIdx: number[] = []
      const shelfVerts: number[] = [], shelfIdx: number[] = []
      const vert = (map: Int32Array, verts: number[], li: number, lj: number, y: number): number => {
        const k = lj * stride + li
        let v = map[k]
        if (v === -1) {
          v = verts.length / 3
          map[k] = v
          verts.push(-halfX + li * cell, y, -halfZ + lj * cell)
        }
        return v
      }

      for (let lj = 0; lj < cz; lj++) {
        const row = (bz + lj) * n + bx, next = row + n
        let run = 0
        const flat = (end: number) => {
          if (end === run) return
          const v00 = vert(sheetMap, sheetVerts, run, lj, level)
          const v01 = vert(sheetMap, sheetVerts, run, lj + 1, level)
          const v10 = vert(sheetMap, sheetVerts, end, lj, level)
          const v11 = vert(sheetMap, sheetVerts, end, lj + 1, level)
          sheetIdx.push(v00, v01, v10, v10, v01, v11)
        }
        for (let li = 0; li < cx; li++) {
          const a = tops[row + li], b = tops[row + li + 1], c = tops[next + li], d = tops[next + li + 1]
          if (a === level && b === level && c === level && d === level) continue
          flat(li)
          run = li + 1
          if (Math.min(a, b, c) < dry) {
            shelfIdx.push(
              vert(shelfMap, shelfVerts, li, lj, a),
              vert(shelfMap, shelfVerts, li, lj + 1, c),
              vert(shelfMap, shelfVerts, li + 1, lj, b),
            )
          } else {
            sheetIdx.push(
              vert(sheetMap, sheetVerts, li, lj, a),
              vert(sheetMap, sheetVerts, li, lj + 1, c),
              vert(sheetMap, sheetVerts, li + 1, lj, b),
            )
          }
          if (Math.min(b, c, d) < dry) {
            shelfIdx.push(
              vert(shelfMap, shelfVerts, li + 1, lj, b),
              vert(shelfMap, shelfVerts, li, lj + 1, c),
              vert(shelfMap, shelfVerts, li + 1, lj + 1, d),
            )
          } else {
            sheetIdx.push(
              vert(sheetMap, sheetVerts, li + 1, lj, b),
              vert(sheetMap, sheetVerts, li, lj + 1, c),
              vert(sheetMap, sheetVerts, li + 1, lj + 1, d),
            )
          }
        }
        flat(cx)
      }

      specs.push({
        bx, bz, cx, cz, baseX, baseZ, halfX, halfZ, flatFull: false,
        sheet: sheetIdx.length ? { verts: new Float32Array(sheetVerts), idx: new Uint32Array(sheetIdx) } : null,
        shelf: shelfIdx.length ? { verts: new Float32Array(shelfVerts), idx: new Uint32Array(shelfIdx) } : null,
      })
    }
  }
  return specs
}

function createIceMeshCollider(
  world: RAPIER.World,
  mesh: SeaIceMeshData,
  friction: number,
  tx: number,
  ty: number,
  tz: number,
): RAPIER.Collider {
  const desc = RAPIER.ColliderDesc.trimesh(mesh.verts, mesh.idx, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
    .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
    .setFriction(friction)
    .setTranslation(tx, ty, tz)
  return markGround(markTerrainFloor(world.createCollider(desc)))
}

function syncSeaIceWindow(
  world: RAPIER.World,
  colliders: RAPIER.Collider[],
  meta: SeaIceGridMeta,
  centreX: number,
  centreZ: number,
  yOffset: number,
): void {
  if (!Number.isFinite(centreX) || !Number.isFinite(centreZ)) return
  const { data, specs, active, friction } = meta
  const period = data.resolution - 1
  const size = data.size
  const m = Math.min(colliderMarginFor(data.cell), period)
  const reqHalf = size / 2 + m * data.cell + 1e-4
  const minX = centreX - reqHalf, maxX = centreX + reqHalf
  const minZ = centreZ - reqHalf, maxZ = centreZ + reqHalf
  const ty = Number.isFinite(yOffset) ? yOffset : 0
  let listChanged = false

  const evictedFlat: RAPIER.Collider[] = []
  const evictedBySpec = new Map<number, SeaIceSlot[]>()
  const ranges = new Int32Array(specs.length * 4)

  // Pass 1: evict tiles outside the shifted window; pool identical full-size flat sheets across specs.
  for (let s = 0; s < specs.length; s++) {
    const spec = specs[s]
    const kMinX = Math.floor((minX - spec.halfX - spec.baseX) / size) + 1
    const kMaxX = Math.ceil((maxX + spec.halfX - spec.baseX) / size) - 1
    const kMinZ = Math.floor((minZ - spec.halfZ - spec.baseZ) / size) + 1
    const kMaxZ = Math.ceil((maxZ + spec.halfZ - spec.baseZ) / size) - 1
    const r = s * 4
    ranges[r] = kMinX; ranges[r + 1] = kMaxX; ranges[r + 2] = kMinZ; ranges[r + 3] = kMaxZ

    const map = active[s]
    for (const [k, slot] of map) {
      const kx = Math.floor(k / 2048) - 1024
      const kz = (k & 2047) - 1024
      if (kx >= kMinX && kx <= kMaxX && kz >= kMinZ && kz <= kMaxZ) continue
      map.delete(k)
      if (spec.flatFull) {
        if (slot.sheet && slot.sheet.isValid()) evictedFlat.push(slot.sheet)
      } else {
        let list = evictedBySpec.get(s)
        if (!list) evictedBySpec.set(s, list = [])
        list.push(slot)
      }
    }
  }

  // Pass 2: populate newly entered edge tiles, recycling evicted colliders via setTranslation whenever possible.
  for (let s = 0; s < specs.length; s++) {
    const spec = specs[s]
    const map = active[s]
    const r = s * 4
    const kMinX = ranges[r], kMaxX = ranges[r + 1], kMinZ = ranges[r + 2], kMaxZ = ranges[r + 3]
    const sameSpecPool = evictedBySpec.get(s)
    for (let kz = kMinZ; kz <= kMaxZ; kz++) {
      const tz = spec.baseZ + kz * size
      for (let kx = kMinX; kx <= kMaxX; kx++) {
        const k = iceTileKey(kx, kz)
        if (map.has(k)) continue
        const tx = spec.baseX + kx * size
        if (spec.flatFull) {
          let sheet: RAPIER.Collider | null = null
          while (evictedFlat.length > 0 && !sheet) {
            const candidate = evictedFlat.pop()!
            if (candidate.isValid()) {
              seaIcePos.x = tx; seaIcePos.y = ty; seaIcePos.z = tz
              candidate.setTranslation(seaIcePos)
              sheet = candidate
            }
          }
          if (!sheet && spec.sheet) {
            sheet = createIceMeshCollider(world, spec.sheet, friction, tx, ty, tz)
            listChanged = true
          }
          map.set(k, { sheet, shelf: null })
          continue
        }

        let reused: SeaIceSlot | undefined
        while (sameSpecPool && sameSpecPool.length > 0 && !reused) {
          const candidate = sameSpecPool.pop()!
          const sheetOk = !spec.sheet || (candidate.sheet !== null && candidate.sheet.isValid())
          const shelfOk = !spec.shelf || (candidate.shelf !== null && candidate.shelf.isValid())
          if (sheetOk && shelfOk) {
            seaIcePos.x = tx; seaIcePos.y = ty; seaIcePos.z = tz
            if (candidate.sheet) candidate.sheet.setTranslation(seaIcePos)
            if (candidate.shelf) candidate.shelf.setTranslation(seaIcePos)
            reused = candidate
          } else {
            if (candidate.sheet && candidate.sheet.isValid()) world.removeCollider(candidate.sheet, true)
            if (candidate.shelf && candidate.shelf.isValid()) world.removeCollider(candidate.shelf, true)
            listChanged = true
          }
        }
        if (reused) {
          map.set(k, reused)
          continue
        }
        const sheet = spec.sheet ? createIceMeshCollider(world, spec.sheet, friction, tx, ty, tz) : null
        const shelf = spec.shelf ? createIceMeshCollider(world, spec.shelf, 1, tx, ty, tz) : null
        if (sheet || shelf) listChanged = true
        map.set(k, { sheet, shelf })
      }
    }
  }

  // Pass 3: remove any leftover evicted colliders that were not recycled.
  for (let i = 0; i < evictedFlat.length; i++) {
    const col = evictedFlat[i]
    if (col.isValid()) world.removeCollider(col, true)
    listChanged = true
  }
  for (const pool of evictedBySpec.values()) {
    for (let i = 0; i < pool.length; i++) {
      const slot = pool[i]
      if (slot.sheet && slot.sheet.isValid()) world.removeCollider(slot.sheet, true)
      if (slot.shelf && slot.shelf.isValid()) world.removeCollider(slot.shelf, true)
      listChanged = true
    }
  }

  if (listChanged) {
    colliders.length = 0
    for (let s = 0; s < active.length; s++) {
      for (const slot of active[s].values()) if (slot.sheet) colliders.push(slot.sheet)
    }
    for (let s = 0; s < active.length; s++) {
      for (const slot of active[s].values()) if (slot.shelf) colliders.push(slot.shelf)
    }
  }
}

/**
 * Rapier assigns friction per collider. Partition Glacial's lead grid into fixed periodic tiles
 * (matching `collider.ts`) on its existing diagonals so the sloping exit has bed friction and the
 * level sheet stays slippery, while window recenters keep interior tiles untouched and recycle
 * edge tiles instead of rebuilding the whole sea (#1471, #1619).
 */
export function createSeaIceColliders(world: RAPIER.World, data: TerrainData, centreX: number, centreZ: number,
  level: number, tops: Float32Array | null): RAPIER.Collider[] {
  if (!tops || data.settings.look !== LOOK_GLACIAL) {
    return [createSeaIceCollider(world, data, centreX, centreZ, level, tops ?? undefined)]
  }
  const spanStart = longFrames.start()
  try {
    longFrames.event('terrain.collider.ice')
    const cx = Number.isFinite(centreX) ? centreX : 0
    const cz = Number.isFinite(centreZ) ? centreZ : 0
    const y = Number.isFinite(level) ? level : 0
    const friction = surfaceSeaIceFriction.value
    const specs = buildSeaIceChunkSpecs(data, tops, y)
    const active = specs.map(() => new Map<number, SeaIceSlot>())
    const colliders: RAPIER.Collider[] = []
    const meta: SeaIceGridMeta = { data, tops, level: y, friction, specs, active }
    syncSeaIceWindow(world, colliders, meta, cx, cz, 0)
    seaIceMetaCache.set(colliders, meta)
    return colliders
  } finally {
    longFrames.end('terrain.collider.ice', spanStart)
  }
}

/**
 * Recenter sea-ice colliders around `(centreX, centreZ)` without rebuilding the whole sheet (#1619).
 * Tiled Glacial colliders keep interior chunks untouched and recycle/shift only edge tiles; flat
 * slabs translate in place.
 */
export function recenterSeaIceColliders(
  world: RAPIER.World,
  colliders: RAPIER.Collider[],
  data: TerrainData,
  centreX: number,
  centreZ: number,
  level: number,
  tops: Float32Array | null,
  yOffset?: number,
): RAPIER.Collider[] {
  if (!Number.isFinite(centreX) || !Number.isFinite(centreZ)) return colliders
  const spanStart = longFrames.start()
  try {
    longFrames.event('terrain.collider.ice')
    const meta = seaIceMetaCache.get(colliders)
    const friction = surfaceSeaIceFriction.value
    if (
      meta &&
      meta.tops === tops &&
      meta.level === level &&
      meta.friction === friction &&
      meta.data.resolution === data.resolution &&
      meta.data.cell === data.cell &&
      meta.data.size === data.size &&
      meta.data.settings.look === data.settings.look
    ) {
      let yOff = yOffset
      if (yOff === undefined || !Number.isFinite(yOff)) {
        const first = colliders.find(c => c.isValid())
        yOff = first ? first.translation().y : 0
      }
      syncSeaIceWindow(world, colliders, meta, centreX, centreZ, yOff)
      return colliders
    }
    if (!tops && colliders.length === 1 && colliders[0].isValid() && colliders[0].shapeType() === RAPIER.ShapeType.Cuboid) {
      const at = colliders[0].translation()
      seaIcePos.x = centreX; seaIcePos.y = at.y; seaIcePos.z = centreZ
      colliders[0].setTranslation(seaIcePos)
      return colliders
    }
    for (const c of colliders) if (c.isValid()) world.removeCollider(c, true)
    const next = createSeaIceColliders(world, data, centreX, centreZ, level, tops)
    if (yOffset && Number.isFinite(yOffset)) {
      for (const c of next) {
        const at = c.translation()
        seaIcePos.x = at.x; seaIcePos.y = yOffset; seaIcePos.z = at.z
        c.setTranslation(seaIcePos)
      }
    }
    return next
  } finally {
    longFrames.end('terrain.collider.ice', spanStart)
  }
}

/**
 * Carry the ice collider to `level` while the sea glides, instead of cutting it again. `plannedAt` is the
 * level its height field was made for, or null for the flat slab.
 */
export function raiseSeaIceCollider(ice: RAPIER.Collider, level: number, plannedAt: number | null): void {
  const at = ice.translation()
  ice.setTranslation({ x: at.x, y: plannedAt === null ? level - SLAB : level - plannedAt, z: at.z })
}

/**
 * Open leads (#892) for the ice's look: the capsules nearest the camera, already shifted to the
 * image of the wrapping tile nearest it, as uniforms. No texture: the ice reads no texture at all
 * (#813, tests/water/frozen-shore-813.test.ts). The edge distance is evaluated exactly per
 * fragment over at most LEAD_SLOTS capsules, so the rim is smooth at any distance.
 *
 * LEAD_SLOTS holds every capsule a world plans at the default shape (leads, pools, great leads and
 * floe basins, about 80), so at the defaults nothing is ever left out and nothing pops. Turned up past that, the farthest leads
 * drop out whole: each kept lead carries a weight that falls from 1 to 0 over the last FADE_BAND metres before
 * the range of the farthest one kept, so a lead fades away into plain ice at range instead of
 * vanishing when the set changes.
 */
export const LEAD_SLOTS = 96
/** Metres over which a lead at the edge of the kept set fades into plain ice. */
const FADE_BAND = 150
/** Beyond this signed distance a lead adds nothing to the look (the rim's widest band). */
const LOOK_REACH = 8
/**
 * Every lead slot in one uniform array, so the lead water and the ice bind one buffer for them, not
 * four (WebGPU allows 12 uniform buffers per stage, and the sea surface already uses most of them).
 * Four blocks of LEAD_SLOTS vec4s at fixed offsets, read the same way by `leadEdge` and
 * `seaLeadEdgeFromSlots`:
 *  - LEAD_ENDS + capsule: its two end points (ax, az, bx, bz);
 *  - LEAD_RADII + capsule: its radius in x;
 *  - LEAD_SHAPES + shape: bounding circle centre and radius, and its fade weight;
 *  - LEAD_RANGES + shape: its capsule range (start, end).
 * After them, LEAD_CELLS + row: the tile in NEAR_CELLS by NEAR_CELLS squares, one bit each, set where any lead's
 * look can reach. A fragment in a clear square, which is nearly all the ice, reads one vec4 and is done.
 */
const LEAD_ENDS = 0, LEAD_RADII = LEAD_SLOTS, LEAD_SHAPES = 2 * LEAD_SLOTS, LEAD_RANGES = 3 * LEAD_SLOTS, LEAD_CELLS = 4 * LEAD_SLOTS
/** 64 squares a side: a row is 64 bits, 16 to a component, which a 32 bit float holds exactly. */
const NEAR_CELLS = 64
/** Last, the slabs nearest the camera, for the phone's lead water alone (sunkIce.ts). */
const LEAD_SLABS = LEAD_CELLS + NEAR_CELLS
const leadData = uniformArray(Array.from({ length: LEAD_SLABS + SUNK_SIZE }, () => new THREE.Vector4()), 'vec4')
const leadSlot = (at: THREE.Node<'int'>, block: number): THREE.Node<'vec4'> => leadData.element(at.add(block)) as unknown as THREE.Node<'vec4'>
const leadShapeCount = uniform(0, 'int')
/** The sea level the leads cut, metres: below it is the shelf mesh, which the hole never removes. */
const leadSea = uniform(NO_SEA_LEVEL)
/** The ragged edge (seaLeads.ts RAGGED_OCTAVES): the three octave seeds and the scale; and each octave's cells across the tile, and the tile. */
const leadRagged = uniform(new THREE.Vector4(0, 0, 0, 0))
const leadRaggedCells = uniform(new THREE.Vector4(1, 1, 1, 2048))
interface ShapeSlot { d: number; s: number; ox: number; oz: number; cx: number; cz: number; r: number }
const slotScratch: ShapeSlot[] = []
const byDistance = (a: ShapeSlot, b: ShapeSlot): number => a.d - b.d

const nearRows = new Uint16Array(NEAR_CELLS * 4)
let nearCaps: Float64Array | null = null, nearReach = NaN, nearSize = NaN
/** Mark the squares any capsule's look can reach, for every lead of the plan (kept or not). Once per plan. */
function markNearCells(caps: Float64Array, size: number, reachOut: number): void {
  if (caps === nearCaps && reachOut === nearReach && size === nearSize) return
  nearCaps = caps; nearReach = reachOut; nearSize = size
  nearRows.fill(0)
  const cell = size / NEAR_CELLS, half = size / 2
  // A square counts when its middle is within the reach plus half its diagonal, and a little for rounding.
  const pad = reachOut + cell * Math.SQRT1_2 + 0.5
  for (let k = 0; k + 4 < caps.length; k += 5) {
    const ax = caps[k], az = caps[k + 1], abx = caps[k + 2] - ax, abz = caps[k + 3] - az, r = caps[k + 4] + pad
    const inv = 1 / Math.max(1e-6, abx * abx + abz * abz)
    const x0 = Math.floor((Math.min(ax, ax + abx) - r + half) / cell), x1 = Math.floor((Math.max(ax, ax + abx) + r + half) / cell)
    const z0 = Math.floor((Math.min(az, az + abz) - r + half) / cell), z1 = Math.floor((Math.max(az, az + abz) + r + half) / cell)
    for (let j = z0; j <= z1; j++) {
      for (let i = x0; i <= x1; i++) {
        const px = (i + 0.5) * cell - half - ax, pz = (j + 0.5) * cell - half - az
        const t = Math.min(1, Math.max(0, (px * abx + pz * abz) * inv))
        if ((px - abx * t) ** 2 + (pz - abz * t) ** 2 > r * r) continue
        const wi = ((i % NEAR_CELLS) + NEAR_CELLS) % NEAR_CELLS, wj = ((j % NEAR_CELLS) + NEAR_CELLS) % NEAR_CELLS
        nearRows[wj * 4 + (wi >> 4)] |= 1 << (wi & 15)
      }
    }
  }
  const data = leadData.array as THREE.Vector4[]
  for (let j = 0; j < NEAR_CELLS; j++) data[LEAD_CELLS + j].set(nearRows[j * 4], nearRows[j * 4 + 1], nearRows[j * 4 + 2], nearRows[j * 4 + 3])
}

/**
 * Point the ice's lead uniforms at the leads nearest (camX, camZ), whole shapes at a time, up to
 * LEAD_SLOTS capsules: call once a frame (one pass over the plan's shapes, no allocation once warm).
 * An empty plan shows none. `sea` is always finite: the shelf's cut and the walls compare heights with it.
 */
export function updateSeaLeadSlots(caps: Float64Array, shapes: Int32Array, shelf: number, size: number, camX: number, camZ: number, sea = NO_SEA_LEVEL,
  rag?: Pick<LeadPlan, 'ragged' | 'raggedSeeds' | 'raggedCells'>): void {
  const n = Math.max(0, shapes.length - 1)
  const ragged = rag ? rag.ragged : 0
  // A lead's look reaches LOOK_REACH past its edge, and the ragged edge can push the edge out further.
  const reachOut = LOOK_REACH + RAGGED_AMP * ragged
  if (rag) leadRagged.value.set(rag.raggedSeeds[0], rag.raggedSeeds[1], rag.raggedSeeds[2], ragged)
  else leadRagged.value.set(0, 0, 0, 0)
  const tile = size > 0 ? size : 2048
  if (rag) leadRaggedCells.value.set(rag.raggedCells[0], rag.raggedCells[1], rag.raggedCells[2], tile)
  else leadRaggedCells.value.set(1, 1, 1, tile)
  markNearCells(caps, tile, reachOut)
  while (slotScratch.length < n) slotScratch.push({ d: 0, s: 0, ox: 0, oz: 0, cx: 0, cz: 0, r: 0 })
  for (let s = 0; s < n; s++) {
    // Bounding circle of the shape: centre of its capsules' end points, radius to the farthest edge.
    let sx = 0, sz = 0
    const a = shapes[s], b = shapes[s + 1]
    for (let c = a; c < b; c++) { sx += caps[c * 5] + caps[c * 5 + 2]; sz += caps[c * 5 + 1] + caps[c * 5 + 3] }
    const cx = sx / (2 * (b - a)), cz = sz / (2 * (b - a))
    let r = 0
    for (let c = a; c < b; c++) {
      const k = c * 5
      r = Math.max(r, Math.hypot(caps[k] - cx, caps[k + 1] - cz) + caps[k + 4], Math.hypot(caps[k + 2] - cx, caps[k + 3] - cz) + caps[k + 4])
    }
    const ox = size > 0 ? size * Math.round((camX - cx) / size) : 0, oz = size > 0 ? size * Math.round((camZ - cz) / size) : 0
    const e = slotScratch[s]
    e.d = Math.max(0, Math.hypot(cx + ox - camX, cz + oz - camZ) - r); e.s = s; e.ox = ox; e.oz = oz; e.cx = cx; e.cz = cz; e.r = r
  }
  const live = slotScratch.length === n ? slotScratch : slotScratch.slice(0, n)
  live.sort(byDistance)
  // Whole shapes while capsule slots last; the first shape left out sets the range the kept ones fade by.
  let used = 0, kept = 0
  while (kept < n && used + (shapes[live[kept].s + 1] - shapes[live[kept].s]) <= LEAD_SLOTS) { used += shapes[live[kept].s + 1] - shapes[live[kept].s]; kept++ }
  const reach = kept < n ? live[kept].d : Infinity
  const data = leadData.array as THREE.Vector4[]
  let slot = 0
  for (let i = 0; i < kept; i++) {
    const e = live[i], a = shapes[e.s], b = shapes[e.s + 1]
    const f = reach === Infinity ? 1 : Math.min(1, Math.max(0, (reach - e.d) / FADE_BAND))
    data[LEAD_SHAPES + i].set(e.cx + e.ox, e.cz + e.oz, e.r + reachOut, f * f * (3 - 2 * f))
    data[LEAD_RANGES + i].set(slot, slot + b - a, 0, 0)
    for (let c = a; c < b; c++, slot++) {
      const k = c * 5
      data[LEAD_ENDS + slot].set(caps[k] + e.ox, caps[k + 1] + e.oz, caps[k + 2] + e.ox, caps[k + 3] + e.oz)
      data[LEAD_RADII + slot].set(caps[k + 4], 0, 0, 0)
    }
  }
  leadShapeCount.value = kept
  leadSea.value = Number.isFinite(sea) ? sea : NO_SEA_LEVEL
}

// The ragged edge's integer hash needs u32 operators the TSL typings do not carry.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any
/** The ragged edge's lattice value, the u32 twin of seaLeads.ts raggedHash. */
const raggedHashNode = (i: N, j: N, s: N): N => {
  const h0 = i.mul(uint(0x27d4eb2d)).bitXor(j.mul(uint(0x165667b1))).bitXor(s).toVar()
  const h1 = h0.bitXor(h0.shiftRight(uint(15))).mul(uint(0x2c1b3c6d)).toVar()
  const h2 = h1.bitXor(h1.shiftRight(uint(12))).mul(uint(0x297a2d39)).toVar()
  const h3 = h2.bitXor(h2.shiftRight(uint(15)))
  return float(h3.shiftRight(uint(8))).mul(2 / 16777216).sub(1)
}

/** One octave of the ragged edge at tile point `w`: `n` cells across a tile of `size`. One function, so a shader holds it once and not once per corner. */
const raggedOctave = Fn(([w, size, n, seed]: [N, N, N, N]) => {
  const ni = n.toInt(), s = seed.toUint()
  const g = w.add(size.mul(0.5)).div(size.div(n)).toVar()
  const f0: N = floor(g).toVar()
  const u: N = g.sub(f0).toVar()
  const sm = u.mul(u).mul(float(3).sub(u.mul(2))).toVar()
  const i0 = f0.x.toInt().mod(ni).toVar(), j0 = f0.y.toInt().mod(ni).toVar()
  const i1 = i0.add(1).mod(ni).toUint(), j1 = j0.add(1).mod(ni).toUint()
  const a = raggedHashNode(i0.toUint(), j0.toUint(), s), b = raggedHashNode(i1, j0.toUint(), s)
  const c = raggedHashNode(i0.toUint(), j1, s), d = raggedHashNode(i1, j1, s)
  return mix(mix(a, b, sm.x), mix(c, d, sm.x), sm.y)
}).setLayout({ name: 'raggedOctave', type: 'float', inputs: [{ name: 'w', type: 'vec2' }, { name: 'size', type: 'float' }, { name: 'n', type: 'float' }, { name: 'seed', type: 'float' }] }) as N

/** The ragged edge's wobble at world point p, metres before its scale: seaLeads.ts raggedNoise, step for step. */
const raggedNode = (p: N): N => {
  const size = leadRaggedCells.w
  // Onto the tile, as leadEdgeAt wraps its point.
  const w = p.sub(floor(p.add(size.mul(0.5)).div(size)).mul(size)).toVar()
  const cells: N[] = [leadRaggedCells.x, leadRaggedCells.y, leadRaggedCells.z]
  const seeds: N[] = [leadRagged.x, leadRagged.y, leadRagged.z]
  let sum: N = float(0)
  for (let k = 0; k < RAGGED_OCTAVES.length; k++) sum = sum.add(raggedOctave(w, size, cells[k], seeds[k]).mul(RAGGED_OCTAVES[k][0]))
  return sum
}

/**
 * Signed distance to the nearest lead's outer shelf edge, metres (+ on the ice; LOOK_REACH with none
 * near), ragged edge included. A fragment in a square no lead reaches (LEAD_CELLS) stops after one read.
 * In a marked square, one squared-distance test per lead rejects every lead whose rim cannot reach it (the
 * reject circles are grown by the ragged edge's reach). The ragged edge's wobble is worked
 * once, after the nearest capsule is found, and only for a fragment near enough a rim to need it.
 */
const leadEdge = Fn(([p]: [N]) => {
  const reachOut = float(LOOK_REACH).add(leadRagged.w.mul(RAGGED_AMP)).toVar()
  const out = float(LOOK_REACH).toVar()
  const size = leadRaggedCells.w
  const on = p.div(size).add(0.5).toVar()
  const at = on.sub(floor(on)).mul(NEAR_CELLS).toVar()
  // One number at a time: toInt of a pair keeps only its x.
  const column = at.x.toInt().min(NEAR_CELLS - 1).toVar(), line = at.y.toInt().min(NEAR_CELLS - 1)
  const row = leadSlot(line, LEAD_CELLS).toVar()
  const word = select(column.lessThan(32), select(column.lessThan(16), row.x, row.y), select(column.lessThan(48), row.z, row.w))
  const occupied = word.toUint().shiftRight(column.toUint().bitAnd(uint(15))).bitAnd(uint(1)).equal(uint(1))
  If(glacialShoreDetail().greaterThan(0).and(occupied), () => {
  const bestRaw = reachOut.toVar()
  const bestW = float(1).toVar()
  // Named counters (#775): nested TSL loops otherwise both declare `i` and the inner one corrupts the outer.
  Loop({ start: 0, end: leadShapeCount, type: 'int', condition: '<', name: 'leadShape' } as never, (inputs: unknown) => {
    const { leadShape } = inputs as { leadShape: THREE.Node<'int'> }
    const shape = leadSlot(leadShape, LEAD_SHAPES)
    const off = p.sub(shape.xy)
    If(dot(off, off).lessThan(shape.z.mul(shape.z)), () => {
      const range = leadSlot(leadShape, LEAD_RANGES)
      Loop({ start: range.x.toInt(), end: range.y.toInt(), type: 'int', condition: '<', name: 'leadCap' } as never, (inputs: unknown) => {
        const c = (inputs as { leadCap: THREE.Node<'int'> }).leadCap
        const e = leadSlot(c, LEAD_ENDS)
        const a = e.xy, ab = e.zw.sub(a)
        const ap = p.sub(a)
        const t = dot(ap, ab).div(dot(ab, ab).max(1e-6)).clamp(0, 1)
        const d = ap.sub(ab.mul(t)).length().sub(leadSlot(c, LEAD_RADII).x)
        If(d.lessThan(bestRaw), () => { bestRaw.assign(d); bestW.assign(shape.w) })
      })
    })
  })
  // A lead fading out at the edge of the kept set reads as plain ice by its weight (shape.w).
  If(bestRaw.lessThan(reachOut), () => {
    const edge = bestRaw.add(raggedNode(p).mul(leadRagged.w))
    out.assign(min(float(LOOK_REACH), mix(float(LOOK_REACH), edge, bestW)))
  })
  })
  return out
})

/**
 * The same edge distance the ice and the lead water draw with, worked on the CPU from the uniforms
 * as they stand (the same reject, slots, ragged edge and arithmetic as `leadEdge`): for tests, which
 * hold that what is drawn open is what the physics calls water.
 */
export function seaLeadEdgeFromSlots(x: number, z: number): number {
  const rag = leadRagged.value, rc = leadRaggedCells.value
  const reachOut = LOOK_REACH + rag.w * RAGGED_AMP
  const data = leadData.array as THREE.Vector4[]
  const ox = x / rc.w + 0.5, oz = z / rc.w + 0.5
  const i = Math.min(NEAR_CELLS - 1, Math.floor((ox - Math.floor(ox)) * NEAR_CELLS)), j = Math.min(NEAR_CELLS - 1, Math.floor((oz - Math.floor(oz)) * NEAR_CELLS))
  if (!((data[LEAD_CELLS + j].getComponent(i >> 4) >> (i & 15)) & 1)) return LOOK_REACH
  let bestRaw = reachOut, bestW = 1
  for (let i = 0; i < (leadShapeCount.value as number); i++) {
    const sh = data[LEAD_SHAPES + i], range = data[LEAD_RANGES + i]
    if (!((x - sh.x) ** 2 + (z - sh.y) ** 2 < sh.z * sh.z)) continue
    for (let c = range.x; c < range.y; c++) {
      const e = data[LEAD_ENDS + c], abx = e.z - e.x, abz = e.w - e.y, apx = x - e.x, apz = z - e.y
      const t = Math.min(1, Math.max(0, (apx * abx + apz * abz) / Math.max(1e-6, abx * abx + abz * abz)))
      const d = Math.hypot(apx - abx * t, apz - abz * t) - data[LEAD_RADII + c].x
      if (d < bestRaw) { bestRaw = d; bestW = sh.w }
    }
  }
  if (!(bestRaw < reachOut)) return LOOK_REACH
  const size = rc.w
  const wx = x - Math.floor((x + size / 2) / size) * size, wz = z - Math.floor((z + size / 2) / size) * size
  const edge = bestRaw + rag.w * raggedNoise(wx, wz, size, [rc.x, rc.y, rc.z], [rag.x, rag.y, rag.z])
  return Math.min(LOOK_REACH, LOOK_REACH + (edge - LOOK_REACH) * bestW)
}

/**
 * Metres to the lead's edge at this pixel, below 0 where its water is open: the mask of the lead's sea draw
 * (volcanics.ts) and how that water knows its shelf. One value for both: it holds a loop.
 */
export const seaLeadEdgeHere = (): THREE.Node<'float'> => leadEdge(positionWorld.xz).toVar() as unknown as THREE.Node<'float'>

/** Metres from the lead water's surface down to the ice in the line of sight, or the bed (sunkIce.ts), given this pixel's edge distance. */
export function seaLeadIceDepth(edge: THREE.Node<'float'>, eye: THREE.Node<'vec3'>, grazing: THREE.Node<'float'>, bed: THREE.Node<'float'>): THREE.Node<'float'> {
  return sunkIceDepth(at => leadSlot((typeof at === 'number' ? int(at) : at) as THREE.Node<'int'>, LEAD_SLABS), edge, positionWorld.xz, eye, grazing, bed)
}
/** Where the slabs' vec4s are written each frame, and from which index; null where no water reads them (a desktop's sees what is behind it). */
export function seaLeadSlabs(): { data: THREE.Vector4[]; base: number } | null {
  return resolvedQualityProfile() === 'mobile' ? { data: leadData.array as THREE.Vector4[], base: LEAD_SLABS } : null
}

/** Metres of water a desktop's lead takes its marked shelf to lie under (sunkIce.ts LEAD_LIP, the phone's rule too). */
export const leadLipDepth = (edge: THREE.Node<'float'>): THREE.Node<'float'> => { const into = edge.min(0); return into.mul(into).mul(LEAD_LIP) }

let leadsPresent = false
let leadEdgeCpu: (x: number, z: number) => number = () => Infinity
/**
 * Set by the terrain when it plans the leads: whether this world's frozen sea has any (the second
 * sea draw and the shelf exist only then) and the exact signed edge distance (seaLeads.ts leadEdgeAt).
 */
export function setSeaLeads(present: boolean, edgeAt: (x: number, z: number) => number,
  shelf: LeadShelf | null, plan: LeadPlan | null = null, walls: readonly WallTile[] = []): void {
  leadsPresent = present; leadEdgeCpu = edgeAt; leadShelfMesh = shelf; leadRevision++
  currentPlan = present ? plan : null
  leadWalls = present ? walls : []
}
let leadWalls: readonly WallTile[] = []
/** The ice walls at the leads' edges, in tiles (seaLeads.ts leadWallTiles): none without leads. */
export function seaLeadWalls(): readonly WallTile[] { return leadsPresent ? leadWalls : [] }

/** Set on a mesh of the submerged shelf, so the lead edge's material draws it as the shelf and not as a wall. */
export const LEAD_SHELF_MESH = 'leadShelf'

/**
 * The ice at a lead's edge (#892): the wall and, beneath the water, the shelf that slopes away from it.
 *  - wall: blue ice in the face, deepening under the sea, paling to a snow lip at the top;
 *  - shelf: rotten ice, pale blue-green near the surface, going dark as it drops away.
 * One material for both, so a phone compiles one shader for them (#1019). The shelf used to wear the ice sheet's
 * whole look under a mask, which cost it two seconds. Built with the sea's covered preparation.
 */
export function createLeadEdgeMaterial(): THREE.MeshStandardNodeMaterial {
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.3, metalness: 0, side: THREE.DoubleSide })
  material.name = 'sea-lead-edge'
  material.maskNode = glacialLeadMask()
  const shelf = uniform(0).onObjectUpdate(({ object }) => object?.userData[LEAD_SHELF_MESH] ? 1 : 0)
  const h = positionWorld.y.sub(leadSea)
  const face = mix(color(0x1f5c86), color(SEA_ICE.scour), smoothstep(-0.6, 0.05, h))
  const snow = smoothstep(0.12, 0.24, h)
  const wall = mix(face, color(SEA_ICE.floe).mul(1.08), snow)
  const sunk = mix(vec3(0.5, 0.72, 0.78), vec3(0.06, 0.16, 0.22), smoothstep(0, 2.6, h.negate()))
  material.colorNode = mix(wall, sunk, shelf)
  material.roughnessNode = mix(mix(float(0.18), float(0.6), snow), float(0.3), shelf)
  // Under water that reads the frame copy the shelf says that it is one, in the copy's alpha: the lead's water hides the
  // ice (LEAD_LIP) and nothing else, so a hull or a whale over it stays as clear as in any water (#501).
  if (resolvedQualityProfile() === 'desktop') material.outputNode = vec4(output.rgb, mix(float(1), float(WATER_MARK), shelf.mul(waterSceneCopy)))
  return material
}
let currentPlan: LeadPlan | null = null
/** The current world's lead plan (seaLeads.ts), or null: for the animals that live in and beside the leads. */
export function currentSeaLeads(): LeadPlan | null { return currentPlan }
let leadShelfMesh: LeadShelf | null = null
let leadRevision = 0
/** The submerged shelf's mesh data (seaLeads.ts shelfGeometry), or null. */
export function seaLeadShelf(): LeadShelf | null { return leadsPresent ? leadShelfMesh : null }
/** Bumped whenever the leads are planned again, so the sea knows to rebuild its lead water and shelf. */
export function seaLeadRevision(): number { return leadRevision }
export function seaLeadsPresent(): boolean { return leadsPresent }
/** Signed edge distance to the nearest lead, metres (+ on the ice; Infinity with none). */
export function seaLeadEdgeAt(x: number, z: number): number { return leadsPresent ? leadEdgeCpu(x, z) : Infinity }

/**
 * The ice sheet's look, from the driver's seat to the horizon. All generated from world
 * position, no textures:
 *  - floes a few hundred metres across in two whites, the older ice greyer;
 *  - wind-scoured patches of polished blue ice, smoother, so the sun glints off them;
 *  - pressure ridges: bright, rough bands where floes met, tens of metres apart;
 *  - cracks at three scales, the finest a few metres apart, blue, fading with distance
 *    before they could shimmer.
 * Flat and opaque. Drawn on the sea's own meshes, so it follows the window, the apron to the
 * horizon and the planet's curve exactly as the sea does.
 */
const _oldC = new THREE.Color(SEA_ICE.old)
const _floeC = new THREE.Color(SEA_ICE.floe)
const _scourC = new THREE.Color(SEA_ICE.scour)
const _ridgeC = new THREE.Color(SEA_ICE.floe).multiplyScalar(1.06)
const _crackC = new THREE.Color(SEA_ICE.crack)

// Calibration factors matching `shaderF16.ts` `fastNoise3` (`simplex3F16` at 0.5x pos, 0.76x amp).
const ICE_NOISE_SCALE = 0.5
const ICE_NOISE_WEIGHT = 0.76

/**
 * Exact FP32 GLSL ES 3.00 twin of `simplex3F16` (`src/core/shaderF16.ts`) with explicit `highp`
 * unsigned integer hashes so WebGL 2 (including mobile GPUs where fragment `uint` defaults to
 * 16-bit `mediump`) draws the exact same ice cracks as WebGPU (#1243).
 */
const simplex3F32Glsl = glslFn(compact(`
float simplex3F32(vec3 p) {
  float s = (p.x + p.y + p.z) * 0.33333334;
  vec3 i = floor(p + vec3(s));
  float t = (i.x + i.y + i.z) * 0.16666667;
  vec3 x0 = p - i + vec3(t);

  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = vec3(1.0) - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);

  vec3 x1 = x0 - i1 + vec3(0.16666667);
  vec3 x2 = x0 - i2 + vec3(0.33333333);
  vec3 x3 = x0 - vec3(0.5);

  highp uvec3 u0p = uvec3(ivec3(i));
  highp uvec3 i1u = uvec3(ivec3(i1));
  highp uvec3 i2u = uvec3(ivec3(i2));
  highp uint ux = u0p.x;
  highp uint uy = u0p.y;
  highp uint uz = u0p.z;

  highp uint h0 = (ux * 374761393u) ^ (uy * 668265263u) ^ (uz * 2147483647u);
  highp uint h1 = ((ux + i1u.x) * 374761393u) ^ ((uy + i1u.y) * 668265263u) ^ ((uz + i1u.z) * 2147483647u);
  highp uint h2 = ((ux + i2u.x) * 374761393u) ^ ((uy + i2u.y) * 668265263u) ^ ((uz + i2u.z) * 2147483647u);
  highp uint h3 = ((ux + 1u) * 374761393u) ^ ((uy + 1u) * 668265263u) ^ ((uz + 1u) * 2147483647u);

  highp uint k0 = (h0 ^ (h0 >> 13u)) * 1274126177u;
  highp uint k1 = (h1 ^ (h1 >> 13u)) * 1274126177u;
  highp uint k2 = (h2 ^ (h2 >> 13u)) * 1274126177u;
  highp uint k3 = (h3 ^ (h3 >> 13u)) * 1274126177u;

  highp uint b0 = (k0 ^ (k0 >> 16u)) & 15u;
  highp uint b1 = (k1 ^ (k1 >> 16u)) & 15u;
  highp uint b2 = (k2 ^ (k2 >> 16u)) & 15u;
  highp uint b3 = (k3 ^ (k3 >> 16u)) & 15u;

  float u0 = b0 < 8u ? x0.x : x0.y;
  float v0 = b0 < 4u ? x0.y : (b0 == 12u || b0 == 14u ? x0.x : x0.z);
  float d0 = ((b0 & 1u) != 0u ? -u0 : u0) + ((b0 & 2u) != 0u ? -v0 : v0);

  float u1 = b1 < 8u ? x1.x : x1.y;
  float v1 = b1 < 4u ? x1.y : (b1 == 12u || b1 == 14u ? x1.x : x1.z);
  float d1 = ((b1 & 1u) != 0u ? -u1 : u1) + ((b1 & 2u) != 0u ? -v1 : v1);

  float u2 = b2 < 8u ? x2.x : x2.y;
  float v2 = b2 < 4u ? x2.y : (b2 == 12u || b2 == 14u ? x2.x : x2.z);
  float d2 = ((b2 & 1u) != 0u ? -u2 : u2) + ((b2 & 2u) != 0u ? -v2 : v2);

  float u3 = b3 < 8u ? x3.x : x3.y;
  float v3 = b3 < 4u ? x3.y : (b3 == 12u || b3 == 14u ? x3.x : x3.z);
  float d3 = ((b3 & 1u) != 0u ? -u3 : u3) + ((b3 & 2u) != 0u ? -v3 : v3);

  vec4 m = max(vec4(0.6) - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), vec4(0.0));
  vec4 m2 = m * m;
  vec4 m4 = m2 * m2;
  return dot(m4, vec4(d0, d1, d2, d3)) * 32.0;
}
`))

/**
 * Ice-sheet noise (#1243): keeps `fastNoise3` (`simplex3F16`) on WebGPU with hardware `shader-f16`,
 * and evaluates the exact same 3D simplex pattern in FP32 on WebGPU without `shader-f16` and on
 * WebGL 2 so two friends on different devices see identical ice cracks. Other surfaces keep
 * `fastNoise3`'s default fallback untouched.
 */
export function iceNoise3(p: N): THREE.Node<'float'> {
  return fastNoise3(p, (v: N) =>
    Fn((_: unknown[], builder: N) => {
      const scaled = vec3(v).mul(ICE_NOISE_SCALE)
      const isWgsl = typeof builder?.enableDirective === 'function' && builder.renderer?.backend?.isWebGPUBackend !== false
      const raw = isWgsl ? simplex3F32Wgsl({ p: scaled }) : simplex3F32Glsl({ p: scaled })
      return (raw as N).mul(ICE_NOISE_WEIGHT)
    })(),
  )
}

const seaIceBlendF16 = wgslFn(`
fn seaIceBlendF16(floeMixIn: f32, scourIn: f32, ridgeIn: f32, cracksIn: f32, grainIn: f32) -> vec4<f32> {
  let oldC = vec3<f16>(${_oldC.r.toFixed(5)}h, ${_oldC.g.toFixed(5)}h, ${_oldC.b.toFixed(5)}h);
  let floeC = vec3<f16>(${_floeC.r.toFixed(5)}h, ${_floeC.g.toFixed(5)}h, ${_floeC.b.toFixed(5)}h);
  let scourC = vec3<f16>(${_scourC.r.toFixed(5)}h, ${_scourC.g.toFixed(5)}h, ${_scourC.b.toFixed(5)}h);
  let ridgeC = vec3<f16>(${_ridgeC.r.toFixed(5)}h, ${_ridgeC.g.toFixed(5)}h, ${_ridgeC.b.toFixed(5)}h);
  let crackC = vec3<f16>(${_crackC.r.toFixed(5)}h, ${_crackC.g.toFixed(5)}h, ${_crackC.b.toFixed(5)}h);
  let scour = f16(scourIn);
  let ridge = f16(ridgeIn);
  let cracks = f16(cracksIn);
  var ice = mix(oldC, floeC, f16(floeMixIn));
  ice = mix(ice, scourC, scour * 0.75h);
  ice = mix(ice, ridgeC, ridge);
  let col = mix(ice + vec3<f16>(f16(grainIn)), crackC, cracks * 0.8h);
  let rough = mix(0.42h, 0.12h, scour) + ridge * 0.35h + cracks * 0.3h;
  return vec4<f32>(vec3<f32>(col), f32(rough));
}
`)

/**
 * `leads: false` makes ice that is never cut by the open leads: a floe floating in one (#1019) is
 * the same ice, drawn whole. It is its own pipeline; prepare it under the loading cover.
 */
export function createSeaIceMaterial(options: { clipmap?: boolean; leads?: boolean } = {}): THREE.MeshStandardNodeMaterial {
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.4, metalness: 0 })
  material.name = 'sea-ice'
  const setupOutput = material.setupOutput
  material.setupOutput = function (builder, output) {
    return setupOutput.call(this, builder, glacialSurface(output))
  }
  // The sheet floats on the sea and river ice lies above it: no light through water ever falls on either.
  material.userData.neverSubmerged = true
  const cut = options.leads !== false
  // The rings' ice and the plain ice (the apron, a frozen lake) are two materials, each with its own
  // `isClipmap` below, so each needs its own build of this graph: one handed the other's would read
  // the other's flag and place its points wrongly. They were kept apart only by the rings' geometry
  // lacking `groundHeight`. The key says it outright. It names the build, not the shader: the two
  // still write the same text and share one pipeline, so the flag in the key compiles nothing more.
  const glint = presetCell(seaIceGlint.def.id, levelNumber(qualityLevel.value)) === 1 && !flashSwitches.seaIceGlint0
  const key = (cut ? 'sea-ice' : 'sea-ice-whole') + (options.clipmap ? ':rings' : '') + (glint ? ':glint' : '')
  material.customProgramCacheKey = () => key
  // Uniform-branch clipmap vs plain mesh geometry so the sea-ice horizon apron and clipmap rings
  // share one vertex/fragment program and WebGPU pipeline instead of compiling two ~39 KB copies.
  const isClipmap = uniform(options.clipmap ? 1 : 0)
  const grid = clipmapNodes()
  material.positionNode = select(isClipmap.greaterThan(0.5), vec3(grid.local.x, 0, grid.local.y), positionLocal)
  const p = positionWorld.xz.toVar()
  const hermite = (x: THREE.Node<'float'>, e0: number, invSpan: number): THREE.Node<'float'> =>
    smoothstep(e0, e0 + 1 / invSpan, x)
  const invHermite = (x: THREE.Node<'float'>, e1: number, invSpan: number): THREE.Node<'float'> =>
    float(1).sub(hermite(x, e1, invSpan))
  const at = (scale: number, salt: number) => iceNoise3(vec3(p.x.mul(scale), float(salt), p.y.mul(scale)))
  // How far away: fine detail fades out by 160 m, before it is smaller than a pixel; evaluate per vertex.
  const near = Fn(() => {
    const out = float(0).toVar()
    const dVec = positionWorld.sub(cameraPosition)
    const d2 = dot(dVec, dVec).toVar()
    If(d2.lessThan(25600), () => {
      If(d2.greaterThan(1600), () => {
        out.assign(invHermite(d2.sqrt(), 40, 1 / 120))
      }).Else(() => {
        out.assign(1)
      })
    })
    return out
  })().toVarying('vIceNear')
  const floeMix = Fn(() => {
    const f = at(0.006, 0.5).toVar()
    const out = float(0).toVar()
    If(f.greaterThan(-0.4), () => {
      If(f.lessThan(0.4), () => { out.assign(hermite(f, -0.4, 1.25)) }).Else(() => { out.assign(1) })
    })
    return out
  })()
  // Exact range bounds for secondary noise octaves (mx_noise_float in [-1, 1]):
  // skip fine warp/detail octaves where the coarse octave alone determines 0 or 1.
  const scour = Fn(() => {
    const a = at(0.018, 5.2).toVar()
    const out = float(0).toVar()
    // Exact range bounds for secondary octave (mx_noise_float in [-1, 1]):
    // a <= -0.15 => always 0; a >= 0.70 => always 1; evaluate fine noise + smoothstep only in between.
    If(a.greaterThan(-0.151), () => {
      If(a.lessThan(0.701), () => {
        const s = a.add(at(0.07, 6.1).mul(0.3)).toVar()
        If(s.greaterThan(0.15), () => {
          If(s.lessThan(0.4), () => { out.assign(hermite(s, 0.15, 4)) }).Else(() => { out.assign(1) })
        })
      }).Else(() => {
        out.assign(1)
      })
    })
    return out
  })().toVar()
  const ridge = Fn(() => {
    const a = at(0.011, 2.4).toVar()
    const out = float(0).toVar()
    If(abs(a).lessThan(0.261), () => {
      const d = abs(a.add(at(0.05, 4.4).mul(0.2))).toVar()
      If(d.lessThan(0.06), () => { out.assign(invHermite(d, 0, 1 / 0.06).mul(0.8)) })
    })
    return out
  })().toVar()
  // Pack all three crack scales and near grain into one Fn so saturated primary/secondary cracks
  // short-circuit finer crack scales that cannot win max().
  const cracksAndGrain = Fn(() => {
    const c = float(0).toVar()
    const g = float(0).toVar()
    const a1 = at(0.009, 3.7).toVar()
    If(abs(a1).lessThan(0.211), () => {
      const d1 = abs(a1.add(at(0.045, 4.7).mul(0.18))).toVar()
      If(d1.lessThan(0.03), () => { c.assign(invHermite(d1, 0, 1 / 0.03)) })
    })
    If(c.lessThan(0.8), () => {
      const a2 = at(0.045, 8.3).toVar()
      If(abs(a2).lessThan(0.206), () => {
        const d2 = abs(a2.add(at(0.225, 9.3).mul(0.18))).toVar()
        If(d2.lessThan(0.025), () => {
          const c2 = invHermite(d2, 0, 40).mul(0.8).toVar()
          If(c2.greaterThan(c), () => { c.assign(c2) })
        })
      })
    })
    const n = near.toVar()
    If(n.greaterThan(0.001), () => {
      const maxNearCrack = n.mul(0.7).toVar()
      If(c.lessThan(maxNearCrack), () => {
        const a3 = at(0.16, 11.9).toVar()
        If(abs(a3).lessThan(0.211), () => {
          const d3 = abs(a3.add(at(0.8, 12.9).mul(0.18))).toVar()
          If(d3.lessThan(0.03), () => {
            const c3 = invHermite(d3, 0, 1 / 0.03).mul(maxNearCrack).toVar()
            If(c3.greaterThan(c), () => { c.assign(c3) })
          })
        })
      })
      g.assign(at(0.9, 1.3).mul(0.035).mul(n))
    })
    return vec2(c, g)
  })().toVar()
  const grain = cracksAndGrain.y
  const shore = attribute('iceShore', 'vec2')
  // The last participating sea ring fades out as it collapses onto the
  // offshore grid. Lose the narrow shore strokes before the orbital blend ends.
  const shoreDetail = glacialShoreDetail()
  const strength = select(isClipmap.greaterThan(0.5),
    float(1).sub(smoothstep(4, 8, grid.fadeCell)), float(1)).toVarying('vIceShoreFade')
  const mobile = resolvedQualityProfile() === 'mobile'
  const margin = Fn(() => {
    const out = vec3(0).toVar()
    const d = shore.x.mul(SHORE_REACH).max(0).toVar()
    If(d.lessThan(6).and(strength.greaterThan(0)).and(shoreDetail.greaterThan(0)), () => {
      const q = shadeAt(positionWorld).xz
      const u = dot(q, vec2(...ZONE_WIND)), v = dot(q, vec2(-ZONE_WIND[1], ZONE_WIND[0]))
      const gust = iceNoise3(vec3(u.mul(0.125), v.mul(0.36), 14.5)).toVar()
      // The existing grain already fades with distance. Avoid a second
      // close noise octave on phones and beyond the near detail range.
      const fleck = grain.mul(13).toVar()
      if (!mobile) If(near.greaterThan(0), () => {
        fleck.addAssign(iceNoise3(vec3(q.mul(5.3), 31.7)).mul(near).mul(0.38))
      })
      // Long wind streaks survive the loss of near grain in the orbit view.
      // Break the edge over tens of metres, independently of the bank slope.
      const tongue = float(0).toVar()
      If(isClipmap.lessThan(0.5), () => {
        const drift = iceNoise3(vec3(u.mul(0.043), v.mul(0.118), 68.7))
        tongue.assign(smoothstep(-0.32, 0.38, drift.add(shore.y.mul(0.26))))
      })
      const width = shore.y.mul(3.3).add(gust.mul(5.2)).add(fleck.mul(1.7)).add(1.3)
        .add(tongue.mul(3)).clamp(0.25, 5.8).toVar()
      const cover = shore.y.mul(0.7).add(0.3).max(tongue)
      const powder = float(1).sub(smoothstep(width.mul(0.23), width, d)).mul(cover)
      const frostWidth = gust.mul(2.3).add(fleck).add(1.45).add(tongue.mul(2.3)).clamp(0.32, 4.9)
      const frost = float(1).sub(smoothstep(0.08, frostWidth, d))
      const contact = float(1).sub(smoothstep(0.06, 0.62, d))
      out.assign(vec3(frost, powder.max(contact), fleck.mul(float(1).sub(contact))).mul(strength).mul(shoreDetail))
    })
    return out
  })().toVar()
  const burial = margin.x.max(margin.y).toVar()
  // Blue fracture lines can survive the lead itself and outline the distant ocean.
  const cracks = cracksAndGrain.x.mul(float(1).sub(burial).pow2()).mul(shoreDetail)
  const iceSurface = (Fn((_: unknown[], builder: THREE.NodeBuilder) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return seaIceBlendF16({ floeMixIn: floeMix, scourIn: scour, ridgeIn: ridge, cracksIn: cracks, grainIn: grain })
    }
    const floeCol = color(SEA_ICE.floe)
    const ridgeCol = color(new THREE.Color(SEA_ICE.floe).multiplyScalar(1.06))
    let ice = mix(color(SEA_ICE.old), floeCol, floeMix)
    ice = mix(ice, color(SEA_ICE.scour), scour.mul(0.75))
    ice = mix(ice, ridgeCol, ridge)
    const col = mix(ice.add(vec3(grain)), color(SEA_ICE.crack), cracks.mul(0.8))
    const rough = mix(float(0.42), float(0.12), scour).add(ridge.mul(0.35)).add(cracks.mul(0.3))
    return vec4(col, rough)
  })() as THREE.Node<'vec4'>).toVar()
  const cloudy = vec3(0.58, 0.72, 0.83).add(margin.z.mul(0.17))
  const packed = vec3(...SHORE_SNOW).add(margin.z.mul(0.105))
  const iceColour = mix(mix(iceSurface.xyz, cloudy, margin.x), packed, margin.y)
  const iceRough = mix(iceSurface.w, mix(0.43, SHORE_ROUGHNESS, margin.y), burial)
  // Open leads (#892). The signed distance to a lead's outer edge, metres (+ on the ice), from the
  // same capsules the collider and the water use. Where it is negative the sheet has a real hole:
  // the ice is not drawn and the real sea surface (a second, masked sea draw, volcanics.ts) shows
  // there, with the shelf and the wall as meshes of their own (createLeadEdgeMaterial). On the ice:
  // a thin dark wet line at the edge and a few metres of brash and snow along the lip, broken up by
  // the ice's own grain.
  // The sheet is level, so the low sun stood on wind-scoured ice as one burnt white egg (#1509).
  // Its own grain leans the surface a little to and from the eye, for the lights' highlights alone.
  // Leaning the shading and the sky's mirror image too made the ice read as rippled water.
  // Of 4, 8, 12 and 16, only 16 burnt less than level ice in all twelve low sun views, driving included.
  // Keep the original node weight on level ice so its whole lighting graph stays unchanged.
  const facet = glint ? () => normalViewGeometry.add(positionViewDirection.mul(grain.mul(16))).normalize() : undefined
  const weight = glint ? ICE_SHARE : float(ICE_SHARE)
  if (!cut) {
    // Whole ice (a floe): no hole, no rim, no shelf; the ice's own look only.
    material.colorNode = iceColour
    material.roughnessNode = iceRough
    useSubsurfaceLighting(material, weight, SNOW_TINT, true, facet)
    return material
  }
  const sdRaw = leadEdge(positionWorld.xz).toVar()
  // As the wall and water dither away, fill precisely those pixels with the
  // unbroken sheet. Their different depths otherwise leave a thin black seam.
  material.maskNode = sdRaw.greaterThanEqual(0).or(glacialLeadMask().not())
  const sd = sdRaw.add(grain.mul(18)).max(0).toVar()
  const wetLine = float(1).sub(smoothstep(0.1, 0.9, sd)).mul(shoreDetail)
  const lip = smoothstep(0.4, 1.4, sd).mul(float(1).sub(smoothstep(2.5, 6, sd))).mul(shoreDetail)
  material.colorNode = mix(mix(iceColour, vec3(...SHORE_SNOW).mul(1.04), lip.mul(0.75)), vec3(0.3, 0.38, 0.44), wetLine.mul(0.8))
  // Polished blue ice is smooth and catches the sun; ridges and cracks are rough.
  material.roughnessNode = mix(iceRough, float(0.62), lip.mul(0.6))
  // A hall spring freezes as one disc. Its tag keeps the cave minimum off
  // outdoor ice without sampling the cave grid in this shader (#1555).
  const hall = uniform(0).onObjectUpdate(({ object }) => object instanceof THREE.Mesh && object.geometry.userData.hallIce ? 1 : 0)
  const facing = normalViewGeometry.dot(positionViewDirection).clamp(0, 1)
  // The lid scatters the same blue light as the surrounding ice. Its own
  // pigment keeps the cracks visible even with the headlights off.
  const scattered = iceColour.mul(vec3(...ICE_HALL_BASE_RGB))
  material.emissiveNode = caveMinimumRadiance.add(scattered).mul(facing.mul(1 - CAVE_MIN_EDGE).add(CAVE_MIN_EDGE)).mul(hall)
  // Sea ice glows pale where the sun skims it (issue 430). Nothing with terrain.subsurfaceLook off.
  useSubsurfaceLighting(material, weight, SNOW_TINT, true, facet)
  return material
}
