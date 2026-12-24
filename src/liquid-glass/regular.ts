// Adapted from Shayan's liquidglass (Apache-2.0). See NOTICE.md for provenance.
// This TSL implementation and its control-size calibration differ from the SkSL original.
import { Fn, If, sRGBTransferEOTF, sRGBTransferOETF, clamp, dot, float, max, min, mix, vec2, vec3, vec4, wgslFn } from 'three/tsl'
import { enableF16, useShaderF16 } from '../core/shaderF16'

type N = any

const regularRimF16 = wgslFn(`
fn regularRimF16(depthIn: f32, normalYIn: f32, darkIn: f32, toneIn: f32) -> f32 {
  let depth = f16(depthIn);
  let dark = f16(darkIn);
  let tone = f16(toneIn);
  let v = abs(f16(normalYIn));
  let v2 = v * v;
  let v4 = v2 * v2;
  var acc: f16 = 0.0h;
  if (v2 < 0.999h) {
    let r0 = mix(0.0007h, 0.0031h, dark) + tone * mix(-0.028h, -0.0344h, dark);
    acc = exp(depth * -0.2h) * (1.0h - v2) * r0;
  }
  if (depth < 18.5h && v4 > 0.001h) {
    let r1 = mix(0.101h, 0.0909h, dark) + tone * mix(-0.0911h, -0.0779h, dark);
    acc += exp(depth * -0.5h) * v4 * r1;
  }
  if (depth < 1.2h) {
    let v8 = v4 * v4;
    let narrow = max(1.0h - depth * ${(1 / 1.17).toFixed(5)}h, 0.0h);
    let contour = max(1.0h - depth * ${(1 / 0.48).toFixed(5)}h, 0.0h);
    let r2 = mix(0.1225h, 0.1478h, dark) + tone * mix(-0.0184h, -0.069h, dark);
    let r3 = mix(0.0442h, 0.019h, dark) + tone * mix(-0.087h, 0.0065h, dark);
    let r4 = mix(-0.1476h, -0.0743h, dark) + tone * mix(0.0954h, 0.0941h, dark);
    acc += narrow * v2 * r2 + narrow * v8 * r3 + contour * r4;
  }
  return f32(acc);
}
`)

const regularResponseTunedF16 = wgslFn(`
fn regularResponseTunedF16(
  detailIn: vec3<f32>, wideIn: vec3<f32>, darkIn: f32,
  faceIn: vec4<f32>, panelIn: vec2<f32>, panelMixIn: f32
) -> vec4<f32> {
  let detail = vec3<f16>(detailIn);
  let wide = vec3<f16>(wideIn);
  let dark = f16(darkIn);
  let delta = detail - wide;
  let body = wide + delta * 0.275h + abs(delta) * mix(0.22h, -0.22h, dark);
  let luma = dot(body, vec3<f16>(0.2126h, 0.7152h, 0.0722h));
  let luma2 = luma * luma;
  let gain = mix(
    vec3<f16>(0.988h, 0.952h, 0.979h) + vec3<f16>(-0.076h, 0.028h, -0.045h) * luma,
    vec3<f16>(1.317h, 1.256h, 1.314h) + vec3<f16>(-0.427h, -0.351h, -0.429h) * luma,
    dark,
  );
  let f = vec4<f16>(faceIn);
  let chroma = (body - vec3<f16>(luma)) * gain * f.w;
  let button = luma2 * f.x + luma * f.y + f.z;
  var tone = button;
  if (panelMixIn > 0.0001) {
    let pn = vec2<f16>(panelIn);
    tone = mix(button, luma * pn.x + pn.y, f16(panelMixIn));
  }
  return vec4<f32>(vec3<f32>(chroma), f32(tone));
}
`)

