/**
 * The Alpine conifer forest, drawn per tree at three discrete levels (issue 762).
 *
 * Every planted fir, hemlock slot (drawn as a pine) and krummholz is assigned one of a
 * handful of grown variants. Each frame the camera moves, the trees near it are sorted
 * by distance: the nearest few get the hero mesh, the rest inside the mid reach get the
 * mid mesh, and every tree beyond is one impostor quad in a single draw. Mid and impostor
 * hand over with a matched screen-door dither. None of them casts: shadows are drawn apart
 * (plantShadows.ts), so they hold still while a tree changes level or leaves the screen.
 *
 * Positions, scales, turns and colliders are the planting's own (trees.ts); only how the
 * trees are drawn changes, so saved worlds load as before.
 */
import * as THREE from 'three/webgpu'
import { defineParam } from '../../../../shared/params'
import { retire } from '../../../core/retire'
import { drain, type SliceStep } from '../../../core/sliced'
import { PlantShadows } from '../plantShadows'
import { CONIFER_FADE, CONIFER_SHADOWS } from './coniferMaterial'
import { redwoodTree } from '../redwoods/redwoodTree'
import type { RawMesh } from './coniferTree'
import { geometryFromRaw } from './rawGeometry'
import { CONIFER_VARIANTS, growVariant, type ConiferVariantDef } from './coniferVariants'
import { takePreparedVariants } from './coniferPrep'
export { CONIFER_VARIANTS, coniferVariant, type ConiferKind, type ConiferVariantDef } from './coniferVariants'
import { bakeImpostors, impostorGeometry, impostorMaterial, type ImpostorAtlas, type ImpostorUniforms } from './coniferImpostor'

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
export const CONIFER_PHONE_BAND = { share: 1 / 7, least: 6 } as const
export function coniferHandoverBand(mobile: boolean, midReach: number): number {
  if (!mobile) return CONIFER_HANDOVER_BAND
  return Math.min(CONIFER_HANDOVER_BAND, Math.max(CONIFER_PHONE_BAND.least, midReach * CONIFER_PHONE_BAND.share))
}

