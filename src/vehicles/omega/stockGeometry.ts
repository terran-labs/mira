import * as T from 'three/webgpu'

/** Coordinates in the authoring frame, X right, Y forward, Z up. Conversion happens once at output. */
export type Point = [number, number, number]
export type RingNormal = (normal: T.Vector3, row: number, column: number, rows: number, columns: number) => void
type Face = number[]
type Vector = T.Vector3
const vec = (p: Point) => new T.Vector3(...p)

const edgeA = new T.Vector3(), edgeB = new T.Vector3()

function faceNormal(vertices: Vector[], face: Face) {
  const n = new T.Vector3()
  const a = vertices[face[0]]
  for (let i = 1; i + 1 < face.length; i++) {
    n.add(edgeA.subVectors(vertices[face[i]], a).cross(edgeB.subVectors(vertices[face[i + 1]], a)))
  }
  return n.normalize()
}

function ringFaces(count: number, sides: number): Face[] {
  const first = Array.from({ length: sides }, (_, i) => i)
  const faces = [first.slice().reverse(), first.map((i) => i + (count - 1) * sides)]
  for (let j = 1; j < count; j++) {
    for (let i = 0; i < sides; i++) {
      const k = (j - 1) * sides,
        next = (i + 1) % sides
      faces.push([k + i, k + next, k + next + sides, k + i + sides])
    }
  }
  return faces
}

/** A single-segment edge bevel on a box, including the triangular corners. */
function bevelBox(vertices: Vector[], faces: Face[], width: number) {
  const out: Vector[] = [],
    polygons: Face[] = []
  const corners = vertices.map(() => [] as number[])
  const edges = new Map<string, number[]>()
  for (const face of faces) {
    const ids = face.map((id, i) => {
      const at = vertices[id]
      const prev = vertices[face[(i + face.length - 1) % face.length]].clone().sub(at).normalize()
      const next = vertices[face[(i + 1) % face.length]].clone().sub(at).normalize()
      const scale = width / Math.sqrt(Math.max(1e-8, 1 - prev.dot(next) ** 2))
      const index = out.push(at.clone().addScaledVector(prev.add(next), scale)) - 1
      corners[id].push(index)
      return index
    })
    polygons.push(ids)
    for (let i = 0; i < face.length; i++) {
      const j = (i + 1) % face.length
      const key = [Math.min(face[i], face[j]), Math.max(face[i], face[j])].join('/')
      const other = edges.get(key)
      if (other) polygons.push([...other, ids[j], ids[i]])
      else edges.set(key, [ids[j], ids[i]])
    }
  }
  const centre = vertices.reduce((s, p) => s.add(p), new T.Vector3()).divideScalar(vertices.length)
  for (const ids of [...polygons, ...corners]) {
    if (faceNormal(out, ids).dot(out[ids[0]].clone().sub(centre)) < 0) ids.reverse()
  }
  return { vertices: out, faces: [...polygons, ...corners] }
}

interface GeometryBucket {
  positions: number[]
  normals: number[]
  indices: number[]
}

/** Blender sweeps and beveled solids, batched by the named materials used for showroom remapping. */
export class StockParts {
  private readonly buckets = new Map<string, GeometryBucket>()

  constructor(private readonly areaWeighted = false) {}

  private append(roles: string | string[], vertices: Vector[], faces: Face[], sharp: number, shade?: (normal: Vector, id: number) => void) {
    const normals = faces.map((face) => faceNormal(vertices, face))
    // The front assembly inherits the welded tub's face-area Weighted Normal modifier.
    const adjacency = vertices.map(() => [] as { face: number; weight: number }[])
    faces.forEach((face, f) => {
      let area = 0
      if (this.areaWeighted) {
        const origin = vertices[face[0]]
        for (let k = 1; k + 1 < face.length; k++) {
          area += edgeA.subVectors(vertices[face[k]], origin).cross(edgeB.subVectors(vertices[face[k + 1]], origin)).dot(normals[f])
        }
        area = Math.abs(area) * 0.5
      }
      face.forEach((id, i) => {
        let weight = area
        if (!this.areaWeighted) {
          const a = edgeA.subVectors(vertices[face[(i + face.length - 1) % face.length]], vertices[id])
          const b = edgeB.subVectors(vertices[face[(i + 1) % face.length]], vertices[id])
          weight = a.angleTo(b)
        }
        adjacency[id].push({ face: f, weight })
      })
    })

    const smooth = sharp === 180 && typeof roles === 'string'
    const threshold = Math.cos((sharp * Math.PI) / 180) - 1e-7
    const firstIndex = new Int32Array(vertices.length).fill(-1)
    const splits = smooth ? undefined : vertices.map(() => [] as { role: string; x: number; y: number; z: number; index: number }[])
    const n = new T.Vector3()
    faces.forEach((face, f) => {
      const role = typeof roles === 'string' ? roles : roles[f]
      let bucket = this.buckets.get(role)
      if (!bucket) this.buckets.set(role, (bucket = { positions: [], normals: [], indices: [] }))
      const ids = face.map((id) => {
        // A fully smooth, single-material solid emits exactly one normal per vertex.
        if (smooth && firstIndex[id] >= 0) return firstIndex[id]
        n.set(0, 0, 0)
        for (const other of adjacency[id]) {
          if (smooth || normals[other.face].dot(normals[f]) >= threshold) n.addScaledVector(normals[other.face], other.weight)
        }
        n.normalize()
        const index = bucket.positions.length / 3
        if (splits) {
          const x = Math.round(n.x * 1e6), y = Math.round(n.y * 1e6), z = Math.round(n.z * 1e6)
          for (const match of splits[id]) {
            if (match.role === role && match.x === x && match.y === y && match.z === z) return match.index
          }
          splits[id].push({ role, x, y, z, index })
        } else firstIndex[id] = index
        shade?.(n, id)
        const p = vertices[id]
        bucket.positions.push(p.x, p.z, -p.y)
        bucket.normals.push(n.x, n.z, -n.y)
        return index
      })
      if (face.length <= 4) {
        bucket.indices.push(ids[0], ids[1], ids[2])
        if (face.length === 4) bucket.indices.push(ids[0], ids[2], ids[3])
      } else {
        const n = normals[f]
        const across = vertices[face[1]].clone().sub(vertices[face[0]]).normalize()
        const up = n.clone().cross(across)
        const plane = face.map((id) => new T.Vector2(vertices[id].dot(across), vertices[id].dot(up)))
        for (const [a, b, c] of T.ShapeUtils.triangulateShape(plane, [])) bucket.indices.push(ids[a], ids[b], ids[c])
      }
    })
  }

