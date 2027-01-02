import { deferTextureDispose } from '../../core/textureLifecycle'
import { bankShimmerNow } from '../../world/terrain/lavaBanks'
import { isFeaturePermitted, resolveBiomeContext } from '../../world/biomeCanon'
import { monumentPhenomena, underwaterOptics } from '../../../shared/previewParams'
import { submergedOptics } from '../../world/water/opticsMath'
import { localMushroomTrip, sanctuaryVisit } from '../../world/terrain/sanctuaryVisit'
import { fwidth } from 'three/tsl'
import { select } from 'three/tsl'
import { FOCUS_WIDE_PREFILTER_PX, focusSpacingLimit, focusWidthNode } from './underwaterFocusWidth'
import { mantaFocusPass } from '../../world/water/mantaFocusDepth'
import { focusGuard } from './focusGuard'
import { flatShaderSelected, glassShaderSelected } from '../../ui/glassMaterial'
import type { GlassPost } from './GlassPost'
import { registerCoveredPassNode } from '../../core/coveredPipelines'
import { sceneGIContext } from './sceneGIContext'
import { longFrames } from '../../core/longFrames'
/**
 * The in-game post chain: what turns the rendered world into the picture.
 *
 * Registered with `game.setPostChain(chain)`; Game then hands each frame to `render` instead
 * of calling `renderer.render` itself. When the gate says off (post effects switched off,
 * graphics level 0, or a phone or tablet not opted in) `render` is exactly
 * `renderer.render(scene, camera)`. A neighboring post graph may remain parked.
 *
 * One active pipeline, selected by shape (tier, or an effect taken to or from 0):
 *
 *   scene pass      colour (half float, the canvas's MSAA) and depth.
 *   glow            three's BloomNode on the exposed colour, clamped, as tuned on feat/fx-bloom.
 *   sun rays        soft streaks round the sun at any height: the lobby galaxy's streak
 *                   pattern (sunburst.ts), fixed in the world round the sun, carrying the sky's
 *                   forward glow plus a share of its own light (AlienSkyMesh.rayLight), most at
 *                   a low sun (post.rayHighSun sets how much is left with it high). The streaks
 *                   add light and barely darken anything (sunburst.RAY_DARK). A mask at half
 *                   (full tier) or quarter resolution holds that light and how open each pixel
 *                   is (open sky less cloud; terrain, vehicles and smoke closed); a march toward
 *                   the sun, weighted to its end and blurred, says how open the way to the sun
 *                   is, so a ridge, a cloud bank or a vehicle throws beams and gaps into the
 *                   burst. Open sky keeps RAY_SKY_FLOOR of it even behind a ridge. The sky
 *                   shader draws the same burst over open sky as the cheap form wherever this
 *                   pass does not: Minimal and Low, a shed post budget, a sun off screen. The
 *                   two crossfade so open sky always gets the set strength.
 *   sun glare       a 1x1 pass reads full-resolution depth over the sun's disc (and the cloud
 *                   at it): how much of the disc is seen. Covered, the frame round the sun
 *                   loses post.sunGlare of its light, so a vehicle crossing the sun darkens and
 *                   flickers it; in clear view nothing changes.
 *   lens flare      an anamorphic streak and three ghosts, from the sun's screen position,
 *                   scaled by the same disc reading: the volcano or a jet eclipses it.
 *   murk focus      under water only: a prefiltered blur whose reach grows with the metres
 *                   of water along each sight line (post.underwaterFocus). Not redrawn, and
 *                   its composite skipped, while the camera is in air.
 *   tone map        the renderer's own ACES and exposure, as renderer.render would.
 *   look            per planet colour grade in display values, then vignette and grain.
 *
 * Exposure: the sky's auto exposure raises toneMappingExposure about sevenfold at night.
 * Glow and shafts are computed on exposed colour (what the eye sees on screen) and divided by
 * exposure before they are added back ahead of tone mapping, so a light blooms the same by
 * day and by night. See tools/bloom-review.md for the measurements behind that.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, Loop, abs, cos, sin, sqrt, clamp, dot, exp, float, interleavedGradientNoise, inverseSqrt, length, max, min, mix, pass,
  builtinAOContext, getViewPosition, builtinShadowContext, context, mrt, nodeObject, normalView, output, positionView, reference, screenUV, renderOutput, renderGroup, rtt, screenCoordinate, smoothstep, step, texture, toneMappingExposure, uniform, uv, vec2, vec3, vec4, wgslFn,
} from 'three/tsl'
import { acesToSrgbF16, enableF16, useShaderF16 } from '../../core/shaderF16'
import { liveGrade, liveTone } from '../../world/terrain/caves/skyAccessParams'
import { BLOOM_MIPS, fastBloom } from './FastBloomNode'
import { glowMarked, markGlow, marksWanted } from './glowMark'
import { CLOUD_SUN_TRIGGER_LO, cloudCompositeHdr, cloudHdrBackgroundScale, coveredSunGlare, coveredSunKept, coveredSunStep, easedDiscSeen, shaftShadeShareCpu, sierraCloudEdgeRadiance, sunProbeCloudOpen } from './sunGlare'
import { effectiveAoScale, effectiveCloudScale } from '../../core/captureLimits'
import { PreparedGTAONode } from './PreparedGTAONode'
import { PreparedGTVBAONode } from './PreparedGTVBAONode'
import { flashSwitches } from '../../core/flashSwitches'
import { BilateralAONode, bilateralAoSample, heatShimmerFactor, setTemporalDitherActive, submergedAoFactor, temporalDitherOffset } from './aoFilter'
import { contactShadow, type ContactShadowNode } from './ContactShadowNode'
import { ssgi } from 'three/addons/tsl/display/SSGINode.js'
import { denoise } from 'three/addons/tsl/display/DenoiseNode.js'
import { taau } from './TAAUNode'
import { CloudBackdrop } from './CloudBackdrop'
import { CurvedVelocity } from './CurvedVelocity'
import { getNormalsOnlyPrePassSkip, getPrePassSkip } from '../../core/prePassSkip'
import { cloudVolume, sampleCompositeCloud } from './clouds'
import { CloudTemporal } from './cloudTemporal'
import { CloudHandover } from './cloudHandover'
import { filterCloudVolume } from './cloudStrata'
import { keptClouds } from './cloudKept'
import { OUTLINE_STEPS, cloudShapeStep, stepsForShape } from './cloudRelief'
import { sampleCompositeFog, volumetricFog, volumetricFogAmount, volumetricFogSpec } from './volumetricFog'
import { AlienSkyMesh, rayLight, skyCloudField, skyScatter } from '../../world/sky/AlienSkyMesh'
import { paintedDeckBuildId, paintedDeckKey } from '../../world/sky/paintedDeck'
import { atmoLive } from '../../world/sky/planetaryAtmo'
import { BURST_CORE, RAY_DARK, burstReach, burstSwing, createBurstUniforms, writeBurstFrame } from './sunburst'
import { rayGlowShare } from '../../world/sky/skyMath'
import { sunOpticsLive } from '../../world/sky/sunOptics'
import { eclipseLive } from '../../world/sky/eclipse'
import { CLOUD_AIR_SHARE, SHADE_CORE_COS, SHADE_GONE_COS, type GodRayFrame, type GodRayTuning, createGodRayUniforms, godRayBlur, godRayCloudOpen, godRayEmitter, godRayFrame, godRayShade, godRayStyle, godRayTaps, shaftAir, writeGodRayFrame } from './godRays'
import { cameraMediumFor, underwaterAmountForCamera } from '../../world/water/underwater'
import { lensFilmFor, surfacingDetail } from '../../world/water/lensFilm'
import { liquidDaylight } from '../../world/water/daylight'
import { waterClarity } from '../../world/water/params'
import { waterTime } from '../../world/water/seaWaves'
import { waterHalfWeight } from '../../world/water/sideOfSurface'
import { seaShieldDistanceNode, seaShieldOpen, seaShieldOpenSoft } from '../../world/water/seaShield'
import { flatFromDrawn, inlandAirStop } from '../../world/weather/waterLevelMap'
import { skyBankFactor, skyBankSeaLift, unifiedFogOn } from '../../world/weather/unifiedFog'
import { cloudShade } from '../../world/weather/cloudShadow'
import { mistMatch, type MistMatch } from '../../world/weather/mistLayer'
import { sharedTurnKey } from '../../world/weather/weatherStateNodes'
import { FroxelFogNode } from './froxelFog'
import { froxelBeamsCross, hasFreshFroxelLamps, setFroxelBeamShare, setFroxelLampsActive, setFroxelVolumeEnabled } from './froxelLamps'
import { froxelGrid } from './froxelGrid'
import { REFERENCE_HEIGHT, evalPostWaterSurface, lensCoverNow, meniscusProfile, postWaterMedium, screenMedium, waterMeniscusBlur, waterMeniscusWidth } from '../../world/water/drawnSurface'
import type { CloudInputs } from '../../world/Environment'
import type { TerrainShade } from '../../world/weather/terrainShade'
import type { FogBanksInput, FogLayers } from '../../world/weather/fog'
import { motionBlurred, VehicleMotion } from './motion'
import { params, type Param, type ParamValue } from '../../../shared/params'
import type { CoveredWarm } from '../../core/Game'
import { autoQuality, resolvedQualityProfile, type QualityLevel, type QualityProfile } from '../../core/quality'
import type { GuardedRenderer } from '../../core/deviceLoss'
import { type PostTier, antialiasFor, drawsEffects, lowSunAmount, rayDryness, postTier, shaftTaps, sunHeightFactor, sunScreenFade } from './gate'
import { roomSeconds } from '../../core/clock'
import {
  BLUE_HALO_DOM_HI, BLUE_HALO_DOM_LO, BLUE_HALO_LUM_HI, BLUE_HALO_LUM_LO, BLUE_HALO_RESTORE,
  type Grade, type Look, blueHaloPreserveStrength, gradeFor, lookForScene, shadowToeNow,
} from './looks'
import { skyMarsRealism } from '../../../shared/previewParams'
import { RideHullOverlayPass, buildRideOverlayLayerNode, compositeRideOverlayLayer } from './rideHullOverlay'
import { VehicleSsrPass, buildVehicleSsrLayerNode } from './vehicleSsr'
import { rideOverlayState } from '../../vehicles/effects/rideOverlayState'
import { vehicleSsrActive } from '../../vehicles/skins/vehicleReflections'
import * as P from './params'

type N = any // TSL node

const hermite = (x: N, e0: number | N, invSpan: number | N): THREE.Node<'float'> => {
  if (typeof e0 === 'number' && typeof invSpan === 'number' && invSpan > 0) return smoothstep(e0, e0 + 1 / invSpan, x)
  const shifted = e0 === 0 ? x : x.sub(e0)
  return smoothstep(0, 1, invSpan === 1 ? shifted : shifted.mul(invSpan))
}
const invHermite = (x: N, e1: number | N, invSpan: number | N): THREE.Node<'float'> =>
  float(1).sub(hermite(x, e1, invSpan))

/**
 * Hardware f16 display-space color grade (gain, shadow lift, S-curve contrast, saturation)
 * for WebGPU devices with `shader-f16`. Runs on 100% of native-resolution output pixels every
 * frame with 11-bit half-float mantissa (>8x finer than 8-bit sRGB) and half register pressure.
 */
const gradeDisplayF16 = wgslFn(`
fn gradeDisplayF16(col: vec3<f32>, gain: vec3<f32>, lift: vec3<f32>, contrast: f32, saturation: f32) -> vec4<f32> {
  let c0 = clamp(vec3<f16>(col), vec3<f16>(0.0h), vec3<f16>(1.0h)) * vec3<f16>(gain);
  let inv = vec3<f16>(1.0h) - c0;
  let c1 = c0 + vec3<f16>(lift) * inv * inv;
  let s = c1 * c1 * (vec3<f16>(3.0h) - c1 * 2.0h);
  let c2 = mix(c1, s, f16(contrast));
  let lum = dot(c2, vec3<f16>(0.2126h, 0.7152h, 0.0722h));
  let c3 = mix(vec3<f16>(lum), c2, f16(saturation));
  return vec4<f32>(vec3<f32>(c3), f32(lum));
}
`)
/**
 * The same grade with its S curve eased in the darkest tones (post.shadowToe, #1080), used only while that is on.
 * All of the ease at black, none from a third of the range up, by the brightest channel: lava, sky and snow stay
 * exactly as above, and a dark hue gains colour the way more light on it would.
 */
const gradeDisplayToeF16 = wgslFn(`
fn gradeDisplayToeF16(col: vec3<f32>, gain: vec3<f32>, lift: vec3<f32>, contrast: f32, saturation: f32, toe: f32) -> vec4<f32> {
  let c0 = clamp(vec3<f16>(col), vec3<f16>(0.0h), vec3<f16>(1.0h)) * vec3<f16>(gain);
  let inv = vec3<f16>(1.0h) - c0;
  let c1 = c0 + vec3<f16>(lift) * inv * inv;
  let s = c1 * c1 * (vec3<f16>(3.0h) - c1 * 2.0h);
  let m = max(c1.x, max(c1.y, c1.z));
  let e = 1.0h - min(9.0h * m * m, 1.0h);
  let c2 = mix(c1, s, f16(contrast) * (1.0h - f16(toe) * e * e));
  let lum = dot(c2, vec3<f16>(0.2126h, 0.7152h, 0.0722h));
  let c3 = mix(vec3<f16>(lum), c2, f16(saturation));
  return vec4<f32>(vec3<f32>(c3), f32(lum));
}
`)

const vignetteMulF16 = wgslFn(`
fn vignetteMulF16(p: vec2<f32>, aspect: f32, vignette: f32) -> f32 {
  let q = (vec2<f16>(p) - vec2<f16>(0.5h)) * vec2<f16>(max(f16(aspect), 1.0h) * 0.62h, 1.0h);
  let q2 = dot(q, q);
  if (q2 <= 0.1024h) { return 1.0; }
  var vMask: f16 = 1.0h;
  if (q2 < 0.81h) {
    vMask = smoothstep(0.32h, 0.9h, sqrt(q2));
  }
  return f32(1.0h - f16(vignette) * vMask);
}
`)

// RCAS contrast-adaptive sharpen in hardware f16. Channels with mx >= 2.0 have clamp(2 - mx, 0, 1) == 0
// so sharpening is a no-op there; bounding active channels to [0, 2] guarantees zero f16 HDR overflow.
const rcasCombineF16 = wgslFn(`
fn rcasCombineF16(cIn: vec3<f32>, nIn: vec3<f32>, sIn: vec3<f32>, wIn: vec3<f32>, eIn: vec3<f32>, sharpenIn: f32) -> vec3<f32> {
  let mn32 = min(cIn, min(min(nIn, sIn), min(wIn, eIn)));
  let mx32 = max(cIn, max(max(nIn, sIn), max(wIn, eIn)));
  if (dot(mx32 - mn32, vec3<f32>(1.0)) <= 0.003 || all(mx32 >= vec3<f32>(2.0))) { return cIn; }
  let c = vec3<f16>(min(cIn, vec3<f32>(2.0)));
  let n = vec3<f16>(min(nIn, vec3<f32>(2.0)));
  let s = vec3<f16>(min(sIn, vec3<f32>(2.0)));
  let w = vec3<f16>(min(wIn, vec3<f32>(2.0)));
  let e = vec3<f16>(min(eIn, vec3<f32>(2.0)));
  let mn = vec3<f16>(min(mn32, vec3<f32>(2.0)));
  let mx = vec3<f16>(min(mx32, vec3<f32>(2.0)));
  let amp = sqrt(clamp(min(mn, vec3<f16>(2.0h) - mx) / max(mx, vec3<f16>(1e-4h)), vec3<f16>(0.0h), vec3<f16>(1.0h)));
  let k = amp * (f16(sharpenIn) * -0.22h);
  let sharp = vec3<f32>(max((c + (n + s + w + e) * k) / (vec3<f16>(1.0h) + k * 4.0h), vec3<f16>(0.0h)));
  return select(cIn, sharp, mx32 < vec3<f32>(2.0));
}
`)

// Single-pass FXAA-lite edge smoothing in hardware f16 (runs on 100% of full-res pixels on Mobile Minimal..Medium).
// Scales neighbor averages and 2nd-difference terms by 0.5h before summing so HalfFloatType HDR pixels cannot overflow.
const edgeAaF16 = wgslFn(`
fn edgeAaF16(cMIn: vec3<f32>, cNIn: vec3<f32>, cSIn: vec3<f32>, cWIn: vec3<f32>, cEIn: vec3<f32>) -> vec3<f32> {
  let cM = vec3<f16>(cMIn);
  let cN = vec3<f16>(cNIn);
  let cS = vec3<f16>(cSIn);
  let cW = vec3<f16>(cWIn);
  let cE = vec3<f16>(cEIn);
  let k = vec3<f16>(0.299h, 0.587h, 0.114h);
  let lM = dot(cM, k);
  let lN = dot(cN, k);
  let lS = dot(cS, k);
  let lW = dot(cW, k);
  let lE = dot(cE, k);
  let lMin = min(lM, min(min(lN, lS), min(lW, lE)));
  let lMax = max(lM, max(max(lN, lS), max(lW, lE)));
  let rng = lMax - lMin;
  let edgeLo = max(0.0312h, lMax * 0.125h);
  if (rng <= edgeLo) { return cMIn; }
  let edgeHi = max(0.0625h, lMax * 0.25h);
  var edge: f16 = 1.0h;
  if (rng < edgeHi) { edge = smoothstep(edgeLo, edgeHi, rng); }
  let horiz = abs(lN * 0.5h + lS * 0.5h - lM);
  let vert = abs(lW * 0.5h + lE * 0.5h - lM);
  let avgH = cW * 0.5h + cE * 0.5h;
  let avgV = cN * 0.5h + cS * 0.5h;
  let blended = select(avgV, avgH, horiz >= vert);
  return vec3<f32>(mix(cM, blended, edge * 0.5h));
}
`)

// Reworked & classic lens flare pattern in hardware f16 (runs on full-res screen pixels whenever sun is visible).
const flarePatternReworkF16 = wgslFn(`
fn flarePatternReworkF16(pIn: vec2<f32>, sunUvIn: vec2<f32>, aspectIn: f32) -> vec3<f32> {
  let aspect2 = vec2<f16>(f16(aspectIn), 1.0h);
  let view = (vec2<f16>(pIn) - vec2<f16>(0.5h)) * aspect2;
  let sunView = (vec2<f16>(sunUvIn) - vec2<f16>(0.5h)) * aspect2;
  let toSun = view - sunView;
  let ay = abs(toSun.y);
  let dA = view - sunView * 0.45h; let dA2 = dot(dA, dA);
  let dB = view + sunView * 0.25h; let dB2 = dot(dB, dB);
  let dC = view + sunView * 0.8h;  let dC2 = dot(dC, dC);
  let inStreak = ay < 0.3h;
  let inA = dA2 < 0.0025h;
  let inB = dB2 < 0.000484h;
  let inC = dC2 > 0.002025h && dC2 < 0.0081h;
  if (!inStreak && !inA && !inB && !inC) { return vec3<f32>(0.0); }
  var pat = vec3<f16>(0.0h);
  if (inStreak) {
    let ax = abs(toSun.x);
    let soft = exp(ay * -24.0h + ax * -3.6h) * 0.05h + exp(ay * -70.0h + ax * -6.0h) * 0.05h;
    pat += vec3<f16>(1.0h, 0.84h, 0.6h) * soft;
  }
  if (inA) {
    var gA: f16 = 1.0h;
    if (dA2 > 0.001225h) { gA = 1.0h - smoothstep(0.035h, 0.05h, sqrt(dA2)); }
    pat += vec3<f16>(0.4h, 0.7h, 1.0h) * (gA * 0.154h);
  }
  if (inB) {
    var gB: f16 = 1.0h;
    if (dB2 > 0.000144h) { gB = 1.0h - smoothstep(0.012h, 0.022h, sqrt(dB2)); }
    pat += vec3<f16>(1.0h, 0.6h, 0.3h) * (gB * 0.264h);
  }
  if (inC) {
    let ringD = sqrt(dC2);
    var gC: f16 = 0.0h;
    if (ringD < 0.07h) { gC = smoothstep(0.045h, 0.07h, ringD); }
    else { gC = 1.0h - smoothstep(0.07h, 0.09h, ringD); }
    pat += vec3<f16>(0.6h, 1.0h, 0.8h) * (gC * 0.044h);
  }
  return vec3<f32>(pat);
}
`)

const flarePatternClassicF16 = wgslFn(`
fn flarePatternClassicF16(pIn: vec2<f32>, sunUvIn: vec2<f32>, aspectIn: f32) -> vec3<f32> {
  let aspect2 = vec2<f16>(f16(aspectIn), 1.0h);
  let view = (vec2<f16>(pIn) - vec2<f16>(0.5h)) * aspect2;
  let sunView = (vec2<f16>(sunUvIn) - vec2<f16>(0.5h)) * aspect2;
  let toSun = view - sunView;
  let ay = abs(toSun.y);
  let dA = view - sunView * 0.45h; let dA2 = dot(dA, dA);
  let dB = view + sunView * 0.25h; let dB2 = dot(dB, dB);
  let dC = view + sunView * 0.8h;  let dC2 = dot(dC, dC);
  let inStreak = ay < 0.11h;
  let inA = dA2 < 0.0025h;
  let inB = dB2 < 0.000484h;
  let inC = dC2 > 0.002025h && dC2 < 0.0081h;
  if (!inStreak && !inA && !inB && !inC) { return vec3<f32>(0.0); }
  var pat = vec3<f16>(0.0h);
  if (inStreak) {
    let streak = exp(ay * -140.0h + abs(toSun.x) * -2.4h);
    pat += vec3<f16>(0.75h, 0.88h, 1.0h) * (streak * 0.35h);
  }
  if (inA) {
    var gA: f16 = 1.0h;
    if (dA2 > 0.001225h) { gA = 1.0h - smoothstep(0.035h, 0.05h, sqrt(dA2)); }
    pat += vec3<f16>(0.4h, 0.7h, 1.0h) * (gA * 0.154h);
  }
  if (inB) {
    var gB: f16 = 1.0h;
    if (dB2 > 0.000144h) { gB = 1.0h - smoothstep(0.012h, 0.022h, sqrt(dB2)); }
    pat += vec3<f16>(1.0h, 0.6h, 0.3h) * (gB * 0.264h);
  }
  if (inC) {
    let ringD = sqrt(dC2);
    var gC: f16 = 0.0h;
    if (ringD < 0.07h) { gC = smoothstep(0.045h, 0.07h, ringD); }
    else { gC = 1.0h - smoothstep(0.07h, 0.09h, ringD); }
    pat += vec3<f16>(0.6h, 1.0h, 0.8h) * (gC * 0.044h);
  }
  return vec3<f32>(pat);
}
`)

const heatShimmerHotF16 = wgslFn(`
fn heatShimmerHotF16(belowIn: vec3<f32>) -> f32 {
  if (belowIn.r <= 0.6 || belowIn.r * 0.75 - belowIn.b <= 0.00025) { return 0.0; }
  let br = f16(min(belowIn.r, 64.0));
  let bb = f16(clamp(belowIn.b, 0.0, 64.0));
  var redHot: f16 = 1.0h;
  if (br < 2.2h) { redHot = smoothstep(0.6h, 2.2h, br); }
  let oFrac = (br - bb) / (br + 0.001h);
  var orange: f16 = 1.0h;
  if (oFrac < 0.6h) { orange = smoothstep(0.25h, 0.6h, oFrac); }
  return f32(redHot * orange);
}
`)

/**
 * The waterline film's blur: (offset as a share of water.meniscusBlur, weight) for the centre tap
 * and each mirrored pair, a 5 tap Gaussian whose weights sum to 1.
 */
const MENISCUS_TAPS: readonly (readonly [number, number])[] = [[0, 0.3], [0.5, 0.23], [1, 0.12]]
/** How far the film bends a sight line toward the line at mid band, as a share of the blur reach. */
const MENISCUS_BEND = 0.8
/** Brightest exposed value a pixel may feed into glow or shafts, as a multiple of the glow threshold. */
export const HOT_CLAMP = 2
/** Brightest exposed value the lens flare takes from the sun. */
export const SHAFT_CLAMP = 1.5
export { BURST_CORE }
/** Share of the scene fog's under-surface blend over which the sun rays fade out. */
export const RAY_WET_FADE = 0.5
/** Share of the burst open sky keeps when the march toward the sun is blocked. */
export const RAY_SKY_FLOOR = 0.35
/** Cloud opacity at which a cloud starts to block the sun for the shafts, and blocks it fully. */
export const CLOUD_THIN = 0.12, CLOUD_SOLID = 0.55
/** The same for the cloud strata preview, whose thin layers stay under THIN_LAYER_CAP. */
export const STRATA_THIN = 0.40, STRATA_SOLID = 0.68
/**
 * The sun's disc as the glare and flare see it: SUN_TAPS depth reads over a disc SUN_PROBE
 * screen heights across (radius), a little wider than the drawn disc so an edge closing on it
 * starts to dim it.
 */
export const SUN_TAPS = 16, SUN_PROBE = 0.012
/** Where the sun probe's two texels are read (#792): the disc as seen through cloud, and as the depth alone sees it. */
export const SUN_PROBE_SEEN_U = 0.25, SUN_PROBE_DEPTH_U = 0.75
/** Maximum filter reach relative to screen height (8 pixels at 900p). */
const FOCUS_RADIUS = 8 / 900
/** Bilinear pair for the adjacent 4 and 1 lobes of a binomial filter. */
export const FOCUS_BILINEAR_OFFSET = 1 + 1 / 5
/**
 * The watched vehicle, to the murk focus: a sphere this many metres round it. A sight line
 * through it has crossed no more water than lies in front of the sphere, whatever its depth
 * says, so the canopy's glass, the lamps' cones and the bubbles at the hull, which are drawn
 * without depth over far water, are as sharp as the hull. Feathered from the sphere's edge to
 * FOCUS_SUBJECT_CORE of its radius, so the water round the vehicle shows no ring.
 */
export const FOCUS_SUBJECT_RADIUS = 3.6, FOCUS_SUBJECT_CORE = 0.6
/** Share of full softness at which a pixel shows the blurred picture alone. */
export const FOCUS_FULL = 1
/** RTTNode can request an extra draw after a resize even with autoUpdate off. */
export function updateFocusPass(pass: { autoUpdate: boolean; textureNeedsUpdate: boolean } | null, strength: number) {
  if (!pass) return
  pass.autoUpdate = strength > 0.001
  if (!pass.autoUpdate) pass.textureNeedsUpdate = false
}
/** Distance (m) over which the haze in front of terrain reaches the full post.shaftHaze. */
export const SHAFT_HAZE_DEPTH = 700

// Two neighboring full+shed graph pairs plus lower relief levels kept across covered entry.
const MAX_STANDBY_GRAPHS = 8
const ZERO_FOG_SPEC = { steps: 0, scale: 0.3 } as const

export interface PostChainHost {
  /**
   * The frame governor (src/core/quality.ts), the one in-game quality authority.
   * postTier: the tier the current quality level allows; absent reads as full, for
   * fixtures that drive the chain alone. postBudget: the governor's post budget, 0 to 1
   * eased, which only fades strengths; absent reads as a full budget. setPostActive tells
   * the governor whether there is anything to shed, so its post rung exists only while the
   * chain draws a costly effect.
   */
  readonly quality: {
    readonly postTier?: PostTier
    readonly postBudget?: number
    getQualityState?(): { readonly level: QualityLevel; readonly auto?: boolean; readonly pinned?: boolean }
    setPostActive?(on: boolean): void
  }
}
export interface SunSource {
  readonly sunDirection: THREE.Vector3
  /** Open sky at the camera: 1 outdoors, falling to 0 deep in a cave. */
  readonly openSky?: number
  readonly lightDirection?: THREE.Vector3
  readonly clouds?: CloudInputs
  setVolumetricCloudsActive?(active: boolean, volumeShare?: number): void
  /** Linear colour times intensity of the direct light, and the horizon sky colour. */
  readonly sunColor?: THREE.Color
  readonly horizonColor?: THREE.Color
  /** The land's own shadow over the world, for the volumetric fog's shafts past ridges. */
  readonly terrainShade?: TerrainShade
  /** The world's fog banks, whose mist the volumetric fog shades. */
  readonly fogBanks?: { readonly input: FogBanksInput }
  /** The scene fog's layers, so the sky's pixels take the same fog banks as the land's (weather/unifiedFog.ts). */
  readonly fogLayers?: FogLayers
}

/** three's tone mapping constants for post.toneMap 0, 1, 2. */
const TONE_MAPS: readonly THREE.ToneMapping[] = [THREE.ACESFilmicToneMapping, THREE.AgXToneMapping, THREE.NeutralToneMapping]

function postDisplayMappingNode(hdr: N, toneMap: THREE.ToneMapping, outputColorSpace: string, builder: N): N {
  const useF16Aces = toneMap === THREE.ACESFilmicToneMapping && outputColorSpace === THREE.SRGBColorSpace
  if (useF16Aces && useShaderF16(builder)) {
    enableF16(builder)
    return vec4(acesToSrgbF16({ rawIn: hdr, exposure: toneMappingExposure }) as N, float(1))
  }
  return renderOutput(vec4(hdr, 1), toneMap, outputColorSpace)
}

export function postDisplayMapping(hdr: N, toneMap: THREE.ToneMapping, renderer: Pick<THREE.WebGPURenderer, 'outputColorSpace'>): N {
  // RenderPipeline switches the renderer to linear output while compiling and drawing this pass.
  const outputColorSpace = renderer.outputColorSpace
  return Fn((_: unknown[], builder: N) => postDisplayMappingNode(hdr, toneMap, outputColorSpace, builder))()
}

/** Fully resolved preset values, including player overrides. Undefined falls back to the live value. */
export interface PostGraphPreset {
  shed?: boolean
  tier: PostTier
  level: QualityLevel
  value(id: string): ParamValue | undefined
}

/**
 * Shared 1x1 RedFormat white fallback textures bound to scenePass's AO and contact context slots
 * during `shedOfEffects` so Desktop Cinematic/High shed graphs keep the exact same lit-material
 * shader program and ContextNode identity as full-effects graphs (eliminating ~4.8 MB of duplicate
 * lit WGSL compiles during covered warm-up and mid-play post sheds) while skipping prePass, GTAO,
 * and contact-shadow passes. Two distinct DataTexture instances prevent Three.js from folding both
 * slots into one uniform binding.
 */
function makeWhiteTex(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([255]), 1, 1, THREE.RedFormat, THREE.UnsignedByteType)
  tex.minFilter = THREE.LinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.needsUpdate = true
  return tex
}
const SHED_AO_WHITE_TEX = makeWhiteTex()
const SHED_CONTACT_WHITE_TEX = makeWhiteTex()
/** The same for Ultra's indirect light: none of it (rgb 0), nothing occluded (a 1) (#882). */
const SHED_GI_TEX = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType)
SHED_GI_TEX.minFilter = SHED_GI_TEX.magFilter = THREE.LinearFilter
SHED_GI_TEX.needsUpdate = true
function makeWhiteTexNode(tex: THREE.DataTexture): N {
  return texture(tex, uv())
}

