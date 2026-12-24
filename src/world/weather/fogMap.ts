/**
 * Fog maps: where fog banks lie on a world, generated from its terrain and seed, and how much
 * of them the hour shows. Read by the scene fog (fog.ts) as a third haze layer of the haze
 * field (haze.ts):
 *
 *   sigma_bank(p) = FOG_BANK_DENSITY * strength * ( coast(x,z) * wCoast(hour) * exp(-max(y - sea, 0) / Hf)
 *                                                 + valley(x,z) * wValley(hour) * exp(-max(y - top(x,z), 0) / falloff) )
 *
 * Both are banks, not veils: coastal fog lies flat on the sea and reaches inland only where the
 * land is low; valley fog fills a hollow to a flat top part way up its rim and thins within a
 * few metres above it, a lake of mist.
 * Coastal fog: thick over the water and up to a few hundred metres inland, from the distance
 * to the waterline. It rolls in at dawn, burns off by mid morning and returns in the evening.
 * Valley fog: cells lying below the terrain round them hold it, deeper hollows more; it pools
 * at night and at dawn and lifts in the morning. Both are broken into banks by noise from the
 * world seed, so no two worlds lie alike.
 *
 * Generated on the CPU when the terrain is built (128 x 128 cells over the wrapping tile, a few
 * milliseconds), uploaded as one small texture. Nothing is shipped as an image. The hour is the
 * room clock's (src/world/sky/dayCycle.ts), so every client sees the same fog; with the day
 * clock stopped the fixed hour decides, so a world held at noon has no dawn bank.
 */
import * as THREE from 'three/webgpu'
import { fogLavaCoast, fogNightBankShare } from '../../../shared/previewParams'
import { defineParam } from '../../../shared/params'
import { weatherWindTerrain } from './params'
import { prevailingWindBaseHeading } from './wind'

const w = 'world' as const
const group = 'Weather'

/** Fog banks on this world, 0 none. Per world (planetWeather.ts); 1 is the full bank. */
export const fogBanks = defineParam({ id: 'weather.fogBanks', label: 'Fog banks', group, scope: w, default: 0, min: 0, max: 2, step: 0.05 })
/** How high the banks reach over their floor before thinning to a third (m). */
export const fogBankHeight = defineParam({ id: 'weather.fogBankHeight', label: 'Fog bank height (m)', group, scope: w, default: 25, min: 5, max: 120, step: 1 })
/** Weight of the coastal fog and of the valley fog in the banks. */
export const fogCoast = defineParam({ id: 'weather.fogCoast', label: 'Coastal fog', group, scope: w, default: 1, min: 0, max: 2, step: 0.05 })
export const fogValley = defineParam({ id: 'weather.fogValley', label: 'Valley fog', group, scope: w, default: 1, min: 0, max: 2, step: 0.05 })
/** Share of the banks that stays all day (a marsh's mist), 0 to 1. */
export const fogAllDay = defineParam({ id: 'weather.fogAllDay', label: 'Fog that stays all day', group, scope: w, default: 0, min: 0, max: 1, step: 0.05 })
/**
 * How the banks are drawn on this device: 0 off, 1 one sample at the pixel (cheap), 2 three
 * samples along the sight line. Set by the quality level (src/core/quality.ts).
 */
export const fogBankDetail = defineParam({ id: 'gfx.fogBanks', label: 'Fog bank detail: 0 off, 1 cheap, 2 full', group: 'Graphics', scope: 'client', default: 2, min: 0, max: 2, step: 1 })

/**
 * Most optical depth a fog bank alone adds to a sight line: a bank never hides more than 63% of
 * what is behind it, so from inside one the ridges stay as silhouettes and the sky brightens
 * above: fog you are in, never a blank screen.
 */
export const FOG_BANK_TAU_MAX = 1
/** How far up its rim a hollow's fog fills it, as a share of the hollow's depth. */
export const VALLEY_FILL = 0.8

/**
 * Extinction per metre at a bank's floor at full strength, at its dawn peak: 20% contrast at
 * about 100 m inside it. Local solar time and the bank settings scale this peak.
 */
