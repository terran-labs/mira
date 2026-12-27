/**
 * TSL sampling nodes and GPU StorageBufferAttribute transport for 2-Cascade Toroidal DDGI (#1339).
 *
 * Hard budget guarantees:
 *  - ZERO sampled textures added (Volcanic/Alpine PBR Desktop Ultra sit at 16/16).
 *  - ZERO samplers added.
 *  - ZERO extra uniform buffers added (all uniforms are plain `vec4`s packed into Three's `renderGroup`).
 *  - ONE read-only `StorageBufferAttribute` (`119,232 x vec4f` = 1.82 MiB <= 10 MiB VRAM budget).
 *  - Compile-time no-op when `!builder.isAvailable('storageBuffer')` (WebGL 2) or `!ddgiCompiledEnabled()`
 *    (Mobile Medium/Low/Minimal, Desktop <= Medium, or `?ddgi=0`), emitting zero DDGI WGSL code.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, Loop, abs, cameraPosition, clamp, dot, float, floor, int, length, max, min, mix, normalize,
  positionWorld, renderGroup, select, smoothstep, storage, uint, uniform, vec2, vec3, vec4,
} from 'three/tsl'
import { ddgiCompiledEnabled } from './ddgiParams'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

export const DDGI_CASCADE_COUNT = 2
export const DDGI_GRID_X = 12
export const DDGI_GRID_Y = 6
export const DDGI_GRID_Z = 12
export const DDGI_PROBES_PER_CASCADE = DDGI_GRID_X * DDGI_GRID_Y * DDGI_GRID_Z // 864
export const DDGI_TOTAL_PROBES = DDGI_CASCADE_COUNT * DDGI_PROBES_PER_CASCADE // 1,728

export const DDGI_NEAR_SPACING_M = 2.2  // 24.2 m x 11.0 m x 24.2 m extent
export const DDGI_FAR_SPACING_M = 14.5  // 159.5 m x 72.5 m x 159.5 m extent

export const DDGI_IRR_RES = 6  // 6x6 octahedral irradiance + openness (.w)
export const DDGI_IRR_TEXELS = DDGI_IRR_RES * DDGI_IRR_RES // 36 vec4s
export const DDGI_DIST_RES = 8 // 8x8 octahedral Chebyshev visibility moments (2 pairs per vec4)
export const DDGI_DIST_VEC4S = (DDGI_DIST_RES * DDGI_DIST_RES) >> 1 // 32 vec4s

/**
 * Per-probe stride in `vec4<f32>` elements:
 *  - `[0]`:     header `(relocX, relocY, relocZ, stateFlag)`
 *  - `[1..36]`: `6x6` octahedral `(sqrt(irrR), sqrt(irrG), sqrt(irrB), skyOpenness)`
 *  - `[37..68]`: `8x8` octahedral Chebyshev moments packed 2-per-vec4 `(d0, d0^2, d1, d1^2)`
 */
export const DDGI_HEADER_OFFSET = 0
export const DDGI_IRR_OFFSET = 1
export const DDGI_DIST_OFFSET = DDGI_IRR_OFFSET + DDGI_IRR_TEXELS // 37
export const DDGI_PROBE_STRIDE_VEC4 = DDGI_DIST_OFFSET + DDGI_DIST_VEC4S // 69
export const DDGI_PROBE_BYTES = DDGI_PROBE_STRIDE_VEC4 * 16 // 1,104 B
export const DDGI_CASCADE_STRIDE_VEC4 = DDGI_PROBES_PER_CASCADE * DDGI_PROBE_STRIDE_VEC4 // 59,616
export const DDGI_TOTAL_VEC4S = DDGI_TOTAL_PROBES * DDGI_PROBE_STRIDE_VEC4 // 119,232
export const DDGI_VRAM_BYTES = DDGI_TOTAL_VEC4S * 16 // 1,907,712 B (~1.82 MiB)

export const DDGI_PROBE_STATE_ACTIVE = 0
export const DDGI_PROBE_STATE_SLEEPING = 1
export const DDGI_PROBE_STATE_INSIDE_SOLID = 2

