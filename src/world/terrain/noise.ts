/**
 * Seeded integer hashing and gradient noise.
 *
 * Every player must build bit-identical terrain from the same seed, so this file uses only
 * operations that IEEE 754 and the ECMAScript spec pin down exactly: integer Math.imul and
 * shifts, Math.floor, Math.sqrt, + - * /. No Math.random, Math.sin, Math.pow or Math.exp,
 * whose last bits may differ between engines.
 */

/** Planar distance for terrain decisions. Math.hypot may round differently across engines. */
export function length2D(x: number, z: number): number {
  return Math.sqrt(x * x + z * z)
}

/** 32-bit integer avalanche hash of two lattice coordinates and a seed. */
export function hash2(ix: number, iz: number, seed: number): number {
  let h = Math.imul(ix | 0, 0x27d4eb2d) ^ Math.imul(iz | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1)
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39)
  h ^= h >>> 15
  return h >>> 0
}

/** Mix a seed with a stream id so each noise layer gets independent values. */
export function subSeed(seed: number, stream: number): number {
  return hash2(seed, stream, 0x5eed) | 0
}

/** Small deterministic generator (mulberry32) for placing features. */
export function rng(seed: number): () => number {
  let a = hash2(seed, 0x1234, 0x777) | 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const D = 0.7071067811865476
// Eight unit gradients. A literal constant instead of Math.SQRT1_2 math keeps it obvious.
const GX = new Float64Array([1, -1, 0, 0, D, -D, D, -D])
const GZ = new Float64Array([0, 0, 1, -1, D, D, -D, -D])

/** 2D gradient (Perlin) noise, roughly in [-1, 1]. */
export function perlin(x: number, z: number, seed: number): number {
  const x0 = Math.floor(x)
  const z0 = Math.floor(z)
  const fx = x - x0
  const fz = z - z0
  const xm0 = Math.imul(x0 | 0, 0x27d4eb2d)
  const xm1 = Math.imul((x0 + 1) | 0, 0x27d4eb2d)
  const sm = Math.imul(seed | 0, 0x9e3779b1)
  const zm0 = Math.imul(z0 | 0, 0x165667b1) ^ sm
  const zm1 = Math.imul((z0 + 1) | 0, 0x165667b1) ^ sm
  let h0 = xm0 ^ zm0; h0 = Math.imul(h0 ^ (h0 >>> 15), 0x2c1b3c6d); h0 = Math.imul(h0 ^ (h0 >>> 12), 0x297a2d39); const h00 = (h0 ^ (h0 >>> 15)) & 7
  let h1 = xm1 ^ zm0; h1 = Math.imul(h1 ^ (h1 >>> 15), 0x2c1b3c6d); h1 = Math.imul(h1 ^ (h1 >>> 12), 0x297a2d39); const h10 = (h1 ^ (h1 >>> 15)) & 7
  let h2 = xm0 ^ zm1; h2 = Math.imul(h2 ^ (h2 >>> 15), 0x2c1b3c6d); h2 = Math.imul(h2 ^ (h2 >>> 12), 0x297a2d39); const h01 = (h2 ^ (h2 >>> 15)) & 7
  let h3 = xm1 ^ zm1; h3 = Math.imul(h3 ^ (h3 >>> 15), 0x2c1b3c6d); h3 = Math.imul(h3 ^ (h3 >>> 12), 0x297a2d39); const h11 = (h3 ^ (h3 >>> 15)) & 7
  const v00 = GX[h00] * fx + GZ[h00] * fz
  const v10 = GX[h10] * (fx - 1) + GZ[h10] * fz
  const v01 = GX[h01] * fx + GZ[h01] * (fz - 1)
  const v11 = GX[h11] * (fx - 1) + GZ[h11] * (fz - 1)
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10)
  const v = fz * fz * fz * (fz * (fz * 6 - 15) + 10)
  const a = v00 + (v10 - v00) * u
  const b = v01 + (v11 - v01) * u
  return (a + (b - a) * v) * 1.4142135623730951
}

