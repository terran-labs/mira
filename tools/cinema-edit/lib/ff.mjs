// Small helpers around ffmpeg and ffprobe: run with captured stderr, probe a file, a bounded pool.
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { FFMPEG, FFPROBE } from './paths.mjs'

const execFileP = promisify(execFile)
export const verbose = () => process.env.MIRA_CINEMA_VERBOSE === '1'

/** Run ffmpeg. Resolves with stderr text (ffmpeg writes its reports there). Rejects with the tail on failure. */
export function ffmpeg(args, { label = 'ffmpeg', timeoutS = 3600 } = {}) {
  const full = ['-hide_banner', '-nostdin', '-y', ...args]
  if (verbose()) console.log(`[${label}] ffmpeg ${full.map(a => /\s/.test(a) ? JSON.stringify(a) : a).join(' ')}`)
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG, full, { stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    const timer = setTimeout(() => { child.kill('SIGTERM'); err += `\n[timeout after ${timeoutS} s]` }, timeoutS * 1000)
    child.stderr.on('data', d => { err += d; if (err.length > 4e6) err = err.slice(-2e6) })
    child.on('error', e => { clearTimeout(timer); reject(e) })
    child.on('close', code => {
      clearTimeout(timer)
      if (code === 0) resolve(err)
      else reject(new Error(`${label}: ffmpeg exited ${code}\n${err.split('\n').slice(-25).join('\n')}`))
    })
  })
}

export async function probe(file) {
  const { stdout } = await execFileP(FFPROBE, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], { maxBuffer: 1 << 24 })
  const j = JSON.parse(stdout)
  const v = j.streams.find(s => s.codec_type === 'video')
  const a = j.streams.find(s => s.codec_type === 'audio')
  const rate = r => { if (!r) return 0; const [n, d] = r.split('/').map(Number); return d ? n / d : n }
  return {
    duration: +j.format.duration || 0,
    video: v && { width: v.width, height: v.height, fps: rate(v.avg_frame_rate || v.r_frame_rate), codec: v.codec_name, profile: v.profile, pixFmt: v.pix_fmt, colorPrimaries: v.color_primaries, colorTransfer: v.color_transfer, colorSpace: v.color_space, colorRange: v.color_range, bitRate: +v.bit_rate || +j.format.bit_rate || 0 },
    audio: a && { codec: a.codec_name, sampleRate: +a.sample_rate, channels: a.channels },
    size: +j.format.size || 0,
  }
}

/** Run async jobs with at most `limit` at once, keeping order of results. */
export async function pool(items, limit, fn) {
  const results = new Array(items.length)
  let next = 0
  const worker = async () => { while (next < items.length) { const i = next++; results[i] = await fn(items[i], i) } }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

/** Seconds as an ffmpeg-safe decimal string. */
export const sec = x => (Math.round(x * 1e6) / 1e6).toFixed(6)
