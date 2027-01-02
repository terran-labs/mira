/**
 * Fleet-wide photorealistic vehicle reflections & Cyber 30X cold-rolled brushed stainless steel
 * (#2105): shared controls, probe coordination, and procedural TSL surface response.
 *
 * Modes (`?vehicleReflections=0|1|2|3`, default 0 baseline until owner picks the winner):
 *   0  Baseline beta shading and SkyEnvironmentMap IBL (bit-identical to origin/beta).
 *   1  Variant C (ultra-lean shader-only): procedural 30X cold-rolled brushed stainless steel
 *      TSL on Cyber + enriched SkyEnvironmentMap synthetic horizon-silhouette band for all vehicles.
 *   2  Variant A (hybrid live local probe): Variant 1 surface treatment + time-sliced 128x128
 *      local CubeCamera reflection probe (1 face/frame = 10 Hz full update, GGX PMREM filtered)
 *      bound to all showroom vehicles (Cyber, Omega, Buggy, Hovercraft, Tank, Jet, Rey).
 *   3  Variant B (all-out Forza look): Variant 2 local probe + WebGPU screen-space reflections
 *      on glossy/metallic vehicle panels falling back seamlessly to the local probe for off-screen rays.
 */
import * as T from 'three/webgpu'
import {
  Fn, If, abs, cameraPosition, clamp, cos, cross, dot, float, fract, fwidth,
  inverseSqrt, length, max, min, mix, normalLocal, normalWorld, positionLocal, positionWorld, pow,
  renderGroup, select, sin, smoothstep, step, uniform, vec2, vec3, vec4,
} from 'three/tsl'
import { flashSwitches } from '../../core/flashSwitches'
import { levelNumber, qualityLevel, resolvedQualityProfile } from '../../core/quality'
import { vehicleProbe, vehicleReflections } from './vehicleReflectionParams'

export { vehicleProbe, vehicleReflections }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Resolved reflection mode `0 | 1 | 2 | 3`, honoring `?vehicleReflections=` even before QualityController runs. */
export function effectiveVehicleReflectionMode(): 0 | 1 | 2 | 3 {
  const raw = flashSwitches.vehicleReflections !== null
    ? flashSwitches.vehicleReflections
    : Math.round(Number(vehicleReflections.value))
  if (raw <= 0) return 0
  if (raw >= 3) return 3
  return raw as 1 | 2
}

/** Whether the live local CubeCamera reflection probe is active for this frame. */
export function vehicleProbeActive(): boolean {
  if (effectiveVehicleReflectionMode() < 2) return false
  if (flashSwitches.vehicleProbe0) return false
  if (flashSwitches.vehicleProbe1) return true
  if (Number(vehicleProbe.value) < 1) return false
  // Respect desktop High+ preset gate unless explicitly forced via ?vehicleProbe=1.
  return resolvedQualityProfile() === 'desktop' && levelNumber(qualityLevel.value) >= 3
}

/** Whether WebGPU screen-space reflections on vehicles are active for this frame (Variant 3). */
export function vehicleSsrActive(): boolean {
  if (effectiveVehicleReflectionMode() < 3) return false
  // Desktop High+ when explicitly selecting ?vehicleReflections=3 (primary target Cinematic/Ultra).
  return resolvedQualityProfile() === 'desktop' && levelNumber(qualityLevel.value) >= 3
}

/**
 * Live render-group uniform carrying the active reflection mode (`0..3`) into showroom and
 * SkyEnvironmentMap shaders so switching modes builds zero new shaders or pipelines.
 */
export const vehicleReflectionModeU = uniform(0)
  .setGroup(renderGroup)
  .onRenderUpdate(() => effectiveVehicleReflectionMode())

/**
 * Live render-group uniform carrying `1` when the local probe is bound and `0` otherwise,
 * allowing showroom shaders to calibrate reflection gain smoothly with zero recompiles.
 */
export const vehicleProbeActiveU = uniform(0)
  .setGroup(renderGroup)
  .onRenderUpdate(() => (vehicleProbeActive() ? 1 : 0))

/** True while VehicleReflectionProbe is capturing a scene face (lets water skip mid-pass copies). */
let renderingVehicleProbe = false
export function isRenderingVehicleProbe(): boolean { return renderingVehicleProbe }
export function setRenderingVehicleProbe(on: boolean): void { renderingVehicleProbe = on }