/** Fractal sum of `octaves` layers, normalised to roughly [-1, 1]. */
export function fbm(x: number, z: number, seed: number, octaves: number): number {
  let sum = 0
  let amp = 1
  let norm = 0
  for (let o = 0; o < octaves; o++) {
    sum += perlin(x, z, seed + o * 1013) * amp
    norm += amp
    amp *= 0.5
    // Rotate-ish offset between octaves to hide lattice alignment.
    const nx = x * 1.6 + z * 1.2
    z = z * 1.6 - x * 1.2
    x = nx
  }
  return sum / norm
}

/** Ridged fractal: sharp crests where the noise crosses zero, in [0, 1]. */
export function ridged(x: number, z: number, seed: number, octaves: number): number {
  let sum = 0
  let amp = 1
  let norm = 0
  let weight = 1
  for (let o = 0; o < octaves; o++) {
    let n = 1 - Math.abs(perlin(x, z, seed + o * 2029))
    n *= n
    n *= weight
    weight = n < 1 ? n : 1
    sum += n * amp
    norm += amp
    amp *= 0.5
    const nx = x * 1.6 + z * 1.2
    z = z * 1.6 - x * 1.2
    x = nx
  }
  return sum / norm
}

export function clamp01(t: number): number {
  return t < 0 ? 0 : t > 1 ? 1 : t
}

/** Hermite smoothstep. Works with edge0 > edge1 for a falling edge. */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  const span = edge1 - edge0
  if (span === 0) return x < edge0 ? 0 : 1
  const t = (x - edge0) / span
  if (!(t > 0)) return 0
  if (t >= 1) return 1
  return t * t * (3 - 2 * t)
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

// ---------------------------------------------------------------------------------------
// Periodic noise, for a world that wraps
// ---------------------------------------------------------------------------------------

function mod(i: number, n: number): number {
  const m = i % n
  return m < 0 ? m + n : m
}

/**
 * Perlin noise that repeats every `px` lattice cells along x and `pz` along z. The world
 * tile wraps, so every layer of the terrain has to repeat exactly at the tile's width: call
 * it with x and z already scaled so the tile spans a whole number of cells.
 */
export function pperlin(x: number, z: number, seed: number, px: number, pz: number): number {
  const x0 = Math.floor(x)
  const z0 = Math.floor(z)
  const fx = x - x0
  const fz = z - z0
  let ax = x0 % px; if (ax < 0) ax += px
  let az = z0 % pz; if (az < 0) az += pz
  const bx = ax + 1 === px ? 0 : ax + 1
  const bz = az + 1 === pz ? 0 : az + 1
  const xm0 = Math.imul(ax | 0, 0x27d4eb2d)
  const xm1 = Math.imul(bx | 0, 0x27d4eb2d)
  const sm = Math.imul(seed | 0, 0x9e3779b1)
  const zm0 = Math.imul(az | 0, 0x165667b1) ^ sm
  const zm1 = Math.imul(bz | 0, 0x165667b1) ^ sm
  let h0 = xm0 ^ zm0; h0 = Math.imul(h0 ^ (h0 >>> 15), 0x2c1b3c6d); h0 = Math.imul(h0 ^ (h0 >>> 12), 0x297a2d39); const h00 = (h0 ^ (h0 >>> 15)) & 7
  let h1 = xm1 ^ zm0; h1 = Math.imul(h1 ^ (h1 >>> 15), 0x2c1b3c6d); h1 = Math.imul(h1 ^ (h1 >>> 12), 0x297a2d39); const h10 = (h1 ^ (h1 >>> 15)) & 7
  let h2 = xm0 ^ zm1; h2 = Math.imul(h2 ^ (h2 >>> 15), 0x2c1b3c6d); h2 = Math.imul(h2 ^ (h2 >>> 12), 0x297a2d39); const h01 = (h2 ^ (h2 >>> 15)) & 7
  let h3 = xm1 ^ zm1; h3 = Math.imul(h3 ^ (h3 >>> 15), 0x2c1b3c6d); h3 = Math.imul(h3 ^ (h3 >>> 12), 0x297a2d39); const h11 = (h3 ^ (h3 >>> 15)) & 7
  const v00 = GX[h00] * fx + GZ[h00] * fz
  const v10 = GX[h10] * (fx - 1) + GZ[h10] * fz
  const v01 = GX[h01] * fx + GZ[h01] * (fz - 1)
  const v11 = GX[h11] * (fx - 1) + GZ[h11] * (fz - 1)
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10)
  const v = fz * fz * fz * (fz * (fz * 6 - 15) + 10)
  const a = v00 + (v10 - v00) * u
  const b = v01 + (v11 - v01) * u
  return (a + (b - a) * v) * 1.4142135623730951
}

