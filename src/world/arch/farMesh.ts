/**
 * World arch (#993): the far world's ground as vertex arrays, and the shape of the opening.
 *
 * Pure (typed arrays only), so the worker builds the arrays and the main thread only uploads them.
 * The ground is two tiles a side, centred on the far arch and read through the world's wrap, as a
 * driver standing there sees it: the same island again in the distance.
 */
import { ARCH_OPENING_HEIGHT, ARCH_OPENING_WIDTH } from './contract'
import { FAR_FINE_CELL, FAR_FINE_SIDE, FAR_WORLD_CELLS, type FarWorld } from './farWorld'

/** Vertices a side of the far ground: two tiles of the coarse copy. Fixed, so its buffers never change layout. */
export const FAR_MESH_SIDE = (FAR_WORLD_CELLS - 1) * 2 + 1

export interface FarMesh {
  /** Metres from the far arch's ground point (x, z) and true height (y). */
  positions: Float32Array
  normals: Float32Array
  /** As FarWorld.colors: sRGB bytes, alpha dryness. */
  colors: Uint8Array
}

/** Empty arrays of the right size: what the ground's buffers hold before a world arrives. */
export function emptyFarMesh(side = FAR_MESH_SIDE): FarMesh {
  const count = side * side
  return { positions: new Float32Array(count * 3), normals: new Float32Array(count * 3), colors: new Uint8Array(count * 4) }
}

/** Triangle indices for a square grid `side` vertices a side (the far ground by default), the same for every world. */
export function farMeshIndices(side = FAR_MESH_SIDE): Uint32Array {
  const s = side, out = new Uint32Array((s - 1) * (s - 1) * 6)
  let o = 0
  for (let z = 0; z < s - 1; z++) for (let x = 0; x < s - 1; x++) {
    const a = z * s + x, b = a + 1, c = a + s, d = c + 1
    out[o++] = a; out[o++] = c; out[o++] = b
    out[o++] = b; out[o++] = c; out[o++] = d
  }
  return out
}

/**
 * The far ground about world (cx, cz). The copy must be FAR_WORLD_CELLS a side; any other size
 * returns the empty mesh, flat at the world's lowest ground.
 */
export function buildFarMesh(w: FarWorld, cx: number, cz: number, out: FarMesh = emptyFarMesh()): FarMesh {
  const s = FAR_MESH_SIDE, n = w.resolution, last = n - 1, cell = w.cell, H = w.heights
  const { positions, normals, colors } = out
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
        continue
      }
      const g = zr + ix
      positions[p + 1] = H[g]
      const gx = (H[zr + wrapIndex(ix + 1)] - H[zr + wrapIndex(ix - 1)]) * inv2, gz = (H[zp + ix] - H[zm + ix]) * inv2
      const inv = 1 / Math.sqrt(gx * gx + gz * gz + 1)
      normals[p] = -gx * inv; normals[p + 1] = inv; normals[p + 2] = -gz * inv
      const k = g * 4
      colors[c] = w.colors[k]; colors[c + 1] = w.colors[k + 1]; colors[c + 2] = w.colors[k + 2]; colors[c + 3] = w.colors[k + 3]
    }
  }
  return out
}

/** Half the side of the finer ring, metres: the coarse ground is not drawn inside it. */
export const FAR_FINE_REACH = (FAR_FINE_SIDE - 1) / 2 * FAR_FINE_CELL

/**
 * The finer ring as vertex arrays, in the same frame as the far ground built about (cx, cz). Its
 * colour is the coarse copy's, read between its samples; its shape and its normals are its own.
 */
