/**
 * Variant 3 (Option B — Forza Look): WebGPU Vehicle Screen-Space Reflections (#2105).
 *
 * Renders ONLY the active vehicle's showroom meshes into a lightweight 2-target HalfFloat G-buffer
 * on `VEHICLE_SSR_LAYER` (normalView + effectiveRoughness/anisoFlag, specular F0 + ssrWeight, and
 * depth) with zero lights, zero shadows, and zero fog (~5-10 draw calls, ~0.1 ms).
 *
 * Then a dedicated PostChain RTT pass early-outs in 1 texture tap on ~90% of screen pixels where
 * `specMask.a <= 0.01`, checks depth occlusion against the main scene depth, marches reflected rays
 * through `sceneDepth` (24 exponential steps from 0.22 m to 110 m with IGN jitter + 4 binary
 * refinement steps, reusing Mira's proven WebGPU SSR pattern from `world/water/ssr.ts`), applies a
 * 3-tap vertical anisotropic stretch on Cyber's brushed 30X stainless steel, and computes an
 * energy-conserving HDR reflection delta against the Variant 2 local reflection probe so off-screen
 * and missed rays fall back 100% seamlessly to the local probe with zero double-brightening.
 *
 * Inactive in Modes 0, 1, and 2 (0.00 ms GPU cost, 0 full-res VRAM, 0 shader builds in view).
 */
import * as THREE from 'three/webgpu'
import {
  Break, Fn, If, Loop, abs, attribute, clamp, cubeTexture, dot, float,
  fract, getScreenPosition, getViewPosition, int, ivec2, max, min, mrt, normalLocal,
  normalView, positionLocal, pow, screenCoordinate, select, smoothstep, step, texture,
  textureSize, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl'
import { deferTextureDispose, stampSwappableTexture } from '../../core/textureLifecycle'
import { PALETTE_SLOTS, paletteSum, paletteWeights } from '../../vehicles/skins/palette'
import { paintGloss, paintOmegaSatin, roleOf, showroomSourcesOf } from '../../vehicles/skins/showroom'
import { perturbBrushedSteelNormal, vehicleReflectionModeU } from '../../vehicles/skins/vehicleReflections'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Dedicated Three.js layer for isolated vehicle reflection G-buffer draws (unused by world/ride). */
export const VEHICLE_SSR_LAYER = 14

const SSR_STEPS = 24
const SSR_START = 0.22
const SSR_END = 110
const SSR_GROWTH = Math.pow(SSR_END / SSR_START, 1 / (SSR_STEPS - 1))
const SSR_REFINE = 4
const SSR_MAX_THICKNESS = 12

function makeDummyHalfFloat(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint16Array(4), 1, 1, THREE.RGBAFormat, THREE.HalfFloatType)
  tex.generateMipmaps = false
  tex.minFilter = THREE.LinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.wrapS = THREE.ClampToEdgeWrapping
  tex.wrapT = THREE.ClampToEdgeWrapping
  tex.needsUpdate = true
  return tex
}

function makeDummyDepthTarget(): { target: THREE.RenderTarget; depth: THREE.DepthTexture } {
  const depth = new THREE.DepthTexture(1, 1)
  depth.name = 'vehicle-ssr-dummy-depth'
  depth.wrapS = THREE.ClampToEdgeWrapping
  depth.wrapT = THREE.ClampToEdgeWrapping
  const target = new THREE.RenderTarget(1, 1, {
    depthBuffer: true,
    samples: 0,
    generateMipmaps: false,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
  })
  target.depthTexture = depth
  return { target, depth }
}

function makeDummyCubeTarget(): THREE.CubeRenderTarget {
  const rt = new THREE.CubeRenderTarget(1, {
    type: THREE.HalfFloatType,
    colorSpace: THREE.LinearSRGBColorSpace,
    minFilter: THREE.LinearMipmapLinearFilter,
    generateMipmaps: false,
    depthBuffer: false,
  })
  rt.texture.name = 'vehicle-ssr-dummy-cube'
  return rt
}

