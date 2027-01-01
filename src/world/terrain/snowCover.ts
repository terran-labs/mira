/**
 * Exact CPU mirror of the terrain shader's snow cover masks (#727).
 *
 * Plain numbers and zero renderer imports, so `surface.ts`, `ProceduralTerrain.surfaceAt`, tests,
 * workers and the server can evaluate the exact same snow threshold, noise, aspect, cavity and
 * slope masks that `material.ts`, `alpineAscentMaterial.ts`, `sierraStone.ts` and
 * `elevationZonesShader.ts` draw on the GPU.
 *
 * Covers every snow-drawing regime in `material.ts`:
 *  - Zoned mountain snow (`elevationZonesShader.ts:zoneSnow`) on granitic Alpine rev 1+
 *  - Sierra shelf snow (`sierraStone.ts:sierraShelfSnow`) when granitic Alpine has `zones.snow = 0`
 *  - Sierra relief-3 snow (`sierraStone.ts:sierraLandColour` snowLand)
 *  - Alpine Ascent snow (`alpineAscentMaterial.ts:ascentSnow` + `ascentRoadWeather`)
 *  - Glacial's snow and the hold it shares with its opal ice (`glacialMaterial.ts:glacialHoldNode`, #1441)
 *  - Classic snow (`material.ts:ground` smoothstep + 4-octave world-space noise + slope band)
 *
 * Both GPU noise backends are mirrored verbatim:
 *  - Hardware f16 3D Simplex (`shaderF16.ts:simplex3F16` / `fastNoise3`, default on WebGPU `shader-f16`)
 *  - MaterialX 2D & 3D Perlin (`three/tsl` `mx_perlin_noise_float`, used on WebGL 2 / non-f16 WebGPU
 *    and for `zoneSnow`'s 2D wind-scallop noise)
 */
import { ZONE_ASPECT, ZONE_BANDS, ZONE_WIND } from './elevationZones'
import { LOOK_GLACIAL } from './glacialFields'
import { GLACIAL_HOLD, glacialHold } from './glacialGround'
import { LOOK_MARS } from './marsRegolith'
import { ROAD_WIDTH } from './roadConstants'

/** Drawn snow cover share above which the ground behaves as `'snow'` for dust, marks, sound and grip. */
export const SNOW_SURFACE_THRESHOLD = 0.45

const PERLIN_MATCH_SCALE = 0.5
const PERLIN_MATCH_WEIGHT = 0.76
const HALF_ROAD_WIDTH = ROAD_WIDTH * 0.5
const LOOK_ALPINE = 2

const smoothstep = (edge0: number, edge1: number, x: number): number => {
  const t = (x - edge0) / (edge1 - edge0)
  if (t <= 0) return 0
  if (t >= 1) return 1
  return t * t * (3 - 2 * t)
}

