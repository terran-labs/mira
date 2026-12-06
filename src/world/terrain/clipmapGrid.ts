/** Half width in vertices. Each shell is twice as wide as its central hole. */
export const RING_RADIUS = 32

export const MORPH_START = RING_RADIUS - 9
export const MORPH_END = RING_RADIUS - 3

/** Unbent world position of a morphed vertex into `out` (zero allocation). Keep in step with ClipmapField.nodes(). */
export function ringVertexInto(ix: number, iz: number, spacing: number, ox: number, oz: number,
  eyeX: number, eyeZ: number, halfTile: number, out: { x: number; z: number }): void {
  const wx = ox + ix * spacing, wz = oz + iz * spacing
  const distance = Math.max(Math.abs(wx - eyeX), Math.abs(wz - eyeZ)) / spacing
  const t = Math.max(0, Math.min(1, (distance - MORPH_START) / (MORPH_END - MORPH_START)))
  const morph = t * t * (3 - 2 * t)
  out.x = Math.max(eyeX - halfTile, Math.min(eyeX + halfTile, wx - (ix & 1) * (1 - 2 * (iz & 1)) * spacing * morph))
  out.z = Math.max(eyeZ - halfTile, Math.min(eyeZ + halfTile, wz - (iz & 1) * spacing * morph))
}

/** Unbent world position of a morphed vertex. Keep in step with ClipmapField.nodes(). */
export function ringVertex(ix: number, iz: number, spacing: number, ox: number, oz: number,
  eyeX: number, eyeZ: number, halfTile: number) {
  const out = { x: 0, z: 0 }
  ringVertexInto(ix, iz, spacing, ox, oz, eyeX, eyeZ, halfTile, out)
  return out
}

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
