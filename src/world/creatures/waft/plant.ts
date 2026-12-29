import { Vector3 } from 'three/webgpu'
import { nearestImage, wrapCoord, wrapDistance } from '../../../../shared/wrap'
import type { SliceStep } from '../../../core/sliced'
import type { GrottoSite } from '../../terrain/Grottos'
import { GROTTO_HEIGHT } from '../../terrain/grottoShapes'
import { grottoSpeciesFor } from '../../terrain/grottoSpecies'
import { rng } from '../../terrain/noise'
import { materializationPointOf } from '../../terrain/spawn'
import { livesAtSteps, type HomeRecipe } from '../home'
import { MIRE_HOME, mireHomeSteps } from '../mireFauna/bank'
import type { WorldFaunaContext } from '../worldFauna'
import { capAt } from './route'
import { chooseGardenSteps, type GardenSpot } from './site'

// Across the opening, back into the bed, and height in metres. The pair
// brush the two ends of the crescent. Leave the hollow between them bare.
const bed = [
  [-2.45, 0, 2.04], [2.45, .18, 2.15],
  [-5.72, 1.6, 1.6], [-4.6, 4.84, 2.88], [-.65, 6.1, 2.46],
  [3.44, 5.35, 3.04], [5.95, 2.14, 1.83],
]

/** Where the two of them work, and whether that bed is planted for them. */
export interface WaftPlan extends GardenSpot { planted: boolean }

/** Try the sheltered side of the first hills before looking for a wild
 * home, one clearing at a time (#866). Nothing is written into the mushroom
 * stands here. */
export function* plantBedSteps(ctx: WorldFaunaContext, wild: readonly GrottoSite[]): Generator<SliceStep, GardenSpot | undefined> {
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
  // Where somebody dug away their old bed, the capybaras may still live as the world was made.
  const kin = data.made && (yield* livesAtSteps(ctx, MIRE_HOME)), kept = kin ? [kin.bank, kin.lawn, kin.rise].filter(p => p !== undefined) : []
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const clear = (x: number, z: number, r: number) => free(x, z, r + 2) && arrival.open(x, z, r)
    && kept.every(p => wrapDistance(x, z, p.x, p.z, size) >= r + 11)
  const water = (x: number, z: number) => grove.waterAt(x, z, data)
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
    const site: GrottoSite = { x, z, style: ring.style, species: native.species, plants, index: wild[wild.length - 1].index + 1 }
    const spot = yield* chooseGardenSteps(seed, look, [site], ground, water, clear)
    if (spot && spot.plants[0] === plants[0] && spot.plants[1] === plants[1] && canPark(spot.entry.x, spot.entry.z)) return spot
  }
}

/** Where they live, in a world somebody may have shaped (home.ts). */
export const WAFT_HOME: HomeRecipe<WaftPlan> = {
  family: 'waft',
  *plan(ctx) {
    const { data, sampler, garden, grove } = ctx, { seed, size, roads, settings: { look } } = data
    // In a shaped world the groves that still stand; in one as it was made, every grove laid.
    const wild = data.made && garden ? garden.layout() : grove?.grottos ?? garden?.layout() ?? []
    // A grove that comes or goes may make another place the best: whoever notes what this plan read hears of them all.
    for (const grove of wild) sampler.note(grove.x, grove.z, 16)
    const bed = yield* plantBedSteps(ctx, wild)
    if (bed) return { ...bed, planted: true }
    const water = (x: number, z: number) => grove ? grove.waterAt(x, z, data) : ctx.liquidHeightAt(x, z)
    const spot = yield* chooseGardenSteps(seed, look, wild, (x, z) => sampler.heightAt(x, z), water, ctx.clear, { size, arrival: materializationPointOf(sampler), roads })
    return spot && { ...spot, planted: false }
  },
  stands({ site, eye, entry }, untouched, { data: { size } }) {
    // The whole stand, and the way in with room to turn at its end.
    const reach = Math.max(...site.plants.map(p => wrapDistance(site.x, site.z, p.x, p.z, size)))
    if (!untouched(site.x, site.z, reach + 2)) return false
    const x = nearestImage(entry.x, eye.x, size) - eye.x, z = nearestImage(entry.z, eye.z, size) - eye.z, steps = Math.ceil(Math.hypot(x, z) / 4)
    for (let i = 0; i <= steps; i++) if (!untouched(eye.x + x * i / steps, eye.z + z * i / steps, 4)) return false
    return true
  },
}

/** A bed and the caps the two of them work on: all that a family keeping clear of them has to know. */
export interface Bed { readonly site: { x: number; z: number }; readonly caps: readonly { x: number; z: number }[] }

/** Their bed as the world was made, wherever they work now. */
export function* laidBedSteps(ctx: WorldFaunaContext): Generator<SliceStep, Bed | undefined> {
  const plan = ctx.garden && (yield* livesAtSteps(ctx, { ...WAFT_HOME, stands: () => true }))
  if (!plan) return
  const { seed, settings: { look } } = ctx.data, caps: Bed['caps'][number][] = []
  for (const p of plan.plants) { caps.push(capAt(seed, look, plan.site, p).summit); yield }
  return { site: plan.site, caps }
}
