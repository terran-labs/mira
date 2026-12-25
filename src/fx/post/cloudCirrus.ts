/**
 * True 3 to 4 step volumetric high-altitude cirrus and altostratus slab (570 to 900 m, Look 3 #954).
 *
 * Replaces the retired zero-thickness 2D spherical shells (#800; cf. `cloudHighLayers.ts`) with a
 * coherent 3D volumetric shell marched with real parallax, smooth near-camera fade, storm outflow
 * coupling (`cirrusCoupling` / `midCoupling`), geodesic small-angle tangent-projected 3D curl ice
 * filaments (bounded stretch <= 1.32x across the globe), post-sunset rose-gold altitude lift, and
 * curved orbital limb lighting.
 *
 * Only instantiated when `post.cloudLook === 3`; Looks 0..2 emit zero cirrus nodes.
 * Zero new bitmaps: reuses Look 3's shared `shape` and `curl` 3D textures and live `weatherMap`.
 */
import { Vector2, Vector3, Vector4 } from 'three/webgpu'
import {
  Fn, If, Loop, Break, abs, clamp, dot, exp, float, inverseSqrt, length, max, min, mix,
  renderGroup, select, smoothstep, uniform, vec2, vec3, vec4, wgslFn,
} from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import { postCloudBounce, postCloudCirrusVolume, postCloudCurl } from '../../../shared/params'
import { drawnSunHeight, placeLight, terminatorOn } from '../../world/sky/terminatorNodes'
import { nightClouds } from '../../world/weather/params'
import type { CloudInputs } from '../../world/Environment'
import type { SunSource } from './PostChain'
import { CIRRUS_FAR, CIRRUS_FLOOR, CIRRUS_NEAR, MID_FLOOR, MID_LEE } from './cloudColumns'
import {
  PHASE_CAP, STRATA_GAP, SUN_LIFT,
  cloudStarlightFill, cloudStarlightViewShare, fullNightMoonShare,
  layerLightShares, layerSunlight, nightAmbientShare,
  type CloudStrata,
} from './cloudLook'
import { cirrusLimbVisibilityNode, geodesicTangentFactorNode } from './cloudOrbit'
import {
  postCloudCirrus, postCloudCirrusHeight, postCloudFill, postCloudMid, postCloudMidHeight,
  postCloudOutflow, postCloudStarlight, postCloudSunriseGlow, postCloudSunset, postCloudWeather,
} from './params'

type N = any

/** Default slab bounds (metres above sea): altostratus base at 570 m, ice cirrus top at 900 m. */
export const CIRRUS_SLAB_LOW_DEFAULT = 570
export const CIRRUS_SLAB_HIGH_DEFAULT = 900
export const CIRRUS_SLAB_MIN_DEPTH = 180
/** Near-lens fade distances (metres) so flying through 570-900 m dissolves smoothly with zero popping. */
export const CIRRUS_NEAR_FADE_START = 18
export const CIRRUS_NEAR_FADE_END = 95
/** Far-side cosine fade on curved worlds (104°..130°): keeps limb crisp while fading antipodal wrap. */
export const CIRRUS_FAR_COS_FROM = Math.cos(104 * Math.PI / 180)
export const CIRRUS_FAR_COS_TO = Math.cos(130 * Math.PI / 180)
/** Maximum optical opacity of the translucent high-altitude slab so sun and stars remain veiled, never opaque. */
export const CIRRUS_OPACITY_CAP = 0.62

/** Compact WGSL spherical/flat slab intersection for WebGPU cirrus (keeps mobile f16 well under 50k chars). */
const cirrusSlabIntervalWgsl = wgslFn(`
fn cirrusSlabIntervalWgsl(oY:f32,dY:f32,b:f32,r2:f32,R:f32,iR:f32,lo:f32,hi:f32,vL:f32,act:f32)->vec4<f32>{
if(act<=1e-6){return vec4<f32>(0.0);}
var st=select(min(vL,22000.0),vL,iR>0.0);
if(iR>0.0&&dY<0.0){let dp=b*b-(r2-R*R);if(dp>=0.0){let h=-b-sqrt(max(dp,0.0));if(h>0.0){st=min(st,h);}}}
var s=0.0;var e=0.0;var gs=1e9;var g=0.0;
if(iR>0.0){
let rH=R+hi;let dH=b*b-(r2-rH*rH);
if(dH>=0.0){let tH=sqrt(max(dH,0.0));let s0=max(0.0,-b-tH);let e0=min(st,-b+tH);s=s0;e=e0;
let rL=R+lo;let dL=b*b-(r2-rL*rL);
if(dL>=0.0){let tL=sqrt(max(dL,0.0));let iX=-b-tL;let iY=-b+tL;
if(oY<lo){s=max(s0,iY);}else if(iX>s0&&iX<e0){if(e0>iY){gs=iX;g=iY-iX;}else{e=iX;}}}}
}else if(abs(dY)>1e-5){let iy=1.0/dY;let h0=(lo-oY)*iy;let h1=(hi-oY)*iy;s=max(0.0,min(h0,h1));e=min(st,max(h0,h1));}
else if(oY>=lo&&oY<=hi){e=st;}
return vec4<f32>(s,min(max(0.0,e-s-g),5400.0),gs,g);
}`)

