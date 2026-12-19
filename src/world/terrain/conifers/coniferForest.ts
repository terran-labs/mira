/**
 * The Alpine conifer forest, drawn per tree at three discrete levels (issue 762).
 *
 * Every planted fir, hemlock slot (drawn as a pine) and krummholz is assigned one of a
 * handful of grown variants. Each frame the camera moves, the trees near it are sorted
 * by distance: the nearest few get the hero mesh, the rest inside the mid reach get the
 * mid mesh (the nearer of those cast shadows), and every tree beyond is one impostor quad
 * in a single draw. Mid and impostor hand over with a matched screen-door dither.
 *
 * Positions, scales, turns and colliders are the planting's own (trees.ts); only how the
 * trees are drawn changes, so saved worlds load as before.
 */
import * as THREE from 'three/webgpu'
import { cameraPosition, float, length, positionWorld, uniform } from 'three/tsl'
import { defineParam } from '../../../../shared/params'
import { CONIFER_ALPHA_CUTOFF } from './coniferAtlas'
import { sprayOpacity } from './coniferMaterial'
import { coniferGeometry, coniferSpec, growConifer, type ConiferForm } from './coniferTree'
import { alderShrub, alderTree } from './broadleafTree'
import { krummholzMat } from './krummholz'
import { bakeImpostors, ditherThreshold, impostorGeometry, impostorMaterial, type ImpostorAtlas, type ImpostorUniforms } from './coniferImpostor'

export const coniferHeroReach = defineParam({
  id: 'trees.coniferHeroReach', label: 'Full detail conifers out to, metres', group: 'Graphics', scope: 'client',
  default: 28, min: 0, max: 60, step: 1,
})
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
export const coniferMidReach = defineParam({
  id: 'trees.coniferMidReach', label: 'Mesh conifers out to, metres (impostors beyond)', group: 'Graphics', scope: 'client',
  default: 140, min: 30, max: 400, step: 5,
})

export interface ConiferVariantDef { form: ConiferForm | 'alder' | 'alderShrub' | 'krumMat'; stems?: number; seed: number; stem: { radius: number; tip: number; height: number; lean: number } }

const FIR_STEM = { height: 4.2, radius: 0.52, tip: 0.37, lean: 0.08 }
const PINE_STEM = { height: 3.5, radius: 0.58, tip: 0.4, lean: 0.18 }
const KRUM_STEM = { height: 2.4, radius: 0.35, tip: 0.2, lean: 0.65 }
const YOUNG_STEM = { height: 4.2, radius: 0.36, tip: 0.24, lean: 0.05 }
/** SPECIES.broadleaf's collider stem (sceneryCatalog.ts). */
const ALDER_STEM = { height: 3.4, radius: 0.45, tip: 0.3, lean: 0 }

/** Grown variants. Fixed seeds: every world shares them, so their impostors bake once a session. */
export const CONIFER_VARIANTS: readonly ConiferVariantDef[] = [
  { form: 'fir', seed: 1, stem: FIR_STEM },
  { form: 'fir', seed: 2, stem: FIR_STEM },
  { form: 'old', seed: 3, stem: FIR_STEM },
  { form: 'young', seed: 4, stem: YOUNG_STEM },
  { form: 'krum', seed: 7, stem: KRUM_STEM },
  { form: 'hemlock', seed: 8, stem: PINE_STEM },
  // Bank broadleaves: a single alder, a clump of two or three trunks, and a thicket.
  { form: 'alder', stems: 1, seed: 9, stem: ALDER_STEM },
  { form: 'alder', stems: 3, seed: 10, stem: ALDER_STEM },
  { form: 'alderShrub', seed: 11, stem: ALDER_STEM },
  // Treeline krummholz: a low wind-flagged mat with one leader on the collider's axis.
  { form: 'krumMat', seed: 12, stem: KRUM_STEM },
]
// The pine (coniferTree.ts 'pine') is not grown for Alpine: its tufts still read as
// paddles. Add it back here once they read as pine.

export type ConiferKind = 'fir' | 'pine' | 'krum' | 'alder'

/** Which variant draws a planted tree. Small trees are young, the largest firs old growth. */
export function coniferVariant(kind: ConiferKind, scale: number, hash: number, altitude = 0): number {
  // Krummholz up the mountain is a mat; only the lake's islet trees (a few metres above the
  // water) keep the small upright form.
  if (kind === 'krum') return altitude > 30 ? 9 : 4
  // Small bank broadleaves are thickets; the rest single or clumped trunks, half and half.
  if (kind === 'alder') return scale < 0.5 ? 8 : 6 + ((hash >>> 3) & 1)
  if (scale < 0.5) return 3
  // The hemlock slot draws as mountain hemlock (the pine is not grown, see CONIFER_VARIANTS).
  if (kind === 'pine') return 5
  // Old growth only among the very largest, and not all of them.
  if (scale > 1.45 && ((hash >>> 5) & 3) !== 0) return 2
  return (hash >>> 3) & 1
}