export interface PperlinRow {
  fz: number
  fz1: number
  v: number
  zm0: number
  zm1: number
  axLast: number
  g00x: number
  g00zf: number
  g10x: number
  g10zf: number
  g01x: number
  g01zf: number
  g11x: number
  g11zf: number
}

/** Allocate reusable row-invariant state for `preparePperlinRow` / `pperlinAtX`. */
export function createPperlinRow(): PperlinRow {
  return {
    fz: 0, fz1: 0, v: 0, zm0: 0, zm1: 0, axLast: -1,
    g00x: 0, g00zf: 0, g10x: 0, g10zf: 0, g01x: 0, g01zf: 0, g11x: 0, g11zf: 0,
  }
}

/**
 * Prepare the z-dependent terms of `pperlin(x, z, seed, px, pz)` once per row.
 * Bit-identical to calling `pperlin` at each `x` along the row, and skips repeated
 * gradient hashes whenever consecutive `x` samples fall in the same lattice column.
 */
export function preparePperlinRow(z: number, seed: number, pz: number, out: PperlinRow = createPperlinRow()): PperlinRow {
  const z0 = Math.floor(z)
  const fz = z - z0
  let az = z0 % pz; if (az < 0) az += pz
  const bz = az + 1 === pz ? 0 : az + 1
  const sm = Math.imul(seed | 0, 0x9e3779b1)
  out.fz = fz
  out.fz1 = fz - 1
  out.v = fz * fz * fz * (fz * (fz * 6 - 15) + 10)
  out.zm0 = Math.imul(az | 0, 0x165667b1) ^ sm
  out.zm1 = Math.imul(bz | 0, 0x165667b1) ^ sm
  out.axLast = -1
  return out
}

/** Evaluate `pperlin` at `x` using a row prepared by `preparePperlinRow` (0-ULP bit-exact). */
export function pperlinAtX(x: number, px: number, row: PperlinRow): number {
  const x0 = Math.floor(x)
  const fx = x - x0
  let ax = x0 % px; if (ax < 0) ax += px
  if (ax !== row.axLast) {
    row.axLast = ax
    const bx = ax + 1 === px ? 0 : ax + 1
    const xm0 = Math.imul(ax | 0, 0x27d4eb2d)
    const xm1 = Math.imul(bx | 0, 0x27d4eb2d)
    const zm0 = row.zm0
    const zm1 = row.zm1
    let h0 = xm0 ^ zm0; h0 = Math.imul(h0 ^ (h0 >>> 15), 0x2c1b3c6d); h0 = Math.imul(h0 ^ (h0 >>> 12), 0x297a2d39); const h00 = (h0 ^ (h0 >>> 15)) & 7
    let h1 = xm1 ^ zm0; h1 = Math.imul(h1 ^ (h1 >>> 15), 0x2c1b3c6d); h1 = Math.imul(h1 ^ (h1 >>> 12), 0x297a2d39); const h10 = (h1 ^ (h1 >>> 15)) & 7
    let h2 = xm0 ^ zm1; h2 = Math.imul(h2 ^ (h2 >>> 15), 0x2c1b3c6d); h2 = Math.imul(h2 ^ (h2 >>> 12), 0x297a2d39); const h01 = (h2 ^ (h2 >>> 15)) & 7
    let h3 = xm1 ^ zm1; h3 = Math.imul(h3 ^ (h3 >>> 15), 0x2c1b3c6d); h3 = Math.imul(h3 ^ (h3 >>> 12), 0x297a2d39); const h11 = (h3 ^ (h3 >>> 15)) & 7
    const fz = row.fz
    const fz1 = row.fz1
    row.g00x = GX[h00]; row.g00zf = GZ[h00] * fz
    row.g10x = GX[h10]; row.g10zf = GZ[h10] * fz
    row.g01x = GX[h01]; row.g01zf = GZ[h01] * fz1
    row.g11x = GX[h11]; row.g11zf = GZ[h11] * fz1
  }
  const fx1 = fx - 1
  const v00 = row.g00x * fx + row.g00zf
  const v10 = row.g10x * fx1 + row.g10zf
  const v01 = row.g01x * fx + row.g01zf
  const v11 = row.g11x * fx1 + row.g11zf
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10)
  const a = v00 + (v10 - v00) * u
  const b = v01 + (v11 - v01) * u
  return (a + (b - a) * row.v) * 1.4142135623730951
}

