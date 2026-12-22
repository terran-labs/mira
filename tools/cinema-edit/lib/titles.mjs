// Titles as code: each card is an SVG built from the product's wordmark path, fonts and ink, rendered
// to a transparent PNG at the exact size of the delivery it goes on, and laid over the picture by
// ffmpeg with alpha fades (no slides, no movement). The same cards every week; only the copy changes.
//
// Cards: opening (wordmark, week number, date range) on the music's biggest hit; chapter (two to four
// words); lower third (a label and an optional second line); end card (wordmark and the play link).
// Text stays inside the 9:16 safe area (at 1080x1920: clear of the top 210 px, bottom 320 px and right
// 120 px, plus a 60 px left margin) and a 6% title-safe margin at 16:9. Each card's rendered pixels are
// measured and a card that would cross the safe area is scaled down to fit, or the run fails.
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { COLORS, wordmark, fontFiles } from '../brand/brand.mjs'

export function safeArea(W, H) {
  if (H > W) { const u = W / 1080; return { x0: 60 * u, y0: 210 * u, x1: W - 120 * u, y1: H - 320 * u } }
  return { x0: 0.06 * W, y0: 0.06 * H, x1: 0.94 * W, y1: 0.94 * H }
}

const escXml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function defs(u) {
  return `<defs>
<filter id="sh" x="-30%" y="-60%" width="160%" height="220%"><feDropShadow dx="0" dy="${(2 * u).toFixed(1)}" stdDeviation="${(7 * u).toFixed(1)}" flood-color="#000" flood-opacity="0.55"/></filter>
<filter id="shL" x="-30%" y="-80%" width="160%" height="260%"><feDropShadow dx="0" dy="${(1.5 * u).toFixed(1)}" stdDeviation="${(2.5 * u).toFixed(1)}" flood-color="#000" flood-opacity="0.7"/><feDropShadow dx="0" dy="${(2 * u).toFixed(1)}" stdDeviation="${(10 * u).toFixed(1)}" flood-color="#000" flood-opacity="0.6"/></filter>
<radialGradient id="scrim"><stop offset="0" stop-color="#000" stop-opacity="0.42"/><stop offset="0.6" stop-color="#000" stop-opacity="0.18"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
<linearGradient id="rule" x1="0" x2="1"><stop offset="0" stop-color="${COLORS.ink}" stop-opacity="0.85"/><stop offset="1" stop-color="${COLORS.ink}" stop-opacity="0"/></linearGradient>
<linearGradient id="ruleC" x1="0" x2="1"><stop offset="0" stop-color="${COLORS.ink}" stop-opacity="0"/><stop offset="0.5" stop-color="${COLORS.ink}" stop-opacity="0.85"/><stop offset="1" stop-color="${COLORS.ink}" stop-opacity="0"/></linearGradient>
</defs>`
}

function wordmarkAt(cx, cy, width) {
  const wm = wordmark(), s = width / wm.width
  return `<path transform="translate(${(cx - width / 2).toFixed(2)} ${(cy - (wm.height * s) / 2).toFixed(2)}) scale(${s.toFixed(5)})" d="${wm.path}" fill="${COLORS.ink}" fill-rule="evenodd"/>`
}

