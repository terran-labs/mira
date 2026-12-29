/**
 * The scatter brushes of build mode's Land tab (#542): paint the world's own trees and ground
 * flora, or clear them. The stamps and what they do are in scatter.ts; this is the Build card's side.
 *
 * Which brushes a world offers comes from what it grows (the owner rejected effects for things a
 * world does not have): trees only where the world grows trees, flora only where it has ground
 * cover, and nothing on the moon or Mars.
 */
import { defineParam } from '../../shared/params'
import { wrapCoord } from '../../shared/wrap'
import { MAX_PARKED, SCATTER, VEHICLE_REACH, type ScatterKind, type ScatterStamp } from '../world/terrain/scatter'

/** How thickly a scatter brush plants, 0..1 (each stamp's density). Same default on every channel. */
export const scatterDensity = defineParam({ id: 'build.scatterDensity', label: 'Scatter brush density', group: 'World', scope: 'client', default: 0.6, min: 0.05, max: 1, step: 0.05 })

export interface ScatterBrush { readonly scatter: ScatterKind; readonly name: string; readonly blurb: string; readonly icon: string; /** Not a path brush (pathBrushes.ts). */ readonly path?: undefined }

export const SCATTER_BRUSHES: readonly ScatterBrush[] = [
  { scatter: SCATTER.trees, name: 'Plant trees', blurb: 'Grow this world\'s own trees under the brush. They keep off roads, pads, bases and water.', icon: 'M12 2l-6 9h4l-5 7h6v4h2v-4h6l-5-7h4z' },
  { scatter: SCATTER.flora, name: 'Scatter flowers', blurb: 'Thicken this world\'s own flowers and grasses under the brush.', icon: 'M12 8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM12 8v13M8 12c2 0 4 1.5 4 4M16 14c-2 0-4 1-4 3M5 21h14' },
  { scatter: SCATTER.clear, name: 'Clear plants', blurb: 'Take trees, flowers and grass away under the brush.', icon: 'M4 20h16M7 16l10-10M9 6l9 9M6 13l5 5' },
]

/** The brushes this world offers, in the order of SCATTER_BRUSHES. */
export function scatterBrushesFor(kinds: readonly ScatterKind[] | undefined): ScatterBrush[] {
  if (!kinds) return []
  return SCATTER_BRUSHES.filter(b => kinds.includes(b.scatter))
}

/** A random stroke seed: the stroke's plants then stay the same on every reload. */
export function strokeSeed(): number { return Math.floor(Math.random() * 2147483646) + 1 }

/**
 * One stamp of a scatter stroke at (x, z). A stamp of trees also keeps where the `vehicles` it
 * passes over stand now, so no trunk is ever planted on one (ScatterStamp.v). `size`: the
 * wrapping world's side, m, or 0 for none.
 */
export function scatterStamp(kind: ScatterKind, x: number, z: number, r: number, seed: number, vehicles: readonly { x: number; z: number }[] = [], size = 0): ScatterStamp {
  const stamp = { k: kind, x, z, r, d: kind === SCATTER.clear ? 1 : scatterDensity.value, s: seed }
  if (kind !== SCATTER.trees) return stamp
  const wrap = (d: number) => size > 0 ? wrapCoord(d, size) : d
  // Past the reach itself, room for the widest trunk and the gap trees keep.
  const v = vehicles.map(at => ({ at, d: Math.hypot(wrap(at.x - x), wrap(at.z - z)) }))
    .filter(e => e.d < r + VEHICLE_REACH * 2).sort((a, b) => a.d - b.d).slice(0, MAX_PARKED).flatMap(e => [e.at.x, e.at.z])
  return v.length ? { ...stamp, v } : stamp
}
