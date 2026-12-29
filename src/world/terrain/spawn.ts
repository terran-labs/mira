/** Vehicle arrival and safe placement around the materialization pad. */
import { wrapDelta, wrapDistance } from '../../../shared/wrap'
import { alpineAscentActive, sampleAlpineAscentRoute } from './alpineValley'
import { inTheWay, standingParts, VIEW_SPREAD, type Standing } from '../architecture/siteFootprint'
import { arrivalSlots } from './arrivalSlots'
import { arrivalView, arrivalWelcome, welcomeHeading } from './arrivalView'
import { seededBasin, sierraBasinFrame } from './glacialBasinFrame'
import { hasGlacialLandform, usesGlacialBasinPasses } from './worldTraits'
import type { HeightSampler } from './sampler'

const SPACING = 7
/** Spawn this far above the ground so wheels settle instead of starting interpenetrated. */
export const SPAWN_CLEARANCE = 2
/** Vertical offset per stacked vehicle when spawning onto the designated materialization pad. */
export const STACK_STEP_Y = 3.2
/** Horizontal radius around the materialization pad centre checked for existing stack occupants. */
export const STACK_RADIUS = 6
/** Minimum horizontal clearance (metres) kept from any human player vehicle during materialization. */
export const HUMAN_CLEAR_RADIUS = 7
/** Concentric ring radii (metres) around Pad 0 inside the flat pad apron used when Pad 0 cannot take another stack. */
export const PAD_CLEAR_RADII = [8, 12, 16, 20, 24] as const
/** Initial sideways offset (metres) when stacking onto an occupied pad so upper roofs cannot balance dead-center. */
export const STACK_OFFSET_XZ = 0.38
/** Gentle lateral impulse speed (m/s) applied on release/teleport so stacked arrivals spill cleanly beside the pad occupant. */
export const STACK_SPILL_SPEED = 4.2

/** Compute alternating sideways offset and staggered spill velocity perpendicular to `heading` for stacked arrivals. */
export function stackSpill(heading: number, layer: number): { ox: number; oz: number; vx: number; vy: number; vz: number } {
  const rightX = Math.cos(heading)
  const rightZ = -Math.sin(heading)
  const fwdX = -Math.sin(heading)
  const fwdZ = -Math.cos(heading)
  const side = layer % 2 === 0 ? 1 : -1
  const ring = Math.floor(layer / 2) % 3
  const fore = ring === 0 ? 0 : ring === 1 ? 0.55 : -0.55
  return {
    ox: rightX * side * STACK_OFFSET_XZ,
    oz: rightZ * side * STACK_OFFSET_XZ,
    vx: rightX * side * STACK_SPILL_SPEED + fwdX * fore * STACK_SPILL_SPEED,
    vy: 0.6,
    vz: rightZ * side * STACK_SPILL_SPEED + fwdZ * fore * STACK_SPILL_SPEED,
  }
}

export interface SpawnSpot {
  x: number
  y: number
  z: number
  heading: number
}

export interface MaterializationOccupant {
  x: number
  y: number
  z: number
  human: boolean
}

export interface MaterializationSurface {
  surfaceY: number
  baseY: number
}

export interface MaterializationSpotResult {
  x: number
  y: number
  z: number
  heading: number
  stacked: boolean
  spill?: { x: number; y: number; z: number }
}

export interface MaterializationSpotOptions {
  pad: SpawnSpot
  occupants: readonly MaterializationOccupant[]
  /** Return surface and base spawn heights at `(x, z)`, or null/undefined if unsafe for this vehicle. */
  probe: (x: number, z: number) => MaterializationSurface | null | undefined
  /** Allow vertical stacking above non-human (bot) vehicles when no human occupies that column. Defaults to true. */
  allowStackAboveBots?: boolean
  /** Wrapping world side length in metres, or 0 when non-wrapping. Defaults to 0. */
  wrapSize?: number
  /** Horizontal clearance radius around any human player vehicle (metres). Defaults to HUMAN_CLEAR_RADIUS. */
  humanClearRadius?: number
  /** Horizontal clearance radius around non-human vehicles for ground placement (metres). Defaults to SPACING. */
  vehicleClearRadius?: number
  /** Arrival slot hint used to alternate ring sides across multiple arrivals. Defaults to 0. */
  slot?: number
  /** Places known to be clear, nearest first, in a world entered at its base. The rings would reach into it (#1119). */
  places?: readonly { readonly x: number; readonly z: number }[]
}

