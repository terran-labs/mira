import * as T from 'three/webgpu'
import type { Tier } from './flora'

const tau = 2 * Math.PI
const { sin, cos, pow } = Math
export type LobeKind = 'ripple' | 'catcher'
export interface Fork { x: number; y: number; z: number; yaw: number; size: number; pitch?: number }

// One indexed surface from pole to pole. A single vertex at each end lets
// the normal turn continuously over the lip, even on the coarsest shell.
type Point = (u: number, angle: number, upper?: boolean) => void
type Socket = { edge: number[]; angle: number }
class Shell {
  private positions: number[] = []
  private pigments: number[] = []
  private tissue: number[] = []
  private faces: number[] = []
  private openings = new Set<number>()

  // Cut one square in the trunk grid per arm. Walk each boundary from
  // bottom centre to the right, then up, so it joins an outward ring.
  socket(tier: Tier, y: number, angle: number): Socket {
    if (tier === 2) {
      // The first two rows have ten points around the roots. The fourth
      // and fifth rows have five each, with one cell per branch.
      const col = Math.floor(angle * 5 / tau + 5) % 5
      const a = 26 + col, b = 26 + (col + 1) % 5
      this.openings.add(a)
      return { edge: [a, b, b + 5, a + 5], angle: (col + .5) * tau / 5 }
    }
    const sides = tier === 0 ? 30 : 12, half = tier === 0 ? 2 : 1
    const t = .4 + (y - 3.85) / 12.85
    const row = Math.round(t ** (1 / 1.32) * (tier === 0 ? 29 : 15))
    const centre = Math.round(angle * sides / tau)
    const at = (x: number, y: number) => 1 + sides * (row + y) + (centre + sides + x) % sides
    const edge: number[] = []
    for (let y = -half; y < half; y++) for (let x = -half; x < half; x++) this.openings.add(at(x, y))
    for (let i = 0; i < half; i++) edge.push(at(i, -half))
    for (let i = -half; i < half; i++) edge.push(at(half, i))
    for (let i = half; i > -half; i--) edge.push(at(i, half))
    for (let i = half; i > -half; i--) edge.push(at(-half, i))
    for (let i = -half; i < 0; i++) edge.push(at(i, -half))
    return { edge, angle: centre * tau / sides }
  }

  // Ease out along the trunk skin before turning along the branch.
  // At the lower rim of the hole the first tangent points up the bole.
  roundJoint(socket: Socket, angle: number, p: T.Vector3, axis: T.Vector3, t: number) {
    const j = Math.round(angle * socket.edge.length / tau) % socket.edge.length
    const start = new T.Vector3().fromArray(this.positions, 3 * socket.edge[j])
    const side = sin(angle), turn = socket.angle
    const tangent = new T.Vector3(side * sin(turn), cos(angle), -side * cos(turn))
    const r = 1 - t, span = Math.min(.46, start.distanceTo(p) * .39)
    p.lerp(start, r * r * (1 + 2 * t))
      .addScaledVector(tangent, 3 * span * t * r * r)
      .addScaledVector(axis, -3 * span * t * t * r)
  }

  vertex(x: number, y: number, z: number, tint: T.Color, u: number, v: number, part: number, light = 0) {
    this.positions.push(x, y, z)
    this.pigments.push(tint.r, tint.g, tint.b)
    this.tissue.push(u, v, part, light)
  }

