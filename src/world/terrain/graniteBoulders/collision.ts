import RAPIER from '@dimforge/rapier3d-compat'
import type { BufferGeometry } from 'three/webgpu'

/** Rapier's rigid transform does not include scale. Bake the exact instance
 * scale into local vertices, keeping the index order and the open joint. */
export function graniteSurface(geometry: BufferGeometry, scale: { sx: number; sy: number; sz: number }) {
  const points = geometry.getAttribute('position')
  const vertices = new Float32Array(points.count * 3)
  for (let i = 0; i < points.count; i++) {
    vertices[i * 3] = points.getX(i) * scale.sx
    vertices[i * 3 + 1] = points.getY(i) * scale.sy
    vertices[i * 3 + 2] = points.getZ(i) * scale.sz
  }
  return { vertices, indices: Uint32Array.from(geometry.index!.array) }
}

export function graniteCollider(surface: ReturnType<typeof graniteSurface>) {
  return RAPIER.ColliderDesc.trimesh(surface.vertices, surface.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
}
