/**
 * The cloud volume's procedural 3D noise atlas (issues #384, #824, #954): baked once at start
 * with zero downloaded bitmaps.
 *
 *   Today's atlas (`cloudAtlas()`, looks 0..2, paintedDeck, cloudShadow — 100% UNCHANGED):
 *     shape   64^3 RGBA8   R  Perlin-Worley rank-equalized over 0..1
 *                          G, B, A  inverted cell noise (4, 8, 16 cells + finer octaves)
 *     detail  32^3 RGBA8   R, G, B  finer inverted cell noise (4, 8, 16 cells)
 *
 *   Lossless coarse empty-space SDF (`cloudSdfAtlas()`, Priority #1 for Look 2 / Shape 3):
 *     sdf     32^3 RGBA8   R, G, B  exact periodic 3D Euclidean distance transform to the
 *                                   dilated body >= [0.30, 0.50, 0.68] isosurfaces in tile units
 *                          A        dilated 3x3x3 maximum body / 1.35 for lossless shape-read skip
 *
 *   Look 3 compute atlas (`cloudAtlasLook3()`, desktop WebGPU 128^3 + 32^3 curl + 32^3 SDF,
 *   ~8.78 MB VRAM, <5 ms one-shot GPU compute; cleanly falls back to 64^3 CPU on mobile/WebGL 2
 *   as a pure deterministic function of ATLAS_SEED preserving "one sky at every level" parity).
 */
import {
  Data3DTexture, LinearFilter, RGBAFormat, RepeatWrapping, Storage3DTexture, UnsignedByteType,
} from 'three/webgpu'
import { postCloudComputeAtlas } from '../../../shared/params'
import { resolvedQualityProfile } from '../../core/quality'
import { periodicSdf3D, SDF_BAND_THRESHOLDS, SDF_MAX_TILES } from './cloudSdfSkip'

export const SHAPE_SIZE = 64, DETAIL_SIZE = 32
export const SHAPE_SIZE_GPU = 128, CURL_SIZE = 32, SDF_SIZE = 32
/** Max body normalization ceiling stored in sdf.a (`body <= 1.30 < 1.35`). */
export const SDF_BODY_CEIL = 1.35
/** The atlas is the same for every world and player: clouds differ by the weather map, not the noise. */
export const ATLAS_SEED = 0x384c10d

/** Integer hash to 0..1, the same on every engine (Math.imul keeps it in 32 bits). */
function hash3(x: number, y: number, z: number, seed: number): number {
  let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ Math.imul(z, 0x9e3779b1) ^ seed
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39)
  return ((h ^ (h >>> 15)) >>> 0) * (1 / 4294967296)
}

/**
 * Inverted cell (Worley) noise on an n^3 grid with `freq` cells to the side, wrapping: 1 at a
 * cell's feature point, falling to 0 a cell's width away. Feature points are laid down once;
 * each voxel then looks only at the neighbouring cells that can still hold a nearer point.
 */
export function worleyVolume(n: number, freq: number, seed: number, out = new Float32Array(n * n * n)): Float32Array {
  const f = freq, f2 = f * f
  const px = new Float32Array(f2 * f), py = new Float32Array(f2 * f), pz = new Float32Array(f2 * f)
  for (let z = 0, i = 0; z < f; z++) for (let y = 0; y < f; y++) for (let x = 0; x < f; x++, i++) {
    px[i] = hash3(x, y, z, seed); py[i] = hash3(x, y, z, seed ^ 0x51ed27); pz[i] = hash3(x, y, z, seed ^ 0x2f6b1d)
  }
  const scale = f / n
  const cell = new Int32Array(n * 3), origin = new Float32Array(n * 3), gap2 = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) {
    const p = (i + 0.5) * scale, c = Math.floor(p), q = p - c, near = q < 0.5 ? -1 : 1
    for (let k = 0; k < 3; k++) {
      const o = k === 0 ? 0 : k === 1 ? near : -near
      const g = o === 0 ? 0 : o < 0 ? q : 1 - q
      cell[i * 3 + k] = (c + o + f) % f; origin[i * 3 + k] = o - q; gap2[i * 3 + k] = g * g
    }
  }
  let o = 0
  for (let z = 0; z < n; z++) {
    const z3 = z * 3
    for (let y = 0; y < n; y++) {
      const y3 = y * 3
      for (let x = 0; x < n; x++) {
        const x3 = x * 3
        let best = 1
        for (let k = 0; k < 3; k++) {
          const gz2 = gap2[z3 + k]
          if (gz2 >= best) break
          const zi = cell[z3 + k] * f2, zo = origin[z3 + k]
          for (let j = 0; j < 3; j++) {
            const gzy2 = gz2 + gap2[y3 + j]
            if (gzy2 >= best) break
            const yi = zi + cell[y3 + j] * f, yo = origin[y3 + j]
            for (let i = 0; i < 3; i++) {
              if (gzy2 + gap2[x3 + i] >= best) break
              const c = yi + cell[x3 + i]
              const dx = origin[x3 + i] + px[c], dy = yo + py[c], dz = zo + pz[c]
              const d = dx * dx + dy * dy + dz * dz
              if (d < best) best = d
            }
          }
        }
        out[o++] = best < 1 ? 1 - Math.sqrt(best) : 0
      }
    }
  }
  return out
}

/** Gradient (Perlin) noise on an n^3 grid with `freq` lattice cells to the side, wrapping; about -1..1. */
export function perlinVolume(n: number, freq: number, seed: number, out = new Float32Array(n * n * n)): Float32Array {
  const f = freq, f2 = f * f
  const gx = new Float32Array(f2 * f), gy = new Float32Array(f2 * f), gz = new Float32Array(f2 * f)
  for (let z = 0, i = 0; z < f; z++) for (let y = 0; y < f; y++) for (let x = 0; x < f; x++, i++) {
    const u = hash3(x, y, z, seed) * 2 - 1, a = hash3(x, y, z, seed ^ 0x7a3c19) * Math.PI * 2, r = Math.sqrt(1 - u * u)
    gx[i] = r * Math.cos(a); gy[i] = r * Math.sin(a); gz[i] = u
  }
  const scale = f / n
  const c0 = new Int32Array(n), c1 = new Int32Array(n), t = new Float32Array(n), s = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const p = (i + 0.5) * scale, c = Math.floor(p), q = p - c
    c0[i] = c % f; c1[i] = (c + 1) % f; t[i] = q; s[i] = q * q * q * (q * (q * 6 - 15) + 10)
  }
  let o = 0
  for (let z = 0; z < n; z++) {
    const z0 = c0[z] * f2, z1 = c1[z] * f2, tz = t[z], uz = tz - 1, sz = s[z]
    for (let y = 0; y < n; y++) {
      const y0 = c0[y] * f, y1 = c1[y] * f, ty = t[y], uy = ty - 1, sy = s[y]
      const a00 = z0 + y0, a10 = z0 + y1, a01 = z1 + y0, a11 = z1 + y1
      for (let x = 0; x < n; x++) {
        const x0 = c0[x], x1 = c1[x], tx = t[x], sx = s[x], ux = tx - 1
        let i = a00 + x0; const n000 = gx[i] * tx + gy[i] * ty + gz[i] * tz
        i = a00 + x1; const n100 = gx[i] * ux + gy[i] * ty + gz[i] * tz
        i = a10 + x0; const n010 = gx[i] * tx + gy[i] * uy + gz[i] * tz
        i = a10 + x1; const n110 = gx[i] * ux + gy[i] * uy + gz[i] * tz
        i = a01 + x0; const n001 = gx[i] * tx + gy[i] * ty + gz[i] * uz
        i = a01 + x1; const n101 = gx[i] * ux + gy[i] * ty + gz[i] * uz
        i = a11 + x0; const n011 = gx[i] * tx + gy[i] * uy + gz[i] * uz
        i = a11 + x1; const n111 = gx[i] * ux + gy[i] * uy + gz[i] * uz
        const x00 = n000 + (n100 - n000) * sx
        const x01 = n001 + (n101 - n001) * sx
        const lo = x00 + (n010 + (n110 - n010) * sx - x00) * sy
        const hi = x01 + (n011 + (n111 - n011) * sx - x01) * sy
        out[o++] = (lo + (hi - lo) * sz) * 1.5
      }
    }
  }
  return out
}

