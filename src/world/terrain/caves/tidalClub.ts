import { toWorld, type CavernPlacement } from './cavernShape'

// Hall-local coordinates in metres relative to the cavern hall origin:
//   +z looks out to the open ocean (decreasing cavern s)
//   -z looks deep into the back cliff (increasing cavern s)
//   +x is the dry coastal beach flank (increasing cavern t)
//   -x is the incoming ocean / waterfall grotto flank (decreasing cavern t)
//   y is measured relative to sea level (y = 0 at sea).
export const club = {
  vault: 18.2,
  vaultWide: 17.0,
  island: 6.4,
  bank: 14.4,
  crown: 3.42,
  step: 5.06,
  top: 1.38,
  middle: 1.06,
  skirt: 0.78,
  curb: 1.24,
  ledge: 1.12,
  road: 10.4,
  archZ: 12.6,
  gate: 0.56,
  /** Hall-local x bounds of the wide dry coastal beach entrance corridor. */
  dryEntryMinX: 3.2,
  dryEntryMaxX: 11.2,
  dryEntryDeckY: 0.84,
  /** Hall-local x bound below which real ocean water enters the sea cave. */
  oceanChannelMaxX: 2.0,
} as const

export interface TidalAlcove {
  readonly id: 'waterfall' | 'totemShrine' | 'crystalLounge' | 'tideCove'
  /** Hall-local x (t - hall.t) and z (hall.s - s). */
  readonly x: number
  readonly z: number
  readonly radiusLong: number
  readonly radiusWide: number
  readonly height: number
  /** Organic terrace height above sea (metres). */
  readonly terraceY: number
}

/** Four asymmetric side alcoves welded into the main sea-cave vault (#1690 Wave 2). */
export const ALCOVES: readonly TidalAlcove[] = [
  { id: 'waterfall', x: -11.4, z: -8.6, radiusLong: 10.0, radiusWide: 9.4, height: 14.4, terraceY: 1.18 },
  { id: 'totemShrine', x: 13.0, z: 1.4, radiusLong: 9.6, radiusWide: 9.0, height: 11.8, terraceY: 1.22 },
  { id: 'crystalLounge', x: 9.6, z: -10.4, radiusLong: 9.4, radiusWide: 8.8, height: 12.6, terraceY: 1.26 },
  { id: 'tideCove', x: -11.2, z: 7.8, radiusLong: 8.8, radiusWide: 8.2, height: 11.2, terraceY: 0.88 },
] as const

export const archHeight = (x: number) => 6.85 - 0.014 * x * x

const { sin, cos, atan2, hypot, max, min, PI } = Math

function clamp01(t: number): number {
  return t <= 0 ? 0 : t >= 1 ? 1 : t
}

function smooth(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}

/** Smooth multi-harmonic coastal rock warp: breaks any circular or boxy regularity. */
function rockWarp(x: number, z: number): number {
  return 0.55 * sin(0.27 * x + 0.31 * z + 0.6)
    + 0.36 * cos(0.49 * x - 0.43 * z + 1.4)
    + 0.18 * sin(0.93 * x + 0.81 * z - 0.9)
}

/** Subtle weathered stone micro-relief for organic limestone tops (never noisy under wheels). */
function shelfRelief(x: number, z: number): number {
  return 0.032 * sin(0.75 * x + 0.55 * z) + 0.022 * cos(1.15 * x - 0.92 * z)
}

/** Organic asymmetric radius of the central stage & dance rock mound at polar angle `a`.
 * Stays cleanly >= 6.15 m everywhere so the 5.6 m central gathering zone is 100% dry,
 * while undulating asymmetrically up to ~7.55 m so the silhouette never reads circular. */
export function stageMoundRadius(a: number): number {
  return 6.85
    + 0.48 * sin(2 * a + 0.45)
    + 0.34 * cos(3 * a - 0.72)
    - 0.22 * sin(a - 0.3)
    + 0.16 * cos(5 * a + 1.1)
}

/**
 * Signed organic height (metres relative to sea level) of the sculpted natural coastal stone
 * ledges, central terraced mound, wide dry coastal beach entrance causeway, and alcove benches.
 * Returns `null` inside the open incoming ocean channel and deep tidewater coves.
 */
