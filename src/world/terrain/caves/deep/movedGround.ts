/**
 * Where the ground of a cave moves when its full detail takes the place of the 2 m rock (#1999). Along a drive both lie within a
 * few centimetres of each other. At the edge of a ledge the larger cells cut the corner, by up to three metres, and nothing but
 * physics moves a player: the change waits while a vehicle stands there.
 */
import type { SurfaceMesh } from '../caveSurface'

/** Metres between the places compared. */
const STEP = 1
/** Ground that moves by more than this is felt, metres. */
const FELT = 0.1
/** Triangles taken between two looks at the clock. */
const TURN = 8192
/** Flatter than this a face is ground, by the upward part of its normal: a wheel stands on it. */
const GROUND = 0.35
/** Two heights of one place further apart than this are two floors, not one that moved, metres. */
const FLOORS = 4

export interface MovedGround { x0: number; z0: number; nx: number; nz: number; moved: Uint8Array }

/** Every height at which the mesh has ground over each place, as chains through `next`. */
function* heights(mesh: SurfaceMesh, x0: number, z0: number, nx: number, nz: number): Generator<undefined, { first: Int32Array; next: number[]; y: number[] }> {
  const { vertices: P, indices: I } = mesh, first = new Int32Array(nx * nz).fill(-1), next: number[] = [], y: number[] = []
  for (let i = 0; i < I.length; i += 3) {
    if (i % (3 * TURN) === 0) yield
    const a = I[i] * 3, b = I[i + 1] * 3, c = I[i + 2] * 3
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2]
    const mx = uy * vz - uz * vy, my = uz * vx - ux * vz, mz = ux * vy - uy * vx
    if (my <= GROUND * Math.sqrt(mx * mx + my * my + mz * mz)) continue
    const ix0 = Math.ceil((Math.min(P[a], P[b], P[c]) - x0) / STEP), ix1 = Math.floor((Math.max(P[a], P[b], P[c]) - x0) / STEP)
    const iz0 = Math.ceil((Math.min(P[a + 2], P[b + 2], P[c + 2]) - z0) / STEP), iz1 = Math.floor((Math.max(P[a + 2], P[b + 2], P[c + 2]) - z0) / STEP)
    for (let iz = Math.max(0, iz0); iz <= Math.min(nz - 1, iz1); iz++) for (let ix = Math.max(0, ix0); ix <= Math.min(nx - 1, ix1); ix++) {
      const px = x0 + ix * STEP - P[a], pz = z0 + iz * STEP - P[a + 2]
      // The upward part of the normal is twice the triangle's area seen from above.
      const u = (pz * vx - px * vz) / my, v = (px * uz - pz * ux) / my
      if (u < 0 || v < 0 || u + v > 1) continue
      const k = iz * nx + ix
      next.push(first[k]); y.push(P[a + 1] + u * uy + v * vy); first[k] = y.length - 1
    }
  }
  return { first, next, y }
}

/** Compare the ground of two meshes of one cave, a piece at a time. Ground that only one of them has counts as moved. */
export function* movedGroundSteps(rough: SurfaceMesh, fine: SurfaceMesh): Generator<undefined, MovedGround> {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity
  for (let i = 0; i < rough.vertices.length; i += 3) {
    const x = rough.vertices[i], z = rough.vertices[i + 2]
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z
  }
  x0 = Math.floor(x0) + 0.5; z0 = Math.floor(z0) + 0.5
  const nx = Math.ceil((x1 - x0) / STEP) + 1, nz = Math.ceil((z1 - z0) / STEP) + 1
  const a = yield* heights(rough, x0, z0, nx, nz), b = yield* heights(fine, x0, z0, nx, nz), moved = new Uint8Array(nx * nz)
  for (let k = 0; k < moved.length; k++) {
    let most = 0
    for (const [p, q] of [[a, b], [b, a]]) for (let i = p.first[k]; i >= 0; i = p.next[i]) {
      let least = FLOORS
      for (let j = q.first[k]; j >= 0; j = q.next[j]) least = Math.min(least, Math.abs(p.y[i] - q.y[j]))
      most = Math.max(most, least)
    }
    if (most > FELT) moved[k] = 1
  }
  return { x0, z0, nx, nz, moved }
}

/** True when ground within `reach` metres of (x, z), in the mesh's own metres, moves. */
export function groundMovesBy({ x0, z0, nx, nz, moved }: MovedGround, x: number, z: number, reach: number): boolean {
  const ix0 = Math.max(0, Math.ceil((x - reach - x0) / STEP)), ix1 = Math.min(nx - 1, Math.floor((x + reach - x0) / STEP))
  const iz0 = Math.max(0, Math.ceil((z - reach - z0) / STEP)), iz1 = Math.min(nz - 1, Math.floor((z + reach - z0) / STEP))
  for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
    if (moved[iz * nx + ix] && (x0 + ix * STEP - x) ** 2 + (z0 + iz * STEP - z) ** 2 <= reach * reach) return true
  }
  return false
}
