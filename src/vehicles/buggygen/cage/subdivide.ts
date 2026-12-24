// Loop subdivision of a triangle cage with sharp (crease) edges. No dependencies.
//
// One step splits every triangle into four. Smooth edges and vertices follow Loop's rules;
// crease edges (tagged, open boundary, non-manifold, or between two faces of different role)
// follow the curve rules, so lamp borders, openings and folds stay crisp. A vertex with two
// crease edges slides along them; a vertex with three or more is a corner and stays put.
//
// Each step is expressed as a stencil: every new vertex is a weighted sum of old vertices.
// The game applies the stencil to positions; the offline fitter composes stencils into one
// linear map from cage points to the subdivided surface and solves for the cage.

export interface Cage {
  /** xyz per vertex, metres, game frame. */
  positions: ArrayLike<number>
  /** Three vertex indices per triangle, counter clockwise seen from outside. */
  faces: ArrayLike<number>
  /** One small integer per triangle: the role index. */
  tags: ArrayLike<number>
  /** Pairs of vertex indices whose edge is sharp. Role borders and open edges are sharp anyway. */
  creases: ArrayLike<number>
  /** Optional semi-sharpness per crease pair (subdivision steps it stays sharp); absent is fully sharp. */
  sharpness?: ArrayLike<number>
}

/** Sparse rows: new vertex i is sum over k in [start[i], start[i+1]) of weight[k] * old[index[k]]. */
export interface Stencil { start: Uint32Array; index: Uint32Array; weight: Float32Array; rows: number; cols: number }

export interface Step { stencil: Stencil; faces: Uint32Array; tags: Uint8Array; creases: Uint32Array; sharpness?: Float32Array }

const nextPow2 = (v: number): number => {
  let p = 64
  while (p < v) p <<= 1
  return p
}

interface EdgeTable {
  edgeCount: number
  ea: Uint32Array
  eb: Uint32Array
  opp0?: Int32Array
  opp1?: Int32Array
  faceEdges?: Uint32Array
  sharp: Float64Array
}

/** Build unique unordered edges + sharpness via a flat open-addressed typed-array hash table. */
function buildEdges(
  faces: ArrayLike<number>,
  tags: ArrayLike<number>,
  creases: ArrayLike<number>,
  sharpness: ArrayLike<number> | undefined,
  needFullTopology: boolean,
): EdgeTable {
  const faceCount = faces.length / 3
  const maxEdges = faceCount * 3
  const cap = nextPow2(maxEdges * 2)
  const mask = cap - 1
  const htA = new Int32Array(cap).fill(-1)
  const htB = new Int32Array(cap)
  const htId = new Int32Array(cap)

  const ea = new Uint32Array(maxEdges)
  const eb = new Uint32Array(maxEdges)
  const face0 = new Int32Array(maxEdges)
  const sharp = new Float64Array(maxEdges)
  const opp0 = needFullTopology ? new Int32Array(maxEdges) : undefined
  const opp1 = needFullTopology ? new Int32Array(maxEdges).fill(-1) : undefined
  const faceEdges = needFullTopology ? new Uint32Array(maxEdges) : undefined
  const seen = needFullTopology ? undefined : new Uint8Array(maxEdges)

  let edgeCount = 0
  for (let f = 0; f < faceCount; f++) {
    const f3 = f * 3
    const v0 = faces[f3], v1 = faces[f3 + 1], v2 = faces[f3 + 2]
    for (let c = 0; c < 3; c++) {
      const a = c === 0 ? v0 : c === 1 ? v1 : v2
      const b = c === 0 ? v1 : c === 1 ? v2 : v0
      const u = a < b ? a : b
      const v = a < b ? b : a
      let slot = (Math.imul(u, 73856093) ^ Math.imul(v, 19349663)) & mask
      let e = -1
      while (true) {
        const ka = htA[slot]
        if (ka === -1) {
          e = edgeCount++
          htA[slot] = u
          htB[slot] = v
          htId[slot] = e
          ea[e] = a
          eb[e] = b
          face0[e] = f
          if (needFullTopology) {
            opp0![e] = c === 0 ? v2 : c === 1 ? v0 : v1
          } else {
            seen![e] = 1
          }
          break
        }
        if (ka === u && htB[slot] === v) {
          e = htId[slot]
          if (needFullTopology) {
            if (opp1![e] === -1) {
              opp1![e] = c === 0 ? v2 : c === 1 ? v0 : v1
              if (tags[face0[e]] !== tags[f]) sharp[e] = Infinity
            } else {
              sharp[e] = Infinity // a third face: non-manifold, keep it crisp
            }
          } else {
            const sc = seen![e]
            if (sc === 1) {
              seen![e] = 2
              if (tags[face0[e]] !== tags[f]) sharp[e] = Infinity
            } else {
              sharp[e] = Infinity
            }
          }
          break
        }
        slot = (slot + 1) & mask
      }
      if (needFullTopology) faceEdges![f3 + c] = e
    }
  }

  if (needFullTopology) {
    for (let e = 0; e < edgeCount; e++) if (opp1![e] === -1) sharp[e] = Infinity
  } else {
    for (let e = 0; e < edgeCount; e++) if (seen![e] === 1) sharp[e] = Infinity
  }

  for (let i = 0; i < creases.length; i += 2) {
    const a = creases[i], b = creases[i + 1]
    const u = a < b ? a : b
    const v = a < b ? b : a
    let slot = (Math.imul(u, 73856093) ^ Math.imul(v, 19349663)) & mask
    while (true) {
      const ka = htA[slot]
      if (ka === -1) break
      if (ka === u && htB[slot] === v) {
        const e = htId[slot]
        const s = sharpness ? sharpness[i >> 1] : Infinity
        if (s > sharp[e]) sharp[e] = s
        break
      }
      slot = (slot + 1) & mask
    }
  }

  return { edgeCount, ea, eb, opp0, opp1, faceEdges, sharp }
}

