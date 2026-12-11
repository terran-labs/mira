#!/usr/bin/env node
/**
 * Render the weekly video's titles from a JSON of words and beat times (README.md).
 *
 *   node render.mjs --spec samples/a.json --week <captures/weekly/weeks/2026-W50> --out <dir>/A-letter
 *     [--system A|B|C] [--size 1280x720] [--fps 30]
 *     [--alpha]            also write <out>-alpha.mov: ProRes 4444 with alpha, titles only
 *     [--no-video]         skip the composite MP4
 *     [--stills 2,5.5,9]   stills of the composite at these seconds (<out>-t2.00.png ...)
 *     [--at 2,5.5,9]       render only these moments, each over its background frame (portrait stills)
 *
 * The page (page/systems.js, page/titles.css) poses every element as a pure function of time;
 * Chrome takes each frame as a transparent picture and ffmpeg lays it over the week's footage
 * (the spec's "background" segments from <week>/masters) or writes it with its alpha. Nothing is
 * timed by the wall clock, so a frame renders the same however busy the machine is.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../..')
const FFMPEG = process.env.FFMPEG ?? '/opt/homebrew/bin/ffmpeg'
const FONTS = [['barlow-400-latin', 'Barlow', 400], ['barlow-500-latin', 'Barlow', 500], ['barlow-600-latin', 'Barlow', 600],
  ['barlow-condensed-500-latin', 'Barlow Condensed', 500], ['barlow-condensed-600-latin', 'Barlow Condensed', 600]]

function args(argv) {
  const o = {}
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i].replace(/^--/, '')
    if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) o[k] = true; else o[k] = argv[++i]
  }
  return o
}
const opt = args(process.argv.slice(2))
if (typeof opt.spec !== 'string' || typeof opt.out !== 'string') throw new Error('--spec <file.json> and --out <path prefix> are required')
const spec = JSON.parse(readFileSync(resolve(opt.spec), 'utf8'))
if (opt.system) spec.system = String(opt.system).toUpperCase()
if (typeof opt.size === 'string') { const [w, h] = opt.size.split('x').map(Number); spec.width = w; spec.height = h }
if (opt.fps) spec.fps = Number(opt.fps)
if (!['A', 'B', 'C'].includes(spec.system)) throw new Error('system: A, B or C')
// The copy the owner chose (copy/set3.json, 10 December 2026) fills any line a spec leaves out: an
// opening or end card without words, or a label naming a `feature` instead of giving its `text`.
const copy = JSON.parse(readFileSync(resolve(here, spec.copy ?? 'copy/set3.json'), 'utf8'))
for (const item of spec.items) {
  if (item.kind === 'opening') { item.text ??= copy.opening; item.marker ??= copy.marker }
  if (item.kind === 'label' && item.text === undefined) {
    item.text = copy.features[item.feature]
    if (!item.text) throw new Error(`No line for feature "${item.feature}"; known: ${Object.keys(copy.features).join(', ')}`)
  }
  if (item.kind === 'end') { item.close ??= copy.close; item.small ??= copy.small }
}
if (spec.background?.length && typeof opt.week !== 'string') throw new Error('--week <captures/weekly/weeks/YYYY-Www> is required for a background')
const week = typeof opt.week === 'string' ? resolve(opt.week) : null
const out = resolve(opt.out)
mkdirSync(dirname(out), { recursive: true })

/** The Mira wordmark, read from the game's own source so the titles never drift from it. */
function wordmark() {
  const src = readFileSync(join(repo, 'src/ui/brand/wordmarkPath.ts'), 'utf8')
  const num = (name) => +new RegExp(`export const ${name} = ([\\d.]+)`).exec(src)[1]
  return { width: num('WORDMARK_WIDTH'), height: num('WORDMARK_HEIGHT'), path: /export const WORDMARK_PATH = '([^']+)'/.exec(src)[1] }
}

function pageHtml() {
  const faces = FONTS.map(([file, family, weight]) => `@font-face { font-family: '${family}'; font-weight: ${weight}; src: url('${pathToFileURL(join(repo, 'public/fonts', `${file}.woff2`)).href}') format('woff2'); }`).join('\n')
  return `<!doctype html><html><head><meta charset="utf-8"><style>${faces}</style>
<link rel="stylesheet" href="${pathToFileURL(join(here, 'page/titles.css')).href}"></head>
<body><div id="stage"></div><script>window.WORDMARK = ${JSON.stringify(wordmark())}</script>
<script src="${pathToFileURL(join(here, 'page/systems.js')).href}"></script></body></html>`
}