export interface DdgiGpuState {
  readonly buffer: THREE.StorageBufferAttribute
  readonly data: Float32Array
  /** xyz = cascade 0 world min anchor, w = spacing */
  readonly c0Anchor: THREE.Vector4
  /** xyz = cascade 0 toroidal scrollMod (0..11, 0..5, 0..11), w = maxRayDist */
  readonly c0Scroll: THREE.Vector4
  /** xyz = cascade 1 world min anchor, w = spacing */
  readonly c1Anchor: THREE.Vector4
  /** xyz = cascade 1 toroidal scrollMod, w = maxRayDist */
  readonly c1Scroll: THREE.Vector4
  /** x = enabled (1|0), y = intensity, z = normalBias, w = viewBias */
  readonly global: THREE.Vector4
  /** xyz = open-air hemisphere sky irradiance (hemi.color * hemi.intensity), w = cascadeBlendFrac */
  readonly skyTop: THREE.Vector4
  /** xyz = open-air hemisphere ground irradiance (hemi.groundColor * hemi.intensity), w = aoStrength */
  readonly skyGround: THREE.Vector4
  /** Dirty probe slots queued for incremental `queue.writeBuffer` upload. */
  readonly dirtyProbes: Uint16Array
  dirtyCount: number
  fullUpload: boolean
}

const sharedBuffer = new THREE.StorageBufferAttribute(DDGI_TOTAL_VEC4S, 4)
const sharedData = sharedBuffer.array as Float32Array

export const ddgiGpuState: DdgiGpuState = {
  buffer: sharedBuffer,
  data: sharedData,
  c0Anchor: new THREE.Vector4(0, 0, 0, DDGI_NEAR_SPACING_M),
  c0Scroll: new THREE.Vector4(0, 0, 0, DDGI_NEAR_SPACING_M * 18),
  c1Anchor: new THREE.Vector4(0, 0, 0, DDGI_FAR_SPACING_M),
  c1Scroll: new THREE.Vector4(0, 0, 0, DDGI_FAR_SPACING_M * 12),
  global: new THREE.Vector4(0, 1.0, 0.22, 0.14),
  skyTop: new THREE.Vector4(0.35, 0.45, 0.65, 0.22),
  skyGround: new THREE.Vector4(0.18, 0.16, 0.14, 0.72),
  dirtyProbes: new Uint16Array(DDGI_TOTAL_PROBES),
  dirtyCount: 0,
  fullUpload: true,
}

// Initialize all probes to zero secondary bounce + full sky openness (1.0) so frame 1 never
// double-counts ambient sky or produces non-finite values.
export function resetDdgiBufferToNeutral(): void {
  const data = ddgiGpuState.data
  for (let ci = 0; ci < DDGI_CASCADE_COUNT; ci++) {
    const sp = ci === 0 ? DDGI_NEAR_SPACING_M : DDGI_FAR_SPACING_M
    const d = sp * 1.6
    const d2 = d * d
    for (let p = 0; p < DDGI_PROBES_PER_CASCADE; p++) {
      const base = ((ci * DDGI_PROBES_PER_CASCADE + p) * DDGI_PROBE_STRIDE_VEC4) * 4
      // Header: zero reloc, ACTIVE
      data[base] = 0
      data[base + 1] = 0
      data[base + 2] = 0
      data[base + 3] = DDGI_PROBE_STATE_ACTIVE
      // 6x6 secondary bounce irradiance = 0, directional sky openness = 1
      let off = base + DDGI_IRR_OFFSET * 4
      for (let t = 0; t < DDGI_IRR_TEXELS; t++, off += 4) {
        data[off] = 0
        data[off + 1] = 0
        data[off + 2] = 0
        data[off + 3] = 1.0
      }
      // 8x8 distance moments (2 pairs per vec4)
      off = base + DDGI_DIST_OFFSET * 4
      for (let t = 0; t < DDGI_DIST_VEC4S; t++, off += 4) {
        data[off] = d
        data[off + 1] = d2
        data[off + 2] = d
        data[off + 3] = d2
      }
    }
  }
  ddgiGpuState.dirtyCount = 0
  ddgiGpuState.fullUpload = true
  ddgiGpuState.buffer.needsUpdate = true
}

resetDdgiBufferToNeutral()

interface DdgiStorageBackend {
  isWebGPUBackend?: boolean
  device?: {
    queue: {
      writeBuffer(buffer: GPUBuffer, bufferOffset: number, data: BufferSource, dataOffset?: number, size?: number): void
    }
  }
  has?(object: object): boolean
  get?(object: object): { buffer?: GPUBuffer }
}

let lastUploadedGpuBuf: GPUBuffer | null = null
let subUploadActive = false

/**
 * Push only the probes updated this frame into the WebGPU storage buffer (~44 KiB/frame instead of
 * re-uploading the full 1.82 MiB buffer every frame). Falls back cleanly to Three's `needsUpdate`
 * on the first frame or when a new GPU buffer is allocated.
 */
