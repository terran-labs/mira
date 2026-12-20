/**
 * Compile-time mobile water shader tier (#445, #151): single-pass MeshBasicNodeMaterial with compact
 * sequential f16 analytic water shading covering sea, rivers, and inland lakes. Ocean ('sea') and
 * Inland water ('river') emit identical vertex+fragment WGSL/GLSL so WebGPU compiles ONE ~40 KB
 * GPURenderPipeline instead of two 126-132 KB PBR shaders, while keeping distinct node-builder
 * cache keys so Ocean and Inland water never alias each other's uniform bindings.
 */
import * as THREE from 'three/webgpu'
import {
  abs, array, attribute, cameraNear, cameraPosition, color, cos, cubeTexture, dFdx, dFdy, dot, float, frontFacing,
  floor, inverseSqrt, Loop, max, min, mix, modelWorldMatrix, Fn, If, positionGeometry, positionLocal, positionView,
  positionWorld, reflect, select, sin, smoothstep, texture, time, uniform, uniformArray, uv, vec2, vec3, vec4,
  renderGroup, wgslFn,
} from 'three/tsl'
import { SEA_COMPONENTS as WAVE_COUNT, waterTime, waveScale } from './seaWaves'
import { rippleField } from './ripples'
import { worldGravity } from '../../../shared/params'
import {
  MAX_SURF_BREAKS, SURF_CELL_FADE_MAX, SURF_CELL_FADE_MIN, SURF_GROUP_K_RATIO, SURF_HARMONIC_ALPHA,
  SURF_HARMONIC_R, packSurfUniformFrame,
} from '../../../shared/water/surfBreaks'
import {
  CHOP, WARP, chop, chopPhase0, chopWeight0, currentSeaDetailSnapshot, detailHeight, detailOn,
  patchiness, seaFoamPhase, seaNoiseTime, seaSeedOffset, seaWindDir, seaWindStrength, visual,
} from './seaDetail'
import {
  waterClarity, waterGlitter, waterReflection, waterRipple, waterScatter, waterSeaFrozen,
  waterShoreFade, waterShoreFoam, waterShoreFoamWidth, waterSunPath, waterUnderTirAngle, waterUnderWindowOpacity, waterUnderWindowSoftness,
} from './params'
import { clipmapNodes } from './clipmap'
import { bentGrazing } from '../curve'
import { NO_BED, type WaterBed } from './bed'
import { cameraInWaterNode, liquidDaylightNode } from './daylight'
import { waterSurfaceMaterials } from './underwater'
import { mediumHere, useLensSeaVertex, waterlineProbe } from './drawnSurface'
import { CLARITY_TENTH, SSS_CREST, SSS_GAIN, SSS_NORMAL_BEND, absorbRates, sssSunShare } from './opticalLook'
import { waterOpticalLook } from '../../../shared/previewParams'
import { cutCockpit } from './vehicleCutout'
import { ICE_WAVE_BLEND } from '../terrain/alpineIce'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import type { WaterMode, WaterSurface, WaveSource } from './surface'
import { alpineLakeLook, sierraLakeLook } from './alpineLakeLook'
import { createSierraCanopyBed } from './sierraCanopyBed'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

const SHALLOW = 0x2fc4bd
const DEEP = 0x0a3562
const FOAM = 0xf4fbff
const LAGOON_BAND = 0.45
const FOOTPRINT_GONE = 2.5
const FOOTPRINT_WHOLE = 7
const RIPPLE_LENGTH = 1.5
const bodyRatesScratch: [number, number, number] = [1, 1, 1]

const fallbackEnvCube = new THREE.CubeTexture()
;(fallbackEnvCube as unknown as { isRenderTargetTexture: boolean }).isRenderTargetTexture = true

function createMobileSeaSunF16(fineGlint: boolean) {
  // Specialize only the Sierra graph so the shared ocean/river shader keeps its compact signature.
  const specNormal = fineGlint ? 'G' : 'N'
  const specDotV = fineGlint ? 'GdotV' : 'NdotV'
  const specDotH = fineGlint ? 'GdotH' : 'NdotH'
  return wgslFn(`
fn ${fineGlint ? 'mobileSierraSunF16' : 'mobileSeaSunF16'}(
  upNormal : vec3<f32>, viewDir : vec3<f32>, sunDir : vec3<f32>,
  sunLightCol : vec3<f32>, shallowCol : vec3<f32>,
  px : f32, pz : f32, tNow : f32,
  rough : f32, foam : f32, crestN : f32,
  sunPathStrength : f32, glitter : f32, sunPathParams : vec4<f32>,
  sunLowShare : f32, opticalOn : f32, dayAt : f32${fineGlint ? ', glintNormal : vec3<f32>' : ''}
) -> vec3<f32> {
  if (sunDir.y <= 0.001) { return vec3<f32>(0.0); }
  let N = vec3<f16>(upNormal);
  let V = vec3<f16>(viewDir);
  let L = vec3<f16>(sunDir);
  let sunCol = vec3<f16>(sunLightCol);
${fineGlint ? '  let G = vec3<f16>(glintNormal);\n' : ''}  let NdotL = max(dot(${specNormal}, L), 0.0h);
  let NdotV = max(dot(N, V), 0.002h);
  let foamMask = max(1.0h - f16(foam) * 0.85h, 0.0h);
  let hRaw = sunDir + viewDir + vec3<f32>(0.0, 1e-4, 0.0);
  let invH = inverseSqrt(max(dot(hRaw, hRaw), 1e-12));
  let H = vec3<f16>(hRaw * invH);
  let NdotH = max(dot(N, H), 0.0h);
${fineGlint ? '  let GdotV = max(dot(G, V), 0.002h);\n  let GdotH = max(dot(G, H), 0.0h);\n' : ''}  var spec = vec3<f16>(0.0h);
  if (NdotL > 0.001h && ${specDotH} > 0.001h) {
    // Keep alpha^2 in f32 so glossy water (r = 0.05 -> a2 = 6.25e-6) never flushes to zero in f16 FTZ.
    let rF = clamp(rough, 0.05, 1.0);
    let aF = rF * rF;
    let a2 = aF * aF;
    let nhF = f32(${specDotH});
    let dTerm = nhF * nhF * (a2 - 1.0) + 1.0;
    let D = a2 / max(3.14159265 * dTerm * dTerm, 1e-7);
    let nlF = f32(NdotL);
    let nvF = f32(${specDotV});
    let v1 = nlF * sqrt(nvF * nvF * (1.0 - a2) + a2);
    let v2 = nvF * sqrt(nlF * nlF * (1.0 - a2) + a2);
    let Vis = 0.5 / max(v1 + v2, 1e-6);
    let VdotH = max(dot(V, H), 0.0h);
    let fv = 1.0h - VdotH;
    let fv2 = fv * fv;
    let F = 0.04h + 0.96h * fv2 * fv2 * fv;
    let ggx = f16(min(D * Vis * f32(F) * nlF, 8.0));
    spec += sunCol * (ggx * foamMask);
  }
  if (sunPathStrength > 0.001 && glitter > 0.001 && NdotH > 0.001h) {
    let vhX = viewDir.x + 1e-4;
    let vhZ = viewDir.z + 1e-5;
    let crossNum = abs(hRaw.z * vhX - hRaw.x * vhZ);
    let vhSq = max(vhX * vhX + vhZ * vhZ, 1e-12);
    let crossWidth = 0.05 + foam * 0.03;
    let crossFrac = crossNum * invH * inverseSqrt(vhSq) / crossWidth;
    if (crossFrac < 1.0) {
      let crossLobe = 1.0h - smoothstep(0.0h, 1.0h, f16(crossFrac));
      let alongLobe = f16(pow(max(f32(NdotH), 0.0), sunPathParams.y));
      let spWave = sin(px * 0.85 + tNow * 1.1) * cos(pz * 0.95 - tNow * 0.9) * 0.5 + 0.5;
      let s2 = f16(spWave) * f16(spWave);
      let sparkle = s2 * s2 * 1.6h + 0.45h;
      let fr1 = 1.0h - NdotV;
      let fr2 = fr1 * fr1;
      let fres = fr2 * fr2 * fr1 * 0.98h + 0.02h;
      let spScalar = crossLobe * alongLobe * sparkle * fres * foamMask * f16(glitter) * f16(sunPathStrength) * f16(sunPathParams.x);
      let gain = min(spScalar * f16(sunPathParams.z), 3.2h) * f16(sunPathParams.w) * f16(dayAt);
      spec += sunCol * gain;
    }
  }
  if (opticalOn > 0.5 && sunLowShare > 0.001 && crestN > ${SSS_CREST[0].toFixed(4)}) {
    let bend = normalize(L + N * ${SSS_NORMAL_BEND.toFixed(4)}h);
    let against = max(dot(V, -bend), 0.0h);
    if (against > 0.2h) {
      let ag2 = against * against;
      let thin = smoothstep(${SSS_CREST[0].toFixed(4)}h, ${SSS_CREST[1].toFixed(4)}h, f16(crestN));
      let sssGain = ag2 * ag2 * thin * f16(sunLowShare) * ${SSS_GAIN.toFixed(4)}h * f16(dayAt) * foamMask;
      spec += vec3<f16>(shallowCol) * sunCol * sssGain;
    }
  }
  return vec3<f32>(spec);
}
`)
}

