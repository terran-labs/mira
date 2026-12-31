/**
 * Field-switched (`?snowDeform=1`) 512x512 toroidal snow-rut deformation buffer inspired by
 * Noniv/snowflow_demo (#1576).
 *
 * Design & budget guardrails:
 *  - Strictly OFF by default (`flashSwitches.snowDeform1 === false`): 0 B VRAM, 0.0 ms GPU cost,
 *    and zero shader changes on Mobile Medium, WebGL 2, non-snow biomes, and default gameplay.
 *  - Active only on Desktop High/Ultra (`level >= 3`) WebGPU Glacial (`LOOK_GLACIAL`) and Alpine
 *    (`LOOK_ALPINE`) when `?snowDeform=1` is passed.
 *  - Single-pass 512x512 WebGPU compute simulation into one packed f16 `StorageBufferAttribute`
 *    (`512 * 512 * 2` uint32s via `packHalf2x16` / `unpackHalf2x16` = 2.00 MiB VRAM + 3 KiB wheel
 *    brush buffer) covering 56 m x 56 m around the camera (~10.9 cm/texel). Newly exposed edge
 *    strips auto-zero in-place; smooth falloff from 0.80 to 0.96 of half-width hides toroidal edges.
 *  - ZERO extra sampled textures AND ZERO extra fragment samplers across vertex, shadow-depth, and
 *    fragment stages, keeping Alpine PBR Ultra strictly at 18/18 sampled textures and <= 15/16
 *    samplers in both f32 and f16!
 *  - Four packed half-float channels in [0, 1]:
 *      R (word0.x): depression depth (0..SNOW_DEFORM_MAX_DEPTH m)
 *      G (word0.y): displaced berm mass (0..SNOW_DEFORM_MAX_BERM m)
 *      B (word1.x): snow compression (0..1: darker, denser, tighter specular, less subsurface scatter)
 *      A (word1.y): refrozen ice crust (0..1: smooth reflective track glaze)
 *  - Generic wheel contact patches driven via `wheelFootprints` / `Vehicle.getWaterWheels` (zero
 *    vehicle-name hardcoding, Rule 9 / #533), with lateral berm displacement and 100% trough
 *    bulldozing so rolling tires carve smooth continuous twin ruts without cross-bar artifacts.
 *  - Separable 3x3 binomial Nyquist filter spaced at one clipmap ring step (`2 * spacing` Nyquist
 *    zero) prevents stationary snow berms from tearing or swimming across clipmap ring transitions.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, Loop, abs, clamp, dot, exp, float, floor, globalId, int, max, min, mix, mod,
  packHalf2x16, renderGroup, select, smoothstep, storage, uniform, unpackHalf2x16, vec2, vec3, vec4,
} from 'three/tsl'
import { nearestImage } from '../../../shared/wrap'
import { flashSwitches } from '../../core/flashSwitches'
import type { GlacialResidentsHandle } from '../creatures/glacialFauna'
import type { CreaturePose } from '../creatures/pose'
import { levelNumber, qualityLevel, resolvedQualityProfile } from '../../core/quality'
import { wheelFootprints, wheelTrail, type PrintWheel, type WheelTrail } from '../flora/wheelPrints'
import { LOOK_GLACIAL } from './glacialFields'
import { LOOK_ALPINE } from './settings'
import type { Footprint } from './swish'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Buffer resolution in texels per axis (512x512). */
export const SNOW_DEFORM_RES = 512
/** Number of packed u32 words in the 512x512 f16 storage buffer (2 u32s = 4x f16 per texel = 2.00 MiB). */
export const SNOW_DEFORM_WORDS = SNOW_DEFORM_RES * SNOW_DEFORM_RES * 2
/** World-space width covered by the toroidal window, metres (56 m => 10.94 cm/texel). */
export const SNOW_DEFORM_SPAN = 56
/** Half-width of the active toroidal window, metres (28 m). */
export const SNOW_DEFORM_HALF = SNOW_DEFORM_SPAN * 0.5
/** Metres per texel (0.109375 m). */
export const SNOW_DEFORM_TEXEL = SNOW_DEFORM_SPAN / SNOW_DEFORM_RES
/** Maximum vertical rut depression represented by R = 1, metres. */
export const SNOW_DEFORM_MAX_DEPTH = 0.24
/** Maximum pushed-up rim height represented by G = 1, metres. */
export const SNOW_DEFORM_MAX_BERM = 0.16
/** Normalized window half-width fraction where smooth edge fade starts and reaches 0. */
export const SNOW_DEFORM_EDGE_START = 0.80
export const SNOW_DEFORM_EDGE_END = 0.96
/** Shared capacity for wheel patches and newly planted soles (64 x 3 vec4s = 3,072 B). */
export const SNOW_DEFORM_MAX_BRUSHES = 64
/** Minimum banked decay step spent per pass so f16 quantization never stalls refill. */
export const SNOW_DEFORM_MIN_REFILL_QUANTUM = 0.004
/** Base snow relaxation rate (fraction per second in calm air; faster in wind/storms). */
const BASE_REFILL_RATE = 0.006
/** Maximum texels to scroll before treating a move as a teleport and clearing the window. */
const TELEPORT_TEXELS = SNOW_DEFORM_RES * 0.75
/** Compute workgroup tile side (16x16 threads x 32x32 groups = 512x512). */
const WORKGROUP_SIDE = 16

/** Wheel descriptor compatible with `Vehicle.getWaterWheels()` and `FloraWheel` (optional width defaults to 0.42 m). */
export interface SnowDeformWheel {
  x: number
  y: number
  z: number
  radius: number
  width?: number
  length?: number
}

/** Generic vehicle interface consumed by snow deformation (no vehicle-name checks). */
export interface SnowDeformVehicle {
  readonly body: {
    isValid(): boolean
    translation(): { x: number; y: number; z: number }
    rotation(): { x: number; y: number; z: number; w: number }
    linvel(): { x: number; y: number; z: number }
  }
  getWaterWheels?(): readonly SnowDeformWheel[]
}

/** CPU refill bank state: preserves tiny dt steps until they exceed half-float quantization. */
export interface SnowRefillBank {
  accum: number
}

