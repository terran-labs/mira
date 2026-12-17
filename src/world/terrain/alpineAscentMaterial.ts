import { Fn, If, color, float, min, mix, sin, smoothstep, vec2, vec3, vec4 } from 'three/tsl'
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

/** Tone, healed joint, apparent rock height in metres, and exposed-rock coverage. */
export function ascentGranite(
  p: GroundNode, invTile: GroundNode, cliff: GroundNode, natural: GroundNode, snow: GroundNode,
  broad: GroundNode, mid: GroundNode, grain: GroundNode, footprint: GroundNode, rich: boolean,
): GroundNode {
  return Fn(() => {
    const out = vec4(0.5, 0, 0, 0).toVar()
    const coverage = smoothstep(0.10, 0.78, float(cliff)).mul(float(natural)).mul(float(1).sub(float(snow))).toVar()
    If(coverage.greaterThan(0.002), () => {
      // Oblique flutes wander with the existing slow fields. Integer tile
      // frequencies keep their phase continuous across wrap boundaries.
      const phase = float(p.x).mul(76).add(float(p.z).mul(-44)).mul(float(invTile))
        .add(float(p.y).mul(0.016)).add(float(broad).mul(0.56)).add(float(mid).mul(0.16)).toVar()
      const wave = sin(phase.mul(Math.PI * 2)).mul(0.5).add(0.5).toVar()
      const pixel = float(footprint).mul(float(invTile)).mul(90).toVar()
      const visible = float(1).sub(smoothstep(0.10, 0.34, pixel))
      const through = phase.fract().toVar()
      const edge = min(through, float(1).sub(through))
      const joint = float(1).sub(smoothstep(0.018, pixel.mul(0.9).add(0.083), edge))
        .mul(smoothstep(-0.5, 0.34, float(broad).add(float(mid).mul(0.35)))).mul(visible).toVar()
      const face = smoothstep(-0.57, 0.55, float(broad).mul(0.76).add(float(mid).mul(0.32)))
      const fine = rich ? float(grain).mul(0.10) : float(0)
      const tone = face.mul(0.77).add(wave.mul(visible).mul(0.16)).add(fine).clamp(0, 1)
      const relief = rich ? wave.mul(wave).mul(0.58).sub(joint.mul(0.38)).mul(visible).mul(coverage) : float(0)
      out.assign(vec4(tone, joint, relief, coverage))
    })
    return out
  })().toVar()
}

export function ascentGraniteColour(base: GroundNode, stone: GroundNode): GroundNode {
  const slate = mix(color(0x69727a), color(0xc9b9a1), stone.x)
  return mix(base, slate.mul(float(1).sub(stone.y.mul(0.36))), stone.w.mul(0.76))
}
