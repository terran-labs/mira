// Title systems for the weekly video (issue 535): A "Letter", B "Instrument", C "Signal".
// Everything on screen is a pure function of time: frameAt(t) poses every element for second t,
// so a frame renders the same however long it takes. No CSS animation, no wall clock.
// Motion is opacity, focus (blur), scale about the element's own centre, light and strokes
// drawing on. Nothing translates: the owner's rule is no slide animations.
'use strict'

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x))
const easeOut = (x) => 1 - Math.pow(1 - clamp(x), 3)
const easeIn = (x) => Math.pow(clamp(x), 3)
const ramp = (t, start, length) => clamp((t - start) / length)

let SPEC = null
const ITEMS = []

/** Seconds per beat, and the beat times, from the spec (beats list, or bpm and offset). */
function beatsOf(spec) {
  if (Array.isArray(spec.beats) && spec.beats.length) return spec.beats
  const len = 60 / (spec.bpm || 128), out = []
  for (let t = spec.beatOffset || 0; t < (spec.duration || 60) + len; t += len) out.push(+t.toFixed(4))
  return out
}
/** Seconds since the last beat at or before t, or Infinity before the first. */
function sinceBeat(beats, t) {
  let last = -Infinity
  for (const b of beats) { if (b <= t + 1e-6) last = b; else break }
  return t - last
}

function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e }
function words(container, text, cls = 'w') {
  const out = []
  String(text).split('\n').forEach((lineText, li) => {
    if (li > 0) container.append(document.createElement('br'))
    lineText.trim().split(' ').forEach((w, i, all) => {
      const s = el('span', cls, w)
      container.append(s)
      if (i < all.length - 1) container.append(document.createTextNode(' '))
      out.push(s)
    })
  })
  return out
}
/** Seconds between words: the system's own pace, slowed no further than lets every word land in `share` of the item. */
const stagger = (it, pace, share = 0.5) => Math.min(pace, ((it.item.out - it.item.in) * share) / Math.max(1, it.words.length))
function chars(container, text) {
  const out = []
  for (const ch of text) { const s = el('span', 'c', ch === ' ' ? '\u00a0' : ch); container.append(s); out.push(s) }
  return out
}
function wordmarkSvg(cls) {
  const wm = window.WORDMARK
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', `0 0 ${wm.width} ${wm.height}`)
  svg.setAttribute('class', cls)
  const p = document.createElementNS(ns, 'path')
  p.setAttribute('d', wm.path); p.setAttribute('fill-rule', 'evenodd')
  svg.append(p)
  return { svg, path: p }
}
/** A hairline that draws itself on from its left end: a 2 px bar scaled from 0 to its full width. */
function rule(cls) {
  const bar = el('div', cls)
  return { svg: bar, line: bar }
}
const drawOn = (bar, x) => { bar.style.transform = `scaleX(${clamp(x).toFixed(4)})` }

// --- building each item's elements, per system ------------------------------------------------

function build(spec) {
  SPEC = spec
  document.body.className = `sys-${spec.system.toLowerCase()} ${spec.height > spec.width ? 'portrait' : 'landscape'}`
  const stage = document.getElementById('stage')
  stage.textContent = ''
  ITEMS.length = 0
  for (const item of spec.items) {
    const box = el('div', `item ${item.kind}`)
    const it = { item, box }
    if (item.kind === 'opening') {
      const line = el('div', 'line'); it.words = words(line, item.text)
      const marker = el('div', 'marker'); it.marker = marker
      if (spec.system === 'B') { it.markerChars = chars(marker, item.marker); it.rule = rule('rule'); box.append(marker, it.rule.svg, line) }
      else { marker.textContent = item.marker; box.append(line, marker) }
      if (spec.system === 'C') { const wm = wordmarkSvg('wm'); it.wm = wm; box.prepend(wm.svg) }
      if (it.words.length > 8) box.classList.add('long')
    } else if (item.kind === 'label') {
      const line = el('div', 'line'); it.words = words(line, item.text)
      if (spec.system === 'B') { it.rule = rule('rule'); const idx = el('div', 'index', item.index || ''); it.index = idx; box.append(idx, it.rule.svg, line) }
      else box.append(line)
    } else if (item.kind === 'end') {
      const wm = wordmarkSvg('wm'); it.wm = wm
      const close = el('div', 'close'); it.words = words(close, item.close)
      // No name on screen: the owner chose that on 10 December 2026. The voice carries it.
      const small = el('div', 'small', item.small); it.small = small
      box.append(wm.svg, close, small)
    }
    stage.append(box)
    ITEMS.push(it)
  }
  // Each wordmark's outline length, for drawing it on.
  for (const it of ITEMS) if (it.wm) {
    const len = it.wm.path.getTotalLength()
    it.wm.len = len
    it.wm.path.style.strokeDasharray = String(len)
  }
}

