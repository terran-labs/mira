/**
 * Procedural deep-sea hydrothermal vent ecosystem (#694):
 *   1. Glowing magma/mineral throat embers recessed inside each chimney rim (`vent-embers`).
 *   2. Continuous rising translucent shimmering bubble plumes (`vent-bubbles`).
 *   3. Swaying bioluminescent giant hydrothermal tube-worm clusters rooted around each vent mound (`vent-tubeworms`).
 *   4. Orbiting bioluminescent deep-sea vent shrimp and lantern-minnows weaving through the warm plume (`vent-creatures`).
 *
 * 100% procedural geometry and TSL node materials (zero baked meshes, zero bitmaps, zero extra passes).
 * Strictly open-ocean gated via the ThermalVent sites placed by `thermalVents.ts` (#689).
 * WGSL f16/f32 and GLSL clean, <= 6 vertex buffers per mesh, mobile shadow-free for steady 60 FPS.
 */
import * as T from 'three/webgpu'
import {
  attribute,
  cameraPosition,
  cameraViewMatrix,
  clamp,
  cos,
  cross,
  dot,
  float,
  fract,
  max,
  mix,
  normalize,
  positionLocal,
  pow,
  sin,
  smoothstep,
  time,
  vec3,
  vec4,
} from 'three/tsl'
import { registerPrePassSkip } from '../../core/prePassSkip'
import { resolvedQualityProfile } from '../../core/quality'
import { applyCurve } from '../curve'
import { hash2 } from './noise'
import type { HeightSampler } from './sampler'
import { collectVentMouths, CHIMNEY_PIPES, type ThermalVent, type VentMouth } from './thermalVents'

const INV_U32 = 1 / 4294967296
const MAX_ACTIVE_VENTS_DESKTOP = 12
const MAX_ACTIVE_VENTS_MOBILE = 6
const BUBBLES_PER_VENT_DESKTOP = 42
const BUBBLES_PER_VENT_MOBILE = 22
const WORMS_PER_VENT_DESKTOP = 20
const WORMS_PER_VENT_MOBILE = 10
const CREATURES_PER_VENT_DESKTOP = 16
const CREATURES_PER_VENT_MOBILE = 8

const MAX_EMBERS = MAX_ACTIVE_VENTS_DESKTOP * CHIMNEY_PIPES.length
const MAX_BUBBLES = MAX_ACTIVE_VENTS_DESKTOP * BUBBLES_PER_VENT_DESKTOP
const MAX_WORMS = MAX_ACTIVE_VENTS_DESKTOP * WORMS_PER_VENT_DESKTOP
const MAX_CREATURES = MAX_ACTIVE_VENTS_DESKTOP * CREATURES_PER_VENT_DESKTOP

export interface VentEcosystemCounts {
  vents: number
  embers: number
  bubbles: number
  worms: number
  creatures: number
}

export interface VentBubbleSample {
  x: number
  y: number
  z: number
  riseHeight: number
  radius: number
}

export interface VentWormSample {
  x: number
  y: number
  z: number
  height: number
}

export interface VentCreatureSample {
  cx: number
  cy: number
  cz: number
  radius: number
  bobAmp: number
}

export interface VentEcosystemLayout {
  embers: VentMouth[]
  bubbles: VentBubbleSample[]
  worms: VentWormSample[]
  creatures: VentCreatureSample[]
}

function unit(bits: number): number {
  return (bits >>> 0) * INV_U32
}

function ventSeed(site: ThermalVent): number {
  return (Math.round(site.x * 13) * 73856093) ^ (Math.round(site.z * 17) * 19349663) ^ Math.round(site.height * 997)
}

/**
 * Pure deterministic layout builder for a set of active vents, shared by tests and runtime upload.
 * Guarantees every bubble column, tube-worm stalk, and orbiting creature stays strictly below `sea`.
 */
