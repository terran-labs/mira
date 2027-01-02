/**
 * The Alpine conifer forest, drawn per tree at three discrete levels (issue 762).
 *
 * Every planted fir, hemlock slot (drawn as a pine) and krummholz is assigned one of a
 * handful of grown variants. Each frame the camera moves, the trees near it are sorted
 * by distance: the nearest few get the hero mesh, the rest inside the mid reach get the
 * mid mesh, and every tree beyond is one impostor quad
 * in a single draw. Mid and impostor hand over with a matched screen-door dither.
 * The sun sees a separate set of base crowns, including trees just outside the view.
 *
 * Positions, scales, turns and colliders are the planting's own (trees.ts); only how the
 * trees are drawn changes, so saved worlds load as before.
 */
import * as THREE from 'three/webgpu'
import { defineParam } from '../../../../shared/params'
import { wrapCoord } from '../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { drain, type SliceStep } from '../../../core/sliced'
import { shadowLight } from '../../lowSunShadow'
import { PLANT_SHADOW_LAYER } from '../plantShadows'
import { shadowSlide, slidSphereInView } from '../shadowInView'
import { CONIFER_FADE } from './coniferMaterial'
import { redwoodTree } from '../redwoods/redwoodTree'
import type { RawMesh, Vec } from './coniferTree'
import { geometryFromRaw } from './rawGeometry'
import { behindBoughs, boughsOf, type Boughs, type Stood } from './boughs'
import { CONIFER_VARIANTS, growVariant } from './coniferVariants'
import { takePreparedVariants } from './coniferPrep'
export { CONIFER_VARIANTS, coniferVariant, type ConiferKind, type ConiferVariantDef } from './coniferVariants'
import { bakeImpostorSteps, impostorGeometry, impostorMaterial, type ImpostorAtlas, type ImpostorUniforms, type TwigEdges } from './coniferImpostor'

export const coniferHeroReach = defineParam({
  id: 'trees.coniferHeroReach', label: 'Full detail conifers out to, metres', group: 'Graphics', scope: 'client',
  default: 28, min: 0, max: 60, step: 1,
})
export { riparianShare } from './riparianPlanting'
export const coniferHeroCount = defineParam({
  id: 'trees.coniferHeroCount', label: 'Full detail conifers at most', group: 'Graphics', scope: 'client',
  default: 10, min: 0, max: 24, step: 1,
})
/**
 * Hero conifers with two dark inner layers per bough (desktop); off keeps phones' hero trees
 * at their earlier triangle counts. Read when the world is planted.
 */
export const coniferDeepCrowns = defineParam({
  id: 'trees.coniferDeepCrowns', label: 'Layered interiors in full-detail conifers', group: 'Graphics', scope: 'client', default: true,
})
/** Baked views blended per impostor pixel: 3 turns smoothly, 2 saves two texture reads (phones). Read at the bake. */
export const coniferImpostorViews = defineParam({
  id: 'trees.coniferImpostorViews', label: 'Views blended per distant conifer', group: 'Graphics', scope: 'client',
  default: 3, min: 2, max: 3, step: 1,
})
/** How far the painted sprays break the blocky edge of a distant tree into twigs (#1256). 0 is the plain edge. */
export const coniferTwigEdges = defineParam({
  id: 'trees.coniferTwigEdges', label: 'Twigs on distant tree edges', group: 'Graphics', scope: 'client',
  default: 1, min: 0, max: 1, step: 0.05,
})
/** Light and shade the same sprays draw inside a distant crown, whose picture is too small to hold its leaves (#1498). */
export const coniferTwigShade = defineParam({
  id: 'trees.coniferTwigShade', label: 'Leaves drawn inside distant trees', group: 'Graphics', scope: 'client',
  default: 1, min: 0, max: 1.5, step: 0.05,
})
/** How far the thin parts of distant crowns open to the sky, on top of each kind's own number (ConiferVariantDef.open). */
export const coniferPictureOpen = defineParam({
  id: 'trees.coniferPictureOpen', label: 'Sky through distant trees', group: 'Graphics', scope: 'client',
  default: 1, min: 0.5, max: 3, step: 0.05,
})
/**
 * The leaf sheen on distant crowns, as the share of its full strength that all their leaves give together.
 * Set by the quality table: measured against the real trees, phones need it and desktops do not (#1498).
 */
export const coniferPictureSheen = defineParam({
  id: 'trees.coniferPictureSheen', label: 'Leaf sheen on distant trees', group: 'Graphics', scope: 'client',
  default: 0.25, min: 0, max: 1, step: 0.05,
})
export const coniferMidReach = defineParam({
  id: 'trees.coniferMidReach', label: 'Mesh conifers out to, metres (impostors beyond)', group: 'Graphics', scope: 'client',
  default: 140, min: 30, max: 400, step: 5,
})

/**
 * How far distant conifers are drawn as impostors: the forest's draw distance, at most 1,600 m on
 * phones and 2,000 m on desktop. Impostors are one draw for every tree whatever the reach, so the
 * reach costs only the fragments of small distant quads. Phones had stopped at 760 m times the
 * level's detail share (570 m on Medium, 608 m on High) with no fade, and trees across the valley
 * appeared in one frame as the owner drove towards them (issue 762, 20 December 2026).
 */
/** Metres over which a conifer hands over between its mesh and its impostor (both dissolve across it). */
export const CONIFER_HANDOVER_BAND = 20
/**
 * A phone's band: a seventh of its mesh reach, 6 m at the least and the desktop's 20 m at the most.
 *
 * Across the band a tree is drawn twice, and how much of the screen that covers goes as the band's
 * width over its distance. At a phone's 42 m reach a 20 m band stood a redwood grove's trees over
 * 0.66 to 1.99 screens in both forms at once, against 0.05 to 0.22 on a desktop at 140 m (the grove
 * film, 24 December 2026), on a level already over its GPU budget (docs/PERFORMANCE-STANDARDS.md).
 * A seventh is the desktop's own ratio. What it costs the look: a tree changes form across 6 m of
 * driving in place of 20, a quicker dissolve.
 */
/**
 * A phone's handover band: a sixth of its mesh reach, 8 m at the least and the desktop's 20 m at
 * the most (#1109). Across it the distant picture arrives in full over the first half while the 3D
 * mesh stays whole, then the 3D mesh dissolves out over the second half while the picture is whole.
 * Eight metres gives 4 m per half on Medium (42 m reach) without dragging a whole grove into both
 * forms at once (20 m did, on 24 December 2026).
 */
