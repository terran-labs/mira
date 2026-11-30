// Renders vehicle-on-vehicle contacts offline in real Chromium (issue #90): nudges to crashes,
// each pair of hulls, a few seeds of one blow, and a scrape whose sliding speed rises and falls.
// Prints peak, RMS, loudest 50 ms and band energies beside the other cues, and writes one WAV
// per sound for listening. With OLD_IMPACTS=/src/... it also renders the old contact for
// comparison. Not a gate: these are numbers to read.
//   tools/heavy.sh node tests/audio/run-impacts-gate.mjs tests/audio/vehicle-contact-render.mjs
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'

const origin = process.argv[2] ?? 'http://127.0.0.1:5188'
const out = process.env.CONTACT_RENDER_DIR ?? 'tests/audio/artifacts/vehicle-contact'
const old = process.env.OLD_IMPACTS
const rate = 44100
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage(), errors = []
  page.on('pageerror', e => errors.push(String(e)))
  await page.route('**/contact-render-test', route => route.fulfill({ contentType: 'text/html', body: '<html><body>Contact render</body></html>' }))
  await page.goto(`${origin}/contact-render-test`)
  const renders = await page.evaluate(async ({ rate, old }) => {
    const { synthImpact, contactStrength, impactStrength, ScrapeVoice } = await import('/src/audio/Impacts.ts')
    const { synthCue } = await import('/src/audio/Cues.ts'), { noiseBuffer } = await import('/src/audio/Engine.ts')
    const previous = old ? await import(old) : null
    const pack = data => { const u8 = new Uint8Array(data.buffer.slice(0)); let s = ''; for (let i = 0; i < u8.length; i += 32768) s += String.fromCharCode(...u8.subarray(i, i + 32768)); return btoa(s) }
    const render = async (seconds, play) => {
      const context = new OfflineAudioContext(1, Math.round(rate * seconds), rate)
      const pending = play(context) ?? []
      const data = (await context.startRendering()).getChannelData(0)
      await Promise.all(pending)
      return pack(data)
    }
    const result = {}
    const contact = (name, speed, hull, other, seed = 7) => {
      result[name] = render(1.5, c => { synthImpact(c, c.destination, { kind: 'vehicle', strength: contactStrength(speed), hull, other, seed }) })
    }
    for (const [label, speed] of [['nudge', 1], ['light', 3], ['medium', 7], ['hard', 13], ['wreck', 20]]) contact(`new ${label} ${speed}ms buggy-buggy`, speed, 'buggy', 'buggy')
    for (const [hull, other] of [['buggy', 'jet'], ['buggy', 'hovercraft'], ['jet', 'jet'], ['hovercraft', 'hovercraft'], ['tank', 'buggy']]) contact(`new hard 13ms ${hull}-${other}`, 13, hull, other)
    for (const seed of [1, 2, 3]) contact(`new medium 7ms buggy-buggy seed${seed}`, 7, 'buggy', 'buggy', seed)
    // A scrape: sliding speed up to 8 m/s and back over two seconds, after a medium blow.
    const scrape = (name, blow) => {
      result[name] = render(2.8, c => {
        if (blow) synthImpact(c, c.destination, { kind: 'vehicle', strength: contactStrength(5), hull: 'buggy', other: 'buggy', seed: 9 })
        const voice = new ScrapeVoice(c, c.destination, 'buggy', 3), tasks = []
        for (let i = 0; i <= 100; i++) {
          const t = i * 0.02, slide = 8 * Math.sin(Math.PI * i / 100)
          tasks.push(c.suspend(Math.max(t, 0.003)).then(() => { voice.update(slide, 0.5); if (i === 100) voice.release(); return c.resume() }).catch(() => {}))
        }
        return tasks
      })
    }
    scrape('new scrape 0-8-0ms', false)
    scrape('new blow then scrape', true)
    if (previous) for (const [label, speed] of [['light', 3], ['medium', 7], ['hard', 13], ['wreck', 20]]) {
      result[`old ${label} ${speed}ms buggy`] = render(1.5, c => { previous.synthImpact(c, c.destination, { kind: 'vehicle', strength: impactStrength(speed), hull: 'buggy', seed: 7 }) })
    }
    for (const cue of ['splash', 'emerge', 'tagged', 'capture', 'materialize']) result[`cue ${cue}`] = render(2, c => { synthCue(c, c.destination, cue, noiseBuffer(c)) })
    result['surface rock 0.9'] = render(1.5, c => { synthImpact(c, c.destination, { kind: 'rock', strength: 0.9, seed: 7 }) })
    for (const k of Object.keys(result)) result[k] = await result[k]
    return result
  }, { rate, old })

  // Analysis in Node: levels, and where the energy sits.
  const fft = (re, im) => {
    const n = re.length
    for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]] } }
    for (let len = 2; len <= n; len <<= 1) {
      const a = -2 * Math.PI / len
      for (let i = 0; i < n; i += len) for (let k = 0; k < len / 2; k++) {
        const c = Math.cos(a * k), s = Math.sin(a * k), xr = re[i + k + len / 2] * c - im[i + k + len / 2] * s, xi = re[i + k + len / 2] * s + im[i + k + len / 2] * c
        re[i + k + len / 2] = re[i + k] - xr; im[i + k + len / 2] = im[i + k] - xi; re[i + k] += xr; im[i + k] += xi
      }
    }
  }
  const BANDS = [[20, 100], [100, 250], [250, 600], [600, 1500], [1500, 4000], [4000, 8000], [8000, 16000]]
  const db = v => v > 0 ? +(20 * Math.log10(v)).toFixed(1) : -Infinity
  const analyse = data => {
    let peak = 0, sum = 0, last = 0
    for (let i = 0; i < data.length; i++) { const v = Math.abs(data[i]); peak = Math.max(peak, v); sum += v * v; if (v > 0.001) last = i }
    // Loudest 50 ms window: what the ear takes as the level of a short sound.
    const w = Math.round(0.05 * rate); let win = 0, loud = 0
    for (let i = 0; i < data.length; i++) { win += data[i] ** 2; if (i >= w) win -= data[i - w] ** 2; loud = Math.max(loud, win) }
    // Band energies over the whole sound, Hann-windowed 4096-point frames.
    const N = 4096, power = new Float64Array(N / 2)
    for (let at = 0; at + N <= Math.max(N, last + N); at += N / 2) {
      const re = new Float64Array(N), im = new Float64Array(N)
      for (let i = 0; i < N; i++) re[i] = (data[at + i] ?? 0) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N))
      fft(re, im); for (let k = 0; k < N / 2; k++) power[k] += re[k] ** 2 + im[k] ** 2
    }
    const total = power.reduce((a, b) => a + b, 0) || 1, hz = k => k * rate / N
    const bands = BANDS.map(([lo, hi]) => { let e = 0; for (let k = 0; k < N / 2; k++) if (hz(k) >= lo && hz(k) < hi) e += power[k]; return Math.round(100 * e / total) })
    // How tonal: share of the energy in the strongest 1% of bins (pure tone near 100, white noise near 1).
    const sorted = [...power].sort((a, b) => b - a), topShare = Math.round(100 * sorted.slice(0, Math.round(N / 200)).reduce((a, b) => a + b, 0) / total)
    let centroid = 0; for (let k = 0; k < N / 2; k++) centroid += hz(k) * power[k]
    return { peak: +peak.toFixed(3), peakDb: db(peak), rmsDb: db(Math.sqrt(sum / Math.max(1, last))), loud50Db: db(Math.sqrt(loud / w)), length: +(last / rate).toFixed(2), centroidHz: Math.round(centroid / total), top1pct: topShare, bandsPct: bands }
  }
  await mkdir(out, { recursive: true })
  const wav = data => {
    const bytes = Buffer.alloc(44 + data.length * 2)
    bytes.write('RIFF', 0); bytes.writeUInt32LE(36 + data.length * 2, 4); bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22)
    bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 2, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(data.length * 2, 40)
    for (let i = 0; i < data.length; i++) bytes.writeInt16LE(Math.round(Math.max(-1, Math.min(1, data[i])) * 32767), 44 + i * 2)
    return bytes
  }
  const table = {}, all = []
  for (const [name, b64] of Object.entries(renders)) {
    const buf = Buffer.from(b64, 'base64'), data = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4)
    table[name] = analyse(data); all.push(data, new Float32Array(rate * 0.3))
    await writeFile(`${out}/${name.replace(/[^a-z0-9-]+/gi, '_')}.wav`, wav(data))
  }
  const joined = new Float32Array(all.reduce((n, d) => n + d.length, 0)); let at = 0; for (const d of all) { joined.set(d, at); at += d.length }
  await writeFile(`${out}/all-in-order.wav`, wav(joined))
  await writeFile(`${out}/levels.json`, JSON.stringify({ bands: BANDS, table }, null, 2))
  console.log(`bands (% of energy): ${BANDS.map(([a, b]) => `${a}-${b}`).join(' | ')}`)
  for (const [name, v] of Object.entries(table)) console.log(name.padEnd(36), `peak ${String(v.peakDb).padStart(6)} dB  rms ${String(v.rmsDb).padStart(6)}  loud50 ${String(v.loud50Db).padStart(6)}  len ${v.length}s  centroid ${String(v.centroidHz).padStart(5)} Hz  top1% ${String(v.top1pct).padStart(3)}  bands ${v.bandsPct.join('/')}`)
  if (errors.length) { console.error(errors); process.exitCode = 1 }
} finally { await browser.close() }