// --- posing every element at time t ------------------------------------------------------------

function frameAt(t) {
  const beats = beatsOf(SPEC), beat = 60 / (SPEC.bpm || 128)
  const sb = sinceBeat(beats, t)
  for (const it of ITEMS) {
    const { item, box } = it
    const local = t - item.in, left = item.out - t
    const on = t >= item.in - 0.001 && t < item.out
    box.style.visibility = on ? 'visible' : 'hidden'
    if (!on) continue
    const sys = SPEC.system
    if (sys === 'A') poseLetter(it, local, left, beat, sb)
    else if (sys === 'B') poseInstrument(it, local, left, beat, sb)
    else poseSignal(it, local, left, beat, sb)
  }
}

// A, Letter: words come into focus one after another, half a beat apart, like a line being
// read; they leave by going soft. Quiet, warm, for the warmest copy set.
function poseLetter(it, local, left, beat, sb) {
  const out = easeIn(1 - clamp(left / 0.45))
  const focus = (w, start) => {
    const x = easeOut(ramp(local, start, 0.55))
    w.style.opacity = String(x * (1 - out))
    w.style.filter = `blur(${((1 - x) * 0.6 + out * 0.5).toFixed(3)}em)`
    w.style.transform = `scale(${(1.035 - 0.035 * x).toFixed(4)})`
  }
  const step = stagger(it, beat / 2)
  if (it.item.kind === 'opening' || it.item.kind === 'label') {
    it.words.forEach((w, i) => focus(w, 0.1 + i * step))
    if (it.marker) {
      const x = easeOut(ramp(local, 0.1 + it.words.length * step + 0.2, 0.8))
      it.marker.style.opacity = String(0.82 * x * (1 - out))
    }
    it.box.style.setProperty('--scrim', String(0.55 * easeOut(ramp(local, 0, 0.6)) * (1 - out)))
  } else {
    const wmX = ramp(local, 0.05, 1.1)
    it.wm.path.style.strokeDashoffset = String(it.wm.len * (1 - easeOut(wmX)))
    it.wm.path.style.fillOpacity = String(easeOut(ramp(local, 0.9, 0.6)))
    it.words.forEach((w, i) => focus(w, 0.5 + i * step * 0.5))
    const smallAt = 0.5 + it.words.length * step * 0.5 + 0.35
    it.small.style.opacity = String(0.85 * easeOut(ramp(local, smallAt, 0.6)))
    it.box.style.setProperty('--scrim', String(0.6 * easeOut(ramp(local, 0, 0.8))))
  }
}