/** Wrap integer coordinate `i` into `[0, n)`. */
export function wrapMod(i: number, n: number): number {
  return ((i % n) + n) % n
}

/** Map a world coordinate (m) to its toroidal texel index in `[0, SNOW_DEFORM_RES)`. */
export function toroidalTexelOf(worldCoord: number, wrapOffsetTex = 0): number {
  if (!Number.isFinite(worldCoord)) return 0
  return wrapMod(Math.floor(worldCoord / SNOW_DEFORM_TEXEL) + wrapOffsetTex, SNOW_DEFORM_RES)
}

/** Recover the world texel index currently stored at toroidal texel `texIdx` for window origin `originTex`. */
export function worldTexelOfSlot(texIdx: number, originTex: number, wrapOffsetTex = 0): number {
  return originTex + wrapMod(texIdx - originTex - wrapOffsetTex, SNOW_DEFORM_RES)
}

/** True when world texel `(wx, wz)` falls outside the previous window `[prevOriginX..+512) x [prevOriginZ..+512)`. */
export function isTexelNewlyExposed(
  worldTexX: number, worldTexZ: number,
  prevOriginTexX: number, prevOriginTexZ: number,
): boolean {
  return (
    worldTexX < prevOriginTexX || worldTexX >= prevOriginTexX + SNOW_DEFORM_RES
    || worldTexZ < prevOriginTexZ || worldTexZ >= prevOriginTexZ + SNOW_DEFORM_RES
  )
}

function smooth01(lo: number, hi: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - lo) / (hi - lo)))
  return t * t * (3 - 2 * t)
}

/** Smooth edge falloff (1 inside 0.80 half-width, 0 at >= 0.96 half-width) preventing toroidal seam pops. */
export function snowDeformFalloff(dx: number, dz: number): number {
  if (!Number.isFinite(dx + dz)) return 0
  const edge = Math.max(Math.abs(dx), Math.abs(dz)) / SNOW_DEFORM_HALF
  return 1 - smooth01(SNOW_DEFORM_EDGE_START, SNOW_DEFORM_EDGE_END, edge)
}

/**
 * Half-float refill banking: accumulates `dt * rate` and spends only when `accum >= MIN_REFILL_QUANTUM`
 * so f16 quantization never swallows small per-frame decay. `dt <= 0` is an exact no-op returning 0.
 */
export function bankRefillStep(bank: SnowRefillBank, dt: number, rate = BASE_REFILL_RATE): number {
  if (!Number.isFinite(dt) || !(dt > 0) || !Number.isFinite(rate) || !(rate > 0)) return 0
  bank.accum += dt * rate
  if (bank.accum < SNOW_DEFORM_MIN_REFILL_QUANTUM) return 0
  const spend = Math.min(0.25, bank.accum)
  bank.accum = Math.max(0, bank.accum - spend)
  return spend
}

/** Separable 3x3 binomial weights `[0.25, 0.5, 0.25] x [0.25, 0.5, 0.25]` (exact Nyquist zero at 2 * spacing). */
export const NYQUIST_3X3_WEIGHTS: readonly number[] = [
  0.0625, 0.125, 0.0625,
  0.125, 0.25, 0.125,
  0.0625, 0.125, 0.0625,
]

/** Whether the `?snowDeform=1` shader path should be compiled into snow terrain shaders. */
export function snowDeformCompiled(switches = flashSwitches): boolean {
  return switches.snowDeform1 === true && resolvedQualityProfile() === 'desktop'
}

/** Whether live snow deformation should allocate VRAM and simulate for this biome/device/tier. */
export function snowDeformEligible(look: number, webgpu: boolean, switches = flashSwitches): boolean {
  if (!switches.snowDeform1 || !webgpu) return false
  if (resolvedQualityProfile() !== 'desktop') return false
  if (levelNumber(qualityLevel.value) < 3) return false
  return look === LOOK_GLACIAL || look === LOOK_ALPINE
}

// Shared module-level storage buffer (lazily allocated ONLY when `?snowDeform=1` is compiled/active).
let sharedFieldBuffer: THREE.StorageBufferAttribute | null = null
let sharedReadNode: N = null
let sharedBoundByShader = false

/** (centerX, centerZ, wrapOffsetTexX, wrapOffsetTexZ) in world metres / texels. */
const uDeformWindow = uniform(new THREE.Vector4(0, 0, 0, 0)).setGroup(renderGroup)
/** (active 0|1, maxDepth m, maxBerm m, texelSize m). */
const uDeformParams = uniform(new THREE.Vector4(0, SNOW_DEFORM_MAX_DEPTH, SNOW_DEFORM_MAX_BERM, SNOW_DEFORM_TEXEL)).setGroup(renderGroup)

function ensureSharedFieldBuffer(): THREE.StorageBufferAttribute {
  if (!sharedFieldBuffer) {
    sharedFieldBuffer = new THREE.StorageBufferAttribute(new Uint32Array(SNOW_DEFORM_WORDS), 1)
  }
  return sharedFieldBuffer
}

function ensureSharedReadNode(): N {
  const buf = ensureSharedFieldBuffer()
  if (!sharedReadNode) {
    sharedReadNode = storage(buf, 'uint').toReadOnly()
  }
  return sharedReadNode
}

function releaseSharedFieldBuffer(): void {
  if (sharedFieldBuffer) {
    ;(sharedFieldBuffer as THREE.StorageBufferAttribute & { dispose?: () => void }).dispose?.()
    sharedFieldBuffer = null
  }
  sharedReadNode = null
  sharedBoundByShader = false
}

/** Unpack one 4-channel f16 toroidal cell `(ix, iz)` from the read-only storage buffer. */
function loadDeformCell(readNode: N, ix: N, iz: N): N {
  const base = iz.mul(int(SNOW_DEFORM_RES)).add(ix).mul(int(2)).toVar()
  const rg: N = unpackHalf2x16(readNode.element(base))
  const ba: N = unpackHalf2x16(readNode.element(base.add(int(1))))
  return vec4(rg.x, rg.y, ba.x, ba.y)
}

