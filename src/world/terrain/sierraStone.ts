import { Fn, If, color, float, max, min, mix, mx_noise_float, sin, smoothstep, vec2, vec3, vec4 } from 'three/tsl'
import type { GroundNode } from './material'

/**
 * One structural field for stone colour and bump relief. The horizontal phases
 * span an integer number of cycles per tile, including the oblique cross joints.
 * Feather the reused terrain noise at the point where its coordinates wrap.
 */
export function sierraStone(
  p: GroundNode, inverseTile: GroundNode, slope: GroundNode, backdrop: GroundNode, snowpack: GroundNode,
  broad: GroundNode, mid: GroundNode, grain: GroundNode, footprint: GroundNode, rich: boolean, granitic = false,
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
      const strike = map.dot(granitic ? vec2(30, 18) : vec2(37, 29)).sub(y.mul(0.0045)).add(fold.mul(0.32))
        .add(slow.mul(0.65)).add(block.mul(0.15)).add(flecks.mul(0.18)).fract().toVar()
      const shear = map.dot(granitic ? vec2(-18, 30) : vec2(-23, 39)).add(y.mul(granitic ? 0.019 : 0.013)).sub(fold.mul(0.22))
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
      // Runoff stains follow vertical cracks over tens of metres. Stretch in
      // height only, so walls facing different bearings have the same grain.
      const runoff = mx_noise_float(vec3(p).mul(granitic ? vec3(0.046, 0.010, 0.046) : vec3(0.071, 0.009, 0.071))
        .add(slow.mul(0.81))).mul(inside).toVar()
      const rib = smoothstep(-0.33, 0.33, runoff.add(flecks.mul(0.27))).toVar()
      const stain = float(1).sub(smoothstep(0.009, 0.08, runoff.add(flecks.mul(0.09)).abs()))
        .mul(smoothstep(0.18, 0.55, slope)).mul(resolved)
      // Carry a broad wedge of ledge colour after the narrow relief fades.
      // It uses the same strike and does not reach the height/normal channel.
      const ledgeColour = granitic ? max(ledge, smoothstep(0.035, 0.24, shear)
        .mul(float(1).sub(smoothstep(0.57, 0.93, shear))).mul(split)
        .mul(float(1).sub(resolved)).mul(float(1).sub(smoothstep(0.31, 0.68, pixel)))) : ledge
      const tone = mottle.mul(granitic ? 0.58 : 0.39).add(ledgeColour.mul(0.21)).add(rib.mul(granitic ? 0.23 : 0.42)).add(0.035).add(crystals).clamp(0, 1)
      const shadow = max(max(fracture, wash.mul(0.56)), stain.mul(0.74)).toVar()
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
  broad: GroundNode, mid: GroundNode, fine: GroundNode, footprint: GroundNode, snowLine: GroundNode | null, granitic = false,
): GroundNode {
  const y = float(p.y)
  const up = vec3(normal)
  const slope = float(1).sub(up.y).toVar()
  const hollow = float(cavity).max(0).toVar()
  const mottled = smoothstep(-0.48, 0.51, float(broad).mul(0.65).add(float(mid).mul(0.35)))
  const chips = smoothstep(-0.39, 0.48, float(mid).mul(0.38).add(float(fine).mul(0.73))).toVar()
  // Match duff/gravel filtering to the scene pixel footprint. The larger
  // grains fade as a pixel covers roughly half of one noise cell.
  const gritScale = granitic ? 2.7 : 5.7
  const near = float(1).sub(granitic
    ? smoothstep(0.20, 0.50, float(footprint).mul(gritScale))
    : smoothstep(0.035, 0.21, footprint)).toVar()
  const grit = float(0).toVar()
  If(near.greaterThan(0.001), () => {
    grit.assign(mx_noise_float(vec3(p).mul(gritScale)).mul(near))
  })
  const meadow = mix(color(0x273d1e), color(0x838347), mottled)
    .mul(float(0.79).add(chips.mul(0.39)).add(grit.mul(0.57)))
  const granite = mix(color(granitic ? 0x525555 : 0x464a50), color(granitic ? 0xb8b4a8 : 0xcabfae), stone.x)
    .mul(mix(vec3(1), vec3(0.21, 0.26, 0.32), stone.y))
  const alpine = smoothstep(float(summit).mul(0.43), float(summit).mul(0.69),
    y.add(float(broad).mul(36)))
  const rock = max(float(stone.w), alpine.mul(0.79)).toVar()
  const talus = smoothstep(0.055, 0.25, slope).mul(float(1).sub(smoothstep(0.30, 0.53, slope)))
    .mul(granitic ? max(chips, hollow.mul(0.85)) : chips)
  const scree = mix(color(0x776f61), granite, float(0.39).add(chips.mul(0.44)))
  const hillside = mix(mix(meadow, granite, rock), scree, talus.mul(0.58))
  // The glacial basin has a physical water surface at world y=0.
  const bank = float(1).sub(smoothstep(0.25, 2.45, y.add(float(mid).mul(1.9))))
  const wet = float(1).sub(smoothstep(-0.32, 0.90, y.add(float(mid).mul(0.48))))
  const gravel = mix(color(0x534c40), color(0xa59b87), chips)
    .mul(mix(float(1), float(0.64), wet)).mul(grit.mul(0.85).add(1))
  const ground = mix(hillside, gravel, bank).toVar()
  if (snowLine === null) return ground.mul(float(1).sub(hollow.mul(0.22)))
  // The same snow line as the landscape settings. Flurries rest on ledges
  // below the line, leaving windward ribs and sheer walls exposed.
  const lee = up.x.mul(0.49).sub(up.z.mul(0.87))
  const drift = y.sub(snowLine).div(summit).add(lee.mul(0.075)).add(hollow.mul(0.13))
    .add(float(broad).mul(0.15)).add(float(mid).mul(0.072)).add(float(fine).mul(0.012))
  const shelf = up.y.add(float(mid).mul(granitic ? 0.11 : 0.19)).add(lee.mul(0.09)).sub(stone.y.mul(0.14))
  const snowLand = smoothstep(-0.088, 0.028, drift).mul(smoothstep(0.32, 0.69, shelf))
  const powder = mix(color(0xb9cfdf), color(0xfffdf4), mottled)
  return mix(ground, powder, snowLand).mul(float(1).sub(hollow.mul(0.22)))
}
