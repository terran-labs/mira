/**
 * World arch (#993): the far world's ground as vertex arrays, and the shape of the opening.
 *
 * Pure (typed arrays only), so the worker builds the arrays and the main thread only uploads them.
 * The ground is two tiles a side, centred on the far arch and read through the world's wrap, as a
 * driver standing there sees it: the same island again in the distance.
 */
import {
  ARCH_DECK_BACK, ARCH_DECK_FRONT, ARCH_DECK_HALF_WIDTH, ARCH_OPENING_HEIGHT, ARCH_RING_CENTRE_Y,
  ARCH_RING_RADIUS, archRampRun, archShore, type ArchSite,
} from './contract'
import { mixc, monumentColours, rgb, type RGB } from '../terrain/monumentShapes'
import { RAMP_HALF, RAMP_PANELS, rampSections, rampX } from './archRamp'
import { FAR_FINE_CELL, FAR_FINE_SIDE, FAR_WORLD_CELLS, farHeightAt, type FarWorld } from './farWorld'

/** Vertices a side of the far ground: two tiles of the coarse copy. Fixed, so its buffers never change layout. */
export const FAR_MESH_SIDE = (FAR_WORLD_CELLS - 1) * 2 + 1

export interface FarMesh {
  /** Metres from the far arch's ground point (x, z) and true height (y). */
  positions: Float32Array
  normals: Float32Array
  /** As FarWorld.colors: sRGB bytes, alpha dryness. */
  colors: Uint8Array
  /** As FarWorld.rocks. */
  rocks: Uint8Array
}

/** Empty arrays of the right size: what the ground's buffers hold before a world arrives. */
export function emptyFarMesh(side = FAR_MESH_SIDE): FarMesh {
  const count = side * side
  return { positions: new Float32Array(count * 3), normals: new Float32Array(count * 3), colors: new Uint8Array(count * 4), rocks: new Uint8Array(count * 4) }
}

/**
 * Triangle indices for a square grid `side` vertices a side (the far ground by default), the same for
 * every world: ring after ring of cells out from the middle, so a draw range is a span of rings.
 */
export function farMeshIndices(side = FAR_MESH_SIDE): Uint32Array {
  const s = side, half = (s - 1) / 2, out = new Uint32Array((s - 1) * (s - 1) * 6)
  let o = 0
  const cell = (x: number, z: number): void => {
    const a = z * s + x, b = a + 1, c = a + s, d = c + 1
    out[o++] = a; out[o++] = c; out[o++] = b
    out[o++] = b; out[o++] = c; out[o++] = d
  }
  for (let r = 0; r < half; r++) {
    const lo = half - 1 - r, hi = half + r
    for (let x = lo; x <= hi; x++) cell(x, lo)
    for (let x = lo; x <= hi; x++) cell(x, hi)
    for (let z = lo + 1; z < hi; z++) cell(lo, z)
    for (let z = lo + 1; z < hi; z++) cell(hi, z)
  }
  return out
}

/** Indices in the first `rings` rings of `farMeshIndices`. */
export const farRingIndices = (rings: number): number => 4 * rings * rings * 6

/**
 * The span of rings of the coarse ground that can be seen, by an eye at height `eye` up to `off`
 * metres from the far arch: from under the finer ring's edge out to where the world's highest ground
 * would still show over its horizon. On a planet of `radius` a height h over the lowest thing in
 * sight, floor F, is seen as far as R (acos(F / (R + eye)) + acos(F / (R + h))) along the ground.
 */
