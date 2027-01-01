import { Color, MeshStandardNodeMaterial } from 'three/webgpu'
import {
  attribute, cameraPosition, float, max, mix, normalView, normalWorld, positionView,
  positionWorld, sin, smoothstep, time, vec3, renderGroup, uniform, varying,
} from 'three/tsl'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { resolvedQualityProfile } from '../../../core/quality'
import { fastNoise3 } from '../../../core/shaderF16'
import { lodDitherKeep } from '../../lod/lodFadeNode'
import { applyCurve } from '../../curve'
import { outdoorMinimum } from '../alpineCliffs/surface'
import { skyAccessLight } from '../caves/skyAccessNodes'
import { RIFT } from '../regionalGeology'
import { bankGround } from '../lavaBanks'
import { shadeAt } from '../seamShift'
import { FIRE_ROCK, fireCut, fireSpecular } from '../fireReflection'

// Use the ground's basalt hues at the lower reflectance of fresh glass.
// Scale once in linear space, leaving the sun glint and lava light alone.
function glassTone(hex: number, luminance: number) {
  const c = new Color(hex)
  const scale = luminance / Math.max(0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b, 1e-6)
  return vec3(c.r * scale, c.g * scale, c.b * scale)
}
const polished = glassTone(FIRE_ROCK[0], 0.00216)
const broken = glassTone(FIRE_ROCK[1], 0.01614)
const edge = glassTone(FIRE_ROCK[1], 0.011)

// Interpolate the square root of reflected radiance. One multiply in
// the fragment brings long, lit faces back to dark towards their tips.
const molten = new Color(RIFT.molten).lerp(new Color(RIFT.core), .33)
const tint = new Color()
const ember = uniform(tint).setGroup(renderGroup).onRenderUpdate(() => {
  const level = .14 + .42 * skyAccessLight.night
  return tint.setRGB(Math.sqrt(molten.r * level), Math.sqrt(molten.g * level), Math.sqrt(molten.b * level))
})

export function bladeSurface(masked = false, baked = false) {
  const material = new MeshStandardNodeMaterial({ metalness: 0 })
  material.name = 'Obsidian fracture glass'
  material.setupLightingModel = fireSpecular()
  if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'underwater'
  if (masked) material.maskNode = lodDitherKeep(attribute<'float'>('lodFade', 'float'))
  const p = positionWorld, distance = cameraPosition.distance(p)
  const f = attribute<'vec4'>('fracture', 'vec4')
  const sx = positionView.dFdx().toVar(), sy = positionView.dFdy().toVar()
  const pixel = max(sx.length(), sy.length()).toVar()
  const clear = smoothstep(0.07, 0.53, pixel).oneMinus()
  const stone = shadeAt(p)
  // Across the flow, along it, fracture roughness, edge. The same glass
  // runs up the blades and is exposed in section on a shelf's square end.
  const warp = fastNoise3(vec3(f.x.mul(0.29), f.y.mul(0.13), 7.4)).toVar()
  const u = f.x.add(warp.mul(0.24)).toVar()
  // Widths vary within a flow. At the steepest part of each bend the
  // phase derivative is largest, so its narrowest band fades out first.
  const bend = sin(u.mul(1.53)).mul(1.4).add(sin(u.mul(0.7))).toVar()
  const phase = u.mul(3.24).add(bend).toVar()
  const broadSpan = phase.dFdx().abs().add(phase.dFdy().abs())
  const broad = sin(phase).mul(smoothstep(0.48, 1.28, broadSpan).oneMinus())
  const packet = u.mul(12.8).add(bend.mul(3.5)).add(warp).toVar()
  const span = packet.dFdx().abs().add(packet.dFdy().abs()).toVar()
  const fine = sin(packet).mul(smoothstep(0.45, 1.22, span).oneMinus())
    .mul(smoothstep(0.06, 0.84, broad.add(warp)))
  const grain = fastNoise3(stone.mul(7.3)).mul(smoothstep(0.022, 0.12, pixel).oneMinus())
  const fracture = f.z.clamp().toVar()
  const bands = broad.mul(0.55).add(fine.mul(0.56))
    .mul(smoothstep(-0.33, 0.26, warp.add(f.z.mul(0.23)))).toVar()
  const rim = smoothstep(0.93, 1, f.w).mul(clear).toVar()
  const tone = mix(polished, broken, fracture)
    .mul(bands.mul(0.12).add(grain.mul(0.3)).add(1)).add(edge.mul(rim))
  const cut = fireCut(normalView)
  const rough = fracture.mul(0.74).add(0.19).add(bands.mul(0.19)).sub(rim.mul(0.055)).add(cut.roughness).clamp(0.17, 0.93)
  const bank = bankGround(p, normalWorld, distance, tone, rough, time)
  // Occlusion between closely packed fracture planes cuts the broad
  // reflection of the sky. Leave the fresh cutting edges fully exposed.
  const open = mix(bands.mul(0.17).add(0.19).clamp(0.06, 0.4), float(1), rim)
  material.aoNode = skipInNormalsPrePass(open, float(1))
  material.colorNode = skipInNormalsPrePass(bank.colour, vec3(0.5))
  material.roughnessNode = skipInNormalsPrePass(bank.roughness, float(1))
  material.userData.ownNightMinimum = true
  const fill = outdoorMinimum(normalView).floor
  // The ground's contact map is a plan view. On a vertical glass bank
  // it would project the same glowing crack all the way up the wall.
  const bounce = attribute<'float'>('ember', 'float')
  const incident = fill.add(bank.light.mul(baked ? bounce : rim.mul(0.65).add(1.15)))
  const reflected = varying(ember.mul(bounce))
  material.emissiveNode = skipInNormalsPrePass(baked ? incident.add(reflected.mul(reflected)) : incident, vec3(0))

  // As on the Sierra boulders, turn gradients in metres into a view-space
  // normal. The long axis stays much smoother than the cross section.
  const relief = grain.mul(0.001).add(warp.mul(0.016)).mul(clear)
  const view = normalView.toVar()
  const t = sy.cross(view).toVar(), b = view.cross(sx)
  const det = sx.dot(t).toVar()
  const slope = t.mul(relief.dFdx()).add(b.mul(relief.dFdy())).mul(det.sign()).div(max(det.abs(), 1e-10))
  material.normalNode = cut.normal.sub(slope).normalize()
  applyCurve(material)
  return material
}
