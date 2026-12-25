/**
 * Procedural deep-sea hydrothermal vent ecosystem (#694):
 *   1. Glowing magma/mineral throat embers recessed inside each chimney rim (`vent-embers`).
 *   2. Continuous rising translucent shimmering bubble plumes (`vent-bubbles`).
 *   3. Swaying bioluminescent giant hydrothermal tube-worm clusters rooted around each vent mound (`vent-tubeworms`).
 *   4. Vent shrimp grazing on mineral lips and lantern minnows schooling in the warm plume (`vent-creatures`).
 *
 * 100% procedural geometry and TSL node materials (zero baked meshes, zero bitmaps, zero extra passes).
 * Strictly open-ocean gated via the ThermalVent sites placed by `thermalVents.ts` (#689).
 * WGSL f16/f32 and GLSL clean, <= 8 vertex buffers per mesh, mobile shadow-free for steady 60 FPS.
 */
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
  max,
  mix,
  normalize,
  positionLocal,
  positionPrevious,
  pow,
  renderGroup,
  sin,
  smoothstep,
  uint,
  uniform,
  uniformArray,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import type { RAPIER } from '../../core/physics'
import { registerPrePassSkip } from '../../core/prePassSkip'
import { resolvedQualityProfile } from '../../core/quality'
import { scenerySpringPhysics } from '../../../shared/previewParams'
import { applyCurve } from '../curve'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { curveOntoSpring } from './mushroomBendNode'
import { waterTime } from '../water/seaWaves'
import { nightVisNode } from './bioGlow'
import { minnowEye, shrimpEye, ventWorm, type VentDetail } from './ventShapes'
import { chooseVentDetail, FIELD_CAPACITY, ventField, ventRow, ventVisitors, type FieldSite } from './ventField'
import type { TerrainMaterial } from './material'
import { BED_ROUGHNESS, bedShareNode, blendU } from './vegBlend'
import { hash2 } from './noise'
import { chainShape, geometryPoints, plantChain, plantChainContact, type ChainShape } from './plantChain'
import type { HeightSampler } from './sampler'
import { SpringFlora } from './springFlora'
import { collectVentMouths, CHIMNEY_PIPES, type ThermalVent, type VentMouth } from './thermalVents'

