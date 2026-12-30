// One copied frame per worker. Release the transferred bitmap before the PNG encode.
export {}

self.onmessage = async ({ data: bitmap }: MessageEvent<ImageBitmap>) => {
  try {
    let canvas: OffscreenCanvas
    try {
      canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
      const context = canvas.getContext('2d')
      if (!context) throw new Error('No 2D context')
      context.drawImage(bitmap, 0, 0)
    } finally {
      bitmap.close()
    }
    self.postMessage(await canvas.convertToBlob({ type: 'image/png' }))
  } catch {
    self.postMessage(null)
  }
}
