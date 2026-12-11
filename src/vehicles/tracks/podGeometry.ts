import { BufferGeometry, Float32BufferAttribute, Group, Mesh, MeshStandardMaterial, ShapeUtils, Vector2, Vector3, type Object3D } from 'three/webgpu'

/** Blender's authoring axes are X outboard, Y forward and Z up. */
export type P2 = [number, number]
export type P3 = [number, number, number]

const tau = Math.PI * 2
interface Bucket { positions: number[]; normals: number[]; uvs: number[]; indices: number[] }
interface Edge { face: number; corner: number; a: number; b: number }

/** Match the authored closed solids, including smooth fans split at sharp edges and UV seams. */
export class PodPart {
  private buckets = new Map<string, Bucket>()
  private cosine: number

  constructor(private name: string, private material: string, degrees = 32) {
    this.cosine = Math.cos(degrees * Math.PI / 180)
  }

  solid(points: P3[], faces: number[][], material: string | string[] = this.material, uv?: P2[][]) {
    const vertices = points.map(p => new Vector3(...p))
    const starts: number[] = [], edges = new Map<number, Edge[]>()
    let corners = 0
    const normals = faces.map((face, f) => {
      starts.push(corners)
      corners += face.length
      const normal = new Vector3()
      for (let i = 0; i < face.length; i++) {
        const a = face[i], b = face[(i + 1) % face.length]
        const p = vertices[a], q = vertices[b]
        normal.x += (p.y - q.y) * (p.z + q.z)
        normal.y += (p.z - q.z) * (p.x + q.x)
        normal.z += (p.x - q.x) * (p.y + q.y)
        const k = Math.min(a, b) * vertices.length + Math.max(a, b)
        const edge = { face: f, corner: starts[f] + i, a, b }
        const uses = edges.get(k)
        if (uses) uses.push(edge)
        else edges.set(k, [edge])
      }
      return normal.normalize()
    })

    // Each input is a closed solid. Orient neighbouring faces consistently first, then
    // choose the outward side by signed volume. This also orients the walls of plate bores.
    const adjacent = faces.map(() => [] as [number, number][])
    for (const [a, b] of edges.values()) {
      if (!b) continue
      const sign = a.a === b.a ? -1 : 1
      adjacent[a.face].push([b.face, sign])
      adjacent[b.face].push([a.face, sign])
    }
    const signs = new Int8Array(faces.length)
    const temp = new Vector3()
    for (let f = 0; f < faces.length; f++) {
      if (signs[f]) continue
      const island = [f]
      signs[f] = 1
      let volume = 0
      for (let j = 0; j < island.length; j++) {
        const current = island[j], face = faces[current], v = vertices[face[0]]
        for (let k = 2; k < face.length; k++) volume += signs[current] * v.dot(temp.crossVectors(vertices[face[k - 1]], vertices[face[k]]))
        for (const [other, direction] of adjacent[current]) {
          if (signs[other]) continue
          signs[other] = signs[current] * direction
          island.push(other)
        }
      }
      if (volume < 0) for (const face of island) signs[face] *= -1
    }
    normals.forEach((n, f) => n.multiplyScalar(signs[f]))

    // Join the two corners at either end of each smooth edge. Angle-weighted face normals
    // accumulate through these connected fans, including across coplanar cap triangles.
    const parents = Int32Array.from({ length: corners }, (_, i) => i)
    const root = (i: number): number => {
      while (parents[i] !== i) { parents[i] = parents[parents[i]]; i = parents[i] }
      return i
    }
    const next = (e: Edge) => starts[e.face] + (e.corner - starts[e.face] + 1) % faces[e.face].length
    for (const [a, b] of edges.values()) {
      if (!b || normals[a.face].dot(normals[b.face]) < this.cosine) continue
      parents[root(a.corner)] = root(a.a === b.a ? b.corner : next(b))
      parents[root(next(a))] = root(a.a === b.a ? next(b) : b.corner)
    }
    const sums: Vector3[] = [], edgeA = new Vector3(), edgeB = new Vector3()
    faces.forEach((face, f) => face.forEach((id, i) => {
      const group = root(starts[f] + i)
      edgeA.subVectors(vertices[face[(i + face.length - 1) % face.length]], vertices[id])
      edgeB.subVectors(vertices[face[(i + 1) % face.length]], vertices[id])
      ;(sums[group] ??= new Vector3()).addScaledVector(normals[f], edgeA.angleTo(edgeB))
    }))
    for (const normal of sums) normal?.normalize()

    const written = new Map<Bucket, Map<number | string, number>>()
    faces.forEach((face, f) => {
      const role = typeof material === 'string' ? material : material[f]
      let bucket = this.buckets.get(role)
      if (!bucket) this.buckets.set(role, bucket = { positions: [], normals: [], indices: [], uvs: [] })
      let indices = written.get(bucket)
      if (!indices) written.set(bucket, indices = new Map())
      const ids = face.map((id, i) => {
        const fan = root(starts[f] + i), tex = uv?.[f][i]
        const key = tex ? fan + ':' + tex[0] + ':' + tex[1] : fan
        let index = indices.get(key)
        if (index !== undefined) return index
        index = bucket.positions.length / 3
        indices.set(key, index)
        const p = vertices[id], n = sums[fan]
        bucket.positions.push(p.x, p.z, -p.y)
        bucket.normals.push(n.x, n.z, -n.y)
        if (tex) bucket.uvs.push(tex[0], 1 - tex[1])
        return index
      })
      for (let k = 2; k < ids.length; k++) {
        if (signs[f] > 0) bucket.indices.push(ids[0], ids[k - 1], ids[k])
        else bucket.indices.push(ids[0], ids[k], ids[k - 1])
      }
    })
  }