const regularResponseDefaultF16 = wgslFn(`
fn regularResponseDefaultF16(detailIn: vec3<f32>, wideIn: vec3<f32>, darkIn: f32, panelMixIn: f32) -> vec4<f32> {
  let detail = vec3<f16>(detailIn);
  let wide = vec3<f16>(wideIn);
  let dark = f16(darkIn);
  let delta = detail - wide;
  let body = wide + delta * 0.275h + abs(delta) * mix(0.22h, -0.22h, dark);
  let luma = dot(body, vec3<f16>(0.2126h, 0.7152h, 0.0722h));
  let luma2 = luma * luma;
  let gain = mix(
    vec3<f16>(0.988h, 0.952h, 0.979h) + vec3<f16>(-0.076h, 0.028h, -0.045h) * luma,
    vec3<f16>(1.317h, 1.256h, 1.314h) + vec3<f16>(-0.427h, -0.351h, -0.429h) * luma,
    dark,
  );
  let chroma = (body - vec3<f16>(luma)) * gain;
  let lightTone = luma2 * -0.034h + luma * 0.506h + ${(133 / 255).toFixed(5)}h;
  let darkTone = luma2 * -0.39h + luma * 0.99h + ${(32 / 255).toFixed(5)}h;
  let controlTone = mix(lightTone, darkTone, dark);
  var tone = controlTone;
  if (panelMixIn > 0.0001) {
    let panelTone = mix(luma * ${(118 / 255).toFixed(5)}h + ${(136 / 255).toFixed(5)}h, luma * ${(90 / 255).toFixed(5)}h + ${(32 / 255).toFixed(5)}h, dark);
    tone = mix(controlTone, panelTone, f16(panelMixIn));
  }
  return vec4<f32>(vec3<f32>(chroma), f32(tone));
}
`)

// Equal-weight samples of a 2D Gaussian, fixed in control space to avoid temporal noise.
const wideOffsets = Array.from({ length: 32 }, (_, i) => {
  const radius = Math.sqrt(-2 * Math.log(1 - (i + 0.5) / 32))
  const angle = i * Math.PI * (3 - Math.sqrt(5))
  return [radius * Math.cos(angle), radius * Math.sin(angle)]
})

export const iconFaceLimit = .296
export const cardFaceLimit = .12
export const textFaceLimit = .135
export const keycapFaceLimit = .075

// Icon-only lenses use the existing 3:1 target. Small text and the translucent
// keycap need separate ceilings to clear 4.5:1 with their actual painted ink.
// Scale in linear light so bright saturated backdrops retain their hue.
export function whiteInkFace(rgb: N, distance: N, limit: N, tuning: RegularUniforms, at: N): N {
  return Fn(() => {
    const rgbV = vec3(rgb).toVar()
    const out = vec3(rgbV).toVar()
    const blend = clamp(distance.negate().sub(1), 0, 1).mul(tuning.inkResponse ?? 1).toVar()
    // Skip EOTF/OETF pow() calls and exposure lookup on perimeter pixels where blend == 0.
    If(blend.greaterThan(0.001), () => {
      if (tuning.exposure) {
        const pair = tuning.exposure(at).toVar()
        const delta = pair.x.sub(pair.y).toVar()
        // When scene brightness is steady (|delta| < 1e-4, ~95% of frames), adapted === linear:
        // evaluate sRGBTransferEOTF (3x pow(2.4)) once instead of twice. When adapting, defer
        // the second sRGBTransferEOTF(rgbV) until luminance actually exceeds limit.
        If(delta.abs().lessThan(1e-4), () => {
          const linear: N = (sRGBTransferEOTF(rgbV) as N).toVar()
          const lum = dot(linear, vec3(.2126, .7152, .0722)).toVar()
          If(lum.greaterThan(limit), () => {
            const safe: N = sRGBTransferOETF(linear.mul(limit.div(lum)))
            out.assign(mix(rgbV, safe, blend))
          })
        }).Else(() => {
          const slope = pair.x.add(pair.y).mul(tuning.face.x).add(tuning.face.y)
          const adapted: N = sRGBTransferEOTF(clamp(rgbV.add(delta.mul(slope)), 0, 1))
          const lum = dot(adapted, vec3(.2126, .7152, .0722)).toVar()
          If(lum.greaterThan(limit), () => {
            const linear: N = (sRGBTransferEOTF(rgbV) as N).toVar()
            const safe: N = sRGBTransferOETF(linear.mul(limit.div(lum)))
            out.assign(mix(rgbV, safe, blend))
          })
        })
      } else {
        const linear: N = (sRGBTransferEOTF(rgbV) as N).toVar()
        const lum = dot(linear, vec3(.2126, .7152, .0722)).toVar()
        // Guard sRGBTransferOETF (3x pow(1/2.4)) behind luminance > limit, matching lobby.frag.glsl.
        If(lum.greaterThan(limit), () => {
          const safe: N = sRGBTransferOETF(linear.mul(limit.div(lum)))
          out.assign(mix(rgbV, safe, blend))
        })
      }
    })
    return out
  })()
}

