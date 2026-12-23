import type { Node } from 'three/webgpu'
import { Fn, If, abs, clamp, dot, float, length, max, min, mix, select, step, uv, vec2, vec3, vec4 } from 'three/tsl'
import { textFaceLimit, whiteInkFace, regularGlass, type RegularUniforms } from './regular'

type N = any

/** A horizontally aligned circle and capsule in one container, in CSS points. */
export function mergedGlassPair(original: N, circle: Node<'vec4'>, pill: Node<'vec4'>, viewport: N, ratio: N,
  sample: (p: N) => N, filtered: (p: N, width: N) => N, blurred: (p: N) => N, pressLift?: Node<'float'>, strength?: Node<'float'>, tuning?: RegularUniforms, knownInvSize?: N) {
  return Fn(() => {
    const size = (viewport.xy as Node<'vec2'>).max(vec2(1)).toVar()
    const uvCur = uv().toVar()
    const point = uvCur.mul(size).toVar()
    const dark = viewport.z
    const result = original.toVar()
    If(abs(point.y.sub(circle.y)).lessThan(circle.w.max(pill.w).add(15))
      .and(point.x.greaterThan(min(circle.x.sub(circle.z), pill.x.sub(pill.z)).sub(15)))
      .and(point.x.lessThan(max(circle.x.add(circle.z), pill.x.add(pill.z)).add(15))), () => {
      const a = point.sub(circle.xy).toVar()
      const local = point.sub(pill.xy).toVar()
      const spine = pill.z.sub(pill.w).toVar()
      const b = vec2(local.x.sub(clamp(local.x, spine.negate(), spine)), local.y).toVar()
      const lenA = length(a).toVar(), lenB = length(b).toVar()
      const da = lenA.sub(circle.w).toVar(), db = lenB.sub(pill.w).toVar()
      // Fitted to both sides of the native contour across eight gaps.
      // The compact blend leaves the remote cap unchanged. At its centre
      // it lowers the field by the measured depression in points.
      const separation = pill.x.sub(circle.x).toVar()
      const gap = abs(separation).sub(pill.z).sub(circle.w).toVar()
      const depression = clamp(gap, 2, 11).sub(9).mul(.108).add(4.502).mul(strength ?? 1).max(.0001).toVar()
      const power = 1.61
      const delta = da.sub(db).toVar()
      const overlap = max(float(1).sub(abs(delta).div(depression.mul(2 * power))), 0).toVar()
      // Outside the saddle blend zone (~80%+ of pixels), overlap == 0 so skip pow(), second
      // gradient divide, length() sqrt, and 1/slope division (unit normal has slope == 1).
      const fraction = float(0).toVar()
      const distance = float(0).toVar()
      const gradient = vec2(0).toVar()
      const slope = float(1).toVar()
      const invSlope = float(1).toVar()
      If(overlap.greaterThan(0), () => {
        const blendWeight = overlap.pow(power - 1).toVar()
        const weight = blendWeight.mul(.5)
        const frac = mix(float(1).sub(weight), weight, step(0, delta)).toVar()
        fraction.assign(frac)
        distance.assign(min(da, db).sub(depression.mul(overlap).mul(blendWeight)))
        const grad = mix(b.div(max(lenB, .001)), a.div(max(lenA, .001)), frac).toVar()
        gradient.assign(grad)
        // At the saddle the derivative goes continuously to zero. Normalizing
        // it there would turn an arbitrarily small tilt into a full lens fold.
        // The smooth minimum is an implicit field. Convert its value to
        // contour-normal points before antialiasing or drawing a hairline.
        const s = max(length(grad), .012).toVar()
        slope.assign(s)
        invSlope.assign(float(1).div(s))
      }).Else(() => {
        const useA = delta.lessThan(0)
        fraction.assign(select(useA, float(1), float(0)))
        distance.assign(select(useA, da, db))
        gradient.assign(select(useA, a, b).div(max(select(useA, lenA, lenB), .001)))
      })
      const contourDistance = distance.mul(invSlope).toVar()
      const coverage = clamp(float(.5).sub(contourDistance.mul(ratio)), 0, 1).toVar()
      const bg = result.rgb.toVar()
      // Skip exterior hairline/halo shading (including slope^1.7) on fully covered interior pixels.
      If(coverage.lessThan(0.999), () => {
        const exterior = max(contourDistance, 0).toVar()
        const halo = max(gradient.y.add(.2).mul(1 / 1.2), 0).mul(.014)
          .mul(clamp(float(1).sub(exterior.mul(1 / 14)), 0, 1))
        // Facing tips lose most of the isolated cap's dark hairline.
        // Native open-gap captures show a weaker, broader exterior falloff.
        const hairWidth = float(.5).add(float(1).sub(slope).mul(.75))
        const hairMask = clamp(hairWidth.sub(exterior).mul(ratio).add(.5), 0, 1).toVar()
        const hairAtten = float(1).toVar()
        // Skip luma, opacity, direction, and slope^1.7 beyond the ~1.5 px exterior hairline band.
        If(hairMask.greaterThan(0), () => {
          const luma = dot(bg, vec3(.2126, .7152, .0722)).toVar()
          const light = float(.9).sub(luma.mul(.59))
          const lOver = max(luma.sub(.5), 0).toVar()
          const opacity = light.add(dark.mul(lOver.mul(lOver)).mul(1.22).div(max(luma,.001)))
          const hair = hairMask.toVar()
          // Outside the saddle blend (~80%+ of hairline pixels), slope === 1 so 1^1.7 === 1: skip pow().
          If(slope.lessThan(0.999), () => { hair.mulAssign(slope.pow(1.7)) })
          const gyOverSlope = gradient.y.mul(invSlope).toVar()
          const direction = float(1).sub(gyOverSlope.mul(gyOverSlope).mul(mix(.69, 1, dark)))
          hairAtten.assign(float(1).sub(opacity.mul(hair).mul(direction).mul(tuning?.edges.y ?? 1).min(1)))
        })
        bg.mulAssign(float(1).sub(halo).mul(hairAtten))
      })
      If(coverage.greaterThan(0), () => {
        const radius = mix(pill.w, circle.w, fraction).toVar()
        // A 32-point native phase grating measures a shallower fold in
        // the neck. Keep the direction of the single surface gradient;
        // attenuate the optical offset independently of the rim and tint.
        const midpoint = circle.x.add(separation.sign().mul(circle.w.add(gap.mul(.5))))
        const offset = point.x.sub(midpoint).mul(1 / 14).toVar()
        const squared = offset.mul(offset).toVar()
        // Away from the saddle (squared >= 4 -> exp(-16) = 1.1e-7), neck === 0 so gain === 1 and travel === (1, 1):
        // skip exp(), pow(), and reach/exponent/decay mixes on ~75%+ of the pill/circle interior.
        const neck = float(0).toVar()
        const gain = float(1).toVar()
        If(squared.lessThan(4.0), () => {
          neck.assign(squared.mul(squared).negate().exp().mul(strength ?? 1))
          const reach = radius.mul(mix(1.4, .767, fraction))
          const exponent = mix(float(8.75).sub(gradient.y.abs().mul(.34)), 4.28, fraction)
          // The native optical depth decays faster on the 30-point cap
          // than on the 24-point cap. The two weights share one gradient.
          const decay = mix(.24, .94, fraction)
          gain.assign(clamp(float(1).add(distance.div(reach)), .0001, 1)
            .pow(exponent.mul(neck).mul(decay)).mul(float(1).sub(neck.mul(.11))))
        })
        // Fetch blurred(uvCur) once and reuse it in both folded() contrast and regularGlass().
        const wideBlur = blurred(uvCur).toVar()
        const invSize = (knownInvSize ?? vec2(1).div(size)).toVar()
        // The native seven-point phase capture has 7.7% more horizontal
        // travel and 3% more transmitted contrast through the facing tips.
        const travel = vec2(float(1).add(neck.mul(.077)), 1)
        const folded = (at: N, footprint: N) => {
          const ray = uvCur.add(at.sub(uvCur).mul(gain).mul(travel))
          const detail = filtered(ray, footprint).toVar()
          return detail.add(detail.sub(wideBlur).mul(neck.mul(.03)))
        }
        const face = regularGlass(vec2(radius), distance, gradient, uvCur, size, dark, sample, folded, () => wideBlur, undefined, tuning, invSize)
        const lifted = (pressLift ? mix(face, vec3(1), pressLift.mul(tuning?.edges.z ?? .405).mul(float(1).sub(fraction))) : face).toVar()
        const inked = tuning ? whiteInkFace(lifted, distance, float(textFaceLimit), tuning, uvCur) : lifted
        bg.addAssign(inked.sub(bg).mul(coverage))
      })
      result.assign(vec4(bg, 1))
    })
    return result
  })()
}
