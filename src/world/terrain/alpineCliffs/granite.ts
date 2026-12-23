import * as THREE from 'three/webgpu'
import {
  Fn, If, attribute, color, float, mix, normalFlat, normalView, normalWorldGeometry, positionLocal, positionView,
  positionWorld, renderGroup, smoothstep, uniform, vec3,
} from 'three/tsl'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { fastFractalNoise3, fastNoise3 } from '../../../core/shaderF16'
import { applyCurve } from '../../curve'
import { zoneTop } from '../elevationZones'
import { zoneSnowLine, zoneSnowOn } from '../elevationZonesShader'
import type { OutcropMaterialBundle } from '../TerrainOutcroppings'
import { useAdaptiveRoughEnvironment } from '../vegBlend'

/** Share one texture-free pipeline across the ribs, shelves and headwalls. */
export function createGranite(mobile: boolean): OutcropMaterialBundle {
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.87 })
  material.name = 'Sierra granite outcroppings'
  if (mobile) material.userData.leanFog = 'fx'
  useAdaptiveRoughEnvironment(material, 0.87)
  const summit = uniform(200)
  const line = uniform(zoneSnowLine.value).setGroup(renderGroup).onRenderUpdate(() => zoneSnowLine.value)
  const snowOn = uniform(zoneSnowOn.value).setGroup(renderGroup).onRenderUpdate(() => zoneSnowOn.value)
  const rockData = attribute('cliffCavity', 'vec2')
  const cavity = rockData.x
  // Subtract only the instance's tile offset. Wrapping individual fragments
  // would split a vein exactly where a wall straddles the seam.
  const offset = attribute('cliffTile', 'vec3')
  const delta = attribute('cliffDelta', 'vec4')
  const dip = attribute('cliffDip', 'vec2')
  const m = attribute('cliffMorph', 'vec4')
  material.positionNode = positionLocal.add(vec3(
    m.x.mul(delta.x).add(m.y.mul(delta.z)),
    offset.z.mul(delta.y).add(dip.x.mul(rockData.y)).add(dip.y.mul(delta.w)),
    m.z.mul(delta.x).add(m.w.mul(delta.z)),
  ))
  const p = positionWorld.sub(vec3(offset.x, 0, offset.y)).toVar()
  const up = normalWorldGeometry.y
  const range = positionView.length()
  const dx = positionView.dFdx(), dy = positionView.dFdy()
  const footprint = dx.length().max(dy.length()).toVar()
  const near = float(1).sub(smoothstep(130, 385, range))
  const macro = fastNoise3(p.mul(0.047)).toVar()
  const fault = fastFractalNoise3(p.mul(vec3(0.34, 0.67, 0.39)), mobile ? 2 : 3, 2.18, 0.54).toVar()
  const runoff = fastNoise3(p.mul(vec3(0.39, 0.028, 0.39)).add(macro.mul(0.72)))
  const stain = smoothstep(0.06, 0.53, runoff).mul(float(1).sub(smoothstep(0.28, 0.72, up)))
  const bed = p.y.add(p.x.mul(0.32)).sub(p.z.mul(0.18)).mul(0.107)
    .add(macro.mul(0.91)).add(fault.mul(0.11)).toVar()
  const grain = Fn(() => {
    const g = float(0).toVar()
    If(range.lessThan(385), () => {
      // Warp the fine grain across the fracture field. A single smooth
      // octave reads as round pits when the phone camera is against a face.
      g.assign(fastFractalNoise3(p.mul(1.93).add(fault.mul(0.43)), 2, 2.31, 0.63).mul(0.62))
      If(range.lessThan(90), () => {
        const grit = fastNoise3(p.mul(10.4)).mul(float(1).sub(smoothstep(0.055, 0.14, footprint))).mul(0.54)
        const detail = mobile ? grit : grit.add(fastNoise3(p.mul(24.3))
          .mul(float(1).sub(smoothstep(0.02, 0.062, footprint))).mul(0.4))
        g.addAssign(detail.mul(float(1).sub(smoothstep(45, 90, range))))
      })
    })
    return g.mul(near)
  })().toVar()
  // Two intersecting fracture families. Let each vein die out in intact stone.
  const split = p.x.mul(0.127).add(p.z.mul(0.085)).sub(p.y.mul(0.034))
    .add(macro.mul(0.46)).add(fault.mul(0.078)).add(grain.mul(0.023))
  const cut = float(1).sub(smoothstep(0.002, 0.033, split.fract().sub(0.5).abs()))
  const edge = bed.add(grain.mul(0.028)).fract().sub(0.5).abs()
  const seam = float(1).sub(smoothstep(0.003, 0.036, edge)).mul(smoothstep(-0.35, 0.33, runoff))
    .max(cut.mul(smoothstep(-0.28, 0.21, macro))).mul(near).toVar()
  const mineral = macro.mul(0.23).add(fault.mul(0.26)).add(grain.mul(0.46))
    .add(bed.floor().mul(2.37).sin().mul(0.036)).add(0.59).clamp()
  // Streaks of mica run down the wall. Keep the fine flecks out of
  // the height derivatives so they do not form raised outlines.
  const vein = runoff.add(fault.mul(0.26)).add(grain.mul(0.21))
  const mica = float(1).sub(smoothstep(0.015, 0.092, vein.abs())).mul(smoothstep(-0.23, 0.37, fault))
  const rock = mix(color(0x685c51), color(0xdacabc), mineral)
    .mul(mix(vec3(1), vec3(0.81, 0.74, 0.68), stain)).mul(float(1).sub(seam.mul(0.52)))
    .mul(float(1).sub(mica.mul(0.51)))
    .mul(smoothstep(0.21, 0.91, cavity).mul(0.76).add(0.24))
  // Distort the drift margin at both scales. Even above the snowline the
  // wind-scoured ribs and steep chimneys should still show exposed granite.
  const drift = fault.mul(0.32).add(grain.mul(0.23)).add(macro.mul(0.23))
  const snow = smoothstep(-1, 2, p.y.sub(summit.mul(line)).add(macro.mul(8)).add(drift.mul(9)))
    .mul(smoothstep(0.42, 0.56, up.add(drift))).mul(smoothstep(0.25, 0.46, up)).mul(snowOn).toVar()
  material.colorNode = skipInNormalsPrePass(mix(rock, color(0xeef2f6), snow), vec3(0.5))

  // Height derivatives give the same mineral relief on vertical and horizontal cuts.
  const relief = grain.mul(0.012).add(fault.mul(0.071)).sub(seam.mul(0.073))
    .mul(float(1).sub(snow.mul(0.84)))
  const n = mix(normalView, normalFlat, 0.32).normalize()
  const t = dy.cross(n), b = n.cross(dx)
  const det = dx.dot(t)
  const slope = t.mul(relief.dFdx()).add(b.mul(relief.dFdy())).mul(det.sign())
  material.normalNode = n.mul(det.abs().max(1e-8)).sub(slope).normalize()
  applyCurve(material)
  return { material, syncTerrain(data) { summit.value = zoneTop(data) } }
}
