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
import { isGlacialBasin, isSierra } from './sierraBasin'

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
