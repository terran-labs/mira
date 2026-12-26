/**
 * Browser WebGPU Path-Tracing Bridge for Mira using meshy-dev/ThreeRT (`renderer/web`, MIT).
 *
 * Dynamically imports `/rt-runtime/threert_web.js` (compiled from `meshy-dev/ThreeRT/renderer/web`
 * via `tools/build-threert-web.mjs`) so zero WASM bytes ship in ordinary Mira play.
 *
 * Translates real Mira `THREE.Scene` graphs (`Mesh`, `InstancedMesh`, `Group`, `DirectionalLight`,
 * `PointLight`, `SpotLight`, `PerspectiveCamera`) and Mira showroom/architecture/terrain materials
 * into ThreeRT's physical BSDF + two-level software BVH (`units::Kept`) + SVGF temporal denoiser
 * running natively on Chrome WebGPU.
 */
import * as THREE from 'three/webgpu'
import { mergedSurfaces } from '../../vehicles/skins/mergeStatic'
import { showroomSourcesOf } from '../../vehicles/skins/showroom'

export interface ThreeRtWasmModule {
  default(input?: string | URL): Promise<unknown>
  start(
    canvas: HTMLCanvasElement,
    width: number,
    height: number,
    info: string,
    scale: number,
    fps: number,
    guard: number,
  ): Promise<string>
  setLockstep(on: boolean): void
  firstFrame(): number
  frameBegin(dt: number): boolean
  frameEnd(dt: number): string
  geometry(
    id: number,
    p: Float32Array,
    n: Float32Array,
    uv: Float32Array,
    idx: Uint32Array,
    groups?: Uint32Array | null,
    colors?: Float32Array | null,
  ): void
  material(id: number, d: string): void
  object(id: number, d: string): void
  transform(id: number, trs: Float32Array): void
  matrix(id: number, m: Float32Array): void
  instances(
    id: number,
    count: number,
    m?: Float32Array | null,
    c?: Float32Array | null,
    d?: Float32Array | null,
  ): void
  visible(id: number, v: boolean): void
  power(id: number, p: number): void
  light(id: number, d: string): void
  camera(id: number, d: string): void
  remove(id: number): void
  environment(d: string): void
  settings(d: string): void
  setRendering(json: string): void
}

export interface ThreeRtEnvironmentConfig {
  mode: 'atmosphere' | 'night' | 'studio'
  sunDirection: THREE.Vector3
  sunColor: THREE.Color
  sunIntensityLux: number
  sunAngularDiameterDeg: number
  skyLightIntensity: number
  ev100: number
  groundAlbedo: [number, number, number]
  rayleighScale?: number
  mieScale?: number
  zenith?: [number, number, number]
  horizon?: [number, number, number]
  fogDensity?: number
  fogColor?: [number, number, number]
}

export interface ThreeRtStats {
  ready: boolean
  adapterName: string
  backend: string
  maxStorageBuffers: number
  wasmInitMs: number
  startMs: number
  bvhMs: number
  skyMs: number
  firstFrameMs: number
  triangles: number
  frame: number
  stillFrames: number
  fps: number
  gpuMs: number
  traceMs: number
  commitMs: number
  renderMs: number
  scale: number
  rebuilds: number
  guardTrips: number
}

interface BoundNode {
  id: number
  name: string
  matrix: Float32Array
  hasMatrix: boolean
  visible: boolean
  instCount: number
  instVersion: number
  lightKey: string
  cameraKey: string
  epoch: number
}

const tmpPos = new THREE.Vector3()
const tmpTarget = new THREE.Vector3()
const tmpDir = new THREE.Vector3()
const tmpUp = new THREE.Vector3()
const tmpLook = new THREE.Matrix4()
const tmpQuat = new THREE.Quaternion()
const tmpScale = new THREE.Vector3(1, 1, 1)
const tmpMat = new THREE.Matrix4()
const tmpColor = new THREE.Color()
const tmpEmissive = new THREE.Color()

function srgbToLinear(c: number): number {
  const v = Math.max(0, c)
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
}

function colorVec3(c: THREE.Color | undefined, fallback: [number, number, number] = [0.7, 0.7, 0.7]): [number, number, number] {
  if (!c) return fallback
  return [c.r, c.g, c.b]
}

function readPositions(attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, count: number): Float32Array {
  if (!('isInterleavedBufferAttribute' in attr && attr.isInterleavedBufferAttribute) &&
      attr.array instanceof Float32Array && attr.itemSize === 3 && !attr.normalized && attr.array.length >= count * 3) {
    return attr.array.length === count * 3 ? attr.array : attr.array.subarray(0, count * 3)
  }
  const out = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) {
    out[i * 3] = attr.getX(i)
    out[i * 3 + 1] = attr.getY(i)
    out[i * 3 + 2] = attr.getZ(i)
  }
  return out
}

