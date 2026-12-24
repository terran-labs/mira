import { Vector2 } from 'three/webgpu'
import { Break, Fn, If, Loop, abs, clamp, dot, float, mix, rtt, texture, uniform, uniformArray, uv, vec2, vec3, vec4 } from 'three/tsl'
import { deferTextureDispose } from '../core/textureLifecycle'

import { glassBlurTaps } from './gaussianKernel'

import { tintAdaptation } from './tintAdaptation'

type N = any

// Pre-baked bilinear 13-tap display-space Gaussian kernel (x = offset in points, y = normalized weight).
const glassBlurTapVecs = glassBlurTaps.map(t => new Vector2(t.offset, t.weight))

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
  const tapsU = uniformArray(glassBlurTapVecs, 'vec2')
  function pass(sample: (at: N) => N, horizontalAxis: boolean) {
    const body = () => {
      const uvCur = uv().toVar()
      const stepScalar = (horizontalAxis ? invSize.x : invSize.y).toVarying(horizontalAxis ? 'vGlassBlurStepX' : 'vGlassBlurStepY')
      const sum = vec3(0).toVar()
      Loop(glassBlurTaps.length, ({ i }: { i: N }) => {
        const tap: N = tapsU.element(i)
        const offset = tap.x as ReturnType<typeof float>
        const weight = tap.y as ReturnType<typeof float>
        const at = horizontalAxis
          ? vec2(clamp(uvCur.x.add(stepScalar.mul(offset)), 0, 1), uvCur.y)
          : vec2(uvCur.x, clamp(uvCur.y.add(stepScalar.mul(offset)), 0, 1))
        sum.addAssign(sample(at).mul(weight))
      })
      return sum
    }
    if (!bounds) return Fn(() => body())()
    // Skip the 13-tap blur (and 13x ACES tone-mapping in horizontal) outside the active glass
    // surfaces + blur kernel reach (48 pt * widthScale + 24 pt margin). Checking individual glass
    // boxes after the union AABB skips ~65-85% of the blur targets across the open driving center
    // even when HUD buttons sit in opposite corners of a phone screen.
    return Fn(() => {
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
            out.assign(body())
          })
        } else {
          out.assign(body())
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
  let width = 0, height = 0, disposed = false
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
      if (disposed) return
      const safeW = Number.isFinite(w) && w > 0 ? w : 1
      const safeH = Number.isFinite(h) && h > 0 ? h : 1
      const sameSize = safeW === width && safeH === height
      if (!active && !last && sameSize) {
        if (horizontal.autoUpdate) horizontal.autoUpdate = vertical.autoUpdate = false
        return
      }
      horizontal.autoUpdate = vertical.autoUpdate = active
      const now = performance.now()
      step.value = last && sameSize ? tintAdaptation(now - last) : 1
      last = active ? now : 0
      if (sameSize) return
      width = safeW
      height = safeH
      const qw = Math.max(1, Math.ceil(safeW * 0.25))
      const qh = Math.max(1, Math.ceil(safeH * 0.25))
      horizontal.setSize(qw, qh)
      vertical.setSize(qw, qh)
    },
    dispose() {
      if (disposed) return
      disposed = true
      horizontal.autoUpdate = vertical.autoUpdate = false
      deferTextureDispose(horizontal)
      deferTextureDispose(vertical)
    },
  }
}
