import * as THREE from 'three/webgpu'
import { Fn, If, attribute, color, float, max, min, mix, normalView, positionGeometry, positionView, referenceAttribute, smoothstep, vec3, vec4 } from 'three/tsl'
import { fastNoise3 } from '../../../core/shaderF16'
import { applyCurve } from '../../curve'
import { glacialLeadMask } from '../../sky/glacialOrbitNodes'
import { SHORE_ROUGHNESS, SHORE_SNOW } from '../iceShore'
import { SEA_ICE } from '../palettes'
import { ICE_SHARE, SNOW_TINT, useSubsurfaceLighting } from '../surfaceLook'
import { CRACK, LIP } from './geometry'
import { FLOE_FREEBOARD, FLOE_THICKNESS } from './plan'

/** One opaque surface. The ice and all its marks move with the original, untransformed slab. */
export function floeMaterial(): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.5, metalness: 0 })
  mat.name = 'ice-floes'
  mat.maskNode = glacialLeadMask()
  const band = attribute('floeBand', 'vec2').toVarying('vFloeBand')
  const seed = band.x, rim = band.y
  const g = positionGeometry.xz, depth = positionGeometry.y.negate()
  // The instance scales both horizontal axes by the radius. Read one column
  // at the vertex so the same outline can carry more snow on a giant slab.
  const matrix = referenceAttribute('instanceMatrix', 'mat4')
  const scourWidth = Fn((_: unknown[], builder: THREE.NodeBuilder) => {
    const columns = matrix.setup(builder) as THREE.Node<'mat4'> & { nodes?: THREE.Node<'vec4'>[] }
    const axis = columns.nodes?.[0] ?? columns.mul(vec4(1, 0, 0, 0))
    return smoothstep(10, 40, axis.xyz.length()).mul(0.04)
  })().toVarying('vFloeScour')
  const snow = vec3(...SHORE_SNOW), blue = color(SEA_ICE.scour), deep = color(SEA_ICE.crack)

  // Three scales shared by the snow, the seams and the exposed face. The fine one fades
  // with its pixel footprint. Skip it altogether once a pixel covers half a cell.
  const broad = fastNoise3(vec3(g.x.mul(8), seed.add(7.3), g.y.mul(10))).toVar()
  const wind = g.y.add(g.x.mul(0.28))
  const drift = fastNoise3(vec3(g.x.mul(21), depth.mul(4).add(21.1), wind.mul(65))).toVar()
  const fineAt = vec3(g.x.mul(180), depth.mul(11).add(40.7), g.y.mul(210))
  const span = fineAt.fwidth()
  const resolve = smoothstep(0.13, 0.5, max(max(span.x, span.y), span.z)).oneMinus()
  const fine = Fn(() => {
    const n = float(0).toVar()
    If(resolve.greaterThan(0), () => { n.assign(fastNoise3(fineAt)) })
    return n
  })().toVar()
  const grain = fine.mul(resolve)

  // A shear crack turns at two joints. Break up the lips at grain scale
  // and let the snow close the split in places.
  const fault = g.y.add(g.x.mul(0.56)).sub(g.x.add(0.14).abs().mul(0.63)).add(g.x.sub(0.32).abs().mul(0.54))
    .add(seed.mul(0.18)).sub(0.35).add(broad.mul(0.024)).add(drift.mul(0.004)).toVar()
  const gap = fault.abs()
  const width = max(0, broad.mul(0.006).add(drift.mul(0.003)).add(grain.mul(0.002)).add(0.003))
  const split = smoothstep(0, gap.fwidth().add(0.0015), width.sub(gap))

  // Ramp up gently to an abrupt lee edge. Vary its strength along the crest
  // instead of tracing a closed contour around a noise peak.
  const phase = wind.mul(37).add(broad.mul(0.55)).fract()
  const bank = phase.sub(smoothstep(0.8, 1, phase)).mul(max(0, drift.add(0.43)))
  // Scour runs out over opposite edges. A shorter streak tapers at both ends.
  const across = wind.add(seed.mul(0.038)).add(broad.mul(0.054)).add(drift.mul(0.026)).add(grain.mul(0.017))
  const left = across.sub(0.38).abs().add(g.x.add(0.56).abs().mul(0.13))
  const right = across.add(0.31).abs().add(g.x.sub(0.62).abs().mul(0.19))
  const middle = across.abs().add(g.x.sub(0.04).abs().mul(0.23)).add(0.058)
  const cut = min(left, min(right, middle)).add(scourWidth).sub(rim.mul(0.022))
  // Along a crack the wind has taken the snow as well. Nothing else on top passes 1.
  const lip = smoothstep(0, LIP, rim.sub(1).mul(drift.mul(0.4).add(1)))
  const bare = max(smoothstep(0.081, 0.173, cut).oneMinus(), lip)
  const crust = mix(snow, blue, bare).mul(bank.mul(0.19).add(grain.mul(0.12)).add(0.94))
  const top = mix(crust, deep, split)

  // Air bubbles near the surface give way to clear ice. Thin beds in the
  // fracture face follow the waterline, with a polished band where the sea laps.
  const bed = depth.add(broad.mul(0.06)).add(drift.mul(0.025)).add(grain.mul(0.014))
  const cap = smoothstep(0.01, 0.15, depth).oneMinus()
  const shelf = smoothstep(0.01, 0.12, bed.sub(FLOE_FREEBOARD).abs()).oneMinus()
  // A pale bed right at the waterline would draw a line under the lip, so they fade out there.
  const layer = smoothstep(0.79, 1, bed.mul(24).sin()).mul(smoothstep(0.02, 0.3, bed.sub(0.55).abs()))
  // From the waterline down the ice deepens to its foot and its beds fade out.
  const foot = smoothstep(FLOE_FREEBOARD, FLOE_THICKNESS, bed)
  const face = mix(mix(snow, vec3(0.055, 0.27, 0.48), smoothstep(0.14, 0.5, bed)), vec3(0.02, 0.11, 0.23), foot.mul(0.8))
  // Only ice cut back under the snow sits in shade. Where the lip has
  // broken away the face reaches the outline and the shadow disappears.
  // It gathers under the lip and thins out well below the waterline, so no line marks its edge.
  const undercut = smoothstep(0, 0.03, rim.oneMinus())
  const shade = smoothstep(0.05, 0.35, bed).mul(smoothstep(0.35, 1.1, bed).oneMinus()).mul(undercut)
  const flank = mix(face, snow, layer.mul(foot.oneMinus()).mul(0.2)).mul(grain.mul(0.28).add(drift.mul(0.12))
    .sub(shade.mul(0.2)).add(1.03))
  // Between the plates of a tongue it is dark from the lip down: at a driver's height that is all there is to see of a crack.
  mat.colorNode = mix(mix(flank, top, cap), deep, smoothstep(1.1, 1.1 + CRACK / 4, rim))
  // A few exposed crystals catch glancing sunlight. All light comes from the scene.
  const frost = smoothstep(0.62, 0.74, grain)
  mat.roughnessNode = mix(shelf.mul(-0.16).add(0.36), mix(SHORE_ROUGHNESS, 0.17, max(frost, bare)), cap)

  // Surface gradient in metres. One lip sits a centimetre above the other.
  // Use the geometric normal only on the sheared planes below the shelf.
  const height = bank.mul(0.014).add(smoothstep(-0.004, 0.004, fault).mul(0.012)).mul(cap)
  const dx = positionView.dFdx(), dy = positionView.dFdy()
  const normal = mix(normalView, dx.cross(dy).normalize(), smoothstep(0.61, 0.84, depth).mul(0.83))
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