interface GraphSpec {
  glassOnly: boolean
  key: string
  tier: PostTier
  glowOn: boolean
  /** The glow reads which pixels show an opening's sky (glowMark.ts): only once an opening has stood this session. */
  glowMarks: boolean
  /** 1x1 sun visibility probe: active whenever shafts, flare, or sun glare is enabled (#151). */
  sunProbeOn: boolean
  /** Quarter/half-res god-ray mask and radial blur passes: active only when post.shafts > 0. */
  shaftsOn: boolean
  /** post.shaftRework: the cascaded shafts of issue 360 in place of the shipped burst. */
  shaftRework: boolean
  flareOn: boolean
  /** Warm reworked lens flare look (follows post.shaftRework even when post.shafts == 0). */
  flareRework: boolean
  aoOn: boolean
  aoStub: boolean
  aoGtvbao: boolean
  aoScale: number
  focusScale: number
  focusOn: boolean
  light: THREE.DirectionalLight | null
  contactStubLight: THREE.DirectionalLight | null
  toneMap: THREE.ToneMapping
  /** post.shadowToe above 0: the grade eases its darkest tones by day. */
  toeOn: boolean
  debug: number
  giOn: boolean
  /** Ultra's effects shed: its lit shaders keep their indirect light slot, bound to SHED_GI_TEX. */
  giStub: boolean
  cloudsOn: boolean
  cloudScale: number
  cloudSteps: number
  /** post.cloudLook and its shadow samples: 0 is the one layer as shipped. */
  cloudLook: number
  /** sky.paintedDeck as built into the sun mask's cloud field, and its clock (paintedDeckBuildId): 0 is the dome's own noise. */
  paintedDeck: number
  cloudHighRes: boolean
  cloudTemporal: boolean
  cloudChromaClamp: boolean
  cloudAdaptive: boolean
  /** post.cloudSun and post.cloudGround over 0 (#1053): the march is built with the sky's own sun, and with the sunlit ground's light on bases. */
  cloudSkySun: boolean
  cloudGroundLight: boolean
  cloudBeforeTaau: boolean
  cloudLightTaps: number
  /** post.cloudShape (#954), 0 the march as it was. A graph of its own from 1 up. */
  cloudShape: number
  /** post.cloudSoftEdge over 0 (#859), where the march draws a shape in the outline: it is built with see-through edges. */
  cloudSoftEdge: boolean
  /** The clock the clouds' noise turns over on, the march's look 2 and the sun mask's dome (#954, weatherStateNodes.ts sharedTurnKey): '' is the page's own. */
  cloudClock: string
  /** Volumetric fog march steps (0 is off) and its resolution scale. */
  fogSteps: number
  fogScale: number
  /** Slabs of the froxel volume (froxelFog.ts): 0 off. */
  froxelSlices: number
  froxelSun: boolean
  /** Who draws the added mist (weather/mistLayer.ts): 0 the volume, as shipped. */
  froxelMist: MistMatch
  /** Headlight beams summed exactly in place of the volume's own (beamSum.ts, #860). */
  beamSum: boolean
  temporalOn: boolean
  aaMode: number
  velocityMrt: boolean
  taauScale: number
  sharpenOn: boolean
  motionOn: boolean
  composeOn: boolean
}

function postValue<T extends ParamValue>(param: Param<T>, preset?: PostGraphPreset): T {
  return (preset?.value(param.def.id) ?? param.value) as T
}

interface GraphScope {
  renderer: THREE.WebGPURenderer
  backend: THREE.WebGPURenderer['backend']
  context: unknown
  device: unknown
  scene: THREE.Scene
  camera: THREE.Camera
}

interface Built {
  glass?: ReturnType<GlassPost['build']>
  key: string
  tier: PostTier
  targets: THREE.RenderTarget[]
  /** Quarter resolution shaft targets: skipped entirely while the sun is out of view. */
  maskTex: N | null
  /** How much of the sun's disc is seen, one texel (glare and flare). */
  sunSeenTex: N | null
  raysTex: N | null
  /** The reworked shafts' first radial blur, which raysTex reads (post.shaftRework). */
  raysFirstTex: N | null
  /** Both blur passes sleep when the lens is wholly in air. */
  focusHorizontal: N | null
  focusTex: N | null
  mantaFocus?: ReturnType<typeof mantaFocusPass>
  /** Volumetric fog march and bilateral filters: sleep underwater, on airless worlds, or when faded out. */
  fogMarched: N | null
  fogAveraged: N | null
  fogVolume: N | null
  /** Ambient occlusion and contact shadow nodes, for their live settings. */
  aoNode: N | null
  aoFilterNode: BilateralAONode | null
  sssNode: N | null
  giNode: N | null
  /** The filtered indirect light and its occlusion, as the lit shaders read it. */
  giTex: N | null
  temporalNode: N | null
  hasVelocityMrt: boolean
  froxelFog?: FroxelFogNode
  cloudHistory?: CloudTemporal
  cloudPasses: Array<{ autoUpdate: boolean; textureNeedsUpdate: boolean }>
  /** True when CloudBackdrop paints open-sky fog banks before transparents, so AlienSkyMesh skips them (#1048). */
  backdropSkyBanks: boolean
  clouds: boolean
  worldRevision: number
  scenePass: ReturnType<typeof pass>
  pipeline: THREE.RenderPipeline
  disposables: Array<{ dispose?(): void }>
}

/**
 * Whether a frame took so long that the previous picture is no longer trusted (#824). Never under a quarter
 * second, the rule before the setting existed, and a time that is not a number is treated as a gap.
 */
export function historyGapExceeded(dt: number, limit: number): boolean {
  const most = Number.isFinite(limit) ? Math.max(0.25, limit) : 0.25
  return !(dt <= most)
}

export class PostChain {
  private built: Built | null = null
  private readonly standby = new Map<string, Built>()
  private ditherFrame = 0
  private readonly ditherScratch = { x: 0, y: 0 }
  private readonly shedKeys = new Map<QualityLevel, string>()
  private readonly presetKeys = new Map<QualityLevel, string>()
  private lastPruneLevel: QualityLevel | undefined
  private lastPruneKeysSize = -1
  private readonly sharedAoTexNode: N = makeWhiteTexNode(SHED_AO_WHITE_TEX)
  private readonly sharedContactTexNode: N = makeWhiteTexNode(SHED_CONTACT_WHITE_TEX)
  private readonly sharedGiTexNode: N = makeWhiteTexNode(SHED_GI_TEX)
  private readonly sharedVelocity = new CurvedVelocity()
  private readonly sharedVelocityMrt: N = mrt({ output, velocity: nodeObject(this.sharedVelocity) })
  private readonly sharedNormalsMrt: N = mrt({ output: normalView })
  // The bounce light tests brightness plus alpha, so the mark a crack's ice writes there (WATER_MARK) would put its light out.
  private readonly sharedGiMrt: N = mrt({ output: vec4(output.rgb, 1), normal: normalView })
  private readonly sharedSceneContextCache = new Map<string, { ctx: N; contactTex: N | null }>()
  private readonly sharedMergedContextCache = new Map<string, N>()
  private readonly rideOverlay = new RideHullOverlayPass()
  private readonly vehicleSsr = new VehicleSsrPass()
  private readonly liveSpec: GraphSpec = {
    glassOnly: false, key: '', tier: 'off', glowOn: false, glowMarks: false, sunProbeOn: false, shaftsOn: false, shaftRework: false, flareOn: false, flareRework: false,
    aoOn: false, aoStub: false, aoGtvbao: false, aoScale: 0.5, focusScale: 0.5, focusOn: false, light: null, contactStubLight: null, toneMap: THREE.ACESFilmicToneMapping, toeOn: false,
    debug: 0, giOn: false, giStub: false, cloudsOn: false, cloudScale: 0.5, cloudSteps: 24, cloudLook: 0, paintedDeck: 0,
    cloudHighRes: false, cloudTemporal: false, cloudChromaClamp: false, cloudAdaptive: false, cloudSkySun: false, cloudGroundLight: false, cloudBeforeTaau: false, cloudLightTaps: 3, cloudShape: 0, cloudSoftEdge: false, cloudClock: '', fogSteps: 0, fogScale: 0.3, froxelSlices: 0, froxelSun: false, froxelMist: 0, beamSum: false, temporalOn: false, aaMode: 0, velocityMrt: false, taauScale: 1,
    sharpenOn: false, motionOn: false, composeOn: false,
  }
  private scope: GraphScope | null = null
  private generation = 0
  private disposed = false
  private warming = false
  private covered = false
  private warmPreset: PostGraphPreset | undefined
  /** A successful full draw owns this destination until the current pose callback returns.
   * Null is a direct canvas destination; undefined has not yet established a target. */
  private warmGraph: Built | null | undefined
  private volumetricCloudsActive = false
  /** One-way session latches: once a higher level compiles lit scene shaders with AO, contact shadow,
   * or velocity MRT slots, keep those slots present across uncovered Auto drops so zero lit shaders recompile (#408). */
  private aoStubEverOn = false
  private contactStubEverOn = false
  private velocityMrtEverOn = false
  /** The same for the glow's read of an opening's marks: taking the world arch away builds no glow in play (#993). */
  private glowMarksEverOn = false
  /**
   * One-way downward-drop graph latch (#408): once a live (non-preset, non-shed) graph compiles
   * at quality level `H`, downward quality steps (`activeLevel < H`, e.g. 4 -> 3 -> 2 -> 1) reuse
   * that compiled graph shape instead of rebuilding RTT passes and RenderPipeline mid-drive, while
   * runtime uniforms and RTT gates sleep every disabled stage (`0` GPU passes, `0` stale artifacts).
   */
  private latchedDropSpec: GraphSpec | null = null
  private latchedDropLevel: QualityLevel | -1 = -1
  private latchedDropColorSpace: string | null = null
  private latchedDropFlatGlass = false
  private latchedDropProfile: QualityProfile | null = null
  private glassActive = false
  private glassReleasedReason: string | null = null
  private prePassWanted = true
  private froxelWanted = true
  private coveredDraws = 0
  private activations = 0
  private restoredTargets = 0

  /**
   * Attachment texels describe logical dormant sizes. Restored targets counts the targets
   * enlarged by the first live draw after activation, excluding passes gated off that frame.
   */
  get reuseStats() {
    const targets = [...this.standby.values()].flatMap(graph => graph.targets)
    const dormantAttachmentTexels = targets.reduce((total, target) =>
      total + target.width * target.height * (target.textures.length + Number(target.depthBuffer || !!target.depthTexture)), 0)
    return {
      coveredDraws: this.coveredDraws,
      activations: this.activations,
      restoredTargets: this.restoredTargets,
      dormantGraphs: this.standby.size,
      dormantTargets: targets.length,
      dormantAttachmentTexels,
    }
  }
  /** Times a pipeline has been built, for checks. */
  builds = 0
  /** Camera discontinuities and covered draws that discarded active temporal history. */
  historyResets = 0
  /** The fade between the dome's clouds and the march across a level step (#954, cloudHandover.ts). */
  readonly cloudHandover = new CloudHandover()
  /** The same fade for the mist volume, stepped in the same frame, so cloud and mist cross a level together. */
  readonly mistHandover = new CloudHandover(false)
  /**
   * Times the march had to leave the picture in one frame while it still showed: a cut the fade could not cover.
   * One asked for is not counted: behind the settings veil, in a new world, or through skipHandovers.
   */
  cloudHandoverCuts = 0
  /** skipHandovers was called since the last frame drawn. */
  private handoversSkipped = false
  /** The tier the last frame used, for checks and the lab. */
  tier: PostTier = 'off'

  private readonly vehicleMotion = new VehicleMotion()
  private readonly u = {
    /** Effective volume share. Zero also stops the volume's passes. */
    cloudActive: uniform(0),
    exposure: uniform(1),
    invExposure: uniform(1),
    aspect: uniform(16 / 9),
    invAspect: uniform(9 / 16),
    invScreenSize: uniform(new THREE.Vector2(1 / 1920, 1 / 1080)),
    xray: uniform(0),
    sanctuaryFlash: uniform(0),
    /** Mushroom-contact psychedelic trip (strength 0..1, continuous elapsed seconds) (#801). */
    mushroomTrip: uniform(new THREE.Vector2(0, 0)),
    sunUv: uniform(new THREE.Vector2(0.5, 0.3)),
    sunVis: uniform(0),
    bloom: uniform(0.5),
    bloomThreshold: uniform(3),
    bloomRadius: uniform(0.4),
    bloomChroma: uniform(0),
    bloomKnee: uniform(0.01),
    bloomAnamorphic: uniform(0),
    shafts: uniform(0.7),
    shaftLength: uniform(0.75),
    shaftHaze: uniform(0.35),
    shaftReach: uniform(0.05),
    invShaftReach: uniform(1 / 0.05),
    /** Share of the ridge's shade with the sun's disc covered (x), and what plain view of it adds (y) (#823). */
    shadeSeen: uniform(new THREE.Vector2(1, 0)),
    /** How far this frame moves the eased reading of the disc: x as it is covered, y as it comes out (sunGlare.ts coveredSunStep). */
    seenStep: uniform(new THREE.Vector2(1, 1)),
    /** Swing at a fully edged path (post.gapShafts times post.gapContrast). */
    gapGain: uniform(1),
    /** Share of the forward glow the rays carry at this sun height (skyMath.rayGlowShare). */
    rayShare: uniform(0),
    /** Share of the sky's own light the rays also move (post.rayFill). */
    rayFill: uniform(0),
    flare: uniform(0.5),
    /** Share of the light round the sun lost when its disc is covered (post.sunGlare, faded). */
    glare: uniform(0),
    glareReach: uniform(0.3),
    negInvGlareReach: uniform(-1 / 0.3),
    gain: uniform(new THREE.Vector3(1, 1, 1)),
    lift: uniform(new THREE.Vector3(0, 0, 0)),
    contrast: uniform(0),
    saturation: uniform(1),
    /** post.shadowToe as it applies now: 0 at dusk, by night and deep in a cave. */
    toe: uniform(0),
    /** Low-sun Mars highlight blue-chroma preservation weight (0 off Mars and at midday; #493). */
    blueHaloPreserve: uniform(0),
    vignette: uniform(0.3),
    grain: uniform(0.35),
    sharpen: uniform(0),
    seed: uniform(0),
    ditherOffset: uniform(new THREE.Vector2()),
    heat: uniform(0.6),
    time: uniform(0),
    // Camera, for rebuilding positions from depth (three's camera nodes describe the post
    // quad's camera inside the pipeline, so the scene camera is passed in by hand).
    projInv: uniform(new THREE.Matrix4()),
    camWorld: uniform(new THREE.Matrix4()),
    camPos: uniform(new THREE.Vector3()),
    invVehicleView: uniform(this.vehicleMotion.invVehicleView),
    prevVehicleClip: uniform(this.vehicleMotion.prevVehicleClip),
    vehicleHalfExtents: uniform(this.vehicleMotion.halfExtents),
    motionDepthBias: uniform(0),
    prevClipFromView: uniform(new THREE.Matrix4()),
    motionAmount: uniform(0),
    /** Murk focus strength this frame: post.underwaterFocus, faded, times how far the lens is in water. */
    focus: uniform(0),
    /** Volumetric fog shown this frame: the post fade times how far the lens is out of any liquid. */
    fog: uniform(0),
    focusSplit: uniform(0),
    /** (focusNear, invFocusSpan, focusSubjectCore, invFocusSubjectSpan) precomputed on CPU. */
    focusParams: uniform(new THREE.Vector4(6, 1 / 14, 0, 1000)),
    /** Metres of water above the lens, where a rising sight line leaves the water. */
    focusDepth: uniform(0),
    /** smooth01(0, 35, focusDepth) * 0.13 precomputed on CPU for applyLensWater. */
    opticsDepthFade: uniform(0),
    optics: uniform(0),
    /**
     * The film at the waterline (water.meniscusBlur, water.meniscusWidth), pixels at
     * REFERENCE_HEIGHT: (blur reach, soft edge). The reach is 0 unless the lens is split by a
     * surface this frame, and then the composite's branch is one uniform compare.
     */
    meniscus: uniform(new THREE.Vector2(0, 10)),
    invMeniscusWidth: uniform(0.1),
    /** Screen direction (uv, y down) in which height above the surface grows: across the line. */
    meniscusAcross: uniform(new THREE.Vector2(0, -1)),
    /** Film detail, ripple phase, clear sunlight, drain progress. */
    lensFilm: uniform(new THREE.Vector4(0, 0, 0, 0)),
    /** Local underwater scatter and available sky light. */
    filmLight: uniform(new THREE.Vector4()),
    /** The watched vehicle in the camera's space, and its guard radius (0 with none). */
    focusSubject: uniform(new THREE.Vector4(0, 0, -1, 0)),
    /** 1 while screen-space AO (GTAO) is active; 0 skips the AO texture fetch when shed or faded. */
    aoActive: uniform(1),
    /** 1 while contact shadows are active above low sun; 0 skips the march and the 4-tap opaque lookup. */
    contactActive: uniform(1),
    /** 1 while Ultra SSGI/AO applies to scenePass; 0 skips background GI/AO bleed during Ride hull isolation (#782). */
    giActive: uniform(1),
    motionNear: uniform(P.postMotionNear.value),
    motionMax: uniform(P.postMotionMax.value),
  }
  private readonly prevView = new THREE.Matrix4()
  private readonly prevProj = new THREE.Matrix4()
  private readonly prevPos = new THREE.Vector3()
  private readonly prevOrientation = new THREE.Quaternion()
  private prevCameraMode?: ParamValue
  private hasPrev = false
  /** 0 to 1, jumps to 1 when the watched vehicle goes under and decays over about 0.7 s. */
  private lastAt = 0
  /** Seconds since the last frame, and whether the view was cut, for what eases over time. */
  private frameDt = 0
  private viewCut = true
  /** The graph whose sun probe ran last frame: its eased reading is only good from one frame to the next. */
  private seenGraph: Built | null = null
  private readonly grade: Grade = { gain: [1, 1, 1], lift: [0, 0, 0], contrast: 0, saturation: 1 }
  private readonly gradeOpts = { contrast: 0, saturation: 0, warmth: 0 }
  private readonly godRayTuning: GodRayTuning = { amount: 0, air: 0, beams: 1, corona: 1, warmth: 1, shade: 1, ceiling: 1, length: 0.9, physical: null }
  private readonly godRayFrameBuf: GodRayFrame = {
    strength: 0, tint: [1, 1, 1], core: [0, 1], wide: [0, 1], mie: [0, 0],
    warm: 0, lift: 0, shade: 0, cap: 1, cloudPower: 1, spread: 0, length: 0.9, falloff: 0.3,
  }
  private lastSceneLook?: Look
  private lastGradeLook = NaN
  private lastGradeContrast = NaN
  private lastGradeSaturation = NaN
  private lastGradeWarmth = NaN
  private readonly tmp = new THREE.Vector3()
  private readonly forward = new THREE.Vector3()
  private readonly drawSize = new THREE.Vector2()
  private terrainKindParam: Param<ParamValue> | undefined
  private terrainLookParam: Param<ParamValue> | undefined
  private seaKindParam: Param<ParamValue> | undefined
  private terrainDryParam: Param<ParamValue> | undefined
  private worldSeedParam: Param<ParamValue> | undefined
  // Several settings can change between draws, including a round trip to the same world.
  private worldRevision = 0
  private readonly stopWorldHistory = params.onChange(id => {
    if (id === 'world.seed' || id === 'terrain.kind' || id === 'terrain.planetSize' || id === 'world.curve') this.worldRevision++
  })
  private cachedSunLight: THREE.DirectionalLight | null = null
  private cachedSunScene: THREE.Scene | null = null
  /** The sky, whose near-sun forward glow the sunburst modulates. */
  private sky: AlienSkyMesh | null = null
  private screenFade = 0
  /**
   * The object the camera watches, which the murk focus keeps sharp with what is drawn round it
   * (FOCUS_SUBJECT_RADIUS). Unset, or returning null, nothing is guarded.
   */
  focusSubject: (() => THREE.Object3D | null) | null = null
  playerVehicle: (() => import('../../vehicles/Vehicle').Vehicle) | null = null
  /** The liquid the lens was last in was lava: the murk focus is water's alone. */
  private lensInLava = false
  private readonly reducedMotion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null
  /** The burst's frame round the sun, shared in shape with the sky's cheap rays. */
  private readonly burst = createBurstUniforms()
  /** The reworked shafts' look this frame (godRays.ts). */
  private readonly godRays = createGodRayUniforms()
  private burstClock = 0

  setCovered(covered: boolean): void {
    this.covered = covered
    if (this.glass) this.glass.covered = covered
  }
  /** The drawn graph's scene pass sample count (0 under temporal AA), or null before one is built. */
  sceneSamples(): number | null { return this.built?.scenePass?.renderTarget?.samples ?? null }
  drawnSceneTarget() { return this.drewGraph ? this.built?.scenePass?.renderTarget ?? null : null }
  /** The scene pass colour this frame's graph drew, or null when the frame did not go through a graph (?frameProbe=1, core/frameProbe.ts). */
  drawnSceneTexture(): THREE.Texture | null { return this.drawnSceneTarget()?.texture ?? null }
  /** The graph used for the live scene, excluding parked and warm-up graphs. */
  get activeGraphKey(): string { return this.drewGraph && this.built ? this.built.key : 'off' }
  get drawnPostTier(): PostTier { return this.drewGraph && this.built ? this.built.tier : 'off' }
  /** The actual scene-pass identity used to prepare vehicles. Direct draws use the renderer itself. */
  get vehicleWarmContext(): object | null { return this.built?.scenePass ?? null }
  /** A visible vehicle uses render objects owned by the full post graph. Three keys
   * render contexts on nesting depth as well as camera, attachments and MRT, so
   * a direct PassNode draw cannot prepare a vehicle for its eventual scene draw. */
  drawCoveredVehicle(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera): boolean {
    if (this.disposed || (renderer as unknown as GuardedRenderer)._isDeviceLost ||
        this.scope?.renderer !== renderer || this.scope.scene !== scene || this.scope.camera !== camera ||
        this.scope.backend !== renderer.backend || this.scope.device !== (renderer.backend as { device?: unknown } | undefined)?.device) return false
    if (this.warming ? this.warmGraph === undefined : this.tier !== 'off' && !this.drewGraph) return false
    this.render(renderer, scene, camera)
    return true
  }
  private drewGraph = false
  private lastShaftReach = Number.NaN
  private lastGlareReach = Number.NaN
  private cleanFrame = false
  private cleanDraw = <T>(draw: () => T): T => {
    this.cleanFrame = true
    try { return draw() } finally { this.cleanFrame = false }
  }
  get withoutGlass() { return this.glass ? this.cleanDraw : undefined }

  constructor(private readonly host: PostChainHost, private readonly sun: SunSource, private glass?: GlassPost) {}

  attachGlass(glass: GlassPost) { this.glass = glass }
  get glassPrepared() { return !!this.built?.glass }

  private isWebGPU(renderer = this.scope?.renderer): boolean {
    return Boolean((renderer?.backend as { device?: unknown } | undefined)?.device)
  }

  /** A post setting may select a parked graph, or a new one needing the Applying veil. */
  get selectedGlassPrepared(): boolean {
    if (!this.scope || !this.glass || !glassShaderSelected(this.isWebGPU())) return false
    const tier = P.postOn.value ? postTier({ on: true, tier: this.host.quality.postTier ?? 'full',
      shed: 1 - Math.min(1, Math.max(0, this.host.quality.postBudget ?? 1)) }) : 'base'
    if (tier === 'off') return false
    const key = this.describeGraph(this.scope.renderer, this.scope.scene, tier).key
    return !!(this.built?.key === key ? this.built : this.standby.get(key))?.glass
  }

  /** Exact post context for covered draw deduplication. Also records equivalent preset levels. */
  coveredVariantKey(preset: PostGraphPreset): string | undefined {
    const scope = this.scope
    if (!scope) return undefined
    const tier = this.coveredTier(preset)
    const key = tier === 'off' ? 'off' : this.describeGraph(scope.renderer, scope.scene, tier, preset).key
    this.rememberPreset(preset.level, key, preset.shed)
    return key
  }

  hasRenderPreset(preset: PostGraphPreset): boolean {
    const scope = this.scope
    if (!scope) return false
    const tier = this.coveredTier(preset)
    const key = tier === 'off' ? 'off' : this.describeGraph(scope.renderer, scope.scene, tier, preset).key
    if (this.presetKeys.get(preset.level) !== key) return false
    if (key === 'off') return true
    const graph = this.built?.key === key ? this.built : this.standby.get(key)
    return !!graph && (!this.glass || !glassShaderSelected(this.isWebGPU(), preset.level) || !!graph.glass)
  }

  /** Whether applying the live post settings (optionally at `shedOverride`) requires building a cold graph. */
  needsLiveBuild(shedOverride?: number): boolean {
    const scope = this.scope
    if (!scope) return false
    const budget = this.host.quality.postBudget
    const shed = shedOverride ?? (1 - Math.min(1, Math.max(0, budget ?? 1)))
    const qualityTier = this.host.quality.postTier ?? 'full'
    const glassOnly = !P.postOn.value && !!this.glass && glassShaderSelected(this.isWebGPU())
    const tier = glassOnly ? 'base' : postTier({ on: P.postOn.value, tier: qualityTier, shed })
    if (tier === 'off') return false
    const spec = this.describeGraph(scope.renderer, scope.scene, tier)
    if (this.built?.key === spec.key && !this.needsCoveredGlass(this.built, spec)) return false
    const hit = this.standby.get(spec.key)
    return !(hit && !this.needsCoveredGlass(hit, spec))
  }

  /** Submit one production draw under the target post graph, including on a graph cache hit. */
  async warmCovered(warm: Pick<CoveredWarm, 'draw' | 'yieldFrame'>, preset: PostGraphPreset): Promise<void> {
    if (this.disposed) return
    if (this.warming) throw new Error('Post graph warm is already in progress')
    this.warming = true
    const generation = this.generation
    try {
      await warm.yieldFrame('Preparing post effects')
      if (this.disposed || this.generation !== generation) return
      this.warmPreset = preset
      const drewLive = this.drewGraph
      try { warm.draw() } finally {
        this.finishWarmGraph()
        this.drewGraph = drewLive
      }
    } finally {
      this.warmPreset = undefined
      this.warming = false
    }
  }

