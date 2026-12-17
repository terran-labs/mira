/**
 * Makes one card hologram band off the main thread (#747, hologramReveal.ts generateInWorker): every
 * row of every frame from the same pure fill the idle fallback uses (fillBandRow), drawn on two
 * OffscreenCanvases and returned as two PNG blobs, the matte and the light. One band per worker; the
 * page terminates it when done or superseded. Any failure answers with an error, and the page makes
 * the band in idle slices instead.
 */
import { fillBandRow, type BandSpec } from './hologramReveal'

self.onmessage = async (event: MessageEvent<BandSpec>) => {
  try {
    const spec = event.data, p = spec.pixelsPerUnit, width = p * spec.tileUnits, height = p * spec.frames
    const matte = new Uint8ClampedArray(width * height * 4), light = new Uint8ClampedArray(width * height * 4)
    for (let k = 0; k < spec.frames; k++) for (let row = 0; row < p; row++) fillBandRow(spec, k, row, matte, light, (k * p + row) * width * 4)
    const blob = async (pixels: Uint8ClampedArray<ArrayBuffer>) => {
      const canvas = new OffscreenCanvas(width, height), context = canvas.getContext('2d')
      if (!context) throw new Error('no 2d context')
      context.putImageData(new ImageData(pixels, width, height), 0, 0)
      return canvas.convertToBlob({ type: 'image/png' })
    }
    const [mask, lit] = await Promise.all([blob(matte), blob(light)])
    self.postMessage({ mask, light: lit })
  } catch (error) {
    self.postMessage({ error: String((error as Error)?.message ?? error) })
  }
}
