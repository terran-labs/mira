import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat } from 'three/webgpu'
import { hash2, perlin, smoothstep } from './noise'

const SIZE = 128
const SPRAY_WIDTH = 104
/** Bordered white swatch beside the needles. The coarse mips also keep this swatch opaque. */
export const NEEDLE_BARK_U = 0.96
export const needleSprayU = (u: number) => (3 + u * (SPRAY_WIDTH - 6)) / SIZE

/** Overlapping needle lobes around a fine spine, with gaps wide enough to survive mip filtering. */
export function alpineNeedleAtlas() {
  let coverage: Uint8Array = new Uint8Array(SIZE * SIZE)
  for (let y = 0; y < SIZE; y++) {
    for (let x = 112; x < SIZE; x++) coverage[y * SIZE + x] = 255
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
  stroke(1, 64, 102, 64, 4.4)
  // Sweep alternating tufts out from the spine. Broad gaps between their ends
  // remain legible when the fine combed edges drop below a pixel.
  for (const side of [-1, 1]) {
    for (let i = 0; i < 7; i++) {
      const h = hash2(i, side, 13927)
      const x = 5 + i * 12.8 + (h & 7) * 0.5 + side * 1.5
      const t = (x - 3) / (SPRAY_WIDTH - 6)
      const taper = Math.min(t / 0.42, (1 - t) / 0.58)
      const reach = 9 + 42 * taper * (0.77 + 0.23 * ((h >>> 3) & 31) / 31)
      for (let y = 0; y < reach; y++) {
        const along = y / reach
        const center = x + y * 0.30
        const radius = (6 + reach * 0.14) * Math.sin(Math.PI * (0.16 + 0.84 * along)) ** 0.68
        for (let px = Math.max(3, Math.floor(center - radius - 1)); px < Math.min(SPRAY_WIDTH - 3, center + radius + 1); px++) {
          const lateral = Math.abs(px - center)
          const contour = perlin(px * 0.38, y * 0.28, h)
          const rim = radius * (0.79 + 0.22 * Math.cos(y * 1.46 + h % 17) + 0.28 * contour)
          const alpha = smoothstep(rim + 0.8, rim - 0.6, lateral)
          const at = (64 + side * y) * SIZE + px
          coverage[at] = Math.max(coverage[at], Math.round(255 * alpha))
        }
      }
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
        next[y * width / 2 + x] = Math.round(0.84 * (a + b + c + d) / 4 + 0.16 * Math.max(a, b, c, d))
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