/** 4-tap manual bilinear toroidal storage read (ZERO sampled textures, ZERO samplers). */
function loadDeformBilinear(readNode: N, worldXZ: N): N {
  const resF = float(SNOW_DEFORM_RES)
  const invTex = float(1 / SNOW_DEFORM_TEXEL)
  const g: N = worldXZ.mul(invTex).add(uDeformWindow.zw).sub(0.5).toVar()
  const i0: N = floor(g).toVar()
  const frac: N = g.sub(i0).toVar()
  const x0 = int(mod(mod(i0.x, resF).add(resF), resF)).toVar()
  const x1 = int(mod(float(x0).add(1), resF)).toVar()
  const z0 = int(mod(mod(i0.y, resF).add(resF), resF)).toVar()
  const z1 = int(mod(float(z0).add(1), resF)).toVar()
  const t00 = loadDeformCell(readNode, x0, z0)
  const t10 = loadDeformCell(readNode, x1, z0)
  const t01 = loadDeformCell(readNode, x0, z1)
  const t11 = loadDeformCell(readNode, x1, z1)
  return mix(mix(t00, t10, frac.x), mix(t01, t11, frac.x), frac.y)
}

/**
 * Separable 3x3 binomial Nyquist filter spaced at `spacing` metres (`2 * spacing` Nyquist zero)
 * over the toroidal deformation buffer. Shared across vertex, shadow-depth, and fragment stages.
 */
function sampleDeformNyquist3x3(readNode: N, worldXZ: N, spacing: N): N {
  const s = max(float(SNOW_DEFORM_TEXEL), spacing).toVar()
  const acc = vec4(0).toVar()
  acc.addAssign(loadDeformBilinear(readNode, worldXZ.add(vec2(s.negate(), s.negate()))).mul(0.0625))
  acc.addAssign(loadDeformBilinear(readNode, worldXZ.add(vec2(float(0), s.negate()))).mul(0.125))
  acc.addAssign(loadDeformBilinear(readNode, worldXZ.add(vec2(s, s.negate()))).mul(0.0625))
  acc.addAssign(loadDeformBilinear(readNode, worldXZ.add(vec2(s.negate(), float(0)))).mul(0.125))
  acc.addAssign(loadDeformBilinear(readNode, worldXZ).mul(0.25))
  acc.addAssign(loadDeformBilinear(readNode, worldXZ.add(vec2(s, float(0)))).mul(0.125))
  acc.addAssign(loadDeformBilinear(readNode, worldXZ.add(vec2(s.negate(), s))).mul(0.0625))
  acc.addAssign(loadDeformBilinear(readNode, worldXZ.add(vec2(float(0), s))).mul(0.125))
  acc.addAssign(loadDeformBilinear(readNode, worldXZ.add(vec2(s, s))).mul(0.0625))
  return acc
}

/**
 * Clipmap vertex & shadow-depth vertical displacement node (metres).
 * Evaluates the 3x3 Nyquist filter spaced at `ringStep` so carved snow berms cast self-shadows and
 * never tear or swim across clipmap ring transitions. Early-outs outside the 56 m window with zero
 * buffer reads, and compiles to a zero-cost constant on WebGL 2 (`!isAvailable('storageBuffer')`).
 */
export function snowDeformVertexDispNode(
  worldXZ: N,
  ringStep: N,
  normalY: N,
  aboveSea: N,
  roadDist: N,
): N {
  return Fn((_: unknown[], builder: unknown) => {
    const hasStorage = (builder as { isAvailable?: (k: string) => boolean } | undefined)?.isAvailable?.('storageBuffer') !== false
    if (!hasStorage) return float(0)
    sharedBoundByShader = true
    const readNode = ensureSharedReadNode()
    const disp = float(0).toVar()
    If(uDeformParams.x.greaterThan(0.5), () => {
      const rel = worldXZ.sub(uDeformWindow.xy).toVar()
      const edge = max(abs(rel.x), abs(rel.y)).div(SNOW_DEFORM_HALF).toVar()
      If(edge.lessThan(SNOW_DEFORM_EDGE_END), () => {
        const falloff = float(1).sub(smoothstep(SNOW_DEFORM_EDGE_START, SNOW_DEFORM_EDGE_END, edge)).toVar()
        const snowGate = smoothstep(0.68, 0.88, normalY)
          .mul(smoothstep(0.35, 1.4, aboveSea))
          .mul(smoothstep(3.5, 6.0, roadDist))
          .mul(falloff)
          .toVar()
        If(snowGate.greaterThan(0.002), () => {
          const st = sampleDeformNyquist3x3(readNode, worldXZ, ringStep).toVar()
          const h = st.y.mul(uDeformParams.z).sub(st.x.mul(uDeformParams.y))
          // A metre-wide triangle cannot resolve a tyre. Let the fragment slope carry
          // sub-grid detail and reserve geometric relief for densely sampled ground.
          const resolved = float(1).sub(smoothstep(0.16, 0.55, ringStep))
          disp.assign(h.mul(snowGate).mul(resolved).mul(0.25))
        })
      })
    })
    return disp
  })().toVar()
}

export interface SnowDeformFragmentResult {
  /** World-space normal perturbation slope (dh/dx, dh/dz). */
  slopeX: N
  slopeZ: N
  /** Depression depth normalized 0..1 (scaled by cover & edge falloff). */
  depth: N
  /** Displaced berm mass normalized 0..1 (scaled by cover & edge falloff). */
  berm: N
  /** Compression 0..1 (darker, denser, tighter specular, less subsurface scatter). */
  compression: N
  /** Refrozen ice crust 0..1 (glossy smooth crust). */
  crust: N
  /** Directional rut/berm self-shadow factor 0..1 (1 = lit, < 1 = shadowed inside carved rut). */
  selfShadow: N
}

/**
 * Fragment evaluation of the toroidal snow deformation field: matching central-difference normal
 * slope, 4-channel state, and directional self-shadowing along `sunDir`, with ZERO sampled
 * textures and ZERO samplers.
 */
