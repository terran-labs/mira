import { BENTHIC_STRIDE, worldReefLayoutSteps, type BenthicLayout } from './benthic'
import { reefCatalog, SceneryCatalog } from './sceneryCatalog'
import { applyContact, vehicleContact } from './sceneryContact'
import { structuralOccupancy } from './sceneryOccupancy'
import { PARROTFISH, REEF_FISH, REEF_SWELL, SIZE_SPREAD, paintReefFish, reefFormation, reefPigments } from './reefFish'
import { ReefSchools } from './reefSchools'
import { deferTextureDispose } from '../../core/textureLifecycle'
/**
 * Shallow-to-mid seabed life (#20 + alien marine flora): low smooth cobbles, gently swaying
 * seagrass meadows, towering bioluminescent alien kelp forests, exotic spiral/fan seaweeds,
 * and GPU-animated schools of smooth-bodied fish in clear and murky ocean waters.
 *
 * Pure procedural geometry and TSL shaders (zero shipped assets, zero birds).
 * Quality-gated by `water.seabedLife` (0 at Minimal and Low, scaling density up on Medium through
 * Ultra). Bucketed into 8x8 spatial patches so instances wrap seamlessly across the torus seam.
 */
import { headlightFadeIn, headlightFadeOut, headlightsEnabled } from '../../vehicles/effects/headlights'
import { Chimneys, placeThermalVents, ventBed, ventLift, type ThermalVent } from './thermalVents'
import { VentFauna, VENT_ENTER_DIST_DESKTOP, VENT_HYSTERESIS } from './ventFauna'
import { FarGroup } from '../../core/farGroup'
import type { SpringFlora } from './springFlora'
import { fishLamp, fishSeparation, shoalTraffic } from '../water/fishLamp'
import { reactiveFauna, thermalVents, waterKelpMorph, waterPlantWake, waterRootedContact, waterShaftContact } from '../../../shared/previewParams'
import { KELP_FOOT_BOTTOM, KELP_FOOT_INDICES, KELP_FOOT_ROWS, KELP_FOOT_SIDES, KELP_FOOT_SPAN, KELP_FOOT_TOP, kelpFootRadius, kelpFootVertices } from './kelpFoot'
import { SHAFT_TIP_KEEPS, SHAFT_TOUCH_LEAST, SeaShafts, hullOf } from './seaShaft'
import { seaWake, wakeCoverNode, wakeNode, type WakeMover } from './seaWake'
import { KEEL_LEAN_FROM, keelBowNode, keelUniform } from '../seabed/keelBend'
import * as THREE from 'three/webgpu'
import {
  Fn, If, attribute, cameraPosition, cameraViewMatrix, clamp, modelWorldMatrix, cos, cross, dot, float, floor, fract, inverseSqrt, max, min, mix, normalize, positionLocal, positionView, renderGroup,
  screenCoordinate, select, sharedUniformGroup, sin, smoothstep, step, texture, time, uniform, vec2, vec3, vec4,
} from 'three/tsl'
import { defineParam } from '../../../shared/params'
import { levelNumber, qualityLevel, resolvedQualityProfile } from '../../core/quality'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import type { System } from '../../core/Game'
import { retire } from '../../core/retire'
import { drain, type SliceStep } from '../../core/sliced'
import { wrapCoord, wrapDelta, wrapDistance } from '../../../shared/wrap'
import { applyCurve, horizonState, markStaticCurveTree } from '../curve'
import { registerPrePassSkip } from '../../core/prePassSkip'
import { seaLevel, seaSettled } from '../seaLevel'
import { waterClarity, waterKelpGlow, waterSeabedLife } from '../water/params'
import { createOpaqueStoneMaterial } from './BenthicReef'
import { bioSwell, exciteBioGlow, nightBloomNode, nightVisNode, shoalGlow, stirBioWake, veinGlow, wakeStir } from './bioGlow'
import { emitFaunaFlash } from '../water/AbyssalFauna'
import type { TerrainData } from './generate'
import { fbm, hash2, smoothstep as smoothstepNum, subSeed } from './noise'
import { HeightSampler } from './sampler'
import { builtOn, keepPlants, laidOnceSteps, madeGround } from './madeGround'
import type { TerrainMaterial } from './material'
import { BED_NORMAL, BED_ROUGHNESS, bedShareNode, blendU, syncVegBlend } from './vegBlend'
import { seaFrozen } from './seaIce'
import { alpineRevision, hasMarsOceans, isLandlocked, worldSeaKind } from './settings'
import { waterBodiesOf } from '../water/waterBody'
import { sierraBasinFrame } from './glacialBasinFrame'
import { lavaSurfaceAt } from './lava'
import { alpineIceLine } from './alpineIce'
import { springCavePoolSurfaceAt } from './springCaveLayout'
import { inlandBodyClaims, waterBodiesForData } from '../water/waterProperties'
import { buildSunkenLayout } from './sunkenStructures'
import { nearCavern } from './caves/cavernLayout'
import { hasMarineEcosystem, isFreshwaterWorld } from './worldTraits'
import { isFeaturePermitted, resolveBiomeContext } from '../biomeCanon'
import { lakeDeepShade } from './lakeShade'

/** True when (x, z) lies inside an inland lake, perched pool, river, oasis, or spring cavern above sea level (#689). */
function isInlandWaterAt(data: TerrainData, x: number, z: number, sea: number): boolean {
  if (data.lava && lavaSurfaceAt(data.lava, x, z, sea) > sea) return true
  if (data.caves?.length && springCavePoolSurfaceAt(data.caves, x, z, sea) > sea) return true
  // #563: any recorded inland body standing above the sea (water/waterProperties.ts) also keeps sea life out.
  // An added exclusion only: it never lets marine life in where the tests above keep it out.
  return inlandBodyClaims(waterBodiesForData(data, sea), x, z, sea)
}

/** How far a vehicle close by leans kelp, seaweed, plumes and seagrass away from itself: 0 not at all, 1 as tuned. */
export const waterFrondBend = defineParam({
  id: 'water.frondBend', label: 'How far a vehicle bends sea plants away', group: 'Water', scope: 'client', default: 1, min: 0, max: 2, step: 0.05,
})
/**
 * Kelp within this many metres of the camera is drawn with its full shape: arched, cupped
 * blades and round float pods. Beyond it, the plain shape. 0 draws every kelp plain.
 */
export const waterKelpDetail = defineParam({
  id: 'water.kelpDetail', label: 'Kelp drawn in full detail within, metres', group: 'Water', scope: 'client', default: 36, min: 0, max: 120, step: 2,
})
/**
 * Metres over which a kelp plant changes form, beyond water.kelpDetail. 0, the default,
 * changes form at once: at that distance the plant fills out in one frame, which in murky
 * water is a small thing to see. Above 0, across those metres the plant is drawn in both
 * forms, each through a share of a fine screen pattern, so it fills out gradually; the price
 * is that a plant mid-change looks stippled, like a screen door, most of all on a phone, and
 * is drawn twice while it lasts. Whether the pattern shimmers under the night's temporal
 * upscaling has not been watched. Here so it can be tried live.
 */
export const waterKelpFade = defineParam({
  id: 'water.kelpFade', label: 'Kelp changes form over, metres (0 at once; more is gradual but stippled)', group: 'Water', scope: 'client', default: 0, min: 0, max: 20, step: 1,
})

/**
 * Metres, inside water.kelpDetail, over which a kelp plant grows from its plain form into its
 * full one as the camera comes closer (#229). 0, the default, is the change at once described
 * above. Above 0, a plant taking its full form at the detail distance is drawn in exactly the
 * plain form's shape, shading and colour, and over these metres its blades arch and cup out of
 * the flat diamonds, its pods round out of the octahedra and its stipes thicken. It is the
 * full form's own vertices that move, in the vertex stage: no second draw, no transparency,
 * no stipple, and not one triangle more than the change at once draws.
 */
export { waterKelpMorph }

/**
 * With water.kelpMorph on, kelp has levels of detail by graphics level: the share of
 * water.kelpDetail within which a plant takes its full form (0: every plant plain, the cap
 * for a level that cannot afford the full form). Minimal and Low grow no sea life at all.
 */
export const KELP_LOD_REACH: readonly number[] = [0, 0, 0.6, 1, 1.3, 1.6]
/**
 * Metres past the detail distance a plant in its full form keeps it, so a plant at the
 * boundary does not change back and forth as the camera drifts. Across them the full form is
 * drawn wholly in the plain form's shape, so neither change can be seen.
 */
export const KELP_LOD_HOLD = 3

/** The detail distance and morph band in force: today's single distance while water.kelpMorph is 0. */
export function kelpLod(level: number = qualityLevel.value): { reach: number; band: number; hold: number } {
  const on = waterKelpMorph.value > 0
  const share = on ? KELP_LOD_REACH[levelNumber(level)] : 1
  const reach = Math.max(0, waterKelpDetail.value) * share
  return { reach, band: on ? Math.min(reach, waterKelpMorph.value) : 0, hold: on && reach > 0 ? KELP_LOD_HOLD : 0 }
}

const PATCHES = 12
const MAX_COBBLES = 1800
const MAX_SEAGRASS = 4200
const MAX_KELP = 2200
const MAX_SEAWEED = 2400
const MAX_LANTERNS = 1600
const MAX_SHOALS = 22
const MAX_FISH_PER_SHOAL = 18

/** Top of the tallest kelp crown pod as a multiple of plant `height` (see buildKelpBase). */
export const KELP_CROWN_TOP = 1.036

export interface SeabedCobbleItem {
  x: number
  y: number
  z: number
  yaw: number
  scaleXZ: number
  scaleY: number
  shade: number
  /** The level of the lake it lies in, where that is not the sea. */
  surface?: number
}

export interface SeabedGrassItem {
  x: number
  y: number
  z: number
  yaw: number
  phase: number
  scale: number
  r: number
  g: number
  b: number
  /** The level of the lake it grows in, where that is not the sea. */
  surface?: number
}

export interface SeabedKelpItem {
  x: number
  y: number
  z: number
  yaw: number
  phase: number
  height: number
  girth: number
  r: number
  g: number
  b: number
  glowR: number
  glowG: number
  glowB: number
}

export interface SeabedSeaweedItem {
  x: number
  y: number
  z: number
  yaw: number
  phase: number
  height: number
  scaleXZ: number
  r: number
  g: number
  b: number
  glowR: number
  glowG: number
  glowB: number
}

export interface SeabedFishItem {
  /** A named reef species only in the Tropic sea. */
  species?: number
  beat?: number
  cx: number
  cy: number
  cz: number
  radius: number
  speed: number
  phase: number
  bobAmp: number
  scale: number
  r: number
  g: number
  b: number
}

export interface SeabedLifeLayout {
  vents: ThermalVent[]
  cobbles: SeabedCobbleItem[]
  grass: SeabedGrassItem[]
  fish: SeabedFishItem[]
  kelp: SeabedKelpItem[]
  seaweed: SeabedSeaweedItem[]
  lanterns: SeabedSeaweedItem[]
}

const unit = (bits: number): number => (bits >>> 0) / 4294967296

function kelpPalette(look: number, t: number, accentPick: number): {
  r: number; g: number; b: number; glowR: number; glowG: number; glowB: number
} {
  if (look === 3) {
    // Archipelago: emerald and turquoise ribbons with aqua or coral-gold bladders.
    const warmBulb = accentPick > 0.72
    return {
      r: 0.14 + 0.16 * t,
      g: 0.62 + 0.24 * t,
      b: 0.54 + 0.20 * (1 - t),
      glowR: warmBulb ? 1.0 : 0.24,
      glowG: warmBulb ? 0.72 : 1.0,
      glowB: warmBulb ? 0.28 : 0.88,
    }
  }
  if (look === 8) {
    // Mire: alien plum-violet and chartreuse stalks with electric lime-mint bladders.
    return {
      r: 0.36 + 0.18 * t,
      g: 0.34 + 0.26 * (1 - t),
      b: 0.48 + 0.22 * t,
      glowR: accentPick > 0.65 ? 0.82 : 0.45,
      glowG: 1.0,
      glowB: accentPick > 0.65 ? 0.28 : 0.48,
    }
  }
  if (look === 6 || look === 1) {
    // Badlands and Desert: copper-crimson and ochre kelp with amber or sea-cyan bulbs.
    const cyanBulb = accentPick > 0.68
    return {
      r: 0.64 + 0.24 * t,
      g: 0.30 + 0.20 * (1 - t),
      b: 0.16 + 0.14 * t,
      glowR: cyanBulb ? 0.26 : 1.0,
      glowG: cyanBulb ? 0.94 : 0.66,
      glowB: cyanBulb ? 0.86 : 0.22,
    }
  }
  if (look === 2) {
    // Alpine cold seas: deep jade-spruce ribbons with glacial cyan glow.
    return {
      r: 0.16 + 0.12 * t,
      g: 0.50 + 0.20 * t,
      b: 0.36 + 0.14 * (1 - t),
      glowR: accentPick > 0.7 ? 0.52 : 0.36,
      glowG: 0.96,
      glowB: 1.0,
    }
  }
  if (look === 4) {
    // Ice Moon open water: frost-silver jade ribbons with diamond-cyan bladders.
    return {
      r: 0.26 + 0.14 * t,
      g: 0.62 + 0.22 * t,
      b: 0.68 + 0.20 * (1 - t),
      glowR: 0.56,
      glowG: 0.98,
      glowB: 1.0,
    }
  }
  if (look === 0 || look === 5 || look === 7) {
    // Obsidian / Volcanic / Moon water: dark indigo ribbons with magenta or electric-cyan bladders.
    const mag = accentPick > 0.55
    return {
      r: 0.28 + 0.18 * t,
      g: 0.24 + 0.18 * (1 - t),
      b: 0.48 + 0.24 * t,
      glowR: mag ? 1.0 : 0.34,
      glowG: mag ? 0.38 : 0.96,
      glowB: mag ? 0.88 : 1.0,
    }
  }
  return {
    r: 0.18 + 0.14 * t,
    g: 0.56 + 0.22 * t,
    b: 0.48 + 0.20 * (1 - t),
    glowR: 0.3,
    glowG: 0.95,
    glowB: 0.92,
  }
}

function seaweedPalette(look: number, t: number, huePick: number): {
  r: number; g: number; b: number; glowR: number; glowG: number; glowB: number
} {
  if (look === 3) {
    // Vivid reef bed: magenta fans, violet ribbons, saffron curls.
    if (huePick < 0.36) return { r: 0.86, g: 0.32 + 0.16 * t, b: 0.64, glowR: 1.0, glowG: 0.54, glowB: 0.82 }
    if (huePick < 0.70) return { r: 0.38, g: 0.82, b: 0.76 + 0.16 * t, glowR: 0.35, glowG: 1.0, glowB: 0.92 }
    return { r: 0.92, g: 0.68 + 0.14 * t, b: 0.28, glowR: 1.0, glowG: 0.86, glowB: 0.35 }
  }
  if (look === 8) {
    // Bioluminescent swamp growth.
    if (huePick < 0.5) return { r: 0.56, g: 0.32, b: 0.78 + 0.14 * t, glowR: 0.76, glowG: 0.52, glowB: 1.0 }
    return { r: 0.34, g: 0.78 + 0.14 * t, b: 0.42, glowR: 0.52, glowG: 1.0, glowB: 0.55 }
  }
  if (look === 2 || look === 4) {
    // Cold glacial ribbons & sapphire-mint lace fans.
    if (huePick < 0.5) return { r: 0.26, g: 0.66 + 0.18 * t, b: 0.86, glowR: 0.48, glowG: 0.94, glowB: 1.0 }
    return { r: 0.34, g: 0.84, b: 0.72 + 0.18 * t, glowR: 0.44, glowG: 1.0, glowB: 0.88 }
  }
  if (look === 6 || look === 1) {
    if (huePick < 0.5) return { r: 0.88, g: 0.38 + 0.14 * t, b: 0.34, glowR: 1.0, glowG: 0.56, glowB: 0.3 }
    return { r: 0.28, g: 0.74, b: 0.66 + 0.14 * t, glowR: 0.36, glowG: 1.0, glowB: 0.88 }
  }
  if (look === 0 || look === 5 || look === 7) {
    if (huePick < 0.5) return { r: 0.78, g: 0.28, b: 0.76 + 0.16 * t, glowR: 1.0, glowG: 0.42, glowB: 0.92 }
    return { r: 0.24, g: 0.68 + 0.16 * t, b: 0.88, glowR: 0.34, glowG: 0.96, glowB: 1.0 }
  }
  return {
    r: 0.30 + 0.22 * huePick,
    g: 0.68 + 0.20 * t,
    b: 0.58 + 0.24 * (1 - huePick),
    glowR: 0.34 + 0.3 * huePick,
    glowG: 0.95,
    glowB: 0.9,
  }
}

/** The seagrass shape's own colour at a blade's root and at its tip (buildSeagrassBase). */
export const SEAGRASS_ROOT_COLOUR: readonly [number, number, number] = [0.09, 0.26, 0.14]
export const SEAGRASS_TIP_COLOUR: readonly [number, number, number] = [0.28, 0.68, 0.44]

/**
 * The tint of a freshwater pondweed clump (#762, #1237): olive green, shaded with depth the way the
 * lake bed beside it is (lakeShade.ts), read at the middle of the clump. It multiplies the seagrass
 * shape's own colours, dark at the root and lighter to the tip, so the blades keep the reflectance of
 * a real submerged leaf: about a tenth of green light at the tip, a few hundredths of red and blue.
 *
 * Until #1237 it was three times this with no shade for depth. Two metres down in an older Alpine lake
 * the clumps stood out flat bright green against a bed that had darkened, as if no water lay over them.
 * `brightRoll` and `tintShift` are the clump's own rolls, 0 to 1; `height` is its height in metres.
 */
export function pondweedTint(brightRoll: number, tintShift: number, depth: number, height: number): { r: number; g: number; b: number } {
  const bright = 0.15 + 0.06 * brightRoll
  const [sr, sg, sb] = lakeDeepShade(Math.max(0, depth - 0.5 * height))
  return {
    r: bright * (0.48 + 0.20 * tintShift) * sr,
    g: bright * (0.86 + 0.18 * tintShift) * sg,
    b: bright * (0.30 + 0.14 * (1 - tintShift)) * sb,
  }
}

function lanternPalette(look: number, t: number, huePick: number): {
  r: number; g: number; b: number; glowR: number; glowG: number; glowB: number
} {
  if (look === 8) {
    if (huePick < 0.5) return { r: 0.44, g: 0.86, b: 0.56 + 0.18 * t, glowR: 0.58, glowG: 1.0, glowB: 0.46 }
    return { r: 0.72, g: 0.42, b: 0.94 + 0.06 * t, glowR: 0.88, glowG: 0.54, glowB: 1.0 }
  }
  if (look === 3) {
    if (huePick < 0.45) return { r: 0.34, g: 0.92, b: 0.88 + 0.12 * t, glowR: 0.36, glowG: 1.0, glowB: 0.96 }
    if (huePick < 0.78) return { r: 0.96, g: 0.48 + 0.18 * t, b: 0.76, glowR: 1.0, glowG: 0.64, glowB: 0.88 }
    return { r: 0.96, g: 0.82 + 0.12 * t, b: 0.42, glowR: 1.0, glowG: 0.9, glowB: 0.45 }
  }
  if (look === 2 || look === 4) {
    return { r: 0.42, g: 0.86 + 0.1 * t, b: 1.0, glowR: 0.56, glowG: 0.96, glowB: 1.0 }
  }
  if (look === 6 || look === 1) {
    if (huePick < 0.6) return { r: 0.94, g: 0.64 + 0.16 * t, b: 0.28, glowR: 1.0, glowG: 0.82, glowB: 0.38 }
    return { r: 0.36, g: 0.88, b: 0.82 + 0.12 * t, glowR: 0.44, glowG: 1.0, glowB: 0.94 }
  }
  return { r: 0.78, g: 0.36 + 0.2 * t, b: 0.94, glowR: 0.96, glowG: 0.46, glowB: 1.0 }
}

/** The tallest kelp that keeps its crown under the swell's troughs in water this deep, m. */
const kelpRoom = (depth: number): number => Math.min((depth - (1.35 + 0.55 * smoothstepNum(4.0, 6.5, depth))) / KELP_CROWN_TOP, depth - 1.35)

/** The ground each kind of thing on the bed takes, m. */
const BED_ROOM: { [K in Exclude<keyof SeabedLifeLayout, 'fish'>]: (thing: SeabedLifeLayout[K][number]) => number } = {
  cobbles: c => c.scaleXZ, grass: g => g.scale, kelp: k => k.girth * SceneryCatalog.kelp.radius, seaweed: w => w.scaleXZ, lanterns: l => l.scaleXZ, vents: () => 4,
}

/** The list a bed's things were laid in, and what became of each on ground somebody has shaped: null where it is gone. */
const laidAs = new WeakMap<readonly unknown[], { laid: readonly { x: number; z: number }[]; now: readonly unknown[] }>()

/**
 * What grows on the bed as the world was made, as a bed somebody has shaped now carries it (#542).
 * Nothing moves where the bed did not. Elsewhere a thing follows its own ground, no taller than the
 * water over it, and goes where the bed came out of its depth, turned too steep, or rose into a shoal.
 */
function standingLife(now: HeightSampler, sea: number, laid: SeabedLifeLayout): SeabedLifeLayout {
  const made = madeGround(now), n = { x: 0, y: 1, z: 0 }
  const keep = <T extends { x: number; z: number }>(list: T[], room: (item: T) => number, as: (item: T) => T | null): T[] => {
    const each = list.map(item => (builtOn(now.data, item.x, item.z, room(item)) ? null : as(item))), out = each.filter(item => item !== null)
    if (out.length < list.length) laidAs.set(out, { laid: list, now: each })
    return out
  }
  /** Things rooted `least` to `most` metres down on a bed of at least `up`, then fitted to the depth. */
  const rooted = <T extends { x: number; y: number; z: number; surface?: number }>(list: T[], room: (item: T) => number, least: number, most: number, up: number, fit: (item: T, depth: number) => T | null = item => item) =>
    keep(list, room, item => {
      const y = now.heightAt(item.x, item.z), depth = (item.surface ?? sea) - y
      if (y === made.heightAt(item.x, item.z)) return item
      if (depth < least || depth > most || now.normalAt(item.x, item.z, n).y <= up) return null
      return fit({ ...item, y }, depth)
    })
  const shorter = <T extends { height: number }>(most: (depth: number) => number, least: number) => (item: T, depth: number): T | null => {
    const height = Math.min(item.height, most(depth))
    return height < least ? null : { ...item, height }
  }
  const swims = (f: SeabedFishItem): boolean => {
    for (const [x, z] of [[f.cx, f.cz], [f.cx + f.radius, f.cz], [f.cx - f.radius, f.cz], [f.cx, f.cz + f.radius], [f.cx, f.cz - f.radius]] as const) {
      const bed = now.heightAt(x, z)
      if (bed !== made.heightAt(x, z) && bed > f.cy - 0.3) return false
    }
    return true
  }
  return {
    cobbles: rooted(laid.cobbles, BED_ROOM.cobbles, 1.1, 9.5, 0.55),
    grass: rooted(laid.grass, BED_ROOM.grass, 0.82, 16, 0.55),
    seaweed: rooted(laid.seaweed, BED_ROOM.seaweed, 1.2, 24, 0.52, shorter(depth => depth - 0.6, 0.65)),
    kelp: rooted(laid.kelp, BED_ROOM.kelp, 3.2, 34, 0.5, shorter(kelpRoom, 2.1)),
    lanterns: rooted(laid.lanterns, BED_ROOM.lanterns, 1.4, 30, 0.52, shorter(depth => depth - 0.7, 0.85)),
    fish: laid.fish.filter(swims),
    vents: keep(laid.vents, BED_ROOM.vents, vent => {
      if (now.heightAt(vent.x, vent.z) === made.heightAt(vent.x, vent.z)) return vent
      const y = ventBed(now, sea, vent.x, vent.z, vent.height, n)
      return y === null ? null : { ...vent, y }
    }),
  }
}

/** What the whale sharks and the sea's animals plan round. */
export interface SeabedSites {
  readonly kelp: readonly Readonly<SeabedKelpItem>[]
  readonly vents: readonly Readonly<ThermalVent>[]
  /** Tropic only. Footprints of the low growth and loose stones, packed as x, z, radius. */
  readonly patches?: Float32Array
}

// Keep only the three numbers a search for bare sand needs. The reef and
// kelp already have their own lists. The planting grid can go out of scope.
function sandPatches({ grass, cobbles, seaweed, lanterns }: SeabedLifeLayout) {
  const discs = new Float32Array(3 * (grass.length + cobbles.length + seaweed.length + lanterns.length))
  let at = 0
  function add(x: number, z: number, scale: number, entry: { radius: number; clearance: number }) {
    discs[at++] = x
    discs[at++] = z
    discs[at++] = scale * entry.radius + entry.clearance
  }
  for (const p of grass) add(p.x, p.z, p.scale, SceneryCatalog.seagrass)
  for (const p of cobbles) add(p.x, p.z, p.scaleXZ, SceneryCatalog.cobble)
  for (const p of seaweed) add(p.x, p.z, p.scaleXZ, SceneryCatalog.seaweed)
  for (const p of lanterns) add(p.x, p.z, p.scaleXZ, SceneryCatalog.lantern)
  return discs
}
/** The kelp and vents of each living sea laid out so far, by its reef, which is one for a world, a sea level and its settings. */
const seabedSites = new WeakMap<BenthicLayout, SeabedSites>()

/**
 * Where a living sea's kelp and vents stand. The layout behind them walks the whole world, and `SeabedLife` has
 * made it already when it planted this sea, so it is made again only for a sea nobody has planted (#1113).
 * The Tropic planner can also query the finished footprints without planting the whole sea a second time.
 */
export function* worldSeabedSitesSteps(data: TerrainData, sea: number): Generator<SliceStep, SeabedSites> {
  // On shaped ground the lists are the made world's as the bed now carries them, which is quick to ask again (#542).
  if (data.made) {
    const life = yield* buildSeabedLifeLayoutSteps(data, sea, 1, false, true)
    return { kelp: life.kelp, vents: life.vents, patches: Math.round(data.settings.look) === 3 ? sandPatches(life) : undefined }
  }
  const reef = yield* worldReefLayoutSteps(data, sea)
  const cached = seabedSites.get(reef)
  if (cached) return cached
  const layout = yield* buildSeabedLifeLayoutSteps(data, sea, 1, false, true)
  // The cold path must return the same sand footprints as a planted sea.
  return seabedSites.get(reef) ?? layout
}

export function worldSeabedSites(data: TerrainData, sea: number): SeabedSites {
  return drain(worldSeabedSitesSteps(data, sea))
}

/**
 * Deterministic layout for shallow cobbles (`depth` 1.1..9.5 m), seagrass meadows
 * (`depth` 0.8..16 m), towering alien kelp forests (`depth` 3.2..34 m), exotic seaweeds
 * (`depth` 1.2..24 m), and submerged fish shoals (`depth >= 2.4 m`).
 * Empty on dry, lava, or frozen seas.
 */
export function buildSeabedLifeLayout(
  data: TerrainData,
  sea: number,
  seaKind: number,
  frozen: boolean,
  ventsOn = false,
): SeabedLifeLayout {
  return drain(buildSeabedLifeLayoutSteps(data, sea, seaKind, frozen, ventsOn))
}

/** The layout of the world as it was made, which every stroke in it starts from: laid once, and kept. */
const laidLifeSteps = (now: HeightSampler, made: TerrainData, sea: number, seaKind: number, frozen: boolean, ventsOn: boolean) =>
  laidOnceSteps(now, `seabed ${sea} ${seaKind} ${frozen} ${ventsOn}`, () => buildSeabedLifeLayoutSteps(made, sea, seaKind, frozen, ventsOn))

