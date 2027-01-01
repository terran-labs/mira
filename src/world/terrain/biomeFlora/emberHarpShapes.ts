import type { Color, Vector3 } from 'three/webgpu'
import { tile } from './biomeFloraAtlas'
import { dawnBlade } from './dawnwheelShapes'

type Point = [Vector3, Color, Color, number?]
type Sample = (u: number, t: number) => Point
type Vertex = (region: number, u: number, t: number, point: Point) => number

// The two whorls have the same bearings at every distance. The pollen
// cone covers the base of the inner petals, leaving only their tips.
export function harpPetal(lod: 1 | 2, inner: boolean, sample: Sample, vertex: Vertex, faces: number[]) {
  if (lod === 1 && !inner) return dawnBlade(2, tile.silk, sample, vertex, faces)
  const covered = lod === 2 && inner
  const t = covered ? .37 : .55
  const centre = sample(.5, t)
  function edge(u: number) {
    const point = sample(u, t)
    point[1].lerp(centre[1], .7)
    point[2].lerp(centre[2], .7)
    return vertex(tile.silk, u, t, point)
  }
  const a = edge(0), b = edge(1)
  if (!covered) faces.push(vertex(tile.silk, .5, 0, sample(.5, 0)), b, a)
  faces.push(a, b, vertex(tile.silk, .5, 1, sample(.5, 1)))
}

export function harpPollen(lod: 1 | 2, sample: Sample, vertex: Vertex, faces: number[]) {
  // A second ring keeps the bright bud round. At distance the broad
  // base of a short cone sits just inside the petal tips.
  const sides = lod === 1 ? 5 : 3
  const axis = (t: number) => vertex(tile.silk, .5, t, sample(.5, t))
  const ring = (t: number) => {
    const centre = sample(.5, t)[0].lerp(sample(0, t)[0], .5)
    return Array.from({ length: sides }, (_, i) => {
      const u = i / sides, point = sample(u, t)
      point[0].lerp(centre, lod === 1 ? -.08 : -.23)
      return vertex(tile.silk, u, t, point)
    })
  }
  const top = ring(lod === 1 ? .73 : .4)
  const tip = axis(lod === 1 ? 1 : .92)
  const bottom = lod === 1 ? ring(.36) : undefined
  const base = bottom ? axis(0) : -1
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides
    faces.push(top[i], top[j], tip)
    if (bottom) {
      faces.push(bottom[i], base, bottom[j], bottom[i], bottom[j], top[j], bottom[i], top[j], top[i])
    }
  }
  if (!bottom) faces.push(top[0], top[2], top[1])
}