export function buildVentEcosystemLayout(
  sites: readonly ThermalVent[],
  eye: { x: number; y?: number; z: number },
  sampler: HeightSampler,
  sea: number,
  mobile = false,
): VentEcosystemLayout {
  const embers: VentMouth[] = []
  const bubbles: VentBubbleSample[] = []
  const worms: VentWormSample[] = []
  const creatures: VentCreatureSample[] = []
  if (!Number.isFinite(sea) || !sites.length) return { embers, bubbles, worms, creatures }

  const size = sampler.data.size
  const halfSize = size * 0.5
  const invSize = 1 / size
  const maxDist = mobile ? 95 : 150
  const maxDistSq = maxDist * maxDist
  const maxVents = mobile ? MAX_ACTIVE_VENTS_MOBILE : MAX_ACTIVE_VENTS_DESKTOP
  const bubbleTarget = mobile ? BUBBLES_PER_VENT_MOBILE : BUBBLES_PER_VENT_DESKTOP
  const wormTarget = mobile ? WORMS_PER_VENT_MOBILE : WORMS_PER_VENT_DESKTOP
  const creatureTarget = mobile ? CREATURES_PER_VENT_MOBILE : CREATURES_PER_VENT_DESKTOP

  // Pick nearest active vents within draw distance.
  const nearby: { site: ThermalVent; wx: number; wz: number; distSq: number }[] = []
  for (let i = 0; i < sites.length; i++) {
    const site = sites[i]
    let dx = site.x - eye.x
    let dz = site.z - eye.z
    if (dx > halfSize || dx < -halfSize) dx -= size * Math.round(dx * invSize)
    if (dz > halfSize || dz < -halfSize) dz -= size * Math.round(dz * invSize)
    const dSq = dx * dx + dz * dz
    if (dSq > maxDistSq) continue
    nearby.push({ site, wx: eye.x + dx, wz: eye.z + dz, distSq: dSq })
  }
  nearby.sort((a, b) => a.distSq - b.distSq)
  if (nearby.length > maxVents) nearby.length = maxVents

  const mouths: VentMouth[] = []
  for (let ni = 0; ni < nearby.length; ni++) {
    const { site, wx, wz } = nearby[ni]
    const seed = ventSeed(site)
    mouths.length = 0
    collectVentMouths(site, wx, wz, sampler, mouths)

    // 1. Throat embers inside every submerged chimney rim.
    for (let mi = 0; mi < mouths.length; mi++) {
      const m = mouths[mi]
      if (m.y >= sea - 0.5) continue
      embers.push({ ...m })
    }

    // 2. Rising bubble streams distributed across all pipes (heaviest stream from primary smoker).
    for (let bi = 0; bi < bubbleTarget; bi++) {
      // Weight 44% onto primary pipe 0, remaining 56% across the 4 satellite spouts.
      const pipeIdx = bi < Math.ceil(bubbleTarget * 0.44) ? 0 : 1 + (bi % (mouths.length - 1))
      const m = mouths[pipeIdx]
      if (!m) continue
      const headroom = sea - 0.45 - m.y
      if (headroom <= 0.6) continue
      const maxRise = m.primary ? 9.5 : 5.4
      const riseHeight = Math.min(headroom, maxRise * (0.68 + 0.32 * unit(hash2(bi, 1, seed))))
      const jitterR = m.radius * 0.55 * Math.sqrt(unit(hash2(bi, 2, seed)))
      const jitterA = unit(hash2(bi, 3, seed)) * Math.PI * 2
      bubbles.push({
        x: m.x + Math.cos(jitterA) * jitterR,
        y: m.y - 0.05,
        z: m.z + Math.sin(jitterA) * jitterR,
        riseHeight,
        radius: (m.primary ? 0.068 : 0.048) + 0.062 * unit(hash2(bi, 4, seed)),
      })
    }

    // 3. Giant hydrothermal tube-worm clusters rooted in 3..4 clumps around the vent skirt.
    const clumpCount = 3 + ((seed >>> 0) & 1)
    const clumpBaseAngle = unit(hash2(0, 71, seed)) * Math.PI * 2
    for (let wi = 0; wi < wormTarget; wi++) {
      const clump = wi % clumpCount
      const ca = clumpBaseAngle + (clump / clumpCount) * Math.PI * 2 + (unit(hash2(clump, 73, seed)) - 0.5) * 0.45
      const cr = 1.7 + 1.8 * unit(hash2(clump, 79, seed))
      const subA = unit(hash2(wi, 83, seed)) * Math.PI * 2
      const subR = 0.15 + 0.85 * Math.sqrt(unit(hash2(wi, 89, seed)))
      const tx = wx + Math.cos(ca) * cr + Math.cos(subA) * subR
      const tz = wz + Math.sin(ca) * cr + Math.sin(subA) * subR
      const ty = sampler.heightAt(tx, tz)
      const h = 1.05 + 1.15 * unit(hash2(wi, 97, seed))
      if (ty + h >= sea - 0.8) continue
      worms.push({ x: tx, y: ty - 0.06, z: tz, height: h })
    }

    // 4. Vent-dwelling shrimp and lantern-minnows orbiting right around the warm rising plume.
    for (let ci = 0; ci < creatureTarget; ci++) {
      const orbitR = 1.55 + 3.4 * unit(hash2(ci, 131, seed))
      const hover = 0.95 + (site.height + 2.8) * unit(hash2(ci, 137, seed))
      const rawY = site.y + hover
      const maxY = sea - 1.35
      if (maxY <= site.y + 0.7) continue
      const cy = Math.min(maxY, Math.max(site.y + 0.7, rawY))
      const bobAmp = Math.min(0.45, Math.max(0.08, Math.min(maxY - cy, cy - site.y - 0.35) * 0.55))
      creatures.push({ cx: wx, cy, cz: wz, radius: orbitR, bobAmp })
    }
  }

  return { embers, bubbles, worms, creatures }
}

function pushVertex(
  pos: number[], nor: number[], col: number[] | null, aux: number[] | null,
  x: number, y: number, z: number,
  nx: number, ny: number, nz: number,
  c?: readonly [number, number, number],
  a?: readonly [number, number, number, number],
): void {
  pos.push(x, y, z)
  const nl = Math.hypot(nx, ny, nz) || 1
  nor.push(nx / nl, ny / nl, nz / nl)
  if (col && c) col.push(c[0], c[1], c[2])
  if (aux && a) aux.push(a[0], a[1], a[2], a[3])
}

function pushTri(
  pos: number[], nor: number[], col: number[] | null, aux: number[] | null,
  ax: number, ay: number, az: number, ca: readonly [number, number, number] | undefined, aa: readonly [number, number, number, number] | undefined,
  bx: number, by: number, bz: number, cb: readonly [number, number, number] | undefined, ab: readonly [number, number, number, number] | undefined,
  cx: number, cy: number, cz: number, cc: readonly [number, number, number] | undefined, ac: readonly [number, number, number, number] | undefined,
): void {
  const ux = bx - ax, uy = by - ay, uz = bz - az
  const vx = cx - ax, vy = cy - ay, vz = cz - az
  const nx = uy * vz - uz * vy
  const ny = uz * vx - ux * vz
  const nz = ux * vy - uy * vx
  pushVertex(pos, nor, col, aux, ax, ay, az, nx, ny, nz, ca, aa)
  pushVertex(pos, nor, col, aux, bx, by, bz, nx, ny, nz, cb, ab)
  pushVertex(pos, nor, col, aux, cx, cy, cz, nx, ny, nz, cc, ac)
}

/** Build a recessed molten mineral ember dome nestled inside each hydrothermal chimney mouth. */
function buildEmberBaseGeometry(): T.BufferGeometry {
  const pos: number[] = []
  const col: number[] = []
  const segs = 12
  const innerCol: readonly [number, number, number] = [1.0, 0.88, 0.42]
  const midCol: readonly [number, number, number] = [1.0, 0.42, 0.08]
  const rimCol: readonly [number, number, number] = [0.42, 0.08, 0.02]

  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2
    const a1 = ((i + 1) / segs) * Math.PI * 2
    const c0 = Math.cos(a0), s0 = Math.sin(a0)
    const c1 = Math.cos(a1), s1 = Math.sin(a1)
    // Inner glowing ember cap doming warmly to the chimney rim
    pos.push(0, 0.24, 0, c1 * 0.62, 0.12, s1 * 0.62, c0 * 0.62, 0.12, s0 * 0.62)
    col.push(...innerCol, ...midCol, ...midCol)
    // Outer crust ring dipping into the throat wall
    pos.push(
      c0 * 0.62, 0.12, s0 * 0.62,
      c1 * 0.62, 0.12, s1 * 0.62,
      c1 * 1.04, -0.04, s1 * 1.04,
    )
    col.push(...midCol, ...midCol, ...rimCol)
    pos.push(
      c0 * 0.62, 0.12, s0 * 0.62,
      c1 * 1.04, -0.04, s1 * 1.04,
      c0 * 1.04, -0.04, s0 * 1.04,
    )
    col.push(...midCol, ...rimCol, ...rimCol)
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.BufferAttribute(new Float32Array(pos), 3))
  g.setAttribute('color', new T.BufferAttribute(new Float32Array(col), 3))
  return g
}

/**
 * Build a procedural giant hydrothermal Riftia tube worm:
 * segmented ivory-mineral chitin stalk (y = 0..0.76) topped by a vivid crimson-coral
 * feathered gill crown (y = 0.72..1.0).
 */
