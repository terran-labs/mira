/**
 * Spawn positions on the pads around the island.
 *
 * Players are dealt round the pads in turn, so the first eight each get their own pad and
 * start spread around the coast, all facing the volcano at the centre. Later players share
 * pads on a small Vogel (golden angle) spiral, which spreads any number without a table.
 */
import { SPAWN_FLAT_RADIUS } from './generate'
import type { HeightSampler } from './sampler'

const GOLDEN_ANGLE = 2.399963229728653
const SPACING = 7
/** Spawn this far above the ground so wheels settle instead of starting interpenetrated. */
export const SPAWN_CLEARANCE = 2
/** Vertical offset per stacked vehicle when spawning onto the designated materialization pad. */
export const STACK_STEP_Y = 3.2
/** Horizontal radius around the materialization pad centre checked for existing stack occupants. */
export const STACK_RADIUS = 6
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

/**
 * The planet's single designated materialization point at the primary landing pad (Pad 0,
 * at the foot of the volcano road). New players and default-spawning bots enter here.
 */
export function materializationPointOf(sampler: HeightSampler): SpawnSpot {
  const L = sampler.data.layout
  const pad = L.spawns[0]
  const v = L.volcano
  const heading = Math.atan2(-(v.x - pad.x), -(v.z - pad.z))
  return { x: pad.x, y: sampler.heightAt(pad.x, pad.z) + SPAWN_CLEARANCE, z: pad.z, heading }
}

export function spawnPointAt(sampler: HeightSampler, index: number): SpawnSpot {
  const i = Math.max(0, Math.floor(index))
  const L = sampler.data.layout
  const pad = L.spawns[i % L.spawns.length]
  // Position within the pad: the first player at its centre, later ones spiralling out.
  const k = Math.floor(i / L.spawns.length)
  const r = Math.min(SPAWN_FLAT_RADIUS - 6, SPACING * Math.sqrt(k))
  const a = k * GOLDEN_ANGLE
  const x = pad.x + Math.cos(a) * r
  const z = pad.z + Math.sin(a) * r
  const v = L.volcano
  // Heading 0 faces -Z; rotating by h about +Y faces (-sin h, -cos h).
  const heading = Math.atan2(-(v.x - x), -(v.z - z))
  return { x, y: sampler.heightAt(x, z) + SPAWN_CLEARANCE, z, heading }
}
