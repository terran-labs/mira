/**
 * Headlights on the water's surface: glints on the wave crests, and no lit patch.
 *
 * The owner, 4 December 2026 (#277): "Headlights currently just look weird illuminating the
 * surface of the water." A vehicle's real spot lights lit the water sheet as they light the
 * ground: the diffuse term painted a milky oval on the sea ahead of the bumper, as on a painted
 * floor. Clear water does not scatter a lamp's light back from its surface; what the eye sees
 * of a lamp on water is its mirror image, broken across the facets that happen to face it.
 *
 * So the water's lighting model gives a spot light its specular term only, scaled by
 * `water.headlightGlint`, and drops its diffuse term. Every other light (the sun, the moon, the
 * sky) is lit exactly as before. The beam still reaches the bed through the water: the bed is the
 * terrain's own material and is not touched.
 *
 * Which lights are spot lights is known when the shader is written, so this is a different
 * shader, not a branch in it: it is built once with the water, under cover, and nothing is built
 * when the headlights go on or off.
 */
import * as THREE from 'three/webgpu'
import { If, renderGroup, uniform, vec3 } from 'three/tsl'
import { waterHeadlightGlint } from './params'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DirectInput = any

const sharedGlint = uniform(waterHeadlightGlint.value).setGroup(renderGroup).onRenderUpdate(() => waterHeadlightGlint.value)

/** The standard physical lighting, with spot lights reduced to their reflection. */
export class WaterLightingModel extends THREE.PhysicalLightingModel {
  override direct(input: DirectInput, builder: THREE.NodeBuilder): void {
    if (input.lightNode?.light?.isSpotLight !== true) { super.direct(input, builder); return }
    // Guard spot-light GGX specular BRDF behind non-zero scaled lightColor so daytime ocean/lakes
    // and nighttime water outside the headlight cones skip full PBR specular evaluation twice per pixel.
    const scaled = input.lightColor.mul(sharedGlint).toVar()
    If(scaled.r.add(scaled.g).add(scaled.b).greaterThan(1e-5), () => {
      const unused = vec3(0).toVar()
      super.direct({
        ...input,
        lightColor: scaled,
        reflectedLight: { ...input.reflectedLight, directDiffuse: unused },
      }, builder)
    })
  }
}

/** Give a water material the lighting above. Call before its first build. */
export function useWaterLighting(material: THREE.MeshStandardNodeMaterial): void {
  material.setupLightingModel = () => new WaterLightingModel()
}
