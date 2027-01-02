import type * as THREE from 'three/webgpu'

/**
 * What nobody has in sight yet, made visible for the length of one draw, so that nothing is left to build when it
 * first comes into view: by `Game.showHidden` in one draw behind a cover, by `HiddenAsk` over several behind a picture (#993).
 */
export class HiddenMeshes {
  private readonly hidden = new Set<THREE.Object3D>()
  private readonly culled: THREE.Object3D[] = []
  private readonly ranges = new Map<THREE.BufferGeometry, { start: number; count: number }>()
  private readonly instancedCounts = new Map<THREE.InstancedMesh, number>()

  constructor(private readonly scene: THREE.Object3D) {}

  /** Show these and whatever they hang from. With `anywhere`, also those the camera looks away from. */
  show(meshes: Iterable<THREE.Object3D>, anywhere = false): void {
    for (const mesh of meshes) {
      this.exposeDrawRange(mesh)
      this.exposeInstancedCount(mesh)
      if (anywhere && mesh.frustumCulled) { mesh.frustumCulled = false; this.culled.push(mesh) }
      for (let object: THREE.Object3D | null = mesh; object && object !== this.scene; object = object.parent) {
        if (!object.visible) { this.hidden.add(object); object.visible = true }
      }
    }
  }

  /** True for an object that would draw nothing but for `show`. */
  has(object: object): boolean {
    if (this.instancedCounts.has(object as THREE.InstancedMesh)) return true
    const geometry = (object as THREE.Mesh).geometry
    if (geometry && this.ranges.has(geometry)) return true
    for (let o: THREE.Object3D | null = object as THREE.Object3D; o; o = o.parent) if (this.hidden.has(o)) return true
    return false
  }

  /** Straight after the draw: all of it as it was. */
  restore(): void {
    for (const object of this.hidden) object.visible = false
    for (const object of this.culled) object.frustumCulled = true
    for (const [geometry, { start, count }] of this.ranges) geometry.setDrawRange(start, count)
    for (const [instanced, count] of this.instancedCounts) instanced.count = count
    this.hidden.clear()
    this.culled.length = 0
    this.ranges.clear()
    this.instancedCounts.clear()
  }

  /**
   * Temporarily bump an empty InstancedMesh count from 0 to 1 during covered precompilation
   * so Three.js does not skip rendering it and leave its shader uncompiled until an instance enters (#1971).
   */
  private exposeInstancedCount(mesh: THREE.Object3D): void {
    const instanced = mesh as THREE.InstancedMesh
    if (!instanced.isInstancedMesh || this.instancedCounts.has(instanced)) return
    if (instanced.count !== 0 || !((instanced.instanceMatrix?.count ?? 0) > 0)) return
    this.instancedCounts.set(instanced, instanced.count)
    instanced.count = 1
  }

  /**
   * Temporarily expose a 1-triangle draw range on an empty pooled geometry during covered
   * precompilation so WebGPU confirms its pipeline without issuing a 0-count draw call (#408).
   */
  private exposeDrawRange(mesh: THREE.Object3D): void {
    const geometry = (mesh as THREE.Mesh).geometry
    if (!geometry || this.ranges.has(geometry)) return
    const { start, count } = geometry.drawRange
    if (count !== 0) return
    const avail = geometry.index ? geometry.index.count : (geometry.attributes.position?.count ?? 0)
    if (!(avail > 0)) return
    this.ranges.set(geometry, { start, count })
    geometry.setDrawRange(0, Math.min(3, avail))
  }
}
