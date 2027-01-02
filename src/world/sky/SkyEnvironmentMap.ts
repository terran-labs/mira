import * as THREE from 'three/webgpu'
import { Fn, If, Loop, cubeTexture, float, positionWorldDirection, uniform, uniformArray, vec3, vec4 } from 'three/tsl'
import { flashSwitches } from '../../core/flashSwitches'
import { longFrames } from '../../core/longFrames'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { postCloudHandover } from '../../fx/post/params'
import type { AlienSkyMesh } from './AlienSkyMesh'
import { evenClouds, paintedCloudsHidden } from './evenClouds'
import { foldGround } from './skyGroundFold'
import { SkyComputePmrem, isWebGpuComputeCapable } from './skyComputePmrem'
import { effectiveVehicleReflectionMode } from '../../vehicles/skins/vehicleReflections'

/** Lower-hemisphere terrain ground bounce gain folded into SkyEnvironmentMap IBL (#549 Option B, calibrated for #659). */
export const IBL_GROUND_BOUNCE_GAIN = 1.15
const BOUNCE_REFRESH_SQ = 0.0004
const BOUNCE_REFRESH_REL = 0.15
const BOUNCE_REFRESH_MIN_ELAPSED = 0.5

/** Whether a change in lower-hemisphere ground bounce warrants refreshing the filtered IBL cubemap. */
export function groundBounceRefreshDue(
  curR: number, curG: number, curB: number, curGain: number,
  capR: number, capG: number, capB: number, capGain: number,
  elapsed: number,
  curReplace = 0,
  capReplace = 0,
): boolean {
  const curOn = curGain > 0
  const capOn = capGain > 0
  if (curOn !== capOn) return true
  if (Math.abs(curReplace - capReplace) > 0.12 && elapsed >= BOUNCE_REFRESH_MIN_ELAPSED) return true
  if (!curOn) return false
  if (elapsed < BOUNCE_REFRESH_MIN_ELAPSED) return false
  const dr = curR * curGain - capR * capGain
  const dg = curG * curGain - capG * capGain
  const db = curB * curGain - capB * capGain
  const diffSq = dr * dr + dg * dg + db * db
  if (diffSq > BOUNCE_REFRESH_SQ) return true
  const capSq = (capR * capGain) ** 2 + (capG * capGain) ** 2 + (capB * capGain) ** 2
  const curSq = (curR * curGain) ** 2 + (curG * curGain) ** 2 + (curB * curGain) ** 2
  const refSq = Math.max(capSq, curSq)
  return refSq > 1e-8 && diffSq > refSq * BOUNCE_REFRESH_REL * BOUNCE_REFRESH_REL
}

const SIZE = 64
const LAST_LOD = 3 // The roughest level is still an 8 px cubemap, as in Three's PMREM.
const SAMPLES = 32
const COS_BIG_JUMP = Math.cos(Math.PI / 18)
const COS_STEP = Math.cos(Math.PI / 30)
/** Round the horizon the sky's light changes many times faster per degree: the sun height (sine) inside which the refresh is continuous. */
export const TWILIGHT_BAND = 0.2
/** Minimum frames between new sky captures in single-pass compute mode, preserving the fragment path's 5-frame cadence cap (#1658). */
export const COMPUTE_CAPTURE_COOLDOWN_FRAMES = 5
/** In that band a refresh is due as soon as the sun has moved a tenth of a degree: with the sun moving, one capture every five frames. */
const COS_TWILIGHT_STEP = Math.cos(Math.PI / 1800)

/**
 * Whether the reflections are due a new capture. `dot` is the cosine between the sun now and
 * the sun at the last capture, `sunY` its height now, `elapsed` the seconds since.
 *
 * By day the sky changes slowly: 6 degrees of travel and 4 s (2 s after a jump of 10 degrees).
 * Through sunrise and sunset that left the reflections and the sky's fill a whole dawn behind
 * and then moved them in one step: measured in Chrome on 7 December 2026, a refresh every 1.5
 * degrees still changed the frame's mean brightness by 20 to 35 percent each time (issue 415).
 * Inside TWILIGHT_BAND the map is therefore refreshed as fast as it can be, one draw of the
 * five-frame cycle a frame, for as long as the sun is moving. A still sun costs nothing.
 */
export function skyRefreshDue(dot: number, sunY: number, elapsed: number, quality: number): boolean {
  if (Math.abs(sunY) < TWILIGHT_BAND) return dot <= COS_TWILIGHT_STEP
  if (dot > COS_STEP) return false
  return elapsed >= (dot < COS_BIG_JUMP ? 2 / (quality > 1 ? quality : 1) : 4)
}