interface SurfaceSsrSpec {
  readonly f0r: number
  readonly f0g: number
  readonly f0b: number
  readonly ssrWeight: number
  readonly roughness: number
  readonly isBrushed: number
}

/**
 * Compute per-surface SSR parameters (`F0`, `ssrWeight`, `roughness`, `isBrushed`) from a
 * vehicle's showroom source material so matte tyres/cladding/interior get `ssrWeight = 0` while
 * Cyber brushed steel, automotive glass, Omega clearcoat/gloss/chrome, and fleet paint/chrome
 * reflect crisply.
 */
function ssrSpecForSource(s: THREE.MeshStandardMaterial, meshName: string): SurfaceSsrSpec {
  const role = roleOf(s, meshName)
  if (role === 'tyre' || role === 'track' || role === 'lamp' || role === 'glow' || role === 'canopy') {
    return { f0r: 0, f0g: 0, f0b: 0, ssrWeight: 0, roughness: 0.9, isBrushed: 0 }
  }
  if (s.userData.brushedSteel === true) {
    return {
      f0r: Math.max(0.55, s.color.r),
      f0g: Math.max(0.55, s.color.g),
      f0b: Math.max(0.55, s.color.b),
      ssrWeight: 1.0,
      roughness: 0.165,
      isBrushed: 1,
    }
  }
  if (s.userData.glass === true || role === 'glass') {
    return { f0r: 0.06, f0g: 0.065, f0b: 0.075, ssrWeight: 1.0, roughness: 0.04, isBrushed: 0 }
  }
  const satin = role === 'paint' && s.userData.satinPaint === true && paintOmegaSatin.value
  const metallicPaint = !satin && role === 'paint' && s.userData.metallicPaint === true
  if (metallicPaint) {
    return {
      f0r: 0.05 + 0.50 * s.color.r,
      f0g: 0.05 + 0.50 * s.color.g,
      f0b: 0.05 + 0.50 * s.color.b,
      ssrWeight: 0.95,
      roughness: 0.04,
      isBrushed: 0,
    }
  }
  if (satin) {
    return {
      f0r: 0.04 + 0.25 * s.color.r,
      f0g: 0.04 + 0.25 * s.color.g,
      f0b: 0.04 + 0.25 * s.color.b,
      ssrWeight: 0.34,
      roughness: 0.46,
      isBrushed: 0,
    }
  }
  const isPhys = s instanceof THREE.MeshPhysicalMaterial
  const coat = isPhys ? s.clearcoat : (role === 'paint' || role === 'accent' ? 0.85 : 0)
  const rough = role === 'chrome' ? 0.14 : role === 'frame' ? 0.38 : (isPhys || role === 'trim' ? s.roughness : 0.34)
  const metal = role === 'chrome' ? 1.0 : role === 'frame' ? 0.85 : (isPhys || role === 'trim' ? s.metalness : 0.72)
  if (coat > 0.25) {
    const effRough = isPhys ? Math.max(0.03, s.clearcoatRoughness) : 0.09
    return {
      f0r: 0.05 + 0.45 * metal * s.color.r,
      f0g: 0.05 + 0.45 * metal * s.color.g,
      f0b: 0.05 + 0.45 * metal * s.color.b,
      ssrWeight: 0.90,
      roughness: effRough,
      isBrushed: 0,
    }
  }
  // Chrome, mirrors, and glossy black trim get strong SSR; matte cladding/interior (> 0.55) get 0.
  const glossyMask = Math.max(0, Math.min(1, (0.52 - rough) / 0.28))
  if (glossyMask <= 0.01) {
    return { f0r: 0, f0g: 0, f0b: 0, ssrWeight: 0, roughness: rough, isBrushed: 0 }
  }
  return {
    f0r: 0.04 + metal * (s.color.r - 0.04),
    f0g: 0.04 + metal * (s.color.g - 0.04),
    f0b: 0.04 + metal * (s.color.b - 0.04),
    ssrWeight: glossyMask * (metal > 0.6 ? 0.95 : 0.82),
    roughness: Math.max(0.03, rough),
    isBrushed: 0,
  }
}

