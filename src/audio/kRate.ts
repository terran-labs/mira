/**
 * Compute these params once per 128-frame render quantum instead of once per sample.
 *
 * Use it for params the frame loop glides with setTargetAtTime (engine pitch, filter cutoffs)
 * and for slow LFO targets. A biquad whose params are all k-rate also derives its coefficients
 * once per quantum, not per sample. Measured offline at 48 kHz, in ms of render per second of
 * audio: a retargeted biquad goes from 0.73 to 0.21, a retargeted oscillator from 0.46 to 0.17. One
 * engine voice goes from 5.8 to 3.0. The steps land every 2.7 ms, under glides with 0.1 to 0.4 s
 * time constants, which nobody can hear.
 *
 * Keep a-rate (the default) for a param with an audio-rate modulator wired into it (a k-rate
 * param samples its input once per quantum), for fast envelopes and percussive pitch sweeps, and
 * for delay times (a stepped delay crackles).
 */
export function kRate(...params: AudioParam[]): void {
  for (const param of params) {
    try { param.automationRate = 'k-rate' } catch { /* a fixed-rate param, or a browser without automationRate */ }
  }
}
