import type { Object3D, Mesh } from 'three/webgpu'

interface Warmer {
  readonly worldInView: boolean
  warmHiddenMeshes(meshes: Mesh[], ready: () => void): () => void
}

// Terrain systems may be built in a detached group. Find its game only once
// attached, without pulling the game or renderer into the terrain modules.
export const lodWarmers = new WeakMap<Object3D, Warmer>()
export function lodWarmer(parent: Object3D): Warmer | undefined {
  while (parent.parent) parent = parent.parent
  return lodWarmers.get(parent)
}
