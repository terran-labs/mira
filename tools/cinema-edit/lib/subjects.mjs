// Subjects: the boxes a capture writes beside a take (<name>-boxes.json, cinema/tools-lens #619), and
// what the edit does with them:
//   - an automatic portrait crop that holds the main subject, eased and damped, never faster than a
//     set pan speed (autoTrack, trackExpr);
//   - the frame window every shape shows at any moment of a cut (windowAt), so subject boxes can be
//     put in the cut's own frame (subjectsInFrame);
//   - caption bands that stay clear of every subject for a caption's whole span (chooseBand), and a
//     check of captions against subjects (bin/subjects.mjs check).
// Boxes file: { width, height, fps, crops, levels, frames: [{ frame, t, subjects: [{ id, kind, pixels,
// box: { master, 16x9, 4x5, 9x16 } }] }] }, each box [x, y, w, h] in that crop's own pixels or null.
// Everything here works in shares of a frame (0 to 1), so a draft and its master read the same.

import { existsSync, readFileSync } from 'node:fs'

/** The boxes file for a clip, or null: <stem>-boxes.json, also without a -beauty, -draft or -master suffix. */
export function boxesPathFor(clipPath) {
  if (!clipPath) return null
  const stem = clipPath.replace(/\.[^./]+$/, '')
  const bare = stem.replace(/-(beauty|draft|master)$/, '')
  return [`${stem}-boxes.json`, `${bare}-boxes.json`].find((p) => existsSync(p)) ?? null
}

/** Read a boxes file (or take its parsed object). Frames sorted by time. Null when it has no frames. */
export function loadBoxes(src) {
  const j = typeof src === 'string' ? JSON.parse(readFileSync(src, 'utf8')) : src
  if (!j || !Array.isArray(j.frames) || !j.frames.length || !(j.width > 0) || !(j.height > 0)) return null
  const frames = j.frames.map((f) => ({ t: f.t ?? f.frame / (j.fps ?? 30), subjects: f.subjects ?? [] })).sort((a, b) => a.t - b.t)
  return { path: typeof src === 'string' ? src : null, width: j.width, height: j.height, fps: j.fps ?? 30, frames }
}

/**
 * The main subject: the one on screen in the most frames (a stable identity, not per frame), the most
 * pixels breaking a tie. A vehicle that fills the frame for a moment as it passes the camera does not
 * outweigh the one the take follows.
 */
export function mainSubject(boxes) {
  const seen = new Map()
  for (const f of boxes.frames) for (const s of f.subjects) if (s.box?.master) {
    const r = seen.get(s.id) ?? { frames: 0, pixels: 0 }
    r.frames++; r.pixels += s.pixels ?? s.box.master[2] * s.box.master[3]; seen.set(s.id, r)
  }
  let best = null
  for (const [id, r] of seen) if (!best || r.frames > best.frames || (r.frames === best.frames && r.pixels > best.pixels)) best = { id, ...r }
  return best?.id ?? null
}

/** The frame nearest to source time t. */
export function frameAt(boxes, t) {
  const fr = boxes.frames
  let lo = 0, hi = fr.length - 1
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (fr[m].t <= t) lo = m; else hi = m }
  return Math.abs(fr[hi].t - t) < Math.abs(fr[lo].t - t) ? fr[hi] : fr[lo]
}

/** Every subject's master box at source time t, as shares of the master frame: [{ id, kind, x, y, w, h }]. */
export function subjectsAt(boxes, t) {
  const f = frameAt(boxes, t)
  // A time beyond the boxes' frames by more than two frames has no subjects (the take may run longer).
  if (Math.abs(f.t - t) > 2 / boxes.fps) return []
  return f.subjects.filter((s) => s.box?.master).map((s) => {
    const [x, y, w, h] = s.box.master
    return { id: s.id, kind: s.kind, x: x / boxes.width, y: y / boxes.height, w: w / boxes.width, h: h / boxes.height }
  })
}

const gaussian = (values, sigmaSamples) => {
  if (sigmaSamples < 0.5) return values.slice()
  const r = Math.ceil(sigmaSamples * 3), k = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigmaSamples ** 2)))
  return values.map((_, i) => {
    let s = 0, w = 0
    for (let j = -r; j <= r; j++) { const v = values[Math.min(values.length - 1, Math.max(0, i + j))]; s += v * k[j + r]; w += k[j + r] }
    return s / w
  })
}