/** Horizontal distance on XZ, respecting wrapping worlds when `wrapSize > 0`. */
export function flatDistXZ(ax: number, az: number, bx: number, bz: number, wrapSize = 0): number {
  if (wrapSize > 0) return wrapDistance(ax, az, bx, bz, wrapSize)
  const dx = ax - bx, dz = az - bz
  return Math.sqrt(dx * dx + dz * dz)
}

function withinDistXZ(ax: number, az: number, bx: number, bz: number, radius: number, wrapSize: number): boolean {
  if (wrapSize > 0) return wrapDistance(ax, az, bx, bz, wrapSize) < radius
  const dx = ax - bx, dz = az - bz
  return dx * dx + dz * dz < radius * radius
}

function hasHumanInColumn(
  humans: readonly MaterializationOccupant[],
  x: number,
  z: number,
  humanClearRadius: number,
  wrapSize: number,
): boolean {
  for (let i = 0; i < humans.length; i++) {
    const h = humans[i]
    if (withinDistXZ(h.x, h.z, x, z, humanClearRadius, wrapSize)) return true
  }
  return false
}

function columnBots(
  bots: readonly MaterializationOccupant[],
  x: number,
  z: number,
  surfaceY: number,
  baseY: number,
  radius: number,
  wrapSize: number,
): { count: number; highestY: number } {
  let count = 0
  let highestY = -Infinity
  const minY = surfaceY - 4, maxY = baseY + 60
  for (let i = 0; i < bots.length; i++) {
    const b = bots[i]
    if (b.y < minY || b.y > maxY) continue
    if (withinDistXZ(b.x, b.z, x, z, radius, wrapSize)) {
      count++
      if (b.y > highestY) highestY = b.y
    }
  }
  return { count, highestY }
}

const ringOffsetCache = new Map<number, readonly number[]>()
function ringOffsets(steps: number, slot: number): readonly number[] {
  const baseSide = Math.abs(Math.floor(slot)) % 2 === 0 ? 1 : -1
  const key = (steps << 1) | (baseSide > 0 ? 1 : 0)
  const cached = ringOffsetCache.get(key)
  if (cached) return cached
  const angles: number[] = []
  for (let i = 0; i < steps; i++) angles.push((i / steps) * Math.PI * 2)
  // Prefer lateral sides (+-PI/2) first so arrivals sit beside the pad rather than blocking its forward road.
  angles.sort((a, b) => {
    const da = 1 - Math.abs(Math.sin(a)), db = 1 - Math.abs(Math.sin(b))
    if (Math.abs(da - db) > 1e-6) return da - db
    const ca = Math.cos(a), cb = Math.cos(b)
    if (Math.abs(ca - cb) > 1e-6) return ca - cb
    return baseSide * (Math.sin(b) - Math.sin(a))
  })
  ringOffsetCache.set(key, angles)
  return angles
}

function tryStackAboveBots(
  colX: number,
  colZ: number,
  baseY: number,
  heading: number,
  botCount: number,
  highestBotY: number,
  humans: readonly MaterializationOccupant[],
  humanRadius: number,
  wrapSize: number,
): MaterializationSpotResult | null {
  const spill = stackSpill(heading, botCount)
  const sx = colX + spill.ox
  const sz = colZ + spill.oz
  const sy = Math.max(baseY, highestBotY + STACK_STEP_Y)
  if (hasHumanInColumn(humans, sx, sz, humanRadius, wrapSize)) return null
  return {
    x: sx,
    y: sy,
    z: sz,
    heading,
    stacked: true,
    spill: { x: spill.vx, y: spill.vy, z: spill.vz },
  }
}

/**
 * Pick a safe materialization spot at or around `pad`.
 *
 * Bots may stack vertically above other bots at `pad` when no human player occupies that column,
 * preserving single-pad bot arrivals. Whenever any human player vehicle occupies a candidate
 * column, vertical stacking is forbidden there and a clear nearby spot around the pad is chosen
 * instead with horizontal separation from every human player.
 */
