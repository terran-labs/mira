// Contact sheets and filmstrips with timecodes. This ffmpeg has no text filters, so frames are pulled
// with ffmpeg and laid out, with their labels, as one SVG rendered by resvg.
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ffmpeg, pool, sec } from './ff.mjs'
import { fontFiles } from '../brand/brand.mjs'

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** "01:02.35" style timecode (minutes, seconds, hundredths). */
export const timecode = t => `${String(Math.floor(t / 60)).padStart(2, '0')}:${(t % 60).toFixed(2).padStart(5, '0')}`

/**
 * Render a grid of frames. `cells`: [{ file, t, label, sub }] where t is seconds into `file`.
 * `tileW` is each frame's width; height follows the first file's aspect (`aspect` = w/h).
 */
export async function contactSheet(cells, out, { tileW = 480, aspect = 16 / 9, columns = 4, title = '' } = {}) {
  const tileH = Math.round(tileW / aspect)
  const dir = join(tmpdir(), `mira-contact-${process.pid}-${Date.now()}`)
  mkdirSync(dir, { recursive: true })
  try {
    await pool(cells, 4, async (c, k) => {
      const f = join(dir, `${k}.jpg`)
      await ffmpeg(['-ss', sec(Math.max(0, c.t)), '-i', c.file, '-frames:v', '1', '-vf', `scale=${tileW}:${tileH}:force_original_aspect_ratio=decrease,pad=${tileW}:${tileH}:(ow-iw)/2:(oh-ih)/2`, '-q:v', '3', '-update', '1', f], { label: 'contact frame' })
      c.data = readFileSync(f).toString('base64')
    })
    const pad = 12, labelH = 44, head = title ? 56 : 0
    const rows = Math.ceil(cells.length / columns)
    const W = columns * (tileW + pad) + pad, H = head + rows * (tileH + labelH + pad) + pad
    let svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="#101012"/>`
    if (title) svg += `<text x="${pad}" y="38" font-family="Barlow" font-weight="500" font-size="26" fill="#e8e8e8">${esc(title)}</text>`
    cells.forEach((c, k) => {
      const x = pad + (k % columns) * (tileW + pad), y = head + pad + Math.floor(k / columns) * (tileH + labelH + pad)
      svg += `<image x="${x}" y="${y}" width="${tileW}" height="${tileH}" xlink:href="data:image/jpeg;base64,${c.data}"/>`
      svg += `<text x="${x}" y="${y + tileH + 20}" font-family="Barlow" font-weight="500" font-size="17" fill="#f0f0f0">${esc(c.label ?? '')}</text>`
      if (c.sub) svg += `<text x="${x}" y="${y + tileH + 39}" font-family="Barlow" font-weight="400" font-size="14" fill="#a8a8a8">${esc(c.sub)}</text>`
    })
    svg += '</svg>'
    const { Resvg } = await import('@resvg/resvg-js')
    const png = new Resvg(svg, { font: { fontFiles: await fontFiles(), loadSystemFonts: false, defaultFontFamily: 'Barlow' } }).render().asPng()
    writeFileSync(out, png)
    return out
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