/** Douglas-Peucker on [t, v] points: drop keys a straight line between neighbours already gives within tol. */
function simplify(pts, tol) {
  if (pts.length <= 2) return pts
  const [a, b] = [pts[0], pts[pts.length - 1]]
  let far = -1, dmax = 0
  for (let i = 1; i < pts.length - 1; i++) {
    const v = a[1] + (b[1] - a[1]) * (pts[i][0] - a[0]) / (b[0] - a[0])
    const d = Math.abs(pts[i][1] - v)
    if (d > dmax) { dmax = d; far = i }
  }
  if (dmax <= tol) return [a, b]
  return [...simplify(pts.slice(0, far + 1), tol).slice(0, -1), ...simplify(pts.slice(far), tol)]
}

export const TRACK_DEFAULTS = {
  margin: 0.03,     // room kept between the subject and the crop's edge, as a share of the source width
  deadzone: 0.12,   // the eased target may drift this share of the crop's width before the crop follows
  lead: 0.35,       // seconds of the subject's motion the crop looks ahead by (room in front of a passing subject)
  sigma: 0.5,       // seconds: the easing of the target (a zero-phase Gaussian: no lag)
  maxSpeed: 0.2,    // the fastest pan, in shares of the source width per second of the cut
  step: 1 / 30,     // seconds between evaluated frames
  keyStep: 0.2,     // seconds between keys before simplifying
  tolerance: 0.0015, // largest error (share of source width) a dropped key may cost
}

/**
 * An automatic crop centre over one segment of a cut, for an output narrower than the source (9:16, 4:5).
 * src { width, height }: the clip; out { width, height }: the cut's frame; seg { srcStart, speed, length }:
 * where in the clip the segment starts (seconds), its speed and its length in cut seconds; zoom: the
 * punch-in scale (1 for none). Returns { keys: [[t, cx]], cw, held, subject } with t in cut seconds from
 * the segment's start, cx a share of the source width, cw the crop's width as a share, held the share of
 * frames (where the subject fits the crop) it stays wholly inside, and wide the frames it is wider than the crop. Null without boxes or a subject.
 */