  lathe(profile: P2[], y: number, z: number, segments = 24, phase = 0, closed = false, mats?: string[]) {
    const points: P3[] = [], faces: number[][] = [], roles: string[] = []
    const rings = profile.map(([r, x]) => {
      if (r <= 1e-9) return [points.push([x, y, z]) - 1]
      return Array.from({ length: segments }, (_, i) => {
        const angle = phase + tau * i / segments
        return points.push([x, y + r * Math.cos(angle), z + r * Math.sin(angle)]) - 1
      })
    })
    for (let k = 0; k < rings.length - (closed ? 0 : 1); k++) {
      const a = rings[k], b = rings[(k + 1) % rings.length]
      for (let i = 0; i < segments; i++) {
        const j = (i + 1) % segments
        if (a.length === 1 && b.length === 1) continue
        faces.push(a.length === 1 ? [a[0], b[j], b[i]] : b.length === 1 ? [a[i], a[j], b[0]] : [a[i], a[j], b[j], b[i]])
        if (mats) roles.push(mats[k])
      }
    }
    this.solid(points, faces, mats ? roles : this.material)
  }

  tube(a: P3, b: P3, radius: number, segments = 10, mat = this.material, r2 = radius) {
    const dir = new Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize()
    const x = Math.hypot(dir.x, dir.y) > 1e-7 ? new Vector3(-dir.y, dir.x, 0).normalize() : new Vector3(1, 0, 0)
    const y = new Vector3().crossVectors(dir, x)
    const points: P3[] = [], faces: number[][] = []
    for (const [base, r] of [[a, radius], [b, r2]] as const) {
      for (let i = 0; i < segments; i++) {
        const angle = tau * i / segments, u = -r * Math.sin(angle), v = r * Math.cos(angle)
        points.push([base[0] + u * x.x + v * y.x, base[1] + u * x.y + v * y.y, base[2] + u * x.z + v * y.z])
      }
    }
    const base = Array.from({ length: segments }, (_, i) => i)
    faces.push(base, base.map(i => i + segments))
    for (const i of base) {
      const j = (i + 1) % segments
      faces.push([i, j, j + segments, i + segments])
    }
    this.solid(points, faces, mat)
  }

  plate(outline: P2[], holes: P2[][], x0: number, x1: number, chamfer = 0.003, mat = this.material) {
    const points: P3[] = [], faces: number[][] = [], flat: Vector2[][] = [], caps: number[][] = [[], []]
    for (const [i, input] of [outline, ...holes].entries()) {
      const loop = input.map(([y, z]) => new Vector2(y, z))
      if (ShapeUtils.isClockWise(loop) !== (i > 0)) loop.reverse()
      const inset = chamfer ? loop.map((v, k) => {
        const a = v.clone().sub(loop[(k + loop.length - 1) % loop.length]).normalize()
        const b = loop[(k + 1) % loop.length].clone().sub(v).normalize()
        const n = new Vector2(a.y + b.y, -a.x - b.x).normalize()
        return v.clone().addScaledVector(n, -chamfer / Math.max(0.35, n.x * a.y - n.y * a.x))
      }) : loop
      flat.push(inset)
      const layers = chamfer ? [[x0, inset], [x0 + chamfer, loop], [x1 - chamfer, loop], [x1, inset]] as const : [[x0, loop], [x1, loop]] as const
      const rings = layers.map(([x, poly]) => poly.map(v => points.push([x, v.x, v.y]) - 1))
      caps[0].push(...rings[0])
      caps[1].push(...rings[rings.length - 1])
      for (let k = 1; k < rings.length; k++) {
        const a = rings[k - 1], b = rings[k]
        for (let j = 0; j < a.length; j++) {
          const next = (j + 1) % a.length
          faces.push([a[j], a[next], b[next], b[j]])
        }
      }
    }
    const triangles = ShapeUtils.triangulateShape(flat[0], flat.slice(1))
    for (const cap of caps) for (const [a, b, c] of triangles) faces.push([cap[a], cap[b], cap[c]])
    this.solid(points, faces, mat)
  }

  build(): Object3D {
    const meshes = Array.from(this.buckets, ([role, bucket]) => {
      const geometry = new BufferGeometry()
      geometry.setAttribute('position', new Float32BufferAttribute(bucket.positions, 3))
      geometry.setAttribute('normal', new Float32BufferAttribute(bucket.normals, 3))
      if (bucket.uvs.length) geometry.setAttribute('uv', new Float32BufferAttribute(bucket.uvs, 2))
      geometry.setIndex(bucket.indices)
      const material = new MeshStandardMaterial()
      material.name = role
      return new Mesh(geometry, material)
    })
    const object = meshes.length === 1 ? meshes[0] : new Group().add(...meshes)
    object.name = this.name
    if (meshes.length > 1) meshes.forEach((m, i) => { m.name = this.name + '_' + (i + 1) })
    return object
  }
}
