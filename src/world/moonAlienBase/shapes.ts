import * as T from 'three/webgpu'
import { bays } from './bays'
import { deck, lip } from './site'

const { sin, cos, PI, sqrt } = Math
const turn = 2 * PI
const glass = 0x252745, blue = 0x453f72, pearl = 0xabc7cc, gold = 0xffdb91, cyan = 0x63ffed, violet = 0x9382ff
type Point = [number, number, number]
type Ground = (x: number, z: number) => number

/** One indexed surface per independently moving part. The fourth channel
 * carries the intensity of the inlaid lines, in linear light. */
export class Shell {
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

  // Each plate owns its normals, including the narrow bevels beside the light wells.
  plate(a: Point, b: Point, c: Point, d: Point, hex: number, light = 0) {
    const i = this.positions.length / 3, tint = new T.Color(hex)
    this.positions.push(...a, ...b, ...c, ...d)
    for (let j = 0; j < 4; j++) this.inks.push(tint.r, tint.g, tint.b, light)
    this.indices.push(i, i+1, i+2, i, i+2, i+3)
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
    this.add(new T.TorusGeometry(r, width, 5, 64).rotateX(PI / 2).translate(0, y, 0), tint, glow)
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
  { angle: .14, height: 87 }, { angle: 2.94, height: 94 },
  { angle: 4.11, height: 108 }, { angle: 5.18, height: 103 },
]

// Radius, height, half-depth, half-width and tangential displacement.
// The long faces fold inwards to form two recessed luminous channels.
type Course = [number, number, number, number, number]
const obsidian = 0x16142e, alloy = 0x6568a1
function prism(shell: Shell, angle: number, courses: Course[], light: number) {
  const ux = cos(angle), uz = sin(angle)
  const section = [
    [1, -.66], [1, .66], [.75, 1], [.28, 1], [.16, .78], [-.16, .78], [-.28, 1], [-.75, 1],
    [-1, .66], [-1, -.66], [-.75, -1], [-.28, -1], [-.16, -.78], [.16, -.78], [.28, -1], [.75, -1],
  ]
  const rings = courses.map(([r, y, depth, width, shift]) => section.map(([u, v]): Point => {
    const x = r + u*depth, z = shift + v*width
    return [ux*x - uz*z, y, uz*x + ux*z]
  }))
  for (let j = 0; j < section.length; j++) {
    const k = (j+1) % section.length, face = j % 8
    const metal = face === 1 || face === 7 ? alloy : face === 0 ? blue : obsidian
    for (let i = 1; i < rings.length; i++) {
      const a = rings[i-1], b = rings[i]
      const lit = face === 4 && i > 1 && i < rings.length-1
      shell.plate(a[j], b[j], b[k], a[k], lit ? light : metal, lit ? 3 : 0)
    }
  }
  // Close each cap in strips across the two mirrored halves of the section.
  for (const ring of [rings[0], rings.at(-1)!]) {
    for (let j = 0; j < 7; j++) {
      const a = ring[(16-j)%16], b = ring[j+1], c = ring[j+2], d = ring[15-j]
      if (ring === rings[0]) shell.plate(a, b, c, d, alloy)
      else shell.plate(d, c, b, a, alloy)
    }
  }
}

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
  // Broken radial script. Leave the centre dark to reflect the suspended spire.
  for (const r of [3, 5.6, 12.4]) trim.ring(r, -.035, .09, r < 4 ? gold : cyan, 2.4)
  for (let i = 0; i < 24; i++) {
    const a = turn*i/24
    const p = (r: number, x: number): Point => [r*cos(a)-x*sin(a), .025, r*sin(a)+x*cos(a)]
    const start = i%3 ? 8.3 : 6
    trim.plate(p(start, -.14), p(start, .14), p(10, .14), p(10, -.14), i%3 ? violet : gold, 2)
    for (const side of [-1, 1]) {
      const q = (r: number, x: number) => p(r, side*x)
      const a = q(9.9, 0), b = q(10.3, 0), c = q(11.35, 1.05), d = q(10.95, 1.05)
      if (side > 0) trim.plate(a, d, c, b, cyan, 2)
      else trim.plate(b, c, d, a, cyan, 2)
    }
  }

