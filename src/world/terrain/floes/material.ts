import * as THREE from 'three/webgpu'
import { attribute, color, float, mix, positionGeometry, smoothstep, vec3 } from 'three/tsl'
import { fastNoise3 } from '../../../core/shaderF16'
import { SEA_ICE } from '../palettes'
import { applyCurve } from '../../curve'
import { FLOE_FREEBOARD } from './plan'

/**
 * The floe's look, from its own vertices alone (no texture, no world lookups): wind-packed snow on
 * top, thinning to bare ice at the rim; a pale blue flank, wet and glossy toward the waterline;
 * the keel going dark blue-green under the water.
 */
export function floeMaterial(): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 0.5, metalness: 0 })
  mat.name = 'ice-floes'
  const band = attribute('floeBand', 'vec2').toVarying('vFloeBand')
  const above = band.x, out = band.y
  const snow = color(SEA_ICE.floe), old = color(SEA_ICE.old), blue = color(SEA_ICE.scour), deep = color(SEA_ICE.crack)
  // The top's pattern rides the slab: it is drawn from the floe's own unit outline, before the
  // instance moves it, so it never swims as the floe drifts and turns. (The ice sheet's pattern is
  // in world space and would.) Three sizes, so a giant and a small floe both show detail.
  const g = positionGeometry.xz
  const broad = fastNoise3(vec3(g.x.mul(3), 7.3, g.y.mul(3)))
  const mid = fastNoise3(vec3(g.x.mul(9), 21.1, g.y.mul(9)))
  const fine = fastNoise3(vec3(g.x.mul(27), 40.7, g.y.mul(27)))
  // Wind-packed snow in drifts, older grey ice between them and toward the rim, blue ice where the wind has scoured it bare.
  const drift = smoothstep(-0.15, 0.45, broad.add(mid.mul(0.5)))
  const bare = smoothstep(0.55, 0.98, out).mul(0.6).add(float(1).sub(drift).mul(0.5)).clamp(0, 1)
  const scour = smoothstep(-0.2, -0.55, broad.sub(mid.mul(0.3)))
  const top = mix(mix(snow, old, bare), blue, scour.mul(0.45)).add(fine.mul(0.025))
  // Flank: from the top's white through blue ice to the wet line.
  const flank = mix(blue, top, smoothstep(FLOE_FREEBOARD - 0.32, FLOE_FREEBOARD - 0.02, above))
  const underwater = smoothstep(0.05, -0.6, above)
  mat.colorNode = mix(flank, mix(blue, deep, smoothstep(-0.2, -1.6, above)), underwater)
  // Snow is rough; the flank is wet ice and catches the low sun.
  mat.roughnessNode = mix(float(0.22), mix(float(0.62), float(0.3), scour), smoothstep(FLOE_FREEBOARD - 0.25, FLOE_FREEBOARD, above))
  applyCurve(mat)
  return mat
}