export const CONIFER_PHONE_BAND = { share: 1 / 6, least: 8 } as const
export function coniferHandoverBand(mobile: boolean, midReach: number): number {
  if (!mobile) return CONIFER_HANDOVER_BAND
  return Math.min(CONIFER_HANDOVER_BAND, Math.max(CONIFER_PHONE_BAND.least, midReach * CONIFER_PHONE_BAND.share))
}

export const IMPOSTOR_FAR = { mobile: 1600, desktop: 2600 } as const
export function coniferImpostorFar(mobile: boolean, drawDistance: number): number {
  return Math.min(drawDistance, mobile ? IMPOSTOR_FAR.mobile : IMPOSTOR_FAR.desktop)
}

/**
 * Metres out to which conifers cast sun and moon shadows. Desktop keeps the full level reach;
 * phones match Mobile Medium's short mesh reach (28 m at Medium, 40 m at High, 60 m above) so
 * dense fir stands outside the foreground do not rasterise alpha-tested cards into both shadow
 * cascades (#1193).
 */
export function coniferShadowReach(mobile: boolean, shadowLevel: number, midReach: number): number {
  if (shadowLevel <= 0) return 0
  const desktop = 26 + 24 * shadowLevel
  if (!mobile) return desktop
  return Math.min(desktop, midReach <= 50 ? 28 : 20 + 20 * shadowLevel)
}

/**
 * Whether distant conifer impostor quads should sample the sun/moon shadow map. On Mobile Medium,
 * land shadows and cloud shadows are off and tree/vehicle shadows end well inside the mesh reach,
 * so disabling shadow reception on impostors skips 10 CSM taps per pixel across hundreds of
 * overlapping billboards with no visual change (#1193).
 */
export function coniferImpostorsReceiveShadow(mobile: boolean, shadowReach: number, midReach: number,
  landShadow: boolean, cloudShadows: boolean): boolean {
  if (!mobile) return true
  return landShadow || cloudShadows || shadowReach > midReach
}

export interface PlantedConifer { x: number; y: number; z: number; yaw: number; girth: number; height: number; tint: number; variant: number }

/**
 * A variant's meshes. `base` is drawn for every tree inside the mesh reach, near ones
 * included; `detail`, where there is one, is drawn on top of it for near trees and fades in
 * by distance, so a tree gains sprays as you approach and never rearranges them.
 */
interface Built {
  /** Untrimmed redwood cards transferred by the worker for the first bake only. */
  picture?: RawMesh
  flatShadow?: THREE.BufferGeometry
  desktopPine?: THREE.BufferGeometry
  base: THREE.BufferGeometry; detail: THREE.BufferGeometry | null; radius: number; centerY: number
  /** Tight horizontal bounding radius and vertical span at unit scale, for exact shadow-reach culling (#1193). */
  horizRadius: number; minY: number; maxY: number; top: number
  /** A light mesh drawn from the level's mesh reach out to `farReach` (a giant redwood), or none. */
  far: THREE.BufferGeometry | null; farReach: number
  /** Mesh only out to this (a fallen log): no impostor. 0 for a variant that has a picture. */
  meshOnly: number
  /** Where its needles hang, counted the first time a view is asked for (`boughsNear`). */
  boughs?: Boughs
  /** The variant's own mesh is kept out to this where the level's mesh reach is shorter, or 0. */
  meshReach: number
  /** How far from its axis the trunk stands at the soil, root flare and all (metres at unit scale, #1067). */
  trunk: number
}
/** Widest horizontal reach of a geometry from its trunk axis at unit scale. */
function maxHorizRadius(geo: THREE.BufferGeometry): number {
  const at = geo.getAttribute('position')
  let widest = 0
  for (let i = 0; i < at.count; i++) widest = Math.max(widest, Math.hypot(at.getX(i), at.getZ(i)))
  return widest
}
/**
 * The widest wood of a base mesh near the soil. A tree's low boughs are all in its detail mesh, so this is the
 * trunk's own, and a fallen log's is its whole length.
 */
function trunkAtSoil(base: THREE.BufferGeometry, stem: number): number {
  const at = base.getAttribute('position'), leaf = base.getAttribute('leaf')
  let widest = stem
  for (let i = 0; i < at.count; i++) if (at.getY(i) < 0.75 && leaf.getX(i) < 0.5) widest = Math.max(widest, Math.hypot(at.getX(i), at.getZ(i)))
  return widest + 0.1
}

/** Phones need only the outside corners of each folded spray in the shadow map.
 * Share the crown's vertices. Keep the wood and any other card layout intact. */
function flatSprays(base: THREE.BufferGeometry): THREE.BufferGeometry {
  const index = base.index!.array, leaf = base.getAttribute('leaf'), out: number[] = []
  // sprayCard in coniferTree lays down two adjacent quads across three columns.
  const folded = [0, 3, 4, 0, 4, 1, 1, 4, 5, 1, 5, 2]
  for (let i = 0; i < index.length;) {
    const a = index[i]
    if (leaf.getX(a) > 0.5 && folded.every((offset, j) => index[i + j] === a + offset)) {
      out.push(a, a + 3, a + 5, a, a + 5, a + 2)
      i += folded.length
    } else {
      out.push(a, index[i + 1], index[i + 2])
      i += 3
    }
  }
  const flat = new THREE.BufferGeometry()
  for (const [name, attribute] of Object.entries(base.attributes)) flat.setAttribute(name, attribute)
  return flat.setIndex(out)
}

/** Give the desktop pine's single-face shoots enough width to read together
 * on each bough. Keep the original vertices for the near tree, shadow and bake.
 * The folded leader and wood have no displacement. */