export const IMPOSTOR_FAR = { mobile: 1600, desktop: 2000 } as const
export function coniferImpostorFar(mobile: boolean, drawDistance: number): number {
  return Math.min(drawDistance, mobile ? IMPOSTOR_FAR.mobile : IMPOSTOR_FAR.desktop)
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
  base: THREE.BufferGeometry; detail: THREE.BufferGeometry | null; radius: number; centerY: number
  /** A light mesh drawn from the level's mesh reach out to `farReach` (a giant redwood), or none. */
  far: THREE.BufferGeometry | null; farReach: number
  /** Mesh only out to this (a fallen log): no impostor. 0 for a variant that has a picture. */
  meshOnly: number
  /** How far from its axis the trunk stands at the soil, root flare and all (metres at unit scale, #1067). */
  trunk: number
  /** The shape that casts. It draws from the base's own vertex buffers, so the two live and are disposed together. */
  flat?: THREE.BufferGeometry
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

/**
 * The same crown with each bent foliage card laid flat between its four corners: about two fifths fewer
 * triangles for about the same outline, without the fold. It shares the crown's vertices and has only its own
 * index. Each card must have vertices of its own, in one run, as the builders write them.
 */
export function flatCards(crown: THREE.BufferGeometry): THREE.BufferGeometry {
  const from = crown.index!.array, leaf = crown.getAttribute('leaf'), uv = crown.getAttribute('uv'), at = crown.getAttribute('position')
  const to: number[] = [], a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
  const facing = (i: number, j: number, k: number, out: THREE.Vector3) => {
    a.fromBufferAttribute(at, i)
    b.fromBufferAttribute(at, j).sub(a)
    return out.fromBufferAttribute(at, k).sub(a).cross(b).negate()
  }
  const was = new THREE.Vector3()
  for (let i = 0; i < from.length;) {
    // A card is a run of triangles that keep to vertices already met.
    const start = i, first = Math.min(from[i], from[i + 1], from[i + 2])
    let last = first
    do {
      last = Math.max(last, from[i], from[i + 1], from[i + 2])
      i += 3
    } while (i < from.length && Math.min(from[i], from[i + 1], from[i + 2]) <= last)
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity
    for (let k = first; k <= last; k++) {
      u0 = Math.min(u0, uv.getX(k)); u1 = Math.max(u1, uv.getX(k))
      v0 = Math.min(v0, uv.getY(k)); v1 = Math.max(v1, uv.getY(k))
    }
    /** The vertex nearest one corner of the card's picture. */
    const corner = (right: number, up: number) => {
      let best = first, most = -Infinity
      for (let k = first; k <= last; k++) {
        const score = right * (uv.getX(k) - u0) / (u1 - u0 || 1) + up * (uv.getY(k) - v0) / (v1 - v0 || 1)
        if (score > most) { most = score; best = k }
      }
      return best
    }
    const p = corner(-1, -1), q = corner(1, -1), r = corner(1, 1), t = corner(-1, 1)
    if (i - start <= 6 || leaf.getX(first) < 0.5 || new Set([p, q, r, t]).size < 4) {
      for (let k = start; k < i; k++) to.push(from[k])
      continue
    }
    facing(from[start], from[start + 1], from[start + 2], was)
    if (facing(p, q, r, c).dot(was) >= 0) to.push(p, q, r, p, r, t)
    else to.push(p, r, q, p, t, r)
  }
  const flat = new THREE.BufferGeometry()
  for (const [name, attribute] of Object.entries(crown.attributes)) flat.setAttribute(name, attribute)
  flat.setIndex(to)
  return flat
}
/** A redwood, its log and its stump cast the shape they are drawn in: their boughs are trimmed sprays, not whole cards. */
const castsFlat = (def: ConiferVariantDef) => !def.upright && !def.meshOnly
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
    made.push({ picture: pair?.picture, base, detail, radius, centerY, far: far ?? null, farReach: far ? def.farReach ?? 0 : 0, meshOnly: def.meshOnly ?? 0, trunk: trunkAtSoil(base, def.stem.radius) })
    // Wrapping the worker's is quick, and it hands them over only once: no pause a dropped world could end at.
    if (!pair) yield
  }
  built.set(deep, made)
  // What casts, one at a time as well. A world dropped at one of these pauses leaves the rest to the next forest.
  for (const [v, def] of CONIFER_VARIANTS.entries()) if (castsFlat(def)) {
    made[v].flat ??= flatCards(made[v].base)
    yield
  }
  return made
}

/** Only the four redwood pictures need untrimmed middle cards. Keep
 * those meshes just for the bake and reuse every other live mesh. */
export function bakeForestPictures(renderer: THREE.WebGPURenderer, pictured: Built[], sprays: THREE.Texture,
  frame: number, upright?: readonly boolean[]): ImpostorAtlas {
  const meshes = pictured.map((variant, i) => {
    const { base, picture } = variant
    if (picture) {
      variant.picture = undefined
      return geometryFromRaw(picture)
    }
    const def = CONIFER_VARIANTS[i]
    return def.form === 'redwood' ? redwoodTree(def.age ?? 'giant', def.seed, 'bake') : base
  })
  try {
    return bakeImpostors(renderer, meshes, sprays, frame, upright)
  } finally {
    meshes.forEach((mesh, i) => { if (mesh !== pictured[i].base) mesh.dispose() })
  }
}

// One forest exists at a time. Its uniforms and the impostor material are shared by every
// forest of the session so a rebuilt world reuses compiled pipelines.
const UNIFORMS: ImpostorUniforms = { near: { value: 140 }, band: { value: 15 }, worldSize: { value: 0 }, far: { value: 2000 } }
let impostorCache: { key: string; atlas: ImpostorAtlas; material?: THREE.MeshStandardNodeMaterial } | undefined

