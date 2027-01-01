import { MeshStandardNodeMaterial } from 'three/webgpu'
import {
  Fn, If, attribute, cameraPosition, color, float, max, mix, normalView, normalWorld,
  mx_worley_noise_vec2, positionView, positionWorld, renderGroup, smoothstep, uniform, vec2, vec3,
} from 'three/tsl'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { resolvedQualityProfile } from '../../../core/quality'
import { fastNoise3 } from '../../../core/shaderF16'
import { applyCurve } from '../../curve'
import { graniteMinerals } from '../graniteRock'
import { useAdaptiveRoughEnvironment } from '../vegBlend'

/** All scales use the same arithmetic surface, including when terrain packs are enabled. */
export function graniteMaterial(instanced = true, readSnowLine: () => number = () => 1e6,
  weathering?: { amount: () => number; tint: readonly [number, number, number] }): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial({ roughness: 0.86 })
  material.name = 'Weathered Sierra granite'
  if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'fx'
  useAdaptiveRoughEnvironment(material, 0.86)
  const snowLine = uniform(1e6).setGroup(renderGroup).onRenderUpdate(readSnowLine)
  const p = positionWorld, n = normalWorld
  const distance = cameraPosition.distance(p).toVarying('vGraniteDistance')
  const sx = positionView.dFdx().toVar(), sy = positionView.dFdy().toVar()
  const pixel = max(sx.length(), sy.length()).toVar()
  const near = float(1).sub(smoothstep(8, 47, distance))
  const ao = attribute('aStoneAo', 'float')
  // Its lake's level, and the tangent plane of the terrain triangle under it, in world coordinates (`ShoreBoulders`).
  // The ground's normal is one long and points up, so its x and z give the rest.
  const site = attribute<'vec4'>('aStoneSite', 'vec4')
  const lake = instanced ? site.w : float(0)
  const up = vec3(site.x, float(1).sub(site.xy.dot(site.xy)).max(0).sqrt(), site.y)
  const clearance = instanced ? p.dot(up).add(site.z) : ao
  const contact = smoothstep(-0.025, 0.19, clearance)
  const cut = attribute('aStoneJoint', 'vec4')
  const broad = fastNoise3(p.mul(0.43)).toVar()
  const wash = fastNoise3(p.mul(vec3(4.2, 0.65, 5.6))).toVar()
  const mineral = graniteMinerals(p, pixel).toVar()
  const quartz = mineral.x, feldspar = mineral.y, mica = mineral.z

  // Use the separation of the two nearest crystal sites. The gap has
  // sharp changes of slope, unlike a soft radial spot around each site.
  // Oblique projections keep the grain running across the top and sides.
  const relief = Fn(() => {
    const field = vec2(0).toVar()
    If(distance.lessThan(47), () => {
      const uv = vec2(p.x.add(p.z.mul(0.71)), p.y.sub(p.z.mul(0.64))).toVar()
      const warp = fastNoise3(p.mul(3.9)).toVar()
      const sites = mx_worley_noise_vec2(uv.mul(6.3).add(vec2(warp, wash)), 0.94).toVar()
      const broken = sites.y.sub(sites.x).min(0.45).sub(0.16)
      field.assign(vec2(broken, warp))
    })
    return field
  })().mul(near).toVar()
  const chips = relief.x, warp = relief.y
  // A joint and a cross fracture in local space. They have no repeating
  // period. The sharp bends follow the cellular edges at the fracture.
  const offset = warp.mul(0.055).add(chips.mul(0.042)).add(mica.sub(quartz).mul(0.003))
  const seam = cut.x.sub(0.32).add(cut.y.mul(0.14)).add(offset).abs()
  const offshoot = cut.y.sub(0.41).add(cut.x.mul(0.26)).sub(offset.mul(0.65)).abs()
  const width = pixel.mul(0.64).add(0.0055)
  const vein = float(1).sub(smoothstep(0.0008, width, seam))
  const branch = float(1).sub(smoothstep(0.0006, width, offshoot))
    .mul(float(1).sub(smoothstep(0.14, 0.94, seam.add(warp.mul(0.25)))))
  const joint = max(vein, branch).mul(near).mul(float(1).sub(smoothstep(0.006, 0.028, pixel))).toVar()
  const wear = smoothstep(0.78, 0.98, cut.z.add(chips.mul(0.31))).mul(cut.w).mul(near)
  const cavity = smoothstep(0.18, 0.91, cut.w)
  const wet = float(1).sub(smoothstep(0.02, 0.47, p.y.sub(lake).add(warp.mul(0.10)))).toVar()
  const rust = smoothstep(0.20, 0.57, wash.add(chips.mul(0.46))).mul(float(1).sub(n.y.abs()))
  const crust = broad.add(warp.mul(0.63)).add(chips).add(feldspar.mul(0.16))
  const lichen = smoothstep(0.73, 0.90, n.y).mul(smoothstep(0.29, 0.43, crust))
    .mul(float(1).sub(smoothstep(0, 0.06, wet))).mul(cavity).toVar()
  const base = mix(color(0xa79582), color(0xd1c3b2), broad.add(0.5).clamp())
    .mul(chips.mul(0.36).add(1))
  const flecked = mix(mix(base, color(0xdcb692), feldspar.mul(0.42)), color(0x292623), mica.mul(0.68))
    .add(quartz.mul(0.21))
  const weathered = mix(mix(flecked, color(0xa46234), rust.mul(0.35)), color(0x938739), lichen.mul(0.42))
  const stone = weathered.mul(wear.mul(0.21).add(1)).mul(ao.mul(0.45).add(0.55))
    .mul(cavity.mul(0.48).add(0.52)).mul(contact.mul(0.61).add(0.39))
    .mul(mix(vec3(1), vec3(0.56, 0.44, 0.41), wet)).mul(float(1).sub(joint.mul(0.58)))
  // Snow holds on the geometric plane. Micro-normal slopes never punch
  // pinholes in the snow or carry it over a vertical face.
  const band = smoothstep(-7, 9, p.y.sub(snowLine).add(broad.mul(4)))
  const ledge = smoothstep(0.59, 0.77, n.y.add(warp.mul(0.12)).add(chips.mul(0.13)))
  const snow = band.mul(ledge).mul(cavity).mul(float(1).sub(wet)).toVar()
  const cap = mix(color(0xdee6ef), color(0xfaf9f3), broad.add(0.5).clamp())
  // Scree round a meadow outcrop (#1033) takes that outcrop's weathering, under the snow. The other instanced
  // stones pass an amount of nothing, so that both wear one shader (#1477). Mars passes none and has no such line.
  const aged = weathering
    ? mix(stone, stone.mul(vec3(...weathering.tint)), uniform(weathering.amount()).setGroup(renderGroup).onRenderUpdate(weathering.amount))
    : stone
  // Elevated banks collect a dark, broken moss skirt just above the wet line.
  // Reuse the mineral fields so it follows the joints even beyond the fine relief range.
  const bank = smoothstep(0, 0.3, lake.abs()).mul(float(1).sub(smoothstep(5, 10, p.y.sub(lake))))
  const stain = broad.add(wash.mul(0.78)).add(chips).toVar()
  const moss = float(1).sub(smoothstep(0.08, 0.92, clearance.add(stain.mul(0.83))))
  const patina = mix(vec3(0.43, 0.48, 0.54), vec3(0.11, 0.24, 0.09), moss)
    .mul(stain.mul(0.85).add(0.94).clamp(0.28, 1.55))
  // Soil splashed up the foot of a stone that lies in a meadow, along a broken edge (#1842). A lake's bank has its moss.
  const soiled = weathering && instanced
    ? mix(aged, vec3(0.069, 0.051, 0.032), float(1).sub(smoothstep(0.02, 0.42, clearance.add(stain.mul(0.2)))).mul(float(1).sub(bank)).mul(0.8))
    : aged
  const surface = mix(soiled.mul(mix(vec3(1), patina, bank)), cap, snow)
  const roughness = float(0.84).sub(wet.mul(0.42)).sub(quartz.mul(0.49)).sub(mica.mul(0.22))
    .add(lichen.mul(0.11)).clamp(0.25, 1)
  material.colorNode = skipInNormalsPrePass(surface, vec3(0.5))
  material.roughnessNode = skipInNormalsPrePass(mix(roughness, float(0.91), snow), float(1))

  const height = chips.mul(0.008).sub(joint.mul(0.004))
    .add(quartz.sub(mica).mul(0.00048)).add(feldspar.mul(0.00022))
    .mul(float(1).sub(snow.mul(0.93))).mul(near)
  const hx = height.dFdx().toVar(), hy = height.dFdy().toVar()
  const view = normalView.toVar()
  const t = sy.cross(view).toVar(), b = view.cross(sx)
  const det = sx.dot(t).toVar()
  const slope = t.mul(hx).add(b.mul(hy)).mul(det.sign()).div(max(det.abs(), 1e-10))
  material.normalNode = view.sub(slope).normalize()
  applyCurve(material)
  return material
}