/** Exact CPU mirror of `simplex3F16` in `src/core/shaderF16.ts`. */
export function simplex3F16Cpu(px: number, py: number, pz: number): number {
  const s = (px + py + pz) * 0.33333334
  const ix = Math.floor(px + s)
  const iy = Math.floor(py + s)
  const iz = Math.floor(pz + s)
  const t = (ix + iy + iz) * 0.16666667
  const x0x = px - ix + t
  const x0y = py - iy + t
  const x0z = pz - iz + t

  const gx = x0y <= x0x ? 1 : 0
  const gy = x0z <= x0y ? 1 : 0
  const gz = x0x <= x0z ? 1 : 0
  const lx = 1 - gx
  const ly = 1 - gy
  const lz = 1 - gz
  const i1x = gx < lz ? gx : lz
  const i1y = gy < lx ? gy : lx
  const i1z = gz < ly ? gz : ly
  const i2x = gx > lz ? gx : lz
  const i2y = gy > lx ? gy : lx
  const i2z = gz > ly ? gz : ly

  const x1x = x0x - i1x + 0.16666667
  const x1y = x0y - i1y + 0.16666667
  const x1z = x0z - i1z + 0.16666667
  const x2x = x0x - i2x + 0.33333333
  const x2y = x0y - i2y + 0.33333333
  const x2z = x0z - i2z + 0.33333333
  const x3x = x0x - 0.5
  const x3y = x0y - 0.5
  const x3z = x0z - 0.5

  let sum = 0

  let m = 0.6 - (x0x * x0x + x0y * x0y + x0z * x0z)
  if (m > 0) {
    m *= m
    const h = (Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263) ^ Math.imul(iz | 0, 2147483647)) >>> 0
    const k = Math.imul((h ^ (h >>> 13)) >>> 0, 1274126177) >>> 0
    const b = ((k ^ (k >>> 16)) >>> 0) & 15
    const u = b < 8 ? x0x : x0y
    const v = b < 4 ? x0y : (b === 12 || b === 14 ? x0x : x0z)
    sum += m * m * (((b & 1) !== 0 ? -u : u) + ((b & 2) !== 0 ? -v : v))
  }

  m = 0.6 - (x1x * x1x + x1y * x1y + x1z * x1z)
  if (m > 0) {
    m *= m
    const h = (Math.imul((ix + i1x) | 0, 374761393) ^ Math.imul((iy + i1y) | 0, 668265263) ^ Math.imul((iz + i1z) | 0, 2147483647)) >>> 0
    const k = Math.imul((h ^ (h >>> 13)) >>> 0, 1274126177) >>> 0
    const b = ((k ^ (k >>> 16)) >>> 0) & 15
    const u = b < 8 ? x1x : x1y
    const v = b < 4 ? x1y : (b === 12 || b === 14 ? x1x : x1z)
    sum += m * m * (((b & 1) !== 0 ? -u : u) + ((b & 2) !== 0 ? -v : v))
  }

  m = 0.6 - (x2x * x2x + x2y * x2y + x2z * x2z)
  if (m > 0) {
    m *= m
    const h = (Math.imul((ix + i2x) | 0, 374761393) ^ Math.imul((iy + i2y) | 0, 668265263) ^ Math.imul((iz + i2z) | 0, 2147483647)) >>> 0
    const k = Math.imul((h ^ (h >>> 13)) >>> 0, 1274126177) >>> 0
    const b = ((k ^ (k >>> 16)) >>> 0) & 15
    const u = b < 8 ? x2x : x2y
    const v = b < 4 ? x2y : (b === 12 || b === 14 ? x2x : x2z)
    sum += m * m * (((b & 1) !== 0 ? -u : u) + ((b & 2) !== 0 ? -v : v))
  }

  m = 0.6 - (x3x * x3x + x3y * x3y + x3z * x3z)
  if (m > 0) {
    m *= m
    const h = (Math.imul((ix + 1) | 0, 374761393) ^ Math.imul((iy + 1) | 0, 668265263) ^ Math.imul((iz + 1) | 0, 2147483647)) >>> 0
    const k = Math.imul((h ^ (h >>> 13)) >>> 0, 1274126177) >>> 0
    const b = ((k ^ (k >>> 16)) >>> 0) & 15
    const u = b < 8 ? x3x : x3y
    const v = b < 4 ? x3y : (b === 12 || b === 14 ? x3x : x3z)
    sum += m * m * (((b & 1) !== 0 ? -u : u) + ((b & 2) !== 0 ? -v : v))
  }

  return sum * 32
}

/** Exact CPU mirror of `fastNoise3` in `src/core/shaderF16.ts` when `shader-f16` is active. */
export function fastNoise3Cpu(x: number, y: number, z: number): number {
  return simplex3F16Cpu(x * PERLIN_MATCH_SCALE, y * PERLIN_MATCH_SCALE, z * PERLIN_MATCH_SCALE) * PERLIN_MATCH_WEIGHT
}

