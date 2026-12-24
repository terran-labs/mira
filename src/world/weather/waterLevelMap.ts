/**
 * Where the air ends over inland water (#631, audit row A7).
 *
 * The owner's rule for water: same water, same optics, same atmosphere. The volume of lit mist the
 * post chain adds (froxel fog) must stop where a sight line meets water, as #612 made it stop at the
 * sea's surface. The sea is a sphere and its stop is analytic (water/seaShield.ts). Lakes, pools and
 * rivers are not, so they stop by this map: the inland water's surface at rest over the world tile,
 * sampled once when the terrain is built, from the same analytic bodies the physics floats on
 * (ProceduralTerrain.liquidLevelAt).
 *
 * Per cell, half float: the inland surface's height, or SEA (the sea; its stop stays the sphere), or
 * DRY (no water, or ice: ice is opaque and the air ends at it by depth). The post chain samples it once
 * per pixel at the flat place behind the pixel, only where the froxel volume is drawn (Cinematic and
 * Ultra), and stops the air where the sight line crosses that level's shell. A dry or sea cell never
 * shortens the air path, so the sea's result is #612's exactly.
 *
 * Built in the terrain's covered rebuild (never in view); 512 x 512 on any tile, 512 KB of half floats.
 *
 * The same pass builds the water field (#563): per cell, the level of the water that owns it and that
 * water's depth there (level less ground), both 32-bit, so any consumer can ask where any water's
 * surface is and whether a point is under it, wherever the camera is, at any altitude. Sea cells carry
 * the sea's level (offset by FIELD_SEA_OFFSET to mark the sea, whose waves differ). A dry cell within
 * FIELD_REACH cells of water carries the highest neighbouring level, so a level blends smoothly up to and
 * past every shore and the shore itself falls where the blended depth crosses zero: a bank or a ridge
 * whose ground stands above that level reads dry, however close the water. Farther dry cells are
 * FIELD_DRY. 512 x 512 x 2 floats: 2 MB. Read with whole-texel loads only (water/localSurface.ts), so
 * no float filtering is needed on any device.
 */
import * as THREE from 'three/webgpu'
import { If, atan, float, fract, length, max, renderGroup, select, sqrt, texture, uniform, vec2, vec3 } from 'three/tsl'
import { deferTextureDispose, stampSwappableTexture } from '../../core/textureLifecycle'
import { curveRadiusNode, curveStateNode } from '../curve'

type N = any // TSL node

/** Cells per side, on any tile. 4 m cells on a 2048 m tile: narrow rivers still land in a cell. */
export const WATER_LEVEL_RES = 512
/** Codes beyond any surface height a world can hold. */
export const WATER_LEVEL_SEA = 60000
export const WATER_LEVEL_DRY = -60000
/** Past this distance a pixel has no bed behind it (the far plane): the sea's sphere alone stops the air. */
export const WATER_LEVEL_BEDLESS = 1e5

const dryTexel = new Uint16Array([THREE.DataUtils.toHalfFloat(WATER_LEVEL_DRY)])
const placeholder = new THREE.DataTexture(dryTexel, 1, 1, THREE.RedFormat, THREE.HalfFloatType)
placeholder.needsUpdate = true
let current: THREE.DataTexture = placeholder
let currentRes = 1

/** Marks a sea cell's level in the water field: level + FIELD_SEA_OFFSET. */
export const FIELD_SEA_OFFSET = 16384
/** A water field cell with no water within FIELD_REACH cells. */
export const FIELD_DRY = -16384
/** Cells a level reaches past the water's edge, over the dry ground beside it. */
export const FIELD_REACH = 2
const fieldPlaceholder = new THREE.DataTexture(new Float32Array([FIELD_DRY, -1e4]), 1, 1, THREE.RGFormat, THREE.FloatType)
fieldPlaceholder.needsUpdate = true
let fieldCurrent: THREE.DataTexture = fieldPlaceholder
let fieldCurrentRes = 1
/** The water field's texture node (whole-texel loads only): its value is swapped when a world is built. */
export const waterFieldTex: N = texture(fieldPlaceholder)
/** The live water field: texture, tile size, cells per side, and the highest and lowest level in it. */
export const waterField = { texture: fieldPlaceholder as THREE.DataTexture, size: 0, res: 1, live: false, maxLevel: -1e9, seaLevel: -Infinity }