export function desktopPineShoots(base: THREE.BufferGeometry): THREE.BufferGeometry {
  const p = base.getAttribute('position'), leaf = base.getAttribute('leaf')
  const index = base.index!.array
  // Leave three of WebGPU's eight buffers for tint and the two frame matrices (#1493).
  const shift = new THREE.BufferAttribute(new Float32Array(p.count * 4), 4)
  for (let i = 0; i < p.count; i++) shift.setW(i, leaf.getX(i))
  const root = new THREE.Vector3(), tip = new THREE.Vector3(), edge = new THREE.Vector3()
  const delta = new THREE.Vector3(), along = new THREE.Vector3()
  for (let k = 0; k < index.length; k += 3) {
    // pineBough writes a pair of corners at the root and another at the tip.
    const a = index[k]
    if (leaf.getX(a) !== 1 || index[k + 1] !== a + 2 || index[k + 2] !== a + 3
      || index[k + 3] !== a || index[k + 4] !== a + 3 || index[k + 5] !== a + 1) continue
    root.fromBufferAttribute(p, a).lerp(edge.fromBufferAttribute(p, a + 1), 0.5)
    tip.fromBufferAttribute(p, a + 2).lerp(edge.fromBufferAttribute(p, a + 3), 0.5)
    along.subVectors(tip, root)
    for (let j = 0; j < 4; j++) {
      const end = j >= 2
      delta.fromBufferAttribute(p, a + j).sub(end ? tip : root)
      // Fill the fork more than the tip so the outer needles stay separate.
      delta.multiplyScalar(end ? 0.82 : 1.25).addScaledVector(along, end ? 0.34 : -0.29)
      shift.setXYZ(a + j, delta.x, delta.y, delta.z)
    }
    k += 3
  }
  const tree = new THREE.BufferGeometry()
  for (const [name, attribute] of Object.entries(base.attributes)) {
    if (name !== 'leaf') tree.setAttribute(name, attribute)
  }
  tree.setIndex(base.index)
  return tree.setAttribute('pineShoot', shift)
}

const built = new Map<boolean, Built[]>()
/** Grow every variant once per session (about 0.1 s). */
export function coniferVariants(deep = true): Built[] {
  return drain(coniferVariantSteps(deep))
}

/** `coniferVariants`, one variant at a time (#866). */
export function* coniferVariantSteps(deep = true): Generator<SliceStep, Built[]> {
  const cached = built.get(deep)
  if (cached) return cached
  // Grown off the main thread when the tree prep worker got there first (coniferPrep.ts).
  const prepared = takePreparedVariants(deep)
  const made: Built[] = []
  for (const [v, def] of CONIFER_VARIANTS.entries()) {
    const pair = prepared?.[v]
    const { base, detail, far } = pair
      ? { base: geometryFromRaw(pair.base), detail: pair.detail ? geometryFromRaw(pair.detail) : null, far: pair.far ? geometryFromRaw(pair.far) : undefined }
      : growVariant(def, deep)
    base.computeBoundingBox()
    const box = base.boundingBox!.clone()
    if (detail) { detail.computeBoundingBox(); box.union(detail.boundingBox!) }
    const centerY = (box.min.y + box.max.y) / 2
    const radius = Math.hypot(Math.max(-box.min.x, box.max.x), Math.max(-box.min.z, box.max.z), (box.max.y - box.min.y) / 2)
    const horizRadius = Math.max(maxHorizRadius(base), detail ? maxHorizRadius(detail) : 0)
    made.push({ picture: pair?.picture, base, detail, radius, centerY, horizRadius, minY: box.min.y, maxY: box.max.y, top: box.max.y, far: far ?? null, farReach: far ? def.farReach ?? 0 : 0, meshOnly: def.meshOnly ?? 0, meshReach: def.meshReach ?? 0, trunk: trunkAtSoil(base, def.stem.radius) })
    // Wrapping the worker's is quick, and it hands them over only once: no pause a dropped world could end at.
    if (!pair) yield
  }
  built.set(deep, made)
  return made
}

/** Game.warmHiddenMeshes: builds what these hidden meshes need to be drawn, off the main thread, then calls back. */
export type WarmHidden = (meshes: THREE.Mesh[], ready: () => void) => () => void

function discard(impostor: THREE.Mesh): void {
  impostor.removeFromParent()
  impostor.geometry.dispose()
  retire(impostor)
}

export function bakeForestPictures(renderer: THREE.WebGPURenderer, pictured: Built[], sprays: THREE.Texture,
  frame: number, upright?: readonly boolean[]): ImpostorAtlas {
  return drain(forestPictureSteps(renderer, pictured, sprays, frame, upright, false))
}

/** Only the four redwood pictures need untrimmed middle cards. Keep
 * those meshes just for the bake and reuse every other live mesh. */
function* forestPictureSteps(renderer: THREE.WebGPURenderer, pictured: Built[], sprays: THREE.Texture,
  frame: number, upright: readonly boolean[] | undefined, oneByOne: boolean): Generator<void, ImpostorAtlas> {
  const own: THREE.BufferGeometry[] = []
  const geometryOf = (i: number): THREE.BufferGeometry => {
    const { base, picture } = pictured[i], def = CONIFER_VARIANTS[i]
    if (!picture && def.form !== 'redwood') return base
    pictured[i].picture = undefined
    const mesh = picture ? geometryFromRaw(picture) : redwoodTree(def.age ?? 'giant', def.seed, 'bake')
    own.push(mesh)
    return mesh
  }
  try {
    // Use the near pine's existing second faces to keep thin limbs in the
    // 64 px picture (#1136), alongside fitted variant widths (#1256).
    const pine = CONIFER_VARIANTS.findIndex(def => def.form === 'sierraPine')
    const shoots = pictured[pine]?.detail
    return yield* bakeImpostorSteps(
      renderer, pictured.length, geometryOf, sprays, frame, upright, undefined,
      pictured.map((_, i) => !!CONIFER_VARIANTS[i].fitted),
      shoots ? { index: pine, shoots } : undefined, oneByOne,
    )
  } finally {
    for (const mesh of own) mesh.dispose()
  }
}

// One forest exists at a time. Its uniforms and the impostor material are shared by every
// forest of the session so a rebuilt world reuses compiled pipelines.
const UNIFORMS: ImpostorUniforms = { near: { value: 140 }, band: { value: 15 }, worldSize: { value: 0 }, far: { value: 2000 } }
let impostorCache: { key: string; sprays: THREE.Texture; variants: number; atlas: ImpostorAtlas; material?: THREE.MeshStandardNodeMaterial; receiveShadow?: boolean; shown?: boolean } | undefined

const CELL = 32
/** Detail fade band, metres, and how far the near radius may move per update. */
const DETAIL_BAND = 12
/** Longest stretch over which mesh shadows dissolve at the shadow reach, and its share of the reach. */
const SHADOW_BAND = 16, SHADOW_BAND_SHARE = 0.3

