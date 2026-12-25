/**
 * A choir by voice modelling. Twenty singers in four parts, two of men and two of women.
 *
 * Each singer is a glottal pulse: the puff of air a vocal fold lets through once per cycle,
 * rising slowly and shutting fast. That shape already has the soft spectrum of a voice, which
 * a sawtooth does not. Every singer has their own vibrato, drift, tuning and breathing swell,
 * so twenty of them sound like a room of people and not one voice copied.
 *
 * The sum of each section then passes through five formants, the resonances of a throat and
 * mouth. `open` moves those formants from a closed "oo" to an open "ah", so the choir can
 * open its mouth as the music climbs.
 *
 * Plain JavaScript on purpose: the browser loads this file as an audio worklet module.
 * Message: { notes: [hz, hz, hz, hz], glide: seconds }. Parts 0 and 1 are men, 2 and 3 women.
 */
const MEN = { oo: [350, 600, 2400, 2675, 2950], ooGain: [1, 0.12, 0.04, 0.04, 0.02], ah: [600, 1040, 2250, 2450, 2750], ahGain: [1, 0.45, 0.35, 0.3, 0.1], width: [60, 70, 110, 120, 130] }
const WOMEN = { oo: [325, 700, 2530, 3500, 4950], ooGain: [1, 0.25, 0.04, 0.02, 0.01], ah: [800, 1150, 2900, 3900, 4950], ahGain: [1, 0.5, 0.1, 0.1, 0.03], width: [80, 90, 120, 130, 140] }

// The glottal pulse, tabulated once: open slowly, shut fast, stay shut. 0.32 is its average,
// removed so the voice carries no constant offset. A table is far cheaper than two cosines a sample.
const PULSE = new Float32Array(4096)
for (let i = 0; i < PULSE.length; i++) {
  const phase = i / PULSE.length
  PULSE[i] = (phase < 0.45 ? 0.5 - 0.5 * Math.cos(phase * 6.981317) : phase < 0.6 ? Math.cos((phase - 0.45) * 10.471976) : 0) - 0.32
}