export function farGroundRings(w: Pick<FarWorld, 'cell' | 'lowest' | 'highest' | 'liquid'>, eye: number, off: number, radius: number): { from: number; to: number } {
  const all = (FAR_MESH_SIDE - 1) / 2, slack = w.cell / 2 // the lattice may stand half a cell off the arch
  const from = Math.max(0, Math.min(all, Math.floor((FAR_FINE_REACH - FAR_FINE_CUT - slack) / w.cell)))
  if (!Number.isFinite(radius) || !(radius > 0)) return { from, to: all }
  const floor = radius + (w.liquid.kind === 'none' ? w.lowest : Math.max(w.lowest, w.liquid.level))
  const over = (h: number): number => Math.acos(Math.min(1, floor / Math.max(radius + h, floor)))
  const reach = radius * (over(eye) + over(w.highest)) + off + slack
  return { from, to: Math.max(from, Math.min(all, Math.ceil(reach / w.cell))) }
}

/**
 * The far ground about world (cx, cz). The copy must be FAR_WORLD_CELLS a side; any other size
 * returns the empty mesh, flat at the world's lowest ground.
 */
export function buildFarMesh(w: FarWorld, cx: number, cz: number, out: FarMesh = emptyFarMesh()): FarMesh {
  const s = FAR_MESH_SIDE, n = w.resolution, last = n - 1, cell = w.cell, H = w.heights
  const { positions, normals, colors, rocks } = out
  const ok = n === FAR_WORLD_CELLS
  // The nearest sample to the centre: the mesh is on the copy's own lattice, so no height is resampled.
  const ox = Math.round((cx + w.size / 2) / cell), oz = Math.round((cz + w.size / 2) / cell)
  const shiftX = -w.size / 2 + ox * cell - cx, shiftZ = -w.size / 2 + oz * cell - cz
  const halfSide = (s - 1) / 2
  const wrapIndex = (i: number) => ((i % last) + last) % last
  const inv2 = 0.5 / cell
  for (let j = 0; j < s; j++) {
    const iz = wrapIndex(oz + j - halfSide), zm = wrapIndex(iz - 1) * n, zp = wrapIndex(iz + 1) * n, zr = iz * n
    for (let i = 0; i < s; i++) {
      const ix = wrapIndex(ox + i - halfSide), v = j * s + i, p = v * 3, c = v * 4
      positions[p] = (i - halfSide) * cell + shiftX
      positions[p + 2] = (j - halfSide) * cell + shiftZ
      if (!ok) {
        positions[p + 1] = w.lowest; normals[p] = 0; normals[p + 1] = 1; normals[p + 2] = 0
        colors[c] = colors[c + 1] = colors[c + 2] = 128; colors[c + 3] = 255
        rocks[c] = rocks[c + 1] = rocks[c + 2] = rocks[c + 3] = 0
        continue
      }
      const g = zr + ix
      positions[p + 1] = H[g]
      const gx = (H[zr + wrapIndex(ix + 1)] - H[zr + wrapIndex(ix - 1)]) * inv2, gz = (H[zp + ix] - H[zm + ix]) * inv2
      const inv = 1 / Math.sqrt(gx * gx + gz * gz + 1)
      normals[p] = -gx * inv; normals[p + 1] = inv; normals[p + 2] = -gz * inv
      const k = g * 4
      colors[c] = w.colors[k]; colors[c + 1] = w.colors[k + 1]; colors[c + 2] = w.colors[k + 2]; colors[c + 3] = w.colors[k + 3]
      rocks[c] = w.rocks[k]; rocks[c + 1] = w.rocks[k + 1]; rocks[c + 2] = w.rocks[k + 2]; rocks[c + 3] = w.rocks[k + 3]
    }
  }
  return out
}

/** Half the side of the finer ring, metres, and how far inside its edge the coarse ground stops being drawn. */
export const FAR_FINE_REACH = (FAR_FINE_SIDE - 1) / 2 * FAR_FINE_CELL, FAR_FINE_CUT = 6

/** The far arch's own axes on the ground: right and out of the front, as the stone is built (archShapes.ts). */
function groundAxes(site: ArchSite): { rx: number; rz: number; nx: number; nz: number } {
  const nx = site.pose.n[0], nz = site.pose.n[2], inv = 1 / (Math.hypot(nx, nz) || 1)
  return { rx: nz * inv, rz: -nx * inv, nx: nx * inv, nz: nz * inv }
}

