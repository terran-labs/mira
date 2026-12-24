import { Vector4, type Scene } from 'three/webgpu'
import { If, Loop, cos, float, floor, fract, max, mix, renderGroup, select, sin, smoothstep, step, uniformArray, vec2, vec3, vec4 } from 'three/tsl'
import { fastNoise3 } from '../../core/shaderF16'
import { riverSpeed } from '../terrain/lava'

type Point = { x: number; y: number; z: number }
type Reach = { width: number; points: readonly Point[] }
/** Soil remains bare just above and outside the water. */
export const RIVER_MARGIN = 0.85
export const BANK_RISE = 0.48

// Posts 4 m apart round the camera, 56 m each way. It moves by whole cells, so a stone stays put.
// Four floats per post, under the 16 KiB uniform limit even on WebGL.
const N = 29, CELL = 4, MID = (N - 1) / 2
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

/** Four random numbers for a cell, from integer coordinates, without a sine. */
const hash4 = (cell: Node): Node => {
  const a = fract(vec4(cell, cell).mul(vec4(0.1031, 0.103, 0.0973, 0.1099))).toVar()
  const b = a.add(a.dot(a.wzxy.add(33.33))).toVar()
  return fract(b.xxyz.add(b.yzzw).mul(b.zywx))
}

/**
 * One layer of water-worn stones, at most one to a cell of `size` metres, `fill` of the cells
 * holding one. Each is an oval of its own size, turn and outline, and where two meet the taller
 * covers the other. Returns x: 1 at the crown, 0 at the rim, below 0 off the stone; yz: how far
 * the surface leans outward there; w: the stone's own random number.
 * An oval reaches at most 0.8 of a cell from its cell's middle, so the nearest four cells suffice.
 */
function stones(at: Node, size: number, fill: Node): Node {
  const out: Node = vec4(-9, 0, 0, 0).toVar(), best = float(-99).toVar()
  const q = at.div(size).toVar()
  const corner = floor(q.sub(0.5)).toVar()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(Loop as any)({ start: 0, end: 2, type: 'int', condition: '<' }, { start: 0, end: 2, type: 'int', condition: '<' },
    ({ i, j }: { i: Node; j: Node }) => {
      const cell = corner.add(vec2(float(i), float(j))).toVar()
      const h = hash4(cell).toVar()
      const d = q.sub(cell).sub(0.5).sub(h.xy.sub(0.5).mul(0.5)).toVar()
      const turn = h.z.mul(6.2832).toVar(), c = cos(turn).toVar(), s = sin(turn).toVar()
      // Many small stones to each large one, as a river sorts them.
      const radius = h.w.mul(h.w).mul(0.24).add(0.25)
      const long = d.x.mul(c).add(d.y.mul(s)), wide = d.y.mul(c).sub(d.x.mul(s)).mul(fract(h.z.mul(7.3)).mul(0.65).add(1.1))
      const e: Node = vec2(long, wide).div(radius).toVar()
      e.addAssign(sin(e.yx.mul(2.4).add(h.w.mul(21))).mul(0.12))
      const rim = float(1).sub(e.dot(e)).sub(step(fill, fract(h.x.mul(31.7).add(h.y.mul(17.3)))).mul(9)).toVar()
      const rank = select(rim.greaterThan(0), rim.mul(h.w.add(0.5)), rim).toVar()
      If(rank.greaterThan(best), () => {
        best.assign(rank)
        out.assign(vec4(rim, e.x.mul(c).sub(e.y.mul(s)), e.x.mul(s).add(e.y.mul(c)), fract(h.x.add(h.w.mul(3.7)))))
      })
    })
  return out
}

/** What a stone is made of: slate to granite, some sandstone, a little ironstone and quartz. */
function stoneColour(seed: Node): Node {
  const kind = fract(seed.mul(23.1)).toVar()
  const rock = mix(vec3(0.115, 0.122, 0.125), vec3(0.25, 0.24, 0.222), fract(seed.mul(9.7))).toVar()
  rock.assign(mix(rock, vec3(0.255, 0.205, 0.15), smoothstep(0.58, 0.8, kind)))
  rock.assign(mix(rock, vec3(0.175, 0.112, 0.08), step(0.9, kind)))
  rock.assign(mix(rock, vec3(0.4, 0.385, 0.35), step(0.965, kind)))
  return rock
}
/** The average stone, for ground too far away to draw them one by one. */
const FAR_STONE = [0.195, 0.182, 0.158] as const

/** What the ground material lends the bed. */
export interface BedView {
  /** Metres from the camera. */
  distance: Node
  /** The ground's own normal. */
  normal: Node
  /** Unit direction to the sun, and how much daylight there is. */
  sun: Node
  daylight: Node
  /** Metres of ground under one pixel. */
  pixel: Node
  /** Phones draw two sizes of stone, everything else three. */
  lean: boolean
}