/** SVG for one card at W x H. `scale` shrinks the content around its anchor when fitting the safe area. */
export function cardSvg(card, W, H, copy, scale = 1) {
  const portrait = H > W
  const u = Math.min(W, H) / 1080
  const sa = safeArea(W, H)
  const cx = (sa.x0 + sa.x1) / 2
  let body = '', anchor = [cx, H / 2]
  if (card.kind === 'opening' || card.kind === 'end') {
    const cy = portrait ? H * 0.44 : H * 0.46
    anchor = [cx, cy]
    const wmW = portrait ? (sa.x1 - sa.x0) * 0.74 : W * (card.kind === 'end' ? 0.26 : 0.30)
    const wmH = wmW * (wordmark().height / wordmark().width)
    const big = portrait ? 62 * u : 74 * u * (H / W) * (16 / 9)
    const scrimRx = wmW * 0.95, scrimRy = wmH * 1.9
    body += card.kind === 'opening' ? `<ellipse cx="${cx}" cy="${cy + wmH * 0.35}" rx="${scrimRx}" ry="${scrimRy}" fill="url(#scrim)"/>` : ''
    body += `<g filter="url(#sh)">${wordmarkAt(cx, cy - wmH * 0.15, wmW)}`
    const y1 = cy + wmH * 0.62 + big * 0.9
    const CONDENSED = 'Barlow Condensed SemiBold, Barlow Condensed'
    if (card.kind === 'opening') {
      // Line one in condensed capitals (wide tracking when short), line two the week and dates.
      const label = copy.weekLabel
      const track = label.length > 10 ? 0.16 : 0.32
      body += `<text x="${cx}" y="${y1}" text-anchor="middle" font-family="${CONDENSED}" font-weight="600" font-size="${big.toFixed(1)}" letter-spacing="${(big * track).toFixed(1)}" fill="${COLORS.ink}">${escXml(label.toUpperCase())}</text>`
      body += `<text x="${cx}" y="${y1 + big * 1.05}" text-anchor="middle" font-family="Barlow" font-weight="400" font-size="${(big * 0.62).toFixed(1)}" letter-spacing="${(big * 0.04).toFixed(1)}" fill="${COLORS.dim}">${escXml(copy.dateText)}</text>`
    } else {
      // The play link first, then the invitation, then an optional small line.
      body += `<text x="${cx}" y="${y1}" text-anchor="middle" font-family="${CONDENSED}" font-weight="600" font-size="${(big * 1.05).toFixed(1)}" letter-spacing="${(big * 0.12).toFixed(1)}" fill="${COLORS.ink}">${escXml(copy.url)}</text>`
      let y = y1
      if (copy.endLine) { y += big * 1.05; body += `<text x="${cx}" y="${y}" text-anchor="middle" font-family="Barlow" font-weight="400" font-size="${(big * 0.62).toFixed(1)}" letter-spacing="${(big * 0.04).toFixed(1)}" fill="${COLORS.dim}">${escXml(copy.endLine)}</text>` }
      if (copy.endSmall) { y += big * 1.0; body += `<text x="${cx}" y="${y}" text-anchor="middle" font-family="Barlow" font-weight="400" font-size="${(big * 0.42).toFixed(1)}" letter-spacing="${(big * 0.05).toFixed(1)}" fill="${COLORS.soft}">${escXml(copy.endSmall)}</text>` }
    }
    body += '</g>'
  } else if (card.kind === 'chapter' && card.center) {
    // On a black hold between chapters: centred, a little larger, with the same hairline above.
    const size = portrait ? 84 * u : 0.1 * H
    const y = (sa.y0 + sa.y1) / 2 + size * 0.35
    anchor = [cx, y]
    body += `<g filter="url(#sh)"><rect x="${cx - size * 1.6}" y="${y - size * 1.25}" width="${size * 3.2}" height="${Math.max(2, 2 * u)}" fill="url(#ruleC)"/>`
    body += `<text x="${cx}" y="${y}" text-anchor="middle" font-family="Barlow Condensed SemiBold, Barlow Condensed" font-weight="600" font-size="${size.toFixed(1)}" letter-spacing="${(size * 0.12).toFixed(1)}" fill="${COLORS.ink}">${escXml(card.text.toUpperCase())}</text></g>`
  } else if (card.kind === 'caption') {
    // A sung lyric line: centred in the lower third, one line at a time, over a soft scrim.
    const size = portrait ? 54 * u : 0.052 * H
    const y = portrait ? sa.y1 - 120 * u : H * 0.86
    anchor = [cx, y]
    body += `<ellipse cx="${cx}" cy="${y - size * 0.35}" rx="${(sa.x1 - sa.x0) * 0.42}" ry="${size * 1.6}" fill="url(#scrim)" opacity="0.8"/>`
    body += `<g filter="url(#shL)"><text x="${cx}" y="${y}" text-anchor="middle" font-family="Barlow" font-weight="500" font-size="${size.toFixed(1)}" letter-spacing="${(size * 0.01).toFixed(1)}" fill="${COLORS.ink}">${escXml(card.text)}</text></g>`
  } else if (card.kind === 'closing') {
    // A plain closing line (the play link), centred.
    const size = portrait ? 80 * u : 0.075 * H
    const y = (sa.y0 + sa.y1) / 2 + size * 0.35
    anchor = [cx, y]
    body += `<g filter="url(#sh)"><text x="${cx}" y="${y}" text-anchor="middle" font-family="Barlow Condensed SemiBold, Barlow Condensed" font-weight="600" font-size="${size.toFixed(1)}" letter-spacing="${(size * 0.1).toFixed(1)}" fill="${COLORS.ink}">${escXml(card.text)}</text></g>`
  } else if (card.kind === 'line') {
    // A burned-in line for social cuts, high in the safe area over a soft scrim.
    const size = portrait ? 64 * u : 0.06 * H
    const y = sa.y0 + size * 1.25
    anchor = [cx, y]
    // Over bright sky: a tight shadow for edge contrast, a wide one for body, and a soft scrim. No box.
    body += `<ellipse cx="${cx}" cy="${y - size * 0.35}" rx="${(sa.x1 - sa.x0) * 0.8}" ry="${size * 2.2}" fill="url(#scrim)" opacity="0.85"/>`
    body += `<g filter="url(#shL)"><text x="${cx}" y="${y}" text-anchor="middle" font-family="Barlow Condensed SemiBold, Barlow Condensed" font-weight="600" font-size="${size.toFixed(1)}" letter-spacing="${(size * 0.04).toFixed(1)}" fill="${COLORS.ink}">${escXml(card.text)}</text></g>`
  } else if (card.kind === 'chapter') {
    // 16:9: large enough to read on a phone-sized player (about 33 px capitals at 960x540), on the
    // left title-safe edge with its baseline at 76% of the height, clear of a player's control bar,
    // over a faint soft scrim. 9:16: inside the vertical safe area.
    const size = portrait ? 70 * u : 0.088 * H
    const x = sa.x0, y = portrait ? sa.y1 - 150 * u : H * 0.76
    anchor = [x, y]
    if (!portrait) body += `<ellipse cx="${x + W * 0.16}" cy="${y - size * 0.45}" rx="${W * 0.3}" ry="${size * 1.7}" fill="url(#scrim)" opacity="0.7"/>`
    body += `<g filter="url(#sh)"><rect x="${x}" y="${y - size * 1.2}" width="${size * 3.2}" height="${Math.max(2, 2 * u)}" fill="url(#rule)"/>`
    body += `<text x="${x - size * 0.04}" y="${y}" font-family="Barlow Condensed SemiBold, Barlow Condensed" font-weight="600" font-size="${size.toFixed(1)}" letter-spacing="${(size * (portrait ? 0.16 : 0.12)).toFixed(1)}" fill="${COLORS.ink}">${escXml(card.text.toUpperCase())}</text></g>`
  } else if (card.kind === 'lower') {
    // 16:9: about 26 px at 960x540, so it reads on a phone-sized player.
    const size = portrait ? 48 * u : 0.048 * H
    const x = sa.x0, y = portrait ? sa.y1 - 60 * u - (card.sub ? size * 1.3 : 0) : H * 0.87 - (card.sub ? size * 1.3 : 0)
    anchor = [x, y]
    // The same faint scrim as the chapter card, so a label holds over bright water or sky.
    body += `<ellipse cx="${x + size * 4}" cy="${y - size * 0.2 + (card.sub ? size * 0.6 : 0)}" rx="${size * 8}" ry="${size * (card.sub ? 2.6 : 2.0)}" fill="url(#scrim)" opacity="0.75"/>`
    body += `<g filter="url(#sh)"><rect x="${x}" y="${y - size * 1.35}" width="${size * 3}" height="${Math.max(1.5, 1.6 * u)}" fill="url(#rule)"/>`
    body += `<text x="${x}" y="${y}" font-family="Barlow" font-weight="500" font-size="${size.toFixed(1)}" letter-spacing="${(size * 0.03).toFixed(1)}" fill="${COLORS.ink}">${escXml(card.text)}</text>`
    if (card.sub) body += `<text x="${x}" y="${y + size * 1.3}" font-family="Barlow" font-weight="400" font-size="${(size * 0.78).toFixed(1)}" letter-spacing="${(size * 0.03).toFixed(1)}" fill="${COLORS.soft}">${escXml(card.sub)}</text>`
    body += '</g>'
  } else throw new Error(`Unknown card ${card.kind}`)
  const t = scale === 1 ? '' : ` transform="translate(${anchor[0]} ${anchor[1]}) scale(${scale.toFixed(4)}) translate(${-anchor[0]} ${-anchor[1]})"`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${defs(u)}<g${t}>${body}</g></svg>`
}

/** Bounding box of pixels above an alpha threshold (ignores the faint scrim and shadow). */
function inkBox(pixels, W, H, threshold = 140) {
  let x0 = W, y0 = H, x1 = -1, y1 = -1
  for (let y = 0; y < H; y++) {
    const row = y * W * 4
    for (let x = 0; x < W; x++) if (pixels[row + x * 4 + 3] >= threshold) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y }
  }
  return x1 < 0 ? null : { x0, y0, x1, y1 }
}

let fontsCache
async function render(svg) {
  const { Resvg } = await import('@resvg/resvg-js')
  fontsCache ??= await fontFiles()
  return new Resvg(svg, { font: { fontFiles: fontsCache, loadSystemFonts: false, defaultFontFamily: 'Barlow' }, background: 'rgba(0,0,0,0)' }).render()
}

/** Render one card to PNG, fitted inside the safe area. Returns the path and the measured ink box. */
export async function renderCard(card, W, H, copy, file) {
  const sa = safeArea(W, H)
  let scale = 1, img, box
  for (let attempt = 0; attempt < 4; attempt++) {
    img = await render(cardSvg(card, W, H, copy, scale))
    box = inkBox(img.pixels, W, H)
    if (!box) throw new Error(`Title ${card.kind} rendered empty (fonts missing?)`)
    const over = Math.max((sa.x0 - box.x0), (box.x1 - sa.x1), (sa.y0 - box.y0), (box.y1 - sa.y1))
    // A glyph's optical overhang (the foot of an A) may cross by a pixel or two; that is not a breach.
    if (over <= Math.max(2, W * 0.002)) break
    const fit = Math.min((sa.x1 - sa.x0) / (box.x1 - box.x0 + 1), (sa.y1 - sa.y0) / (box.y1 - box.y0 + 1), 1)
    scale *= Math.min(fit, 0.97) * 0.98
    if (attempt === 3) throw new Error(`Title ${card.kind} "${card.text ?? ''}" does not fit the safe area at ${W}x${H}`)
  }
  writeFileSync(file, img.asPng())
  return { file, box, scale, safe: sa }
}

/** Render every card of a plan for one delivery size. */
export async function renderPlanTitles(plan, W, H, copy, dir) {
  mkdirSync(dir, { recursive: true })
  const out = []
  for (const [k, card] of plan.titles.entries()) {
    const file = join(dir, `${String(k).padStart(2, '0')}-${card.kind}.png`)
    const r = await renderCard(card, W, H, copy, file)
    const fade = card.fade ?? (card.kind === 'end' ? 0.5 : card.kind === 'opening' ? 0.4 : 0.3)
    out.push({ ...card, ...r, fade })
  }
  return out
}
