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
import {
  BRDF_GGX, BRDF_Lambert, F_Schlick, If, diffuseColor, faceDirection, metalness, normalView,
  positionViewDirection, renderGroup, roughness, specularColor, specularColorBlended, specularF90, uniform,
} from 'three/tsl'
import { waterHeadlightGlint } from './params'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DirectInput = any

export interface WaterLightingOptions {
  /** World-space analytical LEAN directional-sun specular radiance (#1431). */
  leanSunSpec?: THREE.Node<'vec3'>
  /** Runtime switch uniform (1 = LEAN active, 0 = legacy GGX + sunPath fallback). */
  leanActive?: THREE.Node<'float'>
  /**
   * Un-tilted surface normal, tilted reflection normal, and unit view direction in world space.
   * Restores un-tilted grazing Fresnel on `indirectSpecular` after EnvironmentNode samples the sky
   * along the tilted visible-facet reflection direction (matching Noniv/web-ocean's decoupled nV/nF).
   */
  fresnelComp?: THREE.Node<'float'>
}

const sharedGlint = uniform(waterHeadlightGlint.value).setGroup(renderGroup).onRenderUpdate(() => waterHeadlightGlint.value)

/** The standard physical lighting, with spot lights reduced to their reflection and directional sun unified with LEAN specular. */
export class WaterLightingModel extends THREE.PhysicalLightingModel {
  private readonly leanSunSpec?: THREE.Node<'vec3'>
  private readonly leanActive?: THREE.Node<'float'>
  private readonly fresnelComp?: THREE.Node<'float'>

  constructor(options?: WaterLightingOptions) {
    super()
    this.leanSunSpec = options?.leanSunSpec
    this.leanActive = options?.leanActive
    this.fresnelComp = options?.fresnelComp
  }

  override indirect(builder: THREE.NodeBuilder): void {
    super.indirect(builder)
    if (this.fresnelComp && this.leanActive) {
      const { indirectSpecular } = (builder.context as { reflectedLight: { indirectSpecular: DirectInput } }).reflectedLight
      If(this.leanActive.greaterThan(0.5).and(faceDirection.greaterThan(0)), () => {
        indirectSpecular.mulAssign(this.fresnelComp!)
      })
    }
  }

  override direct(input: DirectInput, builder: THREE.NodeBuilder): void {
    if (input.lightNode?.light?.isSpotLight === true) {
      // Guard spot-light GGX specular BRDF behind front-facing water tops (faceDirection > 0) and
      // non-zero scaled lightColor so daytime ocean/lakes, nighttime water outside the cones, and
      // water undersides (where surface.ts pins roughness = 1.0, which otherwise turns GGX into a
      // wide milky oval overhead, #1336) skip full PBR specular evaluation twice per pixel.
      // Evaluate specular BRDF directly instead of calling super.direct with a discarded diffuse var,
      // eliminating 2x dead diffuse Fresnel (normalize + exp2 + Lambert) from the water fragment shader.
      const scaled = input.lightColor.mul(sharedGlint).toVar()
      If(faceDirection.greaterThan(0).and(scaled.r.add(scaled.g).add(scaled.b).greaterThan(1e-5)), () => {
        const dotNL = normalView.dot(input.lightDirection).clamp()
        const irradiance = dotNL.mul(scaled).toVar()
        const specularBRDF = BRDF_GGX({
          lightDirection: input.lightDirection,
          f0: specularColorBlended,
          f90: specularF90,
          roughness,
        }) as DirectInput
        input.reflectedLight.directSpecular.addAssign(
          irradiance.mul(specularBRDF).mul((this as unknown as { multiScatteringCompensation: DirectInput }).multiScatteringCompensation),
        )
      })
      return
    }
    if (this.leanSunSpec && this.leanActive && input.lightNode?.light?.isDirectionalLight === true) {
      // Preserve Three.js PhysicalLightingModel glTF fresnel_mix direct diffuse, while replacing
      // isotropic GGX directional-sun specular with unified analytical LEAN specular (no double-counting).
      const dotNL = normalView.dot(input.lightDirection).clamp()
      const irradiance = dotNL.mul(input.lightColor).toVar()
      const halfDir = input.lightDirection.add(positionViewDirection).normalize()
      const dotVH = positionViewDirection.dot(halfDir).clamp()
      const F = F_Schlick({ f0: specularColor, f90: specularF90, dotVH }) as DirectInput
      const diffuseContribution = diffuseColor.rgb.mul(metalness.oneMinus())
      const diffuseBRDF = BRDF_Lambert({ diffuseColor: diffuseContribution }) as DirectInput
      input.reflectedLight.directDiffuse.addAssign(irradiance.mul(diffuseBRDF).mul(F.oneMinus()))
      If(this.leanActive.greaterThan(0.5), () => {
        input.reflectedLight.directSpecular.addAssign(this.leanSunSpec!)
      }).Else(() => {
        const specularBRDF = BRDF_GGX({
          lightDirection: input.lightDirection,
          f0: specularColorBlended,
          f90: specularF90,
          roughness,
        }) as DirectInput
        input.reflectedLight.directSpecular.addAssign(
          irradiance.mul(specularBRDF).mul((this as unknown as { multiScatteringCompensation: DirectInput }).multiScatteringCompensation),
        )
      })
      return
    }
    super.direct(input, builder)
  }
}

/** Give a water material the lighting above. Call before its first build. */
export function useWaterLighting(material: THREE.MeshStandardNodeMaterial, options?: WaterLightingOptions): void {
  material.setupLightingModel = () => new WaterLightingModel(options)
}
