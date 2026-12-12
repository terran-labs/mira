/**
 * The build stamp a draft wears in its corner (issue 535, the owner, 10 December 2026: a stale build
 * must be visible at a glance). A 5 x 7 bitmap font written straight into the raw rgb24 frame before
 * it goes to ffmpeg, because the ffmpeg this machine has no text filter. Drafts only; masters never.
 */

// Each glyph is seven rows of five bits, top row first, most significant bit on the left.
const GLYPHS = {
  ' ': [0, 0, 0, 0, 0, 0, 0],
  '.': [0, 0, 0, 0, 0, 0, 4],
  '-': [0, 0, 0, 31, 0, 0, 0],
  ':': [0, 4, 0, 0, 0, 4, 0],
  '/': [1, 1, 2, 4, 8, 16, 16],
  '(': [2, 4, 8, 8, 8, 4, 2],
  ')': [8, 4, 2, 2, 2, 4, 8],
  0: [14, 17, 19, 21, 25, 17, 14], 1: [4, 12, 4, 4, 4, 4, 14], 2: [14, 17, 1, 2, 4, 8, 31],
  3: [31, 2, 4, 2, 1, 17, 14], 4: [2, 6, 10, 18, 31, 2, 2], 5: [31, 16, 30, 1, 1, 17, 14],
  6: [6, 8, 16, 30, 17, 17, 14], 7: [31, 1, 2, 4, 8, 8, 8], 8: [14, 17, 17, 14, 17, 17, 14],
  9: [14, 17, 17, 15, 1, 2, 12],
  A: [14, 17, 17, 31, 17, 17, 17], B: [30, 17, 17, 30, 17, 17, 30], C: [14, 17, 16, 16, 16, 17, 14],
  D: [28, 18, 17, 17, 17, 18, 28], E: [31, 16, 16, 30, 16, 16, 31], F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 23, 17, 17, 15], H: [17, 17, 17, 31, 17, 17, 17], I: [14, 4, 4, 4, 4, 4, 14],
  J: [7, 2, 2, 2, 2, 18, 12], K: [17, 18, 20, 24, 20, 18, 17], L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17], N: [17, 17, 25, 21, 19, 17, 17], O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16], Q: [14, 17, 17, 17, 21, 18, 13], R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30], T: [31, 4, 4, 4, 4, 4, 4], U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4], W: [17, 17, 17, 21, 21, 21, 10], X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 17, 10, 4, 4, 4], Z: [31, 1, 2, 4, 8, 16, 31],
}

/** The stamp's text: version, short commit and channel, in the glyphs above (lower case is raised). */
export function stampText({ version, commit, channel }) {
  return `${version} ${String(commit).slice(0, 9)} ${channel}`.toUpperCase().replace(/[^ .\-:/()0-9A-Z]/g, '-')
}

/**
 * Write `text` into an rgb24 frame (`pixels`, `width` x `height`) at its lower-left corner: white
 * glyphs on a dark plate, `scale` pixels a font pixel (by default a 1080-line draft gets 3).
 * Returns the frame for chaining. Pixels outside the frame are never written.
 */
export function stampFrame(pixels, width, height, text, scale = Math.max(1, Math.round(Math.min(width, height) / 360))) {
  const pad = 2 * scale, advance = 6 * scale
  const plateW = text.length * advance + 2 * pad - scale, plateH = 7 * scale + 2 * pad
  const x0 = 4 * scale, y0 = height - plateH - 4 * scale
  const put = (x, y, v) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return
    const i = (y * width + x) * 3
    if (v < 0) { pixels[i] >>= 2; pixels[i + 1] >>= 2; pixels[i + 2] >>= 2 } else { pixels[i] = v; pixels[i + 1] = v; pixels[i + 2] = v }
  }
  for (let y = 0; y < plateH; y++) for (let x = 0; x < plateW; x++) put(x0 + x, y0 + y, -1)
  for (let c = 0; c < text.length; c++) {
    const rows = GLYPHS[text[c]] ?? GLYPHS['-']
    for (let r = 0; r < 7; r++) for (let b = 0; b < 5; b++) {
      if (!(rows[r] & (16 >> b))) continue
      for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) put(x0 + pad + c * advance + b * scale + sx, y0 + pad + r * scale + sy, 235)
    }
  }
  return pixels
}
