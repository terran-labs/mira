import * as T from 'three/webgpu'
import { MovingBatch } from '../jetgen/MovingBatch'
import { mergedMaterial, mergedSurfaces } from './mergeStatic'

/**
 * Pack plain and previously merged opaque parts into one moving draw. Remap the
 * surface palette once. Put fixed parts last to keep them out of moving uploads.
 */
export function movingSurfaces(root: T.Group, parts: T.Mesh[], name: string): MovingBatch {
  const batch = new MovingBatch(root, parts, name)
  const ids = new Float32Array(batch.mesh.geometry.attributes.position.count)
  const palette: T.MeshStandardMaterial[] = []
  let offset = 0
  for (const { geometry, material } of parts) {
    const sources = mergedSurfaces.get(material as T.Material) ?? [material as T.MeshStandardMaterial]
    const remap = sources.map(m => {
      const slot = palette.indexOf(m)
      return slot >= 0 ? slot : palette.push(m) - 1
    })
    const local = geometry.getAttribute('surfaceId')
    const count = geometry.index?.count ?? geometry.attributes.position.count
    for (let i = 0; i < count; i++) ids[offset++] = remap[local ? local.getX(geometry.index?.getX(i) ?? i) : 0]
  }
  batch.mesh.geometry.setAttribute('surfaceId', new T.BufferAttribute(ids, 1))
  batch.mesh.material = mergedMaterial(palette)
  return batch
}