export function resolveMaterializationSpot(options: MaterializationSpotOptions): MaterializationSpotResult | null {
  const { pad, probe } = options
  const allowStackAboveBots = options.allowStackAboveBots ?? true
  const wrapSize = options.wrapSize && options.wrapSize > 0 ? options.wrapSize : 0
  // Known places stand 7 m apart. Someone who settled a little nearer still leaves the next one free.
  const humanRadius = options.humanClearRadius ?? (options.places ? HUMAN_CLEAR_RADIUS - 0.5 : HUMAN_CLEAR_RADIUS)
  const vehicleRadius = options.vehicleClearRadius ?? SPACING
  const slot = options.slot ?? 0

  const humans: MaterializationOccupant[] = []
  const bots: MaterializationOccupant[] = []
  const occ = options.occupants
  for (let i = 0; i < occ.length; i++) {
    const o = occ[i]
    if (!Number.isFinite(o.x) || !Number.isFinite(o.y) || !Number.isFinite(o.z)) continue
    if (o.human) humans.push(o)
    else bots.push(o)
  }

  const centerSurface = probe(pad.x, pad.z)
  if (centerSurface) {
    const centerBaseY = Math.max(pad.y, centerSurface.baseY)
    if (!hasHumanInColumn(humans, pad.x, pad.z, humanRadius, wrapSize)) {
      const col = columnBots(bots, pad.x, pad.z, centerSurface.surfaceY, centerBaseY, STACK_RADIUS, wrapSize)
      if (col.highestY === -Infinity) {
        return { x: pad.x, y: centerBaseY, z: pad.z, heading: pad.heading, stacked: false }
      }
      if (allowStackAboveBots) {
        const stacked = tryStackAboveBots(
          pad.x, pad.z, centerBaseY, pad.heading,
          col.count, col.highestY, humans, humanRadius, wrapSize,
        )
        if (stacked) return stacked
      }
    }
  }

  // Search the known places, or else concentric rings around the pad apron, for a spot clear of humans and bots.
  const around = options.places ?? PAD_CLEAR_RADII.flatMap(radius =>
    ringOffsets(Math.max(8, Math.round((2 * Math.PI * radius) / 6)), slot).map(offset => {
      const angle = pad.heading + offset
      return { x: pad.x - Math.sin(angle) * radius, z: pad.z - Math.cos(angle) * radius }
    }))
  const botStackCandidates: { x: number; z: number; baseY: number; surfaceY: number; count: number; highestY: number }[] = []
  for (const { x: cx, z: cz } of around) {
    const surf = probe(cx, cz)
    if (!surf) continue
    if (hasHumanInColumn(humans, cx, cz, humanRadius, wrapSize)) continue
    const col = columnBots(bots, cx, cz, surf.surfaceY, surf.baseY, vehicleRadius, wrapSize)
    if (col.count === 0) {
      return { x: cx, y: surf.baseY, z: cz, heading: pad.heading, stacked: false }
    }
    if (allowStackAboveBots) {
      botStackCandidates.push({ x: cx, z: cz, baseY: surf.baseY, surfaceY: surf.surfaceY, count: col.count, highestY: col.highestY })
    }
  }

  if (allowStackAboveBots && botStackCandidates.length > 0) {
    botStackCandidates.sort((a, b) => a.count - b.count || a.highestY - b.highestY)
    for (const candidate of botStackCandidates) {
      const stacked = tryStackAboveBots(
        candidate.x, candidate.z, candidate.baseY, pad.heading,
        candidate.count, candidate.highestY, humans, humanRadius, wrapSize,
      )
      if (stacked) return stacked
    }
  }

  return null
}

/**
 * The Sierra entry heading for an arrival at (x, z): facing the lake centre where the basin
 * stands in its seeded frame (#762, the frame the basin pass used), else 0 (facing -Z), which
 * at revision 0 is exactly the old heading. Heading h faces (-sin h, -cos h).
 */
export function sierraEntryHeading(data: HeightSampler['data'], x: number, z: number): number {
  if (!hasGlacialLandform(data) || !seededBasin(data)) return 0
  const { centre } = sierraBasinFrame(data).lake
  const dx = wrapDelta(x, centre.x, data.size), dz = wrapDelta(z, centre.z, data.size)
  return Math.atan2(-dx, -dz)
}

