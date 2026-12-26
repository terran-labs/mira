/**
 * What kind of water a place holds (#563, approved 17 December 2026): its class, whether its water drains
 * to the sea, a relative salinity, its warmth, depth and turbidity, and which life it can carry.
 *
 * The owner, 17 December 2026: "We should not use any specialized paths, logic, etc., for the sea as
 * opposed to an alpine lake. We do need to ensure that we think through the salinity, etc., of different
 * bodies of water. And for example, we don't plant jellyfish in high alpine lakes."
 *
 * Pure data, no three.js or Rapier: built once per world from what generation already records
 * (data.lava: the summit lake, every river with its source and the pool it feeds, `seaMouth`, `overflow`,
 * `tributary` and `cascade`; every pool with `hotSpring` and `cascadeShelf`; spring cave pools), cached by
 * that world's data, and asked per point with the local water field's answer (localSurface.ts
 * localWaterAt). Nothing here changes how water is drawn or handled; consumers opt in.
 *
 * Rules, stated so they are not mistaken for more:
 *  - Draining toward the sea is not a route for sea life up into the water, nor sea salt in it: a lake that
 *    overflows by a waterfall to the coast is fresh. Marine life (whales, jellyfish, reefs) is the sea's
 *    alone, as it was before (#689), until an accessible brackish habitat (an estuary) is modelled.
 *  - `salinityProxy` is a relative proxy from the water's class and the world's climate (0 fresh, 1 the
 *    sea's), not a measured or simulated salinity.
 *  - A point no recorded body claims is `unknown` and carries no marine life.
 */
import type { LavaFeatures, LavaPool, LavaRiver } from '../terrain/lava'
import type { SpringCavePlacement } from '../terrain/springCaveLayout'
import type { LiquidBody } from './liquidWaves'

export type WaterBodyClass = 'ocean' | 'river' | 'outflowLake' | 'terminalLake' | 'tarn' | 'hotSpring' | 'cavePool' | 'cascadePool' | 'unknown'
export type WaterTemperature = 'cold' | 'temperate' | 'warm' | 'hot'

export interface WaterHabitat {
  /** Open sea water for drifting life. */
  pelagic: boolean
  /** Whales: the sea, deep enough. */
  whales: boolean
  /** Jellyfish and mantas live in warm and temperate seas. */
  jellies: boolean
  /** Reef-building life: the sea, shallow, not cold. */
  reef: boolean
  /** Freshwater life: water that is not salty and not a hot spring. */
  freshwaterLife: boolean
}

/** One point's water. Written in place by waterPropertiesAt; no allocation per query. */
export interface WaterBodyProperties {
  class: WaterBodyClass
  /** The local field's body kind: 'sea' or 'inland'. */
  bodyKind: LiquidBody['kind']
  /** True when this water drains to the sea (the sea itself included). Not a route for sea life. */
  drainsToSea: boolean
  /** Relative salinity proxy, 0 fresh to 1 the sea's; a salt terminal lake may pass 1. Not a measurement. */
  salinityProxy: number
  temperature: WaterTemperature
  /** Metres of water here (the probe's depth when given, else 0). */
  depth: number
  /** Body scale, metres: a lake's radius, a river's width, the world's size for the sea, 0 unknown. */
  extent: number
  /** 0 clear to 1 turbid (relative). */
  sediment: number
  habitat: WaterHabitat
}

export const newWaterProperties = (): WaterBodyProperties => ({
  class: 'unknown', bodyKind: 'inland', drainsToSea: false, salinityProxy: 0, temperature: 'temperate', depth: 0, extent: 0, sediment: 0,
  habitat: { pelagic: false, whales: false, jellies: false, reef: false, freshwaterLife: false },
})

/** The world facts the classification reads. All from terrain generation; nothing from rendering. */
export interface WaterWorld {
  /** Biome look (terrain.look). */
  look: number
  seaLevel: number
  /** terrain.dry: no sea water. */
  dry: boolean
  /** Tile size, metres (the world wraps). */
  size: number
  lava: LavaFeatures
  caves?: readonly SpringCavePlacement[]
  /** Summit height over the sea, metres, and terrain.snowLine (share of it, 2 none), for cold high water. */
  summit?: number
  snowLine?: number
}

/** The local water field's answer at a point (localSurface.ts localWaterAt, depth from localWaterFieldAt). */
export interface WaterProbe { body: LiquidBody | null; level: number; depth?: number }