/**
 * How far under the sill the drawn ground is held beneath the deck, metres; how far past the deck's
 * edge it is held, one cell corner to corner, so no triangle of it reaches in over the slab; and
 * the metres after that over which it comes back to its true height.
 */
const UNDER_DECK = 0.35, DECK_CLEAR = FAR_FINE_CELL * Math.SQRT2, DECK_EASE = 8
/**
 * The site search takes the highest true ground under the deck as the sill, so none stands through
 * the real deck. This copy's ground is smoother and may stand higher there, and did: a dune lay
 * across the slab. It is held down under the deck and a cell beyond it, and past that only what
 * stands over the sill is eased back: the hold must end close by. As a slope that rose from the deck
 * without end it took the top off every steep hill in sight. `right` and `along` are metres in the arch's frame.
 *
 * Off each end it comes back sooner, with the ramp: the ramp's foot is laid that far under the true
 * ground, and where the land rises it would stand clear over ground still held down. It rises from under the
 * slab to the true ground at the foot, past there by at most one in two, and never so fast that a
 * triangle reaching back under the slab comes up through its edge.
 */
function heldUnderDeck(height: number, right: number, along: number, sill: number, ways: readonly FarWay[]): number {
  const over = height - (sill - UNDER_DECK)
  if (over <= 0) return height
  const ox = Math.max(0, Math.abs(right) - ARCH_DECK_HALF_WIDTH), oz = Math.max(0, along - ARCH_DECK_FRONT, -ARCH_DECK_BACK - along)
  const t = Math.min(1, Math.max(0, (Math.hypot(ox, oz) - DECK_CLEAR) / DECK_EASE)), held = height - over * (1 - t * t * (3 - 2 * t))
  const way = ways[along > 0 ? 0 : 1], down = Math.abs(along) - way.start
  if (oz <= 0 || down <= 0) return held
  const k = Math.min(1, down / way.length), ramp = way.end * k + UNDER_DECK * (2 * k - 1) + Math.max(0, down - way.length) / 2
  const edge = oz < DECK_CLEAR ? UNDER_DECK * (DECK_CLEAR / (DECK_CLEAR - oz) - 1) : Infinity
  return Math.max(held, Math.min(height, sill + Math.min(ramp, edge)))
}

/** The way off one end of the far deck, metres in the arch's frame. */
interface FarWay {
  /** 1 out of the front, -1 out of the back. */
  dir: 1 | -1
  /** Where the deck ends and where the ramp begins: apart only by a causeway. */
  from: number; start: number
  /** The ramp's run, and its foot's height over the sill. */
  length: number; end: number
}

/** Height over the sill of this copy's own ground, nothing held down, at metres right and out in the arch's frame. */
function groundOver(w: FarWorld | null, site: ArchSite): (right: number, along: number) => number {
  const { rx, rz, nx, nz } = groundAxes(site), sill = site.pose.p[1] - ARCH_OPENING_HEIGHT / 2
  return (x, z) => (w ? farDrawnHeight(w, site.pose.p[0] + rx * x + nx * z, site.pose.p[2] + rz * x + nz * z) - sill : -1)
}

/** The ways off the front and the back, walked as the stone's own are, over the ground as it is: walked over the held ground a ramp ended short of the real one. */
function farWays(w: FarWorld | null, site: ArchSite): [FarWay, FarWay] {
  const over = groundOver(w, site)
  const way = (dir: 1 | -1): FarWay => {
    const from = dir > 0 ? ARCH_DECK_FRONT : ARCH_DECK_BACK, start = site.wet ? archShore(from, out => over(0, dir * out)) : from
    return { dir, from, start, ...archRampRun(out => over(0, dir * (start + out))) }
  }
  return [way(1), way(-1)]
}