export interface RegularUniforms {
  inkResponse?: N
  frost?: N // Share of blur, 0 to 1. At 0 the face reads only the sharp refracted scene.
  exposure?: (at: N) => N // Smoothed and current backdrop luminance
  face: N // Quadratic transfer, linear term, offset and saturation
  panel: N // Panel slope and offset
  edges: N // Rim, hairline and pressed brightness
}

export function regularGlass(halfSize: N, distance: N, normal: N, screen: N, size: N, dark: N, sample: (uv: N) => N, filtered?: (uv: N, width: N) => N, blurred?: (uv: N) => N, panel?: N, tuning?: RegularUniforms, knownInvSize?: N): N {
  return Fn((_: unknown[], builder: N) => {
    const useF16 = useShaderF16(builder)
    if (useF16) enableF16(builder)
    const radius = min(halfSize.x, halfSize.y).toVar()
    const depth = max(distance.negate(), 0).toVar()
    // Phase of the 32-point native grating, unwrapped from the undistorted centre.
    const small = clamp(float(30).sub(radius).mul(1 / 6), 0, 1).toVar()
    const reach = radius.mul(mix(.767, 1.4, small)).toVar()
    // Skip refraction pow() and UV offset inside flat card interiors where depth >= reach (shift == 0).
    // When a pre-blurred backdrop is supplied, invSize is only needed on refracted border pixels.
    const invSize = blurred ? null : (knownInvSize ?? vec2(1).div(size)).toVar()
    const at = vec2(screen).toVar()
    If(depth.lessThan(reach), () => {
      const absNy = normal.y.abs().toVar()
      const amplitude = mix(.743, float(.832).add(absNy.mul(.044)), small)
      const power = mix(4.28, float(8.75).sub(absNy.mul(.34)), small)
      const shift = radius.mul(amplitude).mul(float(1).sub(depth.div(reach)).pow(power))
      const borderInvSize = invSize ?? (knownInvSize ?? vec2(1).div(size))
      at.assign(clamp(screen.sub(normal.mul(shift).mul(borderInvSize)), 0, 1))
    })
    const detail = (filtered ? filtered(at, float(1.15)) : sample(at)).toVar()
    const wide = vec3(0).toVar()
    if (blurred && tuning?.frost) {
      const frost = tuning.frost
      wide.assign(detail)
      If(frost.greaterThan(0.001), () => { wide.assign(mix(detail, blurred(screen), frost)) })
    } else if (blurred) {
      wide.assign(blurred(screen))
    } else if (filtered) {
      // Four broad footprint samples approximate the second moment of the native
      // 15.5 point Gaussian. Width describes one mip texel in logical pixels.
      const step11 = invSize!.mul(11).toVar()
      for (const x of [-1, 1]) for (const y of [-1, 1]) {
        wide.addAssign(filtered(clamp(screen.add(vec2(x, y).mul(step11)), 0, 1), float(24)))
      }
      wide.mulAssign(0.25)
    } else {
      const step15 = invSize!.mul(15.5).toVar()
      for (const [x, y] of wideOffsets) {
        wide.addAssign(sample(clamp(screen.add(vec2(x, y).mul(step15)), 0, 1)))
      }
      wide.mulAssign(1 / wideOffsets.length)
    }
    const resp = regularResponse(detail, wide, dark, panel, tuning)
    const tone = resp.tone.toVar()
    const chroma = resp.chroma
    // Rim highlights decay exponentially from the perimeter: skip both exp() calls inside deep panel interiors
    // and skip axis-orthogonal exp() calls along flat horizontal/vertical card edges.
    const rim = float(0).toVar()
    const rimActive = tuning ? depth.lessThan(35).and(tuning.edges.x.greaterThan(0.001)) : depth.lessThan(35)
    If(rimActive, () => {
      if (useF16) {
        rim.assign(regularRimF16({ depthIn: depth, normalYIn: normal.y, darkIn: dark, toneIn: tone }))
      } else {
        const vertical = normal.y.abs().toVar()
        const v2 = vertical.mul(vertical).toVar()
        const v4 = v2.mul(v2).toVar()
        const response = (light: number, lightSlope: number, night: number, nightSlope: number) =>
          mix(light, night, dark).add(tone.mul(mix(lightSlope, nightSlope, dark)))
        const acc = float(0).toVar()
        If(v2.lessThan(0.999), () => {
          acc.assign(depth.mul(-.2).exp().mul(float(1).sub(v2)).mul(response(.0007, -.028, .0031, -.0344)))
        })
        If(depth.lessThan(18.5).and(v4.greaterThan(0.001)), () => {
          acc.addAssign(depth.mul(-.5).exp().mul(v4).mul(response(.101, -.0911, .0909, -.0779)))
        })
        If(depth.lessThan(1.2), () => {
          const v8 = v4.mul(v4)
          const narrow = max(float(1).sub(depth.mul(1 / 1.17)), 0).toVar()
          const contour = max(float(1).sub(depth.mul(1 / .48)), 0)
          acc.addAssign(narrow.mul(v2).mul(response(.1225, -.0184, .1478, -.069))
            .add(narrow.mul(v8).mul(response(.0442, -.087, .019, .0065)))
            .add(contour.mul(response(-.1476, .0954, -.0743, .0941))))
        })
        rim.assign(acc)
      }
    })
    return clamp(vec3(tone.add(tuning ? rim.mul(tuning.edges.x) : rim)).add(chroma), 0, 1)
  })()
}

