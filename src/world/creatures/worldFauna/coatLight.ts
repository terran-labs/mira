/**
 * No green in a coat that neither the animal nor its light has (#1065).
 *
 * Skylight on snow is strongly blue. A cream coat reflects little blue and much red, and what the two have in
 * common is green, so a mountain goat stood in the snow with sage flanks. Real hair scatters light on from hair
 * to hair and evens that out. So where a coat, lit, has more green than both its red and its blue, the green comes
 * down to just under the larger of them and the coat keeps its brightness. Nothing else is touched: a brown coat
 * stays brown, and in the sun there is no such green.
 *
 * Green that is really there stays: a green feather, or a white coat under an aurora or beside a glowing plant.
 */
import * as THREE from 'three/webgpu'
import { diffuseColor, luminance, max, vec3 } from 'three/tsl'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any // TSL node

/** The most green a coat may show, as a share of the larger of its red and blue, when neither paint nor light has more. */
const JUST_UNDER = .97
/** How green a colour is, by that measure. */
const green = (c: N): N => c.g.div(c.r.max(c.b).max(1e-6))

class CoatLighting extends THREE.PhysicalLightingModel {
  override indirect(builder: THREE.NodeBuilder): void {
    super.indirect(builder)
    // The sun, the moons, the lamps and the sky are all in by now, and so is the shade in the creases.
    const { directDiffuse, indirectDiffuse } = (builder as unknown as { context: { reflectedLight: Record<string, N> } }).context.reflectedLight
    const paint: N = diffuseColor.rgb, lit: N = directDiffuse.add(indirectDiffuse).toVar()
    const most: N = max(JUST_UNDER, green(paint), green(lit.div(paint.max(1e-3)))).mul(lit.r.max(lit.b))
    const kept: N = vec3(lit.r, lit.g.min(most), lit.b).toVar()
    indirectDiffuse.addAssign(kept.mul(luminance(lit).div(luminance(kept).max(1e-6))).sub(lit))
  }
}

/** Light this material as a coat of hair, for as long as it has the hair's texture: smooth skin is lit as anything else. */
export function useCoatLight(material: THREE.MeshStandardNodeMaterial): void {
  material.setupLightingModel = function (this: THREE.MeshStandardNodeMaterial) {
    return this.map ? new CoatLighting() : new THREE.PhysicalLightingModel()
  } as THREE.MeshStandardNodeMaterial['setupLightingModel']
}
