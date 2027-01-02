import * as T from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { retire } from '../../core/retire'
import { mergedMaterial } from '../skins/mergeStatic'
import { wrapTrackScroll } from '../skins/showroom'
import type { TrackPodHandle } from '../trackPod'

/** Stock meshes stay in the pod's transform hierarchy for contact queries and animation. The
 * actual draws share one template for the belt, one for the carrier, and one for the sprocket.
 */
export class TrackBatches {
  readonly belt: T.InstancedMesh
  readonly hardware: T.InstancedMesh
  readonly sprocket: T.InstancedMesh
  readonly meshes: readonly T.InstancedMesh[]
  private readonly scroll: T.InstancedBufferAttribute
  private readonly packedMaterials: T.Material[] = []

  constructor(template: TrackPodHandle, count: number, truck: string) {
    const belt = template.belts[0]
    const side = belt.parent!
    const hardware = side.children.filter((child): child is T.Mesh => child instanceof T.Mesh && child !== belt)
    const sprockets = template.sprocket!.children.filter((child): child is T.Mesh => child instanceof T.Mesh)
    this.belt = new T.InstancedMesh(belt.geometry.clone(), belt.material, count)
    this.scroll = new T.InstancedBufferAttribute(new Float32Array(count), 1).setUsage(T.StreamDrawUsage)
    this.belt.geometry.setAttribute('trackScroll', this.scroll)
    this.hardware = this.pack(hardware, count)
    this.sprocket = this.pack(sprockets, count)
    this.belt.name = truck + '-track-pod:Track_Belt'
    this.hardware.name = truck + '-track-pod:Track_Hardware'
    this.sprocket.name = truck + '-track-pod:Track_Sprocket'
    this.meshes = [this.belt, this.hardware, this.sprocket]
    for (const mesh of this.meshes) {
      mesh.instanceMatrix.setUsage(T.StreamDrawUsage)
      mesh.castShadow = mesh.receiveShadow = true
      mesh.boundingSphere = new T.Sphere(new T.Vector3(0, 0, 0.6), 5.5)
    }
  }

  private pack(meshes: T.Mesh[], count: number): T.InstancedMesh {
    if (meshes.length === 1) return new T.InstancedMesh(meshes[0].geometry.clone(), meshes[0].material, count)
    const materials = [...new Set(meshes.map(mesh => mesh.material as T.MeshStandardMaterial))]
    const parts = meshes.map(mesh => {
      const geometry = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone()
      const size = geometry.attributes.position.count
      const slot = materials.indexOf(mesh.material as T.MeshStandardMaterial)
      geometry.setAttribute('surfaceId', new T.BufferAttribute(new Float32Array(size).fill(slot), 1))
      if (!geometry.hasAttribute('uv')) geometry.setAttribute('uv', new T.BufferAttribute(new Float32Array(size * 2), 2))
      geometry.clearGroups()
      return geometry
    })
    const geometry = mergeGeometries(parts)!
    for (const part of parts) part.dispose()
    const material = mergedMaterial(materials)
    this.packedMaterials.push(material)
    return new T.InstancedMesh(geometry, material, count)
  }

  set(index: number, pod: TrackPodHandle): void {
    // This hierarchy is kept outside the vehicle scene, so matrixWorld is in vehicle coordinates.
    pod.root.updateMatrixWorld(true)
    const belt = pod.belts[0]
    this.belt.setMatrixAt(index, belt.matrixWorld)
    this.hardware.setMatrixAt(index, belt.parent!.matrixWorld)
    this.sprocket.setMatrixAt(index, pod.sprocket!.matrixWorld)
    this.scroll.setX(index, wrapTrackScroll(belt.userData.trackScroll))
  }

  commit(): void {
    this.scroll.needsUpdate = true
    for (const mesh of this.meshes) mesh.instanceMatrix.needsUpdate = true
  }

  dispose(): void {
    for (const mesh of this.meshes) {
      mesh.removeFromParent()
      mesh.geometry.dispose()
      mesh.dispose()
    }
    retire(...this.meshes)
    for (const material of this.packedMaterials) material.dispose()
  }
}
