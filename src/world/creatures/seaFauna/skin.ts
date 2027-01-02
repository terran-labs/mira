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
import { float, materialColor } from 'three/tsl'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { buildDermalDetail, type DermalDetailOptions } from '../dermalDetail'
import { materials } from '../worldFauna/sculpt'

/** Each painter supplies an RGB multiplier, white outside its own UV patch.
 * The whole family shares this coat, whichever animal is built first. */
export function tintSeaSkin(material: MeshStandardNodeMaterial, tint: Node<'vec3'>) {
  const base = (material.colorNode as Node<'vec3'> | null) ?? materialColor.rgb
  material.colorNode = base.mul(tint)
}

/** How rough wet marine mammal skin is: satin-matte weathered hide, never glossy plastic clay (#1738). */
export const SEA_SKIN_ROUGHNESS = 0.68

/** A whale can use broader folds while sharing the sea mammals' finish. */
export function makeSeaDermal(mobile: boolean, options?: Partial<Omit<DermalDetailOptions, 'mobile'>>) {
  const dermal = buildDermalDetail({
    mobile,
    hideBump: 0.12,
    grainBump: 0.048,
    hideFreq: 1.05,
    grainFreq: 1.05,
    ...options,
  })
  const ao = dermal.leather.negate().max(0).mul(.04)
  const mottle = dermal.mottle.mul(.042).add(dermal.leather.mul(.028)).add(dermal.grain.mul(.014))
  const color = materialColor.rgb.mul(float(1).sub(ao).add(mottle))
  const roughness = skipInNormalsPrePass(
    float(SEA_SKIN_ROUGHNESS).add(dermal.leather.mul(.05)).add(dermal.mottle.mul(.035)).clamp(.60, .80),
    float(SEA_SKIN_ROUGHNESS),
  )
  return { ...dermal, roughness, color }
}

type SharedSeaDermal = ReturnType<typeof makeSeaDermal>
const sharedSeaDermalByMobile = new Map<boolean, SharedSeaDermal>()

function sharedSeaDermal(mobile: boolean): SharedSeaDermal {
  const existing = sharedSeaDermalByMobile.get(mobile)
  if (existing) return existing
  const created = makeSeaDermal(mobile)
  sharedSeaDermalByMobile.set(mobile, created)
  return created
}

/** The pair a sea family hands to its fauna batches. `dispose` frees everything, the unused hair texture included. */
export function seaSkin(mobile: boolean): ReturnType<typeof materials> {
  const palette = materials(mobile)
  palette.fur.name = 'sea-skin'
  palette.fur.map = null
  palette.fur.bumpMap = null
  palette.fur.roughness = SEA_SKIN_ROUGHNESS
  const { normal, roughness, color } = sharedSeaDermal(mobile)
  palette.fur.normalNode = normal
  palette.fur.colorNode = color
  palette.fur.roughnessNode = roughness
  return palette
}