export function snowDeformFragmentNode(
  worldPos: THREE.Node<'vec3'>,
  snowCover: THREE.Node<'float'>,
  normalY: THREE.Node<'float'>,
  worldFoot: N,
  sunDir: N,
): SnowDeformFragmentResult {
  // Pure Fn #1: smoothed 4-channel state (depth, berm, compression, crust) scaled by cover & edge falloff.
  const stateVec = Fn((_: unknown[], builder: unknown) => {
    const hasStorage = (builder as { isAvailable?: (k: string) => boolean } | undefined)?.isAvailable?.('storageBuffer') !== false
    if (!hasStorage) return vec4(0)
    sharedBoundByShader = true
    const readNode = ensureSharedReadNode()
    const res = vec4(0).toVar()
    If(uDeformParams.x.greaterThan(0.5).and(snowCover.greaterThan(0.02)), () => {
      const xz = worldPos.xz.toVar()
      const rel = xz.sub(uDeformWindow.xy).toVar()
      const edge = max(abs(rel.x), abs(rel.y)).div(SNOW_DEFORM_HALF).toVar()
      If(edge.lessThan(SNOW_DEFORM_EDGE_END), () => {
        const falloff = float(1).sub(smoothstep(SNOW_DEFORM_EDGE_START, SNOW_DEFORM_EDGE_END, edge))
          .mul(snowCover)
          .mul(smoothstep(0.66, 0.86, normalY))
          .toVar()
        If(falloff.greaterThan(0.002), () => {
          const c = loadDeformBilinear(readNode, xz)
          res.assign(c.mul(falloff))
        })
      })
    })
    return res
  })().toVar()

  // Pure Fn #2: matching central-difference normal slope (dh/dx, dh/dz) and 1-tap directional sun self-shadow.
  const reliefVec = Fn((_: unknown[], builder: unknown) => {
    const hasStorage = (builder as { isAvailable?: (k: string) => boolean } | undefined)?.isAvailable?.('storageBuffer') !== false
    if (!hasStorage) return vec3(0, 0, 1)
    sharedBoundByShader = true
    const readNode = ensureSharedReadNode()
    const res = vec3(0, 0, 1).toVar()
    If(uDeformParams.x.greaterThan(0.5).and(snowCover.greaterThan(0.02)), () => {
      const xz = worldPos.xz.toVar()
      const rel = xz.sub(uDeformWindow.xy).toVar()
      const edge = max(abs(rel.x), abs(rel.y)).div(SNOW_DEFORM_HALF).toVar()
      If(edge.lessThan(SNOW_DEFORM_EDGE_END), () => {
        const falloff = float(1).sub(smoothstep(SNOW_DEFORM_EDGE_START, SNOW_DEFORM_EDGE_END, edge))
          .mul(snowCover)
          .mul(smoothstep(0.66, 0.86, normalY))
          .toVar()
        If(falloff.greaterThan(0.002), () => {
          const eps = max(float(SNOW_DEFORM_TEXEL * 1.15), worldFoot.mul(0.85)).toVar()
          const c = loadDeformBilinear(readNode, xz).toVar()
          const px = loadDeformBilinear(readNode, xz.add(vec2(eps, float(0)))).toVar()
          const nx = loadDeformBilinear(readNode, xz.add(vec2(eps.negate(), float(0)))).toVar()
          const pz = loadDeformBilinear(readNode, xz.add(vec2(float(0), eps))).toVar()
          const nz = loadDeformBilinear(readNode, xz.add(vec2(float(0), eps.negate()))).toVar()
          const heightOf = (s: N) => s.y.mul(uDeformParams.z).sub(s.x.mul(uDeformParams.y))
          const avgC = c.mul(0.5).add(px.add(nx).add(pz).add(nz).mul(0.125))
          const hC = heightOf(avgC).toVar()
          // The bilinear taps already filter the slope. Keep its contribution small
          // beside the analytic wall, especially on the narrower contact patches.
          const inv2Eps = float(0.18).div(eps)
          const sx = heightOf(px).sub(heightOf(nx)).mul(inv2Eps).mul(falloff)
          const sz = heightOf(pz).sub(heightOf(nz)).mul(inv2Eps).mul(falloff)
          const sh = float(1).toVar()
          If(sunDir.y.greaterThan(0.04), () => {
            const sunH = sunDir.xz.toVar()
            const sunHLen = max(float(0.08), dot(sunH, sunH).sqrt())
            const marchDir = sunH.div(sunHLen)
            const stepLen = clamp(float(0.28).div(max(float(0.22), sunDir.y)), float(0.22), float(0.65))
            const hSun = heightOf(loadDeformBilinear(readNode, xz.add(marchDir.mul(stepLen))))
            const rise = hSun.sub(hC).sub(sunDir.y.mul(stepLen).mul(0.22))
            sh.assign(float(1).sub(smoothstep(0.012, 0.12, rise).mul(falloff).mul(0.54)))
          })
          // A padded sole compacts more than it digs. Recover the narrow hollow's
          // sky occlusion from the existing taps even when the sun is below the rim.
          // A rolling rut is deeper for the same compression and keeps its sun shading.
          const pad = smoothstep(.025, .12, float(c.z.sub(c.x.mul(1.48))))
          const hollow = smoothstep(.001, .017, float(hC.sub(heightOf(c))))
          const occlusion = pad.mul(hollow).mul(float(falloff)).mul(.88)
          res.assign(vec3(sx, sz, sh.mul(float(1).sub(occlusion))))
        })
      })
    })
    return res
  })().toVar()

  return {
    slopeX: reliefVec.x,
    slopeZ: reliefVec.y,
    depth: stateVec.x,
    berm: stateVec.y,
    compression: stateVec.z,
    crust: stateVec.w,
    selfShadow: reliefVec.z,
  }
}

type Family = Pick<GlacialResidentsHandle, 'visitYetiFeet'>
type SnowTest = (x: number, z: number) => boolean

/** #1286. Record plants, never sweep a capsule from one footfall to the next.
 * Only the Glacial probe constructs this scratch space. The visitor is reused. */
class SnowSteps {
  private readonly plants = new Float64Array(SNOW_DEFORM_MAX_BRUSHES * 4).fill(NaN)
  private readonly swinging = new Uint8Array(SNOW_DEFORM_MAX_BRUSHES * 2)
  private count = 0
  private x = 0
  private z = 0
  private size = 0
  private ground!: (x: number, z: number) => number
  private snow!: SnowTest

  constructor(private readonly brushes: Float32Array) {}

  append(family: Family, count: number, x: number, z: number, size: number, ground: SnowSteps['ground'], snow: SnowTest) {
    this.count = count
    this.x = x; this.z = z; this.size = size
    this.ground = ground; this.snow = snow
    family.visitYetiFeet?.(this.visit, true)
    return this.count
  }

