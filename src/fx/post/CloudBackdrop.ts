import {
  Box2, CustomBlending, HalfFloatType, Node, NodeMaterial, NodeUpdateType, OneFactor,
  OneMinusSrcAlphaFactor, QuadMesh, RenderTarget, RendererUtils, Vector4, ZeroFactor,
  type Object3D, type Renderer, type WebGPURenderer,
} from 'three/webgpu'
import { context, output, passTexture, texture, type pass } from 'three/tsl'
import { fogSource } from '../../world/weather/fog'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { FALL_OVER_RIVER, WATER_RENDER_ORDER } from '../../world/terrain/volcanics'
import { coversPlainly, drawMarkingCover } from './behindWater'

type N = any
type DrawObject = NonNullable<ReturnType<WebGPURenderer['getRenderObjectFunction']>>

// Follow Three's transparent list and its group order, then the live per-object
// order set by AcrossSurface. Rivers and falls draw just after still water.
function afterWater(object: Object3D, material: N): boolean {
  if (!(material.transparent || material.transmission > 0 || material.transmissionNode?.isNode || material.backdropNode?.isNode)) return false
  for (let p = object.parent; p; p = p.parent) {
    if (!(p as N).isGroup) continue
    if (p.renderOrder !== 0) return p.renderOrder > 0
    break
  }
  return object.renderOrder > WATER_RENDER_ORDER + FALL_OVER_RIVER
}

/** Water, and what is drawn at its place: of the things before the clouds, those the clouds can stand behind. The sky's own layers come earlier. */
function atWater(object: Object3D, material: N): boolean {
  if (object.renderOrder < WATER_RENDER_ORDER || !coversPlainly(material)) return false
  for (let p = object.parent; p; p = p.parent) if ((p as N).isGroup) return p.renderOrder === 0
  return true
}

/**
 * Draw sky and the scene through water first, then composite the background's atmosphere.
 * Later transparency loads that cloudy color and the original depth. Selected materials
 * also integrate the atmosphere between the eye and their own geometry.
 */
export class CloudBackdrop extends Node {
  static get type(): string { return 'CloudBackdrop' }

  readonly material = new NodeMaterial()
  readonly volume: N
  private readonly _outputTexture: N
  get outputTexture(): N { return this._outputTexture }
  readonly updateBeforeType: NodeUpdateType
  private readonly scratch?: RenderTarget
  private readonly quad = new QuadMesh(this.material)
  private readonly msaaBlit?: QuadMesh
  private readonly msaaMaterial?: NodeMaterial
  readonly layerDependencies: N[] = []
  private readonly surfaceContexts = new WeakMap<object, N>()
  private readonly viewport = new Vector4()
  private readonly region = new Box2()
  private state = {}
  private previousDraw: DrawObject | null = null

  // Three calls this with the renderer as receiver. Keep nested passes
  // (shadow maps, reflections) and existing draw hooks untouched.
  private readonly drawPart: DrawObject = (object, scene, camera, geometry, material, group, lights, clipping, id) => {
    const pass = this.scenePass
    const renderer = this.renderer!
    const sceneDraw = scene === pass.scene && camera === pass.camera && renderer.getRenderTarget() === pass.renderTarget
    if (sceneDraw && afterWater(object, material) === pass.opaque) return
    const draw = this.previousDraw ?? renderer.renderObject
    if (sceneDraw && pass.opaque && atWater(object, material)) {
      drawMarkingCover(material, () => draw.call(renderer, object, scene, camera, geometry, material, group, lights, clipping, id))
      return
    }
    if (!sceneDraw || pass.opaque || !material.userData.cloudedTransparency || !this.surfaceCloud) {
      draw.call(renderer, object, scene, camera, geometry, material, group, lights, clipping, id)
      return
    }
    const previous = renderer.contextNode
    let scoped = this.surfaceContexts.get(previous)
    if (!scoped) {
      const flow = (previous as N).getFlowContextData()
      scoped = context({
        ...flow,
        getOutput: (source: N, builder: N) => {
          const color = flow.getOutput?.(source, builder) ?? source
          const cloud = this.surfaceCloud.toVar()
          const composed = fogSource(color.toVar(), { transmit: cloud.a.oneMinus(), inscatter: cloud.rgb }, builder.material)
          output.assign(composed)
          return composed
        },
      })
      this.surfaceContexts.set(previous, scoped)
    }
    renderer.contextNode = scoped
    try {
      draw.call(renderer, object, scene, camera, geometry, material, group, lights, clipping, id ?? this.drawId)
    } finally {
      renderer.contextNode = previous
    }
  }
  private renderer?: Renderer