  render(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera, _frameMs?: number): void {
    this.drewGraph = false
    if (this.disposed) {
      renderer.render(scene, camera)
      return
    }
    if ((renderer as unknown as GuardedRenderer)._isDeviceLost) {
      if (this.scope) {
        this.release()
        this.scope = null
        this.glass?.release('graphics context lost; using Glass')
      }
      return
    }
    this.bindScope(renderer, scene, camera)
    if (this.warmPreset) {
      this.renderCovered(renderer, scene, camera, this.warmPreset)
      return
    }
    const budget = this.host.quality.postBudget
    const shed = 1 - Math.min(1, Math.max(0, budget ?? 1))
    const level = this.host.quality.getQualityState?.().level
    const qualityTier = this.host.quality.postTier ?? 'full'
    const glassOnly = !P.postOn.value && !!this.glass && glassShaderSelected(this.isWebGPU(renderer), level)
    const tier = glassOnly ? 'base' : postTier({ on: P.postOn.value, tier: qualityTier, shed })
    // The quality level owns which effects exist, through their strengths. Tier only
    // separates the look alone (base) from a chain that draws effects (lite, full).
    const effects = drawsEffects(tier)
    this.tier = tier
    // Anything the governor could shed: everything but the colour look itself. Sun rays count
    // only where the level draws them here; at Minimal and Low the sky draws its cheap form,
    // which nothing sheds.
    const levelEffects = drawsEffects(qualityTier)
    this.reportActive(tier !== 'off' && (
      P.postTemporal.value || P.postAAMode.value > 0 || (levelEffects && P.postTaauPreset.value)
      || P.postBloom.value > 0 || (levelEffects && P.postShafts.value > 0) || P.postFlare.value > 0
      || P.postAO.value > 0 || P.postContact.value > 0 || P.postMotionBlur.value > 0
      || P.postGI.value > 0 || P.postClouds.value > 0 || P.postUnderwaterFocus.value > 0
      || (levelEffects && P.postFroxelSun.value > 0 && P.postFroxelFog.value > 0 && P.postFroxelSlices.value > 0)
      || (P.postVolumetricFog.value > 0 && P.postVolumetricFogSteps.value > 0)
    ))
    const fade = tier === 'base' || tier === 'off' ? 0 : 1 - shed
    // Sun rays, lens flare and their passes are light through air. With the camera in water or
    // lava they would draw the sky's glow through the medium as hard white spokes (the owner,
    // v26.11.1713, on an iPhone at the bed of a desert lake). They fade out over the first part
    // of the scene fog's own eased crossing, so they are gone before the medium is thick and
    // come back as the lens clears the surface: no pop, and nothing is drawn below.
    // With the lens at a surface the medium is decided per pixel (drawnSurface.ts screenMedium):
    // the rays are drawn unless the whole near plane is in the liquid, and stop at the waterline.
    const cover = lensCoverNow(camera as THREE.PerspectiveCamera)
    const dry = rayDryness(cover === null ? underwaterAmountForCamera(camera) : cover === 'under' ? 1 : 0, RAY_WET_FADE)
    const sunVis = this.updateSun(camera, renderer) * dry
    // The rays: drawn here as far as the sun is on screen and post effects are not faded, and
    // by the sky's cheap form for the rest, so the two always add to the set strength in open
    // sky. Minimal and Low, a shed post budget and a sun off screen all get the sky's rays.
    // The shaft passes are only redrawn while the sun is lit for them (sunVis, see render's end);
    // drawing the burst from a mask that is not being redrawn shows the last daylight frame's
    // rays after sunset. Fade the pass with the same visibility, before it stops redrawing.
    const shaftShare = effects && P.postShafts.value > 0 ? fade * this.screenFade * smooth01(0.001, 0.05, sunVis) : 0
    this.updateBurst(camera, P.postShafts.value * (1 - shaftShare) * dry)
    if (tier === 'off') {
      this.plainLook()
      this.glass?.release(!P.postOn.value ? 'post effects off' : 'post budget shed')
      this.glassActive = false
      this.glassReleasedReason = null
      if (!this.isAutoDropEligible()) this.resetLatchedDrop()
      if (qualityTier === 'off' && level !== undefined) {
        this.rememberPreset(level, 'off')
        this.pruneStandby(level)
        const previous = this.built
        this.built = null
        if (previous) this.retire(previous)
        this.setGraphEffectsActive(false)
        this.cloudHandover.reset()
        this.mistHandover.reset()
      } else if (this.built || this.standby.size) {
        this.clearGraphs()
      }
      this.syncSkyBanks(false)
      renderer.render(scene, camera)
      if (this.covered) this.rideOverlay.warmFallback(renderer)
      else this.rideOverlay.renderFallback(renderer, scene, camera)
      return
    }
    const profile = resolvedQualityProfile()
    if (this.latchedDropProfile !== null && this.latchedDropProfile !== profile) {
      this.resetLatchedDrop()
    }
    const spec = this.describeGraph(renderer, scene, tier)
    const { shaftsOn } = spec
    // A shed frame uses base temporarily. Keep the current level's full-budget graph eligible.
    this.rememberPreset(level, spec.key, tier !== qualityTier)
    this.pruneStandby(level)
    const reusing = this.activateGraph(renderer, scene, camera, spec)
    if (level !== undefined && level >= 1 && shed < 1 && this.built && spec.debug === 0 && !spec.glassOnly) {
      if (this.latchedDropLevel < 0 || level >= this.latchedDropLevel || this.built.key !== this.latchedDropSpec?.key) {
        this.latchedDropSpec = { ...spec }
        this.latchedDropLevel = level
        this.latchedDropColorSpace = renderer.outputColorSpace
        this.latchedDropFlatGlass = flatShaderSelected(this.isWebGPU(renderer), level)
        this.latchedDropProfile = profile
      }
    }
    if (this.built) this.syncTaauScale(this.built, spec)

    const u = this.u
    const expVal = Math.max(1e-4, renderer.toneMappingExposure)
    u.exposure.value = expVal
    u.invExposure.value = 1 / expVal
    u.sunVis.value = sunVis
    u.bloom.value = P.postBloom.value * fade
    u.bloomThreshold.value = P.postBloomThreshold.value
    u.bloomRadius.value = P.postBloomRadius.value
    u.bloomChroma.value = P.postBloomChroma.value
    u.bloomKnee.value = P.postBloomKnee.value
    u.bloomAnamorphic.value = tier === 'full' ? P.postBloomAnamorphic.value : 0
    u.sharpen.value = effects && spec.sharpenOn ? P.postSharpen.value : 0
    // The burst needs the sun on screen (its openness march aims at it); past 1 it deepens.
    // Reworked shafts are light through air: with none in view (an airless world, space), or none the
    // physical sun's air would light (sunOptics.ts), the amount is 0, so the mask and both blurs are
    // not redrawn and the composite skips them: the pass costs nothing and nothing is built.
    const reworkAir = spec.shaftRework ? shaftAir(atmoLive.on > 0 ? atmoLive.air : this.sun.clouds?.atmosphere ?? 1) : 1
    const physicalAir = spec.shaftRework && sunOpticsLive.on > 0 ? sunOpticsLive.optics : null
    const airLit = reworkAir > 0 && (!physicalAir || physicalAir.shafts > 0)
    const eclOpen = eclipseLive.glareScale
    const eclDiamond = Math.max(eclOpen, eclipseLive.diamondRing * 0.6)
    const shaftAmount = shaftsOn && airLit ? P.postShafts.value * shaftShare * dry * eclOpen : 0
    u.shafts.value = shaftAmount
    u.shaftLength.value = P.postShaftLength.value
    u.shaftHaze.value = P.postShaftHaze.value
    const shaftReachVal = Math.max(1e-4, P.postShaftReach.value)
    if (shaftReachVal !== this.lastShaftReach) {
      this.lastShaftReach = shaftReachVal
      u.shaftReach.value = shaftReachVal
      u.invShaftReach.value = 1 / shaftReachVal
    }
    u.gapGain.value = P.postGapShafts.value * P.postGapContrast.value
    if (spec.shaftRework) {
      // Light through air: none above the planet's air or on a world without any.
      const gt = this.godRayTuning
      gt.amount = shaftAmount
      gt.air = reworkAir
      gt.beams = P.postShaftBeams.value
      gt.corona = P.postShaftCorona.value
      gt.physical = physicalAir
      gt.shade = P.postShaftShade.value
      // The disc's reading means nothing once the sun is off the frame, so what it adds fades with the sun.
      const covered = shaftShadeShareCpu(P.postShaftShadeCovered.value, 0)
      ;(u.shadeSeen.value as THREE.Vector2).set(covered, (1 - covered) * this.screenFade)
      gt.length = P.postShaftLength.value
      writeGodRayFrame(this.godRays, godRayFrame(godRayStyle(P.postShaftStyle.value), this.sun.sunDirection.y, gt, this.godRayFrameBuf), godRayTaps(spec.tier))
    }
    // Ghosts and streak belong to a low sun; overhead they read as smudges on the ground.
    u.flare.value = P.postFlare.value * fade * dry * (0.25 + 0.75 * lowSunAmount(this.sun.sunDirection.y)) * eclDiamond
    // The glare's disc reading is only redrawn while the sun is lit (below), so it fades with
    // the same visibility the shafts use and is never read stale.
    const air = this.sun.clouds ? Math.min(1.5, Math.max(0, this.sun.clouds.atmosphere)) : 1
    u.glare.value = P.postSunGlare.value * air * fade * dry * this.screenFade * smooth01(0.001, 0.05, sunVis) * eclDiamond
    const glareReachVal = Math.max(1e-4, P.postSunGlareReach.value)
    if (glareReachVal !== this.lastGlareReach) {
      this.lastGlareReach = glareReachVal
      u.glareReach.value = glareReachVal
      u.negInvGlareReach.value = -1 / glareReachVal
    }
    const kindParam = this.terrainKindParam ?? (this.terrainKindParam = params.get('terrain.kind'))
    const lookParam = this.terrainLookParam ?? (this.terrainLookParam = params.get('terrain.look'))
    const kindVal = kindParam?.value
    u.blueHaloPreserve.value = blueHaloPreserveStrength(lookParam?.value, skyMarsRealism.value, this.sun.sunDirection.y)
    const sceneLook = lookForScene(kindVal, lookParam?.value, P.postBiomeLooks.value)
    const postLook = P.postLook.value
    const postContrast = P.postContrast.value
    const postSaturation = P.postSaturation.value
    const postWarmth = P.postWarmth.value
    if (
      sceneLook !== this.lastSceneLook
      || postLook !== this.lastGradeLook
      || postContrast !== this.lastGradeContrast
      || postSaturation !== this.lastGradeSaturation
      || postWarmth !== this.lastGradeWarmth
    ) {
      this.lastSceneLook = sceneLook
      this.lastGradeLook = postLook
      this.lastGradeContrast = postContrast
      this.lastGradeSaturation = postSaturation
      this.lastGradeWarmth = postWarmth
      this.gradeOpts.contrast = postContrast
      this.gradeOpts.saturation = postSaturation
      this.gradeOpts.warmth = postWarmth
      const g = gradeFor(sceneLook, postLook, this.gradeOpts, this.grade)
      ;(u.gain.value as THREE.Vector3).set(g.gain[0], g.gain[1], g.gain[2])
      ;(u.lift.value as THREE.Vector3).set(g.lift[0], g.lift[1], g.lift[2])
      u.contrast.value = g.contrast
      u.saturation.value = g.saturation
      // The cave walls' minimum is held on screen through this grade (#715, skyAccessParams.ts).
      liveGrade.gain = 0.2126 * g.gain[0] + 0.7152 * g.gain[1] + 0.0722 * g.gain[2]
      liveGrade.lift = 0.2126 * g.lift[0] + 0.7152 * g.lift[1] + 0.0722 * g.lift[2]
      liveGrade.contrast = g.contrast
    }
    // The minimums read the same curve as the screen, so a cave's stays at its setting while the toe is on (#1080).
    u.toe.value = liveGrade.toe = spec.toeOn ? shadowToeNow(P.postShadowToe.value, this.sun.sunDirection.y, this.sun.openSky) : 0
    if (spec.glassOnly) this.plainLook()
    else liveTone.map = Math.max(0, TONE_MAPS.indexOf(spec.toneMap))
    u.vignette.value = P.postVignette.value
    u.grain.value = P.postGrain.value
    u.seed.value = (u.seed.value + 61.7) % 4096
    const ditherFrame = this.ditherFrame++
    const dOff = temporalDitherOffset(ditherFrame, this.ditherScratch)
    ;(u.ditherOffset.value as THREE.Vector2).set(dOff.x, dOff.y)
    const b = this.built!
    setTemporalDitherActive(Boolean(b.temporalNode && effects), ditherFrame)
    const shedOfEffects = !effects && tier === 'base' && P.postOn.value && drawsEffects(qualityTier)
    // Covered draws still warm the volume. Fair daylight affects only the live draw,
    // leaving the prepared graph and the tier's cloud preference untouched.
    const fairShare = this.covered || P.postCloudLook.value <= 0 ? 1 : 1 - (this.sun.clouds?.fairDomeShare ?? 0)
    const cloudsWanted = (effects || shedOfEffects) && P.postClouds.value > 0 && fairShare > 0
    // The handover (#954): when the level stops or starts asking for the march, its passes stay drawn while
    // its share of the cloud picture fades and the dome takes the rest. The passes are never gated on the
    // share itself: turning them on or off clears history, so a share hovering at an end would blink (#824).
    // HOOK (#954, slice A): when weatherState.ts is in the collector, a change of activeWeather()?.version
    // (a jump in the weather, never its revision) should start a cross-fade here. No import until then.
    // HOOK (#954, slice A): while cloudHandover.fading, the stepped weather map build can be held with
    // update(now, true) so no build work lands inside a fade.
    const newWorld = b.worldRevision !== this.worldRevision
    // Not on a cleared picture history alone: a swap to another graph clears it and the fade must carry on.
    const snap = this.covered || newWorld || this.handoversSkipped
    this.handoversSkipped = false
    const handoverDt = (performance.now() - this.lastAt) / 1000
    const handover = this.cloudHandover.step({
      wanted: cloudsWanted, able: this.cloudsDrawable(b), dt: handoverDt,
      seconds: P.postCloudHandover.value, snap,
    })
    // The mist volume crosses on the same clock. Without the volume's sunlight its picture has no weight to
    // fade: it swaps. At a length of 0 nothing crosses: `froxelWanted`, `u.fog` and the beams below then read
    // the settings and the budget alone, as before #954.
    const crossing = froxelBeamsCross()
    const mistAsked = Number(P.postFroxelFog.value) > 0 && Number(P.postFroxelSlices.value) > 0
    const mist = this.mistHandover.step({
      wanted: mistAsked,
      able: effects && !!b.froxelFog, dt: handoverDt,
      seconds: P.postCloudHandover.value, snap: snap || !spec.froxelSun,
    })
    // A shed budget has already taken the volume out of the picture (`fade`), so it sleeps, and its own fade is
    // forgotten: when the budget comes back the volume is whole at once under that ramp, never later than it.
    if (!effects) this.mistHandover.reset()
    // With a length set the cones draw whatever part of a beam the volume does not show, through a level step
    // and a shed alike. Without one the volume has the whole beam until it stops.
    setFroxelBeamShare(crossing && spec.froxelSun ? fade * mist.share : 1)
    const volumeShare = fairShare * handover.share
    if (this.updateCloudPasses(b, handover.draw)) {
      // Within a fade the passes start and stop at a share of 0, where nothing on screen changes: only the
      // march's own history starts again. Anywhere else the picture changed, and every history goes.
      const quiet = !snap && (handover.faded || (handover.resumed && handover.share <= 0))
      if (quiet) b.cloudHistory?.resetHistory()
      else {
        if (!snap && !handover.draw) this.cloudHandoverCuts++
        this.hasPrev = false
      }
    }
    this.updateCamera(camera as THREE.PerspectiveCamera, effects ? P.postMotionBlur.value * fade : 0)
    // Read camera liquid medium before AO/GI/heat updates so submerged lava suppresses raw AO and air shimmer (#667).
    const lens = cameraMediumFor(camera)
    const submergedNow = cover === null ? underwaterAmountForCamera(camera) : cover === 'above' ? 0 : 1
    if (lens?.kind) this.lensInLava = lens.kind === 'lava'
    else if (submergedNow <= 0) this.lensInLava = false
    const activeLiquidKind: 'water' | 'lava' | null = lens?.kind ?? (submergedNow > 0 ? (this.lensInLava ? 'lava' : 'water') : null)
    const aoLiquidFade = submergedAoFactor(activeLiquidKind, submergedNow, lens?.depth ?? 0)
    const aoStrength = P.postAO.value * fade * aoLiquidFade
    if (b.aoNode) { b.aoNode.radius.value = P.postAORadius.value; b.aoNode.scale.value = aoStrength }
    if (b.giNode) {
      b.giNode.radius.value = P.postGIRadius.value
      b.giNode.giIntensity.value = P.postGI.value * fade
      // SSGINode already computes hemisphere AO in the same raymarch pass; drive its aoIntensity
      // directly instead of running a duplicate GTAONode pass on Ultra.
      b.giNode.aoIntensity.value = aoStrength
    }
    // Contact shadows fade in with the sun's height: at a low sun the long cascaded shadows
    // carry the scene. Below it the strength is zero and the march is skipped (issue 488).
    const sunUp = smooth01(0.25, 0.45, this.sun.sunDirection.y)
    const contactStrength = P.postContact.value * fade * sunUp
    u.aoActive.value = b.aoNode && aoStrength > 0.001 ? 1 : 0
    u.contactActive.value = b.sssNode && contactStrength > 0.001 ? 1 : 0
    u.giActive.value = b.giNode ? 1 : 0
    this.prePassWanted = Boolean(
      (b.aoNode && aoStrength > 0.001)
      || (b.sssNode && contactStrength > 0.001)
      || (b.giNode && (P.postGI.value * fade > 0.001 || aoStrength > 0.001)),
    )
    if (b.sssNode) {
      const n = b.sssNode as ContactShadowNode
      n.strength.value = contactStrength
      n.rayLength.value = P.postContactLength.value
      n.steps.value = Math.round(P.postContactSteps.value)
      n.far.value = P.postContactFar.value
      n.thickness.value = P.postContactThickness.value
      n.normalBias.value = P.postContactBias.value
    }
    // Heat shimmer only rises in air above glowing lava: zero on non-volcanic worlds (including
    // shape-0 Moon & Mars, #1296 P1) and strictly zero while the lens is submerged in lava (#667).
    const seaKindParam = this.seaKindParam ?? (this.seaKindParam = params.get('world.seaKind'))
    const dryParam = this.terrainDryParam ?? (this.terrainDryParam = params.get('terrain.dry'))
    const seaKindVal = seaKindParam?.value
    const lookVal = lookParam?.value
    const dryVal = dryParam?.value
    const hasLava = lookVal === undefined && kindVal === undefined && seaKindVal === undefined
      ? true
      : isFeaturePermitted(
          resolveBiomeContext({
            settings: {
              look: typeof lookVal === 'number' ? lookVal : 0,
              kind: typeof kindVal === 'number' ? kindVal : 0,
              dry: typeof dryVal === 'number' ? dryVal : 0,
            },
            seaKind: typeof seaKindVal === 'number' ? seaKindVal : 1,
          }),
          'weather:lava-heat-shimmer',
        )
    // (A lava bank look may ask for more of it, lavaBanks.ts: a uniform, 1 with lava.bankStyle off.)
    u.heat.value = P.postHeat.value * fade * bankShimmerNow() * heatShimmerFactor(hasLava, activeLiquidKind, submergedNow, cover)
    // Murk focus: water's own, as far as the lens is in it. With the lens at a surface the
    // composite decides per pixel (screenMedium), so the whole-lens share is all or nothing.
    // The lens's liquid is remembered through the eased crossing, when its kind is already null.
    const inWater = this.lensInLava ? 0 : submergedNow
    const focusAmount = effects && spec.focusOn ? P.postUnderwaterFocus.value * fade * inWater : 0
    u.optics.value = effects ? submergedOptics(lens?.kind, lens?.depth ?? 0) * underwaterOptics.value * fade : 0
    u.focus.value = focusAmount
    // The shared atlas applies the lens mask at each output pixel, including a split waterline.
    const froxelWanted = crossing ? mist.draw : effects && mistAsked
    const fogWanted = !froxelWanted && effects && Number(P.postVolumetricFog.value) > 0 && Number(P.postVolumetricFogSteps.value) > 0
    this.froxelWanted = froxelWanted
    u.fog.value = froxelWanted && spec.froxelSun && cover !== 'under' ? (crossing ? fade * mist.share : fade) : 0
    if (fogWanted && spec.fogSteps > 0 && air > 0) {
      const fogSubmerged = cover === null ? underwaterAmountForCamera(camera) : cover === 'under' ? 1 : 0
      u.fog.value = volumetricFogAmount(1, fade, fogSubmerged)
    }
    u.focusSplit.value = cover === 'split' ? 1 : 0
    const focusNear = P.postUnderwaterFocusNear.value
    const focusFar = Math.max(P.postUnderwaterFocusFar.value, focusNear + 1)
    const focusDepth = Math.max(0, lens?.depth ?? 0)
    u.focusDepth.value = focusDepth
    u.opticsDepthFade.value = smooth01(0, 35, focusDepth) * 0.13
    // The film at the waterline: active whenever the near plane is cut by a surface, including
    // shed `base` graphs so governor shedding never degrades split views to a hard cut (#1328).
    const meniscusWidth = Math.max(0.5, waterMeniscusWidth.value)
    ;(u.meniscus.value as THREE.Vector2).set(cover === 'split' ? waterMeniscusBlur.value : 0, meniscusWidth)
    u.invMeniscusWidth.value = 1 / meniscusWidth
    const film = flashSwitches.meniscus0 ? undefined : lensFilmFor(camera)
    const still = !!this.reducedMotion?.matches
    const detail = surfacingDetail.value
    const drain = film && detail && cover !== 'under' ? film.drain(still) : 0
    const optics = u.lensFilm.value as THREE.Vector4
    optics.set(0, 0, 0, 0)
    if (film?.tint && detail && (u.meniscus.value.x > 0 || drain > 0)) {
      const open = this.sun.openSky ?? 1
      const clearSun = smooth01(1, 16, waterClarity.value) * smooth01(0, 0.18, this.sun.sunDirection.y) * open
      const phase = still ? 0 : (waterTime() % (Math.PI * 2))
      optics.set(detail, phase, clearSun, drain)
      const tint = film.tint
      ;(u.filmLight.value as THREE.Vector4).set(tint.r, tint.g, tint.b, liquidDaylight.value * open)
    }
    if (u.meniscus.value.x > 0 || drain > 0) {
      // World up along the camera's right and up axes; uv's y runs down the screen.
      const e = camera.matrixWorld.elements, across = u.meniscusAcross.value as THREE.Vector2
      across.set(e[1], -e[5])
      if (across.lengthSq() > 1e-6) across.normalize()
      else across.set(0, -1)
    }
    const subject = focusAmount > 0.001 ? this.focusSubject?.() ?? null : null
    const guard = u.focusSubject.value as THREE.Vector4
    // Sized from the vehicle's own bounds (focusGuard.ts, issue 501), never smaller than FOCUS_SUBJECT_RADIUS.
    let subjectCore = 0
    if (subject) subjectCore = focusGuard(subject, camera, guard, this.lastAt * 0.001)
    else guard.w = 0
    const subjectEdge = Math.max(guard.w, 1e-3)
    ;(u.focusParams.value as THREE.Vector4).set(focusNear, 1 / (focusFar - focusNear), subjectCore, 1 / (subjectEdge - subjectCore))
    u.time.value = (this.lastAt * 0.001) % 1000
    u.xray.value = monumentPhenomena.value && sanctuaryVisit.effect === 2 ? sanctuaryVisit.strength : 0
    if (monumentPhenomena.value && sanctuaryVisit.effect === 3) {
      const sf = Math.max(0, 1 - sanctuaryVisit.elapsed * (1 / 0.24))
      u.sanctuaryFlash.value = sf * sf
    } else {
      u.sanctuaryFlash.value = 0
    }
    ;(u.mushroomTrip.value as THREE.Vector2).set(this.covered ? 0 : localMushroomTrip.strength, localMushroomTrip.elapsed)
    // The shaft passes cost nothing while the sun is out of view: their stale contents are
    // multiplied by a sun visibility of 0, so they are simply not redrawn.
    const built = b
    const sunLit = sunVis > 0.001
    const debugView = Math.round(P.postDebug.value)
    // Reworked shafts only shade pixels inside the 45-degree cone around the sun (godRayShadeWindow)
    // and only when shade * min(1, strength) > 0. Skip all 3 off-screen shaft passes and the composite
    // read whenever the entire frustum lies outside that cone or shade is zero.
    let reworkShaftsActive = shaftAmount > 0
    if (reworkShaftsActive && spec.shaftRework && debugView !== 3) {
      const gfb = this.godRayFrameBuf
      if (!(gfb.shade * Math.min(1, gfb.strength) > 1e-5)) {
        reworkShaftsActive = false
      } else {
        const pcam = camera as THREE.PerspectiveCamera
        const halfV = ((pcam.fov || 60) * Math.PI / 180) * 0.5
        const aspect = u.aspect.value || (16 / 9)
        const halfDiag = Math.atan(Math.tan(halfV) * Math.hypot(aspect, 1))
        const maxAngle = halfDiag + 48 * Math.PI / 180
        if (maxAngle < Math.PI && this.forward.dot(this.sun.sunDirection) < Math.cos(maxAngle)) {
          reworkShaftsActive = false
        }
      }
      if (!reworkShaftsActive) u.shafts.value = 0
    }
    // Keep shaft passes active during covered entry and quality veils so entering or switching
    // quality at night / away from the sun compiles them behind the veil instead of hitching mid-play.
    const warmShafts = this.covered ? 1 : 0
    updateFocusPass(built.maskTex, warmShafts || (sunLit && (reworkShaftsActive || debugView === 3) ? 1 : 0))
    updateFocusPass(built.sunSeenTex, warmShafts || (sunLit && (reworkShaftsActive || u.glare.value > 0 || u.flare.value > 0 || debugView === 3) ? 1 : 0))
    const seenRuns = built.sunSeenTex?.autoUpdate ? built : null
    const fresh = this.covered || this.viewCut || this.seenGraph !== seenRuns
    ;(u.seenStep.value as THREE.Vector2).set(coveredSunStep(this.frameDt, P.postCoveredSunEase.value, fresh), coveredSunStep(this.frameDt, P.postCoveredSunRelease.value, fresh))
    this.seenGraph = this.covered ? null : seenRuns
    updateFocusPass(built.raysTex, warmShafts || (sunLit && reworkShaftsActive ? 1 : 0))
    updateFocusPass(built.raysFirstTex, warmShafts || (sunLit && reworkShaftsActive ? 1 : 0))
    // In air the blur is neither redrawn nor read (the composite branches on the same strength).
    // The active and manually pinned levels prepare through ordinary covered draws.
    // Only neighbouring presets necessarily pass through renderCovered.
    const focusPassStrength = this.covered ? 1 : focusAmount
    updateFocusPass(built.focusHorizontal, focusPassStrength)
    updateFocusPass(built.focusTex, focusPassStrength)
    built.mantaFocus?.setActive(focusAmount > 0.001, this.covered)
    const fogPassStrength = this.covered ? 1 : (fogWanted ? u.fog.value : 0)
    updateFocusPass(built.fogMarched, fogPassStrength)
    updateFocusPass(built.fogAveraged, fogPassStrength)
    updateFocusPass(built.fogVolume, fogPassStrength)
    if (built.froxelFog && !froxelWanted && !this.covered) {
      built.froxelFog.active.value = 0
      built.froxelFog.resetHistory()
    }
    this.setGraphEffectsActive(built.clouds, froxelWanted ? built.froxelFog : undefined, undefined, volumeShare)
    this.syncSkyBanks(built.backdropSkyBanks)
    if (this.covered) this.rideOverlay.uniforms.active.value = 0
    this.drewGraph = true
    markGlow(spec.glowOn && u.bloom.value > 1e-4)
    try {
      const lowQuality = level !== undefined && level < 2
      const glassSelected = glassShaderSelected(this.isWebGPU(renderer), level)
      if (this.cleanFrame || (built.glass && (!glassSelected || lowQuality))) {
        if (!this.cleanFrame && built.glass) {
          built.glass.blur?.update(1, 1, false)
          if (built.glass.blur) {
            for (const p of built.glass.blur.passes) updateFocusPass(p, 0)
          }
          if (lowQuality) {
            if (this.glassActive || this.glassReleasedReason !== 'Low quality') {
              this.glass?.release('Low quality')
              this.glassActive = false
              this.glassReleasedReason = 'Low quality'
            }
          } else if (this.glassActive) {
            this.glass?.release('glass shader inactive')
            this.glassActive = false
            this.glassReleasedReason = 'glass shader inactive'
          }
        }
        if (built.glass?.flatMode) this.glass!.renderPlain(built.glass)
        else built.pipeline.render()
      } else {
        if ((this.glass?.covered && !built.glass?.flatMode) || !built.glass) built.pipeline.render()
        if (built.glass) {
          this.glass!.render(built.glass, built.pipeline)
          this.glassActive = true
          this.glassReleasedReason = null
        } else if (this.glass && (glassSelected || this.glassActive)) {
          if (this.glassActive || this.glassReleasedReason !== 'glass graph not prepared') {
            this.glass.release('glass graph not prepared')
            this.glassActive = false
            this.glassReleasedReason = 'glass graph not prepared'
          }
        }
      }
      if (reusing) {
        let restored = 0
        for (let i = 0; i < built.targets.length; i++) {
          const target = built.targets[i]
          if (target.width > 1 || target.height > 1) restored++
        }
        this.restoredTargets += restored
      }
    } catch (error) {
      this.drewGraph = false
      this.setGraphEffectsActive(false)
      throw error
    } finally {
      markGlow(false)
    }
  }

  private bindScope(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera): void {
    const backend = renderer.backend
    const context = renderer.getContext?.()
    const device = (backend as { device?: unknown } | undefined)?.device
    const scope = this.scope
    const changed = !scope || scope.renderer !== renderer || scope.backend !== backend ||
      scope.context !== context || scope.device !== device || scope.scene !== scene || scope.camera !== camera
    const sky = !changed && this.sky?.parent === scene ? this.sky : findSky(scene)
    if (changed || sky !== this.sky) {
      if (scope) {
        this.clearGraphs()
        if (changed) {
          this.sharedSceneContextCache.clear()
          this.sharedMergedContextCache.clear()
          this.aoStubEverOn = false
          this.contactStubEverOn = false
          this.velocityMrtEverOn = false
          this.glowMarksEverOn = false
          this.cachedSunLight = null
          this.cachedSunScene = null
        }
      }
      if (this.sky && this.sky !== sky) {
        this.sky.rays.strength.value = 0
        if (this.sky.skyBankOn) this.sky.skyBankOn.value = 1
      }
      this.sky = sky
      this.scope = { renderer, backend, context, device, scene, camera }
      this.hasPrev = false
      this.lensInLava = false
    }
  }

  private resolveSun(scene: THREE.Scene): THREE.DirectionalLight | null {
    const cached = this.cachedSunLight
    if (cached && this.cachedSunScene === scene && cached.parent === scene && cached.castShadow) return cached
    const found = findSun(scene)
    this.cachedSunLight = found
    this.cachedSunScene = scene
    return found
  }