export function tidalStoneHeight(x: number, z: number): number | null {
  let best = -Infinity
  const warp = rockWarp(x, z)

  // 1. Asymmetric sculpted central stage mound (supports DJ pulpit, stair/slide, acro pair).
  const sx = x + 0.15
  const sz = z + 0.2
  const sr = hypot(sx, sz)
  const sa = atan2(sx, sz)
  const edgeR = stageMoundRadius(sa)
  if (sr < edgeR + 1.35) {
    // Keep the inner acro & DJ crown smoothly graded while outer shelves step organically.
    const innerFlat = 1 - smooth(3.15, 4.15, sr)
    const midTerrace = 1 - smooth(4.65, edgeR - 0.55, sr)
    const rimFalloff = 1 - smooth(edgeR - 0.42, edgeR + 1.25, sr)
    const baseH = club.skirt + (club.middle - club.skirt) * midTerrace + (club.top - club.middle) * innerFlat
    // Keep the central crown exact at (0, 0) for acro pair & DJ foot parity.
    const micro = shelfRelief(x, z) * smooth(1.6, 3.6, sr)
    const h = -0.95 + (baseH + micro + 0.95) * rimFalloff
    if (h > best) best = h
  }

  // 2. Wide dry coastal beach entrance causeway (+x flank, z = +34 into +2) smoothly joining
  // the interior dry driving promenade around the right and back-right perimeter.
  if (z > -2.5 && z < 35.5 && x > 1.2 && x < 15.6) {
    // Gentle S-curve hugging the dry coastal beach flank alongside the incoming ocean water.
    const curveCenter = 7.95 + 0.65 * sin(z * 0.14 - 0.4) + 0.55 * smooth(16, 28, z)
    const halfW = 4.35 + 0.45 * sin(z * 0.21 + 0.5) + 0.65 * smooth(14, 26, z)
    const dx = Math.abs(x - curveCenter) - (halfW + 0.22 * warp)
    const beachRamp = 1 - 0.55 * smooth(25.5, 34.5, z)
    const endFade = smooth(-2.5, 1.5, z) * (1 - smooth(31.5, 35.5, z))
    const across = 1 - smooth(-0.65, 1.35, dx)
    const mask = across * endFade
    if (mask > 0.001) {
      const deckH = (club.dryEntryDeckY + 0.06 * smooth(12, 2, z)) * beachRamp + 0.025 * shelfRelief(x, z)
      const h = -0.92 + (deckH + 0.92) * mask
      if (h > best) best = h
    }
  }

  // 3. Wide dry interior perimeter promenade curving from the dry beach entrance around
  // the right (+x) and back (-z) toward the Waterfall Grotto overlook, completely clear of the ocean channel.
  const pr = hypot(x, z)
  const pa = atan2(x, z)
  // Open across the incoming ocean channel (left/front: pa in [-2.05, +0.30] -> z > 0, x <= 2.8).
  const inOceanMouth = z > 1.2 && x < 2.6 + 0.25 * warp
  if (!inOceanMouth && pr > 7.2 && pr < 18.8) {
    const innerProm = 8.4 + 0.52 * warp
    const outerProm = 16.8 + 0.65 * warp
    const radialMask = smooth(innerProm - 1.1, innerProm + 0.9, pr) * (1 - smooth(outerProm - 1.2, outerProm + 1.4, pr))
    // Taper smoothly down at the left tidewater shoreline (x < -5, z > 2) so ocean laps naturally.
    const leftShore = 1 - smooth(-4.0, -9.2, x) * smooth(0.5, 5.2, z)
    const mouthCut = 1 - smooth(4.0, 1.8, x) * smooth(1.5, 6.2, z)
    const mask = radialMask * leftShore * mouthCut
    if (mask > 0.001) {
      // Raised natural rock ledges along the outer alcove walls, wide smooth dry drive belt at r ~ 9.2..13.0.
      const outerBench = smooth(12.2, 14.2, pr) * (0.28 + 0.14 * sin(3 * pa + 0.8))
      const promH = club.dryEntryDeckY + 0.08 * smooth(4, -8, z) + outerBench + 0.03 * shelfRelief(x, z)
      const h = -0.92 + (promH + 0.92) * mask
      if (h > best) best = h
    }
  }

  // 4. Sculpted organic stone terraces inside each of the 4 asymmetric alcoves.
  for (const alc of ALCOVES) {
    const dx = x - alc.x
    const dz = z - alc.z
    const d = hypot(dx, dz)
    if (d > alc.radiusWide + 2.2) continue
    const a = atan2(dx, dz)
    const lobe = alc.radiusWide * 0.72 + 0.55 * sin(3 * a + alc.x) + 0.35 * cos(2 * a - alc.z)
    if (alc.id === 'waterfall') {
      // Horseshoe viewing ledge & stepped wet basalt rim wrapping around the plunge pool at (-10.8, -8.2).
      const poolD = hypot(x + 10.6, z + 8.0)
      const rim = smooth(2.35, 3.85, poolD) * (1 - smooth(lobe - 1.2, lobe + 1.4, d))
      if (rim > 0.001) {
        const tiers = 0.22 * smooth(5.0, 7.6, poolD) + 0.18 * smooth(-8.5, -13.5, z)
        const h = -0.88 + (alc.terraceY + tiers + shelfRelief(x, z) + 0.88) * rim
        if (h > best) best = h
      }
    } else if (alc.id === 'tideCove') {
      // Weathered intertidal rock shelf & stepping boulders along the outer ocean cove rim.
      const shelf = smooth(2.5, 4.2, d) * (1 - smooth(lobe - 0.8, lobe + 1.4, d)) * smooth(-8.5, -13.5, x)
      if (shelf > 0.001) {
        const h = -0.88 + (alc.terraceY + 0.22 * sin(0.6 * z) + shelfRelief(x, z) + 0.88) * shelf
        if (h > best) best = h
      }
    } else {
      // Totem Shrine & Crystal Lounge: elevated sculpted natural stone sanctuary terraces.
      const shelf = 1 - smooth(lobe - 1.6, lobe + 1.2, d)
      if (shelf > 0.001) {
        const stepUp = 0.22 * smooth(lobe * 0.55, lobe * 0.15, d)
        const h = -0.88 + (alc.terraceY + stepUp + shelfRelief(x, z) + 0.88) * shelf
        if (h > best) best = h
      }
    }
  }

  return best > -0.78 ? best : null
}