const CELL = 32
/** Detail fade band, metres, and how far the near radius may move per update. */
const DETAIL_BAND = 12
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
  far: number
}

export class ConiferForest {
  readonly group = new THREE.Group()
  /** The trees' shadows, from the base crown at every level. */
  readonly shadows = new PlantShadows(this.group, CONIFER_SHADOWS)
  private readonly data: Float32Array
  private readonly count: number
  private readonly variants: Built[]
  /** Whether this world plants an upright tree, a redwood: its atlas holds every variant. */
  private readonly grove: boolean
  private readonly hero: THREE.InstancedMesh[] = []
  private readonly mid: THREE.InstancedMesh[] = []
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
  stats = { hero: 0, mid: 0, far: 0, impostors: 0, triangles: 0 }

  constructor(trees: readonly PlantedConifer[], private readonly worldSize: number,
    readonly material: THREE.MeshStandardNodeMaterial, private readonly deep = true) {
    // A world with no upright tree (no redwood) draws and bakes the twelve variants it always
    // had: the same atlas, texel for texel, and none of the redwoods' atlas memory. Upright
    // variants are last in the table, so every index a tree carries stays good.
    const all = coniferVariants(deep)
    this.grove = trees.some(t => CONIFER_VARIANTS[t.variant]?.upright)
    this.variants = this.grove ? all : all.slice(0, CONIFER_VARIANTS.findIndex(def => def.upright))
    this.group.name = 'Alpine conifers'
    this.count = trees.length
    this.data = new Float32Array(trees.length * STRIDE)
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
    this.variants.forEach((v, i) => {
      const make = (geometry: THREE.BufferGeometry, mat: THREE.Material, capacity: number, name: string) => {
        const mesh = new THREE.InstancedMesh(geometry, mat, Math.max(1, capacity))
        mesh.name = name
        mesh.count = 0
        mesh.frustumCulled = false
        mesh.receiveShadow = true
        mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
        mesh.setColorAt(0, this.c.setRGB(1, 1, 1))
        mesh.instanceColor!.setUsage(THREE.StreamDrawUsage)
        this.group.add(mesh)
        return mesh
      }
      const n = counts[i]
      // Every level shares the one material (coniferMaterial.ts CONIFER_FADE).
      const detail = make(v.detail ?? v.base, material, v.detail ? Math.min(n, 48) : 1, `Conifer ${i} detail`)
      detail.userData.coniferDetail = true
      this.hero.push(detail)
      this.mid.push(make(v.base, material, n, `Conifer ${i} base`))
      this.shadows.kind(`Conifer ${i}`, castsFlat(CONIFER_VARIANTS[i]) ? v.flat ??= flatCards(v.base) : v.base, material)
      if (v.far) {
        // The material fades this mesh in past the mesh reach and out at its own (coniferMaterial.ts).
        const far = make(v.far, material, n, `Conifer ${i} far`)
        far.userData.coniferReach = v.farReach
        far.userData.coniferFrom = true
        this.farOf[i] = far
        this.far.push(far)
      }
      // How wide its foot is, for the ground's colour (coniferMaterial.ts trunkFoot).
      for (const mesh of [detail, this.mid[i], this.farOf[i]]) if (mesh) mesh.userData.coniferTrunk = v.trunk
      // A mesh-only variant stays a mesh out to its own reach and has nothing beyond.
      if (v.meshOnly) for (const mesh of [detail, this.mid[i]]) mesh.userData.coniferReach = v.meshOnly
      // An upright tree's meshes leave over the second half of the band (coniferMaterial.ts leavesLate).
      if (CONIFER_VARIANTS[i].upright) {
        for (const mesh of [detail, this.mid[i], this.farOf[i]]) if (mesh) mesh.userData.coniferLate = true
      }
    })
    for (const t of trees) this.shadows.plant(t.variant, t.x, t.y, t.z, t.yaw, t.girth, t.height)
    this.shadows.ready(worldSize)
  }

