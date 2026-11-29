/**
 * The sea's visual detail, shared: the chop table, the calm and rough patches and the visual-only
 * vertex detail, with the sliders that scale them. The sea material (surface.ts) draws with these,
 * and the drawn surface's height (drawnSurface.ts) evaluates the very same nodes, so the waterline
 * on the lens and the underwater look meet the water exactly where it is drawn.
 */
import * as THREE from 'three/webgpu'
import { cameraPosition, float, mix, mx_noise_float, renderGroup, sin, smoothstep, time, uniform, vec3 } from 'three/tsl'
import { waterChop, waterDetail, waterGusts, waterWaveVisual } from './params'
import { prevailingWindStrength } from '../weather'

/** A float node that sums are folded into. TSL's operator typings do not narrow through a loop. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sum = any

/**
 * Wind chop and fine ripples: short waves the sea mesh cannot carry as geometry, so they only
 * tilt the light. Each is [wavelength m, heading radians, steepness].
 *
 * Built so that no two of them, nor any with the swell, can beat into a lattice:
 *  - wavelengths step by irregular ratios (0.58 to 0.66), never a simple fraction of each other;
 *  - headings are scattered unevenly round most of the compass, not a narrow fan;
 *  - steepness (amplitude times wavenumber) falls from the long chop to the short and then holds:
 *    the ripples near the camera stay steep enough to give crisp small highlights (the Foreman,
 *    on the first frames: the near field must be as crisp as before, not soft streaks);
 *  - each one's phase is bent by noise with its own pair of weights (WARP), so their crests
 *    wander independently instead of all bending together.
 * Those under RIPPLE_LENGTH are the fine ripples: water.ripple scales them, they grow only near
 * the camera, and the calm and rough patches act on them twice as hard. Speeds follow deep water
 * dispersion, like the swell.
 */
export const CHOP: readonly [number, number, number][] = [
  [9.1, 0.25, 0.12], [5.3, -0.7, 0.10], [3.4, 1.15, 0.085], [2.05, -1.6, 0.075],
  [1.33, 0.6, 0.075], [0.81, 2.3, 0.07], [0.52, -0.2, 0.065], [0.33, -2.6, 0.06],
]
/** Phase warp weights per CHOP component, on the two ripple noises. */
export const WARP: readonly [number, number][] = [[1.1, 0.6], [0.7, 1.6], [2.1, -0.9], [-1.4, 1.9], [2.4, 1.2], [-0.8, 2.6], [1.7, -2.2], [-2.5, -1.1]]

/** Chop longer than this also moves the vertices near the camera (visual only). */
export const DETAIL_GEOMETRY_LENGTH = 2
/**
 * The most the visual-only vertex detail can lift or lower the drawn sea from the surface the
 * physics floats on, metres, at any slider setting: the bound tests/world/water-look.test.ts holds.
 */
export const VISUAL_DETAIL_MAX = 0.15
/** Calm and rough patches: noise frequency (1 / metres) and how fast they change (per second). */
const PATCH_FREQUENCY = 0.0065
const PATCH_RATE = 0.012

/**
 * Visual-only vertex detail at (x, z) and time t, metres: the CPU twin of the shader's, for the
 * bound test. `warpX`, `warpZ` are the two noises there (each within -1..1), `strength` the
 * chop slider times wind times water.waveVisual, `patch` the calm (0) to rough (1) share.
 * Normalised by the sum of the amplitudes, so it never exceeds VISUAL_DETAIL_MAX in size.
 */
export function visualDetailHeight(x: number, z: number, t: number, warpX: number, warpZ: number, strength: number, patch: number, near: number): number {
  let d = 0, total = 0
  CHOP.forEach(([length, heading, steepness], i) => {
    if (length < DETAIL_GEOMETRY_LENGTH) return
    const k = (Math.PI * 2) / length, a = steepness / k
    total += a
    d += a * Math.sin(k * (x * Math.cos(heading) + z * Math.sin(heading)) + t * Math.sqrt(9.81 * k) + warpX * WARP[i][0] + warpZ * WARP[i][1])
  })
  const unit = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0)
  const scale = unit(strength) * (0.35 + 0.65 * unit(patch)) * unit(near)
  return total > 0 ? (d / total) * VISUAL_DETAIL_MAX * scale : 0
}


