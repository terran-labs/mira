import * as THREE from 'three/webgpu'
import {
  Fn, If, Loop, cubeTexture, float, globalId, max, mix, smoothstep,
  storageTexture, textureStore, uint, uniform, uniformArray, uvec2, vec3, vec4,
} from 'three/tsl'
import { deferTextureDispose } from '../../core/textureLifecycle'

const WORKGROUP_SIZE = 8
const CUBE_FACES = 6
const ZERO_ORIGIN = new THREE.Vector3(0, 0, 0)

/**
 * Pure math mirror of the compute shader's WebGPU cubemap face direction mapping.
 *
 * Three.js r188 `CubeTextureNode.setupUV` negates `x` (`p = (-dir.x, dir.y, dir.z)`) before
 * sampling a WebGPU `texture_cube<f32>`. Given top-left texel coordinates `s = 2*(gx+0.5)/W - 1`
 * and `t = 2*(gy+0.5)/W - 1` on array layer `face` (`0..5`: `+X, -X, +Y, -Y, +Z, -Z`), this
 * returns the normalized world-space reflection direction `dir` whose WebGPU cube lookup lands
 * on `(face, s, t)`.
 */
export function cubeFaceDirection(face: number, s: number, t: number): [number, number, number] {
  let x: number, y: number, z: number
  switch (face) {
    case 0: x = -1; y = -t; z = -s; break
    case 1: x = 1; y = -t; z = s; break
    case 2: x = -s; y = 1; z = t; break
    case 3: x = -s; y = -1; z = -t; break
    case 4: x = -s; y = -t; z = 1; break
    default: x = s; y = -t; z = -1; break
  }
  const invLen = 1 / Math.hypot(x, y, z)
  return [x * invLen, y * invLen, z * invLen]
}

/** True only when the renderer is an active WebGPU backend supporting compute + texture copies. */
export function isWebGpuComputeCapable(renderer: THREE.WebGPURenderer | null | undefined): boolean {
  if (!renderer) return false
  const backend = renderer.backend as { isWebGPUBackend?: boolean } | undefined
  return backend?.isWebGPUBackend === true
    && typeof renderer.compute === 'function'
    && typeof renderer.copyTextureToTexture === 'function'
    && typeof renderer.initRenderTarget === 'function'
}

export interface SkyComputePmremOptions {
  readonly size: number
  readonly lastLod: number
  readonly samples: number
  readonly source: THREE.CubeTexture
  readonly target: THREE.CubeRenderTarget
  readonly kernels: readonly (readonly THREE.Vector4[])[]
  readonly kernelInvWeights: readonly number[]
  readonly share: ReturnType<typeof uniform<'float'>>
  readonly groundBounce: ReturnType<typeof uniform<'vec3'>>
  readonly groundBounceGain: ReturnType<typeof uniform<'float'>>
  readonly groundBounceReplace: ReturnType<typeof uniform<'float'>>
}

