import { If, color, float, max, min, mix, mx_noise_float, pow, sin, smoothstep, uniform, vec2, vec3 } from 'three/tsl'
import { Vector4 } from 'three/webgpu'
import type { GroundNode } from './material'
import {
  MARS_BASALT_ROUGHNESS, MARS_BEDS, MARS_COLORS, MARS_CROSS, MARS_DUST_ROUGHNESS, MARS_FINE_AMP,
  MARS_FINE_FREQ, MARS_FINE_REACH, MARS_MEGA_AMP, MARS_MEGA_FREQ, MARS_MEGA_REACH,
  MARS_ROUGHNESS_MAX, MARS_ROUGHNESS_MIN, MARS_SAND_ROUGHNESS, MARS_WIND,
} from './marsRegolith'

interface BedInputs {
  p: GroundNode
  pN: GroundNode
  big: GroundNode
  mid: GroundNode
  fine: GroundNode
  ms: GroundNode
  worldFoot: GroundNode
  resolved: (frequency: number) => GroundNode
  jointedMesh?: boolean
}

// Match the ground shader's constant and varying widths.
function hermite(x: GroundNode, lo: number, scale: GroundNode): GroundNode {
  if (typeof scale === 'number') return smoothstep(lo, lo + 1 / scale, x)
  return smoothstep(0, 1, x.sub(lo).mul(scale))
}

function invHermite(x: GroundNode, lo: number, scale: GroundNode): GroundNode {
  return float(1).sub(hermite(x, lo, scale))
}

export function marsBasalt(p: GroundNode, big: GroundNode, mid: GroundNode, wallMask: GroundNode, curRock: GroundNode) {
  const basaltBand = hermite(sin(p.y.mul(0.20).add(big.mul(4.2)).add(mid.mul(1.35))), -0.12, 1 / 0.62)
  const basaltOutcrop = wallMask.mul(basaltBand.mul(0.68).add(curRock.mul(0.48)).add(0.20)).clamp(0, 1)
  return basaltOutcrop
}

/** Smooth C-infinity asymmetric bed profile: resistant ledge nose above a sharp undercut parting.
 * Avoids fract() derivative jumps that caused bright aliasing dashes on steep overhang bevels. */
function smoothBedRelief(phase: GroundNode): GroundNode {
  const a = phase.mul(Math.PI * 2)
  const s1 = sin(a)
  const s2 = sin(a.mul(2).sub(0.85))
  const wave = sin(phase.mul(Math.PI))
  const trough = float(1).sub(wave.mul(wave))
  return s1.mul(0.32).add(s2.mul(0.14)).sub(trough.mul(trough).mul(0.42))
}

/** Bed-offset conjugate vertical fracture network cutting across sedimentary sandstone and ironstone walls. */
function conjugateJointMask(pN: GroundNode, bedId: GroundNode, mid: GroundNode, fine: GroundNode,
  worldFoot: GroundNode, relief?: { depth: GroundNode; slab: GroundNode }): GroundNode {
  const warpJ = mid.mul(0.72).add(fine.mul(0.42)).toVar()
  const groove = (axis: GroundNode, warp: number, shift: number, radius: number, feather: GroundNode) => {
    const phase = axis.add(warpJ.mul(warp))
    const across = sin(phase.add(bedId.mul(shift))).abs()
    const mask = float(1).sub(smoothstep(float(radius), float(radius).add(feather), across))
    if (!relief) return mask
    // Measure before the joint jumps between beds. On a cliff, follow the
    // straight axis across both shoulders so little bends in a long crack
    // cannot switch its depth on and off. Fallen beds expose a narrow core.
    const fade = (coordinate: GroundNode, width: GroundNode) => {
      const step = vec2(coordinate.dFdx(), coordinate.dFdy()).length()
      return float(1).sub(smoothstep(width.div(3), width.div(1.5), step))
    }
    const cliff = fade(axis, feather.add(2 * radius)).mul(relief.depth)
    const stone = fade(phase, float(2 * radius)).mul(relief.depth)
    return mask.mul(mix(cliff, stone, relief.slab))
  }
  const jW = max(float(0.095), worldFoot.mul(0.85)).toVar()
  const j1 = groove(pN.x.mul(1.05).add(pN.z.mul(0.62)), 2.3, 1.73, 0.018, jW)
  const j2 = groove(pN.x.mul(-0.54).add(pN.z.mul(0.96)), -2, 2.41, 0.018, jW)
  // Secondary tighter vertical cleavage on exposed resistant faces.
  const jW2 = max(float(0.11), worldFoot.mul(1.2)).toVar()
  const j3 = groove(pN.x.mul(2.15).sub(pN.z.mul(1.45)), 3.1, 3.17, 0.015, jW2)
  return max(max(j1, j2.mul(0.72)), j3.mul(0.48))
}

