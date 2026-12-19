/**
 * Sierra (glacial Alpine) undergrowth shapes for the ground cover treadmill (#762): bracken-like
 * ferns and low huckleberry shrubs at grove edges and along the lake's banks, and the needles,
 * twigs and cones lying under the firs. Built from a few numbers at start; no textures.
 *
 * Every shape stays under the cover's height cap (MAX_PLANT_HEIGHT in groundcover.ts), so a
 * shrub here is a knee-high mound, never a bush that reads as a tree. Each has a cheaper far
 * shape drawn past the cover's detail distance, so the distant stands keep their mass at a
 * tenth of the triangles.
 */
import * as THREE from 'three/webgpu'
import { Builder } from './flora'

const C = (hex: number) => new THREE.Color(hex)
/** A repeatable 0..1 sequence for shaping, so geometry is the same on every client. */
const r01 = (i: number, k: number) => (((i * k) % 97) / 97)

/** Fern frond count, leaflet pairs per frond, and their far counterparts. */
export const FERN_SHAPE = { fronds: 6, pairs: 7, farFronds: 5 } as const

/**
 * A fern: arching pinnate fronds from one crown. Each frond rises, arches out and droops at the
 * tip; alternate leaflets taper from the middle toward both ends and fold slightly down.
 */
export function sierraFern(far = false): THREE.BufferGeometry {
  const b = new Builder(0.08)
  const crown = C(0x2c3a20), rachis = C(0x4c6a30), leaf = C(0x557d35), sun = C(0x86a656), old = C(0x8f8a52)
  const fronds = far ? FERN_SHAPE.farFronds : FERN_SHAPE.fronds
  for (let f = 0; f < fronds; f++) {
    const heading = (f / fronds) * Math.PI * 2 + 0.9 * r01(f + 1, 41)
    const dx = Math.cos(heading), dz = Math.sin(heading)
    // Side vector across the frond, level with the ground.
    const sx = -dz, sz = dx
    const reach = 0.36 + 0.14 * r01(f + 2, 53)
    const height = 0.40 + 0.12 * r01(f + 3, 61)
    const spent = f === fronds - 1 && !far
    const on = (t: number) => {
      const y = height * (2 * t - 1.25 * t * t) - 0.03
      return [dx * reach * t, y, dz * reach * t]
    }
    const tipCol = spent ? old : sun
    if (far) {
      // One broad tapered leaf per frond: two triangles, its width the leaflets' span.
      const a = on(0), m = on(0.5), t = on(1)
      const w = 0.085
      const l = [m[0] - sx * w, m[1] - 0.02, m[2] - sz * w], r = [m[0] + sx * w, m[1] - 0.02, m[2] + sz * w]
      b.tri(a, r, l, [crown, leaf, leaf], [0, 0.5, 0.5], 1)
      b.tri(l, r, t, [leaf, leaf, tipCol], [0.5, 0.5, 1], 1)
      continue
    }
    const pairs = FERN_SHAPE.pairs
    for (let i = 0; i < pairs; i++) {
      const t0 = (i + 0.35) / (pairs + 0.6), t1 = (i + 1.35) / (pairs + 0.6)
      const p0 = on(t0), p1 = on(Math.min(1, t1))
      // The rachis: one thin triangle per segment, enough to read between the leaflets.
      const rw = 0.006 * (1 - t0)
      b.tri([p0[0] - sx * rw, p0[1], p0[2] - sz * rw], [p0[0] + sx * rw, p0[1], p0[2] + sz * rw], p1,
        [rachis, rachis, rachis], [t0, t0, t1], 1)
      const span = 0.115 * Math.pow(Math.sin(Math.PI * (0.12 + 0.88 * t0)), 0.8) + 0.012
      const colour = leaf.clone().lerp(tipCol, 0.25 + 0.6 * t0 + 0.15 * r01(f * 7 + i, 29))
      for (const side of [-1, 1]) {
        // Alternate leaflets: one side a little further up the rachis than the other.
        const base = side < 0 ? p0 : on((t0 * 0.55 + t1 * 0.45))
        const st = side < 0 ? t0 : (t0 + t1) * 0.5
        const tip = [base[0] + sx * side * span + dx * span * 0.42, base[1] - span * 0.32, base[2] + sz * side * span + dz * span * 0.42]
        const forward = [base[0] + dx * 0.045, base[1] + 0.004, base[2] + dz * 0.045]
        b.tri(base, side < 0 ? tip : forward, side < 0 ? forward : tip, [rachis, colour, colour], [st, st + 0.1, st + 0.05], 1)
      }
    }
  }
  return b.build()
}

/**
 * A low shrub (huckleberry, mountain heather): a few woody stems from a dark seat carrying
 * clusters of small oval leaves, densest toward the top and rim of a knee-high mound.
 */