  private describeGraph(renderer: THREE.WebGPURenderer, scene: THREE.Scene, tier: PostTier, preset?: PostGraphPreset): GraphSpec {
    const effects = drawsEffects(tier)
    const vPostBloom = preset ? postValue(P.postBloom, preset) : P.postBloom.value
    const vPostShafts = preset ? postValue(P.postShafts, preset) : P.postShafts.value
    const vPostFlare = preset ? postValue(P.postFlare, preset) : P.postFlare.value
    const vPostSunGlare = preset ? postValue(P.postSunGlare, preset) : P.postSunGlare.value
    const vPostAO = preset ? postValue(P.postAO, preset) : P.postAO.value
    const vPostUnderwaterFocusScale = preset ? postValue(P.postUnderwaterFocusScale, preset) : P.postUnderwaterFocusScale.value
    const vPostUnderwaterFocus = preset ? postValue(P.postUnderwaterFocus, preset) : P.postUnderwaterFocus.value
    const vPostGI = preset ? postValue(P.postGI, preset) : P.postGI.value
    const vPostClouds = preset ? postValue(P.postClouds, preset) : P.postClouds.value
    const vPostCloudScale = preset ? postValue(P.postCloudScale, preset) : P.postCloudScale.value
    const vPostCloudSteps = preset ? postValue(P.postCloudSteps, preset) : P.postCloudSteps.value
    const vPostCloudLook = preset ? postValue(P.postCloudLook, preset) : P.postCloudLook.value
    const vPostCloudLightTaps = preset ? postValue(P.postCloudLightTaps, preset) : P.postCloudLightTaps.value
    const vPostVolumetricFog = preset ? postValue(P.postVolumetricFog, preset) : P.postVolumetricFog.value
    const vPostVolumetricFogSteps = preset ? postValue(P.postVolumetricFogSteps, preset) : P.postVolumetricFogSteps.value
    const vPostVolumetricFogScale = preset ? postValue(P.postVolumetricFogScale, preset) : P.postVolumetricFogScale.value
    const vPostContact = preset ? postValue(P.postContact, preset) : P.postContact.value
    const vPostOn = preset ? postValue(P.postOn, preset) : P.postOn.value
    const vPostToneMap = preset ? postValue(P.postToneMap, preset) : P.postToneMap.value
    const vPostDebug = preset ? postValue(P.postDebug, preset) : P.postDebug.value
    const vPostAAMode = preset ? postValue(P.postAAMode, preset) : P.postAAMode.value
    const vPostTemporal = preset ? postValue(P.postTemporal, preset) : P.postTemporal.value
    const vPostTaauPreset = preset ? postValue(P.postTaauPreset, preset) : P.postTaauPreset.value
    const vUpscaleAlone = preset ? postValue(P.postUpscaleAlone, preset) : P.postUpscaleAlone.value
    const vPostTaauScale = preset ? postValue(P.postTaauScale, preset) : P.postTaauScale.value
    const vPostSharpen = preset ? postValue(P.postSharpen, preset) : P.postSharpen.value
    const vPostMotionBlur = preset ? postValue(P.postMotionBlur, preset) : P.postMotionBlur.value
    const vPostHeat = preset ? postValue(P.postHeat, preset) : P.postHeat.value
    const vPostShaftRework = preset ? postValue(P.postShaftRework, preset) : P.postShaftRework.value

    const glowOn = effects && vPostBloom > 0
    const glowMarks = glowOn && (this.glowMarksEverOn || marksWanted())
    const sunProbeOn = effects && (vPostShafts > 0 || vPostFlare > 0 || vPostSunGlare > 0)
    const shaftsOn = effects && vPostShafts > 0
    const flareOn = effects && vPostFlare > 0
    const shaftRework = shaftsOn && Number(vPostShaftRework) > 0
    const flareRework = flareOn && Number(vPostShaftRework) > 0
    const aoOn = effects && vPostAO > 0
    const aoGtvbao = aoOn && flashSwitches.aoGtvbao
    const focusScale = Number(vPostUnderwaterFocusScale)
    const focusOn = effects && vPostUnderwaterFocus > 0
    const giOn = effects && vPostGI > 0
    const clouds = this.sun.clouds
    // The governor shedding every effect (tier 'base' on a level whose own tier draws effects) used to
    // take the cloud volume with it: the sky's flat layer came back in one frame, and since flying into a
    // cloud is what costs the frames, punching through one turned it from a volume into a shell (the
    // owner, v26.12.800, issue 433). The volume is kept through a shed, at less than its level's own price:
    // no full resolution high layers, and the size and steps of cloudKept.ts.
    // The same answer for the live frame and for the shed graph prepared under cover (a preset marked shed),
    // or the kept volume would be a graph nobody prepared, built in view at the first shed.
    const shedOfEffects = !effects && tier === 'base' && (preset
      ? preset.shed === true && Boolean(postValue(P.postOn, preset)) && drawsEffects(preset.tier)
      : P.postOn.value && drawsEffects(this.host.quality.postTier ?? 'full'))
    const cloudsKept = shedOfEffects
    const kept = keptClouds(resolvedQualityProfile() === 'mobile', Number(vPostCloudScale), Number(vPostCloudSteps))
    const cloudsOn = (effects || cloudsKept) && vPostClouds > 0 && !!clouds
    const baseCloudScale = cloudsOn ? (cloudsKept ? kept.scale : Math.max(0.25, Math.min(0.5, Math.round(Number(vPostCloudScale) * 20) / 20))) : 0.5
    const cloudScale = cloudsOn && !cloudsKept && !preset ? effectiveCloudScale(baseCloudScale) : baseCloudScale
    const aoScale = !preset && (aoOn || giOn) ? effectiveAoScale() : 0.5
    const cloudLook = cloudsOn && vPostCloudLook > 0 ? (vPostCloudLook >= 2 ? 2 : 1) : 0
    const cloudHighRes = !!cloudLook && !cloudsKept && (preset ? postValue(P.postCloudHighRes, preset) : P.postCloudHighRes.value)
    const cloudTemporal = !!cloudLook && !cloudsKept && (preset ? postValue(P.postCloudTemporal, preset) : P.postCloudTemporal.value)
    const cloudAdaptive = !!cloudLook && postValue(P.postCloudAdaptive, preset)
    const cloudSkySun = !!cloudLook && postValue(P.postCloudSun, preset) > 0, cloudGroundLight = cloudLook >= 2 && postValue(P.postCloudGround, preset) > 0
    const cloudChromaClamp = cloudTemporal && postValue(P.postCloudChromaClamp, preset)
    const cloudLightTaps = cloudLook && vPostCloudLightTaps < 2.5 ? 2 : 3
    const cloudShape = cloudShapeStep(postValue(P.postCloudShape, preset), cloudLook)
    const cloudSteps = cloudsOn ? (cloudsKept ? kept.steps : stepsForShape(Math.max(8, Math.min(32, Math.round(Number(vPostCloudSteps) / 4) * 4)), cloudShape)) : 24
    const cloudSoftEdge = cloudShape >= 2 && cloudSteps >= OUTLINE_STEPS && postValue(P.postCloudSoftEdge, preset) > 0
    const cloudClock = sharedTurnKey()
    // The froxel volume (issue 403): the level gives the slices (PRESET_TABLE: 0 below Cinematic); post.froxelFog is the preview switch.
    const vFroxelFog = preset ? postValue(P.postFroxelFog, preset) : P.postFroxelFog.value
    const vFroxelSlices = preset ? postValue(P.postFroxelSlices, preset) : P.postFroxelSlices.value
    const froxelSlices = effects && Number(vFroxelFog) > 0 ? froxelGrid(Number(vFroxelSlices))?.slices ?? 0 : 0
    const froxelSun = froxelSlices > 0 && postValue(P.postFroxelSun, preset) > 0
    const froxelMist = froxelSun ? mistMatch(Number(postValue(P.postMistMatch, preset))) : 0
    const beamSum = froxelSun && Number(postValue(P.postBeamSum, preset)) > 0
    // A level without a froxel atlas still uses its configured legacy march.
    const fog = !froxelSun && effects && Number(vPostVolumetricFog) > 0 && Number(vPostVolumetricFogSteps) > 0
      ? volumetricFogSpec(Number(vPostVolumetricFog), Number(vPostVolumetricFogSteps), Number(vPostVolumetricFogScale))
      : ZERO_FOG_SPEC
    const light = effects && vPostContact > 0 ? this.resolveSun(scene) : null
    if (!preset) {
      if (aoOn && !giOn) this.aoStubEverOn = true
      if (light) this.contactStubEverOn = true
    }
    const giStub = !giOn && shedOfEffects && vPostGI > 0
    const aoStub = !aoOn && !giOn && ((shedOfEffects && vPostAO > 0) || this.aoStubEverOn)
    const contactStubLight = !light && ((shedOfEffects && vPostContact > 0) || this.contactStubEverOn) ? this.resolveSun(scene) : null
    const activeLevel = preset?.level ?? this.host.quality.getQualityState?.().level ?? 0
    const webgpu = this.isWebGPU(renderer)
    const glassOnly = !vPostOn && !!this.glass && glassShaderSelected(webgpu, activeLevel)
    const flatGlass = !!this.glass && flatShaderSelected(webgpu, activeLevel)
    const toneMap = glassOnly ? renderer.toneMapping : TONE_MAPS[Math.round(vPostToneMap)] ?? renderer.toneMapping
    const toeOn = !glassOnly && P.postShadowToe.value > 0
    const debug = Math.round(vPostDebug)
    // The upscaler is kept through a shed of the effects too (issue 445, gate.ts antialiasFor): it is the
    // level's anti-aliasing and its render scale. The same answer for the live frame and the shed graph
    // prepared under cover, as for the clouds above.
    const aa = antialiasFor({ effects, shedOfEffects, debug, aaMode: Number(vPostAAMode), temporal: Boolean(vPostTemporal), taauPreset: Boolean(vPostTaauPreset), taauScale: Number(vPostTaauScale), upscaleAlone: vPostOn && tier === 'base' && Boolean(vUpscaleAlone) })
    const rawAAMode = aa.aaMode === 3 ? 0 : aa.aaMode
    const aaMode = aa.aaMode, taauScale = aa.taauScale
    const sharpenOn = effects && debug === 0 && !(vPostTemporal && rawAAMode === 0) && Number(vPostSharpen) > 0
    const temporalOn = aa.temporalOn
    const cloudBeforeTaau = (cloudsOn || fog.steps > 0 || froxelSlices > 0) && debug === 0 && postValue(P.postCloudBeforeTaau, preset)
      && renderer.getOutputBufferType?.() === THREE.HalfFloatType
    const rawVelocityMrt = temporalOn && aaMode !== 3
    if (!preset && rawVelocityMrt) this.velocityMrtEverOn = true
    // A native MSAA scene cannot share the temporal target's pipeline.
    const nativeMsaa = !temporalOn && aaMode !== 2 && tier !== 'base' && renderer.samples > 0
    const velocityMrt = rawVelocityMrt || (this.velocityMrtEverOn && !(cloudBeforeTaau && nativeMsaa))
    // Motion blur and heat shimmer share one composite, built only if one is wanted.
    const motionOn = effects && vPostMotionBlur > 0
    const composeOn = effects && (motionOn || vPostHeat > 0)
    const key = `${glassOnly ? 'glass-only|' : ''}${flatGlass ? 'gF|' : ''}${debug}|${tier}|${motionOn}|${composeOn}|${glowOn}${glowMarks ? 'm' : ''}|${sunProbeOn ? 'p' : ''}${shaftsOn}${shaftRework ? 'r' : ''}|${flareOn}${flareRework ? 'r' : ''}|${aoOn}${aoStub ? 's' : ''}${aoGtvbao ? 'v' : ''}${aoScale !== 0.5 ? `@${aoScale}` : ''}|${giOn}${giStub ? 's' : ''}|${cloudsOn}@${cloudScale}:${cloudSteps}:${cloudLook}:${cloudLightTaps}:${cloudHighRes}:${cloudTemporal}${cloudChromaClamp ? 'y' : ''}${cloudAdaptive ? 'a' : ''}${cloudSkySun ? 's' : ''}${cloudGroundLight ? 'r' : ''}${cloudBeforeTaau ? 'b' : ''}${cloudShape ? `s${cloudShape}` : ''}${cloudSoftEdge ? 'e' : ''}${cloudClock}|${focusOn}@${focusScale}|fog${fog.steps}@${fog.scale}|fx${froxelSlices}${froxelSun ? 'sun' : ''}${froxelMist ? `m${froxelMist}` : ''}${beamSum ? 'b' : ''}|${temporalOn}|aa${aaMode}${velocityMrt && !rawVelocityMrt ? 'v' : ''}|sh${sharpenOn ? 1 : 0}|${light?.uuid ?? ''}${contactStubLight ? `s:${contactStubLight.uuid}` : ''}|${toneMap}|${renderer.outputColorSpace}${paintedDeckKey()}${toeOn ? '|toe' : ''}`
    const paintedDeck = paintedDeckBuildId()
    if (!preset) {
      const s = this.liveSpec
      s.glassOnly = glassOnly; s.key = key; s.tier = tier; s.glowOn = glowOn; s.glowMarks = glowMarks; s.sunProbeOn = sunProbeOn; s.shaftsOn = shaftsOn; s.shaftRework = shaftRework
      s.flareOn = flareOn; s.flareRework = flareRework; s.aoOn = aoOn; s.aoStub = aoStub; s.aoGtvbao = aoGtvbao; s.aoScale = aoScale; s.focusOn = focusOn; s.focusScale = focusScale; s.light = light; s.contactStubLight = contactStubLight
      s.toneMap = toneMap; s.toeOn = toeOn; s.debug = debug; s.giOn = giOn; s.giStub = giStub; s.cloudsOn = cloudsOn; s.cloudScale = cloudScale
      s.cloudSteps = cloudSteps; s.cloudLook = cloudLook; s.cloudLightTaps = cloudLightTaps; s.cloudHighRes = cloudHighRes; s.cloudTemporal = cloudTemporal; s.cloudChromaClamp = cloudChromaClamp; s.cloudAdaptive = cloudAdaptive; s.cloudSkySun = cloudSkySun; s.cloudGroundLight = cloudGroundLight; s.cloudBeforeTaau = cloudBeforeTaau; s.cloudShape = cloudShape; s.cloudSoftEdge = cloudSoftEdge; s.cloudClock = cloudClock
      s.fogSteps = fog.steps; s.fogScale = fog.scale; s.froxelSlices = froxelSlices; s.froxelSun = froxelSun; s.froxelMist = froxelMist; s.beamSum = beamSum; s.temporalOn = temporalOn; s.aaMode = aaMode; s.velocityMrt = velocityMrt
      s.taauScale = taauScale; s.sharpenOn = sharpenOn; s.motionOn = motionOn; s.composeOn = composeOn; s.paintedDeck = paintedDeck
      if (this.canReuseLatchedDrop(s, activeLevel, flatGlass, renderer.outputColorSpace)) {
        const latched = this.latchedDropSpec!
        const liveTaauScale = temporalOn
          ? taauScale
          : (vPostTaauPreset
            ? Math.max(0.5, Math.min(1, Math.round((Number.isFinite(Number(vPostTaauScale)) ? Number(vPostTaauScale) : 1) * 20) / 20))
            : 1)
        Object.assign(s, latched)
        s.taauScale = liveTaauScale
      }
      return s
    }
    return { glassOnly, key, tier, glowOn, glowMarks, sunProbeOn, shaftsOn, shaftRework, flareOn, flareRework, aoOn, aoStub, aoGtvbao, aoScale, focusOn, focusScale, light, contactStubLight, toneMap, toeOn, debug, giOn, giStub, cloudsOn, cloudScale, cloudSteps, cloudLook, cloudHighRes, cloudTemporal, cloudChromaClamp, cloudAdaptive, cloudSkySun, cloudGroundLight, cloudBeforeTaau, cloudLightTaps, cloudShape, cloudSoftEdge, cloudClock, fogSteps: fog.steps, fogScale: fog.scale, froxelSlices, froxelSun, froxelMist, beamSum, temporalOn, aaMode, velocityMrt, taauScale, sharpenOn, motionOn, composeOn, paintedDeck }
  }

  /**
   * Whether the downward graph latch may engage: true for Auto governor drops and diagnostic sweeps
   * (`gfx.auto` on and level not pinned), false for manual Settings quality drops (`gfx.auto` off or
   * level manually pinned) so explicit Settings drops build the genuine lean graph (#408).
   */
  private isAutoDropEligible(): boolean {
    const qState = this.host.quality.getQualityState?.()
    return autoQuality.value && qState?.pinned !== true
  }

  private resetLatchedDrop(): void {
    this.latchedDropSpec = null
    this.latchedDropLevel = -1
    this.latchedDropColorSpace = null
    this.latchedDropFlatGlass = false
    this.latchedDropProfile = null
  }

  /** Whether a downward live quality drop can reuse the session's already-compiled high-water graph (#408). */
  private canReuseLatchedDrop(raw: GraphSpec, activeLevel: QualityLevel, flatGlass: boolean, colorSpace: string): boolean {
    if (!this.isAutoDropEligible()) return false
    const latched = this.latchedDropSpec
    if (!latched || this.latchedDropLevel < 0) return false
    if (resolvedQualityProfile() !== this.latchedDropProfile) return false
    if (this.built?.key !== latched.key && !this.standby.has(latched.key)) return false
    if (activeLevel >= this.latchedDropLevel) return false
    if (raw.glassOnly !== latched.glassOnly || raw.debug !== latched.debug || raw.toneMap !== latched.toneMap || raw.toeOn !== latched.toeOn) return false
    if (colorSpace !== this.latchedDropColorSpace) return false
    if (flatGlass && !this.latchedDropFlatGlass) return false
    // Ultra -> Cinematic (giOn true -> false) rebuilds once so heavy SSGI/Denoise does not stay wired.
    if (raw.giOn !== latched.giOn) return false
    if (postTierRank(raw.tier) > postTierRank(latched.tier)) return false
    if (raw.glowOn && !latched.glowOn) return false
    if (raw.glowMarks && !latched.glowMarks) return false
    if (raw.sunProbeOn && !latched.sunProbeOn) return false
    if (raw.shaftsOn && (!latched.shaftsOn || raw.shaftRework !== latched.shaftRework)) return false
    if (raw.flareOn && (!latched.flareOn || raw.flareRework !== latched.flareRework)) return false
    if (raw.motionOn && !latched.motionOn) return false
    if (raw.composeOn && !latched.composeOn) return false
    if (raw.aoOn && (!latched.aoOn || raw.aoScale > latched.aoScale + 1e-4 || raw.aoGtvbao !== latched.aoGtvbao)) return false
    if (raw.light && latched.light !== raw.light) return false
    if (raw.focusOn && (!latched.focusOn || raw.focusScale > latched.focusScale + 1e-4)) return false
    // A drop that parks every atmospheric effect can reuse either order.
    if ((raw.cloudsOn || raw.fogSteps > 0 || raw.froxelSlices > 0) && raw.cloudBeforeTaau !== latched.cloudBeforeTaau) return false
    if (raw.cloudsOn) {
      if (!latched.cloudsOn || raw.cloudLook !== latched.cloudLook) return false
      // A level without a shape keeps the clouds of the level above it, which look better and are already built: Cinematic's
      // shaped clouds stay through an automatic step down to High. Never the reverse, and never one shape for another. A see-through
      // edge the lower level has too few steps to draw may stay too: how deep it goes is read live, down to none.
      if (raw.cloudShape && (raw.cloudShape !== latched.cloudShape || (raw.cloudSoftEdge && !latched.cloudSoftEdge))) return false
      if (raw.cloudScale > latched.cloudScale + 1e-4 || raw.cloudSteps > latched.cloudSteps || raw.cloudLightTaps > latched.cloudLightTaps) return false
      if ((raw.cloudHighRes && !latched.cloudHighRes) || (raw.cloudTemporal && !latched.cloudTemporal)) return false
      if (raw.cloudChromaClamp !== latched.cloudChromaClamp || raw.cloudAdaptive !== latched.cloudAdaptive || raw.cloudSkySun !== latched.cloudSkySun || raw.cloudGroundLight !== latched.cloudGroundLight) return false
    }
    // The painted deck (sky.paintedDeck, issue 954) is the sun mask's cloud field where the march is off, so it
    // is compared outside the clouds block: a kept graph with another look would cover the sun with clouds the
    // dome no longer paints. The selector has one value at every level today. If it ever gets a value per
    // level, this line forces a rebuild on each automatic drop between levels that differ: look at it again then.
    if (raw.paintedDeck !== latched.paintedDeck) return false
    // So is the clock its noise turns on: the sun mask reads the dome's clouds with no march in the graph.
    if (raw.cloudClock !== latched.cloudClock) return false
    if (raw.fogSteps > latched.fogSteps || (raw.fogSteps > 0 && raw.fogScale > latched.fogScale + 1e-4)) return false
    if (raw.froxelSlices > latched.froxelSlices || (raw.froxelSun && !latched.froxelSun)) return false
    if (raw.froxelSun && (raw.froxelMist !== latched.froxelMist || raw.beamSum !== latched.beamSum)) return false
    if (raw.temporalOn && !latched.temporalOn) return false
    if (raw.aaMode === 2 && latched.aaMode !== 2) return false
    if (raw.velocityMrt && !latched.velocityMrt) return false
    if (raw.sharpenOn && !latched.sharpenOn && !(latched.temporalOn && latched.aaMode === 0)) return false
    return true
  }

  /** The lobby may have drawn this preset before the covered glass warm-up. */
  private preparesGlass(renderer = this.scope?.renderer): boolean {
    const level = this.warmPreset?.level ?? this.host.quality.getQualityState?.().level
    return !!this.glass && glassShaderSelected(this.isWebGPU(renderer), level ?? 2) && (!!this.warmPreset || this.glass.covered)
  }

  private needsCoveredGlass(graph: Built, spec: GraphSpec): boolean {
    return this.preparesGlass() && !spec.debug && !graph.glass
  }

  /** Update TAAU internal scene render scale live without rebuilding shaders or post targets. */
  private syncTaauScale(graph: Built, spec: GraphSpec): void {
    const liveScale = spec.temporalOn ? spec.taauScale : 1
    if (Math.abs(graph.scenePass.getResolutionScale() - liveScale) > 1e-4) {
      graph.scenePass.setResolutionScale(liveScale)
    }
    if (graph.temporalNode && typeof graph.temporalNode.setRenderScale === 'function') {
      graph.temporalNode.setRenderScale(liveScale)
    }
  }

  /** Return whether this frame is reactivating previously parked targets. */
  private activateGraph(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera, spec: GraphSpec): boolean {
    if (this.built?.key === spec.key && !this.needsCoveredGlass(this.built, spec)) return false
    const previous = this.built
    const hit = this.standby.get(spec.key)
    if (hit && this.needsCoveredGlass(hit, spec)) this.evict(hit)
    else if (hit) {
      this.standby.delete(spec.key)
      this.built = hit
      this.activations++
      if (previous) this.retire(previous, spec.tier)
      return true
    }
    this.built = null
    if (previous?.key === spec.key) this.disposeGraph(previous)
    else if (previous) this.retire(previous, spec.tier)
    this.built = this.build(renderer, scene, camera, spec)
    return false
  }

  private renderCovered(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera, preset: PostGraphPreset): void {
    const clouds = this.volumetricCloudsActive
    const volumeShare = this.u.cloudActive.value
    const froxelFog = this.activeFroxelFog
    const beams = this.froxelBeams
    const prevSkyBankOn = this.sky?.skyBankOn?.value
    const tier = this.coveredTier(preset)
    if (tier === 'off') {
      this.finishWarmGraph()
      this.rememberPreset(preset.level, 'off')
      try {
        this.setGraphEffectsActive(false)
        this.syncSkyBanks(false)
        renderer.render(scene, camera)
        this.rideOverlay.warmFallback(renderer)
        this.coveredDraws++
        this.warmGraph = null
      } finally {
        if (this.sky?.skyBankOn && prevSkyBankOn !== undefined) this.sky.skyBankOn.value = prevSkyBankOn
        this.setGraphEffectsActive(clouds, froxelFog, beams, volumeShare)
      }
      return
    }

    const spec = this.describeGraph(renderer, scene, tier, preset)
    if (this.warmGraph && this.warmGraph.key !== spec.key) this.finishWarmGraph()
    this.rememberPreset(preset.level, spec.key, preset.shed)
    this.pruneStandby()
    const active = this.built?.key === spec.key
    let graph = active ? this.built! : this.warmGraph ?? this.standby.get(spec.key)
    if (graph && this.needsCoveredGlass(graph, spec)) {
      const previous = graph
      graph = this.build(renderer, scene, camera, spec)
      if (active) this.built = graph
      else this.standby.delete(previous.key)
      this.disposeGraph(previous)
    } else if (!graph) {
      this.makeStandbyRoom()
      graph = this.build(renderer, scene, camera, spec)
    }
    if (!active) this.standby.delete(graph.key)
    this.syncTaauScale(graph, spec)
    const perspective = camera as THREE.PerspectiveCamera
    const cameraView = graph.temporalNode ? {
      aspect: perspective.aspect,
      view: perspective.view && { ...perspective.view },
      projection: perspective.projectionMatrix.clone(),
      inverse: perspective.projectionMatrixInverse.clone(),
    } : null
    const { toneMapping, outputColorSpace } = renderer
    const xrEnabled = renderer.xr?.enabled
    const maskUpdate = graph.maskTex?.autoUpdate
    const raysUpdate = graph.raysTex?.autoUpdate
    const raysFirstUpdate = graph.raysFirstTex?.autoUpdate
    const seenUpdate = graph.sunSeenTex?.autoUpdate
    // Drawn here so its pipeline exists before the first dive, whatever the lens is in now.
    const horizontalUpdate = graph.focusHorizontal?.autoUpdate
    if (graph.focusHorizontal) graph.focusHorizontal.autoUpdate = true
    const focusUpdate = graph.focusTex?.autoUpdate
    const focusStrength = this.u.focus.value
    if (graph.focusTex) { graph.focusTex.autoUpdate = true; this.u.focus.value = 1 }
    graph.mantaFocus?.setActive(false, true)
    const fogMarchedUpdate = graph.fogMarched?.autoUpdate
    const fogAveragedUpdate = graph.fogAveraged?.autoUpdate
    const fogVolumeUpdate = graph.fogVolume?.autoUpdate
    const fogStrength = this.u.fog.value
    if (graph.fogMarched) { graph.fogMarched.autoUpdate = true; this.u.fog.value = 1 }
    if (graph.fogAveraged) graph.fogAveraged.autoUpdate = true
    if (graph.fogVolume) graph.fogVolume.autoUpdate = true
    if (graph.maskTex) graph.maskTex.autoUpdate = true
    if (graph.sunSeenTex) graph.sunSeenTex.autoUpdate = true
    if (graph.raysTex) graph.raysTex.autoUpdate = true
    if (graph.raysFirstTex) graph.raysFirstTex.autoUpdate = true
    let drew = false
    const presetEffects = drawsEffects(tier)
    const presetShedOfEffects = !presetEffects && tier === 'base' && preset.shed === true && Boolean(postValue(P.postOn, preset)) && drawsEffects(preset.tier)
    const presetCloudsWanted = (presetEffects || presetShedOfEffects) && postValue(P.postClouds, preset) > 0
    try {
      if (this.updateCloudPasses(graph, presetCloudsWanted)) this.resetHistory(graph)
      this.setGraphEffectsActive(graph.clouds, graph.froxelFog)
      this.syncSkyBanks(graph.backdropSkyBanks)
      this.rideOverlay.uniforms.active.value = 0
      graph.pipeline.render()
      if (graph.glass) {
        this.glass!.render(graph.glass, graph.pipeline, true)
        // The covered draw marks GlassPost ready, as a live draw does. Record it the same way so
        // the next play frame that draws no glass (Low quality, shader inactive) releases it
        // again rather than skipping a release it thinks already happened (#408).
        this.glassActive = true
        this.glassReleasedReason = null
      }
      this.coveredDraws++
      drew = true
    } finally {
      // A thrown render can bypass Three's pipeline cleanup. Even a successful TRAA
      // draw changes the camera's view offset while jittering the covered frame.
      renderer.toneMapping = toneMapping
      renderer.outputColorSpace = outputColorSpace
      if (xrEnabled !== undefined) renderer.xr.enabled = xrEnabled
      if (cameraView) {
        perspective.view = cameraView.view
        perspective.aspect = cameraView.aspect
        perspective.projectionMatrix.copy(cameraView.projection)
        perspective.projectionMatrixInverse.copy(cameraView.inverse)
      }
      this.setGraphEffectsActive(clouds, froxelFog, beams, volumeShare)
      if (this.sky?.skyBankOn && prevSkyBankOn !== undefined) this.sky.skyBankOn.value = prevSkyBankOn
      if (graph.maskTex) graph.maskTex.autoUpdate = maskUpdate
      if (graph.raysTex) graph.raysTex.autoUpdate = raysUpdate
      if (graph.raysFirstTex) graph.raysFirstTex.autoUpdate = raysFirstUpdate
      if (graph.sunSeenTex) graph.sunSeenTex.autoUpdate = seenUpdate
      if (graph.focusHorizontal) graph.focusHorizontal.autoUpdate = horizontalUpdate
      if (graph.focusTex) { graph.focusTex.autoUpdate = focusUpdate; this.u.focus.value = focusStrength }
      graph.mantaFocus?.setActive(false)
      if (graph.fogMarched) { graph.fogMarched.autoUpdate = fogMarchedUpdate; this.u.fog.value = fogStrength }
      if (graph.fogAveraged) graph.fogAveraged.autoUpdate = fogAveragedUpdate
      if (graph.fogVolume) graph.fogVolume.autoUpdate = fogVolumeUpdate
      if (drew) this.warmGraph = graph
      else {
        this.warmGraph = undefined
        if (active) this.resetHistory(graph)
        else this.disposeGraph(graph)
      }
    }
  }

  private finishWarmGraph(): void {
    const graph = this.warmGraph
    this.warmGraph = undefined
    if (!graph) return
    if (graph === this.built) this.resetHistory(graph)
    else if (this.isNeighborKey(graph.key)) this.park(graph)
    else this.disposeGraph(graph)
  }

  private coveredTier(preset: PostGraphPreset): PostTier {
    if (this.glass && glassShaderSelected(this.isWebGPU(), preset.level) && !postValue(P.postOn, preset)) return 'base'
    return postTier({ on: postValue(P.postOn, preset), tier: preset.tier, shed: preset.shed ? 1 : 0 })
  }

  private rememberPreset(level: QualityLevel | undefined, key: string, shed = false): void {
    if (level === undefined) return
    if (shed) this.shedKeys.set(level, key)
    else this.presetKeys.set(level, key)
  }

  private pruneStandby(level = this.host.quality.getQualityState?.().level): void {
    if (level === undefined) return
    const keyCount = this.presetKeys.size + this.shedKeys.size
    if (this.standby.size === 0 && level === this.lastPruneLevel && keyCount === this.lastPruneKeysSize) return
    for (const map of [this.presetKeys, this.shedKeys]) {
      for (const [candidate, key] of map) {
        if (level > 3 && candidate < level - 1) {
          map.delete(candidate)
          continue
        }
        // Keep Low’s next graph parked at Minimal too, so the return through
        // Low to Medium reuses its shafts and composite.
        if (candidate <= Math.max(level, 1) + 1) continue
        // A covered glass graph can restore its surfaces when quality climbs.
        // Park it under the same target budget and context lifetime.
        const graph = this.built?.key === key ? this.built : this.standby.get(key)
        if (!graph?.glass) map.delete(candidate)
      }
    }
    for (const graph of this.standby.values()) {
      if (!this.isNeighborKey(graph.key)) this.evict(graph)
    }
    this.lastPruneLevel = level
    this.lastPruneKeysSize = this.presetKeys.size + this.shedKeys.size
  }

  private isNeighborKey(key: string): boolean {
    for (const known of this.shedKeys.values()) if (known === key) return true
    for (const known of this.presetKeys.values()) if (known === key) return true
    return false
  }

  private retire(graph: Built, nextTier?: PostTier): void {
    const known = this.host.quality.getQualityState?.()
    if (known ? this.isNeighborKey(graph.key) : graph.tier === 'lite' && nextTier === 'lite') this.park(graph)
    else this.disposeGraph(graph)
  }

  private makeStandbyRoom(): void {
    if (this.standby.size < MAX_STANDBY_GRAPHS) return
    const oldest = this.standby.values().next().value
    if (oldest) this.evict(oldest)
  }

  private evict(graph: Built): void {
    this.standby.delete(graph.key)
    this.disposeGraph(graph)
  }

  private park(graph: Built): void {
    // Three's render context keys include attachment formats and MRT identity, not dimensions.
    // Shrinking releases full-size backing storage and makes TRAA seed fresh on the next draw.
    this.resetHistory(graph)
    graph.glass?.blur?.update(1, 1, false)
    for (const target of graph.targets) target.setSize(1, 1)
    this.standby.delete(graph.key)
    this.makeStandbyRoom()
    this.standby.set(graph.key, graph)
  }

  private disposeGraph(graph: Built): void {
    const aoBound = graph.aoFilterNode?.getTextureNode().value ?? graph.aoNode?.getTextureNode().value
    if (aoBound && this.sharedAoTexNode.value === aoBound) {
      this.sharedAoTexNode.value = SHED_AO_WHITE_TEX
    }
    if (graph.sssNode && this.sharedContactTexNode.value === graph.sssNode.getTextureNode().value) {
      this.sharedContactTexNode.value = SHED_CONTACT_WHITE_TEX
    }
    if (graph.giTex && this.sharedGiTexNode.value === graph.giTex.value) this.sharedGiTexNode.value = SHED_GI_TEX
    if (graph.froxelFog && this.scope?.scene.userData.froxelFog === graph.froxelFog.stats) {
      delete this.scope.scene.userData.froxelFog
    }
    graph.pipeline.dispose()
    for (const node of graph.disposables) {
      if (typeof node.dispose !== 'function') continue
      if (isSyncGpuNode(node)) deferTextureDispose(node as { dispose(): void })
      else node.dispose()
    }
  }

  /** Seed the next draw from the new scene even after a short background interval. */
  invalidateHistory(): void { this.hasPrev = false }

  /**
   * The camera has been carried by one rigid turn (through a portal or a Farcaster arch) and the
   * picture went with it: what filled the screen last frame fills it now, in other coordinates.
   * Every last-frame camera is taken through the turn, so the next frame is drawn against the one
   * before it and no history is dropped: anti-aliasing, cloud and fog histories carry on, and
   * motion blur sees only the motion there was. Call it after the camera has been carried and
   * before the next draw, and only when the picture is continuous. When it is not, the crossing
   * is a cut: `invalidateHistory`.
   */
  carryHistory(turn: THREE.Matrix4): void {
    if (!this.hasPrev) return
    const back = this.carryBack.copy(turn).invert()
    const height = this.prevPos.y
    this.prevView.multiply(back)
    this.prevPos.applyMatrix4(turn)
    this.prevOrientation.premultiply(this.carrySpin.setFromRotationMatrix(turn))
    this.built?.temporalNode?.carryHistory?.(back)
    this.built?.froxelFog?.carryHistory(back)
    this.sharedVelocity.carry(turn, height)
  }
  private readonly carryBack = new THREE.Matrix4()
  private readonly carrySpin = new THREE.Quaternion()

  /**
   * Forget every previous frame (Game.beginCapture, issue 535): the next frame is drawn as after a
   * camera jump, so temporal anti-aliasing, cloud and froxel fog histories are cleared and the
   * previous camera matrices are taken from that frame itself.
   */
  restartHistory(): void { this.hasPrev = false }

  /**
   * The next frame shows the level's own clouds, mist and headlight beams whole, with no fade from what was
   * drawn before it (#824). For a picture copied a few frames after the level changed (Game.ultrashot) and for
   * a paused view (Game.redrawPaused). What was drawn is remembered, so passes that stay on keep their history.
   */
  skipHandovers(): void { this.handoversSkipped = true }

  /** Gather a whole cycle of shifted samples again, for a picture that is kept (Game.snapshot, #1556): how many draws that takes. */
  startCycle(): number { return this.built?.temporalNode?.startCycle?.() ?? 1 }
  /** Set the picture play has gathered aside while another is drawn; what it returns puts it back (Game.snapshot, #1556). */
  setAside(): (() => void) | undefined { return this.built?.temporalNode?.setAside?.() }

  private resetHistory(graph: Built): void {
    graph.froxelFog?.resetHistory()
    graph.cloudHistory?.resetHistory()
    graph.temporalNode?.resetHistory()
    if (graph.froxelFog || graph.cloudHistory || graph.temporalNode) this.historyResets++
  }

  /** Whether this graph can draw the march at all: it has the passes and the world has cloud. */
  private cloudsDrawable(graph: Built): boolean {
    const clouds = this.sun.clouds
    return graph.cloudPasses.length > 0 && !!clouds && clouds.coverage > 0 && clouds.density > 0 && clouds.atmosphere > 0
  }

  /** World conditions and live post settings choose which passes draw, independently of their shared scene, MRT and lighting context. */
  private updateCloudPasses(graph: Built, cloudsWanted = true): boolean {
    const active = cloudsWanted && this.cloudsDrawable(graph)
    const changed = graph.worldRevision !== this.worldRevision || graph.clouds !== active
    graph.worldRevision = this.worldRevision
    graph.clouds = active
    for (const pass of graph.cloudPasses) {
      pass.autoUpdate = active
      if (!active) pass.textureNeedsUpdate = false
    }
    if (graph.cloudHistory) graph.cloudHistory.enabled = active
    return changed
  }

  private activeFroxelFog?: FroxelFogNode
  private froxelBeams = false

  private setGraphEffectsActive(
    clouds: boolean,
    froxelFog?: FroxelFogNode,
    beams = !!froxelFog && P.postFroxelLampGain.value > 0 && hasFreshFroxelLamps(),
    volumeShare = Number(clouds),
  ): void {
    this.activeFroxelFog = froxelFog
    froxelFog?.restoreTargets()
    this.froxelBeams = beams
    setFroxelVolumeEnabled(!!froxelFog && P.postFroxelLampGain.value > 0)
    setFroxelLampsActive(beams)
    const activeShare = clouds ? volumeShare : 0
    this.u.cloudActive.value = activeShare
    this.sun.setVolumetricCloudsActive?.(clouds, activeShare)
    this.volumetricCloudsActive = clouds
  }

  /** Free both graphs and their targets. Safe to repeat. */
  release(): void {
    this.generation++
    this.clearGraphs()
  }

