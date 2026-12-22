const LEAD_IN = .24
const DURATION = 2.5
const NOTES = [
  [0, 73.42, .085, 0, .48, .019],
  [.009, 146.83, .074, 0, .43, .008],
  [.07, 220, .039, -.21, .47, .012],
  [.186, 329.63, .041, .32, .44, .021],
  [.34, 440, .013, -.37, .74, .064],
  [.406, 659.25, .007, .41, .57, .058],
] as const

/** Control-rate envelopes for the study's attack, exponential release and click-free end. */
function envelope(duration: number, attack: number, decay: number, level: number): Float32Array<ArrayBuffer> {
  return Float32Array.from({ length: 513 }, (_, i) => {
    const t = duration * i / 512
    return level * -Math.expm1(-t / attack) * Math.exp(-t / decay) * Math.min(1, (duration - t) / .064)
  })
}

/** The six-note Room Arrival study with a pitched thump and a short stereo breath. */
export function synthRoomArrival(context: BaseAudioContext, output: AudioNode, noise: AudioBuffer, onEnd: () => void): () => void {
  const reveal = context.currentTime, start = reveal + LEAD_IN, end = start + DURATION
  const nodes: AudioNode[] = [], sources: AudioScheduledSourceNode[] = []
  const keep = <T extends AudioNode>(node: T): T => { nodes.push(node); return node }
  const stereo = keep(context.createChannelMerger(2)), trim = keep(context.createGain())
  stereo.connect(trim).connect(output)
  // Calibrated from Chrome output at the default master and cue levels. Ease the trim
  // as the shared loading fade rises to bring the attack and tail closer to the audition.
  trim.gain.setValueAtTime(3.85, start)
  trim.gain.linearRampToValueAtTime(3.05, reveal + .45)

  const cosine = context.createPeriodicWave(new Float32Array([0, 1]), new Float32Array(2), { disableNormalization: true })
  const oscillator = (frequency: number, output: AudioNode, at: number, until = end, wave?: PeriodicWave) => {
    const osc = keep(context.createOscillator())
    if (wave) osc.setPeriodicWave(wave)
    osc.frequency.value = frequency
    osc.connect(output); osc.start(at); osc.stop(until); sources.push(osc)
    return osc
  }
  for (const [offset, hz, level, pan, decay, attack] of NOTES) {
    const at = start + offset, voice = keep(context.createGain())
    voice.gain.setValueCurveAtTime(envelope(end - at, attack, decay, level), at, end - at)
    const left = keep(context.createGain()), right = keep(context.createGain())
    left.gain.value = Math.sqrt(1 - pan); right.gain.value = Math.sqrt(1 + pan)
    voice.connect(left).connect(stereo, 0, 0); voice.connect(right).connect(stereo, 0, 1)
    const fundamental = oscillator(hz, voice, at)
    // Frequency modulation approximates the study's decaying second-harmonic phase bend.
    const bend = keep(context.createGain())
    bend.gain.setValueAtTime(.92 * hz, at)
    bend.gain.setTargetAtTime(0, at, 1 / 11)
    bend.connect(fundamental.frequency)
    oscillator(2 * hz, bend, at, end, cosine)
    for (const [ratio, strength] of [[2.002, .37], [3.98, .15]]) {
      const partial = keep(context.createGain())
      partial.gain.value = strength
      partial.connect(voice)
      oscillator(hz * ratio, partial, at)
    }
  }

  const transient = .7, thump = keep(context.createGain())
  thump.gain.setValueCurveAtTime(envelope(transient, 1 / 1200, .1, .084), start, transient)
  thump.connect(stereo, 0, 0); thump.connect(stereo, 0, 1)
  const phase = -2 * Math.PI * .86
  const thumpWave = context.createPeriodicWave(new Float32Array([0, Math.sin(phase)]), new Float32Array([0, Math.cos(phase)]), { disableNormalization: true })
  const bass = oscillator(64, thump, start, start + transient, thumpWave)
  bass.frequency.setValueAtTime(64 + .86 * 43, start)
  bass.frequency.setTargetAtTime(64, start, 1 / 43)
  for (const channel of [0, 1]) {
    const source = keep(context.createBufferSource()), high = keep(context.createBiquadFilter())
    const low = keep(context.createBiquadFilter()), hiss = keep(context.createGain())
    source.buffer = noise
    high.type = 'highpass'; high.frequency.value = 350
    low.type = 'lowpass'; low.frequency.value = 3600
    high.Q.value = low.Q.value = .707
    hiss.gain.setValueCurveAtTime(envelope(transient, 1 / 750, 1 / 14, .025 * Math.sqrt(3)), start, transient)
    source.connect(high).connect(low).connect(hiss).connect(stereo, 0, channel)
    source.start(start, channel * .85); source.stop(start + transient); sources.push(source)
  }

  const tail = sources[0]
  const stop = () => {
    if (!tail.onended) return
    tail.onended = null
    for (const source of sources) { try { source.stop() } catch { /* Already ended. */ } }
    for (const node of nodes) node.disconnect()
    onEnd()
  }
  tail.onended = stop
  return stop
}