// B, Instrument: the game's own interface voice. A condensed kicker types on letter by letter,
// a hairline draws, the line lights up word by word; on every beat the kicker's light breathes.
function poseInstrument(it, local, left, beat, sb) {
  const out = clamp(1 - left / 0.25)
  const fadeOut = 1 - easeIn(out)
  const pulse = 1 + 0.35 * Math.exp(-sb * 6)
  if (it.item.kind === 'opening' || it.item.kind === 'label') {
    if (it.markerChars) it.markerChars.forEach((c, i) => { c.style.opacity = String((local > 0.05 + i * 0.022 ? 1 : 0) * fadeOut * 0.85) })
    if (it.index) it.index.style.opacity = String(easeOut(ramp(local, 0.05, 0.25)) * fadeOut)
    drawOn(it.rule.line, easeOut(ramp(local, 0.15, 0.45)))
    it.rule.svg.style.opacity = String(fadeOut)
    const stepB = stagger(it, beat / 3, 0.4)
    it.words.forEach((w, i) => {
      const x = easeOut(ramp(local, 0.35 + i * stepB, 0.18))
      w.style.opacity = String(x * fadeOut)
      w.style.filter = `brightness(${(1 + 0.9 * (1 - x)) * (i === 0 ? pulse : 1)})`
    })
    it.box.style.setProperty('--scrim', String(0.5 * easeOut(ramp(local, 0, 0.3)) * fadeOut))
    it.box.style.setProperty('--glow', String(pulse - 1))
  } else {
    it.wm.path.style.strokeDashoffset = String(it.wm.len * (1 - easeOut(ramp(local, 0, 0.7))))
    it.wm.path.style.fillOpacity = String(easeOut(ramp(local, 0.55, 0.3)))
    it.words.forEach((w, i) => { w.style.opacity = String(easeOut(ramp(local, 0.6 + i * beat / 4, 0.18))) })
    const smallAt = 0.6 + it.words.length * beat / 4 + 0.2
    it.small.style.opacity = String(0.85 * easeOut(ramp(local, smallAt, 0.3)))
    it.box.style.setProperty('--scrim', String(0.6 * easeOut(ramp(local, 0, 0.4))))
    it.box.style.setProperty('--glow', String(pulse - 1))
  }
}

// C, Signal: built for fast electronic music. Each word cuts in on a beat with a punch (a
// short scale settle and a flash of light that decays before the next beat), the line holds,
// and it cuts out on the bar. The wordmark draws itself in half a beat and lands on the downbeat.
function poseSignal(it, local, left, beat, sb) {
  const gone = left < 1 / 30
  const punch = (w, at) => {
    const since = local - at
    const vis = since >= 0 && !gone
    w.style.opacity = vis ? '1' : '0'
    const k = vis ? Math.exp(-since * 14) : 0
    w.style.transform = `scale(${(1 + 0.12 * k).toFixed(4)})`
    w.style.setProperty('--flash', k.toFixed(3))
  }
  if (it.item.kind === 'opening' || it.item.kind === 'label') {
    // On the beat grid: a word a half beat, or a quarter beat when that is what fits.
    const stepC = stagger(it, beat / 2, 0.55) >= beat / 2 - 1e-6 ? beat / 2 : beat / 4
    it.words.forEach((w, i) => punch(w, i * stepC))
    if (it.marker) it.marker.style.opacity = local > it.words.length * stepC + beat && !gone ? '0.85' : '0'
    if (it.wm) {
      it.wm.path.style.strokeDashoffset = String(it.wm.len * (1 - easeOut(ramp(local, 0, beat / 2))))
      it.wm.path.style.fillOpacity = local > beat / 2 && !gone ? '1' : '0'
    }
    it.box.style.setProperty('--scrim', gone ? '0' : '0.5')
  } else {
    it.wm.path.style.strokeDashoffset = String(it.wm.len * (1 - easeOut(ramp(local, 0, beat / 2))))
    const landed = local > beat / 2
    it.wm.path.style.fillOpacity = landed ? '1' : '0'
    it.wm.svg.style.transform = `scale(${(1 + (landed ? 0.06 * Math.exp(-(local - beat / 2) * 12) : 0)).toFixed(4)})`
    const stepE = stagger(it, beat / 2, 0.4) >= beat / 2 - 1e-6 ? beat / 2 : beat / 4
    it.words.forEach((w, i) => punch(w, beat + i * stepE))
    const smallAt = beat + it.words.length * stepE + beat / 2
    it.small.style.opacity = local > smallAt && !gone ? '0.85' : '0'
    it.box.style.setProperty('--scrim', '0.6')
  }
}

window.build = build
window.frameAt = frameAt
