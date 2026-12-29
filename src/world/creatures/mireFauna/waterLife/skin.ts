/** Closed rings in the swimmer's rest frame, in centimetres with the nose at +X.
 * Keep the small Glacial swimmers' bone order and material channels across all three skins. */
import * as T from 'three/webgpu'
import { grip, strand, type Hold, type Link } from '../../worldFauna/skin'

export type Point = T.Vector3Tuple
// Linear reflectance, opacity (glass) or roughness (solid), optional light or scale markings.
export type Pigment = [number, number, number, number, number?]
type Coat = Pigment | ((u: number, angle: number, p: Point) => Pigment)
type Section = [number, number, number, number, number?]

export const mix = (a: number, b: number, f: number) => a + (b - a) * f
export const ramp = T.MathUtils.smoothstep
const { sin, cos, PI, min, max, floor } = Math

// Cubic sections with clamped end tangents. The first and last stations are poles.
export function section(rows: number[][], u: number) {
  const t = u * (rows.length - 1), i = min(floor(t), rows.length - 2), f = t - i
  const a = rows[i], b = rows[i + 1], prev = rows[max(0, i - 1)], next = rows[min(i + 2, rows.length - 1)]
  return a.map((v, j) => mix(v, b[j], f*f*(3 - 2*f)) +
    .5*f*(1-f)*((b[j] - prev[j])*(1-f) - (next[j] - v)*f))
}

/** Profile stations can be closer at a lip or a hinge than along the flank. */
export function along(rows: number[][], x: number) {
  let i = 0
  while (i < rows.length - 2 && rows[i+1][0] < x) i++
  const a = rows[i], b = rows[i+1], prev = rows[max(0, i-1)], next = rows[min(i+2, rows.length-1)]
  const span = b[0]-a[0], u = T.MathUtils.clamp((x-a[0])/span, 0, 1)
  return a.slice(1).map((v, k) => {
    const j = k + 1
    const m0 = (b[j]-prev[j])*span/(b[0]-prev[0]), m1 = (next[j]-v)*span/(next[0]-a[0])
    return mix(v, b[j], u*u*(3-2*u)) + u*(1-u)*(m0*(1-u) - m1*u)
  })
}

function surface() {
  return { position: [] as number[], color: [] as number[], uv: [] as number[],
    ids: [] as number[], weights: [] as number[], index: [] as number[] }
}
type Skin = ReturnType<typeof surface>

function geometry(data: Skin) {
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(data.position, 3))
  g.setAttribute('color', new T.Float32BufferAttribute(data.color, 3))
  g.setAttribute('uv', new T.Float32BufferAttribute(data.uv, 2))
  g.setAttribute('skinIndex', new T.Uint16BufferAttribute(data.ids, 4))
  g.setAttribute('skinWeight', new T.Float32BufferAttribute(data.weights, 4))
  g.setIndex(data.index)
  g.computeVertexNormals()
  return g
}

export function swimmer(level?: number) {
  const root = new T.Group(), bones: T.Bone[] = []
  const solid = surface(), glass = surface()
  const detail = (near: number, middle: number, far: number) => level === 0 ? near : level === 1 ? middle : far
  const p = new T.Vector3(), shares = new Map<T.Object3D, number>()
  function joint(parent: T.Object3D, name: string, x = 0, y = 0, z = 0) {
    const b = new T.Bone()
    b.position.set(x, y, z)
    b.name = name
    bones.push(b)
    parent.add(b)
    return b
  }
  function cut(bone: T.Bone, at: Point, way: Point, soft: number): Link {
    return { bone, at: new T.Vector3(...at), way: new T.Vector3(...way), soft }
  }
  function skin(first: T.Bone | Hold, ...cuts: Link[]) {
    return strand(root, first, cuts)
  }

  // One vertex at each pole, including the tips of the antennae. No open rims or
  // coincident rings that can part when two bones pull in different directions.
  function loft(data: Skin, hold: Hold, coat: Coat, rings: number, sides: number,
    point: (u: number, angle: number) => Point) {
    if (level === undefined) return
    const start = data.position.length / 3
    for (let i = 0; i <= rings + 1; i++) {
      const pole = i === 0 || i > rings
      for (let j = 0; j < (pole ? 1 : sides); j++) {
        const u = i / (rings + 1), a = j * 2 * PI / sides, here = point(u, a)
        const ink = typeof coat === 'function' ? coat(u, a, here) : coat
        data.position.push(...here)
        data.color.push(ink[0], ink[1], ink[2])
        data.uv.push(ink[4] ?? 0, ink[3])
        shares.clear()
        hold.weigh(p.fromArray(here), 1, shares)
        grip(shares, bones, data.ids, data.weights)
      }
    }
    for (let j = 0; j < sides; j++) {
      let a = start + 1 + j, b = start + 1 + (j + 1) % sides
      data.index.push(start, b, a)
      for (let i = 1; i < rings; i++) {
        data.index.push(a, b, a+sides, b, b+sides, a+sides)
        a += sides
        b += sides
      }
      data.index.push(a, b, start + 1 + rings*sides)
    }
  }

  function oval(data: Skin, h: Hold, paint: Coat, centre: Point, radius: Point,
    rings = detail(6, 4, 2), sides = detail(10, 6, 4)) {
    loft(data, h, paint, rings, sides, (u, a) => {
      const t = (u - .5) * PI
      return [centre[0] + radius[0]*sin(t), centre[1] + radius[1]*cos(t)*cos(a),
        centre[2] + radius[2]*cos(t)*sin(a)]
    })
  }

  // Sweep a round feeler or a flattened blade along its centreline. The width
  // follows the bend, and the thin dimension points towards the supplied normal.
  function blade(data: Skin, h: Hold, paint: Coat, path: Section[], rings: number, sides: number,
    normal: Point = [0, 0, 1]) {
    if (level === undefined) return
    const rows = path.map(([x, y, z, w, d = w]) => [x, y, z, w, d])
    const tangent = new T.Vector3(), width = new T.Vector3(), thickness = new T.Vector3()
    const centre = new T.Vector3(), at = new T.Vector3()
    loft(data, h, paint, rings, sides, (u, a) => {
      if (a === 0) {
        const row = section(rows, u)
        centre.fromArray(row)
        tangent.fromArray(section(rows, min(1, u+.002))).sub(at.fromArray(section(rows, max(0, u-.002)))).normalize()
        width.fromArray(normal).cross(tangent).normalize()
        thickness.crossVectors(tangent, width).multiplyScalar(row[4])
        width.multiplyScalar(row[3])
      }
      return at.copy(centre).addScaledVector(width, cos(a)).addScaledVector(thickness, sin(a)).toArray()
    })
  }

  function finish(pose: (phase: number, turn: number, act: number) => void) {
    root.updateMatrixWorld(true)
    return { root, bones, pose, parts: [solid, glass].filter(d => d.index.length).map(geometry) }
  }
  return { root, solid, glass, joint, cut, skin, detail, loft, oval, blade, finish }
}
