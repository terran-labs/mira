// The week's music, from one of three interchangeable sources chosen in the edit description:
//
//   music: { source: file }        a WAV/MP3/FLAC/AIFF dropped into weeks/<week>/music/ (how a hand-made
//                                  track arrives), or music.file naming one
//   music: { source: mira, mira: { scene: "Flat out", seed: 50, seconds: 170 } }
//                                  Mira's own synthesised score rendered offline (src/audio/score), the
//                                  placeholder and the raw sawtooth option
//   music: { source: elevenlabs, brief: music/brief.json }
//                                  an instrumental from Eleven Music, generated from the week's brief
//
// Every source ends as weeks/<week>/music/track.wav (48 kHz, 24-bit stereo) and an archive folder
// music/archive/<date>-<source>-<id>/ holding the original audio, stems when there are any, the brief and
// the exact request (no key), the service's response metadata and the generation date, ready for an
// album later. An archive is written once per distinct track; re-running a week reuses it.
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, statSync } from 'node:fs'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join, basename, extname } from 'node:path'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { REPO, TOOL } from './paths.mjs'
import { ffmpeg, probe } from './ff.mjs'
import * as eleven from './elevenlabs.mjs'

const execFileP = promisify(execFile)
const AUDIO = /\.(wav|mp3|flac|aiff?|m4a)$/i
const sha = buf => createHash('sha256').update(buf).digest('hex')
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-')

async function toTrackWav(src, dst) {
  await ffmpeg(['-i', src, '-vn', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s24le', dst], { label: 'music to wav' })
}

function findArchive(archiveRoot, digest) {
  if (!existsSync(archiveRoot)) return null
  for (const d of readdirSync(archiveRoot)) {
    const f = join(archiveRoot, d, 'source.json')
    if (existsSync(f) && JSON.parse(readFileSync(f, 'utf8')).sha256 === digest) return join(archiveRoot, d)
  }
  return null
}

function writeArchive(archiveRoot, name, files, meta) {
  const dir = join(archiveRoot, name)
  mkdirSync(dir, { recursive: true })
  for (const [src, as] of files) copyFileSync(src, join(dir, as))
  writeFileSync(join(dir, 'source.json'), JSON.stringify({ archivedAt: new Date().toISOString(), ...meta }, null, 2))
  return dir
}

// --- file ---
async function fromFile(music, paths) {
  let src = music.file ? (music.file.startsWith('/') ? music.file : join(paths.root, music.file)) : null
  if (!src) {
    const candidates = existsSync(paths.music) ? readdirSync(paths.music).filter(f => AUDIO.test(f) && !/^track\.wav$|^mira-score-/.test(f)) : []
    candidates.sort((a, b) => statSync(join(paths.music, b)).mtimeMs - statSync(join(paths.music, a)).mtimeMs)
    if (!candidates.length) throw new Error(`music.source is "file" but ${paths.music} has no WAV, MP3, FLAC or AIFF (track.wav is the output, not an input)`)
    if (candidates.length > 1) console.log(`music: ${candidates.length} audio files in music/; using the newest, ${candidates[0]}. Set music.file to choose.`)
    src = join(paths.music, candidates[0])
  }
  if (!existsSync(src)) throw new Error(`Music file not found: ${src}`)
  const digest = sha(readFileSync(src))
  let archive = findArchive(paths.musicArchive, digest)
  if (!archive) archive = writeArchive(paths.musicArchive, `${stamp()}-file-${digest.slice(0, 8)}`, [[src, `original${extname(src).toLowerCase()}`]], { source: 'file', file: basename(src), sha256: digest, note: music.note ?? null })
  return { src, digest, archive, source: 'file' }
}

// --- mira ---
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)) }); s.on('error', rej) })