function computeSmoothNormals(pos: Float32Array, idx: Uint32Array, count: number): Float32Array {
  const n = new Float32Array(count * 3)
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3
    const e1x = pos[b] - pos[a], e1y = pos[b + 1] - pos[a + 1], e1z = pos[b + 2] - pos[a + 2]
    const e2x = pos[c] - pos[a], e2y = pos[c + 1] - pos[a + 1], e2z = pos[c + 2] - pos[a + 2]
    const cx = e1y * e2z - e1z * e2y, cy = e1z * e2x - e1x * e2z, cz = e1x * e2y - e1y * e2x
    n[a] += cx; n[a + 1] += cy; n[a + 2] += cz
    n[b] += cx; n[b + 1] += cy; n[b + 2] += cz
    n[c] += cx; n[c + 1] += cy; n[c + 2] += cz
  }
  for (let i = 0; i < count; i++) {
    const o = i * 3
    const l = Math.hypot(n[o], n[o + 1], n[o + 2])
    if (l > 1e-10) { n[o] /= l; n[o + 1] /= l; n[o + 2] /= l } else { n[o] = 0; n[o + 1] = 1; n[o + 2] = 0 }
  }
  return n
}

function extractGeometry(geo: THREE.BufferGeometry, multiMaterial: boolean, useSurfaceIdGroups = false, maxMatIdx = 0): {
  positions: Float32Array
  normals: Float32Array
  uvs: Float32Array
  indices: Uint32Array
  groups: Uint32Array | null
  colors: Float32Array | null
  triCount: number
} | null {
  const posAttr = geo.getAttribute('position') as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined
  if (!posAttr || posAttr.count === 0) return null
  const count = posAttr.count
  const positions = readPositions(posAttr, count)

  const indexAttr = geo.getIndex()
  const drawStart = Math.max(0, geo.drawRange.start)
  const maxCount = indexAttr ? indexAttr.count : count
  const drawCount = geo.drawRange.count === Infinity
    ? Math.max(0, maxCount - drawStart)
    : Math.max(0, Math.min(geo.drawRange.count, maxCount - drawStart))
  const triAligned = drawCount - (drawCount % 3)
  if (triAligned < 3) return null

  let indices: Uint32Array
  if (!indexAttr) {
    indices = new Uint32Array(triAligned)
    for (let i = 0; i < triAligned; i++) indices[i] = drawStart + i
  } else if (indexAttr.array instanceof Uint32Array && drawStart === 0 && triAligned === indexAttr.array.length) {
    indices = indexAttr.array
  } else {
    indices = new Uint32Array(triAligned)
    for (let i = 0; i < triAligned; i++) indices[i] = indexAttr.getX(drawStart + i)
  }

  const normAttr = geo.getAttribute('normal') as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined
  const normals = normAttr && normAttr.count >= count
    ? readPositions(normAttr, count)
    : computeSmoothNormals(positions, indices, count)

  const uvAttr = geo.getAttribute('uv') as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined
  const uvs = new Float32Array(count * 2)
  if (uvAttr && uvAttr.count >= count) {
    for (let i = 0; i < count; i++) {
      uvs[i * 2] = uvAttr.getX(i)
      uvs[i * 2 + 1] = uvAttr.getY(i)
    }
  }

  const colAttr = geo.getAttribute('color') as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined
  let colors: Float32Array | null = null
  if (colAttr && colAttr.count >= count) {
    colors = new Float32Array(count * 3)
    const isSrgb = (colAttr as { colorSpace?: string }).colorSpace === THREE.SRGBColorSpace
    for (let i = 0; i < count; i++) {
      let r = colAttr.getX(i), g = colAttr.getY(i), b = colAttr.getZ(i)
      if (isSrgb) { r = srgbToLinear(r); g = srgbToLinear(g); b = srgbToLinear(b) }
      colors[i * 3] = Math.max(0, r)
      colors[i * 3 + 1] = Math.max(0, g)
      colors[i * 3 + 2] = Math.max(0, b)
    }
  }

  const triCount = (triAligned / 3) | 0
  let groups: Uint32Array | null = null
  const surfaceIdAttr = useSurfaceIdGroups
    ? (geo.getAttribute('surfaceId') as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined)
    : undefined
  if (surfaceIdAttr && maxMatIdx > 0) {
    // ThreeRT `geometry(..., groups)` expects `[indexStart, indexCount, materialIndex]` triples.
    const triples: number[] = []
    let runMat = -1
    let runStart = 0
    for (let t = 0; t < triCount; t++) {
      const sid = Math.max(0, Math.min(maxMatIdx, Math.round(surfaceIdAttr.getX(indices[t * 3]))))
      if (sid !== runMat) {
        if (runMat >= 0) triples.push(runStart * 3, (t - runStart) * 3, runMat)
        runMat = sid
        runStart = t
      }
    }
    if (runMat >= 0) triples.push(runStart * 3, (triCount - runStart) * 3, runMat)
    groups = triples.length > 0 ? new Uint32Array(triples) : null
  } else if (multiMaterial && geo.groups.length > 0) {
    const triples: number[] = []
    for (const g of geo.groups) {
      const s = Math.max(0, g.start - drawStart)
      if (s >= triAligned) continue
      const c = Math.max(0, Math.min(g.count, triAligned - s))
      if (c > 0) triples.push(s, c, g.materialIndex ?? 0)
    }
    groups = triples.length > 0 ? new Uint32Array(triples) : null
  }

  return { positions, normals, uvs, indices, groups, colors, triCount }
}

