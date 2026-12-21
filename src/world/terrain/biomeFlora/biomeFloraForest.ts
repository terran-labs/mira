/**
 * Generic 3-tier continuous LOD procedural biome flora forest renderer (#802).
 *
 * Mirrors Mira's proven `ConiferForest` (`coniferForest.ts`) architecture while remaining
 * biome-agnostic so Desert plugs in today and Fire, Glacial, Tropic, and Mire plug straight in
 * with zero refactor:
 *   - Tier 0 (Hero 3D): closest `heroCount` plants inside `heroReach`
 *   - Tier 1 (Mid 3D): instanced mid-LOD meshes inside `midReach`, split into shadow-casting vs non-shadow
 *   - Tier 2 (Far Impostors): 1 shared draw call via Mira's hemi-octahedral `coniferImpostor.ts`
 *
 * Uses `StreamDrawUsage` with ranged GPU uploads, stable per-instance slots for TAAU motion
 * vectors, toroidal world-wrap, matched screen-door dither hand-over, and complete `dispose()`.
 */
import * as THREE from 'three/webgpu'
import {
  bakeImpostors,
  impostorGeometry,
  impostorMaterial,
  type ImpostorAtlas,
  type ImpostorUniforms,
} from '../conifers/coniferImpostor'
import { BIOME_FLORA_FADE } from './biomeFloraMaterial'

export interface BiomeFloraVariantSpec {
  readonly id: string
  readonly species: string
  readonly hero: THREE.BufferGeometry
  readonly mid: THREE.BufferGeometry
}

export interface PlantedBiomeFlora {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly yaw: number
  readonly girth: number
  readonly height: number
  readonly tint: number
  readonly variant: number
}

export interface BiomeFloraView {
  readonly heroReach: number
  readonly heroCount: number
  readonly midReach: number
  readonly band: number
  readonly shadowReach: number
  readonly far: number
  readonly shadows: boolean
}

export interface BiomeFloraStats {
  hero: number
  mid: number
  midShadow: number
  impostors: number
  triangles: number
  drawCalls: number
}

interface BuiltVariant {
  readonly id: string
  readonly species: string
  readonly hero: THREE.BufferGeometry
  readonly mid: THREE.BufferGeometry
  readonly radius: number
  readonly centerY: number
  readonly heroTris: number
  readonly midTris: number
}

const CELL = 32
const SHADOW_BAND = 16
const SHADOW_BAND_SHARE = 0.3
const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0)
const EMPTY: readonly number[] = []
const STRIDE = 8

export const BIOME_FLORA_HANDOVER_BAND = 20

export class BiomeFloraForest {
  readonly group = new THREE.Group()
  private readonly data: Float32Array
  private readonly count: number
  private readonly variants: BuiltVariant[]
  private readonly heroMeshes: THREE.InstancedMesh[] = []
  private readonly midMeshes: THREE.InstancedMesh[] = []
  private readonly midShadowMeshes: THREE.InstancedMesh[] = []
  private readonly cells = new Map<number, number[]>()
  private readonly cellsPerSide: number
  private impostor?: THREE.Mesh
  private impostorAtlas?: ImpostorAtlas
  private impostorMat?: THREE.MeshStandardNodeMaterial
  readonly uniforms: ImpostorUniforms = {
    near: { value: 140 },
    band: { value: BIOME_FLORA_HANDOVER_BAND },
    worldSize: { value: 0 },
    far: { value: 2000 },
  }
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

  stats: BiomeFloraStats = { hero: 0, mid: 0, midShadow: 0, impostors: 0, triangles: 0, drawCalls: 0 }