// The travelling sand has been pressed into the bank. Leave the central
// ejecta and the outer crest exposed. The two tyre pairs follow shallow
// arcs across the racing line and disappear into the dust intermittently.
const noBowl = new Vector4(0, 0, 0, 1)
const bowl = uniform(noBowl).onObjectUpdate(({ material }) => material?.userData.riftBowl ?? noBowl)

function bankDistance(p: GroundNode) {
  const d = p.xz.sub(bowl.xy)
  return d.sub(d.div(bowl.w).add(0.5).floor().mul(bowl.w)).length().toVar()
}

function packedSand(r: GroundNode) {
  return smoothstep(30, 50, r).mul(float(1).sub(smoothstep(bowl.z.sub(9), bowl.z, r)))
}

/** The height is always the terrain's world Y, including on detached outliers. */
export function marsWallColour(out: GroundNode, wall: GroundNode, camDist: GroundNode,
  { p, pN, big, mid, fine, ms, worldFoot, resolved, jointedMesh = false }: BedInputs) {
  If(wall.greaterThan(0.01), () => {
    const bedCoordM = p.y.mul(MARS_BEDS.perMetre).add(big.mul(MARS_BEDS.big)).add(mid.mul(MARS_BEDS.mid)).toVar()
    const unevenBed = bedCoordM.add(sin(bedCoordM.mul(MARS_BEDS.uneven.k).add(MARS_BEDS.uneven.p)).mul(MARS_BEDS.uneven.a)).toVar()
    const bedFrac = unevenBed.fract().toVar()
    const bedEdge = min(bedFrac, float(1).sub(bedFrac)).toVar()
    // Uneven alternating bands of deep oxidized hematite ironstone, warm ochre mudstone, and dusty shelves.
    const hemBand = hermite(sin(unevenBed.mul(2.15).add(0.6)), 0.10, 1 / 0.58)
    const dustLedge = hermite(sin(unevenBed.mul(1.18).add(2.1)), 0.18, 1 / 0.52)
    const stratCol = mix(out, color(MARS_COLORS.hematiteBed), hemBand.mul(0.54)).toVar()
    stratCol.assign(mix(stratCol, color(MARS_COLORS.dustMantle), dustLedge.mul(0.36)))
    // Thin sedimentary cross-laminations (~15-30 cm sub-beds) break up broad painted bands up close.
    const subBedRes = resolved(2.1).mul(invHermite(camDist, 28, 1 / 52)).toVar()
    If(subBedRes.greaterThan(0.002), () => {
      const lam = sin(unevenBed.mul(18.85).add(mid.mul(2.8)).add(fine.mul(1.4)))
      const darkLam = smoothstep(0.35, 0.92, lam.negate()).mul(subBedRes)
      const lightLam = smoothstep(0.45, 0.95, lam).mul(subBedRes)
      stratCol.mulAssign(float(1).sub(darkLam.mul(0.16)).add(lightLam.mul(0.08)))
    })
    // Smoothly anti-aliased pale sandstone / evaporite beds (never 1-pixel stippled lines).
    const shelfRes = resolved(0.45).mul(invHermite(camDist, 90, 1 / 170)).toVar()
    If(shelfRes.greaterThan(0.002), () => {
      const shelfWidth = max(float(0.10), worldFoot.mul(0.35)).toVar()
      const paleBand = hermite(sin(unevenBed.mul(3.14159).add(0.9)), 0.55, 1 / 0.38).mul(invHermite(bedEdge, 0.04, float(1).div(shelfWidth)))
      const shelfMask = paleBand.mul(shelfRes).mul(hermite(mid, -0.15, 1 / 0.6))
      stratCol.assign(mix(stratCol, color(MARS_COLORS.sulfateVein), shelfMask.mul(0.26)))
    })
    // Crisp undercut bed-parting shadow beneath resistant ledges, smoothly widened by worldFoot.
    const partRes = resolved(0.48).mul(invHermite(camDist, 75, 1 / 165)).toVar()
    If(partRes.greaterThan(0.002), () => {
      const partW = (jointedMesh ? max(float(0.11), worldFoot.mul(0.76)) : max(float(0.07), worldFoot.mul(0.30))).toVar()
      const parting = float(1).sub(smoothstep(float(0.015), float(0.015).add(partW), bedEdge)).mul(partRes)
      stratCol.mulAssign(float(1).sub(parting.mul(0.38)))
    })
    // Fractured dark charcoal-basalt caprock & mineral variation on hard beds.
    const darkBasalt = mix(color(MARS_COLORS.charcoalBasalt), color(MARS_COLORS.basaltSand), fine.mul(0.3).add(0.45).clamp(0, 1))
    stratCol.assign(mix(stratCol, darkBasalt, ms.w.mul(0.64)))
    // Universal near-vertical conjugate joint cracks across all sandstone and basalt beds,
    // offset at each bed parting so fractures break the wall into individual masonry blocks.
    const jointRes = resolved(0.92).mul(invHermite(camDist, 42, 1 / 78)).toVar()
    If(jointRes.greaterThan(0.002), () => {
      const hardBed = hermite(sin(unevenBed.mul(2.15).add(0.6)), -0.35, 1 / 0.95).mul(0.65).add(0.35)
      const jointMask = conjugateJointMask(pN, unevenBed.floor(), mid, fine, worldFoot)
        .mul(jointRes).mul(hardBed).mul(ms.w.mul(0.45).add(0.55))
      stratCol.mulAssign(float(1).sub(jointMask.mul(0.34)))
    })
    // Close-up sandstone mineral speckle, dust-filled pits, and chipped rock grain (< 36 m).
    const gritRes = resolved(3.4).mul(invHermite(camDist, 14, 1 / 24)).toVar()
    If(gritRes.greaterThan(0.002), () => {
      const speckle = mx_noise_float(pN.mul(vec3(3.4, 6.8, 3.4)).add(11.3))
      const microPit = smoothstep(0.28, 0.78, speckle.negate()).mul(gritRes)
      const dustFleck = smoothstep(0.32, 0.80, speckle).mul(gritRes)
      stratCol.mulAssign(float(1).sub(microPit.mul(0.18)).add(dustFleck.mul(0.09)))
    })
    out.assign(mix(out, stratCol, wall.clamp(0, 1)))
  })
  if (!jointedMesh) If(bowl.z.greaterThan(0), () => {
    const r = bankDistance(p)
    If(r.lessThan(bowl.z), () => {
      const drift = big.mul(2.1).add(mid.mul(0.15))
      const line = r.sub(bowl.z).add(24).add(drift).toVar()
      const worn = invHermite(line.abs(), 2, 1 / 9)
      const grit = big.mul(0.1).add(mid.mul(0.08)).add(fine.mul(0.13))
      const sand = color(MARS_COLORS.dustMantle).mul(grit.add(0.97).sub(worn.mul(0.14)))
      const rut = (offset: GroundNode) => invHermite(offset.abs().sub(0.93).abs(), 0.055, 1 / 0.18)
      const tracks = max(rut(line), rut(line.sub(4.2).sub(big.mul(3.6))).mul(0.67))
        .mul(smoothstep(-0.36, 0.32, mid.add(big.mul(0.45)))).mul(resolved(3.5))
      out.assign(mix(out, sand.mul(float(1).sub(tracks.mul(0.2))), packedSand(r).mul(0.92)))
    })
  })
}

