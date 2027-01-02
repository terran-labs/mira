import * as T from 'three/webgpu'
import { retire } from '../../core/retire'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { lodWholeShape, uploadLod, type LodLevelMesh } from './lodInstances'
import { lodRings, lodWarmer } from './lodWarm'

/** How the ring gets its masked material: made at the first play frame and thrown away with the ring, or the owner's own. */
type EdgeMaterial = (() => T.Material) | T.Material

/**
 * Opaque solids keep their early depth rejection. Only instances losing pixels
 * use the extra draw. Share vertex data, never the streams of packed instances.
 * Keep the extra meshes out of the scene and the covered warmup until play.
 *
 * That builds the masked shader in play, about a second after the reveal. An owner whose edges are in sight that
 * early hands over a material of its own instead, puts one edge mesh in its covered preparation and keeps the
 * material for as long as it lives: a rebuild then plants new meshes on the shader already built (#1477).
 * With gfx.lateShaders on, the entry asks for every ring's shader last under its cover (askEarly) and does not wait for it.
 */
export class LodRing {
  private readonly copies: { mesh: T.InstancedMesh; make: EdgeMaterial; source: T.InstancedMesh }[] = []
  private readonly materials = new Map<EdgeMaterial, T.Material>()
  private readonly pairs: { inner: LodLevelMesh; outer: LodLevelMesh }[] = []
  private cancel?: () => void
  private compiled = false
  ready = false

  copy(source: T.InstancedMesh, make: EdgeMaterial): T.InstancedMesh {
    const count = source.instanceMatrix.count
    const mesh = new T.InstancedMesh(lodWholeShape(source.geometry, count), typeof make === 'function' ? source.material : make, count)
    mesh.name = source.name + ' edge'
    mesh.receiveShadow = source.receiveShadow
    mesh.frustumCulled = source.frustumCulled
    mesh.instanceMatrix.setUsage(source.instanceMatrix.usage)
    mesh.visible = false
    mesh.count = 1 // Hidden warmup needs one instance.
    this.copies.push({ mesh, make, source })
    lodRings.add(this)
    return mesh
  }

  /** For batches written by placeLod. */
  add(inner: LodLevelMesh, make: EdgeMaterial, handover: boolean): LodLevelMesh {
    inner.handover = handover
    const mesh = this.copy(inner.mesh, make)
    const fade = mesh.geometry.getAttribute('lodFade') as T.InstancedBufferAttribute
    const outer = { mesh, cost: inner.cost, fade }
    this.pairs.push({ inner, outer })
    return outer
  }

  /** True on the first frame to use the mask, even for a stationary camera. */
  start(parent: T.Object3D): boolean {
    if (this.ready || !this.copies.length) return false
    if (!this.cancel) {
      const game = lodWarmer(parent)
      if (!game?.worldInView) return false
      this.ask(parent, game)
    }
    if (!this.compiled) return false
    for (const { inner, outer } of this.pairs) inner.ring = outer
    this.ready = true
    return true
  }

  /** Under the cover of an entry: hand the hidden meshes to the game's queue now. Its owner still starts the ring in play. */
  askEarly(scene: T.Object3D): void {
    if (this.ready || this.cancel) return
    const parent = this.copies[0]?.source.parent
    let root: T.Object3D | null = parent
    while (root?.parent) root = root.parent
    const game = root === scene && parent ? lodWarmer(parent) : undefined
    if (game) this.ask(parent!, game)
  }

  /** Representative edge meshes already attached in `scene`, for covered quality changes (#1971). */
  warmedMeshes(scene: T.Object3D): T.Mesh[] {
    if (!this.compiled || !this.copies.length) return []
    const parent = this.copies[0].source.parent
    let root: T.Object3D | null = parent
    while (root?.parent) root = root.parent
    if (root !== scene) return []
    return this.representativeMeshes()
  }

  private representativeMeshes(): T.Mesh[] {
    const warm = new Map<EdgeMaterial, Map<boolean, T.Mesh>>()
    const out: T.Mesh[] = []
    for (const { mesh, make } of this.copies) {
      // Three.js WebGPU switches InstancedMesh matrices from uniform to storage buffer above 64 KiB (1024 matrices).
      const storage = mesh.instanceMatrix.array.byteLength > 65536
      let byBucket = warm.get(make)
      if (!byBucket) warm.set(make, byBucket = new Map())
      if (!byBucket.has(storage)) {
        byBucket.set(storage, mesh)
        out.push(mesh)
      }
    }
    return out
  }

  private ask(parent: T.Object3D, game: NonNullable<ReturnType<typeof lodWarmer>>): void {
    for (const { mesh, make } of this.copies) {
      if (!this.materials.has(make)) this.materials.set(make, typeof make === 'function' ? make() : make)
      mesh.material = this.materials.get(make)!
      parent.add(mesh)
    }
    this.cancel = game.warmHiddenMeshes(this.representativeMeshes(), () => { this.compiled = true })
  }

  reset(): void {
    if (this.ready) for (const { outer } of this.pairs) outer.mesh.count = 0
  }

  upload(): void {
    if (this.ready) for (const { outer } of this.pairs) uploadLod(outer)
  }

  /** A stroke can remove the last plant. Pending discovery still needs its
   * hidden instance and its place in the scene, even if the bed is empty. */
  hide(): void {
    for (const { mesh } of this.copies) {
      mesh.visible = false
      mesh.count = this.ready ? 0 : 1
    }
  }

  /** Leaving a world withdraws pending work. Its keeper can reuse the same
   * materials and meshes on the next arrival. */
  leave(): void {
    this.cancel?.()
    this.cancel = undefined
    for (const { inner } of this.pairs) inner.ring = undefined
    this.ready = this.compiled = false
    this.hide()
    for (const { mesh } of this.copies) mesh.removeFromParent()
  }

  clear(): void {
    lodRings.delete(this) // Not in leave(): a kept ring is asked for again on the next arrival.
    this.leave()
    for (const { mesh, make } of this.copies) {
      // The owner's material outlives this ring: its shader goes over to the next mesh (retire.ts).
      if (typeof make === 'function') deferTextureDispose(mesh)
      else retire(mesh)
      deferTextureDispose(mesh.geometry)
    }
    for (const [make, material] of this.materials) if (typeof make === 'function') deferTextureDispose(material)
    this.materials.clear()
    this.copies.length = this.pairs.length = 0
  }
}