  private clearGraphs(): void {
    this.rideOverlay.releaseTarget()
    this.vehicleSsr.releaseTarget()
    this.glass?.release()
    this.setGraphEffectsActive(false)
    this.cloudHandover.reset()
    this.mistHandover.reset()
    const warm = this.warmGraph
    this.warmGraph = undefined
    if (warm && warm !== this.built && !this.standby.has(warm.key)) this.disposeGraph(warm)
    if (this.built) this.disposeGraph(this.built)
    for (const graph of this.standby.values()) this.disposeGraph(graph)
    this.built = null
    this.standby.clear()
    this.presetKeys.clear()
    this.shedKeys.clear()
    this.lastPruneLevel = undefined
    this.lastPruneKeysSize = -1
    this.glassActive = false
    this.glassReleasedReason = null
    this.resetLatchedDrop()
  }

  dispose(): void {
    this.stopWorldHistory()
    this.sharedAoTexNode.value = SHED_AO_WHITE_TEX
    this.sharedContactTexNode.value = SHED_CONTACT_WHITE_TEX
    this.sharedGiTexNode.value = SHED_GI_TEX
    this.sharedSceneContextCache.clear()
    this.sharedMergedContextCache.clear()
    this.aoStubEverOn = false
    this.contactStubEverOn = false
    this.velocityMrtEverOn = false
    this.glowMarksEverOn = false
    this.cachedSunLight = null
    this.cachedSunScene = null
    this.glass?.dispose()
    this.disposed = true
    this.lensInLava = false
    this.release()
    this.rideOverlay.dispose()
    this.vehicleSsr.dispose()
    this.scope = null
    this.reportActive(false)
    // The sky's cheap rays follow this chain's settings; without it they stop.
    if (this.sky) {
      this.sky.rays.strength.value = 0
      if (this.sky.skyBankOn) this.sky.skyBankOn.value = 1
    }
    this.sky = null
  }

  private syncSkyBanks(coveredByBackdrop: boolean): void {
    if (this.sky?.skyBankOn) this.sky.skyBankOn.value = coveredByBackdrop ? 0 : 1
  }

  private active = false
  private reportActive(on: boolean): void {
    if (on === this.active) return
    this.active = on
    this.host.quality.setPostActive?.(on)
  }

  /**
   * Camera matrices for rebuilding positions from depth, and last frame's for motion blur.
   * A jump (teleport, seam crossing, respawn) or a pause skips one frame of blur.
   */
  private cameraModeParam: Param<ParamValue> | undefined
  private updateCamera(camera: THREE.PerspectiveCamera, blur: number): void {
    const u = this.u
    camera.updateMatrixWorld()
    ;(u.projInv.value as THREE.Matrix4).copy(camera.projectionMatrixInverse)
    ;(u.camWorld.value as THREE.Matrix4).copy(camera.matrixWorld)
    ;(u.camPos.value as THREE.Vector3).copy(camera.position)
    const now = performance.now()
    const dt = (now - this.lastAt) / 1000
    this.lastAt = now
    const posDeltaSq = this.prevPos.distanceToSquared(camera.position)
    const rotDot = Math.abs(this.prevOrientation.dot(camera.quaternion))
    // Changing seats invalidates the previous image even at rest. The resolve shader
    // and its render targets can be reused for the new view.
    if (!this.cameraModeParam) this.cameraModeParam = params.get('camera.mode')
    const cameraMode = this.cameraModeParam?.value
    const seatChanged = cameraMode !== this.prevCameraMode
    const jumped = !this.hasPrev || seatChanged || historyGapExceeded(dt, P.postHistoryGap.value) || posDeltaSq > 1600 || rotDot < 0.9
    this.prevCameraMode = cameraMode
    this.frameDt = dt
    this.viewCut = jumped
    const subject = blur > 0 ? this.focusSubject?.() ?? null : null
    const moved = this.vehicleMotion.update(subject, camera, now * 0.001, jumped)
    const stillNoMrt = !jumped && !moved && !this.built?.hasVelocityMrt && posDeltaSq < 1e-8 && rotDot > 0.9999999
    if (jumped && this.built) this.resetHistory(this.built)
    this.prevOrientation.copy(camera.quaternion)
    if (jumped) { this.prevView.copy(camera.matrixWorldInverse); this.prevProj.copy(camera.projectionMatrix) }
    u.motionDepthBias.value = camera.near / (camera.far - camera.near)
    ;(u.prevClipFromView.value as THREE.Matrix4)
      .copy(this.prevProj)
      .multiply(this.prevView)
      .multiply(camera.matrixWorld)
    // Shutter as a share of one 60 Hz frame, so the look does not change with frame rate.
    u.motionAmount.value = (jumped || stillNoMrt) ? 0 : blur * Math.min(2, (1 / 60) / Math.max(1e-3, dt))
    u.motionNear.value = P.postMotionNear.value
    u.motionMax.value = P.postMotionMax.value
    this.prevView.copy(camera.matrixWorldInverse)
    this.prevProj.copy(camera.projectionMatrix)
    this.prevPos.copy(camera.position)
    this.hasPrev = true
  }


  /**
   * No chain grades this frame: the renderer's own ACES curve is on screen. The night and cave minimums are
   * sized for what is on screen (#1156), so switching post effects off must not leave them on the chain's darker curve.
   */
  private plainLook(): void {
    liveTone.map = 0
    liveGrade.gain = 1
    liveGrade.lift = 0
    liveGrade.contrast = 0
    liveGrade.toe = 0
    // The next graded frame writes its own grade again.
    this.lastGradeLook = NaN
  }

  /**
   * The burst's frame in the world: two axes square to the sun, so the streaks stay put as the
   * camera turns or rolls. Its drift runs on the wall clock and its phase on the world seed,
   * so every player in a room sees the same burst; reduced motion stops the drift. The sky's
   * cheap rays get the same frame and `skyStrength`.
   */
  private updateBurst(camera: THREE.Camera, skyStrength: number): void {
    const sun = this.sun.sunDirection
    if (!this.reducedMotion?.matches || this.burstClock === 0) this.burstClock = roomSeconds()
    if (!this.worldSeedParam) this.worldSeedParam = params.get('world.seed')
    const seed = Number(this.worldSeedParam?.value ?? 0)
    // Longer streaks as the sun drops toward the horizon.
    const reach = burstReach(sun.y, P.postRayLength.value * (Math.PI / 180))
    // The rays move the sky's light through the air at the camera. With the planetary atmosphere
    // on, that air thins as the camera climbs, and above it there is nothing for a ray to light.
    const share = rayGlowShare(sun.y, P.postRayHighSun.value) * (atmoLive.on > 0 ? atmoLive.air : 1)
    writeBurstFrame(this.burst, sun, seed, this.burstClock, P.postShaftContrast.value, reach)
    // With the reworked shafts the sky's cheap form streaks with the lobby's silk pattern. The
    // reworked pass itself has no streak (issue 470).
    this.burst.silk.value = Number(P.postShaftRework.value) > 0 ? 1 : 0
    this.u.rayShare.value = share
    this.u.rayFill.value = P.postRayFill.value
    const sky = this.sky
    if (sky) {
      const dst = sky.rays.burst, src = this.burst
      ;(dst.sun.value as THREE.Vector3).copy(src.sun.value)
      ;(dst.across.value as THREE.Vector3).copy(src.across.value)
      ;(dst.up.value as THREE.Vector3).copy(src.up.value)
      dst.time.value = src.time.value
      dst.phase.value = src.phase.value
      dst.contrast.value = src.contrast.value
      dst.reach.value = src.reach.value
      dst.negInvReach.value = src.negInvReach.value
      dst.cosCutoff.value = src.cosCutoff.value
      dst.silk.value = src.silk.value
      sky.rays.share.value = share
      sky.rays.fill.value = P.postRayFill.value
      // The physical sun (sky.sunLook 4, issue 470) has shafts only where something breaks the light:
      // the cheap form is a streak pattern with nothing occluding it, so it is not drawn.
      sky.rays.strength.value = sunOpticsLive.on > 0 ? 0 : skyStrength
      sky.raysCamera = camera
    }
  }

  /** Sun position on screen (top-left origin, as the post quad's uv) and its visibility. */
  private updateSun(camera: THREE.Camera, renderer: THREE.WebGPURenderer): number {
    const sun = this.sun.sunDirection
    const cam = camera as THREE.PerspectiveCamera
    const size = renderer.getDrawingBufferSize(this.drawSize)
    const aspect = size.y > 0 ? size.x / size.y : 16 / 9
    this.u.aspect.value = aspect
    this.u.invAspect.value = 1 / Math.max(1e-4, aspect)
    ;(this.u.invScreenSize.value as THREE.Vector2).set(size.x > 0 ? 1 / size.x : 1 / 1920, size.y > 0 ? 1 / size.y : 1 / 1080)
    camera.getWorldDirection(this.forward)
    const inFront = this.forward.dot(sun) > 0.02
    this.tmp.copy(sun).multiplyScalar(Math.min(1000, (cam.far ?? 2000) * 0.5)).add(camera.position).project(camera)
    const su = this.tmp.x * 0.5 + 0.5
    const sv = 0.5 - this.tmp.y * 0.5
    ;(this.u.sunUv.value as THREE.Vector2).set(su, sv)
    this.screenFade = sunScreenFade(su, sv, inFront)
    return this.screenFade * sunHeightFactor(sun.y, P.postLowSun.value)
  }

  private build(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera, spec: GraphSpec): Built {
    const start = longFrames.start()
    try { return this.buildGraph(renderer, scene, camera, spec) }
    finally { longFrames.end('Post chain rebuild', start) }
  }

