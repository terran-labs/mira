/**
 * Groves: where plants gather, for any biome (#1056).
 *
 * The owner, 24 December 2026, of the Glacial plants laid one to a jittered grid cell: "do a better
 * job of distributing things into groves with open space in between. This looks like a forest
 * painted with a splatter brush." A grid cell holds one plant however it is thinned, so it can
 * never clump. Here the world is cut into coarse cells instead. Most hold nothing, which is the
 * open ground. A cell that holds a grove tries a few places and keeps the one the biome's own
 * `suit` rates best, so a grove sits where the ground invites it. Its plants are then scattered
 * round that heart, crowded in the middle and thinning to the rim, and each is told how far out
 * it stands so the biome can put its old trees inside and its young ones and flowers at the edge.
 *
 * Every player must plan the same plants, so this file uses only what IEEE 754 and the
 * ECMAScript spec pin down exactly: the integer hash, Math.floor, Math.sqrt and + - * /. No
 * trigonometry, no Math.pow, no sort. The output order is cell order, then a point's own index.
 * Positions wrap with the world. Nothing here knows about meshes, the sampler or the renderer.
 */
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { hash2 } from './noise'

const unit = (h: number): number => (h >>> 0) / 4294967296

export interface GroveSite {
  /** Its cell's index: the same on every client, and a seed for everything that grows in it. */
  id: number
  x: number
  z: number
  /** No plant of the grove stands further than this from its heart, metres. */
  radius: number
  /** How good the ground it settled on is, 0 to 1. A biome sizes the grove's population by it. */
  vigor: number
}

export interface GroveOptions {
  /** The world's side, metres. It repeats, and so do the groves. */
  size: number
  seed: number
  /** The side of the coarse cell that holds at most one grove, metres. Rounded so cells tile the world. */
  spacing: number
  minRadius: number
  maxRadius: number
  /** The share of cells that may hold a grove, 0 to 1. The rest are open ground. */
  share: number
  /** How many places a cell tries for its grove's heart. The best ground wins. */
  tries: number
  /** How good the ground is for a grove's heart: 0 never, 1 ideal. Called `tries` times a chosen cell. */
  suit: (x: number, z: number) => number
  /** The least `suit` a grove settles for. A cell with nothing better stays open. */
  floor?: number
}

/** Where the groves of a world stand. */
export function planGroves(o: GroveOptions): GroveSite[] {
  const n = Math.max(1, Math.round(o.size / o.spacing))
  const cell = o.size / n
  const half = o.size * 0.5
  const floor = o.floor ?? 0
  const tries = Math.max(1, Math.floor(o.tries))
  const out: GroveSite[] = []
  for (let cz = 0; cz < n; cz++) {
    for (let cx = 0; cx < n; cx++) {
      if (unit(hash2(cx, cz, o.seed)) >= o.share) continue
      let best = floor
      let bx = 0
      let bz = 0
      let found = false
      for (let k = 0; k < tries; k++) {
        // Hearts keep off the cell's edge, so two groves merge only now and then.
        const x = wrapCoord(-half + (cx + 0.1 + 0.8 * unit(hash2(cx, cz, o.seed + 1 + 2 * k))) * cell, o.size)
        const z = wrapCoord(-half + (cz + 0.1 + 0.8 * unit(hash2(cx, cz, o.seed + 2 + 2 * k))) * cell, o.size)
        const s = o.suit(x, z)
        if (s > best) {
          best = s
          bx = x
          bz = z
          found = true
        }
      }
      if (!found) continue
      const vigor = best > 1 ? 1 : best
      const grown = unit(hash2(cx, cz, o.seed ^ 0x67726f76)) * (0.45 + 0.55 * vigor)
      out.push({ id: cz * n + cx, x: bx, z: bz, radius: o.minRadius + (o.maxRadius - o.minRadius) * grown, vigor })
    }
  }
  return out
}

/**
 * Share `budget` plants among the groves by their ground and their area. Whole numbers, rounded
 * down, so the shares never sum past the budget: a biome that plants no more than its grove's
 * share cannot plant more than it was given, however its numbers are tuned.
 */
export function groveQuotas(sites: readonly GroveSite[], budget: number): number[] {
  let sum = 0
  const weights: number[] = []
  for (let i = 0; i < sites.length; i++) {
    const w = (0.35 + 0.65 * sites[i].vigor) * sites[i].radius * sites[i].radius
    weights.push(w)
    sum += w
  }
  const out: number[] = []
  for (let i = 0; i < weights.length; i++) out.push(sum > 0 && budget > 0 ? Math.floor((budget * weights[i]) / sum) : 0)
  return out
}