/** `buildSeabedLifeLayout`, a few rows of the sea at a time. */
export function* buildSeabedLifeLayoutSteps(
  data: TerrainData, sea: number, seaKind: number, frozen: boolean, ventsOn = false,
): Generator<SliceStep, SeabedLifeLayout> {
  const made = data.made
  if (made) {
    const now = new HeightSampler(data)
    return standingLife(now, sea, yield* laidLifeSteps(now, made, sea, seaKind, frozen, ventsOn))
  }
  const cobbles: SeabedCobbleItem[] = []
  const grass: SeabedGrassItem[] = []
  const fish: SeabedFishItem[] = []
  const kelp: SeabedKelpItem[] = []
  const seaweed: SeabedSeaweedItem[] = []
  const lanterns: SeabedSeaweedItem[] = []
  const ctx = resolveBiomeContext({ settings: data.settings, layout: data.layout, sea, seaKind, seaFrozen: frozen })
  const allowMarineFlora = isFeaturePermitted(ctx, 'flora:seabed-marine-flora')
  const allowMarineShoals = isFeaturePermitted(ctx, 'fauna:marine-shoals')
  const allowColdShoals = isFeaturePermitted(ctx, 'fauna:cold-water-shoals')
  const allowFreshFlora = isFeaturePermitted(ctx, 'flora:seabed-freshwater-flora')
  const allowFreshShoals = isFeaturePermitted(ctx, 'fauna:freshwater-shoals')
  const allowVents = ventsOn && isFeaturePermitted(ctx, 'geology:thermal-vents')
  if (
    (!allowMarineFlora && !allowMarineShoals && !allowColdShoals && !allowFreshFlora && !allowFreshShoals && !allowVents) ||
    data.settings.dry > 0 || hasMarsOceans(data.settings) || seaKind !== 1 || frozen || !Number.isFinite(sea)
  ) {
    return { cobbles, grass, fish, kelp, seaweed, lanterns, vents: [] }
  }

  const s = new HeightSampler(data)
  const wrecks = buildSunkenLayout(data, sea)
  const occupancy = structuralOccupancy(data, wrecks)
  const reefLayout = yield* worldReefLayoutSteps(data, sea, frozen), reef = reefLayout.instances
  for (let i = 0; i < reef.length; i += BENTHIC_STRIDE) {
    const entry = reefCatalog[reef[i + 5]]
    occupancy.register({ x: reef[i], z: reef[i + 2], radius: entry.radius * reef[i + 6], clearance: entry.clearance, category: 'reef' })
  }
  const mon = data.monument
  const n = { x: 0, y: 0, z: 0 }
  const half = data.size / 2
  const spacing = Math.max(11, data.size / 170)
  const cells = Math.floor(data.size / spacing)
  const seed = subSeed(data.seed, 91)
  const meadowSeed = subSeed(data.seed, 92)
  const kelpSeed = subSeed(data.seed, 94)
  const weedSeed = subSeed(data.seed, 95)
  const lanternSeed = subSeed(data.seed, 97)
  const look = Math.round(data.settings.look)
  const freshWater = isFreshwaterWorld(data)
  const freshMultiLake = freshWater && alpineRevision(data.settings) >= 2 && isLandlocked(data.settings)
  const tropical = look === 3
  const iceLook = look === 4

  const clearOfStructures = (x: number, z: number, extra: number): boolean => {
    if (mon) {
      const dx = wrapDelta(x, mon.x, data.size)
      const dz = wrapDelta(z, mon.z, data.size)
      const r = mon.radius + 4 + extra
      if (dx * dx + dz * dz < r * r) return false
    }
    for (const w of wrecks) {
      const dx = wrapDelta(x, w.x, data.size)
      const dz = wrapDelta(z, w.z, data.size)
      const r = w.radius + 2 + extra
      if (dx * dx + dz * dz < r * r) return false
    }
    return true
  }

  const grassLookScale = 0.72 * (iceLook ? 0.35 : 1)
  const weedLookScale = 0.56 * (iceLook ? 0.4 : look === 8 ? 1.35 : look === 2 ? 1.15 : 1)
  const kelpLookScale = 0.78 * (iceLook ? 0.35 : 1)
  const lanLookScale = 0.44 * (look === 3 ? 1.25 : look === 8 ? 1.6 : look === 2 ? 1.15 : iceLook ? 0.3 : 0.95)
  if (!freshMultiLake && (freshWater ? allowFreshFlora : allowMarineFlora)) for (let cz = 0; cz < cells; cz++) {
    if (cz % 8 === 0) yield
    for (let cx = 0; cx < cells; cx++) {
      const x = -half + (cx + 0.12 + 0.76 * unit(hash2(cx, cz, seed))) * spacing
      const z = -half + (cz + 0.12 + 0.76 * unit(hash2(cx, cz, seed + 13))) * spacing
      const y = s.heightAt(x, z)
      const depth = sea - y
      if (depth < 0.8 || depth > 34) continue
      if (isInlandWaterAt(data, x, z, sea)) continue
      if (nearCavern(data, x, z, 10)) continue
      const ny = s.normalAt(x, z, n).y
      const slopeDiff = 1 - ny
      if (slopeDiff >= 0.5) continue
      if (!clearOfStructures(x, z, 0)) continue

      // Shallow seagrass and cobbles (up to 16 m depth, gentler slope < 0.45)
      if (depth <= 16 && slopeDiff < 0.45) {
        const wantGrass = grass.length < MAX_SEAGRASS
        const wantCobble = cobbles.length < MAX_COBBLES && depth >= 1.1 && depth <= 9.5
        if (wantGrass || wantCobble) {
          const grassRoll = wantGrass ? unit(hash2(cx, cz, seed + 29)) : 1
          const cobbleRoll = wantCobble ? unit(hash2(cx, cz, seed + 47)) : 1
          const grassDepthMax = wantGrass ? grassLookScale * smoothstepNum(0.8, 2.0, depth) * (1 - 0.55 * smoothstepNum(10, 16, depth)) : 0
          const cobbleDepth = wantCobble ? smoothstepNum(9.5, 4.5, depth) : 0
          const canGrass = grassRoll < grassDepthMax
          const canCobble = cobbleRoll < 0.48 * cobbleDepth
          if (canGrass || canCobble) {
            const patch = fbm(x * 0.015, z * 0.015, meadowSeed, 2)
            if (canGrass && grassRoll < smoothstepNum(-0.18, 0.25, patch) * grassDepthMax) {
              const tintShift = unit(hash2(cx, cz, seed + 61))
              const brightRoll = unit(hash2(cx, cz, seed + 73))
              const baseBright = 0.78 + 0.36 * brightRoll
              const scale = 0.85 + 0.95 * unit(hash2(cx, cz, seed + 101))
              grass.push({
                x,
                y,
                z,
                yaw: unit(hash2(cx, cz, seed + 83)) * Math.PI * 2,
                phase: unit(hash2(cx, cz, seed + 97)) * Math.PI * 2,
                scale,
                // A revision 0 Alpine lake is the world's sea: its grass is the lake's pondweed (#1237).
                ...(freshWater ? pondweedTint(brightRoll, tintShift, depth, scale) : {
                  r: baseBright * (tropical ? 0.85 + 0.2 * tintShift : 0.75 + 0.15 * tintShift),
                  g: baseBright * (0.95 + 0.2 * tintShift),
                  b: baseBright * (tropical ? 0.85 + 0.25 * (1 - tintShift) : 0.8 + 0.18 * (1 - tintShift)),
                }),
              })
            }

            if (canCobble && cobbleRoll < (0.14 + 0.34 * smoothstepNum(0.0, 0.35, -patch)) * cobbleDepth) {
              cobbles.push({
                x,
                y,
                z,
                yaw: unit(hash2(cx, cz, seed + 113)) * Math.PI * 2,
                scaleXZ: 0.65 + 0.9 * unit(hash2(cx, cz, seed + 127)),
                scaleY: 0.5 + 0.55 * unit(hash2(cx, cz, seed + 139)),
                // #762: in the glacial lake the sea's pale cobbles read as white blobs a few metres
                // under clear water. Wet granite there is darker, close to the bed's own stones.
                shade: (freshWater ? 0.42 : 1) * (0.74 + 0.36 * unit(hash2(cx, cz, seed + 151))),
              })
            }
          }
        }
      }

      // The basin keeps low grass and cobbles. The remaining anchored species are marine.
      if (freshWater) continue

      // Exotic alien seaweeds (spiraling whips and scalloped lace fans, depth 1.2..24 m)
      if (seaweed.length < MAX_SEAWEED && depth >= 1.2 && depth <= 24 && slopeDiff < 0.48) {
        const weedRoll = unit(hash2(cx, cz, seed + 163))
        const weedMax = weedLookScale * smoothstepNum(1.2, 2.6, depth) * (1 - 0.5 * smoothstepNum(16, 24, depth))
        if (weedRoll < weedMax) {
          const weedGrove = fbm(x * 0.013, z * 0.013, weedSeed, 2)
          // Mire and Alpine shelves, once carpeted with mushrooms (#186), grow more weed instead.
          if (weedRoll < smoothstepNum(-0.22, 0.28, weedGrove) * weedMax) {
            const height = Math.min(depth - 0.6, 1.15 + 2.45 * unit(hash2(cx, cz, seed + 179)))
            if (height >= 0.65) {
              const pal = seaweedPalette(look, unit(hash2(cx, cz, seed + 191)), unit(hash2(cx, cz, seed + 197)))
              seaweed.push({
                x,
                y,
                z,
                yaw: unit(hash2(cx, cz, seed + 211)) * Math.PI * 2,
                phase: unit(hash2(cx, cz, seed + 223)) * Math.PI * 2,
                height,
                scaleXZ: 0.8 + 0.85 * unit(hash2(cx, cz, seed + 229)),
                ...pal,
              })
            }
          }
        }
      }

      // Towering alien kelp forests (ribbon stipes with glowing bladders, depth 3.2..34 m)
      if (kelp.length < MAX_KELP && depth >= 3.2 && depth <= 34) {
        const kelpRoll = unit(hash2(cx, cz, seed + 241))
        const kelpMax = kelpLookScale * smoothstepNum(3.2, 6.0, depth) * (1 - 0.4 * smoothstepNum(24, 34, depth))
        if (kelpRoll < kelpMax) {
          const grove = fbm(x * 0.0085, z * 0.0085, kelpSeed, 2)
          if (kelpRoll < smoothstepNum(-0.24, 0.16, grove) * kelpMax) {
            const kx = wrapCoord(x + (unit(hash2(cx, cz, seed + 251)) - 0.5) * spacing * 0.45, data.size)
            const kz = wrapCoord(z + (unit(hash2(cx, cz, seed + 257)) - 0.5) * spacing * 0.45, data.size)
            const ky = s.heightAt(kx, kz)
            const kDepth = sea - ky
            if (kDepth >= 3.2 && kDepth <= 34 && !nearCavern(data, kx, kz, 10) && clearOfStructures(kx, kz, 1)) {
              const groveWeight = smoothstepNum(-0.18, 0.32, grove)
              const rawH = 4.2 + 12.6 * (0.35 + 0.65 * groveWeight) * unit(hash2(cx, cz, seed + 269))
              // Keep open-water kelp crown pods (KELP_CROWN_TOP * height) cleanly below default 2.4 m
              // swell troughs (~1.2 m below mean sea) so upper orbs stay submerged and refracted, while
              // preserving shallow shoaled coastal kelp (height >= 2.1, y + height <= sea - 1.3; #700).
              const height = Math.min(kelpRoom(kDepth), rawH)
              const girth = 0.78 + 0.78 * unit(hash2(cx, cz, seed + 313))
              if (height >= 2.1 && clearOfStructures(kx, kz, girth) && !occupancy.overlaps(kx, kz, girth * SceneryCatalog.kelp.radius, SceneryCatalog.kelp.clearance)) {
                const pal = kelpPalette(look, unit(hash2(cx, cz, seed + 277)), unit(hash2(cx, cz, seed + 283)))
                occupancy.register({ x: kx, z: kz, radius: girth * SceneryCatalog.kelp.radius, clearance: SceneryCatalog.kelp.clearance, category: 'kelp' })
                kelp.push({
                  x: kx,
                  y: ky,
                  z: kz,
                  yaw: unit(hash2(cx, cz, seed + 293)) * Math.PI * 2,
                  phase: unit(hash2(cx, cz, seed + 307)) * Math.PI * 2,
                  height,
                  girth,
                  ...pal,
                })
              }
            }
          }
        }
      }

      // Luminous sea-pen & pearl-lantern plumes (depth 1.4..30 m)
      if (lanterns.length < MAX_LANTERNS && depth >= 1.4 && depth <= 30 && slopeDiff < 0.48) {
        const lanRoll = unit(hash2(cx, cz, seed + 367))
        const lanMax = lanLookScale * smoothstepNum(1.4, 3.2, depth) * (1 - 0.4 * smoothstepNum(20, 30, depth))
        if (lanRoll < (lanMax < 0.9 ? lanMax : 0.9)) {
          const lanPatch = fbm(x * 0.012 + 19, z * 0.012 - 11, lanternSeed, 2)
          const lanChance = Math.min(0.9, smoothstepNum(-0.2, 0.28, lanPatch) * lanMax)
          if (lanRoll < lanChance) {
            const height = Math.min(depth - 0.7, 0.95 + 3.25 * unit(hash2(cx, cz, seed + 373)))
            if (height >= 0.85) {
              const pal = lanternPalette(look, unit(hash2(cx, cz, seed + 397)), unit(hash2(cx, cz, seed + 401)))
              lanterns.push({
                x,
                y,
                z,
                yaw: unit(hash2(cx, cz, seed + 379)) * Math.PI * 2,
                phase: unit(hash2(cx, cz, seed + 383)) * Math.PI * 2,
                height,
                scaleXZ: 0.82 + 0.85 * unit(hash2(cx, cz, seed + 389)),
                ...pal,
              })
            }
          }
        }
      }
    }
  }

  // Freshwater lake pondweed / elodea ribbons (#762): dense lush green clusters along shallow-to-mid
  // cobble benches inside freshwater lakes, sharing the single seabed-grass draw.
  const freshLakeRev1 = freshWater && alpineRevision(data.settings) >= 1 && !freshMultiLake
  const multiLakes: Array<{ x: number; z: number; radius: number; waterY: number; primary: boolean }> = []
  if (freshMultiLake) {
    for (const lk of data.inlandLakes ?? []) {
      multiLakes.push({ x: lk.x, z: lk.z, radius: lk.radius, waterY: lk.surface, primary: lk.primary })
    }
    multiLakes.sort((a, b) => (a.primary === b.primary ? b.radius - a.radius : a.primary ? -1 : 1))
    for (const wb of waterBodiesOf(data, sea, seaKind)) {
      if (wb.salinity >= 0.1 || (wb.kind !== 'lake' && wb.kind !== 'tarn' && wb.kind !== 'pond')) continue
      if (!wb.center || !wb.radius || wb.radius < 20) continue
      const wx = wb.center.x, wz = wb.center.z, wr = wb.radius
      const dup = multiLakes.some(m => {
        const dx = wrapDelta(m.x, wx, data.size), dz = wrapDelta(m.z, wz, data.size)
        return dx * dx + dz * dz < 36 * 36
      })
      if (!dup) multiLakes.push({ x: wx, z: wz, radius: wr, waterY: wb.elevation, primary: false })
    }
    const pondSeed = subSeed(data.seed, 981)
    let totalPond = 0
    let totalCobbles = 0
    // A lake or tarn at or above the ice line is drawn as ice with snow drifted over it: no weed under it (#834).
    const iceLine = Math.fround(alpineIceLine(data))
    if (allowFreshFlora) for (let li = 0; li < multiLakes.length && totalPond < 1650; li++) {
      const lk = multiLakes[li]
      const waterY = lk.waterY
      const pondStep = lk.primary ? 3.5 : 4.3
      const perLakeGrassCap = lk.primary ? 520 : lk.radius >= 55 ? 320 : 140
      const perLakeCobbleCap = lk.primary ? 160 : lk.radius >= 55 ? 95 : 45
      const span = Math.min(half - 4, lk.radius + 20)
      const minX = lk.x - span, maxX = lk.x + span
      const minZ = lk.z - span, maxZ = lk.z + span
      const nxCells = Math.max(1, Math.floor((maxX - minX) / pondStep))
      const nzCells = Math.max(1, Math.floor((maxZ - minZ) / pondStep))
      const lkSeed = subSeed(pondSeed, li * 73 + 5)
      let addedPond = 0
      let addedCobbles = 0
      const maxRSq = (lk.radius + 18) * (lk.radius + 18)
      for (let pz = 0; pz < nzCells && addedPond < perLakeGrassCap && grass.length < MAX_SEAGRASS; pz++) {
        if (pz % 8 === 0) yield
        for (let px = 0; px < nxCells && addedPond < perLakeGrassCap && grass.length < MAX_SEAGRASS; px++) {
          const rx = unit(hash2(px, pz, lkSeed))
          const rz = unit(hash2(px, pz, lkSeed + 13))
          const x = wrapCoord(minX + (px + 0.12 + 0.76 * rx) * pondStep, data.size)
          const z = wrapCoord(minZ + (pz + 0.12 + 0.76 * rz) * pondStep, data.size)
          const dxL = wrapDelta(x, lk.x, data.size), dzL = wrapDelta(z, lk.z, data.size)
          if (dxL * dxL + dzL * dzL > maxRSq) continue
          const y = s.heightAt(x, z)
          const depth = waterY - y
          if (depth < 0.82 || depth > 11.5) continue
          // Weed grows only under the lake itself (#834). Ground below the lake's level but outside its
          // water is dry: an outlet's channel dropping away from the rim, or a hollow behind the bank,
          // where the clumps stood in the open (in snow, beside the frozen tarn of Alpine 894493).
          const underLake = dxL * dxL + dzL * dzL <= lk.radius * lk.radius && Math.fround(waterY) < iceLine
          if (nearCavern(data, x, z, 10)) continue
          const ny = s.normalAt(x, z, n).y
          if (1 - ny >= 0.44) continue
          if (!clearOfStructures(x, z, 0)) continue
          const clump = fbm(x * 0.038, z * 0.038, meadowSeed + 7, 2)
          const roll = unit(hash2(px, pz, lkSeed + 29))
          const depthWeight = smoothstepNum(0.82, 1.6, depth) * (1 - 0.55 * smoothstepNum(6.5, 11.5, depth))
          const chance = 0.86 * depthWeight * smoothstepNum(-0.30, 0.18, clump)
          if (roll < chance && totalPond < 1650) {
            if (!underLake) continue
            const tintShift = unit(hash2(px, pz, lkSeed + 41))
            const brightRoll = unit(hash2(px, pz, lkSeed + 53))
            const rawScale = 1.05 + 1.25 * unit(hash2(px, pz, lkSeed + 89))
            const safeScale = Math.min(rawScale, Math.max(0.42, (depth - 0.35) * 0.72))
            grass.push({
              x, y, z,
              yaw: unit(hash2(px, pz, lkSeed + 67)) * Math.PI * 2,
              phase: unit(hash2(px, pz, lkSeed + 79)) * Math.PI * 2,
              scale: safeScale,
              ...pondweedTint(brightRoll, tintShift, depth, safeScale),
              surface: waterY,
            })
            addedPond++
            totalPond++
          } else if (
            addedCobbles < perLakeCobbleCap && totalCobbles < 650 && cobbles.length < MAX_COBBLES
            && depth >= 1.1 && depth <= 8.5
          ) {
            const cobbleRoll = unit(hash2(px, pz, lkSeed + 109))
            const cobbleDepth = smoothstepNum(8.5, 4.0, depth)
            if (cobbleRoll < (0.14 + 0.30 * smoothstepNum(0.0, 0.35, -clump)) * cobbleDepth) {
              cobbles.push({
                x, y, z,
                yaw: unit(hash2(px, pz, lkSeed + 113)) * Math.PI * 2,
                scaleXZ: 0.65 + 0.9 * unit(hash2(px, pz, lkSeed + 127)),
                scaleY: 0.5 + 0.55 * unit(hash2(px, pz, lkSeed + 139)),
                shade: 0.42 * (0.74 + 0.36 * unit(hash2(px, pz, lkSeed + 151))),
                surface: waterY,
              })
              addedCobbles++
              totalCobbles++
            }
          }
        }
      }
    }
  } else if (freshLakeRev1 && allowFreshFlora) {
    const frame = sierraBasinFrame(data)
    const lk = frame.lake
    const pondSeed = subSeed(data.seed, 981)
    const pondStep = 3.2
    const maxFreshGrass = 1500
    const span = Math.min(half - 4, lk.radius + 24)
    const minX = lk.centre.x - span, maxX = lk.centre.x + span
    const minZ = lk.centre.z - span, maxZ = lk.centre.z + span
    const nxCells = Math.max(1, Math.floor((maxX - minX) / pondStep))
    const nzCells = Math.max(1, Math.floor((maxZ - minZ) / pondStep))
    let addedPond = 0
    for (let pz = 0; pz < nzCells && addedPond < maxFreshGrass && grass.length < MAX_SEAGRASS; pz++) {
      if (pz % 8 === 0) yield
      for (let px = 0; px < nxCells && addedPond < maxFreshGrass && grass.length < MAX_SEAGRASS; px++) {
        const rx = unit(hash2(px, pz, pondSeed))
        const rz = unit(hash2(px, pz, pondSeed + 13))
        const x = wrapCoord(minX + (px + 0.12 + 0.76 * rx) * pondStep, data.size)
        const z = wrapCoord(minZ + (pz + 0.12 + 0.76 * rz) * pondStep, data.size)
        const y = s.heightAt(x, z)
        const depth = sea - y
        if (depth < 0.82 || depth > 11.5) continue
        if (isInlandWaterAt(data, x, z, sea)) continue
        if (nearCavern(data, x, z, 10)) continue
        const ny = s.normalAt(x, z, n).y
        if (1 - ny >= 0.44) continue
        if (!clearOfStructures(x, z, 0)) continue
        const clump = fbm(x * 0.038, z * 0.038, meadowSeed + 7, 2)
        const roll = unit(hash2(px, pz, pondSeed + 29))
        const depthWeight = smoothstepNum(0.82, 1.6, depth) * (1 - 0.55 * smoothstepNum(6.5, 11.5, depth))
        const chance = 0.86 * depthWeight * smoothstepNum(-0.30, 0.18, clump)
        if (roll >= chance) continue
        const tintShift = unit(hash2(px, pz, pondSeed + 41))
        const brightRoll = unit(hash2(px, pz, pondSeed + 53))
        const scale = 1.05 + 1.25 * unit(hash2(px, pz, pondSeed + 89))
        grass.push({
          x,
          y,
          z,
          yaw: unit(hash2(px, pz, pondSeed + 67)) * Math.PI * 2,
          phase: unit(hash2(px, pz, pondSeed + 79)) * Math.PI * 2,
          scale,
          ...pondweedTint(brightRoll, tintShift, depth, scale),
        })
        addedPond++
      }
    }
  }

  // Fish shoals: freshwater lakes populate 3 distinct depth bands (shallow minnows, mid-water
  // rainbow/brook trout & golden char, deep lake trout); marine worlds keep their ocean shoals.
  yield
  const shoalSeed = subSeed(data.seed, 93)
  if (freshMultiLake && allowFreshShoals) {
    type FreshBand = 0 | 1 | 2
    const fShoals: { x: number; y: number; z: number; depth: number; r: number; band: FreshBand; species: number; waterY: number; lidClear: number }[] = []
    let totalShoals = 0
    const MAX_MULTI_SHOALS = 48
    const iceLine = Math.fround(alpineIceLine(data))
    // Fish beneath a frozen lake lid require real liquid volume and clearance below the ice (#1296 P1).
    const ICE_LID_CLEARANCE = 1.5
    for (let li = 0; li < multiLakes.length && totalShoals < MAX_MULTI_SHOALS; li++) {
      const lk = multiLakes[li]
      const waterY = lk.waterY
      const frozenLid = Math.fround(waterY) >= iceLine
      const lidClear = frozenLid ? ICE_LID_CLEARANCE : 0
      const lkShoalSeed = subSeed(shoalSeed, li * 89 + 7)
      const isLarge = lk.radius >= 55
      const bandSpecs: ReadonlyArray<{
        band: FreshBand
        dMin: number
        dMax: number
        minWater: number
        minDist: number
        cap: number
        tries: number
        salt: number
      }> = [
        { band: 0, dMin: 0.90, dMax: 3.6, minWater: 0.72, minDist: 11.0, cap: lk.primary ? 6 : isLarge ? 4 : 2, tries: 340, salt: 101 },
        { band: 1, dMin: 2.2, dMax: 9.2, minWater: 1.6, minDist: 13.5, cap: lk.primary ? 7 : isLarge ? 5 : 2, tries: 360, salt: 202 },
        { band: 2, dMin: 6.2, dMax: 24.0, minWater: 3.8, minDist: 18.0, cap: lk.primary ? 3 : isLarge ? 3 : 1, tries: 280, salt: 303 },
      ]
      for (const spec of bandSpecs) {
        let placedInBand = 0
        const minDSq = spec.minDist * spec.minDist
        for (let i = 0; i < spec.tries && placedInBand < spec.cap && totalShoals < MAX_MULTI_SHOALS; i++) {
          const r01 = (k: number) => unit(hash2(i, k + spec.salt, lkShoalSeed))
          const ang = r01(0) * Math.PI * 2
          const dist = Math.sqrt(r01(1)) * lk.radius * 0.96
          const x = wrapCoord(lk.x + Math.cos(ang) * dist, data.size)
          const z = wrapCoord(lk.z + Math.sin(ang) * dist, data.size)
          const bedY = s.heightAt(x, z)
          const depth = waterY - bedY
          if (depth < spec.dMin + lidClear || depth > spec.dMax) continue
          if (nearCavern(data, x, z, 10)) continue
          if (!clearOfStructures(x, z, 4)) continue
          const orbitR = spec.band === 0
            ? 1.6 + 1.0 * r01(2)
            : spec.band === 1
              ? 2.0 + 1.5 * r01(2)
              : 3.0 + 2.0 * r01(2)
          let safe = true
          let worstBed = bedY
          for (const [ox, oz] of [[orbitR, 0], [-orbitR, 0], [0, orbitR], [0, -orbitR]] as const) {
            const h = s.heightAt(x + ox, z + oz)
            if (waterY - h < spec.minWater + lidClear) { safe = false; break }
            if (h > worstBed) worstBed = h
          }
          if (!safe) continue
          let spaced = true
          for (const prev of fShoals) {
            const dx = wrapDelta(x, prev.x, data.size)
            const dz = wrapDelta(z, prev.z, data.size)
            if (dx * dx + dz * dz < minDSq) { spaced = false; break }
          }
          if (!spaced) continue
          const effDepth = waterY - worstBed
          const maxCy = waterY - Math.max(0.62, lidClear)
          let cy: number
          if (spec.band === 0) {
            cy = Math.min(waterY - Math.max(0.65, lidClear), worstBed + Math.max(0.28, (effDepth - lidClear) * (0.42 + 0.30 * r01(3))))
          } else if (spec.band === 1) {
            const hover = 0.85 + Math.min(2.6, Math.max(0, effDepth - lidClear - 1.3) * (0.28 + 0.52 * r01(3)))
            cy = Math.min(waterY - Math.max(1.05, lidClear), worstBed + hover)
          } else {
            const hover = 1.4 + Math.min(4.8, Math.max(0, effDepth - lidClear - 3.0) * (0.24 + 0.48 * r01(3)))
            cy = Math.min(waterY - Math.max(2.4, lidClear), worstBed + hover)
          }
          if (cy > maxCy || cy < worstBed + 0.30) continue
          fShoals.push({
            x, y: cy, z, depth: effDepth, r: orbitR, band: spec.band, species: placedInBand % 3, waterY, lidClear,
          })
          placedInBand++
          totalShoals++
        }
      }
    }

    for (let si = 0; si < fShoals.length; si++) {
      const sh = fShoals[si]
      const waterY = sh.waterY
      const dir = si % 2 === 0 ? 1 : -1
      const pace = sh.band === 0
        ? dir * (0.58 + 0.26 * unit(hash2(si, 11, shoalSeed)))
        : sh.band === 1
          ? dir * (0.34 + 0.18 * unit(hash2(si, 11, shoalSeed)))
          : dir * (0.20 + 0.12 * unit(hash2(si, 11, shoalSeed)))
      const lead = unit(hash2(si, 13, shoalSeed)) * Math.PI * 2
      const nFish = sh.band === 0
        ? 14 + Math.round(6 * unit(hash2(si, 7, shoalSeed)))
        : sh.band === 1
          ? 12 + Math.round(6 * unit(hash2(si, 7, shoalSeed)))
          : 8 + Math.round(4 * unit(hash2(si, 7, shoalSeed)))
      const topClear = Math.max(sh.band === 0 ? 0.56 : 0.85, sh.lidClear)
      const maxHeadroomUp = Math.max(0.05, (waterY - topClear - sh.y) * 0.55)
      const maxClearDown = Math.max(0.05, (sh.y - (waterY - sh.depth) - 0.28) * 0.55)
      const safeVert = Math.min(sh.band === 0 ? 0.18 : 0.42, maxHeadroomUp, maxClearDown)
      for (let fi = 0; fi < nFish; fi++) {
        const r01 = (k: number) => unit(hash2(si * 43 + fi, k, shoalSeed + 199))
        const angle = lead - dir * 2.4 * r01(0) ** 1.45
        const ringScale = sh.band === 0 ? 0.66 + 0.50 * r01(1) : 0.64 + 0.62 * r01(1)
        const radius = Math.max(1.06, sh.r * ringScale)
        const cyOff = (r01(2) - 0.5) * 2 * safeVert * 0.5
        const cy = Math.min(waterY - topClear, Math.max(waterY - sh.depth + 0.30, sh.y + cyOff))
        const bobAmp = Math.min(sh.band === 0 ? 0.08 : 0.24, Math.max(0.03, (waterY - 0.52 - cy) * 0.5))
        const hue = r01(3)
        let rCol: number, gCol: number, bCol: number, fScale: number
        if (sh.band === 0) {
          fScale = 0.24 + 0.14 * r01(5)
          rCol = 0.78 + 0.14 * hue
          gCol = 0.88 + 0.08 * hue
          bCol = 0.74 + 0.14 * (1 - hue)
        } else if (sh.band === 1) {
          fScale = 0.48 + 0.24 * r01(5)
          if (sh.species === 0) {
            rCol = 0.86 + 0.14 * hue
            gCol = 0.72 + 0.16 * (1 - hue)
            bCol = 0.80 + 0.16 * (1 - hue)
          } else if (sh.species === 1) {
            rCol = 0.68 + 0.26 * hue
            gCol = 0.78 + 0.10 * (1 - hue)
            bCol = 0.44 + 0.12 * (1 - hue)
          } else {
            rCol = 0.96 + 0.04 * hue
            gCol = 0.76 + 0.12 * hue
            bCol = 0.36 + 0.14 * (1 - hue)
          }
        } else {
          fScale = 0.82 + 0.36 * r01(5)
          rCol = 0.64 + 0.14 * hue
          gCol = 0.80 + 0.12 * hue
          bCol = 0.84 + 0.12 * (1 - hue)
        }
        fish.push({
          cx: sh.x,
          cy,
          cz: sh.z,
          radius,
          speed: pace,
          phase: angle,
          bobAmp,
          scale: fScale,
          r: rCol,
          g: gCol,
          b: bCol,
        })
      }
    }
  } else if (freshLakeRev1 && allowFreshShoals) {
    const frame = sierraBasinFrame(data)
    const lk = frame.lake
    const nearOrigin = frame.origin
    type FreshBand = 0 | 1 | 2 // 0 = shallow minnows, 1 = mid-water trout/char, 2 = deep lake trout
    const fShoals: { x: number; y: number; z: number; depth: number; r: number; band: FreshBand; species: number }[] = []
    const bandSpecs: ReadonlyArray<{
      band: FreshBand
      dMin: number
      dMax: number
      minWater: number
      minDist: number
      cap: number
      tries: number
      nearTries: number
      salt: number
    }> = [
      { band: 0, dMin: 0.95, dMax: 3.6, minWater: 0.78, minDist: 12.0, cap: 15, tries: 560, nearTries: 180, salt: 101 },
      { band: 1, dMin: 2.4, dMax: 9.2, minWater: 1.7, minDist: 15.0, cap: 18, tries: 620, nearTries: 200, salt: 202 },
      { band: 2, dMin: 6.8, dMax: 18.5, minWater: 4.2, minDist: 21.0, cap: 9, tries: 420, nearTries: 0, salt: 303 },
    ]
    for (const spec of bandSpecs) {
      let placedInBand = 0
      const minDSq = spec.minDist * spec.minDist
      for (let i = 0; i < spec.tries && placedInBand < spec.cap; i++) {
        const r01 = (k: number) => unit(hash2(i, k + spec.salt, shoalSeed))
        const ang = r01(0) * Math.PI * 2
        const nearFocus = i < spec.nearTries
        const maxR = nearFocus ? Math.min(72, lk.radius * 0.52) : lk.radius * 0.96
        const dist = Math.sqrt(r01(1)) * maxR
        const oxBase = nearFocus ? nearOrigin.x : lk.centre.x
        const ozBase = nearFocus ? nearOrigin.z : lk.centre.z
        const x = wrapCoord(oxBase + Math.cos(ang) * dist, data.size)
        const z = wrapCoord(ozBase + Math.sin(ang) * dist, data.size)
        const bedY = s.heightAt(x, z)
        const depth = sea - bedY
        if (depth < spec.dMin || depth > spec.dMax) continue
        if (isInlandWaterAt(data, x, z, sea)) continue
        if (nearCavern(data, x, z, 10)) continue
        if (!clearOfStructures(x, z, 4)) continue
        const orbitR = spec.band === 0
          ? 1.7 + 1.1 * r01(2)
          : spec.band === 1
            ? 2.1 + 1.6 * r01(2)
            : 3.2 + 2.2 * r01(2)
        let safe = true
        let worstBed = bedY
        for (const [ox, oz] of [[orbitR, 0], [-orbitR, 0], [0, orbitR], [0, -orbitR]] as const) {
          const h = s.heightAt(x + ox, z + oz)
          if (sea - h < spec.minWater || isInlandWaterAt(data, x + ox, z + oz, sea)) { safe = false; break }
          if (h > worstBed) worstBed = h
        }
        if (!safe) continue
        let spaced = true
        for (const prev of fShoals) {
          const dx = wrapDelta(x, prev.x, data.size)
          const dz = wrapDelta(z, prev.z, data.size)
          if (dx * dx + dz * dz < minDSq) { spaced = false; break }
        }
        if (!spaced) continue
        const effDepth = sea - worstBed
        let cy: number
        if (spec.band === 0) {
          // Sunlit shallow minnow clouds: keep comfortably below surface (cy <= sea - 0.65) and above cobbles.
          cy = Math.min(sea - 0.65, worstBed + Math.max(0.28, effDepth * (0.42 + 0.30 * r01(3))))
        } else if (spec.band === 1) {
          // Mid-water trout & char cruising over sunken benches and logs.
          const hover = 0.85 + Math.min(2.6, (effDepth - 1.3) * (0.28 + 0.52 * r01(3)))
          cy = Math.min(sea - 1.05, worstBed + hover)
        } else {
          // Deep cold-water lake trout cruising deep emerald drop-offs.
          const hover = 1.4 + Math.min(4.2, (effDepth - 3.2) * (0.24 + 0.48 * r01(3)))
          cy = Math.min(sea - 2.4, worstBed + hover)
        }
        if (cy > sea - 0.62) continue
        fShoals.push({
          x, y: cy, z, depth: effDepth, r: orbitR, band: spec.band, species: placedInBand % 3,
        })
        placedInBand++
      }
    }

    for (let si = 0; si < fShoals.length; si++) {
      const sh = fShoals[si]
      const dir = si % 2 === 0 ? 1 : -1
      const pace = sh.band === 0
        ? dir * (0.58 + 0.26 * unit(hash2(si, 11, shoalSeed)))
        : sh.band === 1
          ? dir * (0.34 + 0.18 * unit(hash2(si, 11, shoalSeed)))
          : dir * (0.20 + 0.12 * unit(hash2(si, 11, shoalSeed)))
      const lead = unit(hash2(si, 13, shoalSeed)) * Math.PI * 2
      const nFish = sh.band === 0
        ? 16 + Math.round(6 * unit(hash2(si, 7, shoalSeed)))
        : sh.band === 1
          ? 14 + Math.round(6 * unit(hash2(si, 7, shoalSeed)))
          : 8 + Math.round(4 * unit(hash2(si, 7, shoalSeed)))
      const topClear = sh.band === 0 ? 0.56 : 0.85
      const maxHeadroomUp = Math.max(0.05, (sea - topClear - sh.y) * 0.55)
      const maxClearDown = Math.max(0.05, (sh.y - (sea - sh.depth) - 0.28) * 0.55)
      const safeVert = Math.min(sh.band === 0 ? 0.18 : 0.42, maxHeadroomUp, maxClearDown)
      for (let fi = 0; fi < nFish; fi++) {
        const r01 = (k: number) => unit(hash2(si * 43 + fi, k, shoalSeed + 199))
        const angle = lead - dir * 2.4 * r01(0) ** 1.45
        const ringScale = sh.band === 0 ? 0.66 + 0.50 * r01(1) : 0.64 + 0.62 * r01(1)
        const radius = Math.max(1.06, sh.r * ringScale)
        const cyOff = (r01(2) - 0.5) * 2 * safeVert * 0.5
        const cy = Math.min(sea - topClear, Math.max(sea - sh.depth + 0.30, sh.y + cyOff))
        const bobAmp = Math.min(sh.band === 0 ? 0.08 : 0.24, Math.max(0.03, (sea - 0.52 - cy) * 0.5))
        const hue = r01(3)
        let rCol: number, gCol: number, bCol: number, fScale: number
        if (sh.band === 0) {
          // Sunlit silver-olive minnows.
          fScale = 0.24 + 0.14 * r01(5)
          rCol = 0.78 + 0.14 * hue
          gCol = 0.88 + 0.08 * hue
          bCol = 0.74 + 0.14 * (1 - hue)
        } else if (sh.band === 1) {
          // Mid-water trout & char: 0 = rainbow trout, 1 = brook trout, 2 = golden char.
          fScale = 0.48 + 0.24 * r01(5)
          if (sh.species === 0) {
            // Rainbow trout: iridescent rose-silver flank.
            rCol = 0.86 + 0.14 * hue
            gCol = 0.72 + 0.16 * (1 - hue)
            bCol = 0.80 + 0.16 * (1 - hue)
          } else if (sh.species === 1) {
            // Brook trout: speckled olive-amber.
            rCol = 0.68 + 0.26 * hue
            gCol = 0.78 + 0.10 * (1 - hue)
            bCol = 0.44 + 0.12 * (1 - hue)
          } else {
            // Golden char: warm sunlit gold-amber.
            rCol = 0.96 + 0.04 * hue
            gCol = 0.76 + 0.12 * hue
            bCol = 0.36 + 0.14 * (1 - hue)
          }
        } else {
          // Deep cold-water lake trout: larger stately silver-emerald-slate.
          fScale = 0.82 + 0.36 * r01(5)
          rCol = 0.64 + 0.14 * hue
          gCol = 0.80 + 0.12 * hue
          bCol = 0.84 + 0.12 * (1 - hue)
        }
        fish.push({
          cx: sh.x,
          cy,
          cz: sh.z,
          radius,
          speed: pace,
          phase: angle,
          bobAmp,
          scale: fScale,
          r: rCol,
          g: gCol,
          b: bCol,
        })
      }
    }
  } else if (freshWater ? allowFreshShoals : (allowMarineShoals || allowColdShoals)) {
    // Marine worlds: prioritize shallow-to-mid coastal lagoons (depth 2.4..14 m), then fill out to 26 m.
    const shoals: { x: number; y: number; z: number; depth: number; r: number }[] = []
    const minDistSq = 85 * 85
    for (const [dMin, dMax] of [[2.4, 14], [14, 26]] as const) {
      for (let i = 0; i < 420 && shoals.length < MAX_SHOALS; i++) {
        const r01 = (k: number) => unit(hash2(i, k + (dMin > 10 ? 17 : 0), shoalSeed))
        const x = -half + (0.08 + 0.84 * r01(0)) * data.size
        const z = -half + (0.08 + 0.84 * r01(1)) * data.size
        const bedY = s.heightAt(x, z)
        const depth = sea - bedY
        if (depth < dMin || depth > dMax) continue
        if (isInlandWaterAt(data, x, z, sea)) continue
        if (nearCavern(data, x, z, 10)) continue
        if (!clearOfStructures(x, z, 6)) continue
        const orbitR = 1.9 + 2.4 * r01(2)
        let safe = true
        let worstBed = bedY
        for (const [ox, oz] of [[orbitR, 0], [-orbitR, 0], [0, orbitR], [0, -orbitR]] as const) {
          const h = s.heightAt(x + ox, z + oz)
          if (sea - h < 2.0 || isInlandWaterAt(data, x + ox, z + oz, sea)) { safe = false; break }
          if (h > worstBed) worstBed = h
        }
        if (!safe) continue
        let spaced = true
        for (const prev of shoals) {
          const dx = wrapDelta(x, prev.x, data.size)
          const dz = wrapDelta(z, prev.z, data.size)
          if (dx * dx + dz * dz < minDistSq) { spaced = false; break }
        }
        if (!spaced) continue
        const hover = 1.1 + Math.min(3.1, (sea - worstBed - 2.0) * (0.3 + 0.65 * r01(3)))
        const cy = Math.min(sea - 1.15, worstBed + hover)
        if (cy > sea - 0.95) continue
        shoals.push({ x, y: cy, z, depth: sea - worstBed, r: orbitR })
      }
    }

    const reef = isFeaturePermitted(ctx, 'fauna:tropic-sea')
    for (let si = 0; si < shoals.length; si++) {
      const sh = shoals[si]
      const dir = si % 2 === 0 ? 1 : -1
      // One pace for the whole school, so it stays a school: fish that each kept their own would
      // spread round the loop within a minute. Each fish varies its pace in the shader, in bounds.
      const pace = dir * (0.34 + 0.26 * unit(hash2(si, 11, shoalSeed)))
      const lead = unit(hash2(si, 13, shoalSeed)) * Math.PI * 2
      const species = reef ? (si + (shoalSeed >>> 0)) % REEF_FISH.length : undefined
      const loose = species === PARROTFISH
      const count = (loose ? 5 : 14) + Math.round((loose ? 2 : 4) * unit(hash2(si, 7, shoalSeed)))
      const nFish = Math.min(MAX_FISH_PER_SHOAL, count)
      const formation = species === undefined ? undefined : reefFormation(species, nFish, sh.r)
      const maxHeadroomUp = Math.max(0.1, (sea - 0.9 - sh.y) * 0.65)
      const maxClearDown = Math.max(0.1, (sh.y - (sea - sh.depth) - 0.5) * 0.65)
      const safeVert = Math.min(0.45, maxHeadroomUp, maxClearDown)
      for (let fi = 0; fi < nFish; fi++) {
        const r01 = (k: number) => unit(hash2(si * 31 + fi, k, shoalSeed + 99))
        const seat = formation?.(fi, r01(0), r01(1))
        const angle = lead - dir * (seat?.lag ?? 2.3 * r01(0) ** 1.5)
        const cyOff = (r01(2) - 0.5) * 2 * safeVert * (seat ? .92 : .55)
        const cy = Math.min(sea - 0.95, Math.max(sea - sh.depth + 0.6, sh.y + cyOff))
        const bobAmp = Math.min(0.28, Math.max(0.04, (sea - 0.9 - cy) * 0.5))
        const hue = r01(3)
        const rCol = tropical ? (hue < 0.35 ? 1.0 : hue < 0.7 ? 0.55 : 0.92) : 0.72 + 0.22 * hue
        const gCol = tropical ? (hue < 0.35 ? 0.72 : hue < 0.7 ? 0.95 : 0.9) : 0.85 + 0.14 * hue
        const bCol = tropical ? (hue < 0.35 ? 0.28 : hue < 0.7 ? 1.0 : 0.5) : 0.98
        fish.push({
          cx: sh.x,
          cy,
          cz: sh.z,
          radius: seat?.radius ?? sh.r * (0.62 + 0.65 * r01(1)),
          speed: pace,
          phase: angle,
          bobAmp,
          ...(species === undefined ? {} : { species, beat: (lead + fi*2.399963) % (2*Math.PI) }),
          scale: species === undefined ? 0.55 + 0.4 * r01(5)
            : REEF_FISH[species].scale * (1 + SIZE_SPREAD * (2*r01(5)-1)),
          r: reef ? .91 + .09 * hue : rCol,
          g: reef ? .94 + .06 * hue : gCol,
          b: reef ? 1 - .07 * hue : bCol,
        })
      }
    }
  }

  yield
  // Decide lower priority plants after every kelp root has reserved its ground.
  const reserve = (x: number, z: number, scale: number, category: 'cobble' | 'seaweed' | 'lantern' | 'seagrass') => {
    const entry = SceneryCatalog[category]
    const radius = scale * entry.radius
    if (occupancy.overlaps(x, z, radius, entry.clearance)) return false
    occupancy.register({ x, z, radius, clearance: entry.clearance, category })
    return true
  }
  const layout: SeabedLifeLayout = {
    kelp, fish,
    cobbles: cobbles.filter(p => reserve(p.x, p.z, p.scaleXZ, 'cobble')),
    seaweed: seaweed.filter(p => reserve(p.x, p.z, p.scaleXZ, 'seaweed')),
    lanterns: lanterns.filter(p => reserve(p.x, p.z, p.scaleXZ, 'lantern')),
    grass: grass.filter(p => reserve(p.x, p.z, p.scale, 'seagrass')),
    vents: allowVents ? placeThermalVents(data, s, sea, occupancy) : [],
  }
  if (ventsOn) {
    if (tropical) yield
    seabedSites.set(reefLayout, { kelp, vents: layout.vents, patches: tropical ? sandPatches(layout) : undefined })
  }
  for (const [name, room] of Object.entries(BED_ROOM)) keepPlants(data, name, layout[name as keyof typeof BED_ROOM], room as (thing: { x: number; z: number }) => number)
  return layout
}

