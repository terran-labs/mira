/** Mono, generated at voice bandwidth. Web Audio resamples at the listener's rate. */
export const CHIRP_RATE = 24000

export function reyChirp(random = Math.random) {
  const pitch = 780 + 90 * random()
  const pace = .94 + .12 * random()
  const echo = random() < .38
  const samples = new Float32Array(Math.ceil((echo ? .48 : .35) * pace * CHIRP_RATE))

  // Scoop up into each vowel, then relax down. Give the long vowel a
  // flutter in both pitch and breath, strongest as it trails off.
  function syllable(start: number, duration: number, hz: number, strength: number, trill: number) {
    const offset = Math.round(start * pace * CHIRP_RATE)
    const length = Math.round(duration * pace * CHIRP_RATE)
    let phase = 0
    for (let i = 0; i < length; i++) {
      const u = i / length
      const flutter = trill * u * Math.sin(2 * Math.PI * u * 3.2)
      const frequency = hz * (.72 + .38 * (1 - Math.exp(-9 * u)) - .21 * u * u + .049 * flutter)
      phase += 2 * Math.PI * frequency / CHIRP_RATE
      const breath = (1 - Math.exp(-25 * u)) * (1 - u * u) ** 2 * (1 + .23 * flutter)
      const voice = Math.sin(phase) + .21 * Math.sin(2 * phase) + .055 * Math.sin(3 * phase)
      samples[offset + i] = strength * breath * voice
    }
  }
  syllable(0, .112, pitch, .073, .2)
  syllable(.134, .204, pitch * (1.23 + .12 * random()), .088, 1)
  if (echo) syllable(.353, .115, pitch * 1.15, .049, .45)
  return samples
}
