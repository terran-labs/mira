/**
 * The Moon marker's stone (#1100): one upright block with crisp edges and the visitor's sign
 * cut into its +Z face. The cut is real geometry, a chiselled V with pointed ends, so the hard
 * light finds one wall and leaves the other dark. 156 triangles, no bitmap.
 *
 * Local metres with the ground at y 0. Attributes match the shared architectural stone
 * (MonumentSystem.ts), so the marker draws with a shader the Moon has already built.
 */
import { ShapeUtils, Vector2 } from 'three/webgpu'
import { VISITOR_SIGN } from '../visitorSign'
import { MARKER } from './moonMarkerLayout'
import { mixc, rgb, type RGB, type ShapeMesh, type V3 } from './monumentShapes'
import { paletteFor } from './palettes'

/** The sign's unit square, metres on the stone, and the height of its lower edge. */
const SIGN_SIZE = 2.7
const SIGN_FOOT = 2.95
/** Half the width of the cut, which is also its depth: 45 degree walls. */
const CUT = 0.085

type P = readonly [number, number]
const add = (a: P, b: P, k = 1): P => [a[0] + b[0] * k, a[1] + b[1] * k]
const towards = (a: P, b: P): P => {
  const x = b[0] - a[0], y = b[1] - a[1], l = 1 / Math.hypot(x, y)
  return [x * l, y * l]
}
/** Where the line through `p` along `d` crosses height `y`. */
const crossing = (p: P, d: P, y: number): P => [p[0] + d[0] * (y - p[1]) / d[1], y]