function pushTri(
  pos: number[], nor: number[], col: number[], surf: number[] | null,
  ax: number, ay: number, az: number, ca: [number, number, number], sa: readonly number[],
  bx: number, by: number, bz: number, cb: [number, number, number], sb: readonly number[],
  cx: number, cy: number, cz: number, cc: [number, number, number], sc: readonly number[],
): void {
  const ux = bx - ax, uy = by - ay, uz = bz - az
  const vx = cx - ax, vy = cy - ay, vz = cz - az
  let nx = uy * vz - uz * vy
  let ny = uz * vx - ux * vz
  let nz = ux * vy - uy * vx
  const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1
  const invLen = 1 / len
  nx *= invLen; ny *= invLen; nz *= invLen
  pos.push(ax, ay, az, bx, by, bz, cx, cy, cz)
  nor.push(nx, ny, nz, nx, ny, nz, nx, ny, nz)
  col.push(ca[0], ca[1], ca[2], cb[0], cb[1], cb[2], cc[0], cc[1], cc[2])
  if (surf) for (const s of [sa, sb, sc]) {
    surf.push(...s)
    // A plant's three floats get a fourth, read by its glow (`FLORA_SURF`): 0 unless given.
    if (s.length === 3) surf.push(0)
  }
}

/**
 * Four floats a vertex of kelp, seaweed and plume (`floraSurf`). The first two are every
 * plant's: 0..1 up the plant (how far it sways) and its stalk's phase, radians. The last two
 * are read by the plant's glow (bioGlow.ts): how much it can glow, and -1..1 across the blade
 * (2 on a droplet).
 */
const FLORA_SURF = 4
type Surf3 = readonly [number, number, number]
/** `s` at `across` its blade. */
const acr = (s: Surf3, across: number): [number, number, number, number] => [s[0], s[1], s[2], across]
/** A droplet (a float pod, a pearl, a spore nodule): this at its two points, the lower value round its girth. */
const DROPLET = 2
const DROPLET_GIRTH = 1.6

function addBulbOctahedron(
  pos: number[], nor: number[], col: number[], surf: number[],
  cx: number, cy: number, cz: number, rx: number, ry: number, rz: number,
  heightNorm: number, phase: number, glowWeight = 1.0,
): void {
  const bulbColor: [number, number, number] = [0.9, 0.94, 0.94]
  // Brightest at its two points, dimmer round its girth (`VeinInputs.across`).
  const bulbSurf = [heightNorm, phase, glowWeight, DROPLET] as const
  const girthSurf = [heightNorm, phase, glowWeight, DROPLET_GIRTH] as const
  const top: [number, number, number] = [cx, cy + ry, cz]
  const bot: [number, number, number] = [cx, cy - ry, cz]
  const ring: [number, number, number][] = [
    [cx + rx, cy, cz],
    [cx, cy, cz + rz],
    [cx - rx, cy, cz],
    [cx, cy, cz - rz],
  ]
  for (let i = 0; i < 4; i++) {
    const a = ring[i], b = ring[(i + 1) % 4]
    pushTri(pos, nor, col, surf, a[0], a[1], a[2], bulbColor, girthSurf, b[0], b[1], b[2], bulbColor, girthSurf, top[0], top[1], top[2], bulbColor, bulbSurf)
    pushTri(pos, nor, col, surf, b[0], b[1], b[2], bulbColor, girthSurf, a[0], a[1], a[2], bulbColor, girthSurf, bot[0], bot[1], bot[2], bulbColor, bulbSurf)
  }
}

/**
 * How much taller than wide a plant's unit shape is drawn, about: a plant is built 1 high and
 * stretched to its height (4 to 20 m for kelp) but only to its girth across. Normals of the
 * smooth parts are worked out in that stretched space, so a leaf that lies nearly level when
 * drawn is lit as level, not as the steep slope it is in the unit shape.
 */
const DRAWN_TALL = 5

/**
 * A smooth float pod: a slightly egg-shaped ball of 140 triangles, sixteen sides to its
 * outline from the side and ten from above, so it is round at arm's length, with one normal a vertex so no facet shows. It is
 * painted as a bladder is lit under water: pale where the light falls on its crown, deeper
 * and greener round its underside, so it turns across its surface even in flat light. Same
 * glow weights as the octahedron above: brightest at its two points, dimmer round its girth.
 */
function addSmoothPod(
  pos: number[], nor: number[], col: number[], surf: number[],
  cx: number, cy: number, cz: number, rx: number, ry: number, rz: number,
  heightNorm: number, phase: number, glowWeight = 1.0,
  /** Given, each vertex's place on the plain pod (the octahedron of the same radii) is added: see kelpMorph. */
  onPlain?: number[],
): void {
  const AROUND = 10, STACKS = 8
  const vertex = (stack: number, k: number): void => {
    const th = (stack / STACKS) * Math.PI, ph = (k / AROUND) * Math.PI * 2
    const ux = Math.sin(th) * Math.cos(ph), uy = -Math.cos(th), uz = Math.sin(th) * Math.sin(ph)
    // Fuller above its middle than below, as a bladder full of gas hangs.
    const egg = 1 + 0.14 * uy
    pos.push(cx + ux * rx * egg, cy + uy * ry, cz + uz * rz * egg)
    // Straight in or out from the pod's centre onto the octahedron.
    const l1 = Math.abs(ux) + Math.abs(uy) + Math.abs(uz)
    onPlain?.push(cx + ux * rx / l1, cy + uy * ry / l1, cz + uz * rz / l1)
    const nx = ux / rx, ny = uy / (ry * DRAWN_TALL), nz = uz / rz, invN = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz)
    nor.push(nx * invN, ny * invN, nz * invN)
    // 0 underneath to 1 on top, eased, with a soft highlight just off the crown.
    const lit = 0.5 + 0.5 * uy, ease = lit * lit * (3 - 2 * lit), shine = 0.1 * Math.max(0, 1 - Math.abs(uy - 0.62) * 3.2)
    col.push(0.34 + 0.52 * ease + shine, 0.5 + 0.44 * ease + shine, 0.44 + 0.46 * ease + shine)
    surf.push(heightNorm, phase, glowWeight, DROPLET_GIRTH + (DROPLET - DROPLET_GIRTH) * Math.abs(uy))
  }
  for (let stack = 0; stack < STACKS; stack++) {
    for (let k = 0; k < AROUND; k++) {
      // A pole's quad is one triangle.
      if (stack > 0) { vertex(stack, k); vertex(stack + 1, k + 1); vertex(stack, k + 1) }
      if (stack < STACKS - 1) { vertex(stack, k); vertex(stack + 1, k); vertex(stack + 1, k + 1) }
    }
  }
}

/**
 * A low cluster of four water-worn cobbles (under 0.42 m high before scale), one welded skin
 * each with smooth normals: no facet anywhere. Every stone is a three-axis pebble, its long,
 * middle and short axes all different, fuller at one end than the other, lying at its own
 * angle and sunk a third into the bed so it cannot float on a slope. Each has its own cast of
 * colour, paler on top where the light and the silt reach it.
 */
function buildCobbleGeometry(): THREE.BufferGeometry {
  const pos: number[] = [], col: number[] = [], index: number[] = []
  const next = (() => { let state = 0x51ed270b; return () => ((state = hash2(state, 0x9e37, 77)) >>> 0) / 4294967296 })()
  /**
   * One pebble centred `oy` above the bed. `a`, `b`, `c` are its half-axes (long, up, across),
   * `yaw` turns it on the bed, `lean` tips its long axis, and `tone` is its own colour.
   */
  const addPebble = (ox: number, oy: number, oz: number, a: number, b: number, c: number, yaw: number, lean: number, tone: readonly [number, number, number], rings: number, seg: number): void => {
    const first = pos.length / 3
    const egg = 0.1 + 0.2 * next(), flat = 0.3 * next(), p1 = next() * Math.PI * 2, p2 = next() * Math.PI * 2, p3 = next() * Math.PI * 2
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cl = Math.cos(lean), sl = Math.sin(lean)
    const place = (ux: number, uy: number, uz: number): void => {
      // Unit ball to pebble: broad low lobes (never a crease), an egg's bias along the long
      // axis, and a flatter underside, then the three axes, the lean and the turn.
      const lobes = 1 + 0.07 * Math.sin(2.3 * ux + 1.7 * uz + p1) + 0.06 * Math.sin(2.9 * uy - 1.9 * ux + p2) + 0.045 * Math.sin(3.4 * uz + 2.2 * uy + p3)
      let x = ux * lobes * a * (1 + egg * ux), y = uy * lobes * b * (uy < 0 ? 1 - flat * 0.5 : 1), z = uz * lobes * c * (1 - egg * 0.5 * ux)
      const lx = x * cl - y * sl
      y = x * sl + y * cl
      x = lx
      pos.push(ox + x * cy + z * sy, oy + y, oz - x * sy + z * cy)
      // Pale and dry on top, dark and damp where it meets the bed.
      const lit = Math.max(0, Math.min(1, 0.5 + 0.62 * (y / b)))
      const k = 0.3 + 0.4 * lit
      col.push(tone[0] * k, tone[1] * k, tone[2] * k)
    }
    place(0, -1, 0)
    for (let i = 1; i < rings; i++) {
      const th = (i / rings) * Math.PI
      for (let k = 0; k < seg; k++) {
        const ph = (k / seg) * Math.PI * 2
        place(Math.sin(th) * Math.cos(ph), -Math.cos(th), Math.sin(th) * Math.sin(ph))
      }
    }
    place(0, 1, 0)
    const ring = (i: number, k: number): number => first + 1 + (i - 1) * seg + (k % seg)
    const last = first + 1 + (rings - 1) * seg
    for (let k = 0; k < seg; k++) {
      index.push(first, ring(1, k), ring(1, k + 1))
      for (let i = 1; i < rings - 1; i++) {
        index.push(ring(i, k), ring(i + 1, k), ring(i + 1, k + 1))
        index.push(ring(i, k), ring(i + 1, k + 1), ring(i, k + 1))
      }
      index.push(ring(rings - 1, k), last, ring(rings - 1, k + 1))
    }
  }
  // Grey gritstone, a warm buff, a cool slate and a dark basalt: a beach is never one stone.
  addPebble(0, 0.1, 0, 0.6, 0.29, 0.44, 0.2, 0.1, [0.5, 0.48, 0.45], 10, 18)
  addPebble(0.5, 0.05, 0.3, 0.33, 0.19, 0.25, 1.3, -0.16, [0.58, 0.5, 0.4], 7, 12)
  addPebble(-0.4, 0.04, 0.34, 0.28, 0.15, 0.21, 2.5, 0.2, [0.4, 0.44, 0.49], 7, 12)
  addPebble(-0.12, 0.02, -0.5, 0.21, 0.11, 0.15, 0.8, -0.08, [0.31, 0.31, 0.32], 6, 10)
  const g = new THREE.BufferGeometry()
  const vCount = pos.length / 3
  const surf = new Float32Array(vCount * 2)
  for (let i = 0; i < vCount; i++) surf[i * 2 + 1] = 1
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
  g.setAttribute('surf', new THREE.Float32BufferAttribute(surf, 2))
  g.setAttribute('bio', new THREE.Float32BufferAttribute(new Float32Array(vCount * 4), 4))
  g.setIndex(index)
  // Every stone is one closed welded skin, so the normals are smooth all the way round.
  g.computeVertexNormals()
  return g
}

interface IndexedBase {
  pos: Float32Array
  nor: Float32Array
  col: Float32Array
  surf: Float32Array
  /** Triangles by vertex number, for a welded shape (the fish); the plants list theirs in order. */
  index?: Uint16Array
}
type RGB3 = readonly [number, number, number]

/** Per vertex, what to add to a kelp form to make it the plain form: position, normal and colour, 3 each. */
export interface KelpMorph { pos: Float32Array; nor: Float32Array; col: Float32Array }
/** A kelp form and its way to the plain form (all zeros for the plain form itself). */
export interface KelpForm extends IndexedBase { morph: KelpMorph }
interface KelpBuild extends IndexedBase {
  /** Vertex ranges of each part of the plant, by name: the same names in both forms. */
  parts: Map<string, [number, number]>
  /** Full form only: where each vertex sits on the plain form, 3 a vertex. */
  onPlain?: Float32Array
}

/** The point of triangle (a, b, c) nearest `p`, as weights of a, b and c (Ericson, Real-Time Collision Detection 5.1.5). */
export function nearestOnTriangle(p: readonly number[], a: readonly number[], b: readonly number[], c: readonly number[]): [number, number, number] {
  const sub = (u: readonly number[], v: readonly number[]) => [u[0] - v[0], u[1] - v[1], u[2] - v[2]]
  const dotp = (u: readonly number[], v: readonly number[]) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2]
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a)
  const d1 = dotp(ab, ap), d2 = dotp(ac, ap)
  if (d1 <= 0 && d2 <= 0) return [1, 0, 0]
  const bp = sub(p, b), d3 = dotp(ab, bp), d4 = dotp(ac, bp)
  if (d3 >= 0 && d4 <= d3) return [0, 1, 0]
  const vc = d1 * d4 - d3 * d2
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return [1 - v, v, 0] }
  const cp = sub(p, c), d5 = dotp(ab, cp), d6 = dotp(ac, cp)
  if (d6 >= 0 && d5 <= d6) return [0, 0, 1]
  const vb = d5 * d2 - d1 * d6
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return [1 - w, 0, w] }
  const va = d3 * d6 - d5 * d4
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); return [0, 1 - w, w] }
  const k = 1 / (va + vb + vc)
  return [1 - vb * k - vc * k, vb * k, vc * k]
}

/**
 * `nearestOnTriangle` for the triangle whose first corner is vertex `t` of `P` (3 floats a
 * vertex), its weights written to `out`: the same sums, with nothing allocated.
 */
function nearestWeights(px: number, py: number, pz: number, P: Float32Array, t: number, out: Float64Array): void {
  const o = t * 3
  const ax = P[o], ay = P[o + 1], az = P[o + 2]
  const abx = P[o + 3] - ax, aby = P[o + 4] - ay, abz = P[o + 5] - az
  const acx = P[o + 6] - ax, acy = P[o + 7] - ay, acz = P[o + 8] - az
  const apx = px - ax, apy = py - ay, apz = pz - az
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz
  if (d1 <= 0 && d2 <= 0) { out[0] = 1; out[1] = 0; out[2] = 0; return }
  const bpx = apx - abx, bpy = apy - aby, bpz = apz - abz
  const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz
  if (d3 >= 0 && d4 <= d3) { out[0] = 0; out[1] = 1; out[2] = 0; return }
  const vc = d1 * d4 - d3 * d2
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); out[0] = 1 - v; out[1] = v; out[2] = 0; return }
  const cpx = apx - acx, cpy = apy - acy, cpz = apz - acz
  const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz
  if (d6 >= 0 && d5 <= d6) { out[0] = 0; out[1] = 0; out[2] = 1; return }
  const vb = d5 * d2 - d1 * d6
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); out[0] = 1 - w; out[1] = 0; out[2] = w; return }
  const va = d3 * d6 - d5 * d4
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); out[0] = 0; out[1] = 1 - w; out[2] = w; return }
  const k = 1 / (va + vb + vc)
  out[0] = 1 - vb * k - vc * k; out[1] = vb * k; out[2] = vc * k
}

/**
 * The full kelp form's way to the plain one (#229): for each of its vertices, what to add to
 * its position, normal and colour so that the full form, drawn with all of it added, is the
 * plain form: the same surface, lit and coloured the same from either side.
 *
 * Each vertex has a place on the plain form (`onPlain`: a stalk's edges on the ribbon's edges
 * and its two faces on the ribbon's middle, a blade laid on its diamond, a pod pressed onto
 * its octahedron). That place is moved onto the nearest triangle of the same part of the plain
 * form, and takes that triangle's colour and normal there. Where two of the full form's faces
 * land on one plain face back to back (the two sides of a stalk), one is given the normal
 * reversed: the material lights both sides and reverses the normal of a face seen from behind,
 * so both then show the light the plain face shows, and which of the two wins a pixel cannot
 * be seen.
 */
function kelpMorph(full: KelpBuild, plain: KelpBuild): KelpMorph {
  const n = full.pos.length / 3, to = full.onPlain!
  if (to.length !== full.pos.length) throw new Error('every vertex of the full kelp form needs its place on the plain form')
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), col = new Float32Array(n * 3)
  /** The plain form's own winding normal at each full vertex's landing place, for the reversal above. */
  const wind = new Float32Array(n * 3)
  const weights = new Float64Array(3)
  for (const [name, [from, end]] of full.parts) {
    const range = plain.parts.get(name)
    if (!range) throw new Error(`the plain kelp form has no ${name}`)
    if (name === 'foot') {
      // The same in both forms, vertex for vertex: nothing to find and nothing to add. (A
      // third of the search would otherwise be spent here, on the part with the most triangles.)
      for (let i = from * 3; i < end * 3; i++) { pos[i] = full.pos[i]; nor[i] = full.nor[i] }
      continue
    }
    // No arrays are made in here: this runs once at world start, on the main thread, for
    // nine thousand vertices. Precompute per-triangle AABBs to skip distant triangles before
    // nearestWeights(); boxD2 >= best is exact because a triangle lies inside its AABB.
    const P = plain.pos, C = plain.col, N = plain.nor
    const r0 = range[0], r1 = range[1]
    const triCount = (r1 - r0) / 3
    const boxes = new Float32Array(triCount * 6)
    for (let ti = 0, t = r0; t < r1; ti += 6, t += 3) {
      const o = t * 3
      const ax = P[o], ay = P[o + 1], az = P[o + 2]
      const bx = P[o + 3], by = P[o + 4], bz = P[o + 5]
      const cx = P[o + 6], cy = P[o + 7], cz = P[o + 8]
      boxes[ti] = ax < bx ? (ax < cx ? ax : cx) : (bx < cx ? bx : cx)
      boxes[ti + 1] = ax > bx ? (ax > cx ? ax : cx) : (bx > cx ? bx : cx)
      boxes[ti + 2] = ay < by ? (ay < cy ? ay : cy) : (by < cy ? by : cy)
      boxes[ti + 3] = ay > by ? (ay > cy ? ay : cy) : (by > cy ? by : cy)
      boxes[ti + 4] = az < bz ? (az < cz ? az : cz) : (bz < cz ? bz : cz)
      boxes[ti + 5] = az > bz ? (az > cz ? az : cz) : (bz > cz ? bz : cz)
    }
    for (let i = from; i < end; i++) {
      const px = to[i * 3], py = to[i * 3 + 1], pz = to[i * 3 + 2]
      let best = Infinity, w0 = 1, w1 = 0, w2 = 0, bt = r0
      for (let ti = 0, t = r0; t < r1; ti += 6, t += 3) {
        const bx = px < boxes[ti] ? boxes[ti] - px : px > boxes[ti + 1] ? px - boxes[ti + 1] : 0
        const by = py < boxes[ti + 2] ? boxes[ti + 2] - py : py > boxes[ti + 3] ? py - boxes[ti + 3] : 0
        const bz = pz < boxes[ti + 4] ? boxes[ti + 4] - pz : pz > boxes[ti + 5] ? pz - boxes[ti + 5] : 0
        if (bx * bx + by * by + bz * bz >= best) continue
        nearestWeights(px, py, pz, P, t, weights)
        const o = t * 3
        const dx = P[o] * weights[0] + P[o + 3] * weights[1] + P[o + 6] * weights[2] - px
        const dy = P[o + 1] * weights[0] + P[o + 4] * weights[1] + P[o + 7] * weights[2] - py
        const dz = P[o + 2] * weights[0] + P[o + 5] * weights[1] + P[o + 8] * weights[2] - pz
        const d = dx * dx + dy * dy + dz * dz
        if (d < best) { best = d; w0 = weights[0]; w1 = weights[1]; w2 = weights[2]; bt = t }
      }
      const o = bt * 3
      let ml = 0
      for (let j = 0; j < 3; j++) {
        pos[i * 3 + j] = P[o + j] * w0 + P[o + 3 + j] * w1 + P[o + 6 + j] * w2
        col[i * 3 + j] = C[o + j] * w0 + C[o + 3 + j] * w1 + C[o + 6 + j] * w2 - full.col[i * 3 + j]
        const m = N[o + j] * w0 + N[o + 3 + j] * w1 + N[o + 6 + j] * w2
        nor[i * 3 + j] = m
        ml += m * m
      }
      ml = Math.sqrt(ml) || 1
      for (let j = 0; j < 3; j++) nor[i * 3 + j] /= ml
      const ux = P[o + 3] - P[o], uy = P[o + 4] - P[o + 1], uz = P[o + 5] - P[o + 2]
      const vx = P[o + 6] - P[o], vy = P[o + 7] - P[o + 1], vz = P[o + 8] - P[o + 2]
      wind[i * 3] = uy * vz - uz * vy; wind[i * 3 + 1] = uz * vx - ux * vz; wind[i * 3 + 2] = ux * vy - uy * vx
    }
  }
  // Face by face: which way the landed face winds against the plain face it lies on.
  for (let t = 0; t + 2 < n; t += 3) {
    const o = t * 3
    const ux = pos[o + 3] - pos[o], uy = pos[o + 4] - pos[o + 1], uz = pos[o + 5] - pos[o + 2]
    const vx = pos[o + 6] - pos[o], vy = pos[o + 7] - pos[o + 1], vz = pos[o + 8] - pos[o + 2]
    const gx = uy * vz - uz * vy, gy = uz * vx - ux * vz, gz = ux * vy - uy * vx
    for (let k = t; k < t + 3; k++) {
      const same = gx * wind[k * 3] + gy * wind[k * 3 + 1] + gz * wind[k * 3 + 2]
      const sign = same < 0 ? -1 : 1
      for (let j = 0; j < 3; j++) nor[k * 3 + j] = nor[k * 3 + j] * sign - full.nor[k * 3 + j]
    }
  }
  for (let i = 0; i < n * 3; i++) pos[i] -= full.pos[i]
  return { pos, nor, col }
}

