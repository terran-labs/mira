/**
 * Plucked strings by physical modelling (Karplus-Strong). A burst of noise circulates in a
 * delay line one period long; each pass through a gentle lowpass wears away the treble first,
 * which is exactly how a real string loses energy. The result is a koto or a harp, with no
 * sample and no oscillator.
 *
 * Plain JavaScript on purpose: the browser loads this file as an audio worklet module.
 * Messages: { t: seconds on the audio clock, hz, velocity 0..1, sustain: seconds to fall 60 dB,
 * tine?: { overtone, texture }, pan?: -1..1, articulation?: string }.
 */
class Pluck extends AudioWorkletProcessor {
  constructor() {
    super()
    this.voices = Array.from({ length: 10 }, (_, i) => ({
      line: new Float32Array(4096), length: 0, at: 0, blend: 0, loss: 0, level: 0, firstFrame: 0,
      basePan: (i % 2 ? 1 : -1) * (0.2 + 0.08 * (i % 5)), pan: 0,
    }))
    this.pending = []
    this.seed = 22222
    this.over = false // Told to end by ScoreSynth.dispose: the next block is the last.
    this.port.onmessage = event => {
      const data = event.data
      if (data === 'end') { this.over = true; return }
      if (!data || !Number.isFinite(data.t)) return
      if (this.pending.length >= 64) this.pending.shift()
      this.pending.push(data)
    }
  }
  random() { this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0; return this.seed / 2147483648 - 1 }
  start(note, firstFrame) {
    if (!note || !Number.isFinite(note.hz) || note.hz <= 0 || !Number.isFinite(note.velocity) || !Number.isFinite(note.sustain) || note.sustain <= 0) return
    const vel = Math.max(0, Math.min(1, note.velocity))
    if (vel <= 0) return
    const period = sampleRate / note.hz
    if (!(period > 4 && period < 4094)) return
    // The quietest voice gives way (avoid Array.reduce closure on the audio thread).
    const voices = this.voices
    let voice = voices[0]
    for (let i = 1; i < voices.length; i++) if (voices[i].level < voice.level) voice = voices[i]
    // The loop's lowpass delays by `blend` of a sample, so the line is cut to make up the rest.
    voice.length = Math.ceil(period); voice.blend = voice.length - period; voice.at = 0
    voice.firstFrame = firstFrame
    voice.pan = Number.isFinite(note.pan) ? Math.max(-0.82, Math.min(0.82, note.pan)) : voice.basePan
    // Loop gain for the asked decay: -60 dB after `sustain` seconds of periods.
    voice.loss = Math.pow(10, -3 / (note.hz * note.sustain))
    // A soft pluck is a duller burst: smooth the noise more when the velocity is low.
    const smoothing = 0.15 + 0.75 * vel
    const line = voice.line, len = voice.length, invHalfRange = 1 / 2147483648
    let last = 0, sum = 0, seed = this.seed
    for (let i = 0; i < len; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      last += smoothing * (seed * invHalfRange - 1 - last)
      line[i] = last; sum += last
    }
    this.seed = seed
    // Remove the average so the string does not carry a constant offset.
    const mean = sum / len
    if (note.tine) {
      const phaseStep = 2 * Math.PI / len
      // A struck tine starts at a zero crossing. Seed the strike's overtone polarity and
      // taper the old noise at the seam, so the body rings without a broadband click.
      const colour = note.articulation === 'echo' ? 0.48 : note.articulation === 'soft' ? 0.7 : 1
      const tineOvertone = Number.isFinite(note.tine.overtone) ? note.tine.overtone : 0
      const tineTexture = Number.isFinite(note.tine.texture) ? note.tine.texture : 0
      const overtone = tineOvertone * colour * (0.65 + 0.35 * vel) * (seed >= 2147483648 ? 1 : -1)
      const bodyStep = 2 * Math.cos(phaseStep), harmonicStep = 2 * Math.cos(2 * phaseStep)
      const edge = 8 / len, textureGain = colour * tineTexture
      let body = 0, previousBody = -Math.sin(phaseStep)
      let harmonic = 0, previousHarmonic = -Math.sin(2 * phaseStep)
      let total = 0
      for (let i = 0; i < len; i++) {
        const texture = Math.min(1, i * edge, (len - i) * edge) * textureGain
        line[i] = 0.38 * (body + overtone * harmonic) + (line[i] - mean) * texture
        total += line[i]
        const nextBody = bodyStep * body - previousBody
        const nextHarmonic = harmonicStep * harmonic - previousHarmonic
        previousBody = body; body = nextBody
        previousHarmonic = harmonic; harmonic = nextHarmonic
      }
      const offset = total / len
      for (let i = 0; i < len; i++) line[i] = (line[i] - offset) * vel
    } else {
      for (let i = 0; i < len; i++) line[i] = (line[i] - mean) * vel
    }
    voice.level = vel
  }
  process(_inputs, outputs) {
    if (this.over) return false
    const left = outputs[0][0], right = outputs[0][1] ?? left, frames = left.length
    const horizon = currentTime + frames / sampleRate
    const pending = this.pending
    for (let n = pending.length - 1; n >= 0; n--) {
      if (pending[n].t < horizon) {
        const note = pending[n]
        const last = pending.pop()
        if (n < pending.length) pending[n] = last
        this.start(note, Math.min(frames - 1, Math.max(0, Math.round((note.t - currentTime) * sampleRate))))
      }
    }
    for (let vi = 0; vi < this.voices.length; vi++) {
      const voice = this.voices[vi]
      if (voice.level < 0.0002) continue
      const { line, length, blend, loss } = voice, l = 0.5 - voice.pan * 0.5, r = 0.5 + voice.pan * 0.5
      const keep = loss * (1 - blend), mixNext = loss * blend
      let at = voice.at, peak = 0, sample = line[at]
      const firstFrame = voice.firstFrame
      voice.firstFrame = 0
      for (let i = firstFrame; i < frames; i++) {
        const next = at + 1 === length ? 0 : at + 1, nextVal = line[next]
        line[at] = keep * sample + mixNext * nextVal
        left[i] += sample * l; right[i] += sample * r
        if (sample > peak) peak = sample; else if (-sample > peak) peak = -sample
        at = next; sample = nextVal
      }
      voice.at = at
      if (!Number.isFinite(peak)) {
        line.fill(0, 0, length)
        voice.level = 0
        continue
      }
      // Track the envelope so a finished string frees its voice.
      // A partial opening quantum can contain only the strike's zero crossing.
      // Judge decay after the first full quantum so a quiet onset is not stolen.
      if (firstFrame === 0) voice.level = Math.max(peak, voice.level * 0.9)
    }
    return true
  }
}
registerProcessor('pluck', Pluck)
