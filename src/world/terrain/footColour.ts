import * as THREE from 'three/webgpu'
import { Fn, array, float, mix, smoothstep, texture, uniform, uv, vec3, vec4, vertexIndex } from 'three/tsl'
import { deferTextureDispose } from '../../core/textureLifecycle'
import type { GroundReader } from './clipmapField'
import type { FootLayers, TerrainMaterial } from './material'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

export interface FootGround {
  reader: GroundReader
  look: Pick<TerrainMaterial, 'footGround' | 'activeGroundBiomes'>
  camera?: THREE.Camera
  world?: () => object
  /** The mesh terrain has no height atlas. */
  heightAt?: (x: number, z: number) => number
}

// Concentrate samples at the camera. Each axis has three pitches, all divisors of the
// centre step. A moving camera therefore keeps the same sample sites on the ground.
const STEP = 2
const HALF = 160
const SIZE = 2 * HALF
// Either side of centre: 80 texels to 5 m, 40 more to 15 m and 40 more to 95 m.
function metres(texels: N): N {
  const d = texels.abs().toVar()
  return texels.sign().mul(d.min(80).div(16).add(d.sub(80).clamp(0, 40).div(4)).add(d.sub(120).max(0).mul(STEP)))
}
function texels(metres: N): N {
  const d = metres.abs().toVar()
  return metres.sign().mul(d.min(5).mul(16).add(d.sub(5).clamp(0, 10).mul(4)).add(d.sub(15).max(0).div(STEP)))
}

/**
 * The terrain colour at a plant's foot (#1067, #1310). Compile the terrain layers once
 * for the plants that share them. Three calls updateBefore only when a reader draws.
 * Height, slope and sky still come from the exact terrain triangle at each vertex.
 */
export class FootColour extends THREE.Node {
  static get type(): string { return 'FootColour' }
  readonly updateBeforeType = THREE.NodeUpdateType.FRAME
  private readonly centre = uniform(new THREE.Vector2())
  private readonly floor = uniform(0)
  private readonly target = new THREE.RenderTarget(SIZE, SIZE, {
    type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: false,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
  })
  private readonly atlas: N = texture(this.target.texture)
  readonly quad: THREE.QuadMesh
  private readonly paint = new THREE.NodeMaterial()
  private last = -Infinity
  private world?: object
  private turf: boolean
  private state?: THREE.RendererUtils.RendererState
  private disposed = false

  constructor(private readonly ground: FootGround, private readonly layers: FootLayers) {
    super('float')
    this.paint.name = 'Foot colour'
    this.paint.depthTest = this.paint.depthWrite = false
    const values = array as N
    this.paint.vertexNode = vec4(values([-1.0, -1.0, 3.0]).element(vertexIndex), values([3, -1, -1]).element(vertexIndex), 0, 1)
    this.turf = this.usesTurf()
    this.paint.fragmentNode = this.colourNode()
    this.quad = new THREE.QuadMesh(this.paint)
    this.quad.frustumCulled = false
  }

  private usesTurf(): boolean {
    return !!this.layers.alpine && !!this.ground.look.activeGroundBiomes.turf
  }

  private colourNode() {
    const { ground, layers } = this
    return Fn(() => {
      const offset = uv().sub(0.5).mul(SIZE).toVar()
      const xz = this.centre.add(metres(offset)).toVar()
      const sample = ground.reader.read(xz)
      const y = mix(this.floor, sample.height, ground.reader.on)
      const at = vec3(xz.x, y, xz.y).toVar()
      return vec4(ground.look.footGround(at, sample, layers), 1)
    })()
  }

  setup(): N { return float(1) }

  /** Return distant roots to their usual bark before they would read a clamped border texel. */
  distant(xz: N): N {
    const d = xz.sub(this.centre).abs().toVar()
    return smoothstep(75, 94, d.x.max(d.y))
  }

  sampleGround(xz: N): N {
    const delta = xz.sub(this.centre).toVar()
    const st = texels(delta).div(SIZE).add(0.5)
    return this.atlas.sample(st).level(float(0)).rgb.mul(this as N)
  }

  updateBefore(frame: THREE.NodeFrame): undefined {
    const { renderer, time } = frame
    // A shadow pass may draw a plant first. Keep the field under the player.
    const camera = this.ground.camera ?? frame.camera
    if (!renderer || !camera || this.disposed) return
    const turf = this.usesTurf()
    if (this.turf !== turf) {
      this.turf = turf
      this.paint.fragmentNode = this.colourNode()
      this.paint.needsUpdate = true
      this.last = -Infinity
    }
    const world = this.ground.world?.()
    const x = Math.round(camera.position.x / STEP) * STEP, z = Math.round(camera.position.z / STEP) * STEP
    // Refresh a stationary view too: the sun, snow and the terrain under a plant can change.
    if (world === this.world && this.centre.value.x === x && this.centre.value.y === z && time - this.last < 0.25) return
    this.world = world
    this.centre.value.set(x, z)
    this.floor.value = this.ground.heightAt?.(x, z) ?? 0
    this.last = time
    this.state = THREE.RendererUtils.resetRendererState(renderer, this.state!)
    try {
      renderer.setRenderTarget(this.target)
      renderer.render(this.quad, camera)
    } finally {
      THREE.RendererUtils.restoreRendererState(renderer, this.state)
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    deferTextureDispose(this.target)
    this.paint.dispose()
    this.quad.dispose()
    super.dispose()
  }
}
