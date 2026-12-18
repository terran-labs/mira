import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat } from 'three/webgpu'
import { hash2, smoothstep } from './noise'

const SIZE = 128
const SPRAY_WIDTH = 104
/** Bordered white swatch beside the needles. The coarse mips also keep this swatch opaque. */
export const NEEDLE_BARK_U = 0.96
export const needleSprayU = (u: number) => (3 + u * (SPRAY_WIDTH - 6)) / SIZE

/** Cutout for a folded spray. Needle pairs sweep outward and toward the tip at irregular intervals. */
export function alpineNeedleAtlas(): DataTexture {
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
  texture.mipmaps = mips
  texture.minFilter = LinearMipmapLinearFilter
  texture.magFilter = LinearFilter
  texture.needsUpdate = true
  return texture
}
