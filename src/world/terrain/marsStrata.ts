import { If, color, float, max, min, mix, pow, sin, smoothstep, vec3 } from 'three/tsl'
import type { GroundNode } from './material'
import {
  MARS_BEDS, MARS_COLORS, MARS_CROSS, MARS_FINE_AMP, MARS_FINE_FREQ, MARS_FINE_REACH,
  MARS_MEGA_AMP, MARS_MEGA_FREQ, MARS_MEGA_REACH, MARS_WIND,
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
    const stratCol = mix(out, color(MARS_COLORS.hematiteBed), hemBand.mul(0.52)).toVar()
    stratCol.assign(mix(stratCol, color(MARS_COLORS.dustMantle), dustLedge.mul(0.38)))
    // Smoothly anti-aliased pale sandstone / evaporite beds (never 1-pixel stippled lines).
    const shelfRes = resolved(0.45).mul(invHermite(camDist, 90, 1 / 170)).toVar()
    If(shelfRes.greaterThan(0.002), () => {
      const shelfWidth = max(float(0.10), worldFoot.mul(0.35)).toVar()
      const paleBand = hermite(sin(unevenBed.mul(3.14159).add(0.9)), 0.55, 1 / 0.38).mul(invHermite(bedEdge, 0.04, float(1).div(shelfWidth)))
      const shelfMask = paleBand.mul(shelfRes).mul(hermite(mid, -0.15, 1 / 0.6))
      stratCol.assign(mix(stratCol, color(MARS_COLORS.sulfateVein), shelfMask.mul(0.42)))
    })
    // Crisp undercut bed-parting shadow beneath resistant ledges, smoothly widened by worldFoot.
    const partRes = resolved(0.48).mul(invHermite(camDist, 75, 1 / 165)).toVar()
    If(partRes.greaterThan(0.002), () => {
      const partW = (jointedMesh ? max(float(0.11), worldFoot.mul(0.76)) : max(float(0.07), worldFoot.mul(0.30))).toVar()
      const parting = float(1).sub(smoothstep(float(0.015), float(0.015).add(partW), bedEdge)).mul(partRes)
      stratCol.mulAssign(float(1).sub(parting.mul(0.36)))
    })
    // Fractured dark charcoal-basalt caprock & discontinuous blocky joint cleavage on hard beds only.
    const darkBasalt = mix(color(MARS_COLORS.charcoalBasalt), color(MARS_COLORS.basaltSand), fine.mul(0.3).add(0.45).clamp(0, 1))
    stratCol.assign(mix(stratCol, darkBasalt, ms.w.mul(0.68)))
    if (!jointedMesh) {
      const jointRes = resolved(0.85).mul(invHermite(camDist, 45, 1 / 85)).toVar()
      const hardBed = hermite(sin(unevenBed.mul(2.15).add(0.6)), 0.15, 1 / 0.45)
      If(jointRes.greaterThan(0.002).and(ms.w.greaterThan(0.12)), () => {
        const warpJ = mid.mul(0.75).add(fine.mul(0.45)).toVar()
        const jW = max(float(0.11), worldFoot.mul(0.9)).toVar()
        const u1 = sin(pN.x.mul(0.95).add(pN.z.mul(0.56)).add(warpJ.mul(2.4)).add(unevenBed.floor().mul(1.7))).abs()
        const u2 = sin(pN.x.mul(-0.48).add(pN.z.mul(0.88)).sub(warpJ.mul(2.1)).add(unevenBed.floor().mul(2.3))).abs()
        const j1 = float(1).sub(smoothstep(float(0.02), float(0.02).add(jW), u1))
        const j2 = float(1).sub(smoothstep(float(0.02), float(0.02).add(jW), u2))
        const jointMask = max(j1, j2.mul(0.65)).mul(jointRes).mul(ms.w).mul(hardBed)
        stratCol.mulAssign(float(1).sub(jointMask.mul(0.24)))
      })
    }
    out.assign(mix(out, stratCol, wall.clamp(0, 1)))
  })
}

