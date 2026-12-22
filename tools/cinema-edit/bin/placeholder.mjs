#!/usr/bin/env node
// A sample week to develop and prove the edit against, until the capture tool writes real clips.
//
//   node tools/cinema-edit/bin/placeholder.mjs [2026-W50] [--from <dir with clip-*.mp4>] [--exclude <text>] [--synthetic]
//
// Converts showcase clips (tools/showcase.mjs writes captures/<version>/clip-*.mp4) into what the capture
// tool will write: ProRes 422 HQ, 3840x2160 at 60 fps, BT.709 limited range, plus one native 2160x3840
// vertical clip. Each gets a synthetic engine rumble (filtered noise) as stand-in game sound, so the
// ducking path is exercised. With no showcase clips (or --synthetic) it generates moving gradients instead.
// Then writes weeks/<week>/shots.yaml with a long cut and a teaser, music from Mira's own score.
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { join, basename } from 'node:path'
import { isoWeek, weekPaths, ensureDirs, REPO } from '../lib/paths.mjs'
import { ffmpeg, pool } from '../lib/ff.mjs'
import { PRORES, BT709 } from '../lib/render.mjs'

const argv = process.argv.slice(2)
const week = argv.find(a => /^\d{4}-W\d{2}$/.test(a)) ?? isoWeek()
const fromArg = argv.includes('--from') ? argv[argv.indexOf('--from') + 1] : null
const paths = weekPaths(week)
ensureDirs(paths)

const roots = fromArg ? [fromArg] : [join(REPO, 'captures')]
const found = []
for (const root of roots) {
  if (!existsSync(root)) continue
  const dirs = readdirSync(root).filter(d => !d.startsWith('.')).map(d => join(root, d)).concat([root])
  for (const d of dirs) if (existsSync(d)) for (const f of readdirSync(d)) if (/^clip-.*\.mp4$/.test(f)) found.push(join(d, f))
}
// --exclude <text> (repeatable) drops source clips whose path contains it, e.g. a capture from before a rebrand.
const excludes = argv.flatMap((a, i) => (a === '--exclude' ? [argv[i + 1]] : []))
const unique = [...new Map(found.filter(f => !excludes.some(x => f.includes(x))).map(f => [`${basename(join(f, '..'))}-${basename(f)}`, f])).entries()]
const synthetic = argv.includes('--synthetic') || unique.length === 0
console.log(synthetic ? 'No showcase clips found; generating synthetic clips.' : `Converting ${unique.length} showcase clips to ProRes 422 HQ 3840x2160p60.`)

const rumble = (d, seed) => `anoisesrc=color=brown:amplitude=0.5:seed=${seed}:d=${d},lowpass=f=320,volume='0.35+0.25*sin(2*PI*t/${(2.5 + (seed % 3)).toFixed(1)})':eval=frame,aformat=channel_layouts=stereo,aresample=48000`
const jobs = synthetic
  ? Array.from({ length: 8 }, (_, k) => ({ name: `synthetic-${k + 1}`, input: ['-f', 'lavfi', '-i', `gradients=s=3840x2160:r=60:d=7:speed=0.015:n=${3 + (k % 4)}:seed=${k + 11}`], vf: 'format=yuv422p10le', seconds: 7 }))
  : unique.map(([name, f]) => ({ name: name.replace(/\.mp4$/, '').replace(/^v[\d.]+-clip-/, ''), input: ['-i', f], vf: 'scale=3840:2160:flags=lanczos:in_range=pc:out_range=tv:out_color_matrix=bt709,format=yuv422p10le', src: f }))
// The same clip name from two showcase versions: number the later ones.
const seen = new Map()
for (const j of jobs) { const n = (seen.get(j.name) ?? 0) + 1; seen.set(j.name, n); if (n > 1) j.name = `${j.name}-${n}` }

const clips = await pool(jobs, 3, async (j, k) => {
  const out = join(paths.clips, `${j.name}.mov`)
  if (!existsSync(out)) {
    await ffmpeg([...j.input, '-f', 'lavfi', '-i', rumble(j.seconds ?? 8, k + 1), '-map', '0:v', '-map', '1:a', '-vf', j.vf, '-r', '60', ...PRORES, ...BT709, '-c:a', 'pcm_s24le', '-shortest', out], { label: `placeholder ${j.name}` })
  }
  return { id: j.name, file: `clips/${j.name}.mov` }
})