/** Looks whose climate is arid (Desert, Badlands, Mars): terminal lakes there turn salty. */
const ARID_LOOKS: ReadonlySet<number> = new Set([1, 6, 9])
/** Looks whose climate is cold everywhere (Glacial, Moon). */
const COLD_LOOKS: ReadonlySet<number> = new Set([4, 7])
/** The ice can have open leads even before the local water field is ready. */
export const coldOceanLook = (look: number): boolean => COLD_LOOKS.has(Math.round(look))
/** Looks whose climate is warm (Fire, Desert, Tropic, Badlands, Mire). */
const WARM_LOOKS: ReadonlySet<number> = new Set([0, 1, 3, 6, 8])
/** The Mire's water is murky by nature (palettes.ts: "round murky green-brown water"). */
const LOOK_MIRE = 8

/** Depth, metres, from which whales sing (UnderwaterAmbience.ts: the whale layer ramps 12 to 24 m). */
export const WHALE_DEPTH = 12
/** Shallower than this the sea can hold reefs. */
export const REEF_DEPTH = 30

interface Entry {
  kind: 'disc' | 'river'
  cls: WaterBodyClass
  x: number; z: number; radius: number; surface: number
  river: LavaRiver | null
  drainsToSea: boolean
  salinityProxy: number
  sediment: number
  /** Why, for explainWaterAt only. */
  reasons: readonly string[]
  /** A circle holding the whole body (centre and radius, metres), for a cheap first test. */
  bx: number; bz: number; br: number
}

export interface WaterBodyIndex {
  readonly world: WaterWorld
  readonly entries: readonly Entry[]
}

const wrap = (d: number, size: number): number => (size > 0 ? d - size * Math.round(d / size) : d)

/** Classify every inland body once and link where each one's water goes. */
export function buildWaterBodies(world: WaterWorld): WaterBodyIndex {
  const lava = world.lava
  const rivers = lava.rivers ?? []
  const arid = ARID_LOOKS.has(world.look)
  const mire = world.look === LOOK_MIRE ? 0.45 : 0
  const leaving = new Map<LavaPool, LavaRiver[]>()
  for (const r of rivers) if (r.source) { const list = leaving.get(r.source) ?? []; list.push(r); leaving.set(r.source, list) }
  const lakeOutflows = rivers.filter(r => r.overflow)
  // Does water entering this river drain to the sea? Follow it, and the pools it feeds, downhill.
  const drains = new Map<LavaRiver, boolean>()
  const follow = (r: LavaRiver, seen: Set<LavaRiver>): boolean => {
    const known = drains.get(r)
    if (known !== undefined) return known
    if (seen.has(r)) return false
    seen.add(r)
    let out = !!r.seaMouth
    if (!out) for (const next of leaving.get(r.pool) ?? []) if (follow(next, seen)) { out = true; break }
    drains.set(r, out)
    return out
  }
  for (const r of rivers) follow(r, new Set())

  const entries: Entry[] = []
  const disc = (cls: WaterBodyClass, x: number, z: number, radius: number, surface: number, toSea: boolean, reasons: string[]) => {
    const salinityProxy = cls === 'terminalLake' ? (arid ? 1.2 : 0.08) : cls === 'hotSpring' ? 0.3 : cls === 'tarn' && !toSea && arid ? 0.5 : 0.02
    const sediment = Math.min(1, (cls === 'terminalLake' ? (arid ? 0.4 : 0.25) : cls === 'tarn' || cls === 'cavePool' ? 0.05 : 0.15) + mire)
    if (cls === 'terminalLake' && arid) reasons.push('arid climate: a terminal lake concentrates salt (proxy)')
    entries.push({ kind: 'disc', cls, x, z, radius, surface, river: null, drainsToSea: toSea, salinityProxy, sediment, reasons, bx: x, bz: z, br: radius })
  }
  const lake = lava.lake
  if (lake && (world.dry || lake.surface > world.seaLevel + 0.02)) {
    const toSea = lakeOutflows.some(r => drains.get(r))
    disc('tarn', lake.x, lake.z, lake.radius, lake.surface, toSea,
      ['summit crater lake', lakeOutflows.length ? (toSea ? 'overflows by a river that drains to the sea' : 'overflows, but its river ends inland') : 'no outflow'])
  }
  for (const p of lava.pools ?? []) {
    const outs = leaving.get(p) ?? []
    const toSea = outs.some(r => drains.get(r))
    const fed = rivers.some(r => r.pool === p)
    const cls: WaterBodyClass = p.hotSpring ? 'hotSpring' : p.cascadeShelf ? 'cascadePool' : outs.length || !fed ? 'outflowLake' : 'terminalLake'
    disc(cls, p.x, p.z, p.radius, p.surface, toSea, [
      p.hotSpring ? 'hot spring' : p.cascadeShelf ? 'cascade landing pool' : outs.length ? 'a river leaves it' : fed ? 'rivers end here and none leaves (terminal)' : 'spring-fed pool',
      toSea ? 'its water drains to the sea' : 'its water does not reach the sea',
    ])
  }
  for (const c of world.caves ?? []) {
    const r = c.poolRadius ?? 0
    if (!(r > 0)) continue
    disc('cavePool', c.poolX ?? c.x, c.poolZ ?? c.z, r, c.surfaceY, false, ['spring cave pool'])
  }
  for (const r of rivers) {
    const toSea = drains.get(r) ?? false
    const b = r.bounds, bx = (b.minX + b.maxX) / 2, bz = (b.minZ + b.maxZ) / 2
    entries.push({
      bx, bz, br: Math.hypot(b.maxX - b.minX, b.maxZ - b.minZ) / 2 + r.width,
      kind: 'river', cls: 'river', x: 0, z: 0, radius: r.width / 2, surface: 0, river: r, drainsToSea: toSea, salinityProxy: 0.02,
      sediment: Math.min(1, (r.cascade ? 0.6 : 0.45) + mire),
      reasons: [r.cascade ? 'cascading river' : r.tributary ? 'tributary river' : 'river', r.seaMouth ? 'its mouth is in the sea' : toSea ? 'drains to the sea through the pools it feeds' : 'ends inland'],
    })
  }
  return { world, entries }
}

