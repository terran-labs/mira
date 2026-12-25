/** Vehicle arrival and safe placement around the materialization pad. */
import { wrapDelta, wrapDistance } from '../../../shared/wrap'
import { alpineAscentActive, sampleAlpineAscentRoute } from './alpineValley'
import { SPAWN_FLAT_RADIUS } from './generate'
import { seededBasin, sierraBasinFrame } from './glacialBasinFrame'
import { hasGlacialLandform, usesGlacialBasinPasses } from './worldTraits'
import type { HeightSampler } from './sampler'

const SPACING = 7
// Offset alternate rows by half a vehicle spacing. Use the centre first, then
// fill outward so a small room stays together and every slot clears the bank.
const arrivalSlots: { x: number; z: number }[] = []
const usableRadius = SPAWN_FLAT_RADIUS - 6
const usableRadiusSq = usableRadius * usableRadius
const rowHeight = SPACING * Math.sqrt(3) / 2
for (let row = -Math.floor(usableRadius / rowHeight); row <= Math.floor(usableRadius / rowHeight); row++) {
  for (let col = -Math.ceil(usableRadius / SPACING); col <= Math.ceil(usableRadius / SPACING); col++) {
    const x = (col + Math.abs(row % 2) / 2) * SPACING
    const z = row * rowHeight
    if (x * x + z * z <= usableRadiusSq) arrivalSlots.push({ x, z })
  }
}
arrivalSlots.sort((a, b) => (a.x * a.x + a.z * a.z) - (b.x * b.x + b.z * b.z))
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
  const humanRadius = options.humanClearRadius ?? HUMAN_CLEAR_RADIUS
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

  // Search concentric rings around the pad apron for an unobstructed spot clear of humans and bots.
  const botStackCandidates: { x: number; z: number; baseY: number; surfaceY: number; count: number; highestY: number }[] = []
  for (const radius of PAD_CLEAR_RADII) {
    const steps = Math.max(8, Math.round((2 * Math.PI * radius) / 6))
    for (const offset of ringOffsets(steps, slot)) {
      const angle = pad.heading + offset
      const cx = pad.x - Math.sin(angle) * radius
      const cz = pad.z - Math.cos(angle) * radius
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

/** Where a world is entered in front of its base, when it has one there. */
const baseApproach = ({ data }: HeightSampler) => alpineAscentActive(data) ? undefined : data.spaceBases?.[0]?.featured

/** The arrival pad and the arriving vehicle must agree on both centre and orientation. */
export function materializationPointOf(sampler: HeightSampler): SpawnSpot {
  if (sampler.data.alpineAscent && alpineAscentActive(sampler.data)) {
    const start = sampleAlpineAscentRoute(sampler.data, 0)
    if (start) {
      const { x, z, heading } = start
      return { x, y: sampler.heightAt(x, z) + SPAWN_CLEARANCE, z, heading }
    }
  }
  const approach = baseApproach(sampler)
  if (approach) {
    const { x, z, heading } = approach
    return { x, y: sampler.heightAt(x, z) + SPAWN_CLEARANCE, z, heading }
  }
  const L = sampler.data.layout
  const pad = L.spawns[0]
  const v = L.volcano
  const size = sampler.data.size
  const heading = usesGlacialBasinPasses(sampler.data) ? sierraEntryHeading(sampler.data, pad.x, pad.z)
    : primaryLakeHeading(sampler.data, pad.x, pad.z) ?? Math.atan2(-wrapDelta(pad.x, v.x, size), -wrapDelta(pad.z, v.z, size))
  return { x: pad.x, y: sampler.heightAt(pad.x, pad.z) + SPAWN_CLEARANCE, z: pad.z, heading }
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

const slotNormal = { x: 0, y: 1, z: 0 }
/**
 * The places round a base's approach where a vehicle can stand: the approach itself, then level ground beside
 * and behind it. Never ahead, where the ramp starts.
 */
function approachSlots(sampler: HeightSampler, { x, z, heading }: { x: number; z: number; heading: number }): SpawnSpot[] {
  const cos = Math.cos(heading), sin = Math.sin(heading), floor = sampler.heightAt(x, z)
  const spots: SpawnSpot[] = []
  for (const slot of arrivalSlots) {
    if (slot.z < 0) continue
    const sx = x + slot.x * cos + slot.z * sin, sz = z - slot.x * sin + slot.z * cos, y = sampler.heightAt(sx, sz)
    const centre = slot.x === 0 && slot.z === 0
    if (centre || (Math.abs(y - floor) < 1.5 && sampler.normalAt(sx, sz, slotNormal).y > 0.99)) {
      spots.push({ x: sx, y: y + SPAWN_CLEARANCE, z: sz, heading })
    }
  }
  return spots
}

/**
 * Where vehicle `index` stands when the arrival itself is taken: a crowded arrival, a stuck bot's way back, the hill
 * of a world without a volcano. A world entered at its base has these places there too. They used to stay at the old
 * pad, a kilometre from everyone else (#1119).
 */
export function spawnPointAt(sampler: HeightSampler, index: number): SpawnSpot {
  const i = Number.isFinite(index) ? Math.max(0, Math.floor(index)) : 0
  const approach = baseApproach(sampler)
  if (approach) {
    const spots = approachSlots(sampler, approach)
    return spots[i % spots.length]
  }
  const L = sampler.data.layout
  const pad = L.spawns[0]
  const slot = arrivalSlots[i % arrivalSlots.length]
  const x = pad.x + slot.x
  const z = pad.z + slot.z
  const v = L.volcano
  const size = sampler.data.size
  // Heading 0 faces -Z; rotating by h about +Y faces (-sin h, -cos h).
  const heading = usesGlacialBasinPasses(sampler.data) ? sierraEntryHeading(sampler.data, x, z)
    : primaryLakeHeading(sampler.data, x, z) ?? Math.atan2(-wrapDelta(x, v.x, size), -wrapDelta(z, v.z, size))
  return { x, y: sampler.heightAt(x, z) + SPAWN_CLEARANCE, z, heading }
}