  sweep(rings: number, sides: number, sample: Point, foot = false, socket?: Socket) {
    const first = this.positions.length / 3
    if (!socket) sample(0, 0)
    let row = socket ? first : first + 1, previous = 0
    for (let i = 1; i <= rings; i++) {
      // Double the spokes only where the five toes meet the mud.
      const count = foot && i <= 2 ? 2 * sides : sides
      for (let j = 0; j < count; j++) {
        sample(i / (rings + 1), tau * j / count)
        const a = row + j, b = row + (j + 1) % count
        if (i === 1 && socket) {
          const { edge } = socket
          // A triangular section shares a fourth corner with the trunk.
          if (edge.length > count && j === 2) this.faces.push(edge[2], a, edge[3])
          const k = j === count - 1 ? edge[edge.length - 1] : edge[j], next = edge[(j + 1) % count]
          this.faces.push(k, a, b, k, b, next)
        } else if (i === 1) this.faces.push(first, a, b)
        else {
          const k = row - previous + j * previous / count
          const next = row - previous + ((j + 1) % count) * previous / count
          if (this.openings.has(k)) continue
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

  // Three points on the rolled outline for every support under the blade.
  // Both fans share that outline, so the leaf has just one tip and one heel.
  lip(n: number, sample: Point, split: boolean) {
    const first = this.positions.length / 3
    const rim = first + n + 1, top = split ? rim + 3 * n : rim, end = top + 3 * n
    sample(0, 0)
    for (let i = 0; i < n; i++) sample(.27, tau * i / n)
    for (let i = 0; i < 3 * n; i++) sample(.5, tau * i / (3 * n))
    // The cup is green inside and violet underneath. Share the position,
    // but let the top fan have the colour and normal of the inner face.
    if (split) for (let i = 0; i < 3 * n; i++) sample(.5, tau * i / (3 * n), true)
    sample(1, 0)
    for (let i = 0; i < n; i++) {
      const a = first + 1 + i, b = first + 1 + (i + 1) % n
      const c = rim + 3 * i, d = rim + 3 * ((i + 1) % n)
      if (split) {
        // Mirror the top fan along each rim edge. The three supports
        // divide the outer spokes without cutting across a corner.
        this.faces.push(first, a, c + 1, a, c, c + 1, first, c + 1, c + 2,
          first, c + 2, b, b, c + 2, d)
      } else {
        this.faces.push(first, a, b, a, c, c + 1, a, c + 1, b, b, c + 1, c + 2, b, c + 2, d)
      }
      const t = top + 3 * i, next = top + 3 * ((i + 1) % n)
      this.faces.push(t, end, t + 1, t + 1, end, t + 2, t + 2, end, next)
    }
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

// Sample the same curled profile at all three distances.
export function lobe(kind: LobeKind, tier: Tier) {
  const pad = kind === 'ripple', g = new Shell()
  const green = new T.Color(pad ? 0x799661 : 0x81b987)
  const rim = new T.Color(pad ? 0xb87c77 : 0xb7cd73)
  const shade = new T.Color(pad ? 0x667740 : 0x44b7a9), tint = new T.Color()
  const violet = new T.Color(0xc480cb)
  const sample: Point = (u, a, upper) => {
    const farRim = tier === 2 && u === .5
    // A single edge stands for the highest part of the turned lip.
    const d = sin(Math.PI * u), up = farRim ? (pad ? .12 : .29) : -cos(Math.PI * u)
    const angle = tier === 2 ? a - (pad ? .32 : .12) * sin(a) : a
    const t = .5 + .5 * d * cos(angle), side = d * sin(angle)
    const lip = t ** 3, roll = side * side
    const flare = d ** 6
    const x = pad ? 4.44 * t : (2.83 + .3 * flare) * t ** 1.32
    const z = side * (pad ? 1.52 * (t + .14) : (1.73 + .21 * flare) * (.94 + .15 * t)) + .08 * lip
    // The broad far triangles bridge the hollow at the seed. Leave room
    // under that fan for the three supports and the centre of the bowl.
    const drop = tier !== 2 || pad || u > .5 ? 0 : farRim ? .035 * (x / 3.13) ** 2 : .12
    const y = pad
      ? .16 + .24 * sin(t * Math.PI) + .88 * lip + roll * .69 + .14 * side * t + up * (.26 + .2 * t)
      : .14 + (1.29 * t ** 2.3 + roll * (.99 + .15 * t)) * (1 - .2 * flare)
        + .11 * side * (t + .3) + up * (.17 + .11 * t) - drop
    const top = farRim ? (upper ? 1 : pad ? .5 : .14) : T.MathUtils.smoothstep(up, -.65, .44)
    const edge = T.MathUtils.smoothstep(d, .65, 1) * T.MathUtils.smoothstep(t, .38, .91)
    tint.copy(shade)
    if (!pad) tint.lerp(violet, T.MathUtils.smoothstep(t + .13 * roll, .45, 1))
    tint.lerp(green, top).lerp(rim, edge * (upper ? .48 : pad ? 1 : top))
      .multiplyScalar(.68 + .42 * t + .16 * roll)
    // Fold the cup kind into the face weight so the material needs no
    // additional interpolator for its translucent underside.
    g.vertex(x, y, z, tint, .5 + .48 * side, t, 1, top + (pad ? 0 : 2))
  }
  if (tier !== 2) {
    g.sweep(tier === 0 ? 9 : 5, (pad ? [36, 14] : [26, 12])[tier], sample)
    return g.finish()
  }
  const n = pad ? 4 : 3
  g.lip(n, sample, !pad)
  const blade = g.finish()
  // The fan on top is much broader than the triangles below, pulling the
  // averaged normal up into the sky. The rolled edge itself faces out.
  const { normal, position } = blade.attributes
  const tangent = new T.Vector3(), next = new T.Vector3(), up = new T.Vector3(0, 1, 0)
  for (let i = 0; i < 3 * n; i++) {
    const prev = n + 1 + (i + 3 * n - 1) % (3 * n)
    const after = n + 1 + (i + 1) % (3 * n)
    tangent.fromBufferAttribute(position, after).sub(next.fromBufferAttribute(position, prev))
    tangent.crossVectors(up, tangent).normalize()
    if (!pad) {
      // Both sides turn into the rolled lip, without carrying the violet
      // from the underside across the top face.
      const inside = 4 * n + 1 + i
      next.fromBufferAttribute(normal, inside).lerp(tangent, .24).normalize()
      normal.setXYZ(inside, next.x, next.y, next.z)
      tangent.y = -.3
      tangent.normalize()
    }
    normal.setXYZ(n + 1 + i, tangent.x, tangent.y, tangent.z)
  }
  return blade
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
  const rings = [18, 8, 4][tier]
  g.sweep(rings, [20, 12, 6][tier], (u, a) => {
    const t = T.MathUtils.clamp((u * (rings + 1) - 1) / (rings - 1), 0, 1)
    const rib = tier === 2 ? 0 : cos(6 * a - 4 * t)
    const r = (u === 0 || u === 1) ? 0 : (.74 + 1.55 * (1 - t) ** 5 + .34 * t ** 5) * (1 + .16 * rib)
    const y = t * 1.88 - .41 + (u === 1 ? .16 : 0)
    g.vertex(r * cos(a), y, r * sin(a), tint.set(0x747336).multiplyScalar(.83 + .17 * rib), a / tau, t, 0)
  })
  seed(g, padFork, [11, 6, 2][tier], [12, 8, 4][tier])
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
function treeLeaves(forks: Fork[]): Fork[] {
  return forks.flatMap(f => [0, 1].map(i => {
    const yaw = f.yaw + i * Math.PI
    return { x: f.x + .035 * cos(yaw), y: f.y - .12 * f.size, z: f.z - .035 * sin(yaw),
      yaw, size: f.size * (i ? .96 : 1), pitch: (f.pitch ?? 0) * (i ? -1 : 1) }
  }))
}

function limb(g: Shell, tier: Tier, f: Fork, trunk: boolean, socket?: Socket) {
  const V = T.Vector3, tip = new V(f.x, f.y, f.z)
  const rise = f.y - 3.19
  const path = new T.CatmullRomCurve3(trunk ? [
    new V(0, -.52, 0), new V(.16, 1.58, .19), new V(.6, 3.85, .16),
    new V(-.51, 6.42, -.05), new V(.21, 8.93, -.58), tip,
  ] : [
    new V(.42, 2.65 + .17 * f.size, .18), new V(.27 * f.x, 3.19 + .4 * rise, .27 * f.z),
    new V(.66 * f.x, 3.19 + .53 * rise, .66 * f.z), new V(.93 * f.x, f.y - .3 * rise, .93 * f.z), tip,
  ])
  const rings = (trunk ? [30, 16, 8] : [16, 8, 5])[tier]
  const sides = (trunk ? [30, 12, 5] : [16, 8, 3])[tier]
  const centre = new V(), axis = new V(), offset = new V(), up = new V(0, 1, 0)
  const tilt = new T.Quaternion(), tint = new T.Color()
  g.sweep(rings, sides, (u, a) => {
    const along = T.MathUtils.clamp((u * (rings + 1) - 1) / (rings - 1), 0, 1)
    const blend = [3, 1, 0][tier]
    const row = along * (rings - 1)
    // At distance the four forks share a row. Centre that row at the
    // height where they leave the trunk, clear of its narrow waist.
    const stem = tier === 2 ? [0, .078, .22, .39, .51, .65, .82, 1][Math.round(row)] : along ** 1.32
    const t = trunk ? stem : .35 + .65 * Math.max(0, row - blend) / (rings - 1 - blend)
    if (a === 0) {
      path.getPoint(t, centre)
      path.getTangent(t, axis)
      if (t === 0 || t === 1) axis.copy(up)
      tilt.setFromUnitVectors(up, axis)
    }
    const around = a
    if (socket) a += socket.angle - (tier === 2 ? tau / 6 : 0)
    const flute = cos((trunk ? 5 : 4) * a - 7 * t + .44 * sin(3 * a + t))
    const foot = trunk ? (1 - t) ** 8 : 0
    const radius = trunk ? 1.23 - .99 * t + 1.9 * foot : .72 - .53 * t
    const relief = tier < 2 ? .13 + .16 * foot : trunk ? .29 * foot : 0
    const breadth = tier < 2 ? 1 : trunk ? 1.02 + .06 * T.MathUtils.smoothstep(t, 0, .3) : 1.24
    const r = (u === 0 || u === 1) ? 0 : radius * breadth * (1 + flute * relief + .28 * t ** 9)
    offset.set(r * cos(a), 0, r * sin(a)).applyQuaternion(tilt).add(centre)
    if (u === 1) offset.y += .13
    if (socket && row < blend) g.roundJoint(socket, around, offset, axis, (row + 1) / (blend + 1))
    // Grain follows each axis. Let the broad flutes carry it through the
    // shared vertices at a fork, so fine stripes never cross a limb.
    const strength = trunk ? T.MathUtils.smoothstep(Math.abs(t - .46), .015, .17)
      : T.MathUtils.smoothstep(t, .32, .45)
    const grain = socket ? socket.angle + .55 * sin(around) : a
    tint.set(0x807739).multiplyScalar(.76 + .42 * flute + .14 * t)
    g.vertex(offset.x, offset.y, offset.z, tint, .5 + .36 * sin(grain - .34 * t), t, 0, .54 * (1 - strength))
  }, trunk && tier === 2, socket)
}

export function rainCatcher(tier: Tier, variant = 0) {
  const g = new Shell()
  const branches = forks.map((f, i) => {
    const turn = variant * tau / 3 + i * 2.21
    const reach = 1 + .14 * sin(turn)
    return { ...f, x: f.x * reach, z: f.z * reach, y: f.y + (i ? .91 : .41) * cos(turn) }
  })
  const sockets = branches.map((f, i) => {
    if (!i) return
    const y = 3.19 + .4 * (f.y - 3.19) - .22
    const angle = Math.atan2(f.z - .12, f.x - .46)
    return g.socket(tier, y, angle)
  })
  branches.forEach((f, i) => {
    limb(g, tier, f, i === 0, sockets[i])
    seed(g, { ...f, y: f.y - .1 }, [7, 4, 1][tier], [10, 6, 3][tier])
  })
  return { trunk: g.finish(), blade: lobe('catcher', tier), forks: treeLeaves(branches) }
}
