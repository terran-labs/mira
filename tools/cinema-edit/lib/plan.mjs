// Turns an edit description, a cut and the music analysis into a frame-exact timeline.
//
// Rules, in order:
// 1. The music window: the long cut starts on the first downbeat at or after `musicIn` and ends on
//    the downbeat nearest its target length. The teaser is exactly its length and is placed so the
//    track's biggest hit lands `hitAt` seconds in.
// 2. The title lands on the biggest hit: for the long cut, the strongest hit in the first 40% of the
//    window after a cold open; for the teaser, the hit the window was placed around. A cut is forced
//    onto that hit.
// 3. Shot lengths follow the music: each shot wants (time left / shots left), stretched in quiet
//    passages and shortened as the energy builds, then snaps to the nearest downbeat it can reach
//    (to a beat when no downbeat fits the shot's footage).
// 4. Transitions sit centred on their cut: a dissolve or a dip borrows half its length from each side.
// 5. The last `endCard` seconds are a black card with the wordmark and the play link.
import { resolveMedia } from './paths.mjs'
import { boxesPathFor } from './subjects.mjs'
import { existsSync, readFileSync } from 'node:fs'

export const FORMATS = {
  long: { width: 3840, height: 2160, fps: 60, aspect: '16:9' },
  teaser: { width: 2160, height: 3840, fps: 60, aspect: '9:16' },
  // The whole long cut again at 9:16 (native vertical clips where a shot has one, else a crop of the
  // master at the shot's crop centre), and an untitled 4:3 archive of the cut from 4:3 masters.
  vertical: { width: 2160, height: 3840, fps: 60, aspect: '9:16' },
  archive43: { width: 3840, height: 2880, fps: 60, aspect: '4:3' },
}

/**
 * A crop rectangle a clip's manifest records for one shape (e.g. its master.crops), as shares of the
 * frame { x, y, w, h }: an [x, y, w, h] array, or an object with x, y and w, h (or width, height), under a key matching `keyRe`,
 * in pixels (with the frame size beside them or at the top) or already as shares. Null when absent.
 */
export function manifestRect(clipPath, keyRe) {
  const f = clipPath.replace(/\.[^.]+$/, '.json')
  if (!existsSync(f)) return null
  let j
  try { j = JSON.parse(readFileSync(f, 'utf8')) } catch { return null }
  const fw = j.width ?? j.output?.width ?? j.frame?.width ?? j.master?.width, fh = j.height ?? j.output?.height ?? j.frame?.height ?? j.master?.height
  const seen = new Set()
  const walk = (o, hit, W, H) => {
    if (!o || typeof o !== 'object' || seen.has(o)) return null
    seen.add(o)
    W = o.width && !('x' in o) ? o.width : W; H = o.height && !('y' in o) ? o.height : H
    // The capture tool's form: "9x16": [x, y, w, h] in pixels of master.width x master.height.
    if (hit && Array.isArray(o) && o.length === 4 && o.every(n => typeof n === 'number')) {
      const [x, y, w, h] = o
      if (w <= 1 && h <= 1) return { x, y, w, h }
      return W && H ? { x: x / W, y: y / H, w: w / W, h: h / H } : null
    }
    if (hit && typeof o.x === 'number' && typeof o.y === 'number') {
      const w = o.w ?? o.width, h = o.h ?? o.height
      if (typeof w === 'number' && typeof h === 'number') {
        if (w <= 1 && h <= 1) return { x: o.x, y: o.y, w, h }
        if (W && H) return { x: o.x / W, y: o.y / H, w: w / W, h: h / H }
      }
    }
    for (const [k, v] of Object.entries(o)) { const r = walk(v, keyRe.test(k), W, H); if (r) return r }
    return null
  }
  const r = walk(j, false, fw, fh)
  return r && r.w > 0 && r.h > 0 && r.x >= 0 && r.y >= 0 && r.x + r.w <= 1.0001 && r.y + r.h <= 1.0001 ? r : null
}

