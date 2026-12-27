import { drain, type SliceStep } from '../../../core/sliced'
import type { TerrainData } from '../../terrain/generate'
import type { HeightSampler } from '../../terrain/sampler'
import { Arrival } from '../arrival'
import type { WorldPlant } from '../plantClearance'
import { BANK_ROOM, HERD, planVolcanicSteps, TORTOISE_SIZE } from './plan'

/** Ground where no plant may grow higher than `under` metres: 0 where the herd walks, more under a line along which it is seen. */
export interface BareGround { x: number; z: number; radius: number; under: number }

/** Metres between two of these circles, and how wide a line of sight stays free of leaves to either side. */
const APART = 1, SIGHT = 1
/** How far up a shell the lines aim, metres: low, so that a plant just under them hides no more than the feet. */
const LOW = .2

/**
 * For a plan that adds plants to Fire after the tortoises have their home (#863, #1093): the ground they walk on, and the lines along
 * which a visitor sees them from the start. A plant whose whole width keeps off every circle neither stands in their way nor hides
 * them, and they live in the same place with it as without it. Moss and low ferns may fill the ground under a line of sight, so that
 * the way to them does not look cleared: what stays lower than `under` hides nobody.
 *
 * Only for plants. It says nothing about where one may build, drive, land or fly: the pads, the roads and the way ahead are not in it.
 *
 * `clear` must be the very function the animals are given (`ProceduralTerrain`, `clear` of the cast): the forest, the rocks, and the
 * Chime's plates and paths. With less than that the herd is planned somewhere else, and the bare ground lies in the wrong place. `plants`
 * are those that Fire had before. Pure and the same for every player. It plans the herd once more, so ask once for a world and keep the answer.
 *
 * Plants that stay lower than `under` must not go into the `plants` the animals are given either: `Arrival` knows how wide a plant is
 * and not how high, so moss under a line of sight would move the home.
 */
export function plantsLeaveBareForTortoises(...world: Parameters<typeof plantsLeaveBareSteps>): BareGround[] {
  return drain(plantsLeaveBareSteps(...world))
}

/** `plantsLeaveBareForTortoises`, a little at a time (#866). */
export function* plantsLeaveBareSteps(data: TerrainData, sampler: HeightSampler, sea: number,
  clear: (x: number, z: number, radius: number) => boolean, plants: readonly WorldPlant[]): Generator<SliceStep, BareGround[]> {
  const arrival = new Arrival(data, sampler, clear, plants), bare: BareGround[] = []
  yield
  const plan = yield* planVolcanicSteps(data, (x, z) => sampler.heightAt(x, z), sea, clear, arrival, plants)
  if (!plan) return bare
  const [a, b] = plan.groups[0].stops, dx = b.x - a.x, dz = b.z - a.z, long = Math.sqrt(dx * dx + dz * dz), hx = dx / long, hz = dz / long
  // A little more than the room itself, so that nothing grows into it between two circles.
  const steps = Math.ceil(long / APART)
  for (let i = 0; i <= steps; i++) bare.push({ x: a.x + dx * i / steps, z: a.z + dz * i / steps, radius: BANK_ROOM + .05, under: 0 })
  for (const k of [0, .25, .5, .75, 1]) for (const [along, side, scale] of HERD) {
    const x = a.x + hx * (long * k + along) - hz * side, z = a.z + hz * (long * k + along) + hx * side
    yield
    if (!(arrival.points(x, z, TORTOISE_SIZE * scale, .6 * scale) > 0)) continue
    yield
    arrival.sightline(x, z, LOW * scale, APART, (px, pz, over) => {
      // Over the highest ground of the circle, not only over its middle.
      const middle = sampler.heightAt(px, pz)
      let rise = 0
      for (const [u, v] of [[SIGHT, 0], [-SIGHT, 0], [0, SIGHT], [0, -SIGHT]]) rise = Math.max(rise, sampler.heightAt(px + u, pz + v) - middle)
      bare.push({ x: px, z: pz, radius: SIGHT, under: Math.max(0, over - rise) })
    })
  }
  return bare
}
