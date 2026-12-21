import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat, SRGBColorSpace } from 'three/webgpu'

/** Alpha-weighted colour keeps dark transparent borders out of the needles.
 * Restore the median cutout coverage separately for each of the eight tiles.
 * Always filter the unadjusted alpha so the correction cannot compound. */
export function fireLevels(data: Uint8Array, width: number, height: number) {
  const levels = [{ data, width, height }]
  const target = new Float32Array(8)
  const histogram = new Uint32Array(256)
  for (;;) {
    const w = width / 4,
      h = height / 2
    const level = levels[levels.length - 1]
    for (let k = 0; k < 8; k++) {
      const start = (k % 4) * w + Math.floor(k / 4) * h * width
      histogram.fill(0)
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) histogram[data[(start + y * width + x) * 4 + 3]]++
      if (levels.length === 1) {
        let covered = 0
        for (let i = 128; i < 256; i++) covered += histogram[i]
        target[k] = covered / (w * h)
      } else if (target[k] > 0 && target[k] < 1) {
        const want = Math.round(target[k] * w * h)
        let threshold = 255,
          count = 0
        while (threshold > 1 && count + histogram[threshold] < want) count += histogram[threshold--]
        const gain = 128 / threshold
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++) {
            const i = (start + y * width + x) * 4 + 3
            level.data[i] = Math.min(255, Math.round(data[i] * gain))
          }
      }
    }
    // Stop at one texel per tile, before bark could bleed into a frond.
    if (w === 1) return levels
    const next = new Uint8Array(width * height)
    for (let y = 0; y < height; y += 2)
      for (let x = 0; x < width; x += 2) {
        const i = (y * width + x) * 4,
          j = i + 4 * width,
          out = y * width + 2 * x
        const a = data[i + 3],
          b = data[i + 7],
          c = data[j + 3],
          d = data[j + 7],
          sum = a + b + c + d
        if (!sum) continue
        for (let ch = 0; ch < 3; ch++)
          next[out + ch] = Math.round(
            (data[i + ch] * a + data[i + 4 + ch] * b + data[j + ch] * c + data[j + 4 + ch] * d) / sum,
          )
        next[out + 3] = Math.round(sum / 4)
      }
    width /= 2
    height /= 2
    data = next
    levels.push({ data: next.slice(), width, height })
  }
}

export function paintedTexture(pixels: ImageData) {
  const { width, height } = pixels
  const data = new Uint8Array(pixels.data.buffer)
  const map = new DataTexture(data, width, height, RGBAFormat)
  map.name = 'Fire foliage, bark and veins'
  map.mipmaps = fireLevels(data, width, height) as unknown as DataTexture['mipmaps']
  map.colorSpace = SRGBColorSpace
  map.minFilter = LinearMipmapLinearFilter
  map.magFilter = LinearFilter
  map.generateMipmaps = false
  map.anisotropy = 4
  map.needsUpdate = true
  return map
}