  constructor(
    name: string,
    variants: readonly BiomeFloraVariantSpec[],
    plants: readonly PlantedBiomeFlora[],
    private readonly worldSize: number,
    readonly material: THREE.MeshStandardNodeMaterial,
  ) {
    this.group.name = name
    this.count = plants.length
    this.data = new Float32Array(plants.length * STRIDE)
    this.dist = new Float32Array(plants.length)
    this.uniforms.worldSize.value = worldSize
    this.cellsPerSide = Math.max(1, Math.round(worldSize / CELL))

    this.variants = variants.map(v => {
      v.hero.computeBoundingBox()
      v.mid.computeBoundingBox()
      const box = v.hero.boundingBox!.clone().union(v.mid.boundingBox!)
      const centerY = (box.min.y + box.max.y) * 0.5
      const radius = Math.hypot(
        Math.max(-box.min.x, box.max.x, -box.min.z, box.max.z),
        (box.max.y - box.min.y) * 0.5,
      )
      return {
        id: v.id,
        species: v.species,
        hero: v.hero,
        mid: v.mid,
        radius,
        centerY,
        heroTris: Math.round((v.hero.index ? v.hero.index.count : v.hero.getAttribute('position').count) / 3),
        midTris: Math.round((v.mid.index ? v.mid.index.count : v.mid.getAttribute('position').count) / 3),
      }
    })

    const counts = new Array<number>(this.variants.length).fill(0)
    for (let i = 0; i < plants.length; i++) {
      const t = plants[i]
      const vi = Math.min(this.variants.length - 1, Math.max(0, t.variant | 0))
      counts[vi]++
      this.data.set([t.x, t.y, t.z, t.yaw, t.girth, t.height, t.tint, vi], i * STRIDE)
      const key = this.cellKey(
        Math.floor((t.x + worldSize * 0.5) / CELL),
        Math.floor((t.z + worldSize * 0.5) / CELL),
      )
      let list = this.cells.get(key)
      if (!list) this.cells.set(key, (list = []))
      list.push(i)
    }

    this.variants.forEach((v, i) => {
      const make = (geo: THREE.BufferGeometry, capacity: number, label: string, shadow: boolean) => {
        const mesh = new THREE.InstancedMesh(geo, material, Math.max(1, capacity))
        mesh.name = label
        mesh.count = 0
        mesh.visible = false
        mesh.frustumCulled = false
        mesh.castShadow = shadow
        mesh.receiveShadow = true
        mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
        mesh.setColorAt(0, this.c.setRGB(1, 1, 1))
        mesh.instanceColor!.setUsage(THREE.StreamDrawUsage)
        this.group.add(mesh)
        return mesh
      }
      const n = counts[i]
      // Hero meshes cast shadows when shadows are enabled (nearest few showcase plants).
      this.heroMeshes.push(make(v.hero, Math.min(Math.max(1, n), 32), `${v.id} hero`, true))
      this.midMeshes.push(make(v.mid, n, `${v.id} mid`, false))
      this.midShadowMeshes.push(make(v.mid, n, `${v.id} mid shadow`, true))
    })
  }

  private cellKey(cx: number, cz: number): number {
    const n = this.cellsPerSide
    return (((cz % n) + n) % n) * n + (((cx % n) + n) % n)
  }

  get baked(): boolean {
    return !!this.impostor
  }

  get bakeMs(): number {
    return this.impostorAtlas?.bakeMs ?? 0
  }

  get impostorBytes(): number {
    const a = this.impostorAtlas
    if (!a) return 0
    const px = a.cols * 8 * a.frame * (a.rows * 8 * a.frame)
    return Math.round(px * 4 * 2 * 1.333)
  }

  variantMetrics(): { id: string; species: string; heroTriangles: number; midTriangles: number }[] {
    return this.variants.map(v => ({
      id: v.id,
      species: v.species,
      heroTriangles: v.heroTris,
      midTriangles: v.midTris,
    }))
  }

