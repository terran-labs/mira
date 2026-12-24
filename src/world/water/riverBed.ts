// @ts-nocheck
import { Color, Vector3, Vector4, type Scene } from 'three/webgpu'
import { Fn, If, cos, float, floor, fract, max, mix, renderGroup, select, sin, smoothstep, step, uniform, uniformArray, vec2, vec3, vec4 } from 'three/tsl'
import { defineParam } from '../../../shared/params'
import { fastNoise3 } from '../../core/shaderF16'
import { riverSpeed } from '../terrain/lava'
import { paletteFor } from '../terrain/palettes'
import { causticWeb, riverCausticScale, riverCaustics } from './caustics'
import type { ContainedHalfWidth } from './falls'
import { seaNoiseTime } from './seaDetail'

type Point = { x: number; y: number; z: number }
/** `halves`: how far the water drawn reaches either side of each point (falls.ts computeContainedHalfWidths). */
type Reach = { width: number; points: readonly (Point & { blend?: number })[]; halves?: readonly ContainedHalfWidth[] }
/** Soil remains bare just above and outside the water. */
export const RIVER_MARGIN = 0.85
export const BANK_RISE = 0.48

// Posts 4 m apart round the camera, 56 m each way. It moves by whole cells, so a stone stays put.
// Four floats per post, under the 16 KiB uniform limit even on WebGL.
const N = 29, CELL = 4, MID = (N - 1) / 2
const fields = new WeakMap<Scene, RiverBed>()
export function setRiverBed(scene: Scene, reaches: readonly Reach[], size: number, speed: number, look = 2): void {
  if (reaches.length) fields.set(scene, new RiverBed(reaches, size, speed, look))
  else fields.delete(scene)
}

/** The average stone, for ground too far away to draw them one by one. */
const FAR_STONE = [0.195, 0.182, 0.158] as const
const ALPINE_LOOK = 2

export class RiverBed {
  readonly rows = Array.from({ length: N * N + 1 }, () => new Vector4())
  private readonly nearest = new Float32Array(N * N)
  private cx = NaN
  private cz = NaN
  /** The local rock, by which river stones lean away from plain granite. */
  readonly tint = new Vector3(1, 1, 1)
  /** Metres over which the gravel gives way to the ground. Alpine turf ends at a line; softer worlds do not. */
  private readonly soft: number = 0
  constructor(private readonly reaches: readonly Reach[], private readonly size: number, private readonly speed: number, look = 2) {
    const { rockDark, rockLight, groundDark, groundLight } = paletteFor(look)
    const rock = new Color(rockDark).lerp(new Color(rockLight), 0.5)
    const luma = Math.max(0.01, rock.r * 0.2126 + rock.g * 0.7152 + rock.b * 0.0722)
    if (look === ALPINE_LOOK) this.tint.lerp(new Vector3(rock.r, rock.g, rock.b).divideScalar(luma), 0.45)
    else {
      // Elsewhere the stones are the world's own, as light or dark as it is: granite made a black line
      // along a pale Archipelago bank and a white apron in the Swamp.
      rock.lerp(new Color(groundDark).lerp(new Color(groundLight), 0.5), 0.3)
      this.tint.set(rock.r / FAR_STONE[0], rock.g / FAR_STONE[1], rock.b / FAR_STONE[2]).multiplyScalar(0.9).clampScalar(0.15, 2.4)
      this.soft = 0.4
    }
  }