/**
 * Direct Loop limit projection onto `Float32Array` positions without allocating a sparse
 * `Stencil`, CSR vertex ring, or topology copies. Matches `applyStencil(loopStep(..., true).stencil, positions)`.
 */
function applyLimitPositions(
  positions: Float32Array,
  faces: ArrayLike<number>,
  tags: ArrayLike<number>,
  creases: ArrayLike<number>,
  sharpness?: ArrayLike<number>,
): Float32Array {
  const n = positions.length / 3
  const { edgeCount, ea, eb, sharp } = buildEdges(faces, tags, creases, sharpness, false)
  const ringCount = new Uint32Array(n)
  const sharpCount = new Uint32Array(n)
  const sharpSum = new Float64Array(n)
  const nbrSum = new Float64Array(n * 3)
  const sharpNbrSum = new Float64Array(n * 3)

  for (let e = 0; e < edgeCount; e++) {
    const va = ea[e], vb = eb[e]
    const va3 = va * 3, vb3 = vb * 3
    const ax = positions[va3], ay = positions[va3 + 1], az = positions[va3 + 2]
    const bx = positions[vb3], by = positions[vb3 + 1], bz = positions[vb3 + 2]
    ringCount[va]++; ringCount[vb]++
    nbrSum[va3] += bx; nbrSum[va3 + 1] += by; nbrSum[va3 + 2] += bz
    nbrSum[vb3] += ax; nbrSum[vb3 + 1] += ay; nbrSum[vb3 + 2] += az
    const se = sharp[e]
    if (se > 0) {
      const clamped = se < 1e3 ? se : 1e3
      sharpCount[va]++; sharpSum[va] += clamped
      sharpCount[vb]++; sharpSum[vb] += clamped
      sharpNbrSum[va3] += bx; sharpNbrSum[va3 + 1] += by; sharpNbrSum[va3 + 2] += bz
      sharpNbrSum[vb3] += ax; sharpNbrSum[vb3 + 1] += ay; sharpNbrSum[vb3 + 2] += az
    }
  }

  const out = new Float32Array(n * 3)
  const twoThirds = 2 / 3
  const oneSixth = 1 / 6
  for (let v = 0; v < n; v++) {
    const v3 = v * 3
    const k = ringCount[v]
    const px = positions[v3], py = positions[v3 + 1], pz = positions[v3 + 2]
    if (k === 0) {
      out[v3] = px; out[v3 + 1] = py; out[v3 + 2] = pz
      continue
    }
    const s = sharpCount[v]
    if (s < 2) {
      const beta = k === 3 ? 3 / 16 : 3 / (8 * k)
      const wl = 1 / (3 / (8 * beta) + k)
      const selfW = 1 - k * wl
      out[v3] = selfW * px + wl * nbrSum[v3]
      out[v3 + 1] = selfW * py + wl * nbrSum[v3 + 1]
      out[v3 + 2] = selfW * pz + wl * nbrSum[v3 + 2]
      continue
    }
    const avg = sharpSum[v] / s
    const w = avg < 1 ? avg : 1
    let cx = px, cy = py, cz = pz
    if (s === 2) {
      cx = twoThirds * px + oneSixth * sharpNbrSum[v3]
      cy = twoThirds * py + oneSixth * sharpNbrSum[v3 + 1]
      cz = twoThirds * pz + oneSixth * sharpNbrSum[v3 + 2]
    }
    if (w >= 1) {
      out[v3] = cx; out[v3 + 1] = cy; out[v3 + 2] = cz
    } else {
      const beta = k === 3 ? 3 / 16 : 3 / (8 * k)
      const wl = 1 / (3 / (8 * beta) + k)
      const selfW = 1 - k * wl
      const smx = selfW * px + wl * nbrSum[v3]
      const smy = selfW * py + wl * nbrSum[v3 + 1]
      const smz = selfW * pz + wl * nbrSum[v3 + 2]
      const invW = 1 - w
      out[v3] = w * cx + invW * smx
      out[v3 + 1] = w * cy + invW * smy
      out[v3 + 2] = w * cz + invW * smz
    }
  }
  return out
}