/** Render the game's score offline in headless Chromium via a private vite server of this checkout. */
export async function renderMiraScore({ scene = 'Flat out', seed = 50, seconds = 170 }, file) {
  const viteBin = join(REPO, 'node_modules/vite/bin/vite.js')
  if (!existsSync(viteBin)) throw new Error(`music.source "mira" needs the game's dependencies: run npm install at ${REPO} (or link its node_modules to a checkout that has them)`)
  const require = createRequire(join(REPO, 'package.json'))
  const { chromium } = require('playwright-core')
  const port = await freePort(), roomPort = await freePort()
  const env = { ...process.env, MIRA_ROOM_PORT: String(roomPort), MIRA_VITE_CACHE: join(TOOL, '.cache/vite'), BROWSER: 'none' }
  const vite = spawn(process.execPath, [viteBin, '--port', String(port), '--strictPort', '--host', '127.0.0.1', '--config', join(TOOL, 'lib/vite.score.config.mjs')], { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  vite.stdout.on('data', d => { log += d }); vite.stderr.on('data', d => { log += d })
  const stop = () => { if (vite.exitCode == null) vite.kill('SIGTERM') }
  process.once('exit', stop)
  let browser
  try {
    let up = false
    for (let i = 0; i < 120 && !up; i++) {
      if (vite.exitCode != null) throw new Error(`vite exited early:\n${log.slice(-2000)}`)
      try { up = (await fetch(`http://127.0.0.1:${port}/score.html`, { signal: AbortSignal.timeout(2000) })).ok } catch { await new Promise(r => setTimeout(r, 500)) }
    }
    if (!up) throw new Error(`vite did not start on ${port} within 60 s:\n${log.slice(-2000)}`)
    browser = await chromium.launch({ channel: 'chrome', headless: true })
    const page = await browser.newPage()
    await page.goto(`http://127.0.0.1:${port}/score.html`, { timeout: 120000 })
    page.setDefaultTimeout(600000)
    const r = await page.evaluate(async ({ scene, seed, seconds }) => {
      const { renderScene, wav } = await import('/src/audio/score/demo.ts')
      const r = await renderScene(scene, seconds, seed, 48000)
      const bytes = new Uint8Array(wav(r.left, r.right, r.rate))
      let text = ''
      for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768))
      // The arc's section for each second (theme, still, build, climb, release, afterglow) and the
      // loudness envelope: an editor uses them to choose the stretch with a clear rise and a resolved end.
      return { b64: btoa(text), roles: Array.from(r.roles ?? []), envelope: Array.from(r.envelope ?? []), tempo: r.tempo }
    }, { scene, seed, seconds })
    writeFileSync(file, Buffer.from(r.b64, 'base64'))
    writeFileSync(`${file}.arc.json`, JSON.stringify({ scene, seed, seconds, finalTempo: r.tempo, roles: r.roles, envelope: r.envelope }))
  } finally {
    if (browser) await browser.close().catch(() => {})
    stop()
    await new Promise(r => { if (vite.exitCode != null) r(); else { vite.once('exit', r); setTimeout(() => { if (vite.exitCode == null) vite.kill('SIGKILL'); r() }, 5000) } })
  }
}

async function fromMira(music, paths, targetSeconds) {
  const opts = { scene: 'Flat out', seed: 50, seconds: Math.ceil(targetSeconds + 12), ...(music.mira ?? {}) }
  const file = join(paths.music, `mira-score-${opts.scene.replace(/\W+/g, '-').toLowerCase()}-${opts.seed}-${opts.seconds}s.wav`)
  if (!existsSync(file)) {
    console.log(`music: rendering Mira's score offline (${opts.scene}, seed ${opts.seed}, ${opts.seconds} s)`)
    await renderMiraScore(opts, file)
  }
  const digest = sha(readFileSync(file))
  let archive = findArchive(paths.musicArchive, digest)
  if (!archive) archive = writeArchive(paths.musicArchive, `${stamp()}-mira-${digest.slice(0, 8)}`, [[file, 'original.wav']], { source: 'mira', renderer: 'src/audio/score/demo.ts renderScene', ...opts, sha256: digest })
  return { src: file, digest, archive, source: 'mira' }
}