  private buildGraph(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera, spec: GraphSpec): Built {
    const { key, tier, glowOn, glowMarks, sunProbeOn, shaftsOn, shaftRework, flareOn, flareRework, aoOn, aoStub, aoGtvbao, aoScale, focusOn, focusScale, light, contactStubLight, toneMap, debug, giOn, giStub, cloudsOn, cloudScale, cloudSteps, cloudLook, cloudHighRes, cloudTemporal, cloudChromaClamp, cloudAdaptive, cloudSkySun, cloudGroundLight, cloudBeforeTaau, cloudLightTaps, cloudShape, cloudSoftEdge, fogSteps, fogScale, froxelSlices, froxelSun, froxelMist, beamSum, temporalOn, aaMode, velocityMrt, taauScale, sharpenOn, motionOn, composeOn } = spec
    if (aoOn && !giOn) this.aoStubEverOn = true
    if (light) this.contactStubEverOn = true
    if (velocityMrt) this.velocityMrtEverOn = true
    if (glowMarks) this.glowMarksEverOn = true
    const u = this.u as Record<keyof PostChain['u'], N>
    const disposables: Built['disposables'] = []
    let maskRef: N = null
    let raysRef: N = null
    let raysFirstRef: N = null
    let sunSeenRef: N = null
    let horizontalRef: N = null
    let focusRef: N = null
    const mantaFocus = focusOn ? mantaFocusPass(scene, camera) : undefined
    if (mantaFocus) disposables.push(mantaFocus.pass)
    let fogMarchedRef: N = null
    let fogAveragedRef: N = null
    let fogVolumeRef: N = null
    // The volumetric cloud layer when it runs (its alpha is cover), for the shaft mask.
    let cloudCover: N = null
    const isTaau = aaMode === 1 || aaMode === 3
    const needsVelocityMrt = velocityMrt
    // Never turn 4x MSAA ON when dropping to Low ('base'): keep single-sample like Medium..Ultra
    // TAAU so Medium -> Low shares sampleCount = 1 pipelines with zero MSAA recompile (#408).
    const msaaOff = temporalOn || aaMode === 2 || tier === 'base'
    const scenePass = pass(scene, camera, msaaOff ? { samples: 0 } : {})
    const cloudMsaa = !msaaOff && renderer.samples > 0
    // Unify WebGPU scenePass colorSpace across full, lite, and base tiers so Auto drops never
    // re-key WebGPU render pipelines on target colorSpace mismatch (#408).
    if (this.isWebGPU(renderer)) scenePass.renderTarget.texture.colorSpace = THREE.LinearSRGBColorSpace
    if (isTaau && taauScale < 0.999) scenePass.setResolutionScale(taauScale)
    const velocity = needsVelocityMrt ? this.sharedVelocity : null
    if (velocity) {
      scenePass.setMRT(this.sharedVelocityMrt)
      // Allocate the 'velocity' MRT attachment even when temporalOn/motionOn are false (e.g. Low 'base'
      // after a Cinematic drop), so renderTarget.textures keeps the exact 2-attachment layout (#408).
      scenePass.getTextureNode('velocity')
    }
    disposables.push(scenePass as never)
    let color: N = scenePass.getTextureNode('output')
    const depth: N = scenePass.getTextureNode('depth')
    let temporalNode: N = null
    if (temporalOn) {
      // Use zero-copy ping-pong TAAUNode for both native 1.0x Cinematic/Ultra (with Velocity MRT)
      // and sub-resolution TAAU, avoiding Three TRAANode's two full-screen copyTextureToTexture blits.
      temporalNode = taau(color, depth, velocity ? scenePass.getTextureNode('velocity') : null, camera, isTaau ? taauScale : 1)
      if (isTaau && !velocity) temporalNode.playerVehicle = this.playerVehicle
      color = temporalNode.getTextureNode()
      disposables.push(temporalNode)
    }
    const hot: N = u.bloomThreshold.mul(HOT_CLAMP)

    // AO belongs in indirect lighting, before direct light, emissive and fog are added.
    // Keep prepass lighting separate and disabled: otherwise the normals pass updates the
    // sun's shadow maps before the beauty pass and can poison the nearest cascade.
    let aoNode: N = null
    let aoFilterNode: BilateralAONode | null = null
    let sssNode: N = null
    let giNode: N = null
    let contactTex: N = null
    let prePass: ReturnType<typeof pass> | null = null
    if (aoOn || light || giOn) {
      // Every consumer (GTAO, SSS contact shadows, SSGI) runs at half resolution.
      // Rendering the opaque prepass at 0.5x cuts prepass fragment and MRT bandwidth by 75%.
      prePass = pass(scene, camera, { samples: 0 })
      prePass.setResolutionScale(aoScale)
      prePass.name = giOn ? 'Indirect light source' : 'Occlusion normals and depth'
      prePass.transparent = false
      prePass.setMRT(giOn ? this.sharedGiMrt : this.sharedNormalsMrt)
      // The source pass must never inherit the final pass's screen-space lighting:
      // that would feed its own GI/contact textures back into their input.
      prePass.contextNode = context({ normalsOnly: !giOn, ao: null, indirectDiffuse: null, shadow: null })
      // Always give prePass its own Lighting instance so Three allocates a dedicated
      // RenderList for (scene, camera, prePass.lighting). Without this on Ultra (giOn),
      // prePass shares scenePass's RenderList and hiding skipSet shrinks renderList.opaque
      // mid-iteration inside scenePass._renderObjects.
      const prePassLighting = new THREE.Lighting()
      if (!giOn) prePassLighting.enabled = false
      prePass.lighting = prePassLighting
      disposables.push(prePassLighting)
      // Hide fine grass and underwater seabed flora during the half-res prepass so Cinematic/Ultra
      // GTAO/SSS do not rasterize ~200k sub-pixel flora triangles into a 0.5x normal buffer.
      const prePassNode = prePass as N
      const origUpdateBefore = prePassNode.updateBefore.bind(prePassNode)
      const hiddenScratch: THREE.Object3D[] = []
      let prePassWarmed = false
      prePassNode.updateBefore = (frame: N) => {
        if (prePassWarmed && !this.covered && !this.warmPreset && !this.prePassWanted) return undefined
        prePassWarmed = true
        const skipSet = getPrePassSkip(scene)
        const normalsSkipSet = !giOn ? getNormalsOnlyPrePassSkip(scene) : undefined
        // When !giOn, prePass outputs only normalView + depth (Output colour is discarded by MRT).
        // Detach scene.fogNode and scene.environment during the prepass so opaque materials do not
        // compile or execute dead fog/underwater/aerial/IBL shaders on every half-res frame.
        const savedFog = !giOn ? (scene as N).fogNode : null
        const savedEnv = !giOn ? scene.environment : null
        if (!giOn) {
          ;(scene as N).fogNode = null
          scene.environment = null
        }
        hiddenScratch.length = 0
        if (skipSet && skipSet.size > 0) {
          for (const obj of skipSet) {
            if (obj.visible) {
              obj.visible = false
              hiddenScratch.push(obj)
            }
          }
        }
        if (normalsSkipSet && normalsSkipSet.size > 0) {
          for (const obj of normalsSkipSet) {
            if (obj.visible) {
              obj.visible = false
              hiddenScratch.push(obj)
            }
          }
        }
        try {
          return origUpdateBefore(frame)
        } finally {
          if (!giOn) {
            ;(scene as N).fogNode = savedFog
            scene.environment = savedEnv
          }
          for (let i = 0; i < hiddenScratch.length; i++) hiddenScratch[i].visible = true
          hiddenScratch.length = 0
        }
      }
      disposables.push(prePass as never)
    }
    const normals: N = prePass?.getTextureNode(giOn ? 'normal' : 'output')
    let giFilteredRef: N = null
    if (giOn) {
      const sourceDepth: N = prePass!.getTextureNode('depth')
      giNode = ssgi(prePass!.getTextureNode('output'), sourceDepth, normals, camera as THREE.PerspectiveCamera)
      // Fixed sampling and a depth/normal-aware spatial filter work without temporal
      // history. Only visible surfaces contribute; the existing sky/ground fill remains.
      // SSGINode also outputs AO in the same half-res raymarch pass; pack denoised GI (.rgb)
      // and SSGI AO (.a) into one half-res rgba16float RTT so scenePass samples both in a
      // single fetch and never binds SSGI.AO directly (preventing a WebGPU read/write hazard).
      // When `?ao=gtvbao` is active (#1656), feed GT-VBAO into `.a` instead of SSGI.AO.
      giNode.useTemporalFiltering = false
      giNode.resolutionScale = aoScale
      giNode.sliceCount.value = 2
      giNode.stepCount.value = 6
      if (aoOn && aoGtvbao) {
        aoNode = new PreparedGTVBAONode(sourceDepth, normals, camera)
        aoNode.resolutionScale = aoScale
        aoNode.useTemporalFiltering = !!temporalNode
        aoNode.covered = () => this.covered
        disposables.push(aoNode)
      }
      const filter = denoise(giNode.getGINode(), { depth: sourceDepth, normal: normals, camera, quality: 'fast' })
      const camNear = reference('near', 'float', camera)
      const camFar = reference('far', 'float', camera)
      const aoPacked: N = !aoOn
        ? float(1)
        : aoNode
          ? Fn(() => {
            // PreparedGTVBAONode skips drawing once warmed when scale <= 0.001 (#667 lava/deep-water
            // suppression), leaving the last pre-dive frame in GTVBAO.AO. Gate the Ultra pack on
            // aoNode.scale > 0.001 so stale pre-dive AO never stays stuck in filtered.a.
            const out = float(1).toVar()
            If(aoNode.scale.greaterThan(0.001), () => {
              out.assign(bilateralAoSample(texture(aoNode.getTextureNode().value), sourceDepth, normals, camNear, camFar, u.invScreenSize))
            })
            return out
          })()
          : bilateralAoSample(giNode.getAONode(), sourceDepth, normals, camNear, camFar, u.invScreenSize)
      const filtered: N = rtt(
        vec4((filter as N).rgb, aoPacked),
        null,
        null,
        { resolutionScale: aoScale, type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: false },
      )
      disposables.push(giNode, filter, filtered)
      giFilteredRef = filtered
    }
    if (giOn || giStub || aoOn || aoStub || light || contactStubLight) {
      if (aoOn && !giOn) {
        const preDepth = prePass!.getTextureNode('depth')
        aoNode = aoGtvbao
          ? new PreparedGTVBAONode(preDepth, normals, camera)
          : new PreparedGTAONode(preDepth, normals, camera)
        aoNode.resolutionScale = aoScale
        if (!aoGtvbao) aoNode.samples.value = 8
        aoNode.useTemporalFiltering = !!temporalNode
        aoNode.covered = () => this.covered
        aoFilterNode = new BilateralAONode(texture(aoNode.getTextureNode().value), preDepth, normals, camera, u.invScreenSize, u.aoActive, () => this.covered)
        aoFilterNode.resolutionScale = aoScale
        disposables.push(aoNode, aoFilterNode)
      }
      if (light) {
        // Our own march (ContactShadowNode.ts, issue 488): three's stock SSSNode speckled open
        // ground in a pattern fixed to the screen. Its noise moves each frame only when the
        // temporal filter is there to average it, and it is skipped at night, dusk and dawn
        // once its shader is built (ContactShadowNode.shouldDraw).
        sssNode = contactShadow(prePass!.getTextureNode('depth'), normals, camera, light, { temporal: !!temporalNode, covered: () => this.covered, debug: debug >= 4 ? debug - 3 : 0 })
        sssNode.resolutionScale = aoScale
        disposables.push(sssNode)
      }
      const hasGiSlot = giOn || giStub, hasAoSlot = !hasGiSlot && (aoOn || aoStub)
      const contactLight = light ?? contactStubLight
      const ctxKey = `${hasGiSlot ? 'gi' : hasAoSlot ? 1 : 0}|${contactLight ? contactLight.id : 'none'}`
      let cached = this.sharedSceneContextCache.get(ctxKey)
      if (!cached) {
        let ctx: N = null
        let cachedContact: N | null = null
        if (hasGiSlot) {
          // Read through a shared texture, never the pass itself: a lit shader that holds the pass is
          // another shader once the effects are shed, and every switch rebuilt the scenery (#882).
          const giTex = this.sharedGiTexNode
          const giEval = Fn(() => {
            const out = vec4(0, 0, 0, 1).toVar()
            If(u.giActive.greaterThan(0.5), () => { out.assign(giTex.sample(screenUV)) })
            return out
          })().toVar()
          ctx = sceneGIContext(giEval.a, giEval.rgb)
        } else if (hasAoSlot) {
          const aoTex = this.sharedAoTexNode
          const aoEval = Fn(() => {
            const out = float(1).toVar()
            If(u.aoActive.greaterThan(0.5), () => { out.assign(aoTex.sample(screenUV).r) })
            return out
          })
          ctx = builtinAOContext(aoEval())
        }
        if (contactLight) {
          // A 2x2 box of bilinear reads on the half-res target: an even upsample that also averages
          // the per-frame jitter before the temporal filter sees it.
          const raw = this.sharedContactTexNode
          const blurAt = Fn(() => {
            const out = float(1).toVar()
            // Uniform branch: at night/dusk/dawn or when shed every opaque pixel skips all 4 half-res fetches.
            If(u.contactActive.greaterThan(0.001), () => {
              const p = screenUV.toVar()
              const px = u.invScreenSize.toVar()
              out.assign(raw.sample(p.add(vec2(px.x.negate(), px.y.negate()))).r
                .add(raw.sample(p.add(vec2(px.x, px.y.negate()))).r)
                .add(raw.sample(p.add(vec2(px.x.negate(), px.y))).r)
                .add(raw.sample(p.add(px)).r).mul(0.25))
            })
            return out
          })
          const contact = blurAt()
          cachedContact = contact
          // Apply contact occlusion only to this light. Ambient fill, headlights, emissive
          // lava and atmospheric fog must not be darkened by the sun's contact shadows.
          ctx = context({
            ...(ctx?.value as object | undefined),
            ...(builtinShadowContext(mix(float(1), contact, 0.6), contactLight).value as object),
          })
        }
        cached = { ctx, contactTex: cachedContact }
        this.sharedSceneContextCache.set(ctxKey, cached)
      }
      scenePass.contextNode = cached.ctx
      contactTex = cached.contactTex
      // Reuse the merged ContextNode instance across full-effects and shed scenePasses so
      // RenderObject.getDynamicCacheKey() sees the exact same renderer.contextNode.id and skips
      // recompiling all ~48 lit scene shaders (~4.8 MB WGSL) on Desktop Cinematic and Ultra warm-up and sheds.
      const origGetCtx = (scenePass as N)._getContextNode.bind(scenePass)
      ;(scenePass as N)._getContextNode = (r: N) => {
        const rCtx = r.contextNode
        const mKey = `${ctxKey}|${rCtx.id}|${rCtx.version}`
        let merged = this.sharedMergedContextCache.get(mKey)
        if (!merged) {
          merged = origGetCtx(r)
          this.sharedMergedContextCache.set(mKey, merged)
        }
        return merged
      }
      if (giFilteredRef || aoNode || sssNode) {
        const origSetup = (scenePass as N).setup.bind(scenePass)
        ;(scenePass as N).setup = (builder: N) => {
          // Build aoNode before giFilteredRef so Ultra `?ao=gtvbao` renders GT-VBAO before filtered packs `.a`.
          if (aoNode) aoNode.build(builder)
          if (aoFilterNode) aoFilterNode.build(builder)
          if (giFilteredRef) giFilteredRef.build(builder)
          if (sssNode) sssNode.build(builder)
          return origSetup(builder)
        }
      }
      const origSceneUpdate = scenePass.updateBefore.bind(scenePass)
      scenePass.updateBefore = (frame: N) => {
        this.sharedAoTexNode.value = u.aoActive.value > 0.5
          ? (aoFilterNode ? aoFilterNode.getTextureNode().value : (aoNode ? aoNode.getTextureNode().value : SHED_AO_WHITE_TEX))
          : SHED_AO_WHITE_TEX
        this.sharedContactTexNode.value = u.contactActive.value > 0.001 && sssNode
          ? sssNode.getTextureNode().value
          : SHED_CONTACT_WHITE_TEX
        this.sharedGiTexNode.value = giFilteredRef ? giFilteredRef.value : SHED_GI_TEX
        return origSceneUpdate(frame)
      }
    }

    const wholeLens = uniform(0).setGroup(renderGroup).onRenderUpdate(() => underwaterAmountForCamera(camera))
    const cloudPasses: Built['cloudPasses'] = []
    let cloudHistory: CloudTemporal | undefined
    let cloudPrefixAt: ((view: N) => N) | undefined
    let backdrop: CloudBackdrop | undefined
    let atmosphereAtSurface: ((at: N, view: N) => N) | undefined
    let mistAtSurface: ((at: N, view: N) => N) | undefined
    if (cloudsOn) {
      const source = this.sun as SunSource & { clouds: CloudInputs }
      const march = { scale: cloudScale, steps: cloudSteps, look: cloudLook, lightTaps: cloudLightTaps, skipHighLayers: cloudHighRes, temporalJitter: cloudTemporal, reduced: tier === 'base', adaptive: cloudAdaptive, shape: cloudShape, softEdge: cloudSoftEdge, skySun: cloudSkySun, groundLight: cloudGroundLight }
      const marched: N = cloudVolume(depth, u, source, march)
      // The strata preview averages the march's per-pixel offsets over neighbours, at the
      // volume's own resolution, so the offsets leave no pattern (cloudStrata.ts).
      cloudPasses.push(marched)
      let volume: N = marched
      if (cloudTemporal) {
        cloudHistory = new CloudTemporal(marched, depth, u, cloudScale, this.sun.clouds!, { chromaClamp: cloudChromaClamp })
        volume = cloudHistory.outputTexture
        disposables.push(marched, cloudHistory)
      } else if (cloudLook) {
        const averaged: N = filterCloudVolume(marched, depth, u.projInv, cloudScale, 'box', tier === 'base')
        if (cloudScale <= 0.25) {
          volume = averaged
          disposables.push(marched)
          cloudPasses.push(volume)
        } else {
          volume = filterCloudVolume(averaged, depth, u.projInv, cloudScale, 'cross')
          disposables.push(marched, averaged)
          cloudPasses.push(averaged, volume)
        }
      }
      cloudCover = volume
      disposables.push(volume)
      if (cloudBeforeTaau) {
        const prefix = { ...march, skipHighLayers: false, temporalJitter: false }
        cloudPrefixAt = view => cloudVolume(null, u, source, prefix, view)
      }
    }
    if (cloudBeforeTaau) {
      // Inline in the caller's shader. The march reads fragment coordinates and uses
      // bindings from that shader's render and object groups.
      atmosphereAtSurface = Fn(([at, view]: [N, N]) => {
        const layer = vec4(0).toVar()
        const pw = evalPostWaterSurface(at, u.projInv, u.camWorld).toVar()
        const dry = float(1).sub(postWaterMedium(pw, wholeLens)).toVar()
        If(dry.greaterThan(0.0005), () => {
          if (cloudPrefixAt) If(u.cloudActive.greaterThan(0), () => {
            layer.assign(cloudPrefixAt!(view).mul(dry.mul(u.cloudActive)))
            const banks = this.sun.fogLayers
            if (banks?.openBank) {
              const weights = banks.openBank.input.weights
              If(layer.a.greaterThan(0.003).and(unifiedFogOn.greaterThan(0.5)).and(weights.x.add(weights.y).greaterThan(0)), () => {
                const ray = u.camWorld.mul(vec4(view, 0)).xyz.normalize()
                const share = skyBankFactor(banks, u.camPos, ray)!
                layer.assign(vec4(mix(layer.rgb, banks.bankColor.mul(layer.a), share), layer.a))
              })
            }
          })
          if (mistAtSurface) {
            const mist = mistAtSurface(at, view).mul(dry).toVar()
            const mistOpacity = float(mist.a).toVar()
            const transmit = mistOpacity.oneMinus().toVar()
            layer.assign(vec4(layer.rgb.mul(transmit).add(mist.rgb), layer.a.mul(transmit).add(mistOpacity)))
          }
        })
        return layer
      })
      backdrop = new CloudBackdrop(scenePass, cloudCover, this.isWebGPU(renderer), atmosphereAtSurface(screenUV, positionView), !!temporalNode, cloudMsaa, `clouded-${tier}`)
      if (temporalNode) temporalNode.cloudBackdrop = backdrop
      else {
        color = backdrop.outputTexture
        disposables.push(backdrop)
      }
    }
    const inlineCloud = cloudCover && { volume: backdrop?.volume ?? cloudCover }

    // The scene colour as the eye sees it this frame: heat shimmer bends where it reads from,
    // camera motion blur smears it. A vehicle touching or going into a liquid never blurs or
    // tints the frame: only the camera itself crossing a surface changes the picture, and that
    // is the scene fog's job (src/world/water/underwater.ts), not a screen effect.
    const base = Fn((_: unknown[], builder: N) => {
      const p = uv().toVar()
      // Heat shimmer: air above glowing lava bends. Look a little below this pixel on screen
      // (uv grows downward); if that is lava-hot (bright and orange, so white headlights do
      // not count), wobble where this pixel reads from. One extra tap; strength follows heat.
      If(u.heat.greaterThan(0.001), () => {
        const below = color.sample(p.add(vec2(0, 0.025))).rgb.mul(u.exposure).toVar()
        if (useShaderF16(builder)) {
          enableF16(builder)
          const hot = (heatShimmerHotF16({ belowIn: below }) as N).toVar()
          If(hot.greaterThan(0.001), () => {
            const t = u.time
            const wob = vec2(sin(p.y.mul(170).add(t.mul(7.3))).add(sin(p.y.mul(97).sub(t.mul(4.1))).mul(0.6)), sin(p.x.mul(130).add(t.mul(5.7))))
            p.addAssign(wob.mul(hot).mul(u.heat).mul(0.0011))
          })
        } else {
          // Skip redHot Hermite, orange division, and three full-res sines on the ~95% of volcanic pixels not above orange lava.
          If(below.r.greaterThan(0.6).and(below.r.mul(0.75).sub(below.b).greaterThan(0.00025)), () => {
            const redHot = float(1).toVar()
            If(below.r.lessThan(2.2), () => { redHot.assign(hermite(below.r, 0.6, 1 / 1.6)) })
            const oFrac = below.r.sub(below.b).div(below.r.add(0.001)).toVar()
            const orange = float(1).toVar()
            If(oFrac.lessThan(0.6), () => { orange.assign(hermite(oFrac, 0.25, 1 / 0.35)) })
            const hot = redHot.mul(orange).toVar()
            If(hot.greaterThan(0.001), () => {
              const t = u.time
              const wob = vec2(sin(p.y.mul(170).add(t.mul(7.3))).add(sin(p.y.mul(97).sub(t.mul(4.1))).mul(0.6)), sin(p.x.mul(130).add(t.mul(5.7))))
              p.addAssign(wob.mul(hot).mul(u.heat).mul(0.0011))
            })
          })
        }
      })
      const c = (motionOn ? motionBlurred(color, depth, p, {
        projInv: u.projInv, prevClipFromView: u.prevClipFromView,
        invVehicleView: u.invVehicleView, prevVehicleClip: u.prevVehicleClip,
        vehicleHalfExtents: u.vehicleHalfExtents, depthBias: u.motionDepthBias,
        velocityTex: velocity ? scenePass.getTextureNode('velocity') : null,
        amount: u.motionAmount, nearFade: u.motionNear, maxBlur: u.motionMax, ditherOffset: u.ditherOffset,
      }) : color.sample(p).rgb).toVar()
      return c
    })
    interface HdrPixelCtx {
      p: N
      pw: N
      d0: N
      hasDepth: N
      vis: N
      view: N
      invDist: N
      dist: N
      ray: N
      builder: N
      sampleDepth: (at: N) => N
      ensureDepth: () => void
      ensureView: () => void
      ensureRay: () => void
    }
    const sampleDepthFn = (at: N) => depth.sample(at).level(float(0)).r
    // Pure typed helper (zero captured uniforms) safe across multiple NodeBuilder instances.
    const viewInvDistFn = Fn(([at, d, projInv]: [N, N, N]) => {
      const v = getViewPosition(at, d, projInv).toVar()
      const sq = dot(v, v).max(1e-10).toVar()
      return vec4(v, inverseSqrt(sq))
    }, { at: 'vec2', d: 'float', projInv: 'mat4', return: 'vec4' })
    const hdrStages: Array<(inHdr: N, ctx: HdrPixelCtx) => N> = []
    // Share one vertex-hoisted 4-neighbor UV varying when FXAA-lite or RCAS runs at full resolution.
    const vNbrUv: N = (aaMode === 2 || sharpenOn)
      ? vec4(uv().x.sub(u.invScreenSize.x), uv().x.add(u.invScreenSize.x), uv().y.sub(u.invScreenSize.y), uv().y.add(u.invScreenSize.y)).toVarying('vPostNbrUv')
      : null
    if (aaMode === 2) {
      // Single-pass FXAA-lite edge smoothing (MSAA off, zero extra render target).
      const edgeAA = Fn(([cM]: [N], b: N) => {
        const p = uv().toVar()
        const cN = color.sample(vec2(p.x, vNbrUv.z)).level(float(0)).rgb.toVar()
        const cS = color.sample(vec2(p.x, vNbrUv.w)).level(float(0)).rgb.toVar()
        const cW = color.sample(vec2(vNbrUv.x, p.y)).level(float(0)).rgb.toVar()
        const cE = color.sample(vec2(vNbrUv.y, p.y)).level(float(0)).rgb.toVar()
        if (useShaderF16(b)) {
          enableF16(b)
          return edgeAaF16({ cMIn: cM, cNIn: cN, cSIn: cS, cWIn: cW, cEIn: cE })
        }
        const out = vec3(cM).toVar()
        const luma = (v: N) => dot(v, vec3(0.299, 0.587, 0.114))
        const lM = luma(cM).toVar(), lN = luma(cN).toVar(), lS = luma(cS).toVar(), lW = luma(cW).toVar(), lE = luma(cE).toVar()
        const lMin = min(lM, min(min(lN, lS), min(lW, lE)))
        const lMax = max(lM, max(max(lN, lS), max(lW, lE))).toVar()
        const range = lMax.sub(lMin).toVar()
        const edgeLo = max(float(0.0312), lMax.mul(0.125)).toVar()
        // Skip edge orientation and blending math on flat sky/ground pixels (~75% of screen).
        If(range.greaterThan(edgeLo), () => {
          const edgeHi = max(float(0.0625), lMax.mul(0.25)).toVar()
          const edge = float(1).toVar()
          If(range.lessThan(edgeHi), () => { edge.assign(smoothstep(edgeLo, edgeHi, range)) })
          const horiz = abs(lN.add(lS).sub(lM.mul(2)))
          const vert = abs(lW.add(lE).sub(lM.mul(2)))
          const avgH = cW.add(cE).mul(0.5)
          const avgV = cN.add(cS).mul(0.5)
          const blended = mix(avgV, avgH, step(vert, horiz))
          out.assign(mix(cM, blended, edge.mul(0.5)))
        })
        return out
      })
      hdrStages.push((inHdr) => edgeAA(inHdr))
    }
    if (sharpenOn) {
      // Inline 5-tap Contrast-Adaptive Sharpening (RCAS, zero extra render pass).
      // Guard on live u.sharpen and skip far-plane sky pixels (depth >= 0.99995) so ~35-45%
      // sky/horizon pixels skip all 4 full-res RGBA16F neighbor reads and RCAS ALU while
      // caching ctx.d0 for downstream skyBanks and sun effects (#445).
      const rcas = (c: N, ctx: HdrPixelCtx): N => {
        const out = vec3(c).toVar()
        If(u.sharpen.greaterThan(0.001), () => {
          ctx.ensureDepth()
          If(ctx.d0.lessThan(0.99995), () => {
            const p = ctx.p
            const n = color.sample(vec2(p.x, vNbrUv.z)).level(float(0)).rgb.toVar()
            const s = color.sample(vec2(p.x, vNbrUv.w)).level(float(0)).rgb.toVar()
            const w = color.sample(vec2(vNbrUv.x, p.y)).level(float(0)).rgb.toVar()
            const e = color.sample(vec2(vNbrUv.y, p.y)).level(float(0)).rgb.toVar()
            if (useShaderF16(ctx.builder)) {
              enableF16(ctx.builder)
              out.assign(rcasCombineF16({ cIn: out, nIn: n, sIn: s, wIn: w, eIn: e, sharpenIn: u.sharpen }))
            } else {
              const mn = min(out, min(min(n, s), min(w, e))).toVar()
              const mx = max(out, max(max(n, s), max(w, e))).toVar()
              // Flat sky/water/road neighborhoods have zero contrast to sharpen: skip vec3 div + sqrt + div.
              If(dot(mx.sub(mn) as N, vec3(1)).greaterThan(0.003), () => {
                // Adaptive weight suppresses ringing on high-contrast specular edges.
                const amp = clamp(min(mn, vec3(2).sub(mx)).div(max(mx, vec3(1e-4))), vec3(0), vec3(1)).sqrt()
                const k = amp.mul(u.sharpen.mul(-0.22)).toVar()
                out.assign(max(out.add(n.add(s).add(w).add(e).mul(k)).div(vec3(1).add(k.mul(4))), vec3(0)))
              })
            }
          })
        })
        return out
      }
      hdrStages.push((inHdr, ctx) => rcas(inHdr, ctx))
    }
    // Composite inline clouds and distant fog banks across the sky (unifiedFog.ts, issue 389).
    // When both are active, share one depth read, one view ray, one waterline visibility, and
    // one skyBankFactor expansion instead of duplicating the fog-bank shader in two passes.
    const skyBanks = (this.sun as SunSource).fogLayers
    const cloudStages: Array<(inHdr: N, ctx: HdrPixelCtx, opacity?: N) => N> = backdrop ? [] : hdrStages
    const edgeSky = inlineCloud && backdrop ? this.sky : null
    const compositeAtmosphere = (inHdr: N, rawCloud: N, bankShare: N, ctx: HdrPixelCtx, opacity?: N): N => {
      const cloud = edgeSky ? vec4(rawCloud).toVar() : rawCloud
      if (edgeSky) {
        const daylight = edgeSky.cloudGlacialDaylight
        // Reuse clear depth on the backdrop composite so thin Alpine cloud edges blend cleanly
        // into the rendered sky without overriding the 3D volume with 2D white sheets (#800).
        If(daylight.greaterThan(0.001).and(cloud.a.greaterThan(0.0005)).and(cloud.a.lessThan(0.60))
          .and(ctx.hasDepth.greaterThan(0.5)).and(ctx.d0.equal(1)), () => {
          ctx.ensureRay()
          const peak = max(inHdr.r, max(inHdr.g, inHdr.b)).toVar()
          If(peak.lessThanEqual(CLOUD_SUN_TRIGGER_LO).and(ctx.ray.y.greaterThan(0.015)).and(dot(ctx.ray, edgeSky.sunDirection).lessThan(0.9975)), () => {
            const diffuse = inHdr.mul(cloud.a).toVar()
            cloud.rgb.assign(sierraCloudEdgeRadiance(cloud.rgb, diffuse, cloud.a, daylight))
          })
        })
      }
      const bankColor = skyBanks?.bankColor ?? vec3(0)
      if (!opacity) return mix(cloudCompositeHdr(inHdr, cloud), bankColor, bankShare)
      // Store a premultiplied layer for the native MSAA blit. The GPU applies it over each
      // original color sample, preserving coverage at geometry edges and in later draws.
      opacity.assign(float(1).sub(cloudHdrBackgroundScale(inHdr, cloud.a).mul(float(1).sub(bankShare))))
      return mix(cloud.rgb, bankColor, bankShare)
    }
    const cloudDepth = backdrop ? texture(scenePass.getTexture('depth')) : depth
    const hasBackdropSkyBanks = Boolean(backdrop && skyBanks?.openBank)
    const hasPostSkyBanks = Boolean((inlineCloud || backdrop) && skyBanks?.openBank)
    if (hasPostSkyBanks) {
      const compositeCloudAndSkyBanks = (inHdr: N, ctx: HdrPixelCtx, opacity?: N): N => {
        const vis = ctx.vis
        const cloud = vec4(0).toVar()
        // Skip full-res cloud bilateral upsample while clouds are off or submerged underwater.
        if (inlineCloud) If(u.cloudActive.greaterThan(0).and(vis.greaterThan(0.0005)), () => {
          const deck = sampleCompositeCloud(inlineCloud.volume, cloudDepth, u.projInv, float(1), ctx.d0, ctx, tier === 'base', cloudShape > 0)
          cloud.assign(deck.mul(vis.mul(u.cloudActive)))
        })
        const bankShare = float(0).toVar()
        const weights = skyBanks!.openBank!.input.weights
        If(unifiedFogOn.greaterThan(0.5).and(weights.x.add(weights.y).greaterThan(0)), () => {
          const p = ctx.p
          const openSkyAboveSea = float(0).toVar()
          // Only paint open-sky banks here when inside CloudBackdrop (before transparents).
          // Without CloudBackdrop, AlienSkyMesh already painted open-sky banks before transparents,
          // so only fog the inline cloud layer here (#1048).
          if (hasBackdropSkyBanks) {
            // Test seaShieldOpen using vertex-interpolated ctx.ray BEFORE touching the full-res depth
            // buffer: pixels below the horizon (~55-65% of the screen) with no cloud skip ALL depth reads.
            If(vis.greaterThan(0.0005), () => {
              ctx.ensureRay()
              openSkyAboveSea.assign(seaShieldOpenSoft(u.camPos.y.add(skyBankSeaLift(u.camPos.y)), ctx.ray.y))
            })
          }
          const hasCloud = cloud.a.greaterThan(0.003).toVar()
          const aboveSea = hasBackdropSkyBanks ? openSkyAboveSea.greaterThan(0.005).toVar() : float(0).greaterThan(1)
          const needBank = hasBackdropSkyBanks ? hasCloud.or(aboveSea) : hasCloud
          If(needBank, () => {
            ctx.ensureDepth()
            const d0 = ctx.d0
            const cloudNeed = hasCloud.and(d0.lessThan(0.99995)).toVar()
            if (hasBackdropSkyBanks) {
              const far = float(d0).toVar()
              const edge = float(1).toVar()
              if (tier === 'full') If(aboveSea.and(far.lessThan(0.99995)), () => {
                edge.assign(0.5)
                const t = backdrop ? vec2(1).div(vec2(cloudDepth.size())) : u.invScreenSize
                far.assign(max(
                  max(ctx.sampleDepth(p.add(vec2(t.x, 0))), ctx.sampleDepth(p.sub(vec2(t.x, 0)))),
                  max(ctx.sampleDepth(p.add(vec2(0, t.y))), ctx.sampleDepth(p.sub(vec2(0, t.y)))),
                ))
              })
              const skyOpen = far.greaterThanEqual(0.99995).and(aboveSea).toVar()
              If(cloudNeed.or(skyOpen), () => {
                ctx.ensureRay()
                const share = skyBankFactor(skyBanks!, u.camPos, ctx.ray)!.toVar()
                If(cloudNeed.and(share.greaterThan(0)), () => {
                  cloud.assign(vec4(mix(cloud.rgb, skyBanks!.bankColor.mul(cloud.a), share), cloud.a))
                })
                If(skyOpen, () => {
                  bankShare.assign(share.mul(edge).mul(vis).mul(openSkyAboveSea))
                })
              })
            } else {
              If(cloudNeed, () => {
                ctx.ensureRay()
                const share = skyBankFactor(skyBanks!, u.camPos, ctx.ray)!.toVar()
                If(share.greaterThan(0), () => {
                  cloud.assign(vec4(mix(cloud.rgb, skyBanks!.bankColor.mul(cloud.a), share), cloud.a))
                })
              })
            }
          })
        })
        return compositeAtmosphere(inHdr, cloud, bankShare, ctx, opacity)
      }
      cloudStages.push(compositeCloudAndSkyBanks)
    } else if (inlineCloud) {
      const compositeCloud = (inHdr: N, ctx: HdrPixelCtx, opacity?: N): N => {
        const result = vec3(opacity ? vec3(0) : inHdr).toVar()
        const vis = ctx.vis
        If(u.cloudActive.greaterThan(0).and(vis.greaterThan(0.0005)), () => {
          const deck = sampleCompositeCloud(inlineCloud.volume, cloudDepth, u.projInv, float(1), ctx.d0, ctx, tier === 'base', cloudShape > 0)
          const cloud = deck.mul(vis.mul(u.cloudActive)).toVar()
          result.assign(compositeAtmosphere(inHdr, cloud, float(0), ctx, opacity))
        })
        return result
      }
      cloudStages.push(compositeCloud)
    }
    if (fogSteps > 0) {
      // Volumetric fog lies in front of the clouds, so it goes over them. The march is filtered
      // twice at its own resolution with the cloud volume's filter (both are premultiplied rgba,
      // and its nine start offsets cancel), then brought to full resolution depth-aware.
      const reversedDepth = Boolean((renderer as unknown as { reversedDepthBuffer?: boolean }).reversedDepthBuffer)
      const marched: N = volumetricFog(depth, u, this.sun as SunSource, {
        light: () => findSun(scene), shadowsEnabled: () => renderer.shadowMap.enabled, reversedDepth, amount: u.fog,
      }, { steps: fogSteps, scale: fogScale })
      const averaged: N = filterCloudVolume(marched, depth, u.projInv, fogScale)
      const volume: N = filterCloudVolume(averaged, depth, u.projInv, fogScale, 'cross')
      averaged.renderTarget!.texture.name = 'Fog radiance and opacity, filtered'
      volume.renderTarget!.texture.name = 'Fog radiance and opacity, smoothed'
      disposables.push(marched, averaged, volume)
      fogMarchedRef = marched; fogAveragedRef = averaged; fogVolumeRef = volume
      // At a surface the fog stops per pixel at the waterline, as the clouds do.
      // Uniform-guard against u.fog <= 0.001 so sleeping fog passes are never read stale and skip screenMedium + 5 depth taps.
      const sceneFog = backdrop ? texture(volume.value) : volume
      if (backdrop) {
        backdrop.layerDependencies.push(volume)
        mistAtSurface = marched.atView
      }
      const compositeMist = (inHdr: N, ctx: HdrPixelCtx, opacity?: N): N => {
        const out = vec3(inHdr).toVar()
        If(u.fog.greaterThan(0.001), () => {
          const mist = sampleCompositeFog(sceneFog, cloudDepth, u.projInv, ctx.vis).toVar()
          const transmit = mist.a.oneMinus().toVar()
          out.assign(inHdr.mul(transmit).add(mist.rgb))
          if (opacity) opacity.assign(opacity.mul(transmit).add(mist.a))
        })
        return out
      }
      cloudStages.push(compositeMist)
    }

    const froxels = froxelSlices > 0 ? froxelGrid(froxelSlices) : null
    const froxelFog = froxels ? new FroxelFogNode(froxels, camera, this.sun.fogBanks?.input, froxelSun ? {
      source: this.sun,
      light: () => this.resolveSun(scene),
      shadowsEnabled: () => renderer.shadowMap.enabled,
      reversedDepth: renderer.reversedDepthBuffer,
      cloudVisibility: cloudShade,
      covered: () => this.covered || !!this.warmPreset,
      mistMatch: froxelMist,
    } : undefined, beamSum) : undefined
    if (froxelFog) {
      const origFroxelUpdate = froxelFog.updateBefore.bind(froxelFog)
      froxelFog.updateBefore = (frame: N) => {
        if (!this.covered && !this.warmPreset && !this.froxelWanted) {
          froxelFog.active.value = 0
          froxelFog.resetHistory()
          return undefined
        }
        return origFroxelUpdate(frame)
      }
      disposables.push(froxelFog)
      scene.userData.froxelFog = froxelFog.stats
      if (backdrop) {
        backdrop.layerDependencies.push(froxelFog)
        const legacyMist = mistAtSurface
        mistAtSurface = (at, view) => {
          const dist = length(view).toVar()
          const ray = u.camWorld.mul(vec4(view.div(dist.max(1e-5)), 0)).xyz.toVar()
          const stop = min(min(dist, seaShieldDistanceNode(u.camPos.y, ray.y)), inlandAirStop(u.camPos, ray, dist)).toVar()
          if (froxelSun) {
            const mist = froxelFog.lookupVolume(at, stop), beams = froxelFog.beamLight(ray, stop)
            return (beams ? mist.add(vec4(beams, 0)) : mist).mul(u.fog)
          }
          const shafts = froxelFog.lookup(at, stop)
          const legacy = legacyMist?.(at, view).toVar()
          return legacy ? vec4(legacy.rgb.add(shafts), legacy.a) : vec4(shafts, 0)
        }
      }
      const compositeFroxels = (inHdr: N, ctx: HdrPixelCtx, opacity?: N): N => {
        const out = vec3(inHdr).toVar()
        If(froxelFog.active.greaterThan(0.5), () => {
          ctx.ensureView()
          ctx.ensureRay()
          // The translucent sea leaves the seabed in the depth buffer. Stop the air path at the
          // sea as the ray-marched fog does, so distant bed silhouettes cannot modulate water.
          // Inland water stops it the same way, by the water level behind the pixel (#631); a sea or dry
          // cell never shortens the path, so the sea's stop is exactly #612's.
          const distance = min(min(ctx.dist, seaShieldDistanceNode(u.camPos.y, ctx.ray.y)), inlandAirStop(u.camPos, ctx.ray, ctx.dist)).toVar()
          const dry = ctx.vis
          if (froxelSun) {
            // Material fog already accounts for the scene's base extinction.
            const mist = froxelFog.lookupVolume(ctx.p, distance).toVar()
            const weight = dry.mul(u.fog).toVar()
            const mistOpacity = mist.a.mul(weight).toVar()
            const transmit = mistOpacity.oneMinus().toVar()
            out.assign(inHdr.mul(transmit).add(mist.rgb.mul(weight)))
            if (opacity) opacity.assign(opacity.mul(transmit).add(mistOpacity))
            const beams = froxelFog.beamLight(ctx.ray, distance)
            if (beams) out.addAssign(beams.mul(weight))
          } else {
            out.addAssign(froxelFog.lookup(ctx.p, distance).mul(dry))
          }
        })
        return out
      }
      cloudStages.push(compositeFroxels)
    }

    if (focusOn) {
      // Murk focus. Water scatters light slightly off its path, so the picture softens with the
      // metres of water it crossed, not with distance from a focal plane: near kelp, fish and the
      // vehicle stay sharp, the far bed and the open water soften. A sight line that rises
      // leaves the water at the surface, so the sky in the window overhead is as sharp as the
      // water under it is shallow.
      const softnessHere = (p: N, centreLenSq: N = dot(u.focusSubject.xyz, u.focusSubject.xyz)) => Fn(() => {
        const out = float(0).toVar()
        const view = getViewPosition(p, depth.sample(p).level(float(0)).r, u.projInv).toVar()
        const viewSq = dot(view, view).toVar()
        const invDist = inverseSqrt(max(viewSq, 1e-8)).toVar()
        const distance = viewSq.mul(invDist).toVar()
        // Near-field pixels cannot exceed focusNear: skip camWorld, rise division, subject sqrt, and Hermites.
        If(distance.greaterThan(u.focusParams.x), () => {
          const ray = view.mul(invDist).toVar()
          const rise = u.camWorld.mul(vec4(ray, 0)).y.toVar()
          const path = distance.toVar()
          If(rise.greaterThan(1e-4), () => {
            path.assign(min(distance, u.focusDepth.div(rise)))
          })
          If(path.greaterThan(u.focusParams.x), () => {
            const soft = hermite(path, u.focusParams.x, u.focusParams.y).toVar()
            if (mantaFocus) If(mantaFocus.enabled.greaterThan(0.5), () => {
              const hit = mantaFocus.texture.sample(p).level(float(0)).rg.toVar()
              If(hit.y.greaterThan(0.005), () => {
                const wingDistance = hit.x.div(hit.y).toVar()
                // The closest opaque surface still occludes the wing. Only the covered share
                // of this pixel takes the manta's focus, leaving transmitted background soft.
                If(wingDistance.lessThan(distance), () => {
                  const wingSoft = hermite(min(wingDistance, path), u.focusParams.x, u.focusParams.y)
                  soft.assign(mix(soft, wingSoft, hit.y))
                })
              })
            })
            // Skip vehicle-sphere sqrt and invHermite on ~95% of pixels outside the 3.6 m guard radius.
            const edge = u.focusSubject.w
            If(edge.greaterThan(0), () => {
              const along = dot(u.focusSubject.xyz, ray).toVar()
              If(along.greaterThan(0), () => {
                const offSq = centreLenSq.sub(along.mul(along)).max(0).toVar()
                If(offSq.lessThan(edge.mul(edge)), () => {
                  const inside = float(1).toVar()
                  If(offSq.greaterThan(u.focusParams.z.mul(u.focusParams.z)), () => {
                    inside.assign(invHermite(offSq.sqrt(), u.focusParams.z, u.focusParams.w))
                  })
                  soft.mulAssign(float(1).sub(inside))
                })
              })
            })
            out.assign(soft)
          })
        })
        return out
      })()
      // Average each reduced pixel's full source footprint before blurring.
      const options = { resolutionScale: focusScale, type: THREE.HalfFloatType, depthBuffer: false }
      const horizontal = Fn(() => {
        const p = uv().toVar()
        const sum = vec4(0).toVar()
        const footprint = fwidth(p).toVar()
        const size = vec2(color.size()).toVar()
        const invSize = vec2(1).div(size).toVar()
        const centreLenSq = dot(u.focusSubject.xyz, u.focusSubject.xyz).toVar()
        const gather = (count: number, split: boolean) => {
          const invSamples = 1 / (count * count)
          const invCount = 1 / count
          Loop({ start: 0, end: count, type: 'int', condition: '<', name: 'yi' } as never, ({ yi }: N) => {
            const oy = float(yi).add(0.5).mul(invCount).sub(0.5).toVar()
            Loop({ start: 0, end: count, type: 'int', condition: '<', name: 'xi' } as never, ({ xi }: N) => {
              const offset = vec2(float(xi).add(0.5).mul(invCount).sub(0.5), oy)
              const at = p.add(footprint.mul(offset))
              // At the waterline, classify the texel before interpolating any sky colour.
              const q = (split ? at.mul(size).floor().add(0.5).mul(invSize) : at).toVar()
              if (split) {
                If(screenMedium(q, u.projInv, u.camWorld, float(1)).greaterThanEqual(0.999), () => {
                  const w = softnessHere(q, centreLenSq).mul(invSamples).toVar()
                  If(w.greaterThan(0), () => {
                    sum.addAssign(vec4(color.sample(q).level(float(0)).rgb.mul(w), w))
                  })
                })
              } else {
                const w = softnessHere(q, centreLenSq).mul(invSamples).toVar()
                If(w.greaterThan(0), () => {
                  sum.addAssign(vec4(color.sample(q).level(float(0)).rgb.mul(w), w))
                })
              }
            })
          })
        }
        const width = Math.ceil(1 / focusScale)
        // The wide blur (post.underwaterFocusWidth above 0, issue 501): average 4 by 4 source
        // pixels with four bilinear taps one pixel either side of the texel's centre, so the
        // wider spacing below leaves no gaps. Away from a waterline only.
        const wideGather = () => {
          for (const oy of [-1, 1]) for (const ox of [-1, 1]) {
            const q = p.add(vec2(ox, oy).mul(invSize).mul(FOCUS_WIDE_PREFILTER_PX / 4)).toVar()
            const w = softnessHere(q, centreLenSq).mul(0.25).toVar()
            If(w.greaterThan(0), () => {
              sum.addAssign(vec4(color.sample(q).level(float(0)).rgb.mul(w), w))
            })
          }
        }
        If(u.focusSplit.greaterThan(0.5), () => gather(width, true))
          .ElseIf(focusWidthNode.greaterThan(0), wideGather)
          .Else(() => gather(Math.ceil(width / 2), false))
        return sum
      })
      const first: N = rtt(horizontal(), null, null, options)
      const vertical = Fn(() => {
        const p = uv().toVar()
        const sum = vec4(0).toVar()
        const here = softnessHere(p).toVar()
        If(here.greaterThan(0.001), () => {
          const texel = vec2(1).div(vec2(first.size())).toVar()
          // Narrow (width 0): 1.2 texels at most, as shipped. Wide: up to the width asked, held to
          // the widest spacing the prefilter keeps smooth (one texel at a waterline, whose gather
          // is the narrow one; 4 source pixels elsewhere).
          const wide = focusWidthNode.greaterThan(0)
          const wideLimit = select(u.focusSplit.greaterThan(0.5), float(focusSpacingLimit(1)), float(focusSpacingLimit(FOCUS_WIDE_PREFILTER_PX * focusScale)))
          const limit = select(wide, wideLimit, float(FOCUS_BILINEAR_OFFSET))
          const radius = select(wide, focusWidthNode.mul(1 / 900), float(FOCUS_RADIUS))
          const stride = min(texel.mul(limit), vec2(u.invAspect, 1).mul(radius).mul(here)).toVar()
          for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {
            const weight = (x === 0 ? 6 : 5) * (y === 0 ? 6 : 5) / 256
            sum.addAssign(first.sample(p.add(vec2(x, y).mul(stride))).mul(weight))
          }
        })
        return sum
      })
      const focusTex: N = rtt(vertical(), null, null, options)
      disposables.push(first, focusTex)
      horizontalRef = first
      focusRef = focusTex
      const applyFocus = Fn(([sharp, pw]: [N, N]) => {
        const c = vec3(sharp).toVar()
        // In air this branch is the whole cost: one uniform compare.
        If(u.focus.greaterThan(0.001), () => {
          const at = uv().toVar()
          // Full-resolution softness for the mix keeps a near silhouette crisp; at a surface only
          // the pixels below the waterline soften. Skip softnessHere on dry pixels in split-view.
          const wet = postWaterMedium(pw, float(1)).toVar()
          If(wet.greaterThan(0.001), () => {
            const share = hermite(softnessHere(at), 0, 1 / FOCUS_FULL).mul(min(u.focus, 1)).mul(wet).toVar()
            If(share.greaterThan(0.001), () => {
              const blurred = focusTex.sample(at).toVar()
              c.assign(mix(sharp, blurred.rgb.mul(float(1).div(blurred.a.max(1e-5))), share.mul(step(1e-5, blurred.a))))
            })
          })
        })
        return c
      })
      hdrStages.push((inHdr, ctx) => applyFocus(inHdr, ctx.pw))
    }

    if (tier !== 'off') {
      const hasOptics = drawsEffects(tier)
      // The film at the waterline (issue 278, #1328). Where a surface crosses the lens a film of liquid
      // clings to the glass: a wedge a few pixels wide that smears what is seen through it and
      // bends it toward the line. So the air and the water meet in a soft band, not a cut. Kept
      // even in shed `base` graphs (u.meniscus.x == 0 skips all taps away from a split waterline).
      const applyLensWater = Fn(([sharp, pw]: [N, N]) => {
        const c = vec3(sharp).toVar()
        if (hasOptics) {
          If(u.optics.greaterThan(0), () => {
            const at = uv().toVar()
            const radial = at.sub(.5).mul(2).toVar()
            const r2 = radial.dot(radial).toVar()
            // Skip sqrt, screenMedium, and all 3 full-res HDR taps inside the central r <= 0.5 disc (~20% of screen).
            If(r2.greaterThan(0.25), () => {
              const wet = u.optics.mul(postWaterMedium(pw, float(1))).toVar()
              // Skip all 3 full-res HDR taps on dry pixels above the waterline during split-view.
              If(wet.greaterThan(0.001), () => {
                const edge = hermite(r2.sqrt(), 0.5, 1 / 0.88).toVar()
                const offset = radial.mul(u.invScreenSize).mul(edge).mul(wet).toVar()
                const centre = color.sample(at).level(float(0)).toVar()
                const red = color.sample(at.add(offset)).level(float(0)).r.sub(centre.r)
                const blue = color.sample(at.sub(offset)).level(float(0)).b.sub(centre.b)
                c.assign(c.add(vec3(red, 0, blue)).max(0).mul(float(1).sub(edge.mul(wet).mul(u.opticsDepthFade))))
              })
            })
          })
        }
        If(u.meniscus.x.greaterThan(0.01), () => {
          const at = uv().toVar()
          const px = pw.y.toVar()
          const film = meniscusProfile(px, u.meniscus.y).shade.toVar()
          If(film.greaterThan(0.004), () => {
            // One pixel of REFERENCE_HEIGHT across the line, in uv.
            const pixel = u.meniscusAcross.mul(vec2(u.invAspect, 1)).mul(1 / REFERENCE_HEIGHT).toVar()
            // Only the optical thickness varies. Keep the zero of the bend on the
            // same signed distance as the fog, including zoom and camera roll.
            const detail = u.lensFilm.x
            const phase = u.lensFilm.y
            const tangent = vec2(u.meniscusAcross.y.negate(), u.meniscusAcross.x)
            const along = dot(at.sub(.5).mul(vec2(u.aspect, 1)), tangent).toVar()
            const travel = sin(phase).mul(u.lensFilm.z).toVar()
            const swell = sin(along.mul(23).add(travel)).toVar()
            const facets = sin(along.mul(97).sub(travel.mul(2)).add(swell.mul(2))).toVar()
            const curl = swell.mul(.16).add(facets.mul(.07)).add(1).toVar()
            const h = px.mul(u.invMeniscusWidth).toVar()
            const waist = float(1).div(h.mul(h).mul(5).add(1)).toVar()
            const power = mix(float(1), curl.mul(waist.mul(1.65).add(.5)), detail)
            const bend = h.mul(film).mul(u.meniscus.x).mul(-MENISCUS_BEND).mul(power)
            const centre = at.add(pixel.mul(bend)).toVar()
            const sum = color.sample(centre).level(float(0)).rgb.mul(MENISCUS_TAPS[0][1]).toVar()
            const reachPx = u.meniscus.x.mul(float(1).sub(waist.mul(detail).mul(.63))).toVar()
            for (const [offset, weight] of MENISCUS_TAPS.slice(1)) {
              const reach = pixel.mul(reachPx.mul(offset)).toVar()
              const up = color.sample(centre.add(reach)).level(float(0)).rgb.toVar()
              const down = color.sample(centre.sub(reach)).level(float(0)).rgb.toVar()
              sum.addAssign(up.add(down).mul(weight))
              // Opposite red/blue weights on the inner pair conserve a uniform field.
              if (offset === .5) sum.addAssign(up.sub(down).mul(vec3(.047, 0, -.047)).mul(waist).mul(detail).mul(u.lensFilm.z))
            }
            If(detail.greaterThan(0), () => {
              const d = h.div(curl).toVar()
              const ridge = smoothstep(0, .19, abs(d.sub(.105))).oneMinus()
              const inside = smoothstep(0, .34, abs(d.add(.22))).oneMinus()
              const focus = smoothstep(.25, 1, facets.mul(.72).add(swell.mul(.28)))
              const caustic = smoothstep(0, .21, abs(d.add(.54).add(facets.mul(.075)))).oneMinus()
              // The reflection borrows sky and water colour. Limit it in exposed
              // light so a dark lake cannot turn into a white stripe at night.
              const light = u.filmLight
              const glint = float(1).sub(smoothstep(0, .36, length(at.sub(u.sunUv).mul(vec2(u.aspect, 1))))).mul(u.sunVis)
              const sky = vec3(.67, .86, 1).mul(light.w).mul(facets.mul(.025).add(.091))
              const sun = vec3(1, .82, .55).mul(glint).mul(focus.mul(.33).add(.09)).mul(u.lensFilm.z)
              const reflection = sky.add(sun).mul(u.invExposure).mul(ridge)
              const scatter = light.rgb.mul(inside.mul(.18).add(caustic.mul(focus).mul(u.lensFilm.z).mul(.36)))
              sum.mulAssign(float(1).sub(inside.mul(.36).mul(detail)))
              sum.addAssign(reflection.add(scatter).mul(detail))
            })
            c.assign(mix(sharp, sum, film))
          })
        })
        // On emergence a scalloped sheet drains along projected gravity. One
        // existing scene lookup only inside the moving rim, away from the reticle.
        If(u.lensFilm.w.greaterThan(0), () => {
          const t = u.lensFilm.w
          const at = uv().toVar()
          const q = at.sub(.5).mul(vec2(u.aspect, 1)).toVar()
          const up = u.meniscusAcross
          const x = dot(q, vec2(up.y.negate(), up.x)).toVar()
          const gravity = dot(q, up)
          const beads = sin(x.mul(47).add(sin(x.mul(16)).mul(3))).toVar()
          const edge = gravity.add(t.mul(1.36)).sub(.56).add(sin(x.mul(12)).mul(.056)).add(beads.mul(.017)).toVar()
          const rim = smoothstep(0, .054, abs(edge)).oneMinus().mul(smoothstep(.12, .42, length(q)))
          const fade = smoothstep(0, .14, t).mul(smoothstep(.52, 1, t).oneMinus())
          const wet = rim.mul(fade).mul(u.lensFilm.x).mul(pw.x.oneMinus()).toVar()
          If(wet.greaterThan(.001), () => {
            const shift = up.mul(vec2(u.invAspect, 1)).mul(edge.mul(.28).add(.003))
            const refracted = color.sample(at.add(shift).clamp(0, 1)).level(float(0)).rgb
            const shine = smoothstep(0, .008, abs(edge)).oneMinus().mul(u.filmLight.w).mul(u.invExposure)
            c.assign(mix(c, refracted.add(vec3(.08, .11, .12).mul(shine)), wet.mul(.43)))
          })
        })
        return c
      })
      hdrStages.push((inHdr, ctx) => applyLensWater(inHdr, ctx.pw))
    }

    if (glowOn) {
      // Geometry only: open sky (depth at the far plane) never feeds the glow. Facing a low
      // sun, the sky round it is past any useful threshold and bloomed into a white-out over
      // the whole frame; the sun's own light is the shafts' and the flare's job.
      // Roll highlights into the existing hot limit without clipping each channel separately.
      // The knee starts above threshold so ordinary lamps retain their colour and brightness.
      const sampleExposed = (p: N) => {
        const mask = step(depth.sample(p).level(float(0)).r, float(0.99995))
        // Only a marked opening needs a writable mask for the sky beyond it.
        const skyMask = glowMarks ? mask.toVar() : mask
        if (glowMarks) If(glowMarked.greaterThan(0), () => { skyMask.mulAssign(min(scenePass.getTextureNode('output').sample(p).level(float(0)).a, float(1))) })
        const rgb = color.sample(p).level(float(0)).rgb.mul(u.exposure).toVar()
        const peak = max(rgb.r, max(rgb.g, rgb.b)).toVar()
        const shoulder = hot.mul(0.25)
        const excess = peak.sub(hot.sub(shoulder)).max(0).toVar()
        const compressed = peak.sub(excess).add(excess.mul(shoulder).div(excess.add(shoulder).max(1e-5)))
        return rgb.mul(compressed.div(peak.max(1e-5))).mul(skyMask)
      }
      // High and Medium share a graph. Use the existing device profile for its budget,
      // so changing level cannot leave a phone pyramid cached on desktop High.
      const phone = resolvedQualityProfile() === 'mobile'
      const compact = phone && tier !== 'full'
      const glow: N = fastBloom(vec4(0, 0, 0, 1), u.bloom, u.bloomRadius, u.bloomThreshold, {
        sampleAt: sampleExposed,
        chromaWeight: u.bloomChroma,
        knee: u.bloomKnee,
        anamorphic: u.bloomAnamorphic,
        leanPrefilter: tier !== 'full',
        maxMips: compact ? 3 : BLOOM_MIPS,
      })
      if (compact) glow.setResolutionScale(0.25).setMaxBaseSize(440)
      else if (phone) glow.setResolutionScale(0.35).setMaxBaseSize(512)
      else glow.setResolutionScale(0.5).setMaxBaseSize(1024)
      disposables.push(glow)
      const glowTex: N = glow.getTextureNode()
      const addBloom = Fn(([inHdr]: [N]) => {
        const out = vec3(inHdr).toVar()
        // Uniform branch skips the bloom fetch + divide when bloom is 0 or shed.
        If(u.bloom.greaterThan(1e-4), () => {
          out.addAssign(glowTex.rgb.mul(u.invExposure))
        })
        return out
      })
      hdrStages.push((inHdr) => addBloom(inHdr))
    }

    if (sunProbeOn) {
      // Clouds block the sun as terrain does: the volumetric layer's cover when it runs,
      // otherwise the sky shader's own cloud field.
      const skyClouds = (this.sun as SunSource).clouds
      const cloudNode = <T,>(initial: T, read: () => T) => (uniform(initial as never) as N).setGroup(renderGroup).onRenderUpdate(read)
      const skyCloud = skyClouds ? {
        coverage: cloudNode(0, () => (cloudCover && this.u.cloudActive.value >= 1) || skyClouds.atmosphere <= 0 ? 0 : skyClouds.coverage), density: cloudNode(0, () => skyClouds.density),
        scale: cloudNode(0, () => skyClouds.scale), elevation: cloudNode(0, () => skyClouds.elevation), speed: cloudNode(0, () => skyClouds.speed),
        glacialSheets: cloudNode(0, () => skyClouds.sky?.glacialSheets ?? 0),
        offset: uniform(new THREE.Vector2()).setGroup(renderGroup).onRenderUpdate((_f, self) => { self.value.set(skyClouds.offset.x, skyClouds.offset.y) }),
        invFadeTop: cloudNode(1 / (0.03 + 0.06 * 0.5), () => 1 / (0.03 + 0.06 * skyClouds.elevation)),
        scaleOverElev: cloudNode(0.0002 / 0.55, () => skyClouds.scale / (1 - 0.9 * skyClouds.elevation)),
      } : null
      const volumeCover = cloudCover
      const sky = this.sky
      // u.camWorld is an orthonormal rigid transform, so rotating a unit vector preserves unit length.
      const skyDirection = (p: N) => u.camWorld.mul(vec4(getViewPosition(p, float(1), u.projInv).normalize(), 0)).xyz
      // Cloud that looks solid blocks the sun outright; only thin edges let some through.
      // 1x1 sunSeen keeps full 4-octave skyCloudField so #699 cloud-edge glare/flare occlusion
      // matches AlienSkyMesh exactly; quarter-res radial-blurred maskTex opts into leanOctaves on lite.
      // When a latched volumetric-cloud graph drops into a level with post.clouds = 0 (u.cloudActive = 0),
      // fall back to skyCloudField so sun glare and shafts keep matching the procedural sky clouds (#408, #699).
      const cloudAt = (p: N, direction: N, leanOctaves = false) => {
        const volume = float(0).toVar()
        const dome = float(0).toVar()
        if (volumeCover) {
          If(u.cloudActive.greaterThan(0), () => {
            volume.assign(volumeCover.sample(p).level(float(0)).a.mul(u.cloudActive))
          })
          if (skyCloud) {
            If(u.cloudActive.lessThan(1), () => {
              dome.assign(skyCloudField(direction, skyCloud, undefined, leanOctaves).opacity.mul(u.cloudActive.oneMinus()))
            })
          }
        } else if (skyCloud) dome.assign(skyCloudField(direction, skyCloud, undefined, leanOctaves).opacity)
        return { volume, dome }
      }
      // The sun's disc as the glare and lens flare see it through cloud (issue 495, sunGlare.ts): by
      // how covered it looks, on every path. Thin cloud veils a sun that still shows; only cloud that
      // looks solid takes it away. When cloudHighRes is on, volumeCover holds strictly the low cumulus
      // deck (cirrus/mid are composited later at full resolution), so use cumulus thresholds (#699).
      // When volumetric clouds sleep on a latched downward drop (u.cloudActive <= 0), use procedural
      // skyCloudField thresholds (CLOUD_THIN / CLOUD_SOLID).
      const probeOpen = (p: N, direction: N) => {
        const { volume, dome } = cloudAt(p, direction)
        const strata = cloudLook && !cloudHighRes
        const strataDome = strata && !volumeCover
        return sunProbeCloudOpen(volume, strata ? STRATA_THIN : CLOUD_THIN, strata ? STRATA_SOLID : CLOUD_SOLID)
          .mul(sunProbeCloudOpen(dome, strataDome ? STRATA_THIN : CLOUD_THIN, strataDome ? STRATA_SOLID : CLOUD_SOLID))
      }
      // How much of the sun's disc is seen (r) and, when lens flare is enabled, the clamped
      // in-air HDR sun light (gba), once a frame in a 2x1 pass: reads full-res depth at SUN_TAPS
      // sunflower points over the disc via a TSL Loop (#151, #445). The second texel is the disc as
      // the depth alone sees it, terrain and objects over it but not cloud, for the glare (#792).
      // Last frame's probe, copied below: a pass cannot read the target it draws.
      const seenHistory = new THREE.RenderTarget(2, 1, { type: THREE.HalfFloatType, depthBuffer: false })
      const sunSeen = Fn(() => {
        const sum = float(0).toVar()
        const invAspect = u.invAspect
        Loop(SUN_TAPS, ({ i }) => {
          const fi = float(i)
          const r = sqrt(fi.add(0.5).mul(1 / SUN_TAPS)).mul(SUN_PROBE).toVar()
          const a = fi.mul(2.39996323).toVar()
          sum.addAssign(hermite(depth.sample(u.sunUv.add(vec2(invAspect.mul(cos(a).mul(r)), sin(a).mul(r)))).level(float(0)).r, 0.99995, 20000))
        })
        const depthSeen = sum.mul(1 / SUN_TAPS).toVar()
        const out = vec4(depthSeen, 0, 0, 1).toVar()
        If(screenCoordinate.x.lessThan(1), () => {
          const seenVal: N = depthSeen.mul(probeOpen(u.sunUv, skyDirection(u.sunUv)) as N)
          if (!flareOn) {
            out.assign(vec4(seenVal, 0, 0, 1))
            return
          }
          const stepU = invAspect.mul(SUN_PROBE * 0.5)
          const stepV = float(SUN_PROBE * 0.5)
          const rawSun = max(
            max(color.sample(u.sunUv).level(float(0)).rgb, color.sample(clamp(u.sunUv.add(vec2(stepU, 0)), 0, 1)).level(float(0)).rgb),
            max(
              max(color.sample(clamp(u.sunUv.sub(vec2(stepU, 0)), 0, 1)).level(float(0)).rgb, color.sample(clamp(u.sunUv.add(vec2(0, stepV)), 0, 1)).level(float(0)).rgb),
              color.sample(clamp(u.sunUv.sub(vec2(0, stepV)), 0, 1)).level(float(0)).rgb,
            ),
          )
          // Hoist frame-constant screenMedium(u.sunUv) and exposure clamp out of full-res applySunEffects
          // into this probe pass; clamped to [0, SHAFT_CLAMP] (1.5) so HalfFloatType stores it cleanly.
          const sunInAir = float(1).sub(screenMedium(u.sunUv, u.projInv, u.camWorld, float(0)))
          const sunLightAir = min(rawSun.mul(u.exposure), vec3(SHAFT_CLAMP)).mul(sunInAir).toVar()
          out.assign(vec4(seenVal, sunLightAir.r, sunLightAir.g, sunLightAir.b))
        }).Else(() => {
          // The depth's reading eased over time (g), for the glare and the ridge's shade: they reach far
          // round the sun, and a cliff crossing the disc in a few frames stepped the whole sky (#823).
          out.y.assign(easedDiscSeen(texture(seenHistory.texture).sample(vec2(SUN_PROBE_DEPTH_U, 0.5)).level(float(0)).g, depthSeen, u.seenStep))
        })
        return out
      })
      const sunSeenTex: N = rtt(sunSeen(), 2, 1, { type: THREE.HalfFloatType, depthBuffer: false })
      disposables.push(sunSeenTex, seenHistory)
      sunSeenRef = sunSeenTex
      const drawProbe = sunSeenTex.updateBefore.bind(sunSeenTex)
      let ready = false
      // Released with its graph: a later draw makes it again rather than copying into a texture that is gone.
      seenHistory.addEventListener('dispose', () => { ready = false })
      sunSeenTex.updateBefore = (frame: N) => {
        const due = sunSeenTex.autoUpdate || sunSeenTex.textureNeedsUpdate
        if (!ready) { frame.renderer.initRenderTarget(seenHistory); ready = true }
        drawProbe(frame)
        if (due) frame.renderer.copyTextureToTexture(sunSeenTex.renderTarget.texture, seenHistory.texture)
      }
      const sunProbe = sunSeenTex.sample(vec2(SUN_PROBE_SEEN_U, 0.5))
      // The disc as the depth sees it, for the glare (#792): cloud already takes the sun's glow away where
      // it covers it (the dome's own subtraction, the volume's transmittance), so a glare that also answered
      // to cloud took it twice and dug a dark well round a sun hidden in solid cloud.
      // The g is that reading eased over time (#823). The ridge's shade answers to the same one.
      const sunDepthSeen = sunSeenTex.sample(vec2(SUN_PROBE_DEPTH_U, 0.5)).g

      let maskTex: N = null
      let raysTex: N = null
      if (shaftsOn) {
        const skyDirectionVarying = (name: string) => u.camWorld.mul(vec4(getViewPosition(uv(), float(0.5), u.projInv), 0)).xyz.toVarying(name).normalize()
        const cloudOpen = (p: N, direction: N) => {
          const { volume, dome } = cloudAt(p, direction, tier !== 'full')
          // With the strata preview the thin mid and cirrus layers veil the sun without hiding
          // it (their opacity is capped, cloudStrata.ts THIN_LAYER_CAP): only the low deck's
          // body blocks it outright.
          // Reworked: the cloud's own transmittance, continuous, so a beam's edge is as soft as the cloud's.
          if (shaftRework) return float(godRayCloudOpen(volume.add(dome.mul(volume.oneMinus())), this.godRays))
          const vOpen = cloudLook ? invHermite(volume, STRATA_THIN, 1 / (STRATA_SOLID - STRATA_THIN))
            : invHermite(volume, CLOUD_THIN, 1 / (CLOUD_SOLID - CLOUD_THIN))
          const dOpen = cloudLook && !volumeCover ? invHermite(dome, STRATA_THIN, 1 / (STRATA_SOLID - STRATA_THIN))
            : invHermite(dome, CLOUD_THIN, 1 / (CLOUD_SOLID - CLOUD_THIN))
          return vOpen.mul(dOpen)
        }
        // Reworked mask (issue 360): r the sun's light into the air toward this pixel (the warm
        // corona and forward lobe, godRays.ts) times how open the pixel is; g and a that openness.
        const emitterMask = Fn(() => {
          const p = uv().toVar()
          const direction = skyDirectionVarying('vGodRayMaskDir').toVar()
          const cosAngle = dot(direction, this.burst.sun).toVar()
          const out = vec4(0).toVar()
          // godRayShade only acts inside 45 deg of the sun and radial blurs march strictly toward the sun
          // (with <= 2.6 deg spread), so pixels beyond 60 deg (cos <= 0.5) are never read except in debug 3.
          const computeMask = () => {
            const open = hermite(depth.sample(p).level(float(0)).r, 0.99995, 20000).toVar()
            // The emitter as if nothing stood in the way (b), on every pixel, terrain and cloud included: the
            // reference the shade measures against (godRays.ts godRayShade, issue 493). The occluded light (r)
            // is the same number times the openness, so an open ray's two blurs are equal by construction.
            const reference = godRayEmitter(cosAngle, this.godRays).toVar()
            If(open.greaterThan(0.001), () => {
              // Far-plane depth is the sky only where the sea is not in the way (water/seaShield.ts, #414).
              open.mulAssign(seaShieldOpen(u.camPos.y, direction.y))
              open.mulAssign(cloudOpen(p, direction))
            })
            out.assign(vec4(reference.mul(open), open, reference, open))
          }
          if (debug !== 3) If(cosAngle.greaterThan(0.5), computeMask)
          else computeMask()
          return out
        })
        const mask = shaftRework ? emitterMask : Fn(() => {
          const p = uv().toVar()
          const open = hermite(depth.sample(p).level(float(0)).r, 0.99995, 20000).toVar()
          const glow = vec3(0).toVar()
          // Skip skyDirection (projInv + normalize + camWorld) on solid ground pixels when rayShare is 0.
          const needDir = sky ? open.greaterThan(0.001).or(u.rayShare.greaterThan(0.0001)) : open.greaterThan(0.001)
          If(needDir, () => {
            const direction = skyDirectionVarying('vGodRayMaskDir').toVar()
            // Far-plane depth is the sky only where the sea is not in the way (water/seaShield.ts, #414).
            open.mulAssign(seaShieldOpen(u.camPos.y, direction.y))
            // Skip cloud field evaluation on solid ground/vehicle pixels (~55% of the screen).
            If(open.greaterThan(0.001), () => { open.mulAssign(cloudOpen(p, direction)) })
            // maskTex.rgb is only read inside applySunEffects where burstSwing is non-zero (dot > cosCutoff);
            // pad cosCutoff slightly for bilinear sampling and skip Preetham skyScatter on the rest of the mask.
            if (sky) {
              const inCone = dot(direction, this.burst.sun).greaterThan(this.burst.cosCutoff.sub(0.04))
              If(u.rayShare.greaterThan(0.0001).and(inCone), () => {
                glow.assign(rayLight(skyScatter(direction, sky, false), u.rayShare, u.rayFill))
              })
            }
          })
          return vec4(glow, open)
        })
        // Half resolution on the full tier keeps narrow beams; a quarter elsewhere.
        maskTex = rtt(mask(), null, null, { resolutionScale: tier === 'full' ? 0.5 : 0.25, type: THREE.HalfFloatType, depthBuffer: false })
        disposables.push(maskTex)
        maskRef = maskTex
        const taps = shaftRework ? godRayTaps(tier) : shaftTaps(tier)
        // Reworked: two radial blurs toward the sun at a quarter of the frame, the second reading
        // the first, so taps squared evenly spaced samples shape each beam (godRays.ts).
        // Guard each 12-tap loop to a generous cone around the sun (56.6 deg for pass 1, 51.7 deg for pass 2)
        // because godRayShade only reads within 45 deg and all taps march toward the sun.
        const raysFirst: N = shaftRework
          ? rtt(godRayBlur(maskTex, u.sunUv, this.godRays.march.x, this.godRays.march.z, this.godRays.norm.x, taps, u.aspect, u.invAspect, this.godRays.shape.z, dot(skyDirectionVarying('vGodRayBlur1Dir'), this.burst.sun).greaterThan(0.55), u.ditherOffset), null, null, { resolutionScale: 0.25, type: THREE.HalfFloatType, depthBuffer: false })
          : null
        if (raysFirst) { disposables.push(raysFirst); raysFirstRef = raysFirst }
        // How open the way to the sun is, judged near the sun: the march averages the mask's
        // alpha weighted toward the sun's end, where the light comes from, so every pixel on a
        // line out from the sun shares the gap or cloud it passed through. That is a beam.
        const rays = Fn(() => {
          const p = uv().toVar()
          const delta = p.sub(u.sunUv).toVar()
          const kStep = u.shaftLength.mul(1 / taps).toVar()
          const step = delta.mul(kStep.negate()).toVar()
          const dither = interleavedGradientNoise(screenCoordinate.add(u.ditherOffset)).toVar()
          p.addAssign(step.mul(dither))
          // Distance to the sun shrinks linearly along the straight march (post.shaftLength <= 1),
          // so exp(-fromSun / shaftReach) advances as a geometric progression (1 sqrt + 2 exp vs 24 each).
          const dist0 = length(delta.mul(vec2(u.aspect, 1))).toVar()
          const invReach = u.invShaftReach
          const w = exp(dist0.mul(float(1).sub(kStep.mul(dither))).mul(invReach).negate()).toVar()
          const wMul = exp(dist0.mul(kStep).mul(invReach)).toVar()
          const sum = float(0).toVar()
          const squares = float(0).toVar()
          const total = float(1e-4).toVar()
          Loop(taps, () => {
            const a = maskTex.sample(p).level(float(0)).a.toVar()
            const aw = a.mul(w).toVar()
            sum.addAssign(aw)
            squares.addAssign(aw.mul(a))
            total.addAssign(w)
            p.addAssign(step)
            w.mulAssign(wMul)
          })
          // Squared: a path half blocked passes a quarter, so beams keep their edges; a clear
          // path is still 1, so open sky still balances.
          const invTotal = float(1).div(total).toVar()
          const open = sum.mul(invTotal).toVar()
          // How mixed the way is, from the same taps: their weighted variance, 0 when all open or
          // all shut, a quarter when half and half. Scaled to 0..1 in g. An edge on the way to the
          // sun (a ridge, a gap in cloud) is where a beam belongs.
          const edged = clamp(squares.mul(invTotal).sub(open.mul(open)).mul(4), 0, 1)
          return vec4(open.mul(open), edged, 0, 1)
        })
        raysTex = shaftRework
          ? rtt(godRayBlur(raysFirst, u.sunUv, this.godRays.march.y, this.godRays.march.w, this.godRays.norm.y, taps, u.aspect, u.invAspect, null, dot(skyDirectionVarying('vGodRayBlur2Dir'), this.burst.sun).greaterThan(0.62)), null, null, { resolutionScale: 0.25, type: THREE.HalfFloatType, depthBuffer: false })
          : rtt(rays(), null, null, { resolutionScale: tier === 'full' ? 0.5 : 0.25, depthBuffer: false })
        disposables.push(raysTex)
        raysRef = raysTex
      }
      // Guard shafts, glare, and lens flare on live uniform strength so frames with the sun
      // off-screen or below the horizon skip 12+ full-resolution texture taps and math.
      const applySunEffects = (inHdr: N, ctx: HdrPixelCtx): N => {
        const out = vec3(inHdr).toVar()
        const glareOrShaft = shaftsOn
          ? u.shafts.greaterThan(0.0005).or(u.glare.greaterThan(0.0005))
          : u.glare.greaterThan(0.0005)
        const anySunFx = flareOn
          ? glareOrShaft.or(u.sunVis.greaterThan(0.0005).and(u.flare.greaterThan(0.0005)))
          : glareOrShaft
        If(anySunFx, () => {
          const sunSample = sunProbe.toVar()
          const seenSun = sunSample.r
          If(glareOrShaft, () => {
            // Light through air: at a surface the rays stop per pixel at the waterline (the whole-lens
            // case is the CPU's dryness, already in u.shafts). Check inAir, glareActive, and the 45 deg
            // sun cone (using vertex-interpolated ctx.ray) BEFORE touching the full-res depth buffer so
            // ~75-95% of screen pixels skip textureLoad(depth) whenever the sun is unobstructed.
            const inAir = float(1).sub(postWaterMedium(ctx.pw, float(0))).toVar()
            If(inAir.greaterThan(0.001), () => {
              const at = ctx.p
              const discSeen = sunDepthSeen.toVar()
              const glareRaw = coveredSunGlare(u.glare, discSeen, inAir).toVar()
              const glareActive = glareRaw.greaterThan(0.0005).toVar()
              let cosSun: N = null
              let reworkInCone: N = null
              if (shaftRework) {
                const reworkEligible = u.shafts.greaterThan(0.0005).and(this.godRays.light.y.greaterThan(1e-5)).toVar()
                cosSun = float(0).toVar()
                reworkInCone = float(0).greaterThan(1).toVar()
                If(reworkEligible, () => {
                  ctx.ensureRay()
                  cosSun.assign(dot(ctx.ray, this.burst.sun))
                  reworkInCone.assign(cosSun.greaterThan(SHADE_GONE_COS).and(cosSun.lessThan(SHADE_CORE_COS)))
                })
              }
              const needsSunDepth = shaftRework
                ? glareActive.or(reworkInCone)
                : (shaftsOn ? glareActive.or(u.shafts.greaterThan(0.0005)) : glareActive)
              If(needsSunDepth, () => {
                ctx.ensureDepth()
                const d = ctx.d0
                const solid = float(1).sub(step(0.99995, d)).toVar()
                // The open ocean past the seabed's horizon is at the far plane too, and is not sky: without
                // this the glare and the whole of the shafts were laid over the water (water/seaShield.ts, #414).
                If(solid.lessThan(0.5), () => {
                  ctx.ensureRay()
                  solid.assign(float(1).sub(seaShieldOpen(u.camPos.y, ctx.ray.y)))
                })
                // What a covered sun leaves of this pixel's light. The lost glare and the ridge's shade
                // are two readings of the same covered sun, so the stronger one counts and they never
                // multiply: together they stood a near black slab over a peak at dusk (#823).
                const kept = float(1).toVar()
                const reworkShafts = () => If(reworkInCone, () => {
                  // The reworked shafts: the cascade's light, smooth (no streak pattern, issue 470),
                  // under a shoulder. Open sky takes it whole; cloud and distant terrain take the
                  // haze share (the lit air in front of them); near things such as the vehicle none.
                  const haze = float(CLOUD_AIR_SHARE).toVar()
                  If(solid.greaterThan(0.5), () => {
                    If(u.shaftHaze.greaterThan(0.001), () => {
                      ctx.ensureView()
                      haze.assign(u.shaftHaze.mul(float(1).sub(exp(ctx.dist.mul(-1 / SHAFT_HAZE_DEPTH)))))
                    }).Else(() => {
                      haze.assign(0)
                    })
                  })
                  If(solid.lessThan(0.5).or(haze.greaterThan(0.001)), () => {
                    // Four taps half a texel of the quarter-size target apart on Desktop `full`;
                    // single hardware-bilinear tap on `lite` since quarter-res raysTex is already double-blurred (#445).
                    const blurred = (tier === 'full'
                      ? (() => {
                        const texel = u.invScreenSize.mul(2).toVar()
                        const flip = vec2(texel.x, texel.y.negate()).toVar()
                        return raysTex.sample(at.add(texel)).level(float(0))
                          .add(raysTex.sample(at.sub(texel)).level(float(0)))
                          .add(raysTex.sample(at.add(flip)).level(float(0)))
                          .add(raysTex.sample(at.sub(flip)).level(float(0)))
                          .mul(0.25)
                      })()
                      : raysTex.sample(at).level(float(0))
                    ).toVar()
                    // Only where the way to the sun is shut somewhere along it: an open ray's two blurs are equal.
                    If(blurred.b.sub(blurred.r).greaterThan(1e-5), () => {
                      const skyOpen = float(0).toVar()
                      If(solid.lessThan(0.5), () => {
                        skyOpen.assign(maskTex.sample(at).level(float(0)).a)
                      })
                      const share = mix(haze, float(1), skyOpen).mul(inAir).toVar()
                      If(share.greaterThan(0.0005), () => {
                        // Whole while the sun shows in a gap, so its rays stay bold (#494); eased as land
                        // covers the disc, where the same shade is one wide smudge (#823).
                        const shadeShare = u.shadeSeen.x.add(u.shadeSeen.y.mul(discSeen))
                        const shaded = float(1).sub(godRayShade(vec3(1), blurred, share, cosSun, this.godRays).r)
                        kept.assign(coveredSunKept(kept, float(1).sub(shaded.mul(shadeShare))))
                      })
                    })
                  })
                })
                if (shaftsOn && !shaftRework) If(u.shafts.greaterThan(0.0005), () => {
                  // The burst: the streak pattern round the sun, fixed in the world (burstAcross and
                  // burstUp span the plane square to the sun), mean 1. It moves the glow up in bright
                  // streaks and down in dark ones, as far as the way to the sun is open, so where it is
                  // shut the sky is as drawn. In front of cloud or distant terrain a share of it shows (the
                  // haze lit between them and the eye); near things such as the vehicle get none.
                  ctx.ensureRay()
                  // Two octaves at every tier: the third's fine streaks read as hard spokes.
                  const pattern = burstSwing(ctx.ray, this.burst, 2).toVar()
                  // Skip maskTex + 5x raysTex fetches and haze exp() whenever the burst pattern is zero.
                  If(abs(pattern).greaterThan(1e-4), () => {
                    const haze = u.shaftHaze.toVar()
                    If(solid.greaterThan(0.5), () => {
                      ctx.ensureView()
                      haze.assign(u.shaftHaze.mul(float(1).sub(exp(ctx.dist.mul(-1 / SHAFT_HAZE_DEPTH)))))
                    })
                    // On near solid ground/vehicle pixels with zero haze, open == 0: skip maskTex + 5x raysTex.
                    If(solid.lessThan(0.5).or(haze.greaterThan(0.001)), () => {
                      const here = maskTex.sample(at).level(float(0)).toVar()
                      // The mask is coarser than the screen: at a ridge its openness bleeds onto the terrain
                      // pixels next to the sky. Solid pixels take only the haze share, never the mask's own.
                      // Open sky keeps RAY_SKY_FLOOR of the burst even where the march finds the way shut, so a
                      // sun just behind a ridge still throws rays past it; the march shapes the rest into beams.
                      // A small blur at the rays target's own texel size hides the march's dither (5-tap cross on
                      // Desktop `full`, 2-tap diagonal on `lite` to cut full-res texture bandwidth on mobile).
                      const blurred = (tier === 'full'
                        ? (() => {
                          const raysStep = u.invScreenSize.mul(3).toVar()
                          const stepX = vec2(raysStep.x, 0).toVar()
                          const stepY = vec2(0, raysStep.y).toVar()
                          return raysTex.sample(at).level(float(0)).mul(0.4)
                            .add(
                              raysTex.sample(at.add(stepX)).level(float(0))
                                .add(raysTex.sample(at.sub(stepX)).level(float(0)))
                                .add(raysTex.sample(at.add(stepY)).level(float(0)))
                                .add(raysTex.sample(at.sub(stepY)).level(float(0)))
                                .mul(0.15),
                            )
                        })()
                        : (() => {
                          const diag = u.invScreenSize.mul(3).toVar()
                          return raysTex.sample(at.add(diag)).level(float(0))
                            .add(raysTex.sample(at.sub(diag)).level(float(0)))
                            .mul(0.5)
                        })()
                      ).toVar()
                      const marched = blurred.r
                      // Beams through gaps and past edges are stronger and crisper; open sky keeps the shipped
                      // burst (post.gapShafts, post.gapContrast).
                      const gap = mix(float(1), u.gapGain, hermite(blurred.g, 0.05, 1 / 0.45))
                      const skyOpen = here.a.mul(float(1).sub(solid))
                      const open = mix(marched.mul(haze), max(marched, float(RAY_SKY_FLOOR)), skyOpen)
                      // Over terrain a streak may at most double the pixel's own light; anywhere it removes at
                      // most RAY_DARK of the light it carries.
                      const swing = clamp(pattern.mul(open).mul(u.shafts).mul(gap), -RAY_DARK, mix(float(1e4), float(1), solid)).toVar()
                      // Bright streaks in open sky add the glow, the approved look. Anywhere else (every dark
                      // streak, and bright ones over terrain) the streak scales the pixel by up to the glow's
                      // share of its light. That keeps the pixel's own hue: subtracting the sky's glow from
                      // terrain, which holds far less light, drove channels negative and the tone mapper
                      // turned them into cyan and red teeth along sunlit ridges (v26.11.1701).
                      const moved = vec3(0).toVar()
                      If(swing.greaterThanEqual(0).and(solid.lessThan(0.5)), () => {
                        moved.assign(here.rgb.mul(swing).mul(inAir))
                      }).Else(() => {
                        const lumWeights = vec3(0.2126, 0.7152, 0.0722)
                        const share = min(dot(here.rgb, lumWeights).div(max(dot(out, lumWeights), 1e-6)), 1)
                        moved.assign(out.mul(swing.mul(share)).mul(inAir))
                      })
                      // No channel reaches the tone mapper below zero.
                      out.assign(max(inHdr.add(moved), vec3(0)))
                    })
                  })
                })
                // The sun's glare: with its disc covered, the frame round it loses that share of its light
                // (post.sunGlare); with the disc in view or on solid pixels nothing changes.
                // Never more than the setting's own ceiling: on a dense-air world the air's share
                // took this past 1, and the frame round a covered sun went black (issue 327).
                const glareWeight = glareRaw.mul(float(1).sub(solid)).min(0.9).toVar()
                If(glareWeight.greaterThan(0.0005), () => {
                  const glareAt = exp(length(at.sub(u.sunUv).mul(vec2(u.aspect, 1))).mul(u.negInvGlareReach))
                  kept.assign(float(1).sub(glareWeight.mul(glareAt)))
                })
                if (shaftRework) reworkShafts()
                out.mulAssign(kept)
              })
            })
          })

          if (flareOn) {
            If(u.sunVis.greaterThan(0.0005).and(u.flare.greaterThan(0.0005)).and(seenSun.greaterThan(0.001)), () => {
              const evalFlarePattern = Fn((_: unknown[], builder: N) => {
                if (useShaderF16(builder)) {
                  enableF16(builder)
                  return (flareRework ? flarePatternReworkF16 : flarePatternClassicF16)({
                    pIn: uv(), sunUvIn: u.sunUv, aspectIn: u.aspect,
                  })
                }
                const p = uv().toVar()
                const aspect2 = vec2(u.aspect, 1)
                const view = p.sub(0.5).mul(aspect2).toVar()
                const sunView = u.sunUv.sub(0.5).mul(aspect2).toVar()
                const toSun = view.sub(sunView).toVar()
                // Anamorphic streak is < 2e-7 outside |toSun.y| < 0.11; ghosts live in tiny discs.
                const dA = view.sub(sunView.mul(0.45)).toVar(), dA2 = dot(dA, dA).toVar()
                const dB = view.add(sunView.mul(0.25)).toVar(), dB2 = dot(dB, dB).toVar()
                const dC = view.add(sunView.mul(0.8)).toVar(), dC2 = dot(dC, dC).toVar()
                // Reworked: a wide soft warm glow along the lens's axis in place of the thin blue streak.
                const ay = abs(toSun.y).toVar()
                const inStreak = ay.lessThan(flareRework ? 0.3 : 0.11).toVar()
                const inA = dA2.lessThan(0.05 * 0.05).toVar()
                const inB = dB2.lessThan(0.022 * 0.022).toVar()
                const inC = dC2.greaterThan(0.045 * 0.045).and(dC2.lessThan(0.09 * 0.09)).toVar()
                const flarePattern = vec3(0).toVar()
                // Skip 2x exp(), 3x sqrt(), and exposure divide on ~85% of screen pixels.
                If(inStreak.or(inA).or(inB).or(inC), () => {
                  if (flareRework) If(inStreak, () => {
                    // No line: two soft layers, the tighter one still tens of pixels tall, both gone within a third of the frame's width.
                    const ax = abs(toSun.x).toVar()
                    const soft = exp(ay.mul(-24).add(ax.mul(-3.6))).mul(0.05).add(exp(ay.mul(-70).add(ax.mul(-6))).mul(0.05))
                    flarePattern.addAssign(vec3(1.0, 0.84, 0.6).mul(soft))
                  })
                  else If(inStreak, () => {
                    const streak = exp(ay.mul(-140).add(abs(toSun.x).mul(-2.4)))
                    flarePattern.addAssign(vec3(0.75, 0.88, 1.0).mul(streak).mul(0.35))
                  })
                  If(inA, () => {
                    const gA = float(1).toVar()
                    If(dA2.greaterThan(0.035 * 0.035), () => { gA.assign(invHermite(dA2.sqrt(), 0.035, 1 / 0.015)) })
                    flarePattern.addAssign(vec3(0.4, 0.7, 1.0).mul(gA).mul(0.07 * 2.2))
                  })
                  If(inB, () => {
                    const gB = float(1).toVar()
                    If(dB2.greaterThan(0.012 * 0.012), () => { gB.assign(invHermite(dB2.sqrt(), 0.012, 100)) })
                    flarePattern.addAssign(vec3(1.0, 0.6, 0.3).mul(gB).mul(0.12 * 2.2))
                  })
                  If(inC, () => {
                    const ringD = dC2.sqrt().toVar()
                    const gC = float(0).toVar()
                    If(ringD.lessThan(0.07), () => { gC.assign(hermite(ringD, 0.045, 40)) })
                      .Else(() => { gC.assign(invHermite(ringD, 0.07, 50)) })
                    flarePattern.addAssign(vec3(0.6, 1.0, 0.8).mul(gC).mul(0.02 * 2.2))
                  })
                })
                return flarePattern
              })()
              const flarePattern = (evalFlarePattern as N).toVar()
              If(dot(flarePattern, vec3(1)).greaterThan(0), () => {
                // sunSample.gba already holds min(rawSun * exposure, SHAFT_CLAMP) * sunInAir from the 1x1 sunSeen pass.
                // Square seenSun so optical streaks and ghosts fade smoothly as diffusing cloud cover thickens (#699).
                out.addAssign(sunSample.gba.mul(seenSun.mul(seenSun)).mul(flarePattern).mul(u.flare).mul(u.sunVis).mul(u.invExposure))
              })
            })
          }
        })
        return out
      }
      hdrStages.push((inHdr, ctx) => applySunEffects(inHdr, ctx))
    }

    // Variant 3 WebGPU Vehicle Screen-Space Reflections (#2105): isolated 2-target vehicle G-buffer +
    // raymarch RTT producing an energy-conserving HDR reflection delta over Variant 2's local probe.
    // Inactive (0.00 ms GPU, 0 full-res VRAM, 0 builds in view) in Modes 0, 1, and 2, and omitted on WebGL 2.
    if (this.isWebGPU(renderer)) {
      const reversedDepthSsr = Boolean((renderer as unknown as { reversedDepthBuffer?: boolean }).reversedDepthBuffer)
      const ssrU = this.vehicleSsr.uniforms
      const ssrSceneColor = texture(scenePass.getTexture('output'))
      const ssrSceneDepth = texture(scenePass.getTexture('depth'))
      const vehicleSsrLayer = rtt(
        buildVehicleSsrLayerNode(ssrU, ssrSceneColor, ssrSceneDepth, reversedDepthSsr),
        null,
        null,
        { type: THREE.HalfFloatType, depthBuffer: false },
      )
      vehicleSsrLayer.name = 'Vehicle screen-space reflections'
      const setupSsrLayer = vehicleSsrLayer.setup.bind(vehicleSsrLayer)
      vehicleSsrLayer.setup = builder => {
        color.build(builder)
        depth.build(builder)
        return setupSsrLayer(builder)
      }
      const updateSsrLayer = vehicleSsrLayer.updateBefore.bind(vehicleSsrLayer)
      vehicleSsrLayer.updateBefore = frame => {
        const liveSsr = !this.covered && !this.warmPreset && vehicleSsrActive()
        if (liveSsr) {
          if (vehicleSsrLayer.width !== null || vehicleSsrLayer.height !== null) {
            vehicleSsrLayer.width = null
            vehicleSsrLayer.height = null
            vehicleSsrLayer.textureNeedsUpdate = true
          }
          const drewGbuf = this.vehicleSsr.renderGbuffer(renderer, scene, camera, this.focusSubject?.() ?? null)
          if (drewGbuf) return updateSsrLayer(frame)
          return undefined
        }
        ssrU.active.value = 0
        if (this.covered || this.warmPreset) {
          this.vehicleSsr.syncDummy(renderer)
          if (vehicleSsrActive()) {
            this.vehicleSsr.warmGbuffer(renderer, scene, camera, this.focusSubject?.() ?? null)
          }
          if (vehicleSsrLayer.width !== 1 || vehicleSsrLayer.height !== 1) {
            vehicleSsrLayer.width = 1
            vehicleSsrLayer.height = 1
          }
          if (vehicleSsrLayer.renderTarget && (vehicleSsrLayer.renderTarget.width !== 1 || vehicleSsrLayer.renderTarget.height !== 1)) {
            vehicleSsrLayer.renderTarget.setSize(1, 1)
          }
          vehicleSsrLayer.textureNeedsUpdate = true
          return updateSsrLayer(frame)
        }
        return undefined
      }
      disposables.push(vehicleSsrLayer)
      hdrStages.push((inHdr, ctx) => Fn(() => {
        const out = vec3(inHdr).toVar()
        If(ssrU.active.greaterThan(0.5), () => {
          const delta = vehicleSsrLayer.sample(ctx.p).level(float(0)).rgb
          out.assign(max(vec3(0), out.add(delta)))
        })
        return out
      })())
    }

    // Keep hull depth, water and atmospheric textures in the Ride pass. The final HDR
    // shader needs only its premultiplied layer and stays within the WebGPU binding limit.
    const reversedDepthRide = Boolean((renderer as unknown as { reversedDepthBuffer?: boolean }).reversedDepthBuffer)
    const ride = this.rideOverlay.uniforms
    const rideSceneDepth = texture(scenePass.getTexture('depth'))
    const rideLayer = rtt(buildRideOverlayLayerNode(uv(), ride, {
      sampleSceneDepth: at => rideSceneDepth.sample(at).level(float(0)).r,
      projInv: u.projInv,
      invExposure: u.invExposure,
      cloudAtHull: atmosphereAtSurface,
      // Hull depth contains the projected bend. The water split samples flat world height and XZ.
      waterAtHull: view => waterHalfWeight(flatFromDrawn(u.camWorld.mul(vec4(view, 1)).xyz), 'near'),
      reversedDepth: reversedDepthRide,
    }), null, null, { depthBuffer: false })
    rideLayer.name = 'Ride hull, atmosphere and contour'
    const setupRideLayer = rideLayer.setup.bind(rideLayer)
    rideLayer.setup = builder => {
      // Schedule the live scene depth before the overlay samples its plain texture.
      depth.build(builder)
      froxelFog?.build(builder)
      return setupRideLayer(builder)
    }
    const updateRideLayer = rideLayer.updateBefore.bind(rideLayer)
    rideLayer.updateBefore = frame => {
      const liveRide = !this.covered && !this.warmPreset && rideOverlayState.active
      if (liveRide) {
        if (rideLayer.width !== null || rideLayer.height !== null) {
          rideLayer.width = null
          rideLayer.height = null
          rideLayer.textureNeedsUpdate = true
        }
        const prevAo = this.u.aoActive.value
        const prevContact = this.u.contactActive.value
        const prevGi = this.u.giActive.value
        const prevAoTex = this.sharedAoTexNode.value
        const prevContactTex = this.sharedContactTexNode.value
        let drewHull = false
        try {
          // Gate screen-space AO/contact/GI off via uniforms while rendering the isolated hull
          // with scenePass's exact RenderContext/MRT/contextNode so every hull mesh hits
          // scenePass's compiled WebGPU pipeline with zero background-terrain bleed (#782).
          this.u.aoActive.value = 0
          this.u.contactActive.value = 0
          this.u.giActive.value = 0
          this.sharedAoTexNode.value = SHED_AO_WHITE_TEX
          this.sharedContactTexNode.value = SHED_CONTACT_WHITE_TEX
          drewHull = this.rideOverlay.renderHull(renderer, scene, camera, scenePass as never)
        } finally {
          this.u.aoActive.value = prevAo
          this.u.contactActive.value = prevContact
          this.u.giActive.value = prevGi
          this.sharedAoTexNode.value = prevAoTex
          this.sharedContactTexNode.value = prevContactTex
        }
        if (drewHull) return updateRideLayer(frame)
        return undefined
      }
      ride.active.value = 0
      if (this.covered || this.warmPreset) {
        this.rideOverlay.syncDummy(renderer)
        // Warm rideLayer asynchronously during CoveredPipelines at 1x1 with active = 0
        // (early-out in fragment shader -> ~0 fill cost and 0 idle full-res VRAM, #782).
        if (rideLayer.width !== 1 || rideLayer.height !== 1) {
          rideLayer.width = 1
          rideLayer.height = 1
        }
        if (rideLayer.renderTarget && (rideLayer.renderTarget.width !== 1 || rideLayer.renderTarget.height !== 1)) {
          rideLayer.renderTarget.setSize(1, 1)
        }
        rideLayer.textureNeedsUpdate = true
        return updateRideLayer(frame)
      }
      return undefined
    }
    disposables.push(rideLayer)
    hdrStages.push((inHdr, ctx) => Fn(() => {
      const out = vec3(inHdr).toVar()
      If(ride.active.greaterThan(0.5), () => {
        const layer = rideLayer.sample(ctx.p).level(float(0)).toVar()
        out.assign(compositeRideOverlayLayer(out, layer))
      })
      return out
    })())

    // Evaluate the drawn-surface waterline state, center depth, and lazy shared view/ray/distance
    // once at root scope so clouds, sky banks, froxels, and shafts never repeat getViewPosition or camWorld*vec4.
    const needsSharedView = Boolean(froxelFog || sunProbeOn || hasPostSkyBanks || inlineCloud)
    const needsSharedVis = Boolean(inlineCloud || hasPostSkyBanks || fogSteps > 0 || froxelFog)
    // Keep `evalPostWaterSurface` in active post graphs (`base`, `lite`, `full`) so waterline
    // meniscus blur stays crisp even when the governor sheds effects to `base` (#1328). Away from
    // water `postNear == 0` skips the entire lookup via one uniform branch.
    const needsPw = Boolean(needsSharedVis || focusOn || tier !== 'off' || sunProbeOn)
    // Unproject a finite-depth view ray once per fullscreen vertex and linearly interpolate across
    // the screen: normalizing yields the exact world view ray with zero depth load and zero mat4
    // multiplies per fragment (allowing sky-bank & sun-cone guards to reject before touching depth).
    const vPostWorldRay: N = needsSharedView
      ? u.camWorld.mul(vec4(getViewPosition(uv(), float(0.5), u.projInv), 0)).xyz.toVarying('vPostWorldRay')
      : null
    const pixelContext = (builder: N, sampleDepthFn: (at: N) => N): HdrPixelCtx => {
      const p = uv().toVar()
      const pw = needsPw ? evalPostWaterSurface(p, u.projInv, u.camWorld).toVar() : vec2(0, 0)
      const d0 = float(1).toVar()
      const hasDepth = float(0).toVar()
      const ensureDepth = () => {
        If(hasDepth.lessThan(0.5), () => {
          d0.assign(sampleDepthFn(p))
          hasDepth.assign(1)
        })
      }
      const vis = needsSharedVis ? float(1).sub(postWaterMedium(pw, wholeLens)).toVar() : float(1)
      const view = needsSharedView ? vec3(0).toVar() : vec3(0)
      const invDist = needsSharedView ? float(1).toVar() : float(1)
      const dist = needsSharedView ? float(0).toVar() : float(0)
      const hasView = needsSharedView ? float(0).toVar() : float(1)
      const ray = needsSharedView ? vec3(0, 1, 0).toVar() : vec3(0, 1, 0)
      const hasRay = needsSharedView ? float(0).toVar() : float(1)
      const ensureView = () => {
        if (!needsSharedView) return
        If(hasView.lessThan(0.5), () => {
          ensureDepth()
          const vd = viewInvDistFn(p, d0, u.projInv).toVar()
          view.assign(vd.xyz)
          invDist.assign(vd.w)
          dist.assign(dot(vd.xyz, vd.xyz).max(1e-10).mul(vd.w))
          hasView.assign(1)
        })
      }
      const ensureRay = () => {
        if (!needsSharedView) return
        If(hasRay.lessThan(0.5), () => {
          ray.assign(vPostWorldRay.normalize())
          hasRay.assign(1)
        })
      }
      return { p, pw, d0, hasDepth, vis, view, invDist, dist, ray, builder, sampleDepth: sampleDepthFn, ensureDepth, ensureView, ensureRay }
    }
    if (backdrop) {
      const opaque = texture(scenePass.getTexture('output'))
      backdrop.material.fragmentNode = Fn((_: unknown[], builder: N) => {
        const ctx = pixelContext(builder, at => cloudDepth.sample(at).level(0).r)
        const sceneColor = opaque.sample(ctx.p).level(float(0)).toVar()
        let cur: N = cloudMsaa && !inlineCloud && !skyBanks?.openBank ? vec3(0) : sceneColor.rgb
        const opacity = cloudMsaa ? float(0).toVar() : undefined
        for (const stage of cloudStages) cur = stage(cur, ctx, opacity)
        return vec4(cur, opacity ?? sceneColor.a)
      })()
    }
    const hdr: N = Fn((_: unknown[], builder: N) => {
      const ctx = pixelContext(builder, sampleDepthFn)
      let cur: N = composeOn ? base() : color.rgb
      for (const stage of hdrStages) cur = stage(cur, ctx)
      return cur
    })()

    // Capture outputColorSpace at build() time before RenderPipeline temporarily switches it to linear at compile time.
    const outputColorSpace = renderer.outputColorSpace
    const sanctuaryOptics = Boolean(monumentPhenomena.value)
    const graded = Fn((_: unknown[], builder: N) => {
      const p = uv()
      const useF16 = useShaderF16(builder)
      if (useF16) enableF16(builder)
      const hdrCol = hdr.toVar()
      const mappedRgb = postDisplayMappingNode(hdrCol, toneMap, outputColorSpace, builder).rgb.toVar()
      // Preserve Martian low-sun blue halo chroma through ACES/AgX highlight compression (#493).
      // Zero extra pass, zero extra texture samples, skipped completely off Mars and at midday.
      If(u.blueHaloPreserve.greaterThan(0.001), () => {
        const hdrSafe = max(hdrCol, vec3(0)).toVar() as N
        const hdrMax = max(hdrSafe.x, max(hdrSafe.y, max(hdrSafe.z, float(1e-4)))).toVar() as N
        const blueDom = clamp(hdrSafe.z.sub(hdrSafe.x).div(hdrMax), 0, 1)
        const coolMask = smoothstep(BLUE_HALO_DOM_LO, BLUE_HALO_DOM_HI, blueDom)
        const disp = clamp(mappedRgb, 0, 1).toVar() as N
        const dispLum = dot(disp, vec3(0.2126, 0.7152, 0.0722)).toVar() as N
        const shoulder = smoothstep(BLUE_HALO_LUM_LO, BLUE_HALO_LUM_HI, dispLum)
        const w = u.blueHaloPreserve.mul(coolMask).mul(shoulder).mul(BLUE_HALO_RESTORE).toVar() as N
        If(w.greaterThan(1e-5), () => {
          const hue = clamp(hdrSafe.div(hdrMax), 0, 1).sqrt().toVar() as N
          const hueLum = max(dot(hue, vec3(0.2126, 0.7152, 0.0722)), float(1e-4))
          const restored = clamp(hue.mul(dispLum.div(hueLum)), 0, 1)
          mappedRgb.assign(mix(disp, restored, w))
        })
      })
      let c3: N
      let lum: N
      if (useF16) {
        const inputs = { col: mappedRgb, gain: u.gain, lift: u.lift, contrast: u.contrast, saturation: u.saturation }
        const g = ((spec.toeOn ? gradeDisplayToeF16({ ...inputs, toe: u.toe }) : gradeDisplayF16(inputs)) as N).toVar()
        c3 = g.xyz
        lum = g.w
      } else {
        const c0 = clamp(mappedRgb, 0, 1).mul(u.gain).toVar()
        const inv = float(1).sub(c0).toVar()
        const c1 = c0.add(u.lift.mul(inv).mul(inv)).toVar()
        const s = c1.mul(c1).mul(float(3).sub(c1.mul(2)))
        let contrast: N = u.contrast
        if (spec.toeOn) {
          const m = max(c1.x, max(c1.y, c1.z)).toVar()
          const e = float(1).sub(min(m.mul(m).mul(9), 1)).toVar()
          contrast = contrast.mul(float(1).sub(u.toe.mul(e).mul(e)))
        }
        const c2 = mix(c1, s, contrast).toVar()
        lum = dot(c2, vec3(0.2126, 0.7152, 0.0722)).toVar()
        c3 = mix(vec3(lum), c2, u.saturation).toVar()
      }
      const cX = vec3(c3).toVar()
      if (sanctuaryOptics) If(u.xray.greaterThan(0), () => {
        const edge = clamp(fwidth(lum).mul(6).add(fwidth(sampleDepthFn(p)).mul(180)), 0, 1)
        const film = mix(vec3(0.025, 0.008, 0.12), vec3(0.18, 0.48, 0.62), float(1).sub(lum))
        cX.assign(mix(c3, film.add(vec3(0.45, 0.95, 1).mul(edge)), u.xray))
      })
      If(u.mushroomTrip.x.greaterThan(0), () => {
        const s = u.mushroomTrip.x
        const phase = u.mushroomTrip.y
        const q = p.sub(0.5).mul(vec2(max(u.aspect, 1), 1)).toVar()
        const r = length(q).toVar()
        const wave = sin(r.mul(5.2).sub(phase.mul(2.6))).mul(0.28).add(sin(p.x.add(p.y).mul(4.2).add(phase.mul(1.8))).mul(0.2))
        const angle = phase.mul(1.55).add(wave).mul(s)
        const ca = cos(angle)
        const sa = sin(angle)
        const avg = cX.x.add(cX.y).add(cX.z).mul(1 / 3)
        const crossKC = vec3(cX.z.sub(cX.y), cX.x.sub(cX.z), cX.y.sub(cX.x)).mul(0.57735027)
        const cRot = cX.mul(ca).add(crossKC.mul(sa)).add(vec3(avg).mul(float(1).sub(ca)))
        const cSat = clamp(mix(vec3(lum), cRot, float(1).add(s.mul(0.65))), 0, 1)
        const edge = clamp(fwidth(lum).mul(5.5), 0, 1)
        const rim = smoothstep(0.26, 0.85, r)
        const prismPhase = phase.mul(2.1).add(r.mul(3.6))
        const prism = vec3(
          cos(prismPhase),
          cos(prismPhase.add(2.0943951)),
          cos(prismPhase.add(4.1887902)),
        ).mul(0.5).add(0.5)
        const cTrip = clamp(cSat.add(prism.mul(edge.mul(0.3).add(rim.mul(0.16))).mul(s)), 0, 1)
        cX.assign(mix(cX, cTrip, s))
      })
      // Skip vignette coordinate/radius math when vignette is off, and skip sqrt+smoothstep inside 0.32 radius.
      If(u.vignette.greaterThan(0.001), () => {
        if (useF16) {
          cX.mulAssign(vignetteMulF16({ p, aspect: u.aspect, vignette: u.vignette }) as N)
        } else {
          const q = p.sub(0.5).mul(vec2(max(u.aspect, 1).mul(0.62), 1)).toVar()
          const q2 = dot(q, q).toVar()
          If(q2.greaterThan(0.32 * 0.32), () => {
            const vMask = float(1).toVar()
            If(q2.lessThan(0.9 * 0.9), () => { vMask.assign(hermite(q2.sqrt(), 0.32, 1 / 0.58)) })
            cX.mulAssign(float(1).sub(u.vignette.mul(vMask)))
          })
        }
      })
      // Grain: a dither everywhere (no banding in the sky) and a little more in the midtones.
      If(u.grain.greaterThan(0.001), () => {
        const n = interleavedGradientNoise(screenCoordinate.add(vec2(u.seed, u.seed.mul(0.37)))).sub(0.5)
        const mid = clamp(lum.mul(float(1).sub(lum)).mul(4), 0, 1)
        cX.addAssign(n.mul(u.grain).mul(float(1.5 / 255).add(mid.mul(0.035))))
      })
      if (sanctuaryOptics) If(u.sanctuaryFlash.greaterThan(0), () => {
        cX.assign(mix(cX, vec3(0.87, 0.94, 1), u.sanctuaryFlash.mul(0.65)))
      })
      return vec4(cX, 1)
    })

    const display: N = spec.glassOnly ? postDisplayMapping(hdr, toneMap, renderer) : graded()
    // Frame-varying 1-LSB TPDF dither: transpose the second sample to decorrelate gradients without locking to screen glass (#667).
    const ditherCoord = screenCoordinate.add(u.ditherOffset).toVar()
    const a = interleavedGradientNoise(ditherCoord)
    const b = interleavedGradientNoise(ditherCoord.yx.add(vec2(17, 59)))
    // Both mapped and graded() emit alpha 1.0; avoid evaluating display twice via display.rgb + display.a.
    let out: N = vec4(display.rgb.add(a.sub(b).mul(1 / 255)), float(1))
    const flatMode = flatShaderSelected(this.isWebGPU(renderer), this.warmPreset?.level ?? this.host.quality.getQualityState?.().level ?? 2)
    const glass = this.glass && this.preparesGlass(renderer) && !debug
      ? this.glass.build(out, color, renderer, toneMap, velocity, temporalNode, scenePass, disposables, flatMode) : undefined
    // Debug views: the denoised occlusion or contact shadow buffers, white is unoccluded.
    const aoDebugTex: N = aoFilterNode ? aoFilterNode.getTextureNode() : (giFilteredRef && aoOn ? giFilteredRef : (aoNode ? aoNode.getTextureNode() : null))
    if (debug === 1 && aoDebugTex) {
      out = vec4(vec3(aoFilterNode || (!giFilteredRef && aoNode) ? aoDebugTex.sample(uv()).r : aoDebugTex.sample(uv()).a), 1)
      if (aoNode) {
        // debug === 1 drops scenePass from the graph, so ensure aoNode (which aoFilterNode/giFilteredRef
        // read via raw texture()) still builds and executes before they sample it.
        const origOutSetup = out.setup.bind(out)
        out.setup = (builder: N) => {
          aoNode.build(builder)
          return origOutSetup(builder)
        }
      }
    }
    // 4 to 9 are the contact march's own diagnostics (ContactShadowNode CONTACT_DEBUG), seen the same way.
    if ((debug === 2 || debug >= 4) && contactTex) out = vec4(vec3(contactTex), 1)
    if (debug === 3 && raysRef && maskRef && sunSeenRef) out = vec4(raysRef.sample(uv()).r, maskRef.sample(uv()).a, sunSeenRef.sample(vec2(SUN_PROBE_SEEN_U, 0.5)).r, 1)
    else if (debug === 3 && sunSeenRef) out = vec4(0, 0, sunSeenRef.sample(vec2(SUN_PROBE_SEEN_U, 0.5)).r, 1)
    // In flatMode, composeFlatGlass outputs `out` bit-identically when bounds are empty.
    // Reuse its pipeline so we skip compiling a duplicate ~170 KB PostChain composite shader.
    const reuseFlat = Boolean(glass?.flatMode && !debug)
    const pipeline = reuseFlat
      ? glass!.pipeline
      : new THREE.RenderPipeline(renderer, velocity ? out.context({ velocity }) : out)
    if (!reuseFlat) {
      pipeline.outputColorTransform = false
      registerCoveredPassNode(pipeline)
    }
    for (const node of disposables) registerCoveredPassNode(node)
    this.builds++
    return { key, tier, pipeline, glass, disposables, targets: ownedTargets(disposables, glass?.blur?.passes), maskTex: maskRef, sunSeenTex: sunSeenRef, raysTex: raysRef, raysFirstTex: raysFirstRef, focusTex: focusRef, focusHorizontal: horizontalRef, mantaFocus, fogMarched: fogMarchedRef, fogAveraged: fogAveragedRef, fogVolume: fogVolumeRef, aoNode, aoFilterNode, sssNode, giNode, giTex: giFilteredRef, temporalNode, hasVelocityMrt: !!velocity, froxelFog, cloudHistory, cloudPasses, backdropSkyBanks: hasBackdropSkyBanks, clouds: false, worldRevision: this.worldRevision, scenePass }
  }
}

