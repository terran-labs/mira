#!/usr/bin/env node
// Edit an archived Eleven Music song in place: keep chosen time ranges of it exactly as they are and
// generate new music only where a spec says, through the documented inpainting route (the song is
// uploaded once with POST /v1/music/upload; a music_v2_5 composition plan then mixes audio-reference
// chunks { song_id, range } with generation chunks). Used in week 50 to fix single lines of a take the
// owner loved without losing the rest of it.
//
//   node tools/cinema-edit/bin/inpaint.mjs 2026-W50 --base music/archive/<dir> --spec music/<spec>.json \
//        --name <published name> [--dir candidates-final] [--dry-run]
//
// Spec: { "label": "...", "seed": 341, "chunks": [
//   { "keep": [10.714, 34.286] },                         base seconds, kept as they are
//   { "name": "plants", "seconds": 4.286, "lines": [...], "styles": [...], "avoid": [...] }, ... ] }
// New chunks get the base brief's global styles (traits, tempo, key, instruments, mood) so they match
// the song around them. The archive gets the request, the reply (word timings when returned), the audio,
// a brief whose structure lists every chunk with its lines (for py/lyrics_align.py) and map.json, which
// says where each chunk sits in the new song and, for kept chunks, where it came from in the base.
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync } from 'node:fs'
import { join, basename } from 'node:path'
import { createHash } from 'node:crypto'
import { weekPaths, isoWeek } from '../lib/paths.mjs'
import { apiKey, compose, uploadSong, lintBrief, subscriptionUsage, extensionFor } from '../lib/elevenlabs.mjs'
import { ffmpeg } from '../lib/ff.mjs'

const argv = process.argv.slice(2)
const opt = name => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined }
const week = argv.find(a => /^\d{4}-W\d{2}$/.test(a)) ?? isoWeek()
const paths = weekPaths(week)
const dryRun = argv.includes('--dry-run')
const baseDir = join(paths.root, opt('base'))
const spec = JSON.parse(readFileSync(join(paths.root, opt('spec')), 'utf8'))
const name = opt('name')
const outDir = join(paths.root, 'music', opt('dir') ?? 'candidates-final')
const base = JSON.parse(readFileSync(join(baseDir, 'brief.json'), 'utf8'))
const baseReq = JSON.parse(readFileSync(join(baseDir, 'request.json'), 'utf8'))
const baseAudio = existsSync(join(baseDir, 'original.mp3')) ? join(baseDir, 'original.mp3') : join(baseDir, 'track.wav')
const cap = s => s.charAt(0).toUpperCase() + s.slice(1)

const global = [...base.traits, `${base.tempo} BPM`, `${base.key}`, ...base.instruments, ...base.mood.map(m => `${m} mood`)]
const avoid = [...base.avoid]
const ms = s => Math.round(s * 1000)

// Validate and lint before anything is sent.
const texts = [...global, ...avoid]
let at = 0
const map = []
for (const [k, c] of spec.chunks.entries()) {
  if (c.keep) {
    const [a, b] = c.keep
    if (!(b - a >= 0.05)) throw new Error(`chunk ${k}: a kept range needs at least 50 ms`)
    map.push({ kind: 'keep', from: a, to: b, at, length: b - a })
    at += b - a
  } else {
    if (!(c.seconds >= 3 && c.seconds <= 120)) throw new Error(`chunk ${k} (${c.name}): a new chunk is 3 to 120 s`)
    for (const l of c.lines ?? []) if (l.length > 200) throw new Error(`chunk ${k}: a lyric line is over 200 characters`)
    texts.push(c.name, ...(c.styles ?? []), ...(c.avoid ?? []), ...(c.lines ?? []))
    map.push({ kind: 'new', name: c.name, at, length: c.seconds, lines: c.lines ?? [] })
    at += c.seconds
  }
}
if (map.length > 30) throw new Error('at most 30 chunks')
lintBrief(texts, base.allowTerms ?? [])

const key = dryRun ? null : await apiKey()
const uploadFile = join(baseDir, 'upload.json')
let songId = existsSync(uploadFile) ? JSON.parse(readFileSync(uploadFile, 'utf8')).song_id : null
const before = dryRun ? null : await subscriptionUsage(key)
if (!songId && !dryRun) {
  console.log(`uploading ${basename(baseAudio)} of ${basename(baseDir)} for inpainting`)
  const up = await uploadSong(readFileSync(baseAudio), basename(baseAudio), { key, withTimestamps: false })
  songId = up.song_id
  writeFileSync(uploadFile, JSON.stringify({ song_id: songId, uploadedAt: new Date().toISOString(), file: basename(baseAudio) }, null, 2))
}
const chunks = spec.chunks.map(c => c.keep
  ? { song_id: songId ?? '<song_id after upload>', range: { start_ms: ms(c.keep[0]), end_ms: ms(c.keep[1]) } }
  : { text: [`[${cap(c.name)}]`, ...(c.lines ?? [])].join('\n'), duration_ms: ms(c.seconds), positive_styles: [...global, ...(c.styles ?? [])], negative_styles: [...avoid, ...(c.avoid ?? [])], context_adherence: c.contextAdherence ?? 'high' })