/**
 * The topology of one Loop step and the stencil that places its vertices. With `limit`, the
 * stencil instead moves each vertex to its place on the limit surface (no new vertices), which
 * is what the surface converges to after infinitely many steps: smoother at the same count.
 *
 * `sharpness` gives each crease pair a semi-sharp value (DeRose, Kass and Truong 1998): the
 * crease rules hold for that many steps and blend into the smooth rules over any fraction, so
 * a soft character line can be crisp without looking machined. Creases without a value, role
 * borders, open edges and non-manifold edges are fully sharp.
 */
export function loopStep(vertexCount: number, faces: ArrayLike<number>, tags: ArrayLike<number>, creases: ArrayLike<number>, limit = false, sharpness?: ArrayLike<number>): Step {
  const n = vertexCount, faceCount = faces.length / 3
  const { edgeCount, ea, eb, opp0, opp1, faceEdges, sharp } = buildEdges(faces, tags, creases, sharpness, !limit)
  // Vertex rings: neighbours with the sharpness of the edge to each.
  const ringCount = new Uint32Array(n), sharpCount = new Uint32Array(n), sharpSum = new Float64Array(n)
  for (let e = 0; e < edgeCount; e++) {
    const va = ea[e], vb = eb[e]
    ringCount[va]++; ringCount[vb]++
    const se = sharp[e]
    if (se > 0) {
      const clamped = se < 1e3 ? se : 1e3
      sharpCount[va]++; sharpSum[va] += clamped
      sharpCount[vb]++; sharpSum[vb] += clamped
    }
  }
  const ringStart = new Uint32Array(n + 1)
  for (let v = 0; v < n; v++) ringStart[v + 1] = ringStart[v] + ringCount[v]
  const ring = new Uint32Array(ringStart[n]), ringSharp = new Float64Array(ringStart[n]), fill = ringStart.slice(0, n)
  for (let e = 0; e < edgeCount; e++) {
    const va = ea[e], vb = eb[e], se = sharp[e]
    const fa = fill[va]++, fb = fill[vb]++
    ring[fa] = vb; ringSharp[fa] = se
    ring[fb] = va; ringSharp[fb] = se
  }
  // Stencil rows: old vertices first, then one new vertex per edge. A row may name a vertex
  // twice when two rules blend; the weights add.
  const rowCount = limit ? n : n + edgeCount
  const maxNnz = (ringStart[n] + n) * 2 + (limit ? 0 : edgeCount * 6)
  const start = new Uint32Array(rowCount + 1)
  const indexBuf = new Uint32Array(maxNnz)
  const weightBuf = new Float32Array(maxNnz)
  let nnz = 0
  const push = (i: number, w: number) => {
    if (w) {
      indexBuf[nnz] = i
      weightBuf[nnz] = w
      nnz++
    }
  }
  const smooth = (v: number, scale: number) => {
    const k = ringCount[v], beta = k === 3 ? 3 / 16 : 3 / (8 * k)
    const w = limit ? 1 / (3 / (8 * beta) + k) : beta
    push(v, scale * (1 - k * w))
    const sw = scale * w
    for (let r = ringStart[v], end = ringStart[v + 1]; r < end; r++) push(ring[r], sw)
  }
  const crease = (v: number, scale: number) => {
    push(v, scale * (limit ? 2 / 3 : .75))
    const sw = scale * (limit ? 1 / 6 : .125)
    for (let r = ringStart[v], end = ringStart[v + 1]; r < end; r++) if (ringSharp[r] > 0) push(ring[r], sw)
  }
  for (let v = 0; v < n; v++) {
    const k = ringCount[v], s = sharpCount[v], w = s ? Math.min(1, sharpSum[v] / s) : 0
    if (k === 0) push(v, 1)
    else if (s < 2) smooth(v, 1)
    else {
      if (s === 2) crease(v, w); else push(v, w)
      smooth(v, 1 - w)
    }
    start[v + 1] = nnz
  }
  if (limit) {
    return {
      stencil: { start, index: indexBuf.slice(0, nnz), weight: weightBuf.slice(0, nnz), rows: n, cols: n },
      faces: Uint32Array.from(faces), tags: Uint8Array.from(tags), creases: Uint32Array.from(creases),
      sharpness: sharpness ? Float32Array.from(sharpness) : undefined,
    }
  }
  for (let e = 0; e < edgeCount; e++) {
    const w = Math.min(1, sharp[e])
    const a = ea[e], b = eb[e]
    push(a, .5 * w); push(b, .5 * w)
    if (w < 1) {
      const invW = 1 - w
      push(a, .375 * invW); push(b, .375 * invW); push(opp0![e], .125 * invW); push(opp1![e], .125 * invW)
    }
    start[n + e + 1] = nnz
  }
  // Four children per face; children inherit the role.
  const outFaces = new Uint32Array(faceCount * 12), outTags = new Uint8Array(faceCount * 4)
  const fe = faceEdges!
  for (let f = 0; f < faceCount; f++) {
    const f3 = f * 3, o = f * 12, t4 = f * 4
    const a = faces[f3], b = faces[f3 + 1], c = faces[f3 + 2]
    const ab = n + fe[f3], bc = n + fe[f3 + 1], ca = n + fe[f3 + 2]
    outFaces[o] = a; outFaces[o + 1] = ab; outFaces[o + 2] = ca
    outFaces[o + 3] = ab; outFaces[o + 4] = b; outFaces[o + 5] = bc
    outFaces[o + 6] = ca; outFaces[o + 7] = bc; outFaces[o + 8] = c
    outFaces[o + 9] = ab; outFaces[o + 10] = bc; outFaces[o + 11] = ca
    const tag = tags[f]
    outTags[t4] = tag; outTags[t4 + 1] = tag; outTags[t4 + 2] = tag; outTags[t4 + 3] = tag
  }
  // Each crease edge becomes two crease edges through its new midpoint, one step less sharp;
  // role borders and open edges are found again from the topology.
  let sharpEdgeCount = 0
  for (let e = 0; e < edgeCount; e++) if (sharp[e] > 1) sharpEdgeCount++
  const outCreases = new Uint32Array(sharpEdgeCount * 4)
  const outSharp = new Float32Array(sharpEdgeCount * 2)
  let ci = 0, si = 0
  for (let e = 0; e < edgeCount; e++) {
    if (sharp[e] > 1) {
      const mid = n + e, nextSharp = sharp[e] - 1
      outCreases[ci++] = ea[e]; outCreases[ci++] = mid
      outCreases[ci++] = mid; outCreases[ci++] = eb[e]
      outSharp[si++] = nextSharp; outSharp[si++] = nextSharp
    }
  }
  return {
    stencil: { start, index: indexBuf.slice(0, nnz), weight: weightBuf.slice(0, nnz), rows: rowCount, cols: n },
    faces: outFaces, tags: outTags, creases: outCreases, sharpness: outSharp,
  }
}

