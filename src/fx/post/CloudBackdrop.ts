import { Box2, NodeMaterial, QuadMesh, RendererUtils, Vector4, type RenderTarget, type WebGPURenderer } from 'three/webgpu'
import { texture, type pass } from 'three/tsl'

type N = any

/**
 * #737. Opaque surfaces and sky draw first. Once cloud filtering is done,
 * borrow the next temporal output until the resolve needs to write history.
 * Transparent objects load cloudy color and the original depth and velocity.
 */
export class CloudBackdrop {
  readonly material = new NodeMaterial()
  readonly volume: N
  private readonly quad = new QuadMesh(this.material)
  private readonly viewport = new Vector4()
  private readonly region = new Box2()
  private state = {}

  constructor(private readonly scenePass: ReturnType<typeof pass>, private readonly filtered: N, private readonly webgpu: boolean) {
    scenePass.transparent = false
    this.material.name = 'Cloud backdrop'
    this.material.depthTest = this.material.depthWrite = false
    // Use a plain texture in the nested draw. Only the parent pipeline
    // schedules the march, filtering and history swap.
    this.volume = texture(filtered.value)
  }

  setup(builder: N): void {
    this.filtered.build(builder)
  }

  draw(frame: N, scratch: RenderTarget): void {
    const renderer: WebGPURenderer = frame.renderer
    const pass = this.scenePass
    const { width, height, texture: color } = pass.renderTarget
    this.volume.value = this.filtered.value
    this.viewport.copy(scratch.viewport)
    this.state = RendererUtils.resetRendererState(renderer, this.state as never)
    try {
      scratch.viewport.set(0, 0, width, height)
      renderer.setRenderTarget(scratch)
      this.quad.render(renderer)
      renderer.setRenderTarget(null)
      // Viewport zero is at the top on both backends. Texture copies take
      // native coordinates, bottom left on WebGL.
      const y = this.webgpu ? 0 : scratch.height - height
      this.region.min.set(0, y)
      this.region.max.set(width, y + height)
      renderer.copyTextureToTexture(scratch.texture, color, this.region)
    } finally {
      scratch.viewport.copy(this.viewport)
      RendererUtils.restoreRendererState(renderer, this.state as never)
    }

    // Reuse the lighting context, MRT, camera and transparent water sort.
    const clear = pass.autoClear, clearColor = pass.autoClearColor
    const clearDepth = pass.autoClearDepth, clearStencil = pass.autoClearStencil
    try {
      pass.autoClear = pass.autoClearColor = pass.autoClearDepth = pass.autoClearStencil = false
      pass.opaque = false
      pass.transparent = true
      pass.updateBefore(frame)
    } finally {
      pass.opaque = true
      pass.transparent = false
      pass.autoClear = clear
      pass.autoClearColor = clearColor
      pass.autoClearDepth = clearDepth
      pass.autoClearStencil = clearStencil
    }
  }

  dispose(): void {
    this.material.dispose()
  }
}