/** Chop strength: the slider times the wind (a calm still ruffles, a gale roughens). */
export const chop = uniform(1).setGroup(renderGroup).onRenderUpdate(() => waterChop.value * (0.55 + 0.9 * prevailingWindStrength()))
/** water.waveVisual: scales the visual-only detail and how strongly crests are picked out. */
export const visual = uniform(waterWaveVisual.value).setGroup(renderGroup).onRenderUpdate(() => waterWaveVisual.value)
/** 1 where the detail layer runs (water.detail, owned by the quality level); the shader branches on it. */
export const detailOn = uniform(1).setGroup(renderGroup).onRenderUpdate(() => (waterDetail.value ? 1 : 0))
export const patchiness = uniform(waterGusts.value).setGroup(renderGroup).onRenderUpdate(() => waterGusts.value)
/**
 * Calm (0) to rough (1) patches about 150 m across that slowly change in place (they do not
 * slide, so nothing reads as a pattern moving over the water). water.gusts 0 is rough everywhere.
 */
export const patchAt = (xz: THREE.Node<'vec2'>) => {
  const n = mx_noise_float(vec3(xz.x.mul(PATCH_FREQUENCY), xz.y.mul(PATCH_FREQUENCY), time.mul(PATCH_RATE)))
  return mix(float(1), smoothstep(-0.55, 0.3, n), patchiness)
}

function detailSum(w: THREE.Node<'vec2'>, cell: THREE.Node<'float'>, patchHere: THREE.Node<'float'>) {
  const strength = chop.mul(visual).clamp(0, 1).mul(detailOn)
  const q = vec3(w.x.mul(0.3), w.y.mul(0.3), time.mul(0.6))
  const wx = mx_noise_float(q)
  const wz = mx_noise_float(q.add(vec3(17.3, 5.1, 0)))
  let d: Sum = float(0)
  let total = 0
  CHOP.forEach(([length, heading, steepness], i) => {
    if (length < DETAIL_GEOMETRY_LENGTH) return
    const k = (Math.PI * 2) / length, a = steepness / k
    total += a
    const arg = w.x.mul(k * Math.cos(heading)).add(w.y.mul(k * Math.sin(heading))).add(time.mul(Math.sqrt(9.81 * k))).add(wx.mul(WARP[i][0])).add(wz.mul(WARP[i][1]))
    // Too short for the mesh here: left to the normals (the shape stays bounded either way).
    d = d.add(sin(arg).mul(a).mul(smoothstep(cell.mul(3), cell.mul(5), float(length))))
  })
  const patch = float(0.35).add(patchHere.mul(0.65))
  return d.mul(VISUAL_DETAIL_MAX / total).mul(strength).mul(patch)
}

/**
 * CPU twin of Three.js TSL `mx_perlin_noise_float` for 3D inputs (`mx_hash_int_2` + `mx_gradient_float_1`),
 * matching shader Perlin noise bit-for-bit so CPU-baked near-plane patches agree with the sea mesh.
 */
const MX_HASH_SEED3 = (0xdeadbeef + (3 << 2) + 13) >>> 0
const rotl32 = (x: number, k: number): number => ((x << k) | (x >>> (32 - k))) >>> 0
function bjfinal(aIn: number, bIn: number, cIn: number): number {
  let a = aIn >>> 0, b = bIn >>> 0, c = cIn >>> 0
  c = (c ^ b) >>> 0; c = (c - rotl32(b, 14)) >>> 0
  a = (a ^ c) >>> 0; a = (a - rotl32(c, 11)) >>> 0
  b = (b ^ a) >>> 0; b = (b - rotl32(a, 25)) >>> 0
  c = (c ^ b) >>> 0; c = (c - rotl32(b, 16)) >>> 0
  a = (a ^ c) >>> 0; a = (a - rotl32(c, 4)) >>> 0
  b = (b ^ a) >>> 0; b = (b - rotl32(a, 14)) >>> 0
  c = (c ^ b) >>> 0; c = (c - rotl32(b, 24)) >>> 0
  return c
}
const hashInt3 = (x: number, y: number, z: number): number =>
  bjfinal((MX_HASH_SEED3 + (x | 0)) >>> 0, (MX_HASH_SEED3 + (y | 0)) >>> 0, (MX_HASH_SEED3 + (z | 0)) >>> 0)

function grad3(hash: number, x: number, y: number, z: number): number {
  const h = hash & 15
  const u = h < 8 ? x : y
  const v = h < 4 ? y : h === 12 || h === 14 ? x : z
  return ((h & 1) !== 0 ? -u : u) + ((h & 2) !== 0 ? -v : v)
}
const fadeQuintic = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10)
const smooth01 = (a: number, b: number, x: number): number => {
  const u = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return u * u * (3 - 2 * u)
}

