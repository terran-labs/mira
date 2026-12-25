import { Color, Vector3 } from 'three/webgpu'
import { tile } from './biomeFloraAtlas'

type Point = [Vector3, Color, Color, number?]
type Vertex = (region: number, u: number, t: number, point: Point) => number

/** Keep the pointed heel and tip. Only the rows between them need a
 * cross section. Two samples close to the edges carry the fine gold rim. */
export function dawnBlade(lod: 1 | 2, region: number, sample: (u: number, t: number) => Point,
  vertex: Vertex, faces: number[]) {
  const sword = region === tile.sword
  function put(u: number, t: number) {
    const point = sample(u, t)
    if (u !== .5) {
      const inner = sample(.5, t)
      // Straight chords fall inside the curve. Fill the shoulders without
      // moving the heel, the centre line or the tip.
      point[0].lerp(inner[0], -.06)
      if (lod === 2) {
        // A distant edge covers the whole outer strip. Carry a third
        // of the sword's orange into it without moving the vein.
        const body = sword ? .65 : .77
        point[1].lerp(inner[1], body)
        point[2].lerp(inner[2], body)
      }
    }
    return vertex(region, u, t, point)
  }
  const heel = put(.5, 0), tip = put(.5, 1)
  if (lod === 2) {
    const a = put(0, .33), b = put(1, .33), c = put(0, .76), d = put(1, .76)
    if (sword) {
      const ridge = put(.5, .54)
      faces.push(heel, b, ridge, heel, ridge, a, a, ridge, c, ridge, b, d, c, ridge, tip, ridge, d, tip)
    } else faces.push(heel, b, a, a, b, d, a, d, c, c, d, tip)
    return
  }
  const rows = sword ? 5 : 4
  const margin = sword ? .125 : 1 / 6
  for (let j = 1; j <= rows; j++) {
    const t = j / (rows + 1)
    const first = put(0, t)
    put(margin, t)
    put(.5, t)
    put(1 - margin, t)
    put(1, t)
    for (let i = first; i < first + 4; i++) {
      if (j === 1) faces.push(heel, i + 1, i)
      else faces.push(i - 5, i - 4, i + 1, i - 5, i + 1, i)
      if (j === rows) faces.push(i, i + 1, tip)
    }
  }
}

/** The filament starts inside the flower. Its visible half runs out to
 * the same pollen grain at every distance. */
export function dawnStamen(lod: 1 | 2, angle: number, style: (t: number) => Vector3,
  vertex: Vertex, faces: number[]) {
  const width = new Vector3(-Math.sin(angle), 0, Math.cos(angle))
  const thread = (side: number, t: number) => vertex(tile.rind, .5 + .5 * side, t, [
    style(t).addScaledVector(width, .013 * side),
    new Color(0xff9c18).lerp(new Color(0xffec94), t).multiplyScalar(.82), new Color(0xff8604).multiplyScalar(.13),
  ])
  const a = thread(-1, .34), b = thread(1, .34), tip = thread(0, 1)
  if (lod === 1) {
    const c = thread(-1, .75), d = thread(1, .75)
    faces.push(a, b, d, a, d, c, c, d, tip)
  } else faces.push(a, b, tip)
  const grain = (u: number, t: number) => {
    const r = t === 1 ? 0 : .044, theta = u * 2 * Math.PI
    return vertex(tile.silk, u, t, [
      style(1).add(new Vector3(r * Math.cos(theta), .105 * (t - .5), r * Math.sin(theta))),
      new Color(0x872337).lerp(new Color(0xffda42), t), new Color(0xffce56).multiplyScalar(.67 + .75 * t), 1,
    ])
  }
  const i = grain(0, .14), j = grain(1 / 3, .14), k = grain(2 / 3, .14), end = grain(.5, 1)
  faces.push(i, end, j, j, end, k, k, end, i)
  if (lod === 1) faces.push(i, j, k)
}
