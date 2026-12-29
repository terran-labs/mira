import { Fn, If, cameraViewMatrix, color, diffuseColor, dot, float, mix, positionView, positionViewDirection, property, select, smoothstep, vec2, vec3, vec4 } from 'three/tsl'
import { fastFractalNoise3, fastNoise3 } from '../../../core/shaderF16'
import { nightFaceLight, nightGroundBounceTintU, nightUpU, openGroundMinimumRadiance, openGroundMinimumRise, openGroundMinimumShape } from '../caves/skyAccessNodes'
import { CAVE_MIN_EDGE } from '../caves/skyAccessParams'
import { dimReflectance } from '../../sky/dimLightNodes'
import type { GroundNode } from '../material'

/**
 * The outdoor part of the ground's night minimum. Do not bind the cave
 * access field on exposed walls. Only add what the sky's own light falls short by.
 *
 * A minimum light, not a minimum grey (#1035): it takes the surface's own hue
 * (light.nightGroundOwnColour) and is a little brighter on paler ground
 * (light.nightGroundRelief), so ground the night leaves black keeps its colour and
 * its light and dark instead of becoming one flat sheet. Paler ground never comes out
 * darker than darker ground on the same slope, and the extra falls as starlight does, so
 * hills and rock keep their shape. The same arithmetic as nightMinimumShare (skyAccessParams.ts).
 * Plants call this too, so a blade takes the minimum of the ground it stands on. Nothing
 * runs by day: the radiance is 0.
 * A material that adds this itself sets `userData.ownNightMinimum`, or the sky light
 * (terminatorNodes.ts) adds the minimum light of everything else on top (#1156).
 * `albedo` is the surface's own colour, unless it is to be filled as another one is (#863).
 * `shown` is the luminance the surface shows already, for a caller whose lights are added up by then (bark, #1117).
 * Left out, it is worked out from the night's light on the face.
 */
export function outdoorMinimum(viewNormal: GroundNode, albedo: GroundNode = diffuseColor.rgb, shown: GroundNode | null = null, groundBounce = 0) {
  const form = viewNormal.dot(positionViewDirection).clamp(0, 1).mul(1 - CAVE_MIN_EDGE).add(CAVE_MIN_EDGE).toVar()
  const floor = Fn(() => {
    const out = vec3(0).toVar()
    const weights = vec3(0.2126, 0.7152, 0.0722)
    const minLum = dot(openGroundMinimumRadiance, weights).toVar()
    If(minLum.greaterThan(1e-7), () => {
      const own = vec3(albedo).toVar()
      const reflectance = dot(own, weights).toVar()
      const light = nightFaceLight(viewNormal).toVar()
      const lit = (shown ?? dimReflectance(own).mul(light)).div(minLum.mul(form))
      const share = openGroundMinimumRise(reflectance, viewNormal, light).sub(lit).max(0)
      // Both hues at unit luminance, so the mix changes colour and not brightness. A near-black
      // surface has no hue worth scaling up: it keeps the ambient tint. Standing architecture and
      // flora can blend in the biome's unit-luminance night ground-bounce tint (#1317).
      const cool = openGroundMinimumRadiance.div(minLum)
      const ambientTint = groundBounce > 0
        ? mix(cool, nightGroundBounceTintU, mix(float(0.35), float(1), dot(viewNormal, nightUpU).mul(-0.5).add(0.5)).mul(groundBounce).clamp(0, 1))
        : cool
      const hue = mix(ambientTint, own.div(reflectance.max(1e-4)).min(vec3(3)), openGroundMinimumShape.x.mul(smoothstep(0.002, 0.012, reflectance)))
      out.assign(hue.mul(minLum).mul(form).mul(share))
    })
    return out
  })()
  return { form, floor }
}

