// The weekly video's titles, as the owner chose them on 11 December 2026: the opening line, feature
// lines and sung lines in style C (Signal: condensed capitals that cut in on the beat with a short
// punch of scale and light), and the closing card in style A (Letter: the wordmark fades in, the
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
  // A band of light that can cross the wordmark (the opening's entrance): the same shape, filled
  // with a narrow white band and softened, so the light blooms a little past the letters' edges.
  const run = document.createElementNS(ns, 'linearGradient')
  run.id = `glint-${++glints}`; run.setAttribute('gradientUnits', 'userSpaceOnUse')
  run.setAttribute('y1', '0'); run.setAttribute('y2', String(wm.height * 0.6))
  for (const [offset, alpha] of [[0, 0], [0.5, 1], [1, 0]]) { const stop = document.createElementNS(ns, 'stop'); stop.setAttribute('offset', String(offset)); stop.setAttribute('stop-color', '#fff'); stop.setAttribute('stop-opacity', String(alpha)); run.append(stop) }
  const glint = document.createElementNS(ns, 'path')
  glint.setAttribute('d', wm.path); glint.setAttribute('fill-rule', 'evenodd'); glint.setAttribute('class', 'glint'); glint.style.fill = `url(#${run.id})`
  svg.append(run, glint)
  return { svg, path: p, glint, run, width: wm.width, height: wm.height }
}
let glints = 0

// The closing card's one shadow.
// Every element of the closing card's centre (wordmark, sentence, small line, the domain with its
// icon) carries this one shadow and no other; the owner's mark and the credit at the foot carry
// none (the owner, 11 December 2026). Two layers of black: a contact shadow just below the shape and a soft halo round
// it. Lengths are in em, where an element's em is its type size, or for a drawing its cap height
// over 0.7 (Barlow's capitals are 0.7 em tall), so a large element's shadow is the same shadow, larger.
const CARD_SHADOW = [
  { dy: 0.05, blur: 0.09, alpha: 0.5 },   // contact: offset down, tight
  { dy: 0, blur: 0.28, alpha: 0.5 },      // halo: no offset, soft
]
let shadowCount = 0
/**
 * Give `node` the card's shadow at the scale `em` (pixels). `ink` is the alpha its own colour is
 * painted at (a glass pill is translucent): the shadow is cast from the shape as if solid, so a faded
 * element's shadow is as strong as any other's, and it is cut away under the shape itself, so a
 * faded shape is not darkened by its own shadow (a broad shape would darken more than a thin one).
 */
function cardShadow(node, em, ink = 1) {
  const ns = 'http://www.w3.org/2000/svg'
  let defs = document.getElementById('card-shadows')
  if (!defs) {
    const svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('width', '0'); svg.setAttribute('height', '0'); svg.style.position = 'absolute'
    defs = document.createElementNS(ns, 'defs'); defs.id = 'card-shadows'
    svg.append(defs); document.body.append(svg)
  }
  const make = (tag, attrs, into) => { const e = document.createElementNS(ns, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); into.append(e); return e }
  const r = node.getBoundingClientRect(), pad = 1.3 * em
  const id = `card-shadow-${++shadowCount}`
  const f = make('filter', { id, x: -pad / r.width, y: -pad / r.height, width: 1 + 2 * pad / r.width, height: 1 + 2 * pad / r.height, 'color-interpolation-filters': 'sRGB' }, defs)
  make('feFuncA', { type: 'linear', slope: 1 / ink }, make('feComponentTransfer', { in: 'SourceAlpha', result: 'shape' }, f))
  CARD_SHADOW.forEach((layer, i) => {
    make('feGaussianBlur', { in: 'shape', stdDeviation: layer.blur * em, result: `blur${i}` }, f)
    make('feOffset', { in: `blur${i}`, dy: layer.dy * em, result: `moved${i}` }, f)
    make('feFuncA', { type: 'linear', slope: layer.alpha }, make('feComponentTransfer', { in: `moved${i}`, result: `layer${i}` }, f))
  })
  const merged = make('feMerge', { result: 'shadow' }, f)
  CARD_SHADOW.forEach((_, i) => make('feMergeNode', { in: `layer${CARD_SHADOW.length - 1 - i}` }, merged))
  make('feComposite', { in: 'shadow', in2: 'shape', operator: 'out', result: 'outside' }, f)
  const out = make('feMerge', {}, f)
  make('feMergeNode', { in: 'outside' }, out); make('feMergeNode', { in: 'SourceGraphic' }, out)
  node.style.filter = `url(#${id})`
}