const cirrusMidUvWgsl = wgslFn(`
fn cirrusMidUvWgsl(oXZ:vec2<f32>,dXZ:vec2<f32>,h:vec4<f32>,iT:f32)->vec2<f32>{
return (oXZ+dXZ*(h.x+h.y*0.5))*iT+vec2<f32>(f32(${0.5 - CIRRUS_NEAR}),0.5);
}`)

const cirrusBlendWgsl = wgslFn(`
fn cirrusBlendWgsl(o:vec4<f32>,rad:vec3<f32>,tr:f32,vis:f32,oY:f32,lo:f32)->vec4<f32>{
let rA=1.0-tr;let cA=min(rA*vis,f32(${CIRRUS_OPACITY_CAP}));
if(cA<=0.0005){return o;}
let cRgb=rad*(cA/max(rA,1e-4));
if(oY<lo){let t=max(0.0,1.0-o.a);return vec4<f32>(o.rgb+cRgb*t,o.a+cA*t);}
let t=max(0.0,1.0-cA);return vec4<f32>(cRgb+o.rgb*t,cA+o.a*t);
}`)

/** Compact WGSL prep for mobile f16: ice phase, weather outflow mid/cirrus amps, and limb vis. */
const cirrusPrepF16 = wgslFn(`
fn cirrusPrepF16(cosA:f32,w:vec4<f32>,mW:f32,cW:f32,outW:f32,farF:f32,gGlow:f32)->vec3<f32>{
let gd=max(1e-4,1.5184-cosA*1.44);let ig=inverseSqrt(gd);
let ph=(min(f32(${PHASE_CAP}),0.4816*ig*ig*ig)*0.11+0.16)*gGlow;
let st=clamp(w.g*2.0-1.0,0.0,1.0);
let mC=mix(1.0,clamp(f32(${MID_FLOOR})+max(w.a,w.r*st)*1.7,0.0,1.0),outW);
let cC=mix(1.0,clamp(f32(${CIRRUS_FLOOR})+w.r*max(st,w.b*0.6)*2.2,0.0,1.0),outW);
return vec3<f32>(ph,mW*mC*farF,cW*cC*farF);
}`)

/** Compact f16 volumetric altostratus + cirrus step opacity + radiance accumulator for mobile WebGPU f16. */
const cirrusStepEvalF16 = wgslFn(`
fn cirrusStepEvalF16(sh:vec4<f32>,uIn:f32,pr:vec3<f32>,sD:f32,d:f32,tr:f32,fl:vec3<f32>,sA:vec3<f32>)->vec4<f32>{
let nf=clamp((d-f32(${CIRRUS_NEAR_FADE_START}))/f32(${CIRRUS_NEAR_FADE_END - CIRRUS_NEAR_FADE_START}),0.0,1.0);
let u=f16(uIn);var dn:f16=0.0h;
if(pr.y>0.002&&u<0.62h){
let e0=clamp(u*6.25h,0.0h,1.0h);let e1=clamp((u-0.38h)*4.1667h,0.0h,1.0h);
let bm=clamp((f16(sh.r)*0.72h+f16(sh.g)*0.28h-0.52h)*2.9412h,0.0h,1.0h);
dn+=(bm*bm*(3.0h-2.0h*bm))*(e0*e0*(3.0h-2.0h*e0))*(1.0h-e1*e1*(3.0h-2.0h*e1))*f16(pr.y)*0.00145h;
}
if(pr.z>0.002&&u>0.26h){
let e0=clamp((u-0.26h)*3.8462h,0.0h,1.0h);let e1=clamp((u-0.82h)*5.5556h,0.0h,1.0h);
let fc=clamp((f16(sh.r)*0.55h+f16(sh.b)*0.45h-0.56h)*3.0303h,0.0h,1.0h);
let wc=clamp((f16(sh.a)-0.35h)*2.1277h,0.0h,1.0h);
dn+=(fc*fc*(3.0h-2.0h*fc))*((wc*wc*(3.0h-2.0h*wc))*0.65h+0.35h)*(e0*e0*(3.0h-2.0h*e0))*(1.0h-e1*e1*(3.0h-2.0h*e1))*f16(pr.z)*0.00185h;
}
if(dn<=1e-5h){return vec4<f32>(0.0,0.0,0.0,tr);}
let a=f32((1.0h-exp(-dn*f16(min(sD,2400.0))))*f16(nf*nf*(3.0-2.0*nf)));
return vec4<f32>((fl+sA*(pr.x*(uIn*0.55+0.45)))*(a*tr),tr*(1.0-a));
}`)

/** Compact WGSL spherical geodesic point + curl UVW + slab u helper for mobile f16 cirrus. */
const cirrusGeoCurlWgsl = wgslFn(`
fn cirrusGeoCurlWgsl(org:vec3<f32>,dir:vec3<f32>,d:f32,ce:vec3<f32>,R:f32,iR:f32,sl:vec4<f32>,geo:vec4<f32>,ev:f32)->vec4<f32>{
let pt=org+dir*d;var p=pt.xz;var al=pt.y;
if(iR>0.0){let r=pt-ce;let r2=max(dot(r,r),1e-8);let il=inverseSqrt(r2);let n=r*il;let s2=dot(n.xz,n.xz);
p=org.xz+n.xz*(min(1.0+s2*(0.16666667+s2*0.075),1.32)*R);al=r2*il-R;}
let u=(al-sl.x)*sl.z;
return vec4<f32>(p.x*geo.z*0.55+geo.x,u*0.35+ev*0.005,p.y*geo.z*0.55+geo.y,u);
}`)

