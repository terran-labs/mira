import type * as THREE from 'three/webgpu'
import { Mesh, type V3 } from './kit'

/**
 * The flight wings: a broad swept planform, nearly flat, that LoadedBuggySkin scales open and
 * flexes vertex by vertex (wingVertexMira) and draws as a force field. Each half is a low
 * faceted roof: a bevelled rim rising a few centimetres from the outline, then two roof
 * planes meeting along a ridge that runs from the root out toward the tip, with a spine down
 * the centre line ahead of it. Top surface only; the force field draws both sides.
 *
 * Frame: the game's (+X right, +Y up, -Z forward), both halves, as LoadedBuggySkin holds them
 * after its quarter turn and mirror. Plan coordinates (x, z) in metres.
 */
export const WINGS = {
  /** Root chord on the centre line: leading and trailing ends. */
  rootFront: -5.33, rootBack: 5.21,
  /** Straight leading edge from the root to the start of the tip. */
  tipFrontX: 6.59, tipFrontZ: -1.27,
  /** Trailing edge: swept forward from the root to a kink, then straight out to the tip. */
  kinkX: 3.70, kinkZ: 3.64, tipBackX: 6.62, tipBackZ: 3.66,
  /**
   * Blunt tip: its furthest reach and where along the chord that is, then two shoulders either
   * side of it, this far out and this far either side. The tip is not centred between the
   * corners: it sits toward the trailing edge.
   */
  span: 7.97, tipZ: 1.418, shoulderX: 7.80, shoulderHalf: 1.36,
  /** Rim bevel: inset in plan and rise. */
  bevel: .13, rise: .073,
  /** Roof ridge: where it leaves the centre line, a middle point, its outer end, and its height. */
  ridgeRootZ: .56, ridgeMidX: 4.05, ridgeMidZ: .74, ridgeTipX: 6.05, ridgeTipZ: 1.29, ridge: .3,
  /** Spine on the centre line ahead of the ridge: forward end and its height. */
  spineZ: -3.83, spine: .19,
}

/**
 * Cockpit clearance cutout in plan (metres, game frame +X right, -Z forward, #2115).
 * Strictly encloses both the cockpit tub opening (|x| <= 0.40, z in [-0.64, +0.68], floor y = 0.202)
 * and the transparent canopy footprint (|x| <= 0.515, z in [-0.832, +0.98]), while every cutout
 * boundary stays buried inside the opaque side-pod, hood and rear-deck hull (|x| <= 0.72..0.95).
 * The 0.62 m half-width also ensures that under non-scan scale deployment (x * open, y * open),
 * whenever y * open >= 0.202 (open >= 0.68), |x * open| >= 0.42 m stays outside the tub wall.
 */
export const WING_COCKPIT_CUTOUT = {
  halfWidth: .62,
  frontZ: -.85,
  backZ: 1.0,
} as const

/** Half outline in plan, from the root's trailing end round the tip to the root's leading end. */
function outline(w = WINGS): [number, number][] {
  const tip: [number, number][] = [[w.shoulderX, w.tipZ + w.shoulderHalf], [w.span, w.tipZ], [w.shoulderX, w.tipZ - w.shoulderHalf]]
  return [[0, w.rootBack], [w.kinkX, w.kinkZ], [w.tipBackX, w.tipBackZ], ...tip, [w.tipFrontX, w.tipFrontZ], [w.tipFrontX / 2, w.rootFront + (w.tipFrontZ - w.rootFront) / 2], [0, w.rootFront]]
}

/** True when a right-half (x >= 0) vertex lies strictly inside the cockpit cutout box. */
function inRightCutout(v: V3): boolean {
  const { halfWidth, frontZ, backZ } = WING_COCKPIT_CUTOUT
  return v[0] < halfWidth - 1e-7 && v[2] > frontZ + 1e-7 && v[2] < backZ - 1e-7
}

/** True when 2D point `(px, pz)` lies inside or on triangle `(a, b, c)` in XZ. */
function pointInTriXZ(px: number, pz: number, a: V3, b: V3, c: V3): boolean {
  const d1 = (b[0] - a[0]) * (pz - a[2]) - (b[2] - a[2]) * (px - a[0])
  const d2 = (c[0] - b[0]) * (pz - b[2]) - (c[2] - b[2]) * (px - b[0])
  const d3 = (a[0] - c[0]) * (pz - c[2]) - (a[2] - c[2]) * (px - c[0])
  return !((d1 < -1e-9 || d2 < -1e-9 || d3 < -1e-9) && (d1 > 1e-9 || d2 > 1e-9 || d3 > 1e-9))
}