export function buildMoonMarkerShape(look: number): ShapeMesh {
  const palette = paletteFor(look)
  const stone = mixc(rgb(palette.rockDark), rgb(palette.rockLight), 0.35)
  // Weather darkens what the Sun has reached. The cut goes through to paler stone.
  const pale = mixc(rgb(palette.groundLight), [1, 1, 1], 0.25)
  const position: number[] = [], normal: number[] = [], color: number[] = [], surf: number[] = [], index: number[] = []

  /** A flat convex face, wound to look along `out`. */
  const face = (points: readonly V3[], out: V3, c: RGB, gloss: number) => {
    const [a, b, d] = points
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2]
    const vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2]
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    const flip = nx * out[0] + ny * out[1] + nz * out[2] < 0
    const l = (flip ? -1 : 1) / Math.hypot(nx, ny, nz)
    nx *= l; ny *= l; nz *= l
    const first = position.length / 3
    for (const p of points) {
      position.push(...p); normal.push(nx, ny, nz); color.push(...c); surf.push(0, gloss, 0)
    }
    for (let i = 2; i < points.length; i++) index.push(first, first + (flip ? i : i - 1), first + (flip ? i - 1 : i))
  }

  const w = MARKER.width / 2, d = MARKER.depth / 2, c = MARKER.chamfer, top = MARKER.height
  const GLOSS = 0.3
  // Rows of vertices below the sign: the shared stone darkens toward the ground at its vertices.
  const rows = [-MARKER.sunk, -0.6, 1.4, SIGN_FOOT + 0.3, top - c]
  const wall = (ax: number, az: number, bx: number, bz: number, out: V3, count = rows.length) => {
    for (let i = 1; i < count; i++) {
      face([[ax, rows[i - 1], az], [bx, rows[i - 1], bz], [bx, rows[i], bz], [ax, rows[i], az]], out, stone, GLOSS)
    }
  }
  wall(-w + c, d, w - c, d, [0, 0, 1], rows.length - 1)
  wall(-w + c, -d, w - c, -d, [0, 0, -1])
  for (const s of [-1, 1]) {
    wall(s * w, -d + c, s * w, d - c, [s, 0, 0])
    for (const e of [-1, 1]) {
      wall(s * w, e * (d - c), s * (w - c), e * d, [s, 0, e])
      face([[s * w, top - c, e * (d - c)], [s * (w - c), top - c, e * d], [s * (w - c), top, e * (d - c)]], [s, 1, e], stone, GLOSS)
    }
    face([[s * w, top - c, -d + c], [s * w, top - c, d - c], [s * (w - c), top, d - c], [s * (w - c), top, -d + c]], [s, 1, 0], stone, GLOSS)
    face([[-w + c, top - c, s * d], [w - c, top - c, s * d], [w - c, top, s * (d - c)], [-w + c, top, s * (d - c)]], [0, 1, s], stone, GLOSS)
  }
  face([[-w + c, top, -d + c], [w - c, top, -d + c], [w - c, top, d - c], [-w + c, top, d - c]], [0, 1, 0], stone, GLOSS)

  // The sign, in metres on the face as a visitor sees it: right is +X, up is +Y.
  const [arc, ground, track] = VISITOR_SIGN.map(line => line.map(([x, y]): P => [(x - 0.5) * SIGN_SIZE, SIGN_FOOT + y * SIGN_SIZE]))
  const line = ground[0][1], left = ground[0][0], right = ground[1][0]
  // The sun's arc: both edges and the bottom of the cut, mitred at each bend and run into the horizon.
  const outer: P[] = [], inner: P[] = [], bed: P[] = []
  for (let i = 0; i < arc.length; i++) {
    const before = towards(arc[Math.max(0, i - 1)], arc[Math.max(1, i)])
    const after = towards(arc[Math.min(i, arc.length - 2)], arc[Math.min(i + 1, arc.length - 1)])
    if (i === 0 || i === arc.length - 1) {
      const side: P = [-before[1] * CUT, before[0] * CUT]
      outer.push(crossing(add(arc[i], side), before, line + CUT))
      inner.push(crossing(add(arc[i], side, -1), before, line + CUT))
      bed.push(crossing(arc[i], before, line))
      continue
    }
    const nx = -(before[1] + after[1]), ny = before[0] + after[0]
    const mitre = 2 * CUT / (nx * nx + ny * ny)
    outer.push(add(arc[i], [nx, ny], mitre)); inner.push(add(arc[i], [nx, ny], -mitre)); bed.push(arc[i])
  }
  // The track: from the horizon down and away, to a pointed end.
  const run = towards(track[0], track[1]), across: P = [-run[1] * CUT, run[0] * CUT]
  const trackRight = crossing(add(track[0], across), run, line - CUT)
  const trackLeft = crossing(add(track[0], across, -1), run, line - CUT)
  const trackBed = crossing(track[0], run, line)
  const endRight = add(track[1], across), endLeft = add(track[1], across, -1), endBed = add(track[1], run, -CUT)

  const at = (p: P): V3 => [p[0], p[1], d]
  const deep = (p: P): V3 => [p[0], p[1], d - CUT]
  /** One wall of the cut, from an edge on the face down to the bottom, both given in the same order. */
  const cut = (edge: readonly P[], bottom: readonly P[]) => {
    const foot = bottom[0], along = towards(foot, bottom[bottom.length - 1])
    const beside = (edge[0][0] - foot[0]) * -along[1] + (edge[0][1] - foot[1]) * along[0]
    const away = beside > 0 ? -1 : 1
    const out: V3 = [-along[1] * away, along[0] * away, 1]
    const far = (p: P) => (p[0] - foot[0]) * along[0] + (p[1] - foot[1]) * along[1]
    for (let i = 0, j = 0; i < edge.length - 1 || j < bottom.length - 1;) {
      if (j === bottom.length - 1 || (i < edge.length - 1 && far(edge[i + 1]) <= far(bottom[j + 1]))) {
        face([at(edge[i]), at(edge[i + 1]), deep(bottom[j])], out, pale, 0); i++
      } else {
        face([at(edge[i]), deep(bottom[j + 1]), deep(bottom[j])], out, pale, 0); j++
      }
    }
  }
  const last = arc.length - 1
  for (let i = 0; i < last; i++) {
    cut([outer[i], outer[i + 1]], [bed[i], bed[i + 1]])
    cut([inner[i], inner[i + 1]], [bed[i], bed[i + 1]])
  }
  const bedLeft: P = [left + CUT, line], bedRight: P = [right - CUT, line]
  const upLeft: P = [left, line + CUT], upRight: P = [right, line + CUT], downLeft: P = [left, line - CUT], downRight: P = [right, line - CUT]
  cut([upLeft, outer[0]], [bedLeft, bed[0]])
  cut([inner[0], inner[last]], [bed[0], trackBed, bed[last]])
  cut([outer[last], upRight], [bed[last], bedRight])
  cut([downLeft, trackLeft], [bedLeft, bed[0], trackBed])
  cut([trackRight, downRight], [trackBed, bed[last], bedRight])
  cut([trackLeft, endLeft], [trackBed, endBed])
  cut([trackRight, endRight], [trackBed, endBed])
  face([at(upLeft), at(downLeft), deep(bedLeft)], [1, 0, 1], pale, 0)
  face([at(upRight), at(downRight), deep(bedRight)], [-1, 0, 1], pale, 0)
  face([at(endLeft), at(endRight), deep(endBed)], [-run[0], -run[1], 1], pale, 0)

  // What is left of the face: the panel round the sign, and the island inside the arc.
  const flat = (contour: P[], hole: P[]) => {
    const v = (p: P) => new Vector2(p[0], p[1]), all = [...contour, ...hole]
    for (const t of ShapeUtils.triangulateShape(contour.map(v), hole.length ? [hole.map(v)] : [])) {
      face(t.map(i => at(all[i])), [0, 0, 1], stone, GLOSS)
    }
  }
  const foot = rows[rows.length - 2]
  flat([[-w + c, foot], [w - c, foot], [w - c, top - c], [-w + c, top - c]],
    [upLeft, ...outer, upRight, downRight, trackRight, endRight, endLeft, trackLeft, downLeft])
  flat([...inner], [])
  return {
    position: new Float32Array(position), normal: new Float32Array(normal), color: new Float32Array(color),
    surf: new Float32Array(surf), index: new Uint32Array(index),
  }
}
