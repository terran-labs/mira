type Point = [number, number, number]
interface RailEnd {
  x: number
  along: number
  height: number
  depth: number
  halfHeight: number
}

/** A folded rail between two stations in the truck drawing frame. The inner
 * return goes into the body. The ridge and lower fold catch different light. */
export function foldedRail(side: number, a: RailEnd, b: RailEnd, taper = .4): Point[][] {
  return [0, .09, .91, 1].map((t, i) => {
    const mix = (u: number, v: number) => u + (v - u) * t
    const x = mix(a.x, b.x), y = mix(a.along, b.along), z = mix(a.height, b.height)
    const scale = i === 0 || i === 3 ? taper : 1
    const d = mix(a.depth, b.depth) * scale, h = mix(a.halfHeight, b.halfHeight) * scale
    return [[-.025, h], [.65 * d, h], [d, .36 * h], [.87 * d, -.62 * h],
      [.48 * d, -h], [-.025, -h]].map(([dx, dz]): Point => [side * (x + dx), y, z + dz])
  })
}