// MaterialX Perlin helpers (matching Three.js r187 `mx_perlin_noise_float` bit-for-bit).
const rotl32 = (x: number, k: number): number => ((x << k) | (x >>> (32 - k))) >>> 0

const mxBjFinal = (aIn: number, bIn: number, cIn: number): number => {
  let a = aIn >>> 0
  let b = bIn >>> 0
  let c = cIn >>> 0
  c = (c ^ b) >>> 0; c = (c - rotl32(b, 14)) >>> 0
  a = (a ^ c) >>> 0; a = (a - rotl32(c, 11)) >>> 0
  b = (b ^ a) >>> 0; b = (b - rotl32(a, 25)) >>> 0
  c = (c ^ b) >>> 0; c = (c - rotl32(b, 16)) >>> 0
  a = (a ^ c) >>> 0; a = (a - rotl32(c, 4)) >>> 0
  b = (b ^ a) >>> 0; b = (b - rotl32(a, 14)) >>> 0
  c = (c ^ b) >>> 0; c = (c - rotl32(b, 24)) >>> 0
  return c
}

const mxHash2 = (x: number, y: number): number => {
  const seed = (0xdeadbeef + (2 << 2) + 13) >>> 0
  return mxBjFinal((seed + (x >>> 0)) >>> 0, (seed + (y >>> 0)) >>> 0, seed)
}

const mxHash3 = (x: number, y: number, z: number): number => {
  const seed = (0xdeadbeef + (3 << 2) + 13) >>> 0
  return mxBjFinal((seed + (x >>> 0)) >>> 0, (seed + (y >>> 0)) >>> 0, (seed + (z >>> 0)) >>> 0)
}

const mxFade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10)

const mxGrad2 = (hash: number, x: number, y: number): number => {
  const h = hash & 7
  const u = h < 4 ? x : y
  const v = 2 * (h < 4 ? y : x)
  return ((h & 1) !== 0 ? -u : u) + ((h & 2) !== 0 ? -v : v)
}

const mxGrad3 = (hash: number, x: number, y: number, z: number): number => {
  const h = hash & 15
  const u = h < 8 ? x : y
  const v = h < 4 ? y : (h === 12 || h === 14 ? x : z)
  return ((h & 1) !== 0 ? -u : u) + ((h & 2) !== 0 ? -v : v)
}

/** Exact CPU mirror of MaterialX 2D `mx_noise_float(vec2(px, py))` in Three.js TSL. */
export function mxPerlinNoise2Cpu(px: number, py: number): number {
  const X = Math.floor(px) | 0
  const Y = Math.floor(py) | 0
  const fx = px - X
  const fy = py - Y
  const u = mxFade(fx)
  const v = mxFade(fy)
  const g00 = mxGrad2(mxHash2(X, Y), fx, fy)
  const g10 = mxGrad2(mxHash2((X + 1) | 0, Y), fx - 1, fy)
  const g01 = mxGrad2(mxHash2(X, (Y + 1) | 0), fx, fy - 1)
  const g11 = mxGrad2(mxHash2((X + 1) | 0, (Y + 1) | 0), fx - 1, fy - 1)
  const a = g00 + (g10 - g00) * u
  const b = g01 + (g11 - g01) * u
  return (a + (b - a) * v) * 0.6616
}

