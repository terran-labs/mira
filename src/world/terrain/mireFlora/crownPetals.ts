import { Color, Vector3 } from 'three/webgpu'

// Follow the curl most closely along each rim and its two shoulders.
// Ease the last rows together where the blade rolls into its tip.
function rows(steps: number, ease = 1.4) {
  return Array.from({ length: steps + 1 }, (_, i) => 1 - (1 - i / steps) ** ease)
}
const rim = rows(22), shoulder = rows(18), face = rows(13), keel = rows(15)
const half = [rim, shoulder, face, keel, face, shoulder]
const near = [...half, ...half, rim]

// The coarser columns keep the low point of the fold and the turned lip.
const edge = rows(9, 1.65), spine = rows(7, 1.65)
const upper = rows(5, 1.65), lower = rows(6, 1.65)
const middle = [edge, upper, spine, upper, edge, lower, spine, lower, edge]
const farRim = rows(7)
const distant = [farRim, rows(5), farRim]

export function crownPetal(tier: 0 | 1 | 2, put: (u: number, t: number) => number, index: number[]) {
  const columns = tier === 0 ? near : tier === 1 ? middle : distant
  const last = columns.length - 1
  // A single tip and one shared seam let the normals turn continuously
  // around the rim. The far surface is open and tapers at both ends.
  const tip = put(tier === 2 ? .5 : .25, 1)
  const base = tier === 2 ? put(.5, 0) : -1
  function column(i: number) {
    return columns[i].map(t => t === 1 ? tip : t === 0 && tier === 2 ? base : put(i / last, t))
  }
  const first = column(0)
  let left = first
  for (let i = 1; i <= last; i++) {
    const right = i === last && tier !== 2 ? first : column(i)
    // Join unequal columns in order of distance along the blade.
    let a = 0, b = 0
    while (a + 1 < left.length && b + 1 < right.length) {
      const start = left[a], end = right[b]
      const next = columns[i - 1][a + 1] < columns[i][b + 1] ? left[++a] : right[++b]
      if (start !== end) index.push(start, end, next)
    }
    left = right
  }
}

// Each far rim is shared by the front and the back. Sample across the
// rolled lip, using the two triangle areas to weight the colour and normal.
export function crownSurface(sample: (u: number, t: number) => { p: Vector3, tint: Color }, u: number, t: number) {
  const start = Math.max(0, t - .05), end = Math.min(1, t + .05)
  const a = sample(u - .1, start), b = sample(u + .1, start)
  const c = sample(u - .1, end), d = sample(u + .1, end)
  const left = new Vector3().subVectors(b.p, a.p).cross(c.p.clone().sub(a.p))
  const right = new Vector3().subVectors(c.p, d.p).cross(b.p.clone().sub(d.p))
  const fraction = right.length() / (left.length() + right.length())
  const tint = a.tint.lerp(d.tint, fraction).add(b.tint).add(c.tint).multiplyScalar(1 / 3)
  return { normal: left.add(right).normalize(), tint }
}

// Sampling seven ribs on eight sides made the whole bud lean to one side.
// Follow the round envelope and carry the gold of two drops in the colour.
export function farCrownBud(base: Vector3) {
  return (u: number, v: number) => {
    const t = [0, .5, .67, .82, 1][v * 4]
    const angle = u * Math.PI * 2, radius = .62 * Math.sin(t * Math.PI)
    const gold = v === .5 && (u === 2 / 12 || u === 6 / 12)
    return {
      p: new Vector3(Math.cos(angle) * radius, t * 3.05, Math.sin(angle) * radius).add(base),
      tint: new Color(gold ? 0xffda73 : 0xcc466d),
      light: new Color(gold ? 0xffca51 : 0xff9644).multiplyScalar(gold ? 2 : .7 + t), vein: .84,
      night: gold ? 1 : 1.7 * (1 - t) ** .8,
    }
  }
}