export const FOG_BANK_DENSITY = 0.016
/** The dawn window (hours). */
export const FOG_DAWN = { peak: 6.5, spread: 0.7, from: 5.25, to: 7.75 }
/** How much brighter than the haze a bank's mist is by day, beyond 1: dawn sun on the top of the fog. */
export const FOG_BANK_GLOW = 0.5
/** How much of the haze's own hue a bank's mist keeps (the rest is grey at its brightness). */
export const FOG_BANK_SATURATION = 0.3
/**
 * Lit mist (fog.ts, with Environment's sky light): the share of the light falling on a bank
 * that it sends back, the sun's floor (a low sun lights a bank's side as well as its top), and
 * how much of the light's hue it keeps. Tuned by frames of Archipelago's coast at dawn.
 */
export const FOG_BANK_ALBEDO = 0.55, FOG_BANK_SUN_FLOOR = 0.15, FOG_BANK_LIT_SATURATION = 0.6
/** The mist's slight warm lean (luminance about 1). */
export const FOG_BANK_WARM: [number, number, number] = [1.05, 1, 0.93]
/** Metres up and down the valley fog's top wanders, from the seed, so the top is uneven. */
export const VALLEY_TOP_ROUGHNESS = 5
/** Cells per side of the map. */
export const FOG_MAP_CELLS = 128

export interface FogMap {
  /**
   * coast, valley, valley fog top (m above the sea), rising mist; per cell, row major (z rows).
   * The fourth is the fog-to-cloud bridge (fogBridge.ts): 0 as built, written once the weather is known.
   */
  data: Float32Array
  cells: number
  /** World tile side (m), centred on the origin; the map wraps with it. */
  size: number
  sea: number
}

export interface FogGround {
  /** A glacial lake occupies the low-water plane. Its fog ends at the basin rim. */
  freshwaterBasin?: boolean
  size: number
  heightAt(x: number, z: number): number
  /** 'water', 'lava' or null for dry ground. */
  liquidAt(x: number, z: number): string | null
}

const smooth = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t) }

/** Value noise on the wrapping grid, seeded: 0..1, period `n` cells. */
function seededNoise(cells: number, period: number, seed: number): Float32Array {
  const lattice = Math.max(1, Math.round(cells / period))
  let s = (Math.abs(Math.floor(seed)) * 2654435761 + 1) >>> 0
  const latLen = lattice * lattice
  const g = new Float32Array(latLen)
  const inv2p32 = 1 / 4294967296
  for (let i = 0; i < latLen; i++) {
    s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0
    g[i] = s * inv2p32
  }
  const out = new Float32Array(cells * cells)
  const step = lattice / cells
  // Precompute x-axis lattice indices and smoothstep weights once instead of `cells` times.
  const x0Arr = new Int32Array(cells)
  const x1Arr = new Int32Array(cells)
  const sxArr = new Float32Array(cells)
  for (let x = 0; x < cells; x++) {
    const fx = x * step
    const ix = Math.floor(fx), tx = fx - ix
    x0Arr[x] = ix % lattice
    x1Arr[x] = (ix + 1) % lattice
    sxArr[x] = tx * tx * (3 - 2 * tx)
  }
  for (let z = 0; z < cells; z++) {
    const fz = z * step
    const iz = Math.floor(fz), tz = fz - iz, sz = tz * tz * (3 - 2 * tz), oneMinusSz = 1 - sz
    const z0 = (iz % lattice) * lattice
    const z1 = ((iz + 1) % lattice) * lattice
    const row = z * cells
    for (let x = 0; x < cells; x++) {
      const x0 = x0Arr[x], x1 = x1Arr[x], sx = sxArr[x], oneMinusSx = 1 - sx
      out[row + x] = (g[z0 + x0] * oneMinusSx + g[z0 + x1] * sx) * oneMinusSz + (g[z1 + x0] * oneMinusSx + g[z1 + x1] * sx) * sz
    }
  }
  return out
}

/** Two-pass chamfer distance (in cells, wrapping) from every cell to the nearest `source` cell. */
function distanceTo(source: Uint8Array, n: number): Float32Array {
  const len = n * n
  const d = new Float32Array(len)
  for (let i = 0; i < len; i++) d[i] = source[i] ? 0 : 1e9
  const D = Math.SQRT2
  for (let pass = 0; pass < 2; pass++) {
    for (let z = 0; z < n; z++) {
      const row = z * n
      const prevRow = (z > 0 ? z - 1 : n - 1) * n
      for (let x = 0; x < n; x++) {
        const xm = x > 0 ? x - 1 : n - 1
        const xp = x + 1 < n ? x + 1 : 0
        const i = row + x
        let best = d[i]
        const v1 = d[row + xm] + 1; if (v1 < best) best = v1
        const v2 = d[prevRow + x] + 1; if (v2 < best) best = v2
        const v3 = d[prevRow + xm] + D; if (v3 < best) best = v3
        const v4 = d[prevRow + xp] + D; if (v4 < best) best = v4
        d[i] = best
      }
    }
    for (let z = n - 1; z >= 0; z--) {
      const row = z * n
      const nextRow = (z + 1 < n ? z + 1 : 0) * n
      for (let x = n - 1; x >= 0; x--) {
        const xp = x + 1 < n ? x + 1 : 0
        const xm = x > 0 ? x - 1 : n - 1
        const i = row + x
        let best = d[i]
        const v1 = d[row + xp] + 1; if (v1 < best) best = v1
        const v2 = d[nextRow + x] + 1; if (v2 < best) best = v2
        const v3 = d[nextRow + xp] + D; if (v3 < best) best = v3
        const v4 = d[nextRow + xm] + D; if (v4 < best) best = v4
        d[i] = best
      }
    }
  }
  return d
}