// Shared by the folded edge and the flat interior of a card.
export function regularResponse(detail: N, wide: N, dark: N, panel?: N, tuning?: RegularUniforms): { tone: N; chroma: N } {
  const packed = (Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      if (tuning) {
        return regularResponseTunedF16({
          detailIn: detail, wideIn: wide, darkIn: dark,
          faceIn: tuning.face, panelIn: tuning.panel, panelMixIn: panel ?? float(0),
        })
      }
      return regularResponseDefaultF16({
        detailIn: detail, wideIn: wide, darkIn: dark, panelMixIn: panel ?? float(0),
      })
    }
    const delta = detail.sub(wide).toVar()
    const body = wide.add(delta.mul(0.275)).add(delta.abs().mul(mix(0.22, -0.22, dark))).toVar()
    const luma = dot(body, vec3(.2126, .7152, .0722)).toVar()
    const luma2 = luma.mul(luma).toVar()
    const gain = mix(vec3(.988, .952, .979).add(vec3(-.076, .028, -.045).mul(luma)),
      vec3(1.317, 1.256, 1.314).add(vec3(-.427, -.351, -.429).mul(luma)), dark)
    const chroma = body.sub(luma).mul(gain)
    if (tuning) {
      const f = tuning.face
      const button = luma2.mul(f.x).add(luma.mul(f.y)).add(f.z)
      const tone = panel ? mix(button, luma.mul(tuning.panel.x).add(tuning.panel.y), panel) : button
      return vec4(chroma.mul(f.w), tone)
    }
    // Native neutral fields from RGB 0 to 255, captured in both appearances.
    const lightTone = luma2.mul(-.034).add(luma.mul(.506)).add(133 / 255)
    const darkTone = luma2.mul(-.39).add(luma.mul(.99)).add(32 / 255)
    const controlTone = mix(lightTone, darkTone, dark)
    // Large Regular panel over native black and white fields, in both appearances.
    const tone = panel
      ? mix(controlTone, mix(luma.mul(118 / 255).add(136 / 255), luma.mul(90 / 255).add(32 / 255), dark), panel)
      : controlTone
    return vec4(chroma, tone)
  })() as N).toVar()
  return { tone: packed.w, chroma: packed.xyz }
}
