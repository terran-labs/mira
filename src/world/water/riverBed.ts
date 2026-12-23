import { Vector4, type Scene } from 'three/webgpu'
import { If, float, floor, fract, mix, renderGroup, smoothstep, uniformArray, vec2, vec3 } from 'three/tsl'
import { riverSpeed } from '../terrain/lava'

type Point = { x: number; y: number; z: number }
type Reach = { width: number; points: readonly Point[] }
/** Soil remains bare just above and outside the water. */
export const RIVER_MARGIN = 0.85
export const BANK_RISE = 0.48

// The camera moves by whole cells, so a patch of gravel stays fixed in world space.
// Four floats per post, under the 16 KiB uniform limit even on WebGL.
const N = 29, CELL = 3, MID = (N - 1) / 2
const fields = new WeakMap<Scene, RiverBed>()
export function setRiverBed(scene: Scene, reaches: readonly Reach[], size: number, speed: number): void {
  if (reaches.length) fields.set(scene, new RiverBed(reaches, size, speed))
  else fields.delete(scene)
}

export class RiverBed {
  readonly rows = Array.from({ length: N * N + 1 }, () => new Vector4())
  private readonly nearest = new Float32Array(N * N)
  private cx = NaN
  private cz = NaN
  constructor(private readonly reaches: readonly Reach[], private readonly size: number, private readonly speed: number) {}

  update(x: number, z: number): void {
    const cx = Math.round(x / CELL), cz = Math.round(z / CELL)
    if (cx === this.cx && cz === this.cz) return
    this.cx = cx
    this.cz = cz
    const ox = (cx - MID) * CELL, oz = (cz - MID) * CELL
    this.rows[0].set(ox, oz, 0, 0)
    this.nearest.fill(Infinity)
    for (let k = 1; k < this.rows.length; k++) this.rows[k].set(-12, 0, 0, 0)
    for (const { width, points } of this.reaches) {
      const half = width / 2, reach = half + CELL * 2
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1], b = points[i]
        const ax = a.x + Math.round((cx * CELL - a.x) / this.size) * this.size - ox
        const az = a.z + Math.round((cz * CELL - a.z) / this.size) * this.size - oz
        const dx = b.x - a.x, dz = b.z - a.z
        const left = Math.max(0, Math.ceil((ax + Math.min(0, dx) - reach) / CELL))
        const right = Math.min(N - 1, Math.floor((ax + Math.max(0, dx) + reach) / CELL))
        if (right < left) continue
        const lo = Math.max(0, Math.ceil((az + Math.min(0, dz) - reach) / CELL))
        const hi = Math.min(N - 1, Math.floor((az + Math.max(0, dz) + reach) / CELL))
        if (hi < lo) continue
        const length = Math.hypot(dx, dz)
        if (length < 1e-5) continue
        const flow = riverSpeed((a.y - b.y) / length, this.speed) / Math.max(this.speed, 0.1)
        const prev = points[Math.max(0, i - 2)], next = points[Math.min(points.length - 1, i + 1)]
        const turn = ((a.x - prev.x) * dz - (a.z - prev.z) * dx + dx * (next.z - b.z) - dz * (next.x - b.x))
          / (length * Math.max(0.1, Math.hypot(a.x - prev.x, a.z - prev.z) + Math.hypot(next.x - b.x, next.z - b.z)))
        for (let j = lo; j <= hi; j++) for (let k = left; k <= right; k++) {
          const rx = k * CELL - ax, rz = j * CELL - az
          const t = Math.max(0, Math.min(1, (rx * dx + rz * dz) / (length * length)))
          const d = Math.hypot(rx - t * dx, rz - t * dz)
          const index = j * N + k
          if (d >= reach || d >= this.nearest[index]) continue
          this.nearest[index] = d
          const inside = turn * (dx * rz - dz * rx) / (length * half)
          // Deposit finer material on the inside of a curve and along slow margins.
          this.rows[index + 1].set(half - d, a.y + (b.y - a.y) * t,
            Math.max(0, Math.min(1, flow + 0.28 * (1 - d / half) - inside * 1.6)), half)
          this.rows[0].z = 1
        }
      }
    }
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = any
const rows = Array.from({ length: N * N + 1 }, () => new Vector4())
const field = (uniformArray(rows, 'vec4') as Node).setGroup(renderGroup).onRenderUpdate(
  ({ scene, camera }: { scene: Scene; camera: { position: Point } }) => {
    const bed = fields.get(scene)
    bed?.update(camera.position.x, camera.position.z)
    field.array = bed?.rows ?? rows
  })

