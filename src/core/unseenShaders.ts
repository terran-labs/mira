import type { Mesh, Object3D } from 'three/webgpu'

export interface UnseenShader {
  /** The mesh's name, or its material's. */
  name: string
  material: string
  /** The outermost named thing it belongs to. For a vehicle's part, the vehicles that wear it. */
  owner: string
  /** Whether it was out of the picture when it was asked for. */
  hidden: boolean
  /** Asked for in play, not under the entry's cover. */
  inPlay: boolean
  /** performance.now() */
  at: number
}

/**
 * The latest shaders asked for before anybody sees what wears them (#1477), as text only, so that no world is kept alive.
 * A browser check reads it from the running game to tell a warm-up from something built in view.
 */
export const unseenShaders: UnseenShader[] = []

export function noteUnseen(entry: Omit<UnseenShader, 'at'>): void {
  unseenShaders.push({ ...entry, at: performance.now() })
  if (unseenShaders.length > 200) unseenShaders.shift()
}

export function noteUnseenMesh(mesh: Mesh, scene: Object3D, inPlay: boolean): void {
  let owner = '', hidden = false, at: Object3D | null = mesh
  for (; at && at !== scene; at = at.parent) {
    if (at.name) owner = at.name
    if (!at.visible) hidden = true
  }
  if (!at) return // A world change took it away: nothing was asked for.
  const material = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).map(m => m?.name || m?.type || '').join(', ')
  noteUnseen({ name: mesh.name || material, material, owner, hidden, inPlay })
}