const DETAIL_RATE = 0.5
/** How far past the hero-count'th tree the detail reach extends, as a share of the hero reach. */
const DETAIL_BAND_SHARE = 0.35
/** An empty instance slot: collapsed to a point the rasteriser discards. */
const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0)
const EMPTY: readonly number[] = []
const STRIDE = 8

export interface ConiferView {
  heroReach: number
  heroCount: number
  midReach: number
  band: number
  shadowReach: number
  far: number
  shadows: boolean
  /** Whether distant impostor quads sample the sun/moon shadow map (defaults to true). */
  impostorShadows?: boolean
}

export class ConiferForest {
  readonly group = new THREE.Group()
  private readonly data: Float32Array
  private readonly count: number
  private readonly variants: Built[]
  /** Whether this world plants an upright tree, a redwood: its atlas holds every variant. */
  private readonly grove: boolean
  private readonly hero: THREE.InstancedMesh[] = []
  private readonly mid: THREE.InstancedMesh[] = []
  private readonly midShadow: THREE.InstancedMesh[] = []
  /** Far meshes, and the one for each variant that has it. */
  private readonly far: THREE.InstancedMesh[] = []
  private readonly farOf: (THREE.InstancedMesh | undefined)[] = []
  /** How far out each variant's trees are gathered at the last update: the mesh reach, or its own. */
  private readonly limits: number[] = []
  private readonly cells = new Map<number, number[]>()
  private readonly cellsPerSide: number
  private impostor?: THREE.Mesh
  readonly uniforms = UNIFORMS
  /** Where the detail layer is fully faded out (it is fully in a band nearer). */
  private detailNear = 0
  private detailPrimed = false
  private readonly wanted = new Map<THREE.InstancedMesh, number[]>()
  private readonly slots = new Map<THREE.InstancedMesh, { of: Map<number, number>; free: Set<number> }>()
  private readonly keep = new Set<number>()
  private readonly warm: THREE.InstancedMesh[] = []
  private readonly order: number[] = []
  private readonly inView: Uint8Array
  private readonly slide = new THREE.Vector3()
  private readonly dist: Float32Array
  /** Trees entering a mesh this update: the only ones whose relative order matters (#865). */
  private readonly fresh: number[] = []
  private nearest = new Float32Array(16)
  private readonly byDistance = (a: number, b: number) => this.dist[a] - this.dist[b]
  /**
   * The selection before #865: sort every tree in reach by distance on each update. It draws
   * exactly the same thing, and stays only so tests/world/conifer-selection-865.test.ts can
   * hold the two side by side.
   */
  referenceSort = false
  /**
   * Work done by the last update: how many sorts ran, how many trees they held, how many
   * tree matrices were written and how many meshes had their instance buffers sent again.
   */
  readonly work = { sorts: 0, sorted: 0, written: 0, uploads: 0 }
  /** Which copy of the wrapped world each tree was last drawn in, and whether that changed. */
  private readonly wrapX: Int16Array
  private readonly wrapZ: Int16Array
  private readonly moved: Uint8Array
  private readonly m = new THREE.Matrix4()
  private readonly q = new THREE.Quaternion()
  private readonly p = new THREE.Vector3()
  private readonly s = new THREE.Vector3()
  private readonly c = new THREE.Color()
  private readonly sphere = new THREE.Sphere()
  /** Triangles drawn by meshes at the last selection, for the performance report. */
  stats = { hero: 0, mid: 0, midShadow: 0, far: 0, impostors: 0, triangles: 0 }

  constructor(trees: readonly PlantedConifer[], private readonly worldSize: number,
    readonly material: THREE.MeshStandardNodeMaterial, private readonly deep = true, redwoods = false) {
    // A world with no upright tree (no redwood) draws and bakes the twelve variants it always
    // had: the same atlas, texel for texel, and none of the redwoods' atlas memory. Upright
    // variants are last in the table, so every index a tree carries stays good.
    // `redwoods`: the world was made with some, whether or not a player has left any standing (#542). So the
    // set never changes while a world is shaped, and a log left behind by the last giant still has its mesh.
    const all = coniferVariants(deep)
    this.grove = redwoods || trees.some(t => CONIFER_VARIANTS[t.variant]?.upright)
    this.variants = this.grove ? all : all.slice(0, CONIFER_VARIANTS.findIndex(def => def.upright))
    this.group.name = 'Alpine conifers'
    this.count = trees.length
    this.data = new Float32Array(trees.length * STRIDE)
    this.inView = new Uint8Array(trees.length)
    this.dist = new Float32Array(trees.length)
    this.wrapX = new Int16Array(trees.length)
    this.wrapZ = new Int16Array(trees.length)
    this.moved = new Uint8Array(trees.length)
    this.uniforms.worldSize.value = worldSize
    this.cellsPerSide = Math.max(1, Math.round(worldSize / CELL))
    trees.forEach((t, i) => {
      this.data.set([t.x, t.y, t.z, t.yaw, t.girth, t.height, t.tint, t.variant], i * STRIDE)
      const key = this.cellKey(Math.floor((t.x + worldSize / 2) / CELL), Math.floor((t.z + worldSize / 2) / CELL))
      let list = this.cells.get(key)
      if (!list) this.cells.set(key, list = [])
      list.push(i)
    })
    // Mid meshes dissolve out over the band where impostors dissolve in (coniferImpostor.ts).
    const counts = new Array(this.variants.length).fill(0)
    for (const t of trees) counts[t.variant]++
    const mobile = resolvedQualityProfile() === 'mobile'
    this.variants.forEach((v, i) => {
      const make = (geometry: THREE.BufferGeometry, mat: THREE.Material, capacity: number, name: string, shadow: boolean) => {
        const mesh = new THREE.InstancedMesh(geometry, mat, Math.max(1, capacity))
        mesh.name = name
        mesh.count = 0
        mesh.frustumCulled = false
        mesh.castShadow = shadow
        if (shadow) mesh.layers.set(PLANT_SHADOW_LAYER)
        mesh.receiveShadow = true
        mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
        mesh.setColorAt(0, this.c.setRGB(1, 1, 1))
        mesh.instanceColor!.setUsage(THREE.StreamDrawUsage)
        this.group.add(mesh)
        return mesh
      }
      const n = counts[i]
      // Every level shares the one material (coniferMaterial.ts CONIFER_FADE). The detail
      // layer casts no shadow: shadows come from the base crown, so they never change as a
      // tree gains detail.
      const detail = make(v.detail ?? v.base, material, v.detail ? Math.min(n, 48) : 1, `Conifer ${i} detail`, false)
      detail.userData.coniferDetail = true
      this.hero.push(detail)
      const pine = !mobile && CONIFER_VARIANTS[i].form === 'sierraPine'
      const base = pine ? v.desktopPine ??= desktopPineShoots(v.base) : v.base
      this.mid.push(make(base, material, n, `Conifer ${i} base`, false))
      const fir = ['fir', 'old', 'young', 'hemlock'].includes(CONIFER_VARIANTS[i].form)
      const caster = mobile && fir && n ? v.flatShadow ??= flatSprays(v.base) : v.base
      this.midShadow.push(make(caster, material, n, `Conifer ${i} base shadow`, true))
      if (v.far) {
        // The material fades this mesh in past the mesh reach and out at its own (coniferMaterial.ts).
        const far = make(v.far, material, n, `Conifer ${i} far`, false)
        far.userData.coniferReach = v.farReach
        far.userData.coniferFrom = true
        this.farOf[i] = far
        this.far.push(far)
      }
      // How wide its foot is, for the ground's colour (coniferMaterial.ts trunkFoot).
      for (const mesh of [detail, this.mid[i], this.midShadow[i], this.farOf[i]]) if (mesh) mesh.userData.coniferTrunk = v.trunk
      // A mesh-only variant stays a mesh out to its own reach and has nothing beyond; one with a
      // `meshReach` has its picture there.
      const own = v.meshOnly || v.meshReach
      if (own) for (const mesh of [detail, this.mid[i], this.midShadow[i]]) mesh.userData.coniferReach = own
      // Every pictured tree's mesh leaves over the second half of the handover band while its
      // impostor arrives in full over the first half, so one of the two is always whole (#1109).
      if (!v.meshOnly) {
        for (const mesh of [detail, this.mid[i], this.midShadow[i], this.farOf[i]]) if (mesh) mesh.userData.coniferLate = true
      }
    })
  }