/** Exact CPU mirror of MaterialX 3D `mx_noise_float(vec3(px, py, pz))` in Three.js TSL. */
export function mxPerlinNoise3Cpu(px: number, py: number, pz: number): number {
  const X = Math.floor(px) | 0
  const Y = Math.floor(py) | 0
  const Z = Math.floor(pz) | 0
  const fx = px - X
  const fy = py - Y
  const fz = pz - Z
  const u = mxFade(fx)
  const v = mxFade(fy)
  const w = mxFade(fz)
  const X1 = (X + 1) | 0
  const Y1 = (Y + 1) | 0
  const Z1 = (Z + 1) | 0
  const g000 = mxGrad3(mxHash3(X, Y, Z), fx, fy, fz)
  const g100 = mxGrad3(mxHash3(X1, Y, Z), fx - 1, fy, fz)
  const g010 = mxGrad3(mxHash3(X, Y1, Z), fx, fy - 1, fz)
  const g110 = mxGrad3(mxHash3(X1, Y1, Z), fx - 1, fy - 1, fz)
  const g001 = mxGrad3(mxHash3(X, Y, Z1), fx, fy, fz - 1)
  const g101 = mxGrad3(mxHash3(X1, Y, Z1), fx - 1, fy, fz - 1)
  const g011 = mxGrad3(mxHash3(X, Y1, Z1), fx, fy - 1, fz - 1)
  const g111 = mxGrad3(mxHash3(X1, Y1, Z1), fx - 1, fy - 1, fz - 1)
  const a0 = g000 + (g100 - g000) * u
  const b0 = g010 + (g110 - g010) * u
  const c0 = a0 + (b0 - a0) * v
  const a1 = g001 + (g101 - g001) * u
  const b1 = g011 + (g111 - g011) * u
  const c1 = a1 + (b1 - a1) * v
  return (c0 + (c1 - c0) * w) * 0.982
}

/** 3D shader noise matching `fastNoise3` in `src/core/shaderF16.ts` for the active GPU backend. */
export function shaderNoise3(x: number, y: number, z: number, useF16: boolean): number {
  return useF16 ? fastNoise3Cpu(x, y, z) : mxPerlinNoise3Cpu(x, y, z)
}

/** Exact CPU mirror of `material.ts:ground` classic snow mask (`opts.snow && !opts.ascent`). */
export function classicSnowCover(
  y: number, slope: number, snowLine: number, blendWidth: number,
  huge: number, big: number, mid: number, grit: number,
): number {
  if (!(snowLine < 10000) || !(slope < 0.5)) return 0
  const snowLo = snowLine - blendWidth * 14
  const sIn = y + big * 22 + mid * 6 + (huge * 16 + grit * 3) * blendWidth
  if (!(sIn > snowLo)) return 0
  const snowHi = snowLo + 45 + blendWidth * 28
  return smoothstep(snowLo, snowHi, sIn) * (1 - smoothstep(0.22, 0.5, slope))
}

/** Exact CPU mirror of `alpineAscentMaterial.ts:ascentSnow` (+ `ascentRoadWeather`). */
export function ascentSnowCover(
  y: number, slope: number, snowLine: number,
  huge: number, big: number, mid: number, grit: number,
  roadDist: number, nx: number, nz: number,
): number {
  const above = y - snowLine
  if (!(snowLine < 10000) || !(above > -58) || !(slope < 0.47)) return 0
  let wx = 0
  let wy = 0
  if (above > -23 && roadDist < HALF_ROAD_WIDTH + 14) {
    const facing = nx * -0.8 + nz * 0.6
    const patches = big * 0.55 + mid * 0.45
    const weather = smoothstep(-18, 4, above + big * 5)
    const ragged = roadDist + patches * 4 + grit * 0.45
    const sweep = 1 - smoothstep(HALF_ROAD_WIDTH * 0.35, HALF_ROAD_WIDTH + 3, ragged - facing * 5)
    const rock = smoothstep(-0.57, 0.49, patches + facing * 0.55) * 0.76 + 0.24
    const bank = smoothstep(HALF_ROAD_WIDTH - 3, HALF_ROAD_WIDTH + 2, ragged)
      * (1 - smoothstep(HALF_ROAD_WIDTH + 6, HALF_ROAD_WIDTH + 13, roadDist))
    const leeRoad = smoothstep(-0.21, 0.45, patches * 0.36 - facing)
    wx = sweep * rock * weather
    wy = bank * leeRoad * weather
  }
  const lee = smoothstep(-0.37, 0.48, big - mid * 0.3)
  const drift = huge * 22 + big * 16 + mid * 7 + grit * 1.8
  const deposition = above + drift + lee * 19 - 9 + wy * 25 - wx * 32
  const hold = 1 - smoothstep(0.17, 0.47, slope + (1 - lee) * 0.065)
  return smoothstep(-12, 29, deposition) * hold * (1 - wx * 0.44)
}