/**
 * Translate a Mira Three.js material (including TSL showroom roles and physical vehicle/architecture
 * materials) into ThreeRT's physical metallic-roughness + clearcoat + glass + emissive BSDF.
 */
function buildMaterialDesc(
  mat: THREE.Material,
  hasVertexColors: boolean,
  emissiveScale: number,
): Record<string, unknown> {
  const std = mat as THREE.MeshPhysicalMaterial
  const role = mat.userData?.showroom as string | undefined
  const rtOverride = mat.userData?.rtMaterial as Record<string, unknown> | undefined

  tmpColor.setRGB(0.7, 0.7, 0.7)
  if (std.color && typeof std.color.r === 'number') tmpColor.copy(std.color)

  let roughness = typeof std.roughness === 'number' ? std.roughness : 0.5
  let metalness = typeof std.metalness === 'number' ? std.metalness : 0.0
  let clearcoat = typeof std.clearcoat === 'number' ? std.clearcoat : 0.0
  let clearcoatRoughness = typeof std.clearcoatRoughness === 'number' ? std.clearcoatRoughness : 0.04
  let transmission = typeof std.transmission === 'number' ? std.transmission : 0.0
  let ior = typeof std.ior === 'number' ? std.ior : 1.5
  let opacity = typeof mat.opacity === 'number' ? mat.opacity : 1.0

  tmpEmissive.setRGB(0, 0, 0)
  if (std.emissive && typeof std.emissive.r === 'number') tmpEmissive.copy(std.emissive)
  let emissiveIntensity = typeof std.emissiveIntensity === 'number' ? std.emissiveIntensity : 0

  // Map Mira's procedural showroom roles to authentic physical path-traced materials.
  const isPaintHeuristic = !role && metalness >= 0.15 && roughness <= 0.55 && (tmpColor.r + tmpColor.g + tmpColor.b) > 0.25 && opacity >= 0.99 && emissiveIntensity <= 0.01
  if (role === 'paint' || isPaintHeuristic) {
    const isMetallic = mat.userData?.metallicPaint === true || metalness >= 0.45
    metalness = isMetallic ? Math.max(metalness, 0.72) : Math.max(metalness, 0.32)
    roughness = isMetallic ? Math.min(roughness, 0.22) : Math.min(roughness, 0.26)
    clearcoat = 1.0
    clearcoatRoughness = 0.025
  } else if (role === 'chrome') {
    metalness = 0.98
    roughness = 0.06
  } else if (role === 'glass' || role === 'canopy') {
    transmission = 0.92
    roughness = 0.03
    metalness = 0.0
    ior = 1.52
    opacity = 1.0
    tmpColor.setRGB(
      Math.max(0.55, tmpColor.r),
      Math.max(0.72, tmpColor.g),
      Math.max(0.84, tmpColor.b),
    )
    emissiveIntensity = Math.min(emissiveIntensity, 0.05)
  } else if (role === 'tyre' || role === 'track' || mat.userData?.tyrePalette === true) {
    metalness = 0.0
    roughness = 0.88
    if (tmpColor.r > 0.85 && tmpColor.g > 0.85 && tmpColor.b > 0.85) {
      tmpColor.setHex(0x1b1d22)
    }
  } else if (role === 'lamp' || role === 'glow') {
    if (tmpEmissive.r + tmpEmissive.g + tmpEmissive.b < 0.01) tmpEmissive.copy(tmpColor)
    emissiveIntensity = Math.max(emissiveIntensity, role === 'lamp' ? 14 : 6)
  } else if (mat.transparent && opacity < 0.75 && transmission === 0) {
    // Architectural geodesic crystal glass and transparent shields become real refractive glass!
    transmission = 0.88
    roughness = Math.min(roughness, 0.06)
    metalness = 0.02
    ior = 1.48
    opacity = 1.0
    emissiveIntensity *= 0.25
  }

  // Scale Three.js emissive intensities into physical nits (matching the active sun/EV100 scale).
  const physEmissive = emissiveIntensity > 0 ? emissiveIntensity * emissiveScale : 0
  const useVCol = Boolean(mat.vertexColors && hasVertexColors)

  return {
    name: mat.name || role || 'mat',
    color: [tmpColor.r, tmpColor.g, tmpColor.b],
    opacity: Math.max(0.01, Math.min(1, opacity)),
    metalness: Math.max(0, Math.min(1, metalness)),
    roughness: Math.max(0.02, Math.min(1, roughness)),
    emissive: [tmpEmissive.r, tmpEmissive.g, tmpEmissive.b],
    emissiveIntensity: physEmissive,
    doubleSided: mat.side === THREE.DoubleSide || mat.side === THREE.BackSide || transmission > 0.1,
    ...(clearcoat > 0.01 ? { clearcoat, clearcoatRoughness } : {}),
    ...(transmission > 0.01 ? { transmission, ior, thinWalled: true } : {}),
    ...(useVCol ? { vertexColors: true } : {}),
    ...(rtOverride ?? {}),
  }
}

