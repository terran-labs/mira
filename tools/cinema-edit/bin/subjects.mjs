#!/usr/bin/env node
// Subject boxes in the edit (lib/subjects.mjs): the automatic portrait crop, automatic caption bands and
// a check of captions against subjects. Light work: reads boxes and plans, probes clips, and in `check`
// decodes one frame of each caption overlay; nothing is rendered.
//
//   node bin/subjects.mjs track <clip> [--shape 9x16|4x5] [--from S] [--to S] [--speed 1] [--zoom 1.06]
//       The automatic crop centre over a stretch of a clip: its keys, the crop's width and how much of
//       the time the main subject stays inside it.
//
//   node bin/subjects.mjs place <week> --episode <ep.json> --wide <shots.yaml> [--tall <shots-v.yaml>]
//       [--out <ep-auto.json>] [--lyrics-out <file>] [--margin 0.02] [--prefer bottom,bottom-left,...]
//       For each sung line and shape, centred bottom or else centred top, whichever caption first
//       stays clear of every subject, with a margin, for the line's whole span, inside the
//       renderer's safe area. Writes an episode whose lyrics have one section per line, each placed;
//       a placement the episode already gives for a line's section (or the line, "<section>~<n>") wins
//       per shape. Prints each choice, and FRAMING FAULT where no band is clear.
//
//   node bin/subjects.mjs check <week> --wide <shots.yaml> [--manifest <wide-titles.json>]
//       [--tall <shots-v.yaml>] [--tall-manifest <tall-titles.json>] [--episode <ep.json>]
//       Per shot and shape, whether every caption is clear of every subject for its whole span. With a
//       titles manifest it measures each caption's own lettering (the overlay's opaque pixels); with an
//       episode alone it uses the placement and the block estimate `place` uses.
//
// Exit status 1 when any caption is not clear (check) or a framing fault is reported (place).

import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, dirname, relative, isAbsolute, resolve } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import YAML from 'yaml'
import { weekPaths, resolveMedia, FFMPEG } from '../lib/paths.mjs'
import { probe } from '../lib/ff.mjs'
import { normaliseEdit, planManual } from '../lib/plan.mjs'
import {
  boxesFor, boxesPathFor, autoTrack, cropFor, subjectsInFrame, chooseBand, blockSize, bandRect,
  lineSpans, parseLyricsFile, splitLyricsText, shapeOf, BANDS,
} from '../lib/subjects.mjs'

const execFileP = promisify(execFile)
const argv = process.argv.slice(2)
const cmd = argv[0]
const pos = argv.filter((a, i) => i > 0 && !a.startsWith('--') && !argv[i - 1]?.startsWith('--'))
const opt = (k, d = null) => { const i = argv.indexOf(`--${k}`); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d }
const pct = (x) => `${Math.round(x * 100)}%`

/** A cut planned from a shots file (a manual timeline, as bin/lyric-preview.mjs writes): segments with clip info. */
async function planned(root, file) {
  const path = isAbsolute(file) ? file : join(root, file)
  const raw = path.endsWith('.json') ? JSON.parse(readFileSync(path, 'utf8')) : YAML.parse(readFileSync(path, 'utf8'))
  const edit = normaliseEdit(raw, root)
  const cut = Object.values(edit.cuts)[0]
  const info = new Map()
  for (const shot of edit.shots.values()) if (shot.clipPath && !info.has(shot.clipPath) && existsSync(shot.clipPath)) {
    const p = await probe(shot.clipPath)
    info.set(shot.clipPath, { path: shot.clipPath, width: p.video.width, height: p.video.height, duration: p.duration })
  }
  // A clip that has gone from disk (a pruned draft) cannot be checked; plan around it and say so.
  const missing = [...new Set([...edit.shots.values()].map((sh) => sh.clipPath).filter((p) => p && !existsSync(p)))]
  for (const p of missing) console.log(`missing clip, not checked: ${relative(root, p)}`)
  const durations = new Map([...info].map(([k, v]) => [k, v.duration]))
  for (const p of missing) durations.set(p, Infinity)
  const plan = planManual(cut, durations)
  const out = { width: plan.format.width, height: plan.format.height }
  const segs = plan.segments.filter((s) => s.shot && s.shot.clipPath).map((s) => {
    const clip = info.get(s.shot.clipPath) ?? null
    if (!clip) return { ...s, clip: null, boxes: null, geom: s.shot }
    const boxesPath = s.shot.boxesPath ?? boxesPathFor(s.shot.clipPath)
    const crop = cropFor(s.shot, clip, out, s)
    return { ...s, clip, boxes: boxesFor(boxesPath), geom: { ...s.shot, crop } }
  })
  return { name: cut.name, out, shape: shapeOf(out), segs }
}