/**
 * The finer ring as vertex arrays, in the same frame as the far ground built about (cx, cz). With
 * the far arch's `site` the ground is held clear of its deck.
 */
export function buildFarFineMesh(w: FarWorld, cx: number, cz: number, site: ArchSite | null = null, out: FarMesh = emptyFarMesh(FAR_FINE_SIDE)): FarMesh {
  const s = FAR_FINE_SIDE, half = (s - 1) / 2, cell = FAR_FINE_CELL
  let H = w.fine.heights
  if (site) {
    const { rx, rz, nx, nz } = groundAxes(site), sill = site.pose.p[1] - ARCH_OPENING_HEIGHT / 2, ways = farWays(w, site)
    H = new Float32Array(H)
    for (let j = 0; j < s; j++) for (let i = 0; i < s; i++) {
      const dx = w.fine.cx + (i - half) * cell - site.pose.p[0], dz = w.fine.cz + (j - half) * cell - site.pose.p[2]
      H[j * s + i] = heldUnderDeck(H[j * s + i], dx * rx + dz * rz, dx * nx + dz * nz, sill, ways)
    }
  }
  const { positions, normals, colors } = out
  const inv2 = 0.5 / cell
  const at = (i: number, j: number) => H[Math.min(s - 1, Math.max(0, j)) * s + Math.min(s - 1, Math.max(0, i))]
  for (let j = 0; j < s; j++) for (let i = 0; i < s; i++) {
    const v = j * s + i, p = v * 3
    const x = w.fine.cx + (i - half) * cell, z = w.fine.cz + (j - half) * cell
    positions[p] = x - cx; positions[p + 1] = H[v]; positions[p + 2] = z - cz
    const gx = (at(i + 1, j) - at(i - 1, j)) * inv2, gz = (at(i, j + 1) - at(i, j - 1)) * inv2
    const inv = 1 / Math.sqrt(gx * gx + gz * gz + 1)
    normals[p] = -gx * inv; normals[p + 1] = inv; normals[p + 2] = -gz * inv
  }
  colors.set(w.fine.colors)
  out.rocks.set(w.fine.rocks)
  return out
}

/** Ground height at world (x, z) as the far view draws it: the finer ring inside its square, the coarse copy beyond. */
export function farDrawnHeight(w: FarWorld, x: number, z: number): number {
  const s = FAR_FINE_SIDE, half = (s - 1) / 2
  const gx = (x - w.fine.cx) / FAR_FINE_CELL + half, gz = (z - w.fine.cz) / FAR_FINE_CELL + half
  if (!(gx >= 0 && gz >= 0 && gx <= s - 1 && gz <= s - 1)) return farHeightAt(w, x, z)
  const ix = Math.min(Math.floor(gx), s - 2), iz = Math.min(Math.floor(gz), s - 2), fx = gx - ix, fz = gz - iz, H = w.fine.heights, i = iz * s + ix
  const a = H[i] + (H[i + 1] - H[i]) * fx, b = H[i + s] + (H[i + s + 1] - H[i + s]) * fx
  return a + (b - a) * fz
}

/** The far arch's footing: its deck, the ways off it to the ground, and their walls. */
export interface FarDeck {
  /** Metres from the far arch's ground point (x, z) and true height (y), as the ground's. */
  positions: Float32Array
  normals: Float32Array
  /** The same point in the arch's own frame: right, up from the sill, out of its front. The stone's grain, seams and drifts are laid out in it. */
  local: Float32Array
  /** Height above the ground under it, metres: the drift and the soil ride up from there. */
  bed: Float32Array
  /** The same for every world. */
  indices: Uint16Array
}

const LEVEL_ROWS = 6