/** Exact CPU mirror of `sierraStone.ts:sierraShelfSnow` (granitic Alpine with `zones.snow = 0`). */
export function sierraShelfSnowCover(
  y: number, nx: number, ny: number, nz: number, summit: number, snowLine: number,
  cavity: number, broad: number, mid: number,
): number {
  const s = summit > 1 ? summit : 1
  const lee = nx * 0.49 - nz * 0.87
  const hollow = cavity > 0 ? cavity : 0
  const drift = (y - snowLine) / s + lee * 0.035 + hollow * 0.055 + broad * 0.074 + mid * 0.035
  return smoothstep(-0.036, 0.041, drift) * smoothstep(0.58, 0.88, ny)
}

/** Exact CPU mirror of `sierraStone.ts:sierraLandColour` snowLand (`alpineRelief === 3`). */
export function sierraRelief3SnowCover(
  y: number, nx: number, ny: number, nz: number, summit: number, snowLine: number,
  cavity: number, broad: number, mid: number, fine: number,
): number {
  const s = summit > 1 ? summit : 1
  const lee = nx * 0.49 - nz * 0.87
  const hollow = cavity > 0 ? cavity : 0
  const drift = (y - snowLine) / s + lee * 0.075 + hollow * 0.13 + broad * 0.15 + mid * 0.072 + fine * 0.012
  const shelf = ny + mid * 0.19 + lee * 0.09
  return smoothstep(-0.088, 0.028, drift) * smoothstep(0.32, 0.69, shelf)
}

/**
 * Exact CPU mirror of `elevationZonesShader.ts:zoneSnow` gentleCover (the driveable ground snow
 * cover on granitic Alpine rev 1+ worlds).
 */
export function zoneSnowCover(
  x: number, y: number, z: number, nx: number, ny: number, nz: number,
  zoneTopHeight: number, cavity: number, broad: number, mid: number, fine: number,
  line = ZONE_BANDS.snow, softness = 0.07, aspect = ZONE_ASPECT, hold = 0.45, scourAmount = 0.75,
): number {
  const s = zoneTopHeight > 1 ? zoneTopHeight : 1
  const e = y / s
  const soft = softness > 0.005 ? softness : 0.005
  const lowest = line - aspect - 0.08 - soft * 2
  if (!(e > lowest)) return 0

  const slope = 1 - ny
  const north = nz < 0 ? -nz : 0
  const hollow = cavity > 0 ? cavity : 0
  const crest = cavity < 0 ? -cavity : 0
  const windwardDot = nx * -ZONE_WIND[0] + nz * -ZONE_WIND[1]
  const windward = windwardDot > 0 ? windwardDot : 0
  const leeDot = nx * ZONE_WIND[0] + nz * ZONE_WIND[1]
  const lee = leeDot > 0 ? leeDot : 0

  let scourBase = crest * 1.6 + windward * smoothstep(0.06, 0.3, slope) * 0.7
  if (scourBase > 1) scourBase = 1
  const scour = scourBase * scourAmount * smoothstep(0.35, 0.75, broad * 0.5 + mid * 0.3 + 0.55)

  const shifted = e + north * aspect + hollow * 0.06 + lee * 0.025 + broad * 0.045 + mid * 0.018 - windward * 0.02
  const band = smoothstep(line - soft, line + soft, shifted)
  const holdLimit = hold + hollow * 0.12
  const held = 1 - smoothstep(holdLimit * 0.7, holdLimit + 0.12, slope)
  const raw = band * held - scour * 0.85

  const windAlong = x * ZONE_WIND[0] + z * ZONE_WIND[1]
  const windAcross = z * ZONE_WIND[0] - x * ZONE_WIND[1]
  const scallop = mxPerlinNoise2Cpu(windAlong * 0.055 + broad * 0.8, windAcross * 0.014 + 7.3)
  const edge = raw + scallop * 0.16 + fine * 0.05 + mid * 0.05
  return smoothstep(0.34, 0.44, edge)
}

