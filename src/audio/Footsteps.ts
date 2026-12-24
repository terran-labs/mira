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
  // Tuned by ear by the Audio lane on 23 December 2026, from offline renders of every voice at a
  // walk and a run: the first set had bright sprays on ice, sand and water and a boom in mud and soil.
  rock: { thump: [109, 0.074, 0.65], grain: ['bandpass', 1860, 1.28, 0.052, 0.57], tail: ['bandpass', 800, 1.15, 0.101, 0.51, 0.021] },
  glass: { thump: [140, 0.06, 0.55], grain: ['bandpass', 3440, 2.65, 0.042, 0.55], tail: ['bandpass', 1390, 3.1, 0.123, 0.49, 0.014] },
  ice: { thump: [117, 0.068, 0.54], grain: ['bandpass', 2850, 1.45, 0.056, 0.45], tail: ['bandpass', 4090, 3, 0.139, 0.25, 0.031] },
  soil: { thump: [94, 0.089, 0.48], grain: ['lowpass', 1050, 0.45, 0.112, 0.68], tail: ['bandpass', 1560, 1.01, 0.15, 0.32, 0.025] },
  dust: { thump: [87, 0.085, 0.41], grain: ['lowpass', 1330, 0.25, 0.108, 0.56], tail: ['bandpass', 2260, 0.74, 0.245, 0.21, 0.012] },
  sand: { thump: [85, 0.085, 0.39], grain: ['bandpass', 1090, 1.05, 0.15, 0.61], tail: ['bandpass', 2950, 1, 0.26, 0.28, 0.032] },
  snow: { thump: [77, 0.089, 0.45], grain: ['bandpass', 975, 1.04, 0.19, 0.64], tail: ['bandpass', 1750, 1.5, 0.192, 0.43, 0.047] },
  mud: { thump: [72, 0.099, 0.5], grain: ['lowpass', 830, 0.55, 0.14, 0.62], tail: ['bandpass', 475, 3.2, 0.156, 0.82, 0.041] },
  water: { thump: [92, 0.081, 0.42], grain: ['bandpass', 620, 1.3, 0.239, 0.89], tail: ['bandpass', 3150, 1.61, 0.29, 0.42, 0.034] },
}

/** Overall loudness of a step before the caller's level: quiet beside an engine, clear on foot. */
export const FOOT_LEVEL = 0.2

/** Play one step into `output`. Returns a function that stops it early; `onEnd` runs when it has finished. */
export function synthFootstep(context: BaseAudioContext, output: AudioNode, step: Footstep, onEnd: () => void = () => {}, level = 1): () => void {
  const voice = FOOT_VOICES[step.surface] ?? FOOT_VOICES.rock
  const s = Math.min(1, Math.max(0, Number.isFinite(step.strength) ? step.strength : 0))
  let seed = ((step.seed ?? 1) * 2654435761) >>> 0
  // Mix the high bits down first: without it, steps 1, 2, 3 climbed steadily in pitch.
  seed ^= seed >>> 16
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

  /** `attack` seconds to full; `sweep` moves the filter to that multiple of its frequency over `sweepS` seconds. */
  const burst = (type: BiquadFilterType, at: number, freq: number, q: number, seconds: number, gain: number, attack = 0.004, sweep = 1, sweepS = 0) => {
    const source = context.createBufferSource(), filter = context.createBiquadFilter(), env = context.createGain()
    source.buffer = whiteNoise(context); source.loop = true
    filter.type = type; filter.Q.value = q; filter.frequency.value = clampAudioHz(context, freq * tune, 1)
    if (sweep !== 1 && sweepS > 0) {
      filter.frequency.setValueAtTime(filter.frequency.value, at)
      filter.frequency.exponentialRampToValueAtTime(clampAudioHz(context, freq * tune * sweep, 1), at + sweepS)
    }
    env.gain.setValueAtTime(0, at); env.gain.linearRampToValueAtTime(Math.max(1e-4, gain * (0.6 + 0.4 * s)), at + attack)
    env.gain.exponentialRampToValueAtTime(0.0001, at + seconds * long)
    source.connect(filter).connect(env).connect(master)
    const stopAt = at + seconds * long + 0.02
    source.start(at, random()); source.stop(stopAt)
    nodes.push(source, filter, env); sources.push(source)
    if (stopAt >= end) { end = stopAt; last = source }
  }
  const [type, freq, q, seconds, gain] = voice.grain
  // Water spreads as it splashes: its two bands move apart. Mud lets go with a slight upward pull.
  const wet = step.surface === 'water', mud = step.surface === 'mud'
  burst(type, now, freq, q, seconds, gain, 0.004, wet ? 1.83 : 1, wet ? 0.052 : 0)
  if (voice.tail) {
    const [t, f, tq, sec, g, delay] = voice.tail
    burst(t, now + delay * long, f, tq, sec, g, wet ? 0.015 : 0.008, wet ? 0.36 : mud ? 1.7 : 1, wet ? 0.052 : mud ? 0.036 : 0)
  }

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
