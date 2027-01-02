/**
 * Time-sliced live local CubeCamera reflection probe centered on the player vehicle (#2105).
 *
 * Captures the real surrounding 360-degree world (terrain ridges, ocean, dusk sky, glowing Mire
 * flowers, nearby rocks, buildings, and other vehicles) into a 128x128 HalfFloat CubeRenderTarget
 * at 1 face per frame (10 Hz full update at 60 fps), hiding the player vehicle itself so there is
 * zero self-reflection flicker, and filters all 5 roughness mips through Mira's GGX PMREM filter
 * (single-pass WebGPU compute when available, fragment fallback on WebGL 2).
 *
 * Binds seamlessly to `scene.userData.vehicleEnvironment` so ALL showroom vehicles (Cyber, Omega,
 * Buggy, Hovercraft, Tank, Jet, Rey) reflect live local surroundings while leaving terrain and
 * water on SkyEnvironmentMap. Allocates zero GPU targets when inactive (Modes 0 and 1).
 */
import * as THREE from 'three/webgpu'
import { Fn, If, Loop, cubeTexture, float, max, positionWorldDirection, uniform, uniformArray, vec3, vec4 } from 'three/tsl'
import { longFrames } from '../../core/longFrames'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { syncShowroomEnvironment } from '../../vehicles/skins/showroom'
import {
  getVehicleProbeSubject, setRenderingVehicleProbe, vehicleProbeActive,
} from '../../vehicles/skins/vehicleReflections'
import type { AlienSkyMesh } from './AlienSkyMesh'
import { SkyComputePmrem, isWebGpuComputeCapable } from './skyComputePmrem'

export const VEHICLE_PROBE_SIZE = 128
export const VEHICLE_PROBE_LAST_LOD = 4 // 128, 64, 32, 16, 8 px (all multiples of 8 for compute workgroups)
const PROBE_SAMPLES = 32
/** Height offset (m) above vehicle origin to center the probe near door/window beltline. */
const PROBE_HEIGHT_OFFSET = 1.15
const PROBE_NEAR = 0.45
const PROBE_FAR = 20000

function makeCubeTarget(size: number, mips: boolean, depthBuffer = false): THREE.CubeRenderTarget {
  return new THREE.CubeRenderTarget(size, {
    minFilter: THREE.LinearMipmapLinearFilter,
    generateMipmaps: mips,
    type: THREE.HalfFloatType,
    colorSpace: THREE.LinearSRGBColorSpace,
    depthBuffer,
  })
}

// Same GGX importance-sampling kernel as SkyEnvironmentMap (inverse of PMREMNode roughnessToMip).
function probeKernel(lod: number): THREE.Vector4[] {
  const roughness = 1 - Math.sqrt(1 - lod / VEHICLE_PROBE_LAST_LOD)
  const alpha2 = roughness ** 4
  return Array.from({ length: PROBE_SAMPLES }, (_, i) => {
    if (!lod) return new THREE.Vector4(0, 0, 1, 0)
    const u = (i + 0.5) / (PROBE_SAMPLES * (1 + alpha2))
    const denom = 1 - u + alpha2 * u
    const z = (1 - u - alpha2 * u) / denom
    const radial = Math.sqrt(Math.max(0, 1 - z * z))
    const phi = i * Math.PI * (3 - Math.sqrt(5))
    const mip = Math.log2(VEHICLE_PROBE_SIZE * Math.sqrt(6 * alpha2 / (PROBE_SAMPLES * (1 + alpha2))) / denom) + 0.5
    return new THREE.Vector4(radial * Math.cos(phi), radial * Math.sin(phi), z, Math.max(0, mip))
  })
}