/** Everything `evalTerrainSnowCover` needs, reused in-place with zero allocations per query. */
export interface TerrainSnowQuery {
  x: number
  y: number
  z: number
  seamShiftX: number
  seamShiftZ: number
  nx: number
  ny: number
  nz: number
  look: number
  snowHeight: number
  summit: number
  zoneTop: number
  alpineAscent: boolean
  alpineRelief: number
  alpineRev: number
  blendWidth: number
  cavity: number
  roadDist: number
  useF16: boolean
  /** Live `zones.snow` client switch (1 zoned snow, 0 earlier shelf snow). */
  zoneSnowOn: number
  zoneSnowLine: number
  zoneSnowSoftness: number
  zoneSnowAspect: number
  zoneSnowHold: number
  zoneWindScour: number
  /** Glacial only: the glacier's field here (`sampleGlacialField`), and how far the ground is out of the sea, both 0 to 1. */
  glacialField?: number
  glacialLand?: number
}

/** The share of Glacial's ground that holds snow or ice at a point, with the noise its shader draws. */
export function glacialHeldCover(q: TerrainSnowQuery): number {
  const land = q.glacialLand ?? 1, slope = 1 - q.ny
  // Noise cannot move ground this level or this steep.
  if (slope <= GLACIAL_HOLD.wanderFrom || slope >= GLACIAL_HOLD.cliff) return glacialHold(slope) * land
  const x = q.x + q.seamShiftX, z = q.z + q.seamShiftZ, y = q.y, f16 = q.useF16
  return glacialHold(
    slope,
    shaderNoise3(x * 0.012, y * 0.012, z * 0.012, f16),
    shaderNoise3(x * 0.09, y * 0.09, z * 0.09, f16),
    shaderNoise3(x * 0.7, y * 0.7, z * 0.7, f16),
    q.cavity,
  ) * land
}

/**
 * Evaluate the drawn terrain snow cover `[0, 1]` at a point using the exact same regime, noise
 * octaves, seam shift, cavity, aspect and slope math as `material.ts`. Early-outs before any
 * noise call whenever the point is outside the shader's height/slope envelope.
 */
