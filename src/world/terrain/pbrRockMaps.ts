import * as THREE from 'three/webgpu'
import {
  Fn, If, cameraPosition, color, dot, float, int, max, min, mix, pow, select, smoothstep, texture, uniform, vec2, vec3, vec4,
} from 'three/tsl'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import { defineParam } from '../../../shared/params'
import { resolvedQualityProfile } from '../../core/quality'
import type { GroundNode } from './material'

/**
 * Head-to-head terrain PBR rock benchmark toggle (#762).
 * 0 keeps the exact procedural Alpine ground shader untouched with zero texture bindings or fetches.
 * 1 replaces procedural Alpine granite, talus, lakebed cobble, and shore boulder noise with a single
 * 8-layer KTX2 CompressedArrayTexture (layers 0..3 albedo, layers 4..7 tangent normal XY + roughness).
 */
export const terrainPbrRocks = defineParam({
  group: 'Terrain',
  scope: 'client',
  id: 'terrain.pbrRocks',
  label: 'Alpine PBR rock maps (0 procedural, 1 KTX2 PBR)',
  default: 0,
  min: 0,
  max: 1,
  step: 1,
})

const LAYER_CLIFF_ALBEDO = 0
const LAYER_BOULDER_ALBEDO = 1
const LAYER_COBBLE_ALBEDO = 2
const LAYER_TURF_ALBEDO = 3
const LAYER_CLIFF_NORM = 4
const LAYER_BOULDER_NORM = 5
const LAYER_COBBLE_NORM = 6
const LAYER_TURF_NORM = 7

function createPlaceholderPack(): THREE.DataArrayTexture {
  const size = 4
  const layers = 8
  const data = new Uint8Array(size * size * layers * 4)
  // Neutral sRGB fallback tones for layers 0..3; flat tangent normal + high roughness for layers 4..7.
  const fills: readonly [number, number, number, number][] = [
    [164, 162, 158, 255],
    [136, 134, 128, 255],
    [82, 82, 74, 255],
    [76, 88, 52, 255],
    [128, 128, 224, 255],
    [128, 128, 226, 255],
    [128, 128, 180, 255],
    [128, 128, 236, 255],
  ]
  for (let l = 0; l < layers; l++) {
    const [r, g, b, a] = fills[l]
    const base = l * size * size * 4
    for (let i = 0; i < size * size; i++) {
      const o = base + i * 4
      data[o] = r
      data[o + 1] = g
      data[o + 2] = b
      data[o + 3] = a
    }
  }
  const tex = new THREE.DataArrayTexture(data, size, size, layers)
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.anisotropy = 8
  tex.generateMipmaps = true
  tex.colorSpace = THREE.NoColorSpace
  tex.needsUpdate = true
  return tex
}

const placeholderPack = createPlaceholderPack()
/** Single shared 8-layer texture_2d_array binding across Alpine terrain and shore boulders. */
const pbrPackNode: GroundNode = texture(placeholderPack)
const pbrPackLoadedU: GroundNode = uniform(0)

export interface PbrRockPackStats {
  pack: string
  ready: boolean
  fetchMs: number
  transcodeMs: number
  totalMs: number
  wireBytes: number
  width: number
  height: number
  layers: number
  levels: number
  format: number
  error?: string
}

let activeRenderer: THREE.WebGPURenderer | null = null
let activePackName: string | null = null
let activeLoad: Promise<void> | null = null
let loadedTexture: THREE.CompressedArrayTexture | null = null
let packVersion = 0
const readyListeners = new Set<() => void>()

export function pbrPackVersion(): number { return packVersion }

function chosenPackName(): string {
  if (typeof location !== 'undefined') {
    const q = new URLSearchParams(location.search).get('pbrPack')
    if (q && /^[a-z0-9-]+$/i.test(q)) return q
  }
  return resolvedQualityProfile() === 'mobile' ? 'mobile-512-pack' : 'desktop-1k-pack'
}

export function onPbrRocksReady(listener: () => void): () => void {
  readyListeners.add(listener)
  return () => { readyListeners.delete(listener) }
}

/** Register the active renderer so KTX2Loader can detect native BC7/ASTC/ETC2 hardware support. */
export function attachPbrRockRenderer(renderer: THREE.WebGPURenderer | null | undefined): void {
  if (!renderer) return
  activeRenderer = renderer
  if (terrainPbrRocks.value > 0.5) ensurePbrRockMapsLoaded()
}