/** Compact WGSL spherical geodesic point + altitude + far-side fade helper for desktop cirrus march. */
const cirrusGeoPointWgsl = wgslFn(`
fn cirrusGeoPointWgsl(pt:vec3<f32>,oXZ:vec2<f32>,ce:vec3<f32>,R:f32,iR:f32)->vec4<f32>{
if(iR<=0.0){return vec4<f32>(pt.x,pt.z,pt.y,1.0);}
let r=pt-ce;let r2=max(dot(r,r),1e-8);let il=inverseSqrt(r2);
let n=r*il;let s2=dot(n.xz,n.xz);let f=min(1.0+s2*(0.16666667+s2*0.075),1.32);
let p=oXZ+n.xz*(f*R);let t=clamp((n.y-f32(${CIRRUS_FAR_COS_TO}))/f32(${CIRRUS_FAR_COS_FROM - CIRRUS_FAR_COS_TO}),0.0,1.0);
return vec4<f32>(p.x,p.y,r2*il-R,t*t*(3.0-2.0*t));
}`)

/** Compact WGSL curl-warped cirrus UVW computation for mobile f16 single-sample step. */
const cirrusStepUvwWgsl = wgslFn(`
fn cirrusStepUvwWgsl(gu:vec4<f32>,dC:vec2<f32>,cRgb:vec3<f32>,cS:f32)->vec3<f32>{
let cv=cRgb*2.0-1.0;let hi=step(0.32,gu.w);let ca=cS*mix(1.0,1.5,hi);
return vec3<f32>((gu.x-dC.x)*1.8181818*mix(0.75,0.34,hi)+dC.x+cv.x*ca,gu.y+mix(0.17,0.53,hi)+cv.y*(cS*0.42),(gu.z-dC.y)*1.8181818*mix(0.52,1.18,hi)+dC.y+cv.z*ca);
}`)

export interface CirrusSlabBounds {
  low: number
  high: number
  depth: number
}

/**
 * Compute ordered 3D volumetric slab bounds `[low, high]` above `deckTop`.
 * At default sliders (`base = 300, depth = 160 -> deckTop = 460`, `midHeight = 570`,
 * `cirrusHeight = 740`), yields `[570, 900]` m (depth 330 m).
 */
export function cirrusSlabBounds(
  deckTop: number,
  midHeight = CIRRUS_SLAB_LOW_DEFAULT,
  cirrusHeight = 740,
  out: CirrusSlabBounds = { low: CIRRUS_SLAB_LOW_DEFAULT, high: CIRRUS_SLAB_HIGH_DEFAULT, depth: 330 },
): CirrusSlabBounds {
  const safeDeck = Number.isFinite(deckTop) ? deckTop : 460
  const safeMid = Number.isFinite(midHeight) ? midHeight : CIRRUS_SLAB_LOW_DEFAULT
  const safeCirrus = Number.isFinite(cirrusHeight) ? cirrusHeight : 740
  const low = Math.max(safeMid, safeDeck + STRATA_GAP)
  const high = Math.max(safeCirrus + 160, low + CIRRUS_SLAB_MIN_DEPTH)
  out.low = low
  out.high = high
  out.depth = high - low
  return out
}

/**
 * Smooth near-lens fade for a volumetric cirrus step at ray distance `dist` metres:
 * 0 inside `CIRRUS_NEAR_FADE_START` (18 m), 1 beyond `CIRRUS_NEAR_FADE_END` (95 m).
 */
export function cirrusNearRayFade(dist: number): number {
  if (!Number.isFinite(dist) || dist <= CIRRUS_NEAR_FADE_START) return 0
  if (dist >= CIRRUS_NEAR_FADE_END) return 1
  const t = (dist - CIRRUS_NEAR_FADE_START) / (CIRRUS_NEAR_FADE_END - CIRRUS_NEAR_FADE_START)
  return t * t * (3 - 2 * t)
}

/**
 * Post-sunset pink/gold chromatic lift multiplier for high-altitude ice cirrus.
 * Neutral `[1, 1, 1]` by midday (`sunY >= 0.14`); lifts smoothly to rose-gold when the sun sits
 * near or below the ground horizon (`sunY in [-0.14, 0.08]`) while cirrus still catches lifted rays.
 */
export function cirrusSunsetLift(sunY: number, sunsetStrength = 1, out: [number, number, number] = [1, 1, 1]): [number, number, number] {
  const k = Number.isFinite(sunsetStrength) ? Math.max(0, Math.min(2, sunsetStrength)) : 1
  const y = Number.isFinite(sunY) ? sunY : 0.5
  if (!(k > 0) || y >= 0.14 || y <= -0.18) {
    out[0] = 1; out[1] = 1; out[2] = 1
    return out
  }
  const rise = Math.min(1, Math.max(0, (y + 0.18) / 0.08))
  const fall = 1 - Math.min(1, Math.max(0, (y - 0.02) / 0.12))
  const w = (rise * rise * (3 - 2 * rise)) * (fall * fall * (3 - 2 * fall)) * Math.min(1, k)
  const deep = 1 - Math.min(1, Math.max(0, (y + 0.12) / 0.16))
  const tr = 1.18 + 0.08 * deep
  const tg = 0.84 - 0.16 * deep
  const tb = 0.62 + 0.18 * deep
  out[0] = 1 + (tr - 1) * w
  out[1] = 1 + (tg - 1) * w
  out[2] = 1 + (tb - 1) * w
  return out
}

