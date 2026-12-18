import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, RGBAFormat, SRGBColorSpace } from 'three/webgpu'
import { hash2, pperlin, smoothstep } from './noise'

const SIZE = 128
const SPRAY_WIDTH = 104
/** Bordered white swatch beside the needles. The coarse mips also keep this swatch opaque. */
export const NEEDLE_BARK_U = 0.96
export const needleSprayU = (u: number) => (3 + u * (SPRAY_WIDTH - 6)) / SIZE
export const SIERRA_NEEDLE_CUTOFF = 0.42
const BARK_GUTTER = 8
const BARK_WIDTH = SIZE - 2 * BARK_GUTTER
export const sierraShootU = (u: number) => needleSprayU(u) * 0.5
export const sierraBarkU = (u: number) => (SIZE + BARK_GUTTER + u * BARK_WIDTH + 0.5) / (SIZE * 2)

/** Dense overlapping needle fans with porous edges. The card supplies the large folds,
 * so the atlas keeps its interior connected and only opens the lobe edges and small gaps. */
export function alpineNeedleAtlas() {
  let coverage: Uint8Array = new Uint8Array(SIZE * SIZE)
  for (let y = 0; y < SIZE; y++) {
    for (let x = 112; x < SIZE; x++) coverage[y * SIZE + x] = 255
  }
  // Match the lozenge in the mesh: root and tip lie on the centreline and the
  // widest UV cross-section is 42% along the card. Keep bark in its own swatch.
  for (let x = 3; x < SPRAY_WIDTH - 3; x++) {
    const t = (x - 3) / (SPRAY_WIDTH - 6)
    const taper = Math.min(t / 0.42, (1 - t) / 0.58)
    for (const side of [-1, 1]) {
      const tuft = Math.sin(x * 0.39 + side * 1.7) * 0.13 + Math.sin(x * 0.92 - side) * 0.09
      const width = Math.max(2, 58 * taper * (0.79 + tuft))
      for (let y = 0; y <= Math.ceil(width); y++) {
        const edge = smoothstep(width + 0.8, width - 1.4, y)
        const gap = y > width * 0.46 && (hash2(x, side * y, 9127) & 31) < 4
        const alpha = Math.round(255 * edge * (gap ? 0.32 : 0.98))
        coverage[(64 + side * y) * SIZE + x] = alpha
      }
    }
  }
  function stroke(x0: number, y0: number, x1: number, y1: number, width: number) {
    const dx = x1 - x0, dy = y1 - y0
    const length2 = dx * dx + dy * dy
    for (let y = Math.max(0, Math.floor(Math.min(y0, y1) - width - 1)); y < Math.min(SIZE, Math.ceil(Math.max(y0, y1) + width + 1)); y++) {
      for (let x = Math.max(0, Math.floor(Math.min(x0, x1) - width - 1)); x < Math.min(SPRAY_WIDTH, Math.ceil(Math.max(x0, x1) + width + 1)); x++) {
        const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / length2))
        const d = Math.hypot(x - x0 - t * dx, y - y0 - t * dy)
        const r = width * (1 - 0.75 * t)
        const i = y * SIZE + x
        coverage[i] = Math.max(coverage[i], Math.round(255 * smoothstep(r + 0.8, r - 0.45, d)))
      }
    }
  }
  stroke(1, 64, 102, 64, 6)
  for (const side of [-1, 1]) {
    for (let i = 0; i < 25; i++) {
      const h = hash2(i, side, 13927)
      const x = 3 + i * 3.6 + (h & 7) * 0.28
      const span = (0.72 + 0.28 * ((h >>> 3) & 31) / 31) * (18 + 37 * Math.sin(Math.PI * x / 104) ** 0.7)
      const jointX = x + 4 + span * 0.12
      const jointY = 64 + side * span * 0.52
      stroke(x, 64, jointX, jointY, 2.9)
      stroke(jointX - 0.5, jointY - side, x + 10 + span * 0.23, 64 + side * span, 2.1)
    }
  }
  const mips: { data: Uint8Array; width: number; height: number }[] = []
  for (let width = SIZE; width >= 1; width /= 2) {
    const data = new Uint8Array(width * width * 4)
    for (let i = 0; i < coverage.length; i++) {
      const v = i % width >= Math.floor(width * 0.875) ? 255 : coverage[i]
      const offset = i * 4
      data[offset] = data[offset + 1] = data[offset + 2] = v
      data[offset + 3] = 255
    }
    mips.push({ data, width, height: width })
    if (width === 1) break
    const next = new Uint8Array(width * width / 4)
    for (let y = 0; y < width / 2; y++) {
      for (let x = 0; x < width / 2; x++) {
        const i = y * width * 2 + x * 2
        const a = coverage[i], b = coverage[i + 1], c = coverage[i + width], d = coverage[i + width + 1]
        next[y * width / 2 + x] = Math.round(0.78 * (a + b + c + d) / 4 + 0.22 * Math.max(a, b, c, d))
      }
    }
    coverage = next
  }
  const texture = new DataTexture(mips[0].data, SIZE, SIZE, RGBAFormat)
  texture.name = 'Alpine needle coverage'
  texture.minFilter = LinearMipmapLinearFilter
  texture.magFilter = LinearFilter
  texture.needsUpdate = true
  return Object.assign(texture, { mipmaps: mips })
}

