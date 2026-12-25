import { Fn, If, float, mix, renderGroup, smoothstep, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { snowGlaze, snowGlints, snowRidges } from '../../../shared/params'
import { ZONE_WIND } from './elevationZones'
import type { GroundNode } from './material'

const relief = uniform(snowRidges.value).setGroup(renderGroup).onRenderUpdate(() => snowRidges.value)
const glaze = uniform(snowGlaze.value).setGroup(renderGroup).onRenderUpdate(() => snowGlaze.value)
const glints = uniform(snowGlints.value).setGroup(renderGroup).onRenderUpdate(() => snowGlints.value)
const [wx, wz] = ZONE_WIND
export const acrossWind = vec3(-wz, 0, wx)

// The spot is entirely inside its cell, even at maximum jitter. Fade it before a pixel
// can span the core. Both the cell and its tilt stay fixed on the snow as the eye moves.
export const CRYSTAL = { cellsPerMetre: 12, radius: 0.18, jitter: 0.24, fadeStart: 0.036, fadeEnd: 0.11 }

function crystal(at: GroundNode, span: GroundNode, view: GroundNode) {
  const grid = at.mul(CRYSTAL.cellsPerMetre).toVar()
  const id = grid.floor().dot(vec2(127.1, 311.7)).sin().mul(4093.73).fract().toVar()
  const jitter = vec2(id.mul(71.2), id.mul(93.7)).fract().sub(0.5).mul(2 * CRYSTAL.jitter)
  const d = grid.fract().sub(0.5).sub(jitter).toVar()
  const spot = float(1).sub(smoothstep(0, CRYSTAL.radius ** 2, d.dot(d)))
  const tilt = id.mul(23.7).fract().mul(2).sub(1)
  const facing = float(1).sub(smoothstep(0.03, 0.34, view.dot(acrossWind).sub(tilt).abs()))
  return spot.mul(facing).mul(smoothstep(0.72, 0.94, id))
    .mul(float(1).sub(smoothstep(CRYSTAL.fadeStart, CRYSTAL.fadeEnd, span))).mul(glints)
}

/** Shared by normal, colour and roughness. Keep coordinates and the cell hash in f32.
 * Pixel width comes from the unbranched world derivatives, in metres. */
export function sastrugi(
  at: GroundNode, cover: GroundNode, up: GroundNode, toEye: GroundNode,
  distance: GroundNode, pixel: GroundNode, mid: GroundNode, fine: GroundNode,
) {
  return Fn(() => {
    const result = vec4(0).toVar()
    const weight = cover.mul(smoothstep(0.74, 0.94, up))
      .mul(float(1).sub(smoothstep(14, 36, distance)))
      .mul(float(1).sub(smoothstep(0.024, 0.076, pixel))).toVar()
    If(weight.greaterThan(0), () => {
      // Bend the long drifts with the ground's two existing noise octaves. A shorter
      // train crosses them obliquely and dies away in sheltered patches.
      const b = at.dot(vec2(-wz, wx)).toVar()
      const phase = b.mul(6.8).add(mid.mul(10)).add(fine.mul(3.4)).toVar()
      const crest = phase.sin().mul(0.5).add(0.5).toVar()
      const ripple = b.mul(17).add(at.dot(vec2(wx, wz)).mul(2.2)).add(fine.mul(6)).toVar()
      const patch = smoothstep(-0.36, 0.36, fine.add(mid.mul(0.6))).toVar()
      const resolved = patch.mul(float(1).sub(smoothstep(0.009, 0.034, pixel))).toVar()
      // Crosswind slope of a squared crest, without differentiating the LOD mask.
      const slope = phase.cos().mul(crest).mul(0.145).add(ripple.cos().mul(resolved).mul(0.064))
      const hollow = float(1).sub(smoothstep(0.12, 0.72, crest)).mul(patch).mul(glaze)
      const flash = float(0).toVar()
      const span = pixel.mul(CRYSTAL.cellsPerMetre).toVar()
      If(span.lessThan(CRYSTAL.fadeEnd).and(distance.lessThan(12)), () => {
        flash.assign(crystal(at, span, toEye.normalize()).mul(float(1).sub(smoothstep(5, 12, distance))))
      })
      // The real lamps light the crystals. Keep the specular lobe wide enough for motion.
      const tone = crest.sub(0.5).mul(0.092).add(ripple.sin().mul(resolved).mul(0.019))
      const roughness = mix(mix(float(0.85), float(0.31), hollow), float(0.26), flash)
      result.assign(vec4(slope.mul(relief), tone.mul(relief).add(flash.mul(0.48)), weight, roughness))
    })
    return result
  })().toVar()
}