/**
 * Three's pass nodes own their targets directly, including Bloom's arrays of mip targets.
 * Fixed-size RTTNode targets (`autoResize === false`, e.g. the 2x1 `sunSeenTex` probe) are
 * skipped for `disposables` because `RTTNode.updateBefore()` never resizes them back after
 * `park()` shrinks `graph.targets` to 1x1; `disposeGraph()` still disposes them via `disposables`.
 * Externally resized passes (like `glass.blur.passes`) go in `managed` so `park()` and `reuseStats`
 * keep tracking them.
 */
function ownedTargets(nodes: Built['disposables'], managed?: readonly object[]): THREE.RenderTarget[] {
  const targets = new Set<THREE.RenderTarget>()
  const collect = (list: readonly object[], skipFixedRtt: boolean) => {
    for (const node of list) {
      if (skipFixedRtt && isFixedSizeRtt(node)) continue
      for (const field of Object.values(node)) {
        if (field instanceof THREE.RenderTarget) targets.add(field)
        else if (Array.isArray(field)) {
          for (const entry of field) if (entry instanceof THREE.RenderTarget) targets.add(entry)
        }
      }
    }
  }
  collect(nodes, true)
  if (managed) collect(managed, false)
  return [...targets]
}

function isFixedSizeRtt(node: object): boolean {
  const candidate = node as { isRTTNode?: boolean; autoResize?: boolean }
  return candidate.isRTTNode === true && candidate.autoResize === false
}

