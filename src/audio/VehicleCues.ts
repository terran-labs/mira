/** Event-driven vehicle effects. All sources are generated and owned by one voice. */
export interface MaterializeVoice {
  /** Release on the simulation's actual drop, not on an estimated wall-clock deadline. */
  release(): void
  /** Cancel without a drop sound. Safe before or after release. */
  stop(): void
}

const NOOP = () => {}
const MATERIALIZE_PARTIALS: readonly (readonly [number, number])[] = [[196, .6], [197.4, .6], [293.66, .38], [392.8, .22]]
const ZORB_PARTIALS: readonly (readonly [number, number, number])[] = [[105, .3, .29], [420, .09, .38]]

export function synthMaterialize(
  context: BaseAudioContext, output: AudioNode, noise: AudioBuffer, onEnd: () => void = NOOP,
): MaterializeVoice {
  const start = context.currentTime, gather = .2, gather65 = gather * .65, gather35 = gather * .35
  const nodes: AudioNode[] = [], sources: AudioScheduledSourceNode[] = []
  let ended = false, released = false
  const keep = <T extends AudioNode>(node: T): T => { nodes.push(node); return node }
  const stop = () => {
    if (ended) return
    ended = true
    for (let i = 0; i < sources.length; i++) { try { sources[i].stop() } catch { /* Already ended. */ } }
    for (let i = 0; i < nodes.length; i++) nodes[i].disconnect()
    onEnd()
  }
  const gain = (level: number, destination = output) => {
    const node = keep(context.createGain()); node.gain.value = level; node.connect(destination); return node
  }
  const tone = (frequency: number, destination: AudioNode, at: number, end: number) => {
    const osc = keep(context.createOscillator()); osc.frequency.setValueAtTime(frequency, at)
    osc.connect(destination); sources.push(osc); osc.start(at); osc.stop(end); return osc
  }
  const shimmer = gain(0), air = gain(0)
  shimmer.gain.setValueAtTime(0, start); shimmer.gain.linearRampToValueAtTime(.11, start + gather)
  air.gain.setValueAtTime(0, start); air.gain.linearRampToValueAtTime(.13, start + gather65)
  air.gain.linearRampToValueAtTime(.055, start + gather)
  // Nearby frequencies beat slowly: a held electric shimmer, without a looping asset.
  const holding: AudioScheduledSourceNode[] = []
  for (let i = 0; i < MATERIALIZE_PARTIALS.length; i++) {
    const [frequency, level] = MATERIALIZE_PARTIALS[i]
    const osc = tone(frequency * .6, gain(level, shimmer), start, start + 30)
    osc.frequency.exponentialRampToValueAtTime(frequency, start + gather)
    holding.push(osc)
  }
  // A bounded audio-clock failsafe also works while the context is suspended.
  holding[0].onended = () => { if (!released) stop() }
  const band = keep(context.createBiquadFilter()); band.type = 'bandpass'; band.Q.value = .8
  band.frequency.setValueAtTime(280, start); band.frequency.exponentialRampToValueAtTime(2300, start + gather)
  band.connect(air)
  const hiss = keep(context.createBufferSource()); hiss.buffer = noise; hiss.loop = true; hiss.connect(band)
  sources.push(hiss); holding.push(hiss); hiss.start(start); hiss.stop(start + 30)
  return {
    stop,
    release() {
      if (ended || released) return
      released = true
      const at = context.currentTime, elapsed = at > start ? at - start : 0
      // Cancel future gather ramps as well, so an immediate drop cannot swell afterward.
      const airLevel = elapsed < gather65 ? .13 * elapsed / gather65
        : elapsed < gather ? .13 + (.055 - .13) * (elapsed - gather65) / gather35 : .055
      const shimmerLevel = .11 * (elapsed < gather ? elapsed / gather : 1)
      shimmer.gain.cancelScheduledValues(at); shimmer.gain.setValueAtTime(shimmerLevel, at)
      shimmer.gain.linearRampToValueAtTime(0, at + .24)
      air.gain.cancelScheduledValues(at); air.gain.setValueAtTime(airLevel, at)
      air.gain.linearRampToValueAtTime(0, at + .24)
      for (let i = 0; i < holding.length; i++) holding[i].stop(at + .26)
      const lowGain = gain(0)
      lowGain.gain.setValueAtTime(0, at); lowGain.gain.linearRampToValueAtTime(.24, at + .008)
      lowGain.gain.exponentialRampToValueAtTime(.0001, at + .3)
      const low = tone(145, lowGain, at, at + .32)
      low.frequency.exponentialRampToValueAtTime(48, at + .22)
      const bellGain = gain(0)
      bellGain.gain.setValueAtTime(0, at); bellGain.gain.linearRampToValueAtTime(.075, at + .008)
      bellGain.gain.exponentialRampToValueAtTime(.0001, at + .6)
      const bell = tone(784, bellGain, at, at + .65)
      bell.onended = stop
    },
  }
}

