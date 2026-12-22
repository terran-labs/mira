/**
 * Contact shadows (issue 488): a short march in view space from each surface toward the sun,
 * against the half resolution prepass's depth, written for this game in place of three's stock
 * SSSNode. The rules, the reasons the stock node speckled the ground, and a CPU copy of this
 * march for the tests are in contactShadowModel.ts; the two are written step for step alike.
 *
 * What it keeps true:
 *   - Flat and gently curved ground never shadows itself: each sample's depth is the farthest
 *     of the four texels around it, and the ray starts a little off the surface along its
 *     normal, with a depth tolerance that grows with distance.
 *   - No pattern is fixed to the screen: with the temporal filter on, each pixel's first sample
 *     moves along the ray on every frame and the filter averages it; with it off, every pixel
 *     samples the middles of its steps.
 *   - Nothing ends on a hard line: the shadow fades out with distance, at the screen's edges and
 *     as a surface turns from the light.
 *   - It costs nothing when it cannot be seen: PostChain skips the pass while its strength is
 *     zero (the sun below or low on the horizon, or post.contact at 0), and a pixel past the
 *     fade distance or turned from the light marches nothing.
 *
 * The quad's shader is built once per renderer and depth convention. Scene materials that read
 * the result call setup again as they compile; those calls return the same texture and leave
 * the quad alone, so nothing is rebuilt in play.
 */
import { Node, NodeMaterial, NodeUpdateType, QuadMesh, RedFormat, RenderTarget, RendererUtils, UnsignedByteType, Vector2, type Camera, type DirectionalLight, type NodeBuilder } from 'three/webgpu'
import {
  Break, Fn, If, Loop, clamp, dot, float, floor, getScreenPositionFromClip, getViewPosition, int, interleavedGradientNoise, isBackgroundDepth,
  ivec2, lightPosition, lightTargetPosition, max, min, mix, passTexture, perspectiveDepthToViewZ, projectionDepth, reference, screenCoordinate,
  smoothstep, textureSize, uniform, uv, vec2, vec4,
} from 'three/tsl'
import { CONTACT } from './contactShadowModel'
import { deferTextureDispose } from '../../core/textureLifecycle'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const _idleMaterial = /*@__PURE__*/ new NodeMaterial()
const _quad = /*@__PURE__*/ new QuadMesh(_idleMaterial)
const _size = /*@__PURE__*/ new Vector2()
let _state: N

export interface ContactShadowOptions {
  /** The temporal filter averages frames: move each pixel's samples every frame. */
  temporal: boolean
  /** While the screen is covered (entry, a quality change) the march is drawn whatever its
   * strength, so its pipeline is built before the sun first shows it. */
  covered?: () => boolean
  /** Field diagnostics, from post.debug 4 to 9 (CONTACT_DEBUG). 0 builds the shipped march and
   * nothing else; any other value builds a different shader, chosen when the graph is built. */
  debug?: number
}

/**
 * What the march writes to its target instead of its shadow, for post.debug 4 to 9 (seen through
 * the contact buffer view). White is 1. Each tells one of the march's inputs apart in one frame.
 */
export const CONTACT_DEBUG = {
  /** Mid grey on every surface: the target reaches the debug view at all. */
  constant: 1,
  /** N.L, the surface's facing to the sun: white faces it, black is turned from it. */
  facing: 2,
  /** The view space normal's y, 0.5 + y / 2: ground seen from a chase camera reads light grey. */
  normalY: 3,
  /** 1 - weight (facing, distance fade and strength): dark where the march runs. */
  weight: 4,
  /** Black on any hit, ignoring weight and edges: whether the depth test finds occluders. */
  hit: 5,
  /** Distance over post.contactFar: the depth reconstruction, a smooth ramp away from the camera. */
  distance: 6,
} as const


export class ContactShadowNode extends Node {
  static get type(): string { return 'ContactShadowNode' }

  /** Shadow strength, 0 to 1. PostChain folds in the sun's height and post.contact. */
  readonly strength = uniform(0)
  /** Ray length toward the light, metres (post.contactLength). */
  readonly rayLength = uniform(0.5)
  /** Samples along the ray (post.contactSteps). */
  readonly steps = uniform(12)
  /** Distance by which the shadow has faded out, metres (post.contactFar). */
  readonly far = uniform(60)
  /** Occluder thickness close to the camera, metres (post.contactThickness). */
  readonly thickness = uniform(0.3)
  /** Start offset along the normal, metres per metre of distance (post.contactBias). */
  readonly normalBias = uniform(0.002)
  /** The march's target size against the drawing buffer; must match the prepass's. */
  resolutionScale = 0.5

  private readonly temporal: N
  private readonly frame = uniform(0)
  private frameCount = 0
  private readonly viewMatrix: N
  private readonly projection: N
  private readonly projectionInverse: N
  private readonly near: N
  private readonly farPlane: N
  private readonly target = new RenderTarget(1, 1, { depthBuffer: false, format: RedFormat, type: UnsignedByteType })
  /** Named and keyed as three's SSSNode was: covered entry (src/core/coveredPipelines.ts) finds a
   * post quad by its `_material` and requests its pipeline while the screen is covered, and on
   * WebGL finishes the link of a quad named 'SSS' before a target change can delete it. */
  private readonly _material = new NodeMaterial()
  private readonly texture: N
  private built?: { renderer: unknown; reversed: boolean; log: boolean; system: number }
  private warmed = false
  private readonly diagnostic: number
  private reversed = false
  private readonly covered: () => boolean