export class ThreeRtWebBridge {
  private wasm: ThreeRtWasmModule | null = null
  private started = false
  private nextId = 1
  private epoch = 0
  private readonly nodes = new Map<THREE.Object3D, BoundNode>()
  private readonly sharedGeos = new Map<string, { id: number; triCount: number }>()
  private readonly materials = new Map<string, number>()
  private sunId: number | null = null
  private camId: number | null = null
  private lastCamSig = ''
  private stillFrames = 0
  private totalRebuilds = 0
  private width = 1280
  private height = 720
  private scale = 0.5
  private lastFrameTs = 0
  private fpsAvg = 0
  private emissiveScale = 180
  private envKey = ''

  readonly stats: ThreeRtStats = {
    ready: false,
    adapterName: 'loading…',
    backend: 'BrowserWebGpu',
    maxStorageBuffers: 8,
    wasmInitMs: 0,
    startMs: 0,
    bvhMs: 0,
    skyMs: 0,
    firstFrameMs: 0,
    triangles: 0,
    frame: 0,
    stillFrames: 0,
    fps: 0,
    gpuMs: 0,
    traceMs: 0,
    commitMs: 0,
    renderMs: 0,
    scale: 0.5,
    rebuilds: 0,
    guardTrips: 0,
  }

  /** Dynamically load and initialize `/rt-runtime/threert_web.js` + `.wasm`. */
  async loadRuntime(runtimeBaseUrl = '/rt-runtime'): Promise<void> {
    if (this.wasm) return
    const t0 = performance.now()
    const jsUrl = new URL(`${runtimeBaseUrl}/threert_web.js`, location.href).href
    const wasmUrl = new URL(`${runtimeBaseUrl}/threert_web_bg.wasm`, location.href).href
    const mod = (await import(/* @vite-ignore */ jsUrl)) as ThreeRtWasmModule
    await mod.default(wasmUrl)
    this.wasm = mod
    this.stats.wasmInitMs = performance.now() - t0
  }

