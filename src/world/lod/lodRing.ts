import * as T from 'three/webgpu'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { lodWholeShape, uploadLod, type LodLevelMesh } from './lodInstances'
import { lodWarmer } from './lodWarm'

type MakeMaterial = () => T.Material

/**
 * Opaque solids keep their early depth rejection. Only instances losing pixels
 * use the extra draw. Share vertex data, never the streams of packed instances.
 * Keep the extra meshes out of the scene and the covered warmup until play.
 */
export class LodRing {
  private readonly copies: { mesh: T.InstancedMesh; make: MakeMaterial }[] = []
  private readonly materials = new Map<MakeMaterial, T.Material>()
  private readonly pairs: { inner: LodLevelMesh; outer: LodLevelMesh }[] = []
  private cancel?: () => void
  private compiled = false
  ready = false

  copy(source: T.InstancedMesh, make: MakeMaterial): T.InstancedMesh {
    const count = source.instanceMatrix.count
    const mesh = new T.InstancedMesh(lodWholeShape(source.geometry, count), source.material, count)
    mesh.name = source.name + ' edge'
    mesh.receiveShadow = source.receiveShadow
    mesh.frustumCulled = source.frustumCulled
    mesh.instanceMatrix.setUsage(source.instanceMatrix.usage)
    mesh.visible = false
    mesh.count = 1 // Hidden warmup needs one instance.
    this.copies.push({ mesh, make })
    return mesh
  }

  /** For batches written by placeLod. */
  add(inner: LodLevelMesh, make: MakeMaterial, handover: boolean): LodLevelMesh {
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
      const warm = new Map<MakeMaterial, T.Mesh>()
      for (const { mesh, make } of this.copies) {
        if (!this.materials.has(make)) this.materials.set(make, make())
        if (!warm.has(make)) warm.set(make, mesh)
        mesh.material = this.materials.get(make)!
        parent.add(mesh)
      }
      this.cancel = game.warmHiddenMeshes([...warm.values()], () => { this.compiled = true })
    }
    if (!this.compiled) return false
    for (const { inner, outer } of this.pairs) inner.ring = outer
    this.ready = true
    return true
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
    this.leave()
    for (const { mesh } of this.copies) {
      deferTextureDispose(mesh)
      deferTextureDispose(mesh.geometry)
    }
    for (const material of this.materials.values()) deferTextureDispose(material)
    this.materials.clear()
    this.copies.length = this.pairs.length = 0
  }
}