  private cellKey(cx: number, cz: number): number {
    const n = this.cellsPerSide
    return ((cz % n) + n) % n * n + ((cx % n) + n) % n
  }

  /** How much of a line between two places the trees within `reach` of here hide, 0 to 1. For a link's lens (#1065). */
  boughsNear(x: number, z: number, reach = 20): (from: Vec, to: Vec) => number {
    const d = this.data, near = (q: number) => wrapCoord(q, this.worldSize), trees: Stood[] = []
    for (let o = 0; o < d.length; o += STRIDE) {
      const girth = d[o + 4]
      if (Math.hypot(near(d[o] - x), near(d[o + 2] - z)) > reach + 6 * girth) continue
      const v = this.variants[d[o + 7]]
      trees.push({ x: d[o], y: d[o + 1], z: d[o + 2], yaw: d[o + 3], girth, height: d[o + 5], boughs: v.boughs ??= boughsOf(v.base, v.detail) })
    }
    return (from, to) => behindBoughs(trees, from, to, near)
  }

  get baked(): boolean { return !!this.impostor }

  /**
   * Draw the far trees from the pictures the last forest was baked to: nothing is drawn or compiled, so it is
   * safe in view. A forest planted again under a player's brush (#542) has no cover to bake behind; without this
   * its far trees stayed meshes, thousands of them, until the next world. Any pictures of these variants serve,
   * at whatever size they were baked: the next covered draw bakes what the settings ask for by then.
   */
  takeUpPictures(): boolean {
    if (this.impostor || !impostorCache?.material || !impostorCache.shown) return !!this.impostor
    if (impostorCache.sprays !== this.material.map || impostorCache.variants !== this.variants.length) return false
    this.impostor = this.drawFar(impostorCache.material, impostorCache.receiveShadow)
    return true
  }

  /** What a bake depends on; the session's pictures serve any forest with the same key. */
  private pictureKey(frame: number, views: 2 | 3): string {
    // The sprays texture's version is in the key: a finer atlas swapped in rebakes.
    const sprays = this.material.map!
    return `${frame}:${sprays.uuid}:${sprays.version}:${this.deep ? 'deep' : 'plain'}:${views}:${this.variants.length}`
  }

  /** True when the pictures this forest needs are painted and have been drawn: `bake` then only places its trees. */
  picturesReady(frame: number, views: 2 | 3): boolean { return impostorCache?.key === this.pictureKey(frame, views) && !!impostorCache.shown }

  /** Whether the far trees have no pictures yet, or pictures of another size than is asked for now. */
  needsBake(frame: number, views: 2 | 3): boolean { return !this.impostor || !this.picturesReady(frame, views) }

  /**
   * Bake (or reuse) the impostor atlas and build the one far draw, unless it stands already. Call behind the
   * cover, unless `picturesReady`.
   */
  bake(renderer: THREE.WebGPURenderer, frame: number, prepare?: (material: THREE.MeshStandardNodeMaterial) => void, views: 2 | 3 = 3, receiveShadow = true): void {
    drain(this.bakeSteps(renderer, frame, prepare, views, receiveShadow, false))
  }

