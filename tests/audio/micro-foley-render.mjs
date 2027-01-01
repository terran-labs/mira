/**
 * OfflineAudioContext comparison renderer for #1355 procedural Web Audio micro-foley and
 * planetary ambient micro-beds (runs in real headless Chrome via Vite dev server on Nexus).
 *
 * Renders six stereo 48 kHz segments:
 *   1. Snow crunch (Glacial/Alpine, speed ramp + mild slip)
 *   2. Dry sand & regolith hiss (Desert/Mars)
 *   3. Volcanic gravel crackle (Fire, speed + slip burst)
 *   4. Wet shore / mud squelch (Mire/Tropic)
 *   5. Glacial wind gusts + distant ice creaks (seeded ambient bed)
 *   6. Volcanic wind + lava ember crackle (seeded ambient bed)
 *
 * Verifies zero NaN/non-finite samples and clean headroom (<= -6 dBFS) on every segment,
 * writes WAV + metrics JSON, and optionally encodes an H.264+AAC showcase MP4 when ffmpeg
 * is available on PATH.
 */
import { chromium } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

const origin = process.argv[2] ?? 'http://127.0.0.1:5193'
const outDir = process.env.MICRO_FOLEY_RENDER_DIR ?? 'tests/audio/artifacts/micro-foley-1355'
const chromeExec = process.env.CHROME_EXEC
const rate = 48000

const launchOpts = chromeExec
  ? { executablePath: chromeExec, headless: true, args: ['--no-sandbox'] }
  : { channel: 'chrome', headless: true }

