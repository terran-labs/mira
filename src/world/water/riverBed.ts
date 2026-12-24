import { Color, DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, SRGBColorSpace, Vector3, Vector4, type Scene } from 'three/webgpu'
import { Fn, If, cos, float, floor, fract, max, mix, renderGroup, select, sin, smoothstep, step, texture, uniform, uniformArray, vec2, vec3, vec4 } from 'three/tsl'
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
/** Still water whose shore is a bank too. */
type Pool = { x: number; z: number; radius: number; surface: number }
/** How far outside a river's planned edge its drawn water may still lie over the ground. */
export const RIVER_MARGIN = 0.85

// The bank (#816, the owner, 24 December 2026: "blend the pebble texture river bottom into the grass
// texture riverside very, very, very more smoothly"). One number, 0 at the waterline and 1 in full
// turf, orders everything on it: wet pebbles, silt, bare earth with scattered stones, thin grass,
// turf. It counts metres from the water and metres above it together, so level ground gets a wide
// bank and a cut one a narrow bank. The shader and the planting (groundcover.ts) both use it.
export const riverBankWidth = defineParam<number>({
  id: 'water.bankWidth', label: 'River bank: metres from water to full turf on level ground', group: 'Water', scope: 'client',
  default: 5.5, min: 0.5, max: 7, step: 0.1,
})
export const riverBankRise = defineParam<number>({
  id: 'water.bankRise', label: 'River bank: metres above the water to full turf on a steep bank', group: 'Water', scope: 'client',
  default: 2, min: 0.2, max: 4, step: 0.1,
})
export const riverBankWet = defineParam<number>({
  id: 'water.bankWet', label: 'River bank: metres above the water that stay damp', group: 'Water', scope: 'client',
  default: 0.45, min: 0.05, max: 1.5, step: 0.05,
})
export const riverBankStones = defineParam<number>({
  id: 'water.bankStones', label: 'River bank: how far up the stones scatter (1 to the turf)', group: 'Water', scope: 'client',
  default: 0.85, min: 0.1, max: 1.3, step: 0.05,
})
/** No bank reaches further than this from the water, metres. */
export const BANK_REACH = 10
/** The two that decide what grows: a change replants. */
export const bankSetting = (): number => riverBankWidth.value * 100 + riverBankRise.value
/** Where along the bank half the ground is turf. */
const TURF_HALF = 0.7
/** Past here, noise and all, the bank is over. */
const BANK_END = 1.6

/** Where `out` metres outside the water's edge and `rise` metres above it lie on the bank. */
export const bankAt = (out: number, rise: number): number =>
  Math.max(0, out) / (riverBankWidth.value * 0.9) + Math.max(0, rise) / riverBankRise.value
/** The share of full grass standing there: 0 on the stones, 1 in the turf. */
export function bankGrass(at: number): number {
  const t = Math.max(0, Math.min(1, at - TURF_HALF + 0.5))
  return t * t * (3 - 2 * t)
}

// Posts 4 m apart round the camera, 56 m each way. It moves by whole cells, so a stone stays put.
// Four floats per post, under the 16 KiB uniform limit even on WebGL.
const N = 29, CELL = 4, MID = (N - 1) / 2
const fields = new WeakMap<Scene, RiverBed>()
export function setRiverBed(scene: Scene, reaches: readonly Reach[], size: number, speed: number, look = 2, pools: readonly Pool[] = []): void {
  if (!reaches.length && !pools.length) { fields.delete(scene); return }
  fields.set(scene, new RiverBed(reaches, size, speed, look, pools))
  anyRiver = true
  drawGravel()
}

/** The average stone, for ground too far away to draw them one by one. */
const FAR_STONE = [0.195, 0.182, 0.158] as const
const ALPINE_LOOK = 2
const lumaOf = (r: number, g: number, b: number): number => r * 0.2126 + g * 0.7152 + b * 0.0722

