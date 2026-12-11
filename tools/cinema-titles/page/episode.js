// The weekly video's titles, as the owner chose them on 11 December 2026: the opening line, feature
// lines and sung lines in style C (Signal: condensed capitals that cut in on the beat with a short
// punch of scale and light), and the closing card in style A (Letter: the wordmark draws on, the
// words come into focus). No name on screen. Nothing slides: motion is opacity, focus, scale about a
// word's own centre and light.
//
// Every element is a pure function of time. episode.mjs resolves the timeline (beats, word times,
// placement requests) and this page only lays it out once (buildEpisode) and poses it (frameAt).
'use strict'

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x))
const easeOut = (x) => 1 - Math.pow(1 - clamp(x), 3)
const easeIn = (x) => Math.pow(clamp(x), 3)
const ramp = (t, start, length) => clamp((t - start) / length)

let MODEL = null
const ITEMS = []

function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e }
function wordmarkSvg(cls) {
  const wm = window.WORDMARK, ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', `0 0 ${wm.width} ${wm.height}`); svg.setAttribute('class', cls)
  const p = document.createElementNS(ns, 'path')
  p.setAttribute('d', wm.path); p.setAttribute('fill-rule', 'evenodd')
  svg.append(p)
  return { svg, path: p }
}
/**
 * Words as spans, with a line break wherever the text has `\n`. Glued words (the copy's ` | `
 * marks) go inside one no-wrap phrase, so the line breaks only between phrases.
 */
function wordSpans(container, words) {
  const spans = []
  let into = container
  words.forEach((w, i) => {
    if (w.br) { container.append(document.createElement('br')); into = container; return }
    if (w.glue && into === container) { into = el('span', 'ph'); container.append(into) }
    const s = el('span', `w${w.emph ? ' emph' : ''}`, w.text)
    into.append(s)
    const next = words[i + 1]
    if (!w.glue) into = container
    if (next && !next.br) into.append(document.createTextNode(' '))
    spans.push({ el: s, at: w.at, emph: Boolean(w.emph) })
  })
  return spans
}

// --- placement: an anchor inside the safe area, moved clear of what the editor asks to avoid ---

const ANCHORS = {
  'top-left': ['flex-start', 'flex-start', 'left'], top: ['flex-start', 'center', 'center'], 'top-right': ['flex-start', 'flex-end', 'right'],
  left: ['center', 'flex-start', 'left'], center: ['center', 'center', 'center'], right: ['center', 'flex-end', 'right'],
  'bottom-left': ['flex-end', 'flex-start', 'left'], bottom: ['flex-end', 'center', 'center'], 'bottom-right': ['flex-end', 'flex-end', 'right'],
}
/** Where to try next when the asked anchor covers the subject: the same edge first, then the opposite one. */
const ORDER = ['bottom-left', 'bottom', 'bottom-right', 'top-left', 'top', 'top-right', 'left', 'right', 'center']
function setAnchor(box, anchor) {
  const [v, h, align] = ANCHORS[anchor] ?? ANCHORS['bottom-left']
  box.style.justifyContent = v; box.style.alignItems = h; box.style.textAlign = align
  box.dataset.anchor = anchor
}
function overlap(a, b) {
  const x = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
  const y = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
  return x * y
}
/** The text block's rectangle, in pixels, as laid out now. */
function blockRect(it) { return it.block.getBoundingClientRect() }
/** Put the item at its anchor, or at the first anchor in ORDER whose block keeps clear of `avoid`. */
function place(it) {
  const want = it.item.anchor ?? (it.item.kind === 'end' ? 'center' : 'bottom-left')
  setAnchor(it.box, want)
  const a = it.item.avoid
  if (!a) return
  const W = innerWidth, H = innerHeight
  const avoid = { left: a[0] * W, top: a[1] * H, right: (a[0] + a[2]) * W, bottom: (a[1] + a[3]) * H }
  let best = want, bestCover = overlap(blockRect(it), avoid)
  if (bestCover === 0) return
  // The closing card is a centred letter: it tries above and below the subject before any corner.
  const order = it.item.kind === 'end' ? ['top', 'bottom', ...ORDER] : ORDER
  for (const anchor of [want, ...order.filter((x) => x !== want)]) {
    setAnchor(it.box, anchor)
    const cover = overlap(blockRect(it), avoid)
    if (cover < bestCover) { best = anchor; bestCover = cover }
    if (cover === 0) break
  }
  setAnchor(it.box, best)
}
/**
 * Size a line to the largest that keeps it on at most `rows` rows (never more than two sung or
 * feature lines on screen): a short line sets larger and fills more of the frame, up to a cap (1.6
 * times its base size in 9:16, where the frame is narrow and tall, 1.2 times in 16:9); a long one
 * sets smaller, down to three quarters of its base. Measured once, before anything shows.
 */
