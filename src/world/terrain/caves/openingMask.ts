/**
 * One hill, cut only where a cave opens (#705, the owner 17 December 2026: "Why is the cave system
 * essentially duplicating the entire top of the mountain?").
 *
 * A cavern's floor is carved into the heightfield (cavernLayout.ts), which the wheels, the camera and
 * the nets stand on, so the hill over a tunnel has to come from somewhere else. It used to come from
 * a second mesh of the hill drawn over the carved pit in the cave rock's material, to the horizon. Now
 * the terrain draws it, with its own material at every ring:
 *
 *  - `withDrawnHeights` lifts the heightfield, for the length of one synchronous call, to what a
 *    player saw before: the hill where it roofs the cave, the carved ground where the old copy dived
 *    under it (`hillCopyHeight`, the same formula). The terrain's atlas, normals, cavity light and the
 *    fallback chunks are built inside it. Nothing else ever reads the lifted values, and no second
 *    world-sized height array is kept.
 *  - the opening mask cuts that surface where the cave's own rock field is air at the drawn surface:
 *    a mouth, a skylight, nothing else. It is a small atlas of per-cavern tiles (1 m texels, the rock
 *    field's signed value clamped to a metre, so bilinear filtering puts the edge between texels) and
 *    a coarse index over the world, read by `openingKeep` in the terrain material's mask. three applies
 *    a material's mask in its colour, depth and shadow passes alike, so every pass cuts the same hole.
 *
 * The rock mesh (cavernVolume.ts) draws the walls, floor, lip and collar that the hole looks into.
 * The collider is unchanged: the carved heightfield and the hill copy's triangles.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, float, texture, uniform, vec2 } from 'three/tsl'
import type { TerrainData } from '../generate'
import { type CavernPlacement, type RockSample, CAVERN_REACH, floorAt, planDistance, rockField, samplePatch, toLocal } from './cavernShape'
import { hillCopyHeight } from './cavernVolume'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any // TSL node

/** Metres a mask texel spans, at least. Raised for a world whose openings would not fit the atlas. */
export const OPENING_TEXEL = 1
/** Plan distance from a cavity's outline inside which its rock can open the hill (cavernVolume.ts BREACH_REACH and the collar). */
const OPENING_REACH = 10
/** The field value is stored clamped to this many metres either side of the surface. */
const VALUE_RANGE = 1
/** How far inside the cavity's lip rounding a terrain point may sit and still be cut (m). */
const LIP_ALLOWANCE = 0.5
const ATLAS = 512
const INDEX = 128
const MAX_TILES = 64

export interface OpeningTile { x0: number; z0: number; texel: number; w: number; h: number; ax: number; ay: number }

/**
 * The lifts that turn the carved heightfield into the drawn one: indices into `data.heights` and the
 * height each is drawn at. Only cells a cavern's copy covered and that the copy stood above.
 */
export function drawnHeightLifts(data: TerrainData): { index: Int32Array; height: Float32Array } {
  const index: number[] = [], height: number[] = []
  const seen = new Map<number, number>()
  const cell = data.cell, half = data.size / 2, row = data.resolution
  const local = { s: 0, t: 0 }
  for (const c of data.caverns ?? []) {
    const g = c.ground
    if (!g) continue
    for (let iz = 0; iz < g.nz; iz++) {
      const wz = -half + (g.iz0 + iz) * cell
      for (let ix = 0; ix < g.nx; ix++) {
        toLocal(c, -half + (g.ix0 + ix) * cell, wz, local)
        const pv = planDistance(c, local.s, local.t)
        if (pv > CAVERN_REACH - 2) continue
        const before = g.heights[iz * g.nx + ix]
        const copy = hillCopyHeight(c, before, local.s, pv)
        const whole = (g.iz0 + iz) * row + g.ix0 + ix
        if (!(copy > data.heights[whole] + 1e-4)) continue
        const k = seen.get(whole)
        if (k === undefined) { seen.set(whole, index.length); index.push(whole); height.push(copy) }
        else if (copy > height[k]) height[k] = copy
      }
    }
  }
  return { index: Int32Array.from(index), height: Float32Array.from(height) }
}