/** Fetch and transcode the 8-layer KTX2 terrain rock array once when terrain.pbrRocks is enabled. */
export function ensurePbrRockMapsLoaded(): Promise<void> {
  if (typeof window === 'undefined' || !activeRenderer) return Promise.resolve()
  const pack = chosenPackName()
  if (loadedTexture && activePackName === pack) return Promise.resolve()
  if (activeLoad && activePackName === pack) return activeLoad
  activePackName = pack
  const url = `${window.location.origin}/__bench/pbr-rocks/${pack}.ktx2`
  const renderer = activeRenderer
  const loader = new KTX2Loader()
  loader.setTranscoderPath(`${window.location.origin}/__bench/basis/`)
  loader.detectSupport(renderer)
  const tStart = performance.now()
  const stats: PbrRockPackStats = {
    pack,
    ready: false,
    fetchMs: 0,
    transcodeMs: 0,
    totalMs: 0,
    wireBytes: 0,
    width: 0,
    height: 0,
    layers: 0,
    levels: 0,
    format: 0,
  }
  ;(globalThis as Record<string, unknown>).__miraPbrRocksStats = stats

  const job = (async () => {
    try {
      const resp = await fetch(url)
      if (!resp.ok) throw new Error(`KTX2 pack ${url} returned ${resp.status}`)
      const buf = await resp.arrayBuffer()
      const tFetch = performance.now()
      stats.wireBytes = buf.byteLength
      stats.fetchMs = +(tFetch - tStart).toFixed(2)
      // Transcode ArrayBuffer directly through KTX2Loader's Basis worker so we measure exact transcode time.
      const tex = await new Promise<THREE.CompressedArrayTexture>((resolve, reject) => {
        loader.parse(buf, (t) => resolve(t as THREE.CompressedArrayTexture), reject)
      })
      const tDone = performance.now()
      stats.transcodeMs = +(tDone - tFetch).toFixed(2)
      stats.totalMs = +(tDone - tStart).toFixed(2)
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping
      tex.magFilter = THREE.LinearFilter
      tex.minFilter = THREE.LinearMipmapLinearFilter
      tex.anisotropy = resolvedQualityProfile() === 'mobile' ? 4 : 8
      tex.colorSpace = THREE.NoColorSpace
      tex.needsUpdate = true
      if (loadedTexture && loadedTexture !== tex) loadedTexture.dispose()
      loadedTexture = tex
      pbrPackNode.value = tex
      pbrPackLoadedU.value = 1
      packVersion++
      stats.width = tex.image?.width ?? 0
      stats.height = tex.image?.height ?? 0
      stats.layers = tex.image?.depth ?? 8
      stats.levels = tex.mipmaps?.length ?? 0
      stats.format = Number(tex.format)
      stats.ready = true
      console.info('[pbrRocks]', JSON.stringify(stats))
      for (const fn of readyListeners) fn()
    } catch (err) {
      stats.error = String(err)
      console.warn('Mira PBR rock pack load failed:', err)
    } finally {
      loader.dispose()
    }
  })()
  activeLoad = job
  ;(globalThis as Record<string, unknown>).__miraPbrRocksPromise = job
  return job
}

const sampleAlbedoGrad = (uv: GroundNode, dx: GroundNode, dy: GroundNode, layer: GroundNode) =>
  pow(max(pbrPackNode.sample(uv).depth(layer).grad(dx, dy).xyz, vec3(0.0001)), vec3(2.2))

const sampleNormRoughGrad = (uv: GroundNode, dx: GroundNode, dy: GroundNode, layer: GroundNode) =>
  pbrPackNode.sample(uv).depth(layer).grad(dx, dy).xyz

const sampleAlbedo2D = (uv: GroundNode, layer: GroundNode) =>
  pow(max(pbrPackNode.sample(uv).depth(layer).xyz, vec3(0.0001)), vec3(2.2))

const sampleNormRough2D = (uv: GroundNode, layer: GroundNode) =>
  pbrPackNode.sample(uv).depth(layer).xyz

const triWeights = (n: GroundNode) => {
  const a = vec3(n).abs()
  const a2 = a.mul(a)
  const w2 = a2.mul(a2)
  return w2.div(max(w2.x.add(w2.y).add(w2.z), 1e-4))
}

