import * as THREE from 'three/webgpu'
import { Fn, If, attribute, color, float, max, min, mix, normalView, positionGeometry, positionView, smoothstep, vec3 } from 'three/tsl'
import { fastNoise3 } from '../../../core/shaderF16'
import { applyCurve } from '../../curve'
import { terminatorU } from '../../sky/terminatorNodes'
import { SEA_ICE } from '../palettes'
import { ICE_SHARE, SNOW_TINT, useSubsurfaceLighting } from '../surfaceLook'
import { FLOE_FREEBOARD } from './plan'

/** One opaque surface. The ice and all its marks move with the original, untransformed slab. */
export function floeMaterial(): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.5, metalness: 0 })
  mat.name = 'ice-floes'
  const band = attribute('floeBand', 'vec2').toVarying('vFloeBand')
  const seed = band.x, rim = band.y
  const g = positionGeometry.xz, depth = positionGeometry.y.negate()
  const snow = color(SEA_ICE.floe), old = color(SEA_ICE.old), blue = color(SEA_ICE.scour), deep = color(SEA_ICE.crack)

  // Three scales shared by the snow, the seams and the exposed face. The fine one fades
  // with its pixel footprint. Skip it altogether once a pixel covers half a cell.
  const broad = fastNoise3(vec3(g.x.mul(5), seed.add(7.3), g.y.mul(7))).toVar()
  const drift = fastNoise3(vec3(g.x.mul(12), depth.mul(2).add(21.1), g.y.add(g.x.mul(0.28)).mul(39).add(broad))).toVar()
  const fineAt = vec3(g.x.mul(180), depth.mul(11).add(40.7), g.y.mul(210))
  const span = fineAt.fwidth()
  const resolve = smoothstep(0.13, 0.5, max(max(span.x, span.y), span.z)).oneMinus()
  const fine = Fn(() => {
    const n = float(0).toVar()
    If(resolve.greaterThan(0), () => { n.assign(fastNoise3(fineAt)) })
    return n
  })().toVar()
  const grain = fine.mul(resolve)

  // Bare blue pans between wind-packed banks. Ragged white feathers catch on their lee edges.
  const pack = broad.add(drift.mul(0.53)).add(grain.mul(0.21)).sub(smoothstep(0.78, 1, rim).mul(0.22))
  const cover = smoothstep(-0.23, 0.14, pack)
  const clear = mix(deep, blue, smoothstep(-0.86, -0.15, pack))
  const bank = mix(old, snow, smoothstep(0.02, 0.34, pack))
  const crust = mix(clear, bank, cover).mul(grain.mul(0.15).add(1))

  // A refrozen split, with a fork dying into it. Keep the cloudy margins wider than the
  // blue hairline through the centre. Snow buries stretches of both.
  const fault = g.y.add(g.x.mul(0.49)).sub(g.x.add(0.14).abs().mul(0.32)).add(seed.mul(0.18)).sub(0.18)
    .add(broad.mul(0.058)).add(drift.mul(0.009))
  const branch = g.x.sub(g.y.mul(0.63)).add(0.22).add(broad.mul(0.07)).sub(drift.mul(0.012))
  const gap = min(fault.abs(), max(branch.abs(), fault.negate())).toVar()
  const pixel = gap.fwidth()
  const visible = smoothstep(0.004, 0.032, pixel).oneMinus().mul(smoothstep(0.14, 0.69, pack).oneMinus())
  const seam = smoothstep(0.004, pixel.add(0.018), gap).oneMinus().mul(visible)
  const split = smoothstep(0, pixel.add(0.004), gap).oneMinus().mul(visible)
  const top = mix(mix(crust, snow.mul(1.19), seam), deep, split)

  // Bubbly white ice over a translucent blue stratum. The ledge is polished at the
  // resting waterline. Shallow fractures in its foot catch more light than the hollows.
  const bed = depth.add(broad.mul(0.12)).add(drift.mul(0.075)).add(grain.mul(0.044))
  const cap = smoothstep(0.025, 0.24, depth).oneMinus()
  const shelf = smoothstep(0.015, 0.14, bed.sub(FLOE_FREEBOARD).abs()).oneMinus()
  const layer = smoothstep(0.025, 0.19, bed.sub(0.89).abs()).oneMinus()
  const face = mix(snow, blue, smoothstep(0.1, 0.39, bed))
  const core = mix(vec3(0.035, 0.21, 0.25), blue, smoothstep(0.76, 1, rim))
  const flank = mix(mix(face, core, smoothstep(0.31, 1.52, bed)), old, layer.mul(0.63))
    .mul(shelf.mul(-0.35).add(1)).mul(drift.mul(0.32).add(grain.mul(0.22)).add(1))
  const ice = mix(flank, top, cap)
  mat.colorNode = ice
  mat.roughnessNode = mix(shelf.mul(-0.16).add(0.36), cover.mul(0.48).add(0.19), cap)

  // Surface gradient in metres, as on the surrounding terrain. No displacement of the
  // driving plane and no extra noise samples to get its slope.
  const height = broad.add(drift.mul(0.53)).mul(0.026).mul(cap)
  const dx = positionView.dFdx(), dy = positionView.dFdy()
  const r = dy.cross(normalView), s = normalView.cross(dx)
  const det = dx.dot(r)
  const grainScale = resolve.mul(0.0035)
  const slopeX = height.dFdx().add(fine.dFdx().mul(grainScale))
  const slopeY = height.dFdy().add(fine.dFdy().mul(grainScale))
  const gradient = r.mul(slopeX).add(s.mul(slopeY)).mul(det.sign())
  mat.normalNode = normalView.mul(det.abs().max(1e-8)).sub(gradient).normalize()

  // A trace of blue through the broken ice at night. Only exposed frost flashes in low sun.
  const sun = float(terminatorU.sun.y)
  const low = smoothstep(0, 0.1, sun).mul(smoothstep(0.18, 0.54, sun).oneMinus())
  const frost = smoothstep(0.71, 0.86, grain).mul(cap).mul(cover).mul(low)
  const edge = smoothstep(0.79, 0.98, rim).add(0.3).mul(smoothstep(-0.19, 0.04, sun).oneMinus())
  mat.emissiveNode = ice.mul(vec3(0.014, 0.032, 0.052)).mul(edge).add(vec3(frost.mul(1.7)))
  useSubsurfaceLighting(mat, float(ICE_SHARE), SNOW_TINT, true)
  applyCurve(mat)
  return mat
}