function buildSkyComputeNode(
  options: SkyComputePmremOptions,
  storageMips: readonly THREE.StorageArrayTexture[],
  dispatchSize: [number, number, number],
) {
  const {
    size, lastLod, samples, source, target, kernels, kernelInvWeights,
    share, groundBounce, groundBounceGain, groundBounceReplace,
  } = options
  // Pass an explicit base UV so Three's CubeTextureNode never falls back to `reflectVector`
  // (which references `camera.isArrayCamera` and throws when compiled in a camera-less compute pass).
  const radiance = cubeTexture(source, vec3(0, 1, 0))
  const prevCube = cubeTexture(target.texture, vec3(0, 1, 0))
  const tapUniforms = kernels.slice(1).map(taps => uniformArray<'vec4'>([...taps], 'vec4'))
  const storeTargets = storageMips.map(t => storageTexture(t as unknown as THREE.StorageTexture).toWriteOnly())

  const node = Fn(() => {
    const gxU = globalId.x
    const gyU = globalId.y
    const faceU = globalId.z
    const coord = uvec2(gxU, gyU)
    const gxF = float(gxU)
    const gyF = float(gyU)

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const faceDir = (s: any, t: any) => {
      const raw = vec3(s, t.negate(), float(-1)).toVar()
      If(faceU.equal(uint(0)), () => {
        raw.assign(vec3(float(-1), t.negate(), s.negate()))
      }).ElseIf(faceU.equal(uint(1)), () => {
        raw.assign(vec3(float(1), t.negate(), s))
      }).ElseIf(faceU.equal(uint(2)), () => {
        raw.assign(vec3(s.negate(), float(1), t))
      }).ElseIf(faceU.equal(uint(3)), () => {
        raw.assign(vec3(s.negate(), float(-1), t.negate()))
      }).ElseIf(faceU.equal(uint(4)), () => {
        raw.assign(vec3(s.negate(), t.negate(), float(1)))
      })
      return raw.normalize()
    }

    // Identical lower-hemisphere ground bounce fold as fragment skyFilter (#549).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const sampleEnv = (dir: any, mip: any) => {
      const skyCol = radiance.sample(dir).level(mip).rgb
      const groundMask = float(1).sub(smoothstep(float(-0.22), float(0.16), dir.y))
      const groundCol = groundBounce.mul(groundBounceGain)
      const nadirShade = float(0.72).add(dir.y.negate().clamp(0, 1).mul(0.38))
      const bounced = mix(max(skyCol, groundCol), groundCol.mul(nadirShade), groundBounceReplace)
      return mix(skyCol, bounced, groundMask)
    }

    // Cloud-handover easing blends against the previous persistent target cubemap only when share < 1.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const blendPrev = (col: any, dir: any, lodLevel: number) => {
      const out = col.toVar()
      If(share.lessThan(0.999), () => {
        const prev = prevCube.sample(dir).level(float(lodLevel)).rgb
        out.assign(mix(prev, out, share))
      })
      return out
    }

    // Mip 0 (64x64): sharp mirror reflection, 1 sample per texel, every invocation participates.
    const invHalf0 = 2 / size
    const n0 = faceDir(gxF.add(0.5).mul(invHalf0).sub(1), gyF.add(0.5).mul(invHalf0).sub(1)).toVar()
    const col0 = blendPrev(sampleEnv(n0, float(0)), n0, 0)
    // Assign `depthNode` directly on the stacked store node: `.depth()` clones without pushing to the stack.
    const store0 = textureStore(storeTargets[0], coord, vec4(col0, float(1)))
    ;(store0 as unknown as { depthNode: unknown }).depthNode = faceU

    // Mips 1..LAST_LOD (32x32, 16x16, 8x8): GGX importance filter, aligned to 8x8 workgroup tiles
    // so entire workgroups pass or skip each mip without intra-warp divergence.
    for (let lod = 1; lod <= lastLod; lod++) {
      const w = size >> lod
      const taps = tapUniforms[lod - 1]
      const invW = float(kernelInvWeights[lod])
      const invHalf = 2 / w
      const targetTex = storeTargets[lod]
      If(gxU.lessThan(uint(w)).and(gyU.lessThan(uint(w))), () => {
        const n = faceDir(gxF.add(0.5).mul(invHalf).sub(1), gyF.add(0.5).mul(invHalf).sub(1)).toVar()
        const up = n.z.abs().lessThan(0.999).select(vec3(0, 0, 1), vec3(1, 0, 0))
        const tangent = up.cross(n).normalize().toVar()
        const bitangent = n.cross(tangent).toVar()
        const acc = vec3(0).toVar()
        Loop(samples, ({ i }) => {
          const tap = taps.element(i)
          const direction = tangent.mul(tap.x).add(bitangent.mul(tap.y)).add(n.mul(tap.z))
          acc.addAssign(sampleEnv(direction, tap.w).mul(tap.z))
        })
        acc.mulAssign(invW)
        const col = blendPrev(acc, n, lod)
        const storeLod = textureStore(targetTex, coord, vec4(col, float(1)))
        ;(storeLod as unknown as { depthNode: unknown }).depthNode = faceU
      })
    }
  })().computeKernel([WORKGROUP_SIZE, WORKGROUP_SIZE, 1])

  node.name = 'Sky reflection GGX compute prefilter'
  node.dispatchSize = dispatchSize
  return node
}

