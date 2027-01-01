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
  positionWorld, reflect, select, sin, smoothstep, step, texture, time, uniform, uniformArray, uv, vec2, vec3, vec4,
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
  patchiness, seaFoamPhase, seaNoiseTime, seaSeedOffset, seaWindDir, visual,
} from './seaDetail'
import {
  waterChop, waterClarity, waterGlitter, waterReflection, waterRipple, waterScatter, waterSeaFrozen,
  waterShoreFade, waterShoreFoam, waterShoreFoamWidth, waterSunPath, waterUnderTirAngle, waterUnderWindowOpacity, waterUnderWindowSoftness,
} from './params'
import { clipmapNodes } from './clipmap'
import { bentGrazing } from '../curve'
import { NO_BED, type WaterBed } from './bed'
import { aerationLight, riverFlow, RIVER_MARGIN } from './riverFlow'
import { cameraInWaterNode, liquidDaylightNode } from './daylight'
import { waterSurfaceMaterials } from './underwater'
import { mediumHere, undersideVisibility, useLensSeaVertex, waterlineProbe } from './drawnSurface'
import { useInlandVertex } from './inlandLens'
import { CLARITY_TENTH, SSS_CREST, SSS_GAIN, SSS_NORMAL_BEND, absorbRates, sssSunShare } from './opticalLook'
import { waterOpticalLook } from '../../../shared/previewParams'
import { cutCockpit } from './vehicleCutout'
import { songLight } from '../creatures/seaFauna/songRings'
import { ICE_WAVE_BLEND } from '../terrain/alpineIce'
import { enableF16, nineDigits, useShaderF16 } from '../../core/shaderF16'
import type { WaterMode, WaterSurface, WaveSource } from './surface'
import { calmLakeOptics, clearLakeOptics } from './calmOptics'
import {
  MOBILE_CAPILLARY_MAX_FOOTPRINT, MOBILE_CAPILLARY_OCTAVES, capillarySlope, mobileOceanSlope, waterCapillary,
} from './capillary'
import { createCanopyBed } from './canopyBed'
import { undersideLighting, undersideRippleSlope, undersideShade } from './underside'
import { caveMinimumRadiance, caveSkyAccess } from '../terrain/caves/skyAccessNodes'
import { CAVE_MIN_EDGE } from '../terrain/caves/skyAccessParams'
import { flashSwitches } from '../../core/flashSwitches'
import {
  LEAN_AA_MAX, LEAN_MOBILE_WIND_ANISO, LEAN_SOLAR_VARIANCE, LEAN_SPEC_CAP, LEAN_SUN_WGSL_BODY,
  LEAN_UNRES_FAR, LEAN_UNRES_NEAR, LEAN_WAVE_COV_SCALE,
  leanMobilePack, leanMobileReflectFresnel, leanSunSpecular, leanWaveCovariance,
  slopeAaCovariance,
} from './leanGlitter'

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

function createMobileSeaSunF16(fineGlint: boolean, leanOn: boolean) {
  // Specialize only the Sierra graph so the shared ocean/river shader keeps its compact signature.
  // Select LEAN vs legacy GGX+sunPath at build time from the once-at-start `?waterLean=0` switch
  // so mobile WGSL stays strictly <= 50 KB without carrying dead specular code.
  if (leanOn) {
    // Pack per-pixel scalars into vec4s: a=(fm,cn,lo,ds), b=(sssK,spGain,glFloor,dist), sd=(dx,dy).
    return wgslFn(`fn ${fineGlint ? 'mobileSierraSunF16' : 'mobileSeaSunF16'}(u:vec3<f32>,v:vec3<f32>,l:vec3<f32>,sc:vec3<f32>,sh:vec3<f32>,a:vec4<f32>,b:vec4<f32>,wd:vec2<f32>,sd:vec4<f32>${fineGlint ? ',gn:vec3<f32>,rc:vec2<f32>' : ''})->vec3<f32>{
if(l.y<=.001){return vec3<f32>(0.);}
let f=max(1.h-f16(a.x)*.85h,0.h);var o=vec3<f16>(0.h);
let cl=a.z*${LEAN_WAVE_COV_SCALE.toFixed(2)};let da=cl*a.w*${LEAN_MOBILE_WIND_ANISO.toFixed(2)};let va=(cl-da)*.5;let ax=.5*(sd.x*sd.x+sd.z*sd.z);let az=.5*(sd.y*sd.y+sd.w*sd.w);let ak=min(1.,${LEAN_AA_MAX.toFixed(2)}/max(max(ax,az),1e-6));let uf=(${LEAN_UNRES_NEAR.toFixed(4)}+${LEAN_UNRES_FAR.toFixed(4)}*smoothstep(30.,500.,b.w))*${fineGlint ? 'rc.x' : '.65'}+b.z+a.x*a.x*.12;var c=vec3<f32>(va+da*wd.x*wd.x+ax*ak+uf,va+da*wd.y*wd.y+az*ak+uf,da*wd.x*wd.y+.5*(sd.x*sd.y+sd.z*sd.w)*ak);${fineGlint ? 'if(rc.y>0.){let ra=rc.y*rc.y;c*=min(1.,max(ra*ra*2.,.0002)/max(c.x+c.y,1e-6));}' : ''}let m=f32(f)*b.y;let s=vec2<f32>(${fineGlint ? '-gn.x,-gn.z)/max(gn.y' : '-u.x,-u.z)/max(u.y'},.05);let sm=max(max(sc.x,sc.y),max(sc.z,1e-4));${LEAN_SUN_WGSL_BODY}
if(b.x>.001&&a.y>${SSS_CREST[0].toFixed(3)}){let ag=max(dot(vec3<f16>(v),-normalize(vec3<f16>(l)+vec3<f16>(u)*${SSS_NORMAL_BEND.toFixed(3)}h)),0.h);if(ag>.2h){let a2=ag*ag;o+=vec3<f16>(sh*sc)*(a2*a2*smoothstep(${SSS_CREST[0].toFixed(3)}h,${SSS_CREST[1].toFixed(3)}h,f16(a.y))*f16(b.x)*${SSS_GAIN.toFixed(3)}h*f);}}
return vec3<f32>(o);}`)
  }
  const sN = fineGlint ? 'G' : 'N', sV = fineGlint ? 'Gv' : 'Nv', sH = fineGlint ? 'Gh' : 'Nh'
  return wgslFn(`fn ${fineGlint ? 'mobileSierraSunF16' : 'mobileSeaSunF16'}(u:vec3<f32>,v:vec3<f32>,l:vec3<f32>,sc:vec3<f32>,sh:vec3<f32>,px:f32,pz:f32,t:f32,r:f32,fm:f32,cn:f32,sp:f32,gl:f32,pp:vec4<f32>,sl:f32,op:f32,da:f32,st:f32${fineGlint ? ',gn:vec3<f32>' : ''})->vec3<f32>{
if(l.y<=0.001){return vec3<f32>(0.0);}
let N=vec3<f16>(u);let V=vec3<f16>(v);let L=vec3<f16>(l);let C=vec3<f16>(sc);
${fineGlint ? 'let G=vec3<f16>(gn);' : ''}let Nl=max(dot(${sN},L),0.0h);let Nv=max(dot(N,V),0.002h);let fmM=max(1.0h-f16(fm)*0.85h,0.0h);
let hr=l+v+vec3<f32>(0.0,1e-4,0.0);let ih=inverseSqrt(max(dot(hr,hr),1e-12));let H=vec3<f16>(hr*ih);let Nh=max(dot(N,H),0.0h);
${fineGlint ? 'let Gv=max(dot(G,V),0.002h);let Gh=max(dot(G,H),0.0h);' : ''}var o=vec3<f16>(0.0h);let nf=select(f32(Nh),max(dot(u,hr*ih),0.0),st>0.5);
if(Nl>0.001h&&${sH}>0.001h){let rf=clamp(r,0.05,1.0);let af=rf*rf;let a2=af*af;let nh=${fineGlint ? 'select(f32(Gh),max(dot(gn,hr*ih),0.0),st>0.5)' : 'nf'};let d=nh*nh*(a2-1.0)+1.0;let D=a2/max(3.14159265*d*d,1e-7);let nl=f32(Nl);let nv=f32(${sV});let v1=nl*sqrt(nv*nv*(1.0-a2)+a2);let v2=nv*sqrt(nl*nl*(1.0-a2)+a2);let fv=1.0h-max(dot(V,H),0.0h);let fv2=fv*fv;let F=0.04h+0.96h*fv2*fv2*fv;o+=C*(f16(min(D*(0.5/max(v1+v2,1e-6))*f32(F)*nl,8.0))*fmM);}
if(sp>0.001&&gl>0.001&&Nh>0.001h){let vx=v.x+1e-4;let vz=v.z+1e-5;let cf=abs(hr.z*vx-hr.x*vz)*ih*inverseSqrt(max(vx*vx+vz*vz,1e-12))/(0.05+fm*0.03);if(cf<1.0){let cl=1.0h-smoothstep(0.0h,1.0h,f16(cf));let al=f16(pow(nf,pp.y));let sw=f16(sin(px*0.85+t*1.1)*cos(pz*0.95-t*0.9)*0.5+0.5);let s2=sw*sw;let fr=1.0h-Nv;let fr2=fr*fr;let sc2=cl*al*(s2*s2*1.6h+0.45h)*(fr2*fr2*fr*0.98h+0.02h)*fmM*f16(gl)*f16(sp)*f16(pp.x);o+=C*(min(sc2*f16(pp.z),3.2h)*f16(pp.w)*f16(da));}}
if(op>0.5&&sl>0.001&&cn>${SSS_CREST[0].toFixed(4)}){let ag=max(dot(V,-normalize(L+N*${SSS_NORMAL_BEND.toFixed(4)}h)),0.0h);if(ag>0.2h){let a2=ag*ag;o+=vec3<f16>(sh)*C*(a2*a2*smoothstep(${SSS_CREST[0].toFixed(4)}h,${SSS_CREST[1].toFixed(4)}h,f16(cn))*f16(sl)*${SSS_GAIN.toFixed(4)}h*f16(da)*fmM);}}
return vec3<f32>(o);}`)
}

