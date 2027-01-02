import { longFrames } from './longFrames'
/** Local rendering quality. World parameters and physics resolution are never changed here. */
import { flashPostTier, flashSwitches, gateSunShadows, pinnedValue } from './flashSwitches'
import { onFieldSwitches } from './fieldSwitches'
import { midPassCopyProven } from './midPassCopy'
import { androidGameMode, hasThermalHeadroom, onThermal, setNativeFrameRate, THERMAL_HEADROOM_CACHE_MS, thermalHeadroom, thermalStatus, type AndroidGameMode } from './thermal'
import { deviceClassSync, type DeviceClass } from './device'
import { type AdapterProbe, gpuDeadlineMs, graphicsOverride, probeAdapter } from './renderOptions'
import { adaptiveTerrainDetail, autoTerrainDetail, defineParam, MAX_WORLD_BOTS, params, sanitize, terrainLodRadius, terrainLodMaxStep, type ParamValue } from '../../shared/params'
import { TERRAIN_LOD_RADII } from '../../shared/terrainLod'
import '../fx/gi/ddgiParams'
import { PerformanceHistory, RECOMMENDATION_IGNORE_KEY } from './performanceHistory'
import type { PerformanceBots, PerformanceEnvironment, PerformanceSnapshot } from './performance'
import type { WebGPURenderer } from 'three/webgpu'
/**
 * Six quality levels, one list for every device. A level is a complete preset: it sets every
 * local quality parameter, post effects and indirect light included. The player may fine-tune
 * any of them under a level; those overrides last until the player next changes level. The
 * automatic governor moves along the same six.
 */
export type QualityLevel = 0 | 1 | 2 | 3 | 4 | 5
/** Older name, kept for the modules that still import it. */
export type GraphicsLevel = QualityLevel
/** Which parts of the post chain a level may build. Strengths decide the individual effects. */
export type PostTier = 'off' | 'base' | 'lite' | 'full'
/** Read-only render inputs for a real adjacent level choice, without applying that choice. */
export interface AdjacentRenderPreset {
  readonly level: QualityLevel
  readonly tier: PostTier
  readonly pixelRatio: number
  readonly shed?: boolean
  value(id: string): ParamValue | undefined
}
export const qualityLevel = defineParam<number>({ id: 'gfx.quality', label: 'Quality level: 0 Minimal to 5 Ultra', group: 'Graphics', scope: 'client', default: 3, min: 0, max: 5, step: 1 })
export type QualityProfile = 'mobile' | 'desktop'
/**
 * Internal quality profile behind the six player-facing names (Minimal to Ultra):
 * 0 Auto selects Mobile on phones and tablets and Desktop on desktops; 1 and 2 override it.
 */
export const qualityProfile = defineParam<number>({ id: 'gfx.profile', label: 'Quality profile: 0 Auto, 1 Mobile, 2 Desktop', group: 'Graphics', scope: 'client', default: 0, min: 0, max: 2, step: 1 })
export const PROFILE_KEY = 'mira.graphics.profile'
export function resolvedQualityProfile(deviceClass: DeviceClass = deviceClassSync()): QualityProfile {
  const v = Math.round(Number(qualityProfile.value))
  if (v === 1) return 'mobile'
  if (v === 2) return 'desktop'
  return deviceClass === 'desktop' ? 'desktop' : 'mobile'
}
/**
 * The three-step value older consumers read (0, 1 or 2). It follows gfx.quality and is kept
 * only until those consumers read the level budget instead. Do not bind new code to it.
 */
export const graphicsLevel = defineParam<number>({ id: 'gfx.level', label: 'Older three-step level, follows the quality level', group: 'Graphics', scope: 'client', default: 2, min: 0, max: 2, step: 1 })
export interface LevelBudget {
  name: string
  /** Upper bound on the renderer pixel ratio; the display's own ratio also bounds it. */
  pixelRatio: number
  targetFps: number
  shadows: number
  /** Vehicle surface shading tier, 0 plain to 3 showroom. */
  shading: number
  particles: number
  bots: number
  drawDistance: number
  detail: number
  groundCover: boolean
  /** Scale on dust, exhaust and spark emission. */
  effectsRate: number
  /** Use the cheap zorb shield for every vehicle. */
  cheapShield: boolean
  /** Backdrop blur behind interface panels. */
  uiFrost: boolean
  postTier: PostTier
}
/**
 * Placement is by the kind of work each step adds (passes, render targets, shader variants).
 * It is data: when device timings arrive, moving a feature between levels is a one-line edit.
 * Levels 0, 2 and 4 carry the budgets of the three earlier tiers unchanged.
 */
/**
 * `pixelRatio` is where automatic render scale starts when a level is entered fresh (startup, a level
 * set by hand, automation switched). From there the governor moves resolution on its own, up to
 * the display's own ratio or gfx.maxPixelRatio and down to the bottom of RESOLUTION_LADDER,
 * whatever the level: resolution is its own axis since 4 December 2026, not a property of the
 * level (the owner: the automatic system sets the pixel ratio by itself).
 */
export const LEVELS: readonly LevelBudget[] = [
  { name: 'Minimal', pixelRatio: 1, targetFps: 30, shadows: 0, shading: 0, particles: 240, bots: 2, drawDistance: 700, detail: 0.5, groundCover: false, effectsRate: 0.25, cheapShield: true, uiFrost: false, postTier: 'base' },
  { name: 'Low', pixelRatio: 1, targetFps: 30, shadows: 0, shading: 0, particles: 960, bots: 4, drawDistance: 1400, detail: 0.75, groundCover: true, effectsRate: 0.5, cheapShield: false, uiFrost: true, postTier: 'base' },
  { name: 'Medium', pixelRatio: 1, targetFps: 60, shadows: 1, shading: 1, particles: 960, bots: 4, drawDistance: 1400, detail: 0.75, groundCover: true, effectsRate: 0.5, cheapShield: false, uiFrost: true, postTier: 'lite' },
  { name: 'High', pixelRatio: 1.25, targetFps: 60, shadows: 1, shading: 2, particles: 1600, bots: 6, drawDistance: 2200, detail: 0.9, groundCover: true, effectsRate: 1, cheapShield: false, uiFrost: true, postTier: 'lite' },
  { name: 'Cinematic', pixelRatio: 1.5, targetFps: 60, shadows: 2, shading: 3, particles: 2400, bots: 8, drawDistance: 3000, detail: 1, groundCover: true, effectsRate: 1, cheapShield: false, uiFrost: true, postTier: 'full' },
  { name: 'Ultra', pixelRatio: 2, targetFps: 60, shadows: 3, shading: 3, particles: 4800, bots: MAX_WORLD_BOTS, drawDistance: 3000, detail: 1, groundCover: true, effectsRate: 1, cheapShield: false, uiFrost: true, postTier: 'full' },
]
/**
 * Mobile and tablet budgets behind the same six player-facing names. Tuned from real Galaxy Z Fold 8
 * thermal Zone 3 measurements (45 C, 461 to 500 MHz GPU, 1.27 GHz CPU, 9 active bots) so High holds
 * 60+ fps steadily without tripping thermal critical throttling while preserving shadows, bloom,
 * clearcoat vehicles, water detail, and ground cover.
 */
export const MOBILE_LEVELS: readonly LevelBudget[] = [
  { name: 'Minimal', pixelRatio: 0.8, targetFps: 30, shadows: 0, shading: 0, particles: 180, bots: 2, drawDistance: 600, detail: 0.5, groundCover: false, effectsRate: 0.25, cheapShield: true, uiFrost: false, postTier: 'base' },
  { name: 'Low', pixelRatio: 0.85, targetFps: 30, shadows: 0, shading: 0, particles: 480, bots: 4, drawDistance: 1000, detail: 0.65, groundCover: true, effectsRate: 0.4, cheapShield: false, uiFrost: true, postTier: 'base' },
  { name: 'Medium', pixelRatio: 0.9, targetFps: 60, shadows: 1, shading: 2, particles: 720, bots: 4, drawDistance: 1200, detail: 0.75, groundCover: true, effectsRate: 0.5, cheapShield: false, uiFrost: true, postTier: 'lite' },
  { name: 'High', pixelRatio: 1.25, targetFps: 60, shadows: 1, shading: 2, particles: 1000, bots: 6, drawDistance: 1600, detail: 0.8, groundCover: true, effectsRate: 0.8, cheapShield: false, uiFrost: true, postTier: 'lite' },
  { name: 'Cinematic', pixelRatio: 1.25, targetFps: 60, shadows: 2, shading: 2, particles: 1600, bots: 8, drawDistance: 2200, detail: 0.9, groundCover: true, effectsRate: 1, cheapShield: false, uiFrost: true, postTier: 'lite' },
  { name: 'Ultra', pixelRatio: 1.35, targetFps: 60, shadows: 2, shading: 3, particles: 2400, bots: MAX_WORLD_BOTS, drawDistance: 2600, detail: 1, groundCover: true, effectsRate: 1, cheapShield: false, uiFrost: true, postTier: 'full' },
]
export function levelsForProfile(profile: QualityProfile = resolvedQualityProfile()): readonly LevelBudget[] {
  return profile === 'mobile' ? MOBILE_LEVELS : LEVELS
}
/** Older name for the level table. */
export const QUALITY = LEVELS
const LEGACY_TIERS = [0, 1, 1, 2, 2, 2] as const
const LEGACY_TO_LEVEL = [0, 2, 4] as const
export const levelNumber = (value: number): QualityLevel => Math.max(0, Math.min(5, Math.round(Number.isFinite(value) ? value : 0))) as QualityLevel
/** The three-step value for a level: 0 stays 0, 1 and 2 read as 1, 3 to 5 read as 2. */
export const legacyTier = (level: QualityLevel): 0 | 1 | 2 => LEGACY_TIERS[level]
export function qualityBudget(profile: QualityProfile = resolvedQualityProfile()): LevelBudget { return levelsForProfile(profile)[levelNumber(qualityLevel.value)] }
// Keep the two parameters in step with or without a controller: tests and tools that still
// set gfx.level move the real level to the matching budget (0, 2 or 4), and any change of
// the real level refreshes the older value.
let syncing = false
params.onChange((id, value) => {
  if (syncing || (id !== qualityLevel.def.id && id !== graphicsLevel.def.id)) return
  syncing = true
  try {
    if (id === qualityLevel.def.id) params.set(graphicsLevel.def.id, legacyTier(levelNumber(Number(value))))
    else if (legacyTier(levelNumber(qualityLevel.value)) !== value) params.set(qualityLevel.def.id, LEGACY_TO_LEVEL[Math.max(0, Math.min(2, Number(value)))])
  } finally { syncing = false }
})
/**
 * Vehicle surface shading, read by the vehicle skins: 0 plain standard materials, 1 lit
 * procedural detail, 2 adds the clear coat and glass, 3 adds flakes and iridescence. Each
 * quality level sets it; a value set by hand stands until the player next changes level.
 */
export const vehicleShading = defineParam({ id: 'gfx.vehicleShading', label: 'Vehicle shading: 0 plain to 3 showroom', group: 'Graphics', scope: 'client', default: 0, min: 0, max: 3, step: 1 })
/** Shading per three-step value, for the vehicle lab page only. */
export const SHADING_CAP = [0, 1, 3] as const

/** The parameter's own default: the finished look its owner chose. */
const D = Symbol('default')
type PresetCell = ParamValue | typeof D
type PresetRow = readonly [PresetCell, PresetCell, PresetCell, PresetCell, PresetCell, PresetCell]
const highOn: PresetRow = [0, 0, 0, D, D, D]
const off4: PresetRow = [0, 0, 0, 0, D, D]
/**
 * Every parameter a level owns, by level. Client scope only: weather, sky, waves, ground
 * cover amount and bot count belong to the shared world and are never written here. Look-only
 * parameters (tone map, grade, grain, radii, thresholds) stay with the player.
 */
