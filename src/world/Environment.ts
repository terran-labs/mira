import { caveToHeadlights, daylightToHeadlights } from './headlightDaylight'
import { fireVehicleDuskReadability } from '../vehicles/skins/nightReadability'
import { fireVehicleEnvLift, showroomLights, updateShowroomLightUniforms } from '../vehicles/skins/showroomLights'
import { RIDE_HULL_LAYER } from '../vehicles/effects/rideOverlayState'
import { lightTwilightReadability, skyFillSaturation } from '../../shared/previewParams'
/**
 * Seam: sky, sun, shadows and fog. Nothing is baked: everything follows one sun direction.
 *
 * Each frame the clock gives a sun direction. skyMath evaluates the same Preetham
 * scattering the sky shader draws at a handful of directions (zenith, horizon toward and
 * away from the sun, along the sun ray) and those few numbers colour the sunlight, the
 * hemisphere ambient and the fog. Sliders write uniforms and plain fields only, so dragging
 * one never replaces a scene light. Higher cascade counts require a different shadow graph.
 */
import { horizonSky } from './sky/horizonSky'
import { localSolarHour, skyClock } from './sky/localHour'
import * as THREE from 'three/webgpu'
import { Fn, If, Loop, array, clamp, floor, ivec2, step, textureLoad, vec4, cameraPosition, context, cos, dot, float, getCurrentStack, interleavedGradientNoise, max, min, mix, normalWorld, normalize, positionWorld, pow, reference, renderGroup, screenCoordinate, setCurrentStack, sin, smoothstep as smoothstepNode, texture, uniform, vec2, vec3, wgslFn } from 'three/tsl'
import { enableF16, useShaderF16 } from '../core/shaderF16'
import { AMBIENT_HEIGHTS, LIGHT_KEYS, ambientAt, brightestSunHeight, duskLandKey, keyHeight, limbClearance, planetStarFrame, skyGradeHeight, terminatorLive, terminatorSpread, duskLiftAtSun, SUN_SET_HEIGHT } from './sky/terminator'
import { TerminatorSkyLight, TerminatorSunLight, caveFogFloorAt, fogScaleAt, shadowTrust } from './sky/terminatorNodes'
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js'
import { captureShadowFar, effectiveShadowFar } from '../core/captureLimits'
import { flashSwitches } from '../core/flashSwitches'
import { sunCascadesWithin } from '../core/textureBudget'
import { params, skyGlacialRing, sunNightSkyFill } from '../../shared/params'
import type { Game, System } from '../core/Game'
import type { Terrain } from './Terrain'
import type { TerrainData } from './terrain/generate'
import { PLANT_SHADOW_LAYER } from './terrain/plantShadows'
import { usesGlacialDaylight } from './terrain/worldTraits'
import { IBL_GROUND_BOUNCE_GAIN, SkyEnvironmentMap } from './sky/SkyEnvironmentMap'
import { AlienSkyMesh } from './sky/AlienSkyMesh'
import { lendPlanetMaps } from './sky/skyPlanetAtlas'
import { registerNormalsOnlyPrePassSkip } from '../core/prePassSkip'
import { SKY_PRESET_NAMES, applySkyPreset } from './sky/presets'
import {
  diffuseSkyLevel, TWILIGHT_LEVEL, autoExposure, luminance, twilightAmount, twilightTint, betaM, betaR, skyRadiance, wrapHour, solarCoordinates, daylightWindow, smoothstep, horizonColors, moonAmount, lightHandover, nightAmount, nightTint, sanitizeRGB, sunDirection as sunDirectionAt,
  desertLightRadiance, sunE, sunlightColor, lowSunGrade, glowTint, type RGB, type Vec3,
} from './sky/skyMath'
import * as P from './sky/skyParams'
import { nightAmbient, starRadiance } from './sky/airlessLighting'
import { addAirlessFloor, airlessFloorChanged, airlessFloorKey } from './sky/airlessFloorParams'
import { VisualDayClock } from './sky/visualDayClock'
import { bindDayClock, currentDeclination, currentHour, dayNow, planetDayLength, surfaceObserver } from './sky/dayCycle'
import { setBodyDisc } from './sky/bodyDisc'
import { MAX_CELESTIAL_BODIES, createSolarEclipseState, getConvergenceFramingAzimuth, getConvergenceFramingVersion, skyConvergence, skyConvergenceStyle, solarOccultation, sunAngularRadius, surfaceSky, updateSkyConvergenceLive, type CelestialKind } from './sky/ephemeris'
import { hearthPulse, orbitalShare, polarEmission, shoreVisibility } from './sky/glacialOrbit'
import { iceLight, icePulse, iceShore, iceWeather } from './sky/glacialOrbitNodes'
import { glacialSkyRingState } from './sky/glacialSkyRing'
import { ECLIPSE_AURORA_ACTIVITY, ECLIPSE_ZENITH_TINT, eclipseHorizonColor, eclipseLive, eclipseTwilightAmbientFill, evaluateSolarEclipse, resetEclipseLive, type EclipseResponse } from './sky/eclipse'
import { currentPlanet } from './planets'
import { auroraConfluence, spaceWeather } from './sky/auroraConfluence'
import { createNocturnalEffects, createNocturnalStage, evaluateNocturnalStage, followNocturnalStage, nocturnalNightIndex, type NocturnalStage } from './sky/nocturnalEvents'
import { skyAtmoSunPath, skyAuroraActivity, skyAuroraConfluence, lobbyCelestial, skyIonosphereAurora, skyIonosphereBase, skyIonosphereTop, skyOrbitalTerminator, skyMoonlight, skyPlanetaryAtmo, skyStarlightBrightness, skyStarlightNight, skySunAureole, skySunGlow, skySunHalo, skySunLook, skySunRays, skySunSize, skyDuskSkyLift, skyTerminatorNight, skyTerminatorScale, skyTerminatorScaleFrom, skyTerminatorSoftness, skyTerminatorWarmth } from '../../shared/previewParams'
import { skyAccessHere, skyAccessLight } from './terrain/caves/skyAccessNodes'
import { cavernDepthCue } from './terrain/caves/skyAccessParams'
import { MOONLIT_PAINT_MUTE, dimAmount, dimLight, duskGroundFloor, moonlitDimShare, lightDimContrast } from './sky/dimLight'
import { moonShadowShare, moonlightHere, moonlitHaze, moonlitLeafShare, moonlitShade, NIGHT_SKY_DIR_X, NIGHT_SKY_DIR_Y, NIGHT_SKY_DIR_Z, STARLIGHT_GROUND_SHARE, starlightAmbientFill, starlightGroundTint, starlightKeyColor, starlightKeyDirection } from './sky/starlightNight'
// The owner's glow settings (#607), on their own line so the sky lane's import above stays its own.
import { skyNightGlow, skyNightGlowHue, skyNightGlowPlanetshine, skyOrbitGlow } from '../../shared/previewParams'
import { IONO_INSIDE_SKYLIGHT, createIonoState, ionoInside, updateIonoState } from './sky/ionosphere'
import { writeIonoUniforms } from './sky/ionoNodes'
import { aerialLive, updateAerialLive } from './sky/aerialPerspective'
import { ATMO_MIN_ALTITUDE, ATMO_POWER, airAt, airglowTint, atmoLive, atmoSunPathCloudTint, daylightStarShare, nightGlowColour, orbitGlowScale, planetshineColour, planetshineWeight, upperDaylightLift, zenithSkyShare, atmoDiscE, atmoRadius, atmoSunlight, createAtmoState, limbSine, orbitFar, planetarySkyRadiance, skyFloorHeight, skyGroundRadius, sunPathPin, updateAtmoState, duskTint } from './sky/planetaryAtmo'
import { atmoShade, setAtmoShadeMaps, shaftSkyFloorAt, spaceSunCrisp, writeAtmoLut, writeAtmoSunLut } from './sky/atmoNodes'
import { iceHaloWeight, twilightOpticsWeight } from './sky/atmoOptics'
import { SUN_LOOK_PHYSICAL, freezingAir, sunOptics, sunOpticsLive, type SunAirInput } from './sky/sunOptics'
import { newStepHold, steppedCloudShadows, steppedLimbShafts, steppedMarchIce } from '../fx/post/cloudHandover'
import { postCloudBase, postCloudBillow, postCloudCirrus, postCloudDepth, postCloudHandover, postCloudLook, postClouds, postCloudStarlight, postCloudWeather } from '../fx/post/params'
import { FLAT_CLOUD_FILL, cloudPalette, cloudStarlightFill, deckThickness, nightAmbientShare, sierraCloudSheets, strataFor, type CloudPalette, type CloudSky } from '../fx/post/cloudLook'
import { aerialMie, aerialRayleigh, aerialScattering, skyAtmoOptics, skyLimbShafts, skyMilkyWay, skyShaftCloudShade, skyShaftSkyFloor, skyShaftSkyFloorLow, skyMilkyWayByDay, skyOrbitalStarBoost, skyOrbitalStars, skySpaceSun, skyUpperDaylight, skyUpperDaylightFrom, skyUpperDaylightStarsFrom, skyUpperDaylightStarsTo, skyUpperDaylightSunrise, skyUpperDaylightTo, weatherCloudShadows } from '../../shared/previewParams'
import { skyMarsWispsDebug, skyMarsBlueLow, skyMarsBlueNoon, skyMarsBlueTightness, skyMarsDustSpread, skyMarsGlowClear, skyMarsSunsetDepth, skyMarsWispsDrawn, skyMarsCirrus, skyMarsCirrusScale, skyMarsCirrusStreak, skyMarsDustWarmth, skyMarsRealism, skyMarsSunSize, terrainMarsRealism } from '../../shared/previewParams'
import { marsRealismActive } from './terrain/marsRegolith'
import { MARS_CIRRUS_SUN_LIFT, marsDayStars, marsInsideAir, marsDustOwnsAureole, marsGlowClear, marsSunsetDisc, marsDustOptics, marsSkyActive, marsSunScale, sunDiscShape, type MarsSkySettings } from './sky/marsSky'
import { cloudShade, cloudShadowNoiseReady, resetCloudShadow, syncCloudShadowTexture, updateCloudShadow, type CloudShadowFrame } from './weather/cloudShadow'
import { disposeAirVolume } from './weather/airVolume'
import { deferTextureDispose } from '../core/textureLifecycle'
import { type FogBanks, createFogBanks } from './weather/fogBanks'
import { createFogCloudBridge } from './weather/fogBridge'
import { type SkyShade, createSkyShade } from './weather/skyShade'
import { type TerrainShade, createTerrainShade, landShadow, landSkylightHere, landSunlightHere } from './weather/terrainShade'
import { applyBounce, groundReference, lightSkyReflection, mirroredGround, shadowSoftness, shadowStrength } from './lightRig'
import { LightTurn, type Numbers } from './arch/crossingTurn'
import { cascadeFar, cascadeNormalBias, casterHeight, lowSunShadow, shadowFloor, shadowLight, sunShadowFade } from './lowSunShadow'
import { aerialDensityNow, aerialHeightNow, fogDir, fogLength, fogLighting, updateFogLighting, hazeNow, hazeTintAmount, hazeTintB, hazeTintG, hazeTintR, heightFog, lightValleyMist, weatherFog, type FogLayers } from './weather/fog'
import { horizonHaze } from './weather/haze'
import { curveFactor, curveOffset, curveParam, curveRadius, flightProgress, getWorldLowest, lowestHeight, setWorldLowest } from './curve'
import { wrapDelta } from '../../shared/wrap'
import { applyFireCosmicVault, FIRE_COSMIC_VAULT, fireClearFillBoost, fireCosmicState, fireLowSunFillScale, fireStormCharge, fireVaultHorizonShare, fireVolcanicDeckMultipliers, GLOW_REFERENCE_EXPOSURE, ringAxis, seedShift, skySeed, volcanicLight, volcanicSky } from './weather/volcanicSky'
import { seaLevel } from './seaLevel'
import { advanceCloudDrift } from './weather/clouds'
import { WEATHER_PICTURE_READERS, createWeatherMap, weatherMapTargetCells, type WeatherMap } from './weather/weatherMap'
import { createWorldWeather } from './weather/worldWeather'
import type { WeatherState } from './weather/weatherState'
import { adoptSharedWeather, adoptSystemSpeed, atmosphereValue, AURORA_CYCLE_SECONDS, auroraFrequency, nightClouds, rareSkyEnvelope, sharedWeather, storminess, sunDogFrequency, systemSpeed, weatherShared, weatherSystemSpeed } from './weather/params'
import { AURORA_MIN_LEVEL, AURORA_STYLE_STRENGTH, auroraPoleHeading, auroraSeed, auroraStyleFor, turnToward, auroraTonight, auroraWeatherFade, nightNumber, skyAuroraHeight, skyAuroraSpeed, skyAuroraStyle } from './sky/aurora'
import { sunDogForceFloor, sunDogOccurrence } from './sky/sunDogOccurrence'
import { sunDayEpoch } from './sky/dayParams'
import { effectiveDayLength } from './sky/dayCycle'
import { qualityLevel, resolvedQualityProfile } from '../core/quality'
import { currentTemporalDitherOffset } from '../fx/post/aoFilter'
import { volcanicAshRays, volcanicLenticularCaps, volcanicRingBrightness, volcanicRingTilt, volcanicSkyDensity, volcanicSkyGlow, volcanicSkyLight, volcanicSkySeed, worldSeed } from '../../shared/params'
import { onCaptureClock } from '../core/clock'

/** Share of an aurora's light that reaches the ground as sky light: about a third of the moon's. */
const AURORA_SKYLIGHT = 0.032
/** Polar aurora [horizonRGB, crestRGB] pairs indexed by `terrain.look`. */
const AURORA_PALETTES: readonly [readonly [number, number, number], readonly [number, number, number]][] = [
  [[0.96, 0.34, 0.56], [0.76, 0.18, 0.96]], // 0 volcanic: luminous coral-magenta hem to deep violet ionosphere ribbons (#1695)
  [[0.96, 0.72, 0.24], [0.30, 0.48, 0.96]], // 1 desert
  [[0.12, 0.98, 0.56], [0.42, 0.24, 0.96]], // 2 alpine
  [[0.14, 0.96, 0.82], [0.22, 0.50, 0.98]], // 3 archipelago
  [[0.16, 1.00, 0.78], [0.56, 0.28, 1.00]], // 4 ice
  [[1.00, 0.34, 0.14], [0.78, 0.16, 0.44]], // 5 obsidian: lava-aligned crimson-ember to ruby-violet (#677)
  [[0.20, 0.92, 0.76], [0.94, 0.36, 0.52]], // 6 badlands
  [[0.00, 0.00, 0.00], [0.00, 0.00, 0.00]], // 7 moon
  [[0.22, 0.98, 0.44], [0.16, 0.82, 0.88]], // 8 swamp
  [[0.34, 0.62, 1.00], [0.62, 0.40, 0.92]], // 9 ares: faint, cold blue to violet
]

/** True when sun shadow cascades should render and sample: requires user shadow quality > 0 and non-zero horizon fade (#808). */
export function shouldRenderSunShadows(shadowsPrefEnabled: boolean, shadowIntensity: number): boolean {
  return shadowsPrefEnabled && Number.isFinite(shadowIntensity) && shadowIntensity > 1e-4
}

/** Live sky settings. Offset is locally accumulated wind drift, not a shared room phase. */
export interface CloudInputs {
  readonly haze?: AlienSkyMesh['haze']
  readonly coverage: number
  readonly density: number
  readonly scale: number
  readonly elevation: number
  readonly speed: number
  readonly offset: { readonly x: number; readonly y: number }
  readonly atmosphere: number
  readonly worldSize: number
  /** Desired main-view dome share when the quality tier draws a volume. */
  readonly fairDomeShare?: number
  /** The planet's look (terrain.look), which chooses its cloud types (src/fx/post/cloudLook.ts). */
  readonly look?: number
  /** The sky's own numbers this frame, for the cloud strata's light. */
  readonly sky?: CloudSky
  /**
   * Where this world's low cloud stands, what kind it is and how the land lifts it
   * (src/world/weather/weatherMap.ts). Absent on a source with no terrain behind it.
   */
  readonly weatherMap?: WeatherMap
}

interface SkyDisc {
  readonly id?: string
  readonly kind?: CelestialKind
  readonly radius: number
  readonly direction: Readonly<Vec3>
}

export interface Environment extends System {
  /** Live angular radii (radians) and world-space directions of the dome's named-body slots. */
  readonly celestialBodies: readonly SkyDisc[]
  /** Sine of the angle from the horizontal down to the planet's limb. */
  readonly celestialLimb: number
  /** Unit vector pointing from the ground toward the sun. Other systems may read it. */
  readonly sunDirection: THREE.Vector3
  /** Open sky at the camera: 1 outdoors, falling to 0 deep in a cave. */
  readonly openSky: number
  /** Linear colour times intensity of the direct light (sun by day, moon by night). */
  readonly sunColor: THREE.Color
  /** Direction toward whichever light supplies sunColor: sun by day, moon by night. */
  readonly lightDirection: THREE.Vector3
  readonly clouds: CloudInputs
  /** Set the main camera's cloud blend independently of the reflection capture. */
  setVolumetricCloudsActive(active: boolean, volumeShare?: number): void
  /** Horizon fill for indirect lighting. On Rift the sunward fog keeps its own colour. */
  readonly horizonColor: THREE.Color
  /** Live linear hemisphere sky colour (`hemi.color`), read by DDGI open-air baseline (#1339). */
  readonly hemiSky: THREE.Color
  /** Live linear hemisphere ground colour (`hemi.groundColor`), read by DDGI open-air baseline (#1339). */
  readonly hemiGround: THREE.Color
  /** The hour on screen, 0 to 24: the room clock's hour (dayCycle.ts), eased across steps. */
  readonly hour: number
  /** Current staged nocturnal act and per-night event state (#808 Phase 3). */
  readonly nocturnal: Readonly<NocturnalStage>
  /** Live planetary solar-eclipse occultation and totality state (#1596). */
  readonly solarEclipse: Readonly<EclipseResponse>
  resumeVisualClock(catchUp: boolean): void
  /**
   * World arch (#993), at a crossing. What lights the vehicle, which is `at`, stays as it was last drawn, whatever
   * the settings now say. `null`: it has been moved by `turn`, or will not be, and the light goes over to this
   * world's own in half a second. That does nothing with no hold before it.
   */
  holdLight(at: THREE.Vector3Like | null, turn?: THREE.Matrix4): void
  /** How many times its least brightness the night's ground and what stands on it show, for a player who is building (#542). 1 is the night as it is, and by day it does nothing. */
  workLight: number
  /** The world's fog banks (src/world/weather/fogBanks.ts), for tools and for local haze. */
  readonly fogBanks: FogBanks
  /** The scene fog's layers (weather/fog.ts), for the pass that gives the sky the same banks (weather/unifiedFog.ts). */
  readonly fogLayers: FogLayers
  /** How high the land's shadow stands over the world (src/world/weather/terrainShade.ts), for lit air. */
  readonly terrainShade: TerrainShade
  /** The same for the drawn sky, on the sphere round the camera (src/world/weather/skyShade.ts). */
  readonly skyShade: SkyShade
  /** Live shared weather state at any world point (src/world/weather/weatherState.ts, #954). */
  readonly weather?: WeatherState
}

const fogBaseColF16 = wgslFn(`
fn fogBaseColF16(
  viewDir : vec3<f32>, distVal : f32,
  midCol : vec3<f32>, sideCol : vec3<f32>,
  sunXZ : vec2<f32>, lobe : f32,
  towardDelta : vec3<f32>, awayDelta : vec3<f32>,
  sunUpVal : f32, nWorld : vec3<f32>, sDir : vec3<f32>,
  fogElev : vec2<f32>
) -> vec3<f32> {
  let elevY = (viewDir.y + fogElev.x) * fogElev.y;
  if (elevY >= 0.35) { return midCol; }
  var out = vec3<f16>(sideCol);
  let c = dot(viewDir.xz, sunXZ);
  if (c > 0.05) {
    var lobeW : f32;
    if (lobe <= 4.001) {
      let c2 = c * c;
      lobeW = c2 * c2;
    } else {
      lobeW = pow(c, lobe);
    }
    let shade = smoothstep(-0.1, 0.25, dot(nWorld, sDir));
    let airLit = mix(mix(1.0, shade, sunUpVal), 1.0, smoothstep(400.0, 1800.0, distVal));
    out = out + vec3<f16>(towardDelta) * f16(lobeW * airLit);
  } else if (c < 0.0) {
    out = out + vec3<f16>(awayDelta) * f16(-c);
  }
  let horiz = max(out, vec3<f16>(0.0h));
  if (elevY > 0.03) {
    return vec3<f32>(mix(horiz, vec3<f16>(midCol), f16(smoothstep(0.03, 0.35, elevY))));
  }
  return vec3<f32>(horiz);
}
`)

type N = any // TSL node

/**
 * Depth-only sun shadow maps on WebGPU (and whenever ?shadowColor=0 is set).
 * three's ShadowNode allocates an rgba8 colour attachment beside each cascade's depth texture
 * (8 MB at Medium, 48 MB at High, 64 MB at Cinematic/Ultra) only for transmitted shadows, which
 * Mira never draws. A depth-only RenderTarget (count: 0) eliminates unused shadow VRAM and
 * per-cascade colour fill bandwidth on WebGPU while keeping WebGL 2's stock target unless
 * ?shadowColor=0 requests it explicitly.
 */
{
  type ShadowSetup = { setupRenderTarget(shadow: THREE.LightShadow, builder: THREE.NodeBuilder): { shadowMap: THREE.RenderTarget; depthTexture: THREE.DepthTexture } }
  const proto = (THREE as unknown as { ShadowNode?: { prototype: ShadowSetup } }).ShadowNode?.prototype
  if (proto && !(proto as { __miraDepthOnlyWrapped?: boolean }).__miraDepthOnlyWrapped) {
    const origSetup = proto.setupRenderTarget
    ;(proto as { __miraDepthOnlyWrapped?: boolean }).__miraDepthOnlyWrapped = true
    proto.setupRenderTarget = function (shadow, builder) {
      const isWebGPU = Boolean((builder.renderer as unknown as { backend?: { isWebGPUBackend?: boolean } })?.backend?.isWebGPUBackend)
      if (!flashSwitches.shadowColor0 && !isWebGPU) return origSetup.call(this, shadow, builder)
      const depthTexture = new THREE.DepthTexture(shadow.mapSize.width, shadow.mapSize.height)
      depthTexture.name = 'ShadowDepthTexture'
      depthTexture.compareFunction = (builder.renderer as unknown as { reversedDepthBuffer?: boolean }).reversedDepthBuffer ? THREE.GreaterEqualCompare : THREE.LessEqualCompare
      const shadowMap = new THREE.RenderTarget(shadow.mapSize.width, shadow.mapSize.height, { count: 0 })
      shadowMap.depthTexture = depthTexture
      return { shadowMap, depthTexture }
    }
  }
}

/** Shadow settings per quality level: [cascades, map size]. Level 0 has no shadows. */
const QUALITY: Record<number, [number, number]> = { 1: [2, 1024], 2: [3, 2048], 3: [4, 2048] }
/** Mobile/tablet shadow cascade budgets: keep 2 crisp cascades at 512 px on Medium/High for 4x less shadow depth bandwidth. */
const MOBILE_QUALITY: Record<number, [number, number]> = { 1: [2, 512], 2: [2, 1024], 3: [3, 1024] }
/** The cascade tables, read by the texture budget test (#772, core/textureBudget.ts). */
export const SUN_SHADOW_LEVELS = { desktop: QUALITY, mobile: MOBILE_QUALITY } as const
/**
 * Loop-rolled 5-tap Vogel disk PCF filter, bit-identical to Three.js r187's PCFShadowFilter.
 * Uses a compile-time VOGEL_RADII table (eliminating 5x sqrt() per pixel per cascade) and
 * precomputed radius/mapSize on CPU (eliminating per-pixel vec2 division across all 60+ lit
 * shaders). On Android WebGPU where Three.js disables hardware textureCompare and emulates it
 * with textureLoad, computes integer texel coordinates directly in texel space once per pixel,
 * removing 5x textureDimensions(), 5x tsl_coord_clampS_clampT_2d(), and 5x UV-to-texel multiplies
 * from every shadowed pixel and stripping the wrap helper from all 60+ lit shaders.
 */