function fitSize(it, rows) {
  const line = it.line
  const base = parseFloat(getComputedStyle(line).fontSize)
  const portrait = document.body.classList.contains('portrait')
  const cap = it.item.kind === 'opening' ? 1 : portrait ? 1.6 : 1.2
  const fits = (size) => {
    line.style.fontSize = `${size}px`
    const lh = parseFloat(getComputedStyle(line).lineHeight) || size
    return line.getBoundingClientRect().height <= lh * rows + 1
  }
  // The floor: three quarters of the base size, lower in 9:16 where a long opening or line must
  // still keep to its rows across a narrow frame.
  const floor = portrait ? (it.item.kind === 'opening' ? 0.55 : 0.6) : 0.75
  let lo = base * floor, hi = base * cap
  if (fits(hi)) return
  if (!fits(lo)) return
  for (let i = 0; i < 12; i++) { const mid = (lo + hi) / 2; if (fits(mid)) lo = mid; else hi = mid }
  fits(lo)
}

/**
 * The rows a line sets in, as lists of its words, read from where the words landed. Each word also
 * carries its part: the stretch between deliberate breaks (`\n` in the text).
 */
function rowsOf(it) {
  const rows = []
  let part = 0, last = null
  for (const node of it.line.querySelectorAll('.w, br')) {
    if (node.nodeName === 'BR') { part++; continue }
    if (!(node instanceof HTMLElement)) continue
    const top = Math.round(node.offsetTop)
    if (last === null || Math.abs(top - last) > 2) { rows.push([]); last = top }
    rows[rows.length - 1].push({ text: node.textContent, part })
  }
  return rows
}
/** A row holding one word on its own, cut from a part of three or more words. */
function orphaned(rows) {
  const parts = new Map()
  for (const row of rows) for (const w of row) parts.set(w.part, (parts.get(w.part) ?? 0) + 1)
  return rows.some((row) => row.length === 1 && (parts.get(row[0].part) ?? 0) >= 3)
}
/**
 * No orphaned word, and no more than `maxRows` rows: first narrow the line so its rows rebalance
 * (a word from the row above comes down to keep the last one company), then, if that cannot do
 * it, set the type a little smaller (to 82% at most) and try again.
 */
function unorphan(it, maxRows) {
  const line = it.line
  const ok = () => { const rows = rowsOf(it); return rows.length <= maxRows && !orphaned(rows) }
  if (ok()) return true
  const size0 = parseFloat(getComputedStyle(line).fontSize)
  for (let shrink = 1; shrink >= 0.82; shrink -= 0.03) {
    line.style.fontSize = `${size0 * shrink}px`
    line.style.maxWidth = ''
    const full = line.getBoundingClientRect().width
    for (let f = 1; f >= 0.55; f -= 0.03) {
      line.style.maxWidth = `${full * f}px`
      if (ok()) return true
    }
  }
  line.style.fontSize = `${size0}px`; line.style.maxWidth = ''
  return false
}

/**
 * The credit row keeps clear of the centred block. If the logo and the credit will not both fit on
 * one row, or the row would touch the block, they stack centred, logo above the credit, at the foot
 * of the safe area; if even that touches the block, a warning is returned.
 */
function fitCredits(it) {
  it.box.style.visibility = 'visible'
  const row = it.credits, [mark, credit] = row.children
  const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
  const block = it.block.getBoundingClientRect()
  const tight = mark.getBoundingClientRect().width + credit.getBoundingClientRect().width + 0.06 * row.getBoundingClientRect().width > row.getBoundingClientRect().width
  if (tight || hit(row.getBoundingClientRect(), block)) row.classList.add('stacked')
  it.creditsLayout = row.classList.contains('stacked') ? 'stacked' : 'corners'
  it.creditsClear = !hit(row.getBoundingClientRect(), block)
  it.box.style.visibility = 'hidden'
}