  private readonly visit = (pose: CreaturePose, scale: number, slot: number) => {
    if (!(scale > 0 && scale <= 2) || slot < 0 || slot >= SNOW_DEFORM_MAX_BRUSHES) return
    for (let i = 0; i < 2; i++) {
      const foot = pose.feet[i], key = slot * 2 + i
      if (!foot.stance || foot.lift !== 0 || foot.swing !== 0) {
        this.swinging[key] = +pose.moving
        continue
      }
      // A greeter can stop walking on the very tick that the trailing foot lands.
      if (!pose.moving && !this.swinging[key]) continue
      if (this.count >= SNOW_DEFORM_MAX_BRUSHES) return // Retry next tick while planted. Wheels always come first.
      this.swinging[key] = 0
      if (!Number.isFinite(foot.x + foot.z + foot.y + foot.hx + foot.hz)) continue
      const p = key * 2
      if (Math.abs(foot.x - this.plants[p]) + Math.abs(foot.z - this.plants[p + 1]) < .08 * scale) continue
      this.plants[p] = foot.x; this.plants[p + 1] = foot.z
      const x = nearestImage(foot.x, this.x, this.size), z = nearestImage(foot.z, this.z, this.size)
      if (Math.max(Math.abs(x - this.x), Math.abs(z - this.z)) >= SNOW_DEFORM_HALF) continue
      if (!(Math.abs(this.ground(x, z) - foot.y) < .15) || !this.snow(x, z)) continue
      const len = Math.hypot(foot.hx, foot.hz)
      if (len < 1e-5) continue
      const hx = foot.hx / len, hz = foot.hz / len
      // Heel and ball centres measured from the ankle in the family rig's +X direction.
      // Keep even the youngest walker visible between adjacent 10.94 cm samples.
      const b = this.count++ * 12, out = this.brushes
      out[b] = x + hx * .034 * scale; out[b + 1] = z + hz * .034 * scale
      out[b + 2] = x + hx * .225 * scale; out[b + 3] = z + hz * .225 * scale
      out[b + 4] = Math.max(SNOW_DEFORM_TEXEL * 1.12, .18 * scale)
      out[b + 5] = .46 * scale; out[b + 6] = .235 * scale; out[b + 7] = .96 * Math.sqrt(scale)
      out[b + 8] = hx; out[b + 9] = hz; out[b + 10] = 0; out[b + 11] = i === 0 ? 1 : -1
    }
  }
}

export interface SnowDeformStats {
  active: boolean
  format: 'none' | 'RGBA16F-storage'
  vramBytes: number
  passes: number
  skippedPasses: number
  brushesLastFrame: number
  centerX: number
  centerZ: number
}

let activeInstance: SnowDeformSystem | null = null

/** Live GPU VRAM currently owned by the toroidal snow deformation system (0 B when off or disposed). */
export function snowDeformAllocatedBytes(): number {
  return activeInstance?.vramBytes ?? (sharedFieldBuffer ? SNOW_DEFORM_WORDS * 4 : 0)
}

/** Snapshot of the live snow deformation probe state for telemetry, captures, and tests. */
export function snowDeformStats(): SnowDeformStats {
  return activeInstance?.stats() ?? {
    active: false, format: 'none', vramBytes: 0, passes: 0, skippedPasses: 0,
    brushesLastFrame: 0, centerX: 0, centerZ: 0,
  }
}

/** Read-only handle to the active shared storage buffer (for lifecycle identity tests). */
export function snowDeformSharedBuffer(): THREE.StorageBufferAttribute | null {
  return sharedFieldBuffer
}

/**
 * Manages the 512x512 toroidal snow deformation compute simulation and generic wheel brush
 * uploads. Allocates zero GPU memory until `snowDeformEligible(...)` is true, and releases all
 * buffers cleanly on biome switch or dispose.
 */
export class SnowDeformSystem {
  private fieldBuffer: THREE.StorageBufferAttribute | null = null
  private brushData: Float32Array | null = null
  private brushBuffer: THREE.StorageBufferAttribute | null = null
  private simPass: N = null

  // Sim uniforms:
  // uSimOrigin: (originTexX, originTexZ, prevOriginTexX, prevOriginTexZ)
  // uSimWrap:   (wrapOffsetTexX, wrapOffsetTexZ, brushCount, clearFlag)
  // uSimDecay:  (refillSpend, 0, 0, 0)
  private readonly uSimOrigin = uniform(new THREE.Vector4(0, 0, 0, 0))
  private readonly uSimWrap = uniform(new THREE.Vector4(0, 0, 0, 1))
  private readonly uSimDecay = uniform(new THREE.Vector4(0, 0, 0, 0))

  private originTexX = NaN
  private originTexZ = NaN
  private wrapOffsetTexX = 0
  private wrapOffsetTexZ = 0
  private needsClear = true
  private readonly bank: SnowRefillBank = { accum: 0 }
  private readonly trails = new WeakMap<object, WheelTrail>()
  private readonly prints: Footprint[] = []
  private readonly wheelScratch: PrintWheel[] = []
  private steps?: SnowSteps
  private disposed = false

  private _vramBytes = 0
  private _passes = 0
  private _skippedPasses = 0
  private _brushesLastFrame = 0
  private _centerX = 0
  private _centerZ = 0
  private _active = false

  constructor() {
    activeInstance = this
  }

  get vramBytes(): number { return this._vramBytes }
  get isActive(): boolean { return this._active }

  stats(): SnowDeformStats {
    return {
      active: this._active,
      format: this._vramBytes === 0 ? 'none' : 'RGBA16F-storage',
      vramBytes: this._vramBytes,
      passes: this._passes,
      skippedPasses: this._skippedPasses,
      brushesLastFrame: this._brushesLastFrame,
      centerX: this._centerX,
      centerZ: this._centerZ,
    }
  }

