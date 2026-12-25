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
  /**
   * With `cells` asked for: the lattice cell each vertex was placed in, `(z * (ny - 1) + y) * (nx - 1) + x`.
   * A vertex's position can sit on a cell's far face, so its cell cannot be read back from the position.
   */
  cells?: Int32Array
}

export interface SurfaceNetsOptions {
  /** Return each vertex's lattice cell in `NetMesh.cells`. */
  cells?: boolean
  /**
   * Split the quads round upright lattice edges along the diagonal from (x - 1, z) to (x, z - 1): the
   * terrain's own split of a grid cell (mesh.ts, sampler.ts), so a quad lying on the ground folds as the
   * ground does (#817). The winding is unchanged.
   */
  terrainDiagonal?: boolean
}

export interface SurfaceNetsStepper {
  /** Advance meshing up to `budgetMs` milliseconds; returns the finished mesh once complete, else null. */
  step(budgetMs: number): NetMesh | null
  /** Run all remaining slices synchronously and return the finished mesh. */
  finish(): NetMesh
}

/**
 * Create an incremental Surface Nets mesher whose output is bit-identical to `surfaceNets()`,
 * allowing distant non-urgent caverns to slice meshing across frames without main-thread stalls (#408).
 */
export function createSurfaceNetsStepper(field: Float32Array, nx: number, ny: number, nz: number, options: SurfaceNetsOptions = {}): SurfaceNetsStepper {
  const cx = nx - 1, cy = ny - 1, cz = nz - 1
  const cellVertex = new Int32Array(cx * cy * cz).fill(-1)
  const positions: number[] = []
  const indices: number[] = []
  const cells: number[] | null = options.cells ? [] : null
  const terrainDiagonal = options.terrainDiagonal === true
  const sy = nx, sz = nx * ny
  const sy1 = sy + 1, sz1 = sz + 1, szSy = sz + sy, szSy1 = sz + sy + 1
  let vertCount = 0
  let pass: 0 | 1 | 2 = 0
  let zCursor = 0
  let result: NetMesh | null = null

  const step = (budgetMs: number): NetMesh | null => {
    if (result) return result
    const deadline = budgetMs === Infinity ? Infinity : performance.now() + budgetMs
    if (pass === 0) {
      for (; zCursor < cz; zCursor++) {
        const z = zCursor
        const zField = z * ny
        const zCell = z * cy
        for (let y = 0; y < cy; y++) {
          let i = (zField + y) * nx
          const cellRow = (zCell + y) * cx
          // Prime the left-hand face at x = 0 and slide the 4 right-hand corners across x (-50% array loads).
          let c0 = field[i], s0 = c0 > 0 ? 1 : 0
          let c2 = field[i + sy], s2 = c2 > 0 ? 1 : 0
          let c4 = field[i + sz], s4 = c4 > 0 ? 1 : 0
          let c6 = field[i + szSy], s6 = c6 > 0 ? 1 : 0
          for (let x = 0; x < cx; x++, i++) {
            const c1 = field[i + 1], s1 = c1 > 0 ? 1 : 0
            const c3 = field[i + sy1], s3 = c3 > 0 ? 1 : 0
            const c5 = field[i + sz1], s5 = c5 > 0 ? 1 : 0
            const c7 = field[i + szSy1], s7 = c7 > 0 ? 1 : 0
            const solidCount = s0 + s1 + s2 + s3 + s4 + s5 + s6 + s7
            if (solidCount !== 0 && solidCount !== 8) {
              // Mean of the crossings on the twelve edges.
              let px = 0, py = 0, pz = 0, count = 0
              if (s0 !== s1) { px += c0 / (c0 - c1); count++ }
              if (s2 !== s3) { px += c2 / (c2 - c3); py += 1; count++ }
              if (s4 !== s5) { px += c4 / (c4 - c5); pz += 1; count++ }
              if (s6 !== s7) { px += c6 / (c6 - c7); py += 1; pz += 1; count++ }
              if (s0 !== s2) { py += c0 / (c0 - c2); count++ }
              if (s1 !== s3) { px += 1; py += c1 / (c1 - c3); count++ }
              if (s4 !== s6) { py += c4 / (c4 - c6); pz += 1; count++ }
              if (s5 !== s7) { px += 1; py += c5 / (c5 - c7); pz += 1; count++ }
              if (s0 !== s4) { pz += c0 / (c0 - c4); count++ }
              if (s1 !== s5) { px += 1; pz += c1 / (c1 - c5); count++ }
              if (s2 !== s6) { py += 1; pz += c2 / (c2 - c6); count++ }
              if (s3 !== s7) { px += 1; py += 1; pz += c3 / (c3 - c7); count++ }
              cellVertex[cellRow + x] = vertCount++
              if (cells) cells.push(cellRow + x)
              const invCount = 1 / count
              positions.push(x + px * invCount, y + py * invCount, z + pz * invCount)
            }
            c0 = c1; s0 = s1; c2 = c3; s2 = s3; c4 = c5; s4 = s5; c6 = c7; s6 = s7
          }
        }
        if (deadline !== Infinity && (zCursor & 3) === 3 && performance.now() >= deadline) {
          zCursor++
          return null
        }
      }
      pass = 1
      zCursor = 0
      if (deadline !== Infinity && performance.now() >= deadline) return null
    }

    // One quad for every lattice edge the surface crosses, joining the four cells round it.
    if (pass === 1) {
      for (; zCursor < nz; zCursor++) {
        const z = zCursor
        const zField = z * ny
        const zLessCz = z < cz
        const zMid = z > 0 && zLessCz
        const cZ = z * cy
        const cZm1 = (z - 1) * cy
        for (let y = 0; y < ny; y++) {
          const yLessCy = y < cy
          const yMid = y > 0 && yLessCy
          const canX = yMid && zMid
          const canY = yLessCy && zMid
          const canZ = zLessCz && yMid
          if (!canX && !canY && !canZ) continue
          let i = (zField + y) * nx
          const rZY = (cZ + y) * cx
          const rZYm1 = (cZ + y - 1) * cx
          const rZm1Y = (cZm1 + y) * cx
          const rZm1Ym1 = (cZm1 + y - 1) * cx
          for (let x = 0; x < cx; x++, i++) {
            const solid = field[i] > 0
            // Edge along +x: cells differ in y and z.
            if (canX && solid !== (field[i + 1] > 0)) {
              const a = cellVertex[rZm1Ym1 + x]
              const b = cellVertex[rZm1Y + x]
              const c = cellVertex[rZY + x]
              const d = cellVertex[rZYm1 + x]
              if (a >= 0 && b >= 0 && c >= 0 && d >= 0) {
                if (!solid) indices.push(a, c, b, a, d, c)
                else indices.push(a, b, c, a, c, d)
              }
            }
            if (x > 0) {
              // Edge along +y: cells differ in z and x.
              if (canY && solid !== (field[i + sy] > 0)) {
                const a = cellVertex[rZm1Y + x - 1]
                const b = cellVertex[rZY + x - 1]
                const c = cellVertex[rZY + x]
                const d = cellVertex[rZm1Y + x]
                if (a >= 0 && b >= 0 && c >= 0 && d >= 0) {
                  if (terrainDiagonal) {
                    if (!solid) indices.push(a, d, b, b, d, c)
                    else indices.push(a, b, d, b, c, d)
                  } else if (!solid) indices.push(a, c, b, a, d, c)
                  else indices.push(a, b, c, a, c, d)
                }
              }
              // Edge along +z: cells differ in x and y.
              if (canZ && solid !== (field[i + sz] > 0)) {
                const a = cellVertex[rZYm1 + x - 1]
                const b = cellVertex[rZYm1 + x]
                const c = cellVertex[rZY + x]
                const d = cellVertex[rZY + x - 1]
                if (a >= 0 && b >= 0 && c >= 0 && d >= 0) {
                  if (!solid) indices.push(a, c, b, a, d, c)
                  else indices.push(a, b, c, a, c, d)
                }
              }
            }
          }
        }
        if (deadline !== Infinity && (zCursor & 3) === 3 && performance.now() >= deadline) {
          zCursor++
          return null
        }
      }
      pass = 2
      result = { positions: new Float32Array(positions), indices: new Uint32Array(indices), cells: cells ? Int32Array.from(cells) : undefined }
    }
    return result
  }

  return {
    step,
    finish: () => step(Infinity)!,
  }
}

