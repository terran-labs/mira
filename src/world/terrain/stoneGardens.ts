/**
 * Fire's lake specimens (#2051). Local metres, y up. No world placement here.
 *
 * Open before planting:
 * - Compare 32 and 48 triangles per distant tuft in the lake at 25 m.
 *   Two triangles per blade leave a hook that the water haze may hide.
 * - Move the study into src/dev/theLab and remove the root stone-garden-lab.html before a PR.
 * - Check types, tests, a real browser, motion under a passing hull, dome colliders
 *   and the 0.3 m gap below the water surface.
 */
import { rng } from './noise'
import { mixc, rgb, SolidBuilder, type Ring, type SolidMesh, type V3 } from './reefShapes'

export interface LakeBed {
  depth: number
  bedHeight: number
  /** Rise per horizontal metre. */
  slope: number
  clearRadius: number
  shoreDistance: number
}

export type GardenDetail = 'near' | 'middle' | 'far'
export const gardenBed = rgb(0x35312d)
const { sin, cos, PI, max, min } = Math
const turn = 2 * PI
const sat = (v: number) => min(1, max(0, v))

/** Scale an entire specimen uniformly. Pass when the smallest one won't fit. */
export function gardenScale(place: LakeBed, height: number, radius: number, requested: number, smallest: number) {
  const room = min(place.clearRadius, place.shoreDistance)
  const scale = min(requested, (place.depth - 0.3) / height, room / radius)
  return Number.isFinite(scale) && scale >= smallest ? scale : 0
}

export interface Ribbons {
  position: Float32Array
  color: Float32Array
  /** Signed distance across the blade, fraction of blade length. */
  uv: Float32Array
  index: Uint16Array
}

/** A common current draws the tips to one side. Outer blades have more
 * droop and a ragged edge. Store the fold across the ribbon in uv.x. */
export function ribbonWeed(seed: number, form: 'fan' | 'upright', detail: GardenDetail, bed = gardenBed): Ribbons {
  const rand = rng(seed)
  const pos: number[] = [], color: number[] = [], uv: number[] = [], index: number[] = []
  const steps = detail === 'near' ? 7 : detail === 'middle' ? 5 : 2
  const fan = form === 'fan'
  const pale = rgb(0xb8cd42), dull = rgb(0x455022)
  for (let i = 0; i < 16; i++) {
    const inner = i / 15, old = i < 5
    const a = i * 2.399963 + 0.47 * rand()
    const h = i === 15 ? 1 : 0.48 + 0.38 * inner + 0.13 * rand()
    const spread = (fan ? 1.05 : 0.81) * (1 - 0.79 * inner) * (0.85 + 0.25 * rand())
    const bend = 0.59 + 0.11 * inner + 0.105 * rand()
    const width = (fan ? 0.026 : 0.022) * (0.77 + 0.43 * rand())
    const twist = (rand() - 0.5) * 2.5
    const drift = 0.49 + 0.31 * rand()
    const green = mixc(rgb(0x456621), rgb(0x95b933), 0.35 * rand() + 0.57 * inner)
    let prev = 0
    for (let j = 0; j <= steps; j++) {
      const first = j === 0, last = j === steps
      // Cluster samples on either side of the turn. Keep both endpoints
      // and the same high point in every mesh.
      const peak = Math.ceil(steps / 2)
      const t = j < peak ? bend * (1 - (1 - j / peak) ** 1.42)
        : bend + (1 - bend) * ((j - peak) / (steps - peak)) ** 1.14
      const u = t / bend
      const y = h * u * (2 - u) - 0.041 * (1 - min(1, u)) ** 2
      const r = spread * (0.021 + t * (0.46 + t * (0.67 - 0.58 * t)))
      const dir = a + 0.07 * sin(t * 4.2 + i)
      const across = dir + twist * (t - 0.3)
      // Two far triangles cover less blade area than a bent strip.
      const widthAt = width * sin(PI * t) ** 0.56 * (1.17 - 0.47 * t) * (detail === 'far' ? 1.95 : 1)
      const base = pos.length / 3
      for (const side of first || last ? [0] : [-1, 1]) {
        const ragged = old && j === steps - 2 && side === (i % 2 ? 1 : -1)
        const w = side * widthAt * (ragged ? 0.37 : 1)
        pos.push(r * cos(dir) - w * sin(across) + drift * t ** 2.4,
          y + w * 0.64 * sin(t * 4 + a), r * sin(dir) + w * cos(across))
        const c = old ? mixc(green, dull, 0.42 + 0.54 * t) : mixc(green, pale, 0.22 * t)
        color.push(...mixc(bed, c, min(1, y * 4.4)))
        uv.push(side, t)
      }
      if (j === 1) index.push(prev, base, base + 1)
      else if (last) index.push(prev, base, prev + 1)
      else if (!first) index.push(prev, base, base + 1, prev, base + 1, prev + 1)
      prev = base
    }
  }
  let top = 0
  for (let i = 1; i < pos.length; i += 3) top = max(top, pos[i])
  for (let i = 1; i < pos.length; i += 3) pos[i] /= top
  return { position: new Float32Array(pos), color: new Float32Array(color), uv: new Float32Array(uv), index: new Uint16Array(index) }
}

