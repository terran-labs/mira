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
import { softenParticle } from '../../fx/softDepth'
import * as T from 'three/webgpu'
import {
  Fn,
  If,
  Loop,
  attribute,
  cameraPosition,
  cameraViewMatrix,
  clamp,
  cos,
  cross,
  dot,
  float,
  fract,
  instanceIndex,
  max,
  mix,
  normalize,
  positionLocal,
  positionPrevious,
  pow,
  renderGroup,
  sin,
  smoothstep,
  time,
  uniform,
  uniformArray,
  vec3,
  vec4,
} from 'three/tsl'
import type { RAPIER } from '../../core/physics'
import { registerPrePassSkip } from '../../core/prePassSkip'
import { resolvedQualityProfile } from '../../core/quality'
import { scenerySpringPhysics } from '../../../shared/previewParams'
import { applyCurve } from '../curve'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { hasMildOcean } from '../water/waterProperties'
import { curveOntoSpring } from './mushroomBendNode'
import { hash2 } from './noise'
import { chainShape, geometryPoints, plantChain, plantChainContact, type ChainShape } from './plantChain'
import type { HeightSampler } from './sampler'
import { SpringFlora } from './springFlora'
import { collectVentMouths, CHIMNEY_PIPES, type ThermalVent, type VentMouth } from './thermalVents'

const INV_U32 = 1 / 4294967296
const MAX_ACTIVE_VENTS_DESKTOP = 12
const MAX_ACTIVE_VENTS_MOBILE = 6
export const VENT_ENTER_DIST_DESKTOP = 150
export const VENT_ENTER_DIST_MOBILE = 95
export const VENT_HYSTERESIS = 12
const VENT_FADE_BAND = 18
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

export interface VentEmberSample extends VentMouth {
  ventSeed: number
  phase: number
  intensity: number
}

export interface VentBubbleSample {
  x: number
  y: number
  z: number
  riseHeight: number
  radius: number
  phase: number
  speed: number
  wobble: number
  ventSeed: number
}

export interface VentWormSample {
  x: number
  y: number
  z: number
  height: number
  yaw: number
  leanX: number
  leanZ: number
  phase: number
  ventSeed: number
}

export interface VentCreatureSample {
  cx: number
  cy: number
  cz: number
  radius: number
  bobAmp: number
  scale: number
  speed: number
  phase: number
  r: number
  g: number
  b: number
  figureEight: number
  ventSeed: number
}

export interface VentEcosystemLayout {
  activeIndices: number[]
  embers: VentEmberSample[]
  bubbles: VentBubbleSample[]
  worms: VentWormSample[]
  creatures: VentCreatureSample[]
}

function unit(bits: number): number {
  return (bits >>> 0) * INV_U32
}

export function ventSeed(site: ThermalVent): number {
  return (Math.round(site.x * 13) * 73856093) ^ (Math.round(site.z * 17) * 19349663) ^ Math.round(site.height * 997)
}

interface SelectedVent {
  site: ThermalVent
  index: number
  wx: number
  wz: number
  sx: number
  sz: number
  effDist: number
}

