import * as T from 'three/webgpu'
import { deck, lip } from './site'

const { sin, cos, PI, sqrt } = Math
const turn = 2 * PI
const glass = 0x252745, blue = 0x453f72, pearl = 0xabc7cc, gold = 0xffdb91, cyan = 0x63ffed, violet = 0x9382ff
type Point = [number, number, number]
type Ground = (x: number, z: number) => number

/** One indexed surface per independently moving part. The fourth channel
 * carries the intensity of the inlaid lines, in linear light. */
class Shell {
  private positions: number[] = []
  private inks: number[] = []
  private indices: number[] = []

  add(g: T.BufferGeometry, hex: number, light = 0) {
    const p = g.getAttribute('position'), base = this.positions.length / 3
    const c = new T.Color(hex)
    for (let i = 0; i < p.count; i++) {
      this.positions.push(p.getX(i), p.getY(i), p.getZ(i))
      this.inks.push(c.r, c.g, c.b, light)
    }
    for (let i = 0; i < (g.index?.count ?? p.count); i++) this.indices.push(base + (g.index ? g.index.getX(i) : i))
    g.dispose()
  }

  /** Sweep a closed section along an open spine. Share the seam normals. */
  sweep(rows: number, sides: number, at: (t: number, a: number) => Point, hex: number) {
    const base = this.positions.length / 3, c = new T.Color(hex)
    for (let i = 0; i <= rows; i++) for (let j = 0; j < sides; j++) {
      this.positions.push(...at(i / rows, turn * j / sides))
      this.inks.push(c.r, c.g, c.b, 0)
      if (i === rows) continue
      const a = base + i * sides + j, b = base + i * sides + (j + 1) % sides
      this.indices.push(a, b, a + sides, b, b + sides, a + sides)
    }
  }

  vein(path: (t: number) => Point, width: number, tint: number, glow: number, segments = 28) {
    const points = Array.from({ length: segments + 1 }, (_, i) => new T.Vector3(...path(i / segments)))
    this.add(new T.TubeGeometry(new T.CatmullRomCurve3(points), segments, width, 5), tint, glow)
  }

  ring(r: number, y: number, width: number, tint: number, glow = 0) {
    this.add(new T.TorusGeometry(r, width, 6, 96).rotateX(PI / 2).translate(0, y, 0), tint, glow)
  }

  finish() {
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.Float32BufferAttribute(this.positions, 3))
    g.setAttribute('ink', new T.Float32BufferAttribute(this.inks, 4))
    g.setIndex(this.indices)
    g.computeVertexNormals()
    return g
  }
}

export const blades = [
  { angle: .14, height: 33 }, { angle: 2.94, height: 40 },
  { angle: 4.11, height: 28 }, { angle: 5.18, height: 36 },
]

export function court(ground: Ground) {
  const hull = new Shell(), trim = new Shell()
  // Wind the top face upwards. Its last ring runs under the dust so there's
  // no vertical edge, even on the downhill side.
  const n = 112, rows = 8
  const disc = new T.BufferGeometry(), points = [.31, 0, -.37], index: number[] = []
  for (let i = 0; i <= rows; i++) for (let j = 0; j < n; j++) {
    const r = deck + (lip - deck) * i / rows, a = (j + .5) * turn / n
    const x = r * cos(a), z = r * sin(a)
    // Follow the rim along a straight grade. Carry small rises under the
    // apron with the surface, then bury the last few centimetres.
    const slope = (ground(lip * cos(a), lip * sin(a)) - .06) * i / rows
    points.push(x, Math.max(slope, ground(x, z) + .09 - .15 * i / rows), z)
    const v = 1 + i * n + j, next = 1 + i * n + (j + 1) % n
    if (!i) index.push(0, next, v)
    else index.push(v - n, next - n, v, next - n, next, v)
  }
  disc.setAttribute('position', new T.Float32BufferAttribute(points, 3))
  disc.setIndex(index)
  hull.add(disc, glass)
  for (const r of [2.2, 5.6, 11.8, 12.6]) {
    trim.ring(r, -.045, .088, pearl)
    trim.ring(r - .16, 0, .045, r > 6 ? cyan : gold, 2.8)
  }
  for (let k = 0; k < 12; k++) {
    const a = k * turn / 12
    for (const side of [-1, 1]) trim.vein(t => {
      const r = 5.85 + 5.6 * t, theta = a + side * .244 * (1 - t * t)
      return [r * cos(theta), .015, r * sin(theta)]
    }, .046, k % 3 ? violet : cyan, 1.65, 10)
  }

  const feet = blades.map(({ angle, height }) => {
    const ux = cos(angle), uz = sin(angle)
    // A scimitar section with a twisting spine and a thin returning tine.
    const blade = (t: number, a: number, tine = false): Point => {
      const u = 1 - t
      const r = 21 + 6 * sin(PI * t) - 13 * t ** 3 + (tine ? 4.6 * sin(PI * t) : 0)
      const w = (tine ? 1.35 : 4.1) * (.012 + u ** .7) * (1 + .25 * sin(PI * t))
      const along = r + w * cos(a), across = 6 * sin(PI * t * .75) - w * .59 * sin(a)
      return [ux * along - uz * across, -4 + (height + 4) * t - (tine ? 4 * t : 0), uz * along + ux * across]
    }
    hull.sweep(36, 14, (t, a) => blade(t, a), glass)
    hull.sweep(32, 10, (t, a) => blade(t, a, true), blue)
    for (const side of [-1, 1]) {
      trim.vein(t => blade(t, side * PI * .52), .13, cyan, 3.8)
      trim.vein(t => blade(t, side * PI * .64), .053, gold, 2.7)
      trim.vein(t => blade(t, side * PI * .35, true), .085, violet, 3.6)
    }
    trim.vein(t => blade(t, PI), .18, pearl, .35)
    trim.vein(t => blade(t, 0, true), .12, gold, 1.5)
    return { x: 24 * ux - uz, z: 24 * uz + ux, radius: 5.6, topY: height }
  })
  return { solid: hull.finish(), inlay: trim.finish(), feet }
}