/** Box blur, wrapping, radius `r` cells, separable O(n^2) sliding window. */
function blur(src: Float32Array, n: number, r: number): Float32Array {
  const tmp = new Float32Array(n * n), out = new Float32Array(n * n), invK = 1 / (2 * r + 1)
  if ((n & (n - 1)) === 0) {
    const mask = n - 1
    for (let z = 0; z < n; z++) {
      const row = z * n
      let s = 0
      for (let i = -r; i <= r; i++) s += src[row + (i & mask)]
      tmp[row] = s * invK
      for (let x = 1; x < n; x++) {
        s += src[row + ((x + r) & mask)] - src[row + ((x - r - 1) & mask)]
        tmp[row + x] = s * invK
      }
    }
    for (let x = 0; x < n; x++) {
      let s = 0
      for (let i = -r; i <= r; i++) s += tmp[(i & mask) * n + x]
      out[x] = s * invK
      for (let z = 1; z < n; z++) {
        s += tmp[((z + r) & mask) * n + x] - tmp[((z - r - 1) & mask) * n + x]
        out[z * n + x] = s * invK
      }
    }
    return out
  }
  const wrap = (v: number) => ((v % n) + n) % n
  for (let z = 0; z < n; z++) {
    const row = z * n
    let s = 0
    for (let i = -r; i <= r; i++) s += src[row + wrap(i)]
    tmp[row] = s * invK
    for (let x = 1; x < n; x++) {
      s += src[row + wrap(x + r)] - src[row + wrap(x - r - 1)]
      tmp[row + x] = s * invK
    }
  }
  for (let x = 0; x < n; x++) {
    let s = 0
    for (let i = -r; i <= r; i++) s += tmp[wrap(i) * n + x]
    out[x] = s * invK
    for (let z = 1; z < n; z++) {
      s += tmp[wrap(z + r) * n + x] - tmp[wrap(z - r - 1) * n + x]
      out[z * n + x] = s * invK
    }
  }
  return out
}

/** Share of its fog a hollow keeps with nothing upwind to shelter it, the height of a ridge that shelters it whole, and how far upwind one counts (m). */
export const VALLEY_OPEN_KEEP = 0.55, VALLEY_SHELTER_HEIGHT = 25, VALLEY_SHELTER_REACH = 400

/** How sheltered a cell is from wind on `heading`, 0 open to 1 behind a ridge: the highest ground upwind of it, near ground counting most. */
function shelterAt(h: Float32Array, n: number, cell: number, x: number, z: number, cos: number, sin: number): number {
  const steps = Math.max(1, Math.round(VALLEY_SHELTER_REACH / cell)), here = h[z * n + x]
  let rise = 0
  for (let k = 1; k <= steps; k++) {
    const ux = (((Math.round(x - cos * k) % n) + n) % n), uz = (((Math.round(z - sin * k) % n) + n) % n)
    rise = Math.max(rise, (h[uz * n + ux] - here) * (1 - (k - 1) / steps))
  }
  return smooth(0, VALLEY_SHELTER_HEIGHT, rise)
}

/** Banks are cleared round each spawn pad: none within the first distance, full past the second (m). */
export const SPAWN_CLEAR = { from: 80, to: 220 }

/**
 * Build a world's fog map from its ground and seed. `clearings` are the spawn pads: no bank
 * lies on one, so a player never arrives inside fog, whatever the hour.
 */
