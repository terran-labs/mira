import { Vector3, type BufferGeometry } from 'three/webgpu'

/** A grid of points as a plant's builder drew it: its first vertex, how many cells round, how many along. */
export type Grid = readonly [first: number, sides: number, rings: number]

/** Two points nearer than this are one point of bark, metres. */
const SAME = 1e-3

/**
 * Lights every tube without a line where it closes (#1067).
 *
 * A trunk is a sheet of bark rolled into a tube. Its first and last columns are the same line of bark, but
 * `computeVertexNormals` shows each only the faces on its own side, so the light broke there: a hard line from the
 * foot to the top. Both columns take the shared normal. No vertex or triangle is added.
 *
 * Give it every grid. A leaf or a strip stays as it is: only a grid whose two edges meet on every ring is a tube.
 * Call it straight after `computeVertexNormals`, before anything leans single normals another way.
 */
export function closeTubes(geometry: BufferGeometry, grids: readonly Grid[]) {
  const at = geometry.getAttribute('position'), normal = geometry.getAttribute('normal')
  const one = new Vector3(), other = new Vector3()
  for (const [first, sides, rings] of grids) {
    // Two sides are a flat strip drawn twice, back to back: its edges face opposite ways and share nothing.
    if (sides < 3) continue
    const row = (j: number) => first + j * (sides + 1)
    let closed = true
    for (let j = 0; closed && j <= rings; j++)
      closed = one.fromBufferAttribute(at, row(j)).distanceTo(other.fromBufferAttribute(at, row(j) + sides)) < SAME
    if (!closed) continue
    for (let j = 0; j <= rings; j++) {
      const a = row(j), b = a + sides
      one.fromBufferAttribute(normal, a).add(other.fromBufferAttribute(normal, b))
      // A pinched ring can face both ways at once. There is no way between them to share.
      if (one.lengthSq() < 1e-6) continue
      one.normalize()
      normal.setXYZ(a, one.x, one.y, one.z)
      normal.setXYZ(b, one.x, one.y, one.z)
    }
  }
}