function buildTubeWormBaseGeometry(): T.BufferGeometry {
  const pos: number[] = []
  const nor: number[] = []
  const col: number[] = []
  const part: number[] = []

  const sides = 6
  const rings = 5
  const radii = [0.068, 0.058, 0.064, 0.072, 0.082]
  const ys = [0.0, 0.2, 0.42, 0.62, 0.76]
  const bends = [0.0, 0.025, 0.055, 0.04, 0.015]
  const tubeCols: readonly [number, number, number][] = [
    [0.34, 0.30, 0.25],
    [0.58, 0.53, 0.45],
    [0.72, 0.67, 0.58],
    [0.64, 0.58, 0.48],
    [0.80, 0.74, 0.64],
  ]

  // Chitin stalk rings
  for (let r = 0; r < rings - 1; r++) {
    const y0 = ys[r], y1 = ys[r + 1]
    const r0 = radii[r], r1 = radii[r + 1]
    const b0 = bends[r], b1 = bends[r + 1]
    const c0 = tubeCols[r], c1 = tubeCols[r + 1]
    for (let s = 0; s < sides; s++) {
      const a0 = (s / sides) * Math.PI * 2
      const a1 = ((s + 1) / sides) * Math.PI * 2
      const ca0 = Math.cos(a0), sa0 = Math.sin(a0)
      const ca1 = Math.cos(a1), sa1 = Math.sin(a1)
      const p00: readonly [number, number, number] = [ca0 * r0 + b0, y0, sa0 * r0]
      const p10: readonly [number, number, number] = [ca1 * r0 + b0, y0, sa1 * r0]
      const p01: readonly [number, number, number] = [ca0 * r1 + b1, y1, sa0 * r1]
      const p11: readonly [number, number, number] = [ca1 * r1 + b1, y1, sa1 * r1]
      const m0: readonly [number, number, number, number] = [y0, 0, s, 0]
      const m1: readonly [number, number, number, number] = [y1, 0, s, 0]
      pushTri(pos, nor, col, part, p00[0], p00[1], p00[2], c0, m0, p10[0], p10[1], p10[2], c0, m0, p11[0], p11[1], p11[2], c1, m1)
      pushTri(pos, nor, col, part, p00[0], p00[1], p00[2], c0, m0, p11[0], p11[1], p11[2], c1, m1, p01[0], p01[1], p01[2], c1, m1)
    }
  }

  // Vivid crimson-scarlet & fiery-coral feathered gill plume crown (6 double-sided fluted fronds + glowing apex)
  const fronds = 6
  const baseCol: readonly [number, number, number] = [0.82, 0.10, 0.12]
  const tipCol: readonly [number, number, number] = [1.0, 0.34, 0.22]
  const coreCol: readonly [number, number, number] = [1.0, 0.22, 0.16]
  const bTop = bends[rings - 1]
  for (let f = 0; f < fronds; f++) {
    const ang = (f / fronds) * Math.PI * 2
    const ca = Math.cos(ang), sa = Math.sin(ang)
    const px = -sa, pz = ca
    const rootX = bTop + ca * 0.045, rootY = 0.74, rootZ = sa * 0.045
    const midX = bTop + ca * 0.145, midY = 0.89, midZ = sa * 0.145
    const tipX = bTop + ca * 0.105, tipY = 1.02, tipZ = sa * 0.105
    const halfW = 0.052
    const mRoot: readonly [number, number, number, number] = [0.74, 0.45, f * 1.1, 0.3]
    const mMid: readonly [number, number, number, number] = [0.89, 0.88, f * 1.1, 0.8]
    const mTip: readonly [number, number, number, number] = [1.0, 1.0, f * 1.1, 1.0]
    // Front face
    pushTri(
      pos, nor, col, part,
      rootX - px * 0.025, rootY, rootZ - pz * 0.025, baseCol, mRoot,
      rootX + px * 0.025, rootY, rootZ + pz * 0.025, baseCol, mRoot,
      midX + px * halfW, midY, midZ + pz * halfW, coreCol, mMid,
    )
    pushTri(
      pos, nor, col, part,
      rootX - px * 0.025, rootY, rootZ - pz * 0.025, baseCol, mRoot,
      midX + px * halfW, midY, midZ + pz * halfW, coreCol, mMid,
      midX - px * halfW, midY, midZ - pz * halfW, coreCol, mMid,
    )
    pushTri(
      pos, nor, col, part,
      midX - px * halfW, midY, midZ - pz * halfW, coreCol, mMid,
      midX + px * halfW, midY, midZ + pz * halfW, coreCol, mMid,
      tipX, tipY, tipZ, tipCol, mTip,
    )
  }

  // Central inner gill cone so looking down into the plume always reads rich crimson
  for (let f = 0; f < fronds; f++) {
    const a0 = (f / fronds) * Math.PI * 2
    const a1 = ((f + 1) / fronds) * Math.PI * 2
    const mBase: readonly [number, number, number, number] = [0.75, 0.65, f, 0.2]
    const mTop: readonly [number, number, number, number] = [0.98, 1.0, f, 0.9]
    pushTri(
      pos, nor, col, part,
      bTop + Math.cos(a0) * 0.065, 0.75, Math.sin(a0) * 0.065, baseCol, mBase,
      bTop + Math.cos(a1) * 0.065, 0.75, Math.sin(a1) * 0.065, baseCol, mBase,
      bTop, 0.98, 0, tipCol, mTop,
    )
  }

  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.BufferAttribute(new Float32Array(pos), 3))
  g.setAttribute('normal', new T.BufferAttribute(new Float32Array(nor), 3))
  g.setAttribute('color', new T.BufferAttribute(new Float32Array(col), 3))
  g.setAttribute('aWormPart', new T.BufferAttribute(new Float32Array(part), 4))
  return g
}

/**
 * Build a procedural bioluminescent hydrothermal vent shrimp / lantern-minnow (+Z forward):
 * tapered rostrum, arched carapace, swept pectoral fins, and flared forked tail fan.
 * `aCritSurf` packs (tailFlex 0..1, glowMask 0..1, bodyShade 0..1, finMask 0..1) so we stay at 6 buffers.
 */
