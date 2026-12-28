/**
 * Where scenery stands in a world somebody has shaped (#542).
 *
 * Several plantings draw every place from one run of random numbers, or take the best few places in
 * the whole world. Laid on the ground as it now is, one hollow dug on a hillside dealt all of them
 * afresh: every giant plant on the planet moved, the ones beside the player included. So a planting
 * is laid once on the world as it was made, which nothing the player does can change, and each thing
 * in it is then asked only whether the ground under it still takes it. A stroke lifts or removes what
 * it touches and nothing else, and everybody who opens the world finds the same plants, whatever
 * order the strokes were made in.
 */
import { drain, type SliceStep } from '../../core/sliced'
import { seaLevel } from '../seaLevel'
import { waterSeaFrozen } from '../water/params'
import { forestOccupancy } from './forest'
import type { TerrainData } from './generate'
import { HeightSampler } from './sampler'
import { worldSeaKind } from './settings'

/** The liquid's surface at rest at (x, z), in the world given: the one standing, or the one it was made as. */
export type WaterIn = (x: number, z: number, world: TerrainData) => number

const samplers = new WeakMap<TerrainData, HeightSampler>()
/** Whether two grounds are one world, shaped or not: a stroke puts new data in the sampler, and nobody has left. */
export const sameWorld = (a: TerrainData, b: TerrainData): boolean => (a.made ?? a) === (b.made ?? b)

/** The world with nothing shaped on it; the ground itself while nobody has shaped it. */
export function madeGround(now: HeightSampler): HeightSampler {
  return now.data.made ? madeWorld(now) : now
}

/** The same, for a plan that wants to know how the world was made and nothing else: no stroke changes that, so nothing of it is noted (groundTiles.ts). */
export function madeWorld(now: HeightSampler): HeightSampler {
  const made = now.data.made ?? now.data
  let sampler = samplers.get(made)
  if (!sampler) samplers.set(made, sampler = new HeightSampler(made))
  return sampler
}

/** What a planting that keeps off the mushrooms was laid round, for `laidOnce`'s name. `stands`: as the world was made with them (Grottos.laid). */
export const roundStands = (stands: readonly { x: number; z: number }[] = []): string => stands.map(s => `${s.x},${s.z}`).join()

const plantings = new WeakMap<TerrainData, Map<string, unknown>>()
/**
 * A planting of the made world, worked out once for as long as a shaped world stands on it: every
 * stroke starts from the same one. `name` says everything it depends on besides the world and its sea.
 */
export function laidOnce<T>(now: HeightSampler, name: string, lay: () => T): T {
  return drain(laidOnceSteps(now, name, function* () { return lay() }))
}

/** `laidOnce` for a planting laid in pieces (#866). One left half way is laid again from the start. */
export function* laidOnceSteps<T>(now: HeightSampler, name: string, lay: () => Generator<SliceStep, T>): Generator<SliceStep, T> {
  const made = now.data.made
  if (!made) return yield* lay()
  let kept = plantings.get(made)
  if (!kept) plantings.set(made, kept = new Map())
  const key = `${name}|${seaLevel()}|${worldSeaKind.value}|${waterSeaFrozen.value}`
  if (!kept.has(key)) {
    const laid = yield* lay()
    if (!kept.has(key)) kept.set(key, laid)
  }
  return kept.get(key) as T
}

/** What one planted thing asks of ground that has changed under it. */
export interface Footing {
  /** How far round its root the ground matters, m. */
  radius: number
  /** Least upward part of the ground's normal it still stands on. */
  up: number
  /** Metres its root keeps above any liquid. */
  dry: number
  /** Metres it keeps from the middle of a road. */
  road: number
  /** Metres it keeps from a tree, for a planting that keeps off trees: more may be painted. */
  trees?: number
}

const RING = Array.from({ length: 8 }, (_, i) => [Math.cos((i * Math.PI) / 4), Math.sin((i * Math.PI) / 4)] as const)
const normal = { x: 0, y: 1, z: 0 }

function roadDistAt(data: TerrainData, x: number, z: number): number {
  const n = data.resolution, half = data.size / 2
  const ix = Math.max(0, Math.min(n - 1, Math.round((x + half) / data.cell))), iz = Math.max(0, Math.min(n - 1, Math.round((z + half) / data.cell)))
  return data.roadDist[iz * n + ix]
}

/** Whether a road has come within `within` metres of a place since the world was made. */
export function roadCame(now: HeightSampler, x: number, z: number, within: number): boolean {
  const road = roadDistAt(now.data, x, z)
  return road < within && road < roadDistAt(madeGround(now).data, x, z)
}

/**
 * How far the ground has carried a thing planted at (x, z) up or down, m: 0 where nothing changed,
 * null where the ground no longer takes it.
 */