const PRESET_TABLE: Readonly<Record<string, PresetRow>> = {
  // At desktop Cinematic and Ultra, late pipeline work can span many frames
  // and stall the landing. Include it in the covered batch on every visit.
  'gfx.lateShaders': [D, D, D, D, false, false],
  'gfx.shadowQuality': [0, 0, 1, 1, 2, 3],
  'gfx.vehicleShading': [0, 0, 1, 2, 3, 3],
  // 2-cascade toroidal DDGI outdoor global illumination (#1339): active on Desktop High/Cinematic/Ultra,
  // off on Desktop Minimal/Low/Medium and across all Mobile levels (MOBILE_PRESET_OVERRIDES) so phones
  // pay 0.0 ms and compile zero DDGI shader code.
  'gfx.ddgi': [0, 0, 0, D, D, D],
  // Blur behind the interface glass while playing (src/ui/hudFrost.ts, issue 810): the owner, "disable it
  // on all layers below high". Read by the stylesheets and by the shader glass; a uniform there, so a
  // change of level builds nothing.
  'gfx.glassBlur': [false, false, false, D, D, D],
  // Other vehicles in full detail within this many metres (src/vehicles/skins/mergeStatic.ts):
  // weak levels keep 30, capable ones see full detail further out. Higher levels set by measurement.
  'vehicle.detailNear': [30, 30, 45, 70, 90, 110],
  // Other vehicles cast shadows within this many metres (src/vehicles/skins/mergeStatic.ts).
  'vehicle.shadowFar': [0, 0, 35, 45, 70, 110],
  'vehicle.groundShade': [0, 0, 0, 0, 0, 0],
  'cyber.vapor': [0, 0, 16, 32, 48, 64],
  // Plants of every kind cast shadows within this many metres (src/world/terrain/plantShadows.ts).
  // Low and Minimal draw no sun shadows; their value is for a player who turns those on by hand.
  // High's 90 is the owner's choice (24 December 2026, #1007): a low sun's long shadows are there before you arrive.
  'light.plantShadowReach': [60, 60, 60, 90, 100, 130],
  'lava.particleBudget': [240, 960, 960, 1600, 2400, 4800],
  // Share of Plasma Thunder's charge funnel drawn (src/gear/chargeField.ts): fewer motes orbit
  // the same orb at lower levels. This uniform needs no material rebuild.
  'thunder.chargeDetail': [0.35, 0.5, 0.7, 0.85, 1, 1],
  // Share of the light volumes gear plasma throws on the world (src/gear/plasma/PlasmaLights.ts, issue
  // 825). Each reads the frame's depth, so none at Minimal and Low, where soft ground discs stand in.
  'fx.plasma.lightDetail': [0, 0, 0.35, 0.6, 1, 1],
  'water.ripples': [false, true, true, true, true, true],
  'water.rippleSize': [64, 64, 96, 128, 128, 256],
  'water.rippleIsotropic': [false, false, false, true, true, true],
  'water.meniscus': [0, 0, 0, 1, 1, 1],
  'water.splashSheets': [false, false, false, true, true, true],
  'water.spray': [false, true, true, true, true, true],
  'water.fallMist': [0, 0.45, D, D, D, D],
  // The sea's chop and fine ripples (surface.ts): weak phones keep the swell and its sheen only.
  'water.detail': [false, false, true, true, true, true],
  // Fine ripple streaks in the Alpine lake's reflections (surface.ts, issue 762): one more noise per
  // near lake pixel, so High and up only. The phone path never draws them.
  'water.lakeStreaks': [0, 0, 0, D, D, D],
  // River bed stones (#816, water/riverBed.ts): how many sizes are drawn near the camera. Phones up to
  // High read one drawn texture of all three instead.
  'water.riverStones': [1, 2, D, D, D, D],
  'water.caustics': [0, D, D, D, D, D],
  // How the caustics are worked out (#1469). Low reads the surface's focus straight above each pixel;
  // from Medium each pixel steps once back along its ray, which sharpens the folds. From High a desktop
  // on WebGPU with a texture to spare traces the light into a map every frame (water/causticMap.ts);
  // a phone never does (MOBILE_PRESET_OVERRIDES), and neither does WebGL 2.
  'water.causticRefine': [0, 0, 1, 1, 1, 1],
  'water.causticMap': [0, 0, 0, 1, 1, 1],
  'water.wakeCaustics': [0, 0, 0, 0, 1, 1],
  // The shade under decks and ice in the caustics (#1085, water/sunCover.ts): one filtered read per
  // wet pixel with caustics on it, and only near something registered as cover.
  'water.causticCover': [0, 0, D, D, D, D],
  'water.sunPath': [0, 0.35, 0.75, D, D, D],
  'water.seabedLife': [0, 0, 0.45, 0.75, D, D],
  // Whale shark families (issue 717, src/world/water/whaleSharks/): none at Minimal; the near
  // shape from Medium; bubble rings thin at Medium.
  // Land animals (issue 762, src/world/creatures/worldFauna/): each animal's draw distance is
  // scaled by the level, and the shade under each planted hoof is drawn from High.
  'fauna.range': [0.5, 0.6, 0.8, 1, 1, 1.2],
  'fauna.detail': [0, 0, 0, 1, 1, 1],
  // The Murmur's birds (issue 1094, src/world/murmur/): the instance count of one prebuilt mesh, so
  // a change of level builds nothing. A starting guess, to be corrected by measurement.
  'murmur.birds': [600, 1200, 2400, 4000, 6000, 10000],
  // Glacial's Yeti family and polar bears (issue 1012, src/world/creatures/glacialFauna/): every one is
  // always drawn, because the family is the same for everyone in a room. A level decides only how close
  // one must be for its full coat (tufts and wet eyes, two draws) and where the plain distant form begins.
  'fauna.residentNear': [0, 0, 8, 16, 20, 26],
  'fauna.residentMid': [14, 20, 32, 55, 70, 90],
  // Mountain goats of the nearest band (issue 820): fewer goats at the lowest levels, never plainer ones.
  'fauna.goatsDrawn': [2, 3, 4, 4, 4, 4],
  // The Badlands' plants (#864, src/world/terrain/badlandsFlora/): most triangles drawn, and how far.
  'flora.badlandsTriangles': [12000, 18000, 45000, 85000, 130000, 180000],
  'flora.badlandsReach': [0.5, 0.6, 0.8, 1, 1.15, 1.3],
  'water.whaleSharkDrawn': [0, 2, 4, 6, 6, 6],
  'water.whaleSharkNear': [0, 0, 40, 60, 60, 60],
  'water.whaleSharkMid': [90, 90, 120, 160, 160, 160],
  // Ice floes (src/world/terrain/floes, issue 1019): every floe is drawn at every level, because a
  // vehicle can hit it; these choose which of its three builds. Minimal and Low never draw the near one.
  'water.floeNear': [0, 0, 60, 120, 200, 300],
  'water.floeMid': [120, 160, 240, 400, 600, 900],
  'water.whaleSharkFar': [220, 220, 260, 320, 320, 320],
  'water.whaleSharkBubbles': [0, 0, 0.34, 1, 1, 1],
  // The whales' sky floor (issue 1089, src/world/seabed/skyFloor/): the centre stone alone at Minimal;
  // the horizon ring as well at Low, the whole coral chart from Medium. Five draws at most, and one
  // for the lights that rise from the centre stone, which lead there at every level.
  'water.skyFloor': [0, 1, 1, 1, 1, 1],
  'water.skyFloorDetail': [0, 0, 1, 1, 1, 1],
  'water.skyFloorLights': [100, 140, 180, D, D, D],
  // The Mire's night glow under water (issue 402): fog-node work only while the lens is in the
  // Mire's water after dark. The two levels with the least to spare keep the dark water.
  'water.mireNightGlow': [0, 0, D, D, D, D],
  // A base's landing lights, beacon and warm glass after dusk (issue 542): emissive work in the
  // base materials it already draws, behind one uniform. The lowest level keeps dark bases.
  'bases.nightLights': [0, D, D, D, D, D],
  // Wet lens droplets (src/world/water/waterline.ts): off by default across every level for now.
  'water.lensDrops': [0, 0, 0, 0, 0, 0],
  'water.surfacingDetail': [0, 0, 0.55, 0.75, 1, 1],
  'terrain.clipmapSpacing': [4, 4, 2, 1, 1, 0.5],
  // Enabled clipmaps start at this radius (cells) and outer-cell limit (metres, zero uncapped).
  'terrain.lodRadius': [32, 32, 48, 64, 80, 96],
  'terrain.lodMaxStep': [0, 0, 64, 32, 16, 16],
  'terrain.lodBias': [D, D, D, D, D, D],
  // Far terrain (#762, src/world/terrain/rtin/): the finest error level kept, metres, and the
  // most a chunk's shape may be off on screen, pixels.
  'terrain.rtinFinest': [2, 2, 1, 1, 1, 1],
  'terrain.rtinPixels': [2, 1.5, 1.25, 1.0, 1.0, 1.0],
  'terrain.autoDetail': [D, D, D, D, D, D],
  'terrain.microDisplacementScale': [0, 0, 0, 0, 0.65, 1],
  // Cliff geology (issue 448, terrain/cliffGeology.ts): 0 none, 1 the beds, 2 with partings, dust, ribs and
  // grain in colour and roughness. Read only with terrain.cliffGeology on.
  'terrain.cliffGeologyDetail': [0, 0, 1, 2, 2, 2],
  // Bed breakup (issue 898, terrain/bedBreakup.ts): faults, dips and bed packages on cliffs. Every desktop level draws them;
  // a phone draws them only where it can pay (MOBILE_PRESET_OVERRIDES).
  'terrain.bedBreakup': [D, D, D, D, D, D],
  'terrain.detailNormal': [0, D, D, D, D, D],
  'terrain.surfaceResponse': [0, D, D, D, D, D],
  'terrain.macroColour': [0, D, D, D, D, D],
  'terrain.accent': [0, D, D, D, D, D],
  'light.bounce': [0, D, D, D, D, D],
  'light.skyReflection': [0, D, D, D, D, D],
  // Minimal draws as Low does, one sample a pixel into the chain's own target (#1252). Straight to the
  // canvas it was four samples, and every shader of the world was built a second time for it at entry.
  'post.on': [true, true, true, true, true, true],
  // Every level has sun rays: Minimal and Low draw the sky's cheap form (src/fx/post/sunburst.ts).
  'post.shafts': [D, D, D, D, D, D],
  // Fog banks (src/world/weather/fogMap.ts): off at Minimal, one sample at Low, three above.
  'gfx.fogBanks': [0, 1, 2, 2, 2, 2],
  // Headlight cones in mist (src/vehicles/effects/cones.ts): off at Minimal.
  'light.headlightCones': [0, D, D, D, D, D],
  // Player's real-time headlight SpotLights (src/vehicles/effects/headlights.ts): off at Minimal,
  // Low and Medium on desktop, and off through High on mobile (MOBILE_PRESET_OVERRIDES), with both
  // SpotLights detached from the scene when off so ~65 lit shaders skip compiling and running them.
  'light.headlights': [false, false, false, true, true, true],
  // Other vehicles' headlights on the ground (src/vehicles/effects/pools.ts): only at Cinematic and
  // Ultra.
  'light.groundPools': [0, 0, 0, 0, D, D],
  // Steps a sky pixel takes through the planet's air (src/world/sky/planetaryAtmo.ts), read
  // only with sky.planetaryAtmo on. The sky covers the screen, so weak levels take few.
  'sky.atmoRaySteps': [4, 4, 6, 8, 10, 12],
  // Pre-marched 192x108 Hillaire Sky-View LUT (src/world/sky/SkyViewLut.ts): off on desktop by
  // default and enabled on Mobile Minimal..High (MOBILE_PRESET_OVERRIDES) so high-DPR mobile
  // sky scattering costs O(1) independent of display pixel ratio.
  'sky.viewLut': [0, 0, 0, 0, 0, 0],
  // Layers the aurora's shell is cut into (src/world/sky/ionosphere.ts): a sky pixel takes a step
  // for each one its ray crosses. Read only with sky.ionosphereAurora on and only on a night with
  // an aurora. Minimal and Low draw no aurora at all (AURORA_MIN_LEVEL, src/world/sky/aurora.ts).
  'sky.ionoLayers': [0, 0, 4, 6, 8, 8],
  // The volcanic skies over Fire (src/world/sky/volcanicNodes.ts, issue 1373): the plume's march steps,
  // each two or three 3D noise reads on the sky pixels the column covers. Minimal and Low take the flat
  // plume with none, and drop the forks, the fine lanes, the curls and the shafts. From Medium up the
  // counts are the ones the first version borrowed from sky.atmoRaySteps, so no level pays more.
  'sky.volcanicSteps': [0, 0, 6, 8, 10, 12],
  // Shafts in the planet's air (src/world/sky/atmoNodes.ts, issue 387): each step of a sky ray
  // under the cloud deck reads the land's shade at its two ends and, under cloud, the weather map
  // once: at most three texture reads a step on sky pixels (8 to 12 steps at High to Ultra on
  // desktop; Cinematic and Ultra only on phones at 8 to 10 steps). Default is 1.
  'sky.limbShafts': [0, 0, 0, D, D, D],
  // The arrival's cloud (src/vehicles/effects/Materialize.ts): the coarse cloud at Minimal, the full
  // one with its second layer of noise from High. The phone profile stops at the standard cloud.
  'materialize.detail': [0, 1, 1, 2, 2, 2],
  // The arrival's light on the ground round it: an added glow on a 13 by 13 quad that follows the
  // terrain. From High on desktop, as shipped, and from Medium on the phone profile (#1029).
  'materialize.groundFlash': [0, 0, 0, 1, 1, 1],
  'post.bloom': highOn,
  'post.heat': [0, 0, 0, 0, 0, 0],
  'post.temporal': [false, false, false, false, true, true],
  // Medium and High default to Zero-MRT TAAU at 0.75x with lighter volumetric clouds
  // (0.35x / 16 steps) while Cinematic and Ultra stay at native 1.0x and full 0.5x / 24 steps.
  'post.taauScale': [D, D, D, D, 1, 1],
  // The upscaler on a level that draws no effects: phones only, below (#1041).
  'post.upscaleAlone': [false, false, false, false, false, false],
  'post.ao': off4,
  // Screen-space contact shadows disabled across all tiers (#672: doubled over CSM under tires on slopes).
  'post.contact': [0, 0, 0, 0, 0, 0],
  'post.clouds': highOn,
  'post.cloudScale': [D, D, D, D, 0.5, 0.5],
  'post.cloudSteps': [D, D, D, D, 24, 24],
  // The cloud strata preview (post.cloudLook, issue 327): shadow samples a lit step takes toward
  // the sun. High takes two, as its clouds are the frame's dearest pass on the reference phone.
  'post.cloudLightTaps': [2, 2, 2, 2, 3, 3],
  // Cloud shape and self-shadow (#954, src/fx/post/cloudRelief.ts): only where a march has the steps to draw a shape in
  // the outline (OUTLINE_STEPS). In fewer it only makes today's outline thicker. The row also puts a change by hand,
  // which rebuilds the cloud pass, behind the settings veil.
  'post.cloudShape': [0, 0, 0, 0, D, D],
  // The see-through edge of a shaped cloud (#859): a row for the same reason, and read by nothing where there is no shape.
  'post.cloudSoftEdge': [D, D, D, D, D, D],
  // The see-through rim of the plain cloud (#1053): High's look, and read by nothing where a cloud has a shape. One value for
  // every level, for the same reason and because an automatic step down reads it live.
  'post.cloudThinEdge': [D, D, D, D, D, D],
  'post.cloudThinAir': [D, D, D, D, D, D],
  // Full-resolution high cloud layers inline +47 KB / +92 branches into the native fullscreen
  // composite shader; keep them in the sub-resolution cloud pass below Cinematic on desktop
  // and below Ultra on mobile (MOBILE_PRESET_OVERRIDES).
  'post.cloudHighRes': [false, false, false, false, D, D],
  'post.cloudChromaClamp': [false, false, false, D, D, D],
  'post.cloudAdaptive': [false, false, false, D, D, D],
  // Far cloud's new sample through the balanced 3x3 mean (issue 709). Desktop keeps the raw sample: at
  // 0.35 and 0.5 scale its history leaves no visible march pattern and far edges stay crisp (#556).
  'post.cloudFarSmooth': [D, D, D, D, D, D],
  // When Auto reduces post effects, smooth the quarter-resolution clouds (#709).
  'post.cloudUpsample': [0, 0, 0, 1, 1, 1],
  'post.cloudDetailFootprint': [0, 0, 0, 1, 1, 1],
  // The sky's own sun and the sunlit ground's light on the clouds (#1053, src/fx/post/cloudSun.ts): wherever a computer draws
  // the volumetric clouds. A change by hand rebuilds the cloud pass, so it is made behind the settings veil.
  'post.cloudSun': [0, 0, 0, D, D, D],
  'post.cloudGround': [0, 0, 0, D, D, D],
  // Cloud shadows on the ground (issue 386) follow the volumetric clouds they are cut from.
  'weather.cloudShadows': highOn,
  'post.flare': highOn,
  'post.motionBlur': highOn,
  'post.gi': [0, 0, 0, 0, 0, D],
  // Underwater murk focus (src/fx/post/PostChain.ts): a half-resolution pass while the camera is
  // in water. Enabled from High upward.
  'post.underwaterFocus': [0, 0, 0, D, D, D],
  'post.underwaterFocusScale': [0.25, 0.25, 0.25, 0.25, 0.5, 0.5],
  // Volumetric fog (src/fx/post/volumetricFog.ts, issue 328): a sub-resolution march through the
  // sun's shadow maps. Cinematic and Ultra only: High is over its GPU budget on the reference
  // phone (docs/PERFORMANCE-STANDARDS.md).
  'post.volumetricFog': off4,
  'post.volumetricFogSteps': [0, 0, 0, 0, 12, 16],
  'post.volumetricFogScale': [0.25, 0.25, 0.25, 0.25, 0.3, 0.35],
  // The froxel volume (src/fx/post/froxelFog.ts, issue 403): slabs of depth, with two cells across
  // the view per slab. 0 is off. High is 0 until it is measured on the reference phone, where High
  // is already over its GPU budget (docs/PERFORMANCE-STANDARDS.md).
  'post.froxelSlices': [0, 0, 0, 0, 48, 64],
  // Headlight beams summed along the line of sight (src/fx/post/beamSum.ts, issue 860): one strength at every
  // level, drawn only where the froxel volume is. Its phone row below holds them at 0.
  'post.beamSum': [D, D, D, D, D, D],
  // Land shadows (src/world/weather/terrainShade.ts, issue 357): mountains and volcanoes shade
  // the ground, the sea and what stands on them, one texture read in each lit surface. Off at
  // Minimal and Low, which draw no sun shadows at all. Default is 1.
  'light.landShadow': [0, 0, D, D, D, D],
  // Lava banks (src/world/terrain/lavaBanks.ts, issue 401; read only with lava.bankStyle on). The
  // scorch, glow and crust are in the ground's and the lava's own shaders at every level. The
  // stones (LavaBankRocks.ts) and the embers and fumes (LavaBankEmbers.ts) are extra draws: none
  // at Minimal and Low, fewer at Medium. Each is a share its shader or its count reads, so a
  // change of level builds nothing.
  'lava.bankRocks': [0, 0, 0.6, D, D, D],
  'lava.bankEmbers': [0, 0, 0.5, D, D, D],
  // The Chime's ash plates (src/world/chime, issue 1095). The figure is in the plate's own shader
  // at every level. Near the camera a second draw adds grains of ash: how many a plate, and how
  // many plates carry them at once. Both are instance counts, so a change of level builds
  // nothing. A starting guess, unmeasured on any device.
  'chime.ashGrains': [0, 0, 1200, 2500, 5000, 8000],
  'chime.grainPlates': [0, 0, 1, 2, 3, 4],
  // Shoreline granite boulders (src/world/terrain/ShoreBoulders.ts, issue 762): solid boulders
  // draw at every level; this is the share of the other boulders, wading stones and cobbles, and
  // the reach of the fine boulder form. Both set instance counts and block levels, so a change of
  // level builds nothing.
  'terrain.sierraShoreStones': [0.3, 0.5, 0.75, D, D, D],
  // Thin the cover near the granite shelf edges. No extra terrain shader.
  'terrain.benchGround': [0, 0, D, D, D, D],
  'terrain.sierraShoreNear': [15, 25, 40, D, D, D],
  // Ground cover. The numbers are Vegetation's COVER_LEVELS rows (src/world/terrain/groundcover.ts);
  // the shared amount, terrain.groundCover, is a world parameter and is not touched.
  'cover.density': [0, 0.3, 0.5, 0.8, 1, 1],
  'cover.reach': [0, 0.45, 0.6, 0.8, 1, 1],
  'cover.detail': [0, 12, 18, 24, 24, 40],
  // Alpine conifers (issue 762): full-detail trees nearest the camera, mesh trees out to the
  // mid reach, baked impostors beyond (src/world/terrain/conifers/coniferForest.ts).
  'trees.coniferHeroReach': [0, 16, 22, 28, 32, 40],
  'trees.coniferHeroCount': [0, 4, 6, 10, 12, 16],
  'trees.coniferMidReach': [60, 90, 110, 140, 170, 200],
  'trees.coniferDeepCrowns': [true, true, true, true, true, true],
  'trees.coniferImpostorViews': [3, 3, 3, 3, 3, 3],
  'trees.coniferPictureSheen': [0, 0, 0, 0, 0, 0],
  'cover.flowers': [0, 0.5, 1, 1, 1, 1],
  'cover.bend': [false, false, true, true, true, true],
  'cover.nightLife': [0, 0, 0.5, 0.75, 1, 1],
  // Ferns, low shrubs and forest litter (#762, only the glacial Alpine lake grows them): on top
  // of the flowers row, none at Low.
  'cover.undergrowth': [0, 0, 1, 1, 1, 1],
  // Where cover starts to thin with distance on the glacial Alpine lake (#762), as a share of reach.
  'cover.lakeThin': [0.5, 0.5, 0.62, 0.7, 0.72, 0.72],
  // Subalpine and tree-limit turf, cushions and willow on the Alpine lake world (#762), on top of
  // the undergrowth row.
  'cover.tundra': [0, 0, 1, 1, 1, 1],
  'gfx.driverTrailReach': [0, 55, 75, 95, D, D],
  // Tyre marks: none at Minimal, shorter lived at Low (src/vehicles/effects/markParams.ts).
  'gfx.tyreMarks.strength': [0, D, D, D, D, D],
  'gfx.tyreMarks.life': [0.4, 0.6, D, D, D, D],
  // Weather-coupled snowfall track refill and rim slumping (#1473): Medium and above.
  'gfx.tyreMarks.snowRefill': [0, 0, D, D, D, D],
  // Less frequent, longer sheets at low budgets. Fine spray spends the remaining samples.
  'fx.snowWakeDensity': [.3, .45, .65, .85, D, D],
  // Sun-driven microfacet snow crystal glints (#1473, terrain/sastrugi.ts): Desktop High+ and
  // Mobile Cinematic/Ultra (MOBILE_PRESET_OVERRIDES keeps lean mobile shaders compile-untouched).
  'terrain.snowSunGlints': [0, 0, 0, D, D, D],
  'terrain.seaIceGlint': [1, 1, 1, 1, 1, 1],
  // Dust devils on Mars (src/world/weather/dustDevils.ts, issue 486): at most this many, one
  // instanced draw for all of them. None at Minimal and Low.
  'weather.dustDevilCount': [0, 0, 2, 3, D, D],
  'weather.spindrift': [0, 0, 0, D, D, D],
  // Bufferless wind-transport sand gusts on Desert and Mars (src/world/weather/SandGusts.ts, #1430):
  // zero per-frame JS uploads, zero fragment samplers. Light at Desktop Medium, full from High; off on Mobile <= Medium.
  'weather.sandGusts': [0, 0, 1, D, D, D],
  // Mars pebbles and cobbles (issue 486 Phase 2, src/world/terrain/MarsPebbles.ts): none at
  // Minimal and Low; two draws from Medium, more and farther each level up.
  'terrain.marsPebbleReach': [0, 0, 30, 40, 50, 60],
  'terrain.marsPebbleShare': [0, 0, 0.5, 0.7, 1, 1],
  'terrain.marsPebbleBudget': [0, 0, 600, 1200, 2400, 3600],
  // The native plants of Fire's obsidian country (issue 864, src/world/terrain/obsidianFlora/): how far and how many triangles.
  'flora.obsidianReach': [60, 80, 110, 140, 170, 200],
  'flora.obsidianBudget': [12000, 25000, 45000, 90000, 130000, 180000],
  // Mars Phase 2 (issue 486): the sky's thin ice wisps on Mars (src/world/sky/marsSky.ts). A few noise
  // lookups on sky pixels above the horizon, on Mars only; none at Minimal and Low.
  'sky.marsWispsDrawn': [0, 0, D, D, D, D],
  // World arch (#993, src/world/arch/FarView.ts): how the other world in the opening is produced. 0 painted
  // once as three layers by distance, 1 a small picture redrawn about ten times a second, 2 one redrawn every frame.
  // Nothing is generated or drawn until a player is near the arch and looking at it.
  'arch.farView': [0, 0, 1, 1, 2, 2],
  // The widest the redrawn picture is made, pixels (half of it at the low rate). No more of it is drawn than the opening covers on screen.
  'arch.farPixels': [512, 512, 512, 512, 512, 512],
  // How the painted far view is painted: through four samples a pixel (6 MB held while painting, then freed).
  'arch.farPaint': [1, 1, 1, 1, 1, 1],
  // Cave glow worms (issue 1003, src/world/terrain/caves/glowWorms/): the share of a colony's lights
  // drawn, the share of their silk drawn, and whether still water reflects them.
  // Counts and visibility only: a change of level builds nothing.
  'gfx.glowWormShare': [0.25, 0.35, 0.6, 0.8, D, D],
  'gfx.glowWormSilk': [0, 0, 0.6, D, D, D],
  'gfx.glowWormMirror': [0, 0, D, D, D, D],
}
export const PRESET_IDS: readonly string[] = Object.freeze(Object.keys(PRESET_TABLE))
/**
 * Mobile and tablet overrides on top of PRESET_TABLE. Every key not listed here inherits its
 * Desktop PRESET_TABLE row unchanged. On a Galaxy Z Fold8 in Chrome at sustained thermal status 2
 * (461 MHz GPU, 3 to 4 December 2026, docs/research/fold-frame-rate.md), volumetric clouds cost
 * 5.9 ms GPU at High, so Mobile High uses the procedural sky dome clouds and introduces volumetric
 * raymarched clouds at Cinematic and Ultra.
 */
const MOBILE_PRESET_OVERRIDES: Readonly<Record<string, PresetRow>> = {
  'gfx.lateShaders': [D, D, D, D, D, D],
  // A phone keeps the per-pixel caustics at every level: no extra pass, no extra texture (#1469).
  'water.causticMap': [0, 0, 0, 0, 0, 0],
  'water.wakeCaustics': [0, 0, 0, 0, 0, 0],
  // A phone keeps its glow worms at every level: a thinner sky, reflected in water from Medium
  // as on a desktop (half the picture is in the water), with less silk.
  'gfx.glowWormShare': [0.2, 0.3, 0.45, 0.6, 0.8, D],
  'gfx.glowWormSilk': [0, 0, 0.6, 0.6, 0.8, D],
  // The full arrival cost a phone at High 2.2 ms a frame under 4x CPU throttling; its light on the
  // ground is one added quad, so a phone's arrival no longer stands in an unlit patch (#1029).
  'materialize.detail': [0, 1, 1, 1, 1, 1],
  'materialize.groundFlash': [0, 0, 1, 1, 1, 1],
  'gfx.shadowQuality': [0, 0, 1, 1, 2, 2],
  'gfx.vehicleShading': [0, 0, 2, 2, 2, 3],
  'gfx.ddgi': [0, 0, 0, 0, 0, 0],
  'vehicle.detailNear': [25, 25, 35, 50, 70, 90],
  'vehicle.shadowFar': [0, 0, 25, 35, 55, 80],
  'vehicle.groundShade': [0, 0, 0.67, 0, 0, 0],
  // No further than conifers had before #1007, until a phone has measured more.
  'light.plantShadowReach': [50, 50, 50, 50, 75, 75],
  'lava.particleBudget': [180, 480, 720, 1000, 1600, 2400],
  'water.rippleSize': [64, 64, 64, 96, 128, 128],
  'water.rippleIsotropic': [false, false, false, false, false, false],
  'water.meniscus': [0, 0, 0, 0, 0, 0],
  'water.splashSheets': [false, false, false, false, false, false],
  'water.seabedLife': [0, 0, 0.25, 0.35, 0.55, D],
  'fauna.range': [0.35, 0.45, 0.6, 0.8, 1, 1],
  'murmur.birds': [400, 800, 1500, 2500, 4000, 6000],
  'fauna.residentNear': [0, 0, 0, 8, 12, 16],
  'fauna.residentMid': [10, 14, 20, 30, 42, 55],
  'flora.badlandsTriangles': [8000, 14000, 24000, 36000, 60000, 90000],
  'flora.badlandsReach': [0.45, 0.5, 0.6, 0.75, 0.9, 1],
  'water.whaleSharkDrawn': [0, 0, 2, 4, 6, 6],
  'water.whaleSharkNear': [0, 0, 0, 40, 60, 60],
  'water.whaleSharkMid': [90, 90, 90, 120, 160, 160],
  'water.floeNear': [0, 0, 0, 60, 120, 200],
  'water.floeMid': [100, 120, 160, 240, 400, 600],
  'water.whaleSharkFar': [220, 220, 220, 260, 320, 320],
  'water.whaleSharkBubbles': [0, 0, 0, 0.34, 1, 1],
  'water.skyFloor': [0, 0, 1, 1, 1, 1],
  'water.skyFloorDetail': [0, 0, 0, 1, 1, 1],
  'water.skyFloorLights': [80, 110, 140, 180, D, D],
  // Phone Cinematic takes phone High's grid spacing (#1047, owner 24 December 2026): the finer grid cost
  // a Pixel 11 Pro about 3.2 ms a frame, and a drive on High's terrain values showed no pop.
  'terrain.clipmapSpacing': [4, 4, 2, 2, 2, 0.5],
  'terrain.lodRadius': [32, 32, 32, 32, 48, 80],
  'terrain.lodMaxStep': [0, 0, 64, 64, 32, 16],
  // Phones keep 1 m finest far terrain from Medium upward so mountains never pop at the 120 m
  // clipmap handoff; spherical overHorizon culling in RtinTerrain keeps drawn chunks and triangles
  // within budget at world.curve = 0.75 (#762).
  'terrain.rtinFinest': [4, 2, 1, 1, 1, 1],
  'terrain.rtinPixels': [2.5, 2.0, 1.5, 1.15, 1.0, 1.0],
  'terrain.microDisplacementScale': [0, 0, 0, 0, 0, 0.65],
  'terrain.cliffGeologyDetail': [0, 0, 0, 1, 2, 2],
  // On a Pixel 11 Pro with rock filling the picture (issue 898, 24 December 2026) the broken beds cost at least 1.06 ms of
  // GPU time at High and 0.30 ms at Medium. Not measured since each bed term came to be worked out once a pixel.
  'terrain.bedBreakup': [0, 0, 0, 0, D, D],
  // Keep Mobile Minimal..High lean terrain shaders compile-untouched (#1473).
  'terrain.snowSunGlints': [0, 0, 0, 0, D, D],
  'fx.snowWakeDensity': [.25, .35, .5, .65, .8, D],
  // The tilted highlight costs 0.41 ms per frame on the Pixel (#1509).
  'terrain.seaIceGlint': [0, 0, 0, 0, 0, 0],
  'sky.atmoRaySteps': [4, 4, 4, 6, 8, 10],
  'sky.viewLut': [1, 1, 1, 1, 0, 0],
  'sky.ionoLayers': [0, 0, 3, 4, 6, 8],
  // A phone's plume never took more than 8 steps (issue 1373).
  'sky.volcanicSteps': [0, 0, 4, 6, 8, 8],
  // Minimal has the chain on a phone, for its upscaler (#1041).
  'post.on': [true, true, true, true, true, true],
  'post.temporal': [false, false, false, false, false, true],
  'post.taauScale': [0.65, 0.7, 0.75, 0.85, 0.85, 0.9],
  // Minimal and Low draw no effects, and used to ignore the row above and shade the whole canvas:
  // on a Pixel 11 Pro a chosen Low cost 2.4 ms more than Medium (#1041).
  'post.upscaleAlone': [true, true, false, false, false, false],
  'post.ao': [0, 0, 0, 0, 0, D],
  'post.contact': [0, 0, 0, 0, 0, D],
  'post.clouds': [0, 0, 0, 0, D, D],
  'post.cloudScale': [0.25, 0.25, 0.25, 0.25, 0.25, 0.35],
  'post.cloudSteps': [12, 12, 12, 12, 12, 16],
  'post.cloudLightTaps': [2, 2, 2, 2, 2, 3],
  // No phone level takes the steps a cloud's shape needs (OUTLINE_STEPS).
  'post.cloudShape': [0, 0, 0, 0, 0, 0],
  // The owner chose the soft rim for High on computers (#1053). Phones march plain clouds at Cinematic and Ultra and keep them as they were.
  'post.cloudThinEdge': [0, 0, 0, 0, 0, 0],
  'post.cloudThinAir': [0, 0, 0, 0, 0, 0],
  'post.cloudHighRes': [false, false, false, false, false, D],
  'post.cloudChromaClamp': [false, false, false, false, D, D],
  'post.cloudAdaptive': [false, false, false, false, D, D],
  // Issue 709: the phone marches cloud coarsely (Cinematic a quarter resolution and twelve steps, Ultra
  // 0.35 and sixteen), where the raw 2x2 phases crawled across every cloud. With the mean, thin-cloud
  // flashes fell from 0.33% to 0.002% at Cinematic and 0.12% to 0.015% at Ultra (emulated phone, 15 December).
  'post.cloudFarSmooth': [D, D, D, D, 1, 1],
  // Keep the current phone filters until measured on the reference device.
  'post.cloudUpsample': [0, 0, 0, 0, 0, 0],
  'post.cloudDetailFootprint': [0, 0, 0, 0, 0, 0],
  // The clouds' two lights (#1053) are for computers: their cost on a phone has not been measured.
  'post.cloudSun': [0, 0, 0, 0, 0, 0],
  'post.cloudGround': [0, 0, 0, 0, 0, 0],
  'weather.cloudShadows': [0, 0, 0, 0, D, D],
  'post.motionBlur': [0, 0, 0, 0, 0, D],
  // Underwater murk focus: off on Mobile High so High drops 3 focus passes and shares
  // Mobile Medium's post graph shape without focus pipeline rebuilds (#445, #151).
  'post.underwaterFocus': [0, 0, 0, 0, D, D],
  'post.volumetricFog': [0, 0, 0, 0, 0, 0],
  // Mobile froxel volume budget: 32 slices (64x36x32 = 73k cells) at Cinematic and 40 at Ultra,
  // 3.4x lighter than Desktop's 48-slice atlas while keeping smooth volumetric headlight beams.
  'post.froxelSlices': [0, 0, 0, 0, 32, 40],
  // Phones and tablets keep the volume's own beams: the owner chose the summed ones from desktop pictures (#860).
  'post.beamSum': [0, 0, 0, 0, 0, 0],
  // Mobile real-time player headlights: Cinematic and Ultra only (SpotLights detached from scene
  // at Minimal, Low, Medium and High so mobile cold-entry shaders and pixels stay lean).
  'light.headlights': [false, false, false, false, true, true],
  // Issue 445: a phone's High was carrying beta previews the desktop table places there, and its
  // Medium saved almost nothing over High, so a level drop bought no headroom for resolution.
  // Shafts in the planet's air: at most three texture reads per sky ray step (up to 24 to 30 reads
  // at 8 to 10 steps). Cinematic and Ultra only.
  'sky.limbShafts': [0, 0, 0, 0, D, D],
  // Mountains shading the world: from High, so Medium is cheaper than High in every lit pixel.
  'light.landShadow': [0, 0, 0, D, D, D],
  // Sun rays (the mask, the march and their composite): none at Medium.
  'post.shafts': [D, D, 0, D, D, D],
  'lava.bankRocks': [0, 0, 0.45, 0.7, D, D],
  'lava.bankEmbers': [0, 0, 0.35, 0.6, D, D],
  'chime.ashGrains': [0, 0, 0, 1200, 2500, 4000],
  'chime.grainPlates': [0, 0, 0, 1, 2, 3],
  'terrain.sierraShoreStones': [0.2, 0.3, 0.38, 0.6, 0.85, D],
  'terrain.sierraShoreNear': [0, 10, 20, 30, 45, D],
  'cover.density': [0, 0.2, 0.35, 0.45, 0.65, 1],
  'cover.reach': [0, 0.35, 0.45, 0.55, 0.7, 1],
  'cover.detail': [0, 10, 12, 14, 24, 32],
  // Phones lean on impostors early: Medium skips hero detail layers (#1193) because stacking 5k-tri
  // alpha-cutout detail meshes on the nearest firs in a dense wood adds up to 6.6 screens of
  // punch-through overdraw right in front of the camera on Pixel 11 Pro Medium.
  'trees.coniferHeroReach': [0, 0, 0, 16, 20, 24],
  'trees.coniferHeroCount': [0, 0, 0, 4, 6, 8],
  // Medium 42 m (was 50). On a Pixel 11 Pro at Medium, impostors beyond 30 m and no hero trees saved 1.77 ms (Factory, 19 Dec 2026);
  // trimming 50 -> 42 m cuts the alpine-drive grove peak (24 mid trees / 73k alphaToCoverage tris) without losing near-camera silhouettes.
  'trees.coniferMidReach': [40, 42, 42, 75, 90, 110],
  // Phones keep the hero conifer at its earlier triangle count.
  'trees.coniferDeepCrowns': [false, false, false, false, false, false],
  // Two baked views per distant conifer pixel on phones: four texture reads instead of six
  // (Pixel 11 Pro run 3, Medium GPU over budget).
  'trees.coniferImpostorViews': [2, 2, 2, 2, 2, 2],
  // Against each kind's own mesh at 41 and 75 m (#1498).
  'trees.coniferPictureSheen': [0.25, 0.25, 0.25, 0.25, 0.25, 0.25],
  'cover.flowers': [0, 0.25, 0.45, 0.6, 0.85, 1],
  'cover.undergrowth': [0, 0, 0.42, 0.7, 0.85, 1],
  'cover.lakeThin': [0.5, 0.5, 0.55, 0.62, 0.68, 0.72],
  'cover.tundra': [0, 0, 0.4, 0.7, 0.85, 1],
  // Dust devils on Mars: from High on a phone, one level later than on a desktop.
  'weather.dustDevilCount': [0, 0, 0, 2, 3, D],
  'weather.spindrift': [0, 0, 1, 1, 1, 1],
  'weather.sandGusts': [0, 0, 0, 1, 1, D],
  // Mars pebbles: High on the reference phone is already over its GPU budget, so none below Cinematic.
  'terrain.marsPebbleReach': [0, 0, 0, 0, 40, 50],
  'terrain.marsPebbleShare': [0, 0, 0, 0, 0.7, 1],
  'terrain.marsPebbleBudget': [0, 0, 0, 0, 1200, 2400],
  // World arch far view: painted once on every phone level; a phone never redraws a second world each frame.
  'arch.farView': [0, 0, 0, 0, 0, 0],
  // And paints it the light way: one sample in a larger picture, 2.6 MB while painting, under a phone's 16 MB.
  'arch.farPaint': [0, 0, 0, 0, 0, 0],
  'flora.obsidianReach': [50, 60, 80, 110, 140, 170],
  'flora.obsidianBudget': [8000, 14000, 25000, 40000, 70000, 110000],
}
function legacyTerrainPreset(id: string): boolean {
  return !adaptiveTerrainDetail.value && (id === terrainLodRadius.def.id || id === terrainLodMaxStep.def.id)
}
/** A level's own value for a parameter in the table, or undefined where the level keeps the parameter's default. */
export function presetCell(id: string, level: QualityLevel, profile: QualityProfile = resolvedQualityProfile()): ParamValue | undefined {
  const row = profile === 'mobile' ? MOBILE_PRESET_OVERRIDES[id] ?? PRESET_TABLE[id] : PRESET_TABLE[id]
  const cell = row?.[level]
  return cell === D ? undefined : cell
}
/**
 * The values a level sets, for the parameters registered so far. A module that loads later
 * registers its parameters later; the controller applies those when they appear.
 */