/** True when hall-local `(x, z)` lies on the wide dry coastal beach entrance corridor. */
export function isDryEntrancePoint(x: number, z: number): boolean {
  if (z < 2 || z > 28 || x < club.dryEntryMinX || x > club.dryEntryMaxX) return false
  const h = tidalStoneHeight(x, z)
  return h !== null && h >= 0.42
}

/** True when hall-local `(x, z)` is inside the wide unobstructed driving promenade (kept clear of geckos & totems). */
export function isSafeDriveLane(x: number, z: number): boolean {
  // Dry entrance corridor from the outer coastal beach straight into the interior promenade ring.
  if (z >= 7.2 && z <= 28 && x >= 3.8 && x <= 10.6) return true
  // Wide interior driving ring around the right and back-center promenade.
  const r = hypot(x, z)
  if (r >= 8.2 && r <= 12.6 && !(z > 1.5 && x < 3.4) && !(x < -6.5 && z > 1.0)) return true
  return false
}

export interface StoneMeshData {
  vertices: Float32Array
  indices: Uint32Array
  /** Per-vertex RGB hex tint for natural warm coastal limestone / mossy basalt shading. */
  colors: Uint32Array
  /** Per-vertex emissive lift (subtle wet tide bioluminescence only near waterline). */
  glow: Float32Array
  /** Per-vertex voice channel (stone vs bass tide glow). */
  voiceKind: Uint8Array
}

const STONE_BASE = 0x5c584e
const STONE_WARM = 0x867a63
const STONE_MOSS = 0x4b6844
const STONE_DARK = 0x353c38
const STONE_WET_GLOW = [0x3be6d8, 0x7ef2a8, 0x5ecfff, 0xffb866]

function stoneTint(x: number, y: number, z: number): { hex: number; glow: number; wet: boolean } {
  const strata = sin(y * 7.5 + 0.35 * x + 0.28 * z) + 0.45 * cos(y * 14 - 0.5 * z)
  const moss = sin(0.45 * x - 0.38 * z + 1.2) + 0.55 * cos(0.82 * x + 0.71 * z)
  // Subtle bioluminescent tide-line seam right at water level (0.04..0.28 m).
  if (y > 0.02 && y < 0.26 && strata > 0.48) {
    const idx = Math.abs(Math.floor(x * 0.35 + z * 0.25)) % STONE_WET_GLOW.length
    return { hex: STONE_WET_GLOW[idx], glow: 0.72, wet: true }
  }
  if (y < 0.22) return { hex: STONE_DARK, glow: 0.06, wet: false }
  if (y > 0.78 && moss > 0.72) return { hex: STONE_MOSS, glow: 0.14, wet: false }
  if (strata > 0.32) return { hex: STONE_WARM, glow: 0.12, wet: false }
  return { hex: STONE_BASE, glow: 0.09, wet: false }
}