const INV_U32 = 1 / 4294967296
const MAX_ACTIVE_VENTS_DESKTOP = FIELD_CAPACITY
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
  /** Stable legacy tint lanes now carry individual tempo, phase, school phase and species. */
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
  field?: FieldSite[],
  mouthLights?: Float32Array,
): VentEcosystemLayout {
  const activeIndices: number[] = []
  const embers: VentEmberSample[] = []
  const bubbles: VentBubbleSample[] = []
  const worms: VentWormSample[] = []
  const creatures: VentCreatureSample[] = []
  const bubbleTarget = mobile ? BUBBLES_PER_VENT_MOBILE : BUBBLES_PER_VENT_DESKTOP
  const wormTarget = mobile ? WORMS_PER_VENT_MOBILE : WORMS_PER_VENT_DESKTOP
  const creatureTarget = mobile ? CREATURES_PER_VENT_MOBILE : CREATURES_PER_VENT_DESKTOP

  const mouths: VentMouth[] = []
  for (let ni = 0; ni < nearby.length; ni++) {
    const { site, index, wx, wz } = nearby[ni]
    const wormStart = worms.length, swimmerStart = creatures.length
    activeIndices.push(index)
    const seed = ventSeed(site)
    mouths.length = 0
    collectVentMouths(site, wx, wz, sampler, mouths)

    // 1. Throat embers inside every submerged chimney rim (seed-keyed phase, never flat array index).
    for (let mi = 0; mi < mouths.length; mi++) {
      const m = mouths[mi]
      // Keep one fixed group per site even when a mouth is above water.
      // A missing ember must never move the next site's light into this one.
      if (mouthLights) {
        const k = 4 * (ni * CHIMNEY_PIPES.length + mi)
        mouthLights[k] = m.x
        mouthLights[k + 1] = m.y + .02
        mouthLights[k + 2] = m.z
        mouthLights[k + 3] = m.y >= sea - .5 ? 0 : m.radius / .34
      }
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
      const cr = 2.78 + .81 * unit(hash2(clump, 79, seed))
      const rank = Math.floor(wi / clumpCount)
      const subA = ca + 2.4 * rank + .27 * unit(hash2(wi, 83, seed))
      const subR = .144 * Math.sqrt(rank) + .023 * unit(hash2(wi, 89, seed))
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
        leanX: Math.cos(subA) * subR * .66,
        leanZ: Math.sin(subA) * subR * .66,
        phase: unit(hash2(wi, 43, seed)) * Math.PI * 2,
        ventSeed: seed,
      })
    }

    // Same first four pairs on both profiles. The two members share no pose or clock phase.
    const school = unit(hash2(0, 147, seed)) * Math.PI * 2
    const dir = seed & 1 ? -1 : 1
    if (sea > site.y + 2.5) for (let ci = 0; ci < creatureTarget; ci++) {
      const shrimp = ci % 2 === 0
      const rank = ci >> 1
      const size = unit(hash2(ci, 53, seed))
      const habit = unit(hash2(ci, 59, seed))
      const phase = unit(hash2(ci, 61, seed)) * Math.PI * 2
      const scale = shrimp ? .52 + .21 * size : .78 + .34 * size
      const height = shrimp ? .695 + .094 * (rank % 3) + .025 * habit : 1
      // Use the smoker's curved centreline and fluted radius at the feeding ledge.
      const yaw = site.height * 3
      const angle = school + (rank % 3 - 1) * .71 + Math.floor(rank / 3) * 2.22
      // The head is forward along the tangent. Sample the rock under the eye
      // and feeding legs, since a ridge there can be a whole head above the flank.
      let radius = 2.25 + (rank % 3) * .49 + .19 * habit
      if (shrimp) {
        const ledge = .49 + (height < .79 ? (.79 - height) * .08 / .23 : (height - .79) * .04 / .16)
        const offset = .22 * scale
        const contact = angle + yaw + Math.asin(offset / ledge)
        const rib = 1 + .09 * Math.cos(7 * contact + height) + .05 * Math.sin(3 * contact - 2 * height)
        radius = Math.sqrt((ledge * rib) ** 2 - offset ** 2) + scale * .36
      }
      const bend = .22 * height * height
      creatures.push({
        cx: wx + (shrimp ? Math.cos(yaw) * bend : 0),
        cy: Math.min(sea - 1.42, site.y + (shrimp ? height * site.height :
          site.height + .45 + (rank % 3 - 1) * .37 + .14 * habit)),
        cz: wz + (shrimp ? -Math.sin(yaw) * bend : 0),
        radius,
        bobAmp: shrimp ? .037 : .21 + .12 * habit,
        scale, speed: shrimp ? .5 + habit * .34 : dir * .37,
        phase: shrimp ? angle : school - dir * (.35 * Math.floor(rank / 3) + .12 * (rank % 3)),
        r: habit, g: phase, b: school,
        figureEight: shrimp ? 0 : 1,
        ventSeed: seed,
      })
    }
    field?.push({ x: wx, y: site.y + site.height * .6, z: wz, wormStart, swimmerStart,
      wormCount: worms.length - wormStart, swimmerCount: creatures.length - swimmerStart, detail: 2 })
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