  const feet = blades.map(({ angle, height: h }, i) => {
    // A pair of split pylons. The heel sinks into the regolith, the
    // outer spur leans away and the tall jaw reaches back over the ring.
    prism(hull, angle, [
      [22, -5, 5, 4, 0], [22, .6, 5, 4, 0], [22, 2, 4.3, 3.2, 0],
      [26, 19, 5.8, 5.5, 1], [34, 39, 5.4, 5, 4], [34, 58, 4.6, 4, 6],
      [28, h*.78, 4, 3, 7], [12, h-4, 1.7, 1, 9], [7, h, .18, .14, 10],
    ], i%2 ? cyan : gold)
    prism(hull, angle, [
      [26, -4, 2, 2, 0], [26, 1, 2, 2, 0], [29, 9, 2.7, 3.2, -2],
      [30, 22, 2.6, 2.2, -5], [45, 42, 3.8, 3, -8],
      [49, 59, 2.4, 1.8, -9], [46, h*.81, .12, .15, -8],
    ], violet)
    // Slit windows follow the twist of the inner wall.
    for (let j = 0; j < 12; j++) {
      const y = 40+j*1.36, t = (y-39)/19, r = 39.44-.8*t, off = 4+2*t
      trim.add(new T.CylinderGeometry(.23, .23, 5, 5).rotateX(PI/2).rotateY(-angle)
        .translate(r*cos(angle)-off*sin(angle), y, r*sin(angle)+off*cos(angle)), j%3 ? cyan : gold, 3)
    }
    return { x: 23*cos(angle), z: 23*sin(angle), radius: 6.4, topY: h }
  })
  terrace(hull, trim, ground)
  for (const [i, bay] of bays.entries()) landing(hull, trim, bay.angle, bay.y, bay.r, i)
  crown(hull, trim)
  return { solid: hull.finish(), inlay: trim.finish(), feet }
}

// Two crescent overlooks flank the open approach. The skirt runs back under
// the local terrain on all four sides, so a tyre can cross it at any angle.
function terrace(hull: Shell, trim: Shell, ground: Ground) {
  for (const side of [-1, 1]) {
    const at = (i: number, j: number, lift = 0): Point => {
      const a = PI/2 + side*(.22 + i*.045), r = 23 + j*2
      const x = r*cos(a), z = r*sin(a)
      const rise = Math.min(1, i/5, (20-i)/5, j/3, (9-j)/3)
      return [x, ground(x,z) - .08 + 1.4*rise + lift, z]
    }
    for (let i = 0; i < 20; i++) {
      for (let j = 0; j < 9; j++) {
        const a = at(i,j), b = at(i+1,j), c = at(i+1,j+1), d = at(i,j+1)
        if (side > 0) hull.plate(a,b,c,d,blue)
        else hull.plate(d,c,b,a,blue)
      }
      const a = at(i,3,.04), b = at(i+1,3,.04), c = at(i+1,3.18,.04), d = at(i,3.18,.04)
      if (side > 0) trim.plate(a,b,c,d,gold,2)
      else trim.plate(d,c,b,a,gold,2)
    }
  }
}

function landing(hull: Shell, trim: Shell, angle: number, y: number, radius: number, id: number) {
  const x = radius*cos(angle), z = radius*sin(angle)
  // The arm supports the underside. No trim protrudes through the pad.
  prism(hull, angle, [
    [26, 16, 3, 3, 0], [30, 19, 5, 4, 0], [40, y-6, 10, 5, 0],
    [46, y-3, 15, 7, 0], [48, y-1, 14, 6, 0],
  ], gold)
  for (const [top, bottom, h, dy, color] of [
    [13, 6, 5, -4, blue], [14, 13, .8, -1.1, pearl], [13, 14, .7, -.35, glass],
  ]) hull.add(new T.CylinderGeometry(top,bottom,h,32).translate(x,y+dy,z), color)
  // Negative intensities identify a signal channel in the shared material.
  for (const r of [7.5, 11.8]) trim.add(new T.TorusGeometry(r,.22,5,40)
    .rotateX(PI/2).translate(x,y+.03,z), cyan, -1-id)
  for (let i = 0; i < 12; i++) {
    const a = angle + i*turn/12
    trim.add(new T.OctahedronGeometry(.8).scale(.85,2,1)
      .translate(x+13.5*cos(a),y-.4,z+13.5*sin(a)), gold, -1-id)
  }
}

