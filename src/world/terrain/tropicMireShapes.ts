/**
 * Near flowers and wet ground plants. Use the original builder's stem tips,
 * petal axes, track feet and colours. This runs once per shape, before
 * matchFarShape and instancing, so the planting sequence stays untouched.
 */
import { Color, Float32BufferAttribute, Vector3, Vector4, type BufferGeometry } from 'three/webgpu'
import type { PlantShape } from './flora'

interface Vertex {
  p: Vector3
  c: Color
  foot: number
  // Sway, share of the plant tint, glow and share of the plant over the soil.
  s: Vector4
}
type Face = (a: Vertex, b: Vertex, c: Vertex) => void
type Sculpt = (vertices: Vertex[], i: number, face: Face) => number

/** Keep untouched triangles verbatim. A replacement consumes whole source
 * triangles, returning the number of source vertices it used. */
function sculpt(g: BufferGeometry, shape: Sculpt): BufferGeometry {
  const p = g.getAttribute('position'), c = g.getAttribute('color'), s = g.getAttribute('aShape')
  const vertices: Vertex[] = []
  for (let i = 0; i < p.count; ++i) {
    vertices.push({
      p: new Vector3(p.getX(i), p.getY(i), p.getZ(i)),
      c: new Color(c.getX(i), c.getY(i), c.getZ(i)),
      foot: c.itemSize === 4 ? c.getW(i) : 0,
      s: new Vector4(s.getX(i), s.getY(i), s.getZ(i), s.getW(i)),
    })
  }
  const pos: number[] = [], col: number[] = [], attrib: number[] = []
  function emit(v: Vertex): void {
    pos.push(v.p.x, v.p.y, v.p.z)
    col.push(v.c.r, v.c.g, v.c.b)
    if (c.itemSize === 4) col.push(v.foot)
    attrib.push(v.s.x, v.s.y, v.s.z, v.s.w)
  }
  const face: Face = (a, b, c) => { emit(a); emit(b); emit(c) }
  for (let i = 0; i < vertices.length;) {
    const n = shape(vertices, i, face)
    if (!n) face(vertices[i], vertices[i + 1], vertices[i + 2])
    i += n || 3
  }
  g.setAttribute('position', new Float32BufferAttribute(pos, 3))
  g.setAttribute('color', new Float32BufferAttribute(col, c.itemSize))
  g.setAttribute('aShape', new Float32BufferAttribute(attrib, 4))
  return g
}

function between(a: Vertex, b: Vertex, t: number): Vertex {
  return { p: a.p.clone().lerp(b.p, t), c: a.c.clone().lerp(b.c, t), s: a.s.clone().lerp(b.s, t), foot: a.foot }
}

const TAU = 2 * Math.PI

function ring(v: Vertex, i: number, count: number, r: number): Vertex {
  const a = TAU * (i % count) / count
  return { ...v, p: new Vector3(v.p.x + r * Math.cos(a), v.p.y, v.p.z + r * Math.sin(a)) }
}

/** Stitch two rings without multiplying their segment counts. */
function skirt(a: Vertex[], b: Vertex[], face: Face): void {
  const m = a.length, n = b.length
  let i = 0, j = 0
  while (i < m || j < n) {
    const u = a[i % m], v = b[j % n]
    if ((i + 1) * n <= (j + 1) * m) {
      i++
      face(u, v, a[i % m])
    } else {
      j++
      face(u, v, b[j % n])
    }
  }
}

/** Replace the two crossed leaves of a closed bud with a pointed oval.
 * Its shade is the throat of the open flower, tinted by this plant. */
function bud(v: Vertex[], i: number, throat: Vertex, face: Face, wide: boolean): void {
  const base = between(v[i], v[i + 1], .5), tip = v[i + 2]
  // The hibiscus has the longer side stem. Incline the closed bud back
  // towards the plant's axis, keeping both sepals seated on that stem.
  if (wide) tip.p.set(tip.p.x * .85, tip.p.y, tip.p.z * .85)
  const shade = (u: Vertex): Vertex => ({ ...u, c: throat.c, s: u.s.clone().setY(1) })
  // The two sepals wrap in different planes and close at the same point.
  // Their edges follow the original bud's footprint.
  for (let j = 0; j < 2; j++) {
    const axis = v[i + 3 * j].p.clone().sub(base.p)
    const roll = new Vector3(-axis.z, 0, axis.x)
    const edge = (height: number, width: number, turn: number) => {
      const u = shade(between(base, tip, height))
      u.p.addScaledVector(axis, width).addScaledVector(roll, turn)
      return u
    }
    const l = edge(.11, -.71, .09), r = edge(.11, .68, -.13)
    const a = edge(.35, -.99, .06), b = edge(.35, 1, .02)
    const m = edge(.55, -.92, -.08)
    const c = edge(.74, -.61, -.12), d = edge(.69, .71, .18)
    face(shade(base), l, r)
    face(l, a, r)
    face(a, b, r)
    face(a, m, b)
    face(m, d, b)
    face(m, c, d)
    face(c, shade(tip), d)
  }
}

