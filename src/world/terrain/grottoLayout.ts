/** Pure mushroom grotto layout planner extracted from Grottos.ts. */
import { nearCavern } from './caves/cavernLayout'
import { smallMushroom } from './mushroomContact'
import { forestOccupancy } from './forest'
import { structuralOccupancy, SceneryOccupancy } from './sceneryOccupancy'
import { SceneryCatalog } from './sceneryCatalog'
import { mushroomStack, seatFamilySteps, type PlantSpace } from './plantSpace'
import { drain, type SliceStep } from '../../core/sliced'
import { grottoVariantFor, resolveBiomeContext } from '../biomeCanon'
import { worldGrottos } from '../../../shared/previewParams'
import { wrapDelta } from '../../../shared/wrap'
import type { TerrainData } from './generate'
import { GROTTO_BUILD, GROTTO_HEIGHT, GROTTO_STYLES, GROTTO_VARIANTS, grottoStemRadius } from './grottoConstants'
import { GROTTO_SPECIES, grottoSpeciesFor, shuffled } from './grottoSpecies'
import { standing, type WaterIn } from './madeGround'
import { hash2 } from './noise'
import { ROAD_FLAT_HALF } from './roadConstants'
import type { HeightSampler } from './sampler'
export { worldGrottos }
export { worldGrottoSeed, worldGrottoDensity, grottoGlow } from './biomeFloraParams'

export const SOLID_SCALE = 1.4
/** Share of a grotto's young mushrooms drawn at each graphics level; the solid ones are always drawn. */
const QUALITY_SHARE = [0, 0.35, 0.6, 0.8, 1, 1] as const

/** Metres a grotto's middle keeps from each thing that has its own ground. */
export const GROTTO_CLEAR = { architectures: 110, arches: 70, caves: 70, spawns: 70, routeAnchors: 50, monument: 90, road: 16 } as const

export interface GrottoPlant {
  x: number; y: number; z: number; scale: number; yaw: number; variant: number; tone: number
  /** A young mushroom's place among its stand's young as planted, before any removal (issue 1016). Absent on the grown. */
  youngRank?: number
}
/** `style` is the formation (0 elder grove, 1 fairy ring, 2 table stand); `species` an index into GROTTO_SPECIES. */
export interface GrottoSite {
  x: number; z: number; style: number; species: number; plants: GrottoPlant[]
  /** Its place in the world's list as laid, whichever of the others still stand. */
  index: number
  /** Mushrooms and young mushrooms the layout planted here, before any was removed for cutting through another kind (issue 1016). */
  planned?: number
  youngPlanned?: number
}

/** The formation every site is held to at `world.grottos` 2 to 4; at 1 they are mixed. */
const FORMATION_OF_TREATMENT: Record<number, number> = { 2: 1, 3: 2, 4: 0 }

export const unit = (h: number, shift: number): number => ((h >>> shift) & 1023) / 1023
const GROTTO_RING8_COS = Float64Array.from({ length: 8 }, (_, i) => Math.cos((i / 8) * Math.PI * 2))
const GROTTO_RING8_SIN = Float64Array.from({ length: 8 }, (_, i) => Math.sin((i / 8) * Math.PI * 2))
const TABLE_SCALES = [2.5, 1.9, 1.5] as const

/**
 * Where a world's grottos stand. Deterministic for a world, seed, treatment and density.
 * `liquidTop(x, z)` is the liquid's surface there (the sea where there is no lake or river)
 * and `wet(x, z)` whether liquid lies there: no mushroom is planted in liquid or within
 * 1.2 m above its line.
 */
export function buildGrottoLayout(...args: Parameters<typeof grottoLayoutSteps>): GrottoSite[] {
  return drain(grottoLayoutSteps(...args))
}