/**
 * Whether Fire's sky has moved on from the captured one while the sun hardly did (#1813): its storm
 * (AlienSkyMesh.volcanicCosmic.y), which takes the blue rim away and raises a red plume, or the dip of the horizon as
 * the player climbs. Both are 0 on every other world.
 */
export function fireRefreshDue(capturedStorm: number, storm: number, capturedDip: number, dip: number, elapsed: number): boolean {
  return (Math.abs(storm - capturedStorm) > 0.04 || Math.abs(dip - capturedDip) > 0.04) && elapsed >= 2
}

/**
 * How long the reflections take to follow the clouds from painted to volume and back where the clouds themselves swap
 * at once (post.cloudHandover at 0). Where the clouds fade, the reflections take as long as they do.
 */
const CLOUD_EASE_SECONDS = 0.6

function target(mips: boolean, depthBuffer = false) {
  return new THREE.CubeRenderTarget(SIZE, {
    minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: mips, type: THREE.HalfFloatType,
    colorSpace: THREE.LinearSRGBColorSpace, depthBuffer,
  })
}

// Precompute GGX importance samples once. With view = normal, the reflected ray has
// cos(theta) = (1 - u - alpha²*u) / (1 - u + alpha²*u). Stratify the upper hemisphere
// and choose a source mip by the solid angle represented by each direction.
function kernel(lod: number): THREE.Vector4[] {
  // Inverse of r187 PMREMNode's roughnessToMip(r) = maxLod * r * (2 - r).
  const roughness = 1 - Math.sqrt(1 - lod / LAST_LOD)
  const alpha2 = roughness ** 4
  return Array.from({ length: SAMPLES }, (_, i) => {
    if (!lod) return new THREE.Vector4(0, 0, 1, 0)
    const u = (i + 0.5) / (SAMPLES * (1 + alpha2))
    const denom = 1 - u + alpha2 * u
    const z = (1 - u - alpha2 * u) / denom
    const radial = Math.sqrt(Math.max(0, 1 - z * z))
    const phi = i * Math.PI * (3 - Math.sqrt(5))
    const mip = Math.log2(SIZE * Math.sqrt(6 * alpha2 / (SAMPLES * (1 + alpha2))) / denom) + 0.5
    return new THREE.Vector4(radial * Math.cos(phi), radial * Math.sin(phi), z, Math.max(0, mip))
  })
}

function skyFilter(
  source: THREE.CubeTexture,
  taps: ReturnType<typeof uniformArray<'vec4'>>,
  sharp: ReturnType<typeof uniform<'float'>>,
  share: ReturnType<typeof uniform<'float'>>,
  invWeight: ReturnType<typeof uniform<'float'>>,
  groundBounce: ReturnType<typeof uniform<'vec3'>>,
  groundBounceGain: ReturnType<typeof uniform<'float'>>,
  groundBounceReplace: ReturnType<typeof uniform<'float'>>,
  groundDip: ReturnType<typeof uniform<'float'>>,
  horizonBand: ReturnType<typeof uniform<'float'>>,
) {
  const radiance = cubeTexture(source)
  const material = new THREE.NodeMaterial()
  material.name = 'Sky reflection GGX filter'
  material.side = THREE.BackSide
  material.depthWrite = material.depthTest = false
  // The filtered picture lies over the one before it by its alpha. At 1 it replaces it; below 1 the two are mixed in
  // place, so easing from one sky to another needs no second set of filtered maps.
  material.blending = THREE.CustomBlending
  material.blendSrc = THREE.SrcAlphaFactor
  material.blendDst = THREE.OneMinusSrcAlphaFactor
  material.blendSrcAlpha = THREE.OneFactor
  material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor
  material.fragmentNode = Fn(() => {
    const n = positionWorldDirection.normalize().toVar()
    const color = vec3(0).toVar()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const sampleEnv = (dir: any, lod: any) => {
      const skyCol = radiance.sample(dir).level(lod).rgb
      return foldGround(skyCol, dir, groundBounce, groundBounceGain, groundBounceReplace, groundDip, horizonBand)
    }
    If(sharp.greaterThan(0), () => {
      color.assign(sampleEnv(n, float(0)))
    }).Else(() => {
      const up = n.z.abs().lessThan(0.999).select(vec3(0, 0, 1), vec3(1, 0, 0))
      const t = up.cross(n).normalize().toVar()
      const b = n.cross(t).toVar()
      Loop(SAMPLES, ({ i }) => {
        const s = taps.element(i)
        const direction = t.mul(s.x).add(b.mul(s.y)).add(n.mul(s.z))
        color.addAssign(sampleEnv(direction, s.w).mul(s.z))
      })
      color.mulAssign(invWeight)
    })
    return vec4(color, share)
  })()
  return material
}