/** Player vehicle subject for local reflection probe centering and self-hide exclusion. */
export interface VehicleProbeSubject {
  readonly object: T.Object3D
}

let subjectGetter: (() => VehicleProbeSubject | null | undefined) | null = null
export function setVehicleProbeSubject(getter: (() => VehicleProbeSubject | null | undefined) | null): void {
  subjectGetter = getter
}
export function getVehicleProbeSubject(): VehicleProbeSubject | null {
  return subjectGetter?.() ?? null
}

/** Resolve the environment texture showroom vehicles should reflect for `scene`. */
export function effectiveVehicleEnvironment(scene: T.Scene | null): T.Texture | null {
  if (!scene) return null
  if (vehicleProbeActive()) {
    const probeEnv = scene.userData.vehicleEnvironment as T.Texture | null | undefined
    if (probeEnv) return probeEnv
  }
  return scene.environment
}

const safeNorm3 = Fn(([v]: [N]) => v.mul(inverseSqrt(max(dot(v, v), float(1e-8))))).setLayout({
  name: 'brushedSafeNorm3',
  type: 'vec3',
  inputs: [{ name: 'v', type: 'vec3' }],
})

/**
 * Deterministic stamped exoskeleton panel ID and seam proximity on Cyber's flat stainless panels.
 * Returns vec3(panelSeed in [0,1], seamDarken in [0,1], brushAlongX in {0,1}):
 *   - Side doors, fenders, and quarters brush horizontally along longitudinal Z (`brushAlongX = 0`).
 *   - Hood, roof, and rear tailgate brush laterally along X (`brushAlongX = 1`).
 */
const cyberPanelInfo = Fn(([posLocal, nLocal]: [N, N]) => {
  const an: N = abs(nLocal).toVar()
  const isSide = an.x.greaterThan(an.y.max(an.z).mul(0.85))
  const brushAlongX = select(isSide, float(0), float(1))
  // Realistic exoskeleton panel breaks along Cyber's wheelbase (~5.7 m length, centered near 0):
  // front fender (< -1.12), front door (-1.12..0.14), rear door (0.14..1.32), rear quarter (> 1.32).
  const z = posLocal.z
  const p0 = step(float(-1.12), z)
  const p1 = step(float(0.14), z)
  const p2 = step(float(1.32), z)
  // Upper vs lower beltline split + left/right side + hood/bed distinction.
  const upper = step(float(1.12), posLocal.y)
  const sideBit = step(float(0), posLocal.x)
  const panelIdx = p0.add(p1).add(p2).add(upper.mul(4.0)).add(sideBit.mul(8.0)).add(brushAlongX.mul(16.0))
  const panelSeed = fract(sin(panelIdx.mul(12.9898).add(78.233)).mul(43758.5453))
  // Subtle crisp 3.5 mm vertical door/fender panel seam hairlines on side doors only.
  const d0 = abs(z.add(1.12))
  const d1 = abs(z.sub(0.14))
  const d2 = abs(z.sub(1.32))
  const seamDist = min(d0, min(d1, d2))
  const seam = float(1).sub(smoothstep(float(0.002), float(0.0065), seamDist)).mul(select(isSide, float(1), float(0)))
  return vec3(panelSeed, seam, brushAlongX)
}, { posLocal: 'vec3', nLocal: 'vec3', return: 'vec3' })

/**
 * Subtle low-frequency sheet-metal "oil-canning" normal waviness (~0.35 to 0.5 deg = ~0.0075 rad)
 * plus fine directional horizontal brushed-grain micro-perturbation on Cyber's 30X cold-rolled
 * stainless steel panels. Shared by both showroom.ts and VehicleSsrPass so IBL and SSR normals
 * match identically with zero horizon mismatch.
 */
