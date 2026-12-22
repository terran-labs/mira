#!/usr/bin/env node
// Build the edit description for a lyric-video preview: each shot starts on the sung line its couplet
// starts with, using the song's word timings (py/lyrics_align.py output), and every lyric line becomes
// a caption shown while it is sung. The last sung line naming the play link becomes the closing line.
//
//   node tools/cinema-edit/bin/lyric-preview.mjs 2026-W50 --song music/candidates-lyrics/x.mp3 \
//        --alignment music/archive/<dir>/lyrics-alignment.json --map preview-map.json --out shots-preview-x.yaml
//
// Then render it with week.mjs --shots <out> --tag <name> --draft --only long. Shots shorter than their
// couplet are slowed (never below 0.4x); entries marked fit are sped or slowed to show a whole action;
// an anchor puts one source frame (the Mars jump) on a moment inside a sung line.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import YAML from 'yaml'
import { weekPaths, isoWeek } from '../lib/paths.mjs'
import { probe } from '../lib/ff.mjs'

const argv = process.argv.slice(2)
const opt = name => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined }
const week = argv.find(a => /^\d{4}-W\d{2}$/.test(a)) ?? isoWeek()
const paths = weekPaths(week)
const align = JSON.parse(readFileSync(join(paths.root, opt('alignment')), 'utf8'))
const map = JSON.parse(readFileSync(join(paths.root, opt('map') ?? 'preview-map.json'), 'utf8'))
const songPath = opt('song')
const song = await probe(join(paths.root, songPath))
const library = YAML.parse(readFileSync(join(paths.root, opt('library') ?? 'shots.yaml'), 'utf8')).shots
const r2 = x => Math.round(x * 100) / 100

const lines = align.lines.filter(l => l.start != null)
const bySection = name => align.lines.filter(l => l.section === name)
const lineAt = (section, i) => { const l = bySection(section)[i]; if (!l || l.start == null) throw new Error(`No timing for ${section} line ${i}`); return l }
const isLink = l => /mira\s+dot/i.test(l.text)

// `at` starts a segment at an exact cut time (e.g. a speed change on a sung word mid-line).
const segs = map.segments.map(s => ({ ...s, start: s.fromZero ? 0 : s.at ?? lineAt(s.section, s.line).start }))
const end = r2(song.duration)
const timeline = [], notes = []
segs.forEach((s, k) => {
  const to = k + 1 < segs.length ? segs[k + 1].start : end
  const dur = to - s.start
  if (s.card) { timeline.push({ card: s.card, at: r2(s.start), transition: 'dip', transitionLength: 0.5 }); return }
  let speed, inPt
  if (s.anchor) {
    const l = lineAt(s.anchor.section, s.anchor.line)
    const ta = l.start + s.anchor.at * (l.end - l.start)
    speed = Math.min(1, (s.maxOut - s.anchor.src) / (to - ta), (s.anchor.src - s.minIn) / (ta - s.start))
    inPt = s.anchor.src - speed * (ta - s.start)
    notes.push(`${s.shot}: source ${s.anchor.src} s placed at ${r2(ta)} s, inside "${l.text}"`)
  } else {
    const have = s.out - s.in - 0.03 // a frame of margin against rounding to the frame grid
    speed = s.fit ? have / dur : Math.min(1, have / dur)
    inPt = s.in
  }
  if (speed < 0.4) {
    notes.push(`${s.shot}: footage short for ${r2(dur)} s; held at 0.4x`)
    speed = 0.4
    // Keep an anchored frame exactly on its moment after clamping.
    if (s.anchor) { const l = lineAt(s.anchor.section, s.anchor.line); inPt = Math.max(0, s.anchor.src - speed * (l.start + s.anchor.at * (l.end - l.start) - s.start)) }
  }
  speed = Math.round(speed * 1000) / 1000
  notes.push(`${s.shot}: ${r2(s.start)} to ${r2(to)} s, source from ${r2(inPt)} s at ${speed}x`)
  timeline.push({ shot: s.shot, in: r2(inPt), speed, at: r2(s.start), ...(s.zoom ? { zoom: s.zoom } : {}), ...(s.crop != null ? { crop: s.crop } : {}), ...(s.trim ? { trim: s.trim } : {}), ...(k === 0 ? {} : { transition: 'cut' }) })
})

// Captions: each sung line from its first word to just before the next line (at most 0.4 s after its
// last word); the play-link line becomes the closing line instead.
const captions = []
let closing = null
// --no-captions: the picture only, for the series title renderer (tools/cinema-titles) to letter.
if (!argv.includes('--no-captions')) lines.forEach((l, i) => {
  const next = lines[i + 1]
  if (isLink(l)) { closing = { text: 'mira.cc', start: r2(l.start) }; return }
  captions.push({ text: l.text, start: r2(l.start), end: r2(Math.min(l.end + 0.4, next ? next.start - 0.05 : end)) })
})

const shots = { ...Object.fromEntries(library.map(s => [s.id, s])) }
for (const [id, clip] of Object.entries(map.shots ?? {})) shots[id] = { id, clip }
const used = new Set(timeline.filter(t => t.shot).map(t => t.shot))
const doc = {
  version: 1,
  music: { source: 'file', file: songPath },
  gameAudio: { enabled: false },
  look: { version: 2 },
  shots: [...used].map(id => shots[id]),
  cuts: { [opt('cut') ?? 'long']: { musicIn: 0, until: end, fadeIn: 0.3, musicFadeIn: 0.02, musicFadeOut: 0.3, posterAt: r2(captions[Math.floor(captions.length / 2)]?.start ?? 1), captions,
    // --overlay <16:9 alpha overlay from tools/cinema-titles>: laid over every delivery from frame 0.
    ...(opt('overlay') ? { overlay: { '16x9': opt('overlay') } } : {}), ...(closing ? { closing } : {}), timeline } },
}
const header = `# Lyric preview for ${songPath}, written by bin/lyric-preview.mjs. Each shot starts on its couplet's\n# first sung word (word timings: ${opt('alignment')}). Captions follow the sung lines.\n# ${notes.join('\n# ')}\n`
writeFileSync(join(paths.root, opt('out')), header + YAML.stringify(doc, { lineWidth: 0 }))
console.log(`wrote ${opt('out')}: ${timeline.length} entries, ${captions.length} captions, ${end} s\n  ${notes.join('\n  ')}`)
