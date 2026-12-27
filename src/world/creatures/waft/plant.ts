import { Vector3 } from 'three/webgpu'
import { wrapCoord, wrapDistance } from '../../../../shared/wrap'
import type { GrottoSite } from '../../terrain/Grottos'
import { GROTTO_HEIGHT } from '../../terrain/grottoShapes'
import { grottoSpeciesFor } from '../../terrain/grottoSpecies'
import { rng } from '../../terrain/noise'
import { mireHomeSteps } from '../mireFauna/bank'
import type { WorldFaunaContext } from '../worldFauna'
import { planGardenSteps } from './route'

// Across the opening, back into the bed, and height in metres. The pair
// brush the two ends of the crescent. Leave the hollow between them bare.
const bed = [
  [-2.45, 0, 2.04], [2.45, .18, 2.15],
  [-5.72, 1.6, 1.6], [-4.6, 4.84, 2.88], [-.65, 6.1, 2.46],
  [3.44, 5.35, 3.04], [5.95, 2.14, 1.83],
]

/** Try the sheltered side of the first hills before looking for a wild
 * home, one clearing at a time (#866). Only the last step writes anything
 * into the mushroom stands. */
export function* plantBedSteps(ctx: WorldFaunaContext, wild: readonly GrottoSite[]) {
  const { data, sampler, garden, arrival, grove } = ctx
  if (!garden?.plantGarden || !arrival || !grove || !wild.length) return
  const { seed, size, settings: { look } } = data
  const random = rng(seed ^ 0x1098)
  const ring = wild.find(s => s.style === 1 && s.plants.length)
  if (!ring) return
  const { variant } = ring.plants[Math.floor(random() * ring.plants.length)]
  // Favour the ribbed varieties that show the path of the brush.
  const kind = (s: GrottoSite) => grottoSpeciesFor(s.species, look)
  const native = wild.reduce((a, b) => kind(b).marking.ribs > kind(a).marking.ribs ? b : a)
  const height = GROTTO_HEIGHT * kind(native).tall
  const { free } = yield* mireHomeSteps(ctx)
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const clear = (x: number, z: number, r: number) => free(x, z, r + 2) && arrival.open(x, z, r)
  const water = grove.waterAt
  // Keep the whole vehicle on easy ground, including the part behind
  // the entry where the drive check ends.
  const normal = new Vector3()
  function canPark(x: number, z: number) {
    const y = ground(x, z)
    if (!(y > water(x, z) + 1) || sampler.normalAt(x, z, normal).y < .95 || !clear(x, z, 3)) return false
    for (const d of [-3, 3]) {
      if (Math.abs(ground(x + d, z) - y) > 1 || Math.abs(ground(x, z + d) - y) > 1) return false
    }
    return true
  }
  const turn = random() * Math.PI * 2
  for (let i = 0; i < 128; i++) {
    yield
    const angle = turn + i * 2.39996323, distance = 156 + 1.45 * i
    const dx = Math.sin(angle), dz = Math.cos(angle)
    const x = wrapCoord(arrival.x + dx * distance, size), z = wrapCoord(arrival.z + dz * distance, size)
    if (Math.max(Math.abs(x), Math.abs(z)) + 20 >= size / 2) continue
    const floor = ground(x, z)
    if (!(floor > water(x, z) + 3) || !clear(x, z, 9) || arrival.sees(x, z, 6)) continue
    // Keep the outer caps and vehicle clear of even the widest wild stand.
    if (wild.some(s => wrapDistance(x, z, s.x, s.z, size) < 40)) continue
    const plants = bed.map(([across, back, tall], j) => {
      const spread = j < 2 ? .12 : .58
      const u = across + (random() - .5) * spread, v = back + (random() - .5) * spread
      const px = x - dz * u + dx * v, pz = z + dx * u + dz * v
      return { x: px, z: pz, y: ground(px, pz), variant, yaw: random() * 2 * Math.PI, tone: random(),
        scale: (tall + (random() - .5) * .12) / height }
    })
    if (plants.some(p => !(p.y > water(p.x, p.z) + 2.5) || Math.abs(p.y - floor) > .95 || arrival.sees(p.x, p.z, 6))) continue
    const site = { x, z, style: ring.style, species: native.species, plants }
    const plan = yield* planGardenSteps(seed, look, [site], ground, water, clear)
    if (!plan || plan.plants[0] !== plants[0] || plan.plants[1] !== plants[1]) continue
    if (!canPark(plan.entry.x, plan.entry.z)) continue
    if (garden.plantGarden(site)) return plan
    return
  }
}
