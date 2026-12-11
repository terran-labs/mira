#!/usr/bin/env node
// Write the episode JSON that tools/cinema-titles (the series title renderer, branch cinema/titles)
// needs to letter one of our lyric previews: sung mode, the song's own beat analysis and word timings,
// the opening line before the first sung word, captions for the sung sections, and the closing card from
// the close couplet's first sung word over the last shot. Also writes the titles copy of the lyrics:
// whole lines (16:9 keeps them; the renderer shows long lines in halves in 9:16, at a comma near the
// middle when there is one).
//
//   node tools/cinema-edit/bin/titles-episode.mjs 2026-W50 --song-archive music/archive/<dir> \
//        --cut out-preview-<name>/long-review-960x540.mp4 --name <name>
//
// Then: node tools/cinema-titles/episode.mjs --episode <week>/titles/<name>/episode.json
//         --media <media> --out <week>/titles/<name> --formats 16x9 --preview-only
// which composites the titles over our cut at 1280x720 (no 4K overlays needed for a preview).
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { weekPaths, isoWeek, cinemaDir } from '../lib/paths.mjs'
import { probe } from '../lib/ff.mjs'

const argv = process.argv.slice(2)
const opt = name => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined }
const week = argv.find(a => /^\d{4}-W\d{2}$/.test(a)) ?? isoWeek()
const paths = weekPaths(week)
const name = opt('name')
const archive = opt('song-archive')
const brief = JSON.parse(readFileSync(join(paths.root, archive, 'brief.json'), 'utf8'))
const align = JSON.parse(readFileSync(join(paths.root, archive, 'lyrics-alignment.json'), 'utf8'))
const cut = await probe(join(paths.root, opt('cut')))
const dir = join(paths.root, 'titles', name)
mkdirSync(dir, { recursive: true })

const bar = 240 / brief.tempo
let from = 0
const sheet = []
const sung = []
// A generated song has sections of whole bars; an edited (inpainted) one has chunks of seconds, so its
// sections come from the word alignment instead (each section from its first word to its last).
const sections = brief.structure.every(s => s.bars)
  ? brief.structure.map(s => { const a = from * bar; from += s.bars; return { name: s.name, a, b: from * bar, lines: s.lines ?? [] } })
  : [...new Set(align.lines.map(l => l.section))].map(name => { const ls = align.lines.filter(l => l.section === name); return { name, a: ls.find(l => l.start != null)?.start ?? 0, b: Math.max(...ls.map(l => l.end ?? 0)), lines: ls.map(l => l.text) } })
for (const s of sections) {
  if (!s.lines.length || s.name === 'close') continue
  sung.push(s.name)
  sheet.push(`[${s.name}] ${s.a.toFixed(2)} to ${s.b.toFixed(2)} s\n${s.lines.join('\n')}\n`)
}
const lyricsFile = join(dir, `${name}.titles-lyrics.txt`)
writeFileSync(lyricsFile, sheet.join('\n'))

const closeLine = align.lines.find(l => l.section === 'close' && l.start != null)
const firstSung = align.lines.find(l => l.start != null)?.start
const rel = p => p.replace(`${paths.root}/`, '')
// --place <week file>: per-section placements, plus "end" for the closing card's anchor and avoid and
// "opening" for the opening's marker, anchor and avoid, checked against one frame per shot. Keys
// starting with _ are notes.
const placeFile = opt('place') ? JSON.parse(readFileSync(join(paths.root, opt('place')), 'utf8')) : {}
const { end: endPlace = {}, opening: openingPlace = {}, ...rest } = placeFile
const sectionPlace = Object.fromEntries(Object.entries(rest).filter(([k]) => !k.startsWith('_')))
const episode = {
  name,
  week: `weeks/${week}`,
  mode: 'sung',
  duration: Math.round(cut.duration * 1000) / 1000,
  fps: 30,
  music: { analysis: `${archive}/analysis.json`, musicIn: 0 },
  // The opening clears 0.8 s before the first sung word (a bar number from the renderer's own beat grid
  // ran past an early vocal in week 50's synth-pop take).
  opening: { in: { bar: 1 }, out: Math.round((firstSung - 0.8) * 100) / 100, anchor: 'top', ...openingPlace },
  lyrics: {
    text: rel(lyricsFile),
    // An edited song's reply times only its new chunks; merged-response.json adds the kept spans' words.
    timings: existsSync(join(paths.root, archive, 'merged-response.json')) ? `${archive}/merged-response.json` : `${archive}/response.json`,
    offset: 0,
    sections: sung,
    // Subjects sit near the middle of most of this week's shots; keep the words below them.
    place: { default: { anchor: 'bottom', avoid: { '16x9': [0.28, 0.25, 0.44, 0.5] } }, ...sectionPlace },
  },
  end: { ...endPlace, in: closeLine ? Math.round(closeLine.start * 100) / 100 : Math.round((cut.duration - 6) * 100) / 100 },
  preview: { '16x9': [{ clip: opt('cut'), in: 0, length: Math.round(cut.duration * 1000) / 1000 }] },
}
const file = join(dir, 'episode.json')
writeFileSync(file, JSON.stringify(episode, null, 2))
console.log(`wrote ${file}\n  media ${cinemaDir()}; opening bar 1 to ${episode.opening.out} s; first sung word ${firstSung} s; closing card from ${episode.end.in} s; sections ${sung.join(', ')}`)
