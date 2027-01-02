/** The film cue keeps its original spacing. Natural encounters use duet.ts. */
export const DRUM_RATE = 24000

export const DRUM_PULSE = .68
export const DRUM_OPENING = 3

export function drumPhrase(start: number, pulse = DRUM_PULSE) {
  const notes = []
  for (let i = 0; i < 15; i++) {
    const opening = i < DRUM_OPENING
    const beats = opening ? i * 2 : i + DRUM_OPENING
    const force = opening ? [1, .92, 1][i] : [.8, .43, .63, .48][(i - DRUM_OPENING) % 4]
    notes.push({ time: start + beats * pulse, blade: 0, force })
  }
  return notes
}

/** A short pitch drop in the hide, a more quickly damped wooden shell and
 * a palm brushing the skin. The rim gives a smaller, higher, muted stroke. */
export function drumImpulse(hz: number, rim = false) {
  const pcm = new Float32Array(DRUM_RATE * (rim ? .45 : .9))
  let seed = 1597, skin = 0, wood = 0
  for (let i = 0; i < pcm.length; i++) {
    const t = i / DRUM_RATE
    const phase = 2 * Math.PI * hz * (t + (rim ? .006 : .013) * (1 - Math.exp(-46 * t)))
    const membrane = (rim ? .32 : .56) * Math.sin(phase) * Math.exp(-(rim ? 20 : 9) * t)
    const shell = (rim ? .26 : .17) * Math.sin(phase * 1.58) * Math.exp(-24 * t)
      + .09 * Math.sin(phase * 2.13) * Math.exp(-33 * t)
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    skin += .28 * (seed / 2147483648 - 1 - skin)
    wood += .065 * (skin - wood)
    const palm = (skin - wood) * (rim ? .49 : .21) * Math.exp(-62 * t) + wood * .24 * Math.exp(-38 * t)
    const fade = Math.min(1, (pcm.length - 1 - i) / 240)
    pcm[i] = fade * (1 - Math.exp(-530 * t)) * (membrane + shell + palm)
  }
  return pcm
}

/** Soft felt, a singing fundamental and a short, bright octave bloom.
 * Integer partials die before the fundamental. No detuning or feedback.
 * These finite impulses also render the offline auditions. */
export function iceImpulse(hz: number) {
  const pcm = new Float32Array(DRUM_RATE * 1.2)
  let seed = 1868, felt = 0
  for (let i = 0; i < pcm.length; i++) {
    const t = i / DRUM_RATE, phase = 2 * Math.PI * hz * t
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    felt += .2 * (seed / 2147483648 - 1 - felt)
    const mallet = (.16 * felt + .09 * Math.sin(.5 * phase)) * Math.exp(-104 * t)
    const ice = .5 * Math.sin(phase) * Math.exp(-6.5 * t)
      + .105 * Math.sin(2 * phase) * Math.exp(-12 * t)
      + .056 * Math.sin(3 * phase) * Math.exp(-21 * t)
      + .042 * Math.sin(4 * phase) * Math.exp(-31 * t)
    const fade = Math.min(1, (pcm.length - 1 - i) / 240)
    pcm[i] = fade * (1 - Math.exp(-440 * t)) * (ice + mallet)
  }
  return pcm
}