/** One elastic pressure pulse for a Zorb hop; no engine or tyre layer accompanies it. */
export function synthZorbPulse(context: BaseAudioContext, output: AudioNode, onEnd: () => void = NOOP): () => void {
  const at = context.currentTime, end = at + .42
  const nodes: AudioNode[] = [], sources: OscillatorNode[] = []
  let ended = false
  const stop = () => {
    if (ended) return
    ended = true
    for (let i = 0; i < sources.length; i++) { try { sources[i].stop() } catch { /* Already ended. */ } }
    for (let i = 0; i < nodes.length; i++) nodes[i].disconnect()
    onEnd()
  }
  // A rising onset gives lift, then a falling body makes the shield feel elastic.
  for (let i = 0; i < ZORB_PARTIALS.length; i++) {
    const [frequency, peak, decay] = ZORB_PARTIALS[i]
    const osc = context.createOscillator(), gain = context.createGain()
    nodes.push(osc, gain); sources.push(osc)
    osc.frequency.setValueAtTime(frequency * .65, at)
    osc.frequency.exponentialRampToValueAtTime(frequency * 1.7, at + .035)
    osc.frequency.exponentialRampToValueAtTime(frequency * .5, at + decay)
    gain.gain.setValueAtTime(0, at); gain.gain.linearRampToValueAtTime(peak, at + .012)
    gain.gain.exponentialRampToValueAtTime(.0001, at + decay)
    osc.connect(gain).connect(output); osc.start(at); osc.stop(end)
  }
  sources[sources.length - 1].onended = stop
  return stop
}

/** One air-cushion discharge. The local hull can still carry the spring note without an atmosphere. */
export function synthHoverJump(
  context: BaseAudioContext, airOutput: AudioNode, hullOutput: AudioNode, noise: AudioBuffer,
  onEnd: () => void = NOOP, level = 1,
): () => void {
  const at = context.currentTime, end = at + 0.58
  const trim = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0
  const air = context.createGain(), band = context.createBiquadFilter(), skirt = context.createBiquadFilter()
  const hiss = context.createBufferSource(), tail = context.createGain()
  const sources: AudioScheduledSourceNode[] = [hiss]
  const nodes: AudioNode[] = [hiss, band, skirt, air, tail]
  let ended = false
  const stop = () => {
    if (ended) return
    ended = true
    for (const source of sources) { try { source.stop() } catch { /* Already ended. */ } }
    for (const node of nodes) node.disconnect()
    onEnd()
  }

  hiss.buffer = noise
  hiss.loop = true
  band.type = 'bandpass'
  band.Q.value = 1.15
  band.frequency.setValueAtTime(220, at)
  band.frequency.exponentialRampToValueAtTime(1450, at + 0.065)
  band.frequency.exponentialRampToValueAtTime(310, at + 0.48)
  skirt.type = 'lowpass'
  skirt.frequency.setValueAtTime(520, at)
  skirt.frequency.exponentialRampToValueAtTime(180, end)
  tail.gain.value = 0.35
  air.gain.setValueAtTime(0, at)
  air.gain.linearRampToValueAtTime(0.5 * trim, at + 0.035)
  air.gain.linearRampToValueAtTime(0.16 * trim, at + 0.22)
  air.gain.linearRampToValueAtTime(0, end)
  hiss.connect(band).connect(air)
  hiss.connect(skirt).connect(tail).connect(air)
  air.connect(airOutput)
  hiss.onended = stop
  hiss.start(at)
  hiss.stop(end)

  for (const ratio of [1, 2.01]) {
    const osc = context.createOscillator(), gain = context.createGain()
    const peak = trim * (ratio === 1 ? 0.28 : 0.075)
    const hullEnd = ratio === 1 ? 0.46 : 0.26
    osc.frequency.setValueAtTime(78 * ratio, at)
    osc.frequency.exponentialRampToValueAtTime(185 * ratio, at + 0.045)
    osc.frequency.exponentialRampToValueAtTime(108 * ratio, at + 0.14)
    osc.frequency.exponentialRampToValueAtTime(142 * ratio, at + 0.22)
    osc.frequency.exponentialRampToValueAtTime(68 * ratio, at + 0.46)
    gain.gain.setValueAtTime(0, at)
    gain.gain.linearRampToValueAtTime(peak, at + 0.014)
    gain.gain.linearRampToValueAtTime(peak * 0.24, at + 0.16)
    gain.gain.linearRampToValueAtTime(peak * 0.41, at + 0.21)
    gain.gain.linearRampToValueAtTime(0, at + hullEnd)
    osc.connect(gain).connect(hullOutput)
    sources.push(osc)
    nodes.push(osc, gain)
    osc.start(at)
    osc.stop(at + hullEnd)
  }
  return stop
}
