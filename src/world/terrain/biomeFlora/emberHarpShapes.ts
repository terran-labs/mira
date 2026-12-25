import type { Color, Vector3 } from 'three/webgpu'
import { tile } from './biomeFloraAtlas'
import { dawnBlade } from './dawnwheelShapes'

type Point = [Vector3, Color, Color, number?]
type Sample = (u: number, t: number) => Point
type Vertex = (region: number, u: number, t: number, point: Point) => number

// The two whorls have the same bearings at every distance. The pollen
// cone covers the base of the inner petals, leaving only their tips.
export function harpPetal(lod: 1 | 2, inner: boolean, sample: Sample, vertex: Vertex, faces: number[]) {
  if (lod === 1) return dawnBlade(2, tile.silk, sample, vertex, faces)
  const t = inner ? .37 : .55
  const centre = sample(.5, t)
  function edge(u: number) {
    const point = sample(u, t)
    point[1].lerp(centre[1], .7)
    point[2].lerp(centre[2], .7)
    return vertex(tile.silk, u, t, point)
  }
  const a = edge(0), b = edge(1)
  if (!inner) faces.push(vertex(tile.silk, .5, 0, sample(.5, 0)), b, a)
  faces.push(a, b, vertex(tile.silk, .5, 1, sample(.5, 1)))
}

export function harpPollen(lod: 1 | 2, sample: Sample, vertex: Vertex, faces: number[]) {
  const put = (u: number, t: number) => vertex(tile.silk, u, t, sample(u, t))
  const t = lod === 1 ? .5 : .36
  const a = put(0, t), b = put(1 / 3, t), c = put(2 / 3, t), tip = put(.5, 1)
  faces.push(a, b, tip, b, c, tip, c, a, tip)
  if (lod === 1) {
    const base = put(.5, 0)
    faces.push(a, base, b, b, base, c, c, base, a)
  } else faces.push(a, c, b)
}