/** Six irregular overhangs in one continuous skin. A second centre draws
 * out the shoulders and leaves a shallow saddle between them. */
export function stoneDome(seed: number, paired: boolean, detail: GardenDetail, bed = gardenBed): SolidMesh {
  const rand = rng(seed), phase = rand() * turn, offset = rand() * turn
  const [sides, rows] = detail === 'near' ? [40, 25] : detail === 'middle' ? [24, 13] : [10, 6]
  const earth = rgb(0x795637), shell = rgb(0xcda672), hollow = rgb(0x39261b)
  const reach = (a: number) => 1 + 0.042 * sin(3 * a + phase) + 0.024 * sin(5 * a + offset) +
    0.012 * cos(8 * a + phase) + (paired ? 0.177 * cos(2 * a) - 0.078 * cos(4 * a) : 0)
  const layers = (a: number, t: number) => {
    const f = t * 6
    const opening = sat((t - 0.61) * 6) * sat(0.52 + 1.3 * cos(a + phase + f * 0.54))
    const lip = (1 - opening) * sat(0.76 + 0.42 * sin(3 * a + 1.2 * f + phase) + 0.29 * sin(7 * a - f + offset))
    const ridge = -cos(turn * f) * lip * sin(PI * t) ** 0.38
    return { lip, ridge }
  }
  const rings: Ring[] = []
  for (let j = 0; j < rows; j++) {
    const t = j / (rows - 1)
    rings.push({ o: [0, 0.357 * sin(PI * 0.5 * t) - 0.036 * (1 - t) ** 5, 0], u: [1, 0, 0], v: [0, 0, -0.92],
      r: 0.476 * cos(1.51 * t) ** 0.85 * (1 + 0.23 * max(0, 1 - 2.24 * t) ** 2), c: earth })
  }
  const b = new SolidBuilder()
  b.loft(rings, sides, {
    radial(a, j) {
      const t = j / (rows - 1)
      return reach(a) + 0.047 * layers(a, t).ridge
    },
    warp([x, y, z], j): V3 {
      const t = j / (rows - 1)
      const drift = 0.009 * sin(x * 13 + z * 9 + offset) + 0.005 * sin(z * 27 - x * 17 + phase + t * 5)
      const saddle = paired ? 0.048 * Math.exp(-52 * (x + 0.075) ** 2) : 0
      const step = 0.007 * cos(t * turn * 6) * sin(PI * t)
      const crown = t * t * t
      return [x + crown * (paired ? -0.087 : 0.129), y + drift - saddle * t - step, z + crown * 0.066]
    },
    paint(j, k, p) {
      const t = j / (rows - 1)
      const { lip, ridge } = layers(turn * k / sides, t)
      const band = mixc(mixc(earth, hollow, -ridge), shell, 0.58 * ridge)
      return { c: mixc(bed, band, p![1] * 18), gloss: lip }
    },
  })
  const shape = b.build()
  let left = Infinity, right = -Infinity
  for (let i = 0; i < shape.position.length; i += 3) {
    left = min(left, shape.position[i])
    right = max(right, shape.position[i])
  }
  // The two shoulders share a single width. Correct normals for the lower profile.
  const width = right - left, heightScale = 0.308 * width / shape.top
  for (let i = 0; i < shape.position.length; i += 3) {
    shape.position[i] /= width
    shape.position[i + 1] *= heightScale / width
    shape.position[i + 2] /= width
    const n = shape.normal
    n[i + 1] /= heightScale
    const length = Math.hypot(n[i], n[i + 1], n[i + 2])
    n[i] /= length
    n[i + 1] /= length
    n[i + 2] /= length
  }
  shape.top = 0.308
  return shape
}
