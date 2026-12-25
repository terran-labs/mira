/**
 * Where a cave cut from its hill's own rock stops being the hill (#819). The owner, 24 December 2026:
 * "All your caves are such hard cuts from the normal outer face of the terrain."
 *
 * Two numbers for every point of its surface, both read off the same block of samples the mesh is made
 * from, so they follow the rock whatever shape the water gave it:
 *
 *  - how far in from daylight it is, walked through the air of the cave from the hill's old surface.
 *    The hill's own rock, beds and all, runs in by this, over ledge, wall and ceiling alike, and gives
 *    way to the cave's only in the dark. Measured along the cave's axis instead, the change was a flat
 *    plane that cut straight lines down the walls of every wide mouth.
 *  - how open it is: the share of what it faces that is air and not rock close by. A ledge is dark in
 *    its corner and a roof is dark where it meets the wall, before the sun or the sky is asked.
 */
import { drain } from '../../../core/sliced'
import { sampleField } from './surfaceNets'

/** Costs of a step to a face, edge and corner neighbour, tenths of a voxel. */
const NEAR: number[][] = []
for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
  const n = Math.abs(dx) + Math.abs(dy) + Math.abs(dz)
  if (n) NEAR.push([dx, dy, dz, n === 1 ? 10 : n === 2 ? 14 : 17])
}
/** Metres in beyond which it is dark and no further count is kept. */
export const DAYLIGHT_REACH = 20

/**
 * Metres in from daylight for every sample of a block, `[(iz * ny + iy) * nx + ix]`: 0 in the open
 * air over `ground` (the hill's old height by column) and straight down from it to the first rock,
 * growing through the cave's air, DAYLIGHT_REACH where it is dark or shut off, and -1 in rock.
 * A hollow worn a few metres into the hill with nothing over it is as light as the hill.
 */
export function daylightIn(field: Float32Array, nx: number, ny: number, nz: number, ground: Float32Array, y0: number, vox: number): Float32Array {
  return drain(daylightSteps(field, nx, ny, nz, ground, y0, vox))
}

/** Samples of one distance looked at between two pauses. */
const DAYLIGHT_TURN = 2048

/** The same walk, able to stop after each layer and each `DAYLIGHT_TURN` samples (#819). */
export function* daylightSteps(field: Float32Array, nx: number, ny: number, nz: number, ground: Float32Array, y0: number, vox: number): Generator<undefined, Float32Array> {
  const out = new Float32Array(field.length)
  const unit = vox / 10, last = Math.ceil(DAYLIGHT_REACH / unit)
  const due: number[][] = Array.from({ length: last + 18 }, () => [])
  const roofed = new Uint8Array(nx * nz)
  for (let iy = ny - 1; iy >= 0; iy--) {
    for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
      const i = (iz * ny + iy) * nx + ix, column = iz * nx + ix
      if (field[i] > 0) { out[i] = -1; roofed[column] = 1; continue }
      const under = ground[column] - (y0 + iy * vox)
      if (under <= 0) continue
      if (!roofed[column]) { due[0].push(i); continue }
      out[i] = DAYLIGHT_REACH
      // Its own column opens to the sky a step up, or a neighbour's does.
      for (const [dx, dy, dz, cost] of NEAR) {
        const jx = ix + dx, jy = iy + dy, jz = iz + dz
        if (jx < 0 || jy < 0 || jz < 0 || jx >= nx || jy >= ny || jz >= nz) continue
        const j = (jz * ny + jy) * nx + jx
        if (field[j] > 0 || ground[jz * nx + jx] - (y0 + jy * vox) > 0) continue
        const d = Math.min(cost, Math.max(3, Math.round(under / unit)))
        if (d * unit < out[i]) out[i] = d * unit
      }
      if (out[i] < DAYLIGHT_REACH) due[Math.round(out[i] / unit)].push(i)
    }
    yield
  }
  for (let now = 0; now < last; now++) {
    const here = due[now]
    for (let k = 0; k < here.length; k++) {
      if (k % DAYLIGHT_TURN === DAYLIGHT_TURN - 1) yield
      const i = here[k]
      if (Math.round(out[i] / unit) !== now) continue
      const ix = i % nx, rest = (i - ix) / nx, iy = rest % ny, iz = (rest - iy) / ny
      for (const [dx, dy, dz, cost] of NEAR) {
        const jx = ix + dx, jy = iy + dy, jz = iz + dz
        if (jx < 0 || jy < 0 || jz < 0 || jx >= nx || jy >= ny || jz >= nz) continue
        const j = (jz * ny + jy) * nx + jx, d = now + cost
        if (!(out[j] > d * unit) || d >= last) continue
        out[j] = d * unit
        due[d].push(j)
      }
    }
  }
  return out
}

/** `daylightIn` at a point of the surface, in samples: from the air round it, nearest most. */
export function daylightAt(day: Float32Array, nx: number, ny: number, nz: number, x: number, y: number, z: number): number {
  const ix = Math.max(0, Math.min(nx - 2, Math.floor(x))), iy = Math.max(0, Math.min(ny - 2, Math.floor(y))), iz = Math.max(0, Math.min(nz - 2, Math.floor(z)))
  const fx = x - ix, fy = y - iy, fz = z - iz
  let sum = 0, weight = 0
  for (let k = 0; k < 8; k++) {
    const a = k & 1, b = k >> 1 & 1, c = k >> 2
    const d = day[((iz + c) * ny + iy + b) * nx + ix + a]
    if (d < 0) continue
    const w = 0.05 + (a ? fx : 1 - fx) * (b ? fy : 1 - fy) * (c ? fz : 1 - fz)
    sum += d * w; weight += w
  }
  return weight > 0 ? sum / weight : 0
}

const S = Math.sqrt(1 / 3)
/** The ways a point looks: along the axes and the corners between them. */
const LOOK: number[][] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]
for (let k = 0; k < 8; k++) LOOK.push([k & 1 ? S : -S, k & 2 ? S : -S, k & 4 ? S : -S])
/** Metres out at which it looks, near first. */
const REACH = [1.3, 2.8, 5.5, 9]

/** The share of what a surface point faces that is open, 0 to 1. Position in samples, normal in the block's axes. */
export function openAt(
  field: Float32Array, nx: number, ny: number, nz: number, vox: number,
  x: number, y: number, z: number, nX: number, nY: number, nZ: number,
): number {
  const lift = 0.4 / vox
  let sum = 0, weight = 0
  for (const [dx, dy, dz] of LOOK) {
    const w = dx * nX + dy * nY + dz * nZ
    if (w < 0.08) continue
    let seen = 1
    for (const r of REACH) {
      const s = r / vox
      // A cone, not a line: rock near the middle of it hides most of it.
      const v = 0.5 - sampleField(field, nx, ny, nx - 1.001, ny - 1.001, nz - 1.001, nx, nx * ny,
        x + nX * lift + dx * s, y + nY * lift + dy * s, z + nZ * lift + dz * s) / (0.9 * r)
      if (v < seen) seen = v
      if (seen <= 0) { seen = 0; break }
    }
    sum += w * seen; weight += w
  }
  return weight > 0 ? sum / weight : 1
}
