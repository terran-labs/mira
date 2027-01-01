/**
 * The air volume (#771): the scene's own air, worked out once per render on a small grid of the
 * view, and read by the small things in the picture instead of each compiling the whole of it.
 *
 * Why. #743 gave vehicles, particles, ribbons, lava sparks and the props the phone used to fog
 * cheaply the same air as the land: haze, aerial light, the horizon veil and the fog banks. That
 * look is right, but each of those shaders then carried the full air graph, about 18 KB of WGSL
 * apiece across 65 shaders, and a Pixel 11 Pro took about twice as long to raise its graphics
 * level. Shader and pipeline counts did not change; each shader got heavier.
 *
 * How. One full-screen draw fills a 2D atlas of the volume's slices (the froxel layout and its
 * logarithmic depth spacing, fx/post/froxelGrid.ts) with `layers.airAt` at each cell's centre:
 * the in-scatter in the atlas's lower half and the transmittance in its upper half. The draw is
 * made with the camera that is rendering, so every camera-bound uniform the air reads (the sea
 * horizon, the bank lighting, the camera's altitude) is that camera's. A material that reads the
 * volume samples two slices of each half, four filtered reads from one texture.
 *
 * What looks different. Nothing inside a cell: the cells take the same function the land does.
 * Where the air changes sharply inside one cell (a fog bank's edge, the sea horizon band) a small
 * thing seen across it takes the smoothed value. The facing term of the sun-ward glow (a face
 * turned from the sun takes no glow, Environment.ts airLit) reads the face as turned to the
 * camera, which a sprite is exactly and a vehicle's visible faces mostly are.
 *
 * Who reads it: materials `usesAirVolume` accepts. The land, caves, lava and water surfaces keep
 * the per-pixel air and gain no texture. `?airVolume=0` turns it off for a visit.
 *
 * Cost. One draw of (width x height x slices x 2) cells a render that has a reader in it, and one
 * half-float atlas. Nothing is drawn while no reader is in view.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, array, clamp, exp, float, floor, fract, getScreenPosition, getViewPosition, length, log, max, min, mix, positionView, uniform, uv, vec2, vec3, vec4, vertexIndex, cameraProjectionMatrix, cameraProjectionMatrixInverse, cameraWorldMatrix, texture } from 'three/tsl'
import { froxelGridSized, AIR_VOLUME_NEAR, AIR_VOLUME_FAR, type FroxelGrid } from '../../fx/post/froxelGrid'
import { curveStateNode, curveWorldOffset } from '../curve'
import { outsideShaderStack } from '../../core/shaderStack'
import { flashSwitches } from '../../core/flashSwitches'
import { deferTextureDispose } from '../../core/textureLifecycle'
import type { AirSample, FogLayers } from './fog'
import { isMireWorld } from './mireSporeVeil'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Cells across and down the view, and slabs of depth. 16:9 cells about 40 pixels square at 1280 wide. */
export const AIR_VOLUME_SIZE = { width: 32, height: 18, slices: 40 } as const
const LOG_SPAN = Math.log(AIR_VOLUME_FAR / AIR_VOLUME_NEAR)

const arr = array as N
const fullScreen = /*@__PURE__*/ vec4(
  arr([-1.0, -1.0, 3.0]).element(vertexIndex),
  arr([3.0, -1.0, -1.0]).element(vertexIndex),
  0.0,
  1.0,
)

let rendererState: unknown

/** Off-centre shift, in NDC, below which two projections share one fill: a cell is 1/16 of NDC across. */
const JITTER_TOLERANCE = 0.01
/**
 * The same projection but for a sub-pixel off-centre jitter (elements 8 and 9: TAAU's view
 * offset on the scene pass, absent on Ride view's hull pass), which moves the view by far less
 * than a cell. A real change of field of view, aspect or near plane still refills.
 */
function sameProjection(a: THREE.Matrix4, b: THREE.Matrix4): boolean {
  const x = a.elements, y = b.elements
  for (let i = 0; i < 16; i++) {
    if (i === 8 || i === 9) { if (Math.abs(x[i] - y[i]) > JITTER_TOLERANCE) return false }
    else if (x[i] !== y[i]) return false
  }
  return true
}

/**
 * What the volumes did, for tools and Diagnostics (window.mira.airVolume): fills so far, the
 * fills and distinct cameras in the last frame, and the volume last made.
 */
export const airVolumeStats = { fills: 0, frame: -1, frameFills: 0, frameCameras: 0, volume: null as AirVolume | null }

