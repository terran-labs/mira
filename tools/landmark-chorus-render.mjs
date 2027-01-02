// Renders the chorus at the landmark (#939, src/audio/landmarkVoice.ts) offline for listening:
// one person for a verse, two for all four verses of the tune, three for two, four for all four, then
// one again to hear the notes stop. A capture for review, not a check. Generated audio only: the real
// voice, chorus state and tune (src/world/terrain/landmarkResonance.ts, landmarkTune.ts) run in real
// Chromium on an OfflineAudioContext, stepped every 1024 samples (about 23 ms).
//
//   (a dev server of this worktree)  node tools/landmark-chorus-render.mjs http://127.0.0.1:<port>/ <out dir>
//
// The listener stands parked, in the courtyard about 12 m from the core, or 200 m out. Each run writes two files: the
// chord as the game mixes it (World ambience bus 0.45, master 0.8, no limiter, no other voices),
// and the same through a 300 Hz high pass (24 dB an octave) to stand in for a phone speaker. The
// table gives each section's level in both, from its last four seconds, once the fade has settled.
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'

const origin = (process.argv[2] ?? 'http://127.0.0.1:5188').replace(/\/+$/, '')
const out = process.argv[3] ?? '/tmp/mira-939/listening'
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('landmark-chorus-render: deadline reached, giving up'); process.exit(2) }, 8 * 60 * 1000).unref()