/** The map's texture node: its value is swapped when a world is built, so no shader is rebuilt for it. */
const levelTex: N = texture(placeholder)
/** 1 / tile size, and 1 while a map with inland water is live. Plain floats: a vector uniform read inside a
 * laid-out shader function was declared as a scalar after a quality change (WGSL "cannot index into f32"). */
const frameValue = { invSize: 0, on: 0 }
const levelInvSize: N = uniform(0).setGroup(renderGroup).onRenderUpdate(() => frameValue.invSize)
const levelOn: N = uniform(0).setGroup(renderGroup).onRenderUpdate(() => frameValue.on)

function texelOf(level: number, ground: number, sea: number): number {
  if (!(level > ground)) return WATER_LEVEL_DRY
  if (level <= sea + 1e-3) return WATER_LEVEL_SEA
  return level
}

/** The inland water's bounding box (flat world): outside it every cell is the sea or dry by the ground alone. */
export interface InlandBounds { any: boolean; minX: number; maxX: number; minZ: number; maxZ: number }

/** Work per slice before the build yields, ms, checked every WATER_LEVEL_CHECK_CELLS cells: a Swamp world's rivers made 8-row bands take up to 60 ms. */
export const WATER_LEVEL_SLICE_MS = 3
export const WATER_LEVEL_CHECK_CELLS = 64

/**
 * Build the map for a tile `size` metres across from `levelAt` (the liquid surface at rest, -Infinity
 * under ice) and `groundAt`, yielding once about `sliceMs` of work has elapsed so the terrain's sliced
 * rebuild never carries it in one long frame. Inside `bounds`, pass the exact ground sample to
 * `levelAt` before yielding. Outside, the ground alone distinguishes sea from dry land.
 * The map goes live when the last row is built. Returns the total milliseconds of work,
 * excluding the time between slices.
 */