/**
 * The 9:16 crop centre a clip's manifest records (the capture tool writes <clip>.json beside it).
 * Accepts any object under a key naming 9:16 ("9x16", "9:16", "vertical") with x and w (and the frame
 * width when they are pixels), or a centre cx. Returns a share of the frame width, or null.
 */
export function manifestCropCentre(clipPath) {
  const rect = manifestRect(clipPath, /9\s*[x:]\s*16|vertical/i)
  if (rect) return rect.x + rect.w / 2
  const f = clipPath.replace(/\.[^.]+$/, '.json')
  if (!existsSync(f)) return null
  let j
  try { j = JSON.parse(readFileSync(f, 'utf8')) } catch { return null }
  const width = j.width ?? j.output?.width ?? j.frame?.width
  const seen = new Set()
  const walk = (o, keyHit) => {
    if (!o || typeof o !== 'object' || seen.has(o)) return null
    seen.add(o)
    if (keyHit) {
      if (typeof o.cx === 'number') return o.cx > 1 && width ? o.cx / width : o.cx
      if (typeof o.x === 'number' && typeof o.w === 'number') { const c = o.x + o.w / 2; return c > 1 ? (width ? c / width : null) : c }
      if (typeof o.x === 'number' && typeof o.width === 'number') { const c = o.x + o.width / 2; return c > 1 ? (width ? c / width : null) : c }
    }
    for (const [k, v] of Object.entries(o)) { const r = walk(v, /9\s*[x:]\s*16|vertical/i.test(k)); if (r != null) return r }
    return null
  }
  const c = walk(j, false)
  return c != null && c >= 0 && c <= 1 ? c : null
}

const DEFAULTS = {
  long: { duration: 150, endCard: 5, coldOpen: 6, titleSeconds: 4.5, fadeIn: 0.6, minShot: 1.2, chapters: true, lowerThirds: true },
  teaser: { duration: 15, endCard: 2.5, hitAt: 5.5, titleSeconds: 2.6, fadeIn: 0, minShot: 0.7, chapters: false, lowerThirds: false },
}
// The full-length vertical and the 4:3 archive are the long cut in other shapes.
DEFAULTS.vertical = DEFAULTS.long
DEFAULTS.archive43 = DEFAULTS.long

/** A timeline entry's crop over its shot's: auto (the shot's crop as fallback, boxes on), a manual centre or [from, to], or nothing. */
function cropOverride(crop, base) {
  if (crop == null) return {}
  if (crop === 'auto') return { cropAuto: true, boxesPath: boxesPathFor(base.clipPath) }
  return { crop: Array.isArray(crop) ? crop : [crop, crop], cropAuto: false, boxesPath: null }
}

export const TRANSITIONS = ['cut', 'dissolve', 'dip']
export const CARDS = ['black', 'opening', 'chapter', 'end']