  surface(role: string | string[], points: Point[], faces: number[][], sharp = 180) {
    this.append(role, points.map(vec), faces, sharp)
  }

  polygon(role: string, points: Point[]) {
    this.append(role, points.map(vec), [points.map((_, i) => i)], 0)
  }

  rings(role: string, sections: Point[][], sharp = 180, bevel = 0, shade?: RingNormal) {
    const vertices = sections.flat().map(vec)
    const faces = ringFaces(sections.length, sections[0].length)
    // Use the first cap to orient the entire sweep. The origin may lie outside a curved profile.
    const along = vec(sections[1][0]).sub(vertices[0])
    if (faceNormal(vertices, faces[0]).dot(along) > 0) for (const face of faces) face.reverse()
    if (bevel) {
      const cut = bevelBox(vertices, faces, bevel)
      this.append(role, cut.vertices, cut.faces, sharp)
    } else {
      const width = sections[0].length
      this.append(role, vertices, faces, sharp, shade && ((n, id) => shade(n, Math.floor(id / width), id % width, sections.length, width)))
    }
  }

  box(role: string, size: Point, at: Point, bevel = 0, rotation: Point = [0, 0, 0], sharp = 180) {
    const turn = new T.Euler(...rotation, 'ZYX')
    const sections = [-0.5, 0.5].map((z) =>
      [
        [-0.5, -0.5],
        [0.5, -0.5],
        [0.5, 0.5],
        [-0.5, 0.5],
      ].map(([x, y]) => new T.Vector3(x * size[0], y * size[1], z * size[2]).applyEuler(turn).add(vec(at)).toArray() as Point),
    )
    this.rings(role, sections, sharp, bevel)
  }

  /** The mirrors and rear step have a two-segment, circular Blender bevel. */
  roundedBox(role: string, size: Point, at: Point, radius: number) {
    const points: Vector[] = [],
      faces: Face[] = []
    const indices = new Map<string, number>()
    const vertex = (sign: number[], mask: number) => {
      const key = sign.join() + '/' + mask
      const existing = indices.get(key)
      if (existing !== undefined) return existing
      const n = new T.Vector3(mask & 1, (mask >> 1) & 1, (mask >> 2) & 1).normalize()
      const coords = size.map((span, k) => at[k] + sign[k] * (span / 2 - radius + radius * n.getComponent(k))) as Point
      const id = points.push(vec(coords)) - 1
      indices.set(key, id)
      return id
    }
    const add = (ids: number[]) => {
      if (faceNormal(points, ids).dot(points[ids[0]].clone().sub(vec(at))) < 0) ids.reverse()
      faces.push(ids)
    }
    for (const a of [-1, 1])
      for (const b of [-1, 1])
        for (const c of [-1, 1]) {
          const sign = [a, b, c]
          for (let i = 0; i < 3; i++) {
            const j = (i + 1) % 3,
              k = (i + 2) % 3,
              x = 1 << i,
              y = 1 << j,
              z = 1 << k
            add([x, x | y, 7, x | z].map((mask) => vertex(sign, mask)))
            // One pair of strips per edge, and one rectangular face per side.
            if (sign[k] > 0) {
              const far = sign.slice()
              far[k] = -1
              for (const [u, v] of [
                [x, x | y],
                [x | y, y],
              ])
                add([vertex(sign, u), vertex(sign, v), vertex(far, v), vertex(far, u)])
            }
            if (sign[j] > 0 && sign[k] > 0) {
              add(
                [
                  [1, 1],
                  [-1, 1],
                  [-1, -1],
                  [1, -1],
                ].map(([sj, sk]) => {
                  const corner = sign.slice()
                  corner[j] = sj
                  corner[k] = sk
                  return vertex(corner, x)
                }),
              )
            }
          }
        }
    this.append(role, points, faces, 180)
  }

  build(): T.Group {
    const group = new T.Group()
    for (const [role, b] of this.buckets) {
      const geometry = new T.BufferGeometry()
      geometry.setAttribute('position', new T.Float32BufferAttribute(b.positions, 3))
      geometry.setAttribute('normal', new T.Float32BufferAttribute(b.normals, 3))
      geometry.setIndex(b.indices)
      const material = new T.MeshBasicMaterial()
      material.name = role
      const mesh = new T.Mesh(geometry, material)
      mesh.name = role
      group.add(mesh)
    }
    return group
  }
}
