/**
 * Drawing for kinds whose levels are whole meshes, one instanced mesh a level (issue 1015).
 *
 * `lodTransitions.ts` says which level each object has. This puts the object in that level's
 * mesh and, while it changes, in the mesh it is leaving as well, each carrying the share of
 * the pixels it keeps in the `lodFade` attribute. The kind's material multiplies its opacity by
 * `lodDitherKeep(attribute('lodFade'))` (`lodFadeNode.ts`).
 */
import * as THREE from 'three/webgpu'
import { LOD_FADE_SHOWN, lodFadeValue } from './lodFadeNode'
import type { LodField } from './lodTransitions'

export interface LodLevelMesh { mesh: THREE.InstancedMesh; cost: number; fade: THREE.InstancedBufferAttribute }

/** Give a shape its own `lodFade`, every instance shown whole. */
function addFade(geometry: THREE.BufferGeometry, count: number): THREE.InstancedBufferAttribute {
  const fade = new THREE.InstancedBufferAttribute(new Float32Array(count).fill(LOD_FADE_SHOWN), 1)
  fade.setUsage(THREE.StreamDrawUsage)
  geometry.setAttribute('lodFade', fade)
  return fade
}

/**
 * One level's mesh. `count` is every object of the kind in the world: which level an object takes
 * is its own business, so no level may run out of slots.
 */
export function lodLevelMesh(geometry: THREE.BufferGeometry, material: THREE.Material, count: number, name: string): LodLevelMesh {
  const fade = addFade(geometry, count)
  const mesh = new THREE.InstancedMesh(geometry, material, count)
  mesh.name = name
  mesh.frustumCulled = mesh.visible = false
  mesh.receiveShadow = true
  mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
  mesh.setColorAt(0, new THREE.Color())
  mesh.instanceColor!.setUsage(THREE.StreamDrawUsage)
  mesh.count = 0
  return { mesh, cost: geometry.index!.count / 3, fade }
}

/**
 * The same shape, always whole, for a shadow caster or a warm-up draw. It shares the vertices but
 * not `lodFade`: that one holds the drawn objects' hand-overs slot by slot, and a caster reading
 * it would dither its shadow by some other object's change. The caller disposes it.
 */
export function lodWholeShape(drawn: THREE.BufferGeometry, count: number): THREE.BufferGeometry {
  const shape = new THREE.BufferGeometry()
  shape.setIndex(drawn.index)
  for (const [name, attribute] of Object.entries(drawn.attributes)) if (name !== 'lodFade') shape.setAttribute(name, attribute)
  shape.boundingBox = drawn.boundingBox
  shape.boundingSphere = drawn.boundingSphere
  addFade(shape, count)
  return shape
}

function put({ mesh, cost, fade }: LodLevelMesh, matrix: THREE.Matrix4, color: THREE.Color, share: number): number {
  const slot = mesh.count++
  mesh.setMatrixAt(slot, matrix)
  mesh.setColorAt(slot, color)
  fade.array[slot] = share
  return cost
}

/**
 * Draw object `i` at the level its field gave it, and at the one it is leaving. `edge` is how much
 * of it is left at the end of its kind's reach (`lodEdge`). Returns the triangles added.
 */
export function placeLod(levels: readonly LodLevelMesh[], field: LodField, i: number, matrix: THREE.Matrix4, color: THREE.Color, edge = 1): number {
  const mix = field.mix[i]
  if (mix >= 1) return put(levels[field.level[i]], matrix, color, edge)
  return put(levels[field.level[i]], matrix, color, lodFadeValue(mix, false)) + put(levels[field.from[i]], matrix, color, lodFadeValue(mix, true))
}

/** After the last object: show the mesh if it holds any, and send only the slots in use. */
export function uploadLod({ mesh, fade }: LodLevelMesh): boolean {
  mesh.visible = mesh.count > 0
  if (mesh.visible) for (const attribute of [mesh.instanceMatrix, mesh.instanceColor!, fade]) {
    attribute.clearUpdateRanges()
    attribute.addUpdateRange(0, mesh.count * attribute.itemSize)
    attribute.needsUpdate = true
  }
  return mesh.visible
}