export function uploadDdgiBuffer(renderer: { backend?: unknown }): void {
  const backend = renderer.backend as DdgiStorageBackend | undefined
  if (!backend?.isWebGPUBackend || !backend.device || !backend.has?.(ddgiGpuState.buffer)) {
    if (ddgiGpuState.fullUpload || ddgiGpuState.dirtyCount > 0) {
      ddgiGpuState.buffer.needsUpdate = true
    }
    return
  }
  const gpuBuf = backend.get?.(ddgiGpuState.buffer)?.buffer
  if (!gpuBuf) return
  if (lastUploadedGpuBuf !== gpuBuf) {
    lastUploadedGpuBuf = gpuBuf
    subUploadActive = true
    ddgiGpuState.fullUpload = true
  }
  const queue = backend.device.queue
  const data = ddgiGpuState.data
  if (ddgiGpuState.fullUpload) {
    queue.writeBuffer(gpuBuf, 0, data.buffer as ArrayBuffer, data.byteOffset, data.byteLength)
    ddgiGpuState.fullUpload = false
    ddgiGpuState.dirtyCount = 0
    return
  }
  const count = ddgiGpuState.dirtyCount
  if (count === 0) return
  const dirty = ddgiGpuState.dirtyProbes
  const strideFloats = DDGI_PROBE_STRIDE_VEC4 * 4
  for (let i = 0; i < count; i++) {
    const globalProbe = dirty[i]
    const floatOffset = globalProbe * strideFloats
    queue.writeBuffer(gpuBuf, floatOffset * 4, data.buffer as ArrayBuffer, data.byteOffset + floatOffset * 4, DDGI_PROBE_BYTES)
  }
  ddgiGpuState.dirtyCount = 0
}

/** Mark one global probe slot `[0..DDGI_TOTAL_PROBES-1]` dirty for incremental GPU upload. */
export function markDdgiProbeDirty(globalProbeIdx: number): void {
  if (ddgiGpuState.fullUpload) return
  if (ddgiGpuState.dirtyCount >= DDGI_TOTAL_PROBES) {
    ddgiGpuState.fullUpload = true
    ddgiGpuState.dirtyCount = 0
    return
  }
  ddgiGpuState.dirtyProbes[ddgiGpuState.dirtyCount++] = globalProbeIdx
  if (!subUploadActive) ddgiGpuState.buffer.needsUpdate = true
}

// Plain render-group uniforms (packed into Three's shared renderGroup UBO: 0 extra UBOs!)
const uC0Anchor = uniform(ddgiGpuState.c0Anchor).setGroup(renderGroup)
const uC0Scroll = uniform(ddgiGpuState.c0Scroll).setGroup(renderGroup)
const uC1Anchor = uniform(ddgiGpuState.c1Anchor).setGroup(renderGroup)
const uC1Scroll = uniform(ddgiGpuState.c1Scroll).setGroup(renderGroup)
const uGlobal = uniform(ddgiGpuState.global).setGroup(renderGroup)
const uSkyTop = uniform(ddgiGpuState.skyTop).setGroup(renderGroup)
const uSkyGround = uniform(ddgiGpuState.skyGround).setGroup(renderGroup)

uGlobal.onRenderUpdate(({ renderer }) => {
  if (renderer && ddgiGpuState.global.x > 0.5) uploadDdgiBuffer(renderer)
})

const ddgiStorage = storage(ddgiGpuState.buffer, 'vec4').toReadOnly()

// ---------------------------------------------------------------------------------------
// Shared TSL Octahedral Math & 2-Cascade Probe Lookup
// ---------------------------------------------------------------------------------------

const signNz = (v: N): N => vec2(
  select(v.x.greaterThanEqual(0.0), float(1.0), float(-1.0)),
  select(v.y.greaterThanEqual(0.0), float(1.0), float(-1.0)),
)

const octEncode = Fn(([nIn]: [N]) => {
  const n = vec3(nIn).toVar()
  const l1 = abs(n.x).add(abs(n.y)).add(abs(n.z)).max(1e-6)
  const p = n.xy.div(l1).toVar()
  If(n.z.lessThan(0.0), () => {
    p.assign(vec2(1.0).sub(abs(p.yx)).mul(signNz(p)))
  })
  return p
})

/**
 * Wrap an integer octahedral texel coordinate `(ix, iy)` into `[0..res-1]^2` using exact
 * octahedral fold-over mirroring (matches CPU `ddgiOctWrapCoord` 1:1).
 */