/**
 * Run `fn` with `data.heights` lifted to the drawn surface, then put every value back, even if `fn`
 * throws. `fn` must be synchronous: nothing may read the heights in between.
 */
export function withDrawnHeights<T>(data: TerrainData, fn: () => T, lifts?: ReturnType<typeof drawnHeightLifts>): T {
  if (!data.caverns || data.caverns.length === 0) return fn()
  lifts ??= drawnHeightLifts(data)
  if (lifts.index.length === 0) return fn()
  const h = data.heights
  const saved = new Float32Array(lifts.index.length)
  for (let i = 0; i < lifts.index.length; i++) { saved[i] = h[lifts.index[i]]; h[lifts.index[i]] = lifts.height[i] }
  try {
    const out = fn()
    if (out instanceof Promise) throw new Error('withDrawnHeights: fn must be synchronous')
    return out
  } finally {
    for (let i = 0; i < lifts.index.length; i++) h[lifts.index[i]] = saved[i]
  }
}

/** The drawn surface at a world point: the heightfield's own anti-diagonal split (sampler.ts, the atlas). */
function surfaceAt(data: TerrainData, x: number, z: number): number {
  const n = data.resolution, cell = data.cell, half = data.size / 2
  let gx = (x + half) / cell, gz = (z + half) / cell
  gx = gx < 0 ? 0 : gx > n - 1.0001 ? n - 1.0001 : gx
  gz = gz < 0 ? 0 : gz > n - 1.0001 ? n - 1.0001 : gz
  const ix = Math.floor(gx), iz = Math.floor(gz), fx = gx - ix, fz = gz - iz
  const i = iz * n + ix, h = data.heights
  const h00 = h[i], h10 = h[i + 1], h01 = h[i + n], h11 = h[i + n + 1]
  return fx + fz <= 1
    ? h00 + (h10 - h00) * fx + (h01 - h00) * fz
    : h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz)
}

/**
 * The value the mask stores at a world point, metres, negative where the drawn hill is cut: the cave
 * rock's field at the drawn surface (air there means the rock mesh's surface lies under it), and only
 * within reach of the cavity itself, so open ground the old copy dived under is never cut.
 */
export function openingValue(data: TerrainData, c: CavernPlacement, x: number, z: number, sample: RockSample = { value: 0, skin: 0 }): number {
  const local = toLocal(c, x, z, { s: 0, t: 0 })
  const drawn = surfaceAt(data, x, z)
  const before = samplePatch(c.ground, c.ground.heights, data.cell, data.size / 2, x, z, true)
  const pd = planDistance(c, local.s, local.t)
  const ground = hillCopyHeight(c, before, local.s, pd)
  const field = rockField(c, local.s, local.t, drawn, ground, sample).value
  const cavity = rockField(c, local.s, local.t, drawn, drawn + 100, sample).value
  return Math.max(field, cavity - LIP_ALLOWANCE)
}

/** Build every cavern's tile, with `data.heights` already lifted to the drawn surface. */
function buildTiles(data: TerrainData, texel: number): { tiles: OpeningTile[]; values: Float32Array[]; caverns: CavernPlacement[] } {
  const tiles: OpeningTile[] = [], values: Float32Array[] = [], caverns: CavernPlacement[] = []
  const cell = data.cell, half = data.size / 2
  const local = { s: 0, t: 0 }, sample: RockSample = { value: 0, skin: 0 }
  for (const c of data.caverns ?? []) {
    const g = c.ground
    if (!g) continue
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
    for (let iz = 0; iz < g.nz; iz++) {
      const wz = -half + (g.iz0 + iz) * cell
      for (let ix = 0; ix < g.nx; ix++) {
        const wx = -half + (g.ix0 + ix) * cell
        toLocal(c, wx, wz, local)
        if (planDistance(c, local.s, local.t) > OPENING_REACH) continue
        if (wx < x0) x0 = wx; if (wx > x1) x1 = wx
        if (wz < z0) z0 = wz; if (wz > z1) z1 = wz
      }
    }
    if (!(x1 >= x0)) continue
    x0 -= cell; z0 -= cell; x1 += cell; z1 += cell
    const w = Math.ceil((x1 - x0) / texel) + 1, h = Math.ceil((z1 - z0) / texel) + 1
    const v = new Float32Array(w * h)
    let open = false
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        const m = openingValue(data, c, x0 + i * texel, z0 + j * texel, sample)
        v[j * w + i] = m
        if (m < 0) open = true
      }
    }
    if (!open) continue
    tiles.push({ x0, z0, texel, w, h, ax: 0, ay: 0 })
    values.push(v)
    caverns.push(c)
  }
  return { tiles, values, caverns }
}

