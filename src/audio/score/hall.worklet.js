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
    // Pre-allocated Float64 block buffers allow each diffusion stage to hoist all 8 delay lines once per quantum.
    this.bufs = Array.from({ length: CHANNELS }, () => new Float64Array(128))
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
    let bufs = this.bufs
    if (bufs[0].length < frames) {
      bufs = this.bufs = Array.from({ length: CHANNELS }, () => new Float64Array(frames))
    }
    const b0 = bufs[0], b1 = bufs[1], b2 = bufs[2], b3 = bufs[3], b4 = bufs[4], b5 = bufs[5], b6 = bufs[6], b7 = bufs[7]
    if (inL) {
      for (let i = 0; i < frames; i++) {
        const l = inL[i], r = inR[i]
        b0[i] = l; b1[i] = r; b2[i] = l; b3[i] = r; b4[i] = l; b5[i] = r; b6[i] = l; b7[i] = r
      }
    } else {
      for (let c = 0; c < CHANNELS; c++) bufs[c].fill(0, 0, frames)
    }
    const baseAt = this.at
    // Run each of the 4 diffusion stages block-wise, hoisting delay buffers/masks/delays/flips once per 128-sample quantum.
    for (let s = 0; s < 4; s++) {
      const step = steps[s], lines = step.lines, flip = step.flip
      const s0 = lines[0], s1 = lines[1], s2 = lines[2], s3 = lines[3], s4 = lines[4], s5 = lines[5], s6 = lines[6], s7 = lines[7]
      const sd0 = s0.data, sd1 = s1.data, sd2 = s2.data, sd3 = s3.data, sd4 = s4.data, sd5 = s5.data, sd6 = s6.data, sd7 = s7.data
      const sm0 = s0.mask, sm1 = s1.mask, sm2 = s2.mask, sm3 = s3.mask, sm4 = s4.mask, sm5 = s5.mask, sm6 = s6.mask, sm7 = s7.mask
      const sr0 = s0.delay, sr1 = s1.delay, sr2 = s2.delay, sr3 = s3.delay, sr4 = s4.delay, sr5 = s5.delay, sr6 = s6.delay, sr7 = s7.delay
      const f0 = flip[0], f1 = flip[1], f2 = flip[2], f3 = flip[3], f4 = flip[4], f5 = flip[5], f6 = flip[6], f7 = flip[7]
      for (let i = 0; i < frames; i++) {
        const at = baseAt + i
        sd0[at & sm0] = b0[i]; const v0 = sd0[(at - sr0) & sm0]
        sd1[at & sm1] = b1[i]; const v1 = sd1[(at - sr1) & sm1]
        sd2[at & sm2] = b2[i]; const v2 = sd2[(at - sr2) & sm2]
        sd3[at & sm3] = b3[i]; const v3 = sd3[(at - sr3) & sm3]
        sd4[at & sm4] = b4[i]; const v4 = sd4[(at - sr4) & sm4]
        sd5[at & sm5] = b5[i]; const v5 = sd5[(at - sr5) & sm5]
        sd6[at & sm6] = b6[i]; const v6 = sd6[(at - sr6) & sm6]
        sd7[at & sm7] = b7[i]; const v7 = sd7[(at - sr7) & sm7]
        // Hadamard mix (8-channel unrolled): three rounds of sums and differences, scaled to keep the energy.
        const a0 = v0 + v1, a1 = v0 - v1, a2 = v2 + v3, a3 = v2 - v3
        const a4 = v4 + v5, a5 = v4 - v5, a6 = v6 + v7, a7 = v6 - v7
        const h0 = a0 + a2, h2 = a0 - a2, h1 = a1 + a3, h3 = a1 - a3
        const h4 = a4 + a6, h6 = a4 - a6, h5 = a5 + a7, h7 = a5 - a7
        b0[i] = (h0 + h4) * f0; b4[i] = (h0 - h4) * f4
        b1[i] = (h1 + h5) * f1; b5[i] = (h1 - h5) * f5
        b2[i] = (h2 + h6) * f2; b6[i] = (h2 - h6) * f6
        b3[i] = (h3 + h7) * f3; b7[i] = (h3 - h7) * f7
      }
    }
    // Hoist loop buffers, gains, and damping state into local registers to eliminate inner-loop array traffic.
    const l0 = loop[0], l1 = loop[1], l2 = loop[2], l3 = loop[3], l4 = loop[4], l5 = loop[5], l6 = loop[6], l7 = loop[7]
    const ld0 = l0.data, ld1 = l1.data, ld2 = l2.data, ld3 = l3.data, ld4 = l4.data, ld5 = l5.data, ld6 = l6.data, ld7 = l7.data
    const lm0 = l0.mask, lm1 = l1.mask, lm2 = l2.mask, lm3 = l3.mask, lm4 = l4.mask, lm5 = l5.mask, lm6 = l6.mask, lm7 = l7.mask
    const lr0 = l0.delay, lr1 = l1.delay, lr2 = l2.delay, lr3 = l3.delay, lr4 = l4.delay, lr5 = l5.delay, lr6 = l6.delay, lr7 = l7.delay
    const g0 = gain[0], g1 = gain[1], g2 = gain[2], g3 = gain[3], g4 = gain[4], g5 = gain[5], g6 = gain[6], g7 = gain[7]
    let d0 = dull[0], d1 = dull[1], d2 = dull[2], d3 = dull[3], d4 = dull[4], d5 = dull[5], d6 = dull[6], d7 = dull[7]
    let at = baseAt
    for (let i = 0; i < frames; i++) {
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
      ld0[at & lm0] = b0[i] + k0 * g0
      ld1[at & lm1] = b1[i] + k1 * g1
      ld2[at & lm2] = b2[i] + k2 * g2
      ld3[at & lm3] = b3[i] + k3 * g3
      ld4[at & lm4] = b4[i] + k4 * g4
      ld5[at & lm5] = b5[i] + k5 * g5
      ld6[at & lm6] = b6[i] + k6 * g6
      ld7[at & lm7] = b7[i] + k7 * g7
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