/** Capture the live sky once per refresh, then filter one whole roughness level per draw. */
export class SkyEnvironmentMap {
  private readonly capture = new THREE.Scene()
  // Match the main scene's depth24plus attachment on the 128x128 capture cubemap so AlienSkyMesh
  // (141 KB) shares one GPURenderPipeline across sky capture and main rendering instead of compiling twice.
  private readonly source = target(true, true)
  private readonly target = target(false)
  private readonly skyCamera = new THREE.CubeCamera(0.1, 20000, this.source)
  private readonly filterCamera = new THREE.CubeCamera(0.1, 10, this.target)
  private readonly kernels = Array.from({ length: LAST_LOD + 1 }, (_, i) => kernel(i))
  private readonly kernelInvWeights = this.kernels.map(taps => {
    let sum = 0
    for (let i = 0; i < taps.length; i++) sum += taps[i].z
    return sum > 0 ? 1 / sum : 1
  })
  private readonly taps = uniformArray<'vec4'>(this.kernels[0], 'vec4')
  private readonly sharp = uniform(1)
  /** How much of the new picture this round of filtering lays over the old one. */
  private readonly share = uniform(1)
  private readonly invWeight = uniform(this.kernelInvWeights[0])
  private readonly groundBounce = uniform(new THREE.Vector3())
  private readonly groundBounceGain = uniform(0)
  private readonly groundBounceReplace = uniform(0)
  private readonly groundDip = uniform(0)
  private readonly horizonBand = uniform(effectiveVehicleReflectionMode() >= 1 ? 1 : 0)
  private readonly filter: THREE.Mesh<THREE.BoxGeometry, THREE.NodeMaterial> | null = null
  private readonly computePmrem: SkyComputePmrem | null = null
  private readonly capturedSun = new THREE.Vector3()
  private readonly capturedBounce = new THREE.Vector3()
  private capturedBounceGain = 0
  private capturedBounceReplace = 0
  private capturedHorizonBand = 0
  private capturedEven = false
  private capturedStorm = 0
  private capturedDip = 0
  private easeLeft = 0
  private sinceRound = 0
  private readonly previous: THREE.Texture | null
  private readonly previousIntensity: number
  private readonly previousStats: unknown
  private disposed = false
  private dirty = true
  private discovered = false
  private elapsed = Infinity
  private nextLod = -1
  private computeCooldown = 0
  readonly stats = {
    captures: 0,
    lastCpuMs: 0,
    totalCpuMs: 0,
    size: SIZE,
    mode: 'fragment' as 'fragment' | 'compute',
    computeDispatches: 0,
  }

  constructor(private readonly scene: THREE.Scene, private readonly renderer: THREE.WebGPURenderer, private readonly sky: AlienSkyMesh) {
    this.previousStats = scene.userData.skyEnvironment
    this.previous = scene.environment
    this.previousIntensity = scene.environmentIntensity
    scene.environmentIntensity = 0.15
    const proxy = new THREE.Mesh(sky.geometry, sky.material)
    proxy.scale.setScalar(10000)
    this.capture.add(proxy)
    // PMREMNode consumes the mip descriptors, including level zero, from the texture.
    // Only the source gets ordinary hardware mips; every output mip is explicitly filtered.
    Object.assign(this.target.texture, {
      name: 'Filtered sky reflections', isPMREMTexture: true,
      mipmaps: this.kernels.map((_, lod) => ({ width: SIZE >> lod, height: SIZE >> lod })),
    })
    if (flashSwitches.skyComputePmrem1 && isWebGpuComputeCapable(renderer)) {
      this.computePmrem = new SkyComputePmrem({
        size: SIZE,
        lastLod: LAST_LOD,
        samples: SAMPLES,
        source: this.source.texture,
        target: this.target,
        kernels: this.kernels,
        kernelInvWeights: this.kernelInvWeights,
        share: this.share,
        groundBounce: this.groundBounce,
        groundBounceGain: this.groundBounceGain,
        groundBounceReplace: this.groundBounceReplace,
        groundDip: this.groundDip,
        horizonBand: this.horizonBand,
      })
      this.stats.mode = 'compute'
    } else {
      this.filter = new THREE.Mesh(
        new THREE.BoxGeometry(5, 5, 5),
        skyFilter(this.source.texture, this.taps, this.sharp, this.share, this.invWeight, this.groundBounce, this.groundBounceGain, this.groundBounceReplace, this.groundDip, this.horizonBand),
      )
    }
    scene.userData.skyEnvironment = this.stats
  }

