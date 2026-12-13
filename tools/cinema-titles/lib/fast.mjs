// The fast route (README.md, "Segments"): the titles as small alpha clips and stills, only where
// and when something shows, at the size the cut is delivered at, with a manifest that says where
// each goes (apply.mjs lays them on a picture). The page, its layout and its motion are the
// overlay's own.
//
// What was slow (measured 11 December 2026 on this machine at load 70 to 150, 1920x1080): posing a
// frame takes about 12 ms; the screenshot took 1.4 s the old way (Playwright's PNG), 0.2 to 0.35 s
// as a quick PNG straight from Chrome, and its cost follows the pixels drawn. So this route draws
// fewer pixels, fewer times:
//   - nothing where nothing shows: a segment per stretch with titles, cropped to where they sit;
//   - a held picture once: the page says which frames are the same picture (scanLayer), and a
//     picture held for a few frames is one still, shown for its length;
//   - the closing card in two layers: its domain never stops drifting, so it is a small strip of
//     its own (`live`) over the rest (`base`), which is one still once the card has settled;
//   - several frames in one screenshot (a column of panes, cut apart again by ffmpeg), several
//     browsers at once, and a segment already on disk under its key is not made again.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { rendererVersion, writeTilePage } from './page.mjs'
import { partsOf, segmentKey, segmentsOf } from './segments.mjs'

const FFMPEG = process.env.FFMPEG ?? '/opt/homebrew/bin/ffmpeg'
/** Chrome draws no surface taller than this. */
const MAX_COLUMN = 16384

/** How each codec is asked for: ProRes 4444 with alpha (the delivery's own), or QuickTime Animation (lossless, quicker to write, larger). */
const CODECS = {
  prores: ['-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', '-vendor', 'apl0'],
  qtrle: ['-c:v', 'qtrle', '-pix_fmt', 'argb'],
}

function sink(args) {
  const p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['pipe', 'ignore', 'pipe'] })
  let err = ''
  p.stderr.on('data', (d) => { err += d })
  p.stdin.on('error', () => {})
  p.done = new Promise((ok, fail) => p.on('close', (c) => c === 0 ? ok() : fail(new Error(`ffmpeg ${c}: ${err.slice(0, 600)}`))))
  return p
}
const write = (p, buf) => new Promise((ok) => { if (p.stdin.write(buf)) ok(); else p.stdin.once('drain', ok) })
const union = (rects) => {
  const l = Math.min(...rects.map((r) => r[0])), t = Math.min(...rects.map((r) => r[1]))
  return [l, t, Math.max(...rects.map((r) => r[0] + r[2])) - l, Math.max(...rects.map((r) => r[1] + r[3])) - t]
}

/**
 * Render the segments of one size. `items` are the episode's items for this shape (timeline.mjs
 * episodeItems, with the logo). Writes `<name>-<W>x<H>-titles.json` in `outDir` and the parts in
 * `outDir/segments`, and returns the manifest. Options: jobs (browsers at once), tiles (frames per
 * screenshot), codec (prores or qtrle), force (render even when a segment is on disk).
 */