export function buildFarFineMesh(w: FarWorld, cx: number, cz: number, out: FarMesh = emptyFarMesh(FAR_FINE_SIDE)): FarMesh {
  const s = FAR_FINE_SIDE, half = (s - 1) / 2, cell = FAR_FINE_CELL, H = w.fine.heights
  const { positions, normals, colors } = out
  const n = w.resolution, last = n - 1, inv2 = 0.5 / cell
  const at = (i: number, j: number) => H[Math.min(s - 1, Math.max(0, j)) * s + Math.min(s - 1, Math.max(0, i))]
  for (let j = 0; j < s; j++) for (let i = 0; i < s; i++) {
    const v = j * s + i, p = v * 3, c = v * 4
    const x = w.fine.cx + (i - half) * cell, z = w.fine.cz + (j - half) * cell
    positions[p] = x - cx; positions[p + 1] = H[v]; positions[p + 2] = z - cz
    const gx = (at(i + 1, j) - at(i - 1, j)) * inv2, gz = (at(i, j + 1) - at(i, j - 1)) * inv2
    const inv = 1 / Math.sqrt(gx * gx + gz * gz + 1)
    normals[p] = -gx * inv; normals[p + 1] = inv; normals[p + 2] = -gz * inv
    // The coarse colour between its four samples round this point, through the wrap.
    let fx = ((x + w.size / 2) / w.cell) % last, fz = ((z + w.size / 2) / w.cell) % last
    if (fx < 0) fx += last
    if (fz < 0) fz += last
    const ix = Math.min(Math.floor(fx), last - 1), iz = Math.min(Math.floor(fz), last - 1), tx = fx - ix, tz = fz - iz
    const a = (iz * n + ix) * 4, b = a + 4, d = a + n * 4, e = d + 4
    for (let k = 0; k < 4; k++) {
      const top = w.colors[a + k] + (w.colors[b + k] - w.colors[a + k]) * tx, bottom = w.colors[d + k] + (w.colors[e + k] - w.colors[d + k]) * tx
      colors[c + k] = top + (bottom - top) * tz + 0.5
    }
  }
  return out
}

/**
 * How far the opening's arched top rises above its straight sides, metres. Half the width makes it
 * a half circle. The monolith's own hole may be any shape inside the opening's box: the far view
 * sits in the middle of the monolith's thickness, so what the hole does not show is inside stone.
 */
export const FAR_OPENING_RISE = ARCH_OPENING_WIDTH / 2

/** Height of the opening's top edge above its centre at `x` metres from the centre line. */
export function farOpeningTop(x: number): number {
  const u = Math.min(1, Math.abs(x) / (ARCH_OPENING_WIDTH / 2))
  return ARCH_OPENING_HEIGHT / 2 - FAR_OPENING_RISE + FAR_OPENING_RISE * Math.sqrt(1 - u * u)
}

/**
 * How far the sheet that shows the far view overshoots the opening all round, metres. The sheet's
 * edge is straight between its columns, so cut exactly it would fall inside the monolith's true
 * curve and let the near sky through a sliver. It stands mid depth in the stone, which hides the extra.
 */
export const FAR_OPENING_MARGIN = 0.4

/** Height of the sheet's top edge above the opening's centre at `x`: the opening's own curve, pushed out by the margin. */
export function farSheetTop(x: number): number {
  const u = Math.min(1, Math.abs(x) / (ARCH_OPENING_WIDTH / 2 + FAR_OPENING_MARGIN))
  return ARCH_OPENING_HEIGHT / 2 - FAR_OPENING_RISE + (FAR_OPENING_RISE + FAR_OPENING_MARGIN) * Math.sqrt(1 - u * u)
}

export interface FarOpening {
  /** In the arch's own frame: x right, y up from the opening's centre, z 0. */
  positions: Float32Array
  /** The same vertex on the unit square (-1 to 1): where it goes as the far view fills the screen. */
  square: Float32Array
  indices: Uint16Array
}

/** The sheet in the opening (the opening and its margin) as a grid that can open out to the whole screen. */
export function buildFarOpening(columns = 24, rows = 12): FarOpening {
  const cols = columns + 1, rws = rows + 1
  const positions = new Float32Array(cols * rws * 3), square = new Float32Array(cols * rws * 2), indices = new Uint16Array(columns * rows * 6)
  for (let j = 0; j < rws; j++) for (let i = 0; i < cols; i++) {
    const s = (i / columns) * 2 - 1, t = (j / rows) * 2 - 1, v = j * cols + i
    const x = s * (ARCH_OPENING_WIDTH / 2 + FAR_OPENING_MARGIN), foot = -ARCH_OPENING_HEIGHT / 2 - FAR_OPENING_MARGIN
    positions[v * 3] = x
    positions[v * 3 + 1] = foot + (t + 1) / 2 * (farSheetTop(x) - foot)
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