// Coordinates along the petal, across it and up the cup, in shares of
// the original petal's reach and rise. One edge curls above its neighbour.
const curl = [
  [.36, -.16, .29], [.67, -.255, .54], [.91, -.18, .87], [1, 0, 1],
  [.92, .21, .94], [.72, .34, .79], [.48, .31, .57], [.26, .16, .29],
]
const cup = [
  [.26, -.154, .23], [.50, -.308, .41], [.70, -.397, .57], [.85, -.356, .79], [.96, -.211, .88],
  [1, 0, 1], [.95, .194, .89], [.86, .356, .85], [.68, .397, .64], [.44, .275, .34],
]

function blossom(shape: PlantShape, wide: boolean): PlantShape {
  let throat: Vertex | undefined
  sculpt(shape.geometry, (v, i, face) => {
    const root = v[i], tip = v[i + 2]
    if (!root.s.y) return 0 // stem, centre or leaf
    if (root.s.y < 1) {
      if (!throat) return 0
      bud(v, i, throat, face, wide)
      return 6
    }
    throat = root
    const dx = tip.p.x - root.p.x, dz = tip.p.z - root.p.z
    // flowerTuft tips each open head away from the stem by this gradient.
    const reach = Math.hypot(root.p.x, root.p.z)
    const tilt = reach ? -.35 / reach : 0
    const slope = (x: number, z: number) => tilt * (x * root.p.x + z * root.p.z)
    const rise = tip.p.y - root.p.y - slope(dx, dz)
    const yMax = Math.max(root.p.y, v[i + 1].p.y, tip.p.y, v[i + 5].p.y)
    function petal(u: number, w: number, h: number): Vertex {
      if (u === 1) return tip
      const x = dx * u - dz * w, z = dz * u + dx * w
      const y = Math.min(yMax, root.p.y + slope(x, z) + h * rise)
      const c = root.c.clone().lerp(tip.c, Math.min(1, u * 1.85))
      return { ...root, p: new Vector3(root.p.x + x, y, root.p.z + z), c }
    }
    const edge = (wide ? cup : curl).map(([u, w, h]) => petal(u, w, h))
    if (wide) {
      const well = petal(.54, 0, .32)
      well.c = root.c.clone().lerp(tip.c, .52)
      edge.push(root)
      for (let j = 0; j < edge.length; j++) face(well, edge[j], edge[(j + 1) % edge.length])
    } else {
      // Omit one crease under the yellow centre on the two smaller heads.
      if (root.s.x < 1) edge.pop()
      for (let j = 1; j < edge.length; j++) face(root, edge[j - 1], edge[j])
    }
    return 6
  })
  return shape
}

export const frangipani = (shape: PlantShape): PlantShape => blossom(shape, false)
export const hibiscus = (shape: PlantShape): PlantShape => blossom(shape, true)

/** Each pair of crossed diamonds supplies the four tips of one floret. */
export function ixora(shape: PlantShape): PlantShape {
  sculpt(shape.geometry, (v, i, face) => {
    if (!v[i].s.y) return 0
    const throat = v[i + 1]
    const base = between(v[i], v[i + 2], .5)
    base.c = throat.c
    base.p.y = throat.p.y - .002
    for (const off of [0, 2, 6, 8]) {
      const tip = v[i + off]
      const x = tip.p.x - base.p.x, z = tip.p.z - base.p.z
      const lift = throat.p.y - tip.p.y
      const edge = (u: number, w: number, h: number): Vertex => ({
        ...tip,
        p: new Vector3(base.p.x + u * x - w * z, tip.p.y + lift * h, base.p.z + u * z + w * x),
      })
      // Leave air between lobes. The raised edge turns with the axis.
      const a = edge(.62, -.34, 1), b = edge(.93, -.21, .52), c = edge(.72, .32, .22)
      face(base, a, b)
      face(base, b, tip)
      face(base, tip, c)
    }
    return 12
  })
  return shape
}