/** Floats per interleaved seabed flora vertex: position 3, normal 3, colour 3, surf 4, morph deltas 3, 3, 3. */
const FLORA_STRIDE = 22
interface FloraPacked {
  readonly data: Float32Array
  readonly index: Uint16Array | Uint32Array
}
const floraPacked = new WeakMap<IndexedBase, FloraPacked>()
/**
 * Pack any seabed flora base shape (grass, kelp, seaweed, plume) into a bit-exact deduplicated
 * interleaved vertex buffer and shared index buffer. Cuts detail-kelp vertex invocations 4.74x
 * (9,048 -> 1,910 vertices) with zero float32 attribute delta.
 */
function floraIndexed(shape: IndexedBase): FloraPacked {
  const cached = floraPacked.get(shape)
  if (cached) return cached
  const n = shape.pos.length / 3
  const surfStride = Math.round(shape.surf.length / Math.max(1, n))
  const copySurf = Math.min(FLORA_SURF, surfStride)
  const morph = (shape as Partial<KelpForm>).morph
  const scratchF = new Float32Array(FLORA_STRIDE)
  const scratchU = new Uint32Array(scratchF.buffer)
  const outF = new Float32Array(n * FLORA_STRIDE)
  const outU = new Uint32Array(outF.buffer)
  const rawIndex = new Uint32Array(n)
  // Open-addressed hash table over exact 22-word float32 bit patterns (no string allocations).
  let cap = 16
  while (cap < n * 2) cap <<= 1
  const mask = cap - 1
  const table = new Int32Array(cap).fill(-1)
  let unique = 0
  for (let i = 0; i < n; i++) {
    scratchF.fill(0)
    const i3 = i * 3
    for (let j = 0; j < 3; j++) {
      scratchF[j] = shape.pos[i3 + j]
      scratchF[3 + j] = shape.nor[i3 + j]
      scratchF[6 + j] = shape.col[i3 + j]
      if (morph) {
        scratchF[13 + j] = morph.pos[i3 + j]
        scratchF[16 + j] = morph.nor[i3 + j]
        scratchF[19 + j] = morph.col[i3 + j]
      }
    }
    const iSurf = i * surfStride
    for (let j = 0; j < copySurf; j++) scratchF[9 + j] = shape.surf[iSurf + j]
    let h = 2166136261
    for (let k = 0; k < FLORA_STRIDE; k++) {
      // Canonicalize -0.0 to +0.0 so bit equality matches IEEE-754 value equality.
      let w = scratchU[k]
      if (w === 0x80000000) { w = 0; scratchU[k] = 0 }
      h = Math.imul(h ^ w, 16777619)
    }
    let slot = h & mask
    let found = -1
    while (true) {
      const cand = table[slot]
      if (cand === -1) break
      const base = cand * FLORA_STRIDE
      let same = true
      for (let k = 0; k < FLORA_STRIDE; k++) {
        if (outU[base + k] !== scratchU[k]) { same = false; break }
      }
      if (same) { found = cand; break }
      slot = (slot + 1) & mask
    }
    if (found === -1) {
      found = unique++
      table[slot] = found
      outU.set(scratchU, found * FLORA_STRIDE)
    }
    rawIndex[i] = found
  }
  const data = outF.slice(0, unique * FLORA_STRIDE)
  const index = unique <= 65535 ? new Uint16Array(rawIndex) : rawIndex
  const packed: FloraPacked = { data, index }
  floraPacked.set(shape, packed)
  return packed
}

let cachedKelpForms: { plain: KelpForm; full: KelpForm } | null = null

/** Kelp in its two forms, each with its way to the plain one (immutable, cached once per session). */
export function buildKelpForms(): { plain: KelpForm; full: KelpForm } {
  return drain(buildKelpFormsSteps())
}

function* buildKelpFormsSteps(): Generator<SliceStep, { plain: KelpForm; full: KelpForm }> {
  if (cachedKelpForms) return cachedKelpForms
  const plain = buildKelpBase(false), full = buildKelpBase(true)
  yield
  const none = (): Float32Array => new Float32Array(plain.pos.length)
  cachedKelpForms = {
    plain: { pos: plain.pos, nor: plain.nor, col: plain.col, surf: plain.surf, morph: { pos: none(), nor: none(), col: none() } },
    full: { pos: full.pos, nor: full.nor, col: full.col, surf: full.surf, morph: kelpMorph(full, plain) },
  }
  return cachedKelpForms
}

/** Eight radiating curved seagrass blades (~24 triangles total) rooted at -0.08 m. */
function buildSeagrassBase(): IndexedBase {
  const pos: number[] = [], nor: number[] = [], col: number[] = [], surf: number[] = []
  const c0 = SEAGRASS_ROOT_COLOUR as [number, number, number]
  const c1: [number, number, number] = [0.16, 0.48, 0.26]
  const c2 = SEAGRASS_TIP_COLOUR as [number, number, number]
  const BLADES = 8
  for (let i = 0; i < BLADES; i++) {
    const a = (i / BLADES) * Math.PI * 2 + (i % 2) * 0.22
    const dx = Math.cos(a), dz = Math.sin(a)
    const tx = -dz, tz = dx
    const r0 = 0.06 + (i % 3) * 0.03
    const h = 0.85 + 0.3 * ((i * 37) % 5) / 4
    const lean = 0.14 + 0.12 * ((i * 19) % 4) / 3
    const w0 = 0.065, w1 = 0.045
    const ox = dx * r0, oz = dz * r0
    const mx = ox + dx * (lean * 0.45), my = h * 0.52, mz = oz + dz * (lean * 0.45)
    const px = ox + dx * lean, py = h, pz = oz + dz * lean
    const ph = (i / BLADES) * Math.PI * 2
    pushTri(pos, nor, col, surf,
      ox - tx * w0, -0.08, oz - tz * w0, c0, [0, ph],
      ox + tx * w0, -0.08, oz + tz * w0, c0, [0, ph],
      mx + tx * w1, my, mz + tz * w1, c1, [0.5, ph])
    pushTri(pos, nor, col, surf,
      ox - tx * w0, -0.08, oz - tz * w0, c0, [0, ph],
      mx + tx * w1, my, mz + tz * w1, c1, [0.5, ph],
      mx - tx * w1, my, mz - tz * w1, c1, [0.5, ph])
    pushTri(pos, nor, col, surf,
      mx - tx * w1, my, mz - tz * w1, c1, [0.5, ph],
      mx + tx * w1, my, mz + tz * w1, c1, [0.5, ph],
      px, py, pz, c2, [1, ph])
  }
  return {
    pos: new Float32Array(pos),
    nor: new Float32Array(nor),
    col: new Float32Array(col),
    surf: new Float32Array(surf),
  }
}

/**
 * Giant alien kelp cluster in unit height (0..1 before `height` scale) rooted at -0.18.
 * Features 4 undulating ruffled ribbon stipes, broad arched and cupped blades, and plump round
 * bioluminescent pneumatocyst float pods, all smooth-shaded (no flat diamond or octahedron), and
 * near the camera stipes with body (a lens in section).
 *
 * `detail` picks the form. The full one (3016 triangles) is drawn for kelp near the camera.
 * The plain one (460) has the same foot and stipes with each blade a flat three-triangle
 * diamond and each pod an octahedron, as every kelp was before #229: at a distance the two
 * cannot be told apart, and a sea of kelp costs what it did. Both have the same attributes,
 * so they share one material and one pipeline. `surf` holds (normalizedHeight, stalkPhase, glowMask).
 */
function buildKelpBase(detail: boolean): KelpBuild {
  const pos: number[] = [], nor: number[] = [], col: number[] = [], surf: number[] = []
  /** Full form: each vertex's place on the plain form (kelpMorph). Parts by name, in both forms. */
  const onPlain: number[] = []
  const parts = new Map<string, [number, number]>()
  const mark = (name: string, from: number): void => { parts.set(name, [from, pos.length / 3]) }
  const cRoot: [number, number, number] = [0.24, 0.28, 0.24]
  const cMid: [number, number, number] = [0.72, 0.90, 0.80]
  const cTip: [number, number, number] = [0.96, 1.0, 0.94]

  // A rounded common foot flares into six low roots. Only the solid foot resists
  // a vehicle. All its vertices have zero sway weight, including the buried skirt.
  const sides = KELP_FOOT_SIDES
  const footVertex = (t: number, side: number) => {
    const angle = side * Math.PI * 2 / sides
    const root = (1 - t) ** 3
    const lobe = 0.5 + 0.5 * Math.cos(angle * 6)
    const radius = kelpFootRadius(t, lobe)
    const y = KELP_FOOT_BOTTOM + KELP_FOOT_SPAN * t
    const dx = Math.cos(angle), dz = Math.sin(angle)
    pos.push(radius * dx, y, radius * dz)
    // The foot is the same in both forms.
    if (detail) onPlain.push(radius * dx, y, radius * dz)
    const dr = -0.56 * t - 3 * (0.2 + 0.38 * lobe) * (1 - t) ** 2
    const da = -1.14 * Math.sin(6 * angle) * root / radius
    const nx = dx + da * dz, ny = -dr / 2.6, nz = dz - da * dx
    const invLength = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz)
    nor.push(nx * invLength, ny * invLength, nz * invLength)
    col.push(0.19 + 0.25 * t, 0.18 + 0.38 * t, 0.14 + 0.32 * t)
    surf.push(0, 0, 0, 0)
  }
  for (let row = 0; row < KELP_FOOT_ROWS; row++) {
    const lo = row / KELP_FOOT_ROWS, hi = (row + 1) / KELP_FOOT_ROWS
    for (let side = 0; side < sides; side++) {
      footVertex(lo, side); footVertex(hi, side); footVertex(hi, side + 1)
      footVertex(lo, side); footVertex(hi, side + 1); footVertex(lo, side + 1)
    }
  }
  mark('foot', 0)

  const stipeHeights = [1.0, 0.84, 0.68, 0.54]
  const stipeAngles = [0.1, 1.7, 3.25, 4.85]
  const SEGS = 18
  for (let si = 0; si < stipeHeights.length; si++) {
    const maxH = stipeHeights[si]
    const baseAngle = stipeAngles[si]
    const phase = si * 1.65
    const ox = Math.cos(baseAngle) * (si === 0 ? 0.08 : 0.26)
    const oz = Math.sin(baseAngle) * (si === 0 ? 0.08 : 0.26)
    const leanR = si === 0 ? 0.22 : 0.48
    const rings: { lx: number; lz: number; rx: number; rz: number; cx: number; y: number; cz: number; col: [number, number, number]; s: [number, number, number] }[] = []

    for (let k = 0; k <= SEGS; k++) {
      const f = k / SEGS
      const y = -0.12 + f * (maxH + 0.12)
      const normY = Math.max(0, Math.min(1, y))
      const spiral = Math.sin(f * Math.PI * 1.6 + phase) * 0.15
      const cx = ox + Math.cos(baseAngle + f * 0.9) * leanR * f + Math.cos(baseAngle + 1.57) * spiral
      const cz = oz + Math.sin(baseAngle + f * 0.9) * leanR * f + Math.sin(baseAngle + 1.57) * spiral
      const twist = baseAngle + f * 2.3
      const ruffle = 1 + 0.22 * Math.sin(f * Math.PI * 4 + phase)
      const hw = (0.14 + 0.11 * Math.sin(f * Math.PI * 0.85)) * (1 - 0.3 * f) * ruffle
      const vx = Math.cos(twist) * hw
      const vz = Math.sin(twist) * hw
      const blend = smoothstepNum(0, 0.68, f), tipBlend = smoothstepNum(0.55, 1, f)
      const cSeg = cRoot.map((base, i) => (base + (cMid[i] - base) * blend) * (1 - tipBlend) + cTip[i] * tipBlend) as [number, number, number]
      const glow = 0.1 + 0.22 * f
      rings.push({ lx: cx - vx, lz: cz - vz, rx: cx + vx, rz: cz + vz, cx, y, cz, col: cSeg, s: [normY, phase, glow] })
    }

    for (let k = 0; k < SEGS; k++) {
      const b = rings[k + 1]
      // The vein runs up the middle of the ribbon: its edges are -1 and 1 across.
      const ribbonVertex = (idx: number, edge: number) => {
        const ring = rings[idx]
        const prev = rings[Math.max(0, idx - 1)], next = rings[Math.min(SEGS, idx + 1)]
        const widthX = ring.rx - ring.lx, widthZ = ring.rz - ring.lz
        const rise = next.y - prev.y
        const nx = -widthZ * rise, nz = widthX * rise
        const ny = widthZ * (next.cx - prev.cx) - widthX * (next.cz - prev.cz)
        const invLength = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz)
        pos.push(edge < 0 ? ring.lx : ring.rx, ring.y, edge < 0 ? ring.lz : ring.rz)
        nor.push(nx * invLength, ny * invLength, nz * invLength)
        col.push(...ring.col)
        surf.push(...acr(ring.s, edge))
      }
      // Near the camera the stipe has body: a lens in section (edge, face, edge, back) with
      // normals that turn all the way round it, darker toward its edges, so it reads as a
      // thick stalk from any side and never vanishes edge-on. Far off, the flat ribbon.
      const stalkVertex = (idx: number, corner: number) => {
        const ring = rings[idx]
        const prev = rings[Math.max(0, idx - 1)], next = rings[Math.min(SEGS, idx + 1)]
        const widthX = ring.rx - ring.lx, widthZ = ring.rz - ring.lz, half = Math.sqrt(widthX * widthX + widthZ * widthZ) * 0.5 || 1e-6
        const rise = next.y - prev.y
        let fx2 = -widthZ * rise, fz2 = widthX * rise
        let fy2 = widthZ * (next.cx - prev.cx) - widthX * (next.cz - prev.cz)
        const invFl = 1 / (Math.sqrt(fx2 * fx2 + fy2 * fy2 + fz2 * fz2) || 1)
        fx2 *= invFl; fy2 *= invFl; fz2 *= invFl
        const wx = widthX / (2 * half), wz = widthZ / (2 * half)
        // Drawn in to a blunt point over its last tenth, where the crown pod sits.
        const taper = 1 - 0.82 * smoothstepNum(0.88, 1, idx / SEGS)
        const reach = half * taper, thick = half * 0.26 * taper
        // Corners in order round the stalk: left edge, front face, right edge, back face.
        const c = ((corner % 4) + 4) % 4, edge = c === 0 ? -1 : c === 2 ? 1 : 0, face = c === 1 ? 1 : c === 3 ? -1 : 0
        pos.push(ring.cx + wx * reach * edge + fx2 * thick * face, ring.y + fy2 * thick * face / DRAWN_TALL, ring.cz + wz * reach * edge + fz2 * thick * face)
        // On the plain ribbon: its edges at the ribbon's edges, its two faces on the ribbon's middle.
        onPlain.push(edge < 0 ? ring.lx : edge > 0 ? ring.rx : ring.cx, ring.y, edge < 0 ? ring.lz : edge > 0 ? ring.rz : ring.cz)
        nor.push(edge ? wx * edge : fx2 * face, edge ? 0 : fy2 * face, edge ? wz * edge : fz2 * face)
        const shade = edge ? 0.7 : 1
        col.push(ring.col[0] * shade, ring.col[1] * shade, ring.col[2] * shade)
        surf.push(...acr(ring.s, edge))
      }
      const stalkFrom = pos.length / 3
      if (detail) {
        for (let c = 0; c < 4; c++) {
          stalkVertex(k, c); stalkVertex(k, c + 1); stalkVertex(k + 1, c + 1)
          stalkVertex(k, c); stalkVertex(k + 1, c + 1); stalkVertex(k + 1, c)
        }
      } else {
        ribbonVertex(k, -1); ribbonVertex(k, 1); ribbonVertex(k + 1, 1)
        ribbonVertex(k, -1); ribbonVertex(k + 1, 1); ribbonVertex(k + 1, -1)
      }
      mark(`stalk ${si}.${k}`, stalkFrom)

      // Five fronds remain at the original growth nodes as the stipe curves between them.
      // A blade and a pod carry their stipe's own phase (`surf.y`): the plant's sway is timed
      // by it, and with a phase of their own they swung apart from the stalk they grow on,
      // by up to a metre at the top of a tall kelp, and hung in the water unattached.
      const nodeIndex = (k + 1) / 3 - 1
      if (Number.isInteger(nodeIndex) && nodeIndex >= 1) {
        const node = b
        const dirSign = (nodeIndex + si) % 2 === 0 ? 1 : -1
        const frondAngle = baseAngle + nodeIndex * 0.92 + dirSign * 0.85
        const fx = Math.cos(frondAngle), fz = Math.sin(frondAngle)
        const sx = -fz, sz = fx
        const len = 0.78 + 0.26 * (1 - nodeIndex / 6)
        const bladeFrom = pos.length / 3
        /**
         * The plain blade at `t` along it and `across` it: the flat diamond below, from its
         * narrow base out to its widest at half its length and in to its tip.
         */
        const flatPoint = (t: number, across: number): [number, number, number] => {
          const u = Math.min(1, t * 2), v = Math.max(0, t * 2 - 1)
          const w = (0.07 + 0.15 * u) * (1 - v) * across
          const along = len * 0.5 * (u + v)
          const y = (across * 0.008 * (1 - u) + (0.015 + across * 0.005) * u) * (1 - v) + 0.032 * v
          return [node.cx + fx * along + sx * w, node.y + y, node.cz + fz * along + sz * w]
        }
        if (detail) {
          // A blade, not a flat diamond: it leaves the stipe narrow, broadens, tapers to a
          // point, arches up and droops toward its tip, sweeps a little to one side and is
          // cupped along its midrib. Three vertices across (edge, midrib, edge) and eight
          // lengths, each vertex with the surface's own normal, so no facet shows. It is
          // painted as a leaf: deep green where it leaves the stipe, paling to its tip, with
          // a darker midrib and a lighter, thinner-looking rim.
          const LEAF = 8
          const leafPoint = (t: number, across: number): [number, number, number] => {
            const reach = len * t
            const width = 0.07 * (1 - t) + 0.22 * Math.sin(Math.PI * t) ** 0.8
            const sweep = dirSign * 0.1 * Math.sin(Math.PI * t * 0.85) * len
            const lift = 0.015 + 0.03 * Math.sin(Math.PI * t * 0.9) - 0.022 * t * t + 0.006 * Math.abs(across) * Math.sin(Math.PI * t)
            return [node.cx + fx * reach + sx * (sweep + across * width), node.y + lift, node.cz + fz * reach + sz * (sweep + across * width)]
          }
          const leafVertex = (step: number, across: number): void => {
            const t = step / LEAF
            const here = leafPoint(t, across)
            const a = leafPoint(Math.max(0, t - 0.02), across), b = leafPoint(Math.min(1, t + 0.02), across)
            const l = leafPoint(t, Math.max(-1, across - 0.5)), r = leafPoint(t, Math.min(1, across + 0.5))
            // Along the blade and across it, in the stretched space it is drawn in (DRAWN_TALL).
            const ax = b[0] - a[0], ay = (b[1] - a[1]) * DRAWN_TALL, az = b[2] - a[2]
            let wx = r[0] - l[0], wy = (r[1] - l[1]) * DRAWN_TALL, wz = r[2] - l[2]
            // At the very tip the blade has no width: across it is simply sideways.
            if (wx * wx + wy * wy + wz * wz < 1e-12) { wx = sx; wy = 0; wz = sz }
            let nx = wy * az - wz * ay, ny = wz * ax - wx * az, nz = wx * ay - wy * ax
            const n = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1
            // Upper face out: the material lights both sides.
            const up = ny < 0 ? -1 : 1
            nx *= up / n; ny *= up / n; nz *= up / n
            pos.push(here[0], here[1], here[2])
            onPlain.push(...flatPoint(t, across))
            nor.push(nx, ny, nz)
            const grow = t * t * (3 - 2 * t), rib = across === 0 ? 0.66 + 0.2 * t : 1.04
            col.push(
              Math.min(1, (0.3 + (cTip[0] - 0.3) * grow) * rib), Math.min(1, (0.5 + (cTip[1] - 0.5) * grow) * rib), Math.min(1, (0.38 + (cTip[2] - 0.38) * grow) * rib))
            // Glow as before: faint at the stipe, 0.14 at the middle, 0.34 at the tip.
            const glow = t < 0.5 ? 0.05 + 0.18 * t : 0.14 + 0.4 * (t - 0.5)
            surf.push(Math.min(1, node.s[0] + 0.06 * t), phase, glow, across)
          }
          for (let step = 0; step < LEAF; step++) {
            for (const [from, to] of [[-1, 0], [0, 1]]) {
              leafVertex(step, from); leafVertex(step, to); leafVertex(step + 1, to)
              // The last length closes on the tip, where both edges meet the midrib.
              if (step < LEAF - 1) { leafVertex(step, from); leafVertex(step + 1, to); leafVertex(step + 1, from) }
            }
          }
        } else {
          const my = node.y + 0.015
          const mx = node.cx + fx * len * 0.5
          const mz = node.cz + fz * len * 0.5
          const txTip = node.cx + fx * len
          const tyTip = node.y + 0.032
          const tzTip = node.cz + fz * len
          const fw = 0.22
          const sBase: [number, number, number] = [node.s[0], phase, 0.05]
          const sMid: [number, number, number] = [Math.min(1, node.s[0] + 0.03), phase, 0.14]
          const sTip: [number, number, number] = [Math.min(1, node.s[0] + 0.06), phase, 0.34]
          pushTri(pos, nor, col, surf,
            node.cx - sx * 0.07, node.y - 0.008, node.cz - sz * 0.07, cMid, acr(sBase, -1),
            node.cx + sx * 0.07, node.y + 0.008, node.cz + sz * 0.07, cMid, acr(sBase, 1),
            mx + sx * fw, my + 0.005, mz + sz * fw, cTip, acr(sMid, 1))
          pushTri(pos, nor, col, surf,
            node.cx - sx * 0.07, node.y - 0.008, node.cz - sz * 0.07, cMid, acr(sBase, -1),
            mx + sx * fw, my + 0.005, mz + sz * fw, cTip, acr(sMid, 1),
            mx - sx * fw, my - 0.005, mz - sz * fw, cTip, acr(sMid, -1))
          pushTri(pos, nor, col, surf,
            mx - sx * fw, my - 0.005, mz - sz * fw, cTip, acr(sMid, -1),
            mx + sx * fw, my + 0.005, mz + sz * fw, cTip, acr(sMid, 1),
            txTip, tyTip, tzTip, cTip, sTip)
        }
        mark(`blade ${si}.${nodeIndex}`, bladeFrom)

        // Plump pneumatocyst float pod. Its height is stretched with the plant and its girth
        // is not, so it is a round bladder on a short kelp and a longer one on a towering kelp;
        // at 0.02 high it was a flat plate on any plant under ten metres.
        if (nodeIndex === 2 || nodeIndex === 4) {
          const podFrom = pos.length / 3
          if (detail) addSmoothPod(pos, nor, col, surf,
            node.cx + fx * 0.22, node.y + 0.02, node.cz + fz * 0.22,
            0.15, 0.034, 0.15, node.s[0], phase, 0.92, onPlain)
          // The plain pod is the same size in the same place, so the plant keeps its outline
          // when it changes form at the detail distance.
          else addBulbOctahedron(pos, nor, col, surf,
            node.cx + fx * 0.22, node.y + 0.02, node.cz + fz * 0.22,
            0.15, 0.034, 0.15, node.s[0], phase, 0.92)
          mark(`pod ${si}.${nodeIndex}`, podFrom)
        }
      }
    }
    const crown = rings[SEGS]
    const crownFrom = pos.length / 3
    if (!detail) addBulbOctahedron(pos, nor, col, surf,
      crown.cx, crown.y - 0.005, crown.cz, 0.19, 0.04, 0.19, crown.s[0], phase, 1.0)
    else addSmoothPod(pos, nor, col, surf,
      // Centred just under the stipe's tip, so its top is no higher than the octahedron's was
      // (1.036 of the plant's height): the tallest kelp still stays under the surface.
      crown.cx, crown.y - 0.005, crown.cz, 0.19, 0.04, 0.19, crown.s[0], phase, 1.0, onPlain)
    mark(`crown ${si}`, crownFrom)
  }

  return {
    pos: new Float32Array(pos),
    nor: new Float32Array(nor),
    col: new Float32Array(col),
    surf: new Float32Array(surf),
    parts,
    onPlain: detail ? new Float32Array(onPlain) : undefined,
  }
}

/**
 * Exotic coral-bed seaweed clump: spiraling corkscrew whip tendrils + scalloped lace fan blades
 * in unit height (0..1 before `height` scale). `surf` holds (normalizedHeight, frondPhase, glowMask).
 */
function buildSeaweedBase(): IndexedBase {
  const pos: number[] = [], nor: number[] = [], col: number[] = [], surf: number[] = []
  const cDark: [number, number, number] = [0.22, 0.24, 0.26]
  const cMid: [number, number, number] = [0.58, 0.66, 0.65]
  const cLight: [number, number, number] = [0.78, 0.84, 0.82]

  // 3 spiraling whip tendrils tipped with glowing spore nodules.
  const WHIPS = 3
  const SEGS = 5
  for (let w = 0; w < WHIPS; w++) {
    const a0 = (w / WHIPS) * Math.PI * 2 + 0.4
    const hCap = w === 0 ? 1.0 : w === 1 ? 0.84 : 0.72
    const ph = w * 2.09
    let px = Math.cos(a0) * 0.08, pz = Math.sin(a0) * 0.08, py = -0.1
    for (let k = 1; k <= SEGS; k++) {
      const f = k / SEGS
      const ang = a0 + f * 3.1
      const rad = 0.08 + 0.2 * Math.sin(f * Math.PI)
      const nx = Math.cos(ang) * rad
      const nz = Math.sin(ang) * rad
      const ny = -0.1 + f * (hCap + 0.1)
      const tx = -Math.sin(ang), tz = Math.cos(ang)
      const w0 = 0.065 * (1 - 0.55 * ((k - 1) / SEGS))
      const w1 = 0.065 * (1 - 0.55 * f)
      const s0: [number, number, number] = [Math.max(0, py), ph, k === 1 ? 0 : 0.06 + 0.3 * ((k - 1) / SEGS)]
      const s1: [number, number, number] = [Math.max(0, Math.min(1, ny)), ph, 0.06 + 0.3 * f]
      const c0 = k <= 2 ? cDark : cMid
      const c1 = k === SEGS ? cLight : cMid
      pushTri(pos, nor, col, surf,
        px - tx * w0, py, pz - tz * w0, c0, acr(s0, -1),
        px + tx * w0, py, pz + tz * w0, c0, acr(s0, 1),
        nx + tx * w1, ny, nz + tz * w1, c1, acr(s1, 1))
      pushTri(pos, nor, col, surf,
        px - tx * w0, py, pz - tz * w0, c0, acr(s0, -1),
        nx + tx * w1, ny, nz + tz * w1, c1, acr(s1, 1),
        nx - tx * w1, ny, nz - tz * w1, c1, acr(s1, -1))
      px = nx; py = ny; pz = nz
    }
    addBulbOctahedron(pos, nor, col, surf, px, py + 0.015, pz, 0.08, 0.045, 0.08, hCap, ph + 0.9, 0.72)
  }

  // 5 radiating scalloped lace-fan blades arcing around the base.
  const FANS = 5
  for (let i = 0; i < FANS; i++) {
    const a = (i / FANS) * Math.PI * 2 + 0.18
    const dx = Math.cos(a), dz = Math.sin(a)
    const tx = -dz, tz = dx
    const ph = 1.2 + i * 1.25
    const hFan = 0.48 + (i % 3) * 0.1
    const reach = 0.42 + (i % 2) * 0.1
    const wMid = 0.15, wTop = 0.21
    const p0: [number, number, number] = [dx * 0.05, -0.1, dz * 0.05]
    const p1L: [number, number, number] = [dx * reach * 0.55 - tx * wMid, hFan * 0.52, dz * reach * 0.55 - tz * wMid]
    const p1R: [number, number, number] = [dx * reach * 0.55 + tx * wMid, hFan * 0.52, dz * reach * 0.55 + tz * wMid]
    const p2L: [number, number, number] = [dx * reach * 0.9 - tx * wTop, hFan * 0.9, dz * reach * 0.9 - tz * wTop]
    const p2C: [number, number, number] = [dx * reach * 1.05, hFan, dz * reach * 1.05]
    const p2R: [number, number, number] = [dx * reach * 0.9 + tx * wTop, hFan * 0.9, dz * reach * 0.9 + tz * wTop]
    const s0: [number, number, number] = [0, ph, 0]
    const s1: [number, number, number] = [hFan * 0.52, ph, 0.14]
    const s2: [number, number, number] = [hFan, ph, 0.34]
    // The blade's edges are -1 and 1 across, its middle 0: the vein runs from the foot to the tip.
    const L1 = acr(s1, -1), R1 = acr(s1, 1), L2 = acr(s2, -1), C2 = acr(s2, 0), R2 = acr(s2, 1)
    pushTri(pos, nor, col, surf, p0[0], p0[1], p0[2], cDark, s0, p1R[0], p1R[1], p1R[2], cMid, R1, p1L[0], p1L[1], p1L[2], cMid, L1)
    pushTri(pos, nor, col, surf, p1L[0], p1L[1], p1L[2], cMid, L1, p1R[0], p1R[1], p1R[2], cMid, R1, p2C[0], p2C[1], p2C[2], cLight, C2)
    pushTri(pos, nor, col, surf, p1L[0], p1L[1], p1L[2], cMid, L1, p2C[0], p2C[1], p2C[2], cLight, C2, p2L[0], p2L[1], p2L[2], cLight, L2)
    pushTri(pos, nor, col, surf, p1R[0], p1R[1], p1R[2], cMid, R1, p2R[0], p2R[1], p2R[2], cLight, R2, p2C[0], p2C[1], p2C[2], cLight, C2)
  }

  return {
    pos: new Float32Array(pos),
    nor: new Float32Array(nor),
    col: new Float32Array(col),
    surf: new Float32Array(surf),
  }
}

