import { BufferAttribute } from 'three/webgpu'
import { TERRAIN_LOD_RADII } from '../../../shared/terrainLod'
import { TILE_MAX } from '../../../shared/protocol'

const MAX_RADIUS = TERRAIN_LOD_RADII[TERRAIN_LOD_RADII.length - 1]
const ROW = 2 * MAX_RADIUS + 1
// One quadrant reaches beyond a full-size planet's longest capped edge after the camera snaps.
export const APRON_CELLS = Math.ceil(TILE_MAX / (2 * 16)) + 1
export const APRON_ANCHOR = MAX_RADIUS

interface Range { start: number; count: number }

/** Every mesh uses the same two GPU buffers. Changing rung, camera trim or outer
 * reach changes only its draw range, so its existing render object stays warm. */
export function createClipmapLattice() {
  const positions = new Float32Array(ROW * ROW * 3)
  for (let z = -MAX_RADIUS, p = 0; z <= MAX_RADIUS; z++) for (let x = -MAX_RADIUS; x <= MAX_RADIUS; x++, p += 3) {
    positions[p] = x
    positions[p + 2] = z
  }
  const centered = 4 * MAX_RADIUS ** 2
  const trims = TERRAIN_LOD_RADII.reduce((sum, r) => sum + 3 * (4 * r * r - r * r), 0)
  const indices = new Uint16Array(6 * (centered + trims + 4 * APRON_CELLS ** 2))
  let written = 0
  const cell = (x: number, z: number) => {
    const a = (z + MAX_RADIUS) * ROW + x + MAX_RADIUS
    indices[written++] = a; indices[written++] = a + ROW; indices[written++] = a + 1
    indices[written++] = a + 1; indices[written++] = a + ROW; indices[written++] = a + ROW + 1
  }
  // Concentric squares make any centred hole and any filled centre a slice of one sequence.
  for (let r = 1; r <= MAX_RADIUS; r++) {
    for (let x = -r; x < r; x++) { cell(x, -r); cell(x, r - 1) }
    for (let z = 1 - r; z < r - 1; z++) { cell(-r, z); cell(r - 1, z) }
  }
  const rings = new Map<number, Range[]>()
  for (const r of TERRAIN_LOD_RADII) {
    const hole = 6 * r * r, full = 4 * hole
    const ranges = [{ start: hole, count: full - hole }]
    const halfR = r * 0.5
    for (let trim = 1; trim <= 3; trim++) {
      const hx = trim & 1, hz = trim >> 1
      const minX = hx - halfR, maxX = hx + halfR
      const minZ = hz - halfR, maxZ = hz + halfR
      ranges.push({ start: written, count: full - hole })
      for (let z = -r; z < r; z++) {
        if (z < minZ || z >= maxZ) {
          for (let x = -r; x < r; x++) cell(x, z)
        } else {
          for (let x = -r; x < minX; x++) cell(x, z)
          for (let x = maxX; x < r; x++) cell(x, z)
        }
      }
    }
    ranges.push({ start: 0, count: full })
    rings.set(r, ranges)
  }
  // Each quadrant grows outwards from a different corner of the same lattice. Its
  // square bands can be sliced at both ends, including when the eye crosses a wrap.
  const apronStart = written
  for (let quadrant = 0; quadrant < 4; quadrant++) {
    const xForward = !(quadrant & 1), zForward = !(quadrant & 2)
    const append = (x: number, z: number) => cell(
      xForward ? x - MAX_RADIUS : MAX_RADIUS - 1 - x,
      zForward ? z - MAX_RADIUS : MAX_RADIUS - 1 - z)
    for (let edge = 0; edge < APRON_CELLS; edge++) {
      for (let x = 0; x <= edge; x++) append(x, edge)
      for (let z = 0; z < edge; z++) append(edge, z)
    }
  }
  return {
    grid: new BufferAttribute(positions, 3),
    index: new BufferAttribute(indices, 1),
    rings, apronStart,
  }
}