// --- elevenlabs ---
export async function fromElevenLabs(music, paths, targetSeconds, { dryRun = false } = {}) {
  const brief = eleven.loadBrief(music.brief ?? 'music/brief.json', paths.root)
  // music.seed picks one generated candidate (bin/music.mjs): the identical request is found in the
  // archive and reused, so choosing a candidate never calls the service again.
  if (music.seed != null) brief.seed = music.seed
  const req = eleven.buildRequest(brief, brief.targetSeconds ?? targetSeconds)
  if (/^pcm_|^ulaw_|^alaw_/.test(brief.outputFormat)) throw new Error(`outputFormat ${brief.outputFormat}: the docs do not state its channels or sample format; use an mp3_ or opus_ format`)
  const requestDigest = sha(Buffer.from(JSON.stringify(req.body)))
  // Reuse an earlier generation of the identical request (same brief, same edit length).
  if (!music.regenerate && existsSync(paths.musicArchive)) {
    for (const d of readdirSync(paths.musicArchive)) {
      const f = join(paths.musicArchive, d, 'source.json')
      if (!existsSync(f)) continue
      const meta = JSON.parse(readFileSync(f, 'utf8'))
      if (meta.source === 'elevenlabs' && meta.requestSha256 === requestDigest && existsSync(join(paths.musicArchive, d, meta.audioFile))) {
        return { src: join(paths.musicArchive, d, meta.audioFile), digest: meta.sha256, archive: join(paths.musicArchive, d), source: 'elevenlabs' }
      }
    }
  }
  const requestRecord = { endpoint: `${eleven.API}${req.path}`, method: 'POST', query: req.query, body: req.body, sections: req.sections.map(s => ({ name: s.name, bars: s.bars, ms: s.ms })) }
  if (dryRun) {
    const f = join(paths.music, 'elevenlabs-request.dry-run.json')
    writeFileSync(f, JSON.stringify(requestRecord, null, 2))
    throw new Error(`Dry run: the request was written to ${f} and not sent.`)
  }
  const key = await eleven.apiKey()
  console.log(`music: generating with Eleven Music (${brief.model}, ${req.sections.length} sections, ${(req.sections.reduce((s, x) => s + x.ms, 0) / 1000).toFixed(1)} s)`)
  const generatedAt = new Date().toISOString()
  const res = await eleven.compose(req, { key })
  const ext = eleven.extensionFor(res.audioType)
  const digest = sha(res.audio)
  const dir = join(paths.musicArchive, `${stamp()}-elevenlabs-${digest.slice(0, 8)}`)
  mkdirSync(dir, { recursive: true })
  const audioFile = `original.${ext}`
  writeFileSync(join(dir, audioFile), res.audio)
  writeFileSync(join(dir, 'brief.json'), JSON.stringify(brief, null, 2))
  writeFileSync(join(dir, 'request.json'), JSON.stringify(requestRecord, null, 2))
  writeFileSync(join(dir, 'response.json'), JSON.stringify({ status: res.status, headers: res.headers, audioType: res.audioType, metadata: res.metadata, generatedAt }, null, 2))
  let stems = null
  if (brief.stems) {
    console.log('music: separating stems')
    const zip = await eleven.separateStems(res.audio, audioFile, { key, outputFormat: brief.stemsOutputFormat })
    mkdirSync(join(dir, 'stems'), { recursive: true })
    writeFileSync(join(dir, 'stems/stems.zip'), zip)
    await execFileP('unzip', ['-o', '-q', join(dir, 'stems/stems.zip'), '-d', join(dir, 'stems')])
    stems = readdirSync(join(dir, 'stems')).filter(f => f !== 'stems.zip')
  }
  writeFileSync(join(dir, 'source.json'), JSON.stringify({ source: 'elevenlabs', generatedAt, model: brief.model, template: brief.template, lane: brief.lane, sha256: digest, requestSha256: requestDigest, audioFile, stems }, null, 2))
  return { src: join(dir, audioFile), digest, archive: dir, source: 'elevenlabs' }
}

/** Resolve the week's music to music/track.wav. Returns { wav, source, archive, digest, duration }. */
export async function prepareMusic(edit, paths, { targetSeconds, dryRun = false } = {}) {
  const music = edit.music ?? { source: 'mira' }
  const source = music.source ?? 'mira'
  let r
  if (source === 'file') r = await fromFile(music, paths)
  else if (source === 'mira') r = await fromMira(music, paths, targetSeconds)
  else if (source === 'elevenlabs') r = await fromElevenLabs(music, paths, targetSeconds, { dryRun })
  else throw new Error(`music.source must be file, mira or elevenlabs (got ${source})`)
  const wav = join(paths.music, 'track.wav')
  const markerFile = join(paths.music, 'track.json')
  const marker = existsSync(markerFile) ? JSON.parse(readFileSync(markerFile, 'utf8')) : null
  if (!existsSync(wav) || marker?.digest !== r.digest) {
    await toTrackWav(r.src, wav)
    writeFileSync(markerFile, JSON.stringify({ source: r.source, digest: r.digest, from: r.src, archive: r.archive }, null, 2))
  }
  if (!existsSync(join(r.archive, 'track.wav'))) copyFileSync(wav, join(r.archive, 'track.wav'))
  const { duration } = await probe(wav)
  return { ...r, wav, duration }
}