/**
 * Mesh the zero level of `field`, sampled on an `nx` x `ny` x `nz` lattice with
 * `field[(z * ny + y) * nx + x]`. Positive is solid, negative is air. The surface is left
 * open where it leaves the lattice.
 */
export function surfaceNets(field: Float32Array, nx: number, ny: number, nz: number, options: SurfaceNetsOptions = {}): NetMesh {
  return createSurfaceNetsStepper(field, nx, ny, nz, options).finish()
}

/** Trilinear read of a block of samples at a position in grid units, held to the block (`max` just inside it; `sy`, `sz` the strides). */
export function sampleField(
  field: Float32Array, nx: number, ny: number,
  maxX: number, maxY: number, maxZ: number, sy: number, sz: number,
  px: number, py: number, pz: number,
): number {
  px = !Number.isFinite(px) || px < 0 ? 0 : px > maxX ? maxX : px
  py = !Number.isFinite(py) || py < 0 ? 0 : py > maxY ? maxY : py
  pz = !Number.isFinite(pz) || pz < 0 ? 0 : pz > maxZ ? maxZ : pz
  const x0 = px | 0, y0 = py | 0, z0 = pz | 0
  const fx = px - x0, fy = py - y0, fz = pz - z0
  const i = (z0 * ny + y0) * nx + x0
  const a = field[i] + (field[i + 1] - field[i]) * fx
  const b = field[i + sy] + (field[i + sy + 1] - field[i + sy]) * fx
  const c = field[i + sz] + (field[i + sz + 1] - field[i + sz]) * fx
  const d = field[i + sz + sy] + (field[i + sz + sy + 1] - field[i + sz + sy]) * fx
  const lo = a + (b - a) * fy, hi = c + (d - c) * fy
  return lo + (hi - lo) * fz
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
  const maxX = nx - 1.001, maxY = ny - 1.001, maxZ = nz - 1.001
  const sy = nx, sz = nx * ny
  const e = 0.75
  const gx = sampleField(field, nx, ny, maxX, maxY, maxZ, sy, sz, x + e, y, z) - sampleField(field, nx, ny, maxX, maxY, maxZ, sy, sz, x - e, y, z)
  const gy = sampleField(field, nx, ny, maxX, maxY, maxZ, sy, sz, x, y + e, z) - sampleField(field, nx, ny, maxX, maxY, maxZ, sy, sz, x, y - e, z)
  const gz = sampleField(field, nx, ny, maxX, maxY, maxZ, sy, sz, x, y, z + e) - sampleField(field, nx, ny, maxX, maxY, maxZ, sy, sz, x, y, z - e)
  const l = Math.sqrt(gx * gx + gy * gy + gz * gz)
  if (!Number.isFinite(l) || l < 1e-9) { out.x = 0; out.y = -1; out.z = 0; return out }
  const invL = 1 / l
  out.x = gx * invL; out.y = gy * invL; out.z = gz * invL
  return out
}
