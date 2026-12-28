/**
 * Where the space bases hum (#850): how near the listener is to the nearest base, and whether
 * they are under one of its domes. Pure data and arithmetic for the audio (src/audio/BaseHum.ts);
 * SpaceBaseSystem builds the sites from the same plans it draws, so the sound is wherever the
 * base is, the arrival court included.
 *
 * Desert sanctuaries are stone and water, not machinery: they have no site and stay quiet.
 */
import { DESERT_SANCTUARY_IDS, type SpaceBasePlan } from './grammar'
import type { SpaceBasePlacement } from './spaceBaseLayout'

/** Metres beyond a base's footprint at which its hum is first heard. */
export const BASE_HUM_RANGE = 180
/** Metres above or below a base's ground before height starts to count as distance. */
const LEVEL_BAND = 40
/** Metres inside a dome's shell over which its sound comes in: no step at the portal. */
const DOME_EDGE = 4

export interface BaseHumSite {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly cos: number
  readonly sin: number
  /** The base's footprint radius (m): inside it the hum is at its full level. */
  readonly radius: number
  /** Each dome in the base's own frame: x, y, z of its centre and its radius, four numbers apiece. */
  readonly domes: Float32Array
}

export interface BaseHumSample {
  /** 0 out of earshot, 1 inside the base's footprint. */
  near: number
  /** 0 in the open, 1 well inside a dome. */
  dome: number
  /** The nearest base's centre at its image nearest the listener; meaningful only while near > 0. */
  x: number
  z: number
}

export const newBaseHumSample = (): BaseHumSample => ({ near: 0, dome: 0, x: 0, z: 0 })

/** The hum site of a placed base, or null for one that has no machinery. */
export function baseHumSite(p: SpaceBasePlacement, plan: SpaceBasePlan): BaseHumSite | null {
  if ((DESERT_SANCTUARY_IDS as readonly string[]).includes(p.archetype)) return null
  const domes: number[] = []
  for (const prim of plan.primitives) if (prim.kind === 'dome') domes.push(prim.x, prim.y, prim.z, prim.radius)
  const radius = plan.footprintRadius > 0 ? plan.footprintRadius : p.footprintRadius
  if (!Number.isFinite(p.x + p.y + p.z + p.yaw) || !(radius > 0)) return null
  return { x: p.x, y: p.y, z: p.z, cos: Math.cos(p.yaw), sin: Math.sin(p.yaw), radius, domes: Float32Array.from(domes) }
}

/**
 * Sample the hum at (px, py, pz) on a world `size` metres across (0 for one that does not wrap).
 * Writes into `out` and allocates nothing. Always finite.
 */
export function baseHumAt(sites: readonly BaseHumSite[], size: number, px: number, py: number, pz: number, out: BaseHumSample): BaseHumSample {
  out.near = 0; out.dome = 0
  if (sites.length === 0 || !Number.isFinite(px + py + pz)) return out
  const half = size * 0.5
  let best = BASE_HUM_RANGE, hit: BaseHumSite | undefined, hx = 0, hz = 0
  for (let i = 0; i < sites.length; i++) {
    const s = sites[i]
    let dx = px - s.x, dz = pz - s.z
    if (size > 0) {
      if (dx > half) dx -= size; else if (dx < -half) dx += size
      if (dz > half) dz -= size; else if (dz < -half) dz += size
    }
    const reach = s.radius + BASE_HUM_RANGE
    if (dx > reach || dx < -reach || dz > reach || dz < -reach) continue
    const flat = Math.max(0, Math.sqrt(dx * dx + dz * dz) - s.radius)
    const dy = Math.max(0, Math.abs(py - s.y) - LEVEL_BAND)
    const edge = Math.sqrt(flat * flat + dy * dy)
    if (edge < best) { best = edge; hit = s; hx = dx; hz = dz }
  }
  if (!hit) return out
  const t = 1 - best / BASE_HUM_RANGE
  out.near = t * t * (3 - 2 * t)
  out.x = px - hx; out.z = pz - hz
  // The listener in the base's own frame: the inverse of the yaw SpaceBaseSystem draws it with.
  const lx = hx * hit.cos - hz * hit.sin, lz = hx * hit.sin + hz * hit.cos, ly = py - hit.y
  const domes = hit.domes
  let inside = 0
  for (let i = 0; i < domes.length; i += 4) {
    const ex = lx - domes[i], ey = ly - domes[i + 1], ez = lz - domes[i + 2]
    const depth = (domes[i + 3] - Math.sqrt(ex * ex + ey * ey + ez * ez)) / DOME_EDGE
    if (depth > inside) inside = depth
  }
  out.dome = inside > 1 ? 1 : inside
  return out
}