export function marsWallRelief(height: GroundNode, wallRock: GroundNode, dist: GroundNode,
  { p, pN, big, mid, fine, ms, worldFoot, resolved, jointedMesh = false }: BedInputs, bedOffset: GroundNode) {
  const wallWeight = max(wallRock, ms.w).toVar()
  if (!jointedMesh) If(bowl.z.greaterThan(0), () => {
    wallWeight.mulAssign(float(1).sub(packedSand(bankDistance(p))))
  })
  const onset = 0.02
  If(wallWeight.greaterThan(onset).and(dist.lessThan(180)), () => {
    // The apron crosses this cutoff within a triangle. Start at zero height
    // and slope so the relief derivative cannot draw the cutoff in the sand.
    const wallN = wallWeight.mul(smoothstep(onset, 0.08, wallWeight)).toVar()
    const bedCoordN = p.y.mul(MARS_BEDS.perMetre).add(big.mul(MARS_BEDS.big)).add(mid.mul(MARS_BEDS.mid))
    const unevenN = bedCoordN.add(sin(bedCoordN.mul(MARS_BEDS.uneven.k).add(MARS_BEDS.uneven.p)).mul(MARS_BEDS.uneven.a)).toVar()
    // Macro stepped sandstone ledges (C-infinity profile keeps dFdx/dFdy clean on steep bevels).
    const stepRes = resolved(0.48).mul(invHermite(dist, 65, 1 / 115)).toVar()
    If(stepRes.greaterThan(0.002), () => {
      height.addAssign(smoothBedRelief(unevenN).mul(0.24).mul(stepRes).mul(wallN))
    })
    // Fine sedimentary sub-bedding ledges (~15-30 cm) so close walls never look like smooth clay bands.
    const subStepRes = resolved(2.1).mul(invHermite(dist, 24, 1 / 46)).toVar()
    If(subStepRes.greaterThan(0.002), () => {
      const subPhase = unevenN.mul(3.0).add(mid.mul(0.45))
      height.addAssign(smoothBedRelief(subPhase).mul(0.075).mul(subStepRes).mul(wallN))
    })
    // Bed-offset vertical and conjugate joint grooves cutting across ALL sandstone and ironstone beds.
    const jointResN = resolved(0.92).mul(invHermite(dist, 42, 1 / 78)).toVar()
    If(jointResN.greaterThan(0.002), () => {
      const hardBedN = hermite(sin(unevenN.mul(2.15).add(0.6)), -0.35, 1 / 0.95).mul(0.65).add(0.35)
      // The joint shifts at each bed boundary. Ease its depth to zero there so the height
      // derivative never crosses a step. As on Fire, keep only colour once a pixel spans 8 cm.
      const withinBed = unevenN.fract().toVar()
      const edge = min(withinBed, float(1).sub(withinBed))
      const depth = smoothstep(0, 0.12, edge).mul(float(1).sub(smoothstep(0.02, 0.08, worldFoot))).toVar()
      const slab = smoothstep(0.01, 0.1, bedOffset)
      const seamGroove = conjugateJointMask(pN, unevenN.floor(), mid, fine, worldFoot, { depth, slab })
        .mul(jointResN).mul(hardBedN).mul(ms.w.mul(0.40).add(0.60)).mul(wallN)
      height.subAssign(seamGroove.mul(0.15))
    })
    // Close-up fractured sandstone grit, chipped spall facets, and vesicular pitting (< 38 m, desktop + phone).
    If(dist.lessThan(38), () => {
      const rockFade = invHermite(dist, 14, 1 / 24).toVar()
      const spallRes = resolved(2.6).mul(rockFade).toVar()
      If(spallRes.greaterThan(0.002), () => {
        const spall = mx_noise_float(pN.mul(vec3(2.4, 4.8, 2.4)).add(7.1))
        const chipped = spall.abs().mul(-0.095).add(spall.mul(0.055))
        height.addAssign(chipped.mul(spallRes).mul(wallN))
      })
      const pitRes = resolved(7.5).mul(invHermite(dist, 8, 1 / 18)).toVar()
      If(pitRes.greaterThan(0.002), () => {
        const grit = mx_noise_float(pN.mul(vec3(7.2, 10.4, 7.2)).add(23.7))
        height.addAssign(grit.mul(0.036).mul(pitRes).mul(wallN))
      })
    })
  })
}