/** A volume of side `h` laid twice along each axis: side 2h, repeating at h. */
function twice(src: Float32Array, h: number): Float32Array {
  const n = h * 2, out = new Float32Array(n * n * n)
  for (let z = 0, o = 0; z < n; z++) for (let y = 0; y < n; y++) {
    const row = ((z % h) * h + (y % h)) * h
    out.set(src.subarray(row, row + h), o); out.set(src.subarray(row, row + h), o + h); o += n
  }
  return out
}

/** A wrapping volume of side `h` drawn at twice the side, trilinear between its voxel centres. */
function doubled(src: Float32Array, h: number, a = new Float32Array(h * 2 * h * h), b = new Float32Array(h * 2 * h * 2 * h)): Float32Array {
  const n = h * 2
  for (let row = 0, o = 0; row < h * h; row++) {
    const r = row * h
    for (let x = 0; x < h; x++) {
      const c = src[r + x], l = src[r + (x === 0 ? h - 1 : x - 1)], g = src[r + (x === h - 1 ? 0 : x + 1)]
      a[o++] = c * 0.75 + l * 0.25; a[o++] = c * 0.75 + g * 0.25
    }
  }
  for (let z = 0; z < h; z++) for (let y = 0; y < h; y++) {
    const c = (z * h + y) * n, l = (z * h + (y === 0 ? h - 1 : y - 1)) * n, g = (z * h + (y === h - 1 ? 0 : y + 1)) * n
    const o0 = (z * n + y * 2) * n, o1 = o0 + n
    for (let x = 0; x < n; x++) { const v = a[c + x] * 0.75; b[o0 + x] = v + a[l + x] * 0.25; b[o1 + x] = v + a[g + x] * 0.25 }
  }
  const out = new Float32Array(n * n * n), slab = n * n
  for (let z = 0; z < h; z++) {
    const c = z * slab, l = (z === 0 ? h - 1 : z - 1) * slab, g = (z === h - 1 ? 0 : z + 1) * slab
    const o0 = z * 2 * slab, o1 = o0 + slab
    for (let i = 0; i < slab; i++) { const v = b[c + i] * 0.75; out[o0 + i] = v + b[l + i] * 0.25; out[o1 + i] = v + b[g + i] * 0.25 }
  }
  return out
}

const byte = (v: number): number => v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255)

/**
 * The shape volume, RGBA8, x fastest then y then z. R is the Perlin-Worley base, G, B and A the
 * cell noise at 4, 8 and 16 cells with their finer octaves folded in.
 * Unchanged for Looks 0..2, paintedDeck, and cloudShadow.
 */
export function bakeCloudShape(n = SHAPE_SIZE, seed = ATLAS_SEED): Uint8Array {
  const len = n * n * n, half = n >> 1
  const halfScratch = new Float32Array(half * half * half)
  const dA = new Float32Array(n * half * half), dB = new Float32Array(n * n * half)
  const w4 = doubled(worleyVolume(half, 4, seed ^ 0x11, halfScratch), half, dA, dB)
  const w8 = doubled(worleyVolume(half, 8, seed ^ 0x22, halfScratch), half, dA, dB)
  const w16 = twice(worleyVolume(half, 8, seed ^ 0x33, halfScratch), half)
  const w32 = twice(worleyVolume(half, 16, seed ^ 0x44, halfScratch), half)
  const p4 = doubled(perlinVolume(half, 4, seed ^ 0x55, halfScratch), half, dA, dB)
  const p8 = doubled(perlinVolume(half, 8, seed ^ 0x66, halfScratch), half, dA, dB)
  const p16 = twice(perlinVolume(half, 8, seed ^ 0x77, halfScratch), half)
  const data = new Uint8Array(len * 4)
  const BINS = 4096, count = new Uint32Array(BINS), bins = new Uint16Array(len)
  for (let i = 0, o = 0; i < len; i++, o += 4) {
    const g = w4[i] * 0.625 + w8[i] * 0.25 + w16[i] * 0.125
    const b = w8[i] * 0.625 + w16[i] * 0.25 + w32[i] * 0.125
    const a = w16[i] * 0.75 + w32[i] * 0.25
    const perlin = Math.min(1, Math.max(0, 0.5 + 0.5 * (p4[i] * 0.57 + p8[i] * 0.29 + p16[i] * 0.14) * 1.25))
    const floor = g * 0.85
    const base = Math.fround(floor + perlin * (1 - floor))
    const bin = Math.min(BINS - 1, Math.max(0, Math.floor(base * BINS)))
    bins[i] = bin
    count[bin]++
    data[o + 1] = byte(g); data[o + 2] = byte(b); data[o + 3] = byte(a)
  }
  const rankByte = new Uint8Array(BINS)
  for (let k = 0, below = 0; k < BINS; k++) { rankByte[k] = byte((below + count[k] * 0.5) / len); below += count[k] }
  for (let i = 0, o = 0; i < len; i++, o += 4) data[o] = rankByte[bins[i]]
  return data
}

/** The detail volume, RGBA8: finer cell noise at 4, 8 and 16 cells to the tile in R, G and B; A is 255. */
export function bakeCloudDetail(n = DETAIL_SIZE, seed = ATLAS_SEED): Uint8Array {
  const len = n * n * n
  const w4 = worleyVolume(n, 4, seed ^ 0x88), w8 = worleyVolume(n, 8, seed ^ 0x99), w16 = worleyVolume(n, Math.min(16, n >> 1), seed ^ 0xaa)
  const data = new Uint8Array(len * 4)
  for (let i = 0, o = 0; i < len; i++, o += 4) {
    data[o] = byte(w4[i] * 0.625 + w8[i] * 0.25 + w16[i] * 0.125)
    data[o + 1] = byte(w8[i] * 0.7 + w16[i] * 0.3)
    data[o + 2] = byte(w16[i])
    data[o + 3] = 255
  }
  return data
}

export interface CloudAtlas {
  readonly shape: Data3DTexture
  readonly detail: Data3DTexture
  /** Main-thread time the bake took, milliseconds. */
  readonly bakeMs: number
  /** Video memory the two textures take, bytes. */
  readonly bytes: number
}

function volumeTexture(data: Uint8Array, n: number, name: string): Data3DTexture {
  const t = new Data3DTexture(data, n, n, n)
  t.format = RGBAFormat; t.type = UnsignedByteType
  t.wrapS = t.wrapT = t.wrapR = RepeatWrapping
  t.minFilter = t.magFilter = LinearFilter
  t.generateMipmaps = false
  t.unpackAlignment = 1
  t.name = name
  t.needsUpdate = true
  return t
}