const VOGEL_COS_STEP = Math.cos(2.399963229728653)
const VOGEL_SIN_STEP = Math.sin(2.399963229728653)
const VOGEL_RADII = array([
  float(Math.sqrt(0.1)), float(Math.sqrt(0.3)), float(Math.sqrt(0.5)),
  float(Math.sqrt(0.7)), float(Math.sqrt(0.9)),
]).toConst() as N
const shadowFilterUniforms = new WeakMap<THREE.LightShadow, {
  mapSize: N
  radius: N
  radiusScaled: N
  radiusScaledVec: THREE.Vector2
  ditherOffset: N
  ditherOffsetVec: THREE.Vector2
}>()
const loopedPcfShadowFilter = Fn(({ depthTexture, shadowCoord, shadow, depthLayer }: { depthTexture: THREE.DepthTexture; shadowCoord: N; shadow: THREE.LightShadow; depthLayer: N }, builder: N) => {
  let u = shadowFilterUniforms.get(shadow)
  if (!u) {
    const radiusScaledVec = new THREE.Vector2()
    const ditherOffsetVec = new THREE.Vector2()
    u = {
      mapSize: reference('mapSize', 'vec2', shadow).setGroup(renderGroup),
      radius: reference('radius', 'float', shadow).setGroup(renderGroup),
      radiusScaledVec,
      radiusScaled: uniform(radiusScaledVec).setGroup(renderGroup).onRenderUpdate(() => {
        const mx = Math.max(1, shadow.mapSize.width)
        const my = Math.max(1, shadow.mapSize.height)
        return radiusScaledVec.set(shadow.radius / mx, shadow.radius / my)
      }),
      ditherOffsetVec,
      ditherOffset: uniform(ditherOffsetVec).setGroup(renderGroup).onRenderUpdate(() => {
        currentTemporalDitherOffset(ditherOffsetVec)
        return ditherOffsetVec
      }),
    }
    shadowFilterUniforms.set(shadow, u)
  }
  const phi = interleavedGradientNoise(screenCoordinate.xy.add(u.ditherOffset)).mul(6.28318530718).toVar()
  const sum = float(0).toVar()
  const isArray = Boolean((depthTexture as unknown as { isArrayTexture?: boolean }).isArrayTexture)
  const hasCompare = builder?.renderer?.hasCompatibility?.('depthTextureCompare') !== false
  const isWebGPU = Boolean(builder?.renderer?.backend?.isWebGPUBackend && typeof builder?.enableDirective === 'function')
  if (isWebGPU && !hasCompare && !isArray) {
    const mapSize = u.mapSize.toVar()
    const maxTexel = mapSize.sub(1).toVar()
    const baseTexel = shadowCoord.xy.mul(mapSize).toVar()
    const dir = vec2(cos(phi), sin(phi)).mul(u.radius).toVar()
    const cmpFn = depthTexture.compareFunction
    const greater = cmpFn === THREE.GreaterCompare || cmpFn === THREE.GreaterEqualCompare
    Loop(5, ({ i }) => {
      const r = VOGEL_RADII.element(i)
      const texel = clamp(floor(baseTexel.add(dir.mul(r))), vec2(0), maxTexel)
      const sampled = textureLoad(depthTexture, ivec2(texel)).r
      sum.addAssign(greater ? step(sampled, shadowCoord.z) : step(shadowCoord.z, sampled))
      const nx = dir.x.mul(VOGEL_COS_STEP).sub(dir.y.mul(VOGEL_SIN_STEP))
      const ny = dir.x.mul(VOGEL_SIN_STEP).add(dir.y.mul(VOGEL_COS_STEP))
      dir.assign(vec2(nx, ny))
    })
  } else {
    const dir = vec2(cos(phi), sin(phi)).toVar()
    const radiusScaled = u.radiusScaled.toVar()
    Loop(5, ({ i }) => {
      const r = VOGEL_RADII.element(i)
      const sampleUv = shadowCoord.xy.add(dir.mul(r).mul(radiusScaled))
      let depthSample: N = texture(depthTexture, sampleUv)
      if (isArray) depthSample = depthSample.depth(depthLayer)
      sum.addAssign(depthSample.compare(shadowCoord.z))
      const nx = dir.x.mul(VOGEL_COS_STEP).sub(dir.y.mul(VOGEL_SIN_STEP))
      const ny = dir.x.mul(VOGEL_SIN_STEP).add(dir.y.mul(VOGEL_COS_STEP))
      dir.assign(vec2(nx, ny))
    })
  }
  return sum.mul(1 / 5)
})

/** A sleeping cascade keeps its shader and bindings but samples and draws no shadows. */
class QualitySunShadow extends CSMShadowNode {
  readonly enabled = uniform(true)
  /** Active cascade count (<= compiled `this.cascades`). Outer cascades beyond this stop rendering and never match in shader (#408). */
  activeCascades = 0
  /** The land's own shadow joins the cascades' (weather/terrainShade.ts landSunlight, issue 357). Part of the graph. */
  land = false
  /** The cascades' own graph, and whether it fades between them (setup). */
  private sampled?: N
  private sampledFade = false
  /** Cloud shadows join the cascades' only once weather.cloudShadows is enabled (omits 2D weather + 3D atlas bindings on Mobile Minimal..High). */
  clouds = false

  _setLightBreaks() {
    const active = Math.max(1, Math.min(this.cascades, this.activeCascades || this.cascades))
    const cascades = (this as unknown as { _cascades: THREE.Vector2[] })._cascades
    for (let i = 0; i < this.cascades; i++) {
      if (i < active) {
        const amount = this.breaks[i]
        const prev = this.breaks[i - 1] || 0
        cascades[i].set(prev, amount)
      } else {
        // Park unused outer cascades outside [0, +Infinity) linearDepth so neither
        // _setupFade (margin = 0.25 -> [-1.125, -0.875]) nor _setupStandard selects them.
        cascades[i].set(-1, -1)
      }
    }
  }

  _init(builder: THREE.NodeBuilder) {
    ;(CSMShadowNode.prototype as unknown as { _init(b: THREE.NodeBuilder): void })._init.call(this, builder)
    if (!flashSwitches.shadowHard && builder?.renderer?.shadowMap?.type === THREE.PCFShadowMap) {
      for (const cascadeLight of this.lights) {
        ;(cascadeLight.shadow as unknown as { filterNode: unknown }).filterNode = loopedPcfShadowFilter
      }
    }
  }

  override setup(builder: THREE.NodeBuilder) {
    const initializing = this.camera === null
    // One graph for every lit material. Three makes the shadow range's uniforms anew for each, and a shader lists
    // its uniforms by age: in the first material drawn they were older than the cascades' own, in every later one
    // younger, so the first never shared a shader with its twin. On a frozen sea that was the ice, compiled twice
    // over (#1019). Made outside the shader being written, which would otherwise get one of its lines twice.
    if (initializing || !this.sampled || this.sampledFade !== this.fade) {
      const open = getCurrentStack()
      setCurrentStack(null)
      try { this.sampled = super.setup(builder) as N }
      finally { setCurrentStack(open) }
      this.sampledFade = this.fade
    }
    const sampled = this.sampled
    if (initializing) {
      const depthContext = context({})
      type Cascade = { renderShadow(frame: { renderer: THREE.WebGPURenderer; scene: THREE.Scene }): void }
      const { _shadowNodes } = this as unknown as { _shadowNodes: Cascade[] }
      for (const [index, cascade] of _shadowNodes.entries()) {
        const name = `Sun cascade ${index + 1} depth`
        const draw = cascade.renderShadow
        cascade.renderShadow = function (frame) {
          if (frame.scene.overrideMaterial) frame.scene.overrideMaterial.name = name
          const cameraContext = frame.renderer.contextNode
          frame.renderer.contextNode = depthContext
          try { draw.call(this, frame) }
          finally { frame.renderer.contextNode = cameraContext }
        }
      }
    }
    // The low cloud deck's shade on the same light (weather/cloudShadow.ts): included only once
    // weather.cloudShadows is enabled (same one-way latch as land shadows), avoiding 2D+3D cloud
    // shadow texture bindings and WGSL across all 60+ lit shaders on Mobile Minimal..High.
    const clouds = this.clouds ? cloudShade() : null
    return Fn(() => {
      const value = vec4(1).toVar()
      // Far round the planet a place is lit from another angle than the map was drawn along (sky/terminatorNodes.ts).
      // Evaluate shadowTrust first so pixels past the trust horizon skip all cascade lookups completely.
      If(this.enabled, () => {
        const trust = shadowTrust(positionWorld).toVar()
        If(trust.greaterThan(0.001), () => { value.assign(mix(vec4(1), sampled, trust)) })
      })
      // The lesser of the two, not their product: a shadow inside a shadow is not darker.
      if (this.land) value.assign(min(value, vec4(landSunlightHere)))
      return clouds ? value.mul(clouds) : value
    })()
  }

  /** Frames this shadow has been asked to update, for ?shadowUpdate=2 and far-cascade staggering. */
  private updates = 0
  private lastCamX = NaN
  private lastCamZ = NaN
  private lastSunY = NaN
  stabilizeSun = false
  resetCadence(): void { this.updates = 0; this.lastCamX = NaN }
  override updateBefore(frame: THREE.NodeFrame) {
    if (!this.enabled.value) return
    // ?shadowUpdate=once or =2 (core/flashSwitches.ts): which frames draw the cascades' maps.
    // Once: the first frame only (a level change asks again through needsUpdate, buildLight).
    // Without a switch, mobile/tablet profiles stagger far cascades (index > 0) every second
    // frame while keeping cascade 0 near the vehicle at full frame rate. Three's ShadowNode only
    // updates shadow.matrix inside renderShadow(), so skipped far cascades stay locked in world
    // space with zero shadow swimming.
    const n = this.updates++
    let forceFar = n === 0
    const cam = frame.camera
    if (cam) {
      const dx = cam.position.x - this.lastCamX, dz = cam.position.z - this.lastCamZ
      if (!(dx * dx + dz * dz < 400)) forceFar = true
      this.lastCamX = cam.position.x; this.lastCamZ = cam.position.z
    }
    const sunY = (this.light as THREE.DirectionalLight).position.y
    if (!(Math.abs(sunY - this.lastSunY) < 2)) { forceFar = true; this.lastSunY = sunY }
    const cadenceParam = Math.round(Number(P.shadowFarCadence.value))
    const farCadence = cadenceParam > 0 ? cadenceParam : (resolvedQualityProfile() === 'mobile' ? 3 : 1)
    const lights = this.lights
    const active = Math.max(1, Math.min(lights.length, this.activeCascades || lights.length))
    for (let i = 0; i < lights.length; i++) {
      const sh = lights[i].shadow
      if (!sh) continue
      if (i >= active) {
        sh.autoUpdate = false
        sh.needsUpdate = false
        continue
      }
      if (flashSwitches.shadowOnce) sh.autoUpdate = n === 0
      else if (flashSwitches.shadowEvery2) sh.autoUpdate = n % 2 === 0
      else if (i === 0 || forceFar || farCadence <= 1) sh.autoUpdate = true
      else {
        // Stagger far cascades across frames (cascade 1 every farCadence frames, cascade 2+ at 2x)
        // so multiple far cascades never spike the same frame.
        const period = i >= 2 ? farCadence * 2 : farCadence
        sh.autoUpdate = (n + i) % period === 0
      }
    }
    if (!this.stabilizeSun) return super.updateBefore(frame)
    // CSM reads local positions synchronously. Only its placeholder lights
    // receive new world matrices here. Direct lighting keeps its true bearing.
    const light = this.light as THREE.DirectionalLight
    const p = light.position, target = light.target.position
    const y = p.y
    try {
      const dx = p.x - target.x, dz = p.z - target.z
      p.y = target.y + casterHeight(y - target.y, Math.sqrt(dx * dx + dz * dz), shadowFloor.value)
      return super.updateBefore(frame)
    } finally {
      p.y = y
    }
  }
}

/** Shadows reach this far from the camera, in metres. */
const SHADOW_FAR = 1000
/** Moonlight is sunlight off grey rock; it reads as blue to dark adapted eyes. */
const MOON_TINT: RGB = [0.55, 0.65, 1.0]
/** Fog colours are clamped so the Mie glow around a low sun does not flood the terrain. */
const FOG_MAX = 8
/** The sunward fog's cap with the sun on the horizon, and the glow's share of eye adaptation. */
const SUNWARD_ADAPT = 0.1
/** The height the planetary atmosphere's ground sky is sampled from for the fog's colours, metres. */
const ATMO_GROUND_EYE = 2

/** Keep the meter's linear Rec. 709 luminance and fade back to starlight at night. */
function dustFill(meter: RGB, tint: RGB, share: number, out: RGB): RGB {
  const scale = luminance(meter) / luminance(tint)
  for (let i = 0; i < 3; i++) out[i] = meter[i] + (tint[i] * scale - meter[i]) * share
  return out
}

/** The most the stars are brightened above the air by day, to show as they do on a night's exposure. */
const STAR_DAY_BOOST = 10
/** Share of horizon radiance in the diffuse sky fill at low sun. */
const LOW_SUN_FILL = 0.45
/** How tightly the sunward fog glow hugs the sun's bearing: broad by day, as narrow as the sky's glow at a low sun. */
const FOG_LOBE_DAY = 4, FOG_LOBE_LOW_SUN = 48
/**
 * Surface sun angle (cosine of the normal to the sun) over which the air in front of it goes
 * from the surface's shadow to sunlight, for the sun-ward fog glow. Open ground under a low
 * sun sits inside the ramp, so it keeps a soft glow; a face turned from the sun keeps none.
 */
const FOG_AIR_SHADE_FROM = -0.1, FOG_AIR_SHADE_TO = 0.25
/** Scale a colour down so its brightest channel is at most `max`, keeping its hue. */
const HORIZONTAL_MID = Math.sqrt(1 - 0.35 ** 2)
const midDirScratch: Vec3 = [0, 0.35, 0]
const midRgbScratch: RGB = [0, 0, 0]
const midAtmoScratch: RGB = [0, 0, 0]
const midAtmoWarmScratch: RGB = [0, 0, 0]

/**
 * Resolves sky.haze.mid from raw flat/atmo/warm mid-sky radiance (#1695).
 * When `fireVaultActive` is false, reproduces the exact pre-#1695 cap-before-blend order
 * bit-for-bit on every non-Fire world (even when any component exceeds FOG_MAX).
 */
export function resolveMidHazeRgb(
  flat: readonly [number, number, number],
  atmo: readonly [number, number, number],
  atmoWarm: readonly [number, number, number],
  leftAir: number,
  groundWarmMix: number,
  fireVaultActive: boolean,
  cosmic: { readonly x: number; readonly y: number; readonly z: number },
  sunY: number,
  ventWeight: number,
  out: RGB,
): RGB {
  out[0] = flat[0]; out[1] = flat[1]; out[2] = flat[2]
  if (fireVaultActive) {
    if (leftAir > 0) {
      for (let i = 0; i < 3; i++) {
        const midAtmo = groundWarmMix > 0 ? atmo[i] + (atmoWarm[i] - atmo[i]) * groundWarmMix : atmo[i]
        out[i] += (midAtmo - out[i]) * leftAir
      }
    }
    applyFireCosmicVault(out, midDirScratch[1], cosmic, sunY, ventWeight, out)
    return capRGB(out, FOG_MAX)
  }
  capRGB(out, FOG_MAX)
  if (leftAir > 0) {
    midAtmoScratch[0] = atmo[0]; midAtmoScratch[1] = atmo[1]; midAtmoScratch[2] = atmo[2]
    capRGB(midAtmoScratch, FOG_MAX)
    if (groundWarmMix > 0) {
      midAtmoWarmScratch[0] = atmoWarm[0]; midAtmoWarmScratch[1] = atmoWarm[1]; midAtmoWarmScratch[2] = atmoWarm[2]
      capRGB(midAtmoWarmScratch, FOG_MAX)
    }
    for (let i = 0; i < 3; i++) {
      const midAtmo = groundWarmMix > 0 ? midAtmoScratch[i] + (midAtmoWarmScratch[i] - midAtmoScratch[i]) * groundWarmMix : midAtmoScratch[i]
      out[i] += (midAtmo - out[i]) * leftAir
    }
  }
  return out
}

const RAD_TO_HOURS = 12 / Math.PI
const RAD_TO_DEG = 180 / Math.PI
const EIGHT_INV_PI = 8 / Math.PI
const INV_24 = 1 / 24

function capRGB(c: RGB, max: number): RGB {
  const m = Math.max(c[0], c[1], c[2])
  if (m > max) {
    const scale = max / m
    c[0] *= scale; c[1] *= scale; c[2] *= scale
  }
  return c
}

export interface EnvironmentOptions {
  /** Defer initial fog-bank CPU map build and fog-cloud bridge into `warmCpuDuringBatch()` (#151). */
  deferFogMap?: boolean
}

