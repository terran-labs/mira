/**
 * Where the native plants of Fire's obsidian country stand (issues #864, #1093).
 *
 * A pure function of the world's seed and terrain, the same for every player: integer hashing and
 * + - * / sqrt only (noise.ts), and the region of glass exactly as the terrain itself reads it
 * (country.ts). No renderer imports.
 *
 * The plants grow in clumps with open floors between them. Three kinds of clump share the four
 * species: a stand of reeds in a hollow, a scatter of silver globes on open shelves, and a bank of
 * ferns. Cushion moss fills in round all three and leans toward the lower ground.
 */
import { wrapCoord, wrapDelta, wrapDistance } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import { spaceBaseDiscs } from '../../architecture/baseFootprint'
import { plateClearings, singerClearings } from '../../chime/sites'
import type { BareGround } from '../../creatures/volcanicFauna/leaveBare'
import { nearEnclosurePlan } from '../caves/enclosurePlan'
import { forestOccupancy } from '../forest'
import { SEA_LEVEL, type TerrainData } from '../generate'
import { bankAt, type BankSources } from '../lavaBanks'
import { fbm, hash2, rng, subSeed } from '../noise'
import type { HeightSampler } from '../sampler'
import { permitsRoot } from '../surface'
import { SceneryOccupancy, structuralOccupancy } from '../sceneryOccupancy'
import { inLaunch } from '../launchCorridor'
import { materializationPointOf } from '../spawn'
import { LOOK_OBSIDIAN } from '../regionalGeology'
import { fireRegionGroveDensity } from '../fireFlora/fireRegionWeights'
import { glassRichness, hasGlassCountry } from './country'

export const OBSIDIAN_KINDS = ['spire', 'globe', 'reed', 'fern', 'moss'] as const
export type ObsidianKind = typeof OBSIDIAN_KINDS[number]

export interface ObsidianSite {
  x: number
  /** The ground under the plant. */
  y: number
  z: number
  kind: ObsidianKind
  scale: number
  /** Height against width, 1 as drawn. */
  tall: number
  yaw: number
  /** Metres of room the plant was given, lean included. Moss on Fire spreads a little past it (SPREAD). */
  radius: number
  /** How far it leans, as a slope along x and z. */
  leanX: number
  leanZ: number
  /** 0 to 1, for its shade. */
  tint: number
  /** The stem a vehicle would meet, for whatever makes plants solid. 0 for a soft plant. */
  trunkRadius: number
  trunkHeight: number
  /** The turn of its group, 0 to 1: a world whose `flora.obsidianDensity` is not above this leaves the group out. */
  turn: number
}

/** Reach and height in metres at scale 1. tests/world/obsidian-flora-864.test.ts holds the drawn shapes inside them. */
export const OBSIDIAN_SHAPE: Record<ObsidianKind, { radius: number; height: number }> = {
  spire: { radius: 0.68, height: 3.55 },
  globe: { radius: 0.66, height: 1.12 },
  reed: { radius: 0.56, height: 2.06 },
  fern: { radius: 0.62, height: 0.72 },
  moss: { radius: 0.92, height: 0.46 },
}

/** Clear ground round a pad the player does not arrive on: anything tall, and anything low and soft. */
export const PAD_CLEAR_TALL = 52, PAD_CLEAR_LOW = 34
/**
 * Clear ground round the arrival pad: the ring that already keeps free of grass (PAD_VEGETATION_FEATHER).
 * None of these plants is solid, so they may stand near enough to fill the first view (#864).
 */
export const ARRIVAL_CLEAR = 20
/** Room round each place where a base's landing sets down whoever arrives next. */
export const SPOT_CLEAR = 5.5
/** The open lane ahead of the arrival: half its width and its length. */
export const LANE_HALF = 12, LANE_LENGTH = 140
/** Metres kept from the edge of a lava river, pool or lake. */
export const LAVA_CLEAR = 6
/** Metres above the sea: over the burnt shore, and over the beach crabs' band if the sea is water. */
export const SHORE_CLEAR = 3.4

const TAU = 6.283185307179586
const NONE: readonly { x: number; z: number }[] = []
const NOTHING: readonly Standing[] = []

/** On Fire each cushion of moss spreads by this much, until it meets the next and the two make one mat. */
const SPREAD = 1.3
/** What a cushion covers in metres at scale 1, and a step round it for a leaning blade. */
export const MOSS_COVERS = 0.77
const BLADE = 0.06