function storageVolumeTexture(n: number, name: string): Storage3DTexture {
  const t = new Storage3DTexture(n, n, n)
  t.format = RGBAFormat; t.type = UnsignedByteType
  t.wrapS = t.wrapT = t.wrapR = RepeatWrapping
  t.minFilter = t.magFilter = LinearFilter
  t.generateMipmaps = false
  t.mipmapsAutoUpdate = false
  t.name = name
  return t
}

let atlas: CloudAtlas | null = null
let cachedShapeBytes: Uint8Array | null = null

/**
 * Today's baked 64^3 + 32^3 atlas, completely untouched for looks 0..2, paintedDeck, and cloudShadow.
 * Made on first call and shared for the life of the page. Never disposed.
 */
export function cloudAtlas(): CloudAtlas {
  if (atlas) return atlas
  const from = performance.now()
  const shapeBytes = bakeCloudShape()
  cachedShapeBytes = shapeBytes
  const shape = volumeTexture(shapeBytes, SHAPE_SIZE, 'Cloud shape noise')
  const detail = volumeTexture(bakeCloudDetail(), DETAIL_SIZE, 'Cloud detail noise')
  atlas = { shape, detail, bakeMs: performance.now() - from, bytes: (SHAPE_SIZE ** 3 + DETAIL_SIZE ** 3) * 4 }
  try { performance.measure('cloud-atlas-bake', { start: from, duration: atlas.bakeMs }) } catch { /* ignore */ }
  return atlas
}

/** The atlas if a cloud graph has baked it, else null. Never bakes. */
export function bakedCloudAtlas(): CloudAtlas | null { return atlas }

let blank: Data3DTexture | null = null
/**
 * One voxel of no cloud, with the atlas textures' own settings: what a shader that reads the
 * shape noise is built with before the atlas exists, so the atlas can take its place later
 * without the shader changing.
 */
export function blankCloudVolume(): Data3DTexture {
  return blank ??= volumeTexture(new Uint8Array(4), 1, 'Cloud noise, not yet baked')
}

/** What the bake cost, for the Diagnostics report and tools; null before the first cloud graph. */
export function cloudAtlasStats(): { bakeMs: number; bytes: number } | null {
  return atlas ? { bakeMs: atlas.bakeMs, bytes: atlas.bytes } : null
}

// ---------------------------------------------------------------------------
// Priority #1: Lossless 3-band coarse empty-space SDF for Look 2 / Shape 3 & Look 3
// ---------------------------------------------------------------------------

/**
 * Bake the 32^3 RGBA8 lossless 3-band empty-space SDF directly from `shapeData`:
 *   R: periodic 3D EDT to dilated body >= 0.30 (globally lossless across every weather front)
 *   G: periodic 3D EDT to dilated body >= 0.50
 *   B: periodic 3D EDT to dilated body >= 0.68
 *   A: dilated 3x3x3 max(body) / SDF_BODY_CEIL (exact per-step shape-read skip predicate)
 */
export function bakeCloudSdf(shapeData: Uint8Array, shapeN = SHAPE_SIZE, n = SDF_SIZE): Uint8Array {
  const len = n * n * n, slab = n * n
  const maxRaw = new Float32Array(len)
  const ratio = Math.max(1, Math.round(shapeN / n))
  const sSlab = shapeN * shapeN
  for (let z = 0; z < shapeN; z++) {
    const cz0 = Math.min(n - 1, Math.floor(z / ratio)) * slab
    for (let y = 0; y < shapeN; y++) {
      const cy0 = cz0 + Math.min(n - 1, Math.floor(y / ratio)) * n
      const sRow = z * sSlab + y * shapeN
      for (let x = 0; x < shapeN; x++) {
        const o = (sRow + x) * 4
        const r = shapeData[o] * (1 / 255)
        const cells3 = (shapeData[o + 1] * 0.625 + shapeData[o + 2] * 0.25 + shapeData[o + 3] * 0.125) * (1 / 255)
        const body = Math.max(0, r - (1 - cells3) * 0.6 + 0.3)
        const idx = cy0 + Math.min(n - 1, Math.floor(x / ratio))
        if (body > maxRaw[idx]) maxRaw[idx] = body
      }
    }
  }
  // 1-cell 3x3x3 periodic max dilation guarantees trilinear sampling safety across cell boundaries.
  const dilated = new Float32Array(len)
  const occ0 = new Uint8Array(len), occ1 = new Uint8Array(len), occ2 = new Uint8Array(len)
  const [t0, t1, t2] = SDF_BAND_THRESHOLDS
  for (let z = 0, i = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++, i++) {
    let hi = 0
    for (let dz = -1; dz <= 1; dz++) {
      const zz = ((z + dz + n) % n) * slab
      for (let dy = -1; dy <= 1; dy++) {
        const yy = zz + ((y + dy + n) % n) * n
        for (let dx = -1; dx <= 1; dx++) {
          const v = maxRaw[yy + ((x + dx + n) % n)]
          if (v > hi) hi = v
        }
      }
    }
    dilated[i] = hi
    if (hi >= t0) occ0[i] = 1
    if (hi >= t1) occ1[i] = 1
    if (hi >= t2) occ2[i] = 1
  }
  const d0 = periodicSdf3D(occ0, n)
  const d1 = periodicSdf3D(occ1, n)
  const d2 = periodicSdf3D(occ2, n)
  const invScale = 1 / (n * SDF_MAX_TILES)
  const invCeil = 1 / SDF_BODY_CEIL
  const data = new Uint8Array(len * 4)
  for (let i = 0, o = 0; i < len; i++, o += 4) {
    data[o] = byte(Math.min(1, d0[i] * invScale))
    data[o + 1] = byte(Math.min(1, d1[i] * invScale))
    data[o + 2] = byte(Math.min(1, d2[i] * invScale))
    data[o + 3] = byte(Math.min(1, dilated[i] * invCeil))
  }
  return data
}

/**
 * Bake a 32^3 RGBA8 periodic divergence-free 3D curl-noise volume (central-difference curl of 3
 * periodic Perlin potentials at 4 + 8 cells). Mapped [-1, 1] -> [0, 1] in RGB; A = 255.
 */
export function bakeCloudCurl(n = CURL_SIZE, seed = ATLAS_SEED): Uint8Array {
  const len = n * n * n, slab = n * n
  const px4 = perlinVolume(n, 4, seed ^ 0xc1), px8 = perlinVolume(n, 8, seed ^ 0xc2)
  const py4 = perlinVolume(n, 4, seed ^ 0xc3), py8 = perlinVolume(n, 8, seed ^ 0xc4)
  const pz4 = perlinVolume(n, 4, seed ^ 0xc5), pz8 = perlinVolume(n, 8, seed ^ 0xc6)
  const psiX = new Float32Array(len), psiY = new Float32Array(len), psiZ = new Float32Array(len)
  for (let i = 0; i < len; i++) {
    psiX[i] = px4[i] * 0.68 + px8[i] * 0.32
    psiY[i] = py4[i] * 0.68 + py8[i] * 0.32
    psiZ[i] = pz4[i] * 0.68 + pz8[i] * 0.32
  }
  const cx = new Float32Array(len), cy = new Float32Array(len), cz = new Float32Array(len)
  let peak = 1e-6
  for (let z = 0, i = 0; z < n; z++) {
    const zm = ((z + n - 1) % n) * slab, zp = ((z + 1) % n) * slab, z0 = z * slab
    for (let y = 0; y < n; y++) {
      const ym = ((y + n - 1) % n) * n, yp = ((y + 1) % n) * n, y0 = y * n
      for (let x = 0; x < n; x++, i++) {
        const xm = (x + n - 1) % n, xp = (x + 1) % n
        const vx = (psiZ[z0 + yp + x] - psiZ[z0 + ym + x]) - (psiY[zp + y0 + x] - psiY[zm + y0 + x])
        const vy = (psiX[zp + y0 + x] - psiX[zm + y0 + x]) - (psiZ[z0 + y0 + xp] - psiZ[z0 + y0 + xm])
        const vz = (psiY[z0 + y0 + xp] - psiY[z0 + y0 + xm]) - (psiX[z0 + yp + x] - psiX[z0 + ym + x])
        cx[i] = vx; cy[i] = vy; cz[i] = vz
        const a = Math.max(Math.abs(vx), Math.abs(vy), Math.abs(vz))
        if (a > peak) peak = a
      }
    }
  }
  const invPeak = 1 / peak
  const data = new Uint8Array(len * 4)
  for (let i = 0, o = 0; i < len; i++, o += 4) {
    data[o] = byte(cx[i] * invPeak * 0.5 + 0.5)
    data[o + 1] = byte(cy[i] * invPeak * 0.5 + 0.5)
    data[o + 2] = byte(cz[i] * invPeak * 0.5 + 0.5)
    data[o + 3] = 255
  }
  return data
}

