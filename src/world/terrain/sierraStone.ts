import { Fn, If, color, float, max, min, mix, sin, smoothstep, vec2, vec3, vec4 } from 'three/tsl'
import type { GroundNode } from './material'

/**
 * One structural field for stone colour and bump relief. The horizontal phases
 * span an integer number of cycles per tile, including the oblique cross joints.
 * Feather the reused terrain noise at the point where its coordinates wrap.
 */
export function sierraStone(
  p: GroundNode, inverseTile: GroundNode, slope: GroundNode, backdrop: GroundNode, snowpack: GroundNode,
  broad: GroundNode, mid: GroundNode, grain: GroundNode, footprint: GroundNode, rich: boolean,
): GroundNode {
  return Fn(() => {
    const out = vec4(0.5, 0, 0, 0).toVar()
    const tile = float(inverseTile)
    const map = vec2(p.x, p.z).mul(tile).toVar()
    const seam = vec2(0.5).sub(map.add(0.5).fract().sub(0.5).abs())
    const inside = smoothstep(0, tile.mul(38), min(seam.x, seam.y))
    const slow = float(broad).mul(inside).toVar()
    const flecks = float(mid).mul(inside).toVar()
    const exposure = smoothstep(0.029, 0.29, float(slope).add(slow.mul(0.07).add(flecks.mul(0.055))
      .mul(smoothstep(0.018, 0.12, float(slope))))).mul(float(backdrop)).toVar()
    If(exposure.greaterThan(0.001), () => {
      const y = float(p.y)
      const fold = sin(map.dot(vec2(7, -9)).add(y.mul(0.0016)).mul(Math.PI * 2)).toVar()
      const block = sin(map.dot(vec2(17, 11)).sub(y.mul(0.0033)).mul(Math.PI * 2)).toVar()
      const strike = map.dot(vec2(37, 29)).sub(y.mul(0.0045)).add(fold.mul(0.32))
        .add(slow.mul(0.65)).add(block.mul(0.15)).add(flecks.mul(0.18)).fract().toVar()
      const shear = map.dot(vec2(-23, 39)).add(y.mul(0.013)).sub(fold.mul(0.22))
        .add(block.mul(0.28)).add(flecks.mul(0.24)).fract().toVar()
      const edge = min(strike, float(1).sub(strike)).toVar()
      const cross = min(shear, float(1).sub(shear)).toVar()
      const pixel = float(footprint).mul(tile.mul(77).add(0.018)).toVar()
      const resolved = float(1).sub(smoothstep(0.10, 0.37, pixel))
      const split = smoothstep(-0.25, 0.49, slow.mul(0.63).add(block.mul(0.43))).toVar()
      const main = float(1).sub(smoothstep(0.013, pixel.mul(0.55).add(0.11), edge)).mul(split)
      const minor = float(1).sub(smoothstep(0.018, pixel.mul(0.59).add(0.065), cross))
        .mul(float(1).sub(smoothstep(0.13, 0.31, edge))).mul(smoothstep(-0.20, 0.47, flecks.sub(fold.mul(0.19))))
      const fracture = max(main, minor.mul(0.77)).mul(resolved)
      const wash = smoothstep(0.05, 0.16, strike).mul(float(1).sub(smoothstep(0.20, 0.43, strike)))
        .mul(split).mul(resolved).toVar()
      const ledge = smoothstep(0.11, 0.27, shear).mul(float(1).sub(smoothstep(0.50, 0.79, shear)))
        .mul(split).mul(resolved).toVar()
      const mottle = smoothstep(-0.59, 0.59, slow.mul(0.66).add(flecks.mul(0.48)).add(block.mul(0.28)))
      const crystals = rich ? float(grain).mul(inside).mul(float(1).sub(smoothstep(0.22, 0.76, float(footprint)))).mul(0.16)
        : float(0)
      const tone = mottle.mul(0.68).add(ledge.mul(0.23)).add(0.11).add(crystals).clamp(0, 1)
      const shadow = max(fracture, wash.mul(0.44)).toVar()
      const relief = ledge.mul(rich ? 0.53 : 0.38).sub(fracture.mul(rich ? 0.65 : 0.42))
        .sub(wash.mul(0.15)).mul(exposure).mul(float(1).sub(float(snowpack).mul(0.86)))
      out.assign(vec4(tone, shadow, relief, exposure))
    })
    return out
  })().toVar()
}

/** Dry meadow, granular moraine gravel and shadowed granite under windblown snow. */
export function sierraLandColour(
  p: GroundNode, normal: GroundNode, summit: GroundNode, stone: GroundNode, cavity: GroundNode,
  broad: GroundNode, mid: GroundNode, fine: GroundNode, snow: boolean,
): GroundNode {
  const y = float(p.y)
  const up = vec3(normal)
  const slope = float(1).sub(up.y).toVar()
  const hollow = float(cavity).max(0).toVar()
  const mottled = smoothstep(-0.48, 0.51, float(broad).mul(0.65).add(float(mid).mul(0.35)))
  const chips = smoothstep(-0.39, 0.48, float(mid).mul(0.38).add(float(fine).mul(0.73))).toVar()
  const meadow = mix(color(0x354527), color(0x6f7440), mottled)
    .mul(float(0.87).add(chips.mul(0.21)))
  const granite = mix(color(0x54595f), color(0xa5a7a4), stone.x)
    .mul(mix(vec3(1), vec3(0.34, 0.39, 0.48), stone.y))
  const alpine = smoothstep(float(summit).mul(0.43), float(summit).mul(0.69),
    y.add(float(broad).mul(36)))
  const rock = max(float(stone.w), alpine.mul(0.79)).toVar()
  const talus = smoothstep(0.055, 0.25, slope).mul(float(1).sub(smoothstep(0.30, 0.53, slope))).mul(chips)
  const scree = mix(color(0x776f61), granite, float(0.39).add(chips.mul(0.44)))
  const hillside = mix(mix(meadow, granite, rock), scree, talus.mul(0.58))
  // The glacial basin has a physical water surface at world y=0.
  const bank = float(1).sub(smoothstep(0.25, 2.45, y.add(float(mid).mul(1.9))))
  const wet = float(1).sub(smoothstep(-0.32, 0.90, y.add(float(mid).mul(0.48))))
  const gravel = mix(color(0x4c473d), color(0x929184), chips)
    .mul(mix(float(1), float(0.64), wet))
  const ground = mix(hillside, gravel, bank).toVar()
  if (!snow) return ground.mul(float(1).sub(hollow.mul(0.22)))
  const lee = up.x.mul(0.49).sub(up.z.mul(0.87)).mul(42)
  const drift = y.add(float(mid).mul(41)).add(float(broad).mul(75)).add(lee).add(hollow.mul(40))
  const snowLand = smoothstep(float(summit).mul(0.61), float(summit).mul(0.82), drift)
    .mul(smoothstep(0.42, 0.89, up.y.add(float(mid).mul(0.14))))
  const powder = mix(color(0xb1c3d0), color(0xe5e7e3), mottled)
  return mix(ground, powder, snowLand).mul(float(1).sub(hollow.mul(0.22)))
}