export function presetFor(level: QualityLevel, profile: QualityProfile = resolvedQualityProfile()): Record<string, ParamValue> {
  const out: Record<string, ParamValue> = {}
  const mobile = profile === 'mobile'
  for (const id of PRESET_IDS) {
    const def = params.get(id)?.def
    if (!def || def.scope !== 'client') continue
    const cell = (mobile ? MOBILE_PRESET_OVERRIDES[id] ?? PRESET_TABLE[id] : PRESET_TABLE[id])[level]
    out[id] = cell === D || legacyTerrainPreset(id) ? def.default : cell
  }
  return out
}

export interface CapabilityHints { memoryGB?: number; adapter?: 'available' | 'missing' | 'fallback'; maxTextureDimension2D?: number }
export interface Capability { /** First-visit level. */ start: QualityLevel; /** Highest level automatic climbs may reach. */ ceiling: QualityLevel }
/**
 * What the graphics stack can do, never what kind of device it is: no user agent or touch
 * test. A software adapter or the WebGL 2 path starts at Medium or below and automatic
 * climbs stop at Medium; players may choose higher levels manually. Startup revalidation
 * may lower a saved choice again. Everything else may reach Ultra; the first visit
 * starts at High, or Medium on a small texture limit or two gigabytes of memory, and the
 * governor moves from there on measured frames.
 */
export function assessCapability(hints: CapabilityHints): Capability {
  if (hints.adapter === 'fallback') return { start: 0, ceiling: 2 }
  if (hints.adapter === 'missing') return { start: 2, ceiling: 2 }
  if ((hints.memoryGB !== undefined && hints.memoryGB <= 2) || (hints.maxTextureDimension2D !== undefined && hints.maxTextureDimension2D < 8192)) return { start: 2, ceiling: 5 }
  return { start: 3, ceiling: 5 }
}
/** First-visit starting level: desktops start at capability.start (High), phones and tablets start at Medium (2) or lower while keeping their ceiling. */
export function defaultStartLevel(capability: Capability, deviceClass: DeviceClass = deviceClassSync()): QualityLevel {
  return deviceClass === 'desktop' ? capability.start : Math.min(capability.start, 2) as QualityLevel
}
/** Three-step capability for the vehicle lab page. The game uses assessCapability. */
export function classifyDevice(hints: CapabilityHints & { userAgent?: string; touchPoints?: number }): 0 | 1 | 2 { return legacyTier(assessCapability(hints).start) }
export const LOAD_KEY = 'mira.loading.level'
/** Keys of the three-tier settings, read once for migration and then removed. */
export const LEVEL_KEY = 'mira.graphics.level'
export const MANUAL_KEY = 'mira.graphics.manual'
export const STATE_KEY = 'mira.quality.v2'
/** Tests and scripts build the controller without a page, which then counts as in view. */
const pageHidden = () => typeof document !== 'undefined' && document.hidden
type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
function storageRead(storage: StorageLike | null, key: string): string | null { try { return storage?.getItem(key) ?? null } catch { return null } }
function storageWrite(storage: StorageLike | null, key: string, value: string | null) { try { if (value === null) storage?.removeItem(key); else storage?.setItem(key, value) } catch { /* Private mode may reject storage writes. */ } }
/** An unfinished previous load starts this one a level lower, and again for repeated failures. */
export function beginLoad(storage: StorageLike | null, wanted: QualityLevel): QualityLevel {
  const pending = storageRead(storage, LOAD_KEY)
  const level = pending === null ? wanted : Math.min(wanted, Math.max(0, levelNumber(Number(pending)) - 1)) as QualityLevel
  storageWrite(storage, LOAD_KEY, String(level))
  return level
}
export function finishLoad(storage: StorageLike | null) { storageWrite(storage, LOAD_KEY, null) }
export interface SavedQuality { level: QualityLevel; auto: boolean; pinned: boolean; overrides: Record<string, ParamValue>
  /** Auto dropped to this level, and it is below this device's normal start (#1226). Absent in a save from before that. */
  dropped?: boolean
  /** The lowest level whose load did not finish on this device. No recovery starts at it or above (#1226). */
  crashed?: QualityLevel
}
/**
 * The level this device settled on, with the player's fine-tuning. Falls back to the settings
 * of the three earlier tiers (0, 1, 2 become Minimal, Medium, Cinematic), and to nothing when
 * storage is empty, unreadable or corrupt.
 */
export function loadSavedQuality(stores: ReadonlyArray<StorageLike | null>): SavedQuality | null {
  for (const store of stores) {
    const text = storageRead(store, STATE_KEY)
    if (text === null) continue
    try {
      const raw = JSON.parse(text) as Partial<SavedQuality> | null
      if (!raw || typeof raw.level !== 'number' || !Number.isFinite(raw.level)) continue
      const overrides: Record<string, ParamValue> = {}
      if (raw.overrides && typeof raw.overrides === 'object') for (const id of PRESET_IDS) {
        const value = (raw.overrides as Record<string, unknown>)[id]
        if (typeof value === 'number' && Number.isFinite(value) || typeof value === 'boolean') overrides[id] = value
      }
      return { level: levelNumber(raw.level), auto: raw.auto !== false, pinned: raw.pinned === true, overrides,
        ...(typeof raw.dropped === 'boolean' ? { dropped: raw.dropped } : {}), ...(typeof raw.crashed === 'number' && Number.isFinite(raw.crashed) ? { crashed: levelNumber(raw.crashed) } : {}) }
    } catch { /* Corrupt state is treated as absent. */ }
  }
  for (const store of stores) {
    const old = storageRead(store, LEVEL_KEY)
    if (old === null || !Number.isFinite(Number(old))) continue
    return { level: ([0, 2, 4] as const)[Math.max(0, Math.min(2, Math.round(Number(old))))], auto: true, pinned: storageRead(store, MANUAL_KEY) !== null, overrides: {} }
  }
  return null
}
export function saveQuality(storage: StorageLike | null, state: SavedQuality) { storageWrite(storage, STATE_KEY, JSON.stringify(state)) }

/**
 * The original whole-level monitor: ignore hidden tabs and startup, then require four
 * consecutive two-second slow windows. QualityController now uses QualityGovernor; this
 * stays exported for callers that want the plain level drop.
 */
export class FrameBudgetMonitor {
  private warmup = 0
  private elapsed = 0
  private frames = 0
  private slow = 0
  private cooldown = 0
  sample(frameMs: number, visible = true, minimumFps = 28): boolean {
    if (!visible || !Number.isFinite(frameMs) || frameMs <= 0 || frameMs > 1000) { this.elapsed = this.frames = this.slow = 0; return false }
    this.warmup += frameMs
    if (this.warmup < 5000) return false
    if (this.cooldown > 0) { this.cooldown -= frameMs; return false }
    this.elapsed += frameMs; this.frames++
    if (this.elapsed < 2000) return false
    const fps = this.frames * 1000 / this.elapsed
    this.slow = fps < minimumFps ? this.slow + this.elapsed : 0
    this.elapsed = this.frames = 0
    if (this.slow < 8000) return false
    this.slow = 0; this.cooldown = 15000
    return true
  }
}
export interface LoadProgress { phase: 'device' | 'physics' | 'renderer' | 'world' | 'terrain' | 'ready'; progress: number; elapsedMs: number }
export let loadingProgress: LoadProgress = { phase: 'device', progress: 0, elapsedMs: 0 }
export function reportLoading(phase: LoadProgress['phase'], progress: number) {
  loadingProgress = { phase, progress: Math.max(loadingProgress.progress, progress), elapsedMs: performance.now() }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('mira:loading', { detail: loadingProgress }))
}
// ---------------------------------------------------------------------------------------
// Governor. Inside a level it sheds cost in steps that create no pipelines: the post
// budget fades, then resolution drops twice. Under continued pressure it gives up the
// level. The decision logic has no DOM or renderer dependency, so synthetic frame traces
// drive it in tests. QualityController feeds it real frames and applies its choices.
// ---------------------------------------------------------------------------------------

/** Automatic quality. Off keeps each level's fixed budget; only the load crash fallback remains. */
export const autoQuality = defineParam({ id: 'gfx.auto', label: 'Automatic quality', group: 'Graphics', scope: 'client', default: true })
/** Optional 60 FPS power-saver cap. Off by default so native refresh rates (such as 120 Hz ProMotion) run unrestricted. */
export const fpsCap60 = defineParam({ id: 'gfx.cap60', label: '60 FPS power saver', group: 'Graphics', scope: 'client', default: false, hidden: true })
/**
 * The frame-rate cap by device class (updated 8 December 2026): all devices default to 60 frames
 * a second for thermal headroom and consistent pacing, with 30, 90 and Max (0, display maximum)
 * available when the player explicitly chooses them.
 */
export function defaultFrameCap(deviceClass: DeviceClass = deviceClassSync()): number { return deviceClass === 'desktop' ? 60 : 60 }
/** The choices the Settings and Performance controls offer, in Hz; 0 is the display's maximum. */
export const FRAME_CAP_CHOICES = [30, 60, 90, 0] as const
/**
 * In play, draw at most this many frames a second; 0 is the display's own rate. The governor
 * targets the cap too, so capped frames count as headroom, not as a slow device. Kept on the
 * device (FRAME_CAP_KEY). The older gfx.cap60 switch still means 60 where it was left on.
 */
export const frameCap = defineParam({ id: 'gfx.frameCap', label: 'Frame rate cap (Hz, 0 display maximum)', group: 'Graphics', scope: 'client', default: defaultFrameCap(), min: 0, max: 240, step: 1 })
export const FRAME_CAP_KEY = 'mira.graphics.frameCap'
/** The cap in force from the settings, in Hz; 0 for none. The ?frameCap=30 switch is applied by effectiveFrameCapHz(). */
export function frameCapHz(): number { const hz = Number(frameCap.value); return hz > 0 ? hz : fpsCap60.value ? 60 : 0 }
/** The active frame-rate cap in Hz, including the ?frameCap=30 field switch; 0 for none. */
export function effectiveFrameCapHz(): number { return flashSwitches.frameCap30 ? 30 : frameCapHz() }
/** The shortest frame interval the loop allows under the cap, in ms; 0 for no cap. Half a millisecond under, so a frame is never a whole vsync late. */
/**
 * The loop draws on the first animation frame at or past this interval since the last draw. A tenth
 * under the cap, so an animation frame that lands a hair early (16.1 ms for a 60 cap on a 120 Hz
 * display) still draws instead of waiting a whole extra frame; the display's vsync does the fine
 * pacing. The governor's target is the cap itself (QualityGovernor.capMs), not this threshold.
 */
export function frameCapMs(hz = frameCapHz()): number { return hz > 0 ? 1000 / hz * 0.9 : 0 }
/**
 * The highest render scale the governor may climb to on its own, as a pixel ratio; the display's
 * own ratio still caps it. 1.5 on phones and tablets (thermal-safe climbing holds phones at <= 1
 * once warm at thermalHoldAt, while cool fillrate-rich GPUs can climb to 1.25 or 1.5), 2 on desktops.
 */
export function defaultMaxPixelRatio(deviceClass: DeviceClass = deviceClassSync()): number { return deviceClass === 'desktop' ? 2 : 1.5 }
export const maxPixelRatio = defineParam({ id: 'gfx.maxPixelRatio', label: 'Highest automatic render scale (pixel ratio)', group: 'Graphics', scope: 'client', default: defaultMaxPixelRatio(), min: 0.6, max: 3, step: 0.05 })
export const MAX_RATIO_KEY = 'mira.graphics.maxPixelRatio'
/**
 * Let the governor act on the host's thermal status (core/thermal.ts) where a native shell
 * reports one: no level climbs while the device is warm, a level down when it turns severe.
 * Does nothing in a plain browser, which has no thermal API. Added 3 December 2026.
 */
export const thermalGuard = defineParam({ id: 'gfx.thermalGuard', label: 'Step down when the device is hot', group: 'Graphics', scope: 'client', default: true })
export const entrySliceMs = defineParam({ id: 'gfx.entrySliceMs', label: 'World entry work per slice (ms)', group: 'Graphics', scope: 'client', default: 80, min: 8, max: 250, step: 1 })
export const lobbyWorldPreload = defineParam<boolean>({
  id: 'gfx.lobbyWorldPreload', label: 'Prepare world shaders in the galaxy lobby', group: 'Graphics',
  scope: 'client', default: false,
})
export const lobbyVehiclePreload = defineParam<boolean>({
  id: 'gfx.lobbyVehiclePreload', label: 'Prepare vehicles in the galaxy lobby', group: 'Graphics',
  scope: 'client', default: false,
})
/**
 * #904. Keep each planet's pipeline requests on the device, and hand them to the browser at the
 * next tap on it, so they are built during the dive instead of after the world is (keptPipelines.ts).
 * Nothing is drawn and the entry still waits for every pipeline. Read once at start; ?tapPipes=1 and
 * ?tapPipes=0 decide it for a visit. Off on both channels while it is measured.
 */
export const entryTapPipelines = defineParam<boolean>({
  id: 'gfx.entryTapPipelines', label: 'Start building a world\'s shaders at the tap (after a reload)', group: 'Graphics',
  scope: 'client', default: false,
})
/** Whether every entry works as `entryLateShaders` says, on both channels: the one place to turn it off (#1477). */
export const LATE_SHADERS = true
/**
 * #1477. Shaders of things nobody sees from the landing (finds and pools deep in caves, the thinning edge of far plants and
 * stones) are asked for last under the entry's cover, and the entry does not wait for them. Off, the covered sweep
 * includes distant scenery and parked vehicles. During play nothing visible may be built, a
 * warm-up costs at most one skipped refresh (36 ms), and never two in adjacent frames.
 * Read at each entry; ?lateShaders=0 and ?lateShaders=1 decide it for a visit.
 */
export const entryLateShaders = defineParam<boolean>({
  id: 'gfx.lateShaders', label: 'Build shaders nobody sees at the landing last, without waiting', group: 'Graphics',
  scope: 'client', default: LATE_SHADERS,
})
export function useLateShaders(): boolean {
  return flashSwitches.lateShaders === null ? entryLateShaders.value : flashSwitches.lateShaders === 1
}
/** #1477. Metres: things that stand this far from the landing, and are not in the picture there, are prepared last too. Two seconds at the fastest vehicle's 112 m/s. */
export const entryFarAway = defineParam({
  id: 'gfx.lateFar', label: 'Distance from which unseen things are prepared last (m)', group: 'Graphics',
  scope: 'client', default: 224, min: 150, max: 2000, step: 1,
})
const MANUAL_POST_IDS = ['post.bloom', 'post.shafts', 'post.flare', 'post.ao', 'post.contact', 'post.clouds', 'post.motionBlur', 'post.gi', 'post.heat', 'post.temporal'] as const

export type RungKind = 'post' | 'resolution' | 'terrain'
/**
 * Effective render settings at one rung. pixelRatio already includes the display cap. `post`
 * is the post-effects budget: 1 full, 0 faded out, always 0 when no post chain is active.
 * `taauScale` is set when live dynamic TAAU scaling is active, sliding internal scene scale
 * before shrinking output pixelRatio.
 * Shading, particles and shadows are the level's values, repeated here for diagnostics.
 */
export interface RungSettings { kind: RungKind | 'base'; pixelRatio: number; vehicleShading: number; particles: number; shadows: number; post: number; terrainRadius?: number; taauScale?: number }
/**
 * Dynamic TAAU internal scene render scale shed steps, richest first. Kept at or above
 * TAAU_SCALE_FLOOR so temporal reconstruction stays sharp; below this the governor falls
 * back to pixelRatio.
 */
export const TAAU_SCALE_LADDER = [0.85, 0.75, 0.65, 0.55] as const
export const TAAU_SCALE_FLOOR = 0.65
/**
 * Lower TAAU internal scale floor when the player drives a high-DPR output canvas (>= 1.75x,
 * such as 75% to 100% native on a 2.6x to 3x phone). At 2.625x native, 0.55x internal still
 * shades ~1.44x effective DPR into the full native TAAU history buffer while cutting scenePass
 * pixel fill by 2.4x versus fixed 0.85x.
 */
export const TAAU_HIGH_DPR_FLOOR = 0.55
/** The preset's starting TAAU internal render scale for a level and profile. */
export function presetTaauScale(level: QualityLevel, profile: QualityProfile = resolvedQualityProfile()): number {
  const cell = presetCell('post.taauScale', level, profile) ?? PRESET_TABLE['post.taauScale'][level]
  const raw = cell === D ? Number(params.get('post.taauScale')?.def.default ?? 0.75) : Number(cell)
  return Math.max(0.5, Math.min(1, Math.round((Number.isFinite(raw) ? raw : 0.75) * 20) / 20))
}
/**
 * The resolution axis, as pixel ratios from the richest down, the same for every level: the
 * governor climbs and sheds along it when render resolution is Auto. Its top is the display's
 * ratio capped by gfx.maxPixelRatio; a level says where it starts (LEVELS[].pixelRatio).
 */