/** Fallback for minimal test stubs that omit `data.lava`. Never cached in `indexByLava`. */
const EMPTY_LAVA: LavaFeatures = { lake: null, rivers: [], pools: [] }

/** One index per world, kept as long as the world's lava data lives (a new world brings new data). */
const indexByLava = new WeakMap<LavaFeatures, WaterBodyIndex>()
export function waterBodiesFor(world: WaterWorld): WaterBodyIndex {
  if (world.lava === EMPTY_LAVA) return buildWaterBodies(world)
  let index = indexByLava.get(world.lava)
  if (!index) { index = buildWaterBodies(world); indexByLava.set(world.lava, index) }
  return index
}

/** Squared distance from (x, z) to segment a-b, with the world's wrap. */
function segDist2(x: number, z: number, ax: number, az: number, bx: number, bz: number, size: number): number {
  const px = wrap(x - ax, size), pz = wrap(z - az, size)
  const dx = wrap(bx - ax, size), dz = wrap(bz - az, size)
  const len2 = dx * dx + dz * dz
  const t = len2 > 0 ? Math.max(0, Math.min(1, (px * dx + pz * dz) / len2)) : 0
  const ex = px - dx * t, ez = pz - dz * t
  return ex * ex + ez * ez
}

/** The inland body a point lies in (nearest edge within `margin`), or null. */
function inlandAt(index: WaterBodyIndex, x: number, z: number, margin = 2): Entry | null {
  const size = index.world.size
  let best: Entry | null = null, bestD = Infinity
  for (const e of index.entries) {
    // Cheap first test against the body's bounding circle, with the world's wrap.
    const cx = wrap(x - e.bx, size), cz = wrap(z - e.bz, size), reach = e.br + margin
    if (cx * cx + cz * cz > reach * reach) continue
    let d: number
    if (e.river) {
      const r = e.river
      let m = Infinity
      for (let i = 1; i < r.points.length; i++) {
        const a = r.points[i - 1], c = r.points[i]
        const s = segDist2(x, z, a.x, a.z, c.x, c.z, size)
        if (s < m) m = s
      }
      d = Math.sqrt(m) - e.radius
    } else {
      d = Math.hypot(wrap(x - e.x, size), wrap(z - e.z, size)) - e.radius
    }
    if (d <= margin && d < bestD) { best = e; bestD = d }
  }
  return best
}

function temperatureOf(world: WaterWorld, cls: WaterBodyClass, surface: number): WaterTemperature {
  if (cls === 'hotSpring') return 'hot'
  if (coldOceanLook(world.look)) return 'cold'
  const snowAt = world.summit !== undefined && world.snowLine !== undefined && world.snowLine < 2 ? world.seaLevel + world.summit * world.snowLine : Infinity
  if (surface >= snowAt) return 'cold'
  return WARM_LOOKS.has(world.look) ? 'warm' : 'temperate'
}

const mildSea = (t: WaterTemperature): boolean => t === 'warm' || t === 'temperate'

/** Placement passes use the same sea temperature as open water in the local field. */
export function hasMildOcean(data: Parameters<typeof waterWorldOf>[0], sea: number): boolean {
  return mildSea(temperatureOf(waterWorldOf(data, sea), 'ocean', sea))
}

/**
 * The water at (x, z), written into `out`: `probe` is the local field's answer there. Null where the probe
 * finds no water or finds lava. Allocates nothing.
 */
