import { Fn, If, color, float, max, min, mix, sin, smoothstep, vec2, vec3, vec4 } from 'three/tsl'
import { ASCENT_ROCK } from './rockCover'
import type { GroundNode } from './material'

/** Scoured stone and sheltered drift on either side of a snowbound road. */
export function ascentRoadWeather(
  height: GroundNode, line: GroundNode, normal: GroundNode, roadDistance: GroundNode, halfWidth: number,
  broad: GroundNode, mid: GroundNode, grain: GroundNode,
): GroundNode {
  return Fn(() => {
    const out = vec2(0, 0).toVar()
    const above = float(height).sub(float(line)).toVar()
    If(float(line).lessThan(10000).and(above.greaterThan(-23)), () => {
      const d = float(roadDistance).toVar()
      If(d.lessThan(halfWidth + 14), () => {
        // A fixed wind works from either driving direction. Its effect on the
        // verge changes with the bank's facing, while the flat stone breaks
        // into broad, uneven patches through the existing world-space noise.
        const facing = vec3(normal).xz.dot(vec2(-0.8, 0.6)).toVar()
        const patches = float(broad).mul(0.55).add(float(mid).mul(0.45)).toVar()
        const weather = smoothstep(-18, 4, above.add(float(broad).mul(5))).toVar()
        const ragged = d.add(patches.mul(4)).add(float(grain).mul(0.45)).toVar()
        const sweep = float(1).sub(smoothstep(halfWidth * 0.35, halfWidth + 3, ragged.sub(facing.mul(5))))
        const rock = smoothstep(-0.57, 0.49, patches.add(facing.mul(0.55))).mul(0.76).add(0.24)
        const bank = smoothstep(halfWidth - 3, halfWidth + 2, ragged)
          .mul(float(1).sub(smoothstep(halfWidth + 6, halfWidth + 13, d)))
        const lee = smoothstep(-0.21, 0.45, patches.mul(0.36).sub(facing))
        out.assign(vec2(sweep.mul(rock), bank.mul(lee)).mul(weather))
      })
    })
    return out
  })().toVar()
}

/**
 * Snow settles below the threshold on sheltered shelves and thins on the
 * exposed side of a drift. The second channel picks compact blue ice within
 * snow on the highest, nearly flat benches. All inputs are existing fields.
 */
export function ascentSnow(
  height: GroundNode, slope: GroundNode, line: GroundNode,
  macro: GroundNode, shoulder: GroundNode, mid: GroundNode, grain: GroundNode,
  roadWeather?: GroundNode,
): GroundNode {
  return Fn(() => {
    const out = vec2(0, 0).toVar()
    const above = height.sub(line).toVar()
    const weather = roadWeather?.toVar()
    If(line.lessThan(10000).and(above.greaterThan(-58)).and(slope.lessThan(0.47)), () => {
      const lee = smoothstep(-0.37, 0.48, shoulder.sub(mid.mul(0.3))).toVar()
      const drift = macro.mul(22).add(shoulder.mul(16)).add(mid.mul(7)).add(grain.mul(1.8))
      const naturalDeposition = above.add(drift).add(lee.mul(19).sub(9))
      const deposition = weather
        ? naturalDeposition.add(weather.y.mul(25)).sub(weather.x.mul(32))
        : naturalDeposition
      const hold = float(1).sub(smoothstep(0.17, 0.47, slope.add(float(1).sub(lee).mul(0.065))))
      const naturalCoverage = smoothstep(-12, 29, deposition).mul(hold)
      const coverage = weather ? naturalCoverage.mul(float(1).sub(weather.x.mul(0.44))) : naturalCoverage
      const ice = smoothstep(21, 82, above).mul(float(1).sub(smoothstep(0.024, 0.16, slope)))
        .mul(smoothstep(0.55, 0.88, lee.add(mid.mul(0.16)))).mul(0.75)
      out.assign(vec2(coverage, ice))
    })
    return out
  })().toVar()
}