const browser = await chromium.launch(launchOpts)
try {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  await page.route('**/micro-foley-render', route =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body>Micro-foley OfflineAudioContext render</body></html>' }),
  )
  await page.goto(`${origin}/micro-foley-render`)

  const rendered = await page.evaluate(async ({ rate }) => {
    const { noiseBuffer } = await import('/src/audio/Engine.ts')
    const { SurfaceMicroFoley } = await import('/src/audio/SurfaceMicroFoley.ts')
    const { PlanetaryMicroBeds } = await import('/src/audio/PlanetaryMicroBeds.ts')

    const packStereo = (left, right) => {
      const interleaved = new Float32Array(left.length * 2)
      for (let i = 0; i < left.length; i++) {
        interleaved[i * 2] = left[i]
        interleaved[i * 2 + 1] = right[i]
      }
      const u8 = new Uint8Array(interleaved.buffer)
      let s = ''
      for (let i = 0; i < u8.length; i += 32768) s += String.fromCharCode(...u8.subarray(i, i + 32768))
      return btoa(s)
    }

    const renderSeg = async (seconds, schedule) => {
      const ctx = new OfflineAudioContext(2, Math.round(rate * seconds), rate)
      const tasks = schedule(ctx) ?? []
      const buf = await ctx.startRendering()
      await Promise.all(tasks)
      return packStereo(buf.getChannelData(0), buf.getChannelData(1))
    }

    const surfaceSegment = (surface, seconds = 3.0) =>
      renderSeg(seconds, ctx => {
        const foley = new SurfaceMicroFoley(ctx, ctx.destination)
        const steps = Math.floor(seconds / 0.05)
        const tasks = []
        for (let i = 0; i <= steps; i++) {
          const t = Math.max(0.002, i * 0.05)
          const u = i / steps
          const speed = 4 + 22 * Math.sin(Math.PI * u)
          const slide = u > 0.42 && u < 0.78 ? 6.5 * Math.sin(Math.PI * ((u - 0.42) / 0.36)) : 0.6
          tasks.push(
            ctx.suspend(t).then(() => {
              foley.update({
                surface,
                speed,
                slide,
                rollingContact: 1,
                airborne: false,
                submerged: 0,
                transmission: 1,
                enabled: i < steps,
                level: 0.85,
              }, t)
              if (i === steps) foley.dispose()
              return ctx.resume()
            }).catch(() => {}),
          )
        }
        return tasks
      })

    const ambientSegment = (biome, wind, lavaProximity, seed, seconds = 4.0) =>
      renderSeg(seconds, ctx => {
        const noise = noiseBuffer(ctx)
        const beds = new PlanetaryMicroBeds(ctx, ctx.destination, noise, seed)
        const steps = Math.floor(seconds / 0.1)
        const tasks = []
        for (let i = 0; i <= steps; i++) {
          const t = Math.max(0.002, i * 0.1)
          const gust = Math.max(0.15, Math.min(1, wind + 0.25 * Math.sin(t * 1.4)))
          tasks.push(
            ctx.suspend(t).then(() => {
              beds.update({
                biome,
                wind: gust,
                lavaProximity,
                submerged: 0,
                transmission: 1,
                windAtten: 1,
                enabled: i < steps,
                level: 0.9,
                density: 1.6,
              }, t)
              if (i === steps) beds.dispose()
              return ctx.resume()
            }).catch(() => {}),
          )
        }
        return tasks
      })

    const segments = [
      { id: 'snow-crunch', label: '1. Glacial/Alpine Snow Crunch', data: await surfaceSegment('snow', 3.0) },
      { id: 'sand-hiss', label: '2. Desert/Mars Sand & Regolith Hiss', data: await surfaceSegment('sand', 3.0) },
      { id: 'volcanic-gravel', label: '3. Fire Volcanic Gravel Crackle', data: await surfaceSegment('rock', 3.0) },
      { id: 'wet-shore-mud', label: '4. Mire/Tropic Wet Shore Squelch', data: await surfaceSegment('mud', 3.0) },
      { id: 'glacial-ambience', label: '5. Glacial Wind Gusts + Ice Creaks', data: await ambientSegment('ice', 0.65, 0, 1355, 4.0) },
      { id: 'fire-ambience', label: '6. Volcanic Wind + Lava Ember Crackle', data: await ambientSegment('volcanic', 0.45, 0.85, 2710, 4.0) },
    ]
    return segments
  }, { rate })

  const fft = (re, im) => {
    const n = re.length
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1
      for (; j & bit; bit >>= 1) j ^= bit
      j ^= bit
      if (i < j) {
        ;[re[i], re[j]] = [re[j], re[i]]
        ;[im[i], im[j]] = [im[j], im[i]]
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const a = -2 * Math.PI / len
      for (let i = 0; i < n; i += len) {
        for (let k = 0; k < len / 2; k++) {
          const c = Math.cos(a * k), s = Math.sin(a * k)
          const xr = re[i + k + len / 2] * c - im[i + k + len / 2] * s
          const xi = re[i + k + len / 2] * s + im[i + k + len / 2] * c
          re[i + k + len / 2] = re[i + k] - xr
          im[i + k + len / 2] = im[i + k] - xi
          re[i + k] += xr
          im[i + k] += xi
        }
      }
    }
  }

  const db = v => (v > 0 ? +(20 * Math.log10(v)).toFixed(2) : -Infinity)
  const analyseStereo = interleaved => {
    let peak = 0, sumSq = 0, nonFinite = 0
    const frames = interleaved.length / 2
    const mono = new Float32Array(frames)
    for (let i = 0; i < frames; i++) {
      const l = interleaved[i * 2], r = interleaved[i * 2 + 1]
      if (!Number.isFinite(l) || !Number.isFinite(r)) { nonFinite++; continue }
      peak = Math.max(peak, Math.abs(l), Math.abs(r))
      const m = 0.5 * (l + r)
      mono[i] = m
      sumSq += 0.5 * (l * l + r * r)
    }
    const N = 4096
    const power = new Float64Array(N / 2)
    for (let at = 0; at + N <= frames; at += N / 2) {
      const re = new Float64Array(N), im = new Float64Array(N)
      for (let i = 0; i < N; i++) re[i] = mono[at + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N))
      fft(re, im)
      for (let k = 0; k < N / 2; k++) power[k] += re[k] * re[k] + im[k] * im[k]
    }
    let total = 0, weighted = 0
    for (let k = 1; k < N / 2; k++) {
      const hz = (k * rate) / N
      total += power[k]
      weighted += hz * power[k]
    }
    const centroidHz = total > 0 ? Math.round(weighted / total) : 0
    return {
      seconds: +(frames / rate).toFixed(2),
      nonFinite,
      peak: +peak.toFixed(4),
      peakDbfs: db(peak),
      rmsDbfs: db(Math.sqrt(sumSq / Math.max(1, frames))),
      centroidHz,
    }
  }

  const writeStereoWav = interleaved => {
    const dataBytes = interleaved.length * 2
    const buf = Buffer.alloc(44 + dataBytes)
    buf.write('RIFF', 0)
    buf.writeUInt32LE(36 + dataBytes, 4)
    buf.write('WAVEfmt ', 8)
    buf.writeUInt32LE(16, 16)
    buf.writeUInt16LE(1, 20) // PCM
    buf.writeUInt16LE(2, 22) // stereo
    buf.writeUInt32LE(rate, 24)
    buf.writeUInt32LE(rate * 4, 28)
    buf.writeUInt16LE(4, 32)
    buf.writeUInt16LE(16, 34)
    buf.write('data', 36)
    buf.writeUInt32LE(dataBytes, 40)
    for (let i = 0; i < interleaved.length; i++) {
      const clamped = Math.max(-1, Math.min(1, Number.isFinite(interleaved[i]) ? interleaved[i] : 0))
      buf.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2)
    }
    return buf
  }

  await mkdir(outDir, { recursive: true })
  const gap = new Float32Array(Math.round(rate * 0.35) * 2)
  const parts = []
  const metrics = []
  let cursorSec = 0

  for (const seg of rendered) {
    const raw = Buffer.from(seg.data, 'base64')
    const samples = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4)
    const st = analyseStereo(samples)
    metrics.push({ id: seg.id, label: seg.label, startSec: +cursorSec.toFixed(2), ...st })
    await writeFile(path.join(outDir, `${seg.id}.wav`), writeStereoWav(samples))
    parts.push(samples, gap)
    cursorSec += st.seconds + 0.35
    if (st.nonFinite > 0) errors.push(`${seg.id}: ${st.nonFinite} non-finite samples`)
    if (!(st.peakDbfs <= -6.0)) errors.push(`${seg.id}: peak ${st.peakDbfs} dBFS exceeds -6.0 dBFS headroom cap`)
    if (!(st.peak > 0.002)) errors.push(`${seg.id}: unexpectedly silent (peak ${st.peak})`)
  }

  const totalLen = parts.reduce((n, p) => n + p.length, 0)
  const master = new Float32Array(totalLen)
  let off = 0
  for (const p of parts) { master.set(p, off); off += p.length }
  const masterStats = analyseStereo(master)
  const masterWav = path.join(outDir, 'mira-1355-micro-foley-demo.wav')
  await writeFile(masterWav, writeStereoWav(master))

  const report = { rate, master: masterStats, segments: metrics }
  await writeFile(path.join(outDir, 'metrics.json'), JSON.stringify(report, null, 2))

  console.log('=== #1355 OfflineAudioContext Metrics ===')
  for (const m of metrics) {
    console.log(`${m.id.padEnd(18)} peak ${String(m.peakDbfs).padStart(7)} dBFS | rms ${String(m.rmsDbfs).padStart(7)} dBFS | centroid ${String(m.centroidHz).padStart(5)} Hz | nonFinite ${m.nonFinite}`)
  }
  console.log(`MASTER             peak ${String(masterStats.peakDbfs).padStart(7)} dBFS | rms ${String(masterStats.rmsDbfs).padStart(7)} dBFS | len ${masterStats.seconds}s | nonFinite ${masterStats.nonFinite}`)

  // Render an H.264 + AAC showcase MP4 with live stereo waveform visualization.
  const mp4Path = path.join(outDir, 'mira-1355-micro-foley-demo.mp4')
  execFileSync('ffmpeg', [
    '-y',
    '-i', masterWav,
    '-filter_complex',
    '[0:a]showwaves=s=1280x560:mode=cline:rate=30:colors=0x56c2ff|0xff9442:scale=sqrt,pad=1280:720:0:80:0x0b0f16[v]',
    '-map', '[v]',
    '-map', '0:a',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-crf', '22',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-movflags', '+faststart',
    mp4Path,
  ], { stdio: 'pipe' })
  console.log('ENCODED MP4:', mp4Path)

  if (errors.length > 0) {
    console.error('RENDER ERRORS:', errors)
    process.exitCode = 1
  }
} finally {
  await browser.close()
}