/**
 * Fill an entire row `out[0..n-1]` with `pperlin((-half + ix * cell) * k, z * k, seed, px, pz)`.
 * Keeps all 8 active column gradient values in local registers across consecutive cells in the
 * same lattice column (0-ULP bit-identical to `pperlin`, ~4x faster on 513-cell terrain rows).
 */
export function fillPperlinRow(
  out: Float64Array,
  half: number,
  cell: number,
  n: number,
  k: number,
  z: number,
  seed: number,
  px: number,
  pz: number,
): void {
  const zk = z * k
  const z0 = Math.floor(zk)
  const fz = zk - z0
  const fz1 = fz - 1
  let az = z0 % pz; if (az < 0) az += pz
  const bz = az + 1 === pz ? 0 : az + 1
  const sm = Math.imul(seed | 0, 0x9e3779b1)
  const zm0 = Math.imul(az | 0, 0x165667b1) ^ sm
  const zm1 = Math.imul(bz | 0, 0x165667b1) ^ sm
  const v = fz * fz * fz * (fz * (fz * 6 - 15) + 10)
  let axLast = -1
  let g00x = 0, g00zf = 0, g10x = 0, g10zf = 0, g01x = 0, g01zf = 0, g11x = 0, g11zf = 0
  for (let ix = 0; ix < n; ix++) {
    const x = (-half + ix * cell) * k
    const x0 = Math.floor(x)
    const fx = x - x0
    let ax = x0 % px; if (ax < 0) ax += px
    if (ax !== axLast) {
      axLast = ax
      const bx = ax + 1 === px ? 0 : ax + 1
      const xm0 = Math.imul(ax | 0, 0x27d4eb2d)
      const xm1 = Math.imul(bx | 0, 0x27d4eb2d)
      let h0 = xm0 ^ zm0; h0 = Math.imul(h0 ^ (h0 >>> 15), 0x2c1b3c6d); h0 = Math.imul(h0 ^ (h0 >>> 12), 0x297a2d39); const h00 = (h0 ^ (h0 >>> 15)) & 7
      let h1 = xm1 ^ zm0; h1 = Math.imul(h1 ^ (h1 >>> 15), 0x2c1b3c6d); h1 = Math.imul(h1 ^ (h1 >>> 12), 0x297a2d39); const h10 = (h1 ^ (h1 >>> 15)) & 7
      let h2 = xm0 ^ zm1; h2 = Math.imul(h2 ^ (h2 >>> 15), 0x2c1b3c6d); h2 = Math.imul(h2 ^ (h2 >>> 12), 0x297a2d39); const h01 = (h2 ^ (h2 >>> 15)) & 7
      let h3 = xm1 ^ zm1; h3 = Math.imul(h3 ^ (h3 >>> 15), 0x2c1b3c6d); h3 = Math.imul(h3 ^ (h3 >>> 12), 0x297a2d39); const h11 = (h3 ^ (h3 >>> 15)) & 7
      g00x = GX[h00]; g00zf = GZ[h00] * fz
      g10x = GX[h10]; g10zf = GZ[h10] * fz
      g01x = GX[h01]; g01zf = GZ[h01] * fz1
      g11x = GX[h11]; g11zf = GZ[h11] * fz1
    }
    const fx1 = fx - 1
    const v00 = g00x * fx + g00zf
    const v10 = g10x * fx1 + g10zf
    const v01 = g01x * fx + g01zf
    const v11 = g11x * fx1 + g11zf
    const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10)
    const a = v00 + (v10 - v00) * u
    const b = v01 + (v11 - v01) * u
    out[ix] = (a + (b - a) * v) * 1.4142135623730951
  }
}

