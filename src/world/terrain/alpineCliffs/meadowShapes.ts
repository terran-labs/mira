import * as THREE from 'three/webgpu'
import { Builder } from '../flora'

const C = (hex: number) => new THREE.Color(hex)
const r01 = (i: number, k: number) => ((i * k) % 97) / 97
const root = C(0x1e2414), sedge = C(0x6e6a40), tawny = C(0xa8965e)
const heath = C(0x2a3a1e), heathLit = C(0x4e5e30), rust = C(0x7a4a2e)
const thatch = C(0x76653a), straw = C(0x9a8656)
const bell = C(0xb34f9a), pale = C(0xe5a1d4), lilac = C(0xa978bd), ivory = C(0xe4cdcc)
const rose = C(0x9e4857), pink = C(0xc16079), blush = C(0xe6a3a4)
const pollen = C(0xf2c354), heart = C(0xa45820), anther = C(0x412439)
const tau = Math.PI * 2

function sedges(b: Builder): void {
  // Keep the old spiral's tip positions and height. Bring the feet into four loose tufts.
  for (let i = 0; i < 28; i++) {
    // Leave room for the three flowers and the straw across the fourth tuft.
    if (i === 1 || i === 10 || i === 19 || i === 22) continue
    const a = 2.39996 * i, r = 0.4 * Math.sqrt((i + 0.5) / 28)
    const x = Math.cos(a) * r, z = Math.sin(a) * r
    const fx = x * 0.6 + Math.sign(x) * 0.058, fz = z * 0.6 + Math.sign(z) * 0.058
    b.blade(fx, fz)
    const d = a + 1.3 * (r01(i + 1, 37) - 0.5), dx = Math.cos(d), dz = Math.sin(d)
    const h = (0.1 + 0.09 * r01(i + 2, 53)) * (1 - 0.35 * r / 0.4), w = 0.0085
    const tip = r01(i + 3, 29) < 0.4 ? tawny : sedge
    const end = [x + dx * h * 0.45, h, z + dz * h * 0.45]
    if (i % 2) {
      const mx = fx + 0.33 * (end[0] - fx), mz = fz + 0.33 * (end[2] - fz)
      const l = [mx - dz * w, h * 0.53, mz + dx * w], m = [mx + dz * w, h * 0.53, mz - dx * w]
      b.tri([fx, -0.015, fz], l, m, [root, thatch, sedge], [0, 0.45, 0.45], 1)
      b.tri(l, m, end, [thatch, sedge, tip], [0.45, 0.45, 1], 1)
    } else {
      b.tri([fx - dz * w, -0.015, fz + dx * w], [fx + dz * w, -0.015, fz - dx * w],
        end, [root, root, tip], [0, 0, 1], 1)
    }
  }
  // Five narrow straws on the soil, using the old thatch spiral.
  for (const i of [0, 2, 4, 6, 8]) {
    const a = i * tau / 12 + 0.7 * r01(i + 7, 43), dx = Math.cos(a), dz = Math.sin(a)
    const r = 0.05 + 0.12 * r01(i + 8, 31), len = 0.14 + 0.06 * r01(i + 9, 59), w = 0.008
    const x = dx * r, z = dz * r
    b.blade(x, z)
    b.tri([x - dz * w, 0.012, z + dx * w], [x + dz * w, 0.012, z - dx * w], [x + dx * len, 0.03 + 0.02 * r01(i, 23), z + dz * len],
      [thatch, thatch, i % 3 ? thatch : straw], [0.1, 0.1, 0.4], 1)
  }
}