export function* grottoLayoutSteps(
  data: TerrainData, heightAt: (x: number, z: number) => number, slopeAt: (x: number, z: number) => number,
  liquidTop: (x: number, z: number) => number, wet: (x: number, z: number) => boolean,
  treatment: number, seed: number, density: number,
  /** A mushroom that cuts through a taller plant first looks for room within its stand. */
  higher?: PlantSpace,
): Generator<SliceStep, GrottoSite[]> {
  const sites: GrottoSite[] = []
  if (!(treatment >= 1)) return sites
  // Biome Canon (#1296): frost-crystal ice fungi on Glacial; woodland stands on Mire, Tropic & legacy Alpine only.
  if (grottoVariantFor(resolveBiomeContext({ settings: data.settings })) === 'none') return sites
  const structures = structuralOccupancy(data)
  const trees = forestOccupancy(data)
  const want = Math.round(2 + 10 * Math.max(0, Math.min(1, density)))
  const base = (data.seed * 131 + 977 + Math.round(seed) * 7919) | 0
  // The order this world deals its formations and its species in: its own for each planet as
  // well as each seed, so two planets of one seed do not open on the same find.
  const held = FORMATION_OF_TREATMENT[Math.round(treatment)], planet = Math.round(data.settings.look) * 0x9e37
  const formations = shuffled(GROTTO_STYLES, base ^ planet ^ 0x51ed), species = shuffled(GROTTO_SPECIES.length, base ^ planet ^ 0x2f6b)
  const half = data.size / 2
  const wrap = (d: number): number => d - data.size * Math.round(d / data.size)
  const dry = (x: number, z: number, y: number): boolean => !wet(x, z) && y > liquidTop(x, z) + 1.2
  const roadAt = (x: number, z: number): number => {
    const ix = Math.max(0, Math.min(data.resolution - 1, Math.round((x + half) / data.cell)))
    const iz = Math.max(0, Math.min(data.resolution - 1, Math.round((z + half) / data.cell)))
    return data.roadDist[iz * data.resolution + ix]
  }
  for (let k = 0; k < 900 && sites.length < want; k++) {
    if (k % 48 === 0) yield
    const h = hash2(k, 61, base), g = hash2(k, 67, base)
    const x = (unit(h, 0) - 0.5) * data.size * 0.96, z = (unit(h, 11) - 0.5) * data.size * 0.96
    const y = heightAt(x, z)
    // Flat dry ground with room round it, off the roads, clear of the landmark and of the last grotto.
    if (!dry(x, z, y) || slopeAt(x, z) > 0.1 || roadAt(x, z) < 16) continue
    let open = true
    for (let i = 0; i < 8 && open; i++) {
      const ca = GROTTO_RING8_COS[i], sa = GROTTO_RING8_SIN[i]
      const qx = x + ca * 9, qz = z + sa * 9, qy = heightAt(qx, qz)
      if (!dry(qx, qz, qy) || Math.abs(qy - y) >= 1.6) { open = false; break }
      // and a little further out, where the grown ones of a grove stand.
      const ox = x + ca * 12, oz = z + sa * 12
      if (!dry(ox, oz, heightAt(ox, oz))) open = false
    }
    if (!open) continue
    const m = data.monument
    if (m) {
      const mdx = wrap(x - m.x), mdz = wrap(z - m.z)
      if (mdx * mdx + mdz * mdz < 90 * 90) continue
    }
    // Clear of everything built or grown that has its own ground: ramps and monoliths, arches,
    // spring caves, and the pads players arrive on.
    const near = (list: readonly { x: number; z: number }[] | undefined, by: number): boolean => {
      if (!list) return false
      const bySq = by * by
      for (let i = 0; i < list.length; i++) {
        const dx = wrap(x - list[i].x), dz = wrap(z - list[i].z)
        if (dx * dx + dz * dz < bySq) return true
      }
      return false
    }
    if (near(data.architectures, GROTTO_CLEAR.architectures) || near(data.arches, GROTTO_CLEAR.arches) || near(data.caves, GROTTO_CLEAR.caves)
      || near(data.layout.spawns, GROTTO_CLEAR.spawns) || near(data.layout.routeAnchors, GROTTO_CLEAR.routeAnchors)) continue
    if (nearCavern(data, x, z, 30)) continue
    let tooCloseSite = false
    for (let i = 0; i < sites.length; i++) {
      const dx = wrap(x - sites[i].x), dz = wrap(z - sites[i].z)
      if (dx * dx + dz * dz < 140 * 140) { tooCloseSite = true; break }
    }
    if (tooCloseSite) continue
    // By the sites already planted: three in a row are three formations, eight in a row eight
    // species, and the ninth, which repeats the first's species, is in another formation.
    const style = held ?? formations[sites.length % GROTTO_STYLES]
    const kind = species[sites.length % GROTTO_SPECIES.length], girth = GROTTO_SPECIES[kind].girth
    const plants: GrottoPlant[] = []
    const put = (px: number, pz: number, scale: number, n: number): void => {
      const py = heightAt(px, pz)
      if (!dry(px, pz, py)) return
      const radius = SceneryCatalog.mushroom.radius * scale * girth
      if (trees.overlaps(px, pz, radius, SceneryCatalog.mushroom.clearance) || structures.overlaps(px, pz, radius)) return
      // Clear of its neighbours by the sum of their stems and a little, so no two grow through each other.
      for (let i = 0; i < plants.length; i++) {
        const p = plants[i]
        const dx = p.x - px, dz = p.z - pz, minR = 0.5 * (p.scale + scale) * girth + 0.4
        if (dx * dx + dz * dz < minR * minR) return
      }
      const hh = hash2(n, k + 3, g)
      plants.push({ x: px, y: py, z: pz, scale, yaw: unit(hh, 0) * Math.PI * 2, variant: (hh >>> 12) % GROTTO_VARIANTS, tone: unit(hh, 20) })
    }
    const r = (n: number, shift = 0): number => unit(hash2(n, k + 7, g), shift)
    if (style === 0) {
      // The elder; two or three grown ones standing well out from it, spread round it, so
      // there is room to drive in under the elder's cap and out the other side between them;
      // and the young scattered out to nine metres.
      put(x, z, 2.4 + 0.8 * r(0), 0)
      const grown = 2 + Math.round(r(1)), young = 4 + Math.round(2 * r(2)), spin = r(3) * Math.PI * 2
      for (let i = 0; i < grown; i++) {
        const a = spin + (i + 0.3 * (r(10 + i) - 0.5)) / grown * Math.PI * 2, d = 8 + 3 * r(10 + i, 11)
        put(x + Math.cos(a) * d, z + Math.sin(a) * d, 1.2 + 0.6 * r(20 + i), 1 + i)
      }
      for (let i = 0; i < young; i++) { const a = r(30 + i) * Math.PI * 2, d = 3 + 6 * r(30 + i, 11); put(x + Math.cos(a) * d, z + Math.sin(a) * d, 0.35 + 0.45 * r(40 + i), 10 + i) }
    } else if (style === 1) {
      // A ring five to eight metres across, evenly spaced with a little wander, nothing in the middle.
      const radius = 5 + 3 * r(0), count = 9 + Math.round(4 * r(1)), turn = r(2) * Math.PI * 2
      for (let i = 0; i < count; i++) {
        const a = turn + (i + 0.5 * (r(10 + i) - 0.5)) / count * Math.PI * 2, d = radius * (0.94 + 0.12 * r(10 + i, 11))
        put(x + Math.cos(a) * d, z + Math.sin(a) * d, i % 4 === 0 ? 1.5 + 0.5 * r(20 + i) : 0.7 + 0.6 * r(20 + i), i)
      }
    } else {
      // Three tables of different heights standing close, their caps overlapping, and the small ones round them.
      const turn = r(0) * Math.PI * 2
      for (let i = 0; i < 3; i++) { const a = turn + i * 2.1, d = 2.6 + 1.2 * r(10 + i); put(x + Math.cos(a) * d, z + Math.sin(a) * d, TABLE_SCALES[i] * (0.92 + 0.16 * r(20 + i)), i) }
      const small = 4 + Math.round(2 * r(1))
      for (let i = 0; i < small; i++) { const a = r(30 + i) * Math.PI * 2, d = 5 + 4.5 * r(30 + i, 11); put(x + Math.cos(a) * d, z + Math.sin(a) * d, 0.4 + 0.5 * r(40 + i), 10 + i) }
    }
    if (plants.length >= 4) {
      let young = 0
      for (const p of plants) if (p.scale < SOLID_SCALE) p.youngRank = young++
      sites.push({ x, z, style, species: kind, plants, index: sites.length, planned: plants.length, youngPlanned: young })
    }
  }
  // Resolve clashes after planting so the stand count, species and original rolls stay fixed.
  if (higher?.count) {
    for (const site of sites) {
      const build = GROTTO_SPECIES[site.species], planted = site.plants
      const stackOf = (p: GrottoPlant) => mushroomStack(site.style, p, data.seed, build.girth, build.tall)
      let extent = 0
      for (const p of planted) extent = Math.max(extent, Math.hypot(wrap(p.x - site.x), wrap(p.z - site.z)))
      site.plants = yield* seatFamilySteps(planted, higher, stackOf,
        (plant, px, pz) => {
          const py = heightAt(px, pz)
          if (!dry(px, pz, py) || Math.hypot(wrap(px - site.x), wrap(pz - site.z)) > extent) return null
          const radius = SceneryCatalog.mushroom.radius * plant.scale * build.girth
          if (trees.overlaps(px, pz, radius, SceneryCatalog.mushroom.clearance) || structures.overlaps(px, pz, radius)) return null
          return { ...plant, x: px, y: py, z: pz }
        },
        // `put`'s own distance between two stems.
        (plant, px, pz, other) => {
          const dx = wrap(other.x - px), dz = wrap(other.z - pz), minR = 0.5 * (other.scale + plant.scale) * build.girth + 0.4
          return dx * dx + dz * dz < minR * minR
        },
        2 * extent)
    }
  }
  return sites
}