/** Build the single shared 16-slot palette G-buffer material for merged vehicle meshes. */
function createGbufferMaterial(packed: boolean): THREE.NodeMaterial {
  const mat = new THREE.NodeMaterial()
  mat.name = packed ? 'vehicle-ssr-gbuf-packed' : 'vehicle-ssr-gbuf-single'
  mat.depthTest = true
  mat.depthWrite = true
  mat.transparent = false
  mat.side = THREE.FrontSide
  mat.fog = false
  mat.lights = false

  let specVec: N
  let roughPacked: N
  let brushedFlag: N

  if (packed) {
    const MATS = PALETTE_SLOTS / 4
    const f0Mats = Array.from({ length: MATS }, () => new THREE.Matrix4())
    const rgMats = Array.from({ length: MATS }, () => new THREE.Matrix4())
    let lastObj: THREE.Object3D | null | undefined
    let lastRid = -1
    const fill = (object: THREE.Object3D | null | undefined, renderId?: number) => {
      if (object !== undefined && object === lastObj && renderId !== undefined && renderId === lastRid) return
      lastObj = object
      lastRid = renderId ?? -1
      const list = object ? showroomSourcesOf(object) : undefined
      const count = list ? Math.min(list.length, PALETTE_SLOTS) : 0
      const meshName = object?.name ?? ''
      for (let i = 0; i < count; i++) {
        const sp = ssrSpecForSource(list![i], meshName)
        const m = i >> 2, o = (i & 3) << 2
        const f = f0Mats[m].elements, r = rgMats[m].elements
        f[o] = sp.f0r; f[o + 1] = sp.f0g; f[o + 2] = sp.f0b; f[o + 3] = sp.ssrWeight
        r[o] = sp.roughness; r[o + 1] = sp.isBrushed; r[o + 2] = 0; r[o + 3] = 0
      }
      for (let i = count; i < PALETTE_SLOTS; i++) {
        const m = i >> 2, o = (i & 3) << 2
        const f = f0Mats[m].elements, r = rgMats[m].elements
        f[o] = 0; f[o + 1] = 0; f[o + 2] = 0; f[o + 3] = 0
        r[o] = 0.9; r[o + 1] = 0; r[o + 2] = 0; r[o + 3] = 0
      }
    }
    const f0U = f0Mats.map((m, idx) => uniform(m).onObjectUpdate(idx === 0 ? ({ object, renderId }) => { fill(object, renderId); return m } : () => m))
    const rgU = rgMats.map((m, idx) => uniform(m).onObjectUpdate(idx === 0 ? ({ object, renderId }) => { fill(object, renderId); return m } : () => m))
    const id = attribute<'float'>('surfaceId', 'float').round().toVar()
    const w = paletteWeights(id)
    specVec = paletteSum(f0U, w)
    const rg = paletteSum(rgU, w)
    brushedFlag = rg.y
    roughPacked = clamp(rg.x, 0.02, 0.95).add(brushedFlag)
  } else {
    const f0Scratch = new THREE.Vector4(0, 0, 0, 0)
    const rgScratch = new THREE.Vector4(0.9, 0, 0, 0)
    const f0U = uniform(new THREE.Vector4(0, 0, 0, 0)).onObjectUpdate(({ object }) => {
      const s = object ? showroomSourcesOf(object)?.[0] : undefined
      if (!s) return f0Scratch.set(0, 0, 0, 0)
      const sp = ssrSpecForSource(s, object?.name ?? '')
      return f0Scratch.set(sp.f0r, sp.f0g, sp.f0b, sp.ssrWeight)
    })
    const rgU = uniform(new THREE.Vector4(0.9, 0, 0, 0)).onObjectUpdate(({ object }) => {
      const s = object ? showroomSourcesOf(object)?.[0] : undefined
      if (!s) return rgScratch.set(0.9, 0, 0, 0)
      const sp = ssrSpecForSource(s, object?.name ?? '')
      return rgScratch.set(sp.roughness, sp.isBrushed, 0, 0)
    })
    specVec = f0U
    brushedFlag = rgU.y
    roughPacked = clamp(rgU.x, 0.02, 0.95).add(brushedFlag)
  }

  const nPerturbed = perturbBrushedSteelNormal(normalView, positionLocal, normalLocal, brushedFlag, vehicleReflectionModeU)
  // Assigning MRTNode directly as fragmentNode (isOutputStructNode === true) writes @location(0) 'output'
  // and @location(1) 'spec' cleanly into the 2-attachment HalfFloat G-buffer RenderTarget.
  mat.fragmentNode = mrt({
    output: vec4(nPerturbed, roughPacked),
    spec: specVec,
  })
  return mat
}