  private cellKey(cx: number, cz: number): number {
    const n = this.cellsPerSide
    return ((cz % n) + n) % n * n + ((cx % n) + n) % n
  }

  get baked(): boolean { return !!this.impostor }

  /** Bake (or reuse) the impostor atlas and build the one far draw. Call behind the cover. */
  bake(renderer: THREE.WebGPURenderer, frame: number, prepare?: (material: THREE.MeshStandardNodeMaterial) => void, views: 2 | 3 = 3): void {
    if (this.impostor) return
    // The sprays texture's version is in the key: a finer atlas swapped in rebakes.
    const sprays = this.material.map!
    const key = `${frame}:${sprays.uuid}:${sprays.version}:${this.deep ? 'deep' : 'plain'}:${views}:${this.variants.length}`
    if (!impostorCache || impostorCache.key !== key) {
      impostorCache?.atlas.dispose()
      impostorCache?.material?.dispose()
      // Mesh-only variants, last in the table, take no block.
      const pictured = this.variants.filter(v => !v.meshOnly)
      const upright = this.grove ? pictured.map((_, v) => !!CONIFER_VARIANTS[v].upright) : undefined
      const atlas = bakeForestPictures(renderer, pictured, sprays, frame, upright)
      // A variant with a far mesh is a picture only past its own reach.
      pictured.forEach((v, i) => { if (v.farReach > 0) atlas.variants[i].near = v.farReach })
      impostorCache = { key, atlas }
    }
    const geometry = impostorGeometry(this.count)
    const tree = geometry.getAttribute('tree') as THREE.InstancedBufferAttribute
    const form = geometry.getAttribute('form') as THREE.InstancedBufferAttribute
    let pictures = 0
    for (let i = 0; i < this.count; i++) {
      const o = i * STRIDE, d = this.data
      if (this.variants[d[o + 7]].meshOnly) continue
      tree.setXYZW(pictures, d[o], d[o + 1], d[o + 2], d[o + 3])
      form.setXYZW(pictures, d[o + 4], d[o + 5], d[o + 7], d[o + 6])
      pictures++
    }
    geometry.instanceCount = pictures
    if (!impostorCache.material) {
      impostorCache.material = impostorMaterial(impostorCache.atlas, this.uniforms, views)
      prepare?.(impostorCache.material)
    }
    const material = impostorCache.material
    this.impostor = new THREE.Mesh(geometry, material)
    this.impostor.name = 'Conifer impostors'
    this.impostor.frustumCulled = false
    this.impostor.receiveShadow = true
    this.group.add(this.impostor)
    this.stats.impostors = pictures
  }

  /** Drop the impostors so the next bake draws them again (after the atlas changed). */
  unbake(): void {
    if (!this.impostor) return
    const impostor = this.impostor
    this.impostor = undefined
    impostor.removeFromParent()
    impostor.geometry.dispose()
    retire(impostor)
  }

  get bakeMs(): number { return impostorCache?.atlas.bakeMs ?? 0 }

  /**
   * One tiny instance of every level and material, and every shadow caster, placed in front of the
   * camera for the covered pipeline draw. The live level meshes can hold no trees at that
   * moment, and a pipeline first built when a tree comes into view is a freeze in play.
   */
  *warmMeshes(camera: THREE.Camera): Iterable<THREE.Mesh> {
    if (!this.warm.length) {
      const mesh = new THREE.InstancedMesh(this.variants[0].base, this.material, 1)
      mesh.name = 'Conifer warm-up'
      mesh.visible = false
      mesh.frustumCulled = false
      mesh.castShadow = mesh.receiveShadow = true
      mesh.setColorAt(0, this.c.setRGB(1, 1, 1))
      this.group.add(mesh)
      this.warm.push(mesh)
    }
    for (const mesh of this.warm) {
      camera.getWorldDirection(this.p).multiplyScalar(4).add(camera.position)
      mesh.setMatrixAt(0, this.m.compose(this.p, this.q.identity(), this.s.setScalar(0.001)))
      mesh.instanceMatrix.needsUpdate = true
      yield mesh
    }
    yield* this.shadows.warm(camera)
    if (this.impostor) yield this.impostor
  }