const body = { composition_plan: { chunks }, model_id: 'music_v2_5', with_timestamps: true, ...(spec.seed != null ? { seed: spec.seed } : {}) }
const req = { path: '/v1/music/detailed', query: { output_format: baseReq.query?.output_format ?? 'mp3_48000_192' }, body }
const record = { endpoint: `https://api.elevenlabs.io${req.path}`, method: 'POST', query: req.query, body }
if (dryRun) {
  writeFileSync(join(paths.root, 'music', 'inpaint-request.dry-run.json'), JSON.stringify(record, null, 2))
  console.log(`dry run: ${map.length} chunks, ${at.toFixed(2)} s; request written to music/inpaint-request.dry-run.json`)
  process.exit(0)
}
console.log(`inpainting: ${map.filter(m => m.kind === 'new').length} new chunks, ${map.filter(m => m.kind === 'keep').length} kept ranges, ${at.toFixed(2)} s`)
const res = await compose(req, { key })
const generatedAt = new Date().toISOString()
const digest = createHash('sha256').update(res.audio).digest('hex')
const dir = join(paths.musicArchive, `${generatedAt.slice(0, 19).replace(/[-:T]/g, '').replace(/^(\d{8})/, '$1-')}-inpaint-${digest.slice(0, 8)}`)
mkdirSync(dir, { recursive: true })
const audioFile = `original.${extensionFor(res.audioType)}`
writeFileSync(join(dir, audioFile), res.audio)
// A brief whose structure lists every chunk and its lines, kept chunks with the base lines sung in them.
const baseWords = new Map()
let from = 0
for (const s of base.structure) { const a = from * 240 / base.tempo; from += s.bars; baseWords.set(s.name, { a, b: from * 240 / base.tempo, lines: s.lines ?? [] }) }
const baseAlign = existsSync(join(baseDir, 'lyrics-alignment.json')) ? JSON.parse(readFileSync(join(baseDir, 'lyrics-alignment.json'), 'utf8')) : null
const structure = map.map((m, k) => {
  if (m.kind === 'new') return { name: m.name, seconds: m.length, at: m.at, lines: m.lines, new: true }
  const lines = (baseAlign?.lines ?? []).filter(l => l.start != null && l.start >= m.from - 0.05 && l.end <= m.to + 0.05)
  const sections = [...new Set(lines.map(l => l.section))]
  return { name: sections.join('+') || `kept ${k}`, seconds: m.length, at: m.at, keptFrom: [m.from, m.to], lines: lines.map(l => l.text), sectionOf: lines.map(l => l.section) }
})
writeFileSync(join(dir, 'brief.json'), JSON.stringify({ ...base, label: spec.label ?? `${base.label}, edited`, seed: spec.seed ?? null, base: basename(baseDir), structure }, null, 2))
writeFileSync(join(dir, 'map.json'), JSON.stringify({ base: basename(baseDir), songId: 'in upload.json of the base', chunks: map }, null, 2))
writeFileSync(join(dir, 'request.json'), JSON.stringify({ ...record, body: { ...body, composition_plan: { chunks: chunks.map(c => c.song_id ? { ...c, song_id: '<base upload>' } : c) } } }, null, 2))
writeFileSync(join(dir, 'response.json'), JSON.stringify({ status: res.status, headers: res.headers, audioType: res.audioType, metadata: res.metadata, generatedAt }, null, 2))
await ffmpeg(['-i', join(dir, audioFile), '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s24le', join(dir, 'track.wav')], { label: 'decode' })
writeFileSync(join(dir, 'source.json'), JSON.stringify({ archivedAt: generatedAt, source: 'elevenlabs-inpaint', base: basename(baseDir), sha256: digest, audioFile }, null, 2))
mkdirSync(outDir, { recursive: true })
copyFileSync(join(dir, audioFile), join(outDir, `${name}.${extensionFor(res.audioType)}`))
const after = await subscriptionUsage(key)
console.log(`archived ${dir}\npublished ${join(outDir, `${name}.${extensionFor(res.audioType)}`)}\ncredits: ${before.characterCount} before, ${after.characterCount} after (the counter can lag)`)
