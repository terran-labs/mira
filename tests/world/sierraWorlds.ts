/**
 * The Alpine lake worlds the creature tests walk (#762): each seed at revision 0, today's fixed
 * basin, and revision 1, where the basin frame turns and moves the lake, pad and homes by seed.
 */
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { plantSierraErratics } from '../../src/world/terrain/sierraErratics'
import { plantSierraShoreStones } from '../../src/world/terrain/sierraShoreStoneLayout'
import { defaultTerrainSettings, KIND_ALPINE, LOOK_ALPINE } from '../../src/world/terrain/settings'
import { sierraBasinFrame } from '../../src/world/terrain/sierraBasinFrame'
import { padKeepOut } from '../../src/world/terrain/sierraFauna/species'
import type { CreatureWorld } from '../../src/world/creatures/plan'

export const SIERRA_SEEDS = [373048, 1, 4242, 90210] as const
/** Every seed at both revisions, as [seed, revision] rows for it.each. */
export const SIERRA_WORLDS = SIERRA_SEEDS.flatMap(seed => [[seed, 0], [seed, 1]] as [number, number][])

export const WATER = 0

export function sierraWorld(seed: number, revision: number) {
  const settings = { ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: 4, alpineRevision: revision }
  const terrain = generateTerrain(seed, settings)
  const sampler = new HeightSampler(terrain)
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const frame = sierraBasinFrame(terrain)
  const pad = padKeepOut(frame)
  // The forest, the erratics and the shore boulders all follow the frame, so at both revisions
  // routes are judged against every trunk and solid rock (shore boulders exist from revision 1).
  const trees = forestOccupancy(terrain)
  const erratics = plantSierraErratics(terrain, sampler)
  const rocks = [...erratics, ...plantSierraShoreStones(terrain, sampler, erratics)].filter(rock => rock.solid)
  const inRock = (x: number, z: number, r: number) => rocks.some(rock => Math.hypot(rock.x - x, rock.z - z) < rock.radius + r)
  // The same disc test the game's mount gives the planner (ProceduralTerrain.ts).
  const world: CreatureWorld = {
    seed, ground, water: WATER,
    clear: (x, z, r) => Math.hypot(x - pad.x, z - pad.z) > pad.radius + r && !trees.overlaps(x, z, r) && !inRock(x, z, r),
  }
  return { terrain, sampler, ground, frame, pad, trees, rocks, inRock, world }
}