export function buildFogMap(
  ground: FogGround, sea: number, seed: number, cells = FOG_MAP_CELLS,
  clearings: ReadonlyArray<{ x: number; z: number }> = [],
  alpineAscent?: {
    lake: { x: number; z: number; radius: number; surface: number }
    arrivals: ReadonlyArray<{ x: number; z: number }>
  },
  /** The wind's heading (radians, 0 toward +x): a hollow open to it holds less fog (#954). Undefined, wind is not counted. */
  heading: number | undefined = weatherWindTerrain.value > 0 ? prevailingWindBaseHeading() : undefined,
): FogMap {
  const n = cells, size = ground.size, half = size * 0.5, cell = size / n
  const h = new Float32Array(n * n), water = new Uint8Array(n * n), land = new Uint8Array(n * n)
  const lavaCoast = fogLavaCoast.value
  const windy = heading !== undefined && Number.isFinite(heading), cos = windy ? Math.cos(heading) : 1, sin = windy ? Math.sin(heading) : 0
  for (let z = 0; z < n; z++) {
    const wz = -half + (z + 0.5) * cell, row = z * n
    for (let x = 0; x < n; x++) {
      const wx = -half + (x + 0.5) * cell
      const i = row + x, liquid = ground.liquidAt(wx, wz)
      h[i] = ground.heightAt(wx, wz) - sea
      water[i] = liquid === 'water' || (lavaCoast && liquid === 'lava' && h[i] <= 0) ? 1 : 0
      land[i] = liquid ? 0 : 1
    }
  }
  const toWater = distanceTo(water, n), toLand = distanceTo(land, n)
  const around = blur(h, n, Math.max(1, Math.round(160 / cell)))
  const patch = seededNoise(n, 10, seed), patchFine = seededNoise(n, 4, seed + 17)
  const data = new Float32Array(n * n * 4)
  const hasClearings = clearings.length > 0
  const clearFromSq = SPAWN_CLEAR.from * SPAWN_CLEAR.from, clearToSq = SPAWN_CLEAR.to * SPAWN_CLEAR.to
  const inv700 = -cell / 700, inv250 = -cell / 250
  const valleyRough2 = 2 * VALLEY_TOP_ROUGHNESS
  const wrappedDistance = (dx: number, dz: number) =>
    Math.hypot(dx - Math.round(dx / size) * size, dz - Math.round(dz / size) * size)
  const arrivalClear = cell * 1.5 + 8
  for (let z = 0; z < n; z++) {
    const pz = -half + (z + 0.5) * cell, row = z * n
    for (let x = 0; x < n; x++) {
      const i = row + x
      let clear = 1
      if (hasClearings) {
        const px = -half + (x + 0.5) * cell
        let nearestSq = Infinity
        for (let ci = 0; ci < clearings.length; ci++) {
          const c = clearings[ci]
          let dx = Math.abs(px - c.x), dz = Math.abs(pz - c.z)
          if (dx >= size) dx %= size
          if (dz >= size) dz %= size
          if (dx > half) dx = size - dx
          if (dz > half) dz = size - dz
          const d2 = dx * dx + dz * dz
          if (d2 < nearestSq) nearestSq = d2
        }
        if (nearestSq <= clearFromSq) clear = 0
        else if (nearestSq < clearToSq) clear = smooth(SPAWN_CLEAR.from, SPAWN_CLEAR.to, Math.sqrt(nearestSq))
      }
      const pf = patchFine[i]
      const broken = clear === 0 ? 0 : (0.45 + 0.75 * patch[i] * (0.7 + 0.3 * pf)) * clear
      // Coastal: thick over water within about 700 m of land, and up to about 250 m inland.
      const coast = broken === 0 ? 0 : water[i] ? (toLand[i] >= 1e8 ? 0 : Math.exp(toLand[i] * inv700)) : land[i] ? (toWater[i] >= 1e8 ? 0 : Math.exp(toWater[i] * inv250)) : 0
      // Valleys: ground lying below its surroundings by 4 to 35 m holds fog; none over liquid.
      const diff = around[i] - h[i]
      const hollow = broken === 0 || !land[i] || diff <= 4 ? 0 : smooth(4, 35, diff)
      const valley = windy && hollow > 0 ? hollow * (VALLEY_OPEN_KEEP + (1 - VALLEY_OPEN_KEEP) * shelterAt(h, n, cell, x, z, cos, sin)) : hollow
      const o = i * 4
      data[o] = Math.min(1, coast * broken)
      data[o + 1] = Math.min(1, valley * broken)
      // The valley fog's flat top: part way from the hollow's floor up to its surroundings,
      // blurred so neighbouring cells of one hollow share it.
      // The seeded fine noise breaks the top into an uneven, wispy surface.
      data[o + 2] = Math.max(0, h[i] + VALLEY_FILL * (diff > 0 ? diff : 0) + (pf - 0.5) * valleyRough2)
      if (ground.freshwaterBasin) {
        // A marine bank can drift hundreds of metres inland. Here the cold
        // pool follows the lake and collects at the feet of the shore trees.
        // The existing distance transforms include the islands and coves.
        const inland = toWater[i] * cell
        const shelter = (1 - smooth(5, 22, h[i])) * (1 - smooth(20, 85, inland))
        const shore = water[i] ? 1 - smooth(8, 78, toLand[i] * cell) : 1
        data[o] *= shelter
        data[o + 1] = shelter * shore * Math.min(1, broken)
        // Keep the mist top close to the water even where the adjacent
        // cliffs would raise the ordinary valley average by hundreds of metres.
        data[o + 2] = 6 + 7 * pf
      } else if (alpineAscent) {
        // Use the authored basin for the valley channel on this route. Terrain, water
        // and open sky all see the same bank through the existing fog graph.
        const px = -half + (x + 0.5) * cell
        const { lake, arrivals } = alpineAscent
        const distance = wrappedDistance(px - lake.x, pz - lake.z)
        const waterLevel = lake.surface - sea
        const spread = 1 - smooth(lake.radius, lake.radius + 115, distance)
        const shelter = 1 - smooth(waterLevel + 14, waterLevel + 38, h[i])
        // Cover the bilinear sample footprint and the chase camera near arrival.
        // Feather locally so the lake keeps its mist even when close to the start.
        let arrivalWeight = 1
        for (const p of arrivals) {
          const fromArrival = wrappedDistance(px - p.x, pz - p.z)
          arrivalWeight = Math.min(arrivalWeight, smooth(arrivalClear, arrivalClear + cell, fromArrival))
        }
        data[o] *= arrivalWeight
        data[o + 1] = spread * shelter * arrivalWeight * (0.55 + 0.3 * patch[i] + 0.15 * pf)
        data[o + 2] = waterLevel + 8 + 6 * pf
      }
    }
  }
  return { data, cells: n, size, sea }
}

