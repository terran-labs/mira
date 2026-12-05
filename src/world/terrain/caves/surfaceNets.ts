/**
 * Smooth surface extraction from a sampled scalar field (naive surface nets).
 *
 * The cave-volume builder's mesher. Where marching cubes cuts every cell into its own
 * triangles, surface nets places one vertex in every cell the surface crosses, at the mean of
 * the crossings on that cell's edges, and joins the vertices of neighbouring cells. The result
 * is one welded skin of evenly sized quads with no slivers, which is what smooth organic rock
 * needs (docs/ART-STYLE.md, section 3): every vertex is shared, so normals are continuous.
 *
 * Pure: no three.js, no Rapier. The same index list feeds the drawn mesh and the collider.
 */

export interface NetMesh {
  /** Vertex positions in grid units (multiply by the voxel size and add the grid origin), xyz. */
  positions: Float32Array
  /** Triangle indices, wound so the front face looks out of the rock, into the air. */
  indices: Uint32Array
}

/**
 * Mesh the zero level of `field`, sampled on an `nx` x `ny` x `nz` lattice with
 * `field[(z * ny + y) * nx + x]`. Positive is solid, negative is air. The surface is left
 * open where it leaves the lattice.
 */
export function surfaceNets(field: Float32Array, nx: number, ny: number, nz: number): NetMesh {
  const cx = nx - 1, cy = ny - 1, cz = nz - 1
  const cellVertex = new Int32Array(cx * cy * cz).fill(-1)
  const positions: number[] = []
  const indices: number[] = []
  const corner = new Float32Array(8)
  const sx = 1, sy = nx, sz = nx * ny

  for (let z = 0; z < cz; z++) {
    for (let y = 0; y < cy; y++) {
      let i = (z * ny + y) * nx
      for (let x = 0; x < cx; x++, i++) {
        corner[0] = field[i]; corner[1] = field[i + sx]
        corner[2] = field[i + sy]; corner[3] = field[i + sy + sx]
        corner[4] = field[i + sz]; corner[5] = field[i + sz + sx]
        corner[6] = field[i + sz + sy]; corner[7] = field[i + sz + sy + sx]
        let mask = 0
        for (let c = 0; c < 8; c++) if (corner[c] > 0) mask |= 1 << c
        if (mask === 0 || mask === 255) continue
        // Mean of the crossings on the twelve edges. Corner c sits at (c & 1, c >> 1 & 1, c >> 2).
        let px = 0, py = 0, pz = 0, count = 0
        for (let a = 0; a < 8; a++) {
          for (let axis = 0; axis < 3; axis++) {
            const bit = 1 << axis
            if (a & bit) continue
            const b = a | bit
            const va = corner[a], vb = corner[b]
            if ((va > 0) === (vb > 0)) continue
            const t = va / (va - vb)
            px += (a & 1) + (axis === 0 ? t : 0)
            py += ((a >> 1) & 1) + (axis === 1 ? t : 0)
            pz += ((a >> 2) & 1) + (axis === 2 ? t : 0)
            count++
          }
        }
        cellVertex[(z * cy + y) * cx + x] = positions.length / 3
        positions.push(x + px / count, y + py / count, z + pz / count)
      }
    }
  }

  // One quad for every lattice edge the surface crosses, joining the four cells round it.
  const cellAt = (x: number, y: number, z: number) => cellVertex[(z * cy + y) * cx + x]
  const quad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return
    if (flip) indices.push(a, c, b, a, d, c)
    else indices.push(a, b, c, a, c, d)
  }
  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const i = (z * ny + y) * nx + x
        const solid = field[i] > 0
        // Edge along +x: cells differ in y and z.
        if (x < cx && y > 0 && y < cy && z > 0 && z < cz && solid !== (field[i + sx] > 0)) {
          quad(cellAt(x, y - 1, z - 1), cellAt(x, y, z - 1), cellAt(x, y, z), cellAt(x, y - 1, z), !solid)
        }
        // Edge along +y: cells differ in z and x.
        if (y < cy && x > 0 && x < cx && z > 0 && z < cz && solid !== (field[i + sy] > 0)) {
          quad(cellAt(x - 1, y, z - 1), cellAt(x - 1, y, z), cellAt(x, y, z), cellAt(x, y, z - 1), !solid)
        }
        // Edge along +z: cells differ in x and y.
        if (z < cz && x > 0 && x < cx && y > 0 && y < cy && solid !== (field[i + sz] > 0)) {
          quad(cellAt(x - 1, y - 1, z), cellAt(x, y - 1, z), cellAt(x, y, z), cellAt(x - 1, y, z), !solid)
        }
      }
    }
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) }
}

/**
 * Unit gradient of the field at a position in grid units, by central differences on the
 * trilinearly interpolated samples: the direction the rock thickens in. A vertex normal is its
 * negative. Smooth wherever the field is, which a face normal is not.
 */
export function fieldGradient(
  field: Float32Array, nx: number, ny: number, nz: number,
  x: number, y: number, z: number, out: { x: number; y: number; z: number },
): { x: number; y: number; z: number } {
  const sample = (px: number, py: number, pz: number): number => {
    px = px < 0 ? 0 : px > nx - 1.001 ? nx - 1.001 : px
    py = py < 0 ? 0 : py > ny - 1.001 ? ny - 1.001 : py
    pz = pz < 0 ? 0 : pz > nz - 1.001 ? nz - 1.001 : pz
    const x0 = Math.floor(px), y0 = Math.floor(py), z0 = Math.floor(pz)
    const fx = px - x0, fy = py - y0, fz = pz - z0
    const i = (z0 * ny + y0) * nx + x0
    const sy = nx, sz = nx * ny
    const a = field[i] + (field[i + 1] - field[i]) * fx
    const b = field[i + sy] + (field[i + sy + 1] - field[i + sy]) * fx
    const c = field[i + sz] + (field[i + sz + 1] - field[i + sz]) * fx
    const d = field[i + sz + sy] + (field[i + sz + sy + 1] - field[i + sz + sy]) * fx
    const lo = a + (b - a) * fy, hi = c + (d - c) * fy
    return lo + (hi - lo) * fz
  }
  const e = 0.75
  const gx = sample(x + e, y, z) - sample(x - e, y, z)
  const gy = sample(x, y + e, z) - sample(x, y - e, z)
  const gz = sample(x, y, z + e) - sample(x, y, z - e)
  const l = Math.sqrt(gx * gx + gy * gy + gz * gz)
  if (l < 1e-9) { out.x = 0; out.y = -1; out.z = 0; return out }
  out.x = gx / l; out.y = gy / l; out.z = gz / l
  return out
}