/** Mineral tone, joint and wash shadow, rock relief in metres, and exposed coverage. */
export function ascentGranite(
  p: GroundNode, invTile: GroundNode, cliff: GroundNode, natural: GroundNode, snow: GroundNode,
  broad: GroundNode, mid: GroundNode, grain: GroundNode, footprint: GroundNode, rich: boolean,
): GroundNode {
  return Fn(() => {
    const out = vec4(0.5, 0, 0, 0).toVar()
    const coverage = smoothstep(ASCENT_ROCK.lo, ASCENT_ROCK.hi, float(cliff)).mul(float(natural)).mul(float(1).sub(float(snow))).toVar()
    If(coverage.greaterThan(0.002), () => {
      const tile = float(invTile)
      const map = vec2(p.x, p.z).mul(tile).toVar()
      const y = float(p.y)
      const tau = Math.PI * 2
      // The strike is one 3D field, so it keeps its shape on adjoining faces.
      // All XZ phase coefficients are integer tile cycles. Existing noise is
      // feathered out at the seam before it can warp or tint these phases.
      const seam = vec2(0.5).sub(map.add(0.5).fract().sub(0.5).abs()).toVar()
      const inside = smoothstep(0, tile.mul(42), min(seam.x, seam.y))
      const wide = float(broad).mul(inside).toVar()
      const mottled = float(mid).mul(inside).toVar()
      const fold = sin(map.dot(vec2(5, 7)).add(y.mul(0.0018)).mul(tau)).toVar()
      const knot = sin(map.dot(vec2(-13, 11)).sub(y.mul(0.0031)).mul(tau)).toVar()
      const strike = map.dot(vec2(53, -29)).sub(y.mul(0.0065))
        .add(fold.mul(0.36)).add(knot.mul(0.19)).add(wide.mul(0.55)).add(mottled.mul(0.21)).fract().toVar()
      const branch = map.dot(vec2(31, 47)).add(y.mul(0.018))
        .add(knot.mul(0.30)).sub(fold.mul(0.25)).add(mottled.mul(0.23)).fract().toVar()
      const edge = min(strike, float(1).sub(strike)).toVar()
      const branchEdge = min(branch, float(1).sub(branch))
      const pixel = float(footprint).mul(tile.mul(83).add(0.023)).toVar()
      const seen = float(1).sub(smoothstep(0.11, 0.36, pixel)).toVar()
      const primaryOpen = smoothstep(-0.37, 0.42, wide.mul(0.68).add(knot.mul(0.46))).toVar()
      const mainJoint = float(1).sub(smoothstep(0.012, pixel.mul(0.62).add(0.075), edge))
        .mul(primaryOpen).mul(seen).toVar()
      const branchJoint = float(1).sub(smoothstep(0.013, pixel.mul(0.68).add(0.064), branchEdge))
        .mul(float(1).sub(smoothstep(0.15, 0.37, edge)))
        .mul(smoothstep(-0.27, 0.50, mottled.mul(0.62).sub(fold.mul(0.38)))).mul(seen)
      const joint = max(mainJoint, branchJoint.mul(0.83)).toVar()

      // Leached minerals run down the broad side of a fracture; thin warm
      // sheets stop at that fracture. Broad feldspar patches survive the LOD fade.
      const wash = smoothstep(0.04, 0.12, strike).mul(float(1).sub(smoothstep(0.15, 0.33, strike)))
        .mul(primaryOpen).mul(smoothstep(-0.39, 0.52, wide.sub(fold.mul(0.25)))).mul(seen).toVar()
      const sheet = smoothstep(0.12, 0.27, branch).mul(float(1).sub(smoothstep(0.51, 0.79, branch)))
        .mul(smoothstep(0.055, 0.32, edge)).mul(smoothstep(-0.18, 0.53, knot.add(wide.mul(0.46)))).mul(seen).toVar()
      const face = smoothstep(-0.68, 0.62, wide.mul(0.68).add(mottled.mul(0.34)).add(fold.mul(0.22)))
      const fine = rich ? float(grain).mul(inside).mul(float(1).sub(smoothstep(0.32, 0.91, float(footprint)))).mul(0.11) : float(0)
      const tone = face.mul(0.66).add(sheet.mul(0.23)).add(0.13).add(fine).clamp(0, 1)
      const shadow = max(joint, wash.mul(0.46)).toVar()
      const relief = sheet.mul(rich ? 0.51 : 0.25).sub(joint.mul(rich ? 0.40 : 0.20)).sub(wash.mul(0.10)).mul(coverage)
      out.assign(vec4(tone, shadow, relief, coverage))
    })
    return out
  })().toVar()
}

export function ascentGraniteColour(base: GroundNode, stone: GroundNode): GroundNode {
  const granite = mix(color(0x727c82), color(0xd7c7ab), stone.x)
  const shadow = mix(granite, granite.mul(vec3(0.42, 0.49, 0.61)), stone.y)
  return mix(base, shadow, stone.w)
}
