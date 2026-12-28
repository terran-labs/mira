import { BufferAttribute, BufferGeometry, Matrix4, Mesh, Vector3, type Scene, type InstancedMesh } from 'three/webgpu'
import { wrapDelta } from '../../../shared/wrap'

// Positions are copied before worker transfer. Never hand a live render attribute to a BVH builder.
// Reserve the ground first, then complete nearby buildings before individual rocks and plants.
const HALF = 48
const CAPACITY = 56000
export interface LocalGeometry {
  geometry: BufferGeometry
  groundEnd: number
  baseEnd: number
  foliageStart: number
  bases: Vector3[]
  counts: Record<string, number>
}

export function* collectGeometry(scene: Scene, x: number, z: number, size: number,
  height: (x: number, z: number) => number): Generator<void, LocalGeometry> {
  const positions = new Float32Array(CAPACITY * 9)
  let n = 0
  const counts: Record<string, number> = {}
  const bases: Vector3[] = []
  const grid = new Vector3()
  const startX = Math.floor(x) - HALF, startZ = Math.floor(z) - HALF
  // Clipmap vertices are displaced in the shader. Triangulate the CPU height field in
  // world space, never the flat clipmap rings. Keep distant terrain on the CPU marcher.
  const point = (i: number, j: number) => {
    const px = startX + i * 1.5, pz = startZ + j * 1.5
    return grid.set(px, height(px, pz), pz).clone()
  }
  const push = (v: Vector3) => { v.toArray(positions, n); n += 3 }
  let row = Array.from({ length: 65 }, (_, i) => point(i, 0))
  for (let j = 1; j <= 64; j++) {
    const next = Array.from({ length: 65 }, (_, i) => point(i, j))
    for (let i = 0; i < 64; i++) {
      const a = row[i], b = row[i + 1], c = next[i], d = next[i + 1]
      if (!Number.isFinite(a.y + b.y + c.y + d.y)) continue
      push(a); push(c); push(b)
      push(c); push(d); push(b)
    }
    row = next
    yield
  }
  const groundEnd = n / 3
  counts.ground = n / 9
  const roots = ['space-bases', 'caverns', 'natural-arches', 'lava-bank-rocks', 'shore-boulders', 'mars-basalt-rocks', 'trees']
  let baseEnd = groundEnd, foliageStart = groundEnd
  const matrix = new Matrix4(), centre = new Vector3()
  const a = new Vector3(), b = new Vector3(), c = new Vector3()
  for (const name of roots) {
    const before = n
    if (name === 'trees') foliageStart = n / 3
    const meshes: Mesh[] = []
    const base = name === 'space-bases'
    scene.getObjectByName(name)?.traverseVisible(o => {
      if (!(o as Mesh).isMesh || (base && !o.name.includes('-solid-lod'))) return
      meshes.push(o as Mesh)
    })
    for (const mesh of meshes) {
      if (n >= positions.length) break
      const g = mesh.geometry, p = g.getAttribute('position')
      if (!p || !p.count) continue
      if (!g.boundingSphere) g.computeBoundingSphere()
      const sphere = g.boundingSphere!
      const instance = mesh as InstancedMesh
      const last = Math.min(g.index?.count ?? p.count, g.drawRange.start + g.drawRange.count)
      const read = (v: Vector3, i: number) => v.fromBufferAttribute(p, g.index ? g.index.getX(i) : i).applyMatrix4(matrix)
      for (let k = 0; k < (instance.isInstancedMesh ? instance.count : 1); k++) {
        if (n >= positions.length) break
        if (k % 64 === 0) yield
        if (instance.isInstancedMesh) {
          instance.getMatrixAt(k, matrix)
          matrix.premultiply(mesh.matrixWorld)
        } else matrix.copy(mesh.matrixWorld)
        centre.copy(sphere.center).applyMatrix4(matrix)
        const dx = wrapDelta(x, centre.x, size), dz = wrapDelta(z, centre.z, size)
        if (Math.max(Math.abs(dx), Math.abs(dz)) > HALF + sphere.radius * matrix.getMaxScaleOnAxis()) continue
        matrix.elements[12] += x + dx - centre.x
        matrix.elements[14] += z + dz - centre.z
        // Never suppress a building proxy for an incomplete copy of its solid mesh.
        const complete = base && last - g.drawRange.start <= (positions.length - n) / 3
        const start = n
        for (let i = g.drawRange.start; i + 2 < last && n < positions.length; i += 3) {
          if (i % 1536 === 0) yield
          read(a, i); read(b, i + 1); read(c, i + 2)
          if (!complete && (Math.min(a.x, b.x, c.x) > x + HALF || Math.max(a.x, b.x, c.x) < x - HALF ||
            Math.min(a.z, b.z, c.z) > z + HALF || Math.max(a.z, b.z, c.z) < z - HALF)) continue
          push(a); push(b); push(c)
        }
        if (complete && n > start) bases.push(new Vector3().setFromMatrixPosition(matrix))
      }
    }
    if (base) baseEnd = n / 3
    counts[name] = (n - before) / 9
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(positions.slice(0, n), 3))
  return { geometry, groundEnd, baseEnd, foliageStart, bases, counts }
}