export interface CirrusSharedState {
  strata: Readonly<CloudStrata>
  base: number
  thickness: number
  planetCover: number
  density: number
  invTileSize: number
  tileScale: number
  invR: number
  radius: number
  night: number
  driftTile: Vector2
  albedo: Vector3
  zenith: Vector3
  horizon: Vector3
}

export interface VolumetricCirrus {
  refresh(s: CirrusSharedState, source: SunSource & { clouds: CloudInputs }, camY: number): void
  composite(
    out: N,
    origin: N,
    direction: N,
    viewLen: N,
    relSq: N,
    b: N,
    orbitBlend: N,
    seenFrom: N,
    limbRing: N,
    jitter: N,
    useF16?: boolean,
  ): void
}

/** Create the self-contained 3-4 step volumetric high-altitude cirrus/altostratus slab graph. */
export function createVolumetricCirrus(deps: {
  reduced: boolean
  shapeNode: N
  curlNode: N
  weatherNode: N
  sphereHitsFrom: N
  centre: N
  invR: N
  radius: N
  invTileSize: N
  tileScale: N
  driftTile: N
  evolve: N
  albedo: N
}): VolumetricCirrus {
  const steps = deps.reduced ? 3 : 4
  const invSteps = 1 / steps

  const uSlab = uniform(new Vector4(CIRRUS_SLAB_LOW_DEFAULT, CIRRUS_SLAB_HIGH_DEFAULT, 1 / (CIRRUS_SLAB_HIGH_DEFAULT - CIRRUS_SLAB_LOW_DEFAULT), 0.085)).setGroup(renderGroup)
  const uAmp = uniform(new Vector4(0, 0, 1, 1)).setGroup(renderGroup)
  const uGeo = uniform(new Vector4(0, 0, 1 / 1200, 1 / 4000)).setGroup(renderGroup)
  const uSun = uniform(new Vector3()).setGroup(renderGroup)
  const uSunAlb = uniform(new Vector3()).setGroup(renderGroup)
  const uDir = uniform(new Vector3(0, 1, 0)).setGroup(renderGroup)
  const uAmbient = uniform(new Vector3()).setGroup(renderGroup)
  const uAurora = uniform(new Vector3()).setGroup(renderGroup)
  const uStarlight = uniform(new Vector3()).setGroup(renderGroup)
  const uFillAlb = uniform(new Vector3()).setGroup(renderGroup)
  const uNight = uniform(0).setGroup(renderGroup)
  const uFullNightMoon = uniform(0.38).setGroup(renderGroup)

  const bounds: CirrusSlabBounds = { low: CIRRUS_SLAB_LOW_DEFAULT, high: CIRRUS_SLAB_HIGH_DEFAULT, depth: 330 }
  const shares = { sun: 0, moon: 0 }
  const rgb: [number, number, number] = [0, 0, 0]
  const liftTint: [number, number, number] = [1, 1, 1]
  const sunVec: [number, number, number] = [0, 1, 0]

  const refresh = (s: CirrusSharedState, source: SunSource & { clouds: CloudInputs }, camY: number) => {
    const volAmt = Math.max(0, Math.min(2, postCloudCirrusVolume.value))
    const atmo = Math.min(1, source.clouds.atmosphere)
    const active = volAmt > 0.001 && atmo > 0.001 && s.planetCover > 0.001 && s.density > 0.001
    cirrusSlabBounds(s.base + s.thickness, postCloudMidHeight.value, postCloudCirrusHeight.value, bounds)
    const curlScale = Math.max(0, Math.min(2, postCloudCurl.value)) * 0.085
    ;(uSlab.value as Vector4).set(bounds.low, bounds.high, 1 / Math.max(1, bounds.depth), curlScale)
    ;(uGeo.value as Vector4).set(s.driftTile.x * 1.35, s.driftTile.y * 1.35, s.tileScale, s.invTileSize)

    const baseStrength = active ? volAmt * Math.min(1.2, 0.35 + s.planetCover * 0.85) * Math.min(1, s.density * 1.4 + 0.15) * atmo : 0
    const midW = baseStrength * s.strata.mid * Math.max(0, Math.min(2, postCloudMid.value))
    const cirW = baseStrength * s.strata.cirrus * Math.max(0, Math.min(2, postCloudCirrus.value))
    const outW = Math.max(0, Math.min(1, postCloudOutflow.value)) * Math.max(0, Math.min(1, postCloudWeather.value))
    uNight.value = s.night
    uFullNightMoon.value = fullNightMoonShare(nightClouds.value)

    if (!(midW > 0.001 || cirW > 0.001)) {
      ;(uAmp.value as Vector4).set(0, 0, outW, 1)
      return
    }

    const sky = source.clouds.sky
    const sunDir = source.sunDirection
    const moonDir = source.lightDirection ?? sunDir
    sunVec[0] = sunDir.x; sunVec[1] = sunDir.y; sunVec[2] = sunDir.z
    layerLightShares(sunDir.y, SUN_LIFT.cirrus, shares)
    cirrusSunsetLift(sunDir.y, postCloudSunset.value, liftTint)
    const glow = 1 + (Math.max(1, postCloudSunriseGlow.value) - 1) * (sky ? shares.sun : 0)
    ;(uAmp.value as Vector4).set(midW, cirW, outW, glow)

    const sunV = uSun.value as Vector3
    if (sky && shares.sun > 0) {
      layerSunlight(sunVec, SUN_LIFT.cirrus, sky.params, postCloudSunset.value, sky.twilight, rgb)
      const k = sky.intensity * shares.sun
      const warm = sky.sunPathTint
      const wk = warm ? 0.55 * shares.sun : 0
      ;(uDir.value as Vector3).copy(sunDir)
      sunV.set(
        rgb[0] * k * liftTint[0] * (warm ? 1 + (warm[0] - 1) * wk : 1),
        rgb[1] * k * liftTint[1] * (warm ? 1 + (warm[1] - 1) * wk : 1),
        rgb[2] * k * liftTint[2] * (warm ? 1 + (warm[2] - 1) * wk : 1),
      )
    } else {
      const lamp = source.sunColor
      const k = sky ? shares.moon * fullNightMoonShare(nightClouds.value) : fullNightMoonShare(nightClouds.value)
      ;(uDir.value as Vector3).copy(moonDir)
      sunV.set((lamp?.r ?? 0) * k, (lamp?.g ?? 0) * k, (lamp?.b ?? 0) * k)
    }
    ;(uSunAlb.value as Vector3).set(sunV.x * s.albedo.x, sunV.y * s.albedo.y, sunV.z * s.albedo.z)

    const ambShare = (1 - s.night) + s.night * nightAmbientShare(nightClouds.value)
    const fill = Math.max(0, postCloudFill.value) * ambShare
    const ambV = uAmbient.value as Vector3
    ambV.set(
      (s.zenith.x * 0.24 + s.horizon.x * 0.14) * fill,
      (s.zenith.y * 0.24 + s.horizon.y * 0.14) * fill,
      (s.zenith.z * 0.24 + s.horizon.z * 0.14) * fill,
    )
    const bounce = Math.max(0, Math.min(2, postCloudBounce.value))
    const aurV = uAurora.value as Vector3
    if (sky && bounce > 0) {
      aurV.set(sky.aurora[0] * 0.58 * bounce, sky.aurora[1] * 0.58 * bounce, sky.aurora[2] * 0.58 * bounce)
    } else {
      aurV.set(0, 0, 0)
    }
    const starView = cloudStarlightViewShare(s.night, camY)
    cloudStarlightFill(1, nightClouds.value * postCloudStarlight.value * atmo, starView, rgb)
    const stV = uStarlight.value as Vector3
    stV.set(rgb[0] * 1.15, rgb[1] * 1.15, rgb[2] * 1.15)
    ;(uFillAlb.value as Vector3).set(
      (ambV.x + aurV.x + stV.x * s.night) * s.albedo.x,
      (ambV.y + aurV.y + stV.y * s.night) * s.albedo.y,
      (ambV.z + aurV.z + stV.z * s.night) * s.albedo.z,
    )
  }

  const marchCirrusReduced = (out: N, origin: N, direction: N, viewLen: N, relSq: N, b: N, seenFrom: N, jitter: N) => {
    const hit = (cirrusSlabIntervalWgsl({
      oY: origin.y, dY: direction.y, b, r2: relSq, R: deps.radius, iR: deps.invR,
      lo: uSlab.x, hi: uSlab.y, vL: viewLen, act: uAmp.x.add(uAmp.y).mul(seenFrom),
    }) as N).toVar()
    If(hit.y.greaterThan(1), () => {
      const stepDist = hit.y.mul(invSteps).toVar()
      const w0 = deps.weatherNode.sample(cirrusMidUvWgsl({ oXZ: origin.xz, dXZ: direction.xz, h: hit, iT: uGeo.w })).level(float(0))
      const prep = (cirrusPrepF16({
        cosA: dot(direction, uDir), w: w0, mW: uAmp.x, cW: uAmp.y, outW: uAmp.z, farF: float(1), gGlow: uAmp.w,
      }) as N).toVar()
      const trans = float(1).toVar()
      const radAcc = vec3(0).toVar()
      Loop({ start: 0, end: steps, type: 'int', condition: '<', name: 'cirrusStep' } as never, ({ cirrusStep }: N) => {
        const along = hit.x.add(float(cirrusStep).add(jitter).mul(stepDist)).toVar()
        const d = along.add(select(along.greaterThan(hit.z), hit.w, float(0))).toVar()
        const gu = (cirrusGeoCurlWgsl({
          org: origin, dir: direction, d, ce: deps.centre, R: deps.radius, iR: deps.invR,
          sl: uSlab, geo: uGeo, ev: deps.evolve,
        }) as N).toVar()
        If(d.greaterThan(CIRRUS_NEAR_FADE_START).and(gu.w.greaterThan(0)).and(gu.w.lessThan(1)), () => {
          const cRgb = deps.curlNode.sample(gu.xyz).level(float(0)).rgb
          const sh = deps.shapeNode.sample(cirrusStepUvwWgsl({ gu, dC: uGeo.xy, cRgb, cS: uSlab.w })).level(float(0))
          const stepRes = (cirrusStepEvalF16({
            sh, uIn: gu.w, pr: prep, sD: stepDist, d, tr: trans, fl: uFillAlb, sA: uSunAlb,
          }) as N).toVar()
          radAcc.addAssign(stepRes.xyz)
          trans.assign(stepRes.w)
        })
      })
      out.assign(cirrusBlendWgsl({ o: out, rad: radAcc, tr: trans, vis: seenFrom, oY: origin.y, lo: uSlab.x }))
    })
  }

  const marchCirrus = Fn(([
    origin, direction, viewLen, relSq, b, orbitBlend, seenFrom, limbRing, jitter,
  ]: N[], builder: N) => {
    const useF16 = useShaderF16(builder)
    if (useF16) enableF16(builder)
    const out = vec4(0, 0, 0, 0).toVar()
    const totalWeight = uAmp.x.add(uAmp.y).toVar()
    If(totalWeight.greaterThan(0.001).and(seenFrom.greaterThan(0.001)), () => {
      const vis = float(seenFrom).toVar()
      const cStart = float(0).toVar(), effLen = float(0).toVar()
      const cGapStart = float(1e9).toVar(), cGap = float(0).toVar()
      if (useF16) {
        If(vis.greaterThan(0.001), () => {
          const hit = (cirrusSlabIntervalWgsl({
            oY: origin.y, dY: direction.y, b, r2: relSq, R: deps.radius, iR: deps.invR, lo: uSlab.x, hi: uSlab.y, vL: viewLen, act: float(1),
          }) as N).toVar()
          cStart.assign(hit.x); effLen.assign(hit.y); cGapStart.assign(hit.z); cGap.assign(hit.w)
        })
      } else {
        const stop = select(deps.invR.greaterThan(0), viewLen, min(viewLen, float(22000))).toVar()
        If(deps.invR.greaterThan(0), () => {
          If(direction.y.lessThan(0), () => {
            const planet = deps.sphereHitsFrom(b, relSq, deps.radius).toVar()
            If(planet.y.greaterThanEqual(planet.x).and(planet.x.greaterThan(0)), () => {
              stop.assign(min(stop, planet.x))
            })
            If(orbitBlend.greaterThan(0), () => {
              vis.mulAssign(cirrusLimbVisibilityNode(orbitBlend, origin.y.add(deps.radius).mul(deps.invR), length(direction.xz), limbRing))
            })
          })
        })
        const cEnd = float(0).toVar()
        If(vis.greaterThan(0.001), () => {
          If(deps.invR.greaterThan(0), () => {
            const outer = deps.sphereHitsFrom(b, relSq, deps.radius.add(uSlab.y)).toVar()
            const s0 = max(0, outer.x).toVar(), e0 = min(stop, outer.y).toVar()
            cStart.assign(s0); cEnd.assign(e0)
            If(origin.y.lessThan(uSlab.x), () => {
              cStart.assign(max(s0, deps.sphereHitsFrom(b, relSq, deps.radius.add(uSlab.x)).y))
            })
            If(origin.y.greaterThanEqual(uSlab.x), () => {
              const inner = deps.sphereHitsFrom(b, relSq, deps.radius.add(uSlab.x)).toVar()
              If(inner.y.greaterThanEqual(inner.x).and(inner.x.greaterThan(s0)).and(inner.x.lessThan(e0)), () => {
                If(e0.greaterThan(inner.y), () => { cGapStart.assign(inner.x); cGap.assign(inner.y.sub(inner.x)) })
                  .Else(() => { cEnd.assign(inner.x) })
              })
            })
          }).Else(() => {
            If(abs(direction.y).greaterThan(1e-5), () => {
              const invY = float(1).div(direction.y).toVar()
              const h0 = uSlab.x.sub(origin.y).mul(invY).toVar()
              const h1 = uSlab.y.sub(origin.y).mul(invY).toVar()
              cStart.assign(max(0, min(h0, h1))); cEnd.assign(min(stop, max(h0, h1)))
            }).Else(() => {
              If(origin.y.greaterThanEqual(uSlab.x).and(origin.y.lessThanEqual(uSlab.y)), () => { cEnd.assign(stop) })
            })
          })
        })
        effLen.assign(min(max(float(0), cEnd.sub(cStart).sub(cGap)), float(5400)))
      }

      If(effLen.greaterThan(1), () => {
        const stepDist = effLen.mul(invSteps).toVar()
        const midDist = cStart.add(effLen.mul(0.5)).toVar()
        const midPos = origin.add(direction.mul(midDist)).toVar()

        const sunAtSlab = float(0).toVar()
        If(terminatorOn, () => {
          sunAtSlab.assign(drawnSunHeight(midPos.sub(deps.centre).normalize()).add(SUN_LIFT.cirrus))
        })
        const lit = placeLight(sunAtSlab, uSun, uDir, uFullNightMoon)
        const slabSun = lit.sunlight.toVar()
        const slabDir = lit.toward
        const slabNight = select(terminatorOn, lit.night, uNight).toVar()
        const cos = dot(direction, slabDir).toVar()
        const gDen = max(1e-4, float(1 + 0.72 * 0.72).sub(cos.mul(2 * 0.72)))
        const invG = inverseSqrt(gDen).toVar()
        const icePhase = min(PHASE_CAP, float(1 - 0.72 * 0.72).mul(invG).mul(invG).mul(invG)).mul(0.11).add(0.16)
        const directCol = slabSun.mul(uAmp.w).mul(icePhase).toVar()
        const baseAmb = uAmbient.mul(lit.ambient).add(uAurora).add(uStarlight.mul(slabNight)).toVar()

        const midHoriz = midPos.xz.toVar()
        const farFade = float(1).toVar()
        if (useF16) {
          const gMid = (cirrusGeoPointWgsl({
            pt: midPos, oXZ: origin.xz, ce: deps.centre, R: deps.radius, iR: deps.invR,
          }) as N).toVar()
          midHoriz.assign(gMid.xy)
          farFade.assign(gMid.w)
        } else {
          If(deps.invR.greaterThan(0), () => {
            const rad = midPos.sub(deps.centre).toVar()
            const rSq = dot(rad, rad).max(1e-8).toVar()
            const invLen = inverseSqrt(rSq).toVar()
            const nVec = rad.mul(invLen).toVar()
            const s2 = dot(nVec.xz, nVec.xz)
            midHoriz.assign(origin.xz.add(nVec.xz.mul(geodesicTangentFactorNode(s2).mul(deps.radius))))
            farFade.assign(smoothstep(CIRRUS_FAR_COS_TO, CIRRUS_FAR_COS_FROM, nVec.y))
          })
        }
        const place01 = midHoriz.mul(deps.invTileSize).add(0.5).toVar()
        const outW = uAmp.z
        const wNear = deps.weatherNode.sample(place01.sub(vec2(CIRRUS_NEAR, 0))).level(float(0)).toVar()
        const wFar = deps.weatherNode.sample(place01.sub(vec2(CIRRUS_FAR, 0))).level(float(0)).toVar()
        const wMid = deps.weatherNode.sample(place01.sub(vec2(MID_LEE, 0))).level(float(0)).toVar()
        const midStorm = wMid.r.mul(clamp(wMid.g.mul(2).sub(1), 0, 1))
        const midCoup = mix(float(1), clamp(float(MID_FLOOR).add(max(wMid.a, midStorm).mul(1.7)), 0, 1), outW)
        const cirSrcNear = wNear.r.mul(max(clamp(wNear.g.mul(2).sub(1), 0, 1), wNear.b.mul(0.6)))
        const cirSrcFar = wFar.r.mul(max(clamp(wFar.g.mul(2).sub(1), 0, 1), wFar.b.mul(0.6)))
        const cirCoup = mix(float(1), clamp(float(CIRRUS_FLOOR).add(max(cirSrcNear, cirSrcFar.mul(0.8)).mul(2.2)), 0, 1), outW)
        const midAmp = uAmp.x.mul(midCoup).mul(farFade).toVar()
        const cirAmp = uAmp.y.mul(cirCoup).mul(farFade).toVar()

        const trans = float(1).toVar()
        const radAcc = vec3(0).toVar()
        const driftC = deps.driftTile.mul(1.35).toVar()
        const driftM = deps.driftTile.mul(1.12).toVar()
        const ev = deps.evolve.mul(0.005)
        const curlScale = uSlab.w

        Loop({ start: 0, end: steps, type: 'int', condition: '<', name: 'cirrusStep' } as never, ({ cirrusStep }: N) => {
          If(trans.lessThan(1 - CIRRUS_OPACITY_CAP), () => { Break() })
          const along = cStart.add(float(cirrusStep).add(jitter).mul(stepDist)).toVar()
          const d = along.add(select(along.greaterThan(cGapStart), cGap, float(0))).toVar()
          If(d.greaterThan(CIRRUS_NEAR_FADE_START), () => {
            const pt = origin.add(direction.mul(d)).toVar()
            let alt: N
            let pXZ: N
            if (useF16) {
              const gPt = (cirrusGeoPointWgsl({
                pt, oXZ: origin.xz, ce: deps.centre, R: deps.radius, iR: deps.invR,
              }) as N).toVar()
              pXZ = gPt.xy
              alt = gPt.z
            } else {
              alt = float(pt.y).toVar()
              pXZ = pt.xz.toVar()
              If(deps.invR.greaterThan(0), () => {
                const r = pt.sub(deps.centre).toVar()
                const r2 = dot(r, r).max(1e-8).toVar()
                const invR2 = inverseSqrt(r2).toVar()
                alt.assign(r2.mul(invR2).sub(deps.radius))
                const nVec = r.mul(invR2).toVar()
                const s2 = dot(nVec.xz, nVec.xz)
                pXZ.assign(origin.xz.add(nVec.xz.mul(geodesicTangentFactorNode(s2).mul(deps.radius))))
              })
            }
            const u = alt.sub(uSlab.x).mul(uSlab.z).toVar()
            If(u.greaterThan(0).and(u.lessThan(1)), () => {
              if (useF16) {
                const gu = (cirrusGeoCurlWgsl({
                  org: origin, dir: direction, d, ce: deps.centre, R: deps.radius, iR: deps.invR,
                  sl: uSlab, geo: uGeo, ev: deps.evolve,
                }) as N).toVar()
                const cRgb = deps.curlNode.sample(gu.xyz).level(float(0)).rgb
                const sh = deps.shapeNode.sample(cirrusStepUvwWgsl({ gu, dC: uGeo.xy, cRgb, cS: curlScale })).level(float(0))
                const stepRes = (cirrusStepEvalF16({
                  sh, uIn: u, pr: vec3(float(1), midAmp, cirAmp), sD: stepDist, d, tr: trans,
                  fl: baseAmb.mul(deps.albedo), sA: directCol.mul(deps.albedo),
                }) as N).toVar()
                radAcc.addAssign(stepRes.xyz)
                trans.assign(stepRes.w)
              } else {
                const baseUVW = vec3(pXZ.x.mul(deps.tileScale), u.mul(0.35).add(ev), pXZ.y.mul(deps.tileScale)).toVar()
                const curlVec = deps.curlNode.sample(vec3(baseUVW.x.mul(0.55).add(driftC.x), baseUVW.y, baseUVW.z.mul(0.55).add(driftC.y))).level(float(0)).rgb.mul(2).sub(1).toVar()
                const nearFade = smoothstep(CIRRUS_NEAR_FADE_START, CIRRUS_NEAR_FADE_END, d)
                const dens = float(0).toVar()
                If(midAmp.greaterThan(0.002).and(u.lessThan(0.62)), () => {
                  const envM = smoothstep(0, 0.16, u).mul(float(1).sub(smoothstep(0.38, 0.62, u)))
                  const mUVW = vec3(
                    baseUVW.x.mul(0.75).add(driftM.x).add(curlVec.x.mul(curlScale)),
                    baseUVW.y.mul(0.8).add(0.17).add(curlVec.y.mul(curlScale.mul(0.35))),
                    baseUVW.z.mul(0.52).add(driftM.y).add(curlVec.z.mul(curlScale)),
                  )
                  const ms = deps.shapeNode.sample(mUVW).level(float(0))
                  const band = smoothstep(0.52, 0.86, ms.r.mul(0.72).add(ms.g.mul(0.28)))
                  dens.addAssign(band.mul(envM).mul(midAmp).mul(0.00145))
                })
                If(cirAmp.greaterThan(0.002).and(u.greaterThan(0.26)), () => {
                  const envC = smoothstep(0.26, 0.52, u).mul(float(1).sub(smoothstep(0.82, 1.0, u)))
                  const cUVW = vec3(
                    baseUVW.x.mul(0.34).add(driftC.x).add(curlVec.x.mul(curlScale.mul(1.6))),
                    baseUVW.y.add(0.53).add(curlVec.y.mul(curlScale.mul(0.45))),
                    baseUVW.z.mul(1.18).add(driftC.y).add(curlVec.z.mul(curlScale.mul(1.3))),
                  )
                  const cs = deps.shapeNode.sample(cUVW).level(float(0))
                  const filament = smoothstep(0.56, 0.89, cs.r.mul(0.55).add(cs.b.mul(0.45)))
                  const wisp = smoothstep(0.35, 0.82, cs.a)
                  dens.addAssign(filament.mul(wisp.mul(0.65).add(0.35)).mul(envC).mul(cirAmp).mul(0.00185))
                })
                If(dens.greaterThan(1e-6), () => {
                  const aStep = float(1).sub(exp(dens.mul(stepDist).mul(-1))).mul(nearFade).toVar()
                  const topShare = u.mul(0.55).add(0.45)
                  const col = baseAmb.add(directCol.mul(topShare)).mul(deps.albedo)
                  radAcc.addAssign(col.mul(aStep).mul(trans))
                  trans.mulAssign(float(1).sub(aStep))
                })
              }
            })
          })
        })

        const rawAlpha = float(1).sub(trans).toVar()
        const outAlpha = min(rawAlpha.mul(vis), float(CIRRUS_OPACITY_CAP)).toVar()
        If(outAlpha.greaterThan(0.0005), () => {
          const gain = outAlpha.div(rawAlpha.max(1e-4))
          out.assign(vec4(radAcc.mul(gain), outAlpha))
        })
      })
    })
    return out
  })

  const composite = (
    out: N,
    origin: N,
    direction: N,
    viewLen: N,
    relSq: N,
    b: N,
    orbitBlend: N,
    seenFrom: N,
    limbRing: N,
    jitter: N,
    useF16 = false,
  ) => {
    if (deps.reduced && useF16) {
      marchCirrusReduced(out, origin, direction, viewLen, relSq, b, seenFrom, jitter)
      return
    }
    const cir = marchCirrus(origin, direction, viewLen, relSq, b, orbitBlend, seenFrom, limbRing, jitter).toVar()
    If(cir.a.greaterThan(0.0005), () => {
      If(origin.y.lessThan(uSlab.x), () => {
        const deckTrans = float(1).sub(out.a).max(0)
        out.assign(vec4(out.rgb.add(cir.rgb.mul(deckTrans)), out.a.add(cir.a.mul(deckTrans))))
      }).Else(() => {
        const cirTrans = float(1).sub(cir.a).max(0)
        out.assign(vec4(cir.rgb.add(out.rgb.mul(cirTrans)), cir.a.add(out.a.mul(cirTrans))))
      })
    })
  }

  return { refresh, composite }
}