const SYNC_GPU_NODE_TYPES = new Set(['PassNode', 'RTTNode', 'GTAONode', 'SSGINode', 'DenoiseNode'])

/** Three.js built-in pass/effect nodes destroy GPU textures synchronously in dispose(); defer them on WebGPU. */
function isSyncGpuNode(node: object): boolean {
  const candidate = node as { isRTTNode?: boolean; constructor?: { type?: string } }
  if (candidate.isRTTNode === true) return true
  const type = candidate.constructor?.type
  return typeof type === 'string' && SYNC_GPU_NODE_TYPES.has(type)
}

function postTierRank(tier: PostTier): number {
  return tier === 'full' ? 3 : tier === 'lite' ? 2 : tier === 'base' ? 1 : 0
}

function smooth01(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

function findSky(scene: THREE.Scene): AlienSkyMesh | null {
  for (const child of scene.children) if (child instanceof AlienSkyMesh) return child
  return null
}

/** The shadow-casting directional light (sun by day, moon by night), if any. */
function findSun(scene: THREE.Scene): THREE.DirectionalLight | null {
  for (const child of scene.children) {
    const light = child as THREE.DirectionalLight
    if (light.isDirectionalLight && light.castShadow) return light
  }
  return null
}

/** Build the chain for this game. Register it with `game.setPostChain`. */
export function createPostChain(host: PostChainHost, sun: SunSource): PostChain {
  return new PostChain(host, sun)
}
