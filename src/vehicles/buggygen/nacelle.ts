/** Right lens in body space. The cage, fallback lens and physical optics use this same seat.
 * With a horizontal face normal, the tangent across the lens is (-face.z, 0, face.x). */
export const NACELLE = {
  x: .6, y: .36, z: -1.74,
  face: [.6, 0, -.8] as const,
  rx: .096, ry: .076, depth: .075,
}
