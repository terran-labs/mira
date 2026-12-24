/**
 * How a pale coat takes the light of the sky (#1065).
 *
 * Skylight on snow is strongly blue. A cream coat reflects little blue, so what came back from it in shade was
 * green: a mountain goat stood in the snow with sage flanks, and its ears, painted nearer to white, shone blue
 * beside its head. Real pale hair does neither. Light goes on from hair to hair in it and comes from every side at
 * once, and so it loses most of the sky's colour and most of the hair's own before it comes out again, and none of
 * its brightness. Dark hair keeps the light after the first hair or two, so a brown coat is lit as before.
 *
 * It is a matter of shade alone. Where the sun, a moon or a lamp gives most of the light, a coat is as it was.
 */
import * as THREE from 'three/webgpu'
import { diffuseColor, luminance, mix, smoothstep, vec3, vertexColor } from 'three/tsl'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any // TSL node

/** How bright hair is painted where light begins to go on from hair to hair, and where all of it does. */
const DARK = .2, PALE = .5
/** How much of the sky's colour is lost on the way, and of the hair's own. */
const SKY = .7, OWN = .8
/** The share of a coat's light that comes from all round it where it begins to count as in shade, and where it is. */
const SUNLIT = .45, SHADED = .9

class CoatLighting extends THREE.PhysicalLightingModel {
  override indirect(builder: THREE.NodeBuilder): void {
    // The sun, the moons and the lamps are in `directDiffuse` by now.
    const { irradiance, iblIrradiance, reflectedLight } = (builder as unknown as { context: { irradiance: N; iblIrradiance: N; reflectedLight: N } }).context
    const paint: N = vertexColor().rgb, grey: N = luminance(paint).toVar()
    const round: N = luminance(irradiance.add(iblIrradiance).mul(diffuseColor.rgb)).mul(1 / Math.PI).toVar()
    const shade: N = round.div(round.add(luminance(reflectedLight.directDiffuse)).max(1e-6))
    const amount: N = smoothstep(DARK, PALE, grey).mul(smoothstep(SUNLIT, SHADED, shade)).toVar()
    // The light is what can still be changed here, so the hair's own colour is taken out of it in advance.
    const own: N = mix(vec3(1), vec3(grey).div(paint.max(.05)), amount.mul(OWN)).toVar()
    for (const light of [irradiance, iblIrradiance]) light.assign(mix(light, vec3(luminance(light)), amount.mul(SKY)).mul(own))
    super.indirect(builder)
  }
}

/** Light this material as a coat of hair, for as long as it has the hair's texture: smooth skin is lit as anything else. */
export function useCoatLight(material: THREE.MeshStandardNodeMaterial): void {
  material.setupLightingModel = function (this: THREE.MeshStandardNodeMaterial) {
    return this.map ? new CoatLighting() : new THREE.PhysicalLightingModel()
  } as THREE.MeshStandardNodeMaterial['setupLightingModel']
}