  /**
   * Populate ThreeRT's world from `scene`, `camera`, and `env` and open (or re-open) the live
   * WebGPU path-traced view on `canvas`.
   */
  async mountScene(
    canvas: HTMLCanvasElement,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    env: ThreeRtEnvironmentConfig,
    width: number,
    height: number,
    scale: number,
  ): Promise<void> {
    if (!this.wasm) await this.loadRuntime()
    const w = this.wasm!

    // Clear previous world objects before populating fresh scene.
    for (const [, bound] of this.nodes) w.remove(bound.id)
    if (this.sunId !== null) { w.remove(this.sunId); this.sunId = null }
    if (this.camId !== null) { w.remove(this.camId); this.camId = null }
    this.nodes.clear()
    this.sharedGeos.clear()
    this.materials.clear()
    this.envKey = ''
    this.stillFrames = 0
    this.totalRebuilds = 0

    this.width = Math.max(64, Math.floor(width))
    this.height = Math.max(64, Math.floor(height))
    this.scale = scale
    canvas.width = this.width
    canvas.height = this.height

    // Scale physical emissive nits relative to the scene's EV100 exposure so emissive lamps,
    // beacons, and lava read vividly in both golden daylight and deep night.
    this.emissiveScale = Math.pow(2, env.ev100 - 2.5) * 2.4

    this.syncSceneGraph(scene, camera, env)

    const tStart = performance.now()
    const infoJson = await w.start(
      canvas,
      this.width,
      this.height,
      JSON.stringify({ frame: false }),
      this.scale,
      60,
      65536,
    )
    const startMs = performance.now() - tStart
    const info = JSON.parse(infoJson) as {
      adapter?: { name?: string; backend?: string }
      limits?: { maxStorageBuffersPerShaderStage?: number }
      triangles?: number
      load?: { bvh_ms?: number; sky_ms?: number }
    }

    this.started = true
    this.lastFrameTs = performance.now()
    this.stats.ready = true
    this.stats.adapterName = info.adapter?.name ?? 'WebGPU'
    this.stats.backend = info.adapter?.backend ?? 'BrowserWebGpu'
    this.stats.maxStorageBuffers = info.limits?.maxStorageBuffersPerShaderStage ?? 8
    this.stats.startMs = startMs
    this.stats.bvhMs = info.load?.bvh_ms ?? 0
    this.stats.skyMs = info.load?.sky_ms ?? 0
    this.stats.triangles = info.triangles ?? 0
    this.stats.scale = this.scale > 0 ? this.scale : 0.5
    this.stats.frame = 0
    this.stats.rebuilds = 0
    this.stats.guardTrips = 0
  }

  /** Change live render scale (`0` = dynamic 60 fps, or fixed `0.5` / `0.75` / `1.0`). */
  setScale(scale: number): void {
    this.scale = scale
    if (!this.wasm || !this.started) return
    this.wasm.setRendering(JSON.stringify({ quality: scale <= 0 ? 'auto' : scale }))
  }

  /** Sync live transforms/camera/lights and trace + present one path-traced frame. */
  renderFrame(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    env: ThreeRtEnvironmentConfig,
    dt: number,
  ): void {
    if (!this.wasm || !this.started) return
    const w = this.wasm
    this.syncSceneGraph(scene, camera, env)

    const clampedDt = Math.max(1 / 240, Math.min(0.1, dt))
    w.frameBegin(clampedDt)
    const row = JSON.parse(w.frameEnd(clampedDt)) as {
      commit_ms: number
      rebuilt: boolean
      render_ms: number
      gpu_ms: number
      trace_ms: number
      scale: number
      frame: number
      guard_trips: number
    }

    const now = performance.now()
    const elapsed = Math.max(1, now - this.lastFrameTs)
    this.lastFrameTs = now
    const instFps = 1000 / elapsed
    this.fpsAvg = this.fpsAvg === 0 ? instFps : this.fpsAvg * 0.85 + instFps * 0.15

    if (row.rebuilt) this.totalRebuilds++
    this.stats.frame = row.frame
    this.stats.stillFrames = this.stillFrames
    this.stats.fps = this.fpsAvg
    this.stats.gpuMs = row.gpu_ms
    this.stats.traceMs = row.trace_ms
    this.stats.commitMs = row.commit_ms
    this.stats.renderMs = row.render_ms
    this.stats.scale = row.scale
    this.stats.rebuilds = this.totalRebuilds
    this.stats.guardTrips = row.guard_trips
    const ff = w.firstFrame()
    if (ff > 0 && this.stats.firstFrameMs === 0) this.stats.firstFrameMs = ff
  }

  private allocId(): number {
    return this.nextId++
  }

  private syncMaterial(mat: THREE.Material, hasVertexColors: boolean): number {
    const key = `${mat.uuid}:${hasVertexColors ? 1 : 0}:${this.emissiveScale.toFixed(1)}`
    const hit = this.materials.get(key)
    if (hit !== undefined) return hit
    const id = this.allocId()
    const desc = buildMaterialDesc(mat, hasVertexColors, this.emissiveScale)
    this.wasm!.material(id, JSON.stringify(desc))
    this.materials.set(key, id)
    return id
  }