export function mxPerlin3D(px: number, py: number, pz: number): number {
  const fx0 = Math.floor(px), fy0 = Math.floor(py), fz0 = Math.floor(pz)
  const X = fx0 | 0, Y = fy0 | 0, Z = fz0 | 0
  const fx = px - fx0, fy = py - fy0, fz = pz - fz0
  const u = fadeQuintic(fx), v = fadeQuintic(fy), w = fadeQuintic(fz)
  const v0 = grad3(hashInt3(X, Y, Z), fx, fy, fz)
  const v1 = grad3(hashInt3((X + 1) | 0, Y, Z), fx - 1, fy, fz)
  const v2 = grad3(hashInt3(X, (Y + 1) | 0, Z), fx, fy - 1, fz)
  const v3 = grad3(hashInt3((X + 1) | 0, (Y + 1) | 0, Z), fx - 1, fy - 1, fz)
  const v4 = grad3(hashInt3(X, Y, (Z + 1) | 0), fx, fy, fz - 1)
  const v5 = grad3(hashInt3((X + 1) | 0, Y, (Z + 1) | 0), fx - 1, fy, fz - 1)
  const v6 = grad3(hashInt3(X, (Y + 1) | 0, (Z + 1) | 0), fx, fy - 1, fz - 1)
  const v7 = grad3(hashInt3((X + 1) | 0, (Y + 1) | 0, (Z + 1) | 0), fx - 1, fy - 1, fz - 1)
  const lx0 = v0 + (v1 - v0) * u
  const lx1 = v2 + (v3 - v2) * u
  const ly0 = lx0 + (lx1 - lx0) * v
  const lx2 = v4 + (v5 - v4) * u
  const lx3 = v6 + (v7 - v6) * u
  const ly1 = lx2 + (lx3 - lx2) * v
  return (ly0 + (ly1 - ly0) * w) * 0.9820
}

/** CPU twin of `detailHeight` at world vertex `(vx, vz)`, for the near-plane CPU height patch. */
export function cpuDetailHeight(vx: number, vz: number, camX: number, camZ: number, cell: number, t: number): number {
  if (!waterDetail.value) return 0
  const strength = Math.min(1, Math.max(0, waterChop.value * (0.55 + 0.9 * prevailingWindStrength()) * waterWaveVisual.value))
  if (strength <= 0) return 0
  const dist = Math.hypot(vx - camX, vz - camZ)
  const near = 1 - smooth01(20, 80, dist)
  if (near <= 0) return 0
  const patchN = mxPerlin3D(vx * PATCH_FREQUENCY, vz * PATCH_FREQUENCY, t * PATCH_RATE)
  const patchHere = 1 + (smooth01(-0.55, 0.3, patchN) - 1) * waterGusts.value
  const wx = mxPerlin3D(vx * 0.3, vz * 0.3, t * 0.6)
  const wz = mxPerlin3D(vx * 0.3 + 17.3, vz * 0.3 + 5.1, t * 0.6)
  let d = 0, total = 0
  for (let i = 0; i < CHOP.length; i++) {
    const [length, heading, steepness] = CHOP[i]
    if (length < DETAIL_GEOMETRY_LENGTH) continue
    const k = (Math.PI * 2) / length, a = steepness / k
    total += a
    const arg = vx * (k * Math.cos(heading)) + vz * (k * Math.sin(heading)) + t * Math.sqrt(9.81 * k) + wx * WARP[i][0] + wz * WARP[i][1]
    d += Math.sin(arg) * a * smooth01(3 * cell, 5 * cell, length)
  }
  return total > 0 ? (d / total) * VISUAL_DETAIL_MAX * strength * (0.35 + 0.65 * patchHere) * near : 0
}

/**
 * Visual-only detail near the camera: the longer chop as real ripples (visualDetailHeight is
 * its CPU twin). Normalised so it can never move the drawn sea more than VISUAL_DETAIL_MAX from
 * the surface the physics floats on. Phase-warped by the same noise as the chop's normals, so
 * the shapes you see are the ones the light picks out. Nothing at the levels without detail.
 */
export const detailHeight = (w: THREE.Node<'vec2'>, cell: THREE.Node<'float'>, patchHere: THREE.Node<'float'> = patchAt(w)) => {
  const near = float(1).sub(smoothstep(20, 80, w.sub(cameraPosition.xz).length()))
  return detailSum(w, cell, patchHere).mul(near)
}