  private ensureGpuResources(): void {
    if (this.fieldBuffer && this.simPass && this.fieldBuffer === sharedFieldBuffer) return
    if (this.simPass) {
      ;(this.simPass as { dispose?: () => void }).dispose?.()
      this.simPass = null
    }
    this.fieldBuffer = ensureSharedFieldBuffer()

    // Compact 64x3 vec4f wheel and sole brush buffer (3,072 bytes).
    if (!this.brushData || !this.brushBuffer) {
      this.brushData = new Float32Array(SNOW_DEFORM_MAX_BRUSHES * 3 * 4)
      this.brushBuffer = new THREE.StorageBufferAttribute(this.brushData, 4)
    }

    this._vramBytes = SNOW_DEFORM_WORDS * 4 + this.brushData.byteLength

    const fieldStorage = storage(this.fieldBuffer, 'uint')
    const brushStorage = storage(this.brushBuffer, 'vec4').toReadOnly()
    const uOrigin = this.uSimOrigin
    const uWrap = this.uSimWrap
    const uDecay = this.uSimDecay

    const body: N = Fn(() => {
      const ixInt = int(globalId.x)
      const izInt = int(globalId.y)
      const ix = float(ixInt)
      const iz = float(izInt)
      const resF = float(SNOW_DEFORM_RES)
      const base = izInt.mul(int(SNOW_DEFORM_RES)).add(ixInt).mul(int(2)).toVar()

      // Map this buffer cell (ix, iz) to its unique world texel inside the new window.
      const relX = mod(mod(ix.sub(uOrigin.x).sub(uWrap.x), resF).add(resF), resF)
      const relZ = mod(mod(iz.sub(uOrigin.y).sub(uWrap.y), resF).add(resF), resF)
      const wTexX = uOrigin.x.add(relX).toVar()
      const wTexZ = uOrigin.y.add(relZ).toVar()

      // Auto-zero newly exposed toroidal edge strips (or full clear on init/world switch/teleport).
      const exposed = uWrap.w.greaterThan(0.5)
        .or(wTexX.lessThan(uOrigin.z))
        .or(wTexX.greaterThanEqual(uOrigin.z.add(resF)))
        .or(wTexZ.lessThan(uOrigin.w))
        .or(wTexZ.greaterThanEqual(uOrigin.w.add(resF)))

      const cur = vec4(0).toVar()
      If(exposed.not(), () => {
        const rg: N = unpackHalf2x16(fieldStorage.element(base))
        const ba: N = unpackHalf2x16(fieldStorage.element(base.add(int(1))))
        cur.assign(vec4(rg.x, rg.y, ba.x, ba.y))
      })

      // Half-float banked snow relaxation & crust formation (dt = 0 => uDecay.x === 0 => exact no-op).
      const spend = uDecay.x
      If(spend.greaterThan(0), () => {
        const nextDepth = max(float(0), cur.x.sub(spend.mul(0.55)))
        const nextBerm = max(float(0), cur.y.sub(spend.mul(0.95)))
        const nextComp = max(float(0), cur.z.sub(spend.mul(0.45)))
        const freezeGain = smoothstep(0.25, 0.75, cur.z).mul(spend.mul(0.65))
        const nextCrust = clamp(cur.w.add(freezeGain).sub(spend.mul(0.32)), float(0), float(1))
        cur.assign(vec4(nextDepth, nextBerm, nextComp, nextCrust))
      })

      // r0 = endpoints, r1 = (half width, depth, berm, compression), r2 = (heading, length pad, sole side).
      // A zero side preserves the continuous wheel brush. Both feet use discrete heel to ball segments.
      const brushCount = uWrap.z.toInt()
      If(brushCount.greaterThan(0), () => {
        const worldXZ = vec2(wTexX.add(0.5), wTexZ.add(0.5)).mul(SNOW_DEFORM_TEXEL).toVar()
        const depth = cur.x.toVar()
        const berm = cur.y.toVar()
        const comp = cur.z.toVar()
        const crust = cur.w.toVar()
        Loop({ start: 0, end: brushCount, type: 'int', condition: '<', name: 'snowBrush' } as never, (inputs: unknown) => {
          const bIdx = (inputs as { snowBrush: N }).snowBrush
          const bBase = bIdx.mul(int(3))
          const r0 = brushStorage.element(bBase).toVar()
          const r1 = brushStorage.element(bBase.add(int(1))).toVar()
          const r2 = brushStorage.element(bBase.add(int(2))).toVar()
          const a = r0.xy
          const ab = r0.zw.sub(a).toVar()
          const ap = worldXZ.sub(a).toVar()
          const abLen2 = dot(ab, ab).toVar()
          const abLen = abLen2.sqrt().toVar()
          const tSeg = clamp(dot(ap, ab).div(max(float(1e-5), abLen2)), float(0), float(1))
          const closest = a.add(ab.mul(tSeg))
          const delta = worldXZ.sub(closest).toVar()
          const fwd = r2.xy
          const dir = select(abLen.greaterThan(1e-4), ab.div(max(float(1e-4), abLen)), fwd).toVar()
          const side = vec2(dir.y.negate(), dir.x)
          // Project onto wheel heading so elongated track pods carve continuous strips.
          const along = dot(delta, fwd)
          const clampedAlong = clamp(along, r2.z.negate(), r2.z)
          const effDelta = delta.sub(fwd.mul(clampedAlong)).toVar()
          const dist = dot(effDelta, effDelta).sqrt().toVar()
          const sole = r2.w.notEqual(0)
          const s = dist.div(r1.x).toVar()
          If(sole.and(s.lessThan(1.90)), () => {
            // A narrow heel spills out into a broad toe pad. Tuck the arch into
            // the inside edge, mirrored for opposite feet, within the same brush.
            const arch = tSeg.mul(float(1).sub(tSeg)).mul(4)
            const inside = smoothstep(-0.4, 0.4, dot(delta, side).mul(r2.w).negate().div(r1.x))
            const width = mix(float(.78), float(1), tSeg).sub(arch.mul(inside).mul(.27))
            s.assign(s.div(width))
          })

          If(s.lessThan(1.90), () => {
            // Trough depression inside s < 1.0: smooth U-shaped bowl, 100% bulldozing prior berms in core.
            If(s.lessThan(1.0), () => {
              const u = float(1).sub(s.mul(s))
              const pad = float(1).sub(smoothstep(.36, 1, s))
              const bowl = select(sole, pad, u.mul(u)).toVar()
              const wantDepth = r1.y.mul(bowl)
              const pushed = max(float(0), wantDepth.sub(depth))
              depth.assign(max(depth, wantDepth))
              // Suppress displaced snow once, after all overlapping brushes.
              comp.assign(max(comp, r1.w.mul(bowl)))
              crust.assign(crust.mul(float(1).sub(smoothstep(0.02, 0.20, pushed).mul(0.65))))
            })
            // Lateral displaced berm ridge flanking the trough (0.75 < s < 1.88), suppressing trailing dams.
            If(s.greaterThan(0.75), () => {
              const latCos = abs(dot(effDelta, side)).div(max(float(1e-4), dist)).toVar()
              const ahead = dot(effDelta, dir)
              const sideWeight = select(
                ahead.lessThan(0),
                latCos.mul(latCos),
                mix(float(0.25), float(1.0), latCos),
              )
              const rimDist = s.sub(1.10).div(0.24)
              // Foot pressure displaces snow around the whole pad, including the toe.
              const rim = exp(rimDist.mul(rimDist).negate()).mul(select(sole, float(1), sideWeight))
              const addBerm = r1.z.mul(rim)
              berm.assign(max(berm, addBerm))
            })
          })
        })
        // Idempotent ceiling, independent of pass count and brush order.
        const free = float(1).sub(smoothstep(0, 0.30, depth))
        cur.assign(vec4(depth, min(berm, free), comp, crust))
      })

      fieldStorage.element(base).assign(packHalf2x16(cur.xy) as N)
      fieldStorage.element(base.add(int(1))).assign(packHalf2x16(cur.zw) as N)
    })()

    const groups = SNOW_DEFORM_RES / WORKGROUP_SIDE
    this.simPass = body.compute([groups, groups, 1], [WORKGROUP_SIDE, WORKGROUP_SIDE, 1])
    this.needsClear = true
  }

