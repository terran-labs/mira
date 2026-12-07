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

/** Half outline in plan, from the root's trailing end round the tip to the root's leading end. */
function outline(w = WINGS): [number, number][] {
  const tip: [number, number][] = [[w.shoulderX, w.tipZ + w.shoulderHalf], [w.span, w.tipZ], [w.shoulderX, w.tipZ - w.shoulderHalf]]
  return [[0, w.rootBack], [w.kinkX, w.kinkZ], [w.tipBackX, w.tipBackZ], ...tip, [w.tipFrontX, w.tipFrontZ], [w.tipFrontX / 2, w.rootFront + (w.tipFrontZ - w.rootFront) / 2], [0, w.rootFront]]
}

export function buildWings(detail: 0 | 1 | 2): { part: 'wings'; role: string; geometry: THREE.BufferGeometry }[] {
  void detail // 29 triangles a side already: every level uses the same wing.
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
  const m = new Mesh()
  const mp = m.p
  const r0 = new Array<number>(n), r1 = new Array<number>(n)
  for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
    const side = sideIdx === 0 ? 1 : -1
    for (let k = 0; k < n; k++) {
      r0[k] = m.vert(side * rim[k][0], 0, rim[k][1])
      r1[k] = m.vert(side * insetX[k], w.rise, insetZ[k])
    }
    for (let k = 0; k + 1 < n; k++) m.quad(r0[k], r0[k + 1], r1[k + 1], r1[k])
    // Roof: zip the inset ring against the ridge as the ring sees it going round (root, out to
    // the tip, back to the root, then forward along the spine), always taking the shorter diagonal.
    const rp0 = m.vert(side * ridge[0][0], ridge[0][1], ridge[0][2])
    const rp1 = m.vert(side * ridge[1][0], ridge[1][1], ridge[1][2])
    const rp2 = m.vert(side * ridge[2][0], ridge[2][1], ridge[2][2])
    const sp = m.vert(side * spine[0], spine[1], spine[2])
    const seq = [rp0, rp1, rp2, rp1, rp0, sp]
    let i = 0, j = 0
    while (i < n - 1 || j < seq.length - 1) {
      let ringNext = false
      if (i < n - 1) {
        if (j === seq.length - 1) {
          ringNext = true
        } else {
          const a1 = r1[i + 1] * 3, b1 = seq[j] * 3
          const d1x = mp[a1] - mp[b1], d1z = mp[a1 + 2] - mp[b1 + 2]
          const a2 = r1[i] * 3, b2 = seq[j + 1] * 3
          const d2x = mp[a2] - mp[b2], d2z = mp[a2 + 2] - mp[b2 + 2]
          ringNext = d1x * d1x + d1z * d1z < d2x * d2x + d2z * d2z
        }
      }
      if (ringNext) { m.tri(r1[i], r1[i + 1], seq[j]); i++ } else { m.tri(r1[i], seq[j + 1], seq[j]); j++ }
    }
    // Faces must point up; each half was wound by its walk, so fix them by their normal.
    const from = m.i.length - (n - 1) * 6 - (n - 1 + seq.length - 1) * 3
    let up = 0
    const mi = m.i
    for (let t = from; t < mi.length; t += 3) {
      const a = mi[t] * 3, b = mi[t + 1] * 3, c = mi[t + 2] * 3
      up += (mp[b + 2] - mp[a + 2]) * (mp[c] - mp[a]) - (mp[b] - mp[a]) * (mp[c + 2] - mp[a + 2])
    }
    if (up < 0) m.flip(from)
  }
  return [{ part: 'wings', role: 'canopy', geometry: m.geometry() }]
}

export const WINGS_NUMBERS = Object.keys(WINGS).length