export async function renderSegments({ name, items, grid, width, height, fps, duration, outDir, jobs = 4, tiles = 8, codec = 'prores', force = false, log = console.log }) {
  if (!CODECS[codec]) throw new Error(`codec ${codec}: ${Object.keys(CODECS).join(' or ')}`)
  const t0 = Date.now()
  // Where the time goes, summed over the browsers: getting ready, scanning, posing, the screenshot, waiting on the encoder.
  const spent = { setup: 0, scan: 0, pose: 0, shot: 0, encode: 0 }
  const renderer = rendererVersion()
  const clipDir = join(outDir, 'segments')
  mkdirSync(clipDir, { recursive: true })
  const segments = segmentsOf(items, fps, duration).map((s) => {
    const hash = segmentKey(s, items, { width, height, fps, beat: grid.beat, renderer })
    const stem = `${name}-${width}x${height}-${s.kind.replace(/[^a-z+]/g, '')}-${hash}${codec === 'prores' ? '' : `-${codec}`}`
    return { ...s, hash, stem, record: join(clipDir, `${stem}.json`) }
  })
  // A segment is on disk when its record is, with every part it lists.
  for (const s of segments) {
    if (force || !existsSync(s.record)) continue
    const parts = JSON.parse(readFileSync(s.record, 'utf8')).parts
    if (parts.every((p) => existsSync(join(outDir, p.file)))) s.parts = parts
  }
  const todo = segments.filter((s) => !s.parts)
  // At 4K (>=2160 wide), Chromium drops unrasterized tiles on giant stacked multi-iframe viewports (e.g. 3840x15120),
  // causing alternating blank frames (label flashing). Force K=1 at >=2160 wide so every frame renders on a single viewport.
  const effectiveTiles = width >= 2160 ? 1 : tiles
  const K = Math.max(1, Math.min(effectiveTiles, Math.floor(MAX_COLUMN / height)))
  log(`${width}x${height}: ${segments.length} segments, ${segments.length - todo.length} already on disk, ${todo.length} to render`)
  let shots = 0, drawn = 0

  if (todo.length) {
    const url = writeTilePage(K, width, height)
    const model = { width, height, fps, beat: grid.beat, beats: grid.beats, items }
    // The queue: first a scan of each layer of each segment, which adds that layer's screenshots.
    const queue = []
    let open = 0, failed = null
    for (const s of todo) {
      s.made = []; s.left = 0
      const layers = s.items.some((i) => items[i].kind === 'end') ? ['base', 'live'] : ['base']
      s.left = layers.length
      for (const layer of layers) { queue.push({ scan: true, s, layer }); open++ }
    }
    /** One layer or part of a segment is done; when all are, the segment's record is written. */
    const finish = (s) => {
      if (--s.left > 0) return
      // In the order they are drawn: the whole base layer, then the live one over it.
      s.parts = s.made.sort((a, b) => a.layer.localeCompare(b.layer) || a.start - b.start)
      writeFileSync(s.record, `${JSON.stringify({ parts: s.parts }, null, 1)}\n`)
    }
    /** Hand a finished screenshot to its part's encoder, in order; close the clip after its last one. */
    const deliver = (part, b, png) => {
      part.pending.set(b, png)
      part.chain = part.chain.then(async () => {
        while (part.pending.has(part.next)) {
          const buf = part.pending.get(part.next); part.pending.delete(part.next); part.next++
          if (part.still) { writeFileSync(part.path, buf); continue }
          part.sink ??= sink(['-f', 'image2pipe', '-framerate', `${fps}/${part.k}`, '-c:v', 'png', '-i', 'pipe:0', '-vf', `untile=1x${part.k},setpts=N/(${fps}*TB)`, '-r', String(fps),
            '-frames:v', String(part.frames), ...CODECS[codec], `${part.path}.part.mov`])
          await write(part.sink, buf)
        }
        if (part.next === part.batches && !part.closed) {
          part.closed = true
          if (part.sink) { part.sink.stdin.end(); await part.sink.done; renameSync(`${part.path}.part.mov`, part.path) }
          finish(part.s)
        }
      })
      return part.chain
    }

    const worker = async () => {
      let mark = Date.now()
      const lap = (k) => { const now = Date.now(); spent[k] += now - mark; mark = now }
      const browser = await chromium.launch({ channel: 'chrome', headless: true })
      try {
        const context = await browser.newContext({ viewport: { width, height: height * K }, deviceScaleFactor: 1 })
        const page = await context.newPage()
        await page.goto(url)
        const panes = page.frames().filter((f) => f !== page.mainFrame())
        if (panes.length !== K) throw new Error(`expected ${K} panes in the tile page, found ${panes.length}`)
        await Promise.all(panes.map(async (f) => { await f.waitForFunction(() => typeof window.buildEpisode === 'function'); await f.evaluate(() => window.loadFonts()); await f.evaluate((m) => { window.buildEpisode(m) }, model) }))
        const rects = await panes[0].evaluate(() => window.layerRects())
        const cdp = await context.newCDPSession(page)
        await cdp.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } })
        lap('setup')
        while (open > 0 && !failed) {
          const task = queue.shift()
          if (!task) { await new Promise((ok) => setTimeout(ok, 20)); mark = Date.now(); continue }
          if (task.scan) {
            const { s, layer } = task
            const scan = await panes[0].evaluate(([first, count, rate, which]) => window.scanLayer(first, count, rate, which), [s.first, s.frames, fps, layer])
            const [x, y, w, h] = union(s.items.map((i) => rects[i][layer]).filter(Boolean))
            const k = Math.max(1, Math.min(K, Math.floor(MAX_COLUMN / h)))
            const parts = partsOf(scan)
            s.left += parts.length
            parts.forEach((p, n) => {
              const file = join('segments', `${s.stem}-${layer}${String(n).padStart(2, '0')}.${p.still ? 'png' : 'mov'}`)
              const part = { s, layer, still: p.still, first: p.first, frames: p.frames, rect: [x, y, w, h], k: p.still ? 1 : k, path: join(outDir, file),
                batches: p.still ? 1 : Math.ceil(p.frames / k), next: 0, pending: new Map(), chain: Promise.resolve() }
              s.made.push({ file, kind: s.kind, layer, ...(p.still ? { still: true } : {}), start: +((s.first + p.first) / fps).toFixed(6), duration: +(p.frames / fps).toFixed(6), frames: p.frames, x, y, width: w, height: h, hash: s.hash })
              for (let b = 0; b < part.batches; b++) { queue.push({ part, b }); open++ }
            })
            finish(s); open--
            lap('scan')
            continue
          }
          const { part, b } = task, [x, y, w, h] = part.rect
          await page.evaluate(([cx, cy, cw, ch, n]) => window.crop(cx, cy, cw, ch, n), [x, y, w, h, part.k])
          // Panes past the part's end, in its last screenshot, are posed before the cut: empty, and never written.
          // Wait two animation frames inside each child iframe and one on the host page so layout and GPU rasterization finish before captureScreenshot.
          await Promise.all(panes.slice(0, part.k).map((f, n) => {
            const i = b * part.k + n
            return f.evaluate(([t, which]) => {
              window.poseLayer(t, which)
              return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
            }, [i < part.frames ? (part.s.first + part.first + i) / fps : -1, part.layer])
          }))
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)))
          lap('pose')
          const shot = await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true, clip: { x: 0, y: 0, width: w, height: h * part.k, scale: 1 } })
          shots++; drawn += w * h * part.k
          lap('shot')
          await deliver(part, b, Buffer.from(shot.data, 'base64'))
          open--
          lap('encode')
        }
        await context.close()
      } catch (e) { failed ??= e; throw e } finally { await browser.close() }
    }
    await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, todo.length * 4)) }, worker))
    if (failed) throw failed
  }
  const manifest = { name, width, height, fps, duration, renderer, codec,
    segments: segments.map((s) => ({ kind: s.kind, start: +s.start.toFixed(6), duration: +s.duration.toFixed(6), hash: s.hash })),
    parts: segments.flatMap((s) => s.parts) }
  const manifestPath = join(outDir, `${name}-${width}x${height}-titles.json`)
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 1)}\n`)
  const secs = (Date.now() - t0) / 1000
  const whole = segments.reduce((n, s) => n + s.frames, 0)
  log(`${width}x${height}: ${secs.toFixed(1)} s for ${manifest.parts.length} parts${shots ? `; ${shots} screenshots, ${(drawn / (width * height)).toFixed(0)} frames' worth of pixels for ${todo.reduce((n, s) => n + s.frames, 0)} frames on screen (browser seconds: ${Object.entries(spent).map(([k, v]) => `${k} ${(v / 1000).toFixed(1)}`).join(', ')})` : ''}`)
  log(manifestPath)
  return { manifest, manifestPath, rendered: todo.length, frames: whole, seconds: secs }
}