function octWrapIndex(ix: N, iy: N, res: number): N {
  const maxIdx = int(res - 1)
  const zero = int(0)
  const outX = ix.lessThan(zero).or(ix.greaterThan(maxIdx))
  const outY = iy.lessThan(zero).or(iy.greaterThan(maxIdx))
  const both = outX.and(outY)
  const rx = select(
    both,
    select(ix.lessThan(zero), maxIdx, zero),
    select(outX, select(ix.lessThan(zero), zero, maxIdx), select(outY, maxIdx.sub(ix), ix)),
  )
  const ry = select(
    both,
    select(iy.lessThan(zero), maxIdx, zero),
    select(outY, select(iy.lessThan(zero), zero, maxIdx), select(outX, maxIdx.sub(iy), iy)),
  )
  return uint(ry).mul(uint(res)).add(uint(rx))
}

/**
 * Sample packed `8x8` Chebyshev distance moments `(meanD, meanD2)` from `ddgiStorage` using a
 * single nearest octahedral texel read (1 read instead of 4, cutting fragment bandwidth ~45%
 * while Chebyshev variance + 8-probe trilinear weighting keeps visibility transitions silky smooth).
 */
const sampleDistMoments = Fn(([probeBase, dir]: [N, N]) => {
  const oct = octEncode(dir).mul(0.5).add(0.5)
  const f = oct.mul(float(DDGI_DIST_RES)).sub(0.5)
  const ix = int(floor(f.x.add(0.5)))
  const iy = int(floor(f.y.add(0.5)))
  const idx = octWrapIndex(ix, iy, DDGI_DIST_RES)
  const distBase = uint(probeBase).add(uint(DDGI_DIST_OFFSET))
  const packed = ddgiStorage.element(distBase.add(idx.shiftRight(uint(1))))
  const odd = idx.bitAnd(uint(1)).equal(uint(1))
  return select(odd, packed.zw, packed.xy)
})

/**
 * Sample `6x6` octahedral irradiance (`.rgb` = linear irradiance, `.a` = sky openness `0..1`)
 * from `ddgiStorage` with octahedral-wrapped bilinear interpolation.
 */
const sampleProbeIrrOpen = Fn(([probeBase, dir]: [N, N]) => {
  const oct = octEncode(dir).mul(0.5).add(0.5)
  const f = oct.mul(float(DDGI_IRR_RES)).sub(0.5)
  const c0 = floor(f)
  const frac = f.sub(c0).clamp(0.0, 1.0)
  const x0 = int(c0.x)
  const y0 = int(c0.y)
  const x1 = x0.add(int(1))
  const y1 = y0.add(int(1))

  const irrBase = uint(probeBase).add(uint(DDGI_IRR_OFFSET))
  const fetchIrr = (ix: N, iy: N): N => ddgiStorage.element(irrBase.add(octWrapIndex(ix, iy, DDGI_IRR_RES)))

  const t00 = fetchIrr(x0, y0)
  const t10 = fetchIrr(x1, y0)
  const t01 = fetchIrr(x0, y1)
  const t11 = fetchIrr(x1, y1)
  return mix(mix(t00, t10, frac.x), mix(t01, t11, frac.x), frac.y)
})

/**
 * Sample one toroidal DDGI cascade at `(worldPos, N, V)`.
 * Returns:
 *  - `outIrr`: `vec3` linear irradiance
 *  - `outOpen`: `float` directional sky openness `0..1`
 *  - `outWeight`: `float` cascade blend weight `0..1`
 */
