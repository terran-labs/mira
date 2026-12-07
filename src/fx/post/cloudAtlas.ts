/**
 * The cloud volume's noise, baked once at start (issue #384): two small 3D textures the low
 * deck's shader reads in place of hashing a lattice at every step (cloudStrata.ts, look 2).
 *
 *   shape   64^3 RGBA8   R  Perlin-Worley: a smooth field whose floor is lifted by inverted
 *                           cell noise, so its bulges are round heads packed against each other
 *                           (a cauliflower), not the blobs of a value-noise lattice; spread
 *                           evenly over 0..1, so a threshold t leaves 1 - t of the volume
 *                        G, B, A  inverted cell noise in three sizes (4, 8 and 16 cells to the
 *                           tile, each with two finer octaves): what carves the silhouette
 *   detail  32^3 RGBA8   R, G, B  finer inverted cell noise (4, 8 and 16 cells to the tile),
 *                           which eats the cloud's edge into wisps
 *
 * Both wrap in every direction, so the deck can tile them across the world and scroll them.
 * Nothing is downloaded: the textures are a pure function of ATLAS_SEED, the same on every
 * device, about 1.1 MB of video memory together and tens of milliseconds to bake. The bake runs
 * when the first cloud graph is built (behind the entry cover or the settings veil) and is kept
 * for the life of the page, across worlds.
 */
import { Data3DTexture, LinearFilter, RGBAFormat, RepeatWrapping, UnsignedByteType } from 'three/webgpu'

export const SHAPE_SIZE = 64, DETAIL_SIZE = 32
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
  // Per axis and voxel, three candidate cells: its own, then the nearer neighbour, then the
  // farther, so the search tightens soonest. For each: the wrapped cell number, the cell's
  // origin relative to the voxel, and the square of the nearest any point in it can be along
  // this axis alone.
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
    // A direction even over the sphere: height and bearing.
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

/**
 * A wrapping volume of side `h` drawn at twice the side, trilinear between its voxel centres.
 * The largest noise sizes change slowly enough to be baked at half the side and drawn up: an
 * eighth of the voxels to work out for the same picture.
 */
function doubled(src: Float32Array, h: number, a = new Float32Array(h * 2 * h * h), b = new Float32Array(h * 2 * h * 2 * h)): Float32Array {
  const n = h * 2
  // Along x: h -> n.
  for (let row = 0, o = 0; row < h * h; row++) {
    const r = row * h
    for (let x = 0; x < h; x++) {
      const c = src[r + x], l = src[r + (x === 0 ? h - 1 : x - 1)], g = src[r + (x === h - 1 ? 0 : x + 1)]
      a[o++] = c * 0.75 + l * 0.25; a[o++] = c * 0.75 + g * 0.25
    }
  }
  // Along y: h -> n.
  for (let z = 0; z < h; z++) for (let y = 0; y < h; y++) {
    const c = (z * h + y) * n, l = (z * h + (y === 0 ? h - 1 : y - 1)) * n, g = (z * h + (y === h - 1 ? 0 : y + 1)) * n
    const o0 = (z * n + y * 2) * n, o1 = o0 + n
    for (let x = 0; x < n; x++) { const v = a[c + x] * 0.75; b[o0 + x] = v + a[l + x] * 0.25; b[o1 + x] = v + a[g + x] * 0.25 }
  }
  // Along z: h -> n.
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
 */
export function bakeCloudShape(n = SHAPE_SIZE, seed = ATLAS_SEED): Uint8Array {
  const len = n * n * n, half = n >> 1
  const halfScratch = new Float32Array(half * half * half)
  const dA = new Float32Array(n * half * half), dB = new Float32Array(n * n * half)
  // The two largest sizes change slowly: baked at half the side and drawn up.
  const w4 = doubled(worleyVolume(half, 4, seed ^ 0x11, halfScratch), half, dA, dB)
  const w8 = doubled(worleyVolume(half, 8, seed ^ 0x22, halfScratch), half, dA, dB)
  // The two finest sizes are baked at half the side and laid twice along each axis: the same
  // voxels to a cell as a full bake, in an eighth of the time. They repeat at half the tile,
  // which cells this small do not show.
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
    // Smooth field to 0..1, then its floor is lifted to the cell noise: where a cell's head
    // stands the field cannot fall, so heads stay round and creases stay between them.
    const perlin = Math.min(1, Math.max(0, 0.5 + 0.5 * (p4[i] * 0.57 + p8[i] * 0.29 + p16[i] * 0.14) * 1.25))
    const floor = g * 0.85
    const base = Math.fround(floor + perlin * (1 - floor))
    const bin = Math.min(BINS - 1, Math.max(0, Math.floor(base * BINS)))
    bins[i] = bin
    count[bin]++
    data[o + 1] = byte(g); data[o + 2] = byte(b); data[o + 3] = byte(a)
  }
  // Spread R evenly over 0..1 (each value's rank among all voxels). The shapes are untouched,
  // and the share of the volume above a threshold t is exactly 1 - t: the shader turns cover
  // into a threshold with no table of its own.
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

let atlas: CloudAtlas | null = null

/** The baked atlas, made on first call and shared by every cloud graph after it. Never disposed. */
export function cloudAtlas(): CloudAtlas {
  if (atlas) return atlas
  const from = performance.now()
  const shape = volumeTexture(bakeCloudShape(), SHAPE_SIZE, 'Cloud shape noise')
  const detail = volumeTexture(bakeCloudDetail(), DETAIL_SIZE, 'Cloud detail noise')
  atlas = { shape, detail, bakeMs: performance.now() - from, bytes: (SHAPE_SIZE ** 3 + DETAIL_SIZE ** 3) * 4 }
  // A User Timing entry, so the bake shows in a performance trace and tools can read its cost.
  try { performance.measure('cloud-atlas-bake', { start: from, duration: atlas.bakeMs }) } catch { /* an engine without User Timing */ }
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
