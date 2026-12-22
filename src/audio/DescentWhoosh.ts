import { clampAudioHz } from './nyquist'

/**
 * The warp whoosh under a dive into a world (issue 453): band-passed noise that rises and
 * falls with the dive, over a low swell and its fifth. Generated, nothing downloaded.
 *
 * Every envelope and every stop is scheduled on the audio clock when the whoosh starts, so a
 * main thread that stalls while the world builds cannot leave it sounding: each gain reaches
 * exact zero at `start + seconds` and each source stops there. No timer is used.
 */

/** Where in the dive the whoosh is at its fullest, as a share of its length. */
export const WHOOSH_PEAK = 0.72
/** The noise band's centre in Hz at the start, the peak and the end, and its Q at the same points. */
export const WHOOSH_BAND = { hz: [160, 2400, 340], q: [1.1, 3.2, 0.9] } as const
/** The swell (a sine) and its fifth (a triangle): Hz at the start, the peak and the end. */
export const WHOOSH_SWELL = { sine: [34, 84, 42], triangle: [51, 126, 63] } as const
/** Peak levels before the cue bus: the noise, the swell and its fifth. */
const NOISE_LEVEL = 0.2, SINE_LEVEL = 0.24, TRIANGLE_LEVEL = 0.08

export interface DescentWhoosh {
  /** Stop and disconnect now (dispose). */
  stop(): void
  /** Fade to exact zero over `seconds` on the audio clock, then stop (a skipped dive). */
  cut(seconds: number): void
  /** The audio-clock time at which it is silent and stopped. */
  readonly end: number
}

/**
 * Start the whoosh on `output`, lasting `seconds`. `onEnd` runs once, when its sources have
 * ended or it was stopped, after everything is disconnected.
 */
export function synthDescentWhoosh(
  context: BaseAudioContext, output: AudioNode, noise: AudioBuffer, seconds: number, onEnd: () => void, level = 1,
): DescentWhoosh {
  const dur = Number.isFinite(seconds) && seconds > 0.05 ? seconds : 0.05
  const lvl = Number.isFinite(level) && level >= 0 ? level : 1
  const start = context.currentTime, peak = start + dur * WHOOSH_PEAK
  let end = start + dur
  const nodes: AudioNode[] = [], sources: AudioScheduledSourceNode[] = [], gains: GainNode[] = []
  let ended = false
  const keep = <T extends AudioNode>(node: T): T => { nodes.push(node); return node }
  const finish = () => {
    if (ended) return
    ended = true
    for (let i = 0; i < sources.length; i++) { try { sources[i].stop() } catch { /* Already ended. */ } }
    for (let i = 0; i < nodes.length; i++) nodes[i].disconnect()
    onEnd()
  }
  /** A gain that rises from silence to `top` at the peak and falls to exact zero at the end. */
  const swell = (top: number) => {
    const node = keep(context.createGain()); node.gain.value = 0
    node.gain.setValueAtTime(0, start); node.gain.linearRampToValueAtTime(top * lvl, peak); node.gain.linearRampToValueAtTime(0, end)
    node.connect(output); gains.push(node); return node
  }
  const tone = (type: OscillatorType, hz: readonly [number, number, number], top: number) => {
    const osc = keep(context.createOscillator()); osc.type = type
    osc.frequency.setValueAtTime(clampAudioHz(context, hz[0], 1), start)
    osc.frequency.exponentialRampToValueAtTime(clampAudioHz(context, hz[1], 1), peak)
    osc.frequency.exponentialRampToValueAtTime(clampAudioHz(context, hz[2], 1), end)
    osc.connect(swell(top)); sources.push(osc); osc.start(start); osc.stop(end)
  }
  const band = keep(context.createBiquadFilter()); band.type = 'bandpass'
  band.frequency.setValueAtTime(clampAudioHz(context, WHOOSH_BAND.hz[0], 1), start)
  band.frequency.exponentialRampToValueAtTime(clampAudioHz(context, WHOOSH_BAND.hz[1], 1), peak)
  band.frequency.exponentialRampToValueAtTime(clampAudioHz(context, WHOOSH_BAND.hz[2], 1), end)
  band.Q.setValueAtTime(WHOOSH_BAND.q[0], start); band.Q.linearRampToValueAtTime(WHOOSH_BAND.q[1], peak); band.Q.linearRampToValueAtTime(WHOOSH_BAND.q[2], end)
  band.connect(swell(NOISE_LEVEL))
  const hiss = keep(context.createBufferSource()); hiss.buffer = noise; hiss.loop = true; hiss.connect(band)
  sources.push(hiss); hiss.start(start); hiss.stop(end)
  tone('sine', WHOOSH_SWELL.sine, SINE_LEVEL)
  tone('triangle', WHOOSH_SWELL.triangle, TRIANGLE_LEVEL)
  // The sources end on the audio clock; this only tidies the graph once they have.
  sources[0].onended = finish
  return {
    stop: finish,
    cut(fade: number) {
      if (ended) return
      const now = context.currentTime
      if (!Number.isFinite(now)) return
      const safeFade = Number.isFinite(fade) && fade > 0 ? fade : 0
      const at = now + safeFade
      if (at >= end) return
      end = at
      for (const gain of gains) {
        if (typeof gain.gain.cancelAndHoldAtTime === 'function') gain.gain.cancelAndHoldAtTime(now)
        else { const held = gain.gain.value; gain.gain.cancelScheduledValues(now); gain.gain.setValueAtTime(held, now) }
        gain.gain.linearRampToValueAtTime(0, at)
      }
      for (const source of sources) { try { source.stop(at) } catch { /* Already ended. */ } }
    },
    get end() { return end },
  }
}