let sdfTexCpu: Data3DTexture | null = null
let curlTexCpu: Data3DTexture | null = null

/**
 * Lazily baked 32^3 RGBA8 lossless 3-band empty-space SDF derived from `cloudAtlas()` (131 KiB).
 * Allocated only when `post.cloudSdfSkip` or Look 3 is enabled; zero cost when off.
 */
export function cloudSdfAtlas(): Data3DTexture {
  if (sdfTexCpu) return sdfTexCpu
  cloudAtlas()
  const shapeBytes = cachedShapeBytes ?? bakeCloudShape()
  sdfTexCpu = volumeTexture(bakeCloudSdf(shapeBytes, SHAPE_SIZE, SDF_SIZE), SDF_SIZE, 'Cloud lossless 3-band SDF (32³)')
  return sdfTexCpu
}

function cloudCurlAtlasCpu(): Data3DTexture {
  return curlTexCpu ??= volumeTexture(bakeCloudCurl(CURL_SIZE, ATLAS_SEED), CURL_SIZE, 'Cloud 3D curl noise (32³ CPU)')
}

// ---------------------------------------------------------------------------
// Look 3: Desktop WebGPU one-shot compute 128^3 atlas + 32^3 curl + 32^3 3-band SDF
// (cleanly falls back to 64^3 CPU on mobile and WebGL 2 with shared texture contract)
// ---------------------------------------------------------------------------

const ATLAS_COMMON_WGSL = /* wgsl */ `
const SHAPE_N : u32 = ${SHAPE_SIZE_GPU}u;
const DETAIL_N : u32 = ${DETAIL_SIZE}u;
const CURL_N : u32 = ${CURL_SIZE}u;
const BINS : u32 = 4096u;
const SEED : u32 = ${ATLAS_SEED}u;
const SDF_MAX_TILES : f32 = ${SDF_MAX_TILES};
const SDF_BODY_CEIL : f32 = ${SDF_BODY_CEIL};
const TAU : f32 = 6.283185307179586;

fn hash3u(x : u32, y : u32, z : u32, seed : u32) -> f32 {
  var h : u32 = (x * 0x27d4eb2du) ^ (y * 0x165667b1u) ^ (z * 0x9e3779b1u) ^ seed;
  h = (h ^ (h >> 15u)) * 0x2c1b3c6du;
  h = (h ^ (h >> 12u)) * 0x297a2d39u;
  return f32(h ^ (h >> 15u)) * (1.0 / 4294967296.0);
}

fn worley3(pos : vec3<f32>, freq : u32, seed : u32) -> f32 {
  let f = f32(freq);
  let p = pos * f;
  let cell = vec3<i32>(floor(p));
  let q = fract(p);
  let near = vec3<i32>(select(1, -1, q.x < 0.5), select(1, -1, q.y < 0.5), select(1, -1, q.z < 0.5));
  var ozArr = array<i32, 3>(0, near.z, -near.z);
  var oyArr = array<i32, 3>(0, near.y, -near.y);
  var oxArr = array<i32, 3>(0, near.x, -near.x);
  var gzArr = array<f32, 3>(0.0, select(1.0 - q.z, q.z, near.z < 0), select(q.z, 1.0 - q.z, near.z < 0));
  var gyArr = array<f32, 3>(0.0, select(1.0 - q.y, q.y, near.y < 0), select(q.y, 1.0 - q.y, near.y < 0));
  var gxArr = array<f32, 3>(0.0, select(1.0 - q.x, q.x, near.x < 0), select(q.x, 1.0 - q.x, near.x < 0));
  var best : f32 = 1.0;
  let fi = i32(freq);
  for (var kz : u32 = 0u; kz < 3u; kz = kz + 1u) {
    let gz2 = gzArr[kz] * gzArr[kz];
    if (gz2 >= best) { break; }
    let dz = ozArr[kz];
    let cz = u32((cell.z + dz + fi) % fi);
    let oz = f32(dz) - q.z;
    for (var ky : u32 = 0u; ky < 3u; ky = ky + 1u) {
      let gzy2 = gz2 + gyArr[ky] * gyArr[ky];
      if (gzy2 >= best) { break; }
      let dy = oyArr[ky];
      let cy = u32((cell.y + dy + fi) % fi);
      let oy = f32(dy) - q.y;
      for (var kx : u32 = 0u; kx < 3u; kx = kx + 1u) {
        if (gzy2 + gxArr[kx] * gxArr[kx] >= best) { break; }
        let dx = oxArr[kx];
        let cx = u32((cell.x + dx + fi) % fi);
        let ox = f32(dx) - q.x;
        let fx = ox + hash3u(cx, cy, cz, seed);
        let fy = oy + hash3u(cx, cy, cz, seed ^ 0x51ed27u);
        let fz = oz + hash3u(cx, cy, cz, seed ^ 0x2f6b1du);
        let d = fx * fx + fy * fy + fz * fz;
        if (d < best) { best = d; }
      }
    }
  }
  return select(0.0, 1.0 - sqrt(best), best < 1.0);
}

fn grad3(x : u32, y : u32, z : u32, seed : u32) -> vec3<f32> {
  let u = hash3u(x, y, z, seed) * 2.0 - 1.0;
  let a = hash3u(x, y, z, seed ^ 0x7a3c19u) * TAU;
  let r = sqrt(max(0.0, 1.0 - u * u));
  return vec3<f32>(r * cos(a), r * sin(a), u);
}

fn perlin3(pos : vec3<f32>, freq : u32, seed : u32) -> f32 {
  let f = f32(freq);
  let p = pos * f;
  let c0 = vec3<u32>(floor(p)) % vec3<u32>(freq);
  let c1 = (c0 + vec3<u32>(1u)) % vec3<u32>(freq);
  let t = fract(p);
  let u = t - vec3<f32>(1.0);
  let s = t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
  let n000 = dot(grad3(c0.x, c0.y, c0.z, seed), vec3<f32>(t.x, t.y, t.z));
  let n100 = dot(grad3(c1.x, c0.y, c0.z, seed), vec3<f32>(u.x, t.y, t.z));
  let n010 = dot(grad3(c0.x, c1.y, c0.z, seed), vec3<f32>(t.x, u.y, t.z));
  let n110 = dot(grad3(c1.x, c1.y, c0.z, seed), vec3<f32>(u.x, u.y, t.z));
  let n001 = dot(grad3(c0.x, c0.y, c1.z, seed), vec3<f32>(t.x, t.y, u.z));
  let n101 = dot(grad3(c1.x, c0.y, c1.z, seed), vec3<f32>(u.x, t.y, u.z));
  let n011 = dot(grad3(c0.x, c1.y, c1.z, seed), vec3<f32>(t.x, u.y, u.z));
  let n111 = dot(grad3(c1.x, c1.y, c1.z, seed), vec3<f32>(u.x, u.y, u.z));
  let x00 = mix(n000, n100, s.x);
  let x10 = mix(n010, n110, s.x);
  let x01 = mix(n001, n101, s.x);
  let x11 = mix(n011, n111, s.x);
  return mix(mix(x00, x10, s.y), mix(x01, x11, s.y), s.z) * 1.5;
}

fn packU8(v : f32) -> u32 {
  return u32(clamp(v, 0.0, 1.0) * 255.0 + 0.5);
}
`