/** Subjects in the cut's frame at each sample of [a, b] (cut seconds), and the shots seen. */
function subjectsOver(cut, a, b, step = 0.1) {
  const frames = [], shots = new Set()
  let withBoxes = false
  for (let t = a; t <= b + 1e-9; t += step) {
    const s = cut.segs.find((g) => t >= g.start - 1e-9 && t < g.end)
    if (!s) continue
    shots.add(s.shot.id)
    if (!s.boxes) continue
    withBoxes = true
    frames.push(subjectsInFrame(s.boxes, s.geom, s.clip, cut.out, { srcStart: s.srcStart, speed: s.speed, length: s.renderLength }, t - s.start + s.headPad))
  }
  return { frames, shots: [...shots], withBoxes }
}

function timingsOf(root, ep) {
  const f = join(root, ep.lyrics.timings)
  const j = JSON.parse(readFileSync(f, 'utf8'))
  const list = j.metadata?.words_timestamps ?? j.words ?? j
  return list.map((w) => ({ word: w.word ?? w.text, start: (w.start_ms ?? w.start * 1000) / 1000 + (ep.lyrics.offset ?? 0), end: (w.end_ms ?? w.end * 1000) / 1000 + (ep.lyrics.offset ?? 0) }))
}

/** The sung lines an episode shows, with their spans in cut seconds. */
function episodeLines(root, ep) {
  const sections = parseLyricsFile(readFileSync(join(root, ep.lyrics.text), 'utf8'))
  const shown = new Set(ep.lyrics.sections ?? sections.map((s) => s.name))
  const spans = lineSpans(sections, timingsOf(root, ep))
  return { sections, spans, lines: spans.filter((l) => shown.has(l.section)) }
}

const pick = (v, shape) => (v && typeof v === 'object' && !Array.isArray(v) ? v[shape] : v) ?? null

