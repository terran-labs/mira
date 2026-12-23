import { MeshStandardNodeMaterial } from 'three/webgpu'
import {
  Fn, If, attribute, cameraPosition, color, float, max, mix, normalView, normalWorld,
  positionView, positionWorld, smoothstep, vec3,
} from 'three/tsl'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { resolvedQualityProfile } from '../../../core/quality'
import { fastNoise3 } from '../../../core/shaderF16'
import { applyCurve } from '../../curve'
import { graniteMinerals } from '../graniteRock'
import { useAdaptiveRoughEnvironment } from '../vegBlend'

/** All scales use the same arithmetic surface, including when terrain packs are enabled. */
export function graniteMaterial(instanced = true): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial({ roughness: 0.86 })
  material.name = 'Fractured Sierra granite'
  if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'fx'
  useAdaptiveRoughEnvironment(material, 0.86)
  const p = positionWorld, n = normalWorld
  const distance = cameraPosition.distance(p).toVarying('vGraniteDistance')
  const sx = positionView.dFdx().toVar(), sy = positionView.dFdy().toVar()
  const pixel = max(sx.length(), sy.length()).toVar()
  const near = float(1).sub(smoothstep(8, 47, distance))
  const ao = attribute('aStoneAo', 'float')
  const lake = instanced ? attribute('aStoneWaterY', 'float') : float(0)
  // Tangent plane of the terrain triangle under this stone, in world coordinates.
  const ground = attribute('aStoneGround', 'vec4')
  const clearance = instanced ? p.dot(ground.xyz).add(ground.w) : ao
  const contact = smoothstep(-0.025, 0.19, clearance)
  const broad = fastNoise3(p.mul(0.43)).toVar()
  const patches = fastNoise3(p.mul(2.7)).toVar()
  const wash = fastNoise3(p.mul(vec3(5.7, 0.54, 5.7))).toVar()
  const grain = Fn(() => {
    const g = float(0).toVar()
    If(distance.lessThan(47), () => { g.assign(fastNoise3(p.mul(19))) })
    return g
  })().mul(near).toVar()
  const mineral = graniteMinerals(p, pixel).toVar()
  const quartz = mineral.x, feldspar = mineral.y, mica = mineral.z

  // Fine discontinuous seams follow a dipping joint family. The larger splits
  // and their shade are in the mesh and remain visible in silhouette.
  const phase = p.dot(vec3(0.29, 0.79, -0.17)).add(broad.mul(0.21)).add(patches.mul(0.035))
  const joint = float(1).sub(smoothstep(0.002, pixel.add(0.017), phase.fract().sub(0.5).abs()))
    .mul(smoothstep(-0.25, 0.23, broad.add(patches))).mul(near).toVar()
  const wet = float(1).sub(smoothstep(0.02, 0.47, p.y.sub(lake).add(patches.mul(0.11)))).toVar()
  const rust = smoothstep(0.14, 0.59, wash.add(grain.mul(0.17))).mul(float(1).sub(n.y.abs()))
  const sheltered = smoothstep(0.28, 0.9, n.y.sub(n.x.mul(0.34)))
  const lichen = sheltered.mul(smoothstep(0.16, 0.44, patches.add(broad).add(grain.mul(0.56))))
    .mul(float(1).sub(wet)).toVar()
  const base = mix(color(0x83817d), color(0xbdb9b2), broad.add(0.5).clamp())
    .mul(patches.mul(0.46).add(grain.mul(0.53)).add(1))
  const flecked = mix(mix(base, color(0xd9b596), feldspar.mul(0.31)), color(0x363234), mica.mul(0.69))
    .add(quartz.mul(0.27))
  const weathered = mix(mix(flecked, color(0x935534), rust.mul(0.35)), color(0x89874d), lichen.mul(0.52))
  const surface = weathered.mul(ao.mul(0.59).add(0.41)).mul(contact.mul(0.61).add(0.39))
    .mul(float(1).sub(wet.mul(0.53))).mul(float(1).sub(joint.mul(0.68)))
  const roughness = float(0.89).sub(wet.mul(0.44)).sub(quartz.mul(0.55)).sub(mica.mul(0.23))
    .add(lichen.mul(0.13)).clamp(0.25, 1)
  material.colorNode = skipInNormalsPrePass(surface, vec3(0.5))
  material.roughnessNode = skipInNormalsPrePass(roughness, float(1))

  const height = grain.mul(0.006).add(patches.mul(0.019)).sub(joint.mul(0.009))
    .add(quartz.sub(mica).mul(0.00055)).mul(near)
  const hx = height.dFdx().toVar(), hy = height.dFdy().toVar()
  const view = normalView.toVar()
  const t = sy.cross(view).toVar(), b = view.cross(sx)
  const det = sx.dot(t).toVar()
  const slope = t.mul(hx).add(b.mul(hy)).mul(det.sign()).div(max(det.abs(), 1e-10))
  material.normalNode = view.sub(slope).normalize()
  applyCurve(material)
  return material
}