/** The colour of the arch's stone on a world, linear, before its weather: archShapes.ts' `body` (`buildArchShape`), which paves the deck too. */
export function farDeckStone(look: number): RGB {
  const base = monumentColours(look)
  if (look === 2) return rgb(0x405356)
  const dark = mixc(base.body, base.paving, 0.3), value = 0.2126 * dark[0] + 0.7152 * dark[1] + 0.0722 * dark[2]
  return mixc(dark, base.paving, Math.min(1, Math.max(0, (0.06 - value) / 0.06)) * 0.45)
}

/**
 * The footing as the stone builds it (archShapes.ts `footing`), without the monolith on it: the
 * level deck at the sill, a ramp off each end laid at the same slope down to this copy's own
 * ground, and on a wet site a causeway to the shore before each. So the near sill runs on into the far
 * world's own threshold and off it onto its ground. Left out: the terraces under a tall deck
 * (one wall instead), the causeways' piers, and the floor plates' relief (they are drawn, flat).
 */
export function buildFarDeck(w: FarWorld | null, site: ArchSite): FarDeck {
  const { rx, rz, nx, nz } = groundAxes(site), sill = site.pose.p[1] - ARCH_OPENING_HEIGHT / 2
  const over = groundOver(w, site), ways = farWays(w, site)
  const ground = (x: number, z: number): number => heldUnderDeck(over(x, z), x, z, 0, ways)
  const positions: number[] = [], normals: number[] = [], local: number[] = [], bed: number[] = [], indices: number[] = []
  const grid = (columns: number, rows: number, at: (i: number, j: number) => [number, number, number], normal: (i: number, j: number) => [number, number, number]): void => {
    const first = bed.length
    for (let j = 0; j <= rows; j++) for (let i = 0; i <= columns; i++) {
      const [x, y, z] = at(i, j), [a, b, c] = normal(i, j), inv = 1 / (Math.hypot(a, b, c) || 1)
      local.push(x, y, z)
      positions.push(rx * x + nx * z, sill + y, rz * x + nz * z)
      normals.push((rx * a + nx * c) * inv, b * inv, (rz * a + nz * c) * inv)
      bed.push(y - ground(x, z))
    }
    for (let j = 0; j < rows; j++) for (let i = 0; i < columns; i++) {
      const a = first + j * (columns + 1) + i, c = a + columns + 1
      indices.push(a, a + 1, c, a + 1, c + 1, c)
    }
  }
  const hw = ARCH_DECK_HALF_WIDTH, front = ARCH_DECK_FRONT, back = ARCH_DECK_BACK, long = front + back
  // The deck, in cells small enough to bend with the planet and to carry the ground's height under it.
  grid(12, 8, (i, j) => [-hw + (hw * 2 * i) / 12, 0, -back + (long * j) / 8], () => [0, 1, 0])
  // Its walls, down past the ground, spreading a little as the stone's do.
  const wall = (columns: number, along: (k: number) => [number, number], out: [number, number]): void => grid(columns, 1, (i, j) => {
    const [x, z] = along(i / columns)
    if (j === 0) return [x, 0, z]
    const deep = ground(x + out[0], z + out[1]) - 1.5
    return [x - out[0] * 0.15 * deep, deep, z - out[1] * 0.15 * deep]
  }, () => [out[0], 0.15, out[1]])
  wall(8, k => [-hw + hw * 2 * k, front], [0, 1])
  wall(8, k => [-hw + hw * 2 * k, -back], [0, -1])
  wall(6, k => [hw, -back + long * k], [1, 0])
  wall(6, k => [-hw, -back + long * k], [-1, 0])
  // The way off each end: level to the shore where there is a causeway, then the ramp to the ground.
  const half = RAMP_HALF
  for (const { dir, from, start: shore, length, end } of ways) {
    const level = (i: number) => dir * (from + (shore - from) * i / LEVEL_ROWS)
    grid(4, LEVEL_ROWS, (i, j) => [-half + half * i / 2, 0, level(j)], () => [0, 1, 0])
    for (const side of [1, -1]) grid(LEVEL_ROWS, 1, (i, j) => {
      const z = level(i), deep = Math.min(0, ground(side * half, z)) - 1.5
      return j ? [side * (half - 0.6 * deep), deep, z] : [side * half, 0, z]
    }, () => [side, 0.6, 0])

    // Fixed index buffer. A straight ramp repeats the first row at the bend.
    const rows = rampSections(over, half, dir * shore, dir, length, end)
    const n = RAMP_PANELS
    grid(n, 2, (i, j) => [-rampX(half, i), rows[j].top[n - i], rows[j].z], (i, j) => {
      const k = n - i, l = Math.min(n, k + 1), r = Math.max(0, k - 1)
      const a = rows[j === 2 ? 1 : 0], b = rows[j === 0 && rows[1].z !== rows[0].z ? 1 : 2]
      return [(rows[j].top[l] - rows[j].top[r]) / (rampX(half, r) - rampX(half, l)), 1, (a.top[k] - b.top[k]) / (b.z - a.z)]
    })
    for (const side of [1, -1]) grid(2, 1, (i, j) => {
      const { z, top, outer, base } = rows[i]
      return j === (side > 0 ? 0 : 1) ? [side * half, top[side > 0 ? 0 : n], z] : [side * outer, base, z]
    }, () => [side, 0.6, 0])
  }
  return { positions: new Float32Array(positions), normals: new Float32Array(normals), local: new Float32Array(local), bed: new Float32Array(bed), indices: new Uint16Array(indices) }
}

