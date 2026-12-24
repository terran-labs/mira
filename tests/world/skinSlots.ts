import type * as THREE from 'three/webgpu'

/**
 * The bones vertex `i` follows, as places in its mesh's skeleton: one for a stiff part, up to four for a skin
 * that bends. A vertex whose weights do not add up to one, or that names a bone its skeleton has not got, is
 * drawn at the animal's feet or across the map.
 */
export function slotsOf(mesh: THREE.SkinnedMesh, i: number): number[] {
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
  return slots
}
