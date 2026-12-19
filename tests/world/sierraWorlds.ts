/**
 * The Alpine lake worlds the creature tests walk (#762): each seed at revision 0, today's fixed
 * basin, and revision 1, where the basin frame turns and moves the lake, pad and homes by seed.
 */
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { forestOccupancy } from '../../src/world/terrain/forest'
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
  // At revision 1 the forest is not yet placed through the basin frame, so its trees and rocks
  // stand where the old basin was and say nothing true about the new one. Routes there are
  // judged against water, slope and the pad only; at revision 0 the trees count as always.
  const trees = revision ? undefined : forestOccupancy(terrain)
  const world: CreatureWorld = {
    seed, ground, water: WATER,
    clear: (x, z, r) => Math.hypot(x - pad.x, z - pad.z) > pad.radius + r && !(trees?.overlaps(x, z, r) ?? false),
  }
  return { terrain, sampler, ground, frame, pad, trees, world }
}