  constructor(private readonly depthNode: N, private readonly normalNode: N, private readonly camera: Camera, private readonly light: DirectionalLight, options: ContactShadowOptions) {
    super('float')
    this.updateBeforeType = NodeUpdateType.FRAME
    this.temporal = uniform(options.temporal ? 1 : 0)
    this.covered = options.covered ?? (() => false)
    this.diagnostic = options.debug ?? 0
    this.viewMatrix = uniform(camera.matrixWorldInverse)
    this.projection = uniform(camera.projectionMatrix)
    this.projectionInverse = uniform(camera.projectionMatrixInverse)
    this.near = reference('near', 'float', camera)
    this.farPlane = reference('far', 'float', camera)
    this.target.texture.name = 'Contact shadows'
    this._material.name = 'SSS'
    this.texture = passTexture(this as never, this.target.texture)
  }

  getTextureNode(): N { return this.texture }

  setSize(width: number, height: number): void {
    // PassNode sizes the prepass the same way, so each texel here is one texel there.
    this.target.setSize(Math.max(1, Math.floor(width * this.resolutionScale)), Math.max(1, Math.floor(height * this.resolutionScale)))
  }

  /** Whether this frame draws the march: always until it has been drawn once and while the
   * screen is covered; otherwise only while its strength is above zero (the sun is up and
   * post.contact is on). A skipped frame leaves the target stale, and PostChain's contactActive
   * keeps every reader from looking at it. */
  shouldDraw(): boolean {
    return !this.warmed || this.covered() || this.strength.value > 0.001
  }

  override updateBefore(frame: N): undefined {
    if (!this.shouldDraw()) return undefined
    this.warmed = true
    const renderer = frame.renderer
    _state = RendererUtils.resetRendererState(renderer, _state)
    try {
      const size = renderer.getDrawingBufferSize(_size)
      this.setSize(size.width, size.height)
      this.frameCount = (this.frameCount + 1) % CONTACT.frameCycle
      this.frame.value = this.frameCount
      _quad.material = this._material
      _quad.name = 'SSS'
      renderer.setClearColor(0xffffff, 1)
      renderer.setRenderTarget(this.target)
      _quad.render(renderer)
    } finally {
      _quad.material = _idleMaterial
      RendererUtils.restoreRendererState(renderer, _state)
    }
    return undefined
  }

  override setup(builder: NodeBuilder): N {
    const renderer = builder.renderer as N
    const key = { renderer, reversed: renderer.reversedDepthBuffer === true, log: renderer.logarithmicDepthBuffer === true, system: renderer.coordinateSystem as number }
    const b = this.built
    if (b && b.renderer === key.renderer && b.reversed === key.reversed && b.log === key.log && b.system === key.system) return this.texture
    this.built = key
    this.reversed = key.reversed
    this._material.fragmentNode = this.march()
    this._material.needsUpdate = true
    return this.texture
  }