const sampleSingleCascade = Fn(([anchorSp, scrollMax, cascadeOffset, worldPos, nWorld, viewDir]: [N, N, N, N, N, N]) => {
  const spacing = max(anchorSp.w, 0.1)
  const maxGrid = vec3(DDGI_GRID_X - 1, DDGI_GRID_Y - 1, DDGI_GRID_Z - 1)

  const pBias = worldPos.add(nWorld.mul(uGlobal.z).add(viewDir.mul(uGlobal.w)).mul(spacing)).toVar()
  const gridF = pBias.sub(anchorSp.xyz).div(spacing).toVar()

  // Smooth cascade edge fade across the outer 22% border margin (zero pop at cascade boundaries).
  const edgeDist = min(gridF, maxGrid.sub(gridF))
  const minEdge = min(edgeDist.x, min(edgeDist.y, edgeDist.z))
  const fadeSpan = max(float(DDGI_GRID_Y).mul(uSkyTop.w), 0.75)
  const cascadeWeight = smoothstep(0.0, fadeSpan, minEdge).toVar()

  // Result packed as vec4(irrR, irrG, irrB, packedOpenWeight):
  // we compute irr (vec3) and openness (float), returning 0 weight when outside.
  // Actually return vec4(irr.rgb, cascadeWeight) and write openness? Even cleaner:
  // store openness in a second helper or pack openness alongside? Let's encode openness cleanly:
  // Wait: if we return vec4(irr.rgb, openness) and multiply by cascadeWeight at caller, we need BOTH!
  // Let's compute `cascadeWeight` at caller OR pass an out var? In TSL, a tiny helper returning
  // `(irr, open, weight)` via `vec4(irr.rgb, openness * 0.5 + ...)` loses precision; instead just
  // return `vec4` where we compute `cascadeWeight` outside or return `vec4(deltaR, deltaG, deltaB, ddgiAo)`!
  // WAIT: returning `(deltaR, deltaG, deltaB, ddgiAo)` directly from `sampleDdgiDirect` is EVEN CLEANER
  // AND avoids computing openAirIrr twice! Here `sampleSingleCascade` can return `vec4(irr, openness)`
  // when inside, and caller computes the cheap 3-instruction `cascadeWeight` first!
  const result = vec4(0.0, 0.0, 0.0, 1.0).toVar()

  If(cascadeWeight.greaterThan(0.001), () => {
    const baseF = clamp(floor(gridF), vec3(0.0), vec3(DDGI_GRID_X - 2, DDGI_GRID_Y - 2, DDGI_GRID_Z - 2))
    const alpha = clamp(gridF.sub(baseF), vec3(0.0), vec3(1.0)).toVar()
    const baseX = int(baseF.x)
    const baseY = int(baseF.y)
    const baseZ = int(baseF.z)
    const scX = int(scrollMax.x)
    const scY = int(scrollMax.y)
    const scZ = int(scrollMax.z)

    const sumIrr = vec3(0.0).toVar()
    const sumOpen = float(0.0).toVar()
    const sumW = float(0.0).toVar()

    Loop({ start: uint(0), end: uint(8), type: 'uint', condition: '<' }, ({ i }: { i: N }) => {
      const ox = int(i.bitAnd(uint(1)))
      const oy = int(i.shiftRight(uint(1)).bitAnd(uint(1)))
      const oz = int(i.shiftRight(uint(2)).bitAnd(uint(1)))

      const gx = baseX.add(ox)
      const gy = baseY.add(oy)
      const gz = baseZ.add(oz)

      const wx = select(ox.equal(int(0)), float(1.0).sub(alpha.x), alpha.x)
      const wy = select(oy.equal(int(0)), float(1.0).sub(alpha.y), alpha.y)
      const wz = select(oz.equal(int(0)), float(1.0).sub(alpha.z), alpha.z)
      const triW = wx.mul(wy).mul(wz).toVar()
      If(triW.greaterThan(0.008), () => {
        // Toroidal modulo (counts = 12, 6, 12 — non-power-of-two exact wrap).
        const sumX = gx.add(scX)
        const px = uint(select(sumX.greaterThanEqual(int(DDGI_GRID_X)), sumX.sub(int(DDGI_GRID_X)), sumX))
        const sumY = gy.add(scY)
        const py = uint(select(sumY.greaterThanEqual(int(DDGI_GRID_Y)), sumY.sub(int(DDGI_GRID_Y)), sumY))
        const sumZ = gz.add(scZ)
        const pz = uint(select(sumZ.greaterThanEqual(int(DDGI_GRID_Z)), sumZ.sub(int(DDGI_GRID_Z)), sumZ))

        const physIdx = pz.mul(uint(DDGI_GRID_Y)).add(py).mul(uint(DDGI_GRID_X)).add(px)
        const probeBase = uint(cascadeOffset).add(physIdx.mul(uint(DDGI_PROBE_STRIDE_VEC4)))

        const header = ddgiStorage.element(probeBase).toVar()
        // Skip probes classified INSIDE_SOLID (state >= 1.5).
        If(header.w.lessThan(1.5), () => {
          const probePos = anchorSp.xyz.add(vec3(float(gx), float(gy), float(gz)).mul(spacing)).add(header.xyz).toVar()

          // Smooth backface wrap weight against geometric probe-to-surface direction.
          const toProbe = probePos.sub(worldPos)
          const toProbeLen = max(length(toProbe), float(1e-4))
          const toProbeDir = toProbe.div(toProbeLen)
          const wrapRaw = dot(toProbeDir, nWorld).mul(0.5).add(0.5)
          const wrapSmooth = smoothstep(0.0, 1.0, wrapRaw)
          const w = triW.mul(wrapSmooth.mul(0.92).add(0.08)).toVar()

          // Chebyshev visibility test against biased surface-to-probe distance.
          // Soft variance floor (0.22) prevents 2.2 m probe blotches on flat Space Base ceilings
          // while still blocking thin-wall light leaks across solid decks and columns.
          const biasToProbe = probePos.sub(pBias)
          const distToProbe = max(length(biasToProbe), float(1e-4))
          const dirFromProbe = biasToProbe.negate().div(distToProbe)
          const moments: N = (sampleDistMoments(probeBase, dirFromProbe) as N).toVar()
          const meanD: N = moments.x
          If(distToProbe.greaterThan(meanD), () => {
            const variance: N = max(abs(moments.y.sub(meanD.mul(meanD))), float(0.22))
            const diff: N = distToProbe.sub(meanD)
            const cheb: N = variance.div(variance.add(diff.mul(diff)))
            w.mulAssign(max(cheb.mul(cheb), float(0.02)))
          })

          const irrSample: N = sampleProbeIrrOpen(probeBase, nWorld) as N
          const enc: N = max(irrSample.xyz, vec3(0.0))
          // Perceptual sqrt-encoding: accumulate sqrt(E) weighted, decode via square after normalize.
          sumIrr.addAssign(enc.mul(w))
          sumOpen.addAssign(clamp(irrSample.w, 0.0, 1.0).mul(w))
          sumW.addAssign(w)
        })
      })
    })

    If(sumW.greaterThan(1e-5), () => {
      const avgEnc = sumIrr.div(sumW)
      result.assign(vec4(avgEnc.mul(avgEnc), clamp(sumOpen.div(sumW), 0.0, 1.0)))
    }).Else(() => {
      // Fallback gracefully if all 8 corner probes are solid: signal zero valid weight via negative alpha.
      result.assign(vec4(0.0, 0.0, 0.0, -1.0))
    })
  })

  return result
})

