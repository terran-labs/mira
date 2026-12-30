import * as THREE from 'three/webgpu'
import type { CaveFind } from './caveFinds'

/**
 * Lift the wall itself under each cluster (#1634). A find is rooted at a rock
 * vertex. Subdivide just the triangles meeting there, sharing each cut between
 * its two faces. The last cut is on the original edge with the wall's original
 * shading, so the shoulder disappears into the same ice, sandstone or basalt.
 * Only the draw buffers change. The volume also serves collisions and saves.
 */
export function raiseCrystalBeds(rock: THREE.BufferGeometry, finds: readonly CaveFind[]): void {
  const P = rock.getAttribute('position').array
  const I = rock.index!.array
  const beds = []
  let vertices = 0, indices = 0
  for (const f of finds) {
    if (f.family !== 'cluster') continue
    // The mouth split preserves interior vertices. Use coordinates rather
    // than keeping a mesh index in the saved, order-independent find plan.
    let at = 0
    while (at < P.length && (P[at] !== f.x || P[at + 1] !== f.y || P[at + 2] !== f.z)) at += 3
    if (at === P.length) continue
    const root = at / 3
    const faces: number[] = []
    const neighbours = new Set<number>()
    for (let i = 0; i < I.length; i += 3) {
      const k = I[i] === root ? 0 : I[i + 1] === root ? 1 : I[i + 2] === root ? 2 : -1
      if (k < 0) continue
      const a = I[i + (k + 1) % 3], b = I[i + (k + 2) % 3]
      faces.push(i, a, b)
      neighbours.add(a)
      neighbours.add(b)
    }
    // Each cut adds two triangles per face. At most 36, against the
    // previous 42 on mobile and 72 on desktop (including room for shadows).
    if (!faces.length) continue
    const rings = Math.min(2, Math.floor(18 / (faces.length / 3)))
    if (!rings) continue
    beds.push({ f, root, faces, neighbours, rings })
    vertices += neighbours.size * rings
    indices += faces.length * 2 * rings
  }
  if (!vertices) return

  // Allocate once per cave, before upload and before the shadow index range.
  const arrays = Object.entries(rock.attributes).map(([key, attr]) => {
    const width = attr.itemSize
    const values = new Float32Array(attr.array.length + vertices * width)
    values.set(attr.array)
    rock.setAttribute(key, new THREE.BufferAttribute(values, width))
    return { width, values }
  })
  const index = new Uint32Array(I.length + indices)
  index.set(I)
  const pos = rock.getAttribute('position'), normal = rock.getAttribute('normal'), data = rock.getAttribute('cavernData')
  let next = P.length / 3, tail = I.length
  const d = new THREE.Vector3(), n = new THREE.Vector3()
  for (const { f, root, faces, neighbours, rings } of beds) {
    const cuts = new Map<number, number>()
    const up = new THREE.Vector3(f.nx, f.ny, f.nz)
    const origin = new THREE.Vector3(f.x, f.y, f.z)
    for (const end of neighbours) {
      cuts.set(end, next)
      d.fromBufferAttribute(pos, end).sub(origin)
      const length = d.length()
      const along = d.dot(up)
      d.addScaledVector(up, -along).normalize()
      // A scalloped footprint in wall space, independent of mesh order and
      // of the random stream that determines the individual quartz points.
      const lobe = Math.sin(d.x * 7 + d.y * 4 + d.z * 5 + (f.seed & 255))
      const span = Math.min(0.85, f.size * (0.47 + 0.11 * lobe) / Math.max(0.001, length))
      for (let k = 1; k <= rings; k++) {
        const t = span * k / rings
        for (const { width, values } of arrays) {
          for (let j = 0; j < width; j++) {
            const a = values[root * width + j]
            values[next * width + j] = a + t * (values[end * width + j] - a)
          }
        }
        if (k < rings) {
          const rise = Math.max(0, f.size * (0.11 + 0.018 * lobe) - t * along)
          pos.setXYZ(next, pos.getX(next) + rise * up.x, pos.getY(next) + rise * up.y, pos.getZ(next) + rise * up.z)
          n.fromBufferAttribute(normal, next).addScaledVector(d, 0.42).normalize()
          normal.setXYZ(next, n.x, n.y, n.z)
          // A raised shoulder catches more of the wall's light. Leave the
          // outer cut untouched, including its skin, grain and cave fill.
          data.setY(next, THREE.MathUtils.lerp(data.getY(next), 1, 0.24 + 0.06 * lobe))
        }
        next++
      }
    }
    const h = f.size * 0.16
    pos.setXYZ(root, f.x + h * up.x, f.y + h * up.y, f.z + h * up.z)
    data.setY(root, THREE.MathUtils.lerp(data.getY(root), 1, 0.56))
    for (let i = 0; i < faces.length; i += 3) {
      const face = faces[i], a = faces[i + 1], b = faces[i + 2]
      let u = cuts.get(a)!, v = cuts.get(b)!
      index.set([root, u, v], face)
      for (let k = 1; k <= rings; k++) {
        const x = k === rings ? a : u + 1, y = k === rings ? b : v + 1
        index.set([u, x, v, v, x, y], tail)
        tail += 6
        u = x; v = y
      }
    }
  }
  rock.setIndex(new THREE.BufferAttribute(index, 1))
  // Extend existing culling bounds only over the raised surface.
  const expand = (i: number) => {
    d.fromBufferAttribute(pos, i)
    rock.boundingBox?.expandByPoint(d)
    rock.boundingSphere?.expandByPoint(d)
  }
  for (const bed of beds) expand(bed.root)
  for (let i = P.length / 3; i < next; i++) expand(i)
}
