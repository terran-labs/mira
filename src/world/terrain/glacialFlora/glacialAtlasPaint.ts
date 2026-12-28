import { rng } from '../noise'

// The atlas holds linear masks, not albedo. Every silhouette is mesh geometry,
// so box filtering retains full coverage even in the last mip.
export const GLACIAL_ATLAS_W = 512
export const GLACIAL_ATLAS_H = GLACIAL_ATLAS_W
export function glacialAtlasLevels() {
  const n = GLACIAL_ATLAS_W,
    random = rng(802)
  // Whole turns across the width: a limb's bark closes on itself there, and its grain has to meet (#1067).
  const grain = (2 * Math.PI * 32) / n,
    sway = (2 * Math.PI * 6) / n
  const data = new Uint8Array(n * n * 4)
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const k = (y * n + x) * 4,
        dx = Math.abs(x - n * 0.5),
        edge = n * 0.5 - dx
      const stripe = x * grain + 1.3 * Math.sin(y * 0.042 + x * sway)
      const vein = y - 0.31 * dx - 8 * Math.sin(dx * 0.016 + y * 0.01)
      data[k] =
        dx < 2
          ? 220
          : Math.abs(vein - Math.round(vein / 18) * 18) < 0.9
            ? 166
            : Math.abs(Math.sin(vein * 0.77 + dx * 0.24)) < 0.15
              ? 58
              : 0
      data[k + 1] = Math.min(255, 255 * Math.exp(-edge / 3.2) + (random() < 0.014 && edge < 122 ? 169 : 0))
      data[k + 2] = 128 + 59 * Math.sin(stripe) + 27 * Math.cos(3 * stripe) + 72 * (random() - 0.5)
      data[k + 3] = 255
    }
  const levels = [{ data, width: n, height: n }]
  for (let w = n / 2; w >= 1; w /= 2) {
    const prev = levels[levels.length - 1].data,
      next = new Uint8Array(w * w * 4)
    for (let y = 0; y < w; y++)
      for (let x = 0; x < w; x++)
        for (let c = 0; c < 4; c++) {
          const p = (y * w * 4 + x * 2) * 4 + c
          next[(y * w + x) * 4 + c] = Math.round(
            (prev[p] + prev[p + 4] + prev[p + w * 8] + prev[p + w * 8 + 4]) * 0.25,
          )
        }
    levels.push({ data: next, width: w, height: w })
  }
  return levels
}
