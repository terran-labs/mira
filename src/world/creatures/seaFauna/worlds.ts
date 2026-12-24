/**
 * Sea residents of the Desert, the Mire and the old Badlands look (issue #863): what lives where, planned.
 *
 * Each world has a few animals of its own on top of the marine set it already shares (whale
 * sharks, jellies, mantas, shoals). Everything here is a pure function of the generated world
 * and the settled sea; every list is empty where the sea is not liquid salt water.
 *
 * - Desert: a sand grazer and her calf, sand rays, silver schools.
 * - Mire: mire walkers on the bed, mud hoppers at the water's edge, clouds of glowing fry.
 * - The old Badlands look: shell drifters that rise at dusk, with the Desert's sand rays and silver
 *   schools. The Badlands are a region of Mars now (#1093), but the seas of Mars are barren by design
 *   (hasMarsOceans), so this family stays on worlds saved or linked with the old look.
 */
import type { TerrainData } from '../../terrain/generate'
import { RECIPE_IDS } from '../../../../shared/recipes'
import { isOldBadlands } from '../regions'
import { whaleSharkWorldOf, type WhaleSharkSea } from '../../water/whaleSharks/world'
import { clearSand, seaBedOf } from './bed'
import {
  planDwellers, planHoppers, planPod, planSchools,
  type DwellerOptions, type DwellerPlan, type HopperOptions, type HopperPlan, type PodOptions, type PodPlan,
  type SchoolOptions, type SchoolPlan, type SwimSea,
} from '../swim/plan'

export const DESERT_LOOK = RECIPE_IDS.indexOf('desert')
export const MIRE_LOOK = RECIPE_IDS.indexOf('swamp')

const lookOf = (data: Pick<TerrainData, 'settings'>): number => Math.round(data.settings.look)
export const isDesertSea = (data: Pick<TerrainData, 'settings'>): boolean => lookOf(data) === DESERT_LOOK
export const isMireSea = (data: Pick<TerrainData, 'settings'>): boolean => lookOf(data) === MIRE_LOOK
export const isBadlandsSea = (data: Pick<TerrainData, 'settings'>): boolean => isOldBadlands(data.settings.look)

/**
 * The sand grazer and her calf. They travel slowly between feeding grounds and come up
 * together for one slow breath every four minutes. At a feeding ground with clear bed within
 * `GRAZE_BED` they sink to it at a glide and graze nose down, the calf beside the cow, then
 * rise to breathe; shallow grounds are chosen first. Where the bed is deeper than that there
 * is nothing to graze, and the pair doze afloat at the surface instead. Member 0 is the
 * mother; member 1 is drawn as the calf.
 */
export const SAND_GRAZERS: PodOptions = {
  stream: 30, members: 2, minDepth: 5, cruise: 1.1, mill: 0.35, stops: 3,
  breathEvery: 240, breathFor: 7, cruiseDepth: 3.2, leaps: 0, spyHops: 0, restFor: 200, stopDepth: 16, body: 1.6,
}
/** Deepest bed the grazers go down to feed on, metres under the surface (the lead's ruling, 23 December 2026). */
export const GRAZE_BED = 30
/** How large the calf is beside its mother. */
export const CALF_SCALE = 0.55

/** Sand rays: a hollow in open sand, and a slow glide out and back every four minutes. */
export const SAND_RAYS: DwellerOptions = {
  stream: 31, count: 3, minDepth: 4, maxDepth: 18, range: 16, speed: 0.7, cycle: 240, apart: 70, prefer: [],
}
/** Silver schools: a dense ball high in the water, ranging widely. */
export const SILVER_SCHOOLS: SchoolOptions = {
  stream: 32, schools: 3, fish: 90, minDepth: 8, above: 99, radius: 22, speed: 1.1, long: 2.2, wide: 1.5, tall: 1.2, prefer: [],
}

