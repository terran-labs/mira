/** Half width in vertices. Each shell is twice as wide as its central hole. */
export const RING_RADIUS = 32

export function snapRing(camera: number, spacing: number): number {
  const pair = 2 * spacing
  return Math.floor(camera / pair) * pair
}

/** The child centre is either aligned with the parent or one parent cell ahead. */
export function ringHole(camera: number, spacing: number): number {
  return (snapRing(camera, spacing / 2) - snapRing(camera, spacing)) / spacing
}

/** The four possible trims and the filled centre share the same vertex buffer. */
export function ringIndices(hole: { x: number; z: number } | null): Uint16Array {
  const r = RING_RADIUS, row = 2 * r + 1
  const indices: number[] = []
  for (let z = -r; z < r; z++) {
    for (let x = -r; x < r; x++) {
      if (hole && x >= hole.x - r / 2 && x < hole.x + r / 2 &&
          z >= hole.z - r / 2 && z < hole.z + r / 2) continue
      const a = (z + r) * row + x + r
      indices.push(a, a + row, a + 1, a + 1, a + row, a + row + 1)
    }
  }
  return new Uint16Array(indices)
}