/**
 * Build continuous, welded, smooth-normal sculpted coastal stone geometry for both
 * the visual cavern ledges/causeway and the atomic Rapier trimesh collider.
 * Zero flat quads, zero circular geometric rings, zero artificial blue boxes.
 */
export function buildTidalStone(near: boolean): StoneMeshData {
  const xyz: number[] = []
  const tri: number[] = []
  const colors: number[] = []
  const glow: number[] = []
  const voiceKind: number[] = []

  function pushVertex(x: number, y: number, z: number, overrideHex?: number, overrideGlow?: number, wet?: boolean) {
    const idx = xyz.length / 3
    xyz.push(x, y, z)
    if (overrideHex !== undefined) {
      colors.push(overrideHex)
      glow.push(overrideGlow ?? 0.1)
      voiceKind.push(wet ? 1 : 10)
    } else {
      const t = stoneTint(x, y, z)
      colors.push(t.hex)
      glow.push(t.glow)
      voiceKind.push(t.wet ? 1 : 10)
    }
    return idx
  }

  // Emit a continuous welded grid over the sculpted organic stone field so adjacent triangles
  // share vertices and Tissue.geometry() yields 100% smooth welded vertex normals.
  const step = near ? 0.85 : 1.35
  const minX = -21.5, maxX = 22.5
  const minZ = -20.5, maxZ = 35.5
  const cols = Math.ceil((maxX - minX) / step) + 1
  const rows = Math.ceil((maxZ - minZ) / step) + 1
  const grid = new Int32Array(cols * rows).fill(-1)

  for (let r = 0; r < rows; r++) {
    const z = minZ + r * step
    for (let c = 0; c < cols; c++) {
      const x = minX + c * step
      const h = tidalStoneHeight(x, z)
      if (h === null) continue
      grid[r * cols + c] = pushVertex(x, h, z)
    }
  }

  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = grid[r * cols + c]
      const b = grid[r * cols + c + 1]
      const d = grid[(r + 1) * cols + c]
      const e = grid[(r + 1) * cols + c + 1]
      // Counter-clockwise upward-facing winding (+Y normal):
      // (x,z)->a, (x+dx,z)->b, (x,z+dz)->d, (x+dx,z+dz)->e
      // (d - a) x (b - a) = (0,0,dz) x (dx,0,0) = (0, +dx*dz, 0).
      if (a >= 0 && b >= 0 && d >= 0 && e >= 0) {
        tri.push(a, d, b, b, d, e)
      } else if (a >= 0 && b >= 0 && d >= 0) {
        tri.push(a, d, b)
      } else if (b >= 0 && d >= 0 && e >= 0) {
        tri.push(b, d, e)
      } else if (a >= 0 && d >= 0 && e >= 0) {
        tri.push(a, d, e)
      } else if (a >= 0 && b >= 0 && e >= 0) {
        tri.push(a, e, b)
      }
    }
  }

  // Sculpted organic coastal rock ribs framing the wide sea-cave mouth cheeks
  // (replaces the old rectangular 32-segment masonry arch; leaves >= 22 m mouth wide open).
  const ribSides = near ? 12 : 8
  const ribRows = near ? 14 : 9
  for (const side of [-1, 1]) {
    const baseIdx = xyz.length / 3
    for (let j = 0; j < ribRows; j++) {
      const u = j / (ribRows - 1)
      const cx = side * (13.35 - 1.25 * sin(u * PI * 0.72)) + 0.24 * sin(u * 6 + side)
      const cy = -0.8 + u * 8.4
      const cz = club.archZ + 0.65 * cos(u * PI) + side * 0.55 * u
      const rad = (1.25 - 0.48 * u) * (1 + 0.14 * sin(u * 7.5))
      for (let k = 0; k < ribSides; k++) {
        const a = (2 * PI * k) / ribSides
        const w = rad * (1 + 0.12 * sin(3 * a + u * 4) + 0.07 * cos(5 * a - u * 3))
        const vx = cx + w * cos(a)
        const vy = cy + 0.15 * sin(2 * a)
        const vz = cz + w * 1.15 * sin(a)
        pushVertex(vx, vy, vz)
        if (j > 0) {
          const here = baseIdx + j * ribSides + k
          const next = baseIdx + j * ribSides + ((k + 1) % ribSides)
          const prevHere = here - ribSides
          const prevNext = next - ribSides
          tri.push(prevHere, here, next, prevHere, next, prevNext)
        }
      }
    }
  }

  // Sculpted weathered limestone boulders along the dry entrance lip & alcove margins
  // to organically delineate the wide driving lane from gecko gathering ledges.
  const boulders: readonly [number, number, number, number, number][] = [
    [2.55, 16.5, 0.95, 0.58, 1.15],
    [2.35, 22.8, 1.05, 0.64, 1.25],
    [11.4, 19.2, 1.15, 0.78, 1.35],
    [12.2, 9.8, 1.05, 0.72, 1.2],
    [12.8, -4.6, 1.12, 0.82, 1.25],
    [6.2, -13.2, 1.08, 0.74, 1.18],
    [-8.4, -12.6, 1.28, 0.88, 1.4],
    [-13.8, -4.2, 1.22, 0.84, 1.3],
    [-12.6, 5.4, 1.32, 0.78, 1.45],
    [-9.8, 11.2, 1.18, 0.68, 1.35],
  ]
  const bCols = near ? 12 : 8
  const bRows = near ? 6 : 4
  for (const [bx, bz, rx, ry, rz] of boulders) {
    const baseY = (tidalStoneHeight(bx, bz) ?? 0.1) - 0.18
    const startIdx = xyz.length / 3
    for (let j = 0; j < bRows; j++) {
      const v = j / (bRows - 1)
      const phi = v * PI * 0.88
      const sinP = max(0.04, sin(phi))
      const cosP = cos(phi)
      for (let k = 0; k < bCols; k++) {
        const th = (2 * PI * k) / bCols
        const lump = 1 + 0.14 * sin(3 * th + bx) + 0.08 * cos(5 * th - bz)
        const vx = bx + rx * sinP * cos(th) * lump
        const vy = baseY + ry * (1 - cosP) * (0.85 + 0.15 * lump)
        const vz = bz + rz * sinP * sin(th) * lump
        pushVertex(vx, vy, vz)
        if (j > 0) {
          const here = startIdx + j * bCols + k
          const next = startIdx + j * bCols + ((k + 1) % bCols)
          const prevHere = here - bCols
          const prevNext = next - bCols
          tri.push(prevHere, here, next, prevHere, next, prevNext)
        }
      }
    }
  }

  return {
    vertices: new Float32Array(xyz),
    indices: new Uint32Array(tri),
    colors: new Uint32Array(colors),
    glow: new Float32Array(glow),
    voiceKind: new Uint8Array(voiceKind),
  }
}

/** Append sculpted coastal stone geometry to the cavern rock collider so streaming,
 * wrap, and retirement stay atomic with the vault. */
export function tidalCollider(c: CavernPlacement, vertices: Float32Array, indices: Uint32Array) {
  const h = c.tidalHall!
  const o = toWorld(c, h.s, h.t, { x: 0, z: 0 })
  const mesh = buildTidalStone(false)
  const baseVert = vertices.length / 3
  const v = new Float32Array(vertices.length + mesh.vertices.length)
  v.set(vertices)
  for (let i = 0; i < mesh.vertices.length; i += 3) {
    const x = mesh.vertices[i]
    const y = mesh.vertices[i + 1]
    const z = mesh.vertices[i + 2]
    v[vertices.length + i] = o.x - c.centreX - c.dirZ * x - c.dirX * z
    v[vertices.length + i + 1] = h.sea + y
    v[vertices.length + i + 2] = o.z - c.centreZ + c.dirX * x - c.dirZ * z
  }
  const idx = new Uint32Array(indices.length + mesh.indices.length)
  idx.set(indices)
  for (let i = 0; i < mesh.indices.length; i++) {
    idx[indices.length + i] = baseVert + mesh.indices[i]
  }
  return { vertices: v, indices: idx }
}