/** Something that already stands on the ground, and the room it takes. */
export interface Standing { x: number; z: number; radius: number }

/** The way the player faces on arrival, as a unit vector. Rounded, so every engine's sine gives the same one. */
export function arrivalForward(heading: number): { x: number; z: number } {
  const x = Math.round(-Math.sin(heading) * 4096) / 4096, z = Math.round(-Math.cos(heading) * 4096) / 4096
  const l = Math.sqrt(x * x + z * z) || 1
  return { x: x / l, z: z / l }
}

/** Every plant of the world, in full. How many of them stand is a filter on `turn`, so that setting moves nothing and plans nothing. */
export function obsidianPlantSites(...world: Parameters<typeof obsidianPlantSiteSteps>): ObsidianSite[] {
  return drain(obsidianPlantSiteSteps(...world))
}

/** `obsidianPlantSites`, a clump at a time (#866). */
export function* obsidianPlantSiteSteps(
  data: TerrainData, sampler: HeightSampler, grottos: readonly { x: number; z: number }[] = NONE,
  standing: readonly Standing[] = NOTHING, sprouting?: (x: number, z: number, radius: number) => boolean,
  herd: readonly BareGround[] = [],
): Generator<SliceStep, ObsidianSite[]> {
  const sites: ObsidianSite[] = []
  if (!hasGlassCountry(data)) return sites
  const look = Math.round(data.settings.look)
  const { size, layout, lava } = data
  const start = materializationPointOf(sampler)
  const atStart = (p: { x: number; z: number }) => wrapDelta(start.x, p.x, size) ** 2 + wrapDelta(start.z, p.z, size) ** 2 <= 1
  // The shared table reserves 80 m round a pad, and 36 m round a base's landing. These plants keep their own distances instead.
  // Low ferns and moss can grow through the landing. Only spires have
  // an upright stem, so check their footprint separately below.
  const occupied = structuralOccupancy({ ...data, fireShelves: undefined, layout: { ...layout, spawns: [] }, spaceBases: [] })
  occupied.reserveInsets(data)
  yield
  const forest = forestOccupancy(data)
  yield
  const planted = new SceneryOccupancy(size)
  const reserve = (p: { x: number; z: number }, radius: number) =>
    occupied.register({ x: p.x, z: p.z, radius, category: 'Obsidian flora', clearance: 0 })
  for (const base of data.spaceBases ?? []) {
    // Only the ground the base stands on, as Fire's own plants keep it: worlds open at a base's landing now (#1119).
    for (const d of spaceBaseDiscs(base)) if (!atStart(d)) reserve(d, d.r + 8)
    if (!base.featured) continue
    // The landing the player arrives on is a pad like any other, so the garden begins at its edge (ARRIVAL_CLEAR).
    // Beside it only the places for later arrivals stay open.
    if (atStart(base.featured)) for (const spot of base.featured.spots) reserve(spot, SPOT_CLEAR)
    else reserve(base.featured, 38)
  }
  for (const cave of data.caves ?? []) reserve(cave, cave.clearRadius + 4)
  for (const g of grottos) reserve(g, 28)
  // What Fire already grows keeps its place, with a step of open ground round it.
  for (const s of standing) reserve(s, s.radius)
  for (const vent of data.vents) reserve(vent, 5)
  for (const cone of [layout.volcano, ...layout.cones]) reserve(cone, cone.calderaRadius + 12)

  const banks: BankSources = {
    worldSize: size,
    strips: lava.rivers.map(r => ({ points: r.points, half: r.width * 0.5 })),
    discs: [
      ...lava.pools, ...(lava.lake ? [lava.lake] : []),
      ...lava.rivers.flatMap(r => r.source ? [r.source] : []),
    ].map(p => ({ x: p.x, z: p.z, radius: p.radius, surface: p.surface })),
  }
  const bank = { distance: 0, dirX: 0, dirZ: 0, surface: 0 }
  const ahead = arrivalForward(start.heading)
  const pads = [{ x: start.x, z: start.z, arrival: true }, ...layout.spawns.filter(p => !atStart(p)).map(p => ({ x: p.x, z: p.z, arrival: false }))]
  // Every try has draws of its own, by the group it belongs to and its number there. A plant refused in one
  // place then changes no other group, and within its own only how soon the group is full.
  const stream = subSeed(data.seed, 86405)
  let random = rng(stream)
  const draws = (group: number, n: number) => { random = rng(hash2(group, n, stream)) }
  const normal = { x: 0, y: 1, z: 0 }
  // The arrival's own groups have the first turn: they stay until there are no plants at all.
  let turn = 0

  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  /** How far the ground here lies below the ground ten metres off, on average. */
  const hollow = (x: number, z: number) =>
    (ground(x + 10, z) + ground(x - 10, z) + ground(x, z + 10) + ground(x, z - 10)) * 0.25 - ground(x, z)

  // The tortoises walk on glass too, and are seen from the start (#863). All of their ground lies within `herdFar` of its first circle.
  const herdFar = herd.reduce((far, c) => Math.max(far, wrapDistance(herd[0].x, herd[0].z, c.x, c.z, size) + c.radius), 0)
  /** Would a plant so wide and so high stand in the herd's walk, or hide it from the start? */
  const inTheWay = (x: number, z: number, wide: number, high: number) =>
    herd.length > 0 && wrapDistance(herd[0].x, herd[0].z, x, z, size) < herdFar + wide &&
    herd.some(c => high > c.under && wrapDistance(c.x, c.z, x, z, size) < c.radius + wide)

  function place(rawX: number, rawZ: number, kind: ObsidianKind, scale: number): ObsidianSite | null {
    const x = wrapCoord(rawX, size), z = wrapCoord(rawZ, size), low = kind === 'fern' || kind === 'moss'
    const leanMax = kind === 'reed' ? 0.07 : kind === 'moss' ? 0 : 0.05
    const leanX = (random() * 2 - 1) * leanMax, leanZ = (random() * 2 - 1) * leanMax
    const tall = 0.86 + random() * 0.3, tint = random(), yaw = random() * TAU
    const shape = OBSIDIAN_SHAPE[kind]
    const lean = Math.sqrt(leanX * leanX + leanZ * leanZ)
    const radius = scale * (shape.radius + lean * shape.height * tall)
    if (!permitsRoot(sampler, x, z)) return null
    if (planted.overlaps(x, z, radius, 0.04)) return null
    const drawn = kind === 'moss' ? SPREAD : 1
    if (inTheWay(x, z, radius * drawn, shape.height * scale * tall * drawn)) return null
    const y = ground(x, z)
    if (!(y > SEA_LEVEL + SHORE_CLEAR)) return null
    if (sampler.normalAt(x, z, normal).y < (low ? 0.82 : 0.87)) return null
    for (const pad of pads) {
      const clear = (pad.arrival ? ARRIVAL_CLEAR : low ? PAD_CLEAR_LOW : PAD_CLEAR_TALL) + radius
      const dx = wrapDelta(pad.x, x, size), dz = wrapDelta(pad.z, z, size)
      if (dx * dx + dz * dz < clear * clear) return null
    }
    const rx = wrapDelta(start.x, x, size), rz = wrapDelta(start.z, z, size)
    const along = rx * ahead.x + rz * ahead.z, side = rx * ahead.z - rz * ahead.x
    if (along > -radius && along < LANE_LENGTH + radius && side < LANE_HALF + radius && side > -LANE_HALF - radius) return null
    // Broken ground would leave one side of the plant in the air.
    const flat = Math.max(0.5, radius)
    for (let i = 0; i < 4; i++) {
      const ox = i === 0 ? flat : i === 1 ? -flat : 0, oz = i === 2 ? flat : i === 3 ? -flat : 0
      const plane = y - (normal.x * ox + normal.z * oz) / normal.y
      if (Math.abs(ground(x + ox, z + oz) - plane) > 0.1 + 0.12 * flat) return null
    }
    if (kind === 'spire' && inLaunch(data, x, z, radius)) return null
    if (occupied.overlaps(x, z, radius, 2) || forest.overlaps(x, z, radius)) return null
    if (nearEnclosurePlan(data, x, z, radius + 6, y)) return null
    if (bankAt(banks, x, z, LAVA_CLEAR + radius, bank)) return null
    // Seek ash pockets within or beside glass flows. The regional check samples
    // the surroundings, never requiring glass under the root itself.
    if (hash2(Math.floor(x * 8), Math.floor(z * 8), data.seed) / 4294967296 >= glassRichness(look, x, z, size)) return null
    const site: ObsidianSite = {
      x, y, z, kind, scale, tall, yaw, radius, leanX, leanZ, tint,
      trunkRadius: kind === 'spire' ? 0.075 * scale : 0, trunkHeight: kind === 'spire' ? shape.height * scale * tall : 0,
      turn,
    }
    sites.push(site)
    planted.register({ x, z, radius, category: kind, clearance: 0 })
    return site
  }

  /** A point in a clump: a stretched blob, thickest in the middle, with a wandering edge. */
  const spot = { x: 0, z: 0 }
  function scatter(cx: number, cz: number, ux: number, uz: number, long: number, wide: number, seed: number) {
    let a = 0, b = 0, d = 2
    while (d > 1) { a = random() * 2 - 1; b = random() * 2 - 1; d = a * a + b * b }
    const edge = 1 + 0.45 * fbm(cx * 0.1 + a * 1.7, cz * 0.1 + b * 1.7, seed, 2)
    const pull = (0.55 + 0.45 * d) * edge
    spot.x = cx + (ux * a * long - uz * b * wide) * pull
    spot.z = cz + (uz * a * long + ux * b * wide) * pull
    return spot
  }

  type Clump = 'reeds' | 'globes' | 'ferns'
  /** One clump. The tall plants take their places first, and the moss grows in what is left. */
  function* clump(cx: number, cz: number, kind: Clump, big: number, flower: boolean): Generator<SliceStep, number> {
    const seed = hash2(Math.floor(cx), Math.floor(cz), data.seed) | 0
    turn = hash2(seed, 0x7475, stream) / 4294967296
    draws(seed, 0)
    // Long way across the slope, as growth lies along a shelf.
    sampler.normalAt(wrapCoord(cx, size), wrapCoord(cz, size), normal)
    let ux = -normal.z, uz = normal.x
    let l = Math.sqrt(ux * ux + uz * uz)
    if (l < 0.03) { ux = random() * 2 - 1; uz = random() * 2 - 1; l = Math.sqrt(ux * ux + uz * uz) || 1; if (l === 1) ux = 1 }
    ux /= l; uz /= l
    const before = sites.length
    // Drawn before anything is planted, so no plant's fate changes them.
    const ferns = random(), globes = random(), count = 1 + Math.floor(3 * random())
    const fill = (n: number, kind: ObsidianKind, long: number, wide: number, lo: number, hi: number) => {
      for (let i = 0, got = 0; i < n * 9 && got < n; i++) {
        draws(seed + 1 + OBSIDIAN_KINDS.indexOf(kind), i)
        const p = scatter(cx, cz, ux, uz, long, wide, seed)
        const roll = random()
        if (place(p.x, p.z, kind, lo + (hi - lo) * roll * (0.4 + 0.6 * roll))) got++
      }
    }
    // Tighter organic thicket footprints on Fire so clumps knit into lush groves with open drivable lanes (#1700 Round 3).
    const tight = look === LOOK_OBSIDIAN ? 1 : 0.62
    if (flower) {
      const spireTries = look === LOOK_OBSIDIAN ? 12 : 40
      const spireSpread = look === LOOK_OBSIDIAN ? 3 * tight : 4.5
      for (let i = 0; i < spireTries; i++) {
        draws(seed + 1, i)
        const p = scatter(cx, cz, ux, uz, spireSpread, spireSpread, seed)
        if (place(p.x, p.z, 'spire', 0.88 + 0.26 * random())) break
      }
    }
    if (kind === 'reeds') {
      // Five stems to a root, so three to eight roots make a stand of 15 to 40.
      fill(3 + Math.floor(5.99 * big), 'reed', (2.6 + 1.6 * big) * tight, (1.6 + 0.9 * big) * tight, 0.6, 1.2)
      fill(count, 'fern', 7.5 * tight, 5.5 * tight, 0.75, 1.15)
    } else if (kind === 'globes') {
      if (look === LOOK_OBSIDIAN) {
        fill(4 + Math.floor(5.99 * big), 'globe', (6.5 + 2.5 * big) * tight, (4 + 2 * big) * tight, 0.55, 1.5)
        if (ferns < 0.4) fill(2, 'fern', 8 * tight, 5 * tight, 0.75, 1.1)
      } else {
        // On Fire, smaller pale-green globe clusters ALWAYS tuck between dense arching ferns (never sitting alone, #1700 Round 3).
        fill(5 + Math.floor(3.99 * big), 'fern', (4.8 + 1.8 * big) * tight, (3.2 + 1.2 * big) * tight, 0.8, 1.35)
        fill(2 + Math.floor(2.99 * big), 'globe', (4.2 + 1.6 * big) * tight, (2.8 + 1.1 * big) * tight, 0.65, 1.05)
      }
    } else {
      fill(4 + Math.floor(5.99 * big), 'fern', (5.5 + 2 * big) * tight, (3.2 + big) * tight, 0.75, 1.45)
      if (globes < 0.35) fill(1, 'globe', 7 * tight, 5 * tight, look === LOOK_OBSIDIAN ? 0.7 : 0.65, look === LOOK_OBSIDIAN ? 1.2 : 1.0)
    }
    if (sites.length === before) return 0
    yield
    // Moss: large cushions first, then small ones into the gaps, each pair of tries keeping the lower ground.
    const cushions = 5 + Math.floor(5.99 * big)
    for (let i = 0; i < cushions * 5; i++) {
      draws(seed + 5, i)
      const p = scatter(cx, cz, ux, uz, (4.6 + 2 * big) * tight, (2.9 + 1.3 * big) * tight, seed)
      let mx = p.x, mz = p.z
      const last = sites[sites.length - 1], step = 0.3 + 0.75 * random()
      if (i % 3 && last.kind === 'moss') {
        // Up against the last cushion, so they run together into one mat.
        const a = random() * 2 - 1, b = random() * 2 - 1, d = Math.sqrt(a * a + b * b)
        if (d < 0.05) continue
        const gap = last.radius + step + 0.06
        place(last.x + a / d * gap, last.z + b / d * gap, 'moss', step)
        continue
      }
      const q = scatter(cx, cz, ux, uz, (4.6 + 2 * big) * tight, (2.9 + 1.3 * big) * tight, seed)
      if (ground(q.x, q.z) < ground(mx, mz)) { mx = q.x; mz = q.z }
      place(mx, mz, 'moss', i < cushions * 1.5 ? 0.75 + 0.7 * random() : 0.3 + 0.4 * random())
    }
    return sites.length - before
  }

  // The first view. Each side of the lane opens with one full group a few steps from the pad: a
  // flowering globe with others round it, a tall reed stand behind, ferns and a little moss at
  // their feet. Smaller groups follow it down the lane, thinning as they go, so the eye is led on.
  const beside = (along: number, side: number) => {
    spot.x = start.x + ahead.x * along + ahead.z * side
    spot.z = start.z + ahead.z * along - ahead.x * side
    return spot
  }
  const around = (n: number, kind: ObsidianKind, along: number, side: number, long: number, wide: number, lo: number, hi: number) => {
    const c = beside(along, side), cx = c.x, cz = c.z, group = hash2(Math.floor(cx * 4), Math.floor(cz * 4), OBSIDIAN_KINDS.indexOf(kind))
    let got = 0
    for (let i = 0; i < n * 14 && got < n; i++) {
      draws(group, i)
      const p = scatter(cx, cz, ahead.x, ahead.z, long, wide, data.seed ^ 0x77)
      if (place(p.x, p.z, kind, lo + (hi - lo) * random())) got++
    }
    return got
  }
  function* anchor(kind: ObsidianKind, from: number, to: number, lo: number, hi: number, hand: number, least: number): Generator<SliceStep, { along: number; side: number } | null> {
    const tries = look === LOOK_OBSIDIAN ? 90 : 150
    for (let i = 0; i < tries; i++) {
      yield
      draws(Math.floor(from) * hand, i)
      // Reach further along and further out the longer the search goes on.
      const reach = i / tries, along = from + (to - from) * random() * (0.3 + 0.7 * reach), side = 14 + (2.5 + 16 * reach) * random()
      const p = beside(along, side * hand)
      if (place(p.x, p.z, kind, lo + (hi - lo) * random())) {
        if (around(least, 'globe', along, side * hand, 4.5, 3.2, 0.75, 1.45) >= Math.min(3, least)) return { along, side }
      }
    }
    return null
  }
  const arrivalRegionGain = look === LOOK_OBSIDIAN ? 1 : fireRegionGroveDensity(data, start.x, start.z)
  const scaleArrival = (n: number) => arrivalRegionGain < 0.55 ? Math.max(1, Math.round(n * 0.25)) : n
  for (const hand of [1, -1]) {
    if (arrivalRegionGain < 0.55 && hand < 0) continue
    const main = yield* anchor('spire', 17, 40, 1, 1.14, hand, scaleArrival(6))
    if (main) {
      // Behind the globes, away from the lane; if a road or a slope is in the way, further along.
      for (let i = 0, reeds = 0; i < 6 && reeds < scaleArrival(4); i++)
        reeds += around(scaleArrival(7) - reeds, 'reed', main.along + 2 + i * 1.6, (main.side + 4.5 - i * 0.7) * hand, 3.4, 1.9, 0.9, 1.22)
      around(scaleArrival(5), 'fern', main.along - 0.5, (main.side - 0.6) * hand, 3.6, 2.6, 1, 1.45)
      around(scaleArrival(3), 'fern', main.along + 5, (main.side + 1.5) * hand, 3.4, 2.6, 0.9, 1.35)
      around(scaleArrival(7), 'moss', main.along + 1, main.side * hand, 5.2, 3.2, 0.5, 1.15)
    }
    const from = main ? main.along + 15 : 34
    const second = yield* anchor('globe', from, from + 14, 1, 1.4, hand, scaleArrival(3))
    if (second) {
      around(scaleArrival(4), 'reed', second.along + 4, (second.side + 3) * hand, 3, 2, 0.75, 1.15)
      around(scaleArrival(3), 'fern', second.along, second.side * hand, 4, 3, 0.85, 1.25)
      around(scaleArrival(4), 'moss', second.along, second.side * hand, 4.4, 3, 0.45, 1)
    }
    if (arrivalRegionGain < 0.55) continue
    const next = (second ? second.along : from) + 15
    // One of the two last groups has flowered: it is the one an upright phone sees down the lane.
    const third = yield* anchor(hand > 0 ? 'spire' : 'globe', next, next + 16, 1, 1.14, hand, hand > 0 ? 3 : 1)
    if (third) {
      around(3, 'reed', third.along + 3, (third.side + 2) * hand, 2.6, 1.8, 0.75, 1.1)
      if (look !== LOOK_OBSIDIAN) around(3, 'fern', third.along, third.side * hand, 3.6, 2.6, 0.8, 1.25)
      around(2, 'moss', third.along, third.side * hand, 3, 2.4, 0.5, 0.9)
    }
  }
  // A thinner ring for whoever turns round.
  for (let i = 0, made = 0; i < 24 && made < (arrivalRegionGain < 0.55 ? 1 : 4); i++) {
    draws(0x7269, i)
    const a = random() * 2 - 1, b = random() * 2 - 1, d = Math.sqrt(a * a + b * b)
    if (d < 0.1 || d > 1 || (a * ahead.x + b * ahead.z) / d > 0.5) continue
    const out = 62 + 46 * random()
    const rx = start.x + a / d * out, rz = start.z + b / d * out
    if (look !== LOOK_OBSIDIAN && fireRegionGroveDensity(data, rx, rz) < 0.55 && random() > 0.15) continue
    if (yield* clump(rx, rz, made % 2 ? 'reeds' : 'globes', 0.5 * random(), false)) made++
  }

  // On Fire, pack dense overlapping ferns, tucked pale-green seed-head clusters, and < 10 cm moss tufts
  // directly around tall canopy trunks for >= 60% grove floor coverage while keeping open drivable lanes
  // between groves and thinning to ~0.2x in glass plains (#1700 Round 3).
  if (look !== LOOK_OBSIDIAN && standing.length > 0) {
    const stride = standing.length > 600 ? 3 : standing.length > 300 ? 2 : 1
    for (let i = 0; i < standing.length; i += stride) {
      if (i % 24 === 0) yield
      const tree = standing[i]
      if (tree.radius < 2.2) continue
      const tSeed = hash2(Math.floor(tree.x * 2), Math.floor(tree.z * 2), data.seed ^ 0x1700) | 0
      turn = hash2(tSeed, 0x7475, stream) / 4294967296
      draws(tSeed, 0)
      const regionGain = fireRegionGroveDensity(data, tree.x, tree.z)
      const skirt = (n: number, kind: ObsidianKind, rMin: number, rMax: number, sMin: number, sMax: number) => {
        for (let k = 0, got = 0; k < n * 7 && got < n; k++) {
          draws(tSeed + 1 + OBSIDIAN_KINDS.indexOf(kind), k)
          const a = random() * TAU
          const dist = tree.radius + rMin + random() * (rMax - rMin)
          if (place(tree.x + Math.cos(a) * dist, tree.z + Math.sin(a) * dist, kind, sMin + (sMax - sMin) * random())) got++
        }
      }
      // Occasional slender flowering spire and horsetail reed cluster at sunlit soil margins outside occupied tree clearance so every Fire seed carries all five kinds.
      if (i % (stride * 4) === 0) skirt(1, 'spire', 3.4, 8.5, 0.88, 1.14)
      if (i % (stride * 4) === 0) skirt(2, 'reed', 3.4, 8.5, 0.70, 1.15)
      if (random() > 0.95 * regionGain * regionGain * regionGain) continue
      // Dense arching ferns hug the tall trunk margin (clearing occupied +2 m margin).
      skirt(5, 'fern', 2.05, 3.8, 0.85, 1.40)
      // Smaller pale-green ribbed seed heads tucked strictly between those ferns.
      skirt(2, 'globe', 2.10, 3.8, 0.65, 1.02)
      // Low < 10 cm mossy-olive ground tufts knitting the grove floor together.
      skirt(2, 'moss', 2.05, 3.9, 0.50, 0.95)
    }
  }

  // The rest of the glass, in its own stretches of growth with bare glass between.
  const CELL = 46, cells = Math.floor(size / CELL), half = size * 0.5
  for (let cz = 0; cz < cells; cz++) for (let cx = 0; cx < cells; cx++) {
    yield
    draws(0x63656c, cz * cells + cx)
    const x = -half + (cx + 0.2 + 0.6 * random()) * CELL, z = -half + (cz + 0.2 + 0.6 * random()) * CELL
    const roll = random(), pick = random(), big = random()
    const patch = fbm(x * 0.0061 + 3.7, z * 0.0061 - 9.2, data.seed ^ 0x86, 3)
    const baseRoll = look === LOOK_OBSIDIAN ? 0.12 : 0.055
    const rg = look === LOOK_OBSIDIAN ? 1 : fireRegionGroveDensity(data, x, z)
    const regionGain = rg * rg * rg
    if (roll > (baseRoll + 1.9 * patch) * regionGain || glassRichness(look, x, z, size) <= 0) continue
    const y = ground(x, z)
    if (!(y > SEA_LEVEL + SHORE_CLEAR)) continue
    const dx = wrapDelta(start.x, x, size), dz = wrapDelta(start.z, z, size)
    if (dx * dx + dz * dz < 125 * 125) continue
    const h = hollow(x, z)
    const kind: Clump = h > 0.5 ? (pick < 0.78 ? 'reeds' : 'ferns')
      : h < -0.4 ? (pick < 0.75 ? 'globes' : 'ferns')
        : pick < 0.42 ? 'globes' : pick < 0.72 ? 'ferns' : 'reeds'
    // About one silver globe in twenty has flowered; on Fire soil hollows allow spires across clumps so every seed carries all five kinds.
    const flower = look === LOOK_OBSIDIAN
      ? kind === 'globes' && random() < 0.27
      : (kind === 'globes' && random() < 0.70) || (kind === 'ferns' && random() < 0.40) || (kind === 'reeds' && random() < 0.25)
    yield* clump(x, z, kind, big, flower)
  }
  if (look === LOOK_OBSIDIAN) return sites
  // The Chime's plates and its two walking paths lie on level glass too, and stay as bare as the ground cover leaves them.
  // Fire's ember sprouts keep their ground: a cushion that would lie over one stays small, or is left out.
  // Both done last, so that no other plant moves for them.
  const bare = [...plateClearings(data), ...singerClearings(data)]
  const keep = (site: ObsidianSite) => {
    const wide = site.radius * (site.kind === 'moss' ? SPREAD : 1)
    if (bare.some(c => wrapDistance(site.x, site.z, c.x, c.z, size) < c.radius + wide)) return false
    if (site.kind !== 'moss') return true
    const spread = [SPREAD, 1].find(s => !sprouting?.(site.x, site.z, site.scale * s * MOSS_COVERS + BLADE))
    site.scale *= spread ?? 1
    return spread !== undefined
  }
  const kept: ObsidianSite[] = []
  for (const [i, site] of sites.entries()) {
    if (i % 16 === 0) yield
    if (keep(site)) kept.push(site)
  }
  return kept
}
