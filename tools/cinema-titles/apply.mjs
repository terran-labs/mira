#!/usr/bin/env node
/**
 * Lay an episode's title segments (episode.mjs --segments) on a finished picture, each part at its
 * own time and place, so a cut can be titled or titled again without the full conform.
 *
 *   node apply.mjs --base cut.mp4 --manifest <out>/<name>-1920x1080-titles.json --out titled.mp4
 *     [--crf 16] [--preset medium]   the H.264 picture written; the sound is copied
 *     [--range 100,111]              only this stretch of the cut (seconds), for a check
 *     [--print]                      print the ffmpeg command and do nothing
 *
 * The manifest lists `parts`: a clip with alpha or a still (`still: true`, a PNG held for its
 * `duration`), each with `start` in seconds of the cut and `x`, `y` in pixels of the manifest's
 * `width` by `height`. A base of another size takes the parts scaled to it. Parts are laid in the
 * manifest's order, which within a segment is the order they are drawn in (base, then live).
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const FFMPEG = process.env.FFMPEG ?? '/opt/homebrew/bin/ffmpeg'
const argv = process.argv.slice(2), opt = {}
for (let i = 0; i < argv.length; i++) { const k = argv[i].replace(/^--/, ''); if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) opt[k] = true; else opt[k] = argv[++i] }
for (const k of ['base', 'manifest', 'out']) if (typeof opt[k] !== 'string') throw new Error(`--${k} is required`)
const manifestPath = resolve(opt.manifest), manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
const [from, to] = typeof opt.range === 'string' ? opt.range.split(',').map(Number) : [0, Infinity]

/** The ffmpeg arguments that lay `manifest`'s parts on `base` (a picture `baseWidth` wide). Exported in spirit: --print shows them. */
function command(base, baseWidth) {
  const scale = baseWidth / manifest.width
  const parts = manifest.parts.filter((p) => p.start < to && p.start + p.duration > from)
  const inputs = ['-i', base], filters = []
  let last = '0:v'
  parts.forEach((p, i) => {
    const file = resolve(dirname(manifestPath), p.file)
    // A still is held for its length; a clip plays from its start. Either way its first frame lands at `start`.
    if (p.still) inputs.push('-loop', '1', '-framerate', String(manifest.fps), '-t', String(p.duration), '-itsoffset', String(p.start), '-i', file)
    else inputs.push('-itsoffset', String(p.start), '-i', file)
    const n = i + 1, end = p.start + p.duration
    let src = `${n}:v`
    if (scale !== 1) { filters.push(`[${src}]scale=iw*${scale}:ih*${scale}:flags=lanczos[s${n}]`); src = `s${n}` }
    filters.push(`[${last}][${src}]overlay=x=${Math.round(p.x * scale)}:y=${Math.round(p.y * scale)}:eof_action=pass:format=auto:enable='between(t,${p.start},${(end - 0.5 / manifest.fps).toFixed(6)})'[v${n}]`)
    last = `v${n}`
  })
  if (!parts.length) filters.push('[0:v]null[v0]')
  const span = Number.isFinite(to) ? ['-ss', String(from), '-to', String(to)] : from > 0 ? ['-ss', String(from)] : []
  return ['-hide_banner', '-loglevel', 'error', '-y', ...inputs, '-filter_complex', filters.join(';'), '-map', `[${parts.length ? last : 'v0'}]`, '-map', '0:a?', ...span,
    '-c:v', 'libx264', '-preset', String(opt.preset ?? 'medium'), '-crf', String(opt.crf ?? 16), '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', resolve(opt.out)]
}

const probe = execFileSync(FFMPEG.replace(/ffmpeg$/, 'ffprobe'), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width', '-of', 'csv=p=0', resolve(opt.base)], { timeout: 60000 })
const args = command(resolve(opt.base), +String(probe).trim())
if (opt.print) console.log([FFMPEG, ...args].map((a) => /[^\w./:=+-]/.test(a) ? `'${a}'` : a).join(' '))
else {
  const t0 = Date.now()
  const r = spawnSync(FFMPEG, args, { stdio: ['ignore', 'inherit', 'inherit'] })
  if (r.status !== 0) process.exit(r.status ?? 1)
  console.log(`${resolve(opt.out)} (${manifest.parts.length} parts, ${((Date.now() - t0) / 1000).toFixed(1)} s)`)
}