/** Separate per-pass WGSL compute modules so resource bindings never collide across entry points. */
export const CLOUD_ATLAS_COMPUTE_MODULES = {
  bakeShapeRaw: `${ATLAS_COMMON_WGSL}
@group(0) @binding(0) var<storage, read_write> shapeRaw : array<u32>;
@group(0) @binding(1) var<storage, read_write> rawBins : array<u32>;
@group(0) @binding(2) var<storage, read_write> hist : array<atomic<u32>>;

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  if (gid.x >= SHAPE_N || gid.y >= SHAPE_N || gid.z >= SHAPE_N) { return; }
  let uvw = (vec3<f32>(gid) + vec3<f32>(0.5)) / f32(SHAPE_N);
  let w4 = worley3(uvw, 4u, SEED ^ 0x11u);
  let w8 = worley3(uvw, 8u, SEED ^ 0x22u);
  let w16 = worley3(uvw, 16u, SEED ^ 0x33u);
  let w32 = worley3(uvw, 32u, SEED ^ 0x44u);
  let p4 = perlin3(uvw, 4u, SEED ^ 0x55u);
  let p8 = perlin3(uvw, 8u, SEED ^ 0x66u);
  let p16 = perlin3(uvw, 16u, SEED ^ 0x77u);
  let g = w4 * 0.625 + w8 * 0.25 + w16 * 0.125;
  let b = w8 * 0.625 + w16 * 0.25 + w32 * 0.125;
  let a = w16 * 0.75 + w32 * 0.25;
  let perlin = clamp(0.5 + 0.5 * (p4 * 0.57 + p8 * 0.29 + p16 * 0.14) * 1.25, 0.0, 1.0);
  let fl = g * 0.85;
  let base = fl + perlin * (1.0 - fl);
  let bin = min(BINS - 1u, u32(max(0.0, base * f32(BINS))));
  let idx = (gid.z * SHAPE_N + gid.y) * SHAPE_N + gid.x;
  shapeRaw[idx] = packU8(g) | (packU8(b) << 8u) | (packU8(a) << 16u);
  rawBins[idx] = bin;
  atomicAdd(&hist[bin], 1u);
}
`,
  rankPrefixSum: /* wgsl */ `
const SHAPE_N : u32 = ${SHAPE_SIZE_GPU}u;
@group(0) @binding(0) var<storage, read> histRead : array<u32>;
@group(0) @binding(1) var<storage, read_write> rankLut : array<f32>;

var<workgroup> wgSums : array<u32, 256>;
var<workgroup> wgOffsets : array<u32, 256>;

@compute @workgroup_size(256, 1, 1)
fn main(@builtin(local_invocation_id) lid : vec3<u32>) {
  let baseBin = lid.x * 16u;
  var localSum : u32 = 0u;
  for (var i : u32 = 0u; i < 16u; i = i + 1u) {
    localSum = localSum + histRead[baseBin + i];
  }
  wgSums[lid.x] = localSum;
  workgroupBarrier();
  if (lid.x == 0u) {
    var acc : u32 = 0u;
    for (var j : u32 = 0u; j < 256u; j = j + 1u) {
      wgOffsets[j] = acc;
      acc = acc + wgSums[j];
    }
  }
  workgroupBarrier();
  var below : u32 = wgOffsets[lid.x];
  let invTotal = 1.0 / f32(SHAPE_N * SHAPE_N * SHAPE_N);
  for (var i : u32 = 0u; i < 16u; i = i + 1u) {
    let c = histRead[baseBin + i];
    rankLut[baseBin + i] = clamp((f32(below) + f32(c) * 0.5) * invTotal, 0.0, 1.0);
    below = below + c;
  }
}
`,
  writeShapeAndMaxBody: /* wgsl */ `
const SHAPE_N : u32 = ${SHAPE_SIZE_GPU}u;
const CURL_N : u32 = ${CURL_SIZE}u;
const SDF_BODY_CEIL : f32 = ${SDF_BODY_CEIL};
@group(0) @binding(0) var<storage, read> shapeRawRead : array<u32>;
@group(0) @binding(1) var<storage, read> rawBinsRead : array<u32>;
@group(0) @binding(2) var<storage, read> rankLutRead : array<f32>;
@group(0) @binding(3) var shapeOut : texture_storage_3d<rgba8unorm, write>;
@group(0) @binding(4) var<storage, read_write> maxBodyQ : array<atomic<u32>>;

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  if (gid.x >= SHAPE_N || gid.y >= SHAPE_N || gid.z >= SHAPE_N) { return; }
  let idx = (gid.z * SHAPE_N + gid.y) * SHAPE_N + gid.x;
  let packed = shapeRawRead[idx];
  let r = rankLutRead[rawBinsRead[idx]];
  let g = f32(packed & 255u) * (1.0 / 255.0);
  let b = f32((packed >> 8u) & 255u) * (1.0 / 255.0);
  let a = f32((packed >> 16u) & 255u) * (1.0 / 255.0);
  textureStore(shapeOut, vec3<i32>(gid), vec4<f32>(r, g, b, a));
  let cells3 = g * 0.625 + b * 0.25 + a * 0.125;
  let body = max(0.0, r - (1.0 - cells3) * 0.6 + 0.3);
  let q = u32(clamp(body / SDF_BODY_CEIL, 0.0, 1.0) * 65535.0 + 0.5);
  let c = gid >> vec3<u32>(2u);
  let cIdx = (c.z * CURL_N + c.y) * CURL_N + c.x;
  atomicMax(&maxBodyQ[cIdx], q);
}
`,
  bakeDetail: `${ATLAS_COMMON_WGSL}
@group(0) @binding(0) var detailOut : texture_storage_3d<rgba8unorm, write>;

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  if (gid.x >= DETAIL_N || gid.y >= DETAIL_N || gid.z >= DETAIL_N) { return; }
  let uvw = (vec3<f32>(gid) + vec3<f32>(0.5)) / f32(DETAIL_N);
  let w4 = worley3(uvw, 4u, SEED ^ 0x88u);
  let w8 = worley3(uvw, 8u, SEED ^ 0x99u);
  let w16 = worley3(uvw, 16u, SEED ^ 0xaau);
  textureStore(detailOut, vec3<i32>(gid), vec4<f32>(
    w4 * 0.625 + w8 * 0.25 + w16 * 0.125,
    w8 * 0.7 + w16 * 0.3,
    w16,
    1.0,
  ));
}
`,
  bakeCurl: `${ATLAS_COMMON_WGSL}
@group(0) @binding(0) var curlOut : texture_storage_3d<rgba8unorm, write>;

fn psiAt(c : vec3<u32>) -> vec3<f32> {
  let uvw = (vec3<f32>(c) + vec3<f32>(0.5)) / f32(CURL_N);
  let px = perlin3(uvw, 4u, SEED ^ 0xc1u) * 0.68 + perlin3(uvw, 8u, SEED ^ 0xc2u) * 0.32;
  let py = perlin3(uvw, 4u, SEED ^ 0xc3u) * 0.68 + perlin3(uvw, 8u, SEED ^ 0xc4u) * 0.32;
  let pz = perlin3(uvw, 4u, SEED ^ 0xc5u) * 0.68 + perlin3(uvw, 8u, SEED ^ 0xc6u) * 0.32;
  return vec3<f32>(px, py, pz);
}

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  if (gid.x >= CURL_N || gid.y >= CURL_N || gid.z >= CURL_N) { return; }
  let xm = (gid.x + CURL_N - 1u) % CURL_N;
  let xp = (gid.x + 1u) % CURL_N;
  let ym = (gid.y + CURL_N - 1u) % CURL_N;
  let yp = (gid.y + 1u) % CURL_N;
  let zm = (gid.z + CURL_N - 1u) % CURL_N;
  let zp = (gid.z + 1u) % CURL_N;
  let pxm = psiAt(vec3<u32>(xm, gid.y, gid.z));
  let pxp = psiAt(vec3<u32>(xp, gid.y, gid.z));
  let pym = psiAt(vec3<u32>(gid.x, ym, gid.z));
  let pyp = psiAt(vec3<u32>(gid.x, yp, gid.z));
  let pzm = psiAt(vec3<u32>(gid.x, gid.y, zm));
  let pzp = psiAt(vec3<u32>(gid.x, gid.y, zp));
  let curlRaw = vec3<f32>(
    (pyp.z - pym.z) - (pzp.y - pzm.y),
    (pzp.x - pzm.x) - (pxp.z - pxm.z),
    (pxp.y - pxm.y) - (pyp.x - pym.x),
  );
  let curlEnc = clamp(curlRaw * 0.74, vec3<f32>(-1.0), vec3<f32>(1.0)) * 0.5 + vec3<f32>(0.5);
  textureStore(curlOut, vec3<i32>(gid), vec4<f32>(curlEnc, 1.0));
}
`,
  dilateMaxBody: /* wgsl */ `
const CURL_N : u32 = ${CURL_SIZE}u;
const SDF_BODY_CEIL : f32 = ${SDF_BODY_CEIL};
const T0 : f32 = ${SDF_BAND_THRESHOLDS[0]};
const T1 : f32 = ${SDF_BAND_THRESHOLDS[1]};
const T2 : f32 = ${SDF_BAND_THRESHOLDS[2]};
@group(0) @binding(0) var<storage, read> maxBodySrc : array<u32>;
@group(0) @binding(1) var<storage, read_write> edtOut : array<vec4<f32>>;

fn cIndex(x : u32, y : u32, z : u32) -> u32 {
  return (z * CURL_N + y) * CURL_N + x;
}

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  if (gid.x >= CURL_N || gid.y >= CURL_N || gid.z >= CURL_N) { return; }
  var hi : u32 = 0u;
  for (var dz : i32 = -1; dz <= 1; dz = dz + 1) {
    let zz = u32((i32(gid.z) + dz + i32(CURL_N)) % i32(CURL_N));
    for (var dy : i32 = -1; dy <= 1; dy = dy + 1) {
      let yy = u32((i32(gid.y) + dy + i32(CURL_N)) % i32(CURL_N));
      for (var dx : i32 = -1; dx <= 1; dx = dx + 1) {
        let xx = u32((i32(gid.x) + dx + i32(CURL_N)) % i32(CURL_N));
        hi = max(hi, maxBodySrc[cIndex(xx, yy, zz)]);
      }
    }
  }
  let maxNorm = f32(hi) * (1.0 / 65535.0);
  let maxBody = maxNorm * SDF_BODY_CEIL;
  edtOut[cIndex(gid.x, gid.y, gid.z)] = vec4<f32>(
    select(1e9, 0.0, maxBody >= T0),
    select(1e9, 0.0, maxBody >= T1),
    select(1e9, 0.0, maxBody >= T2),
    maxNorm,
  );
}
`,
  edtAxis3: /* wgsl */ `
const CURL_N : u32 = ${CURL_SIZE}u;
@group(0) @binding(0) var<storage, read> edtIn : array<vec4<f32>>;
@group(0) @binding(1) var<storage, read_write> edtOut : array<vec4<f32>>;

fn cIndex(x : u32, y : u32, z : u32) -> u32 {
  return (z * CURL_N + y) * CURL_N + x;
}

@compute @workgroup_size(4, 4, 4)
fn edtX(@builtin(global_invocation_id) gid : vec3<u32>) {
  if (gid.x >= CURL_N || gid.y >= CURL_N || gid.z >= CURL_N) { return; }
  let cur = edtIn[cIndex(gid.x, gid.y, gid.z)];
  var best = cur.xyz;
  for (var d : u32 = 1u; d <= 16u; d = d + 1u) {
    let d2 = vec3<f32>(f32(d * d));
    let xl = (gid.x + CURL_N - d) % CURL_N;
    let xr = (gid.x + d) % CURL_N;
    best = min(best, min(edtIn[cIndex(xl, gid.y, gid.z)].xyz, edtIn[cIndex(xr, gid.y, gid.z)].xyz) + d2);
  }
  edtOut[cIndex(gid.x, gid.y, gid.z)] = vec4<f32>(best, cur.w);
}

@compute @workgroup_size(4, 4, 4)
fn edtY(@builtin(global_invocation_id) gid : vec3<u32>) {
  if (gid.x >= CURL_N || gid.y >= CURL_N || gid.z >= CURL_N) { return; }
  let cur = edtIn[cIndex(gid.x, gid.y, gid.z)];
  var best = cur.xyz;
  for (var d : u32 = 1u; d <= 16u; d = d + 1u) {
    let d2 = vec3<f32>(f32(d * d));
    let yl = (gid.y + CURL_N - d) % CURL_N;
    let yr = (gid.y + d) % CURL_N;
    best = min(best, min(edtIn[cIndex(gid.x, yl, gid.z)].xyz, edtIn[cIndex(gid.x, yr, gid.z)].xyz) + d2);
  }
  edtOut[cIndex(gid.x, gid.y, gid.z)] = vec4<f32>(best, cur.w);
}
`,
  edtZWriteSdf: /* wgsl */ `
const CURL_N : u32 = ${CURL_SIZE}u;
const SDF_MAX_TILES : f32 = ${SDF_MAX_TILES};
@group(0) @binding(0) var<storage, read> edtInZ : array<vec4<f32>>;
@group(0) @binding(1) var sdfOut : texture_storage_3d<rgba8unorm, write>;

fn cIndex(x : u32, y : u32, z : u32) -> u32 {
  return (z * CURL_N + y) * CURL_N + x;
}

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid : vec3<u32>) {
  if (gid.x >= CURL_N || gid.y >= CURL_N || gid.z >= CURL_N) { return; }
  let cur = edtInZ[cIndex(gid.x, gid.y, gid.z)];
  var best = cur.xyz;
  for (var d : u32 = 1u; d <= 16u; d = d + 1u) {
    let d2 = vec3<f32>(f32(d * d));
    let zl = (gid.z + CURL_N - d) % CURL_N;
    let zr = (gid.z + d) % CURL_N;
    best = min(best, min(edtInZ[cIndex(gid.x, gid.y, zl)].xyz, edtInZ[cIndex(gid.x, gid.y, zr)].xyz) + d2);
  }
  let distVox = select(vec3<f32>(16.0), sqrt(best), best < vec3<f32>(1e8));
  let sdfNorm = clamp(distVox / (f32(CURL_N) * SDF_MAX_TILES), vec3<f32>(0.0), vec3<f32>(1.0));
  textureStore(sdfOut, vec3<i32>(gid), vec4<f32>(sdfNorm, cur.w));
}
`,
} as const