/** Fine shoots at ground level, connected branchlet clusters in the small mips. */
export function sierraNeedleAtlas(glacial = false) {
  const fine = new Uint8Array(SIZE * SIZE), body = new Uint8Array(SIZE * SIZE)
  const close = glacial ? new Uint8Array(SIZE * SIZE) : undefined
  function stroke(target: Uint8Array, ax: number, ay: number, bx: number, by: number, width: number): void {
    const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy
    for (let y = Math.max(1, Math.floor(Math.min(ay, by) - width - 1)); y < Math.min(SIZE - 1, Math.ceil(Math.max(ay, by) + width + 1)); y++) {
      for (let x = Math.max(2, Math.floor(Math.min(ax, bx) - width - 1)); x < Math.min(SPRAY_WIDTH - 2, Math.ceil(Math.max(ax, bx) + width + 1)); x++) {
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len))
        const r = width * (1 - t * 0.58)
        const d = Math.hypot(x - ax - dx * t, y - ay - dy * t)
        const at = y * SIZE + x
        target[at] = Math.max(target[at], Math.round(255 * smoothstep(r + 0.68, r - 0.45, d)))
      }
    }
  }
  const rachis = (x: number) => 64 + 3.7 * Math.sin((x - 4) * Math.PI / 95) - 0.026 * (x - 4)
  function glacialCollar(x: number, y: number): number {
    const t = (x - 3) / (SPRAY_WIDTH - 6)
    if (t <= 0 || t >= 1) return 0
    const envelope = Math.min(t / 0.43, (1 - t) / 0.57)
    const center = rachis(x)
    const side = y < center ? -1 : 1
    const lobes = 0.85 + 0.13 * Math.sin(x * 0.34 + side * 1.55) + 0.08 * Math.sin(x * 0.83 - side)
    const width = Math.min(40 * envelope, 26 * envelope ** 0.69 * lobes)
    const offset = Math.abs(y - center)
    return smoothstep(width + 1.8, Math.max(0, width - 2.2), offset)
  }
  for (let x = 4; x < 99; x += 9.5) {
    stroke(fine, x, rachis(x), x + 9.5, rachis(x + 9.5), 1.05)
    stroke(body, x, rachis(x), x + 9.5, rachis(x + 9.5), 3.1)
  }
  // Younger needles fill the collar between the larger outgoing fans. Keep
  // them short and bent forward so the center reads as foliage around wood.
  for (let i = 0; i < 20; i++) {
    const bits = hash2(i, 19, 4201), x = 7 + 4 * i + (bits & 7) * 0.36
    const d = 4.5 + ((bits >>> 3) & 15) * 0.67
    const side = i % 2 ? 1 : -1, y = rachis(x)
    stroke(fine, x, y, x + 3 + d * 0.42, y + side * d, 0.79)
    stroke(body, x, y, x + 3 + d * 0.42, y + side * d, 2.65)
  }
  // Stagger the branchlets so adjacent needles leave uneven lanes of daylight.
  // The far source reinforces the inner fans and keeps the outer gaps.
  for (const side of [-1, 1]) for (let i = 0; i < 9; i++) {
    const bits = hash2(i, side, 13241)
    const at = 5 + i * 10.0 + (side > 0 ? 3.2 : 0) + (bits & 7) * 0.47
    const y0 = rachis(at)
    const span = (10 + 45 * Math.sin(Math.PI * at / 104) ** 0.82) * (0.52 + 0.48 * ((bits >>> 3) & 15) / 15)
    const tip = Math.min(100, at + span * (0.21 + ((bits >>> 9) & 7) * 0.057))
    const knee = at + (tip - at) * 0.37
    const kneeY = y0 + side * span * 0.58
    stroke(body, at, y0, knee, kneeY, 5.5 + span * 0.032)
    stroke(body, knee, kneeY, tip, y0 + side * span * 0.94, 4.35)
    stroke(fine, at, y0, knee, kneeY, 0.95)
    stroke(fine, knee, kneeY, tip, y0 + side * span, 0.76)
    const count = 4 + Math.floor(span * 0.095)
    for (let j = 1; j <= count; j++) {
      const pick = hash2(j, bits, 9916)
      const t = (j + ((pick >>> 7) & 7) * 0.067) / (count + 0.62)
      const x = t < 0.58 ? at + (knee - at) * t / 0.58 : knee + (tip - knee) * (t - 0.58) / 0.42
      const y = y0 + side * span * t
      const extension = (5.3 + (pick & 15) * 0.47) * (1 - 0.62 * t)
      stroke(fine, x, y, x + extension, y + side * extension * (0.31 + 0.048 * (pick & 7)), 0.70)
      if ((pick & 48) !== 0 || t < 0.38) {
        stroke(fine, x, y, x - extension * 0.58, y + side * extension * 0.70, 0.66)
      }
    }
  }
  for (let i = 0; i < body.length; i++) {
    body[i] = Math.max(body[i], fine[i])
    if (glacial) {
      // Leave the mesh edge clear. The asymmetric needle strokes define the
      // silhouette inside the tapered UV footprint, even on the coarse source.
      const x = i % SIZE, y = Math.floor(i / SIZE)
      const t = (x - 3) / (SPRAY_WIDTH - 6)
      const margin = 51 * Math.min(t / 0.46, (1 - t) / 0.54)
      const fade = smoothstep(margin + 1, margin - 2, Math.abs(y + 0.5 - SIZE * 0.5))
      // Leave lanes between the actual branchlet strokes at close range.
      // Only a slim twig and short staggered needle bases bridge those lanes.
      if (close) {
        const offset = Math.abs(y + 0.5 - rachis(x))
        const tuft = 4.5 + 2.5 * Math.sin(x * 0.51 + (y < rachis(x) ? 1.8 : 0))
        close[i] = Math.round(Math.max(fine[i], 172 * (1 - smoothstep(1.3, tuft, offset))) * fade)
      }
      // The older needles form overlapping layers around the twig. The drawn
      // branchlet strokes still supply the ragged outer fringe.
      const collar = glacialCollar(x + 0.5, y + 0.5)
      fine[i] = Math.round(Math.max(fine[i], 195 * collar) * fade)
      body[i] = Math.round(Math.max(body[i], 228 * collar) * fade)
    }
  }

  const cutoff = Math.ceil(SIERRA_NEEDLE_CUTOFF * 255)
  const fineShare = fine.reduce((count, alpha) => count + Number(alpha >= cutoff), 0) / fine.length
  const bodyShare = body.reduce((count, alpha) => count + Number(alpha >= cutoff), 0) / body.length
  function downsample(source: Uint8Array, width: number): Uint8Array {
    const next = new Uint8Array(width * width / 4)
    for (let y = 0; y < width / 2; y++) for (let x = 0; x < width / 2; x++) {
      const i = y * width * 2 + x * 2
      next[y * width / 2 + x] = Math.round((source[i] + source[i + 1] + source[i + width] + source[i + width + 1]) / 4)
    }
    return next
  }
  // Both colour regions share one lookup. Build each tile's mips separately so wood
  // stays opaque and bark colour never bleeds into a needle at the atlas boundary.
  let light: Uint8Array = fine.map((_, i) => {
    const x = i % SIZE, y = Math.floor(i / SIZE)
    const tip = Math.min(1, Math.hypot((x - 9) / SPRAY_WIDTH, (y - 64) / 55))
    const mottling = pperlin(x / 16, y / 16, 211, 8, 8)
    const collar = glacial ? glacialCollar(x + 0.5, y + 0.5) : 0
    return Math.round(56 + tip * 117 + 51 * mottling + (hash2(x, y, 915) & 31) - collar * 19)
  })
  let [barkR, barkG, barkB] = sierraBarkTiles(glacial)
  const mips = []
  let fineLevel: Uint8Array = fine, bodyLevel: Uint8Array = body
  let closeLevel: Uint8Array | undefined = close
  for (let width = SIZE; width >= 1; width /= 2) {
    const blend = width <= 8 ? 1 : width === 16 ? 0.72 : width === 32 ? 0.30 : 0
    const values = fineLevel.map((a, i) => Math.round(a + (bodyLevel[i] - a) * blend))
    const histogram = new Uint32Array(256)
    for (const value of values) histogram[value]++
    const target = Math.max(1, Math.round(values.length * (fineShare + (bodyShare - fineShare) * blend)))
    let threshold = 255, count = 0
    while (threshold > 1 && (count += histogram[threshold]) < target) threshold--
    const scale = width === SIZE ? 1 : Math.max(0.80, Math.min(4, (cutoff + 3) / threshold))
    const closeMix = width === SIZE ? 1 : width === 64 ? 0.83 : width === 32 ? 0.36 : 0
    const rgba = new Uint8Array(values.length * 8)
    for (let i = 0; i < values.length; i++) {
      const x = i % width, y = Math.floor(i / width)
      // A lobe's center ridge tracks v=0.5. Keep the two filter neighbours
      // above cutoff through every mip so the twig never drops out at a tier change.
      const spine = Math.abs(y + 0.5 - width * 0.5) <= Math.max(0.5, width / 90)
        && x * SIZE / width <= SPRAY_WIDTH && (x + 1) * SIZE / width >= 2
      const stamp = SIZE / width
      const collar = glacial && width <= 16 && width > 2
        ? glacialCollar((x + 0.5) * stamp, (y + 0.5) * stamp) : 0
      const minAlpha = Math.max(spine ? cutoff + 32 : width <= 2 ? cutoff + 6 : 0, (cutoff + 55) * collar)
      const detail = closeLevel ? (closeLevel[i] - fineLevel[i]) * closeMix : 0
      const alpha = Math.max(minAlpha, Math.min(255, Math.round((values[i] + detail) * scale)))
      const l = light[i] / 255
      const twig = glacial ? closeMix * (1 - smoothstep(0.9, 3.8, Math.abs((y + 0.5) * stamp - 64))) : 0
      const at = (y * width * 2 + x) * 4
      rgba.set(glacial ? [47 + 104 * l - 15 * twig, 61 + 99 * l - 25 * twig, 48 + 80 * l - 17 * twig, alpha]
        : [50 + 108 * l, 62 + 106 * l, 49 + 84 * l, alpha], at)
      rgba.set([barkR[i], barkG[i], barkB[i], 255], at + width * 4)
    }
    mips.push({ data: rgba, width: width * 2, height: width })
    if (width > 1) {
      fineLevel = downsample(fineLevel, width)
      bodyLevel = downsample(bodyLevel, width)
      closeLevel = closeLevel && width > 32 ? downsample(closeLevel, width) : undefined
      light = downsample(light, width)
      barkR = downsample(barkR, width)
      barkG = downsample(barkG, width)
      barkB = downsample(barkB, width)
    }
  }
  const last = mips[mips.length - 1].data
  mips.push({ data: new Uint8Array([(last[0] + last[4]) >> 1, (last[1] + last[5]) >> 1, (last[2] + last[6]) >> 1, 255]), width: 1, height: 1 })
  const atlas = new DataTexture(mips[0].data, SIZE * 2, SIZE, RGBAFormat)
  atlas.name = 'Sierra bark and needle shoots'
  atlas.colorSpace = SRGBColorSpace
  atlas.minFilter = LinearMipmapLinearFilter
  atlas.magFilter = LinearFilter
  atlas.generateMipmaps = false
  if (glacial) atlas.wrapT = RepeatWrapping
  atlas.needsUpdate = true
  return Object.assign(atlas, { mipmaps: mips })
}

