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
    const frames = outL.length, dull = this.dull, gain = this.gain, steps = this.steps, loop = this.loop
    const oneMinusDamping = 1 - parameters.damping[0]
    const decay = parameters.decay[0]
    if (decay !== this.lastDecay) {
      this.lastDecay = decay
      const invScale = -3 / (sampleRate * decay)
      for (let c = 0; c < CHANNELS; c++) gain[c] = Math.pow(10, loop[c].delay * invScale)
    }
    // Hoist loop buffers, gains, and damping state into local registers to eliminate inner-loop array traffic.
    const l0 = loop[0], l1 = loop[1], l2 = loop[2], l3 = loop[3], l4 = loop[4], l5 = loop[5], l6 = loop[6], l7 = loop[7]
    const ld0 = l0.data, ld1 = l1.data, ld2 = l2.data, ld3 = l3.data, ld4 = l4.data, ld5 = l5.data, ld6 = l6.data, ld7 = l7.data
    const lm0 = l0.mask, lm1 = l1.mask, lm2 = l2.mask, lm3 = l3.mask, lm4 = l4.mask, lm5 = l5.mask, lm6 = l6.mask, lm7 = l7.mask
    const lr0 = l0.delay, lr1 = l1.delay, lr2 = l2.delay, lr3 = l3.delay, lr4 = l4.delay, lr5 = l5.delay, lr6 = l6.delay, lr7 = l7.delay
    const g0 = gain[0], g1 = gain[1], g2 = gain[2], g3 = gain[3], g4 = gain[4], g5 = gain[5], g6 = gain[6], g7 = gain[7]
    let d0 = dull[0], d1 = dull[1], d2 = dull[2], d3 = dull[3], d4 = dull[4], d5 = dull[5], d6 = dull[6], d7 = dull[7]
    let at = this.at
    for (let i = 0; i < frames; i++) {
      const l = inL ? inL[i] : 0, r = inR ? inR[i] : 0
      let v0 = l, v1 = r, v2 = l, v3 = r, v4 = l, v5 = r, v6 = l, v7 = r
      for (let s = 0; s < 4; s++) {
        const step = steps[s], lines = step.lines, flip = step.flip
        let ln = lines[0]; ln.data[at & ln.mask] = v0; v0 = ln.data[(at - ln.delay) & ln.mask]
        ln = lines[1]; ln.data[at & ln.mask] = v1; v1 = ln.data[(at - ln.delay) & ln.mask]
        ln = lines[2]; ln.data[at & ln.mask] = v2; v2 = ln.data[(at - ln.delay) & ln.mask]
        ln = lines[3]; ln.data[at & ln.mask] = v3; v3 = ln.data[(at - ln.delay) & ln.mask]
        ln = lines[4]; ln.data[at & ln.mask] = v4; v4 = ln.data[(at - ln.delay) & ln.mask]
        ln = lines[5]; ln.data[at & ln.mask] = v5; v5 = ln.data[(at - ln.delay) & ln.mask]
        ln = lines[6]; ln.data[at & ln.mask] = v6; v6 = ln.data[(at - ln.delay) & ln.mask]
        ln = lines[7]; ln.data[at & ln.mask] = v7; v7 = ln.data[(at - ln.delay) & ln.mask]
        // Hadamard mix (8-channel unrolled): three rounds of sums and differences, scaled to keep the energy.
        const a0 = v0 + v1, a1 = v0 - v1, a2 = v2 + v3, a3 = v2 - v3
        const a4 = v4 + v5, a5 = v4 - v5, a6 = v6 + v7, a7 = v6 - v7
        const b0 = a0 + a2, b2 = a0 - a2, b1 = a1 + a3, b3 = a1 - a3
        const b4 = a4 + a6, b6 = a4 - a6, b5 = a5 + a7, b7 = a5 - a7
        v0 = (b0 + b4) * flip[0]; v4 = (b0 - b4) * flip[4]
        v1 = (b1 + b5) * flip[1]; v5 = (b1 - b5) * flip[5]
        v2 = (b2 + b6) * flip[2]; v6 = (b2 - b6) * flip[6]
        v3 = (b3 + b7) * flip[3]; v7 = (b3 - b7) * flip[7]
      }
      // Read what comes back round, duller and quieter, then mix every channel into every other.
      d0 += oneMinusDamping * (ld0[(at - lr0) & lm0] - d0)
      d1 += oneMinusDamping * (ld1[(at - lr1) & lm1] - d1)
      d2 += oneMinusDamping * (ld2[(at - lr2) & lm2] - d2)
      d3 += oneMinusDamping * (ld3[(at - lr3) & lm3] - d3)
      d4 += oneMinusDamping * (ld4[(at - lr4) & lm4] - d4)
      d5 += oneMinusDamping * (ld5[(at - lr5) & lm5] - d5)
      d6 += oneMinusDamping * (ld6[(at - lr6) & lm6] - d6)
      d7 += oneMinusDamping * (ld7[(at - lr7) & lm7] - d7)
      const sum = (d0 + d1 + d2 + d3 + d4 + d5 + d6 + d7) * (2 / CHANNELS)
      const k0 = d0 - sum, k1 = d1 - sum, k2 = d2 - sum, k3 = d3 - sum
      const k4 = d4 - sum, k5 = d5 - sum, k6 = d6 - sum, k7 = d7 - sum
      ld0[at & lm0] = v0 + k0 * g0
      ld1[at & lm1] = v1 + k1 * g1
      ld2[at & lm2] = v2 + k2 * g2
      ld3[at & lm3] = v3 + k3 * g3
      ld4[at & lm4] = v4 + k4 * g4
      ld5[at & lm5] = v5 + k5 * g5
      ld6[at & lm6] = v6 + k6 * g6
      ld7[at & lm7] = v7 + k7 * g7
      outL[i] = (k0 + k2 + k4 + k6) * 0.36
      outR[i] = (k1 + k3 + k5 + k7) * 0.36
      at++
    }
    dull[0] = d0; dull[1] = d1; dull[2] = d2; dull[3] = d3; dull[4] = d4; dull[5] = d5; dull[6] = d6; dull[7] = d7
    this.at = at
    return true
  }
}
registerProcessor('hall', Hall)