  /** Bake hemi-octahedral far impostors for all variants behind the loading cover. */
  bake(
    renderer: THREE.WebGPURenderer,
    frame: number,
    prepare?: (material: THREE.MeshStandardNodeMaterial) => void,
    views: 2 | 3 = 3,
  ): void {
    if (this.impostor || !this.count || !this.material.map) return
    const atlas = bakeImpostors(
      renderer,
      this.variants.map(v => v.mid),
      this.material.map,
      frame,
    )
    this.impostorAtlas = atlas
    const geometry = impostorGeometry(this.count)
    const tree = geometry.getAttribute('tree') as THREE.InstancedBufferAttribute
    const form = geometry.getAttribute('form') as THREE.InstancedBufferAttribute
    for (let i = 0; i < this.count; i++) {
      const o = i * STRIDE
      const d = this.data
      tree.setXYZW(i, d[o], d[o + 1], d[o + 2], d[o + 3])
      form.setXYZW(i, d[o + 4], d[o + 5], d[o + 7], d[o + 6])
    }
    geometry.instanceCount = this.count
    const mat = impostorMaterial(atlas, this.uniforms, views)
    mat.name = `${this.group.name} impostors`
    prepare?.(mat)
    this.impostorMat = mat
    const mesh = new THREE.Mesh(geometry, mat)
    mesh.name = `${this.group.name} impostors`
    mesh.frustumCulled = false
    mesh.receiveShadow = true
    this.impostor = mesh
    this.group.add(mesh)
    this.stats.impostors = this.count
  }