export function* buildWaterLevelMapSteps(size: number, sea: number, levelAt: (x: number, z: number, ground: number) => number,
  groundAt: (x: number, z: number) => number, bounds: InlandBounds | null = null, res = WATER_LEVEL_RES,
  stats?: { totalMs: number; longestSliceMs: number; slices: number }, isCurrent: () => boolean = () => true,
  sliceMs = WATER_LEVEL_SLICE_MS): Generator<void, number> {
  const data = new Uint16Array(res * res)
  const cell = size / res, half = size / 2
  const seaHalf = THREE.DataUtils.toHalfFloat(WATER_LEVEL_SEA), dryHalf = THREE.DataUtils.toHalfFloat(WATER_LEVEL_DRY)
  // The water field: (level, depth) per cell, then levels carried FIELD_REACH cells over dry ground.
  const field = new Float32Array(res * res * 2)
  // Ground per cell, for the spread's depths. Freed with the build.
  const grounds = new Float32Array(res * res)
  let wet = 0, work = 0, longest = 0, slices = 0
  let sliceStart = performance.now()
  let sinceCheck = 0
  for (let j = 0; j < res; j++) {
    const z = -half + (j + 0.5) * cell
    // No bounds: every cell asks the level. Bounds with nothing inland: none does.
    const rowIn = bounds === null || (bounds.any && z >= bounds.minZ && z <= bounds.maxZ)
    for (let i = 0; i < res; i++) {
      const x = -half + (i + 0.5) * cell
      const ground = groundAt(x, z)
      if (rowIn && (bounds === null || (x >= bounds.minX && x <= bounds.maxX))) {
        const v = texelOf(levelAt(x, z, ground), ground, sea)
        if (v !== WATER_LEVEL_DRY && v !== WATER_LEVEL_SEA) wet++
        data[j * res + i] = THREE.DataUtils.toHalfFloat(v)
        fillField(field, grounds, j * res + i, v, ground, sea)
      } else {
        data[j * res + i] = sea > ground ? seaHalf : dryHalf
        fillField(field, grounds, j * res + i, sea > ground ? WATER_LEVEL_SEA : WATER_LEVEL_DRY, ground, sea)
      }
      // Yield on elapsed work, not on a row count: inland rows can cost ten times dry ones.
      if (++sinceCheck >= WATER_LEVEL_CHECK_CELLS) {
        sinceCheck = 0
        const ms = performance.now() - sliceStart
        if (ms >= sliceMs && !(j === res - 1 && i === res - 1)) {
          work += ms; longest = Math.max(longest, ms); slices++
          yield
          sliceStart = performance.now()
        }
      }
    }
  }
  { const ms = performance.now() - sliceStart; work += ms; longest = Math.max(longest, ms); slices++ }
  // Carry each level over the dry ground beside it, one ring of cells a pass, a row band a slice.
  const reach = { max: -1e9, wetCells: 0 }
  sliceStart = performance.now()
  for (const _ of spreadFieldSteps(field, res, grounds, reach)) {
    const ms = performance.now() - sliceStart
    if (ms >= sliceMs) { work += ms; longest = Math.max(longest, ms); slices++; yield; sliceStart = performance.now() }
  }
  { const ms = performance.now() - sliceStart; work += ms; longest = Math.max(longest, ms); slices++ }
  // A newer world's build may have started meanwhile: a stale map never goes live.
  if (!isCurrent()) return work
  // Reuse the backing GPU textures in place whenever resolution matches (always 512 in play) so
  // world switches never destroy or rebind GPU textures across surviving render contexts.
  if (current !== placeholder && currentRes === res) {
    ;(current.image.data as Uint16Array).set(data)
    current.needsUpdate = true
  } else {
    const map = new THREE.DataTexture(data, res, res, THREE.RedFormat, THREE.HalfFloatType)
    // Codes must never blend into heights: nearest cells only.
    map.magFilter = map.minFilter = THREE.NearestFilter
    map.wrapS = map.wrapT = THREE.RepeatWrapping
    map.name = 'Water level map'
    stampSwappableTexture(map)
    const old = current
    current = map
    currentRes = res
    levelTex.value = map
    if (old !== placeholder) deferTextureDispose(old)
  }
  frameValue.invSize = 1 / size; frameValue.on = wet > 0 ? 1 : 0
  if (fieldCurrent !== fieldPlaceholder && fieldCurrentRes === res) {
    ;(fieldCurrent.image.data as Float32Array).set(field)
    fieldCurrent.needsUpdate = true
  } else {
    const fieldMap = new THREE.DataTexture(field, res, res, THREE.RGFormat, THREE.FloatType)
    fieldMap.magFilter = fieldMap.minFilter = THREE.NearestFilter
    fieldMap.wrapS = fieldMap.wrapT = THREE.RepeatWrapping
    fieldMap.generateMipmaps = false
    fieldMap.name = 'Water field map'
    stampSwappableTexture(fieldMap)
    const oldField = fieldCurrent
    fieldCurrent = fieldMap
    fieldCurrentRes = res
    waterFieldTex.value = fieldMap
    if (oldField !== fieldPlaceholder) deferTextureDispose(oldField)
  }
  Object.assign(waterField, { texture: fieldCurrent, size, res, live: reach.wetCells > 0, maxLevel: reach.max, seaLevel: sea })
  if (stats) { stats.totalMs = work; stats.longestSliceMs = longest; stats.slices = slices }
  lastBuild.totalMs = work; lastBuild.longestSliceMs = longest; lastBuild.slices = slices
  try { performance.mark('mira:water-level-map', { detail: { ...lastBuild, res, wet } }) } catch { /* Older engines. */ }
  return work
}

/** The live map's cells (half floats), for checks. */
export function waterLevelMapData(): Uint16Array { return current.image.data as Uint16Array }

/** The last build's cost, for Diagnostics and checks: total work, the longest slice and the slice count. */
export const lastBuild = { totalMs: 0, longestSliceMs: 0, slices: 0 }