const mobileSeaSunLeanF16 = createMobileSeaSunF16(false, true)
const mobileSierraSunLeanF16 = createMobileSeaSunF16(true, true)
const mobileSeaSunLegacyF16 = createMobileSeaSunF16(false, false)
const mobileSierraSunLegacyF16 = createMobileSeaSunF16(true, false)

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
  waterBodyLiftedF16: N
  waterBodyColour: (grade: N, shallow: N, deep: N, rates: N, opticalOn: N) => N
  chopLostBase: THREE.Node<'vec2'>
  configureWaterBlending: (material: THREE.MeshStandardNodeMaterial | THREE.MeshBasicNodeMaterial) => void
  filteredRoughness: (base: THREE.Node<'float'>, lost: THREE.Node<'float'>) => THREE.Node<'float'>
}

/** Metres down to the ice in the water, or its bed `bed` metres down, given the unit vector to the camera and the sine the line of sight goes down at. */
export type SunkIce = (eye: THREE.Node<'vec3'>, grazing: THREE.Node<'float'>, bed: THREE.Node<'float'>) => THREE.Node<'float'>

export function createMobileSeaSurface(variant: WaterMode, helpers: MobileSeaHelpers, alpineAscentLake = false, calmLake = false, still = false, sunk?: SunkIce): WaterSurface {
  const mode = variant === 'singing-sea' ? 'sea' : variant === 'singing-river' ? 'river' : variant
  const {
    hermite, invHermite, sightPath, callWaterOpacity, waterNoise3DFn,
    callChopSlot, swellSlotF16, waterBodyLiftedF16, waterBodyColour,
    chopLostBase, configureWaterBlending, filteredRoughness,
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
  const shoalNode = (dv: THREE.Node<'float'>) => {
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
  // The water in a lead (#892, #1019): the sea's clipmap, still, and never a river, a surf or a cave.
  const lead = still && mode === 'sea'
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
  // Mobile water always alpha-blends (no mid-pass refraction copy), so river confluence ends thin out cleanly.
  const thinAttr = vWaterRiverA.w
  const churn = vWaterRiverB.x
  const edge = vWaterRiverB.y
  const riverUv = vWaterRiverB.zw
  const inlandIce = uniform(new THREE.Vector2(0, 0)).setGroup(renderGroup)

  const leanOn = !flashSwitches.waterLean0
  const material = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, fog: true, toneMapped: true })
  material.lights = false
  material.envMap = null
  ;(material as unknown as { setupEnvironment: () => null }).setupEnvironment = () => null
  // Distinct node-builder cache key per mode prevents Ocean bindings from aliasing onto Inland water,
  // while identical WGSL/GLSL between 'sea' and 'river' hits Three's native GPURenderPipeline cache.
  material.customProgramCacheKey = () => `water:${variant}:mobile${alpineAscentLake ? ':alpine-lake' : ''}${calmLake ? ':calm' : ''}${still ? ':still' : ''}${leanOn ? '' : ':legacy'}`
  if (!alpineAscentLake) material.userData.noAlpineMist = true
  waterSurfaceMaterials.add(material)
  configureWaterBlending(material)

  const envCubeNode = cubeTexture(fallbackEnvCube)
  const envReadyU = uniform(0).setGroup(renderGroup)
  const envIntensityU = uniform(waterReflection.value).setGroup(renderGroup).onRenderUpdate(() => waterReflection.value)
  const envMaxLodU = uniform(3).setGroup(renderGroup)

  const p = positionWorld
  const bedMap = texture(NO_BED)
  const glacialGravel = alpineAscentLake && (mode === 'sea' || calmLake) ? uniform(0).setGroup(renderGroup) : null
  const canopyBed = glacialGravel ? createCanopyBed((texture, glacial) => {
    bedMap.value = texture
    glacialGravel.value = Number(glacial)
  }) : null
  if (canopyBed) material.addEventListener('dispose', canopyBed.dispose)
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
      const onClipmap = (): void => {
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
      }
      // A lead is drawn on the sea's clipmap and nothing else, so it carries no river's mesh.
      if (lead) onClipmap()
      else If(uIsSea, onClipmap).Else(() => {
        w.assign(modelWorldMatrix.mul(vec4(positionGeometry, 1)).xz)
        cellStep.assign(spacingParams.x)
        c3.assign(spacingParams.y)
        invCell2.assign(spacingParams.z)
        baseY.assign(positionGeometry.y)
      })
      If(lensVertex.lessThan(0.5), () => {
        const bedHere = sampleBedHeight(w)
        const waterDepth = baseY.sub(bedHere).toVar()
        const shoal = shoalNode(waterDepth.toConst()).toVar()
        If(shoal.greaterThan(0.0001), () => {
          const sum = float(0).toVar()
          if (!still) If(anySwell.greaterThan(0.0001), () => {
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
          if (!still) If(uIsSea.and(surfActive.greaterThan(0.5)), () => {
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
        if (!lead) If(inlandIce.x.greaterThan(0.5).and(uIsSea.not()), () => {
          lift.mulAssign(smoothstep(0, ICE_WAVE_BLEND, inlandIce.y.sub(baseY)))
        })
      })
      if (!lead) If(uIsSea.not(), () => {
        useInlandVertex(w, height => lift.assign(height.sub(baseY)))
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
    const shoal = shoalNode(baseY.sub(bedHere).toConst()).toVar()
    const lift = Fn(() => {
      const out = float(0).toVar()
      If(shoal.greaterThan(0.0001), () => {
        const sum = float(0).toVar()
        if (!still) If(anySwell.greaterThan(0.0001), () => {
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
  // The underside's ripples and the least half-width of Snell's window's edge, as a cosine (#785).
  const chopStrength = uniform(waterChop.value).setGroup(renderGroup).onRenderUpdate(() => waterChop.value)
  const underMinEdge = uniform(0).setGroup(renderGroup).onRenderUpdate(() =>
    Math.sin((waterUnderTirAngle.value * Math.PI) / 180) * (waterUnderWindowSoftness.value * Math.PI) / 180)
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
  // Terms the same for every pixel, worked out once a frame here instead of per pixel (#743): x the whitecap wind
  // gate, y the rough-sea cap (with x), z the rolling foam's wind gain, w daylight on the sun's highlight.
  const smooth01 = (e0: number, e1: number, x: number) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t) }
  const uniformTermsVec = new THREE.Vector4()
  const uniformTerms = uniform(uniformTermsVec).setGroup(renderGroup).onRenderUpdate(() => {
    const w = currentSeaDetailSnapshot().windStrength
    const windCap = smooth01(0.22, 0.22 + 0.66, w)
    return uniformTermsVec.set(windCap, smooth01(0.45, 0.45 + 1.55, ampTotal.value * 2) * windCap, 0.35 + w * 0.45, smooth01(0, 0.08, sunDir.value.y))
  })
  const sunPathStrength = uniform(waterSunPath.value).setGroup(renderGroup).onRenderUpdate(() => waterSunPath.value)
  const sunLowShare = uniform(0).setGroup(renderGroup).onRenderUpdate(() => sssSunShare(sunDir.value.y))
  const leanFrameVec = new THREE.Vector3()
  // Frame-invariant LEAN terms packed once per frame (#743): x = optical SSS * daylight,
  // y = sunPath scalar gain, z = solar disc + glitter variance floor.
  const leanFrame = uniform(leanFrameVec).setGroup(renderGroup).onRenderUpdate(() => {
    const sp = waterSunPath.value
    const spClamp = Math.min(1, Math.max(0, sp))
    const spGain = (0.25 + 0.75 * spClamp) * Math.max(sp, 1)
    const sssK = waterOpticalLook.value > 0.5 ? sssSunShare(sunDir.value.y) * smooth01(0, 0.08, sunDir.value.y) : 0
    return leanFrameVec.set(sssK, spGain, LEAN_SOLAR_VARIANCE + (1 - waterGlitter.value) * 0.035)
  })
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
  const clearLook = alpineAscentLake ? clearLakeOptics : null
  const calm = canopyBed ? calmLakeOptics : null
  const extinction = clearLook ? negInvClarity1.mul((calm ?? clearLook).extinction) : negInvClarity1

  const longCount = CHOP.findIndex(([length]) => length < RIPPLE_LENGTH)
  const longEnd = longCount >= 0 ? longCount : CHOP.length
  const chopGeomArr = array(CHOP.slice(0, longEnd).map(([length, offset]) => vec4(length, nineDigits((Math.PI * 2) / length), nineDigits(Math.cos(offset)), nineDigits(Math.sin(offset))))).toConst() as N
  const chopParamArr = array(CHOP.slice(0, longEnd).map(([length, , steepness], i) => {
    const bend = Math.sqrt(CHOP[0][0] / length)
    // The phone uses only the first warp component.
    return vec2(steepness, nineDigits(WARP[i][0] * bend))
  })).toConst() as N
  const zeroVec2 = vec2(0, 0)
  const capillaryGainU = uniform(waterCapillary.value).setGroup(renderGroup).onRenderUpdate(() => {
    if (calm) return waterCapillary.value
    // Desktop's calm-sea weighting, once per draw.
    return waterCapillary.value * Math.max(0.2, 1 - smooth01(0.35, 0.85, currentSeaDetailSnapshot().windStrength))
  })

  // One sequential fragment Fn returning vec4(rgb, alpha) so intermediate wave, bed, foam,
  // reflection, and specular registers die immediately instead of spanning separate material hooks.
  const seaResult = Fn((_: unknown[], builder: N) => {
    const f16 = useShaderF16(builder)
    if (f16) enableF16(builder)

    // Short, named locals keep the phone graph within its text budget even with whale song (#1571).
    // Read-only intermediates need no private storage declarations.
    const toCam = cameraPosition.sub(p).toConst('eyeV')
    const distSq = toCam.dot(toCam).toConst('dist2')
    const invDist = inverseSqrt(max(distSq, 1e-8)).toConst('invD')
    const dist = distSq.mul(invDist).toConst('dist')
    const viewDir = toCam.mul(invDist).toConst('vD')

    const pDx = dFdx(p.xz), pDy = dFdy(p.xz)
    const footprintSq = max(pDx.dot(pDx), pDy.dot(pDy)).max(1e-8).toConst('fp2')
    const invFootprint = inverseSqrt(footprintSq).toConst('fpI')
    const footprint = footprintSq.mul(invFootprint).toConst('fp')
    const fpGone = footprint.mul(FOOTPRINT_GONE).toConst('gone')
    const invFpSpan = invFootprint.mul(nineDigits(1 / (FOOTPRINT_WHOLE - FOOTPRINT_GONE))).toConst('spanInv')
    const resolved = (length: THREE.Node<'float'> | number): THREE.Node<'float'> =>
      smoothstep(FOOTPRINT_GONE, FOOTPRINT_WHOLE, invFootprint.mul(length))

    // Single bilinear bed fetch (no 4-tap triangle split, no 8-tap curvature raymarch).
    const depth = vWaterSurfY.sub(bedAt(p.xz)).toConst('wD')
    const shoalHere = shoalNode(depth).toConst('shoal')
    const grazingHere = bentGrazing(p, cameraPosition).toConst('gz')
    // What the water hides or shows is judged by the ice in it, where there is any. Its waves keep to the bed.
    const seenDepth = sunk ? sunk(viewDir, grazingHere, depth).toConst() : depth

    const sx = float(0).toVar('sx')
    const sz = float(0).toVar('sz')
    const crest = float(0).toVar('crest')
    const lost = float(0).toVar('lost')
    const lakeRipple = calm ? vec3(0).toVar() : null

    // Wind raises no swell on a running stream. Its slopes laid the dark hillside across the water in
    // bands metres apart (#816). Where a river settles into still water, that water's waves return.
    const needStill = uIsRiver.not().or(settle.greaterThan(0.001)).toConst('still')
    // A running stream: 0 at sea, in a lake, and where a river has settled into one.
    const stream: THREE.Node<'float'> = lead ? float(0) : waterModeU.y.mul(settle.oneMinus()).toConst('flow')
    const detailShare: THREE.Node<'float'> = stream.oneMinus().toConst('ds')
    // 1 on a canopy's hanging water, which is all but still.
    const hanging: THREE.Node<'float'> = step(churn, float(-0.5)).toConst('hanging')
    // Swells: all active components via compact Loop(WAVE_COUNT) with gentle far-field attenuation.
    if (!still) If(anySwell.greaterThan(0.0001).and(needStill), () => {
      const shadeDistFade = invHermite(dist, 150, 1 / 750).toConst('fade')
      const swellKeep = mix(float(1), float(0.22), smoothstep(80, 360, dist)).toConst('keep')
      const aboveWater = float(frontFacing)
      Loop(WAVE_COUNT, ({ i }) => {
        if (f16) {
          const slot = (swellSlotF16({
            px: p.x, pz: p.z, u: waveArr.element(i), wMeta: waveMetaArr.element(i),
            shadeDistFade, fpGone, invFpSpan,
            swellKeep, aboveWater,
          }) as N).toConst('swell')
          sx.addAssign(slot.x)
          sz.addAssign(slot.y)
          crest.addAssign(slot.z)
          lost.addAssign(slot.w)
        } else {
          const u = waveArr.element(i).toConst() as N
          const wMeta = waveMetaArr.element(i).toConst() as N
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
      const calmSwell = mix(detailShare, float(0.08), hanging).toConst('calm')
      const swellScale = shoalHere.mul(calmSwell).toConst('scaleS')
      sx.mulAssign(swellScale)
      sz.mulAssign(swellScale)
      crest.mulAssign(calmSwell)
    })

    // One shared 3D Simplex noise evaluated only when still/sea chop is resolved or shoreline/whitecap foam needs it.
    const sharedNoise = float(0).toVar('churn')
    const hasChop = resolved(CHOP[0][0]).greaterThan(0.001).toConst('hasChop')
    const nearShore = frontFacing.and(depth.lessThan(3.6)).and(depth.greaterThan(-0.25))
    const windCap = uniformTerms.x
    const crestN = crest.mul(invAmpTotal).mul(shoalHere).toConst('peak')
    const capCrest = hermite(crestN, capParams.x, capParams.y).toConst('cap')
    // No swell breaks in a lead and its edge is a wall of ice, so nothing in one is ever white.
    const mayCap = frontFacing.and(uIsSea).and(windCap.mul(capCrest).greaterThan(0.001))
    If(lead ? hasChop : needStill.and(hasChop.or(nearShore).or(mayCap)), () => {
      sharedNoise.assign(waterNoise3DFn(vec3(p.x.mul(0.18).add(seaSeedOffset.x), p.z.mul(0.18).add(seaSeedOffset.y), seaNoiseTime.mul(0.32))))
    })

    // Long wind chop CHOP[0..3]. Unresolved chop contributes to roughness.
    If(detailOn.greaterThan(0.5).and(needStill), () => {
      const along = dot(p.xz, seaWindDir).toConst('wX')
      const across = dot(p.zx, vec2(seaWindDir.x, seaWindDir.y.negate())).toConst('wY')
      const gustTime: THREE.Node<'float'> = seaNoiseTime
      const gust: THREE.Node<'float'> = sin(along.mul(0.024).add(across.mul(0.008)).sub(gustTime.mul(0.14)))
        .add(sin(along.mul(0.039).sub(across.mul(0.015)).sub(gustTime.mul(0.18))))
        .mul(0.25).add(0.5)
      const patch: THREE.Node<'float'> = mix(float(0.5), gust, patchiness).toConst('gust')
      const chopStrength: THREE.Node<'float'> = chop.mul(uStillScale).mul(hanging.mul(-0.86).add(1)).toConst('wind')
      const chopShare = chopStrength.mul(float(0.35).add(patch.mul(0.65))).toConst('chop')
      const rippleShare = chopStrength.mul(rippleStrength).mul(float(0.18).add(patch.mul(0.82))).toConst('fineAmp')
      const fineVariance: THREE.Node<'float'> = rippleShare.mul(rippleShare).mul(chopLostBase.y).mul(detailShare)
      lost.addAssign(fineVariance)
      If(hasChop, () => {
        const windSlope = vec2(0).toVar('wS')
        // Each harmonic may resolve up to 36% of the original fine-wave variance.
        const rippleAmplitude = lakeRipple ? fineVariance.mul(0.72).sqrt().toConst() : null
        const chopKeep = mix(float(1), float(0.25), smoothstep(70, 320, dist)).toConst('keepC')
        const facet = mix(float(1), mix(float(0.45), float(1), glitter), hermite(dist, 30, 1 / 120)).toConst('facet')
        Loop(longEnd, ({ i }) => {
          const cg: THREE.Node<'vec4'> = chopGeomArr.element(i)
          const cp: THREE.Node<'vec2'> = chopParamArr.element(i)
          const phase: THREE.Node<'float'> = (chopPhase0 as N).element(i)
          const weight: THREE.Node<'float'> = (chopWeight0 as N).element(i)
          const slope: THREE.Node<'float'> = chopShare.mul(cp.x).mul(weight)
          const keep: THREE.Node<'float'> = resolved(cg.x).mul(facet).mul(chopKeep)
          const warp = sharedNoise.mul(cp.y)
          const r = callChopSlot(along, across, cg.y, cg.z, cg.w, phase, slope, keep, warp).toConst('part')
          windSlope.addAssign(r.xy)
          lost.addAssign(r.z.mul(detailShare))
          if (lakeRipple && rippleAmplitude && calm) {
            // Reuse the two shortest resolved chop phases. cos(2a) = 2 cos(a)^2 - 1:
            // two crossed, wind-driven ripples with no extra wave or noise evaluation.
            If(frontFacing.and(i.greaterThanEqual(longEnd - 2)), () => {
              const resolvedSlope = slope.mul(keep).toConst()
              const shortFootprint: THREE.Node<'float'> = calm.rippleFootprint(cg.x.mul(0.5), invFootprint)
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
        // Break up the reflection, Fresnel and sun together before computing their slope derivatives (#1584).
        if (!calm && !lead) If(uIsSea.and(frontFacing).and(footprint.lessThan(MOBILE_CAPILLARY_MAX_FOOTPRINT)), () => {
          windSlope.addAssign(mobileOceanSlope(along, across, seaNoiseTime, sharedNoise, invFootprint, capillaryGainU))
        })
        sx.addAssign(windSlope.x.mul(seaWindDir.x).sub(windSlope.y.mul(seaWindDir.y)).mul(detailShare))
        sz.addAssign(windSlope.x.mul(seaWindDir.y).add(windSlope.y.mul(seaWindDir.x)).mul(detailShare))
      }).Else(() => {
        lost.addAssign(chopShare.mul(chopShare).mul(chopLostBase.x).mul(detailShare))
      })
    })

    const riverRipple = float(0).toVar('rx')
    const riverChop = resolved(0.4).toConst('chopR')
    // Flowing river ripples (skipped on sea/still pixels).
    if (!lead) If(uIsRiver, () => {
      const nearR = invHermite(dist, 60, 1 / 440)
      const rxR = riverRipple, rzR = float(0).toVar('rz')
      const running = settle.oneMinus().mul(nearR).toConst('runR')
      If(running.greaterThan(0.001), () => {
        const q = vec3(riverUv.x.mul(1.6), riverUv.y.sub(time.mul(3)), time.mul(0.9)).toConst('uvw')
        rxR.assign(waterNoise3DFn(q).mul(0.55))
        rzR.assign(waterNoise3DFn(q.add(vec3(17.3, 5.1, 0))).mul(0.55))
        // Short chop, as on desktop (surface.ts): without it the bank and the sky mirror as blots.
        If(riverChop.greaterThan(0.01), () => {
          // One sample, turned by the broad ripple under it, stands in for two.
          const chop = waterNoise3DFn(q.mul(vec3(2.3, 2.6, 1.7))).mul(riverChop).toConst('shortR')
          rzR.addAssign(chop.mul(rxR).mul(1.6))
          rxR.addAssign(chop.mul(0.75))
        })
        // Up close, fine facets break the sun's glint into small ones.
        const fine = resolved(0.16).mul(0.4).toConst('fine')
        const fold = q.xy.mul(vec2(17, 13)).add(vec2(rzR, rxR).mul(8)).toConst('fold')
        rxR.addAssign(sin(fold.x).mul(fine))
        rzR.addAssign(sin(fold.y).mul(fine))
      })
      const sMag = float(0.18).add(steep.min(1.2).mul(0.38)).mul(running).toConst('mag')
      const wKeep = resolved(1).toConst('keepR')
      sx.addAssign(rxR.mul(sMag).mul(wKeep))
      sz.addAssign(rzR.mul(sMag).mul(wKeep))
      lost.addAssign(sMag.mul(sMag).mul(0.5).mul(float(1).sub(wKeep.mul(wKeep))))
    })

    // Vehicle wakes and splashes (only on sea, still lakes, and settled river mouths).
    const ripple = rippleField.rippleSlope(p.xz)
    sx.addAssign(ripple.x.mul(detailShare))
    sz.addAssign(ripple.y.mul(detailShare))
    // Anisotropic screen-space slope derivatives (#1431), evaluated in uniform top-level flow.
    const slVec = leanOn ? vec2(sx, sz) : null
    const sdAa = leanOn && f16 ? vec4(dFdx(slVec!), dFdy(slVec!)).toConst('aa') : null
    const slopeAaCov = leanOn && !f16 ? slopeAaCovariance(sx, sz).toConst() : null

    const slopeSq = sx.mul(sx).add(sz.mul(sz)).toConst('slope2')
    const current = stream.mul(smoothstep(0.08, 0.58, steep)).toConst('rapids')
    // A fall leans, but its ripples take the water as level: seen from below it would face away, a
    // whole mirror that every ripple flips on or off. Turn it to the eye by as much as it is steep.
    // Alpine water keeps its level normal: its own Fresnel already hides a facet tilted past the eye.
    const facing = vec3(sx.negate(), 1, sz.negate()).mul(inverseSqrt(slopeSq.add(1)))
    const upNormal = (calm ? facing : mix(facing, viewDir, stream.mul(steep.min(0.6)))).toConst('upN')

    const out = vec4(0, 0, 0, 0).toVar('seaOut')
    // Anchor per-pixel medium once at top-level before branching on the face so both arms
    // share one lookup and submerged cameras skip/hide distant front-facing wave tops (#702).
    const inWaterSurface = mediumHere(cameraInWaterNode, 1).toConst('wet')
    If(frontFacing, () => {
      const inAirSurface = float(1).sub(inWaterSurface).toConst('dry')
      // At zero coverage skip the six shore probes and the rest of the calm
      // river lighting. Keep slope derivatives above this branch and leave
      // pool lips (negative churn) and the underwater face alone.
      const dry = inAirSurface.greaterThan(0.001)
      const visible = calmLake && mode === 'river'
        ? dry.and(churn.lessThan(-0.5).or(edge.greaterThan(RIVER_MARGIN).and(depth.greaterThan(0).or(settle.greaterThan(0)))))
        : dry
      If(visible, () => {
        // Shoreline foam, shallow lapping waves, wind whitecaps, and river rapids foam.
        const breakup = sharedNoise.mul(0.5).add(0.5).toConst('froth')
      const lap = sin(seaFoamPhase.x.add(breakup.mul(8))).toConst('lap')
      // The shore fade on metres of water along the sight line, as on desktop (surface.ts, #731).
      const shoreDepth = seenDepth.add(lap.mul(0.03).mul(hermite(seenDepth, 0, 1 / 0.12)))
      const rawShoreClear = hermite(sightPath(shoreDepth, grazingHere), 0, invShoreFade)
      const shoreClear = lead ? rawShoreClear : mix(rawShoreClear, float(1), stream)

      const foam = float(0).toVar('foam')
      if (!lead) If(needStill.and(depth.greaterThan(0)).and(depth.lessThan(3.5)), () => {
        const bandWidth = max(shoreWidth.mul(0.28), float(0.18))
        const bandPos = depth.add(lap.mul(0.12)).sub(bandWidth.mul(0.45)).abs()
        const shoreBand = float(1).sub(smoothstep(0, bandWidth, bandPos))
        const broken = smoothstep(0.32, 0.78, breakup)
        foam.assign(shoreBand.mul(shoreBand).mul(broken).mul(shoreFoam).mul(mix(float(0.8), float(1), waterModeU.x)))
        If(uIsSea.and(depth.lessThan(2.6)).and(breakup.greaterThan(0.35)), () => {
          const lines = smoothstep(0.76, 0.98, sin(depth.add(breakup.mul(1.2)).mul(1.7).add(seaFoamPhase.y)))
          const roll = lines.mul(invHermite(depth, 0.5, 1 / 2.1)).mul(hermite(depth, 0.12, 1 / 0.35)).mul(hermite(breakup, 0.35, 2.5)).mul(uniformTerms.z)
          // Sierra V4's shallow roll obeys the same shore foam control as its shore band.
          foam.assign(max(foam, glacialGravel ? roll.mul(mix(float(1), shoreFoam, glacialGravel)) : roll))
        })
        foam.mulAssign(detailShare)
      })
      if (!lead) If(mayCap, () => {
        const roughCap = uniformTerms.y
        const capBreakup = hermite(breakup, capParams.z, capParams.w)
        foam.assign(max(foam, capCrest.mul(max(roughCap, hermite(slopeSq.sqrt(), 0.11, 1 / 0.11).mul(windCap))).mul(capBreakup).mul(visual.min(1.2))))
      })

      const path = sightPath(seenDepth, grazingHere).toConst('path')
      // How much of a stream is there: its body and foam, then its shine.
      const riverFade = float(1).toVar('veilR')
      if (!lead) If(uIsRiver, () => {
        const flow = riverFlow(waterNoise3DFn, riverUv, depth, edge, steep, flowSpeed, churn, riverRipple, settle).toConst('flowR')
        foam.assign(max(foam, flow.x))
        // The reflection must end with the film that carries it.
        riverFade.assign(flow.y.mul(thinAttr))
      })

      // On Sierra V4, the combined amount is a coverage fraction for the optical terms.
      if (glacialGravel) {
        If(glacialGravel.greaterThan(0.5), () => { foam.assign(foam.clamp(0, 1).mul(mix(float(calmLakeOptics.foamKeep), float(1), stream))) })
      }

      // Water body lagoon-to-deep palette.
      let aboveCol: N
      if (f16) {
        aboveCol = (waterBodyLiftedF16({
          path, opticalOn,
          shallowCol: shallowColour, deepCol: deepColour, bodyRates,
          crestN, visual, scatter, foam,
        }) as N).toConst('lagoon')
      } else {
        const grade = hermite(path, 1.5, 1 / 7.5).mul(LAGOON_BAND).add(hermite(path, 9, 1 / 21).mul(1 - LAGOON_BAND))
        const body = waterBodyColour(grade, shallowColour, deepColour, bodyRates, opticalOn)
        const lifted = mix(body, shallowColour.mul(1.15), hermite(crestN, 0.2, 1.25).mul(0.25).mul(visual.min(1.5))).mul(scatter)
        aboveCol = mix(lifted, color(FOAM), foam.mul(0.9)).toConst()
      }

      // Toksvig roughness AA + gentle distance sheen floor.
      const baseR = float(0.05).add(foam.mul(0.6)).add(smoothstep(80, 900, dist).mul(0.04)).clamp(0.04, 1).toConst('baseR')
      const filtered = filteredRoughness(baseR, lost)
      const lakeGust = calm ? calm.gustAt(p.xz).toVar() : float(0)
      // The Sierra lake's roughness stays within what its ripples have, by the gust bands (calmOptics.ts, #762).
      const rough = (glacialGravel ? select(glacialGravel.greaterThan(0.5), mix(filtered.min(calmLakeOptics.roughnessCeiling(lakeGust)), filtered.max(0.22), current), filtered) : filtered).toConst('rough')
      // The resolved share now turns the reflection ray and no longer belongs in its roughness.
      // Where a stream's chop is too fine to draw, its mirror blurs instead: the broad ripples left
      // over would each flip whole between bright sky and dark hillside, in hard-edged bars.
      const mirrorRough = lakeRipple ? filteredRoughness(baseR, lost.sub(lakeRipple.z).max(0)).toConst() : rough
      const reflectionRough = mirrorRough.max(stream.mul(riverChop.oneMinus()).mul(0.45)).toConst('roughR')

      // Sky reflection + hemisphere irradiance from the prefiltered SkyEnvironmentMap cubemap.
      const lakeSlope = lakeRipple ? vec2(
        lakeRipple.x.mul(seaWindDir.x).sub(lakeRipple.y.mul(seaWindDir.y)),
        lakeRipple.x.mul(seaWindDir.y).add(lakeRipple.y.mul(seaWindDir.x)),
      ) : zeroVec2
      // Two gentle ripples break the calm lake's reflection into streaks on phones (#762).
      const capillary = calm ? capillarySlope(p.xz, vec2(seaWindDir.x, seaWindDir.y), seaNoiseTime, footprint, float(1),
        capillaryGainU, MOBILE_CAPILLARY_OCTAVES) : zeroVec2
      const lakeNormal = calm ? calm.reflectionNormal(upNormal, depth, lakeGust, lakeSlope.add(capillary)) : upNormal
      const unresW = calm ? float(0.25).add(lakeGust.mul(0.75)) : float(0.65)
      const fusedReflect = (leanOn && !calm && !lead)
        ? leanMobileReflectFresnel(upNormal, viewDir, reflectionRough, lost, seaWindDir, detailShare).toConst('refl')
        : null
      const NdotV = fusedReflect ? null : max(upNormal.dot(viewDir), float(0.002)).toConst()
      const rawReflect = fusedReflect ? null : reflect(viewDir.negate(), lakeNormal)
      const reflectDir = fusedReflect ? fusedReflect.xyz : vec3(rawReflect!.x, max(rawReflect!.y, float(0.02)), rawReflect!.z).toConst()
      const mip = envMaxLodU.mul(reflectionRough).mul(float(2).sub(reflectionRough))
      const envSpec = vec3(0).toVar('sky')
      const ambientSky = vec3(0).toVar('amb')
      If(envReadyU.greaterThan(0.5), () => {
        envSpec.assign(envCubeNode.sample(reflectDir).level(mip).rgb.mul(envIntensityU))
        ambientSky.assign(envCubeNode.sample(upNormal).level(envMaxLodU).rgb.mul(envIntensityU.mul(0.85).add(0.45)))
      }).Else(() => {
        const day = liquidDaylightNode
        envSpec.assign(mix(deepColour.mul(1.4), vec3(0.45, 0.62, 0.85), reflectDir.y.mul(2).add(0.2).clamp(0, 1)).mul(envIntensityU).mul(day))
        ambientSky.assign(vec3(0.28, 0.34, 0.42).mul(day))
      })

      if (calm && glacialGravel) {
        const land = calm.landscape(p, rawReflect!, xz => {
          const packed = bedMap.sample(xz.mul(bedFrame.x).add(bedFrame.y.add(0.5))).level(float(0)).rg
          return packed.add(vec2(bedFrame.z, 0))
        }, sunDir, sunLightCol, true, glacialGravel, grazingHere.sub(viewDir.y), reflectDir.y, stream.mul(riverChop.oneMinus().mul(0.13).add(0.03)))
        envSpec.assign(envSpec.mul(land.w.mul(calm.skyGlare)).add(land.rgb.mul(envIntensityU)))
      }
      // Roughness-attenuated Schlick Fresnel (dielectric f0 = 0.04, keeps foam matte).
      let fresnel: THREE.Node<'float'>
      if (fusedReflect) {
        fresnel = fusedReflect.w
      } else {
        const f1 = float(1).sub(NdotV!).toConst()
        const f2 = f1.mul(f1).toConst()
        const f90 = max(float(1).sub(reflectionRough), float(0.04))
        fresnel = (calm
          // A stream's facet tilted past the eye is hidden behind the one in front, and a ray it would
          // send down meets water or bank: neither is a full mirror of the horizon.
          ? calm.fresnel(lakeNormal.dot(viewDir).max(stream.mul(0.2)), depth.add(stream), f90).mul(mix(float(1), smoothstep(-0.12, 0.2, rawReflect!.y), stream))
          : float(0.04).add(f90.sub(0.04).mul(f2.mul(f2).mul(f1)))).toConst()
      }

      // Direct sun diffuse + analytic GGX specular + sun-path shimmer + low-sun crest SSS.
      const NdotL = max(upNormal.dot(sunDir), float(0))
      const lakeBody = calm ? calm.body(aboveCol, depth, foam) : aboveCol
      const bodyWithGravel = calm && glacialGravel ? calm.gravel(lakeBody, p.xz, depth, path, viewDir, dist, foam, glacialGravel)
        : clearLook ? clearLook.gravel(lakeBody, p.xz, depth, path, viewDir, dist, foam) : aboveCol
      const diffuse = bodyWithGravel.mul(sunLightCol.mul(NdotL.mul(nineDigits(1 / Math.PI))).add(ambientSky)).mul(float(1).sub(fresnel))
      const dayAt = uniformTerms.w
      // Add only resolved fine slopes to the existing swell normal. As with the cube
      // reflection, that variance now lives in the normal instead of the GGX roughness.
      const resolvedGlint = glacialGravel && lakeRipple
        ? glacialGravel.greaterThan(0.5).and(lakeRipple.z.greaterThan(0)) : null
      const glintNormal: THREE.Node<'vec3'> = resolvedGlint
        ? select(resolvedGlint, upNormal.sub(vec3(lakeSlope.x, 0, lakeSlope.y).mul(upNormal.y)).normalize(), upNormal)
        : upNormal
      let sunSpec: N
      if (f16) {
        if (leanOn) {
          const baseInputs = {
            u: upNormal, v: viewDir, l: sunDir, sc: sunLightCol, sh: shallowColour,
            a: vec4(foam, crestN, lost, lead ? float(0) : detailShare),
            b: vec4(leanFrame, dist),
            wd: seaWindDir, sd: sdAa!,
          }
          if (resolvedGlint) {
            const leanCeil = select(glacialGravel!.greaterThan(0.5), calmLakeOptics.roughnessCeiling(lakeGust), float(0))
            sunSpec = mobileSierraSunLeanF16({ ...baseInputs, gn: glintNormal, rc: vec2(unresW, leanCeil) })
          } else {
            sunSpec = mobileSeaSunLeanF16(baseInputs)
          }
        } else {
          // A stream's glints soften with chop too fine to draw here.
          const glintRoughness: THREE.Node<'float'> = (resolvedGlint ? select(resolvedGlint, reflectionRough, rough) : rough).max(stream.mul(0.1))
          const sunInputs = {
            u: upNormal, v: viewDir, l: sunDir, sc: sunLightCol, sh: shallowColour,
            px: p.x, pz: p.z, t: time,
            r: glintRoughness, fm: foam, cn: crestN,
            sp: sunPathStrength, gl: glitter, pp: sunPathParams,
            sl: sunLowShare, op: opticalOn, da: dayAt, st: stream,
          }
          sunSpec = resolvedGlint ? mobileSierraSunLegacyF16({ ...sunInputs, gn: glintNormal }) : mobileSeaSunLegacyF16(sunInputs)
        }
      } else {
        const sp = vec3(0).toVar()
        if (leanOn) {
          const mobileAniso = lead ? float(0) : detailShare.mul(LEAN_MOBILE_WIND_ANISO)
          const leanCeil = glacialGravel ? select(glacialGravel.greaterThan(0.5), calmLakeOptics.roughnessCeiling(lakeGust), float(0)) : float(0)
          const daF = lost.mul(mobileAniso).toConst()
          const vaF = lost.mul(0.5).sub(daF.mul(0.5)).toConst()
          const anisoBase = vec3(vaF.add(daF.mul(seaWindDir.x).mul(seaWindDir.x)), vaF.add(daF.mul(seaWindDir.y).mul(seaWindDir.y)), daF.mul(seaWindDir.x).mul(seaWindDir.y))
          const waveCov = leanWaveCovariance(anisoBase, slopeAaCov!, dist, unresW).toConst()
          const leanPack = leanMobilePack(waveCov, glitter, foam, sunPathStrength, float(1), leanCeil).toConst()
          const leanSlope = vec2(glintNormal.x.negate(), glintNormal.z.negate()).div(max(glintNormal.y, float(0.05)))
          sp.addAssign(leanSunSpecular({
            viewDir, sunDir, slope: leanSlope, cov: leanPack.xyz,
            sunCol: sunLightCol, mask: leanPack.w, sunMax: sunPathParams.z, invSunMax: sunPathParams.w,
          }))
        } else {
          const glintRoughness: THREE.Node<'float'> = (resolvedGlint ? select(resolvedGlint, reflectionRough, rough) : rough).max(stream.mul(0.1))
          If(sunDir.y.greaterThan(0.001), () => {
            const H = sunDir.add(viewDir).add(vec3(0, 1e-4, 0)).normalize().toConst()
            const specDotL = resolvedGlint ? max(glintNormal.dot(sunDir), float(0)).toConst() : NdotL
            const specDotV = resolvedGlint ? max(glintNormal.dot(viewDir), float(0.002)).toConst() : max(upNormal.dot(viewDir), float(0.002)).toConst()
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
        }
        sunSpec = sp
      }

        const glint = calm ? sunSpec.mul(calm.glint(depth, lakeGust)) : clearLook ? sunSpec.mul(clearLook.glint) : sunSpec
        // Deep inside roofed sea-grottos and caves the water cannot see the open sky (#715, #724).
        // Slot 0 tracks the cavern nearest the camera and skips on a single uniform branch outside caves.
        // A lead is a hole in the open sea's ice: there is no roof over it and no air beaten into it.
        const skyOpen: THREE.Node<'float'> = lead ? float(1) : caveSkyAccess(p, 1).toConst('openSky')
        const shine = envSpec.mul(fresnel).add(glint).mul(skyOpen).toConst('shine')
        // Water deep in a cave never goes black: the rock's least light (light.caveMinimum, #1555) is its floor, lower at a flat view as on
        // the rock, so that its edge still shows. A floor and not an addition, which greyed the water by day. Keep it this short: Fire's
        // sea is close to the longest text a phone may get (mobile-cave-water-716.test.ts).
        const body = (lead ? diffuse.mul(skyOpen) : max(caveMinimumRadiance.mul(mix(CAVE_MIN_EDGE, 1, grazingHere).mul(skyOpen.oneMinus())), diffuse.add(aerationLight(foam, current, liquidDaylightNode)).mul(skyOpen))).toConst('body')
        const foamOp = foam.mul(0.9).toConst('foamOp')
        const opticalGrazing = clearLook ? clearLook.grazing(grazingHere, upNormal, viewDir) : grazingHere
        const waterOp = callWaterOpacity(float(0), foamOp, path, extinction, opticalGrazing)
        const alpha = max(waterOp.mul(shoreClear), foamOp).mul(riverFade).mul(inAirSurface).toConst('alpha')
        out.assign(vec4(body.add(shine), alpha))
        // The reflection stays on the surface even where the bed shows through.
        if (!lead) If(uIsSea.and(alpha.lessThan(0.999)).or(uIsRiver.and(settle.lessThan(0.99))), () => {
          const cover = mix(riverFade.mul(stream), shoreClear, waterModeU.x).mul(inAirSurface).toConst('cover')
          const veil = max(fresnel, shine.y.min(0.9)).mul(cover)
          // The stones are drawn only near the camera (riverBed.ts). Past them the water's own colour
          // closes over the bed, as it does at a low angle anyway, and no turf shows through.
          const deep = max(alpha, cover.mul(waterModeU.y).mul(dist.mul(0.06).sub(1.9).clamp(0, 0.9))).toConst('deep')
          const whole = mix(deep, float(1), veil).toConst('whole')
          out.assign(vec4(body.mul(deep).add(shine.mul(max(cover, deep))).div(whole.max(0.002)), whole))
        })
      })
    }).Else(() => {
      const inUndersideSurface = undersideVisibility(inWaterSurface).toConst('underVis')
      If(inUndersideSurface.greaterThan(0.001), () => {
        // Underwater underside (#785, underside.ts): the waves' normal plus the underside's own
        // ripples, Snell's window from the critical angle with exact Fresnel, the refracted sky
        // inside it and the water below mirrored outside. Shared with the full surface.
        const rip = undersideRippleSlope(p, seaNoiseTime, { x: sx, z: sz }, rippleStrength, chopStrength, footprint).toConst('rip')
        const usx = sx.add(rip.x), usz = sz.add(rip.y)
        const underNormal = vec3(usx.negate(), 1, usz.negate()).mul(inverseSqrt(usx.mul(usx).add(usz.mul(usz)).add(1)))
        const under = (undersideShade({
          lookUp: viewDir.negate(), normal: underNormal,
          critCos: underTirCos, minEdge: underMinEdge, pixelCos: footprint.mul(invDist).add(rip.z),
          sunDir, sunCol: sunLightCol, ...undersideLighting(shallowColour, deepColour, !!(calm || clearLook)),
        }) as N).toConst('under')
        out.assign(vec4(under.rgb, mix(float(1), underWindowOpacity, under.w).mul(inUndersideSurface)))
      })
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
    // The ice sheet owns orbital lighting on phones. Its complementary mask closes
    // the leads during ascent (#1800). A uniform branch here would compile the
    // entire pack ice and snow graph into every mobile sea and river (#1901).
    const colour = prevOutput.call(this, builder, output) as THREE.Node<'vec4'>
    const out = variant === 'singing-sea' || variant === 'singing-river' ? songLight(colour, uIsSea) : colour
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
    ...(canopyBed ? { setCanopy: canopyBed.setCanopy } : {}),
    setColours(shallow: number, deep: number) {
      shallowColour.value.setHex(shallow)
      deepColour.value.setHex(deep)
    },
    setBed(bed: WaterBed) {
      if (canopyBed) canopyBed.setBed(bed)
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
          waveMetaVecs[i].set(c.amplitude, k, wLen, k > 1e-4 ? 1 / k : 0)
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