/** Where a world is entered beside its base, when it has one that can be driven away from. */
const baseApproach = ({ data }: HeightSampler) => {
  const approach = alpineAscentActive(data) ? undefined : data.spaceBases?.[0]?.featured
  return approach?.joined ? approach : undefined
}

/** The ground a player first sees round them: the base's landing where they arrive there, else the old pad. */
export const arrivalGroundOf = (sampler: HeightSampler): { readonly x: number; readonly z: number } =>
  baseApproach(sampler) ?? sampler.data.layout.spawns[0] ?? { x: 0, z: 0 }

const standing = new WeakMap<HeightSampler['data'], { x: number; y: number; z: number; yaw: number; parts: readonly Standing[] }>()

/**
 * Everything solid of the base a world is entered beside, in the world. No brush stroke moves that base, but each brings new data: read
 * once for the world as it was made, or every stroke held the picture to read it again (#1557).
 */
export function baseParts({ data }: HeightSampler): readonly Standing[] {
  const { x, y, z, yaw, plan } = data.spaceBases![0], world = data.made ?? data, had = standing.get(world)
  if (had && had.x === x && had.y === y && had.z === z && had.yaw === yaw) return had.parts
  const c = Math.cos(yaw), s = Math.sin(yaw), parts = plan ? standingParts(plan, (u, v) => [x + u * c + v * s, z - u * s + v * c], y) : []
  standing.set(world, { x, y, z, yaw, parts })
  return parts
}

/**
 * Which way an arrival beside a base faces. The owner, 24 December 2026, asked whether it may face the base (#1119):
 * "Face open country". So the base stands to one side or behind, and the view is chosen as on any other pad (#1104).
 * Where no such view exists, or the welcome step is off, it faces the ramp, whose lane the landing keeps clear.
 */
function baseHeading(sampler: HeightSampler, { x, z, heading, terrace }: { x: number; z: number; heading: number; terrace?: object }): number {
  if (!arrivalWelcome.value) return heading
  // A coastal balcony landing was placed and verified specifically to face its sea view (#1251).
  if (terrace) return heading
  const view = arrivalView(sampler, x, z, designedHeading(sampler.data, x, z).heading, baseParts(sampler))
  return view.hemmed ? heading : view.heading
}

type Places = readonly { readonly x: number; readonly z: number }[]
/** By the base's parts, which stand for the world and the place: a stroke that leaves the landing its height and its view leaves these. */
const ordered = new WeakMap<readonly Standing[], { heading: number; y: number; places: Places }>()

/**
 * The clear places round the arrival in a world entered beside its base, the arrival itself first. The first who join
 * get those with as open a view as the arrival, out of the arrival's own: on public Ice the second faced a column
 * (#1119). A pad has open ground all round.
 */
export function arrivalPlacesOf(sampler: HeightSampler): Places | undefined {
  const approach = baseApproach(sampler)
  if (!approach) return undefined
  const heading = baseHeading(sampler, approach), y = sampler.heightAt(approach.x, approach.z), parts = baseParts(sampler), known = ordered.get(parts)
  if (known?.heading === heading && known.y === y) return known.places
  const dx = Math.sin(heading), dz = Math.cos(heading)
  const [first, ...rest] = approach.spots
  const inView = (from: { x: number; z: number }, { x, z }: { x: number; z: number }, spare = 0) => {
    const u = x - from.x, v = z - from.z, ahead = -(u * dx + v * dz)
    return ahead > 0 && Math.abs(u * dz - v * dx) < ahead * VIEW_SPREAD + spare
  }
  // A metre to spare close by: a deck is built up to 0.4 m outside the points that stand for its rim here.
  const cost = rest.map(({ x, z }) => (inTheWay(parts, { x, y, z }, dx, dz, 1) ? 4 : 0)
    + (parts.some(p => inView({ x, z }, p)) ? 2 : 0) + (inView(first, { x, z }, 2) ? 1 : 0))
  const places = [first, ...rest.map((_, i) => i).sort((i, j) => cost[i] - cost[j] || i - j).map(i => rest[i])]
  ordered.set(parts, { heading, y, places })
  return places
}

/** Which of the world's own rules gave a pad its designed bearing. A 'route' pad sits on a built lane. */
export type ArrivalRule = 'route' | 'base' | 'basin' | 'lake' | 'mountain'