  /** Choose each tree's level for this camera. */
  update(camera: THREE.Camera, frustum: THREE.Frustum | null, view: ConiferView): void {
    const cam = camera.position
    const size = this.worldSize, half = size / 2
    // Without impostors the meshes carry the whole draw distance.
    const midReach = this.impostor ? view.midReach : view.far
    this.uniforms.near.value = midReach
    this.uniforms.band.value = view.band
    this.uniforms.far.value = view.far
    CONIFER_FADE.near.value = this.impostor ? midReach : 1e9
    CONIFER_FADE.band.value = view.band
    const reach = midReach + view.band
    // A variant with a far mesh (a giant redwood) is gathered out to its own reach where that
    // lies past the level's: there it draws the far mesh, and its impostor starts beyond.
    let gather = reach
    for (let v = 0; v < this.variants.length; v++) {
      const ownReach = this.farOf[v] ? this.variants[v].farReach : this.variants[v].meshOnly
      const own = this.impostor && ownReach > midReach ? ownReach + view.band : 0
      this.limits[v] = Math.max(reach, own)
      gather = Math.max(gather, own)
    }
    const span = Math.ceil(gather / CELL)
    const cx = Math.floor((cam.x + half) / CELL), cz = Math.floor((cam.z + half) / CELL)
    const order = this.order
    order.length = 0
    const d = this.data
    const seen = span * 2 + 1 >= this.cellsPerSide
    if (seen) for (const list of this.cells.values()) this.visit(list, cam, frustum)
    else for (let z = -span; z <= span; z++) for (let x = -span; x <= span; x++) {
      const list = this.cells.get(this.cellKey(cx + x, cz + z))
      if (list) this.visit(list, cam, frustum)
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
    stats.hero = stats.mid = stats.far = stats.triangles = 0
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
      if (far && dist > midReach && this.limits[variant] > reach) {
        let list = this.wanted.get(far)
        if (!list) this.wanted.set(far, list = [])
        list.push(i)
        stats.far++
      }
      // A mesh-only variant keeps its one mesh out to its own reach.
      if (dist > reach && !this.variants[variant].meshOnly) continue
      const mesh = this.mid[variant]
      stats.mid++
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
    for (const group of [this.hero, this.mid, this.far]) for (const mesh of group) {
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
      stats.triangles += want.length * mesh.geometry.index!.count / 3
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
  private visit(list: number[], cam: THREE.Vector3, frustum: THREE.Frustum | null): void {
    const d = this.data, size = this.worldSize
    for (const i of list) {
      const o = i * STRIDE
      let dx = d[o] - cam.x, dz = d[o + 2] - cam.z
      let kx = 0, kz = 0
      if (size > 0) { kx = Math.round(dx / size); kz = Math.round(dz / size); dx -= size * kx; dz -= size * kz }
      const v = this.variants[d[o + 7]]
      // The material and billboard dissolve by distance to the trunk root.
      // Only culling needs the scaled crown's centre and radius.
      const dist = Math.hypot(dx, d[o + 1] - cam.y, dz)
      if (dist > this.limits[d[o + 7]]) continue
      const radius = v.radius * Math.max(d[o + 4], d[o + 5])
      if (frustum) {
        this.sphere.center.set(cam.x + dx, d[o + 1] + v.centerY * d[o + 5], cam.z + dz)
        this.sphere.radius = radius
        if (!frustum.intersectsSphere(this.sphere)) continue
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
      if (!this.variants[d[i * STRIDE + 7]].detail) continue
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

  dispose(): void {
    this.shadows.clear()
    for (const list of [this.hero, this.mid, this.far, this.warm]) {
      for (const mesh of list) mesh.dispose()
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
