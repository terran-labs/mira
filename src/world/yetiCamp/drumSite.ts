import type { YetiGathering } from '../creatures/glacialFauna/yetiLife'

/** The back left adult faces the fire. Leave the central driving lane and the
 * walk out past the left seats open. Drum +Z points back to the player. */
export const DRUM = { x: -1.76, z: -2.08, yaw: Math.PI / 4, player: 1, head: 1.24, radius: .63, shaft: .62, felt: .115 }
export const drumFeet = [-1, 1].flatMap(side => [-1, 1].map(end => ({ x: side * .36, z: end * .35 })))

export function drumSite({ hearth, approach: a }: YetiGathering, ground: (x: number, z: number) => number) {
  const x = hearth.x + DRUM.x * a.z + DRUM.z * a.x, z = hearth.z + DRUM.z * a.z - DRUM.x * a.x
  const yaw = Math.atan2(a.x, a.z) + DRUM.yaw
  return { x, y: ground(x, z), z, hx: Math.sin(yaw), hz: Math.cos(yaw) }
}
