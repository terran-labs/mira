import { Fn, If, color, float, hash, max, min, mix, mx_noise_float, sin, smoothstep, vec2, vec3, vec4 } from 'three/tsl'
import type { GroundNode } from './material'

// Adjacent reaches share their fault offset, giving the joint angular bends
// instead of parallel slots. The narrow core and broad stain filter separately.
function splitFace(across: GroundNode, along: GroundNode, pixel: GroundNode, salt: number) {
  const row = float(along).floor().div(8).fract().mul(8).toVar()
  const t = float(along).fract().toVar()
  const next = row.add(1).div(8).fract().mul(8)
  const offset = mix(hash(row.add(salt).toUint()), hash(next.add(salt).toUint()), t).mul(0.76)
  const shifted = float(across).add(offset).toVar()
  const strip = shifted.add(0.5).floor().div(8).fract().mul(8)
  const block = hash(strip.add(salt * 17).toUint()).toVar()
  const distance = shifted.add(0.5).fract().sub(0.5).abs()
  const spread = float(pixel).mul(0.43)
  const core = float(1).sub(smoothstep(0.022, spread.add(0.059), distance))
    .mul(float(0.063).div(max(0.063, float(pixel))))
  const stain = float(1).sub(smoothstep(0.036, block.mul(0.16).add(0.11).add(spread), distance))
  const resolved = float(1).sub(smoothstep(0.22, 0.48, pixel))
  return max(core.mul(0.86), stain.mul(0.70)).mul(resolved).mul(block.mul(0.62).add(0.38))
}

// The derivatives passed in measure metres per internal scene pixel. The
// joint filter projects those vectors across each fracture plane, in cycles.
export function sierraJointInputs(p: GroundNode, inverseTile: GroundNode, dx: GroundNode, dy: GroundNode): GroundNode {
  const tile = float(inverseTile)
  const a = vec3(tile.mul(32), 0.0032, tile.mul(16))
  const b = vec3(tile.mul(-16), 0.015, tile.mul(32))
  const width = (axis: GroundNode) => max(vec3(dx).dot(axis).abs(), vec3(dy).dot(axis).abs())
  return vec4(vec3(p).dot(a), vec3(p).dot(b), width(a), width(b)).toVar()
}

function weatheredStone(p: GroundNode, inside: GroundNode, joint: GroundNode, slow: GroundNode,
  flecks: GroundNode, grain: GroundNode, footprint: GroundNode,
  exposure: GroundNode, snowpack: GroundNode, rich: boolean): GroundNode {
  // Reuse the single mineral sample at a scale that survives across the lake.
  const readable = float(1).sub(smoothstep(0.22, 0.60, float(footprint).mul(0.075))).toVar()
  const mineral = float(0).toVar()
  If(readable.greaterThan(0.001), () => {
    mineral.assign(mx_noise_float(vec3(p).mul(vec3(0.075, 0.036, 0.075))
      .add(slow.mul(0.31))).mul(readable).mul(float(inside)))
  })
  const zone = slow.mul(0.71).add(mineral.mul(0.32)).toVar()
  const a = float(joint.x).add(slow.mul(0.35)).add(flecks.mul(0.14))
  const b = float(joint.y).add(slow.mul(0.23))
  const seam = float(0).toVar()
  const jointFoot = max(float(joint.z), float(joint.w).mul(0.76)).toVar()
  // A face shows one fracture family at a time. The shorter cross fractures
  // occupy separate pockets, separated from the main splits by clean granite.
  If(zone.greaterThan(-0.035), () => {
    seam.assign(splitFace(a, b, jointFoot, 13).mul(smoothstep(-0.035, 0.24, zone)))
  }).ElseIf(zone.lessThan(-0.12), () => {
    seam.assign(splitFace(b, a.mul(2), max(float(joint.w), float(joint.z).mul(1.52)), 57)
      .mul(smoothstep(0.12, 0.39, zone.negate())).mul(0.66))
  })
  const feldspar = smoothstep(0.10, 0.39, mineral.add(flecks.mul(0.24)))
  const darkGrain = smoothstep(0.19, 0.46, mineral.negate().add(slow.mul(0.29)))
  const slab = smoothstep(-0.44, 0.44, mineral.mul(0.82).add(slow.mul(0.52)).add(flecks.mul(0.19)))
  const speckles = float(grain).mul(float(inside)).mul(float(1).sub(smoothstep(0.22, 0.69, footprint)))
  const tone = slab.mul(0.51).add(0.35).add(feldspar.mul(0.15)).add(speckles.mul(rich ? 0.19 : 0.13))
    .sub(darkGrain.mul(0.19)).clamp(0, 1)
  const shadow = seam.mul(0.94).add(darkGrain.mul(0.32)).clamp(0, 1)
  const relief = seam.mul(rich ? -0.73 : -0.47).add(mineral.mul(rich ? 0.57 : 0.35))
    .mul(float(exposure)).mul(float(1).sub(float(snowpack).mul(0.86)))
  return vec4(tone, shadow, relief, exposure)
}