export function shoreBell(shape: PlantShape): PlantShape {
  sculpt(shape.geometry, (v, i, face) => {
    const top = v[i]
    if (!top.s.y) return 0
    // The five wall and lip pairs alternate. Keep each of their outer tips.
    const mouth = v[i + 1]
    const centre = new Vector3()
    for (let j = 0; j < 5; ++j) centre.add(v[i + 6 * j + 1].p)
    centre.multiplyScalar(.2)
    const r = centre.distanceTo(mouth.p)
    const shoulder = between(top, mouth, .45)
    shoulder.p.lerpVectors(top.p, centre, .34)
    const neck = Array.from({ length: 6 }, (_, j) => ring(shoulder, j, 6, .68 * r))
    const lip: Vertex[] = []
    for (let j = 0; j < 5; ++j) {
      const tip = v[i + 6 * j + 4]
      const scallop = (k: number, width: number, lift: number) => {
        const u = ring({ ...mouth, p: centre }, j * 4 + k, 20, width * r)
        u.p.y += lift * r
        return u
      }
      lip.push(scallop(0, 1.27, 0), scallop(1, 1.49, .24), tip, scallop(3, 1.49, .24))
    }
    for (let j = 0; j < neck.length; ++j) face(top, neck[j], neck[(j + 1) % neck.length])
    skirt(neck, lip, face)
    return 30
  })
  return shape
}

/** An unlit rolled edge fills the shoulders between the five old corners.
 * The luminous disc has exactly the old plan area, n r² sin(2π/n) / 2. */
const lightRadius = Math.sqrt(5 * Math.sin(TAU / 5) / (7 * Math.sin(TAU / 7)))

export function mireCaps(g: BufferGeometry): BufferGeometry {
  return sculpt(g, (v, i, face) => {
    const top = v[i], edge = v[i + 1]
    if (!(top.s.z > 0)) return 0
    const centre = { ...edge, p: top.p.clone().setY(edge.p.y) }
    const r = edge.p.distanceTo(centre.p)
    // Carry the hem down 1.5 mm for the grazing view across the mud.
    // The highest point, radius and stalk are unchanged.
    centre.p.y -= .0015
    const ringTop = Array.from({ length: 7 }, (_, k) => ring(centre, k, 7, r * lightRadius))
    const rim = Array.from({ length: 10 }, (_, k) => ring(centre, k, 10, r))
    for (let j = 0; j < 7; j++) face(top, ringTop[j], ringTop[(j + 1) % 7])
    const shade = (u: Vertex) => ({ ...u, s: u.s.clone().setZ(0) })
    skirt(ringTop.map(shade), rim.map(shade), face)
    return 15
  })
}

/** Only the outer fan needs a second bend. Inner blades keep their three faces. */
export function mireSedge(shape: PlantShape): PlantShape {
  const p = shape.geometry.getAttribute('position')
  const tips: number[] = []
  for (let i = 8; i < p.count; i += 9) tips.push(i)
  const reach = (i: number) => Math.hypot(p.getX(i), p.getZ(i))
  const outer = tips.sort((a, b) => reach(b) - reach(a)).slice(0, 3)
  sculpt(shape.geometry, (v, i, face) => {
    if (!outer.includes(i + 8)) return 0
    const a = v[i], b = v[i + 1], tip = v[i + 8]
    const foot = between(a, b, .5).p, knee = between(v[i + 6], v[i + 7], .5).p
    const length = foot.distanceTo(knee) + knee.distanceTo(tip.p)
    const dx = tip.p.x - foot.x, dz = tip.p.z - foot.z
    const x = (b.p.x - a.p.x) * .5, z = (b.p.z - a.p.z) * .5
    const centre = (t: number, bow: number) => {
      const u = t - bow * t * (1 - t)
      return new Vector3(foot.x + u * dx, foot.y + t * (tip.p.y - foot.y), foot.z + u * dz)
    }
    // Fit two knees to the original length, leaving the root and tip fixed.
    let lo = 0, hi = 1.4
    for (let j = 0; j < 15; ++j) {
      const k = (lo + hi) / 2, l = centre(.365, k), h = centre(.715, k)
      if (foot.distanceTo(l) + l.distanceTo(h) + h.distanceTo(tip.p) < length) lo = k
      else hi = k
    }
    const section = (t: number, width: number, twist: number) => {
      const u = between(a, tip, t)
      u.p = centre(t, (lo + hi) * .5)
      const k = Math.atan2(dz, dx)
      const turn = Math.sin(k * 1.7) * twist
      const off = new Vector3(x, 0, z).applyAxisAngle(new Vector3(0, 1, 0), turn).multiplyScalar(width)
      u.s.x = t < .55 ? .45 * t / .55 : .45 + .55 * (t - .55) / .45
      const own = Math.min(1, t / .45)
      u.s.w = own * own * (3 - 2 * own)
      return [{ ...u, p: u.p.clone().sub(off) }, { ...u, p: u.p.clone().add(off) }]
    }
    const [l, r] = section(.365, .772, .17), [u, w] = section(.715, .403, .4)
    face(a, b, r)
    face(a, r, l)
    face(l, r, w)
    face(l, w, u)
    face(u, w, tip)
    return 9
  })
  return shape
}