/**
 * How far the sheet that shows the far view overshoots the opening all round, metres. The sheet's
 * edge is straight between its columns, so cut exactly it would fall inside the ring's true circle
 * and let the near sky through a sliver. It stands mid depth in the stone, whose lining hides the
 * extra, and runs as far into the deck under its foot.
 */
export const FAR_OPENING_MARGIN = 0.4

export interface FarOpening {
  /** In the arch's own frame: x right, y up from the opening's centre, z 0. */
  positions: Float32Array
  /** The same vertex on the unit square (-1 to 1): where it goes as the far view fills the screen. */
  square: Float32Array
  indices: Uint16Array
}

/**
 * The sheet in the opening (the ring's circle and its margin, cut a margin below the deck) as a grid
 * that can open out to the whole screen. Its columns stand at even angles round the circle, so each
 * straight piece of the edge strays as little from it as the next: 3 cm at 24 columns, where even
 * spacing would cut a corner at the sides. The outermost columns have no height, and their triangles
 * no area, until the sheet opens out.
 */
export function buildFarOpening(columns = 24, rows = 12): FarOpening {
  const cols = columns + 1, rws = rows + 1
  const positions = new Float32Array(cols * rws * 3), square = new Float32Array(cols * rws * 2), indices = new Uint16Array(columns * rows * 6)
  for (let j = 0; j < rws; j++) for (let i = 0; i < cols; i++) {
    const s = (i / columns) * 2 - 1, t = (j / rows) * 2 - 1, v = j * cols + i
    const round = s * Math.PI / 2, reach = ARCH_RING_RADIUS + FAR_OPENING_MARGIN, rise = i === 0 || i === columns ? 0 : reach * Math.cos(round)
    const foot = Math.max(-ARCH_OPENING_HEIGHT / 2 - FAR_OPENING_MARGIN, ARCH_RING_CENTRE_Y - rise)
    positions[v * 3] = reach * Math.sin(round)
    positions[v * 3 + 1] = foot + (t + 1) / 2 * (ARCH_RING_CENTRE_Y + rise - foot)
    square[v * 2] = s; square[v * 2 + 1] = t
  }
  let o = 0
  for (let j = 0; j < rows; j++) for (let i = 0; i < columns; i++) {
    const a = j * cols + i, b = a + 1, c = a + cols, d = c + 1
    indices[o++] = a; indices[o++] = b; indices[o++] = c
    indices[o++] = b; indices[o++] = d; indices[o++] = c
  }
  return { positions, square, indices }
}