export function createEnvironment(
  game: Game,
  _terrain: Terrain,
  onVisualResuming?: (active: boolean) => void,
  options?: EnvironmentOptions,
): Environment {
  const scene = game.scene
  // Scratch for the night-side glow (#607): the brightest neighbour's colour, and the airglow's colour now.
  const shineColour: [number, number, number] = [0, 0, 0], airglowNow: [number, number, number] = [0, 0, 0]
  const discPool = Array.from({ length: MAX_CELESTIAL_BODIES }, () => ({
    id: undefined as string | undefined, kind: undefined as CelestialKind | undefined,
    radius: 0, direction: [0, 0, 0] as Vec3,
  }))
  const celestialBodies: SkyDisc[] = discPool.slice()
  celestialBodies.length = 0

  // Sky ---------------------------------------------------------------------------------
  let groundFar: number | undefined
  const setFar = (far: number) => {
    if (game.camera.far === far) return
    game.camera.far = far
    game.camera.updateProjectionMatrix()
  }
  adoptSharedWeather(); adoptSystemSpeed() // before anything of this world is built from them
  const sky = new AlienSkyMesh()
  sky.skyPlanetAtlas.worker = () => _terrain.terrainWorker?.() ?? null
  lendPlanetMaps(sky.skyPlanetAtlas)
  // Manual Settings level picks pin the governor level while leaving gfx.auto true; diagnostic
  // sweeps leave pinned=false and gfx.auto=true so Auto-drop latching still runs during sweeps (#408).
  const qInit = game.quality?.getQualityState?.()
  if (qInit) sky.setAutoDropAllowed(!qInit.pinned)
  const unsubSkyQuality = game.quality?.subscribeQuality?.((state) => {
    sky.setAutoDropAllowed(!state.pinned)
  })
  // The box corners must stay inside the camera far plane (20 km).
  sky.scale.setScalar(10000)
  scene.add(sky)
  const unskipSkyPrePass = registerNormalsOnlyPrePassSkip(scene, sky)
  const reflections = new SkyEnvironmentMap(scene, game.renderer, sky)

  // Whether the land's shadow is in the light graph (issue 357). Keep it in the graph from
  // startup whenever land shadows are enabled by default (#680, default 1 on beta and production):
  // off (e.g. Mobile Medium), `landShadeHere` skips the texture fetch behind a uniform guard
  // (`landAmount > 0.001 || landSky > 0.001`), so moving between Medium and High never rebuilds
  // the Sun CSM + HemisphereLight or recompiles ~65 scene pipelines behind the veil (#762).
  let landEverOn = Number(landShadow.def.default) > 0
  const landInGraph = () => (landEverOn ||= Number(landShadow.value) > 0)
  let cloudsEverOn = false
  const cloudsInGraph = () => (cloudsEverOn ||= Number(weatherCloudShadows.value) > 0)

  // Sun or moon: one directional light with cascaded shadows -----------------------------
  // Three's own lights with the gate off; with sky.orbitalTerminator each place has its own share of them.
  const light = new TerminatorSunLight(0xffffff, 1)
  light.layers.enable(RIDE_HULL_LAYER)
  scene.add(light, light.target)
  let csm: QualitySunShadow | null = null
  let csmAspect = 0
  let csmFov = 0
  let cascadeCount = 0
  let shadowsPrefEnabled = false
  let shadowsActive = false
  const buildLight = (quality: number) => {
    const enabled = quality > 0
    shadowsPrefEnabled = enabled
    shadowsActive = enabled
    const table = resolvedQualityProfile() === 'mobile' ? MOBILE_QUALITY : QUALITY
    const [levelCascades, levelSize] = table[Math.max(1, Math.round(quality))]
    // ?shadowCascades=1 and ?shadowMap= (core/flashSwitches.ts) override the level for the visit.
    // Within what the device grants per fragment shader (#772, core/textureBudget.ts): a device held
    // to 16 draws Ultra with three cascades, as Cinematic (a phone its own two), so the lit ground never exceeds its limit.
    const cascades = flashSwitches.shadowCascades ?? sunCascadesWithin(levelCascades), size = flashSwitches.shadowMap ?? levelSize
    const setMap = (shadow: THREE.DirectionalLightShadow, active = true) => {
      const on = enabled && active
      shadow.autoUpdate = on
      shadow.needsUpdate = on
      const side = on ? size : 1
      shadow.mapSize.set(side, side)
      shadow.map?.setSize(side, side)
    }
    setMap(light.shadow)
    csmAspect = 0
    // The land's and cloud deck's shadows are part of the shadow graph: the first time either turns on builds the node anew.
    const land = landInGraph()
    const clouds = cloudsInGraph()
    // Latch the compiled cascade count once constructed so uncovered Auto drops (e.g. Ultra 4 -> Cinematic 3 -> High 2 -> 0)
    // never call light.dispose() or recompile lit scene shaders (#408). Unused outer cascades skip shadow-map draws.
    if (csm && cascades <= cascadeCount && csm.land === land && csm.clouds === clouds) {
      csm.enabled.value = enabled
      csm.activeCascades = cascades
      csm.resetCadence()
      for (let i = 0; i < csm.lights.length; i++) {
        const sh = csm.lights[i].shadow
        if (sh) setMap(sh, i < cascades)
      }
      if (csm.camera) csm.updateFrustums()
      return
    }
    // Three listens for disposal on this light to invalidate its old shadow node.
    if (csm) light.dispose()
    cascadeCount = cascades
    const activeShadowFar = effectiveShadowFar(SHADOW_FAR)
    light.castShadow = true
    // Plants' own casters (terrain/plantShadows.ts). Before the cascades are made: each copies this camera.
    light.shadow.camera.layers.enable(PLANT_SHADOW_LAYER)
    light.shadow.camera.near = 1
    light.shadow.camera.far = Math.max(3000, activeShadowFar + 1200)
    // Bias is in normalised depth over the 3 km shadow range, so this is about 6 cm.
    // CSM multiplies it by the cascade number, matching the coarser far texels.
    light.shadow.bias = -0.00002
    light.shadow.normalBias = 0.06
    csm = new QualitySunShadow(light, {
      cascades, maxFar: activeShadowFar, lightMargin: 600, mode: 'custom',
      // Practical split leaning hard toward logarithmic: a near cascade of about 20 m
      // gives centimetre texels around the vehicle, the last one reaches a kilometre.
      customSplitsCallback(n, near, far, breaks) {
        const active = Math.max(1, Math.min(n, csm?.activeCascades || n))
        for (let i = 1; i < active; i++) {
          const log = near * (far / near) ** (i / active)
          const lin = near + ((far - near) * i) / active
          breaks.push((0.93 * log + 0.07 * lin) / far)
        }
        breaks.push(1)
      },
    })
    csm.activeCascades = cascades
    csm.enabled.value = enabled
    csm.land = land
    csm.clouds = clouds
    csm.fade = !flashSwitches.shadowFade0
    ;(light.shadow as unknown as { shadowNode: unknown }).shadowNode = csm
  }
  buildLight(P.shadowQuality.value)

  // The sky's light. With land shadows on, a mountain's shadow takes a share of it as well as
  // the sun (weather/terrainShade.ts landSkylightHere, issue 357): the light's colour becomes a
  // node, so the light is made anew when the setting changes, as the sun's shadow node is.
  // The hemisphere supplies diffuse fill only. With sky.orbitalTerminator on each place gets its own share (#358).
  const hemiSky = uniform(new THREE.Color()).setGroup(renderGroup).onRenderUpdate((_frame, self) => {
    (self.value as THREE.Color).copy(hemi.color).multiplyScalar(hemi.intensity)
  })
  const makeHemi = () => {
    const made = new TerminatorSkyLight(0xffffff, 0xffffff, 1)
    made.layers.enable(RIDE_HULL_LAYER)
    made.land = landInGraph()
    if (made.land) (made as unknown as { colorNode: unknown }).colorNode = (hemiSky as N).mul(landSkylightHere)
    return made
  }
  let hemi = makeHemi()
  let workLight = 1
  let hemiLand = landInGraph()
  scene.add(hemi)
  const rebuildHemi = () => {
    const land = landInGraph()
    if (land === hemiLand) return
    hemiLand = land
    const made = makeHemi()
    made.color.copy(hemi.color); made.groundColor.copy(hemi.groundColor); made.intensity = hemi.intensity
    scene.remove(hemi)
    hemi.dispose()
    scene.add(made)
    hemi = made
  }
  const skyGround = new THREE.Color(), mirrorGround = new THREE.Color()
  let reflectionSet = lightSkyReflection.value

  // Fog: coloured by the horizon in the direction you look ----------------------------------
  // Uniforms in the scene fog node stayed frozen at their first upload in r187 when left in
  // the default object group, so these use the render group with a per render callback, the
  // same pattern CSMShadowNode uses for its live values.
  const skyHazeState = { density: 0, height: 70, sea: 0 }
  const fogState = {
    toward: new THREE.Vector3(), away: new THREE.Vector3(), side: new THREE.Vector3(),
    towardDelta: new THREE.Vector3(), awayDelta: new THREE.Vector3(),
    sunXZ: new THREE.Vector2(1, 0), density: Number(P.fogDensity.value), lobe: FOG_LOBE_DAY,
  }
  const live = <T,>(initial: T, read: () => T) => (uniform(initial as never) as N).setGroup(renderGroup).onRenderUpdate(read)
  const fogTowardDelta = live(new THREE.Vector3(), () => fogState.towardDelta)
  const fogAwayDelta = live(new THREE.Vector3(), () => fogState.awayDelta)
  const fogSide = live(new THREE.Vector3(), () => fogState.side)
  const fogSunXZ = live(new THREE.Vector2(1, 0), () => fogState.sunXZ)
  const fogDensityU = live(fogState.density, () => fogState.density * Math.max(0, atmosphereValue()))
  const fogLobe = live(FOG_LOBE_DAY, () => fogState.lobe)
  const view = fogDir as N
  // The glow toward the sun is narrow, the darkening away from it broad. At a low sun the
  // glow narrows to the sky's own, so the far sea and land under it match the sky above.
  // Haze in front of a surface that faces away from the sun lies in that surface's own
  // shadow along a sun-ward view: it scatters the sky's light, not the sun's. Without this a
  // hill with a low sun behind it took the bright sun-ward fog colour across its face, a glow
  // that followed the sun (the owner, v26.11.1801, Alpine at sunrise). Sunlit faces and open
  // ground keep the glow; the sky draws no fog, so the sky round the sun is unchanged.
  const fogSunDir = live(new THREE.Vector3(0, 1, 0), () => sunDirection)
  // Only while the sun is up: after sunset every surface faces from it, and the twilight in
  // the far haze is the sky's light, which stays. Computed once per render on CPU.
  const sunUp = live(1, () => {
    const t = Math.max(0, Math.min(1, (sunDirection.y + 0.05) / 0.07))
    return t * t * (3 - 2 * t)
  })
  const distCam = fogLength as N
  // Typed WGSL helper (invoked inside sunward guards in fogColor and heightFog.sunGlow):
  // branchless native smoothstep matches the clamped Hermite ramps across all sun/distance regimes.
  const airLitHelper = Fn(([sunUpVal, distVal, nWorld, sDir]: [N, N, N, N]) => {
    const shade = smoothstepNode(float(FOG_AIR_SHADE_FROM), float(FOG_AIR_SHADE_TO), dot(nWorld, sDir))
    const airLitLocal = mix(float(1), shade, sunUpVal)
    return mix(airLitLocal, float(1), smoothstepNode(float(400), float(1800), distVal))
  }, { sunUpVal: 'float', distVal: 'float', nWorld: 'vec3', sDir: 'vec3', return: 'float' })
  const airLitAt = (dist: N, normal: N = normalWorld) => airLitHelper(sunUp as N, dist, normal, fogSunDir as N)
  const airLitFn = () => airLitAt(distCam)
  const side = fogSide as N
  const evalFogColor = (viewDir: N, dist: N, normal: N = normalWorld) => Fn(() => {
    const out = side.toVar() as N
    const c = vec2(viewDir.x, viewDir.z).dot(fogSunXZ).toVar() as N
    // For c <= 0.05, c^fogLobe <= 0.05^4 = 6.25e-6; skip pow() and airLit (normalWorld dot + 2 smoothsteps).
    If(c.greaterThan(0.05), () => {
      const lobeW = float(0).toVar() as N
      // During daytime (low == 0), fogLobe is identically 4: two squarings replace exp2/log2 pow().
      If((fogLobe as N).lessThanEqual(4.001), () => {
        const c2 = c.mul(c).toVar() as N
        lobeW.assign(c2.mul(c2))
      }).Else(() => {
        lobeW.assign(pow(c, fogLobe as N))
      })
      out.addAssign((fogTowardDelta as N).mul(lobeW.mul(airLitAt(dist, normal))))
    }).ElseIf(c.lessThan(0), () => {
      out.addAssign((fogAwayDelta as N).mul(c.negate()))
    })
    return out
  })() as N
  const fogElevState = new THREE.Vector2(0, 1)
  const fogElevU = live(new THREE.Vector2(0, 1), () => fogElevState)
  const evalFogBaseCol = (viewDir: N, dist: N, normal: N = normalWorld) => Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return fogBaseColF16({
        viewDir, distVal: dist,
        midCol: sky.haze.mid, sideCol: side,
        sunXZ: fogSunXZ, lobe: fogLobe,
        towardDelta: fogTowardDelta, awayDelta: fogAwayDelta,
        sunUpVal: sunUp, nWorld: normal, sDir: fogSunDir,
        fogElev: fogElevU,
      })
    }
    const out = vec3(0.0).toVar() as N
    const elevY = viewDir.y.add((fogElevU as N).x).mul((fogElevU as N).y).toVar() as N
    If(elevY.greaterThanEqual(0.35), () => {
      out.assign(sky.haze.mid)
    }).Else(() => {
      const horiz = max(evalFogColor(viewDir, dist, normal), vec3(0.0)).toVar() as N
      If(elevY.greaterThan(0.03), () => {
        out.assign(mix(horiz, sky.haze.mid, smoothstepNode(0.03, 0.35, elevY)))
      }).Else(() => {
        out.assign(horiz)
      })
    })
    return out
  })() as N
  const previousFog = scene.fog
  scene.fog = null
  // Height fog (src/world/weather/fog.ts): per planet haze that thins with altitude, plus the
  // uniform fog density above.
  // The sun is read at render time, after the state below exists.
  // Fog banks (src/world/weather/fogMap.ts): built from the terrain and seed, rebuilt with it.
  const deferFogMap = Boolean(options?.deferFogMap)
  const banks = createFogBanks(_terrain, deferFogMap ? { deferInitialBuild: true } : undefined)
  // Swept only when something asks (the volumetric fog, the land shadow), so it costs nothing where both are off.
  const terrainShade = createTerrainShade(_terrain)
  // The same land's shade as the sky needs it, on the drawn sphere (#881). Worked out only while the sky's shafts are on.
  const skyShade = createSkyShade(_terrain, terrainShade)
  // The far air takes its own place's share of the sky's light (sky.orbitalTerminator): 1 with it off.
  // Downward/level ground views (view.y <= 0.03, ~85% of fragments) have blend == 0 and skip Hermite + sky.haze.mid mix.
  const fogBaseCol = evalFogBaseCol(view, distCam)
  let outdoor = 1
  const outdoorU = live(1, () => outdoor)
  const fogPlaceScale = fogScaleAt(positionWorld, distCam, outdoorU).toVar()
  /** Night level now (#715): 1 by day, sky.starlightBrightness at full night. */
  let nightLevelNow = 1
  let dimLook = NaN
  const bankNightSide = new THREE.Vector3()
  const haze = heightFog(
    fogBaseCol.mul(fogPlaceScale),
    fogDensityU,
    {
      direction: () => lightDirection,
      color: () => sunColor,
      litFn: () => airLitFn(),
      litAtDistFn: (dist, normal) => airLitAt(dist, normal),
      baseColorFn: (dir, dist, normal) => evalFogBaseCol(dir, dist, normal),
      sky: () => hemi.color,
      sunElevation: () => sunDirection.y,
      // A fog bank's night colour follows the night level (#715): the horizon's share scaled here, the
      // night mist (fogLighting.scatter) already scaled in updateFogLighting.
      nightAmbient: () => bankNightSide.set(
        (fogState.side.x - fogLighting.scatter.x) * nightLevelNow + fogLighting.scatter.x,
        (fogState.side.y - fogLighting.scatter.y) * nightLevelNow + fogLighting.scatter.y,
        (fogState.side.z - fogLighting.scatter.z) * nightLevelNow + fogLighting.scatter.z,
      ),
      place: fogPlaceScale,
      placeFn: (world, dist) => fogScaleAt(world ?? positionWorld, dist, outdoorU),
      floorFn: (world) => caveFogFloorAt(world ?? positionWorld),
      fxColor: fogSide,
      fxColorRead: () => fogState.side,
    },
    banks.input,
  )
  ;(scene as unknown as { fogNode: unknown }).fogNode = weatherFog(haze)
  sky.setSkyBanks(haze)

  // State ---------------------------------------------------------------------------------
  const unbindDay = bindDayClock()
  const visualClock = new VisualDayClock()
  let hour = currentHour()
  const sun: Vec3 = [0, 1, 0]
  const sunDirection = new THREE.Vector3()
  const lightDirection = new THREE.Vector3()
  const sunColor = new THREE.Color()
  const horizonColor = new THREE.Color()
  const tint: RGB = [0, 0, 0]
  const avgSky: RGB = [0, 0, 0]
  const auroraResult = { style: 0, drawn: true }
  const nocturnalStage = createNocturnalStage()
  const nocturnal = createNocturnalEffects()
  let adapted = Number.NaN
  // A capture (core/clock.ts, issue 535) starts with the eye adapted to the scene as it is, and
  // with cloud drift, aurora curtain clock and reflection cadence reset to zero on the capture's
  // clock so two runs of a scene agree.
  const stopCaptureExposure = onCaptureClock(on => {
    if (!on) return
    adapted = Number.NaN
    sky.cloudOffset.value.set(0, 0)
    curtainSeconds = 0
    reflectionElapsed = 0
  })
  const hc = horizonColors(sun, P.currentSkyParams())
  /** The planetary atmosphere's own horizon, for the fog and haze as the camera leaves the ground. */
  const hcAtmo = horizonColors(sun, P.currentSkyParams())
  const hcAtmoWarm = horizonColors(sun, P.currentSkyParams())
  const cachedMidAtmoWarm: RGB = [0, 0, 0]
  // The planetary atmosphere (sky.planetaryAtmo): its table and per sky numbers, kept current
  // below, and its sky as seen from the ground, for the fog's colours once the camera has climbed.
  const atmo = createAtmoState()
  // Martian dust (marsSky.ts): the shader's march reads the same optics the CPU's does.
  atmoLive.dust = atmo.dust
  const marsSettings: MarsSkySettings = { warmth: 1, blueNoon: 0, blueLow: 0, tightness: 0.9, spread: 0.5 }
  const discShape: [number, number] = [0, 1]
  const cachedDuskTint: RGB = [0, 0, 0]
  const cachedSunPathCloudTint: RGB = [1, 1, 1]
  const cachedStarFlat: RGB = [0, 0, 0]
  const cachedCloudPalette: CloudPalette = { lit: [1, 1, 1], shade: [1, 1, 1], shadeRatio: [1, 1, 1] }
  let marsSky = false
  let marsStarsByDay = 1
  let daylightStarHold = 1
  let terrainLookForSky = params.get('terrain.look')
  let atmoTable = 0
  let atmoSunTable = 0
  const groundSkyBase: typeof skyRadiance = (dir, sunDir, p, out) => {
    if (!(atmo.sunPath > 0)) return planetarySkyRadiance(dir, sunDir, ATMO_GROUND_EYE, atmo, p, out)
    const saved = atmo.sunPath
    atmo.sunPath = 0
    try { return planetarySkyRadiance(dir, sunDir, ATMO_GROUND_EYE, atmo, p, out) }
    finally { atmo.sunPath = saved }
  }
  const groundSkyWarm: typeof skyRadiance = (dir, sunDir, p, out) => planetarySkyRadiance(dir, sunDir, ATMO_GROUND_EYE, atmo, p, out)
  // Day and night on the round planet (sky/terminator.ts): scratch for the light each sun height has.
  const hcKey = horizonColors(sun, P.currentSkyParams())
  const keySun: Vec3 = [0, 1, 0], keyRgb: RGB = [0, 0, 0]
  const KEY_COS = Float64Array.from({ length: LIGHT_KEYS }, (_, i) => {
    const y = keyHeight(i)
    return Math.sqrt(Math.max(0, 1 - y * y))
  })
  const AMBIENT_COS = AMBIENT_HEIGHTS.map(y => Math.sqrt(1 - y * y))
  const nightColorScratch = new THREE.Color(), nightDirScratch = new THREE.Vector3()
  let ambientKeyTurn = 0, ambientKeysOwed = 0, ambientKeysReady = false
  const cachedAmbientRaw = new Float64Array(AMBIENT_HEIGHTS.length)
  let lastAmbBx = NaN, lastAmbBz = NaN, lastAmbVal = NaN, lastAmbStar = NaN, lastAmbMoon = NaN, lastAmbFill = NaN, lastAmbBright = NaN, lastAmbAir = NaN, lastAmbCel = false
  let lastAmbStarlight = false, lastAmbStarBright = NaN, lastAmbMoonlight = NaN, lastAmbExp = NaN, lastAmbAutoExp = NaN, lastAmbFireFill = false
  const starKeyScratch: RGB = [0, 0, 0], starAmbScratch: RGB = [0, 0, 0]
  const directScratch: RGB = [0, 0, 0], natHemiScratch: RGB = [0, 0, 0]
  const keyAvgScratch: RGB = [0, 0, 0], keyDirectScratch: RGB = [0, 0, 0]
  let lastHzTintR = NaN, lastHzTintG = NaN, lastHzTintB = NaN
  let cachedHzNormR = 1, cachedHzNormG = 1, cachedHzNormB = 1
  let reflectionElapsed = 0
  let snapReflections = false
  let snapLandShadow = false
  /** Switches the cascades' depth passes and their lookups. A uniform and update flags: no shader changes (#408, #808). */
  const drawShadowMaps = (on: boolean) => {
    if (!csm || on === shadowsActive) return
    shadowsActive = on
    csm.enabled.value = on
    light.shadow.autoUpdate = on
    light.shadow.needsUpdate = on
    if (on) {
      csm.resetCadence()
      return
    }
    for (const l of csm.lights) {
      if (!l.shadow) continue
      l.shadow.autoUpdate = false
      l.shadow.needsUpdate = false
    }
  }
  // A draw that only builds shaders casts shadows whatever the sun does, so none is left to build in play when
  // the light returns (#1046). Their strength is still zero in the dark, and the next update in play stops the maps.
  const preparingShadows = () => shadowsPrefEnabled && !!game.preparingDraws
  const castForPreparation = () => { if (preparingShadows()) drawShadowMaps(true) }
  const discoverReflections = () => {
    castForPreparation()
    sky.discoverViewLut(game.renderer)
    weatherMap.discover(game.renderer)
    reflections.discover()
  }
  const prepareWorldDraw = () => {
    castForPreparation()
    prepareReflections()
  }
  // World arch (#993): the light of a crossing under way, from `holdLight` until it is this world's own.
  let crossing: LightTurn | null = null
  const toLight = new THREE.Vector3()
  // The ring's stone takes the night's least light and the dim-light rule (#1156); a vehicle has a night look of its own, which goes
  // by the lamps. What the night gives already is read from the colours of the sky and the key, so it is on its way with them.
  const nightSky: Numbers = { toArray: () => [skyAccessLight.sky, skyAccessLight.bounce], fromArray: ([sky, bounce]) => { skyAccessLight.sky = sky; skyAccessLight.bounce = bounce } }
  const nightKey: Numbers = { toArray: () => [skyAccessLight.key], fromArray: ([key]) => { skyAccessLight.key = key } }
  const litBy = (): Numbers[] => [light.color, hemi.color, hemi.groundColor, showroomLights.sunColor.value as THREE.Vector3, showroomLights.skyRimColor.value as THREE.Vector3, nightSky, nightKey]
  /** The lamps, and that rule. */
  const litTo = (): number[] => [scene.userData.headlightLevel ?? 0, skyAccessLight.night, dimLight.exponent, dimLight.reference, scene.userData.outdoorHeadlightLevel ?? 0, scene.userData.vehicleDuskFill ?? 0, Number(showroomLights.envLift.value ?? 1)]
  const aimLight = (direction: THREE.Vector3) => {
    light.position.copy(direction).multiplyScalar(500)
    ;(showroomLights.sunDir.value as THREE.Vector3).copy(direction)
    skyAccessLight.keyDir.copy(direction)
  }
  /** Over the game's own light, when all else in the frame has read that: the clouds and the fog follow the true sun. */
  const showCrossing = (turn: LightTurn) => {
    if (turn.held) game.renderer.toneMappingExposure = turn.exposure
    const exposure = game.renderer.toneMappingExposure
    litBy().forEach((colour, i) => { colour.fromArray(turn.colour(i, colour.toArray(), exposure)) })
    // Round the camera the sun's colour is this one, not the light's own (terminatorNodes.ts).
    light.color.toArray(terminatorLive.camLight)
    aimLight(turn.toward(lightDirection, toLight))
    skyAccessLight.groundLight = skyAccessLight.sky + skyAccessLight.key * NIGHT_SKY_DIR_Y
    const [lamps, night, exponent, reference, outdoorLamps, vehDusk, vehEnvLift] = litTo().map((own, i) => turn.level(i, own))
    scene.userData.headlightLevel = lamps
    scene.userData.outdoorHeadlightLevel = outdoorLamps
    scene.userData.vehicleDuskFill = vehDusk
    showroomLights.envLift.value = vehEnvLift
    skyAccessLight.night = night; dimLight.exponent = exponent; dimLight.reference = reference
    // The world's own reference is set only as the look changes: the next frame has to set it again, as it does all the rest.
    dimLook = NaN
  }
  const prepareReflections = () => {
    // Environment.update precedes the chase camera. Sample the finished
    // bend before drawing the sky LUT, including a paused camera redraw.
    const radius = atmoRadius(curveFactor())
    const y = game.camera.position.y
    const altitude = Math.max(y, ATMO_MIN_ALTITUDE)
    if (atmoLive.on && (atmoLive.radius !== radius || atmoLive.altitude !== altitude)) {
      const data = (_terrain as Terrain & { data?: Pick<TerrainData, 'settings'> }).data
      const floor = skyFloorHeight((data?.settings.dry ?? 0) > 0, getWorldLowest(), seaLevel(), y, radius, _terrain.size / 2)
      atmoLive.radius = radius
      atmoLive.altitude = altitude
      atmoLive.groundRadius = skyGroundRadius(radius, y, floor)
      atmoLive.limb = limbSine(radius, altitude)
    }
    if (aerialLive.on) {
      aerialLive.radius = radius
      aerialLive.altitude = altitude
    }
    sky.updateViewLut(game.renderer)
    // Before the capture below, which may have cloud in it.
    weatherMap.draw(game.renderer)
    // A light that is held keeps its reflections: the sky now is the one over the wrong place.
    if (crossing?.held) return
    const elapsed = reflectionElapsed
    reflectionElapsed = 0
    reflections.update(elapsed, P.shadowQuality.value, snapReflections)
    snapReflections = false
  }

  const applyUniforms = () => {
    sky.mieDirectionalG.value = P.skyMieDirectionalG.value
    sky.showSunDisc.value = P.skySunDisc.value ? 1 : 0
    // On Mars with sky.marsRealism the sky's own heaped cloud layer never draws: only the thin ice wisps.
    const marsNow = marsSkyActive(Number(params.get('terrain.look')?.value ?? 2), skyMarsRealism.value)
    sky.cloudCoverage.value = atmosphereValue() > 0 && !marsNow && !volcanicSky() ? P.cloudCoverage.value : 0
    sky.cloudDensity.value = P.cloudDensity.value
    sky.cloudScale.value = P.cloudScale.value
    sky.cloudSpeed.value = P.cloudSpeed.value
    sky.cloudElevation.value = P.cloudElevation.value
    sky.cloudNightGlow.value = nightClouds.value
  }
  applyUniforms()
  const weatherMap = createWeatherMap(_terrain, weatherMapTargetCells)
  // Fog and cloud read each other once, when either map is rebuilt (fogBridge.ts, post.cloudFogBridge).
  const fogCloudBridge = createFogCloudBridge(banks, weatherMap)
  if (!deferFogMap) fogCloudBridge.update()
  /** The post chain is drawing some volumetric cloud. */
  let volumetricClouds = false
  let cloudVolumeShare = 1, fairDomeShare = 0
  /** The cloud shadow and limb shaft strengths as last seen, for the handover across a level step (#954). */
  const stepHold = newStepHold()
  const cloudShadowFrame: CloudShadowFrame = {
    setting: 0, lightY: 1, light: { x: 0, y: 1, z: 0 }, cover: 0, planetCover: 0, atmosphere: 0, matchesClouds: false,
    base: 300, thickness: 160, worldSize: 2048, cells: 17, driftX: 0, driftZ: 0, speed: 0, weatherAmount: 1, weatherTexture: null,
  }
  const cloudSky: CloudSky = { params: P.currentSkyParams(), intensity: 0, zenith: [0, 0, 0], toward: [0, 0, 0], twilight: [1, 1, 1], aurora: [0, 0, 0] }
  const clouds: CloudInputs = {
    haze: sky.haze,
    get coverage() { return sky.cloudCoverage.value },
    get density() { return sky.cloudDensity.value },
    get scale() { return sky.cloudScale.value },
    get elevation() { return sky.cloudElevation.value },
    get speed() { return sky.cloudSpeed.value },
    offset: { get x() { return sky.cloudOffset.value.x }, get y() { return sky.cloudOffset.value.y } },
    get atmosphere() { return Math.max(0, Math.min(2.2, atmosphereValue())) },
    get worldSize() { return _terrain.size },
    get fairDomeShare() { return fairDomeShare },
    get look() { if (!terrainLookParam) terrainLookParam = params.get('terrain.look'); return Math.round(Number(terrainLookParam?.value ?? 2)) },
    sky: cloudSky,
    weatherMap,
  }
  // The painted deck (sky.paintedDeck, issue 954) draws the same deck from the same sky where no level marches it.
  sky.paintedDeck.source = { clouds, sunDirection, lightDirection, sunColor, horizonColor }

  // Rebind live shader texture nodes whenever weatherMap upgrades 128 -> 256 so neither
  // cloudShadow nor atmoNodes can submit a deferred-disposed DataTexture.
  const ensureWeatherResolution = (): boolean => {
    if (!weatherMap.ensureResolution()) return false
    syncCloudShadowTexture(weatherMap.texture)
    if (atmoShade.strength > 0) setAtmoShadeMaps(skyShade.texture, weatherMap.texture)
    else setAtmoShadeMaps(null, null)
    return true
  }

  // A paused capture can switch the cloud graph between simulation updates.
  const syncCloudShadow = () => {
    ensureWeatherResolution()
    const f = cloudShadowFrame, look = clouds.look ?? 2, strata = strataFor(look, clouds.atmosphere)
    // Fair Alpine keeps its 3D volumetric deck at every altitude (#800): never suppress deck shadows.
    const lowDeckShare = cloudVolumeShare
    // #954: a step below the march takes weather.cloudShadows to 0 on the step frame. While the march is
    // still drawn (the level no longer asks for it: it is fading out), its shadow fades with it instead.
    // Only where there is a fade: with post.cloudHandover 0 the setting is read live, as before.
    f.setting = steppedCloudShadows(stepHold, weatherCloudShadows.value, volumetricClouds, postClouds.value > 0, postCloudHandover.value) * lowDeckShare
    if (atmoShade.strength > 0) atmoShade.cloud = volcanicSky() ? 0 : Math.max(0, Math.min(1, P.cloudCoverage.value * 2.5)) * lowDeckShare
    f.lightY = lightDirection.y
    f.handover = skyStarlightNight.value > 0 && moonAmount(sunDirection.y) > 0 ? 0 : lightHandover(sunDirection.y)
    f.light.x = lightDirection.x; f.light.y = lightDirection.y; f.light.z = lightDirection.z
    f.cover = Math.min(1, clouds.coverage * strata.cumulus)
    f.planetCover = clouds.coverage
    f.atmosphere = clouds.atmosphere
    f.matchesClouds = volumetricClouds && postCloudLook.value >= 2 && cloudShadowNoiseReady()
    f.base = postCloudBase.value * (0.5 + clouds.elevation)
    f.thickness = deckThickness(postCloudDepth.value, strata, postCloudBillow.value)
    f.worldSize = clouds.worldSize
    f.cells = Math.max(1, Math.round(clouds.worldSize * clouds.scale * (1 / 0.024)))
    f.driftX = clouds.offset.x * 1000; f.driftZ = clouds.offset.y * 1000
    f.speed = clouds.speed
    f.weatherAmount = postCloudWeather.value
    f.weatherTexture = weatherMap.texture
    updateCloudShadow(f)
  }

  // One weather for everyone (#954) is another shader wherever cloud noise turns, and the dome's does at every level: a
  // switch of it waits for the settings veil, whoever made it. For a guest it comes from the room. The veil has two gaps, where the
  // change applies at once and is built in view: a paused Ultra capture, and a viewer with no Shell over the game.
  const behindVeil = (adopt: () => void) => {
    const apply = () => { if (!envDisposed) adopt() }
    if (game.quality) game.quality.preparePostChange('Updating the weather', apply)
    else apply()
  }
  const switchSharedWeather = () => {
    if (sharedWeather() !== weatherShared.value > 0) behindVeil(adoptSharedWeather)
  }
  // Weather that starts to travel brings a pass with it, and weather that stops drops one. From one speed to another builds nothing.
  const switchSystemSpeed = () => {
    if (systemSpeed() === weatherSystemSpeed.value) return
    if (systemSpeed() > 0 && weatherSystemSpeed.value > 0) adoptSystemSpeed()
    else behindVeil(adoptSystemSpeed)
  }
  const unlisten = params.onChange((id, value) => {
    if (id === weatherShared.def.id) switchSharedWeather()
    if (id === weatherSystemSpeed.def.id) switchSystemSpeed()
    if (WEATHER_PICTURE_READERS.includes(id)) ensureWeatherResolution()
    if (/^(sky|sun|weather)\./.test(id) || id === 'world.atmosphere') reflections.invalidate()
    if (id === P.shadowQuality.def.id) buildLight(value as number)
    else if (id === captureShadowFar.def.id) {
      if (csm) {
        const nextFar = effectiveShadowFar(SHADOW_FAR)
        csm.maxFar = nextFar
        light.shadow.camera.far = Math.max(3000, nextFar + 1200)
        csm.resetCadence()
        if (csm.camera) csm.updateFrustums()
      }
    }
    else if (id === landShadow.def.id) { if (csm?.land !== landInGraph()) buildLight(P.shadowQuality.value); rebuildHemi() }
    else if (id === weatherCloudShadows.def.id) { if (csm?.clouds !== cloudsInGraph()) buildLight(P.shadowQuality.value) }
    else if (id === P.skyPresetPicker.def.id) {
      const name = SKY_PRESET_NAMES[(value as number) - 1]
      if (name) {
        applySkyPreset(name, 'preset')
        // Snap the picker back so choosing the same preset again still fires.
        params.set(id, 0, 'preset')
      }
    } else applyUniforms()
  })

  // The quiet aurora treatments: how far tonight's has come out (0..1), and its light now.
  let auroraOut = 0, auroraLit = 0, curtainSeconds = 0
  // The aurora in the ionosphere's shell (sky.ionosphereAurora): its state, and its own clock.
  const iono = createIonoState()
  const poleScratch: [number, number, number] = [0, 0, -1]
  let poleSide = 0, poleHeading = Number.NaN
  let terrainLookParam = params.get('terrain.look')
  let snowLineParam = params.get('terrain.snowLine')
  // One weather (#954): what stands over any place at any time, for whatever draws it or answers to it.
  // Made here and not beside `clouds`: it reads clouds.look at once, which needs terrainLookParam above.
  const weatherNow = createWorldWeather({ terrain: _terrain, clouds, weatherMap, fog: banks })
  // The live air for the physical sun, filled each frame (sunOptics.ts).
  const sunAirInput: SunAirInput = { air: 0, rayleigh: 1, turbidity: 0, mieCoefficient: 0, mieG: 0.8, blueSunset: 0, fogDensity: 0, cloudCoverage: 0, sunY: 1, ice: 0, tint: [1, 1, 1] }
  let lastShadowFloor = Number.NaN, cachedSinShadowFloor = 0
  // Cache SkyParams-only and (sun, SkyParams) atmospheric scattering outputs so steady-hour frames
  // skip ~10 full skyRadiance / Preetham evaluations + exp/pow calls while staying bit-identical.
  let spRC0 = NaN, spRC1 = NaN, spRC2 = NaN, spR = NaN, spT = NaN, spMC = NaN, spMG = NaN, spNB = NaN, spAt = NaN, spBlue = NaN
  let sunC0 = NaN, sunC1 = NaN, sunC2 = NaN
  let cachedLightRadiance = skyRadiance
  let midFlatValid = false
  let sunlightValid = false
  let cachedNightSky = 0
  let atmoCR = NaN, atmoCH = NaN, atmoCS = NaN, atmoCScale = NaN, atmoCTR0 = NaN, atmoCTM0 = NaN, atmoCAir = NaN, atmoCSunPath = NaN
  let hcAtmoValid = false
  let midAtmoValid = false
  let midAtmoX = NaN, midAtmoZ = NaN
  const cachedMidAtmo: RGB = [0, 0, 0]
  let lastCsmGrazing = NaN, lastCsmBaseFar = NaN, lastCsmAspect = 0, lastCsmAdjusted = false
  const cachedBetaR: RGB = [0, 0, 0], cachedBetaM: RGB = [0, 0, 0], cachedGlowTint: RGB = [0, 0, 0]
  const cachedNightTint: RGB = [0, 0, 0], cachedTwilightTint: RGB = [0, 0, 0], cachedSunlight: RGB = [0, 0, 0]
  const cachedMidFlat: RGB = [0, 0, 0]
  const hcCached = {
    toward: [0, 0, 0] as RGB,
    away: [0, 0, 0] as RGB,
    side: [0, 0, 0] as RGB,
    zenith: [0, 0, 0] as RGB,
    mean: [0, 0, 0] as RGB,
  }
  const hcZenithSan: RGB = [0, 0, 0], hcMeanSan: RGB = [0, 0, 0], hcTowardSan: RGB = [0, 0, 0]
  const dustZenith: RGB = [0, 0, 0], dustHorizon: RGB = [0, 0, 0]
  const dustTint: RGB = [0, 0, 0]
  const hcFogToward: RGB = [0, 0, 0], hcFogAway: RGB = [0, 0, 0], hcFogSide: RGB = [0, 0, 0]
  const solarEclipseRaw = createSolarEclipseState()
  const eclipseHorizonScratch: RGB = [0, 0, 0]
  const eclipseAmbScratch: RGB = [0, 0, 0]
  const eclZenithScratch: RGB = [0, 0, 0], eclMeanScratch: RGB = [0, 0, 0], eclTowardScratch: RGB = [0, 0, 0], eclSideScratch: RGB = [0, 0, 0]
  const eclFogTowardScratch: RGB = [0, 0, 0], eclFogAwayScratch: RGB = [0, 0, 0], eclFogSideScratch: RGB = [0, 0, 0]
  let lastEclipseFraction = 0
  let lastConvergenceStrength = 0
  let lastConvergenceFraming = getConvergenceFramingVersion()
  let cachedSunXzX = 1, cachedSunXzZ = 0
  let lastExpCamAbove = NaN, lastExpHazeH = NaN, lastExpAerH = NaN
  let cachedHazeExp = 1, cachedAerExp = 1
  let lastAuroraLook = -1
  let lastIonoOn = true
  const nightKeyDirScratch: Vec3 = [NIGHT_SKY_DIR_X, NIGHT_SKY_DIR_Y, NIGHT_SKY_DIR_Z]
  let sunKeysValid = false, lastTermK = NaN, lastTermWarmth = NaN, lastTermBx = NaN, lastTermBz = NaN
  let lastStarHour = NaN, lastStarLatDeg = NaN, lastStarAz = NaN
  // The pole side of the sky, by hemisphere alone: near the equator the season would
  // otherwise flip it from one day to the next. It turns over about twenty seconds when
  // the camera crosses the equator, and holds within a few degrees of it.
  const turnPole = (dt: number) => {
    const latitude = surfaceObserver.latitude
    if (Math.abs(latitude) > 0.05 || poleSide === 0) poleSide = latitude < 0 ? -1 : 1
    sunDirectionAt(0, poleSide * 45, P.sunAzimuth.value, poleScratch, 0)
    const want = auroraPoleHeading(poleScratch[0], poleScratch[2], poleHeading)
    poleHeading = Number.isFinite(poleHeading) ? turnToward(poleHeading, want, Math.min(1, dt * 0.05)) : want
    sky.aurora.pole.value.set(Math.cos(poleHeading), Math.sin(poleHeading))
  }
  // Recalculate the two terrain anchors only when the terrain is replaced.
  let lastRelief: unknown
  const vent = new THREE.Vector3(), peak = new THREE.Vector3(), bend = new THREE.Vector3()
  const volcanicAnchor = (point: THREE.Vector3, target: THREE.Vector3 | THREE.Vector4) => {
    const eye = game.camera.position
    const dx = wrapDelta(eye.x, point.x, _terrain.size), dz = wrapDelta(eye.z, point.z, _terrain.size)
    curveOffset(eye.x + dx, point.y, eye.z + dz, bend)
    target.x = dx + bend.x
    // The column fans above the outer rim, where the mountain is still
    // visible after curvature has dropped the centre of the crater out of sight.
    const lift = point === vent ? Math.min(290, Math.max(0, -bend.y) * 0.72) : 0
    target.y = point.y - eye.y + bend.y + lift
    target.z = dz + bend.z
  }
  const update = (rawDt: number) => {
    if (envDisposed) return
    const dt = Number.isFinite(rawDt) && rawDt > 0 ? rawDt : 0
    // Where a crossing's hold ends, this world is exposed as eyes used to it would have it, and is in the reflections, at once:
    // each on its own would pass through a glare. What lights the vehicle allows for the one, and goes over from what it was.
    if (crossing?.next(dt)) {
      adapted = Number.NaN
      snapReflections = true
    }
    if (crossing && crossing.shown >= 1) crossing = null
    // Clouds drift downwind (src/world/weather/clouds.ts).
    advanceCloudDrift(sky.cloudOffset.value, P.cloudSpeed.value, dt, _terrain)
    const roomNow = dayNow()
    const wasCatchingUp = visualClock.catchingUp
    visualClock.update(roomNow, currentHour(roomNow), dt, P.skyResumeSeconds.value)
    if (visualClock.catchingUp !== wasCatchingUp) onVisualResuming?.(visualClock.catchingUp)
    const now = skyClock.now = visualClock.now
    skyClock.hour = visualClock.hour
    // With weather.shared cloud drifts on the room's clock, the same for every player (#954). Off, the drift above stands.
    weatherNow.update(roomNow)
    if (weatherNow.shared) sky.cloudOffset.value.set(weatherNow.drift.x / 1000, weatherNow.drift.z / 1000)
    cloudShadowFrame.turn = weatherNow.shared ? weatherNow.turn : undefined
    const camera = game.camera.position
    solarCoordinates(camera.x, camera.z, _terrain.size, P.sunSpatialScale.value, P.sunTilt.value, surfaceObserver)
    hour = wrapHour(visualClock.hour + surfaceObserver.longitude * RAD_TO_HOURS)
    // The time slider's "Your local time" (#651) reads this: the hour the sky is drawn for, so
    // after a pause it eases back with the sky (#561) while the planet's time is the shared clock.
    localSolarHour.value = hour
    const celestial = lobbyCelestial.value > 0
    sky.celestialEnabled.value = Number(celestial)
    let brightest = 0
    let moonDirection: typeof sun | undefined
    // The brightest neighbour for the night-side glow's planetshine (#607): its weight, colour and direction.
    let shineWeight = 0
    let liveSkyBodies: ReturnType<typeof surfaceSky> | null = null
    if (celestial) {
      const bodies = surfaceSky(currentPlanet().id, now, hour, surfaceObserver.latitude * RAD_TO_DEG, P.sunAzimuth.value, sun, surfaceObserver.longitude)
      liveSkyBodies = bodies
      celestialBodies.length = bodies.length
      const atlasBudget = { remaining: 1 }
      for (let i = 0; i < sky.bodies.length; i++) {
        const slot = sky.bodies[i]
        const body = bodies[i]
        if (!body) { slot.disk.value.w = 0; slot.color.value.setScalar(0); slot.meta.value.set(0, -1, 0, 0); continue }
        const bd = body.direction
        const disc = discPool[i]
        disc.id = body.id
        disc.kind = body.kind
        disc.radius = body.radius
        disc.direction[0] = bd[0]; disc.direction[1] = bd[1]; disc.direction[2] = bd[2]
        celestialBodies[i] = disc
        setBodyDisc(slot, body)
        sky.syncCelestialMeta(i, body.id, body.spin ?? 0, atlasBudget, body.ringStrength ?? 0)
        const strength = Math.min(1, body.orbitalRadius * body.orbitalRadius * 25) * body.phase * smoothstep(0, 0.18, bd[1])
        if (strength > brightest) { brightest = strength; moonDirection = bd }
        const shine = planetshineWeight(Math.sin(body.radius), body.phase, [slot.color.value.x, slot.color.value.y, slot.color.value.z])
        if (shine > shineWeight) {
          shineWeight = shine
          shineColour[0] = slot.color.value.x; shineColour[1] = slot.color.value.y; shineColour[2] = slot.color.value.z
          atmoLive.planetshineDir[0] = bd[0]; atmoLive.planetshineDir[1] = bd[1]; atmoLive.planetshineDir[2] = bd[2]
        }
      }
    } else {
      celestialBodies.length = 0
      sunDirectionAt(hour, surfaceObserver.latitude * RAD_TO_DEG, P.sunAzimuth.value, sun, currentDeclination(now))
    }
    updateSkyConvergenceLive(liveSkyBodies)
    const convNow = skyConvergence.value
    const convFrameNow = getConvergenceFramingVersion() * 4 + Math.round(skyConvergenceStyle.value)
    if (Math.abs(convNow - lastConvergenceStrength) > 0.02
      || ((convNow === 0) !== (lastConvergenceStrength === 0))
      || (convNow > 0 && convFrameNow !== lastConvergenceFraming)) {
      reflections.invalidate()
      lastConvergenceStrength = convNow
      lastConvergenceFraming = convFrameNow
    }
    // With no planets here too: the maps lent to the arch's picture grow old by it.
    sky.skyPlanetAtlas.paintAhead()
    sunDirection.set(sun[0], sun[1], sun[2])
    if (moonDirection) sky.moonDirection.value.set(moonDirection[0], moonDirection[1], moonDirection[2])
    else sky.moonDirection.value.set(0, 1, 0)
    sky.moonStrength.value = celestial ? brightest : 1
    const sp = P.currentSkyParams()
    // Mars (sky.marsRealism, marsSky.ts): the dust's optics for this sun, the sun's size and the ice wisps.
    // Everywhere else the optics are off and the disc, the wisps and every tint are as shipped.
    if (!terrainLookForSky) terrainLookForSky = params.get('terrain.look')
    const lookForRing = Number(terrainLookForSky?.value ?? 2)
    const bearing = convNow > 0 ? getConvergenceFramingAzimuth(sun) : null
    const glacialRing = glacialSkyRingState(lookForRing, P.sunAzimuth.value, convNow, bearing, skyGlacialRing.value)
    sky.glacialRingAxis.value.set(glacialRing[0], glacialRing[1], glacialRing[2], glacialRing[3])
    marsSky = marsSkyActive(lookForRing, skyMarsRealism.value)
    marsSettings.warmth = skyMarsDustWarmth.value; marsSettings.blueNoon = skyMarsBlueNoon.value
    marsSettings.blueLow = skyMarsBlueLow.value; marsSettings.tightness = skyMarsBlueTightness.value; marsSettings.spread = skyMarsDustSpread.value
    marsDustOptics(marsSky, sun[1], marsSettings, atmo.dust)
    const sunScale = marsSunScale(marsSky, skyMarsSunSize.value)
    sunDiscShape(sunScale, discShape)
    sky.sunDisc.value.set(discShape[0], discShape[1])
    if (liveSkyBodies && liveSkyBodies.length > 0 && P.skySunDisc.value) {
      solarOccultation(sun, liveSkyBodies, sunAngularRadius(discShape[0]), solarEclipseRaw)
    } else {
      solarEclipseRaw.fraction = 0
      solarEclipseRaw.occulterRadius = 0
      solarEclipseRaw.bodyId = undefined
    }
    sky.marsCirrus.value.set(marsSky && skyMarsWispsDrawn.value > 0 ? skyMarsCirrus.value : 0, skyMarsCirrusStreak.value, skyMarsCirrusScale.value, sun[1] + MARS_CIRRUS_SUN_LIFT)
    sky.marsGlowClear.value.x = marsGlowClear(marsSky, sun[1], skyMarsGlowClear.value)
    sky.marsDiscDim.value = marsSunsetDisc(marsSky, sun[1], skyMarsSunsetDepth.value)
    sky.marsWispsDebug.value = marsSky && skyMarsWispsDebug.value > 0 ? 1 : 0
    duskTint(sp, cachedDuskTint)
    sky.duskTint.value.set(cachedDuskTint[0], cachedDuskTint[1], cachedDuskTint[2])

    // The planet's shell of air. Off, `atmoLive.on` is 0 and nothing else of it is read.
    const planetary = skyPlanetaryAtmo.value > 0
    const terminator = planetary && skyOrbitalTerminator.value > 0
    const iceFlight = lookForRing === 4 && curveFactor() > 0 ? flightProgress() : 0
    iceShore.value = shoreVisibility(iceFlight)
    const iceOrbit = terminator && iceFlight > 0
      ? orbitalShare(camera.y, curveRadius(_terrain.size, curveParam.value), iceFlight) : 0
    atmo.local = atmoLive.local = terminator ? 1 : 0
    groundFar ??= game.camera.far
    setFar(orbitFar(groundFar, camera.y, P.skyAtmoHeight.value, planetary))
    if (planetary) sky.updateOrbitMap(_terrain, camera.x, camera.z)
    atmoLive.on = planetary ? 1 : 0
    // The world's lowest ground (issue 489), for the sky's ground and the horizon culling while
    // the camera is below height 0 (curve.viewFloor). Read from the world's own height grid,
    // once per grid; the curve takes it from the next frame's horizon on.
    const worldData = (_terrain as Terrain & { data?: Pick<TerrainData, 'heights' | 'settings'> }).data
    cloudSky.glacialDaylight = clouds.atmosphere > 0 && worldData?.settings && usesGlacialDaylight(worldData)
      ? smoothstep(0.06, 0.40, sun[1]) : 0
    // Keep true 3D volumetric clouds active across all altitudes on fair Alpine (#800): never
    // zero out the volumetric deck with glacialSheets or force the flat 2D sky dome back on.
    // Flat dome tiers (Minimal/Low/Medium, !volumetricClouds) still use soft Sierra dome sheets.
    cloudSky.glacialSheets = 0
    fairDomeShare = 0
    sky.cloudGlacialDaylight.value = cloudSky.glacialDaylight
    sky.cloudGlacialSheets.value = volumetricClouds && cloudVolumeShare >= 1
      ? 0
      : sierraCloudSheets(cloudSky.glacialDaylight, clouds.coverage, clouds.density, storminess.value)
    const worldLowest = worldData?.heights ? lowestHeight(worldData.heights) : 0
    setWorldLowest(worldLowest)
    atmoLive.groundRadius = atmoLive.radius
    let camAirAtAltitude = 1
    if (planetary) {
      updateAtmoState(atmo, sp, atmoRadius(curveFactor()), P.skyAtmoHeight.value, P.skyAtmoDensity.value, P.skyAtmoRaySteps.value, skyAtmoSunPath.value)
      if (atmo.lut.ratio !== atmoTable) { atmoTable = atmo.lut.ratio; writeAtmoLut(atmo.lut) }
      if (atmo.sunPath > 0 && atmo.sunLut.ratio !== atmoSunTable) { atmoSunTable = atmo.sunLut.ratio; writeAtmoSunLut(atmo.sunLut) }
      const altitude = Math.max(game.camera.position.y, ATMO_MIN_ALTITUDE)
      atmoLive.radius = atmo.shape.radius
      atmoLive.height = atmo.shape.height
      atmoLive.altitude = altitude
      atmoLive.sunPath = atmo.sunPath
      atmoLive.sunPathPin = sunPathPin(altitude, atmo.shape, atmo.sunPath)
      // The owner's glow setting (sky.orbitGlow): the sky's drawn light from high up; 1 below a quarter of the shell.
      atmoLive.glow = orbitGlowScale(Number(skyOrbitGlow.value), altitude, atmoLive.height) * (1 - 0.975 * iceOrbit)
      // The owner's night-side glow (sky.nightGlow, sky.nightGlowHue): a faint airglow seen from high up.
      airglowTint(sky.betaR.value.toArray() as [number, number, number], airglowNow)
      nightGlowColour(Number(skyNightGlow.value), Number(skyNightGlowHue.value), airglowNow, altitude, atmoLive.height, atmoLive.nightGlow)
      planetshineColour(Number(skyNightGlow.value), Number(skyNightGlowPlanetshine.value), shineWeight, shineColour, altitude, atmoLive.height, atmoLive.planetshine)
      // Both are shares of this planet's own day sky (atmo.sunScale), so a strength means the same on every
      // world and stands up to the exposure the bright day limb sets (#607: as fixed constants they did not show).
      const limbLight = atmo.sunScale * (1 - 0.92 * iceOrbit)
      for (let i = 0; i < 3; i++) { atmoLive.nightGlow[i] *= limbLight; atmoLive.planetshine[i] *= limbLight }
      // The upper air's daylight hold (issue 556): the same lift for the shader's sky as for this copy.
      const daylight = atmo.daylight ??= { strength: 0, from: 0.2, to: 0.8 }
      daylight.strength = skyUpperDaylight.value; daylight.from = skyUpperDaylightFrom.value; daylight.to = skyUpperDaylightTo.value
      atmoLive.daylightLift = upperDaylightLift(altitude, atmo.shape.height, daylight.strength, daylight.from, daylight.to)
      // The air is measured from height 0 as always; only the solid ground it ends on drops with the camera.
      // A dry world's ground is its lowest land from every height, a sea world's the lower of 0 and the sea
      // (skyFloorHeight). The land is drawn half the tile round the camera: past that the sky's sphere shows.
      const dryWorld = (worldData?.settings?.dry ?? 0) > 0
      const skyFloor = skyFloorHeight(dryWorld, worldLowest, seaLevel(), game.camera.position.y, atmo.shape.radius, _terrain.size / 2)
      atmoLive.groundRadius = skyGroundRadius(atmo.shape.radius, game.camera.position.y, skyFloor)
      atmoLive.steps = atmo.steps
      // The sun's strength is one number for the whole sky; the disc keeps Preetham's own units.
      const sunlight = atmoSunlight(sun[1], atmo.shape, altitude)
      // With sky.orbitalTerminator each stretch of air takes the sun over its own ground instead
      // (planetaryAtmo.localSunlight), and the disc is hidden by the planet's sphere alone.
      atmoLive.sunScale = terminator ? atmo.sunScale : atmo.sunScale * (ATMO_POWER === 1.5 ? sunlight * Math.sqrt(sunlight) : Math.pow(sunlight, ATMO_POWER))
      atmoLive.discE = terminator ? sunE(1) : atmoDiscE(sun[1], atmo.shape, altitude)
      atmoLive.planetAir = atmo.air
      atmoLive.limb = limbSine(atmo.shape.radius, altitude)
      camAirAtAltitude = airAt(altitude, atmo.shape)
      atmoLive.air = camAirAtAltitude * atmo.air
      // The sky layer sits in the middle of the volumetric layer's slab, so the two agree.
      atmoLive.cloudHeight = postCloudBase.value * (0.5 + P.cloudElevation.value) + postCloudDepth.value * 0.5
      atmoLive.tauR[0] = atmo.tauR[0]; atmoLive.tauR[1] = atmo.tauR[1]; atmoLive.tauR[2] = atmo.tauR[2]
      atmoLive.tauM[0] = atmo.tauM[0]; atmoLive.tauM[1] = atmo.tauM[1]; atmoLive.tauM[2] = atmo.tauM[2]
    }

    // Real planetary solar-eclipse occultation (#1596): gated cleanly by Sun limb clearance so
    // night-side alignments behind the planet never trigger eclipse effects. Strictly zero at midday.
    const sunClearanceNow = planetary
      ? limbClearance(sun[1], atmoLive.altitude, atmo.shape.radius)
      : Math.asin(Math.max(-1, Math.min(1, sun[1])))
    const ecl = evaluateSolarEclipse(
      solarEclipseRaw.fraction,
      sunClearanceNow,
      solarEclipseRaw.occulterRadius,
      solarEclipseRaw.bodyId,
      eclipseLive,
    )
    if (Math.abs(ecl.fraction - lastEclipseFraction) > 0.015) {
      if (Math.abs(ecl.fraction - lastEclipseFraction) > 0.1) snapReflections = true
      reflections.invalidate()
      lastEclipseFraction = ecl.fraction
    } else if (ecl.fraction === 0 && lastEclipseFraction !== 0) {
      snapReflections = true
      reflections.invalidate()
      lastEclipseFraction = 0
    }
    if (planetary && ecl.fraction > 0) {
      atmoLive.sunScale *= ecl.skyScale
    }

    // Aerial perspective (issue 427): the same air between the camera and the land. With the
    // planetary sky off the air's state is still brought up to date for it.
    const aerialWanted = aerialScattering.value > 0.5
    if (aerialWanted && !planetary) updateAtmoState(atmo, sp, atmoRadius(curveFactor()), P.skyAtmoHeight.value, P.skyAtmoDensity.value, P.skyAtmoRaySteps.value, skyAtmoSunPath.value)
    updateAerialLive(atmo, sp, sun[1], game.camera.position.y, aerialWanted, aerialRayleigh.value, aerialMie.value, terminator)
    if (ecl.fraction > 0 && aerialLive.on) {
      aerialLive.sunScale *= ecl.skyScale
    }

    // Orbital Sky Phase 2 (issue 387). Shafts in the planet's air: the sky's march reads the land's
    // shadow and the weather map (atmoNodes.ts). Only with the planet's air and the sun up, and
    // only where the level gives it a strength: off, nothing is swept and the march skips it.
    // #954: the level row turns sky.limbShafts on and off at the same step as the march, on the step frame.
    // Across that step the shafts follow the march's share instead: down from the leaving level's strength
    // between the strength the level with the march has and the strength the level without it has. On an
    // Auto drop the sky keeps its shaft code (AlienSkyMesh latchedLimbShafts), so this is one strength and
    // builds nothing.
    // Only where there is a fade: with post.cloudHandover 0 the strength is the level's own on every frame.
    const limb = steppedLimbShafts(stepHold, Math.max(0, Math.min(1, skyLimbShafts.value)), volumetricClouds, postClouds.value > 0, cloudVolumeShare, postCloudHandover.value)
    const shafts = planetary && atmo.air > 0 && sun[1] > 0.004 ? limb * Math.min(1, sun[1] / 0.03) * ecl.glareScale : 0
    atmoShade.strength = shafts
    atmoShade.skyFloor = shaftSkyFloorAt(sun[1], skyShaftSkyFloor.value, skyShaftSkyFloorLow.value)
    atmoShade.cloudMost = Math.max(0, Math.min(1, skyShaftCloudShade.value))
    if (shafts > 0) {
      ensureWeatherResolution()
      skyShade.refresh(sunDirection, camera.x, camera.z, snapLandShadow)
      atmoShade.blend = skyShade.blend
      setAtmoShadeMaps(skyShade.texture, weatherMap.texture)
      atmoShade.invSize = 1 / Math.max(1, _terrain.size)
      atmoShade.weatherInvSize = atmoShade.invSize
      atmoShade.camX = camera.x; atmoShade.camZ = camera.z
      atmoShade.cloudHeight = atmoLive.cloudHeight
      atmoShade.landTop = skyShade.highest
      // No land shadow or cloud stands higher than this: steps above it are not asked.
      atmoShade.top = Math.max(atmoLive.cloudHeight, skyShade.highest) + 60
    } else {
      setAtmoShadeMaps(null, null)
    }
    // The space sun: sharper the less air there is at the camera. With the planet's air off it is the shipped sun.
    atmoShade.crisp = planetary ? spaceSunCrisp(skySpaceSun.value, atmoLive.air) : 0

    // Sky uniforms: the per sky terms the shader used to compute per vertex.
    const curAtmo = sp.atmosphere ?? 1
    const spSame =
      sp.rayleighColor[0] === spRC0 && sp.rayleighColor[1] === spRC1 && sp.rayleighColor[2] === spRC2 &&
      sp.rayleigh === spR && sp.turbidity === spT && sp.mieCoefficient === spMC &&
      sp.mieDirectionalG === spMG && sp.nightBrightness === spNB && curAtmo === spAt && (sp.blueSunset ?? 0) === spBlue
    if (!spSame) {
      spRC0 = sp.rayleighColor[0]; spRC1 = sp.rayleighColor[1]; spRC2 = sp.rayleighColor[2]
      spR = sp.rayleigh; spT = sp.turbidity; spMC = sp.mieCoefficient
      spMG = sp.mieDirectionalG; spNB = sp.nightBrightness; spAt = curAtmo; spBlue = sp.blueSunset ?? 0
      betaR(sp, cachedBetaR)
      sky.betaR.value.set(cachedBetaR[0], cachedBetaR[1], cachedBetaR[2])
      betaM(sp, cachedBetaM)
      sky.betaM.value.set(cachedBetaM[0], cachedBetaM[1], cachedBetaM[2])
      glowTint(sp, cachedGlowTint)
      sky.glowTint.value.set(cachedGlowTint[0], cachedGlowTint[1], cachedGlowTint[2])
      nightTint(sp, cachedNightTint)
      cachedNightSky = diffuseSkyLevel(-1, sp) * luminance(cachedNightTint)
      twilightTint(sp, cachedTwilightTint)
      cloudSky.twilight[0] = cachedTwilightTint[0]; cloudSky.twilight[1] = cachedTwilightTint[1]; cloudSky.twilight[2] = cachedTwilightTint[2]
      sunKeysValid = false
    }
    const sunSpSame = spSame && sun[0] === sunC0 && sun[1] === sunC1 && sun[2] === sunC2
    if (!sunSpSame) {
      sunC0 = sun[0]; sunC1 = sun[1]; sunC2 = sun[2]
      midFlatValid = false
      midAtmoValid = false
      sunlightValid = false
    }
    sky.sunE.value = sunE(sun[1]) * ecl.skyScale
    sky.sunDirection.value.copy(sunDirection)
    const night = nightAmount(sun[1])
    // Night level (#715): sky.starlightBrightness scales the night's ambient on every surface family:
    // the starlight key and fill (starlightNight.ts), the sky's own night term on the ground, the
    // night mist and the fog banks' night colour, by the night's share. 1 by day, and with the
    // legacy moonlight night (sky.starlightNight 0) nothing here changes.
    nightLevelNow = skyStarlightNight.value > 0 ? 1 + (skyStarlightBrightness.value - 1) * night : 1
    skyAccessLight.nightLevel = nightLevelNow
    // Eased in and out like an eye getting used to it.
    skyAccessLight.workLight += (workLight - skyAccessLight.workLight) * Math.min(1, dt * 4)
    updateFogLighting(night, skyStarlightNight.value > 0
      ? nightLevelNow * moonlitHaze(moonlightHere(skyMoonlight.value, Math.min(1, Math.max(0, atmosphereValue()))), moonAmount(sun[1]), Math.round(Number(terrainLookParam?.value ?? 2)))
      : nightLevelNow, skyStarlightNight.value > 0 ? moonAmount(sun[1]) : 0)
    fogState.density = P.fogDensity.value * fogLighting.densityScale
    const moon = moonAmount(sun[1])
    const diffuse = diffuseSkyLevel(sun[1], sp)
    sky.nightColor.value.set(cachedNightTint[0] * diffuse, cachedNightTint[1] * diffuse, cachedNightTint[2] * diffuse)
    const twAmt = twilightAmount(sun[1])
    const tw = twAmt * TWILIGHT_LEVEL
    sky.twilightColor.value.set(cachedTwilightTint[0] * tw, cachedTwilightTint[1] * tw, cachedTwilightTint[2] * tw)
    sky.starSize.value = P.skyStarSize.value
    const air = Math.max(0, atmosphereValue())
    const airVis = air > 1 ? 1 : air
    const nightVis = Math.max(night, Math.min(1, twAmt * 0.55))
    eclipseHorizonColor(ecl.horizonRing, airVis, cachedTwilightTint, eclipseHorizonScratch)
    sky.eclipseHorizon.value.set(eclipseHorizonScratch[0], eclipseHorizonScratch[1], eclipseHorizonScratch[2])
    if (ecl.horizonRing > 0 && aerialLive.on) {
      for (let i = 0; i < 3; i++) aerialLive.ambient[i] += eclipseHorizonScratch[i] * 0.45
    }
    if (!terrainLookParam) terrainLookParam = params.get('terrain.look')
    const lookIdx = Math.round(Number(terrainLookParam?.value ?? 2))
    const regime = volcanicSky(lookIdx)
    const fireDeck = fireVolcanicDeckMultipliers(lookIdx, storminess.value, twAmt)
    fireCosmicState(sky.volcanicCosmic.value, lookIdx, storminess.value, sun[1], airVis)
    if (regime) {
      sky.volcanicObsidian.value = lookIdx === 5 ? 1 : 0
      const relief = worldData?.heights ?? _terrain
      if (lastRelief !== relief) {
        lastRelief = relief
        const summit = _terrain.summit?.()
        vent.set(summit?.x ?? 0, summit?.rimHeight ?? 0, summit?.z ?? 0)
        peak.copy(vent)
        let highest = -Infinity
        // Sample the spire belt beyond the central cone. The large shards
        // are a continuous field, so they have no individual object origins.
        if (summit) for (let i = 0; i < 48; i++) {
          const a = i * Math.PI / 24
          for (const r of [370, 460, 550]) {
            const x = vent.x + Math.cos(a) * r, z = vent.z + Math.sin(a) * r
            const y = _terrain.heightAt(x, z)
            if (y > highest) { highest = y; peak.set(x, y, z) }
          }
        }
      }
      volcanicAnchor(vent, sky.volcanicVent.value)
      volcanicAnchor(peak, sky.volcanicSpire.value)
      sky.volcanicVent.value.w = airVis * (1 - smoothstep(0.72, 1.1, camera.y / Math.max(1, P.skyAtmoHeight.value)))
      // Dim Fire's aerial in-scattering by the luminance share FIRE_COSMIC_VAULT takes from the horizon sky
      // (and damp sunward forward-scattering through the opaque storm ash ceiling) so distant spires stay in parity (#1695).
      if (lookIdx === 0 && aerialLive.on && sky.volcanicCosmic.value.x > 0.001 && sky.volcanicVent.value.w > 0) {
        const cStorm = sky.volcanicCosmic.value.y
        const hShare = fireVaultHorizonShare(cStorm)
        const vaultShare = hShare * (1 - 0.78 * cStorm)
        const vaultAmt = sky.volcanicCosmic.value.x * sky.volcanicVent.value.w
        aerialLive.sunScale *= 1 + (vaultShare - 1) * vaultAmt
        const ambScale = 1 + (hShare - 1) * vaultAmt
        for (let i = 0; i < 3; i++) aerialLive.ambient[i] *= ambScale
      }
      const pulse = fireStormCharge(regime, lookIdx, storminess.value, roomNow, worldSeed.value)
      // The level's own row (sky.volcanicSteps): 0 is the flat sky of Minimal and Low. A phone never takes more than 8.
      const steps = Math.min(resolvedQualityProfile() === 'mobile' ? 8 : 12, Math.max(0, Math.round(P.skyVolcanicSteps.value)))
      const own = volcanicSkySeed.value
      sky.volcanicStorm.value.set(pulse.flash, pulse.channel, steps, skySeed() % 97)
      ringAxis(sky.volcanicRing.value, volcanicRingTilt.value, own)
      // x is the ring's brightness, set below once the frame's exposure is known.
      sky.volcanicLook.value.set(sky.volcanicLook.value.x, Math.round(volcanicLenticularCaps.value), Math.max(0, volcanicAshRays.value * fireDeck.rays), seedShift(own))
    }
    if (!regime) lastRelief = undefined
    const dayLength = effectiveDayLength()
    // Staged nocturnal acts & deterministic per-night events (#808 Phase 3, #1335):
    // key strictly off the actual spherical sunset-to-sunrise dark window; airless Moon stays calm.
    const nightIdx = nocturnalNightIndex(P.sunTimeOfDay.value, sunDayEpoch.value, dayLength, planetDayLength(currentPlanet().id), now, surfaceObserver.longitude)
    const auroraStaged = auroraFrequency.value > 0 && skyAuroraActivity.value < 0
    const { sunrise, sunset } = daylightWindow(surfaceObserver.latitude * RAD_TO_DEG, currentDeclination(now))
    evaluateNocturnalStage(lookIdx, worldSeed.value, nightIdx, hour, airVis, nocturnalStage, auroraStaged, sunrise, sunset)
    followNocturnalStage(nocturnal, nocturnalStage, dt)
    const starNight = Math.max(night, ecl.starReveal)
    const fireStormClear = lookIdx === 0 ? 1 - smoothstep(0.22, 0.72, storminess.value) : 1
    sky.starBrightness.value = starNight * P.skyStars.value * fireStormClear
    const effectiveAir = planetary ? atmoLive.air : airVis
    const starAir = skyOrbitalStars.value > 0 ? effectiveAir : airVis
    sky.starCellRadius.value = 0.24 - 0.12 * starAir
    sky.starTwinkle.value = P.skyStarTwinkle.value * starAir
    sky.orbitalStars.value = skyOrbitalStars.value
    // By day the band's glow is a share of the night's (sky.milkyWayByDay, issue 556); the stars are not.
    const milkyWayDay = (skyMilkyWayByDay.value + (1 - skyMilkyWayByDay.value) * starNight) * fireStormClear
    sky.milkyWay.value = skyOrbitalStars.value > 0 ? skyMilkyWay.value * milkyWayDay : 0
    sky.orbitalStarBoost.value = skyOrbitalStarBoost.value * (lookIdx === 0 ? FIRE_COSMIC_VAULT.starBoost : 1)
    sky.spaceClarity.value = 1 - effectiveAir
    // In daylight the camera must first leave the dense lower air. The shader then
    // masks individual sight lines against the bright atmospheric rim.
    // On Mars the butterscotch day sky hides stars and the Milky Way (marsSky.marsDayStars, issue 493).
    // Only inside the shell of air: from orbit the day sky is black and the stars stay. Measured by the camera's
    // height against the shell's, not by the air's density there, which on this small planet is already about half
    // its ground value 65 m up and left the stars and the galaxy at 40 percent over a daylit Mars (issue 493).
    marsStarsByDay = 1 - (1 - marsDayStars(marsSky, sun[1])) * marsInsideAir(atmoLive.altitude, atmoLive.height)
    // While the upper air's daylight hold keeps the sky blue (sky.upperDaylight, issue 556) the day's stars
    // stay hidden: the gate above reads the thin air at the camera, not the sky the hold draws. They follow
    // the light the hold adds to the zenith (issue 645), so near the top of the air, where the held sky is
    // already black, they come back with it instead of leaving a black sky with no stars. No step.
    // Issue 654: the day's stars follow the light the sky draws overhead, with or without the hold (as
    // #645 first did under it): shown where that sky is dark, hidden where it is lit, at any height and sun.
    // The CPU sky straight up now, over this planet's noon zenith from the ground, through #645's sliders.
    if (planetary) {
      const sunPow = terminator ? 1 : (ATMO_POWER === 1.5 ? (s => s * Math.sqrt(s))(atmoSunlight(sun[1], atmo.shape, atmoLive.altitude)) : Math.pow(atmoSunlight(sun[1], atmo.shape, atmoLive.altitude), ATMO_POWER))
      daylightStarHold = daylightStarShare(zenithSkyShare(sun, atmoLive.altitude, atmo, sp, sunPow), skyUpperDaylightStarsFrom.value, skyUpperDaylightStarsTo.value)
    } else daylightStarHold = 1
    sky.daylightStarGain.value = P.skyStars.value * smoothstep(0.5, 1, sky.spaceClarity.value) * marsStarsByDay * daylightStarHold
    if (regime === 1 || lookIdx === 5) {
      const clarity = regime === 1 ? 0.85 : 0.48
      sky.daylightStarGain.value = Math.max(sky.daylightStarGain.value, P.skyStars.value * clarity * sky.volcanicVent.value.w)
    } else if (lookIdx === 0 && regime) {
      sky.daylightStarGain.value = Math.max(sky.daylightStarGain.value * fireStormClear, P.skyStars.value * 0.86 * sky.volcanicCosmic.value.w * sky.volcanicVent.value.w)
    }
    sky.auroraStrength.value = Math.max(nightVis, ecl.auroraReveal) * P.skyAurora.value * airVis * nocturnal.auroraBoost
    const days = dayLength > 0 ? (now - sunDayEpoch.value) / dayLength + P.sunTimeOfDay.value * INV_24 : 0
    const sunDogDays = dayLength > 0 ? days : P.sunTimeOfDay.value * INV_24
    const sunDogGate = sunDogOccurrence(lookIdx, worldSeed.value, sunDogDays, sun[1], sunDogFrequency.value)
    const optics = sky.optics.value
    // #954: read every frame, halo or not, so the hold has the level's value when a step comes.
    const marchIce = steppedMarchIce(stepHold, postClouds.value, volumetricClouds, cloudVolumeShare, postCloudHandover.value)
    if (skyAtmoOptics.value > 0 && airVis > 0) {
      const halo = iceHaloWeight(sun[1]) * ecl.glareScale
      const cold = lookIdx === 2 || lookIdx === 4
      const cirrus = halo > 0 && !cold && volumetricClouds && postCloudLook.value > 0 && clouds.coverage > 0 && clouds.density > 0
        ? strataFor(lookIdx, air).cirrus * postCloudCirrus.value * marchIce
        : 0
      optics.set(airVis, twilightOpticsWeight(sun[1]), halo * (cold ? 1 : Math.min(1, cirrus)) * sunDogGate, Math.max(nightVis, ecl.starReveal))
    } else optics.set(0, 0, 0, 0)
    // The physical sun (sky.sunLook 4, issue 470): the sun's corona, shafts and ice optics from this
    // world's live air (sunOptics.ts). It draws its own halo, so the optics preview's halo steps aside.
    const physical = P.skySunDisc.value && Math.round(skySunLook.value) === SUN_LOOK_PHYSICAL
    sunOpticsLive.on = physical ? 1 : 0
    if (physical) {
      if (!snowLineParam) snowLineParam = params.get('terrain.snowLine')
      const summit = Math.max(1, terrainShade.maxCeiling)
      const cold = freezingAir(Number(snowLineParam?.value ?? 2), game.camera.position.y / summit)
      // Cirrus is ice cloud, but only a cold world has a Sun Dog window for it to ring the sun in (#671, #1467).
      const cirrusIce = air > 0 && volumetricClouds && postCloudLook.value > 0 && clouds.coverage > 0 && clouds.density > 0
        ? Math.min(1, strataFor(lookIdx, air).cirrus * postCloudCirrus.value * marchIce)
        : 0
      const rawIce = Math.max(cold, cirrusIce)
      const si = sunAirInput
      si.air = effectiveAir; si.rayleigh = sp.rayleigh; si.turbidity = sp.turbidity; si.mieCoefficient = sp.mieCoefficient
      si.mieG = sp.mieDirectionalG; si.blueSunset = sp.blueSunset ?? 0; si.fogDensity = P.fogDensity.value
      si.cloudCoverage = sky.cloudCoverage.value; si.sunY = sun[1]
      si.ice = Math.max(rawIce, sunDogForceFloor(sunDogFrequency.value)) * sunDogGate
      si.tint = cachedGlowTint
      const so = sunOptics(si, sunOpticsLive.optics)
      if (ecl.fraction > 0) {
        so.corona *= ecl.glareScale
        so.lobe *= ecl.glareScale
        so.halo *= ecl.glareScale
        so.parhelic *= ecl.glareScale
        so.sundogs *= ecl.glareScale
        so.shafts *= ecl.glareScale
      }
      const halo = so.halo * skySunHalo.value, aur = skySunAureole.value
      // The air's corona keeps its width in angle when the sun is drawn smaller (Mars): the
      // look's distances shrink with the sun (tl.sunSize below), so its width scale shrinks too.
      // On Mars with sky.marsRealism the sky's march draws the dust's forward scattering itself (marsSky.ts),
      // so the look's air corona, wide dust lobe and the fans they carry are not drawn a second time: they had
      // flooded the low-sun sky and crossed the noon sun (issue 493). The eye's tight core stays.
      const lookAir = marsDustOwnsAureole(marsSky)
      sky.sunPhysA.value.set(marsSunScale(marsSky, skyMarsSunSize.value) / so.coronaWidth, so.corona * aur * lookAir, so.lobe * aur * lookAir, halo)
      sky.sunPhysB.value.set(so.tint[0], so.tint[1], so.tint[2], so.parhelic * skySunHalo.value)
      sky.sunPhysC.value.set(so.sundogs * skySunHalo.value, so.sundogAngle, 0, 0)
      optics.z = 0
    }
    const confluence = skyAuroraConfluence.value > 0
    sky.curtainClock.value = confluence ? (now * skyAuroraSpeed.value) % 3600 : -1
    if (lookIdx !== lastAuroraLook) {
      lastAuroraLook = lookIdx
      const [aurA, aurB] = AURORA_PALETTES[lookIdx] ?? AURORA_PALETTES[2]
      sky.auroraColorA.value.set(aurA[0], aurA[1], aurA[2])
      sky.auroraColorB.value.set(aurB[0], aurB[1], aurB[2])
    }
    // The quiet treatments (sky/aurora.ts): which one, and how much of it is out now.
    const auroraNight = nightNumber(days)
    const auroraAllowed = Math.round(qualityLevel.value) >= AURORA_MIN_LEVEL
    const aurora = auroraStyleFor(lookIdx, skyAuroraStyle.value, qualityLevel.value, worldSeed.value, auroraNight, auroraResult)
    if (ecl.auroraReveal > 0 && night < 0.5 && Math.round(skyAuroraStyle.value) === 4 && aurora.style === 1 && (lookIdx === 2 || lookIdx === 4)) {
      aurora.style = 2
    }
    sky.aurora.style.value = aurora.style
    // In the ionosphere's shell: with the planet's air on, and where this device's level draws it.
    // Minimal (0) and Low (1) omit all aurora consistently across cold entry and Auto drops (#408).
    const ionoOn = auroraAllowed && planetary && skyIonosphereAurora.value > 0 && P.skyIonoLayers.value >= 1
    // The old curtains have no pole of their own; in the shell their sheets run across its bearing.
    if (!confluence && ionoOn && aurora.style === 0) turnPole(dt)
    let polar = 0
    const starlightOn = skyStarlightNight.value > 0
    if (!auroraAllowed) {
      auroraOut = 0
      auroraLit = 0
      sky.aurora.gate.value = 0
    } else if (confluence) {
      const fireIonoFloor = lookIdx === 0 && auroraFrequency.value > 0
        ? 0.74 * night * (0.75 + 0.25 * Math.min(1, Math.max(0, storminess.value)))
        : 0
      const naturalActivity = skyAuroraActivity.value < 0
        ? Math.max(spaceWeather(now, worldSeed.value, auroraFrequency.value), nocturnal.auroraActivityFloor, fireIonoFloor)
        : skyAuroraActivity.value
      const activity = ecl.auroraReveal > 0
        ? Math.max(naturalActivity, ECLIPSE_AURORA_ACTIVITY * ecl.auroraReveal)
        : naturalActivity
      if (iceOrbit) polar = polarEmission(activity, P.skyAurora.value * airVis, iceOrbit)
      const polarLimit = Math.abs(P.sunTilt.value) / RAD_TO_DEG
      const latitude = polarLimit > 0 ? Math.max(-1, Math.min(1, surfaceObserver.latitude / polarLimit)) : 0
      const gate = auroraConfluence(lookIdx, activity, latitude, sun[1], sky.cloudCoverage.value, ecl.auroraReveal)
      // Airless worlds (airVis === 0, e.g. Moon) have no upper atmosphere for auroral curtains (#808).
      sky.auroraStrength.value = P.skyAurora.value * airVis * nocturnal.auroraBoost
      auroraLit = aurora.drawn ? gate * sky.auroraStrength.value : 0
      sky.aurora.gate.value = aurora.style === 0 ? gate : auroraLit
      const ah = skyAuroraHeight.value
      sky.aurora.height.value = ah
      sky.aurora.invHeight.value = 1 / Math.max(1e-4, ah)
      const ac = sky.curtainClock.value
      sky.aurora.clock.value = ac
      sky.aurora.breathe.value = Math.sin(ac * 0.21) * 0.12 + 0.88
      sky.aurora.seed.value = auroraSeed(worldSeed.value)
      turnPole(dt)
    } else if (aurora.style > 0) {
      const stagedAurora = nocturnalStage.event === 'aurora' && nocturnalStage.auroraActivityFloor > 0
      const out = aurora.drawn && (stagedAurora || auroraTonight(worldSeed.value, auroraNight, auroraFrequency.value)) ? 1 : 0
      // A night's aurora comes and goes over about ten seconds, never between two frames.
      auroraOut += (out - auroraOut) * Math.min(1, dt * 0.1)
      const nightAurora = night * P.skyAurora.value * nocturnal.auroraBoost * (AURORA_STYLE_STRENGTH[aurora.style] ?? 1) * airVis * auroraOut * auroraWeatherFade(starlightOn ? 0 : moon, sky.cloudCoverage.value)
      const eclipseAurora = ecl.auroraReveal > 0 && aurora.drawn && (lookIdx === 2 || lookIdx === 4)
        ? ecl.auroraReveal * P.skyAurora.value * (AURORA_STYLE_STRENGTH[aurora.style] ?? 1) * airVis * auroraWeatherFade(0, sky.cloudCoverage.value) * 0.85
        : 0
      auroraLit = Math.max(nightAurora, eclipseAurora)
      sky.aurora.gate.value = auroraLit
      if (auroraLit > 0 || !Number.isFinite(poleHeading)) {
        const ah = skyAuroraHeight.value
        sky.aurora.height.value = ah
        sky.aurora.invHeight.value = 1 / Math.max(1e-4, ah)
        // Its own clock, kept under an hour so the shader's noise keeps its precision.
        const ac = (sky.aurora.clock.value + dt * skyAuroraSpeed.value) % 3600
        sky.aurora.clock.value = ac
        sky.aurora.breathe.value = Math.sin(ac * 0.21) * 0.12 + 0.88
        sky.aurora.seed.value = auroraSeed(worldSeed.value)
        turnPole(dt)
      }
    } else {
      auroraOut = 0
      curtainSeconds += dt
      sky.aurora.gate.value = Math.max(
        rareSkyEnvelope(curtainSeconds, AURORA_CYCLE_SECONDS, auroraFrequency.value, 91.7, 1.23),
        ecl.auroraReveal * (lookIdx === 2 || lookIdx === 4 ? 0.85 : 0),
      )
      auroraLit = sky.auroraStrength.value * sky.aurora.gate.value
    }
    // The same aurora, the same night and the same strength, placed in the shell.
    if (iceOrbit) {
      sky.aurora.gate.value *= 1 - iceOrbit
      auroraLit *= 1 - iceOrbit
    }
    let ionoDepth = 0
    if (ionoOn) {
      iono.clock = confluence ? sky.aurora.clock.value : (iono.clock + dt * skyAuroraSpeed.value) % 3600
      const pole = sky.aurora.pole.value
      updateIonoState(iono, aurora.style, aurora.drawn ? auroraLit : 0, skyAuroraHeight.value, P.skyIonoLayers.value,
        atmo.shape.radius, skyIonosphereBase.value, skyIonosphereTop.value, pole.x, pole.y, auroraSeed(worldSeed.value), camera.x, camera.z, atmoLive.altitude)
      if (ecl.auroraReveal > 0 && night < 0.5) {
        iono.pole *= 1 - 0.65 * ecl.auroraReveal * (1 - night * 2)
      }
      ionoDepth = ionoInside(atmoLive.altitude, iono)
    }
    if (ionoOn || lastIonoOn) {
      lastIonoOn = ionoOn
      writeIonoUniforms(sky.iono, iono, ionoOn)
    }
    // Meteors require an atmosphere to ablate; airless vacuum worlds show zero shooting stars (#808).
    sky.meteorStrength.value = night * P.skyMeteors.value * (P.skyStars.value > 0 ? 1 : 0) * smoothstep(0.08, 0.25, airVis)
    // A shower is more shooting stars, not brighter ones (#199, #808).
    sky.meteorRate = nocturnal.meteorBoost
    sky.syncShaderFeatures()
    sky.position.copy(game.camera.position)

    // Direct light: the sun until it stops lighting the sky, then either uniform starlight (#659)
    // or the moon opposite/in the sky.
    const starBrightness = skyStarlightBrightness.value, moonlight = moonlightHere(skyMoonlight.value, airVis)
    const vacuumStarlight = moon * (1 - airVis) * P.sunStarlight.value
    const skyFill = celestial ? moon * airVis * sunNightSkyFill.value : 0
    const starlight = vacuumStarlight + skyFill
    skyAccessLight.nightExposure = P.skyExposure.value * autoExposure(cachedNightSky, P.skyAutoExposure.value) * (1 + 5 * (1 - airVis) * P.sunStarlight.value)
    const nightRefExp = starlightOn ? skyAccessLight.nightExposure : 1
    lightDirection.copy(sunDirection).multiplyScalar(moon > 0 ? -1 : 1)
    // The starlight key is sky light, darkened inside caves by their sky access; the sun is not (#715).
    skyAccessLight.keyIsSky = starlightOn && moon > 0 ? 1 : 0
    // How far the light has gone: the open ground's night minimum (#715) and the dim-light rule (#1156)
    // come in with it, before sunset. Tied to the night they came after it, and dusk was the darkest hour.
    skyAccessLight.night = Math.max(dimAmount(sun[1]), ecl.twilightFloor * 0.75)
    skyAccessLight.duskFloor = Math.max(duskGroundFloor(sun[1], airVis), ecl.twilightFloor * airVis)
    const moonUp = starlightOn ? moon * moonShadowShare(moonlight) : 0
    dimLight.exponent = skyAccessLight.night * Math.max(0, lightDimContrast.value) * moonlitDimShare(moonUp)
    dimLight.mute = moonUp * MOONLIT_PAINT_MUTE
    skyAccessLight.moonUp = moonUp
    skyAccessLight.leafKey = moonUp > 0 ? moonlitLeafShare(moonlight) : 1
    if (lookIdx !== dimLook) {
      dimLook = lookIdx
      dimLight.reference = groundReference(lookIdx)
    }
    const fireStormSun = lookIdx === 0 && regime > 0 && sky.volcanicCosmic.value.y > 0.001
      ? 1 - 0.60 * sky.volcanicCosmic.value.y * sky.volcanicVent.value.w
      : 1
    if (moon <= 0) {
      if (!sunlightValid) {
        sanitizeRGB(sunlightColor(sun, sp, cachedSunlight), 1)
        sunlightValid = true
      }
      const k = P.sunIntensity.value * ecl.directScale * fireStormSun
      sunColor.setRGB(cachedSunlight[0] * k, cachedSunlight[1] * k, cachedSunlight[2] * k, THREE.LinearSRGBColorSpace)
      light.position.copy(sunDirection).multiplyScalar(500)
    } else if (starlightOn) {
      // The night's own directional light (starlightNight.ts), cross-lit from sun.azimuth
      // with a gentle nocturnal drift so ridges and cliffs sculpt cleanly on every world (#659, #808).
      starlightKeyDirection(P.sunAzimuth.value, hour, nightKeyDirScratch)
      lightDirection.set(nightKeyDirScratch[0], nightKeyDirScratch[1], nightKeyDirScratch[2])
      starlightKeyColor(moon, starBrightness, nightRefExp, sunNightSkyFill.value, starKeyScratch, moonlight)
      sunColor.setRGB(starKeyScratch[0], starKeyScratch[1], starKeyScratch[2], THREE.LinearSRGBColorSpace)
      light.position.copy(lightDirection).multiplyScalar(500)
    } else {
      const k = moon * P.sunMoonIntensity.value * (celestial ? brightest : 1) * (2 - airVis)
      if (celestial) {
        lightDirection.set(NIGHT_SKY_DIR_X, NIGHT_SKY_DIR_Y, NIGHT_SKY_DIR_Z)
        if (moonDirection) {
          // A faint body on the horizon should barely steer the atmospheric sky light.
          lightDirection.multiplyScalar(skyFill)
          lightDirection.x += k * moonDirection[0]
          lightDirection.y += k * moonDirection[1]
          lightDirection.z += k * moonDirection[2]
          if (lightDirection.lengthSq() > 0) lightDirection.normalize()
          else lightDirection.set(moonDirection[0], moonDirection[1], moonDirection[2])
        }
      }
      const parent = celestial && moonDirection ? (1 - airVis) * k : 0
      sunColor.setRGB(MOON_TINT[0] * k + 0.36 * parent + 0.52 * starlight,
        MOON_TINT[1] * k + 0.15 * parent + 0.68 * starlight,
        MOON_TINT[2] * k + starlight, THREE.LinearSRGBColorSpace)
      light.position.copy(lightDirection).multiplyScalar(500)
    }
    shadowLight.copy(light.position).normalize()
    light.color.copy(sunColor)
    light.intensity = 1
    light.target.position.set(0, 0, 0)

    // Day and night on the round planet: the light each sun height has, for places far round it.
    terminatorLive.on = terminator ? 1 : 0
    if (!terminator) { terminatorLive.lightSpread = 1; terminatorLive.duskLift = 0 }
    let termBx = 1, termBz = 0
    if (terminator) {
      const tl = terminatorLive
      // Issue 640: the light's falloff spread N times wider near the ground,
      // eased back to the drawn sphere's own by the top of the air (sky.terminatorScale).
      const spreadN = terminatorSpread(skyTerminatorScale.value, skyTerminatorScaleFrom.value, atmoLive.altitude, atmo.shape.height)
      tl.lightSpread = 1 / spreadN
      tl.duskLift = duskLiftAtSun(skyDuskSkyLift.value, sun[1])
      tl.camX = camera.x; tl.camZ = camera.z; tl.invR = curveFactor() / spreadN
      tl.softness = skyTerminatorSoftness.value * (1 + 1.5 * iceOrbit)
      tl.sun[0] = sun[0]; tl.sun[1] = sun[1]; tl.sun[2] = sun[2]
      tl.camLight[0] = sunColor.r; tl.camLight[1] = sunColor.g; tl.camLight[2] = sunColor.b
      const bearing = Math.sqrt(sun[0] * sun[0] + sun[2] * sun[2])
      if (bearing > 1e-6) { const invB = 1 / bearing; termBx = sun[0] * invB; termBz = sun[2] * invB }
      const k = P.sunIntensity.value * ecl.directScale * fireStormSun, warmth = skyTerminatorWarmth.value - 1
      if (!sunKeysValid || k !== lastTermK || warmth !== lastTermWarmth || termBx !== lastTermBx || termBz !== lastTermBz) {
        sunKeysValid = true; lastTermK = k; lastTermWarmth = warmth; lastTermBx = termBx; lastTermBz = termBz
        for (let i = 0; i < LIGHT_KEYS; i++) {
          const y = keyHeight(i), c = KEY_COS[i]
          keySun[0] = termBx * c; keySun[1] = y; keySun[2] = termBz * c
          sanitizeRGB(sunlightColor(keySun, sp, keyRgb), 1)
          // sky.terminatorWarmth: above 1 the belt leans further to the planet's sunset colour, below 1 toward grey.
          const lean = warmth * lowSunGrade(y), L = luminance(keyRgb)
          const absLean = Math.min(1, Math.abs(lean))
          for (let j = 0; j < 3; j++) {
            const toward = lean > 0 ? cachedGlowTint[j] * L : L
            tl.sunKeys[i * 3 + j] = (keyRgb[j] + (toward - keyRgb[j]) * absLean) * k
          }
        }
      }
      // A full night's light, by the same sums as the night branch above with the moon fully out.
      // The moon is an eighth of the sun here, so that a night on the ground can be driven by an
      // eye that has adapted to it. An eye in daylight has not: seen from the day side, the night
      // side takes a quarter of that. In the camera's own night it is the night's light in full.
      const nightScale = skyTerminatorNight.value * (0.25 + 0.75 * smoothstep(0.1, -0.2, sun[1]))
      if (starlightOn) {
        starlightKeyDirection(P.sunAzimuth.value, hour, nightKeyDirScratch)
        nightDirScratch.set(nightKeyDirScratch[0], nightKeyDirScratch[1], nightKeyDirScratch[2])
        starlightKeyColor(1, starBrightness, nightRefExp, sunNightSkyFill.value, starKeyScratch, moonlight)
        nightColorScratch.setRGB(starKeyScratch[0], starKeyScratch[1], starKeyScratch[2], THREE.LinearSRGBColorSpace)
      } else {
        const fullFill = celestial ? airVis * sunNightSkyFill.value : 0
        const fullStar = (1 - airVis) * P.sunStarlight.value + fullFill
        const nk = P.sunMoonIntensity.value * (celestial ? brightest : 1) * (2 - airVis)
        nightDirScratch.copy(sunDirection).multiplyScalar(-1)
        if (celestial) {
          nightDirScratch.set(NIGHT_SKY_DIR_X, NIGHT_SKY_DIR_Y, NIGHT_SKY_DIR_Z)
          if (moonDirection) {
            nightDirScratch.multiplyScalar(fullFill)
            nightDirScratch.x += nk * moonDirection[0]; nightDirScratch.y += nk * moonDirection[1]; nightDirScratch.z += nk * moonDirection[2]
            if (nightDirScratch.lengthSq() > 0) nightDirScratch.normalize()
            else nightDirScratch.set(moonDirection[0], moonDirection[1], moonDirection[2])
          }
        }
        const fullParent = celestial && moonDirection ? (1 - airVis) * nk : 0
        nightColorScratch.setRGB(MOON_TINT[0] * nk + 0.36 * fullParent + 0.52 * fullStar, MOON_TINT[1] * nk + 0.15 * fullParent + 0.68 * fullStar, MOON_TINT[2] * nk + fullStar, THREE.LinearSRGBColorSpace)
      }
      tl.night[0] = nightDirScratch.x; tl.night[1] = nightDirScratch.y; tl.night[2] = nightDirScratch.z
      tl.nightLight[0] = nightColorScratch.r * nightScale; tl.nightLight[1] = nightColorScratch.g * nightScale; tl.nightLight[2] = nightColorScratch.b * nightScale
      tl.sunClearance = limbClearance(sun[1], atmoLive.altitude, atmo.shape.radius)
      // By day the ground under the camera fills the view and sets the level; over a night side the lit ground further round does.
      tl.gradeHeight = sun[1] + (brightestSunHeight(sun[1], atmoLive.altitude, atmo.shape.radius) - sun[1]) * (1 - atmoLive.air) * (1 - 0.8 * smoothstep(-0.1, 0.3, sun[1])) * 0.6
      // The sky's own colour keeps the sun's grade while the upper-air hold draws a daylit sky (issue 649).
      const hold = atmo.daylight
      tl.skyGradeHeight = skyGradeHeight(sun[1], tl.gradeHeight, hold?.strength ?? 0, skyUpperDaylightSunrise.value, hold?.to ?? 0.8, atmoLive.altitude, atmo.shape.height)
      // The stars turn at the planet's single constant rotational velocity (`visualClock.hour`) around
      // its celestial pole (`sunTilt`) without spatial driving longitude/latitude whip (#1335, superseding #1327).
      const starHour = visualClock.hour
      const starLatDeg = P.sunTilt.value, azimuth = P.sunAzimuth.value
      if (starHour !== lastStarHour || starLatDeg !== lastStarLatDeg || azimuth !== lastStarAz) {
        lastStarHour = starHour; lastStarLatDeg = starLatDeg; lastStarAz = azimuth
        planetStarFrame(starHour, starLatDeg, azimuth, tl.starFrame)
      }
      // Two directions square to the sun's, for the pattern of its rays.
      // Up x sun, or east x sun with the sun overhead.
      const level = Math.abs(sun[1]) < 0.98
      const rx = level ? sun[2] : 0, ry = level ? 0 : -sun[2], rz = level ? -sun[0] : sun[1]
      const rl = 1 / Math.max(Math.sqrt(rx * rx + ry * ry + rz * rz), 1e-9)
      tl.sunRight[0] = rx * rl; tl.sunRight[1] = ry * rl; tl.sunRight[2] = rz * rl
      tl.sunUp[0] = sun[1] * tl.sunRight[2] - sun[2] * tl.sunRight[1]
      tl.sunUp[1] = sun[2] * tl.sunRight[0] - sun[0] * tl.sunRight[2]
      tl.sunUp[2] = sun[0] * tl.sunRight[1] - sun[1] * tl.sunRight[0]
    } else if (ecl.coronaStrength > 0) {
      const tl = terminatorLive
      const level = Math.abs(sun[1]) < 0.98
      const rx = level ? sun[2] : 0, ry = level ? 0 : -sun[2], rz = level ? -sun[0] : sun[1]
      const rl = 1 / Math.max(Math.sqrt(rx * rx + ry * ry + rz * rz), 1e-9)
      tl.sunRight[0] = rx * rl; tl.sunRight[1] = ry * rl; tl.sunRight[2] = rz * rl
      tl.sunUp[0] = sun[1] * tl.sunRight[2] - sun[2] * tl.sunRight[1]
      tl.sunUp[1] = sun[2] * tl.sunRight[0] - sun[0] * tl.sunRight[2]
      tl.sunUp[2] = sun[0] * tl.sunRight[1] - sun[1] * tl.sunRight[0]
    }

    // Ambient and fog from the sky's own colours.
    // Keep the flat sky as the light meter. Rift borrows the drawn sky's hue after metering.
    const lightRadiance = lookIdx === 1 ? desertLightRadiance : skyRadiance
    if (!sunSpSame || lightRadiance !== cachedLightRadiance) {
      cachedLightRadiance = lightRadiance
      horizonColors(sun, sp, hcCached, lightRadiance)
      for (let i = 0; i < 3; i++) {
        hcZenithSan[i] = hcCached.zenith[i]
        hcMeanSan[i] = hcCached.mean[i]
        hcTowardSan[i] = hcCached.toward[i]
        hcFogToward[i] = hcCached.toward[i]
        hcFogAway[i] = hcCached.away[i]
        hcFogSide[i] = hcCached.side[i]
      }
      sanitizeRGB(hcZenithSan, 50)
      sanitizeRGB(hcMeanSan, 50)
      sanitizeRGB(hcTowardSan, 50)
      capRGB(sanitizeRGB(hcFogToward, 1e3), FOG_MAX)
      capRGB(sanitizeRGB(hcFogAway, 1e3), FOG_MAX)
      capRGB(sanitizeRGB(hcFogSide, 1e3), FOG_MAX)
      const hl = Math.sqrt(sun[0] * sun[0] + sun[2] * sun[2])
      if (hl > 1e-6) { const invHl = 1 / hl; cachedSunXzX = sun[0] * invHl; cachedSunXzZ = sun[2] * invHl }
    }
    const amb = Math.PI * P.sunAmbient.value
    let z = hcZenithSan
    let m = hcMeanSan
    let towardSan = hcTowardSan
    let sideRaw = hcCached.side
    if (ecl.fraction > 0) {
      const ss = ecl.skyScale, ez = ecl.zenithDeepen, eh = eclipseHorizonScratch
      for (let i = 0; i < 3; i++) {
        eclZenithScratch[i] = hcZenithSan[i] * ss * (1 + (ECLIPSE_ZENITH_TINT[i] - 1) * ez)
        eclMeanScratch[i] = hcMeanSan[i] * ss + eh[i]
        eclTowardScratch[i] = hcTowardSan[i] * ss + eh[i]
        eclSideScratch[i] = hcCached.side[i] * ss + eh[i]
      }
      z = eclZenithScratch
      m = eclMeanScratch
      towardSan = eclTowardScratch
      sideRaw = eclSideScratch
    }
    // Low sun fill: the sky light takes some of the horizon's glow (see LOW_SUN_FILL).
    const low = lowSunGrade(sun[1])
    const fireFillScale = lookIdx === 0 && regime > 0 && sky.volcanicVent.value.w > 0
      ? 1 + (fireLowSunFillScale(lookIdx, sun[1]) - 1) * sky.volcanicCosmic.value.x * sky.volcanicVent.value.w
      : 1
    const fill = low * LOW_SUN_FILL * amb * fireFillScale
    // Eye adaptation from the sky we just evaluated: no render target readback needed.
    // Uses the side horizon, not the mean, so the glow around a setting sun does not
    // darken the whole scene.
    // At a low sun the (graded, bounded) glow toward it gets a small share too: adapting only
    // to the dark sky overhead turned the sunward horizon into a white wall.
    const glowShare = low * SUNWARD_ADAPT
    for (let i = 0; i < 3; i++) avgSky[i] = (1 - glowShare) * (0.5 * z[i] + 0.5 * sideRaw[i]) + glowShare * towardSan[i]
    if (terminator) {
      // Above the air the eye meters the brightest ground in view: over a night side with the day
      // side below the edge of the planet, the exposure is the day's. On the ground it is unchanged.
      const meter = terminatorLive.gradeHeight
      if (meter - sun[1] > 1e-3) {
        const c = Math.sqrt(Math.max(0, 1 - meter * meter))
        keySun[0] = termBx * c; keySun[1] = meter; keySun[2] = termBz * c
        horizonColors(keySun, sp, hcKey, lightRadiance)
        const share = lowSunGrade(meter) * SUNWARD_ADAPT, kt = sanitizeRGB(hcKey.toward, 50), kz = sanitizeRGB(hcKey.zenith, 50)
        if (ecl.fraction > 0) {
          const ss = ecl.skyScale, ez = ecl.zenithDeepen, eh = eclipseHorizonScratch
          for (let i = 0; i < 3; i++) {
            const kzE = kz[i] * ss * (1 + (ECLIPSE_ZENITH_TINT[i] - 1) * ez)
            const ksE = hcKey.side[i] * ss + eh[i]
            const ktE = kt[i] * ss + eh[i]
            avgSky[i] = (1 - share) * (0.5 * kzE + 0.5 * ksE) + share * ktE
          }
        } else {
          for (let i = 0; i < 3; i++) avgSky[i] = (1 - share) * (0.5 * kz[i] + 0.5 * hcKey.side[i]) + share * kt[i]
        }
      }
    }
    // With no atmospheric glow to meter, eyes adapt as the sun falls below the horizon.
    const target = Math.log(autoExposure(luminance(avgSky), P.skyAutoExposure.value) * (1 + 5 * vacuumStarlight))
    adapted = Number.isNaN(adapted) ? target : adapted + (target - adapted) * Math.min(1, dt * 2)
    const expAdapted = Math.exp(adapted)
    const liveExposure = P.skyExposure.value * expAdapted
    game.renderer.toneMappingExposure = liveExposure
    sky.starExposure.value = liveExposure
    const highIce = Math.min(0.68, clouds.coverage * clouds.density * 8)
    iceLight.value.set(iceOrbit, liveExposure, polar, highIce)
    icePulse.value = hearthPulse(now, iceOrbit)
    if (iceOrbit) {
      // Keep one broad system over the western basin and a smaller counterrotating one east.
      const driftX = 0.355 + 0.15 * (worldSeed.value % 101) / 101
      const driftZ = -0.025 + 0.15 * (worldSeed.value % 61) / 61
      iceWeather.value.set(1 / _terrain.size, (now % 600) * Math.PI / 300, driftX, driftZ)
    }
    // The blue forward peak belongs around the sun. For diffuse light use the sky's
    // broad scattering albedo, with the Mie correction divided out. Approximate the
    // longer path at low sun by easing from one scattering to two (marsSky.ts).
    const cloudZenith = z
    if (marsSky && planetary && night < 1 && airVis > 0) {
      for (let i = 0; i < 3; i++) {
        const albedo = atmo.dust.broad[i] / atmo.dust.ext[i]
        dustTint[i] = albedo * (1 + low * (albedo - 1))
      }
      z = dustFill(z, dustTint, 1 - night, dustZenith)
      m = dustFill(m, dustTint, 1 - night, dustHorizon)
    }
    // Under an aurora the sky's light takes a trace of its colour, so snow and water do too.
    // Inside the aurora's shell its light is all round the vehicle, so the trace is stronger.
    const auroraSkylight = auroraLit * AURORA_SKYLIGHT, ga = sky.auroraColorA.value
    const glow = auroraSkylight * (1 + IONO_INSIDE_SKYLIGHT * ionoDepth)
    const fireClearBoost = lookIdx === 0 && regime > 0 && sky.volcanicVent.value.w > 0
      ? 1 + (fireClearFillBoost(lookIdx, sun[1]) - 1) * sky.volcanicCosmic.value.x * sky.volcanicVent.value.w
      : 1
    const fireStormFill = lookIdx === 0 && regime > 0 && sky.volcanicCosmic.value.y > 0.001
      ? 1 - 0.20 * sky.volcanicCosmic.value.y * sky.volcanicVent.value.w
      : 1
    const fireHemiScale = fireClearBoost * fireStormFill
    if (starlightOn) {
      // Calibrate the night key to liveExposure during twilight/night so a bright
      // pre-dawn or post-dusk horizon pulling exposure down never crushes 3D terrain relief (#696).
      if (moon > 0) {
        starlightKeyColor(moon, starBrightness, Math.max(liveExposure, 0.25), sunNightSkyFill.value, starKeyScratch, moonlight)
        sunColor.setRGB(starKeyScratch[0], starKeyScratch[1], starKeyScratch[2], THREE.LinearSRGBColorSpace)
        light.color.copy(sunColor)
        if (terminator) {
          terminatorLive.camLight[0] = sunColor.r
          terminatorLive.camLight[1] = sunColor.g
          terminatorLive.camLight[2] = sunColor.b
        }
      }
      // Uniform twilight-to-starlight hemisphere fill (#659): catches the ground before the
      // -2.6 deg directional handover and eases smoothly into steady starry night.
      const directY = moon <= 0 ? Math.max(0, sunDirection.y) : NIGHT_SKY_DIR_Y
      directScratch[0] = sunColor.r; directScratch[1] = sunColor.g; directScratch[2] = sunColor.b
      // The sky's own light at night follows the night level too (#715); by day nightLevelNow is 1.
      // On Fire, keep shaded ground readable (~50% of pre-#1695 shade by day) and ease storm fill cleanly (#1695).
      const shade = moonlitShade(moonlight, night)
      const hemiScale = nightLevelNow * shade * fireHemiScale
      const groundScale = nightLevelNow * shade * fireStormFill
      natHemiScratch[0] = (z[0] * amb + m[0] * fill) * hemiScale
      natHemiScratch[1] = (z[1] * amb + m[1] * fill) * hemiScale
      natHemiScratch[2] = (z[2] * amb + m[2] * fill) * hemiScale
      // Shade's sky light keeps only part of the sky's colour by day (sky.fillSaturation, #762);
      // ease back to full saturation into night so nocturnal indigo fill stays rich (#808).
      const rawFillSat = skyFillSaturation.value
      const fillSat = rawFillSat + (1 - rawFillSat) * Math.max(night, ecl.zenithDeepen)
      if (fillSat < 1) {
        const lum = luminance(natHemiScratch), keep = Math.max(0, fillSat), lean = 1 - keep
        natHemiScratch[0] = lum * (1 + 0.04 * lean) + (natHemiScratch[0] - lum) * keep
        natHemiScratch[1] = lum + (natHemiScratch[1] - lum) * keep
        natHemiScratch[2] = lum * (1 - 0.06 * lean) + (natHemiScratch[2] - lum) * keep
      }
      const naturalExposed = liveExposure * (luminance(directScratch) * directY + luminance(natHemiScratch))
      starlightAmbientFill(sun[1], airVis, starBrightness, liveExposure, naturalExposed, sunNightSkyFill.value, starAmbScratch, moonlight)
      hemi.color.setRGB(
        natHemiScratch[0] + starAmbScratch[0] + ga.x * glow,
        natHemiScratch[1] + starAmbScratch[1] + ga.y * glow,
        natHemiScratch[2] + starAmbScratch[2] + ga.z * glow,
        THREE.LinearSRGBColorSpace,
      )
      const gt = starlightGroundTint(lookIdx)
      skyGround.setRGB(
        m[0] * amb * 0.5 * groundScale + starAmbScratch[0] * STARLIGHT_GROUND_SHARE * gt[0],
        m[1] * amb * 0.5 * groundScale + starAmbScratch[1] * STARLIGHT_GROUND_SHARE * gt[1],
        m[2] * amb * 0.5 * groundScale + starAmbScratch[2] * STARLIGHT_GROUND_SHARE * gt[2],
        THREE.LinearSRGBColorSpace,
      )
    } else {
      const moonAmb = nightAmbient(starlight, moon, P.sunMoonIntensity.value, celestial ? brightest : 1)
      hemi.color.setRGB(
        (z[0] * amb + m[0] * fill) * fireHemiScale + MOON_TINT[0] * moonAmb + ga.x * glow,
        (z[1] * amb + m[1] * fill) * fireHemiScale + MOON_TINT[1] * moonAmb + ga.y * glow,
        (z[2] * amb + m[2] * fill) * fireHemiScale + MOON_TINT[2] * moonAmb + ga.z * glow,
        THREE.LinearSRGBColorSpace,
      )
      skyGround.setRGB(m[0] * amb * 0.5 * fireStormFill, m[1] * amb * 0.5 * fireStormFill, m[2] * amb * 0.5 * fireStormFill, THREE.LinearSRGBColorSpace)
      skyGround.r += skyFill * MOON_TINT[0] * 0.25
      skyGround.g += skyFill * MOON_TINT[1] * 0.25
      skyGround.b += skyFill * MOON_TINT[2] * 0.25
    }
    // Without air nothing lights a shadow: a floor of starlight, regolith bounce and the light
    // of a body in the sky keeps it very dark but never black (#510, light.airlessFloor).
    // Under uniform starlight night (#808), hand off smoothly before twilight so Moon is never double-filled.
    if (ecl.twilightFloor > 0) {
      const curHemiLum = 0.2126 * hemi.color.r + 0.7152 * hemi.color.g + 0.0722 * hemi.color.b
      const curDirectY = moon <= 0 ? Math.max(0, sunDirection.y) : NIGHT_SKY_DIR_Y
      const curDirectLum = 0.2126 * sunColor.r + 0.7152 * sunColor.g + 0.0722 * sunColor.b
      const curExposed = liveExposure * (curDirectLum * curDirectY + curHemiLum)
      eclipseTwilightAmbientFill(ecl.twilightFloor, liveExposure, curExposed, sunNightSkyFill.value, eclipseAmbScratch)
      hemi.color.r += eclipseAmbScratch[0]
      hemi.color.g += eclipseAmbScratch[1]
      hemi.color.b += eclipseAmbScratch[2]
      const gt = starlightGroundTint(lookIdx)
      skyGround.r += eclipseAmbScratch[0] * 0.35 * gt[0]
      skyGround.g += eclipseAmbScratch[1] * 0.35 * gt[1]
      skyGround.b += eclipseAmbScratch[2] * 0.35 * gt[2]
    }
    const airlessNightFade = starlightOn ? Math.max(moon, smoothstep(0.15, -0.045, sun[1])) : moon
    addAirlessFloor(hemi.color, skyGround, airVis, sun[1], sunColor, airlessNightFade, starlightOn ? 0 : (celestial ? brightest : 0))
    // Warm bounce off the ground and the sky reflection strength (src/world/lightRig.ts);
    // both at their defaults leave this exactly as before. Damp night bounce under starlight
    // so bright snow/ice does not overpower the deep indigo sky fill from below (#808).
    applyBounce(hemi.groundColor, skyGround, sunColor, moon <= 0 ? sunDirection.y : lightDirection.y * (starlightOn ? STARLIGHT_GROUND_SHARE : 1))
    const twilightBoost = lightTwilightReadability.value
    const marsGroundReflect = marsRealismActive(Number(terrainLookParam?.value ?? 0), terrainMarsRealism.value) && sunDirection.y > 0.02
      ? 0.85 * Math.min(1, sunDirection.y * 4.5)
      : 0
    const bounceGain = twilightBoost > 0
      ? IBL_GROUND_BOUNCE_GAIN * twilightBoost * (1 + marsGroundReflect * 0.45)
      : (marsGroundReflect > 0 ? IBL_GROUND_BOUNCE_GAIN * marsGroundReflect : 0)
    // Fire's black glass mirrors its own dark ground by day, not the violet fill (#1813).
    const fireMirror = mirroredGround(mirrorGround, hemi.groundColor, sunColor, moon <= 0 ? sunDirection.y : 0, hemi.color, lookIdx, night)
    reflections.setGroundBounce(mirrorGround, fireMirror > 0 ? Math.max(bounceGain, IBL_GROUND_BOUNCE_GAIN * fireMirror) : bounceGain, Math.max(marsGroundReflect, fireMirror), fireMirror > 0 && planetary ? atmoLive.limb : 0)
    updateShowroomLightUniforms(lightDirection, sunColor, hemi.color, Math.max(low, night), 1)
    // Written only when the slider moves, so the underwater look can still set its own.
    if (lightSkyReflection.value !== reflectionSet) { reflectionSet = lightSkyReflection.value; scene.environmentIntensity = reflectionSet }
    hemi.intensity = 1
    if (regime) {
      // The volcanic sky's cloud and ash take the lights the land takes, once those are final for the frame.
      volcanicLight({ key: sky.volcanicKey.value, fill: sky.volcanicFill.value, bounce: sky.volcanicBounce.value },
        light.color, hemi.color, hemi.groundColor, liveExposure,
        volcanicSkyLight.value, volcanicSkyGlow.value * fireDeck.glow, volcanicSkyDensity.value * fireDeck.density, Math.round(P.skyVolcanicInspect.value))
      sky.volcanicKeyDir.value.copy(lightDirection)
      // The ring is lit in space, so only the eye's adaptation changes how bright it reads.
      sky.volcanicLook.value.x = Math.max(0, volcanicRingBrightness.value) * Math.min(2, Math.max(0.2, liveExposure / GLOW_REFERENCE_EXPOSURE))
      // Compensate Fire's daytime galactic nebula band for daylight exposure so it shimmers subtly in clear cosmic sky and hides in storms (#1695).
      if (lookIdx === 0 && skyOrbitalStars.value > 0) {
        const fireNebulaDay = Math.min(4.2, FIRE_COSMIC_VAULT.bandDay / Math.max(0.22, liveExposure)) * sky.volcanicCosmic.value.w * sky.volcanicVent.value.w
        sky.milkyWay.value = Math.max(sky.milkyWay.value, skyMilkyWay.value * fireNebulaDay)
      }
    }
    horizonColor.setRGB(m[0], m[1], m[2], THREE.LinearSRGBColorSpace)
    if (terminator) {
      // The sky light's luminance at three sun heights, by the sums above. Cached while sky
      // parameters, sun bearing, and ambient sliders are unchanged; otherwise updated one a frame.
      const tl = terminatorLive
      const starP = P.sunStarlight.value, moonP = P.sunMoonIntensity.value, fillP = sunNightSkyFill.value
      const expP = P.skyExposure.value, autoExpP = P.skyAutoExposure.value
      const fireFillActive = lookIdx === 0 && regime > 0
      const ambKeyDirty = !ambientKeysReady || !spSame || termBx !== lastAmbBx || termBz !== lastAmbBz
        || amb !== lastAmbVal || starP !== lastAmbStar || moonP !== lastAmbMoon || fillP !== lastAmbFill
        || brightest !== lastAmbBright || airVis !== lastAmbAir || celestial !== lastAmbCel
        || starlightOn !== lastAmbStarlight || starBrightness !== lastAmbStarBright || moonlight !== lastAmbMoonlight
        || expP !== lastAmbExp || autoExpP !== lastAmbAutoExp || fireFillActive !== lastAmbFireFill || airlessFloorChanged()
      // Every key is owed the change, one a frame: a sky that changed for a single frame left two of them at its old light,
      // and far hills glowed through the night or not by the frame they were loaded in (#1844).
      if (ambKeyDirty) ambientKeysOwed = AMBIENT_HEIGHTS.length
      if (ambientKeysOwed > 0) {
        lastAmbBx = termBx; lastAmbBz = termBz; lastAmbVal = amb; lastAmbStar = starP
        lastAmbMoon = moonP; lastAmbFill = fillP; lastAmbBright = brightest; lastAmbAir = airVis; lastAmbCel = celestial
        lastAmbStarlight = starlightOn; lastAmbStarBright = starBrightness; lastAmbMoonlight = moonlight; lastAmbExp = expP; lastAmbAutoExp = autoExpP
        lastAmbFireFill = fireFillActive
        for (let n = ambientKeysReady ? 1 : AMBIENT_HEIGHTS.length; n > 0; n--) {
          ambientKeysOwed--
          const i = ambientKeyTurn++ % AMBIENT_HEIGHTS.length
          const y = AMBIENT_HEIGHTS[i], c = AMBIENT_COS[i]
          keySun[0] = termBx * c; keySun[1] = y; keySun[2] = termBz * c
          horizonColors(keySun, sp, hcKey)
          const kz = sanitizeRGB(hcKey.zenith, 50), km = sanitizeRGB(hcKey.mean, 50)
          const keyFireFill = fireFillActive ? 1 + (fireLowSunFillScale(lookIdx, y) - 1) * airVis : 1
          const keyMoon = moonAmount(y), keyLow = lowSunGrade(y), keyFill = keyLow * LOW_SUN_FILL * amb * keyFireFill
          if (starlightOn) {
            const kt = sanitizeRGB(hcKey.toward, 50), kShare = keyLow * SUNWARD_ADAPT
            for (let j = 0; j < 3; j++) keyAvgScratch[j] = (1 - kShare) * (0.5 * kz[j] + 0.5 * hcKey.side[j]) + kShare * kt[j]
            const keyVac = keyMoon * (1 - airVis) * starP
            const keyExp = expP * autoExposure(luminance(keyAvgScratch), autoExpP) * (1 + 5 * keyVac)
            if (keyMoon <= 0) {
              sanitizeRGB(sunlightColor(keySun, sp, keyDirectScratch), 1)
              const sk = P.sunIntensity.value
              keyDirectScratch[0] *= sk; keyDirectScratch[1] *= sk; keyDirectScratch[2] *= sk
            } else {
              starlightKeyColor(keyMoon, starBrightness, nightRefExp, fillP, keyDirectScratch, moonlight)
            }
            const kDirY = keyMoon <= 0 ? Math.max(0, y) : NIGHT_SKY_DIR_Y
            // The night level and the moonlit shade, as the camera's own sky takes them above: without them hills in the
            // same deep night as the player stood in four times their sky light, and far snow glowed (#1844).
            const keyNight = nightAmount(y), keyLevel = (1 + (starBrightness - 1) * keyNight) * moonlitShade(moonlight, keyNight)
            for (let j = 0; j < 3; j++) keyRgb[j] = (kz[j] * amb + km[j] * keyFill) * keyLevel
            const kNatExp = keyExp * (luminance(keyDirectScratch) * kDirY + luminance(keyRgb))
            starlightAmbientFill(y, airVis, starBrightness, keyExp, kNatExp, fillP, starAmbScratch, moonlight)
            for (let j = 0; j < 3; j++) keyRgb[j] += starAmbScratch[j]
            cachedAmbientRaw[i] = luminance(keyRgb) + airlessFloorKey(airVis, y, P.sunIntensity.value * sunE(y) / sunE(1), keyMoon, 0)
          } else {
            const keyStar = keyMoon * (1 - airVis) * starP + (celestial ? keyMoon * airVis * fillP : 0)
            const keyAmb = nightAmbient(keyStar, keyMoon, moonP, celestial ? brightest : 1)
            for (let j = 0; j < 3; j++) keyRgb[j] = kz[j] * amb + km[j] * keyFill + MOON_TINT[j] * keyAmb
            cachedAmbientRaw[i] = luminance(keyRgb) + airlessFloorKey(airVis, y, P.sunIntensity.value * sunE(y) / sunE(1), keyMoon, celestial ? brightest : 0)
          }
        }
        ambientKeysReady = true
      }
      tl.ambientKeys[0] = cachedAmbientRaw[0] * skyTerminatorNight.value * (0.25 + 0.75 * smoothstep(0.1, -0.2, sun[1]))
      for (let i = 1; i < AMBIENT_HEIGHTS.length; i++) tl.ambientKeys[i] = cachedAmbientRaw[i]
      keyRgb[0] = hemi.color.r; keyRgb[1] = hemi.color.g; keyRgb[2] = hemi.color.b
      tl.camAmbient = luminance(keyRgb)
      if (lookIdx === 0 && regime > 0 && sky.volcanicVent.value.w > 0) {
        // Keep terminator ambientKeys in lockstep with Fire clear fill boost and storm dimming so ambientScale stays ~1 (#1695).
        const vaultAmt = sky.volcanicCosmic.value.x * sky.volcanicVent.value.w
        for (let i = 1; i < AMBIENT_HEIGHTS.length; i++) {
          const keyBoost = 1 + (fireClearFillBoost(lookIdx, AMBIENT_HEIGHTS[i]) - 1) * vaultAmt
          tl.ambientKeys[i] = Math.max(tl.ambientKeys[0], tl.ambientKeys[i] * keyBoost * fireStormFill)
        }
      }
      if (ecl.fraction > 0) {
        const floor = Math.max(tl.ambientKeys[0], tl.camAmbient * 0.65)
        for (let i = 1; i < AMBIENT_HEIGHTS.length; i++) {
          tl.ambientKeys[i] = Math.max(floor, tl.ambientKeys[0] + (tl.ambientKeys[i] - tl.ambientKeys[0]) * ecl.skyScale)
        }
      }
      // At twilight the three-key curve already mixes in daylight where the camera's
      // actual sky is still dark (#1457). Dividing that estimate by the measured fill
      // amplified even a ridge with its sun below the cutoff. Meter both ends on the
      // same curve, keeping the night key and the camera's own light unchanged.
      if (tl.skyGradeHeight < 0 && sun[1] > AMBIENT_HEIGHTS[0]) {
        const here = ambientAt(sun[1], tl.ambientKeys, tl.softness)
        if (here > tl.camAmbient) {
          // Only the excess above night is daylight. The exposure meter can see
          // the bright limb before the local sky does, especially over Glacial.
          const floor = tl.ambientKeys[0]
          const excess = Math.min(1, (here - tl.camAmbient) / Math.max(here - floor, 1e-6))
          // Below the curve's twilight onset, fade back to the original keys.
          // At full night the camera can be darker than the night key itself.
          const twilight = smoothstep(AMBIENT_HEIGHTS[0], -0.2, sun[1])
          const reduction = twilight * smoothstep(0, SUN_SET_HEIGHT, tl.skyGradeHeight) * excess
          for (let i = 1; i < AMBIENT_HEIGHTS.length; i++) {
            tl.ambientKeys[i] -= Math.max(0, tl.ambientKeys[i] - floor) * reduction
          }
        }
      }
      // Far land still at dusk does not blaze over moonlit land, nor does the shaded side of a peak the sun still reaches (#1844).
      if (moonUp > 0) {
        const here = luminance(directScratch) * NIGHT_SKY_DIR_Y + tl.camAmbient, share = moonUp * night * airVis
        for (let i = 1; i < AMBIENT_HEIGHTS.length; i++) tl.ambientKeys[i] = duskLandKey(tl.ambientKeys[i], tl.ambientKeys[0], here, share)
      }
    } else ambientKeysReady = false
    // What the cloud strata light themselves with (src/fx/post/cloudStrata.ts).
    cloudSky.params = sp
    cloudSky.intensity = P.sunIntensity.value * ecl.directScale
    syncCloudShadow()
    for (let i = 0; i < 3; i++) { cloudSky.zenith[i] = cloudZenith[i]; cloudSky.toward[i] = towardSan[i] }
    // What lights the land at night lights the cloud tops too (issue 434): the hemisphere light's own
    // colour and half its ground bounce, as radiance, by the night's share. Nothing by day.
    const cloudNight = Math.max(night, ecl.twilightFloor * 0.85)
    const fillNight = cloudSky.nightFill ?? (cloudSky.nightFill = [0, 0, 0])
    fillNight[0] = cloudNight * (hemi.color.r + 0.5 * hemi.groundColor.r) * (1 / Math.PI)
    fillNight[1] = cloudNight * (hemi.color.g + 0.5 * hemi.groundColor.g) * (1 / Math.PI)
    fillNight[2] = cloudNight * (hemi.color.b + 0.5 * hemi.groundColor.b) * (1 / Math.PI)
    // The flat layer takes the same fill plus gentle indirect starlight (#614), by the share of the sky's light a night cloud takes (cloudLook.ts).
    const flatShare = FLAT_CLOUD_FILL * nightAmbientShare(nightClouds.value)
    cloudStarlightFill(night, nightClouds.value * postCloudStarlight.value * airVis, 0, cachedStarFlat)
    ;(sky.cloudNightFill.value as THREE.Vector3).set(
      fillNight[0] * flatShare + cachedStarFlat[0] * FLAT_CLOUD_FILL,
      fillNight[1] * flatShare + cachedStarFlat[1] * FLAT_CLOUD_FILL,
      fillNight[2] * flatShare + cachedStarFlat[2] * FLAT_CLOUD_FILL,
    )
    // Sync biome-accented cloud palette onto the dome's flat cloud layer and Martian wisps (#677).
    cloudPalette(strataFor(lookIdx, air), night, cachedCloudPalette, cloudSky.glacialDaylight)
    ;(sky.cloudLitTint.value as THREE.Vector3).set(cachedCloudPalette.lit[0], cachedCloudPalette.lit[1], cachedCloudPalette.lit[2])
    ;(sky.cloudShadeTint.value as THREE.Vector3).set(cachedCloudPalette.shade[0], cachedCloudPalette.shade[1], cachedCloudPalette.shade[2])
    cloudSky.aurora[0] = ga.x * auroraSkylight; cloudSky.aurora[1] = ga.y * auroraSkylight; cloudSky.aurora[2] = ga.z * auroraSkylight
    // Route Earth-path sunrise transmittance into volumetric cloud lighting when sky.atmoSunPath > 0 (#649).
    if (planetary && atmo.sunPath > 0) {
      cloudSky.sunPathTint = atmoSunPathCloudTint(atmo, sun[1], atmoLive.cloudHeight, cachedSunPathCloudTint)
    } else {
      cloudSky.sunPathTint = undefined
    }
    // What the night sky already shows open level ground, per unit albedo (#715): the open ground's night
    // minimum fills only the shortfall from this, so ground the night already lights is left as it is.
    skyAccessLight.sky = (0.2126 * hemi.color.r + 0.7152 * hemi.color.g + 0.0722 * hemi.color.b) / Math.PI
    skyAccessLight.bounce = (0.2126 * hemi.groundColor.r + 0.7152 * hemi.groundColor.g + 0.0722 * hemi.groundColor.b) / Math.PI
    skyAccessLight.key = skyAccessLight.keyIsSky * (0.2126 * sunColor.r + 0.7152 * sunColor.g + 0.0722 * sunColor.b) / Math.PI
    skyAccessLight.keyDir.copy(lightDirection)
    skyAccessLight.groundLight = skyAccessLight.sky + skyAccessLight.key * NIGHT_SKY_DIR_Y
    const bounceTint = starlightGroundTint(lookIdx)
    const bounceLum = Math.max(0.2126 * bounceTint[0] + 0.7152 * bounceTint[1] + 0.0722 * bounceTint[2], 1e-4)
    skyAccessLight.groundTint.set(bounceTint[0] / bounceLum, bounceTint[1] / bounceLum, bounceTint[2] / bounceLum)
    // Deep in a cave the lamps come on whatever the hour (#715): the sky access where the camera is.
    const camPos = game.camera.position
    const cameraAccess = skyAccessHere(camPos.x, camPos.y, camPos.z)
    outdoor = 1 - cavernDepthCue(cameraAccess)
    // Fire's outdoor cosmic-sky vehicle lift and dusk/night readability stay strictly zero on non-Fire worlds and inside caves (#2125).
    const fireOutdoorCosmic = lookIdx === 0 && regime > 0 ? sky.volcanicCosmic.value.x * sky.volcanicVent.value.w * outdoor : 0
    showroomLights.envLift.value = fireVehicleEnvLift(fireOutdoorCosmic, sky.volcanicCosmic.value.y)
    // Rey senses the cave at his chest, even when the chase camera is on the other side of the entrance.
    const outdoorLamps = daylightToHeadlights(sun[1], sunColor, hemi.color, liveExposure, twilightBoost)
    scene.userData.outdoorHeadlightLevel = outdoorLamps
    scene.userData.headlightLevel = Math.max(outdoorLamps, caveToHeadlights(cameraAccess))
    scene.userData.vehicleDuskFill = fireVehicleDuskReadability(sun[1], fireOutdoorCosmic, outdoor)
    // Airless daylight leaves the space background black even under fixed ground exposure.
    sky.starFieldGain.value = starRadiance(P.skyStars.value, starNight, airVis, game.renderer.toneMappingExposure) * marsStarsByDay
    const eclipseCoronaGain = ecl.coronaStrength > 0 ? ecl.coronaStrength * (2.3 / Math.max(liveExposure, 0.15)) : 0
    sky.eclipse.value.set(ecl.fraction, eclipseCoronaGain, ecl.occulterRadius, ecl.zenithDeepen)
    if (planetary) {
      // Above the air the sky is dark by day and the stars are out, raised to what a night's
      // exposure shows of them: the exposure stays the sunlit ground's.
      const boost = Math.min(STAR_DAY_BOOST, Math.max(1, autoExposure(cachedNightSky, P.skyAutoExposure.value) / expAdapted))
      atmoLive.starGain = P.skyStars.value * (1 - atmoLive.air) * boost * marsStarsByDay * daylightStarHold
      // The sun's look (sky.sunLook): its corona and rays hold their brightness on screen whatever
      // the exposure, and are fuller above the air, where the sky round them is black.
      const tl = terminatorLive
      const gain = terminator ? (0.45 + 0.55 * (1 - atmoLive.air)) / Math.max(game.renderer.toneMappingExposure, 0.02) : 0
      tl.sunLook = terminator && P.skySunDisc.value ? skySunLook.value : 0
      const eclGlowScale = Math.max(ecl.glareScale, ecl.diamondRing * 0.95)
      const eclRayScale = Math.max(ecl.glareScale, ecl.diamondRing * 0.65)
      tl.sunGlow = skySunGlow.value * gain * eclGlowScale
      tl.sunRays = skySunRays.value * gain * eclRayScale
      // The core and bloom round the disc are the eye's and the lens's view of it: they shrink with it (Mars).
      tl.sunSize = skySunSize.value * marsSunScale(marsSky, skyMarsSunSize.value)
      // The planet behind the terrain: the horizon's light off dull ground, as the hemisphere light's ground has it.
      for (let i = 0; i < 3; i++) atmoLive.ground[i] = m[i] * 0.5
    }

    // Scaled, not clamped per channel: a clamp kept one bright channel at the cap and let the
    // others through, so the fog took a different hue from the sky above it.
    // The fog's colours. On the ground they are the flat-world horizon's, so land fades into
    // the haze it always has; as the camera climbs out of the air they become the planetary
    // sky's own, so the planet's edge melts into the rim of air drawn round it.
    const leftAir = planetary ? 1 - atmoLive.air : 0
    // Ease Earth-path ground fog warmth out with sunPathPin as the camera leaves the air (0 in orbit,
    // 1 below half the shell) so orbital ocean fog stays clean blue-slate while ground/glide keep warmth (#649).
    const groundWarmMix = planetary && atmo.sunPath > 0
      ? Math.min(1, atmoLive.sunPathPin / Math.max(1e-6, sunPathPin(ATMO_GROUND_EYE, atmo.shape, atmo.sunPath)))
      : 0
    const fireVaultActive = lookIdx === 0 && regime > 0 && sky.volcanicCosmic.value.x > 0.001 && sky.volcanicVent.value.w > 0
    if (fireVaultActive && planetary) {
      // Map Fire terrain fog elevation onto the curved skyY coordinate scaled to match
      // AlienSkyMesh's horizon haze band height so tall distant cones fade into the upper
      // cosmic vault instead of carrying bright horizon pink up their flanks (#1695).
      fogElevState.set(atmoLive.limb, 2.3 / (atmoLive.limb + 1))
    } else {
      fogElevState.set(0, 1)
    }
    let t: RGB, a: RGB, s: RGB
    if (leftAir > 0) {
      const atmoSame = sunSpSame &&
        atmo.shape.radius === atmoCR && atmo.shape.height === atmoCH && atmo.steps === atmoCS &&
        atmo.sunScale === atmoCScale && atmo.tauR[0] === atmoCTR0 && atmo.tauM[0] === atmoCTM0 && atmo.air === atmoCAir && atmo.sunPath === atmoCSunPath
      if (!atmoSame) {
        atmoCR = atmo.shape.radius; atmoCH = atmo.shape.height; atmoCS = atmo.steps
        atmoCScale = atmo.sunScale; atmoCTR0 = atmo.tauR[0]; atmoCTM0 = atmo.tauM[0]; atmoCAir = atmo.air; atmoCSunPath = atmo.sunPath
        hcAtmoValid = false
        midAtmoValid = false
      }
      if (!hcAtmoValid) {
        horizonColors(sun, sp, hcAtmo, groundSkyBase)
        if (atmo.sunPath > 0) horizonColors(sun, sp, hcAtmoWarm, groundSkyWarm)
        hcAtmoValid = true
      }
      for (let i = 0; i < 3; i++) {
        const atmoT = groundWarmMix > 0 ? hcAtmo.toward[i] + (hcAtmoWarm.toward[i] - hcAtmo.toward[i]) * groundWarmMix : hcAtmo.toward[i]
        const atmoA = groundWarmMix > 0 ? hcAtmo.away[i] + (hcAtmoWarm.away[i] - hcAtmo.away[i]) * groundWarmMix : hcAtmo.away[i]
        const atmoS = groundWarmMix > 0 ? hcAtmo.side[i] + (hcAtmoWarm.side[i] - hcAtmo.side[i]) * groundWarmMix : hcAtmo.side[i]
        hc.toward[i] = hcCached.toward[i] + (atmoT - hcCached.toward[i]) * leftAir
        hc.away[i] = hcCached.away[i] + (atmoA - hcCached.away[i]) * leftAir
        hc.side[i] = hcCached.side[i] + (atmoS - hcCached.side[i]) * leftAir
      }
      if (fireVaultActive) {
        const cv = sky.volcanicCosmic.value, vw = sky.volcanicVent.value.w
        applyFireCosmicVault(sanitizeRGB(hc.toward, 1e3), 0, cv, sun[1], vw, hc.toward)
        applyFireCosmicVault(sanitizeRGB(hc.away, 1e3), 0, cv, sun[1], vw, hc.away)
        applyFireCosmicVault(sanitizeRGB(hc.side, 1e3), 0, cv, sun[1], vw, hc.side)
        // Diffuse sunward horizon glare into the dark storm ash ceiling so sunward spires stay <= storm sky (#1695).
        if (cv.y > 0.001) {
          const stormDiffuse = 0.88 * cv.y * vw
          const stormAshDim = 1 - 0.52 * cv.y * vw
          for (let i = 0; i < 3; i++) {
            hc.toward[i] = (hc.toward[i] + (hc.side[i] - hc.toward[i]) * stormDiffuse) * stormAshDim
            hc.away[i] *= stormAshDim
            hc.side[i] *= stormAshDim
          }
        }
      }
      t = capRGB(sanitizeRGB(hc.toward, 1e3), FOG_MAX)
      a = capRGB(sanitizeRGB(hc.away, 1e3), FOG_MAX)
      s = capRGB(sanitizeRGB(hc.side, 1e3), FOG_MAX)
    } else if (fireVaultActive) {
      // Apply the shared Fire cosmic vault tint to uncapped horizon radiance BEFORE FOG_MAX and scatter (#1695).
      const cv = sky.volcanicCosmic.value, vw = sky.volcanicVent.value.w
      for (let i = 0; i < 3; i++) {
        hc.toward[i] = hcCached.toward[i]
        hc.away[i] = hcCached.away[i]
        hc.side[i] = hcCached.side[i]
      }
      applyFireCosmicVault(sanitizeRGB(hc.toward, 1e3), 0, cv, sun[1], vw, hc.toward)
      applyFireCosmicVault(sanitizeRGB(hc.away, 1e3), 0, cv, sun[1], vw, hc.away)
      applyFireCosmicVault(sanitizeRGB(hc.side, 1e3), 0, cv, sun[1], vw, hc.side)
      if (cv.y > 0.001) {
        const stormDiffuse = 0.88 * cv.y * vw
        const stormAshDim = 1 - 0.52 * cv.y * vw
        for (let i = 0; i < 3; i++) {
          hc.toward[i] = (hc.toward[i] + (hc.side[i] - hc.toward[i]) * stormDiffuse) * stormAshDim
          hc.away[i] *= stormAshDim
          hc.side[i] *= stormAshDim
        }
      }
      t = capRGB(hc.toward, FOG_MAX)
      a = capRGB(hc.away, FOG_MAX)
      s = capRGB(hc.side, FOG_MAX)
    } else {
      t = hcFogToward
      a = hcFogAway
      s = hcFogSide
    }
    if (ecl.fraction > 0) {
      const ss = ecl.skyScale, eh = eclipseHorizonScratch
      for (let i = 0; i < 3; i++) {
        eclFogTowardScratch[i] = t[i] * ss + eh[i] * 0.85
        eclFogAwayScratch[i] = a[i] * ss + eh[i] * 0.85
        eclFogSideScratch[i] = s[i] * ss + eh[i] * 0.85
      }
      t = capRGB(eclFogTowardScratch, FOG_MAX)
      a = capRGB(eclFogAwayScratch, FOG_MAX)
      s = capRGB(eclFogSideScratch, FOG_MAX)
    }
    fogState.lobe = FOG_LOBE_DAY + (FOG_LOBE_LOW_SUN - FOG_LOBE_DAY) * low
    fogState.toward.set(t[0], t[1], t[2]).add(fogLighting.scatter)
    fogState.away.set(a[0], a[1], a[2]).add(fogLighting.scatter)
    fogState.side.set(s[0], s[1], s[2]).add(fogLighting.scatter)
    fogState.towardDelta.set(t[0] - s[0], t[1] - s[1], t[2] - s[2])
    fogState.awayDelta.set(a[0] - s[0], a[1] - s[1], a[2] - s[2])
    fogState.sunXZ.set(cachedSunXzX, cachedSunXzZ)
    // The cavern's mouth sky (#644) reads the same horizon colours.
    horizonSky.toward[0] = t[0]; horizonSky.toward[1] = t[1]; horizonSky.toward[2] = t[2]
    horizonSky.away[0] = a[0]; horizonSky.away[1] = a[1]; horizonSky.away[2] = a[2]
    horizonSky.side[0] = s[0]; horizonSky.side[1] = s[1]; horizonSky.side[2] = s[2]
    horizonSky.sunX = cachedSunXzX; horizonSky.sunZ = cachedSunXzZ; horizonSky.valid = true

    // The sky's horizon haze band (src/world/weather/haze.ts): the same haze and the same
    // colour the land fades into, so the planet's edge melts into the sky.
    const hz = sky.haze, h = hazeNow(skyHazeState), aer = aerialDensityNow()
    const hasAnyHaze = h.density > 0 || fogState.density * air > 0 || aer > 0
    if (hasAnyHaze) {
      const bearing = fogState.sunXZ
      midDirScratch[0] = -bearing.y * HORIZONTAL_MID
      midDirScratch[2] = bearing.x * HORIZONTAL_MID
      if (!midFlatValid) {
        sanitizeRGB(skyRadiance(midDirScratch, sun, sp, cachedMidFlat), 1e3)
        midFlatValid = true
      }
      if (leftAir > 0 && (!midAtmoValid || midDirScratch[0] !== midAtmoX || midDirScratch[2] !== midAtmoZ)) {
        sanitizeRGB(groundSkyBase(midDirScratch, sun, sp, cachedMidAtmo), 1e3)
        if (atmo.sunPath > 0) sanitizeRGB(groundSkyWarm(midDirScratch, sun, sp, cachedMidAtmoWarm), 1e3)
        midAtmoX = midDirScratch[0]; midAtmoZ = midDirScratch[2]; midAtmoValid = true
      }
      const mid = resolveMidHazeRgb(
        cachedMidFlat, cachedMidAtmo, cachedMidAtmoWarm,
        leftAir, groundWarmMix, fireVaultActive,
        sky.volcanicCosmic.value, sun[1], sky.volcanicVent.value.w,
        midRgbScratch,
      )
      if (fireVaultActive && sky.volcanicCosmic.value.y > 0.001) {
        const stormAshDim = 1 - 0.52 * sky.volcanicCosmic.value.y * sky.volcanicVent.value.w
        mid[0] *= stormAshDim; mid[1] *= stormAshDim; mid[2] *= stormAshDim
      }
      if (ecl.fraction > 0) {
        const ss = ecl.skyScale, ez = ecl.zenithDeepen
        const midUp = smoothstep(0.02, 0.55, 0.35)
        for (let i = 0; i < 3; i++) {
          mid[i] = mid[i] * ss * (1 + (ECLIPSE_ZENITH_TINT[i] - 1) * ez * midUp)
        }
      }
      hz.mid.value.set(mid[0], mid[1], mid[2]).add(fogLighting.scatter)
      const camAbove = Math.max(0, game.camera.position.y - h.sea)
      const invR = curveFactor()
      const aerialH = aerialHeightNow()
      hz.strength.value = horizonHaze.value
      hz.density.value = h.density
      hz.height.value = h.height
      hz.aerialDensity.value = aer
      hz.aerialHeight.value = aerialH
      if (camAbove !== lastExpCamAbove || h.height !== lastExpHazeH || aerialH !== lastExpAerH) {
        lastExpCamAbove = camAbove; lastExpHazeH = h.height; lastExpAerH = aerialH
        cachedHazeExp = Math.exp(-camAbove / Math.max(h.height, 1e-6))
        cachedAerExp = Math.exp(-camAbove / Math.max(aerialH, 1e-6))
      }
      hz.camDensity.value = h.density > 0 ? h.density * cachedHazeExp : 0
      hz.camAerialDensity.value = aer > 0 ? aer * cachedAerExp : 0
      hz.curvedK.value = h.height * invR * EIGHT_INV_PI
      hz.aerialCurvedK.value = aerialH * invR * EIGHT_INV_PI
      // The uniform fog thins with the air too, as it does on the land (fog.ts).
      const camAirForFog = planetary ? (game.camera.position.y >= ATMO_MIN_ALTITUDE ? camAirAtAltitude : airAt(game.camera.position.y, atmo.shape)) : 1
      hz.uniformDensity.value = fogState.density * air * camAirForFog
      hz.camAbove.value = camAbove
      hz.invR.value = invR
      ;(hz.toward.value as THREE.Vector3).copy(fogState.toward)
      ;(hz.side.value as THREE.Vector3).copy(fogState.side)
      ;(hz.away.value as THREE.Vector3).copy(fogState.away)
      ;(hz.towardDelta.value as THREE.Vector3).copy(fogState.towardDelta)
      ;(hz.awayDelta.value as THREE.Vector3).copy(fogState.awayDelta)
      ;(hz.sunXZ.value as THREE.Vector2).copy(fogState.sunXZ)
      hz.lobe.value = fogState.lobe
      const tr = hazeTintR.value, tg = hazeTintG.value, tb = hazeTintB.value
      ;(hz.tint.value as THREE.Vector3).set(tr, tg, tb)
      if (tr !== lastHzTintR || tg !== lastHzTintG || tb !== lastHzTintB) {
        lastHzTintR = tr; lastHzTintG = tg; lastHzTintB = tb
        const invTintLum = 1 / Math.max(tr * 0.2126 + tg * 0.7152 + tb * 0.0722, 0.05)
        cachedHzNormR = tr * invTintLum; cachedHzNormG = tg * invTintLum; cachedHzNormB = tb * invTintLum
      }
      ;(hz.tintNorm.value as THREE.Vector3).set(cachedHzNormR, cachedHzNormG, cachedHzNormB)
      hz.tintAmount.value = hazeTintAmount.value
    } else {
      hz.strength.value = 0
      hz.density.value = 0
      hz.aerialDensity.value = 0
      hz.camDensity.value = 0
      hz.camAerialDensity.value = 0
      hz.uniformDensity.value = 0
    }
    if (!banks.pending || !game.coveredIdle) {
      if (banks.pending) banks.ensureBuilt()
      fogCloudBridge.update()
      banks.update(hour, game.camera.position, sun[1], cloudShadowFrame.base)
    }

    // Age the capture during simulation, even when the opaque lobby skips world draws.
    reflectionElapsed += dt
    // The first capture is made here, before anything is drawn: the vehicles' shading points
    // its materials' reflection at scene.environment, and a map that first appears inside a
    // draw recompiles every one of them mid-frame. On WebGL 2 that released programs still
    // compiling, and three.js then polled the deleted programs every frame (GL_INVALID_VALUE).
    // Later refreshes keep to the world draws, and behind the opaque lobby none is made: only
    // when a world draw is due this frame (Game.worldDrawDue).
    if (!reflections.ready && game.worldDrawDue()) prepareReflections()

    // Cascades are computed from the camera projection; redo them when it changes.
    const cam = game.camera
    if (csm?.enabled.value && csm.camera && (cam.aspect !== csmAspect || cam.fov !== csmFov)) {
      csmAspect = cam.aspect
      csmFov = cam.fov
      lastCsmAdjusted = false
      csm.updateFrustums()
      // Scale the normal offset with each cascade's texel footprint.
      for (const l of csm.lights) {
        const sh = l.shadow
        if (!sh) continue
        const texel = (sh.camera.right - sh.camera.left) / sh.mapSize.width
        sh.normalBias = cascadeNormalBias(texel, 0)
      }
    }
    lightValleyMist(sunColor, moonUp)
    // The moonlight's shadows come in with it (#1844), and with plain starlight there are none.
    // The land's shadow on surfaces follows the light that casts it; nothing is swept while it is off.
    // A crossing's hold has it in the light it keeps, and there is none besides: the sun now is over the wrong place, and the fog
    // has the shade swept for it. It comes in again with the far world's light, and never from quite nothing: the far ground is
    // swept in the long frame the hold ends in, not in the driver's first.
    const shaded = !crossing ? 1 : crossing.held ? 0 : Math.max(crossing.shown, 1e-6)
    terrainShade.cast(lightDirection, starlightOn && moon > 0 ? moonUp * shaded : lightHandover(sun[1]) * shaded * (moon <= 0 ? ecl.shadowScale : 1), snapLandShadow, moon <= 0 ? 1 : 0)
    snapLandShadow = false
    const stabilize = lowSunShadow.value && moon <= 0
    const restoreBias = csm?.stabilizeSun && !stabilize
    if (csm) csm.stabilizeSun = stabilize
    const sunFade = lowSunShadow.value ? sunShadowFade(sun[1]) : smoothstep(-0.04, 0.02, sun[1])
    const horizonFade = starlightOn ? Math.max(sunFade, moonUp) : Math.max(sunFade, moon * brightest)
    const sf = shadowFloor.value
    if (sf !== lastShadowFloor) { lastShadowFloor = sf; cachedSinShadowFloor = Math.sin(THREE.MathUtils.degToRad(sf * 2)) }
    const grazing = stabilize ? 1 - smoothstep(0, cachedSinShadowFloor, sun[1]) : 0
    const shadowRad = shadowSoftness.value
    // The land map has no ceiling above a carved floor. Inside a desktop cave
    // the prewarmed cascades see the actual roof and its openings (#1857).
    // A solid roof blocks the entire key, even when outdoor shadows are softer.
    const roof = starlightOn && moon > 0 && shadowsPrefEnabled && resolvedQualityProfile() === 'desktop'
      && _terrain.isInsideCavernAt?.(camPos.x, camPos.y, camPos.z)
    const shadowInt = roof ? 1 : shadowStrength.value * horizonFade * (moon <= 0 ? ecl.shadowScale : 1)
    const wantShadows = shouldRenderSunShadows(shadowsPrefEnabled, shadowInt)
    light.shadow.radius = shadowRad
    light.shadow.intensity = shadowInt
    if (csm) {
      // Skip all CSM depth-pass renders and fragment PCF lookups at night when shadows are off
      // (zero shader recompiles, #408, #808). Restores cleanly on sunrise via resetCadence().
      // A draw that only builds shaders still makes them (castForPreparation).
      drawShadowMaps(wantShadows || preparingShadows())
      const lights = csm.lights
      const needAdjust = wantShadows && (stabilize || restoreBias) && csmAspect !== 0
      const baseFar = light.shadow.camera.far
      const adjustNow = needAdjust && (!lastCsmAdjusted || grazing !== lastCsmGrazing || baseFar !== lastCsmBaseFar || csmAspect !== lastCsmAspect)
      if (adjustNow) {
        lastCsmAdjusted = true
        lastCsmGrazing = grazing
        lastCsmBaseFar = baseFar
        lastCsmAspect = csmAspect
      } else if (!needAdjust) {
        lastCsmAdjusted = false
      }
      for (let i = 0; i < lights.length; i++) {
        const l = lights[i]
        if (!l.shadow) continue
        const sh = l.shadow
        if (adjustNow) {
          const camera = sh.camera
          const width = camera.right - camera.left
          sh.normalBias = cascadeNormalBias(width / sh.mapSize.width, grazing)
          const far = cascadeFar(baseFar, width, csm.lightMargin, grazing)
          if (camera.far !== far) {
            camera.far = far
            camera.updateProjectionMatrix()
          }
        }
        sh.radius = shadowRad
        sh.intensity = shadowInt
      }
    }
    if (crossing) showCrossing(crossing)
  }

  let envDisposed = false

  return {
    get workLight() { return workLight },
    set workLight(times) { workLight = Number.isFinite(times) ? Math.max(1, times) : 1 },
    celestialBodies,
    get celestialLimb() { return atmoLive.on ? atmoLive.limb : 0 },
    fogBanks: banks,
    fogLayers: haze,
    terrainShade,
    skyShade,
    weather: weatherNow,
    sunDirection,
    get openSky() { return outdoor },
    sunColor,
    lightDirection,
    clouds,
    setVolumetricCloudsActive(active, volumeShare = Number(active)) {
      sky.cloudLayerVisible = !active
      sky.cloudDomeBlend = 1 - volumeShare
      // #954: the dome's sheets belong to the dome's clouds, so they show whenever the dome has a share.
      sky.cloudGlacialSheets.value = active && volumeShare >= 1
        ? 0
        : sierraCloudSheets(cloudSky.glacialDaylight ?? 0, clouds.coverage, clouds.density, storminess.value)
      const nextShare = active ? volumeShare : 1
      if (active === volumetricClouds && nextShare === cloudVolumeShare) return
      volumetricClouds = active
      cloudVolumeShare = nextShare
      syncCloudShadow()
    },
    horizonColor,
    get hemiSky() { return hemi.color },
    get hemiGround() { return hemi.groundColor },
    get hour() { return hour },
    nocturnal: nocturnalStage,
    solarEclipse: eclipseLive,
    resumeVisualClock(catchUp) {
      visualClock.resume(catchUp)
      if (catchUp) return
      adapted = Number.NaN
      snapReflections = true
      snapLandShadow = true
      csm?.resetCadence()
    },
    holdLight(at, turn) {
      if (at) {
        const colours = litBy().map(colour => colour.toArray()), left = terrainShade.lightLeft(at)
        // The shine on a hull (showroom.ts) is drawn without the land's shade.
        crossing = new LightTurn(game.renderer.toneMappingExposure, colours, [left.sun, left.sky, left.ground, 1, 1, left.sky, left.sun], litTo(), light.position.clone().normalize())
        return
      }
      crossing?.land(turn)
      // The vehicle may be drawn where it stands now before the next update.
      if (crossing?.held) aimLight(crossing.toLight)
    },
    update,
    async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>): Promise<void> {
      if (envDisposed || !banks.pending) return
      await banks.warmCpuDuringBatch(yieldFrame)
      if (!envDisposed && banks.map) {
        fogCloudBridge.update()
        banks.update(hour, game.camera.position, sun[1], cloudShadowFrame.base)
      }
    },
    finishCovered: (turn: () => Promise<void>) => sky.skyPlanetAtlas.whole(turn),
    prepareClimb: () => { reflections.invalidate() },
    discoverCoveredHelpers: discoverReflections,
    prepareWorldDraw,
    prepareWorldCapture: prepareReflections,
    dispose() {
      envDisposed = true
      stopCaptureExposure()
      unsubSkyQuality?.()
      unskipSkyPrePass()
      unlisten()
      unbindDay()
      // Detach shared shader texture nodes and air volume before disposing their backing textures.
      disposeAirVolume(haze)
      setAtmoShadeMaps(null, null)
      atmoShade.strength = 0
      atmoShade.crisp = 0
      resetCloudShadow()
      banks.dispose()
      terrainShade.dispose()
      skyShade.dispose()
      weatherNow.dispose()
      weatherMap.dispose()
      reflections.dispose()
      if (groundFar !== undefined) setFar(groundFar)
      deferTextureDispose(sky.orbitMap)
      iceLight.value.set(0, 1, 0, 0)
      iceShore.value = 1
      icePulse.value = 1
      atmoLive.on = 0
      atmoLive.local = 0
      atmoLive.daylightLift = 0
      atmoLive.sunPath = 0
      atmoLive.sunPathPin = 0
      aerialLive.on = 0
      terminatorLive.on = 0
      sunOpticsLive.on = 0
      resetEclipseLive()
      horizonSky.valid = false
      localSolarHour.value = Number.NaN
      skyAccessLight.duskFloor = 0
      skyAccessLight.nightExposure = 0
      skyAccessLight.nightLevel = 1
      skyAccessLight.workLight = skyAccessLight.leafKey = 1
      skyAccessLight.moonUp = 0
      delete scene.userData.headlightLevel
      delete scene.userData.outdoorHeadlightLevel
      delete scene.userData.vehicleDuskFill
      showroomLights.envLift.value = 1
      scene.remove(sky, light, light.target, hemi)
      csm?.dispose()
      light.dispose()
      hemi.dispose()
      sky.geometry.dispose()
      sky.disposeViewLut()
      ;(sky.material as THREE.Material).dispose()
      ;(scene as unknown as { fogNode: unknown }).fogNode = null
      scene.fog = previousFog
    },
  }
}