// Phone measurement only (#1497), never merged. `form`: today, mend, or a cheaper mend: `fixed` takes a crack's direction from fixed
// numbers, `branch` does so only where a crack is, `one` lets only the stronger family count there. `builds` are run again after a change.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const CRACK: any = ((globalThis as any).__crack ??= { form: 'mend', builds: [], set(form: string) { if (this.form === form) return false; this.form = form; for (const b of this.builds) b(); return true } })
// Solid 3D grain has the same scale across all three projections. Keep
// derivatives outside the slope branch so every quad has valid gradients.
export function graniteSurfaceNodes(p: GroundNode, up: GroundNode, n: GroundNode, summit: GroundNode,
  line: GroundNode, snowOn: GroundNode, mobile: boolean, amount: GroundNode, cavity: GroundNode,
  dress?: (rock: GroundNode, fields: { macro: GroundNode; fault: GroundNode; grain: GroundNode }) => GroundNode) {
  const form: string = CRACK.form, cheap = form !== 'mend'
  if (form === 'today') return graniteSurfaceNodesToday(p, up, n, summit, line, snowOn, mobile, amount, cavity, dress)
  const range = positionView.length()
  const dx = positionView.dFdx(), dy = positionView.dFdy()
  const footprint = dx.length().max(dy.length()).toVar()
  const near = float(1).sub(smoothstep(130, 385, range))
  // Of the two families of cracks: the smooth field each is cut along, and how steep a crack's side is across it.
  // Their product is the slope of a crack at this very pixel (#1497). Taken from the finished relief like the rest,
  // it was one slope for four pixels with the fine grain's in it, and a lit crack became a row of stitches.
  const along: GroundNode = property('vec2', 'Cut')
  const steep: GroundNode = property('vec2', 'Lip')
  // The cheaper forms: how far the crack leans the stone, as seen by the camera.
  const lean: GroundNode = property('vec3', 'Lean')
  const surface = Fn(() => {
    const result = vec4(0).toVar()
    if (cheap) lean.assign(vec3(0))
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
        .add(macro.mul(0.46)).add(fault.mul(0.078))
      const fields: GroundNode = vec2(bed, split)
      if (!cheap) along.assign(fields)
      const across: GroundNode = (cheap ? fields : along).add(grain.mul(0.026)).fract().sub(0.5).toVar()
      const rise: GroundNode = smoothstep(0.0025, 0.0345, across.abs()).toVar()
      const cuts: GroundNode = float(1).sub(rise)
        .mul(vec2(smoothstep(-0.35, 0.33, runoff), smoothstep(-0.28, 0.21, macro))).toVar()
      const seam: GroundNode = cuts.x.max(cuts.y).mul(near)
      const mineral = macro.mul(0.23).add(fault.mul(0.26)).add(grain.mul(0.46))
        .add(bed.floor().mul(2.37).sin().mul(0.036)).add(0.59).clamp()
      // Streaks of mica run down the wall. Keep the fine flecks out of
      // the height derivatives so they do not form raised outlines.
      const vein = runoff.add(fault.mul(0.26)).add(grain.mul(0.21))
      const mica = float(1).sub(smoothstep(0.015, 0.092, vein.abs())).mul(smoothstep(-0.23, 0.37, fault))
      const bare = mix(color(0x685c51), color(0xdacabc), mineral)
        .mul(mix(vec3(1), vec3(0.81, 0.74, 0.68), stain)).mul(float(1).sub(seam.mul(0.52)))
        .mul(float(1).sub(mica.mul(0.51)))
        .mul(smoothstep(0.21, 0.91, cavity).mul(0.47).add(0.53))
      // A caller may weather the stone or lap soil over it, under the snow (#1033). The ground and
      // the cliff walls pass nothing and keep the bare stone.
      const rock = dress ? dress(bare, { macro, fault, grain }) : bare
      // Distort the drift margin at both scales. Even above the snowline the
      // wind-scoured ribs and steep chimneys should still show exposed granite.
      const drift = fault.mul(0.32).add(grain.mul(0.23)).add(macro.mul(0.23))
      const snow: GroundNode = smoothstep(-1, 2, p.y.sub(summit.mul(line)).add(macro.mul(8)).add(drift.mul(9)))
        .mul(smoothstep(0.42, 0.56, up.add(drift))).mul(smoothstep(0.25, 0.46, up)).mul(snowOn).toVar()
      const bared: GroundNode = float(1).sub(snow.mul(0.84))
      const relief: GroundNode = grain.mul(0.012).add(fault.mul(0.071)).mul(bared)
      // `rise * cuts` is nearly the slope of a side; 17.75 = 7.78 * 0.073 / 0.032 of it over a side 0.032 wide is the whole
      // depth, 0.073 m. Where a pixel covers more rock than a side is wide, the crack keeps its dark line only, or it glitters.
      const deep: GroundNode = bared.mul(17.75).mul(float(1).sub(smoothstep(0.1, 0.2, footprint)))
      if (!cheap) steep.assign(rise.mul(cuts).mul(across.sign()).mul(deep))
      else {
        // The straight part of `bed` and `split` above: the noise in them bends a crack, and its light stays that of the straight one.
        const BED = vec3(0.0342, 0.107, -0.0193), SPLIT = vec3(0.127, -0.034, 0.085)
        const lay = () => {
          const first: GroundNode = cuts.x.greaterThan(cuts.y)
          const side: GroundNode = rise.mul(cuts).mul(across.sign())
          const world: GroundNode = form === 'one' ? select(first, BED.mul(side.x), SPLIT.mul(side.y)) : BED.mul(side.x).add(SPLIT.mul(side.y))
          lean.assign(cameraViewMatrix.mul(vec4(world.mul(deep), 0)).xyz)
        }
        if (form === 'fixed') lay()
        else If(cuts.x.max(cuts.y).greaterThan(0), lay)
      }
      result.assign(vec4(mix(rock, color(0xeef2f6), float(snow)), float(relief)))
    })
    return result
  })().toVar()
  const t = dy.cross(n), b = n.cross(dx)
  const det = dx.dot(t)
  const slope = (cheap ? t.mul(surface.w.dFdx()).add(b.mul(surface.w.dFdy())) : t.mul(surface.w.dFdx().add(along.dFdx().dot(steep)))
    .add(b.mul(surface.w.dFdy().add(along.dFdy().dot(steep))))).mul(det.sign())
  const normal = (cheap ? vec3(n).sub(lean) : vec3(n)).mul(det.abs().max(1e-8)).sub(slope).normalize()
  const roughness = mix(float(0.84), float(0.93), smoothstep(0.42, 0.56, up)
    .mul(smoothstep(-1, 2, p.y.sub(summit.mul(line)))).mul(snowOn))
  return { colour: surface.xyz, normal, roughness }
}