export interface PlantedConifer { x: number; y: number; z: number; yaw: number; girth: number; height: number; tint: number; variant: number }

interface Built { hero: THREE.BufferGeometry; mid: THREE.BufferGeometry; radius: number; centerY: number }
const built = new Map<boolean, Built[]>()
/** Grow every variant once per session (about 0.1 s). */
export function coniferVariants(deep = true): Built[] {
  const cached = built.get(deep)
  if (cached) return cached
  const limit = 6 / 1.15
  const made = CONIFER_VARIANTS.map(def => {
    let hero: THREE.BufferGeometry, mid: THREE.BufferGeometry
    if (def.form === 'alder') {
      hero = alderTree(def.seed, 'hero', def.stem, limit, def.stems)
      mid = alderTree(def.seed, 'mid', def.stem, limit, def.stems)
    } else if (def.form === 'krumMat') {
      hero = krummholzMat(def.seed, 'hero', def.stem, limit)
      mid = krummholzMat(def.seed, 'mid', def.stem, limit)
    } else if (def.form === 'alderShrub') {
      // One level: a thicket has few cards, and its impostor takes over beyond.
      hero = mid = alderShrub(def.seed, 7.4, limit)
    } else {
      const skeleton = growConifer(coniferSpec(def.form, def.stem, limit), def.seed)
      hero = coniferGeometry(skeleton, 'hero', deep)
      mid = coniferGeometry(skeleton, 'mid')
    }
    hero.computeBoundingBox()
    const box = hero.boundingBox!
    const centerY = (box.min.y + box.max.y) / 2
    const radius = Math.hypot(Math.max(-box.min.x, box.max.x, -box.min.z, box.max.z), (box.max.y - box.min.y) / 2)
    return { hero, mid, radius, centerY }
  })
  built.set(deep, made)
  return made
}

// One forest exists at a time. Its uniforms and the impostor material are shared by every
// forest of the session so a rebuilt world reuses compiled pipelines.
const UNIFORMS: ImpostorUniforms = { near: { value: 140 }, band: { value: 15 }, worldSize: { value: 0 }, far: { value: 2000 } }
const MID_NEAR = uniform(140)
const MID_BAND = uniform(15)
let impostorCache: { key: string; atlas: ImpostorAtlas; material?: THREE.MeshStandardNodeMaterial } | undefined

const CELL = 32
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
}

export class ConiferForest {
  readonly group = new THREE.Group()
  private readonly data: Float32Array
  private readonly count: number
  private readonly variants: Built[]
  private readonly hero: THREE.InstancedMesh[] = []
  private readonly mid: THREE.InstancedMesh[] = []
  private readonly midShadow: THREE.InstancedMesh[] = []
  private readonly cells = new Map<number, number[]>()
  private readonly cellsPerSide: number
  private impostor?: THREE.Mesh
  readonly uniforms = UNIFORMS
  private readonly midNear = MID_NEAR
  private readonly midBand = MID_BAND
  private readonly wasHero = new Set<number>()
  private readonly wanted = new Map<THREE.InstancedMesh, number[]>()
  private readonly slots = new Map<THREE.InstancedMesh, { of: Map<number, number>; free: Set<number> }>()
  private readonly keep = new Set<number>()
  private readonly warm: THREE.InstancedMesh[] = []
  private readonly order: number[] = []
  private readonly dist: Float32Array
  private readonly m = new THREE.Matrix4()
  private readonly q = new THREE.Quaternion()
  private readonly p = new THREE.Vector3()
  private readonly s = new THREE.Vector3()
  private readonly c = new THREE.Color()
  private readonly sphere = new THREE.Sphere()
  /** Triangles drawn by meshes at the last selection, for the performance report. */
  stats = { hero: 0, mid: 0, midShadow: 0, impostors: 0, triangles: 0 }