/** Triplanar linear albedo with explicit gradients (legal in non-uniform control flow on WebGPU). */
const triAlbedoGradFn = (pos: GroundNode, dpx: GroundNode, dpy: GroundNode, w: GroundNode, layer: GroundNode) => {
  const p = vec3(pos), gx = vec3(dpx), gy = vec3(dpy)
  const x = sampleAlbedoGrad(vec2(p.z, p.y), vec2(gx.z, gx.y), vec2(gy.z, gy.y), layer)
  const y = sampleAlbedoGrad(vec2(p.x, p.z), vec2(gx.x, gx.z), vec2(gy.x, gy.z), layer)
  const z = sampleAlbedoGrad(vec2(p.x, p.y), vec2(gx.x, gx.y), vec2(gy.x, gy.y), layer)
  return x.mul(w.x).add(y.mul(w.y)).add(z.mul(w.z))
}

/** Triplanar world-space normal perturbation (xyz) + roughness (w) with explicit gradients. */
const triNormalRoughGradFn = (pos: GroundNode, dpx: GroundNode, dpy: GroundNode, n: GroundNode, w: GroundNode, layer: GroundNode) => {
  const p = vec3(pos), gx = vec3(dpx), gy = vec3(dpy)
  const sx = sampleNormRoughGrad(vec2(p.z, p.y), vec2(gx.z, gx.y), vec2(gy.z, gy.y), layer).toVar()
  const sy = sampleNormRoughGrad(vec2(p.x, p.z), vec2(gx.x, gx.z), vec2(gy.x, gy.z), layer).toVar()
  const sz = sampleNormRoughGrad(vec2(p.x, p.y), vec2(gx.x, gx.y), vec2(gy.x, gy.y), layer).toVar()
  const nx = sx.xy.mul(2).sub(1)
  const ny = sy.xy.mul(2).sub(1)
  const nz = sz.xy.mul(2).sub(1)
  const signX = select(vec3(n).x.greaterThanEqual(0), float(1), float(-1))
  const signZ = select(vec3(n).z.greaterThanEqual(0), float(1), float(-1))
  const dx = vec3(0, nx.y, nx.x.mul(signX)).mul(w.x)
  const dy = vec3(ny.x, 0, ny.y).mul(w.y)
  const dz = vec3(nz.x.mul(signZ), nz.y, 0).mul(w.z)
  const rough = sx.z.mul(w.x).add(sy.z.mul(w.y)).add(sz.z.mul(w.z))
  return vec4(dx.add(dy).add(dz), rough)
}

/** Triplanar linear albedo (uniform control flow, used by shore boulders). */
const triAlbedoFn = (pos: GroundNode, w: GroundNode, layer: GroundNode) => {
  const p = vec3(pos)
  const x = sampleAlbedo2D(vec2(p.z, p.y), layer)
  const y = sampleAlbedo2D(vec2(p.x, p.z), layer)
  const z = sampleAlbedo2D(vec2(p.x, p.y), layer)
  return x.mul(w.x).add(y.mul(w.y)).add(z.mul(w.z))
}

/** Triplanar world-space normal perturbation (xyz) + roughness (w) (uniform control flow, boulders). */
const triNormalRoughFn = (pos: GroundNode, n: GroundNode, w: GroundNode, layer: GroundNode) => {
  const p = vec3(pos)
  const sx = sampleNormRough2D(vec2(p.z, p.y), layer)
  const sy = sampleNormRough2D(vec2(p.x, p.z), layer)
  const sz = sampleNormRough2D(vec2(p.x, p.y), layer)
  const nx = sx.xy.mul(2).sub(1)
  const ny = sy.xy.mul(2).sub(1)
  const nz = sz.xy.mul(2).sub(1)
  const signX = select(vec3(n).x.greaterThanEqual(0), float(1), float(-1))
  const signZ = select(vec3(n).z.greaterThanEqual(0), float(1), float(-1))
  const dx = vec3(0, nx.y, nx.x.mul(signX)).mul(w.x)
  const dy = vec3(ny.x, 0, ny.y).mul(w.y)
  const dz = vec3(nz.x.mul(signZ), nz.y, 0).mul(w.z)
  const rough = sx.z.mul(w.x).add(sy.z.mul(w.y)).add(sz.z.mul(w.z))
  return vec4(dx.add(dy).add(dz), rough)
}

const luma = (c: GroundNode) => dot(vec3(c), vec3(0.27, 0.54, 0.19))

/** Calibrate cliff rock texture into cool weathered high-Alpine granite. */
const toGranite = (c: GroundNode) => mix(vec3(c), vec3(luma(c)), 0.70).mul(vec3(0.77, 0.81, 0.83))

export interface PbrAlpineSurfaceResult {
  colour: GroundNode
  normalDelta: GroundNode
  roughness: GroundNode
  rockExposure: GroundNode
}