export const perturbBrushedSteelNormal = Fn(([baseNormalView, posLocal, nLocal, brushedMask, modeVal]: [N, N, N, N, N]) => {
  const out = vec3(baseNormalView).toVar()
  const active = brushedMask.mul(step(float(0.5), modeVal)).toVar()
  If(active.greaterThan(0.001), () => {
    // Low-frequency rolled sheet-metal "oil-canning" undulation (~0.4 deg gentle horizon warp).
    // Two incommensurate panel harmonics (~1.15 m and ~0.62 m wavelengths) give flat doors subtle
    // organic reflection bending without ever reading as bumpy or noisy.
    const wx = sin(posLocal.z.mul(5.4).add(posLocal.y.mul(2.9)).add(0.4))
      .mul(0.55)
      .add(cos(posLocal.z.mul(10.2).sub(posLocal.y.mul(6.1)).add(1.7)).mul(0.45))
    const wy = cos(posLocal.z.mul(4.7).sub(posLocal.y.mul(7.3)).add(2.1))
      .mul(0.6)
      .add(sin(posLocal.x.mul(6.8).add(posLocal.z.mul(8.9))).mul(0.4))
    // Construct an orthonormal view-space tangent basis around baseNormalView.
    const nV = safeNorm3(baseNormalView).toVar()
    const upRef = select(abs(nV.y).lessThan(0.95), vec3(0, 1, 0), vec3(1, 0, 0))
    const tV = safeNorm3(cross(upRef, nV)).toVar()
    const bV = cross(nV, tV).toVar()
    // ~0.009 rad (~0.5 deg) gentle oil-canning tilt along panel tangent & bitangent.
    const oilAmp = float(0.0095).mul(active)
    const warped = safeNorm3(nV.add(tV.mul(wx.mul(oilAmp))).add(bV.mul(wy.mul(oilAmp))))
    out.assign(warped)
  })
  return out
}, { baseNormalView: 'vec3', posLocal: 'vec3', nLocal: 'vec3', brushedMask: 'float', modeVal: 'float', return: 'vec3' })

export interface BrushedSteelResult {
  readonly color: N
  readonly roughness: N
  readonly metalness: N
  readonly normalView: N
  readonly anisoSheen: N
}

/**
 * Complete procedural 30X cold-rolled brushed stainless steel TSL surface response for Cyber
 * (active when `brushedMask > 0.5` and `vehicleReflectionModeU >= 1`; pure no-op in baseline mode 0):
 *   1. Directional horizontal brushed-grain micro-anisotropy (pixel-footprint filtered, zero shimmer).
 *   2. Anisotropic vertically-stretched specular sheen across brushed doors & fenders (sun + sky).
 *   3. Subtle stamped panel-to-panel tonal (+/- 3%) and roughness (+/- 0.018) variation + hairline seams.
 *   4. Subtle low-frequency sheet-metal "oil-canning" normal waviness (~0.45 deg).
 *   5. Folded exoskeleton edge-bevel catchlights via `fwidth(normalWorld)`.
 *   6. Subtle lower-rocker road dust patina near wheel-arch sills.
 */