/** Validate and normalise an edit description. Throws with every problem listed. */
export function normaliseEdit(edit, weekRoot) {
  const errors = []
  if (!edit || typeof edit !== 'object') throw new Error('Edit description is empty')
  const shots = new Map()
  for (const [n, s] of (edit.shots ?? []).entries()) {
    const where = `shots[${n}]${s?.id ? ` (${s.id})` : ''}`
    if (!s?.id) errors.push(`${where}: needs an id`)
    if (!s?.clip) errors.push(`${where}: needs a clip`)
    if (shots.has(s.id)) errors.push(`${where}: duplicate id`)
    const shot = { speed: 1, transition: 'cut', ...s }
    // No crop, or crop: auto, lets a clip with subject boxes (<clip>-boxes.json) be cropped automatically
    // in narrow shapes (lib/subjects.mjs autoTrack); a crop the edit gives always wins.
    const auto = s?.crop == null || s?.crop === 'auto'
    if (s?.crop === 'auto') shot.crop = null
    // Without a crop in the edit, use the 9:16 crop centre the clip's manifest records, else the middle.
    if (shot.crop == null) shot.crop = (s?.clip && manifestCropCentre(resolveMedia(s.clip, weekRoot))) ?? 0.5
    // The 16:9 rectangle a 4:3 master records (master.crops); the wide cut crops it instead of the centre.
    if (s?.clip && shot.wideRect == null) shot.wideRect = manifestRect(resolveMedia(s.clip, weekRoot), /^(16\s*[x:]\s*9|wide)$/i)
    if (!(shot.speed > 0)) errors.push(`${where}: speed must be above 0`)
    if (!TRANSITIONS.includes(shot.transition)) errors.push(`${where}: transition "${shot.transition}" must be one of ${TRANSITIONS.join(', ')}`)
    if (shot.in != null && shot.out != null && !(shot.out > shot.in)) errors.push(`${where}: out must be after in`)
    if (shot.chapter && shot.chapter.trim().split(/\s+/).length > 4) errors.push(`${where}: chapter cards are two to four words ("${shot.chapter}")`)
    const crop = Array.isArray(shot.crop) ? shot.crop : [shot.crop, shot.crop]
    if (crop.some(c => !(c >= 0 && c <= 1))) errors.push(`${where}: crop centre must be 0..1 or [from, to]`)
    shot.crop = crop
    shot.clipPath = s?.clip && resolveMedia(s.clip, weekRoot)
    shot.verticalPath = s?.vertical && resolveMedia(s.vertical, weekRoot)
    shot.cropAuto = auto
    shot.boxesPath = auto ? boxesPathFor(shot.clipPath) : null
    shots.set(s?.id, shot)
  }
  const cuts = {}
  for (const name of Object.keys(FORMATS)) {
    const c = edit.cuts?.[name]
    if (!c) continue
    if (c.timeline) {
      // A hand-cut timeline: every entry is a shot or a card, placed at a music time or given a length.
      const timeline = c.timeline.map((e, k) => {
        const where = `cuts.${name}.timeline[${k}]`
        if (!e.shot && !e.card) errors.push(`${where}: needs a shot or a card (black, opening, chapter, end)`)
        if (e.card && !CARDS.includes(e.card)) errors.push(`${where}: card "${e.card}" must be one of ${CARDS.join(', ')}`)
        if (e.transition && !TRANSITIONS.includes(e.transition)) errors.push(`${where}: transition "${e.transition}" must be one of ${TRANSITIONS.join(', ')}`)
        if (e.at == null && e.length == null && k === c.timeline.length - 1 && c.until == null) errors.push(`${where}: the last entry needs a length (or the cut an until)`)
        if (e.card === 'chapter' && !e.text) errors.push(`${where}: a chapter card needs text`)
        for (const t of [e.chapter, e.card === 'chapter' ? e.text : null].filter(Boolean)) if (t.trim().split(/\s+/).length > 4) errors.push(`${where}: chapter cards are two to four words ("${t}")`)
        if (!e.shot) return { ...e }
        const base = shots.get(e.shot)
        if (!base) { errors.push(`${where}: unknown shot "${e.shot}"`); return null }
        const merged = { ...base, ...e, id: base.id }
        Object.assign(merged, cropOverride(e.crop, base))
        return merged
      }).filter(Boolean)
      if (c.musicIn == null) errors.push(`cuts.${name}: a timeline needs musicIn (the music time where the cut starts)`)
      cuts[name] = { ...DEFAULTS[name], ...c, timeline, shots: timeline.filter(e => e.clipPath), name, manual: true, format: { ...FORMATS[name], ...(c.format ?? {}) } }
      continue
    }
    const order = (c.shots ?? []).map(entry => {
      const ref = typeof entry === 'string' ? { id: entry } : entry
      const base = shots.get(ref.id)
      if (!base) { errors.push(`cuts.${name}: unknown shot "${ref.id}"`); return null }
      const merged = { ...base, ...ref }
      Object.assign(merged, cropOverride(ref.crop, base))
      return merged
    }).filter(Boolean)
    if (!order.length) errors.push(`cuts.${name}: no shots`)
    cuts[name] = { ...DEFAULTS[name], ...c, shots: order, name, format: { ...FORMATS[name], ...(c.format ?? {}) } }
  }
  if (!Object.keys(cuts).length) errors.push('cuts: needs a long and/or a teaser cut')
  if (errors.length) throw new Error(`Edit description has ${errors.length} problem(s):\n  ${errors.join('\n  ')}`)
  return { ...edit, shots, cuts }
}