const mobileSeaSunF16 = createMobileSeaSunF16(false)
const mobileSierraSunF16 = createMobileSeaSunF16(true)

export interface MobileSeaHelpers {
  hermite: (x: THREE.Node<'float'>, lo: number | THREE.Node<'float'>, invSpan: number | THREE.Node<'float'>) => THREE.Node<'float'>
  invHermite: (x: THREE.Node<'float'>, lo: number | THREE.Node<'float'>, invSpan: number | THREE.Node<'float'>) => THREE.Node<'float'>
  waterPath: (depth: THREE.Node<'float'>, grazing?: THREE.Node<'float'>) => THREE.Node<'float'>
  /** Metres of water along the straight sight line to the bed (surface.ts sightPath, #731). */
  sightPath: (depth: THREE.Node<'float'>, grazing: THREE.Node<'float'>) => THREE.Node<'float'>
  callWaterOpacity: (vy: N, floorOp: N, pathVal: N, negInvClarity: N, grz: N) => N
  waterNoise3DFn: (v: N) => THREE.Node<'float'>
  callChopSlot: (along: N, across: N, k: N, cOff: N, sOff: N, phase: N, slope: N, keep: N, warp: N) => THREE.Node<'vec3'>
  swellSlotF16: N
  waterUndersideF16: N
  waterBodyLiftedF16: N
  chopLostBase: THREE.Node<'vec2'>
  configureWaterBlending: (material: THREE.MeshStandardNodeMaterial | THREE.MeshBasicNodeMaterial) => void
  filteredRoughness: (base: THREE.Node<'float'>, lost: THREE.Node<'float'>) => THREE.Node<'float'>
  riverSkirt: number
}