export const RESOLUTION_LADDER = [2, 1.5, 1.25, 1, 0.85, 0.7, 0.6] as const
/**
 * The lowest pixel ratio the governor sheds to on a phone or tablet (issue 445). Pixel ratios are
 * in CSS pixels: on a display of ratio 2.6 to 3, the axis's own floor of 0.6 is a fifth of the
 * panel's resolution each way, 4 to 5% of its pixels, and the owner's phone was driven there and
 * left there. Below this a phone drops a level instead: a level sheds real work, and what it
 * draws stays readable.
 */
export const MOBILE_RESOLUTION_FLOOR = 0.8
/**
 * Render pixels a phone or tablet may draw at each level, in megapixels of the output buffer (#810).
 * Pixel ratios alone do not bound the buffer: an unfolded Galaxy Fold's inner screen is about twice
 * a phone's CSS area, so a Medium boost to 1.5 drew about 1.8 MP on a phone GPU. On a Pixel 11 Pro a
 * 0.75 render scale saved 3.09 ms. On the mobile profile the governor's highest ratio for a level is
 * lowered until the buffer fits, never below MOBILE_RESOLUTION_FLOOR. Ordinary phones sit under
 * these at every rung; a render resolution chosen by hand is never capped.
 */
export const MOBILE_RENDER_MEGAPIXELS = [0.9, 0.9, 0.9, 1.4, 1.9, 2.4] as const
/** The highest pixel ratio that keeps a viewport of `cssPixels` within its level's budget (Infinity: no cap). */
export function pixelBudgetRatio(level: QualityLevel, cssPixels: number, profile: QualityProfile = resolvedQualityProfile()): number {
  if (profile !== 'mobile' || !(cssPixels > 0) || !Number.isFinite(cssPixels)) return Infinity
  const budget = MOBILE_RENDER_MEGAPIXELS[level] * 1e6
  return Math.max(MOBILE_RESOLUTION_FLOOR, Math.floor(Math.sqrt(budget / cssPixels) * 100) / 100)
}
/** The lowest pixel ratio the governor sheds to for a profile. */
export function resolutionFloor(profile: QualityProfile = resolvedQualityProfile()): number {
  return profile === 'mobile' ? MOBILE_RESOLUTION_FLOOR : RESOLUTION_LADDER.at(-1)!
}
/**
 * How many rungs of what was shed a level drop gives back (issue 445). The lower level is the
 * relief; arriving in it still pinned to the floor left a phone on Low at the floor for the rest
 * of the session, since every climb back had to be earned one rung at a time.
 */
export const LEVEL_DROP_RESTORE = 2
/**
 * How a phone or tablet earns back what it shed (issue 445). The desktop's rules are untouched:
 * they are tuned against oscillation on displays that hold their rate. A phone's browser does not
 * hold its rate, and under the desktop's rules the owner's phone never climbed back:
 *
 *  - cleanPercentile: the share of a window's frames that must be on time for it to count as
 *    headroom. At 0.95, three frames of sixty slipping one refresh broke the window, which Chrome
 *    on Android does with nothing wrong. At 0.93 four may slip; six still make a window slow, and
 *    five is neither.
 *  - Headroom leaks away through a window that is neither clean nor slow, and is lost only to a
 *    slow one. One borderline second used to wipe it.
 *  - climbMs: resolution comes back after six seconds of headroom, not ten.
 *  - maxRungBackoff: a rung climb that keeps failing waits at most four times that, 24 seconds,
 *    not 32 times (over five minutes). A level climb keeps the desktop's backoff: it builds shaders.
 */
export const MOBILE_RECOVERY = { cleanPercentile: 0.93, climbMs: 6000, maxRungBackoff: 4 } as const
/** @deprecated The old relative steps; kept for callers that read them. Resolution is RESOLUTION_LADDER now. */
export const RESOLUTION_STEPS = [0.85, 0.7] as const
/**
 * The player's render resolution, as a fraction of the display's native resolution: 1 is one
 * rendered pixel per physical pixel. null is Auto. A chosen fraction fixes the render scale
 * across quality levels; the governor can still ease effects and lower the level.
 */
export const RENDER_RESOLUTION = { min: 0.5, max: 1, step: 0.05 } as const
export const RESOLUTION_KEY = 'mira.graphics.resolution'
/** A stored or chosen fraction, snapped to the steps and kept between 50% and 100%; anything else is Auto. */
export function renderResolution(value: unknown): number | null {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return null
  const { min, max, step } = RENDER_RESOLUTION
  return Math.round(Math.round(Math.min(max, Math.max(min, n)) / step) * step * 100) / 100
}

/**
 * Evidence needed to shed a rung (consecutive slow time) and to climb back (consecutive
 * time with headroom, before backoff). Rungs react within two seconds because a fade or a
 * resize is hard to see and free to undo. A level change builds shaders, so it waits longer
 * each way.
 */
export const RUNG_TIMING: Record<RungKind | 'level', { shedMs: number; climbMs: number }> = {
  post: { shedMs: 2000, climbMs: 10000 },
  resolution: { shedMs: 2000, climbMs: 10000 },
  terrain: { shedMs: 2000, climbMs: 10000 },
  level: { shedMs: 4000, climbMs: 60000 },
}

/**
 * The bots this device simulates, as the governor sees them (src/bots/pacing.ts behind it).
 * One of its steps: after the post effects fade and before the picture gets coarser, it may
 * send one bot away, and with headroom it lets one come back. The host's count is an upper
 * bound the bots never exceed; the player's chosen level is never changed by this.
 */
export interface BotRelief {
  /** Bots simulated here now. */
  carried(): number
  /** What the host asked for, within the level's budget. */
  requested(): number
  /** What the host's Bots slider asks for before quality capping (optional). */
  asked?(): number
  /** True when the bots carried measurably cost frame time at this target. */
  costly(targetMs: number): boolean
  /** Carry one fewer. True when that changed anything. `byPlayer`: the player asked, so it is not undone on its own. */
  shed(byPlayer?: boolean): boolean
  /** Allow one more, up to what was requested. True when that changed anything. */
  climb(): boolean
  /** Clear temporary performance locks (e.g. when automatic quality turns off). */
  release?(): void
}
/** Bots react like a rung: two seconds of slow frames to send one away, ten clean to let one back. */
export const BOT_TIMING = { shedMs: 2000, climbMs: 10000 }

export const GOVERNOR = {
  /** Valid visible frame time before any decision, like the previous monitor. */
  warmupMs: 5000,
  /**
   * Host thermal status (core/thermal.ts, Android's 0 to 6 scale) at which level climbs stop:
   * moderate, where a Galaxy Z Fold8 already runs its GPU at a third of its peak clock.
   */
  thermalHoldAt: 2,
  /** Status at which the governor drops a level before frame times show it: severe. Each further step drops another. */
  thermalDropAt: 3,
  /**
   * Forecast thermal headroom (Android PowerManager.getThermalHeadroom(10), 1.0 = throttling starts)
   * at which automatic boosts and level climbs pause before clocks collapse.
   */
  thermalHeadroomHoldAt: 0.9,
  /** Forecast thermal headroom at which a boosted mobile rung gently eases back one step toward base. */
  thermalHeadroomEaseAt: 1.0,
  /** Statistics window. One second gives resolution a two-window reaction. */
  windowMs: 1000,
  /** Frames ignored after any change, so a resize or compile hitch is not counted as evidence. */
  settleMs: 2000,
  /** Settle after a manual change or switching automation back on. */
  manualSettleMs: 5000,
  /** Slow window: the 90th percentile frame is 25 percent over target, so more than one frame in ten missed. */
  slowFactor: 1.25,
  /**
   * #1835. A slow window within this time after a shader build says what the build cost, not what the
   * scene costs, so it is no evidence for shedding.
   */
  buildEchoMs: 1000,
  /** At most this much slow time in a row is excused that way. A slow device still eases, this much later. */
  buildExcuseMs: 6000,
  /** Headroom when the display is no faster than the target: 95 percent of frames on time. */
  cleanFactor: 1.1,
  /** Headroom when the display is faster than the target: frames must actually beat it. */
  cleanFactorFastDisplay: 0.85,
  /** Allow desktop resolution to recover at a steady target cadence after a faster idle probe. */
  cadenceTolerance: 0.02,
  /** At one output pixel per CSS pixel or less, retry lost sharpness within four clean waits. */
  maxRecoveryBackoff: 4,
  /** A rung undone within this time of climbing counts as a failed climb. */
  probationMs: 30000,
  /** Failed climbs double the wait for that rung up to this multiple of its base. */
  maxBackoff: 32,
  /** No climb waits longer than this, however often it failed. */
  maxClimbWaitMs: 600000,
  /** Until the first shed of a session, climb waits are multiplied by this. */
  calibrationFactor: 0.25,
  /** A level climb waits this long before it is taken in play, and there only to a level whose pipelines are alive (canClimbVisible). */
  climbGraceMs: 20000,
}

/** Common display rates, used to snap the measured refresh interval. */
const DISPLAY_RATES = [240, 165, 144, 120, 100, 90, 75, 72, 60, 50, 48, 30]
function snapInterval(ms: number): number {
  for (const hz of DISPLAY_RATES) if (Math.abs(ms * hz / 1000 - 1) < 0.08) return 1000 / hz
  return ms
}

function sameSettings(a: RungSettings, b: RungSettings) { return a.pixelRatio === b.pixelRatio && a.post === b.post && a.terrainRadius === b.terrainRadius && a.taauScale === b.taauScale }
function notAbove(a: RungSettings, b: RungSettings) { return a.pixelRatio <= b.pixelRatio && a.post <= b.post && (a.terrainRadius ?? 0) <= (b.terrainRadius ?? Infinity) && (a.taauScale ?? 0) <= (b.taauScale ?? Infinity) }

/**
 * Automatic rungs for one level on this display, richest first. The level's own ratio is the
 * `base` rung in the middle: above it the boost rungs, resolution the governor may climb to with
 * headroom (up to the display or gfx.maxPixelRatio), the post budget full; below it the post rung
 * (effects faded at the same ratio), then resolution falling along the axis. So a slow device
 * loses boost first, then effects, then resolution; headroom brings them back in reverse. With
 * `effectsLast` (a level picked by hand on a computer, #1835) the internal render scale gives way
 * before the effects do: whoever picks a level picks its effects, and losing them all at once changes
 * the whole picture, where a smaller scale only softens it. The post rung exists only while a chain is drawing effects, and steps that change nothing are
 * dropped, so every rung costs a real change.
 */
const round2 = (n: number) => Math.round(n * 100) / 100
/**
 * The top of the resolution axis on this display: the display's own ratio capped by the highest
 * automatic scale, or the render resolution the player chose (a fraction of native) in its place.
 */
export function topRatio(devicePixelRatio = 1, resolution: number | null = null, maxRatio = maxPixelRatio.value): number {
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1
  const chosen = renderResolution(resolution)
  return chosen === null ? round2(Math.min(dpr, Math.max(RESOLUTION_LADDER.at(-1)!, Number(maxRatio) || 2))) : round2(dpr * chosen)
}
/** Every level honours a chosen fraction of native resolution. Auto starts at the level's budget. */
export function startRatio(level: QualityLevel, devicePixelRatio = 1, resolution: number | null = null, maxRatio = maxPixelRatio.value, profile: QualityProfile = resolvedQualityProfile()): number {
  const top = topRatio(devicePixelRatio, resolution, maxRatio)
  return renderResolution(resolution) === null ? Math.min(top, levelsForProfile(profile)[level].pixelRatio) : top
}
export function buildLadder(level: QualityLevel, devicePixelRatio = 1, postActive = false, resolution: number | null = null, maxRatio = maxPixelRatio.value, terrainAuto = false, profile: QualityProfile = resolvedQualityProfile(), taauAuto = false, effectsLast = false): RungSettings[] {
  const budget = levelsForProfile(profile)[level], top = topRatio(devicePixelRatio, resolution, maxRatio), start = startRatio(level, devicePixelRatio, resolution, maxRatio, profile)
  const baseRadius = Number(presetCell('terrain.lodRadius', level, profile) ?? PRESET_TABLE['terrain.lodRadius'][level])
  // A pinned level can still earn the next prebuilt terrain radius on sustained headroom.
  const boostTerrain = terrainAuto ? TERRAIN_LOD_RADII.find(radius => radius > baseRadius) ?? baseRadius : undefined
  let terrainRadius = terrainAuto ? baseRadius : undefined
  const chosen = renderResolution(resolution)
  const dynamicTaau = taauAuto
  const taauFloor = chosen !== null && start >= 1.75 ? TAAU_HIGH_DPR_FLOOR : TAAU_SCALE_FLOOR
  const baseTaau = dynamicTaau ? presetTaauScale(level, profile) : undefined
  const taauStepsDown: number[] = []
  if (baseTaau !== undefined) {
    let prev = baseTaau
    for (const step of TAAU_SCALE_LADDER) {
      if (step <= prev - 0.09 && step >= taauFloor - 1e-4) {
        taauStepsDown.push(step)
        prev = step
      }
    }
  }
  const minTaau = baseTaau !== undefined ? (taauStepsDown.at(-1) ?? Math.min(baseTaau, taauFloor)) : undefined
  const at = (pixelRatio: number, post: number, kind: RungKind | 'base', taauScale = baseTaau): RungSettings => (
    taauScale === undefined
      ? { kind, pixelRatio, vehicleShading: budget.shading, particles: budget.particles, shadows: budget.shadows, post, terrainRadius }
      : { kind, pixelRatio, vehicleShading: budget.shading, particles: budget.particles, shadows: budget.shadows, post, terrainRadius, taauScale }
  )
  const ladder: RungSettings[] = []
  const push = (next: RungSettings) => { const last = ladder.at(-1); if (!last || !sameSettings(next, last)) ladder.push(next) }
  // Above the level's start (richest first): climbing upward from `base` boosts output
  // pixelRatio up to `top` BEFORE expanding terrainRadius so cool headroom goes to sharpness first (#445).
  if (boostTerrain !== undefined && boostTerrain > baseRadius) {
    terrainRadius = boostTerrain
    push(at(top, postActive ? 1 : 0, 'terrain', baseTaau))
    terrainRadius = baseRadius
  }
  if (top > start + 1e-9) push(at(top, postActive ? 1 : 0, 'resolution', baseTaau))
  for (const step of RESOLUTION_LADDER) if (step < top - 1e-9 && step > start + 1e-9) push(at(step, postActive ? 1 : 0, 'resolution', baseTaau))
  // The level's start. On a high-DPR manual resolution (>= 1.75x), or with `effectsLast`, and dynamic TAAU, shed
  // internal TAAU scale first while keeping post effects intact, then fade post at minTaau.
  // Otherwise fade post first, then slide TAAU scale down before shrinking output pixelRatio.
  push(at(start, postActive ? 1 : 0, 'base', baseTaau))
  if ((effectsLast || (chosen !== null && start >= 1.75)) && taauStepsDown.length > 0) {
    for (const step of taauStepsDown) push(at(start, postActive ? 1 : 0, 'resolution', step))
    push(at(start, 0, 'post', minTaau))
  } else {
    push(at(start, 0, 'post', baseTaau))
    for (const step of taauStepsDown) push(at(start, 0, 'resolution', step))
  }
  // Keep the display scale steady while easing the prebuilt terrain rings one step at a time.
  if (terrainRadius !== undefined) {
    for (let i = TERRAIN_LOD_RADII.length - 1; i >= 0; i--) {
      if (TERRAIN_LOD_RADII[i] >= terrainRadius) continue
      terrainRadius = TERRAIN_LOD_RADII[i]
      push(at(start, 0, 'terrain', minTaau))
    }
  }
  // A chosen render resolution is held: only Auto sheds along the axis, and never under the profile's floor.
  if (renderResolution(resolution) === null) {
    // Desktop High and above already shed internal pixels through TAAU. Shrinking
    // the output below CSS size as well left a 2x display at 30% of native (#1459).
    // A smaller display or an explicit ceiling still wins through startRatio.
    const floor = profile === 'desktop' && dynamicTaau && budget.pixelRatio > 1 ? 1 : resolutionFloor(profile)
    for (const step of RESOLUTION_LADDER) if (step < start - 1e-9 && step >= floor - 1e-9) push(at(step, 0, 'resolution', minTaau))
    // The floor itself, where the axis has no step on it.
    if (floor < start - 1e-9 && (ladder.at(-1)?.pixelRatio ?? 0) > floor + 1e-9) push(at(floor, 0, 'resolution', minTaau))
  }
  return ladder
}

export interface FrameWindow { frames: number; durationMs: number; p10: number; p90: number; p95: number
  /** The frame time at GOVERNOR.cleanPercentile: what headroom is judged by. */
  clean: number }
export type GovernorReason = 'shed' | 'climb' | 'level-drop' | 'level-climb' | 'manual' | 'auto-off' | 'auto-on' | 'display' | 'thermal'
export interface GovernorChange { level: QualityLevel; rung: number; reason: GovernorReason; settings: RungSettings }
export interface GovernorOptions {
  level: QualityLevel
  /** Highest level automatic climbs may reach: what the graphics stack can do, and the crash fallback. */
  ceiling?: QualityLevel
  devicePixelRatio?: number
  auto?: boolean
  /** The player chose the level by hand: shed rungs inside it but never change the level. */
  levelPinned?: boolean
  /** The player's render resolution (see RENDER_RESOLUTION); null or absent is Auto. */
  resolution?: number | null
  /** Frame-rate cap in force, Hz; 0 or absent for none. The target never asks for more than the cap. */
  frameCap?: number
  /** The viewport's area in CSS pixels, for the mobile render pixel budget (#810); 0 or absent: unknown, no cap. */
  viewportPixels?: number
  /** Highest automatic render scale (gfx.maxPixelRatio); absent reads the parameter. */
  maxRatio?: number
  /** Terrain shares the resolution ladder when enabled and free of a manual distance pin. */
  terrainAuto?: boolean
  /** TAAU internal render scale shares the resolution ladder when active and free of a manual pin. */
  taauAuto?: boolean
}

/**
 * Stepped quality governor. Feed it every rendered frame interval; it returns a change when
 * the rung or level should move, and null otherwise.
 *
 * Statistic: frames are grouped into one-second windows. A window is slow when its 90th
 * percentile frame exceeds the target by 25 percent, so one hitch in a window never counts,
 * and has headroom when its 95th percentile is on target. Evidence is consecutive: any
 * window that is not slow clears the slow evidence, and any window without headroom clears
 * the headroom evidence. Hidden tabs and absurd frame times clear both, and nothing is
 * decided during the first five seconds or while a change settles.
 *
 * Target: the level's target rate, never faster than the display. The display interval is
 * the fastest one-second window seen this session (10th percentile, snapped to a common
 * rate), including the light frames the controller probes while the game loads. A display
 * or browser that caps at 30 fps from the start (Low Power Mode) therefore sets a 30 fps
 * target and is not punished for missing 60. A cap that begins mid-session cannot be told
 * apart from a slow GPU by frame intervals alone, so it is treated as one.
 *
 * Recovery: climbing needs the climb time of continuous headroom, multiplied by a backoff
 * that doubles each time a climb to that state had to be undone within the probation
 * period, and halves each time a climb survives it. Until the first shed of a session the
 * waits are a quarter as long, so a strong device finds its level in about a minute of
 * play instead of several.
 *
 * Level climbs build shaders, so they are not taken mid-drive: the governor holds one as
 * pending until the player enters another world, whose cover hides the work, or until the
 * grace period passes with headroom still unbroken and the level's shaders are alive.
 */