/**
 * Lay river sediment over the finished ground colour `out`: silt and sand in slack water, pebbles
 * and cobbles where it runs, wet stone at the margin and dry gravel above it. The stones are lit
 * as rounded, with the sun bent toward the vertical as water bends it. Call inside buildColour,
 * after the cover tint. Reads one uniform block and no texture.
 */
export function shadeRiverBed(p: Node, out: Node, view: BedView): void {
  const origin = field.element(0)
  const reach = (MID - 1) * CELL
  If(origin.z.greaterThan(0).and(view.distance.lessThan(reach)), () => {
    const grid = p.xz.sub(origin.xy).div(CELL).clamp(0, N - 1.001).toVar()
    const offset: Node = floor(grid).toVar()
    const id = offset.x.add(offset.y.mul(N)).add(1).toInt().toVar()
    const frac: Node = fract(grid)
    const bed: Node = mix(mix(field.element(id), field.element(id.add(1)), frac.x),
      mix(field.element(id.add(N)), field.element(id.add(N + 1)), frac.x), frac.y).toVar()
    If(bed.x.greaterThan(-RIVER_MARGIN - 0.5), () => {
      const depth = bed.y.sub(p.y).toVar()
      const drift = fastNoise3(vec3(p.xz.mul(0.55), 3)).toVar()
      const speck = fastNoise3(vec3(p.xz.mul(17), 8)).toVar()
      // A ragged edge, so the gravel gives way to turf in tongues instead of along a drawn line.
      const ragged = drift.mul(0.5).add(speck.mul(0.12)).toVar()
      const weight = smoothstep(-RIVER_MARGIN, 0.15, bed.x.add(ragged))
        .mul(smoothstep(-BANK_RISE, -0.12, depth.add(ragged.mul(0.3))))
        .mul(smoothstep(0.42, 0.72, view.normal.y)).mul(float(1).sub(smoothstep(reach * 0.72, reach, view.distance))).toVar()
      If(weight.greaterThan(0.001), () => {
        // Finer sediment settles where the water slows and thins.
        const current = bed.z.mul(smoothstep(-0.25, 0.7, depth)).add(drift.mul(0.3)).clamp(0, 1).toVar()
        const bent = view.sun.xz.mul(0.7).toVar()
        const light = vec3(bent.x, float(1).sub(bent.dot(bent)).max(0.1).sqrt(), bent.y).toVar()
        const sunny = smoothstep(0.02, 0.3, view.sun.y).mul(view.daylight).mul(0.8).toVar()
        const flat = view.normal.dot(light).max(0.25).toVar()
        const colour = mix(vec3(0.15, 0.13, 0.1), vec3(0.235, 0.202, 0.155), smoothstep(-0.1, 0.45, current.add(speck.mul(0.12))))
          .mul(speck.mul(0.16).add(1)).toVar()

        const layer = (size: number, shift: number, fill: Node, relief: number): void => {
          const blur = view.pixel.div(size).toVar()
          const near = float(1).sub(smoothstep(0.1, 0.38, blur)).toVar()
          const far = mix(colour, vec3(...FAR_STONE).mul(0.88), fill.mul(0.62))
          If(near.greaterThan(0.002), () => {
            const s = stones(p.xz.add(shift), size, fill).toVar()
            const lean = s.yz.mul(s.x.oneMinus().mul(0.62).add(0.38)).mul(relief).toVar()
            const facing = view.normal.add(vec3(lean.x, 0, lean.y)).normalize()
            const lit = mix(float(1), facing.dot(light).max(0).div(flat), sunny).clamp(0.3, 1.5)
            // Little sky reaches down between stones.
            const crevice = smoothstep(-0.1, 0.62, s.x).mul(0.52).add(0.48)
            const face = stoneColour(s.w).mul(speck.mul(0.14).add(1)).mul(lit).mul(crevice)
            const under = colour.mul(smoothstep(0, 1.5, s.x.negate()).mul(0.5).add(0.5))
            const drawn = mix(under, face, smoothstep(0, blur.mul(3).add(0.07), s.x))
            colour.assign(mix(far, drawn, near))
          }).Else(() => { colour.assign(far) })
        }
        layer(0.09, 3.1, smoothstep(0.03, 0.4, current).mul(0.94), 0.75)
        layer(0.31, 7.7, smoothstep(0.12, 0.85, current).mul(0.62).add(0.06), 0.8)
        if (!view.lean) layer(0.86, 1.9, smoothstep(0.3, 0.9, current).mul(0.24), 0.8)

        // Wet stone is darker. It dries over a hand's height above the water, unevenly, and is the
        // same wet stone below it, so nothing marks the waterline but the water.
        const dry = smoothstep(0.03, 0.36, depth.negate().add(ragged.mul(0.16)))
        const film = smoothstep(0.08, 0.7, depth).mul(drift.mul(0.4).add(0.6))
        colour.mulAssign(mix(float(0.66), float(1.12), dry))
        colour.mulAssign(mix(vec3(1), vec3(0.93, 0.86, 0.68), film))
        out.assign(mix(out, max(colour, 0), weight))
      })
    })
  })
}
