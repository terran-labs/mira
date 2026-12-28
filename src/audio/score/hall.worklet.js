/**
 * The hall as an algorithm: a feedback delay network. It replaces a five second convolution,
 * which was the most expensive thing in the score, at a fraction of the cost, and unlike a
 * recorded impulse its tail can be lengthened while it rings.
 *
 * Sound enters through four diffusion steps. Each splits it across eight delays of different
 * lengths, mixes all eight together (a Hadamard matrix) and flips some polarities, so one
 * click becomes thousands of echoes within a fifth of a second. That cloud then circulates
 * in eight longer delays whose outputs are mixed into one another (a Householder matrix)
 * and fed back, each pass a little quieter and a little duller. `decay` is the time the
 * tail takes to fall 60 dB.
 *
 * The design follows Signalsmith Audio's "Let's Write a Reverb".
 * Plain JavaScript on purpose: the browser loads this file as an audio worklet module.
 */
const CHANNELS = 8
/** Every line's delay has passed and nothing came back above this: the tail is gone (-140 dB). */
const QUIET = 1e-7
/** How long input and tail must stay that quiet before the hall sleeps: longer than any path through it. */
const SLEEP_SECONDS = 0.6

class Hall extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'decay', defaultValue: 5, minValue: 0.2, maxValue: 30, automationRate: 'k-rate' },
      { name: 'damping', defaultValue: 0.45, minValue: 0, maxValue: 0.95, automationRate: 'k-rate' },
    ]
  }
  constructor(options) {
    super()
    let seed = 60221
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 }
    // All forty delay lines (four diffusion steps of eight, then the eight in the loop) live in
    // one buffer, each a power of two long so a mask wraps it. Flat typed tables instead of
    // objects keep the per-sample loop free of property lookups; the arithmetic, and so the
    // output, is the same sample for sample as the object version it replaced.
    const sizes = [], delays = []
    const line = seconds => { sizes.push(1 << Math.ceil(Math.log2(seconds * sampleRate + 2))); delays.push(Math.max(1, Math.round(seconds * sampleRate))) }
    // Diffusion: each step's delays are spread through a window twice as long as the last.
    // Mobile lite mode passes `stages: 2` (16 diffusion lines instead of 32) while keeping the
    // full 8-channel Householder FDN loop. Desktop/full keeps all 4 stages bit-identically.
    const liteStages = options?.processorOptions?.stages === 2
    const spans = liteStages ? [0.03, 0.09] : [0.015, 0.03, 0.06, 0.12]
    this.diffLines = spans.length * CHANNELS
    const flips = []
    for (const span of spans) {
      for (let c = 0; c < CHANNELS; c++) line(span * (c + random()) / CHANNELS + 0.0005)
      for (let c = 0; c < CHANNELS; c++) flips.push((random() < 0.5 ? -1 : 1) * 0.35355339)
    }
    // The loop: eight delays from 100 to about 190 ms, no two sharing a common factor by design of the spacing.
    for (let c = 0; c < CHANNELS; c++) line(0.1 * 2 ** (c / CHANNELS) + random() * 0.003)
    this.offset = new Int32Array(sizes.length); this.mask = new Int32Array(sizes.length); this.delay = new Int32Array(delays)
    let total = 0
    for (let n = 0; n < sizes.length; n++) { this.offset[n] = total; this.mask[n] = sizes[n] - 1; total += sizes[n] }
    this.buffer = new Float32Array(total)
    /** Polarity flip and Hadamard scale per diffusion line, folded into one factor. */
    this.flip = new Float64Array(flips)
    this.gain = new Float64Array(CHANNELS)
    this.gainFor = NaN
    this.dull = new Float64Array(CHANNELS)
    this.at = 0
    // Silence sleep: once input and tail have been below QUIET for SLEEP_SECONDS, the lines are
    // cleared and each block only checks its input. `sleep: false` in processorOptions turns it off.
    this.canSleep = options?.processorOptions?.sleep !== false
    this.sleepAfter = Math.ceil(SLEEP_SECONDS * sampleRate)
    this.quietFrames = 0
    this.asleep = false
    this.over = false // Told to end by ScoreSynth.dispose: the next block is the last.
    this.port.onmessage = event => { if (event.data === 'end') this.over = true }
  }
  process(inputs, outputs, parameters) {
    if (this.over) return false
    const inL = inputs[0]?.[0], inR = inputs[0]?.[1] ?? inL, outL = outputs[0][0], outR = outputs[0][1] ?? outL
    const frames = outL.length
    if (this.asleep) {
      let heard = false
      if (inL) for (let i = 0; i < frames; i++) if (inL[i] !== 0 || inR[i] !== 0) { heard = true; break }
      // Outputs arrive zeroed, so a sleeping hall is silent by doing nothing.
      if (!heard) return true
      this.asleep = false; this.quietFrames = 0
    }
    const dull = this.dull, gain = this.gain, buffer = this.buffer, offset = this.offset, mask = this.mask, delay = this.delay, flip = this.flip
    const diffLines = this.diffLines
    const rawDamping = parameters.damping[0], rawDecay = parameters.decay[0]
    const damping = Number.isFinite(rawDamping) ? Math.max(0, Math.min(0.95, rawDamping)) : 0.45
    const decay = Number.isFinite(rawDecay) ? Math.max(0.2, Math.min(30, rawDecay)) : 5
    const keep = 1 - damping
    if (decay !== this.gainFor) {
      this.gainFor = decay
      for (let c = 0; c < CHANNELS; c++) gain[c] = Math.pow(10, -3 * delay[diffLines + c] / sampleRate / decay)
    }
    // Hoist the 8 FDN loop parameters and filter states into scalar locals across the 128-sample block.
    const o0 = offset[diffLines], o1 = offset[diffLines + 1], o2 = offset[diffLines + 2], o3 = offset[diffLines + 3]
    const o4 = offset[diffLines + 4], o5 = offset[diffLines + 5], o6 = offset[diffLines + 6], o7 = offset[diffLines + 7]
    const m0 = mask[diffLines], m1 = mask[diffLines + 1], m2 = mask[diffLines + 2], m3 = mask[diffLines + 3]
    const m4 = mask[diffLines + 4], m5 = mask[diffLines + 5], m6 = mask[diffLines + 6], m7 = mask[diffLines + 7]
    const dl0 = delay[diffLines], dl1 = delay[diffLines + 1], dl2 = delay[diffLines + 2], dl3 = delay[diffLines + 3]
    const dl4 = delay[diffLines + 4], dl5 = delay[diffLines + 5], dl6 = delay[diffLines + 6], dl7 = delay[diffLines + 7]
    const g0 = gain[0], g1 = gain[1], g2 = gain[2], g3 = gain[3], g4 = gain[4], g5 = gain[5], g6 = gain[6], g7 = gain[7]
    let d0 = dull[0], d1 = dull[1], d2 = dull[2], d3 = dull[3], d4 = dull[4], d5 = dull[5], d6 = dull[6], d7 = dull[7]
    let at = this.at, loud = 0
    for (let i = 0; i < frames; i++) {
      const rawL = inL ? inL[i] : 0, rawR = inR ? inR[i] : 0
      const l = Number.isFinite(rawL) ? rawL : 0, r = Number.isFinite(rawR) ? rawR : 0
      if (l > loud) loud = l; else if (-l > loud) loud = -l
      if (r > loud) loud = r; else if (-r > loud) loud = -r
      let v0 = l, v1 = r, v2 = l, v3 = r, v4 = l, v5 = r, v6 = l, v7 = r
      for (let n = 0; n < diffLines; n += CHANNELS) {
        // Write each channel into its line and read what comes out `delay` samples later.
        let o = offset[n], m = mask[n]; buffer[o + (at & m)] = v0; v0 = buffer[o + ((at - delay[n]) & m)]
        o = offset[n + 1]; m = mask[n + 1]; buffer[o + (at & m)] = v1; v1 = buffer[o + ((at - delay[n + 1]) & m)]
        o = offset[n + 2]; m = mask[n + 2]; buffer[o + (at & m)] = v2; v2 = buffer[o + ((at - delay[n + 2]) & m)]
        o = offset[n + 3]; m = mask[n + 3]; buffer[o + (at & m)] = v3; v3 = buffer[o + ((at - delay[n + 3]) & m)]
        o = offset[n + 4]; m = mask[n + 4]; buffer[o + (at & m)] = v4; v4 = buffer[o + ((at - delay[n + 4]) & m)]
        o = offset[n + 5]; m = mask[n + 5]; buffer[o + (at & m)] = v5; v5 = buffer[o + ((at - delay[n + 5]) & m)]
        o = offset[n + 6]; m = mask[n + 6]; buffer[o + (at & m)] = v6; v6 = buffer[o + ((at - delay[n + 6]) & m)]
        o = offset[n + 7]; m = mask[n + 7]; buffer[o + (at & m)] = v7; v7 = buffer[o + ((at - delay[n + 7]) & m)]
        // Hadamard mix: three rounds of sums and differences (spans 1, 2 and 4), then flip and scale.
        let x = v0; v0 = x + v1; v1 = x - v1; x = v2; v2 = x + v3; v3 = x - v3; x = v4; v4 = x + v5; v5 = x - v5; x = v6; v6 = x + v7; v7 = x - v7
        x = v0; v0 = x + v2; v2 = x - v2; x = v1; v1 = x + v3; v3 = x - v3; x = v4; v4 = x + v6; v6 = x - v6; x = v5; v5 = x + v7; v7 = x - v7
        x = v0; v0 = x + v4; v4 = x - v4; x = v1; v1 = x + v5; v5 = x - v5; x = v2; v2 = x + v6; v6 = x - v6; x = v3; v3 = x + v7; v7 = x - v7
        v0 *= flip[n]; v1 *= flip[n + 1]; v2 *= flip[n + 2]; v3 *= flip[n + 3]; v4 *= flip[n + 4]; v5 *= flip[n + 5]; v6 *= flip[n + 6]; v7 *= flip[n + 7]
      }
      // Read what comes back round, duller and quieter, then mix every channel into every other (Householder).
      let b = buffer[o0 + ((at - dl0) & m0)]; if (b > loud) loud = b; else if (-b > loud) loud = -b; d0 += keep * (b - d0)
      b = buffer[o1 + ((at - dl1) & m1)]; if (b > loud) loud = b; else if (-b > loud) loud = -b; d1 += keep * (b - d1)
      b = buffer[o2 + ((at - dl2) & m2)]; if (b > loud) loud = b; else if (-b > loud) loud = -b; d2 += keep * (b - d2)
      b = buffer[o3 + ((at - dl3) & m3)]; if (b > loud) loud = b; else if (-b > loud) loud = -b; d3 += keep * (b - d3)
      b = buffer[o4 + ((at - dl4) & m4)]; if (b > loud) loud = b; else if (-b > loud) loud = -b; d4 += keep * (b - d4)
      b = buffer[o5 + ((at - dl5) & m5)]; if (b > loud) loud = b; else if (-b > loud) loud = -b; d5 += keep * (b - d5)
      b = buffer[o6 + ((at - dl6) & m6)]; if (b > loud) loud = b; else if (-b > loud) loud = -b; d6 += keep * (b - d6)
      b = buffer[o7 + ((at - dl7) & m7)]; if (b > loud) loud = b; else if (-b > loud) loud = -b; d7 += keep * (b - d7)
      const sum = (d0 + d1 + d2 + d3 + d4 + d5 + d6 + d7) * 0.25
      const k0 = d0 - sum, k1 = d1 - sum, k2 = d2 - sum, k3 = d3 - sum
      const k4 = d4 - sum, k5 = d5 - sum, k6 = d6 - sum, k7 = d7 - sum
      buffer[o0 + (at & m0)] = v0 + k0 * g0
      buffer[o1 + (at & m1)] = v1 + k1 * g1
      buffer[o2 + (at & m2)] = v2 + k2 * g2
      buffer[o3 + (at & m3)] = v3 + k3 * g3
      buffer[o4 + (at & m4)] = v4 + k4 * g4
      buffer[o5 + (at & m5)] = v5 + k5 * g5
      buffer[o6 + (at & m6)] = v6 + k6 * g6
      buffer[o7 + (at & m7)] = v7 + k7 * g7
      outL[i] = (k0 + k2 + k4 + k6) * 0.36
      outR[i] = (k1 + k3 + k5 + k7) * 0.36
      at++
    }
    if (Number.isFinite(d0 + d1 + d2 + d3 + d4 + d5 + d6 + d7)) {
      dull[0] = d0; dull[1] = d1; dull[2] = d2; dull[3] = d3; dull[4] = d4; dull[5] = d5; dull[6] = d6; dull[7] = d7
    } else {
      buffer.fill(0); dull.fill(0); outL.fill(0); if (outR !== outL) outR.fill(0); loud = 0
    }
    this.at = at
    if (this.canSleep) {
      this.quietFrames = loud < QUIET ? this.quietFrames + frames : 0
      if (this.quietFrames >= this.sleepAfter) { this.buffer.fill(0); dull.fill(0); this.asleep = true }
    }
    return true
  }
}
registerProcessor('hall', Hall)
