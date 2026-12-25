import * as T from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { retire } from '../../core/retire'
import { mergedMaterial } from '../skins/mergeStatic'
import { wrapTrackScroll } from '../skins/showroom'
import type { TrackPodHandle } from '../trackPod'
import { podDrives, type DriveSocket } from '../tracks/podDrive'

/** Stock meshes stay in the pod's transform hierarchy for contact queries and animation.
 * Each assembly shares a template across the vehicle, including the optional drives.
 */
export class OmegaTrackBatches {
  readonly belt: T.InstancedMesh
  readonly hardware: T.InstancedMesh
  readonly sprocket: T.InstancedMesh
  readonly drives?: ReturnType<typeof podDrives>
  readonly meshes: readonly T.InstancedMesh[]
  private readonly scroll: T.InstancedBufferAttribute
  private readonly packedMaterials: T.Material[] = []
  private readonly local = new T.Matrix4()
  private readonly relative = new T.Matrix4()

  constructor(template: TrackPodHandle, count: number, kind = 'omega', socket?: DriveSocket) {
    const belt = template.belts[0]
    const side = belt.parent!
    const hardware = side.children.filter((child): child is T.Mesh => child instanceof T.Mesh && child !== belt)
    const sprockets = template.sprocket!.children.filter((child): child is T.Mesh => child instanceof T.Mesh)
    this.belt = new T.InstancedMesh(belt.geometry.clone(), belt.material, count)
    this.scroll = new T.InstancedBufferAttribute(new Float32Array(count), 1).setUsage(T.StreamDrawUsage)
    this.belt.geometry.setAttribute('trackScroll', this.scroll)
    this.hardware = this.pack(hardware, count)
    this.sprocket = this.pack(sprockets, count)
    this.belt.name = kind + '-track-pod:Track_Belt'
    this.hardware.name = kind + '-track-pod:Track_Hardware'
    this.sprocket.name = kind + '-track-pod:Track_Sprocket'
    if (socket) this.drives = podDrives(count, socket)
    this.meshes = [this.belt, this.hardware, this.sprocket, ...(this.drives ? [this.drives.mesh] : [])]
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
    // Omega keeps its contact rig detached. Cyber keeps it under the same group as
    // the batches. Remove that group's transform so the vehicle pose is applied once.
    pod.root.updateMatrixWorld(true)
    if (pod.root.parent) this.local.copy(pod.root.parent.matrixWorld).invert()
    else this.local.identity()
    const belt = pod.belts[0]
    this.belt.setMatrixAt(index, this.relative.multiplyMatrices(this.local, belt.matrixWorld))
    this.hardware.setMatrixAt(index, this.relative.multiplyMatrices(this.local, belt.parent!.matrixWorld))
    this.drives?.set(index, pod, this.relative)
    this.sprocket.setMatrixAt(index, this.relative.multiplyMatrices(this.local, pod.sprocket!.matrixWorld))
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
