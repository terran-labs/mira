import type { InstancedMesh, Mesh, Object3D, SkinnedMesh } from 'three/webgpu'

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

/** Shaders held back for the end of an entry whose wearers were replaced before they were asked for, by name. */
export const droppedShaders: string[] = []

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

/** What of a mesh, besides its material, goes into its shader's text. */
function kind(mesh: Mesh): string {
  const { attributes, morphAttributes } = mesh.geometry, instanced = mesh as InstancedMesh
  return [mesh.type, !!instanced.isInstancedMesh, !!instanced.instanceColor, !!(mesh as SkinnedMesh).isSkinnedMesh, mesh.castShadow, mesh.receiveShadow,
    ...Object.keys(attributes).sort().map(name => name + attributes[name].itemSize), ...Object.keys(morphAttributes)].join()
}
/** Whether two meshes wear one shader, so that asking for both writes its text once. A wrong yes only makes one turn longer. */
export const wearsSame = (a: Mesh, b: Mesh): boolean => a.material === b.material && kind(a) === kind(b)