  private syncGeometry(
    geo: THREE.BufferGeometry,
    multiMaterial: boolean,
    useSurfaceIdGroups = false,
    maxMatIdx = 0,
  ): number | null {
    const key = `${geo.uuid}:${multiMaterial ? 1 : 0}:${useSurfaceIdGroups ? maxMatIdx : 0}:${geo.drawRange.start}:${geo.drawRange.count}`
    const hit = this.sharedGeos.get(key)
    if (hit) return hit.id
    const ex = extractGeometry(geo, multiMaterial, useSurfaceIdGroups, maxMatIdx)
    if (!ex) return null
    const id = this.allocId()
    this.wasm!.geometry(id, ex.positions, ex.normals, ex.uvs, ex.indices, ex.groups, ex.colors)
    this.sharedGeos.set(key, { id, triCount: ex.triCount })
    return id
  }

  private syncSceneGraph(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    env: ThreeRtEnvironmentConfig,
  ): void {
    const w = this.wasm!
    scene.updateMatrixWorld(true)
    camera.updateMatrixWorld(true)
    const epoch = ++this.epoch

    // 1. Primary Sun DirectionalLight owned by bridge for sky atmosphere coupling.
    if (this.sunId === null) {
      this.sunId = this.allocId()
      w.object(this.sunId, JSON.stringify({
        name: '__mira_sun',
        parent: null,
        kind: 'light',
        castShadow: true,
        light: {
          type: 'directional',
          color: colorVec3(env.sunColor),
          intensity: env.sunIntensityLux,
          angularDiameter: env.sunAngularDiameterDeg,
          castShadow: true,
        },
      }))
    }
    // Orient directional light so local -Z points along -sunDirection (from sun toward scene).
    tmpPos.copy(env.sunDirection).normalize().multiplyScalar(100)
    tmpTarget.set(0, 0, 0)
    tmpUp.set(0, Math.abs(env.sunDirection.y) > 0.98 ? 0 : 1, Math.abs(env.sunDirection.y) > 0.98 ? 1 : 0)
    tmpLook.lookAt(tmpPos, tmpTarget, tmpUp)
    tmpQuat.setFromRotationMatrix(tmpLook)
    tmpMat.compose(tmpPos, tmpQuat, tmpScale)
    w.matrix(this.sunId, new Float32Array(tmpMat.elements))

    // 2. Walk scene meshes, instanced meshes, and local lights (headlights, lava/base point lights).
    const visit = (obj: THREE.Object3D, parentVisible: boolean) => {
      if (obj.userData?.rtSkip === true) return
      const vis = parentVisible && obj.visible

      if ((obj as THREE.InstancedMesh).isInstancedMesh) {
        const im = obj as THREE.InstancedMesh
        const rawMats = Array.isArray(im.material) ? im.material : [im.material]
        if (rawMats.length === 1 && (rawMats[0].blending === THREE.AdditiveBlending || /plume|flame|exhaust|halo|beam/i.test(im.name))) {
          for (const child of obj.children) visit(child, vis)
          return
        }
        let b = this.nodes.get(im)
        if (!b) {
          const showroomSources = showroomSourcesOf(im) ??
            (!Array.isArray(im.material) ? mergedSurfaces.get(im.material) : undefined)
          const hasSurfaceId = Boolean(im.geometry.getAttribute('surfaceId'))
          const mats: readonly THREE.Material[] = showroomSources && showroomSources.length > 0
            ? showroomSources
            : rawMats
          const hasCol = Boolean(im.geometry.getAttribute('color'))
          const matIds = mats.map(m => this.syncMaterial(m, hasCol))
          const useSurfaceGroups = hasSurfaceId && matIds.length > 1
          const geoId = this.syncGeometry(im.geometry, matIds.length > 1, useSurfaceGroups, matIds.length - 1)
          if (geoId !== null) {
            const id = this.allocId()
            const name = `inst_${id}`
            w.object(id, JSON.stringify({
              name,
              parent: null,
              kind: 'instanced',
              geometry: geoId,
              materials: matIds,
              count: im.instanceMatrix.count,
              castShadow: im.castShadow !== false,
              movable: true,
            }))
            b = { id, name, matrix: new Float32Array(16), hasMatrix: false, visible: true, instCount: -1, instVersion: -1, lightKey: '', cameraKey: '', epoch }
            this.nodes.set(im, b)
          }
        }
        if (b) {
          b.epoch = epoch
          this.syncMatrix(b, im.matrixWorld)
          if (b.visible !== vis) { b.visible = vis; w.visible(b.id, vis) }
          const cnt = Math.min(im.count, im.instanceMatrix.count)
          if (b.instCount !== cnt || b.instVersion !== im.instanceMatrix.version) {
            b.instCount = cnt
            b.instVersion = im.instanceMatrix.version
            const mArr = im.instanceMatrix.array as Float32Array
            const mats = cnt === im.instanceMatrix.count ? mArr : mArr.subarray(0, cnt * 16)
            const cArr = im.instanceColor ? (im.instanceColor.array as Float32Array).subarray(0, cnt * 3) : null
            w.instances(b.id, cnt, mats, cArr, null)
          }
        }
      } else if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh
        const rawMats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
        // Skip additive thruster/boost flame cones and zero-opacity FX proxies that rely on custom TSL opacity nodes.
        const isFxFlame = rawMats.length === 1 && (
          rawMats[0].blending === THREE.AdditiveBlending ||
          (rawMats[0].transparent && rawMats[0].depthWrite === false && !rawMats[0].userData?.showroom &&
            (rawMats[0].opacity <= 0.05 || /flame|exhaust|plume|jet|thruster|glow|aura|halo|beam/i.test(mesh.name)))
        )
        if (isFxFlame) {
          for (const child of obj.children) visit(child, vis)
          return
        }
        let b = this.nodes.get(mesh)
        if (!b) {
          const showroomSources = showroomSourcesOf(mesh) ??
            (!Array.isArray(mesh.material) ? mergedSurfaces.get(mesh.material) : undefined)
          const hasSurfaceId = Boolean(mesh.geometry.getAttribute('surfaceId'))
          const mats: readonly THREE.Material[] = showroomSources && showroomSources.length > 0
            ? showroomSources
            : rawMats
          const hasCol = Boolean(mesh.geometry.getAttribute('color'))
          const matIds = mats.map(m => this.syncMaterial(m, hasCol))
          const useSurfaceGroups = hasSurfaceId && matIds.length > 1
          const geoId = this.syncGeometry(mesh.geometry, matIds.length > 1, useSurfaceGroups, matIds.length - 1)
          if (geoId !== null) {
            const id = this.allocId()
            const name = `mesh_${id}`
            w.object(id, JSON.stringify({
              name,
              parent: null,
              kind: 'mesh',
              geometry: geoId,
              material: matIds[0],
              ...(matIds.length > 1 ? { materials: matIds } : {}),
              castShadow: mesh.castShadow !== false,
              movable: true,
            }))
            b = { id, name, matrix: new Float32Array(16), hasMatrix: false, visible: true, instCount: -1, instVersion: -1, lightKey: '', cameraKey: '', epoch }
            this.nodes.set(mesh, b)
          }
        }
        if (b) {
          b.epoch = epoch
          this.syncMatrix(b, mesh.matrixWorld)
          if (b.visible !== vis) { b.visible = vis; w.visible(b.id, vis) }
        }
      } else if ((obj as THREE.SpotLight).isSpotLight || (obj as THREE.PointLight).isPointLight) {
        const isSpot = (obj as THREE.SpotLight).isSpotLight === true
        const light = obj as THREE.SpotLight | THREE.PointLight
        const intensity = vis ? light.intensity * (light.userData?.rtIntensityScale ?? 1) : 0
        const desc = isSpot
          ? {
              type: 'spot',
              color: colorVec3(light.color),
              intensity,
              radius: (light.userData?.radius as number | undefined) ?? 0.14,
              range: light.distance > 0 ? light.distance : 80,
              decay: light.decay || 2,
              angle: (light as THREE.SpotLight).angle,
              penumbra: (light as THREE.SpotLight).penumbra,
              castShadow: light.castShadow !== false,
            }
          : {
              type: 'point',
              color: colorVec3(light.color),
              intensity,
              radius: (light.userData?.radius as number | undefined) ?? 0.35,
              range: light.distance > 0 ? light.distance : 40,
              decay: light.decay || 2,
              castShadow: light.castShadow !== false,
            }
        const lightKey = JSON.stringify(desc)
        let b = this.nodes.get(light)
        if (!b) {
          const id = this.allocId()
          const name = `light_${id}`
          w.object(id, JSON.stringify({ name, parent: null, kind: 'light', castShadow: desc.castShadow, light: desc, movable: true }))
          b = { id, name, matrix: new Float32Array(16), hasMatrix: false, visible: true, instCount: -1, instVersion: -1, lightKey, cameraKey: '', epoch }
          this.nodes.set(light, b)
        } else if (b.lightKey !== lightKey) {
          b.lightKey = lightKey
          w.light(b.id, lightKey)
        }
        b.epoch = epoch
        if (isSpot) {
          const sl = light as THREE.SpotLight
          sl.target.updateWorldMatrix(true, false)
          tmpPos.setFromMatrixPosition(sl.matrixWorld)
          tmpTarget.setFromMatrixPosition(sl.target.matrixWorld)
          tmpDir.subVectors(tmpTarget, tmpPos)
          if (tmpDir.lengthSq() < 1e-8) tmpTarget.copy(tmpPos).add(new THREE.Vector3(0, -1, 0))
          tmpUp.set(0, 1, 0)
          tmpLook.lookAt(tmpPos, tmpTarget, tmpUp)
          tmpQuat.setFromRotationMatrix(tmpLook)
          tmpMat.compose(tmpPos, tmpQuat, tmpScale)
          this.syncMatrix(b, tmpMat)
        } else {
          this.syncMatrix(b, light.matrixWorld)
        }
      }

      for (const child of obj.children) visit(child, vis)
    }
    visit(scene, true)