  update(x: number, z: number): void {
    const cx = Math.round(x / CELL), cz = Math.round(z / CELL)
    if (cx === this.cx && cz === this.cz) return
    this.cx = cx
    this.cz = cz
    const ox = (cx - MID) * CELL, oz = (cz - MID) * CELL
    this.rows[0].set(ox, oz, 0, this.soft)
    this.nearest.fill(Infinity)
    for (let k = 1; k < this.rows.length; k++) this.rows[k].set(-12, 0, 0, 0)
    for (const { width, points, halves } of this.reaches) {
      const half = width / 2
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1], b = points[i]
        // Out on a lake the lake's own bed shows.
        if ((a.blend ?? 0) > 0.99 && (b.blend ?? 0) > 0.99) continue
        const dx = b.x - a.x, dz = b.z - a.z
        const length = Math.hypot(dx, dz)
        if (length < 1e-5) continue
        // Stones lie across the river's planned width even where its water is pinched, but none stay on
        // the dry hillside beside a fall.
        const planned = half * Math.max(0, Math.min(1, 2 - 2.5 * (a.y - b.y) / length))
        const left0 = Math.max(planned, halves?.[i - 1].left ?? half), left1 = Math.max(planned, halves?.[i].left ?? half)
        const right0 = Math.max(planned, halves?.[i - 1].right ?? half), right1 = Math.max(planned, halves?.[i].right ?? half)
        const reach = Math.max(left0, left1, right0, right1) + CELL * 2
        const ax = a.x + Math.round((cx * CELL - a.x) / this.size) * this.size - ox
        const az = a.z + Math.round((cz * CELL - a.z) / this.size) * this.size - oz
        const from = Math.max(0, Math.ceil((ax + Math.min(0, dx) - reach) / CELL))
        const to = Math.min(N - 1, Math.floor((ax + Math.max(0, dx) + reach) / CELL))
        if (to < from) continue
        const lo = Math.max(0, Math.ceil((az + Math.min(0, dz) - reach) / CELL))
        const hi = Math.min(N - 1, Math.floor((az + Math.max(0, dz) + reach) / CELL))
        if (hi < lo) continue
        const flow = riverSpeed((a.y - b.y) / length, this.speed) / Math.max(this.speed, 0.1)
        const prev = points[Math.max(0, i - 2)], next = points[Math.min(points.length - 1, i + 1)]
        const turn = ((a.x - prev.x) * dz - (a.z - prev.z) * dx + dx * (next.z - b.z) - dz * (next.x - b.x))
          / (length * Math.max(0.1, Math.hypot(a.x - prev.x, a.z - prev.z) + Math.hypot(next.x - b.x, next.z - b.z)))
        for (let j = lo; j <= hi; j++) for (let k = from; k <= to; k++) {
          const rx = k * CELL - ax, rz = j * CELL - az
          const t = Math.max(0, Math.min(1, (rx * dx + rz * dz) / (length * length)))
          const d = Math.hypot(rx - t * dx, rz - t * dz)
          const index = j * N + k
          if (d >= reach || d >= this.nearest[index]) continue
          this.nearest[index] = d
          const side = dx * rz - dz * rx, inside = turn * side / (length * half)
          const shore = side > 0 ? right0 + (right1 - right0) * t : left0 + (left1 - left0) * t
          // Deposit finer material on the inside of a curve and along slow margins.
          this.rows[index + 1].set(shore - d, a.y + (b.y - a.y) * t,
            Math.max(0, Math.min(1, flow + 0.28 * (1 - d / shore) - inside * 1.6)), shore)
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

const RP = (uniform(new Vector4()) as Node).setGroup(renderGroup).onRenderUpdate(() => { const r = (globalThis as any).__rp ?? {}; RP.value.set(r.bed ?? 0, r.mid ?? 0, r.big ?? 0, r.dapple ?? 0) })
const RQ = (uniform(new Vector4()) as Node).setGroup(renderGroup).onRenderUpdate(() => { const r = (globalThis as any).__rp ?? {}; RQ.value.set(r.speck ?? 0, r.patches ?? 0, r.drift ?? 0, 0) })
const PLAIN_ROCK = new Vector3(1, 1, 1)
const rockTint = (uniform(PLAIN_ROCK) as Node).setGroup(renderGroup).onRenderUpdate(
  ({ scene }: { scene: Scene }) => { rockTint.value = fields.get(scene)?.tint ?? PLAIN_ROCK })
const dapple = (uniform(riverCaustics.value) as Node).setGroup(renderGroup).onRenderUpdate(() => riverCaustics.value)
const dappleScale = (uniform(riverCausticScale.value) as Node).setGroup(renderGroup).onRenderUpdate(() => riverCausticScale.value)

/**
 * How many sizes of stone the bed draws near the camera: cobbles, then boulders, then pebbles. A size
 * left out is not there at all; with none the bed is its far colour. Each size costs four stones a pixel, so
 * the quality level sets it (PRESET_TABLE). A uniform, so a change of level builds nothing.
 */
export const riverStones = defineParam<number>({
  id: 'water.riverStones', label: 'River bed: sizes of stone drawn', group: 'Water', scope: 'client',
  default: 3, min: 0, max: 3, step: 1,
})
const sizes = (uniform(riverStones.value) as Node).setGroup(renderGroup).onRenderUpdate(() => riverStones.value)

/** Four random numbers for a cell, from integer coordinates, without a sine. */
const hash4 = (cell: Node): Node => {
  const a = fract(vec4(cell, cell).mul(vec4(0.1031, 0.103, 0.0973, 0.1099))).toVar()
  const b = a.add(a.dot(a.wzxy.add(33.33))).toVar()
  return fract(b.xxyz.add(b.yzzw).mul(b.zywx))
}

/** The stone of one cell seen from `q`: an oval of its own size, turn and outline. As `stones`. */
const stoneAt: Node = Fn(([q, cell, fill]: Node[]) => {
  const h = hash4(cell).toVar()
  const d = q.sub(cell).sub(0.5).sub(h.xy.sub(0.5).mul(0.5)).toVar()
  const turn = h.z.mul(6.2832).toVar(), c = cos(turn).toVar(), s = sin(turn).toVar()
  // Many small stones to each large one, as a river sorts them.
  const radius = h.w.mul(h.w).mul(0.24).add(0.25)
  const long = d.x.mul(c).add(d.y.mul(s)), wide = d.y.mul(c).sub(d.x.mul(s)).mul(fract(h.z.mul(7.3)).mul(0.65).add(1.1))
  const e: Node = vec2(long, wide).div(radius).toVar()
  e.addAssign(sin(e.yx.mul(2.4).add(h.w.mul(21))).mul(0.12))
  const rim = float(1).sub(e.dot(e)).sub(step(fill, fract(h.x.mul(31.7).add(h.y.mul(17.3)))).mul(9))
  return vec4(rim, e.x.mul(c).sub(e.y.mul(s)), e.x.mul(s).add(e.y.mul(c)), fract(h.x.add(h.w.mul(3.7))))
}, { q: 'vec2', cell: 'vec2', fill: 'float', return: 'vec4' } as never)

/**
 * One layer of water-worn stones at `q`, in cells, `fill` of the cells holding one. Where two meet
 * the taller covers the other. Returns x: 1 at the crown, 0 at the rim, below 0 off the stone; yz:
 * how far the surface leans outward there; w: the stone's own random number.
 * An oval reaches at most 0.8 of a cell from its cell's middle, so the nearest four cells suffice.
 * Both are shader functions, so three layers of stones cost one copy of the code.
 */
const stones: Node = Fn(([q, fill]: Node[]) => {
  const out: Node = vec4(-9, 0, 0, 0).toVar(), best = float(-99).toVar()
  const corner = floor(q.sub(0.5)).toVar()
  for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    const s: Node = stoneAt(q, corner.add(vec2(i, j)), fill).toVar()
    const rank = select(s.x.greaterThan(0), s.x.mul(s.w.add(0.5)), s.x).toVar()
    If(rank.greaterThan(best), () => { best.assign(rank); out.assign(s) })
  }
  return out
}, { q: 'vec2', fill: 'float', return: 'vec4' } as never)

/** What a stone is made of: slate to granite, some sandstone, a little ironstone and quartz. */
function stoneColour(seed: Node): Node {
  const kind = fract(seed.mul(23.1)).toVar()
  const rock = mix(vec3(0.125, 0.12, 0.112), vec3(0.255, 0.238, 0.21), fract(seed.mul(9.7))).toVar()
  rock.assign(mix(rock, vec3(0.255, 0.205, 0.15), smoothstep(0.58, 0.8, kind)))
  rock.assign(mix(rock, vec3(0.185, 0.135, 0.102), step(0.92, kind)))
  rock.assign(mix(rock, vec3(0.35, 0.335, 0.3), step(0.975, kind)))
  return rock
}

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
  /** Phones up to High compile no pebbles, the smallest of the three sizes. */
  lean: boolean
  /** How much of the dapple the bed must carry because the water over it cannot light it; null for none. */
  dapple: Node | null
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
  If(origin.z.greaterThan(0).and(RP.x.lessThan(0.5)).and(view.distance.lessThan(reach)), () => {
    const grid = p.xz.sub(origin.xy).div(CELL).clamp(0, N - 1.001).toVar()
    const offset: Node = floor(grid).toVar()
    const id = offset.x.add(offset.y.mul(N)).add(1).toInt().toVar()
    const frac: Node = fract(grid)
    const bed: Node = mix(mix(field.element(id), field.element(id.add(1)), frac.x),
      mix(field.element(id.add(N)), field.element(id.add(N + 1)), frac.x), frac.y).toVar()
    If(bed.x.greaterThan(-RIVER_MARGIN - 0.5), () => {
      // The sheet is not flat to its edge: it rolls down over the outer half of the channel and dives
      // into the bank beyond it (surface.ts buildRiverSurface). Shade the stones by the water drawn.
      const nominal = bed.y.sub(p.y).toVar()
      const roll = float(0.52).sub(bed.x.div(bed.w.max(0.5))).div(0.52).clamp(0, 1).toVar()
      const depth = mix(max(nominal.sub(roll.mul(roll).mul(bed.w).mul(0.18)), nominal.min(0.08)), float(-0.35),
        bed.x.negate().div(1.25).clamp(0, 1)).toVar()
      const drift = float(0).toVar(); If(RQ.z.lessThan(0.5), () => { drift.assign(fastNoise3(vec3(p.xz.mul(0.55), 3))) })
      // Grain about 6 cm across, gone before it is finer than a pixel.
      const speck = float(0).toVar(), grain = float(1).sub(smoothstep(0.02, 0.045, view.pixel)).toVar()
      If(grain.greaterThan(0.01).and(RQ.x.lessThan(0.5)), () => { speck.assign(fastNoise3(vec3(p.xz.mul(17), 8)).mul(grain)) })
      // A ragged edge, so the gravel gives way to turf in tongues instead of along a drawn line.
      const patches = float(0).toVar(); If(RQ.y.lessThan(0.5), () => { patches.assign(fastNoise3(vec3(p.xz.mul(2.6), 5))) })
      const ragged = drift.mul(0.4).add(patches.mul(0.4)).add(speck.mul(0.1)).toVar()
      // The gravel ends at a line, not a smear: narrow, uneven, and never thinner than a pixel.
      const soft = view.pixel.mul(1.5).max(0.05).max(origin.w).toVar()
      // Off Alpine, none lies on the hillside beside a fall.
      const slide = smoothstep(0, 1.5, bed.x).oneMinus().mul(origin.w.mul(0.5)).toVar()
      const weight = smoothstep(soft.negate(), soft, bed.x.add(ragged).add(0.5))
        .mul(smoothstep(soft.mul(-0.4), soft.mul(0.4), depth.add(ragged.mul(0.24)).add(0.17)))
        .mul(smoothstep(slide.add(0.5), slide.add(0.78), view.normal.y)).mul(float(1).sub(smoothstep(reach * 0.86, reach, view.distance))).toVar()
      If(weight.greaterThan(0.001), () => {
        // Finer sediment settles where the water slows and thins.
        const current = bed.z.mul(smoothstep(-0.3, 0.6, depth).mul(0.5).add(0.5)).add(drift.mul(0.3)).clamp(0, 1).toVar()
        const bent = view.sun.xz.mul(0.7).toVar()
        const light = vec3(bent.x, float(1).sub(bent.dot(bent)).max(0.1).sqrt(), bent.y).toVar()
        const sunny = smoothstep(0.02, 0.3, view.sun.y).mul(view.daylight).mul(0.8).toVar()
        const flat = view.normal.dot(light).max(0.25).toVar()
        const colour = mix(vec3(0.15, 0.13, 0.1), vec3(0.235, 0.202, 0.155), smoothstep(-0.1, 0.45, current.add(speck.mul(0.12))))
          .mul(speck.mul(0.16).add(1)).toVar()

        // Laid along the slope, not straight down through it, so a steep bank does not stretch its stones.
        const laid = p.xz.add(view.normal.xz.mul(depth.clamp(-1, 2).div(view.normal.y.add(1)))).toVar()
        const mottle = patches.mul(0.22).add(drift.mul(0.12)).add(0.92).toVar()
        const layer = (size: number, shift: number, fill: Node, relief: number): void => {
          const blur = view.pixel.div(size).toVar()
          const near = float(1).sub(smoothstep(0.16, 0.5, blur)).toVar()
          const far = mix(colour, vec3(...FAR_STONE).mul(mottle), fill.mul(0.62))
          If(near.greaterThan(0.002).and(sizes.greaterThan(0.5)), () => {
            const s = stones(laid.add(shift).div(size), fill).toVar()
            const lean = s.yz.mul(s.x.oneMinus().mul(0.62).add(0.38)).mul(relief).toVar()
            const facing = view.normal.add(vec3(lean.x, 0, lean.y)).normalize()
            const lit = mix(float(1), facing.dot(light).max(0).div(flat), sunny).clamp(0.3, 1.5)
            // A little less sky reaches the foot of a stone, and its shadow lies on one side only.
            const face = stoneColour(s.w).mul(speck.mul(0.2).add(1)).mul(lit).mul(smoothstep(-0.1, 0.35, s.x).mul(0.22).add(0.78))
            const away = s.yz.div(s.yz.dot(s.yz).max(0.01).sqrt()).dot(bent).mul(-1.5).clamp(0, 1).mul(sunny)
            const under = colour.mul(float(1).sub(smoothstep(0, 0.9, s.x.negate()).oneMinus().mul(away.mul(0.45).add(0.16))))
            const drawn = mix(under, face, smoothstep(0, blur.mul(3).add(0.07), s.x))
            colour.assign(mix(far, drawn, near))
          }).Else(() => { colour.assign(far) })
        }
        if (!view.lean) If(sizes.greaterThan(2.5), () => layer(0.085, 3.1, smoothstep(0.02, 0.3, current).mul(0.96), 0.75))
        layer(0.21, 7.7, smoothstep(0.08, 0.5, current).mul(0.86).add(0.06), 0.8)
        If(sizes.greaterThan(1.5), () => layer(0.47, 1.9, smoothstep(0.25, 0.85, current).mul(0.5), 0.8))

        // Wet stone is darker and richer. A damp band a few centimetres high runs along the water,
        // uneven, and above it the gravel is dry: pale and a little chalky.
        const dry = smoothstep(0.045, 0.1, depth.negate().add(ragged.mul(0.07)))
        const film = smoothstep(0.08, 0.7, depth).mul(drift.mul(0.4).add(0.6))
        const grey = vec3(colour.dot(vec3(0.2126, 0.7152, 0.0722))).toVar()
        colour.assign(mix(colour.mul(0.7), mix(grey, colour, 0.6).mul(1.15), dry))
        colour.mulAssign(mix(vec3(1), vec3(0.93, 0.86, 0.68), film))
        colour.mulAssign(rockTint)
        // Water that draws no refracted bed cannot light it (surface.ts bedLight): every phone, and
        // Safari on a computer. There the bed carries the moving dapple itself, under the water only.
        if (view.dapple) {
          // The depth of the water over it cools and dims the stones too, as absorption does on desktop.
          colour.mulAssign(mix(vec3(1), vec3(0.58, 0.73, 0.75), smoothstep(0.02, 1.3, depth).mul(view.dapple)))
          const wet = smoothstep(0.05, 0.4, depth).mul(float(1).sub(smoothstep(2, 4, depth)))
          If(RP.w.lessThan(0.5), () => { colour.mulAssign(causticWeb(p.xz.mul(dappleScale), seaNoiseTime).mul(wet).mul(sunny).mul(dapple).mul(view.dapple).mul(1.65).add(1)) })
        }
        out.assign(mix(out, max(colour, 0), weight))
      })
    })
  })
}