export function autoTrack(boxes, src, out, seg, zoom = 1, opts = {}) {
  const o = { ...TRACK_DEFAULTS, ...opts }
  if (!boxes) return null
  const id = mainSubject(boxes)
  if (id == null) return null
  const z = zoom > 1 ? zoom : 1
  const cw = Math.min(1, (src.height / z) * (out.width / out.height) / src.width)
  const n = Math.max(1, Math.round(seg.length / o.step))
  const ts = Array.from({ length: n + 1 }, (_, k) => Math.min(seg.length, k * o.step))
  const boxOf = (t) => subjectsAt(boxes, seg.srcStart + t * seg.speed).find((s) => s.id === id) ?? null
  const seen = ts.map(boxOf)
  if (!seen.some(Boolean)) return null
  // Hold the last box through frames that lose the subject (and the first seen before it appears).
  const first = seen.findIndex(Boolean)
  const filled = seen.map((b, k) => b ?? null)
  for (let k = 0; k < first; k++) filled[k] = seen[first]
  for (let k = first + 1; k < filled.length; k++) if (!filled[k]) filled[k] = filled[k - 1]
  const centre = filled.map((b) => b.x + b.w / 2)
  // Velocity over a quarter second each side (shares per cut second), for the lead.
  const span = Math.max(1, Math.round(0.25 / o.step))
  const vel = centre.map((_, k) => (centre[Math.min(centre.length - 1, k + span)] - centre[Math.max(0, k - span)]) / (o.step * (Math.min(centre.length - 1, k + span) - Math.max(0, k - span)) || 1))
  const lo = cw / 2, hi = 1 - cw / 2
  const clampC = (c) => Math.min(hi, Math.max(lo, c))
  // Where the crop wants to be: the subject's centre plus a lead along its motion (room in front of a
  // passing subject), eased with a zero-phase Gaussian, which smooths jitter without trailing behind.
  const want = gaussian(centre.map((c, k) => c + Math.max(-cw / 4, Math.min(cw / 4, o.lead * vel[k]))), o.sigma / o.step)
  // The lazy path: the crop holds still while that point drifts within a small dead zone; the subject's
  // box always stays inside the crop with margin (containment wins over the dead zone).
  let cam = clampC(want[0])
  const lazy = filled.map((b, k) => {
    let a = want[k] - o.deadzone * cw / 2, z2 = want[k] + o.deadzone * cw / 2
    const fits = b.w + 2 * o.margin <= cw
    const ca = fits ? b.x + b.w + o.margin - cw / 2 : centre[k], cb = fits ? b.x - o.margin + cw / 2 : centre[k]
    a = Math.max(a, ca); z2 = Math.min(z2, cb)
    if (a > z2) { a = ca; z2 = cb }
    cam = clampC(Math.min(z2, Math.max(a, cam)))
    return cam
  })
  // Ease, limit the pan speed both ways (so it eases into and out of a move), ease the corners again.
  let path = gaussian(lazy, 0.25 / o.step)
  const dv = o.maxSpeed * o.step
  for (let k = 1; k < path.length; k++) path[k] = Math.min(path[k - 1] + dv, Math.max(path[k - 1] - dv, path[k]))
  for (let k = path.length - 2; k >= 0; k--) path[k] = Math.min(path[k + 1] + dv, Math.max(path[k + 1] - dv, path[k]))
  path = gaussian(path, 0.12 / o.step).map(clampC)
  // held: of the frames where the subject is seen and narrow enough for the crop, the share it stays wholly inside.
  const fitting = seen.map((b) => b && b.w <= cw)
  const held = seen.reduce((n, b, k) => n + (fitting[k] && b.x >= path[k] - cw / 2 - 1e-6 && b.x + b.w <= path[k] + cw / 2 + 1e-6 ? 1 : 0), 0) / Math.max(1, fitting.filter(Boolean).length)
  const wide = seen.filter(Boolean).length - fitting.filter(Boolean).length
  const every = Math.max(1, Math.round(o.keyStep / o.step))
  const pts = ts.map((t, k) => [t, path[k]]).filter((_, k) => k % every === 0 || k === ts.length - 1)
  const keys = simplify(pts, o.tolerance).map(([t, c]) => [+t.toFixed(4), +c.toFixed(5)])
  return { keys, cw, held, wide, subject: id }
}

/** A crop track ({ keys: [[t, cx]] }), as opposed to a centre or [from, to] (an array has a keys method, so test the field). */
export const isTrack = (crop) => !!crop && !Array.isArray(crop) && Array.isArray(crop.keys)

/** The crop centre at time t (cut seconds from the segment's start) for a crop [from, to] over L, or a track. */
export function centreAt(crop, t, L) {
  if (isTrack(crop)) {
    const k = crop.keys
    if (t <= k[0][0]) return k[0][1]
    for (let i = 1; i < k.length; i++) if (t <= k[i][0]) return k[i - 1][1] + (k[i][1] - k[i - 1][1]) * (t - k[i - 1][0]) / (k[i][0] - k[i - 1][0])
    return k[k.length - 1][1]
  }
  const [a, b] = Array.isArray(crop) ? crop : [crop ?? 0.5, crop ?? 0.5]
  return a === b ? a : a + (b - a) * Math.min(Math.max(t / L, 0), 1)
}

/** An ffmpeg expression in t for a track's crop centre: piecewise linear between its keys, held at the ends. */
export function trackExpr(keys) {
  if (keys.length === 1) return `${keys[0][1]}`
  let e = `${keys[keys.length - 1][1]}`
  for (let i = keys.length - 2; i >= 0; i--) {
    const [t0, c0] = keys[i], [t1, c1] = keys[i + 1]
    e = `if(lt(t,${t1}),${c0}+(${+(c1 - c0).toFixed(5)})*(t-${t0})/${+(t1 - t0).toFixed(4)},${e})`
  }
  return `if(lt(t,${keys[0][0]}),${keys[0][1]},${e})`
}