// One native vertical clip, as the capture tool will also write 2160x3840.
const vertical = join(paths.clips, `${clips[0].id}-vertical.mov`)
if (!existsSync(vertical)) await ffmpeg(['-i', join(paths.root, clips[0].file), '-vf', 'crop=ih*9/16:ih:(iw-ow)*0.45:0,scale=2160:3840:flags=lanczos,format=yuv422p10le', ...PRORES, ...BT709, '-c:a', 'copy', vertical], { label: 'placeholder vertical' })

// The edit description: every clip twice in the long cut, at half speed and full speed.
const names = { dive: 'Lagoon dive', 'grapple-zorb': 'Grapple and zorb', 'jet-formation': 'Jet formation', 'lava-splash': 'Lava splash', 'water-splash': 'Water splash', jet: 'Jet run', lava: 'Lava field', wings: 'Wings over the sea' }
const chapters = ['Into the deep', 'Fire and water', 'Formation flying']
const shots = []
clips.forEach((c, k) => {
  const key = Object.keys(names).find(n => c.id.endsWith(n))
  shots.push({ id: `${c.id}-slow`, clip: c.file, in: 0.2, speed: 0.5, interpolate: k % 2 ? 'blend' : 'dup', crop: 0.5, transition: k % 3 === 1 ? 'dissolve' : 'cut', ...(k % 3 === 0 && chapters[k / 3] ? { chapter: chapters[k / 3] } : {}), ...(key && k % 3 !== 0 ? { lower: names[key] } : {}), note: `placeholder from ${c.id}` })
  shots.push({ id: `${c.id}-fast`, clip: c.file, in: 0.1, speed: 1, crop: [0.35, 0.65], transition: k % 4 === 3 ? 'dip' : 'cut', note: `placeholder from ${c.id}` })
})
shots[0].vertical = `clips/${basename(vertical)}`
const longOrder = [...shots.filter(s => s.id.endsWith('-slow')), ...shots.filter(s => s.id.endsWith('-fast'))].map(s => s.id)
const interleaved = longOrder.slice(0, clips.length).flatMap((id, k) => [id, longOrder[clips.length + ((k + 3) % clips.length)]])
const teaser = shots.filter(s => s.id.endsWith('-fast')).slice(0, 7).map((s, k) => ({ id: s.id, crop: [[0.5, 0.5], [0.3, 0.6], 0.5, 0.62, [0.6, 0.4], 0.45, 0.5][k], transition: 'cut' }))
teaser.unshift({ id: shots[0].id, speed: 1, transition: 'cut' })

const yaml = `# Placeholder week written by tools/cinema-edit/bin/placeholder.mjs. Replace with the week's real shots.
version: 1
music:
  source: mira          # mira | file | elevenlabs
  mira: { scene: "Flat out", seed: 50, seconds: 170 }
  # source: file        # drop a WAV or MP3 into music/ (newest wins), or name it:
  # file: music/my-track.wav
  # source: elevenlabs
  # brief: music/brief.json   # { "template": "upbeat-edm.v1", ...overrides }
  tracker: beat_this    # beat_this | librosa
gameAudio: { enabled: true, gainDb: -12, duck: 0.6 }   # placeholder rumble is synthetic
look: { version: 1 }    # per-stage overrides, e.g. { version: 1, grain: { strength: 0.2 } }
shots:
${shots.map(s => '  - ' + JSON.stringify(s)).join('\n')}
cuts:
  long:
    duration: 130
    shots: [${interleaved.join(', ')}]
  teaser:
    duration: 15
    shots:
${teaser.map(t => '      - ' + JSON.stringify(t)).join('\n')}
`
writeFileSync(join(paths.root, 'shots.yaml'), yaml)
console.log(`Wrote ${join(paths.root, 'shots.yaml')} with ${shots.length} shots from ${clips.length} clips.`)
