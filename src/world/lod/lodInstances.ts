/**
 * Drawing for kinds whose levels are whole meshes, one instanced mesh a level (issue 1015).
 *
 * `lodTransitions.ts` says which level each object has. This puts the object in that level's
 * mesh and, while it changes, in the mesh it is leaving as well, each carrying the share of
 * the pixels it keeps in the `lodFade` attribute. The kind's material multiplies its opacity by
 * `lodDitherKeep(attribute('lodFade'))` (`lodFadeNode.ts`). A solid kind whose mask is off
 * (`solidMask`) has no `lodFade` at all, and its objects are drawn at one level only.
 */
import * as THREE from 'three/webgpu'
import { LOD_FADE_SHOWN, lodFadeValue } from './lodFadeNode'
import type { LodField } from './lodTransitions'

export interface LodLevelMesh { mesh: THREE.InstancedMesh; cost: number; fade: THREE.InstancedBufferAttribute | null }

/** Give a shape its own `lodFade`, every instance shown whole. */
function addFade(geometry: THREE.BufferGeometry, count: number): THREE.InstancedBufferAttribute {
  const fade = new THREE.InstancedBufferAttribute(new Float32Array(count).fill(LOD_FADE_SHOWN), 1)
  fade.setUsage(THREE.StreamDrawUsage)
  geometry.setAttribute('lodFade', fade)
  return fade
}

/**
 * One level's mesh. `count` is every object of the kind in the world: which level an object takes
 * is its own business, so no level may run out of slots. `tinted` gives each object its own colour;
 * `masked` is off only for a solid kind that hands over without a mask.
 */
export function lodLevelMesh(geometry: THREE.BufferGeometry, material: THREE.Material, count: number, name: string,
  { tinted = true, masked = true } = {}): LodLevelMesh {
  const fade = masked ? addFade(geometry, count) : null
  const mesh = new THREE.InstancedMesh(geometry, material, count)
  mesh.name = name
  mesh.frustumCulled = mesh.visible = false
  mesh.receiveShadow = true
  mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
  if (tinted) {
    mesh.setColorAt(0, new THREE.Color())
    mesh.instanceColor!.setUsage(THREE.StreamDrawUsage)
  }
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

/** Add one instance to one level, keeping `share` of its pixels. Returns the triangles added. */
export function putLod({ mesh, cost, fade }: LodLevelMesh, matrix: THREE.Matrix4, color: THREE.Color | null, share: number): number {
  const slot = mesh.count++
  mesh.setMatrixAt(slot, matrix)
  if (color) mesh.setColorAt(slot, color)
  if (fade) fade.array[slot] = share
  return cost
}

/**
 * Draw object `i` at the level its field gave it, and at the one it is leaving. `edge` is how much
 * of it is left at the end of its kind's reach (`lodEdge`); a solid kind scales its matrix by that
 * instead. Returns the triangles added.
 */
export function placeLod(levels: readonly LodLevelMesh[], field: LodField, i: number, matrix: THREE.Matrix4, color: THREE.Color | null, edge = 1): number {
  const mix = field.mix[i]
  if (mix >= 1 || !levels[0].fade) return putLod(levels[field.level[i]], matrix, color, edge)
  return putLod(levels[field.level[i]], matrix, color, lodFadeValue(mix, false)) + putLod(levels[field.from[i]], matrix, color, lodFadeValue(mix, true))
}

/** After the last object: show the mesh if it holds any, and send only the slots in use. */
export function uploadLod({ mesh, fade }: LodLevelMesh): boolean {
  mesh.visible = mesh.count > 0
  if (mesh.visible) for (const attribute of [mesh.instanceMatrix, mesh.instanceColor, fade]) {
    if (!attribute) continue
    attribute.clearUpdateRanges()
    attribute.addUpdateRange(0, mesh.count * attribute.itemSize)
    attribute.needsUpdate = true
  }
  return mesh.visible
}

const pose = new THREE.Matrix4(), size = new THREE.Vector3()

/**
 * Objects that keep one slot in every level's mesh, because a shader or a spring knows them by it
 * (`landParting.ts`, `springFlora.ts`). An object is absent from a level's mesh by having no size
 * there. The meshes hold every object's whole pose when this is made; `first` is the first one's
 * place in the field. A mesh whose shape has a `lodFade` (`lodWholeShape`) shows both levels
 * through a hand-over; one without swaps.
 */
export class LodSlots {
  private readonly whole: THREE.Matrix4[] = []
  private readonly left: Float32Array[]
  private readonly shown: boolean[]

  constructor(readonly meshes: readonly THREE.InstancedMesh[], private readonly field: LodField, private readonly first: number) {
    for (let slot = 0; slot < meshes[0].count; slot++) {
      const matrix = new THREE.Matrix4()
      meshes[0].getMatrixAt(slot, matrix)
      this.whole.push(matrix)
    }
    this.left = meshes.map(mesh => new Float32Array(mesh.count).fill(1))
    this.shown = meshes.map(() => false)
  }

  private write(k: number, slot: number): void {
    const mesh = this.meshes[k]
    mesh.setMatrixAt(slot, pose.copy(this.whole[slot]).scale(size.setScalar(this.left[k][slot])))
    mesh.instanceMatrix.needsUpdate = true
  }

  /** The object's own pose changed, as when it leans on a spring. */
  pose(slot: number, matrix: THREE.Matrix4): void {
    this.whole[slot].copy(matrix)
    for (let k = 0; k < this.meshes.length; k++) this.write(k, slot)
  }

  /** Draw one object where its field has it. `left` is how much of it the end of its reach leaves (`lodEdge`): 0 is none. */
  draw(slot: number, left: number): void {
    const { level, from, mix } = this.field, i = this.first + slot
    for (let k = 0; k < this.meshes.length; k++) {
      const fade = this.meshes[k].geometry.getAttribute('lodFade') as THREE.InstancedBufferAttribute | undefined
      const leaving = k !== level[i]
      const drawn = left > 0 && (!leaving || (fade !== undefined && mix[i] < 1 && k === from[i]))
      const grown = drawn ? Math.fround(left) : 0
      if (this.left[k][slot] !== grown) {
        this.left[k][slot] = grown
        this.write(k, slot)
      }
      if (!drawn) continue
      this.shown[k] = true
      const share = Math.fround(mix[i] < 1 ? lodFadeValue(mix[i], leaving) : LOD_FADE_SHOWN)
      if (!fade || fade.array[slot] === share) continue
      fade.array[slot] = share
      fade.needsUpdate = true
    }
  }

  /** After the last object: show each mesh that holds any. */
  finish(): void {
    for (let k = 0; k < this.meshes.length; k++) {
      this.meshes[k].visible = this.shown[k]
      this.shown[k] = false
    }
  }
}