function crown(hull: Shell, trim: Shell) {
  // The roof opens like an iris. Each petal splits into a needle and a shorter barb.
  for (let i = 0; i < 9; i++) {
    const a = i*turn/9, tip = i%3 ? 119 : 141
    prism(hull, a, [
      [8, 88, 1, .3, -3], [14, 96, 3, 4, -1], [21, 102, 4, 6, 2],
      [24, 110, 2, 4, 4], [i%3 ? 31 : 9, tip, .12, .17, 8],
    ], i%3 ? gold : cyan)
    prism(hull, a, [
      [18, 98, 1, .5, 1], [28, 102, 2, 3, 3], [39, 108, 1.2, 2, 6], [42, 115, .1, .1, 7],
    ], violet)
  }
  hull.add(new T.OctahedronGeometry(1).scale(6,25,6).translate(0,119,0), cyan, 3)
  for (const [y, radius] of [[96,15],[101,23],[107,26],[52,39]]) {
    hull.ring(radius,y,.84,alloy)
    trim.ring(radius+.77,y,.18,gold,4)
  }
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

/** A luminous spine inside a cage of detached, polished facets. */
export function spire() {
  const s = new Shell()
  s.add(new T.OctahedronGeometry(1).scale(3.6, 9.3, 3.6), cyan, 3)
  for (let i = 0; i < 6; i++) {
    const angle = turn*i/6
    prism(s, angle, [
      [.42, -10, .18, .12, 0], [4.6, -3, .66, 1.2, 0], [5, 0, .78, 1.55, 0],
      [4.6, 3, .66, 1.2, 0], [.42, 10, .18, .12, 0],
    ], gold)
    s.vein(t => {
      const r = 1 + 6*sin(t*PI), a = angle + PI/6
      return [r*cos(a), 18*t-9, r*sin(a)]
    }, .065, violet, 4, 16)
  }
  return s.finish()
}

export function orbit(radius: number, inner: boolean) {
  const s = new Shell()
  const width = radius*.033
  s.ring(radius, 0, width, alloy, .12)
  s.ring(radius-width, 0, width*.52, inner ? cyan : violet, 4)
  for (let i = 0; i < 12; i++) {
    const a = i * turn / 12
    const x = radius*cos(a), z = radius*sin(a)
    s.add(new T.OctahedronGeometry(width*2).scale(1, 2, 1).translate(x, 0, z), i%3 ? pearl : gold, i%3 ? .3 : 3)
    s.vein(t => {
      const b = a+.08+t*.31, r = radius+width
      return [cos(b)*r, 0, sin(b)*r]
    }, width*.35, gold, 3, 5)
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
  s.sweep(48, 20, (t, a) => hull(t, -a), glass)
  for (const a of [0, PI, -.36, PI + .36, .47, PI - .47]) {
    s.vein(t => hull(t, a), a === 0 || a === PI ? .14 : .074, a > 0 ? cyan : gold, 2.9, 36)
  }
  for (let i = 0; i < 3; i++) {
    // The outer collar drops lower than the luminous, recessed throat.
    s.add(new T.TorusGeometry(3.2 - i * .49, i ? .145 : .37, 6, 40)
      .rotateX(PI / 2).translate(0, -1.53 - i * .03, -2), i === 0 ? pearl : i === 1 ? cyan : violet, i ? 6 : .22)
  }
  s.add(new T.SphereGeometry(1, 28, 12).scale(2.25, .54, 2.25).translate(0, -1.36, -2), cyan, 2.3)
  return s.finish()
}
