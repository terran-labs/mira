import { WORDMARK_HEIGHT, WORDMARK_PATH, WORDMARK_WIDTH } from './brand/wordmarkPath'

/**
 * Stamp the export's scene rectangle with the wordmark, in its lower left corner: every screenshot,
 * ultra shot and bug shot (the owner, 15 December 2026, #730: "you should move it to the lower left
 * for all screenshots"). Bugshot passes the scene width alone, so the diagnostics panel stays clear.
 */
export function drawShotWatermark(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  if (!Number.isFinite(width + height) || width < 1 || height < 1) return

  const shortSide = Math.min(width, height)
  const markWidth = Math.max(width * .12, shortSide * .20)
  const margin = shortSide * .026
  const suffix = '.cc'
  const suffixX = WORDMARK_WIDTH + WORDMARK_HEIGHT * .10
  const baseline = WORDMARK_HEIGHT * .85

  ctx.save()
  try {
    ctx.font = `600 ${WORDMARK_HEIGHT * .72}px sans-serif`
    ctx.textAlign = 'left'
    ctx.textBaseline = 'alphabetic'
    const totalMarkWidth = suffixX + ctx.measureText(suffix).width
    if (!(totalMarkWidth > 0 && Number.isFinite(totalMarkWidth))) return
    const scale = markWidth / totalMarkWidth
    const x = margin
    const y = height - WORDMARK_HEIGHT * scale - margin
    const left = Math.max(0, Math.min(Math.floor(width) - 1, Math.floor(x)))
    const top = Math.max(0, Math.min(Math.floor(height) - 1, Math.floor(y)))
    const sampleW = Math.max(1, Math.min(Math.floor(width) - left, Math.ceil(x + markWidth) - left))
    const sampleH = Math.max(1, Math.min(Math.floor(height) - top, Math.ceil(height - margin) - top))
    const pixels = ctx.getImageData(left, top, sampleW, sampleH).data

    // Perceptual brightness in the mark's footprint. The opposing edge keeps the
    // lettering legible when the footprint crosses a light/dark boundary.
    let brightness = 0, samples = 0
    for (let i = 0; i < pixels.length; i += 16) {
      brightness += .2126 * pixels[i] + .7152 * pixels[i + 1] + .0722 * pixels[i + 2]
      samples++
    }
    const bright = samples > 0 && brightness / samples > 138

    ctx.translate(x, y)
    ctx.scale(scale, scale)
    ctx.lineJoin = 'round'
    ctx.lineWidth = Math.max(1, markWidth * .011) / scale
    ctx.strokeStyle = bright ? 'rgba(248, 248, 244, .58)' : 'rgba(20, 24, 28, .65)'
    ctx.fillStyle = bright ? 'rgba(32, 36, 40, .86)' : 'rgba(247, 247, 242, .86)'
    const wordmark = new Path2D(WORDMARK_PATH)
    ctx.stroke(wordmark)
    ctx.strokeText(suffix, suffixX, baseline)
    ctx.fill(wordmark, 'evenodd')
    ctx.fillText(suffix, suffixX, baseline)
  } finally {
    ctx.restore()
  }
}