/**
 * One structural field for stone colour and bump relief. The horizontal phases
 * span an integer number of cycles per tile, including the oblique cross joints.
 * Feather the reused terrain noise at the point where its coordinates wrap.
 */
export function sierraStone(
  p: GroundNode, inverseTile: GroundNode, slope: GroundNode, backdrop: GroundNode, snowpack: GroundNode,
  broad: GroundNode, mid: GroundNode, grain: GroundNode, footprint: GroundNode, rich: boolean,
  granitic = false, joint?: GroundNode,
): GroundNode {
  return Fn(() => {
    const out = vec4(0.5, 0, 0, 0).toVar()
    // Evaluate scene derivatives before the exposure branch on both backends.
    const projected = granitic && joint ? vec4(joint).toVar() : null
    const sceneFootprint = projected ? float(footprint).toVar() : footprint
    const tile = float(inverseTile)
    const map = vec2(p.x, p.z).mul(tile).toVar()
    const seam = vec2(0.5).sub(map.add(0.5).fract().sub(0.5).abs())
    const inside = smoothstep(0, tile.mul(38), min(seam.x, seam.y))
    const slow = float(broad).mul(inside).toVar()
    const flecks = float(mid).mul(inside).toVar()
    const exposure = smoothstep(granitic ? 0.024 : 0.029, granitic ? 0.22 : 0.29, float(slope).add(slow.mul(0.07).add(flecks.mul(0.055))
      .mul(smoothstep(0.018, 0.12, float(slope))))).mul(float(backdrop)).toVar()
    If(exposure.greaterThan(0.001), () => {
      if (projected) {
        out.assign(weatheredStone(p, inside, projected, slow, flecks, grain, sceneFootprint, exposure, snowpack, rich))
        return
      }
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
      // Runoff stains follow vertical cracks over tens of metres. Stretch in
      // height only, so walls facing different bearings have the same grain.
      const runoff = mx_noise_float(vec3(p).mul(vec3(0.071, 0.009, 0.071))
        .add(slow.mul(0.81))).mul(inside).toVar()
      const rib = smoothstep(-0.33, 0.33, runoff.add(flecks.mul(0.27))).toVar()
      const stain = float(1).sub(smoothstep(0.009, 0.08, runoff.add(flecks.mul(0.09)).abs()))
        .mul(smoothstep(0.18, 0.55, slope)).mul(resolved)
      const tone = mottle.mul(0.39).add(ledge.mul(0.21)).add(rib.mul(0.42)).add(0.035).add(crystals).clamp(0, 1)
      const shadow = max(max(fracture, wash.mul(0.56)), stain.mul(0.74)).toVar()
      const relief = ledge.mul(rich ? 0.53 : 0.38).sub(fracture.mul(rich ? 0.65 : 0.42))
        .sub(wash.mul(0.15)).mul(exposure).mul(float(1).sub(float(snowpack).mul(0.86)))
      out.assign(vec4(tone, shadow, relief, exposure))
    })
    return out
  })().toVar()
}

export function sierraShelfSnow(p: GroundNode, normal: GroundNode, summit: GroundNode, line: GroundNode,
  broad: GroundNode, mid: GroundNode, cavity: GroundNode): GroundNode {
  const up = vec3(normal)
  const lee = up.x.mul(0.49).sub(up.z.mul(0.87))
  const drift = float(p.y).sub(line).div(summit).add(lee.mul(0.035))
    .add(float(cavity).max(0).mul(0.055)).add(float(broad).mul(0.074)).add(float(mid).mul(0.035))
  return smoothstep(-0.036, 0.041, drift).mul(smoothstep(0.58, 0.88, up.y))
}