/**
 * Floats a vertex of a fish (`fishSurf`): how far it bends with the swimming wave (0 at the
 * nose, 1 at the tip of the tail); 0 at the nose to 1 at the tip of the tail; on the body -1 at
 * the belly to 1 on the back, on a fin 0 at its root to 1 at its free edge; and 0 body, 1 fin.
 */
const FISH_SURF = 4

/**
 * One fish, nose at +z, about 0.83 m long before scale (half to all of that in the sea): a
 * slim welded spindle with smooth normals all the way round (deepest two fifths of the way
 * back, narrowing to a slim tail stalk, the back a little narrower than the belly) and five
 * small thin fins that are curved sheets with rounded ends, not triangles: a shallow-forked
 * tail, a low swept dorsal, an anal fin and a pair of pectorals. Dark on the back, silver on
 * the flank and pale under the belly, the colours running into each other. About 260 vertices
 * and 350 triangles; there is no flat facet on it (docs/ART-STYLE.md, section 4).
 */
function buildFishBase(): IndexedBase {
  const pos: number[] = [], col: number[] = [], surf: number[] = [], index: number[] = []
  const NOSE = 0.42, STALK = -0.3, TIP = -0.41, RINGS = 10, SEG = 10
  const back: RGB3 = [0.07, 0.2, 0.32], flank: RGB3 = [0.42, 0.55, 0.64], belly: RGB3 = [0.78, 0.83, 0.86]
  const finRoot: RGB3 = [0.16, 0.32, 0.42], finEdge: RGB3 = [0.4, 0.6, 0.7]
  const ease = (a: number, b: number, x: number): number => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
  const blend = (a: RGB3, b: RGB3, t: number): RGB3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
  const tailward = (z: number): number => (NOSE - z) / (NOSE - TIP)
  /** 0 at the nose and the stalk, 1 at the deepest part of the body. */
  const girth = (t: number): number => Math.sin(Math.PI * t ** 0.76) ** 0.9
  const halfHeight = (t: number): number => 0.082 * girth(t) + 0.02 * t * t
  const halfWidth = (t: number): number => 0.047 * girth(t) + 0.009 * t
  const centreY = (t: number): number => -0.008 * girth(t)
  /** `t` (0 nose, 1 stalk) for a place along the body. */
  const along = (z: number): number => Math.max(0, Math.min(1, (NOSE - z) / (NOSE - STALK)))
  const put = (x: number, y: number, z: number, c: RGB3, height: number, fin: number): number => {
    pos.push(x, y, z)
    col.push(c[0], c[1], c[2])
    const u = tailward(z)
    surf.push(u * u, u, height, fin)
    return pos.length / 3 - 1
  }

  // The body: a point at the nose, rings back to the stalk, a point closing it.
  const nose = put(0, 0, NOSE, flank, 0, 0)
  for (let i = 1; i <= RINGS; i++) {
    const t = i / RINGS, z = NOSE + (STALK - NOSE) * t
    for (let k = 0; k < SEG; k++) {
      // From the back round to the belly and up the other flank.
      const a = (k / SEG) * Math.PI * 2, up = Math.cos(a)
      const c = up > 0 ? blend(flank, back, ease(0.05, 0.85, up)) : blend(flank, belly, ease(0, 0.75, -up))
      put(Math.sin(a) * halfWidth(t) * (1 - 0.14 * up), centreY(t) + up * halfHeight(t), z, c, up, 0)
    }
  }
  const end = put(0, centreY(1), STALK - 0.012, flank, 0, 0)
  const ring = (i: number, k: number): number => nose + 1 + (i - 1) * SEG + (k % SEG)
  for (let k = 0; k < SEG; k++) {
    index.push(nose, ring(1, k + 1), ring(1, k))
    for (let i = 1; i < RINGS; i++) index.push(ring(i, k), ring(i + 1, k + 1), ring(i + 1, k), ring(i, k), ring(i, k + 1), ring(i + 1, k + 1))
    index.push(ring(RINGS, k), ring(RINGS, k + 1), end)
  }

  /** A fin: a sheet of (nu + 1) by (nv + 1) vertices, `at(u, v)` its place, v 0 at the root and 1 at the free edge. */
  const sheet = (nu: number, nv: number, at: (u: number, v: number) => readonly [number, number, number]): void => {
    const first = pos.length / 3
    for (let a = 0; a <= nu; a++) for (let b = 0; b <= nv; b++) {
      const v = b / nv, [x, y, z] = at(a / nu, v)
      put(x, y, z, blend(finRoot, finEdge, v), v, 1)
    }
    for (let a = 0; a < nu; a++) for (let b = 0; b < nv; b++) {
      const p0 = first + a * (nv + 1) + b, p1 = p0 + nv + 1
      index.push(p0, p1, p0 + 1, p0 + 1, p1, p1 + 1)
    }
  }
  // The tail: a shallow fork, each lobe a little longer than the notch between them and
  // rounded off at its end, fanning out as it runs back.
  sheet(8, 3, (u, v) => {
    const lobe = u * 2 - 1, a = Math.abs(lobe)
    return [0, centreY(1) + lobe * (0.018 + 0.092 * v ** 0.7), STALK + 0.02 - v * (0.085 + 0.1 * a ** 1.4) * (1 - 0.3 * a ** 6)]
  })
  // The dorsal fin: highest a third of the way along its root, swept back.
  sheet(6, 2, (u, v) => {
    const z = 0.1 - 0.27 * u, t = along(z)
    return [0, centreY(t) + halfHeight(t) - 0.01 + v * 0.052 * Math.sin(Math.PI * u ** 0.7) ** 0.8, z - v * 0.05]
  })
  // The anal fin, under the tail stalk.
  sheet(4, 2, (u, v) => {
    const z = -0.07 - 0.15 * u, t = along(z)
    return [0, centreY(t) - halfHeight(t) + 0.008 - v * 0.036 * Math.sin(Math.PI * u ** 0.75) ** 0.8, z - v * 0.035]
  })
  // The pectorals: a leaf each side, out, back and a little down from behind the gills.
  for (const side of [-1, 1] as const) {
    sheet(3, 3, (u, v) => {
      const z = 0.2 - 0.06 * u, t = along(z), reach = 0.085 * v * (1 - 1.6 * (u - 0.5) ** 2)
      const chord = (u - 0.5) * 0.06 * v * (1 - 0.6 * v * v)
      return [side * (halfWidth(t) * 0.9 + reach * 0.76), centreY(t) - 0.03 - reach * 0.3 + chord, z - reach * 0.58]
    })
  }

  // One welded skin and five curved sheets: normals averaged at every vertex. The body is wound
  // outward; a fin is seen from both sides.
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setIndex(index)
  g.computeVertexNormals()
  const nor = (g.getAttribute('normal').array as Float32Array).slice()
  g.dispose()
  return { pos: new Float32Array(pos), nor, col: new Float32Array(col), surf: new Float32Array(surf), index: new Uint16Array(index) }
}

/**
 * Luminous sea-pen & pearl-lantern plume clump (3 gracefully arcing feathery stalks carrying
 * pearl lantern bulbs) in unit height (0..1 before `height` scale). A pulse climbs each stalk's
 * vein and the pearls answer it as it passes (`veinGlow`, chorus).
 */