function buildVentCreatureBaseGeometry(): T.BufferGeometry {
  const pos: number[] = []
  const nor: number[] = []
  const surf: number[] = []

  // Profile along +Z (nose = +0.46, tail tip = -0.52): [z, halfW, halfH, yOff, tailFlex, glow, shade]
  const stations: readonly [number, number, number, number, number, number, number][] = [
    [0.46, 0.012, 0.014, 0.01, 0.0, 0.95, 1.05], // glowing rostrum / eyes
    [0.24, 0.095, 0.088, 0.035, 0.08, 0.65, 1.0], // broad arched cephalothorax
    [0.0, 0.082, 0.078, 0.025, 0.25, 0.55, 0.92], // mid body with photophore ridge
    [-0.24, 0.044, 0.046, -0.005, 0.62, 0.40, 0.82], // tapered abdomen
    [-0.42, 0.018, 0.022, -0.015, 0.90, 0.55, 0.78], // tail peduncle
  ]

  // 4-sided diamond cross-section per station (top, right, bottom, left) -> crisp organic silhouette
  const ringPt = (st: readonly [number, number, number, number, number, number, number], k: number): [number, number, number, number, number, number, number] => {
    const [z, hw, hh, yo, tf, gl, sh] = st
    if (k === 0) return [0, yo + hh, z, tf, gl * 0.75, sh * 1.12, 0] // dorsal ridge
    if (k === 1) return [hw, yo, z, tf, gl, sh, 0] // right photophore flank
    if (k === 2) return [0, yo - hh * 0.85, z, tf, gl * 0.2, sh * 0.68, 0] // ventral belly
    return [-hw, yo, z, tf, gl, sh, 0] // left photophore flank
  }

  for (let i = 0; i < stations.length - 1; i++) {
    const s0 = stations[i], s1 = stations[i + 1]
    for (let k = 0; k < 4; k++) {
      const kn = (k + 1) & 3
      const a = ringPt(s0, k), b = ringPt(s0, kn)
      const c = ringPt(s1, k), d = ringPt(s1, kn)
      const ma: readonly [number, number, number, number] = [a[3], a[4], a[5], 0]
      const mb: readonly [number, number, number, number] = [b[3], b[4], b[5], 0]
      const mc: readonly [number, number, number, number] = [c[3], c[4], c[5], 0]
      const md: readonly [number, number, number, number] = [d[3], d[4], d[5], 0]
      pushTri(pos, nor, null, surf, a[0], a[1], a[2], undefined, ma, b[0], b[1], b[2], undefined, mb, d[0], d[1], d[2], undefined, md)
      pushTri(pos, nor, null, surf, a[0], a[1], a[2], undefined, ma, d[0], d[1], d[2], undefined, md, c[0], c[1], c[2], undefined, mc)
    }
  }

  // Swept translucent-glowing pectoral fins on left & right flanks
  for (const side of [-1, 1] as const) {
    const rootF: readonly [number, number, number] = [side * 0.08, 0.01, 0.18]
    const rootB: readonly [number, number, number] = [side * 0.06, -0.01, -0.04]
    const tip: readonly [number, number, number] = [side * 0.24, -0.025, -0.10]
    const mR: readonly [number, number, number, number] = [0.18, 0.35, 0.9, 0.3]
    const mT: readonly [number, number, number, number] = [0.35, 0.85, 1.1, 1.0]
    if (side > 0) {
      pushTri(pos, nor, null, surf, rootF[0], rootF[1], rootF[2], undefined, mR, tip[0], tip[1], tip[2], undefined, mT, rootB[0], rootB[1], rootB[2], undefined, mR)
    } else {
      pushTri(pos, nor, null, surf, rootF[0], rootF[1], rootF[2], undefined, mR, rootB[0], rootB[1], rootB[2], undefined, mR, tip[0], tip[1], tip[2], undefined, mT)
    }
  }

  // Dorsal fin crest
  pushTri(
    pos, nor, null, surf,
    0, 0.11, 0.16, undefined, [0.15, 0.45, 0.95, 0.3],
    0, 0.08, -0.14, undefined, [0.55, 0.65, 0.95, 0.6],
    0, 0.20, -0.10, undefined, [0.48, 0.95, 1.12, 1.0],
  )

  // Flared forked caudal tail fan (upper & lower lobes)
  const ped: readonly [number, number, number] = [0, -0.015, -0.40]
  const mPed: readonly [number, number, number, number] = [0.85, 0.55, 0.88, 0.4]
  const mFan: readonly [number, number, number, number] = [1.0, 0.95, 1.15, 1.0]
  pushTri(pos, nor, null, surf, ped[0], ped[1], ped[2], undefined, mPed, 0, 0.13, -0.60, undefined, mFan, 0, 0.01, -0.50, undefined, mFan)
  pushTri(pos, nor, null, surf, ped[0], ped[1], ped[2], undefined, mPed, 0, -0.02, -0.50, undefined, mFan, 0, -0.14, -0.58, undefined, mFan)

  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.BufferAttribute(new Float32Array(pos), 3))
  g.setAttribute('normal', new T.BufferAttribute(new Float32Array(nor), 3))
  g.setAttribute('aCritSurf', new T.BufferAttribute(new Float32Array(surf), 4))
  return g
}

export class VentFauna {
  readonly emberMesh: T.Mesh
  readonly bubbleMesh: T.Mesh
  readonly wormMesh: T.Mesh
  readonly creatureMesh: T.Mesh

  private readonly emberOrigin: T.InstancedBufferAttribute
  private readonly emberPhase: T.InstancedBufferAttribute
  private readonly bubbleOrigin: T.InstancedBufferAttribute
  private readonly bubbleParam: T.InstancedBufferAttribute
  private readonly wormOrigin: T.InstancedBufferAttribute
  private readonly wormPose: T.InstancedBufferAttribute
  private readonly critCenter: T.InstancedBufferAttribute
  private readonly critOrbit: T.InstancedBufferAttribute
  private readonly critTint: T.InstancedBufferAttribute

  private readonly emberGeom: T.InstancedBufferGeometry
  private readonly bubbleGeom: T.InstancedBufferGeometry
  private readonly wormGeom: T.InstancedBufferGeometry
  private readonly creatureGeom: T.InstancedBufferGeometry

  private readonly emberMat: T.MeshBasicNodeMaterial
  private readonly bubbleMat: T.MeshBasicNodeMaterial
  private readonly wormMat: T.MeshStandardNodeMaterial
  private readonly creatureMat: T.MeshStandardNodeMaterial

  private readonly unskip: (() => void)[] = []
  private lastSites?: readonly ThermalVent[]
  private lastEnabled = false
  private lastSea = NaN
  private lastEye = new T.Vector3(Infinity, Infinity, Infinity)
  private lastCounts: VentEcosystemCounts = { vents: 0, embers: 0, bubbles: 0, worms: 0, creatures: 0 }