/** Linearly interpolate triangle Y height at `(qx, qz)` in XZ. */
function interpTriY(qx: number, qz: number, a: V3, b: V3, c: V3): number {
  const det = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2])
  const l1 = ((b[2] - c[2]) * (qx - c[0]) + (c[0] - b[0]) * (qz - c[2])) / det
  const l2 = ((c[2] - a[2]) * (qx - c[0]) + (a[0] - c[0]) * (qz - c[2])) / det
  return l1 * a[1] + l2 * b[1] + (1 - l1 - l2) * c[1]
}

/** First exit point of segment `pin -> pout` leaving `[0, halfWidth] x [frontZ, backZ]`. */
function rayExitCutout(pin: V3, pout: V3): V3 {
  const { halfWidth, frontZ, backZ } = WING_COCKPIT_CUTOUT
  const dx = pout[0] - pin[0], dy = pout[1] - pin[1], dz = pout[2] - pin[2]
  let t = 1
  if (dx > 1e-9) { const tx = (halfWidth - pin[0]) / dx; if (tx >= 0 && tx < t) t = tx }
  if (dz > 1e-9) { const tb = (backZ - pin[2]) / dz; if (tb >= 0 && tb < t) t = tb }
  if (dz < -1e-9) { const tf = (frontZ - pin[2]) / dz; if (tf >= 0 && tf < t) t = tf }
  return [pin[0] + dx * t, pin[1] + dy * t, pin[2] + dz * t]
}

/**
 * Subtract `[0, halfWidth] x [frontZ, backZ]` from a right-half wing triangle without splitting
 * outer edges, adding only +6 triangles per half-wing (keeping LOD0 within its 12,000-tri budget)
 * while matching every shared interior edge with zero T-junctions (#2115).
 */
function clipRightWingTriOutsideCutout(tri: [V3, V3, V3], out: [V3, V3, V3][]): void {
  const [a, b, c] = tri
  const inA = inRightCutout(a), inB = inRightCutout(b), inC = inRightCutout(c)
  if (!inA && !inB && !inC) { out.push(tri); return }
  const verts = [a, b, c]
  const k = inA ? 0 : inB ? 1 : 2
  const vIn = verts[k], v1 = verts[(k + 1) % 3], v2 = verts[(k + 2) % 3]
  const e1 = rayExitCutout(vIn, v1)
  const e2 = rayExitCutout(vIn, v2)
  const { halfWidth, frontZ, backZ } = WING_COCKPIT_CUTOUT
  let corner: V3 | undefined
  for (const [cx, cz] of [[halfWidth, frontZ], [halfWidth, backZ]] as const) {
    if (!pointInTriXZ(cx, cz, a, b, c)) continue
    if (Math.hypot(cx - e1[0], cz - e1[2]) > 1e-6 && Math.hypot(cx - e2[0], cz - e2[2]) > 1e-6) {
      corner = [cx, interpTriY(cx, cz, a, b, c), cz]
      break
    }
  }
  if (corner) {
    out.push([corner, e1, v1], [corner, v1, v2], [corner, v2, e2])
  } else {
    out.push([e1, v1, v2], [e1, v2, e2])
  }
}