  constructor(trees: readonly PlantedConifer[], private readonly worldSize: number,
    readonly material: THREE.MeshStandardNodeMaterial, readonly midMaterial: THREE.MeshStandardNodeMaterial, deep = true) {
    this.variants = coniferVariants(deep)
    this.group.name = 'Alpine conifers'
    this.count = trees.length
    this.data = new Float32Array(trees.length * STRIDE)
    this.dist = new Float32Array(trees.length)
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
    const near = this.midNear, band = this.midBand
    const atlas = material.map!
    // Zero coverage where the dither hands the pixel to the impostor; the alpha test drops it.
    const fade = length(positionWorld.sub(cameraPosition)).sub(near).div(band).clamp()
    midMaterial.userData.coniferFade ??= fade.greaterThan(ditherThreshold()).select(float(0), sprayOpacity(atlas))
    midMaterial.opacityNode = midMaterial.userData.coniferFade
    midMaterial.alphaTest = CONIFER_ALPHA_CUTOFF
    const counts = new Array(this.variants.length).fill(0)
    for (const t of trees) counts[t.variant]++
    this.variants.forEach((v, i) => {
      const make = (geometry: THREE.BufferGeometry, mat: THREE.Material, capacity: number, name: string, shadow: boolean) => {
        const mesh = new THREE.InstancedMesh(geometry, mat, Math.max(1, capacity))
        mesh.name = name
        mesh.count = 0
        mesh.frustumCulled = false
        mesh.castShadow = shadow
        mesh.receiveShadow = true
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
        mesh.setColorAt(0, this.c.setRGB(1, 1, 1))
        mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage)
        this.group.add(mesh)
        return mesh
      }
      const n = counts[i]
      this.hero.push(make(v.hero, material, Math.min(n, 24), `Conifer ${i} hero`, true))
      this.mid.push(make(v.mid, midMaterial, n, `Conifer ${i} mid`, false))
      this.midShadow.push(make(v.mid, midMaterial, n, `Conifer ${i} mid shadow`, true))
    })
  }

  private cellKey(cx: number, cz: number): number {
    const n = this.cellsPerSide
    return ((cz % n) + n) % n * n + ((cx % n) + n) % n
  }

  get baked(): boolean { return !!this.impostor }

  /** Bake (or reuse) the impostor atlas and build the one far draw. Call behind the cover. */
  bake(renderer: THREE.WebGPURenderer, frame: number, prepare?: (material: THREE.MeshStandardNodeMaterial) => void): void {
    if (this.impostor) return
    // The sprays texture's version is in the key: a finer atlas swapped in rebakes.
    const sprays = this.material.map!
    const key = `${frame}:${sprays.uuid}:${sprays.version}:${this.variants === coniferVariants(true) ? 'deep' : 'plain'}`
    if (!impostorCache || impostorCache.key !== key) {
      impostorCache?.atlas.dispose()
      impostorCache?.material?.dispose()
      impostorCache = { key, atlas: bakeImpostors(renderer, this.variants.map(v => v.hero), this.material.map!, frame) }
    }
    const geometry = impostorGeometry(this.count)
    const tree = geometry.getAttribute('tree') as THREE.InstancedBufferAttribute
    const form = geometry.getAttribute('form') as THREE.InstancedBufferAttribute
    for (let i = 0; i < this.count; i++) {
      const o = i * STRIDE, d = this.data
      tree.setXYZW(i, d[o], d[o + 1], d[o + 2], d[o + 3])
      form.setXYZW(i, d[o + 4], d[o + 5], d[o + 7], d[o + 6])
    }
    geometry.instanceCount = this.count
    if (!impostorCache.material) {
      impostorCache.material = impostorMaterial(impostorCache.atlas, this.uniforms)
      prepare?.(impostorCache.material)
    }
    const material = impostorCache.material
    this.impostor = new THREE.Mesh(geometry, material)
    this.impostor.name = 'Conifer impostors'
    this.impostor.frustumCulled = false
    this.impostor.receiveShadow = true
    this.group.add(this.impostor)
    this.stats.impostors = this.count
  }

  /** Drop the impostors so the next bake draws them again (after the atlas changed). */
  unbake(): void {
    if (!this.impostor) return
    this.impostor.removeFromParent()
    this.impostor.geometry.dispose()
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
      for (const [geometry, material, shadow] of [[v.hero, this.material, true], [v.mid, this.midMaterial, false], [v.mid, this.midMaterial, true]] as const) {
        const mesh = new THREE.InstancedMesh(geometry, material, 1)
        mesh.name = 'Conifer warm-up'
        mesh.visible = false
        mesh.frustumCulled = false
        mesh.castShadow = shadow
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
    const midReach = this.impostor ? view.midReach : view.far
    this.uniforms.near.value = midReach
    this.uniforms.band.value = view.band
    this.uniforms.far.value = view.far
    this.midNear.value = this.impostor ? midReach : 1e9
    this.midBand.value = view.band
    const reach = midReach + view.band
    const span = Math.ceil(reach / CELL)
    const cx = Math.floor((cam.x + half) / CELL), cz = Math.floor((cam.z + half) / CELL)
    const order = this.order
    order.length = 0
    const d = this.data
    const seen = span * 2 + 1 >= this.cellsPerSide
    const visit = (list: number[]) => {
      for (const i of list) {
        const o = i * STRIDE
        let dx = d[o] - cam.x, dz = d[o + 2] - cam.z
        if (size > 0) { dx -= size * Math.round(dx / size); dz -= size * Math.round(dz / size) }
        const v = this.variants[d[o + 7]]
        const cy = d[o + 1] + v.centerY * d[o + 5] - cam.y
        const dist = Math.hypot(dx, cy, dz)
        if (dist > reach + v.radius) continue
        if (frustum) {
          this.sphere.center.set(cam.x + dx, cam.y + cy, cam.z + dz)
          this.sphere.radius = v.radius * Math.max(d[o + 4], d[o + 5])
          if (!frustum.intersectsSphere(this.sphere)) continue
        }
        this.dist[i] = dist
        order.push(i)
      }
    }
    if (seen) for (const list of this.cells.values()) visit(list)
    else for (let z = -span; z <= span; z++) for (let x = -span; x <= span; x++) {
      const list = this.cells.get(this.cellKey(cx + x, cz + z))
      if (list) visit(list)
    }
    order.sort((a, b) => this.dist[a] - this.dist[b])
    // Choose each tree's level, then keep every tree in the instance slot it already has
    // while it stays at that level. Motion vectors compare a slot with its own previous
    // matrix (three's previousInstanceMatrix), so re-sorting slots by distance each frame
    // would show temporal anti-aliasing a tree jumping to another tree's place.
    for (const list of this.wanted.values()) list.length = 0
    let heroes = 0
    const stats = this.stats
    stats.hero = stats.mid = stats.midShadow = stats.triangles = 0
    for (const i of order) {
      const o = i * STRIDE
      const variant = d[o + 7], dist = this.dist[i]
      // A tree already in full detail keeps it a little further, so the boundary does not chatter.
      const heroReach = view.heroReach + (this.wasHero.has(i) ? 3 : 0)
      let mesh: THREE.InstancedMesh
      if (heroes < view.heroCount && dist < heroReach) {
        mesh = this.hero[variant]
        heroes++
        stats.hero++
        this.wasHero.add(i)
      } else {
        this.wasHero.delete(i)
        const shadow = view.shadows && dist < view.shadowReach
        mesh = shadow ? this.midShadow[variant] : this.mid[variant]
        if (shadow) stats.midShadow++; else stats.mid++
      }
      let list = this.wanted.get(mesh)
      if (!list) this.wanted.set(mesh, list = [])
      list.push(i)
    }
    for (const group of [this.hero, this.mid, this.midShadow]) for (const mesh of group) {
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
      for (const i of want) {
        let slot = slots.of.get(i)
        if (slot === undefined) {
          const reuse = slots.free.values().next()
          if (!reuse.done) { slot = reuse.value; slots.free.delete(slot) }
          else if (mesh.count < mesh.instanceMatrix.count) slot = mesh.count++
          else continue
          slots.of.set(i, slot)
          const t = d[i * STRIDE + 6]
          mesh.setColorAt(slot, this.c.setRGB(t, t * 0.98, t * 0.94))
        }
        // Rewritten every time: identical while the tree stays put, moved a world's width
        // when the camera crosses the seam.
        const o = i * STRIDE
        let x = d[o], z = d[o + 2]
        if (size > 0) { x -= size * Math.round((x - cam.x) / size); z -= size * Math.round((z - cam.z) / size) }
        const yaw = d[o + 3] / 2
        this.q.set(0, Math.sin(yaw), 0, Math.cos(yaw))
        this.m.compose(this.p.set(x, d[o + 1], z), this.q, this.s.set(d[o + 4], d[o + 5], d[o + 4]))
        mesh.setMatrixAt(slot, this.m)
        dirty = true
      }
      // Give back trailing empty slots so the draw does not grow without end.
      while (mesh.count > 0 && slots.free.has(mesh.count - 1)) slots.free.delete(--mesh.count)
      stats.triangles += want.length * mesh.geometry.index!.count / 3
      // An empty level is not drawn at all (no zero-count draw, one draw call fewer).
      mesh.visible = mesh.count > 0
      if (!dirty || !mesh.count) continue
      mesh.instanceMatrix.clearUpdateRanges()
      mesh.instanceMatrix.addUpdateRange(0, mesh.count * 16)
      mesh.instanceMatrix.needsUpdate = true
      mesh.instanceColor!.clearUpdateRanges()
      mesh.instanceColor!.addUpdateRange(0, mesh.count * 3)
      mesh.instanceColor!.needsUpdate = true
    }
  }

  dispose(): void {
    for (const list of [this.hero, this.mid, this.midShadow, this.warm]) for (const mesh of list) mesh.dispose()
    this.impostor?.geometry.dispose()
    this.group.removeFromParent()
  }
}
