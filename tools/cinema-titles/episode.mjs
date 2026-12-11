#!/usr/bin/env node
/**
 * The weekly video's titles from one episode JSON (README.md): ProRes 4444 overlays with alpha at
 * 3840x2160 and 2160x3840 covering the whole cut, and a quick composited preview of each.
 *
 *   node episode.mjs --episode <week>/titles/episode.json
 *     [--media <media folder>]   default $MIRA_MEDIA, else ~/dev/Mira-media
 *     [--out <dir>]              default <week>/titles/final
 *     [--formats 16x9,9x16]      which deliveries
 *     [--preview-only]           previews, no 4K overlays
 *     [--no-preview]             overlays only
 *     [--range 12,16]            only this stretch of the cut (seconds), for checks
 *
 * The fast route, for titling a cut (README.md, "Segments"): one alpha clip per stretch with titles
 * on screen, at the cut's own size, and a manifest for apply.mjs. Clips already on disk are kept.
 *
 *   node episode.mjs --episode <week>/titles/episode.json --segments --size 1920x1080
 *     [--size WxH]               the cut's size; without it, each of --formats at its delivery size
 *     [--jobs 4]                 browsers at once
 *     [--tiles 8]                frames per screenshot
 *     [--codec prores|qtrle]     ProRes 4444 with alpha, or QuickTime Animation
 *     [--force]                  render even where a clip is on disk
 *
 * Paths inside the JSON are relative to the week folder (the JSON's own `week`, under the media
 * folder). The overlays start at the cut's 0 and last its `duration`: lay each over its delivery
 * at 0 with no offset.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { beatGrid, episodeItems, parseLyrics, readWordTimings, sungLines } from './lib/timeline.mjs'
import { writePage } from './lib/page.mjs'
import { renderSegments } from './lib/fast.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const FFMPEG = process.env.FFMPEG ?? '/opt/homebrew/bin/ffmpeg'
const FORMATS = { '16x9': { name: '16x9', width: 3840, height: 2160, preview: [1280, 720] }, '9x16': { name: '9x16', width: 2160, height: 3840, preview: [720, 1280] } }

const argv = process.argv.slice(2), opt = {}
for (let i = 0; i < argv.length; i++) { const k = argv[i].replace(/^--/, ''); if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) opt[k] = true; else opt[k] = argv[++i] }
if (typeof opt.episode !== 'string') throw new Error('--episode <episode.json> is required')
const epPath = resolve(opt.episode)
const ep = JSON.parse(readFileSync(epPath, 'utf8'))
const media = resolve(typeof opt.media === 'string' ? opt.media : process.env.MIRA_MEDIA ?? join(homedir(), 'dev', 'Mira-media'))
const week = ep.week ? join(media, ep.week) : dirname(epPath)
const at = (p) => resolve(week, p)
const outDir = resolve(typeof opt.out === 'string' ? opt.out : join(week, 'titles', 'final'))
mkdirSync(outDir, { recursive: true })
const name = ep.name ?? 'episode'
const formats = String(typeof opt.formats === 'string' ? opt.formats : Object.keys(FORMATS).join(',')).split(',').map((f) => FORMATS[f] ?? (() => { throw new Error(`format ${f}: 16x9 or 9x16`) })())
const range = typeof opt.range === 'string' ? opt.range.split(',').map(Number) : [0, ep.duration]
if (!(ep.duration > 0)) throw new Error('duration: the cut\'s length in seconds')

// --- the timeline -------------------------------------------------------------------------------
const copy = JSON.parse(readFileSync(resolve(here, ep.copy ?? 'copy/set3.json'), 'utf8'))
const analysis = ep.music?.analysis ? JSON.parse(readFileSync(at(ep.music.analysis), 'utf8')) : null
const grid = beatGrid(ep.music ?? {}, analysis, ep.duration)
let lyrics = null
if ((ep.mode ?? 'titles') === 'sung') {
  if (!ep.lyrics?.text) throw new Error('sung mode needs lyrics.text: the editor\'s lyrics file')
  const sections = parseLyrics(readFileSync(at(ep.lyrics.text), 'utf8'))
  const only = ep.lyrics.sections
  const picked = only ? sections.filter((s) => only.includes(s.name)) : sections
  let timings = []
  if (ep.lyrics.timings && existsSync(at(ep.lyrics.timings))) timings = readWordTimings(JSON.parse(readFileSync(at(ep.lyrics.timings), 'utf8')))
  else if (ep.lyrics.timings) console.log(`no word timings at ${ep.lyrics.timings}: every line falls back to its section start`)
  lyrics = sungLines(picked, timings, grid, ep.lyrics.offset ?? 0).filter((l) => l.out > 0 && l.in < ep.duration)
  const fallback = lyrics.filter((l) => !l.timed).length
  console.log(`sung lines: ${lyrics.length}, ${lyrics.length - fallback} with word timings, ${fallback} at their section start`)
}

// The owner's mark for the closing card, lower left: his falcon with the AF letters (his choice,
// 11 December 2026), his own file, kept in the media folder's brand directory (brand/SOURCE.txt
// says where it came from), never in this repository. Its shapes are used exactly as the file
// draws them: the page paints through the file as a mask, so the mark takes the credit's own gray.
// end.logo names another SVG (relative to the media folder) or false to leave it off. Absent: a
// warning, and the card goes without it.
let logo = null
if (ep.end !== false && ep.end?.logo !== false) {
  const file = resolve(media, ep.end?.logo ?? 'brand/cutline-vantage-closer-snow.svg')
  if (!existsSync(file)) console.log(`warning: no logo at ${file}: the closing card goes without it`)
  else {
    const svg = readFileSync(file)
    const box = /viewBox="([^"]+)"/.exec(svg.toString('utf8'))?.[1].trim().split(/[\s,]+/).map(Number)
    if (box?.length === 4 && box[2] > 0 && box[3] > 0) logo = { src: `data:image/svg+xml;base64,${svg.toString('base64')}`, aspect: box[2] / box[3] }
    else console.log(`warning: ${file} is not an SVG with a viewBox: the closing card goes without it`)
  }
}

// The fast route: segments and a manifest, then done.
if (opt.segments) {
  let sizes = formats.map((f) => ({ format: f, width: f.width, height: f.height }))
  if (typeof opt.size === 'string') {
    const m = /^(\d+)x(\d+)$/.exec(opt.size)
    if (!m) throw new Error('--size WxH, for example 1920x1080')
    // The placement requests (anchor, avoid) are the wide ones for any frame at least as wide as it is tall.
    sizes = [{ format: +m[1] >= +m[2] ? FORMATS['16x9'] : FORMATS['9x16'], width: +m[1], height: +m[2] }]
  }
  for (const size of sizes) {
    const items = episodeItems(ep, copy, grid, size.format, lyrics).map((i) => i.kind === 'end' ? { ...i, logo } : i)
    await renderSegments({ name, items, grid, width: size.width, height: size.height, fps: ep.fps ?? 60, duration: ep.duration, outDir,
      jobs: +(opt.jobs ?? 4), tiles: +(opt.tiles ?? 8), codec: typeof opt.codec === 'string' ? opt.codec : 'prores', force: Boolean(opt.force) })
  }
  process.exit(0)
}

// --- rendering ----------------------------------------------------------------------------------
const pageUrl = writePage()

function ffmpeg(args) {
  const p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['pipe', 'ignore', 'pipe'] })
  let err = ''
  p.stderr.on('data', (d) => { err += d })
  p.stdin.on('error', () => {})
  p.done = new Promise((ok, fail) => p.on('close', (c) => c === 0 ? ok() : fail(new Error(`ffmpeg ${c}: ${err.slice(0, 600)}`))))
  return p
}
const write = (p, buf) => new Promise((ok) => { if (p.stdin.write(buf)) ok(); else p.stdin.once('drain', ok) })

/** Background for a preview: the episode's preview segments for this format, cut from the week's footage. */
function background(segments, W, H, fps) {
  const inputs = [], chains = []
  segments.forEach((s, i) => {
    inputs.push('-ss', String(s.in ?? 0), '-t', String(s.length), '-i', at(s.clip))
    // A clip shorter than its segment holds its last frame, so the next one starts where the episode says.
    chains.push(`[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=${fps},setsar=1,format=yuv420p,tpad=stop_mode=clone:stop_duration=${s.length},trim=duration=${s.length},setpts=PTS-STARTPTS[b${i}]`)
  })
  return { inputs, filter: `${chains.join(';')};${segments.map((_, i) => `[b${i}]`).join('')}concat=n=${segments.length}:v=1:a=0[bg]` }
}