/** Build the whole map at once (tests and tools). */
export function buildWaterLevelMap(size: number, sea: number, levelAt: (x: number, z: number) => number,
  groundAt: (x: number, z: number) => number, res = WATER_LEVEL_RES, bounds: InlandBounds | null = null): number {
  const steps = buildWaterLevelMapSteps(size, sea, levelAt, groundAt, bounds, res)
  for (let r = steps.next(); ; r = steps.next()) if (r.done) return r.value
}

/** Forget the map (a world torn down). Keep backing GPU textures alive to avoid WebGPU destroyed-texture submits. */
export function clearWaterLevelMap(): void {
  frameValue.invSize = 0; frameValue.on = 0
  Object.assign(waterField, { size: 0, res: fieldCurrentRes, live: false, maxLevel: -1e9, seaLevel: -Infinity })
}

/** One cell of the water field from its map code: the level (sea levels offset), and the depth there. */
function fillField(field: Float32Array, grounds: Float32Array, cell: number, code: number, ground: number, sea: number): void {
  const o = cell * 2
  grounds[cell] = ground
  if (code === WATER_LEVEL_DRY) { field[o] = FIELD_DRY; field[o + 1] = -1e4; return }
  const level = code === WATER_LEVEL_SEA ? sea : code
  field[o] = code === WATER_LEVEL_SEA ? level + FIELD_SEA_OFFSET : level
  field[o + 1] = level - ground
}

/**
 * Carry levels FIELD_REACH cells over dry ground, wrapping across the tile's edges. A dry cell takes the
 * highest level among its eight neighbours that hold one, and its own depth under it (negative where
 * the ground stands above that level). Yields between row bands. Fills `out` with the range of levels.
 */
function* spreadFieldSteps(field: Float32Array, res: number, grounds: Float32Array, out: { max: number; wetCells: number }): Generator<void> {
  const level = (o: number) => { const v = field[o]; return v > FIELD_SEA_OFFSET / 2 ? v - FIELD_SEA_OFFSET : v }
  for (let i = 0; i < res * res; i++) {
    if (field[i * 2] <= FIELD_DRY / 2) continue
    out.wetCells++
    const l = level(i * 2)
    if (l > out.max) out.max = l
  }
  for (let pass = 0; pass < FIELD_REACH; pass++) {
    const prev = field.slice()
    for (let j = 0; j < res; j++) {
      for (let i = 0; i < res; i++) {
        const o = (j * res + i) * 2
        if (prev[o] > FIELD_DRY / 2) continue
        let best = FIELD_DRY, bestRaw = FIELD_DRY
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          if (!di && !dj) continue
          const n = ((((j + dj) % res) + res) % res * res + ((((i + di) % res) + res) % res)) * 2
          const raw = prev[n]
          if (raw <= FIELD_DRY / 2) continue
          const l = raw > FIELD_SEA_OFFSET / 2 ? raw - FIELD_SEA_OFFSET : raw
          if (l > best) { best = l; bestRaw = raw }
        }
        if (bestRaw <= FIELD_DRY / 2) continue
        field[o] = bestRaw
        // An unrelated basin can sit above this dry cell's ground.
        field[o + 1] = Math.min(-0.001, best - grounds[j * res + i])
      }
      if ((j & 31) === 31) yield
    }
  }
}

/**
 * The flat world place behind a drawn point: curve.ts draws the flat tile as a sphere of radius R
 * centred R below the camera's ground point, so the point's angle round that centre is its flat
 * distance over R and its radius less R its height.
 */
export function flatFromDrawn(drawn: N): N {
  const state = curveStateNode as N, R = curveRadiusNode as N
  const out = (drawn as N).toVar() as N
  If(state.z.greaterThan(0), () => {
    const v = drawn.sub(vec3(state.x, R.negate(), state.y)).toVar()
    const across = length(v.xz).max(1e-6).toVar()
    const angle = atan(across, v.y)
    const xz = vec2(state.x, state.y).add(v.xz.div(across).mul(angle.mul(R))).toVar()
    out.assign(vec3(xz.x, length(v).sub(R), xz.y))
  })
  return out
}

