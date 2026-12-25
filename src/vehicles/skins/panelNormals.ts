import { Vector3, type BufferGeometry } from 'three/webgpu'

/** Give each unindexed ABC, ACD pair a single machined face, leaving any end caps alone. */
export function shadePanels(geometry: BufferGeometry, panels: number): void {
  const { position, normal } = geometry.attributes
  const ac = new Vector3(), bd = new Vector3(), point = new Vector3()
  for (let i = 0; i < panels * 6; i += 6) {
    // The cross product of the diagonals sums both area normals, even at a pinched end.
    ac.fromBufferAttribute(position, i + 2).sub(point.fromBufferAttribute(position, i))
    bd.fromBufferAttribute(position, i + 5).sub(point.fromBufferAttribute(position, i + 1))
    const n = ac.cross(bd).normalize()
    for (let j = i; j < i + 6; j++) normal.setXYZ(j, n.x, n.y, n.z)
  }
}