export function createVehicleSsrUniforms(
  dummyNormRough: THREE.DataTexture,
  dummySpecMask: THREE.DataTexture,
  dummyDepth: THREE.DepthTexture,
  dummyCube: THREE.CubeTexture,
) {
  return {
    active: uniform(0),
    paintGloss: uniform(0.42),
    invSize: uniform(new THREE.Vector2(1 / 1280, 1 / 720)),
    proj: uniform(new THREE.Matrix4()),
    projInv: uniform(new THREE.Matrix4()),
    camWorld: uniform(new THREE.Matrix4()),
    normRoughTex: texture(dummyNormRough),
    specMaskTex: texture(dummySpecMask),
    gbufDepthTex: texture(dummyDepth),
    probeCube: cubeTexture(dummyCube, vec3(0, 1, 0)),
  }
}

export type VehicleSsrUniforms = ReturnType<typeof createVehicleSsrUniforms>

function makeDepthLoader(depthTex: N) {
  return Fn(([at]: [N]) => {
    const size = vec2(textureSize(depthTex, int(0))).toConst()
    const pixel = ivec2(clamp(at.mul(size), vec2(0), size.sub(1)))
    return depthTex.load(pixel).r
  }, { at: 'vec2', return: 'float' })
}

/**
 * Fullscreen WebGPU SSR raymarch & energy-conserving reflection delta builder for PostChain.
 * Outputs `vec4(deltaRgb, confidence)` in HalfFloat so missed rays yield `(0, 0, 0, 0)` and
 * seamlessly preserve the Variant 2 local reflection probe already shaded into `sceneColor`.
 */
