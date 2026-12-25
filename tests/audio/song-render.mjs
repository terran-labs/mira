// Renders what a player hears coming up to a fire song (src/audio/song/) to WAV files, with a table
// of loudness against distance. A capture for review, not a check, and nothing the game loads.
// Generated audio only: the real composer and the real voice run in real Chromium on an
// OfflineAudioContext, stepped every 1024 samples (about 23 ms) as the game's frame would.
//
//   (a dev server of this worktree)  node tests/audio/song-render.mjs http://127.0.0.1:<port>/ <out dir> [seed ...]
//
// Two files per seed, a circle of six (four grown, two young) seated 4.5 m from the fire:
//  - approach, 30 s: 8 s driving in from 220 m to 9 m while the group answers; once round the
//    fire at 9 m for two bars (the caller's second line, then the group's answer); then parked
//    with all but one risen, so one voice hums the refrain alone.
//  - verse: one whole verse heard parked 7 m from the fire, facing it (call, answer, call,
//    answer, refrain, rest), and three seconds of the next.
// Through World ambience (0.45) and the master (0.8) at their defaults; the game's limiter and
// its other voices are not in it.
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'

const origin = (process.argv[2] ?? 'http://127.0.0.1:5188').replace(/\/+$/, '')
const out = process.argv[3] ?? '/tmp/mira-1087-song'
const seeds = process.argv.slice(4).map(Number).filter(Number.isFinite)
if (!seeds.length) seeds.push(1087, 7)
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('song-render: deadline reached, giving up'); process.exit(2) }, 8 * 60 * 1000).unref()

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
let failed = false
try {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  await page.route('**/song-render-page', route => route.fulfill({ contentType: 'text/html', body: '<html><body>Song render</body></html>' }))
  await page.goto(`${origin}/song-render-page`)
  for (const seed of seeds) for (const mode of ['approach', 'verse']) {
    const r = await page.evaluate(async ({ seed, mode }) => {
      const { SongVoice } = await import('/src/audio/song/SongVoice.ts')
      const { tribeOf, callerOf } = await import('/src/audio/song/compose.ts')
      const { YETI } = await import('/src/audio/song/people.ts')
      const { noiseBuffer } = await import('/src/audio/Engine.ts')
      const RATE = 44100, BLOCK = 1024, R = 9
      const shape = tribeOf(YETI, seed)
      const approach = mode === 'approach'
      const IN = approach ? 8 : 0, ROUND = 2 * shape.bar
      const SECONDS = approach ? 30 : shape.verse + 3
      const frames = Math.ceil(SECONDS * RATE / BLOCK) * BLOCK
      const context = new OfflineAudioContext(2, frames, RATE)
      const master = context.createGain(); master.gain.value = 0.8; master.connect(context.destination)
      const voice = new SongVoice(context, master, noiseBuffer(context))
      const tribe = tribeOf(YETI, seed)
      const sizes = [1, 0.95, 0.3, 0.85, 1, 0.15]
      const singers = sizes.map((size, i) => { const a = i / sizes.length * Math.PI * 2; return { x: Math.cos(a) * 4.5, y: 0, z: Math.sin(a) * 4.5, size, seated: true } })
      const circle = { id: 1, tribeSeed: seed, phase: 0, fire: { x: 0, y: 0, z: 0 }, burning: true, singers }
      const caller = callerOf(tribe, singers)
      // The room clock is set so the caller's second line begins as the listener arrives (the
      // third bar of a verse), or for the whole verse, at its first bar.
      const room0 = 1000 * tribe.verse + (approach ? 2 * tribe.bar - IN : 0)
      const l = context.listener
      const pose = t => {
        if (!approach) return { x: 0, z: -7, fx: 0, fz: 1 }
        if (t < IN) { const z = -220 + (220 - R) * (t / IN); return { x: 0, z, fx: 0, fz: 1 } }
        const a = -Math.PI / 2 + Math.min(1, (t - IN) / ROUND) * Math.PI * 2
        return { x: Math.cos(a) * R, z: Math.sin(a) * R, fx: -Math.sin(a), fz: Math.cos(a) }
      }
      const trace = []
      const tick = t => {
        if (approach && t >= IN + ROUND) for (let i = 0; i < singers.length; i++) singers[i].seated = i === caller
        const p = pose(t)
        l.positionX.value = p.x; l.positionY.value = 1.6; l.positionZ.value = p.z
        l.forwardX.value = p.fx; l.forwardY.value = 0; l.forwardZ.value = p.fz
        l.upX.value = 0; l.upY.value = 1; l.upZ.value = 0
        const gain = voice.update([circle], { x: p.x, y: 1.6, z: p.z }, true, t, room0 + t, 0.45, 1)
        trace.push({ t, distance: Math.hypot(p.x, p.z), gain, voices: voice.voicesInUse })
      }
      tick(0)
      for (let i = 1; i * BLOCK < frames; i++) {
        const t = i * BLOCK / RATE
        context.suspend(t).then(() => { tick(t); context.resume() })
      }
      const buffer = await context.startRendering()
      const nodes = voice.nodeCount
      voice.dispose()
      const L = buffer.getChannelData(0), Rt = buffer.getChannelData(1)
      const rows = []
      let peak = 0, invalid = 0
      for (let i = 0; i < L.length; i++) { const a = Math.max(Math.abs(L[i]), Math.abs(Rt[i])); if (!Number.isFinite(a)) invalid++; else peak = Math.max(peak, a) }
      const W = RATE
      for (let w = 0; w + W <= L.length; w += W) {
        let el = 0, er = 0
        for (let i = w; i < w + W; i++) { el += L[i] * L[i]; er += Rt[i] * Rt[i] }
        const rec = trace[Math.min(trace.length - 1, Math.round((w + W / 2) / BLOCK))]
        const db = e => +(10 * Math.log10(e / W + 1e-20)).toFixed(1)
        rows.push({ t: Math.round(rec.t), distance: +rec.distance.toFixed(1), leftDb: db(el), rightDb: db(er), voices: rec.voices })
      }
      const pcm = new Int16Array(L.length * 2)
      for (let i = 0; i < L.length; i++) { pcm[i * 2] = Math.max(-32768, Math.min(32767, Math.round(L[i] * 32767))); pcm[i * 2 + 1] = Math.max(-32768, Math.min(32767, Math.round(Rt[i] * 32767))) }
      const bytes = new Uint8Array(pcm.buffer)
      let bin = ''
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
      const cents = tribe.cents.map(c => Math.round(c))
      return { peakDb: +(20 * Math.log10(peak + 1e-20)).toFixed(1), invalid, rows, nodes, written: voice.written, pcm: btoa(bin),
        tribe: { cents, octave: Math.round(tribe.octave), rootHz: +tribe.rootHz.toFixed(1), stepSeconds: +tribe.step.toFixed(2), stepsPerBar: tribe.steps, barSeconds: +tribe.bar.toFixed(1), verseSeconds: +tribe.verse.toFixed(1), pulse: Array.from(tribe.pulse).join('') } }
    }, { seed, mode })
    const path = `${out}/yeti-${mode}-seed-${seed}.wav`
    await writeFile(path, wav(r.pcm, 2, 44100))
    delete r.pcm
    summary[`${mode}-${seed}`] = { wav: path, ...r }
    if (r.invalid || !(r.peakDb > -60) || r.peakDb > -0.1) failed = true
    console.log(`\n${mode}, seed ${seed}: ${path}  peak ${r.peakDb} dBFS  invalid samples ${r.invalid}  nodes ${r.nodes}  notes written ${r.written}`)
    console.log('  tribe', JSON.stringify(r.tribe))
    console.log('   t s   dist m   left dBFS  right dBFS  voices')
    for (const row of r.rows) console.log(`${String(row.t).padStart(6)} ${String(row.distance).padStart(8)} ${String(row.leftDb).padStart(11)} ${String(row.rightDb).padStart(11)} ${String(row.voices).padStart(7)}`)
  }
  if (errors.length) { console.log('page errors:', errors); failed = true }
  await writeFile(`${out}/summary.json`, JSON.stringify(summary, null, 1))
} finally { await browser.close() }
console.log(failed ? 'SONG RENDER FAILED: silent, clipped, non-finite or a page error' : 'SONG RENDER DONE')
process.exit(failed ? 1 : 0)
