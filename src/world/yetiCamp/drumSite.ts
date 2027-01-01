import type { YetiGathering } from '../creatures/glacialFauna/yetiLife'

/** The back left adult faces along the arc beside the harp. Keep the drum
 * in the player's grip frame so the same strokes land after moving the seat. */
const seatX = -4.73, seatZ = -2.62, yaw = -.137
export const DRUM = {
  seatX, seatZ, yaw,
  x: seatX + 1.747 * Math.sin(yaw) + .12 * Math.cos(yaw),
  z: seatZ + 1.747 * Math.cos(yaw) - .12 * Math.sin(yaw),
  player: 1,
  head: .94,
  headRadius: .60,
  radius: .63,
  shaft: .62,
  felt: .115,
}
export const drumFeet = [-1, 1].flatMap(side => [-1, 1].map(end => ({ x: side * .36, z: end * .35 })))

export function drumSite({ hearth, approach: a }: YetiGathering, ground: (x: number, z: number) => number) {
  const x = hearth.x + DRUM.x * a.z + DRUM.z * a.x, z = hearth.z + DRUM.z * a.z - DRUM.x * a.x
  const yaw = Math.atan2(a.x, a.z) + DRUM.yaw
  return { x, y: ground(x, z), z, hx: Math.sin(yaw), hz: Math.cos(yaw) }
}