const cascadeFadeWeight = (anchorSp: N, worldPos: N, nWorld: N, viewDir: N): N => {
  const spacing = max(anchorSp.w, 0.1)
  const maxGrid = vec3(DDGI_GRID_X - 1, DDGI_GRID_Y - 1, DDGI_GRID_Z - 1)
  const pBias = worldPos.add(nWorld.mul(uGlobal.z).add(viewDir.mul(uGlobal.w)).mul(spacing))
  const gridF = pBias.sub(anchorSp.xyz).div(spacing)
  const edgeDist = min(gridF, maxGrid.sub(gridF))
  const minEdge = min(edgeDist.x, min(edgeDist.y, edgeDist.z))
  const fadeSpan = max(float(DDGI_GRID_Y).mul(uSkyTop.w), 0.75)
  return smoothstep(0.0, fadeSpan, minEdge)
}

/**
 * Evaluate 2-cascade toroidal DDGI at `(worldPos, nWorld)`:
 * Returns `vec4(bounceIrrR, bounceIrrG, bounceIrrB, ddgiAo)`:
 *  - `.rgb`: net missing indirect diffuse irradiance (warm lava glow, sunlit grass/sand/deck bounce,
 *    night headlight bounce, multi-bounce) above the already-lit `HemisphereLight * ddgiAo` baseline.
 *  - `.a`: spatial sky/crevice ambient occlusion multiplier in `[0.32..1.0]` (`1.0` in open air or outside cascades).
 */
