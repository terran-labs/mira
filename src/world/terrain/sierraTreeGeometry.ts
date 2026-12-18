import { BufferGeometry, Color, Float32BufferAttribute, Vector3 } from 'three/webgpu'
import { ALPINE_CROWN_RADIUS } from './alpineCanopy'
import { SIERRA_CROWN_HEIGHT } from './sierraForest'
import { sierraBarkU, sierraShootU } from './alpineNeedleAtlas'
import { hash2, lerp, smoothstep } from './noise'

type Stem = Readonly<{ height: number; radius: number; tip: number; lean: number }>
type Form = 'fir' | 'hemlock' | 'krum'
const TAU = Math.PI * 2
const GOLDEN_ANGLE = 2.39996323
const vector = (x: number, y: number, z: number) => new Vector3(x, y, z)

class SierraMesh {
  readonly positions: number[] = []
  private readonly colors: number[] = []
  private readonly uv: number[] = []
  private readonly indices: number[] = []
  readonly seams: [number, number][] = []

  vertex(point: Vector3, color: Color, u: number, v: number): number {
    const index = this.positions.length / 3
    this.positions.push(point.x, point.y, point.z)
    this.colors.push(color.r, color.g, color.b)
    this.uv.push(u, v)
    return index
  }

  quad(a: number, b: number, c: number, d: number): void {
    this.indices.push(a, b, c, a, c, d)
  }

  build(): BufferGeometry {
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new Float32BufferAttribute(this.positions, 3))
    geometry.setAttribute('color', new Float32BufferAttribute(this.colors, 3))
    geometry.setAttribute('uv', new Float32BufferAttribute(this.uv, 2))
    geometry.setIndex(this.indices)
    geometry.computeVertexNormals()
    const normals = geometry.getAttribute('normal')
    for (const [a, b] of this.seams) {
      // Both sides of the UV cut belong to the same cylinder.
      const n = vector(normals.getX(a) + normals.getX(b), normals.getY(a) + normals.getY(b), normals.getZ(a) + normals.getZ(b)).normalize()
      normals.setXYZ(a, n.x, n.y, n.z)
      normals.setXYZ(b, n.x, n.y, n.z)
    }
    return geometry
  }
}

interface Ring {
  center: Vector3
  radius: number
  v: number
  tint: Color
  flare?: number
  tangent?: Vector3
}

function wood(mesh: SierraMesh, rings: readonly Ring[], sides: number, phase: number, upright = false): void {
  const first = mesh.positions.length / 3, stride = sides + 1
  for (let i = 0; i < rings.length; i++) {
    const { center, radius, v, tint, flare = 0 } = rings[i]
    const tangent = rings[i].tangent ?? rings[Math.min(i + 1, rings.length - 1)].center.clone().sub(rings[Math.max(i - 1, 0)].center).normalize()
    const across = upright ? vector(1, 0, 0) : tangent.clone().cross(Math.abs(tangent.y) > 0.91 ? vector(1, 0, 0) : vector(0, 1, 0)).normalize()
    const cross = upright ? vector(0, 0, 1) : across.clone().cross(tangent)
    const start = first + i * stride
    for (let j = 0; j <= sides; j++) {
      const u = j / sides
      const a = (j === sides ? 0 : u) * TAU + phase
      const ribs = flare * (0.62 * Math.cos(3 * a + 0.34) + 0.38 * Math.cos(5 * a - 0.35 - v * 0.72))
      const grain = 0.041 * Math.sin(7 * a + v * 6.1) + 0.026 * Math.sin(4 * a - v * 12)
      const r = radius * (1 + ribs + grain)
      const color = tint.clone().multiplyScalar(0.94 + 0.06 * Math.cos(3 * a + v * 3.6))
      mesh.vertex(center.clone().addScaledVector(across, Math.cos(a) * r).addScaledVector(cross, Math.sin(a) * r), color, sierraBarkU(u), v)
    }
    mesh.seams.push([start, start + sides])
    if (i > 0) for (let j = 0; j < sides; j++) {
      const lo = start - stride + j, hi = start + j
      mesh.quad(lo, hi, hi + 1, lo + 1)
    }
  }
}

