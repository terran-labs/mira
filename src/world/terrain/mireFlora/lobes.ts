import * as T from 'three/webgpu'
import type { Tier } from './flora'

const tau = 2 * Math.PI
const { sin, cos, pow } = Math
export type LobeKind = 'ripple' | 'catcher'
export interface Fork { x: number; y: number; z: number; yaw: number; size: number }

// One indexed surface from pole to pole. A single vertex at each end lets
// the normal turn continuously over the lip, even on the coarsest shell.
type Point = (u: number, angle: number) => void
class Shell {
  private positions: number[] = []
  private pigments: number[] = []
  private tissue: number[] = []
  private faces: number[] = []

  vertex(x: number, y: number, z: number, tint: T.Color, u: number, v: number, part: number, light = 0) {
    this.positions.push(x, y, z)
    this.pigments.push(tint.r, tint.g, tint.b)
    this.tissue.push(u, v, part, light)
  }

  sweep(rings: number, sides: number, sample: Point) {
    const first = this.positions.length / 3
    sample(0, 0)
    for (let i = 1; i <= rings; i++) {
      const row = first + 1 + (i - 1) * sides
      for (let j = 0; j < sides; j++) {
        sample(i / (rings + 1), tau * j / sides)
        const a = row + j, b = row + (j + 1) % sides
        if (i === 1) this.faces.push(first, a, b)
        else this.faces.push(a - sides, a, b, a - sides, b, b - sides)
        if (i === rings) this.faces.push(a, row + sides, b)
      }
    }
    sample(1, 0)
  }

  finish() {
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.Float32BufferAttribute(this.positions, 3))
    g.setAttribute('pigment', new T.Float32BufferAttribute(this.pigments, 3))
    g.setAttribute('tissue', new T.Float32BufferAttribute(this.tissue, 4))
    g.setIndex(this.faces)
    g.computeVertexNormals()
    g.computeBoundingSphere()
    return g
  }
}

// The same cup grows at every fork. The outer lip rolls up and back over
// the thinner blade. Map the veins from the heel to the notch on both faces.
export function lobe(kind: LobeKind, tier: Tier) {
  const pad = kind === 'ripple', g = new Shell()
  const rings = (pad ? [15, 7, 3] : [13, 5, 3])[tier]
  const sides = (pad ? [22, 10, 5] : [18, 12, 4])[tier]
  const green = new T.Color(pad ? 0x799661 : 0x719a75)
  const rim = new T.Color(pad ? 0xb87c77 : 0xacc751)
  const shade = new T.Color(0x50592a), tint = new T.Color()
  g.sweep(rings, sides, (u, a) => {
    const d = sin(Math.PI * u), up = -cos(Math.PI * u)
    const t = .5 + .5 * d * cos(a), side = d * sin(a)
    const lip = t ** 3, roll = side * side
    const notch = Math.exp(-side * side * 29) * lip
    const x = (pad ? 4.55 : 2.66) * t - (pad ? .18 : .25) * notch
    const z = side * (pad ? 1.52 * (t + .14) : 1.21 * (.55 + .85 * t)) + .09 * lip
    const y = .16 + .24 * sin(t * Math.PI) + (pad ? .95 : 1.22) * lip
      + roll * (pad ? .69 : .82) + .14 * side * t - .14 * notch
      + up * (pad ? .26 + .2 * t : .15 + .09 * t)
    const top = T.MathUtils.smoothstep(up, -.65, .44)
    const edge = T.MathUtils.smoothstep(d, .65, 1) * T.MathUtils.smoothstep(t, .38, .91)
    tint.copy(shade).lerp(green, top).lerp(rim, edge).multiplyScalar(.68 + .42 * t + .16 * roll)
    g.vertex(x, y, z, tint, .5 + .48 * side, t, 1, top)
  })
  return g.finish()
}

function seed(g: Shell, fork: Fork, rings: number, sides: number) {
  const tint = new T.Color(), husk = new T.Color(0x9b542e), flesh = new T.Color(0xffba6c)
  g.sweep(rings, sides, (u, a) => {
    const twist = a + u * 1.3, fold = cos(3 * a + .42 * sin(a))
    const r = .38 * fork.size * pow(sin(Math.PI * u), .7) * (1 + .19 * fold - .23 * u)
    const h = fork.size * (.9 * u + .09 * sin(2 * a) * sin(Math.PI * u))
    tint.copy(husk).lerp(flesh, u * (.82 + .18 * fold))
    g.vertex(fork.x + r * cos(twist) + .12 * u * u * fork.size, fork.y + h,
      fork.z + r * sin(twist), tint, 0, u, 2, (.35 + .65 * u) * (.82 + .18 * fold))
  })
}