// --- building -------------------------------------------------------------------------------

function buildEpisode(model) {
  MODEL = model
  document.body.className = model.height > model.width ? 'portrait' : 'landscape'
  const stage = document.getElementById('stage')
  stage.textContent = ''
  ITEMS.length = 0
  for (const item of model.items) {
    const box = el('div', `item ${item.kind}`), block = el('div', 'block')
    const it = { item, box, block }
    box.append(block)
    if (item.kind === 'end') {
      // A: the wordmark, the closing line, mira.cc, the small line.
      const wm = wordmarkSvg('wm'); it.wm = wm
      const close = el('div', 'close'); it.words = wordSpans(close, item.words)
      const url = el('div', 'url', item.url); it.url = url
      const small = el('div', 'small', item.small); it.small = small
      block.append(wm.svg, close, url, small)
      // The credit row, quiet and outside the centred block so the centre stays where it was: the
      // owner's falcon lower left, "An Aubrey Falconer project" lower right, on one baseline.
      if (item.logo || item.credit) {
        const row = el('div', 'credits'); it.credits = row
        const mark = document.createElement('img'); mark.className = 'logo'; mark.alt = ''
        if (item.logo) mark.src = item.logo; else mark.style.visibility = 'hidden'
        row.append(mark, el('div', 'credit', item.credit ?? ''))
        box.append(row)
      }
    } else {
      // C: opening, feature line or sung line.
      if (item.kind === 'opening') { const wm = wordmarkSvg('wm'); it.wm = wm; block.append(wm.svg) }
      const line = el('div', 'line'); it.line = line; it.words = wordSpans(line, item.words)
      block.append(line)
      if (item.marker) { const m = el('div', 'marker', item.marker); it.marker = m; block.append(m) }
      if (item.kind === 'opening' && item.words.filter((w) => !w.br).length > 8) box.classList.add('long')
    }
    stage.append(box)
    // Its anchor before anything is measured, so the rows measured are the rows shown.
    setAnchor(box, item.anchor ?? (item.kind === 'end' ? 'center' : 'bottom-left'))
    ITEMS.push(it)
  }
  // Layout once, every word visible to measure: size to two rows, then place clear of the subject.
  // The halves of one sung line share one size (the smaller of the two), so a line never changes
  // size partway through; each line still sets as large as it can.
  for (const it of ITEMS) if (it.line) { it.box.style.visibility = 'visible'; fitSize(it, it.item.kind === 'opening' ? 3 : 2); it.box.style.visibility = 'hidden' }
  const shared = new Map()
  for (const it of ITEMS) if (it.item.kind === 'lyric') {
    const size = parseFloat(it.line.style.fontSize), key = it.item.group ?? it.item.section ?? ''
    shared.set(key, Math.min(shared.get(key) ?? Infinity, size))
  }
  for (const it of ITEMS) if (it.item.kind === 'lyric') it.line.style.fontSize = `${shared.get(it.item.group ?? it.item.section ?? '')}px`
  // Then no line leaves a word on a row by itself, and the opening keeps to three rows, the rest to two.
  for (const it of ITEMS) if (it.line) {
    it.box.style.visibility = 'visible'
    it.orphanFree = unorphan(it, it.item.kind === 'opening' ? 3 : 2)
    it.box.style.visibility = 'hidden'
  }
  for (const it of ITEMS) {
    it.box.style.visibility = 'visible'
    place(it)
    it.box.style.visibility = 'hidden'
    if (it.wm) { it.wm.len = it.wm.path.getTotalLength(); it.wm.path.style.strokeDasharray = String(it.wm.len) }
    if (it.credits) fitCredits(it)
  }
  return ITEMS.map((it) => ({ kind: it.item.kind, anchor: it.box.dataset.anchor ?? 'center',
    rows: it.line ? rowsOf(it).map((row) => row.map((w) => w.text)) : null, orphanFree: it.orphanFree ?? true,
    credits: it.creditsLayout ?? null, creditsClear: it.creditsClear ?? true }))
}

// --- posing ---------------------------------------------------------------------------------