export type CloudAtlasTexture = Data3DTexture | Storage3DTexture

export interface CloudAtlasLook3 {
  shape: CloudAtlasTexture
  detail: CloudAtlasTexture
  curl: CloudAtlasTexture
  sdf: CloudAtlasTexture
  tier: 'cpu' | 'gpu'
  shapeSize: number
  bakeMs: number
  gpuComputeMs: number
  bytes: number
}

const BU = { COPY_DST: 0x0008, STORAGE: 0x0080 }

let atlas3: CloudAtlasLook3 | null = null
let atlas3Pending = false
let atlas3GpuTried = false

function isDesktopWebGpuCandidate(): boolean {
  if (postCloudComputeAtlas.value < 0.5) return false
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false
  if (!('gpu' in navigator)) return false
  if (/(?:^|[?&])webgl=1(?:&|$)/.test(window.location?.search ?? '')) return false
  return resolvedQualityProfile() !== 'mobile'
}

function populateLook3Cpu(target: CloudAtlasLook3): CloudAtlasLook3 {
  const from = performance.now()
  const base = cloudAtlas()
  target.shape = base.shape
  target.detail = base.detail
  target.curl = cloudCurlAtlasCpu()
  target.sdf = cloudSdfAtlas()
  target.tier = 'cpu'
  target.shapeSize = SHAPE_SIZE
  target.bakeMs = performance.now() - from
  target.gpuComputeMs = 0
  target.bytes = (SHAPE_SIZE ** 3 + DETAIL_SIZE ** 3 + CURL_SIZE ** 3 + SDF_SIZE ** 3) * 4
  atlas3Pending = false
  return target
}

