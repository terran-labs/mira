/**
 * What kind of world this is, asked by what it means rather than by which recipe made it (#762).
 *
 * Systems used to ask "is this the Sierra?" and "is this its glacial basin?" and infer the rest:
 * whether the sea is a freshwater lake, whether reef life and whale sharks belong in it, how
 * the sky's daylight reads. These queries name the property itself, so a system says what it
 * depends on and a new world recipe that shares a property gets the behaviour without being
 * named in every system. Each is derived from the world's settings alone, exactly as the old checks
 * were, so saved worlds of every revision keep their behaviour.
 */
import type { TerrainData } from './generate'
import { LOOK_MARS, marsRealismActive } from './marsRegolith'
import { alpineRevision } from './settings'
import { isGlacialBasin, isGlacialLandform, isSierra } from './glacialBasin'
import { isFeaturePermitted, resolveBiomeContext } from '../biomeCanon'

type WorldSettings = Pick<TerrainData, 'settings'>

/**
 * The world's standing water is a clear mountain lake rather than a sea: drawn with the lake
 * surface, its clear blue-green colours and the crowns of its shore reflected in it.
 */
export function hasMountainLakeWater(data: WorldSettings): boolean {
  return isSierra(data)
}

/**
 * The world's water is fresh: a basin lake with freshwater life on its bed, no salt-water reef,
 * kelp glow, sea grottos, sunken wrecks, space crabs or whale sharks.
 */
export function isFreshwaterWorld(data: WorldSettings): boolean {
  return isGlacialBasin(data)
}

/** Salt-water life belongs here: reefs, kelp glow, grottos, wrecks, crabs and whale sharks. */
export function hasMarineEcosystem(data: WorldSettings): boolean {
  return !isFreshwaterWorld(data)
}

/** The sky's clouds take the high, cold daylight of a glacial basin. */
export function usesGlacialDaylight(data: WorldSettings): boolean {
  return isGlacialBasin(data)
}

/** A lake bed takes the glacial basin's shore style (bright riparian crowns, headland willows). */
export function usesGlacialLakeBed(data: WorldSettings): boolean {
  return isGlacialBasin(data)
}

/** The world uses basaltic regolith float rocks (Mars realism). */
export function hasBasaltRegolith(data: WorldSettings, marsRealism: number): boolean {
  return Math.round(data.settings.look) === LOOK_MARS && marsRealismActive(data.settings.look, marsRealism)
}

/** The world has a glacial freshwater basin (Alpine relief 4). */
export function hasGlacialBasin(data: WorldSettings): boolean {
  return isGlacialBasin(data)
}

/** The world has the full glacial granite mountain landform (revision >= 1, 2048 m+). */
export function hasGlacialLandform(data: Pick<TerrainData, 'settings' | 'size'>): boolean {
  return isGlacialLandform(data)
}

/** The world hosts wet shoreline granite boulders and cobbles (revision >= 1 glacial shore). */
export function hasGlacialShoreBoulders(data: WorldSettings): boolean {
  // Revision 1's basin lake only: from revision 2 shore boulders follow every lake (#762, Option B).
  return isGlacialBasin(data) && alpineRevision(data.settings) === 1
}

/** The world uses the enclosed glacial basin terrain pass pipeline (basin + cliff shelter + forest). */
export function usesGlacialBasinPasses(data: WorldSettings): boolean {
  // Revisions 0 and 1 only, whose seed-designed basin frame the ground is carved to. From revision 2
  // an Alpine world runs the core generator, landlocked, with lakes throughout (#762).
  return isSierra(data) && alpineRevision(data.settings) <= 1
}

/** The world hosts deterministic Alpine valley fauna herds and shore residents. */
export function hasAlpineFaunaHabitat(data: WorldSettings): boolean {
  return isSierra(data) && isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), 'fauna:alpine-valley-fauna')
}

/** Alpine's airless grey moon: the one world with Alpine standing still in its sky (parentSky.ts). */
export function orbitsAlpine(data: WorldSettings): boolean {
  return Math.round(data.settings.look) === 7
}