/**
 * The texture the fog node reads: one per Environment, FOG_MAP_CELLS square, wrapping,
 * filtered, half float, empty (no fog) until a map is written into it. It is never replaced:
 * a TSL sample node keeps the texture it was built with, so a new world's map is copied into
 * this same texture (writeFogMap) rather than swapped in.
 */
export function createFogMapTexture(cells = FOG_MAP_CELLS): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint16Array(cells * cells * 4), cells, cells, THREE.RGBAFormat, THREE.HalfFloatType)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.magFilter = t.minFilter = THREE.LinearFilter
  t.generateMipmaps = false
  t.needsUpdate = true
  return t
}

/** Copy a map into the fog node's texture (same cell count) and mark it for upload. */
export function writeFogMap(t: THREE.DataTexture, map: FogMap): void {
  const out = t.image.data as Uint16Array
  const src = map.data
  const len = src.length < out.length ? src.length : out.length
  const toHalfFloat = THREE.DataUtils.toHalfFloat
  for (let i = 0; i < len; i += 4) {
    const v0 = src[i], v1 = src[i + 1], v2 = src[i + 2], v3 = src[i + 3]
    out[i] = v0 === 0 ? 0 : (v0 === 1 ? 0x3c00 : toHalfFloat(v0))
    out[i + 1] = v1 === 0 ? 0 : (v1 === 1 ? 0x3c00 : toHalfFloat(v1))
    out[i + 2] = v2 === 0 ? 0 : toHalfFloat(v2)
    out[i + 3] = v3 === 0 ? 0 : (v3 === 1 ? 0x3c00 : toHalfFloat(v3))
  }
  t.needsUpdate = true
}