export class RiverBed {
  readonly rows = Array.from({ length: N * N + 1 }, () => new Vector4())
  private readonly nearest = new Float32Array(N * N)
  private cx = NaN
  private cz = NaN
  /** The local rock, by which river stones lean away from plain granite. */
  readonly tint = new Vector3(1, 1, 1)
  /** The bare earth between the stones and the turf, over `tint`. */
  readonly earth = new Vector3()
  /** 1 on worlds whose stones keep off the hillside beside a fall: all but Alpine. */
  private readonly gentle: number = 0
  constructor(private readonly reaches: readonly Reach[], private readonly size: number, private readonly speed: number, look = 2,
    private readonly pools: readonly Pool[] = []) {
    const { rockDark, rockLight, groundDark, groundLight, shore } = paletteFor(look)
    const rock = new Color(rockDark).lerp(new Color(rockLight), 0.5)
    const luma = Math.max(0.01, lumaOf(rock.r, rock.g, rock.b))
    if (look === ALPINE_LOOK) this.tint.lerp(new Vector3(rock.r, rock.g, rock.b).divideScalar(luma), 0.45)
    else {
      // Elsewhere the stones are the world's own, as light or dark as it is: granite made a black line
      // along a pale Archipelago bank and a white apron in the Swamp.
      rock.lerp(new Color(groundDark).lerp(new Color(groundLight), 0.5), 0.3)
      this.tint.set(rock.r / FAR_STONE[0], rock.g / FAR_STONE[1], rock.b / FAR_STONE[2]).multiplyScalar(0.9).clampScalar(0.15, 2.4)
      this.gentle = 1
    }
    // Soil of the world's own rock and shore. Its brightness lies between the stones' and the ground's:
    // darker than both, it drew a new dark line along the Swamp's banks.
    const earth = new Color(rockDark).lerp(new Color(shore), 0.45)
    if (earth.r > earth.b) { earth.r *= 1.06; earth.b *= 0.78 }
    const stone = lumaOf(FAR_STONE[0] * this.tint.x, FAR_STONE[1] * this.tint.y, FAR_STONE[2] * this.tint.z)
    const ground = new Color(groundDark).lerp(new Color(groundLight), 0.5)
    earth.multiplyScalar(0.8 * Math.sqrt(stone * lumaOf(ground.r, ground.g, ground.b)) / Math.max(0.01, lumaOf(earth.r, earth.g, earth.b)))
    this.earth.set(earth.r, earth.g, earth.b).divide(this.tint)
  }