export class QualityGovernor {
  level: QualityLevel
  rung = 0
  ladder: RungSettings[] = []
  ceiling: QualityLevel
  auto: boolean
  private pinned: boolean
  devicePixelRatio: number
  /** The player's render resolution, or null for Auto. */
  resolution: number | null
  /** Frame-rate cap in force, Hz (0 none): the loop paces to it and the target never exceeds it. */
  frameCap = 0
  /** Highest automatic render scale, a pixel ratio (gfx.maxPixelRatio). */
  maxRatio: number
  private gameMode: AndroidGameMode = 'standard'
  private terrainAuto: boolean
  private taauAuto: boolean
  /** Changes made by the governor itself, for diagnostics and oscillation tests. */
  changes = 0
  displayMs: number | null = null
  last: FrameWindow | null = null
  /** Whether a climb to `level` may be taken in play, where nothing hides a shader build. */
  canClimbVisible?: (level: QualityLevel) => boolean
  /** A level climb that has earned its headroom and waits for the player to enter another world (Game.takeEntryClimb). */
  pendingLevel: QualityLevel | null = null
  /** True until the first shed: climbs wait a quarter as long. */
  calibrating = true
  private pendingAt = 0
  private clock = 0
  private warmup = 0
  private settle = 0
  private window: number[] = []
  private windowMs = 0
  private physicsOverBudget = 0
  private slowMs = 0
  private cleanMs = 0
  /** Clock time until which slow windows are put down to a shader build, and how much slow time in a row was. */
  private buildUntil = 0
  private excusedMs = 0
  private readonly backoff = new Map<string, number>()
  private probe: { key: string; until: number } | null = null
  private displaySamples: number[] = []
  private displaySampleMs = 0
  private postActive = false
  /** Sharpness-first mobile recovery: holds post effects at 0 while taauScale climbs back toward base. */
  private postHeldOff = false
  /** Thermal terrain decoupling: holds terrain radius at its warm reduced value while sharpness/resolution recovers. */
  private heldTerrainRadius: number | null = null
  private effectiveCache: { raw: RungSettings; postHeldOff: boolean; heldTerrainRadius: number | null; settings: RungSettings } | null = null
  constructor(options: GovernorOptions) {
    this.level = options.level
    this.ceiling = options.ceiling ?? 5
    this.auto = options.auto ?? true
    this.pinned = options.levelPinned ?? false
    this.devicePixelRatio = options.devicePixelRatio ?? 1
    this.resolution = renderResolution(options.resolution)
    this.frameCap = options.frameCap && options.frameCap > 0 ? options.frameCap : 0
    this.maxRatio = options.maxRatio ?? Number(maxPixelRatio.value)
    this.viewportPixels = options.viewportPixels ?? 0
    this.terrainAuto = options.terrainAuto ?? false
    this.taauAuto = options.taauAuto ?? false
    this.ladder = this.ladderFor(this.level)
    this.rung = this.startRung()
  }
  /** The player picked this level: the governor eases inside it and never leaves it. */
  get levelPinned() { return this.pinned }
  set levelPinned(on: boolean) {
    if (this.pinned === on) return
    const from = this.settings
    this.pinned = on
    // The order of the steps depends on it (`effectsLast`). What is drawn now stays, or the nearest step below it.
    this.ladder = this.ladderFor(this.level)
    const same = this.ladder.findIndex(r => sameSettings(r, from))
    this.rung = same >= 0 ? same : this.mapRung(from)
  }
  /** The rung where this level starts: its own ratio on the axis, the post budget full. */
  startRung(level: QualityLevel = this.level): number {
    const ladder = level === this.level ? this.ladder : this.ladderFor(level)
    return ladder.findIndex(r => r.kind === 'base')
  }
  /** True while the governor has climbed resolution or TAAU scale above where the level starts. */
  get boosted() {
    const base = this.ladder[this.startRung()]
    return this.settings.pixelRatio > base.pixelRatio || (this.settings.taauScale ?? 0) > (base.taauScale ?? 0)
  }
  /** True while something is eased below where the level starts: the post budget, terrain or resolution. */
  get easing() { return this.rung > this.startRung() || this.postHeldOff || this.heldTerrainRadius !== null }
  /** The frame interval the cap allows, 0 for none. */
  get capMs() { return this.frameCap > 0 ? 1000 / this.frameCap : 0 }
  /** The fastest frames can come: the display's interval or the cap's, whichever is longer. */
  get paceMs() { return Math.max(this.displayMs ?? 0, this.capMs) }
  /** The cap changed (a setting or the ?frameCap switch). The target follows it; evidence restarts. */
  setFrameCap(hz: number): GovernorChange | null {
    const next = Number.isFinite(hz) && hz > 0 ? hz : 0
    if (next === this.frameCap) return null
    this.frameCap = next
    return this.change('manual', GOVERNOR.manualSettleMs)
  }
  /** The highest automatic render scale changed. Keeps the ratio drawn now where the new axis still has it. */
  setMaxRatio(ratio: number): GovernorChange | null {
    const next = Number(ratio)
    if (!Number.isFinite(next) || !(next > 0) || next === this.maxRatio) return null
    const from = this.settings
    this.maxRatio = next; this.ladder = this.ladderFor(this.level)
    this.postHeldOff = false; this.heldTerrainRadius = null
    this.rung = this.mapRung(from)
    return this.change('manual', GOVERNOR.manualSettleMs)
  }
  private settingsAt(rung: number, postHeldOff: boolean, heldTerrainRadius: number | null): RungSettings {
    const raw = this.ladder[rung]
    const clipPost = postHeldOff && raw.post > 0
    const clipTerrain = heldTerrainRadius !== null && raw.terrainRadius !== undefined && raw.terrainRadius > heldTerrainRadius
    if (!clipPost && !clipTerrain) return raw
    const kind: RungKind | 'base' = raw.kind === 'base' ? (clipPost ? 'post' : 'terrain') : raw.kind
    return {
      ...raw,
      kind,
      post: clipPost ? 0 : raw.post,
      ...(clipTerrain ? { terrainRadius: heldTerrainRadius! } : {}),
    }
  }
  get settings(): RungSettings {
    const raw = this.ladder[this.rung]
    const clipPost = this.postHeldOff && raw.post > 0
    const clipTerrain = this.heldTerrainRadius !== null && raw.terrainRadius !== undefined && raw.terrainRadius > this.heldTerrainRadius
    if (!clipPost && !clipTerrain) return raw
    const held = clipTerrain ? this.heldTerrainRadius : null
    const c = this.effectiveCache
    if (c && c.raw === raw && c.postHeldOff === clipPost && c.heldTerrainRadius === held) return c.settings
    const settings = this.settingsAt(this.rung, clipPost, held)
    this.effectiveCache = { raw, postHeldOff: clipPost, heldTerrainRadius: held, settings }
    return settings
  }
  get key() { return `${this.level}:${this.rung}` }
  /** Frame interval the current level aims for. */
  /** The bots, when the game has any to offer (see BotRelief). */
  bots: BotRelief | null = null
  /** Bots sent away or let back by the governor, for diagnostics. */
  botChanges = 0
  /** The host's thermal status (core/thermal.ts), 0 where none is reported. */
  thermal = 0
  /** Level drops taken on thermal evidence this session, for diagnostics and tests. */
  thermalDrops = 0
  /** Latest host thermal headroom forecast (0..1+, NaN when unavailable). */
  thermalHeadroom = Number.NaN
  /** Whether host thermal status or predictive headroom currently holds climbs and boosts. */
  private get thermallyWarm(): boolean {
    return this.thermal >= GOVERNOR.thermalHoldAt
      || (Number.isFinite(this.thermalHeadroom) && this.thermalHeadroom >= GOVERNOR.thermalHeadroomHoldAt)
  }
  /**
   * Predictive thermal forecast from Android's PowerManager (1.0 = throttling imminent in 10 s).
   * Holds climbs/boosts once >= thermalHeadroomHoldAt, and if currently boosted above the level's
   * base rung when >= thermalHeadroomEaseAt, gently eases back one rung before clocks collapse.
   */
  noteThermalHeadroom(headroom: number): GovernorChange | null {
    this.thermalHeadroom = Number.isFinite(headroom) && headroom >= 0 ? headroom : Number.NaN
    if (!this.auto || !Number.isFinite(this.thermalHeadroom)) return null
    if (this.thermalHeadroom < GOVERNOR.thermalHeadroomEaseAt || this.settle > 0) return null
    const baseRung = this.startRung()
    if (this.rung >= baseRung) return null
    this.probe = null; this.changes++; this.calibrating = false
    this.rung = Math.min(baseRung, this.rung + 1)
    return this.change('thermal')
  }
  /**
   * The host reported a thermal status. At thermalHoldAt and above no level climb is taken,
   * whatever the frame times say: the clocks are already capped and a climb only heats the
   * device further. Each step up to or past thermalDropAt drops one level at once, so the
   * budget falls before the clocks do; recovery is left to the frame-time rules once the
   * status falls below the hold, with their usual waits as the hysteresis. A hand-pinned level
   * is never moved. Returns the change to apply, or null.
   */
  noteThermal(status: number): GovernorChange | null {
    if (!Number.isFinite(status)) return null
    const before = this.thermal
    this.thermal = Math.max(0, Math.round(status))
    if (!this.auto || this.levelPinned || this.level === 0) return null
    if (this.thermal < GOVERNOR.thermalDropAt || this.thermal <= before) return null
    const from = this.settings
    this.probe = null; this.changes++; this.thermalDrops++; this.calibrating = false
    this.level = (this.level - 1) as QualityLevel; this.ladder = this.ladderFor(this.level)
    this.postHeldOff = false; this.heldTerrainRadius = null
    // On a hot phone, also release any resolution boost: the lower level starts no sharper than its
    // own starting ratio (#1041; a boosted Medium used to arrive at Low at 1.0, not 0.85).
    const start = startRatio(this.level, this.devicePixelRatio, this.resolution, this.ratioCap())
    const mapped = this.mobile && this.resolution === null && from.pixelRatio > start ? { ...from, pixelRatio: start } : from
    this.rung = this.mapRung(mapped)
    return this.change('thermal')
  }
  /**
   * Before entering a world on a hot device (thermal status >= thermalDropAt), cap the automatic
   * level and, when resolution is Auto, the render scale so the first real world frames do
   * not trip the GPU hang watchdog (GL_GUILTY_CONTEXT_RESET_KHR seen at status 3 on Fold8).
   */
  prepareEntryThermal(status = this.thermal): GovernorChange | null {
    if (!Number.isFinite(status)) return null
    this.thermal = Math.max(0, Math.round(status))
    if (!this.auto || this.levelPinned || this.thermal < GOVERNOR.thermalDropAt) return null
    const maxLevel = (this.thermal >= GOVERNOR.thermalDropAt + 1 ? 1 : 2) as QualityLevel
    const maxRatio = this.thermal >= GOVERNOR.thermalDropAt + 1 ? 0.85 : 1
    let changed = false
    if (this.level > maxLevel) {
      const from = this.settings
      this.level = maxLevel
      this.ladder = this.ladderFor(this.level)
      this.postHeldOff = false; this.heldTerrainRadius = null
      this.rung = this.mapRung(from)
      changed = true
    }
    if (this.resolution === null) {
      const targetRung = this.ladder.findIndex(step => step.pixelRatio <= maxRatio)
      if (targetRung > this.rung) {
        this.rung = targetRung
        changed = true
      }
    }
    if (!changed) return null
    this.probe = null; this.changes++; this.thermalDrops++; this.calibrating = false
    return this.change('thermal')
  }
  get targetMs() {
    // Performance mode keeps the 60 Hz goal on the low rungs, subject to the display and player cap.
    const fps = this.auto && this.gameMode === 'performance' ? LEVELS[2].targetFps : LEVELS[this.level].targetFps
    return Math.max(1000 / fps, this.paceMs)
  }
  setGameMode(mode: AndroidGameMode) {
    if (mode === this.gameMode) return false
    this.gameMode = mode
    if (this.auto && mode === 'battery') {
      if (this.rung < this.startRung()) { this.rung = this.startRung(); this.postHeldOff = false; this.heldTerrainRadius = null }
    }
    this.pendingLevel = null
    this.clearEvidence()
    return true
  }
  /** Frame intervals that only inform the display rate, such as idle frames during loading. */
  noteInterval(frameMs: number) {
    if (!Number.isFinite(frameMs) || frameMs <= 0 || frameMs > 1000) return
    this.displaySamples.push(frameMs); this.displaySampleMs += frameMs
    if (this.displaySampleMs < GOVERNOR.windowMs) return
    const sorted = this.displaySamples.sort((a, b) => a - b)
    this.noteDisplay(sorted[Math.floor(sorted.length * 0.1)], true); this.displaySamples.length = 0; this.displaySampleMs = 0
  }
  /**
   * Game frames can be heavy from the first one, so a game window only proves a display of
   * 60 Hz or faster. Slower rates (a 30 fps cap, a 50 Hz television) are believed only from
   * idle probe frames; otherwise a GPU bound at 45 fps from the start would snap to "a 48 Hz
   * display" and never shed.
   */
  private noteDisplay(p10: number, idle: boolean) {
    const display = snapInterval(p10)
    if (!idle && display > 1000 / 60 + 0.5) return
    if (this.displayMs === null || display < this.displayMs * 0.92) this.displayMs = display
  }
  /** Current climb wait for the step above, in milliseconds, including backoff and calibration. */
  climbWaitMs(): number | null {
    const up = this.climbTarget()
    if (!up) return null
    const wait = up.timing.climbMs * (this.backoff.get(this.climbKey(up)) ?? 1) * (this.calibrating ? GOVERNOR.calibrationFactor : 1)
    return Math.min(GOVERNOR.maxClimbWaitMs, wait)
  }
  /** Backoff is kept per rung inside a level, and per level for the climb into it (whatever rung that lands on). */
  private climbKey(up: { level: QualityLevel; rung: number; keySuffix?: string }) { return up.level !== this.level ? `${up.level}:level` : `${up.level}:${up.rung}${up.keySuffix ?? ''}` }
  /** The timing of a rung's kind; the base rung counts as resolution (leaving it upward enters the boost, downward the post rung speaks for itself). */
  private timingOf(kind: RungKind | 'base') {
    const timing = RUNG_TIMING[kind === 'base' ? 'resolution' : kind]
    return this.mobile && (kind === 'base' || kind === 'resolution') ? { shedMs: timing.shedMs, climbMs: MOBILE_RECOVERY.climbMs } : timing
  }
  /** The phone and tablet profile, whose recovery rules differ (MOBILE_RECOVERY). tools/gl-error-probe.mjs, a release gate, reads it by this name. */
  private get mobile() { return resolvedQualityProfile() === 'mobile' }
  private ladderFor(level: QualityLevel) { return buildLadder(level, this.devicePixelRatio, this.postActive, this.resolution, this.ratioCap(level), this.terrainAuto, resolvedQualityProfile(), this.taauAuto, this.pinned && !this.mobile) }
  /** The viewport's area in CSS pixels (#810). */
  viewportPixels = 0
  /** gfx.maxPixelRatio, lowered on a phone or tablet to the level's render pixel budget (#810). */
  ratioCap(level: QualityLevel = this.level): number { return Math.min(this.maxRatio, pixelBudgetRatio(level, this.viewportPixels)) }
  /** The viewport changed size (a foldable opened, a rotation). Rebuilds the ladder only when the cap moves. */
  setViewport(cssWidth: number, cssHeight: number): GovernorChange | null {
    const pixels = Number.isFinite(cssWidth) && Number.isFinite(cssHeight) ? Math.max(0, Math.round(cssWidth) * Math.round(cssHeight)) : 0
    if (pixels === this.viewportPixels) return null
    const before = this.ratioCap()
    this.viewportPixels = pixels
    if (this.ratioCap() === before) return null
    const from = this.settings
    this.ladder = this.ladderFor(this.level); this.postHeldOff = false; this.heldTerrainRadius = null
    this.rung = this.mapRung({ ...from, pixelRatio: Math.min(from.pixelRatio, startRatio(this.level, this.devicePixelRatio, this.resolution, this.ratioCap())) })
    return this.change('display')
  }
  setTaauAuto(on: boolean, silent = false) {
    if (this.taauAuto === on) return
    const from = this.settings
    this.taauAuto = on
    this.ladder = this.ladderFor(this.level)
    this.postHeldOff = false; this.heldTerrainRadius = null
    const base = this.ladder[this.startRung()]
    this.rung = this.mapRung(on && from.pixelRatio <= base.pixelRatio ? { ...from, taauScale: base.taauScale } : from)
    if (!silent) {
      this.probe = null
      this.change('manual', GOVERNOR.manualSettleMs)
    }
  }
  setTerrainAuto(on: boolean) {
    if (this.terrainAuto === on) return
    const from = this.settings
    this.terrainAuto = on
    this.ladder = this.ladderFor(this.level)
    this.postHeldOff = false; this.heldTerrainRadius = null
    const base = this.ladder[this.startRung()]
    this.rung = this.mapRung(on && from.pixelRatio <= base.pixelRatio ? { ...from, terrainRadius: base.terrainRadius } : from)
    this.probe = null
    this.change('manual', GOVERNOR.manualSettleMs)
  }
  /**
   * A post chain started or stopped drawing effects. While one is active every ladder gains
   * a first rung that fades them out; otherwise the ladder is resolution only.
   */
  setPostActive(on: boolean): GovernorChange | null {
    if (on === this.postActive) return null
    const from = this.settings
    this.postActive = on; this.ladder = this.ladderFor(this.level)
    this.postHeldOff = false; this.heldTerrainRadius = null
    // Starting effects starts them at full budget; the governor fades them if it must.
    this.rung = this.mapRung({ ...from, post: on ? 1 : 0 })
    return this.change('manual', GOVERNOR.manualSettleMs)
  }
  private change(reason: GovernorReason, settleMs = GOVERNOR.settleMs): GovernorChange {
    this.settle = settleMs; this.clearEvidence(); this.pendingLevel = null
    return { level: this.level, rung: this.rung, reason, settings: this.settings }
  }
  private clearEvidence() { this.window.length = 0; this.windowMs = this.slowMs = this.cleanMs = this.physicsOverBudget = 0 }
  /** First rung of the ladder that is nowhere richer than the given settings, so a remap never upgrades anything. */
  private mapRung(from: RungSettings, ladder = this.ladder) {
    for (let i = 0; i < ladder.length; i++) if (notAbove(ladder[i], from)) return i
    return ladder.length - 1
  }
  /** Automatic or startup reset of a level to where it starts: its own ratio, the post budget full. */
  reset(level: QualityLevel, reason: GovernorReason = 'manual') {
    this.level = level; this.ladder = this.ladderFor(level); this.rung = this.startRung(level); this.postHeldOff = false; this.heldTerrainRadius = null; this.probe = null
    return this.change(reason, GOVERNOR.manualSettleMs)
  }
  /** The player set the level by hand. It becomes the pinned level and the ladder restarts at its top. */
  setManualLevel(level: QualityLevel) { this.levelPinned = true; return this.reset(level, 'manual') }
  /** Explicit recommendation action: a lower level must not restore cost already shed. */
  lowerManualLevel(): GovernorChange | null {
    if (this.level === 0) return null
    const from = this.settings
    this.levelPinned = true; this.level = (this.level - 1) as QualityLevel
    this.ladder = this.ladderFor(this.level); this.postHeldOff = false; this.heldTerrainRadius = null; this.rung = this.mapRung(from); this.probe = null
    return this.change('manual', GOVERNOR.manualSettleMs)
  }
  setCeiling(level: QualityLevel) { this.ceiling = level }
  /** The window moved to a display with another pixel ratio. Keeps the post budget. */
  setDevicePixelRatio(dpr: number): GovernorChange | null {
    if (!Number.isFinite(dpr) || !(dpr > 0) || dpr === this.devicePixelRatio) return null
    const from = this.settings
    this.devicePixelRatio = dpr; this.ladder = this.ladderFor(this.level); this.postHeldOff = false; this.heldTerrainRadius = null
    // The new display starts where the level starts; slow frames shed again within seconds, headroom climbs.
    this.rung = this.mapRung({ ...from, pixelRatio: startRatio(this.level, dpr, this.resolution, this.ratioCap()) })
    return this.change('display')
  }
  /**
   * A manual fraction keeps the current post budget. Returning to desktop Auto
   * starts the level afresh, leaving the level pin and mobile thermal relief alone.
   */
  setResolution(resolution: number | null): GovernorChange | null {
    const next = renderResolution(resolution)
    if (next === this.resolution) return null
    const from = this.settings
    this.resolution = next; this.ladder = this.ladderFor(this.level); this.postHeldOff = false; this.heldTerrainRadius = null
    if (!this.mobile) {
      // The same rung number can mean different things on the two ladders.
      // Keep level probation separate from resolution changes.
      for (const key of this.backoff.keys()) if (!key.endsWith(':level')) this.backoff.delete(key)
      if (!this.probe?.key.endsWith(':level')) this.probe = null
      // Manual native can use 0.55 TAAU. No Auto rung satisfies that ceiling,
      // so mapRung would fall through to the lowest output ratio (#1459).
      if (next === null) {
        this.rung = this.startRung()
        return this.change('manual', GOVERNOR.manualSettleMs)
      }
    }
    this.rung = this.mapRung({ ...from, pixelRatio: startRatio(this.level, this.devicePixelRatio, next, this.ratioCap()) })
    return this.change('manual', GOVERNOR.manualSettleMs)
  }
  /** Turning automation off returns to the level's full budget. Turning it on releases a hand-set level. */
  setAuto(on: boolean) {
    this.auto = on
    this.postHeldOff = false; this.heldTerrainRadius = null
    if (on) { this.levelPinned = false; this.rung = this.startRung(); return this.change('auto-on', GOVERNOR.manualSettleMs) }
    this.rung = this.startRung(); this.probe = null
    this.bots?.release?.()
    return this.change('auto-off')
  }
  /**
   * Clear a post-only shed rung when the player manually enables or turns up a post effect. A
   * deeper shed (resolution already lowered) keeps its resolution: the effects return with the
   * climbs, not by a jump to the top of the axis.
   */
  restorePostRung(): GovernorChange | null {
    if (this.settings.post > 0) return null
    if (this.postHeldOff && this.rung <= this.startRung()) {
      this.postHeldOff = false; this.probe = null
      return this.change('manual', GOVERNOR.manualSettleMs)
    }
    if (this.rung === 0 || this.ladder[this.rung].kind !== 'post') return null
    this.rung = this.startRung(); this.postHeldOff = false; this.probe = null
    return this.change('manual', GOVERNOR.manualSettleMs)
  }
  private nextShedStep(): { rung: number; postHeldOff: boolean; heldTerrainRadius: number | null; kind: RungKind | 'base' } | null {
    const cur = this.settings
    for (let r = this.rung + 1; r < this.ladder.length; r++) {
      const raw = this.ladder[r]
      const nextPostHeld = this.postHeldOff && raw.post > 0
      const nextHeldTerrain = this.heldTerrainRadius !== null && raw.terrainRadius !== undefined && raw.terrainRadius > this.heldTerrainRadius ? this.heldTerrainRadius : null
      const eff = this.settingsAt(r, nextPostHeld, nextHeldTerrain)
      if (!sameSettings(eff, cur)) return { rung: r, postHeldOff: nextPostHeld, heldTerrainRadius: nextHeldTerrain, kind: eff.kind }
    }
    return null
  }
  private climbTarget(): { level: QualityLevel; rung: number; timing: { shedMs: number; climbMs: number }; postHeldOff: boolean; heldTerrainRadius: number | null; keySuffix?: string } | null {
    const baseRung = this.startRung()
    const base = this.ladder[baseRung]
    const cur = this.settings
    // Warm mobile ceiling: allow full recovery back to the level's own base pixelRatio
    // (1.25 on Mobile High, >= 1.0 on lower tiers) while blocking surplus boosts above base (#445).
    const warmRatioCap = Math.max(1, base.pixelRatio)
    // Battery mode can restore shed quality, but spends no extra power climbing above the preset.
    if (this.gameMode === 'battery' && this.rung <= baseRung && !this.postHeldOff && this.heldTerrainRadius === null) return null

    if (this.rung > baseRung) {
      const next = this.ladder[this.rung - 1]
      const needSharpness = this.mobile && cur.post === 0 && base.taauScale !== undefined && (cur.taauScale ?? base.taauScale) < base.taauScale
      const warmTerrainBlocked = this.thermallyWarm && (next.terrainRadius ?? 0) > (cur.terrainRadius ?? 0)
      // Sharpness-first recovery on high-DPR mobile: when post is off and taauScale is below base,
      // recover taauScale toward base while holding post off (and holding terrain if warm) instead
      // of turning post back on at 0.55 and immediately bouncing off GPU budget.
      if (needSharpness && (next.post > 0 || warmTerrainBlocked)) {
        for (let r = this.rung - 1; r >= baseRung; r--) {
          const cand = this.ladder[r]
          if (this.thermallyWarm && cand.pixelRatio > warmRatioCap && cand.pixelRatio > cur.pixelRatio) continue
          if ((cand.taauScale ?? 0) > (cur.taauScale ?? 0)) {
            const holdPost = cand.post > 0
            const holdTerrain = this.thermallyWarm && (cand.terrainRadius ?? 0) > (cur.terrainRadius ?? 0)
              ? (this.heldTerrainRadius ?? cur.terrainRadius ?? null)
              : this.heldTerrainRadius
            return { level: this.level, rung: r, timing: this.timingOf('resolution'), postHeldOff: holdPost, heldTerrainRadius: holdTerrain, keySuffix: holdPost || holdTerrain !== null ? ':sharp' : '' }
          }
        }
      }
      // Thermal terrain decoupling on mobile: when warm blocks a terrain-radius climb (e.g. Cinematic 48
      // or Ultra 80), keep terrainRadius held at its reduced warm value and continue recovering
      // resolution / taauScale / post up to base instead of trapping the phone at low sharpness.
      if (this.mobile && warmTerrainBlocked) {
        const held = this.heldTerrainRadius ?? cur.terrainRadius ?? null
        for (let r = this.rung - 1; r >= baseRung; r--) {
          const cand = this.ladder[r]
          if (cand.pixelRatio > warmRatioCap && cand.pixelRatio > cur.pixelRatio) continue
          if ((cand.taauScale ?? 0) > (base.taauScale ?? 1) && (cand.taauScale ?? 0) > (cur.taauScale ?? 0)) continue
          const holdPost = needSharpness && cand.post > 0
          const eff = this.settingsAt(r, holdPost, held)
          if (!sameSettings(eff, cur)) {
            const stepKind: RungKind = eff.post > cur.post ? 'post' : 'resolution'
            return { level: this.level, rung: r, timing: this.timingOf(stepKind), postHeldOff: holdPost, heldTerrainRadius: held, keySuffix: ':warm' }
          }
        }
        return null
      }
      if (this.thermallyWarm) {
        if (warmTerrainBlocked) return null
        if (this.mobile) {
          if (next.pixelRatio > warmRatioCap && next.pixelRatio > cur.pixelRatio) return null
          if ((next.taauScale ?? 0) > (base?.taauScale ?? 1) && (next.taauScale ?? 0) > (cur.taauScale ?? 0)) return null
        }
      }
      const nextPostHeld = this.postHeldOff && next.post > 0
      const nextHeldTerrain = this.heldTerrainRadius !== null && next.terrainRadius !== undefined && next.terrainRadius > this.heldTerrainRadius
        ? this.heldTerrainRadius : null
      return { level: this.level, rung: this.rung - 1, timing: this.timingOf(cur.kind), postHeldOff: nextPostHeld, heldTerrainRadius: nextHeldTerrain }
    }

    // At or above base rung: restore held-off post effects once sharpness has reached base.
    if (this.postHeldOff) {
      return { level: this.level, rung: this.rung, timing: this.timingOf('post'), postHeldOff: false, heldTerrainRadius: this.heldTerrainRadius, keySuffix: ':post' }
    }
    // Restore thermally held terrain radius one step at a time once the phone cools below warm.
    if (this.heldTerrainRadius !== null) {
      if (this.thermallyWarm) return null
      const targetRadius = this.ladder[this.rung].terrainRadius
      if (targetRadius !== undefined && targetRadius > this.heldTerrainRadius) {
        const stepUp = TERRAIN_LOD_RADII.find(r => r > this.heldTerrainRadius! && r <= targetRadius) ?? targetRadius
        const nextHeld = stepUp >= targetRadius ? null : stepUp
        return { level: this.level, rung: this.rung, timing: this.timingOf('terrain'), postHeldOff: false, heldTerrainRadius: nextHeld, keySuffix: `:terrain:${stepUp}` }
      }
    }

    if (this.rung > 0) {
      const next = this.ladder[this.rung - 1]
      if (this.thermallyWarm) {
        if ((next.terrainRadius ?? 0) > (cur.terrainRadius ?? 0)) return null
        // Thermal-safe mobile boost: once warm (thermalHoldAt or predictive headroom >= 0.90), a phone may still
        // recover shed rungs back to its base pixelRatio / base TAAU scale, but never boosts above base.
        if (this.mobile) {
          if (next.pixelRatio > warmRatioCap && next.pixelRatio > cur.pixelRatio) return null
          if ((next.taauScale ?? 0) > (base?.taauScale ?? 1) && (next.taauScale ?? 0) > (cur.taauScale ?? 0)) return null
        }
      }
      return { level: this.level, rung: this.rung - 1, timing: this.timingOf(cur.kind), postHeldOff: false, heldTerrainRadius: null }
    }
    if (this.levelPinned || this.level >= this.ceiling || this.thermallyWarm) return null
    const level = (this.level + 1) as QualityLevel
    // The next level is entered at the resolution and post budget drawn now: the axis is the same for every level.
    return { level, rung: this.mapRung(cur, this.ladderFor(level)), timing: RUNG_TIMING.level, postHeldOff: false, heldTerrainRadius: null }
  }
  private shedTiming() {
    const next = this.nextShedStep()
    if (next) return this.timingOf(next.kind)
    return this.levelPinned || this.level === 0 ? null : RUNG_TIMING.level
  }
  /** `builds`: shader pipelines made since the last frame (FrameMetrics.pipelinesFresh), 0 where unreadable. */
  sample(frameMs: number, visible = true, physicsMs = 0, builds = 0): GovernorChange | null {
    if (!visible || !Number.isFinite(frameMs) || frameMs <= 0 || frameMs > 1000) { this.clearEvidence(); return null }
    this.clock += frameMs
    if (builds > 0) this.buildUntil = this.clock + GOVERNOR.buildEchoMs
    if (this.probe && this.clock >= this.probe.until) {
      this.backoff.set(this.probe.key, Math.max(1, (this.backoff.get(this.probe.key) ?? 1) / 2)); this.probe = null
    }
    if (this.settle > 0) { this.settle -= frameMs; return null }
    this.window.push(frameMs); this.windowMs += frameMs
    if (this.terrainAuto && physicsMs >= this.targetMs) this.physicsOverBudget++
    if (this.windowMs < GOVERNOR.windowMs) return null
    const sorted = this.window.sort((a, b) => a - b)
    const n = sorted.length, lastIdx = n - 1
    const mobile = this.mobile
    const w: FrameWindow = {
      frames: n,
      durationMs: this.windowMs,
      p10: sorted[Math.min(lastIdx, Math.floor(0.1 * n))],
      p90: sorted[Math.min(lastIdx, Math.floor(0.9 * n))],
      p95: sorted[Math.min(lastIdx, Math.floor(0.95 * n))],
      clean: sorted[Math.min(lastIdx, Math.floor((mobile ? MOBILE_RECOVERY.cleanPercentile : 0.95) * n))],
    }
    const physicsBound = this.physicsOverBudget > w.frames / 2
    this.physicsOverBudget = 0
    this.last = w; this.window.length = 0; this.windowMs = 0
    this.noteDisplay(w.p10, false)
    this.warmup += w.durationMs
    if (this.warmup < GOVERNOR.warmupMs || !this.auto) return null
    const target = this.targetMs
    const fastDisplay = this.paceMs > 0 && this.paceMs < target * 0.9
    const slow = w.p90 > target * GOVERNOR.slowFactor
    // A 120 Hz idle probe can outlive the browser switching to 60 Hz in play.
    // Trust sustained target-paced draws for desktop Auto rungs only. A slow
    // GPU averaging 58 fps still needs real headroom on a fast display.
    const paced = fastDisplay && !mobile && this.resolution === null && this.rung > 0 && target === 1000 / 60
      && Math.abs(w.durationMs / w.frames - target) <= target * GOVERNOR.cadenceTolerance
      && snapInterval(w.p10) === target
    const clean = w.clean <= target * (fastDisplay && !paced ? GOVERNOR.cleanFactorFastDisplay : GOVERNOR.cleanFactor)
    // A window a shader build fell into, or right after one, is neither slow nor clean evidence: what was gathered stays.
    if (!slow) this.excusedMs = 0
    else if (this.clock - w.durationMs < this.buildUntil && this.excusedMs < GOVERNOR.buildExcuseMs) { this.excusedMs += w.durationMs; return null }
    this.slowMs = slow ? this.slowMs + w.durationMs : 0
    // On a phone headroom leaks away through a window that is neither clean nor slow and is lost only to a
    // slow one (MOBILE_RECOVERY). Elsewhere any window that is not clean ends it, as before.
    this.cleanMs = clean ? this.cleanMs + w.durationMs : mobile && !slow ? Math.max(0, this.cleanMs - w.durationMs) : 0
    if (!clean) this.pendingLevel = null
    // Bots come after the post effects and before the resolution: only when they measurably
    // cost frame time, so a device bound by its graphics loses resolution, not company.
    const botStep = this.bots !== null && (physicsBound || this.ladder[this.rung + 1]?.kind !== 'post')
    if (slow && botStep && this.slowMs >= BOT_TIMING.shedMs && this.bots!.carried() > 0 && this.bots!.costly(target) && this.bots!.shed()) {
      this.slowMs = 0; this.settle = GOVERNOR.settleMs; this.botChanges++; return null
    }
    // Climbing reverses it: the resolution and TAAU scale come back first, then the bots, then the effects.
    if (clean && this.bots !== null && this.settings.kind !== 'resolution' && this.cleanMs >= BOT_TIMING.climbMs && this.bots.carried() < this.bots.requested() && this.bots.climb()) {
      this.cleanMs = 0; this.settle = GOVERNOR.settleMs; this.botChanges++; return null
    }
    if (slow) {
      // When physics alone misses the target on most frames, shrinking the terrain or
      // framebuffer cannot rescue it. Costly bots already got first refusal above.
      if (physicsBound) { this.slowMs = 0; return null }
      const timing = this.shedTiming()
      if (!timing || this.slowMs < timing.shedMs) return null
      return this.shed()
    }
    const up = this.climbTarget()
    const wait = this.climbWaitMs()
    if (!clean || !up || wait === null || this.cleanMs < wait) return null
    if (up.level === this.level) return this.climb()
    // A level climb waits for the next world, or for the grace period with headroom unbroken.
    if (this.pendingLevel === null) { this.pendingLevel = (this.level + 1) as QualityLevel; this.pendingAt = this.clock; return null }
    return this.clock - this.pendingAt >= GOVERNOR.climbGraceMs && (this.canClimbVisible?.(this.pendingLevel) ?? true) ? this.climb() : null
  }
  /** Whether applyPendingClimb would take a climb now, without taking it. */
  pendingClimbReady(): boolean {
    const up = this.climbTarget()
    return this.pendingLevel !== null && this.auto && !!up && up.level !== this.level
  }
  /** The controller reports a moment when a shader build will not be seen. Takes a pending level climb. */
  applyPendingClimb(): GovernorChange | null {
    const up = this.climbTarget()
    if (this.pendingLevel === null || !this.auto || !up || up.level === this.level) { this.pendingLevel = null; return null }
    return this.climb()
  }
  /** Replay an adjacent boundary (a diagnostic sweep): the next level, at its own start on the axis. */
  replayLevelBoundary(up: boolean): GovernorChange {
    const level = Math.max(0, Math.min(5, this.level + (up ? 1 : -1))) as QualityLevel
    this.level = level; this.ladder = this.ladderFor(level); this.rung = this.startRung(level); this.postHeldOff = false; this.heldTerrainRadius = null; this.changes++
    return this.change(up ? 'level-climb' : 'level-drop')
  }
  private shed(): GovernorChange {
    const nextStep = this.nextShedStep()
    const failedPostProbe = Boolean(this.probe && this.clock < this.probe.until && this.probe.key.endsWith(':post'))
    if (this.probe && this.clock < this.probe.until) {
      let most: number = GOVERNOR.maxBackoff
      if (!this.probe.key.endsWith(':level')) {
        if (this.mobile) most = MOBILE_RECOVERY.maxRungBackoff
        else if (nextStep && this.rung >= this.startRung()) {
          const ratio = this.ladder[nextStep.rung].pixelRatio
          if (ratio <= 1 && ratio < this.settings.pixelRatio) most = GOVERNOR.maxRecoveryBackoff
        }
      }
      this.backoff.set(this.probe.key, Math.min(most, (this.backoff.get(this.probe.key) ?? 1) * 2))
    }
    this.probe = null; this.changes++; this.calibrating = false
    if (failedPostProbe && this.settings.post > 0) {
      this.postHeldOff = true
      return this.change('shed')
    }
    if (nextStep) {
      this.rung = nextStep.rung
      this.postHeldOff = nextStep.postHeldOff
      this.heldTerrainRadius = nextStep.heldTerrainRadius
      return this.change('shed')
    }
    const from = this.settings
    const terrainWasShed = (from.terrainRadius ?? 0) < (this.ladder[this.startRung()].terrainRadius ?? 0)
    this.level = (this.level - 1) as QualityLevel; this.ladder = this.ladderFor(this.level)
    this.postHeldOff = false; this.heldTerrainRadius = null
    // A phone left at the floor can take minutes to recover. On a drop, keep the post
    // budget shed and cap output at the lower level's starting pixel ratio.
    this.rung = this.mapRung(from)
    if (this.mobile) {
      const base = this.ladder[this.startRung()]
      const terrainAtNewBase = terrainWasShed && from.terrainRadius === base.terrainRadius
      for (let step = 0; step < LEVEL_DROP_RESTORE && this.rung > 0; step++) {
        let nextRung = this.rung - 1
        let nextPostHeld: boolean = this.postHeldOff
        let next = this.ladder[nextRung]
        // On high-DPR manual resolution, post-off sits below all TAAU steps; restore TAAU
        // sharpness while keeping post held off rather than aborting on next.post > from.post.
        if (next.post > from.post && from.post === 0 && base.taauScale !== undefined && (this.settings.taauScale ?? base.taauScale) < base.taauScale) {
          const curScale = this.settings.taauScale ?? 0
          let candidate = -1
          for (let r = nextRung; r >= this.startRung(); r--) {
            if ((this.ladder[r].taauScale ?? 0) > curScale && this.ladder[r].pixelRatio <= base.pixelRatio) {
              candidate = r
              break
            }
          }
          if (candidate < 0) break
          nextRung = candidate
          next = this.ladder[nextRung]
          nextPostHeld = true
        } else if (next.post > from.post || next.pixelRatio > base.pixelRatio) {
          break
        }
        // When the smaller radius is already the new default, reserve further recovery
        // for the output canvas. A second internal scale increase can erase the relief.
        if (terrainAtNewBase && step > 0 && next.pixelRatio === this.settings.pixelRatio) break
        this.rung = nextRung
        this.postHeldOff = nextPostHeld
      }
    }
    return this.change('level-drop')
  }
  private climb(): GovernorChange {
    const up = this.climbTarget()!
    const reason = up.level !== this.level ? 'level-climb' : 'climb', key = this.climbKey(up)
    if (up.level !== this.level) { this.level = up.level; this.ladder = this.ladderFor(up.level) }
    this.rung = up.rung; this.postHeldOff = up.postHeldOff; this.heldTerrainRadius = up.heldTerrainRadius; this.changes++
    this.probe = { key, until: this.clock + GOVERNOR.probationMs }
    return this.change(reason)
  }
}