interface RendererLike {
  initTexture?(tex: unknown): void
  backend?: {
    isWebGPUBackend?: boolean
    device?: GPUDevice | null
    get?(tex: unknown): { texture?: GPUTexture } | undefined
  }
}

function tryBakeLook3WebGpu(target: CloudAtlasLook3, renderer: RendererLike): boolean {
  const backend = renderer.backend
  const device = backend?.isWebGPUBackend ? backend.device : null
  if (!device || typeof renderer.initTexture !== 'function' || typeof backend?.get !== 'function') return false
  const shapeTex = storageVolumeTexture(SHAPE_SIZE_GPU, 'Cloud Look 3 shape (128³ WebGPU compute)')
  const detailTex = storageVolumeTexture(DETAIL_SIZE, 'Cloud Look 3 detail (32³ WebGPU compute)')
  const curlTex = storageVolumeTexture(CURL_SIZE, 'Cloud Look 3 3D curl (32³ WebGPU compute)')
  const sdfTex = storageVolumeTexture(SDF_SIZE, 'Cloud Look 3 3-band SDF (32³ WebGPU compute)')
  const from = performance.now()
  renderer.initTexture(shapeTex)
  renderer.initTexture(detailTex)
  renderer.initTexture(curlTex)
  renderer.initTexture(sdfTex)
  const shapeGpu = backend.get(shapeTex)?.texture
  const detailGpu = backend.get(detailTex)?.texture
  const curlGpu = backend.get(curlTex)?.texture
  const sdfGpu = backend.get(sdfTex)?.texture
  if (!shapeGpu || !detailGpu || !curlGpu || !sdfGpu) return false

  const shapeVoxels = SHAPE_SIZE_GPU ** 3
  const curlVoxels = CURL_SIZE ** 3
  const shapeRawBuf = device.createBuffer({ label: 'cloud3 shape raw', size: shapeVoxels * 4, usage: BU.STORAGE })
  const rawBinsBuf = device.createBuffer({ label: 'cloud3 bins', size: shapeVoxels * 4, usage: BU.STORAGE })
  const histBuf = device.createBuffer({ label: 'cloud3 hist', size: 4096 * 4, usage: BU.STORAGE | BU.COPY_DST })
  const rankLutBuf = device.createBuffer({ label: 'cloud3 rank lut', size: 4096 * 4, usage: BU.STORAGE })
  const maxBodyBuf = device.createBuffer({ label: 'cloud3 maxBodyQ', size: curlVoxels * 4, usage: BU.STORAGE | BU.COPY_DST })
  const edtBufA = device.createBuffer({ label: 'cloud3 edt A', size: curlVoxels * 16, usage: BU.STORAGE })
  const edtBufB = device.createBuffer({ label: 'cloud3 edt B', size: curlVoxels * 16, usage: BU.STORAGE })

  const pipe = (label: string, code: string, entryPoint = 'main') => device.createComputePipeline({
    label: `cloud3 ${label}`, layout: 'auto',
    compute: { module: device.createShaderModule({ label: `cloud3 ${label}`, code }), entryPoint },
  })
  const pShapeRaw = pipe('bakeShapeRaw', CLOUD_ATLAS_COMPUTE_MODULES.bakeShapeRaw)
  const pRank = pipe('rankPrefixSum', CLOUD_ATLAS_COMPUTE_MODULES.rankPrefixSum)
  const pWriteShape = pipe('writeShapeAndMaxBody', CLOUD_ATLAS_COMPUTE_MODULES.writeShapeAndMaxBody)
  const pDetail = pipe('bakeDetail', CLOUD_ATLAS_COMPUTE_MODULES.bakeDetail)
  const pCurl = pipe('bakeCurl', CLOUD_ATLAS_COMPUTE_MODULES.bakeCurl)
  const pDilate = pipe('dilateMaxBody', CLOUD_ATLAS_COMPUTE_MODULES.dilateMaxBody)
  const edtMod = device.createShaderModule({ label: 'cloud3 edtAxis3', code: CLOUD_ATLAS_COMPUTE_MODULES.edtAxis3 })
  const pEdtX = device.createComputePipeline({ label: 'cloud3 edtX', layout: 'auto', compute: { module: edtMod, entryPoint: 'edtX' } })
  const pEdtY = device.createComputePipeline({ label: 'cloud3 edtY', layout: 'auto', compute: { module: edtMod, entryPoint: 'edtY' } })
  const pEdtZ = pipe('edtZWriteSdf', CLOUD_ATLAS_COMPUTE_MODULES.edtZWriteSdf)

  const bg = (pipeline: GPUComputePipeline, entries: GPUBindGroupEntry[]) =>
    device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries })

  const bgShapeRaw = bg(pShapeRaw, [
    { binding: 0, resource: { buffer: shapeRawBuf } },
    { binding: 1, resource: { buffer: rawBinsBuf } },
    { binding: 2, resource: { buffer: histBuf } },
  ])
  const bgRank = bg(pRank, [
    { binding: 0, resource: { buffer: histBuf } },
    { binding: 1, resource: { buffer: rankLutBuf } },
  ])
  const bgWriteShape = bg(pWriteShape, [
    { binding: 0, resource: { buffer: shapeRawBuf } },
    { binding: 1, resource: { buffer: rawBinsBuf } },
    { binding: 2, resource: { buffer: rankLutBuf } },
    { binding: 3, resource: shapeGpu.createView({ dimension: '3d' }) },
    { binding: 4, resource: { buffer: maxBodyBuf } },
  ])
  const bgDetail = bg(pDetail, [{ binding: 0, resource: detailGpu.createView({ dimension: '3d' }) }])
  const bgCurl = bg(pCurl, [{ binding: 0, resource: curlGpu.createView({ dimension: '3d' }) }])
  const bgDilate = bg(pDilate, [
    { binding: 0, resource: { buffer: maxBodyBuf } },
    { binding: 1, resource: { buffer: edtBufA } },
  ])
  const bgEdtX = bg(pEdtX, [
    { binding: 0, resource: { buffer: edtBufA } },
    { binding: 1, resource: { buffer: edtBufB } },
  ])
  const bgEdtY = bg(pEdtY, [
    { binding: 0, resource: { buffer: edtBufB } },
    { binding: 1, resource: { buffer: edtBufA } },
  ])
  const bgEdtZ = bg(pEdtZ, [
    { binding: 0, resource: { buffer: edtBufA } },
    { binding: 1, resource: sdfGpu.createView({ dimension: '3d' }) },
  ])

  const enc = device.createCommandEncoder({ label: 'cloud3 128^3 compute bake' })
  enc.clearBuffer(histBuf)
  enc.clearBuffer(maxBodyBuf)
  const g128 = SHAPE_SIZE_GPU / 4
  const g32 = CURL_SIZE / 4
  const pass = enc.beginComputePass({ label: 'cloud3 compute passes' })
  pass.setPipeline(pShapeRaw); pass.setBindGroup(0, bgShapeRaw); pass.dispatchWorkgroups(g128, g128, g128)
  pass.setPipeline(pRank); pass.setBindGroup(0, bgRank); pass.dispatchWorkgroups(1, 1, 1)
  pass.setPipeline(pWriteShape); pass.setBindGroup(0, bgWriteShape); pass.dispatchWorkgroups(g128, g128, g128)
  pass.setPipeline(pDetail); pass.setBindGroup(0, bgDetail); pass.dispatchWorkgroups(g32, g32, g32)
  pass.setPipeline(pCurl); pass.setBindGroup(0, bgCurl); pass.dispatchWorkgroups(g32, g32, g32)
  pass.setPipeline(pDilate); pass.setBindGroup(0, bgDilate); pass.dispatchWorkgroups(g32, g32, g32)
  pass.setPipeline(pEdtX); pass.setBindGroup(0, bgEdtX); pass.dispatchWorkgroups(g32, g32, g32)
  pass.setPipeline(pEdtY); pass.setBindGroup(0, bgEdtY); pass.dispatchWorkgroups(g32, g32, g32)
  pass.setPipeline(pEdtZ); pass.setBindGroup(0, bgEdtZ); pass.dispatchWorkgroups(g32, g32, g32)
  pass.end()
  device.queue.submit([enc.finish()])

  target.shape = shapeTex
  target.detail = detailTex
  target.curl = curlTex
  target.sdf = sdfTex
  target.tier = 'gpu'
  target.shapeSize = SHAPE_SIZE_GPU
  target.bakeMs = performance.now() - from
  target.bytes = (SHAPE_SIZE_GPU ** 3 + DETAIL_SIZE ** 3 + CURL_SIZE ** 3 + SDF_SIZE ** 3) * 4
  atlas3Pending = false
  try {
    performance.measure('cloud-atlas-gpu-submit', {
      start: from, duration: target.bakeMs, detail: { tier: target.tier, shapeSize: target.shapeSize, bytes: target.bytes },
    })
  } catch { /* ignore */ }

  const cleanup = () => {
    shapeRawBuf.destroy(); rawBinsBuf.destroy(); histBuf.destroy()
    rankLutBuf.destroy(); maxBodyBuf.destroy(); edtBufA.destroy(); edtBufB.destroy()
  }
  if (typeof device.queue.onSubmittedWorkDone === 'function') {
    device.queue.onSubmittedWorkDone().then(() => {
      target.gpuComputeMs = performance.now() - from
      try {
        performance.measure('cloud-atlas-gpu-compute', {
          start: from, duration: target.gpuComputeMs, detail: { tier: target.tier, shapeSize: target.shapeSize, bytes: target.bytes },
        })
      } catch { /* ignore */ }
      cleanup()
    }, cleanup)
  } else {
    cleanup()
  }
  return true
}