  private march(): N {
    const near = this.near, far = this.farPlane
    const smooth = (e0: N, e1: N, x: N) => smoothstep(e0, e1, x)

    return Fn(() => {
      const uvNode: N = uv()
      const size: N = vec2(textureSize(this.depthNode, int(0)) as N).toConst()
      const maxTexel: N = size.sub(1).toConst()
      const rawAt = (t: N): N => projectionDepth(this.depthNode.load(t).r, near, far)
      const distOf = (d: N): N => perspectiveDepthToViewZ(d, near, far).negate()

      // The scene's distance at a screen point: the farthest of the four texels around it, so
      // flat ground cannot shadow itself and no occluder is invented at a silhouette
      // (contactShadowModel.sceneDistance).
      const sceneDistance = (su: N): N => {
        const t0 = clamp(floor(su.mul(size).sub(0.5)), vec2(0), maxTexel).toVar()
        const t1 = min(t0.add(1), maxTexel).toVar()
        const d00 = rawAt(ivec2(t0)), d10 = rawAt(ivec2(vec2(t1.x, t0.y)))
        const d01 = rawAt(ivec2(vec2(t0.x, t1.y))), d11 = rawAt(ivec2(t1))
        // The farthest: the largest raw depth, or the smallest with a reversed buffer.
        const pick = (a: N, b: N): N => this.reversed ? min(a, b) : max(a, b)
        return distOf(pick(pick(d00, d10), pick(d01, d11)))
      }

      const centre: N = ivec2(clamp(floor(uvNode.mul(size)), vec2(0), maxTexel) as N).toConst()
      const depth = rawAt(centre).toVar()
      const shade = float(1).toVar()
      const dbg = this.diagnostic
      const runMarch = (p: N, dist: N, n: N, l: N, weight: N) => {
        const start = p.add(n.mul(max(float(CONTACT.minNormalOffset), this.normalBias.mul(dist)))).toVar()
        const noise = interleavedGradientNoise(screenCoordinate.xy.add(this.frame.mul(CONTACT.frameStep)))
        const jitter = mix(float(0.5), noise, this.temporal).toVar()
        const stepLength = this.rayLength.div(this.steps).toVar()
        const stepVec = l.mul(stepLength).toVar()
        // Projection is linear in clip space: hoist both mat4 multiplies out of the 12-step march loop.
        const firstQ = start.add(stepVec.mul(jitter)).toVar()
        const clipPos = this.projection.mul(vec4(firstQ, 1)).toVar()
        const clipStep = this.projection.mul(vec4(stepVec, 0)).toVar()
        const rayDist = firstQ.z.negate().toVar()
        const stepRayDist = stepVec.z.negate().toVar()
        Loop(int(this.steps), ({ i }) => {
          If(rayDist.lessThanEqual(near), () => { Break() })
          const su = getScreenPositionFromClip(clipPos).toVar()
          If(su.x.lessThan(0).or(su.x.greaterThan(1)).or(su.y.lessThan(0)).or(su.y.greaterThan(1)), () => { Break() })
          const thick = this.thickness.add(rayDist.mul(CONTACT.thicknessGrowth)).toVar()
          const delta = rayDist.sub(sceneDistance(su)).toVar()
          If(delta.greaterThan(rayDist.mul(CONTACT.depthBias)).and(delta.lessThan(thick)), () => {
            const edge = smooth(float(0), float(CONTACT.edge), min(su.x, su.x.oneMinus()))
              .mul(smooth(float(0), float(CONTACT.edge), min(su.y, su.y.oneMinus())))
            // Fade smoothly along the march so opt-in contact shadows never end on a hard cutoff (#672).
            const rayFade = float(1).sub(float(i).div(max(this.steps, float(1))))
            shade.assign(dbg === CONTACT_DEBUG.hit ? float(0) : float(1).sub(weight.mul(edge).mul(rayFade)))
            Break()
          })
          clipPos.addAssign(clipStep)
          rayDist.addAssign(stepRayDist)
        })
      }
      If(isBackgroundDepth(depth).not(), () => {
        const dist = distOf(depth).toVar()
        if (dbg === 0) {
          // Reject distant pixels beyond contactFar (70-85% of screen) before loading normalNode
          // or reconstructing view-space position with projectionInverse.
          If(dist.lessThan(this.far), () => {
            const rawN = this.normalNode.load(centre).rgb.toVar()
            const n = rawN.div(max(rawN.length(), float(1e-5))).toVar()
            const l = this.viewMatrix.transformDirection(lightPosition(this.light).sub(lightTargetPosition(this.light))).toVar()
            const facing = smooth(float(CONTACT.facingStart), float(CONTACT.facingEnd), dot(n, l))
            const fade = float(1).sub(smooth(this.far.mul(CONTACT.fadeStartShare), this.far, dist))
            const weight = facing.mul(fade).mul(this.strength).toVar()
            If(weight.greaterThan(0.001), () => {
              const p: N = getViewPosition(uvNode, depth, this.projectionInverse).toVar()
              runMarch(p, dist, n, l, weight)
            })
          })
        } else {
          const p: N = getViewPosition(uvNode, depth, this.projectionInverse).toVar()
          const rawN = this.normalNode.load(centre).rgb.toVar()
          const n = rawN.div(max(rawN.length(), float(1e-5))).toVar()
          const l = this.viewMatrix.transformDirection(lightPosition(this.light).sub(lightTargetPosition(this.light))).toVar()
          const facing = smooth(float(CONTACT.facingStart), float(CONTACT.facingEnd), dot(n, l))
          const fade = float(1).sub(smooth(this.far.mul(CONTACT.fadeStartShare), this.far, dist))
          const weight = facing.mul(fade).mul(this.strength).toVar()
          if (dbg === CONTACT_DEBUG.constant) shade.assign(0.5)
          if (dbg === CONTACT_DEBUG.facing) shade.assign(dot(n, l).clamp(0, 1))
          if (dbg === CONTACT_DEBUG.normalY) shade.assign(n.y.mul(0.5).add(0.5))
          if (dbg === CONTACT_DEBUG.weight) shade.assign(float(1).sub(weight))
          if (dbg === CONTACT_DEBUG.distance) shade.assign(dist.div(this.far).clamp(0, 1))
          if (dbg === CONTACT_DEBUG.hit) {
            If(dot(n, l).greaterThan(0), () => { runMarch(p, dist, n, l, weight) })
          }
        }
      })
      return shade
    })()
  }

  override dispose(): void {
    this.built = undefined
    super.dispose()
    deferTextureDispose(this.target)
    this._material.dispose()
  }
}

export const contactShadow = (depthNode: N, normalNode: N, camera: Camera, light: DirectionalLight, options: ContactShadowOptions): ContactShadowNode =>
  new ContactShadowNode(depthNode, normalNode, camera, light, options)