/** Dry meadow, granular moraine gravel and shadowed granite under windblown snow. */
export function sierraLandColour(
  p: GroundNode, normal: GroundNode, summit: GroundNode, stone: GroundNode, cavity: GroundNode,
  broad: GroundNode, mid: GroundNode, fine: GroundNode, footprint: GroundNode, snowLine: GroundNode | null,
  granitic = false, shelfSnow?: GroundNode, sunward?: GroundNode, closeGrain?: GroundNode,
): GroundNode {
  const y = float(p.y)
  const up = vec3(normal)
  const slope = float(1).sub(up.y).toVar()
  const hollow = float(cavity).max(0).toVar()
  const mottled = smoothstep(-0.48, 0.51, float(broad).mul(0.65).add(float(mid).mul(0.35)))
  const chips = smoothstep(-0.39, 0.48, float(mid).mul(0.38).add(float(fine).mul(0.73))).toVar()
  const grit = float(0).toVar()
  if (!granitic) {
    const near = float(1).sub(smoothstep(0.035, 0.21, footprint)).toVar()
    If(near.greaterThan(0.001), () => { grit.assign(mx_noise_float(vec3(p).mul(5.7)).mul(near)) })
  }
  const duff = granitic
    ? float(fine).mul(float(1).sub(smoothstep(0.28, 0.67, float(footprint).mul(0.7)))).mul(0.14)
      .add(float(closeGrain ?? 0).mul(0.79)).toVar()
    : float(0)
  // Keep the rough ground tone centred through the resolution fade. Strong
  // sigmoid cutoffs give filtered noise large, flat patches of exposed duff.
  const pale = duff.max(0).min(0.42)
  const dark = duff.negate().max(0).min(0.42)
  const meadow = granitic
    ? mix(mix(color(0x50573e), color(0x5a6048), mottled), color(0x777363), pale.mul(0.67))
      .mul(float(1).sub(dark.mul(0.34)))
    : mix(color(0x273d1e), color(0x838347), mottled).mul(float(0.79).add(chips.mul(0.39)).add(grit.mul(0.57)))
  const granite = mix(color(granitic ? 0x73695d : 0x464a50), color(granitic ? 0xd9c9ae : 0xcabfae), stone.x)
    .mul(mix(vec3(1), granitic ? vec3(0.31, 0.34, 0.37) : vec3(0.21, 0.26, 0.32), stone.y))
  const dryGranite = granitic && sunward
    ? granite.mul(mix(vec3(1), vec3(1.16, 1.05, 0.88), sunward))
    : granite
  const alpine = smoothstep(float(summit).mul(0.43), float(summit).mul(0.69),
    y.add(float(broad).mul(36)))
  const rock = max(float(stone.w), alpine.mul(0.79)).toVar()
  const talus = smoothstep(0.055, 0.25, slope).mul(float(1).sub(smoothstep(0.30, 0.53, slope)))
    .mul(granitic ? max(float(0.46), hollow.mul(0.68)) : chips)
  const scree = mix(color(0x776f61), dryGranite, granitic ? float(0.48) : float(0.39).add(chips.mul(0.44)))
  const hillside = mix(mix(meadow, dryGranite, rock), scree, talus.mul(0.58))
  // The glacial basin has a physical water surface at world y=0.
  const bank = float(1).sub(granitic ? smoothstep(0.08, 2.75, y.add(float(mid).mul(0.53)))
    : smoothstep(0.25, 2.45, y.add(float(mid).mul(1.9))))
  const wet = float(1).sub(smoothstep(-0.32, 0.90, y.add(float(mid).mul(granitic ? 0.17 : 0.48))))
  const gravel = granitic
    ? mix(color(0x77746b), color(0x969286), pale.mul(0.77)).mul(float(1).sub(dark.mul(0.47)))
      .mul(mix(float(1), float(0.79), wet))
    : mix(color(0x534c40), color(0xa59b87), chips)
      .mul(mix(float(1), float(0.64), wet)).mul(grit.mul(0.85).add(1))
  const ground = mix(hillside, gravel, bank).toVar()
  if (snowLine === null) return ground.mul(float(1).sub(hollow.mul(0.22)))
  if (granitic && shelfSnow) {
    const snow = mix(color(0xbfc4c7), color(0xf6f3e9), mottled)
    return mix(ground, snow, shelfSnow).mul(float(1).sub(hollow.mul(0.22)))
  }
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
