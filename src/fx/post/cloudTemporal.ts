import {
  AlwaysDepth, DepthTexture, HalfFloatType, Node, NodeMaterial, NodeUpdateType,
  QuadMesh, RendererUtils, RenderTarget, Vector2,
} from 'three/webgpu'
import {
  Fn, If, abs, clamp, dot, float, fract, frameId, getScreenPositionFromClip, getViewPosition,
  interleavedGradientNoise, inverseSqrt, max, min, mix, passTexture, screenCoordinate,
  texture, uniform, uv, vec2, vec4,
} from 'three/tsl'
import type { CloudInputs } from '../../world/Environment'
import { deckThickness, strataFor } from './cloudLook'
import { postCloudBase, postCloudBillow, postCloudDepth, postCloudTemporalBlend } from './params'

type N = any
type CameraNodes = { projInv: N; prevClipFromView: N; camPos: N; camWorld: N }

export function cloudMarchJitter(): N {
  return fract(interleavedGradientNoise(screenCoordinate).add(float(frameId.mod(4096)).mul(0.61803398875)))
}

// Store linear eye depth in the history depth attachment. Saturation denotes distant sky.
const depthRange = 32000
const invDepthRange = 1 / depthRange

export function compatibleCloudDepth(previous: N, expected: N): N {
  return abs(previous.sub(expected)).lessThan(max(1, expected.mul(0.025)))
}

export function clipCloudHistory(history: N, mean: N, secondMoment: N): N {
  const sigma = max(secondMoment.sub(mean.mul(mean)), 0).sqrt().toVar()
  return clamp(history, mean.sub(sigma), mean.add(sigma))
}

export class CloudTemporal extends Node {
  static get type(): string { return 'CloudTemporal' }
  readonly updateBeforeType = NodeUpdateType.FRAME
  readonly outputTexture: N
  private readonly targets = [new RenderTarget(), new RenderTarget()]
  private readonly material = new NodeMaterial()
  private readonly quad = new QuadMesh(this.material)
  private readonly size = new Vector2()
  private readonly valid = uniform(0)
  private readonly weight = uniform(0)
  private readonly altitude = uniform(0)
  private readonly invSize = uniform(new Vector2(1, 1))
  private readonly history: N
  private readonly historyDepth: N
  private state = {}
  private read = 0
  private initialized = false

  constructor(private readonly current: N, private readonly depth: N, private readonly camera: CameraNodes, private readonly scale: number, private readonly clouds: CloudInputs) {
    super('vec4')
    for (const rt of this.targets) {
      rt.texture.type = HalfFloatType
      rt.depthTexture = new DepthTexture(1, 1)
    }
    this.history = texture(this.targets[0].texture)
    this.historyDepth = texture(this.targets[0].depthTexture!)
    this.outputTexture = passTexture(this as never, this.targets[1].texture)
    this.material.name = 'Cloud temporal resolve'
    this.material.depthFunc = AlwaysDepth
  }

  resetHistory(): void { this.initialized = false }

  updateBefore(frame: N): undefined {
    const renderer = frame.renderer
    renderer.getDrawingBufferSize(this.size)
    const w = Math.max(1, Math.floor(this.size.x * this.scale)), h = Math.max(1, Math.floor(this.size.y * this.scale))
    let resized = false
    for (const rt of this.targets) {
      if (rt.width !== w || rt.height !== h) { rt.setSize(w, h); resized = true }
    }
    if (resized) {
      this.resetHistory()
      ;(this.invSize.value as Vector2).set(1 / w, 1 / h)
    }
    const previous = this.targets[this.read], next = this.targets[1 - this.read]
    const strata = strataFor(this.clouds.look ?? 2, this.clouds.atmosphere)
    this.altitude.value = postCloudBase.value * (0.5 + this.clouds.elevation)
      + deckThickness(postCloudDepth.value, strata, postCloudBillow.value) * 0.5
    this.valid.value = Number(this.initialized)
    this.weight.value = postCloudTemporalBlend.value
    this.history.value = previous.texture
    this.historyDepth.value = previous.depthTexture
    this.state = RendererUtils.resetRendererState(renderer, this.state as never)
    try {
      renderer.setRenderTarget(next)
      this.quad.render(renderer)
      this.outputTexture.value = next.texture
      this.read = 1 - this.read
      this.initialized = true
    } finally { RendererUtils.restoreRendererState(renderer, this.state as never) }
  }