/** The grottos as shaped ground now carries them: each mushroom rides up, sinks or goes on its own. */
export function standingGrottos(now: HeightSampler, water: WaterIn, laid: GrottoSite[]): GrottoSite[] {
  const out = laid.flatMap((site, i) => {
    const girth = GROTTO_SPECIES[site.species].girth
    const plants = standing(now, `grotto ${i}`, water, site.plants, p => ({
      radius: SceneryCatalog.mushroom.radius * p.scale * girth, up: 0.9, dry: 1.2, road: ROAD_FLAT_HALF + SceneryCatalog.mushroom.radius * p.scale * girth, trees: SceneryCatalog.mushroom.clearance,
    }))
    return plants.length ? [{ ...site, plants }] : []
  })
  return now.data.made ? out : laid
}

/**
 * Levels of detail (the owner, 4 December 2026): each mushroom is drawn in one of GROTTO_LODS
 * shapes, picked by how far it is from the camera for its size. LOD_REACH[i] is the distance,
 * in metres for a mushroom of scale 1 (3 m tall), within which level i + 1 is drawn in place
 * of level i: an 8 m elder (scale 2.8) is in full detail within 39 m and at its lightest
 * beyond 310 m; a 1.5 m youngster is at its lightest beyond 55 m.
 */
/** Whether the stem of a mushroom grown enough to stand against a car is within `r` metres of the place, level. */
export function grottoWithin(sites: readonly GrottoSite[], world: { size: number; seed: number }, x: number, z: number, r: number): boolean {
  for (const site of sites) {
    const girth = GROTTO_SPECIES[site.species].girth
    for (const plant of site.plants) {
      if (smallMushroom(plant)) continue
      // No build's stem is a metre wide at size 1, so most are out of reach without working theirs out.
      const off = Math.hypot(wrapDelta(x, plant.x, world.size), wrapDelta(z, plant.z, world.size)), wide = plant.scale * girth
      if (off < r + wide && off < r + wide * grottoStemRadius(site.style, plant.variant, world.seed)) return true
    }
  }
  return false
}

export { QUALITY_SHARE }
