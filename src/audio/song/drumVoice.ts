/** One skin, two strongly coupled modes, and the higher wooden knock.
 * Both the film audition and Web Audio play this same mono impulse. */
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

export function drumImpulse(hz: number) {
  const pcm = new Float32Array(2 * DRUM_RATE)
  let seed = 1597, skin = 0, wood = 0
  const tau = 2 * Math.PI
  for (let i = 0; i < pcm.length; i++) {
    const t = i / DRUM_RATE
    // Integrate a fast falling pitch so the waveform stays continuous at the strike.
    const phase = tau * hz * (t + .018 * (1 - Math.exp(-36 * t)))
    const attack = 1 - Math.exp(-350 * t)
    const body = .52 * Math.sin(phase) * Math.exp(-3.7 * t)
      + .19 * Math.sin(.5 * phase) * Math.exp(-4 * t)
      + .24 * Math.sin(1.59 * phase) * Math.exp(-7 * t)
      + .16 * Math.sin(2.14 * phase) * Math.exp(-10 * t)
      + .11 * Math.sin(3.58 * phase) * Math.exp(-24 * t)
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    skin += .45 * (seed / 2147483648 - 1 - skin)
    wood += .08 * (skin - wood)
    const slap = (skin - wood) * .46 * Math.exp(-80 * t) + wood * .35 * Math.exp(-27 * t)
    // Two faint returns from the walls of the snow bowl.
    const air = (i >= 2909 ? .072 * pcm[i - 2909] : 0) + (i >= 4933 ? .041 * pcm[i - 4933] : 0)
    pcm[i] = .8 * attack * (body + slap) + air
  }
  return pcm
}