  /** Shift toroidal origin cleanly across Mira's world-wrap seam (`dx`, `dz` m). */
  shiftTile(dx: number, dz: number): boolean {
    if (this.disposed || !Number.isFinite(dx + dz)) return false
    const tx = Math.round(dx / SNOW_DEFORM_TEXEL)
    const tz = Math.round(dz / SNOW_DEFORM_TEXEL)
    if (Math.abs(tx * SNOW_DEFORM_TEXEL - dx) > 1e-3 || Math.abs(tz * SNOW_DEFORM_TEXEL - dz) > 1e-3) {
      this.needsClear = true
      return false
    }
    if (Number.isFinite(this.originTexX)) this.originTexX += tx
    if (Number.isFinite(this.originTexZ)) this.originTexZ += tz
    this._centerX += tx * SNOW_DEFORM_TEXEL
    this._centerZ += tz * SNOW_DEFORM_TEXEL
    this.wrapOffsetTexX = wrapMod(this.wrapOffsetTexX - tx, SNOW_DEFORM_RES)
    this.wrapOffsetTexZ = wrapMod(this.wrapOffsetTexZ - tz, SNOW_DEFORM_RES)
    uDeformWindow.value.set(this._centerX, this._centerZ, this.wrapOffsetTexX, this.wrapOffsetTexZ)
    return true
  }

  /** Clear all stored snow tracks (e.g. on planet/seed rebuild). */
  clear(): void {
    this.needsClear = true
    this.originTexX = NaN
    this.originTexZ = NaN
    this.wrapOffsetTexX = 0
    this.wrapOffsetTexZ = 0
    this.bank.accum = 0
    this.steps = undefined
  }

  /**
   * Release compute/brush GPU resources while leaving this manager reusable on a future snow world.
   * Preserves `sharedFieldBuffer` whenever a live terrain shader still holds `sharedReadNode`
   * (same-size world switches like Glacial -> Desert -> Glacial reuse `ClipmapField`), unless
   * `forceReleaseShared` is true (full terrain teardown in `dispose()`).
   */
  releaseTargets(forceReleaseShared = false): void {
    this._active = false
    uDeformParams.value.x = 0
    if (this.simPass) {
      ;(this.simPass as { dispose?: () => void }).dispose?.()
      this.simPass = null
    }
    if (this.brushBuffer) {
      ;(this.brushBuffer as THREE.StorageBufferAttribute & { dispose?: () => void }).dispose?.()
      this.brushBuffer = null
    }
    this.brushData = null
    this.fieldBuffer = null
    const dropShared = forceReleaseShared || !sharedBoundByShader
    if (dropShared) {
      releaseSharedFieldBuffer()
      this._vramBytes = 0
    } else {
      this._vramBytes = sharedFieldBuffer ? SNOW_DEFORM_WORDS * 4 : 0
    }
    this._brushesLastFrame = 0
    this.clear()
  }