  update(x: number, z: number): void {
    const cx = Math.round(x / CELL), cz = Math.round(z / CELL)
    if (cx === this.cx && cz === this.cz) return
    this.cx = cx
    this.cz = cz
    const ox = (cx - MID) * CELL, oz = (cz - MID) * CELL
    this.rows[0].set(ox, oz, 0, this.gentle)
    this.nearest.fill(Infinity)
    for (let k = 1; k < this.rows.length; k++) this.rows[k].set(-16, 0, 0, 0)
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
        // Far enough that every post round a spot on the bank knows the water's level.
        const reach = Math.max(left0, left1, right0, right1) + CELL * 4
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
    // A pool's shore follows the ground, not its circle, so its posts carry only its level and a
    // negative last number: the shader finds the distance from the slope.
    for (const { x, z, radius, surface } of this.pools) {
      const px = x + Math.round((cx * CELL - x) / this.size) * this.size - ox, pz = z + Math.round((cz * CELL - z) / this.size) * this.size - oz
      const reach = radius + CELL * 4
      const from = Math.max(0, Math.ceil((px - reach) / CELL)), to = Math.min(N - 1, Math.floor((px + reach) / CELL))
      const lo = Math.max(0, Math.ceil((pz - reach) / CELL)), hi = Math.min(N - 1, Math.floor((pz + reach) / CELL))
      for (let j = lo; j <= hi; j++) for (let k = from; k <= to; k++) {
        const d = Math.hypot(k * CELL - px, j * CELL - pz), row = this.rows[j * N + k + 1]
        // Beside a river the river's own posts stand, unless they lie well outside its water.
        if (d >= reach || (row.w > 0 && row.x > -CELL) || radius - d < row.x) continue
        row.set(radius - d, surface, 0.35, -CELL)
        this.rows[0].z = 1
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

const PLAIN_ROCK = new Vector3(1, 1, 1)
const rockTint = (uniform(PLAIN_ROCK) as Node).setGroup(renderGroup).onRenderUpdate(
  ({ scene }: { scene: Scene }) => { rockTint.value = fields.get(scene)?.tint ?? PLAIN_ROCK })
const earthTint = (uniform(PLAIN_ROCK) as Node).setGroup(renderGroup).onRenderUpdate(
  ({ scene }: { scene: Scene }) => { earthTint.value = fields.get(scene)?.earth ?? PLAIN_ROCK })
/** x: 1 / the bank's width, y: 1 / its rise, z: the height that stays damp, w: how far up the stones scatter. */
const bankShape = (uniform(new Vector4()) as Node).setGroup(renderGroup).onRenderUpdate(() => {
  bankShape.value.set(1 / riverBankWidth.value, 1 / riverBankRise.value, riverBankWet.value, riverBankStones.value)
})
const dapple = (uniform(riverCaustics.value) as Node).setGroup(renderGroup).onRenderUpdate(() => riverCaustics.value)
const dappleScale = (uniform(riverCausticScale.value) as Node).setGroup(renderGroup).onRenderUpdate(() => riverCausticScale.value)

/**
 * How many sizes of stone the bed draws near the camera: cobbles, then boulders, then pebbles. A size
 * left out is not there at all; with none the bed is its far colour. Each size costs four stones a pixel, so
 * the quality level sets it (PRESET_TABLE). A uniform, so a change of level builds nothing. Phones up to
 * High do not read it: their gravel is one texture (`gravelPixels`), the same price for every size.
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
  // Where stones thin out they shrink away one by one; none is cut in half.
  const rim = float(1).sub(e.dot(e)).sub(fract(h.x.mul(31.7).add(h.y.mul(17.3))).sub(fill).add(0.03).max(0).mul(40).min(9))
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

/** Metres one repeat of the drawn gravel covers, and its texels across. */
const GRAVEL_SPAN = 5.04, GRAVEL_SIZE = 512

/**
 * The gravel phones up to High read, drawn once in code: colour, and height in alpha (0 on the sand, 1 at
 * the crown of a large stone). The same ovals, colours and sizes as `stones`, laid small to large, the
 * taller over the lower, and tiling. Working them out for each pixel cost a Pixel 11 Pro 1.7 to
 * 1.9 ms a frame at Medium (23 December 2026).
 */
export function gravelPixels(size = GRAVEL_SIZE): Uint8Array {
  let seed = 816
  const random = (): number => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  // A table, not Math.sin: this runs two million times, once, before the browser has warmed to it.
  const wave = Float32Array.from({ length: 256 }, (_, i) => Math.sin(i * Math.PI / 128) * 0.12)
  const ease = (a: number, b: number, x: number): number => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
  const count = size * size, height = new Float32Array(count), foot = new Float32Array(count).fill(1)
  const albedo = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) {
    const grit = 0.92 + random() * 0.16
    albedo[i * 3] = 0.2 * grit; albedo[i * 3 + 1] = 0.172 * grit; albedo[i * 3 + 2] = 0.132 * grit
  }
  for (const [cells, fill, tall] of [[60, 0.9, 0.35], [24, 0.8, 0.7], [10, 0.3, 1]] as const) {
    const cell = size / cells
    for (let j = 0; j < cells; j++) for (let k = 0; k < cells; k++) {
      const h = [random(), random(), random(), random(), random(), random()]
      if (h[4] > fill) continue
      const x = (k + 0.5 + (h[0] - 0.5) * 0.5) * cell, z = (j + 0.5 + (h[1] - 0.5) * 0.5) * cell
      const c = Math.cos(h[2] * 6.2832), sn = Math.sin(h[2] * 6.2832)
      // Many small stones to each large one, as a river sorts them.
      const radius = (0.25 + h[3] * h[3] * 0.24) * cell, wide = 1.1 + 0.65 * h[5]
      const kind = random(), tone = random(), sand = ease(0.58, 0.8, kind)
      let rgb = [0.125 + 0.13 * tone, 0.12 + 0.118 * tone, 0.112 + 0.098 * tone]
      rgb = [rgb[0] + (0.255 - rgb[0]) * sand, rgb[1] + (0.205 - rgb[1]) * sand, rgb[2] + (0.15 - rgb[2]) * sand]
      if (kind > 0.975) rgb = [0.33, 0.318, 0.286]
      else if (kind > 0.92) rgb = [0.185, 0.135, 0.102]
      const reach = Math.ceil(radius * 1.45), bend = h[3] * 21
      for (let dz = -reach; dz <= reach; dz++) for (let dx = -reach; dx <= reach; dx++) {
        const px = Math.floor(x) + dx, pz = Math.floor(z) + dz, ox = px + 0.5 - x, oz = pz + 0.5 - z
        const u = (ox * c + oz * sn) / radius, v = (oz * c - ox * sn) * wide / radius
        if (u * u + v * v > 2.6) continue
        const eu = u + wave[(v * 2.4 + bend) * 40.744 & 255], ev = v + wave[(u * 2.4 + bend) * 40.744 & 255]
        const rim = 1 - eu * eu - ev * ev
        if (rim <= -0.9) continue
        const at = ((pz % size + size) % size) * size + (px % size + size) % size
        if (rim <= 0) { if (height[at] < tall * 0.5) foot[at] = Math.min(foot[at], 0.74 + 0.26 * ease(0, 0.9, -rim)); continue }
        const top = tall * Math.sqrt(rim) * (0.6 + 0.4 * h[5])
        if (top <= height[at]) continue
        height[at] = top
        foot[at] = 1
        // Less sky reaches the foot of a stone.
        const light = (0.72 + 0.32 * ease(-0.1, 0.45, rim)) * (0.94 + 0.12 * random())
        for (let i = 0; i < 3; i++) albedo[at * 3 + i] = rgb[i] * light
      }
    }
  }
  const data = new Uint8Array(count * 4)
  const srgb = Uint8Array.from({ length: 4096 }, (_, i) => Math.round(255 * Math.max(0, 1.055 * Math.pow(i / 4095, 1 / 2.4) - 0.055)))
  for (let i = 0; i < count; i++) {
    for (let c = 0; c < 3; c++) data[i * 4 + c] = srgb[Math.min(4095, albedo[i * 3 + c] * foot[i] * 4095 | 0)]
    data[i * 4 + 3] = Math.round(255 * Math.min(1, height[i]))
  }
  return data
}
let gravelMap: DataTexture | null = null, gravelDrawn = false, anyRiver = false
/** Fill the gravel in, once there is both a river and a shader that reads it. Phones feel it: the
 *  first version took a Pixel 11 Pro 0.2 s. */
function drawGravel(): void {
  if (gravelDrawn || !gravelMap || !anyRiver) return
  gravelDrawn = true
  gravelMap.image.data = gravelPixels()
  gravelMap.needsUpdate = true
}
function gravelTexture(): DataTexture {
  if (gravelMap) return gravelMap
  const map = gravelMap = new DataTexture(new Uint8Array(GRAVEL_SIZE * GRAVEL_SIZE * 4), GRAVEL_SIZE, GRAVEL_SIZE)
  map.name = 'River gravel'
  map.colorSpace = SRGBColorSpace
  map.wrapS = map.wrapT = RepeatWrapping
  map.magFilter = LinearFilter
  map.minFilter = LinearMipmapLinearFilter
  map.generateMipmaps = true
  map.needsUpdate = true
  drawGravel()
  return map
}

/** Where a pixel lies on the bank, before noise, and how damp it is. */
interface Bank { at: Node; rise: Node; out: Node }

/** How much of the ground is turf: closed above, thin and in tufts lower down, none by the water. */
const turfAt = (at: Node, broad: Node, fine: Node): Node =>
  smoothstep(-0.6, 0.6, at.sub(TURF_HALF).mul(1.5).add(broad.mul(0.55)).add(fine.mul(0.28)))
/** 0 on wet ground, 1 on dry: it dries out gradually with height, and unevenly. */
const dryAt = (bank: Bank, noise: Node): Node =>
  smoothstep(-0.04, noise.mul(0.5).add(1).mul(bankShape.z), max(bank.rise, bank.out.mul(0.12)))

/** The bed on phones up to High: as `shadeRiverBed`, from three readings of the drawn gravel. */
function shadeLeanBed(p: Node, out: Node, view: BedView, bed: Node, depth: Node, bank: Bank, weight: Node): void {
  const uvAt: Node = p.xz.div(GRAVEL_SPAN).toVar()
  const lod: Node = view.pixel.mul(GRAVEL_SIZE / GRAVEL_SPAN).log2().toVar()
  const gravel = (uv: Node, level: Node): Node => (texture(gravelTexture(), uv) as Node).level(level)
  // The same gravel seen 5 times larger, blurred, breaks up the bank; two slow waves shift it.
  const patches = gravel(uvAt.div(5.3).add(0.37), lod.sub(2.4).max(2.5)).a.mul(2.6).sub(0.9).toVar()
  const drift = sin(p.x.mul(0.83).add(sin(p.z.mul(0.61)).mul(1.7))).mul(sin(p.z.mul(0.71).add(sin(p.x.mul(0.47)).mul(1.9)))).mul(0.5).toVar()
  const at = bank.at.add(drift.mul(0.22)).toVar()
  const near = gravel(uvAt, lod).toVar()
  // Up the bank earth covers the gravel: the sand first, the tallest stones last, sooner in one spot than
  // the next. Stones just under it still show through.
  const sink = at.add(patches.mul(0.45).mul(smoothstep(0, 0.3, at))).div(bankShape.w).mul(1.1).sub(0.2).toVar()
  const share = smoothstep(sink, sink.add(0.22), near.a).toVar()
  const shown = max(share, smoothstep(bankShape.w.mul(0.2), bankShape.w, at).oneMinus().mul(0.45)).toVar()
  const current = bed.z.mul(smoothstep(-0.3, 0.6, depth).mul(0.5).add(0.5)).add(drift.mul(0.3)).clamp(0, 1)
  const sunny = smoothstep(0.02, 0.3, view.sun.y).mul(view.daylight).toVar()
  const lit = float(1).toVar()
  // The side of a stone toward the sun rises toward it: the height a little way that way tells which side this is.
  If(share.greaterThan(0.01), () => {
    lit.assign(near.a.sub(gravel(uvAt.add(view.sun.xz.mul(0.0045)), lod).a).mul(sunny).mul(0.9).add(1).clamp(0.55, 1.45))
  })
  // Finer sediment settles over the stones where the water slows and thins, and earth above it.
  const up = smoothstep(0.02, 0.4, at).toVar()
  const silt = mix(vec3(0.17, 0.147, 0.113), earthTint.mul(near.a.mul(0.5).add(0.86)), up).toVar()
  const colour = mix(silt, near.rgb.mul(lit), shown.mul(max(smoothstep(0.02, 0.45, current).mul(0.7).add(0.3).mul(up.oneMinus()), up.mul(0.75))))
    .mul(patches.mul(0.16).add(drift.mul(0.14)).add(1.14)).toVar()
  const dry = dryAt(bank, patches)
  const grey = vec3(colour.dot(vec3(0.2126, 0.7152, 0.0722)))
  colour.assign(mix(colour.mul(0.7), mix(grey, colour, 0.85).mul(1.08), dry).mul(rockTint))
  If(depth.greaterThan(0.02), () => {
    const film = smoothstep(0.08, 0.7, depth).mul(drift.mul(0.4).add(0.6))
    colour.mulAssign(mix(vec3(1), vec3(0.93, 0.86, 0.68), film))
    if (view.dapple) {
      colour.mulAssign(mix(vec3(1), vec3(0.58, 0.73, 0.75), smoothstep(0.02, 1.3, depth).mul(view.dapple)))
      const wet = smoothstep(0.05, 0.4, depth).mul(smoothstep(2, 4, depth).oneMinus())
      colour.mulAssign(causticWeb(p.xz.mul(dappleScale), seaNoiseTime).mul(wet).mul(sunny).mul(dapple).mul(view.dapple).mul(1.32).add(1))
    }
  })
  const turf = turfAt(bank.at, patches.add(drift.mul(0.5)), near.a.sub(0.3)).mul(share.oneMinus())
  out.assign(mix(out, colour, weight.mul(turf.oneMinus())))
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
  /** 1 on a road or a pad: the bank stays off it, the river bed at a ford does not. */
  paved: Node
  /** Metres of ground under one pixel. */
  pixel: Node
  /** Phones up to High read gravel drawn once instead of working each stone out. */
  lean: boolean
  /** How much of the dapple the bed must carry because the water over it cannot light it; null for none. */
  dapple: Node | null
}

/**
 * Lay river sediment over the finished ground colour `out`: silt and sand in slack water, pebbles
 * and cobbles where it runs, wet stone at the margin and dry gravel above it. The stones are lit
 * as rounded, with the sun bent toward the vertical as water bends it. Call inside buildColour,
 * after the cover tint. Reads one uniform block and no texture, except on phones up to High,
 * which read one (`gravelPixels`).
 */
export function shadeRiverBed(p: Node, out: Node, view: BedView): void {
  const origin = field.element(0)
  const reach = (MID - 1) * CELL
  If(origin.z.greaterThan(0).and(view.distance.lessThan(reach)), () => {
    // Four uniform reads for every pixel near a river. On a Pixel 11 Pro at Medium a half float texture, one
    // read, cost about 0.4 ms more, and the ground's vertices with a varying 0.3 to 0.5 ms more (#816).
    const grid = p.xz.sub(origin.xy).div(CELL).clamp(0, N - 1.001).toVar()
    const offset: Node = floor(grid).toVar()
    const id = offset.x.add(offset.y.mul(N)).add(1).toInt().toVar()
    const frac: Node = fract(grid)
    const bed: Node = mix(mix(field.element(id), field.element(id.add(1)), frac.x),
      mix(field.element(id.add(N)), field.element(id.add(N + 1)), frac.x), frac.y).toVar()
    // Metres above the water, metres outside its edge, and how far up the bank the two together come.
    // Slack water and the inside of a bend lay down a broad bank, fast water a narrow one.
    const nominal = bed.y.sub(p.y).toVar()
    const still = smoothstep(-1, 1, bed.w).oneMinus().toVar()
    const rise = nominal.negate().max(0).toVar()
    const outside = max(bed.x.negate(), rise.mul(view.normal.y).div(view.normal.y.mul(view.normal.y).oneMinus().max(0.0016).sqrt()).mul(still)).max(0).toVar()
    const at = outside.mul(bankShape.x).mul(bed.z.mul(0.7).add(0.8)).add(rise.mul(bankShape.y)).toVar()
    // Off Alpine, none lies on the hillside beside a fall.
    const slide = smoothstep(0, 1.5, bed.x).oneMinus().mul(origin.w.mul(0.12)).toVar()
    const weight = smoothstep(slide.add(0.5), slide.add(0.78), view.normal.y).mul(smoothstep(reach * 0.86, reach, view.distance).oneMinus())
      .mul(smoothstep(BANK_END - 0.25, BANK_END, at).oneMinus()).mul(smoothstep(BANK_REACH - 2, BANK_REACH, outside).oneMinus()).mul(view.paved.mul(smoothstep(0.1, 0.25, at)).oneMinus())
      // Down in a pool the pool's own bed shows.
      .mul(smoothstep(0.2, 0.9, nominal).mul(still).oneMinus()).toVar()
    If(weight.greaterThan(0.001), () => {
      // The sheet is not flat to its edge: it rolls down over the outer half of the channel and dives
      // into the bank beyond it (surface.ts buildRiverSurface). Shade the stones by the water drawn.
      const roll = float(0.52).sub(bed.x.div(bed.w.max(0.5))).div(0.52).clamp(0, 1).toVar()
      const running = mix(max(nominal.sub(roll.mul(roll).mul(bed.w).mul(0.18)), nominal.min(0.08)), float(-0.35),
        bed.x.negate().div(1.25).clamp(0, 1))
      const depth = mix(running, nominal, still).toVar()
      if (view.lean) {
        shadeLeanBed(p, out, view, bed, depth, { at, rise, out: outside }, weight)
        return
      }
      const drift = fastNoise3(vec3(p.xz.mul(0.55), 3)).toVar()
      // Grain about 6 cm across, gone before it is finer than a pixel.
      const speck = float(0).toVar(), grain = float(1).sub(smoothstep(0.02, 0.045, view.pixel)).toVar()
      If(grain.greaterThan(0.01), () => { speck.assign(fastNoise3(vec3(p.xz.mul(17), 8)).mul(grain)) })
      const patches = fastNoise3(vec3(p.xz.mul(2.6), 5)).toVar()
      const along = at.add(drift.mul(0.22)).toVar()
      // Finer sediment settles where the water slows and thins.
      const current = bed.z.mul(smoothstep(-0.3, 0.6, depth).mul(0.5).add(0.5)).add(drift.mul(0.3)).clamp(0, 1).toVar()
      const bent = view.sun.xz.mul(0.7).toVar()
      const light = vec3(bent.x, float(1).sub(bent.dot(bent)).max(0.1).sqrt(), bent.y).toVar()
      const sunny = smoothstep(0.02, 0.3, view.sun.y).mul(view.daylight).mul(0.8).toVar()
      const flat = view.normal.dot(light).max(0.25).toVar()
      const sediment = mix(vec3(0.15, 0.13, 0.1), vec3(0.235, 0.202, 0.155), smoothstep(-0.1, 0.45, current.add(speck.mul(0.12))))
      const colour = mix(sediment, earthTint, smoothstep(0.02, 0.4, along.add(patches.mul(0.12))))
        .mul(speck.mul(0.16).add(1)).toVar()

      // Laid along the slope, not straight down through it, so a steep bank does not stretch its stones.
      const laid = p.xz.add(view.normal.xz.mul(depth.clamp(-1, 2).div(view.normal.y.add(1)))).toVar()
      const mottle = patches.mul(0.22).add(drift.mul(0.12)).add(0.92).toVar()
      // Up the bank each size thins out over the earth and the first grass.
      const share = float(0).toVar(), dust = smoothstep(0.1, 0.8, along).mul(0.35).toVar()
      const layer = (size: number, shift: number, bedFill: Node, relief: number, last: number): void => {
        const fill = bedFill.mul(smoothstep(0.02, bankShape.w.mul(last), along).oneMinus()).toVar()
        const blur = view.pixel.div(size).toVar()
        const near = float(1).sub(smoothstep(0.16, 0.5, blur)).toVar()
        const far = mix(colour, vec3(...FAR_STONE).mul(mottle), fill.mul(0.62))
        If(near.greaterThan(0.002).and(sizes.greaterThan(0.5)), () => {
          const s = stones(laid.add(shift).div(size), fill).toVar()
          const lean = s.yz.mul(s.x.oneMinus().mul(0.62).add(0.38)).mul(relief).toVar()
          const facing = view.normal.add(vec3(lean.x, 0, lean.y)).normalize()
          const lit = mix(float(1), facing.dot(light).max(0).div(flat), sunny).clamp(0.3, 1.5)
          // A little less sky reaches the foot of a stone, and its shadow lies on one side only.
          const face = mix(stoneColour(s.w), earthTint, dust).mul(speck.mul(0.2).add(1)).mul(lit).mul(smoothstep(-0.1, 0.35, s.x).mul(0.22).add(0.78))
          const away = s.yz.div(s.yz.dot(s.yz).max(0.01).sqrt()).dot(bent).mul(-1.5).clamp(0, 1).mul(sunny)
          const under = colour.mul(float(1).sub(smoothstep(0, 0.9, s.x.negate()).oneMinus().mul(away.mul(0.45).add(0.16))))
          const covers = smoothstep(0, blur.mul(3).add(0.07), s.x).toVar()
          const drawn = mix(under, face, covers)
          share.assign(max(share, mix(fill.mul(0.62), covers, near)))
          colour.assign(mix(far, drawn, near))
        }).Else(() => { colour.assign(far); share.assign(max(share, fill.mul(0.62))) })
      }
      If(sizes.greaterThan(2.5), () => layer(0.085, 3.1, smoothstep(0.02, 0.3, current).mul(0.96), 0.75, 1))
      layer(0.21, 7.7, smoothstep(0.08, 0.5, current).mul(0.86).add(0.06), 0.8, 0.9)
      If(sizes.greaterThan(1.5), () => layer(0.47, 1.9, smoothstep(0.25, 0.85, current).mul(0.5), 0.8, 0.7))

      // Wet stone and soil are darker and richer, and dry out gradually with height above the water.
      const dry = dryAt({ at, rise, out: outside }, patches)
      const film = smoothstep(0.08, 0.7, depth).mul(drift.mul(0.4).add(0.6))
      const grey = vec3(colour.dot(vec3(0.2126, 0.7152, 0.0722))).toVar()
      colour.assign(mix(colour.mul(0.7), mix(grey, colour, 0.85).mul(1.08), dry))
      colour.mulAssign(mix(vec3(1), vec3(0.93, 0.86, 0.68), film))
      colour.mulAssign(rockTint)
      // Water that draws no refracted bed cannot light it (surface.ts bedLight): every phone, and
      // Safari on a computer. There the bed carries the moving dapple itself, under the water only.
      if (view.dapple) {
        // The depth of the water over it cools and dims the stones too, as absorption does on desktop.
        colour.mulAssign(mix(vec3(1), vec3(0.58, 0.73, 0.75), smoothstep(0.02, 1.3, depth).mul(view.dapple)))
        const wet = smoothstep(0.05, 0.4, depth).mul(float(1).sub(smoothstep(2, 4, depth)))
        colour.mulAssign(causticWeb(p.xz.mul(dappleScale), seaNoiseTime).mul(wet).mul(sunny).mul(dapple).mul(view.dapple).mul(1.65).add(1))
      }
      const turf = turfAt(at, patches.add(drift.mul(0.5)), speck).mul(share.oneMinus())
      out.assign(mix(out, max(colour, 0), weight.mul(turf.oneMinus())))
    })
  })
}
