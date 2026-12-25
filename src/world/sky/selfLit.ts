import type { Material } from 'three/webgpu'

/**
 * Whether a material makes its own light. A basic material shows the colour it is given and takes nothing
 * from the lights, so the world's effects are drawn with one: laser and plasma bolts, flames, portals, lamp
 * beams, lava. three still multiplies that colour by the lighting's ambient occlusion, which is where the sky
 * light's darkness in a cave is put (terminatorNodes.ts), so the sky light asks this first (#1138).
 *
 * A few basic materials paint something that is not a light, such as a bubble or an animal's shade. They stand
 * on the ground, which over a cave is the hill, so none is inside one. One that could be multiplies its own
 * colour by `caveAccessAt(positionWorld)`, as spray and mist do by hand.
 */
export function isSelfLit(material: Material | null | undefined): boolean {
  const m = material as { isMeshBasicMaterial?: boolean; isMeshBasicNodeMaterial?: boolean } | null | undefined
  return !!(m?.isMeshBasicMaterial || m?.isMeshBasicNodeMaterial)
}