/**
 * How far the air reaches along a sight line before inland water: the distance at which the ray from
 * `camPos` along the unit `ray` crosses the water's shell over the flat place behind the pixel at
 * `dist`, or `dist` itself where there is no inland water behind the pixel. Never shorter than the
 * crossing and never longer than `dist`. Built inline in the caller's scope (no laid-out function):
 * call inside an existing Fn.
 */
export function inlandAirStop(camPos: N, ray: N, dist: N): N {
  const out = float(dist).toVar() as N
  If(levelOn.greaterThan(0.5).and(dist.lessThan(WATER_LEVEL_BEDLESS)), () => {
    const bed = flatFromDrawn(camPos.add(ray.mul(dist))).toVar() as N
    const code = levelTex.sample(fract(bed.xz.mul(levelInvSize).add(0.5))).level(float(0)).r.toVar() as N
    // Inland water only (a height, not a code), and only where the bed lies under it.
    If(code.greaterThan(WATER_LEVEL_DRY / 2).and(code.lessThan(WATER_LEVEL_SEA / 2)).and(bed.y.lessThan(code)), () => {
      const state = curveStateNode as N, R = curveRadiusNode as N
      // The level's shell: a sphere of radius R + level round the drawn centre, or a plane when flat.
      const curved = state.z.greaterThan(0)
      const centre = vec3(state.x, R.negate(), state.y)
      const rel = camPos.sub(centre).toVar() as N
      const shell = R.add(code)
      const b = rel.dot(ray).toVar() as N
      const disc = b.mul(b).sub(rel.dot(rel).sub(shell.mul(shell))).toVar() as N
      const sphereHit = b.negate().sub(sqrt(max(disc, 0)))
      const planeHit = code.sub(camPos.y).div(select(ray.y.abs().greaterThan(1e-6), ray.y, float(-1e-6)))
      const hit = select(curved, select(disc.greaterThan(0), sphereHit, dist), planeHit).toVar() as N
      // A camera already under that water has no air in front of it on this ray; leave the path alone.
      If(hit.greaterThan(0), () => { out.assign(hit.min(dist)) })
    })
  })
  return out
}

/** The CPU mirror of a cell's code: what the map stores for a place with this level, ground and sea. */
export const waterLevelTexel = texelOf

type V3 = { x: number; y: number; z: number }

/** flatFromDrawn on the CPU, for a bend at (bx, bz) with radius R (0 or less: flat). */
export function flatFromDrawnCpu(p: V3, bx: number, bz: number, R: number): V3 {
  if (!(R > 0)) return { x: p.x, y: p.y, z: p.z }
  const vx = p.x - bx, vy = p.y + R, vz = p.z - bz
  const across = Math.max(Math.hypot(vx, vz), 1e-6), angle = Math.atan2(across, vy)
  return { x: bx + vx / across * angle * R, y: Math.hypot(vx, vy, vz) - R, z: bz + vz / across * angle * R }
}

/** inlandAirStop on the CPU, given the code the map holds behind the pixel. */
export function inlandAirStopCpu(cam: V3, ray: V3, dist: number, code: number, bx: number, bz: number, R: number): number {
  if (!(dist < WATER_LEVEL_BEDLESS)) return dist
  if (!(code > WATER_LEVEL_DRY / 2 && code < WATER_LEVEL_SEA / 2)) return dist
  const bed = flatFromDrawnCpu({ x: cam.x + ray.x * dist, y: cam.y + ray.y * dist, z: cam.z + ray.z * dist }, bx, bz, R)
  if (!(bed.y < code)) return dist
  let hit: number
  if (R > 0) {
    const rx = cam.x - bx, ry = cam.y + R, rz = cam.z - bz, shell = R + code
    const b = rx * ray.x + ry * ray.y + rz * ray.z
    const disc = b * b - (rx * rx + ry * ry + rz * rz - shell * shell)
    hit = disc > 0 ? -b - Math.sqrt(disc) : dist
  } else {
    hit = (code - cam.y) / (Math.abs(ray.y) > 1e-6 ? ray.y : -1e-6)
  }
  return hit > 0 ? Math.min(hit, dist) : dist
}
