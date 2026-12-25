/**
 * What the day sky does to a coat of hair (#1065).
 *
 * Skylight is strongly blue. A cream coat reflects little blue and much red, and what the two have in common is
 * green, so a mountain goat stood in the snow with sage flanks and a turquoise back. Real hair scatters light on
 * from hair to hair and evens that out. So a coat takes the sky's light with no more blue than snow shows in the
 * same shade, and with green just under the middle of its red and blue. It keeps its brightness.
 *
 * Only the sky's light is evened out, and only by day. The sun, the moon, a lamp and a glowing plant light a coat
 * as they light anything, a brown coat stays brown, blue and green paint keep their colour, and at night a white
 * bear turns green under a green aurora.
 */
import * as THREE from 'three/webgpu'
import { diffuseColor, luminance, max, mix, renderGroup, smoothstep, uniform, vec3 } from 'three/tsl'
import type { PlainDirect } from '../../sky/terminatorNodes'
import { skyAccessLight } from '../../terrain/caves/skyAccessNodes'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any // TSL node

/** The most blue, as a share of its red. Snow beside a goat, both in shade, measured 1.28 to 1.41 (24 December 2026). */
const SNOW_BLUE = 1.3
/** The most green, as a share of the middle of red and blue, when neither paint nor light has more. The same snow measured .98 to .99. */
const JUST_UNDER = .97
/** How green a colour is, against the larger of its red and blue: under .8 for any blue sky, over 1 only for what is really green. */
const green = (c: N): N => c.g.div(c.r.max(c.b).max(1e-6))

/** The sky's light on a coat of this paint, evened out as above. `night` is 0 by day and 1 at night. */
export function evenSky(skyIn: N, paintIn: N, night: N): N {
  // At an outline both are read a little outside the triangle and can fall just under zero, where the last ratio would make one white pixel.
  const sky: N = skyIn.max(0), paint: N = paintIn.max(0)
  const blue: N = sky.b.min(sky.r.mul(SNOW_BLUE))
  const most: N = max(JUST_UNDER, green(paint), green(sky.div(paint.max(1e-3)))).mul(sky.r.mul(sky.r.max(blue)).sqrt())
  const kept: N = vec3(sky.r, sky.g.min(most), blue).toVar()
  const even: N = kept.mul(luminance(sky).div(luminance(kept).max(1e-6)))
  // Blue and green paint is what it is.
  const painted: N = smoothstep(1.1, 1.4, paint.g.max(paint.b).div(paint.r.max(1e-3)))
  return mix(even, sky, painted.max(night))
}

/** 0 by day, 1 from the end of dusk to the start of dawn. */
const nightU: N = uniform(0).setGroup(renderGroup).onRenderUpdate(() => skyAccessLight.night)

class CoatLighting extends THREE.PhysicalLightingModel {
  override indirect(builder: THREE.NodeBuilder): void {
    super.indirect(builder)
    // The sky's light, with the shade in the creases already in it.
    const { indirectDiffuse } = (builder as unknown as { context: { reflectedLight: Record<string, N> } }).context.reflectedLight
    indirectDiffuse.assign(evenSky(indirectDiffuse.toVar(), diffuseColor.rgb, nightU))
  }
}

/** Light this material as a coat of hair, for as long as it has the hair's texture: smooth skin is lit as anything else. */
export function useCoatLight(material: THREE.MeshStandardNodeMaterial): void {
  ;(material as PlainDirect).plainDirect = true
  material.setupLightingModel = function (this: THREE.MeshStandardNodeMaterial) {
    return this.map ? new CoatLighting() : new THREE.PhysicalLightingModel()
  } as THREE.MeshStandardNodeMaterial['setupLightingModel']
}