/**
 * The window of the source a cut shows at time t of a segment, as shares of the source frame
 * [x, y, w, h]: the same geometry as render.mjs reframe(). shot: { crop ([from, to] or { keys }), zoom,
 * wideRect }; src, out: { width, height }; L the segment's length.
 */
export function windowAt(shot, src, out, t, L) {
  const W = out.width, H = out.height, srcPortrait = src.height > src.width, outPortrait = H > W
  const zoom = shot.zoom
  const r = shot.wideRect
  if (!outPortrait && !srcPortrait && r && W / H > 1.5 && Math.abs(src.width / src.height - W / H) > 0.01) {
    if (!(zoom?.scale > 1)) return [r.x, r.y, r.w, r.h]
    const w = r.w / zoom.scale, h = r.h / zoom.scale, cx = centreAt(shot.crop, t, L)
    return [Math.min(1 - w, Math.max(0, cx - w / 2)), Math.min(1 - h, Math.max(0, (zoom.y ?? 0.5) - h / 2)), w, h]
  }
  if (srcPortrait === outPortrait || (!outPortrait && Math.abs(src.width / src.height - W / H) < 0.01)) {
    // Scaled to cover, then a centred (or zoomed) window of the cut's shape.
    const sa = src.width / src.height, oa = W / H
    let w = sa > oa ? oa / sa : 1, h = sa > oa ? 1 : sa / oa
    const z = zoom?.scale > 1 ? zoom.scale : 1
    w /= z; h /= z
    const fx = z > 1 ? (zoom.x ?? 0.5) : 0.5, fy = z > 1 ? (zoom.y ?? 0.5) : 0.5
    return [(1 - w) * fx, (1 - h) * fy, w, h]
  }
  if (outPortrait) {
    const z = zoom?.scale > 1 ? zoom.scale : 1, h = 1 / z
    const w = Math.min(1, (src.height * h) * (W / H) / src.width)
    const cx = centreAt(shot.crop, t, L)
    return [Math.min(1 - w, Math.max(0, cx - w / 2)), (1 - h) * (zoom?.y ?? 0.5), w, h]
  }
  return [0, 0, 1, 1]
}

/** Subjects at cut time t of a segment, in the cut's frame (shares), clipped to it; those outside are left out. */
export function subjectsInFrame(boxes, shot, src, out, seg, t) {
  const [wx, wy, ww, wh] = windowAt(shot, src, out, t, seg.length)
  const res = []
  for (const s of subjectsAt(boxes, seg.srcStart + t * seg.speed)) {
    const x0 = (s.x - wx) / ww, y0 = (s.y - wy) / wh, x1 = (s.x + s.w - wx) / ww, y1 = (s.y + s.h - wy) / wh
    const cx0 = Math.max(0, x0), cy0 = Math.max(0, y0), cx1 = Math.min(1, x1), cy1 = Math.min(1, y1)
    if (cx1 > cx0 && cy1 > cy0) res.push({ id: s.id, kind: s.kind, x: cx0, y: cy0, w: cx1 - cx0, h: cy1 - cy0 })
  }
  return res
}

// --- caption bands ---------------------------------------------------------------------------

/**
 * The title renderer's safe areas (tools/cinema-titles README: 6% at 16:9; at 9:16 clear of the top
 * 210 px, the bottom fifth and the right 120 px of 1080x1920) and a measured model of a sung line's
 * block: width per character at its base size, row height, widest row and largest boost. Measured from
 * the week 50 review cuts (11 December 2026); bin/subjects.mjs check measures the real block instead.
 */
export const SHAPES = {
  '16x9': { safe: { l: 0.06, r: 0.94, t: 0.06, b: 0.94 }, charW: 0.0186, rowH: 0.075, maxRow: 0.62, boost: 1.2, splitOver: Infinity },
  '4x5': { safe: { l: 0.06, r: 0.94, t: 0.06, b: 0.94 }, charW: 0.03, rowH: 0.06, maxRow: 0.8, boost: 1.4, splitOver: 7 },
  '9x16': { safe: { l: 0.06, r: 1 - 120 / 1080, t: 210 / 1920, b: 0.8 }, charW: 0.038, rowH: 0.055, maxRow: 0.84, boost: 1.6, splitOver: 7 },
}
export const shapeOf = (out) => { const a = out.width / out.height; return a > 1.2 ? '16x9' : a > 0.7 ? '4x5' : '9x16' }