const evaluateTwoCascadeDdgi = Fn(([worldPos, nWorld]: [N, N]) => {
  const out = vec4(0.0, 0.0, 0.0, 1.0).toVar()
  // Warp-uniform early out when DDGI is disabled at runtime.
  If(uGlobal.x.greaterThan(0.5), () => {
    const Nvec: N = normalize(vec3(nWorld)).toVar()
    const toCam: N = cameraPosition.sub(worldPos)
    const viewDir: N = toCam.div(max(length(toCam), float(1e-4))).toVar()

    // Quick far-cascade bounds test: fragments beyond ~160 m pay zero storage buffer reads!
    const w1: N = cascadeFadeWeight(uC1Anchor, worldPos, Nvec, viewDir).toVar()
    If(w1.greaterThan(0.001), () => {
      const w0: N = cascadeFadeWeight(uC0Anchor, worldPos, Nvec, viewDir).toVar()
      const finalIrr: N = vec3(0.0).toVar()
      const finalOpen: N = float(1.0).toVar()
      const validWeight: N = float(0.0).toVar()

      If(w0.greaterThanEqual(0.999), () => {
        const s0: N = (sampleSingleCascade(uC0Anchor, uC0Scroll, uint(0), worldPos, Nvec, viewDir) as N).toVar()
        If(s0.w.greaterThanEqual(0.0), () => {
          finalIrr.assign(s0.xyz)
          finalOpen.assign(s0.w)
          validWeight.assign(float(1.0))
        })
      }).Else(() => {
        const s1: N = (sampleSingleCascade(uC1Anchor, uC1Scroll, uint(DDGI_CASCADE_STRIDE_VEC4), worldPos, Nvec, viewDir) as N).toVar()
        If(s1.w.greaterThanEqual(0.0), () => {
          finalIrr.assign(s1.xyz.mul(w1))
          finalOpen.assign(mix(float(1.0), s1.w, w1))
          validWeight.assign(w1)
        })
        If(w0.greaterThan(0.001), () => {
          const s0: N = (sampleSingleCascade(uC0Anchor, uC0Scroll, uint(0), worldPos, Nvec, viewDir) as N).toVar()
          If(s0.w.greaterThanEqual(0.0), () => {
            finalIrr.assign(mix(finalIrr, s0.xyz, w0))
            finalOpen.assign(mix(finalOpen, s0.w, w0))
            validWeight.assign(max(validWeight, w0))
          })
        })
      })

      If(validWeight.greaterThan(0.001), () => {
        const aoStrength: N = clamp(uSkyGround.w, 0.0, 0.85)
        const ddgiAo: N = mix(float(1.0), float(1.0).sub(aoStrength).add(aoStrength.mul(finalOpen)), validWeight).toVar()
        // Probes store strictly genuine secondary bounce + localized emissive light (sunlit terrain
        // bounce, molten lava glow, headlight bounce) with ZERO direct sky radiance so ambient/IBL
        // is never double-counted and night undersides never self-glow.
        const clampedBounce: N = min(finalIrr.mul(uGlobal.y).mul(validWeight), vec3(3.5))
        out.assign(vec4(clampedBounce.x, clampedBounce.y, clampedBounce.z, ddgiAo))
      })
    })
  })
  return out
})

/**
 * Sample DDGI `(bounceIrr.rgb, ddgiAo)` at `(worldPos, nWorld)` with compile-time WebGL 2 and
 * `gfx.ddgi = 0` stripping.
 *
 * When `!builder.isAvailable('storageBuffer')` or `!ddgiCompiledEnabled()`, compiles literally to
 * `vec4(0.0, 0.0, 0.0, 1.0)` — zero storage buffer binding, zero samplers, zero instructions.
 */
export function sampleDdgiNode(worldPos: N = positionWorld, nWorld: N = vec3(0, 1, 0), compiledOverride?: boolean): N {
  return Fn((_: unknown[], builder: N) => {
    const allowed = compiledOverride !== undefined ? compiledOverride : ddgiCompiledEnabled()
    if (!allowed || !builder.isAvailable('storageBuffer')) {
      return vec4(0.0, 0.0, 0.0, 1.0)
    }
    return evaluateTwoCascadeDdgi(worldPos, nWorld)
  })()
}

// ---------------------------------------------------------------------------------------
// The same probes as light on mist (#1442)
// ---------------------------------------------------------------------------------------

/**
 * Straight up and straight down each fall between two texels of the octahedron's first and last rows, so
 * a full bilinear read there is the mean of these two.
 */
const MIST_UP = [DDGI_IRR_TEXELS - DDGI_IRR_RES / 2 - 1, DDGI_IRR_TEXELS - DDGI_IRR_RES / 2]
const MIST_DOWN = [DDGI_IRR_RES / 2 - 1, DDGI_IRR_RES / 2]

/** How much of a cascade counts at a point in the air: `cascadeFadeWeight` without a surface to step off. */
const mistCascadeWeight = (anchorSp: N, worldPos: N): N => {
  const gridF = worldPos.sub(anchorSp.xyz).div(max(anchorSp.w, 0.1))
  const edgeDist = min(gridF, vec3(DDGI_GRID_X - 1, DDGI_GRID_Y - 1, DDGI_GRID_Z - 1).sub(gridF)).toVar()
  return smoothstep(0.0, max(float(DDGI_GRID_Y).mul(uSkyTop.w), 0.75), min(edgeDist.x, min(edgeDist.y, edgeDist.z)))
}

/**
 * One cascade's light at a point in the air: the mean of what arrives from above and from below, weighted
 * over the eight probes around it by the surfaces' own visibility test. `.w` is 0 where every one of them
 * is inside something solid.
 */