/**
 * Single-pass WebGPU compute GGX cubemap prefilter for SkyEnvironmentMap (#1658).
 *
 * Writes all 4 PMREM mip levels (`64, 32, 16, 8` px x 6 faces = `255 KiB` RGBA16F) in one
 * `[8, 8, 6]` workgroup dispatch of `8x8x1` threads into 4 `StorageArrayTexture`s, then copies
 * each mip into the persistent `CubeRenderTarget` (`target.texture`, `isPMREMTexture: true`)
 * so downstream materials never see a swapped `scene.environment` texture identity.
 */
export class SkyComputePmrem {
  readonly storageMips: THREE.StorageArrayTexture[]
  readonly computeNode: ReturnType<typeof buildSkyComputeNode>
  readonly dispatchSize: [number, number, number]
  readonly vramBytes: number
  private readonly copyRegions: THREE.Box3[]
  private readonly target: THREE.CubeRenderTarget
  private targetInitialized = false
  private disposed = false

  constructor(options: SkyComputePmremOptions) {
    const { size, lastLod, target } = options
    this.target = target
    this.storageMips = []
    this.copyRegions = []
    let bytes = 0
    for (let lod = 0; lod <= lastLod; lod++) {
      const w = size >> lod
      const tex = new THREE.StorageArrayTexture(w, w, CUBE_FACES)
      tex.name = `Sky PMREM compute mip ${lod}`
      tex.type = THREE.HalfFloatType
      tex.colorSpace = THREE.LinearSRGBColorSpace
      tex.generateMipmaps = false
      tex.mipmapsAutoUpdate = false
      this.storageMips.push(tex)
      this.copyRegions.push(new THREE.Box3(
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(w, w, CUBE_FACES),
      ))
      // RGBA16F = 8 bytes per texel across 6 faces.
      bytes += w * w * CUBE_FACES * 8
    }
    this.vramBytes = bytes
    this.dispatchSize = [size / WORKGROUP_SIZE, size / WORKGROUP_SIZE, CUBE_FACES]
    this.computeNode = buildSkyComputeNode(options, this.storageMips, this.dispatchSize)
  }

  private ensureTargetInitialized(renderer: THREE.WebGPURenderer): void {
    if (this.targetInitialized) return
    renderer.initRenderTarget(this.target)
    this.targetInitialized = true
  }

  /** Warm the compute pipeline and GPU targets under cover without marking the map ready. */
  discover(renderer: THREE.WebGPURenderer): void {
    if (this.disposed) return
    this.ensureTargetInitialized(renderer)
    renderer.compute(this.computeNode)
  }

  /** Run the single-pass compute prefilter and copy all 4 mips into the persistent target cubemap. */
  dispatch(renderer: THREE.WebGPURenderer): void {
    if (this.disposed) return
    this.ensureTargetInitialized(renderer)
    renderer.compute(this.computeNode)
    for (let lod = 0; lod < this.storageMips.length; lod++) {
      renderer.copyTextureToTexture(
        this.storageMips[lod],
        this.target.texture,
        this.copyRegions[lod],
        ZERO_ORIGIN,
        0,
        lod,
      )
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.computeNode.dispose()
    for (let i = 0; i < this.storageMips.length; i++) {
      deferTextureDispose(this.storageMips[i])
    }
    this.storageMips.length = 0
    this.copyRegions.length = 0
  }
}