  /**
   * The same for a forest already in view: one kind's pictures to a step. The whole trees stay until the last is done and
   * `warm` has had the far draw's own shaders built, so the frame that changes over builds nothing.
   */
  *bakeSteps(renderer: THREE.WebGPURenderer, frame: number, prepare?: (material: THREE.MeshStandardNodeMaterial) => void, views: 2 | 3 = 3, receiveShadow = true,
    oneByOne = true, warm?: WarmHidden): Generator<void, void> {
    if (!this.needsBake(frame, views)) return
    const sprays = this.material.map!, key = this.pictureKey(frame, views)
    this.unbake()
    if (!impostorCache || impostorCache.key !== key) {
      impostorCache?.atlas.dispose()
      impostorCache?.material?.dispose()
      impostorCache = undefined
      // Mesh-only variants, last in the table, take no block.
      const pictured = this.variants.filter(v => !v.meshOnly)
      const upright = this.grove ? pictured.map((_, v) => !!CONIFER_VARIANTS[v].upright) : undefined
      const atlas = yield* forestPictureSteps(renderer, pictured, sprays, frame, upright, oneByOne)
      // A variant with a reach of its own is a picture only past it.
      pictured.forEach((v, i) => {
        const own = v.farReach || v.meshReach
        if (own > 0) atlas.variants[i].near = own
        atlas.variants[i].open = CONIFER_VARIANTS[i].open
        atlas.variants[i].twigLength = CONIFER_VARIANTS[i].twigLength
      })
      impostorCache = { key, sprays, variants: this.variants.length, atlas }
    }
    if (!impostorCache.material) {
      const twigs: TwigEdges = { sprays, tiles: impostorCache.atlas.variants.map((_, v) => CONIFER_VARIANTS[v].twig), strength: () => coniferTwigEdges.value,
        shade: () => coniferTwigShade.value, open: () => coniferPictureOpen.value, sheen: () => coniferPictureSheen.value }
      impostorCache.material = impostorMaterial(impostorCache.atlas, this.uniforms, views, undefined, twigs)
      prepare?.(impostorCache.material)
    }
    const cache = impostorCache
    const impostor = this.drawFar(impostorCache.material, cache.receiveShadow = receiveShadow)
    if (warm && !cache.shown) {
      let ready = false
      impostor.visible = false
      const cancel = warm([impostor], () => { ready = true })
      try { while (!ready) yield } finally {
        if (!ready) {
          cancel()
          discard(impostor)
        }
      }
      impostor.visible = true
    }
    this.impostor = impostor
    cache.shown = true
  }

  /** The one draw of every tree past the mesh reach, each a picture turned to the camera. */
  private drawFar(material: THREE.MeshStandardNodeMaterial, receiveShadow = true) {
    const geometry = impostorGeometry(this.count)
    const tree = geometry.getAttribute('tree') as THREE.InstancedBufferAttribute
    const form = geometry.getAttribute('form') as THREE.InstancedBufferAttribute
    let pictures = 0
    for (let i = 0; i < this.count; i++) {
      const o = i * STRIDE, d = this.data
      if (this.variants[d[o + 7]].meshOnly) continue
      tree.setXYZW(pictures, d[o], d[o + 1], d[o + 2], d[o + 3])
      form.setXYZW(pictures, d[o + 4], d[o + 5], d[o + 7], d[o + 6] * (CONIFER_VARIANTS[d[o + 7]].pictureLight ?? 1))
      pictures++
    }
    geometry.instanceCount = pictures
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = 'Conifer impostors'
    mesh.frustumCulled = false
    mesh.receiveShadow = receiveShadow
    this.group.add(mesh)
    this.stats.impostors = pictures
    return mesh
  }

  /** Drop the impostors so the next bake draws them again (after the atlas changed). */
  unbake(): void {
    if (!this.impostor) return
    discard(this.impostor)
    this.impostor = undefined
  }

  get bakeMs(): number { return impostorCache?.atlas.bakeMs ?? 0 }

  /**
   * One tiny instance of every level, material and shadow state, placed in front of the
   * camera for the covered pipeline draw. The live level meshes can hold no trees at that
   * moment, and a pipeline first built when a tree comes into view is a freeze in play.
   */
  *warmMeshes(camera: THREE.Camera): Iterable<THREE.Mesh> {
    if (!this.warm.length) {
      const v = this.variants[0]
      const passes: [THREE.BufferGeometry, THREE.Material, boolean][] = [[v.base, this.material, true], [v.base, this.material, false]]
      const pine = this.mid.find(mesh => mesh.geometry.hasAttribute('pineShoot'))
      if (pine) passes.push([pine.geometry, this.material, false])
      for (const [geometry, material, shadow] of passes) {
        const mesh = new THREE.InstancedMesh(geometry, material, 1)
        mesh.name = 'Conifer warm-up'
        mesh.visible = false
        mesh.frustumCulled = false
        mesh.castShadow = shadow
        if (shadow) mesh.layers.set(PLANT_SHADOW_LAYER)
        mesh.receiveShadow = true
        mesh.setColorAt(0, this.c.setRGB(1, 1, 1))
        this.group.add(mesh)
        this.warm.push(mesh)
      }
    }
    for (const mesh of this.warm) {
      camera.getWorldDirection(this.p).multiplyScalar(4).add(camera.position)
      mesh.setMatrixAt(0, this.m.compose(this.p, this.q.identity(), this.s.setScalar(0.001)))
      mesh.instanceMatrix.needsUpdate = true
      yield mesh
    }
    if (this.impostor) yield this.impostor
  }