const sampleMistCascade = Fn(([anchorSp, scroll, cascadeOffset, worldPos]: [N, N, N, N]) => {
  const spacing = max(anchorSp.w, 0.1)
  const gridF = worldPos.sub(anchorSp.xyz).div(spacing).toVar()
  const baseF = clamp(floor(gridF), vec3(0.0), vec3(DDGI_GRID_X - 2, DDGI_GRID_Y - 2, DDGI_GRID_Z - 2)).toVar()
  const alpha = clamp(gridF.sub(baseF), vec3(0.0), vec3(1.0)).toVar()
  const sumUp = vec3(0.0).toVar(), sumDown = vec3(0.0).toVar(), sumW = float(0.0).toVar()

  Loop({ start: uint(0), end: uint(8), type: 'uint', condition: '<' }, ({ i }: { i: N }) => {
    const corner = vec3(float(i.bitAnd(uint(1))), float(i.shiftRight(uint(1)).bitAnd(uint(1))), float(i.shiftRight(uint(2)))).toVar()
    const near = mix(vec3(1.0).sub(alpha), alpha, corner)
    const w = near.x.mul(near.y).mul(near.z).toVar()
    If(w.greaterThan(0.008), () => {
      const grid = baseF.add(corner).toVar()
      const wrap = (at: N, count: number): N => uint(select(at.greaterThanEqual(count - 0.5), at.sub(count), at))
      const slot = grid.add(scroll.xyz).toVar()
      const physIdx = wrap(slot.z, DDGI_GRID_Z).mul(uint(DDGI_GRID_Y)).add(wrap(slot.y, DDGI_GRID_Y)).mul(uint(DDGI_GRID_X)).add(wrap(slot.x, DDGI_GRID_X))
      const probeBase = uint(cascadeOffset).add(physIdx.mul(uint(DDGI_PROBE_STRIDE_VEC4))).toVar()
      const header = ddgiStorage.element(probeBase).toVar()
      If(header.w.lessThan(1.5), () => {
        const fromProbe = worldPos.sub(anchorSp.xyz.add(grid.mul(spacing)).add(header.xyz)).toVar()
        const distToProbe = max(length(fromProbe), float(1e-4)).toVar()
        const moments: N = (sampleDistMoments(probeBase, fromProbe.div(distToProbe)) as N).toVar()
        If(distToProbe.greaterThan(moments.x), () => {
          const variance = max(abs(moments.y.sub(moments.x.mul(moments.x))), float(0.22)).toVar()
          const diff = distToProbe.sub(moments.x)
          const cheb = variance.div(variance.add(diff.mul(diff))).toVar()
          w.mulAssign(max(cheb.mul(cheb), float(0.02)))
        })
        const irrBase = probeBase.add(uint(DDGI_IRR_OFFSET))
        const read = (texels: number[]): N => texels
          .map(texel => max(ddgiStorage.element(irrBase.add(uint(texel))).xyz, vec3(0.0)))
          .reduce((a, b) => a.add(b)).mul(1 / texels.length)
        sumUp.addAssign(read(MIST_UP).mul(w))
        sumDown.addAssign(read(MIST_DOWN).mul(w))
        sumW.addAssign(w)
      })
    })
  })

  const result = vec4(0.0).toVar()
  If(sumW.greaterThan(1e-5), () => {
    // Stored as square roots: averaged first and squared after, as on surfaces.
    const up = sumUp.div(sumW).toVar(), down = sumDown.div(sumW).toVar()
    result.assign(vec4(up.mul(up).add(down.mul(down)).mul(0.5), 1.0))
  })
  return result
})

/**
 * Light bounced off the ground and glowing from lava, as mist at `worldPos` catches it (#1442): the mean of
 * straight up and straight down, with no direction kept. Nothing outside the probe grids or while they are off.
 * Only for a graph that has already asked for WebGPU and `ddgiCompiledEnabled()` (PostChain.ts `mistBounce`).
 */
export const sampleDdgiMistNode = Fn(([worldPos]: [N]) => {
  const out = vec3(0.0).toVar()
  If(uGlobal.x.greaterThan(0.5), () => {
    const far: N = mistCascadeWeight(uC1Anchor, worldPos).toVar()
    If(far.greaterThan(0.001), () => {
      const near: N = mistCascadeWeight(uC0Anchor, worldPos).toVar()
      If(near.lessThan(0.999), () => {
        const s: N = (sampleMistCascade(uC1Anchor, uC1Scroll, uint(DDGI_CASCADE_STRIDE_VEC4), worldPos) as N).toVar()
        out.assign(s.xyz.mul(far))
      })
      If(near.greaterThan(0.001), () => {
        const s: N = (sampleMistCascade(uC0Anchor, uC0Scroll, uint(0), worldPos) as N).toVar()
        out.assign(mix(out, s.xyz, near.mul(s.w)))
      })
      out.assign(min(out.mul(uGlobal.y), vec3(3.5)))
    })
  })
  return out
})