export function buildTubeWormBaseGeometry(): T.BufferGeometry {
  return ventWorm(0, false)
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

type VentKind = 'shrimp' | 'minnow' | 'worm'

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
  private readonly field: FieldSite[] = []
  private readonly worms = ventField(true)
  private readonly swimmers = ventField(false)
  private readonly visitors = new Float32Array(FIELD_CAPACITY * 4)
  private readonly mouthLights = new Float32Array(MAX_EMBERS * 4)
  private readonly clock = uniform(0)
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

  constructor(scene: T.Scene, world?: RAPIER.World, look: TerrainMaterial | null = null, staged = false) {
    const time = this.clock
    // Keep fractional seconds on an epoch-sized server clock. Whole cycles across
    // the window make shader motion continuous when the 256 second window wraps.
    const wave = (rate: number) => time.mul(Math.round(rate * 256 / (2 * Math.PI)) * 2 * Math.PI / 256)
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
      .add(sin(wave(2.1).add(ePh.x)).mul(0.24))
      .add(sin(wave(5.3).add(ePh.x.mul(2.7))).mul(0.12))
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
    const bLife = fract(time.mul(bParam.y.mul(256).round().div(256)).add(bParam.x)).toVar()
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
    const bSquish = sin(wave(9.5).add(bParam.x.mul(17.0))).mul(0.11)
    const axes = vec3(bSquish.add(1.08), float(.86).sub(bSquish), bSquish.add(1.08))
    // Keep the 80 triangle hull just outside the moving ellipsoid. The ray
    // through each pixel finds the round boundary, even between mesh vertices.
    const hull = attribute('position', 'vec3').mul(1.08)
    const bLocal = hull.mul(axes).mul(bRad)
    const bWorldCenter = vec3(bOrig.x.add(bOffX), bOrig.y.add(bAscent), bOrig.z.add(bOffZ))
    const bWorldPos = bWorldCenter.add(bLocal)
    this.bubbleMat.positionNode = bWorldPos
    const bViewDirV = cameraPosition.sub(bWorldPos).toVarying('vBubbleView')
    const bHullV = hull.toVarying('vBubbleHull')
    const bAxesV = axes.toVarying('vBubbleAxes')
    const bLifeV = bLife.toVarying('vBubbleLife')
    const bClear = smoothstep(1.7, 3.8, cameraPosition.sub(bWorldCenter).length()).toVarying('vBubbleClear')
    const ray = normalize(bViewDirV.div(bAxesV))
    const closest = bHullV.sub(ray.mul(dot(ray, bHullV)))
    const depthSq = dot(closest, closest).oneMinus()
    const bN = normalize(closest.add(ray.mul(depthSq.max(0).sqrt())).div(bAxesV))
    const bV = normalize(bViewDirV)
    const bNdotV = clamp(dot(bN, bV).abs(), float(0.0), float(1.0))
    const bFresnel = pow(float(1.0).sub(bNdotV), float(3.6))
    const bLightDir = normalize(vec3(0.28, 0.92, 0.25))
    const bHalf = normalize(bLightDir.add(bV))
    const bSpec = pow(max(dot(bN, bHalf), float(0.0)), float(26.0))
    // Warm hydrothermal orange under-glow near the chimney throat blending to pearlescent aqua above.
    const bThroatWarm = float(1.0).sub(smoothstep(float(0.0), float(0.42), bLifeV))
    const bRimTint = mix(vec3(0.74, 0.96, 1.0), vec3(1.0, 0.68, 0.34), bThroatWarm.mul(0.82))
    const bCol = bRimTint.mul(float(0.75).add(bFresnel.mul(1.45))).add(vec3(1.0, 0.99, 0.96).mul(bSpec.mul(1.85)))
    const bAlpha = clamp(float(.032).add(bFresnel.mul(.59)).add(bSpec.mul(.28)), float(0), float(.72))
      .mul(smoothstep(0, .035, depthSq)).mul(bClear)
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
    // Always under water: seen from above, the plume draws before the surface so the water
    // refracts, tints and absorbs it; from below it draws as it is. Unregistered, its order 2
    // drew it crisp on top of the sea (#736, the owner's screenshot on Archipelago 8526).
    registerAcrossWater(this.bubbleMesh, 'below')
    this.unskip.push(registerPrePassSkip(scene, this.bubbleMesh))

    // ---- 3. Giant hydrothermal tube-worm clusters (`vent-tubeworms`, 6 vertex buffers) ----
    this.wormGeom = this.worms.geometry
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
    const wOrig = ventRow(this.wormOrigin.array, this.worms.index) // x, y, z, height
    const wPose = ventRow(this.wormPose.array, this.worms.index) // yaw, leanX, leanZ, phase
    const wPart = this.worms.part
    const plume = wPart.z.greaterThan(0).select(1, 0)
    const living = wPart.z.greaterThanEqual(0).select(1, 0)
    const guest = ventRow(this.visitors, this.worms.vent)
    const nearby = smoothstep(2, 6, guest.xyz.sub(wOrig.xyz).length()).oneMinus()
    const delay = wPose.w.mul(.08)
    const elapsed = guest.w.sub(1).sub(delay)
    const returnTime = sin(wPose.w.mul(3)).mul(.41).add(2.47)
    const gillRetraction = smoothstep(0, .32, elapsed).mul(smoothstep(.71, returnTime, elapsed).oneMinus())
      .mul(nearby).mul(plume)
    const wCy = cos(wPose.x).toVar()
    const wSy = sin(wPose.x).toVar()
    const uUnitNeck = float(Math.max(0.05, this.wormChainShape.neck))
    const wormSlotsU = this.wormChainSlotsU
    this.wormMat.positionNode = Fn((_: unknown[], builder: N) => {
      const wDist = vec3(wOrig.x, wOrig.y, wOrig.z).sub(cameraPosition).length()
      const wEdgeFade = float(1.0).sub(smoothstep(uFadeRange.x, uFadeRange.y, wDist)).mul(this.worms.valid)
      const wH = wOrig.w.mul(wEdgeFade)
      const wGirth = float(0.62).add(wOrig.w.mul(0.32)).mul(wEdgeFade)
      // Fold the combs in toward their keel and draw the whole plume through
      // the open lip. Use that shortened height on the spring curve as well.
      const reach = smoothstep(.71, 1, wPart.x).mul(plume)
      const opening = sin(wave(.93).add(wPose.w)).mul(.27).add(.93)
      const width = gillRetraction.mul(.88).oneMinus()
      const wLx = positionLocal.x.sub(.015).mul(width).add(.015).mul(wGirth)
      const h = mix(positionLocal.y, float(.696), gillRetraction)
      const wLy = h.mul(wH)
      const wLz = positionLocal.z.mul(width).mul(mix(float(1), opening, reach)).mul(wGirth)
      const wRx = wLx.mul(wCy).sub(wLz.mul(wSy))
      const wRz = wLx.mul(wSy).add(wLz.mul(wCy))
      const localP = vec3(wRx, wLy, wRz).toVar()
      const found = vec4(0, 0, 0, -1).toVar()
      const idx = float(this.worms.index).toVar()
      Loop(WORM_CHAIN_SLOTS, ({ i }: { i: N }) => {
        const slot = wormSlotsU.element(i)
        If(slot.w.equal(idx), () => { found.assign(slot) })
      })
      const springBend = float(0).toVar()
      If(found.z.greaterThan(0).and(wEdgeFade.greaterThan(0.01)).and(living.greaterThan(0)), () => {
        const angle = found.xy.length().toVar()
        springBend.assign(angle)
        const dir = found.xy.div(max(angle, 1e-6)).toVar()
        const column = vec3(dir.x.mul(sin(angle)), cos(angle), dir.y.mul(sin(angle))).mul(found.z.mul(wEdgeFade).div(uUnitNeck))
        curveOntoSpring(localP, h.div(uUnitNeck).clamp(0, 1), uUnitNeck, true, { column, root: vec3(0, 0, 0), tilted: false })
      })
      const swayKeep = float(1.0).sub(clamp(springBend.mul(0.65), float(0.0), float(0.75)))
      const wBend = h.mul(h).mul(living)
      const wSway = sin(wave(1.85).add(wPose.w)).mul(0.071).mul(swayKeep)
      const wSwayZ = cos(wave(1.42).add(wPose.w.mul(1.3))).mul(0.066).mul(swayKeep)
      const wShiver = sin(wave(5.2).add(wPose.w.mul(2.1)).add(wPart.z)).mul(reach).mul(.012).mul(width).mul(wEdgeFade)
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
    const bed = Fn(() => {
      const tone = vec3(.15, .134, .11).toVar()
      if (look) If(blendU.x.greaterThan(.5).and(plume.lessThan(.5)), () => {
        const at = wOrig.xyz.add(vec3(positionLocal.x, .06, positionLocal.z))
        tone.assign(look.groundBedColour ? look.groundBedColour(at) : look.groundColour(at, float(1), float(0)))
      })
      return tone
    })().toVarying('vVentBed')
    const shell = vec4(wPart.x, wPart.x.mul(wOrig.w).sub(.06), plume, living).toVarying('vVentTube')
    const share = bedShareNode(shell.y, .185)
    const breath = wave(.61).add(wPose.w).add(sin(wave(.26).add(wPose.w.mul(3))).mul(.6))
    const wGlowV = vec2(wPart.y, float(.78).add(sin(breath).mul(.16))
      .mul(gillRetraction.oneMinus()).mul(smoothstep(.2, 1.4, cameraPosition.sub(wOrig.xyz).length()))).toVarying('vWormGlow')
    // Growth rings in the mineral wall, a thin pearl edge where it meets the gills.
    const ridge = smoothstep(.56, .99, cos(shell.x.mul(183).add(sin(shell.x.mul(37)))))
    const lip = smoothstep(.57, .75, shell.x).mul(shell.w)
    const glaze = mix(bed, wColV, lip.mul(.24).add(.34)).mul(ridge.mul(.16).add(.83))
    const tube = mix(glaze, bed, share)
    const gill = attribute('position', 'vec3')
    // Radiate the fine gill lines from the same narrow throat as the geometry.
    const grain = gill.x.sub(.015).mul(164).div(gill.y.sub(.58).max(.12))
      .add(gill.z.mul(114)).toVarying('vGillGrain')
    const fibres = wColV.mul(sin(grain).mul(.19).add(.89))
    this.wormMat.colorNode = mix(tube, fibres, shell.z)
    this.wormMat.roughnessNode = mix(mix(float(BED_ROUGHNESS), float(.37), lip), float(.67), shell.z)
    const tips = smoothstep(.55, .96, wGlowV.x).mul(wGlowV.y)
    this.wormMat.emissiveNode = vec3(1, .098, .041).mul(tips).mul(nightVisNode.mul(.425).add(.02))
    applyCurve(this.wormMat)

    this.wormMesh = new T.Mesh(this.wormGeom, this.wormMat)
    this.wormMesh.name = 'vent-tubeworms'
    this.wormMesh.frustumCulled = false
    this.wormMesh.castShadow = false
    this.wormMesh.receiveShadow = !isMobile
    this.wormMesh.visible = false
    scene.add(this.wormMesh)
    this.unskip.push(registerPrePassSkip(scene, this.wormMesh))

    // ---- 4. Grazing shrimp and schooling lantern minnows (`vent-creatures`) ----
    this.creatureGeom = this.swimmers.geometry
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
    const { index, part, valid } = this.swimmers
    const center = ventRow(this.critCenter.array, index)
    const orbit = ventRow(this.critOrbit.array, index)
    const traits = ventRow(this.critTint.array, index)
    const fish = part.x
    const phase = traits.y
    const local = attribute('position', 'vec3')
    // Integer cycles in the shared window keep the motion continuous at the wrap.
    const cycle = time.mul(2 * Math.PI / 256)
    const beat = cycle.mul(traits.x.mul(113).floor().add(386)).add(phase)
    const hopTime = cycle.mul(orbit.y.mul(30).floor()).add(phase)
    const hop = smoothstep(.92, 1, sin(hopTime))
    const tuck = smoothstep(.968, 1, sin(hopTime.add(.13)))
    const school = cycle.mul(15).mul(orbit.y.sign()).add(orbit.z)
      .add(sin(cycle.mul(9).add(traits.z)).mul(.33))
    const angle = mix(orbit.z.add(sin(hopTime.mul(2)).mul(.037)).add(hop.mul(-.38)), school, fish)
    const radial = vec3(cos(angle), 0, sin(angle))
    const tangent = vec3(radial.z.negate(), 0, radial.x)
    const bob = sin(cycle.mul(31).add(phase)).mul(orbit.w)
    const distance = orbit.x.add(mix(hop.mul(.61), sin(cycle.mul(22).add(phase)).mul(.09), fish))
    const origin = staged ? center.xyz : center.xyz.add(radial.mul(distance)).add(vec3(0, bob.add(hop.mul(fish.oneMinus()).mul(.24)), 0))
    const grazing = radial.mul(-.65).add(tangent.mul(.76)).add(vec3(0, bob.mul(2.4).sub(.21).add(hop.mul(.43)), 0))
    const along = tangent.mul(orbit.y.sign())
    const lookAt = cameraPosition.sub(origin)
    const range = lookAt.length()
    const visitor = ventRow(this.visitors, this.swimmers.vent)
    const target = visitor.xyz.sub(origin)
    const reach = target.length()
    const interest = smoothstep(.83, .97, sin(cycle.mul(18).add(phase)))
      .mul(smoothstep(2, 7, reach).oneMinus()).mul(fish).mul(visitor.w.min(1))
    const glance = target.div(reach.max(.1)).mul(interest.mul(.68))
    const swimming = along.add(glance).add(vec3(0, bob.mul(.28), 0))
    const forward = staged ? vec3(0, 0, 1) : normalize(mix(grazing, swimming, fish).add(vec3(.00001, 0, 0)))
    const horizontal = normalize(vec3(forward.z, 0, forward.x.negate()))
    const roll = staged ? float(0) : fish.mul(sin(cycle.mul(9).add(traits.z)).mul(.14).add(orbit.y.mul(.28)))
    const right = horizontal.mul(cos(roll)).add(cross(forward, horizontal).mul(sin(roll)))
    const up = cross(forward, right)

    // Wave the whole skin, fins and lamps together. Shrimp fold the tail forward and under.
    const tail = smoothstep(-.09, .64, local.z.negate())
    const stroke = sin(beat.sub(tail.mul(4.6)))
    const feeler = part.z.negate().sub(2).max(0)
    const paddle = sin(beat.add(local.z.mul(19))).mul(part.z.max(0))
    const tailCurl = fish.oneMinus().mul(tail).mul(tuck)
    const x = local.x.add(stroke.mul(tail.add(.02)).mul(fish).mul(.126))
      .add(sin(cycle.mul(101).add(phase).add(local.x.mul(8))).mul(feeler).mul(.084))
    const y = local.y.add(paddle.mul(.021)).add(stroke.mul(tail).mul(fish.oneMinus()).mul(.023))
      .sub(tailCurl.mul(.164)).add(cos(beat).mul(feeler).mul(.032))
    const z = local.z.add(tailCurl.mul(tailCurl).mul(.325)).add(paddle.mul(.042).mul(fish.oneMinus()))
    const scale = center.w.mul(valid).mul(smoothstep(uFadeRange.x, uFadeRange.y, range).oneMinus())
    const swimmer = origin.add(right.mul(x).add(up.mul(y)).add(forward.mul(z)).mul(scale))
    this.creatureMat.positionNode = swimmer

    const n = attribute('normal', 'vec3')
    const normal = normalize(right.mul(n.x).add(up.mul(n.y)).add(forward.mul(n.z)))
    const viewNormal = cameraViewMatrix.mul(vec4(normal, 0)).xyz.toVarying('vCritNorm')
    this.creatureMat.normalNode = normalize(viewNormal)
    // Map the iris in rest coordinates, so reducing the dome to a single ring
    // or dropping it altogether leaves the same round pupil on the skin.
    const eyeCenter = mix(vec2(shrimpEye.y, shrimpEye.z), vec2(minnowEye.y, minnowEye.z), fish)
    const eyeRadius = mix(float(shrimpEye.r), float(minnowEye.r), fish)
    const eyeUV = vec3(local.yz.sub(eyeCenter).div(eyeRadius), local.x).toVarying('vVentEye')
    const skin = part.z.greaterThanEqual(-1).and(part.z.lessThanEqual(0)).select(1, 0)
    const pigment = attribute('color', 'vec3').mul(traits.x.mul(.23).add(.86)).toVarying('vVentPigment')
    const surface = vec4(fish, part.y, skin, dot(normal, lookAt.div(range.max(.01))).abs()).toVarying('vVentSkin')
    const d2 = dot(eyeUV.xy, eyeUV.xy)
    const eye = smoothstep(.94, 1.17, d2).oneMinus().mul(surface.z).mul(smoothstep(.016, .047, eyeUV.z.abs()))
    const iris = smoothstep(.41, .54, d2).mul(smoothstep(.66, .94, d2).oneMinus())
    const lens = mix(vec3(.004, .01, .019), vec3(.59, .42, .184), iris)
    const rim = surface.w.oneMinus().clamp(0, 1).pow(3)
    this.creatureMat.colorNode = mix(mix(pigment, vec3(.91, .96, .86), rim.mul(.4)), lens, eye)
    this.creatureMat.roughnessNode = mix(float(.26), float(.095), eye)
    const pulse = sin(cycle.mul(39).add(phase)).mul(.21).add(.7)
      .add(mix(hop, interest, fish).mul(.26)).mul(smoothstep(.18, 1, range)).toVarying('vVentPulse')
    const light = mix(vec3(1, .31, .043), vec3(.17, .84, 1), surface.x)
    // Five small photophores between tail and gill. Measure across the curved
    // flank and along the spine independently of the number of rings drawn.
    const row = local.z.add(.295).div(.11).toVarying('vVentRow')
    const spot = vec2(fract(row).sub(.5).mul(5.9), surface.y.sub(.71).mul(7))
    const lamps = smoothstep(.14, 1, dot(spot, spot)).oneMinus().mul(row.greaterThan(0).and(row.lessThan(5)).select(1, 0))
    const mask = mix(surface.y, lamps, surface.x)
    // Sample the nearest bright face of the cluster at each moving vertex.
    // Overlapping pools cannot add up to a second lamp on the shell.
    const warmth = staged ? float(0) : Fn(() => {
      const best = float(0).toVar()
      const base = this.swimmers.vent.mul(uint(CHIMNEY_PIPES.length))
      Loop(CHIMNEY_PIPES.length, ({ i }: { i: N }) => {
        const mouth = ventRow(this.mouthLights, base.add(uint(i)))
        const toLight = mouth.xyz.sub(swimmer).toVar()
        const r2 = dot(toLight, toLight).toVar()
        const facing = dot(normal, toLight).mul(.67).add(.32).max(.065)
        const falloff = smoothstep(2, 5.76, r2).oneMinus().div(r2.add(.4))
        best.assign(max(best, mouth.w.mul(facing).mul(falloff)))
      })
      return best
    })().toVarying('vVentWarmth')
    const reflected = pigment.mul(vec3(.46, .18, .065)).mul(warmth).mul(eye.oneMinus())
    this.creatureMat.emissiveNode = light.mul(mask).mul(pulse).mul(nightVisNode.mul(2).add(.14)).add(reflected)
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

  /** The lab holds the swimming centre fixed and lets the same skin and light cycles run. */
  static stage(kind: VentKind, detail: VentDetail) {
    const fauna = new VentFauna(new T.Scene(), undefined, null, true)
    const worm = kind === 'worm'
    const minnow = kind === 'minnow'
    const object = worm ? fauna.wormMesh : fauna.creatureMesh
    if (worm) {
      fauna.worms.isolate(detail, false)
      fauna.wormOrigin.setXYZW(0, 0, 0, 0, 1.7)
      fauna.wormPose.setXYZW(0, 0, .018, .03, 1)
    } else {
      fauna.swimmers.isolate(detail, minnow)
      const row = Number(minnow)
      fauna.critCenter.setXYZW(row, 0, 0, 0, minnow ? .96 : .64)
      fauna.critOrbit.setXYZW(row, 0, .67, 0, 0)
      fauna.critTint.setXYZW(row, .53, .61, 1, row)
    }
    object.removeFromParent()
    object.visible = true
    return {
      object,
      setTime(seconds: number) { fauna.clock.value = seconds % 256 },
      dispose() { fauna.dispose() },
    }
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

  private detail(eye: { x: number; y: number; z: number }, mobile: boolean, force = false): void {
    ventVisitors(this.field, this.visitors, waterTime())
    if (chooseVentDetail(this.field, eye, mobile) || force) {
      this.worms.select(this.field, mobile)
      this.swimmers.select(this.field, mobile)
    }
  }

  update(sites: readonly ThermalVent[], eye: { x: number; y: number; z: number }, sampler: HeightSampler, sea: number, enabled: boolean): void {
    if (!Number.isFinite(eye.x + eye.y + eye.z)) return
    const isMobile = resolvedQualityProfile() === 'mobile'
    const enterDist = isMobile ? VENT_ENTER_DIST_MOBILE : VENT_ENTER_DIST_DESKTOP
    this.fadeRange.value.set(enterDist - VENT_FADE_BAND, enterDist)
    this.wormMesh.receiveShadow = !isMobile
    this.creatureMesh.receiveShadow = !isMobile

    // Sample only on a game tick. A paused redraw never samples the live server clock.
    this.clock.value = waterTime() % 256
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
      this.detail(eye, isMobile)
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

    this.field.length = 0
    const layout = buildVentEcosystemFromSelected(selected, sampler, sea, isMobile, this.field, this.mouthLights)
    this.detail(eye, isMobile, true)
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
    this.wormMesh.visible = wCount > 0
    if (wCount > 0) {
      this.wormOrigin.clearUpdateRanges(); this.wormOrigin.addUpdateRange(0, wCount * 4); this.wormOrigin.needsUpdate = true
      this.wormPose.clearUpdateRanges(); this.wormPose.addUpdateRange(0, wCount * 4); this.wormPose.needsUpdate = true
    }
    this.rebuildWormSprings(layout.worms, wCount, sampler.data.size)

    // Stable plan rows for both species. The field selects them by vent and ordinal (#704).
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

/** One life-size specimen, +Z forward and +Y up. Set time in simulation seconds. */
export function stageVent(kind: VentKind, lod: VentDetail) {
  return VentFauna.stage(kind, lod)
}
