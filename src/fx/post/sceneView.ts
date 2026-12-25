/**
 * A second view of the scene inside one frame (#1075): what is seen through a portal.
 *
 * The scene is drawn once more, from another camera, into a picture a material then shows. It is
 * drawn through the frame's own scene pass in every respect but the camera and the size: the same
 * attachments, formats, sample count and lighting context. So every mesh is drawn with the
 * pipeline it already has, and a second view builds nothing (docs/PERFORMANCE-STANDARDS.md,
 * section 6). The ride view's hull pass set this pattern (rideHullOverlay.ts, #782).
 *
 * Cost: one more draw of the scene at the picture's size while a source asks for one, and
 * nothing otherwise. No target exists until the first picture is drawn. The picture holds the
 * scene's light before the frame's tone mapping, so a material that shows it is tone mapped once,
 * with the rest of the frame.
 *
 * What a second view does not have: the frame's screen-space passes belong to the player's own
 * camera. A second view has no ambient occlusion, contact shadows, volumetric clouds or mist of
 * its own, and its sun shadows are the ones fitted round the player's camera.
 */
import * as THREE from 'three/webgpu'
import { deferTextureDispose, stampSwappableTexture } from '../../core/textureLifecycle'
import type { RideHullMatchPass } from './rideHullOverlay'

/** What a source wants drawn this frame. */
export interface SceneViewRequest {
  /** Where to draw the scene from. Its layers are set to the player's camera's. */
  readonly camera: THREE.PerspectiveCamera
  /** Pixels each way. */
  readonly size: number
  /** Called just before the scene is drawn from `camera`, and just after: for what only this view shows or hides. */
  before?(): void
  after?(): void
}

/** Something that shows a second view of the scene: a portal's far side. */
export interface SceneViewSource {
  /**
   * Asked once a frame, just before the frame's own scene is drawn, while the world is in view.
   * `main` is the player's camera as this frame draws it. Null for no picture this frame.
   */
  sceneView(main: THREE.PerspectiveCamera): SceneViewRequest | null
  /** The picture just drawn for the last request. It stays good until the next one is drawn. */
  sceneViewDrawn(picture: THREE.Texture): void
  /** After the frame's own scene has been drawn, on a frame this source had a picture drawn for: to undo what it set for that draw. */
  sceneViewEnd?(): void
}

/** Draws second views of the scene through the scene pass's own pipelines. One picture a frame. */
export class SceneViewPass {
  private target: THREE.RenderTarget | null = null
  private layout = ''
  private readonly clear = new THREE.Color()
  /** Pictures drawn so far, for tools and tests. */
  draws = 0

  private ensure(match: RideHullMatchPass, size: number): THREE.RenderTarget {
    const like = match.renderTarget
    const count = match.getMRT() ? Math.max(1, like.textures.length) : 1
    const depthType = like.depthTexture?.type ?? THREE.UnsignedIntType
    const layout = `${count}|${like.texture.format}|${like.texture.type}|${like.texture.colorSpace}|${depthType}|${like.samples}`
    if (this.target && this.layout !== layout) {
      deferTextureDispose(this.target.depthTexture)
      deferTextureDispose(this.target)
      this.target = null
    }
    if (!this.target) {
      const target = new THREE.RenderTarget(size, size, {
        type: like.texture.type,
        format: like.texture.format as THREE.PixelFormat,
        generateMipmaps: false,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        wrapS: THREE.ClampToEdgeWrapping,
        wrapT: THREE.ClampToEdgeWrapping,
        depthBuffer: true,
        samples: like.samples,
        count,
      })
      for (let i = 0; i < target.textures.length; i++) {
        const to = target.textures[i], from = like.textures[i] ?? like.texture
        // The frame's own names: a material built in this draw finds its outputs by them (MRTNode).
        to.name = from.name
        to.colorSpace = from.colorSpace
        to.type = from.type
        to.format = from.format
      }
      const depth = new THREE.DepthTexture(size, size)
      depth.name = 'scene-view-depth'
      depth.type = depthType
      depth.isRenderTargetTexture = true
      stampSwappableTexture(target.texture, false)
      stampSwappableTexture(depth, false)
      target.depthTexture = depth
      this.target = target
      this.layout = layout
    } else if (this.target.width !== size || this.target.height !== size) {
      this.target.setSize(size, size)
    }
    return this.target
  }

  /**
   * Draw `scene` for `request` as `match` (the frame's scene pass) would draw it. Returns the
   * picture. The caller has already switched off whatever reads the player's own screen.
   */
  draw(renderer: THREE.WebGPURenderer, scene: THREE.Scene, request: SceneViewRequest, match: RideHullMatchPass): THREE.Texture {
    const size = Math.max(16, Math.min(4096, Math.round(request.size)))
    const target = this.ensure(match, size)
    const prevTarget = renderer.getRenderTarget(), prevFace = renderer.getActiveCubeFace(), prevMip = renderer.getActiveMipmapLevel()
    const prevMRT = renderer.getMRT()
    const prevContext = renderer.contextNode
    const prevAutoClear = renderer.autoClear, prevAutoClearColor = renderer.autoClearColor, prevAutoClearDepth = renderer.autoClearDepth
    const prevClearAlpha = renderer.getClearAlpha()
    renderer.getClearColor(this.clear)
    // The sun's shadow maps are this frame's own, fitted round the player's camera: read, not redrawn.
    const paused: THREE.LightShadow[] = []
    for (const child of scene.children) {
      const shadow = (child as THREE.DirectionalLight).isLight ? (child as THREE.DirectionalLight).shadow : undefined
      if (shadow?.autoUpdate) { shadow.autoUpdate = false; paused.push(shadow) }
    }
    try {
      request.before?.()
      renderer.setRenderTarget(target)
      renderer.setMRT(match.getMRT())
      if (match.contextNode !== null) renderer.contextNode = match._getContextNode ? match._getContextNode(renderer) : match.contextNode
      renderer.autoClear = true
      renderer.autoClearColor = true
      renderer.autoClearDepth = true
      renderer.render(scene, request.camera)
      this.draws++
    } finally {
      for (const shadow of paused) shadow.autoUpdate = true
      renderer.setRenderTarget(prevTarget, prevFace, prevMip)
      renderer.setMRT(prevMRT)
      renderer.contextNode = prevContext
      renderer.setClearColor(this.clear, prevClearAlpha)
      renderer.autoClear = prevAutoClear
      renderer.autoClearColor = prevAutoClearColor
      renderer.autoClearDepth = prevAutoClearDepth
      request.after?.()
    }
    return target.texture
  }

  dispose(): void {
    if (!this.target) return
    deferTextureDispose(this.target.depthTexture)
    deferTextureDispose(this.target)
    this.target = null
  }
}
