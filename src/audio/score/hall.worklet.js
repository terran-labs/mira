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
    const flips = []
    for (const span of [0.015, 0.03, 0.06, 0.12]) {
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
    this.v = new Float64Array(CHANNELS)
    this.at = 0
    // Silence sleep: once input and tail have been below QUIET for SLEEP_SECONDS, the lines are
    // cleared and each block only checks its input. `sleep: false` in processorOptions turns it off.
    this.canSleep = options?.processorOptions?.sleep !== false
    this.sleepAfter = Math.ceil(SLEEP_SECONDS * sampleRate)
    this.quietFrames = 0
    this.asleep = false
  }
  process(inputs, outputs, parameters) {
    const inL = inputs[0]?.[0], inR = inputs[0]?.[1] ?? inL, outL = outputs[0][0], outR = outputs[0][1] ?? outL
    const frames = outL.length
    if (this.asleep) {
      let heard = false
      if (inL) for (let i = 0; i < frames; i++) if (inL[i] !== 0 || inR[i] !== 0) { heard = true; break }
      // Outputs arrive zeroed, so a sleeping hall is silent by doing nothing.
      if (!heard) return true
      this.asleep = false; this.quietFrames = 0
    }
    const v = this.v, dull = this.dull, gain = this.gain, buffer = this.buffer, offset = this.offset, mask = this.mask, delay = this.delay, flip = this.flip
    const keep = 1 - parameters.damping[0], decay = parameters.decay[0]
    if (decay !== this.gainFor) {
      this.gainFor = decay
      for (let c = 0; c < CHANNELS; c++) gain[c] = Math.pow(10, -3 * delay[32 + c] / sampleRate / decay)
    }
    let at = this.at, loud = 0
    for (let i = 0; i < frames; i++) {
      const l = inL ? inL[i] : 0, r = inR ? inR[i] : 0
      if (l > loud) loud = l; else if (-l > loud) loud = -l
      if (r > loud) loud = r; else if (-r > loud) loud = -r
      let v0 = l, v1 = r, v2 = l, v3 = r, v4 = l, v5 = r, v6 = l, v7 = r
      for (let n = 0; n < 32; n += CHANNELS) {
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
      v[0] = v0; v[1] = v1; v[2] = v2; v[3] = v3; v[4] = v4; v[5] = v5; v[6] = v6; v[7] = v7
      // Read what comes back round, duller and quieter, then mix every channel into every other.
      let sum = 0
      for (let c = 0; c < CHANNELS; c++) {
        const k = 32 + c, back = buffer[offset[k] + ((at - delay[k]) & mask[k])]
        if (back > loud) loud = back; else if (-back > loud) loud = -back
        dull[c] += keep * (back - dull[c])
        sum += dull[c]
      }
      sum *= 2 / CHANNELS
      let left = 0, right = 0
      for (let c = 0; c < CHANNELS; c++) {
        const k = 32 + c, back = dull[c] - sum
        buffer[offset[k] + (at & mask[k])] = v[c] + back * gain[c]
        if (c & 1) right += back; else left += back
      }
      outL[i] = left * 0.36; outR[i] = right * 0.36
      at++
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