export function buildVehicleSsrLayerNode(
  u: VehicleSsrUniforms,
  sceneColor: N,
  sceneDepthTex: N,
  reversedDepth: boolean,
): N {
  const isSkyDepth = (d: N) => (reversedDepth ? d.lessThanEqual(1e-6) : d.greaterThanEqual(0.99999))

  return Fn(() => {
    const loadGbufDepth = makeDepthLoader(u.gbufDepthTex)
    const loadSceneDepth = makeDepthLoader(sceneDepthTex)
    const out = vec4(0, 0, 0, 0).toVar()

    If(u.active.greaterThan(0.5), () => {
      const p = uv().toVar()
      const spec = (u.specMaskTex as N).sample(p).level(float(0)).toVar()
      // Early-out on ~90% of screen pixels (sky, terrain, matte tyres, cladding, interior).
      If(spec.a.greaterThan(0.01), () => {
        const vDepth = loadGbufDepth(p).toVar()
        If(isSkyDepth(vDepth).not(), () => {
          const vPos = getViewPosition(p, vDepth, u.projInv).toVar()
          const sDepth = loadSceneDepth(p).toVar()
          const occluded = float(0).toVar()
          If(isSkyDepth(sDepth).not(), () => {
            const sPos = getViewPosition(p, sDepth, u.projInv).toVar()
            // View-space Z is negative forward; sPos.z > vPos.z + 0.14 means an opaque world
            // object (rock, flower stalk, tree) stands strictly in front of the vehicle surface.
            If(sPos.z.greaterThan(vPos.z.add(0.14)), () => { occluded.assign(1) })
          })
          If(occluded.lessThan(0.5), () => {
            const nr = (u.normRoughTex as N).sample(p).level(float(0)).toVar()
            const nLen = dot(nr.xyz, nr.xyz).toVar()
            If(nLen.greaterThan(0.01), () => {
              const nV = nr.xyz.mul(nLen.sqrt().reciprocal()).toVar()
              const isBrushed = step(float(1.0), nr.w).toVar()
              const rough = clamp(nr.w.sub(isBrushed), 0.02, 0.95).toVar()
              const vDir = vPos.normalize().toVar()
              const ndotv = clamp(abs(dot(nV, vDir.negate())), 0.001, 1.0).toVar()
              // Reflected ray in view space.
              const rDir = vDir.sub(nV.mul(dot(vDir, nV).mul(2.0))).normalize().toVar()
              // Offset origin slightly outward along normal to avoid flat-panel self-intersections.
              const origin = vPos.add(nV.mul(0.06)).toVar()

              // Interleaved gradient noise per pixel prevents step banding.
              const ign = fract(float(52.9829189).mul(fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715)))))
              const jitter = ign.mul(0.32).add(0.84).toVar()

              const found = float(0).toVar()
              const nearT = float(0).toVar()
              const farT = float(0).toVar()
              const hitUv = vec2(0).toVar()

              const projectAt = (t: N) => {
                const pt = origin.add(rDir.mul(t)).toVar()
                const sUv = getScreenPosition(pt, u.proj).toVar()
                return { pt, sUv }
              }

              const testHit = (t: N, slack: N) => {
                const ok = float(0).toVar()
                const { pt, sUv } = projectAt(t)
                If(pt.z.lessThan(-0.15).and(sUv.x.greaterThan(0.001)).and(sUv.x.lessThan(0.999)).and(sUv.y.greaterThan(0.001)).and(sUv.y.lessThan(0.999)), () => {
                  const dHit = loadSceneDepth(sUv).toVar()
                  If(isSkyDepth(dHit).not(), () => {
                    const scPos = getViewPosition(sUv, dHit, u.projInv).toVar()
                    const ahead = scPos.z.sub(pt.z)
                    const thickness = slack.mul(1.35).add(0.35).min(SSR_MAX_THICKNESS)
                    If(ahead.greaterThan(0.015).and(ahead.lessThan(thickness)).and(scPos.z.lessThan(origin.z.add(0.35))), () => {
                      ok.assign(1)
                    })
                  })
                })
                return ok
              }

              const prevT = float(0).toVar()
              Loop(SSR_STEPS, ({ i }: { i: N }) => {
                const t = float(SSR_START).mul(pow(float(SSR_GROWTH), float(i))).mul(jitter).toVar()
                If(testHit(t, t.sub(prevT)).greaterThan(0.5), () => {
                  found.assign(1)
                  nearT.assign(prevT)
                  farT.assign(t)
                  Break()
                })
                prevT.assign(t)
              })

              If(found.greaterThan(0.5), () => {
                Loop(SSR_REFINE, () => {
                  const mid = nearT.add(farT).mul(0.5).toVar()
                  If(testHit(mid, farT.sub(nearT)).greaterThan(0.5), () => { farT.assign(mid) }).Else(() => { nearT.assign(mid) })
                })
                const refined = projectAt(farT)
                hitUv.assign(refined.sUv)

                // Sample HDR scene colour (with subtle 3-tap vertical anisotropic stretch on Cyber brushed steel).
                const hitCol = sceneColor.sample(hitUv).level(float(0)).rgb.toVar()
                If(isBrushed.greaterThan(0.5), () => {
                  const dy = vec2(0, u.invSize.y.mul(rough.mul(12.0).add(1.2)))
                  const cUp = sceneColor.sample(clamp(hitUv.add(dy), vec2(0.002), vec2(0.998))).level(float(0)).rgb
                  const cDn = sceneColor.sample(clamp(hitUv.sub(dy), vec2(0.002), vec2(0.998))).level(float(0)).rgb
                  hitCol.assign(hitCol.mul(0.5).add(cUp.mul(0.25)).add(cDn.mul(0.25)))
                })

                // Smooth confidence fades: screen borders, camera-facing rays, far reach, and roughness.
                const edge = min(min(hitUv.x, hitUv.y), min(hitUv.x.oneMinus(), hitUv.y.oneMinus()))
                const borderFade = smoothstep(0.0, 0.085, edge)
                const awayFade = smoothstep(0.32, -0.18, rDir.z)
                const reachFade = float(1).sub(smoothstep(SSR_END * 0.45, SSR_END, farT))
                const roughFade = float(1).sub(smoothstep(0.10, 0.58, rough))
                const conf = borderFade.mul(awayFade).mul(reachFade).mul(roughFade).mul(spec.a).toVar()

                If(conf.greaterThan(0.002), () => {
                  // Sample the Variant 2 local probe at the matching world reflection & PMREM roughness mip
                  // so SSR replaces the lower-res probe estimate rather than double-brightening it.
                  const rWorld = u.camWorld.mul(vec4(rDir, 0)).xyz.normalize().toVar()
                  const pmremLod = rough.mul(float(2).sub(rough)).mul(4.0)
                  const probeEst = u.probeCube.sample(rWorld).level(pmremLod).rgb.toVar()
                  const fres = spec.rgb.add(vec3(1).sub(spec.rgb).mul(pow(float(1).sub(ndotv), float(5.0))))
                  // Match showroom.ts envGain scaling (paintGloss * probeLift * brushedLift).
                  const envScale = u.paintGloss.mul(select(isBrushed.greaterThan(0.5), float(2.38), float(1.22)))
                  const rawDelta = hitCol.sub(probeEst).mul(fres).mul(envScale).mul(conf)
                  const delta = max(min(rawDelta, vec3(4.0)), vec3(-2.0))
                  out.assign(vec4(delta, conf))
                })
              })
            })
          })
        })
      })
    })
    return out
  })()
}