export interface QualityTerrain { setRenderQuality?(options: { level: 0 | 1 | 2; quality: QualityLevel; drawDistance: number; detail: number; groundCover: boolean }): void; onRegenerate?(listener: () => void): () => void; regeneratedByReshape?(): boolean }
export interface FrameMetrics { fps: number; frameMs: number; physicsMs: number; drawCalls: number; triangles: number; firstFrameMs: number | null
  /** World draws so far, and whether a frame-rate cap is pacing play: then frameMs is the interval between draws, not between animation frames (Game.step). */
  draws?: number; paced?: boolean
  /** Renderer pipeline cache this frame: live size and objects not seen before. Absent or null where unreadable. */
  pipelinesLive?: number | null; pipelinesFresh?: number | null }
/** Values the governor has actually applied, for consumers that need more than the level budget. */
export interface EffectiveQuality extends RungSettings { level: QualityLevel; rung: number; rungs: number; auto: boolean; targetFps: number }
let effective: EffectiveQuality = { ...buildLadder(4)[0], level: 4, rung: 0, rungs: buildLadder(4).length, auto: true, targetFps: 60 }
/** Latest applied rung values. qualityBudget() stays the level's full budget. */
export function effectiveQuality(): EffectiveQuality { return effective }

/** What the interface shows and edits. The same object is returned until something changes. */
export interface QualityState {
  readonly level: QualityLevel
  readonly name: string
  readonly auto: boolean
  /** The player chose this level: the governor eases inside it but does not leave it. */
  readonly pinned: boolean
  readonly rung: number
  readonly rungs: number
  /** What the governor is easing below the level's start right now, or null when nothing is. */
  readonly easing: RungKind | null
  /** The governor has climbed resolution above where the level starts. */
  readonly boosted: boolean
  /** Frame-rate cap in force from the settings, Hz; 0 for the display's maximum. */
  readonly frameCap: number
  readonly ceiling: QualityLevel
  readonly postTier: PostTier
  /** The player's render resolution as a fraction of native, or null for Auto. */
  readonly resolution: number | null
  /** The pixel ratio drawn now, and the display's own. */
  readonly pixelRatio: number
  readonly devicePixelRatio: number
  /** A level the player picked that is not applied yet, or null. The settings show this one; what is drawn goes by `level`. */
  readonly picked?: QualityLevel | null
  /** Every parameter the level owns, in display order. */
  readonly presetIds: readonly string[]
  /** The level's own value for each owned parameter registered so far. */
  readonly preset: Readonly<Record<string, ParamValue>>
  /** Values the player set by hand under this level. They last until the player changes level. */
  readonly overrides: Readonly<Record<string, ParamValue>>
}
/** One level change, for diagnostics: who made it, whether it was covered, and the pipelines it built. */
export interface LevelChangeRecord { from: QualityLevel; to: QualityLevel; by: 'player' | 'governor' | 'start'; covered: boolean; pipelinesCreated: number | null }
/** Bind methods to their controller before passing this interface to presentation code. */
export interface QualitySource {
  readonly qualityLevels: ReadonlyArray<{ readonly index: QualityLevel; readonly name: string }>
  getQualityState(): QualityState
  setLevel(level: number): void
  stepUp(): boolean
  stepDown(): boolean
  setAuto(on: boolean): void
  /** Set the render resolution (a fraction of native) or Auto (null). */
  setResolution?(resolution: number | null): void
  clearOverride(id: string): void
  clearOverrides(): void
  subscribeQuality(listener: (state: QualityState) => void): () => void
}

/**
 * Player and governor:
 * - The player choosing a level applies its whole preset, clears every override and pins the
 *   level. The governor still eases resolution and the post budget inside it under sustained
 *   pressure, but never leaves it.
 * - Any owned parameter the player then sets by hand is an override. It stays until the
 *   player next changes level; a level change made by the governor leaves it alone.
 * - Turning gfx.auto on releases the pin and lets the governor move across levels. Turning it
 *   off holds the level at its full budget; only the load crash fallback still lowers it.
 * - Automatic climbs never exceed what the graphics stack can do or the crash fallback level.
 * - The level, the pin, automation and the overrides are saved, so the next visit starts
 *   where this one settled. A level Auto dropped to is tried one level higher, up to the
 *   device's normal start: on a phone nothing else brings it back (#1226). The higher level is
 *   saved once a world has loaded at it, and a level that crashed is not tried again.
 */
export class QualityController implements QualitySource {
  /** Crash marker: tab scoped, so another tab does not look like a failed load. */
  private session: StorageLike | null = null
  /** Settled level and fine-tuning: kept between visits. */
  private store: StorageLike | null = null
  private ignoreStorage: StorageLike | null = null
  private renderer: WebGPURenderer | null = null
  private terrain: QualityTerrain | null = null
  private hud: HTMLPreElement | null = null
  private hudElapsed = 0
  private loading = true
  private unsubscribe: (() => void) | null = null
  private capability: Capability = { start: 3, ceiling: 5 }
  private crashCap: QualityLevel = 5
  private firstVisit = true
  /**
   * Coming back from an automatic drop (#1226).
   * dropped: Auto lowered the level, and nobody has chosen one since. Saved while it is below the normal start.
   * from: the dropped level this visit started one above, until a world has loaded at the higher one.
   * crashed: the lowest level whose load did not finish on this device.
   */
  private recovery: { dropped: boolean; from: QualityLevel | null; crashed: QualityLevel | null } = { dropped: false, from: null, crashed: null }
  /** A world is loading (beginEntryLoad to finishEntryLoad). */
  private entering = false
  /** The page has been hidden during this load, with the graphics device still there. A phone may take it back then, which says nothing about the level. */
  private hiddenInLoad = false
  private get deviceLost() { return (this.renderer as { _isDeviceLost?: boolean } | null)?._isDeviceLost === true }
  /** A level from the address is for this page load only and is not saved as the device's level. */
  private transient = false
  private writing = 0
  private appliedLevel = -1
  /** The player chose a level, perhaps the current one again: write its whole preset anyway. */
  private reapply = false
  private appliedIds = new Set<string>()
  private terrainWritten = false
  private overrides: Record<string, ParamValue> = {}
  private state: QualityState | null = null
  private readonly qualityListeners = new Set<(state: QualityState) => void>()
  private counting: { record: LevelChangeRecord; leftMs: number } | null = null
  /** Recent level changes, newest last, for diagnostics and browser checks. */
  readonly levelChanges: LevelChangeRecord[] = []
  private levelChangeCount = 0
  readonly qualityLevels = Object.freeze(LEVELS.map((level, index) => Object.freeze({ index: index as QualityLevel, name: level.name })))
  private lastReason: GovernorReason | 'start' = 'start'
  private unsubscribeThermal?: () => void
  private unsubscribeFieldSwitches?: () => void
  private thermalHeadroomTimer: ReturnType<typeof setInterval> | null = null
  private readonly pollThermalHeadroom = (): void => {
    if (this.disposed || !thermalGuard.value) return
    const headroom = thermalHeadroom(10)
    if (!Number.isFinite(headroom)) return
    if (this.loading || flashSwitches.freeze) {
      this.governor.thermalHeadroom = headroom
      return
    }
    const change = this.governor.noteThermalHeadroom(headroom)
    if (change) { this.lastReason = change.reason; this.apply('governor') }
  }
  governor: QualityGovernor
  private readonly history = new PerformanceHistory()
  private readonly performanceListeners = new Set<(snapshot: PerformanceSnapshot) => void>()
  private diagnosticsVisible = false
  private disposed = false
  private displayFrame: number | null = null
  private environment: (() => PerformanceEnvironment) | null = null
  private readonly onGameMode = () => {
    if (this.governor.setGameMode(androidGameMode())) this.apply('governor')
  }
  private readonly onVisibility = () => {
    if (!document.hidden) this.onGameMode()
    // Leaving a page hides it too, after pagehide: once the device is lost in view, that must not excuse the level.
    if (this.loading || this.entering) { this.hiddenInLoad ||= document.hidden && !this.deviceLost; this.markLoad() }
    if (this.recovery.from !== null) this.save()
    this.history.resetEvidence()
    this.publishPerformance()
  }
  private readonly onKey = (event: KeyboardEvent) => {
    if (event.code !== 'F3' || event.repeat) return
    event.preventDefault(); this.toggleDiagnostics()
  }
  setPerformanceEnvironment(read: () => PerformanceEnvironment) { if(this.disposed)return;this.environment = read; this.publishPerformance() }
  getPerformanceSnapshot(): PerformanceSnapshot {
    const g = this.governor
    return Object.freeze({ visible: this.diagnosticsVisible,
      quality: Object.freeze({...g.settings,level:g.level,rung:g.rung,rungs:g.ladder.length,auto:g.auto,targetFps:Math.round(1000/g.targetMs)}),
      levelPinned:g.levelPinned,qualityReason:this.lastReason,qualityChanges:g.changes,qualityLevelChanges:this.levelChangeCount,
      history:this.history.history,recommendation:this.picked === null ? this.history.recommendation : null,
      displayHz: g.displayMs ? Math.round(1000 / g.displayMs) : null,
      pipelines:this.history.pipelines,longFrames:this.history.longFrames,bots:this.botsNow(),
      environment:Object.freeze(this.environment?.() ?? {backend:'initializing',adapter:null,memoryGB:null,maxTextureSize:null,fallbackReason:null,deviceLost:null}) })
  }
  subscribePerformance(listener: (snapshot: PerformanceSnapshot) => void): () => void {
    if (this.disposed) return () => {}
    this.performanceListeners.add(listener); this.syncLegacyHud(); listener(this.getPerformanceSnapshot())
    return () => { this.performanceListeners.delete(listener); this.syncLegacyHud() }
  }
  private publishPerformance() {
    if (this.disposed) return
    const snapshot = this.getPerformanceSnapshot()
    for (const listener of this.performanceListeners) listener(snapshot)
  }
  private syncLegacyHud() {
    if (typeof document === 'undefined' || this.disposed) return
    if (this.performanceListeners.size || !this.diagnosticsVisible) { if(this.hud)this.hud.hidden=true; return }
    if (!this.hud) {
      this.hud=document.createElement('pre');this.hud.id='frame-time-hud'
      this.hud.style.cssText='position:fixed;right:12px;bottom:12px;z-index:10000;padding:10px;background:#100e16e8;color:#d9f4dc;font:12px monospace;pointer-events:none;margin:0'
      document.body.append(this.hud)
    }
    this.hud.hidden=false
  }
  setDiagnosticsVisible(visible: boolean) { this.diagnosticsVisible=visible;this.syncLegacyHud();this.publishPerformance() }
  toggleDiagnostics() { this.setDiagnosticsVisible(!this.diagnosticsVisible) }
  ignoreRecommendation() { this.history.ignore();storageWrite(this.ignoreStorage,RECOMMENDATION_IGNORE_KEY,'1');this.publishPerformance() }
  lowerRecommendedTier(): boolean {
    const offer=this.history.recommendation,g=this.governor
    if(!offer || offer.level!==g.level || g.level===0 || this.disposed)return false
    // The player accepted a lower level: same authority as choosing it, without restoring cost already shed.
    const target = (g.level - 1) as QualityLevel
    this.manualChange(target, () => {
      if (this.disposed || g.level !== offer.level) return
      const { crashed } = this.recovery
      this.recovery = { dropped: false, from: null, crashed: crashed !== null && target < crashed ? crashed : null }
      g.lowerManualLevel()
      this.lastReason = 'manual'
      this.apply('player')
    })
    return true
  }