export function createMobileSeaSurface(mode: WaterMode, helpers: MobileSeaHelpers, alpineAscentLake = false): WaterSurface {
  const {
    hermite, invHermite, sightPath, callWaterOpacity, waterNoise3DFn,
    callChopSlot, swellSlotF16, waterUndersideF16, waterBodyLiftedF16,
    chopLostBase, configureWaterBlending, filteredRoughness, riverSkirt,
  } = helpers

  const level = uniform(0).setGroup(renderGroup)
  const waveVecs = Array.from({ length: WAVE_COUNT }, () => new THREE.Vector4())
  const waveMetaVecs = Array.from({ length: WAVE_COUNT }, () => new THREE.Vector4(0, 0, Math.PI * 2 / 1e-4, 0))
  const waveArr = (uniformArray(waveVecs, 'vec4') as N).setGroup(renderGroup)
  const waveMetaArr = (uniformArray(waveMetaVecs, 'vec4') as N).setGroup(renderGroup)
  const anySwell = uniform(0).setGroup(renderGroup)
  const surfActive = uniform(0).setGroup(renderGroup)
  const surfWorld = uniform(new THREE.Vector4(2048, 1 / 2048, 3.0, 1 / 4.5)).setGroup(renderGroup)
  const surfGeomVecs = Array.from({ length: MAX_SURF_BREAKS }, () => new THREE.Vector4())
  const surfDirVecs = Array.from({ length: MAX_SURF_BREAKS }, () => new THREE.Vector4(1, 0, 0, 1))
  const surfPhaseVecs = Array.from({ length: MAX_SURF_BREAKS }, () => new THREE.Vector4())
  const surfGeomArr = (uniformArray(surfGeomVecs, 'vec4') as N).setGroup(renderGroup)
  const surfDirArr = (uniformArray(surfDirVecs, 'vec4') as N).setGroup(renderGroup)
  const surfPhaseArr = (uniformArray(surfPhaseVecs, 'vec4') as N).setGroup(renderGroup)
  const shoalDepth = uniform(6).setGroup(renderGroup)
  const invShoalDepth = uniform(1 / 6).setGroup(renderGroup)
  const shoalFloor = uniform(0).setGroup(renderGroup)
  const invShoalLip = uniform(1000).setGroup(renderGroup)
  const shoalNode = (d: THREE.Node<'float'>) => {
    const dv = d.toConst()
    return hermite(dv, 0, invShoalLip).mul(shoalFloor.add(float(1).sub(shoalFloor).mul(hermite(dv, 0, invShoalDepth))))
  }
  let source: WaveSource | null = null
  const ampTotal = uniform(0).setGroup(renderGroup)
  const invAmpTotal = uniform(1000).setGroup(renderGroup)

  const shallowColour = uniform(new THREE.Color(SHALLOW))
  const deepColour = uniform(new THREE.Color(DEEP))
  // Pack per-material mode flags so Ocean ('sea') and Inland water ('river') emit identical
  // vertex+fragment WGSL/GLSL and share ONE native GPURenderPipeline while keeping separate bindings.
  const waterModeU = uniform(new THREE.Vector4(
    mode === 'sea' ? 1 : 0,
    mode === 'river' ? 1 : 0,
    mode !== 'river' ? 1 : 0,
    mode === 'sea' ? 1 : 0.45,
  ))
  const uIsSea = waterModeU.x.greaterThan(0.5)
  const uIsRiver = waterModeU.y.greaterThan(0.5)
  const uStillScale: THREE.Node<'float'> = waterModeU.w
  const hasRiverAttrs = mode !== 'still'
  const confluence = hasRiverAttrs ? attribute<'vec2'>('confluence', 'vec2') : null
  const vertSettle: THREE.Node<'float'> = confluence ? confluence.x : float(0)
  const vertChurn: THREE.Node<'float'> = hasRiverAttrs ? attribute<'float'>('churn', 'float') : float(0)
  const vWaterRiverA = (hasRiverAttrs
    ? vec4(attribute<'float'>('flowSpeed', 'float'), attribute<'float'>('slope', 'float'), confluence!.x, confluence!.y)
    : vec4(0, 0, 1, 1)).toVarying('vWaterRiverA')
  const vWaterRiverB = (hasRiverAttrs
    ? vec4(vertChurn, attribute<'float'>('edge', 'float'), uv().x, uv().y)
    : vec4(0, 0, 0, 0)).toVarying('vWaterRiverB')
  const vWaterSurfY = (hasRiverAttrs ? select(uIsSea, level, positionGeometry.y) : positionGeometry.y.add(level.mul(0))).toVarying('vWaterSurfY')
  const flowSpeed = vWaterRiverA.x
  const steep = vWaterRiverA.y
  const settle = vWaterRiverA.z
  const thinAttr = vWaterRiverA.w
  const churn = vWaterRiverB.x
  const edge = vWaterRiverB.y
  const riverUv = vWaterRiverB.zw
  // Mobile water always alpha-blends (no mid-pass refraction copy), so river confluence ends thin out cleanly.
  const thin: THREE.Node<'float'> = select(uIsRiver, thinAttr, float(1))
  const inlandIce = uniform(new THREE.Vector2(0, 0)).setGroup(renderGroup)

  const material = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, fog: true, toneMapped: true })
  material.lights = false
  material.envMap = null
  ;(material as unknown as { setupEnvironment: () => null }).setupEnvironment = () => null
  // Distinct node-builder cache key per mode prevents Ocean bindings from aliasing onto Inland water,
  // while identical WGSL/GLSL between 'sea' and 'river' hits Three's native GPURenderPipeline cache.
  material.customProgramCacheKey = () => `water:${mode}:mobile${alpineAscentLake ? ':alpine-lake' : ''}`
  if (!alpineAscentLake) material.userData.noAlpineMist = true
  waterSurfaceMaterials.add(material)
  configureWaterBlending(material)

  const envCubeNode = cubeTexture(fallbackEnvCube)
  const envReadyU = uniform(0).setGroup(renderGroup)
  const envIntensityU = uniform(waterReflection.value).setGroup(renderGroup).onRenderUpdate(() => waterReflection.value)
  const envMaxLodU = uniform(3).setGroup(renderGroup)

  const p = positionWorld
  const bedMap = texture(NO_BED)
  const glacialGravel = alpineAscentLake && mode === 'sea' ? uniform(0).setGroup(renderGroup) : null
  const sierraBed = glacialGravel ? createSierraCanopyBed((texture, glacial) => {
    bedMap.value = texture
    glacialGravel.value = Number(glacial)
  }) : null
  if (sierraBed) material.addEventListener('dispose', sierraBed.dispose)
  const bedFrame = uniform(new THREE.Vector4(1 / 2048, 0, 0, 5e6))
  const bedAt = (xz: THREE.Node<'vec2'>) => bedMap.sample(xz.mul(bedFrame.x).add(bedFrame.y.add(0.5))).level(float(0)).r.add(bedFrame.z)
  const bedTexels = bedFrame.w
  const sampleBedHeight = (xz: THREE.Node<'vec2'>) => Fn(([pos]: [N]) => {
    const bedCell = pos.mul(bedFrame.x).add(0.5).mul(bedTexels).toVar()
    const bedBase = bedCell.floor().toVar(), bedFrac = bedCell.sub(bedBase).toVar()
    const invTexels = bedFrame.y.mul(2).toVar()
    const tex = (dx: number, dz: number) => bedMap.sample(bedBase.add(vec2(dx + 0.5, dz + 0.5)).mul(invTexels)).level(float(0)).r
    const c10 = tex(1, 0).toVar(), c01 = tex(0, 1).toVar()
    const h = float(0).toVar()
    If(bedFrac.x.add(bedFrac.y).lessThanEqual(1), () => {
      const c00 = tex(0, 0).toVar()
      h.assign(c00.add(bedFrac.x.mul(c10.sub(c00))).add(bedFrac.y.mul(c01.sub(c00))))
    }).Else(() => {
      const c11 = tex(1, 1).toVar()
      h.assign(c11.add(float(1).sub(bedFrac.x).mul(c01.sub(c11))).add(float(1).sub(bedFrac.y).mul(c10.sub(c11))))
    })
    return h.add(bedFrame.z)
  })(xz)

  // Identical vertex displacement to desktop 'sea'/'river'/'still' so buoyancy, clipmap stitching,
  // river seating, and alpine ice freezing stay bit-exact.
  if (hasRiverAttrs) {
    const grid = clipmapNodes()
    const spacingVec = new THREE.Vector4(3, 9, 0.5 / 3, 0)
    const spacingParams = uniform(spacingVec).onObjectUpdate(({ object }) => {
      const s = (object?.userData as { spacing?: number } | undefined)?.spacing ?? 3
      return spacingVec.set(s, s * 3, 0.5 / Math.max(s, 1e-5), 0)
    })
    material.positionNode = Fn(() => {
      const w = vec2(0).toVar()
      const cellStep = float(3).toVar()
      const c3 = float(9).toVar()
      const invCell2 = float(0.5 / 3).toVar()
      const baseY = float(0).toVar()
      const basePos = vec3(positionLocal).toVar()
      const lift = float(0).toVar()
      const lensVertex = float(0).toVar()
      If(uIsSea, () => {
        w.assign(grid.world)
        cellStep.assign(grid.fadeCell)
        c3.assign(grid.fadeCell.mul(3))
        invCell2.assign(float(0.5).div(grid.fadeCell.max(1e-5)))
        baseY.assign(level)
        basePos.assign(vec3(grid.local.x, 0, grid.local.y))
        useLensSeaVertex(w, grid.cell, (height) => {
          lift.assign(height.sub(level))
          lensVertex.assign(1)
        })
      }).Else(() => {
        w.assign(modelWorldMatrix.mul(vec4(positionGeometry, 1)).xz)
        cellStep.assign(spacingParams.x)
        c3.assign(spacingParams.y)
        invCell2.assign(spacingParams.z)
        baseY.assign(positionGeometry.y)
      })
      If(lensVertex.lessThan(0.5), () => {
        const bedHere = sampleBedHeight(w)
        const waterDepth = baseY.sub(bedHere).toVar()
        const shoal = shoalNode(waterDepth).toVar()
        If(shoal.greaterThan(0.0001), () => {
          const sum = float(0).toVar()
          If(anySwell.greaterThan(0.0001), () => {
            Loop(WAVE_COUNT, ({ i }) => {
              const u = waveArr.element(i).toVar()
              If(u.w.greaterThan(0.0001), () => {
                const len = waveMetaArr.element(i).z
                sum.addAssign(u.w.mul(hermite(len, c3, invCell2)).mul(sin(u.x.mul(w.x).add(u.y.mul(w.y)).add(u.z))))
              })
            })
          })
          const detailScale = mix(mix(float(0.4), float(0.7), vertSettle), float(1), waterModeU.x)
          const rippleScale = mix(vertSettle, float(1), waterModeU.x)
          const calmLift = select(vertChurn.lessThan(-0.5), float(0.08), float(1))
          const baseLift = sum.add(detailHeight(w, cellStep, undefined, c3, invCell2).mul(detailScale)).add(rippleField.rippleLift(w).mul(rippleScale)).mul(shoal).mul(calmLift).toVar()
          const surfLift = float(0).toVar()
          If(uIsSea.and(surfActive.greaterThan(0.5)), () => {
            const sShoal = smoothstep(0, 1, waterDepth.sub(surfWorld.z).mul(surfWorld.w)).toVar()
            If(sShoal.greaterThan(0.0001), () => {
              const invTile = surfWorld.y, tile = surfWorld.x
              Loop(MAX_SURF_BREAKS, ({ i }) => {
                const geom = surfGeomArr.element(i).toVar()
                const sPhase = surfPhaseArr.element(i).toVar()
                If(sPhase.z.greaterThan(0.0001), () => {
                  const sDir = surfDirArr.element(i).toVar()
                  const rawDx = w.x.sub(geom.x), rawDz = w.y.sub(geom.y)
                  const dx = rawDx.sub(floor(rawDx.mul(invTile).add(0.5)).mul(tile)).toVar()
                  const dz = rawDz.sub(floor(rawDz.mul(invTile).add(0.5)).mul(tile)).toVar()
                  const along = dx.mul(sDir.x).add(dz.mul(sDir.y)).toVar()
                  const across = dz.mul(sDir.x).sub(dx.mul(sDir.y)).toVar()
                  const r2 = along.mul(along).mul(geom.z).add(across.mul(across).mul(geom.w)).toVar()
                  If(r2.lessThan(1), () => {
                    const tM = float(1).sub(r2).toVar()
                    const mask = tM.mul(tM).mul(float(1).add(r2.mul(2)))
                    const theta = sDir.z.mul(along).add(sPhase.x).toVar()
                    const uEnv = float(0.5).add(float(0.5).mul(sin(sDir.z.mul(SURF_GROUP_K_RATIO).mul(along).add(sPhase.y))))
                    const sEnv = float(0.4).add(float(0.6).mul(uEnv.mul(uEnv)))
                    const wv = sin(theta).sub(sin(theta.mul(2).add(SURF_HARMONIC_ALPHA)).mul(SURF_HARMONIC_R))
                    const surfCellFade = float(1).sub(smoothstep(SURF_CELL_FADE_MIN, SURF_CELL_FADE_MAX, cellStep))
                    surfLift.addAssign(sPhase.z.mul(hermite(sDir.w, c3, invCell2)).mul(surfCellFade).mul(mask).mul(sEnv).mul(wv))
                  })
                })
              })
              surfLift.mulAssign(sShoal)
            })
          })
          lift.assign(baseLift.add(surfLift))
        })
        If(inlandIce.x.greaterThan(0.5).and(uIsSea.not()), () => {
          lift.mulAssign(smoothstep(0, ICE_WAVE_BLEND, inlandIce.y.sub(baseY)))
        })
      })
      return basePos.add(vec3(0, lift, 0))
    })()
  } else {
    // Lab-only 'still' mode on plain geometry without river vertex attributes.
    const spacingVec = new THREE.Vector4(3, 9, 0.5 / 3, 0)
    const spacingParams = uniform(spacingVec).onObjectUpdate(({ object }) => {
      const s = (object?.userData as { spacing?: number } | undefined)?.spacing ?? 3
      return spacingVec.set(s, s * 3, 0.5 / Math.max(s, 1e-5), 0)
    })
    const spacing = spacingParams.x.toVar()
    const s3 = spacingParams.y.toVar()
    const invS2 = spacingParams.z.toVar()
    const w = modelWorldMatrix.mul(vec4(positionGeometry, 1)).xz.toVar()
    const baseY = positionGeometry.y.add(level.mul(0)).toVar()
    const bedHere = sampleBedHeight(w)
    const shoal = shoalNode(baseY.sub(bedHere)).toVar()
    const lift = Fn(() => {
      const out = float(0).toVar()
      If(shoal.greaterThan(0.0001), () => {
        const sum = float(0).toVar()
        If(anySwell.greaterThan(0.0001), () => {
          Loop(WAVE_COUNT, ({ i }) => {
            const u = waveArr.element(i).toVar()
            If(u.w.greaterThan(0.0001), () => {
              const len = waveMetaArr.element(i).z
              sum.addAssign(u.w.mul(hermite(len, s3, invS2)).mul(sin(u.x.mul(w.x).add(u.y.mul(w.y)).add(u.z))))
            })
          })
        })
        out.assign(sum.add(detailHeight(w, spacing, undefined, s3, invS2).mul(0.7)).add(rippleField.rippleLift(w)).mul(shoal))
      })
      If(inlandIce.x.greaterThan(0.5), () => {
        out.mulAssign(smoothstep(0, ICE_WAVE_BLEND, inlandIce.y.sub(baseY)))
      })
      return out
    })()
    material.positionNode = positionLocal.add(vec3(spacingParams.w.mul(0), lift, 0))
  }

  const invShoreFade = uniform(1 / Math.max(1e-3, waterShoreFade.value)).setGroup(renderGroup).onRenderUpdate(() => 1 / Math.max(1e-3, waterShoreFade.value))
  const shoreWidth = uniform(waterShoreFoamWidth.value).setGroup(renderGroup).onRenderUpdate(() => waterShoreFoamWidth.value)
  const shoreFoam = uniform(waterShoreFoam.value).setGroup(renderGroup).onRenderUpdate(() => waterShoreFoam.value)
  const glitter = uniform(waterGlitter.value).setGroup(renderGroup).onRenderUpdate(() => waterGlitter.value)
  const rippleStrength = uniform(waterRipple.value).setGroup(renderGroup).onRenderUpdate(() => waterRipple.value)
  const underTirCos = uniform(Math.cos((waterUnderTirAngle.value * Math.PI) / 180)).setGroup(renderGroup).onRenderUpdate(() => Math.cos((waterUnderTirAngle.value * Math.PI) / 180))
  const innerCos = () => Math.cos((waterUnderTirAngle.value - waterUnderWindowSoftness.value) * Math.PI / 180)
  const invUnderWindowSpan = () => 1 / Math.max(1e-4, innerCos() - Math.cos((waterUnderTirAngle.value * Math.PI) / 180))
  const invUnderWindow = uniform(invUnderWindowSpan()).setGroup(renderGroup).onRenderUpdate(invUnderWindowSpan)
  const capParamsVec = new THREE.Vector4(0.68, 1 / 0.26, 0.55, 1 / 0.29)
  const capParams = uniform(capParamsVec).setGroup(renderGroup).onRenderUpdate(() => {
    const w = currentSeaDetailSnapshot().windStrength
    return capParamsVec.set(0.68 - w * 0.16, 1 / (0.26 + w * 0.08), 0.55 - w * 0.22, 1 / (0.29 + w * 0.08))
  })
  const underWindowOpacity = uniform(waterUnderWindowOpacity.value).setGroup(renderGroup).onRenderUpdate(() => waterUnderWindowOpacity.value)
  const sunDir = uniform(new THREE.Vector3(0.4, 0.5, 0.7).normalize()).setGroup(renderGroup)
  const sunLightCol = uniform(new THREE.Color(1, 1, 1)).setGroup(renderGroup)
  const computeSunPathParams = (dirY: number, col: THREE.Color, out: THREE.Vector4) => {
    const lt = Math.max(0, Math.min(1, (0.55 - dirY) / (0.55 - 0.06)))
    const ls = lt * lt * (3 - 2 * lt)
    const lowSunBoost = 1.0 + (2.4 - 1.0) * ls
    const alongExp = 28 + (9 - 28) * ls
    const at = Math.max(0, Math.min(1, dirY / 0.04))
    const sunAbove = at * at * (3 - 2 * at)
    const sunMax = Math.max(col.r, col.g, col.b, 1e-4)
    return out.set(lowSunBoost * sunAbove * 0.65, alongExp, sunMax, 1 / sunMax)
  }
  const sunPathParams = uniform(computeSunPathParams(sunDir.value.y, sunLightCol.value, new THREE.Vector4())).setGroup(renderGroup)
  const sunPathStrength = uniform(waterSunPath.value).setGroup(renderGroup).onRenderUpdate(() => waterSunPath.value)
  const sunLowShare = uniform(0).setGroup(renderGroup).onRenderUpdate(() => sssSunShare(sunDir.value.y))
  const scatter = uniform(waterScatter.value).setGroup(renderGroup).onRenderUpdate(() => waterScatter.value)
  const opticalOn = uniform(0).setGroup(renderGroup).onRenderUpdate(() => (waterOpticalLook.value > 0.5 ? 1 : 0))
  const bodyRatesValue = new THREE.Vector3(1, 1, 1)
  const bodyRates = uniform(bodyRatesValue).setGroup(renderGroup).onRenderUpdate(() => {
    const d = deepColour.value as THREE.Color
    absorbRates([d.r, d.g, d.b], bodyRatesScratch)
    return bodyRatesValue.set(bodyRatesScratch[0], bodyRatesScratch[1], bodyRatesScratch[2])
  })
  const negInvClarity1 = uniform(-CLARITY_TENTH / Math.max(1e-4, waterClarity.value))
    .setGroup(renderGroup)
    .onRenderUpdate(() => -CLARITY_TENTH / Math.max(1e-4, waterClarity.value))
  const lakeLook = alpineAscentLake ? alpineLakeLook : null
  const sierra = sierraBed ? sierraLakeLook : null
  const extinction = lakeLook ? negInvClarity1.mul((sierra ?? lakeLook).extinction) : negInvClarity1

  const longCount = CHOP.findIndex(([length]) => length < RIPPLE_LENGTH)
  const longEnd = longCount >= 0 ? longCount : CHOP.length
  const chopGeomArr = array(CHOP.slice(0, longEnd).map(([length, offset]) => vec4(length, (Math.PI * 2) / length, Math.cos(offset), Math.sin(offset)))).toConst() as N
  const chopParamArr = array(CHOP.slice(0, longEnd).map(([length, , steepness], i) => {
    const bend = Math.sqrt(CHOP[0][0] / length)
    return vec4(steepness, WARP[i][0] * bend, WARP[i][1] * bend, 0)
  })).toConst() as N
  const zeroVec2 = vec2(0, 0)

  // One sequential fragment Fn returning vec4(rgb, alpha) so intermediate wave, bed, foam,
  // reflection, and specular registers die immediately instead of spanning separate material hooks.
  const seaResult = Fn((_: unknown[], builder: N) => {
    const f16 = useShaderF16(builder)
    if (f16) enableF16(builder)

    // Keep read-only intermediates local so WGSL needs no private storage declarations for them.
    const toCam = cameraPosition.sub(p).toConst()
    const distSq = toCam.dot(toCam).toConst()
    const invDist = inverseSqrt(max(distSq, 1e-8)).toConst()
    const dist = distSq.mul(invDist).toConst()
    const viewDir = toCam.mul(invDist).toConst()

    const pDx = dFdx(p.xz), pDy = dFdy(p.xz)
    const footprintSq = max(pDx.dot(pDx), pDy.dot(pDy)).max(1e-8).toConst()
    const invFootprint = inverseSqrt(footprintSq).toConst()
    const footprint = footprintSq.mul(invFootprint).toConst()
    const fpGone = footprint.mul(FOOTPRINT_GONE).toConst()
    const invFpSpan = invFootprint.mul(1 / (FOOTPRINT_WHOLE - FOOTPRINT_GONE)).toConst()
    const resolved = (length: THREE.Node<'float'> | number): THREE.Node<'float'> =>
      hermite(typeof length === 'number' ? float(length) : length, fpGone, invFpSpan)

    // Single bilinear bed fetch (no 4-tap triangle split, no 8-tap curvature raymarch).
    const depth = vWaterSurfY.sub(bedAt(p.xz)).toConst()
    const shoalHere = shoalNode(depth).toConst()
    const grazingHere = bentGrazing(p, cameraPosition).toConst()

    const sx = float(0).toVar()
    const sz = float(0).toVar()
    const crest = float(0).toVar()
    const lost = float(0).toVar()
    const lakeRipple = sierra ? vec3(0).toVar() : null

    // Swells: all active components via compact Loop(WAVE_COUNT) with gentle far-field attenuation.
    If(anySwell.greaterThan(0.0001), () => {
      const shadeDistFade = invHermite(dist, 150, 1 / 750).toConst()
      const swellKeep = mix(float(1), float(0.22), smoothstep(80, 360, dist)).toConst()
      const aboveWater = float(frontFacing)
      Loop(WAVE_COUNT, ({ i }) => {
        const u = waveArr.element(i).toConst() as N
        const wMeta = waveMetaArr.element(i).toConst() as N
        if (f16) {
          const slot = swellSlotF16({
            px: p.x, pz: p.z, u, wMeta, sw: zeroVec2,
            shadeDistFade, fpGone, invFpSpan,
            swellKeep, breakOn: float(1), pushLo: float(0), pushMid: float(0), aboveWater,
          }) as N
          sx.addAssign(slot.x)
          sz.addAssign(slot.y)
          crest.addAssign(slot.z)
          lost.addAssign(slot.w)
        } else {
          If(wMeta.x.greaterThan(0.0001).or(u.w.greaterThan(0.0001)), () => {
            const a = u.w.add(wMeta.x.sub(u.w).mul(shadeDistFade)).toConst() as N
            const k = wMeta.y
            const t = wMeta.z.sub(fpGone).mul(invFpSpan).clamp(0, 1).toConst() as N
            const w = t.mul(t).mul(float(3).sub(t.mul(2)))
            const wk = w.mul(swellKeep).toConst() as N
            const ak = a.mul(k).toConst() as N
            lost.addAssign(ak.mul(ak).mul(0.5).mul(float(1).sub(wk.mul(wk))))
            const arg = u.x.mul(p.x).add(u.y.mul(p.z)).add(u.z).toConst() as N
            If(wk.greaterThan(0.0001), () => {
              const c = cos(arg).mul(a).mul(wk).toConst() as N
              sx.addAssign(c.mul(u.x))
              sz.addAssign(c.mul(u.y))
            })
            If(aboveWater.greaterThan(0.5).and(u.w.greaterThan(0.0001)), () => {
              crest.addAssign(sin(arg).mul(u.w).mul(wk))
            })
          })
        }
      })
      const calmSwell = select(churn.lessThan(-0.5), float(0.08), float(1))
      sx.mulAssign(shoalHere.mul(calmSwell))
      sz.mulAssign(shoalHere.mul(calmSwell))
      crest.mulAssign(calmSwell)
    })

    // One shared 3D Simplex noise evaluated only when still/sea chop is resolved or shoreline/whitecap foam needs it.
    const needStill = uIsRiver.not().or(settle.greaterThan(0.001)).toConst()
    const detailShare: THREE.Node<'float'> = mix(float(1), settle, waterModeU.y).toConst()
    const sharedNoise = float(0).toVar()
    const hasChop = resolved(CHOP[0][0]).greaterThan(0.001).toConst()
    const nearShore = frontFacing.and(depth.lessThan(3.6)).and(depth.greaterThan(-0.25))
    const windCap = hermite(seaWindStrength, 0.22, 1 / 0.66).toConst()
    const crestN = crest.mul(invAmpTotal).mul(shoalHere).toConst()
    const capCrest = hermite(crestN, capParams.x, capParams.y).toConst()
    const mayCap = frontFacing.and(uIsSea).and(windCap.mul(capCrest).greaterThan(0.001))
    If(needStill.and(hasChop.or(nearShore).or(mayCap)), () => {
      sharedNoise.assign(waterNoise3DFn(vec3(p.x.mul(0.18).add(seaSeedOffset.x), p.z.mul(0.18).add(seaSeedOffset.y), seaNoiseTime.mul(0.32))))
    })

    // Long wind chop CHOP[0..3] with cheap trigonometric gust envelope; fine ripples folded into Toksvig variance.
    If(detailOn.greaterThan(0.5).and(needStill), () => {
      const windX: THREE.Node<'float'> = seaWindDir.x
      const windZ: THREE.Node<'float'> = seaWindDir.y
      const along = p.x.mul(windX).add(p.z.mul(windZ)).toConst()
      const across = p.z.mul(windX).sub(p.x.mul(windZ)).toConst()
      const gustTime: THREE.Node<'float'> = seaNoiseTime
      const gust: THREE.Node<'float'> = sin(along.mul(0.024).add(across.mul(0.008)).sub(gustTime.mul(0.14)))
        .add(sin(along.mul(0.039).sub(across.mul(0.015)).sub(gustTime.mul(0.18))))
        .mul(0.25).add(0.5)
      const patch: THREE.Node<'float'> = mix(float(0.5), gust, patchiness).toConst()
      const calmChop: THREE.Node<'float'> = select(churn.lessThan(-0.5), float(0.14), float(1))
      const chopStrength: THREE.Node<'float'> = chop
      const chopShare = chopStrength.mul(uStillScale).mul(calmChop).mul(float(0.35).add(patch.mul(0.65))).toConst()
      const rippleShare = chopStrength.mul(uStillScale).mul(calmChop).mul(rippleStrength).mul(float(0.18).add(patch.mul(0.82))).toConst()
      const fineVariance: THREE.Node<'float'> = rippleShare.mul(rippleShare).mul(chopLostBase.y).mul(detailShare)
      lost.addAssign(fineVariance)
      If(hasChop, () => {
        const cAlong = float(0).toVar(), cAcross = float(0).toVar()
        // Each harmonic may resolve up to 36% of the original fine-wave variance.
        const rippleAmplitude = lakeRipple ? fineVariance.mul(0.72).sqrt().toConst() : null
        const chopKeep = mix(float(1), float(0.25), smoothstep(70, 320, dist)).toConst()
        const facet = mix(float(1), mix(float(0.45), float(1), glitter), hermite(dist, 30, 1 / 120)).toConst()
        Loop(longEnd, ({ i }) => {
          const cg: THREE.Node<'vec4'> = chopGeomArr.element(i)
          const cp: THREE.Node<'vec4'> = chopParamArr.element(i)
          const phase: THREE.Node<'float'> = (chopPhase0 as N).element(i)
          const weight: THREE.Node<'float'> = (chopWeight0 as N).element(i)
          const slope: THREE.Node<'float'> = chopShare.mul(cp.x).mul(weight)
          const keep: THREE.Node<'float'> = resolved(cg.x).mul(facet).mul(chopKeep)
          const warp = sharedNoise.mul(cp.y)
          const slot = callChopSlot(along, across, cg.y, cg.z, cg.w, phase, slope, keep, warp)
          const r = lakeRipple ? slot.toConst() : slot
          cAlong.addAssign(r.x); cAcross.addAssign(r.y); lost.addAssign(r.z.mul(detailShare))
          if (lakeRipple && rippleAmplitude && sierra) {
            // Reuse the two shortest resolved chop phases. cos(2a) = 2 cos(a)^2 - 1:
            // two crossed, wind-driven ripples with no extra wave or noise evaluation.
            If(frontFacing.and(i.greaterThanEqual(longEnd - 2)), () => {
              const resolvedSlope = slope.mul(keep).toConst()
              const shortFootprint: THREE.Node<'float'> = sierra.rippleFootprint(cg.x.mul(0.5), invFootprint)
              const shortKeep = shortFootprint.mul(keep)
                .mul(sharedNoise.mul(0.22).add(0.76).clamp(0.5, 1)).toConst()
              If(resolvedSlope.greaterThan(0.001).and(shortKeep.greaterThan(0.001)), () => {
                const direction = vec2(cg.z, cg.w).toConst()
                const phaseCos = dot(r.xy, direction).div(resolvedSlope).clamp(-1, 1).toConst()
                const amplitude = rippleAmplitude.mul(shortKeep).toConst()
                const harmonic = phaseCos.mul(phaseCos).mul(2).sub(1)
                lakeRipple.addAssign(vec3(direction.mul(harmonic.mul(amplitude)), amplitude.mul(amplitude).mul(0.5)))
              })
            })
          }
        })
        sx.addAssign(cAlong.mul(seaWindDir.x).sub(cAcross.mul(seaWindDir.y)).mul(detailShare))
        sz.addAssign(cAlong.mul(seaWindDir.y).add(cAcross.mul(seaWindDir.x)).mul(detailShare))
      }).Else(() => {
        lost.addAssign(chopShare.mul(chopShare).mul(chopLostBase.x).mul(detailShare))
      })
    })

    // Flowing river ripples (skipped on sea/still pixels).
    If(uIsRiver, () => {
      const nearR = invHermite(dist, 60, 1 / 440).toConst()
      const active = float(1).sub(settle).mul(nearR).toConst()
      const rxR = float(0).toVar(), rzR = float(0).toVar()
      If(active.greaterThan(0.001), () => {
        const along = riverUv.y.sub(time.mul(flowSpeed)).toConst()
        const q = vec3(riverUv.x.mul(0.6), along.mul(0.35), time.mul(0.6)).toConst()
        rxR.assign(waterNoise3DFn(q))
        rzR.assign(waterNoise3DFn(q.add(vec3(17.3, 5.1, 0))))
      })
      const rippleGain = float(0.18).add(steep.mul(0.6)).mul(float(1).sub(settle)).toConst()
      const sMag = rippleGain.mul(nearR).toConst()
      const wKeep = resolved(2.5).toConst()
      sx.addAssign(rxR.mul(sMag).mul(wKeep))
      sz.addAssign(rzR.mul(sMag).mul(wKeep))
      lost.addAssign(sMag.mul(sMag).mul(0.5).mul(float(1).sub(wKeep.mul(wKeep))))
    })

    // Vehicle wakes and splashes (only on sea, still lakes, and settled river mouths).
    const ripple = rippleField.rippleSlope(p.xz)
    sx.addAssign(ripple.x.mul(detailShare))
    sz.addAssign(ripple.y.mul(detailShare))

    const slopeSq = sx.mul(sx).add(sz.mul(sz)).toConst()
    const upNormal = vec3(sx.negate(), 1, sz.negate()).mul(inverseSqrt(slopeSq.add(1))).toConst()

    const out = vec4(0, 0, 0, 0).toVar()
    // Anchor per-pixel medium once at top-level before branching on the face so both arms
    // share one lookup and submerged cameras skip/hide distant front-facing wave tops (#702).
    const inWaterSurface = mediumHere(cameraInWaterNode, 1).toConst()
    If(frontFacing, () => {
      const inAirSurface = float(1).sub(inWaterSurface).toConst()
      If(inAirSurface.greaterThan(0.001), () => {
        // Shoreline foam, shallow lapping waves, wind whitecaps, and river rapids foam.
        const breakup = sharedNoise.mul(0.5).add(0.5).toConst()
      const lap = sin(seaFoamPhase.x.add(breakup.mul(8))).toConst()
      // The shore fade on metres of water along the sight line, as on desktop (surface.ts, #731).
      const shoreDepth = depth.add(lap.mul(0.03).mul(hermite(depth, 0, 1 / 0.12)))
      const rawShoreClear = hermite(sightPath(shoreDepth, grazingHere), 0, invShoreFade)
      const shoreClear = mix(rawShoreClear, mix(float(1), rawShoreClear, settle), waterModeU.y).toConst()

      const foam = float(0).toVar()
      If(needStill.and(depth.greaterThan(0)).and(depth.lessThan(3.5)), () => {
        const bandWidth = max(shoreWidth.mul(0.28), float(0.18))
        const bandPos = depth.add(lap.mul(0.12)).sub(bandWidth.mul(0.45)).abs()
        const shoreBand = float(1).sub(smoothstep(0, bandWidth, bandPos))
        const broken = smoothstep(0.32, 0.78, breakup)
        foam.assign(shoreBand.mul(shoreBand).mul(broken).mul(shoreFoam).mul(mix(float(0.8), float(1), waterModeU.x)))
        If(uIsSea.and(depth.lessThan(2.6)).and(breakup.greaterThan(0.35)), () => {
          const lines = smoothstep(0.76, 0.98, sin(depth.add(breakup.mul(1.2)).mul(1.7).add(seaFoamPhase.y)))
          const roll = lines.mul(invHermite(depth, 0.5, 1 / 2.1)).mul(hermite(depth, 0.12, 1 / 0.35)).mul(hermite(breakup, 0.35, 2.5)).mul(float(0.35).add(seaWindStrength.mul(0.45)))
          // Sierra V4's shallow roll obeys the same shore foam control as its shore band.
          foam.assign(max(foam, glacialGravel ? roll.mul(mix(float(1), shoreFoam, glacialGravel)) : roll))
        })
        foam.mulAssign(detailShare)
      })
      If(mayCap, () => {
        const roughCap = hermite(ampTotal.mul(2), 0.45, 1 / 1.55).mul(windCap)
        const capBreakup = hermite(breakup, capParams.z, capParams.w)
        foam.assign(max(foam, capCrest.mul(max(roughCap, hermite(slopeSq.sqrt(), 0.11, 1 / 0.11).mul(windCap))).mul(capBreakup).mul(visual.min(1.2))))
      })

      const path = sightPath(depth, grazingHere).toConst()
      const riverFade = float(1).toVar()
      If(uIsRiver, () => {
        If(settle.lessThan(0.998).and(depth.greaterThan(0.05)), () => {
          const froude = flowSpeed.mul(inverseSqrt(depth.mul(9.81)))
          const breaking = max(
            max(max(churn, float(0)), hermite(steep, 0.3, 1.25).mul(0.85)),
            hermite(froude, 2, 0.5).mul(hermite(depth, 0.15, 1 / 0.45)).mul(0.3),
          )
          const brk = breaking.mul(float(1).sub(settle)).toConst()
          If(brk.greaterThan(0.002), () => {
            const along = riverUv.y.sub(time.mul(flowSpeed)).toConst()
            const r1 = float(1).sub(abs(waterNoise3DFn(vec3(riverUv.x.mul(1.2), along.mul(0.08), time.mul(0.18))))).toConst()
            const r1sq = r1.mul(r1).toConst()
            const r2 = float(1).sub(abs(waterNoise3DFn(vec3(riverUv.x.mul(3.3), along.mul(0.2).sub(time.mul(0.3)), time.mul(0.3).add(9))))).toConst()
            const r2sq = r2.mul(r2).toConst()
            const lace = max(r1sq.mul(r1sq), r2sq.mul(r2sq).mul(0.85)).toConst()
            const laceLo = float(0.62).sub(brk.mul(0.5)).toConst()
            If(lace.greaterThan(laceLo), () => {
              const dFade = select(depth.lessThan(0.3), hermite(depth, 0.05, 4), float(1))
              foam.assign(max(foam, smoothstep(laceLo, float(0.85).sub(brk.mul(0.35)), lace).mul(brk.min(1)).mul(dFade)))
            })
          })
        })
        riverFade.assign(
          mix(hermite(path, 0.02, 1 / 0.33), float(1), settle)
            .mul(hermite(edge, 0, 1 / riverSkirt))
            .mul(thin),
        )
      })

      // On Sierra V4, the combined amount is a coverage fraction for the optical terms.
      if (glacialGravel) {
        If(glacialGravel.greaterThan(0.5), () => { foam.assign(foam.clamp(0, 1).mul(sierraLakeLook.foamKeep)) })
      }

      // Water body lagoon-to-deep palette.
      let aboveCol: N
      if (f16) {
        aboveCol = (waterBodyLiftedF16({
          path, opticalOn,
          shallowCol: shallowColour, deepCol: deepColour, bodyRates,
          crestN, visual, scatter, foam,
        }) as N).toConst()
      } else {
        const grade = hermite(path, 1.5, 1 / 7.5).mul(LAGOON_BAND).add(hermite(path, 9, 1 / 21).mul(1 - LAGOON_BAND))
        const body = mix(shallowColour, deepColour, grade)
        const lifted = mix(body, shallowColour.mul(1.15), hermite(crestN, 0.2, 1.25).mul(0.25).mul(visual.min(1.5))).mul(scatter)
        aboveCol = mix(lifted, color(FOAM), foam.mul(0.9)).toConst()
      }

      // Toksvig roughness AA + gentle distance sheen floor.
      const baseR = float(0.05).add(foam.mul(0.6)).add(smoothstep(80, 900, dist).mul(0.04)).clamp(0.04, 1).toConst()
      const filtered = filteredRoughness(baseR, lost)
      const lakeGust = sierra ? sierra.gustAt(p.xz).toVar() : float(0)
      // The Sierra lake's roughness stays within what its ripples have, by the gust bands (alpineLakeLook, #762).
      const rough = (glacialGravel ? select(glacialGravel.greaterThan(0.5), filtered.min(sierraLakeLook.roughnessCeiling(lakeGust)), filtered) : filtered).toConst()
      // The resolved share now turns the reflection ray and no longer belongs in its roughness.
      const reflectionRough = lakeRipple ? filteredRoughness(baseR, lost.sub(lakeRipple.z).max(0)).toConst() : rough

      // Sky reflection + hemisphere irradiance from the prefiltered SkyEnvironmentMap cubemap.
      const NdotV = max(upNormal.dot(viewDir), float(0.002)).toConst()
      const lakeSlope = lakeRipple ? vec2(
        lakeRipple.x.mul(seaWindDir.x).sub(lakeRipple.y.mul(seaWindDir.y)),
        lakeRipple.x.mul(seaWindDir.y).add(lakeRipple.y.mul(seaWindDir.x)),
      ) : zeroVec2
      const lakeNormal = sierra ? sierra.reflectionNormal(upNormal, depth, lakeGust, lakeSlope) : upNormal
      const rawReflect = reflect(viewDir.negate(), lakeNormal)
      const reflectDir = vec3(rawReflect.x, max(rawReflect.y, float(0.02)), rawReflect.z).toConst()
      const mip = envMaxLodU.mul(reflectionRough).mul(float(2).sub(reflectionRough)).toConst()
      const envSpec = vec3(0).toVar()
      const ambientSky = vec3(0).toVar()
      If(envReadyU.greaterThan(0.5), () => {
        envSpec.assign(envCubeNode.sample(reflectDir).level(mip).rgb.mul(envIntensityU))
        ambientSky.assign(envCubeNode.sample(upNormal).level(envMaxLodU).rgb.mul(envIntensityU.mul(0.85).add(0.45)))
      }).Else(() => {
        const day = liquidDaylightNode
        envSpec.assign(mix(deepColour.mul(1.4), vec3(0.45, 0.62, 0.85), reflectDir.y.mul(2).add(0.2).clamp(0, 1)).mul(envIntensityU).mul(day))
        ambientSky.assign(vec3(0.28, 0.34, 0.42).mul(day))
      })

      if (sierra && glacialGravel) {
        const land = sierra.landscape(p, rawReflect, xz => {
          const packed = bedMap.sample(xz.mul(bedFrame.x).add(bedFrame.y.add(0.5))).level(float(0)).rg
          return packed.add(vec2(bedFrame.z, 0))
        }, sunDir, sunLightCol, true, glacialGravel, grazingHere.sub(viewDir.y), reflectDir.y)
        envSpec.assign(envSpec.mul(land.w).add(land.rgb.mul(envIntensityU)))
      }
      // Roughness-attenuated Schlick Fresnel (dielectric f0 = 0.04, keeps foam matte).
      const f1 = float(1).sub(NdotV).toConst()
      const f2 = f1.mul(f1).toConst()
      const f90 = max(float(1).sub(reflectionRough), float(0.04))
      const fresnel = (sierra
        ? sierra.fresnel(lakeNormal.dot(viewDir), depth, f90)
        : float(0.04).add(f90.sub(0.04).mul(f2.mul(f2).mul(f1)))).toConst()

      // Direct sun diffuse + analytic GGX specular + sun-path shimmer + low-sun crest SSS.
      const NdotL = max(upNormal.dot(sunDir), float(0))
      const lakeBody = sierra ? sierra.body(aboveCol, depth, foam) : aboveCol
      const bodyWithGravel = sierra && glacialGravel ? sierra.gravel(lakeBody, p.xz, depth, path, viewDir, dist, foam, glacialGravel)
        : lakeLook ? lakeLook.gravel(lakeBody, p.xz, depth, path, viewDir, dist, foam) : aboveCol
      const diffuse = bodyWithGravel.mul(sunLightCol.mul(NdotL.mul(1 / Math.PI)).add(ambientSky)).mul(float(1).sub(fresnel))
      const dayAt = smoothstep(0, 0.08, sunDir.y)
      // Add only resolved fine slopes to the existing swell normal. As with the cube
      // reflection, that variance now lives in the normal instead of the GGX roughness.
      const resolvedGlint = glacialGravel && lakeRipple
        ? glacialGravel.greaterThan(0.5).and(lakeRipple.z.greaterThan(0)) : null
      const glintNormal: THREE.Node<'vec3'> = resolvedGlint
        ? select(resolvedGlint, upNormal.sub(vec3(lakeSlope.x, 0, lakeSlope.y).mul(upNormal.y)).normalize(), upNormal)
        : upNormal
      const glintRoughness: THREE.Node<'float'> = resolvedGlint ? select(resolvedGlint, reflectionRough, rough) : rough
      let sunSpec: N
      if (f16) {
        const sunInputs = {
          upNormal, viewDir, sunDir, sunLightCol, shallowCol: shallowColour,
          px: p.x, pz: p.z, tNow: time,
          rough: glintRoughness, foam, crestN,
          sunPathStrength, glitter, sunPathParams,
          sunLowShare, opticalOn, dayAt,
        }
        sunSpec = resolvedGlint ? mobileSierraSunF16({ ...sunInputs, glintNormal }) : mobileSeaSunF16(sunInputs)
      } else {
        const sp = vec3(0).toVar()
        If(sunDir.y.greaterThan(0.001), () => {
          const H = sunDir.add(viewDir).add(vec3(0, 1e-4, 0)).normalize().toConst()
          const specDotL = resolvedGlint ? max(glintNormal.dot(sunDir), float(0)).toConst() : NdotL
          const specDotV = resolvedGlint ? max(glintNormal.dot(viewDir), float(0.002)).toConst() : NdotV
          const NdotH = max(glintNormal.dot(H), float(0)).toConst()
          const foamMask = float(1).sub(foam.mul(0.85)).max(0)
          If(specDotL.greaterThan(0.001).and(NdotH.greaterThan(0.001)), () => {
            const a = glintRoughness.clamp(0.05, 1).mul(glintRoughness.clamp(0.05, 1))
            const a2 = a.mul(a).toConst()
            const dTerm = NdotH.mul(NdotH).mul(a2.sub(1)).add(1)
            const D = a2.div(max(dTerm.mul(dTerm).mul(Math.PI), float(1e-7)))
            const v1 = specDotL.mul(specDotV.mul(specDotV).mul(float(1).sub(a2)).add(a2).sqrt())
            const v2 = specDotV.mul(specDotL.mul(specDotL).mul(float(1).sub(a2)).add(a2).sqrt())
            const Vis = float(0.5).div(max(v1.add(v2), float(1e-6)))
            const fv = float(1).sub(max(viewDir.dot(H), float(0))).toConst()
            const fv2 = fv.mul(fv).toConst()
            const F = float(0.04).add(fv2.mul(fv2).mul(fv).mul(0.96))
            sp.addAssign(sunLightCol.mul(D.mul(Vis).mul(F).mul(specDotL).min(8).mul(foamMask)))
          })
        })
        sunSpec = sp
      }

        const glint = sierra ? sunSpec.mul(sierra.glint(depth, lakeGust)) : lakeLook ? sunSpec.mul(lakeLook.glint) : sunSpec
        const rgb = diffuse.add(envSpec.mul(fresnel)).add(glint)
        const foamOp = foam.mul(0.9).toConst()
        const opticalGrazing = lakeLook ? lakeLook.grazing(grazingHere, upNormal, viewDir) : grazingHere
        const waterOp = callWaterOpacity(float(0), foamOp, path, extinction, opticalGrazing)
        const alpha = max(waterOp.mul(shoreClear), foamOp).mul(riverFade).mul(inAirSurface)
        out.assign(vec4(rgb, alpha))
      })
    }).Else(() => {
      // Underwater underside: Snell's window + total internal reflection.
      // On the underside only: add compact non-orthogonal
      // capillary wave slope perturbation (~0.54-1.24 m) so overhead Snell's-window ripple patches
      // stay crisp without paying for CHOP[4..7] or extra 3D noise above water (#445).
      const underFade = invHermite(dist, 12, 1 / 32).mul(resolved(0.85)).mul(detailOn).toConst()
      const underNormal = vec3(upNormal).toVar()
      If(underFade.greaterThan(0.001), () => {
        const t1 = seaNoiseTime.mul(2.15), t2 = seaNoiseTime.mul(3.05)
        const phase = vec3(4.9, -2.4, 6.8).mul(p.x).add(vec3(1.3, 7.6, -9.4).mul(p.z))
          .add(vec3(t1.negate(), t2, t2.mul(-1.25)))
        const ripple = cos(phase).mul(vec3(0.095, 0.08, 0.055)).toConst()
        const usx = sx.add(ripple.x.mul(0.96).sub(ripple.y.mul(0.30)).add(ripple.z.mul(0.58)).mul(underFade)).toConst()
        const usz = sz.add(ripple.x.mul(0.26).add(ripple.y.mul(0.95)).sub(ripple.z.mul(0.81)).mul(underFade)).toConst()
        underNormal.assign(vec3(usx.negate(), 1, usz.negate()).mul(inverseSqrt(usx.mul(usx).add(usz.mul(usz)).add(1))))
      })
      if (f16) {
        const under = (waterUndersideF16({
          toCam, invDist, upNormal: underNormal, underTirCos, invUnderWindow,
          shallowCol: shallowColour, deepCol: deepColour, dayLight: liquidDaylightNode,
        }) as N).toConst()
        const alpha = mix(float(1), underWindowOpacity, under.w).mul(inWaterSurface)
        out.assign(vec4(under.rgb, alpha))
      } else {
        const lookUp = viewDir.negate().toConst()
        const cosUp = lookUp.dot(underNormal).toConst()
        const win = hermite(cosUp, underTirCos, invUnderWindow).toConst()
        const edgeGlow = hermite(cosUp, underTirCos.sub(0.2), 1 / 0.22).mul(float(1).sub(win))
        const skyBelow = mix(color(0x9fdcf2), color(0xffffff), hermite(cosUp, 0.68, 1 / 0.32)).mul(1.15)
        const mirror = mix(shallowColour.mul(0.55), deepColour.mul(0.9), hermite(lookUp.y.negate(), -0.2, 1.25))
        const belowCol = mix(mirror.add(shallowColour.mul(edgeGlow.mul(0.75))), skyBelow, win).mul(liquidDaylightNode) as N
        const alpha = mix(float(1), underWindowOpacity, win).mul(inWaterSurface) as N
        out.assign(vec4(belowCol, alpha))
      }
    })
    return out
  })().toVar('mobileSeaResult')

  material.colorNode = seaResult.rgb
  material.opacityNode = seaResult.a

  // Preserve waterlineProbe and dry cockpit cutout identically to desktop.
  const atCut = positionView.z.negate().lessThan(cameraNear.mul(1.02))
  const probeCut = waterlineProbe.equal(2).and(atCut)
  type OutputSetup = (this: unknown, builder: unknown, output: THREE.Node) => THREE.Node
  const matOut = material as unknown as { setupOutput: OutputSetup }
  const prevOutput = matOut.setupOutput ?? Object.getPrototypeOf(material).setupOutput
  matOut.setupOutput = function probeOutput(builder, output) {
    const out = prevOutput.call(this, builder, output)
    return cutCockpit(select(probeCut, vec4(0, 2.2, 0, 1), out), positionWorld)
  }

  let wasEmptyField = false
  const DEFAULT_WAVELENGTH = (Math.PI * 2) / 1e-4
  let lastSunX = NaN, lastSunY = NaN, lastSunZ = NaN
  let lastSunR = NaN, lastSunG = NaN, lastSunB = NaN
  const cachedKx = new Float64Array(WAVE_COUNT).fill(NaN)
  const cachedKz = new Float64Array(WAVE_COUNT).fill(NaN)
  const cachedK = new Float64Array(WAVE_COUNT)
  const cachedLen = new Float64Array(WAVE_COUNT).fill(DEFAULT_WAVELENGTH)

  return {
    material,
    ...(sierraBed ? { setSierraCanopy: sierraBed.setCanopy } : {}),
    setColours(shallow: number, deep: number) {
      shallowColour.value.setHex(shallow)
      deepColour.value.setHex(deep)
    },
    setBed(bed: WaterBed) {
      if (sierraBed) sierraBed.setBed(bed)
      else bedMap.value = bed.texture
      const w = bed.texture.image.width
      bedFrame.value.set(1 / bed.size, 0.5 / w, bed.reference, w)
    },
    setIceLine(line: number) {
      inlandIce.value.set(Number.isFinite(line) ? 1 : 0, Number.isFinite(line) ? line : 0)
    },
    setEnvironment(tex: THREE.Texture | null) {
      envIntensityU.value = waterReflection.value
      material.envMap = tex
      if (tex && (tex as THREE.CubeTexture).isCubeTexture) {
        envCubeNode.value = tex as THREE.CubeTexture
        envReadyU.value = 1
        const mips = (tex as { mipmaps?: unknown[] }).mipmaps
        envMaxLodU.value = mips && mips.length > 1 ? mips.length - 1 : 3
      } else {
        envCubeNode.value = fallbackEnvCube
        envReadyU.value = 0
        envMaxLodU.value = 3
      }
    },
    setSun(dir: THREE.Vector3, lightColor: THREE.Color) {
      if (
        dir.x === lastSunX && dir.y === lastSunY && dir.z === lastSunZ
        && lightColor.r === lastSunR && lightColor.g === lastSunG && lightColor.b === lastSunB
      ) return
      lastSunX = dir.x; lastSunY = dir.y; lastSunZ = dir.z
      lastSunR = lightColor.r; lastSunG = lightColor.g; lastSunB = lightColor.b
      sunDir.value.copy(dir).normalize()
      sunLightCol.value.copy(lightColor)
      computeSunPathParams(sunDir.value.y, sunLightCol.value, sunPathParams.value)
    },
    setWaveSource(next: WaveSource | null) { source = next; wasEmptyField = false },
    update(l: number) {
      level.value = l
      const field = source?.() ?? null
      if (!field) {
        if (wasEmptyField) return
        wasEmptyField = true
        surfActive.value = 0
        for (let i = 0; i < WAVE_COUNT; i++) {
          waveVecs[i].set(0, 0, 0, 0)
          waveMetaVecs[i].set(0, 0, DEFAULT_WAVELENGTH, 0)
          cachedKx[i] = 0; cachedKz[i] = 0; cachedK[i] = 0; cachedLen[i] = DEFAULT_WAVELENGTH
        }
        anySwell.value = 0
        ampTotal.value = 0
        invAmpTotal.value = 1000
        shoalDepth.value = 1
        invShoalDepth.value = 1
        shoalFloor.value = 0
        invShoalLip.value = 1000
        return
      }
      wasEmptyField = false
      let total = 0
      let shadeTotal = 0
      const comps = field.components
      for (let i = 0; i < WAVE_COUNT; i++) {
        const c = comps[i]
        if (c) {
          const kx = c.kx, kz = c.kz
          const geo = c.active !== false ? c.amplitude : 0
          let k: number, wLen: number
          if (kx === cachedKx[i] && kz === cachedKz[i]) {
            k = cachedK[i]; wLen = cachedLen[i]
          } else {
            const kSq = kx * kx + kz * kz
            k = kSq > 0 ? Math.sqrt(kSq) : 0
            wLen = k > 1e-4 ? (Math.PI * 2) / k : DEFAULT_WAVELENGTH
            cachedKx[i] = kx; cachedKz[i] = kz; cachedK[i] = k; cachedLen[i] = wLen
          }
          waveVecs[i].set(kx, kz, c.phase, geo)
          waveMetaVecs[i].set(c.amplitude, k, wLen, 0)
          total += geo
          shadeTotal += c.amplitude
        } else {
          waveVecs[i].set(0, 0, 0, 0)
          waveMetaVecs[i].set(0, 0, DEFAULT_WAVELENGTH, 0)
          cachedKx[i] = 0; cachedKz[i] = 0; cachedK[i] = 0; cachedLen[i] = DEFAULT_WAVELENGTH
        }
      }
      anySwell.value = total + shadeTotal
      ampTotal.value = total
      invAmpTotal.value = 1 / Math.max(total, 0.001)
      const sDepth = Math.max(1e-3, field.shoalDepth)
      shoalDepth.value = sDepth
      invShoalDepth.value = 1 / sDepth
      shoalFloor.value = field.shoalFloor ?? 0
      invShoalLip.value = 1 / Math.max(1e-3, field.shoalLip ?? 1e-3)
      if (mode === 'sea') {
        surfActive.value = packSurfUniformFrame(waterTime(), worldGravity.value, waterSeaFrozen.value, false, surfGeomVecs, surfDirVecs, surfPhaseVecs, surfWorld.value, waveScale())
      } else {
        surfActive.value = 0
      }
    },
  }
}