/**
 * Owns the lazily allocated 2-target vehicle reflection G-buffer, dummy textures, and shared
 * G-buffer override materials. Zero GPU targets allocated and zero draws executed when inactive.
 */
export class VehicleSsrPass {
  private readonly dummyNormRough = makeDummyHalfFloat()
  private readonly dummySpecMask = makeDummyHalfFloat()
  private readonly dummyDepthHolder = makeDummyDepthTarget()
  private readonly dummyDepth = this.dummyDepthHolder.depth
  private readonly dummyDepthTarget = this.dummyDepthHolder.target
  private readonly dummyCubeTarget = makeDummyCubeTarget()
  private gbufTarget: THREE.RenderTarget | null = null
  private matPacked: THREE.NodeMaterial | null = null
  private matSingle: THREE.NodeMaterial | null = null
  private readonly drawSize = new THREE.Vector2()
  private readonly savedClearColor = new THREE.Color()
  private readonly activeMeshes: THREE.Mesh[] = []
  private readonly savedLayers: number[] = []
  private readonly savedMaterials: (THREE.Material | THREE.Material[])[] = []

  readonly uniforms: VehicleSsrUniforms = createVehicleSsrUniforms(
    this.dummyNormRough,
    this.dummySpecMask,
    this.dummyDepth,
    this.dummyCubeTarget.texture,
  )

  syncDummy(renderer: THREE.WebGPURenderer): void {
    const wantDepthType = (renderer as unknown as { reversedDepthBuffer?: boolean }).reversedDepthBuffer
      ? THREE.FloatType
      : THREE.UnsignedIntType
    if (this.dummyDepth.type !== wantDepthType) {
      this.dummyDepth.type = wantDepthType
      this.dummyDepth.needsUpdate = true
    }
  }