/** The map's value (coast, valley, floor) at world (x, z), bilinear and wrapping, for the CPU. */
export function sampleFogMap(map: FogMap, x: number, z: number, out: { coast: number; valley: number; top: number; bridge?: number } = { coast: 0, valley: 0, top: 0 }) {
  if (!Number.isFinite(x) || !Number.isFinite(z) || !(map.size > 0) || !(map.cells > 0)) {
    out.coast = 0; out.valley = 0; out.top = 0
    if (out.bridge !== undefined) out.bridge = 0
    return out
  }
  const n = map.cells, fx = (x / map.size + 0.5) * n - 0.5, fz = (z / map.size + 0.5) * n - 0.5
  const ix = Math.floor(fx), iz = Math.floor(fz), tx = fx - ix, tz = fz - iz
  let x0: number, x1: number, z0: number, z1: number
  if ((n & (n - 1)) === 0) {
    const mask = n - 1
    x0 = ix & mask
    x1 = (x0 + 1) & mask
    z0 = (iz & mask) * n
    z1 = ((iz + 1) & mask) * n
  } else {
    x0 = ((ix % n) + n) % n; x1 = x0 + 1 < n ? x0 + 1 : 0
    z0 = (((iz % n) + n) % n) * n; z1 = z0 + n < n * n ? z0 + n : 0
  }
  const i00 = (z0 + x0) * 4, i10 = (z0 + x1) * 4, i01 = (z1 + x0) * 4, i11 = (z1 + x1) * 4
  const d = map.data
  const w00 = (1 - tx) * (1 - tz), w10 = tx * (1 - tz), w01 = (1 - tx) * tz, w11 = tx * tz
  out.coast = d[i00] * w00 + d[i10] * w10 + d[i01] * w01 + d[i11] * w11
  out.valley = d[i00 + 1] * w00 + d[i10 + 1] * w10 + d[i01 + 1] * w01 + d[i11 + 1] * w11
  out.top = d[i00 + 2] * w00 + d[i10 + 2] * w10 + d[i01 + 2] * w01 + d[i11 + 2] * w11
  // The rising mist (fogBridge.ts), for a caller that asks for it.
  if (out.bridge !== undefined) out.bridge = d[i00 + 3] * w00 + d[i10 + 3] * w10 + d[i01 + 3] * w01 + d[i11 + 3] * w11
  return out
}

const INV_DAWN_2W2 = -1 / (2 * FOG_DAWN.spread * FOG_DAWN.spread)
const INV_EVE_2W2 = -1 / (2 * 1.5 * 1.5)
let lastFogHour = NaN, lastFogAllDay = NaN, lastFogNightShare = NaN, lastFogCoast = 0, lastFogValley = 0

/**
 * How much of each kind of fog the hour shows, 0 to 1 of the dawn peak. Both peak briefly at
 * dawn (FOG_DAWN: about an hour of thick fog round 6.5 h), the show. Outside the dawn window
 * the night bank setting determines how far the coast's fog returns in the evening, and the
 * valleys hold that much through the night, lifting by about 10 h. Midday is clear. `allDay`
 * keeps that share of the peak at any hour (a marsh).
 */
export function fogHourWeights(hour: number, allDay = 0, out?: { coast: number; valley: number }): { coast: number; valley: number } {
  const res = out ?? { coast: 0, valley: 0 }
  if (!Number.isFinite(hour)) {
    res.coast = 0; res.valley = 0
    return res
  }
  const safeAllDay = Number.isFinite(allDay) ? allDay : 0
  const nightShare = fogNightBankShare.value
  if (hour === lastFogHour && safeAllDay === lastFogAllDay && nightShare === lastFogNightShare) {
    res.coast = lastFogCoast
    res.valley = lastFogValley
    return res
  }
  allDay = safeAllDay
  const h = ((hour % 24) + 24) % 24
  let dDawn = Math.abs(h - FOG_DAWN.peak)
  if (dDawn > 12) dDawn = 24 - dDawn
  // Night: from 21 h to 7.5 h, easing out by 10 h and in from 18.5 h.
  const night = h >= 21 || h <= 7.5 ? 1 : h < 10 ? 1 - smooth(7.5, 10, h) : h > 18.5 ? smooth(18.5, 21, h) : 0
  const dawn = dDawn > 3.5 && night > 0.001 ? 0 : Math.exp(dDawn * dDawn * INV_DAWN_2W2)
  let dEve = Math.abs(h - 20.5)
  if (dEve > 12) dEve = 24 - dEve
  const coastNight = night === 1 && dEve > 1.2 ? 0.75 : Math.max(Math.exp(dEve * dEve * INV_EVE_2W2), 0.75 * night)
  const coast = Math.max(dawn, nightShare * coastNight)
  const valley = Math.max(dawn, nightShare * night)
  res.coast = lastFogCoast = allDay + (1 - allDay) * coast
  res.valley = lastFogValley = allDay + (1 - allDay) * valley
  lastFogHour = hour
  lastFogAllDay = allDay
  lastFogNightShare = nightShare
  return res
}