  invalidate() { this.dirty = true }
  /** `dip`: for a ground that replaces the sky's lower half, the sine of how far its horizon lies under level (skyGroundFold.ts). */
  setGroundBounce(color: THREE.Color, gain = 0, replace = 0, dip = 0) {
    this.groundDip.value = Number.isFinite(dip) ? Math.max(0, Math.min(0.9, dip)) : 0
    const r = Number.isFinite(color.r) ? Math.max(0, color.r) : 0
    const cg = Number.isFinite(color.g) ? Math.max(0, color.g) : 0
    const b = Number.isFinite(color.b) ? Math.max(0, color.b) : 0
    const g = Number.isFinite(gain) && gain > 0 ? gain : 0
    const rep = Number.isFinite(replace) ? Math.max(0, Math.min(1, replace)) : 0
    ;(this.groundBounce.value as THREE.Vector3).set(r, cg, b)
    this.groundBounceGain.value = g
    this.groundBounceReplace.value = rep
    if (this.ready && !this.dirty && this.nextLod < 0 && groundBounceRefreshDue(
      r, cg, b, g,
      this.capturedBounce.x, this.capturedBounce.y, this.capturedBounce.z, this.capturedBounceGain,
      this.elapsed,
      rep,
      this.capturedBounceReplace,
    )) {
      this.dirty = true
    }
  }
  get ready() { return this.stats.captures > 0 }

  /**
   * Bind the PMREM texture up front (so world/vehicle discovery compiles WITH IBL) and discover
   * the sky capture + GGX filter pipelines on 1 face inside CoveredPipelines without marking
   * `ready`, so confirmation renders all 6 faces and 4 mips cleanly (#151).
   */
  discover(): void {
    if (this.disposed) return
    if (this.scene.environment !== this.target.texture) this.scene.environment = this.target.texture
    if (this.ready || this.discovered) return
    const renderer = this.renderer
    if (typeof renderer?.render !== 'function' || !renderer.xr) return
    const previous = renderer.getRenderTarget()
    const face = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel()
    const mrt = renderer.getMRT()
    const xr = renderer.xr.enabled
    const autoClear = renderer.autoClear
    const autoClearColor = renderer.autoClearColor
    const sourceMips = this.source.texture.mipmapsAutoUpdate
    const filteredMips = this.target.texture.mipmapsAutoUpdate
    const visible = this.sky.cloudLayerVisible
    const disc = this.sky.showSunDisc.value
    const bankOn = this.sky.skyBankOn?.value
    try {
      if (mrt) renderer.setMRT(null)
      renderer.xr.enabled = false
      renderer.autoClear = renderer.autoClearColor = true
      this.source.texture.mipmapsAutoUpdate = false
      this.target.texture.mipmapsAutoUpdate = false
      this.sky.cloudLayerVisible = true
      this.sky.showSunDisc.value = 0
      if (this.sky.skyBankOn) this.sky.skyBankOn.value = 0
      if (this.skyCamera.parent === null) this.skyCamera.updateMatrixWorld()
      if (this.skyCamera.coordinateSystem !== renderer.coordinateSystem) {
        this.skyCamera.coordinateSystem = renderer.coordinateSystem
        this.skyCamera.updateCoordinateSystem()
      }
      renderer.setRenderTarget(this.source, 0, 0)
      renderer.render(this.capture, this.skyCamera.children[0] as THREE.Camera)
      if (this.computePmrem) {
        renderer.setRenderTarget(null)
        this.computePmrem.discover(renderer)
      } else if (this.filter) {
        if (this.filterCamera.parent === null) this.filterCamera.updateMatrixWorld()
        if (this.filterCamera.coordinateSystem !== renderer.coordinateSystem) {
          this.filterCamera.coordinateSystem = renderer.coordinateSystem
          this.filterCamera.updateCoordinateSystem()
        }
        renderer.setRenderTarget(this.target, 0, 0)
        renderer.render(this.filter, this.filterCamera.children[0] as THREE.Camera)
      }
      this.discovered = true
    } finally {
      this.source.texture.mipmapsAutoUpdate = sourceMips
      this.target.texture.mipmapsAutoUpdate = filteredMips
      renderer.xr.enabled = xr
      renderer.setRenderTarget(previous, face, mip)
      if (mrt) renderer.setMRT(mrt)
      renderer.autoClear = autoClear
      renderer.autoClearColor = autoClearColor
      this.sky.cloudLayerVisible = visible
      this.sky.showSunDisc.value = disc
      if (this.sky.skyBankOn && bankOn !== undefined) this.sky.skyBankOn.value = bankOn
    }
  }