  setup(builder: N): N {
    this.current.build(builder)
    this.depth.build(builder)
    const p = uv()
    const view: N = getViewPosition(p, this.depth.sample(p).level(0).r, this.camera.projInv)
    this.material.depthNode = clamp(view.z.negate().mul(invDepthRange), 0, 1)
    this.material.fragmentNode = Fn(() => {
      const now = this.current.sample(p).level(0).toVar()
      const result = now.toVar()
      If(this.valid.greaterThan(0).and(this.weight.greaterThan(0)), () => {
        const viewPos = view.toVar()
        const viewSq = dot(viewPos, viewPos).toVar()
        const invSceneDist = inverseSqrt(max(viewSq, 1e-12)).toVar()
        const sceneDistance = viewSq.mul(invSceneDist).toVar()
        const viewRay = viewPos.mul(invSceneDist).toVar()
        const worldY = this.camera.camWorld.mul(vec4(viewRay, 0)).y.toVar()
        const distance = sceneDistance.min(10000).toVar()
        const reusedScenePos = sceneDistance.lessThanEqual(10000).select(float(1), float(0)).toVar()
        If(abs(worldY).greaterThan(0.001), () => {
          const planeDistance = this.altitude.sub(this.camera.camPos.y).div(worldY).toVar()
          If(planeDistance.greaterThan(1).and(planeDistance.lessThan(distance)), () => {
            distance.assign(planeDistance)
            reusedScenePos.assign(0)
          })
        })
        const clip = this.camera.prevClipFromView.mul(vec4(viewRay.mul(distance), 1)).toVar()
        const prevUv = getScreenPositionFromClip(clip).toVar()
        const validUv = prevUv.x.greaterThanEqual(0).and(prevUv.y.greaterThanEqual(0))
          .and(prevUv.x.lessThanEqual(1)).and(prevUv.y.lessThanEqual(1))
        If(clip.w.greaterThan(0).and(validUv), () => {
          // On ground/terrain pixels closer than the cloud deck (~50-70% of screen), viewRay * distance === viewPos,
          // so clip.w is already the expected previous depth without a second mat4 * vec4 multiply.
          const expected = min(clip.w, depthRange).toVar()
          If(reusedScenePos.lessThan(0.5), () => {
            expected.assign(min(this.camera.prevClipFromView.mul(vec4(viewPos, 1)).w, depthRange))
          })
          const previous = this.historyDepth.sample(prevUv).level(0).r.mul(depthRange)
          If(compatibleCloudDepth(previous, expected), () => {
            const step = this.invSize.toVar()
            const uLo = p.x.sub(step.x).toVar(), uHi = p.x.add(step.x).toVar()
            const vLo = p.y.sub(step.y).toVar(), vHi = p.y.add(step.y).toVar()
            const xs = [uLo, p.x, uHi] as const
            const ys = [vLo, p.y, vHi] as const
            const sum = now.toVar(), squares = now.mul(now).toVar()
            for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) {
              if (x === 1 && y === 1) continue
              const tap = this.current.sample(vec2(xs[x], ys[y])).level(0).toVar()
              sum.addAssign(tap)
              squares.addAssign(tap.mul(tap))
            }
            // When the 3x3 neighborhood is completely empty (~75-80% of screen: foreground terrain and
            // clear sky), mean == 0 and sigma == 0 so clipCloudHistory clamps history to 0: skip
            // history.sample(), vec4 sqrt(), clamp(), and mix().
            If(max(sum.a, max(sum.r, max(sum.g, sum.b))).greaterThan(0.0001), () => {
              const mean = sum.mul(1 / 9).toVar()
              const history = clipCloudHistory(this.history.sample(prevUv).level(0), mean, squares.mul(1 / 9))
              result.assign(mix(now, history, this.weight))
            })
          })
        })
      })
      return result
    })()
    return this.outputTexture
  }

  dispose(): void {
    for (const rt of this.targets) rt.dispose()
    this.material.dispose()
    super.dispose()
  }
}