function probeFragmentFilter(
  source: THREE.CubeTexture,
  taps: ReturnType<typeof uniformArray<'vec4'>>,
  sharp: ReturnType<typeof uniform<'float'>>,
  invWeight: ReturnType<typeof uniform<'float'>>,
): THREE.NodeMaterial {
  const radiance = cubeTexture(source)
  const material = new THREE.NodeMaterial()
  material.name = 'Vehicle local probe GGX filter'
  material.side = THREE.BackSide
  material.depthWrite = material.depthTest = false
  material.blending = THREE.NoBlending
  material.fragmentNode = Fn(() => {
    const n = positionWorldDirection.normalize().toVar()
    const color = vec3(0).toVar()
    If(sharp.greaterThan(0), () => {
      color.assign(max(radiance.sample(n).level(float(0)).rgb, vec3(0)))
    }).Else(() => {
      const up = n.z.abs().lessThan(0.999).select(vec3(0, 0, 1), vec3(1, 0, 0))
      const t = up.cross(n).normalize().toVar()
      const b = n.cross(t).toVar()
      Loop(PROBE_SAMPLES, ({ i }) => {
        const s = taps.element(i)
        const direction = t.mul(s.x).add(b.mul(s.y)).add(n.mul(s.z))
        color.addAssign(max(radiance.sample(direction).level(s.w).rgb, vec3(0)).mul(s.z))
      })
      color.mulAssign(invWeight)
    })
    return vec4(color, 1)
  })()
  return material
}

export class VehicleReflectionProbe {
  private source: THREE.CubeRenderTarget | null = null
  private target: THREE.CubeRenderTarget | null = null
  private probeCamera: THREE.CubeCamera | null = null
  private filterCamera: THREE.CubeCamera | null = null
  private filterMesh: THREE.Mesh<THREE.BoxGeometry, THREE.NodeMaterial> | null = null
  private computePmrem: SkyComputePmrem | null = null
  private readonly kernels = Array.from({ length: VEHICLE_PROBE_LAST_LOD + 1 }, (_, i) => probeKernel(i))
  private readonly kernelInvWeights = this.kernels.map(taps => {
    let sum = 0
    for (let i = 0; i < taps.length; i++) sum += taps[i].z
    return sum > 0 ? 1 / sum : 1
  })
  private readonly taps = uniformArray<'vec4'>(this.kernels[0], 'vec4')
  private readonly sharp = uniform(1)
  private readonly invWeight = uniform(this.kernelInvWeights[0])
  private readonly share = uniform(1)
  private readonly zeroBounce = uniform(new THREE.Vector3(0, 0, 0))
  private readonly zeroGain = uniform(0)
  private readonly zeroReplace = uniform(0)
  private readonly zeroDip = uniform(0)
  private readonly centerScratch = new THREE.Vector3()
  private nextFace = 0
  private nextFilterLod = -1
  private discovered = false
  private disposed = false
  private boundToScene = false
  readonly stats = {
    facesRendered: 0,
    fullRefreshes: 0,
    lastCpuMs: 0,
    totalCpuMs: 0,
    size: VEHICLE_PROBE_SIZE,
    mode: 'idle' as 'idle' | 'compute' | 'fragment',
  }

  constructor(
    private readonly scene: THREE.Scene,
    private readonly renderer: THREE.WebGPURenderer,
    private readonly sky: AlienSkyMesh,
    private readonly fallbackCamera: THREE.Camera,
  ) {
    scene.userData.vehicleReflectionProbe = this.stats
  }

  get ready(): boolean { return this.stats.fullRefreshes > 0 }
  get texture(): THREE.CubeTexture | null { return this.target?.texture ?? null }

