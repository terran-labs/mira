/**
 * Every body of water describes itself (#762, the owner: "each body of water, stream, lake, ocean,
 * whatnot, describes its salinity, transparency, etc."): an ocean, a lake, a tarn, a pond, a river
 * or a lava lake, with its salinity, its surface's elevation, where it lies and how it looks from
 * above and from within. Systems that need to know what water they are in (underwater optics, the
 * calm-water surface, ecology) ask the body, not the planet.
 *
 * A world may list its bodies outright (TerrainData.waterBodies, set by a pass that makes them,
 * such as the inland lakes). Otherwise they are derived from what the world already has: its sea,
 * its inland lake and its pools, by its settings, exactly as those were drawn before, so a world
 * that predates bodies reads the same through them. Cached per world.
 */
import { wrapDelta } from '../../../shared/wrap'
import type { TerrainData } from '../terrain/generate'
import type { LavaFeatures, LavaPool, LavaRiver } from '../terrain/lava'
import { LOOK_NAMES, paletteFor } from '../terrain/palettes'
import { isLandlocked } from '../terrain/settings'
import { isFreshwaterWorld } from '../terrain/worldTraits'
import { inlandBodySalinity, resolveBiomeContext } from '../biomeCanon'
import { GLACIAL_SCATTER, GLACIAL_WATER, MIRE_SCATTER, TROPICAL_SCATTER, type UnderwaterScatter } from './waterEffectsMath'

export function marineScatter(look: number): UnderwaterScatter {
  return LOOK_NAMES[look] === 'swamp' ? MIRE_SCATTER : TROPICAL_SCATTER
}

export type WaterBodyKind = 'ocean' | 'lake' | 'tarn' | 'river' | 'pond' | 'lava'
export type Rgb = readonly [number, number, number]

export interface WaterBody {
  id: string
  kind: WaterBodyKind
  /** 0 fresh to 1 marine. */
  salinity: number
  /** The surface's height at rest, metres (the sea's: its level). */
  elevation: number
  /** Where it lies, world metres; absent for the sea, which is everywhere below its level. */
  center?: { x: number; z: number }
  radius?: number
  /** Metres at which a tenth of an object's own colour survives through it (0: use the world's setting). */
  clarity: number
  /** Linear colours of its shallows and depths. */
  shallowColor: Rgb
  deepColor: Rgb
  /** The light its water scatters, by depth zone (waterEffectsMath.ts). */
  underwaterScatter: UnderwaterScatter
  /** 0 an open sea, 1 a sheltered lake: how still it lies (capillary ripples, calm optics). */
  calmness: number
}

/** What a world's bodies are derived from. */
export type WaterBodyWorld = Pick<TerrainData, 'settings'> & { size?: number; lava?: LavaFeatures; waterBodies?: readonly WaterBody[] }

const srgbToLinear = (hex: number): Rgb => {
  const c = (v: number) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }
  return [c((hex >> 16) & 255), c((hex >> 8) & 255), c(hex & 255)]
}

/** Below this radius (m) a still freshwater body is a pond, not a lake. */
const POND_RADIUS = 40
/** A small lake this high (m) is a tarn: a high-country pool under the peaks. */
const TARN_RADIUS = 80, TARN_ELEVATION = 150

/**
 * The bodies a world has, derived from its sea, lake and pools: the sea (an ocean, or on a
 * freshwater world its lake) when `seaKind` is water and the world is not dry, and each inland
 * lake and pool, lava on a volcanic world.
 */