function graniteSurfaceNodesToday(p: GroundNode, up: GroundNode, n: GroundNode, summit: GroundNode,
  line: GroundNode, snowOn: GroundNode, mobile: boolean, amount: GroundNode, cavity: GroundNode,
  dress?: (rock: GroundNode, fields: { macro: GroundNode; fault: GroundNode; grain: GroundNode }) => GroundNode) {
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
      const vein = runoff.add(fault.mul(0.26)).add(grain.mul(0.21))
      const mica = float(1).sub(smoothstep(0.015, 0.092, vein.abs())).mul(smoothstep(-0.23, 0.37, fault))
      const bare = mix(color(0x685c51), color(0xdacabc), mineral)
        .mul(mix(vec3(1), vec3(0.81, 0.74, 0.68), stain)).mul(float(1).sub(seam.mul(0.52)))
        .mul(float(1).sub(mica.mul(0.51)))
        .mul(smoothstep(0.21, 0.91, cavity).mul(0.47).add(0.53))
      // A caller may weather the stone or lap soil over it, under the snow (#1033). The ground and
      // the cliff walls pass nothing and keep the bare stone.
      const rock = dress ? dress(bare, { macro, fault, grain }) : bare
      // Distort the drift margin at both scales. Even above the snowline the
      // wind-scoured ribs and steep chimneys should still show exposed granite.
      const drift = fault.mul(0.32).add(grain.mul(0.23)).add(macro.mul(0.23))
      const snow: GroundNode = smoothstep(-1, 2, p.y.sub(summit.mul(line)).add(macro.mul(8)).add(drift.mul(9)))
        .mul(smoothstep(0.42, 0.56, up.add(drift))).mul(smoothstep(0.25, 0.46, up)).mul(snowOn).toVar()
      const relief: GroundNode = grain.mul(0.012).add(fault.mul(0.071)).sub(seam.mul(0.073))
        .mul(float(1).sub(snow.mul(0.84)))
      result.assign(vec4(mix(rock, color(0xeef2f6), float(snow)), float(relief)))
    })
    return result
  })().toVar()
  const t = dy.cross(n), b = n.cross(dx)
  const det = dx.dot(t)
  const slope = t.mul(surface.w.dFdx()).add(b.mul(surface.w.dFdy())).mul(det.sign())
  const normal = vec3(n).mul(det.abs().max(1e-8)).sub(slope).normalize()
  const roughness = mix(float(0.84), float(0.93), smoothstep(0.42, 0.56, up)
    .mul(smoothstep(-1, 2, p.y.sub(summit.mul(line)))).mul(snowOn))
  return { colour: surface.xyz, normal, roughness }
}