const nearest = (list, t) => list.reduce((best, x) => Math.abs(x - t) < Math.abs(best - t) ? x : best, list[0])

/**
 * Build the timeline for one cut.
 * @param cut       normalised cut (from normaliseEdit)
 * @param analysis  beats.py output
 * @param clipDurations Map clipPath -> seconds, for shots without an out point
 */
export function planCut(cut, analysis, clipDurations, { musicIn = 0 } = {}) {
  const { fps } = cut.format
  const q = t => Math.round(t * fps) / fps
  const beatLen = 60 / analysis.bpm
  const barLen = beatLen * 4
  const warnings = []

  // 1. Window.
  let start, duration, hit
  const hits = analysis.hits ?? []
  if (cut.name === 'teaser') {
    duration = cut.duration
    const lead = cut.hitAt
    const fits = hits.filter(h => h.t - lead >= 0 && h.t - lead + duration <= analysis.duration)
    hit = fits[0]?.t ?? null
    start = hit != null ? hit - lead : Math.max(0, Math.min(musicIn, analysis.duration - duration))
    if (hit == null) warnings.push('teaser: no hit fits the window; title placed at hitAt without a hit')
  } else {
    start = analysis.downbeats.find(d => d >= musicIn - 1e-3) ?? musicIn
    const wantEnd = start + cut.duration
    const ends = analysis.downbeats.filter(d => d > start + cut.duration * 0.6)
    const end = wantEnd >= analysis.duration ? analysis.duration : (ends.length ? nearest(ends, wantEnd) : Math.min(wantEnd, analysis.duration))
    duration = end - start
    const lo = start + cut.coldOpen, hi = start + duration * 0.4
    hit = hits.find(h => h.t >= lo && h.t <= hi)?.t ?? null
    if (hit == null) warnings.push('long: no hit in the first 40%; title placed after the cold open')
  }
  start = q(start); duration = q(duration)
  const rel = t => q(t - start)
  const titleAt = hit != null ? rel(hit) : q(cut.name === 'teaser' ? cut.hitAt : cut.coldOpen)

  const downbeats = analysis.downbeats.map(rel).filter(t => t > 0 && t < duration)
  const beats = analysis.beats.map(rel).filter(t => t > 0 && t < duration)
  const energyAt = t => {
    const abs = t + start
    let i = analysis.beats.findIndex(b => b > abs) - 1
    if (i < 0) i = abs < analysis.beats[0] ? 0 : analysis.beats.length - 1
    return analysis.energy[Math.max(0, Math.min(i, analysis.energy.length - 1))] ?? 0.5
  }

  // End card begins on the downbeat nearest its target length.
  const cardWant = duration - cut.endCard
  const cardCandidates = downbeats.filter(d => d > duration * 0.5 && d < duration - 1)
  const cardStart = q(cut.name === 'teaser' || !cardCandidates.length ? cardWant : nearest(cardCandidates, cardWant))
  const fill = cardStart

  // 2-4. Shots.
  const transLen = type => type === 'cut' ? 0 : q(Math.min(type === 'dip' ? 0.8 : 0.6, Math.max(beatLen, 0.3)))
  const segments = []
  let t = 0, i = 0, loops = 0
  const shots = cut.shots
  while (t < fill - 1e-6) {
    if (i >= shots.length) {
      if (loops++ > 3) throw new Error(`${cut.name}: shots cannot fill ${fill.toFixed(1)} s`)
      warnings.push(`${cut.name}: ran out of shots at ${t.toFixed(2)} s; reusing the list from the start`)
      i = 0
    }
    const shot = shots[i]
    const clipLen = clipDurations.get(shot.clipPath) ?? 0
    const srcIn = shot.in ?? 0
    const srcOut = Math.min(shot.out ?? clipLen, clipLen || Infinity)
    const tIn = segments.length ? transLen(shot.transition) : 0
    const nextTrans = i + 1 < shots.length ? transLen(shots[i + 1].transition) : transLen('dip')
    // Seconds of timeline this shot can cover, keeping footage for half of each transition.
    const avail = (srcOut - srcIn) / shot.speed - tIn / 2 - nextTrans / 2
    if (avail < cut.minShot) { warnings.push(`${shot.id}: only ${avail.toFixed(2)} s of usable footage; skipped`); i++; continue }
    const left = fill - t, shotsLeft = shots.length - i
    const e = energyAt(t)
    let want = (left / shotsLeft) * (1.45 - 0.85 * e)
    want = Math.max(cut.minShot, Math.min(want, avail))
    const lo = t + cut.minShot, hiT = t + avail, target = t + want
    let end
    if (shotsLeft === 1 || left <= avail && left - want < cut.minShot) end = left <= avail ? fill : null
    if (end == null) {
      // Downbeats when the shot wants a bar or more; any beat for shorter shots (teasers, fast builds).
      let pool = want >= barLen * 0.9 ? downbeats.filter(d => d >= lo && d <= hiT) : []
      if (!pool.length) pool = beats.filter(d => d >= lo && d <= hiT)
      end = pool.length ? nearest(pool, target) : q(Math.min(hiT, fill))
      if (!pool.length) warnings.push(`${shot.id}: no beat within its footage; cut off the beat at ${end.toFixed(2)} s`)
      // Force a cut onto the title hit when it falls inside this shot's reach.
      if (titleAt > lo && titleAt <= hiT && titleAt < end + barLen * 0.75 && titleAt > t + 1e-6) end = titleAt
      if (fill - end < cut.minShot) end = fill - end <= hiT - end ? fill : end
    }
    end = q(Math.min(end, fill))
    if (end <= t) { i++; continue }
    segments.push({ shot, start: q(t), end, srcIn, speed: shot.speed, transitionIn: { type: segments.length ? shot.transition : 'cut', duration: tIn } })
    t = end; i++
  }
  const used = new Set(segments.map(s => s.shot.id))
  const unused = shots.filter(s => !used.has(s.id)).map(s => s.id)
  if (unused.length) warnings.push(`${cut.name}: not used (music ran out first): ${unused.join(', ')}`)

  // End card: a black segment; the last shot dips into it.
  const cardTrans = transLen('dip')
  segments.push({ card: true, start: cardStart, end: duration, transitionIn: { type: 'dip', duration: cardTrans } })

  // Pads: each segment renders half of each adjacent transition beyond its cut points.
  segments.forEach((s, k) => {
    s.headPad = q(s.transitionIn.duration / 2)
    s.tailPad = k + 1 < segments.length ? q(segments[k + 1].transitionIn.duration / 2) : 0
    s.renderStart = q(s.start - s.headPad)
    s.renderLength = q(s.end - s.start + s.headPad + s.tailPad)
    s.frames = Math.round(s.renderLength * fps)
    // Footage starts at the shot's in point; the cut itself lands headPad seconds into it.
    if (!s.card) s.srcStart = s.srcIn
  })

  // Titles.
  const titles = []
  const titleEnd = q(Math.min(titleAt + cut.titleSeconds, cardStart - 0.2))
  titles.push({ kind: 'opening', start: titleAt, end: titleEnd })
  for (const s of segments) {
    if (s.card) continue
    const len = s.end - s.start
    const clear = (a, b) => b <= titleAt - 0.2 || a >= titleEnd + 0.2
    if (cut.chapters && s.shot.chapter && len >= 1.6) {
      const a = q(s.start + 0.15), b = q(s.start + Math.min(len - 0.2, 2.8))
      if (clear(a, b)) titles.push({ kind: 'chapter', text: s.shot.chapter, start: a, end: b })
    }
    if (cut.lowerThirds && s.shot.lower && len >= 2.2) {
      const a = q(s.start + 0.4), b = q(s.start + Math.min(len - 0.3, 3.6))
      if (clear(a, b) && !titles.some(x => x.kind === 'chapter' && x.start < b && x.end > a)) titles.push({ kind: 'lower', text: s.shot.lower, sub: s.shot.lowerSub, start: a, end: b })
    }
  }
  titles.push({ kind: 'end', start: q(cardStart + cardTrans / 2), end: duration })

  return {
    cut: cut.name, format: cut.format, musicIn: start, duration, bpm: analysis.bpm, beatLen, barLen,
    titleAt, hit: hit != null ? hit : null, cardStart, segments, titles, warnings, fadeIn: cut.fadeIn,
  }
}