class AirVolumeNode extends THREE.Node {
  static get type(): string { return 'AirVolumeNode' }
  readonly updateBeforeType = THREE.NodeUpdateType.RENDER
  constructor(private readonly volume: AirVolume) { super('float') }
  // The node is a constant 1 that puts the fill in the reading material's graph.
  setup(): N { return float(1) }
  updateBefore(frame: N): boolean | undefined {
    this.volume.fill(frame.renderer, frame.camera, frame.frameId)
    return undefined
  }
}

export class AirVolume {
  readonly grid: FroxelGrid
  readonly target: THREE.RenderTarget
  private readonly quad: THREE.QuadMesh
  private readonly material = new THREE.NodeMaterial()
  private marshMistInGraph = isMireWorld()
  private readonly trigger: AirVolumeNode
  private readonly atlas: N
  /** The camera and render frame the atlas was last filled for. */
  private filledCamera: THREE.Camera | null = null
  private filledFrame = -1
  private filledCameraOfFrame: THREE.Camera | null = null
  private readonly filledView = new THREE.Matrix4()
  private readonly filledProjection = new THREE.Matrix4()
  private disposed = false
  /** Fills so far, for tools and the frame cost report. */
  fills = 0

  constructor(private readonly layers: FogLayers) {
    const { width, height, slices } = AIR_VOLUME_SIZE
    this.grid = froxelGridSized(width, height, slices)
    const g = this.grid
    this.target = new THREE.RenderTarget(g.atlasWidth, g.atlasHeight * 2, {
      type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
      wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping,
    })
    this.target.texture.name = 'Air volume atlas'
    this.material.name = 'Froxel air volume'
    this.material.vertexNode = fullScreen
    this.material.depthTest = false; this.material.depthWrite = false
    this.material.fragmentNode = outsideShaderStack(() => this.fillGraph())
    this.quad = new THREE.QuadMesh(this.material)
    this.quad.frustumCulled = false
    this.quad.name = 'Froxel air volume'
    this.trigger = new AirVolumeNode(this)
    this.atlas = texture(this.target.texture)
  }

  /** The cell a fill fragment is: its place across the view, its slice and which half of the atlas. */
  private cell(): { view: N; slice: N; half: N } {
    const g = this.grid
    const halfY = uv().y.mul(2).toVar()
    const half = floor(halfY).toVar()
    const at = vec2(uv().x, fract(halfY)).mul(vec2(g.tilesX, g.tilesY)).toVar()
    const tile = floor(at).toVar()
    return { view: fract(at), slice: tile.y.mul(g.tilesX).add(tile.x), half }
  }

  /** Where in the atlas a view position of a slice and half is read: half a texel inside its tile. */
  private atlasAt(view: N, slice: N, half: number): N {
    const g = this.grid
    const k = clamp(slice, 0, g.slices - 1).toVar()
    const ty = floor(k.mul(1 / g.tilesX)).toVar()
    const tx = k.sub(ty.mul(g.tilesX))
    const inside = clamp(view, vec2(0.5 / g.width, 0.5 / g.height), vec2(1 - 0.5 / g.width, 1 - 0.5 / g.height))
    const tileUv = vec2(tx, ty).add(inside).mul(vec2(1 / g.tilesX, 1 / g.tilesY))
    return vec2(tileUv.x, tileUv.y.add(half).mul(0.5))
  }

  private fillGraph(): N {
    const g = this.grid, layers = this.layers
    return Fn(() => {
      const out = vec4(0, 0, 0, 1).toVar()
      const { view, slice, half } = this.cell()
      If(slice.lessThan(g.slices - 0.5), () => {
        // The cell's sight line, as the drawn (curved) view sees it, and the slab's centre on it.
        const dirView = getViewPosition(view, float(1), cameraProjectionMatrixInverse).normalize().toVar()
        const dir = cameraWorldMatrix.mul(vec4(dirView, 0)).xyz.normalize().toVar()
        const dist = float(AIR_VOLUME_NEAR).mul(exp(slice.add(0.5).mul(LOG_SPAN / g.slices))).toVar()
        const drawn = cameraWorldMatrix.mul(vec4(dirView.mul(dist), 1)).xyz.toVar()
        // Back to the flat world the heights, banks and places are kept in (curve.ts).
        const world = drawn.sub(curveWorldOffset(drawn, curveStateNode)).toVar()
        const air: AirSample = layers.airAt!({ world, dist, dir, normal: dir.negate() })
        If(half.lessThan(0.5), () => {
          out.assign(vec4(air.inscatter, 1))
        }).Else(() => {
          out.assign(vec4(air.transmit, 1))
        })
      })
      return out
    })()
  }