/** The designed bearing at (x, z) on a world without a lane: its basin's lake, its primary lake, else its central mountain. */
function designedHeading(data: HeightSampler['data'], x: number, z: number): { heading: number; rule: ArrivalRule } {
  if (usesGlacialBasinPasses(data)) return { heading: sierraEntryHeading(data, x, z), rule: 'basin' }
  const lake = primaryLakeHeading(data, x, z)
  if (lake !== null) return { heading: lake, rule: 'lake' }
  const v = data.layout.volcano
  // Heading 0 faces -Z; rotating by h about +Y faces (-sin h, -cos h).
  return { heading: Math.atan2(-wrapDelta(x, v.x, data.size), -wrapDelta(z, v.z, data.size)), rule: 'mountain' }
}

/**
 * Where the world's designated arrival is and the bearing the world designed for it, before the
 * welcome step (#1104, arrivalView.ts) looks at what stands in the way.
 */
export function designedArrival(sampler: HeightSampler): { x: number; z: number; heading: number; rule: ArrivalRule } {
  if (sampler.data.alpineAscent && alpineAscentActive(sampler.data)) {
    const start = sampleAlpineAscentRoute(sampler.data, 0)
    if (start) return { x: start.x, z: start.z, heading: start.heading, rule: 'route' }
  }
  const approach = baseApproach(sampler)
  if (approach) return { x: approach.x, z: approach.z, heading: approach.heading, rule: 'base' }
  const pad = sampler.data.layout.spawns[0]
  return { x: pad.x, z: pad.z, ...designedHeading(sampler.data, pad.x, pad.z) }
}

/**
 * The arrival pad and the arriving vehicle must agree on both centre and orientation. An ascent
 * keeps its route's bearing; every other arrival faces the open view (#1104, #1119).
 */
export function materializationPointOf(sampler: HeightSampler): SpawnSpot {
  const { x, z, heading: designed, rule } = designedArrival(sampler)
  return {
    x, y: sampler.heightAt(x, z) + SPAWN_CLEARANCE, z,
    // The open view takes a look all round, so only whoever asks which way it faces pays for that. A hint that wanted
    // the place alone cost every brush stroke 22 ms on a phone (#542).
    get heading() {
      return rule === 'route' ? designed : rule === 'base' ? baseHeading(sampler, baseApproach(sampler)!)
        : welcomeHeading(sampler, x, z, designed)
    },
  }
}

/**
 * The heading from (x, z) that faces the world's primary inland lake (#762: a landlocked world
 * arrives looking at its lake), or null when it has none. Heading 0 faces -Z.
 */
function primaryLakeHeading(data: HeightSampler['data'], x: number, z: number): number | null {
  const lake = data.inlandLakes?.find(l => l.primary)
  if (!lake) return null
  const size = data.size
  return Math.atan2(-wrapDelta(x, lake.x, size), -wrapDelta(z, lake.z, size))
}

/**
 * Where vehicle `index` stands when the arrival itself is taken: a crowded arrival, a stuck bot's way back, the hill
 * of a world without a volcano. A world entered at its base has these places there too. They used to stay at the old
 * pad, a kilometre from everyone else (#1119).
 */
export function spawnPointAt(sampler: HeightSampler, index: number): SpawnSpot {
  const i = Number.isFinite(index) ? Math.max(0, Math.floor(index)) : 0
  const places = arrivalPlacesOf(sampler)
  if (places) {
    const { x, z } = places[i % places.length]
    return { x, y: sampler.heightAt(x, z) + SPAWN_CLEARANCE, z, heading: materializationPointOf(sampler).heading }
  }
  const pad = sampler.data.layout.spawns[0]
  const slot = arrivalSlots[i % arrivalSlots.length]
  const x = pad.x + slot.x
  const z = pad.z + slot.z
  // Every slot follows its pad: where the pad keeps its designed bearing each slot keeps its own, as before.
  const centre = designedHeading(sampler.data, pad.x, pad.z).heading
  const welcome = welcomeHeading(sampler, pad.x, pad.z, centre)
  const heading = welcome === centre ? designedHeading(sampler.data, x, z).heading : welcome
  return { x, y: sampler.heightAt(x, z) + SPAWN_CLEARANCE, z, heading }
}