function buildLanternPlumeBase(): IndexedBase {
  const pos: number[] = [], nor: number[] = [], col: number[] = [], surf: number[] = []
  const cBase: [number, number, number] = [0.22, 0.28, 0.34]
  const cMid: [number, number, number] = [0.68, 0.84, 0.88]
  const cTip: [number, number, number] = [0.96, 1.0, 0.98]

  const heights = [1.0, 0.8, 0.62]
  const angles = [0.2, 2.3, 4.4]
  const SEGS = 6

  for (let pi = 0; pi < heights.length; pi++) {
    const hCap = heights[pi]
    const ang = angles[pi]
    const phase = pi * 2.1
    const dx = Math.cos(ang), dz = Math.sin(ang)
    const sx = -dz, sz = dx
    const ox = dx * (pi === 0 ? 0.06 : 0.18)
    const oz = dz * (pi === 0 ? 0.06 : 0.18)
    const lean = pi === 0 ? 0.24 : 0.42

    let px = ox, py = -0.12, pz = oz
    for (let k = 1; k <= SEGS; k++) {
      const f = k / SEGS
      const f0 = (k - 1) / SEGS
      const nx = ox + dx * lean * Math.sin(f * Math.PI * 0.72) + sx * Math.sin(f * 3.1 + phase) * 0.06
      const nz = oz + dz * lean * Math.sin(f * Math.PI * 0.72) + sz * Math.sin(f * 3.1 + phase) * 0.06
      const ny = -0.12 + f * (hCap + 0.12)
      const w0 = 0.055 * (1 - 0.5 * f0)
      const w1 = 0.055 * (1 - 0.5 * f)
      const s0: [number, number, number] = [Math.max(0, py), phase + f0 * 3.6, 0.08 + f0 * 0.3]
      const s1: [number, number, number] = [Math.max(0, Math.min(1, ny)), phase + f * 3.6, 0.12 + f * 0.38]
      const c0 = k <= 2 ? cBase : cMid
      const c1 = k >= 5 ? cTip : cMid
      pushTri(pos, nor, col, surf,
        px - sx * w0, py, pz - sz * w0, c0, acr(s0, -1),
        px + sx * w0, py, pz + sz * w0, c0, acr(s0, 1),
        nx + sx * w1, ny, nz + sz * w1, c1, acr(s1, 1))
      pushTri(pos, nor, col, surf,
        px - sx * w0, py, pz - sz * w0, c0, acr(s0, -1),
        nx + sx * w1, ny, nz + sz * w1, c1, acr(s1, 1),
        nx - sx * w1, ny, nz - sz * w1, c1, acr(s1, -1))

      // Paired glowing pinnate feather barbs & hanging pearl lantern bulbs.
      if (k >= 2 && k <= 5) {
        const reach = 0.22 + 0.14 * Math.sin(f * Math.PI)
        const sTip: [number, number, number] = [Math.min(1, Math.max(0, ny + 0.04)), phase + f * 3.8 + 0.5, 0.65]
        for (const sideSign of [-1, 1] as const) {
          const bx = nx + sx * reach * sideSign + dx * 0.08
          const bz = nz + sz * reach * sideSign + dz * 0.08
          const by = ny + 0.045
          pushTri(pos, nor, col, surf,
            nx, ny - 0.03, nz, cMid, acr(s1, -1),
            nx, ny + 0.03, nz, cTip, acr(s1, 1),
            bx, by, bz, cTip, sTip)
          if ((k + (sideSign > 0 ? 1 : 0)) % 2 === 0) {
            addBulbOctahedron(pos, nor, col, surf, bx, by - 0.015, bz, 0.068, 0.036, 0.068, sTip[0], sTip[1] + 0.4, 0.96)
          }
        }
      }
      px = nx; py = ny; pz = nz
    }
    addBulbOctahedron(pos, nor, col, surf, px, py + 0.012, pz, 0.095, 0.045, 0.095, hCap, phase + 4.4, 1.0)
  }

  return {
    pos: new Float32Array(pos),
    nor: new Float32Array(nor),
    col: new Float32Array(col),
    surf: new Float32Array(surf),
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any
/** What a plant's glow is built from (`createFloraMaterial`). */
interface FloraGlowParts {
  /** The plant's own glow colour. */
  color: N
  /** `floraSurf`: see FLORA_SURF. */
  surf: N
  /** Radians: this plant's own phase. */
  plant: N
  /** The angle its sway is at. */
  sway: N
  /** 0..1.25: how stirred the water round it is by a vehicle's wake. */
  flare: N
}

interface PatchEntry {
  mesh: THREE.Mesh
  sphere: THREE.Sphere
  fullCount: number
  shown: number
  isCobble: boolean
  maxY: number
  /** Kelp only: the same plants drawn in full detail when near the camera. See `sortDetail`. */
  shoal?: { fish: SeabedFishItem[]; offsets: THREE.InstancedBufferAttribute; displaced: boolean }
  detail?: PatchDetail
}

/** Per-plant values of a patch of plants, in the order they were planted. */
interface PlantArrays { origins: Float32Array; spins: Float32Array; tints: Float32Array; glows: Float32Array }

/** Copy plant `i` from `src` into slot `k` of `to`, setting fade share in `spins[k*4+3]`. */
function copyFloraPlant(src: PlantArrays, to: PlantArrays, k: number, i: number, share: number): void {
  const k4 = k * 4, i4 = i * 4
  to.origins[k4] = src.origins[i4]
  to.origins[k4 + 1] = src.origins[i4 + 1]
  to.origins[k4 + 2] = src.origins[i4 + 2]
  to.origins[k4 + 3] = src.origins[i4 + 3]
  to.spins[k4] = src.spins[i4]
  to.spins[k4 + 1] = src.spins[i4 + 1]
  to.spins[k4 + 2] = src.spins[i4 + 2]
  to.spins[k4 + 3] = share
  const k3 = k * 3, i3 = i * 3
  to.tints[k3] = src.tints[i3]
  to.tints[k3 + 1] = src.tints[i3 + 1]
  to.tints[k3 + 2] = src.tints[i3 + 2]
  to.glows[k3] = src.glows[i3]
  to.glows[k3 + 1] = src.glows[i3 + 1]
  to.glows[k3 + 2] = src.glows[i3 + 2]
}

/**
 * A kelp patch in two forms. `mesh` draws the plants near the camera in full detail; the
 * patch's own mesh draws the rest plain. `source` is every plant as planted; the two meshes
 * each hold a copy and are dealt their share of it as the camera moves.
 */
interface PatchDetail {
  mesh: THREE.Mesh
  source: PlantArrays
  near: PlantArrays
  far: PlantArrays
  /** Whether any plant is in the near mesh now, so a patch far from the camera is left alone. */
  dealt: boolean
  /** 1 for each plant now in its full form: it keeps it a little past the detail distance (KELP_LOD_HOLD). */
  full: Uint8Array
  /** Last dealt state so unchanged frames skip rewriting and re-uploading all 8 GPU buffers. */
  lastShown: number
  lastReach: number
  lastBand: number
  lastHold: number
  lastCx: number
  lastCy: number
  lastCz: number
  lastNearCount: number
  lastFarCount: number
  /** Squared minimum distance from any plant to its LOD flip boundary at lastCx/Cy/Cz (triangle-inequality skip). */
  minEdgeSq: number
}

/** Transform the radial XZ offset into a forward sweep with its lateral component intact. */
export function setFrondParting(matrix: THREE.Matrix3, vx: number, vz: number): void {
  const speed = Math.sqrt(vx * vx + vz * vz)
  const strength = Math.min(1, speed)
  const x = speed > 0 ? vx / speed : 0, z = speed > 0 ? vz / speed : 0
  // Remove the along-travel part of the radial push and replace it with forward motion.
  const cross = -strength * x * z
  matrix.set(1 - strength * x * x, cross, strength * x,
    cross, 1 - strength * z * z, strength * z, 0, 0, 1)
}

/** A coordinate brought into the world's own tile, and the short way between two of them. */
const wrapCoordOf = (v: number, size: number): number => (v >= -size * 0.5 && v < size * 0.5 ? v : v - Math.round(v / size) * size)
const nearDelta = (d: number, size: number): number => d - Math.round(d / size) * size

interface FloraSpeciesParams {
  readonly params: THREE.Vector4
  readonly glow: THREE.Vector4
  readonly metalness: number
}

const FLORA_SPECIES = {
  grass: {
    params: new THREE.Vector4(1.45, 0.28, 1.8, 0.72),
    glow: new THREE.Vector4(0, 0, 1, 0),
    metalness: 0.02,
  },
  kelp: {
    params: new THREE.Vector4(1.05, 0.14, 3.6, 0.62),
    glow: new THREE.Vector4(5, 0, 0, 1),
    metalness: 0.04,
  },
  seaweed: {
    params: new THREE.Vector4(1.65, 0.22, 2.2, 0.56),
    glow: new THREE.Vector4(4, 0, 0, 0),
    metalness: 0.04,
  },
  lantern: {
    params: new THREE.Vector4(1.42, 0.19, 2.8, 0.42),
    glow: new THREE.Vector4(6, 1, 0, 0),
    metalness: 0.04,
  },
} as const satisfies Record<string, FloraSpeciesParams>

/**
 * Deterministic per-patch Fisher-Yates shuffle (#600).
 *
 * `buildSeabedLifeLayout` emits seabed props in row-major north-to-south (`cz`, then `cx`) order.
 * Because `SeabedLife.update` applies `water.seabedLife` density (< 1 on Medium/High/Phone) by
 * taking the first `round(fullCount * density)` instances per 8x8 patch, an unshuffled bucket
 * wipes the southern `(1 - density)` strip of every 256 m patch completely bare and creates a
 * straight-line wall at the next patch's northern border. Shuffling each bucket once with a
 * deterministic seed thins every grove uniformly while preserving 1:1 collider/shaft/draw parity.
 */
function bucketizePatch<T extends { x: number; z: number }>(
  items: readonly T[],
  patchIdx: (x: number, z: number) => number,
  seed: number,
): T[][] {
  const buckets: (T | null)[][] = Array.from({ length: PATCHES * PATCHES }, () => [])
  // Shaped ground: the shuffle is over what was laid, so losing one plant does not change which of the others are drawn.
  const shaped = laidAs.get(items), laid = shaped?.laid ?? items, now = (shaped?.now ?? items) as readonly (T | null)[]
  for (let i = 0; i < laid.length; i++) buckets[patchIdx(laid[i].x, laid[i].z)].push(now[i])
  for (let b = 0; b < buckets.length; b++) {
    const list = buckets[b]
    let s = (seed ^ Math.imul(b + 1, 0x9e3779b1)) >>> 0
    for (let i = list.length - 1; i > 0; i--) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0
      const j = s % (i + 1)
      const tmp = list[i]
      list[i] = list[j]
      list[j] = tmp
    }
  }
  return buckets.map(list => list.filter(item => item !== null))
}

export class SeabedLife implements System {
  sites: ThermalVent[] = []
  private readonly chimneys: Chimneys
  private readonly ventFauna: VentFauna
  // The solid chimneys and their lift stay live. Only their four decorative
  // meshes can wait, outside even the desktop exit radius (#1647).
  private ventDistance(eye: { x: number; z: number }): number {
    let metres = Infinity
    for (const site of this.sites) {
      metres = Math.min(metres, wrapDistance(eye.x, eye.z, site.x, site.z, this.sampler.data.size))
    }
    return metres
  }

  private readonly farVents = new FarGroup('Vent fauna', () => this.ventFauna.precompileMeshes(),
    eye => this.ventDistance(eye), eye => this.ventDistance(eye) <= VENT_ENTER_DIST_DESKTOP + VENT_HYSTERESIS,
    'hidden', VENT_ENTER_DIST_DESKTOP + VENT_HYSTERESIS)

  farGroups(): FarGroup[] {
    return this.built && this.sites.length && thermalVents.value > 0 ? [this.farVents] : []
  }

  private fishSpeed = 0
  private swimClock = 0
  private readonly schoolBeam = new THREE.Vector4()
  private readonly separation = new THREE.Vector2()

  ventAcceleration(x: number, y: number, z: number): number {
    if (!thermalVents.value || y >= this.builtSea) return 0
    const size = this.sampler.data.size, half = size * 0.5, invSize = 1 / size
    const depth = this.builtSea - y
    const sites = this.sites
    for (let i = 0; i < sites.length; i++) {
      const site = sites[i]
      const aboveBed = y - site.y
      if (!(aboveBed > 0 && aboveBed < 12)) continue
      let dx = site.x - x
      if (dx > half || dx < -half) dx -= size * Math.round(dx * invSize)
      if (dx >= 3 || dx <= -3) continue
      let dz = site.z - z
      if (dz > half || dz < -half) dz -= size * Math.round(dz * invSize)
      if (dz >= 3 || dz <= -3) continue
      const lift = ventLift(dx, dz, aboveBed, depth)
      if (lift) return lift
    }
    return 0
  }

  private kelp: SeabedKelpItem[] = []
  private readonly holdfasts = new Map<SeabedKelpItem, RAPIER.Collider>()

  /** True when any seabed kelp plant (including swaying crown fronds) overlaps `(x, z, r)` (#1259). */
  kelpWithin(x: number, z: number, r: number): boolean {
    if (!this.kelp.length) return false
    const size = this.sampler.data.size
    for (let i = 0; i < this.kelp.length; i++) {
      const k = this.kelp[i]
      const reach = r + k.girth + 1.6
      const dx = size ? wrapDelta(x, k.x, size) : k.x - x
      const dz = size ? wrapDelta(z, k.z, size) : k.z - z
      if (dx * dx + dz * dz < reach * reach) return true
    }
    return false
  }
  private readonly visibleFrom = new Map<SeabedKelpItem, number>()
  private lastDensity = -1
  private lastFlexible = false
  private lastRooted = false
  private anchorX = Infinity
  private anchorZ = Infinity
  private readonly colPos = { x: 0, y: 0, z: 0 }

  /** What is moving through the sea since the last frame, by body: each hull is pressed into the wake (seaWake.ts). */
  private readonly movers = new Map<number, WakeMover>()
  private readonly moverList: WakeMover[] = []
  /** Seconds since each mover was last told of: physics steps and drawn frames do not come one for one. */
  private readonly told = new Map<number, number>()
  private readonly spare: WakeMover[] = []
  private static readonly PLAYER = -1
  private readonly aim = new THREE.Vector3()
  private readonly turn = new THREE.Quaternion()

  /**
   * Tell the sea's plants a vehicle is among them (issue 465): the player's, a bot's or another
   * player's. Its hull's own length, width and height are pressed into the wake, so plants part
   * round its sides and sway when it has gone. Call it once a frame or once a step for each
   * vehicle; `interact` calls it for the body it is given. It moves nothing.
   */
  addMover(body: RAPIER.RigidBody): void {
    // The preview off (water.plantWake): the player's own point is the only mover, as it was.
    if (!(waterPlantWake.value > 0) || !body.isValid()) return
    const p = body.translation(), v = body.linvel(), hull = hullOf(body)
    if (!Number.isFinite(p.x + p.y + p.z + v.x + v.y + v.z)) return
    // Only what is in the water, or just over it.
    if (p.y - hull.halfHeight > this.builtSea + 0.5) { this.movers.delete(body.handle); this.told.delete(body.handle); return }
    const size = this.sampler.data.size
    const r = body.rotation()
    const nose = this.aim.set(0, 0, -1).applyQuaternion(this.turn.set(r.x, r.y, r.z, r.w))
    this.setMover(body.handle, wrapCoordOf(p.x, size), p.y, wrapCoordOf(p.z, size), v.x, v.y, v.z, nose.x, nose.z, hull.halfLength, hull.halfWidth, hull.halfHeight)
    // The player's own body stands in for the point `setVehicle` gave.
    const own = this.movers.get(SeabedLife.PLAYER)
    if (own && Math.abs(own.y - p.y) < 2 && Math.hypot(nearDelta(own.x - p.x, size), nearDelta(own.z - p.z, size)) < 2) this.movers.delete(SeabedLife.PLAYER)
  }

  private setMover(key: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, fx: number, fz: number, halfLength: number, halfWidth: number, halfHeight: number): void {
    let m = this.movers.get(key)
    if (!m) { m = this.spare.pop() ?? { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, fx: 0, fz: -1, halfLength: 2, halfWidth: 1, halfHeight: 1, w: 1 }; this.movers.set(key, m) }
    m.x = x; m.y = y; m.z = z; m.vx = vx; m.vy = vy; m.vz = vz; m.fx = fx; m.fz = fz
    m.halfLength = halfLength; m.halfWidth = halfWidth; m.halfHeight = halfHeight; m.w = 1
    this.told.set(key, 0)
  }

  /** Press this frame's movers into the wake and let it swing. */
  private stirWake(dt: number): void {
    const list = this.moverList
    list.length = 0
    for (const m of this.movers.values()) list.push(m)
    const c = this.camera?.position, own = this.movers.get(SeabedLife.PLAYER) ?? list[0]
    const cx = c ? c.x : own ? own.x : 0, cz = c ? c.z : own ? own.z : 0
    seaWake.update(dt, cx, cz, list, list.length, waterFrondBend.value, waterPlantWake.value > 0)
    // A mover is told of again each step it is there: one not heard of for a tenth of a second has left.
    for (const [key, m] of this.movers) {
      const age = (this.told.get(key) ?? 0) + (dt > 0 ? dt : 0)
      if (age > 0.1) { this.movers.delete(key); this.told.delete(key); this.spare.push(m) } else this.told.set(key, age)
    }
  }

  /**
   * A burst in the water (issue 465): a plasma bolt landing, a charge going off. Plants within
   * `radius` metres are thrown out from it and sway back, and the life there is stirred into
   * light. `strength` about 0..2. Nothing above the sea, and nothing for a number that is not one.
   * The seabed and the reef share one wake: call this, not the reef's as well.
   */
  applyRadialBlast(at: { x: number; y: number; z: number }, radius: number, strength: number): void {
    if (!(waterPlantWake.value > 0) || !Number.isFinite(at.x + at.y + at.z + radius + strength) || !(radius > 0) || at.y > this.builtSea + radius * 0.5) return
    const size = this.sampler.data.size, x = wrapCoordOf(at.x, size), z = wrapCoordOf(at.z, size)
    const flash = Math.min(1, Math.abs(strength))
    if (seaWake.blast(x, at.y, z, radius, strength) > 0) exciteBioGlow(x, at.y, z, flash)
    emitFaunaFlash(x, at.y, z, flash, 0.7)
  }

  /**
   * A gust through the water from `origin` along `dir`, inside a cone (a thruster's wash, the
   * Yoink's pull with a negative `strength`): plants in it are swept along it, or drawn back
   * toward its origin, and sway when it stops.
   */
  applyConeGust(origin: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, range: number, cosHalfAngle: number, strength: number): void {
    if (!(waterPlantWake.value > 0) || !Number.isFinite(origin.x + origin.y + origin.z + dir.x + dir.y + dir.z + range + cosHalfAngle + strength) || !(range > 0) || origin.y > this.builtSea + range * 0.5) return
    const size = this.sampler.data.size
    seaWake.gust(wrapCoordOf(origin.x, size), origin.y, wrapCoordOf(origin.z, size), dir.x, dir.z, range, cosHalfAngle, strength)
  }

  /** A push at one point along `dir`: a laser's strike, a grapple's hook taking hold. With no level direction it is a small burst. */
  impulseAt(point: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, strength: number): void {
    if (!(waterPlantWake.value > 0) || !Number.isFinite(point.x + point.y + point.z + dir.x + dir.y + dir.z + strength) || point.y > this.builtSea + 2) return
    const size = this.sampler.data.size, x = wrapCoordOf(point.x, size), z = wrapCoordOf(point.z, size)
    const flash = Math.min(1, Math.abs(strength) * 0.6)
    if (seaWake.impulse(x, point.y, z, dir.x, dir.z, strength) > 0) exciteBioGlow(x, point.y, z, flash)
    emitFaunaFlash(x, point.y, z, flash, 0.55)
  }

  interact(body: RAPIER.RigidBody, dt: number): void {
    this.addMover(body)
    // Flexible shafts (issue 417, seaShaft.ts): kelp, seaweed and plumes at any height. With the
    // setting at 0 the sea is as shipped: kelp's own resistance below.
    const rooted = waterRootedContact.value > 0
    const flexible = waterShaftContact.value
    if (flexible > 0 && this.shafts) {
      if (body.translation().y <= this.builtSea + 1.5) this.shafts.step(body, dt, flexible, Math.max(0, Math.min(1, waterSeabedLife.value)), rooted, this.pressShaft)
      return
    }
    if (rooted || this.holdfasts.size === 0) return
    const p = body.translation()
    // Kelp grows strictly below builtSea: skip linvel and holdfast scans on dry land or above surface.
    if (p.y > this.builtSea + 1.5) return
    const size = this.sampler.data.size, half = size * 0.5, invSize = 1 / size
    let v: { x: number; y: number; z: number } | null = null
    for (const plant of this.holdfasts.keys()) {
      if (p.y < plant.y || p.y > plant.y + plant.height + 1) continue
      const radius = 0.5 * plant.girth
      const maxR = radius + 8
      let dx = p.x - plant.x
      if (dx > half || dx < -half) dx -= size * Math.round(dx * invSize)
      if (dx > maxR || dx < -maxR) continue
      let dz = p.z - plant.z
      if (dz > half || dz < -half) dz -= size * Math.round(dz * invSize)
      if (dz > maxR || dz < -maxR || dx * dx + dz * dz > maxR * maxR) continue
      if (!v) v = body.linvel()
      const force = vehicleContact(body, SceneryCatalog.kelp.parts.stipes, plant.girth, dx, dz, radius, v.x, v.z, dt)
      if (force) applyContact(body, force)
    }
  }

  private readonly pressShaft = (x: number, y: number, z: number, dx: number, dz: number, load: number, keel: number): void => {
    seaWake.contact(x, y, z, dx, dz, load, keel)
  }

  /** Step hydrothermal vent tube-worm jointed springs for every nearby vehicle (issue 710). */
  stepSprings(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[]): void {
    this.ventFauna.stepSprings(body, dt, extraBodies)
  }

  /** Active seabed spring flora (hydrothermal tube worms) for gear, blasts, gusts and the grapple. */
  get floraSprings(): SpringFlora | undefined {
    return this.ventFauna.floraSprings
  }

  syncColliders(px: number, pz: number): void {
    this.lastSyncX = px
    this.lastSyncZ = pz
    if (!this.built) return
    const density = Math.max(0, Math.min(1, waterSeabedLife.value))
    const dpx = px - this.anchorX, dpz = pz - this.anchorZ
    const flexible = waterShaftContact.value > 0
    const rooted = waterRootedContact.value > 0
    if (rooted !== this.lastRooted) {
      this.lastRooted = rooted
      this.lastDensity = -1
      if (this.world) for (const collider of this.holdfasts.values()) this.world.removeCollider(collider, true)
      this.holdfasts.clear()
    }
    if (flexible !== this.lastFlexible) { this.lastFlexible = flexible; this.lastDensity = -1 }
    if (flexible && !rooted) {
      if (this.world) for (const collider of this.holdfasts.values()) this.world.removeCollider(collider, true)
      this.holdfasts.clear()
      return
    }
    if (!this.world || (density === this.lastDensity && dpx * dpx + dpz * dpz < 144)) return
    this.lastDensity = density
    this.anchorX = px
    this.anchorZ = pz
    const size = this.sampler.data.size
    const half = size * 0.5
    const invSize = 1 / size
    const colPos = this.colPos
    // 1. Prune active kelp holdfasts that moved outside 65 m or below active density.
    for (const [plant, existing] of this.holdfasts) {
      let dx = plant.x - px, dz = plant.z - pz
      if (dx > half || dx < -half) dx -= size * Math.round(dx * invSize)
      if (dz > half || dz < -half) dz -= size * Math.round(dz * invSize)
      if (density < this.visibleFrom.get(plant)! || dx * dx + dz * dz > 4225) {
        this.world.removeCollider(existing, true)
        this.holdfasts.delete(plant)
      }
    }
    if (!this.kelpBuckets.length) return
    const invCell = PATCHES / size
    let minIx = Math.floor((px - 65 + half) * invCell)
    let maxIx = Math.floor((px + 65 + half) * invCell)
    let minIz = Math.floor((pz - 65 + half) * invCell)
    let maxIz = Math.floor((pz + 65 + half) * invCell)
    if (maxIx - minIx >= PATCHES) { minIx = 0; maxIx = PATCHES - 1 }
    if (maxIz - minIz >= PATCHES) { minIz = 0; maxIz = PATCHES - 1 }
    // 2. Scan only the 1-4 spatial buckets overlapping the 65 m radius.
    for (let iz = minIz; iz <= maxIz; iz++) {
      const wz = ((iz % PATCHES) + PATCHES) % PATCHES
      const row = wz * PATCHES
      for (let ix = minIx; ix <= maxIx; ix++) {
        const wx = ((ix % PATCHES) + PATCHES) % PATCHES
        const bucket = this.kelpBuckets[row + wx]
        for (let b = 0; b < bucket.length; b++) {
          const plant = bucket[b]
          if (density < this.visibleFrom.get(plant)!) continue
          let dx = plant.x - px, dz = plant.z - pz
          if (dx > half || dx < -half) dx -= size * Math.round(dx * invSize)
          if (dz > half || dz < -half) dz -= size * Math.round(dz * invSize)
          if (dx * dx + dz * dz > 4225) continue
          const x = px + dx, z = pz + dz
          const existing = this.holdfasts.get(plant)
          const radius = 0.25 * plant.girth
          const halfH = Math.max(0, 0.08 * plant.height - radius / 2)
          const y = rooted ? plant.y : plant.y + halfH
          if (existing) {
            const old = existing.translation()
            if (Math.abs(old.x - x) > 0.01 || Math.abs(old.z - z) > 0.01) {
              colPos.x = x; colPos.y = y; colPos.z = z
              existing.setTranslation(colPos)
            }
          } else {
            const desc = rooted
              ? RAPIER.ColliderDesc.trimesh(kelpFootVertices(plant.height, plant.girth, plant.yaw), KELP_FOOT_INDICES, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
              : RAPIER.ColliderDesc.capsule(halfH, radius)
            desc.setTranslation(x, y, z).setFriction(0.2).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
            this.holdfasts.set(plant, this.world.createCollider(desc))
          }
        }
      }
    }
  }
  private kelpBuckets: SeabedKelpItem[][] = []
  /** Every tall plant's shaft, for a vehicle to brush (seaShaft.ts). */
  private shafts: SeaShafts | null = null

  private readonly group = new THREE.Group()
  private cobbleGeo: THREE.BufferGeometry | null = null
  private grassBase: IndexedBase | null = null
  private kelpForms: ReturnType<typeof buildKelpForms> | null = null
  /**
   * One vertex buffer a kelp form, shared by every patch that draws it: under 1 MB for the
   * whole sea, where a copy a patch was 0.5 MB each (0.9 MB with the morph) for up to 64
   * patches. Kept for this object's life and used again by the next world's patches.
   *
   * three frees a buffer on the GPU when a geometry using it is disposed, whoever else uses
   * it, and makes it again when it is next drawn. So kelp patches are only ever disposed all
   * together (`clear`), before a new world's are made: no patch is drawn from a buffer another
   * patch's disposal took away, and nothing is uploaded twice.
   */
  private readonly floraBuffers = new Map<IndexedBase, { buffer: THREE.InterleavedBuffer; index: THREE.BufferAttribute }>()
  private floraBuffer(shape: IndexedBase): { buffer: THREE.InterleavedBuffer; index: THREE.BufferAttribute } {
    let entry = this.floraBuffers.get(shape)
    if (!entry) {
      const packed = floraIndexed(shape)
      entry = {
        buffer: new THREE.InterleavedBuffer(packed.data, FLORA_STRIDE),
        index: new THREE.BufferAttribute(packed.index, 1),
      }
      this.floraBuffers.set(shape, entry)
    }
    return entry
  }
  private kelpBase: IndexedBase | null = null
  private kelpDetailBase: IndexedBase | null = null
  private seaweedBase: IndexedBase | null = null
  private lanternBase: IndexedBase | null = null
  private fishBase: IndexedBase | null = null

  /** Lazily build seabed base geometries only on worlds that actually plant seabed items (#151). */
  private *baseShapeSteps(): Generator<SliceStep, void> {
    if (this.cobbleGeo) return
    this.grassBase = buildSeagrassBase()
    this.kelpForms = yield* buildKelpFormsSteps()
    this.kelpBase = this.kelpForms.plain
    this.kelpDetailBase = this.kelpForms.full
    yield
    this.seaweedBase = buildSeaweedBase()
    this.lanternBase = buildLanternPlumeBase()
    // Last: with this one, all of them are there.
    this.cobbleGeo = buildCobbleGeometry()
  }
  private readonly cobbleMat: THREE.MeshStandardNodeMaterial
  /** Single shared material across grass, kelp, seaweed, and lantern plumes (species params read per mesh). */
  private readonly floraMat: THREE.MeshStandardNodeMaterial
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private kelpFadeOpacity: any = null
  private kelpFadeActive = false
  private readonly fishUniforms
  private plainFishMat?: THREE.MeshStandardNodeMaterial
  private reefFishMat?: THREE.MeshStandardNodeMaterial
  private reefMap?: THREE.DataTexture
  private paint?: Generator<void>
  private reefSchools: ReefSchools[] = []
  private readonly vehicleTravel = new THREE.Matrix3()
  private readonly vehicleVec = new THREE.Vector4(1e6, 1e6, 1e6, 0)
  private worldSizeVal = 2048
  private patches: PatchEntry[] = []
  private shoalPatches: PatchEntry[] = []
  private patchHorizonBase: number[] = []
  private patchTopAngleR = 0
  private cullDirty = true
  private cullDensity = NaN
  private cullCx = NaN
  private cullCy = NaN
  private cullCz = NaN
  private cullSea = NaN
  private cullClarity = NaN
  private cullMaxDist = NaN
  private cullKelpReach = NaN
  private cullKelpHold = NaN
  private cullKelpBand = NaN
  private cullHx = NaN
  private cullHz = NaN
  private cullHR = NaN
  private cullEyeMargin = NaN
  private readonly frustum = new THREE.Frustum()
  private readonly projScreen = new THREE.Matrix4()
  private readonly cullSphere = new THREE.Sphere()
  private readonly lastCamMat = new Float64Array(16)
  private lastProj0 = NaN
  private lastCamQx = NaN
  private lastCamQy = NaN
  private lastCamQz = NaN
  private lastCamQw = NaN
  private readonly unregisterPrePassSkip: () => void
  private built = false
  private builtSea = NaN
  private builtSeaKind = -1
  private builtFrozen = false
  private lastSyncX = NaN
  private lastSyncZ = NaN
  private warmMeshes: THREE.Mesh[] = []
  private drawDistance = 240
  private disposed = false
  cobbleCount = 0
  grassCount = 0
  kelpCount = 0
  seaweedCount = 0
  lanternCount = 0
  fishCount = 0

  constructor(
    private readonly scene: THREE.Scene,
    private readonly sampler: HeightSampler,
    private readonly camera?: THREE.Camera,
    private readonly world?: RAPIER.World,
    /** The terrain's material: rooted plants take the bed's colour from it at their feet (terrain.vegBlend). */
    look: TerrainMaterial | null = null,
    deferInitialRebuild = false,
  ) {
    this.group.name = 'seabed-life'
    // The group never moves; its meshes keep their own matrices (matrixAutoUpdate false and
    // updateMatrix() when update() re-seats them across the wrap). With the scene's root static
    // too (Game.ts), the subtree is no longer recomputed in every scene render.
    this.group.matrixAutoUpdate = false
    this.unregisterPrePassSkip = registerPrePassSkip(scene, this.group)

    const worldSizeU = uniform(2048).setGroup(renderGroup).onRenderUpdate(() => this.worldSizeVal)
    const invWorldSizeU = uniform(1 / 2048).setGroup(renderGroup).onRenderUpdate(() => 1 / this.worldSizeVal)
    // Grass and fish keep their natural colours. The sea's emission returns on world changes.
    const marineGlowScale = () => !hasMarineEcosystem(sampler.data) ? 0 : Math.max(0, Math.min(2, waterKelpGlow.value))
    const kelpGlowU = uniform(marineGlowScale()).setGroup(renderGroup).onRenderUpdate(marineGlowScale)
    // Where the full kelp form starts and finishes its way to the plain one (metres from the
    // camera), and 1 while water.kelpMorph is on. Off, the full form is drawn as it always was.
    const kelpMorphAt = new THREE.Vector3(0, 1, 0)
    const kelpMorphGroup = sharedUniformGroup('kelpMorph', 2)
    const kelpMorphU = uniform(kelpMorphAt).setGroup(kelpMorphGroup).onRenderUpdate(() => {
      const morphVal = waterKelpMorph.value
      if (!(morphVal > 0)) return kelpMorphAt.set(0, 1, 0)
      const reach = Math.max(0, waterKelpDetail.value) * KELP_LOD_REACH[levelNumber(qualityLevel.value)]
      const band = Math.min(reach, morphVal)
      return band > 0 ? kelpMorphAt.set(reach - band, 1 / band, 1) : kelpMorphAt.set(0, 1, 0)
    })
    const hermite = (x: N, e0: number | N, invSpan: number | N): THREE.Node<'float'> => {
      if (typeof e0 === 'number' && typeof invSpan === 'number' && invSpan > 0) return smoothstep(e0, e0 + 1 / invSpan, x)
      const shifted = e0 === 0 ? x : x.sub(e0)
      return smoothstep(0, 1, invSpan === 1 ? shifted : shifted.mul(invSpan))
    }
    const invHermite = (x: N, e1: number | N, invSpan: number | N): THREE.Node<'float'> =>
      float(1).sub(hermite(x, e1, invSpan))
    const vehiclePosU = uniform(this.vehicleVec).setGroup(renderGroup).onRenderUpdate(() => this.vehicleVec)
    /** 1 with flexible shafts on (water.shaftContact, issue 417): plants curve at the height they are touched. */
    // Keep vertex-only shaftBendU and plantWakeU out of renderGroup so seabed-grass shares the fragment shader with kelp/seaweed/plume.
    const shaftBendGroup = sharedUniformGroup('shaftBend', 2)
    const shaftBendU = uniform(0).setGroup(shaftBendGroup).onRenderUpdate(() => (waterShaftContact.value > 0 ? 1 : 0))
    /** 1 with the wake preview on (water.plantWake, issue 465): the arc a pushed shaft comes down on. Behind a uniform: no shader is built when it changes. */
    const plantWakeU = uniform(0).setGroup(shaftBendGroup).onRenderUpdate(() => (waterPlantWake.value > 0 ? 1 : 0))
    const rootedU = uniform(0).setGroup(shaftBendGroup).onRenderUpdate(() => (waterRootedContact.value > 0 ? KELP_FOOT_TOP : 0))
    /**
     * How the wake leans a plant rooted at `foot` (world) and `height` metres tall (issue 465,
     * seaWake.ts): a level vector, out from the side of whatever hull is beside it and forward
     * with a moving one, about 1 long beside a slow vehicle and up to 1.5 beside a fast one
     * (times water.frondBend), nothing where the push was well above or below the plant. It is
     * read from the wake's springs, so it answers every vehicle and every blast, and when they
     * have gone the plant swings back past upright and settles. One for kelp, seaweed, plumes
     * and seagrass; the caller scales it by how far up the plant the vertex is.
     */
    const leanAway = (foot: N, height: N, mask: N, rooted: N): N => Fn(() => {
      // x, y: the lean. z: the world height the plant was pushed at, for the shaft's curve.
      // w: half the pusher's height, for the keel a tall plant bows under (keelBend.ts).
      const out = vec4(0, 0, foot.y, 0).toVar()
      const read = () => {
        const wake: N = wakeNode(vec2(foot.x, foot.z), true).toVar()
        If(wake.xy.dot(wake.xy).greaterThan(1e-6), () => {
          // A push well above or below the plant does not reach it: a hull's own height counts.
          const dy = wake.z.sub(foot.y.add(height.mul(0.5))).abs().toVar()
          const span = wake.w.abs().toVar()
          const maxVert = height.mul(0.65).add(4.0).add(span).toVar()
          const vT = clamp(maxVert.sub(dy).div(height.mul(0.33).add(4.0)), 0, 1).toVar()
          // Passing water still stirs a kelp, but a full bend comes from a real shaft load.
          const load = rooted.and(wake.w.greaterThanEqual(0)).select(0.28, 1)
          out.assign(vec4(wake.xy.mul(vT.mul(vT).mul(float(3).sub(vT.mul(2)))).mul(load), wake.z, span))
        })
      }
      If(mask.greaterThan(0.001), read)
      return out
    })()

    /**
     * Rooted in the bed (issue #330, terrain.vegBlend; vegBlend.ts). A seabed plant's own colour
     * ran to its foot, so a holdfast was a green stump standing on sand. With the preview on,
     * the foot is the bed: the bed's own colour (the terrain material's, read at the plant's
     * foot) and roughness, with the normal turned to the bed's, all gone within `band` metres
     * above the bed. The bed is taken as level: its colour under water is nine tenths the
     * shore's whatever the slope.
     *
     * Returns one varying, (bed colour, height in metres above the bed). The pixel works out
     * its own share of the bed from the height: a share worked out per vertex would run from
     * the foot to the next vertex half a blade up, and the plant would seem to dissolve. The
     * ground is evaluated only for the vertices of the lowest stretch of a plant, and not at
     * all while the preview is off.
     */
    const bedAt = (ownColour: N, height: N, band: number, footLocal: N, name: string, outHeight: N = height): N => Fn(() => {
      const out = vec4(ownColour, outHeight).toVar()
      If(blendU.x.greaterThan(0.5).and(height.lessThan(band + 0.9)), () => {
        const at = modelWorldMatrix.mul(vec4(footLocal, 1)).xyz.toVar()
        const bed: N = look
          ? (look.groundBedColour ? look.groundBedColour(at) : look.groundColour(at, float(1), float(0)))
          : vec3(0.3, 0.28, 0.22)
        out.assign(vec4(bed, outHeight))
      })
      return out
    })().toVarying(name)
    const bedUp = vec3(0, 1, 0)

    // Reuse BenthicReef's unified opaque stone shader (`createOpaqueStoneMaterial`) so seabed
    // cobbles and hydrothermal chimneys share the reef's single GPURenderPipeline (~98 KB saved).
    const cobbleMat = createOpaqueStoneMaterial({
      isPolyp: 0, scale: 3.2, relief: 0.7, bedding: 0.3, silt: 0.3, roughBias: -0.06, cobbleVariety: 1, name: 'seabed-cobbles',
    })
    this.cobbleMat = cobbleMat
    this.chimneys = new Chimneys(scene, cobbleMat)
    this.ventFauna = new VentFauna(scene, world)

    const FLORA_BAND = 0.3
    // Shared fragment emissive builder for all 4 seabed flora materials (grass, kelp, seaweed,
    // plume): speciesGlowU = (nodes, chorus, isGrass). Keeping identical fragment varyings,
    // uniform order, and node graph lets shaderModuleCache deduplicate all 4 into 1 module.
    const buildFloraEmissive = (
      color: N,
      surf: N,
      carried: N,
      speciesGlowU: N,
    ): N => Fn(() => {
      const out = vec3(0).toVar()
      If(speciesGlowU.z.greaterThan(0.5), () => {
        // Seagrass tip-droplet bioluminescence: skip on the lower 80% of every blade.
        If(surf.x.greaterThan(0.8).and(kelpGlowU.greaterThan(0.001)), () => {
          const gf = carried.y.mul(3.7).fract().toVar()
          const tuftLit = float(0).toVar()
          If(nightVisNode.greaterThan(0.001).and(gf.greaterThan(0.62)), () => {
            const lit = float(1).toVar()
            If(gf.lessThan(0.72), () => { lit.assign(hermite(gf, 0.62, 10)) })
            tuftLit.assign(lit.mul(float(bioSwell(carried.y.mul(0.159))).mul(0.5).add(0.14)))
          })
          const nightW = tuftLit.mul(nightVisNode).toVar()
          If(nightW.greaterThan(0.001).or(carried.z.greaterThan(0.001)), () => {
            const td = hermite(surf.x, 0.8, 5)
            const glint = sin(carried.x).mul(0.5).add(0.5).toVar()
            out.assign(
              color
                .mul(td)
                .mul(nightW.mul(glint.mul(glint).mul(0.7).add(0.25)).add(carried.z.mul(0.9)))
                .mul(nightBloomNode)
                .mul(kelpGlowU),
            )
          })
        })
      }).Else(() => {
        out.assign(veinGlow({
          color, u: surf.x, across: surf.w, mask: surf.z, phase: surf.y,
          plant: carried.y, sway: carried.x, flare: carried.z,
          ribs: 1, nodes: speciesGlowU.x, chorus: speciesGlowU.y, scale: kelpGlowU.mul(0.7),
        }))
      })
      return out
    })()

    const GRASS_BAND = 0.14
    const readSpecies = (object: THREE.Object3D | null | undefined) =>
      (object?.userData?.floraSpecies as FloraSpeciesParams | undefined) ?? FLORA_SPECIES.kelp
    const createFloraMaterial = () => {
      const mat = new THREE.MeshStandardNodeMaterial({
        vertexColors: false, roughness: 0.62, metalness: 0.04, side: THREE.DoubleSide,
      })
      mat.userData.leanFog = 'underwater'
      // Share ONE material instance across all 4 seabed flora species (grass, kelp, seaweed, plume)
      // with per-object species uniforms so Three.js runs NodeBuilder.build() and compiles ONE
      // GPURenderPipeline instead of four separate ~63 KB shaders.
      const floraParamsU = uniform(FLORA_SPECIES.kelp.params).onObjectUpdate(({ object }) => readSpecies(object).params)
      const speciesGlowU = uniform(FLORA_SPECIES.kelp.glow).onObjectUpdate(({ object }) => readSpecies(object).glow)
      const floraMetalnessU = uniform(FLORA_SPECIES.kelp.metalness).onObjectUpdate(({ object }) => readSpecies(object).metalness)
      const fOrig = attribute('floraOrigin', 'vec4') // x, y, z, height (scale for grass)
      const fSpin = attribute('floraSpin', 'vec4')   // yaw, phase, xzScale, share drawn while changing form (kelp)
      const fSurf = attribute('floraSurf', 'vec4')   // see FLORA_SURF (grass uses .x, .y)
      const isGrass = speciesGlowU.z.greaterThan(0.5)
      const hasMorph = speciesGlowU.w.greaterThan(0.5)
      const cyF = cos(fSpin.x).toVar(), syF = sin(fSpin.x).toVar()
      // How much of the way to the plain form this plant is: 1 at the detail distance and
      // beyond, 0 once the camera is the morph band nearer. Uniform-guarded by hasMorph so
      // non-morphing species skip distance and morph delta work in 1 clock cycle.
      const toPlain: N = Fn(() => {
        const w = float(0).toVar()
        If(hasMorph.and(kelpMorphU.z.greaterThan(0.5)), () => {
          const rawDx = fOrig.x.sub(cameraPosition.x).toVar()
          const rawDz = fOrig.z.sub(cameraPosition.z).toVar()
          const dx = rawDx.sub(floor(rawDx.mul(invWorldSizeU).add(0.5)).mul(worldSizeU))
          const dy = fOrig.y.add(fOrig.w.mul(0.5)).sub(cameraPosition.y)
          const dz = rawDz.sub(floor(rawDz.mul(invWorldSizeU).add(0.5)).mul(worldSizeU))
          const dSq = dx.mul(dx).add(dy.mul(dy)).add(dz.mul(dz)).toVar()
          If(dSq.greaterThan(kelpMorphU.x.mul(kelpMorphU.x)), () => {
            w.assign(hermite(dSq.sqrt(), kelpMorphU.x, kelpMorphU.y))
          })
        })
        return w
      })().toVar()
      const local: N = Fn(() => {
        const out = vec3(positionLocal).toVar()
        If(toPlain.greaterThan(0.001), () => {
          out.addAssign(attribute('floraMorphPos', 'vec3').mul(toPlain))
        })
        return out
      })().toVar()
      const sx = local.x.mul(fSpin.z).toVar()
      const syL = local.y.mul(fOrig.w).toVar()
      const sz = local.z.mul(fSpin.z).toVar()
      const rxF = sx.mul(cyF).sub(sz.mul(syF))
      const rzF = sx.mul(syF).add(sz.mul(cyF))

      const fixedShare = speciesGlowU.w.mul(rootedU).toVar()
      const u = fSurf.x.sub(fixedShare).div(float(1).sub(fixedShare)).clamp(0.0, 1.0).toVar()
      // Use algebraic mix on binary speciesGlowU.z (0 or 1) instead of `select(isGrass, ...)` so
      // Three.js r187 does not emit 6 duplicate if/else copies of `phase` across floraSway and vFloraBio.
      const grassF = speciesGlowU.z
      const phaseGrass = time.mul(floraParamsU.x).add(fSpin.y).add(syL.mul(floraParamsU.z)).add(fSurf.y)
      const phasePlant = time.mul(floraParamsU.x).add(fSpin.y).add(fOrig.x.mul(0.05)).add(fOrig.z.mul(0.04)).sub(u.mul(floraParamsU.z)).add(fSurf.y)
      const phase = mix(phasePlant, phaseGrass, grassF).toVar()
      // Skip sin/cos sway on holdfast/root vertices where u == 0; use algebraic mix on binary
      // grassF (0 or 1) so floraSway emits one sin/cos pair instead of duplicating both branches.
      const floraSway = Fn(() => {
        const out = vec2(0).toVar()
        const uv = float(u).toVar()
        // Read the phase here, outside the branch: its first use is where three writes it, and
        // written inside the branch it was written again at the top level for its later uses.
        const ph = float(phase).toVar()
        If(uv.greaterThan(0.001), () => {
          const basePlant = fOrig.w.mul(floraParamsU.y).add(fSpin.z.mul(0.16)).toVar()
          const sinAmp = mix(basePlant, floraParamsU.y.mul(fOrig.w), grassF)
          const cosAmp = mix(basePlant.mul(0.68), fOrig.w.mul(0.14), grassF)
          const cosMul = mix(float(0.76), float(0.73), grassF)
          const cosOff = mix(float(1.3), float(1.1), grassF)
          out.assign(vec2(sin(ph).mul(sinAmp), cos(ph.mul(cosMul).add(cosOff)).mul(cosAmp)).mul(uv.mul(uv)))
        })
        return out
      })().toVar()
      const swayX = floraSway.x
      const swayZ = floraSway.y

      // A vehicle close by parts the plant or lays seagrass over away from itself.
      // Evaluate leanAway and floraSway once at top-level before branching on isGrass so
      // Three.js r187 does not duplicate the vehicle-lean and sway blocks in both arms.
      const floraLean = leanAway(vec3(fOrig.x, fOrig.y, fOrig.z), fOrig.w.mul(mix(float(1), float(1.1), grassF)), u, fixedShare.greaterThan(0)).toVar()
      const disp = Fn(() => {
        const out = vec3(0).toVar()
        const sway = floraSway.toVar()
        const pushed = floraLean.toVar()
        If(isGrass, () => {
          const gHeight = fOrig.w.mul(1.1)
          const gLean = pushed.xy.mul(u.mul(gHeight).mul(0.62)).toVar()
          const gDrop = float(0).toVar()
          const sq = gLean.dot(gLean).toVar()
          If(sq.greaterThan(1e-6), () => { gDrop.assign(sq.sqrt().mul(0.42)) })
          out.assign(vec3(sway.x.add(gLean.x), gDrop, sway.y.add(gLean.y)))
        }).Else(() => {
          const flexibleHeight = fOrig.w.mul(float(1).sub(fixedShare)).toVar()
          const flexRoot = fOrig.y.add(fOrig.w.mul(fixedShare)).toVar()
          const shape = u.mul(flexibleHeight.mul(0.16).add(1.4)).toVar()
          If(shaftBendU.greaterThan(0.5), () => {
            const touch = clamp(pushed.z.sub(flexRoot).div(max(flexibleHeight, 0.01)), SHAFT_TOUCH_LEAST, 1).toVar()
            const below = clamp(u.div(touch), 0, 1).toVar()
            const above = clamp(u.sub(touch).div(max(float(1).sub(touch), 1e-4)), 0, 1).toVar()
            const curve = below.mul(below).mul(float(3).sub(below.mul(2))).mul(float(1).sub(above.mul(above).mul(float(3).sub(above.mul(2))).mul(1 - SHAFT_TIP_KEEPS)))
            shape.assign(curve.mul(flexibleHeight.mul(0.16).add(1.4)).mul(touch.mul(0.45).add(0.55)))
          })
          const lean = pushed.xy.mul(shape).toVar()
          // A point of a shaft swings about the plant's root: it keeps its distance from the root, so
          // what it moves aside it comes down, on a circle (issue 465). Held to a bow of about 45 degrees.
          const rawX = sway.x.add(lean.x).toVar()
          const rawZ = sway.y.add(lean.y).toVar()
          const arm = max(u.mul(flexibleHeight), 0.05).toVar()
          const most = arm.mul(0.72).toVar()
          const asideSq = rawX.mul(rawX).add(rawZ.mul(rawZ)).toVar()
          const asideRaw = float(0).toVar()
          If(asideSq.greaterThan(1e-6), () => { asideRaw.assign(asideSq.sqrt()) })
          const keep = mix(float(1), min(float(1), most.div(max(asideRaw, 1e-4))), plantWakeU).toVar()
          const totX = rawX.mul(keep)
          const totZ = rawZ.mul(keep)
          const aside = min(asideRaw, most).toVar()
          const dropShipped = min(fOrig.w.mul(0.16), asideSq.div(fOrig.w.mul(2.4).add(0.8)))
          const dropY = mix(dropShipped, arm.sub(max(arm.mul(arm).sub(aside.mul(aside)), 0).sqrt()), plantWakeU)
          out.assign(vec3(totX, dropY, totZ))
          // Under a hull a tall plant bows to its keel instead of standing through it (issue 533, keelBend.ts).
          const keelAboveBase = fixedShare.lessThan(0.001).or(pushed.z.sub(pushed.w).greaterThan(flexRoot))
          If(keelAboveBase.and(keelUniform.x.greaterThan(0.001)).and(pushed.xy.dot(pushed.xy).greaterThan(KEEL_LEAN_FROM * KEEL_LEAN_FROM)), () => {
            const asideNow = vec2(totX, totZ).length().toVar()
            const standing = arm.sub(dropY).toVar()
            const bow = keelBowNode(pushed, flexRoot, arm, asideNow, standing, wakeCoverNode(vec2(fOrig.x, fOrig.z))).toVar()
            If(bow.y.lessThan(standing.sub(1e-4)), () => {
              const dir: N = vec2(pushed.xy.normalize()).toVar()
              If(asideNow.greaterThan(1e-4), () => { dir.assign(vec2(totX, totZ).div(asideNow)) })
              const bx: N = bow.x, by: N = bow.y
              out.assign(vec3(dir.x.mul(bx), arm.sub(by), dir.y.mul(bx)))
            })
          })
        })
        return out
      })().toVar()

      // Anchor shared vertex vars at top-level of positionNode so varyings reuse them once.
      const floraAnchor = toPlain.add(phase).add(swayX).add(swayZ).mul(0)
      const floraPos = vec3(fOrig.x.add(rxF).add(disp.x), floraAnchor.add(fOrig.y).add(syL).sub(disp.y), fOrig.z.add(rzF).add(disp.z))
      mat.positionNode = floraPos
      const fnAttr: N = Fn(() => {
        const out = vec3(attribute('normal', 'vec3')).toVar()
        If(toPlain.greaterThan(0.001), () => {
          out.addAssign(attribute('floraMorphNor', 'vec3').mul(toPlain))
        })
        return out
      })().toVar()
      const fnrx = fnAttr.x.mul(cyF).sub(fnAttr.z.mul(syF))
      const fnrz = fnAttr.x.mul(syF).add(fnAttr.z.mul(cyF))
      // Keep yaw trig, morph blending, and view-matrix transform in the vertex stage.
      // Scale seagrass height by FLORA_BAND / GRASS_BAND so fragment shares one bedShareNode(w, FLORA_BAND).
      const bedHeight = syL.mul(mix(float(1), float(FLORA_BAND / GRASS_BAND), grassF))
      mat.normalNode = normalize(cameraViewMatrix.mul(vec4(mix(vec3(fnrx, fnAttr.y, fnrz), bedUp, bedShareNode(bedHeight, FLORA_BAND).mul(BED_NORMAL)), 0)).xyz.toVarying('vFloraNormal'))
      const painted: N = Fn(() => {
        const out = vec3(attribute('color', 'vec3')).toVar()
        If(toPlain.greaterThan(0.001), () => {
          out.addAssign(attribute('floraMorphCol', 'vec3').mul(toPlain))
        })
        return out
      })()
      const floraOwn = painted.mul(attribute('floraTint', 'vec3')).toVarying('vFloraCol')
      const floraBed = bedAt(floraOwn, bedHeight, FLORA_BAND, vec3(fOrig.x, fOrig.y, fOrig.z), 'vFloraBed')
      const floraShare = bedShareNode(floraBed.w, FLORA_BAND).toVar()
      mat.colorNode = mix(floraOwn, floraBed.xyz, floraShare)
      mat.roughnessNode = mix(floraParamsU.w, float(BED_ROUGHNESS), floraShare)
      mat.metalnessNode = floraMetalnessU
      // What the glow needs of the instance goes to the pixel as one varying of three floats.
      const wakeAt = vec3(fOrig.x, fOrig.y.add(fOrig.w.mul(float(0.5).mul(float(1).sub(grassF)))), fOrig.z)
      const swayCarry = mix(phase, phase.mul(2).add(fSurf.y.mul(2.3)), grassF)
      const carried = vec3(swayCarry, fSpin.y, wakeStir(wakeAt)).toVarying('vFloraBio')
      const floraGlowCol = attribute('floraGlow', 'vec3').toVarying('vFloraGlowCol')
      const floraSurfV = fSurf.toVarying('vFloraSurf')
      mat.emissiveNode = buildFloraEmissive(floraGlowCol, floraSurfV, carried, speciesGlowU)
      // Keep alphaTest = 0 and opacityNode = null whenever water.kelpFade is off so GPUs
      // keep full hardware Early-Z. Non-kelp species have fSpin.w === 0 so kelpFadeOpacity
      // returns 1 for them if kelpFade is enabled without morph.
      const share = fSpin.w.toVarying('vFloraFade')
      this.kelpFadeOpacity = Fn(() => {
        const out = float(1).toVar()
        const s = share.toVar()
        If(s.notEqual(0), () => {
          const grain = fract(fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715))).mul(52.9829189)).toVar()
          const plainKeeps = step(s, grain)
          const fullKeeps = select(s.lessThan(0), float(1).sub(step(s.negate(), grain)), float(1))
          out.assign(plainKeeps.mul(fullKeeps))
        })
        return out
      })()
      this.kelpFadeActive = waterKelpFade.value > 0 && waterKelpMorph.value <= 0
      mat.opacityNode = this.kelpFadeActive ? this.kelpFadeOpacity : null
      mat.alphaTest = this.kelpFadeActive ? 0.5 : 0
      applyCurve(mat)
      return mat
    }

    this.floraMat = createFloraMaterial()
    this.floraMat.name = 'seabed-flora'
    this.fishUniforms = { worldSizeU, invWorldSizeU, kelpGlowU, vehiclePosU, invHermite }

    scene.add(this.group)
    if (deferInitialRebuild) {
      this.worldSizeVal = sampler.data.size
      this.group.visible = false
    } else {
      this.rebuild()
    }
  }

  /** Before the layout is available, warm the variant its schools will use. */
  private expectsReefFish(): boolean {
    const { settings, layout } = this.sampler.data
    const ctx = resolveBiomeContext({ settings, layout, sea: seaLevel(), seaKind: worldSeaKind.value, seaFrozen: seaFrozen() })
    return isFeaturePermitted(ctx, 'fauna:tropic-sea')
  }

  // The seabed survives a world change. Only build a second shader if we visit
  // both kinds of water. Reef schools use a different orbit and tint encoding.
  private fishMaterial(reef: boolean): THREE.MeshStandardNodeMaterial {
    const cached = reef ? this.reefFishMat : this.plainFishMat
    if (cached) return cached
    const { worldSizeU, invWorldSizeU, kelpGlowU, vehiclePosU, invHermite } = this.fishUniforms

    // Fish. A school swims a loop that is its own shape: every fish follows it at the school's
    // pace, surging and easing a little in its own time, and faces exactly where it is going
    // (the heading is the path a moment ahead less the path now, so no fish slides sideways).
    // A wave runs down each body from head to tail, the fins trail it, and the school parts
    // round a vehicle that comes close.
    const fishMat = new THREE.MeshStandardNodeMaterial({
      vertexColors: false, roughness: 0.28, metalness: 0.16, side: THREE.DoubleSide,
    })
    fishMat.name = 'seabed-fish'
    fishMat.userData.leanFog = 'underwater'
    const fCenter = attribute('shoalCenter', 'vec3')
    const fOrbit = attribute('fishOrbit', 'vec4') // radius, speed, phase, bobAmp
    const fTint = attribute('fishTint', 'vec4') // r, g, b, scale
    const fSurf = attribute('fishSurf', 'vec4') // see FISH_SURF
    const school = fCenter.x.mul(0.37).add(fCenter.z.mul(0.21)).toVar()
    const clock = uniform(0).setGroup(renderGroup).onRenderUpdate(frame => (this.swimClock = frame.time))
    // Compute fish orbit position and its exact analytical tangent in one pass, saving 2 trig
    // calls and all duplicate phase arithmetic compared to finite-differencing swimAt(clock+0.08).
    // On the reef the changes of speed and radius belong to the whole
    // school. Individual waves would carry neighbours through each other.
    const a1 = clock.mul(0.23).add(reef ? school : fOrbit.z.mul(3.1)).toVar()
    const theta = fOrbit.z.add(clock.mul(fOrbit.y)).add(sin(a1).mul(0.3)).toVar()
    const dTheta = fOrbit.y.add(cos(a1).mul(0.069)).toVar()
    const a2 = theta.mul(2).add(school).toVar()
    const a3 = clock.mul(0.31).add(reef ? school : fOrbit.z.mul(7)).toVar()
    const r = fOrbit.x.mul(reef ? float(1).add(sin(a3).mul(REEF_SWELL))
      : float(1).add(sin(a2).mul(0.16)).add(sin(a3).mul(0.08))).toVar()
    const dr = fOrbit.x.mul(reef ? cos(a3).mul(.31*REEF_SWELL)
      : cos(a2).mul(dTheta.mul(0.32)).add(cos(a3).mul(0.0248))).toVar()
    const a4 = theta.add(school.mul(1.7)).toVar()
    const a5 = clock.mul(0.9).add(reef ? fTint.z : fOrbit.z.mul(2.3)).toVar()
    const hereY = sin(a4).mul(0.6).add(sin(a5).mul(0.4)).mul(fOrbit.w)
    const dy = cos(a4).mul(dTheta.mul(0.6)).add(cos(a5).mul(0.36)).mul(fOrbit.w)
    const cTh = cos(theta).toVar(), sTh = sin(theta).toVar()
    const here: N = vec3(cTh.mul(r), hereY, sTh.mul(r).mul(reef ? 1 : .75)).toVar()
    const dX = cTh.mul(dr).sub(sTh.mul(r).mul(dTheta))
    const dZ = sTh.mul(dr).add(cTh.mul(r).mul(dTheta)).mul(reef ? 1 : .75)
    const fwd: N = normalize(vec3(dX, dy, dZ).add(vec3(1e-5, 0, 0))).toVar()
    const right: N = normalize(vec3(fwd.z, 0, fwd.x.negate()).add(vec3(1e-5, 0, 0))).toVar()
    const up: N = cross(fwd, right).toVar()
    // Parting round the vehicle: aside, level, by up to 2.4 m, easing in from 7 m.
    const fishShy = Fn(() => {
      const out = vec2(0).toVar()
      If(vehiclePosU.w.greaterThan(0.001), () => {
        const awayY = fCenter.y.add(here.y).sub(vehiclePosU.y).toVar()
        const awayY2 = awayY.mul(awayY).toVar()
        // Reject vertically out-of-reach fish before both torus-wrap floor() chains.
        If(awayY2.lessThan(49.0), () => {
          const fromX = fCenter.x.add(here.x).sub(vehiclePosU.x).toVar(), fromZ = fCenter.z.add(here.z).sub(vehiclePosU.z).toVar()
          const awayX = fromX.sub(floor(fromX.mul(invWorldSizeU).add(0.5)).mul(worldSizeU)).toVar()
          const awayZ = fromZ.sub(floor(fromZ.mul(invWorldSizeU).add(0.5)).mul(worldSizeU)).toVar()
          const levelSq = awayX.mul(awayX).add(awayZ.mul(awayZ)).toVar()
          const distSq = levelSq.add(awayY2).toVar()
          If(distSq.lessThan(49.0), () => {
            const invLevel = inverseSqrt(max(levelSq, 0.09))
            const sW = float(1).toVar()
            If(distSq.greaterThan(2.25), () => { sW.assign(invHermite(distSq.sqrt(), 1.5, 1 / 5.5)) })
            const shy = sW.mul(2.4).mul(invLevel).toVar()
            out.assign(vec2(awayX.mul(shy), awayZ.mul(shy)))
          })
        })
      })
      return out
    })().toVar()
    const separation = attribute('fishSeparation','vec2')
    const swimX = fCenter.x.add(here.x).add(fishShy.x).add(separation.x).toVar()
    const swimY = fCenter.y.add(here.y).toVar()
    const swimZ = fCenter.z.add(here.z).add(fishShy.y).add(separation.y).toVar()
    // The swimming wave, faster for a faster fish, and the fins fluttering behind it.
    const beat = time.mul(fOrbit.y.abs().mul(9).add(4.5)).add(reef ? fTint.z : fOrbit.z.mul(5)).toVar()
    const wave = sin(beat.sub(fSurf.y.mul(5.2))).mul(fSurf.x.add(0.03)).mul(0.12)
    // Skip fin-flutter sin() on body vertices where fSurf.w == 0 (~75% of fish vertices).
    const flutter = Fn(() => {
      const out = float(0).toVar()
      If(fSurf.w.greaterThan(0.001), () => {
        out.assign(sin(beat.mul(1.3).sub(fSurf.y.mul(9))).mul(fSurf.w).mul(fSurf.z).mul(0.022))
      })
      return out
    })().toVar()
    const flx = positionLocal.x.add(wave).add(flutter).mul(fTint.w)
    const fly = positionLocal.y.add(flutter.mul(0.6)).mul(fTint.w)
    const flz = positionLocal.z.mul(fTint.w)
    const fishVertex = vec3(swimX, swimY, swimZ).add(right.mul(flx)).add(up.mul(fly)).add(fwd.mul(flz))
    fishMat.positionNode = fishVertex
    const fnAttr = attribute('normal', 'vec3')
    // Keep the 14-trig swimAt() orbit basis and view transform in the vertex stage, never per fragment.
    fishMat.normalNode = normalize(cameraViewMatrix.mul(vec4(right.mul(fnAttr.x).add(up.mul(fnAttr.y)).add(fwd.mul(fnAttr.z)), 0)).xyz.toVarying('vFishNormal'))
    // The reef uses the blue channel for the phase of the tail instead.
    const fishTintCol = vec3(fTint.x, fTint.y, reef ? float(1).sub(fTint.x.sub(.91).mul(7/9)) : fTint.z)
    // Its place in the school and how stirred its water is, in one varying.
    const fishBio = vec2(fOrbit.z, wakeStir(vec3(swimX, swimY, swimZ))).toVarying('vFishBio')
    // Pack only the 3 surface channels and 3 RGB tint channels needed in fragment (-2 scalar varyings).
    const fishSurfV = vec3(fSurf.y, fSurf.z, fSurf.w).toVarying('vFishSurf')
    const fishTintV = fishTintCol.toVarying('vFishTint')
    const colour = attribute('color', 'vec3')
    if (reef) {
      this.reefMap = reefPigments()
      this.paint = paintReefFish(this.reefMap)
      const ink = colour.toVarying('vFishCol')
      fishMat.colorNode = mix(ink, texture(this.reefMap, ink.xy).rgb, step(.5, ink.z.negate())).mul(fishTintV)
      // Different schools in one draw can straddle the seam. Wrap only the
      // final vertex, keeping all phases in the original world's coordinates.
      const offset = floor(cameraPosition.xz.sub(fCenter.xz).mul(invWorldSizeU).add(.5)).mul(worldSizeU)
      fishMat.positionNode = fishVertex.add(vec3(offset.x, 0, offset.y))
    } else {
      fishMat.colorNode = colour.mul(fishTintCol).toVarying('vFishCol')
    }
    fishMat.emissiveNode = shoalGlow({
      color: fishTintV, tailward: fishSurfV.x, height: fishSurfV.y, fin: fishSurfV.z, turn: fishBio.x, flare: fishBio.y, scale: kelpGlowU,
    })
    applyCurve(fishMat)
    if (reef) this.reefFishMat = fishMat
    else this.plainFishMat = fishMat
    return fishMat
  }

  /** Overlap the deferred seabed layout, base geometry, and patch builds with entry shader compilation (#151). */
  async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>): Promise<void> {
    if (this.built) return
    if (this.expectsReefFish()) this.fishMaterial(true)
    const paint = this.paint
    if (paint) {
      let start = performance.now()
      while (!paint.next().done) {
        if (performance.now() - start < 2) continue
        await yieldFrame('Reef fish')
        if (this.disposed) return
        start = performance.now()
      }
      this.paint = undefined
    }
    this.rebuild()
    if (Number.isFinite(this.lastSyncX) && Number.isFinite(this.lastSyncZ)) {
      this.syncColliders(this.lastSyncX, this.lastSyncZ)
    }
    await yieldFrame('Seabed life')
  }

  private clearWarmMeshes(): void {
    for (const mesh of this.warmMeshes) {
      this.group.remove(mesh)
      mesh.geometry.dispose()
      retire(mesh)
    }
    this.warmMeshes = []
  }

  /** Build 1-triangle placeholder meshes matching flora and fish vertex layouts for async precompile while deferred. */
  private ensureWarmMeshes(): readonly THREE.Mesh[] {
    if (this.warmMeshes.length > 0) return this.warmMeshes
    const receiveShadow = resolvedQualityProfile() !== 'mobile'

    const floraGeom = new THREE.InstancedBufferGeometry()
    const floraBuf = new THREE.InterleavedBuffer(new Float32Array(3 * FLORA_STRIDE), FLORA_STRIDE)
    const part = (size: number, offset: number) => new THREE.InterleavedBufferAttribute(floraBuf, size, offset)
    floraGeom.setAttribute('position', part(3, 0))
    floraGeom.setAttribute('normal', part(3, 3))
    floraGeom.setAttribute('color', part(3, 6))
    floraGeom.setAttribute('floraSurf', part(FLORA_SURF, 9))
    floraGeom.setAttribute('floraMorphPos', part(3, 13))
    floraGeom.setAttribute('floraMorphNor', part(3, 16))
    floraGeom.setAttribute('floraMorphCol', part(3, 19))
    floraGeom.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2]), 1))
    floraGeom.instanceCount = 1
    floraGeom.setAttribute('floraOrigin', new THREE.InstancedBufferAttribute(new Float32Array(4), 4))
    floraGeom.setAttribute('floraSpin', new THREE.InstancedBufferAttribute(new Float32Array(4), 4))
    floraGeom.setAttribute('floraTint', new THREE.InstancedBufferAttribute(new Float32Array([1, 1, 1]), 3))
    floraGeom.setAttribute('floraGlow', new THREE.InstancedBufferAttribute(new Float32Array(3), 3))
    const floraMesh = new THREE.Mesh(floraGeom, this.floraMat)
    floraMesh.userData.floraSpecies = FLORA_SPECIES.grass
    floraMesh.castShadow = false
    floraMesh.receiveShadow = receiveShadow
    floraMesh.visible = false
    floraMesh.name = 'seabed-grass'
    this.group.add(floraMesh)

    const fishGeom = new THREE.InstancedBufferGeometry()
    fishGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 0.01, 0, 0, 0, 0.01, 0]), 3))
    fishGeom.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), 3))
    fishGeom.setAttribute('color', new THREE.BufferAttribute(new Float32Array([1, 1, 1, 1, 1, 1, 1, 1, 1]), 3))
    fishGeom.setAttribute('fishSurf', new THREE.BufferAttribute(new Float32Array(3 * FISH_SURF), FISH_SURF))
    fishGeom.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2]), 1))
    fishGeom.instanceCount = 1
    fishGeom.setAttribute('shoalCenter', new THREE.InstancedBufferAttribute(new Float32Array(3), 3))
    fishGeom.setAttribute('fishOrbit', new THREE.InstancedBufferAttribute(new Float32Array([1, 1, 0, 0]), 4))
    fishGeom.setAttribute('fishTint', new THREE.InstancedBufferAttribute(new Float32Array([1, 1, 1, 1]), 4))
    fishGeom.setAttribute('fishSeparation', new THREE.InstancedBufferAttribute(new Float32Array(2), 2))
    const fishMesh = new THREE.Mesh(fishGeom, this.fishMaterial(this.expectsReefFish()))
    fishMesh.castShadow = false
    fishMesh.receiveShadow = receiveShadow
    fishMesh.visible = false
    fishMesh.name = 'seabed-fish'
    this.group.add(fishMesh)

    this.warmMeshes = [floraMesh, fishMesh]
    return this.warmMeshes
  }

  /** Update the canonical tile coordinates of the active player vehicle for interactive parting swish. */
  setVehicle(x: number, y: number, z: number, speed = 0, vx = 0, vz = 0): void {
    this.fishSpeed = speed
    setFrondParting(this.vehicleTravel, vx, vz)
    const push = 0.85 + Math.min(0.65, speed * 0.03)
    this.vehicleVec.set(x, y, z, push * Math.max(0, Math.min(2, waterFrondBend.value)))
    // The player is a mover in the wake whether or not anything gives its body to `interact`:
    // a hull of ordinary size here, replaced by the body's own when `addMover` is given it.
    if (Number.isFinite(x + y + z + vx + vz) && y - 1 <= this.builtSea + 0.5 && !this.movers.has(SeabedLife.PLAYER)) this.setMover(SeabedLife.PLAYER, x, y, z, vx, 0, vz, vx, vz, 2.2, 1.1, 0.9)
    // The same vehicle stirs the light of everything on the bed: plants here, the reef and the wrecks.
    stirBioWake(x, y, z, speed, this.worldSizeVal)
  }

  setDrawDistance(metres: number): void {
    this.drawDistance = Math.max(80, Math.min(240, metres))
  }

  private clear(): void {
    this.clearWarmMeshes()
    for (const collider of this.holdfasts.values()) this.world?.removeCollider(collider, true)
    this.holdfasts.clear()
    this.visibleFrom.clear()
    this.ventFauna.clearSprings()
    this.anchorX = this.anchorZ = Infinity
    this.kelp = []
    this.kelpBuckets = []
    this.shafts = null
    for (const p of this.patches) {
      for (const mesh of p.detail ? [p.mesh, p.detail.mesh] : [p.mesh]) {
        this.group.remove(mesh)
        if (!p.isCobble) mesh.geometry.dispose()
        retire(mesh)
      }
    }
    this.patches = []
    this.shoalPatches = []
    for (const { mesh } of this.reefSchools) {
      this.group.remove(mesh)
      mesh.geometry.dispose()
      retire(mesh)
    }
    this.reefSchools = []
    this.patchHorizonBase = []
    this.patchTopAngleR = 0
    this.cullDirty = true
    this.cullDensity = NaN
    this.cobbleCount = 0
    this.grassCount = 0
    this.kelpCount = 0
    this.seaweedCount = 0
    this.lanternCount = 0
    this.fishCount = 0
  }

  private buildFloraPatches<T extends {
    x: number; y: number; z: number; yaw: number; phase: number; height: number;
    r: number; g: number; b: number; glowR: number; glowG: number; glowB: number
  }>(
    buckets: readonly (readonly T[])[],
    base: IndexedBase,
    species: FloraSpeciesParams,
    name: string,
    xzScaleOf: (item: T) => number,
    padBox: number,
    detailBase?: IndexedBase,
  ): void {
    const p = new THREE.Vector3()
    for (const list of buckets) {
      if (!list.length) continue
      const origins = new Float32Array(list.length * 4)
      const spins = new Float32Array(list.length * 4)
      const tints = new Float32Array(list.length * 3)
      const glows = new Float32Array(list.length * 3)
      const box = new THREE.Box3()
      list.forEach((item, idx) => {
        origins[idx * 4] = item.x
        origins[idx * 4 + 1] = item.y
        origins[idx * 4 + 2] = item.z
        origins[idx * 4 + 3] = item.height
        spins[idx * 4] = item.yaw
        spins[idx * 4 + 1] = item.phase
        spins[idx * 4 + 2] = xzScaleOf(item)
        spins[idx * 4 + 3] = 0
        tints[idx * 3] = item.r
        tints[idx * 3 + 1] = item.g
        tints[idx * 3 + 2] = item.b
        glows[idx * 3] = item.glowR
        glows[idx * 3 + 1] = item.glowG
        glows[idx * 3 + 2] = item.glowB
        box.expandByPoint(p.set(item.x, item.y, item.z))
        box.expandByPoint(p.set(item.x, item.y + item.height, item.z))
      })
      const maxY = box.max.y
      box.expandByScalar(padBox)
      const sphere = box.getBoundingSphere(new THREE.Sphere())
      /** One mesh of these plants in the shape `shape`, reading its per-plant values from `plants`. */
      const meshOf = (shape: IndexedBase, plants: PlantArrays, meshName: string, count: number): THREE.Mesh => {
        const geom = new THREE.InstancedBufferGeometry()
        // Share one interleaved 22-float static vertex buffer per base shape across all 4 seabed
        // flora species (grass, kelp, seaweed, plume) so every patch uses the exact same vertex
        // buffer layout and shares one compiled GPURenderPipeline.
        const { buffer, index } = this.floraBuffer(shape)
        const part = (size: number, offset: number) => new THREE.InterleavedBufferAttribute(buffer, size, offset)
        geom.setAttribute('position', part(3, 0))
        geom.setAttribute('normal', part(3, 3))
        geom.setAttribute('color', part(3, 6))
        geom.setAttribute('floraSurf', part(FLORA_SURF, 9))
        geom.setAttribute('floraMorphPos', part(3, 13))
        geom.setAttribute('floraMorphNor', part(3, 16))
        geom.setAttribute('floraMorphCol', part(3, 19))
        geom.setIndex(index)
        geom.instanceCount = count
        const oAttr = new THREE.InstancedBufferAttribute(plants.origins, 4)
        const sAttr = new THREE.InstancedBufferAttribute(plants.spins, 4)
        const tAttr = new THREE.InstancedBufferAttribute(plants.tints, 3)
        const gAttr = new THREE.InstancedBufferAttribute(plants.glows, 3)
        if (detailBase) {
          oAttr.setUsage(THREE.StreamDrawUsage)
          sAttr.setUsage(THREE.StreamDrawUsage)
          tAttr.setUsage(THREE.StreamDrawUsage)
          gAttr.setUsage(THREE.StreamDrawUsage)
        }
        geom.setAttribute('floraOrigin', oAttr)
        geom.setAttribute('floraSpin', sAttr)
        geom.setAttribute('floraTint', tAttr)
        geom.setAttribute('floraGlow', gAttr)
        geom.boundingBox = box
        geom.boundingSphere = sphere
        const mesh = new THREE.Mesh(geom, this.floraMat)
        mesh.userData.floraSpecies = species
        mesh.frustumCulled = true
        mesh.castShadow = false
        mesh.receiveShadow = resolvedQualityProfile() !== 'mobile'
        mesh.matrixAutoUpdate = false
        mesh.name = meshName
        this.group.add(mesh)
        return mesh
      }
      const source: PlantArrays = { origins, spins, tints, glows }
      if (!detailBase) {
        this.patches.push({ mesh: meshOf(base, source, name, list.length), sphere, fullCount: list.length, shown: -1, isCobble: false, maxY })
        continue
      }
      // Two forms of the same plants, each with its own copy of them to be dealt out (`sortDetail`).
      const copy = (): PlantArrays => ({ origins: origins.slice(), spins: spins.slice(), tints: tints.slice(), glows: glows.slice() })
      const near = copy(), far = copy()
      const detailMesh = meshOf(detailBase, near, `${name}-detail`, 0)
      detailMesh.visible = false
      this.patches.push({
        mesh: meshOf(base, far, name, list.length), sphere, fullCount: list.length, shown: -1, isCobble: false, maxY,
        detail: {
          mesh: detailMesh, source, near, far, dealt: false, full: new Uint8Array(list.length),
          lastShown: -1, lastReach: -1, lastBand: -1, lastHold: -1,
          lastCx: NaN, lastCy: NaN, lastCz: NaN, lastNearCount: 0, lastFarCount: list.length, minEdgeSq: 0,
        },
      })
    }
  }

  /**
   * True while a rebuild is under way. A rebuild ends by calling update, and update rebuilds when
   * a setting has changed: without this, a setting that never reads the same twice (a number
   * that is not a number, issue 419) had the two call each other until the stack ran out.
   */
  private rebuilding = false
  rebuild(): void {
    if (this.disposed || this.rebuilding) return
    this.rebuilding = true
    try { drain(this.plantSteps()) } finally { this.rebuilding = false; this.built = true }
  }

  /** Lay out the sea as the world was made, for the `rebuild` that follows a player's first stroke (#542). Later ones find it kept. */
  *planSteps(): Generator<SliceStep, void> {
    const { made } = this.sampler.data
    if (made && !this.disposed) yield* laidLifeSteps(this.sampler, made, seaLevel(), worldSeaKind.value as number, seaFrozen(), true)
  }

  /**
   * The first planting, a piece at a time, before an entry needs it (ProceduralTerrain.aheadSteps).
   * Stopped halfway it leaves `built` false, so update() clears what there is and plants anew.
   */
  *aheadSteps(): Generator<SliceStep, void> {
    const job = this.plantSteps()
    while (!this.built && !this.disposed && !job.next().done) yield
  }

  private *plantSteps(): Generator<SliceStep, void> {
    // Another sea: the plants the wake remembered are not these.
    seaWake.clear(); this.movers.clear(); this.told.clear()
    this.clear()
    const data = this.sampler.data
    this.worldSizeVal = data.size
    const sea = seaLevel()
    const seaKind = worldSeaKind.value as number
    const frozen = seaFrozen()
    this.built = false
    this.builtSea = sea
    this.builtSeaKind = seaKind
    this.builtFrozen = frozen

    const layout = yield* buildSeabedLifeLayoutSteps(data, sea, seaKind, frozen, true)
    yield
    const hadVents = this.sites.length > 0
    this.sites = layout.vents
    if (hadVents && !this.sites.length && this.camera) {
      this.chimneys.update(this.sites, this.camera.position, this.sampler, false)
      this.ventFauna.update(this.sites, this.camera.position, this.sampler, sea, false)
    }
    this.cobbleCount = layout.cobbles.length
    this.grassCount = layout.grass.length
    this.kelp = layout.kelp
    this.kelpCount = layout.kelp.length
    this.seaweedCount = layout.seaweed.length
    this.lanternCount = layout.lanterns.length
    this.fishCount = layout.fish.length
    if (!this.cobbleCount && !this.grassCount && !this.kelpCount && !this.seaweedCount && !this.lanternCount && !this.fishCount) {
      this.group.visible = false
      this.built = true
      return
    }
    yield* this.baseShapeSteps()
    yield

    const half = data.size / 2
    const cell = data.size / PATCHES
    const patchIdx = (x: number, z: number) => {
      const px = Math.min(PATCHES - 1, Math.max(0, Math.floor((x + half) / cell)))
      const pz = Math.min(PATCHES - 1, Math.max(0, Math.floor((z + half) / cell)))
      return pz * PATCHES + px
    }
    const kelpBuckets = bucketizePatch(layout.kelp, patchIdx, subSeed(data.seed, 913))
    this.kelpBuckets = kelpBuckets

    // 1. Cobbles (InstancedMesh)
    const cobbleBuckets = bucketizePatch(layout.cobbles, patchIdx, subSeed(data.seed, 911))
    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const up = new THREE.Vector3(0, 1, 0)
    const p = new THREE.Vector3()
    const sc = new THREE.Vector3()
    const tint = new THREE.Color()
    for (const list of cobbleBuckets) {
      if (!list.length) continue
      const mesh = new THREE.InstancedMesh(this.cobbleGeo!, this.cobbleMat, list.length)
      const box = new THREE.Box3()
      let maxY = -Infinity
      list.forEach((c, idx) => {
        q.setFromAxisAngle(up, c.yaw)
        m.compose(p.set(c.x, c.y, c.z), q, sc.set(c.scaleXZ, c.scaleY, c.scaleXZ))
        mesh.setMatrixAt(idx, m)
        mesh.setColorAt(idx, tint.setRGB(c.shade, c.shade * 0.98, c.shade * 0.94))
        box.expandByPoint(p.set(c.x, c.y, c.z))
        if (c.y + c.scaleY > maxY) maxY = c.y + c.scaleY
      })
      box.expandByScalar(12)
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
      mesh.boundingBox = box
      const sphere = box.getBoundingSphere(new THREE.Sphere())
      mesh.boundingSphere = sphere
      mesh.castShadow = false
      mesh.receiveShadow = resolvedQualityProfile() !== 'mobile'
      mesh.matrixAutoUpdate = false
      mesh.name = 'seabed-cobbles'
      this.patches.push({ mesh, sphere, fullCount: list.length, shown: -1, isCobble: true, maxY })
      this.group.add(mesh)
    }

    yield
    // 2. Seagrass meadows (InstancedBufferGeometry sharing the unified flora interleaved layout)
    const grassBuckets = bucketizePatch(layout.grass, patchIdx, subSeed(data.seed, 912))
    const { buffer: grassBuf, index: grassIdx } = this.floraBuffer(this.grassBase!)
    for (const list of grassBuckets) {
      if (!list.length) continue
      const geom = new THREE.InstancedBufferGeometry()
      const part = (size: number, offset: number) => new THREE.InterleavedBufferAttribute(grassBuf, size, offset)
      geom.setAttribute('position', part(3, 0))
      geom.setAttribute('normal', part(3, 3))
      geom.setAttribute('color', part(3, 6))
      geom.setAttribute('floraSurf', part(FLORA_SURF, 9))
      geom.setAttribute('floraMorphPos', part(3, 13))
      geom.setAttribute('floraMorphNor', part(3, 16))
      geom.setAttribute('floraMorphCol', part(3, 19))
      geom.setIndex(grassIdx)
      geom.instanceCount = list.length

      const origins = new Float32Array(list.length * 4)
      const spins = new Float32Array(list.length * 4)
      const tints = new Float32Array(list.length * 3)
      const glows = new Float32Array(list.length * 3)
      const box = new THREE.Box3()
      let maxY = -Infinity
      list.forEach((g, idx) => {
        origins[idx * 4] = g.x
        origins[idx * 4 + 1] = g.y
        origins[idx * 4 + 2] = g.z
        origins[idx * 4 + 3] = g.scale
        spins[idx * 4] = g.yaw
        spins[idx * 4 + 1] = g.phase
        spins[idx * 4 + 2] = g.scale
        spins[idx * 4 + 3] = 0
        tints[idx * 3] = g.r
        tints[idx * 3 + 1] = g.g
        tints[idx * 3 + 2] = g.b
        glows[idx * 3] = g.r * 0.28
        glows[idx * 3 + 1] = g.g * 0.92
        glows[idx * 3 + 2] = g.b * 0.86
        box.expandByPoint(p.set(g.x, g.y, g.z))
        if (g.y + g.scale > maxY) maxY = g.y + g.scale
      })
      box.expandByScalar(12)
      geom.setAttribute('floraOrigin', new THREE.InstancedBufferAttribute(origins, 4))
      geom.setAttribute('floraSpin', new THREE.InstancedBufferAttribute(spins, 4))
      geom.setAttribute('floraTint', new THREE.InstancedBufferAttribute(tints, 3))
      geom.setAttribute('floraGlow', new THREE.InstancedBufferAttribute(glows, 3))
      geom.boundingBox = box
      const sphere = box.getBoundingSphere(new THREE.Sphere())
      geom.boundingSphere = sphere

      const mesh = new THREE.Mesh(geom, this.floraMat)
      mesh.userData.floraSpecies = FLORA_SPECIES.grass
      mesh.frustumCulled = true
      mesh.castShadow = false
      mesh.receiveShadow = resolvedQualityProfile() !== 'mobile'
      mesh.matrixAutoUpdate = false
      mesh.name = 'seabed-grass'
      this.patches.push({ mesh, sphere, fullCount: list.length, shown: -1, isCobble: false, maxY })
      this.group.add(mesh)
    }

    yield
    // 3. Alien kelp forests, exotic seaweeds, and lantern plumes (InstancedBufferGeometry per patch)
    // Draw density selects a prefix of each deterministically shuffled patch bucket (#600).
    // Reuse the exact same bucket order for collision and shaft contact so reducing underwater
    // detail thins every grove uniformly and never leaves invisible stems.
    for (const bucket of kelpBuckets) {
      bucket.forEach((plant, index) => this.visibleFrom.set(plant, (index + 0.5) / bucket.length))
    }
    // The same order again for the shafts a vehicle brushes (seaShaft.ts): a plant that is not drawn does not touch.
    const shafts = this.shafts = new SeaShafts(data.size)
    for (const bucket of kelpBuckets) for (const plant of bucket) shafts.add({ x: plant.x, y: plant.y, z: plant.z, height: plant.height, scale: plant.girth, kind: 'kelp', from: this.visibleFrom.get(plant)! })
    // Seagrass is felt as a meadow: a soft drag on a hull down in it (issue 465).
    for (const tuft of layout.grass) shafts.addMeadow(tuft.x, tuft.y, tuft.z, 0.9 * tuft.scale)
    const seaweedBuckets = bucketizePatch(layout.seaweed, patchIdx, subSeed(data.seed, 914))
    const lanternBuckets = bucketizePatch(layout.lanterns, patchIdx, subSeed(data.seed, 915))
    for (const [buckets, kind] of [[seaweedBuckets, 'seaweed'], [lanternBuckets, 'lantern']] as const) {
      for (const bucket of buckets) bucket.forEach((plant, index) => shafts.add({ x: plant.x, y: plant.y, z: plant.z, height: plant.height, scale: plant.scaleXZ, kind, from: (index + 0.5) / bucket.length }))
    }
    this.buildFloraPatches(kelpBuckets, this.kelpBase!, FLORA_SPECIES.kelp, 'seabed-kelp', item => item.girth, 14, this.kelpDetailBase!)
    yield
    this.buildFloraPatches(seaweedBuckets, this.seaweedBase!, FLORA_SPECIES.seaweed, 'seabed-seaweed', item => item.scaleXZ, 10)
    this.buildFloraPatches(lanternBuckets, this.lanternBase!, FLORA_SPECIES.lantern, 'seabed-lanterns', item => item.scaleXZ, 9)
    yield

    // 4. On the reef cull each school separately but draw each species once.
    const schools = REEF_FISH.map((): THREE.Mesh<THREE.InstancedBufferGeometry>[] => [])
    const fishBuckets = new Map<number | string, SeabedFishItem[]>()
    for (const f of layout.fish) {
      const key = f.species === undefined ? patchIdx(f.cx, f.cz) : `${f.cx},${f.cz}`
      let list = fishBuckets.get(key)
      if (!list) fishBuckets.set(key, list = [])
      list.push(f)
    }
    for (const list of fishBuckets.values()) {
      const geom = new THREE.InstancedBufferGeometry()
      const species = list[0].species
      if (species === undefined) {
        const fishBase = this.fishBase ??= buildFishBase()
        geom.setAttribute('position', new THREE.BufferAttribute(fishBase.pos, 3))
        geom.setAttribute('normal', new THREE.BufferAttribute(fishBase.nor, 3))
        geom.setAttribute('color', new THREE.BufferAttribute(fishBase.col, 3))
        geom.setAttribute('fishSurf', new THREE.BufferAttribute(fishBase.surf, FISH_SURF))
        geom.setIndex(new THREE.BufferAttribute(fishBase.index!, 1))
      }
      geom.instanceCount = list.length

      const centers = new Float32Array(list.length * 3)
      const orbits = new Float32Array(list.length * 4)
      const tints = new Float32Array(list.length * 4)
      const box = new THREE.Box3()
      let maxY = -Infinity
      list.forEach((f, idx) => {
        centers[idx * 3] = f.cx
        centers[idx * 3 + 1] = f.cy
        centers[idx * 3 + 2] = f.cz
        orbits[idx * 4] = f.radius
        orbits[idx * 4 + 1] = f.speed
        orbits[idx * 4 + 2] = f.phase
        orbits[idx * 4 + 3] = f.bobAmp
        tints[idx * 4] = f.r
        tints[idx * 4 + 1] = f.g
        tints[idx * 4 + 2] = f.beat ?? f.b
        tints[idx * 4 + 3] = f.scale
        box.expandByPoint(p.set(f.cx, f.cy, f.cz))
        if (f.cy + f.bobAmp + f.scale > maxY) maxY = f.cy + f.bobAmp + f.scale
      })
      box.expandByScalar(16)
      geom.setAttribute('shoalCenter', new THREE.InstancedBufferAttribute(centers, 3))
      geom.setAttribute('fishOrbit', new THREE.InstancedBufferAttribute(orbits, 4))
      geom.setAttribute('fishTint', new THREE.InstancedBufferAttribute(tints, 4))
      geom.boundingBox = box
      const sphere = box.getBoundingSphere(new THREE.Sphere())
      geom.boundingSphere = sphere

      const mesh = new THREE.Mesh(geom, this.fishMaterial(species !== undefined))
      mesh.frustumCulled = true
      mesh.castShadow = false
      mesh.receiveShadow = resolvedQualityProfile() !== 'mobile'
      mesh.matrixAutoUpdate = false
      mesh.name = 'seabed-fish'
      const offsets = new THREE.InstancedBufferAttribute(new Float32Array(list.length*2),2).setUsage(THREE.StreamDrawUsage)
      geom.setAttribute('fishSeparation',offsets)
      const shoalEntry: PatchEntry = { mesh, sphere, fullCount: list.length, shown: -1, isCobble: false, maxY, shoal: {fish:list,offsets,displaced:false} }
      this.patches.push(shoalEntry)
      this.shoalPatches.push(shoalEntry)
      if (species === undefined) this.group.add(mesh)
      else schools[species].push(mesh)
    }
    // A synchronous rebuild may be our first visit to Tropic, without a warmup.
    if (this.paint) {
      drain(this.paint)
      this.paint = undefined
    }
    for (const [kind, members] of schools.entries()) {
      if (!members.length) continue
      const draw = new ReefSchools(kind, members)
      this.reefSchools.push(draw)
      this.group.add(draw.mesh)
    }

    markStaticCurveTree(this.group)
    this.built = true
    const within = this.rebuilding
    this.rebuilding = true
    try { this.update() } finally { this.rebuilding = within }
  }

  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (!this.built) {
      const data = this.sampler.data
      if (data.settings.dry > 0 || hasMarsOceans(data.settings) || (worldSeaKind.value as number) !== 1 || seaFrozen()) return
      // Chimneys share cobbleMat and exact stone vertex attributes with seabed-cobbles.
      yield this.chimneys.mesh
      for (const mesh of this.ensureWarmMeshes()) yield mesh
      if (thermalVents.value > 0 && hasMarineEcosystem(data)) {
        for (const mesh of this.ventFauna.precompileMeshes()) yield mesh
      }
      return
    }
    if (this.sites.length > 0) {
      yield this.chimneys.mesh
      if (thermalVents.value > 0) {
        for (const mesh of this.ventFauna.precompileMeshes()) yield mesh
      }
    }
    const seen = new Set<string>()
    for (const entry of this.patches) {
      if (seen.has(entry.mesh.name)) continue
      seen.add(entry.mesh.name)
      yield entry.shoal && this.reefSchools.length ? this.reefSchools[0].mesh : entry.mesh
      // The kelp's full-detail form uses the same material; warmed with it so showing it builds nothing.
      if (entry.detail) yield entry.detail.mesh
      if (seen.size === 6) break
    }
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  private lastShoalDt = -1
  private lastShoalEase = 0

  private partShoal(shoal: NonNullable<PatchEntry['shoal']>, dt: number, size: number) {
    const reactive = reactiveFauna.value > 0
    if (!reactive && !shoal.displaced) return
    if (dt !== this.lastShoalDt) {
      this.lastShoalDt = dt
      this.lastShoalEase = 1 - Math.exp(-6 * dt)
    }
    const p=this.vehicleVec, t=this.swimClock, ease=this.lastShoalEase, a=shoal.offsets
    const arr=a.array as Float32Array
    const hlOn=headlightsEnabled.value || headlightFadeIn.value>0 || headlightFadeOut.value>0
    const wasDisplaced=shoal.displaced
    let displaced=false
    let centerX=Infinity, centerZ=Infinity, sourceY=p.y, speed=this.fishSpeed
    let dx=0, dz=0, distXZSq=Infinity, school=0, school17=0
    const half=size*0.5, invSize=1/size
    const t023=t*0.23, t031=t*0.31, t09=t*0.9
    const beam=this.schoolBeam.copy(fishLamp)
    const vehicles=shoalTraffic.vehicles
    for (let i=0;i<shoal.fish.length;i++) {
      const f=shoal.fish[i]
      if (f.cx!==centerX || f.cz!==centerZ) {
        centerX=f.cx
        centerZ=f.cz
        school=f.cx*0.37+f.cz*0.21
        school17=school*1.7
        sourceY=p.y
        speed=this.fishSpeed
        beam.copy(fishLamp)
        dx=p.x-f.cx
        if (dx>half || dx<-half) dx-=size*Math.round(dx*invSize)
        dz=p.z-f.cz
        if (dz>half || dz<-half) dz-=size*Math.round(dz*invSize)
        distXZSq=dx*dx+dz*dz
        const pdy=p.y-f.cy
        let nearest=distXZSq+pdy*pdy
        for (let vi=0;vi<vehicles.length;vi++) {
          const v=vehicles[vi]
          let vdx=v.x-f.cx
          if (vdx>half || vdx<-half) vdx-=size*Math.round(vdx*invSize)
          let vdz=v.z-f.cz
          if (vdz>half || vdz<-half) vdz-=size*Math.round(vdz*invSize)
          const vxz=vdx*vdx+vdz*vdz
          const vdy=v.y-f.cy
          const d=vxz+vdy*vdy
          if (d+0.1>=nearest) continue
          nearest=d
          dx=vdx; dz=vdz; distXZSq=vxz
          sourceY=v.y
          speed=Math.sqrt(v.vx*v.vx+v.vy*v.vy+v.vz*v.vz)
          beam.set(v.fx,v.fy,v.fz,hlOn ? v.beam : 0)
        }
      }
      const reach=20+1.24*f.radius
      const inRange=reactive && distXZSq < reach*reach
      if (!inRange && !wasDisplaced) continue
      const out=this.separation.set(0,0)
      // Reject the whole orbit before evaluating it. The school's course is the same loop
      // as swimAt in the vertex shader, sampled once per nearby fish rather than per vertex.
      if (inRange) {
        const reef = f.species !== undefined
        const turn=f.phase+t*f.speed+Math.sin(t023+(reef ? school : f.phase*3.1))*0.3
        const r=f.radius*(reef ? 1+Math.sin(t031+school)*REEF_SWELL : 1+Math.sin(turn*2+school)*0.16+Math.sin(t031+f.phase*7)*0.08)
        const y=(Math.sin(turn+school17)*0.6+Math.sin(t09+(f.beat ?? f.phase*2.3))*0.4)*f.bobAmp
        fishSeparation(dx+Math.cos(turn)*r,f.cy+y-sourceY,dz+Math.sin(turn)*r*(reef ? 1 : .75),speed,beam,out)
      }
      const i2=i*2
      let x=arr[i2],z=arr[i2+1]
      if (x===0 && z===0 && out.x===0 && out.y===0) continue
      x+=(out.x-x)*ease
      z+=(out.y-z)*ease
      if (Math.abs(x)+Math.abs(z)<0.001) { x=0; z=0 }
      if (x || z) displaced=true
      arr[i2]=x; arr[i2+1]=z
    }
    if (displaced || wasDisplaced) {
      a.clearUpdateRanges()
      a.addUpdateRange(0,shoal.fish.length*2)
      a.needsUpdate=true
    }
    shoal.displaced=displaced
  }

  /**
   * While this returns true, update() does not replant for a changed sea (#904). The terrain sets
   * it for a staged rebuild: the sea changes first, and a replant then is on the ground about to
   * be replaced, thrown away when the rebuild plants the new one.
   */
  holdRebuild: (() => boolean) | null = null

  update(dt = 0): void {
    if (this.disposed) return
    syncVegBlend()
    const sea = seaLevel()
    const seaKind = worldSeaKind.value as number
    const frozen = seaFrozen()
    // Never from inside a rebuild, and never because the sea's level is not a number both times (issue 419).
    if (!this.rebuilding && !this.holdRebuild?.() && (!this.built || seaKind !== this.builtSeaKind || frozen !== this.builtFrozen || (!Object.is(sea, this.builtSea) && seaSettled()))) {
      const hadSync = Number.isFinite(this.lastSyncX) && Number.isFinite(this.lastSyncZ)
      this.rebuild()
      if (hadSync) this.syncColliders(this.lastSyncX, this.lastSyncZ)
      return
    }
    const density = Math.max(0, Math.min(1, waterSeabedLife.value))
    // The wake swings whether or not the seabed's own plants are drawn: the reef's soft ones read it too.
    this.stirWake(dt)
    if (this.camera) {
      const ventsOn = thermalVents.value > 0
      this.chimneys.update(this.sites, this.camera.position, this.sampler, ventsOn)
      this.ventFauna.update(this.sites, this.camera.position, this.sampler, sea, ventsOn && this.farVents.mayDraw(this.camera.position))
    }
    if (!(density > 0) || !this.patches.length) {
      this.group.visible = false
      return
    }
    this.group.visible = true
    const cam = this.camera
    const c = cam?.position
    const q = cam?.quaternion
    const size = this.sampler.data.size
    const halfSize = size * 0.5
    const invSize = 1 / size
    // Skip deep seabed patches hidden behind Beer-Lambert water extinction + Fresnel from land.
    // On landlocked multi-lake worlds, resolve the nearest lake's surface elevation for camera altitude checks.
    const landlocked = isLandlocked(this.sampler.data.settings)
    let effSea = sea
    if (landlocked && c) {
      let bestGap = Infinity
      const inland = this.sampler.data.inlandLakes
      if (inland) {
        for (let i = 0; i < inland.length; i++) {
          const lk = inland[i]
          const dx = wrapDelta(lk.x, c.x, size), dz = wrapDelta(lk.z, c.z, size)
          const gap = Math.hypot(dx, dz) - lk.radius
          if (gap < bestGap) { bestGap = gap; effSea = lk.surface }
        }
      }
      const lava = this.sampler.data.lava
      if (lava?.lake) {
        const dx = wrapDelta(lava.lake.x, c.x, size), dz = wrapDelta(lava.lake.z, c.z, size)
        const gap = Math.hypot(dx, dz) - lava.lake.radius
        if (gap < bestGap) { bestGap = gap; effSea = lava.lake.surface }
      }
      if (lava?.pools) {
        for (let i = 0; i < lava.pools.length; i++) {
          const pl = lava.pools[i]
          const dx = wrapDelta(pl.x, c.x, size), dz = wrapDelta(pl.z, c.z, size)
          const gap = Math.hypot(dx, dz) - pl.radius
          if (gap < bestGap) { bestGap = gap; effSea = pl.surface }
        }
      }
    }
    const aboveSea = !!c && c.y > effSea + 1.5
    const isMobile = resolvedQualityProfile() === 'mobile'
    const clarity = waterClarity.value
    const deepCutoffY = landlocked
      ? -Infinity
      : isMobile && aboveSea
        ? effSea - Math.min(12, Math.max(8, clarity * 1.1))
        : effSea - Math.max(18, clarity * 1.8)
    const maxDist = aboveSea
      ? Math.min(this.drawDistance, isMobile ? 75 : 140)
      : Math.min(this.drawDistance, isMobile ? Math.max(65, clarity * 3.2) : Math.max(110, clarity * 4.5))
    const proj0 = cam ? cam.projectionMatrix.elements[0] : 0
    const hasFrustum = !!cam && (cam as THREE.PerspectiveCamera).isPerspectiveCamera === true && Math.abs(proj0) > 1e-6
    const morphOn = waterKelpMorph.value > 0
    const kelpReach = Math.max(0, waterKelpDetail.value) * (morphOn ? KELP_LOD_REACH[levelNumber(qualityLevel.value)] : 1) * (isMobile ? 0.5 : 1)
    const kelpHold = morphOn && kelpReach > 0 ? KELP_LOD_HOLD : 0
    const kelpBand = kelpHold > 0 ? kelpHold : kelpReach > 0 ? Math.max(0, waterKelpFade.value) : 0
    const kelpLimit = kelpReach + kelpBand
    const wantKelpFade = !morphOn && kelpBand > 0
    if (wantKelpFade !== this.kelpFadeActive) {
      this.kelpFadeActive = wantKelpFade
      this.floraMat.opacityNode = wantKelpFade ? this.kelpFadeOpacity : null
      this.floraMat.alphaTest = wantKelpFade ? 0.5 : 0
      this.floraMat.needsUpdate = true
    }
    const hs = horizonState()
    const curved = hs.invR > 0
    const hx = hs.x, hz = hs.z, hR = hs.R, eyeMargin = hs.eyeAngleMargin
    const camX = c ? c.x : NaN, camY = c ? c.y : NaN, camZ = c ? c.z : NaN
    const camPoseMoved = !!c && (camX !== this.cullCx || camY !== this.cullCy || camZ !== this.cullCz
      || (!!q && (q.x !== this.lastCamQx || q.y !== this.lastCamQy || q.z !== this.lastCamQz || q.w !== this.lastCamQw)))
    if (hasFrustum && (camPoseMoved || this.cullDirty)) {
      cam.updateMatrixWorld()
      if (q) { this.lastCamQx = q.x; this.lastCamQy = q.y; this.lastCamQz = q.z; this.lastCamQw = q.w }
    }
    const camInv = hasFrustum ? cam.matrixWorldInverse.elements : null
    const densityChanged = density !== this.cullDensity
    let cullChanged = this.cullDirty
      || densityChanged
      || (c ? camPoseMoved : !Number.isNaN(this.cullCx))
      || proj0 !== this.lastProj0
      || effSea !== this.cullSea
      || clarity !== this.cullClarity
      || maxDist !== this.cullMaxDist
      || kelpReach !== this.cullKelpReach
      || kelpHold !== this.cullKelpHold
      || kelpBand !== this.cullKelpBand
      || (curved ? (hx !== this.cullHx || hz !== this.cullHz || hR !== this.cullHR || eyeMargin !== this.cullEyeMargin) : this.cullHR !== 0)
    if (!cullChanged && camInv) {
      for (let i = 0; i < 16; i++) {
        if (camInv[i] !== this.lastCamMat[i]) { cullChanged = true; break }
      }
    }
    if (!cullChanged) {
      for (let si = 0; si < this.shoalPatches.length; si++) {
        const sp = this.shoalPatches[si]
        if (sp.mesh.visible) this.partShoal(sp.shoal!, dt, size)
      }
      for (const reef of this.reefSchools) reef.sync()
      return
    }
    this.cullDirty = false
    this.lastProj0 = proj0
    this.cullDensity = density
    this.cullCx = camX
    this.cullCy = camY
    this.cullCz = camZ
    this.cullSea = effSea
    this.cullClarity = clarity
    this.cullMaxDist = maxDist
    this.cullKelpReach = kelpReach
    this.cullKelpHold = kelpHold
    this.cullKelpBand = kelpBand
    this.cullHx = curved ? hx : 0
    this.cullHz = curved ? hz : 0
    this.cullHR = curved ? hR : 0
    this.cullEyeMargin = curved ? eyeMargin : 0
    if (cam && camInv) {
      for (let i = 0; i < 16; i++) this.lastCamMat[i] = camInv[i]
      this.projScreen.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
      this.frustum.setFromProjectionMatrix(this.projScreen)
    }

    const hBase = this.patchHorizonBase
    if (curved && this.patchTopAngleR !== hR) {
      this.patchTopAngleR = hR
      hBase.length = this.patches.length
      for (let pi = 0; pi < this.patches.length; pi++) {
        const s = this.patches[pi].sphere
        const top = s.center.y + s.radius
        hBase[pi] = Math.acos(hR / (hR + (top > 0 ? top : 0) + 2)) * hR + s.radius
      }
    }
    const eyeDist = curved ? eyeMargin * hR : 0
    for (let pi = 0; pi < this.patches.length; pi++) {
      const entry = this.patches[pi]
      let shown = entry.shown
      if (densityChanged || shown < 0) {
        // Keep freshwater mobile pondweed & fish abundant while holding Phone Medium triangle budgets.
        const freshMobileScale = isMobile && isFreshwaterWorld(this.sampler.data)
          ? (entry.mesh.name === 'seabed-grass' ? 0.55 : entry.mesh.name === 'seabed-fish' ? 0.62 : 1)
          : 1
        shown = Math.max(0, Math.round(entry.fullCount * density * freshMobileScale))
        entry.shown = shown
        if (entry.isCobble) {
          (entry.mesh as THREE.InstancedMesh).count = shown
        } else if (!entry.detail || !entry.detail.dealt) {
          (entry.mesh.geometry as THREE.InstancedBufferGeometry).instanceCount = shown
        }
      }
      if (shown <= 0 || (aboveSea && entry.maxY < deepCutoffY)) {
        entry.mesh.visible = false
        if (entry.detail) {
          entry.detail.mesh.visible = false
          ;(entry.detail.mesh.geometry as THREE.InstancedBufferGeometry).instanceCount = 0
        }
        continue
      }
      // Small benthic flora (30 cm seagrass, cobbles, plumes, seaweed) are sub-pixel and hidden
      // behind Fresnel surface reflection when viewed from high above sea level on dry hills.
      if (aboveSea) {
        const alt = camY - effSea
        const n = entry.mesh.name
        const tooHigh =
          (n === 'seabed-grass' && alt > (isMobile ? 8 : 16)) ||
          (isMobile && (
            ((n === 'seabed-cobbles' || n === 'seabed-lanterns') && alt > 10) ||
            (n === 'seabed-seaweed' && alt > 12) ||
            (n === 'seabed-kelp' && alt > 26)
          ))
        if (tooHigh) {
          entry.mesh.visible = false
          if (entry.detail) {
            entry.detail.mesh.visible = false
            ;(entry.detail.mesh.geometry as THREE.InstancedBufferGeometry).instanceCount = 0
          }
          continue
        }
      }
      if (!c) {
        entry.mesh.visible = true
        continue
      }
      const s = entry.sphere
      const scx = s.center.x, scz = s.center.z
      const rawDx = camX - scx, rawDz = camZ - scz
      const ox = rawDx > halfSize || rawDx < -halfSize ? size * Math.round(rawDx * invSize) : 0
      const oz = rawDz > halfSize || rawDz < -halfSize ? size * Math.round(rawDz * invSize) : 0
      if (ox !== entry.mesh.position.x || oz !== entry.mesh.position.z) {
        entry.mesh.position.set(ox, 0, oz)
        entry.mesh.updateMatrix()
      }
      const cx = scx + ox, cz = scz + oz
      const dx = cx - camX, dy = s.center.y - camY, dz = cz - camZ
      const distSq = dx * dx + dy * dy + dz * dz
      const maxR = maxDist + s.radius
      let visible = distSq < maxR * maxR
      if (visible && curved) {
        const hdx = cx - hx, hdz = cz - hz
        const hDist = eyeDist + hBase[pi]
        visible = hdx * hdx + hdz * hdz <= hDist * hDist
      }
      if (visible && hasFrustum) {
        this.cullSphere.center.set(cx, s.center.y, cz)
        this.cullSphere.radius = s.radius + 16
        visible = this.frustum.intersectsSphere(this.cullSphere)
      }
      // Conservative 3-ray terrain ridge occlusion from dry land: skip underwater patches wholly
      // hidden behind an opaque island/hill so mobile tile-based GPUs skip their swaying vertices.
      if (visible && aboveSea && camY > effSea + 2.5 && entry.maxY < effSea) {
        const horizDist = Math.hypot(dx, dz)
        if (horizDist > s.radius + 12) {
          const invH = 1 / horizDist
          const ux = dx * invH, uz = dz * invH
          const nearD = horizDist - s.radius
          const topY = entry.maxY + 2
          const t = 0.5
          const midD = nearD * t
          const rayY = camY + (topY - camY) * t + 2.5
          const lat = s.radius * 0.35
          const mx = camX + ux * midD, mz = camZ + uz * midD
          const px = -uz * lat, pz = ux * lat
          const hMid = this.sampler.heightAt(wrapCoord(mx, size), wrapCoord(mz, size))
          if (hMid > rayY) {
            const hL = this.sampler.heightAt(wrapCoord(mx + px, size), wrapCoord(mz + pz, size))
            const hR = this.sampler.heightAt(wrapCoord(mx - px, size), wrapCoord(mz - pz, size))
            if (hL > rayY && hR > rayY) visible = false
          }
        }
      }
      entry.mesh.visible = visible
      if (entry.shoal && visible) this.partShoal(entry.shoal, dt, size)
      if (entry.detail) {
        const detailMax = kelpLimit + s.radius
        const inDetail = visible && kelpReach > 0 && distSq <= detailMax * detailMax
        this.sortDetail(entry, entry.detail, shown, camX - ox, camY, camZ - oz, inDetail, kelpReach, kelpHold, kelpBand)
      }
    }
    for (const reef of this.reefSchools) reef.sync()
  }

  /**
   * Deal a kelp patch's plants between its two meshes: those within water.kelpDetail metres
   * of the camera to the full-detail mesh, the rest to the plain one, and those in the
   * water.kelpFade metres between to both, each drawn through its share of a screen pattern. (cx, cy, cz) is the
   * camera in the patch's own coordinates and `gap` its distance from the patch's bounds.
   *
   * A patch out of range is left exactly as planted and costs a comparison. One in range is
   * dealt again each frame: a few dozen plants, four small buffers. Both meshes use the kelp
   * material, so a plant changing form builds nothing.
   */
  private sortDetail(
    entry: PatchEntry, d: PatchDetail, shown: number, cx: number, cy: number, cz: number, inDetail: boolean,
    reach: number, hold: number, band: number,
  ): void {
    // With water.kelpMorph on, the detail distance follows the graphics level, a plant in its
    // full form keeps it `hold` metres past that distance, and there is no stippled fade.
    const farGeom = entry.mesh.geometry as THREE.InstancedBufferGeometry, nearGeom = d.mesh.geometry as THREE.InstancedBufferGeometry
    if (!inDetail) {
      d.mesh.visible = false
      if (!d.dealt) {
        farGeom.instanceCount = shown
        return
      }
      // Back to as planted: every plant plain and whole, in its own order.
      d.far.origins.set(d.source.origins); d.far.spins.set(d.source.spins); d.far.tints.set(d.source.tints); d.far.glows.set(d.source.glows)
      farGeom.instanceCount = shown
      this.touchFlora(farGeom, shown)
      nearGeom.instanceCount = 0
      d.dealt = false
      d.lastShown = -1
      d.minEdgeSq = 0
      d.full.fill(0)
      return
    }
    const src = d.source
    const reachHold = reach + hold
    const reachSq = reach * reach, reachHoldSq = reachHold * reachHold
    if (hold > 0 && d.dealt && shown === d.lastShown && reach === d.lastReach && hold === d.lastHold) {
      const dcx = cx - d.lastCx, dcy = cy - d.lastCy, dcz = cz - d.lastCz
      const movedSq = dcx * dcx + dcy * dcy + dcz * dcz
      let changed = false
      let minEdge = Infinity
      if (!(movedSq < d.minEdgeSq)) {
        for (let i = 0; i < shown; i++) {
          const i4 = i * 4
          const x = src.origins[i4] - cx, y = src.origins[i4 + 1] + src.origins[i4 + 3] * 0.5 - cy, z = src.origins[i4 + 2] - cz
          const distSq = x * x + y * y + z * z
          const full = distSq < reachSq || (d.full[i] === 1 && distSq < reachHoldSq)
          if ((full ? 1 : 0) !== d.full[i]) { changed = true; break }
          if (full) {
            const thresh = reachHold - minEdge
            if (thresh <= 0 || distSq > thresh * thresh) {
              const margin = reachHold - Math.sqrt(distSq)
              if (margin < minEdge) minEdge = margin
            }
          } else {
            const thresh = reach + minEdge
            if (distSq < thresh * thresh) {
              const margin = Math.sqrt(distSq) - reach
              if (margin < minEdge) minEdge = margin
            }
          }
        }
        if (!changed) {
          d.lastCx = cx; d.lastCy = cy; d.lastCz = cz
          d.minEdgeSq = minEdge > 0 ? minEdge * minEdge : 0
        }
      }
      if (!changed) {
        nearGeom.instanceCount = d.lastNearCount
        farGeom.instanceCount = d.lastFarCount
        d.mesh.visible = d.lastNearCount > 0
        entry.mesh.visible = d.lastFarCount > 0
        if (d.mesh.position.x !== entry.mesh.position.x || d.mesh.position.z !== entry.mesh.position.z) {
          d.mesh.position.copy(entry.mesh.position)
          d.mesh.updateMatrix()
        }
        return
      }
    } else if (hold <= 0 && d.dealt && shown === d.lastShown && reach === d.lastReach && band === d.lastBand && d.lastHold <= 0) {
      const dcx = cx - d.lastCx, dcy = cy - d.lastCy, dcz = cz - d.lastCz
      if (dcx * dcx + dcy * dcy + dcz * dcz < 0.01) {
        nearGeom.instanceCount = d.lastNearCount
        farGeom.instanceCount = d.lastFarCount
        d.mesh.visible = d.lastNearCount > 0
        entry.mesh.visible = d.lastFarCount > 0
        if (d.mesh.position.x !== entry.mesh.position.x || d.mesh.position.z !== entry.mesh.position.z) {
          d.mesh.position.copy(entry.mesh.position)
          d.mesh.updateMatrix()
        }
        return
      }
    }
    let n = 0, f = 0
    let minEdge = Infinity
    const reachBandSq = (reach + band) * (reach + band)
    const invBand = band > 0 ? 1 / band : 0
    for (let i = 0; i < shown; i++) {
      const i4 = i * 4
      const x = src.origins[i4] - cx, y = src.origins[i4 + 1] + src.origins[i4 + 3] * 0.5 - cy, z = src.origins[i4 + 2] - cz
      const distSq = x * x + y * y + z * z
      if (hold > 0) {
        // Levels of detail: into the full form inside the detail distance, out of it only
        // `hold` metres beyond. Out there the full form is drawn in the plain form's shape.
        const full = distSq < reachSq || (d.full[i] === 1 && distSq < reachHoldSq)
        d.full[i] = full ? 1 : 0
        if (full) {
          const thresh = reachHold - minEdge
          if (thresh <= 0 || distSq > thresh * thresh) {
            const margin = reachHold - Math.sqrt(distSq)
            if (margin < minEdge) minEdge = margin
          }
          copyFloraPlant(src, d.near, n++, i, 0)
        } else {
          const thresh = reach + minEdge
          if (distSq < thresh * thresh) {
            const margin = Math.sqrt(distSq) - reach
            if (margin < minEdge) minEdge = margin
          }
          copyFloraPlant(src, d.far, f++, i, 0)
        }
      } else if (distSq < reachSq) {
        copyFloraPlant(src, d.near, n++, i, 0)
      } else if (band > 0 && distSq < reachBandSq) {
        // Changing form: how much of the full form shows, 1 at the inner edge to 0 at the outer.
        const dist = Math.sqrt(distSq)
        const full = Math.min(0.999, Math.max(0.001, 1 - (dist - reach) * invBand))
        copyFloraPlant(src, d.near, n++, i, -full)
        copyFloraPlant(src, d.far, f++, i, full)
      } else {
        copyFloraPlant(src, d.far, f++, i, 0)
      }
    }
    nearGeom.instanceCount = n
    farGeom.instanceCount = f
    if (n > 0) this.touchFlora(nearGeom, n)
    if (f > 0) this.touchFlora(farGeom, f)
    d.mesh.visible = n > 0
    entry.mesh.visible = f > 0
    if (d.mesh.position.x !== entry.mesh.position.x || d.mesh.position.z !== entry.mesh.position.z) {
      d.mesh.position.copy(entry.mesh.position)
      d.mesh.updateMatrix()
    }
    d.lastShown = shown
    d.lastReach = reach
    d.lastBand = band
    d.lastHold = hold
    d.lastCx = cx
    d.lastCy = cy
    d.lastCz = cz
    d.lastNearCount = n
    d.lastFarCount = f
    d.minEdgeSq = hold > 0 && minEdge > 0 ? minEdge * minEdge : 0
    d.dealt = true
  }

  private touchFlora(g: THREE.InstancedBufferGeometry, count: number): void {
    const o = g.getAttribute('floraOrigin') as THREE.InstancedBufferAttribute
    const s = g.getAttribute('floraSpin') as THREE.InstancedBufferAttribute
    const t = g.getAttribute('floraTint') as THREE.InstancedBufferAttribute
    const gl = g.getAttribute('floraGlow') as THREE.InstancedBufferAttribute
    o.clearUpdateRanges(); o.addUpdateRange(0, count * 4); o.needsUpdate = true
    s.clearUpdateRanges(); s.addUpdateRange(0, count * 4); s.needsUpdate = true
    t.clearUpdateRanges(); t.addUpdateRange(0, count * 3); t.needsUpdate = true
    gl.clearUpdateRanges(); gl.addUpdateRange(0, count * 3); gl.needsUpdate = true
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    seaWake.clear()
    this.movers.clear()
    this.told.clear()
    this.sites = []
    this.lastSyncX = NaN
    this.lastSyncZ = NaN
    this.clear()
    this.unregisterPrePassSkip()
    this.scene.remove(this.group)
    this.chimneys.dispose()
    this.farVents.dispose()
    this.ventFauna.dispose()
    this.cobbleGeo?.dispose()
    this.cobbleMat.dispose()
    this.floraMat.dispose()
    this.plainFishMat?.dispose()
    this.reefFishMat?.dispose()
    if (this.reefMap) deferTextureDispose(this.reefMap)
  }
}
