import { Fn, If, color, diffuseColor, dot, float, mix, positionView, positionViewDirection, renderGroup, smoothstep, uniform, vec3, vec4 } from 'three/tsl'
import { steepGranite } from '../../../../shared/previewParams'
import { fastFractalNoise3, fastNoise3 } from '../../../core/shaderF16'
import { nightGroundLightU, openGroundMinimumRadiance } from '../caves/skyAccessNodes'
import { CAVE_MIN_EDGE } from '../caves/skyAccessParams'
import type { GroundNode } from '../material'

/** `terrain.steepGranite` (#830, #844). A uniform, so changing it builds no shader. */
export const steepGraniteU = uniform(0).setGroup(renderGroup).onRenderUpdate(() => steepGranite.value)

/** The outdoor part of the ground's night minimum. Do not bind the cave
 * access field on exposed walls. Only add what the sky leaves unlit. */
export function outdoorMinimum(viewNormal: GroundNode) {
  const form = viewNormal.dot(positionViewDirection).clamp(0, 1).mul(1 - CAVE_MIN_EDGE).add(CAVE_MIN_EDGE).toVar()
  const open = openGroundMinimumRadiance.mul(form).toVar()
  const weights = vec3(0.2126, 0.7152, 0.0722)
  const already = dot(diffuseColor.rgb, weights).mul(nightGroundLightU)
  const openLum = dot(open, weights).max(1e-6)
  return { form, floor: open.mul(float(1).sub(already.div(openLum)).clamp(0, 1)) }
}

// Solid 3D grain has the same scale across all three projections. Keep
// derivatives outside the slope branch so every quad has valid gradients.
export function graniteSurfaceNodes(p: GroundNode, up: GroundNode, n: GroundNode, summit: GroundNode,
  line: GroundNode, snowOn: GroundNode, mobile: boolean, amount: GroundNode, cavity: GroundNode) {
  const range = positionView.length()
  const dx = positionView.dFdx(), dy = positionView.dFdy()
  const footprint = dx.length().max(dy.length()).toVar()
  const near = float(1).sub(smoothstep(130, 385, range))
  const surface = Fn(() => {
    const result = vec4(0).toVar()
    If(amount.greaterThan(0), () => {
      const macro = fastNoise3(p.mul(0.047)).toVar()
      const fault = fastFractalNoise3(p.mul(vec3(0.34, 0.67, 0.39)), mobile ? 1 : 3, 2.18, 0.54).toVar()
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
      // A narrow streak broken by strong grain came apart into hard stencilled
      // islands (#844), so steepGranite widens it, fades it and calms the grain.
      const vein = runoff.add(fault.mul(0.26)).add(grain.mul(mix(float(0.21), float(0.06), steepGraniteU)))
      const mica = float(1).sub(smoothstep(steepGraniteU.oneMinus().mul(0.015), mix(float(0.092), float(0.222), steepGraniteU), vein.abs()))
        .mul(smoothstep(-0.23, 0.37, fault)).mul(steepGraniteU.mul(0.18).oneMinus())
      const rock = mix(color(0x685c51), color(0xdacabc), mineral)
        .mul(mix(vec3(1), vec3(0.81, 0.74, 0.68), stain)).mul(float(1).sub(seam.mul(0.52)))
        .mul(float(1).sub(mica.mul(0.51)))
        .mul(smoothstep(0.21, 0.91, cavity).mul(0.47).add(0.53))
      // Distort the drift margin at both scales. Even above the snowline the
      // wind-scoured ribs and steep chimneys should still show exposed granite.
      const drift = fault.mul(0.32).add(grain.mul(0.23)).add(macro.mul(0.23))
      const snow: GroundNode = smoothstep(-1, 2, p.y.sub(summit.mul(line)).add(macro.mul(8)).add(drift.mul(9)))
        .mul(smoothstep(0.42, 0.56, up.add(drift))).mul(smoothstep(0.25, 0.46, up)).mul(snowOn).toVar()
      // The screen derivatives below are constant over each two by two pixel block, so a crack only a
      // few pixels wide lit up as a staircase (#844). Its depth goes before that; its dark line stays.
      const seamDepth = float(0.073).mul(float(1).sub(smoothstep(0.01, 0.03, footprint)))
      const relief: GroundNode = grain.mul(0.012).add(fault.mul(0.071)).sub(seam.mul(seamDepth))
        .mul(float(1).sub(snow.mul(0.84)))
      result.assign(vec4(mix(rock, color(0xeef2f6), float(snow)), float(relief)))
    })
    return result
  })().toVar()
  const t = dy.cross(n), b = n.cross(dx)
  const det = dx.dot(t)
  const slope = t.mul(surface.w.dFdx()).add(b.mul(surface.w.dFdy())).mul(det.sign())
  const old = vec3(n).mul(det.abs().max(1e-8)).sub(slope).normalize()
  // Measure the relief on the triangle drawn, then bend the smooth normal by it. Measured against a
  // smooth normal that leans far from the triangle, a fine grain came out as deep black pits (#844).
  const drawn = dx.cross(dy)
  const gradient = dy.cross(drawn).mul(surface.w.dFdx()).add(drawn.cross(dx).mul(surface.w.dFdy())).div(drawn.dot(drawn).max(1e-16))
  const normal = mix(old, vec3(n).sub(gradient).normalize(), steepGraniteU).normalize()
  const roughness = mix(float(0.84), float(0.93), smoothstep(0.42, 0.56, up)
    .mul(smoothstep(-1, 2, p.y.sub(summit.mul(line)))).mul(snowOn))
  return { colour: surface.xyz, normal, roughness }
}