  private ensureResources(): void {
    if (this.source && this.target && this.probeCamera) return
    this.source = makeCubeTarget(VEHICLE_PROBE_SIZE, true, true)
    this.target = makeCubeTarget(VEHICLE_PROBE_SIZE, false, false)
    Object.assign(this.target.texture, {
      name: 'Local vehicle reflections',
      isPMREMTexture: true,
      mipmaps: this.kernels.map((_, lod) => ({ width: VEHICLE_PROBE_SIZE >> lod, height: VEHICLE_PROBE_SIZE >> lod })),
    })
    this.probeCamera = new THREE.CubeCamera(PROBE_NEAR, PROBE_FAR, this.source)
    if (isWebGpuComputeCapable(this.renderer)) {
      this.computePmrem = new SkyComputePmrem({
        size: VEHICLE_PROBE_SIZE,
        lastLod: VEHICLE_PROBE_LAST_LOD,
        samples: PROBE_SAMPLES,
        source: this.source.texture,
        target: this.target,
        kernels: this.kernels,
        kernelInvWeights: this.kernelInvWeights,
        share: this.share,
        groundBounce: this.zeroBounce,
        groundBounceGain: this.zeroGain,
        groundBounceReplace: this.zeroReplace,
        groundDip: this.zeroDip,
      })
      this.stats.mode = 'compute'
    } else {
      this.filterCamera = new THREE.CubeCamera(0.1, 10, this.target)
      this.filterMesh = new THREE.Mesh(
        new THREE.BoxGeometry(5, 5, 5),
        probeFragmentFilter(this.source.texture, this.taps, this.sharp, this.invWeight),
      )
      this.stats.mode = 'fragment'
    }
  }

  private resolveCenter(): THREE.Vector3 {
    const subject = getVehicleProbeSubject()
    if (subject) {
      subject.object.getWorldPosition(this.centerScratch)
      if (!Number.isFinite(this.centerScratch.x)) this.centerScratch.copy(subject.object.position)
      this.centerScratch.y += PROBE_HEIGHT_OFFSET
      return this.centerScratch
    }
    this.centerScratch.copy(this.fallbackCamera.position)
    return this.centerScratch
  }

  private pauseSceneShadows(): Array<[THREE.LightShadow, boolean]> {
    const paused: Array<[THREE.LightShadow, boolean]> = []
    for (let i = 0; i < this.scene.children.length; i++) {
      const shadow = (this.scene.children[i] as THREE.DirectionalLight).shadow
      if (shadow && shadow.autoUpdate) {
        paused.push([shadow, shadow.autoUpdate])
        shadow.autoUpdate = false
      }
    }
    return paused
  }

  private bindTexture(): void {
    if (!this.target) return
    if (this.scene.userData.vehicleEnvironment !== this.target.texture) {
      this.scene.userData.vehicleEnvironment = this.target.texture
      this.boundToScene = true
      syncShowroomEnvironment()
    }
  }

  private unbindTexture(): void {
    if (!this.boundToScene) return
    this.boundToScene = false
    if (this.scene.userData.vehicleEnvironment === this.target?.texture) {
      this.scene.userData.vehicleEnvironment = null
      syncShowroomEnvironment()
    }
  }

