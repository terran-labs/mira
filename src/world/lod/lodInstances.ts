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
 * Objects whose level meshes are only touched when something changes: a plant that stands still
 * costs nothing, one that leans on a spring (`springFlora.ts`) or changes level is written once.
 *
 * Each level's mesh holds the objects drawn at it and no others, packed from 0, so nothing is
 * submitted at no size. An object therefore changes place in a mesh when another one leaves it.
 * `moved` says so, for a shader that knows its objects by place (`landParting.ts`): `place` is -1
 * once the object is out of that level's mesh.
 *
 * The meshes hold every object's whole pose (and colour) when this is made; `first` is the first
 * one's place in the field. A mesh whose shape has a `lodFade` (`lodWholeShape`) shows both levels
 * through a hand-over; one without swaps.
 */
export class LodSlots {
  private readonly whole: THREE.Matrix4[] = []
  private readonly tints: ArrayLike<number> | null
  /** How much of each object the end of its reach leaves, where it is drawn. */
  private readonly left: Float32Array
  /** By level: each object's place in the mesh (-1: not in it), the object at each place, and how many there are. */
  private readonly places: Int32Array[]
  private readonly holds: Int32Array[]
  private readonly drawn: number[]

  constructor(readonly meshes: readonly THREE.InstancedMesh[], private readonly field: LodField, private readonly first: number,
    private readonly moved?: (level: number, slot: number, place: number) => void) {
    const count = meshes[0].count
    for (let slot = 0; slot < count; slot++) {
      const matrix = new THREE.Matrix4()
      meshes[0].getMatrixAt(slot, matrix)
      this.whole.push(matrix)
    }
    this.tints = meshes[0].instanceColor?.array.slice() ?? null
    this.left = new Float32Array(count).fill(1)
    this.places = meshes.map(() => new Int32Array(count).fill(-1))
    this.holds = meshes.map(() => new Int32Array(count))
    this.drawn = meshes.map(() => 0)
    this.finish()
  }

  private write(k: number, slot: number): void {
    const mesh = this.meshes[k]
    mesh.setMatrixAt(this.places[k][slot], pose.copy(this.whole[slot]).scale(size.setScalar(this.left[slot])))
    mesh.instanceMatrix.needsUpdate = true
  }

  private put(k: number, slot: number, place: number): void {
    this.places[k][slot] = place
    this.holds[k][place] = slot
    this.write(k, slot)
    const colour = this.meshes[k].instanceColor
    if (colour && this.tints) {
      colour.setXYZ(place, this.tints[slot * 3], this.tints[slot * 3 + 1], this.tints[slot * 3 + 2])
      colour.needsUpdate = true
    }
    this.moved?.(k, slot, place)
  }

  /** Take an object out of a level's mesh: the last one there moves into its place. */
  private drop(k: number, slot: number): void {
    const place = this.places[k][slot], last = --this.drawn[k]
    this.places[k][slot] = -1
    this.moved?.(k, slot, -1)
    if (place === last) return
    const fade = this.fade(k)
    if (fade) {
      fade.array[place] = fade.array[last]
      fade.needsUpdate = true
    }
    this.put(k, this.holds[k][last], place)
  }

  private fade(k: number): THREE.InstancedBufferAttribute | undefined {
    return this.meshes[k].geometry.getAttribute('lodFade') as THREE.InstancedBufferAttribute | undefined
  }

  /** The object's own pose changed, as when it leans on a spring. */
  pose(slot: number, matrix: THREE.Matrix4): void {
    this.whole[slot].copy(matrix)
    for (let k = 0; k < this.meshes.length; k++) if (this.places[k][slot] >= 0) this.write(k, slot)
  }

  /** Draw one object where its field has it. `left` is how much of it the end of its reach leaves (`lodEdge`): 0 is none. */
  draw(slot: number, left: number): void {
    const { level, from, mix } = this.field, i = this.first + slot
    const grown = Math.fround(left), resized = grown > 0 && this.left[slot] !== grown
    if (resized) this.left[slot] = grown
    for (let k = 0; k < this.meshes.length; k++) {
      const fade = this.fade(k), leaving = k !== level[i]
      if (!(grown > 0 && (!leaving || (fade !== undefined && mix[i] < 1 && k === from[i])))) {
        if (this.places[k][slot] >= 0) this.drop(k, slot)
        continue
      }
      if (this.places[k][slot] < 0) this.put(k, slot, this.drawn[k]++)
      else if (resized) this.write(k, slot)
      const place = this.places[k][slot], share = Math.fround(mix[i] < 1 ? lodFadeValue(mix[i], leaving) : LOD_FADE_SHOWN)
      if (!fade || fade.array[place] === share) continue
      fade.array[place] = share
      fade.needsUpdate = true
    }
  }

  /**
   * After the last object: show each mesh that holds any. An empty one is hidden but keeps one
   * instance, so that the covered preparation has something to draw it with.
   */
  finish(): void {
    for (let k = 0; k < this.meshes.length; k++) {
      this.meshes[k].visible = this.drawn[k] > 0
      this.meshes[k].count = Math.max(1, this.drawn[k])
    }
  }
}
