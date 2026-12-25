import { Color, Vector3 } from 'three/webgpu'
import { tile } from './biomeFloraAtlas'
import type { Tier } from './desertSpecies'

type Path = (t: number) => Vector3
type Point = [Vector3, Color, Color, number?]
type Vertex = (region: number, u: number, t: number, point: Point) => number

// Use the same fan sample for every detail level, including its vein mask.
// The middle keeps the fold through the arch but needs no centre at either end.
// At distance the two shoulders share an edge from which both halves fall away.
export function sunvaultFan(lod: 1 | 2, sample: (u: number, t: number) => Point, vertex: Vertex, faces: number[]) {
  const put = (u: number, t: number) => vertex(tile.fan, u, t, sample(u, t))
  if (lod === 2) {
    const base = put(.5, 0), left = put(0, .62), right = put(1, .62), tip = put(.5, 1)
    faces.push(base, right, left, left, right, tip)
    return
  }
  const a = put(0, 0), b = put(1, 0)
  const c = put(0, .34), d = put(.5, .34), e = put(1, .34)
  const f = put(0, .67), g = put(.5, .67), h = put(1, .67)
  const i = put(0, 1), j = put(1, 1)
  faces.push(a, b, d, a, d, c, b, e, d,
    c, d, g, c, g, f, d, e, h, d, h, g,
    f, g, i, g, j, i, g, h, j)
}

type Limb = (path: Path, radius: (t: number) => number, w: number, h: number,
  from: Color, to: Color | number, ribs: number, glow: number, part: number) => void

const limbs = {
  root: { near: [7, 7], middle: [4, 3], ribs: 3 },
  bough: { near: [10, 10], middle: [6, 5], ribs: 4 },
  fork: { near: [6, 4], middle: [4, 2], ribs: 0 },
}
// The root turns sharply just before entering the sand. The bough rises,
// levels out and rises again. Keep the bends even in the last few triangles.
const stations = { root: [0, .64, 1], fork: [0, 1], cord: [0, 1] }
// A strip loses width when it turns away. The fork also tapers to a point.
const breadth = { root: 1, fork: 2, cord: 1 }
const slope = { root: .77, fork: .85, cord: .15 }

// Sample the same axes as the near mesh. Keep the roots wide at the bend
// and taper each fork to a single point.
export function sunvaultWood(lod: Tier, limb: Limb, ease: (parent: Path, w: number, h: number) => void,
  vertex: Vertex, faces: number[], bark: number) {
  // Three triangles on either side of a shared ridge. Staggering the
  // stations keeps the high shoulder and the low elbow on the same bough.
  function bough(path: Path, radius: (t: number) => number, from: Color, to: Color | number) {
    const axis = path(1).sub(path(0)).normalize()
    const side = new Vector3(-axis.z, 0, axis.x).normalize()
    const up = side.clone().cross(axis)
    function point(t: number, s: number, height = 1) {
      const r = radius(t)
      const p = path(t).addScaledVector(up, r * height).addScaledVector(side, .75 * r * s)
      const tone = from.clone().lerp(new Color(to), t).multiplyScalar(.82)
      return vertex(tile.rind, .5 + .5 * s, t, [p, tone, new Color(0), bark])
    }
    const base = point(0, 0), crest = point(.22, 0), end = point(1, 0)
    const left = point(.2, -1, -.65), right = point(.2, 1, -.65)
    const a = point(.74, -1, -.8), b = point(.74, 1, -.8)
    faces.push(base, crest, left, left, crest, a, a, crest, end,
      base, right, crest, right, b, crest, b, end, crest)
  }
  function strip(path: Path, radius: (t: number) => number, kind: keyof typeof stations,
    from: Color, to: Color | number, part: number) {
    const axis = path(1).sub(path(0)).normalize()
    const side = new Vector3(-axis.z, 0, axis.x).normalize()
    // Follow the vertical profile of the bend, with some breadth from above.
    side.lerp(axis.clone().cross(side), slope[kind]).normalize()
    let prev = 0
    const rows = stations[kind]
    for (const t of rows) {
      const center = path(t), r = radius(t) * breadth[kind]
      const tone = from.clone().lerp(new Color(to), t)
      const point = (u: number) => {
        const offset = 2 * u - 1
        // A two-sided strip flips its normal when seen from behind. Keep
        // the light edge above the shaded edge from either side of the tree.
        const height = side.y * offset
        const shade = kind === 'cord' ? .82 : 1.04 + .84 * height
        return vertex(tile.rind, u, t, [center.clone().addScaledVector(side, r * offset),
          tone.clone().multiplyScalar(shade), new Color(0), part])
      }
      if (rows.length === 2 && t === 1) {
        faces.push(prev, prev + 1, point(.5))
        break
      }
      const row = point(0)
      point(1)
      if (t) faces.push(prev, prev + 1, row + 1, prev, row + 1, row)
      prev = row
    }
  }
  function branch(parent: Path, path: Path, radius: (t: number) => number,
    from: Color, to: Color | number, kind: keyof typeof limbs) {
    if (lod === 2) {
      if (kind === 'bough') return bough(path, radius, from, to)
      return strip(path, radius, kind, from, to, bark)
    }
    const { near, middle, ribs } = limbs[kind]
    const [w, h] = lod === 0 ? near : middle
    limb(path, radius, w, h, from, to, ribs, 0, bark)
    ease(parent, w, h)
  }
  function pendant(path: Path, angle: number) {
    strip(path, () => .055, 'cord', new Color(0x993222), 0xe78229, 0)
    // The two halves of the fruit meet on a ridge so it still catches
    // some light when seen edge on. Its top touches the cord.
    const fruit = path(1)
    const corner = (s: number, y: number) => {
      const r = .1 * s * s, w = .215 * s, t = .5 + .5 * y
      const p = new Vector3(r * Math.cos(angle) - w * Math.sin(angle), .37 * y,
        r * Math.sin(angle) + w * Math.cos(angle)).add(fruit)
      return vertex(tile.silk, .5 + .5 * s, t, [p, new Color(0x872337).lerp(new Color(0xffae20), t),
        new Color(0xff8514).multiplyScalar(.67 + .75 * t), 1])
    }
    const base = corner(0, -1), right = corner(1, 0), left = corner(-1, 0), top = corner(0, 1)
    faces.push(base, right, top, base, top, left)
  }
  return { branch, pendant }
}