  // ---- Levels, overrides and the one change event -------------------------------------
  getQualityState(): QualityState {
    if (!this.state) {
      const g = this.governor
      this.state = Object.freeze({ level: g.level, name: LEVELS[g.level].name, auto: g.auto, pinned: g.levelPinned, rung: g.rung, rungs: g.ladder.length,
        easing: g.easing ? g.settings.kind as RungKind : null, boosted: g.boosted, frameCap: frameCapHz(), ceiling: Math.min(this.capability.ceiling, this.crashCap) as QualityLevel, postTier: this.postTier,
        resolution: g.resolution, pixelRatio: g.settings.pixelRatio, devicePixelRatio: g.devicePixelRatio, picked: this.picked,
        presetIds: PRESET_IDS, preset: Object.freeze(presetFor(g.level)), overrides: Object.freeze({ ...this.overrides }) })
    }
    return this.state
  }
  /** Calls the listener now and after every change of level, rung, automation, pin or overrides. */
  subscribeQuality(listener: (state: QualityState) => void): () => void {
    if (this.disposed) return () => {}
    this.qualityListeners.add(listener); listener(this.getQualityState())
    return () => { this.qualityListeners.delete(listener) }
  }
  private publishQuality() {
    this.state = null
    if (this.disposed) return
    this.save()
    const state = this.getQualityState()
    for (const listener of this.qualityListeners) listener(state)
  }
  /**
   * Keep the level for the next visit. One a recovery is trying is not kept until a world has loaded at
   * it: until then the save holds the level it came from and, while something loads at the higher one,
   * names that as crashed. So a crash leaves the right save behind even if the tab, and its own crash
   * marker, are gone. Leaving the page or hiding it is not a crash, but losing the graphics device in view is.
   */
  private save(leaving = false) {
    if (this.transient) return
    const g = this.governor, { dropped, from, crashed } = this.recovery, automatic = g.auto && !g.levelPinned
    const trying = from !== null && automatic && g.level > from
    const atRisk = trying && (this.loading || this.entering) && (this.deviceLost ? !this.hiddenInLoad : !(leaving || pageHidden()))
    const worst = atRisk ? Math.min(g.level, crashed ?? g.level) as QualityLevel : crashed
    const level = trying ? from : g.level
    saveQuality(this.store, { level, auto: g.auto, pinned: g.levelPinned, overrides: this.overrides,
      // Kept while Auto is off, so turning it on again still brings the level back.
      dropped: dropped && !g.levelPinned && level < defaultStartLevel(this.capability), ...(worst === null ? {} : { crashed: worst }) })
  }
  /**
   * The tab's crash marker: the level being loaded, kept only while the player can see the page or
   * after the graphics device was lost in view. Phones close hidden tabs to get their memory back, and
   * the page is not told, so that must not read as a crash of this level (#1226). Every write goes
   * through here, after the old marker has been read.
   */
  private markLoad(leaving = false) {
    const underWay = this.loading || this.entering
    if (this.transient && underWay && !leaving) return
    const atRisk = underWay && !this.transient && (this.deviceLost ? !this.hiddenInLoad : !(leaving || pageHidden()))
    if (atRisk) storageWrite(this.session, LOAD_KEY, String(this.governor.level))
    else finishLoad(this.session)
  }
  /** Isolate a scripted quality sweep from saved settings and the live governor’s recovery evidence. */
  beginDiagnosticSweep() {
    const original = this.governor, store = this.store, transient = this.transient
    const overrides = this.overrides, reason = this.lastReason, budget = this.budget, recovery = { ...this.recovery }
    const changes = [...this.levelChanges], changeCount = this.levelChangeCount, counting = this.counting
    this.counting = null
    this.store = null
    this.overrides = { ...overrides }
    this.governor = new QualityGovernor({ level: original.level, auto: false, levelPinned: false,
      resolution: original.resolution, ceiling: 5, devicePixelRatio: original.devicePixelRatio, frameCap: original.frameCap, maxRatio: original.maxRatio, viewportPixels: original.viewportPixels })
    this.governor.ladder = original.ladder.slice()
    this.governor.rung = original.rung
    this.governor.displayMs = original.displayMs
    return {
      step: (level: QualityLevel) => {
        while (level !== this.governor.level) {
          this.lastReason = this.governor.replayLevelBoundary(level > this.governor.level).reason
          this.apply('governor', false)
        }
      },
      restore: () => {
        this.governor = original
        this.overrides = overrides
        this.recovery = recovery
        this.lastReason = reason
        this.transient = true
        this.budget = budget
        this.reapply = true
        try { this.apply('start') } finally {
          this.levelChanges.splice(0, this.levelChanges.length, ...changes)
          this.levelChangeCount = changeCount
          this.counting = counting
          this.store = store; this.transient = transient
        }
      },
    }
  }
  private ultraCaptureDepth = 0
  private ultraCapturePixelRatio: number | null = null
  /** True while a temporary paused Ultra Shot preset swap is active (suppresses live UI quality veils). */
  get isUltraCapturing(): boolean { return this.ultraCaptureDepth > 0 }
  /** Render a paused photo with an isolated governor and the full Ultra preset. */
  async withUltraCapture<T>(capture: () => Promise<T>, capturePixelRatio?: number): Promise<T> {
    const values = params.snapshot('all')
    const pending = this.pendingPixelRatio
    const session = this.session
    const prevManual = this.manualChange
    const prevPost = this.preparePostChange
    const prevUltraRatio = this.ultraCapturePixelRatio
    this.ultraCaptureDepth++
    this.ultraCapturePixelRatio = capturePixelRatio !== undefined && Number.isFinite(capturePixelRatio) && capturePixelRatio > 0 ? capturePixelRatio : null
    this.manualChange = (_level, apply) => apply()
    this.preparePostChange = (_label, apply) => apply()
    const sweep = this.beginDiagnosticSweep()
    try {
      this.session = null
      this.overrides = {}
      this.governor.setManualLevel(5)
      this.reapply = true
      this.apply('start')
      this.settleCoveredPostBudget()
      return await capture()
    } finally {
      try {
        this.ultraCapturePixelRatio = prevUltraRatio
        sweep.restore()
        for (const id of PRESET_IDS) {
          if (values[id] !== undefined && params.get(id)?.value !== values[id]) this.write(id, values[id])
        }
        // Let any param-change microtasks scheduled by the temporary restore run while isUltraCapturing is still true.
        await Promise.resolve()
      } finally {
        this.ultraCaptureDepth = Math.max(0, this.ultraCaptureDepth - 1)
        this.manualChange = prevManual
        this.preparePostChange = prevPost
        this.pendingPixelRatio = pending
        this.session = session
      }
    }
  }
  /** The shell can cover cold choices. Standalone viewers and startup apply immediately. */
  manualChange: (level: QualityLevel, apply: () => void) => void = (_level, apply) => apply()
  /** Checks whether applying current post settings (or the level's start rung when shedOverride=0) requires building cold shaders. */
  needsPostWarm: (shedOverride?: number) => boolean = () => false
  /** Covers cold graphics settings behind the transition veil; defaults to immediate execution. */
  preparePostChange: (label: string, apply: () => void, rollbackShading?: () => void) => void = (_label, apply) => apply()

  /** Counts the player's level choices, so a late fallback never replaces a newer one. */
  private levelChoices = 0
  /** The change that puts a level back, known by itself: one the shell drops leaves nothing set. */
  private levelReturn: (() => void) | null = null
  /**
   * Remember the level a covered change is about to replace. The returned function puts it back with
   * its pin and the player's own settings, and says whether there was a level to put back: nothing
   * automatic may change the level a player chose, pin Auto or clear their settings (#931).
   * `change` is what is about to be applied.
   */
  holdLevel(change: () => void): () => boolean {
    // It is itself such a return: if that runs out of time too, it ends there.
    if (change === this.levelReturn) return () => false
    const { level, levelPinned } = this.governor, overrides = { ...this.overrides }, choices = this.levelChoices, recovery = { ...this.recovery }
    return () => {
      if (this.disposed || this.governor.level === level || this.levelChoices !== choices) return false
      this.manualChange(level, this.levelReturn = () => {
        if (this.disposed || this.levelChoices !== choices) return
        this.governor.reset(level, 'manual')
        this.governor.levelPinned = levelPinned
        this.recovery = recovery
        this.overrides = { ...overrides }
        this.lastReason = 'manual'
        this.reapply = true
        this.apply('governor', true) // not 'player', which clears the settings just put back
      })
      return true
    }
  }
  /** The player chooses a level: its whole preset applies and every override is cleared. */
  setLevel(level: number) {
    if (this.disposed) return
    this.levelChoices++
    const target = levelNumber(level)
    this.manualChange(target, () => {
      if (this.disposed) return
      this.transient = false
      // Asked for by hand, a level that once crashed may be tried again. A lower choice says nothing about it.
      const { crashed } = this.recovery
      this.recovery = { dropped: false, from: null, crashed: crashed !== null && target < crashed ? crashed : null }
      this.governor.setManualLevel(target)
      this.governor.bots?.release?.()
      this.lastReason = 'manual'
      this.reapply = true
      this.apply('player')
    })
  }
  /** Kept by a crossing between worlds until the far world is on show (#993, `keepPicks`). */
  private picked: QualityLevel | null = null
  showPick(level: QualityLevel | null): void { this.picked = level; this.publishQuality(); this.publishPerformance() }
  stepUp(): boolean { const level = this.picked ?? this.governor.level; if (level >= 5) return false; this.setLevel(level + 1); return true }
  stepDown(): boolean { const level = this.picked ?? this.governor.level; if (level <= 0) return false; this.setLevel(level - 1); return true }
  setAuto(on: boolean) {
    if (this.disposed) return
    this.write(autoQuality.def.id, on)
    this.applyAutoChange(on)
  }
  private applyAutoChange(on: boolean) {
    const commit = () => {
      if (this.disposed) return
      this.lastReason = this.governor.setAuto(on).reason
      this.apply()
    }
    // Eased means below the level's start; a boosted rung has the same shaders as the start and needs no warm.
    const warm = (!on && this.governor.easing && this.governor.settings.post === 0) || this.needsPostWarm(this.governor.easing ? 0 : undefined)
    if (warm) this.preparePostChange(on ? 'Enabling automatic quality' : 'Updating graphics settings', commit)
    else commit()
  }
  private handleManualPostChange(id: string, value: ParamValue) {
    if (id === 'post.taauScale') {
      this.governor.setTaauAuto(false)
      this.publishQuality()
      return
    }
    const enabling = id !== 'post.on' && (typeof value === 'boolean' ? value : Number(value) > 0)
    const shedBlocked = enabling && this.governor.settings.post === 0
    const commit = () => {
      if (this.disposed) return
      if (shedBlocked && this.governor.restorePostRung()) {
        this.lastReason = 'manual'
        this.apply('player')
      } else {
        this.publishQuality()
      }
    }
    const warm = (shedBlocked && this.needsPostWarm(0)) || this.needsPostWarm()
    if (warm || shedBlocked) this.preparePostChange('Updating post effects', commit)
    else commit()
  }
  /** The player's render resolution, remembered on this device. Auto (null) is the level's budget. */
  setResolution(resolution: number | null) {
    if (this.disposed) return
    const change = this.governor.setResolution(resolution)
    storageWrite(this.store, RESOLUTION_KEY, this.governor.resolution === null ? null : String(this.governor.resolution))
    if (change) { this.lastReason = change.reason; this.apply() }
  }
  /**
   * Write these level-owned parameters again, after a field switch pinned or released them
   * (core/fieldSwitches.ts): the pin where there is one, else the player's override, else the
   * level's value. Through write(), so it is never taken for the player's own override or saved.
   */
  refreshPins(ids: readonly string[]) {
    const preset = presetFor(this.governor.level)
    for (const id of ids) { const value = id in this.overrides ? this.overrides[id] : preset[id]; if (value !== undefined) this.write(id, value) }
    this.publishQuality()
  }
  private shadingRevision = 0
  private coverShadingChange(previous: number, override: ParamValue | undefined, mixed = false) {
    const revision = ++this.shadingRevision
    if (Math.round(previous) === Math.round(vehicleShading.value)) return
    // Showroom already follows the registry synchronously. Cover the next draw now.
    // Queued preparation must use the latest materials, never replay an earlier edit.
    this.preparePostChange('Updating vehicle shading', () => {}, mixed ? undefined : () => {
      // Even another edit back to the same value supersedes this one.
      if (this.disposed || revision !== this.shadingRevision) return
      const id = vehicleShading.def.id
      if (override === undefined) delete this.overrides[id]
      else this.overrides[id] = override
      this.write(id, previous)
      this.publishQuality()
    })
  }
  /** Hand one parameter back to the level. */
  clearOverride(id: string) {
    if (!(id in this.overrides)) return
    if (id === terrainLodRadius.def.id || id === autoTerrainDetail.def.id) {
      delete this.overrides[terrainLodRadius.def.id]
      delete this.overrides[autoTerrainDetail.def.id]
      this.appliedIds.delete(autoTerrainDetail.def.id)
      this.appliedIds.delete(terrainLodRadius.def.id)
      this.apply()
      return
    }
    const override = this.overrides[id]
    delete this.overrides[id]
    const value = presetFor(this.governor.level)[id]
    const previous = vehicleShading.value
    if (value !== undefined) this.write(id, value)
    if (id === vehicleShading.def.id) this.coverShadingChange(previous, override)
    this.publishQuality()
  }
  clearOverrides() {
    const previous = vehicleShading.value
    const override = this.overrides[vehicleShading.def.id]
    const ids = Object.keys(this.overrides)
    for (const id of ids) this.appliedIds.delete(id)
    this.overrides = {}
    this.apply()
    if (override !== undefined || previous !== vehicleShading.value) {
      this.coverShadingChange(previous, override, override === undefined || ids.length > 1)
    }
  }
  pendingClimbReady(): boolean { return this.governor.pendingClimbReady() }
  /** Take the pending climb now, behind a cover: Game.takeEntryClimb, which has the new level prepared next. */
  takePendingClimb(): GovernorChange | null {
    const change = this.governor.applyPendingClimb()
    if (change) { this.lastReason = change.reason; this.apply('governor', true) }
    return change
  }
  private hasManualPostEffects(): boolean {
    for (const id of MANUAL_POST_IDS) {
      if (!(id in this.overrides)) continue
      const v = this.overrides[id]
      if (typeof v === 'boolean' ? v : Number(v) > 0) return true
    }
    return false
  }
  private tierFor(level: QualityLevel, automatic = true): PostTier {
    const raw = levelsForProfile()[level].postTier
    const tier = flashPostTier(raw)
    if (raw === 'base' && tier === 'base' && automatic && this.hasManualPostEffects()) return 'lite'
    return tier
  }
  /** Which parts of the post chain the current level may build. */
  get postTier(): PostTier { return this.tierFor(this.governor.level) }

  /** Resolve the render inputs without changing settings, including automatic overrides. */
  renderPreset(level: QualityLevel, automatic: boolean, shed = false): AdjacentRenderPreset {
    const values = params.snapshot('all')
    for (const [id, value] of Object.entries(presetFor(level))) {
      const param = params.get(id)
      if (param) values[id] = sanitize(param.def, pinnedValue(id) ?? (automatic ? this.overrides[id] ?? value : value))
    }
    values[qualityLevel.def.id] = level
    values[graphicsLevel.def.id] = legacyTier(level)
    return { level, tier: this.tierFor(level, automatic), shed,
      pixelRatio: startRatio(level, this.governor.devicePixelRatio, this.governor.resolution, this.governor.ratioCap(level)),
      value: id => values[id] }
  }