  /** Tiny warm-up meshes covering every pipeline state so covered entry precompiles shaders cleanly. */
  *warmMeshes(camera: THREE.Camera): Iterable<THREE.Mesh> {
    if (!this.variants.length) return
    if (!this.warm.length) {
      const v = this.variants[0]
      for (const shadow of [true, false]) {
        const mesh = new THREE.InstancedMesh(v.mid, this.material, 1)
        mesh.name = `${this.group.name} warm-up`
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

  /** Select Hero, Mid (shadow/no-shadow), and Impostor tiers for the current camera pose. */
  update(camera: THREE.Camera, frustum: THREE.Frustum | null, view: BiomeFloraView): void {
    const cam = camera.position
    const size = this.worldSize
    const half = size * 0.5
    const midReach = this.impostor ? view.midReach : view.far
    this.uniforms.near.value = midReach
    this.uniforms.band.value = view.band
    this.uniforms.far.value = view.far
    BIOME_FLORA_FADE.near.value = this.impostor ? midReach : 1e9
    BIOME_FLORA_FADE.band.value = view.band
    const reach = midReach + view.band
    const shadowReach = Math.min(view.shadowReach, reach)
    BIOME_FLORA_FADE.eye.value.copy(cam)
    BIOME_FLORA_FADE.shadowFar.value = view.shadows ? shadowReach : 1e9
    BIOME_FLORA_FADE.shadowBand.value = Math.max(4, Math.min(SHADOW_BAND, shadowReach * SHADOW_BAND_SHARE))

    const span = Math.ceil(reach / CELL)
    const cx = Math.floor((cam.x + half) / CELL)
    const cz = Math.floor((cam.z + half) / CELL)
    const order = this.order
    order.length = 0
    const d = this.data
    const visitAll = span * 2 + 1 >= this.cellsPerSide

    const visit = (list: number[]) => {
      for (let idx = 0; idx < list.length; idx++) {
        const i = list[idx]
        const o = i * STRIDE
        let dx = d[o] - cam.x
        let dz = d[o + 2] - cam.z
        if (size > 0) {
          dx -= size * Math.round(dx / size)
          dz -= size * Math.round(dz / size)
        }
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

    if (visitAll) {
      for (const list of this.cells.values()) visit(list)
    } else {
      for (let z = -span; z <= span; z++) {
        for (let x = -span; x <= span; x++) {
          const list = this.cells.get(this.cellKey(cx + x, cz + z))
          if (list) visit(list)
        }
      }
    }
    order.sort((a, b) => this.dist[a] - this.dist[b])

    for (const list of this.wanted.values()) list.length = 0
    const stats = this.stats
    stats.hero = 0
    stats.mid = 0
    stats.midShadow = 0
    stats.triangles = 0
    stats.drawCalls = this.impostor ? 1 : 0

    let heroAssigned = 0
    for (let idx = 0; idx < order.length; idx++) {
      const i = order[idx]
      const o = i * STRIDE
      const variant = d[o + 7]
      const dist = this.dist[i]
      const v = this.variants[variant]
      const isHero = heroAssigned < view.heroCount && dist <= view.heroReach
      let mesh: THREE.InstancedMesh
      if (isHero) {
        mesh = this.heroMeshes[variant]
        mesh.castShadow = view.shadows
        heroAssigned++
        stats.hero++
      } else {
        const shadow = view.shadows && dist - v.radius * Math.max(d[o + 4], d[o + 5]) < shadowReach
        mesh = shadow ? this.midShadowMeshes[variant] : this.midMeshes[variant]
        if (shadow) stats.midShadow++
        else stats.mid++
      }
      let list = this.wanted.get(mesh)
      if (!list) this.wanted.set(mesh, (list = []))
      list.push(i)
    }

    for (const group of [this.heroMeshes, this.midMeshes, this.midShadowMeshes]) {
      for (let mIdx = 0; mIdx < group.length; mIdx++) {
        const mesh = group[mIdx]
        const want = this.wanted.get(mesh) ?? EMPTY
        let slots = this.slots.get(mesh)
        if (!slots) this.slots.set(mesh, (slots = { of: new Map(), free: new Set() }))
        const keep = this.keep
        keep.clear()
        for (let k = 0; k < want.length; k++) keep.add(want[k])
        let dirty = false
        for (const [plant, slot] of slots.of) {
          if (keep.has(plant)) continue
          slots.of.delete(plant)
          slots.free.add(slot)
          mesh.setMatrixAt(slot, HIDDEN)
          dirty = true
        }
        for (let k = 0; k < want.length; k++) {
          const i = want[k]
          let slot = slots.of.get(i)
          if (slot === undefined) {
            const reuse = slots.free.values().next()
            if (!reuse.done) {
              slot = reuse.value
              slots.free.delete(slot)
            } else if (mesh.count < mesh.instanceMatrix.count) {
              slot = mesh.count++
            } else {
              continue
            }
            slots.of.set(i, slot)
            const t = d[i * STRIDE + 6]
            mesh.setColorAt(slot, this.c.setRGB(t, t * 0.99, t * 0.96))
          }
          const o = i * STRIDE
          let x = d[o]
          let z = d[o + 2]
          if (size > 0) {
            x -= size * Math.round((x - cam.x) / size)
            z -= size * Math.round((z - cam.z) / size)
          }
          const halfYaw = d[o + 3] * 0.5
          this.q.set(0, Math.sin(halfYaw), 0, Math.cos(halfYaw))
          this.m.compose(this.p.set(x, d[o + 1], z), this.q, this.s.set(d[o + 4], d[o + 5], d[o + 4]))
          mesh.setMatrixAt(slot, this.m)
          dirty = true
        }
        while (mesh.count > 0 && slots.free.has(mesh.count - 1)) slots.free.delete(--mesh.count)
        const triPer = mesh.geometry.index ? mesh.geometry.index.count / 3 : 0
        stats.triangles += want.length * triPer
        mesh.visible = mesh.count > 0
        if (mesh.visible) stats.drawCalls++
        if (!dirty || !mesh.count) continue
        mesh.instanceMatrix.clearUpdateRanges()
        mesh.instanceMatrix.addUpdateRange(0, mesh.count * 16)
        mesh.instanceMatrix.needsUpdate = true
        mesh.instanceColor!.clearUpdateRanges()
        mesh.instanceColor!.addUpdateRange(0, mesh.count * 3)
        mesh.instanceColor!.needsUpdate = true
      }
    }
  }

  dispose(): void {
    for (const group of [this.heroMeshes, this.midMeshes, this.midShadowMeshes, this.warm]) {
      for (const mesh of group) {
        mesh.removeFromParent()
        mesh.dispose()
      }
    }
    this.heroMeshes.length = 0
    this.midMeshes.length = 0
    this.midShadowMeshes.length = 0
    this.warm.length = 0
    if (this.impostor) {
      this.impostor.removeFromParent()
      this.impostor.geometry.dispose()
      this.impostor = undefined
    }
    this.impostorMat?.dispose()
    this.impostorMat = undefined
    this.impostorAtlas?.dispose()
    this.impostorAtlas = undefined
    this.slots.clear()
    this.wanted.clear()
    this.group.removeFromParent()
  }
}
