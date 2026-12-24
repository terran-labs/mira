import * as THREE from 'three/webgpu'

const UNTURNED = new THREE.Matrix4()

/**
 * The bones vertex `i` follows, as places in its mesh's skeleton: one for a stiff part, up to four for a skin
 * that bends. A vertex whose weights do not add up to one, or that names a bone its skeleton has not got, is
 * drawn at the animal's feet or across the map. An animal nobody has rebuilt is stiff: every vertex keeps to one
 * bone, at rest where it was modelled. One that is meant to bend says so with `bends`.
 */
export function slotsOf(mesh: THREE.SkinnedMesh, i: number, bends = false): number[] {
  const { skinIndex, skinWeight } = mesh.geometry.attributes, slots: number[] = []
  let sum = 0
  for (let k = 0; k < 4; k++) {
    const weight = skinWeight.getComponent(i, k)
    if (weight === 0) continue
    const slot = skinIndex.getComponent(i, k)
    if (!(weight > 0) || !mesh.skeleton.bones[slot]) throw Error('Unbound vertex')
    sum += weight
    slots.push(slot)
  }
  if (Math.abs(sum - 1) > 1e-5) throw Error('Unbound vertex')
  if (!bends && (slots.length > 1 || !mesh.skeleton.boneInverses[slots[0]].equals(UNTURNED))) throw Error(`${mesh.name} is a stiff animal, and bends`)
  return slots
}
