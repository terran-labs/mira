/**
 * Shimmer: whatever goes in comes out an octave higher, and part of that goes round again
 * to come out an octave higher still, each pass a little darker. Fed into a long hall it is
 * the rising glow of ambient records: the music seems to give off light.
 *
 * The octave shift is granular. Two read heads chase the write head through a short delay
 * at twice its speed, each fading in and out under a window, half a grain apart, so one is
 * always sounding while the other jumps back.
 *
 * Plain JavaScript on purpose: the browser loads this file as an audio worklet module.
 */
/** Input and returns below this (-140 dB) for SLEEP_SECONDS: the cascade has died away. */
const QUIET = 1e-7
const SLEEP_SECONDS = 1

class Shimmer extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'feedback', defaultValue: 0.45, minValue: 0, maxValue: 0.7, automationRate: 'k-rate' }]
  }
  constructor(options) {
    super()
    this.grain = Math.max(2, Math.round(sampleRate * 0.09))
    this.echo = Math.max(1, Math.round(sampleRate * 0.31))
    this.size = 1 << Math.ceil(Math.log2(Math.max(32768, this.echo + this.grain + 16)))
    this.lines = [new Float32Array(this.size), new Float32Array(this.size)]
    this.returns = [new Float32Array(this.size), new Float32Array(this.size)]
    // The grain window's sine, one value per position in a grain: it was two Math.sin calls a
    // sample a channel. Squared where it is used, as before, so the output is unchanged.
    this.window = new Float64Array(this.grain)
    for (let at = 0; at < this.grain; at++) this.window[at] = Math.sin(Math.PI * at / this.grain)
    this.dark = [0, 0]
    this.write = 0
    this.head = 0
    // Silence sleep, as in hall.worklet.js; `sleep: false` in processorOptions turns it off.
    this.canSleep = options?.processorOptions?.sleep !== false
    this.sleepAfter = Math.ceil(SLEEP_SECONDS * sampleRate)
    this.quietFrames = 0
    this.asleep = false
    this.over = false // Told to end by ScoreSynth.dispose: the next block is the last.
    this.port.onmessage = event => { if (event.data === 'end') this.over = true }
  }
  process(inputs, outputs, parameters) {
    if (this.over) return false
    const frames = outputs[0][0].length
    if (this.asleep) {
      let heard = false
      for (let channel = 0; channel < 2 && !heard; channel++) {
        const input = inputs[0]?.[channel]
        if (input) for (let i = 0; i < frames; i++) if (input[i] !== 0) { heard = true; break }
      }
      // Outputs arrive zeroed, so a sleeping shimmer is silent by doing nothing.
      if (!heard) return true
      this.asleep = false; this.quietFrames = 0
    }
    const rawFeedback = parameters.feedback[0]
    const feedback = Number.isFinite(rawFeedback) ? Math.max(0, Math.min(0.7, rawFeedback)) : 0.45
    const mask = this.size - 1, grain = this.grain, half = grain >> 1, echo = this.echo, table = this.window
    let loud = 0
    for (let channel = 0; channel < 2; channel++) {
      const input = inputs[0]?.[channel] ?? inputs[0]?.[0], output = outputs[0][channel]
      if (!output) continue
      const line = this.lines[channel], back = this.returns[channel]
      let write = this.write, head = this.head, dark = this.dark[channel]
      for (let i = 0; i < frames; i++) {
        // What went up an octave a moment ago returns, duller, to go up again.
        dark += 0.3 * (back[(write - echo) & mask] - dark)
        const rawX = input ? input[i] : 0
        const x = Number.isFinite(rawX) ? rawX : 0
        if (x > loud) loud = x; else if (-x > loud) loud = -x
        line[write] = x + feedback * dark
        // Two read heads half a grain apart, each under its window. Reading twice as fast as
        // writing: the gap to the write head closes by one sample a sample.
        const a0 = head, a1 = (head + half) % grain, w0 = table[a0], w1 = table[a1]
        let out = 0
        out += line[(write - (grain - a0)) & mask] * w0 * w0
        out += line[(write - (grain - a1)) & mask] * w1 * w1
        if (out > loud) loud = out; else if (-out > loud) loud = -out
        back[write] = out
        output[i] = out
        write = (write + 1) & mask; head = head + 1 === grain ? 0 : head + 1
      }
      if (Number.isFinite(dark)) {
        this.dark[channel] = dark
      } else {
        line.fill(0); back.fill(0); output.fill(0); this.dark[channel] = 0
      }
      if (channel === 1 || !outputs[0][1]) { this.write = write; this.head = head }
    }
    if (this.canSleep) {
      this.quietFrames = loud < QUIET ? this.quietFrames + frames : 0
      if (this.quietFrames >= this.sleepAfter) {
        for (const line of this.lines) line.fill(0)
        for (const back of this.returns) back.fill(0)
        this.dark[0] = this.dark[1] = 0; this.asleep = true
      }
    }
    return true
  }
}
registerProcessor('shimmer', Shimmer)