function sprig(b: Builder, s: number): void {
  const a = 2.39996 * (s * 3 + 1), r = 0.36 * Math.sqrt((s + 0.5) / 8)
  const x = Math.cos(a) * r, z = Math.sin(a) * r
  const dx = Math.cos(a + 0.8), dz = Math.sin(a + 0.8)
  const p = (t: number, y: number, v: number) => [x + dx * t - dz * v, y, z + dz * t + dx * v]
  b.blade(x, z)
  const y = s === 0 ? 0.123 : s === 3 ? 0.137 : 0.128
  const bud = p(0.04, y, 0)
  // Share actual vertices at every join. Wind bends by sway squared, so
  // interpolating between two stem vertices would leave a gap in a gust.
  const left = p(0, -0.008, -0.003)
  const foot = p(0.004, s === 3 ? 0.036 : 0.021, 0.0025)
  const weight = s === 3 ? 0.19 : 0.12
  const l = p(0.006, 0.079, -0.0016), m = p(0.007, 0.079, 0.0016)
  b.tri(left, foot, l, [root, heath, heath], [0, weight, 0.37], 1)
  b.tri(l, foot, m, [heath, heath, heathLit], [0.37, weight, 0.37], 1)
  b.tri(l, m, bud, [heath, heathLit, rust], [0.37, 0.37, 0.75], 1)
  for (const side of [-1, 1]) {
    if (s === 3) {
      for (const joint of [foot, side < 0 ? l : m]) {
        const h = joint[1], sway = joint === foot ? weight : 0.37
        b.tri(joint, p(0.006, h + 0.008, side * 0.009), p(0.01, h + 0.033, side * 0.019),
          [heath, heath, side < 0 ? rust : heathLit], [sway, sway + 0.04, sway + 0.14], 1)
      }
    } else {
      b.tri(foot, p(-0.007, 0.05, side * 0.047), p(0.012, 0.037, side * 0.024),
        [heath, heathLit, side < 0 ? rust : heath], [weight, 0.27, 0.23], 1)
    }
  }

  // Place the corolla around a tilted axis. The whole head rides the tip of its stem.
  const tilt = s === 0 ? 0.55 : s === 3 ? 2.58 : 2.03
  const sn = Math.sin(tilt), cs = Math.cos(tilt)
  const ring = (angle: number, radius: number, depth: number) => {
    const u = radius * Math.cos(angle)
    return p(0.04 + depth * sn + u * cs, y + depth * cs - u * sn, radius * Math.sin(angle))
  }
  function petal(v0: number[], v1: number[], v2: number[], c0: THREE.Color, c1: THREE.Color, c2: THREE.Color): void {
    b.tri(v0, v1, v2, [c0, c1, c2], [0.75, 0.75, 0.75], 1)
  }
  if (s === 0) {
    // Sierra primrose. Five cupped lobes enclose a golden throat.
    for (let i = 0; i < 5; i++) {
      const t = tau * i / 5
      const start = ring(t - 0.59, 0.007, 0.003), end = ring(t + 0.59, 0.007, 0.003)
      const lobe = ring(t - 0.23, 0.011, 0.005), rim = ring(t + 0.23, 0.011, 0.005)
      petal(bud, start, lobe, bell, bell, pale)
      petal(bud, lobe, rim, bell, pale, pale)
      petal(bud, rim, end, bell, pale, bell)
    }
    for (let i = 0; i < 5; i++) petal(bud, ring(tau * i / 5, 0.0027, 0.003), ring(tau * (i + 1) / 5, 0.0027, 0.003), heart, pollen, pollen)
  } else if (s === 3) {
    // Brewer's mountain heather. A hanging bell with the stamens just past the lip.
    for (let i = 0; i < 5; i++) {
      const t = tau * i / 5, next = tau * (i + 1) / 5
      const l = ring(t, 0.0063, 0.009), r = ring(next, 0.0063, 0.009)
      petal(bud, l, r, rose, pink, pink)
      petal(l, ring((t + next) / 2, 0.007, 0.014), r, pink, blush, pink)
    }
    petal(bud, ring(2.1, 0.0016, 0.0165), ring(5.2, 0.0016, 0.015), heart, pollen, pollen)
  } else {
    // Alpine shooting star. Four swept petals behind a dark cone of anthers.
    for (let i = 0; i < 4; i++) {
      const t = tau * (i + 0.5) / 4
      const l = ring(t - tau / 8, 0.0032, 0), r = ring(t + tau / 8, 0.0032, 0)
      const lip = ring(t - 0.32, 0.009, -0.006), tip = ring(t + 0.12, 0.008, -0.011)
      petal(bud, l, r, ivory, ivory, ivory)
      petal(l, lip, r, ivory, lilac, ivory)
      petal(lip, tip, r, lilac, pale, ivory)
      petal(l, r, ring(0, 0, 0.010), anther, pollen, anther)
    }
  }
}

/** One mesh for the short sward and the bank, at every distance. */
export function alpineHeathMat(): THREE.BufferGeometry {
  const b = new Builder(0.02)
  sedges(b)
  // Keep the three blooming sites from the original eight sprigs.
  for (const s of [0, 3, 6]) sprig(b, s)
  return b.build()
}