/** Physically grounded Martian sandstone & basalt roughness: keeps dust-mantled sandstone and
 * fallen slabs chalky-mineral matte with micro-grain breakup so low sunset sky never creates
 * a silvery-blue clay sheen on vertical slab sides. */
export function marsRockRoughness(
  ms: GroundNode,
  mid: GroundNode,
  fine: GroundNode,
  slab: GroundNode,
): GroundNode {
  const regolithR = mix(float(MARS_DUST_ROUGHNESS), float(MARS_SAND_ROUGHNESS), ms.z)
  // Keep weathered Martian basalt, sandstone walls, and scree boulders realistically chalky-matte
  // so low sun and grazing sunset sky never produce plastic highlights or pale vertical corner smears.
  const basaltTarget = mix(float(MARS_BASALT_ROUGHNESS + 0.27), float(0.90), slab.mul(0.75))
  const targetR = mix(regolithR, basaltTarget, ms.w.mul(0.86))
  const dustBoost = ms.y.max(0).mul(0.04)
  const grainVar = mid.mul(0.045).add(fine.mul(0.055)).mul(slab.mul(0.55).add(0.45))
  return targetR.add(dustBoost).add(grainVar).clamp(MARS_ROUGHNESS_MIN, MARS_ROUGHNESS_MAX)
}

