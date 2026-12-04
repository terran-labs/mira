// Renders what a player hears driving at a world's landmark (src/audio/landmarkVoice.ts) offline,
// to WAV files, with a table of loudness against distance. A capture for review, not a check.
// Generated audio only: the real voice and the real answer (src/world/terrain/landmarkResonance.ts)
// run in real Chromium on an OfflineAudioContext, stepped every 1024 samples (about 23 ms).
//
//   (a dev server of this worktree)  node tools/landmark-voice-render.mjs http://127.0.0.1:<port>/ <out dir>
//
// Each biome: 3 s parked 300 m out, then a buggy's 22 m/s straight through the landmark's core
// (passing 6 m to one side of its centre) to 80 m beyond, then 4 s parked. Plus one walk: 5 m/s
// from 100 m into the core and 8 s standing in it. The chord goes through the World ambience bus
// (0.45) and the master (0.8) at their defaults; the game's limiter and other voices are not in it.
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'

const origin = (process.argv[2] ?? 'http://127.0.0.1:5188').replace(/\/+$/, '')
const out = process.argv[3] ?? '/tmp/pico/monolith-resonance'
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('landmark-voice-render: deadline reached, giving up'); process.exit(2) }, 8 * 60 * 1000).unref()

const RUNS = [
  { label: 'volcanic-drive', kind: 0, seed: 1201, from: -300, to: 80, speed: 22, before: 3, after: 4 },
  { label: 'archipelago-drive', kind: 3, seed: 3307, from: -300, to: 80, speed: 22, before: 3, after: 4 },
  { label: 'moon-drive', kind: 7, seed: 7719, from: -300, to: 80, speed: 22, before: 3, after: 4 },
  { label: 'volcanic-walk-and-stand', kind: 0, seed: 1201, from: -100, to: 0, speed: 5, before: 1, after: 8 },
]

function wav(base64, channels, rate) {
  const pcm = Buffer.from(base64, 'base64'), header = Buffer.alloc(44)
  header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8)
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * channels * 2, 28); header.writeUInt16LE(channels * 2, 32); header.writeUInt16LE(16, 34)
  header.write('data', 36); header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const summary = {}
try {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  await page.route('**/landmark-voice-test', route => route.fulfill({ contentType: 'text/html', body: '<html><body>Landmark voice render</body></html>' }))
  await page.goto(`${origin}/landmark-voice-test`)
  for (const run of RUNS) {
    const r = await page.evaluate(async run => {
      const { LandmarkVoice } = await import('/src/audio/landmarkVoice.ts')
      const { landmarkResonance, stepResonance } = await import('/src/world/terrain/landmarkResonance.ts')
      const RATE = 44100, BLOCK = 1024, dt = BLOCK / RATE
      const drive = (run.to - run.from) / run.speed, seconds = run.before + drive + run.after
      const frames = Math.ceil(seconds * RATE / BLOCK) * BLOCK
      const context = new OfflineAudioContext(2, frames, RATE)
      const master = context.createGain(); master.gain.value = 0.8; master.connect(context.destination)
      const world = context.createGain(); world.gain.value = 0.45; world.connect(master)
      const voice = new LandmarkVoice(context, world)
      const s = Object.assign(landmarkResonance, { active: true, kind: run.kind, seed: run.seed, radius: 15, x: 0, y: 4, z: 0, swell: 0, speed: 0, clock: 0, effect: 1 })
      const last = { x: 0, y: 0, z: 0, set: false }
      // Driving toward +z: the camera faces +z, half a turn about y.
      const rotation = { x: 0, y: 1, z: 0, w: 0 }
      const trace = []
      const at = t => run.from + run.speed * Math.min(drive, Math.max(0, t - run.before))
      const tick = t => {
        const pos = { x: 6, y: 5, z: at(t) }
        stepResonance(s, dt, pos.x, pos.y, pos.z, last)
        const mix = voice.update(s, pos, rotation, true)
        trace.push({ t, distance: s.distance, swell: s.swell, gain: mix.gain, shimmer: mix.shimmer, cutoff: mix.cutoff, pan: mix.pan })
      }
      tick(0)
      for (let i = 1; i * BLOCK < frames; i++) {
        const t = i * BLOCK / RATE
        context.suspend(t).then(() => { tick(t); context.resume() })
      }
      const buffer = await context.startRendering()
      voice.dispose()
      const L = buffer.getChannelData(0), R = buffer.getChannelData(1)
      // Loudness every half second against where the listener was.
      const rows = []
      let peak = 0, invalid = 0
      for (let i = 0; i < L.length; i++) { const a = Math.max(Math.abs(L[i]), Math.abs(R[i])); if (!Number.isFinite(a)) invalid++; else peak = Math.max(peak, a) }
      const W = RATE / 2
      for (let w = 0; w + W <= L.length; w += W) {
        let e = 0
        for (let i = w; i < w + W; i++) e += (L[i] * L[i] + R[i] * R[i]) / 2
        const rec = trace[Math.min(trace.length - 1, Math.round((w + W / 2) / BLOCK))]
        rows.push({ t: +(rec.t).toFixed(2), distance: +rec.distance.toFixed(1), rmsDb: +(10 * Math.log10(e / W + 1e-20)).toFixed(1), swell: +rec.swell.toFixed(2), cutoff: Math.round(rec.cutoff), shimmer: +rec.shimmer.toFixed(4), pan: +rec.pan.toFixed(2) })
      }
      const pcm = new Int16Array(L.length * 2)
      for (let i = 0; i < L.length; i++) { pcm[i * 2] = Math.max(-32768, Math.min(32767, Math.round(L[i] * 32767))); pcm[i * 2 + 1] = Math.max(-32768, Math.min(32767, Math.round(R[i] * 32767))) }
      const bytes = new Uint8Array(pcm.buffer)
      let bin = ''
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
      return { seconds, peakDb: +(20 * Math.log10(peak + 1e-20)).toFixed(1), invalid, rows, pcm: btoa(bin) }
    }, run)
    const path = `${out}/${run.label}.wav`
    await writeFile(path, wav(r.pcm, 2, 44100))
    summary[run.label] = { wav: path, seconds: +r.seconds.toFixed(1), peakDb: r.peakDb, invalidSamples: r.invalid, rows: r.rows }
    console.log(`\n${run.label}: ${path}  ${r.seconds.toFixed(1)} s  peak ${r.peakDb} dBFS  invalid samples ${r.invalid}`)
    console.log('   t s   dist m   rms dBFS  swell  cutoff Hz  shimmer   pan')
    for (const row of r.rows) console.log(`${String(row.t).padStart(6)} ${String(row.distance).padStart(8)} ${String(row.rmsDb).padStart(10)} ${String(row.swell).padStart(6)} ${String(row.cutoff).padStart(10)} ${String(row.shimmer).padStart(8)} ${String(row.pan).padStart(5)}`)
  }
  if (errors.length) console.log('page errors:', errors)
  await writeFile(`${out}/summary.json`, JSON.stringify(summary, null, 1))
} finally { await browser.close() }
