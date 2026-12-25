import * as T from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { Mesh, helix, tube } from '../buggygen/parts/kit'

/** Both parts run from the arm seat at y=0 to the tower at y=1. One instance
 * transform compresses the coil and piston together as the hub rises. */
export function coilover(rod: number, radius: number, seat: number, turns: number) {
  const steel = new Mesh(), wire = new Mesh()
  const length = .55, gauge = radius * .19
  const sleeve = (start: number, end: number, a: number, b = a) =>
    tube(steel, [0, 0, start * length], [0, 0, end * length], a, b, 8)
  sleeve(0, 1, rod * .66)
  sleeve(.035, seat - .01, rod)
  sleeve(seat - .046, seat, rod * .94, radius)
  sleeve(.956, .998, radius, radius * .82)
  helix(wire, turns, 8, radius - gauge * .6, gauge, seat * length, .956 * length)
  return damperGeometry(steel.geometry(), wire.geometry()).rotateX(-Math.PI / 2).scale(1, 1 / length, 1)
}

/** The damper and spring share a draw and retain separate metallic and accent finishes. */
export function damperGeometry(steel: T.BufferGeometry, spring: T.BufferGeometry) {
  const parts = [steel, spring]
  for (const [slot, part] of parts.entries()) {
    part.deleteAttribute('uv')
    part.setAttribute('surfaceId', new T.BufferAttribute(new Float32Array(part.attributes.position.count).fill(slot), 1))
  }
  const geometry = mergeGeometries(parts)!
  for (const part of parts) part.dispose()
  return geometry
}