/** A readable summary of a plan, for the log and work/<cut>-plan.json. */
export function describePlan(plan) {
  const lines = [`${plan.cut}: ${plan.duration.toFixed(2)} s from music ${plan.musicIn.toFixed(2)} s, ${plan.manual ? 'cut by hand' : `${plan.bpm.toFixed(1)} BPM`}, title at ${plan.titleAt.toFixed(2)} s, end card at ${plan.cardStart.toFixed(2)} s`]
  for (const s of plan.segments) lines.push(`  ${s.start.toFixed(2).padStart(7)} to ${s.end.toFixed(2).padStart(7)}  ${s.card ? `[${s.cardKind ?? 'end'} card${s.entry?.text ? `: ${s.entry.text}` : ''}]` : `${s.shot.id} from ${s.srcIn.toFixed(2)}`}${s.transitionIn.type !== 'cut' ? ` (${s.transitionIn.type} ${s.transitionIn.duration.toFixed(2)} s)` : ''}${s.speed && s.speed !== 1 ? ` x${s.speed}` : ''}`)
  for (const w of plan.warnings) lines.push(`  warning: ${w}`)
  return lines.join('\n')
}

/**
 * Build a hand-cut timeline. Each entry starts at a music time (`at`, seconds into the track) or right
 * after the one before, and lasts until the next entry (or its own `length`). A shot entry's `in` is the
 * source time shown at its cut; a dissolve or dip borrows half its length of footage from either side,
 * and the plan fails if a clip does not have it. Cards are black frames carrying the opening title, a
 * chapter card or the end card (which may sit on a still from a clip instead of black).
 */
