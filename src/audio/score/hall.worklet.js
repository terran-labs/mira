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

class Hall extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'decay', defaultValue: 5, minValue: 0.2, maxValue: 30, automationRate: 'k-rate' },
      { name: 'damping', defaultValue: 0.45, minValue: 0, maxValue: 0.95, automationRate: 'k-rate' },
    ]
  }
  constructor() {
    super()
    let seed = 60221
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 }
    const line = seconds => {
      const data = new Float32Array(1 << Math.ceil(Math.log2(seconds * sampleRate + 2)))
      return { data, mask: data.length - 1, delay: Math.max(1, Math.round(seconds * sampleRate)) }
    }
    // Diffusion: each step's delays are spread through a window twice as long as the last.
    this.steps = [0.015, 0.03, 0.06, 0.12].map(span => ({
      lines: Array.from({ length: CHANNELS }, (_, c) => line(span * (c + random()) / CHANNELS + 0.0005)),
      flip: Float64Array.from({ length: CHANNELS }, () => random() < 0.5 ? -0.35355339 : 0.35355339),
    }))
    // The loop: eight delays from 100 to about 190 ms, no two sharing a common factor by design of the spacing.
    this.loop = Array.from({ length: CHANNELS }, (_, c) => line(0.1 * 2 ** (c / CHANNELS) + random() * 0.003))
    this.gain = new Float64Array(CHANNELS)
    this.dull = new Float64Array(CHANNELS)
    this.v = new Float64Array(CHANNELS)
    this.lastDecay = NaN
    this.at = 0
  }
  process(inputs, outputs, parameters) {
    const inL = inputs[0][0], inR = inputs[0][1] ?? inL, outL = outputs[0][0], outR = outputs[0][1] ?? outL
    const frames = outL.length, v = this.v, dull = this.dull, gain = this.gain, steps = this.steps, loop = this.loop
    const oneMinusDamping = 1 - parameters.damping[0]
    const decay = parameters.decay[0]
    if (decay !== this.lastDecay) {
      this.lastDecay = decay
      const invScale = -3 / (sampleRate * decay)
      for (let c = 0; c < CHANNELS; c++) gain[c] = Math.pow(10, loop[c].delay * invScale)
    }
    let at = this.at
    for (let i = 0; i < frames; i++) {
      const l = inL ? inL[i] : 0, r = inR ? inR[i] : 0
      v[0] = l; v[1] = r; v[2] = l; v[3] = r; v[4] = l; v[5] = r; v[6] = l; v[7] = r
      for (let s = 0; s < 4; s++) {
        const step = steps[s], lines = step.lines, flip = step.flip
        for (let c = 0; c < CHANNELS; c++) {
          const ln = lines[c], data = ln.data, mask = ln.mask
          data[at & mask] = v[c]
          v[c] = data[(at - ln.delay) & mask]
        }
        // Hadamard mix (8-channel unrolled): three rounds of sums and differences, scaled to keep the energy.
        const a0 = v[0] + v[1], a1 = v[0] - v[1], a2 = v[2] + v[3], a3 = v[2] - v[3]
        const a4 = v[4] + v[5], a5 = v[4] - v[5], a6 = v[6] + v[7], a7 = v[6] - v[7]
        const b0 = a0 + a2, b2 = a0 - a2, b1 = a1 + a3, b3 = a1 - a3
        const b4 = a4 + a6, b6 = a4 - a6, b5 = a5 + a7, b7 = a5 - a7
        v[0] = (b0 + b4) * flip[0]; v[4] = (b0 - b4) * flip[4]
        v[1] = (b1 + b5) * flip[1]; v[5] = (b1 - b5) * flip[5]
        v[2] = (b2 + b6) * flip[2]; v[6] = (b2 - b6) * flip[6]
        v[3] = (b3 + b7) * flip[3]; v[7] = (b3 - b7) * flip[7]
      }
      // Read what comes back round, duller and quieter, then mix every channel into every other.
      let sum = 0
      for (let c = 0; c < CHANNELS; c++) {
        const ln = loop[c], back = ln.data[(at - ln.delay) & ln.mask]
        const dc = dull[c] + oneMinusDamping * (back - dull[c])
        dull[c] = dc
        sum += dc
      }
      sum *= 2 / CHANNELS
      let left = 0, right = 0
      for (let c = 0; c < CHANNELS; c++) {
        const back = dull[c] - sum, ln = loop[c]
        ln.data[at & ln.mask] = v[c] + back * gain[c]
        if (c & 1) right += back; else left += back
      }
      outL[i] = left * 0.36; outR[i] = right * 0.36
      at++
    }
    this.at = at
    return true
  }
}
registerProcessor('hall', Hall)