  /**
   * Bind the probe texture up front during CoveredPipelines discovery so showroom vehicles compile
   * WITH the local probe cubemap bound from frame 0, and warm 1 probe face + GGX filter pipeline
   * asynchronously behind cover (zero builds in view, #2105).
   */
  discover(): void {
    if (this.disposed) return
    if (!vehicleProbeActive()) {
      this.unbindTexture()
      return
    }
    this.ensureResources()
    this.bindTexture()
    if (this.ready || this.discovered) return
    const renderer = this.renderer
    if (typeof renderer?.render !== 'function' || !renderer.xr || !this.source || !this.probeCamera) return
    const subject = getVehicleProbeSubject()
    const savedVis = subject ? subject.object.visible : false
    const previous = renderer.getRenderTarget()
    const face = renderer.getActiveCubeFace()
    const mip = renderer.getActiveMipmapLevel()
    const mrt = renderer.getMRT()
    const xr = renderer.xr.enabled
    const autoClear = renderer.autoClear
    const autoClearColor = renderer.autoClearColor
    const pausedShadows = this.pauseSceneShadows()
    const sourceMips = this.source.texture.mipmapsAutoUpdate
    const targetMips = this.target!.texture.mipmapsAutoUpdate
    const skyClouds = this.sky.cloudLayerVisible
    const skyDisc = this.sky.showSunDisc.value
    try {
      if (subject) subject.object.visible = false
      setRenderingVehicleProbe(true)
      if (mrt) renderer.setMRT(null)
      renderer.xr.enabled = false
      renderer.autoClear = renderer.autoClearColor = true
      this.source.texture.mipmapsAutoUpdate = false
      this.target!.texture.mipmapsAutoUpdate = false
      this.sky.cloudLayerVisible = true
      this.sky.showSunDisc.value = 0

      this.probeCamera.position.copy(this.resolveCenter())
      this.probeCamera.updateMatrixWorld(true)
      if (this.probeCamera.coordinateSystem !== renderer.coordinateSystem) {
        this.probeCamera.coordinateSystem = renderer.coordinateSystem
        this.probeCamera.updateCoordinateSystem()
      }
      renderer.setRenderTarget(this.source, 0, 0)
      renderer.render(this.scene, this.probeCamera.children[0] as THREE.Camera)

      if (this.computePmrem) {
        renderer.setRenderTarget(null)
        this.computePmrem.discover(renderer)
      } else if (this.filterCamera && this.filterMesh) {
        if (this.filterCamera.parent === null) this.filterCamera.updateMatrixWorld()
        if (this.filterCamera.coordinateSystem !== renderer.coordinateSystem) {
          this.filterCamera.coordinateSystem = renderer.coordinateSystem
          this.filterCamera.updateCoordinateSystem()
        }
        renderer.setRenderTarget(this.target!, 0, 0)
        renderer.render(this.filterMesh, this.filterCamera.children[0] as THREE.Camera)
      }
      this.discovered = true
    } finally {
      setRenderingVehicleProbe(false)
      if (subject) subject.object.visible = savedVis
      this.source.texture.mipmapsAutoUpdate = sourceMips
      this.target!.texture.mipmapsAutoUpdate = targetMips
      for (let i = 0; i < pausedShadows.length; i++) pausedShadows[i][0].autoUpdate = pausedShadows[i][1]
      renderer.xr.enabled = xr
      renderer.setRenderTarget(previous, face, mip)
      if (mrt) renderer.setMRT(mrt)
      renderer.autoClear = autoClear
      renderer.autoClearColor = autoClearColor
      this.sky.cloudLayerVisible = skyClouds
      this.sky.showSunDisc.value = skyDisc
    }
  }

