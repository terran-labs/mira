#!/usr/bin/env node
// Write the episode JSON that tools/cinema-titles (the series title renderer, branch cinema/titles)
// needs to letter one of our lyric previews: sung mode, the song's own beat analysis and word timings,
// the opening line before the first sung word, captions for the sung sections, and the closing card from
// the close couplet's first sung word over the last shot. Also writes a titles copy of the lyrics with
// lines over 8 words split in two (long lines shrink in 9:16); the song's own sheet stays as sung.
//
//   node tools/cinema-edit/bin/titles-episode.mjs 2026-W50 --song-archive music/archive/<dir> \
//        --cut out-preview-<name>/long-review-960x540.mp4 --name <name>
//
// Then: node tools/cinema-titles/episode.mjs --episode <week>/titles/<name>/episode.json
//         --media <media> --out <week>/titles/<name> --formats 16x9 --preview-only
// which composites the titles over our cut at 1280x720 (no 4K overlays needed for a preview).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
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

// Titles copy of the lyrics: same sections and words, lines over 8 words split near the middle (at a
// comma when there is one close by).
const split = line => {
  const words = line.split(' ')
  if (words.length <= 8) return [line]
  const mid = Math.round(words.length / 2)
  let at = mid
  for (const d of [0, -1, 1, -2, 2]) if (/[,.;!?]$/.test(words[mid + d - 1] ?? '')) { at = mid + d; break }
  return [words.slice(0, at).join(' '), words.slice(at).join(' ')]
}
const bar = 240 / brief.tempo
let from = 0
const sheet = []
const sung = []
for (const s of brief.structure) {
  const a = from * bar, b = (from + s.bars) * bar
  from += s.bars
  if (!(s.lines ?? []).length || s.name === 'close') continue
  sung.push(s.name)
  sheet.push(`[${s.name}] ${a.toFixed(2)} to ${b.toFixed(2)} s\n${s.lines.flatMap(split).join('\n')}\n`)
}
const lyricsFile = join(dir, `${name}.titles-lyrics.txt`)
writeFileSync(lyricsFile, sheet.join('\n'))

const closeLine = align.lines.find(l => l.section === 'close' && l.start != null)
const rel = p => p.replace(`${paths.root}/`, '')
const episode = {
  name,
  week: `weeks/${week}`,
  mode: 'sung',
  duration: Math.round(cut.duration * 1000) / 1000,
  fps: 30,
  music: { analysis: `${archive}/analysis.json`, musicIn: 0 },
  opening: { in: { bar: 1 }, out: { bar: 5 }, anchor: 'top' },
  lyrics: {
    text: rel(lyricsFile),
    timings: `${archive}/response.json`,
    offset: 0,
    sections: sung,
    // Subjects sit near the middle of most of this week's shots; keep the words below them. --place
    // <week file> adds per-section placements checked against one frame per shot.
    place: { default: { anchor: 'bottom', avoid: { '16x9': [0.28, 0.25, 0.44, 0.5] } }, ...(opt('place') ? JSON.parse(readFileSync(join(paths.root, opt('place')), 'utf8')) : {}) },
  },
  end: { in: closeLine ? Math.round(closeLine.start * 100) / 100 : Math.round((cut.duration - 6) * 100) / 100 },
  preview: { '16x9': [{ clip: opt('cut'), in: 0, length: Math.round(cut.duration * 1000) / 1000 }] },
}
const file = join(dir, 'episode.json')
writeFileSync(file, JSON.stringify(episode, null, 2))
const firstSung = align.lines.find(l => l.start != null)?.start
console.log(`wrote ${file}\n  media ${cinemaDir()}; opening bars 1 to 5; first sung word ${firstSung} s; closing card from ${episode.end.in} s; sections ${sung.join(', ')}`)