/** People gathered in each eight second section, a verse of the tune. */
const PEOPLE = [1, 2, 2, 2, 2, 3, 3, 4, 4, 4, 4, 1]
const SECTION = 8
const RUNS = [
  { label: 'alpine', kind: 2, seed: 2203, distance: 10 },
  { label: 'ares-low-root', kind: 9, seed: 9104, distance: 10 },
  // Somebody else's gathering, heard from 200 m out, where the chord's lowpass is nearly shut.
  { label: 'alpine-from-200m', kind: 2, seed: 2203, distance: 200 },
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
  await page.route('**/landmark-chorus-test', route => route.fulfill({ contentType: 'text/html', body: '<html><body>Landmark chorus render</body></html>' }))
  await page.goto(`${origin}/landmark-chorus-test`)
  for (const run of RUNS) {
    const r = await page.evaluate(async ({ run, PEOPLE, SECTION }) => {
      const { LandmarkVoice, landmarkChord } = await import('/src/audio/landmarkVoice.ts')
      const { landmarkResonance, stepResonance, stepChorus } = await import('/src/world/terrain/landmarkResonance.ts')
      const { landmarkTune, stepTune } = await import('/src/world/terrain/landmarkTune.ts')
      const RATE = 44100, BLOCK = 1024, dt = BLOCK / RATE
      const seconds = PEOPLE.length * SECTION
      const frames = Math.ceil(seconds * RATE / BLOCK) * BLOCK
      // Channels 0 and 1: the mix. Channels 2 and 3: the same through the phone speaker stand-in.
      const context = new OfflineAudioContext(4, frames, RATE)
      const master = context.createGain(); master.gain.value = 0.8
      const world = context.createGain(); world.gain.value = 0.45; world.connect(master)
      const merge = context.createChannelMerger(4); merge.connect(context.destination)
      const dry = context.createChannelSplitter(2); master.connect(dry)
      dry.connect(merge, 0, 0); dry.connect(merge, 1, 1)
      const hp1 = context.createBiquadFilter(); hp1.type = 'highpass'; hp1.frequency.value = 300; hp1.Q.value = 0.54
      const hp2 = context.createBiquadFilter(); hp2.type = 'highpass'; hp2.frequency.value = 300; hp2.Q.value = 1.31
      const phone = context.createChannelSplitter(2); master.connect(hp1).connect(hp2).connect(phone)
      phone.connect(merge, 0, 2); phone.connect(merge, 1, 3)
      const voice = new LandmarkVoice(context, world)
      const s = Object.assign(landmarkResonance, { active: true, kind: run.kind, seed: run.seed, radius: 15, x: 0, y: 4, z: 0, swell: 0, speed: 0, clock: 0, effect: 1, gathered: 0, chorus: 1 })
      const last = { x: 0, y: 0, z: 0, set: false }
      const rotation = { x: 0, y: 1, z: 0, w: 0 }
      const pos = { x: 6, y: 5, z: -run.distance }
      const trace = []
      const tick = t => {
        stepResonance(s, dt, pos.x, pos.y, pos.z, last)
        stepChorus(s, dt, PEOPLE[Math.min(PEOPLE.length - 1, Math.floor(t / SECTION))])
        // The second person arrives as the melody begins.
        stepTune(landmarkTune, s, dt, 32 * 40 + t - SECTION)
        voice.update(s, pos, rotation, true)
        trace.push(s.chorus)
      }
      tick(0)
      for (let i = 1; i * BLOCK < frames; i++) {
        const t = i * BLOCK / RATE
        context.suspend(t).then(() => { tick(t); context.resume() })
      }
      const buffer = await context.startRendering()
      voice.dispose()
      const ch = [0, 1, 2, 3].map(i => buffer.getChannelData(i))
      let invalid = 0, biggestStep = 0
      const peak = [0, 0]
      for (let i = 0; i < frames; i++) for (let c = 0; c < 4; c++) {
        const a = Math.abs(ch[c][i])
        if (!Number.isFinite(a)) invalid++; else if (a > peak[c >> 1]) peak[c >> 1] = a
        // A click would show as a jump between neighbouring samples far above a sine's own slope.
        if (i && c < 2) biggestStep = Math.max(biggestStep, Math.abs(ch[c][i] - ch[c][i - 1]))
      }
      const db = e => +(10 * Math.log10(e + 1e-20)).toFixed(1)
      const rows = PEOPLE.map((people, k) => {
        const from = Math.round((k * SECTION + SECTION / 2) * RATE), to = Math.min(frames, (k + 1) * SECTION * RATE)
        let e = 0, ep = 0
        for (let i = from; i < to; i++) { e += (ch[0][i] ** 2 + ch[1][i] ** 2) / 2; ep += (ch[2][i] ** 2 + ch[3][i] ** 2) / 2 }
        return { section: k + 1, people, chorus: +trace[Math.min(trace.length - 1, Math.floor(to / BLOCK) - 1)].toFixed(3), rmsDb: db(e / (to - from)), phoneRmsDb: db(ep / (to - from)) }
      })
      const pack = (L, R) => {
        const pcm = new Int16Array(frames * 2)
        for (let i = 0; i < frames; i++) { pcm[i * 2] = Math.max(-32768, Math.min(32767, Math.round(L[i] * 32767))); pcm[i * 2 + 1] = Math.max(-32768, Math.min(32767, Math.round(R[i] * 32767))) }
        const bytes = new Uint8Array(pcm.buffer)
        let bin = ''
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
        return btoa(bin)
      }
      const chord = landmarkChord(run.kind, run.seed)
      return {
        seconds, invalid, rows, biggestStep, cutoff: Math.round(voice.last.cutoff),
        peakDb: +(20 * Math.log10(peak[0] + 1e-20)).toFixed(1), phonePeakDb: +(20 * Math.log10(peak[1] + 1e-20)).toFixed(1),
        tones: chord.tones.map(Math.round), tuneHz: chord.tune.map(Math.round),
        mix: pack(ch[0], ch[1]), phone: pack(ch[2], ch[3]),
      }
    }, { run, PEOPLE, SECTION })
    const mixPath = `${out}/chorus-${run.label}.wav`, phonePath = `${out}/chorus-${run.label}-phone-300hz.wav`
    await writeFile(mixPath, wav(r.mix, 2, 44100))
    await writeFile(phonePath, wav(r.phone, 2, 44100))
    summary[run.label] = { wav: mixPath, phoneWav: phonePath, seconds: r.seconds, peakDb: r.peakDb, phonePeakDb: r.phonePeakDb, invalidSamples: r.invalid, biggestSampleStep: r.biggestStep, tonesHz: r.tones, tuneHz: r.tuneHz, cutoffHz: r.cutoff, rows: r.rows }
    console.log(`\n${run.label}: ${mixPath}\n  phone stand-in: ${phonePath}`)
    console.log(`  ${r.seconds} s  peak ${r.peakDb} dBFS (phone ${r.phonePeakDb})  invalid samples ${r.invalid}  biggest sample step ${r.biggestStep.toExponential(2)}`)
    console.log(`  chord ${r.tones.join(', ')} Hz; tune ${r.tuneHz.join(', ')} Hz; lowpass at ${r.cutoff} Hz`)
    console.log('  section  people  chorus  rms dBFS  phone rms dBFS')
    for (const row of r.rows) console.log(`  ${String(row.section).padStart(7)} ${String(row.people).padStart(7)} ${String(row.chorus).padStart(7)} ${String(row.rmsDb).padStart(9)} ${String(row.phoneRmsDb).padStart(15)}`)
  }
  if (errors.length) console.log('page errors:', errors)
  await writeFile(`${out}/summary.json`, JSON.stringify(summary, null, 1))
} finally { await browser.close() }
