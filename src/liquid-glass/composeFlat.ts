import { Fn, If, Loop, abs, clamp, dot, float, length, max, mix, screenSize, smoothstep, step, uv, vec2, vec3, wgslFn } from 'three/tsl'
import { enableF16, useShaderF16 } from '../core/shaderF16'
import type { GlassSurfaces } from './compose'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const flatGlassBlendF16 = wgslFn(`
fn flatGlassBlendF16(resIn: vec3<f32>, bgIn: vec3<f32>, bodyIn: vec4<f32>, satIn: f32, ringOnIn: f32, distIn: f32, aaPtIn: f32, covOpIn: f32) -> vec3<f32> {
  let bg = vec3<f16>(bgIn);
  let lum = dot(bg, vec3<f16>(0.2126h, 0.7152h, 0.0722h));
  let satBg = clamp(mix(vec3<f16>(lum), bg, f16(satIn)), vec3<f16>(0.0h), vec3<f16>(1.0h));
  let body = vec4<f16>(bodyIn);
  var face = mix(satBg, body.rgb, body.a);
  let aa = f16(aaPtIn);
  let d = f16(distIn);
  if (ringOnIn > 0.5 && d > -1.5h - aa) {
    let ringCov = smoothstep(-1.5h - aa, -1.5h + aa, d) * 0.9h;
    face = mix(face, vec3<f16>(1.0h), ringCov);
  }
  return vec3<f32>(mix(vec3<f16>(resIn), face, f16(covOpIn)));
}
`)

/**
 * Lightweight Flat frost compositor for Android WebGPU: renders CSS Flat's blurred, saturated
 * backdrop + neutral tint fill + active white ring inside the WebGPU post pass so Chrome skips
 * its cross-API WebGPU -> Skia backdrop-filter texture copy (~2 to 3 ms per frame).
 *
 * `frost` is the share of blur, 0 to 1. At 0 it paints what CSS Flat paints without a backdrop filter:
 * the same tint, outline and ring over the plain scene.
 */
export function composeFlatGlass(original: N, glass: GlassSurfaces, blurred?: (uv: N) => N, frost?: N): N {
  return Fn((_: unknown[], builder: N) => {
    const useF16 = useShaderF16(builder)
    if (useF16) enableF16(builder)
    const result = original.toVar()
    const size = glass.viewport.xy.max(vec2(1)).toVar()
    const invSize = vec2(1).div(size).toVar()
    const uvCur = uv().toVar()
    const pixel = uvCur.mul(size).toVar()
    const pixelsPerPoint = screenSize.x.mul(invSize.x).toVar()
    const aaPt = float(0.5).div(pixelsPerPoint.max(1e-4)).toVar()

    const loopSurfaces = () => {
      Loop(glass.surfaceCount ?? glass.capacity, ({ i }: { i: N }) => {
        const box: N = glass.boxes.element(i)
        const local = pixel.sub(box.xy).toVar()
        const absLocal = abs(local).toVar()
        const pad = aaPt.add(1)
        If(box.z.greaterThan(0).and(absLocal.x.lessThanEqual(box.z.add(pad))).and(absLocal.y.lessThanEqual(box.w.add(pad))), () => {
          const clip = glass.clips?.element(i)
          const inside = clip
            ? pixel.x.greaterThanEqual(clip.x).and(pixel.y.greaterThanEqual(clip.y))
              .and(pixel.x.lessThan(clip.z)).and(pixel.y.lessThan(clip.w))
            : float(1).greaterThan(0)
          If(inside, () => {
            const presentation = glass.presentation?.element(i)
            const opacity = presentation?.x ?? float(1)
            If(opacity.greaterThan(0.001), () => {
              const corners: N = glass.radii.element(i)
              const sx = step(0, local.x).toVar()
              const top = mix(corners.x, corners.y, sx)
              const bottom = mix(corners.z, corners.w, sx)
              const radius = mix(top, bottom, step(0, local.y)).toVar()
              const q = vec2(absLocal.sub(box.zw).add(radius) as N).toVar()
              const maxQ = max(q.x, q.y).toVar()
              const distance = maxQ.sub(radius).toVar()
              If(maxQ.greaterThan(0), () => {
                distance.assign(length(max(q, vec2(0))).sub(radius))
              })
              const coverage = clamp(float(0.5).sub(distance.mul(pixelsPerPoint)), 0, 1).toVar()
              If(coverage.greaterThan(0.001), () => {
                const bg = result.rgb.toVar()
                if (blurred && frost) If(frost.greaterThan(0.001), () => { bg.assign(mix(bg, blurred(uvCur), frost)) })
                else if (blurred) bg.assign(blurred(uvCur))
                const filterSat = glass.filters.element(i).y
                const sat = frost ? mix(float(1), filterSat, frost) : filterSat
                const body = glass.bodies.element(i)
                const ringOn = presentation?.z ?? float(0)
                if (useF16) {
                  result.rgb.assign(flatGlassBlendF16({
                    resIn: result.rgb, bgIn: bg, bodyIn: body, satIn: sat,
                    ringOnIn: ringOn, distIn: distance, aaPtIn: aaPt, covOpIn: coverage.mul(opacity),
                  }))
                } else {
                  const lum = dot(bg, vec3(0.2126, 0.7152, 0.0722))
                  const satBg = clamp(mix(vec3(lum), bg, sat), 0, 1)
                  const face = mix(satBg, body.rgb, body.a).toVar()
                  // Crisp 1.5 pt inset white ring matching CSS --button-on-ring on latched buttons.
                  If(ringOn.greaterThan(0.5).and(distance.greaterThan(float(-1.5).sub(aaPt))), () => {
                    const ringCov = smoothstep(float(-1.5).sub(aaPt), float(-1.5).add(aaPt), distance).mul(0.9)
                    face.assign(mix(face, vec3(1), ringCov))
                  })
                  result.rgb.assign(mix(result.rgb, face, coverage.mul(opacity)))
                }
              })
            })
          })
        })
      })
    }

    if (glass.bounds) {
      const b = glass.bounds
      const pad = float(2)
      const inBounds = pixel.x.greaterThanEqual(b.x.sub(pad)).and(pixel.x.lessThanEqual(b.z.add(pad)))
        .and(pixel.y.greaterThanEqual(b.y.sub(pad))).and(pixel.y.lessThanEqual(b.w.add(pad)))
      If(inBounds, loopSurfaces)
    } else {
      loopSurfaces()
    }
    return result
  })()
}