if (cmd === 'track') {
  const clip = resolve(pos[0] ?? '')
  const boxes = boxesFor(boxesPathFor(clip))
  if (!boxes) { console.error(`no boxes beside ${clip}`); process.exit(2) }
  const p = await probe(clip)
  const shape = opt('shape', '9x16'), [sw, sh] = shape.split('x').map(Number)
  const from = +opt('from', 0), to = +opt('to', p.duration), speed = +opt('speed', 1)
  const tr = autoTrack(boxes, p.video, { width: sw * 120, height: sh * 120 }, { srcStart: from, speed, length: (to - from) / speed }, +opt('zoom', 1))
  if (!tr) { console.log('no subject in the boxes: the recorded rectangle is used'); process.exit(0) }
  console.log(`subject ${tr.subject}; ${shape} crop ${pct(tr.cw)} of the width; subject wholly inside ${pct(tr.held)} of the frames it fits; wider than the crop in ${tr.wide} frame(s); ${tr.keys.length} keys`)
  console.log(tr.keys.map(([t, c]) => `${t.toFixed(2)}s ${c.toFixed(3)}`).join('  '))
} else if (cmd === 'place' || cmd === 'check') {
  const week = pos[0]
  if (!week) { console.error('usage: see the head of bin/subjects.mjs'); process.exit(2) }
  const root = weekPaths(week).root
  const cuts = []
  if (opt('wide')) cuts.push({ ...(await planned(root, opt('wide'))), manifest: opt('manifest') })
  if (opt('tall')) cuts.push({ ...(await planned(root, opt('tall'))), manifest: opt('tall-manifest') })
  if (!cuts.length) { console.error('give --wide and/or --tall shots files'); process.exit(2) }
  const margin = +opt('margin', 0.02)
  let bad = 0

  if (cmd === 'place') {
    const epFile = isAbsolute(opt('episode') ?? '') ? opt('episode') : join(root, opt('episode') ?? '')
    const ep = JSON.parse(readFileSync(epFile, 'utf8'))
    const { sections, spans, lines } = episodeLines(root, ep)
    const manual = ep.lyrics.place ?? {}
    const prefer = opt('prefer') ? opt('prefer').split(',') : BANDS
    const place = manual.default ? { default: manual.default } : {}
    for (const l of lines) {
      const key = `${l.section}~${l.li + 1}`
      const entry = { anchor: {}, avoid: {} }
      for (const cut of cuts) {
        const own = manual[key] ?? manual[l.section]
        const size = blockSize(l.text, cut.shape)
        const { frames, shots, withBoxes } = subjectsOver(cut, l.in, l.out)
        let given = pick(own?.anchor, cut.shape)
        let note, dropped = ''
        // A manual place wins only if it is centred; a corner is dropped (captions are always centred).
        if (given && !BANDS.includes(given)) { dropped = ` (manual ${given} dropped: captions are centred)`; given = null }
        if (given) {
          entry.anchor[cut.shape] = given
          if (withBoxes) {
            const r = chooseBand(frames, size, cut.shape, { prefer: [given], margin })
            note = `${given} (manual)${r.clear ? ', clear' : `, FRAMING FAULT: a subject covers ${pct(r.cover)} of the caption`}`
            if (!r.clear) bad++
          } else note = `${given} (manual; no boxes for ${shots.join(', ')})`
        } else if (!withBoxes) {
          const fallback = pick(manual.default?.anchor, cut.shape)
          if (fallback) entry.anchor[cut.shape] = fallback
          note = `${fallback ?? 'renderer default'} (no boxes for ${shots.join(', ') || 'this span'})${dropped}`
        } else {
          const r = chooseBand(frames, size, cut.shape, { prefer, margin })
          // No avoid is written: the renderer answers an avoid by moving a caption to a corner, and
          // captions stay centred; where neither centred place is clear it is a framing fault instead.
          entry.anchor[cut.shape] = r.anchor
          note = r.clear ? `${r.anchor} (auto), clear` : `${r.anchor} (auto, least covered), FRAMING FAULT: neither centred bottom nor centred top is clear; a subject covers ${pct(r.cover)} of the caption. Reframe the shot`
          if (!r.clear) bad++
        }
        console.log(`${cut.shape}  ${l.in.toFixed(2)}-${l.out.toFixed(2)} s  ${shots.join('+').padEnd(16)} "${l.text.slice(0, 44)}": ${note}${given ? '' : dropped}`)
      }
      if (!Object.keys(entry.avoid).length) delete entry.avoid
      if (Object.keys(entry.anchor).length) place[key] = entry
    }
    const lyricsOut = opt('lyrics-out') ?? ep.lyrics.text.replace(/(\.titles-lyrics)?\.txt$/, '-lines.titles-lyrics.txt')
    writeFileSync(isAbsolute(lyricsOut) ? lyricsOut : join(root, lyricsOut), splitLyricsText(sections, spans))
    const shownSections = new Set(lines.map((l) => l.section))
    const out = { ...ep, lyrics: { ...ep.lyrics, text: isAbsolute(lyricsOut) ? relative(root, lyricsOut) : lyricsOut,
      sections: sections.filter((s) => shownSections.has(s.name)).flatMap((s) => s.lines.map((_, i) => `${s.name}~${i + 1}`)), place } }
    const outFile = opt('out') ?? epFile.replace(/\.json$/, '-auto.json')
    writeFileSync(isAbsolute(outFile) ? outFile : join(root, outFile), `${JSON.stringify(out, null, 2)}\n`)
    console.log(`wrote ${relative(root, isAbsolute(outFile) ? outFile : join(root, outFile))} and ${lyricsOut}${bad ? `; ${bad} framing fault(s)` : ''}`)
  } else {
    // Captions to check: the titles manifest's sung-line parts (measured), else the episode's lines at
    // their placement (estimated).
    for (const cut of cuts) {
      let caps = []
      if (cut.manifest) {
        const mf = isAbsolute(cut.manifest) ? cut.manifest : join(root, cut.manifest)
        const m = JSON.parse(readFileSync(mf, 'utf8'))
        const W = m.width ?? cut.out.width, H = m.height ?? cut.out.height
        const groups = new Map()
        for (const p of m.parts ?? m.segments ?? []) if (/lyric|label/.test(p.kind ?? '')) {
          const g = groups.get(p.hash) ?? { start: p.start, end: p.start + p.duration, parts: [] }
          g.start = Math.min(g.start, p.start); g.end = Math.max(g.end, p.start + p.duration); g.parts.push(p); groups.set(p.hash, g)
        }
        for (const g of groups.values()) {
          // The lettering: opaque pixels (alpha over half) of the part's last moving frame or its still.
          let rect = null
          for (const p of g.parts) {
            const r = await letteringRect(join(dirname(mf), p.file), p, W, H)
            if (r) rect = rect ? [Math.min(rect[0], r[0]), Math.min(rect[1], r[1]), Math.max(rect[0] + rect[2], r[0] + r[2]) - Math.min(rect[0], r[0]), Math.max(rect[1] + rect[3], r[1] + r[3]) - Math.min(rect[1], r[1])] : r
          }
          if (rect) {
            caps.push({ in: g.start, out: g.end, rect, text: `caption ${g.start.toFixed(2)} s`, measured: true })
            // Captions are centred: lettering whose middle is off the frame's by more than 3% is a fault.
            const off = rect[0] + rect[2] / 2 - 0.5
            if (Math.abs(off) > 0.03) { bad++; console.log(`${cut.shape}  NOT CENTRED: caption ${g.start.toFixed(2)} s sits ${pct(Math.abs(off))} ${off < 0 ? 'left' : 'right'} of centre`) }
          }
        }
      } else if (opt('episode')) {
        const ep = JSON.parse(readFileSync(isAbsolute(opt('episode')) ? opt('episode') : join(root, opt('episode')), 'utf8'))
        const { lines } = episodeLines(root, ep)
        const place = ep.lyrics.place ?? {}
        for (const l of lines) {
          const own = place[`${l.section}~${l.li + 1}`] ?? place[l.section] ?? place.default ?? {}
          const anchor = pick(own.anchor, cut.shape) ?? 'bottom-left'
          if (!BANDS.includes(anchor)) { bad++; console.log(`${cut.shape}  NOT CENTRED: "${l.text.slice(0, 40)}" is placed ${anchor}; captions are centred`); continue }
          caps.push({ in: l.in, out: l.out, rect: bandRect(anchor, blockSize(l.text, cut.shape), cut.shape), text: `"${l.text.slice(0, 40)}" at ${anchor}`, measured: false })
        }
      } else { console.error(`${cut.shape}: give --manifest (or --tall-manifest) or --episode`); process.exit(2) }
      const perShot = new Map()
      for (const c of caps) {
        const { frames, shots, withBoxes } = subjectsOver(cut, c.in, c.out)
        let worst = 0, who = null
        for (const subs of frames) for (const s of subs) {
          const a = Math.max(0, Math.min(c.rect[0] + c.rect[2], s.x + s.w) - Math.max(c.rect[0], s.x)) * Math.max(0, Math.min(c.rect[1] + c.rect[3], s.y + s.h) - Math.max(c.rect[1], s.y))
          const share = a / (c.rect[2] * c.rect[3])
          if (share > worst) { worst = share; who = s }
        }
        for (const id of shots) {
          const r = perShot.get(id) ?? { checked: 0, unknown: 0, faults: [] }
          if (!withBoxes) r.unknown++
          else { r.checked++; if (worst > 0) r.faults.push(`${c.text} (${c.in.toFixed(2)}-${c.out.toFixed(2)} s) overlaps ${who.kind} ${who.id} by ${pct(worst)}`) }
          perShot.set(id, r)
        }
      }
      for (const [id, r] of perShot) {
        if (r.faults.length) bad += r.faults.length
        const head = `${cut.shape}  ${id.padEnd(16)}`
        if (!r.checked) console.log(`${head} ${r.unknown} caption(s), no subject boxes: not checked`)
        else {
          console.log(`${head} ${r.checked} caption(s): ${r.checked - r.faults.length} clear of every subject${r.faults.length ? `, ${r.faults.length} NOT CLEAR` : ''}${r.unknown ? ` (${r.unknown} without boxes)` : ''}`)
          for (const f of r.faults) console.log(`${' '.repeat(head.length)}   NOT CLEAR: ${f}`)
        }
      }
      console.log(`${cut.shape}: ${caps.length} caption(s) checked (${cut.manifest ? 'measured from the titles overlay' : 'estimated from the placement'})`)
    }
  }
  process.exit(bad ? 1 : 0)
} else {
  console.error('usage: node bin/subjects.mjs track|place|check ... (see the head of this file)')
  process.exit(2)
}

/** The lettering of one caption part, in shares of the cut's frame: its opaque pixels' bounds. */
async function letteringRect(file, part, W, H) {
  if (!existsSync(file)) return null
  const at = part.still ? 0 : Math.max(0, part.duration * 0.9 - 0.02)
  const w = Math.max(2, Math.round(part.width / 2)), h = Math.max(2, Math.round(part.height / 2))
  const { stdout } = await execFileP(FFMPEG, ['-v', 'error', '-ss', `${at}`, '-i', file, '-frames:v', '1', '-vf', `scale=${w}:${h},format=rgba,alphaextract,format=gray`, '-f', 'rawvideo', '-'], { encoding: 'buffer', maxBuffer: 1 << 26 })
  let x0 = w, y0 = h, x1 = -1, y1 = -1
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (stdout[y * w + x] >= 128) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y }
  if (x1 < 0) return null
  const sx = part.width / w, sy = part.height / h
  return [(part.x + x0 * sx) / W, (part.y + y0 * sy) / H, ((x1 - x0 + 1) * sx) / W, ((y1 - y0 + 1) * sy) / H]
}