  constructor(
    private readonly scenePass: ReturnType<typeof pass>,
    private readonly filtered: N,
    private readonly webgpu: boolean,
    private readonly surfaceCloud: N = null,
    temporal = true,
    msaa = false,
    /**
     * Three keeps one render object per mesh, material, target and pass id, and discards it, with a
     * shader nothing else uses, when the draw's context changes. The cloud march differs between the
     * full effects and the dropped ones, so each draws under its own id and neither evicts the other:
     * the cockpit glass was rebuilt in view each time the effects came back (#911). Name the variant,
     * not the graph, so a rebuilt graph replaces its predecessor's render objects.
     */
    private readonly drawId = 'clouded',
  ) {
    super('vec4')
    this.updateBeforeType = temporal ? NodeUpdateType.NONE : NodeUpdateType.FRAME
    this._outputTexture = passTexture(this as never, scenePass.getTexture('output'))
    if (!temporal) this.scratch = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false })
    if (msaa) {
      const material = new NodeMaterial()
      material.name = 'Cloud layer on multisample scene'
      material.depthWrite = material.depthTest = false
      material.transparent = true
      material.blending = CustomBlending
      material.blendSrc = OneFactor
      material.blendDst = OneMinusSrcAlphaFactor
      material.blendSrcAlpha = ZeroFactor
      material.blendDstAlpha = OneFactor
      material.outputNode = texture(this.scratch!.texture)
      this.msaaMaterial = material
      this.msaaBlit = new QuadMesh(material)
    }
    const render = scenePass.updateBefore.bind(scenePass)
    scenePass.updateBefore = frame => {
      const renderer = frame.renderer!
      this.renderer = renderer
      this.previousDraw = renderer.getRenderObjectFunction()
      renderer.setRenderObjectFunction(this.drawPart)
      try {
        return render(frame)
      } finally {
        renderer.setRenderObjectFunction(this.previousDraw)
        this.previousDraw = null
        this.renderer = undefined
      }
    }
    this.material.name = 'Cloud backdrop'
    this.material.depthTest = this.material.depthWrite = false
    // Use a plain texture in the nested draw. Only the parent pipeline
    // schedules the march, filtering and history swap.
    this.volume = filtered ? texture(filtered.value) : null
  }

  setup(builder: N): N {
    const beauty = this.scenePass.getTextureNode('output')
    beauty.build(builder)
    this.filtered?.build(builder)
    for (const layer of this.layerDependencies) layer.build(builder)
    return beauty
  }

  override updateBefore(frame: N): undefined {
    this.draw(frame, this.scratch!)
    return undefined
  }

  draw(frame: N, scratch: RenderTarget): void {
    const renderer: WebGPURenderer = frame.renderer
    const pass = this.scenePass
    const { width, height, texture: color } = pass.renderTarget
    if (scratch === this.scratch) scratch.setSize(width, height)
    if (this.volume) this.volume.value = this.filtered.value
    this.viewport.copy(scratch.viewport)
    this.state = RendererUtils.resetRendererState(renderer, this.state as never)
    try {
      scratch.viewport.set(0, 0, width, height)
      renderer.setRenderTarget(scratch)
      this.quad.render(renderer)
      if (this.msaaBlit) {
        renderer.autoClear = false
        renderer.setRenderTarget(pass.renderTarget)
        this.msaaBlit.render(renderer)
      } else {
        renderer.setRenderTarget(null)
        // Viewport zero is at the top on both backends. Texture copies take
        // native coordinates, bottom left on WebGL.
        const y = this.webgpu ? 0 : scratch.height - height
        this.region.min.set(0, y)
        this.region.max.set(width, y + height)
        renderer.copyTextureToTexture(scratch.texture, color, this.region)
      }
    } finally {
      scratch.viewport.copy(this.viewport)
      RendererUtils.restoreRendererState(renderer, this.state as never)
    }

    // Reuse the lighting context, MRT, camera and transparent water sort.
    const opaque = pass.opaque
    const clear = pass.autoClear, clearColor = pass.autoClearColor
    const clearDepth = pass.autoClearDepth, clearStencil = pass.autoClearStencil
    try {
      pass.autoClear = pass.autoClearColor = pass.autoClearDepth = pass.autoClearStencil = false
      pass.opaque = false
      pass.updateBefore(frame)
    } finally {
      pass.opaque = opaque
      pass.autoClear = clear
      pass.autoClearColor = clearColor
      pass.autoClearDepth = clearDepth
      pass.autoClearStencil = clearStencil
    }
  }

  dispose(): void {
    this.quad.dispose()
    this.msaaBlit?.dispose()
    this.material.dispose()
    this.msaaMaterial?.dispose()
    deferTextureDispose(this.scratch)
    super.dispose()
  }
}