    // Remove departed objects.
    for (const [obj, b] of this.nodes) {
      if (b.epoch !== epoch) {
        w.remove(b.id)
        this.nodes.delete(obj)
      }
    }

    // 3. Camera sync (track stillFrames for convergence telemetry).
    const camDesc = {
      fov: camera.fov,
      near: Math.max(0.05, camera.near),
      far: Math.max(200, camera.far),
      exposure: { mode: 'manual', ev100: env.ev100 },
    }
    const camKey = JSON.stringify(camDesc)
    if (this.camId === null) {
      this.camId = this.allocId()
      w.object(this.camId, JSON.stringify({ name: '__mira_cam', parent: null, kind: 'camera', castShadow: false, camera: camDesc }))
    } else {
      w.camera(this.camId, camKey)
    }
    const camEl = camera.matrixWorld.elements
    const camMat = new Float32Array(camEl)
    w.matrix(this.camId, camMat)
    const camSig = `${camEl[0].toFixed(4)},${camEl[4].toFixed(4)},${camEl[8].toFixed(4)},${camEl[12].toFixed(3)},${camEl[13].toFixed(3)},${camEl[14].toFixed(3)}`
    if (camSig === this.lastCamSig) this.stillFrames++
    else { this.lastCamSig = camSig; this.stillFrames = 1 }