const padFork = { x: 0, y: 1.48, z: 0, yaw: 0, size: 1 }
const padLeaves = Array.from({ length: 8 }, (_, i) => {
  const yaw = i * tau / 8
  return { x: .28 * cos(yaw), y: padFork.y - .18 + .08 * sin(5 * yaw), z: -.28 * sin(yaw),
    yaw, size: .94 + .06 * cos(3 * yaw + .7) }
})

function padRoot(g: Shell, tier: Tier) {
  const tint = new T.Color()
  const rings = [18, 8, 4][tier]
  g.sweep(rings, [20, 12, 6][tier], (u, a) => {
    const t = T.MathUtils.clamp((u * (rings + 1) - 1) / (rings - 1), 0, 1)
    const rib = cos(6 * a - 4 * t)
    const r = (u === 0 || u === 1) ? 0 : (.74 + 1.55 * (1 - t) ** 5 + .34 * t ** 5) * (1 + .16 * rib)
    const y = t * 1.88 - .41 + (u === 1 ? .16 : 0)
    g.vertex(r * cos(a), y, r * sin(a), tint.set(0x747336).multiplyScalar(.83 + .17 * rib), a / tau, t, 0)
  })
  seed(g, padFork, [11, 6, 3][tier], [12, 8, 4][tier])
}

export function ripplePad(tier: Tier) {
  const g = new Shell()
  padRoot(g, tier)
  return { trunk: g.finish(), blade: lobe('ripple', tier), forks: padLeaves }
}

// The high pair and four side pairs keep the same anchor, yaw and scale
// through both switches. Each side branch first sweeps out, then turns up.
const forks: Fork[] = [
  { x: .42, y: 10.65, z: -.35, yaw: -.18, size: 1.1 },
  { x: -5.16, y: 8.36, z: .68, yaw: .55, size: 1 },
  { x: 5.27, y: 7.92, z: -.65, yaw: .29, size: .97 },
  { x: 1.67, y: 6.85, z: 4.44, yaw: -.37, size: .84 },
  { x: -.85, y: 7.25, z: -4.88, yaw: .84, size: .91 },
]
const treeLeaves = forks.flatMap(f => [0, 1].map(i => {
  const yaw = f.yaw + i * Math.PI
  return { x: f.x + .08 * cos(yaw), y: f.y - .19 * f.size, z: f.z - .08 * sin(yaw),
    yaw, size: f.size * (i ? .96 : 1) }
}))

function limb(g: Shell, tier: Tier, f: Fork, trunk: boolean) {
  const V = T.Vector3, tip = new V(f.x, f.y, f.z)
  const path = new T.CatmullRomCurve3(trunk ? [
    new V(0, -.52, 0), new V(.16, 1.58, .19), new V(.6, 3.85, .16),
    new V(-.51, 6.42, -.05), new V(.21, 8.93, -.58), tip,
  ] : [
    new V(.42, 3.19, .16), new V(.26 * f.x, 4.96, .26 * f.z),
    new V(.68 * f.x, 5.5, .68 * f.z), new V(.94 * f.x, f.y - 1.53, .94 * f.z), tip,
  ])
  const rings = (trunk ? [30, 16, 8] : [16, 8, 5])[tier]
  const sides = (trunk ? [30, 12, 6] : [16, 8, 3])[tier]
  const centre = new V(), axis = new V(), offset = new V(), up = new V(0, 1, 0)
  const tilt = new T.Quaternion(), tint = new T.Color()
  g.sweep(rings, sides, (u, a) => {
    const t = T.MathUtils.clamp((u * (rings + 1) - 1) / (rings - 1), 0, 1)
    if (a === 0) {
      path.getPoint(t, centre)
      path.getTangent(t, axis)
      if (t === 0 || t === 1) axis.copy(up)
      tilt.setFromUnitVectors(up, axis)
    }
    const flute = cos((trunk ? 6 : 4) * a - 7 * t + .44 * sin(3 * a + t))
    const foot = trunk ? (1 - t) ** 8 : 0
    const radius = trunk ? 1.23 - .99 * t + 1.9 * foot : .72 - .53 * t
    const r = (u === 0 || u === 1) ? 0 : radius * (1 + flute * (.13 + .16 * foot) + .28 * t ** 9)
    offset.set(r * cos(a), 0, r * sin(a)).applyQuaternion(tilt).add(centre)
    if (u === 1) offset.y += .13
    tint.set(0x807739).multiplyScalar(.74 + .28 * flute + .14 * t)
    g.vertex(offset.x, offset.y, offset.z, tint, a / tau, t, 0)
  })
}

export function rainCatcher(tier: Tier) {
  const g = new Shell()
  for (const f of forks) {
    limb(g, tier, f, f === forks[0])
    seed(g, f, [7, 4, 1][tier], [10, 6, 4][tier])
  }
  return { trunk: g.finish(), blade: lobe('catcher', tier), forks: treeLeaves }
}
