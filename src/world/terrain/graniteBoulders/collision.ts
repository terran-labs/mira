import RAPIER from '@dimforge/rapier3d-compat'
import type { BufferGeometry } from 'three/webgpu'

/** Rapier's rigid transform does not include scale. Bake the exact instance
 * scale into local vertices, keeping the index order and the open joint. */
export function graniteSurface(geometry: BufferGeometry, scale: { sx: number; sy: number; sz: number; dipCorrection?: number }) {
  const points = geometry.getAttribute('position')
  // The cliff shader raises each shelf in world Y. Cliff instances rotate only around Y.
  const cavity = geometry.getAttribute('cliffCavity')
  const dip = scale.dipCorrection ?? 0
  const vertices = new Float32Array(points.count * 3)
  for (let i = 0; i < points.count; i++) {
    vertices[i * 3] = points.getX(i) * scale.sx
    vertices[i * 3 + 1] = points.getY(i) * scale.sy + (cavity ? dip * cavity.getY(i) : 0)
    vertices[i * 3 + 2] = points.getZ(i) * scale.sz
  }
  const indices = geometry.index
    ? new Uint32Array(geometry.index.array)
    : Uint32Array.from({ length: points.count }, (_, i) => i)
  return { vertices, indices }
}

export function graniteCollider(surface: ReturnType<typeof graniteSurface>) {
  return RAPIER.ColliderDesc.trimesh(surface.vertices, surface.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
}