// The dark grains collect in narrow streaks along the wind. Let the broad
// relief bend them, with more sand left in the lee of a rise.
export function marsSandDrift(across: GroundNode, normal: GroundNode, big: GroundNode, mid: GroundNode, hollow: GroundNode) {
  const lee = normal.x.mul(MARS_WIND[0]).add(normal.z.mul(MARS_WIND[1]))
  const shelter = smoothstep(-0.12, 0.38, lee.add(hollow).add(big.mul(0.22)))
  const band = sin(across.mul(0.36).add(big.mul(4)).add(mid.mul(0.45)))
  const split = sin(across.mul(0.83).sub(big.mul(2.5)))
  return smoothstep(-0.28, 1.22, band.add(split.mul(0.52))).mul(shelter).mul(0.32)
}

// The apron has no road or cavity map. Carry the ground's wind phases
// over its exposed sand and lose them as the rubble takes over.
export function marsTalusSignal(sand: GroundNode, dist: GroundNode, normal: GroundNode, { pN, big, mid, resolved }: BedInputs) {
  const signal = vec3(0).toVar()
  const wave = (phase: GroundNode) =>
    pow(sin(phase.add(sin(phase).mul(0.38))).mul(0.5).add(0.5).clamp(0, 1), float(1.55)).sub(0.5)
  If(sand.greaterThan(0.005), () => {
    const across = pN.x.mul(MARS_CROSS[0]).add(pN.z.mul(MARS_CROSS[1])).toVar()
    signal.z.assign(marsSandDrift(across, normal, big, mid, float(0)).mul(sand))
    If(dist.lessThan(MARS_MEGA_REACH), () => {
      const along = pN.x.mul(MARS_WIND[0]).add(pN.z.mul(MARS_WIND[1])).toVar()
      const warp = big.mul(0.75).add(mid.mul(0.35)).toVar()
      const bend = sin(across.mul(0.15).add(warp.mul(3.4))).mul(1.85).add(sin(across.mul(0.065).sub(big.mul(2.8))).mul(2.35))
      const train = smoothstep(0.02, 0.64, big.mul(0.95).add(mid.mul(0.65))).mul(0.92).add(0.08)
      const fade = resolved(MARS_MEGA_FREQ).mul(invHermite(dist, 38, 1 / (MARS_MEGA_REACH - 38)))
      const crest = wave(along.mul(Math.PI * 2 * MARS_MEGA_FREQ).add(warp.mul(6.8)).add(bend)).mul(train).mul(fade).mul(sand)
      signal.x.assign(crest.mul(MARS_MEGA_AMP))
      signal.y.assign(crest.mul(0.88))
      If(dist.lessThan(MARS_FINE_REACH), () => {
        const phase = along.mul(0.96).add(across.mul(0.28)).mul(Math.PI * 2 * MARS_FINE_FREQ).add(warp.mul(2.1))
        const small = wave(phase).mul(resolved(MARS_FINE_FREQ)).mul(invHermite(dist, 10, 1 / (MARS_FINE_REACH - 10))).mul(sand)
        signal.x.addAssign(small.mul(MARS_FINE_AMP))
        signal.y.addAssign(small.mul(0.40))
      })
    })
  })
  return signal
}