export function waterPropertiesAt(index: WaterBodyIndex, x: number, z: number, probe: WaterProbe, out: WaterBodyProperties = newWaterProperties()): WaterBodyProperties | null {
  if (!probe.body || probe.body.liquid !== 'water' || probe.body.frozen) return null
  const world = index.world
  const depth = probe.depth !== undefined && Number.isFinite(probe.depth) ? Math.max(0, probe.depth) : 0
  const h = out.habitat
  if (probe.body.kind === 'sea') {
    const temperature = temperatureOf(world, 'ocean', world.seaLevel)
    out.class = 'ocean'; out.bodyKind = 'sea'; out.drainsToSea = true; out.salinityProxy = 1; out.temperature = temperature
    out.depth = depth; out.extent = world.size; out.sediment = world.look === LOOK_MIRE ? 0.6 : 0.15
    h.pelagic = true
    h.whales = depth >= WHALE_DEPTH
    const mild = mildSea(temperature)
    h.jellies = mild
    h.reef = depth < REEF_DEPTH && mild
    h.freshwaterLife = false
    return out
  }
  const e = inlandAt(index, x, z)
  out.class = e ? e.cls : 'unknown'
  out.bodyKind = 'inland'
  out.drainsToSea = e?.drainsToSea ?? false
  out.salinityProxy = e?.salinityProxy ?? 0
  out.temperature = temperatureOf(world, out.class, probe.level)
  out.depth = depth
  out.extent = e ? (e.river ? e.river.width : e.radius) : 0
  out.sediment = e?.sediment ?? 0
  // Marine life is the sea's alone (see the header): draining to the sea is not a route for it.
  h.pelagic = false; h.whales = false; h.jellies = false; h.reef = false
  h.freshwaterLife = !!e && out.salinityProxy < 0.1 && out.class !== 'hotSpring'
  return out
}

/**
 * True where a recorded inland body (summit lake, pool, river, spring cave pool) standing above `sea` claims
 * (x, z): fresh or terminal water, never the sea. Data only, so it works during generation before the local
 * water field exists. Marine placement adds this to its own checks as a further exclusion (#563), so it can
 * only keep marine life out, never let it in.
 */
export function inlandBodyClaims(index: WaterBodyIndex, x: number, z: number, sea: number, margin = 0): boolean {
  const e = inlandAt(index, x, z, margin)
  if (!e) return false
  if (e.river) {
    // The river's own surface at its nearest point, as the existing per-point test reads it.
    const pts = e.river.points, size = index.world.size
    let best = Infinity, y = -Infinity
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i]
      const px = wrap(x - a.x, size), pz = wrap(z - a.z, size), dx = wrap(b.x - a.x, size), dz = wrap(b.z - a.z, size)
      const len2 = dx * dx + dz * dz
      const t = len2 > 0 ? Math.max(0, Math.min(1, (px * dx + pz * dz) / len2)) : 0
      const ex = px - dx * t, ez = pz - dz * t, d2 = ex * ex + ez * ez
      if (d2 < best) { best = d2; y = a.y + (b.y - a.y) * t }
    }
    return y > sea
  }
  return e.surface > sea
}

/** The index for a placement pass's data, cached with the data's water: no allocation once built. */
export function waterBodiesForData(data: Parameters<typeof waterWorldOf>[0], sea: number): WaterBodyIndex {
  return (data.lava && indexByLava.get(data.lava)) ?? waterBodiesFor(waterWorldOf(data, sea))
}

/** The data a placement pass holds, as a WaterWorld (sea given by the caller, as its own checks take it). */
export function waterWorldOf(data: { size: number; lava?: LavaFeatures; caves?: readonly SpringCavePlacement[]; settings?: { look?: number; dry?: number; snowLine?: number }; layout?: { summitHeight?: number } }, sea: number): WaterWorld {
  const s = data.settings
  return { look: Math.round(s?.look ?? 0), seaLevel: sea, dry: (s?.dry ?? 0) > 0, size: data.size, lava: data.lava ?? EMPTY_LAVA, caves: data.caves ?? [], summit: data.layout?.summitHeight, snowLine: s?.snowLine }
}

/** Why a point's water is what it is, in words. Allocates: for diagnostics and records, never per frame. */
export function explainWaterAt(index: WaterBodyIndex, x: number, z: number, probe: WaterProbe): string[] {
  if (!probe.body) return ['no water here (dry, or the field is not built yet)']
  if (probe.body.liquid !== 'water') return ['lava, not water']
  if (probe.body.frozen) return ['frozen: ground, not water']
  if (probe.body.kind === 'sea') return ['the sea']
  const e = inlandAt(index, x, z)
  const out = e ? [...e.reasons] : ['inland water no recorded body claims: unknown, no marine life']
  if (temperatureOf(index.world, e?.cls ?? 'unknown', probe.level) === 'cold') out.push(COLD_LOOKS.has(index.world.look) ? 'cold world' : 'above the snow line')
  return out
}