export function planManual(cut, clipDurations) {
  const { fps } = cut.format
  const q = t => Math.round(t * fps) / fps
  const entries = cut.timeline
  const starts = []
  for (let k = 0; k < entries.length; k++) {
    const e = entries[k]
    if (e.at != null) starts[k] = q(e.at - cut.musicIn)
    else if (k === 0) starts[k] = 0
    else starts[k] = null
  }
  const ends = []
  for (let k = 0; k < entries.length; k++) {
    if (starts[k] == null) starts[k] = ends[k - 1]
    const next = entries[k + 1]
    if (next?.at != null) ends[k] = q(next.at - cut.musicIn)
    else if (entries[k].length != null) ends[k] = q(starts[k] + entries[k].length)
    else if (k === entries.length - 1 && cut.until != null) ends[k] = q(cut.until - cut.musicIn)
    else throw new Error(`${cut.name}: timeline[${k}] has no end (give it a length, or the next entry an at)`)
    if (!(ends[k] > starts[k])) throw new Error(`${cut.name}: timeline[${k}] ends before it starts (${starts[k]} to ${ends[k]})`)
  }
  if (starts[0] !== 0) throw new Error(`${cut.name}: the first entry must start at musicIn`)
  const transLen = e => (!e.transition || e.transition === 'cut') ? 0 : q(e.transitionLength ?? (e.transition === 'dip' ? 0.8 : 0.6))
  const segments = entries.map((e, k) => ({
    ...(e.card ? { card: true, cardKind: e.card, background: e.background } : { shot: e, speed: e.speed ?? 1, srcIn: e.in ?? 0 }),
    entry: e, start: starts[k], end: ends[k],
    transitionIn: { type: k === 0 ? 'cut' : (e.transition ?? 'cut'), duration: k === 0 ? 0 : transLen(e) },
  }))
  const problems = []
  segments.forEach((s, k) => {
    s.headPad = q(s.transitionIn.duration / 2)
    s.tailPad = k + 1 < segments.length ? q(segments[k + 1].transitionIn.duration / 2) : 0
    s.renderStart = q(s.start - s.headPad)
    s.renderLength = q(s.end - s.start + s.headPad + s.tailPad)
    s.frames = Math.round(s.renderLength * fps)
    if (s.card) return
    s.srcStart = s.srcIn - s.headPad * s.speed
    const need = s.srcIn + (s.end - s.start + s.tailPad) * s.speed
    const have = clipDurations.get(s.shot.clipPath) ?? 0
    if (s.srcStart < -1e-6) problems.push(`${s.shot.id}: needs ${(-s.srcStart).toFixed(2)} s of footage before in ${s.srcIn} for its ${s.transitionIn.type}`)
    if (need > have + 1e-3) problems.push(`${s.shot.id}: needs footage to ${need.toFixed(2)} s, the clip has ${have.toFixed(2)} s`)
  })
  if (problems.length) throw new Error(`${cut.name}: not enough footage:\n  ${problems.join('\n  ')}`)
  const titles = []
  const duration = ends.at(-1)
  for (const s of segments) {
    const e = s.entry, len = s.end - s.start
    if (s.card) {
      const from = q(s.start + s.headPad), to = q(s.end - s.tailPad)
      if (e.card === 'opening') titles.push({ kind: 'opening', start: from, end: to })
      if (e.card === 'chapter') titles.push({ kind: 'chapter', center: true, text: e.text, start: from, end: to })
      // textOutBefore: finish the end card's text this many seconds before the cut ends, so a loop
      // returns from a clean frame.
      if (e.card === 'end') titles.push({ kind: 'end', start: from, end: q(duration - (e.textOutBefore ?? 0)) })
      continue
    }
    if (e.chapter) titles.push({ kind: 'chapter', text: e.chapter, start: q(s.start + (e.chapterAt ?? 0.2)), end: q(s.start + (e.chapterAt ?? 0.2) + (e.chapterFor ?? Math.min(2.6, len - 0.5))) })
    if (e.lower) {
      const at = e.lowerAt ?? (e.chapter ? (e.chapterAt ?? 0.2) + (e.chapterFor ?? 2.6) + 0.3 : 0.7)
      const lenFor = e.lowerFor ?? Math.min(2.5, len - at - 0.25)
      if (lenFor >= 1.2) titles.push({ kind: 'lower', text: e.lower, sub: e.lowerSub, start: q(s.start + at), end: q(s.start + at + lenFor) })
    }
  }
  for (const t of cut.texts ?? []) titles.push({ kind: 'line', text: t.text, start: q(t.start), end: q(t.end) })
  // Lyric captions (one line at a time, with the sung words) and a plain closing line.
  for (const c of cut.captions ?? []) titles.push({ kind: 'caption', text: c.text, start: q(c.start), end: q(c.end), fade: 0.12 })
  if (cut.closing) titles.push({ kind: 'closing', text: cut.closing.text, start: q(cut.closing.start), end: q(cut.closing.end ?? duration), fade: 0.4 })
  const opening = titles.find(t => t.kind === 'opening')
  const endCard = segments.find(s => s.cardKind === 'end')
  return {
    cut: cut.name, format: cut.format, musicIn: cut.musicIn, duration, bpm: 0, beatLen: 0, barLen: 0, manual: true,
    titleAt: opening?.start ?? 0, hit: cut.peakAt ?? null, cardStart: endCard ? endCard.start : duration, segments, titles, warnings: [],
    fadeIn: cut.fadeIn ?? 0, musicFadeIn: cut.musicFadeIn, musicFadeOut: cut.musicFadeOut, posterAt: cut.posterAt, copy: cut.copy,
  }
}
