/**
 * A boot coming down (#883). Synthesised like every other sound here: a short low thump for the
 * weight, and a burst of filtered noise for what the sole lands on. No recordings.
 *
 * The caller decides when (the gait's own plant, vehicles/rey/footGait.ts) and where; this only
 * makes the sound. Each step differs a little by its seed, so a walk is not a metronome.
 */
import { whiteNoise, type Surface } from './Impacts'
import { clampAudioHz } from './nyquist'

export type FootSurface = Surface | 'water'

export interface Footstep {
  surface: FootSurface
  /** 0 a soft walk to 1 a hard run. */
  strength: number
  /** Any integer: steps with different seeds differ slightly in pitch and length. */
  seed?: number
}

/**
 * What each surface does to a step. `thump` is the body of the step [Hz, seconds, level];
 * `grain` is the surface noise [filter, Hz, Q, seconds, level]; `tail` is a second, later and
 * softer burst for surfaces that give way or scatter (snow packing, sand and gravel settling).
 */
interface Voice {
  thump: readonly [number, number, number]
  grain: readonly [BiquadFilterType, number, number, number, number]
  tail?: readonly [BiquadFilterType, number, number, number, number, number]
}
export const FOOT_VOICES: Record<FootSurface, Voice> = {
  rock: { thump: [150, 0.05, 0.9], grain: ['bandpass', 2400, 1.2, 0.035, 0.55] },
  glass: { thump: [190, 0.04, 0.7], grain: ['bandpass', 4200, 3.5, 0.045, 0.6] },
  ice: { thump: [170, 0.045, 0.75], grain: ['highpass', 3000, 0.8, 0.05, 0.4], tail: ['bandpass', 5200, 5, 0.05, 0.18, 0.03] },
  soil: { thump: [105, 0.07, 1], grain: ['lowpass', 1300, 0.7, 0.06, 0.45] },
  dust: { thump: [95, 0.07, 0.85], grain: ['lowpass', 1700, 0.6, 0.09, 0.4], tail: ['lowpass', 900, 0.6, 0.1, 0.14, 0.04] },
  sand: { thump: [90, 0.06, 0.6], grain: ['bandpass', 2600, 0.6, 0.11, 0.6], tail: ['highpass', 3200, 0.6, 0.09, 0.2, 0.05] },
  snow: { thump: [80, 0.08, 0.7], grain: ['bandpass', 1500, 1.1, 0.13, 0.75], tail: ['bandpass', 2300, 2.2, 0.07, 0.3, 0.06] },
  mud: { thump: [75, 0.1, 1], grain: ['lowpass', 650, 1.4, 0.12, 0.6], tail: ['bandpass', 420, 3, 0.07, 0.3, 0.07] },
  water: { thump: [110, 0.06, 0.4], grain: ['bandpass', 1900, 0.7, 0.16, 0.8], tail: ['highpass', 4200, 0.5, 0.14, 0.3, 0.05] },
}

/** Overall loudness of a step before the caller's level: quiet beside an engine, clear on foot. */
export const FOOT_LEVEL = 0.2

/** Play one step into `output`. Returns a function that stops it early; `onEnd` runs when it has finished. */
export function synthFootstep(context: BaseAudioContext, output: AudioNode, step: Footstep, onEnd: () => void = () => {}, level = 1): () => void {
  const voice = FOOT_VOICES[step.surface] ?? FOOT_VOICES.rock
  const s = Math.min(1, Math.max(0, Number.isFinite(step.strength) ? step.strength : 0))
  let seed = ((step.seed ?? 1) * 2654435761) >>> 0
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 }
  const now = context.currentTime, tune = 0.9 + 0.2 * random(), long = 0.85 + 0.3 * random()
  const master = context.createGain()
  master.gain.value = FOOT_LEVEL * (0.45 + 0.55 * s) * Math.max(0, level)
  master.connect(output)
  const nodes: AudioNode[] = [master], sources: AudioScheduledSourceNode[] = []
  let end = now, last: AudioScheduledSourceNode | undefined

  const [hz, decay, peak] = voice.thump
  const osc = context.createOscillator(), body = context.createGain()
  osc.frequency.setValueAtTime(clampAudioHz(context, hz * tune * (1 + 0.25 * s), 1), now)
  osc.frequency.exponentialRampToValueAtTime(clampAudioHz(context, hz * tune * 0.55, 1), now + decay)
  body.gain.setValueAtTime(0, now); body.gain.linearRampToValueAtTime(Math.max(1e-4, peak), now + 0.003)
  body.gain.exponentialRampToValueAtTime(0.0001, now + decay * long)
  osc.connect(body).connect(master); osc.start(now); osc.stop(now + decay * long + 0.02)
  nodes.push(osc, body); sources.push(osc); end = now + decay * long + 0.02; last = osc

  const burst = (type: BiquadFilterType, at: number, freq: number, q: number, seconds: number, gain: number) => {
    const source = context.createBufferSource(), filter = context.createBiquadFilter(), env = context.createGain()
    source.buffer = whiteNoise(context); source.loop = true
    filter.type = type; filter.Q.value = q; filter.frequency.value = clampAudioHz(context, freq * tune, 1)
    env.gain.setValueAtTime(0, at); env.gain.linearRampToValueAtTime(Math.max(1e-4, gain * (0.6 + 0.4 * s)), at + 0.004)
    env.gain.exponentialRampToValueAtTime(0.0001, at + seconds * long)
    source.connect(filter).connect(env).connect(master)
    const stopAt = at + seconds * long + 0.02
    source.start(at, random()); source.stop(stopAt)
    nodes.push(source, filter, env); sources.push(source)
    if (stopAt >= end) { end = stopAt; last = source }
  }
  const [type, freq, q, seconds, gain] = voice.grain
  burst(type, now, freq, q, seconds, gain)
  if (voice.tail) { const [t, f, tq, sec, g, delay] = voice.tail; burst(t, now + delay, f, tq, sec, g) }

  let done = false
  const finish = () => {
    if (done) return
    done = true
    for (const node of nodes) node.disconnect()
    onEnd()
  }
  if (last) last.onended = finish
  return () => {
    for (const source of sources) { source.onended = null; try { source.stop() } catch { /* already stopped */ } }
    finish()
  }
}