export function buildWings(detail: 0 | 1 | 2): { part: 'wings'; role: string; geometry: THREE.BufferGeometry }[] {
  void detail // 35 triangles a side after cockpit cutout: every level uses the same wing.
  const w = WINGS, rim = outline(w), n = rim.length
  // Inset ring: each point moved inward along the outline's averaged normal; root points stay on the centre line.
  const insetX = new Float64Array(n), insetZ = new Float64Array(n)
  for (let k = 0; k < n; k++) {
    const [x, z] = rim[k]
    const [px, pz] = rim[k > 0 ? k - 1 : 0]
    const [nx, nz] = rim[k + 1 < n ? k + 1 : n - 1]
    let dx = nz - pz, dz = -(nx - px)
    const l = Math.sqrt(dx * dx + dz * dz) || 1
    dx /= l; dz /= l
    // The outline runs clockwise seen from above, so (dz, -dx) rotated points inward; check by the centre.
    if (dx * (3 - x) - dz * z < 0) { dx = -dx; dz = -dz }
    if (x === 0) {
      insetX[k] = 0
      insetZ[k] = z + (z < 0 ? w.bevel : z > 0 ? -w.bevel : 0)
    } else {
      insetX[k] = x + dx * w.bevel
      insetZ[k] = z + dz * w.bevel
    }
  }
  const ridge: V3[] = [[0, w.ridge * .96, w.ridgeRootZ], [w.ridgeMidX, w.ridge, w.ridgeMidZ], [w.ridgeTipX, w.ridge * .98, w.ridgeTipZ]]
  const spine: V3 = [0, w.spine, w.spineZ]

  // Build the right half (x >= 0) first with upward winding, then clip out the cockpit opening
  // and mirror cleanly to the left half so neither wing enters the visible cockpit tub (#2115).
  const base = new Mesh()
  const bp = base.p
  const r0 = new Array<number>(n), r1 = new Array<number>(n)
  for (let k = 0; k < n; k++) {
    r0[k] = base.vert(rim[k][0], 0, rim[k][1])
    r1[k] = base.vert(insetX[k], w.rise, insetZ[k])
  }
  for (let k = 0; k + 1 < n; k++) base.quad(r0[k], r0[k + 1], r1[k + 1], r1[k])
  // Roof: zip the inset ring against the ridge as the ring sees it going round (root, out to
  // the tip, back to the root, then forward along the spine), always taking the shorter diagonal.
  const rp0 = base.vert(ridge[0][0], ridge[0][1], ridge[0][2])
  const rp1 = base.vert(ridge[1][0], ridge[1][1], ridge[1][2])
  const rp2 = base.vert(ridge[2][0], ridge[2][1], ridge[2][2])
  const sp = base.vert(spine[0], spine[1], spine[2])
  const seq = [rp0, rp1, rp2, rp1, rp0, sp]
  let i = 0, j = 0
  while (i < n - 1 || j < seq.length - 1) {
    let ringNext = false
    if (i < n - 1) {
      if (j === seq.length - 1) {
        ringNext = true
      } else {
        const a1 = r1[i + 1] * 3, b1 = seq[j] * 3
        const d1x = bp[a1] - bp[b1], d1z = bp[a1 + 2] - bp[b1 + 2]
        const a2 = r1[i] * 3, b2 = seq[j + 1] * 3
        const d2x = bp[a2] - bp[b2], d2z = bp[a2 + 2] - bp[b2 + 2]
        ringNext = d1x * d1x + d1z * d1z < d2x * d2x + d2z * d2z
      }
    }
    if (ringNext) { base.tri(r1[i], r1[i + 1], seq[j]); i++ } else { base.tri(r1[i], seq[j + 1], seq[j]); j++ }
  }
  let up = 0
  const bi = base.i
  for (let t = 0; t < bi.length; t += 3) {
    const a = bi[t] * 3, b = bi[t + 1] * 3, c = bi[t + 2] * 3
    up += (bp[b + 2] - bp[a + 2]) * (bp[c] - bp[a]) - (bp[b] - bp[a]) * (bp[c + 2] - bp[a + 2])
  }
  if (up < 0) base.flip(0)

  const clippedRight: [V3, V3, V3][] = []
  for (let t = 0; t < bi.length; t += 3) {
    const a = bi[t] * 3, b = bi[t + 1] * 3, c = bi[t + 2] * 3
    clipRightWingTriOutsideCutout(
      [[bp[a], bp[a + 1], bp[a + 2]], [bp[b], bp[b + 1], bp[b + 2]], [bp[c], bp[c + 1], bp[c + 2]]],
      clippedRight,
    )
  }

  const m = new Mesh()
  for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
    const side = sideIdx === 0 ? 1 : -1
    const welded = new Map<string, number>()
    const addVert = (v: V3): number => {
      const x = side * v[0], y = v[1], z = v[2]
      const key = `${Math.round(x * 1e5)},${Math.round(y * 1e5)},${Math.round(z * 1e5)}`
      let idx = welded.get(key)
      if (idx === undefined) {
        idx = m.vert(x, y, z)
        welded.set(key, idx)
      }
      return idx
    }
    for (let t = 0; t < clippedRight.length; t++) {
      const [a, b, c] = clippedRight[t]
      const ia = addVert(a), ib = addVert(b), ic = addVert(c)
      if (side > 0) m.tri(ia, ib, ic)
      else m.tri(ia, ic, ib)
    }
  }
  return [{ part: 'wings', role: 'canopy', geometry: m.geometry() }]
}

export const WINGS_NUMBERS = Object.keys(WINGS).length