export interface PfbmRow {
  octaves: number
  norm: number
  rows: PperlinRow[]
}

export function createPfbmRow(octaves: number): PfbmRow {
  const rows: PperlinRow[] = new Array(octaves)
  let norm = 0, amp = 1
  for (let o = 0; o < octaves; o++) {
    rows[o] = createPperlinRow()
    norm += amp
    amp *= 0.5
  }
  return { octaves, norm, rows }
}

/** Prepare z-dependent terms of `pfbm(x, z, seed, octaves, px, pz)` once per row (0-ULP bit-exact). */
export function preparePfbmRow(z: number, seed: number, octaves: number, pz: number, out: PfbmRow): PfbmRow {
  let zo = z
  let pzo = pz
  for (let o = 0; o < octaves; o++) {
    preparePperlinRow(zo + o * 0.61, seed + o * 1013, pzo, out.rows[o])
    zo *= 2
    pzo *= 2
  }
  return out
}

/** Evaluate `pfbm` at `x` using a row prepared by `preparePfbmRow` (0-ULP bit-exact). */
export function pfbmAtX(x: number, px: number, row: PfbmRow): number {
  let sum = 0
  let amp = 1
  let xo = x
  let pxo = px
  const rows = row.rows
  const octaves = row.octaves
  for (let o = 0; o < octaves; o++) {
    sum += pperlinAtX(xo + o * 0.37, pxo, rows[o]) * amp
    amp *= 0.5
    xo *= 2
    pxo *= 2
  }
  return sum / row.norm
}

/**
 * Periodic fractal sum. Each octave doubles the frequency and the period, which keeps the
 * repeat exact (the rotation between octaves that `fbm` uses would break it).
 */
export function pfbm(x: number, z: number, seed: number, octaves: number, px: number, pz: number): number {
  let sum = 0
  let amp = 1
  let norm = 0
  for (let o = 0; o < octaves; o++) {
    sum += pperlin(x + o * 0.37, z + o * 0.61, seed + o * 1013, px, pz) * amp
    norm += amp
    amp *= 0.5
    x *= 2
    z *= 2
    px *= 2
    pz *= 2
  }
  return sum / norm
}

/** Periodic ridged fractal: sharp crests, in [0, 1]. */
export function pridged(x: number, z: number, seed: number, octaves: number, px: number, pz: number): number {
  let sum = 0
  let amp = 1
  let norm = 0
  let weight = 1
  for (let o = 0; o < octaves; o++) {
    let n = 1 - Math.abs(pperlin(x, z, seed + o * 2029, px, pz))
    n *= n
    n *= weight
    weight = n < 1 ? n : 1
    sum += n * amp
    norm += amp
    amp *= 0.5
    x *= 2
    z *= 2
    px *= 2
    pz *= 2
  }
  return sum / norm
}

/** hash2 on lattice coordinates wrapped to an n by n tile. */
export function phash2(ix: number, iz: number, seed: number, n: number): number {
  return hash2(mod(ix, n), mod(iz, n), seed)
}