export function evalTerrainSnowCover(q: TerrainSnowQuery): number {
  // Glacial's snow lies by slope alone, wherever its glacier does not.
  if (q.look === LOOK_GLACIAL) return glacialHeldCover(q) * (1 - (q.glacialField ?? 0))
  if (!(q.snowHeight < 10000)) return 0
  const y = q.y
  const ny = q.ny
  const slope = 1 - ny
  const pnx = q.x + q.seamShiftX
  const pnz = q.z + q.seamShiftZ
  const f16 = q.useF16
  const isAlpine = q.look === LOOK_ALPINE
  const isAscent = isAlpine && q.alpineAscent
  const isGranitic = isAscent && q.alpineRelief === 4

  // Granitic Sierra Alpine (`material.ts:3426-3438`): zoned snow when rev >= 1 && zones.snow > 0.5,
  // otherwise `sierraShelfSnow`.
  if (isGranitic) {
    const zonedActive = q.alpineRev >= 1 && q.zoneTop > 0 && q.zoneSnowOn > 0.5
    if (zonedActive) {
      const s = q.zoneTop > 1 ? q.zoneTop : 1
      const soft = q.zoneSnowSoftness > 0.005 ? q.zoneSnowSoftness : 0.005
      const lowest = q.zoneSnowLine - q.zoneSnowAspect - 0.08 - soft * 2
      if (!(y / s > lowest)) return 0
      const broad = shaderNoise3(pnx * 0.012, y * 0.012, pnz * 0.012, f16)
      const mid = shaderNoise3(pnx * 0.09, y * 0.09, pnz * 0.09, f16)
      const fine = shaderNoise3(pnx * 0.7, y * 0.7, pnz * 0.7, f16)
      return zoneSnowCover(
        q.x, y, q.z, q.nx, ny, q.nz, q.zoneTop, q.cavity, broad, mid, fine,
        q.zoneSnowLine, q.zoneSnowSoftness, q.zoneSnowAspect, q.zoneSnowHold, q.zoneWindScour,
      )
    }
    if (ny <= 0.58) return 0
    const s = q.summit > 1 ? q.summit : 1
    if ((y - q.snowHeight) / s < -0.35) return 0
    const broad = shaderNoise3(pnx * 0.012, y * 0.012, pnz * 0.012, f16)
    const mid = shaderNoise3(pnx * 0.09, y * 0.09, pnz * 0.09, f16)
    return sierraShelfSnowCover(y, q.nx, ny, q.nz, q.summit, q.snowHeight, q.cavity, broad, mid)
  }

  // Sierra relief 3 (`sierraStone.ts:768` non-granitic snowLand).
  if (isAscent && q.alpineRelief === 3) {
    const s = q.summit > 1 ? q.summit : 1
    if ((y - q.snowHeight) / s < -0.55) return 0
    const broad = shaderNoise3(pnx * 0.012, y * 0.012, pnz * 0.012, f16)
    const mid = shaderNoise3(pnx * 0.09, y * 0.09, pnz * 0.09, f16)
    const fine = shaderNoise3(pnx * 0.7, y * 0.7, pnz * 0.7, f16)
    return sierraRelief3SnowCover(y, q.nx, ny, q.nz, q.summit, q.snowHeight, q.cavity, broad, mid, fine)
  }

  // Alpine Ascent (`alpineAscentMaterial.ts:ascentSnow`).
  if (isAscent) {
    if (!(y - q.snowHeight > -58) || !(slope < 0.47)) return 0
    const huge = shaderNoise3(pnx * 0.0025, y * 0.0025, pnz * 0.0025, f16)
    const big = shaderNoise3(pnx * 0.012, y * 0.012, pnz * 0.012, f16)
    const mid = shaderNoise3(pnx * 0.09, y * 0.09, pnz * 0.09, f16)
    const grit = shaderNoise3(pnx * 0.7, y * 0.7, pnz * 0.7, f16)
    return ascentSnowCover(y, slope, q.snowHeight, huge, big, mid, grit, q.roadDist, q.nx, q.nz)
  }

  // Classic snow (`material.ts:ground`): Alpine rev 0 stock, Mars frost (`look === 9`), custom snow worlds.
  if (!(slope < 0.5)) return 0
  const b = q.blendWidth
  const snowLo = q.snowHeight - b * 14
  // Conservative noise envelope: |big|*22 + |mid|*6 + (|huge|*16 + |grit|*3)*b <= 28 + 19*b (even at |noise|=1.25 -> 35 + 24*b).
  if (y + 35 + 24 * b <= snowLo) return 0
  const huge = shaderNoise3(pnx * 0.0025, y * 0.0025, pnz * 0.0025, f16)
  const big = shaderNoise3(pnx * 0.012, y * 0.012, pnz * 0.012, f16)
  const mid = shaderNoise3(pnx * 0.09, y * 0.09, pnz * 0.09, f16)
  const grit = shaderNoise3(pnx * 0.7, y * 0.7, pnz * 0.7, f16)
  const cover = classicSnowCover(y, slope, q.snowHeight, b, huge, big, mid, grit)
  if (q.look !== LOOK_MARS) return cover
  const lip = smoothstep(0.12, 0.46, -q.cavity)
  const shade = smoothstep(-0.12, 0.32, -q.nz)
  return cover * lip * (shade * 0.22 + 0.12) * smoothstep(-0.18, 0.24, mid + grit * 0.35)
}