function needles(mesh: SierraMesh, from: Vector3, to: Vector3, width: number, roll: number, tint: Color, near: boolean): void {
  const direction = to.clone().sub(from).normalize()
  const normal = vector(-direction.z, 0, direction.x).normalize().applyAxisAngle(direction, roll)
  const first = mesh.positions.length / 3
  const rows = near ? [0, 0.47, 1] : [0, 1]
  for (let i = 0; i < rows.length; i++) {
    const t = rows[i]
    const center = from.clone().lerp(to, t)
    center.y -= width * 0.48 * Math.sin(Math.PI * t)
    const across = normal.clone().applyAxisAngle(direction, (t - 0.4) * roll * 0.64)
    const span = width * (near ? [0.72, 1, 0.43][i] : 1 - t * 0.38)
    const color = tint.clone().multiplyScalar(0.65 + t * 0.35)
    const u = sierraShootU(t)
    const v = roll > 0 ? 0.045 : 0.955
    mesh.vertex(center.clone().addScaledVector(across, -span), color, u, v)
    mesh.vertex(center.addScaledVector(across, span), color, u, 1 - v)
    if (i > 0) {
      const a = first + (i - 1) * 2
      mesh.quad(a, a + 1, a + 3, a + 2)
    }
  }
}

/** Both tiers use the same stem axis, overhang limit and branch scaffold. */
export function sierraTreeGeometry(stem: Stem, form: Form, identity: number, near: boolean): BufferGeometry {
  const fir = form === 'fir', windswept = form === 'krum'
  const height = SIERRA_CROWN_HEIGHT[form]
  const spread = windswept ? 3.10 : fir ? 4.52 : 4.12
  const bend = windswept ? 1.64 : fir ? 0.42 : 0.85
  const bark = new Color(fir ? 0xd4c9bd : 0xcdc8bb), roots = new Color(0xa49c87)
  const foliage = new Color(fir ? 0xc1ceab : 0xaebfac), inner = new Color(0x7e9081)
  const mesh = new SierraMesh()
  const axis = (t: number) => {
    const sway = Math.sin(t * Math.PI) * t
    return vector(stem.lean + bend * t ** 1.7 - sway * bend * 0.34, stem.height + (height - stem.height) * t,
      0.29 * t ** 2 + sway * (fir ? 0.24 : -0.32))
  }
  const base = near ? -0.5 : -0.67
  const heights = near ? [base, 0, 0.17, 0.47, 0.95, stem.height * 0.56, stem.height]
    : [base, 0, 0.58, stem.height]
  const rings: Ring[] = heights.map(y => {
    const t = Math.max(0, y / stem.height)
    const flare = (near ? 0.64 : 0.36) * Math.exp(-Math.max(0, y) * 2.50)
    return {
      center: vector(stem.lean * y / stem.height, y, 0),
      radius: lerp(stem.radius, stem.tip, t) + stem.radius * flare,
      v: 0.026 + 0.53 * (y - base) / (stem.height - base),
      tint: roots.clone().lerp(bark, smoothstep(base, 0.8, y)),
      flare: (near ? 0.22 : 0.10) * Math.exp(-Math.max(0, y) * 2.45),
    }
  })
  for (const t of near ? [0.28, 0.52, 0.76, 0.92, 1] : [0.48, 0.79, 1]) {
    rings.push({ center: axis(t), radius: Math.max(0.004, stem.tip * (1 - t) ** 0.88), v: 0.556 + 0.41 * t, tint: bark })
  }
  wood(mesh, rings, near ? (windswept ? 10 : 12) : 7, 0.18, true)

  const roll = (i: number, salt: number) => (hash2(i, salt, identity * 1999) & 65535) / 65535
  const boughs = windswept ? 16 : 28
  for (let i = 0; i < boughs; i++) {
    if (!near && i % 4 === 2) continue
    const t = 0.024 + 0.91 * (i + 0.85 * roll(i, 2)) / boughs
    const angle = i * GOLDEN_ANGLE + (roll(i, 3) - 0.5) * 0.96
    const dx = Math.cos(angle), dz = Math.sin(angle)
    const bias = windswept ? 0.83 + 0.35 * dx : 0.96 + 0.14 * dx
    const gap = 0.72 + 0.28 * Math.sin(t * 29 + identity) ** 2
    const reach = spread * (1 - t) ** 0.61 * bias * gap * lerp(0.79, 1.22, roll(i, 4))
    const droop = reach * lerp(0.24, 0.42, roll(i, 5)) * (1 - t * 0.62)
    const sweep = (roll(i, 6) - 0.5) * 0.9 + (windswept ? -0.24 : 0)
    const root = axis(t)
    const shoulder = vector(dx * reach * 0.27, droop * 0.22, dz * reach * 0.27)
    const curve = vector(Math.cos(angle + sweep * 0.36) * reach * 0.71, -droop * 0.21, Math.sin(angle + sweep * 0.36) * reach * 0.71)
    const tipOffset = vector(Math.cos(angle + sweep) * reach, -droop, Math.sin(angle + sweep) * reach)
    const onBough = (s: number) => {
      const u = 1 - s
      return root.clone().addScaledVector(shoulder, 3 * u * u * s)
        .addScaledVector(curve, 3 * u * s * s).addScaledVector(tipOffset, s ** 3)
    }

    if (near ? i % 4 !== 2 : i === 0) {
      const w = Math.max(0.006, reach * 0.018)
      const boleRadius = stem.tip * (1 - t) ** 0.88
      const start = Math.min(0.18, 0.66 * boleRadius / reach)
      const primary = near && i % 4 === 0 && t < 0.47
      const knots = primary ? [0, 0.19, 0.43, 0.68, 1] : (near || !windswept) ? [0, 0.27, 0.60, 1] : [0, 0.44, 1]
      const limb = knots.map(s => {
        const at = lerp(start, 0.95, s), u = 1 - at
        const tangent = shoulder.clone().multiplyScalar(u * u)
          .addScaledVector(curve.clone().sub(shoulder), 2 * u * at)
          .addScaledVector(tipOffset.clone().sub(curve), at * at).normalize()
        return { center: onBough(at), tangent, radius: w * (0.05 + 1.08 * (1 - s) ** 1.55), v: 0.20 + 0.55 * s, tint: bark }
      })
      wood(mesh, limb, primary ? 4 : 3, angle)
    }

    const clusters = near ? 3 : 2
    for (let j = 0; j < clusters; j++) {
      const along = 0.08 + (j + 0.28 * roll(i, 15 + j)) * (near ? 0.28 : 0.48)
      const attach = onBough(along)
      const twig = angle + sweep * along
      const length = Math.min(near ? 1.08 : 1.61, reach * (near ? 0.43 : 0.61) * lerp(0.86, 1.17, roll(i, 31 + j)))
      for (const side of [-1, 1]) {
        const a = twig + side * lerp(0.43, 1.48, roll(i, 41 + j * 2 + side))
        const tilt = (i + j) % 2 ? side : -side
        const tip = attach.clone().add(vector(Math.cos(a) * length, length * (tilt > 0 ? 0.32 : -0.53), Math.sin(a) * length))
        const tint = inner.clone().lerp(foliage, 0.15 + 0.16 * j + 0.30 * roll(i, 61 + j + side))
        const spread = j === 0 ? 0.40 : 0.32
        needles(mesh, attach, tip, length * lerp(spread, near ? 0.49 : 0.59, roll(i, 75 + j + side)), tilt * lerp(0.48, 1.24, roll(i, 83 + j)), tint, near)
      }
    }
    if (near && i % 4 !== 2) {
      const start = onBough(0.73), tip = onBough(1).add(vector(0, -reach * 0.04, 0))
      needles(mesh, start, tip, reach * 0.083, (roll(i, 93) - 0.5) * 1.8, foliage, true)
    }
  }
  for (let i = 0; i < 6; i++) {
    const a = i * GOLDEN_ANGLE
    const t = 1 - i * 0.021
    const length = 0.19 + i * 0.085
    const tip = axis(t).add(vector(Math.cos(a) * length, -0.11 - 0.05 * i, Math.sin(a) * length))
    needles(mesh, axis(t - 0.054), tip, length * 0.55, Math.sin(a) * 1.14, i < 3 ? foliage : inner, near)
  }
  const limit = ALPINE_CROWN_RADIUS / 1.15
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const d = Math.hypot(mesh.positions[i], mesh.positions[i + 2])
    if (d > limit) {
      mesh.positions[i] *= limit / d
      mesh.positions[i + 2] *= limit / d
    }
  }
  return mesh.build()
}