/**
 * The icon beside the domain, so an unfamiliar ending reads as an address (end.domainIcon). Each is
 * drawn here as paths on a 24 unit square (no image, no icon font) that stands one capital tall on
 * the baseline, so 24 units are 0.7 em and a stroke of 3.2 units is about a stem of Barlow
 * Semibold. `after` puts it behind the name ("Mira.cc" then an arrow); `fill` marks a solid shape;
 * `ink` is whether it is white or carries the lettering's pastel run when end.domainIconInk does
 * not say. The owner chose the chain link, in the run (11 December 2026): it is the default.
 */
const DOMAIN_ICONS = {
  // A globe: a circle, its equator and one meridian.
  globe: { ink: 'white', stroke: 2.7, paths: ['M12 1.8a10.2 10.2 0 1 0 0 20.4a10.2 10.2 0 1 0 0-20.4z', 'M1.8 12h20.4', 'M12 1.8c3 2.9 4.5 6.3 4.5 10.2s-1.5 7.3-4.5 10.2c-3-2.9-4.5-6.3-4.5-10.2s1.5-7.3 4.5-10.2z'] },
  // A chain link: two open links facing each other and the bar that joins them, tilted.
  link: { ink: 'pastel', stroke: 3.5, turn: 'rotate(-45 12 12) translate(12 12) scale(.88) translate(-12 -12)', paths: ['M9.4 6.2H8a5.8 5.8 0 0 0 0 11.6h1.4', 'M14.6 6.2H16a5.8 5.8 0 0 1 0 11.6h-1.4', 'M8.7 12h6.6'] },
  // An arrow leaving a rounded square, up and to the right.
  external: { ink: 'white', stroke: 3.1, paths: ['M10.5 5.5H6.2A3.2 3.2 0 0 0 3 8.7v9.1A3.2 3.2 0 0 0 6.2 21h9.1a3.2 3.2 0 0 0 3.2-3.2v-4.3', 'M11.5 12.5L21 3', 'M14.3 3H21v6.7'] },
  // A plain arrow up and to the right, after the name.
  arrow: { ink: 'pastel', after: true, stroke: 3.2, paths: ['M4.5 19.5L19.5 4.5', 'M8 4.5h11.5V16'] },
  // The pointer of a mouse, after the name, as if about to click.
  cursor: { ink: 'pastel', after: true, stroke: 1.6, paths: [{ fill: true, d: 'M6 2.2V19l4.3-3.7 2.8 6.1 2.9-1.3-2.8-6h5.7z' }] },
  // A browser window: its frame and the bar across the top.
  window: { ink: 'white', stroke: 3, paths: ['M5 3.5h14A3.2 3.2 0 0 1 22.2 6.7v10.6A3.2 3.2 0 0 1 19 20.5H5A3.2 3.2 0 0 1 1.8 17.3V6.7A3.2 3.2 0 0 1 5 3.5z', 'M1.8 9.7h20.4'] },
  none: null,
}
/** The icon as an element: its drawing is a mask, and its colour is the element's own background. */
function domainIcon(name, ink) {
  const icon = DOMAIN_ICONS[name]
  const shapes = icon.paths.map((p) => typeof p === 'string'
    ? `<path d="${p}" fill="none" stroke="#000" stroke-width="${icon.stroke}" stroke-linecap="round" stroke-linejoin="round"/>`
    : `<path d="${p.d}" fill="#000" stroke="#000" stroke-width="${icon.stroke}" stroke-linejoin="round"/>`).join('')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><g${icon.turn ? ` transform="${icon.turn}"` : ''}>${shapes}</g></svg>`
  const node = el('span', `icon ${ink ?? icon.ink}`)
  node.style.setProperty('--icon', `url("data:image/svg+xml,${encodeURIComponent(svg)}")`)
  return node
}
/** The domain's treatments (end.domainStyle), and which of them are pills. README.md describes each. */
const DOMAIN_STYLES = { 'glass-hairline': 'pill', 'glass-glow': 'pill', rainbow: 'pill', underline: 'bare', globe: 'bare', pastel: 'bare' }
/** The alpha of the smoked glass (episode.css --glass), for the shadow under a glass pill. */
const GLASS_ALPHA = 0.74

/**
 * The closing card's small line: its phrases, with a dot between neighbours on one row. Called once
 * with every break allowed, then again with the breaks the browser chose, so no row ends on a dot.
 */
function smallLine(node, text, breaks = []) {
  node.textContent = ''
  const phrases = text.split(' · ').map((p) => el('span', 'ph', p))
  phrases.forEach((p, i) => {
    if (i > 0) node.append(breaks.includes(i) ? document.createElement('br') : el('span', 'sep', ' · '))
    if (i > 0 && !breaks.includes(i)) node.append(document.createElement('wbr'))
    node.append(p)
  })
  return phrases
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
function stand(box, anchor) {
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
  // The closing card's lift (raise or band) is part of where it stands, so it is in place before anything is measured.
  const setAnchor = (box, anchor) => { stand(box, anchor); if (it.item.kind === 'end') raise(it) }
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
  // Where the episode puts them (end.credits): `y`, the height of their foot as a share of the
  // frame's (it may be below the safe area, on the grass under a horizon), and `layout`: corners,
  // left, right, stacked or centre (one small centred line in the card's stack). Without a layout they take the corners, or stack when they must.
  const at = it.item.creditsAt ?? {}
  if (Number.isFinite(at.y)) row.style.bottom = `${(it.box.getBoundingClientRect().bottom - at.y * innerHeight).toFixed(1)}px`
  if (at.layout && at.layout !== 'corners') row.classList.add(at.layout)
  const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
  const block = it.block.getBoundingClientRect()
  const tight = mark.getBoundingClientRect().width + credit.getBoundingClientRect().width + 0.06 * row.getBoundingClientRect().width > row.getBoundingClientRect().width
  if (!at.layout && (tight || hit(row.getBoundingClientRect(), block))) row.classList.add('stacked')
  it.creditsLayout = ['stacked', 'left', 'right', 'centre'].find((c) => row.classList.contains(c)) ?? 'corners'
  it.creditsClear = !hit(row.getBoundingClientRect(), block)
  it.box.style.visibility = 'hidden'
}

/**
 * A centred closing card sits above the middle, in the sky and clear of a horizon: up by
 * `item.raise` wordmark heights (1 unless the episode's end.raise says otherwise), never past the
 * top of the safe area. Decided once, before anything shows; an anchored card stays at its anchor.
 */
function raise(it) {
  it.block.style.top = ''
  if (it.box.dataset.anchor !== 'center') return
  const block = it.block.getBoundingClientRect(), box = it.box.getBoundingClientRect()
  // A band (end.band: [top, bottom] as shares of the frame's height, say the sky down to the
  // horizon) centres the card in it; otherwise the card is raised by wordmark heights. Either way
  // it stays inside the safe area.
  const band = it.item.band
  const want = band ? (band[0] + band[1]) / 2 * innerHeight - (block.top + block.height / 2) : -(it.item.raise ?? 0) * it.wm.svg.getBoundingClientRect().height
  const move = Math.min(box.bottom - block.bottom, Math.max(box.top - block.top, want))
  if (move) it.block.style.top = `${move}px`
}
/** The one shadow on every element of the closing card, each at its own scale (CARD_SHADOW). */
function shadeCard(it) {
  it.box.style.visibility = 'visible'
  const type = (node) => parseFloat(getComputedStyle(node).fontSize)
  cardShadow(it.wm.svg, it.wm.svg.getBoundingClientRect().height / 0.7)
  cardShadow(it.close, type(it.close))
  cardShadow(it.small, type(it.small))
  // A pill casts the shadow and so does the label on it; without a pill the domain casts it once.
  cardShadow(it.domain, type(it.domain), it.domainStyle.startsWith('glass') ? GLASS_ALPHA : 1)
  if (DOMAIN_STYLES[it.domainStyle] === 'pill') cardShadow(it.label, type(it.domain))
  // The owner's mark and the credit carry no shadow (his choice, 11 December 2026).
  // One run of colour through the icon and the lettering (the owner, 11 December 2026): each takes
  // it from where it stands in the label, so whichever comes first starts the run and the other carries it on.
  const left = it.label.getBoundingClientRect().left
  for (const part of [it.icon, it.name]) if (part) part.style.setProperty('--run-dx', `${(part.getBoundingClientRect().left - left).toFixed(2)}px`)
  // The colour run is 1.7 times the domain's width, so over half the spectrum shows at any moment.
  it.runWidth = 1.7 * it.label.getBoundingClientRect().width
  it.domain.style.setProperty('--run-width', `${it.runWidth}px`)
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
      // A: the wordmark, the closing line, the small line directly beneath it, then the domain.
      const wm = wordmarkSvg('wm'); it.wm = wm
      const close = el('div', 'close'); it.words = wordSpans(close, item.words); it.close = close
      const small = el('div', 'small'); it.small = small; smallLine(small, item.small)
      const style = item.domainStyle ?? 'pastel'
      if (!DOMAIN_STYLES[style]) throw new Error(`end.domainStyle "${style}": one of ${Object.keys(DOMAIN_STYLES).join(', ')}`)
      const iconName = item.domainIcon ?? 'link'
      if (!(iconName in DOMAIN_ICONS)) throw new Error(`end.domainIcon "${iconName}": one of ${Object.keys(DOMAIN_ICONS).join(', ')}`)
      if (item.domainIconInk && !['white', 'pastel'].includes(item.domainIconInk)) throw new Error(`end.domainIconInk "${item.domainIconInk}": white or pastel`)
      const domain = el('div', `domain ${style === 'globe' ? 'globe-only' : style}`), label = el('span', 'label'), name = el('span', 'name', item.url)
      it.domain = domain; it.label = label; it.name = name; it.domainStyle = style
      label.append(name); domain.append(label)
      if (DOMAIN_ICONS[iconName]) {
        it.icon = domainIcon(iconName, item.domainIconInk)
        if (DOMAIN_ICONS[iconName].after) { label.classList.add('after'); label.append(it.icon) } else label.prepend(it.icon)
      }
      block.append(wm.svg, close, small, domain)
      // The credit row, quiet and outside the centred block so the centre stays where it was: the
      // owner's mark lower left, "An Aubrey Falconer project" lower right, on one baseline. The mark
      // is his file used as a mask and painted in the credit's own gray.
      if (item.logo || item.credit) {
        const row = el('div', 'credits'); it.credits = row
        const mark = el('div', 'mark'), logo = el('div', 'logo'); it.mark = mark; it.logo = logo
        if (item.logo) { logo.style.setProperty('--logo', `url("${item.logo.src}")`); logo.style.setProperty('--logo-aspect', String(item.logo.aspect)) }
        else mark.style.visibility = 'hidden'
        mark.append(logo)
        const credit = el('div', 'credit', item.credit ?? ''); it.credit = credit
        row.append(mark, credit)
        box.append(row)
      }
    } else {
      // C: opening, feature line or sung line.
      if (item.kind === 'opening') { const wm = wordmarkSvg('wm'); it.wm = wm; block.append(wm.svg) }
      // The opening may come without its sentence (opening.sentence: false): the wordmark and the marker alone.
      it.words = []
      if (item.words.length) { const line = el('div', 'line'); it.line = line; it.words = wordSpans(line, item.words); block.append(line) }
      else box.classList.add('bare')
      if (item.marker) { const m = el('div', 'marker', item.marker); it.marker = m; block.append(m) }
      if (item.kind === 'opening' && item.words.filter((w) => !w.br).length > 8) box.classList.add('long')
    }
    stage.append(box)
    // Its anchor before anything is measured, so the rows measured are the rows shown.
    stand(box, item.anchor ?? (item.kind === 'end' ? 'center' : 'bottom-left'))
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
    if (it.small) {
      // The small line breaks only between phrases; where the browser broke it, the dot goes.
      const phrases = smallLine(it.small, it.item.small)
      const breaks = phrases.map((p, i) => i > 0 && p.offsetTop > phrases[i - 1].offsetTop + 2 ? i : -1).filter((i) => i > 0)
      if (breaks.length) smallLine(it.small, it.item.small, breaks)
    }
    place(it)
    it.box.style.visibility = 'hidden'
    if (it.wm) { it.wm.len = it.wm.path.getTotalLength(); it.wm.path.style.strokeDasharray = String(it.wm.len) }
    if (it.credits) fitCredits(it)
    if (it.item.kind === 'end') shadeCard(it)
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

/** Seconds the opening's wordmark takes to arrive. */
const WM_IN = 1.1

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
    // The opening's wordmark comes into focus over a second: it fades up, sharpens and settles from
    // a little large, and a band of light crosses it, past the star, as it lands (the owner, 11
    // December 2026: larger, and in "with a nice effect"). Nothing slides.
    const x = easeOut(ramp(local, 0, WM_IN)), h = it.wm.svg.getBoundingClientRect().height || 1
    it.wm.path.style.strokeDashoffset = '0'; it.wm.path.style.fillOpacity = '1'
    it.wm.svg.style.opacity = gone ? '0' : String(easeOut(ramp(local, 0, WM_IN * 0.7)))
    it.wm.svg.style.transform = `scale(${(1.08 - 0.08 * x).toFixed(4)})`
    it.wm.svg.style.filter = `blur(${((1 - x) * 0.16 * h).toFixed(2)}px) drop-shadow(0 0 ${(0.22 * h).toFixed(1)}px rgb(0 0 0 / .5))`
    const sweep = ramp(local, WM_IN * 0.45, WM_IN * 0.95), across = -0.25 + 1.5 * (sweep * sweep * (3 - 2 * sweep))
    it.wm.run.setAttribute('x1', String((across - 0.15) * it.wm.width)); it.wm.run.setAttribute('x2', String((across + 0.15) * it.wm.width))
    it.wm.glint.style.opacity = String(Math.sin(Math.PI * sweep) ** 0.6 || 0)
    it.wm.glint.style.filter = `blur(${(0.06 * it.wm.height).toFixed(1)}px)`
  }
  if (it.marker) {
    // After the last word and a beat; with no sentence, as the wordmark lands.
    const shows = it.words.length ? Math.max(...it.words.map((w) => w.at)) + beat : it.item.in + WM_IN * 0.75
    it.marker.style.opacity = gone ? '0' : String(0.92 * (it.words.length ? +(t > shows) : easeOut(ramp(t, shows, 0.5))))
  }
  // The shade is there with the words; behind an opening it comes up with the wordmark, so it never stands alone.
  it.box.style.setProperty('--scrim', gone ? '0' : it.item.kind === 'opening' ? String(easeOut(ramp(local, 0, WM_IN * 0.7))) : '1')
}

// A, Letter, for the closing card: the wordmark fades in, the closing words come into focus a
// quarter beat apart, then the small line and the domain. It stays to the end of the cut.
function poseLetterEnd(it, local) {
  const beat = MODEL.beat
  // The wordmark fades in whole, no outline drawn first (the owner, 11 December 2026: "just fade it in").
  it.wm.path.style.strokeDashoffset = '0'; it.wm.path.style.fillOpacity = '1'
  it.wm.svg.style.opacity = String(easeOut(ramp(local, 0.05, 0.9)))
  const step = Math.max(beat / 4, 0.12)
  it.words.forEach((w, i) => {
    const x = easeOut(ramp(local, 0.6 + i * step, 0.55))
    w.el.style.opacity = String(x)
    w.el.style.filter = `blur(${((1 - x) * 0.6).toFixed(3)}em)`
    w.el.style.transform = `scale(${(1.035 - 0.035 * x).toFixed(4)})`
  })
  const after = 0.6 + it.words.length * step + 0.3
  it.small.style.opacity = String(0.92 * easeOut(ramp(local, after, 0.6)))
  it.domain.style.opacity = String(easeOut(ramp(local, after + 0.35, 0.6)))
  // The domain's colours drift along it, one full run in 36 seconds; the domain itself is still.
  it.domain.style.setProperty('--run-x', `${(-(local / 36) * it.runWidth).toFixed(2)}px`)
  // The credits once the centre has settled: a plain fade, no movement. Their gray is --credit-ink.
  if (it.credits) it.credits.style.opacity = String(easeOut(ramp(local, after + 1.4, 0.9)))
  it.box.style.setProperty('--scrim', String(easeOut(ramp(local, 0, 0.8))))
}

/**
 * Load every face the titles use before anything is measured. document.fonts.ready settles at
 * once on a page with no text yet, so without this the rows were measured in a fallback font and
 * drawn in Barlow Condensed, and a line could break differently on screen than when it was sized.
 */
window.loadFonts = () => Promise.all(['400', '500', '600'].map((w) => document.fonts.load(`${w} 40px "Barlow"`))
  .concat(['500', '600'].map((w) => document.fonts.load(`${w} 40px "Barlow Condensed"`))))

// For the fast route (lib/fast.mjs). A segment's picture is drawn in layers: `base`, everything but
// the closing card's domain, and `live`, the domain alone, whose colours never stop drifting. Once
// the card has settled the base is one still picture and only the domain's small strip changes.

/** A rectangle grown by `pad`, as [x, y, width, height] in whole even pixels inside the frame. */
function boxOf(rects, pad) {
  let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity
  for (const [q, p] of rects) { l = Math.min(l, q.left - (p ?? pad)); t = Math.min(t, q.top - (p ?? pad)); r = Math.max(r, q.right + (p ?? pad)); b = Math.max(b, q.bottom + (p ?? pad)) }
  l = Math.max(0, Math.floor(l / 2) * 2); t = Math.max(0, Math.floor(t / 2) * 2)
  r = Math.min(innerWidth, Math.ceil(r / 2) * 2); b = Math.min(innerHeight, Math.ceil(b / 2) * 2)
  return [l, t, r - l, b - t]
}
/**
 * Where each item can put ink, per layer: its block with room for the shade behind it (episode.css
 * .block::before, which reaches outside the block), a word's punch and light, and the card's shadows; and the credits. `live` is the domain
 * with room for its shadow, or null.
 */
function layerRects() {
  return ITEMS.map((it) => {
    const b = it.block.getBoundingClientRect(), type = parseFloat(getComputedStyle(it.line ?? it.close ?? it.marker ?? it.block).fontSize)
    // The shade's reach is read from its own style (its insets are negative: it stands outside the block).
    const reach = getComputedStyle(it.block, '::before'), out = (side) => -(parseFloat(reach[side]) || 0)
    const shade = { left: b.left - out('left'), right: b.right + out('right'), top: b.top - out('top'), bottom: b.bottom + out('bottom') }
    const rects = [[shade, 4], [b, 1.6 * type]]
    if (it.wm) rects.push([it.wm.svg.getBoundingClientRect(), 2 * it.wm.svg.getBoundingClientRect().height])
    if (it.credits) rects.push([it.credits.getBoundingClientRect(), 0.5 * type])
    return { base: boxOf(rects, 0), live: it.domain ? boxOf([[it.domain.getBoundingClientRect(), 1.5 * parseFloat(getComputedStyle(it.domain).fontSize)]], 0) : null }
  })
}
/** Pose the frame at `t` and show one layer of it: 'base', 'live', or everything (''). */
function poseLayer(t, layer) {
  if (document.body.dataset.layer !== layer) document.body.dataset.layer = layer
  return frameAt(t)
}
/** What a layer shows at the frame just posed, as text: equal text, equal picture. Empty when it shows nothing. */
function layerText(t, layer) {
  let text = ''
  for (const it of ITEMS) {
    if (!active(it, t)) continue
    if (layer === 'live') { if (it.domain && +it.domain.style.opacity > 0) text += it.domain.outerHTML; continue }
    const html = it.box.outerHTML
    text += it.domain ? html.replace(it.domain.outerHTML, '') : html
  }
  return text
}
/**
 * Pose `count` frames from frame `first` and say which are the same picture: a number for each,
 * 0 where the layer shows nothing, otherwise a count that goes up each time the picture changes.
 */
function scanLayer(first, count, fps, layer) {
  const out = []
  let last = null, id = 0
  for (let i = 0; i < count; i++) {
    const t = (first + i) / fps
    poseLayer(t, layer)
    const text = layerText(t, layer)
    if (!text) { out.push(0); last = null; continue }
    if (text !== last) { id++; last = text }
    out.push(id)
  }
  return out
}

window.buildEpisode = buildEpisode
window.frameAt = frameAt
window.layerRects = layerRects
window.poseLayer = poseLayer
window.scanLayer = scanLayer
