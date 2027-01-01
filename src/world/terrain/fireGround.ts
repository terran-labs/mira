import { float, max, mix, sin, smoothstep, vec3 } from 'three/tsl'
import type { GroundNode } from './material'
import { fireGroundChoice } from './fireGroundStudy'
import { fireGroundLooks } from './pbrTerrainPackRegistry'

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
export function fireGround(slope: GroundNode, normal: GroundNode, hollow: GroundNode, fold: GroundNode,
  big: GroundNode, mid: GroundNode, fine: GroundNode, grit: GroundNode, foot: GroundNode) {
  const ash = fireGroundChoice === 'c'
  const rope = fireGroundChoice === 'b'
  const look = fireGroundLooks[fireGroundChoice]
  const swept = big.mul(.64).add(mid.mul(.53)).sub(hollow.mul(.83)).toVar()
  const lip = slope.add(fold.max(0).mul(ash ? .078 : .13)).add(fine.mul(.012))
  const broken = ash
    ? smoothstep(.14, .255, lip.add(swept.mul(.05)))
    : smoothstep(.037, .218, lip.add(swept.mul(.29)).add(rope ? .058 : .097))
  // The ash ripples run along the close tile's second axis. The exposed
  // side catches the wind, the lee stays smooth. Lose them before aliasing.
  const windward = normal.x.mul(-.54).sub(normal.z.mul(.84))
  const coverDetail = ash
    ? smoothstep(-.42, .28, swept.add(windward.mul(1.3))).mul(smoothstep(.055, .135, foot).oneMinus()).mul(.62).add(.38)
    : smoothstep(-.24, .28, mid.sub(big.mul(.41))).mul(.57).add(.43)
  const tone = swept.mul(.28).add(mid.mul(.16)).add(1).clamp(.72, 1.2).toVar()
  const base = mix(vec3(...look.colour[3]), vec3(...look.colour[1]), broken)
  const surface = fine.mul(.29).add(grit.mul(.52)).add(1).clamp(.56, 1.45)
  const colour = base.mul(surface).mul(tone)
  const polish = ash ? .78 : rope ? .48 : .39
  const rough = mix(float(polish), float(ash ? .59 : rope ? .51 : .29), broken)
  return {
    look, colour, tone,
    roughness: max(float(.26), rough.add(grit.mul(.19)).add(fine.mul(.06))),
    flow: { ash, glass: fireGroundChoice === 'a', broken: broken.toVar(), coverDetail: coverDetail.toVar(), incline: rope ? .56 : 0,
      polish, grainRough: ash ? .72 : rope ? .543 : .459, grit, foot },
  }
}

/** The pack stores normal XY and roughness, so reconstructing Z after
 * filtering would give a unit vector even when all the detail is gone.
 * Fit the loss in mean squared XY at successive mips of the source maps.
 * GGX uses alpha = roughness². Add slope variance to alpha². */
export function fireFlowRelief(at: GroundNode, distance: GroundNode, fields: GroundNode, foot: GroundNode,
  lean: GroundNode, rough: GroundNode, up: GroundNode) {
  const glass = fireGroundChoice === 'a'
  const sand = fireGroundChoice === 'c'
  const away = smoothstep(8, 65, distance).toVar()
  if (glass) {
    // Two horizontal cuts bend around the same outcrop. Prefer the cut
    // across the grade so its glint runs downhill. Using height as phase
    // would trace contours. The land gates the exposed length and width.
    const bend = sin(at.x.mul(.075).sub(at.z.mul(.088)).add(fields.x.mul(2.1))).toVar()
    const turn = smoothstep(-.09, .09, up.x.mul(up.x).sub(up.z.mul(up.z))).toVar()
    const warp = fields.x.mul(2.25).add(fields.y.mul(.79)).add(bend.mul(1.45)).toVar()
    const ax = sin(at.x.mul(.336).add(at.z.mul(.065)).add(warp)).toVar()
    const az = sin(at.z.mul(.242).sub(at.x.mul(.05)).sub(warp)).toVar()
    const flank = mix(ax, az, turn).toVar()
    const exposure = smoothstep(-.3, .52, fields.y.add(fields.x.add(fields.z).mul(.51))).toVar()
    const crest = smoothstep(.13, .94, flank.add(fields.y.mul(.46))).mul(exposure).toVar()
    const pressure = vec3(ax.mul(.51).mul(turn.oneMinus()).sub(bend.mul(.17)),
      flank.mul(.15), az.mul(.51).mul(turn).add(bend.mul(.13)))
    const tilted = lean.add(pressure.mul(exposure.mul(.36).add(.38)).mul(away))
    // The first few centimetres of a footprint still resolve the
    // ripples. Adding the full variance here dulls even a clean break.
    const unresolved = smoothstep(.034, .23, foot).toVar()
    const shoulders = smoothstep(.25, .74, crest.add(fields.z.mul(.58))).toVar()
    const broken = smoothstep(.15, .47, rough).toVar()
    const lost = unresolved.mul(.123).add(away.mul(.18))
      .mul(broken.mul(.52).add(.81).sub(shoulders.mul(.38)))
    const alpha = rough.clamp(.10, .96).pow2()
    return { tilted, rough: alpha.mul(alpha).add(lost).sqrt().sqrt().min(.96) }
  }
  const grain = foot.div(foot.add(glass ? .49 : .12))
  const variance = grain.mul(glass ? .046 : sand ? .042 : .053)
  // A pressure front bends around the high land. A slower crossing
  // swell breaks its back into tongues. Neither uses a tile boundary.
  const front = at.dot(vec3(.32, .41, .49)).add(fields.x.mul(6)).add(fields.y.mul(2.15))
  const swell = sin(at.dot(vec3(-.179, .065, .141)).add(fields.x.mul(2.8))).toVar()
  const curl = front.add(swell.mul(3.7)).toVar()
  const lip = sin(curl).mul(.69).add(sin(curl.mul(2.43).add(fields.y.mul(3.2))).mul(.31)).toVar()
  const broken = fields.y.mul(.65).add(fields.z.mul(.36)).add(.64).clamp(.12, 1)
  const rise = lip.mul(broken).toVar()
  const pressure = vec3(.52, .48, .74).mul(rise).add(vec3(-.29, .13, .21).mul(swell))
  const tilted = lean.add(pressure.mul(away).mul(sand ? .26 : .72))
  // Include the unresolved scatter between adjacent lobes. Only narrow
  // forward shoulders remain smooth enough to show an unbroken glint.
  const lipPolish = smoothstep(.05, .59, rise).toVar()
  const scatter = lipPolish.mul(-.142).add(.176).mul(away)
  const slopeLoss = variance.mul(glass ? 3.8 : 2.6).mul(glass ? float(1) : away)
  const lost = slopeLoss.mul(lipPolish.mul(.69).mul(away).oneMinus()).add(scatter)
  const alpha = rough.clamp(.16, .96).pow2()
  return { tilted, rough: alpha.mul(alpha).add(lost).sqrt().sqrt().min(.96) }
}
