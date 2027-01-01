import { cos, float, max, mix, sin, smoothstep, vec2, vec3 } from 'three/tsl'
import type { GroundNode } from './material'
import { fireGroundLook } from './pbrTerrainPackRegistry'

/** The old basalt kerb and its luminous inlay stay exposed. Only the
 * travelled centre carries a layer of compacted ash over the glass. */
export function compactFireAsh(colour: GroundNode, rough: GroundNode, pattern: GroundNode, rut: GroundNode, grit: GroundNode) {
  const inside = pattern.z.mul(pattern.w.oneMinus()).toVar()
  const ash = pattern.x.mul(.27).add(.91).add(grit.mul(.46)).sub(rut.mul(.31)).mul(.035)
  return {
    colour: mix(vec3(colour), vec3(ash), inside),
    roughness: mix(float(rough), rut.mul(-.08).add(.9), inside),
  }
}

/**
 * The terrain carries the extent of a flow, well beyond the metre scale
 * marks in the maps. Sheltered hollows collect fines and exposed lips
 * break first. The same body is visible while loading and on a phone
 * without a spare binding. All inputs already belong to the ground.
 */
export function fireGround(slope: GroundNode, hollow: GroundNode, fold: GroundNode,
  big: GroundNode, mid: GroundNode, fine: GroundNode, grit: GroundNode, foot: GroundNode, deposit: GroundNode) {
  const swept = big.mul(.64).add(mid.mul(.53)).sub(hollow.mul(.83)).toVar()
  const lip = slope.add(fold.max(0).mul(.13)).add(fine.mul(.012))
  const broken = smoothstep(.037, .218, lip.add(swept.mul(.29)).add(.097))
  const coverDetail = smoothstep(-.24, .28, mid.sub(big.mul(.41))).mul(.57).add(.43)
  const tone = swept.mul(.28).add(mid.mul(.16)).add(1).clamp(.72, 1.2).toVar()
  const base = mix(vec3(...fireGroundLook.colour[3]), vec3(...fireGroundLook.colour[1]), broken)
  const surface = fine.mul(.29).add(grit.mul(.52)).add(1).clamp(.56, 1.45)
  // First fill the low seams. Grit breaks a thin strip of exposed glass,
  // and the raised edge throws a contact shadow into the loose crumbs.
  // Keep every root (deposit >= .55) on solid earth on either backend.
  const notch = grit.mul(.93).sub(fine.mul(.53)).add(hollow.mul(.42)).clamp(-.6, .6)
  const bank = deposit.clamp(0, 1).toVar()
  const cut = bank.sub(bank.mul(float(.55).sub(bank).max(0)).mul(notch).mul(3))
  const soil = smoothstep(.19, .549, cut).toVar()
  const shadow = soil.mul(soil.oneMinus()).mul(-1.26).add(1).toVar()
  const earth = vec3(...fireGroundLook.colour[2]).mul(surface).mul(mid.mul(.34).add(1))
  const colour = mix(base.mul(surface), earth, soil).mul(tone).mul(shadow)
  const polish = .32
  const rough = mix(float(polish), float(.29), broken)
  return {
    colour, tone: tone.mul(shadow),
    roughness: mix(max(float(.26), rough.add(grit.mul(.19)).add(fine.mul(.06))), float(.87), soil),
    flow: { soil, fold, broken: broken.toVar(), coverDetail: coverDetail.toVar(), polish, grainRough: .32, foot },
  }
}

/** The pack stores normal XY and roughness, so reconstructing Z after
 * filtering would give a unit vector even when all the detail is gone.
 * Fit the loss in mean squared XY at successive mips of the source maps.
 * GGX uses alpha = roughness². Add slope variance to alpha². */
export function fireFlowRelief(at: GroundNode, distance: GroundNode, fields: GroundNode, foot: GroundNode,
  lean: GroundNode, rough: GroundNode) {
  const away = smoothstep(8, 65, distance).toVar()
  const grain = foot.div(foot.add(.49))
  const variance = grain.mul(.046)
  // A pressure front bends around the high land. A slower crossing
  // swell breaks its back into tongues. Neither uses a tile boundary.
  const front = at.dot(vec3(.32, .41, .49)).add(fields.x.mul(6)).add(fields.y.mul(2.15))
  const swell = sin(at.dot(vec3(-.179, .065, .141)).add(fields.x.mul(2.8))).toVar()
  const curl = front.add(swell.mul(3.7)).toVar()
  const lip = sin(curl).mul(.69).add(sin(curl.mul(2.43).add(fields.y.mul(3.2))).mul(.31)).toVar()
  const broken = fields.y.mul(.65).add(fields.z.mul(.36)).add(.64).clamp(.12, 1).toVar()
  const rise = lip.mul(broken).toVar()
  const pressure = vec3(.52, .48, .74).mul(rise).add(vec3(-.29, .13, .21).mul(swell))
  // Leave gaps in the pressure ridges where the two currents diverge.
  // Preserve the broad swell and soften the narrow, polished shoulders.
  const run = smoothstep(-.49, -.13, fields.x.add(fields.y.mul(.51)).add(swell.mul(.26))).toVar()
  // The exposed floor of a fracture is shallow. Its sides steepen at
  // the lip. Apply the same profile to the inward normals in the pack
  // and at the wheel, before the long pressure fronts turn the rock.
  const face = lean.mul(lean.dot(lean).mul(10).min(1.04).add(.59))
  const tilted = face.add(pressure.mul(away).mul(.51).mul(run))
  // The sine tilts the normal furthest on the shoulder. Its upward
  // zero crossing marks the crest, where the cosine peaks. The smaller
  // folds can tilt the shoulder without polishing the whole slope.
  const crown = smoothstep(.8, 1, cos(curl)).mul(broken).mul(run.mul(.93)).toVar()
  // Only short stretches of a distant crown face the sun together.
  // Bend the intervals with the same swell and grain that turn the rock.
  const far = smoothstep(18, 65, distance).toVar()
  const facet = at.xz.mul(1 / 6.4).add(vec2(swell, fields.y).mul(.18)).fract().sub(.5).toVar()
  const exposed = smoothstep(.04, .13, facet.dot(facet)).oneMinus()
  const lipPolish = crown.mul(mix(float(1), exposed.mul(.92), far)).toVar()
  const scatter = lipPolish.mul(-.142).add(.176).mul(away)
  const slopeLoss = variance.mul(3.8)
  const lost = slopeLoss.mul(lipPolish.mul(.69).mul(away).oneMinus()).add(scatter)
  const alpha = rough.clamp(.16, .96).pow2()
  return { tilted, rough: alpha.mul(alpha).add(lost).sqrt().sqrt().min(.96), flash: far.mul(lipPolish.mul(2).min(1)) }
}