/** Mire walkers: a home under roots or a wreck, a short walk on the bed, most of the round at home. */
export const MIRE_WALKERS: DwellerOptions = {
  stream: 40, count: 4, minDepth: 1.5, maxDepth: 7, range: 6, speed: 0.16, cycle: 260, apart: 30, prefer: ['kelp', 'sunken'],
}
/** Seconds between a walker's trips up for air, and the seconds it takes rising and sinking. */
export const WALKER_GULP = { every: 110, up: 9, down: 16 } as const
/** Mud hoppers: groups in a hand's depth of water, their perches close enough that the longest hop is about two metres. */
export const MUD_HOPPERS: HopperOptions = {
  stream: 41, groups: 4, hoppers: 4, minDepth: 0.1, maxDepth: 0.45, spread: 0.8, apart: 60, everyMin: 5, everyMax: 13,
}
/** Glowing fry: small slow clouds low in shallow water. */
export const GLOW_FRY: SchoolOptions = {
  stream: 42, schools: 6, fish: 70, minDepth: 2, maxDepth: 6, above: 0.5, radius: 4, speed: 0.22, long: 1.1, wide: 0.9, tall: 0.5, prefer: ['kelp', 'sunken', 'reef'],
}

/**
 * Shell drifters: loose groups of four on a slow loop. The plan holds where; how deep they
 * hang follows the sun (`nightShare`), deep by day and near the surface at night.
 */
export const SHELL_DRIFTERS: SchoolOptions = {
  stream: 50, schools: 4, fish: 4, minDepth: 12, above: 1.2, radius: 9, speed: 0.12, long: 1.6, wide: 1.4, tall: 0.6, prefer: ['sunken', 'cave', 'reef'],
}
/** Water kept over a drifter at night, metres. */
export const DRIFTER_UNDER = 1.6

export interface DesertSeaPlan { sea: SwimSea; bed: SwimSea; grazers: PodPlan; rays: DwellerPlan; silver: SchoolPlan }
export interface MireSeaPlan { sea: SwimSea; bed: SwimSea; walkers: DwellerPlan; hoppers: HopperPlan; fry: SchoolPlan }
export interface BadlandsSeaPlan { sea: SwimSea; bed: SwimSea; drifters: SchoolPlan; rays: DwellerPlan; silver: SchoolPlan }

export function planDesertSea(data: TerrainData, s: WhaleSharkSea): DesertSeaPlan {
  const sea = whaleSharkWorldOf(data, s), floor = seaBedOf(data, sea)
  return { sea, bed: floor.bed, grazers: planPod(sea, SAND_GRAZERS, (x, z) => floor.open(x, z) && floor.bed.oceanDepthAt(x, z) <= GRAZE_BED), rays: planDwellers(floor.bed, SAND_RAYS, clearSand(floor, 0.2)), silver: planSchools(sea, SILVER_SCHOOLS) }
}

export function planMireSea(data: TerrainData, s: WhaleSharkSea): MireSeaPlan {
  const sea = whaleSharkWorldOf(data, s), floor = seaBedOf(data, sea)
  return { sea, bed: floor.bed, walkers: planDwellers(floor.bed, MIRE_WALKERS, clearSand(floor, 0.35)), hoppers: planHoppers(sea, MUD_HOPPERS), fry: planSchools(sea, GLOW_FRY) }
}

export function planBadlandsSea(data: TerrainData, s: WhaleSharkSea): BadlandsSeaPlan {
  const sea = whaleSharkWorldOf(data, s), floor = seaBedOf(data, sea)
  // The same rays and silver fish as the Desert, on streams of their own so the two worlds differ.
  return {
    sea,
    bed: floor.bed,
    drifters: planSchools(sea, SHELL_DRIFTERS),
    rays: planDwellers(floor.bed, { ...SAND_RAYS, stream: 51, count: 2 }, clearSand(floor, 0.2)),
    silver: planSchools(sea, { ...SILVER_SCHOOLS, stream: 52, schools: 2 }),
  }
}