function selectActiveVents(
  sites: readonly ThermalVent[],
  eye: { x: number; z: number },
  size: number,
  mobile: boolean,
  previouslyActive?: ReadonlySet<number>,
): SelectedVent[] {
  const halfSize = size * 0.5
  const invSize = 1 / size
  const enterDist = mobile ? VENT_ENTER_DIST_MOBILE : VENT_ENTER_DIST_DESKTOP
  const exitDist = enterDist + VENT_HYSTERESIS
  const enterDistSq = enterDist * enterDist
  const exitDistSq = exitDist * exitDist
  const maxVents = mobile ? MAX_ACTIVE_VENTS_MOBILE : MAX_ACTIVE_VENTS_DESKTOP

  const nearby: SelectedVent[] = []
  for (let i = 0; i < sites.length; i++) {
    const site = sites[i]
    let dx = site.x - eye.x
    let dz = site.z - eye.z
    let sx = 0
    let sz = 0
    if (dx > halfSize || dx < -halfSize) {
      sx = -Math.round(dx * invSize)
      dx += size * sx
    }
    if (dz > halfSize || dz < -halfSize) {
      sz = -Math.round(dz * invSize)
      dz += size * sz
    }
    const dSq = dx * dx + dz * dz
    const wasActive = previouslyActive?.has(i) === true
    if (dSq > (wasActive ? exitDistSq : enterDistSq)) continue
    nearby.push({
      site,
      index: i,
      wx: eye.x + dx,
      wz: eye.z + dz,
      sx,
      sz,
      effDist: Math.sqrt(dSq) - (wasActive ? VENT_HYSTERESIS : 0),
    })
  }
  if (nearby.length > maxVents) {
    nearby.sort((a, b) => (a.effDist - b.effDist) || (a.index - b.index))
    nearby.length = maxVents
  }
  // Keep selected vents in canonical site-index order so orbiting never shuffles vent slots (#704).
  nearby.sort((a, b) => a.index - b.index)
  return nearby
}

