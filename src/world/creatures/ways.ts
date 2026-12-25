/**
 * The ground a family walks and rests on, for a player who builds there (#542).
 *
 * Every plan is laid clear of the player's pieces, but a piece set down on open snow or grass is in nobody's way
 * and the world is not made again for it, so a family went on walking its old round through the new walls. Build mode
 * asks here whether somebody walks where a piece goes (madeGround.ts `makesRoom`).
 */
import { pieceGap, type KeepOut } from '../terrain/scatter'
import type { CreaturePlan } from './plan'

/** A place on somebody's way, and the room they take up there, metres. */
export interface Way { x: number; z: number; radius: number }

/** Every step of a plan's rounds, a metre or less apart, and where those stand who have none. */
export function* waysOf(...plans: readonly (CreaturePlan | undefined)[]): Generator<Way> {
  for (const plan of plans) for (const { members } of plan?.groups ?? []) for (const { spec, legs, x, z } of members) {
    const radius = spec.species.radius * spec.scale
    if (!legs.length) yield { x, z, radius }
    for (const { path } of legs) for (let i = 0, step = Math.max(1, Math.floor(1 / path.ds)); i < path.n; i += step) yield { x: path.x[i], z: path.z[i], radius }
  }
}

/** Whether a piece reaches into any of it. */
export function crossesWay(piece: KeepOut, ways: Iterable<Way>, size: number): boolean {
  for (const { x, z, radius } of ways) if (pieceGap(piece, x, z, size) < piece.r + radius) return true
  return false
}