export function describeWaterBodies(data: WaterBodyWorld, sea: number, seaKind: number): WaterBody[] {
  if (data.waterBodies) return [...data.waterBodies]
  const s = data.settings
  const out: WaterBody[] = []
  const palette = paletteFor(s.look)
  const fresh = isFreshwaterWorld(data)
  const marine = (): Pick<WaterBody, 'salinity' | 'shallowColor' | 'deepColor' | 'underwaterScatter' | 'calmness'> => ({
    salinity: 1, shallowColor: srgbToLinear(palette.seaShallow), deepColor: srgbToLinear(palette.seaDeep),
    underwaterScatter: marineScatter(s.look), calmness: 0,
  })
  const glacial = (): Pick<WaterBody, 'salinity' | 'shallowColor' | 'deepColor' | 'underwaterScatter' | 'calmness'> => ({
    salinity: 0, shallowColor: GLACIAL_WATER.shallow, deepColor: GLACIAL_WATER.deep, underwaterScatter: GLACIAL_SCATTER, calmness: 1,
  })
  const dry = Number(s.dry) > 0
  const ctx = resolveBiomeContext({ settings: s, sea, seaKind })
  // A landlocked world has no sea (settings.ts terrainLandlocked): its water is its inland bodies.
  if (!dry && !isLandlocked(s) && seaKind === 1 && Number.isFinite(sea)) {
    out.push({ id: 'sea', kind: fresh ? 'lake' : 'ocean', elevation: sea, clarity: 0, ...(fresh ? glacial() : marine()) })
  }
  const volcanic = ctx.hasMoltenInland
  const rivers = data.lava?.rivers ?? []
  const leaving = new Map<LavaPool, LavaRiver[]>()
  for (const r of rivers) if (r.source) { const list = leaving.get(r.source) ?? []; list.push(r); leaving.set(r.source, list) }
  const drains = new Map<LavaRiver, boolean>()
  const follow = (r: LavaRiver, seen: Set<LavaRiver>): boolean => {
    const known = drains.get(r)
    if (known !== undefined) return known
    if (seen.has(r)) return false
    seen.add(r)
    let reachesSea = !!r.seaMouth
    if (!reachesSea) for (const next of leaving.get(r.pool) ?? []) if (follow(next, seen)) { reachesSea = true; break }
    drains.set(r, reachesSea)
    return reachesSea
  }
  for (const r of rivers) follow(r, new Set())
  const inland = (id: string, x: number, z: number, radius: number, surface: number, salinity: number): WaterBody => volcanic
    ? { id, kind: 'lava', elevation: surface, center: { x, z }, radius, clarity: 0, ...marine(), salinity: 0, calmness: 1 }
    : { id, kind: radius < POND_RADIUS ? 'pond' : radius < TARN_RADIUS && surface > TARN_ELEVATION ? 'tarn' : 'lake', elevation: surface, center: { x, z }, radius, clarity: 0,
      ...(fresh ? { ...glacial(), salinity } : { ...marine(), salinity, calmness: 1 }) }
  const lake = data.lava?.lake
  if (lake) {
    const toSea = rivers.some(r => r.overflow && drains.get(r))
    const sal = fresh ? 0 : inlandBodySalinity(s.look, 'tarn', toSea)
    out.push(inland('lake', lake.x, lake.z, lake.radius, lake.surface, sal))
  }
  data.lava?.pools.forEach((p, i) => {
    const outs = leaving.get(p) ?? []
    const toSea = outs.some(r => drains.get(r))
    const fed = rivers.some(r => r.pool === p)
    const cls = p.hotSpring ? 'hotSpring' : p.cascadeShelf ? 'cascadePool' : outs.length || !fed ? 'outflowLake' : 'terminalLake'
    // Keep ordinary freshwater basin lakes at 0 salinity while matching hot-spring and terminal salinity (#1296 P1).
    const sal = fresh && !p.hotSpring && cls !== 'terminalLake' ? 0 : inlandBodySalinity(s.look, cls, toSea)
    out.push(inland(`pool-${i}`, p.x, p.z, p.radius, p.surface, sal))
  })
  return out
}

const cache = new WeakMap<object, { sea: number; seaKind: number; bodies: WaterBody[] }>()

/** The world's bodies (cached per world, sea level and sea kind). */
export function waterBodiesOf(data: WaterBodyWorld, sea: number, seaKind: number): readonly WaterBody[] {
  const hit = cache.get(data)
  if (hit && hit.sea === sea && hit.seaKind === seaKind && !data.waterBodies) return hit.bodies
  const bodies = describeWaterBodies(data, sea, seaKind)
  cache.set(data, { sea, seaKind, bodies })
  return bodies
}

/** The world's main body: its sea, or failing that its largest inland body. Null on a dry world. */
export function primaryWaterBody(data: WaterBodyWorld, sea: number, seaKind: number): WaterBody | null {
  const bodies = waterBodiesOf(data, sea, seaKind)
  const sheet = bodies.find(b => !b.center)
  if (sheet) return sheet
  let best: WaterBody | null = null
  for (const b of bodies) if (!best || (b.radius ?? 0) > (best.radius ?? 0)) best = b
  return best
}

/**
 * The body whose surface stands highest over ground `ground` at world (x, z), as the liquid
 * lookup takes it (lavaSurfaceAt: the highest surface wins), or null where none covers it.
 */
export function waterBodyAt(data: WaterBodyWorld, x: number, z: number, ground: number, sea: number, seaKind: number): WaterBody | null {
  let best: WaterBody | null = null
  const size = data.size
  const wrap = typeof size === 'number' && Number.isFinite(size) && size > 0
  for (const b of waterBodiesOf(data, sea, seaKind)) {
    if (b.elevation <= ground) continue
    if (b.center && b.radius !== undefined) {
      const dx = wrap ? wrapDelta(x, b.center.x, size) : x - b.center.x
      const dz = wrap ? wrapDelta(z, b.center.z, size) : z - b.center.z
      if (dx * dx + dz * dz >= b.radius * b.radius) continue
    }
    if (!best || b.elevation > best.elevation) best = b
  }
  return best
}