/** Look 3 atlas singleton (never built when post.cloudLook <= 2). */
export function cloudAtlasLook3(): CloudAtlasLook3 {
  if (atlas3) return atlas3
  if (isDesktopWebGpuCandidate()) {
    const ph = blankCloudVolume()
    const neutralCurl = volumeTexture(new Uint8Array([128, 128, 128, 255]), 1, 'Cloud Look 3 curl pending')
    const neutralSdf = volumeTexture(new Uint8Array([0, 0, 0, 255]), 1, 'Cloud Look 3 SDF pending')
    atlas3 = {
      shape: ph, detail: ph, curl: neutralCurl, sdf: neutralSdf,
      tier: 'cpu', shapeSize: 1, bakeMs: 0, gpuComputeMs: 0, bytes: 0,
    }
    atlas3Pending = true
    return atlas3
  }
  const created: CloudAtlasLook3 = {
    shape: blankCloudVolume(), detail: blankCloudVolume(), curl: blankCloudVolume(), sdf: blankCloudVolume(),
    tier: 'cpu', shapeSize: SHAPE_SIZE, bakeMs: 0, gpuComputeMs: 0, bytes: 0,
  }
  atlas3 = populateLook3Cpu(created)
  return atlas3
}

/** Populate Look 3's 128^3 WebGPU compute atlas on desktop WebGPU, or 64^3 CPU fallback on mobile/WebGL 2. */
export function ensureCloudAtlasLook3ForRenderer(renderer: unknown): CloudAtlasLook3 {
  const current = cloudAtlasLook3()
  if (!atlas3Pending && (current.tier === 'gpu' || atlas3GpuTried)) return current
  const r = renderer as RendererLike | null | undefined
  const wantGpu = postCloudComputeAtlas.value >= 0.5
    && resolvedQualityProfile() !== 'mobile'
    && Boolean(r?.backend?.isWebGPUBackend && r.backend.device)
  if (wantGpu && !atlas3GpuTried) {
    atlas3GpuTried = true
    try {
      if (tryBakeLook3WebGpu(current, r!)) return current
    } catch {
      // Clean fallback to deterministic 64^3 CPU atlas.
    }
  }
  if (atlas3Pending) populateLook3Cpu(current)
  return current
}

/** Look 3 atlas timing and memory telemetry; null when Look 3 has not been activated. */
export function cloudAtlasLook3Stats(): {
  tier: 'cpu' | 'gpu'
  shapeSize: number
  bakeMs: number
  gpuComputeMs: number
  bytes: number
} | null {
  return atlas3 && !atlas3Pending
    ? { tier: atlas3.tier, shapeSize: atlas3.shapeSize, bakeMs: atlas3.bakeMs, gpuComputeMs: atlas3.gpuComputeMs, bytes: atlas3.bytes }
    : null
}