/**
 * Single-pass KTX2 PBR Alpine terrain shading (#762 benchmark).
 * Replaces procedural graniteFace, graniteGrain, sierraLakeBed cobbles, and zoneTalus Voronoi loops
 * with hardware-filtered lookups into the 8-layer KTX2 CompressedArrayTexture:
 *   Layer 0/4: fractured vertical granite cliff
 *   Layer 1/5: weathered dry granite boulder / talus scree
 *   Layer 2/6: submerged river cobbles / lakebed
 *   Layer 3/7: alpine mossy turf & rocky soil
 */
export function pbrAlpineSurface(
  p: GroundNode,
  dpx: GroundNode,
  dpy: GroundNode,
  normal: GroundNode,
  summit: GroundNode,
  cavity: GroundNode,
  broad: GroundNode,
  mid: GroundNode,
  fine: GroundNode,
  bareGround: GroundNode,
  sunward: GroundNode,
  canopy: GroundNode | undefined,
  zoneTop: GroundNode,
  zoned: GroundNode,
  talusSetting: GroundNode,
  zoneTintSetting: GroundNode,
  zoneSnowCover: GroundNode | null,
  rich: boolean,
): PbrAlpineSurfaceResult {
  const up = vec3(normal).normalize().toVar()
  const slope = float(1).sub(up.y).toVar()
  const y = float(p.y).toVar()
  const hollow = float(cavity).max(0).toVar()
  const w = triWeights(up).toVar()
  const camD = cameraPosition.sub(p).length().toVar()
  const detailFade = float(1).sub(smoothstep(120, 320, camD)).toVar()
  const normalFade = float(1).sub(smoothstep(550, 1450, camD)).toVar()
  const gx = vec3(dpx).toVar()
  const gy = vec3(dpy).toVar()
  const dxzX = vec2(gx.x, gx.z).toVar()
  const dxzY = vec2(gy.x, gy.z).toVar()

  // Exposure mask: bare cliff granite on steep slopes and high alpine faces.
  const on = float(zoned)
  const top = mix(float(summit), float(zoneTop), on).toVar()
  const alpineBand = smoothstep(top.mul(0.43), top.mul(0.69), y.add(float(broad).mul(36)))
    .mul(mix(float(1), smoothstep(0.06, 0.16, slope), on)).toVar()
  const cliffExposure = smoothstep(0.06, 0.22, slope).mul(float(bareGround)).toVar()
  const rockMask = max(cliffExposure, alpineBand.mul(0.82)).clamp(0, 1).toVar()

  // Subtle domain warp from shared low-frequency fields so large faces never show tiled repeats.
  const warp2 = vec2(float(broad).mul(0.18).add(float(mid).mul(0.06)), float(mid).mul(0.14).sub(float(broad).mul(0.08))).toVar()
  const xz = vec2(p.x, p.z).toVar()

  // Shared talus & lakebed masks (computed once for both albedo and normal/roughness passes).
  const screeSlope = smoothstep(0.10, 0.22, slope).mul(float(1).sub(smoothstep(0.36, 0.52, slope)))
  const highBand = smoothstep(top.mul(0.24), top.mul(0.48), y.add(float(broad).mul(24)))
  const windScour = zoneSnowCover ? vec4(zoneSnowCover).z : float(0)
  const talusAmt = max(
    screeSlope.mul(highBand).mul(float(1).add(hollow.mul(0.25))),
    alpineBand.mul(float(1).sub(smoothstep(0.10, 0.22, slope))).mul(max(windScour, smoothstep(top.mul(0.55), top.mul(0.72), y))),
  ).mul(float(talusSetting)).mul(float(zoneTintSetting).mul(0.5).add(0.5)).mul(float(bareGround)).mul(float(1).sub(cliffExposure.mul(0.35))).clamp(0, 0.92).toVar()

  const colMask = Fn(() => {
    const outCol = vec3(0.18, 0.22, 0.14).toVar()

    // 1. Layer 3: Alpine mossy turf & rocky soil (valley meadow, forest floor, and gentle banks).
    const turfUvA = xz.mul(0.105).add(warp2.mul(0.45)).toVar()
    const turfUvB = vec2(xz.x.mul(0.24).sub(xz.y.mul(0.11)), xz.x.mul(0.11).add(xz.y.mul(0.24))).add(warp2.mul(0.25)).toVar()
    const turfDxB = vec2(dxzX.x.mul(0.24).sub(dxzX.y.mul(0.11)), dxzX.x.mul(0.11).add(dxzX.y.mul(0.24)))
    const turfDyB = vec2(dxzY.x.mul(0.24).sub(dxzY.y.mul(0.11)), dxzY.x.mul(0.11).add(dxzY.y.mul(0.24)))
    const turfRaw = mix(
      sampleAlbedoGrad(turfUvA, dxzX.mul(0.105), dxzY.mul(0.105), int(LAYER_TURF_ALBEDO)),
      sampleAlbedoGrad(turfUvB, turfDxB, turfDyB, int(LAYER_TURF_ALBEDO)),
      smoothstep(-0.35, 0.45, float(mid)).mul(0.45).add(0.18),
    ).toVar()
    const mossRatio = smoothstep(0.32, 0.62, turfRaw.g.div(turfRaw.r.add(0.07)))
    const turfCol = turfRaw.mul(mix(vec3(0.56, 0.50, 0.39), vec3(0.44, 0.62, 0.35), mossRatio))
      .mul(float(0.84).add(float(broad).mul(0.16)).add(float(mid).mul(0.08))).toVar()
    const bankBand = float(1).sub(smoothstep(0.08, 2.75, y.add(float(mid).mul(0.45))))
    const bankDark = mix(float(0.68), float(0.95), smoothstep(0.15, 2.2, y))
    outCol.assign(mix(turfCol, turfCol.mul(vec3(0.82, 0.88, 0.78)).mul(bankDark), bankBand))

    if (canopy) {
      const shade = smoothstep(0.08, 0.72, float(canopy)).mul(float(1).sub(rockMask))
      const duff = turfRaw.mul(vec3(0.42, 0.35, 0.24)).mul(float(0.75).add(float(fine).mul(0.22)))
      outCol.assign(mix(outCol, duff, shade.mul(0.75)))
    }

    // 2. Layer 0 + Layer 1: Fractured vertical granite cliffs and weathered granite rock faces.
    If(rockMask.greaterThan(0.002), () => {
      const pMacro = vec3(p).mul(0.0135).add(vec3(warp2.x, warp2.y, warp2.x.negate()).mul(0.05)).toVar()
      const pMed = vec3(p).mul(0.068).add(vec3(warp2.y, warp2.x.negate(), warp2.y).mul(0.12)).toVar()
      const faceMacro = triAlbedoGradFn(pMacro, gx.mul(0.0135), gy.mul(0.0135), w, int(LAYER_CLIFF_ALBEDO)).toVar()
      const faceMed = triAlbedoGradFn(pMed, gx.mul(0.068), gy.mul(0.068), w, int(LAYER_CLIFF_ALBEDO)).toVar()
      const boulderDetail = rich
        ? triAlbedoGradFn(vec3(p).mul(0.24), gx.mul(0.24), gy.mul(0.24), w, int(LAYER_BOULDER_ALBEDO)).toVar()
        : faceMed

      const macroLuma = luma(faceMacro).toVar()
      const medLuma = luma(faceMed).toVar()
      const combinedRaw = mix(faceMacro, faceMed, float(0.42).add(detailFade.mul(0.18))).toVar()
      const graniteBase = toGranite(combinedRaw).mul(vec3(1.38, 1.32, 1.24)).toVar()
      const fracture = smoothstep(0.14, 0.42, macroLuma.mul(0.55).add(medLuma.mul(0.45))).toVar()
      const freshFace = smoothstep(0.32, 0.68, medLuma.mul(0.6).add(luma(boulderDetail).mul(0.4)))
      const cliffTone = graniteBase
        .mul(mix(vec3(0.42, 0.44, 0.48), vec3(1.58, 1.54, 1.48), fracture))
        .add(vec3(0.055, 0.050, 0.044).mul(freshFace)).toVar()

      if (rich) {
        const closeStone = toGranite(boulderDetail).mul(1.45)
        cliffTone.assign(mix(cliffTone, cliffTone.mul(closeStone.add(0.42)), detailFade.mul(0.38)))
      }

      const zoneShift = mix(vec3(1.09, 1.05, 1.00), vec3(0.84, 0.89, 0.95), smoothstep(-0.38, 0.48, float(broad).add(float(mid).mul(0.25))))
      const sunWarm = mix(vec3(1), vec3(1.12, 1.07, 0.99), float(sunward))
      const verticalRunoff = smoothstep(0.24, 0.70, float(broad).mul(0.6).add(float(mid).mul(0.5))).mul(smoothstep(0.22, 0.55, slope))
      const finalCliff = cliffTone.mul(zoneShift).mul(sunWarm).mul(mix(vec3(1), vec3(0.72, 0.71, 0.70), verticalRunoff.mul(0.42)))
      outCol.assign(mix(outCol, finalCliff, rockMask))
    })

    // 3. Layer 1: Talus & scree fans on mid-steep slopes and high alpine fell-field.
    If(talusAmt.greaterThan(0.005), () => {
      const talusUvA = xz.mul(0.11).add(warp2.mul(0.4)).toVar()
      const talusUvB = vec2(xz.x.mul(0.21).add(xz.y.mul(0.14)), xz.y.mul(0.21).sub(xz.x.mul(0.14))).toVar()
      const talusDxB = vec2(dxzX.x.mul(0.21).add(dxzX.y.mul(0.14)), dxzX.y.mul(0.21).sub(dxzX.x.mul(0.14)))
      const talusDyB = vec2(dxzY.x.mul(0.21).add(dxzY.y.mul(0.14)), dxzY.y.mul(0.21).sub(dxzY.x.mul(0.14)))
      const talusA = sampleAlbedoGrad(talusUvA, dxzX.mul(0.11), dxzY.mul(0.11), int(LAYER_BOULDER_ALBEDO))
      const talusB = sampleAlbedoGrad(talusUvB, talusDxB, talusDyB, int(LAYER_BOULDER_ALBEDO))
      const talusCol = toGranite(mix(talusA, talusB, smoothstep(-0.4, 0.4, float(mid)).mul(0.5).add(0.25)))
        .mul(mix(vec3(0.72, 0.71, 0.67), vec3(1.18, 1.15, 1.09), smoothstep(-0.45, 0.45, float(broad).mul(0.6).add(float(mid).mul(0.4)))))
      outCol.assign(mix(outCol, talusCol, talusAmt))
    })

    // 4. Layer 2: Submerged river cobbles & wet shoreline margin (y < 0.45 m).
    If(y.lessThan(0.45), () => {
      const edge = y.add(float(mid).mul(0.12)).toVar()
      const wetBand = float(1).sub(smoothstep(0.05, 0.45, edge))
      outCol.assign(mix(outCol, outCol.mul(vec3(0.58, 0.61, 0.56)), wetBand))

      const submerged = float(1).sub(smoothstep(-0.22, 0.02, edge)).toVar()
      If(submerged.greaterThan(0.002), () => {
        const rotUv = vec2(xz.x.mul(0.74).sub(xz.y.mul(0.67)), xz.x.mul(0.67).add(xz.y.mul(0.74))).mul(0.54).add(warp2.mul(0.35)).toVar()
        const rotDx = vec2(dxzX.x.mul(0.74).sub(dxzX.y.mul(0.67)), dxzX.x.mul(0.67).add(dxzX.y.mul(0.74))).mul(0.54)
        const rotDy = vec2(dxzY.x.mul(0.74).sub(dxzY.y.mul(0.67)), dxzY.x.mul(0.67).add(dxzY.y.mul(0.74))).mul(0.54)
        const fineUv = xz.mul(1.22).add(warp2.mul(0.2)).toVar()
        const largeCob = sampleAlbedoGrad(rotUv, rotDx, rotDy, int(LAYER_COBBLE_ALBEDO)).toVar()
        const smallCob = sampleAlbedoGrad(fineUv, dxzX.mul(1.22), dxzY.mul(1.22), int(LAYER_COBBLE_ALBEDO)).toVar()
        const cobBlend = smoothstep(-0.35, 0.45, float(mid).mul(0.7).add(luma(largeCob).sub(luma(smallCob)).mul(0.6))).toVar()
        const cobRaw = mix(smallCob, largeCob, cobBlend).toVar()
        const cobTone = luma(cobRaw)
        const cobCol = mix(cobRaw, vec3(cobTone), 0.18)
          .mul(mix(vec3(0.38, 0.48, 0.34), vec3(0.72, 0.67, 0.55), smoothstep(-0.4, 0.5, float(broad).mul(0.55).add(float(mid).mul(0.45)))))
          .mul(mix(float(0.34), float(1.08), smoothstep(0.03, 0.24, cobTone)))
        const deep = smoothstep(0.06, 1.6, y.negate())
        const bedCol = cobCol.mul(mix(vec3(0.88, 0.92, 0.88), vec3(0.42, 0.54, 0.50), deep))
        outCol.assign(mix(outCol, bedCol, submerged))
      })
    })

    outCol.assign(outCol.mul(float(1).sub(hollow.mul(0.22))))
    return vec4(outCol, rockMask)
  })().toVar()

  const normRough = Fn(() => {
    const turfUvA = xz.mul(0.105).add(warp2.mul(0.45)).toVar()
    const turfNR = sampleNormRoughGrad(turfUvA, dxzX.mul(0.105), dxzY.mul(0.105), int(LAYER_TURF_NORM)).toVar()
    const outNorm = vec3(turfNR.x.mul(2).sub(1), 0, turfNR.y.mul(2).sub(1)).mul(0.45).mul(detailFade).toVar()
    const outRough = float(turfNR.z).toVar()

    If(rockMask.greaterThan(0.002), () => {
      const pMacro = vec3(p).mul(0.0135).add(vec3(warp2.x, warp2.y, warp2.x.negate()).mul(0.05)).toVar()
      const pMed = vec3(p).mul(0.068).add(vec3(warp2.y, warp2.x.negate(), warp2.y).mul(0.12)).toVar()
      const nMacro = triNormalRoughGradFn(pMacro, gx.mul(0.0135), gy.mul(0.0135), up, w, int(LAYER_CLIFF_NORM)).toVar()
      const nMed = triNormalRoughGradFn(pMed, gx.mul(0.068), gy.mul(0.068), up, w, int(LAYER_CLIFF_NORM)).toVar()
      const cliffDelta = nMacro.xyz.mul(1.10).add(nMed.xyz.mul(1.15)).toVar()
      if (rich) {
        const nClose = triNormalRoughGradFn(vec3(p).mul(0.24), gx.mul(0.24), gy.mul(0.24), up, w, int(LAYER_BOULDER_NORM))
        cliffDelta.addAssign(nClose.xyz.mul(0.65).mul(detailFade))
      }
      const cliffRough = mix(nMacro.w, nMed.w, 0.55).clamp(0.72, 0.96)
      outNorm.assign(mix(outNorm, cliffDelta.mul(normalFade), rockMask))
      outRough.assign(mix(outRough, cliffRough, rockMask))
    })

    If(talusAmt.greaterThan(0.005), () => {
      const talusUvB = vec2(xz.x.mul(0.21).add(xz.y.mul(0.14)), xz.y.mul(0.21).sub(xz.x.mul(0.14))).toVar()
      const talusDxB = vec2(dxzX.x.mul(0.21).add(dxzX.y.mul(0.14)), dxzX.y.mul(0.21).sub(dxzX.x.mul(0.14)))
      const talusDyB = vec2(dxzY.x.mul(0.21).add(dxzY.y.mul(0.14)), dxzY.y.mul(0.21).sub(dxzY.x.mul(0.14)))
      const talusNR = sampleNormRoughGrad(talusUvB, talusDxB, talusDyB, int(LAYER_BOULDER_NORM)).toVar()
      const talusDelta = vec3(talusNR.x.mul(2).sub(1), 0, talusNR.y.mul(2).sub(1)).mul(0.85).mul(normalFade)
      outNorm.assign(mix(outNorm, talusDelta, talusAmt))
      outRough.assign(mix(outRough, talusNR.z, talusAmt))
    })

    If(y.lessThan(0.45), () => {
      const edge = y.add(float(mid).mul(0.12)).toVar()
      const wetBand = float(1).sub(smoothstep(0.05, 0.45, edge))
      outRough.assign(mix(outRough, float(0.56), wetBand.mul(0.7)))

      const submerged = float(1).sub(smoothstep(-0.18, 0.08, edge)).toVar()
      If(submerged.greaterThan(0.002), () => {
        const rotUv = vec2(xz.x.mul(0.74).sub(xz.y.mul(0.67)), xz.x.mul(0.67).add(xz.y.mul(0.74))).mul(0.54).add(warp2.mul(0.35)).toVar()
        const rotDx = vec2(dxzX.x.mul(0.74).sub(dxzX.y.mul(0.67)), dxzX.x.mul(0.67).add(dxzX.y.mul(0.74))).mul(0.54)
        const rotDy = vec2(dxzY.x.mul(0.74).sub(dxzY.y.mul(0.67)), dxzY.x.mul(0.67).add(dxzY.y.mul(0.74))).mul(0.54)
        const fineUv = xz.mul(1.22).add(warp2.mul(0.2)).toVar()
        const nLarge = sampleNormRoughGrad(rotUv, rotDx, rotDy, int(LAYER_COBBLE_NORM)).toVar()
        const nSmall = sampleNormRoughGrad(fineUv, dxzX.mul(1.22), dxzY.mul(1.22), int(LAYER_COBBLE_NORM)).toVar()
        const cobBlend = smoothstep(-0.35, 0.45, float(mid).mul(0.7)).toVar()
        const nRotXY = vec2(
          nLarge.x.mul(2).sub(1).mul(0.74).add(nLarge.y.mul(2).sub(1).mul(0.67)),
          nLarge.x.mul(2).sub(1).mul(-0.67).add(nLarge.y.mul(2).sub(1).mul(0.74)),
        )
        const nCobXY = mix(nSmall.xy.mul(2).sub(1), nRotXY, cobBlend)
        const cobDelta = vec3(nCobXY.x, 0, nCobXY.y).mul(1.15).mul(detailFade)
        const cobRough = mix(nSmall.z, nLarge.z, cobBlend).mul(0.85)
        outNorm.assign(mix(outNorm, cobDelta, submerged))
        outRough.assign(mix(outRough, cobRough, submerged))
      })
    })

    return vec4(outNorm, outRough)
  })().toVar()

  return {
    colour: colMask.xyz,
    normalDelta: normRough.xyz,
    roughness: normRough.w,
    rockExposure: colMask.w,
  }
}

