/**
 * Where Obsidian's native plants stand (issue #864).
 *
 * A pure function of the world's seed and terrain, the same for every player: integer hashing and
 * + - * / sqrt only (noise.ts). No renderer imports.
 *
 * The plants grow in clumps with open floors between them. Three kinds of clump share the four
 * species: a stand of reeds in a hollow, a scatter of silver globes on open shelves, and a bank of
 * ferns. Cushion moss fills in round all three and leans toward the lower ground.
 */
import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { nearEnclosurePlan } from '../caves/enclosurePlan'
import { forestOccupancy } from '../forest'
import { SEA_LEVEL, type TerrainData } from '../generate'
import { bankAt, type BankSources } from '../lavaBanks'
import { fbm, hash2, rng, subSeed } from '../noise'
import type { HeightSampler } from '../sampler'
import { SceneryOccupancy, structuralOccupancy } from '../sceneryOccupancy'
import { materializationPointOf } from '../spawn'

export const LOOK_OBSIDIAN = 5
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
  /** Metres the plant fills at its widest, lean included. */
  radius: number
  /** How far it leans, as a slope along x and z. */
  leanX: number
  leanZ: number
  /** 0 to 1, for its shade. */
  tint: number
  /** The stem a vehicle would meet, for whatever makes plants solid. 0 for a soft plant. */
  trunkRadius: number
  trunkHeight: number
}

/** Reach and height in metres at scale 1. tests/world/obsidian-flora-864.test.ts holds the drawn shapes inside them. */
export const OBSIDIAN_SHAPE: Record<ObsidianKind, { radius: number; height: number }> = {
  spire: { radius: 0.68, height: 3.55 },
  globe: { radius: 0.66, height: 1.12 },
  reed: { radius: 0.56, height: 2.06 },
  fern: { radius: 0.62, height: 0.72 },
  moss: { radius: 1, height: 0.4 },
}

/** Clear ground round a pad: anything tall, and anything low and soft. */
export const PAD_CLEAR_TALL = 52, PAD_CLEAR_LOW = 34
/** The open lane ahead of the arrival: half its width and its length. */
export const LANE_HALF = 12, LANE_LENGTH = 140
/** Metres kept from the edge of a lava river, pool or lake. */
export const LAVA_CLEAR = 6
/** Metres above the sea: over the burnt shore, and over the beach crabs' band if the sea is water. */
export const SHORE_CLEAR = 3.4

const TAU = 6.283185307179586
const NONE: readonly { x: number; z: number }[] = []

/** The way the player faces on arrival, as a unit vector. Rounded, so every engine's sine gives the same one. */
export function arrivalForward(heading: number): { x: number; z: number } {
  const x = Math.round(-Math.sin(heading) * 4096) / 4096, z = Math.round(-Math.cos(heading) * 4096) / 4096
  const l = Math.sqrt(x * x + z * z) || 1
  return { x: x / l, z: z / l }
}