  constructor(scene: T.Scene) {
    const isMobile = resolvedQualityProfile() === 'mobile'

    // ---- 1. Glowing throat embers (`vent-embers`, 4 vertex buffers) ----
    const emberBase = buildEmberBaseGeometry()
    this.emberGeom = new T.InstancedBufferGeometry()
    this.emberGeom.setAttribute('position', emberBase.getAttribute('position'))
    this.emberGeom.setAttribute('color', emberBase.getAttribute('color'))
    this.emberOrigin = new T.InstancedBufferAttribute(new Float32Array(MAX_EMBERS * 4), 4)
    this.emberPhase = new T.InstancedBufferAttribute(new Float32Array(MAX_EMBERS * 2), 2)
    this.emberGeom.setAttribute('aEmberOrigin', this.emberOrigin)
    this.emberGeom.setAttribute('aEmberPhase', this.emberPhase)
    this.emberGeom.instanceCount = 0

    this.emberMat = new T.MeshBasicNodeMaterial({ vertexColors: false, side: T.DoubleSide })
    this.emberMat.name = 'vent-embers'
    this.emberMat.userData.leanFog = 'underwater'
    const eOrig = attribute('aEmberOrigin', 'vec4')
    const ePh = attribute('aEmberPhase', 'vec2')
    const ePulse = float(0.76)
      .add(sin(time.mul(2.1).add(ePh.x)).mul(0.24))
      .add(sin(time.mul(5.3).add(ePh.x.mul(2.7))).mul(0.12))
    const eScale = eOrig.w.mul(float(0.95).add(ePulse.mul(0.08)))
    this.emberMat.positionNode = vec3(eOrig.x, eOrig.y, eOrig.z).add(positionLocal.mul(eScale))
    this.emberMat.colorNode = attribute('color', 'vec3').mul(ePulse.mul(ePh.y).mul(3.4)).toVarying('vEmberCol')
    applyCurve(this.emberMat)

    this.emberMesh = new T.Mesh(this.emberGeom, this.emberMat)
    this.emberMesh.name = 'vent-embers'
    this.emberMesh.frustumCulled = false
    this.emberMesh.castShadow = false
    this.emberMesh.receiveShadow = false
    this.emberMesh.visible = false
    scene.add(this.emberMesh)
    this.unskip.push(registerPrePassSkip(scene, this.emberMesh))

    // ---- 2. Rising procedural bubble plumes (`vent-bubbles`, 4 vertex buffers) ----
    const bubbleBase = new T.IcosahedronGeometry(1, 1)
    bubbleBase.deleteAttribute('uv')
    this.bubbleGeom = new T.InstancedBufferGeometry()
    this.bubbleGeom.setAttribute('position', bubbleBase.getAttribute('position'))
    this.bubbleGeom.setAttribute('normal', bubbleBase.getAttribute('normal'))
    if (bubbleBase.index) this.bubbleGeom.setIndex(bubbleBase.index)
    this.bubbleOrigin = new T.InstancedBufferAttribute(new Float32Array(MAX_BUBBLES * 4), 4)
    this.bubbleParam = new T.InstancedBufferAttribute(new Float32Array(MAX_BUBBLES * 4), 4)
    this.bubbleGeom.setAttribute('aBubbleOrigin', this.bubbleOrigin)
    this.bubbleGeom.setAttribute('aBubbleParam', this.bubbleParam)
    this.bubbleGeom.instanceCount = 0

    this.bubbleMat = new T.MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      side: T.FrontSide,
    })
    this.bubbleMat.name = 'vent-bubbles'
    this.bubbleMat.userData.leanFog = 'underwater'
    const bOrig = attribute('aBubbleOrigin', 'vec4') // x, y, z, riseHeight
    const bParam = attribute('aBubbleParam', 'vec4') // phase, speed, radius, wobbleAmp
    const bLife = fract(time.mul(bParam.y).add(bParam.x)).toVar()
    const bAscent = bLife.mul(bOrig.w)
    const bSwirlA = bLife.mul(8.5).add(bParam.x.mul(6.28318))
    const bSpread = float(0.28).add(bLife.mul(0.95))
    const bOffX = sin(bSwirlA).mul(bParam.w).mul(bSpread)
    const bOffZ = cos(bSwirlA.mul(0.84).add(bParam.x.mul(3.1))).mul(bParam.w).mul(bSpread)
    // Grow gently as hydrostatic pressure falls, then pop cleanly at top of column.
    const bGrow = float(0.58).add(smoothstep(float(0.0), float(0.65), bLife).mul(0.72))
    const bFadeIn = smoothstep(float(0.0), float(0.07), bLife)
    const bFadeOut = float(1.0).sub(smoothstep(float(0.88), float(1.0), bLife))
    const bRad = bParam.z.mul(bGrow).mul(bFadeIn).mul(bFadeOut)
    // Realistic oblate-bubble squish oscillation.
    const bSquish = sin(time.mul(9.5).add(bParam.x.mul(17.0))).mul(0.11)
    const bLocal = vec3(
      positionLocal.x.mul(float(1.08).add(bSquish)),
      positionLocal.y.mul(float(0.86).sub(bSquish)),
      positionLocal.z.mul(float(1.08).add(bSquish)),
    ).mul(bRad)
    const bWorldCenter = vec3(bOrig.x.add(bOffX), bOrig.y.add(bAscent), bOrig.z.add(bOffZ))
    const bWorldPos = bWorldCenter.add(bLocal)
    this.bubbleMat.positionNode = bWorldPos
    const bViewDirV = normalize(cameraPosition.sub(bWorldPos)).toVarying('vBubbleView')
    const bNormV = normalize(attribute('normal', 'vec3')).toVarying('vBubbleNorm')
    const bLifeV = bLife.toVarying('vBubbleLife')
    const bN = normalize(bNormV)
    const bV = normalize(bViewDirV)
    const bNdotV = clamp(dot(bN, bV).abs(), float(0.0), float(1.0))
    const bFresnel = pow(float(1.0).sub(bNdotV), float(1.85))
    const bLightDir = normalize(vec3(0.28, 0.92, 0.25))
    const bHalf = normalize(bLightDir.add(bV))
    const bSpec = pow(max(dot(bN, bHalf), float(0.0)), float(26.0))
    // Warm hydrothermal orange under-glow near the chimney throat blending to pearlescent aqua above.
    const bThroatWarm = float(1.0).sub(smoothstep(float(0.0), float(0.42), bLifeV))
    const bRimTint = mix(vec3(0.74, 0.96, 1.0), vec3(1.0, 0.68, 0.34), bThroatWarm.mul(0.82))
    const bCol = bRimTint.mul(float(0.75).add(bFresnel.mul(1.45))).add(vec3(1.0, 0.99, 0.96).mul(bSpec.mul(1.85)))
    const bAlpha = clamp(float(0.24).add(bFresnel.mul(0.62)).add(bSpec.mul(0.48)), float(0.0), float(0.92))
      .mul(smoothstep(float(0.0), float(0.06), bLifeV))
      .mul(float(1.0).sub(smoothstep(float(0.86), float(1.0), bLifeV)))
    this.bubbleMat.colorNode = bCol
    this.bubbleMat.opacityNode = bAlpha
    applyCurve(this.bubbleMat)

    this.bubbleMesh = new T.Mesh(this.bubbleGeom, this.bubbleMat)
    this.bubbleMesh.name = 'vent-bubbles'
    this.bubbleMesh.frustumCulled = false
    this.bubbleMesh.castShadow = false
    this.bubbleMesh.receiveShadow = false
    this.bubbleMesh.renderOrder = 2
    this.bubbleMesh.visible = false
    scene.add(this.bubbleMesh)
    this.unskip.push(registerPrePassSkip(scene, this.bubbleMesh))

    // ---- 3. Giant hydrothermal tube-worm clusters (`vent-tubeworms`, 6 vertex buffers) ----
    const wormBase = buildTubeWormBaseGeometry()
    this.wormGeom = new T.InstancedBufferGeometry()
    this.wormGeom.setAttribute('position', wormBase.getAttribute('position'))
    this.wormGeom.setAttribute('normal', wormBase.getAttribute('normal'))
    this.wormGeom.setAttribute('color', wormBase.getAttribute('color'))
    this.wormGeom.setAttribute('aWormPart', wormBase.getAttribute('aWormPart'))
    this.wormOrigin = new T.InstancedBufferAttribute(new Float32Array(MAX_WORMS * 4), 4)
    this.wormPose = new T.InstancedBufferAttribute(new Float32Array(MAX_WORMS * 4), 4)
    this.wormGeom.setAttribute('aWormOrigin', this.wormOrigin)
    this.wormGeom.setAttribute('aWormPose', this.wormPose)
    this.wormGeom.instanceCount = 0

    this.wormMat = new T.MeshStandardNodeMaterial({
      vertexColors: false,
      roughness: 0.52,
      metalness: 0.04,
      side: T.DoubleSide,
    })
    this.wormMat.name = 'vent-tubeworms'
    this.wormMat.userData.leanFog = 'underwater'
    const wOrig = attribute('aWormOrigin', 'vec4') // x, y, z, height
    const wPose = attribute('aWormPose', 'vec4') // yaw, leanX, leanZ, phase
    const wPart = attribute('aWormPart', 'vec4') // heightNorm, isPlume, strandPhase, radial
    const wCy = cos(wPose.x).toVar()
    const wSy = sin(wPose.x).toVar()
    const wH = wOrig.w
    const wGirth = float(0.62).add(wH.mul(0.32))
    const wLx = positionLocal.x.mul(wGirth)
    const wLy = positionLocal.y.mul(wH)
    const wLz = positionLocal.z.mul(wGirth)
    const wRx = wLx.mul(wCy).sub(wLz.mul(wSy))
    const wRz = wLx.mul(wSy).add(wLz.mul(wCy))
    const wBend = wPart.x.mul(wPart.x)
    const wSway = sin(time.mul(1.85).add(wPose.w).add(wPart.z.mul(0.35))).mul(0.16)
    const wSwayZ = cos(time.mul(1.42).add(wPose.w.mul(1.3)).add(wPart.z.mul(0.25))).mul(0.11)
    const wShiver = sin(time.mul(5.2).add(wPose.w.mul(2.1)).add(wPart.z)).mul(wPart.y).mul(0.025)
    const wDx = wPose.y.add(wSway).mul(wBend).mul(wH).add(wShiver)
    const wDz = wPose.z.add(wSwayZ).mul(wBend).mul(wH)
    this.wormMat.positionNode = vec3(wOrig.x.add(wRx).add(wDx), wOrig.y.add(wLy), wOrig.z.add(wRz).add(wDz))
    const wNAttr = attribute('normal', 'vec3')
    const wWorldN = normalize(vec3(wNAttr.x.mul(wCy).sub(wNAttr.z.mul(wSy)), wNAttr.y, wNAttr.x.mul(wSy).add(wNAttr.z.mul(wCy))))
    this.wormMat.normalNode = normalize(cameraViewMatrix.mul(vec4(wWorldN, 0)).xyz.toVarying('vWormNorm'))
    const wColV = attribute('color', 'vec3').toVarying('vWormCol')
    const wGlowV = wPart.y.mul(float(0.72).add(sin(time.mul(2.3).add(wPose.w)).mul(0.24))).toVarying('vWormGlow')
    this.wormMat.colorNode = wColV
    // Vivid glowing crimson gill crown + faint abyssal parchment rim sheen so stalks read against dark chimneys.
    this.wormMat.emissiveNode = wColV.mul(vec3(1.35, 0.58, 0.44)).mul(wGlowV.mul(1.45)).add(wColV.mul(0.10))
    applyCurve(this.wormMat)

    this.wormMesh = new T.Mesh(this.wormGeom, this.wormMat)
    this.wormMesh.name = 'vent-tubeworms'
    this.wormMesh.frustumCulled = false
    this.wormMesh.castShadow = false
    this.wormMesh.receiveShadow = !isMobile
    this.wormMesh.visible = false
    scene.add(this.wormMesh)
    this.unskip.push(registerPrePassSkip(scene, this.wormMesh))

    // ---- 4. Orbiting vent shrimp / hydrothermal lantern-minnows (`vent-creatures`, 6 vertex buffers) ----
    const critBase = buildVentCreatureBaseGeometry()
    this.creatureGeom = new T.InstancedBufferGeometry()
    this.creatureGeom.setAttribute('position', critBase.getAttribute('position'))
    this.creatureGeom.setAttribute('normal', critBase.getAttribute('normal'))
    this.creatureGeom.setAttribute('aCritSurf', critBase.getAttribute('aCritSurf'))
    this.critCenter = new T.InstancedBufferAttribute(new Float32Array(MAX_CREATURES * 4), 4)
    this.critOrbit = new T.InstancedBufferAttribute(new Float32Array(MAX_CREATURES * 4), 4)
    this.critTint = new T.InstancedBufferAttribute(new Float32Array(MAX_CREATURES * 4), 4)
    this.creatureGeom.setAttribute('aCritCenter', this.critCenter)
    this.creatureGeom.setAttribute('aCritOrbit', this.critOrbit)
    this.creatureGeom.setAttribute('aCritTint', this.critTint)
    this.creatureGeom.instanceCount = 0

    this.creatureMat = new T.MeshStandardNodeMaterial({
      vertexColors: false,
      roughness: 0.28,
      metalness: 0.14,
      side: T.DoubleSide,
    })
    this.creatureMat.name = 'vent-creatures'
    this.creatureMat.userData.leanFog = 'underwater'
    const cCenter = attribute('aCritCenter', 'vec4') // cx, cy, cz, scale
    const cOrbit = attribute('aCritOrbit', 'vec4') // radius, speed, phase, bobAmp
    const cTint = attribute('aCritTint', 'vec4') // r, g, b, figureEightWeight (0..1)
    const cSurf = attribute('aCritSurf', 'vec4') // tailFlex, glowMask, bodyShade, finMask

    // Smooth figure-8 / elliptical orbital path around each hydrothermal vent chimney cluster.
    const cTheta = cOrbit.z.add(time.mul(cOrbit.y)).toVar()
    const cSp = cOrbit.y
    const cRad = cOrbit.x
    const cFig = cTint.w
    const cCos1 = cos(cTheta).toVar()
    const cSin1 = sin(cTheta).toVar()
    const cCos2 = cos(cTheta.mul(2.0)).toVar()
    const cSin2 = sin(cTheta.mul(2.0)).toVar()
    const cPx = cCos1.mul(cRad)
    const cPz = mix(cSin1.mul(cRad).mul(0.82), cSin2.mul(cRad).mul(0.56), cFig)
    const cPy = sin(cTheta.mul(1.5).add(cOrbit.z.mul(2.3))).mul(cOrbit.w)
    const cDx = cSin1.negate().mul(cRad).mul(cSp)
    const cDz = mix(cCos1.mul(cRad).mul(0.82), cCos2.mul(cRad).mul(1.12), cFig).mul(cSp)
    const cDy = cos(cTheta.mul(1.5).add(cOrbit.z.mul(2.3))).mul(cOrbit.w).mul(cSp.mul(1.5))

    const cFwd = normalize(vec3(cDx, cDy, cDz)).toVar()
    const cRight = normalize(vec3(cFwd.z, float(0.0), cFwd.x.negate())).toVar()
    const cUp = cross(cFwd, cRight).toVar()

    // Agile tail-flick undulation & subtle pectoral fin flutter.
    const cBeat = time.mul(cOrbit.y.abs().mul(11.0).add(7.5)).add(cOrbit.z.mul(6.0))
    const cWag = sin(cBeat.sub(cSurf.x.mul(5.4))).mul(cSurf.x.add(0.04)).mul(0.11)
    const cFlutter = sin(cBeat.mul(1.4)).mul(cSurf.w).mul(0.022)
    const cLx = positionLocal.x.add(cWag).mul(cCenter.w)
    const cLy = positionLocal.y.add(cFlutter).mul(cCenter.w)
    const cLz = positionLocal.z.mul(cCenter.w)
    const cWorldPos = vec3(cCenter.x.add(cPx), cCenter.y.add(cPy), cCenter.z.add(cPz))
      .add(cRight.mul(cLx))
      .add(cUp.mul(cLy))
      .add(cFwd.mul(cLz))
    this.creatureMat.positionNode = cWorldPos

    const cNAttr = attribute('normal', 'vec3')
    const cWorldN = normalize(cRight.mul(cNAttr.x).add(cUp.mul(cNAttr.y)).add(cFwd.mul(cNAttr.z)))
    this.creatureMat.normalNode = normalize(cameraViewMatrix.mul(vec4(cWorldN, 0)).xyz.toVarying('vCritNorm'))
    const cBaseCol = vec3(cTint.x, cTint.y, cTint.z).mul(cSurf.z).toVarying('vCritCol')
    const cShimmer = float(0.75).add(sin(time.mul(3.4).add(cOrbit.z.mul(4.1))).mul(0.25))
    const cGlowV = cSurf.y.mul(cShimmer).toVarying('vCritGlow')
    this.creatureMat.colorNode = cBaseCol
    this.creatureMat.emissiveNode = cBaseCol.mul(cGlowV.mul(1.85))
    applyCurve(this.creatureMat)

    this.creatureMesh = new T.Mesh(this.creatureGeom, this.creatureMat)
    this.creatureMesh.name = 'vent-creatures'
    this.creatureMesh.frustumCulled = false
    this.creatureMesh.castShadow = false
    this.creatureMesh.receiveShadow = !isMobile
    this.creatureMesh.visible = false
    scene.add(this.creatureMesh)
    this.unskip.push(registerPrePassSkip(scene, this.creatureMesh))
  }

  get counts(): VentEcosystemCounts {
    return this.lastCounts
  }

  update(sites: readonly ThermalVent[], eye: { x: number; y: number; z: number }, sampler: HeightSampler, sea: number, enabled: boolean): void {
    const active = enabled && Number.isFinite(sea) && sites.length > 0 && eye.y < sea + 30
    if (sites === this.lastSites && active === this.lastEnabled && sea === this.lastSea) {
      if (!active) return
      const edx = eye.x - this.lastEye.x
      const edz = eye.z - this.lastEye.z
      if (edx * edx + edz * edz < 9) return
    }
    this.lastSites = sites
    this.lastEnabled = active
    this.lastSea = sea
    this.lastEye.set(eye.x, eye.y, eye.z)

    if (!active) {
      this.emberMesh.visible = false
      this.bubbleMesh.visible = false
      this.wormMesh.visible = false
      this.creatureMesh.visible = false
      this.lastCounts = { vents: 0, embers: 0, bubbles: 0, worms: 0, creatures: 0 }
      return
    }

    const isMobile = resolvedQualityProfile() === 'mobile'
    const layout = buildVentEcosystemLayout(sites, eye, sampler, sea, isMobile)

    // Upload embers
    const eOrigArr = this.emberOrigin.array as Float32Array
    const ePhArr = this.emberPhase.array as Float32Array
    const eCount = Math.min(MAX_EMBERS, layout.embers.length)
    for (let i = 0; i < eCount; i++) {
      const m = layout.embers[i]
      const i4 = i * 4
      eOrigArr[i4] = m.x
      eOrigArr[i4 + 1] = m.y + 0.02
      eOrigArr[i4 + 2] = m.z
      eOrigArr[i4 + 3] = m.radius * 1.04
      const i2 = i * 2
      ePhArr[i2] = (i * 1.6180339) % (Math.PI * 2)
      ePhArr[i2 + 1] = m.primary ? 1.15 : 0.85
    }
    this.emberGeom.instanceCount = eCount
    this.emberMesh.visible = eCount > 0
    if (eCount > 0) {
      this.emberOrigin.clearUpdateRanges(); this.emberOrigin.addUpdateRange(0, eCount * 4); this.emberOrigin.needsUpdate = true
      this.emberPhase.clearUpdateRanges(); this.emberPhase.addUpdateRange(0, eCount * 2); this.emberPhase.needsUpdate = true
    }

    // Upload bubbles
    const bOrigArr = this.bubbleOrigin.array as Float32Array
    const bParamArr = this.bubbleParam.array as Float32Array
    const bCount = Math.min(MAX_BUBBLES, layout.bubbles.length)
    for (let i = 0; i < bCount; i++) {
      const b = layout.bubbles[i]
      const i4 = i * 4
      bOrigArr[i4] = b.x
      bOrigArr[i4 + 1] = b.y
      bOrigArr[i4 + 2] = b.z
      bOrigArr[i4 + 3] = b.riseHeight
      const r0 = unit(hash2(i, 11, 69401))
      const r1 = unit(hash2(i, 17, 69401))
      const r2 = unit(hash2(i, 23, 69401))
      bParamArr[i4] = r0
      bParamArr[i4 + 1] = (0.14 + 0.14 * r1) * (6.0 / Math.max(2.2, b.riseHeight))
      bParamArr[i4 + 2] = b.radius
      bParamArr[i4 + 3] = 0.22 + 0.36 * r2
    }
    this.bubbleGeom.instanceCount = bCount
    this.bubbleMesh.visible = bCount > 0
    if (bCount > 0) {
      this.bubbleOrigin.clearUpdateRanges(); this.bubbleOrigin.addUpdateRange(0, bCount * 4); this.bubbleOrigin.needsUpdate = true
      this.bubbleParam.clearUpdateRanges(); this.bubbleParam.addUpdateRange(0, bCount * 4); this.bubbleParam.needsUpdate = true
    }

    // Upload giant tube worms
    const wOrigArr = this.wormOrigin.array as Float32Array
    const wPoseArr = this.wormPose.array as Float32Array
    const wCount = Math.min(MAX_WORMS, layout.worms.length)
    for (let i = 0; i < wCount; i++) {
      const w = layout.worms[i]
      const i4 = i * 4
      wOrigArr[i4] = w.x
      wOrigArr[i4 + 1] = w.y
      wOrigArr[i4 + 2] = w.z
      wOrigArr[i4 + 3] = w.height
      const r0 = unit(hash2(i, 31, 69402))
      const r1 = unit(hash2(i, 37, 69402))
      const r2 = unit(hash2(i, 41, 69402))
      const r3 = unit(hash2(i, 43, 69402))
      wPoseArr[i4] = r0 * Math.PI * 2
      wPoseArr[i4 + 1] = (r1 - 0.5) * 0.28
      wPoseArr[i4 + 2] = (r2 - 0.5) * 0.28
      wPoseArr[i4 + 3] = r3 * Math.PI * 2
    }
    this.wormGeom.instanceCount = wCount
    this.wormMesh.visible = wCount > 0
    if (wCount > 0) {
      this.wormOrigin.clearUpdateRanges(); this.wormOrigin.addUpdateRange(0, wCount * 4); this.wormOrigin.needsUpdate = true
      this.wormPose.clearUpdateRanges(); this.wormPose.addUpdateRange(0, wCount * 4); this.wormPose.needsUpdate = true
    }

    // Upload orbiting vent creatures
    const cCentArr = this.critCenter.array as Float32Array
    const cOrbArr = this.critOrbit.array as Float32Array
    const cTintArr = this.critTint.array as Float32Array
    const cCount = Math.min(MAX_CREATURES, layout.creatures.length)
    for (let i = 0; i < cCount; i++) {
      const c = layout.creatures[i]
      const i4 = i * 4
      const r0 = unit(hash2(i, 53, 69403))
      const r1 = unit(hash2(i, 59, 69403))
      const r2 = unit(hash2(i, 61, 69403))
      const r3 = unit(hash2(i, 67, 69403))
      const dir = (i & 1) === 0 ? 1 : -1
      cCentArr[i4] = c.cx
      cCentArr[i4 + 1] = c.cy
      cCentArr[i4 + 2] = c.cz
      cCentArr[i4 + 3] = 0.78 + 0.50 * r0
      cOrbArr[i4] = c.radius
      cOrbArr[i4 + 1] = dir * (0.48 + 0.46 * r1)
      cOrbArr[i4 + 2] = r2 * Math.PI * 2
      cOrbArr[i4 + 3] = c.bobAmp
      // Mix two vivid deep-sea vent species: warm amber-coral Rimicaris shrimp & electric cyan lantern-minnows.
      const warmShrimp = r3 < 0.58
      if (warmShrimp) {
        cTintArr[i4] = 1.0
        cTintArr[i4 + 1] = 0.52 + 0.24 * r0
        cTintArr[i4 + 2] = 0.16 + 0.14 * r1
      } else {
        cTintArr[i4] = 0.34 + 0.22 * r0
        cTintArr[i4 + 1] = 0.86 + 0.14 * r1
        cTintArr[i4 + 2] = 1.0
      }
      // Half weave figure-8 loops across the warm plume, half circle the chimney crown.
      cTintArr[i4 + 3] = (i % 3 === 0) ? 1.0 : 0.0
    }
    this.creatureGeom.instanceCount = cCount
    this.creatureMesh.visible = cCount > 0
    if (cCount > 0) {
      this.critCenter.clearUpdateRanges(); this.critCenter.addUpdateRange(0, cCount * 4); this.critCenter.needsUpdate = true
      this.critOrbit.clearUpdateRanges(); this.critOrbit.addUpdateRange(0, cCount * 4); this.critOrbit.needsUpdate = true
      this.critTint.clearUpdateRanges(); this.critTint.addUpdateRange(0, cCount * 4); this.critTint.needsUpdate = true
    }

    this.lastCounts = {
      vents: Math.ceil(eCount / CHIMNEY_PIPES.length),
      embers: eCount,
      bubbles: bCount,
      worms: wCount,
      creatures: cCount,
    }
  }

  dispose(): void {
    for (const stop of this.unskip) stop()
    this.unskip.length = 0
    for (const m of [this.emberMesh, this.bubbleMesh, this.wormMesh, this.creatureMesh]) {
      m.removeFromParent()
    }
    this.emberGeom.dispose()
    this.bubbleGeom.dispose()
    this.wormGeom.dispose()
    this.creatureGeom.dispose()
    this.emberMat.dispose()
    this.bubbleMat.dispose()
    this.wormMat.dispose()
    this.creatureMat.dispose()
  }
}