export interface GrovePoint {
  x: number
  z: number
  /** How far out it stands: 0 at the heart, 1 at the grove's rim. */
  rim: number
  /** Its place from the heart, in units of the grove's radius. */
  ox: number
  oz: number
  /** A number of its own, for the biome to choose a size, a kind and a turn with. */
  roll: number
}

export interface GrovePointOptions {
  size: number
  seed: number
  /** Places tried. About half of them stand: the rest fall outside a lobe or lose to the thinning rim. */
  tries: number
  /** The share of a lobe's radius that is fully crowded, 0 to 1, before it thins to nothing at its rim. */
  core?: number
}

/** A grove is three overlapping lobes, never a disc: crowded where they meet at the heart. */
const LOBES = 3

/**
 * The places plants may stand in one grove, in a fixed order. Each lobe is crowded inside `core`
 * and thins to its rim, and the lobes overlap at the heart, so the middle is densest and the
 * outline is uneven. The biome still tests the ground under each place and keeps plants apart.
 */
export function grovePoints(site: GroveSite, o: GrovePointOptions): GrovePoint[] {
  const core = o.core === undefined ? 0.35 : o.core < 0 ? 0 : o.core > 0.95 ? 0.95 : o.core
  const seed = hash2(site.id, 0x6c6f6265, o.seed) | 0
  const lx: number[] = []
  const lz: number[] = []
  const lr: number[] = []
  for (let j = 0; j < LOBES; j++) {
    // A lobe's centre lies within 0.36 of the radius and it reaches at most 0.64 more: inside the rim.
    lx.push((unit(hash2(j, 1, seed)) * 2 - 1) * 0.25)
    lz.push((unit(hash2(j, 2, seed)) * 2 - 1) * 0.25)
    lr.push(0.5 + 0.14 * unit(hash2(j, 3, seed)))
  }
  const out: GrovePoint[] = []
  const tries = Math.max(0, Math.floor(o.tries))
  for (let k = 0; k < tries; k++) {
    const ux = unit(hash2(k, 4, seed)) * 2 - 1
    const uz = unit(hash2(k, 5, seed)) * 2 - 1
    const r = Math.sqrt(ux * ux + uz * uz)
    if (r >= 1) continue
    const thin = r <= core ? 0 : (r - core) / (1 - core)
    const keep = (1 - thin) * (1 - thin)
    const roll = hash2(k, 6, seed)
    if (unit(hash2(k, 7, seed)) >= keep) continue
    const j = k % LOBES
    const ox = lx[j] + ux * lr[j]
    const oz = lz[j] + uz * lr[j]
    const rim = Math.sqrt(ox * ox + oz * oz)
    out.push({
      x: wrapCoord(site.x + ox * site.radius, o.size),
      z: wrapCoord(site.z + oz * site.radius, o.size),
      rim: rim > 1 ? 1 : rim,
      ox,
      oz,
      roll,
    })
  }
  return out
}

export interface LonerOptions {
  size: number
  seed: number
  /** The side of the cell that holds at most one loner, metres. */
  spacing: number
  /** The share of cells that hold one, 0 to 1. */
  share: number
}

/** A few plants that stand alone, far from any rule: one to a cell, in a share of the cells. */
export function planLoners(o: LonerOptions): GrovePoint[] {
  const n = Math.max(1, Math.round(o.size / o.spacing))
  const cell = o.size / n
  const half = o.size * 0.5
  const out: GrovePoint[] = []
  for (let cz = 0; cz < n; cz++) {
    for (let cx = 0; cx < n; cx++) {
      const h = hash2(cx, cz, o.seed)
      if (unit(h) >= o.share) continue
      out.push({
        x: wrapCoord(-half + (cx + unit(hash2(cx, cz, o.seed + 1))) * cell, o.size),
        z: wrapCoord(-half + (cz + unit(hash2(cx, cz, o.seed + 2))) * cell, o.size),
        rim: 1,
        ox: 0,
        oz: 0,
        roll: hash2(cx, cz, o.seed + 3),
      })
    }
  }
  return out
}