/** Shelf-pack tiles into the atlas; false when they do not fit. */
function pack(tiles: OpeningTile[]): boolean {
  const order = tiles.map((_, i) => i).sort((a, b) => tiles[b].h - tiles[a].h)
  let x = 0, y = 0, shelf = 0
  for (const i of order) {
    const t = tiles[i]
    if (t.w > ATLAS) return false
    if (x + t.w > ATLAS) { x = 0; y += shelf; shelf = 0 }
    if (y + t.h > ATLAS) return false
    t.ax = x; t.ay = y
    x += t.w + 1
    if (t.h + 1 > shelf) shelf = t.h + 1
  }
  return true
}

function makeTexture(data: ArrayBufferView, width: number, height: number, format: THREE.PixelFormat, type: THREE.TextureDataType, linear: boolean): THREE.DataTexture {
  const t = new THREE.DataTexture(data as never, width, height, format, type)
  t.minFilter = t.magFilter = linear ? THREE.LinearFilter : THREE.NearestFilter
  t.generateMipmaps = false
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.needsUpdate = true
  return t
}

const atlasData = new Uint8Array(ATLAS * ATLAS)
const indexData = new Uint8Array(INDEX * INDEX)
const tileData = new Float32Array(MAX_TILES * 2 * 4)
const atlasTex = makeTexture(atlasData, ATLAS, ATLAS, THREE.RedFormat, THREE.UnsignedByteType, true)
const indexTex = makeTexture(indexData, INDEX, INDEX, THREE.RedFormat, THREE.UnsignedByteType, false)
const tileTex = makeTexture(tileData, MAX_TILES * 2, 1, THREE.RGBAFormat, THREE.FloatType, false)
const sizeU = { value: 1 }
const tileCount = uniform(0)
const worldSize = uniform(1)
/** What the last `updateOpeningMask` built, for tests and the diagnostics report. */
export const openingMaskState: { tiles: OpeningTile[]; texel: number; ms: number } = { tiles: [], texel: OPENING_TEXEL, ms: 0 }

/** Rebuild the mask for a world. Cheap (a few ms a cavern); call it whenever `data.caverns` changes. */
export function updateOpeningMask(data: TerrainData): void {
  const start = performance.now()
  let texel = OPENING_TEXEL
  let built = withDrawnHeights(data, () => buildTiles(data, texel))
  while (built.tiles.length > MAX_TILES || !pack(built.tiles)) {
    if (built.tiles.length > MAX_TILES) built = { ...built, tiles: built.tiles.slice(0, MAX_TILES), values: built.values.slice(0, MAX_TILES) }
    else { texel *= 1.5; built = withDrawnHeights(data, () => buildTiles(data, texel)) }
    if (texel > 8) break
  }
  atlasData.fill(255)
  indexData.fill(0)
  tileData.fill(0)
  const size = data.size, half = size / 2, indexCell = size / INDEX
  built.tiles.forEach((t, k) => {
    const v = built.values[k]
    for (let j = 0; j < t.h; j++) {
      for (let i = 0; i < t.w; i++) {
        const m = Math.max(-VALUE_RANGE, Math.min(VALUE_RANGE, v[j * t.w + i]))
        atlasData[(t.ay + j) * ATLAS + t.ax + i] = Math.round((m / VALUE_RANGE * 0.5 + 0.5) * 255)
      }
    }
    const o = k * 8
    tileData[o] = t.x0; tileData[o + 1] = t.z0; tileData[o + 2] = 1 / t.texel; tileData[o + 3] = t.w - 1
    tileData[o + 4] = t.ax + 0.5; tileData[o + 5] = t.ay + 0.5; tileData[o + 6] = t.h - 1; tileData[o + 7] = 0
    const i0 = Math.floor((t.x0 + half) / indexCell), i1 = Math.floor((t.x0 + (t.w - 1) * t.texel + half) / indexCell)
    const j0 = Math.floor((t.z0 + half) / indexCell), j1 = Math.floor((t.z0 + (t.h - 1) * t.texel + half) / indexCell)
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const at = (((j % INDEX) + INDEX) % INDEX) * INDEX + (((i % INDEX) + INDEX) % INDEX)
        if (indexData[at] === 0) indexData[at] = k + 1
      }
    }
  })
  atlasTex.needsUpdate = indexTex.needsUpdate = tileTex.needsUpdate = true
  tileCount.value = built.tiles.length
  worldSize.value = size
  sizeU.value = size
  openingMaskState.tiles = built.tiles
  openingMaskState.texel = texel
  openingMaskState.ms = performance.now() - start
}

