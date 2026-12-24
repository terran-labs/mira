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
import { seaLevel } from '../seaLevel'
import { waterSeaFrozen } from '../water/params'
import { forestOccupancy } from './forest'
import type { TerrainData } from './generate'
import { HeightSampler } from './sampler'
import { worldSeaKind } from './settings'

/** The liquid's surface at rest at (x, z), in the world given: the one standing, or the one it was made as. */
export type WaterIn = (x: number, z: number, world: TerrainData) => number

const samplers = new WeakMap<TerrainData, HeightSampler>()
/** The world with nothing shaped on it; the ground itself while nobody has shaped it. */
export function madeGround(now: HeightSampler): HeightSampler {
  const made = now.data.made
  if (!made) return now
  let sampler = samplers.get(made)
  if (!sampler) samplers.set(made, sampler = new HeightSampler(made))
  return sampler
}

const plantings = new WeakMap<TerrainData, Map<string, unknown>>()
/**
 * A planting of the made world, worked out once for as long as a shaped world stands on it: every
 * stroke starts from the same one. `name` says everything it depends on besides the world and its sea.
 */
export function laidOnce<T>(now: HeightSampler, name: string, lay: () => T): T {
  const made = now.data.made
  if (!made) return lay()
  let kept = plantings.get(made)
  if (!kept) plantings.set(made, kept = new Map())
  const key = `${name}|${seaLevel()}|${worldSeaKind.value}|${waterSeaFrozen.value}`
  if (!kept.has(key)) kept.set(key, lay())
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
  /** Metres it keeps from a tree, for a planting that keeps off trees: they may be painted, or come up on new ground. */
  trees?: number
}

const RING = Array.from({ length: 8 }, (_, i) => [Math.cos((i * Math.PI) / 4), Math.sin((i * Math.PI) / 4)] as const)
const normal = { x: 0, y: 1, z: 0 }

function roadDistAt(data: TerrainData, x: number, z: number): number {
  const n = data.resolution, half = data.size / 2
  const ix = Math.max(0, Math.min(n - 1, Math.round((x + half) / data.cell))), iz = Math.max(0, Math.min(n - 1, Math.round((z + half) / data.cell)))
  return data.roadDist[iz * n + ix]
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
  const road = roadDistAt(data, x, z)
  if (road < footing.road && road < roadDistAt(before, x, z)) return null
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