  private ensureGbufferTarget(renderer: THREE.WebGPURenderer): THREE.RenderTarget {
    renderer.getDrawingBufferSize(this.drawSize)
    const w = Math.max(1, Math.round(this.drawSize.x))
    const h = Math.max(1, Math.round(this.drawSize.y))
    if (!this.gbufTarget) {
      const reversedDepth = Boolean((renderer as unknown as { reversedDepthBuffer?: boolean }).reversedDepthBuffer)
      const rt = new THREE.RenderTarget(w, h, {
        type: THREE.HalfFloatType,
        format: THREE.RGBAFormat,
        generateMipmaps: false,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        wrapS: THREE.ClampToEdgeWrapping,
        wrapT: THREE.ClampToEdgeWrapping,
        depthBuffer: true,
        samples: 0,
        count: 2,
      })
      rt.textures[0].name = 'output'
      rt.textures[1].name = 'spec'
      const depthTex = new THREE.DepthTexture(w, h)
      depthTex.name = 'vehicle-ssr-depth'
      depthTex.type = reversedDepth ? THREE.FloatType : THREE.UnsignedIntType
      depthTex.wrapS = THREE.ClampToEdgeWrapping
      depthTex.wrapT = THREE.ClampToEdgeWrapping
      stampSwappableTexture(rt.textures[0], false)
      stampSwappableTexture(rt.textures[1], false)
      stampSwappableTexture(depthTex, false)
      rt.depthTexture = depthTex
      this.gbufTarget = rt
    } else if (this.gbufTarget.width !== w || this.gbufTarget.height !== h) {
      this.gbufTarget.setSize(w, h)
    }
    this.uniforms.invSize.value.set(1 / w, 1 / h)
    return this.gbufTarget
  }

  private ensureMaterials(): void {
    this.matPacked ??= createGbufferMaterial(true)
    this.matSingle ??= createGbufferMaterial(false)
  }

  /**
   * Render the active vehicle's showroom meshes into the 2-target G-buffer and update SSR uniforms.
   * Returns true if at least one vehicle mesh was drawn.
   */
  renderGbuffer(
    renderer: THREE.WebGPURenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    vehicleRoot: THREE.Object3D | null,
  ): boolean {
    const u = this.uniforms
    if (!vehicleRoot || !vehicleRoot.visible) {
      u.active.value = 0
      return false
    }
    this.syncDummy(renderer)
    this.ensureMaterials()

    // Gather visible showroom meshes on the vehicle (opaque body/wheels + automotive glass).
    this.activeMeshes.length = 0
    this.savedLayers.length = 0
    this.savedMaterials.length = 0
    vehicleRoot.traverseVisible(obj => {
      if (!(obj instanceof THREE.Mesh) || Array.isArray(obj.material)) return
      const sources = showroomSourcesOf(obj)
      if (!sources || sources.length === 0) return
      // Skip purely transparent non-glass FX (force-field canopies, glow ports, plumes).
      if (obj.material.transparent && !sources.some(s => s.userData.glass === true || roleOf(s, obj.name) === 'glass')) return
      this.activeMeshes.push(obj)
    })
    if (this.activeMeshes.length === 0) {
      u.active.value = 0
      return false
    }

    const target = this.ensureGbufferTarget(renderer)
    u.normRoughTex.value = target.textures[0]
    u.specMaskTex.value = target.textures[1]
    u.gbufDepthTex.value = target.depthTexture!
    const envTex = (scene.userData.vehicleEnvironment as THREE.CubeTexture | null | undefined)
      ?? (scene.environment as THREE.CubeTexture | null | undefined)
    if (envTex && (envTex as THREE.CubeTexture).isCubeTexture) {
      u.probeCube.value = envTex
    }
    u.paintGloss.value = paintGloss.value
    u.proj.value.copy(camera.projectionMatrix)
    u.projInv.value.copy(camera.projectionMatrixInverse)
    u.camWorld.value.copy(camera.matrixWorld)
    u.active.value = 1

    const prevTarget = renderer.getRenderTarget()
    const hasMrtApi = typeof renderer.getMRT === 'function' && typeof renderer.setMRT === 'function'
    const prevMRT = hasMrtApi ? renderer.getMRT() : null
    const prevContextNode = renderer.contextNode
    const prevAutoClear = renderer.autoClear
    const prevAutoClearColor = renderer.autoClearColor
    const prevAutoClearDepth = renderer.autoClearDepth
    const pausedShadows: Array<[THREE.LightShadow, boolean]> = []
    for (let i = 0; i < scene.children.length; i++) {
      const shadow = (scene.children[i] as THREE.DirectionalLight).shadow
      if (shadow && shadow.autoUpdate) {
        pausedShadows.push([shadow, shadow.autoUpdate])
        shadow.autoUpdate = false
      }
    }
    const prevClearAlpha = renderer.getClearAlpha()
    renderer.getClearColor(this.savedClearColor)
    const prevBg = scene.background
    const prevFog = scene.fog
    const prevFogNode = (scene as N).fogNode
    const prevCamMask = camera.layers.mask

    try {
      for (let i = 0; i < this.activeMeshes.length; i++) {
        const mesh = this.activeMeshes[i]
        this.savedLayers.push(mesh.layers.mask)
        this.savedMaterials.push(mesh.material)
        mesh.layers.enable(VEHICLE_SSR_LAYER)
        mesh.material = mesh.geometry.hasAttribute('surfaceId') ? this.matPacked! : this.matSingle!
      }
      scene.background = null
      scene.fog = null
      ;(scene as N).fogNode = null
      ;(renderer as N).contextNode = null
      if (hasMrtApi) renderer.setMRT(null)
      camera.layers.set(VEHICLE_SSR_LAYER)
      renderer.setRenderTarget(target)
      renderer.setClearColor(0x000000, 0)
      renderer.autoClear = true
      renderer.autoClearColor = true
      renderer.autoClearDepth = true
      renderer.render(scene, camera)
      return true
    } finally {
      for (let i = 0; i < this.activeMeshes.length; i++) {
        const mesh = this.activeMeshes[i]
        mesh.layers.mask = this.savedLayers[i]
        mesh.material = this.savedMaterials[i]
      }
      this.activeMeshes.length = 0
      this.savedLayers.length = 0
      this.savedMaterials.length = 0
      for (let i = 0; i < pausedShadows.length; i++) pausedShadows[i][0].autoUpdate = pausedShadows[i][1]
      renderer.setRenderTarget(prevTarget)
      if (hasMrtApi) renderer.setMRT(prevMRT)
      renderer.contextNode = prevContextNode
      renderer.setClearColor(this.savedClearColor, prevClearAlpha)
      renderer.autoClear = prevAutoClear
      renderer.autoClearColor = prevAutoClearColor
      renderer.autoClearDepth = prevAutoClearDepth
      scene.background = prevBg
      scene.fog = prevFog
      ;(scene as N).fogNode = prevFogNode
      camera.layers.mask = prevCamMask
    }
  }