function buildVentEcosystemFromSelected(
  nearby: readonly SelectedVent[],
  sampler: HeightSampler,
  sea: number,
  mobile: boolean,
): VentEcosystemLayout {
  const activeIndices: number[] = []
  const embers: VentEmberSample[] = []
  const bubbles: VentBubbleSample[] = []
  const worms: VentWormSample[] = []
  const creatures: VentCreatureSample[] = []
  const bubbleTarget = mobile ? BUBBLES_PER_VENT_MOBILE : BUBBLES_PER_VENT_DESKTOP
  const wormTarget = mobile ? WORMS_PER_VENT_MOBILE : WORMS_PER_VENT_DESKTOP
  // Keep the vents and rooted tube worms in cold seas, but omit the warm plume's swimmers.
  const creatureTarget = hasMildOcean(sampler.data, sea) ? (mobile ? CREATURES_PER_VENT_MOBILE : CREATURES_PER_VENT_DESKTOP) : 0

  const mouths: VentMouth[] = []
  for (let ni = 0; ni < nearby.length; ni++) {
    const { site, index, wx, wz } = nearby[ni]
    activeIndices.push(index)
    const seed = ventSeed(site)
    mouths.length = 0
    collectVentMouths(site, wx, wz, sampler, mouths)

    // 1. Throat embers inside every submerged chimney rim (seed-keyed phase, never flat array index).
    for (let mi = 0; mi < mouths.length; mi++) {
      const m = mouths[mi]
      if (m.y >= sea - 0.5) continue
      embers.push({
        ...m,
        ventSeed: seed,
        phase: unit(hash2(mi, 7, seed)) * Math.PI * 2,
        intensity: m.primary ? 1.15 : 0.85,
      })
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
      const bPhase = unit(hash2(bi, 11, seed))
      const bSpeedRand = unit(hash2(bi, 17, seed))
      const bWobbleRand = unit(hash2(bi, 23, seed))
      bubbles.push({
        x: m.x + Math.cos(jitterA) * jitterR,
        y: m.y - 0.05,
        z: m.z + Math.sin(jitterA) * jitterR,
        riseHeight,
        radius: (m.primary ? 0.068 : 0.048) + 0.062 * unit(hash2(bi, 4, seed)),
        phase: bPhase,
        speed: (0.14 + 0.14 * bSpeedRand) * (6.0 / Math.max(2.2, riseHeight)),
        wobble: 0.22 + 0.36 * bWobbleRand,
        ventSeed: seed,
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
      worms.push({
        x: tx,
        y: ty - 0.06,
        z: tz,
        height: h,
        yaw: unit(hash2(wi, 31, seed)) * Math.PI * 2,
        leanX: (unit(hash2(wi, 37, seed)) - 0.5) * 0.28,
        leanZ: (unit(hash2(wi, 41, seed)) - 0.5) * 0.28,
        phase: unit(hash2(wi, 43, seed)) * Math.PI * 2,
        ventSeed: seed,
      })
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
      const r0 = unit(hash2(ci, 53, seed))
      const r1 = unit(hash2(ci, 59, seed))
      const r2 = unit(hash2(ci, 61, seed))
      const r3 = unit(hash2(ci, 67, seed))
      const dir = ((hash2(ci, 51, seed) >>> 0) & 1) === 0 ? 1 : -1
      const warmShrimp = r3 < 0.58
      creatures.push({
        cx: wx,
        cy,
        cz: wz,
        radius: orbitR,
        bobAmp,
        scale: 0.78 + 0.50 * r0,
        speed: dir * (0.48 + 0.46 * r1),
        phase: r2 * Math.PI * 2,
        r: warmShrimp ? 1.0 : 0.34 + 0.22 * r0,
        g: warmShrimp ? 0.52 + 0.24 * r0 : 0.86 + 0.14 * r1,
        b: warmShrimp ? 0.16 + 0.14 * r1 : 1.0,
        figureEight: ((hash2(ci, 71, seed) >>> 0) % 3 === 0) ? 1.0 : 0.0,
        ventSeed: seed,
      })
    }
  }

  return { activeIndices, embers, bubbles, worms, creatures }
}

/**
 * Pure deterministic layout builder for a set of active vents, shared by tests and runtime upload.
 * Every ember, bubble, tube worm, and creature derives its animation phase, speed, direction,
 * species tint, scale, and pose strictly from `(ventSeed(site), localIndex)` so moving or orbiting
 * around companion vents never snaps any fauna or plume state (#704).
 * Guarantees every bubble column, tube-worm stalk, and orbiting creature stays strictly below `sea`.
 */
export function buildVentEcosystemLayout(
  sites: readonly ThermalVent[],
  eye: { x: number; y?: number; z: number },
  sampler: HeightSampler,
  sea: number,
  mobile = false,
  previouslyActive?: ReadonlySet<number>,
): VentEcosystemLayout {
  if (!Number.isFinite(sea) || !sites.length) {
    return { activeIndices: [], embers: [], bubbles: [], worms: [], creatures: [] }
  }
  const nearby = selectActiveVents(sites, eye, sampler.data.size, mobile, previouslyActive)
  return buildVentEcosystemFromSelected(nearby, sampler, sea, mobile)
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
export function buildTubeWormBaseGeometry(): T.BufferGeometry {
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

/** Horizontal girth scale of a tube worm `height` metres tall (shared by shader and chain colliders). */
export function tubeWormGirth(height: number): number {
  return 0.62 + height * 0.32
}

let cachedWormChain: ChainShape | null = null
/** Multi-band jointed chain cut once from the tube worm's own drawn geometry (issue 710). */
export function tubeWormChainShape(): ChainShape {
  if (!cachedWormChain) {
    const geom = buildTubeWormBaseGeometry()
    const { position, top } = geometryPoints(geom)
    cachedWormChain = chainShape(position, top)
    geom.dispose()
  }
  return cachedWormChain
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Active bent tube-worm uniform slots (issue 710): zero extra vertex buffers or textures. */
const WORM_CHAIN_SLOTS = 16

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
  private readonly fadeRange = uniform(new T.Vector2(VENT_ENTER_DIST_DESKTOP - VENT_FADE_BAND, VENT_ENTER_DIST_DESKTOP))
  private readonly activeIndices = new Set<number>()
  private readonly wormChainSlots = Array.from({ length: WORM_CHAIN_SLOTS }, () => new T.Vector4(0, 0, 0, -1))
  private readonly wormChainSlotOf = new Map<number, number>()
  private readonly wormChainSlotsU: N
  private readonly wormChainShape: ChainShape
  private readonly world?: RAPIER.World
  private springs?: SpringFlora
  private lastSpringsWanted = false
  private lastSites?: readonly ThermalVent[]
  private lastEnabled = false
  private lastMobile = false
  private lastSea = NaN
  private lastSignature = ''
  private uploads = 0
  private lastEye = new T.Vector3(Infinity, Infinity, Infinity)
  private lastCounts: VentEcosystemCounts = { vents: 0, embers: 0, bubbles: 0, worms: 0, creatures: 0 }

  constructor(scene: T.Scene, world?: RAPIER.World) {
    this.world = world
    this.wormChainShape = tubeWormChainShape()
    this.wormChainSlotsU = (uniformArray(this.wormChainSlots, 'vec4') as N).setGroup(renderGroup)
    const isMobile = resolvedQualityProfile() === 'mobile'
    this.lastMobile = isMobile
    const initDist = isMobile ? VENT_ENTER_DIST_MOBILE : VENT_ENTER_DIST_DESKTOP
    this.fadeRange.value.set(initDist - VENT_FADE_BAND, initDist)
    const uFadeRange = this.fadeRange

    // ---- 1. Glowing throat embers (`vent-embers`, 4 vertex buffers) ----
    const emberBase = buildEmberBaseGeometry()
    this.emberGeom = new T.InstancedBufferGeometry()
    this.emberGeom.setAttribute('position', emberBase.getAttribute('position'))
    this.emberGeom.setAttribute('color', emberBase.getAttribute('color'))
    this.emberOrigin = new T.InstancedBufferAttribute(new Float32Array(MAX_EMBERS * 4), 4)
    this.emberPhase = new T.InstancedBufferAttribute(new Float32Array(MAX_EMBERS * 2), 2)
    this.emberGeom.setAttribute('aEmberOrigin', this.emberOrigin)
    this.emberGeom.setAttribute('aEmberPhase', this.emberPhase)
    // Keep at least 1 instance so covered entry/quality precompile draws and compiles the pipeline while visible stays false (#722).
    this.emberGeom.instanceCount = 1

    this.emberMat = new T.MeshBasicNodeMaterial({ vertexColors: false, side: T.DoubleSide })
    this.emberMat.name = 'vent-embers'
    this.emberMat.userData.leanFog = 'underwater'
    const eOrig = attribute('aEmberOrigin', 'vec4')
    const ePh = attribute('aEmberPhase', 'vec2')
    const eDist = vec3(eOrig.x, eOrig.y, eOrig.z).sub(cameraPosition).length()
    const eFade = float(1.0).sub(smoothstep(uFadeRange.x, uFadeRange.y, eDist))
    const ePulse = float(0.76)
      .add(sin(time.mul(2.1).add(ePh.x)).mul(0.24))
      .add(sin(time.mul(5.3).add(ePh.x.mul(2.7))).mul(0.12))
    const eScale = eOrig.w.mul(float(0.95).add(ePulse.mul(0.08))).mul(eFade)
    this.emberMat.positionNode = vec3(eOrig.x, eOrig.y, eOrig.z).add(positionLocal.mul(eScale))
    this.emberMat.colorNode = attribute('color', 'vec3').mul(ePulse.mul(ePh.y).mul(3.4).mul(eFade)).toVarying('vEmberCol')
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
    this.bubbleGeom.instanceCount = 1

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
    // Grow gently as hydrostatic pressure falls, then pop cleanly at top of column; fade smoothly near maxDist (#704).
    const bDist = vec3(bOrig.x, bOrig.y, bOrig.z).sub(cameraPosition).length()
    const bEdgeFade = float(1.0).sub(smoothstep(uFadeRange.x, uFadeRange.y, bDist))
    const bGrow = float(0.58).add(smoothstep(float(0.0), float(0.65), bLife).mul(0.72))
    const bFadeIn = smoothstep(float(0.0), float(0.07), bLife)
    const bFadeOut = float(1.0).sub(smoothstep(float(0.88), float(1.0), bLife))
    const bRad = bParam.z.mul(bGrow).mul(bFadeIn).mul(bFadeOut).mul(bEdgeFade)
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
    softenParticle(this.bubbleMat, .065)
    applyCurve(this.bubbleMat)

    this.bubbleMesh = new T.Mesh(this.bubbleGeom, this.bubbleMat)
    this.bubbleMesh.name = 'vent-bubbles'
    this.bubbleMesh.frustumCulled = false
    this.bubbleMesh.castShadow = false
    this.bubbleMesh.receiveShadow = false
    this.bubbleMesh.renderOrder = 2
    this.bubbleMesh.visible = false
    scene.add(this.bubbleMesh)
    // Always under water: seen from above, the plume draws before the surface so the water
    // refracts, tints and absorbs it; from below it draws as it is. Unregistered, its order 2
    // drew it crisp on top of the sea (#736, the owner's screenshot on Archipelago 8526).
    registerAcrossWater(this.bubbleMesh, 'below')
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
    this.wormGeom.instanceCount = 1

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
    const uUnitNeck = float(Math.max(0.05, this.wormChainShape.neck))
    const wormSlotsU = this.wormChainSlotsU
    this.wormMat.positionNode = Fn((_: unknown[], builder: N) => {
      const wDist = vec3(wOrig.x, wOrig.y, wOrig.z).sub(cameraPosition).length()
      const wEdgeFade = float(1.0).sub(smoothstep(uFadeRange.x, uFadeRange.y, wDist))
      const wH = wOrig.w.mul(wEdgeFade)
      const wGirth = float(0.62).add(wOrig.w.mul(0.32)).mul(wEdgeFade)
      const wLx = positionLocal.x.mul(wGirth)
      const wLy = positionLocal.y.mul(wH)
      const wLz = positionLocal.z.mul(wGirth)
      const wRx = wLx.mul(wCy).sub(wLz.mul(wSy))
      const wRz = wLx.mul(wSy).add(wLz.mul(wCy))
      const localP = vec3(wRx, wLy, wRz).toVar()
      const found = vec4(0, 0, 0, -1).toVar()
      const idx = float(instanceIndex).toVar()
      Loop(WORM_CHAIN_SLOTS, ({ i }: { i: N }) => {
        const slot = wormSlotsU.element(i)
        If(slot.w.equal(idx), () => { found.assign(slot) })
      })
      const springBend = float(0).toVar()
      If(found.z.greaterThan(0).and(wEdgeFade.greaterThan(0.01)), () => {
        const angle = found.xy.length().toVar()
        springBend.assign(angle)
        const dir = found.xy.div(max(angle, 1e-6)).toVar()
        const column = vec3(dir.x.mul(sin(angle)), cos(angle), dir.y.mul(sin(angle))).mul(found.z.mul(wEdgeFade).div(uUnitNeck))
        curveOntoSpring(localP, positionLocal.y.div(uUnitNeck).clamp(0, 1), uUnitNeck, true, { column, root: vec3(0, 0, 0), tilted: false })
      })
      const swayKeep = float(1.0).sub(clamp(springBend.mul(0.65), float(0.0), float(0.75)))
      const wBend = wPart.x.mul(wPart.x)
      const wSway = sin(time.mul(1.85).add(wPose.w).add(wPart.z.mul(0.35))).mul(0.16).mul(swayKeep)
      const wSwayZ = cos(time.mul(1.42).add(wPose.w.mul(1.3)).add(wPart.z.mul(0.25))).mul(0.11).mul(swayKeep)
      const wShiver = sin(time.mul(5.2).add(wPose.w.mul(2.1)).add(wPart.z)).mul(wPart.y).mul(0.025).mul(wEdgeFade)
      const wDx = wPose.y.mul(swayKeep).add(wSway).mul(wBend).mul(wH).add(wShiver)
      const wDz = wPose.z.mul(swayKeep).add(wSwayZ).mul(wBend).mul(wH)
      const outP = vec3(wOrig.x.add(localP.x).add(wDx), wOrig.y.add(localP.y), wOrig.z.add(localP.z).add(wDz))
      if (builder.needsPreviousData()) positionPrevious.addAssign(outP.sub(positionLocal))
      return outP
    })()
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
    // Seed slot 0 with a non-zero orbit radius and speed so covered precompile never normalizes a zero tangent (#722).
    this.critOrbit.setXYZW(0, 1, 1, 0, 0)
    this.critTint = new T.InstancedBufferAttribute(new Float32Array(MAX_CREATURES * 4), 4)
    this.creatureGeom.setAttribute('aCritCenter', this.critCenter)
    this.creatureGeom.setAttribute('aCritOrbit', this.critOrbit)
    this.creatureGeom.setAttribute('aCritTint', this.critTint)
    this.creatureGeom.instanceCount = 1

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

    const cFwd = normalize(vec3(cDx, cDy, cDz).add(vec3(1e-5, 0, 0))).toVar()
    const cRight = normalize(vec3(cFwd.z, float(0.0), cFwd.x.negate()).add(vec3(1e-5, 0, 0))).toVar()
    const cUp = cross(cFwd, cRight).toVar()

    // Agile tail-flick undulation & subtle pectoral fin flutter; smooth scale fade near maxDist (#704).
    const cDist = vec3(cCenter.x, cCenter.y, cCenter.z).sub(cameraPosition).length()
    const cEdgeFade = float(1.0).sub(smoothstep(uFadeRange.x, uFadeRange.y, cDist))
    const cScale = cCenter.w.mul(cEdgeFade)
    const cBeat = time.mul(cOrbit.y.abs().mul(11.0).add(7.5)).add(cOrbit.z.mul(6.0))
    const cWag = sin(cBeat.sub(cSurf.x.mul(5.4))).mul(cSurf.x.add(0.04)).mul(0.11)
    const cFlutter = sin(cBeat.mul(1.4)).mul(cSurf.w).mul(0.022)
    const cLx = positionLocal.x.add(cWag).mul(cScale)
    const cLy = positionLocal.y.add(cFlutter).mul(cScale)
    const cLz = positionLocal.z.mul(cScale)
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

  /** Number of GPU buffer uploads performed (diagnostic for #704 stability tests). */
  get uploadCount(): number {
    return this.uploads
  }

  /** Tube-worm jointed springs (issue 710), for gear, blasts, gusts and the grapple. */
  get floraSprings(): SpringFlora | undefined {
    return this.springs
  }

  /** One physics step of the tube worms' jointed springs for the player and every nearby vehicle. */
  stepSprings(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[]): void {
    this.springs?.step(body, dt, extraBodies)
  }

  /** Clear active tube-worm spring bodies and uniform lean slots (world rebuild or exit). */
  clearSprings(): void {
    this.springs?.dispose()
    this.springs = undefined
    this.clearChainLeans()
  }

  private springsWanted(): boolean {
    return Boolean(this.world) && scenerySpringPhysics.value > 0 && plantChainContact.value > 0
  }

  private setChainLean(key: number, x: number, z: number, neck: number): void {
    let slot = this.wormChainSlotOf.get(key)
    if (!(x * x + z * z > 1e-10) || !Number.isFinite(x + z + neck)) {
      if (slot !== undefined) {
        this.wormChainSlots[slot].set(0, 0, 0, -1)
        this.wormChainSlotOf.delete(key)
      }
      return
    }
    if (slot === undefined) {
      slot = this.wormChainSlots.findIndex(v => v.w < 0)
      if (slot < 0) return
      this.wormChainSlotOf.set(key, slot)
    }
    this.wormChainSlots[slot].set(x, z, neck, key)
  }

  private clearChainLeans(): void {
    for (const v of this.wormChainSlots) v.set(0, 0, 0, -1)
    this.wormChainSlotOf.clear()
  }

  private rebuildWormSprings(worms: readonly VentWormSample[], wCount: number, worldSize: number): void {
    this.clearSprings()
    if (!this.world || !this.springsWanted() || wCount <= 0) return
    const springs = new SpringFlora(this.world, worldSize)
    this.springs = springs
    for (let i = 0; i < wCount; i++) {
      const w = worms[i]
      const girth = tubeWormGirth(w.height)
      // `wormMat` rotates local (x, z) by +wPose.x (`x*cos - z*sin`, `x*sin + z*cos`), which is -yaw in +Y right-handed space.
      const chain = plantChain(this.wormChainShape, girth, w.height, -w.yaw)
      const reach = 0.25 * girth + chain.height * 0.25
      const slotIndex = i
      springs.register({
        x: w.x,
        y: w.y,
        z: w.z,
        yaw: -w.yaw,
        radius: reach,
        chain,
        wake: reach + 16,
        visible: () => this.wormMesh.visible && slotIndex < wCount,
        shapes: () => [],
        draw: (_tilt, lean) => this.setChainLean(slotIndex, lean?.x ?? 0, lean?.z ?? 0, chain.neck),
      })
    }
  }

  /** Return all 4 vent fauna meshes with shadow state synced for covered entry/quality precompile (#722). */
  precompileMeshes(): readonly T.Mesh[] {
    const receiveShadow = resolvedQualityProfile() !== 'mobile'
    this.wormMesh.receiveShadow = receiveShadow
    this.creatureMesh.receiveShadow = receiveShadow
    return [this.emberMesh, this.bubbleMesh, this.wormMesh, this.creatureMesh]
  }

  update(sites: readonly ThermalVent[], eye: { x: number; y: number; z: number }, sampler: HeightSampler, sea: number, enabled: boolean): void {
    if (!Number.isFinite(eye.x + eye.y + eye.z)) return
    const isMobile = resolvedQualityProfile() === 'mobile'
    const enterDist = isMobile ? VENT_ENTER_DIST_MOBILE : VENT_ENTER_DIST_DESKTOP
    this.fadeRange.value.set(enterDist - VENT_FADE_BAND, enterDist)
    this.wormMesh.receiveShadow = !isMobile
    this.creatureMesh.receiveShadow = !isMobile

    const active = enabled && Number.isFinite(sea) && sites.length > 0 && eye.y < sea + 30
    const springsWanted = this.springsWanted()
    const sitesChanged = sites !== this.lastSites
    const profileChanged = isMobile !== this.lastMobile
    const seaChanged = sea !== this.lastSea
    const springsChanged = springsWanted !== this.lastSpringsWanted
    if (!sitesChanged && !profileChanged && !seaChanged && !springsChanged && active === this.lastEnabled) {
      if (!active) return
      const edx = eye.x - this.lastEye.x
      const edz = eye.z - this.lastEye.z
      if (edx * edx + edz * edz < 9) return
    }
    if (sitesChanged) {
      this.activeIndices.clear()
      this.lastSignature = ''
    }
    this.lastSites = sites
    this.lastEnabled = active
    this.lastMobile = isMobile
    this.lastSea = sea
    this.lastSpringsWanted = springsWanted
    this.lastEye.set(eye.x, eye.y, eye.z)

    if (!active) {
      this.activeIndices.clear()
      this.lastSignature = ''
      this.clearSprings()
      this.emberMesh.visible = false
      this.bubbleMesh.visible = false
      this.wormMesh.visible = false
      this.creatureMesh.visible = false
      this.lastCounts = { vents: 0, embers: 0, bubbles: 0, worms: 0, creatures: 0 }
      return
    }

    const selected = selectActiveVents(sites, eye, sampler.data.size, isMobile, this.activeIndices)
    let sig = ''
    for (let i = 0; i < selected.length; i++) {
      const s = selected[i]
      sig += `${s.index}:${s.sx}:${s.sz},`
    }
    // Skip rebuilding layout and re-uploading GPU buffers when active vents & torus wrap shifts are unchanged (#704).
    if (!sitesChanged && !profileChanged && !seaChanged && !springsChanged && sig === this.lastSignature) return

    const layout = buildVentEcosystemFromSelected(selected, sampler, sea, isMobile)
    this.activeIndices.clear()
    for (let i = 0; i < layout.activeIndices.length; i++) this.activeIndices.add(layout.activeIndices[i])
    this.lastSignature = sig

    // Upload embers (intrinsic per-vent-mouth seed phase, never flat array index #704)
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
      ePhArr[i2] = m.phase
      ePhArr[i2 + 1] = m.intensity
    }
    this.emberGeom.instanceCount = eCount > 1 ? eCount : 1
    this.emberMesh.visible = eCount > 0
    if (eCount > 0) {
      this.emberOrigin.clearUpdateRanges(); this.emberOrigin.addUpdateRange(0, eCount * 4); this.emberOrigin.needsUpdate = true
      this.emberPhase.clearUpdateRanges(); this.emberPhase.addUpdateRange(0, eCount * 2); this.emberPhase.needsUpdate = true
    }

    // Upload bubbles (intrinsic per-vent-bubble phase, rise speed, and wobble #704)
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
      bParamArr[i4] = b.phase
      bParamArr[i4 + 1] = b.speed
      bParamArr[i4 + 2] = b.radius
      bParamArr[i4 + 3] = b.wobble
    }
    this.bubbleGeom.instanceCount = bCount > 1 ? bCount : 1
    this.bubbleMesh.visible = bCount > 0
    if (bCount > 0) {
      this.bubbleOrigin.clearUpdateRanges(); this.bubbleOrigin.addUpdateRange(0, bCount * 4); this.bubbleOrigin.needsUpdate = true
      this.bubbleParam.clearUpdateRanges(); this.bubbleParam.addUpdateRange(0, bCount * 4); this.bubbleParam.needsUpdate = true
    }

    // Upload giant tube worms (intrinsic per-vent-worm yaw, lean, and sway phase #704)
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
      wPoseArr[i4] = w.yaw
      wPoseArr[i4 + 1] = w.leanX
      wPoseArr[i4 + 2] = w.leanZ
      wPoseArr[i4 + 3] = w.phase
    }
    this.wormGeom.instanceCount = wCount > 1 ? wCount : 1
    this.wormMesh.visible = wCount > 0
    if (wCount > 0) {
      this.wormOrigin.clearUpdateRanges(); this.wormOrigin.addUpdateRange(0, wCount * 4); this.wormOrigin.needsUpdate = true
      this.wormPose.clearUpdateRanges(); this.wormPose.addUpdateRange(0, wCount * 4); this.wormPose.needsUpdate = true
    }
    this.rebuildWormSprings(layout.worms, wCount, sampler.data.size)

    // Upload orbiting vent creatures (intrinsic per-vent-creature scale, speed, direction, phase, species tint, figure-8 #704)
    const cCentArr = this.critCenter.array as Float32Array
    const cOrbArr = this.critOrbit.array as Float32Array
    const cTintArr = this.critTint.array as Float32Array
    const cCount = Math.min(MAX_CREATURES, layout.creatures.length)
    for (let i = 0; i < cCount; i++) {
      const c = layout.creatures[i]
      const i4 = i * 4
      cCentArr[i4] = c.cx
      cCentArr[i4 + 1] = c.cy
      cCentArr[i4 + 2] = c.cz
      cCentArr[i4 + 3] = c.scale
      cOrbArr[i4] = c.radius
      cOrbArr[i4 + 1] = c.speed
      cOrbArr[i4 + 2] = c.phase
      cOrbArr[i4 + 3] = c.bobAmp
      cTintArr[i4] = c.r
      cTintArr[i4 + 1] = c.g
      cTintArr[i4 + 2] = c.b
      cTintArr[i4 + 3] = c.figureEight
    }
    this.creatureGeom.instanceCount = cCount > 1 ? cCount : 1
    this.creatureMesh.visible = cCount > 0
    if (cCount > 0) {
      this.critCenter.clearUpdateRanges(); this.critCenter.addUpdateRange(0, cCount * 4); this.critCenter.needsUpdate = true
      this.critOrbit.clearUpdateRanges(); this.critOrbit.addUpdateRange(0, cCount * 4); this.critOrbit.needsUpdate = true
      this.critTint.clearUpdateRanges(); this.critTint.addUpdateRange(0, cCount * 4); this.critTint.needsUpdate = true
    }

    if (eCount > 0 || bCount > 0 || wCount > 0 || cCount > 0) this.uploads++
    this.lastCounts = {
      vents: layout.activeIndices.length,
      embers: eCount,
      bubbles: bCount,
      worms: wCount,
      creatures: cCount,
    }
  }

  dispose(): void {
    this.clearSprings()
    unregisterAcrossWater(this.bubbleMesh)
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
