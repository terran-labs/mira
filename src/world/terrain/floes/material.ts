import * as THREE from 'three/webgpu'
import { Fn, If, attribute, color, float, max, min, mix, normalView, positionGeometry, positionView, smoothstep, vec3 } from 'three/tsl'
import { fastNoise3 } from '../../../core/shaderF16'
import { applyCurve } from '../../curve'
import { SHORE_ROUGHNESS, SHORE_SNOW } from '../iceShore'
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
  const snow = vec3(...SHORE_SNOW), blue = color(SEA_ICE.scour), deep = color(SEA_ICE.crack)

  // Three scales shared by the snow, the seams and the exposed face. The fine one fades
  // with its pixel footprint. Skip it altogether once a pixel covers half a cell.
  const broad = fastNoise3(vec3(g.x.mul(8), seed.add(7.3), g.y.mul(10))).toVar()
  const drift = fastNoise3(vec3(g.x.mul(36), depth.mul(3).add(21.1), g.y.add(g.x.mul(0.28)).mul(92))).toVar()
  const fineAt = vec3(g.x.mul(180), depth.mul(11).add(40.7), g.y.mul(210))
  const span = fineAt.fwidth()
  const resolve = smoothstep(0.13, 0.5, max(max(span.x, span.y), span.z)).oneMinus()
  const fine = Fn(() => {
    const n = float(0).toVar()
    If(resolve.greaterThan(0), () => { n.assign(fastNoise3(fineAt)) })
    return n
  })().toVar()
  const grain = fine.mul(resolve)

  // A shear crack turns at two joints. Its fork narrows as it runs out into the snow.
  // Break up the lips at grain scale and let the snow close the split in places.
  const fault = g.y.add(g.x.mul(0.56)).sub(g.x.add(0.14).abs().mul(0.63)).add(g.x.sub(0.32).abs().mul(0.54))
    .add(seed.mul(0.18)).sub(0.35).add(broad.mul(0.024)).add(drift.mul(0.004)).toVar()
  const fork = g.x.sub(g.y.mul(0.63)).add(0.22).add(broad.mul(0.029))
  const gap = min(fault.abs(), max(fork.abs().add(fault.mul(0.012)), fault.negate())).toVar()
  const width = max(0, broad.mul(0.006).add(drift.mul(0.003)).add(grain.mul(0.002)).add(0.003))
  const split = smoothstep(0, gap.fwidth().add(0.0015), width.sub(gap))

  // The same snow as the shore. Wind cuts a sharp lee edge on short drifts.
  // Windows of older ice open preferentially at fractures and the outer rim.
  const bank = smoothstep(-0.2, 0.44, drift).sub(smoothstep(0.44, 0.54, drift))
  const near = smoothstep(0, 0.12, gap).oneMinus()
  const bare = smoothstep(0.45, 0.72, broad.add(rim.mul(0.19)).add(near.mul(0.29)).add(grain.mul(0.19)))
  const crust = mix(snow, blue, bare).mul(bank.mul(0.11).add(grain.mul(0.085)).add(0.92))
  const top = mix(crust, deep, split)

  // Air bubbles near the surface give way to clear ice. Thin beds in the
  // fracture face follow the waterline, with a polished band where the sea laps.
  const bed = depth.add(broad.mul(0.06)).add(drift.mul(0.025)).add(grain.mul(0.014))
  const cap = smoothstep(0.01, 0.15, depth).oneMinus()
  const shelf = smoothstep(0.01, 0.12, bed.sub(FLOE_FREEBOARD).abs()).oneMinus()
  const layer = smoothstep(0.79, 1, bed.mul(24).sin())
  const face = mix(snow, vec3(0.13, 0.39, 0.55), smoothstep(0.23, 0.84, bed))
  const flank = mix(face, snow, layer.mul(0.28)).mul(grain.mul(0.2).sub(shelf.mul(0.22)).add(1))
  mat.colorNode = mix(flank, top, cap)
  // A few exposed crystals catch glancing sunlight. All light comes from the scene.
  const frost = smoothstep(0.62, 0.74, grain)
  mat.roughnessNode = mix(shelf.mul(-0.16).add(0.36), mix(SHORE_ROUGHNESS, 0.17, max(frost, bare)), cap)

  // Surface gradient in metres. One lip sits a centimetre above the other.
  // Use the geometric normal only on the sheared planes below the shelf.
  const height = bank.mul(0.008).add(smoothstep(-0.004, 0.004, fault).mul(0.012)).mul(cap)
  const dx = positionView.dFdx(), dy = positionView.dFdy()
  const normal = mix(normalView, dx.cross(dy).normalize(), smoothstep(0.61, 0.84, depth))
  const r = dy.cross(normal), s = normal.cross(dx)
  const det = dx.dot(r)
  const grainScale = resolve.mul(0.0014)
  const slopeX = height.dFdx().add(fine.dFdx().mul(grainScale))
  const slopeY = height.dFdy().add(fine.dFdy().mul(grainScale))
  const gradient = r.mul(slopeX).add(s.mul(slopeY)).mul(det.sign())
  mat.normalNode = normal.mul(det.abs().max(1e-8)).sub(gradient).normalize()

  useSubsurfaceLighting(mat, float(ICE_SHARE), SNOW_TINT, true)
  applyCurve(mat)
  return mat
}