/**
 * Keeps plants apart as they are planted: a wrapping grid of the circles already standing.
 * `add` a plant after `fits` says its circle touches none. Planted in the plan's fixed order, so
 * who gives way is the same on every client.
 */
export class GroveSpacing {
  private readonly n: number
  private readonly cell: number
  private readonly half: number
  private readonly cells = new Map<number, number[]>()
  private readonly xs: number[] = []
  private readonly zs: number[] = []
  private readonly rs: number[] = []
  private widest = 0

  constructor(
    private readonly size: number,
    cell = 8,
  ) {
    this.n = Math.max(1, Math.floor(size / cell))
    this.cell = size / this.n
    this.half = size * 0.5
  }

  private index(v: number): number {
    const i = Math.floor((wrapCoord(v, this.size) + this.half) / this.cell)
    return i < 0 ? 0 : i >= this.n ? this.n - 1 : i
  }

  /** True when a circle of `radius` at (x, z) touches no circle already standing. */
  fits(x: number, z: number, radius: number): boolean {
    const reach = Math.min(this.n, Math.ceil((radius + this.widest) / this.cell))
    const cx = this.index(x)
    const cz = this.index(z)
    for (let dz = -reach; dz <= reach; dz++) {
      const row = (((cz + dz) % this.n) + this.n) % this.n
      for (let dx = -reach; dx <= reach; dx++) {
        const list = this.cells.get(row * this.n + ((((cx + dx) % this.n) + this.n) % this.n))
        if (!list) continue
        for (let i = 0; i < list.length; i++) {
          const k = list[i]
          const ex = wrapDelta(x, this.xs[k], this.size)
          const ez = wrapDelta(z, this.zs[k], this.size)
          const apart = radius + this.rs[k]
          if (ex * ex + ez * ez < apart * apart) return false
        }
      }
    }
    return true
  }

  add(x: number, z: number, radius: number): void {
    const key = this.index(z) * this.n + this.index(x)
    let list = this.cells.get(key)
    if (!list) this.cells.set(key, (list = []))
    list.push(this.xs.length)
    this.xs.push(x)
    this.zs.push(z)
    this.rs.push(radius)
    if (radius > this.widest) this.widest = radius
  }
}

export interface Habitat {
  /** Rise over run across the place: 0 level. */
  slope: number
  /** Metres the ground round it stands above it: positive in a hollow, negative on a crest. */
  hollow: number
  /** 1 where the ground falls away downwind (a lee side), -1 where it faces the wind, 0 on the level. */
  lee: number
  /** 0 to 1: level ground with higher ground close beside it, a bench under a ridge. */
  bench: number
}

/**
 * The shape of the ground at a place, from nine heights: what a biome's `suit` needs to put a
 * grove on a lee side, in a hollow or on a bench under a ridge. `reach` is the scale it looks at,
 * metres; the wind is a unit direction it blows toward.
 */
export function groundHabitat(
  heightAt: (x: number, z: number) => number,
  x: number,
  z: number,
  reach: number,
  windX: number,
  windZ: number,
  out: Habitat = { slope: 0, hollow: 0, lee: 0, bench: 0 },
): Habitat {
  const h = heightAt(x, z)
  const e = heightAt(x + reach, z)
  const w = heightAt(x - reach, z)
  const s = heightAt(x, z + reach)
  const n = heightAt(x, z - reach)
  const gx = (e - w) / (2 * reach)
  const gz = (s - n) / (2 * reach)
  const slope = Math.sqrt(gx * gx + gz * gz)
  out.slope = slope
  out.hollow = (e + w + s + n) * 0.25 - h
  // Downhill along the wind is shelter. It counts fully once the ground slopes one in seven.
  const steep = slope * 7 > 1 ? 1 : slope * 7
  out.lee = slope > 1e-6 ? (-(gx * windX + gz * windZ) / slope) * steep : 0
  // A bench: the highest ground two reaches away stands well above here, and here is near level.
  const far = reach * 2.5
  let high = heightAt(x + far, z)
  const b = heightAt(x - far, z)
  const c = heightAt(x, z + far)
  const d = heightAt(x, z - far)
  if (b > high) high = b
  if (c > high) high = c
  if (d > high) high = d
  const rise = (high - h) / far
  const wall = rise <= 0.12 ? 0 : rise >= 0.5 ? 1 : (rise - 0.12) / 0.38
  const level = slope >= 0.3 ? 0 : 1 - slope / 0.3
  out.bench = wall * level
  return out
}