    // 4. Environment & settings (only sent when changed).
    const skyDesc = env.mode === 'atmosphere'
      ? {
          type: 'atmosphere',
          sun: this.sunId,
          groundAlbedo: env.groundAlbedo,
          rayleighScale: env.rayleighScale ?? 1.0,
          mieScale: env.mieScale ?? 1.0,
          mieAnisotropy: 0.78,
          skyLightIntensity: env.skyLightIntensity,
        }
      : {
          type: 'gradient',
          zenith: env.zenith ?? [0.015, 0.025, 0.055],
          horizon: env.horizon ?? [0.05, 0.06, 0.11],
          ground: env.groundAlbedo,
          intensity: env.mode === 'studio' ? 1.8 : 0.45,
          horizonExponent: 3.0,
          skyLightIntensity: env.skyLightIntensity,
        }

    const envDesc: Record<string, unknown> = { sky: skyDesc }
    if (env.fogDensity && env.fogDensity > 0) {
      envDesc.fog = {
        type: 'exponentialHeight',
        density: env.fogDensity,
        heightFalloff: 0.03,
        height: 0,
        color: env.fogColor ?? [0.55, 0.65, 0.8],
        intensity: 1.0,
        startDistance: 25,
        maxOpacity: 0.45,
      }
    }
    const nextEnvKey = JSON.stringify(envDesc)
    if (nextEnvKey !== this.envKey) {
      this.envKey = nextEnvKey
      w.environment(nextEnvKey)
      w.settings(JSON.stringify({
        name: 'mira_rt_demo',
        preset: 'cinematic',
        overrides: {
          post: {
            tonemapper: { type: 'agx' },
            bloom: { intensity: 0.22 },
            vignette: 0.14,
          },
        },
        width: this.width,
        height: this.height,
        camera: this.camId,
      }))
    }
  }

  private syncMatrix(b: BoundNode, mat: THREE.Matrix4): void {
    const el = mat.elements
    let changed = !b.hasMatrix
    if (!changed) {
      for (let i = 0; i < 16; i++) {
        if (b.matrix[i] !== Math.fround(el[i])) { changed = true; break }
      }
    }
    if (!changed) return
    for (let i = 0; i < 16; i++) b.matrix[i] = Math.fround(el[i])
    b.hasMatrix = true
    this.wasm!.matrix(b.id, b.matrix)
  }
}