/** Estimated size of a sung line's block (shares of the frame): { w, h }. A 9:16 line over 7 words shows in halves. */
export function blockSize(text, shape) {
  const m = SHAPES[shape]
  const words = text.replace(/\*/g, '').replace(/\s*(\.{2,}|…)/g, ' ').trim().split(/\s+/)
  let shown = words
  if (words.length > m.splitOver) { const half = Math.ceil(words.length / 2); shown = words.slice(0, half).join(' ').length >= words.slice(half).join(' ').length ? words.slice(0, half) : words.slice(half) }
  const n = shown.join(' ').length
  const rows = n * m.charW <= m.maxRow ? 1 : 2
  const size = rows === 1 ? Math.min(m.boost, m.maxRow / (n * m.charW)) : Math.max(0.75, Math.min(1, (2 * m.maxRow) / (n * m.charW)))
  return { w: Math.min(m.maxRow, (n * m.charW * size) / rows) * 1.04, h: rows * m.rowH * size }
}

// Captions are centred, always (the owner, 11 December 2026: "They looked better centered"): the only
// places are centred bottom and centred top. A line clear in neither is a framing fault for the camera.
export const BANDS = ['bottom', 'top']

/** Where a block of size { w, h } stands at an anchor inside a shape's safe area: [x, y, w, h]. */
export function bandRect(anchor, size, shape) {
  const s = SHAPES[shape].safe
  const x = anchor.endsWith('left') ? s.l : anchor.endsWith('right') ? s.r - size.w : (s.l + s.r) / 2 - size.w / 2
  const y = anchor.startsWith('top') ? s.t : s.b - size.h
  return [x, y, size.w, size.h]
}

const overlapArea = (a, b) => Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]))

/**
 * The first band in `prefer` (default BANDS) whose block stays clear of every subject, grown by `margin`,
 * in every frame of the span. frames: [[{ x, y, w, h }]] in the cut's frame. Returns { anchor, rect,
 * clear, cover } with cover the worst share of the block a subject covers; when no band is clear, the
 * one covering least, with clear false (a framing fault).
 */
export function chooseBand(frames, size, shape, { prefer = BANDS, margin = 0.02 } = {}) {
  let best = null
  for (const anchor of prefer) {
    const rect = bandRect(anchor, size, shape)
    let cover = 0
    for (const subs of frames) for (const s of subs) cover = Math.max(cover, overlapArea(rect, [s.x - margin, s.y - margin, s.w + 2 * margin, s.h + 2 * margin]) / (rect[2] * rect[3]))
    if (cover === 0) return { anchor, rect, clear: true, cover: 0 }
    if (!best || cover < best.cover) best = { anchor, rect, clear: false, cover }
  }
  return best
}

/** The union of subject boxes over a span, [x, y, w, h], or null. */
export function unionOf(frames) {
  let x0 = 1, y0 = 1, x1 = 0, y1 = 0, any = false
  for (const subs of frames) for (const s of subs) { any = true; x0 = Math.min(x0, s.x); y0 = Math.min(y0, s.y); x1 = Math.max(x1, s.x + s.w); y1 = Math.max(y1, s.y + s.h) }
  return any ? [x0, y0, x1 - x0, y1 - y0] : null
}

export const overlapsRect = (a, b) => overlapArea(a, b) > 0

// --- sung lines ------------------------------------------------------------------------------

