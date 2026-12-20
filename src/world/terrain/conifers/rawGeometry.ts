/**
 * Main-thread mesh factory for the tree generators (issue 762): turns a grown mesh's typed arrays
 * into a BufferGeometry. Importing this module registers it with MeshOut (coniferTree.ts); the tree
 * prep worker registers its own that keeps the arrays to transfer them.
 */
import { BufferAttribute, BufferGeometry } from 'three/webgpu'
import { setMeshFactory, type RawMesh } from './coniferTree'

export function geometryFromRaw(raw: RawMesh): BufferGeometry {
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(raw.position, 3))
  g.setAttribute('normal', new BufferAttribute(raw.normal, 3))
  g.setAttribute('color', new BufferAttribute(raw.color, 3))
  g.setAttribute('uv', new BufferAttribute(raw.uv, 2))
  g.setAttribute('leaf', new BufferAttribute(raw.leaf, 1))
  g.setIndex(new BufferAttribute(raw.index, 1))
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}

setMeshFactory(geometryFromRaw)