const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  for (const format of formats) {
    const items = episodeItems(ep, copy, grid, format, lyrics).map((i) => i.kind === 'end' ? { ...i, logo } : i)
    const jobs = []
    if (!opt['preview-only']) jobs.push({ kind: 'overlay', W: format.width, H: format.height, fps: ep.fps ?? 60 })
    if (!opt['no-preview']) jobs.push({ kind: 'preview', W: format.preview[0], H: format.preview[1], fps: 30 })
    for (const job of jobs) {
      const page = await (await browser.newContext({ viewport: { width: job.W, height: job.H }, deviceScaleFactor: 1 })).newPage()
      await page.goto(pageUrl)
      await page.evaluate(() => window.loadFonts())
      const placed = await page.evaluate((m) => window.buildEpisode(m), { width: job.W, height: job.H, fps: job.fps, beat: grid.beat, beats: grid.beats, items })
      if (job.kind === 'preview') console.log(`${format.name} placement: ${placed.map((p) => `${p.kind} ${p.anchor}`).join(', ')}`)
      for (const p of placed) if (p.credits && job.kind === 'preview') console.log(`${format.name} credits: ${p.credits}${p.creditsClear ? '' : ' (warning: they touch the centre of the card)'}`)
      for (const p of placed) if (!p.orphanFree) console.log(`warning (${format.name}): could not keep "${p.rows.flat().join(' ')}" free of a lone word within its rows: ${p.rows.map((r) => r.join(' ')).join(' / ')}`)
      const first = Math.round(range[0] * job.fps), last = Math.round(Math.min(range[1], ep.duration) * job.fps)
      const file = join(outDir, `${name}-${format.name}${job.kind === 'overlay' ? '-alpha.mov' : '-preview.mp4'}`)
      let sink
      if (job.kind === 'overlay') {
        sink = ffmpeg(['-f', 'image2pipe', '-framerate', String(job.fps), '-c:v', 'png', '-i', 'pipe:0', '-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', '-vendor', 'apl0', file])
      } else {
        const segs = ep.preview?.[format.name]
        if (!segs?.length) throw new Error(`preview.${format.name}: background segments for the preview`)
        const bg = background(segs, job.W, job.H, job.fps)
        sink = ffmpeg([...bg.inputs, '-f', 'image2pipe', '-framerate', String(job.fps), '-c:v', 'png', '-i', 'pipe:0',
          '-filter_complex', `${bg.filter};[bg]trim=start=${range[0]},setpts=PTS-STARTPTS[bt];[bt][${segs.length}:v]overlay=format=auto,format=yuv420p[o]`, '-map', '[o]',
          '-t', String(last / job.fps - range[0]), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-movflags', '+faststart', file])
      }
      let blank = null
      for (let i = first; i < last; i++) {
        const shown = await page.evaluate((t) => window.frameAt(t), i / job.fps)
        let png
        if (shown) png = await page.screenshot({ omitBackground: true, type: 'png' })
        else png = blank ??= await page.screenshot({ omitBackground: true, type: 'png' })
        await write(sink, png)
      }
      sink.stdin.end()
      await sink.done
      await page.context().close()
      console.log(file)
    }
  }
} finally {
  await browser.close()
}