const norm = (w) => w.toLowerCase().replace(/[^a-z0-9']/g, '').replace(/'/g, '')

/**
 * Each sung line's span in song seconds from the lyrics file ("[name] A to B s" headers) and word
 * timings ([{ word, start, end }] in seconds): in at its first matched word, out at the next line's in
 * (a caption holds until the next one), the section's last line at its last word plus 0.6 s.
 */
export function lineSpans(sections, timings) {
  const out = []
  let cursor = 0
  for (const sec of sections) {
    const firstHere = timings.findIndex((w) => w.start >= sec.start - 0.5)
    if (firstHere > cursor) cursor = firstHere
    sec.lines.forEach((text, li) => {
      const words = text.replace(/\s*(\.{2,}|…)/g, ' ').split(/\s+/).map(norm).filter(Boolean)
      let first = null, last = null
      for (const w of words) {
        for (let j = cursor; j < Math.min(timings.length, cursor + 6); j++) {
          if (norm(timings[j].word) === w) { first ??= timings[j].start; last = timings[j].end; cursor = j + 1; break }
        }
      }
      const slot = (sec.end - sec.start) / Math.max(1, sec.lines.length)
      out.push({ section: sec.name, li, text, in: first ?? sec.start + li * slot, lastWord: last ?? sec.start + (li + 1) * slot })
    })
  }
  out.forEach((l, i) => { const next = out[i + 1]; l.out = next ? Math.min(next.in, Math.max(l.lastWord + 0.6, l.in + 0.4)) : l.lastWord + 0.6 })
  return out
}

/** The lyrics file's sections (same reading as the title renderer's parseLyrics). */
export function parseLyricsFile(text) {
  const sections = []
  let cur = null
  for (const line of String(text).split('\n')) {
    const head = /^\[([^\]]+)\]\s+([\d.]+)\s+to\s+([\d.]+)\s*s/.exec(line)
    if (head) { cur = { name: head[1], start: +head[2], end: +head[3], lines: [], open: true }; sections.push(cur); continue }
    if (!cur || !cur.open) continue
    if (!line.trim() || /^\s*facts:/.test(line) || /^\s/.test(line)) { if (cur.lines.length) cur.open = false; continue }
    cur.lines.push(line.trim())
  }
  return sections.map(({ open, ...s }) => s)
}

/**
 * The lyrics again with one section per line ("<section>~<n>"), so each line can be placed on its own.
 * The renderer stresses the last word of a section's second line; a split line keeps that stress by
 * marking the word (*word*) unless the line marks one itself.
 */
export function splitLyricsText(sections, spans) {
  const parts = []
  for (const sec of sections) sec.lines.forEach((text, li) => {
    const span = spans.find((s) => s.section === sec.name && s.li === li)
    let t = text
    if (li % 2 === 1 && !/\*[^*]+\*/.test(t)) t = t.replace(/(\S+?)([.,!?;:]*)$/, (m, w, p) => `*${w}*${p}`)
    // Each line's section starts just before its first word (the first line keeps the section's start,
    // where the renderer begins its search) and ends just before the next line's.
    const lineStart = li === 0 ? sec.start : Math.max(sec.start, (span?.in ?? sec.start) - 0.05)
    const end = li === sec.lines.length - 1 ? sec.end : Math.max(lineStart + 0.1, (spans.find((s) => s.section === sec.name && s.li === li + 1)?.in ?? sec.end) - 0.05)
    parts.push(`[${sec.name}~${li + 1}] ${lineStart.toFixed(2)} to ${end.toFixed(2)} s\n${t}\n`)
  })
  return parts.join('\n')
}

// --- the crop a segment renders with ----------------------------------------------------------

const boxesCache = new Map()
/** Boxes for a path, read once per run. */
export function boxesFor(path) {
  if (!path) return null
  if (!boxesCache.has(path)) { let b = null; try { b = loadBoxes(path) } catch { b = null } boxesCache.set(path, b) }
  return boxesCache.get(path)
}

/**
 * The crop a segment renders with: the shot's own (a centre or [from, to]) unless it asks for the
 * automatic crop (cropAuto, no crop in the edit) and its clip has boxes, in an output narrower than
 * the clip; then { keys, track } from autoTrack. render.mjs and bin/subjects.mjs both call this, so the
 * check sees the crop the cut has. seg: { srcStart, speed, renderLength }.
 */
export function cropFor(shot, clip, out, seg) {
  if (!shot.cropAuto || !shot.boxesPath || !clip) return shot.crop
  if (!(out.width / out.height < clip.width / clip.height - 0.01) || out.width >= out.height * 1.2) return shot.crop
  const track = autoTrack(boxesFor(shot.boxesPath), clip, out, { srcStart: seg.srcStart, speed: seg.speed, length: seg.renderLength ?? seg.length }, shot.zoom?.scale ?? 1)
  return track ? { keys: track.keys, track } : shot.crop
}