export function sentinels(ground: Ground) {
  const s = new Shell(), pools = []
  for (let i = 0; i < 5; i++) {
    const a = (i + .5) * turn / 5 + .31, x = cos(a) * 31, z = sin(a) * 31, y = ground(x, z)
    s.add(new T.OctahedronGeometry(1).scale(1.03, 2.8, 1.03).translate(x, y + 5.65, z), blue)
    s.add(new T.OctahedronGeometry(1).scale(1.11, .38, 1.11).translate(x, y + 5.65, z), cyan, 4)
    s.add(new T.OctahedronGeometry(.24).translate(x, y + 2.55, z), violet, 8)
    pools.push({ x, y, z })
  }
  return { geometry: s.finish(), pools }
}

export function gem(size: number) {
  const s = new Shell()
  s.add(new T.IcosahedronGeometry(size).scale(1, 1.42, 1), cyan, 1.8)
  const lines = new T.EdgesGeometry(new T.IcosahedronGeometry(size))
  const p = lines.getAttribute('position')
  for (let i = 0; i < p.count; i += 2) {
    const a = new T.Vector3().fromBufferAttribute(p, i), b = new T.Vector3().fromBufferAttribute(p, i + 1)
    s.vein(t => [a.x + (b.x - a.x) * t, 1.42 * (a.y + (b.y - a.y) * t), a.z + (b.z - a.z) * t], .045 * size, gold, 6, 2)
  }
  lines.dispose()
  return s.finish()
}

export function orbit(radius: number, inner: boolean) {
  const s = new Shell()
  s.ring(radius, 0, .16, pearl, .15)
  s.ring(radius - .17, 0, .075, inner ? cyan : violet, 5)
  for (let i = 0; i < 3; i++) {
    const angle = i * turn / 3
    s.vein(t => [cos(angle + t) * radius, .15, sin(angle + t) * radius], .065, gold, 4, 14)
    s.add(new T.OctahedronGeometry(.32).translate(radius * cos(angle), 0, radius * sin(angle)), cyan, 5)
  }
  return s.finish()
}

export function manta() {
  const s = new Shell()
  // Lenticular cross sections sweep back from the belly into two upturned wing tips.
  const hull = (t: number, a: number): Point => {
    const u = 2 * t - 1, v = Math.abs(u), chord = sqrt(Math.max(.0001, 1 - u * u))
    return [11 * u, 2.35 * v ** 3 + sin(a) * chord * (.43 + 1.24 * chord ** 6),
      -2 + 8.5 * u * u + cos(a) * chord * (5.4 - 3 * v)]
  }
  s.sweep(64, 28, (t, a) => hull(t, -a), glass)
  for (const a of [0, PI, -.36, PI + .36, .47, PI - .47]) {
    s.vein(t => hull(t, a), a === 0 || a === PI ? .14 : .074, a > 0 ? cyan : gold, 2.9, 54)
  }
  for (let i = 0; i < 3; i++) {
    // The outer collar drops lower than the luminous, recessed throat.
    s.add(new T.TorusGeometry(3.2 - i * .49, i ? .145 : .37, 8, 64)
      .rotateX(PI / 2).translate(0, -1.53 - i * .03, -2), i === 0 ? pearl : i === 1 ? cyan : violet, i ? 6 : .22)
  }
  s.add(new T.SphereGeometry(1, 28, 12).scale(2.25, .54, 2.25).translate(0, -1.36, -2), cyan, 2.3)
  return s.finish()
}