/**
 * Triplanar KTX2 PBR shading for Sierra shore and moraine granite boulders (#762 benchmark).
 * Uses Layer 1 (weathered dry granite boulder) crossed with Layer 0 (granite cliff fractures)
 * plus Layer 5 & 4 normal maps and subtle mossy cap / wet waterline darkening.
 */
export function pbrBoulderSurface(p: GroundNode, normal: GroundNode, shore: boolean): {
  colour: GroundNode
  normalDelta: GroundNode
  roughness: GroundNode
} {
  const colour = Fn(() => {
    const up = vec3(normal).normalize()
    const w = triWeights(up)
    const pBoulder = vec3(p).mul(0.46)
    const pJoint = vec3(p).mul(0.15)

    const closeGrain = triAlbedoFn(pBoulder, w, int(LAYER_BOULDER_ALBEDO))
    const facets = triAlbedoFn(pJoint, w, int(LAYER_CLIFF_ALBEDO))
    const blotch = luma(closeGrain)
    const vein = luma(facets)
    const crevice = smoothstep(0.08, 0.28, vein.add(blotch.sub(0.24).mul(0.16)))
    const flake = smoothstep(0.36, 0.62, vein.add(blotch.mul(0.22)))

    // Weathered Yosemite boulder tone matching the lakeside granite reference.
    const stone = toGranite(closeGrain).mul(vec3(1.22, 1.20, 1.16))
      .mul(float(0.56).add(vein.mul(1.18)))
      .mul(mix(float(0.38), float(1.0), crevice))
      .add(vec3(0.048, 0.046, 0.042).mul(flake))

    // Subtle top moss/lichen on upper faces (restrained on shore stones).
    const turfHint = sampleAlbedo2D(vec2(p.x, p.z).mul(0.34), int(LAYER_TURF_ALBEDO))
    const lichen = smoothstep(0.28, 0.72, up.y).mul(smoothstep(0.18, 0.42, blotch)).mul(shore ? 0.14 : 0.34)
    const mossed = mix(stone, turfHint.mul(vec3(0.42, 0.56, 0.34)), lichen)

    // Dark damp band near lake waterline (y < 0.52 m).
    const wet = float(1).sub(smoothstep(0.06, 0.52, float(p.y).add(blotch.sub(0.25).mul(0.22))))
    return mossed.mul(float(1).sub(wet.mul(0.42)))
  })()

  const normRough = Fn(() => {
    const up = vec3(normal).normalize()
    const w = triWeights(up)
    const pBoulder = vec3(p).mul(0.46)
    const pJoint = vec3(p).mul(0.15)
    const nBoulder = triNormalRoughFn(pBoulder, up, w, int(LAYER_BOULDER_NORM))
    const nJoint = triNormalRoughFn(pJoint, up, w, int(LAYER_CLIFF_NORM))
    const wet = float(1).sub(smoothstep(0.06, 0.52, float(p.y)))
    const normalDelta = nBoulder.xyz.mul(0.95).add(nJoint.xyz.mul(0.75))
    const roughness = max(float(0.44), mix(nBoulder.w, nJoint.w, 0.4).sub(wet.mul(0.28)))
    return vec4(normalDelta, roughness)
  })()

  return { colour, normalDelta: normRough.xyz, roughness: normRough.w }
}