  /** Choose each tree's level for this camera. */
  update(camera: THREE.Camera, frustum: THREE.Frustum | null, view: ConiferView): void {
    const cam = camera.position
    const size = this.worldSize, half = size / 2
    // Without impostors the meshes carry the whole draw distance.
    if (this.impostor && view.impostorShadows !== undefined) this.impostor.receiveShadow = view.impostorShadows
    const midReach = this.impostor ? view.midReach : view.far
    this.uniforms.near.value = midReach
    this.uniforms.band.value = view.band
    this.uniforms.far.value = view.far
    CONIFER_FADE.near.value = this.impostor ? midReach : 1e9
    CONIFER_FADE.band.value = view.band
    const reach = midReach + view.band
    // Keep mesh instances 0.25 m past the dissolve end so the shader's 1/8 m quantized distance
    // reaches 100% dissolved before the CPU drops the slot (#1109).
    const meshMargin = 0.25
    const meshGather = reach + meshMargin
    // Shadows dissolve by fragment distance over the last stretch of the shadow reach; a
    // tree casts while any of it can reach inside it (see the caster test below).
    // Past the mesh reach there is nothing to cast, so shadows end there at the latest.
    const shadowReach = view.shadows ? Math.min(view.shadowReach, reach) : 0
    CONIFER_FADE.eye.value.copy(cam)
    CONIFER_FADE.shadowFar.value = view.shadows ? shadowReach : 1e9
    CONIFER_FADE.shadowBand.value = Math.max(4, Math.min(SHADOW_BAND, shadowReach * SHADOW_BAND_SHARE))
    // A variant with a far mesh (a giant redwood) is gathered out to its own reach where that
    // lies past the level's: there it draws the far mesh, and its impostor starts beyond.
    let gather = meshGather
    for (let v = 0; v < this.variants.length; v++) {
      const ownReach = this.farOf[v] ? this.variants[v].farReach : this.variants[v].meshOnly || this.variants[v].meshReach
      const own = this.impostor && ownReach > midReach ? ownReach + view.band + meshMargin : 0
      this.limits[v] = Math.max(meshGather, own)
      gather = Math.max(gather, own)
    }
    const span = Math.ceil(gather / CELL)
    const cx = Math.floor((cam.x + half) / CELL), cz = Math.floor((cam.z + half) / CELL)
    const order = this.order
    order.length = 0
    const d = this.data
    const seen = span * 2 + 1 >= this.cellsPerSide
    if (seen) for (const list of this.cells.values()) this.visit(list, cam, frustum, shadowReach)
    else for (let z = -span; z <= span; z++) for (let x = -span; x <= span; x++) {
      const list = this.cells.get(this.cellKey(cx + x, cz + z))
      if (list) this.visit(list, cam, frustum, shadowReach)
    }
    const work = this.work
    work.sorts = work.sorted = work.written = work.uploads = 0
    // Nothing below needs the trees in reach in distance order: a tree that keeps its level
    // keeps its slot wherever it stands in the list. Only the trees entering a mesh take slots
    // nearest first, and they are sorted where they enter (a few on most frames, none on many).
    if (this.referenceSort) {
      order.sort(this.byDistance)
      work.sorts++
      work.sorted += order.length
    }
    // Choose each tree's level, then keep every tree in the instance slot it already has
    // while it stays at that level. Motion vectors compare a slot with its own previous
    // matrix (three's previousInstanceMatrix), so re-sorting slots by distance each frame
    // would show temporal anti-aliasing a tree jumping to another tree's place.
    for (const list of this.wanted.values()) list.length = 0
    const stats = this.stats
    stats.hero = stats.mid = stats.midShadow = stats.far = stats.triangles = 0
    // The near radius where detail is fully in follows the hero count smoothly: it closes
    // in on the nearest trees in a dense grove and opens out in a sparse one, a little each
    // update, so no tree's detail switches off because another came slightly nearer.
    let target = 0
    if (view.heroCount > 0 && view.heroReach > 0) {
      target = view.heroReach
      const nth = this.nthNearestDetail(view.heroCount)
      if (nth >= 0) target = Math.min(target, nth + DETAIL_BAND_SHARE * view.heroReach)
    }
    // The first update after planting jumps there: the world enters already detailed.
    const step = this.detailPrimed ? Math.max(-DETAIL_RATE, Math.min(DETAIL_RATE, target - this.detailNear)) : target - this.detailNear
    this.detailPrimed = true
    this.detailNear = Math.max(0, this.detailNear + step)
    const band = Math.min(DETAIL_BAND, Math.max(3, this.detailNear * 0.5))
    CONIFER_FADE.detailNear.value = this.detailNear
    CONIFER_FADE.detailBand.value = band
    for (const i of order) {
      const o = i * STRIDE
      const variant = d[o + 7], dist = this.dist[i]
      // Past the mesh reach a giant draws its far mesh, which fades in over the band the full
      // mesh fades out over; nothing else is gathered out there.
      const far = this.farOf[variant]
      if (this.inView[i] && far && dist > midReach && this.limits[variant] > meshGather) {
        let list = this.wanted.get(far)
        if (!list) this.wanted.set(far, list = [])
        list.push(i)
        stats.far++
      }
      const v = this.variants[variant]
      // Any other variant gathered past the level's reach keeps its one mesh there.
      if (far && dist > meshGather) continue
      // The shader fades shadows by fragment distance from CONIFER_FADE.eye. Check the exact
      // conservative 3D distance to the tree's bounding cylinder so trees whose every fragment
      // lies beyond shadowReach are not submitted to both shadow cascades (#1193).
      let shadow = false
      if (shadowReach > 0) {
        const dy = cam.y - d[o + 1]
        const horiz = Math.sqrt(Math.max(0, dist * dist - dy * dy))
        const minHoriz = Math.max(0, horiz - v.horizRadius * d[o + 4])
        const minVert = Math.max(0, d[o + 1] + v.minY * d[o + 5] - cam.y, cam.y - (d[o + 1] + v.maxY * d[o + 5]))
        shadow = Math.hypot(minHoriz, minVert) < shadowReach
      }
      if (shadow) {
        const caster = this.midShadow[variant]
        let casting = this.wanted.get(caster)
        if (!casting) this.wanted.set(caster, casting = [])
        casting.push(i)
      }
      if (!this.inView[i]) continue
      const mesh = this.mid[variant]
      if (shadow) stats.midShadow++; else stats.mid++
      let list = this.wanted.get(mesh)
      if (!list) this.wanted.set(mesh, list = [])
      list.push(i)
      // Detail rides on top of the base for trees inside its reach; the shader fades it.
      if (this.variants[variant].detail && dist < this.detailNear + 1) {
        const near = this.hero[variant]
        let extra = this.wanted.get(near)
        if (!extra) this.wanted.set(near, extra = [])
        extra.push(i)
        stats.hero++
      }
    }
    for (const group of [this.hero, this.mid, this.midShadow, this.far]) for (const mesh of group) {
      const want = this.wanted.get(mesh) ?? EMPTY
      let slots = this.slots.get(mesh)
      if (!slots) this.slots.set(mesh, slots = { of: new Map(), free: new Set() })
      const keep = this.keep
      keep.clear()
      for (const i of want) keep.add(i)
      let dirty = false
      for (const [tree, slot] of slots.of) {
        if (keep.has(tree)) continue
        slots.of.delete(tree)
        slots.free.add(slot)
        mesh.setMatrixAt(slot, HIDDEN)
        dirty = true
      }
      const fresh = this.fresh
      fresh.length = 0
      for (const i of want) {
        const slot = slots.of.get(i)
        if (slot === undefined) { fresh.push(i); continue }
        // A tree that keeps its slot has the same matrix as last time unless the camera
        // crossed the seam and it is now drawn a world's width away. Writing it again only
        // sent an unchanged buffer to the GPU on every camera move.
        if (!this.moved[i] && !this.referenceSort) continue
        this.place(mesh, slot, i, cam)
        work.written++
        dirty = true
      }
      // Entering trees take free slots nearest first, ties in the order they were visited
      // (the sort is stable), exactly as when the whole list was sorted.
      if (fresh.length > 1 && !this.referenceSort) {
        fresh.sort(this.byDistance)
        work.sorts++
        work.sorted += fresh.length
      }
      for (const i of fresh) {
        let slot: number
        const reuse = slots.free.values().next()
        if (!reuse.done) { slot = reuse.value; slots.free.delete(slot) }
        else if (mesh.count < mesh.instanceMatrix.count) slot = mesh.count++
        else continue
        slots.of.set(i, slot)
        const t = d[i * STRIDE + 6]
        mesh.setColorAt(slot, this.c.setRGB(t, t * 0.98, t * 0.94))
        this.place(mesh, slot, i, cam)
        work.written++
        dirty = true
      }
      // Give back trailing empty slots so the draw does not grow without end.
      while (mesh.count > 0 && slots.free.has(mesh.count - 1)) slots.free.delete(--mesh.count)
      if (!mesh.castShadow) stats.triangles += want.length * mesh.geometry.index!.count / 3
      // An empty level is not drawn at all (no zero-count draw, one draw call fewer).
      mesh.visible = mesh.count > 0
      if (!dirty || !mesh.count) continue
      work.uploads++
      mesh.instanceMatrix.clearUpdateRanges()
      mesh.instanceMatrix.addUpdateRange(0, mesh.count * 16)
      mesh.instanceMatrix.needsUpdate = true
      mesh.instanceColor!.clearUpdateRanges()
      mesh.instanceColor!.addUpdateRange(0, mesh.count * 3)
      mesh.instanceColor!.needsUpdate = true
    }
  }