class Choir extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return ['men', 'women', 'open'].map(name => ({ name, defaultValue: name === 'open' ? 0.3 : 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' }))
  }
  constructor() {
    super()
    this.seed = 90210
    const random = () => { this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0; return this.seed * (1 / 4294967296) }
    this.random = random
    this.singers = []
    for (let part = 0; part < 4; part++) for (let n = 0; n < 5; n++) {
      this.singers.push({ part, side: (part + n) % 2, hz: 220, target: 220, phase: random(), tune: 1 + (random() - 0.5) * 0.008, rate: 4.4 + random() * 1.6, depth: 0.003 + random() * 0.004, vibrato: random() * 6.283, swell: random() * 6.283, swellRate: 0.07 + random() * 0.12, step: 0, loud: 1 })
    }
    this.glide = 0.001
    // Two shared formant coefficient sets (men, women) and four stereo filter states (men L/R, women L/R).
    const makeCoeffs = () => ({ b0: new Float64Array(5), a1: new Float64Array(5), a2: new Float64Array(5), gain: new Float64Array(5) })
    this.menCoeffs = makeCoeffs()
    this.womenCoeffs = makeCoeffs()
    this.lastOpen = NaN
    this.banks = Array.from({ length: 4 }, (_, b) => ({ x1: 0, x2: 0, y1: new Float64Array(5), y2: new Float64Array(5), coeffs: b < 2 ? this.menCoeffs : this.womenCoeffs }))
    this.sums = Array.from({ length: 4 }, () => new Float32Array(128))
    this.over = false // Told to end by ScoreSynth.dispose: the next block is the last.
    this.port.onmessage = event => {
      if (event.data === 'end') { this.over = true; return }
      const { notes, glide } = event.data ?? {}
      if (!Array.isArray(notes)) return
      for (const singer of this.singers) {
        const hz = notes[singer.part]
        if (Number.isFinite(hz) && hz > 10 && hz < sampleRate * 0.45) singer.target = hz
      }
      const safeGlide = Number.isFinite(glide) ? Math.max(0.01, glide) : 0.01
      this.glide = 1 - Math.exp(-128 / (sampleRate * safeGlide))
    }
  }
  /** Set a section's formants for a mouth that is `open` between "oo" (0) and "ah" (1). */
  shape(coeffs, voice, open) {
    const twoPiInvSr = (2 * Math.PI) / sampleRate
    const maxHz = sampleRate * 0.45
    for (let f = 0; f < 5; f++) {
      const hz = voice.oo[f] + (voice.ah[f] - voice.oo[f]) * open
      if (!(hz > 0 && hz < maxHz)) {
        coeffs.b0[f] = 0; coeffs.a1[f] = 0; coeffs.a2[f] = 0; coeffs.gain[f] = 0
        continue
      }
      const w = hz * twoPiInvSr
      const alpha = (Math.sin(w) * voice.width[f]) / (2 * hz), invA0 = 1 / (1 + alpha)
      coeffs.b0[f] = alpha * invA0; coeffs.a1[f] = -2 * Math.cos(w) * invA0; coeffs.a2[f] = (1 - alpha) * invA0
      coeffs.gain[f] = voice.ooGain[f] + (voice.ahGain[f] - voice.ooGain[f]) * open
    }
  }
  process(_inputs, outputs, parameters) {
    if (this.over) return false
    const left = outputs[0][0], right = outputs[0][1] ?? left, frames = left.length
    const rawMen = parameters.men[0], rawWomen = parameters.women[0], rawOpen = parameters.open[0]
    const men = Number.isFinite(rawMen) && rawMen > 0 ? Math.min(1, rawMen) : 0
    const women = Number.isFinite(rawWomen) && rawWomen > 0 ? Math.min(1, rawWomen) : 0
    const open = Number.isFinite(rawOpen) ? Math.max(0, Math.min(1, rawOpen)) : 0.3
    if (men < 0.0005 && women < 0.0005) return true
    if (frames > this.sums[0].length) {
      this.sums = Array.from({ length: 4 }, () => new Float32Array(frames))
    }
    if (open !== this.lastOpen) {
      this.lastOpen = open
      this.shape(this.menCoeffs, MEN, open)
      this.shape(this.womenCoeffs, WOMEN, open)
    }
    const sums = this.sums, invSr = 1 / sampleRate, blockRad = (2 * Math.PI * frames) * invSr, twoPi = 2 * Math.PI
    if (men >= 0.0005) { sums[0].fill(0, 0, frames); sums[1].fill(0, 0, frames) }
    if (women >= 0.0005) { sums[2].fill(0, 0, frames); sums[3].fill(0, 0, frames) }
    let seed = this.seed
    const singers = this.singers
    for (let si = 0; si < singers.length; si++) {
      const singer = singers[si]
      // A section that is not singing costs nothing.
      if ((singer.part < 2 ? men : women) < 0.0005) { singer.hz = singer.target; continue }
      // Pitch, vibrato and the breathing swell move slowly, so once per block is enough.
      singer.hz += (singer.target - singer.hz) * this.glide
      singer.vibrato = (singer.vibrato + singer.rate * blockRad) % twoPi
      singer.swell = (singer.swell + singer.swellRate * blockRad) % twoPi
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const step = singer.hz * singer.tune * (1 + singer.depth * Math.sin(singer.vibrato) + (seed * (1 / 4294967296) - 0.5) * 0.002) * invSr
      const loud = 0.75 + 0.25 * Math.sin(singer.swell)
      singer.step = step; singer.loud = loud
      const sum = sums[(singer.part < 2 ? 0 : 2) + singer.side]
      let p4096 = singer.phase * 4096
      const step4096 = step * 4096
      for (let i = 0; i < frames; i++) {
        p4096 += step4096; if (p4096 >= 4096) p4096 -= 4096
        sum[i] += PULSE[p4096 | 0] * loud
      }
      singer.phase = p4096 * (1 / 4096)
    }
    const breathScale = 0.03 / 4294967296
    for (let b = 0; b < 4; b++) {
      const level = b < 2 ? men : women
      if (level < 0.0005) continue
      const bank = this.banks[b], sum = sums[b], out = b & 1 ? right : left
      const { b0, a1, a2, gain } = bank.coeffs, y1 = bank.y1, y2 = bank.y2
      // Unroll the 5 formant biquads into local registers to avoid 35 typed-array accesses per sample.
      const b00 = b0[0], b01 = b0[1], b02 = b0[2], b03 = b0[3], b04 = b0[4]
      const a10 = a1[0], a11 = a1[1], a12 = a1[2], a13 = a1[3], a14 = a1[4]
      const a20 = a2[0], a21 = a2[1], a22 = a2[2], a23 = a2[3], a24 = a2[4]
      const scale = level * 0.5
      const gs0 = gain[0] * scale, gs1 = gain[1] * scale, gs2 = gain[2] * scale, gs3 = gain[3] * scale, gs4 = gain[4] * scale
      let y10 = y1[0], y11 = y1[1], y12 = y1[2], y13 = y1[3], y14 = y1[4]
      let y20 = y2[0], y21 = y2[1], y22 = y2[2], y23 = y2[3], y24 = y2[4]
      let x1 = bank.x1, x2 = bank.x2
      for (let i = 0; i < frames; i++) {
        // A little breath in every throat.
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        const x = sum[i] + seed * breathScale - 0.015
        const dx = x - x2
        const v0 = b00 * dx - a10 * y10 - a20 * y20; y20 = y10; y10 = v0
        const v1 = b01 * dx - a11 * y11 - a21 * y21; y21 = y11; y11 = v1
        const v2 = b02 * dx - a12 * y12 - a22 * y22; y22 = y12; y12 = v2
        const v3 = b03 * dx - a13 * y13 - a23 * y23; y23 = y13; y13 = v3
        const v4 = b04 * dx - a14 * y14 - a24 * y24; y24 = y14; y14 = v4
        x2 = x1; x1 = x
        out[i] += v0 * gs0 + v1 * gs1 + v2 * gs2 + v3 * gs3 + v4 * gs4
      }
      if (Number.isFinite(x1 + x2 + y10 + y11 + y12 + y13 + y14 + y20 + y21 + y22 + y23 + y24)) {
        bank.x1 = x1; bank.x2 = x2
        y1[0] = y10; y1[1] = y11; y1[2] = y12; y1[3] = y13; y1[4] = y14
        y2[0] = y20; y2[1] = y21; y2[2] = y22; y2[3] = y23; y2[4] = y24
      } else {
        bank.x1 = 0; bank.x2 = 0; y1.fill(0); y2.fill(0)
        for (let i = 0; i < frames; i++) if (!Number.isFinite(out[i])) out[i] = 0
      }
    }
    this.seed = seed
    return true
  }
}
registerProcessor('choir', Choir)
