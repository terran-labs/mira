import { Break, Fn, If, Loop, abs, clamp, dot, float, mix, rtt, texture, uniform, uv, vec2, vec3, vec4, wgslFn } from 'three/tsl'

import { enableF16, useShaderF16 } from '../core/shaderF16'
import { glassBlurTaps } from './gaussianKernel'

import { tintAdaptation } from './tintAdaptation'

type N = any

// Compile-time weighted 13-tap display-space Gaussian sum in hardware f16 (weights sum to 1, inputs in [0, 1]).
const glassBlurSumF16 = wgslFn(`
fn glassBlurSumF16(${glassBlurTaps.map((_, i) => `t${i} : vec3<f32>`).join(', ')}) -> vec3<f32> {
  let sum = ${glassBlurTaps.map((t, i) => `vec3<f16>(t${i}) * ${t.weight.toFixed(6)}h`).join(' + ')};
  return vec3<f32>(sum);
}
`)

export interface GlassBlurCull {
  bounds: N
  boxes?: N
  surfaceCount?: N
}

/** Display-space backdrop. The host supplies the scene colour at a two-point
 * footprint. Both partial-resolution targets are reused until the viewport changes. */
export function createGlassGaussian(source: (at: N) => N, viewport: N, widthScale?: N, cull?: N | GlassBlurCull) {
  const bounds: N | undefined = cull && typeof cull === 'object' && 'bounds' in cull ? cull.bounds : cull
  const boxes: N | undefined = cull && typeof cull === 'object' && 'boxes' in cull ? cull.boxes : undefined
  const surfaceCount: N | undefined = cull && typeof cull === 'object' && 'surfaceCount' in cull ? cull.surfaceCount : undefined
  const points = viewport.xy.max(vec2(1))
  // 1 / (points / widthScale) === widthScale / points: eliminates one vec2 division per pixel in both blur passes.
  const invSize = (widthScale ? vec2(widthScale) : vec2(1)).div(points)
  function pass(sample: (at: N) => N, horizontalAxis: boolean) {
    const body = (builder?: N) => {
      const uvCur = uv().toVar()
      const stepScalar = (horizontalAxis ? invSize.x : invSize.y).toVarying(horizontalAxis ? 'vGlassBlurStepX' : 'vGlassBlurStepY')
      const samples: N[] = []
      for (let i = 0; i < glassBlurTaps.length; i++) {
        const tap = glassBlurTaps[i]
        const at = tap.offset === 0
          ? uvCur
          : horizontalAxis
            ? vec2(clamp(uvCur.x.add(stepScalar.mul(tap.offset)), 0, 1), uvCur.y)
            : vec2(uvCur.x, clamp(uvCur.y.add(stepScalar.mul(tap.offset)), 0, 1))
        samples.push(sample(at))
      }
      if (builder && useShaderF16(builder)) {
        enableF16(builder)
        const args: Record<string, N> = {}
        for (let i = 0; i < samples.length; i++) args[`t${i}`] = samples[i]
        return glassBlurSumF16(args) as N
      }
      let value: N = null
      for (let i = 0; i < samples.length; i++) {
        const term = samples[i].mul(glassBlurTaps[i].weight)
        value = value ? value.add(term) : term
      }
      return value ?? vec3(0)
    }
    if (!bounds) return Fn((_: unknown[], builder: N) => body(builder))()
    // Skip the 13-tap blur (and 13x ACES tone-mapping in horizontal) outside the active glass
    // surfaces + blur kernel reach (48 pt * widthScale + 24 pt margin). Checking individual glass
    // boxes after the union AABB skips ~65-85% of the blur targets across the open driving center
    // even when HUD buttons sit in opposite corners of a phone screen.
    return Fn((_: unknown[], builder: N) => {
      const out = vec3(0).toVar()
      const pixel = uv().mul(points).toVar()
      const reach = (widthScale ? widthScale.mul(52) : float(52)).add(24).toVar()
      const padX = float(24)
      const padY = horizontalAxis ? reach : float(24)
      If(pixel.x.greaterThanEqual(bounds.x.sub(padX)).and(pixel.x.lessThanEqual(bounds.z.add(padX)))
        .and(pixel.y.greaterThanEqual(bounds.y.sub(padY)).and(pixel.y.lessThanEqual(bounds.w.add(padY)))), () => {
        if (boxes && surfaceCount) {
          const hit = float(0).toVar()
          Loop(surfaceCount, ({ i }: { i: N }) => {
            const box: N = boxes.element(i)
            If(box.z.greaterThan(0)
              .and(abs(pixel.x.sub(box.x)).lessThanEqual(box.z.add(padX)))
              .and(abs(pixel.y.sub(box.y)).lessThanEqual(box.w.add(padY))), () => {
              hit.assign(1)
              Break()
            })
          })
          If(hit.greaterThan(0.5), () => {
            out.assign(body(builder))
          })
        } else {
          out.assign(body(builder))
        }
      })
      return out
    })()
  }
  const horizontalRgb = pass(source, true)
  const horizontal = rtt(vec4(horizontalRgb, 1), 1, 1, { depthBuffer: false })
  const verticalRgb = pass(at => horizontal.sample(at).rgb, false).toVar()
  const luma = vec3(.2126, .7152, .0722)
  const step = uniform(1)
  const vertical = rtt(vec4(verticalRgb, mix(horizontal.sample(uv()).a, dot(verticalRgb, luma), step)), 1, 1, { depthBuffer: false })
  // Carry the preceding frame through the horizontal target. Only its alpha
  // has memory. RGB still follows the live scene on both blur draws.
  horizontal.node = vec4(horizontalRgb, texture(vertical.value, uv()).a)
  let last = 0
  horizontal.name = 'Glass horizontal blur'
  vertical.name = 'Glass vertical blur'
  let width = 0, height = 0
  return {
    passes: [horizontal, vertical],
    // Schedule the horizontal draw on the composite before the vertical
    // target is bound and cleared. Its alpha reads the previous vertical draw.
    sample: (at: N): N => mix(horizontal.sample(at).rgb, vertical.sample(at).rgb, 1),
    exposure(at: N) {
      const sample = vertical.sample(at).toVar()
      return vec2(sample.a, dot(sample.rgb, luma))
    },
    update(w: number, h: number, active: boolean) {
      const sameSize = w === width && h === height
      if (!active && !last && sameSize) {
        if (horizontal.autoUpdate) horizontal.autoUpdate = vertical.autoUpdate = false
        return
      }
      horizontal.autoUpdate = vertical.autoUpdate = active
      const now = performance.now()
      step.value = last && sameSize ? tintAdaptation(now - last) : 1
      last = active ? now : 0
      if (sameSize) return
      width = w
      height = h
      const qw = Math.max(1, Math.ceil(w * 0.25))
      const qh = Math.max(1, Math.ceil(h * 0.25))
      horizontal.setSize(qw, qh)
      vertical.setSize(qw, qh)
    },
    dispose() { horizontal.dispose(); vertical.dispose() },
  }
}