  /**
   * Advance the toroidal snow deformation buffer by one frame.
   * No-op with 0 B VRAM and 0.0 ms GPU cost when ineligible (`?snowDeform=1` off, Mobile, WebGL 2,
   * Low/Medium desktop, or non-Glacial/Alpine biome).
   */
  update(
    renderer: THREE.WebGPURenderer | null | undefined,
    dt: number,
    camX: number,
    camZ: number,
    look: number,
    vehicles: readonly SnowDeformVehicle[],
    groundAt: (x: number, z: number) => number,
    isSnowAt: SnowTest,
    windStrength = 0,
    storm = 0,
    family?: Family,
    worldSize = 0,
  ): void {
    if (this.disposed) return
    const webgpu = Boolean((renderer as { backend?: { isWebGPUBackend?: boolean } } | null | undefined)?.backend?.isWebGPUBackend)
    if (!snowDeformEligible(look, webgpu)) {
      if (this._vramBytes > 0 || this._active) this.releaseTargets(false)
      return
    }
    if (!renderer || !Number.isFinite(camX + camZ)) return
    const computeFn = (renderer as unknown as { compute?: (node: unknown) => void }).compute
    if (typeof computeFn !== 'function') return

    this.ensureGpuResources()
    this._active = true
    uDeformParams.value.x = 1

    const halfTex = SNOW_DEFORM_RES >> 1
    const nextOriginX = Math.floor(camX / SNOW_DEFORM_TEXEL) - halfTex
    const nextOriginZ = Math.floor(camZ / SNOW_DEFORM_TEXEL) - halfTex
    const prevOriginX = Number.isFinite(this.originTexX) ? this.originTexX : nextOriginX
    const prevOriginZ = Number.isFinite(this.originTexZ) ? this.originTexZ : nextOriginZ
    const dTexX = Math.abs(nextOriginX - prevOriginX)
    const dTexZ = Math.abs(nextOriginZ - prevOriginZ)
    const scrolled = dTexX > 0 || dTexZ > 0
    if (dTexX > TELEPORT_TEXELS || dTexZ > TELEPORT_TEXELS) this.needsClear = true

    this.originTexX = nextOriginX
    this.originTexZ = nextOriginZ
    this._centerX = (nextOriginX + halfTex) * SNOW_DEFORM_TEXEL
    this._centerZ = (nextOriginZ + halfTex) * SNOW_DEFORM_TEXEL
    uDeformWindow.value.set(this._centerX, this._centerZ, this.wrapOffsetTexX, this.wrapOffsetTexZ)

    // Collect generic wheel contact patches via wheelFootprints / Vehicle.getWaterWheels.
    let printCount = 0
    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i]
      if (!v.body.isValid()) continue
      const wheels = v.getWaterWheels?.()
      if (!wheels || wheels.length === 0) continue
      const p = v.body.translation()
      if (Math.abs(p.x - this._centerX) > SNOW_DEFORM_HALF + 8 || Math.abs(p.z - this._centerZ) > SNOW_DEFORM_HALF + 8) continue
      const q = v.body.rotation()
      const vel = v.body.linvel()
      const spd = Math.hypot(vel.x, vel.z)
      let tx = 0, tz = -1
      if (spd > 0.25) { tx = vel.x / spd; tz = vel.z / spd }
      else {
        const fx = -2 * (q.x * q.z + q.w * q.y), fz = -(1 - 2 * (q.x * q.x + q.y * q.y))
        const fl = Math.hypot(fx, fz)
        if (fl > 1e-6) { tx = fx / fl; tz = fz / fl }
      }
      const trail = wheelTrail(wheels.length, this.trails.get(v))
      this.trails.set(v, trail)
      let printWheels: readonly PrintWheel[]
      let needsWidth = false
      for (let wi = 0; wi < wheels.length; wi++) {
        if (wheels[wi].width === undefined) { needsWidth = true; break }
      }
      if (!needsWidth) {
        printWheels = wheels as readonly PrintWheel[]
      } else {
        while (this.wheelScratch.length < wheels.length) {
          this.wheelScratch.push({ x: 0, y: 0, z: 0, radius: 0, width: 0.42 })
        }
        // Keep the scratch array at its high water mark. Only the current wheels
        // may stamp, so mark unused entries invalid.
        for (let wi = wheels.length; wi < this.wheelScratch.length; wi++) this.wheelScratch[wi].x = NaN
        for (let wi = 0; wi < wheels.length; wi++) {
          const src = wheels[wi]
          const dst = this.wheelScratch[wi]
          dst.x = src.x; dst.y = src.y; dst.z = src.z
          dst.radius = src.radius; dst.width = src.width ?? 0.42; dst.length = src.length
        }
        printWheels = this.wheelScratch
      }
      printCount += wheelFootprints(p, q, printWheels, groundAt, tx, tz, trail, this.prints, printCount, 0.6, 0, SNOW_DEFORM_TEXEL)
      if (printCount >= SNOW_DEFORM_MAX_BRUSHES) break
    }

    const bd = this.brushData!
    let brushCount = 0
    for (let i = 0; i < printCount && brushCount < SNOW_DEFORM_MAX_BRUSHES; i++) {
      const fp = this.prints[i]
      if (!isSnowAt(fp.x, fp.z)) continue
      const segDx = fp.x - fp.px, segDz = fp.z - fp.pz
      const segDist = Math.hypot(segDx, segDz)
      // Clamp teleport jumps so a respawn never draws a stripe across the snowfield.
      const ax = segDist > 4 ? fp.x : fp.px
      const az = segDist > 4 ? fp.z : fp.pz
      const rutHalfWidth = Math.min(0.85, fp.halfWidth)
      const depthTarget = 0.72 * fp.w
      const bermGain = 0.23 * fp.w
      const compGain = Math.min(1, 0.85 * fp.w)
      const lenPad = Math.max(0, fp.halfLength - fp.halfWidth)

      const base = brushCount * 12
      bd[base] = ax; bd[base + 1] = az; bd[base + 2] = fp.x; bd[base + 3] = fp.z
      bd[base + 4] = rutHalfWidth; bd[base + 5] = depthTarget; bd[base + 6] = bermGain; bd[base + 7] = compGain
      bd[base + 8] = fp.fx; bd[base + 9] = fp.fz; bd[base + 10] = lenPad; bd[base + 11] = 0
      brushCount++
    }
    if (look === LOOK_GLACIAL && family?.visitYetiFeet && dt > 0 && Number.isFinite(dt)) {
      this.steps ??= new SnowSteps(bd)
      brushCount = this.steps.append(family, brushCount, this._centerX, this._centerZ, worldSize, groundAt, isSnowAt)
    }
    this._brushesLastFrame = brushCount

    const refillRate = BASE_REFILL_RATE * (1 + Math.max(0, windStrength) * 2.2 + Math.max(0, storm) * 2.8)
    const spend = bankRefillStep(this.bank, dt, refillRate)

    if (!this.needsClear && !scrolled && brushCount === 0 && spend === 0) {
      this._skippedPasses++
      return
    }

    if (brushCount > 0 && this.brushBuffer) this.brushBuffer.needsUpdate = true

    this.uSimOrigin.value.set(this.originTexX, this.originTexZ, prevOriginX, prevOriginZ)
    this.uSimWrap.value.set(this.wrapOffsetTexX, this.wrapOffsetTexZ, brushCount, this.needsClear ? 1 : 0)
    this.uSimDecay.value.set(spend, 0, 0, 0)

    computeFn.call(renderer, this.simPass)

    this.needsClear = false
    this._passes++
  }

  /** Permanently dispose GPU resources on terrain teardown (zero VRAM leak). */
  dispose(): void {
    this.disposed = true
    this.releaseTargets(true)
    if (activeInstance === this) activeInstance = null
  }
}