  /**
   * Refresh the local reflection probe.
   *   - Initial capture (`!ready` or `immediate`): renders all 6 faces + filters all 5 mips so
   *     frame 1 never shows black or uninitialized faces.
   *   - Steady-state play: renders 1 cube face per frame (6 frames = 10 Hz full update at 60 fps)
   *     and runs the single-pass WebGPU compute GGX prefilter on face 5 (or 1 fragment mip/frame).
   */
  update(immediate = false): void {
    if (this.disposed) return
    if (!vehicleProbeActive()) {
      this.unbindTexture()
      return
    }
    this.ensureResources()
    this.bindTexture()
    const renderer = this.renderer
    if (typeof renderer?.render !== 'function' || !renderer.xr || !this.source || !this.target || !this.probeCamera) return

    const fullCapture = !this.ready || immediate
    const subject = getVehicleProbeSubject()
    const savedVis = subject ? subject.object.visible : false
    const previous = renderer.getRenderTarget()
    const prevFace = renderer.getActiveCubeFace()
    const prevMip = renderer.getActiveMipmapLevel()
    const mrt = renderer.getMRT()
    const xr = renderer.xr.enabled
    const autoClear = renderer.autoClear
    const autoClearColor = renderer.autoClearColor
    const pausedShadows = this.pauseSceneShadows()
    const sourceMips = this.source.texture.mipmapsAutoUpdate
    const targetMips = this.target.texture.mipmapsAutoUpdate
    const skyClouds = this.sky.cloudLayerVisible
    const skyDisc = this.sky.showSunDisc.value
    const start = longFrames.start()

    try {
      if (subject) subject.object.visible = false
      setRenderingVehicleProbe(true)
      if (mrt) renderer.setMRT(null)
      renderer.xr.enabled = false
      renderer.autoClear = renderer.autoClearColor = true
      this.target.texture.mipmapsAutoUpdate = false
      this.sky.cloudLayerVisible = true
      this.sky.showSunDisc.value = 0

      this.probeCamera.position.copy(this.resolveCenter())
      this.probeCamera.updateMatrixWorld(true)
      if (this.probeCamera.coordinateSystem !== renderer.coordinateSystem) {
        this.probeCamera.coordinateSystem = renderer.coordinateSystem
        this.probeCamera.updateCoordinateSystem()
      }

      let completedAllSix = false
      if (fullCapture) {
        for (let f = 0; f < 6; f++) {
          this.source.texture.mipmapsAutoUpdate = f === 5
          renderer.setRenderTarget(this.source, f, 0)
          renderer.render(this.scene, this.probeCamera.children[f] as THREE.Camera)
          this.stats.facesRendered++
        }
        this.nextFace = 0
        completedAllSix = true
      } else {
        const f = this.nextFace
        this.source.texture.mipmapsAutoUpdate = f === 5
        renderer.setRenderTarget(this.source, f, 0)
        renderer.render(this.scene, this.probeCamera.children[f] as THREE.Camera)
        this.stats.facesRendered++
        this.nextFace = (f + 1) % 6
        completedAllSix = f === 5
      }

      // Filter source -> target PMREM cubemap.
      if (this.computePmrem) {
        if (completedAllSix) {
          renderer.setRenderTarget(null)
          this.computePmrem.dispatch(renderer)
          this.stats.fullRefreshes++
        }
      } else if (this.filterCamera && this.filterMesh) {
        if (completedAllSix && this.nextFilterLod < 0) this.nextFilterLod = 0
        if (fullCapture) this.nextFilterLod = 0
        if (this.nextFilterLod >= 0) {
          do {
            const lod = this.nextFilterLod
            this.taps.array = this.kernels[lod]
            this.sharp.value = Number(lod === 0)
            this.invWeight.value = this.kernelInvWeights[lod]
            this.filterCamera.activeMipmapLevel = lod
            this.filterCamera.update(renderer, this.filterMesh)
            this.nextFilterLod++
          } while (fullCapture && this.nextFilterLod <= VEHICLE_PROBE_LAST_LOD)
          if (this.nextFilterLod > VEHICLE_PROBE_LAST_LOD) {
            this.nextFilterLod = -1
            this.stats.fullRefreshes++
          }
        }
      }
    } finally {
      setRenderingVehicleProbe(false)
      if (subject) subject.object.visible = savedVis
      this.source.texture.mipmapsAutoUpdate = sourceMips
      this.target.texture.mipmapsAutoUpdate = targetMips
      for (let i = 0; i < pausedShadows.length; i++) pausedShadows[i][0].autoUpdate = pausedShadows[i][1]
      renderer.xr.enabled = xr
      renderer.setRenderTarget(previous, prevFace, prevMip)
      if (mrt) renderer.setMRT(mrt)
      renderer.autoClear = autoClear
      renderer.autoClearColor = autoClearColor
      this.sky.cloudLayerVisible = skyClouds
      this.sky.showSunDisc.value = skyDisc
      this.stats.lastCpuMs = performance.now() - start
      this.stats.totalCpuMs += this.stats.lastCpuMs
      longFrames.end('vehicle.probe', start)
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.unbindTexture()
    if (this.source) deferTextureDispose(this.source)
    if (this.target) deferTextureDispose(this.target)
    this.computePmrem?.dispose()
    this.filterMesh?.material.dispose()
    this.filterMesh?.geometry.dispose()
    this.source = null
    this.target = null
    this.probeCamera = null
    this.filterCamera = null
    this.filterMesh = null
    this.computePmrem = null
    if (this.scene.userData.vehicleReflectionProbe === this.stats) {
      delete this.scene.userData.vehicleReflectionProbe
    }
  }
}