/** Two interleaved sizes of alluvium. The nearest two distances set rounded
 * bevels on the desktop. The phone samples a single jittered stone per scale. */
function stones(uv: Node, sand: Node, cool: boolean, cells?: Cells): Node {
  let seed: Node, radius: Node, joint: Node
  if (cells) {
    const cell = cells(uv, 1).toVar()
    seed = cell.z
    radius = cell.x
    joint = cell.y
  } else {
    const hash: Node = fract(floor(uv).mul(vec2(0.1031, 0.11369))).toVar()
    seed = fract(hash.x.add(hash.y).mul(hash.dot(hash.yx.add(19.19)))).toVar()
    const xy = fract(uv).sub(0.5).add(vec2(seed, fract(seed.mul(37))).sub(0.5).mul(0.36))
    radius = xy.length().toVar()
    joint = float(0.49).sub(radius)
  }
  const size = fract(seed.mul(17.31))
  const shoulder = radius.mul(radius).mul(float(8.1).sub(size.mul(6)))
  const cap = smoothstep(0.008, 0.29, joint).mul(float(1).sub(smoothstep(0.14, 1, shoulder))).toVar()
  const rock = mix(cool ? vec3(0.068, 0.078, 0.083) : vec3(0.085, 0.065, 0.054),
    vec3(0.33, 0.303, 0.256), fract(seed.mul(9.3)))
  const rim = float(0.52).add(cap.mul(0.72))
  return mix(sand, rock.mul(rim), smoothstep(0.01, 0.64, cap))
}

type Cells = (at: Node, size: number) => Node

/** Called inside buildColour, after vegetation tinting. */
export function shadeRiverBed(p: Node, distance: Node, up: Node, out: Node, cool: boolean, cells?: Cells): void {
  const origin = field.element(0)
  If(origin.z.greaterThan(0).and(distance.lessThan(38)), () => {
    const grid = p.xz.sub(origin.xy).div(CELL).clamp(0, N - 1.001).toVar()
    const offset: Node = floor(grid).toVar()
    const id = offset.x.add(offset.y.mul(N)).add(1).toInt().toVar()
    const frac: Node = fract(grid)
    const bed: Node = mix(mix(field.element(id), field.element(id.add(1)), frac.x),
      mix(field.element(id.add(N)), field.element(id.add(N + 1)), frac.x), frac.y).toVar()
    const depth = bed.y.sub(p.y).toVar()
    const weight = smoothstep(-RIVER_MARGIN, 0.45, bed.x).mul(smoothstep(-BANK_RISE, 0, depth))
      .mul(smoothstep(0.45, 0.79, up)).mul(float(1).sub(smoothstep(28, 38, distance))).toVar()
    If(weight.greaterThan(0.001), () => {
      // Use the underlying grain without the hue of the biome's meadow.
      const grain = out.dot(vec3(0.25, 0.55, 0.2)).clamp(0, 0.45).toVar()
      const gravel = vec3(0.195, 0.171, 0.136).mul(grain.mul(0.82).add(0.84))
      const colour = gravel.toVar()
      If(distance.lessThan(31), () => {
        const folds = p.xz.mul(vec2(2.7, 3.5)).add(p.zx.mul(0.86)).sin().toVar()
        const bar = folds.x.mul(folds.y).toVar()
        const current = bed.z.mul(smoothstep(-0.16, 1.1, depth)).add(bar.mul(0.16)).toVar()
        const warped = p.xz.add(folds.mul(0.105)).add(p.zx.mul(12.6).sin().mul(0.018))
        const uv = vec2(warped.x.mul(0.8).add(warped.y.mul(0.6)), warped.y.mul(0.8).sub(warped.x.mul(0.6)))
        const fine = stones(uv.mul(vec2(11, 14)), gravel.mul(0.54), cool)
        const base = mix(gravel, fine, float(1).sub(smoothstep(9, 20, distance)).mul(0.69))
        const cobble = stones(warped.mul(vec2(4.9, 5.8)), base.mul(0.87), cool, cells)
        colour.assign(mix(base, cobble, smoothstep(-0.16, 0.92, current).mul(float(1).sub(smoothstep(16, 31, distance)))))
      })
      const wet = smoothstep(-BANK_RISE, -0.05, depth).mul(float(1).sub(smoothstep(0.05, 0.82, depth)))
      out.assign(mix(out, colour.mul(float(1).sub(wet.mul(0.16))), weight))
    })
  })
}