  /**
   * Warm the G-buffer override pipelines behind cover so Mode 3 triggers zero builds in view (#2105).
   * Restores `u.active = 0` immediately afterwards so covered warmup output stays untouched.
   */
  warmGbuffer(
    renderer: THREE.WebGPURenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    vehicleRoot: THREE.Object3D | null,
  ): void {
    this.syncDummy(renderer)
    if (vehicleRoot && vehicleRoot.visible) {
      this.renderGbuffer(renderer, scene, camera, vehicleRoot)
    }
    this.uniforms.active.value = 0
  }

  releaseTarget(): void {
    this.uniforms.active.value = 0
    this.uniforms.normRoughTex.value = this.dummyNormRough
    this.uniforms.specMaskTex.value = this.dummySpecMask
    this.uniforms.gbufDepthTex.value = this.dummyDepth
    this.uniforms.probeCube.value = this.dummyCubeTarget.texture
    if (this.gbufTarget) {
      deferTextureDispose(this.gbufTarget.depthTexture)
      deferTextureDispose(this.gbufTarget)
      this.gbufTarget = null
    }
  }

  dispose(): void {
    this.releaseTarget()
    this.matPacked?.dispose()
    this.matSingle?.dispose()
    this.matPacked = null
    this.matSingle = null
    deferTextureDispose(this.dummyNormRough)
    deferTextureDispose(this.dummySpecMask)
    deferTextureDispose(this.dummyDepth)
    deferTextureDispose(this.dummyDepthTarget)
    deferTextureDispose(this.dummyCubeTarget)
  }
}
