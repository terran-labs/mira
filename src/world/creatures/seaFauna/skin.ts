/**
 * Skin for sea animals (issue #863).
 *
 * The fauna batch draws every articulated animal with two materials, a coat and a polished one
 * for eyes. The land animals' coat carries a hair texture, as colour and as bump, and on a
 * dolphin, a turtle's shell and an octopus it drew hair streaks (the first model sheets, 23
 * December 2026). Sea animals get a skin instead: the same factory's material, so the batch,
 * its shadows and its environment light are unchanged. Only marked patches add detail
 * over the vertex colours of the smooth, slightly wet skin.
 *
 * Each sea family already built its own pair by calling `materials`; nothing is shared with the
 * land animals, so this changes no land animal and adds no material: the family's coat is
 * replaced by its skin, one for one. The textures are cleared here, before any mesh is built
 * or warmed, so the material never changes after its pipeline exists.
 */
import type { MeshStandardNodeMaterial, Node } from 'three/webgpu'
import { materialColor } from 'three/tsl'
import { materials } from '../worldFauna/sculpt'

/** Each painter supplies an RGB multiplier, white outside its own UV patch.
 * The whole family shares this coat, whichever animal is built first. */
export function tintSeaSkin(material: MeshStandardNodeMaterial, tint: Node<'vec3'>) {
  const base = (material.colorNode as Node<'vec3'> | null) ?? materialColor.rgb
  material.colorNode = base.mul(tint)
}

/** How rough wet skin is: smoother than fur (0.9), well short of a mirror. */
export const SEA_SKIN_ROUGHNESS = 0.58

/** The pair a sea family hands to its fauna batches. `dispose` frees everything, the unused hair texture included. */
export function seaSkin(mobile: boolean): ReturnType<typeof materials> {
  const palette = materials(mobile)
  palette.fur.name = 'sea-skin'
  palette.fur.map = null
  palette.fur.bumpMap = null
  palette.fur.roughness = SEA_SKIN_ROUGHNESS
  return palette
}