export function applyBrushedSteel30X(
  baseColor: N,
  baseRoughness: N,
  baseMetalness: N,
  baseNormalView: N,
  posFwSq: N,
  brushedMask: N,
  sunDir: N,
  sunColor: N,
  skyRimColor: N,
  skyVis: N,
): BrushedSteelResult {
  const modeVal = vehicleReflectionModeU
  const active = brushedMask.mul(step(float(0.5), modeVal)).toVar()
  const normalPerturbed = perturbBrushedSteelNormal(baseNormalView, positionLocal, normalLocal, brushedMask, modeVal).toVar()
  // Keep fwidth(normalWorld) strictly in uniform control flow for WGSL derivative uniformity rules.
  const normalGrad = length(fwidth(normalWorld)).toVar()

  // Compute brushed grain, panel variation, edge catchlights, and rocker patina in one guarded helper.
  const packed = Fn(([roughIn, metalIn, fpSq, nGrad, act]: [N, N, N, N, N]) => {
    // Returns vec4(roughOut, metalOut, tintMul, patinaMix)
    const out = vec4(roughIn, metalIn, float(1), float(0)).toVar()
    If(act.greaterThan(0.001), () => {
      const pInfo = cyberPanelInfo(positionLocal, normalLocal).toVar()
      const panelSeed = pInfo.x
      const seam = pInfo.y
      const brushAlongX = pInfo.z

      // Brush coordinate perpendicular to rolling mill grain:
      // On side doors (brushAlongX == 0): fine horizontal streaks vary rapidly with Y and slowly along Z.
      // On hood/tailgate (brushAlongX == 1): streaks vary rapidly with Z and slowly along X.
      const across = select(brushAlongX.lessThan(0.5), positionLocal.y, positionLocal.z).toVar()
      const along = select(brushAlongX.lessThan(0.5), positionLocal.z, positionLocal.x).toVar()

      // Footprint-filtered dual-band brushed mill grain (~180 lines/m primary + ~420 lines/m micro).
      const fp = fpSq.max(1e-10).sqrt().toVar()
      const g1Fade = float(1).sub(smoothstep(float(0.003), float(0.014), fp))
      const g2Fade = float(1).sub(smoothstep(float(0.0014), float(0.0065), fp))
      const band1 = sin(across.mul(185.0).add(sin(along.mul(3.4).add(panelSeed.mul(6.28))).mul(1.8)))
        .mul(0.5).add(0.5)
      const band2 = sin(across.mul(430.0).add(along.mul(7.5)).add(panelSeed.mul(19.3)))
        .mul(0.5).add(0.5)
      // Subtle longer rolling-mill brush streaks (~18 lines/m) that still read softly at chase distance!
      const macroStreak = sin(across.mul(22.0).add(cos(along.mul(1.9).add(panelSeed.mul(4.1))).mul(0.9)))
        .mul(0.5).add(0.5)
      const grain = mix(float(0.5), band1, g1Fade).mul(0.52)
        .add(mix(float(0.5), band2, g2Fade).mul(0.28))
        .add(macroStreak.mul(0.20))

      // Panel-to-panel tonal (+/- 3.2%) & roughness (+/- 0.018) stamped sheet variation.
      const panelDelta = panelSeed.sub(0.5).mul(2.0) // [-1, 1]
      const panelTint = float(1.0).add(panelDelta.mul(0.032))
      const grainTint = float(1.0).add(grain.sub(0.5).mul(0.055))

      // Crease edge bevel catchlight detection (high normal curvature along Cyber's folded edges).
      const edgeMask = smoothstep(float(0.06), float(0.28), nGrad)

      // Subtle lower-rocker road dust patina (lowest ~0.45 m of steel panels, organic longitudinal breakup).
      // Cyber body GLB local Y sits at ground=0 with rocker sills around 0.40..0.46 m.
      const dustNoise = sin(positionLocal.z.mul(4.3).add(0.9)).mul(cos(positionLocal.x.mul(5.7))).mul(0.5).add(0.5)
      const lowBand = float(1).sub(smoothstep(float(0.36), float(0.84), positionLocal.y.add(dustNoise.mul(0.12))))
      const patina = lowBand.mul(0.45).clamp(0, 0.55).toVar()

      // Calibrated 30X cold-rolled stainless roughness: ~0.165 crisp satin-mirror brushed steel
      // (lowered slightly along folded edges so bevels gleam, raised near dusty rocker sills and seams).
      const brushedRough = float(0.165)
        .add(panelDelta.mul(0.018))
        .add(grain.sub(0.5).mul(0.055))
        .sub(edgeMask.mul(0.045))
        .add(seam.mul(0.24))
        .add(patina.mul(0.24))
        .clamp(0.08, 0.65)
      const brushedMetal = float(0.96).sub(patina.mul(0.28)).sub(seam.mul(0.35)).clamp(0.35, 1.0)
      const tintMul = panelTint.mul(grainTint)
        .mul(float(1.0).sub(seam.mul(0.42)))
        .mul(float(1.0).add(edgeMask.mul(0.10)))
      const rOut: N = mix(roughIn, brushedRough, act)
      const mOut: N = mix(metalIn, brushedMetal, act)
      const tOut: N = mix(float(1), tintMul, act)
      const pOut: N = patina.mul(act)
      out.assign(vec4(rOut, mOut, tOut, pOut))
    })
    return out
  })(baseRoughness, baseMetalness, posFwSq, normalGrad, active).toVar()

  // Apply subtle cool/warm nickel-steel panel tint + warm dusty lower-rocker patina.
  const colorOut = Fn(([colIn, tintMul, patina, act]: [N, N, N, N]) => {
    const out = vec3(colIn).toVar()
    If(act.greaterThan(0.001), () => {
      const tinted = colIn.mul(tintMul)
      // Subtle warm road-dust patina near rocker sills.
      const dusty = mix(tinted, tinted.mul(vec3(0.76, 0.72, 0.65)), patina)
      out.assign(dusty)
    })
    return out
  })(baseColor, packed.z, packed.w, active)

  // Procedural anisotropic brushed-steel highlight sheen (Ward/GGX-aniso stretched specular lobe
  // perpendicular to the horizontal brush lines, plus crisp folded-edge catchlight).
  const anisoSheen = Fn(([colIn, nGrad, act, vis]: [N, N, N, N]) => {
    const res = vec3(0).toVar()
    const w = act.mul(vis).toVar()
    If(w.greaterThan(0.001), () => {
      const nW = safeNorm3(normalWorld).toVar()
      const vW = safeNorm3(cameraPosition.sub(positionWorld)).toVar()
      const ndotv = max(abs(dot(nW, vW)), float(1e-4)).toVar()
      // Horizontal rolling-mill tangent in world space (project world-up cross normal -> horizontal brush grain).
      const refUp = select(abs(nW.y).lessThan(0.95), vec3(0, 1, 0), vec3(1, 0, 0))
      const tW = safeNorm3(cross(refUp, nW)).toVar() // horizontal brush direction
      const bW = safeNorm3(cross(nW, tW)).toVar()    // vertical direction (specular stretches along B!)

      // Direct sun anisotropic brushed streak (tight along T, elongated vertically along B).
      const sunD = safeNorm3(sunDir).toVar()
      const ndotl = dot(nW, sunD).toVar()
      const sunlit = smoothstep(float(-0.06), float(0.22), ndotl).toVar()
      const hSun = safeNorm3(sunD.add(vW)).toVar()
      const hnS = max(dot(nW, hSun), float(1e-4))
      const htS = dot(tW, hSun)
      const hbS = dot(bW, hSun)
      // Anisotropic roughness: alphaT = 0.095 (sharp horizontally), alphaB = 0.34 (stretched vertically!).
      const denomS = hnS.mul(hnS).add(htS.mul(htS).mul(1 / (0.095 * 0.095))).add(hbS.mul(hbS).mul(1 / (0.34 * 0.34)))
      const anisoSun = float(1.0).div(max(denomS.mul(denomS), float(0.18))).mul(0.22).min(1.6).mul(sunlit)

      // Upper-sky horizon anisotropic ribbon sheen (works at dusk/twilight too when sun is low!).
      const hSky = safeNorm3(vec3(0, 0.92, 0.39).add(vW)).toVar()
      const hnK = max(dot(nW, hSky), float(1e-4))
      const htK = dot(tW, hSky)
      const hbK = dot(bW, hSky)
      const denomK = hnK.mul(hnK).add(htK.mul(htK).mul(1 / (0.14 * 0.14))).add(hbK.mul(hbK).mul(1 / (0.45 * 0.45)))
      const anisoSky = float(1.0).div(max(denomK.mul(denomK), float(0.25))).mul(0.16).min(0.85)

      // Crease edge bevel catchlight (glints cleanly along Cyber's razor-sharp folded steel angles).
      const edgeMask = smoothstep(float(0.06), float(0.28), nGrad)
      const fres = pow(clamp(float(1).sub(ndotv), 0, 1).max(1e-5), float(3.0))
      const edgeCatch = edgeMask.mul(fres.mul(0.75).add(0.25)).mul(0.26)

      const steelTint: N = colIn.mul(0.55).add(0.45)
      const directPart: N = sunColor.mul(anisoSun.add(edgeCatch.mul(sunlit).mul(0.8)))
      const skyPart: N = skyRimColor.mul(anisoSky.mul(1.8).add(edgeCatch.mul(1.6)))
      res.assign(steelTint.mul(directPart.add(skyPart)).min(1.8).mul(w))
    })
    return res
  })(colorOut, normalGrad, active, skyVis)

  return {
    color: colorOut,
    roughness: packed.x,
    metalness: packed.y,
    normalView: normalPerturbed,
    anisoSheen,
  }
}