/** The same test the shader makes, on the CPU: false where the drawn terrain is cut. For tests. */
export function openingKeepAt(x: number, z: number): boolean {
  const tiles = openingMaskState.tiles
  if (tiles.length === 0) return true
  const size = sizeU.value, half = size / 2, indexCell = size / INDEX
  const ii = ((Math.floor((x + half) / indexCell) % INDEX) + INDEX) % INDEX
  const jj = ((Math.floor((z + half) / indexCell) % INDEX) + INDEX) % INDEX
  const id = indexData[jj * INDEX + ii]
  if (id === 0) return true
  const t = tiles[id - 1]
  const lx = ((((x - t.x0) % size) + size) % size) / t.texel, lz = ((((z - t.z0) % size) + size) % size) / t.texel
  if (lx > t.w - 1 || lz > t.h - 1) return true
  const i = Math.floor(lx), j = Math.floor(lz), fx = lx - i, fz = lz - j
  const at = (u: number, v: number) => atlasData[(t.ay + Math.min(v, t.h - 1)) * ATLAS + t.ax + Math.min(u, t.w - 1)] / 255
  const a = at(i, j) + (at(i + 1, j) - at(i, j)) * fx, b = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * fx
  return a + (b - a) * fz >= 0.5
}

/**
 * The terrain material's mask: true to keep the fragment at flat world `xz`. One index fetch where no
 * cave is near; the tile's parameters and one filtered fetch inside a cave's tile.
 */
export const openingKeep = (xz: N): N => Fn(() => {
  const keep = float(1).toVar()
  If(tileCount.greaterThan(0.5), () => {
    const uvIndex = xz.add(worldSize.mul(0.5)).div(worldSize)
    const id = texture(indexTex, uvIndex).level(float(0)).r.mul(255).round().toVar()
    If(id.greaterThan(0.5), () => {
      const k = id.sub(1)
      const p0 = texture(tileTex, vec2(k.mul(2).add(0.5).div(MAX_TILES * 2), 0.5)).level(float(0)).toVar()
      const p1 = texture(tileTex, vec2(k.mul(2).add(1.5).div(MAX_TILES * 2), 0.5)).level(float(0)).toVar()
      const lx = xz.x.sub(p0.x).mod(worldSize).mul(p0.z).toVar()
      const lz = xz.y.sub(p0.y).mod(worldSize).mul(p0.z).toVar()
      If(lx.lessThanEqual(p0.w).and(lz.lessThanEqual(p1.z)), () => {
        const uv = vec2(p1.x.add(lx), p1.y.add(lz)).div(ATLAS)
        const v = texture(atlasTex, uv).level(float(0)).r
        keep.assign(v.greaterThanEqual(0.5).select(float(1), float(0)))
      })
    })
  })
  return keep.greaterThan(0.5)
})()

/** The mask's textures, for the covered warm-up and for disposal. */
export const openingMaskTextures = { atlas: atlasTex, index: indexTex, tiles: tileTex }