export function carried(now: HeightSampler, water: WaterIn, x: number, z: number, footing: Footing): number | null {
  const made = madeGround(now)
  if (made === now) return 0
  const data = now.data, before = made.data
  let changed = false
  /** Whether liquid has come within `margin` of the ground at a place it kept clear of before. */
  const floods = (px: number, pz: number, margin: number): boolean => {
    const ground = now.heightAt(px, pz), was = made.heightAt(px, pz)
    if (ground !== was) changed = true
    return !(ground - water(px, pz, data) >= margin) && was - water(px, pz, before) >= margin
  }
  if (floods(x, z, footing.dry)) return null
  for (const [c, s] of RING) if (floods(x + c * footing.radius, z + s * footing.radius, Math.min(0, footing.dry))) return null
  if (roadCame(now, x, z, footing.road)) return null
  if (changed && now.normalAt(x, z, normal).y < Math.min(footing.up, made.normalAt(x, z, normal).y)) return null
  if (footing.trees !== undefined && forestOccupancy(data).overlaps(x, z, footing.radius, footing.trees)) return null
  return now.heightAt(x, z) - made.heightAt(x, z)
}

/** A planting laid on the made world, as the ground now carries it: what it no longer takes is gone. */
export function standing<S extends { x: number; y: number; z: number }>(now: HeightSampler, water: WaterIn, laid: S[], footing: (site: S) => Footing): S[] {
  if (!now.data.made) return laid
  const out: S[] = []
  for (const site of laid) {
    const rise = carried(now, water, site.x, site.z, footing(site))
    if (rise !== null) out.push(rise === 0 ? site : { ...site, y: site.y + rise })
  }
  return out
}

/** What `settled` moves of a boulder or a cliff: its ground, foot and top heights where it keeps them. */
interface Rock { x: number; y: number; z: number; radius: number; footMinY?: number; footMaxY?: number; skirtBottomY?: number; topY?: number }
const origins = new WeakMap<object, readonly unknown[]>()
/** The list one of these was made from: every rock the world was made with, for what is laid round them. */
export const asLaid = <R>(rocks: readonly R[]): readonly R[] => (origins.get(rocks) as readonly R[] | undefined) ?? rocks

/** Some of such a list, which still knows the rocks it was made from. */
export function someOf<R>(rocks: readonly R[], which: (rock: R) => boolean): R[] {
  const out = rocks.filter(which), laid = asLaid(rocks)
  if (laid !== rocks) origins.set(out, laid.filter(which))
  return out
}

/**
 * Rocks laid on the made world, as shaped ground now holds them. One rides up only where all of its
 * ground rose, and sinks once more than `bury` metres of its foot would show, so none ever hangs over
 * a hole. One a new road runs into is gone. `road`: metres it keeps from the middle of a road.
 */
export function settled<R extends Rock>(now: HeightSampler, laid: R[], road: number, bury: (rock: R, foot: number) => number = () => 0): R[] {
  const made = madeGround(now)
  if (made === now) return laid
  const out: R[] = []
  for (const rock of laid) {
    if (roadCame(now, rock.x, rock.z, road + rock.radius)) continue
    let least = now.heightAt(rock.x, rock.z) - made.heightAt(rock.x, rock.z), changed = least !== 0
    let foot = now.heightAt(rock.x, rock.z), high = foot, footWas = made.heightAt(rock.x, rock.z)
    // Close enough together that no brush fits between two of them unseen.
    const rings = Math.max(1, Math.ceil(rock.radius / 8))
    for (let ring = 1; ring <= rings; ring++) {
      const r = (rock.radius * ring) / rings, points = 8 * ring
      for (let i = 0; i < points; i++) {
        const x = rock.x + r * Math.cos((i / points) * 2 * Math.PI), z = rock.z + r * Math.sin((i / points) * 2 * Math.PI)
        const h = now.heightAt(x, z), was = made.heightAt(x, z)
        if (h !== was) changed = true
        least = Math.min(least, h - was); foot = Math.min(foot, h); high = Math.max(high, h); footWas = Math.min(footWas, was)
      }
    }
    if (!changed) { out.push(rock); continue }
    const by = least > 0 ? least : Math.min(0, least + Math.max(0, bury(rock, footWas)))
    out.push({
      ...rock, y: rock.y + by,
      ...(rock.footMinY === undefined ? {} : { footMinY: foot }), ...(rock.footMaxY === undefined ? {} : { footMaxY: high }),
      ...(rock.skirtBottomY === undefined ? {} : { skirtBottomY: rock.skirtBottomY + by }), ...(rock.topY === undefined ? {} : { topY: rock.topY + by }),
    })
  }
  origins.set(out, laid)
  return out
}

/** How much of a cliff's buried skirt may come to light before it sinks, m: `settled`'s `bury` for one. */
export const skirtLeft = (cliff: { skirtBottomY: number }, foot: number): number => foot - 2 - cliff.skirtBottomY
