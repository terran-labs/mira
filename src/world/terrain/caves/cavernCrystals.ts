/**
 * The crystal material of the grotto and sea cave Easter egg sanctums (#705).
 *
 * The cave's own crystals moved to caveFinds.ts (#724): a few clusters, geodes and quartz slabs per
 * cave in place of the even scatter of one shard fan that lived here (#662).
 */
import * as THREE from 'three/webgpu'
import {
  Fn, abs, attribute, cameraPosition, float, instanceColor, max, mix, normalView, positionViewDirection,
  positionWorld, pow, sin, smoothstep, time, uniform, vec3,
} from 'three/tsl'
import { resolvedQualityProfile } from '../../../core/quality'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { applyCurve } from '../../curve'
import { caveSurfaceMinimumAt } from '../../sky/terminatorNodes'
import { useAdaptiveRoughEnvironment } from '../vegBlend'
import { waterSeaCaveGlow } from './seaCaveLayout'

/**
 * Shared procedural TSL material for all instanced cavern crystals in a world (1 pipeline total).
 * Crisp low-roughness faceted surfaces sparkle under vehicle headlights and cave bounce light,
 * with safe clamped Fresnel and distance-faded inner mineral refraction glow.
 */
export function createCavernCrystalMaterial(): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({ vertexColors: false, roughness: 0.14, metalness: 0.12 })
  mat.name = 'cavern-crystals'
  if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'underwater'
  useAdaptiveRoughEnvironment(mat, 0.90)

  const vShade = attribute('color', 'vec3')
  const instCol = vec3(instanceColor)
  const cryAttr = attribute('crystalAttr', 'vec4') // (heightAlongSpire, facetVar, isCollar, 0)
  const isCrystal = float(1).sub(cryAttr.z).clamp(0, 1)

  // Safe Fresnel (clamped base >= 1e-5 so pow never yields NaN on WebGL 2 or WGSL).
  const ndotv = abs(normalView.dot(positionViewDirection)).clamp(0, 1)
  const fresnel = pow(max(float(1).sub(ndotv), float(1e-5)), float(3))

  mat.colorNode = skipInNormalsPrePass(Fn(() => {
    // No instanceColor here: three 0.187's NodeMaterial multiplies the diffuse colour by an
    // InstancedMesh's instanceColor itself (setupDiffuseColor), so reading it here too tinted the
    // crystal faces twice (#728, #724). The emissive below is not multiplied for us and reads it once.
    const mineralCol = vShade.mul(float(0.95).add(cryAttr.y.mul(0.60)).add(fresnel.mul(0.55)))
    return mix(vShade, mineralCol, isCrystal)
  })(), vec3(0.5))

  mat.roughnessNode = skipInNormalsPrePass(Fn(() => {
    const crystalRough = mix(float(0.20), float(0.06), cryAttr.x).clamp(0.06, 0.28)
    return mix(float(0.88), crystalRough, isCrystal)
  })(), float(0.8))

  const seaGlow = uniform(1).onObjectUpdate(({ object }) => (object?.userData.isSeaCave ? waterSeaCaveGlow.value : 1))

  // Subtle jewel-like inner mineral refraction glow (strictly zero on collar, faded past 160..260 m
  // so distant caves never read as glowing dots across a dark valley, never flat cyan washout).
  mat.emissiveNode = skipInNormalsPrePass(Fn(() => {
    const dCam = positionWorld.sub(cameraPosition)
    const distFade = float(1).sub(smoothstep(160 * 160, 260 * 260, dCam.dot(dCam)))
    const coreGrad = smoothstep(0.14, 0.96, cryAttr.x)
    const pulse = sin(time.mul(0.55).add(positionWorld.x.mul(0.31)).add(positionWorld.z.mul(0.27))).mul(0.14).add(0.92)
    const rim = fresnel.mul(0.62).add(coreGrad.mul(0.38)).add(cryAttr.y.mul(0.22))
    // Never fully black in the dark (#715): the same least light as the rock round it.
    return instCol.mul(rim).mul(pulse).mul(isCrystal).mul(distFade).mul(seaGlow).mul(1.05).add(caveSurfaceMinimumAt(positionWorld))
  })(), vec3(0))

  applyCurve(mat)
  return mat
}