  update(dt: number, quality: number, immediate = false) {
    if (this.disposed) return
    const wantHorizon = effectiveVehicleReflectionMode() >= 1 ? 1 : 0
    this.horizonBand.value = wantHorizon
    if (this.ready && wantHorizon !== this.capturedHorizonBand) this.dirty = true
    const even = paintedCloudsHidden(this.sky)
    if (this.ready && even !== this.capturedEven) {
      // The volume clouds came or went: a still sun would keep the other sky in the reflections. The clouds
      // overhead fade, so what mirrors them is eased as well: laid in at once, the shapes jumped on still water.
      this.dirty = true
      this.easeLeft = postCloudHandover.value || CLOUD_EASE_SECONDS
      this.sinceRound = 0
    }
    if (immediate) {
      this.dirty = true
      this.easeLeft = 0
      this.computeCooldown = 0
    }
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
    this.elapsed += safeDt
    this.sinceRound += safeDt
    if (this.computePmrem && safeDt > 0 && this.computeCooldown > 0) this.computeCooldown--
    if (this.ready && !this.dirty && safeDt <= 0) return // Another draw of the same simulation frame.
    const computeCaptureCooling = Boolean(this.computePmrem && this.ready && !immediate && this.computeCooldown > 0)
    if (this.nextLod < 0 && this.ready) {
      if (computeCaptureCooling) return
      if (!this.dirty) {
        const sun = this.sky.sunDirection.value
        if (!skyRefreshDue(this.capturedSun.dot(sun), sun.y, this.elapsed, quality) && !fireRefreshDue(this.capturedStorm, this.sky.volcanicCosmic?.value.y ?? 0, this.capturedDip, this.groundDip.value as number, this.elapsed)) return
      }
    }

    const renderer = this.renderer
    const previous = renderer.getRenderTarget()
    const face = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel()
    const mrt = renderer.getMRT()
    const xr = renderer.xr.enabled
    const autoClear = renderer.autoClear
    const autoClearColor = renderer.autoClearColor
    const sourceMips = this.source.texture.mipmapsAutoUpdate
    const filteredMips = this.target.texture.mipmapsAutoUpdate
    const visible = this.sky.cloudLayerVisible
    const disc = this.sky.showSunDisc.value
    const bankOn = this.sky.skyBankOn?.value
    let restoreClouds: (() => void) | null = null
    const start = longFrames.start()
    try {
      if (mrt) renderer.setMRT(null)
      renderer.autoClear = renderer.autoClearColor = true
      if ((this.nextLod < 0 || this.dirty) && !computeCaptureCooling) {
        this.sky.cloudLayerVisible = true
        // The capture leaves the sun's disc out. It is half a degree across at tens of thousands of times
        // the sky's radiance, and a texel of this map is 1.4 degrees: whether the disc lands on a texel's
        // centre decided how much light a capture held. Refreshed continuously through twilight, the
        // reflections and everything they fill pulsed 5 to 13 percent brighter for a second or more at
        // every 1.4 degrees of sun travel (measured in Chrome, 7 December 2026, issue 415); refreshed
        // rarely, as by day, each refresh drew that lottery once. The sun's own light and highlight are
        // the directional light's, so nothing is lost but the pulse.
        this.sky.showSunDisc.value = 0
        if (this.sky.skyBankOn) this.sky.skyBankOn.value = 0
        // Clouds the player does not see give their light but no shapes (issue 1244).
        if (even) restoreClouds = evenClouds(this.sky)
        this.skyCamera.update(renderer, this.capture)
        this.capturedEven = even
        this.capturedStorm = this.sky.volcanicCosmic?.value.y ?? 0
        this.capturedDip = this.groundDip.value as number
        this.capturedSun.copy(this.sky.sunDirection.value)
        this.capturedBounce.copy(this.groundBounce.value as THREE.Vector3)
        this.capturedBounceGain = this.groundBounceGain.value as number
        this.capturedBounceReplace = this.groundBounceReplace.value as number
        this.capturedHorizonBand = this.horizonBand.value as number
        this.elapsed = 0
        this.dirty = false
        this.nextLod = 0
        if (this.computePmrem) this.computeCooldown = COMPUTE_CAPTURE_COOLDOWN_FRAMES
        if (!this.computePmrem && this.ready && !immediate) return
      }
      if (this.computePmrem) {
        // Single-pass WebGPU compute prefilter (#1658): filter all 4 mips and all 6 faces in the
        // same frame as the sky capture, eliminating the 5-frame twilight slice lag while preserving
        // cloud-handover easing (`share < 1`) and persistent `this.target.texture` identity.
        this.share.value = this.easeLeft > this.sinceRound ? this.sinceRound / this.easeLeft : 1
        this.easeLeft = Math.max(0, this.easeLeft - this.sinceRound)
        this.sinceRound = 0
        this.computePmrem.dispatch(renderer)
        this.stats.computeDispatches++
        if (this.easeLeft > 0) {
          this.nextLod = 0
          const sun = this.sky.sunDirection.value
          this.dirty = skyRefreshDue(this.capturedSun.dot(sun), sun.y, this.elapsed, quality)
        } else {
          this.nextLod = -1
          if (!this.ready) this.scene.environment = this.target.texture
          this.stats.captures++
        }
      } else if (this.filter) {
        // Before first presentation, initialize every mip and warm the one reusable filter
        // pipeline. Subsequent draws change only uniforms and never expose an unfilled mip.
        do {
          const lod = this.nextLod
          if (lod === 0) {
            // Each round takes its part of the time still left, so the mix moves evenly and the last round ends it.
            this.share.value = this.easeLeft > this.sinceRound ? this.sinceRound / this.easeLeft : 1
            this.easeLeft = Math.max(0, this.easeLeft - this.sinceRound)
            this.sinceRound = 0
          }
          renderer.autoClear = renderer.autoClearColor = this.share.value === 1
          this.taps.array = this.kernels[lod]
          this.sharp.value = Number(lod === 0)
          this.invWeight.value = this.kernelInvWeights[lod]
          this.filterCamera.activeMipmapLevel = lod
          this.filterCamera.update(renderer, this.filter)
          this.nextLod++
        } while ((immediate || !this.ready) && this.nextLod <= LAST_LOD)
        if (this.nextLod > LAST_LOD && this.easeLeft > 0) {
          // The next round. A sun on the move is followed during an ease as at any other time.
          this.nextLod = 0
          const sun = this.sky.sunDirection.value
          this.dirty = skyRefreshDue(this.capturedSun.dot(sun), sun.y, this.elapsed, quality)
        } else if (this.nextLod > LAST_LOD) {
          this.nextLod = -1
          if (!this.ready) this.scene.environment = this.target.texture
          this.stats.captures++
        }
      }
    } catch (error) {
      // CubeCamera restores these on success; also restore them if a draw threw mid-face.
      this.source.texture.mipmapsAutoUpdate = sourceMips
      this.target.texture.mipmapsAutoUpdate = filteredMips
      renderer.xr.enabled = xr
      renderer.setRenderTarget(previous, face, mip)
      throw error
    } finally {
      if (mrt) renderer.setMRT(mrt)
      renderer.autoClear = autoClear
      renderer.autoClearColor = autoClearColor
      restoreClouds?.()
      this.sky.cloudLayerVisible = visible
      this.sky.showSunDisc.value = disc
      if (this.sky.skyBankOn && bankOn !== undefined) this.sky.skyBankOn.value = bankOn
      this.stats.lastCpuMs = performance.now() - start
      this.stats.totalCpuMs += this.stats.lastCpuMs
      longFrames.end('sky.pmrem', start)
    }
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    if (this.scene.environment === this.target.texture) this.scene.environment = this.previous
    this.scene.environmentIntensity = this.previousIntensity
    deferTextureDispose(this.source)
    deferTextureDispose(this.target)
    this.computePmrem?.dispose()
    this.filter?.material.dispose()
    this.filter?.geometry.dispose()
    this.capture.clear()
    if (this.scene.userData.skyEnvironment === this.stats) {
      if (this.previousStats === undefined) delete this.scene.userData.skyEnvironment
      else this.scene.userData.skyEnvironment = this.previousStats
    }
  }
}