  constructor() {
    if (typeof window === 'undefined') { this.governor = new QualityGovernor({ level: levelNumber(qualityLevel.value) }); return }
    try { this.session = window.sessionStorage } catch { /* No tab storage: the crash marker stays in memory only. */ }
    try { this.store = window.localStorage ?? this.session } catch { this.store = this.session }
    this.ignoreStorage = this.session
    this.history.ignored = storageRead(this.ignoreStorage, RECOMMENDATION_IGNORE_KEY) === '1'
    const nav = navigator as Navigator & { deviceMemory?: number }
    this.capability = assessCapability({ memoryGB: nav.deviceMemory })
    const saved = loadSavedQuality([this.store, this.session])
    this.firstVisit = saved === null
    const override = graphicsOverride(location.search)
    this.transient = override !== undefined
    const pending = storageRead(this.session, LOAD_KEY)
    // An explicit ?gfx=N override pins the requested level for this load and must not be clamped
    // by a stale crashCap from an earlier session (#445).
    if (pending !== null && !this.transient) this.crashCap = Math.max(0, levelNumber(Number(pending)) - 1) as QualityLevel
    // A level in the address (?gfx=) is a choice made by hand for this page load. It pins the
    // level like setLevel, and nothing is saved until the player changes a setting.
    const normal = defaultStartLevel(this.capability)
    // One hot visit must not lower every later one: a level Auto dropped to is tried one higher (#1226).
    // Never one the player chose, and never a level whose load did not finish: it may crash again.
    // A save from before #1226 cannot say why its level is low. It is raised too, and from then on it can.
    const crashed = pending === null || this.transient ? saved?.crashed ?? null : Math.min(levelNumber(Number(pending)), saved?.crashed ?? 5) as QualityLevel
    this.recovery.crashed = crashed
    if (saved && saved.dropped !== false && !saved.pinned && pending === null && !this.transient) {
      this.recovery.dropped = true
      if (saved.auto && saved.level < Math.min(normal, crashed === null ? normal : crashed - 1)) this.recovery.from = saved.level
    }
    const wanted = this.recovery.from === null ? saved?.level ?? normal : this.recovery.from + 1 as QualityLevel
    // In a tab opened hidden, the marker beginLoad leaves is taken back by the apply() that ends this constructor (markLoad).
    const level: QualityLevel = override !== undefined ? override : beginLoad(this.session, wanted)
    this.hiddenInLoad = pageHidden()
    if (saved) { this.overrides = { ...saved.overrides }; this.write(autoQuality.def.id, saved.auto) }
    // The frame-rate cap and the highest automatic render scale are kept on the device, like the render resolution.
    const savedCap = Number(storageRead(this.store, FRAME_CAP_KEY)); if (Number.isFinite(savedCap) && savedCap >= 0 && storageRead(this.store, FRAME_CAP_KEY) !== null) this.write(frameCap.def.id, savedCap)
    const savedMax = Number(storageRead(this.store, MAX_RATIO_KEY)); if (savedMax > 0) this.write(maxPixelRatio.def.id, savedMax)
    const savedProfile = storageRead(this.store, PROFILE_KEY); if (savedProfile !== null && /^[012]$/.test(savedProfile)) this.write(qualityProfile.def.id, Number(savedProfile))
    this.governor = new QualityGovernor({
      level, ceiling: Math.min(this.capability.ceiling, this.crashCap) as QualityLevel, devicePixelRatio: window.devicePixelRatio || 1,
      auto: autoQuality.value, levelPinned: override !== undefined || saved?.pinned === true,
      resolution: renderResolution(storageRead(this.store, RESOLUTION_KEY)),
      // ?frameCap=30 (core/flashSwitches.ts) is a cap like any other to the governor: capped frames are not a slow device.
      frameCap: effectiveFrameCapHz(), maxRatio: Number(maxPixelRatio.value), viewportPixels: Math.round(window.innerWidth) * Math.round(window.innerHeight),
    })
    this.governor.setGameMode(androidGameMode())
    reportLoading('device', 0.05)
    this.probeDisplay()
    window.addEventListener('keydown', this.onKey)
    window.addEventListener('pagehide', this.onPageLeave)
    window.addEventListener('beforeunload', this.onPageLeave)
    document.addEventListener('visibilitychange', this.onVisibility)
    window.addEventListener('mira:gamemode', this.onGameMode)
    // The registry reports only the new value. Track preset and pin writes too,
    // but leave their preparation to the path that made the change.
    let lastShading = vehicleShading.value
    this.unsubscribe = params.onChange((id, value, source) => {
      if(params.get(id)?.def.scope==='world'){this.history.resetEvidence();this.publishPerformance()}
      if (id === vehicleShading.def.id) {
        const previous = lastShading
        lastShading = vehicleShading.value
        if (!this.writing && source === 'local') this.coverShadingChange(previous, this.overrides[id])
        else this.shadingRevision++
      }
      // sky.paintedDeck (issue 954) picks shader code in the sky dome and the post chain's sun mask when
      // their graphs are built, so its change is prepared behind the veil, never compiled in view: from any
      // source, since the dome rebuilds on every change of it, a snapshot's as much as the player's.
      if ((id === 'sky.paintedDeck' || id === 'weather.volcanicSkyRegime') && !this.writing) this.preparePostChange('Updating clouds', () => {})
      if (this.writing) return
      if (legacyTerrainPreset(id)) {
        this.write(id, params.get(id)!.def.default)
        return
      }
      if (id === adaptiveTerrainDetail.def.id || id === 'terrain.clipmap') {
        for (const key of [terrainLodRadius.def.id, terrainLodMaxStep.def.id]) this.appliedIds.delete(key)
        this.apply()
        return
      }
      if (id === frameCap.def.id || id === fpsCap60.def.id) {
        if (id === frameCap.def.id) storageWrite(this.store, FRAME_CAP_KEY, Number(value) === defaultFrameCap() ? null : String(Number(value)))
        this.syncFrameCap(true); return
      }
      if (id === maxPixelRatio.def.id) {
        storageWrite(this.store, MAX_RATIO_KEY, Number(value) === defaultMaxPixelRatio() ? null : String(Number(value)))
        const change = this.governor.setMaxRatio(Number(value))
        if (change) { this.lastReason = change.reason; this.apply() }
        return
      }
      if (id === qualityProfile.def.id) {
        const v = Math.max(0, Math.min(2, Math.round(Number(value))))
        storageWrite(this.store, PROFILE_KEY, v === 0 ? null : String(v))
        this.reapply = true
        this.governor.reset(this.governor.level, 'manual')
        this.lastReason = 'manual'
        this.apply('player')
        return
      }
      if (id === qualityLevel.def.id) this.setLevel(Number(value))
      else if (id === autoQuality.def.id) this.applyAutoChange(Boolean(value))
      // No level writes this one, but it picks which fog volume is built (#954).
      else if (source === 'local' && id === 'post.mistMatch') {
        if (this.needsPostWarm()) this.preparePostChange('Updating post effects', () => {})
      }
      else if (source === 'local' && PRESET_TABLE[id]) {
        this.transient = false; this.overrides[id] = value
        if (id === terrainLodRadius.def.id || id === autoTerrainDetail.def.id) {
          if (id === autoTerrainDetail.def.id && value) {
            delete this.overrides[terrainLodRadius.def.id]
            delete this.overrides[autoTerrainDetail.def.id]
          } else {
            // Turning Auto off holds the visible distance. Dragging the distance pins it too.
            this.overrides[terrainLodRadius.def.id] = terrainLodRadius.value
            this.overrides[autoTerrainDetail.def.id] = false
            this.write(autoTerrainDetail.def.id, false)
          }
          this.apply()
        } else if (id.startsWith('post.')) this.handleManualPostChange(id, value)
        else this.publishQuality()
      }
    })
    setNativeFrameRate(effectiveFrameCapHz())
    this.apply('start')
    this.unsubscribeFieldSwitches = onFieldSwitches(() => this.syncFrameCap())
    // A native shell's thermal status (core/thermal.ts). A browser reports none and this never fires.
    this.unsubscribeThermal = onThermal(status => {
      if (this.disposed || !thermalGuard.value) return
      const change = this.governor.noteThermal(status)
      if (change) { this.lastReason = change.reason; this.apply('governor') }
    })
    if (hasThermalHeadroom()) {
      this.pollThermalHeadroom()
      if (typeof setInterval !== 'undefined') {
        this.thermalHeadroomTimer = setInterval(this.pollThermalHeadroom, THERMAL_HEADROOM_CACHE_MS)
      }
    }
  }
  /** Sync governor target and native frame rate when gfx.frameCap or ?frameCap=30 changes. */
  private syncFrameCap(alwaysPublish = false): void {
    if (this.disposed) return
    const effectiveCap = effectiveFrameCapHz()
    const changed = effectiveCap !== this.governor.frameCap
    if (!changed && !alwaysPublish) return
    setNativeFrameRate(effectiveCap)
    const change = this.governor.setFrameCap(effectiveCap)
    if (change) { this.lastReason = change.reason; this.apply() }
    else { this.publishQuality(); this.publishPerformance() }
  }
  /** Apply thermal guard before world entry so a hot phone enters at a safe level and scale. */
  prepareForEntry(): boolean {
    if (this.disposed || !thermalGuard.value) return false
    const status = thermalStatus()
    if (status === null) return false
    const change = this.governor.prepareEntryThermal(status)
    if (!change) return false
    this.lastReason = change.reason
    this.apply('governor')
    return true
  }
  /**
   * While the game loads, many animation frames are idle, so their fastest intervals show
   * the display or browser frame cap before any heavy frame can disguise it.
   */
  private probeDisplay() {
    if (typeof requestAnimationFrame === 'undefined') return
    let last = -1
    const tick = (now: number) => {
      if (!this.loading || this.disposed) return
      if (last >= 0 && !document.hidden) this.governor.noteInterval(now - last)
      last = now; this.displayFrame = requestAnimationFrame(tick)
    }
    this.displayFrame = requestAnimationFrame(tick)
  }
  /** Parameter writes made by the controller, so the change listener does not treat them as the player's. */
  // A link switch (core/flashSwitches.ts) may hold a level-owned parameter at its Low value for this visit.
  private write(id: string, value: ParamValue) { this.writing++; try { params.set(id, pinnedValue(id) ?? value) } finally { this.writing-- } }
  /** What the WebGPU adapter probe found; a stalled probe sends the renderer straight to WebGL 2. */
  adapterProbe: AdapterProbe = 'unsupported'
  async initialize() {
    const nav = navigator as Navigator & { deviceMemory?: number; gpu?: { requestAdapter(options?: { powerPreference: string }): Promise<{ isFallbackAdapter?: boolean; limits: { maxTextureDimension2D: number } } | null> } }
    // Bounded: a stalled requestAdapter used to hang the whole startup here.
    const { probe, adapter } = await probeAdapter(nav.gpu, { powerPreference: 'high-performance' }, gpuDeadlineMs(location.search))
    this.adapterProbe = probe
    this.capability = assessCapability({ memoryGB: nav.deviceMemory, adapter: probe === 'available' || probe === 'fallback' ? probe : 'missing', maxTextureDimension2D: adapter?.limits.maxTextureDimension2D })
    const ceiling = Math.min(this.capability.ceiling, this.crashCap) as QualityLevel
    this.governor.setCeiling(ceiling)
    // A first visit starts where the probe says; a returning one keeps its level unless the stack can no longer carry it.
    // One that starts a level above an earlier drop (#1226) goes no higher than the start the probe allows.
    const normal = defaultStartLevel(this.capability)
    const most = this.firstVisit && !this.governor.levelPinned ? normal : this.recovery.from === null ? ceiling : Math.min(ceiling, Math.max(this.recovery.from, normal))
    const level = Math.min(this.governor.level, most) as QualityLevel
    if (level !== this.governor.level) { this.governor.reset(level, 'level-drop'); this.lastReason = 'level-drop' }
    this.apply('start')
  }
  /**
   * Set by Game. A new render scale resizes the canvas, and a resize clears it: applied here, after
   * the frame was drawn, Safari showed that cleared canvas for a frame (black flashes on iPhone in
   * busy scenes, where the governor steps resolution most). The scale waits for the next drawn
   * frame instead (takePixelRatio), so the resize and the draw happen in the same task.
   */
  deferPixelRatio = false
  private pendingPixelRatio: number | null = null
  /** Apply a render scale left by apply(); Game calls it just before it draws. */
  takePixelRatio(): void {
    if (this.pendingPixelRatio === null) return
    const ratio = this.pendingPixelRatio
    this.pendingPixelRatio = null
    this.renderer?.setPixelRatio(ratio)
  }
  attachRenderer(renderer: WebGPURenderer) {
    this.renderer = renderer
    // Sun shadows held off on WebKit and touch devices running WebGPU (flashSwitches.ts), written as
    // the level's own value so nothing is saved as the player's choice.
    gateSunShadows((renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend === true, !midPassCopyProven())
    const held = pinnedValue('gfx.shadowQuality')
    if (held !== undefined && params.get('gfx.shadowQuality')) this.write('gfx.shadowQuality', held)
    // The renderer may fall back after a successful adapter probe, or be forced to WebGL.
    if (!(renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend) {
      this.capability = { start: Math.min(this.capability.start, 2) as QualityLevel, ceiling: Math.min(this.capability.ceiling, 2) as QualityLevel }
      const ceiling = Math.min(this.capability.ceiling, this.crashCap) as QualityLevel
      this.governor.setCeiling(ceiling)
      if (this.governor.level > ceiling) { this.governor.reset(ceiling, 'level-drop'); this.lastReason = 'level-drop' }
    }
    this.apply('start')
  }
  /** Optional hook for terrain builders; no regeneration or physics changes are implied. */
  /** The game's bots, as a governor step and in the Performance card. See BotRelief. */
  attachBots(bots: BotRelief | null) { this.governor.bots = bots; this.publishPerformance() }
  private botChangesSeen = 0
  private botsNow(): PerformanceBots | null {
    const b = this.governor.bots
    return b ? { carried: b.carried(), requested: b.requested(), ...(b.asked ? { asked: b.asked() } : {}), costly: b.costly(this.governor.targetMs) } : null
  }
  /** The player accepted fewer bots: one leaves now. Their level is untouched. */
  fewerRecommendedBots(): boolean {
    const b = this.governor.bots
    if (!b || this.disposed || !b.shed(true)) return false
    this.history.resetEvidence(); this.publishPerformance(); return true
  }
  attachTerrain(terrain: QualityTerrain) { this.terrain = terrain; this.terrainWritten = false; this.onTerrain?.(terrain); this.apply('start') }
  /** Startup timing hook: main calls attachTerrain right after building the terrain. */
  onTerrain: ((terrain: QualityTerrain) => void) | null = null
  /**
   * Make the world match the governor. On a level change the whole preset is written in one
   * tick, so a post chain rebuilds once. Overrides are skipped unless the player made the
   * change, in which case they were cleared first.
   */
  private apply(by: 'player' | 'governor' | 'start' = 'governor', covered = by !== 'governor') {
    const start = longFrames.start()
    longFrames.event('Quality apply: ' + by)
    try { this.applySettings(by, covered) } finally { longFrames.end('Quality apply', start) }
  }

  private warmedVehicleShading = new Set<number>()
  /** Record a vehicle shading tier compiled behind cover so uncovered Auto drops may safely use it (#408). */
  markVehicleShadingWarmed(tier: number): void {
    const clamped = Math.max(0, Math.min(3, Math.round(tier)))
    this.warmedVehicleShading.add(clamped)
    // Once tier 3 is warmed, showroom.ts programTier() draws tier 2 with tier 3's compiled
    // materials (flakes uniform toggled off), so tier 2 compiles zero new shaders.
    if (clamped === 3) this.warmedVehicleShading.add(2)
  }
  /**
   * During uncovered automatic drops, never switch gfx.vehicleShading to an unwarmed tier
   * (e.g. Low tier 0 after entering at High+ on mobile or Desktop Cinematic/Ultra). Clamp to the
   * lowest warmed tier >= target; every other relief axis still drops immediately (#408).
   */
  private resolveVehicleShading(target: number, by: 'player' | 'governor' | 'start', covered: boolean): number {
    const desired = Math.max(0, Math.min(3, Math.round(target)))
    if (by !== 'governor' || covered || this.warmedVehicleShading.size === 0) return desired
    if (this.warmedVehicleShading.has(desired)) return desired
    let best = Infinity
    for (const tier of this.warmedVehicleShading) {
      if (tier >= desired && tier < best) best = tier
    }
    if (best !== Infinity) return best
    let highest = -1
    for (const tier of this.warmedVehicleShading) if (tier > highest) highest = tier
    return highest >= 0 ? highest : desired
  }
  private applySettings(by: 'player' | 'governor' | 'start', covered: boolean) {
    this.history.resetEvidence()
    const g = this.governor, level = g.level, budget = levelsForProfile()[level]
    const levelChanged = this.appliedLevel !== level || this.reapply
    this.reapply = false
    if (levelChanged) {
      this.shadingRevision++
      if (by === 'player') this.overrides = {}
      if (this.appliedLevel >= 0 && this.appliedLevel !== level) {
        if (by === 'governor' && level < this.appliedLevel && this.lastReason !== 'manual') this.recovery.dropped = true
        this.levelChangeCount++
        const record: LevelChangeRecord = { from: this.appliedLevel as QualityLevel, to: level, by, covered, pipelinesCreated: null }
        this.levelChanges.push(record); if (this.levelChanges.length > 16) this.levelChanges.shift()
        this.counting = { record, leftMs: 2000 }
      }
      this.appliedIds.clear()
    }
    g.setTerrainAuto(adaptiveTerrainDetail.value && !!params.get('terrain.clipmap')?.value
      && this.overrides[autoTerrainDetail.def.id] !== false && !(terrainLodRadius.def.id in this.overrides))
    const preset = presetFor(level)
    const postOnVal = Boolean(this.overrides['post.on'] ?? preset['post.on'] ?? params.get('post.on')?.value)
    const aaModeVal = Number(params.get('post.aaMode')?.value ?? 0)
    const taauPresetVal = Boolean(params.get('post.taauPreset')?.value ?? true)
    const upscaleAlone = Boolean(this.overrides['post.upscaleAlone'] ?? preset['post.upscaleAlone'] ?? false)
    const levelEffects = budget.postTier === 'lite' || budget.postTier === 'full'
    const taauActive = postOnVal && budget.postTier !== 'off' && (aaModeVal === 1 || aaModeVal === 3 || (aaModeVal === 0 && taauPresetVal && (levelEffects || upscaleAlone)))
    g.setTaauAuto(taauActive && !('post.taauScale' in this.overrides), by === 'start')
    const s = g.settings
    this.appliedLevel = level
    if (qualityLevel.value !== level) this.write(qualityLevel.def.id, level)
    if (this.loading || this.entering) this.markLoad()
    this.writePreset(by, covered)
    if (s.terrainRadius !== undefined && s.terrainRadius !== terrainLodRadius.value) this.write(terrainLodRadius.def.id, s.terrainRadius)
    if (s.taauScale !== undefined && Math.abs(s.taauScale - Number(params.get('post.taauScale')?.value ?? s.taauScale)) > 1e-4) this.write('post.taauScale', s.taauScale)
    const appliedRatio = this.ultraCapturePixelRatio ?? s.pixelRatio
    if (this.deferPixelRatio) this.pendingPixelRatio = appliedRatio
    else this.renderer?.setPixelRatio(appliedRatio)
    if (this.terrain && (levelChanged || !this.terrainWritten)) { this.terrain.setRenderQuality?.({ level: legacyTier(level), quality: level, drawDistance: budget.drawDistance, detail: budget.detail, groundCover: budget.groundCover }); this.terrainWritten = true }
    const effectiveShading = vehicleShading.def.id in this.overrides
      ? Number(this.overrides[vehicleShading.def.id])
      : this.resolveVehicleShading(s.vehicleShading, by, covered)
    effective = { ...s, vehicleShading: effectiveShading, level, rung: g.rung, rungs: g.ladder.length, auto: g.auto, targetFps: Math.round(1000 / g.targetMs) }
    if(typeof window !== 'undefined')window.dispatchEvent(new CustomEvent('mira:quality', { detail: { ...budget, ...effective, budget, reason: this.lastReason } }))
    this.publishQuality()
    this.publishPerformance()
  }
  /** Write the level's value, or the player's override, for every owned parameter not yet written at this level. */
  private writePreset(by: 'player' | 'governor' | 'start' = 'governor', covered = false) {
    const preset = presetFor(this.governor.level)
    let wrote = false
    for (const id in preset) {
      if (this.appliedIds.has(id)) continue
      this.appliedIds.add(id); wrote = true
      const radius = id === terrainLodRadius.def.id ? this.governor.settings.terrainRadius : undefined
      const raw = legacyTerrainPreset(id) ? preset[id] : this.overrides[id] ?? radius ?? preset[id]
      const value = id === vehicleShading.def.id && !(id in this.overrides)
        ? this.resolveVehicleShading(Number(raw), by, covered)
        : raw
      this.write(id, value)
    }
    return wrote
  }
  private budget = 1
  private postOn() { return this.governor.ladder[0].post > 0 }
  /**
   * How much of their strength post effects may use now, 0 to 1. It is the governor's first
   * rung inside a level: 1 at full budget, easing to 0 over about half a second when the
   * governor fades post effects (before it touches resolution), and back when it climbs.
   * Which effects exist at all is the level's decision, through their strengths and postTier.
   */
  get postBudget() { return this.budget }
  private get targetPostBudget() {
    return this.governor.settings.kind === 'base' || this.governor.settings.post > 0 || !this.postOn() ? 1 : 0
  }
  settleCoveredPostBudget(): void { this.budget = this.targetPostBudget }
  /** Tell the governor a post chain is drawing effects (or has stopped), so it can fade them first. */
  setPostActive(on: boolean) { const change = this.governor.setPostActive(on); if (change) { this.lastReason = change.reason; this.apply() } }
  /** Older three-step reading of what the graphics stack can do. Use postTier and the level budget instead. */
  get deviceLevel() { return legacyTier(Math.min(this.capability.ceiling, this.crashCap) as QualityLevel) }
  /** True until the first frame with draw calls, or until the lobby settles without preloading world shaders. */
  get isLoading() { return this.loading }
  /** Finish the startup load once the galaxy lobby is live without precompiling world shaders behind it. */
  finishLobbyLoad() {
    if (!this.loading) return
    this.loading = false; this.markLoad(); reportLoading('ready', 1)
    if (this.recovery.from !== null) this.save()
    for (const store of [this.store, this.session]) { storageWrite(store, LEVEL_KEY, null); storageWrite(store, MANUAL_KEY, null) }
  }
  /** Guard first-entry shader compilation with the same crash marker used during startup. */
  beginEntryLoad() {
    this.entering = true; this.hiddenInLoad = pageHidden()
    this.markLoad()
    if (this.recovery.from !== null) this.save()
  }
  finishEntryLoad() {
    this.entering = false
    this.markLoad()
    // A world loaded at this level: a recovery may keep it, and it is no longer one that crashed.
    const { from, crashed } = this.recovery, proved = crashed !== null && this.governor.level >= crashed
    if (from === null && !proved) return
    this.recovery.from = null
    if (proved) this.recovery.crashed = null
    this.save()
  }
  private readonly onPageLeave = () => {
    // Normal reloads, tab closes, and Android WebView app switches fire pagehide/beforeunload,
    // whereas real GPU/OOM renderer crashes terminate without firing either (#445).
    this.markLoad(true)
    if (this.recovery.from !== null) this.save(true)
  }
  /**
   * Once per rendered frame. `judge` is false while a lobby or menu is on screen: those
   * frames are spent on the lobby's own drawing, so they must not step the game's quality
   * down before the player has started. Evidence gathered so far is dropped too.
   */
  private readonly readBots = () => this.botsNow()
  private readonly sampleQuality: EffectiveQuality = { kind: 'base', pixelRatio: 1, vehicleShading: 1, particles: 1, shadows: 1, post: 1, level: 0, rung: 0, rungs: 1, auto: true, targetFps: 60 }
  frame(metrics: FrameMetrics, judge = true) {
    if(this.disposed)return
    const hidden = document.hidden
    const wasLoading=this.loading
    const counted=this.history.observe(metrics,!hidden)
    const dtMs = Number.isFinite(metrics.frameMs) && metrics.frameMs > 0 ? metrics.frameMs : 0
    if (this.counting) {
      const c = this.counting
      if (typeof metrics.pipelinesFresh === 'number') c.record.pipelinesCreated = (c.record.pipelinesCreated ?? 0) + metrics.pipelinesFresh
      c.leftMs -= dtMs; if (c.leftMs <= 0) this.counting = null
    }
    if (this.loading && metrics.drawCalls > 0) {
      this.loading = false; this.markLoad(); reportLoading('ready', 1)
      if (this.recovery.from !== null) this.save()
      // The load finished at this level: the three-tier settings have been carried over and can go.
      for (const store of [this.store, this.session]) { storageWrite(store, LEVEL_KEY, null); storageWrite(store, MANUAL_KEY, null) }
    }
    // Parameters of modules that loaded after the last level change get their level value now.
    if (this.appliedIds.size < PRESET_IDS.length && this.writePreset()) this.publishQuality()
    // ?freeze=1 (core/flashSwitches.ts): no governor step at all, and the render scale stays put.
    if (!this.loading && !flashSwitches.freeze) {
      const moved = this.governor.setDevicePixelRatio(window.devicePixelRatio || 1) ?? this.governor.setViewport(window.innerWidth, window.innerHeight)
      const change = this.governor.sample(metrics.frameMs, judge && !hidden, metrics.physicsMs, metrics.pipelinesFresh ?? 0) ?? moved
      if (change) { this.lastReason = change.reason; this.apply('governor') }
    }
    const g=this.governor
    const eligible=!wasLoading&&!this.loading&&judge&&!hidden
    const botChanges=g.botChanges
    const sq=this.sampleQuality, s=g.settings
    sq.kind=s.kind;sq.pixelRatio=s.pixelRatio;sq.vehicleShading=effective.vehicleShading;sq.particles=s.particles;sq.shadows=s.shadows;sq.post=s.post
    sq.level=g.level;sq.rung=g.rung;sq.rungs=g.ladder.length;sq.auto=g.auto;sq.targetFps=Math.round(1000/g.targetMs)
    const sampled = this.history.sample(metrics,eligible,sq,this.readBots)
    if (sampled && !this.loading && !flashSwitches.freeze && thermalGuard.value && this.history.latestThermalHeadroom !== null) {
      const thChange = this.governor.noteThermalHeadroom(this.history.latestThermalHeadroom)
      if (thChange) { this.lastReason = thChange.reason; this.apply('governor') }
    }
    if(sampled||counted||botChanges!==this.botChangesSeen)this.publishPerformance()
    this.botChangesSeen=botChanges
    // Ease toward the rung's budget: full while effects are not faded (or none are active).
    const wanted = this.targetPostBudget
    const step = Math.min(1, dtMs * 0.002)
    this.budget += Math.max(-step, Math.min(step, wanted - this.budget))
    this.hudElapsed += dtMs
    if (this.hud && !this.hud.hidden && this.hudElapsed >= 250) {
      this.hudElapsed = 0
      const g = this.governor, s = g.settings, kind = s.kind === 'base' ? 'full' : s.kind
      this.hud.textContent = `${qualityBudget().name} / ${metrics.fps.toFixed(0)} fps (target ${Math.round(1000 / g.targetMs)})\n`
        + `Rung ${g.rung}/${g.ladder.length - 1} ${kind}${g.auto ? '' : ' (auto off)'}\nPixel ratio ${s.pixelRatio.toFixed(2)} / shading ${s.vehicleShading}\n`
        + `Frame ${metrics.frameMs.toFixed(1)} ms${g.last ? ` / p90 ${g.last.p90.toFixed(1)}` : ''}\nPhysics ${metrics.physicsMs.toFixed(2)} ms\nDraws ${metrics.drawCalls} / triangles ${metrics.triangles.toLocaleString()}${g.thermal > 0 || thermalStatus() !== null ? `\nThermal status ${g.thermal} (host)` : ''}`
    }
  }
  dispose() {
    this.disposed=true;this.unsubscribe?.();this.unsubscribeThermal?.();this.unsubscribeFieldSwitches?.();this.unsubscribeFieldSwitches=undefined;this.performanceListeners.clear();this.qualityListeners.clear();this.environment=null
    if (this.thermalHeadroomTimer !== null) { clearInterval(this.thermalHeadroomTimer); this.thermalHeadroomTimer = null }
    if(typeof window!=='undefined'){window.removeEventListener('keydown',this.onKey);window.removeEventListener('pagehide',this.onPageLeave);window.removeEventListener('beforeunload',this.onPageLeave);window.removeEventListener('mira:gamemode',this.onGameMode)}
    if(typeof document!=='undefined')document.removeEventListener('visibilitychange',this.onVisibility)
    if(this.displayFrame!==null&&typeof cancelAnimationFrame!=='undefined')cancelAnimationFrame(this.displayFrame)
    this.hud?.remove()
  }
}