  /** Fill the atlas for `camera`, once per frame and camera; called by the readers' trigger node. */
  fill(renderer: THREE.WebGPURenderer | null, camera: THREE.Camera | null, frame: number, force = false): void {
    if (this.disposed || !renderer || !camera) return
    // This quad lives outside the scene. Travel invalidates the scene's materials
    // but the vehicles and props still read this atlas through the same texture.
    const marsh = isMireWorld()
    if (marsh !== this.marshMistInGraph) {
      this.marshMistInGraph = marsh
      this.material.fragmentNode = this.fillGraph()
      this.material.needsUpdate = true
      this.filledCamera = null
    }
    if (!force && frame === this.filledFrame && camera === this.filledCamera
      && this.filledView.equals(camera.matrixWorldInverse) && sameProjection(this.filledProjection, camera.projectionMatrix)) return
    this.filledFrame = frame; this.filledCamera = camera
    this.filledView.copy(camera.matrixWorldInverse); this.filledProjection.copy(camera.projectionMatrix)
    rendererState = THREE.RendererUtils.resetRendererState(renderer, rendererState as never)
    try {
      renderer.setRenderTarget(this.target)
      renderer.render(this.quad, camera)
      this.fills++
      const st = airVolumeStats
      if (st.frame !== frame) { st.frame = frame; st.frameFills = 0; st.frameCameras = 0 }
      if (camera !== this.filledCameraOfFrame || st.frameFills === 0) st.frameCameras++
      this.filledCameraOfFrame = camera
      st.fills++; st.frameFills++
    } finally {
      THREE.RendererUtils.restoreRendererState(renderer, rendererState as never)
    }
  }

  /**
   * The air between the camera and this fragment, read from the volume. Matches
   * `layers.airAt()` at the cell centres; between them it is filtered across the view and
   * interpolated across depth in the same logarithmic spacing.
   */
  sample(): AirSample {
    const g = this.grid
    const transmit = vec3(1).toVar()
    const inscatter = vec3(0).toVar()
    const view = getScreenPosition(positionView, cameraProjectionMatrix).toVar()
    const dist = max(length(positionView), 1e-4).toVar()
    const s = log(dist.mul(1 / AIR_VOLUME_NEAR)).mul(g.slices / LOG_SPAN).sub(0.5).toVar()
    const sc = clamp(s, 0, g.slices - 1).toVar()
    const k0 = floor(sc).toVar()
    const k1 = min(k0.add(1), g.slices - 1)
    const f = sc.sub(k0).toVar()
    const read = (slice: N, half: number) => this.atlas.sample(this.atlasAt(view, slice, half)).level(float(0)).rgb
    const ins = mix(read(k0, 0), read(k1, 0), f).toVar()
    const thr = mix(read(k0, 1), read(k1, 1), f).toVar()
    // Nearer than the first slab's centre the air thins to none at the eye.
    const nearShare = clamp(dist.div(float(AIR_VOLUME_NEAR).mul(Math.exp(0.5 * LOG_SPAN / g.slices))), 0, 1).mul(this.trigger as N).toVar()
    inscatter.assign(ins.mul(nearShare))
    transmit.assign(mix(vec3(1), thr, nearShare))
    return { transmit, inscatter }
  }

  /** Dispose GPU render target, quad mesh, and material, and release module-level references. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.filledCamera = null
    this.filledCameraOfFrame = null
    deferTextureDispose(this.target)
    this.material.dispose()
    this.quad.dispose()
    if (airVolumeStats.volume === this) airVolumeStats.volume = null
  }
}

/** ?airVolume=0, read once at start: the switch takes effect after a reload (fieldSwitches.ts). */
const volumeOff = flashSwitches.airVolume0
const volumes = new WeakMap<FogLayers, AirVolume>()

/** The volume for these layers, made on first use; null when the layers have no air or the switch is off. */
export function airVolumeOf(layers: FogLayers): AirVolume | null {
  if (!layers.airAt || volumeOff) return null
  let volume = volumes.get(layers)
  if (!volume) { volume = new AirVolume(layers); volumes.set(layers, volume); airVolumeStats.volume = volume }
  return volume
}

/** Dispose and detach any air volume created for `layers` (called when Environment tears down). */
export function disposeAirVolume(layers: FogLayers): void {
  const volume = volumes.get(layers)
  if (!volume) return
  volumes.delete(layers)
  volume.dispose()
}