function ffmpeg(argv) {
  const p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...argv], { stdio: ['pipe', 'ignore', 'pipe'] })
  let err = ''
  p.stderr.on('data', (d) => { err += d })
  p.done = new Promise((ok, fail) => p.on('close', (c) => c === 0 ? ok() : fail(new Error(`ffmpeg ${c}: ${err.slice(0, 600)}`))))
  p.stdin.on('error', () => {})
  return p
}
const write = (p, buf) => new Promise((ok) => { if (p.stdin.write(buf)) ok(); else p.stdin.once('drain', ok) })

/** ffmpeg inputs and filters for the background: each segment cut from its master, scaled to fit. */
function background(segments, W, H, fps) {
  const inputs = [], chains = []
  segments.forEach((s, i) => {
    inputs.push('-ss', String(s.in), '-t', String(s.length), '-i', join(week, s.clip))
    chains.push(`[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=${fps},setsar=1,format=yuv420p[b${i}]`)
  })
  const concat = `${segments.map((_, i) => `[b${i}]`).join('')}concat=n=${segments.length}:v=1:a=0[bg]`
  return { inputs, filter: `${chains.join(';')};${concat}` }
}

const W = spec.width, H = spec.height, fps = spec.fps || 30
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await (await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 })).newPage()
  const dir = mkdtempSync(join(tmpdir(), 'mira-titles-'))
  writeFileSync(join(dir, 'titles.html'), pageHtml())
  await page.goto(pathToFileURL(join(dir, 'titles.html')).href)
  await page.evaluate(async (s) => { await document.fonts.ready; window.build(s) }, spec)
  await page.evaluate(() => document.fonts.ready)
  const shoot = async (t) => { await page.evaluate((x) => window.frameAt(x), t); return page.screenshot({ omitBackground: true, type: 'png' }) }

  if (typeof opt.at === 'string') {
    // Stills only: each moment over the background frame at that moment.
    for (const t of opt.at.split(',').map(Number)) {
      const png = await shoot(t)
      let s = null, start = 0
      for (const seg of spec.background ?? []) { if (t < start + seg.length) { s = seg; break } start += seg.length }
      const file = `${out}-t${t.toFixed(2)}.png`
      const p = s
        ? ffmpeg(['-ss', String(s.in + (t - start)), '-i', join(week, s.clip), '-f', 'image2pipe', '-c:v', 'png', '-i', 'pipe:0',
          '-filter_complex', `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}[bg];[bg][1:v]overlay`, '-frames:v', '1', file])
        : ffmpeg(['-f', 'image2pipe', '-c:v', 'png', '-i', 'pipe:0', '-frames:v', '1', file])
      p.stdin.end(png)
      await p.done
      console.log(file)
    }
  } else {
    const frames = Math.round(spec.duration * fps)
    const sinks = []
    if (!opt['no-video']) {
      const bg = spec.background?.length ? background(spec.background, W, H, fps) : null
      const n = bg ? spec.background.length : 0
      const argv = bg
        ? [...bg.inputs, '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'png', '-i', 'pipe:0',
          '-filter_complex', `${bg.filter};[bg][${n}:v]overlay=format=auto,format=yuv420p[o]`, '-map', '[o]']
        : ['-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'png', '-i', 'pipe:0', '-pix_fmt', 'yuv420p']
      sinks.push(ffmpeg([...argv, '-t', String(spec.duration), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-movflags', '+faststart', `${out}.mp4`]))
    }
    if (opt.alpha) sinks.push(ffmpeg(['-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'png', '-i', 'pipe:0',
      '-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', `${out}-alpha.mov`]))
    for (let i = 0; i < frames; i++) {
      const png = await shoot(i / fps)
      for (const s of sinks) await write(s, png)
    }
    for (const s of sinks) s.stdin.end()
    await Promise.all(sinks.map((s) => s.done))
    if (!opt['no-video']) console.log(`${out}.mp4`)
    if (opt.alpha) console.log(`${out}-alpha.mov`)
    if (typeof opt.stills === 'string' && !opt['no-video']) {
      for (const t of opt.stills.split(',').map(Number)) {
        const file = `${out}-t${t.toFixed(2)}.png`
        await ffmpeg(['-ss', String(t), '-i', `${out}.mp4`, '-frames:v', '1', file]).done
        console.log(file)
      }
    }
  }
} finally {
  await browser.close()
}