  /** Gather the trees of one cell that are in reach and in view, with their distances. */
  private visit(list: number[], cam: THREE.Vector3, frustum: THREE.Frustum | null, shadowReach: number): void {
    const d = this.data, size = this.worldSize
    for (const i of list) {
      const o = i * STRIDE
      let dx = d[o] - cam.x, dz = d[o + 2] - cam.z
      let kx = 0, kz = 0
      if (size > 0) { kx = Math.round(dx / size); kz = Math.round(dz / size); dx -= size * kx; dz -= size * kz }
      const v = this.variants[d[o + 7]]
      // The material and billboard dissolve by distance to the trunk root.
      // Only culling and shadows need the scaled crown's centre and radius.
      const dist = Math.hypot(dx, d[o + 1] - cam.y, dz)
      if (dist > this.limits[d[o + 7]]) continue
      const radius = v.radius * Math.max(d[o + 4], d[o + 5])
      this.inView[i] = 1
      if (frustum) {
        const height = v.centerY * d[o + 5]
        this.sphere.center.set(cam.x + dx, d[o + 1] + height, cam.z + dz)
        this.sphere.radius = radius
        if (!frustum.intersectsSphere(this.sphere)) {
          // Keep the same cell walk and stable slots for the two cameras. A fir
          // behind the driver can still shade the road in front of them.
          if (!shadowReach) continue
          this.sphere.radius += 1 // wind and world curvature, as in PlantShadows
          if (this.sphere.center.distanceTo(cam) >= shadowReach + this.sphere.radius) continue
          if (!slidSphereInView(frustum, this.sphere, shadowSlide(shadowLight, height, shadowReach, this.slide))) continue
          this.inView[i] = 0
        }
      }
      // The same rounding `place` uses. A tree gathered on the last update too (every tree
      // that kept a slot was) compares against the copy it was drawn in then.
      this.moved[i] = kx !== this.wrapX[i] || kz !== this.wrapZ[i] ? 1 : 0
      this.wrapX[i] = kx
      this.wrapZ[i] = kz
      this.dist[i] = dist
      this.order.push(i)
    }
  }

  /**
   * Distance of the `n`th nearest gathered tree that has a detail layer, or -1 when there are
   * fewer (or `n` is not a whole number, which the old count never reached either). Keeps the
   * `n` smallest distances in a short sorted run instead of sorting every tree.
   */
  private nthNearestDetail(n: number): number {
    if (!Number.isInteger(n) || n < 1) return -1
    if (this.nearest.length < n) this.nearest = new Float32Array(n)
    const near = this.nearest, d = this.data
    let filled = 0
    for (const i of this.order) {
      if (!this.inView[i] || !this.variants[d[i * STRIDE + 7]].detail) continue
      const dist = this.dist[i]
      if (filled === n && !(dist < near[n - 1])) continue
      let at = filled < n ? filled++ : n - 1
      for (; at > 0 && near[at - 1] > dist; at--) near[at] = near[at - 1]
      near[at] = dist
    }
    return filled === n ? near[n - 1] : -1
  }

  /**
   * Write a tree's matrix into its slot. Rewritten every time: identical while the tree stays
   * put, moved a world's width when the camera crosses the seam.
   */
  private place(mesh: THREE.InstancedMesh, slot: number, i: number, cam: THREE.Vector3): void {
    const d = this.data, size = this.worldSize
    const o = i * STRIDE
    let x = d[o], z = d[o + 2]
    if (size > 0) { x -= size * Math.round((x - cam.x) / size); z -= size * Math.round((z - cam.z) / size) }
    const yaw = d[o + 3] / 2
    this.q.set(0, Math.sin(yaw), 0, Math.cos(yaw))
    this.m.compose(this.p.set(x, d[o + 1], z), this.q, this.s.set(d[o + 4], d[o + 5], d[o + 4]))
    mesh.setMatrixAt(slot, this.m)
  }

  /** Shear just the up column of the existing instances. The buried root stays
   * put and the displacement grows with height, including on the shadow mesh.
   * Resolve slots after selection since a tree can change levels while bending. */
  flex(i: number, x: number, z: number): void {
    const variant = this.data[i * STRIDE + 7]
    const height = this.data[i * STRIDE + 5]
    for (const level of [this.hero, this.mid, this.midShadow, this.farOf]) {
      const mesh = level[variant]
      if (!mesh) continue
      const slot = this.slots.get(mesh)?.of.get(i)
      if (slot === undefined) continue
      const m = mesh.instanceMatrix, up = slot * 16 + 4
      m.array[up] = height * x
      m.array[up + 2] = height * z
      m.addUpdateRange(up, 4)
      m.needsUpdate = true
    }
  }

  dispose(): void {
    for (const list of [this.hero, this.mid, this.midShadow, this.far, this.warm]) {
      // Out of the scene with the group below; freed once the next forest has drawn with the same programs.
      retire(...list)
      list.length = 0
    }
    this.cells.clear()
    this.wanted.clear()
    this.slots.clear()
    this.keep.clear()
    this.unbake()
    this.group.removeFromParent()
  }
}