export function obsidianPlantSites(
  data: TerrainData, sampler: HeightSampler, grottos: readonly { x: number; z: number }[] = NONE,
): ObsidianSite[] {
  const sites: ObsidianSite[] = []
  if (Math.round(data.settings.look) !== LOOK_OBSIDIAN || !((data.settings.livingArrival ?? 0) > 0)) return sites
  const { size, layout, lava } = data
  // The shared table reserves 80 m round a pad. These plants keep their own two distances instead.
  const occupied = structuralOccupancy({ ...data, layout: { ...layout, spawns: [] } })
  occupied.reserveInsets(data)
  const forest = forestOccupancy(data)
  const planted = new SceneryOccupancy(size)
  const reserve = (p: { x: number; z: number }, radius: number) =>
    occupied.register({ x: p.x, z: p.z, radius, category: 'Obsidian flora', clearance: 0 })
  for (const base of data.spaceBases ?? []) {
    reserve(base, Math.max(base.gradeRadius ?? 0, base.footprintRadius, base.plinthRadius) + 12)
    if (base.featured) reserve(base.featured, 38)
  }
  for (const cave of data.caves ?? []) reserve(cave, cave.clearRadius + 4)
  for (const g of grottos) reserve(g, 28)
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
  const start = materializationPointOf(sampler)
  const ahead = arrivalForward(start.heading)
  const pads = [start, ...layout.spawns]
  const random = rng(subSeed(data.seed, 86405))
  const normal = { x: 0, y: 1, z: 0 }

  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  /** How far the ground here lies below the ground ten metres off, on average. */
  const hollow = (x: number, z: number) =>
    (ground(x + 10, z) + ground(x - 10, z) + ground(x, z + 10) + ground(x, z - 10)) * 0.25 - ground(x, z)

  function place(rawX: number, rawZ: number, kind: ObsidianKind, scale: number): ObsidianSite | null {
    const x = wrapCoord(rawX, size), z = wrapCoord(rawZ, size), low = kind === 'fern' || kind === 'moss'
    const leanMax = kind === 'reed' ? 0.07 : kind === 'moss' ? 0 : 0.05
    const leanX = (random() * 2 - 1) * leanMax, leanZ = (random() * 2 - 1) * leanMax
    const tall = 0.86 + random() * 0.3, tint = random(), yaw = random() * TAU
    const shape = OBSIDIAN_SHAPE[kind]
    const lean = Math.sqrt(leanX * leanX + leanZ * leanZ)
    const radius = scale * (shape.radius + lean * shape.height * tall)
    if (planted.overlaps(x, z, radius, 0.04)) return null
    const y = ground(x, z)
    if (!(y > SEA_LEVEL + SHORE_CLEAR)) return null
    if (sampler.normalAt(x, z, normal).y < (low ? 0.82 : 0.87)) return null
    const clear = (low ? PAD_CLEAR_LOW : PAD_CLEAR_TALL) + radius
    for (const pad of pads) {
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
    if (occupied.overlaps(x, z, radius, 2) || forest.overlaps(x, z, radius)) return null
    if (nearEnclosurePlan(data, x, z, radius + 6, y)) return null
    if (bankAt(banks, x, z, LAVA_CLEAR + radius, bank)) return null
    const site: ObsidianSite = {
      x, y, z, kind, scale, tall, yaw, radius, leanX, leanZ, tint,
      trunkRadius: kind === 'spire' ? 0.075 * scale : 0, trunkHeight: kind === 'spire' ? shape.height * scale * tall : 0,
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
  function clump(cx: number, cz: number, kind: Clump, big: number, flower: boolean) {
    // Long way across the slope, as growth lies along a shelf.
    sampler.normalAt(wrapCoord(cx, size), wrapCoord(cz, size), normal)
    let ux = -normal.z, uz = normal.x
    let l = Math.sqrt(ux * ux + uz * uz)
    if (l < 0.03) { ux = random() * 2 - 1; uz = random() * 2 - 1; l = Math.sqrt(ux * ux + uz * uz) || 1; if (l === 1) ux = 1 }
    ux /= l; uz /= l
    const seed = hash2(Math.floor(cx), Math.floor(cz), data.seed) | 0
    const before = sites.length
    const fill = (n: number, kind: ObsidianKind, long: number, wide: number, lo: number, hi: number) => {
      for (let i = 0, got = 0; i < n * 9 && got < n; i++) {
        const p = scatter(cx, cz, ux, uz, long, wide, seed)
        const roll = random()
        if (place(p.x, p.z, kind, lo + (hi - lo) * roll * (0.4 + 0.6 * roll))) got++
      }
    }
    if (flower) {
      for (let i = 0; i < 12; i++) {
        const p = scatter(cx, cz, ux, uz, 3, 3, seed)
        if (place(p.x, p.z, 'spire', 0.88 + 0.26 * random())) break
      }
    }
    if (kind === 'reeds') {
      // Five stems to a root, so three to eight roots make a stand of 15 to 40.
      fill(3 + Math.floor(5.99 * big), 'reed', 2.6 + 1.6 * big, 1.6 + 0.9 * big, 0.6, 1.2)
      fill(1 + Math.floor(3 * random()), 'fern', 7.5, 5.5, 0.75, 1.15)
    } else if (kind === 'globes') {
      fill(4 + Math.floor(5.99 * big), 'globe', 6.5 + 2.5 * big, 4 + 2 * big, 0.55, 1.5)
      if (random() < 0.4) fill(2, 'fern', 8, 5, 0.75, 1.1)
    } else {
      fill(4 + Math.floor(5.99 * big), 'fern', 5.5 + 2 * big, 3.2 + big, 0.75, 1.45)
      if (random() < 0.35) fill(1, 'globe', 7, 5, 0.7, 1.2)
    }
    if (sites.length === before) return 0
    // Moss: large cushions first, then small ones into the gaps, each pair of tries keeping the lower ground.
    const cushions = 9 + Math.floor(9.99 * big)
    for (let i = 0; i < cushions * 5; i++) {
      const p = scatter(cx, cz, ux, uz, 4.6 + 2 * big, 2.9 + 1.3 * big, seed)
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
      const q = scatter(cx, cz, ux, uz, 4.6 + 2 * big, 2.9 + 1.3 * big, seed)
      if (ground(q.x, q.z) < ground(mx, mz)) { mx = q.x; mz = q.z }
      place(mx, mz, 'moss', i < cushions * 1.5 ? 0.75 + 0.7 * random() : 0.3 + 0.4 * random())
    }
    return sites.length - before
  }

  // The first view: clumps just past the pad's clear ground, 12 to 45 degrees either side of the lane.
  // The planet curves out of sight beyond about 65 m on level ground, so most stand nearer than 80.
  const order: readonly Clump[] = ['globes', 'reeds', 'ferns', 'globes', 'reeds', 'ferns', 'reeds', 'globes', 'ferns', 'reeds', 'globes', 'reeds']
  const seen: { x: number; z: number }[] = []
  for (let i = 0, made = 0; i < 160 && made < order.length; i++) {
    const kind = order[made], low = kind === 'ferns'
    const roll = random(), out = low ? 40 + 26 * roll : 57 + 42 * roll * roll, hand = i % 2 ? 1 : -1
    // A slope across the lane: 0.23 is 13 degrees and 0.97 is 44.
    const t = (0.23 + 0.74 * random()) * hand, k = out / Math.sqrt(1 + t * t)
    const x = start.x + (ahead.x + ahead.z * t) * k, z = start.z + (ahead.z - ahead.x * t) * k
    // Open floor between one clump and the next.
    if (seen.some(p => (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z) < 13 * 13)) continue
    if (clump(x, z, kind, 0.45 + 0.55 * random(), made === 0 || made === 7) > 6) { made++; seen.push({ x, z }) }
  }
  // A thinner ring for whoever turns round.
  for (let i = 0, made = 0; i < 24 && made < 4; i++) {
    const a = random() * 2 - 1, b = random() * 2 - 1, d = Math.sqrt(a * a + b * b)
    if (d < 0.1 || d > 1 || (a * ahead.x + b * ahead.z) / d > 0.5) continue
    const out = 62 + 46 * random()
    if (clump(start.x + a / d * out, start.z + b / d * out, made % 2 ? 'reeds' : 'globes', 0.5 * random(), false)) made++
  }

  // The rest of the world, in its own stretches of growth with bare glass between.
  const CELL = 46, cells = Math.floor(size / CELL), half = size * 0.5
  for (let cz = 0; cz < cells; cz++) for (let cx = 0; cx < cells; cx++) {
    const x = -half + (cx + 0.2 + 0.6 * random()) * CELL, z = -half + (cz + 0.2 + 0.6 * random()) * CELL
    const roll = random(), pick = random(), big = random()
    const patch = fbm(x * 0.0061 + 3.7, z * 0.0061 - 9.2, data.seed ^ 0x86, 3)
    if (roll > 0.12 + 1.9 * patch) continue
    const y = ground(x, z)
    if (!(y > SEA_LEVEL + SHORE_CLEAR)) continue
    const dx = wrapDelta(start.x, x, size), dz = wrapDelta(start.z, z, size)
    if (dx * dx + dz * dz < 125 * 125) continue
    const h = hollow(x, z)
    const kind: Clump = h > 0.5 ? (pick < 0.78 ? 'reeds' : 'ferns')
      : h < -0.4 ? (pick < 0.75 ? 'globes' : 'ferns')
        : pick < 0.42 ? 'globes' : pick < 0.72 ? 'ferns' : 'reeds'
    // About one silver globe in twenty has flowered.
    clump(x, z, kind, big, kind === 'globes' && random() < 0.27)
  }
  return sites
}