function sierraBarkTiles(glacial: boolean): [Uint8Array, Uint8Array, Uint8Array] {
  const r = new Uint8Array(SIZE * SIZE), g = new Uint8Array(r.length), b = new Uint8Array(r.length)
  const fract = (x: number) => x - Math.floor(x)
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const u = fract((x - BARK_GUTTER) / BARK_WIDTH), v = y / SIZE
    const plates = pperlin(u * 12, v * 9, 156, 12, 9)
    const twist = plates * 0.82 + pperlin(u * 7, v * 6, 361, 7, 6) * 0.89
    const turn = fract(u * (glacial ? 12 : 18) + twist + pperlin(u * 22, v * 14, 617, 22, 14) * (glacial ? 0.24 : 0.44))
    const chips = pperlin(u * 36, v * 35, 337, 36, 35)
    const breaks = pperlin(u * 17, v * 23, 972, 17, 23)
    const rift = (1 - smoothstep(0.028, 0.19, Math.abs(turn - 0.53))) * smoothstep(-0.40, 0.46, breaks + 0.16)
    const cross = 1 - smoothstep(0.025, 0.17, Math.abs(fract(v * 24 + plates * 1.4 + chips * 0.38) - 0.47))
    const flake = smoothstep(0.33, 0.64, turn) * (1 - smoothstep(0.64, 0.95, turn)) * (1 - 0.68 * cross)
    // Broader plates hold a lit shoulder after minification. Cross cracks
    // break on plate faces instead of joining into continuous rings.
    const colour = glacial
      ? 0.90 + 0.25 * plates + 0.16 * chips + 0.33 * flake - 0.51 * rift - 0.24 * cross * smoothstep(0.35, 0.70, turn)
      : 0.91 + 0.25 * plates + 0.24 * chips + 0.19 * flake - 0.35 * rift - 0.14 * cross
    const patina = smoothstep(0.17, 0.62, pperlin(u * 8, v * 13, 429, 8, 13) + 0.33 * chips)
    const at = y * SIZE + x
    r[at] = 128 * colour + (112 - 128 * colour) * patina * 0.70
    g[at] = 98 * colour + (112 - 98 * colour) * patina * 0.70
    b[at] = 78 * colour + (100 - 78 * colour) * patina * 0.70
  }
  return [r, g, b]
}
