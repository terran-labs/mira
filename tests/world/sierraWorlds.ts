/**
 * Walk the same homes as the game. Saved Alpine worlds have a fixed or rotated basin.
 * On current worlds the primary lake beside the pad can be well above sea level.
 */
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { plantGlacialErratics } from '../../src/world/terrain/MarsRocks'
import { plantShoreBoulders } from '../../src/world/terrain/shoreBoulderLayout'
import { defaultTerrainSettings, KIND_ALPINE, LOOK_ALPINE } from '../../src/world/terrain/settings'
import { sierraBasinFrame } from '../../src/world/terrain/glacialBasinFrame'
import { usesGlacialBasinPasses } from '../../src/world/terrain/worldTraits'
import { multiLakeFaunaFrame, padKeepOut, type FaunaFrame } from '../../src/world/creatures/worldFauna/species'
import type { CreatureWorld } from '../../src/world/creatures/plan'
import { sharedTerrain } from './sharedTerrain'

export const SIERRA_SEEDS = [373048, 1, 4242, 90210] as const
/** Every seed on the current terrain and one saved game from each earlier revision. */
export const SIERRA_WORLDS: [number, number][] = [
  ...SIERRA_SEEDS.map((seed): [number, number] => [seed, 2]),
  [373048, 0], [1, 1],
]

export const WATER = 0
const alpine = planetById('alpine')!
const current = settingsForRecipe({ ...alpine, values: { ...alpine.values, ...ALPINE_SIERRA_SETTINGS } })

export function sierraWorld(seed: number, revision: number) {
  const terrain = revision >= 2
    ? sharedTerrain(seed, { ...current, alpineRevision: revision })
    : generateTerrain(seed, { ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: 4, alpineRevision: revision })
  const sampler = new HeightSampler(terrain)
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const basin = usesGlacialBasinPasses(terrain)
  const frame: FaunaFrame = basin ? sierraBasinFrame(terrain) : multiLakeFaunaFrame(terrain, sampler)
  const water = frame.waterY ?? WATER
  const pad = padKeepOut(frame)
  // Judge routes against trunks and solid rocks around the lake.
  const trees = forestOccupancy(terrain)
  const erratics = plantGlacialErratics(terrain, sampler)
  const rocks = [...erratics, ...plantShoreBoulders(terrain, sampler, erratics)].filter(rock => rock.solid)
  const inRock = (x: number, z: number, r: number) => rocks.some(rock => Math.hypot(rock.x - x, rock.z - z) < rock.radius + r)
  // The same disc test the game's mount gives the planner (ProceduralTerrain.ts).
  const world: CreatureWorld = {
    seed, ground, water,
    clear: (x, z, r) => Math.hypot(x - pad.x, z - pad.z) > pad.radius + r && !trees.overlaps(x, z, r) && !inRock(x, z, r),
  }
  return { terrain, sampler, ground, frame, pad, trees, rocks, inRock, world, water, basin }
}
