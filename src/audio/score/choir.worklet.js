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
    let seed = 90210
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 }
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
    this.port.onmessage = event => {
      const { notes, glide } = event.data
      for (const singer of this.singers) singer.target = notes[singer.part]
      this.glide = 1 - Math.exp(-128 / (sampleRate * Math.max(0.01, glide)))
    }
  }
  /** Set a section's formants for a mouth that is `open` between "oo" (0) and "ah" (1). */
  shape(coeffs, voice, open) {
    const twoPiInvSr = (2 * Math.PI) / sampleRate
    for (let f = 0; f < 5; f++) {
      const hz = voice.oo[f] + (voice.ah[f] - voice.oo[f]) * open, w = hz * twoPiInvSr, alpha = Math.sin(w) / (2 * hz / voice.width[f]), invA0 = 1 / (1 + alpha)
      coeffs.b0[f] = alpha * invA0; coeffs.a1[f] = -2 * Math.cos(w) * invA0; coeffs.a2[f] = (1 - alpha) * invA0
      coeffs.gain[f] = voice.ooGain[f] + (voice.ahGain[f] - voice.ooGain[f]) * open
    }
  }
  process(_inputs, outputs, parameters) {
    const left = outputs[0][0], right = outputs[0][1] ?? left, frames = left.length
    const men = parameters.men[0], women = parameters.women[0], open = parameters.open[0]
    if (men < 0.0005 && women < 0.0005) return true
    if (open !== this.lastOpen) {
      this.lastOpen = open
      this.shape(this.menCoeffs, MEN, open)
      this.shape(this.womenCoeffs, WOMEN, open)
    }
    const sums = this.sums, invSr = 1 / sampleRate, blockRad = (2 * Math.PI * frames) * invSr
    for (let b = 0; b < 4; b++) sums[b].fill(0, 0, frames)
    const singers = this.singers
    for (let si = 0; si < singers.length; si++) {
      const singer = singers[si]
      // A section that is not singing costs nothing.
      if ((singer.part < 2 ? men : women) < 0.0005) { singer.hz = singer.target; continue }
      // Pitch, vibrato and the breathing swell move slowly, so once per block is enough.
      singer.hz += (singer.target - singer.hz) * this.glide
      singer.vibrato += singer.rate * blockRad
      singer.swell += singer.swellRate * blockRad
      const step = singer.hz * singer.tune * (1 + singer.depth * Math.sin(singer.vibrato) + (this.random() - 0.5) * 0.002) * invSr
      const loud = 0.75 + 0.25 * Math.sin(singer.swell)
      singer.step = step; singer.loud = loud
      const sum = sums[(singer.part < 2 ? 0 : 2) + singer.side]
      let phase = singer.phase
      for (let i = 0; i < frames; i++) {
        phase += step; if (phase >= 1) phase -= 1
        sum[i] += PULSE[(phase * 4096) | 0] * loud
      }
      singer.phase = phase
    }
    for (let b = 0; b < 4; b++) {
      const level = b < 2 ? men : women
      if (level < 0.0005) continue
      const bank = this.banks[b], sum = sums[b], out = b & 1 ? right : left
      const { b0, a1, a2, gain } = bank.coeffs, y1 = bank.y1, y2 = bank.y2
      const scale = level * 0.5
      let x1 = bank.x1, x2 = bank.x2
      for (let i = 0; i < frames; i++) {
        // A little breath in every throat.
        const x = sum[i] + (this.random() - 0.5) * 0.03
        const dx = x - x2
        let y = 0
        for (let f = 0; f < 5; f++) {
          const v = b0[f] * dx - a1[f] * y1[f] - a2[f] * y2[f]
          y2[f] = y1[f]; y1[f] = v; y += v * gain[f]
        }
        x2 = x1; x1 = x
        out[i] += y * scale
      }
      bank.x1 = x1; bank.x2 = x2
    }
    return true
  }
}
registerProcessor('choir', Choir)