export function marsWallRelief(height: GroundNode, cliff: GroundNode, dist: GroundNode,
  { p, pN, big, mid, fine, ms, worldFoot, resolved }: BedInputs) {
  const wallN = max(cliff, ms.w).toVar()
  If(wallN.greaterThan(0.02).and(dist.lessThan(180)), () => {
    const stepRes = resolved(0.48).mul(invHermite(dist, 65, 1 / 115)).toVar()
    If(stepRes.greaterThan(0.002), () => {
      const bedCoordN = p.y.mul(MARS_BEDS.perMetre).add(big.mul(MARS_BEDS.big)).add(mid.mul(MARS_BEDS.mid))
      const unevenN = bedCoordN.add(sin(bedCoordN.mul(MARS_BEDS.uneven.k).add(MARS_BEDS.uneven.p)).mul(MARS_BEDS.uneven.a))
      const bx = unevenN.fract().mul(2).sub(1)
      const bx2 = bx.mul(bx)
      const ledgeNose = float(1).sub(bx2.mul(bx2))
      height.addAssign(ledgeNose.sub(0.5).mul(0.24).mul(stepRes).mul(wallN))
    })
    const jointResN = resolved(0.85).mul(invHermite(dist, 45, 1 / 85)).toVar()
    If(jointResN.greaterThan(0.002).and(ms.w.greaterThan(0.12)), () => {
      const bedCoordNJ = p.y.mul(MARS_BEDS.perMetre).add(big.mul(MARS_BEDS.big)).add(mid.mul(MARS_BEDS.mid))
      const unevenNJ = bedCoordNJ.add(sin(bedCoordNJ.mul(MARS_BEDS.uneven.k).add(MARS_BEDS.uneven.p)).mul(MARS_BEDS.uneven.a)).toVar()
      const hardBedN = hermite(sin(unevenNJ.mul(2.15).add(0.6)), 0.15, 1 / 0.45)
      const warpJN = mid.mul(0.75).add(fine.mul(0.45)).toVar()
      const jWN = max(float(0.11), worldFoot.mul(0.9)).toVar()
      const u1 = sin(pN.x.mul(0.95).add(pN.z.mul(0.56)).add(warpJN.mul(2.4)).add(unevenNJ.floor().mul(1.7))).abs()
      const u2 = sin(pN.x.mul(-0.48).add(pN.z.mul(0.88)).sub(warpJN.mul(2.1)).add(unevenNJ.floor().mul(2.3))).abs()
      const j1 = float(1).sub(smoothstep(float(0.02), float(0.02).add(jWN), u1))
      const j2 = float(1).sub(smoothstep(float(0.02), float(0.02).add(jWN), u2))
      const seamGroove = max(j1, j2.mul(0.65)).mul(jointResN).mul(ms.w).mul(hardBedN)
      height.subAssign(seamGroove.mul(0.11))
    })
  })
}


// The apron has no road or cavity map. Carry the ground's wind phases
// over its exposed sand and lose them as the rubble takes over.
export function marsTalusSignal(sand: GroundNode, dist: GroundNode, { p, pN, big, mid, resolved }: BedInputs) {
  const signal = vec3(0).toVar()
  const wave = (phase: GroundNode) =>
    pow(sin(phase.add(sin(phase).mul(0.38))).mul(0.5).add(0.5).clamp(0, 1), float(1.55)).sub(0.5)
  If(sand.greaterThan(0.005), () => {
    const hollow = invHermite(p.y, 18, 1 / 42).mul(0.32)
    signal.z.assign(hermite(big.mul(0.72).sub(mid.mul(0.48)).add(hollow), 0.10, 1 / 0.56).mul(sand).mul(0.92))
    If(dist.lessThan(MARS_MEGA_REACH), () => {
      const along = pN.x.mul(MARS_WIND[0]).add(pN.z.mul(MARS_WIND[1])).toVar()
      const across = pN.x.mul(MARS_CROSS[0]).add(pN.z.mul(MARS_CROSS[1])).toVar()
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
