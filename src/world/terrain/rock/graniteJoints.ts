/**
 * The Sierra granite's joints as geometry (#762 rock bricks, stage S3a).
 *
 * The ground shader already draws granite joints: two families of fracture planes, each cut
 * into strips with a raised slab beside every joint and a scarp once a row (`jointGroup` and
 * `sierraJointInputs` in ../sierraStone.ts). Those only bend the lighting normal. A rock brick
 * carries the same structure in its surface, so a crack the shader paints lands on an edge the
 * mesh actually has, and a scarp the shader shades becomes a lip that overhangs.
 *
 * This is a CPU mirror of that structure at the shader's revision of 18 December 2026
 * (4aab0822c): the same plane vectors, the same strip and row hashing (three's PCG `hash`), and
 * the same slab, joint and scarp masks. The scarp is sharpened here so its lip overhangs: the
 * shader's soft ramp would only make a slope. If the shader's planes change, change
 * JOINT_FAMILIES with them.
 *
 * Deterministic under the rules of ../noise.ts: Math.imul, shifts, Math.floor, + - * / only.
 */

/** Three's TSL `hash` (PCG, pcg-random.org via shadertoy XlGcRh), bit for bit on a uint seed. */
export function pcgHash(seed: number): number {
  const state = (Math.imul(seed >>> 0, 747796405) + 2891336453) >>> 0
  const word = Math.imul(((state >>> ((state >>> 28) + 4)) ^ state) >>> 0, 277803737) >>> 0
  return (((word >>> 22) ^ word) >>> 0) / 4294967296
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = (x - e0) / (e1 - e0)
  const c = t < 0 ? 0 : t > 1 ? 1 : t
  return c * c * (3 - 2 * c)
}

function fract(x: number): number {
  return x - Math.floor(x)
}

/**
 * One joint family: `along` is the phase across strips (joints run where it is a whole number
 * plus a half), `up` the phase along a strip (a scarp once per whole number). Both are per metre
 * times the inverse tile size, as `sierraJointInputs` builds them: x and z in cycles per tile,
 * y in cycles per metre. `salt` is the family's hash salt.
 */
export interface JointFamily {
  along: readonly [number, number, number]
  up: readonly [number, number, number]
  salt: number
}

/** `sierraJointInputs`: side (salt 13) and rear (salt 29). x and z are multiplied by 1 / tile. */
export const JOINT_FAMILIES: { side: JointFamily; rear: JointFamily } = {
  side: { along: [8, -0.0035, 32], up: [-8, 0.0068, 8], salt: 13 },
  rear: { along: [32, -0.0045, -8], up: [8, 0.0073, 8], salt: 29 },
}

/** Geometric relief, in metres along the outward normal. */
export const JOINT_SLAB_OUT = 2.4
export const JOINT_RECESS_IN = 1.8
export const JOINT_CORE_IN = 0.9

/**
 * Relief of one family at a world point, in metres along the outward normal. `voxel` is the
 * mesh's lattice spacing: features thinner than about a voxel fade out, as the shader fades
 * them by pixel footprint, so a coarse level never aliases them into lumps.
 */
export function familyRelief(f: JointFamily, invTile: number, x: number, y: number, z: number, voxel: number): number {
  const ax = f.along[0] * invTile, ay = f.along[1], az = f.along[2] * invTile
  const bx = f.up[0] * invTile, by = f.up[1], bz = f.up[2] * invTile
  const phase = x * ax + y * ay + z * az + 0.5
  const strip = fract(Math.floor(phase) / 8) * 8
  const block = pcgHash(strip + f.salt)
  const height = x * bx + y * by + z * bz + block * 0.96
  const row = fract(Math.floor(height) / 8) * 8
  const next = fract((row + 1) / 8) * 8
  const foot = pcgHash(row * 8 + strip + f.salt * 31)
  const head = pcgHash(next * 8 + strip + f.salt * 31)
  const t = fract(height)
  const drift = foot + (head - foot) * t
  const reach = smoothstep(0.13, 0.63, drift)
  const edge = fract(phase) - 0.5 - (block - 0.5) * 0.38 - (drift - 0.5) * 0.24
  // Footprints of one voxel in each phase, as the shader's pixel widths.
  const pixel = voxel * Math.sqrt(ax * ax + ay * ay + az * az)
  const ledgePixel = voxel * Math.sqrt(bx * bx + by * by + bz * bz) + pixel * 0.48
  const width = block * 0.012 + 0.010
  const coreFade = width / (width > pixel ? width : pixel)
  const core = (1 - smoothstep(width * 0.31, width + Math.min(pixel * 0.5, 0.095), Math.abs(edge))) * coreFade * reach
  const below = t - (block * 0.21 + 0.28) + edge * (block - 0.5) * 0.96
  const faceFilter = 1 - smoothstep(0.13, 0.39, pixel > ledgePixel ? pixel : ledgePixel)
  const slab = smoothstep(-0.015, 0.065, edge) * (1 - smoothstep(0.10, block * 0.042 + 0.139, edge)) * reach * faceFilter
  if (slab <= 0 && core <= 0) return 0
  // The scarp: a proud upper face over a recess, joined by a lip at least a voxel and a half
  // tall, so it overhangs wherever the lattice can carry it.
  const lip = Math.max(0.01, 1.5 * voxel * Math.sqrt(bx * bx + by * by + bz * bz))
  const upper = smoothstep(-lip, 0, below) * (1 - smoothstep(0.19, 0.36, below))
  const recess = smoothstep(-0.14, -0.062, below) * (1 - smoothstep(-lip, 0, below))
  return slab * (JOINT_SLAB_OUT * upper - JOINT_RECESS_IN * recess) - JOINT_CORE_IN * core
}

/**
 * Both families blended by which way the face looks, as the shader blends them
 * (`sideShare`: smoothstep(0.36, 0.64) of nx squared over nx squared plus nz squared).
 */
export function graniteJointRelief(invTile: number, x: number, y: number, z: number, nx: number, nz: number, voxel: number): number {
  const xx = nx * nx, zz = nz * nz
  const side = smoothstep(0.36, 0.64, xx / Math.max(xx + zz, 0.0001))
  let r = 0
  if (side > 0) r += familyRelief(JOINT_FAMILIES.side, invTile, x, y, z, voxel) * side
  if (side < 1) r += familyRelief(JOINT_FAMILIES.rear, invTile, x, y, z, voxel) * (1 - side)
  return r
}
