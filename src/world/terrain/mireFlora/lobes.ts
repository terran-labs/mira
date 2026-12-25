import * as T from 'three/webgpu'
import type { Tier } from './flora'

const tau = 2 * Math.PI
const { sin, cos, pow } = Math
export type LobeKind = 'ripple' | 'catcher'
export interface Fork { x: number; y: number; z: number; yaw: number; size: number; pitch?: number }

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

  sweep(rings: number, sides: number, sample: Point, foot = false) {
    const first = this.positions.length / 3
    sample(0, 0)
    let row = first + 1, previous = 0
    for (let i = 1; i <= rings; i++) {
      // Double the spokes only where the five toes meet the mud.
      const count = foot && i <= 2 ? 2 * sides : sides
      for (let j = 0; j < count; j++) {
        sample(i / (rings + 1), tau * j / count)
        const a = row + j, b = row + (j + 1) % count
        if (i === 1) this.faces.push(first, a, b)
        else {
          const k = row - previous + j * previous / count
          const next = row - previous + ((j + 1) % count) * previous / count
          if (previous === count) this.faces.push(k, a, b, k, b, next)
          else this.faces.push(k, a, k + 1, k + 1, a, b, k + 1, b, next)
        }
        if (i === rings) this.faces.push(a, row + count, b)
      }
      previous = count
      row += count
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

// The leaf rolls over a continuous rounded lip. At distance two staggered
// rings trace the upper and lower edges. Their poles sit in the hollow.
export function lobe(kind: LobeKind, tier: Tier) {
  const pad = kind === 'ripple', g = new Shell()
  const rings = [9, 5, 2][tier]
  const sides = (pad ? [36, 14, 8] : [26, 12, 6])[tier]
  const green = new T.Color(pad ? 0x799661 : 0x81b987)
  const rim = new T.Color(pad ? 0xb87c77 : 0xb7cd73)
  const shade = new T.Color(pad ? 0x50592a : 0x44b7a9), tint = new T.Color()
  const violet = new T.Color(0xc480cb)
  g.sweep(rings, sides, (u, a) => {
    const farRim = tier === 2 && u > 0 && u < 1
    const d = farRim ? .98 : sin(Math.PI * u), up = -cos(Math.PI * u)
    // Spend the pad's eight rim points around its broad nose.
    const angle = farRim ? a - (pad ? .43 * sin(a) : 0) + (u > .5 ? 1 : -1) * .13 * tau / sides : a
    const t = .5 + .5 * d * cos(angle), side = d * sin(angle)
    const lip = t ** 3, roll = side * side
    const flare = d ** 6
    const x = pad ? 4.44 * t : (2.83 + .3 * flare) * t ** 1.32
    const z = side * (pad ? 1.52 * (t + .14) : (1.73 + .21 * flare) * (.94 + .15 * t)) + .08 * lip
    const y = pad
      ? .16 + .24 * sin(t * Math.PI) + .88 * lip + roll * .69 + .14 * side * t + up * (.26 + .2 * t)
      : .14 + (1.29 * t ** 2.3 + roll * (.99 + .15 * t)) * (1 - .2 * flare)
        + .11 * side * (t + .3) + up * (.17 + .11 * t)
    const top = T.MathUtils.smoothstep(up, -.65, .44)
    const edge = T.MathUtils.smoothstep(d, .65, 1) * T.MathUtils.smoothstep(t, .38, .91)
    tint.copy(shade)
    if (!pad) tint.lerp(violet, T.MathUtils.smoothstep(t + .27 * roll, .2, .96))
    tint.lerp(green, top).lerp(rim, edge * (farRim ? .56 : 1) * (pad ? 1 : top))
      .multiplyScalar(.68 + .42 * t + .16 * roll)
    // Fold the cup kind into the face weight so the material needs no
    // additional interpolator for its translucent underside.
    g.vertex(x, y, z, tint, .5 + .48 * side, t, 1, top + (pad ? 0 : 2))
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
      fork.z + r * sin(twist), tint, 0, u, 2, (.03 + .97 * u) * (.65 + .35 * fold))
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
  const rings = [18, 8, 3][tier]
  g.sweep(rings, [20, 12, 6][tier], (u, a) => {
    const t = T.MathUtils.clamp((u * (rings + 1) - 1) / (rings - 1), 0, 1)
    const rib = tier === 2 ? 0 : cos(6 * a - 4 * t)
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
  { x: 1.67, y: 6.52, z: 4.44, yaw: -.37, size: .84, pitch: .59 },
  { x: -.85, y: 7.06, z: -4.88, yaw: .84, size: .91, pitch: -.55 },
]
function treeLeaves(forks: Fork[]) {
  return forks.flatMap(f => [0, 1].map(i => {
    const yaw = f.yaw + i * Math.PI
    return { x: f.x + .035 * cos(yaw), y: f.y - .12 * f.size, z: f.z - .035 * sin(yaw),
      yaw, size: f.size * (i ? .96 : 1), pitch: (f.pitch ?? 0) * (i ? -1 : 1) }
  }))
}

function limb(g: Shell, tier: Tier, f: Fork, trunk: boolean) {
  const V = T.Vector3, tip = new V(f.x, f.y, f.z)
  const rise = f.y - 3.19
  const path = new T.CatmullRomCurve3(trunk ? [
    new V(0, -.52, 0), new V(.16, 1.58, .19), new V(.6, 3.85, .16),
    new V(-.51, 6.42, -.05), new V(.21, 8.93, -.58), tip,
  ] : [
    new V(.42, 3.19, .16), new V(.27 * f.x, 3.19 + .4 * rise, .27 * f.z),
    new V(.66 * f.x, 3.19 + .53 * rise, .66 * f.z), new V(.93 * f.x, f.y - .3 * rise, .93 * f.z), tip,
  ])
  const rings = (trunk ? [30, 16, 8] : [16, 8, 5])[tier]
  const sides = (trunk ? [30, 12, 5] : [16, 8, 3])[tier]
  const centre = new V(), axis = new V(), offset = new V(), up = new V(0, 1, 0)
  const tilt = new T.Quaternion(), tint = new T.Color()
  g.sweep(rings, sides, (u, a) => {
    const along = T.MathUtils.clamp((u * (rings + 1) - 1) / (rings - 1), 0, 1)
    const t = trunk ? along ** 1.32 : along
    if (a === 0) {
      path.getPoint(t, centre)
      path.getTangent(t, axis)
      if (t === 0 || t === 1) axis.copy(up)
      tilt.setFromUnitVectors(up, axis)
    }
    const flute = cos((trunk ? 5 : 4) * a - 7 * t + .44 * sin(3 * a + t))
    const foot = trunk ? (1 - t) ** 8 : 0
    const radius = trunk ? 1.23 - .99 * t + 1.9 * foot : .72 - .53 * t
    const relief = tier < 2 ? .13 + .16 * foot : trunk ? .29 * foot : 0
    const breadth = tier < 2 ? 1 : trunk ? 1.08 : 1.24
    const r = (u === 0 || u === 1) ? 0 : radius * breadth * (1 + flute * relief + .28 * t ** 9)
    offset.set(r * cos(a), 0, r * sin(a)).applyQuaternion(tilt).add(centre)
    if (u === 1) offset.y += .13
    tint.set(0x807739).multiplyScalar(.74 + .28 * flute + .14 * t)
    g.vertex(offset.x, offset.y, offset.z, tint, a / tau, t, 0)
  }, trunk && tier === 2)
}

export function rainCatcher(tier: Tier, variant = 0) {
  const g = new Shell()
  const branches = forks.map((f, i) => {
    const turn = variant * tau / 3 + i * 2.21
    const reach = 1 + .14 * sin(turn)
    return { ...f, x: f.x * reach, z: f.z * reach, y: f.y + (i ? .91 : .41) * cos(turn) }
  })
  for (const f of branches) {
    limb(g, tier, f, f === branches[0])
    seed(g, { ...f, y: f.y - .1 }, [7, 4, 1][tier], [10, 6, 4][tier])
  }
  return { trunk: g.finish(), blade: lobe('catcher', tier), forks: treeLeaves(branches) }
}
