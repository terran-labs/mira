import { wrapDelta } from '../../../../shared/wrap'
import type { TerrainData } from '../../terrain/generate'
import type { HeightSampler } from '../../terrain/sampler'
import { Arrival, BEHIND } from '../arrival'
import type { WorldPlant } from '../plantClearance'
import { BANK_ROOM, HERD, planVolcanic, TORTOISE_SIZE } from './plan'

/** Ground that no plant may grow on. */
export interface BareGround { x: number; z: number; radius: number }

/** Metres between two of these circles, and how wide a line of sight stays free of leaves to either side. */
const APART = 1, SIGHT = 1

/**
 * For a plan that adds plants to Fire after the tortoises have their home (#863, #1093): the ground they walk on, and the lines along
 * which a visitor sees them from the start. A plant whose whole width keeps off every circle neither stands in their way nor hides
 * them, and they live in the same place with it as without it.
 *
 * Only for plants. It says nothing about where one may build, drive, land or fly: the pads, the roads and the way ahead are not in it.
 *
 * `clear` and `plants` are what the animals are given: the forest, and the plants that Fire had before. Pure and the same for every
 * player. It plans the herd once more, so ask once for a world and keep the answer.
 */
export function plantsLeaveBareForTortoises(data: TerrainData, sampler: HeightSampler, sea: number,
  clear: (x: number, z: number, radius: number) => boolean, plants: readonly WorldPlant[]): BareGround[] {
  const arrival = new Arrival(data, sampler, clear, plants), bare: BareGround[] = []
  const plan = planVolcanic(data, (x, z) => sampler.heightAt(x, z), sea, clear, arrival, plants)
  if (!plan) return bare
  const [a, b] = plan.groups[0].stops, dx = b.x - a.x, dz = b.z - a.z, long = Math.sqrt(dx * dx + dz * dz), hx = dx / long, hz = dz / long
  const line = (fromX: number, fromZ: number, toX: number, toZ: number, radius: number) => {
    const u = wrapDelta(fromX, toX, data.size), v = wrapDelta(fromZ, toZ, data.size), n = Math.ceil(Math.sqrt(u * u + v * v) / APART)
    for (let i = 0; i <= n; i++) bare.push({ x: fromX + u * i / n, z: fromZ + v * i / n, radius })
  }
  // A little more than the room itself, so that nothing grows into it between two circles.
  line(a.x, a.z, b.x, b.z, BANK_ROOM + .05)
  const eyeX = arrival.x - arrival.hx * BEHIND, eyeZ = arrival.z - arrival.hz * BEHIND
  for (const k of [0, .25, .5, .75, 1]) for (const [along, side, scale] of HERD) {
    const x = a.x + hx * (long * k + along) - hz * side, z = a.z + hz * (long * k + along) + hx * side
    if (arrival.points(x, z, TORTOISE_SIZE * scale, .6 * scale) > 0) line(eyeX, eyeZ, x, z, SIGHT)
  }
  return bare
}