/** Seconds since the last beat at or before t. */
function sinceBeat(t) {
  const beats = MODEL.beats
  let lo = 0, hi = beats.length - 1, last = -Infinity
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (beats[mid] <= t + 1e-6) { last = beats[mid]; lo = mid + 1 } else hi = mid - 1 }
  return t - last
}

/** Seconds a frame is visible on, false outside. */
function active(it, t) { return t >= it.item.in - 1e-6 && t < it.item.out }

function frameAt(t) {
  let any = false
  for (const it of ITEMS) {
    const on = active(it, t)
    it.box.style.visibility = on ? 'visible' : 'hidden'
    if (!on) continue
    any = true
    if (it.item.kind === 'end') poseLetterEnd(it, t - it.item.in)
    else poseSignal(it, t)
  }
  return any
}

// C, Signal. A word cuts in at its time with a punch: 12% larger and a flash of light, both
// decaying well before the next beat. A punchline's key word (emph) holds its light for a beat and
// lands larger. The line cuts out at its end.
function poseSignal(it, t) {
  const beat = MODEL.beat
  const gone = it.item.out - t < 1 / MODEL.fps
  for (const w of it.words) {
    const since = t - w.at
    const vis = since >= 0 && !gone
    w.el.style.opacity = vis ? '1' : '0'
    if (!vis) continue
    if (w.emph) {
      const held = clamp(1 - since / beat)
      w.el.style.transform = `scale(${(1 + 0.08 + 0.22 * Math.exp(-since * 10)).toFixed(4)})`
      w.el.style.setProperty('--flash', (0.35 + 0.65 * held).toFixed(3))
    } else {
      const k = Math.exp(-since * 14)
      w.el.style.transform = `scale(${(1 + 0.12 * k).toFixed(4)})`
      w.el.style.setProperty('--flash', k.toFixed(3))
    }
  }
  const local = t - it.item.in
  if (it.wm) {
    it.wm.path.style.strokeDashoffset = String(it.wm.len * (1 - easeOut(ramp(local, 0, beat / 2))))
    it.wm.path.style.fillOpacity = local > beat / 2 && !gone ? '1' : '0'
  }
  if (it.marker) {
    const last = Math.max(...it.words.map((w) => w.at))
    it.marker.style.opacity = t > last + beat && !gone ? '0.92' : '0'
  }
  it.box.style.setProperty('--scrim', gone ? '0' : '1')
}

// A, Letter, for the closing card: the wordmark draws on, the closing words come into focus a
// quarter beat apart, then mira.cc and the small line. It stays to the end of the cut.
function poseLetterEnd(it, local) {
  const beat = MODEL.beat
  it.wm.path.style.strokeDashoffset = String(it.wm.len * (1 - easeOut(ramp(local, 0.05, 1.1))))
  it.wm.path.style.fillOpacity = String(easeOut(ramp(local, 0.9, 0.6)))
  const step = Math.max(beat / 4, 0.12)
  it.words.forEach((w, i) => {
    const x = easeOut(ramp(local, 0.6 + i * step, 0.55))
    w.el.style.opacity = String(x)
    w.el.style.filter = `blur(${((1 - x) * 0.6).toFixed(3)}em)`
    w.el.style.transform = `scale(${(1.035 - 0.035 * x).toFixed(4)})`
  })
  const after = 0.6 + it.words.length * step + 0.3
  it.url.style.opacity = String(easeOut(ramp(local, after, 0.6)))
  it.small.style.opacity = String(0.92 * easeOut(ramp(local, after + 0.35, 0.6)))
  // The credits once the centre has settled: a plain fade, no movement.
  if (it.credits) it.credits.style.opacity = String(0.72 * easeOut(ramp(local, after + 1.4, 0.9)))
  it.box.style.setProperty('--scrim', String(easeOut(ramp(local, 0, 0.8))))
}

/**
 * Load every face the titles use before anything is measured. document.fonts.ready settles at
 * once on a page with no text yet, so without this the rows were measured in a fallback font and
 * drawn in Barlow Condensed, and a line could break differently on screen than when it was sized.
 */
window.loadFonts = () => Promise.all(['400', '500', '600'].map((w) => document.fonts.load(`${w} 40px "Barlow"`))
  .concat(['500', '600'].map((w) => document.fonts.load(`${w} 40px "Barlow Condensed"`))))
window.buildEpisode = buildEpisode
window.frameAt = frameAt