/** Applies a stencil to xyz data. */
export function applyStencil(s: Stencil, data: ArrayLike<number>): Float32Array {
  const rows = s.rows, start = s.start, index = s.index, weight = s.weight
  const out = new Float32Array(rows * 3)
  for (let i = 0; i < rows; i++) {
    let x = 0, y = 0, z = 0
    for (let k = start[i], end = start[i + 1]; k < end; k++) {
      const j = index[k] * 3, w = weight[k]
      x += w * data[j]; y += w * data[j + 1]; z += w * data[j + 2]
    }
    const o = i * 3
    out[o] = x; out[o + 1] = y; out[o + 2] = z
  }
  return out
}

/** Subdivides a cage `levels` times; with `limit`, then moves every vertex onto the limit surface. */
export function subdivide(cage: Cage, levels: number, limit = false): { positions: Float32Array; faces: Uint32Array; tags: Uint8Array } {
  let positions: Float32Array = Float32Array.from(cage.positions), faces: Uint32Array = Uint32Array.from(cage.faces)
  let tags: Uint8Array = Uint8Array.from(cage.tags), creases: Uint32Array = Uint32Array.from(cage.creases)
  let sharpness: Float32Array = cage.sharpness ? Float32Array.from(cage.sharpness) : new Float32Array(creases.length >> 1).fill(Infinity)
  for (let l = 0; l < levels; l++) {
    const step = loopStep(positions.length / 3, faces, tags, creases, false, sharpness)
    positions = applyStencil(step.stencil, positions); faces = step.faces; tags = step.tags; creases = step.creases; sharpness = step.sharpness!
  }
  if (limit) positions = applyLimitPositions(positions, faces, tags, creases, sharpness)
  return {positions, faces, tags}
}