export function sierraShrub(far = false): THREE.BufferGeometry {
  const b = new Builder(0.1)
  const bark = C(0x4a3d2c), dark = C(0x2a3f22), leaf = C(0x45652f), sun = C(0x7a9348), rust = C(0x8a5a36)
  const stems = 5
  for (let s = 0; s < stems; s++) {
    const a = (s / stems) * Math.PI * 2 + 0.6 * r01(s + 1, 43)
    const ox = Math.cos(a), oz = Math.sin(a)
    const lean = 0.16 + 0.16 * r01(s + 2, 31)
    const h = 0.30 + 0.12 * r01(s + 3, 37)
    const top = [ox * lean, h, oz * lean]
    if (!far) {
      const w = 0.012
      b.tri([-oz * w, -0.03, ox * w], [oz * w, -0.03, -ox * w], top, [bark, bark, bark], [0, 0, 0.6], 0.3)
    }
    // Leaf clusters along the upper half of the stem and round its top.
    const clusters = far ? 1 : 4
    for (let c = 0; c < clusters; c++) {
      const t = far ? 0.92 : 0.45 + 0.18 * c
      const cx = top[0] * t + (r01(s * 5 + c, 23) - 0.5) * 0.12
      const cy = top[1] * t + 0.03 * c
      const cz = top[2] * t + (r01(s * 5 + c, 47) - 0.5) * 0.12
      const leaves = far ? 2 : 3
      for (let l = 0; l < leaves; l++) {
        const la = a + (l / leaves) * Math.PI * 2 + 1.3 * r01(s * 11 + c * 3 + l, 19)
        const lx = Math.cos(la), lz = Math.sin(la)
        const len = far ? 0.19 : 0.075 + 0.03 * r01(s + c + l + 4, 59)
        const wid = len * 0.45
        const tint = r01(s * 13 + c * 5 + l, 71) < 0.12 ? rust : leaf.clone().lerp(sun, 0.2 + 0.25 * c + 0.3 * r01(l + c + s, 17))
        const base = [cx, cy, cz]
        const end = [cx + lx * len, cy + 0.025 - (far ? 0.03 : 0.01 * l), cz + lz * len]
        const mid = [cx + lx * len * 0.5, cy + 0.03, cz + lz * len * 0.5]
        const side = [mid[0] - lz * wid, mid[1] - 0.008, mid[2] + lx * wid]
        const other = [mid[0] + lz * wid, mid[1] - 0.008, mid[2] - lx * wid]
        b.tri(base, side, end, [dark, tint, tint], [0.6, 0.8, 1], 1)
        b.tri(base, end, other, [dark, tint, tint], [0.6, 1, 0.8], 1)
      }
    }
  }
  return b.build()
}

/**
 * Forest floor litter: shed needles in a loose mat, a broken twig and a fir cone, all lying on
 * the ground. Takes almost nothing of the ground's colour, since it is mostly flat.
 */
export function sierraLitter(far = false): THREE.BufferGeometry {
  const b = new Builder(0.004)
  const needles = C(0x7d5f3c), pale = C(0x9c8058), dark = C(0x4a3826), cone = C(0x6a4a2c), coneTip = C(0x8a6a42)
  const lift = 0.012
  // Needle mat: thin slivers lying in many directions.
  const slivers = far ? 3 : 14
  for (let i = 0; i < slivers; i++) {
    const a = r01(i + 1, 37) * Math.PI * 2 + i * 0.9
    const rx = (r01(i + 2, 53) - 0.5) * 0.5, rz = (r01(i + 3, 61) - 0.5) * 0.5
    const len = far ? 0.22 : 0.07 + 0.05 * r01(i + 4, 29)
    const w = far ? 0.05 : 0.008
    const ex = rx + Math.cos(a) * len, ez = rz + Math.sin(a) * len
    const col = i % 3 === 0 ? pale : needles
    b.tri([rx - Math.sin(a) * w, lift, rz + Math.cos(a) * w], [rx + Math.sin(a) * w, lift, rz - Math.cos(a) * w], [ex, lift + 0.004, ez], [col, col, col], [0, 0, 0], 1)
  }
  if (far) return b.build()
  // A broken twig with one side shoot.
  const tw = [[-0.22, lift + 0.006, 0.05], [0.02, lift + 0.014, -0.03], [0.24, lift + 0.008, 0.02]]
  for (let i = 0; i < 2; i++) {
    const p = tw[i], q = tw[i + 1]
    const w = 0.011 - 0.003 * i
    b.tri([p[0], p[1], p[2] - w], [p[0], p[1], p[2] + w], [q[0], q[1], q[2] + w * 0.7], [dark, dark, dark], [0, 0, 0], 0.6)
    b.tri([p[0], p[1], p[2] - w], [q[0], q[1], q[2] + w * 0.7], [q[0], q[1], q[2] - w * 0.7], [dark, dark, dark], [0, 0, 0], 0.6)
  }
  b.tri([0.02, lift + 0.014, -0.03], [0.03, lift + 0.014, -0.012], [0.09, lift + 0.01, -0.13], [dark, dark, dark], [0, 0, 0], 0.6)
  // A fir cone on its side: a short four-sided spindle.
  const c0 = [0.1, 0.03, 0.14], c1 = [0.2, 0.03, 0.17], r = 0.022
  const ring = [[0, r, 0], [0, 0, r], [0, -r * 0.8, 0], [0, 0, -r]]
  for (let k = 0; k < 4; k++) {
    const a = ring[k], n = ring[(k + 1) % 4]
    const m = [(c0[0] + c1[0]) * 0.5, (c0[1] + c1[1]) * 0.5, (c0[2] + c1[2]) * 0.5]
    const pa = [m[0] + a[0], m[1] + a[1], m[2] + a[2]], pn = [m[0] + n[0], m[1] + n[1], m[2] + n[2]]
    b.tri(c0, pa, pn, [cone, coneTip, coneTip], [0, 0, 0], 0.5)
    b.tri(pa, c1, pn, [coneTip, cone, coneTip], [0, 0, 0], 0.5)
  }
  return b.build()
}
